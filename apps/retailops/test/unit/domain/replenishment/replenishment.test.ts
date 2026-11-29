import { describe, expect, it } from 'vitest';
import { calculateReplenishment } from '../../../../src/domain/replenishment/replenishment.js';

const q = (value: string, unitCode = 'each') => ({ value, unitCode });

function request() {
  return {
    product: {
      contractVersion: '0.3.0',
      id: 'sku:apple',
      baseUnitCode: 'each',
      evidenceIds: ['product:fixture'],
    },
    demandForecast: {
      dailyDemand: q('2'),
      valueMeaning: 'PHYSICAL_UNIT_DEMAND_PER_DAY',
      sourceKind: 'SIMULATED',
      evidenceIds: ['forecast:fixture'],
    },
    supplier: {
      id: 'supplier:fixture',
      leadTimeDays: 3,
      evidenceIds: ['supplier:fixture'],
    },
    policy: {
      contractVersion: '0.3.0',
      id: 'policy:fixture',
      revision: 'policy:fixture-r1',
      safetyStockDays: 2,
      maximumStockCapacity: q('20'),
      evidenceIds: ['policy:fixture'],
    },
    inventory: {
      stockBalance: {
        physicalOnHand: q('5'),
        unavailable: q('1'),
        availableToSell: q('3'),
        reserved: q('1'),
      },
      inTransit: [
        {
          id: 'transit:arrives-before-lead-time',
          quantity: q('2'),
          arrivalDaysFromAsOf: 2,
          status: 'CONFIRMED',
          evidenceIds: ['transit:early'],
        },
        {
          id: 'transit:arrives-after-lead-time',
          quantity: q('5'),
          arrivalDaysFromAsOf: 5,
          status: 'CONFIRMED',
          evidenceIds: ['transit:late'],
        },
      ],
      evidenceIds: ['inventory:fixture'],
    },
  };
}

describe('calculateReplenishment', () => {
  it('uses a hand-calculated lead-time target, safety stock, transit and capacity', () => {
    const result = calculateReplenishment(request());

    expect(result.status).toBe('CANDIDATE');
    expect(result.candidate).toMatchObject({
      expectedLeadTimeDemand: q('6'),
      safetyStockQuantity: q('4'),
      targetStock: q('10'),
      availableAtLeadTime: q('5'),
      capacityHeadroom: q('8'),
      suggestedOrderQuantity: q('5'),
      leadTimeDays: 3,
      safetyStockDays: 2,
      limitingFactors: [],
    });
    expect(result.candidate?.evidenceIds).toEqual(expect.arrayContaining([
      'product:fixture',
      'forecast:fixture',
      'supplier:fixture',
      'policy:fixture',
      'inventory:fixture',
      'transit:early',
      'transit:late',
    ]));
  });

  it('preserves exact decimal quantities without floating-point rounding', () => {
    const input = request();
    input.demandForecast.dailyDemand = q('0.25');
    input.inventory.stockBalance.physicalOnHand = q('0.5');
    input.inventory.stockBalance.unavailable = q('0.1');
    input.inventory.stockBalance.availableToSell = q('0.3');
    input.inventory.stockBalance.reserved = q('0.1');
    input.inventory.inTransit[0]!.quantity = q('0.2');
    input.inventory.inTransit[1]!.quantity = q('0.5');

    const result = calculateReplenishment(input);

    expect(result.status).toBe('CANDIDATE');
    expect(result.candidate).toMatchObject({
      expectedLeadTimeDemand: q('0.75'),
      safetyStockQuantity: q('0.5'),
      targetStock: q('1.25'),
      availableAtLeadTime: q('0.5'),
      capacityHeadroom: q('18.8'),
      suggestedOrderQuantity: q('0.75'),
    });
  });

  it('does not count unconfirmed transit as supply or capacity', () => {
    const input = request();
    input.inventory.inTransit.push({
      id: 'transit:unconfirmed',
      quantity: q('9'),
      arrivalDaysFromAsOf: 1,
      status: 'UNCONFIRMED',
      evidenceIds: ['transit:unconfirmed'],
    });
    const result = calculateReplenishment(input);

    expect(result.status).toBe('CANDIDATE');
    expect(result.candidate?.suggestedOrderQuantity).toEqual(q('5'));
    expect(result.candidate?.capacityHeadroom).toEqual(q('8'));
  });

  it('blocks duplicate in-transit record IDs before producing a candidate', () => {
    const input = request();
    input.inventory.inTransit[1]!.id = input.inventory.inTransit[0]!.id;

    expect(calculateReplenishment(input)).toMatchObject({
      status: 'BLOCKED',
      reasonCode: 'DUPLICATE_IN_TRANSIT_ID',
      candidate: null,
    });
  });

  it('rejects overlong quantity strings before stock conservation or BigInt work', () => {
    const input = request();
    input.demandForecast.dailyDemand = q('9'.repeat(10_000));

    expect(calculateReplenishment(input)).toMatchObject({
      status: 'BLOCKED',
      reasonCode: 'INPUT_INVALID',
      candidate: null,
      validationIssues: [expect.objectContaining({ path: 'demandForecast.dailyDemand' })],
    });
  });

  it('rejects malformed decimal quantities and precision above the 18-place limit', () => {
    const malformed = request();
    malformed.demandForecast.dailyDemand = q('1e3');
    expect(calculateReplenishment(malformed)).toMatchObject({
      status: 'BLOCKED',
      reasonCode: 'INPUT_INVALID',
      candidate: null,
    });

    const overPrecision = request();
    overPrecision.demandForecast.dailyDemand = q('0.' + '1'.repeat(19));
    expect(calculateReplenishment(overPrecision)).toMatchObject({
      status: 'BLOCKED',
      reasonCode: 'INPUT_INVALID',
      candidate: null,
      validationIssues: [expect.objectContaining({ path: 'demandForecast.dailyDemand' })],
    });
  });

  it('returns NO_ACTION for zero demand without inventing an order', () => {
    const input = request();
    const result = calculateReplenishment({
      ...input,
      demandForecast: { ...input.demandForecast, dailyDemand: q('0') },
      supplier: null,
      policy: null,
    });

    expect(result).toMatchObject({
      status: 'NO_ACTION',
      reasonCode: 'NO_REPLENISHMENT_REQUIRED',
      candidate: null,
    });
  });

  it('blocks when reliable demand or policy is missing', () => {
    const input = request();

    expect(calculateReplenishment({ ...input, demandForecast: null })).toMatchObject({
      status: 'BLOCKED',
      reasonCode: 'DEMAND_MISSING',
      candidate: null,
    });
    expect(calculateReplenishment({ ...input, policy: null })).toMatchObject({
      status: 'BLOCKED',
      reasonCode: 'POLICY_MISSING',
      candidate: null,
    });
  });

  it('blocks positive demand when the supplier is missing', () => {
    const input = request();

    expect(calculateReplenishment({ ...input, supplier: null })).toMatchObject({
      status: 'BLOCKED',
      reasonCode: 'SUPPLIER_MISSING',
      candidate: null,
    });
  });

  it('rejects a normalized sales estimate as physical-unit demand', () => {
    const input = request();

    expect(calculateReplenishment({
      ...input,
      demandForecast: {
        value: 0.52,
        valueMeaning: 'PROVIDER_NORMALIZED_SALE_AMOUNT',
        sourceKind: 'DERIVED',
        evidenceIds: ['forecast:normalized'],
      },
    })).toMatchObject({
      status: 'BLOCKED',
      reasonCode: 'INPUT_INVALID',
      candidate: null,
    });
  });

  it('blocks mismatched physical units', () => {
    const input = request();
    input.demandForecast.dailyDemand = q('2', 'kg');

    expect(calculateReplenishment(input)).toMatchObject({
      status: 'BLOCKED',
      reasonCode: 'UNIT_MISMATCH',
      candidate: null,
    });
  });

  it('returns no candidate for negative quantities or invalid lead time', () => {
    const negativeQuantity = request();
    negativeQuantity.demandForecast.dailyDemand = q('-1');
    expect(calculateReplenishment(negativeQuantity)).toMatchObject({
      status: 'BLOCKED',
      reasonCode: 'INPUT_INVALID',
      candidate: null,
    });

    const negativeLeadTime = request();
    negativeLeadTime.supplier.leadTimeDays = -1;
    expect(calculateReplenishment(negativeLeadTime)).toMatchObject({
      status: 'BLOCKED',
      reasonCode: 'INPUT_INVALID',
      candidate: null,
    });
  });

  it('caps the proposed quantity and discloses the capacity limit', () => {
    const input = request();
    input.policy.maximumStockCapacity = q('14');
    const result = calculateReplenishment(input);

    expect(result.status).toBe('CAPACITY_LIMITED');
    expect(result.reasonCode).toBe('CAPACITY_LIMITED');
    expect(result.candidate).toMatchObject({
      suggestedOrderQuantity: q('2'),
      capacityHeadroom: q('2'),
      limitingFactors: ['MAXIMUM_STOCK_CAPACITY'],
    });
  });

  it('blocks when current stock and confirmed inbound already exceed capacity', () => {
    const input = request();
    input.policy.maximumStockCapacity = q('11');

    expect(calculateReplenishment(input)).toMatchObject({
      status: 'BLOCKED',
      reasonCode: 'CAPACITY_ALREADY_EXCEEDED',
      candidate: null,
    });
  });

  it('returns no candidate when capacity is exhausted', () => {
    const input = request();
    input.policy.maximumStockCapacity = q('12');

    expect(calculateReplenishment(input)).toMatchObject({
      status: 'BLOCKED',
      reasonCode: 'CAPACITY_EXHAUSTED',
      candidate: null,
    });
  });
});
