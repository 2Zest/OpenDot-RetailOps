import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  readDurableValidationBudget,
  reserveDurableValidationModelRequest,
} from '../src/personal-agent/durable-validation-budget.js';

const roots: string[] = [];
const sessionId = '5e8f82e1-65f8-4bb1-8f03-23abc7c3c136';
const configFingerprint = 'a'.repeat(64);

function makeStore() {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), 'durable-validation-budget-'),
  );
  roots.push(root);
  const storeDir = path.join(root, 'data', 'db');
  fs.mkdirSync(storeDir, { recursive: true, mode: 0o700 });
  return { root, storeDir };
}

function request(contextBytes = 100) {
  return { contextWindow: 128000, maxOutputTokens: 256, contextBytes };
}
function usage(input: number, output: number) {
  return {
    input,
    output,
    cacheRead: 10,
    cacheWrite: 2,
    totalTokens: input + output + 12,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  } as any;
}

function reserve(storeDir: string, contextBytes = 100) {
  return reserveDurableValidationModelRequest({
    storeDir,
    sessionId,
    configFingerprint,
    modelId: 'fixture-model',
    request: request(contextBytes),
  });
}

afterEach(() => {
  for (const root of roots.splice(0))
    fs.rmSync(root, { recursive: true, force: true });
});

describe('Node Durable validation model budget ledger', () => {
  it('persists reservation, dispatch and confirmed usage across manager recreation', () => {
    const { storeDir } = makeStore();
    const first = reserve(storeDir);
    let ledger = readDurableValidationBudget({
      storeDir,
      configFingerprint,
    });
    expect(ledger.calls[0].state).toBe('reserved');
    first.dispatch();
    first.settle({ kind: 'done', usage: usage(220, 31) });

    ledger = readDurableValidationBudget({
      storeDir,
      configFingerprint,
    });
    expect(ledger.calls).toHaveLength(1);
    expect(ledger.calls[0]).toMatchObject({
      state: 'confirmed',
      modelId: 'fixture-model',
      estimatedInputTokens: 562,
      reservedOutputTokens: 256,
      usage: { input: 220, output: 31, cacheRead: 10, cacheWrite: 2 },
    });
    const serialized = fs.readFileSync(
      path.join(
        storeDir,
        'retailops',
        '00b-02v',
        'model-budgets',
        'instance.json',
      ),
      'utf8',
    );
    expect(serialized).not.toMatch(/api.?key|request.?body|prompt|secret/iu);
    expect(reserve(storeDir)).toBeDefined();
  });

  it('retains a pre-dispatch reservation after process loss and refuses replay', () => {
    const { storeDir } = makeStore();
    const admission = reserve(storeDir);
    admission.dispatch();
    const ledgerAfterRestart = readDurableValidationBudget({
      storeDir,
      configFingerprint,
    });
    expect(ledgerAfterRestart.calls[0].state).toBe('dispatched');
    expect(() => reserve(storeDir)).toThrow(
      'DURABLE_VALIDATION_USAGE_UNCERTAIN',
    );
  });

  it('records failed or missing usage as uncertain and fails closed', () => {
    const { storeDir } = makeStore();
    const admission = reserve(storeDir);
    admission.dispatch();
    expect(() =>
      admission.settle({ kind: 'aborted', usage: usage(100, 12) }),
    ).toThrow('DURABLE_VALIDATION_USAGE_UNCERTAIN');
    const ledger = readDurableValidationBudget({
      storeDir,
      configFingerprint,
    });
    expect(ledger.calls[0]).toMatchObject({
      state: 'uncertain',
      usage: { input: 100, output: 12 },
    });
    expect(() => reserve(storeDir)).toThrow(
      'DURABLE_VALIDATION_USAGE_UNCERTAIN',
    );
  });

  it('enforces per-request output and input reservation before dispatch', () => {
    const { storeDir } = makeStore();
    expect(() =>
      reserveDurableValidationModelRequest({
        storeDir,
        sessionId,
        configFingerprint,
        modelId: 'fixture-model',
        request: { ...request(), maxOutputTokens: 257 },
      }),
    ).toThrow('DURABLE_VALIDATION_TOKEN_RESERVATION_REJECTED');
    expect(() => reserve(storeDir, 40000)).toThrow(
      'DURABLE_VALIDATION_TOKEN_RESERVATION_REJECTED',
    );
  });

  it('enforces the request cap across Sessions in the same dedicated instance', () => {
    const { storeDir } = makeStore();
    const secondSessionId = 'a8b318f0-9e3d-4e01-9c86-d947e9074e14';
    for (let index = 0; index < 12; index++) {
      const currentSessionId = index % 2 === 0 ? sessionId : secondSessionId;
      const admission = reserveDurableValidationModelRequest({
        storeDir,
        sessionId: currentSessionId,
        configFingerprint,
        modelId: 'fixture-model',
        request: request(),
      });
      admission.dispatch();
      admission.settle({ kind: 'done', usage: usage(220, 31) });
    }
    const ledger = readDurableValidationBudget({
      storeDir,
      configFingerprint,
    });
    expect(ledger.calls).toHaveLength(12);
    expect(new Set(ledger.calls.map((call) => call.sessionId)).size).toBe(2);
    expect(() =>
      reserveDurableValidationModelRequest({
        storeDir,
        sessionId: secondSessionId,
        configFingerprint,
        modelId: 'fixture-model',
        request: request(),
      }),
    ).toThrow('DURABLE_VALIDATION_REQUEST_BUDGET_EXHAUSTED');
  });

  it('rejects a changed model configuration identity instead of resetting usage', () => {
    const { storeDir } = makeStore();
    const admission = reserve(storeDir);
    admission.dispatch();
    admission.settle({ kind: 'done', usage: usage(220, 31) });
    expect(() =>
      readDurableValidationBudget({
        storeDir,
        configFingerprint: 'b'.repeat(64),
      }),
    ).toThrow('ledger identity rejected');
  });
});
