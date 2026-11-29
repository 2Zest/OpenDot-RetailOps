import { z } from 'zod';
import type { PublicHistoryRepository } from '../application/ports/public-history-repository.js';
import type { RetailRepositoryPorts } from '../application/ports/retail-repositories.js';
import {
  assessSellability,
  asOfSchema,
  calculateMarkdownCandidates,
  markdownCalculationInputSchema,
  type AsOf,
  type Batch,
  type Evidence,
  type Product,
  type Policy,
} from '../domain/index.js';
import {
  estimateNormalizedDemand,
  demandEstimationMethodSchema,
} from '../domain/history/demand-estimation.js';
import { freshRetailNetRevision } from '../domain/history/fresh-retailnet-record.js';

const referenceArgument = z.string().trim().min(1).max(128);
const productParameters = z.object({ productId: referenceArgument }).strict();
const batchParameters = z.object({ batchId: referenceArgument }).strict();
const forecastParameters = z
  .object({
    storeId: z.number().int().safe().nonnegative(),
    skuId: z.number().int().safe().nonnegative(),
    method: demandEstimationMethodSchema.exclude([
      'HOURLY_AVAILABILITY_EXTRAPOLATION',
    ]),
    sourceWindow: z
      .object({ start: z.string().date(), end: z.string().date() })
      .strict(),
    targetWindow: z
      .object({ start: z.string().date(), end: z.string().date() })
      .strict(),
  })
  .strict();
const markdownParameters = z
  .object({
    batchId: referenceArgument,
    policyId: referenceArgument,
    policyRevision: referenceArgument,
  })
  .strict();

export type RetailOpsReadTool = {
  readonly name: string;
  readonly description: string;
  readonly parameters: z.ZodTypeAny;
  execute(
    input: unknown,
    options?: { readonly signal?: AbortSignal },
  ): Promise<unknown>;
};

export interface RetailOpsMarkdownSnapshotRequest {
  readonly batchId: string;
  readonly policyId: string;
  readonly policyRevision: string;
  readonly asOf: AsOf;
  readonly signal: AbortSignal;
}

/** Supplies a complete trusted snapshot. Model arguments never include prices, costs, policy values or quantities. */
export type RetailOpsMarkdownSnapshotResolver = (
  request: RetailOpsMarkdownSnapshotRequest,
) => unknown | Promise<unknown>;

export interface RetailOpsReadToolConfig {
  readonly repositories: RetailRepositoryPorts;
  readonly publicHistory: PublicHistoryRepository;
  /** Trusted business date/time supplied by the host, not by the model. */
  readonly asOf: () => AsOf;
  /** Store allowlist supplied by the host. Empty lists are rejected. */
  readonly allowedStoreIds: readonly number[];
  readonly canReadProduct: (product: Product) => boolean;
  readonly canReadBatch: (batch: Batch) => boolean;
  readonly canReadPolicy: (policy: Policy) => boolean;
  readonly maxEvidenceAgeDays?: number;
  readonly maxTargetWindowDays?: number;
  readonly markdownSnapshotResolver?: RetailOpsMarkdownSnapshotResolver;
  readonly markdownTimeoutMs?: number;
}

type StructuredErrorCode =
  | 'INVALID_ARGUMENTS'
  | 'NOT_FOUND'
  | 'OUT_OF_SCOPE'
  | 'DATA_SOURCE_UNAVAILABLE'
  | 'SOURCE_AMBIGUOUS'
  | 'DATA_INTEGRITY_ERROR'
  | 'TOOL_CANCELLED'
  | 'TOOL_TIMEOUT';

function failure(code: StructuredErrorCode, message: string) {
  return { status: 'REJECTED' as const, code, message };
}

function parseArgs<T>(schema: z.ZodType<T>, input: unknown): T | undefined {
  const parsed = schema.safeParse(input);
  return parsed.success ? parsed.data : undefined;
}

function trustedAsOf(config: RetailOpsReadToolConfig): AsOf {
  const parsed = asOfSchema.safeParse(config.asOf());
  if (!parsed.success)
    throw new TypeError('Host supplied an invalid trusted asOf value');
  return parsed.data;
}

function businessDate(asOf: AsOf): string {
  if (asOf.basis === 'DATE_ONLY') return asOf.value;
  return new Date(asOf.value).toISOString().slice(0, 10);
}

function daysBetween(start: string, end: string): number {
  return Math.floor(
    (Date.parse(end + 'T00:00:00.000Z') -
      Date.parse(start + 'T00:00:00.000Z')) /
      86_400_000,
  );
}

function evidenceAgeDays(evidence: Evidence, today: string): number | null {
  const observedDate =
    evidence.observedAt.length === 10
      ? evidence.observedAt
      : new Date(evidence.observedAt).toISOString().slice(0, 10);
  const age = daysBetween(observedDate, today);
  return age < 0 ? null : age;
}

function evidenceSummary(
  evidenceIds: readonly string[],
  repositories: RetailRepositoryPorts,
  today: string,
  maxEvidenceAgeDays: number,
) {
  const items = evidenceIds
    .map((id) => repositories.evidence.findById(id))
    .filter((item): item is Evidence => item !== undefined)
    .map((evidence) => {
      const ageDays = evidenceAgeDays(evidence, today);
      return {
        id: evidence.id,
        sourceKind: evidence.sourceKind,
        observedAt: evidence.observedAt,
        ageDays,
        freshness:
          ageDays === null
            ? ('FUTURE_OR_UNKNOWN' as const)
            : ageDays <= maxEvidenceAgeDays
              ? ('CURRENT' as const)
              : ('STALE' as const),
        ...(evidence.sourceKind === 'PUBLIC_HISTORICAL' ||
        evidence.sourceKind === 'LIVE_DEVICE'
          ? { sourceRevision: evidence.sourceRevision }
          : {}),
        ...(evidence.sourceKind === 'DERIVED'
          ? { methodVersion: evidence.methodVersion }
          : {}),
      };
    });
  return {
    status:
      items.length === evidenceIds.length
        ? ('AVAILABLE' as const)
        : ('MISSING_REFERENCE' as const),
    items,
  };
}

function validateTrustedConfig(config: RetailOpsReadToolConfig): void {
  if (
    typeof config.canReadProduct !== 'function' ||
    typeof config.canReadBatch !== 'function' ||
    typeof config.canReadPolicy !== 'function'
  ) {
    throw new TypeError(
      'RetailOps read tools require host product, batch and policy authorization callbacks',
    );
  }
  if (
    config.allowedStoreIds.length === 0 ||
    config.allowedStoreIds.some((id) => !Number.isSafeInteger(id) || id < 0) ||
    new Set(config.allowedStoreIds).size !== config.allowedStoreIds.length
  ) {
    throw new TypeError(
      'RetailOps read tools require a non-empty, unique store allowlist',
    );
  }
  const maxEvidenceAgeDays = config.maxEvidenceAgeDays ?? 7;
  const maxTargetWindowDays = config.maxTargetWindowDays ?? 31;
  const markdownTimeoutMs = config.markdownTimeoutMs ?? 3_000;
  if (
    !Number.isSafeInteger(maxEvidenceAgeDays) ||
    maxEvidenceAgeDays < 0 ||
    maxEvidenceAgeDays > 366 ||
    !Number.isSafeInteger(maxTargetWindowDays) ||
    maxTargetWindowDays < 1 ||
    maxTargetWindowDays > 366 ||
    !Number.isSafeInteger(markdownTimeoutMs) ||
    markdownTimeoutMs < 1 ||
    markdownTimeoutMs > 30_000
  ) {
    throw new TypeError('RetailOps read tool bounds are invalid');
  }
}

function canonicalJson(value: unknown): string {
  if (value === undefined) return 'undefined';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value))
    return '[' + value.map((entry) => canonicalJson(entry)).join(',') + ']';
  const record = value as Record<string, unknown>;
  return (
    '{' +
    Object.keys(record)
      .sort()
      .map((key) => JSON.stringify(key) + ':' + canonicalJson(record[key]))
      .join(',') +
    '}'
  );
}

function manifestSummary(manifest: {
  readonly dataset: string;
  readonly datasetRevision: string;
  readonly license: string;
  readonly sourceSplit: string;
  readonly sourcePath: string;
  readonly rowCount: number;
  readonly selectedStoreId: number;
  readonly selectedSkuCount: number;
  readonly firstDate: string;
  readonly lastDate: string;
  readonly snapshotJsonlSha256: string;
}) {
  return {
    dataset: manifest.dataset,
    datasetRevision: manifest.datasetRevision,
    license: manifest.license,
    sourceSplit: manifest.sourceSplit,
    sourcePath: manifest.sourcePath,
    rowCount: manifest.rowCount,
    selectedStoreId: manifest.selectedStoreId,
    selectedSkuCount: manifest.selectedSkuCount,
    sourceDateRange: { start: manifest.firstDate, end: manifest.lastDate },
    snapshotJsonlSha256: manifest.snapshotJsonlSha256,
  };
}

export function createRetailOpsReadTools(
  config: RetailOpsReadToolConfig,
): readonly RetailOpsReadTool[] {
  validateTrustedConfig(config);
  const allowedStoreIds = new Set(config.allowedStoreIds);
  const maxEvidenceAgeDays = config.maxEvidenceAgeDays ?? 7;
  const maxTargetWindowDays = config.maxTargetWindowDays ?? 31;
  const markdownTimeoutMs = config.markdownTimeoutMs ?? 3_000;

  const getProduct: RetailOpsReadTool = {
    name: 'retailops_get_product',
    description:
      'Read one server-authorized product by ID, with Evidence source and observation-age metadata.',
    parameters: productParameters,
    async execute(input, options) {
      const args = parseArgs(productParameters, input);
      if (!args)
        return failure(
          'INVALID_ARGUMENTS',
          'productId must be a non-empty reference of at most 128 characters.',
        );
      if (options?.signal?.aborted)
        return failure(
          'TOOL_CANCELLED',
          'The read was cancelled before execution.',
        );
      try {
        const product = config.repositories.products.findById(args.productId);
        if (!product || !config.canReadProduct(product))
          return failure(
            'NOT_FOUND',
            'The requested product does not exist in the authorized scope.',
          );
        const provenance = evidenceSummary(
          product.evidenceIds,
          config.repositories,
          businessDate(trustedAsOf(config)),
          maxEvidenceAgeDays,
        );
        if (provenance.status !== 'AVAILABLE')
          return failure(
            'DATA_INTEGRITY_ERROR',
            'A product Evidence reference is missing.',
          );
        return {
          status: 'FOUND',
          product: publicProduct(product),
          provenance,
          freshnessRule: {
            basis: 'evidence.observedAt',
            maxAgeDays: maxEvidenceAgeDays,
          },
        };
      } catch {
        return failure(
          'DATA_INTEGRITY_ERROR',
          'The product or its Evidence could not be validated.',
        );
      }
    },
  };

  const getBatch: RetailOpsReadTool = {
    name: 'retailops_get_batch',
    description:
      'Read one server-authorized batch and inventory balance, with expiry/quality assessment and Evidence age.',
    parameters: batchParameters,
    async execute(input, options) {
      const args = parseArgs(batchParameters, input);
      if (!args)
        return failure(
          'INVALID_ARGUMENTS',
          'batchId must be a non-empty reference of at most 128 characters.',
        );
      if (options?.signal?.aborted)
        return failure(
          'TOOL_CANCELLED',
          'The read was cancelled before execution.',
        );
      try {
        const batch = config.repositories.batches.findById(args.batchId);
        if (!batch || !config.canReadBatch(batch))
          return failure(
            'NOT_FOUND',
            'The requested batch does not exist in the authorized scope.',
          );
        const product = config.repositories.products.findById(batch.productId);
        if (!product)
          return failure(
            'DATA_INTEGRITY_ERROR',
            'The batch refers to a missing product.',
          );
        if (!config.canReadProduct(product))
          return failure(
            'NOT_FOUND',
            'The requested batch does not exist in the authorized scope.',
          );
        const now = trustedAsOf(config);
        const today = businessDate(now);
        const batchEvidence = evidenceSummary(
          batch.evidenceIds,
          config.repositories,
          today,
          maxEvidenceAgeDays,
        );
        const productEvidence = evidenceSummary(
          product.evidenceIds,
          config.repositories,
          today,
          maxEvidenceAgeDays,
        );
        if (
          batchEvidence.status !== 'AVAILABLE' ||
          productEvidence.status !== 'AVAILABLE'
        ) {
          return failure(
            'DATA_INTEGRITY_ERROR',
            'A batch or product Evidence reference is missing.',
          );
        }
        return {
          status: 'FOUND',
          product: publicProduct(product),
          batch: publicBatch(batch),
          sellability: assessSellability({
            expiry: batch.expiry,
            asOf: now,
            qualityStatus: batch.qualityStatus,
          }),
          provenance: { batch: batchEvidence, product: productEvidence },
          freshnessRule: {
            basis: 'evidence.observedAt',
            maxAgeDays: maxEvidenceAgeDays,
          },
        };
      } catch {
        return failure(
          'DATA_INTEGRITY_ERROR',
          'The batch, product or Evidence could not be validated.',
        );
      }
    },
  };

  const estimateDemand: RetailOpsReadTool = {
    name: 'retailops_estimate_demand',
    description:
      'Estimate a bounded FreshRetailNet training-window mean. Values are provider-normalized sale amounts, not physical quantities.',
    parameters: forecastParameters,
    async execute(input, options) {
      const args = parseArgs(forecastParameters, input);
      if (!args)
        return failure(
          'INVALID_ARGUMENTS',
          'Forecast arguments are invalid or exceed the declared schema.',
        );
      if (options?.signal?.aborted)
        return failure(
          'TOOL_CANCELLED',
          'The read was cancelled before execution.',
        );
      if (!allowedStoreIds.has(args.storeId))
        return failure(
          'OUT_OF_SCOPE',
          'The requested store is outside the configured read scope.',
        );
      let asOfDate: string;
      try {
        asOfDate = businessDate(trustedAsOf(config));
      } catch {
        return failure(
          'DATA_INTEGRITY_ERROR',
          'The host supplied an invalid trusted business date.',
        );
      }
      if (
        args.sourceWindow.start > args.sourceWindow.end ||
        daysBetween(args.sourceWindow.start, args.sourceWindow.end) > 365 ||
        args.sourceWindow.end > asOfDate ||
        args.targetWindow.start <= asOfDate ||
        args.targetWindow.start > args.targetWindow.end ||
        daysBetween(args.targetWindow.start, args.targetWindow.end) + 1 >
          maxTargetWindowDays
      ) {
        return failure(
          'INVALID_ARGUMENTS',
          'The source/target date window is unordered or exceeds the configured bound.',
        );
      }
      try {
        const rows = config.publicHistory.find({
          datasetRevision: freshRetailNetRevision,
          sourceSplit: 'train',
          storeId: args.storeId,
          productId: args.skuId,
          fromDate: args.sourceWindow.start,
          throughDate: args.sourceWindow.end,
        });
        const manifests = new Map<
          string,
          (typeof rows)[number]['importManifests'][number]
        >();
        for (const row of rows)
          for (const manifest of row.importManifests) {
            const key = [
              manifest.datasetRevision,
              manifest.sourceSplit,
              manifest.selectedStoreId,
              manifest.snapshotJsonlSha256,
            ].join(':');
            manifests.set(key, manifest);
          }
        const matching = [...manifests.values()].filter(
          (manifest) =>
            manifest.datasetRevision === freshRetailNetRevision &&
            manifest.sourceSplit === 'train' &&
            manifest.selectedStoreId === args.storeId &&
            manifest.firstDate <= args.sourceWindow.start &&
            manifest.lastDate >= args.sourceWindow.end,
        );
        const uniqueDigests = new Map(
          matching.map((manifest) => [manifest.snapshotJsonlSha256, manifest]),
        );
        if (uniqueDigests.size === 0)
          return failure(
            'DATA_SOURCE_UNAVAILABLE',
            'No verified training manifest covers the declared source window.',
          );
        if (uniqueDigests.size > 1)
          return failure(
            'SOURCE_AMBIGUOUS',
            'Multiple verified training snapshots cover this source window.',
          );
        const manifest = [...uniqueDigests.values()][0]!;
        const estimate = estimateNormalizedDemand({
          method: args.method,
          records: rows.map((row) => row.record),
          datasetRevision: freshRetailNetRevision,
          sourceSplit: 'train',
          sourceSha256: manifest.snapshotJsonlSha256,
          storeId: args.storeId,
          skuId: args.skuId,
          sourceWindow: args.sourceWindow,
          asOf: asOfDate,
          targetWindow: args.targetWindow,
        });
        return {
          status: 'COMPLETED',
          estimate,
          provenance: {
            manifest: manifestSummary(manifest),
            selectedInputRowCount: rows.length,
            selectedInputWindow: args.sourceWindow,
            digestMeaning:
              'Full imported fixed-snapshot JSONL digest; selected records are the requested subset and are not independently rehashed by the estimator.',
            historyEndAgeDays: Math.max(
              0,
              daysBetween(manifest.lastDate, asOfDate),
            ),
          },
        };
      } catch {
        return failure(
          'DATA_INTEGRITY_ERROR',
          'The requested history or its import provenance failed validation.',
        );
      }
    },
  };

  const measureMarkdown: RetailOpsReadTool = {
    name: 'retailops_measure_markdown',
    description:
      'Return a markdown proposal from a server-built snapshot. The model cannot supply prices, costs, policy thresholds or quantities; this tool never executes price changes.',
    parameters: markdownParameters,
    async execute(input, options) {
      const args = parseArgs(markdownParameters, input);
      if (!args)
        return failure(
          'INVALID_ARGUMENTS',
          'Markdown proposal arguments are invalid.',
        );
      if (options?.signal?.aborted)
        return failure(
          'TOOL_CANCELLED',
          'The calculation was cancelled before execution.',
        );
      const resolver = config.markdownSnapshotResolver;
      if (!resolver)
        return failure(
          'DATA_SOURCE_UNAVAILABLE',
          'Trusted price/cost/scenario sources are not configured; no model-supplied values are accepted.',
        );
      let batch: Batch | undefined;
      let policy: Policy | undefined;
      try {
        batch = config.repositories.batches.findById(args.batchId);
        if (!batch || !config.canReadBatch(batch))
          return failure(
            'NOT_FOUND',
            'The requested batch does not exist in the authorized scope.',
          );
        const product = config.repositories.products.findById(batch.productId);
        if (!product)
          return failure(
            'DATA_INTEGRITY_ERROR',
            'The batch refers to a missing product.',
          );
        if (!config.canReadProduct(product))
          return failure(
            'NOT_FOUND',
            'The requested batch does not exist in the authorized scope.',
          );
        policy = config.repositories.policies.findByIdAndRevision(
          args.policyId,
          args.policyRevision,
        );
        if (!policy || !config.canReadPolicy(policy))
          return failure(
            'NOT_FOUND',
            'The exact policy revision does not exist in the authorized scope.',
          );
      } catch {
        return failure(
          'DATA_INTEGRITY_ERROR',
          'The batch, product or policy could not be validated.',
        );
      }
      let calculationAsOf: AsOf;
      try {
        calculationAsOf = trustedAsOf(config);
      } catch {
        return failure(
          'DATA_INTEGRITY_ERROR',
          'The host supplied an invalid trusted asOf value.',
        );
      }
      const controller = new AbortController();
      const abortFromCaller = () => controller.abort();
      options?.signal?.addEventListener('abort', abortFromCaller, {
        once: true,
      });
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const timeout = new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            controller.abort();
            reject(new ToolTimeoutError());
          }, markdownTimeoutMs);
        });
        const snapshot = await Promise.race([
          Promise.resolve(
            resolver({
              batchId: batch.id,
              policyId: policy.id,
              policyRevision: policy.revision,
              asOf: calculationAsOf,
              signal: controller.signal,
            }),
          ),
          timeout,
        ]);
        if (options?.signal?.aborted)
          return failure('TOOL_CANCELLED', 'The calculation was cancelled.');
        if (controller.signal.aborted)
          return failure(
            'TOOL_TIMEOUT',
            'The trusted snapshot resolver exceeded its time bound.',
          );
        const validated = markdownCalculationInputSchema.safeParse(snapshot);
        if (
          !validated.success ||
          canonicalJson(validated.data.batch) !== canonicalJson(batch) ||
          canonicalJson(validated.data.policy) !== canonicalJson(policy) ||
          canonicalJson(validated.data.asOf) !== canonicalJson(calculationAsOf)
        ) {
          return failure(
            'DATA_SOURCE_UNAVAILABLE',
            'The trusted snapshot is incomplete or does not match the requested batch and policy revision.',
          );
        }
        const calculationSources = [
          validated.data.scenario.source,
          validated.data.inputSnapshot.source,
          validated.data.basePrice.source,
          validated.data.unitCost.source,
          validated.data.discountPolicy.source,
          validated.data.discountList.source,
          validated.data.marginConstraint.kind === 'MIN_CONTRIBUTION_PER_UNIT'
            ? validated.data.marginConstraint.minimumContribution.source
            : validated.data.marginConstraint.source,
          ...validated.data.discountList.candidates.flatMap((candidate) => [
            candidate.demandSource,
            candidate.lossSource,
          ]),
        ];
        const entityEvidence = [...batch.evidenceIds, ...policy.evidenceIds]
          .map((id) => config.repositories.evidence.findById(id))
          .filter((evidence): evidence is Evidence => evidence !== undefined);
        const sourceKinds = [
          ...new Set([
            ...calculationSources.map((source) => source.sourceKind),
            ...entityEvidence.map((evidence) => evidence.sourceKind),
          ]),
        ];
        return {
          status: 'PROPOSAL',
          dataClassification:
            sourceKinds.length > 0 &&
            sourceKinds.every((sourceKind) => sourceKind === 'SIMULATED')
              ? ('SIMULATED' as const)
              : ('MIXED_OR_NON_SIMULATED' as const),
          sourceKinds,
          formulaVersion: 'retailops.markdown-calculation/0.1.0-proposal',
          result: calculateMarkdownCandidates(validated.data),
          businessApproval: 'REQUIRED',
          executionAuthority: 'NONE',
        };
      } catch (error) {
        return error instanceof ToolTimeoutError
          ? failure(
              'TOOL_TIMEOUT',
              'The trusted snapshot resolver exceeded its time bound.',
            )
          : failure(
              'DATA_INTEGRITY_ERROR',
              'The trusted markdown snapshot could not be validated.',
            );
      } finally {
        if (timer) clearTimeout(timer);
        options?.signal?.removeEventListener('abort', abortFromCaller);
      }
    },
  };

  return [getProduct, getBatch, estimateDemand, measureMarkdown];
}

function publicProduct(product: Product) {
  return {
    id: product.id,
    contractVersion: product.contractVersion,
    baseUnitCode: product.baseUnitCode,
    evidenceIds: product.evidenceIds,
  };
}

function publicBatch(batch: Batch) {
  return {
    id: batch.id,
    productId: batch.productId,
    contractVersion: batch.contractVersion,
    expiry: batch.expiry,
    qualityStatus: batch.qualityStatus,
    stockBalance: batch.stockBalance,
    evidenceIds: batch.evidenceIds,
  };
}

class ToolTimeoutError extends Error {}
