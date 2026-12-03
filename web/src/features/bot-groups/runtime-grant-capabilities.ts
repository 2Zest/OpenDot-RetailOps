export type RuntimeGrantRuntime = 'node-durable' | 'cloudflare-durable';
export type RuntimeGrantCapability =
  | 'read_workspace_file'
  | 'create_approved_artifact'
  | 'inspect_text'
  | 'read_device_file'
  | 'retailops_read_risk_review_draft'
  | 'retailops_submit_risk_review';

export type RuntimeGrantCapabilityInput = {
  readonly runtime: RuntimeGrantRuntime;
  readonly read: boolean;
  readonly deviceRead: boolean;
  readonly artifact: boolean;
  readonly retailOpsRiskReview: boolean;
  readonly cloudDevicesEnabled: boolean;
  readonly cloudApprovalsEnabled: boolean;
};

const RETAILOPS_RISK_REVIEW_CAPABILITIES = [
  'retailops_read_risk_review_draft',
  'retailops_submit_risk_review',
] as const satisfies readonly RuntimeGrantCapability[];

export function buildRuntimeGrantCapabilities(
  input: RuntimeGrantCapabilityInput,
): RuntimeGrantCapability[] {
  if (input.retailOpsRiskReview) {
    if (
      input.runtime !== 'node-durable' ||
      input.read ||
      input.deviceRead ||
      input.artifact
    )
      throw new Error('RETAILOPS_RISK_REVIEW_GRANT_MUST_BE_EXACT');
    return [...RETAILOPS_RISK_REVIEW_CAPABILITIES];
  }

  return [
    ...(input.read
      ? [
          input.runtime === 'cloudflare-durable'
            ? 'inspect_text' as const
            : 'read_workspace_file' as const,
        ]
      : []),
    ...(input.deviceRead &&
    input.runtime === 'cloudflare-durable' &&
    input.cloudDevicesEnabled
      ? ['read_device_file' as const]
      : []),
    ...(input.artifact &&
    (input.runtime === 'node-durable' || input.cloudApprovalsEnabled)
      ? ['create_approved_artifact' as const]
      : []),
  ];
}
