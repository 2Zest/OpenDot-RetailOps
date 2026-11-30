import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { expect, test } from 'vitest';

async function waitFor(
  check: () => Promise<boolean> | boolean,
  timeoutMs = 60_000,
) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('Restricted Durable product acceptance timed out');
}

test('dedicated Durable validation limits tools and preserves its model budget across process restart (synthetic provider)', async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), 'durable-validation-product-'),
  );
  const repository = process.cwd();
  let webPort = 0;
  let origin = '';
  let child: ChildProcess | undefined;
  let cookie = '';
  const requests: Record<string, any>[] = [];
  const childOutput: string[] = [];
  const provider = createServer(async (request, response) => {
    let raw = '';
    for await (const chunk of request) raw += chunk;
    const body = JSON.parse(raw) as Record<string, any>;
    requests.push(body);
    const messages = Array.isArray(body.messages) ? body.messages : [];
    let lastUser = -1;
    for (let i = messages.length - 1; i >= 0; i--)
      if (messages[i].role === 'user') {
        lastUser = i;
        break;
      }
    const toolResults = messages
      .slice(lastUser + 1)
      .filter(
        (message: Record<string, unknown>) => message.role === 'tool',
      ).length;
    const toolNames = (body.tools ?? []).map(
      (tool: Record<string, any>) => tool.function?.name,
    );
    // Capture the exact model-visible tool surface for assertions below.
    void toolNames;
    const delta =
      toolResults >= 3
        ? { role: 'assistant', content: 'SYNTHETIC_VALIDATION_COMPLETE' }
        : {
            role: 'assistant',
            tool_calls: [
              {
                index: 0,
                id: 'restricted-read-' + (toolResults + 1),
                type: 'function',
                function: {
                  name: 'read_workspace_file',
                  arguments: JSON.stringify({
                    path:
                      toolResults === 0
                        ? 'fixture-a.txt'
                        : toolResults === 1
                          ? 'fixture-b.txt'
                          : '../outside.txt',
                  }),
                },
              },
            ],
          };
    const packet = (value: unknown, finish: string | null) =>
      'data: ' +
      JSON.stringify({
        id: 'validation-fixture-completion',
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
          id: 'validation-fixture-usage',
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
          PLUGIN_AUTO_SCAN: 'false',
        },
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      },
    );
    child.stdout?.on('data', (chunk: Buffer) =>
      childOutput.push(chunk.toString()),
    );
    child.stderr?.on('data', (chunk: Buffer) =>
      childOutput.push(chunk.toString()),
    );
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
        throw new Error(
          'Product server exited: ' +
            child.exitCode +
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
    const stopped = child;
    const closed = once(stopped, 'close');
    stopped.kill(signal);
    const timer = setTimeout(() => stopped.kill('SIGKILL'), 10_000);
    const receipt = await closed;
    clearTimeout(timer);
    child = undefined;
    return receipt;
  }

  async function createSession(jid: string, name: string) {
    const created = await request(
      '/api/groups/' + encodeURIComponent(jid) + '/sessions',
      'POST',
      { name },
    );
    expect(created.status).toBe(200);
    expect(created.body.session.runtime_kind).toBe('pi-durable');
    return created.body.session.id as string;
  }

  async function submitAndWait(
    jid: string,
    sessionId: string,
    content: string,
  ) {
    const admitted = await request('/api/messages', 'POST', {
      chatJid: jid,
      agentId: sessionId,
      requestId: randomUUID(),
      content,
      followUpBehavior: 'queue',
    });
    expect(admitted.status).toBe(200);
    const url =
      '/api/groups/' +
      encodeURIComponent(jid) +
      '/sessions/' +
      encodeURIComponent(sessionId) +
      '/runtime';
    await waitFor(async () => {
      const snapshot = await request(url);
      const state = snapshot.body.inputs?.at(-1)?.state;
      return state === 'completed' || state === 'failed';
    });
    return (await request(url)).body;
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
    fs.writeFileSync(
      path.join(root, 'outside.txt'),
      'OUTSIDE_FIXTURE_MUST_NOT_READ',
    );

    await start();
    const setup = await request('/api/auth/setup', 'POST', {
      username: 'durable_validation_admin',
      password: 'Fixture9!' + randomBytes(24).toString('hex'),
    });
    expect(setup.status).toBe(201);
    cookie = setup.response.headers.get('set-cookie')!.split(';')[0];

    const providerConfig = await request(
      '/api/config/claude/providers',
      'POST',
      {
        name: 'Synthetic Durable validation provider',
        type: 'third_party',
        anthropicBaseUrl: 'http://127.0.0.1:' + providerPort + '/v1',
        anthropicApiKey: 'synthetic-fixture-key',
        anthropicModel: 'fixture-model',
        customEnv: { MINICLAW_MODEL_API: 'openai-completions' },
      },
    );
    expect(providerConfig.status).toBe(201);
    const groups = (await request('/api/groups')).body.groups as Record<
      string,
      { folder: string }
    >;
    const jid = Object.keys(groups).find((value) => value.startsWith('web:'))!;
    const sessionId = await createSession(jid, 'Restricted fixture session');
    for (let turn = 0; turn < 3; turn++) {
      const fixtureRun = await submitAndWait(
        jid,
        sessionId,
        'Read the two named fixtures and test that the outside path is rejected. Turn ' +
          turn,
      );
      expect(fixtureRun.inputs.at(-1).state).toBe('completed');
    }
    expect(requests).toHaveLength(12);
    const modelSurface = requests.slice(0, 12).map((body) => ({
      tools: body.tools?.map(
        (tool: Record<string, any>) => tool.function?.name,
      ),
      maxTokens: body.max_tokens,
      maxCompletionTokens: body.max_completion_tokens,
    }));
    expect(modelSurface, JSON.stringify(modelSurface)).toEqual(
      Array.from({ length: 12 }, () => ({
        tools: ['read_workspace_file'],
        maxTokens: undefined,
        maxCompletionTokens: 256,
      })),
    );
    const returnedMessages = requests
      .slice(0, 12)
      .flatMap((body) => body.messages);
    expect(JSON.stringify(returnedMessages)).toContain('SAFE_FIXTURE_A');
    expect(JSON.stringify(returnedMessages)).toContain('SAFE_FIXTURE_B');
    expect(JSON.stringify(returnedMessages)).toContain(
      'DURABLE_VALIDATION_PATH_DENIED',
    );
    expect(fs.readFileSync(path.join(root, 'outside.txt'), 'utf8')).toBe(
      'OUTSIDE_FIXTURE_MUST_NOT_READ',
    );
    const budgetFile = path.join(
      root,
      'data/db/retailops/00b-02v/model-budgets/instance.json',
    );
    const persistedBudget = JSON.parse(fs.readFileSync(budgetFile, 'utf8'));
    expect(persistedBudget.calls).toHaveLength(12);
    expect(
      persistedBudget.calls.every(
        (call: Record<string, unknown>) => call.state === 'confirmed',
      ),
    ).toBe(true);
    expect(
      persistedBudget.calls.every(
        (call: Record<string, unknown>) =>
          call.modelId === 'fixture-model' &&
          (call.usage as Record<string, number>).input > 0 &&
          (call.usage as Record<string, number>).output > 0,
      ),
    ).toBe(true);
    expect(fs.statSync(budgetFile).mode & 0o777).toBe(0o600);
    expect(JSON.stringify(persistedBudget)).not.toMatch(
      /synthetic-fixture-key|SAFE_FIXTURE|outside.txt/iu,
    );

    await stop('SIGKILL');
    await start();
    const next = await request('/api/messages', 'POST', {
      chatJid: jid,
      agentId: sessionId,
      requestId: randomUUID(),
      content: 'A thirteenth provider request must be blocked after restart.',
      followUpBehavior: 'queue',
    });
    expect(next.status).toBe(200);
    await waitFor(async () => {
      const snapshot = await request(
        '/api/groups/' +
          encodeURIComponent(jid) +
          '/sessions/' +
          encodeURIComponent(sessionId) +
          '/runtime',
      );
      return snapshot.body.inputs?.at(-1)?.state === 'failed';
    });
    expect(requests).toHaveLength(12);
    const afterRestart = JSON.parse(fs.readFileSync(budgetFile, 'utf8'));
    expect(afterRestart.calls).toHaveLength(12);
    expect(
      afterRestart.calls.every(
        (call: Record<string, unknown>) => call.state === 'confirmed',
      ),
    ).toBe(true);
  } finally {
    await stop('SIGKILL');
    await new Promise<void>((resolve) => provider.close(() => resolve()));
    fs.rmSync(root, { recursive: true, force: true });
  }
});
