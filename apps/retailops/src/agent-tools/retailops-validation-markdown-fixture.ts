import type { Batch } from '../domain/inventory/batch.js';
import type { AsOf } from '../domain/expiry/expiry.js';
import { markdownCalculationInputSchema } from '../domain/decision/markdown-calculation.js';
import type { Policy } from '../domain/policy/policy.js';

const batchId = 'batch-retailops-runtime-fixture';
const productId = 'product-retailops-runtime-fixture';
const policyId = 'policy-retailops-runtime-fixture';
const policyRevision = 'policy-fixture-v1';
const scenarioId = 'retailops-validation-simulated-single-sku';
const scenarioVersion = 'r11-v1';
const dayMs = 86_400_000;

function source(
  dataMeaning: string,
  reference: string,
  extra: Record<string, unknown> = {},
) {
  return {
    sourceKind: 'SIMULATED',
    dataMeaning,
    reference,
    evidenceIds: [reference + '-evidence'],
    ...extra,
  };
}

function money(minorUnits: string) {
  return { minorUnits, currencyCode: 'CNY', minorUnitScale: 2 };
}

function shiftAsOf(asOf: AsOf, days: number) {
  if (asOf.basis === 'DATE_ONLY') {
    const date = new Date(
      Date.parse(asOf.value + 'T00:00:00.000Z') + days * dayMs,
    )
      .toISOString()
      .slice(0, 10);
    return {
      basis: 'DATE_ONLY' as const,
      value: date,
      timeZone: asOf.timeZone,
    };
  }
  return {
    basis: 'INSTANT' as const,
    value: new Date(Date.parse(asOf.value) + days * dayMs).toISOString(),
  };
}

/**
 * A deterministic, host-generated V0 scenario. These values are synthetic
 * and available only to an explicitly scoped Runtime; model arguments cannot
 * alter prices, cost, inventory, or policy. Analysis callers must pass the
 * exact scope already selected from their trusted host allowlist. Legacy
 * validation callers retain the original fixed fixture identity.
 */
export function createRetailOpsValidationMarkdownSnapshot(input: {
  readonly batch: Batch;
  readonly policy: Policy;
  readonly asOf: AsOf;
  readonly signal: AbortSignal;
  readonly authorizedScope?: {
    readonly productId: string;
    readonly batchId: string;
    readonly policyId: string;
    readonly policyRevision: string;
  };
}) {
  if (input.signal.aborted) throw new Error('Validation snapshot cancelled');
  const scope = input.authorizedScope ?? {
    productId,
    batchId,
    policyId,
    policyRevision,
  };
  if (
    input.batch.id !== scope.batchId ||
    input.batch.productId !== scope.productId ||
    input.policy.id !== scope.policyId ||
    input.policy.revision !== scope.policyRevision ||
    (input.asOf.basis === 'DATE_ONLY' && input.asOf.timeZone !== 'UTC') ||
    !Number.isFinite(
      Date.parse(
        input.asOf.basis === 'DATE_ONLY'
          ? input.asOf.value + 'T00:00:00.000Z'
          : input.asOf.value,
      ),
    )
  ) {
    throw new Error('RetailOps validation fixture identity mismatch');
  }
  const asOfMs =
    input.asOf.basis === 'DATE_ONLY'
      ? Date.parse(input.asOf.value + 'T00:00:00.000Z')
      : Date.parse(input.asOf.value);
  const capturedAt =
    input.asOf.basis === 'DATE_ONLY'
      ? input.asOf.value + 'T12:00:00.000Z'
      : input.asOf.value;
  const unitCode = input.batch.stockBalance.availableToSell.unitCode;
  const scenarioSource = source('SCENARIO', 'r11-simulated-scenario', {
    scenarioId,
    scenarioVersion,
  });
  const policySource = source(
    'POLICY_RULE',
    'r19-simulated-policy',
    {
      policyId: input.policy.id,
      policyRevision: input.policy.revision,
    },
  );
  const countSource = source('UNIT_COUNT', 'r11-simulated-demand', {
    unitCode,
    scenarioId,
    scenarioVersion,
  });
  const inputSnapshotSource = source(
    'BATCH_SNAPSHOT',
    'r11-simulated-batch-snapshot',
  );
  const priceSource = source('UNIT_PRICE', 'r11-simulated-unit-price', {
    unitCode,
  });
  const costSource = source('UNIT_COST', 'r11-simulated-unit-cost', {
    unitCode,
  });
  const candidate = {
    discountAmount: money('50'),
    demandQty: { value: '1', unitCode },
    lossQty: { value: '0', unitCode },
    demandAssessment: 'ADEQUATE',
    demandSource: countSource,
    lossSource: countSource,
  };
  const snapshot = {
    contractVersion: '0.3.0',
    formulaVersion: 'retailops.markdown-calculation/0.1.0-proposal',
    batch: input.batch,
    asOf: input.asOf,
    scenario: {
      id: scenarioId,
      version: scenarioVersion,
      source: scenarioSource,
      observedWindow:
        input.asOf.basis === 'DATE_ONLY'
          ? {
              start: shiftAsOf(input.asOf, -7),
              end: input.asOf,
            }
          : {
              start: {
                basis: 'INSTANT',
                value: new Date(asOfMs - 7 * dayMs).toISOString(),
              },
              end: input.asOf,
            },
      simulationWindow:
        input.asOf.basis === 'DATE_ONLY'
          ? {
              start: shiftAsOf(input.asOf, 1),
              end: shiftAsOf(input.asOf, 30),
            }
          : {
              start: {
                basis: 'INSTANT',
                value: new Date(asOfMs + 1).toISOString(),
              },
              end: {
                basis: 'INSTANT',
                value: new Date(asOfMs + 30 * dayMs).toISOString(),
              },
            },
    },
    policy: input.policy,
    inputSnapshot: {
      id: 'r11-simulated-input-snapshot',
      capturedAt,
      asOf: input.asOf,
      scenarioId,
      scenarioVersion,
      batchId: input.batch.id,
      batchEvidenceIds: input.batch.evidenceIds,
      policyId: input.policy.id,
      policyRevision: input.policy.revision,
      policyEvidenceIds: input.policy.evidenceIds,
      evidenceIds: ['r11-simulated-input-evidence'],
      source: inputSnapshotSource,
    },
    basePrice: {
      value: money('700'),
      source: priceSource,
    },
    unitCost: {
      value: money('500'),
      source: costSource,
    },
    discountPolicy: {
      policyId: input.policy.id,
      policyRevision: input.policy.revision,
      maximumDiscount: money('100'),
      minimumPrice: money('600'),
      source: policySource,
    },
    marginConstraint: {
      kind: 'MIN_CONTRIBUTION_PER_UNIT',
      minimumContribution: {
        value: money('100'),
        source: policySource,
      },
    },
    discountList: {
      version: 'r11-simulated-discount-list-v1',
      policyId: input.policy.id,
      policyRevision: input.policy.revision,
      source: policySource,
      candidates: [candidate],
    },
  };
  const parsed = markdownCalculationInputSchema.safeParse(snapshot);
  if (!parsed.success)
    throw new Error('RetailOps validation fixture failed its domain contract');
  return parsed.data;
}
