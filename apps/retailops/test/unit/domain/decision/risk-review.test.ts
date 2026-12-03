import { describe, expect, it } from 'vitest';
import {
  riskReviewReceiptSchema,
  riskReviewTargetStatus,
  RETAILOPS_RISK_RULE_VERSION,
} from '../../../../src/domain/decision/risk-review.js';

const source = (toolName: 'retailops_get_product' | 'retailops_measure_markdown', toolCallId: string) => ({
  sessionId: 'analyst-session-01',
  submissionId: 8,
  taskId: 'submission-8',
  generationTaskId: 10,
  toolTaskId: 11,
  toolCallId,
  toolName,
  resultRef: 'result-' + toolCallId,
  resultDigest: 'sha256:' + 'a'.repeat(64),
  argumentsDigest: 'sha256:' + 'b'.repeat(64),
});

const actionReceipt = {
  kind: 'DRAFT_RISK_REVIEW_RECORDED' as const,
  draftId: 'draft-risk-fixture',
  revision: 1,
  canonicalDigest: 'sha256:' + 'c'.repeat(64),
  eventId: 'risk-event-01',
  reviewer: {
    profileId: 'reviewer-profile-01',
    sessionId: 'reviewer-session-01',
    handoffId: 'handoff-01',
    submissionId: 12,
    taskId: 'submission-12',
    productInputId: 'product-input-12',
  },
  ruleVersion: RETAILOPS_RISK_RULE_VERSION,
  recordedAt: '2026-12-03T00:00:00.000Z',
  hardRules: { result: 'PASS' as const, findingCodes: [] },
  modelOpinion: {
    authority: 'NON_AUTHORITATIVE' as const,
    status: 'PROVIDED' as const,
    recommendation: 'PASS' as const,
    summary: '证据与候选一致。',
    concerns: [],
  },
  decision: 'PASS' as const,
  sourceBindings: [source('retailops_get_product', 'tool-01'), source('retailops_measure_markdown', 'tool-02')],
  trace: { toolCallIds: ['read-01', 'submit-01'] },
};

describe('Risk Review receipt contract', () => {
  it('requires both deterministic host PASS and a completed non-authoritative opinion before manager review', () => {
    expect(riskReviewReceiptSchema.parse(actionReceipt)).toEqual(actionReceipt);
    expect(riskReviewTargetStatus('PASS')).toBe('AWAITING_MANAGER');
    expect(riskReviewReceiptSchema.safeParse({
      ...actionReceipt,
      hardRules: { result: 'REJECTED', findingCodes: ['BATCH_EXPIRED'] },
    }).success).toBe(false);
    expect(riskReviewReceiptSchema.safeParse({
      ...actionReceipt,
      modelOpinion: { ...actionReceipt.modelOpinion, status: 'UNAVAILABLE' },
    }).success).toBe(false);
  });

  it('allows a host failure receipt with no native Reviewer Task but a bound Product Input attempt', () => {
    const failure = {
      ...actionReceipt,
      reviewer: { ...actionReceipt.reviewer, taskId: null, productInputId: 'product-input-timeout' },
      hardRules: { result: 'UNAVAILABLE' as const, findingCodes: ['REVIEW_TIMEOUT'] },
      modelOpinion: {
        authority: 'NON_AUTHORITATIVE' as const,
        status: 'UNAVAILABLE' as const,
        summary: 'Reviewer execution did not produce a completed structured opinion.',
        concerns: [],
      },
      decision: 'TIMEOUT' as const,
      sourceBindings: [source('retailops_get_product', 'tool-failure-01')],
      trace: { toolCallIds: [] },
    };
    expect(riskReviewReceiptSchema.parse(failure)).toEqual(failure);
    expect(riskReviewTargetStatus('TIMEOUT')).toBe('RISK_TIMEOUT');
    expect(riskReviewReceiptSchema.safeParse({
      ...failure,
      decision: 'PASS',
    }).success).toBe(false);
  });

  it('keeps explicit NO_ACTION as NOT_APPLICABLE and never maps it to approval', () => {
    const receipt = {
      ...actionReceipt,
      hardRules: { result: 'NOT_APPLICABLE' as const, findingCodes: [] },
      modelOpinion: {
        authority: 'NON_AUTHORITATIVE' as const,
        status: 'NOT_REQUESTED' as const,
        recommendation: 'NOT_APPLICABLE' as const,
        summary: '',
        concerns: [],
      },
      decision: 'NOT_APPLICABLE' as const,
      sourceBindings: [source('retailops_get_product', 'tool-03')],
    };
    expect(riskReviewReceiptSchema.parse(receipt)).toEqual(receipt);
    expect(riskReviewTargetStatus('NOT_APPLICABLE')).toBeUndefined();
    expect(riskReviewTargetStatus('REJECTED')).toBe('RISK_REJECTED');
    expect(riskReviewTargetStatus('FAILED')).toBe('RISK_FAILED');
    expect(riskReviewTargetStatus('TIMEOUT')).toBe('RISK_TIMEOUT');
  });
});
