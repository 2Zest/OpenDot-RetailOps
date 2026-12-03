import { createHash } from 'node:crypto';
import { z } from 'zod';
import { batchSchema } from '../inventory/batch.js';
import { operationSchema } from '../inventory/operation.js';
import { productSchema } from '../product/product.js';
import { contractVersionSchema, opaqueReferenceSchema, quantitySchema } from '../shared/primitives.js';
import { draftStatusSchema } from './draft.js';
import { analysisDecisionSchema } from './analysis-decision.js';
import { riskReviewReceiptSchema } from './risk-review.js';

export const DRAFT_REVISION_CANONICALIZATION_VERSION = 'retail-draft-canonical-json-v1' as const;

function compareCodePoints(left: string, right: string): number {
  const a = Array.from(left, (character) => character.codePointAt(0) ?? 0);
  const b = Array.from(right, (character) => character.codePointAt(0) ?? 0);
  const length = Math.min(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return a.length - b.length;
}

/** Canonical JSON v1: recursively code-point-sort object keys and preserve all array order. */
export function canonicalizeDraftRevisionValue(value: unknown): string {
  if (value === null) return 'null';
  if (typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) throw new TypeError('Canonical draft values may contain only safe integers');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return '[' + value.map(canonicalizeDraftRevisionValue).join(',') + ']';
  if (typeof value === 'object') {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new TypeError('Canonical draft values must be plain JSON objects');
    }
    const record = value as Record<string, unknown>;
    return '{' + Object.keys(record).sort(compareCodePoints).map((key) => {
      const entry = record[key];
      if (entry === undefined) throw new TypeError('Canonical draft values cannot contain undefined');
      return JSON.stringify(key) + ':' + canonicalizeDraftRevisionValue(entry);
    }).join(',') + '}';
  }
  throw new TypeError('Canonical draft values must be JSON data');
}

export function canonicalSha256(value: unknown): string {
  return 'sha256:' + createHash('sha256').update(canonicalizeDraftRevisionValue(value), 'utf8').digest('hex');
}

export function calculateDraftRevisionDigest(contractVersion: string, content: unknown): string {
  return canonicalSha256({ canonicalizationVersion: DRAFT_REVISION_CANONICALIZATION_VERSION, contractVersion, content });
}

const sha256DigestSchema = z.string().regex(/^sha256:[0-9a-f]{64}$/, 'Expected a lowercase SHA-256 digest');
const nonNegativePriceSchema = operationSchema.options[0].shape.proposedPrice;
const uniqueReferences = z.array(opaqueReferenceSchema).refine(
  (references) => new Set(references).size === references.length,
  'References must be unique',
);

export const draftRevisionInputSnapshotSchema = z.object({
  id: opaqueReferenceSchema,
  productIds: uniqueReferences.min(1),
  batchIds: uniqueReferences.min(1),
  evidenceIds: uniqueReferences.min(1),
  policyId: opaqueReferenceSchema,
  policyRevision: opaqueReferenceSchema,
}).strict();

const draftRevisionOperationBase = {
  operationId: opaqueReferenceSchema,
  draftId: opaqueReferenceSchema,
  productId: opaqueReferenceSchema,
  batchId: opaqueReferenceSchema,
  quantity: quantitySchema,
  evidenceIds: z.array(opaqueReferenceSchema),
};

export const draftRevisionOperationSchema = z.discriminatedUnion('kind', [
  z.object({
    ...draftRevisionOperationBase,
    kind: z.literal('MARKDOWN_PROPOSAL'),
    proposedPrice: nonNegativePriceSchema,
  }).strict(),
  z.object({
    ...draftRevisionOperationBase,
    kind: z.literal('DISPOSAL_PROPOSAL'),
    reasonCode: opaqueReferenceSchema,
  }).strict(),
]);

export const draftRevisionEvidenceDigestSchema = z.object({
  evidenceId: opaqueReferenceSchema,
  canonicalDigest: sha256DigestSchema,
}).strict();

export const draftRevisionContentSchema = z.object({
  inputSnapshot: draftRevisionInputSnapshotSchema,
  products: z.array(productSchema).min(1),
  batches: z.array(batchSchema).min(1),
  operations: z.array(draftRevisionOperationSchema),
  analysisDecision: analysisDecisionSchema.optional(),
  evidenceDigests: z.array(draftRevisionEvidenceDigestSchema).min(1),
  policy: z.object({
    contractVersion: contractVersionSchema,
    id: opaqueReferenceSchema,
    revision: opaqueReferenceSchema,
    evidenceIds: z.array(opaqueReferenceSchema).min(1),
  }).strict(),
}).strict().superRefine((content, context) => {
  const snapshot = content.inputSnapshot;
  const analysis = content.analysisDecision;
  const sameOrderedReferences = (actual: readonly string[], expected: readonly string[]) =>
    actual.length === expected.length && actual.every((value, index) => value === expected[index]);
  const addMismatch = (path: (string | number)[], label: string) => context.addIssue({
    code: 'custom',
    path,
    message: label + ' must match the input snapshot',
  });
  if (analysis === undefined && content.operations.length === 0) {
    addMismatch(['operations'], 'Only an explicit NO_ACTION analysis may omit Operations');
  }
  if (analysis?.disposition === 'NO_ACTION' && content.operations.length !== 0) {
    addMismatch(['operations'], 'NO_ACTION must not contain Operations');
  }
  if (analysis?.disposition === 'ACTION_PROPOSED'
    && (content.operations.length === 0 || content.operations.length !== analysis.operationBindings.length
      || content.operations.some((operation) => !analysis.operationBindings.some((binding) => binding.operationId === operation.operationId)))) {
    addMismatch(['operations'], 'Action Operations must match trusted calculation bindings');
  }
  const snapshotEvidence = new Set(snapshot.evidenceIds);
  for (const [index, binding] of (analysis?.evidenceBindings ?? []).entries()) {
    if (binding.evidenceIds.some((id) => !snapshotEvidence.has(id))) {
      addMismatch(['analysisDecision', 'evidenceBindings', index, 'evidenceIds'], 'Analysis Evidence must be in the input snapshot');
    }
  }

  if (!sameOrderedReferences(content.products.map((product) => product.id), snapshot.productIds)) {
    addMismatch(['products'], 'Product references');
  }
  if (!sameOrderedReferences(content.batches.map((batch) => batch.id), snapshot.batchIds)) {
    addMismatch(['batches'], 'Batch references');
  }
  if (!sameOrderedReferences(content.evidenceDigests.map((evidence) => evidence.evidenceId), snapshot.evidenceIds)) {
    addMismatch(['evidenceDigests'], 'Evidence references');
  }
  if (content.policy.id !== snapshot.policyId || content.policy.revision !== snapshot.policyRevision) {
    addMismatch(['policy'], 'Policy identity and revision');
  }

  const productIds = new Set(content.products.map((product) => product.id));
  const batchById = new Map(content.batches.map((batch) => [batch.id, batch]));
  const evidenceIds = new Set(snapshot.evidenceIds);
  for (const product of content.products) {
    for (const evidenceId of product.evidenceIds) {
      if (!evidenceIds.has(evidenceId)) addMismatch(['products', product.id, 'evidenceIds'], 'Product Evidence references');
    }
  }
  for (const batch of content.batches) {
    if (!productIds.has(batch.productId)) addMismatch(['batches', batch.id, 'productId'], 'Batch Product reference');
    for (const evidenceId of batch.evidenceIds) {
      if (!evidenceIds.has(evidenceId)) addMismatch(['batches', batch.id, 'evidenceIds'], 'Batch Evidence references');
    }
  }
  for (const operation of content.operations) {
    const batch = batchById.get(operation.batchId);
    if (!productIds.has(operation.productId) || batch?.productId !== operation.productId) {
      addMismatch(['operations', operation.operationId], 'Operation Product/Batch references');
    }
    for (const evidenceId of operation.evidenceIds) {
      if (!evidenceIds.has(evidenceId)) addMismatch(['operations', operation.operationId, 'evidenceIds'], 'Operation Evidence references');
    }
  }
  if (analysis?.disposition !== 'NO_ACTION') {
    for (const evidenceId of content.policy.evidenceIds) {
      if (!evidenceIds.has(evidenceId)) addMismatch(['policy', 'evidenceIds'], 'Policy Evidence references');
    }
  }
});

export const draftRevisionTraceSchema = z.object({
  taskId: opaqueReferenceSchema,
  sessionId: opaqueReferenceSchema.optional(),
  agentRunId: opaqueReferenceSchema.optional(),
  toolCallIds: z.array(opaqueReferenceSchema),
}).strict();

export const draftRevisionStatusTraceSchema = z.object({
  taskId: opaqueReferenceSchema.nullable(),
  sessionId: opaqueReferenceSchema.optional(),
  agentRunId: opaqueReferenceSchema.optional(),
  productInputId: opaqueReferenceSchema.optional(),
  toolCallIds: z.array(opaqueReferenceSchema),
}).strict().superRefine((trace, context) => {
  if (trace.taskId === null && !trace.productInputId)
    context.addIssue({ code: 'custom', path: ['productInputId'], message: 'A missing native Task must be explicitly bound to its Product Input attempt' });
});

const draftRevisionBaseSchema = z.object({
  kind: z.literal('DRAFT_REVISION_CREATED'),
  contractVersion: contractVersionSchema,
  draftId: opaqueReferenceSchema,
  revision: z.number().int().positive().safe(),
  canonicalizationVersion: z.literal(DRAFT_REVISION_CANONICALIZATION_VERSION),
  canonicalDigest: sha256DigestSchema,
  content: draftRevisionContentSchema,
  initialStatus: z.literal('DRAFTED'),
  eventId: opaqueReferenceSchema,
  trace: draftRevisionTraceSchema,
}).strict();

export const draftRevisionSeedSchema = draftRevisionBaseSchema.omit({ revision: true });
export type DraftRevisionSeed = z.infer<typeof draftRevisionSeedSchema>;

export const draftRevisionSchema = draftRevisionBaseSchema.superRefine((revision, context) => {
  const addMismatch = (path: (string | number)[], message: string) => context.addIssue({
    code: 'custom',
    path,
    message,
  });
  if (new Set(revision.content.operations.map((operation) => operation.operationId)).size
    !== revision.content.operations.length) {
    addMismatch(['content', 'operations'], 'Operation IDs must be unique');
  }
  for (let index = 0; index < revision.content.operations.length; index += 1) {
    if (revision.content.operations[index]?.draftId !== revision.draftId) {
      addMismatch(['content', 'operations', index, 'draftId'], 'Operation Draft reference must match the revision');
    }
  }
  const analysis = revision.content.analysisDecision;
  if (analysis) {
    const traceCalls = new Set(revision.trace.toolCallIds);
    if (revision.trace.sessionId !== analysis.evidenceBindings[0]?.sessionId
      || analysis.evidenceBindings.some((binding) => binding.sessionId !== revision.trace.sessionId
        || binding.taskId !== revision.trace.taskId || !traceCalls.has(binding.toolCallId))) {
      addMismatch(['content', 'analysisDecision', 'evidenceBindings'], 'Analysis provenance must match the native Session, Task and Tool trace');
    }
    const operationIds = revision.content.operations.map((operation) => operation.operationId);
    if (analysis.disposition === 'ACTION_PROPOSED'
      && (operationIds.length !== analysis.operationBindings.length
        || operationIds.some((id) => !analysis.operationBindings.some((binding) => binding.operationId === id)))) {
      addMismatch(['content', 'analysisDecision', 'operationBindings'], 'Operation provenance must match every frozen Operation');
    }
  }
  for (let index = 0; index < revision.content.products.length; index += 1) {
    if (revision.content.products[index]?.contractVersion !== revision.contractVersion) {
      addMismatch(['content', 'products', index, 'contractVersion'], 'Product contract version must match the revision');
    }
  }
  for (let index = 0; index < revision.content.batches.length; index += 1) {
    if (revision.content.batches[index]?.contractVersion !== revision.contractVersion) {
      addMismatch(['content', 'batches', index, 'contractVersion'], 'Batch contract version must match the revision');
    }
  }
  if (revision.content.policy.contractVersion !== revision.contractVersion) {
    addMismatch(['content', 'policy', 'contractVersion'], 'Policy contract version must match the revision');
  }
});

export type DraftRevision = z.infer<typeof draftRevisionSchema>;

export const draftRevisionStatusEventSchema = z.object({
  kind: z.literal('DRAFT_STATUS_TRANSITIONED'),
  draftId: opaqueReferenceSchema,
  revision: z.number().int().positive().safe(),
  fromStatus: draftStatusSchema,
  toStatus: draftStatusSchema,
  eventId: opaqueReferenceSchema,
  riskReviewEventId: opaqueReferenceSchema.optional(),
  trace: draftRevisionStatusTraceSchema,
}).strict().superRefine((event, context) => {
  const riskTerminal = ['AWAITING_MANAGER', 'RISK_REJECTED', 'RISK_FAILED', 'RISK_TIMEOUT'].includes(event.toStatus);
  if (riskTerminal !== (event.riskReviewEventId !== undefined)) {
    context.addIssue({ code: 'custom', path: ['riskReviewEventId'], message: 'Risk terminal transitions require a persisted review event reference' });
  }
});

export type DraftRevisionStatusEvent = z.infer<typeof draftRevisionStatusEventSchema>;

export const draftRiskReviewEventSchema = riskReviewReceiptSchema;
export type DraftRiskReviewEvent = z.infer<typeof draftRiskReviewEventSchema>;

export const draftRevisionEventSchema = z.discriminatedUnion('kind', [
  draftRevisionSchema,
  draftRevisionStatusEventSchema,
  draftRiskReviewEventSchema,
]);
export type DraftRevisionEvent = z.infer<typeof draftRevisionEventSchema>;
