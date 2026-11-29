import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanupReadonlyValidationInstance } from '../src/readonly-validation-policy.js';
import {
  isCompleteReadonlyValidationAudit,
  persistReadonlyValidationAudit,
  readReadonlyValidationAudit,
} from '../src/readonly-validation-audit.js';

const roots: string[] = [];

function createDataRoot() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'retailops-audit-'));
  roots.push(dataDir);
  fs.mkdirSync(path.join(dataDir, 'retailops', '00f-validation'), {
    recursive: true,
    mode: 0o700,
  });
  return dataDir;
}

afterEach(() => {
  for (const root of roots.splice(0))
    fs.rmSync(root, { recursive: true, force: true });
});

describe('readonly validation durable audit', () => {
  it('keeps sanitized task-run usage evidence queryable after disposable instance cleanup', () => {
    const dataDir = createDataRoot();
    const taskRunId = 'task-audit-cleanup-001';
    const validationRoot = path.join(dataDir, 'retailops', '00f-validation');
    const instanceLogs = path.join(
      validationRoot,
      'instances',
      taskRunId,
      'logs',
    );
    fs.mkdirSync(instanceLogs, { recursive: true, mode: 0o700 });
    fs.writeFileSync(
      path.join(instanceLogs, 'ephemeral.jsonl'),
      'temporary logs',
    );

    const pathOnDisk = persistReadonlyValidationAudit({
      dataDir,
      taskRunId,
      events: [
        { event: 'ready' },
        {
          event: 'usage',
          request: 1,
          model: 'deepseek-v4.1-flash',
          inputTokens: 125,
          uncachedInputTokens: 100,
          cacheReadInputTokens: 20,
          cacheCreationInputTokens: 5,
          outputTokens: 21,
          cumulativeInputTokens: 125,
          cumulativeUncachedInputTokens: 100,
          cumulativeCacheReadInputTokens: 20,
          cumulativeCacheCreationInputTokens: 5,
          cumulativeOutputTokens: 21,
          estimatedCostUsdAtPeak: '0.000031200',
          budgetEnforcement: 'relay_local_guard',
          apiKey: 'SYNTHETIC-SECRET-MUST-NOT-PERSIST',
          requestBody: 'SYNTHETIC-BODY-MUST-NOT-PERSIST',
        } as never,
      ],
      terminalState: 'completed',
    });

    cleanupReadonlyValidationInstance(dataDir, taskRunId);

    expect(
      fs.existsSync(path.join(validationRoot, 'instances', taskRunId)),
    ).toBe(false);
    expect(fs.statSync(pathOnDisk).mode & 0o777).toBe(0o600);
    const serialized = fs.readFileSync(pathOnDisk, 'utf8');
    expect(serialized).not.toContain('SYNTHETIC-SECRET');
    expect(serialized).not.toContain('SYNTHETIC-BODY');
    const records = readReadonlyValidationAudit(dataDir, taskRunId);
    expect(records).toHaveLength(3);
    expect(isCompleteReadonlyValidationAudit(records)).toBe(true);
    expect(records[1]).toMatchObject({
      event: 'usage',
      model: 'deepseek-v4.1-flash',
      inputTokens: 125,
      cacheReadInputTokens: 20,
      cacheCreationInputTokens: 5,
      outputTokens: 21,
    });
    expect(records[2]).toMatchObject({
      event: 'terminal',
      terminalState: 'completed',
      requests: 1,
      actualModels: ['deepseek-v4.1-flash'],
      cumulativeInputTokens: 125,
      cumulativeUncachedInputTokens: 100,
      cumulativeCacheReadInputTokens: 20,
      cumulativeCacheCreationInputTokens: 5,
      cumulativeOutputTokens: 21,
      estimatedCostUsdAtPeak: '0.000031200',
      budgetEnforcement: 'relay_local_guard',
    });
    expect(() =>
      persistReadonlyValidationAudit({
        dataDir,
        taskRunId,
        events: [],
        terminalState: 'uncertain',
      }),
    ).toThrow();
  });

  it('persists blocked reason and cancellation terminal state without request content', () => {
    const dataDir = createDataRoot();
    const taskRunId = 'task-audit-cancel-001';
    persistReadonlyValidationAudit({
      dataDir,
      taskRunId,
      events: [
        {
          event: 'blocked',
          reason: 'client_cancelled',
          requests: 2,
          inputTokens: 400,
          uncachedInputTokens: 400,
          cacheReadInputTokens: 0,
          cacheCreationInputTokens: 0,
          outputTokens: 35,
          estimatedCostUsdAtPeak: '0.000162000',
          budgetEnforcement: 'relay_local_guard',
        },
      ],
      terminalState: 'cancelled',
    });
    expect(
      readReadonlyValidationAudit(dataDir, taskRunId).at(-1),
    ).toMatchObject({
      terminalState: 'cancelled',
      blockedReason: 'client_cancelled',
      requests: 2,
      estimatedCostUsdAtPeak: '0.000162000',
    });
  });

  it('rejects unsafe task ids and symlinked audit directories', () => {
    const dataDir = createDataRoot();
    expect(() =>
      persistReadonlyValidationAudit({
        dataDir,
        taskRunId: '../unsafe',
        events: [],
        terminalState: 'uncertain',
      }),
    ).toThrow('safe taskRunId');

    const validationRoot = path.join(dataDir, 'retailops', '00f-validation');
    const outside = fs.mkdtempSync(
      path.join(os.tmpdir(), 'retailops-audit-outside-'),
    );
    roots.push(outside);
    fs.symlinkSync(outside, path.join(validationRoot, 'audits'), 'dir');
    expect(() =>
      persistReadonlyValidationAudit({
        dataDir,
        taskRunId: 'task-audit-symlink-001',
        events: [],
        terminalState: 'uncertain',
      }),
    ).toThrow('directory boundary rejected');
  });

  it('does not accept a ready-only audit as a successful real-model run', () => {
    const dataDir = createDataRoot();
    const taskRunId = 'task-audit-ready-only-001';
    persistReadonlyValidationAudit({
      dataDir,
      taskRunId,
      events: [{ event: 'ready' }],
      terminalState: 'completed',
    });
    expect(
      isCompleteReadonlyValidationAudit(
        readReadonlyValidationAudit(dataDir, taskRunId),
      ),
    ).toBe(false);
  });

  it('does not accept usage records missing valid token or cost evidence', () => {
    const dataDir = createDataRoot();
    const taskRunId = 'task-audit-missing-usage-001';
    persistReadonlyValidationAudit({
      dataDir,
      taskRunId,
      events: [
        { event: 'ready' },
        {
          event: 'usage',
          request: 1,
          model: 'deepseek-flash',
          inputTokens: 10,
          outputTokens: 2,
          budgetEnforcement: 'relay_local_guard',
        },
      ],
      terminalState: 'completed',
    });
    expect(
      isCompleteReadonlyValidationAudit(
        readReadonlyValidationAudit(dataDir, taskRunId),
      ),
    ).toBe(false);
  });

  it('does not accept an audit without a terminal record or with a truncated JSONL record', () => {
    const dataDir = createDataRoot();
    const taskRunId = 'task-audit-incomplete-001';
    const auditDir = path.join(
      dataDir,
      'retailops',
      '00f-validation',
      'audits',
    );
    fs.mkdirSync(auditDir, { mode: 0o700 });
    const auditFile = path.join(auditDir, taskRunId + '.jsonl');
    fs.writeFileSync(
      auditFile,
      JSON.stringify({ taskRunId, event: 'ready' }) + '\n',
      { mode: 0o600 },
    );
    const records = readReadonlyValidationAudit(dataDir, taskRunId);
    expect(isCompleteReadonlyValidationAudit(records)).toBe(false);
    fs.writeFileSync(auditFile, JSON.stringify({ taskRunId, event: 'ready' }));
    expect(() => readReadonlyValidationAudit(dataDir, taskRunId)).toThrow(
      'readonly_validation audit is incomplete',
    );
  });
});
