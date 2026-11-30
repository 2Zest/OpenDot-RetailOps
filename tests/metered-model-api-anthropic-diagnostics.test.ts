import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ProviderStreams } from '@earendil-works/pi-ai';
import { anthropicMessagesApi } from '@earendil-works/pi-ai/api/anthropic-messages.lazy';
import { meteredModelApi } from '../src/personal-agent/metered-model-api.js';
import {
  readDurableValidationBudget,
  reserveDurableValidationModelRequest,
} from '../src/personal-agent/durable-validation-budget.js';

const roots: string[] = [];
const sessionId = '5e8f82e1-65f8-4bb1-8f03-23abc7c3c136';
const configFingerprint = 'c'.repeat(64);
const model: Parameters<ProviderStreams['stream']>[0] = {
  id: 'synthetic-deepseek-flash',
  name: 'Synthetic DeepSeek Flash',
  provider: 'deepseek',
  api: 'anthropic-messages',
  baseUrl: 'https://provider.invalid/anthropic',
  reasoning: false,
  input: ['text'],
  contextWindow: 128000,
  maxTokens: 256,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
};

function store() {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), 'durable-usage-evidence-'),
  );
  roots.push(root);
  const storeDir = path.join(root, 'db');
  fs.mkdirSync(storeDir, { mode: 0o700 });
  return storeDir;
}

function sse(inputUsage?: unknown, deltaUsage?: unknown) {
  const event = (name: string, data: unknown) =>
    `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
  const packets = [
    event('message_start', {
      type: 'message_start',
      message: {
        id: 'msg_fixture',
        type: 'message',
        role: 'assistant',
        model: model.id,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: inputUsage ?? {
          input_tokens: 10,
          output_tokens: 0,
          cache_read_input_tokens: 2,
          cache_creation_input_tokens: 1,
        },
      },
    }),
    event('content_block_start', {
      type: 'content_block_start',
      index: 0,
      content_block: { type: 'text', text: '' },
    }),
    event('content_block_delta', {
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'text_delta', text: 'fixture reply' },
    }),
    event('content_block_stop', {
      type: 'content_block_stop',
      index: 0,
    }),
    event('message_delta', {
      type: 'message_delta',
      delta: { stop_reason: 'end_turn', stop_sequence: null },
      usage: deltaUsage ?? { output_tokens: 4 },
    }),
    event('message_stop', { type: 'message_stop' }),
  ];
  return packets.join('');
}

function makeCall(storeDir: string) {
  return meteredModelApi(
    anthropicMessagesApi(),
    () => {},
    (_context, request) =>
      reserveDurableValidationModelRequest({
        storeDir,
        sessionId,
        configFingerprint,
        modelId: model.id,
        request,
      }),
  );
}

async function runOrdinary(response: Response, observed: { result?: unknown }) {
  const api = meteredModelApi(
    anthropicMessagesApi(),
    () => {},
    () => undefined,
    () => ({
      finished(result) {
        observed.result = result;
      },
    }),
  );
  const output = api.streamSimple(
    model,
    {
      messages: [
        { role: 'user', content: 'ordinary synthetic probe', timestamp: 0 },
      ],
    },
    {
      apiKey: 'synthetic-fixture-only',
      fetch: async () => response,
      maxTokens: 256,
    },
  );
  return output.result();
}

async function run(storeDir: string, response: Response) {
  const api = makeCall(storeDir);
  const output = api.streamSimple(
    model,
    { messages: [{ role: 'user', content: 'synthetic probe', timestamp: 0 }] },
    {
      apiKey: 'synthetic-fixture-only',
      fetch: async () => response,
      maxTokens: 256,
    },
  );
  return output.result();
}

function ledger(storeDir: string) {
  return readDurableValidationBudget({ storeDir, configFingerprint });
}

afterEach(() => {
  for (const root of roots.splice(0))
    fs.rmSync(root, { recursive: true, force: true });
});

describe('locked Pi Anthropic SSE usage diagnostics', () => {
  it('settles message_start input/cache and message_delta output exactly once', async () => {
    const storeDir = store();
    const reply = await run(
      storeDir,
      new Response(sse(), {
        headers: { 'content-type': 'text/event-stream' },
      }),
    );
    expect(reply.stopReason).toBe('stop');
    expect(reply.usage).toMatchObject({
      input: 10,
      output: 4,
      cacheRead: 2,
      cacheWrite: 1,
    });
    const current = ledger(storeDir);
    expect(current.calls[0]).toMatchObject({
      state: 'confirmed',
      usage: { input: 10, output: 4, cacheRead: 2, cacheWrite: 1 },
    });
    expect(current.diagnostics).toEqual([]);
  });

  it('keeps complete usage available for ordinary no-budget calls', async () => {
    const observed: { result?: unknown } = {};
    const reply = await runOrdinary(
      new Response(sse(), {
        headers: { 'content-type': 'text/event-stream' },
      }),
      observed,
    );
    expect(reply.stopReason).toBe('stop');
    expect(reply.usage).toMatchObject({
      input: 10,
      output: 4,
      cacheRead: 2,
      cacheWrite: 1,
    });
    expect(observed.result).toMatchObject({
      kind: 'done',
      usageEvidence: 'complete',
      usage: { input: 10, output: 4, cacheRead: 2, cacheWrite: 1 },
    });
  });

  it('preserves ordinary no-budget responses while reporting missing usage as unknown', async () => {
    const observed: { result?: unknown } = {};
    const reply = await runOrdinary(
      new Response(sse({ output_tokens: 0 }, { output_tokens: 4 }), {
        headers: { 'content-type': 'text/event-stream' },
      }),
      observed,
    );
    expect(reply.stopReason).toBe('stop');
    expect(observed.result).toMatchObject({
      kind: 'done',
      usageEvidence: 'missing',
      diagnosticCodes: ['usage_missing'],
    });
    expect(observed.result).not.toHaveProperty('usage');
  });

  it('preserves ordinary no-budget responses while reporting invalid usage without zeros', async () => {
    const observed: { result?: unknown } = {};
    const reply = await runOrdinary(
      new Response(
        sse(
          {
            input_tokens: '10',
            output_tokens: 0,
            cache_read_input_tokens: -4,
          },
          { output_tokens: 4 },
        ),
        { headers: { 'content-type': 'text/event-stream' } },
      ),
      observed,
    );
    expect(reply.stopReason).toBe('stop');
    expect(observed.result).toMatchObject({
      kind: 'done',
      usageEvidence: 'invalid',
      diagnosticCodes: ['usage_invalid'],
    });
    expect(observed.result).not.toHaveProperty('usage');
  });

  it('fails closed and records missing usage when final output usage is absent', async () => {
    const storeDir = store();
    const reply = await run(
      storeDir,
      new Response(sse(undefined, {}), {
        headers: { 'content-type': 'text/event-stream' },
      }),
    );
    expect(reply.stopReason).toBe('error');
    expect(reply.errorMessage).toBe('MODEL_ACCOUNTING_UNCERTAIN');
    expect(ledger(storeDir).calls[0]).toMatchObject({
      state: 'uncertain',
      diagnosticCodes: ['usage_missing'],
    });
  });

  it('fails closed and records invalid provider usage without persisting token values', async () => {
    const storeDir = store();
    const reply = await run(
      storeDir,
      new Response(
        sse(
          {
            input_tokens: '10',
            output_tokens: 0,
            cache_read_input_tokens: -4,
          },
          { output_tokens: 4 },
        ),
        { headers: { 'content-type': 'text/event-stream' } },
      ),
    );
    expect(reply.stopReason).toBe('error');
    const current = ledger(storeDir);
    expect(current.calls[0]).toMatchObject({
      state: 'uncertain',
      diagnosticCodes: ['usage_invalid'],
    });
    expect(JSON.stringify(current)).not.toContain('synthetic probe');
    expect(JSON.stringify(current)).not.toContain('fixture-only');
  });

  it('classifies an Anthropic SSE error event without persisting its message', async () => {
    const storeDir = store();
    const privateMessage = 'fixture provider diagnostic only';
    const response = await run(
      storeDir,
      new Response(
        'event: error\ndata: ' +
          JSON.stringify({
            type: 'error',
            error: { type: 'overloaded_error', message: privateMessage },
          }) +
          '\n\n',
        { headers: { 'content-type': 'text/event-stream' } },
      ),
    );
    expect(response.stopReason).toBe('error');
    const current = ledger(storeDir);
    expect(current.calls[0].diagnosticCodes).toContain('provider_error');
    expect(current.calls[0].diagnosticCodes).not.toContain(
      'stream_interrupted',
    );
    expect(JSON.stringify(current)).not.toContain(privateMessage);
  });

  it('classifies provider HTTP errors and interrupted streams without recording bodies', async () => {
    const providerErrorStore = store();
    const providerError = await run(
      providerErrorStore,
      new Response(
        JSON.stringify({
          type: 'error',
          error: { type: 'overloaded_error', message: 'private provider text' },
        }),
        { status: 503, headers: { 'content-type': 'application/json' } },
      ),
    );
    expect(providerError.stopReason).toBe('error');
    expect(ledger(providerErrorStore).calls[0].diagnosticCodes).toContain(
      'provider_error',
    );
    expect(JSON.stringify(ledger(providerErrorStore))).not.toContain(
      'private provider text',
    );

    const interruptedStore = store();
    const interrupted = await run(
      interruptedStore,
      new Response(
        'event: message_start\ndata: ' +
          JSON.stringify({
            type: 'message_start',
            message: {
              id: 'msg_partial',
              type: 'message',
              role: 'assistant',
              model: model.id,
              content: [],
              stop_reason: null,
              stop_sequence: null,
              usage: {
                input_tokens: 9,
                output_tokens: 0,
                cache_read_input_tokens: 0,
                cache_creation_input_tokens: 0,
              },
            },
          }) +
          '\n\n',
        { headers: { 'content-type': 'text/event-stream' } },
      ),
    );
    expect(interrupted.stopReason).toBe('error');
    expect(ledger(interruptedStore).calls[0].diagnosticCodes).toEqual(
      expect.arrayContaining(['stream_interrupted', 'usage_missing']),
    );
  });
});
