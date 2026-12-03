import { createHash } from 'node:crypto';

export const RETAILOPS_ANALYSIS_MODE = 'retailops_analysis_v1' as const;
export type RetailOpsAnalysisBudgetNamespace = 'retail-06' | 'retail-06-r24';

export type RetailOpsAnalysisScope = {
  readonly storeId: number;
  readonly skuId: number;
  readonly productId: string;
  readonly batchId: string;
  readonly policyId: string;
  readonly policyRevision: string;
};

export type RetailOpsAnalysisConfig = {
  readonly mode: typeof RETAILOPS_ANALYSIS_MODE;
  readonly budgetNamespace: RetailOpsAnalysisBudgetNamespace;
  /** First stable scope for legacy callers; submit binds the selected current Batch to its exact scope. */
  readonly scope: RetailOpsAnalysisScope;
  /** Frozen allowlist for all scenarios in this isolated instance. */
  readonly scopes: readonly RetailOpsAnalysisScope[];
  readonly providerId: string;
  readonly modelId: string;
  readonly api: string;
  readonly baseUrl: string;
  /** Runtime identity includes the complete frozen scenario allowlist. */
  readonly fingerprint: string;
  /** Budget identity is provider/instance scoped, so changing scenario never creates a fresh ledger. */
  readonly budgetFingerprint: string;
};

function required(env: NodeJS.ProcessEnv, key: string): string {
  const value = env[key];
  if (!value || value.trim() !== value || value.length > 512)
    throw new Error('RetailOps analysis configuration incomplete: ' + key);
  return value;
}

function parseScope(value: unknown): RetailOpsAnalysisScope | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const scope = value as Record<string, unknown>;
  const expectedKeys = ['batchId', 'policyId', 'policyRevision', 'productId', 'skuId', 'storeId'];
  if (Object.keys(scope).sort().join(',') !== expectedKeys.join(',')
    || !Number.isSafeInteger(scope.storeId) || (scope.storeId as number) < 0
    || !Number.isSafeInteger(scope.skuId) || (scope.skuId as number) < 0
    || ['productId', 'batchId', 'policyId', 'policyRevision'].some((key) =>
      typeof scope[key] !== 'string' || !(scope[key] as string).trim()
        || (scope[key] as string).trim() !== scope[key] || (scope[key] as string).length > 128))
    return undefined;
  return scope as unknown as RetailOpsAnalysisScope;
}

export function retailOpsAnalysisConfig(
  env: NodeJS.ProcessEnv = process.env,
  platform = process.platform,
): RetailOpsAnalysisConfig | undefined {
  const mode = env.MINICLAW_RETAILOPS_ANALYSIS_MODE;
  const requestedBudgetNamespace = env.MINICLAW_RETAILOPS_ANALYSIS_BUDGET_NAMESPACE;
  if (mode === undefined || mode === 'false') {
    if (requestedBudgetNamespace !== undefined)
      throw new Error('RetailOps budget namespace requires analysis mode');
    return undefined;
  }
  if (mode !== 'true') throw new Error('RetailOps analysis mode configuration rejected');
  if (requestedBudgetNamespace !== undefined && requestedBudgetNamespace !== 'retail-06-r24')
    throw new Error('RetailOps analysis budget namespace configuration rejected');
  const budgetNamespace: RetailOpsAnalysisBudgetNamespace = requestedBudgetNamespace === 'retail-06-r24'
    ? 'retail-06-r24'
    : 'retail-06';
  if (platform !== 'linux' || env.MINICLAW_DURABLE_RUNTIME?.trim().toLowerCase() !== 'true')
    throw new Error('RetailOps analysis mode requires Linux Node Durable');

  const scopeRaw = env.MINICLAW_RETAILOPS_ANALYSIS_SCOPE;
  const scopesRaw = env.MINICLAW_RETAILOPS_ANALYSIS_SCOPES;
  if (scopeRaw !== undefined && scopesRaw !== undefined)
    throw new Error('RetailOps analysis scope configuration is ambiguous');
  let scopes: RetailOpsAnalysisScope[];
  try {
    if (scopesRaw !== undefined) {
      if (!scopesRaw || scopesRaw.length > 8192)
        throw new Error('RetailOps analysis scope configuration rejected');
      const decoded: unknown = JSON.parse(scopesRaw);
      if (!Array.isArray(decoded) || decoded.length < 1 || decoded.length > 8)
        throw new Error('RetailOps analysis scope configuration rejected');
      const parsed = decoded.map(parseScope);
      if (parsed.some((item) => item === undefined))
        throw new Error('RetailOps analysis scope configuration rejected');
      scopes = parsed as RetailOpsAnalysisScope[];
    } else {
      if (!scopeRaw || scopeRaw.trim() !== scopeRaw || scopeRaw.length > 4096)
        throw new Error('RetailOps analysis scope configuration rejected');
      const scope = parseScope(JSON.parse(scopeRaw));
      if (!scope) throw new Error('RetailOps analysis scope configuration rejected');
      scopes = [scope];
    }
  } catch {
    throw new Error('RetailOps analysis scope configuration rejected');
  }

  scopes.sort((left, right) => left.batchId.localeCompare(right.batchId));
  const first = scopes[0]!;
  if (new Set(scopes.map((scope) => scope.batchId)).size !== scopes.length
    || scopes.some((scope) =>
      scope.storeId !== first.storeId || scope.skuId !== first.skuId
      || scope.productId !== first.productId || scope.policyId !== first.policyId
      || scope.policyRevision !== first.policyRevision))
    throw new Error('RetailOps analysis scenarios must share one Store/SKU/Product/Policy and unique Batches');

  const readStores = required(env, 'MINICLAW_RETAILOPS_READ_STORE_IDS')
    .split(',').map((value) => Number(value.trim()));
  if (readStores.length !== 1 || readStores[0] !== first.storeId)
    throw new Error('RetailOps analysis store allowlist mismatch');

  const providerId = required(env, 'MINICLAW_RETAILOPS_ANALYSIS_PROVIDER_ID');
  const modelId = required(env, 'MINICLAW_RETAILOPS_ANALYSIS_MODEL_ID');
  const api = required(env, 'MINICLAW_RETAILOPS_ANALYSIS_API');
  const baseUrl = required(env, 'MINICLAW_RETAILOPS_ANALYSIS_BASE_URL');
  if (env.NODE_ENV !== 'test') {
    const endpoint = new URL(baseUrl);
    if (api !== 'anthropic-messages' || endpoint.protocol !== 'https:'
      || endpoint.hostname !== 'api.deepseek.com' || endpoint.port !== ''
      || endpoint.pathname.replace(/\/$/u, '') !== '/anthropic'
      || modelId !== 'deepseek-flash')
      throw new Error('RetailOps analysis requires the pinned DeepSeek Anthropic Provider');
  }
  const fingerprintPayload = scopes.length === 1
    ? { mode, scope: first, providerId, modelId, api, baseUrl, storeAllowlist: readStores }
    : { mode, scopes, providerId, modelId, api, baseUrl, storeAllowlist: readStores };
  const fingerprint = createHash('sha256').update(JSON.stringify(fingerprintPayload), 'utf8').digest('hex');
  const budgetFingerprint = createHash('sha256').update(JSON.stringify({
    namespace: budgetNamespace,
    providerId,
    modelId,
    api,
    baseUrl,
  }), 'utf8').digest('hex');
  return {
    mode: RETAILOPS_ANALYSIS_MODE,
    budgetNamespace,
    scope: first,
    scopes,
    providerId,
    modelId,
    api,
    baseUrl,
    fingerprint,
    budgetFingerprint,
  };
}


export function assertRetailOpsAnalysisTool(tool: string): void {
  if (![
    'retailops_get_product',
    'retailops_get_batch',
    'retailops_estimate_demand',
    'retailops_measure_markdown',
    'retailops_submit_analysis_draft',
  ].includes(tool)) throw new Error('RETAILOPS_ANALYSIS_TOOL_DENIED');
}
