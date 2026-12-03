import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  DURABLE_VALIDATION_MAX_INPUT_TOKENS,
  DURABLE_VALIDATION_MAX_OUTPUT_PER_REQUEST,
  DURABLE_VALIDATION_MAX_OUTPUT_TOKENS,
  DURABLE_VALIDATION_MAX_REQUESTS,
  RETAILOPS_ANALYSIS_MAX_INPUT_TOKENS,
  RETAILOPS_ANALYSIS_MAX_OUTPUT_PER_REQUEST,
  RETAILOPS_ANALYSIS_MAX_OUTPUT_TOKENS,
  RETAILOPS_ANALYSIS_MAX_REQUESTS,
  RETAILOPS_ANALYSIS_R24_MAX_INPUT_TOKENS,
  RETAILOPS_ANALYSIS_R24_MAX_OUTPUT_PER_REQUEST,
  RETAILOPS_ANALYSIS_R24_MAX_OUTPUT_TOKENS,
  RETAILOPS_ANALYSIS_R24_MAX_REQUESTS,
} from './durable-validation-policy.js';
import type {
  ModelRequestAdmission,
  ModelRequestDiagnosticCode,
  ModelRequestInfo,
  ModelRequestResult,
} from './metered-model-api.js';

type CallState = 'reserved' | 'dispatched' | 'confirmed' | 'uncertain';
export type DurableValidationBudgetNamespace = '00b-02v' | 'retail-04' | 'retail-06' | 'retail-06-r24';
type BudgetLimits = { readonly requests: number; readonly input: number; readonly output: number; readonly outputPerRequest: number };
function budgetLimits(namespace: DurableValidationBudgetNamespace): BudgetLimits {
  if (namespace === 'retail-06-r24')
    return { requests: RETAILOPS_ANALYSIS_R24_MAX_REQUESTS, input: RETAILOPS_ANALYSIS_R24_MAX_INPUT_TOKENS, output: RETAILOPS_ANALYSIS_R24_MAX_OUTPUT_TOKENS, outputPerRequest: RETAILOPS_ANALYSIS_R24_MAX_OUTPUT_PER_REQUEST };
  return namespace === 'retail-06'
    ? { requests: RETAILOPS_ANALYSIS_MAX_REQUESTS, input: RETAILOPS_ANALYSIS_MAX_INPUT_TOKENS, output: RETAILOPS_ANALYSIS_MAX_OUTPUT_TOKENS, outputPerRequest: RETAILOPS_ANALYSIS_MAX_OUTPUT_PER_REQUEST }
    : { requests: DURABLE_VALIDATION_MAX_REQUESTS, input: DURABLE_VALIDATION_MAX_INPUT_TOKENS, output: DURABLE_VALIDATION_MAX_OUTPUT_TOKENS, outputPerRequest: DURABLE_VALIDATION_MAX_OUTPUT_PER_REQUEST };
}
type Usage = {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
};
type Call = {
  id: string;
  sessionId: string;
  modelId: string;
  state: CallState;
  estimatedInputTokens: number;
  reservedOutputTokens: number;
  usage?: Usage;
  diagnosticCodes?: ModelRequestDiagnosticCode[];
};
type LedgerDiagnostic = {
  at: number;
  sessionId: string;
  modelId: string;
  code: ModelRequestDiagnosticCode;
};
type Ledger = {
  version: 1;
  scope: 'instance';
  configFingerprint: string;
  calls: Call[];
  diagnostics?: LedgerDiagnostic[];
};

const SESSION_ID = /^[a-f0-9-]{36}$/iu;
const FINGERPRINT = /^[a-f0-9]{64}$/u;
const DIAGNOSTIC_CODES: readonly ModelRequestDiagnosticCode[] = [
  'provider_error',
  'network_error',
  'timeout',
  'stream_interrupted',
  'caller_cancelled',
  'usage_missing',
  'usage_invalid',
  'budget_exceeded',
  'ledger_lock_conflict',
  'ledger_read_failure',
  'ledger_write_failure',
  'ledger_integrity_failure',
  'reservation_failure',
  'settlement_failure',
];
const MAX_DIAGNOSTICS = 128;
const BUDGET_NAMESPACES: readonly DurableValidationBudgetNamespace[] = [
  '00b-02v',
  'retail-04',
  'retail-06',
  'retail-06-r24',
];

class BudgetDiagnosticError extends Error {
  constructor(
    message: string,
    readonly code: ModelRequestDiagnosticCode,
  ) {
    super(message);
    this.name = 'BudgetDiagnosticError';
  }
}

function isDiagnosticCode(value: unknown): value is ModelRequestDiagnosticCode {
  return DIAGNOSTIC_CODES.includes(value as ModelRequestDiagnosticCode);
}
function diagnosticError(
  message: string,
  code: ModelRequestDiagnosticCode,
): BudgetDiagnosticError {
  return new BudgetDiagnosticError(message, code);
}

function assertPrivateDirectory(directory: string): void {
  const stat = fs.lstatSync(directory);
  if (
    !stat.isDirectory() ||
    stat.isSymbolicLink() ||
    fs.realpathSync(directory) !== path.resolve(directory) ||
    (stat.mode & 0o077) !== 0 ||
    (typeof process.getuid === 'function' && stat.uid !== process.getuid())
  )
    throw diagnosticError(
      'Durable validation budget directory boundary rejected',
      'ledger_integrity_failure',
    );
}

function createDirectory(directory: string): void {
  try {
    if (!fs.existsSync(directory)) fs.mkdirSync(directory, { mode: 0o700 });
    assertPrivateDirectory(directory);
  } catch (error) {
    if (error instanceof BudgetDiagnosticError) throw error;
    throw diagnosticError(
      'Durable validation budget directory creation failed',
      'ledger_write_failure',
    );
  }
}

function ledgerPaths(
  storeDir: string,
  namespace: DurableValidationBudgetNamespace,
) {
  // R24 gets a fresh project data directory and a batch-bound fingerprint.
  // Reusing the retail-06 file path makes a namespace switch within that
  // instance fail closed instead of silently starting another empty ledger.
  const pathNamespace = namespace === 'retail-06-r24' ? 'retail-06' : namespace;
  const root = path.resolve(storeDir, 'retailops', pathNamespace);
  const directories = [
    path.dirname(root),
    root,
    path.join(root, 'model-budgets'),
  ];
  for (const directory of directories) createDirectory(directory);
  const directory = directories.at(-1)!;
  return {
    directory,
    file: path.join(directory, 'instance.json'),
    lock: path.join(directory, 'instance.lock'),
  };
}

function emptyLedger(configFingerprint: string): Ledger {
  return {
    version: 1,
    scope: 'instance',
    configFingerprint,
    calls: [],
    diagnostics: [],
  };
}

function validUsage(value: unknown): value is Usage {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  return ['input', 'output', 'cacheRead', 'cacheWrite'].every(
    (field) => Number.isSafeInteger(row[field]) && Number(row[field]) >= 0,
  );
}

function readLedger(file: string, configFingerprint: string, namespace: DurableValidationBudgetNamespace): Ledger {
  const limits = budgetLimits(namespace);
  if (!fs.existsSync(file)) return emptyLedger(configFingerprint);
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || (stat.mode & 0o077) !== 0)
    throw diagnosticError(
      'Durable validation budget ledger boundary rejected',
      'ledger_integrity_failure',
    );
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    throw diagnosticError(
      'Durable validation budget ledger read failed',
      'ledger_read_failure',
    );
  }
  let value: Partial<Ledger>;
  try {
    value = JSON.parse(text) as Partial<Ledger>;
  } catch {
    throw diagnosticError(
      'Durable validation budget ledger is invalid',
      'ledger_integrity_failure',
    );
  }
  if (
    value.version !== 1 ||
    value.scope !== 'instance' ||
    value.configFingerprint !== configFingerprint ||
    !Array.isArray(value.calls) ||
    value.calls.length > limits.requests
  )
    throw diagnosticError(
      'Durable validation budget ledger identity rejected',
      'ledger_integrity_failure',
    );
  for (const item of value.calls) {
    if (
      !item ||
      typeof item !== 'object' ||
      typeof item.id !== 'string' ||
      typeof item.sessionId !== 'string' ||
      !SESSION_ID.test(item.sessionId) ||
      typeof item.modelId !== 'string' ||
      item.modelId.length < 1 ||
      item.modelId.length > 128 ||
      !['reserved', 'dispatched', 'confirmed', 'uncertain'].includes(
        item.state,
      ) ||
      !Number.isSafeInteger(item.estimatedInputTokens) ||
      item.estimatedInputTokens < 0 ||
      !Number.isSafeInteger(item.reservedOutputTokens) ||
      item.reservedOutputTokens < 0 ||
      (item.usage !== undefined && !validUsage(item.usage)) ||
      (item.diagnosticCodes !== undefined &&
        (!Array.isArray(item.diagnosticCodes) ||
          item.diagnosticCodes.some((code) => !isDiagnosticCode(code))))
    )
      throw diagnosticError(
        'Durable validation budget ledger contents rejected',
        'ledger_integrity_failure',
      );
  }
  if (
    value.diagnostics !== undefined &&
    (!Array.isArray(value.diagnostics) ||
      value.diagnostics.length > MAX_DIAGNOSTICS ||
      value.diagnostics.some(
        (item) =>
          !item ||
          !Number.isSafeInteger(item.at) ||
          typeof item.sessionId !== 'string' ||
          !SESSION_ID.test(item.sessionId) ||
          typeof item.modelId !== 'string' ||
          item.modelId.length < 1 ||
          item.modelId.length > 128 ||
          !isDiagnosticCode(item.code),
      ))
  )
    throw diagnosticError(
      'Durable validation budget diagnostics rejected',
      'ledger_integrity_failure',
    );
  const ledger = value as Ledger;
  ledger.diagnostics ??= [];
  return ledger;
}

function writeLedger(file: string, directory: string, ledger: Ledger): void {
  const temporary = path.join(directory, '.instance.' + randomUUID() + '.tmp');
  try {
    const descriptor = fs.openSync(temporary, 'wx', 0o600);
    try {
      fs.writeFileSync(descriptor, JSON.stringify(ledger) + '\n', 'utf8');
      fs.fsyncSync(descriptor);
    } finally {
      fs.closeSync(descriptor);
    }
    fs.renameSync(temporary, file);
    const directoryFd = fs.openSync(directory, fs.constants.O_RDONLY);
    try {
      fs.fsyncSync(directoryFd);
    } finally {
      fs.closeSync(directoryFd);
    }
  } catch {
    try {
      fs.unlinkSync(temporary);
    } catch {
      // Preserve fail-closed behavior; details may contain local paths.
    }
    throw diagnosticError(
      'DURABLE_VALIDATION_LEDGER_WRITE_FAILED',
      'ledger_write_failure',
    );
  }
}

function withLedger<T>(
  storeDir: string,
  configFingerprint: string,
  operation: (ledger: Ledger, save: () => void) => T,
  namespace: DurableValidationBudgetNamespace = '00b-02v',
): T {
  if (!BUDGET_NAMESPACES.includes(namespace))
    throw diagnosticError(
      'Durable validation budget namespace rejected',
      'ledger_integrity_failure',
    );
  const paths = ledgerPaths(storeDir, namespace);
  let lockFd: number;
  try {
    lockFd = fs.openSync(paths.lock, 'wx', 0o600);
  } catch {
    throw diagnosticError(
      'DURABLE_VALIDATION_BUDGET_BUSY_OR_UNCERTAIN',
      'ledger_lock_conflict',
    );
  }
  try {
    let ledger: Ledger;
    try {
      ledger = readLedger(paths.file, configFingerprint, namespace);
    } catch (error) {
      if (error instanceof BudgetDiagnosticError) throw error;
      throw diagnosticError(
        'DURABLE_VALIDATION_LEDGER_READ_FAILED',
        'ledger_read_failure',
      );
    }
    const save = () => writeLedger(paths.file, paths.directory, ledger);
    return operation(ledger, save);
  } finally {
    fs.closeSync(lockFd);
    try {
      fs.unlinkSync(paths.lock);
    } catch {
      // A retained lock intentionally fails closed on the next request.
    }
  }
}

function confirmedTotals(calls: Call[]) {
  return calls.reduce(
    (totals, call) => {
      if (call.state !== 'confirmed' || !call.usage) return totals;
      totals.input +=
        call.usage.input + call.usage.cacheRead + call.usage.cacheWrite;
      totals.output += call.usage.output;
      return totals;
    },
    { input: 0, output: 0 },
  );
}

function unresolved(calls: Call[]): boolean {
  return calls.some((call) => call.state !== 'confirmed');
}

function recordDiagnostic(
  ledger: Ledger,
  save: () => void,
  sessionId: string,
  modelId: string,
  code: ModelRequestDiagnosticCode,
): void {
  const diagnostics = (ledger.diagnostics ??= []);
  if (diagnostics.length >= MAX_DIAGNOSTICS)
    throw diagnosticError(
      'Durable validation diagnostic ledger full',
      'ledger_write_failure',
    );
  diagnostics.push({ at: Date.now(), sessionId, modelId, code });
  save();
}

export function reserveDurableValidationModelRequest(input: {
  storeDir: string;
  sessionId: string;
  configFingerprint: string;
  modelId: string;
  request: ModelRequestInfo;
  ledgerNamespace?: DurableValidationBudgetNamespace;
}): ModelRequestAdmission {
  const ledgerNamespace = input.ledgerNamespace ?? '00b-02v';
  if (!BUDGET_NAMESPACES.includes(ledgerNamespace))
    throw diagnosticError(
      'Durable validation budget namespace rejected',
      'ledger_integrity_failure',
    );
  if (!FINGERPRINT.test(input.configFingerprint))
    throw new Error('Durable validation model identity rejected');
  if (!SESSION_ID.test(input.sessionId))
    throw new Error('Durable validation Session identity rejected');
  const limits = budgetLimits(ledgerNamespace);
  const estimatedInputTokens = Math.ceil(input.request.contextBytes / 2) + 512;
  const reservedOutputTokens = input.request.maxOutputTokens;
  if (
    !Number.isSafeInteger(estimatedInputTokens) ||
    estimatedInputTokens < 0 ||
    estimatedInputTokens > limits.input ||
    !Number.isSafeInteger(reservedOutputTokens) ||
    reservedOutputTokens < 1 ||
    reservedOutputTokens > limits.outputPerRequest
  )
    throw diagnosticError(
      'DURABLE_VALIDATION_TOKEN_RESERVATION_REJECTED',
      'budget_exceeded',
    );

  if (!input.modelId || input.modelId.length > 128)
    throw diagnosticError(
      'Durable validation model identity rejected',
      'reservation_failure',
    );
  const id = randomUUID();
  withLedger(input.storeDir, input.configFingerprint, (ledger, save) => {
    if (unresolved(ledger.calls))
      throw diagnosticError(
        'DURABLE_VALIDATION_USAGE_UNCERTAIN',
        'settlement_failure',
      );
    const totals = confirmedTotals(ledger.calls);
    const rejected =
      ledger.calls.length >= limits.requests
        ? 'DURABLE_VALIDATION_REQUEST_BUDGET_EXHAUSTED'
        : totals.input + estimatedInputTokens >
              limits.input ||
            totals.output + reservedOutputTokens >
              limits.output
          ? 'DURABLE_VALIDATION_TOKEN_BUDGET_EXHAUSTED'
          : undefined;
    if (rejected) {
      recordDiagnostic(
        ledger,
        save,
        input.sessionId,
        input.modelId,
        'budget_exceeded',
      );
      throw diagnosticError(rejected, 'budget_exceeded');
    }
    ledger.calls.push({
      id,
      sessionId: input.sessionId,
      modelId: input.modelId,
      state: 'reserved',
      estimatedInputTokens,
      reservedOutputTokens,
    });
    save();
  }, ledgerNamespace);

  return {
    dispatch() {
      withLedger(input.storeDir, input.configFingerprint, (ledger, save) => {
        const call = ledger.calls.find((item) => item.id === id);
        if (!call || call.state !== 'reserved')
          throw new Error('DURABLE_VALIDATION_RESERVATION_UNCERTAIN');
        call.state = 'dispatched';
        save();
      }, ledgerNamespace);
    },
    settle(result: ModelRequestResult) {
      withLedger(input.storeDir, input.configFingerprint, (ledger, save) => {
        const call = ledger.calls.find((item) => item.id === id);
        if (!call || call.state !== 'dispatched')
          throw diagnosticError(
            'DURABLE_VALIDATION_SETTLEMENT_UNCERTAIN',
            'settlement_failure',
          );
        const usageWasProvided = result.usage !== undefined;
        const usageIsValid = usageWasProvided && validUsage(result.usage);
        const usage = usageIsValid ? result.usage : undefined;
        if (usage) call.usage = { ...usage };
        const codes = new Set(result.diagnosticCodes ?? []);
        if (result.kind !== 'done' && codes.size === 0)
          codes.add(
            result.kind === 'aborted' ? 'caller_cancelled' : 'provider_error',
          );
        if (
          result.usageEvidence === 'missing' ||
          (!usageWasProvided && result.usageEvidence !== 'invalid')
        )
          codes.add('usage_missing');
        if (
          result.usageEvidence === 'invalid' ||
          (usageWasProvided && !usageIsValid)
        )
          codes.add('usage_invalid');
        if (result.usageEvidence === 'complete' && !usageIsValid)
          codes.add('usage_invalid');

        call.state = 'confirmed';
        const totals = confirmedTotals(ledger.calls);
        const exceeded =
          (usage?.output ?? 0) > call.reservedOutputTokens ||
          (usage
            ? usage.input + usage.cacheRead + usage.cacheWrite >
              call.estimatedInputTokens
            : false) ||
          totals.input > limits.input ||
          totals.output > limits.output;
        if (exceeded) codes.add('budget_exceeded');
        const uncertain =
          result.kind !== 'done' ||
          !usage ||
          result.usageEvidence === 'missing' ||
          result.usageEvidence === 'invalid' ||
          exceeded;
        call.state = uncertain ? 'uncertain' : 'confirmed';
        call.diagnosticCodes = [...codes];
        if (uncertain) {
          const diagnostics = (ledger.diagnostics ??= []);
          for (const code of codes) {
            if (diagnostics.length >= MAX_DIAGNOSTICS)
              throw diagnosticError(
                'Durable validation diagnostic ledger full',
                'ledger_write_failure',
              );
            diagnostics.push({
              at: Date.now(),
              sessionId: call.sessionId,
              modelId: call.modelId,
              code,
            });
          }
        }
        save();
        if (uncertain)
          throw diagnosticError(
            'DURABLE_VALIDATION_USAGE_UNCERTAIN',
            codes.values().next().value ?? 'settlement_failure',
          );
      }, ledgerNamespace);
    },
  };
}

export function readDurableValidationBudget(input: {
  storeDir: string;
  configFingerprint: string;
  ledgerNamespace?: DurableValidationBudgetNamespace;
}) {
  const namespace = input.ledgerNamespace ?? '00b-02v';
  return withLedger(
    input.storeDir,
    input.configFingerprint,
    (ledger) => structuredClone(ledger),
    namespace,
  );
}
