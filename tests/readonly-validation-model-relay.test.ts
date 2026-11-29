import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import type { ClaudeProviderConfig } from '../src/runtime-config.js';
import {
  RETAILOPS_AGENT_IMAGE,
  RETAILOPS_AGENT_IMAGE_ID,
  RETAILOPS_DEEPSEEK_BASE_URL,
  RETAILOPS_DEEPSEEK_MODEL,
  RETAILOPS_MODEL_RELAY_PORT,
  buildReadonlyRelayRunnerProvider,
  startReadonlyValidationModelRelay,
  type DockerCommand,
} from '../src/readonly-validation-model-relay.js';

const tempRoots: string[] = [];
const upstreamTestKey = 'SIMULATED-UPSTREAM-KEY-NOT-A-CREDENTIAL';
const relayInternalNetwork = 'retailops-readonly-internal-test';

function createTempDataRoot(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'retailops-relay-'));
  tempRoots.push(root);
  const validationRoot = path.join(root, 'retailops', '00f-validation');
  fs.mkdirSync(validationRoot, { recursive: true, mode: 0o700 });
  return root;
}

function providerConfig(
  overrides: Partial<ClaudeProviderConfig> = {},
): ClaudeProviderConfig {
  return {
    anthropicBaseUrl: RETAILOPS_DEEPSEEK_BASE_URL,
    anthropicAuthToken: '',
    anthropicApiKey: upstreamTestKey,
    claudeCodeOauthToken: '',
    claudeOAuthCredentials: null,
    anthropicModel: RETAILOPS_DEEPSEEK_MODEL,
    updatedAt: '2026-11-28T00:00:00.000Z',
    ...overrides,
  };
}

function expectedNames(taskRunId: string) {
  const suffix = createHash('sha256')
    .update(taskRunId)
    .digest('hex')
    .slice(0, 12);
  return {
    suffix,
    relayName: 'retailops-readonly-relay-' + suffix,
    relayAlias: 'retailops-model-relay-' + suffix,
    egressNetwork: 'retailops-relay-egress-' + suffix,
  };
}

function successfulDocker(taskRunId: string, calls: string[][]): DockerCommand {
  const names = expectedNames(taskRunId);
  return (args) => {
    calls.push([...args]);
    if (args[0] === 'network' && args[1] === 'inspect') {
      return JSON.stringify([
        { Name: relayInternalNetwork, Internal: true, Containers: {} },
      ]);
    }
    if (args[0] === 'image' && args[1] === 'inspect') {
      return RETAILOPS_AGENT_IMAGE_ID;
    }
    if (args[0] === 'network' && args[1] === 'create') {
      return 'created-network-id';
    }
    if (args[0] === 'run') return 'created-container-id';
    if (args[0] === 'network' && args[1] === 'connect') {
      return '';
    }
    if (args[0] === 'inspect' && args[1] === names.relayName) {
      return JSON.stringify([
        {
          Id: 'created-container-id',
          Image: RETAILOPS_AGENT_IMAGE_ID,
          Config: {
            Image: RETAILOPS_AGENT_IMAGE,
            User: String(process.getuid?.() ?? 1000),
          },
          HostConfig: {
            ReadonlyRootfs: true,
            CapDrop: ['ALL'],
            SecurityOpt: ['no-new-privileges:true'],
            PortBindings: {},
            NetworkMode: relayInternalNetwork,
          },
          NetworkSettings: {
            Ports: {},
            Networks: {
              [relayInternalNetwork]: {},
              [names.egressNetwork]: {},
            },
          },
        },
      ]);
    }
    if (args[0] === 'exec') return '{"status":"ready"}';
    if (args[0] === 'logs') {
      return [
        JSON.stringify({ event: 'ready' }),
        JSON.stringify({
          event: 'usage',
          request: 1,
          inputTokens: 220,
          uncachedInputTokens: 220,
          cacheReadInputTokens: 0,
          cacheCreationInputTokens: 0,
          outputTokens: 32,
          cumulativeInputTokens: 220,
          cumulativeUncachedInputTokens: 220,
          cumulativeCacheReadInputTokens: 0,
          cumulativeCacheCreationInputTokens: 0,
          cumulativeOutputTokens: 32,
          model: RETAILOPS_DEEPSEEK_MODEL,
          estimatedCostUsdAtPeak: '0.000105600',
          budgetEnforcement: 'relay_local_guard',
        }),
      ].join('\n');
    }
    if (
      (args[0] === 'stop' && args.at(-1) === names.relayName) ||
      (args[0] === 'rm' && args.at(-1) === names.relayName) ||
      (args[0] === 'network' &&
        args[1] === 'rm' &&
        args[2] === names.egressNetwork)
    ) {
      return '';
    }
    throw new Error('Unexpected Docker command: ' + args.join(' '));
  };
}

afterEach(() => {
  for (const root of tempRoots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

describe('readonly validation model relay lifecycle', () => {
  it('passes only a short task token to the runner configuration', () => {
    const token = 'r'.repeat(43);
    const built = buildReadonlyRelayRunnerProvider(
      providerConfig(),
      'http://retailops-model-relay-0123456789ab:' +
        RETAILOPS_MODEL_RELAY_PORT +
        '/anthropic',
      token,
    );

    expect(built.config.anthropicApiKey).toBe(token);
    expect(built.config.anthropicApiKey).not.toBe(upstreamTestKey);
    expect(built.config.anthropicBaseUrl).toBe(
      'http://retailops-model-relay-0123456789ab:' +
        RETAILOPS_MODEL_RELAY_PORT +
        '/anthropic',
    );
    expect(built.config.anthropicModel).toBe(RETAILOPS_DEEPSEEK_MODEL);
    expect(built.config.anthropicAuthToken).toBe('');
    expect(built.config.claudeCodeOauthToken).toBe('');
    expect(built.config.claudeOAuthCredentials).toBeNull();
    expect(built.customEnv).toEqual({});
  });

  it('maps the isolated Provider Auth Token to the pinned DeepSeek relay credential', () => {
    const relayToken = 'r'.repeat(43);
    const built = buildReadonlyRelayRunnerProvider(
      providerConfig({
        anthropicApiKey: '',
        anthropicAuthToken: upstreamTestKey,
      }),
      'http://retailops-model-relay-0123456789ab:' +
        RETAILOPS_MODEL_RELAY_PORT +
        '/anthropic',
      relayToken,
    );

    expect(built.config.anthropicApiKey).toBe(relayToken);
    expect(built.config.anthropicAuthToken).toBe('');
    expect(built.config.anthropicApiKey).not.toBe(upstreamTestKey);
  });

  it('rejects non-approved provider hosts, models, auth modes, and relay endpoints', () => {
    expect(() =>
      buildReadonlyRelayRunnerProvider(
        providerConfig({
          anthropicBaseUrl: 'https://example.invalid/anthropic',
        }),
        'http://retailops-model-relay-0123456789ab:43118/anthropic',
        'r'.repeat(43),
      ),
    ).toThrow(/only https:\/\/api\.deepseek\.com/u);

    expect(() =>
      buildReadonlyRelayRunnerProvider(
        providerConfig({ anthropicModel: 'deepseek-v4-pro' }),
        'http://retailops-model-relay-0123456789ab:43118/anthropic',
        'r'.repeat(43),
      ),
    ).toThrow(/only model deepseek-flash/u);

    expect(() =>
      buildReadonlyRelayRunnerProvider(
        providerConfig({ anthropicAuthToken: 'alternate-token' }),
        'http://retailops-model-relay-0123456789ab:43118/anthropic',
        'r'.repeat(43),
      ),
    ).toThrow(/exactly one DeepSeek API key/u);

    expect(() =>
      buildReadonlyRelayRunnerProvider(
        providerConfig({ claudeCodeOauthToken: 'oauth-token' }),
        'http://retailops-model-relay-0123456789ab:43118/anthropic',
        'r'.repeat(43),
      ),
    ).toThrow(/OAuth authentication modes/u);

    expect(() =>
      buildReadonlyRelayRunnerProvider(
        providerConfig(),
        'http://attacker.invalid:43118',
        'r'.repeat(43),
      ),
    ).toThrow(/endpoint rejected/u);
  });

  it('mounts credentials only into the pinned Relay and cleans task resources', async () => {
    const taskRunId = 'readonly-test-run-01';
    const names = expectedNames(taskRunId);
    const calls: string[][] = [];
    const dataDir = createTempDataRoot();
    const lease = await startReadonlyValidationModelRelay({
      config: providerConfig(),
      dataDir,
      projectRoot: process.cwd(),
      taskRunId,
      internalNetwork: relayInternalNetwork,
      runnerImage: RETAILOPS_AGENT_IMAGE,
      docker: successfulDocker(taskRunId, calls),
    });

    const secretDir = path.join(
      dataDir,
      'retailops',
      '00f-validation',
      'relays',
      names.suffix,
    );
    const upstreamPath = path.join(secretDir, 'upstream-api-key');
    const tokenPath = path.join(secretDir, 'relay-token');
    expect(fs.readFileSync(upstreamPath, 'utf8').trim()).toBe(upstreamTestKey);
    expect(fs.statSync(upstreamPath).mode & 0o777).toBe(0o400);
    const relayToken = fs.readFileSync(tokenPath, 'utf8').trim();
    expect(relayToken).toHaveLength(43);
    expect(lease.runnerProvider.config.anthropicApiKey).toBe(relayToken);
    expect(lease.runnerProvider.config.anthropicApiKey).not.toContain(
      upstreamTestKey,
    );

    const runArgs = calls.find((args) => args[0] === 'run')!;
    expect(runArgs).toContain('--network');
    expect(runArgs).toContain(relayInternalNetwork);
    expect(runArgs).not.toContain('bridge');
    expect(runArgs.join(' ')).not.toContain(upstreamTestKey);
    expect(runArgs.join(' ')).not.toContain(relayToken);
    expect(runArgs).toContain('--read-only');
    expect(runArgs).toContain('--cap-drop');
    expect(runArgs).toContain('ALL');
    expect(runArgs).toContain('--entrypoint');
    expect(runArgs).toContain('node');
    expect(runArgs).toContain('NODE_OPTIONS=');
    expect(runArgs).toContain('NODE_USE_ENV_PROXY=0');
    expect(runArgs).toContain('NODE_TLS_REJECT_UNAUTHORIZED=1');
    expect(runArgs).toContain('HTTP_PROXY=');
    expect(runArgs).toContain('HTTPS_PROXY=');
    expect(runArgs).toContain('ALL_PROXY=');
    expect(runArgs).toContain('http_proxy=');
    expect(runArgs).toContain('https_proxy=');
    expect(runArgs).toContain('all_proxy=');
    expect(runArgs).toContain(
      'RETAILOPS_RELAY_CLIENT_TOKEN_FILE=/run/secrets/relay-token',
    );
    expect(runArgs).toContain(
      'RETAILOPS_RELAY_UPSTREAM_KEY_FILE=/run/secrets/upstream-api-key',
    );
    expect(runArgs).toContain('RETAILOPS_RELAY_PORT=43118');
    expect(runArgs).toContain('RETAILOPS_RELAY_BIND_HOST=0.0.0.0');

    const egressConnect = calls.find(
      (args) => args[0] === 'network' && args[1] === 'connect',
    )!;
    expect(egressConnect).toEqual([
      'network',
      'connect',
      names.egressNetwork,
      names.relayName,
    ]);

    const disposed = await lease.dispose();
    expect(disposed.audit.some((record) => record.event === 'usage')).toBe(
      true,
    );
    expect(
      disposed.audit.find((record) => record.event === 'usage'),
    ).toMatchObject({
      model: RETAILOPS_DEEPSEEK_MODEL,
      estimatedCostUsdAtPeak: '0.000105600',
    });
    expect(disposed.cleanupErrors).toEqual([]);
    expect(fs.existsSync(secretDir)).toBe(false);
    expect(
      calls.some(
        (args) =>
          args[0] === 'network' &&
          args[1] === 'rm' &&
          args[2] === names.egressNetwork,
      ),
    ).toBe(true);
  });

  it('refuses non-internal networks and a changed image before starting Relay', async () => {
    const dataDir = createTempDataRoot();
    let calledRun = false;
    const docker: DockerCommand = (args) => {
      if (args[0] === 'network' && args[1] === 'inspect') {
        return JSON.stringify([
          { Name: relayInternalNetwork, Internal: false, Containers: {} },
        ]);
      }
      if (args[0] === 'run') calledRun = true;
      throw new Error('Unexpected Docker invocation');
    };

    await expect(
      startReadonlyValidationModelRelay({
        config: providerConfig(),
        dataDir,
        projectRoot: process.cwd(),
        taskRunId: 'readonly-test-run-02',
        internalNetwork: relayInternalNetwork,
        runnerImage: RETAILOPS_AGENT_IMAGE,
        docker,
      }),
    ).rejects.toThrow(/not marked internal/u);
    expect(calledRun).toBe(false);
  });

  it('does not pass the upstream secret to Docker when the N1 image changes', async () => {
    const dataDir = createTempDataRoot();
    const calls: string[][] = [];
    const docker: DockerCommand = (args) => {
      calls.push([...args]);
      if (args[0] === 'network' && args[1] === 'inspect') {
        return JSON.stringify([
          { Name: relayInternalNetwork, Internal: true, Containers: {} },
        ]);
      }
      if (args[0] === 'image' && args[1] === 'inspect') {
        return 'sha256:changed';
      }
      throw new Error('Unexpected Docker invocation');
    };

    await expect(
      startReadonlyValidationModelRelay({
        config: providerConfig(),
        dataDir,
        projectRoot: process.cwd(),
        taskRunId: 'readonly-test-run-03',
        internalNetwork: relayInternalNetwork,
        runnerImage: RETAILOPS_AGENT_IMAGE,
        docker,
      }),
    ).rejects.toThrow(/image digest differs/u);
    expect(calls.flat().join(' ')).not.toContain(upstreamTestKey);
    expect(calls.some((args) => args[0] === 'run')).toBe(false);
  });
});
