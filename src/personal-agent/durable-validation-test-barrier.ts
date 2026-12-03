import fs from 'node:fs';
import path from 'node:path';
import { readDurableValidationBudget } from './durable-validation-budget.js';

type BarrierConfig = {
  sessionId: string;
  afterConfirmedRequests: number;
};

/**
 * Deterministic process-recovery fault injection for the isolated readonly
 * Durable integration test. The barrier runs before reserving the next model
 * request, so the parent can verify that no request is in flight.
 */
export async function waitAtDurableValidationTestBarrier(input: {
  storeDir: string;
  sessionId: string;
  configFingerprint: string;
}): Promise<void> {
  const configuredPath =
    process.env.MINICLAW_DURABLE_VALIDATION_TEST_BARRIER_CONFIG;
  if (!configuredPath) return;
  if (
    !['test', 'development'].includes(process.env.NODE_ENV ?? '') ||
    process.env.MINICLAW_DURABLE_RUNTIME?.trim().toLowerCase() !== 'true' ||
    process.env.MINICLAW_DURABLE_VALIDATION_MODE !== 'readonly_fixture' ||
    typeof process.send !== 'function'
  )
    throw new Error('Durable validation test barrier is unavailable');

  const storeRoot = path.resolve(input.storeDir);
  const configPath = path.resolve(configuredPath);
  const relativePath = path.relative(storeRoot, configPath);
  if (
    relativePath.startsWith('..') ||
    path.isAbsolute(relativePath) ||
    !fs.existsSync(configPath)
  )
    return;

  const stat = fs.lstatSync(configPath);
  if (
    !stat.isFile() ||
    stat.isSymbolicLink() ||
    fs.realpathSync(configPath) !== configPath ||
    (stat.mode & 0o077) !== 0 ||
    (typeof process.getuid === 'function' && stat.uid !== process.getuid())
  )
    throw new Error('Durable validation test barrier file boundary rejected');

  const config = JSON.parse(
    fs.readFileSync(configPath, 'utf8'),
  ) as Partial<BarrierConfig>;
  if (
    config.sessionId !== input.sessionId ||
    !Number.isSafeInteger(config.afterConfirmedRequests) ||
    config.afterConfirmedRequests! < 1
  )
    return;

  const ledger = readDurableValidationBudget({
    storeDir: input.storeDir,
    configFingerprint: input.configFingerprint,
  });
  if (ledger.calls.length !== config.afterConfirmedRequests) return;
  if (ledger.calls.some((call) => call.state !== 'confirmed'))
    throw new Error('Durable validation test barrier found an in-flight call');

  process.send({
    type: 'miniclaw_durable_validation_test_barrier_v1',
    sessionId: input.sessionId,
    confirmedRequests: ledger.calls.length,
    callStates: ledger.calls.map((call) => call.state),
  });

  // The dedicated child is intentionally killed by the parent after it
  // verifies the committed native checkpoint and the budget ledger.
  await new Promise<void>(() => undefined);
}
type AnalysisRecoveryBarrierConfig = {
  sessionId: string;
  submitCallId: string;
  expectedResultCallId: string;
};

/**
 * Test-only process interruption point after Product Runtime has recovered
 * native ToolResultEntry records and before the replay-safe analysis submit
 * tool persists a Draft. This proves the evidence came from the same native
 * Durable generation after restart, without holding a database lock or
 * re-running the completed read tool.
 */
export async function waitAtRetailOpsAnalysisRecoveryTestBarrier(input: {
  storeDir: string;
  sessionId: string;
  submitCallId: string;
  resultRecords: readonly { callId: string; toolName: string }[];
}): Promise<void> {
  const configuredPath =
    process.env.MINICLAW_RETAILOPS_ANALYSIS_TEST_BARRIER_CONFIG;
  if (!configuredPath) return;
  if (
    !['test', 'development'].includes(process.env.NODE_ENV ?? '') ||
    process.env.MINICLAW_DURABLE_RUNTIME?.trim().toLowerCase() !== 'true' ||
    process.env.MINICLAW_RETAILOPS_ANALYSIS_MODE !== 'true' ||
    typeof process.send !== 'function'
  )
    throw new Error('RetailOps analysis recovery barrier is unavailable');

  const storeRoot = path.resolve(input.storeDir);
  const configPath = path.resolve(configuredPath);
  const relativePath = path.relative(storeRoot, configPath);
  if (
    relativePath.startsWith('..') ||
    path.isAbsolute(relativePath) ||
    !fs.existsSync(configPath)
  )
    return;
  const stat = fs.lstatSync(configPath);
  if (
    !stat.isFile() ||
    stat.isSymbolicLink() ||
    fs.realpathSync(configPath) !== configPath ||
    (stat.mode & 0o077) !== 0 ||
    (typeof process.getuid === 'function' && stat.uid !== process.getuid())
  )
    throw new Error('RetailOps analysis recovery barrier file boundary rejected');

  const config = JSON.parse(
    fs.readFileSync(configPath, 'utf8'),
  ) as Partial<AnalysisRecoveryBarrierConfig>;
  if (Object.keys(config).sort().join(',') !==
    'expectedResultCallId,sessionId,submitCallId')
    throw new Error('RetailOps analysis recovery barrier configuration is invalid');
  if (config.sessionId !== input.sessionId || config.submitCallId !== input.submitCallId)
    throw new Error('RetailOps analysis recovery barrier task binding mismatch');
  const recovered = input.resultRecords.filter(
    (record) =>
      record.callId === config.expectedResultCallId &&
      record.toolName === 'retailops_get_batch',
  );
  if (recovered.length !== 1)
    throw new Error('RetailOps analysis recovery barrier has no unique native Batch result; expected=' + String(config.expectedResultCallId) + '; records=' + JSON.stringify(input.resultRecords));

  process.send({
    type: 'miniclaw_retailops_analysis_result_recovery_barrier_v1',
    sessionId: input.sessionId,
    submitCallId: input.submitCallId,
    recoveredResult: {
      callId: recovered[0]!.callId,
      toolName: recovered[0]!.toolName,
    },
  });
  await new Promise<void>(() => undefined);
}