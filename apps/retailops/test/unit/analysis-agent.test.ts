import { describe, expect, it } from 'vitest';
import { ANALYSIS_AGENT_PROFILE } from '../../src/application/agents/analysis-agent-profile.js';
import { analysisDecisionSchema } from '../../src/domain/decision/analysis-decision.js';
import { draftSchema } from '../../src/domain/decision/draft.js';
import { analysisScopeFixture, analysisEvidenceFixture } from '../fixtures/analysis-scenarios.js';

const binding = {
  sessionId: 'session-analysis-01',
  taskId: 'submission-21',
  submissionId: 21,
  generationTaskId: 11,
  toolTaskId: 12,
  resultRef: 'result-ref-01',
  toolCallId: 'native-tool-call-01',
  toolName: 'retailops_get_product' as const,
  resultDigest: 'sha256:' + 'a'.repeat(64),
  argumentsDigest: 'sha256:' + 'b'.repeat(64),
  evidenceIds: [analysisEvidenceFixture.id],
  sourceKinds: ['SIMULATED' as const],
  observedAt: [analysisEvidenceFixture.observedAt],
  freshness: 'CURRENT' as const,
};
const scope = {
  storeId: 7,
  skuId: 42,
  productId: 'product-retailops-runtime-fixture',
  batchId: 'batch-retailops-runtime-fixture',
  policyId: 'policy-retailops-runtime-fixture',
  policyRevision: 'policy-fixture-v1',
};
const noAction = {
  disposition: 'NO_ACTION' as const,
  idempotencyDigest: 'sha256:' + 'c'.repeat(64),
  rationale: '库存与批次状态不支持调价，继续观察。',
  uncertainties: [],
  scope,
  recordedAt: '2026-12-02T00:00:00.000Z',
  evidenceBindings: [binding],
  operationBindings: [],
};

describe('RETAIL-06 analysis profile and decision contract', () => {
  it('requires dynamic evidence-led selection and explicitly separates NO_ACTION from proposals', () => {
    expect(ANALYSIS_AGENT_PROFILE.tools).toContain('retailops_submit_analysis_draft');
    expect(ANALYSIS_AGENT_PROFILE.instructions).toContain('依据观察动态选择');
    expect(ANALYSIS_AGENT_PROFILE.instructions).toContain('NO_ACTION');
    expect(ANALYSIS_AGENT_PROFILE.instructions).toContain('不得审批');
    expect(analysisDecisionSchema.safeParse(noAction).success).toBe(true);
  });

  it('rejects stale, unknown, cross-task or unbound Evidence provenance', () => {
    expect(analysisDecisionSchema.safeParse({
      ...noAction,
      evidenceBindings: [{ ...binding, freshness: 'STALE' }],
    }).success).toBe(false);
    expect(analysisDecisionSchema.safeParse({
      ...noAction,
      evidenceBindings: [binding, { ...binding, resultRef: 'result-ref-02', taskId: '22' }],
    }).success).toBe(false);
    expect(analysisDecisionSchema.safeParse({
      ...noAction,
      evidenceBindings: [{ ...binding, evidenceIds: [] }],
    }).success).toBe(false);
  });

  it('allows empty Operations only for an explicit NO_ACTION Draft', () => {
    const draft = {
      contractVersion: '0.3.0',
      id: 'draft-no-action',
      draftDigest: 'sha256:' + 'd'.repeat(64),
      status: 'DRAFTED',
      inputSnapshot: {
        id: 'snapshot-retailops-runtime-fixture',
        productIds: [scope.productId],
        batchIds: [scope.batchId],
        evidenceIds: [analysisEvidenceFixture.id],
        policyId: scope.policyId,
        policyRevision: scope.policyRevision,
      },
      operationIds: [],
      analysisDecision: noAction,
    };
    expect(draftSchema.safeParse(draft).success).toBe(true);
    expect(draftSchema.safeParse({ ...draft, analysisDecision: undefined }).success).toBe(false);
    expect(draftSchema.safeParse({
      ...draft,
      operationIds: ['operation-placeholder'],
    }).success).toBe(false);
  });
});
