import { z } from 'zod';
import type { ReadFrozenDraftReviewCommand, ReviewFrozenDraftCommand } from '../application/use-cases/review-frozen-draft.js';

export const RETAILOPS_READ_RISK_REVIEW_DRAFT_TOOL = 'retailops_read_risk_review_draft' as const;
export const RETAILOPS_SUBMIT_RISK_REVIEW_TOOL = 'retailops_submit_risk_review' as const;

export const retailOpsRiskReviewReadInputSchema = z.object({}).strict();
export const retailOpsRiskReviewSubmitInputSchema = z.object({
  recommendation: z.enum(['PASS', 'REJECTED']),
  summary: z.string().trim().min(1).max(2000),
  concerns: z.array(z.string().trim().min(1).max(500)).max(32),
}).strict();

export interface RiskReviewToolExecutionContext {
  readonly sessionId: string;
  readonly taskId: string;
  readonly callId: string;
}

export interface RetailOpsRiskReviewToolOptions {
  readonly readTarget: ReadFrozenDraftReviewCommand;
  readonly reviewer: Pick<ReviewFrozenDraftCommand['reviewer'], 'profileId' | 'sessionId' | 'handoffId'>;
  read(context: RiskReviewToolExecutionContext, target: ReadFrozenDraftReviewCommand): unknown;
  submit(
    context: RiskReviewToolExecutionContext,
    input: z.infer<typeof retailOpsRiskReviewSubmitInputSchema>,
    target: ReadFrozenDraftReviewCommand,
    reviewer: RetailOpsRiskReviewToolOptions['reviewer'],
  ): unknown;
}

export function createRetailOpsRiskReviewTools(options: RetailOpsRiskReviewToolOptions) {
  return [
    {
      name: RETAILOPS_READ_RISK_REVIEW_DRAFT_TOOL,
      description: 'Read the single host-authorized frozen RetailOps draft and its bound native evidence.',
      parameters: retailOpsRiskReviewReadInputSchema,
      execute(input: unknown, context: RiskReviewToolExecutionContext) {
        const parsed = retailOpsRiskReviewReadInputSchema.parse(input);
        return options.read(context, { ...options.readTarget, ...parsed });
      },
    },
    {
      name: RETAILOPS_SUBMIT_RISK_REVIEW_TOOL,
      description: 'Submit a non-authoritative structured opinion for the fixed draft. This cannot approve or execute a proposal.',
      parameters: retailOpsRiskReviewSubmitInputSchema,
      execute(input: unknown, context: RiskReviewToolExecutionContext) {
        return options.submit(context, retailOpsRiskReviewSubmitInputSchema.parse(input), options.readTarget, options.reviewer);
      },
    },
  ] as const;
}
