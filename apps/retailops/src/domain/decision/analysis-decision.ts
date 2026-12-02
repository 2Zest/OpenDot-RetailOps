import { z } from 'zod';
import { instantSchema, opaqueReferenceSchema } from '../shared/primitives.js';

export const analysisToolNameSchema = z.enum([
  'retailops_get_product',
  'retailops_get_batch',
  'retailops_estimate_demand',
  'retailops_measure_markdown',
]);

const digestSchema = z.string().regex(/^sha256:[0-9a-f]{64}$/u);
const uniqueReferences = z.array(opaqueReferenceSchema).refine(
  (values) => new Set(values).size === values.length,
  'References must be unique',
);

export const analysisScopeBindingSchema = z.object({
  storeId: z.number().int().nonnegative().safe(),
  skuId: z.number().int().nonnegative().safe(),
  productId: opaqueReferenceSchema,
  batchId: opaqueReferenceSchema,
  policyId: opaqueReferenceSchema,
  policyRevision: opaqueReferenceSchema,
}).strict();

/** Host-authored provenance for one successful native RetailOps tool result. */
export const analysisToolResultBindingSchema = z.object({
  sessionId: opaqueReferenceSchema,
  taskId: opaqueReferenceSchema,
  submissionId: z.number().int().positive().safe(),
  generationTaskId: z.number().int().positive().safe(),
  toolTaskId: z.number().int().positive().safe(),
  resultRef: opaqueReferenceSchema,
  toolCallId: opaqueReferenceSchema,
  toolName: analysisToolNameSchema,
  resultDigest: digestSchema,
  argumentsDigest: digestSchema,
  evidenceIds: uniqueReferences,
  sourceKinds: z.array(z.enum(['PUBLIC_HISTORICAL', 'DERIVED', 'SIMULATED', 'LIVE_DEVICE'])).max(4),
  observedAt: z.array(z.string().min(1).max(80)).max(128),
  freshness: z.enum(['CURRENT', 'HISTORICAL', 'STALE', 'UNKNOWN']),
}).strict();

export const analysisOperationBindingSchema = z.object({
  operationId: opaqueReferenceSchema,
  resultRef: opaqueReferenceSchema,
  toolCallId: opaqueReferenceSchema,
  resultDigest: digestSchema,
  candidateOrdinal: z.number().int().nonnegative().safe(),
}).strict();

export const analysisDecisionSchema = z.object({
  disposition: z.enum(['NO_ACTION', 'ACTION_PROPOSED']),
  idempotencyDigest: digestSchema,
  rationale: z.string().trim().min(1).max(2000),
  uncertainties: z.array(z.string().trim().min(1).max(500)).max(32),
  scope: analysisScopeBindingSchema,
  recordedAt: instantSchema,
  evidenceBindings: z.array(analysisToolResultBindingSchema).min(1).max(32),
  operationBindings: z.array(analysisOperationBindingSchema).max(16),
}).strict().superRefine((decision, context) => {
  const refs = new Map(decision.evidenceBindings.map((binding) => [binding.resultRef, binding]));
  if (refs.size !== decision.evidenceBindings.length) {
    context.addIssue({ code: 'custom', path: ['evidenceBindings'], message: 'Tool result references must be unique' });
  }
  if (!decision.evidenceBindings.some((binding) => binding.evidenceIds.length > 0)) {
    context.addIssue({ code: 'custom', path: ['evidenceBindings'], message: 'At least one persisted Evidence reference is required' });
  }
  const first = decision.evidenceBindings[0];
  if (first && decision.evidenceBindings.some((binding) => binding.sessionId !== first.sessionId || binding.taskId !== first.taskId)) {
    context.addIssue({ code: 'custom', path: ['evidenceBindings'], message: 'All Evidence bindings must belong to one native Session and Task' });
  }
  if (decision.evidenceBindings.some((binding) => binding.freshness === 'STALE' || binding.freshness === 'UNKNOWN')) {
    context.addIssue({ code: 'custom', path: ['evidenceBindings'], message: 'Stale or unknown evidence cannot support a valid decision' });
  }
  const operationIds = decision.operationBindings.map((binding) => binding.operationId);
  if (new Set(operationIds).size !== operationIds.length) {
    context.addIssue({ code: 'custom', path: ['operationBindings'], message: 'Operation bindings must be unique' });
  }
  for (const [index, binding] of decision.operationBindings.entries()) {
    const result = refs.get(binding.resultRef);
    if (!result || result.toolCallId !== binding.toolCallId || result.resultDigest !== binding.resultDigest
      || result.toolName !== 'retailops_measure_markdown') {
      context.addIssue({ code: 'custom', path: ['operationBindings', index], message: 'Operation must bind a cited trusted markdown result' });
    }
  }
  if (decision.disposition === 'NO_ACTION' && decision.operationBindings.length !== 0) {
    context.addIssue({ code: 'custom', path: ['operationBindings'], message: 'NO_ACTION cannot bind executable Operations' });
  }
  if (decision.disposition === 'ACTION_PROPOSED' && decision.operationBindings.length === 0) {
    context.addIssue({ code: 'custom', path: ['operationBindings'], message: 'An action proposal must bind a calculated Operation' });
  }
});

export type AnalysisScopeBinding = z.infer<typeof analysisScopeBindingSchema>;
export type AnalysisToolResultBinding = z.infer<typeof analysisToolResultBindingSchema>;
export type AnalysisOperationBinding = z.infer<typeof analysisOperationBindingSchema>;
export type AnalysisDecision = z.infer<typeof analysisDecisionSchema>;
