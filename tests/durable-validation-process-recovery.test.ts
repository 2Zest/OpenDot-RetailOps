import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type ServerResponse } from 'node:http';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { expect, test, vi } from 'vitest';
import { waitAtDurableValidationTestBarrier } from '../src/personal-agent/durable-validation-test-barrier.js';
import { reserveDurableValidationModelRequest } from '../src/personal-agent/durable-validation-budget.js';

type BarrierMessage = {
  type?: string;
  sessionId?: string;
  confirmedRequests?: number;
  callStates?: string[];
};

type NativeState = {
  conversations: number[];
  submissions: number[];
  tasks: number[];
  entries: string[];
  taskRows: Array<{ id: number; status: string; record: string }>;
};

test('allows the synchronization barrier in development without test-mode safety bypass', async () => {
  const storeDir = fs.mkdtempSync(
    path.join(os.tmpdir(), 'durable-validation-development-barrier-'),
  );
  fs.chmodSync(storeDir, 0o700);
  const sessionId = randomUUID();
  const configFingerprint = 'a'.repeat(64);
  const reservation = reserveDurableValidationModelRequest({
    storeDir,
    sessionId,
    configFingerprint,
    modelId: 'fixture-model',
    request: { contextBytes: 16, maxOutputTokens: 10 },
  });
  reservation.dispatch();
  reservation.settle({
    kind: 'done',
    usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0 },
  });

  const configPath = path.join(
    storeDir,
    'retailops/00b-02v/test-barriers/development.json',
  );
  fs.mkdirSync(path.dirname(configPath), { recursive: true, mode: 0o700 });
  fs.chmodSync(path.dirname(configPath), 0o700);
  fs.writeFileSync(
    configPath,
    JSON.stringify({ sessionId, afterConfirmedRequests: 1 }),
    { mode: 0o600 },
  );

  const originalSend = Object.getOwnPropertyDescriptor(process, 'send');
  const send = vi.fn();
  Object.defineProperty(process, 'send', { configurable: true, value: send });

  vi.stubEnv('NODE_ENV', 'development');
  vi.stubEnv('MINICLAW_DURABLE_RUNTIME', 'true');
  vi.stubEnv('MINICLAW_DURABLE_VALIDATION_MODE', 'readonly_fixture');
  vi.stubEnv('MINICLAW_DURABLE_VALIDATION_TEST_BARRIER_CONFIG', configPath);
  try {
    void waitAtDurableValidationTestBarrier({
      storeDir,
      sessionId,
      configFingerprint,
    });
    expect(send).toHaveBeenCalledWith({
      type: 'miniclaw_durable_validation_test_barrier_v1',
      sessionId,
      confirmedRequests: 1,
      callStates: ['confirmed'],
    });

    vi.stubEnv('NODE_ENV', 'production');
    await expect(
      waitAtDurableValidationTestBarrier({
        storeDir,
        sessionId,
        configFingerprint,
      }),
    ).rejects.toThrow('Durable validation test barrier is unavailable');
    expect(send).toHaveBeenCalledTimes(1);
  } finally {
    vi.unstubAllEnvs();
    if (originalSend) Object.defineProperty(process, 'send', originalSend);
    else delete (process as NodeJS.Process & { send?: unknown }).send;
    fs.rmSync(storeDir, { recursive: true, force: true });
  }
});

test('recovers the same readonly Durable run after a deterministic pre-reservation barrier (synthetic provider)', async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), 'durable-validation-recovery-'),
  );
  const repository = process.cwd();
  let webPort = 0;
  let origin = '';
  let child: ChildProcess | undefined;
  let cookie = '';
  const requests: Record<string, any>[] = [];
  const childOutput: string[] = [];
  const barrierConfigPath = path.join(
    root,
    'data/db/retailops/00b-02v/test-barriers/recovery.json',
  );
  const providerActive = new Set<ServerResponse>();
  let providerCallSequence = 0;

  const provider = createServer(async (request, response) => {
    providerActive.add(response);
    response.once('close', () => providerActive.delete(response));
    let raw = '';
    for await (const chunk of request) raw += chunk;
    const body = JSON.parse(raw) as Record<string, any>;
    requests.push(body);
    providerCallSequence += 1;
    const messages = Array.isArray(body.messages) ? body.messages : [];
    let lastUser = -1;
    for (let index = messages.length - 1; index >= 0; index--) {
      if (messages[index].role === 'user') {
        lastUser = index;
        break;
      }
    }
    const toolResults = messages
      .slice(lastUser + 1)
      .filter(
        (message: Record<string, unknown>) => message.role === 'tool',
      ).length;
    const delta =
      toolResults > 0
        ? { role: 'assistant', content: 'SYNTHETIC_NATIVE_RECOVERY_COMPLETE' }
        : {
            role: 'assistant',
            tool_calls: [
              {
                index: 0,
                id: 'recovery-read-fixture-a',
                type: 'function',
                function: {
                  name: 'read_workspace_file',
                  arguments: JSON.stringify({ path: 'fixture-a.txt' }),
                },
              },
            ],
          };
    const packet = (value: unknown, finish: string | null) =>
      'data: ' +
      JSON.stringify({
        id: 'recovery-fixture-completion-' + providerCallSequence,
        object: 'chat.completion.chunk',
        created: 1,
        model: 'fixture-model',
        choices: [{ index: 0, delta: value, finish_reason: finish }],
      }) +
      '\n\n';
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.end(
      packet(delta, null) +
        packet({}, 'tool_calls' in delta ? 'tool_calls' : 'stop') +
        'data: ' +
        JSON.stringify({
          id: 'recovery-fixture-usage-' + providerCallSequence,
          object: 'chat.completion.chunk',
          created: 1,
          model: 'fixture-model',
          choices: [],
          usage: { prompt_tokens: 240, completion_tokens: 20 },
        }) +
        '\n\ndata: [DONE]\n\n',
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
          NODE_ENV: 'test',
          WEB_PORT: String(webPort),
          TZ: 'UTC',
          MINICLAW_WEB_BIND_LOOPBACK: 'true',
          MINICLAW_DURABLE_RUNTIME: 'true',
          MINICLAW_DURABLE_VALIDATION_MODE: 'readonly_fixture',
          MINICLAW_DURABLE_VALIDATION_TEST_BARRIER_CONFIG: barrierConfigPath,
          PLUGIN_AUTO_SCAN: 'false',
        },
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      },
    );
    const currentChild = child;
    currentChild.stdout?.on('data', (chunk: Buffer) =>
      childOutput.push(chunk.toString()),
    );
    currentChild.stderr?.on('data', (chunk: Buffer) =>
      childOutput.push(chunk.toString()),
    );
    currentChild.on('message', (raw: unknown) => {
      const value = raw as {
        type?: string;
        pid?: number;
        root?: string;
        port?: number;
      };
      if (
        value.type !== 'miniclaw_fixture_listening_v1' ||
        value.pid !== currentChild.pid ||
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
      if (currentChild.exitCode !== null && currentChild.exitCode !== undefined)
        throw new Error(
          'Product server exited: ' +
            currentChild.exitCode +
            ' / ' +
            childOutput.slice(-20).join(''),
        );
      if (!listening) return false;
      try {
        return (await request('/api/health')).status === 200;
      } catch {
        return false;
      }
    }, 120_000);
  }

  async function stop(signal: NodeJS.Signals) {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const stopping = child;
    const closed = once(stopping, 'close');
    stopping.kill(signal);
    const timer = setTimeout(() => stopping.kill('SIGKILL'), 10_000);
    await closed;
    clearTimeout(timer);
    child = undefined;
  }

  function waitForBarrier(
    target: ChildProcess,
    sessionId: string,
  ): Promise<BarrierMessage> {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(
        () =>
          finish(new Error('Timed out waiting for pre-reservation barrier')),
        30_000,
      );
      const onMessage = (raw: unknown) => {
        const message = raw as BarrierMessage;
        if (
          message.type === 'miniclaw_durable_validation_test_barrier_v1' &&
          message.sessionId === sessionId
        )
          finish(undefined, message);
      };
      const onExit = () =>
        finish(new Error('Product server exited before the recovery barrier'));
      function finish(error?: Error, message?: BarrierMessage) {
        clearTimeout(timeout);
        target.off('message', onMessage);
        target.off('exit', onExit);
        if (error) reject(error);
        else resolve(message!);
      }
      target.on('message', onMessage);
      target.once('exit', onExit);
    });
  }

  function readNativeState(databasePath: string): NativeState {
    const database = new DatabaseSync(databasePath);
    try {
      database.exec('PRAGMA query_only=ON;');
      const conversations = database
        .prepare('SELECT id FROM conversations ORDER BY id')
        .all() as Array<{ id: number }>;
      const submissions = database
        .prepare('SELECT id FROM submissions ORDER BY id')
        .all() as Array<{ id: number }>;
      const taskRows = database
        .prepare('SELECT id, status, record FROM tasks ORDER BY id')
        .all() as NativeState['taskRows'];
      const entries = database
        .prepare('SELECT record FROM entries ORDER BY id')
        .all() as Array<{ record: string }>;
      return {
        conversations: conversations.map((row) => row.id),
        submissions: submissions.map((row) => row.id),
        tasks: taskRows.map((row) => row.id),
        entries: entries.map((row) => row.record),
        taskRows,
      };
    } finally {
      database.close();
    }
  }

  try {
    fs.mkdirSync(path.join(root, 'home'), { recursive: true, mode: 0o700 });
    fs.mkdirSync(path.join(root, 'config'), { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(root, 'config/default-groups.json'), '[]');
    const fixtureDir = path.join(root, 'data/retailops/00b-02v/fixtures');
    fs.mkdirSync(fixtureDir, { recursive: true, mode: 0o700 });
    fs.chmodSync(fixtureDir, 0o700);
    fs.mkdirSync(path.join(root, 'data/db'), { recursive: true, mode: 0o700 });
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
    fs.writeFileSync(path.join(fixtureDir, 'fixture-a.txt'), 'SAFE_FIXTURE_A');
    fs.writeFileSync(path.join(fixtureDir, 'fixture-b.txt'), 'SAFE_FIXTURE_B');

    await start();
    const setup = await request('/api/auth/setup', 'POST', {
      username: 'durable_recovery_admin',
      password: 'Fixture9!' + randomBytes(24).toString('hex'),
    });
    expect(setup.status).toBe(201);
    cookie = setup.response.headers.get('set-cookie')!.split(';')[0];

    const configured = await request('/api/config/claude/providers', 'POST', {
      name: 'Synthetic Durable recovery provider',
      type: 'third_party',
      anthropicBaseUrl: 'http://127.0.0.1:' + providerPort + '/v1',
      anthropicApiKey: 'synthetic-recovery-fixture-key',
      anthropicModel: 'fixture-model',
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
      { name: 'Deterministic recovery fixture session' },
    );
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    const sessionId = created.body.session.id as string;
    expect(created.body.session.runtime_kind).toBe('pi-durable');

    const barrierDirectory = path.dirname(barrierConfigPath);
    fs.mkdirSync(barrierDirectory, { recursive: true, mode: 0o700 });
    fs.chmodSync(barrierDirectory, 0o700);
    fs.writeFileSync(
      barrierConfigPath,
      JSON.stringify({ sessionId, afterConfirmedRequests: 1 }),
      { mode: 0o600 },
    );

    const requestId = 'durable-native-recovery-0001';
    const barrier = waitForBarrier(child!, sessionId);
    const admitted = await request('/api/messages', 'POST', {
      chatJid: jid,
      agentId: sessionId,
      requestId,
      content: 'Read fixture-a.txt and report its value.',
      followUpBehavior: 'queue',
    });
    expect(admitted.status).toBe(200);
    const barrierEvent = await barrier;
    expect(barrierEvent).toMatchObject({
      sessionId,
      confirmedRequests: 1,
      callStates: ['confirmed'],
    });
    expect(requests).toHaveLength(1);
    expect(providerActive.size).toBe(0);

    const budgetFile = path.join(
      root,
      'data/db/retailops/00b-02v/model-budgets/instance.json',
    );
    const beforeBudget = JSON.parse(fs.readFileSync(budgetFile, 'utf8')) as {
      calls: Array<{ id: string; state: string }>;
    };
    expect(beforeBudget.calls).toHaveLength(1);
    expect(beforeBudget.calls.map((call) => call.state)).toEqual(['confirmed']);

    const nativeDatabasePath = path.join(
      root,
      'data/db/durable-sessions',
      sessionId + '.sqlite',
    );
    const before = readNativeState(nativeDatabasePath);
    expect(JSON.stringify(before.entries)).toContain('SAFE_FIXTURE_A');
    expect(
      before.taskRows.some(
        (task) =>
          task.status === 'running' &&
          JSON.stringify(task.record).includes('checkpoint'),
      ),
      JSON.stringify(before.taskRows),
    ).toBe(true);
    expect(before.submissions).toHaveLength(1);
    expect(before.tasks.length).toBeGreaterThan(0);

    const stoppedChild = child!;
    await stop('SIGKILL');
    expect(stoppedChild.signalCode).toBe('SIGKILL');
    fs.unlinkSync(barrierConfigPath);

    await start();
    const runtimeUrl =
      '/api/groups/' +
      encodeURIComponent(jid) +
      '/sessions/' +
      encodeURIComponent(sessionId) +
      '/runtime';
    await waitFor(async () => {
      const snapshot = await request(runtimeUrl);
      return snapshot.body.inputs?.at(-1)?.state === 'completed';
    }, 60_000);
    const recovered = await request(runtimeUrl);
    expect(recovered.body.inputs).toHaveLength(1);
    expect(recovered.body.inputs[0]).toMatchObject({
      request_id: requestId,
      state: 'completed',
    });
    expect(requests).toHaveLength(2);
    expect(
      requests[1]!.messages.some((message: Record<string, unknown>) =>
        JSON.stringify(message).includes('SAFE_FIXTURE_A'),
      ),
    ).toBe(true);
    expect(
      requests[0]!.tools.map(
        (tool: Record<string, any>) => tool.function?.name,
      ),
    ).toEqual(['read_workspace_file']);

    const after = readNativeState(nativeDatabasePath);
    expect(after.conversations).toEqual(before.conversations);
    expect(after.submissions).toEqual(before.submissions);
    expect(after.tasks).toEqual(before.tasks);
    expect(
      after.entries.filter((record) => record.includes('SAFE_FIXTURE_A')),
    ).toHaveLength(1);

    const afterBudget = JSON.parse(fs.readFileSync(budgetFile, 'utf8')) as {
      calls: Array<{ id: string; state: string }>;
    };
    expect(afterBudget.calls).toHaveLength(2);
    expect(afterBudget.calls[0]!.id).toBe(beforeBudget.calls[0]!.id);
    expect(afterBudget.calls.map((call) => call.state)).toEqual([
      'confirmed',
      'confirmed',
    ]);
  } finally {
    await stop('SIGKILL');
    await new Promise<void>((resolve) => provider.close(() => resolve()));
    fs.rmSync(root, { recursive: true, force: true });
  }
});

async function waitFor(
  check: () => Promise<boolean> | boolean,
  timeoutMs = 60_000,
) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('Restricted Durable recovery timed out');
}
