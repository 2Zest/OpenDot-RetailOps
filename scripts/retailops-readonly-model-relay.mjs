import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { lstat, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const MODEL_ID = 'deepseek-flash';
export const TOOL_NAME = 'retailops_read_file';
export const UPSTREAM_URL = 'https://api.deepseek.com/anthropic/v1/messages';

export const RELAY_LIMITS = Object.freeze({
  requests: 12,
  inputTokens: 20_000,
  outputTokens: 4_000,
  estimatedCostUsdAtPeak: '0.0108',
});

const UPSTREAM_MODEL_IDS = new Set([
  'deepseek-flash',
  'deepseek-v4.1-flash',
  'deepseek-v4.1-flash-1017',
]);
const MAX_TOKEN_TTL_MS = 10 * 60 * 1000;
const MAX_REQUEST_BYTES = 2 * 1024 * 1024;
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
const MAX_SSE_EVENT_BYTES = 1024 * 1024;
const INPUT_TOKEN_SAFETY_OVERHEAD = 256;
// DeepSeek 官方峰值价按输入未命中 0.30 美元/百万 token、输出 1.20 美元/百万 token 计；采用峰值保守核算。
// 价格来源（2026-11-29 查阅）：https://api-docs.deepseek.com/quick_start/pricing/
const MAX_COST_NANO_USD = 10_800_000n;
const PEAK_INPUT_NANO_USD_PER_TOKEN = 300n;
const PEAK_OUTPUT_NANO_USD_PER_TOKEN = 1_200n;
const ANTHROPIC_VERSION = '2023-06-01';
const STREAM_EVENTS = new Set([
  'message_start',
  'content_block_start',
  'content_block_delta',
  'content_block_stop',
  'message_delta',
  'message_stop',
  'ping',
]);
const BLOCK_REASONS = new Set([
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

class RelayFailure extends Error {
  constructor(code, status = 502) {
    super(code);
    this.name = 'RelayFailure';
    this.code = code;
    this.status = status;
  }
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function tokenValue(value, label) {
  if (
    typeof value !== 'string' ||
    value.length < 32 ||
    value.length > 256 ||
    !/^[A-Za-z0-9._~-]+$/.test(value)
  ) {
    throw new TypeError(label + ' must be a 32–256 character URL-safe token');
  }
  return value;
}

function constantTimeEqual(left, right) {
  const a = Buffer.from(left, 'utf8');
  const b = Buffer.from(right, 'utf8');
  if (a.length !== b.length) {
    const padded = Buffer.alloc(a.length);
    timingSafeEqual(a, padded);
    return false;
  }
  return timingSafeEqual(a, b);
}

function assertSafeRuntimeNetwork(environment) {
  const proxyNames = [
    'HTTP_PROXY',
    'HTTPS_PROXY',
    'ALL_PROXY',
    'http_proxy',
    'https_proxy',
    'all_proxy',
  ];
  if (
    proxyNames.some((name) => environment[name]?.trim()) ||
    environment.NODE_USE_ENV_PROXY === '1' ||
    environment.NODE_TLS_REJECT_UNAUTHORIZED === '0'
  ) {
    throw new RelayFailure('unsafe_runtime_network', 500);
  }
}

function readNonNegativeInteger(value, field, optional = false) {
  if (optional && value === undefined) return 0;
  if (value === undefined) throw new RelayFailure('usage_missing');
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RelayFailure('usage_invalid');
  }
  return value;
}

function readUsage(usage, requireOutput, requireInput = true) {
  if (!isRecord(usage)) throw new RelayFailure('usage_missing');
  const input = readNonNegativeInteger(
    usage.input_tokens,
    'input_tokens',
    !requireInput,
  );
  const cacheRead = readNonNegativeInteger(
    usage.cache_read_input_tokens,
    'cache_read_input_tokens',
    true,
  );
  const cacheCreate = readNonNegativeInteger(
    usage.cache_creation_input_tokens,
    'cache_creation_input_tokens',
    true,
  );
  const totalInput = input + cacheRead + cacheCreate;
  if (!Number.isSafeInteger(totalInput)) {
    throw new RelayFailure('usage_invalid');
  }
  const output = requireOutput
    ? readNonNegativeInteger(usage.output_tokens, 'output_tokens', false)
    : null;
  return {
    inputTokens: totalInput,
    uncachedInputTokens: input,
    cacheReadInputTokens: cacheRead,
    cacheCreationInputTokens: cacheCreate,
    outputTokens: output,
  };
}

function normalizeResponseModel(value) {
  if (typeof value !== 'string') throw new RelayFailure('usage_missing');
  const normalized = value.trim().toLowerCase();
  if (!UPSTREAM_MODEL_IDS.has(normalized)) {
    throw new RelayFailure('usage_invalid');
  }
  return normalized;
}

function validateToolNames(payload) {
  const reject = () => {
    throw new RelayFailure('unauthorized_tool', 403);
  };
  if (payload.mcp_servers !== undefined || payload.server_tools !== undefined) {
    reject();
  }
  if (payload.tools !== undefined) {
    if (!Array.isArray(payload.tools) || payload.tools.length > 1) reject();
    for (const tool of payload.tools) {
      if (
        !isRecord(tool) ||
        tool.name !== TOOL_NAME ||
        tool.type !== undefined
      ) {
        reject();
      }
    }
  }
  if (payload.tool_choice !== undefined) {
    const choice = payload.tool_choice;
    if (
      !isRecord(choice) ||
      !['auto', 'any', 'none', 'tool'].includes(choice.type) ||
      (choice.type === 'tool' && choice.name !== TOOL_NAME)
    ) {
      reject();
    }
  }
  if (payload.messages !== undefined) {
    if (!Array.isArray(payload.messages)) {
      throw new RelayFailure('invalid_request', 400);
    }
    const priorToolUseIds = new Set();
    for (const message of payload.messages) {
      if (!isRecord(message) || !Array.isArray(message.content)) continue;
      for (const block of message.content) {
        if (!isRecord(block)) continue;
        if (block.type === 'tool_use') {
          if (
            message.role !== 'assistant' ||
            block.name !== TOOL_NAME ||
            typeof block.id !== 'string' ||
            !block.id ||
            priorToolUseIds.has(block.id)
          ) {
            reject();
          }
          priorToolUseIds.add(block.id);
          continue;
        }
        if (block.type === 'tool_result') {
          if (
            message.role !== 'user' ||
            typeof block.tool_use_id !== 'string' ||
            !priorToolUseIds.has(block.tool_use_id)
          ) {
            reject();
          }
          priorToolUseIds.delete(block.tool_use_id);
          continue;
        }
        if (
          typeof block.type === 'string' &&
          /(?:^|_)tool_(?:use|result)$/.test(block.type)
        ) {
          reject();
        }
      }
    }
    if (priorToolUseIds.size !== 0) reject();
  }
}

function validateResponseTools(content) {
  if (!Array.isArray(content)) return;
  for (const block of content) {
    if (!isRecord(block)) continue;
    if (block.type === 'tool_use' && block.name !== TOOL_NAME) {
      throw new RelayFailure('provider_tool_denied');
    }
    if (
      typeof block.type === 'string' &&
      block.type !== 'tool_use' &&
      /(?:^|_)tool_(?:use|result)$/.test(block.type)
    ) {
      throw new RelayFailure('provider_tool_denied');
    }
  }
}

function parseSseEvent(rawEvent) {
  const text = rawEvent.toString('utf8');
  let eventName = '';
  const data = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line || line.startsWith(':')) continue;
    const separator = line.indexOf(':');
    const field = separator === -1 ? line : line.slice(0, separator);
    let value = separator === -1 ? '' : line.slice(separator + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'event') eventName = value;
    if (field === 'data') data.push(value);
  }
  if (data.length === 0 && (eventName === '' || eventName === 'ping')) {
    return { eventName: eventName || 'ping', data: null };
  }
  if (!STREAM_EVENTS.has(eventName)) {
    throw new RelayFailure('usage_invalid');
  }
  let parsed;
  try {
    parsed = JSON.parse(data.join('\n'));
  } catch {
    throw new RelayFailure('usage_invalid');
  }
  if (!isRecord(parsed)) throw new RelayFailure('usage_invalid');
  if (eventName !== 'ping' && parsed.type !== eventName) {
    throw new RelayFailure('usage_invalid');
  }
  if (eventName === 'error' || parsed.type === 'error') {
    throw new RelayFailure('upstream_status');
  }
  return { eventName, data: parsed };
}

function findSseDelimiter(buffer) {
  const lf = buffer.indexOf(Buffer.from('\n\n'));
  const crlf = buffer.indexOf(Buffer.from('\r\n\r\n'));
  if (lf === -1 && crlf === -1) return null;
  if (lf === -1 || (crlf !== -1 && crlf < lf)) {
    return { index: crlf, length: 4 };
  }
  return { index: lf, length: 2 };
}

async function readRequestBody(request) {
  const chunks = [];
  let size = 0;
  let tooLarge = false;
  for await (const chunk of request) {
    const part = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += part.length;
    if (size > MAX_REQUEST_BYTES) {
      tooLarge = true;
      continue;
    }
    chunks.push(part);
  }
  if (tooLarge) throw new RelayFailure('request_too_large', 413);
  return Buffer.concat(chunks, size);
}

function jsonResponse(response, status, code) {
  if (response.destroyed || response.writableEnded) return;
  const body = JSON.stringify({ error: 'restricted_relay_rejected', code });
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  });
  response.end(body);
}

function writeChunk(response, chunk) {
  return new Promise((resolve, reject) => {
    if (response.destroyed) {
      reject(new RelayFailure('client_cancelled'));
      return;
    }
    if (response.write(chunk)) {
      resolve();
      return;
    }
    const cleanup = () => {
      response.off('drain', onDrain);
      response.off('close', onClose);
    };
    const onDrain = () => {
      cleanup();
      resolve();
    };
    const onClose = () => {
      cleanup();
      reject(new RelayFailure('client_cancelled'));
    };
    response.once('drain', onDrain);
    response.once('close', onClose);
  });
}

function parseClientToken(request) {
  const value = request.headers['x-api-key'];
  if (
    typeof value !== 'string' ||
    request.headers.authorization !== undefined ||
    !/^[A-Za-z0-9._~-]+$/.test(value)
  ) {
    return null;
  }
  return value;
}

function makeAuditSink(sink) {
  if (sink !== undefined && typeof sink !== 'function') {
    throw new TypeError('audit must be a function');
  }
  return (
    sink ?? ((record) => process.stdout.write(JSON.stringify(record) + '\n'))
  );
}

function formatUsd(nanoUsd) {
  const whole = nanoUsd / 1_000_000_000n;
  const fraction = (nanoUsd % 1_000_000_000n).toString().padStart(9, '0');
  return whole.toString() + '.' + fraction;
}

export function createReadonlyModelRelay(options) {
  if (!isRecord(options)) throw new TypeError('options are required');
  const clientToken = tokenValue(options.clientToken, 'clientToken');
  if (
    typeof options.upstreamApiKey !== 'string' ||
    !options.upstreamApiKey.trim() ||
    /[\r\n]/.test(options.upstreamApiKey)
  ) {
    throw new TypeError('upstreamApiKey is required');
  }
  const now = options.now ?? Date.now;
  if (typeof now !== 'function') throw new TypeError('now must be a function');
  const tokenExpiresAt = options.tokenExpiresAt;
  const createdAt = now();
  if (
    !Number.isSafeInteger(tokenExpiresAt) ||
    tokenExpiresAt <= createdAt ||
    tokenExpiresAt - createdAt > MAX_TOKEN_TTL_MS
  ) {
    throw new TypeError(
      'tokenExpiresAt must be within the short token lifetime',
    );
  }
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function')
    throw new TypeError('fetchImpl is required');
  if (fetchImpl === globalThis.fetch) {
    assertSafeRuntimeNetwork(options.environment ?? process.env);
  }
  const audit = makeAuditSink(options.audit);
  const state = {
    requests: 0,
    inputTokens: 0,
    uncachedInputTokens: 0,
    cacheReadInputTokens: 0,
    cacheCreationInputTokens: 0,
    outputTokens: 0,
    costNanoUsd: 0n,
    actualModels: new Set(),
    fingerprints: new Set(),
    active: false,
    blockedReason: null,
    readyEmitted: false,
  };

  const emitAudit = (record) => {
    audit(Object.freeze(record));
  };
  const markBlocked = (reason, usage = undefined) => {
    if (state.blockedReason) return;
    const safeReason = BLOCK_REASONS.has(reason) ? reason : 'internal_error';
    state.blockedReason = safeReason;
    try {
      emitAudit({
        event: 'blocked',
        reason: safeReason,
        requests: state.requests,
        inputTokens: usage?.inputTokens ?? state.inputTokens,
        uncachedInputTokens:
          usage?.uncachedInputTokens ?? state.uncachedInputTokens,
        cacheReadInputTokens:
          usage?.cacheReadInputTokens ?? state.cacheReadInputTokens,
        cacheCreationInputTokens:
          usage?.cacheCreationInputTokens ?? state.cacheCreationInputTokens,
        outputTokens: usage?.outputTokens ?? state.outputTokens,
        estimatedCostUsdAtPeak: formatUsd(
          usage?.costNanoUsd ?? state.costNanoUsd,
        ),
        budgetEnforcement: 'relay_local_guard',
      });
    } catch {
      // 审计通道故障时维持阻断；不尝试输出异常内容。
    }
  };

  function snapshot() {
    return Object.freeze({
      requests: state.requests,
      inputTokens: state.inputTokens,
      uncachedInputTokens: state.uncachedInputTokens,
      cacheReadInputTokens: state.cacheReadInputTokens,
      cacheCreationInputTokens: state.cacheCreationInputTokens,
      outputTokens: state.outputTokens,
      estimatedCostUsdAtPeak: formatUsd(state.costNanoUsd),
      budgetEnforcement: 'relay_local_guard',
      actualModels: Object.freeze([...state.actualModels].sort()),
      blockedReason: state.blockedReason,
      active: state.active,
    });
  }

  function authenticate(request) {
    const presented = parseClientToken(request);
    return presented !== null && constantTimeEqual(presented, clientToken);
  }

  function validateIncomingPayload(rawBody) {
    let payload;
    try {
      payload = JSON.parse(rawBody.toString('utf8'));
    } catch {
      throw new RelayFailure('invalid_json', 400);
    }
    if (!isRecord(payload)) throw new RelayFailure('invalid_request', 400);
    if (payload.model !== MODEL_ID) {
      throw new RelayFailure('model_denied', 403);
    }
    if (payload.stream !== undefined && typeof payload.stream !== 'boolean') {
      throw new RelayFailure('invalid_request', 400);
    }
    if (
      payload.max_tokens !== undefined &&
      (!Number.isSafeInteger(payload.max_tokens) || payload.max_tokens <= 0)
    ) {
      throw new RelayFailure('invalid_request', 400);
    }
    validateToolNames(payload);
    return payload;
  }

  function recordUsage(usage, actualModel) {
    const inputTokens = state.inputTokens + usage.inputTokens;
    const uncachedInputTokens =
      state.uncachedInputTokens + usage.uncachedInputTokens;
    const cacheReadInputTokens =
      state.cacheReadInputTokens + usage.cacheReadInputTokens;
    const cacheCreationInputTokens =
      state.cacheCreationInputTokens + usage.cacheCreationInputTokens;
    const outputTokens = state.outputTokens + usage.outputTokens;
    if (
      !Number.isSafeInteger(inputTokens) ||
      !Number.isSafeInteger(uncachedInputTokens) ||
      !Number.isSafeInteger(cacheReadInputTokens) ||
      !Number.isSafeInteger(cacheCreationInputTokens) ||
      !Number.isSafeInteger(outputTokens)
    ) {
      throw new RelayFailure('usage_invalid');
    }
    // 本地预算按峰值未命中输入价核算全部输入，作为保守估算，而非 Provider 账单。
    const costNanoUsd =
      BigInt(inputTokens) * PEAK_INPUT_NANO_USD_PER_TOKEN +
      BigInt(outputTokens) * PEAK_OUTPUT_NANO_USD_PER_TOKEN;
    state.inputTokens = inputTokens;
    state.uncachedInputTokens = uncachedInputTokens;
    state.cacheReadInputTokens = cacheReadInputTokens;
    state.cacheCreationInputTokens = cacheCreationInputTokens;
    state.outputTokens = outputTokens;
    state.costNanoUsd = costNanoUsd;
    state.actualModels.add(actualModel);

    if (inputTokens > RELAY_LIMITS.inputTokens) {
      markBlocked('usage_budget_exceeded', {
        inputTokens,
        uncachedInputTokens,
        cacheReadInputTokens,
        cacheCreationInputTokens,
        outputTokens,
        costNanoUsd,
      });
      throw new RelayFailure('usage_budget_exceeded');
    }
    if (outputTokens > RELAY_LIMITS.outputTokens) {
      markBlocked('usage_budget_exceeded', {
        inputTokens,
        uncachedInputTokens,
        cacheReadInputTokens,
        cacheCreationInputTokens,
        outputTokens,
        costNanoUsd,
      });
      throw new RelayFailure('usage_budget_exceeded');
    }
    if (costNanoUsd > MAX_COST_NANO_USD) {
      markBlocked('usage_budget_exceeded', {
        inputTokens,
        uncachedInputTokens,
        cacheReadInputTokens,
        cacheCreationInputTokens,
        outputTokens,
        costNanoUsd,
      });
      throw new RelayFailure('usage_budget_exceeded');
    }
    try {
      emitAudit({
        event: 'usage',
        request: state.requests,
        model: actualModel,
        inputTokens: usage.inputTokens,
        uncachedInputTokens: usage.uncachedInputTokens,
        cacheReadInputTokens: usage.cacheReadInputTokens,
        cacheCreationInputTokens: usage.cacheCreationInputTokens,
        outputTokens: usage.outputTokens,
        cumulativeInputTokens: inputTokens,
        cumulativeUncachedInputTokens: uncachedInputTokens,
        cumulativeCacheReadInputTokens: cacheReadInputTokens,
        cumulativeCacheCreationInputTokens: cacheCreationInputTokens,
        cumulativeOutputTokens: outputTokens,
        estimatedCostUsdAtPeak: formatUsd(costNanoUsd),
        budgetEnforcement: 'relay_local_guard',
      });
    } catch {
      markBlocked('audit_failure');
      throw new RelayFailure('audit_failure');
    }
  }

  async function consumeJsonResponse(upstream, response, controller) {
    const contentType = upstream.headers.get('content-type') ?? '';
    if (!/^application\/json(?:\s*;|$)/i.test(contentType)) {
      markBlocked('usage_missing');
      throw new RelayFailure('usage_missing');
    }
    const bytes = Buffer.from(await upstream.arrayBuffer());
    if (bytes.length > MAX_RESPONSE_BYTES) {
      markBlocked('usage_invalid');
      throw new RelayFailure('usage_invalid');
    }
    if (controller.signal.aborted) {
      markBlocked('client_cancelled');
      throw new RelayFailure('client_cancelled');
    }
    let payload;
    try {
      payload = JSON.parse(bytes.toString('utf8'));
    } catch {
      markBlocked('usage_invalid');
      throw new RelayFailure('usage_invalid');
    }
    if (!isRecord(payload)) {
      markBlocked('usage_invalid');
      throw new RelayFailure('usage_invalid');
    }
    validateResponseTools(payload.content);
    const actualModel = normalizeResponseModel(payload.model);
    const usage = readUsage(payload.usage, true);
    recordUsage(usage, actualModel);
    response.writeHead(200, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'content-length': bytes.length,
    });
    response.end(bytes);
  }

  async function consumeSseResponse(upstream, response, controller) {
    const contentType = upstream.headers.get('content-type') ?? '';
    if (!/^text\/event-stream(?:\s*;|$)/i.test(contentType)) {
      markBlocked('usage_missing');
      throw new RelayFailure('usage_missing');
    }
    if (!upstream.body) {
      markBlocked('usage_missing');
      throw new RelayFailure('usage_missing');
    }

    const reader = upstream.body.getReader();
    const cancelReader = () => {
      void reader.cancel().catch(() => undefined);
    };
    controller.signal.addEventListener('abort', cancelReader, { once: true });

    let buffer = Buffer.alloc(0);
    let started = false;
    let stopped = false;
    let finalUsage = null;
    let actualModel = null;

    response.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
      'x-accel-buffering': 'no',
    });

    const processEvent = async (eventBytes) => {
      const parsed = parseSseEvent(eventBytes);
      const event = parsed.eventName;
      const data = parsed.data;
      if (data) {
        if (event === 'message_start') {
          if (started || stopped || !isRecord(data.message)) {
            throw new RelayFailure('usage_invalid');
          }
          started = true;
          actualModel = normalizeResponseModel(data.message.model);
          // DeepSeek 的 message_start.usage 是初始 usage；仅最终 message_delta.usage 计入本次请求。
        } else if (event === 'message_delta') {
          if (!started || stopped || finalUsage) {
            throw new RelayFailure('usage_invalid');
          }
          finalUsage = readUsage(data.usage, true);
        } else if (event === 'message_stop') {
          if (!started || stopped || !finalUsage) {
            throw new RelayFailure('usage_missing');
          }
          stopped = true;
        } else if (event === 'content_block_start') {
          const block = data.content_block;
          if (
            isRecord(block) &&
            (block.type === 'tool_use'
              ? block.name !== TOOL_NAME
              : typeof block.type === 'string' &&
                /(?:^|_)tool_(?:use|result)$/.test(block.type))
          ) {
            throw new RelayFailure('provider_tool_denied');
          }
        } else if (event === 'ping') {
          // ping 事件不含调用结果或凭据，原样转发。
        }
      }
      await writeChunk(response, eventBytes);
    };

    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (controller.signal.aborted) {
          throw new RelayFailure('client_cancelled');
        }
        const chunk = Buffer.from(value);
        buffer = Buffer.concat([buffer, chunk]);
        if (buffer.length > MAX_SSE_EVENT_BYTES && !findSseDelimiter(buffer)) {
          throw new RelayFailure('usage_invalid');
        }
        let delimiter = findSseDelimiter(buffer);
        while (delimiter) {
          const eventBytes = buffer.subarray(
            0,
            delimiter.index + delimiter.length,
          );
          buffer = buffer.subarray(delimiter.index + delimiter.length);
          await processEvent(eventBytes);
          delimiter = findSseDelimiter(buffer);
        }
      }
    } finally {
      controller.signal.removeEventListener('abort', cancelReader);
      reader.releaseLock();
    }
    if (buffer.length !== 0 || !stopped || !finalUsage) {
      throw new RelayFailure('stream_incomplete');
    }
    recordUsage(finalUsage, actualModel);
    response.end();
  }

  async function handleRequest(request, response) {
    if (request.method === 'GET' && request.url === '/_health') {
      const body = JSON.stringify({ status: 'ready' });
      response.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
        'content-length': Buffer.byteLength(body),
      });
      response.end(body);
      return;
    }

    // Pi SDK 1.3.0 calls Anthropic beta.messages.create and appends this
    // fixed query. Do not forward it upstream or accept arbitrary parameters.
    if (
      request.url !== '/anthropic/v1/messages' &&
      request.url !== '/anthropic/v1/messages?beta=true'
    ) {
      jsonResponse(response, 404, 'route_not_found');
      return;
    }
    if (request.method !== 'POST') {
      response.setHeader('allow', 'POST');
      jsonResponse(response, 405, 'method_not_allowed');
      return;
    }
    if (!authenticate(request)) {
      jsonResponse(response, 401, 'unauthorized');
      return;
    }
    if (now() >= tokenExpiresAt) {
      markBlocked('token_expired');
      jsonResponse(response, 401, 'token_expired');
      return;
    }
    if (state.blockedReason) {
      jsonResponse(response, 503, state.blockedReason);
      return;
    }
    if (state.active) {
      markBlocked('concurrent_request');
      jsonResponse(response, 429, 'concurrent_request');
      return;
    }
    const contentType = request.headers['content-type'];
    if (
      typeof contentType !== 'string' ||
      !/^application\/json(?:\s*;|$)/i.test(contentType)
    ) {
      jsonResponse(response, 415, 'json_required');
      return;
    }
    const declaredLength = Number(request.headers['content-length'] ?? 0);
    if (Number.isFinite(declaredLength) && declaredLength > MAX_REQUEST_BYTES) {
      request.resume();
      jsonResponse(response, 413, 'request_too_large');
      return;
    }

    let rawBody;
    let payload;
    try {
      rawBody = await readRequestBody(request);
      payload = validateIncomingPayload(rawBody);
    } catch (error) {
      if (request.aborted || response.destroyed) {
        markBlocked('client_cancelled');
        return;
      }
      const code =
        error instanceof RelayFailure ? error.code : 'invalid_request';
      const status = error instanceof RelayFailure ? error.status : 400;
      if (error instanceof RelayFailure && error.code === 'unauthorized_tool') {
        markBlocked('unauthorized_tool');
      } else if (
        error instanceof RelayFailure &&
        error.code === 'model_denied'
      ) {
        markBlocked('model_denied');
      }
      jsonResponse(response, status, code);
      return;
    }

    // Body collection yields to the event loop. Recheck all one-shot gates
    // before any budget reservation or upstream request.
    if (request.aborted || response.destroyed) {
      markBlocked('client_cancelled');
      return;
    }
    if (now() >= tokenExpiresAt) {
      markBlocked('token_expired');
      jsonResponse(response, 401, 'token_expired');
      return;
    }
    if (state.blockedReason) {
      jsonResponse(response, 503, state.blockedReason);
      return;
    }
    if (state.active) {
      markBlocked('concurrent_request');
      jsonResponse(response, 429, 'concurrent_request');
      return;
    }

    const fingerprint = createHash('sha256').update(rawBody).digest('hex');
    if (state.fingerprints.has(fingerprint)) {
      markBlocked('duplicate_request');
      jsonResponse(response, 409, 'duplicate_request');
      return;
    }
    if (state.requests >= RELAY_LIMITS.requests) {
      markBlocked('request_limit');
      jsonResponse(response, 429, 'request_limit');
      return;
    }
    if (state.outputTokens >= RELAY_LIMITS.outputTokens) {
      markBlocked('output_budget');
      jsonResponse(response, 429, 'output_budget');
      return;
    }

    const remainingOutput = RELAY_LIMITS.outputTokens - state.outputTokens;
    const requestedMaxTokens = payload.max_tokens ?? remainingOutput;
    const maxTokens = Math.min(requestedMaxTokens, remainingOutput);
    if (maxTokens <= 0) {
      markBlocked('output_budget');
      jsonResponse(response, 429, 'output_budget');
      return;
    }
    const upstreamPayload = {
      ...payload,
      model: MODEL_ID,
      max_tokens: maxTokens,
    };
    const upstreamBody = JSON.stringify(upstreamPayload);
    const inputUpperBound =
      Buffer.byteLength(upstreamBody) + INPUT_TOKEN_SAFETY_OVERHEAD;
    if (state.inputTokens + inputUpperBound > RELAY_LIMITS.inputTokens) {
      markBlocked('input_budget');
      jsonResponse(response, 429, 'input_budget');
      return;
    }
    const estimatedCostNanoUsd =
      BigInt(state.inputTokens + inputUpperBound) *
        PEAK_INPUT_NANO_USD_PER_TOKEN +
      BigInt(state.outputTokens + maxTokens) * PEAK_OUTPUT_NANO_USD_PER_TOKEN;
    if (estimatedCostNanoUsd > MAX_COST_NANO_USD) {
      markBlocked('cost_budget');
      jsonResponse(response, 429, 'cost_budget');
      return;
    }

    state.active = true;
    state.fingerprints.add(fingerprint);
    state.requests += 1;
    const controller = new AbortController();
    let upstreamStarted = false;
    let settled = false;
    const onClientClose = () => {
      if (upstreamStarted && !settled && !response.writableEnded) {
        controller.abort();
        markBlocked('client_cancelled');
      }
    };
    const onRequestAbort = () => {
      if (upstreamStarted && !settled) {
        controller.abort();
        markBlocked('client_cancelled');
      }
    };
    response.once('close', onClientClose);
    request.once('aborted', onRequestAbort);

    try {
      upstreamStarted = true;
      const upstream = await fetchImpl(UPSTREAM_URL, {
        method: 'POST',
        headers: {
          accept: payload.stream ? 'text/event-stream' : 'application/json',
          'anthropic-version': ANTHROPIC_VERSION,
          'content-type': 'application/json',
          'x-api-key': options.upstreamApiKey,
        },
        body: upstreamBody,
        redirect: 'manual',
        cache: 'no-store',
        credentials: 'omit',
        signal: controller.signal,
      });
      if (controller.signal.aborted) {
        markBlocked('client_cancelled');
        throw new RelayFailure('client_cancelled');
      }
      if (upstream.status >= 300 && upstream.status < 400) {
        markBlocked('upstream_redirect');
        throw new RelayFailure('upstream_redirect');
      }
      if (upstream.status !== 200) {
        markBlocked('upstream_status');
        throw new RelayFailure('upstream_status');
      }
      if (payload.stream) {
        await consumeSseResponse(upstream, response, controller);
      } else {
        await consumeJsonResponse(upstream, response, controller);
      }
      settled = true;
    } catch (error) {
      if (!state.blockedReason) {
        markBlocked(
          error instanceof RelayFailure && BLOCK_REASONS.has(error.code)
            ? error.code
            : 'upstream_network_uncertain',
        );
      }
      const failure =
        error instanceof RelayFailure
          ? error
          : new RelayFailure('upstream_network_uncertain');
      if (!response.headersSent) {
        jsonResponse(response, failure.status, failure.code);
      } else if (!response.destroyed && !response.writableEnded) {
        response.destroy();
      }
    } finally {
      settled = true;
      response.off('close', onClientClose);
      request.off('aborted', onRequestAbort);
      state.active = false;
    }
  }

  const server = createServer((request, response) => {
    void handleRequest(request, response).catch(() => {
      markBlocked('internal_error');
      if (!response.headersSent) {
        jsonResponse(response, 500, 'relay_internal_error');
      } else if (!response.destroyed && !response.writableEnded) {
        response.destroy();
      }
    });
  });
  server.on('connect', (_request, socket) => {
    markBlocked('connect_denied');
    socket.end('HTTP/1.1 405 Method Not Allowed\r\nConnection: close\r\n\r\n');
  });
  server.on('upgrade', (_request, socket) => {
    markBlocked('upgrade_denied');
    socket.destroy();
  });

  async function listen({ host = '127.0.0.1', port = 0 } = {}) {
    if (!['127.0.0.1', '0.0.0.0'].includes(host)) {
      throw new TypeError('host must be loopback or all container interfaces');
    }
    if (!Number.isInteger(port) || port < 0 || port > 65_535) {
      throw new TypeError('port is invalid');
    }
    if (server.listening) throw new Error('relay is already listening');
    await new Promise((resolveListen, rejectListen) => {
      const onError = (error) => {
        server.off('listening', onListening);
        rejectListen(error);
      };
      const onListening = () => {
        server.off('error', onError);
        resolveListen();
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(port, host);
    });
    if (!state.readyEmitted) {
      state.readyEmitted = true;
      try {
        emitAudit({ event: 'ready' });
      } catch {
        markBlocked('audit_failure');
        await close();
        throw new RelayFailure('audit_failure', 500);
      }
    }
    return server.address();
  }

  async function close() {
    if (!server.listening) return;
    await new Promise((resolveClose, rejectClose) => {
      server.close((error) => {
        if (error) rejectClose(error);
        else resolveClose();
      });
    });
  }

  return Object.freeze({
    server,
    listen,
    close,
    snapshot,
  });
}

async function readSecretFile(filePath) {
  if (!filePath || typeof filePath !== 'string') {
    throw new TypeError('secret file path is required');
  }
  const metadata = await lstat(filePath);
  if (!metadata.isFile() || metadata.isSymbolicLink()) {
    throw new TypeError('secret path must be a regular file');
  }
  if (process.platform !== 'win32' && (metadata.mode & 0o077) !== 0) {
    throw new TypeError('secret file permissions must be 0600 or stricter');
  }
  const value = await readFile(filePath, 'utf8');
  const normalized = value.replace(/\r?\n$/, '');
  if (!normalized || /[\r\n]/.test(normalized)) {
    throw new TypeError('secret file content is invalid');
  }
  return normalized;
}

function assertCliNetworkSafety() {
  assertSafeRuntimeNetwork(process.env);
}

async function runCli() {
  assertCliNetworkSafety();
  const clientTokenFile = process.env.RETAILOPS_RELAY_CLIENT_TOKEN_FILE;
  const upstreamKeyFile = process.env.RETAILOPS_RELAY_UPSTREAM_KEY_FILE;
  const tokenExpiresAt = Number(process.env.RETAILOPS_RELAY_TOKEN_EXPIRES_AT);
  const port = Number(process.env.RETAILOPS_RELAY_PORT);
  const host = process.env.RETAILOPS_RELAY_BIND_HOST ?? '0.0.0.0';
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new TypeError('RETAILOPS_RELAY_PORT is invalid');
  }
  const [clientToken, upstreamApiKey] = await Promise.all([
    readSecretFile(clientTokenFile),
    readSecretFile(upstreamKeyFile),
  ]);
  const relay = createReadonlyModelRelay({
    clientToken,
    tokenExpiresAt,
    upstreamApiKey,
  });
  await relay.listen({ host, port });
  const stop = () => {
    void relay.close().catch(() => {
      process.exitCode = 1;
    });
  };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  void runCli().catch(() => {
    process.stderr.write('受限模型 Relay 启动失败\n');
    process.exitCode = 1;
  });
}
