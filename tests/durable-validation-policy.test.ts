import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  assertDurableValidationProvider,
  assertDurableValidationTool,
  durableValidationConfig,
  durableValidationEnabled,
  readDurableValidationFixture,
} from '../src/personal-agent/durable-validation-policy.js';

const roots: string[] = [];
function makeDataRoot() {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), 'durable-validation-policy-'),
  );
  roots.push(root);
  const fixtures = path.join(root, 'data', 'retailops', '00b-02v', 'fixtures');
  fs.mkdirSync(fixtures, { recursive: true, mode: 0o700 });
  fs.chmodSync(fixtures, 0o700);
  return { root, fixtures };
}

afterEach(() => {
  for (const root of roots.splice(0))
    fs.rmSync(root, { recursive: true, force: true });
});

describe('Node Durable readonly fixture policy', () => {
  it('enforces the same one-tool allowlist at execution authorization', () => {
    expect(() =>
      assertDurableValidationTool('read_workspace_file'),
    ).not.toThrow();
    for (const tool of [
      'create_approved_artifact',
      'read_personal_memory',
      'read_device_file',
      'ask_group_dot',
      'bash',
      'write',
      'mcp__fixture__write',
    ])
      expect(() => assertDurableValidationTool(tool)).toThrow(
        'DURABLE_VALIDATION_TOOL_DENIED',
      );
  });

  it('requires an explicit Linux Durable host mode and a private fixture directory', () => {
    const { root, fixtures } = makeDataRoot();
    expect(durableValidationEnabled(undefined, 'true', 'linux')).toBe(false);
    expect(() =>
      durableValidationEnabled('readonly_fixture', undefined, 'linux'),
    ).toThrow('requires Node Durable');
    expect(() =>
      durableValidationEnabled('unexpected', 'true', 'linux'),
    ).toThrow('Unsupported Durable validation mode');
    expect(() =>
      durableValidationEnabled('readonly_fixture', 'true', 'win32'),
    ).toThrow('requires Linux');
    const config = durableValidationConfig(
      path.join(root, 'data'),
      'readonly_fixture',
      'true',
      'linux',
    );
    expect(config?.fixtureDirectory).toBe(fixtures);
    fs.chmodSync(fixtures, 0o755);
    expect(() =>
      durableValidationConfig(
        path.join(root, 'data'),
        'readonly_fixture',
        'true',
        'linux',
      ),
    ).toThrow('directory boundary rejected');
  });

  it('reads only named regular fixtures and rejects traversal, symlinks and hardlinks', () => {
    const { root, fixtures } = makeDataRoot();
    const config = durableValidationConfig(
      path.join(root, 'data'),
      'readonly_fixture',
      'true',
      'linux',
    )!;
    fs.writeFileSync(path.join(fixtures, 'fixture-a.txt'), 'A_FIXTURE');
    fs.writeFileSync(path.join(fixtures, 'fixture-b.txt'), 'B_FIXTURE');
    expect(readDurableValidationFixture(config, 'fixture-a.txt')).toBe(
      'A_FIXTURE',
    );
    expect(readDurableValidationFixture(config, 'fixture-b.txt')).toBe(
      'B_FIXTURE',
    );
    expect(() =>
      readDurableValidationFixture(config, '../fixture-a.txt'),
    ).toThrow('DURABLE_VALIDATION_PATH_DENIED');
    expect(() =>
      readDurableValidationFixture(config, 'missing-fixture.txt'),
    ).toThrow(/ENOENT/u);

    const outside = path.join(root, 'outside.txt');
    fs.writeFileSync(outside, 'OUTSIDE');
    fs.unlinkSync(path.join(fixtures, 'fixture-a.txt'));
    fs.symlinkSync(outside, path.join(fixtures, 'fixture-a.txt'));
    expect(() =>
      readDurableValidationFixture(config, 'fixture-a.txt'),
    ).toThrow();

    fs.unlinkSync(path.join(fixtures, 'fixture-a.txt'));
    fs.linkSync(outside, path.join(fixtures, 'fixture-a.txt'));
    expect(() => readDurableValidationFixture(config, 'fixture-a.txt')).toThrow(
      'DURABLE_VALIDATION_FILE_REJECTED',
    );
  });

  it('pins production validation provider while permitting only test-mode synthetic providers', () => {
    assertDurableValidationProvider({
      api: 'anthropic-messages',
      baseUrl: 'https://api.deepseek.com/anthropic',
      modelId: 'deepseek-flash',
      nodeEnv: 'production',
    });
    expect(() =>
      assertDurableValidationProvider({
        api: 'anthropic-messages',
        baseUrl: 'https://example.com/anthropic',
        modelId: 'deepseek-flash',
        nodeEnv: 'production',
      }),
    ).toThrow('pinned DeepSeek provider');
    expect(() =>
      assertDurableValidationProvider({
        api: 'openai-completions',
        baseUrl: 'http://127.0.0.1:43127/v1',
        modelId: 'fixture-model',
        nodeEnv: 'production',
      }),
    ).toThrow('pinned DeepSeek provider');
    expect(() =>
      assertDurableValidationProvider({
        api: 'openai-completions',
        baseUrl: 'http://127.0.0.1:43127/v1',
        modelId: 'fixture-model',
        nodeEnv: 'test',
      }),
    ).not.toThrow();
  });
});
