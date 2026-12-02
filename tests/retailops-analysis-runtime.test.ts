// Formal Product API + actual Node Durable service owner + deterministic local Anthropic provider.
// This proves protocol/authorization/persistence plumbing only; it is not autonomous-planning evidence.
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type ServerResponse } from 'node:http';
import { randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { afterEach, expect, test } from 'vitest';
import { assertRetailOpsAnalysisTool, retailOpsAnalysisConfig } from '../src/personal-agent/retailops-analysis-policy.js';
import {
  openRetailOpsDatabase,
  SqliteBatchRepository,
  SqliteEvidenceRepository,
  SqlitePolicyRepository,
  SqliteProductRepository,
} from '../apps/retailops/dist/index.js';
import {
  analysisBatchFixture,
  analysisEvidenceFixture,
  analysisPolicyFixture,
  analysisProductFixture,
  analysisScopeFixture,
} from '../apps/retailops/test/fixtures/analysis-scenarios.js';

let root = '';
const repository = process.cwd();
let webPort = 0;
let origin = '';
let child: ChildProcess | undefined;
let cookie = '';
let providerPort = 0;
const capturedRequests: Record<string, any>[] = [];
const toolCalls: { name: string; input: Record<string, unknown> }[] = [];
let temporaryProvider: ReturnType<typeof createServer> | undefined;
const held = new Set<ServerResponse>();

const validAnalysisEnv = {
  NODE_ENV: 'test',
  MINICLAW_DURABLE_RUNTIME: 'true',
  MINICLAW_RETAILOPS_ANALYSIS_MODE: 'true',
  MINICLAW_RETAILOPS_READ_STORE_IDS: '7',
  MINICLAW_RETAILOPS_ANALYSIS_SCOPE: JSON.stringify(analysisScopeFixture),
  MINICLAW_RETAILOPS_ANALYSIS_PROVIDER_ID: 'fixture-provider',
  MINICLAW_RETAILOPS_ANALYSIS_MODEL_ID: 'fixture-model',
  MINICLAW_RETAILOPS_ANALYSIS_API: 'anthropic-messages',
  MINICLAW_RETAILOPS_ANALYSIS_BASE_URL: 'http://127.0.0.1:45123/anthropic',
} as NodeJS.ProcessEnv;

test('RetailOps Analysis admission fails closed on invalid scope/runtime and keeps an exact tool allowlist', () => {
  expect(retailOpsAnalysisConfig({}, 'linux')).toBeUndefined();
  expect(retailOpsAnalysisConfig(validAnalysisEnv, 'linux')?.scope).toEqual(analysisScopeFixture);
  expect(() => retailOpsAnalysisConfig({ ...validAnalysisEnv, MINICLAW_DURABLE_RUNTIME: 'false' }, 'linux'))
    .toThrow('requires Linux Node Durable');
  expect(() => retailOpsAnalysisConfig({ ...validAnalysisEnv, MINICLAW_RETAILOPS_READ_STORE_IDS: '7,8' }, 'linux'))
    .toThrow('store allowlist mismatch');
  expect(() => retailOpsAnalysisConfig({ ...validAnalysisEnv, MINICLAW_RETAILOPS_ANALYSIS_SCOPE: '{"storeId":7}' }, 'linux'))
    .toThrow('scope configuration rejected');
  expect(() => retailOpsAnalysisConfig({
    ...validAnalysisEnv,
    NODE_ENV: 'production',
    MINICLAW_RETAILOPS_ANALYSIS_MODEL_ID: 'unapproved-model',
  }, 'linux')).toThrow('pinned DeepSeek');
  for (const tool of [
    'retailops_get_product', 'retailops_get_batch', 'retailops_estimate_demand',
    'retailops_measure_markdown', 'retailops_submit_analysis_draft',
  ]) expect(() => assertRetailOpsAnalysisTool(tool)).not.toThrow();
  for (const tool of ['read_workspace_file', 'create_approved_artifact', 'Bash', 'Write', 'mcp__*'])
    expect(() => assertRetailOpsAnalysisTool(tool)).toThrow('RETAILOPS_ANALYSIS_TOOL_DENIED');
});


afterEach(async () => {
  if (child && child.exitCode === null && child.signalCode === null) {
    const closed = once(child, 'close');
    child.kill('SIGTERM');
    const timer = setTimeout(() => child?.kill('SIGKILL'), 10_000);
    await closed;
    clearTimeout(timer);
  }
  if (temporaryProvider?.listening) {
    const closed = once(temporaryProvider, 'close');
    temporaryProvider.close();
    for (const response of held) response.destroy();
    await closed;
  }
  fs.rmSync(root, { recursive: true, force: true });
});

function waitFor(check: () => Promise<boolean> | boolean, timeoutMs = 120_000) {
  return (async () => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await check()) return;
      await delay(100);
    }
    throw new Error('RetailOps Product Runtime fixture timed out');
  })();
}

async function request(url: string, method = 'GET', body?: unknown) {
  const response = await fetch(origin + url, {
    method,
    headers: {
      ...(cookie ? { cookie } : {}),
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(10_000),
  });
  return {
    status: response.status,
    body: await response.json() as Record<string, any>,
    response,
  };
}

function findAnalysisResultRef(value: unknown): string | undefined {
  if (typeof value === 'string') {
    try { return findAnalysisResultRef(JSON.parse(value)); } catch { return undefined; }
  }
  if (!value || typeof value !== 'object') return undefined;
  if (Array.isArray(value)) {
    for (const item of value) {
      const result = findAnalysisResultRef(item);
      if (result) return result;
    }
    return undefined;
  }
  const row = value as Record<string, unknown>;
  if (typeof row.analysisResultRef === 'string') return row.analysisResultRef;
  for (const item of Object.values(row)) {
    const result = findAnalysisResultRef(item);
    if (result) return result;
  }
  return undefined;
}

function event(name: string, data: unknown): string {
  return `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
}

function messageSse(input: { type: 'tool'; name: string; id: string; args: Record<string, unknown> } | { type: 'text'; text: string }, callOrdinal: number): string {
  const packets = [event('message_start', {
    type: 'message_start',
    message: {
      id: 'msg-retail-fixture-' + callOrdinal,
      type: 'message',
      role: 'assistant',
      model: 'fixture-analysis-model',
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 250, output_tokens: 0 },
    },
  })];
  if (input.type === 'tool') {
    const argumentsJson = JSON.stringify(input.args);
    packets.push(event('content_block_start', {
      type: 'content_block_start', index: 0,
      content_block: { type: 'tool_use', id: input.id, name: input.name, input: {} },
    }));
    packets.push(event('content_block_delta', {
      type: 'content_block_delta', index: 0,
      delta: { type: 'input_json_delta', partial_json: argumentsJson },
    }));
    packets.push(event('content_block_stop', { type: 'content_block_stop', index: 0 }));
  } else {
    packets.push(event('content_block_start', {
      type: 'content_block_start', index: 0,
      content_block: { type: 'text', text: '' },
    }));
    packets.push(event('content_block_delta', {
      type: 'content_block_delta', index: 0,
      delta: { type: 'text_delta', text: input.text },
    }));
    packets.push(event('content_block_stop', { type: 'content_block_stop', index: 0 }));
  }
  packets.push(event('message_delta', {
    type: 'message_delta',
    delta: { stop_reason: input.type === 'tool' ? 'tool_use' : 'end_turn', stop_sequence: null },
    usage: { output_tokens: 120 },
  }));
  packets.push(event('message_stop', { type: 'message_stop' }));
  return packets.join('');
}

async function start(analysis?: { providerId: string; baseUrl: string }) {
  let listening = false;
  child = spawn(process.execPath, [
    '--import', path.join(repository, 'tests/helpers/announce-listening.mjs'),
    path.join(repository, 'dist/index.js'),
  ], {
    cwd: root,
    env: {
      PATH: process.env.PATH,
      HOME: path.join(root, 'home'),
      WEB_PORT: String(webPort),
      TZ: 'UTC',
      NODE_ENV: 'test',
      MINICLAW_DURABLE_RUNTIME: 'true',
      MINICLAW_PERSONAL_GOALS: 'false',
      MINICLAW_RETAILOPS_READ_STORE_IDS: '7',
      PLUGIN_AUTO_SCAN: 'false',
      ...(analysis ? {
        MINICLAW_RETAILOPS_ANALYSIS_MODE: 'true',
        MINICLAW_RETAILOPS_ANALYSIS_SCOPE: JSON.stringify(analysisScopeFixture),
        MINICLAW_RETAILOPS_ANALYSIS_PROVIDER_ID: analysis.providerId,
        MINICLAW_RETAILOPS_ANALYSIS_MODEL_ID: 'fixture-analysis-model',
        MINICLAW_RETAILOPS_ANALYSIS_API: 'anthropic-messages',
        MINICLAW_RETAILOPS_ANALYSIS_BASE_URL: analysis.baseUrl,
      } : {}),
    },
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  child.on('message', (raw: unknown) => {
    const value = raw as { type?: string; pid?: number; root?: string; port?: number };
    if (value.type !== 'miniclaw_fixture_listening_v1' || value.pid !== child?.pid
      || value.root !== root || !Number.isInteger(value.port) || value.port! <= 0 || value.port! > 65535
      || (webPort !== 0 && value.port !== webPort)) return;
    webPort = value.port!;
    origin = `http://127.0.0.1:${webPort}`;
    listening = true;
  });
  await waitFor(async () => {
    if (child?.exitCode !== null && child?.exitCode !== undefined)
      throw new Error('RetailOps fixture server exited with ' + child.exitCode);
    if (!listening) return false;
    try { return (await request('/api/health')).status === 200; } catch { return false; }
  });
}

function seedRetailOpsData() {
  const directory = path.join(root, 'data', 'retailops');
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  fs.chmodSync(directory, 0o700);
  const file = path.join(directory, 'retailops.sqlite');
  const database = openRetailOpsDatabase(file);
  try {
    const evidence = new SqliteEvidenceRepository(database);
    const products = new SqliteProductRepository(database);
    const batches = new SqliteBatchRepository(database);
    const policies = new SqlitePolicyRepository(database);
    evidence.save(analysisEvidenceFixture);
    products.save(analysisProductFixture);
    batches.save(analysisBatchFixture);
    policies.save(analysisPolicyFixture);
  } finally {
    database.close();
    fs.chmodSync(file, 0o600);
  }
}

test('formal Product API exposes only the isolated analysis tools and persists a synthetic NO_ACTION draft', async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'retailops-analysis-http-'));
  fs.mkdirSync(path.join(root, 'home'));
  fs.mkdirSync(path.join(root, 'config'));
  fs.writeFileSync(path.join(root, 'config/default-groups.json'), '[]');
  fs.symlinkSync(path.join(repository, 'node_modules'), path.join(root, 'node_modules'), 'dir');
  fs.symlinkSync(path.join(repository, 'container'), path.join(root, 'container'), 'dir');

  temporaryProvider = createServer(async (incoming, outgoing) => {
    let raw = '';
    for await (const chunk of incoming) raw += chunk;
    const body = JSON.parse(raw) as Record<string, any>;
    capturedRequests.push(body);
    const ordinal = capturedRequests.length;
    let response: ReturnType<typeof messageSse>;
    if (ordinal === 1) {
      response = messageSse({
        type: 'tool', name: 'retailops_get_product', id: 'toolu-read-product',
        args: { productId: analysisScopeFixture.productId },
      }, ordinal);
    } else if (ordinal === 2) {
      const resultRef = findAnalysisResultRef(body.messages);
      if (!resultRef) throw new Error('Synthetic provider did not observe the prior native Tool Result');
      const args = {
        disposition: 'NO_ACTION',
        rationale: '合成协议验证：继续观察。',
        uncertainties: ['此结论来自合成 Provider，不是自主经营分析。'],
        resultRefs: [resultRef],
      };
      toolCalls.push({ name: 'retailops_submit_analysis_draft', input: args });
      response = messageSse({ type: 'tool', name: 'retailops_submit_analysis_draft', id: 'toolu-submit-draft', args }, ordinal);
    } else {
      response = messageSse({ type: 'text', text: 'SYNTHETIC_RETAIL_ANALYSIS_COMPLETE' }, ordinal);
    }
    outgoing.writeHead(200, { 'content-type': 'text/event-stream' });
    outgoing.end(response);
  });
  temporaryProvider.listen(0, '127.0.0.1');
  await once(temporaryProvider, 'listening');
  providerPort = (temporaryProvider.address() as net.AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${providerPort}/anthropic`;

  // Bootstrap the isolated admin and synthetic Provider before enabling the analysis capability.
  await start();
  const setup = await request('/api/auth/setup', 'POST', {
    username: 'retail_analysis_fixture',
    password: `Fixture9!${randomBytes(24).toString('hex')}`,
  });
  expect(setup.status).toBe(201);
  cookie = setup.response.headers.get('set-cookie')!.split(';')[0]!;
  const provider = await request('/api/config/claude/providers', 'POST', {
    name: 'RETAIL-06 local synthetic Provider',
    type: 'third_party',
    anthropicBaseUrl: baseUrl,
    anthropicApiKey: 'synthetic-fixture-token',
    anthropicModel: 'fixture-analysis-model',
    customEnv: { MINICLAW_MODEL_API: 'anthropic-messages', MINICLAW_MODEL_MAX_OUTPUT_TOKENS: '4096' },
  });
  expect(provider.status).toBe(201);
  const providerId = String(provider.body.id);
  expect(providerId).toMatch(/^[a-f0-9]{16}$/iu);
  expect((await request('/api/config/claude/default', 'PUT', { providerId })).status).toBe(200);
  seedRetailOpsData();

  const old = child!;
  const closed = once(old, 'close');
  old.kill('SIGTERM');
  await closed;
  child = undefined;
  await start({ providerId, baseUrl });

  const groupsResponse = await request('/api/groups');
  expect(groupsResponse.status).toBe(200);
  const groups = groupsResponse.body.groups as Record<string, { folder: string }>;
  const jid = Object.keys(groups).find((value) => value.startsWith('web:'))!;
  const session = await request(`/api/groups/${encodeURIComponent(jid)}/sessions`, 'POST', {
    name: 'RETAIL-06 synthetic N2', requestId: randomUUID(), runtime: 'node-durable',
  });
  expect(session.status).toBe(200);
  const sessionId = String(session.body.session.id);
  expect(session.body.session.runtime_kind).toBe('pi-durable');

  const message = await request('/api/messages', 'POST', {
    chatJid: jid,
    agentId: sessionId,
    requestId: randomUUID(),
    content: 'Synthetic contract check. Read the product fixture, create an explicit NO_ACTION draft, then report completion.',
    followUpBehavior: 'queue',
  });
  expect(message.status).toBe(200);
  expect(message.body.runtime).toBe('pi-durable');
  const runtimeUrl = `/api/groups/${encodeURIComponent(jid)}/sessions/${sessionId}/runtime`;
  await waitFor(async () => {
    const snapshot = await request(runtimeUrl);
    return snapshot.status === 200 && snapshot.body.inputs?.some((input: { state: string }) => input.state === 'completed');
  });

  expect(capturedRequests).toHaveLength(3);
  const visibleTools = capturedRequests[0]!.tools.map((tool: { name: string }) => tool.name).sort();
  expect(visibleTools).toEqual([
    'retailops_estimate_demand',
    'retailops_get_batch',
    'retailops_get_product',
    'retailops_measure_markdown',
    'retailops_submit_analysis_draft',
  ]);
  expect(toolCalls).toHaveLength(1);
  expect(toolCalls[0]!.name).toBe('retailops_submit_analysis_draft');
  const completedRuntime = await request(runtimeUrl);
  const database = openRetailOpsDatabase(path.join(root, 'data', 'retailops', 'retailops.sqlite'));
  try {
    const drafts = database.prepare('SELECT payload FROM drafts').all() as { payload: string }[];
    const revisions = database.prepare('SELECT payload FROM draft_revisions').all() as { payload: string }[];
    expect(drafts).toHaveLength(1);
    expect(revisions).toHaveLength(1);
    expect(JSON.parse(drafts[0]!.payload)).toMatchObject({ status: 'DRAFTED', operationIds: [], analysisDecision: { disposition: 'NO_ACTION' } });
    const revision = JSON.parse(revisions[0]!.payload);
    expect(revision).toMatchObject({ initialStatus: 'DRAFTED', content: { operations: [], analysisDecision: { disposition: 'NO_ACTION' } } });
    expect(revision.trace).toMatchObject({ sessionId, taskId: expect.stringMatching(/^submission-\d+$/u) });
    expect(revision.trace.toolCallIds).toEqual(expect.arrayContaining(['toolu-read-product', 'toolu-submit-draft']));
    expect(revision.content.analysisDecision.evidenceBindings[0]).toMatchObject({
      sessionId, taskId: revision.trace.taskId, submissionId: expect.any(Number),
      generationTaskId: expect.any(Number), toolTaskId: expect.any(Number),
      toolCallId: 'toolu-read-product', resultRef: expect.any(String),
    });
    expect(database.prepare('SELECT id FROM operations').all()).toHaveLength(0);
  } finally {
    database.close();
  }
  const ledger = JSON.parse(fs.readFileSync(path.join(root, 'data', 'db', 'retailops', 'retail-06', 'model-budgets', 'instance.json'), 'utf8')) as { calls: { state: string; usage?: { output: number } }[] };
  expect(ledger.calls).toHaveLength(3);
  expect(ledger.calls.every((call) => call.state === 'confirmed')).toBe(true);
  expect(ledger.calls.reduce((total, call) => total + (call.usage?.output ?? 0), 0)).toBe(360);
});
