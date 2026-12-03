import { spawn, type ChildProcess } from 'node:child_process';
import Database from 'better-sqlite3';
import { once } from 'node:events';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { assertBotHandoffRiskReviewCapabilities, BotRuntimeGrantSchema } from '../src/bot-groups/handoff-store.js';
import {
  openRetailOpsDatabase,
  SqliteBatchRepository,
  SqliteDraftRevisionRepository,
  SqliteEvidenceRepository,
  SqlitePolicyRepository,
  SqliteProductRepository,
} from '../apps/retailops/dist/index.js';
import {
  analysisBatchEvidenceFixture,
  analysisBatchFixture,
  analysisPolicyEvidenceFixture,
  analysisPolicyFixture,
  analysisProductEvidenceFixture,
  analysisProductFixture,
  analysisScopeFixture,
} from '../apps/retailops/test/fixtures/analysis-scenarios.js';

const repositoryRoot = process.cwd();
let fixtureRoot = '';
let webPort = 0;
let origin = '';
let child: ChildProcess | undefined;
let cookie = '';
let providerServer: ReturnType<typeof createServer> | undefined;
const requests: Record<string, any>[] = [];
const providerErrors: string[] = [];
let providerFailureAt: number | null = null;
let serviceOutput = '';
type Plan =
  | { kind: 'tool'; name: string; id: string; args: Record<string, unknown> }
  | { kind: 'text'; text: string };
let modelPlan: (body: Record<string, any>, ordinal: number) => Plan =
  () => ({ kind: 'text', text: 'SYNTHETIC_FIXTURE_DEFAULT' });

function sseEvent(name: string, data: unknown): string {
  return 'event: ' + name + '\ndata: ' + JSON.stringify(data) + '\n\n';
}
function anthropicMessage(plan: Plan, ordinal: number): string {
  const chunks = [sseEvent('message_start', {
    type: 'message_start',
    message: {
      id: 'msg-risk-review-fixture-' + ordinal,
      type: 'message',
      role: 'assistant',
      model: 'risk-review-fixture-model',
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 180, output_tokens: 0 },
    },
  })];
  if (plan.kind === 'tool') {
    chunks.push(sseEvent('content_block_start', {
      type: 'content_block_start', index: 0,
      content_block: { type: 'tool_use', id: plan.id, name: plan.name, input: {} },
    }));
    chunks.push(sseEvent('content_block_delta', {
      type: 'content_block_delta', index: 0,
      delta: { type: 'input_json_delta', partial_json: JSON.stringify(plan.args) },
    }));
  } else {
    chunks.push(sseEvent('content_block_start', {
      type: 'content_block_start', index: 0,
      content_block: { type: 'text', text: '' },
    }));
    chunks.push(sseEvent('content_block_delta', {
      type: 'content_block_delta', index: 0,
      delta: { type: 'text_delta', text: plan.text },
    }));
  }
  chunks.push(sseEvent('content_block_stop', { type: 'content_block_stop', index: 0 }));
  chunks.push(sseEvent('message_delta', {
    type: 'message_delta',
    delta: { stop_reason: plan.kind === 'tool' ? 'tool_use' : 'end_turn', stop_sequence: null },
    usage: { output_tokens: 64 },
  }));
  chunks.push(sseEvent('message_stop', { type: 'message_stop' }));
  return chunks.join('');
}
async function respond(response: ServerResponse, request: IncomingMessage): Promise<void> {
  let raw = '';
  for await (const part of request) raw += part;
  const body = JSON.parse(raw) as Record<string, any>;
  requests.push(body);
  if (providerFailureAt === requests.length) {
    response.writeHead(400, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'synthetic terminal provider failure' } }));
    return;
  }
  response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
  response.end(anthropicMessage(modelPlan(body, requests.length), requests.length));
}
function findResultRef(value: unknown, callId: string): string | undefined {
  if (typeof value === 'string') {
    try { return findResultRef(JSON.parse(value), callId); } catch { return undefined; }
  }
  if (!value || typeof value !== 'object') return undefined;
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findResultRef(item, callId);
      if (found) return found;
    }
    return undefined;
  }
  const row = value as Record<string, any>;
  if (row.toolCallId === callId && typeof row.analysisResultRef === 'string') return row.analysisResultRef;
  for (const item of Object.values(row)) {
    const found = findResultRef(item, callId);
    if (found) return found;
  }
  return undefined;
}
async function waitFor(check: () => Promise<boolean> | boolean, timeoutMs = 90_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('RetailOps risk-review isolated Product API timed out');
}
async function call(url: string, method = 'GET', body?: unknown): Promise<Response> {
  const response = await fetch(origin + url, {
    method,
    headers: { ...(cookie ? { cookie } : {}), 'Idempotency-Key': randomUUID(), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(10_000),
  });
  const setCookie = response.headers.get('set-cookie');
  if (setCookie) cookie = setCookie.split(';')[0]!;
  return response;
}
async function startServer(environment: Record<string, string>): Promise<void> {
  let listening = false;
  child = spawn(process.execPath, [
    '--import', path.join(repositoryRoot, 'tests/helpers/announce-listening.mjs'),
    path.join(repositoryRoot, 'dist/index.js'),
  ], {
    cwd: fixtureRoot,
    env: {
      PATH: process.env.PATH,
      HOME: path.join(fixtureRoot, 'home'),
      WEB_PORT: String(webPort),
      TZ: 'UTC',
      NODE_ENV: 'test',
      MINICLAW_DURABLE_RUNTIME: 'true',
      MINICLAW_PERSONAL_GOALS: 'false',
      MINICLAW_RETAILOPS_READ_STORE_IDS: '7',
      MINICLAW_BOT_GROUPS: 'true',
      MINICLAW_BOT_HANDOFFS: 'true',
      PLUGIN_AUTO_SCAN: 'false',
      ...environment,
    },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  let output = '';
  for (const stream of [child.stdout, child.stderr])
    stream?.on('data', (part: Buffer) => { output = (output + part.toString('utf8')).slice(-6000); serviceOutput = (serviceOutput + part.toString('utf8')).slice(-6000); });
  child.on('message', (raw: unknown) => {
    const receipt = raw as { type?: string; pid?: number; root?: string; port?: number };
    if (receipt.type !== 'miniclaw_fixture_listening_v1' || receipt.pid !== child?.pid
      || receipt.root !== fixtureRoot || !Number.isInteger(receipt.port)
      || receipt.port! <= 0 || receipt.port! > 65535) return;
    webPort = receipt.port!;
    origin = 'http://127.0.0.1:' + webPort;
    listening = true;
  });
  await waitFor(async () => {
    if (child?.exitCode !== null && child?.exitCode !== undefined)
      throw new Error('Isolated service exited before readiness: ' + output.slice(-1200));
    if (!listening) return false;
    try { return (await fetch(origin + '/api/health')).status === 200; } catch { return false; }
  });
}
async function stopServer(): Promise<void> {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const closed = once(child, 'close');
  child.kill('SIGTERM');
  await closed;
  child = undefined;
}
async function seedRetailOpsDatabase(): Promise<void> {
  const directory = path.join(fixtureRoot, 'data', 'retailops');
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  fs.chmodSync(directory, 0o700);
  const database = openRetailOpsDatabase(path.join(directory, 'retailops.sqlite'));
  try {
    const evidence = new SqliteEvidenceRepository(database);
    evidence.save(analysisProductEvidenceFixture);
    evidence.save(analysisBatchEvidenceFixture);
    evidence.save(analysisPolicyEvidenceFixture);
    new SqliteProductRepository(database).save(analysisProductFixture);
    new SqliteBatchRepository(database).save(analysisBatchFixture);
    new SqlitePolicyRepository(database).save(analysisPolicyFixture);
  } finally {
    database.close();
    fs.chmodSync(path.join(directory, 'retailops.sqlite'), 0o600);
  }
}
afterEach(async () => {
  await stopServer();
  if (providerServer?.listening) {
    const closed = once(providerServer, 'close');
    providerServer.close();
    await closed;
  }
  if (fixtureRoot) fs.rmSync(fixtureRoot, { recursive: true, force: true });
  providerFailureAt = null;
});

test('Risk Reviewer distinguishes Handoff execution from persisted review completion (synthetic Provider)', async () => {
  const capabilities = ['retailops_read_risk_review_draft', 'retailops_submit_risk_review'];
  expect(BotRuntimeGrantSchema.safeParse({
    expected_revision: 1, expected_member_revision: 1, runtime_kind: 'node-durable',
    tool_capabilities: capabilities,
  }).success).toBe(true);
  expect(() => assertBotHandoffRiskReviewCapabilities('node-durable', capabilities)).not.toThrow();
  expect(() => assertBotHandoffRiskReviewCapabilities('node-durable', ['retailops_read_risk_review_draft']))
    .toThrow('BOT_HANDOFF_TOOL_NOT_GRANTED');
  expect(() => assertBotHandoffRiskReviewCapabilities('node-durable', [...capabilities, 'inspect_text']))
    .toThrow('BOT_HANDOFF_TOOL_NOT_GRANTED');
  expect(() => assertBotHandoffRiskReviewCapabilities('cloudflare-durable', capabilities))
    .toThrow('BOT_HANDOFF_TOOL_NOT_GRANTED');

  fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'retailops-risk-review-handoff-'));
  for (const directory of ['home', 'config']) fs.mkdirSync(path.join(fixtureRoot, directory));
  fs.writeFileSync(path.join(fixtureRoot, 'config', 'default-groups.json'), '[]');
  for (const directory of ['node_modules', 'container', 'web'])
    fs.symlinkSync(path.join(repositoryRoot, directory), path.join(fixtureRoot, directory), 'dir');

  providerServer = createServer((request, response) => {
    void respond(response, request).catch((error: unknown) => {
      providerErrors.push(error instanceof Error ? error.message : 'synthetic-provider-error');
      if (!response.headersSent) response.writeHead(500);
      response.end();
    });
  });
  providerServer.listen(0, '127.0.0.1');
  await once(providerServer, 'listening');
  const providerPort = (providerServer.address() as net.AddressInfo).port;
  const providerUrl = 'http://127.0.0.1:' + providerPort + '/anthropic';

  await startServer({});
  const setup = await call('/api/auth/setup', 'POST', {
    username: 'retail_risk_review_test',
    password: 'Fixture9!' + randomBytes(24).toString('hex'),
  });
  expect(setup.status).toBe(201);
  const configured = await call('/api/config/claude/providers', 'POST', {
    name: 'RETAIL-08 synthetic-only Provider',
    type: 'third_party',
    anthropicBaseUrl: providerUrl,
    anthropicApiKey: 'synthetic-retailops-risk-review-key',
    anthropicModel: 'risk-review-fixture-model',
    customEnv: { MINICLAW_MODEL_API: 'anthropic-messages' },
  });
  expect(configured.status).toBe(201);
  const provider = await configured.json() as { id: string };
  expect((await call('/api/config/claude/default', 'PUT', { providerId: provider.id })).status).toBe(200);

  const options = await (await call('/api/bot-groups/options')).json() as { workspaces: { jid: string }[] };
  const groupResponse = await call('/api/bot-groups', 'POST', {
    workspace_jid: options.workspaces[0]!.jid,
    name: 'RETAIL-08 synthetic risk review',
  });
  expect(groupResponse.status, JSON.stringify(await groupResponse.clone().json())).toBe(201);
  let snapshot = (await groupResponse.json() as { snapshot: any }).snapshot;
  const groupId = snapshot.group.id as string;
  const chief = snapshot.members.find((member: any) => member.kind === 'bot');
  snapshot = (await (await call('/api/bot-groups/' + groupId + '/members/' + chief.id, 'PATCH', {
    scope_workspace_jid: options.workspaces[0]!.jid, expected_revision: snapshot.revision,
  })).json() as { snapshot: any }).snapshot;
  const chiefMember = snapshot.members.find((member: any) => member.id === chief.id);
  expect((await call('/api/bot-groups/' + groupId + '/members/' + chief.id + '/runtime-grants', 'POST', {
    runtime_kind: 'node-durable', max_model_attempts: 12, tool_capabilities: [],
    expected_revision: snapshot.revision, expected_member_revision: chiefMember.revision,
  })).status).toBe(200);

  const profileResponse = await call('/api/agent-profiles/quick-create', 'POST', {
    request_id: randomUUID(), name: 'RETAIL-08 Synthetic Reviewer',
    avatar_shape: 'blob', avatar_color: '#1456f0',
    identity_prompt: 'Review only the assigned frozen RetailOps draft and return a concise structured opinion.',
  });
  expect(profileResponse.status).toBe(201);
  const profile = await profileResponse.json() as { profile: { id: string }; jid: string };
  expect((await call('/api/groups/' + encodeURIComponent(profile.jid), 'PATCH', { execution_mode: 'container' })).status)
    .toBe(200);
  snapshot = await (await call('/api/bot-groups/' + groupId)).json() as any;
  const memberResponse = await call('/api/bot-groups/' + groupId + '/members', 'POST', {
    kind: 'bot', profile_id: profile.profile.id, scope_workspace_jid: profile.jid,
    expected_revision: snapshot.revision,
  });
  expect(memberResponse.status).toBe(200);
  snapshot = (await memberResponse.json() as { snapshot: any }).snapshot;
  const reviewer = snapshot.members.find((member: any) => member.subject_id === profile.profile.id);
  expect(reviewer).toBeTruthy();
  const grantPath = '/api/bot-groups/' + groupId + '/members/' + reviewer.id + '/runtime-grants';
  const postGrant = async (runtimeKind: string, toolCapabilities: string[]) => {
    snapshot = await (await call('/api/bot-groups/' + groupId)).json() as any;
    const current = snapshot.members.find((member: any) => member.id === reviewer.id);
    return call(grantPath, 'POST', {
      runtime_kind: runtimeKind,
      max_model_attempts: 12,
      tool_capabilities: toolCapabilities,
      expected_revision: snapshot.revision,
      expected_member_revision: current.revision,
    });
  };
  expect((await postGrant('node-durable', ['retailops_read_risk_review_draft'])).status).toBe(400);
  snapshot = await (await call('/api/bot-groups/' + groupId)).json() as any;
  const reviewerCurrent = snapshot.members.find((member: any) => member.id === reviewer.id);
  expect((await call(grantPath, 'POST', {
    runtime_kind: 'node-durable', max_model_attempts: 12, tool_capabilities: capabilities,
    expected_revision: snapshot.revision, expected_member_revision: reviewerCurrent.revision,
  })).status).toBe(200);

  await seedRetailOpsDatabase();
  await stopServer();
  await startServer({
    MINICLAW_RETAILOPS_ANALYSIS_MODE: 'true',
    MINICLAW_RETAILOPS_ANALYSIS_SCOPE: JSON.stringify(analysisScopeFixture),
    MINICLAW_RETAILOPS_ANALYSIS_PROVIDER_ID: provider.id,
    MINICLAW_RETAILOPS_ANALYSIS_MODEL_ID: 'risk-review-fixture-model',
    MINICLAW_RETAILOPS_ANALYSIS_API: 'anthropic-messages',
    MINICLAW_RETAILOPS_ANALYSIS_BASE_URL: providerUrl,
    MINICLAW_RETAILOPS_RISK_REVIEW_MODE: 'true',
    MINICLAW_RETAILOPS_RISK_REVIEW_PROFILE_ID: profile.profile.id,
  });
  snapshot = await (await call('/api/bot-groups/' + groupId)).json() as any;
  const liveReviewer = snapshot.members.find((member: any) => member.id === reviewer.id);
  const refreshedGrant = await call(grantPath, 'POST', {
    runtime_kind: 'node-durable',
    max_model_attempts: 12,
    tool_capabilities: capabilities,
    expected_revision: snapshot.revision,
    expected_member_revision: liveReviewer.revision,
  });
  expect(refreshedGrant.status).toBe(200);

  modelPlan = (body, ordinal) => {
    if (ordinal === 1) return { kind: 'tool', name: 'retailops_get_product', id: 'risk-src-product', args: { productId: analysisScopeFixture.productId } };
    if (ordinal === 2) return { kind: 'tool', name: 'retailops_get_batch', id: 'risk-src-batch', args: { batchId: analysisScopeFixture.batchId } };
    if (ordinal === 3) return { kind: 'tool', name: 'retailops_measure_markdown', id: 'risk-src-markdown', args: {
      batchId: analysisScopeFixture.batchId, policyId: analysisScopeFixture.policyId,
      policyRevision: analysisScopeFixture.policyRevision,
    } };
    if (ordinal === 4) {
      const productRef = findResultRef(body.messages, 'risk-src-product');
      const batchRef = findResultRef(body.messages, 'risk-src-batch');
      const markdownRef = findResultRef(body.messages, 'risk-src-markdown');
      if (!productRef || !batchRef || !markdownRef) {
        providerErrors.push('Native source Tool Results were absent from synthetic Analysis context');
        return { kind: 'text', text: 'SYNTHETIC_SOURCE_RESULT_MISSING' };
      }
      return { kind: 'tool', name: 'retailops_submit_analysis_draft', id: 'risk-src-submit', args: {
        disposition: 'ACTION_PROPOSED',
        rationale: 'Synthetic protocol fixture: review the retained markdown calculation candidate.',
        uncertainties: ['SIMULATED fixture facts; no real retail source.'],
        resultRefs: [productRef, batchRef, markdownRef],
        proposal: { resultRef: markdownRef, candidateOrdinal: 0 },
      } };
    }
    if (ordinal === 5) return { kind: 'text', text: 'SYNTHETIC_ANALYSIS_DRAFT_SAVED' };
    if (ordinal === 6) {
      const visibleTools = (body.tools ?? []).map((tool: any) => tool.name ?? tool.function?.name).sort();
      if (visibleTools.join(',') !== capabilities.slice().sort().join(','))
        providerErrors.push('Reviewer-visible tools differ from exact Grant');
      return { kind: 'tool', name: 'retailops_read_risk_review_draft', id: 'risk-review-read', args: {} };
    }
    if (ordinal === 7) {
      if (!JSON.stringify(body.messages).includes('RETAILOPS_RISK_REVIEW_READ_READY'))
        providerErrors.push('Reviewer did not receive persisted frozen dossier before submitting');
      return { kind: 'tool', name: 'retailops_submit_risk_review', id: 'risk-review-submit', args: {
        recommendation: 'PASS',
        summary: 'Synthetic review is limited to host-verified rules and frozen evidence.',
        concerns: [],
      } };
    }
    if (ordinal === 8) return { kind: 'text', text: 'SYNTHETIC_RISK_REVIEW_RECORDED' };
    if (ordinal === 9) return { kind: 'tool', name: 'retailops_get_product', id: 'risk-src2-product', args: { productId: analysisScopeFixture.productId } };
    if (ordinal === 10) return { kind: 'tool', name: 'retailops_get_batch', id: 'risk-src2-batch', args: { batchId: analysisScopeFixture.batchId } };
    if (ordinal === 11) return { kind: 'tool', name: 'retailops_measure_markdown', id: 'risk-src2-markdown', args: {
      batchId: analysisScopeFixture.batchId, policyId: analysisScopeFixture.policyId,
      policyRevision: analysisScopeFixture.policyRevision,
    } };
    if (ordinal === 12) {
      const productRef = findResultRef(body.messages, 'risk-src2-product');
      const batchRef = findResultRef(body.messages, 'risk-src2-batch');
      const markdownRef = findResultRef(body.messages, 'risk-src2-markdown');
      if (!productRef || !batchRef || !markdownRef) {
        providerErrors.push('Native source Tool Results were absent from second synthetic Analysis context');
        return { kind: 'text', text: 'SYNTHETIC_SOURCE_RESULT_MISSING' };
      }
      return { kind: 'tool', name: 'retailops_submit_analysis_draft', id: 'risk-src2-submit', args: {
        disposition: 'ACTION_PROPOSED',
        rationale: 'Synthetic failure-path fixture.',
        uncertainties: ['SIMULATED fixture facts; no real retail source.'],
        resultRefs: [productRef, batchRef, markdownRef],
        proposal: { resultRef: markdownRef, candidateOrdinal: 0 },
      } };
    }
    if (ordinal === 13) return { kind: 'text', text: 'SYNTHETIC_SECOND_ANALYSIS_DRAFT_SAVED' };
    if (ordinal === 14) return { kind: 'text', text: 'SYNTHETIC_REVIEW_NO_RECEIPT' };
    return { kind: 'text', text: 'SYNTHETIC_RISK_REVIEW_RECORDED' };
  };

  const groups = (await (await call('/api/groups')).json() as { groups: Record<string, unknown> }).groups;
  const workspaceJid = Object.keys(groups).find((jid) => jid.startsWith('web:'))!;
  const sessionResponse = await call('/api/groups/' + encodeURIComponent(workspaceJid) + '/sessions', 'POST', {
    name: 'RETAIL-08 synthetic Analyst source', requestId: randomUUID(), runtime: 'node-durable',
  });
  expect(sessionResponse.status).toBe(200);
  const sourceSessionId = String((await sessionResponse.json() as any).session.id);
  const sourceRuntime = '/api/groups/' + encodeURIComponent(workspaceJid) + '/sessions/' + sourceSessionId + '/runtime';
  expect((await call(sourceRuntime)).status).toBe(200);
  expect((await call('/api/messages', 'POST', {
    chatJid: workspaceJid,
    agentId: sourceSessionId,
    requestId: randomUUID(),
    content: 'Synthetic protocol fixture: read authorized expiring facts, measure actual candidates, and draft from native result references.',
    followUpBehavior: 'queue',
  })).status).toBe(200);
  await waitFor(async () => {
    const response = await call(sourceRuntime);
    if (!response.ok) return false;
    const runtime = await response.json() as any;
    return runtime.inputs?.some((input: any) => input.state === 'completed') ?? false;
  });
  const messagesDatabase = new Database(path.join(fixtureRoot, 'data', 'db', 'messages.db'));
  try {
    const blocked = messagesDatabase.prepare(
      "UPDATE product_session_runtimes SET state='blocked',revision=revision+1 WHERE session_id=? AND state='ready'",
    ).run(sourceSessionId);
    expect(blocked.changes).toBe(1);
  } finally {
    messagesDatabase.close();
  }
  expect((await call(sourceRuntime)).status).not.toBe(200);
  expect(requests).toHaveLength(5);
  expect(providerErrors).toEqual([]);

  const retailOpsFile = path.join(fixtureRoot, 'data', 'retailops', 'retailops.sqlite');
  const database = openRetailOpsDatabase(retailOpsFile);
  let draftId = '';
  let revision: any;
  try {
    const row = database.prepare('SELECT draft_id FROM draft_revisions ORDER BY draft_id LIMIT 1').get() as { draft_id: string } | undefined;
    expect(row).toBeTruthy();
    draftId = row!.draft_id;
    const revisionRepository = new SqliteDraftRevisionRepository(database);
    revision = revisionRepository.findRevisionByDraftIdAndNumber(draftId, 1);
    expect(revision?.content.analysisDecision?.disposition).toBe('ACTION_PROPOSED');
    expect(revision?.content.operations).toHaveLength(1);
    expect(revisionRepository.getCurrentStatus(draftId, 1)).toBe('DRAFTED');
  } finally {
    database.close();
  }

  const target = { draftId, revision: revision.revision, canonicalDigest: revision.canonicalDigest };
  // The Reviewer submits a valid PASS; the following natural-language request fails.
  // The persisted review must remain valid while the Handoff/Product Input report failure.
  providerFailureAt = 8;
  const handoffRequest = await call('/api/bot-groups/' + groupId + '/messages', 'POST', {
    content: [
      'Independently review only the frozen RetailOps proposal below.',
      'RETAILOPS_RISK_REVIEW_TARGET ' + JSON.stringify(target),
    ].join('\n'),
    mentions: [profile.profile.id],
  });
  expect(handoffRequest.status, JSON.stringify(await handoffRequest.clone().json())).toBe(202);
  await handoffRequest.body?.cancel();
  let lastHandoffs: unknown;
  try {
    await waitFor(async () => {
      const response = await call('/api/bot-groups/' + groupId);
      if (!response.ok) return false;
      const current = await response.json() as any;
      lastHandoffs = current.handoffs;
      const handoff = current.handoffs?.find((item: any) => item.target_bot_id === profile.profile.id);
      if (!handoff) return false;
      const messagesDb = new Database(path.join(fixtureRoot, 'data', 'db', 'messages.db'));
      try {
        const owner = messagesDb.prepare('SELECT session_id FROM bot_handoff_session_origins WHERE handoff_id=?')
          .get(handoff.id) as { session_id: string } | undefined;
        const input = owner ? messagesDb.prepare(
          'SELECT state FROM product_session_inputs WHERE session_id=? ORDER BY created_at DESC LIMIT 1',
        ).get(owner.session_id) as { state: string } | undefined : undefined;
        const riskDb = openRetailOpsDatabase(path.join(fixtureRoot, 'data', 'retailops', 'retailops.sqlite'));
        try {
          const status = new SqliteDraftRevisionRepository(riskDb).getCurrentStatus(draftId, 1);
          return status === 'AWAITING_MANAGER' && input?.state === 'failed';
        } finally {
          riskDb.close();
        }
      } finally {
        messagesDb.close();
      }
    }, 20_000);
  } catch (error) {
    throw new Error(String(error) + '; modelRequests=' + requests.length
      + '; providerErrors=' + JSON.stringify(providerErrors)
      + '; handoffs=' + JSON.stringify(lastHandoffs)
      + '; service=' + serviceOutput.slice(-2500));
  }
  providerFailureAt = null;

  expect(requests).toHaveLength(8);
  expect(providerErrors).toEqual([]);
  const reviewerTools = (requests[5]!.tools ?? []).map((tool: any) => tool.name ?? tool.function?.name).sort();
  expect(reviewerTools).toEqual([...capabilities].sort());
  expect(JSON.stringify(requests.slice(5))).toContain('RETAILOPS_RISK_REVIEW_READ_READY');

  const finalDatabase = openRetailOpsDatabase(retailOpsFile);
  try {
    const revisionRepository = new SqliteDraftRevisionRepository(finalDatabase);
    const reviewed = revisionRepository.findRevisionByDraftIdAndNumber(draftId, 1)!;
    const events = finalDatabase.prepare(
      'SELECT event_id,kind,payload FROM draft_revision_events WHERE draft_id=? AND revision=1 ORDER BY sequence',
    ).all(draftId) as { event_id: string; kind: string; payload: string }[];
    const riskEvents = events.filter((event) => event.kind === 'DRAFT_RISK_REVIEW_RECORDED');
    expect(revisionRepository.getCurrentStatus(draftId, 1), JSON.stringify(riskEvents.map((event) => JSON.parse(event.payload)))).toBe('AWAITING_MANAGER');
    expect(reviewed.content.operations).toHaveLength(1);
    const operationRows = finalDatabase.prepare('SELECT status FROM operations WHERE draft_id=?')
      .all(draftId) as { status: string }[];
    expect(operationRows).toEqual([{ status: 'PROPOSED' }]);
    expect(riskEvents).toHaveLength(1);
    const receipt = JSON.parse(riskEvents[0]!.payload);
    expect(receipt).toMatchObject({
      kind: 'DRAFT_RISK_REVIEW_RECORDED',
      draftId,
      revision: 1,
      canonicalDigest: target.canonicalDigest,
      decision: 'PASS',
      reviewer: {
        profileId: profile.profile.id,
        handoffId: expect.any(String),
        submissionId: expect.any(Number),
        taskId: expect.any(String),
      },
      hardRules: { result: 'PASS' },
    });
    expect(receipt.reviewer.sessionId).not.toBe(sourceSessionId);
    expect(receipt.modelOpinion.authority).toBe('NON_AUTHORITATIVE');
    const sourceState = new Database(path.join(fixtureRoot, 'data', 'db', 'messages.db'));
    try {
      const completedAfterReview = (lastHandoffs as any[]).find((handoff) => handoff.target_bot_id === profile.profile.id);
      expect(completedAfterReview?.state).not.toBe('completed');
      const reviewerSession = sourceState.prepare('SELECT session_id FROM bot_handoff_session_origins WHERE handoff_id=?')
        .get(completedAfterReview.id) as { session_id: string };
      const failedProductInput = sourceState.prepare(
        'SELECT state FROM product_session_inputs WHERE session_id=? ORDER BY created_at DESC LIMIT 1',
      ).get(reviewerSession.session_id);
      expect(failedProductInput).toEqual({ state: 'failed' });
      // The native structured receipt remains authoritative even though the
      // later natural-language generation did not produce a completed answer.
      expect(sourceState.prepare('SELECT state FROM product_session_runtimes WHERE session_id=?')
        .get(sourceSessionId)).toEqual({ state: 'blocked' });
    } finally {
      sourceState.close();
    }
    const transitions = events.filter((event) =>
      event.kind === 'DRAFT_STATUS_TRANSITIONED' && event.payload.includes('AWAITING_MANAGER'));
    expect(transitions).toHaveLength(1);
  } finally {
    finalDatabase.close();
  }

  // A separate Draft/Submission proves that a real Product Runtime terminal
  // Provider failure is persisted as a blocking Risk Review event.
  const secondSessionResponse = await call('/api/groups/' + encodeURIComponent(workspaceJid) + '/sessions', 'POST', {
    name: 'RETAIL08 source failure', requestId: randomUUID(), runtime: 'node-durable',
  });
  expect(secondSessionResponse.status, JSON.stringify(await secondSessionResponse.clone().json())).toBe(200);
  const secondSourceSessionId = String((await secondSessionResponse.json() as any).session.id);
  const secondSourceRuntime = '/api/groups/' + encodeURIComponent(workspaceJid) + '/sessions/' + secondSourceSessionId + '/runtime';
  expect((await call(secondSourceRuntime)).status).toBe(200);
  expect((await call('/api/messages', 'POST', {
    chatJid: workspaceJid,
    agentId: secondSourceSessionId,
    requestId: randomUUID(),
    content: 'Create an independent synthetic frozen action proposal for failure-path verification.',
    followUpBehavior: 'queue',
  })).status).toBe(200);
  await waitFor(async () => {
    const response = await call(secondSourceRuntime);
    if (!response.ok) return false;
    const runtime = await response.json() as any;
    return runtime.inputs?.some((input: any) => input.state === 'completed') ?? false;
  });
  expect(requests).toHaveLength(13);

  const secondDatabase = openRetailOpsDatabase(retailOpsFile);
  let secondDraftId = '';
  let secondRevision: any;
  try {
    const row = secondDatabase.prepare('SELECT draft_id FROM draft_revisions WHERE draft_id<>? ORDER BY draft_id LIMIT 1').get(draftId) as { draft_id: string } | undefined;
    expect(row).toBeTruthy();
    secondDraftId = row!.draft_id;
    const revisionRepository = new SqliteDraftRevisionRepository(secondDatabase);
    secondRevision = revisionRepository.findRevisionByDraftIdAndNumber(secondDraftId, 1);
    expect(secondRevision?.content.analysisDecision?.disposition).toBe('ACTION_PROPOSED');
  } finally {
    secondDatabase.close();
  }

  // This Handoff ends normally with text but no structured review receipt.
  const noReceiptHandoff = await call('/api/bot-groups/' + groupId + '/messages', 'POST', {
    content: [
      'Review the frozen synthetic proposal; return text without invoking a review tool.',
      'RETAILOPS_RISK_REVIEW_TARGET ' + JSON.stringify({
        draftId: secondDraftId,
        revision: secondRevision.revision,
        canonicalDigest: secondRevision.canonicalDigest,
      }),
    ].join('\n'),
    mentions: [profile.profile.id],
  });
  expect(noReceiptHandoff.status).toBe(202);
  await noReceiptHandoff.body?.cancel();

  let noReceiptHandoffs: any[] = [];
  try {
    await waitFor(async () => {
      const group = await (await call('/api/bot-groups/' + groupId)).json() as any;
      noReceiptHandoffs = group.handoffs ?? [];
      const messagesDb = new Database(path.join(fixtureRoot, 'data', 'db', 'messages.db'));
      try {
        const handoff = messagesDb.prepare(
          'SELECT id,session_id,state FROM bot_group_handoffs WHERE target_bot_id=? AND payload LIKE ? ORDER BY created_at DESC LIMIT 1',
        ).get(profile.profile.id, '%' + secondDraftId + '%') as { id: string; session_id: string; state: string } | undefined;
        if (!handoff || handoff.state !== 'completed') return false;
        const owner = messagesDb.prepare('SELECT session_id FROM bot_handoff_session_origins WHERE handoff_id=?')
          .get(handoff.id) as { session_id: string } | undefined;
        const input = owner ? messagesDb.prepare(
          'SELECT state FROM product_session_inputs WHERE session_id=? ORDER BY created_at DESC LIMIT 1',
        ).get(owner.session_id) as { state: string } | undefined : undefined;
        const database = openRetailOpsDatabase(retailOpsFile);
        try {
          return new SqliteDraftRevisionRepository(database).getCurrentStatus(secondDraftId, 1) === 'RISK_FAILED'
            && input?.state === 'completed';
        } finally {
          database.close();
        }
      } finally {
        messagesDb.close();
      }
    }, 20_000);
  } catch (error) {
    const groupState = await (await call('/api/bot-groups/' + groupId)).json().catch(() => ({})) as any;
    const handoffSummary = (groupState.handoffs ?? []).map((handoff: any) => ({
      id: handoff.id, state: handoff.state, submission_id: handoff.submission_id,
      task_id: handoff.task_id, result_digest: handoff.result_digest,
    }));
    throw new Error(String(error) + '; requests=' + requests.length + '; handoffs=' + JSON.stringify(handoffSummary)
      + '; providerErrors=' + JSON.stringify(providerErrors) + '; service=' + serviceOutput.slice(-2600));
  }
  const noReceiptDatabase = openRetailOpsDatabase(retailOpsFile);
  try {
    const repository = new SqliteDraftRevisionRepository(noReceiptDatabase);
    expect(repository.getCurrentStatus(secondDraftId, 1)).toBe('RISK_FAILED');
    const receipt = repository.findRiskReviewByDraftRevision(secondDraftId, 1)!;
    expect(receipt).toMatchObject({
      decision: 'FAILED',
      hardRules: { result: 'UNAVAILABLE', findingCodes: ['REVIEW_RESPONSE_WITHOUT_RECEIPT'] },
      modelOpinion: { status: 'UNAVAILABLE' },
      reviewer: {
        productInputId: expect.any(String),
        taskId: expect.any(String),
      },
    });
    expect(receipt.trace.toolCallIds).toEqual([]);
    expect(noReceiptDatabase.prepare('SELECT status FROM operations WHERE draft_id=?').all(secondDraftId))
      .toEqual([{ status: 'PROPOSED' }]);
  } finally {
    noReceiptDatabase.close();
  }
  expect(requests).toHaveLength(14);
  expect(providerErrors).toEqual([]);
  const noReceiptMessages = new Database(path.join(fixtureRoot, 'data', 'db', 'messages.db'));
  try {
    const completedNoReceiptHandoff = noReceiptMessages.prepare(
      'SELECT id,session_id,state FROM bot_group_handoffs WHERE target_bot_id=? AND payload LIKE ? ORDER BY created_at DESC LIMIT 1',
    ).get(profile.profile.id, '%' + secondDraftId + '%') as { id: string; session_id: string; state: string } | undefined;
    expect(completedNoReceiptHandoff?.state).toBe('completed');
    const reviewerSession = noReceiptMessages.prepare(
      'SELECT session_id FROM bot_handoff_session_origins WHERE handoff_id=?',
    ).get(completedNoReceiptHandoff!.id) as { session_id: string };
    const answer = noReceiptMessages.prepare(
      'SELECT m.content FROM bot_group_handoffs h JOIN bot_group_messages m ON m.id=h.result_message_id WHERE h.id=?',
    ).get(completedNoReceiptHandoff.id) as { content: string };
    expect(answer.content).toContain('SYNTHETIC_REVIEW_NO_RECEIPT');
    expect(answer.content).toContain('did not persist a valid review receipt');
    expect(noReceiptMessages.prepare(
      'SELECT state FROM product_session_inputs WHERE session_id=? ORDER BY created_at DESC LIMIT 1',
    ).get(reviewerSession.session_id)).toEqual({ state: 'completed' });
  } finally {
    noReceiptMessages.close();
  }
}, 90_000);
