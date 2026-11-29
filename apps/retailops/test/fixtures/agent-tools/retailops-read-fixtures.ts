import type {
  Evidence,
  Product,
  Batch,
  Policy,
} from '../../../src/domain/index.js';
import {
  freshRetailNetRevision,
  freshRetailNetDataset,
  freshRetailNetLicense,
} from '../../../src/domain/history/fresh-retailnet-record.js';
export const fixtureEvidence: Evidence = {
  contractVersion: '0.3.0',
  id: 'evidence-fixture-product',
  snapshotId: 'snapshot-fixture',
  locator: 'fixture/source-record',
  observedAt: '2026-11-28T12:00:00Z',
  sourceKind: 'LIVE_DEVICE',
  deviceRef: 'fixture-device',
  sourceRevision: 'fixture-r1',
};
export const fixtureProduct: Product = {
  contractVersion: '0.3.0',
  id: 'product-fixture-1',
  baseUnitCode: 'EACH',
  evidenceIds: [fixtureEvidence.id],
};
export const fixtureBatch: Batch = {
  contractVersion: '0.3.0',
  id: 'batch-fixture-1',
  productId: fixtureProduct.id,
  expiry: { basis: 'DATE_ONLY', value: '2026-12-31', timeZone: 'UTC' },
  qualityStatus: 'PASS',
  stockBalance: {
    physicalOnHand: { value: '8', unitCode: 'EACH' },
    unavailable: { value: '1', unitCode: 'EACH' },
    availableToSell: { value: '6', unitCode: 'EACH' },
    reserved: { value: '1', unitCode: 'EACH' },
  },
  evidenceIds: [fixtureEvidence.id],
};
export const fixturePolicy: Policy = {
  contractVersion: '0.3.0',
  id: 'policy-fixture-1',
  revision: 'policy-r1',
  evidenceIds: [fixtureEvidence.id],
};
export function freshHistoryRecord(
  date: string,
  saleAmount: number,
  split: 'train' | 'eval' = 'train',
) {
  return {
    contractVersion: '0.3.0' as const,
    dataset: freshRetailNetDataset,
    datasetRevision: freshRetailNetRevision,
    license: freshRetailNetLicense,
    sourceSplit: split,
    source: {
      city_id: 1,
      store_id: 7,
      management_group_id: 1,
      first_category_id: 1,
      second_category_id: 1,
      third_category_id: 1,
      product_id: 42,
      dt: date,
      sale_amount: saleAmount,
      hours_sale: Array.from({ length: 24 }, () => 0),
      stock_hour6_22_cnt: 0,
      hours_stock_status: Array.from({ length: 24 }, () => 0 as const),
      discount: 0,
      holiday_flag: 0,
      activity_flag: 0,
      precpt: 0,
      avg_temperature: 20,
      avg_humidity: 50,
      avg_wind_level: 1,
    },
  };
}
export const fixtureManifest = {
  contractVersion: '0.3.0',
  dataset: freshRetailNetDataset,
  datasetRevision: freshRetailNetRevision,
  license: freshRetailNetLicense,
  sourceSplit: 'train',
  sourcePath: 'data/train.parquet',
  sourceBytes: 1,
  sourceLfsObjectSha256: 'a'.repeat(64),
  sourceResponseBodySha256: 'a'.repeat(64),
  sourceLocalFileSha256: 'a'.repeat(64),
  rowCount: 2,
  selectedStoreId: 7,
  selectedSkuCount: 1,
  firstDate: '2026-11-26',
  lastDate: '2026-11-29',
  snapshotJsonlSha256: 'b'.repeat(64),
};
export const asOf = {
  basis: 'DATE_ONLY' as const,
  value: '2026-11-29',
  timeZone: 'UTC',
};
