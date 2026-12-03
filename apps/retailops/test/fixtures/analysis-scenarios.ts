import type { AnalysisScopeBinding } from '../../src/domain/decision/analysis-decision.js';

export const analysisSnapshotFixtureId = 'snapshot-retailops-r23-simulated-2026-12-03';

export const analysisScopeFixture: AnalysisScopeBinding = {
  storeId: 7,
  skuId: 42,
  productId: 'product-retailops-runtime-fixture',
  batchId: 'batch-retailops-near-expiry-fixture',
  policyId: 'policy-retailops-runtime-fixture',
  policyRevision: 'policy-fixture-v1',
};

export const analysisNonExpiringScopeFixture: AnalysisScopeBinding = {
  ...analysisScopeFixture,
  batchId: 'batch-retailops-non-expiring-fixture',
};

function simulatedEvidence(id: string, locator: string) {
  return {
    contractVersion: '0.3.0' as const,
    id,
    snapshotId: analysisSnapshotFixtureId,
    locator,
    observedAt: '2026-12-01T00:00:00Z',
    sourceKind: 'SIMULATED' as const,
    scenarioId: 'scenario-retailops-r23-fixture',
    seed: 'retailops-r23-fixture-seed',
    generatorVersion: 'fixture-v2',
  };
}

export const analysisProductEvidenceFixture = simulatedEvidence(
  'evidence-retailops-r23-product',
  'fixture/product-record',
);
export const analysisBatchEvidenceFixture = simulatedEvidence(
  'evidence-retailops-r23-batch-near',
  'fixture/batch-near-expiry-record',
);
export const analysisNonExpiringBatchEvidenceFixture = simulatedEvidence(
  'evidence-retailops-r23-batch-non-expiring',
  'fixture/batch-non-expiring-record',
);
export const analysisPolicyEvidenceFixture = simulatedEvidence(
  'evidence-retailops-r23-policy',
  'fixture/policy-record',
);

// Kept as the product Evidence alias for existing Profile contract tests.
export const analysisEvidenceFixture = analysisProductEvidenceFixture;

export const analysisProductFixture = {
  contractVersion: '0.3.0' as const,
  id: analysisScopeFixture.productId,
  baseUnitCode: 'EACH',
  evidenceIds: [analysisProductEvidenceFixture.id],
};

export const analysisBatchFixture = {
  contractVersion: '0.3.0' as const,
  id: analysisScopeFixture.batchId,
  productId: analysisProductFixture.id,
  expiry: {
    basis: 'DATE_ONLY' as const,
    value: '2026-12-08',
    timeZone: 'UTC',
  },
  qualityStatus: 'PASS' as const,
  stockBalance: {
    physicalOnHand: { value: '8', unitCode: 'EACH' },
    unavailable: { value: '1', unitCode: 'EACH' },
    availableToSell: { value: '6', unitCode: 'EACH' },
    reserved: { value: '1', unitCode: 'EACH' },
  },
  evidenceIds: [analysisBatchEvidenceFixture.id],
};

export const analysisNonExpiringBatchFixture = {
  ...analysisBatchFixture,
  id: analysisNonExpiringScopeFixture.batchId,
  expiry: {
    basis: 'DATE_ONLY' as const,
    value: '2027-06-30',
    timeZone: 'UTC',
  },
  evidenceIds: [analysisNonExpiringBatchEvidenceFixture.id],
};

export const analysisPolicyFixture = {
  contractVersion: '0.3.0' as const,
  id: analysisScopeFixture.policyId,
  revision: analysisScopeFixture.policyRevision,
  evidenceIds: [analysisPolicyEvidenceFixture.id],
};
