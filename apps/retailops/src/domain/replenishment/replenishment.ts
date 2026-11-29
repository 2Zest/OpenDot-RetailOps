import { z } from 'zod';
import { productSchema } from '../product/product.js';
import { stockBalanceSchema } from '../inventory/stock-balance.js';
import {
  decimalScale,
  decimalToScaledInteger,
  opaqueReferenceSchema,
  quantitySchema,
} from '../shared/primitives.js';
import { policySchema } from '../policy/policy.js';

export const REPLENISHMENT_ALGORITHM_VERSION = 'retailops.replenishment/0.1.0' as const;

const dayCountSchema = z.number().int().nonnegative().safe();
const evidenceIdsSchema = z.array(opaqueReferenceSchema).min(1);
// Match the established RetailOps simulator/markdown calculation resource caps.
const MAX_QUANTITY_DIGITS = 128;
const MAX_QUANTITY_SCALE = 18;
const quantityDecimalPattern = /^\d+(?:\.\d+)?$/;
const DUPLICATE_TRANSIT_ID_MESSAGE = 'In-transit record IDs must be unique';

const demandForecastSchema = z.object({
  dailyDemand: quantitySchema,
  valueMeaning: z.literal('PHYSICAL_UNIT_DEMAND_PER_DAY'),
  sourceKind: z.enum(['DERIVED', 'SIMULATED']),
  evidenceIds: evidenceIdsSchema,
}).strict();

const replenishmentSupplierSchema = z.object({
  id: opaqueReferenceSchema,
  leadTimeDays: dayCountSchema,
  evidenceIds: evidenceIdsSchema,
}).strict();

const replenishmentPolicySchema = policySchema.extend({
  safetyStockDays: dayCountSchema,
  maximumStockCapacity: quantitySchema,
});

const inTransitLineSchema = z.object({
  id: opaqueReferenceSchema,
  quantity: quantitySchema,
  arrivalDaysFromAsOf: dayCountSchema,
  status: z.enum(['CONFIRMED', 'UNCONFIRMED']),
  evidenceIds: evidenceIdsSchema,
}).strict();

const inventoryInputSchema = z.object({
  stockBalance: stockBalanceSchema,
  inTransit: z.array(inTransitLineSchema).max(1000),
  evidenceIds: evidenceIdsSchema,
}).strict().superRefine((inventory, context) => {
  const seenIds = new Set<string>();
  inventory.inTransit.forEach((line, index) => {
    if (seenIds.has(line.id)) {
      context.addIssue({
        code: 'custom',
        path: ['inTransit', index, 'id'],
        message: DUPLICATE_TRANSIT_ID_MESSAGE,
      });
      return;
    }
    seenIds.add(line.id);
  });
});

export const replenishmentRequestSchema = z.object({
  product: productSchema,
  demandForecast: demandForecastSchema.nullable(),
  supplier: replenishmentSupplierSchema.nullable(),
  policy: replenishmentPolicySchema.nullable(),
  inventory: inventoryInputSchema,
}).strict();

const replenishmentReasonCodeSchema = z.enum([
  'INPUT_INVALID',
  'DUPLICATE_IN_TRANSIT_ID',
  'DEMAND_MISSING',
  'SUPPLIER_MISSING',
  'POLICY_MISSING',
  'UNIT_MISMATCH',
  'CAPACITY_ALREADY_EXCEEDED',
  'CAPACITY_EXHAUSTED',
  'NO_REPLENISHMENT_REQUIRED',
  'CAPACITY_LIMITED',
]);

const replenishmentCandidateSchema = z.object({
  suggestedOrderQuantity: quantitySchema,
  leadTimeDays: dayCountSchema,
  safetyStockDays: dayCountSchema,
  expectedLeadTimeDemand: quantitySchema,
  safetyStockQuantity: quantitySchema,
  targetStock: quantitySchema,
  availableAtLeadTime: quantitySchema,
  capacityHeadroom: quantitySchema,
  limitingFactors: z.array(z.literal('MAXIMUM_STOCK_CAPACITY')).max(1),
  evidenceIds: evidenceIdsSchema,
  assumptions: z.array(z.string().min(1).max(220)).min(1).max(4),
}).strict();

export const replenishmentResultSchema = z.object({
  algorithmVersion: z.literal(REPLENISHMENT_ALGORITHM_VERSION),
  status: z.enum(['CANDIDATE', 'CAPACITY_LIMITED', 'NO_ACTION', 'BLOCKED']),
  reasonCode: replenishmentReasonCodeSchema.nullable(),
  candidate: replenishmentCandidateSchema.nullable(),
  validationIssues: z.array(z.object({
    path: z.string(),
    code: z.string(),
    message: z.string(),
  }).strict()).max(50),
}).strict().superRefine((result, context) => {
  const requiresCandidate = result.status === 'CANDIDATE' || result.status === 'CAPACITY_LIMITED';
  if (requiresCandidate !== (result.candidate !== null)) {
    context.addIssue({ code: 'custom', path: ['candidate'], message: 'Only a constrained proposal may contain a candidate' });
  }
  if (result.status === 'CAPACITY_LIMITED' && result.reasonCode !== 'CAPACITY_LIMITED'
    || result.status === 'NO_ACTION' && result.reasonCode !== 'NO_REPLENISHMENT_REQUIRED'
    || result.status === 'BLOCKED' && result.reasonCode === null
    || result.status === 'CANDIDATE' && result.reasonCode !== null) {
    context.addIssue({ code: 'custom', path: ['reasonCode'], message: 'Status and reason code must agree' });
  }
});

export type ReplenishmentRequest = z.infer<typeof replenishmentRequestSchema>;
export type ReplenishmentCandidate = z.infer<typeof replenishmentCandidateSchema>;
export type ReplenishmentResult = z.infer<typeof replenishmentResultSchema>;

const outputAssumptions = [
  'Safety stock uses the explicitly supplied coverage-days policy; no service-level or days default is inferred.',
  'Only confirmed inbound arriving by the supplier lead-time horizon covers that horizon.',
  'All confirmed inbound consumes capacity; unconfirmed inbound is excluded from supply and capacity.',
  'The result is a proposal only and does not authorize or execute a purchase.',
] as const;

/**
 * Calculate a bounded, unit-preserving replenishment proposal.
 * Invalid or incomplete input returns BLOCKED and never produces a candidate.
 */
export function calculateReplenishment(input: unknown): ReplenishmentResult {
  const quantityLimitIssue = findQuantityLimitIssue(input);
  if (quantityLimitIssue !== null) {
    return result({
      status: 'BLOCKED',
      reasonCode: 'INPUT_INVALID',
      candidate: null,
      validationIssues: [{
        path: quantityLimitIssue.path,
        code: 'custom',
        message: quantityLimitIssue.message,
      }],
    });
  }

  const parsed = replenishmentRequestSchema.safeParse(input);
  if (!parsed.success) {
    const duplicateTransitId = parsed.error.issues.some(
      (issue) => issue.message === DUPLICATE_TRANSIT_ID_MESSAGE,
    );
    if (duplicateTransitId) return blocked('DUPLICATE_IN_TRANSIT_ID');
    return result({
      status: 'BLOCKED',
      reasonCode: 'INPUT_INVALID',
      candidate: null,
      validationIssues: parsed.error.issues.slice(0, 50).map((issue) => ({
        path: issue.path.map(String).join('.'),
        code: issue.code,
        message: issue.message,
      })),
    });
  }

  const request = parsed.data;
  const forecast = request.demandForecast;
  if (forecast === null) {
    return blocked('DEMAND_MISSING');
  }

  const stock = request.inventory.stockBalance;
  const quantityInputs = [
    forecast.dailyDemand,
    stock.physicalOnHand,
    stock.availableToSell,
    stock.unavailable,
    stock.reserved,
    ...(request.policy === null ? [] : [request.policy.maximumStockCapacity]),
    ...request.inventory.inTransit
      .filter((line) => line.status === 'CONFIRMED')
      .map((line) => line.quantity),
  ];
  const expectedUnit = request.product.baseUnitCode;
  if (quantityInputs.some((quantity) => quantity.unitCode !== expectedUnit)) {
    return blocked('UNIT_MISMATCH');
  }

  const scale = Math.max(0, ...quantityInputs.map((quantity) => decimalScale(quantity.value)));
  if (decimalToScaledInteger(forecast.dailyDemand.value, scale) === 0n) {
    return result({
      status: 'NO_ACTION',
      reasonCode: 'NO_REPLENISHMENT_REQUIRED',
      candidate: null,
      validationIssues: [],
    });
  }

  const supplier = request.supplier;
  if (supplier === null) {
    return blocked('SUPPLIER_MISSING');
  }
  const policy = request.policy;
  if (policy === null) {
    return blocked('POLICY_MISSING');
  }

  const toScaled = (value: string): bigint => decimalToScaledInteger(value, scale);
  const demandPerDay = toScaled(forecast.dailyDemand.value);
  const leadTimeDays = BigInt(supplier.leadTimeDays);
  const safetyStockDays = BigInt(policy.safetyStockDays);
  const expectedLeadTimeDemand = demandPerDay * leadTimeDays;
  const safetyStockQuantity = demandPerDay * safetyStockDays;
  const targetStock = expectedLeadTimeDemand + safetyStockQuantity;

  const confirmedInTransit = request.inventory.inTransit.filter((line) => line.status === 'CONFIRMED');
  const allConfirmedInTransit = confirmedInTransit.reduce(
    (total, line) => total + toScaled(line.quantity.value),
    0n,
  );
  const leadTimeInbound = confirmedInTransit
    .filter((line) => line.arrivalDaysFromAsOf <= supplier.leadTimeDays)
    .reduce((total, line) => total + toScaled(line.quantity.value), 0n);
  const availableAtLeadTime = toScaled(stock.availableToSell.value) + leadTimeInbound;
  const rawSuggestedQuantity = maxBigInt(targetStock - availableAtLeadTime, 0n);
  const capacity = toScaled(policy.maximumStockCapacity.value);
  const currentPhysicalAndInbound = toScaled(stock.physicalOnHand.value) + allConfirmedInTransit;

  if (currentPhysicalAndInbound > capacity) {
    return blocked('CAPACITY_ALREADY_EXCEEDED');
  }

  if (rawSuggestedQuantity === 0n) {
    return result({
      status: 'NO_ACTION',
      reasonCode: 'NO_REPLENISHMENT_REQUIRED',
      candidate: null,
      validationIssues: [],
    });
  }

  const capacityHeadroom = capacity - currentPhysicalAndInbound;
  const suggestedQuantity = minBigInt(rawSuggestedQuantity, capacityHeadroom);
  if (suggestedQuantity === 0n) {
    return blocked('CAPACITY_EXHAUSTED');
  }

  const capacityLimited = suggestedQuantity < rawSuggestedQuantity;
  const unitCode = request.product.baseUnitCode;
  const transitEvidence = confirmedInTransit.flatMap((line) => line.evidenceIds);
  const evidenceIds = [...new Set([
    ...request.product.evidenceIds,
    ...forecast.evidenceIds,
    ...supplier.evidenceIds,
    ...policy.evidenceIds,
    ...request.inventory.evidenceIds,
    ...transitEvidence,
  ])];

  return result({
    status: capacityLimited ? 'CAPACITY_LIMITED' : 'CANDIDATE',
    reasonCode: capacityLimited ? 'CAPACITY_LIMITED' : null,
    candidate: {
      suggestedOrderQuantity: toQuantity(suggestedQuantity, scale, unitCode),
      leadTimeDays: supplier.leadTimeDays,
      safetyStockDays: policy.safetyStockDays,
      expectedLeadTimeDemand: toQuantity(expectedLeadTimeDemand, scale, unitCode),
      safetyStockQuantity: toQuantity(safetyStockQuantity, scale, unitCode),
      targetStock: toQuantity(targetStock, scale, unitCode),
      availableAtLeadTime: toQuantity(availableAtLeadTime, scale, unitCode),
      capacityHeadroom: toQuantity(capacityHeadroom, scale, unitCode),
      limitingFactors: capacityLimited ? ['MAXIMUM_STOCK_CAPACITY'] : [],
      evidenceIds,
      assumptions: [...outputAssumptions],
    },
    validationIssues: [],
  });
}

function findQuantityLimitIssue(input: unknown): { path: string; message: string } | null {
  if (!isRecord(input)) return null;
  const quantities: Array<{ path: string; value: unknown }> = [];
  const forecast = input.demandForecast;
  if (isRecord(forecast) && isRecord(forecast.dailyDemand)) {
    quantities.push({ path: 'demandForecast.dailyDemand', value: forecast.dailyDemand.value });
  }
  const policy = input.policy;
  if (isRecord(policy) && isRecord(policy.maximumStockCapacity)) {
    quantities.push({ path: 'policy.maximumStockCapacity', value: policy.maximumStockCapacity.value });
  }
  const inventory = input.inventory;
  if (isRecord(inventory)) {
    const balance = inventory.stockBalance;
    if (isRecord(balance)) {
      for (const field of ['physicalOnHand', 'unavailable', 'availableToSell', 'reserved']) {
        const quantity = balance[field];
        if (isRecord(quantity)) {
          quantities.push({ path: 'inventory.stockBalance.' + field, value: quantity.value });
        }
      }
    }
    if (Array.isArray(inventory.inTransit)) {
      inventory.inTransit.forEach((line, index) => {
        if (isRecord(line)) {
          quantities.push({
            path: 'inventory.inTransit.' + String(index) + '.quantity',
            value: isRecord(line.quantity) ? line.quantity.value : undefined,
          });
        }
      });
    }
  }

  for (const quantity of quantities) {
    if (typeof quantity.value !== 'string') continue;
    if (quantity.value.length > MAX_QUANTITY_DIGITS + 1) {
      return { path: quantity.path, message: 'Quantity exceeds the technical digit limit' };
    }
    if (!quantityDecimalPattern.test(quantity.value)) continue;
    const [whole = '', fraction = ''] = quantity.value.split('.');
    if (whole.length + fraction.length > MAX_QUANTITY_DIGITS) {
      return { path: quantity.path, message: 'Quantity exceeds the technical digit limit' };
    }
    if (fraction.length > MAX_QUANTITY_SCALE) {
      return { path: quantity.path, message: 'Quantity exceeds the technical scale limit' };
    }
  }
  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function blocked(reasonCode: z.infer<typeof replenishmentReasonCodeSchema>): ReplenishmentResult {
  return result({ status: 'BLOCKED', reasonCode, candidate: null, validationIssues: [] });
}

function result(
  value: Omit<ReplenishmentResult, 'algorithmVersion'>,
): ReplenishmentResult {
  return replenishmentResultSchema.parse({
    algorithmVersion: REPLENISHMENT_ALGORITHM_VERSION,
    ...value,
  });
}

function toQuantity(value: bigint, scale: number, unitCode: string): { value: string; unitCode: string } {
  return { value: scaledIntegerToDecimal(value, scale), unitCode };
}

function scaledIntegerToDecimal(value: bigint, scale: number): string {
  if (scale === 0) return value.toString();
  const digits = value.toString().padStart(scale + 1, '0');
  const whole = digits.slice(0, -scale);
  const fraction = digits.slice(-scale).replace(/0+$/, '');
  return fraction.length === 0 ? whole : whole + '.' + fraction;
}

function maxBigInt(left: bigint, right: bigint): bigint {
  return left > right ? left : right;
}

function minBigInt(left: bigint, right: bigint): bigint {
  return left < right ? left : right;
}
