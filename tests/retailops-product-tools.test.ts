import { once } from 'node:events';
import { createServer } from 'node:http';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vitest';
import {
  openRetailOpsDatabase,
  SqliteBatchRepository,
  SqliteEvidenceRepository,
  SqlitePolicyRepository,
  SqliteProductRepository,
} from '../apps/retailops/dist/index.js';

async function waitFor(
  check: () => Promise<boolean> | boolean,
  timeoutMs = 30_000,
) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('RetailOps Product Runtime assertion timed out');
}

function seedRetailOpsDatabase(file: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const database = openRetailOpsDatabase(file);
  try {
    const evidence = {
      contractVersion: '0.3.0',
      id: 'evidence-retailops-runtime-fixture',
      snapshotId: 'snapshot-retailops-runtime-fixture',
      locator: 'fixture/product-record',
      observedAt: '2026-11-30T00:00:00Z',
      sourceKind: 'SIMULATED',
      scenarioId: 'scenario-retailops-runtime-fixture',
      seed: 'retailops-runtime-fixture-seed',
      generatorVersion: 'fixture-v1',
    };
    const product = {
      contractVersion: '0.3.0',
      id: 'product-retailops-runtime-fixture',
      baseUnitCode: 'EACH',
      evidenceIds: [evidence.id],
    };
    const batch = {
      contractVersion: '0.3.0',
      id: 'batch-retailops-runtime-fixture',
      productId: product.id,
      expiry: {
        basis: 'DATE_ONLY',
        value: '2026-12-31',
        timeZone: 'UTC',
      },
      qualityStatus: 'PASS',
      stockBalance: {
        physicalOnHand: { value: '8', unitCode: 'EACH' },
        unavailable: { value: '1', unitCode: 'EACH' },
        availableToSell: { value: '6', unitCode: 'EACH' },
        reserved: { value: '1', unitCode: 'EACH' },
      },
      evidenceIds: [evidence.id],
    };
    const policy = {
      contractVersion: '0.3.0',
      id: 'policy-retailops-runtime-fixture',
      revision: 'policy-fixture-v1',
      evidenceIds: [evidence.id],
    };
    new SqliteEvidenceRepository(database).save(evidence);
    new SqliteProductRepository(database).save(product);
    new SqliteBatchRepository(database).save(batch);
    new SqlitePolicyRepository(database).save(policy);
  } finally {
    database.close();
    fs.chmodSync(file, 0o600);
  }
}

test('Product Runtime exposes only authorized RetailOps reads and persists the tool trace (synthetic Provider)', async () => {
  const root = fs.mkdtempSync(path.join('/tmp', 'retailops-product-tools-'));
  const repository = process.cwd();
  const providerRequests: Record<string, any>[] = [];
  let observedToolResult = '';
  let webPort = 0;
  let origin = '';
  let child: ChildProcess | undefined;
  let cookie = '';
  const provider = createServer(async (request, response) => {
    let raw = '';
    for await (const chunk of request) raw += chunk;
    const body = JSON.parse(raw) as Record<string, any>;
    providerRequests.push(body);
    const messages = Array.isArray(body.messages) ? body.messages : [];
    const toolResults = messages.filter(
      (message: Record<string, unknown>) => message.role === 'tool',
    );
    const toolNames = ((body.tools ?? []) as Record<string, any>[]).map(
      (tool) => tool.function?.name,
    );
    expect(toolNames).toContain('retailops_get_product');
    expect(toolNames).toContain('retailops_get_batch');
    expect(toolNames).toContain('retailops_estimate_demand');
    expect(toolNames).toContain('retailops_measure_markdown');
    expect(
      toolNames.some((name) =>
        /(^|_)(bash|sql|mcp|purchase|write)(_|$)/iu.test(name),
      ),
    ).toBe(false);
    const delta = toolResults.length
      ? (() => {
          observedToolResult = String(toolResults[0].content ?? '');
          return {
            role: 'assistant',
            content: 'RETAILOPS_PRODUCT_TOOL_TRACE_COMPLETE',
          };
        })()
      : {
          role: 'assistant',
          tool_calls: [
            {
              index: 0,
              id: 'retailops-product-read-1',
              type: 'function',
              function: {
                name: 'retailops_get_product',
                arguments: JSON.stringify({
                  productId: 'product-retailops-runtime-fixture',
                }),
              },
            },
          ],
        };
    const packet = (value: unknown, finish: string | null) =>
      'data: ' +
      JSON.stringify({
        id: 'retailops-synthetic-completion',
        object: 'chat.completion.chunk',
        created: 1,
        model: 'retailops-fixture-model',
        choices: [{ index: 0, delta: value, finish_reason: finish }],
      }) +
      '\n\n';
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.end(
      packet(delta, null) +
        packet({}, 'tool_calls' in delta ? 'tool_calls' : 'stop') +
        'data: [DONE]\n\n',
    );
  });
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  const providerPort = (provider.address() as net.AddressInfo).port;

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
      body: (await response.json()) as Record<string, any>,
      response,
    };
  }

  async function start() {
    let listening = false;
    child = spawn(
      process.execPath,
      [
        '--import',
        path.join(repository, 'tests/helpers/announce-listening.mjs'),
        path.join(repository, 'dist/index.js'),
      ],
      {
        cwd: root,
        env: {
          PATH: process.env.PATH,
          HOME: path.join(root, 'home'),
          WEB_PORT: String(webPort),
          TZ: 'UTC',
          MINICLAW_WEB_BIND_LOOPBACK: 'true',
          MINICLAW_DURABLE_RUNTIME: 'true',
          MINICLAW_RETAILOPS_READ_STORE_IDS: '7',
          PLUGIN_AUTO_SCAN: 'false',
        },
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      },
    );
    child.stdout?.on('data', () => {});
    child.stderr?.on('data', () => {});
    child.on('message', (raw: unknown) => {
      const value = raw as {
        type?: string;
        pid?: number;
        root?: string;
        port?: number;
      };
      if (
        value.type !== 'miniclaw_fixture_listening_v1' ||
        value.pid !== child?.pid ||
        value.root !== root ||
        !Number.isInteger(value.port) ||
        value.port! <= 0 ||
        value.port! > 65535 ||
        (webPort !== 0 && value.port !== webPort)
      )
        return;
      webPort = value.port!;
      origin = 'http://127.0.0.1:' + webPort;
      listening = true;
    });
    await waitFor(async () => {
      if (child?.exitCode !== null && child?.exitCode !== undefined)
        throw new Error('Product server exited with code ' + child.exitCode);
      if (!listening) return false;
      try {
        return (await request('/api/health')).status === 200;
      } catch {
        return false;
      }
    }, 120_000);
  }

  async function stop() {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const current = child;
    const closed = once(current, 'close');
    current.kill('SIGTERM');
    const timer = setTimeout(() => current.kill('SIGKILL'), 10_000);
    await closed;
    clearTimeout(timer);
    child = undefined;
  }

  try {
    for (const directory of [
      path.join(root, 'home'),
      path.join(root, 'config'),
    ])
      fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(root, 'config/default-groups.json'), '[]');
    fs.symlinkSync(
      path.join(repository, 'node_modules'),
      path.join(root, 'node_modules'),
      'dir',
    );
    fs.symlinkSync(
      path.join(repository, 'container'),
      path.join(root, 'container'),
      'dir',
    );
    seedRetailOpsDatabase(path.join(root, 'data/retailops/retailops.sqlite'));

    await start();
    const setup = await request('/api/auth/setup', 'POST', {
      username: 'retailops_admin_fixture',
      password: 'Fixture9!' + randomBytes(24).toString('hex'),
    });
    expect(setup.status).toBe(201);
    cookie = setup.response.headers.get('set-cookie')!.split(';')[0];
    const configured = await request('/api/config/claude/providers', 'POST', {
      name: 'Synthetic RetailOps Product Provider',
      type: 'third_party',
      anthropicBaseUrl: 'http://127.0.0.1:' + providerPort + '/v1',
      anthropicApiKey: 'synthetic-provider-fixture-only',
      anthropicModel: 'retailops-fixture-model',
      customEnv: { MINICLAW_MODEL_API: 'openai-completions' },
    });
    expect(configured.status).toBe(201);
    const groups = (await request('/api/groups')).body.groups as Record<
      string,
      { folder: string }
    >;
    const jid = Object.keys(groups).find((value) => value.startsWith('web:'))!;
    const created = await request(
      '/api/groups/' + encodeURIComponent(jid) + '/sessions',
      'POST',
      { name: 'RetailOps read tool fixture', requestId: randomUUID() },
    );
    expect(created.status).toBe(200);
    const sessionId = created.body.session.id as string;
    expect(created.body.session.runtime_kind).toBe('pi-durable');

    const admitted = await request('/api/messages', 'POST', {
      chatJid: jid,
      agentId: sessionId,
      requestId: randomUUID(),
      content: 'Read the authorized RetailOps product fixture.',
      followUpBehavior: 'queue',
    });
    expect(admitted.status).toBe(200);
    const runtimeUrl =
      '/api/groups/' +
      encodeURIComponent(jid) +
      '/sessions/' +
      sessionId +
      '/runtime';
    await waitFor(async () =>
      (await request(runtimeUrl)).body.inputs?.some(
        (input: Record<string, unknown>) => input.state === 'completed',
      ),
    );
    expect(providerRequests).toHaveLength(2);
    expect(observedToolResult).toContain('FOUND');
    expect(observedToolResult).toContain('product-retailops-runtime-fixture');
    expect(observedToolResult).toContain('SIMULATED');
    expect(observedToolResult).not.toContain('FIXTURE_SECRET');

    const sessionDatabase = path.join(
      root,
      'data/db/durable-sessions',
      sessionId + '.sqlite',
    );
    const database = new DatabaseSync(sessionDatabase, { readOnly: true });
    try {
      const persistedEntries = database.prepare('SELECT * FROM entries').all();
      const persistedTrace = JSON.stringify(persistedEntries);
      expect(persistedTrace.includes('retailops_get_product')).toBe(true);
      expect(
        persistedTrace.includes('product-retailops-runtime-fixture') &&
          persistedTrace.includes('SIMULATED'),
      ).toBe(true);
    } finally {
      database.close();
    }
  } finally {
    await stop();
    provider.closeAllConnections();
    await new Promise<void>((resolve) => provider.close(() => resolve()));
    fs.rmSync(root, { recursive: true, force: true });
  }
});
