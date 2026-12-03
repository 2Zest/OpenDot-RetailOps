import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { DraftRevisionRepository, DraftRevisionSources } from '../ports/draft-revision-repository.js';
import { draftSchema } from '../../domain/decision/draft.js';
import {
  canonicalSha256,
  canonicalizeDraftRevisionValue,
  draftRiskReviewEventSchema,
  type DraftRiskReviewEvent,
} from '../../domain/decision/draft-revision.js';
import { analysisToolResultBindingSchema, type AnalysisToolResultBinding } from '../../domain/decision/analysis-decision.js';
import { asOfSchema, assessSellability, type AsOf } from '../../domain/expiry/expiry.js';
import { batchSchema } from '../../domain/inventory/batch.js';
import { operationSchema } from '../../domain/inventory/operation.js';
import { productSchema } from '../../domain/product/product.js';
import { policySchema } from '../../domain/policy/policy.js';
import {
  calculateMarkdownCandidates,
  markdownCalculationInputSchema,
  markdownCalculationResultSchema,
} from '../../domain/decision/markdown-calculation.js';
import { evidenceSchema } from '../../domain/evidence/evidence.js';
import { opaqueReferenceSchema } from '../../domain/shared/primitives.js';
import {
  RETAILOPS_RISK_RULE_VERSION,
  riskReviewSourceBindingSchema,
  type RiskReviewSourceBinding,
} from '../../domain/decision/risk-review.js';
import { digestAnalysisData } from './submit-analysis-draft.js';

export interface TrustedRiskReviewToolResult {
  readonly binding: AnalysisToolResultBinding;
  readonly arguments: unknown;
  readonly argumentsDigest: string;
  /** Projection from a native completed Pi ToolResult, with host binding fields removed. */
  readonly result: Record<string, unknown>;
}

const commandSchema = z.object({
  draftId: opaqueReferenceSchema,
  revision: z.number().int().positive().safe(),
  canonicalDigest: z.string().regex(/^sha256:[0-9a-f]{64}$/u),
  reviewer: z.object({
    profileId: opaqueReferenceSchema,
    sessionId: opaqueReferenceSchema,
    handoffId: opaqueReferenceSchema,
    submissionId: z.number().int().positive().safe(),
    taskId: opaqueReferenceSchema,
    productInputId: opaqueReferenceSchema,
  }).strict(),
  recommendation: z.enum(['PASS', 'REJECTED']),
  summary: z.string().trim().min(1).max(2000),
  concerns: z.array(z.string().trim().min(1).max(500)).max(32),
  reviewerToolCallIds: z.array(opaqueReferenceSchema).min(1).max(64),
}).strict();

export type ReviewFrozenDraftCommand = z.infer<typeof commandSchema>;


const unavailableCommandSchema = z.object({
  draftId: opaqueReferenceSchema,
  revision: z.number().int().positive().safe(),
  canonicalDigest: z.string().regex(/^sha256:[0-9a-f]{64}$/u),
  reviewer: z.object({
    profileId: opaqueReferenceSchema,
    sessionId: opaqueReferenceSchema,
    handoffId: opaqueReferenceSchema,
    submissionId: z.number().int().positive().safe(),
    taskId: opaqueReferenceSchema.nullable(),
    productInputId: opaqueReferenceSchema,
  }).strict(),
  decision: z.enum(['FAILED', 'TIMEOUT']),
  reason: z.enum(['COMPLETED_WITHOUT_RECEIPT', 'EXECUTION_FAILED', 'TIMEOUT']).optional(),
}).strict();

export class RiskReviewError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = 'RiskReviewError';
  }
}

export interface ReviewFrozenDraftDependencies {
  readonly sources: DraftRevisionSources;
  readonly revisions: DraftRevisionRepository;
  /** Only committed native results for the exact source Submission are supplied by the host. */
  readonly trustedResults: ReadonlyMap<string, TrustedRiskReviewToolResult>;
  /** Trusted host business time; never caller/model supplied. */
  readonly asOf: () => AsOf;
  readonly now?: () => Date;
  readonly authorize: () => void;
  readonly transaction: <T>(action: () => T extends PromiseLike<unknown> ? never : T) => T;
}

const readCommandSchema = z.object({
  draftId: opaqueReferenceSchema,
  revision: z.number().int().positive().safe(),
  canonicalDigest: z.string().regex(/^sha256:[0-9a-f]{64}$/u),
}).strict();

export type ReadFrozenDraftReviewCommand = z.infer<typeof readCommandSchema>;

function sameReviewer(left: DraftRiskReviewEvent['reviewer'], right: ReviewFrozenDraftCommand['reviewer']): boolean {
  return left.profileId === right.profileId
    && left.sessionId === right.sessionId
    && left.handoffId === right.handoffId
    && left.submissionId === right.submissionId
    && left.taskId === right.taskId
    && left.productInputId === right.productInputId;
}

function sameReviewReplay(receipt: DraftRiskReviewEvent, command: ReviewFrozenDraftCommand): boolean {
  if (!sameReviewer(receipt.reviewer, command.reviewer)
    || receipt.trace.toolCallIds.length !== command.reviewerToolCallIds.length
    || receipt.trace.toolCallIds.some((id, index) => id !== command.reviewerToolCallIds[index]))
    return false;

  // NO_ACTION has no model opinion by contract; exact native Reviewer/tool-call
  // identity is the idempotency key for its NOT_APPLICABLE event.
  if (receipt.decision === 'NOT_APPLICABLE')
    return receipt.modelOpinion.status === 'NOT_REQUESTED'
      && receipt.hardRules.result === 'NOT_APPLICABLE';

  return receipt.modelOpinion.status === 'PROVIDED'
    && receipt.modelOpinion.recommendation === command.recommendation
    && receipt.modelOpinion.summary === command.summary
    && receipt.modelOpinion.concerns.length === command.concerns.length
    && receipt.modelOpinion.concerns.every((concern, index) => concern === command.concerns[index]);
}

function equal(left: unknown, right: unknown): boolean {
  return canonicalizeDraftRevisionValue(left) === canonicalizeDraftRevisionValue(right);
}

function publicProduct(product: z.infer<typeof productSchema>) {
  return { id: product.id, contractVersion: product.contractVersion, baseUnitCode: product.baseUnitCode, evidenceIds: product.evidenceIds };
}

function publicBatch(batch: z.infer<typeof batchSchema>) {
  return {
    id: batch.id,
    productId: batch.productId,
    contractVersion: batch.contractVersion,
    expiry: batch.expiry,
    qualityStatus: batch.qualityStatus,
    stockBalance: batch.stockBalance,
    evidenceIds: batch.evidenceIds,
  };
}

function expectedToolSuccess(name: AnalysisToolResultBinding['toolName']): string {
  switch (name) {
    case 'retailops_get_product': return 'FOUND';
    case 'retailops_get_batch': return 'FOUND';
    case 'retailops_estimate_demand': return 'COMPLETED';
    case 'retailops_measure_markdown': return 'PROPOSAL';
  }
}

function currentBusinessDate(asOf: AsOf): string {
  return asOf.basis === 'DATE_ONLY' ? asOf.value : new Date(asOf.value).toISOString().slice(0, 10);
}

function sellabilityAsOf(expiry: z.infer<typeof batchSchema>['expiry'] | undefined, asOf: AsOf): AsOf {
  if (!expiry || expiry.basis !== 'DATE_ONLY' || asOf.basis === 'DATE_ONLY') return asOf;
  try {
    const parts = new Intl.DateTimeFormat('en-US-u-ca-gregory-nu-latn', {
      timeZone: expiry.timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(new Date(asOf.value));
    const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((item) => item.type === type)?.value;
    const date = [part('year')?.padStart(4, '0'), part('month'), part('day')].join('-');
    const parsed = asOfSchema.safeParse({ basis: 'DATE_ONLY', value: date, timeZone: expiry.timeZone });
    return parsed.success ? parsed.data : asOf;
  } catch {
    // Preserve an unresolved comparison if the trusted host clock cannot be
    // represented in the batch's validated business timezone.
    return asOf;
  }
}

function evidenceAgeDays(observedAt: string, businessDate: string): number | undefined {
  const observedDate = new Date(observedAt).toISOString().slice(0, 10);
  const age = Math.floor((Date.parse(businessDate + 'T00:00:00.000Z') - Date.parse(observedDate + 'T00:00:00.000Z')) / 86_400_000);
  return age < 0 ? undefined : age;
}

function reconstructCalculationInput(result: z.infer<typeof markdownCalculationResultSchema>) {
  const snapshot = result.inputSnapshot;
  if (!snapshot) throw new RiskReviewError('CALCULATION_INPUT_MISSING', 'Markdown result lacks retained calculation inputs');
  const parsed = markdownCalculationInputSchema.safeParse({
    contractVersion: result.contractVersion,
    formulaVersion: result.formulaVersion,
    batch: snapshot.batch,
    asOf: snapshot.asOf,
    scenario: snapshot.scenario,
    policy: snapshot.policy,
    inputSnapshot: snapshot.inputSnapshot,
    basePrice: snapshot.basePrice,
    unitCost: snapshot.unitCost,
    discountPolicy: snapshot.discountPolicy,
    marginConstraint: snapshot.marginConstraint,
    discountList: {
      version: snapshot.discountListVersion,
      policyId: snapshot.discountListPolicyId,
      policyRevision: snapshot.discountListPolicyRevision,
      source: snapshot.discountListSource,
      candidates: snapshot.candidateInputs,
    },
  });
  if (!parsed.success) throw new RiskReviewError('CALCULATION_INPUT_INVALID', 'Retained calculation inputs failed strict validation');
  return parsed.data;
}

function sourceBinding(binding: AnalysisToolResultBinding): RiskReviewSourceBinding {
  return riskReviewSourceBindingSchema.parse({
    sessionId: binding.sessionId,
    submissionId: binding.submissionId,
    taskId: binding.taskId,
    generationTaskId: binding.generationTaskId,
    toolTaskId: binding.toolTaskId,
    toolCallId: binding.toolCallId,
    toolName: binding.toolName,
    resultRef: binding.resultRef,
    resultDigest: binding.resultDigest,
    argumentsDigest: binding.argumentsDigest,
  });
}

function resultForBinding(
  binding: AnalysisToolResultBinding,
  dependencies: ReviewFrozenDraftDependencies,
): TrustedRiskReviewToolResult {
  const result = dependencies.trustedResults.get(binding.resultRef);
  if (!result || !equal(result.binding, binding)
    || result.binding.toolCallId !== binding.toolCallId
    || result.binding.sessionId !== binding.sessionId
    || result.binding.submissionId !== binding.submissionId
    || result.binding.taskId !== binding.taskId
    || result.binding.generationTaskId !== binding.generationTaskId
    || result.binding.toolTaskId !== binding.toolTaskId
    || result.argumentsDigest !== binding.argumentsDigest
    || digestAnalysisData(result.arguments) !== binding.argumentsDigest
    || digestAnalysisData(result.result) !== binding.resultDigest
    || result.result.status !== expectedToolSuccess(binding.toolName))
    throw new RiskReviewError('NATIVE_RESULT_BINDING_INVALID', 'A cited result is missing, failed, or not bound to this native source');
  return result;
}

function reviewFacts(
  revision: NonNullable<ReturnType<DraftRevisionRepository['findRevisionByDraftIdAndNumber']>>,
  draft: z.infer<typeof draftSchema>,
  dependencies: ReviewFrozenDraftDependencies,
): { findings: string[]; sourceBindings: RiskReviewSourceBinding[] } {
  const findings = new Set<string>();
  const decision = revision.content.analysisDecision;
  if (!decision || decision.disposition !== draft.analysisDecision?.disposition) {
    return { findings: ['ANALYSIS_DECISION_MISSING'], sourceBindings: [] };
  }
  const currentRevision = dependencies.revisions.findLatestRevision(revision.draftId);
  if (!currentRevision || currentRevision.revision !== revision.revision || currentRevision.canonicalDigest !== revision.canonicalDigest) {
    throw new RiskReviewError('REVISION_CHANGED', 'The frozen DraftRevision is no longer the latest revision');
  }
  const asOf = dependencies.asOf();
  const businessDate = currentBusinessDate(asOf);
  const bindings = decision.evidenceBindings.map((binding) => resultForBinding(binding, dependencies));
  const byTool = new Map<AnalysisToolResultBinding['toolName'], TrustedRiskReviewToolResult[]>();
  for (const result of bindings) byTool.set(result.binding.toolName, [...(byTool.get(result.binding.toolName) ?? []), result]);
  if (!byTool.has('retailops_get_product')) findings.add('PRODUCT_READ_MISSING');
  if (!byTool.has('retailops_get_batch')) findings.add('BATCH_READ_MISSING');
  if (decision.disposition === 'ACTION_PROPOSED' && !byTool.has('retailops_measure_markdown')) findings.add('MARKDOWN_RESULT_MISSING');

  const productRows = revision.content.products.map((snapshot) => {
    const current = dependencies.sources.products.findById(snapshot.id);
    const parsed = productSchema.safeParse(current);
    if (!parsed.success || !equal(parsed.data, snapshot)) findings.add('PRODUCT_SNAPSHOT_CHANGED');
    return snapshot;
  });
  const batchRows = revision.content.batches.map((snapshot) => {
    const current = dependencies.sources.batches.findById(snapshot.id);
    const parsed = batchSchema.safeParse(current);
    if (!parsed.success || !equal(parsed.data, snapshot)) findings.add('BATCH_SNAPSHOT_CHANGED');
    return snapshot;
  });
  const policyValue = dependencies.sources.policies.findByIdAndRevision(revision.content.policy.id, revision.content.policy.revision);
  const policy = policySchema.safeParse(policyValue);
  if (!policy.success || !equal(policy.data, revision.content.policy)) findings.add('POLICY_REVISION_UNAVAILABLE');

  for (const evidenceDigest of revision.content.evidenceDigests) {
    const value = dependencies.sources.evidence.findById(evidenceDigest.evidenceId);
    const evidence = evidenceSchema.safeParse(value);
    if (!evidence.success || evidence.data.id !== evidenceDigest.evidenceId
      || canonicalSha256(evidence.data) !== evidenceDigest.canonicalDigest
      || evidence.data.snapshotId !== revision.content.inputSnapshot.id) {
      findings.add('EVIDENCE_MISSING_OR_CHANGED');
      continue;
    }
    const age = evidenceAgeDays(evidence.data.observedAt, businessDate);
    if (age === undefined || age > 7) findings.add('EVIDENCE_STALE_OR_FUTURE');
  }

  for (const result of byTool.get('retailops_get_product') ?? []) {
    const product = productRows.find((item) => item.id === decision.scope.productId);
    if (!product || !equal(result.result.product, publicProduct(product))) findings.add('PRODUCT_TOOL_FACT_MISMATCH');
  }
  for (const result of byTool.get('retailops_get_batch') ?? []) {
    const batch = batchRows.find((item) => item.id === decision.scope.batchId);
    const product = productRows.find((item) => item.id === decision.scope.productId);
    if (!batch || !product || !equal(result.result.product, publicProduct(product))
      || !equal(result.result.batch, publicBatch(batch))) findings.add('BATCH_TOOL_FACT_MISMATCH');
    const sellability = assessSellability({
      expiry: batch?.expiry,
      asOf: sellabilityAsOf(batch?.expiry, asOf),
      qualityStatus: batch?.qualityStatus,
    });
    if (sellability.status !== 'ELIGIBLE') findings.add(sellability.status === 'BLOCKED' ? 'BATCH_NOT_SELLABLE' : 'BATCH_SELLABILITY_UNRESOLVED');
    if (batch?.qualityStatus !== 'PASS') findings.add(batch?.qualityStatus === 'FAIL' ? 'BATCH_QUALITY_FAILED' : 'BATCH_QUALITY_UNKNOWN');
  }

  if (decision.disposition === 'ACTION_PROPOSED') {
    if (!policy.success) findings.add('POLICY_UNAVAILABLE');
    const markdownResults = byTool.get('retailops_measure_markdown') ?? [];
    if (markdownResults.length !== decision.operationBindings.length) findings.add('MARKDOWN_BINDING_COUNT_MISMATCH');
    for (const operationBinding of decision.operationBindings) {
      const result = markdownResults.find((item) => item.binding.resultRef === operationBinding.resultRef);
      const snapshot = result?.result.result;
      const calculationResult = markdownCalculationResultSchema.safeParse(snapshot);
      if (!result || !calculationResult.success || calculationResult.data.status !== 'CALCULATED'
        || result.result.dataClassification !== 'SIMULATED'
        || !Array.isArray(result.result.sourceKinds) || result.result.sourceKinds.some((kind) => kind !== 'SIMULATED')) {
        findings.add('MARKDOWN_RESULT_INVALID');
        continue;
      }
      const calculationInput = reconstructCalculationInput(calculationResult.data);
      const recomputed = calculateMarkdownCandidates(calculationInput);
      if (!equal(recomputed, calculationResult.data)) findings.add('MARKDOWN_RECALCULATION_MISMATCH');
      const currentBatch = batchRows.find((item) => item.id === decision.scope.batchId);
      if (!currentBatch || !equal(calculationResult.data.inputSnapshot?.batch, currentBatch)) findings.add('MARKDOWN_BATCH_MISMATCH');
      if (!policy.success || !equal(calculationResult.data.inputSnapshot?.policy, policy.data)) findings.add('MARKDOWN_POLICY_MISMATCH');
      const candidate = calculationResult.data.candidates.find((item) => item.inputOrdinal === operationBinding.candidateOrdinal);
      const operationValue = dependencies.sources.operations.findById(operationBinding.operationId);
      const operation = operationSchema.safeParse(operationValue);
      if (!candidate || candidate.status !== 'CALCULATED' || !candidate.hardRulesPassed
        || candidate.proposedPrice === null || !operation.success
        || operation.data.id !== operationBinding.operationId || operation.data.draftId !== revision.draftId
        || operation.data.kind !== 'MARKDOWN_PROPOSAL' || operation.data.status !== 'PROPOSED'
        || operation.data.productId !== decision.scope.productId || operation.data.batchId !== decision.scope.batchId
        || !equal(candidate.proposedPrice, operation.data.proposedPrice)) findings.add('OPERATION_CANDIDATE_INVALID');
    }
  } else if (revision.content.operations.length !== 0 || draft.operationIds.length !== 0) {
    findings.add('NO_ACTION_HAS_OPERATIONS');
  }

  return { findings: [...findings].sort(), sourceBindings: bindings.map((item) => sourceBinding(item.binding)) };
}

/** Read one immutable, host-bound revision for its explicitly authorized Reviewer. */
export function readFrozenDraftForReview(
  rawCommand: unknown,
  dependencies: ReviewFrozenDraftDependencies,
): {
  readonly draftId: string;
  readonly revision: number;
  readonly canonicalDigest: string;
  readonly disposition: 'ACTION_PROPOSED' | 'NO_ACTION';
  readonly currentStatus: string;
  readonly content: NonNullable<ReturnType<DraftRevisionRepository['findRevisionByDraftIdAndNumber']>>['content'];
  readonly sourceBindings: readonly RiskReviewSourceBinding[];
  readonly preliminaryFindings: readonly string[];
} {
  const parsed = readCommandSchema.safeParse(rawCommand);
  if (!parsed.success) throw new RiskReviewError('INVALID_COMMAND', parsed.error.message);
  dependencies.authorize();
  const revision = dependencies.revisions.findRevisionByDraftIdAndNumber(parsed.data.draftId, parsed.data.revision);
  if (!revision || revision.canonicalDigest !== parsed.data.canonicalDigest)
    throw new RiskReviewError('REVISION_DIGEST_MISMATCH', 'Reviewer target does not match the frozen revision digest');
  const latest = dependencies.revisions.findLatestRevision(parsed.data.draftId);
  const draft = draftSchema.safeParse(dependencies.sources.drafts.findById(parsed.data.draftId));
  const currentStatus = dependencies.revisions.getCurrentStatus(parsed.data.draftId, parsed.data.revision);
  const disposition = revision.content.analysisDecision?.disposition;
  if (!latest || latest.revision !== revision.revision || latest.canonicalDigest !== revision.canonicalDigest
    || !draft.success || draft.data.status !== 'DRAFTED' || currentStatus !== 'DRAFTED'
    || (disposition !== 'ACTION_PROPOSED' && disposition !== 'NO_ACTION'))
    throw new RiskReviewError('DRAFT_NOT_REVIEWABLE', 'Draft is not the current initial review target');
  const facts = reviewFacts(revision, draft.data, dependencies);
  return {
    draftId: revision.draftId,
    revision: revision.revision,
    canonicalDigest: revision.canonicalDigest,
    disposition,
    currentStatus,
    content: revision.content,
    sourceBindings: facts.sourceBindings,
    preliminaryFindings: facts.findings,
  };
}

export function reviewFrozenDraft(
  rawCommand: unknown,
  dependencies: ReviewFrozenDraftDependencies,
): { readonly receipt: DraftRiskReviewEvent; readonly currentStatus: string } {
  const parsed = commandSchema.safeParse(rawCommand);
  if (!parsed.success) throw new RiskReviewError('INVALID_COMMAND', parsed.error.message);
  const command = parsed.data;
  dependencies.authorize();
  return dependencies.transaction(() => {
    dependencies.authorize();
    const revision = dependencies.revisions.findRevisionByDraftIdAndNumber(command.draftId, command.revision);
    if (!revision || revision.canonicalDigest !== command.canonicalDigest)
      throw new RiskReviewError('REVISION_DIGEST_MISMATCH', 'Reviewer target does not match the frozen revision digest');
    const latest = dependencies.revisions.findLatestRevision(command.draftId);
    if (!latest || latest.revision !== revision.revision || latest.canonicalDigest !== revision.canonicalDigest)
      throw new RiskReviewError('REVISION_CHANGED', 'The frozen DraftRevision is no longer the latest revision');

    const existing = dependencies.revisions.findRiskReviewByDraftRevision(command.draftId, command.revision);
    if (existing !== undefined) {
      if (!sameReviewReplay(existing, command))
        throw new RiskReviewError('REVIEW_ALREADY_RECORDED', 'A different Reviewer decision is already recorded for this frozen revision');
      return {
        receipt: existing,
        currentStatus: dependencies.revisions.getCurrentStatus(command.draftId, command.revision) ?? 'DRAFTED',
      };
    }

    const draftValue = dependencies.sources.drafts.findById(command.draftId);
    const draft = draftSchema.safeParse(draftValue);
    if (!draft.success || draft.data.id !== command.draftId || draft.data.status !== 'DRAFTED'
      || dependencies.revisions.getCurrentStatus(command.draftId, command.revision) !== 'DRAFTED')
      throw new RiskReviewError('DRAFT_NOT_REVIEWABLE', 'Draft is not in its initial reviewable state');
    if (revision.content.analysisDecision?.disposition === 'NO_ACTION') {
      const facts = reviewFacts(revision, draft.data, dependencies);
      const receipt = draftRiskReviewEventSchema.parse({
        kind: 'DRAFT_RISK_REVIEW_RECORDED',
        draftId: revision.draftId,
        revision: revision.revision,
        canonicalDigest: revision.canonicalDigest,
        eventId: randomUUID(),
        reviewer: command.reviewer,
        ruleVersion: RETAILOPS_RISK_RULE_VERSION,
        recordedAt: (dependencies.now?.() ?? new Date()).toISOString(),
        hardRules: { result: 'NOT_APPLICABLE', findingCodes: facts.findings },
        modelOpinion: { authority: 'NON_AUTHORITATIVE', status: 'NOT_REQUESTED', recommendation: 'NOT_APPLICABLE', summary: '', concerns: [] },
        decision: 'NOT_APPLICABLE',
        sourceBindings: facts.sourceBindings,
        trace: { toolCallIds: command.reviewerToolCallIds },
      });
      const stored = dependencies.revisions.appendRiskReview(receipt);
      return { receipt: stored, currentStatus: dependencies.revisions.getCurrentStatus(command.draftId, command.revision) ?? 'DRAFTED' };
    }
    const facts = reviewFacts(revision, draft.data, dependencies);
    const hardRuleResult = facts.findings.length === 0 ? 'PASS' : 'REJECTED';
    const decision = hardRuleResult === 'REJECTED' || command.recommendation === 'REJECTED' ? 'REJECTED' : 'PASS';
    const receipt = draftRiskReviewEventSchema.parse({
      kind: 'DRAFT_RISK_REVIEW_RECORDED',
      draftId: revision.draftId,
      revision: revision.revision,
      canonicalDigest: revision.canonicalDigest,
      eventId: randomUUID(),
      reviewer: command.reviewer,
      ruleVersion: RETAILOPS_RISK_RULE_VERSION,
      recordedAt: (dependencies.now?.() ?? new Date()).toISOString(),
      hardRules: { result: hardRuleResult, findingCodes: facts.findings },
      modelOpinion: {
        authority: 'NON_AUTHORITATIVE',
        status: 'PROVIDED',
        recommendation: command.recommendation,
        summary: command.summary,
        concerns: command.concerns,
      },
      decision,
      sourceBindings: facts.sourceBindings,
      trace: { toolCallIds: command.reviewerToolCallIds },
    });
    const stored = dependencies.revisions.appendRiskReview(receipt);
    return { receipt: stored, currentStatus: dependencies.revisions.getCurrentStatus(command.draftId, command.revision) ?? 'DRAFTED' };
  });
}

/** Persist a host-observed terminal Handoff failure without inventing a model opinion. */
export function recordUnavailableRiskReview(
  rawCommand: unknown,
  dependencies: ReviewFrozenDraftDependencies,
): { readonly receipt: DraftRiskReviewEvent; readonly currentStatus: string } {
  const parsed = unavailableCommandSchema.safeParse(rawCommand);
  if (!parsed.success) throw new RiskReviewError('INVALID_COMMAND', parsed.error.message);
  const command = parsed.data;
  if ((command.reason === 'TIMEOUT' && command.decision !== 'TIMEOUT')
    || (command.reason === 'COMPLETED_WITHOUT_RECEIPT' && command.decision !== 'FAILED')
    || (command.reason === 'EXECUTION_FAILED' && command.decision !== 'FAILED'))
    throw new RiskReviewError('INVALID_COMMAND', 'Unavailable review reason does not match its terminal decision');
  dependencies.authorize();
  return dependencies.transaction(() => {
    dependencies.authorize();
    const revision = dependencies.revisions.findRevisionByDraftIdAndNumber(command.draftId, command.revision);
    if (!revision || revision.canonicalDigest !== command.canonicalDigest)
      throw new RiskReviewError('REVISION_DIGEST_MISMATCH', 'Failure receipt does not bind the frozen revision digest');
    const existing = dependencies.revisions.findRiskReviewByDraftRevision(command.draftId, command.revision);
    if (existing === undefined) {
      const latest = dependencies.revisions.findLatestRevision(command.draftId);
      const draft = draftSchema.safeParse(dependencies.sources.drafts.findById(command.draftId));
      if (!latest || latest.revision !== revision.revision || latest.canonicalDigest !== revision.canonicalDigest
        || !draft.success || draft.data.status !== 'DRAFTED'
        || dependencies.revisions.getCurrentStatus(command.draftId, command.revision) !== 'DRAFTED'
        || revision.content.analysisDecision?.disposition !== 'ACTION_PROPOSED') {
        throw new RiskReviewError('DRAFT_NOT_REVIEWABLE', 'Failed Review target is not the current ACTION_PROPOSED revision');
      }
    }
    const sourceBindings = revision.content.analysisDecision?.evidenceBindings.map(sourceBinding) ?? [];
    if (sourceBindings.length === 0)
      throw new RiskReviewError('SOURCE_BINDING_MISSING', 'Failed Review has no frozen Analysis source binding');
    const findingCode = command.reason === 'COMPLETED_WITHOUT_RECEIPT'
    ? 'REVIEW_RESPONSE_WITHOUT_RECEIPT'
    : command.decision === 'TIMEOUT' ? 'REVIEW_TIMEOUT' : 'REVIEW_EXECUTION_FAILED';
    const receipt = draftRiskReviewEventSchema.parse({
      kind: 'DRAFT_RISK_REVIEW_RECORDED',
      draftId: revision.draftId,
      revision: revision.revision,
      canonicalDigest: revision.canonicalDigest,
      eventId: randomUUID(),
      reviewer: command.reviewer,
      ruleVersion: RETAILOPS_RISK_RULE_VERSION,
      recordedAt: (dependencies.now?.() ?? new Date()).toISOString(),
      hardRules: { result: 'UNAVAILABLE', findingCodes: [findingCode] },
      modelOpinion: {
        authority: 'NON_AUTHORITATIVE',
        status: 'UNAVAILABLE',
        summary: 'Reviewer execution did not produce a completed structured opinion.',
        concerns: [],
      },
      decision: command.decision,
      sourceBindings,
      trace: { toolCallIds: [] },
    });
    const stored = dependencies.revisions.appendRiskReview(receipt);
    return {
      receipt: stored,
      currentStatus: dependencies.revisions.getCurrentStatus(command.draftId, command.revision) ?? 'DRAFTED',
    };
  });
}
