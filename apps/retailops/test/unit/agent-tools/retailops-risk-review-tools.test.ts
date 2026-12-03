import { describe, expect, it, vi } from 'vitest';
import {
  createRetailOpsRiskReviewTools,
  RETAILOPS_READ_RISK_REVIEW_DRAFT_TOOL,
  RETAILOPS_SUBMIT_RISK_REVIEW_TOOL,
} from '../../../src/agent-tools/retailops-risk-review-tools.js';

describe('RetailOps Risk Review tool contract', () => {
  it('binds reads to one host target and accepts only a non-authoritative review opinion', () => {
    const read = vi.fn(() => ({ kind: 'ready' }));
    const submit = vi.fn(() => ({ kind: 'recorded' }));
    const tools = createRetailOpsRiskReviewTools({
      readTarget: { draftId: 'draft-01', revision: 1, canonicalDigest: 'sha256:' + 'a'.repeat(64) },
      reviewer: { profileId: 'reviewer-01', sessionId: 'session-01', handoffId: 'handoff-01' },
      read,
      submit,
    });
    const readTool = tools.find((tool) => tool.name === RETAILOPS_READ_RISK_REVIEW_DRAFT_TOOL)!;
    const submitTool = tools.find((tool) => tool.name === RETAILOPS_SUBMIT_RISK_REVIEW_TOOL)!;
    const context = { sessionId: 'session-01', taskId: 'submission-12', callId: 'call-01' };

    expect(readTool.parameters.safeParse({}).success).toBe(true);
    expect(readTool.parameters.safeParse({ draftId: 'other-draft' }).success).toBe(false);
    expect(readTool.execute({}, context)).toEqual({ kind: 'ready' });
    expect(read).toHaveBeenCalledWith(context, {
      draftId: 'draft-01', revision: 1, canonicalDigest: 'sha256:' + 'a'.repeat(64),
    });
    expect(submitTool.parameters.safeParse({ recommendation: 'APPROVED', summary: 'x', concerns: [] }).success).toBe(false);
    expect(submitTool.parameters.safeParse({ recommendation: 'PASS', summary: 'ok', concerns: [], draftId: 'other' }).success).toBe(false);
    expect(submitTool.execute({ recommendation: 'PASS', summary: 'ok', concerns: [] }, context)).toEqual({ kind: 'recorded' });
    expect(submit).toHaveBeenCalledWith(context, {
      recommendation: 'PASS', summary: 'ok', concerns: [],
    }, { draftId: 'draft-01', revision: 1, canonicalDigest: 'sha256:' + 'a'.repeat(64) }, {
      profileId: 'reviewer-01', sessionId: 'session-01', handoffId: 'handoff-01',
    });
  });
});
