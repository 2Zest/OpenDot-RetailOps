import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import type { ClaudeProviderConfig } from './runtime-config.js';
import { assertReadonlyValidationTaskRunId } from './readonly-validation-policy.js';

export const RETAILOPS_AGENT_IMAGE = 'retailops/miniclaw-agent:00f';
export const RETAILOPS_AGENT_IMAGE_ID =
  'sha256:3be6d22242492c2eb5d57be1774e6200e767c0b49a858680d0ff4abe09c311e5';
export const RETAILOPS_DEEPSEEK_BASE_URL = 'https://api.deepseek.com/anthropic';
export const RETAILOPS_DEEPSEEK_MODEL = 'deepseek-flash';
export const RETAILOPS_MODEL_RELAY_PORT = 43118;
export const RETAILOPS_MODEL_RELAY_MAX_REQUESTS = 12;
export const RETAILOPS_MODEL_RELAY_MAX_INPUT_TOKENS = 20_000;
export const RETAILOPS_MODEL_RELAY_MAX_OUTPUT_TOKENS = 4_000;

const RELAY_LABEL = 'com.opendot.retailops.readonly-model-relay';
const EGRESS_NETWORK_LABEL =
  'com.opendot.retailops.readonly-model-relay-egress';
const RELAY_SCRIPT_RELATIVE = 'scripts/retailops-readonly-model-relay.mjs';
const SECRET_FILE_NAMES = ['upstream-api-key', 'relay-token'] as const;
const DOCKER_TIMEOUT_MS = 15_000;

export type DockerCommand = (args: string[], timeoutMs?: number) => string;

export type RelayAuditRecord = {
  event: 'usage' | 'blocked' | 'ready' | 'terminal';
  reason?: string;
  terminalState?: 'completed' | 'failed' | 'cancelled' | 'uncertain';
  blockedReason?: string;
  actualModels?: string[];
  request?: number;
  requests?: number;
  model?: string;
  inputTokens?: number;
  uncachedInputTokens?: number;
  cacheReadInputTokens?: number;
  cacheCreationInputTokens?: number;
  outputTokens?: number;
  cumulativeInputTokens?: number;
  cumulativeUncachedInputTokens?: number;
  cumulativeCacheReadInputTokens?: number;
  cumulativeCacheCreationInputTokens?: number;
  cumulativeOutputTokens?: number;
  estimatedCostUsdAtPeak?: string;
  budgetEnforcement?: 'relay_local_guard';
};

export type ReadonlyValidationRelayLease = {
  runnerProvider: {
    config: ClaudeProviderConfig;
    customEnv: Record<string, string>;
  };
  relayAlias: string;
  dispose(): Promise<{ audit: RelayAuditRecord[]; cleanupErrors: string[] }>;
};

function execDocker(args: string[], timeoutMs = DOCKER_TIMEOUT_MS): string {
  try {
    return execFileSync('docker', args, {
      encoding: 'utf8',
      timeout: timeoutMs,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    }).trim();
  } catch (error) {
    const code =
      error && typeof error === 'object' && 'code' in error
        ? String((error as NodeJS.ErrnoException).code)
        : 'unknown';
    throw new Error(
      'readonly_validation Relay Docker operation failed (' + code + ')',
    );
  }
}

function safeDirectory(directory: string, create: boolean): string {
  if (create) fs.mkdirSync(directory, { mode: 0o700 });
  const stat = fs.lstatSync(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    throw new Error('readonly_validation Relay directory boundary rejected');
  }
  const real = fs.realpathSync(directory);
  if (path.resolve(directory) !== real) {
    throw new Error('readonly_validation Relay directory boundary rejected');
  }
  return real;
}

function safeRegularFile(filePath: string): string {
  const stat = fs.lstatSync(filePath);
  if (!stat.isFile() || stat.isSymbolicLink()) {
    throw new Error('readonly_validation Relay source file boundary rejected');
  }
  return fs.realpathSync(filePath);
}

function parseJson<T>(text: string, message: string): T {
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(message);
  }
}

type DockerNetworkInspect = {
  Name: string;
  Internal: boolean;
  Containers?: Record<string, unknown>;
  Labels?: Record<string, string>;
};

type DockerContainerInspect = {
  Image: string;
  Config?: { Image?: string; User?: string; Labels?: Record<string, string> };
  HostConfig?: {
    ReadonlyRootfs?: boolean;
    CapDrop?: string[] | null;
    SecurityOpt?: string[] | null;
    PortBindings?: Record<string, unknown> | null;
    NetworkMode?: string;
  };
  NetworkSettings?: {
    Ports?: Record<string, unknown> | null;
    Networks?: Record<string, unknown>;
  };
};

function validateUpstreamProvider(config: ClaudeProviderConfig): string {
  if (config.anthropicBaseUrl !== RETAILOPS_DEEPSEEK_BASE_URL) {
    throw new Error(
      'readonly_validation Relay accepts only https://api.deepseek.com/anthropic',
    );
  }
  if (config.anthropicModel !== RETAILOPS_DEEPSEEK_MODEL) {
    throw new Error(
      'readonly_validation Relay accepts only model deepseek-flash',
    );
  }
  const configuredKeys = [config.anthropicApiKey, config.anthropicAuthToken]
    .filter((value): value is string => typeof value === 'string')
    .filter((value) => value.trim().length > 0);
  if (
    configuredKeys.length !== 1 ||
    configuredKeys[0]!.length > 4096 ||
    /[\r\n]/u.test(configuredKeys[0]!)
  ) {
    throw new Error(
      'readonly_validation Relay requires exactly one DeepSeek API key in the isolated Provider settings',
    );
  }
  if (config.claudeCodeOauthToken || config.claudeOAuthCredentials) {
    throw new Error(
      'readonly_validation Relay rejects ambiguous or OAuth authentication modes',
    );
  }
  return configuredKeys[0]!.trim();
}

export function buildReadonlyRelayRunnerProvider(
  config: ClaudeProviderConfig,
  relayBaseUrl: string,
  relayToken: string,
): { config: ClaudeProviderConfig; customEnv: Record<string, string> } {
  validateUpstreamProvider(config);
  const relayUrl = new URL(relayBaseUrl);
  if (
    relayUrl.protocol !== 'http:' ||
    !relayUrl.hostname.startsWith('retailops-model-relay-') ||
    relayUrl.port !== String(RETAILOPS_MODEL_RELAY_PORT) ||
    relayUrl.pathname !== '/anthropic' ||
    relayUrl.search ||
    relayUrl.hash ||
    relayUrl.username ||
    relayUrl.password ||
    relayToken.length < 32
  ) {
    throw new Error('readonly_validation Relay endpoint rejected');
  }

  return {
    config: {
      ...config,
      anthropicBaseUrl: relayBaseUrl,
      anthropicApiKey: relayToken,
      anthropicAuthToken: '',
      claudeCodeOauthToken: '',
      claudeOAuthCredentials: null,
      anthropicModel: RETAILOPS_DEEPSEEK_MODEL,
    },
    customEnv: {},
  };
}

const RELAY_BLOCK_REASONS = new Set([
  'token_expired',
  'request_limit',
  'input_budget',
  'output_budget',
  'cost_budget',
  'duplicate_request',
  'concurrent_request',
  'model_denied',
  'unauthorized_tool',
  'provider_tool_denied',
  'upstream_redirect',
  'upstream_status',
  'upstream_network_uncertain',
  'usage_missing',
  'usage_invalid',
  'usage_budget_exceeded',
  'stream_incomplete',
  'client_cancelled',
  'connect_denied',
  'upgrade_denied',
  'unsafe_runtime_network',
  'audit_failure',
  'internal_error',
]);
const RELAY_ACTUAL_MODELS = new Set([
  RETAILOPS_DEEPSEEK_MODEL,
  'deepseek-v4.1-flash',
  'deepseek-v4.1-flash-1017',
]);

function readRelayAudit(
  docker: DockerCommand,
  containerName: string,
): RelayAuditRecord[] {
  let output = '';
  try {
    output = docker(['logs', containerName], 5_000);
  } catch {
    return [];
  }
  const allowed = new Set(['usage', 'blocked', 'ready']);
  const records: RelayAuditRecord[] = [];
  for (const line of output.split(/\r?\n/u)) {
    if (!line.startsWith('{')) continue;
    try {
      const value = JSON.parse(line) as Record<string, unknown>;
      const integerFields = [
        'request',
        'requests',
        'inputTokens',
        'uncachedInputTokens',
        'cacheReadInputTokens',
        'cacheCreationInputTokens',
        'outputTokens',
        'cumulativeInputTokens',
        'cumulativeUncachedInputTokens',
        'cumulativeCacheReadInputTokens',
        'cumulativeCacheCreationInputTokens',
        'cumulativeOutputTokens',
      ];
      if (
        typeof value.event !== 'string' ||
        !allowed.has(value.event) ||
        (value.reason !== undefined &&
          (typeof value.reason !== 'string' ||
            !RELAY_BLOCK_REASONS.has(value.reason))) ||
        integerFields.some(
          (field) =>
            value[field] !== undefined &&
            (!Number.isSafeInteger(value[field]) || Number(value[field]) < 0),
        ) ||
        (value.estimatedCostUsdAtPeak !== undefined &&
          (typeof value.estimatedCostUsdAtPeak !== 'string' ||
            !/^\d+\.\d{9}$/u.test(value.estimatedCostUsdAtPeak))) ||
        (value.budgetEnforcement !== undefined &&
          value.budgetEnforcement !== 'relay_local_guard')
      ) {
        continue;
      }
      records.push({
        event: value.event as RelayAuditRecord['event'],
        ...(typeof value.reason === 'string' &&
        RELAY_BLOCK_REASONS.has(value.reason)
          ? { reason: value.reason }
          : {}),
        ...(typeof value.request === 'number'
          ? { request: value.request }
          : {}),
        ...(typeof value.requests === 'number'
          ? { requests: value.requests }
          : {}),
        ...(value.model === RETAILOPS_DEEPSEEK_MODEL
          ? { model: RETAILOPS_DEEPSEEK_MODEL }
          : {}),
        ...(typeof value.inputTokens === 'number'
          ? { inputTokens: value.inputTokens }
          : {}),
        ...(typeof value.uncachedInputTokens === 'number'
          ? { uncachedInputTokens: value.uncachedInputTokens }
          : {}),
        ...(typeof value.cacheReadInputTokens === 'number'
          ? { cacheReadInputTokens: value.cacheReadInputTokens }
          : {}),
        ...(typeof value.cacheCreationInputTokens === 'number'
          ? { cacheCreationInputTokens: value.cacheCreationInputTokens }
          : {}),
        ...(typeof value.outputTokens === 'number'
          ? { outputTokens: value.outputTokens }
          : {}),
        ...(typeof value.cumulativeInputTokens === 'number'
          ? { cumulativeInputTokens: value.cumulativeInputTokens }
          : {}),
        ...(typeof value.cumulativeUncachedInputTokens === 'number'
          ? {
              cumulativeUncachedInputTokens:
                value.cumulativeUncachedInputTokens,
            }
          : {}),
        ...(typeof value.cumulativeCacheReadInputTokens === 'number'
          ? {
              cumulativeCacheReadInputTokens:
                value.cumulativeCacheReadInputTokens,
            }
          : {}),
        ...(typeof value.cumulativeCacheCreationInputTokens === 'number'
          ? {
              cumulativeCacheCreationInputTokens:
                value.cumulativeCacheCreationInputTokens,
            }
          : {}),
        ...(typeof value.cumulativeOutputTokens === 'number'
          ? { cumulativeOutputTokens: value.cumulativeOutputTokens }
          : {}),
        ...(typeof value.estimatedCostUsdAtPeak === 'string'
          ? { estimatedCostUsdAtPeak: value.estimatedCostUsdAtPeak }
          : {}),
        ...(value.budgetEnforcement === 'relay_local_guard'
          ? { budgetEnforcement: 'relay_local_guard' }
          : {}),
      });
    } catch {
      // Unrecognized or malformed container output is never treated as evidence.
    }
  }
  return records;
}

export async function startReadonlyValidationModelRelay(input: {
  config: ClaudeProviderConfig;
  dataDir: string;
  projectRoot: string;
  taskRunId: string;
  internalNetwork: string;
  runnerImage: string;
  docker?: DockerCommand;
}): Promise<ReadonlyValidationRelayLease> {
  const docker = input.docker ?? execDocker;
  const taskRunId = assertReadonlyValidationTaskRunId(input.taskRunId);
  const apiKey = validateUpstreamProvider(input.config);
  if (input.runnerImage !== RETAILOPS_AGENT_IMAGE) {
    throw new Error(
      'readonly_validation Relay requires the verified retailops/miniclaw-agent:00f image',
    );
  }

  let internalNetwork: DockerNetworkInspect;
  try {
    internalNetwork = parseJson<DockerNetworkInspect[]>(
      docker(['network', 'inspect', input.internalNetwork]),
      'readonly_validation Relay could not inspect the dedicated internal network',
    )[0]!;
  } catch {
    throw new Error(
      'readonly_validation Relay requires the configured dedicated Docker network',
    );
  }
  if (
    internalNetwork.Name !== input.internalNetwork ||
    !internalNetwork.Internal
  ) {
    throw new Error(
      'readonly_validation Relay refused a network not marked internal',
    );
  }

  let localImageId: string;
  try {
    localImageId = docker([
      'image',
      'inspect',
      '--format={{.Id}}',
      RETAILOPS_AGENT_IMAGE,
    ]);
  } catch {
    throw new Error('readonly_validation Relay image is unavailable locally');
  }
  if (localImageId !== RETAILOPS_AGENT_IMAGE_ID) {
    throw new Error(
      'readonly_validation Relay image digest differs from the reviewed N1 image',
    );
  }

  const dataRoot = safeDirectory(path.resolve(input.dataDir), false);
  const validationRoot = safeDirectory(
    path.join(dataRoot, 'retailops', '00f-validation'),
    false,
  );
  const relayRoot = path.join(validationRoot, 'relays');
  if (!fs.existsSync(relayRoot)) safeDirectory(relayRoot, true);
  else safeDirectory(relayRoot, false);

  const suffix = createHash('sha256')
    .update(taskRunId)
    .digest('hex')
    .slice(0, 12);
  const relayDir = safeDirectory(path.join(relayRoot, suffix), true);
  const scriptPath = safeRegularFile(
    path.join(input.projectRoot, RELAY_SCRIPT_RELATIVE),
  );
  const keyPath = path.join(relayDir, SECRET_FILE_NAMES[0]);
  const tokenPath = path.join(relayDir, SECRET_FILE_NAMES[1]);
  const relayToken = randomBytes(32).toString('base64url');
  const containerName = 'retailops-readonly-relay-' + suffix;
  const relayAlias = 'retailops-model-relay-' + suffix;
  const egressNetwork = 'retailops-relay-egress-' + suffix;
  const relayBaseUrl =
    'http://' + relayAlias + ':' + RETAILOPS_MODEL_RELAY_PORT + '/anthropic';
  const uid = typeof process.getuid === 'function' ? process.getuid() : 1000;
  const gid = typeof process.getgid === 'function' ? process.getgid() : uid;
  let networkCreated = false;
  let containerCreated = false;
  let disposed = false;

  const writeSecret = (filePath: string, value: string) => {
    fs.writeFileSync(filePath, value + '\n', {
      encoding: 'utf8',
      flag: 'wx',
      mode: 0o400,
    });
    fs.chmodSync(filePath, 0o400);
  };

  const cleanup = async (): Promise<string[]> => {
    if (disposed) return [];
    disposed = true;
    const errors: string[] = [];
    try {
      if (containerCreated) {
        try {
          docker(['stop', '--time=3', containerName], 7_000);
        } catch {
          // A stopped/exited container is removed below.
        }
        try {
          docker(['rm', '-f', containerName], 7_000);
        } catch {
          errors.push('container_remove_failed');
        }
      }
      if (networkCreated) {
        try {
          docker(['network', 'rm', egressNetwork], 7_000);
        } catch {
          errors.push('egress_network_remove_failed');
        }
      }
      try {
        for (const name of SECRET_FILE_NAMES) {
          const filePath = path.join(relayDir, name);
          if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
        }
        fs.rmdirSync(relayDir);
      } catch {
        errors.push('secret_directory_cleanup_failed');
      }
      return errors;
    } catch {
      return ['relay_cleanup_failed'];
    }
  };

  try {
    writeSecret(keyPath, apiKey);
    writeSecret(tokenPath, relayToken);

    docker([
      'network',
      'create',
      '--driver',
      'bridge',
      '--label',
      EGRESS_NETWORK_LABEL + '=true',
      '--label',
      'com.opendot.retailops.readonly-model-relay-task=' + suffix,
      '--opt',
      'com.docker.network.bridge.enable_icc=false',
      egressNetwork,
    ]);
    networkCreated = true;

    const runArgs = [
      'run',
      '--detach',
      '--name',
      containerName,
      '--label',
      RELAY_LABEL + '=true',
      '--label',
      'com.opendot.retailops.readonly-model-relay-task=' + suffix,
      '--network',
      input.internalNetwork,
      '--network-alias',
      relayAlias,
      '--read-only',
      '--user',
      uid + ':' + gid,
      '--cap-drop',
      'ALL',
      '--security-opt',
      'no-new-privileges:true',
      '--pids-limit',
      '32',
      '--memory',
      '128m',
      '--cpus',
      '0.50',
      '--env',
      'NODE_OPTIONS=',
      '--env',
      'NODE_USE_ENV_PROXY=0',
      '--env',
      'NODE_TLS_REJECT_UNAUTHORIZED=1',
      '--env',
      'HTTP_PROXY=',
      '--env',
      'HTTPS_PROXY=',
      '--env',
      'ALL_PROXY=',
      '--env',
      'http_proxy=',
      '--env',
      'https_proxy=',
      '--env',
      'all_proxy=',
      '--env',
      'RETAILOPS_RELAY_CLIENT_TOKEN_FILE=/run/secrets/relay-token',
      '--env',
      'RETAILOPS_RELAY_UPSTREAM_KEY_FILE=/run/secrets/upstream-api-key',
      '--env',
      'RETAILOPS_RELAY_TOKEN_EXPIRES_AT=' + (Date.now() + 10 * 60 * 1000),
      '--env',
      'RETAILOPS_RELAY_PORT=' + RETAILOPS_MODEL_RELAY_PORT,
      '--env',
      'RETAILOPS_RELAY_BIND_HOST=0.0.0.0',
      '--tmpfs',
      '/tmp:rw,noexec,nosuid,nodev,size=16m',
      '--mount',
      'type=bind,src=' +
        scriptPath +
        ',dst=/opt/retailops-readonly-model-relay.mjs,readonly',
      '--mount',
      'type=bind,src=' +
        keyPath +
        ',dst=/run/secrets/upstream-api-key,readonly',
      '--mount',
      'type=bind,src=' + tokenPath + ',dst=/run/secrets/relay-token,readonly',
      '--entrypoint',
      'node',
      RETAILOPS_AGENT_IMAGE,
      '/opt/retailops-readonly-model-relay.mjs',
    ];
    docker(runArgs, 20_000);
    containerCreated = true;

    docker(['network', 'connect', egressNetwork, containerName], 10_000);
    const inspect = parseJson<DockerContainerInspect[]>(
      docker(['inspect', containerName]),
      'readonly_validation Relay container inspection failed',
    )[0]!;
    const networks = Object.keys(
      inspect.NetworkSettings?.Networks ?? {},
    ).sort();
    const expectedNetworks = [input.internalNetwork, egressNetwork].sort();
    const portBindings = inspect.HostConfig?.PortBindings ?? {};
    const publishedPorts = inspect.NetworkSettings?.Ports ?? {};
    if (
      inspect.Image !== RETAILOPS_AGENT_IMAGE_ID ||
      inspect.Config?.Image !== RETAILOPS_AGENT_IMAGE ||
      inspect.HostConfig?.ReadonlyRootfs !== true ||
      !(inspect.HostConfig?.CapDrop ?? []).includes('ALL') ||
      !(inspect.HostConfig?.SecurityOpt ?? []).some((item) =>
        item.includes('no-new-privileges'),
      ) ||
      Object.keys(portBindings).length > 0 ||
      Object.keys(publishedPorts).some((key) => publishedPorts[key] !== null) ||
      networks.join('\0') !== expectedNetworks.join('\0')
    ) {
      throw new Error('readonly_validation Relay container boundary rejected');
    }

    const healthCommand =
      'fetch("http://127.0.0.1:' +
      RETAILOPS_MODEL_RELAY_PORT +
      '/_health").then(async r=>{process.stdout.write(await r.text());process.exit(r.ok?0:1)}).catch(()=>process.exit(1))';
    let healthy = false;
    const deadline = Date.now() + 8_000;
    while (Date.now() < deadline) {
      try {
        const health = docker(
          ['exec', containerName, 'node', '-e', healthCommand],
          3_000,
        );
        if (health === '{"status":"ready"}') {
          healthy = true;
          break;
        }
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
    if (!healthy) {
      throw new Error('readonly_validation Relay health check failed');
    }

    return {
      relayAlias,
      runnerProvider: buildReadonlyRelayRunnerProvider(
        input.config,
        relayBaseUrl,
        relayToken,
      ),
      async dispose() {
        const audit = readRelayAudit(docker, containerName);
        const cleanupErrors = await cleanup();
        if (!audit.some((record) => record.event === 'ready')) {
          cleanupErrors.push('relay_audit_unavailable');
        }
        return { audit, cleanupErrors };
      },
    };
  } catch {
    await cleanup();
    throw new Error(
      'readonly_validation Relay could not be started; no Runner was launched',
    );
  }
}

export function isReadonlyRelayConfiguration(input: {
  config: ClaudeProviderConfig | undefined;
  relayBaseUrl: string;
  relayToken: string;
}): boolean {
  if (!input.config) return false;
  try {
    const built = buildReadonlyRelayRunnerProvider(
      input.config,
      input.relayBaseUrl,
      input.relayToken,
    );
    return built.config.anthropicApiKey === input.relayToken;
  } catch {
    return false;
  }
}
