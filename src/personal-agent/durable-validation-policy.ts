import fs from 'node:fs';
import path from 'node:path';

export const DURABLE_VALIDATION_MODE = 'readonly_fixture';
export const DURABLE_VALIDATION_MAX_REQUESTS = 12;
export const DURABLE_VALIDATION_MAX_INPUT_TOKENS = 20_000;
export const DURABLE_VALIDATION_MAX_OUTPUT_TOKENS = 4_000;
export const DURABLE_VALIDATION_MAX_OUTPUT_PER_REQUEST = 256;

export const RETAILOPS_ANALYSIS_MAX_REQUESTS = 14;
export const RETAILOPS_ANALYSIS_MAX_INPUT_TOKENS = 64_000;
export const RETAILOPS_ANALYSIS_MAX_OUTPUT_TOKENS = 16_384;
export const RETAILOPS_ANALYSIS_MAX_OUTPUT_PER_REQUEST = 2_048;
export const RETAILOPS_ANALYSIS_R24_MAX_REQUESTS = 12;
export const RETAILOPS_ANALYSIS_R24_MAX_INPUT_TOKENS = 96_000;
export const RETAILOPS_ANALYSIS_R24_MAX_OUTPUT_TOKENS = 24_576;
export const RETAILOPS_ANALYSIS_R24_MAX_OUTPUT_PER_REQUEST = 2_048;

const ALLOWED_FILES = new Set([
  'fixture-a.txt',
  'fixture-b.txt',
  'missing-fixture.txt',
]);

export type DurableValidationConfig = {
  fixtureDirectory: string;
  mode: typeof DURABLE_VALIDATION_MODE;
};

export function durableValidationEnabled(
  mode = process.env.MINICLAW_DURABLE_VALIDATION_MODE,
  durableRuntime = process.env.MINICLAW_DURABLE_RUNTIME,
  platform = process.platform,
): boolean {
  if (mode === undefined || mode === '') return false;
  if (mode !== DURABLE_VALIDATION_MODE)
    throw new Error('Unsupported Durable validation mode');
  if (durableRuntime?.trim().toLowerCase() !== 'true')
    throw new Error('Durable validation mode requires Node Durable');
  if (platform !== 'linux')
    throw new Error('Durable validation mode requires Linux');
  return true;
}

function assertPrivateDirectory(directory: string): string {
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(directory);
  } catch {
    throw new Error('Durable validation fixture directory is unavailable');
  }
  if (
    !stat.isDirectory() ||
    stat.isSymbolicLink() ||
    fs.realpathSync(directory) !== path.resolve(directory) ||
    (stat.mode & 0o077) !== 0 ||
    (typeof process.getuid === 'function' && stat.uid !== process.getuid())
  )
    throw new Error('Durable validation fixture directory boundary rejected');
  return directory;
}

export function assertDurableValidationTool(tool: string): void {
  if (tool !== 'read_workspace_file')
    throw new Error('DURABLE_VALIDATION_TOOL_DENIED');
}

export function durableValidationConfig(
  dataDir: string,
  mode = process.env.MINICLAW_DURABLE_VALIDATION_MODE,
  durableRuntime = process.env.MINICLAW_DURABLE_RUNTIME,
  platform = process.platform,
): DurableValidationConfig | undefined {
  if (!durableValidationEnabled(mode, durableRuntime, platform))
    return undefined;
  const fixtureDirectory = path.resolve(
    dataDir,
    'retailops',
    '00b-02v',
    'fixtures',
  );
  return {
    mode: DURABLE_VALIDATION_MODE,
    fixtureDirectory: assertPrivateDirectory(fixtureDirectory),
  };
}

export function readDurableValidationFixture(
  config: DurableValidationConfig,
  requestedPath: string,
): string {
  if (
    typeof requestedPath !== 'string' ||
    requestedPath.length === 0 ||
    requestedPath.length > 128 ||
    requestedPath.includes('/') ||
    requestedPath.includes('\\') ||
    requestedPath === '.' ||
    requestedPath === '..' ||
    !ALLOWED_FILES.has(requestedPath)
  )
    throw new Error('DURABLE_VALIDATION_PATH_DENIED');

  const currentDirectory = assertPrivateDirectory(config.fixtureDirectory);
  const directoryFd = fs.openSync(
    currentDirectory,
    fs.constants.O_RDONLY |
      (fs.constants.O_DIRECTORY ?? 0) |
      (fs.constants.O_NOFOLLOW ?? 0),
  );
  let fileFd: number | undefined;
  try {
    const procPath = '/proc/self/fd/' + directoryFd + '/' + requestedPath;
    fileFd = fs.openSync(
      procPath,
      fs.constants.O_RDONLY |
        (fs.constants.O_NOFOLLOW ?? 0) |
        (fs.constants.O_NONBLOCK ?? 0),
    );
    const stat = fs.fstatSync(fileFd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 65536)
      throw new Error('DURABLE_VALIDATION_FILE_REJECTED');
    const bytes = Buffer.alloc(65537);
    const length = fs.readSync(fileFd, bytes, 0, bytes.length, 0);
    if (length > 65536) throw new Error('DURABLE_VALIDATION_FILE_TOO_LARGE');
    return bytes.subarray(0, length).toString('utf8');
  } finally {
    if (fileFd !== undefined) fs.closeSync(fileFd);
    fs.closeSync(directoryFd);
  }
}

export function assertDurableValidationProvider(input: {
  api: string;
  baseUrl: string;
  modelId: string;
  nodeEnv?: string;
}): void {
  // The product integration fixture uses a loopback OpenAI-compatible provider.
  // This exception is only available to a process launched by the test runner.
  if (input.nodeEnv === 'test') return;
  const endpoint = new URL(input.baseUrl);
  if (
    input.api !== 'anthropic-messages' ||
    endpoint.protocol !== 'https:' ||
    endpoint.hostname !== 'api.deepseek.com' ||
    endpoint.port !== '' ||
    endpoint.pathname.replace(/\/$/u, '') !== '/anthropic' ||
    ![
      'deepseek-flash',
      'deepseek-v4.1-flash',
      'deepseek-v4.1-flash-1017',
    ].includes(input.modelId)
  )
    throw new Error('Durable validation requires the pinned DeepSeek provider');
}
