import { afterEach, describe, expect, it } from 'vitest';
import { request as httpRequest } from 'node:http';
import { anthropicProvider } from '@earendil-works/pi-ai/providers/anthropic';
import {
  MODEL_ID,
  RELAY_LIMITS,
  TOOL_NAME,
  UPSTREAM_URL,
  createReadonlyModelRelay,
} from '../scripts/retailops-readonly-model-relay.mjs';

const CLIENT_TOKEN = 'unit-test-client-token-0123456789abcdef';
const UPSTREAM_TEST_KEY = 'unit-test-upstream-key-do-not-use';
const relays = [];

function validRequest(overrides = {}) {
  return {
    model: MODEL_ID,
    max_tokens: 100,
    messages: [{ role: 'user', content: '请读取 fixture 并总结。' }],
    tools: [
      {
        name: TOOL_NAME,
        description: '读取获准的专用 fixture',
        input_schema: {
          type: 'object',
          properties: { path: { type: 'string' } },
          required: ['path'],
        },
      },
    ],
    ...overrides,
  };
}

function jsonUpstream(payload, status = 200, headers = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'content-type': 'application/json',
      ...headers,
    },
  });
}

function messageResponse(usage = { input_tokens: 16, output_tokens: 4 }) {
  return {
    id: 'msg-test',
    type: 'message',
    role: 'assistant',
    model: MODEL_ID,
    content: [{ type: 'text', text: '合成测试回复' }],
    stop_reason: 'end_turn',
    usage,
  };
}

async function startRelay(fetchImpl, options = {}) {
  const events = [];
  const relay = createReadonlyModelRelay({
    clientToken: CLIENT_TOKEN,
    tokenExpiresAt: Date.now() + 5 * 60 * 1000,
    upstreamApiKey: UPSTREAM_TEST_KEY,
    fetchImpl,
    audit: (event) => events.push(event),
    ...options,
  });
  relays.push(relay);
  const address = await relay.listen({ host: '127.0.0.1', port: 0 });
  return { relay, events, port: address.port };
}

function requestRelay(port, body, options = {}) {
  const rawBody = typeof body === 'string' ? body : JSON.stringify(body);
  const headers = {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(rawBody),
  };
  if (options.token !== false) {
    headers['x-api-key'] = options.token ?? CLIENT_TOKEN;
  }
  Object.assign(headers, options.headers ?? {});

  return new Promise((resolve, reject) => {
    const request = httpRequest(
      {
        hostname: '127.0.0.1',
        port,
        method: options.method ?? 'POST',
        path: options.path ?? '/anthropic/v1/messages',
        headers,
      },
      (response) => {
        const chunks = [];
        response.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
        response.on('end', () =>
          resolve({
            status: response.statusCode ?? 0,
            headers: response.headers,
            text: Buffer.concat(chunks).toString('utf8'),
          }),
        );
        response.on('aborted', () =>
          resolve({
            status: response.statusCode ?? 0,
            headers: response.headers,
            text: Buffer.concat(chunks).toString('utf8'),
          }),
        );
      },
    );
    request.once('error', (error) => {
      if (options.allowDisconnect) {
        resolve({ status: 0, headers: {}, text: '', error });
      } else {
        reject(error);
      }
    });
    request.end(rawBody);
  });
}

function streamEvent(name, value) {
  return 'event: ' + name + '\ndata: ' + JSON.stringify(value) + '\n\n';
}

function delayedRequestRelay(port, body, { allowDisconnect = false } = {}) {
  const rawBody = JSON.stringify(body);
  const splitAt = Math.max(1, Math.floor(rawBody.length / 2));
  const request = httpRequest({
    hostname: '127.0.0.1',
    port,
    method: 'POST',
    path: '/anthropic/v1/messages',
    headers: {
      'content-type': 'application/json',
      'content-length': Buffer.byteLength(rawBody),
      'x-api-key': CLIENT_TOKEN,
    },
  });
  const result = new Promise((resolve, reject) => {
    request.on('response', (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
      response.on('end', () =>
        resolve({
          status: response.statusCode ?? 0,
          text: Buffer.concat(chunks).toString('utf8'),
        }),
      );
    });
    request.once('error', (error) => {
      if (allowDisconnect) {
        resolve({ status: 0, text: '', error });
      } else {
        reject(error);
      }
    });
  });
  request.flushHeaders();
  request.write(rawBody.slice(0, splitAt));
  return {
    result,
    complete() {
      request.end(rawBody.slice(splitAt));
    },
    cancel() {
      request.destroy();
    },
  };
}

function waitFor(predicate, timeoutMs = 1_000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const poll = () => {
      if (predicate()) {
        resolve();
        return;
      }
      if (Date.now() - start >= timeoutMs) {
        reject(new Error('限时内未观察到预期状态'));
        return;
      }
      setTimeout(poll, 10);
    };
    poll();
  });
}

async function disconnectAfterFirstChunk(port, body) {
  const rawBody = JSON.stringify(body);
  return new Promise((resolve, reject) => {
    let settled = false;
    const request = httpRequest(
      {
        hostname: '127.0.0.1',
        port,
        method: 'POST',
        path: '/anthropic/v1/messages',
        headers: {
          'x-api-key': CLIENT_TOKEN,
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(rawBody),
        },
      },
      (response) => {
        response.once('data', () => {
          request.destroy();
          if (!settled) {
            settled = true;
            resolve();
          }
        });
        response.once('error', () => undefined);
        response.once('aborted', () => {
          if (!settled) {
            settled = true;
            resolve();
          }
        });
      },
    );
    request.once('error', (error) => {
      if (!settled) {
        settled = true;
        reject(error);
      }
    });
    request.end(rawBody);
  });
}

afterEach(async () => {
  await Promise.all(relays.splice(0).map((relay) => relay.close()));
});

describe('只读模型 Relay', () => {
  it('仅为启动探测提供无凭据健康端点', async () => {
    let calls = 0;
    const { relay, port } = await startRelay(async () => {
      calls += 1;
      return jsonUpstream(messageResponse());
    });

    const result = await requestRelay(
      port,
      {},
      {
        method: 'GET',
        path: '/_health',
        token: false,
      },
    );

    expect(result.status).toBe(200);
    expect(JSON.parse(result.text)).toEqual({ status: 'ready' });
    expect(calls).toBe(0);
    expect(relay.snapshot().requests).toBe(0);
  });

  it('只向固定上游转发获准模型，并记录脱敏后的最终用量', async () => {
    const calls = [];
    const fetchImpl = async (url, init) => {
      calls.push({
        url: String(url),
        init,
        headers: Object.fromEntries(new Headers(init.headers).entries()),
        body: JSON.parse(init.body),
      });
      return jsonUpstream(messageResponse());
    };
    const { relay, events, port } = await startRelay(fetchImpl);

    const result = await requestRelay(port, validRequest(), {
      headers: { 'anthropic-beta': 'must-not-forward' },
    });

    expect(result.status).toBe(200);
    expect(result.text).toContain('合成测试回复');
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(UPSTREAM_URL);
    expect(calls[0].init.method).toBe('POST');
    expect(calls[0].init.redirect).toBe('manual');
    expect(calls[0].init.cache).toBe('no-store');
    expect(calls[0].init.credentials).toBe('omit');
    expect(calls[0].init.signal).toBeInstanceOf(AbortSignal);
    expect(calls[0].headers['x-api-key']).toBe(UPSTREAM_TEST_KEY);
    expect(calls[0].headers.authorization).toBeUndefined();
    expect(calls[0].headers['anthropic-beta']).toBeUndefined();
    expect(calls[0].body.model).toBe(MODEL_ID);
    expect(calls[0].body.max_tokens).toBe(100);
    expect(events[0]).toEqual({ event: 'ready' });
    expect(events[1]).toMatchObject({
      event: 'usage',
      request: 1,
      model: MODEL_ID,
      inputTokens: 16,
      outputTokens: 4,
      uncachedInputTokens: 16,
      cacheReadInputTokens: 0,
      cacheCreationInputTokens: 0,
      cumulativeInputTokens: 16,
      cumulativeUncachedInputTokens: 16,
      cumulativeCacheReadInputTokens: 0,
      cumulativeCacheCreationInputTokens: 0,
      cumulativeOutputTokens: 4,
      estimatedCostUsdAtPeak: '0.000009600',
      budgetEnforcement: 'relay_local_guard',
    });
    expect(relay.snapshot()).toMatchObject({
      requests: 1,
      inputTokens: 16,
      uncachedInputTokens: 16,
      cacheReadInputTokens: 0,
      cacheCreationInputTokens: 0,
      outputTokens: 4,
      estimatedCostUsdAtPeak: '0.000009600',
      budgetEnforcement: 'relay_local_guard',
      blockedReason: null,
    });
    const auditText = JSON.stringify(events);
    expect(auditText).not.toContain(UPSTREAM_TEST_KEY);
    expect(auditText).not.toContain('合成测试回复');
  });

  it('只接受 Pi SDK 所需的固定 beta query，不接受其他 endpoint 参数', async () => {
    let calls = 0;
    const { relay, port } = await startRelay(async () => {
      calls += 1;
      return jsonUpstream(messageResponse());
    });

    const result = await requestRelay(port, validRequest(), {
      path: '/anthropic/v1/messages?beta=true&target=other',
    });

    expect(result.status).toBe(404);
    expect(JSON.parse(result.text).code).toBe('route_not_found');
    expect(calls).toBe(0);
  });

  it('拒绝未授权客户端和非获准工具，且不发上游请求', async () => {
    let calls = 0;
    const { relay, port } = await startRelay(async () => {
      calls += 1;
      return jsonUpstream(messageResponse());
    });

    const unauthorized = await requestRelay(port, validRequest(), {
      token: 'wrong-token',
    });
    expect(unauthorized.status).toBe(401);

    const conflictingAuth = await requestRelay(port, validRequest(), {
      headers: { authorization: 'Bearer conflicting-test-value' },
    });
    expect(conflictingAuth.status).toBe(401);

    const unauthorizedTool = await requestRelay(
      port,
      validRequest({
        tools: [{ name: 'Bash', input_schema: { type: 'object' } }],
      }),
    );
    expect(unauthorizedTool.status).toBe(403);
    expect(unauthorizedTool.text).not.toContain(UPSTREAM_TEST_KEY);
    expect(calls).toBe(0);
    expect(relay.snapshot().blockedReason).toBe('unauthorized_tool');
  });

  it('拒绝 MCP、服务端工具及未配对的历史 tool_use', async () => {
    let calls = 0;
    const candidates = [
      validRequest({
        tools: [
          {
            type: 'web_search_20250305',
            name: TOOL_NAME,
            input_schema: { type: 'object' },
          },
        ],
      }),
      validRequest({ mcp_servers: [{ name: 'unauthorized' }] }),
      validRequest({
        messages: [
          { role: 'user', content: 'malformed tool use' },
          {
            role: 'assistant',
            content: [
              {
                type: 'tool_use',
                id: 'tool-read-unpaired',
                name: TOOL_NAME,
                input: { path: 'fixture-a.txt' },
              },
            ],
          },
        ],
      }),
    ];

    for (const body of candidates) {
      const { port } = await startRelay(async () => {
        calls += 1;
        return jsonUpstream(messageResponse());
      });
      const result = await requestRelay(port, body);
      expect(result.status).toBe(403);
      expect(JSON.parse(result.text).code).toBe('unauthorized_tool');
    }

    expect(calls).toBe(0);
  });

  it('允许获准文件工具往返后继续下一轮模型请求', async () => {
    let calls = 0;
    const { relay, port } = await startRelay(async () => {
      calls += 1;
      return jsonUpstream(
        messageResponse({ input_tokens: 18, output_tokens: 5 }),
      );
    });
    const continuation = validRequest({
      messages: [
        { role: 'user', content: '读取第一个 fixture' },
        {
          role: 'assistant',
          content: [
            {
              type: 'tool_use',
              id: 'tool-read-1',
              name: TOOL_NAME,
              input: { path: 'fixture-a.txt' },
            },
          ],
        },
        {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'tool-read-1',
              content: 'fixture 内容',
            },
          ],
        },
      ],
    });

    const result = await requestRelay(port, continuation);

    expect(result.status).toBe(200);
    expect(calls).toBe(1);
    expect(relay.snapshot().blockedReason).toBeNull();
    const orphanResult = validRequest({
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'unknown-tool-id',
              content: '不应接受',
            },
          ],
        },
      ],
    });
    const rejected = await requestRelay(port, orphanResult);
    expect(rejected.status).toBe(403);
    expect(calls).toBe(1);
    expect(relay.snapshot().blockedReason).toBe('unauthorized_tool');
  });

  it('拒绝 Provider 返回的未授权工具调用', async () => {
    const { relay, port } = await startRelay(async () =>
      jsonUpstream({
        ...messageResponse(),
        content: [
          { type: 'tool_use', id: 'tool-test', name: 'Bash', input: {} },
        ],
        stop_reason: 'tool_use',
      }),
    );

    const result = await requestRelay(port, validRequest());

    expect(result.status).toBe(502);
    expect(result.text).not.toContain('tool-test');
    expect(result.text).not.toContain('Bash');
    expect(relay.snapshot().blockedReason).toBe('provider_tool_denied');
  });

  it('锁定 Pi SDK 的 Anthropic endpoint、认证、model 与 SSE 可通过 Relay', async () => {
    let capturedUpstream;
    const upstreamSse =
      streamEvent('message_start', {
        type: 'message_start',
        message: {
          id: 'msg-sdk-relay',
          type: 'message',
          role: 'assistant',
          model: MODEL_ID,
          content: [],
          usage: { input_tokens: 4 },
        },
      }) +
      streamEvent('content_block_start', {
        type: 'content_block_start',
        index: 0,
        content_block: { type: 'text', text: '' },
      }) +
      streamEvent('content_block_delta', {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'text_delta', text: 'SDK 到 Relay 的合成回复' },
      }) +
      streamEvent('content_block_stop', {
        type: 'content_block_stop',
        index: 0,
      }) +
      streamEvent('message_delta', {
        type: 'message_delta',
        delta: { stop_reason: 'end_turn', stop_sequence: null },
        usage: {
          input_tokens: 4,
          cache_read_input_tokens: 3,
          output_tokens: 5,
        },
      }) +
      streamEvent('message_stop', { type: 'message_stop' });
    const { relay, port } = await startRelay(async (url, init) => {
      capturedUpstream = { url: String(url), init };
      return new Response(upstreamSse, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
    });
    let sdkRequest;
    const sdkFetch = (input, init) => {
      sdkRequest = {
        url: String(input),
        method: init.method,
        headers: Object.fromEntries(new Headers(init.headers).entries()),
        body: JSON.parse(init.body),
      };
      return globalThis.fetch(input, init);
    };
    const anthropic = anthropicProvider();
    const model = {
      ...anthropic.getModels()[0],
      id: MODEL_ID,
      baseUrl: 'http://127.0.0.1:' + String(port) + '/anthropic',
    };
    const stream = anthropic.streamSimple(
      model,
      {
        messages: [
          {
            role: 'user',
            content: [{ type: 'text', text: '用 SSE 返回一次合成回复' }],
          },
        ],
      },
      {
        apiKey: CLIENT_TOKEN,
        maxTokens: 64,
        fetch: sdkFetch,
      },
    );
    const events = [];
    for await (const event of stream) events.push(event);

    expect(sdkRequest.url).toBe(
      'http://127.0.0.1:' + String(port) + '/anthropic/v1/messages?beta=true',
    );
    expect(sdkRequest.method).toBe('POST');
    expect(sdkRequest.headers['x-api-key']).toBe(CLIENT_TOKEN);
    expect(sdkRequest.headers['anthropic-version']).toBe('2023-06-01');
    expect(sdkRequest.body).toMatchObject({
      model: MODEL_ID,
      stream: true,
      max_tokens: 64,
    });
    expect(JSON.stringify(events)).toContain('SDK 到 Relay 的合成回复');
    expect(capturedUpstream.url).toBe(UPSTREAM_URL);
    expect(capturedUpstream.init.method).toBe('POST');
    expect(capturedUpstream.init.headers['x-api-key']).toBe(UPSTREAM_TEST_KEY);
    expect(capturedUpstream.init.headers['anthropic-version']).toBe(
      '2023-06-01',
    );
    const forwarded = JSON.parse(capturedUpstream.init.body);
    expect(forwarded.model).toBe(MODEL_ID);
    expect(forwarded.stream).toBe(true);
    expect(forwarded.max_tokens).toBe(64);
    expect(relay.snapshot()).toMatchObject({
      inputTokens: 7,
      uncachedInputTokens: 4,
      cacheReadInputTokens: 3,
      outputTokens: 5,
      blockedReason: null,
    });
  });

  it('读取 SSE 最终 usage 并核算真实输入输出用量', async () => {
    const body =
      streamEvent('message_start', {
        type: 'message_start',
        message: {
          id: 'msg-stream',
          type: 'message',
          role: 'assistant',
          model: MODEL_ID,
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 23, cache_read_input_tokens: 2 },
        },
      }) +
      streamEvent('content_block_start', {
        type: 'content_block_start',
        index: 0,
        content_block: {
          type: 'tool_use',
          id: 'tool-read',
          name: TOOL_NAME,
          input: {},
        },
      }) +
      streamEvent('content_block_stop', {
        type: 'content_block_stop',
        index: 0,
      }) +
      streamEvent('message_delta', {
        type: 'message_delta',
        delta: { stop_reason: 'tool_use', stop_sequence: null },
        usage: {
          input_tokens: 23,
          cache_read_input_tokens: 7,
          cache_creation_input_tokens: 2,
          output_tokens: 7,
        },
      }) +
      streamEvent('message_stop', { type: 'message_stop' });
    const { relay, events, port } = await startRelay(
      async () =>
        new Response(body, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        }),
    );

    const result = await requestRelay(port, validRequest({ stream: true }));

    expect(result.status).toBe(200);
    expect(result.text).toContain('message_stop');
    expect(relay.snapshot()).toMatchObject({
      inputTokens: 32,
      uncachedInputTokens: 23,
      cacheReadInputTokens: 7,
      cacheCreationInputTokens: 2,
      outputTokens: 7,
      estimatedCostUsdAtPeak: '0.000018000',
      budgetEnforcement: 'relay_local_guard',
      blockedReason: null,
    });
    expect(events.at(-1)).toMatchObject({
      event: 'usage',
      inputTokens: 32,
      uncachedInputTokens: 23,
      cacheReadInputTokens: 7,
      cacheCreationInputTokens: 2,
      outputTokens: 7,
      estimatedCostUsdAtPeak: '0.000018000',
      budgetEnforcement: 'relay_local_guard',
    });
  });

  it('SSE 缺少最终累计输入用量时失败关闭', async () => {
    const body =
      streamEvent('message_start', {
        type: 'message_start',
        message: {
          id: 'msg-no-final-usage',
          type: 'message',
          role: 'assistant',
          model: MODEL_ID,
          content: [],
          usage: { input_tokens: 5 },
        },
      }) +
      streamEvent('message_delta', {
        type: 'message_delta',
        delta: { stop_reason: 'end_turn', stop_sequence: null },
        usage: { output_tokens: 2 },
      }) +
      streamEvent('message_stop', { type: 'message_stop' });
    const { relay, events, port } = await startRelay(
      async () =>
        new Response(body, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        }),
    );

    const result = await requestRelay(port, validRequest({ stream: true }), {
      allowDisconnect: true,
    });

    expect(result.text).not.toContain('message_stop');
    expect(relay.snapshot().blockedReason).toBe('usage_missing');
    expect(relay.snapshot().inputTokens).toBe(0);
    expect(events.some((event) => event.event === 'usage')).toBe(false);
  });

  it('限制令牌生命周期为十分钟，过期后不再调用上游', async () => {
    let currentTime = 10_000;
    let calls = 0;
    const { relay, port } = await startRelay(
      async () => {
        calls += 1;
        return jsonUpstream(messageResponse());
      },
      {
        now: () => currentTime,
        tokenExpiresAt: currentTime + 10 * 60 * 1000,
      },
    );

    currentTime += 10 * 60 * 1000;
    const expired = await requestRelay(port, validRequest());

    expect(expired.status).toBe(401);
    expect(JSON.parse(expired.text).code).toBe('token_expired');
    expect(calls).toBe(0);
    expect(relay.snapshot()).toMatchObject({
      requests: 0,
      blockedReason: 'token_expired',
    });
  });

  it('请求体读取期间令牌过期后不预留预算或调用上游', async () => {
    let currentTime = 10_000;
    let calls = 0;
    const { relay, port } = await startRelay(
      async () => {
        calls += 1;
        return jsonUpstream(messageResponse());
      },
      {
        now: () => currentTime,
        tokenExpiresAt: currentTime + 1_000,
      },
    );
    let receivedRequests = 0;
    const onRequest = () => {
      receivedRequests += 1;
    };
    relay.server.on('request', onRequest);
    const delayed = delayedRequestRelay(port, validRequest());

    try {
      await waitFor(() => receivedRequests === 1);
      currentTime += 1_000;
      delayed.complete();
      const result = await delayed.result;

      expect(result.status).toBe(401);
      expect(JSON.parse(result.text).code).toBe('token_expired');
      expect(calls).toBe(0);
      expect(relay.snapshot()).toMatchObject({
        requests: 0,
        inputTokens: 0,
        outputTokens: 0,
        blockedReason: 'token_expired',
        active: false,
      });
    } finally {
      relay.server.off('request', onRequest);
    }
  });

  it('延迟请求体完成前 Relay 被阻断时不再发起上游请求', async () => {
    let calls = 0;
    const { relay, port } = await startRelay(async () => {
      calls += 1;
      return jsonUpstream(messageResponse());
    });
    let receivedRequests = 0;
    const onRequest = () => {
      receivedRequests += 1;
    };
    relay.server.on('request', onRequest);
    const denied = delayedRequestRelay(
      port,
      validRequest({
        tools: [
          { name: 'unauthorized_tool', input_schema: { type: 'object' } },
        ],
      }),
    );
    const allowed = delayedRequestRelay(port, validRequest());

    try {
      await waitFor(() => receivedRequests === 2);
      denied.complete();
      await waitFor(
        () => relay.snapshot().blockedReason === 'unauthorized_tool',
      );
      allowed.complete();
      const [deniedResult, allowedResult] = await Promise.all([
        denied.result,
        allowed.result,
      ]);

      expect(deniedResult.status).toBe(403);
      expect(allowedResult.status).toBe(503);
      expect(JSON.parse(allowedResult.text).code).toBe('unauthorized_tool');
      expect(calls).toBe(0);
      expect(relay.snapshot()).toMatchObject({
        requests: 0,
        inputTokens: 0,
        outputTokens: 0,
        blockedReason: 'unauthorized_tool',
        active: false,
      });
    } finally {
      relay.server.off('request', onRequest);
    }
  });

  it('请求体尚未完成时客户端取消会锁定 Relay 且不预留预算', async () => {
    let calls = 0;
    const { relay, port } = await startRelay(async () => {
      calls += 1;
      return jsonUpstream(messageResponse());
    });
    let receivedRequests = 0;
    const onRequest = () => {
      receivedRequests += 1;
    };
    relay.server.on('request', onRequest);
    const delayed = delayedRequestRelay(port, validRequest(), {
      allowDisconnect: true,
    });

    try {
      await waitFor(() => receivedRequests === 1);
      delayed.cancel();
      await delayed.result;
      await waitFor(
        () => relay.snapshot().blockedReason === 'client_cancelled',
      );

      expect(calls).toBe(0);
      expect(relay.snapshot()).toMatchObject({
        requests: 0,
        inputTokens: 0,
        outputTokens: 0,
        blockedReason: 'client_cancelled',
        active: false,
      });
    } finally {
      relay.server.off('request', onRequest);
    }
  });

  it('客户端取消会中止上游并锁定本次 Relay', async () => {
    let upstreamSignal;
    let upstreamCancelled = false;
    const firstEvent = streamEvent('message_start', {
      type: 'message_start',
      message: {
        id: 'msg-cancel',
        type: 'message',
        role: 'assistant',
        model: MODEL_ID,
        content: [],
        usage: { input_tokens: 3 },
      },
    });
    const { relay, port } = await startRelay(async (_url, init) => {
      upstreamSignal = init.signal;
      const body = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(firstEvent));
        },
        cancel() {
          upstreamCancelled = true;
        },
      });
      return new Response(body, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
    });

    await disconnectAfterFirstChunk(port, validRequest({ stream: true }));
    await waitFor(() => relay.snapshot().blockedReason !== null);

    expect(upstreamSignal.aborted).toBe(true);
    expect(upstreamCancelled).toBe(true);
    expect(relay.snapshot().blockedReason).toBe('client_cancelled');
    expect(relay.snapshot().requests).toBe(1);
    expect(relay.snapshot().inputTokens).toBe(0);
  });

  it.each([
    ['A', 0],
    ['B', 1],
  ])(
    '延迟请求体并发到达时只预留一次上游与预算（%s请求先完成）',
    async (_label, firstIndex) => {
      let calls = 0;
      let releaseUpstream;
      const upstreamGate = new Promise((resolve) => {
        releaseUpstream = resolve;
      });
      const { relay, port } = await startRelay(async () => {
        calls += 1;
        await upstreamGate;
        return jsonUpstream(
          messageResponse({ input_tokens: 512, output_tokens: 3 }),
        );
      });
      let receivedRequests = 0;
      const onRequest = () => {
        receivedRequests += 1;
      };
      relay.server.on('request', onRequest);

      const requests = [
        delayedRequestRelay(
          port,
          validRequest({
            messages: [{ role: 'user', content: '并发请求 A' }],
          }),
        ),
        delayedRequestRelay(
          port,
          validRequest({
            messages: [{ role: 'user', content: '并发请求 B' }],
          }),
        ),
      ];
      try {
        await waitFor(() => receivedRequests === 2);
        requests[firstIndex].complete();
        await waitFor(() => calls === 1);
        requests[1 - firstIndex].complete();

        await waitFor(
          () => relay.snapshot().blockedReason === 'concurrent_request',
        );
        expect(calls).toBe(1);
        expect(relay.snapshot()).toMatchObject({
          requests: 1,
          inputTokens: 0,
          outputTokens: 0,
          active: true,
        });

        releaseUpstream();
        const results = await Promise.all(requests.map(({ result }) => result));
        expect(results.map(({ status }) => status).sort()).toEqual([200, 429]);
        expect(calls).toBe(1);
        expect(relay.snapshot()).toMatchObject({
          requests: 1,
          inputTokens: 512,
          uncachedInputTokens: 512,
          cacheReadInputTokens: 0,
          cacheCreationInputTokens: 0,
          outputTokens: 3,
          blockedReason: 'concurrent_request',
          active: false,
        });
      } finally {
        releaseUpstream();
        relay.server.off('request', onRequest);
      }
    },
  );

  it('相同请求拒绝重放，且请求数上限按上游调用计数', async () => {
    let calls = 0;
    const { relay, port } = await startRelay(async () => {
      calls += 1;
      return jsonUpstream(
        messageResponse({ input_tokens: 0, output_tokens: 0 }),
      );
    });

    const repeated = validRequest();
    expect((await requestRelay(port, repeated)).status).toBe(200);
    const replay = await requestRelay(port, repeated);
    expect(replay.status).toBe(409);
    expect(relay.snapshot().blockedReason).toBe('duplicate_request');
    expect(calls).toBe(1);

    await relay.close();
    relays.splice(relays.indexOf(relay), 1);

    let limitedCalls = 0;
    const limited = await startRelay(async () => {
      limitedCalls += 1;
      return jsonUpstream(
        messageResponse({ input_tokens: 0, output_tokens: 0 }),
      );
    });
    for (let index = 0; index < RELAY_LIMITS.requests; index += 1) {
      const request = validRequest({
        max_tokens: 1,
        messages: [{ role: 'user', content: '请求序号 ' + String(index) }],
      });
      expect((await requestRelay(limited.port, request)).status).toBe(200);
    }
    const overLimit = await requestRelay(
      limited.port,
      validRequest({
        max_tokens: 1,
        messages: [{ role: 'user', content: '第十三个不同请求' }],
      }),
    );
    expect(overLimit.status).toBe(429);
    expect(limitedCalls).toBe(RELAY_LIMITS.requests);
    expect(limited.relay.snapshot().blockedReason).toBe('request_limit');
  });

  it('在发出请求前限制输入字节估算', async () => {
    let calls = 0;
    const { relay, port } = await startRelay(async () => {
      calls += 1;
      return jsonUpstream(messageResponse());
    });

    const tooLargeForBudget = validRequest({
      messages: [
        { role: 'user', content: 'x'.repeat(RELAY_LIMITS.inputTokens) },
      ],
    });
    const result = await requestRelay(port, tooLargeForBudget);

    expect(result.status).toBe(429);
    expect(JSON.parse(result.text).code).toBe('input_budget');
    expect(calls).toBe(0);
    expect(relay.snapshot().requests).toBe(0);
    expect(relay.snapshot().blockedReason).toBe('input_budget');
  });

  it('以 Provider 最终 usage 对照本地峰值费用估算预算', async () => {
    const { relay, port } = await startRelay(async () =>
      jsonUpstream(
        messageResponse({ input_tokens: 20_000, output_tokens: 4_000 }),
      ),
    );

    const result = await requestRelay(port, validRequest({ max_tokens: 50 }));

    expect(result.status).toBe(200);
    expect(relay.snapshot()).toMatchObject({
      inputTokens: 20_000,
      uncachedInputTokens: 20_000,
      cacheReadInputTokens: 0,
      cacheCreationInputTokens: 0,
      outputTokens: 4_000,
      estimatedCostUsdAtPeak: '0.010800000',
      budgetEnforcement: 'relay_local_guard',
      blockedReason: null,
    });
    const next = await requestRelay(
      port,
      validRequest({
        max_tokens: 1,
        messages: [{ role: 'user', content: '下一次请求' }],
      }),
    );
    expect(next.status).toBe(429);
    expect(JSON.parse(next.text).code).toBe('output_budget');
  });

  it('手动处理重定向且绝不跟随到其他主机', async () => {
    let calls = 0;
    let redirectMode;
    const { relay, port } = await startRelay(async (_url, init) => {
      calls += 1;
      redirectMode = init.redirect;
      return new Response(null, {
        status: 302,
        headers: { location: 'https://example.invalid/redirect' },
      });
    });

    const result = await requestRelay(port, validRequest());

    expect(result.status).toBe(502);
    expect(result.text).not.toContain('example.invalid');
    expect(calls).toBe(1);
    expect(redirectMode).toBe('manual');
    expect(relay.snapshot().blockedReason).toBe('upstream_redirect');
  });

  it('缺少最终 usage 或网络结果不确定时停止后续调用', async () => {
    let calls = 0;
    const { relay, port } = await startRelay(async () => {
      calls += 1;
      throw new Error('敏感网络错误正文不得转发');
    });

    const first = await requestRelay(port, validRequest());
    const second = await requestRelay(
      port,
      validRequest({
        messages: [{ role: 'user', content: '不同请求' }],
      }),
    );

    expect(first.status).toBe(502);
    expect(first.text).not.toContain('敏感网络错误正文');
    expect(second.status).toBe(503);
    expect(calls).toBe(1);
    expect(relay.snapshot().blockedReason).toBe('upstream_network_uncertain');
  });
});
