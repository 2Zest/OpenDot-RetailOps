import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { DraftRevisionRepository } from '../ports/draft-revision-repository.js';
import type { RetailRepositoryPorts } from '../ports/retail-repositories.js';
import { DraftRevisionApplicationService } from './freeze-draft-revision.js';
import { analysisScopeBindingSchema, type AnalysisDecision, type AnalysisScopeBinding, type AnalysisToolResultBinding } from '../../domain/decision/analysis-decision.js';
import { draftSchema } from '../../domain/decision/draft.js';
import { assessSellability, asOfSchema, batchSchema, productSchema, type AsOf } from '../../domain/index.js';
import { markdownCalculationResultSchema } from '../../domain/decision/markdown-calculation.js';
import { canonicalSha256 } from './freeze-draft-revision.js';

const reference = z.string().trim().min(1).max(128);
export const submitAnalysisDraftCommandSchema = z.discriminatedUnion('disposition', [
  z.object({
    disposition: z.literal('NO_ACTION'),
    rationale: z.string().trim().min(1).max(2000),
    uncertainties: z.array(z.string().trim().min(1).max(500)).max(32),
    resultRefs: z.array(reference).min(1).max(32),
  }).strict(),
  z.object({
    disposition: z.literal('ACTION_PROPOSED'),
    rationale: z.string().trim().min(1).max(2000),
    uncertainties: z.array(z.string().trim().min(1).max(500)).max(32),
    resultRefs: z.array(reference).min(1).max(32),
    proposal: z.object({
      resultRef: reference,
      candidateOrdinal: z.number().int().nonnegative().safe(),
    }).strict(),
  }).strict(),
]);
export type SubmitAnalysisDraftCommand = z.infer<typeof submitAnalysisDraftCommandSchema>;

export interface TrustedAnalysisToolResult {
  readonly binding: AnalysisToolResultBinding;
  readonly argumentsDigest: string;
  readonly result: unknown;
}

export interface SubmitAnalysisDraftDependencies {
  readonly repositories: RetailRepositoryPorts;
  readonly revisions: DraftRevisionRepository;
  readonly revisionService: DraftRevisionApplicationService;
  readonly scope: AnalysisScopeBinding;
  readonly sessionId: string;
  readonly taskId: string;
  readonly submitCallId: string;
  readonly idempotencyKey: string;
  readonly trustedResults: ReadonlyMap<string, TrustedAnalysisToolResult>;
  readonly authorize: () => void;
  readonly now?: () => Date;
  readonly asOf?: () => AsOf;
  readonly transaction: <T>(action: () => T extends PromiseLike<unknown> ? never : T) => T;
}

export type SubmitAnalysisDraftResult = {
  readonly status: 'DRAFTED';
  readonly draftId: string;
  readonly revision: number;
  readonly canonicalDigest: string;
  readonly disposition: AnalysisDecision['disposition'];
  readonly idempotentReplay: boolean;
};

export class SubmitAnalysisDraftError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = 'SubmitAnalysisDraftError';
  }
}

function stableJson(value: unknown, depth = 0): string {
  if (depth > 32) throw new SubmitAnalysisDraftError('INVALID_RESULT', 'Tool result depth exceeded');
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new SubmitAnalysisDraftError('INVALID_RESULT', 'Tool result contains a non-finite number');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return '[' + value.map((entry) => stableJson(entry, depth + 1)).join(',') + ']';
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return '{' + Object.keys(record).sort().map((key) => {
      if (record[key] === undefined) throw new SubmitAnalysisDraftError('INVALID_RESULT', 'Tool result contains undefined');
      return JSON.stringify(key) + ':' + stableJson(record[key], depth + 1);
    }).join(',') + '}';
  }
  throw new SubmitAnalysisDraftError('INVALID_RESULT', 'Tool result is not JSON data');
}

export function digestAnalysisData(value: unknown): string {
  return 'sha256:' + createHash('sha256').update(stableJson(value), 'utf8').digest('hex');
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values)];
}

function businessDate(asOf: AsOf): string {
  return asOf.basis === 'DATE_ONLY'
    ? asOf.value
    : new Date(asOf.value).toISOString().slice(0, 10);
}

function daysBetween(start: string, end: string): number {
  return Math.floor(
    (Date.parse(end + 'T00:00:00.000Z') - Date.parse(start + 'T00:00:00.000Z')) /
      86_400_000,
  );
}

function expectedEvidenceProvenance(
  evidenceIds: readonly string[],
  dependencies: SubmitAnalysisDraftDependencies,
  today: string,
  maxAgeDays: number,
) {
  const items = evidenceIds.map((id) => {
    const evidence = dependencies.repositories.evidence.findById(id);
    if (!evidence)
      throw new SubmitAnalysisDraftError('REQUIRED_FACTS_MISSING', 'Current batch/product Evidence is unavailable');
    const observedDate = evidence.observedAt.length === 10
      ? evidence.observedAt
      : new Date(evidence.observedAt).toISOString().slice(0, 10);
    const ageDays = daysBetween(observedDate, today);
    return {
      id: evidence.id,
      sourceKind: evidence.sourceKind,
      observedAt: evidence.observedAt,
      ageDays: ageDays < 0 ? null : ageDays,
      freshness: ageDays < 0
        ? 'FUTURE_OR_UNKNOWN'
        : ageDays <= maxAgeDays
          ? 'CURRENT'
          : 'STALE',
      ...(evidence.sourceKind === 'PUBLIC_HISTORICAL' || evidence.sourceKind === 'LIVE_DEVICE'
        ? { sourceRevision: evidence.sourceRevision }
        : {}),
      ...(evidence.sourceKind === 'DERIVED'
        ? { methodVersion: evidence.methodVersion }
        : {}),
    };
  });
  return { status: 'AVAILABLE', items };
}

function assertCurrentBatchFacts(
  item: TrustedAnalysisToolResult,
  dependencies: SubmitAnalysisDraftDependencies,
  scope: AnalysisScopeBinding,
  asOf: AsOf,
): { product: z.infer<typeof productSchema>; batch: z.infer<typeof batchSchema> } {
  if (item.binding.toolName !== 'retailops_get_batch')
    throw new SubmitAnalysisDraftError('REQUIRED_FACTS_MISSING', 'A current native Batch read is required for every decision');
  const result = item.result as Record<string, any>;
  const product = productSchema.safeParse(result.product);
  const batch = batchSchema.safeParse(result.batch);
  const currentProduct = dependencies.repositories.products.findById(scope.productId);
  const currentBatch = dependencies.repositories.batches.findById(scope.batchId);
  const parsedCurrentProduct = productSchema.safeParse(currentProduct);
  const parsedCurrentBatch = batchSchema.safeParse(currentBatch);
  if (!product.success || !batch.success || !parsedCurrentProduct.success || !parsedCurrentBatch.success
    || result.status !== 'FOUND'
    || product.data.id !== scope.productId
    || batch.data.id !== scope.batchId
    || batch.data.productId !== scope.productId
    || digestAnalysisData(product.data) !== digestAnalysisData(parsedCurrentProduct.data)
    || digestAnalysisData(batch.data) !== digestAnalysisData(parsedCurrentBatch.data))
    throw new SubmitAnalysisDraftError('FACT_SNAPSHOT_MISMATCH', 'Native batch facts differ from the current authorized Product/Batch snapshot');

  const freshnessRule = result.freshnessRule as Record<string, unknown> | undefined;
  if (freshnessRule?.basis !== 'evidence.observedAt'
    || !Number.isSafeInteger(freshnessRule.maxAgeDays)
    || Number(freshnessRule.maxAgeDays) < 0
    || Number(freshnessRule.maxAgeDays) > 366)
    throw new SubmitAnalysisDraftError('FACT_FRESHNESS_INVALID', 'Batch read freshness rule is missing or invalid');
  const maxAgeDays = Number(freshnessRule.maxAgeDays);
  const today = businessDate(asOf);
  const provenance = result.provenance as Record<string, any> | undefined;
  const expectedBatch = expectedEvidenceProvenance(batch.data.evidenceIds, dependencies, today, maxAgeDays);
  const expectedProduct = expectedEvidenceProvenance(product.data.evidenceIds, dependencies, today, maxAgeDays);
  if (digestAnalysisData(provenance?.batch) !== digestAnalysisData(expectedBatch)
    || digestAnalysisData(provenance?.product) !== digestAnalysisData(expectedProduct)
    || [...expectedBatch.items, ...expectedProduct.items].some((entry) => entry.freshness !== 'CURRENT'))
    throw new SubmitAnalysisDraftError('FACT_EVIDENCE_STALE', 'Batch or Product Evidence is missing, stale, future-dated, or changed');

  const expectedEvidenceIds = unique([...product.data.evidenceIds, ...batch.data.evidenceIds]).sort();
  const actualEvidenceIds = [...item.binding.evidenceIds].sort();
  const expectedSourceKinds = [...new Set([...expectedBatch.items, ...expectedProduct.items].map((entry) => entry.sourceKind))].sort();
  const expectedObservedAt = [...new Set([...expectedBatch.items, ...expectedProduct.items].map((entry) => entry.observedAt))].sort();
  if (JSON.stringify(actualEvidenceIds) !== JSON.stringify(expectedEvidenceIds)
    || JSON.stringify(item.binding.sourceKinds) !== JSON.stringify(expectedSourceKinds)
    || JSON.stringify(item.binding.observedAt) !== JSON.stringify(expectedObservedAt)
    || item.binding.freshness !== 'CURRENT')
    throw new SubmitAnalysisDraftError('FACT_BINDING_MISMATCH', 'Native result Evidence binding does not match the current batch facts');

  const sellability = assessSellability({
    expiry: batch.data.expiry,
    asOf,
    qualityStatus: batch.data.qualityStatus,
  });
  if (sellability.status === 'UNRESOLVED'
    || digestAnalysisData(result.sellability) !== digestAnalysisData(sellability))
    throw new SubmitAnalysisDraftError('FACT_SELLABILITY_MISMATCH', 'Expiry/quality status is incomplete or differs from the current business date');
  return { product: product.data, batch: batch.data };
}

function deterministicId(prefix: string, key: string): string {
  const digest = createHash('sha256').update(prefix + '\u001f' + key, 'utf8').digest('hex');
  return prefix + '-' + digest;
}

function collectFreshness(value: unknown, found: Set<string>, depth = 0): void {
  if (depth > 24 || value === null || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const item of value) collectFreshness(item, found, depth + 1);
    return;
  }
  const record = value as Record<string, unknown>;
  if (record.freshness === 'STALE' || record.freshness === 'FUTURE_OR_UNKNOWN') found.add(String(record.freshness));
  for (const item of Object.values(record)) collectFreshness(item, found, depth + 1);
}

function trustedResultIsUsable(item: TrustedAnalysisToolResult): boolean {
  const value = item.result as Record<string, unknown> | null;
  if (!value || typeof value !== 'object' || digestAnalysisData(item.result) !== item.binding.resultDigest) return false;
  const freshness = new Set<string>();
  collectFreshness(value, freshness);
  if (freshness.size > 0) return false;
  switch (item.binding.toolName) {
    case 'retailops_get_product':
    case 'retailops_get_batch':
      return value.status === 'FOUND';
    case 'retailops_estimate_demand': {
      const estimate = value.estimate as Record<string, unknown> | undefined;
      return value.status === 'COMPLETED' && estimate?.status === 'ESTIMATED';
    }
    case 'retailops_measure_markdown': {
      const calculated = value.result as Record<string, unknown> | undefined;
      return value.status === 'PROPOSAL' && calculated?.status !== 'NOT_COMPUTABLE'
        && value.businessApproval === 'REQUIRED' && value.executionAuthority === 'NONE';
    }
  }
}

function assertTrustedResult(item: TrustedAnalysisToolResult | undefined, resultRef: string, dependencies: SubmitAnalysisDraftDependencies): asserts item is TrustedAnalysisToolResult {
  if (!item) throw new SubmitAnalysisDraftError('RESULT_NOT_FOUND', 'A referenced native Tool Result is absent from this Task');
  if (item.binding.resultRef !== resultRef)
    throw new SubmitAnalysisDraftError('RESULT_REFERENCE_MISMATCH', 'Native Tool Result reference does not match');
  if (item.binding.sessionId !== dependencies.sessionId)
    throw new SubmitAnalysisDraftError('SESSION_MISMATCH', 'Native Tool Result belongs to another Session');
  if (item.binding.taskId !== dependencies.taskId)
    throw new SubmitAnalysisDraftError('TASK_MISMATCH', 'Native Tool Result belongs to another Task');
  if (!trustedResultIsUsable(item))
    throw new SubmitAnalysisDraftError('RESULT_INVALID_OR_STALE', 'Native Tool Result digest, freshness or result status is not valid');
}

function checkResultScope(item: TrustedAnalysisToolResult, scope: AnalysisScopeBinding): void {
  const value = item.result as Record<string, any>;
  if (item.binding.toolName === 'retailops_get_product'
    && value.product?.id !== scope.productId)
    throw new SubmitAnalysisDraftError('OUT_OF_SCOPE', 'Product result does not match the authorized scope');
  if (item.binding.toolName === 'retailops_get_batch'
    && (value.batch?.id !== scope.batchId || value.batch?.productId !== scope.productId))
    throw new SubmitAnalysisDraftError('OUT_OF_SCOPE', 'Batch result does not match the authorized scope');
  if (item.binding.toolName === 'retailops_estimate_demand'
    && (value.estimate?.storeId !== scope.storeId || value.estimate?.skuId !== scope.skuId))
    throw new SubmitAnalysisDraftError('OUT_OF_SCOPE', 'Demand result does not match the authorized store/SKU scope');
  if (item.binding.toolName === 'retailops_measure_markdown') {
    const input = value.result?.inputSnapshot;
    if (!input || input.batch?.id !== scope.batchId || input.batch?.productId !== scope.productId
      || input.policy?.id !== scope.policyId || input.policy?.revision !== scope.policyRevision)
      throw new SubmitAnalysisDraftError('OUT_OF_SCOPE', 'Markdown result does not match the authorized Batch/Policy scope');
  }
}

export function submitAnalysisDraft(
  rawCommand: unknown,
  dependencies: SubmitAnalysisDraftDependencies,
): SubmitAnalysisDraftResult {
  const parsed = submitAnalysisDraftCommandSchema.safeParse(rawCommand);
  if (!parsed.success) throw new SubmitAnalysisDraftError('INVALID_COMMAND', parsed.error.message);
  const command = parsed.data;
  const scopeResult = analysisScopeBindingSchema.safeParse(dependencies.scope);
  if (!scopeResult.success || !dependencies.sessionId.trim() || !dependencies.taskId.trim()
    || !dependencies.submitCallId.trim() || !dependencies.idempotencyKey.trim())
    throw new SubmitAnalysisDraftError('INVALID_AUTHORITY', 'Trusted analysis Session/Task scope is invalid');
  if (new Set(command.resultRefs).size !== command.resultRefs.length)
    throw new SubmitAnalysisDraftError('INVALID_COMMAND', 'Tool result references must be unique');

  const now = (dependencies.now ?? (() => new Date()))();
  if (!Number.isFinite(now.getTime())) throw new SubmitAnalysisDraftError('INVALID_AUTHORITY', 'Host clock is invalid');
  const asOfResult = asOfSchema.safeParse(dependencies.asOf?.() ?? {
    basis: 'DATE_ONLY',
    value: now.toISOString().slice(0, 10),
    timeZone: 'UTC',
  });
  if (!asOfResult.success)
    throw new SubmitAnalysisDraftError('INVALID_AUTHORITY', 'Trusted business date is invalid');
  const asOf = asOfResult.data;

  const selected = command.resultRefs.map((resultRef) => {
    const item = dependencies.trustedResults.get(resultRef);
    assertTrustedResult(item, resultRef, dependencies);
    checkResultScope(item, scopeResult.data);
    for (const evidenceId of item.binding.evidenceIds) {
      const evidence = dependencies.repositories.evidence.findById(evidenceId);
      if (!evidence) throw new SubmitAnalysisDraftError('UNTRUSTED_EVIDENCE', 'A cited Evidence record is not persisted');
    }
    return item;
  });
  if (!selected.some((item) => item.binding.evidenceIds.length > 0))
    throw new SubmitAnalysisDraftError('UNTRUSTED_EVIDENCE', 'At least one current tool result must bind persisted Evidence');
  const batchReads = selected.filter((item) => item.binding.toolName === 'retailops_get_batch');
  if (batchReads.length === 0)
    throw new SubmitAnalysisDraftError('REQUIRED_FACTS_MISSING', 'A current native Batch read is required; Product Evidence alone is insufficient');
  const currentFacts = batchReads.map((item) => assertCurrentBatchFacts(item, dependencies, scopeResult.data, asOf));
  if (currentFacts.some((facts) => digestAnalysisData(facts) !== digestAnalysisData(currentFacts[0])))
    throw new SubmitAnalysisDraftError('FACT_SNAPSHOT_CONFLICT', 'Selected Batch reads disagree about current Product/Batch facts');

  let selectedProposal: {
    result: TrustedAnalysisToolResult;
    candidateOrdinal: number;
    candidate: Record<string, any>;
    calculation: Record<string, any>;
  } | undefined;
  if (command.disposition === 'ACTION_PROPOSED') {
    const result = dependencies.trustedResults.get(command.proposal.resultRef);
    if (!command.resultRefs.includes(command.proposal.resultRef))
      throw new SubmitAnalysisDraftError('UNTRUSTED_CALCULATION', 'Action proposal must cite a result listed by the command');
    assertTrustedResult(result, command.proposal.resultRef, dependencies);
    if (result.binding.toolName !== 'retailops_measure_markdown')
      throw new SubmitAnalysisDraftError('UNTRUSTED_CALCULATION', 'Action proposal must cite this Task’s trusted markdown result');
    checkResultScope(result, scopeResult.data);
    const rawResult = result.result as Record<string, any>;
    if (rawResult.dataClassification !== 'SIMULATED'
      || !Array.isArray(rawResult.sourceKinds)
      || rawResult.sourceKinds.some((kind: string) => kind !== 'SIMULATED'))
      throw new SubmitAnalysisDraftError('UNTRUSTED_CALCULATION', 'Only the approved SIMULATED calculation fixture can produce a V0 action candidate');
    const calculationResult = markdownCalculationResultSchema.safeParse(rawResult.result);
    if (!calculationResult.success || calculationResult.data.status !== 'CALCULATED')
      throw new SubmitAnalysisDraftError('UNTRUSTED_CALCULATION', 'Markdown calculation did not produce a validated candidate');
    const candidate = calculationResult.data.candidates.find(
      (item) => item.inputOrdinal === command.proposal.candidateOrdinal,
    );
    if (!candidate || candidate.status !== 'CALCULATED' || !candidate.hardRulesPassed
      || candidate.proposedPrice === null || candidate.metrics?.endingQty === null
      || !candidate.metrics?.endingQty)
      throw new SubmitAnalysisDraftError('UNTRUSTED_CALCULATION', 'Candidate failed a deterministic hard rule');
    selectedProposal = {
      result,
      candidateOrdinal: command.proposal.candidateOrdinal,
      candidate,
      calculation: calculationResult.data as unknown as Record<string, any>,
    };
  }

  const product = dependencies.repositories.products.findById(scopeResult.data.productId);
  const batch = dependencies.repositories.batches.findById(scopeResult.data.batchId);
  const policy = dependencies.repositories.policies.findByIdAndRevision(
    scopeResult.data.policyId,
    scopeResult.data.policyRevision,
  );
  if (!product || !batch || !policy || batch.productId !== product.id)
    throw new SubmitAnalysisDraftError('SOURCE_MISMATCH', 'Authorized Product, Batch or Policy is unavailable');
  if (selectedProposal) {
    const snapshot = selectedProposal.calculation.inputSnapshot as Record<string, any> | null | undefined;
    if (!snapshot
      || digestAnalysisData(snapshot.batch) !== digestAnalysisData(batch)
      || digestAnalysisData(snapshot.policy) !== digestAnalysisData(policy)
      || digestAnalysisData(snapshot.asOf) !== digestAnalysisData(asOf))
      throw new SubmitAnalysisDraftError('UNTRUSTED_CALCULATION', 'Markdown calculation input differs from the current Batch, Policy or business date');
  }
  const allEvidenceIds = unique([
    ...product.evidenceIds,
    ...batch.evidenceIds,
    ...(command.disposition === 'ACTION_PROPOSED' ? policy.evidenceIds : []),
  ]);
  for (const evidenceId of allEvidenceIds) {
    const evidence = dependencies.repositories.evidence.findById(evidenceId);
    if (!evidence) throw new SubmitAnalysisDraftError('SOURCE_MISMATCH', 'Required snapshot Evidence is unavailable');
  }
  const selectedEvidence = new Set(selected.flatMap((item) => item.binding.evidenceIds));
  if (allEvidenceIds.some((id) => !selectedEvidence.has(id)))
    throw new SubmitAnalysisDraftError('UNTRUSTED_EVIDENCE', 'Every Draft Evidence must be present in a current authorized Tool Result');
  const snapshots = unique(allEvidenceIds.map((id) => dependencies.repositories.evidence.findById(id)!.snapshotId));
  if (snapshots.length !== 1)
    throw new SubmitAnalysisDraftError('SOURCE_MISMATCH', 'Evidence records do not share one canonical source snapshot');

  const draftId = deterministicId('analysis-draft', dependencies.idempotencyKey);
  const snapshotId = snapshots[0]!;
  const operationId = command.disposition === 'ACTION_PROPOSED'
    ? deterministicId('analysis-operation', dependencies.idempotencyKey)
    : undefined;
  const modelCommandDigest = canonicalSha256({
    command,
    selectedResults: selected.map((item) => ({
      resultRef: item.binding.resultRef,
      resultDigest: item.binding.resultDigest,
      argumentsDigest: item.argumentsDigest,
    })),
  });
  const eventId = deterministicId('analysis-revision', dependencies.idempotencyKey);
  dependencies.authorize();

  const operationIds = operationId ? [operationId] : [];
  const evidenceBindings = selected.map((item) => item.binding);
  const operationBindings = selectedProposal && operationId
    ? [{
        operationId,
        resultRef: selectedProposal.result.binding.resultRef,
        toolCallId: selectedProposal.result.binding.toolCallId,
        resultDigest: selectedProposal.result.binding.resultDigest,
        candidateOrdinal: selectedProposal.candidateOrdinal,
      }]
    : [];
  const analysisDecision: AnalysisDecision = {
    disposition: command.disposition,
    idempotencyDigest: modelCommandDigest,
    rationale: command.rationale,
    uncertainties: command.uncertainties,
    scope: scopeResult.data,
    recordedAt: now.toISOString(),
    evidenceBindings,
    operationBindings,
  };
  const draft = draftSchema.parse({
    contractVersion: '0.3.0',
    id: draftId,
    draftDigest: canonicalSha256({
      contractVersion: '0.3.0',
      inputSnapshot: {
        id: snapshotId,
        productIds: [product.id],
        batchIds: [batch.id],
        evidenceIds: allEvidenceIds,
        policyId: policy.id,
        policyRevision: policy.revision,
      },
      operationIds,
      analysisDecision,
    }),
    status: 'DRAFTED',
    inputSnapshot: {
      id: snapshotId,
      productIds: [product.id],
      batchIds: [batch.id],
      evidenceIds: allEvidenceIds,
      policyId: policy.id,
      policyRevision: policy.revision,
    },
    operationIds,
    analysisDecision,
  });

  const operations = selectedProposal && operationId
    ? [{
        contractVersion: '0.3.0' as const,
        id: operationId,
        draftId,
        productId: product.id,
        batchId: batch.id,
        quantity: selectedProposal.calculation.inputSnapshot.openingQty,
        status: 'PROPOSED' as const,
        evidenceIds: unique([...product.evidenceIds, ...batch.evidenceIds, ...policy.evidenceIds]),
        kind: 'MARKDOWN_PROPOSAL' as const,
        proposedPrice: selectedProposal.candidate.proposedPrice!,
      }]
    : [];
  const trace = {
    taskId: dependencies.taskId,
    sessionId: dependencies.sessionId,
    toolCallIds: unique([...selected.map((item) => item.binding.toolCallId), dependencies.submitCallId]),
  };

  const assertCurrentInputsInsideTransaction = () => {
    const currentProduct = dependencies.repositories.products.findById(product.id);
    const currentBatch = dependencies.repositories.batches.findById(batch.id);
    const currentPolicy = dependencies.repositories.policies.findByIdAndRevision(policy.id, policy.revision);
    if (!currentProduct || !currentBatch || !currentPolicy
      || digestAnalysisData(currentProduct) !== digestAnalysisData(product)
      || digestAnalysisData(currentBatch) !== digestAnalysisData(batch)
      || digestAnalysisData(currentPolicy) !== digestAnalysisData(policy))
      throw new SubmitAnalysisDraftError('FACT_SNAPSHOT_MISMATCH', 'Authorized Product/Batch/Policy changed before Draft persistence');

    for (const item of batchReads) {
      const facts = assertCurrentBatchFacts(item, dependencies, scopeResult.data, asOf);
      if (digestAnalysisData(facts) !== digestAnalysisData(currentFacts[0]))
        throw new SubmitAnalysisDraftError('FACT_SNAPSHOT_MISMATCH', 'Native Batch facts changed before Draft persistence');
    }

    const currentEvidence = allEvidenceIds.map((id) => {
      const item = dependencies.repositories.evidence.findById(id);
      if (!item || item.snapshotId !== snapshotId)
        throw new SubmitAnalysisDraftError('SOURCE_MISMATCH', 'Authorized Evidence changed before Draft persistence');
      return item;
    });
    const evidenceResults = selected.filter((item) =>
      item.binding.toolName === 'retailops_get_batch'
      || item.binding.toolName === 'retailops_measure_markdown');
    const boundEvidenceIds = unique(evidenceResults.flatMap((item) => item.binding.evidenceIds));
    const expectedSourceKinds = unique(currentEvidence.map((item) => item.sourceKind)).sort();
    const expectedObservedAt = unique(currentEvidence.map((item) => item.observedAt)).sort();
    const actualSourceKinds = unique(evidenceResults.flatMap((item) => item.binding.sourceKinds)).sort();
    const actualObservedAt = unique(evidenceResults.flatMap((item) => item.binding.observedAt)).sort();
    if (allEvidenceIds.some((id) => !boundEvidenceIds.includes(id))
      || JSON.stringify(actualSourceKinds) !== JSON.stringify(expectedSourceKinds)
      || JSON.stringify(actualObservedAt) !== JSON.stringify(expectedObservedAt))
      throw new SubmitAnalysisDraftError('FACT_BINDING_MISMATCH', 'Current Evidence no longer matches the native Tool Results');

    if (selectedProposal) {
      const snapshot = selectedProposal.calculation.inputSnapshot as Record<string, any> | null | undefined;
      if (!snapshot
        || digestAnalysisData(snapshot.batch) !== digestAnalysisData(currentBatch)
        || digestAnalysisData(snapshot.policy) !== digestAnalysisData(currentPolicy)
        || digestAnalysisData(snapshot.asOf) !== digestAnalysisData(asOf))
        throw new SubmitAnalysisDraftError('UNTRUSTED_CALCULATION', 'Markdown calculation changed before Draft persistence');
    }
  };

  const result = dependencies.transaction(() => {
    dependencies.authorize();
    const existingEvent = dependencies.revisions.findEventById(eventId);
    if (existingEvent !== undefined) {
      if (existingEvent.kind !== 'DRAFT_REVISION_CREATED'
        || existingEvent.draftId !== draftId
        || existingEvent.content.analysisDecision?.idempotencyDigest !== modelCommandDigest)
        throw new SubmitAnalysisDraftError('IDEMPOTENCY_CONFLICT', 'Idempotency key was already used with different input');
      return { revision: existingEvent, idempotentReplay: true };
    }
    assertCurrentInputsInsideTransaction();
    dependencies.repositories.drafts.save(draft);
    for (const operation of operations) dependencies.repositories.operations.save(operation);
    const revision = dependencies.revisionService.freeze({ draftId, eventId, trace });
    if (revision.initialStatus !== 'DRAFTED' || revision.draftId !== draftId)
      throw new SubmitAnalysisDraftError('PERSISTENCE_FAILURE', 'Revision repository did not persist an initial DRAFTED revision');
    return { revision, idempotentReplay: false };
  });
  if (!result?.revision) throw new SubmitAnalysisDraftError('PERSISTENCE_FAILURE', 'Draft persistence returned no result');
  return {
    status: 'DRAFTED',
    draftId,
    revision: result.revision.revision,
    canonicalDigest: result.revision.canonicalDigest,
    disposition: command.disposition,
    idempotentReplay: result.idempotentReplay,
  };
}
