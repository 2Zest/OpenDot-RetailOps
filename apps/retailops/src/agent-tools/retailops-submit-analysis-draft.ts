import { submitAnalysisDraft, submitAnalysisDraftCommandSchema, type SubmitAnalysisDraftDependencies } from '../application/use-cases/submit-analysis-draft.js';

export const RETAILOPS_SUBMIT_ANALYSIS_DRAFT_TOOL = 'retailops_submit_analysis_draft' as const;

export interface AnalysisDraftToolExecutionContext {
  readonly sessionId: string;
  readonly taskId: string;
  readonly callId: string;
}

export interface RetailOpsSubmitAnalysisDraftToolOptions {
  dependencies(context: AnalysisDraftToolExecutionContext): SubmitAnalysisDraftDependencies;
}

export function createRetailOpsSubmitAnalysisDraftTool(options: RetailOpsSubmitAnalysisDraftToolOptions) {
  return {
    name: RETAILOPS_SUBMIT_ANALYSIS_DRAFT_TOOL,
    description: 'Persist a host-validated RetailOps analysis as an initial DRAFTED proposal. It cannot approve or execute anything.',
    parameters: submitAnalysisDraftCommandSchema,
    execute(input: unknown, context: AnalysisDraftToolExecutionContext) {
      return submitAnalysisDraft(input, options.dependencies(context));
    },
  };
}
