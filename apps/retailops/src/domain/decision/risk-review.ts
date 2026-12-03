import { z } from 'zod';
import { analysisToolNameSchema } from './analysis-decision.js';
import { instantSchema, opaqueReferenceSchema } from '../shared/primitives.js';
import { draftStatusSchema } from './draft.js';

export const RETAILOPS_RISK_RULE_VERSION = 'retailops.risk-review/0.1.0' as const;

const digestSchema = z.string().regex(/^sha256:[0-9a-f]{64}$/u);
const uniqueStrings = (values: readonly string[]) => new Set(values).size === values.length;

export const riskReviewDecisionSchema = z.enum([
  'PASS',
  'REJECTED',
  'FAILED',
  'TIMEOUT',
  'NOT_APPLICABLE',
]);

export const riskReviewSourceBindingSchema = z.object({
  sessionId: opaqueReferenceSchema,
  submissionId: z.number().int().positive().safe(),
  taskId: opaqueReferenceSchema,
  generationTaskId: z.number().int().positive().safe(),
  toolTaskId: z.number().int().positive().safe(),
  toolCallId: opaqueReferenceSchema,
  toolName: analysisToolNameSchema,
  resultRef: opaqueReferenceSchema,
  resultDigest: digestSchema,
  argumentsDigest: digestSchema,
}).strict();
export type RiskReviewSourceBinding = z.infer<typeof riskReviewSourceBindingSchema>;

export const riskReviewReviewerIdentitySchema = z.object({
  profileId: opaqueReferenceSchema,
  sessionId: opaqueReferenceSchema,
  handoffId: opaqueReferenceSchema,
  submissionId: z.number().int().positive().safe(),
  taskId: opaqueReferenceSchema.nullable(),
  productInputId: opaqueReferenceSchema,
}).strict();

export const riskReviewOpinionSchema = z.object({
  authority: z.literal('NON_AUTHORITATIVE'),
  status: z.enum(['PROVIDED', 'NOT_REQUESTED', 'UNAVAILABLE']),
  recommendation: z.enum(['PASS', 'REJECTED', 'NOT_APPLICABLE']).optional(),
  summary: z.string().max(2000),
  concerns: z.array(z.string().trim().min(1).max(500)).max(32),
}).strict();

export const riskReviewReceiptSchema = z.object({
  kind: z.literal('DRAFT_RISK_REVIEW_RECORDED'),
  draftId: opaqueReferenceSchema,
  revision: z.number().int().positive().safe(),
  canonicalDigest: digestSchema,
  eventId: opaqueReferenceSchema,
  reviewer: riskReviewReviewerIdentitySchema,
  ruleVersion: z.literal(RETAILOPS_RISK_RULE_VERSION),
  recordedAt: instantSchema,
  hardRules: z.object({
    result: z.enum(['PASS', 'REJECTED', 'NOT_APPLICABLE', 'UNAVAILABLE']),
    findingCodes: z.array(z.string().regex(/^[A-Z][A-Z0-9_]{1,63}$/u)).max(64),
  }).strict(),
  modelOpinion: riskReviewOpinionSchema,
  decision: riskReviewDecisionSchema,
  sourceBindings: z.array(riskReviewSourceBindingSchema).min(1).max(32),
  trace: z.object({
    toolCallIds: z.array(opaqueReferenceSchema).max(64),
  }).strict(),
}).strict().superRefine((event, context) => {
  const add = (path: (string | number)[], message: string) =>
    context.addIssue({ code: 'custom', path, message });
  const unavailable = event.decision === 'FAILED' || event.decision === 'TIMEOUT';
  if ((!unavailable && (event.reviewer.taskId === null || event.trace.toolCallIds.length === 0))
    || !uniqueStrings(event.trace.toolCallIds)) {
    add(['trace', 'toolCallIds'], 'Completed review tool call references must be present and unique');
  }
  if (unavailable && (event.hardRules.result !== 'UNAVAILABLE'
    || event.modelOpinion.status !== 'UNAVAILABLE'
    || event.modelOpinion.recommendation !== undefined)) {
    add(['decision'], 'FAILED/TIMEOUT must record unavailable host rules and model opinion');
  }
  if (!unavailable && (event.reviewer.taskId === null || event.hardRules.result === 'UNAVAILABLE')) {
    add(['reviewer', 'taskId'], 'A completed review requires a native Task and available host rule result');
  }
  const sourceKeys = event.sourceBindings.map((binding) =>
    [binding.sessionId, binding.submissionId, binding.toolCallId].join(':'));
  if (!uniqueStrings(sourceKeys)) add(['sourceBindings'], 'Native source bindings must be unique');

  if (event.decision === 'NOT_APPLICABLE') {
    if (event.hardRules.result !== 'NOT_APPLICABLE'
      || event.modelOpinion.status !== 'NOT_REQUESTED'
      || event.modelOpinion.recommendation !== 'NOT_APPLICABLE') {
      add(['decision'], 'NO_ACTION reviews are NOT_APPLICABLE and do not claim a model review');
    }
    return;
  }

  if (!unavailable && event.hardRules.result === 'NOT_APPLICABLE') {
    add(['hardRules', 'result'], 'ACTION_PROPOSED reviews require deterministic hard-rule results');
  }
  if (event.decision === 'PASS'
    && (event.hardRules.result !== 'PASS'
      || event.modelOpinion.status !== 'PROVIDED'
      || event.modelOpinion.recommendation !== 'PASS')) {
    add(['decision'], 'PASS requires passing host rules and a completed, non-authoritative model opinion');
  }
  if (event.decision === 'REJECTED'
    && event.hardRules.result !== 'REJECTED'
    && event.modelOpinion.recommendation !== 'REJECTED') {
    add(['decision'], 'REJECTED requires a host rule finding or a model concern');
  }
  if (['FAILED', 'TIMEOUT'].includes(event.decision)
    && event.modelOpinion.status !== 'UNAVAILABLE') {
    add(['modelOpinion', 'status'], 'FAILED/TIMEOUT reviews must record the opinion as unavailable');
  }
  if (event.decision === 'PASS'
    && !event.sourceBindings.some((binding) => binding.toolName === 'retailops_measure_markdown')) {
    add(['sourceBindings'], 'PASS requires the native markdown calculation result');
  }
});

export type RiskReviewReceipt = z.infer<typeof riskReviewReceiptSchema>;

export function riskReviewTargetStatus(
  decision: RiskReviewReceipt['decision'],
): z.infer<typeof draftStatusSchema> | undefined {
  switch (decision) {
    case 'PASS': return 'AWAITING_MANAGER';
    case 'REJECTED': return 'RISK_REJECTED';
    case 'FAILED': return 'RISK_FAILED';
    case 'TIMEOUT': return 'RISK_TIMEOUT';
    case 'NOT_APPLICABLE': return undefined;
  }
}
