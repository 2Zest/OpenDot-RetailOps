import { describe, expect, it } from 'vitest';
import { buildRuntimeGrantCapabilities } from '../web/src/features/bot-groups/runtime-grant-capabilities.js';

const base = {
  runtime: 'node-durable' as const,
  read: false,
  deviceRead: false,
  artifact: false,
  retailOpsRiskReview: false,
  cloudDevicesEnabled: true,
  cloudApprovalsEnabled: true,
};

describe('runtime grant capability selection', () => {
  it('emits only the two approved RetailOps Reviewer capabilities', () => {
    expect(buildRuntimeGrantCapabilities({ ...base, retailOpsRiskReview: true })).toEqual([
      'retailops_read_risk_review_draft',
      'retailops_submit_risk_review',
    ]);
  });

  it('rejects a RetailOps grant combined with any generic capability', () => {
    expect(() => buildRuntimeGrantCapabilities({
      ...base,
      retailOpsRiskReview: true,
      read: true,
    })).toThrow('RETAILOPS_RISK_REVIEW_GRANT_MUST_BE_EXACT');
    expect(() => buildRuntimeGrantCapabilities({
      ...base,
      retailOpsRiskReview: true,
      artifact: true,
    })).toThrow('RETAILOPS_RISK_REVIEW_GRANT_MUST_BE_EXACT');
  });

  it('rejects RetailOps Review capabilities outside Node Durable', () => {
    expect(() => buildRuntimeGrantCapabilities({
      ...base,
      runtime: 'cloudflare-durable',
      retailOpsRiskReview: true,
    })).toThrow('RETAILOPS_RISK_REVIEW_GRANT_MUST_BE_EXACT');
  });

  it('preserves the existing generic capability behavior', () => {
    expect(buildRuntimeGrantCapabilities({
      ...base,
      read: true,
      artifact: true,
    })).toEqual(['read_workspace_file', 'create_approved_artifact']);
    expect(buildRuntimeGrantCapabilities({
      ...base,
      runtime: 'cloudflare-durable',
      read: true,
      deviceRead: true,
      artifact: true,
      cloudApprovalsEnabled: false,
    })).toEqual(['inspect_text', 'read_device_file']);
  });
});
