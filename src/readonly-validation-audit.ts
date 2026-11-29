import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { assertReadonlyValidationTaskRunId } from './readonly-validation-policy.js';
import {
  RETAILOPS_DEEPSEEK_MODEL,
  type RelayAuditRecord,
} from './readonly-validation-model-relay.js';

export type ReadonlyValidationTerminalState =
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'uncertain';
export type PersistedReadonlyValidationAuditRecord = RelayAuditRecord & {
  taskRunId: string;
};

const MODELS = new Set([
  RETAILOPS_DEEPSEEK_MODEL,
  'deepseek-v4.1-flash',
  'deepseek-v4.1-flash-1017',
]);
const REASONS = new Set([
  'token_expired',
  'request_limit',
  'input_budget',
  'output_budget',
  'cost_budget',
  'duplicate_request',
  'concurrent_request',
  'model_denied',
  'unauthorized_tool',
  'provider_tool_denied',
  'upstream_redirect',
  'upstream_status',
  'upstream_network_uncertain',
  'usage_missing',
  'usage_invalid',
  'usage_budget_exceeded',
  'stream_incomplete',
  'client_cancelled',
  'connect_denied',
  'upgrade_denied',
  'unsafe_runtime_network',
  'audit_failure',
  'internal_error',
]);
const EVENTS = new Set(['ready', 'usage', 'blocked', 'terminal']);
const INTEGERS = [
  'request',
  'requests',
  'inputTokens',
  'uncachedInputTokens',
  'cacheReadInputTokens',
  'cacheCreationInputTokens',
  'outputTokens',
  'cumulativeInputTokens',
  'cumulativeUncachedInputTokens',
  'cumulativeCacheReadInputTokens',
  'cumulativeCacheCreationInputTokens',
  'cumulativeOutputTokens',
] as const;
const MAX_BYTES = 1024 * 1024;

function realDirectory(directory: string, create = false): string {
  if (create && !fs.existsSync(directory))
    fs.mkdirSync(directory, { mode: 0o700 });
  const stat = fs.lstatSync(directory);
  if (
    !stat.isDirectory() ||
    stat.isSymbolicLink() ||
    fs.realpathSync(directory) !== path.resolve(directory)
  ) {
    throw new Error('readonly_validation audit directory boundary rejected');
  }
  return directory;
}

function sanitize(value: unknown): RelayAuditRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('readonly_validation audit record rejected');
  const source = value as Record<string, unknown>;
  if (typeof source.event !== 'string' || !EVENTS.has(source.event))
    throw new Error('readonly_validation audit event rejected');
  const result: RelayAuditRecord = {
    event: source.event as RelayAuditRecord['event'],
  };
  for (const field of INTEGERS) {
    const fieldValue = source[field];
    if (fieldValue === undefined) continue;
    if (!Number.isSafeInteger(fieldValue) || Number(fieldValue) < 0)
      throw new Error('readonly_validation audit numeric value rejected');
    result[field] = Number(fieldValue);
  }
  if (source.model !== undefined) {
    if (typeof source.model !== 'string' || !MODELS.has(source.model))
      throw new Error('readonly_validation audit model rejected');
    result.model = source.model;
  }
  if (source.reason !== undefined) {
    if (typeof source.reason !== 'string' || !REASONS.has(source.reason))
      throw new Error('readonly_validation audit reason rejected');
    result.reason = source.reason;
  }
  if (source.estimatedCostUsdAtPeak !== undefined) {
    if (
      typeof source.estimatedCostUsdAtPeak !== 'string' ||
      !/^\d+\.\d{9}$/u.test(source.estimatedCostUsdAtPeak)
    )
      throw new Error('readonly_validation audit cost rejected');
    result.estimatedCostUsdAtPeak = source.estimatedCostUsdAtPeak;
  }
  if (source.budgetEnforcement !== undefined) {
    if (source.budgetEnforcement !== 'relay_local_guard')
      throw new Error('readonly_validation audit budget marker rejected');
    result.budgetEnforcement = 'relay_local_guard';
  }
  if (source.terminalState !== undefined) {
    if (
      source.event !== 'terminal' ||
      !['completed', 'failed', 'cancelled', 'uncertain'].includes(
        String(source.terminalState),
      )
    )
      throw new Error('readonly_validation audit terminal state rejected');
    result.terminalState =
      source.terminalState as ReadonlyValidationTerminalState;
  }
  if (source.blockedReason !== undefined) {
    if (
      source.event !== 'terminal' ||
      typeof source.blockedReason !== 'string' ||
      !REASONS.has(source.blockedReason)
    )
      throw new Error('readonly_validation audit blocked reason rejected');
    result.blockedReason = source.blockedReason;
  }
  if (source.actualModels !== undefined) {
    if (
      source.event !== 'terminal' ||
      !Array.isArray(source.actualModels) ||
      source.actualModels.some((m) => typeof m !== 'string' || !MODELS.has(m))
    )
      throw new Error('readonly_validation audit models rejected');
    result.actualModels = [...new Set(source.actualModels as string[])].sort();
  }
  return result;
}

function terminalRecord(
  events: RelayAuditRecord[],
  state: ReadonlyValidationTerminalState,
): RelayAuditRecord {
  const totals = [...events]
    .reverse()
    .find((e) => e.event === 'usage' || e.event === 'blocked');
  const count = events.reduce(
    (n, e) => Math.max(n, e.request ?? 0, e.requests ?? 0),
    0,
  );
  const actualModels = [
    ...new Set(
      events
        .map((e) => e.model)
        .filter((m): m is string => !!m && MODELS.has(m)),
    ),
  ].sort();
  const blockedReason = [...events]
    .reverse()
    .find((e) => e.event === 'blocked' && e.reason)?.reason;
  const total = (
    cumulative: keyof RelayAuditRecord,
    perRequest: keyof RelayAuditRecord,
  ): number | undefined => {
    const value = totals?.[cumulative] ?? totals?.[perRequest];
    return typeof value === 'number' ? value : undefined;
  };
  return {
    event: 'terminal',
    terminalState: state,
    requests: count,
    ...(actualModels.length ? { actualModels } : {}),
    ...(blockedReason ? { blockedReason } : {}),
    ...(total('cumulativeInputTokens', 'inputTokens') !== undefined
      ? { cumulativeInputTokens: total('cumulativeInputTokens', 'inputTokens') }
      : {}),
    ...(total('cumulativeUncachedInputTokens', 'uncachedInputTokens') !==
    undefined
      ? {
          cumulativeUncachedInputTokens: total(
            'cumulativeUncachedInputTokens',
            'uncachedInputTokens',
          ),
        }
      : {}),
    ...(total('cumulativeCacheReadInputTokens', 'cacheReadInputTokens') !==
    undefined
      ? {
          cumulativeCacheReadInputTokens: total(
            'cumulativeCacheReadInputTokens',
            'cacheReadInputTokens',
          ),
        }
      : {}),
    ...(total(
      'cumulativeCacheCreationInputTokens',
      'cacheCreationInputTokens',
    ) !== undefined
      ? {
          cumulativeCacheCreationInputTokens: total(
            'cumulativeCacheCreationInputTokens',
            'cacheCreationInputTokens',
          ),
        }
      : {}),
    ...(total('cumulativeOutputTokens', 'outputTokens') !== undefined
      ? {
          cumulativeOutputTokens: total(
            'cumulativeOutputTokens',
            'outputTokens',
          ),
        }
      : {}),
    ...(totals?.estimatedCostUsdAtPeak
      ? { estimatedCostUsdAtPeak: totals.estimatedCostUsdAtPeak }
      : {}),
    ...(totals?.budgetEnforcement
      ? { budgetEnforcement: totals.budgetEnforcement }
      : {}),
  };
}

export function persistReadonlyValidationAudit(input: {
  dataDir: string;
  taskRunId: string;
  events: RelayAuditRecord[];
  terminalState: ReadonlyValidationTerminalState;
}): string {
  const taskRunId = assertReadonlyValidationTaskRunId(input.taskRunId);
  const dataDir = realDirectory(path.resolve(input.dataDir));
  const retailops = realDirectory(path.join(dataDir, 'retailops'));
  const root = realDirectory(path.join(retailops, '00f-validation'));
  const directory = realDirectory(path.join(root, 'audits'), true);
  const target = path.join(directory, taskRunId + '.jsonl');
  const records = input.events.map(sanitize);
  records.push(sanitize(terminalRecord(records, input.terminalState)));
  const content =
    records
      .map((record) => JSON.stringify({ taskRunId, ...record }))
      .join('\n') + '\n';
  if (Buffer.byteLength(content, 'utf8') > MAX_BYTES)
    throw new Error('readonly_validation audit exceeds size limit');
  const temporary = path.join(
    directory,
    '.' + taskRunId + '.' + randomBytes(12).toString('hex') + '.tmp',
  );
  let fd: number | undefined;
  try {
    fd = fs.openSync(temporary, 'wx', 0o600);
    fs.writeFileSync(fd, content, 'utf8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    fs.linkSync(temporary, target);
    fs.unlinkSync(temporary);
    fs.chmodSync(target, 0o600);
    return target;
  } catch (error) {
    if (fd !== undefined) fs.closeSync(fd);
    try {
      fs.unlinkSync(temporary);
    } catch {
      /* preserve persistence error */
    }
    throw error;
  }
}

export function readReadonlyValidationAudit(
  dataDir: string,
  taskRunIdValue: unknown,
): PersistedReadonlyValidationAuditRecord[] {
  const taskRunId = assertReadonlyValidationTaskRunId(taskRunIdValue);
  const resolvedDataDir = realDirectory(path.resolve(dataDir));
  const root = realDirectory(
    path.join(
      realDirectory(path.join(resolvedDataDir, 'retailops')),
      '00f-validation',
    ),
  );
  const directory = realDirectory(path.join(root, 'audits'));
  const file = path.join(directory, taskRunId + '.jsonl');
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_BYTES)
    throw new Error('readonly_validation audit file boundary rejected');
  const raw = fs.readFileSync(file, 'utf8');
  if (!raw.endsWith('\n'))
    throw new Error('readonly_validation audit is incomplete');
  return raw
    .trimEnd()
    .split('\n')
    .map((line) => {
      const row = JSON.parse(line) as Record<string, unknown>;
      if (row.taskRunId !== taskRunId)
        throw new Error('readonly_validation audit task id mismatch');
      return { taskRunId, ...sanitize(row) };
    });
}

/** A successful real-model acceptance requires a durable, usage-bearing audit. */
export function isCompleteReadonlyValidationAudit(
  records: readonly PersistedReadonlyValidationAuditRecord[],
): boolean {
  if (records.length < 3 || records[0]?.event !== 'ready') return false;
  const terminal = records.at(-1);
  if (
    terminal?.event !== 'terminal' ||
    terminal.terminalState !== 'completed' ||
    records
      .slice(1, -1)
      .some(
        (record) => record.event === 'terminal' || record.event === 'blocked',
      )
  )
    return false;

  const usage = records
    .slice(1, -1)
    .filter((record) => record.event === 'usage');
  if (usage.length === 0 || terminal.requests !== usage.length) return false;
  const models = new Set<string>();
  for (const [index, record] of usage.entries()) {
    if (
      record.request !== index + 1 ||
      !record.model ||
      !MODELS.has(record.model) ||
      record.inputTokens === undefined ||
      record.outputTokens === undefined ||
      record.uncachedInputTokens === undefined ||
      record.cacheReadInputTokens === undefined ||
      record.cacheCreationInputTokens === undefined ||
      record.cumulativeInputTokens === undefined ||
      record.cumulativeUncachedInputTokens === undefined ||
      record.cumulativeCacheReadInputTokens === undefined ||
      record.cumulativeCacheCreationInputTokens === undefined ||
      record.cumulativeOutputTokens === undefined ||
      record.estimatedCostUsdAtPeak === undefined ||
      record.budgetEnforcement !== 'relay_local_guard'
    )
      return false;
    models.add(record.model);
  }

  const lastUsage = usage.at(-1)!;
  const terminalModels = [...(terminal.actualModels ?? [])].sort();
  return (
    terminal.cumulativeInputTokens === lastUsage.cumulativeInputTokens &&
    terminal.cumulativeUncachedInputTokens ===
      lastUsage.cumulativeUncachedInputTokens &&
    terminal.cumulativeCacheReadInputTokens ===
      lastUsage.cumulativeCacheReadInputTokens &&
    terminal.cumulativeCacheCreationInputTokens ===
      lastUsage.cumulativeCacheCreationInputTokens &&
    terminal.cumulativeOutputTokens === lastUsage.cumulativeOutputTokens &&
    terminal.estimatedCostUsdAtPeak === lastUsage.estimatedCostUsdAtPeak &&
    terminal.budgetEnforcement === 'relay_local_guard' &&
    JSON.stringify(terminalModels) === JSON.stringify([...models].sort())
  );
}
