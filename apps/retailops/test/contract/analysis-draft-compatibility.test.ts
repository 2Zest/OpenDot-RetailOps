import { describe, expect, it } from 'vitest';
import {
  calculateDraftRevisionDigest,
  draftRevisionContentSchema,
} from '../../src/domain/decision/draft-revision.js';
import { draftSchema } from '../../src/domain/decision/draft.js';

const legacyDraft = {
  contractVersion: '0.3.0',
  id: 'legacy-draft-01',
  draftDigest: 'legacy-client-digest',
  status: 'DRAFTED',
  inputSnapshot: {
    id: 'legacy-snapshot-01',
    productIds: ['legacy-product-01'],
    batchIds: ['legacy-batch-01'],
    evidenceIds: ['legacy-evidence-01'],
    policyId: 'legacy-policy-01',
    policyRevision: 'legacy-policy-revision-01',
  },
  operationIds: ['legacy-operation-01'],
};

const legacyContent = {
  inputSnapshot: legacyDraft.inputSnapshot,
  products: [{
    contractVersion: '0.3.0', id: 'legacy-product-01', baseUnitCode: 'EACH', evidenceIds: ['legacy-evidence-01'],
  }],
  batches: [{
    contractVersion: '0.3.0', id: 'legacy-batch-01', productId: 'legacy-product-01',
    expiry: { basis: 'DATE_ONLY', value: '2027-01-01', timeZone: 'UTC' },
    qualityStatus: 'PASS',
    stockBalance: {
      physicalOnHand: { value: '10', unitCode: 'EACH' },
      unavailable: { value: '0', unitCode: 'EACH' },
      availableToSell: { value: '10', unitCode: 'EACH' },
      reserved: { value: '0', unitCode: 'EACH' },
    }, evidenceIds: ['legacy-evidence-01'],
  }],
  operations: [{
    operationId: 'legacy-operation-01', draftId: 'legacy-draft-01', productId: 'legacy-product-01',
    batchId: 'legacy-batch-01', quantity: { value: '2', unitCode: 'EACH' },
    evidenceIds: ['legacy-evidence-01'], kind: 'MARKDOWN_PROPOSAL',
    proposedPrice: { minorUnits: '1234', currencyCode: 'CNY', minorUnitScale: 2 },
  }],
  evidenceDigests: [{ evidenceId: 'legacy-evidence-01', canonicalDigest: 'sha256:' + 'a'.repeat(64) }],
  policy: {
    contractVersion: '0.3.0', id: 'legacy-policy-01', revision: 'legacy-policy-revision-01', evidenceIds: ['legacy-evidence-01'],
  },
};

describe('RETAIL-06 legacy Draft/Revision compatibility', () => {
  it('continues to parse legacy Draft records without analysis fields', () => {
    const parsed = draftSchema.parse(legacyDraft);
    expect(parsed).toEqual(legacyDraft);
    expect(parsed.operationIds).toEqual(['legacy-operation-01']);
  });

  it('keeps the legacy revision shape and canonical digest input unchanged', () => {
    const parsed = draftRevisionContentSchema.parse(legacyContent);
    expect(Object.hasOwn(parsed, 'analysisDecision')).toBe(false);
    expect(parsed).toEqual(legacyContent);
    expect(calculateDraftRevisionDigest('0.3.0', parsed)).toBe('sha256:39c2e862930395df7434316a2aaeadd68098af675b321d9965cd8a8751f0c317');
  });

  it('allows an empty operation list only for explicit NO_ACTION analysis', () => {
    expect(draftSchema.safeParse({ ...legacyDraft, operationIds: [] }).success).toBe(false);
    expect(draftSchema.safeParse({
      ...legacyDraft,
      operationIds: [],
      analysisDecision: {
        disposition: 'NO_ACTION',
        idempotencyDigest: 'sha256:' + 'b'.repeat(64),
        rationale: '继续观察。',
        uncertainties: [],
        scope: {
          storeId: 7, skuId: 42, productId: 'legacy-product-01', batchId: 'legacy-batch-01',
          policyId: 'legacy-policy-01', policyRevision: 'legacy-policy-revision-01',
        },
        recordedAt: '2026-12-02T00:00:00.000Z',
        evidenceBindings: [{
          sessionId: 'session-legacy-analysis', taskId: 'task-legacy-analysis', submissionId: 11, generationTaskId: 12, toolTaskId: 13, resultRef: 'result-legacy-product',
          toolCallId: 'call-legacy-product', toolName: 'retailops_get_product',
          resultDigest: 'sha256:' + 'c'.repeat(64), argumentsDigest: 'sha256:' + 'd'.repeat(64),
          evidenceIds: ['legacy-evidence-01'], sourceKinds: ['SIMULATED'], observedAt: ['2026-12-01T00:00:00Z'], freshness: 'CURRENT',
        }],
        operationBindings: [],
      },
    }).success).toBe(true);
  });
});
