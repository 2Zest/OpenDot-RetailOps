import type { AnalysisScopeBinding } from '../../src/domain/decision/analysis-decision.js';

export const analysisScopeFixture: AnalysisScopeBinding = {
  storeId: 7,
  skuId: 42,
  productId: 'product-retailops-runtime-fixture',
  batchId: 'batch-retailops-runtime-fixture',
  policyId: 'policy-retailops-runtime-fixture',
  policyRevision: 'policy-fixture-v1',
};

export const analysisEvidenceFixture = {
  contractVersion: '0.3.0' as const,
  id: 'evidence-retailops-runtime-fixture',
  snapshotId: 'snapshot-retailops-runtime-fixture',
  locator: 'fixture/product-record',
  observedAt: '2026-12-01T00:00:00Z',
  sourceKind: 'SIMULATED' as const,
  scenarioId: 'scenario-retailops-runtime-fixture',
  seed: 'retailops-runtime-fixture-seed',
  generatorVersion: 'fixture-v1',
};

export const analysisProductFixture = {
  contractVersion: '0.3.0' as const,
  id: analysisScopeFixture.productId,
  baseUnitCode: 'EACH',
  evidenceIds: [analysisEvidenceFixture.id],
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
  evidenceIds: [analysisEvidenceFixture.id],
};

export const analysisPolicyFixture = {
  contractVersion: '0.3.0' as const,
  id: analysisScopeFixture.policyId,
  revision: analysisScopeFixture.policyRevision,
  evidenceIds: [analysisEvidenceFixture.id],
};
