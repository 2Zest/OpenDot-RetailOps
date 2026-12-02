import { createHash } from 'node:crypto';

export const RETAILOPS_ANALYSIS_MODE = 'retailops_analysis_v1' as const;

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
  readonly scope: RetailOpsAnalysisScope;
  readonly providerId: string;
  readonly modelId: string;
  readonly api: string;
  readonly baseUrl: string;
  readonly fingerprint: string;
};

function required(env: NodeJS.ProcessEnv, key: string): string {
  const value = env[key];
  if (!value || value.trim() !== value || value.length > 512)
    throw new Error('RetailOps analysis configuration incomplete: ' + key);
  return value;
}

export function retailOpsAnalysisConfig(
  env: NodeJS.ProcessEnv = process.env,
  platform = process.platform,
): RetailOpsAnalysisConfig | undefined {
  const mode = env.MINICLAW_RETAILOPS_ANALYSIS_MODE;
  if (mode === undefined || mode === 'false') return undefined;
  if (mode !== 'true') throw new Error('RetailOps analysis mode configuration rejected');
  if (platform !== 'linux' || env.MINICLAW_DURABLE_RUNTIME?.trim().toLowerCase() !== 'true')
    throw new Error('RetailOps analysis mode requires Linux Node Durable');

  const readStores = required(env, 'MINICLAW_RETAILOPS_READ_STORE_IDS')
    .split(',').map((value) => Number(value.trim()));
  const raw = required(env, 'MINICLAW_RETAILOPS_ANALYSIS_SCOPE');
  if (raw.length > 4096) throw new Error('RetailOps analysis scope configuration rejected');
  let decoded: unknown;
  try { decoded = JSON.parse(raw); } catch { throw new Error('RetailOps analysis scope configuration rejected'); }
  if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded))
    throw new Error('RetailOps analysis scope configuration rejected');
  const scope = decoded as Record<string, unknown>;
  const expectedKeys = ['batchId', 'policyId', 'policyRevision', 'productId', 'skuId', 'storeId'];
  if (Object.keys(scope).sort().join(',') !== expectedKeys.join(',')
    || !Number.isSafeInteger(scope.storeId) || (scope.storeId as number) < 0
    || !Number.isSafeInteger(scope.skuId) || (scope.skuId as number) < 0
    || ['productId', 'batchId', 'policyId', 'policyRevision'].some((key) =>
      typeof scope[key] !== 'string' || !(scope[key] as string).trim()
        || (scope[key] as string).trim() !== scope[key] || (scope[key] as string).length > 128))
    throw new Error('RetailOps analysis scope configuration rejected');
  if (readStores.length !== 1 || readStores[0] !== scope.storeId)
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
  const fingerprint = createHash('sha256').update(JSON.stringify({
    mode, scope, providerId, modelId, api, baseUrl,
    storeAllowlist: readStores,
  }), 'utf8').digest('hex');
  return {
    mode: RETAILOPS_ANALYSIS_MODE,
    scope: scope as unknown as RetailOpsAnalysisScope,
    providerId,
    modelId,
    api,
    baseUrl,
    fingerprint,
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
