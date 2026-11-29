import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  DURABLE_VALIDATION_MAX_INPUT_TOKENS,
  DURABLE_VALIDATION_MAX_OUTPUT_PER_REQUEST,
  DURABLE_VALIDATION_MAX_OUTPUT_TOKENS,
  DURABLE_VALIDATION_MAX_REQUESTS,
} from './durable-validation-policy.js';
import type {
  ModelRequestAdmission,
  ModelRequestInfo,
  ModelRequestResult,
} from './metered-model-api.js';

type CallState = 'reserved' | 'dispatched' | 'confirmed' | 'uncertain';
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
};
type Ledger = {
  version: 1;
  scope: 'instance';
  configFingerprint: string;
  calls: Call[];
};

const SESSION_ID = /^[a-f0-9-]{36}$/iu;
const FINGERPRINT = /^[a-f0-9]{64}$/u;

function assertPrivateDirectory(directory: string): void {
  const stat = fs.lstatSync(directory);
  if (
    !stat.isDirectory() ||
    stat.isSymbolicLink() ||
    fs.realpathSync(directory) !== path.resolve(directory) ||
    (stat.mode & 0o077) !== 0 ||
    (typeof process.getuid === 'function' && stat.uid !== process.getuid())
  )
    throw new Error('Durable validation budget directory boundary rejected');
}

function createDirectory(directory: string): void {
  if (!fs.existsSync(directory)) fs.mkdirSync(directory, { mode: 0o700 });
  assertPrivateDirectory(directory);
}

function ledgerPaths(storeDir: string) {
  const root = path.resolve(storeDir, 'retailops', '00b-02v');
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
  return { version: 1, scope: 'instance', configFingerprint, calls: [] };
}

function validUsage(value: unknown): value is Usage {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  return ['input', 'output', 'cacheRead', 'cacheWrite'].every(
    (field) => Number.isSafeInteger(row[field]) && Number(row[field]) >= 0,
  );
}

function readLedger(file: string, configFingerprint: string): Ledger {
  if (!fs.existsSync(file)) return emptyLedger(configFingerprint);
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || (stat.mode & 0o077) !== 0)
    throw new Error('Durable validation budget ledger boundary rejected');
  const value = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<Ledger>;
  if (
    value.version !== 1 ||
    value.scope !== 'instance' ||
    value.configFingerprint !== configFingerprint ||
    !Array.isArray(value.calls) ||
    value.calls.length > DURABLE_VALIDATION_MAX_REQUESTS
  )
    throw new Error('Durable validation budget ledger identity rejected');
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
      (item.usage !== undefined && !validUsage(item.usage))
    )
      throw new Error('Durable validation budget ledger contents rejected');
  }
  return value as Ledger;
}

function writeLedger(file: string, directory: string, ledger: Ledger): void {
  const temporary = path.join(directory, '.instance.' + randomUUID() + '.tmp');
  const descriptor = fs.openSync(temporary, 'wx', 0o600);
  try {
    fs.writeFileSync(descriptor, JSON.stringify(ledger) + '\n', 'utf8');
    fs.fsyncSync(descriptor);
  } finally {
    fs.closeSync(descriptor);
  }
  try {
    fs.renameSync(temporary, file);
    const directoryFd = fs.openSync(directory, fs.constants.O_RDONLY);
    try {
      fs.fsyncSync(directoryFd);
    } finally {
      fs.closeSync(directoryFd);
    }
  } catch (error) {
    try {
      fs.unlinkSync(temporary);
    } catch {
      // The original write/rename error is authoritative.
    }
    throw error;
  }
}

function withLedger<T>(
  storeDir: string,
  configFingerprint: string,
  operation: (ledger: Ledger, save: () => void) => T,
): T {
  const paths = ledgerPaths(storeDir);
  let lockFd: number;
  try {
    lockFd = fs.openSync(paths.lock, 'wx', 0o600);
  } catch {
    throw new Error('DURABLE_VALIDATION_BUDGET_BUSY_OR_UNCERTAIN');
  }
  try {
    const ledger = readLedger(paths.file, configFingerprint);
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

export function reserveDurableValidationModelRequest(input: {
  storeDir: string;
  sessionId: string;
  configFingerprint: string;
  modelId: string;
  request: ModelRequestInfo;
}): ModelRequestAdmission {
  if (!FINGERPRINT.test(input.configFingerprint))
    throw new Error('Durable validation model identity rejected');
  if (!SESSION_ID.test(input.sessionId))
    throw new Error('Durable validation Session identity rejected');
  const estimatedInputTokens = Math.ceil(input.request.contextBytes / 2) + 512;
  const reservedOutputTokens = input.request.maxOutputTokens;
  if (
    !Number.isSafeInteger(estimatedInputTokens) ||
    estimatedInputTokens < 0 ||
    estimatedInputTokens > DURABLE_VALIDATION_MAX_INPUT_TOKENS ||
    !Number.isSafeInteger(reservedOutputTokens) ||
    reservedOutputTokens < 1 ||
    reservedOutputTokens > DURABLE_VALIDATION_MAX_OUTPUT_PER_REQUEST
  )
    throw new Error('DURABLE_VALIDATION_TOKEN_RESERVATION_REJECTED');

  if (!input.modelId || input.modelId.length > 128)
    throw new Error('Durable validation model identity rejected');
  const id = randomUUID();
  withLedger(input.storeDir, input.configFingerprint, (ledger, save) => {
    if (unresolved(ledger.calls))
      throw new Error('DURABLE_VALIDATION_USAGE_UNCERTAIN');
    if (ledger.calls.length >= DURABLE_VALIDATION_MAX_REQUESTS)
      throw new Error('DURABLE_VALIDATION_REQUEST_BUDGET_EXHAUSTED');
    const totals = confirmedTotals(ledger.calls);
    if (
      totals.input + estimatedInputTokens >
        DURABLE_VALIDATION_MAX_INPUT_TOKENS ||
      totals.output + reservedOutputTokens >
        DURABLE_VALIDATION_MAX_OUTPUT_TOKENS
    )
      throw new Error('DURABLE_VALIDATION_TOKEN_BUDGET_EXHAUSTED');
    ledger.calls.push({
      id,
      sessionId: input.sessionId,
      modelId: input.modelId,
      state: 'reserved',
      estimatedInputTokens,
      reservedOutputTokens,
    });
    save();
  });

  return {
    dispatch() {
      withLedger(input.storeDir, input.configFingerprint, (ledger, save) => {
        const call = ledger.calls.find((item) => item.id === id);
        if (!call || call.state !== 'reserved')
          throw new Error('DURABLE_VALIDATION_RESERVATION_UNCERTAIN');
        call.state = 'dispatched';
        save();
      });
    },
    settle(result: ModelRequestResult) {
      withLedger(input.storeDir, input.configFingerprint, (ledger, save) => {
        const call = ledger.calls.find((item) => item.id === id);
        if (!call || call.state !== 'dispatched')
          throw new Error('DURABLE_VALIDATION_SETTLEMENT_UNCERTAIN');
        const usage = validUsage(result.usage) ? result.usage : undefined;
        if (usage) call.usage = { ...usage };
        call.state = 'confirmed';
        const totals = confirmedTotals(ledger.calls);
        const uncertain =
          result.kind !== 'done' ||
          !usage ||
          usage.output > call.reservedOutputTokens ||
          usage.input + usage.cacheRead + usage.cacheWrite >
            call.estimatedInputTokens ||
          totals.input > DURABLE_VALIDATION_MAX_INPUT_TOKENS ||
          totals.output > DURABLE_VALIDATION_MAX_OUTPUT_TOKENS;
        call.state = uncertain ? 'uncertain' : 'confirmed';
        save();
        if (uncertain) throw new Error('DURABLE_VALIDATION_USAGE_UNCERTAIN');
      });
    },
  };
}

export function readDurableValidationBudget(input: {
  storeDir: string;
  configFingerprint: string;
}) {
  return withLedger(input.storeDir, input.configFingerprint, (ledger) =>
    structuredClone(ledger),
  );
}
