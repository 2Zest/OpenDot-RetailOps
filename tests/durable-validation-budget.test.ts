import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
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

  it('keeps RetailOps and Node Durable validation budgets in independent ledgers', () => {
    const { storeDir } = makeStore();
    const durable = reserve(storeDir);
    durable.dispatch();
    durable.settle({ kind: 'done', usage: usage(120, 20) });

    const retail = reserveDurableValidationModelRequest({
      storeDir,
      sessionId,
      configFingerprint,
      modelId: 'retail-fixture-model',
      request: request(),
      ledgerNamespace: 'retail-04',
    });
    retail.dispatch();
    retail.settle({ kind: 'done', usage: usage(130, 25) });

    expect(
      readDurableValidationBudget({ storeDir, configFingerprint }).calls,
    ).toMatchObject([
      {
        state: 'confirmed',
        modelId: 'fixture-model',
        usage: { input: 120, output: 20 },
      },
    ]);
    expect(
      readDurableValidationBudget({
        storeDir,
        configFingerprint,
        ledgerNamespace: 'retail-04',
      }).calls,
    ).toMatchObject([
      {
        state: 'confirmed',
        modelId: 'retail-fixture-model',
        usage: { input: 130, output: 25 },
      },
    ]);
    expect(
      fs.existsSync(
        path.join(
          storeDir,
          'retailops',
          '00b-02v',
          'model-budgets',
          'instance.json',
        ),
      ),
    ).toBe(true);
    expect(
      fs.existsSync(
        path.join(
          storeDir,
          'retailops',
          'retail-04',
          'model-budgets',
          'instance.json',
        ),
      ),
    ).toBe(true);
  });

  it('applies the approved 64,000 input cap only to retail-06', () => {
    const { storeDir } = makeStore();
    const retailAdmission = reserveDurableValidationModelRequest({
      storeDir, sessionId, configFingerprint, modelId: 'analysis-fixture-model',
      request: { ...request(), contextBytes: 126_976, maxOutputTokens: 2048 },
      ledgerNamespace: 'retail-06',
    });
    expect(readDurableValidationBudget({ storeDir, configFingerprint, ledgerNamespace: 'retail-06' }).calls[0].estimatedInputTokens)
      .toBe(64_000);
    expect(() => reserveDurableValidationModelRequest({
      storeDir, sessionId, configFingerprint, modelId: 'analysis-fixture-model',
      request: { ...request(), contextBytes: 126_978, maxOutputTokens: 2048 },
      ledgerNamespace: 'retail-06',
    })).toThrow('DURABLE_VALIDATION_TOKEN_RESERVATION_REJECTED');
    expect(() => reserveDurableValidationModelRequest({
      storeDir, sessionId, configFingerprint, modelId: 'legacy-fixture-model',
      request: { ...request(), contextBytes: 38_978 },
    })).toThrow('DURABLE_VALIDATION_TOKEN_RESERVATION_REJECTED');
    expect(readDurableValidationBudget({ storeDir, configFingerprint }).calls).toEqual([]);
    expect(readDurableValidationBudget({ storeDir, configFingerprint, ledgerNamespace: 'retail-06' }).calls)
      .toHaveLength(1);
    void retailAdmission;
  });

  it('enforces the fixed R24 batch caps and fails closed if its namespace is changed', () => {
    const { storeDir } = makeStore();
    const r24Fingerprint = 'b'.repeat(64);
    const makeR24Reservation = () => reserveDurableValidationModelRequest({
      storeDir,
      sessionId,
      configFingerprint: r24Fingerprint,
      modelId: 'analysis-r24-fixture-model',
      request: { contextWindow: 128000, maxOutputTokens: 2048, contextBytes: 14_976 },
      ledgerNamespace: 'retail-06-r24',
    });

    for (let index = 0; index < 12; index++) {
      const admission = makeR24Reservation();
      admission.dispatch();
      admission.settle({ kind: 'done', usage: usage(7_988, 2_048) });
    }
    const r24Ledger = readDurableValidationBudget({
      storeDir,
      configFingerprint: r24Fingerprint,
      ledgerNamespace: 'retail-06-r24',
    });
    expect(r24Ledger.calls).toHaveLength(12);
    expect(r24Ledger.calls.every((call) => call.state === 'confirmed')).toBe(true);
    expect(r24Ledger.calls.reduce((sum, call) => sum + call.usage!.output, 0)).toBe(24_576);
    expect(() => makeR24Reservation()).toThrow('DURABLE_VALIDATION_REQUEST_BUDGET_EXHAUSTED');

    expect(() => reserveDurableValidationModelRequest({
      storeDir,
      sessionId,
      configFingerprint: r24Fingerprint,
      modelId: 'analysis-r24-fixture-model',
      request: { contextWindow: 128000, maxOutputTokens: 2048, contextBytes: 190_978 },
      ledgerNamespace: 'retail-06-r24',
    })).toThrow('DURABLE_VALIDATION_TOKEN_RESERVATION_REJECTED');
    expect(() => reserveDurableValidationModelRequest({
      storeDir,
      sessionId,
      configFingerprint: r24Fingerprint,
      modelId: 'analysis-r24-fixture-model',
      request: { contextWindow: 128000, maxOutputTokens: 2049, contextBytes: 100 },
      ledgerNamespace: 'retail-06-r24',
    })).toThrow('DURABLE_VALIDATION_TOKEN_RESERVATION_REJECTED');
    expect(() => readDurableValidationBudget({
      storeDir,
      configFingerprint,
      ledgerNamespace: 'retail-06',
    })).toThrow('ledger identity rejected');
    expect(readDurableValidationBudget({
      storeDir,
      configFingerprint: r24Fingerprint,
      ledgerNamespace: 'retail-06-r24',
    }).calls).toHaveLength(12);
  });

  it('rejects an R24 cumulative input reservation above 96,000 tokens', () => {
    const { storeDir } = makeStore();
    const r24Fingerprint = 'c'.repeat(64);
    for (let index = 0; index < 11; index++) {
      const admission = reserveDurableValidationModelRequest({
        storeDir,
        sessionId,
        configFingerprint: r24Fingerprint,
        modelId: 'analysis-r24-fixture-model',
        request: { contextWindow: 128000, maxOutputTokens: 1, contextBytes: 14_976 },
        ledgerNamespace: 'retail-06-r24',
      });
      admission.dispatch();
      admission.settle({ kind: 'done', usage: usage(7_988, 1) });
    }
    expect(() => reserveDurableValidationModelRequest({
      storeDir,
      sessionId,
      configFingerprint: r24Fingerprint,
      modelId: 'analysis-r24-fixture-model',
      request: { contextWindow: 128000, maxOutputTokens: 1, contextBytes: 14_978 },
      ledgerNamespace: 'retail-06-r24',
    })).toThrow('DURABLE_VALIDATION_TOKEN_BUDGET_EXHAUSTED');
    expect(readDurableValidationBudget({
      storeDir,
      configFingerprint: r24Fingerprint,
      ledgerNamespace: 'retail-06-r24',
    }).calls).toHaveLength(11);
  });

  it('adds an independent retail-06 ledger with the approved per-request limit and retains confirmed usage', () => {
    const { storeDir } = makeStore();
    const retailRequest = { ...request(), maxOutputTokens: 2048 };
    const makeRetailReservation = (contextBytes = 100) => reserveDurableValidationModelRequest({
      storeDir,
      sessionId,
      configFingerprint,
      modelId: 'analysis-fixture-model',
      request: { ...retailRequest, contextBytes },
      ledgerNamespace: 'retail-06',
    });

    for (let index = 0; index < 8; index++) {
      const admission = makeRetailReservation();
      admission.dispatch();
      admission.settle({ kind: 'done', usage: usage(200, 2048) });
    }

    expect(readDurableValidationBudget({ storeDir, configFingerprint, ledgerNamespace: 'retail-06' }).calls)
      .toHaveLength(8);
    expect(readDurableValidationBudget({ storeDir, configFingerprint, ledgerNamespace: 'retail-06' }).calls
      .every((call) => call.state === 'confirmed' && call.reservedOutputTokens === 2048 && call.usage?.output === 2048))
      .toBe(true);
    expect(() => makeRetailReservation()).toThrow('DURABLE_VALIDATION_TOKEN_BUDGET_EXHAUSTED');
    expect(readDurableValidationBudget({ storeDir, configFingerprint, ledgerNamespace: 'retail-06' }).diagnostics)
      .toMatchObject([{ code: 'budget_exceeded' }]);
    expect(readDurableValidationBudget({ storeDir, configFingerprint }).calls).toEqual([]);
    expect(fs.existsSync(path.join(storeDir, 'retailops', 'retail-06', 'model-budgets', 'instance.json'))).toBe(true);
  });

  it('rejects retail-06 per-call output above 2048 while preserving legacy namespace caps', () => {
    const { storeDir } = makeStore();
    expect(() => reserveDurableValidationModelRequest({
      storeDir, sessionId, configFingerprint, modelId: 'analysis-fixture-model',
      request: { ...request(), maxOutputTokens: 2049 }, ledgerNamespace: 'retail-06',
    })).toThrow('DURABLE_VALIDATION_TOKEN_RESERVATION_REJECTED');
    expect(() => reserveDurableValidationModelRequest({
      storeDir, sessionId, configFingerprint, modelId: 'legacy-fixture-model',
      request: { ...request(), maxOutputTokens: 257 }, ledgerNamespace: 'retail-04',
    })).toThrow('DURABLE_VALIDATION_TOKEN_RESERVATION_REJECTED');
  });

  it('extends only the retail-06 request cap to 14 and retains the prior ledger', () => {
    const { storeDir } = makeStore();
    const makeRetailReservation = () => reserveDurableValidationModelRequest({
      storeDir,
      sessionId,
      configFingerprint,
      modelId: 'analysis-fixed-model',
      request: { contextWindow: 128000, maxOutputTokens: 2048, contextBytes: 100 },
      ledgerNamespace: 'retail-06',
    });
    for (let index = 0; index < 7; index++) {
      const admission = makeRetailReservation();
      admission.dispatch();
      admission.settle({ kind: 'done', usage: usage(100, 100) });
    }
    const priorIds = readDurableValidationBudget({
      storeDir,
      configFingerprint,
      ledgerNamespace: 'retail-06',
    }).calls.map((call) => call.id);

    for (let index = 0; index < 7; index++) {
      const admission = makeRetailReservation();
      admission.dispatch();
      admission.settle({ kind: 'done', usage: usage(100, 100) });
    }
    const retailLedger = readDurableValidationBudget({
      storeDir,
      configFingerprint,
      ledgerNamespace: 'retail-06',
    });
    expect(retailLedger.calls).toHaveLength(14);
    expect(retailLedger.calls.slice(0, 7).map((call) => call.id)).toEqual(priorIds);
    expect(retailLedger.calls.every((call) => call.state === 'confirmed')).toBe(true);
    expect(() => makeRetailReservation()).toThrow('DURABLE_VALIDATION_REQUEST_BUDGET_EXHAUSTED');

    for (let index = 0; index < 12; index++) {
      const admission = reserve(storeDir);
      admission.dispatch();
      admission.settle({ kind: 'done', usage: usage(100, 100) });
    }
    expect(() => reserve(storeDir)).toThrow('DURABLE_VALIDATION_REQUEST_BUDGET_EXHAUSTED');
    expect(readDurableValidationBudget({ storeDir, configFingerprint }).calls).toHaveLength(12);
  });

  it('shares one retail-06 ledger across two scenarios without resetting its approved cumulative cap', () => {
    const { storeDir } = makeStore();
    let totalOutput = 0;
    for (const scenario of ['non-expiry', 'near-expiry']) {
      const rounds = scenario === 'non-expiry' ? 3 : 5;
      for (let index = 0; index < rounds; index++) {
        const admission = reserveDurableValidationModelRequest({
          storeDir,
          sessionId,
          configFingerprint,
          modelId: 'analysis-fixed-model',
          request: { contextWindow: 128000, maxOutputTokens: 2048, contextBytes: 400 },
          ledgerNamespace: 'retail-06',
        });
        admission.dispatch();
        admission.settle({ kind: 'done', usage: usage(300, 200) });
        totalOutput += 200;
      }
    }
    const ledger = readDurableValidationBudget({ storeDir, configFingerprint, ledgerNamespace: 'retail-06' });
    expect(ledger.calls).toHaveLength(8);
    expect(ledger.calls.every((call) => call.state === 'confirmed' && call.modelId === 'analysis-fixed-model')).toBe(true);
    expect(totalOutput).toBe(1600);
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

  it('persists compact usage-missing and invalid-usage diagnostics without weakening fail-closed settlement', () => {
    const missing = makeStore();
    const missingCall = reserve(missing.storeDir);
    missingCall.dispatch();
    expect(() =>
      missingCall.settle({
        kind: 'done',
        usage: usage(220, 31),
        usageEvidence: 'missing',
        diagnosticCodes: ['usage_missing'],
      }),
    ).toThrow('DURABLE_VALIDATION_USAGE_UNCERTAIN');
    const missingLedger = readDurableValidationBudget({
      storeDir: missing.storeDir,
      configFingerprint,
    });
    expect(missingLedger.calls[0]).toMatchObject({
      state: 'uncertain',
      diagnosticCodes: ['usage_missing'],
    });
    expect(missingLedger.diagnostics).toMatchObject([
      { sessionId, modelId: 'fixture-model', code: 'usage_missing' },
    ]);

    const invalid = makeStore();
    const invalidCall = reserve(invalid.storeDir);
    invalidCall.dispatch();
    expect(() =>
      invalidCall.settle({
        kind: 'done',
        usage: { ...usage(220, 31), output: -1 } as any,
        usageEvidence: 'invalid',
        diagnosticCodes: ['usage_invalid'],
      }),
    ).toThrow('DURABLE_VALIDATION_USAGE_UNCERTAIN');
    const invalidLedger = readDurableValidationBudget({
      storeDir: invalid.storeDir,
      configFingerprint,
    });
    expect(invalidLedger.calls[0]).toMatchObject({
      state: 'uncertain',
      diagnosticCodes: ['usage_invalid'],
    });
    expect(invalidLedger.calls[0].usage).toBeUndefined();
  });

  it('classifies provider failure and output reservation exceedance in the durable ledger', () => {
    const provider = makeStore();
    const failed = reserve(provider.storeDir);
    failed.dispatch();
    expect(() =>
      failed.settle({
        kind: 'error',
        usage: usage(120, 12),
        diagnosticCodes: ['provider_error'],
      }),
    ).toThrow('DURABLE_VALIDATION_USAGE_UNCERTAIN');
    expect(
      readDurableValidationBudget({
        storeDir: provider.storeDir,
        configFingerprint,
      }).calls[0].diagnosticCodes,
    ).toContain('provider_error');

    const exceeded = makeStore();
    const tooMany = reserve(exceeded.storeDir);
    tooMany.dispatch();
    expect(() =>
      tooMany.settle({ kind: 'done', usage: usage(220, 257) }),
    ).toThrow('DURABLE_VALIDATION_USAGE_UNCERTAIN');
    const ledger = readDurableValidationBudget({
      storeDir: exceeded.storeDir,
      configFingerprint,
    });
    expect(ledger.calls[0].diagnosticCodes).toContain('budget_exceeded');
  });

  it('reports lock conflict and corrupt ledger as redacted diagnostic codes', () => {
    const locked = makeStore();
    const directory = path.join(
      locked.storeDir,
      'retailops',
      '00b-02v',
      'model-budgets',
    );
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(directory, 'instance.lock'), '', {
      mode: 0o600,
    });
    expect(() => reserve(locked.storeDir)).toThrow(
      expect.objectContaining({ code: 'ledger_lock_conflict' }),
    );

    const corrupt = makeStore();
    const corruptDir = path.join(
      corrupt.storeDir,
      'retailops',
      '00b-02v',
      'model-budgets',
    );
    fs.mkdirSync(corruptDir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(corruptDir, 'instance.json'), '{invalid', {
      mode: 0o600,
    });
    expect(() => reserve(corrupt.storeDir)).toThrow(
      expect.objectContaining({ code: 'ledger_integrity_failure' }),
    );
  });

  it('classifies ledger read and write failures without exposing filesystem details', () => {
    const writeFailure = makeStore();
    const rename = vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => {
      throw new Error('/private/fixture/path');
    });
    let writeError: unknown;
    try {
      reserve(writeFailure.storeDir);
    } catch (error) {
      writeError = error;
    } finally {
      rename.mockRestore();
    }
    expect(writeError).toMatchObject({
      code: 'ledger_write_failure',
      message: 'DURABLE_VALIDATION_LEDGER_WRITE_FAILED',
    });
    expect(String((writeError as Error).message)).not.toContain(
      '/private/fixture/path',
    );

    const readFailure = makeStore();
    const admission = reserve(readFailure.storeDir);
    admission.dispatch();
    admission.settle({
      kind: 'done',
      usage: usage(1, 1),
      usageEvidence: 'complete',
    });
    const read = vi.spyOn(fs, 'readFileSync').mockImplementation(() => {
      throw new Error('/private/fixture/path');
    });
    let readError: unknown;
    try {
      reserve(readFailure.storeDir);
    } catch (error) {
      readError = error;
    } finally {
      read.mockRestore();
    }
    expect(readError).toMatchObject({
      code: 'ledger_read_failure',
      message: 'Durable validation budget ledger read failed',
    });
    expect(String((readError as Error).message)).not.toContain(
      '/private/fixture/path',
    );
  });

  it('rejects an unsafe budget directory as an integrity failure', () => {
    const unsafe = makeStore();
    const directory = path.join(unsafe.storeDir, 'retailops');
    fs.mkdirSync(directory, { mode: 0o755 });
    fs.chmodSync(directory, 0o755);
    expect(() => reserve(unsafe.storeDir)).toThrow(
      expect.objectContaining({
        code: 'ledger_integrity_failure',
        message: 'Durable validation budget directory boundary rejected',
      }),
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
