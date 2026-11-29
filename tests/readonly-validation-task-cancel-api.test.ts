import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { request as httpRequest } from 'node:http';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from 'vitest';
import { createReadonlyModelRelay } from '../scripts/retailops-readonly-model-relay.mjs';

const tmpDir = fs.mkdtempSync(
  path.join(os.tmpdir(), 'readonly-task-cancel-api-'),
);
const tmpStoreDir = path.join(tmpDir, 'db');
const tmpGroupsDir = path.join(tmpDir, 'groups');
fs.mkdirSync(tmpStoreDir, { recursive: true });
fs.mkdirSync(tmpGroupsDir, { recursive: true });

const runnerState = vi.hoisted(() => ({ run: vi.fn() }));

vi.mock('../src/config.js', async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return {
    ...actual,
    DATA_DIR: tmpDir,
    STORE_DIR: tmpStoreDir,
    GROUPS_DIR: tmpGroupsDir,
  };
});

vi.mock('../src/logger.js', () => ({
  logger: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
}));

vi.mock('../src/middleware/auth.js', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../src/middleware/auth.js')>();
  return {
    ...actual,
    authMiddleware: async (context: any, next: any) => {
      context.set('user', {
        id: 'readonly-cancel-admin',
        username: 'readonly-cancel-admin',
        role: 'admin',
        status: 'active',
        permissions: ['manage_tasks'],
      });
      return next();
    },
  };
});

vi.mock('../src/container-runner.js', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../src/container-runner.js')>();
  return {
    ...actual,
    runContainerAgent: runnerState.run,
    runHostAgent: vi.fn(),
  };
});

vi.mock('../src/script-runner.js', () => ({
  runScript: vi.fn(),
}));

const db = await import('../src/db.js');
const scheduler = await import('../src/task-scheduler.js');
const webContext = await import('../src/web-context.js');
const tasksRoutes = (await import('../src/routes/tasks.js')).default;
const { cleanupReadonlyValidationInstance } =
  await import('../src/readonly-validation-policy.js');
const { persistReadonlyValidationAudit, readReadonlyValidationAudit } =
  await import('../src/readonly-validation-audit.js');

const groupJid = 'web:readonly-cancel-fixture';
const groupFolder = 'readonly-cancel-fixture';
const clientToken = 'synthetic-client-token-for-cancel-test';
const upstreamKey = 'synthetic-upstream-key-for-cancel-test';

function validAnthropicRequest() {
  return {
    model: 'deepseek-flash',
    max_tokens: 100,
    stream: true,
    messages: [{ role: 'user', content: 'read the dedicated fixture' }],
    tools: [
      {
        name: 'retailops_read_file',
        description: 'Read an approved fixture',
        input_schema: {
          type: 'object',
          properties: { path: { type: 'string' } },
          required: ['path'],
        },
      },
    ],
  };
}

let activeRequestDestroy: (() => void) | undefined;
let relayEvents: Array<Record<string, unknown>> = [];
let relayInstance: ReturnType<typeof createReadonlyModelRelay> | undefined;
let upstreamStartedResolve: (() => void) | undefined;
let upstreamAbortedResolve: (() => void) | undefined;
let runnerFinishedResolve: (() => void) | undefined;
let upstreamRequestCount = 0;
let runnerPromise: Promise<void> | undefined;
let runnerFailure: unknown;

const upstreamStarted = () =>
  new Promise<void>((resolve) => {
    upstreamStartedResolve = resolve;
  });
const upstreamAborted = () =>
  new Promise<void>((resolve) => {
    upstreamAbortedResolve = resolve;
  });
const runnerFinished = () =>
  new Promise<void>((resolve) => {
    runnerFinishedResolve = resolve;
  });

function makeDeps() {
  const groups = {
    [groupJid]: db.getRegisteredGroup(groupJid)!,
  };
  const queue = {
    enqueueTask: vi.fn(
      (_jid: string, _taskId: string, work: () => Promise<void>) => {
        runnerPromise = Promise.resolve()
          .then(work)
          .catch((error) => {
            runnerFailure = error;
            throw error;
          });
        void runnerPromise.catch(() => undefined);
        return true;
      },
    ),
    closeStdin: vi.fn(),
    enqueueMessageCheck: vi.fn(),
    stopGroup: vi.fn(async () => {
      activeRequestDestroy?.();
    }),
    isShuttingDown: () => false,
    isGroupMutationPaused: () => false,
  };
  const deps = {
    registeredGroups: () => groups,
    getSessions: () => ({}),
    queue,
    onProcess: vi.fn(),
    sendMessage: vi.fn(),
    broadcastStreamEvent: vi.fn(),
    storePromptMessage: vi.fn(),
    storeGroupPromptAndDeliverRun: vi.fn((input: any) =>
      db.storeScheduledGroupPromptAndCompleteRun({
        runId: input.run.id,
        taskId: input.taskId,
        leaseOwner: input.run.lease_owner,
        leaseToken: input.run.lease_token,
        messageId: input.messageId,
        chatJid: input.chatJid,
        senderId: input.senderId,
        senderName: input.senderName,
        text: input.text,
        queuedResult: input.queuedResult,
      }),
    ),
    storeResultAndNotify: vi.fn(),
    assistantName: 'Miniclaw',
  } as any;
  return { deps, queue };
}

function createTask(): string {
  const taskId = 'readonly-cancel-task';
  db.createTask({
    id: taskId,
    group_folder: groupFolder,
    chat_jid: groupJid,
    prompt: 'Run the isolated read-only validation task',
    schedule_type: 'cron',
    schedule_value: '0 9 * * *',
    context_mode: 'isolated',
    execution_type: 'agent',
    execution_mode: 'container',
    script_command: null,
    next_run: new Date(Date.now() + 60_000).toISOString(),
    status: 'active',
    created_at: new Date().toISOString(),
    created_by: 'readonly-cancel-admin',
    notify_channels: null,
  });
  return taskId;
}

function waitFor(check: () => boolean, timeoutMs = 5_000): Promise<void> {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + timeoutMs;
    const timer = setInterval(() => {
      if (check()) {
        clearInterval(timer);
        resolve();
      } else if (Date.now() >= deadline) {
        clearInterval(timer);
        reject(new Error('Timed out waiting for controlled task cancellation'));
      }
    }, 10);
  });
}

beforeAll(() => {
  db.initDatabase();
  db.setRegisteredGroup(groupJid, {
    name: 'Read-only cancel test fixture',
    folder: groupFolder,
    added_at: new Date().toISOString(),
    executionMode: 'container',
    created_by: 'readonly-cancel-admin',
    is_home: false,
  } as any);
  fs.mkdirSync(path.join(tmpGroupsDir, groupFolder), { recursive: true });
});

beforeEach(() => {
  activeRequestDestroy = undefined;
  relayEvents = [];
  relayInstance = undefined;
  upstreamStartedResolve = undefined;
  upstreamAbortedResolve = undefined;
  runnerFinishedResolve = undefined;
  upstreamRequestCount = 0;
  runnerPromise = undefined;
  runnerFailure = undefined;
  runnerState.run.mockReset();
  webContext.setWebDeps({} as any);
  try {
    db.deleteTask('readonly-cancel-task');
  } catch {
    // A preceding failed assertion may have left no definition to remove.
  }
});

afterEach(async () => {
  if (activeRequestDestroy) activeRequestDestroy();
  if (relayInstance) await relayInstance.close();
  if (runnerPromise) await runnerPromise.catch(() => undefined);
  relayInstance = undefined;
  activeRequestDestroy = undefined;
});

afterAll(() => {
  db.closeDatabase();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('read-only task cancellation through Product API', () => {
  test('cancels the upstream synthetic request, deduplicates submissions, persists audit and cleans instance resources', async () => {
    const taskId = createTask();
    const { deps, queue } = makeDeps();
    webContext.setWebDeps({
      triggerTaskRun: (id: string, key: string) =>
        scheduler.triggerTaskNow(id, deps, key),
      cancelTaskRun: (runId: string) => scheduler.cancelTaskRunNow(runId),
    } as any);

    const requestStarted = upstreamStarted();
    const requestAborted = upstreamAborted();
    const runnerDone = runnerFinished();
    runnerState.run.mockImplementation(
      async (_group: unknown, input: Record<string, any>, onProcess: any) => {
        const taskRunId = input.taskRunId as string;
        const instanceLogs = path.join(
          tmpDir,
          'retailops/00f-validation/instances',
          taskRunId,
          'logs',
        );
        fs.mkdirSync(instanceLogs, { recursive: true, mode: 0o700 });
        fs.writeFileSync(
          path.join(instanceLogs, 'readonly-model-relay.jsonl'),
          '{"event":"ready"}\n',
          { mode: 0o600 },
        );

        relayEvents = [];
        relayInstance = createReadonlyModelRelay({
          clientToken,
          tokenExpiresAt: Date.now() + 60_000,
          upstreamApiKey: upstreamKey,
          audit: (event: Record<string, unknown>) => relayEvents.push(event),
          fetchImpl: async (_url: unknown, init: any) => {
            upstreamRequestCount += 1;
            upstreamStartedResolve?.();
            await new Promise<never>((_resolve, reject) => {
              const signal = init.signal as AbortSignal;
              const abort = () => {
                upstreamAbortedResolve?.();
                reject(
                  new DOMException('Synthetic upstream aborted', 'AbortError'),
                );
              };
              if (signal.aborted) abort();
              else signal.addEventListener('abort', abort, { once: true });
            });
            throw new Error('Unreachable synthetic provider completion');
          },
        });
        const address = await relayInstance.listen({
          host: '127.0.0.1',
          port: 0,
        });
        onProcess?.({} as never, 'synthetic-readonly-agent', null);

        await new Promise<void>((resolve) => {
          const requestBody = JSON.stringify(validAnthropicRequest());
          const outgoing = httpRequest(
            {
              hostname: '127.0.0.1',
              port: address.port,
              method: 'POST',
              path: '/anthropic/v1/messages',
              headers: {
                'content-type': 'application/json',
                'content-length': Buffer.byteLength(requestBody),
                'x-api-key': clientToken,
              },
            },
            (response) => {
              response.resume();
              response.once('end', resolve);
              response.once('aborted', resolve);
            },
          );
          activeRequestDestroy = () => outgoing.destroy();
          outgoing.once('error', () => resolve());
          outgoing.end(requestBody);
        });

        await waitFor(
          () => relayInstance?.snapshot().blockedReason === 'client_cancelled',
        );
        await relayInstance.close();
        const auditPath = persistReadonlyValidationAudit({
          dataDir: tmpDir,
          taskRunId,
          events: relayEvents as any,
          terminalState: 'cancelled',
        });
        cleanupReadonlyValidationInstance(tmpDir, taskRunId);
        runnerFinishedResolve?.();
        return {
          status: 'error',
          error: 'Cancelled by user',
          result: '',
          newSessionId: 'synthetic-cancelled-session',
          inputTurnCompleted: false,
          auditPath,
        };
      },
    );

    const started = await tasksRoutes.request('/' + taskId + '/runs', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'Idempotency-Key': 'readonly-cancel-stable-key',
      },
      body: JSON.stringify({ idempotency_key: 'readonly-cancel-stable-key' }),
    });
    expect(started.status).toBe(202);
    const startedBody = (await started.json()) as { runId: string };
    expect(startedBody.runId).toBeTruthy();

    await Promise.race([
      requestStarted,
      new Promise<never>((_resolve, reject) =>
        setTimeout(
          () =>
            reject(
              new Error(
                'runner did not reach synthetic Provider; calls=' +
                  runnerState.run.mock.calls.length +
                  '; failure=' +
                  String(runnerFailure) +
                  '; relay=' +
                  JSON.stringify(relayInstance?.snapshot()),
              ),
            ),
          3_000,
        ),
      ),
    ]);
    const duplicate = await tasksRoutes.request('/' + taskId + '/runs', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'Idempotency-Key': 'readonly-cancel-stable-key',
      },
      body: JSON.stringify({ idempotency_key: 'readonly-cancel-stable-key' }),
    });
    expect(
      duplicate.status,
      JSON.stringify(await duplicate.clone().json()),
    ).toBe(202);
    expect((await duplicate.json()).runId).toBe(startedBody.runId);
    expect(runnerState.run).toHaveBeenCalledTimes(1);
    expect(upstreamRequestCount).toBe(1);

    const cancelled = await tasksRoutes.request(
      '/runs/' + startedBody.runId + '/cancel',
      { method: 'POST' },
    );
    expect(cancelled.status).toBe(200);
    expect(await cancelled.json()).toMatchObject({ success: true });

    await requestAborted;
    await runnerDone;
    await runnerPromise;
    activeRequestDestroy = undefined;

    await waitFor(() => queue.stopGroup.mock.calls.length === 1);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(upstreamRequestCount).toBe(1);
    expect(db.getTaskRunById(startedBody.runId)?.status).toBe('cancelled');

    const runView = await tasksRoutes.request('/runs/' + startedBody.runId);
    expect(runView.status).toBe(200);
    expect(await runView.json()).toMatchObject({
      run: { id: startedBody.runId, status: 'cancelled' },
    });

    const taskRunId = runnerState.run.mock.calls[0]![1].taskRunId as string;
    const instanceDir = path.join(
      tmpDir,
      'retailops/00f-validation/instances',
      taskRunId,
    );
    expect(fs.existsSync(instanceDir)).toBe(false);
    expect(relayInstance?.server.listening).toBe(false);
    const audit = readReadonlyValidationAudit(tmpDir, taskRunId);
    expect(
      audit.some(
        (record) =>
          record.event === 'blocked' && record.reason === 'client_cancelled',
      ),
      JSON.stringify(audit),
    ).toBe(true);
    expect(audit.at(-1)).toMatchObject({
      event: 'terminal',
      terminalState: 'cancelled',
      blockedReason: 'client_cancelled',
      requests: 1,
    });
    expect(
      fs.statSync(
        path.join(
          tmpDir,
          'retailops/00f-validation/audits',
          taskRunId + '.jsonl',
        ),
      ).mode & 0o777,
    ).toBe(0o600);
  }, 30_000);
});
