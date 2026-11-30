import type { EphemeralDeviceImages } from './ephemeral-device-images.js';
import { fetch as undiciFetch } from 'undici';
import type {
  AssistantMessage,
  ProviderStreams,
  TranscriptContext,
} from '@earendil-works/pi-ai';
import { AssistantMessageEventStream } from '@earendil-works/pi-ai/utils/event-stream';

export const PRODUCT_MODEL_REQUEST_TIMEOUT_MS = 60_000;

const NETWORK_CODES = new Set([
  'UND_ERR_INVALID_ARG',
  'UND_ERR_SOCKET',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'ECONNRESET',
  'ECONNREFUSED',
  'ETIMEDOUT',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'CERT_HAS_EXPIRED',
]);
function observeAnthropicErrorEvents(
  response: Response,
  onProviderError: () => void,
): Response {
  if (!response.body) return response;
  const decoder = new TextDecoder();
  let pending = '';
  const inspectLine = (line: string) => {
    if (line.endsWith('\r')) line = line.slice(0, -1);
    if (line.startsWith('event:') && line.slice(6).trim() === 'error')
      onProviderError();
  };
  const body = response.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        pending += decoder.decode(chunk, { stream: true });
        let newline = pending.indexOf('\n');
        while (newline >= 0) {
          inspectLine(pending.slice(0, newline));
          pending = pending.slice(newline + 1);
          newline = pending.indexOf('\n');
        }
        // SSE event headers are short. Do not buffer an unbounded malformed line.
        if (pending.length > 128) pending = pending.slice(-128);
        controller.enqueue(chunk);
      },
      flush() {
        pending += decoder.decode();
        inspectLine(pending);
      },
    }),
  );
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}

function networkCode(error: unknown): string | undefined {
  let current = error;
  for (
    let depth = 0;
    depth < 8 && current && typeof current === 'object';
    depth++
  ) {
    try {
      const row = current as { code?: unknown; cause?: unknown };
      if (typeof row.code === 'string' && NETWORK_CODES.has(row.code))
        return row.code;
      current = row.cause;
    } catch {
      return undefined;
    }
  }
}

export type ModelRequestDiagnosticCode =
  | 'provider_error'
  | 'network_error'
  | 'timeout'
  | 'stream_interrupted'
  | 'caller_cancelled'
  | 'usage_missing'
  | 'usage_invalid'
  | 'budget_exceeded'
  | 'ledger_lock_conflict'
  | 'ledger_read_failure'
  | 'ledger_write_failure'
  | 'ledger_integrity_failure'
  | 'reservation_failure'
  | 'settlement_failure';
export type ModelRequestUsageEvidence = 'complete' | 'missing' | 'invalid';
export type ModelRequestResult = {
  kind: 'done' | 'error' | 'aborted';
  usage?: AssistantMessage['usage'];
  usageEvidence?: ModelRequestUsageEvidence;
  diagnosticCodes?: ModelRequestDiagnosticCode[];
};
export type ModelRequestInfo = {
  signal?: AbortSignal;
  contextWindow: number;
  maxOutputTokens: number;
  contextBytes: number;
};
/** A native generation may wait for capacity; it remains owned by Pi. */
export type ModelRequestAdmission = {
  dispatch(): void;
  settle(result: ModelRequestResult): void;
};
export type ModelRequestCharge = (
  context: TranscriptContext,
  request: ModelRequestInfo,
) => void | ModelRequestAdmission | Promise<void | ModelRequestAdmission>;
/** Optional, best-effort observations. Handles receive only timing/result data;
 * the factory may inspect the existing context to bind a verified native ID. */
export type ModelRequestObservation = {
  admitted?(at: number): void;
  dispatched?(at: number): void;
  providerRequestStarted?(at: number): void;
  firstVisibleOutput?(at: number): void;
  /** Opaque trace identity persisted with the native completed answer. */
  completedTraceId?(): string | undefined;
  finished?(
    result: ModelRequestResult,
    at: number,
    requestStarted: boolean,
  ): void;
};
export type ModelRequestObserver = (
  context: TranscriptContext,
) => ModelRequestObservation | undefined;
const admissionCode = (error: unknown, fallback: string) => {
  const code = (error as { code?: unknown })?.code;
  return typeof code === 'string' &&
    /^GROUP_(MEMBER|DISCUSSION)_[A-Z_]+$/.test(code)
    ? code
    : fallback;
};

/** Metadata/auth is not inference. Bound and charge each actual dispatch. */
export function meteredModelApi(
  api: ProviderStreams,
  authorize: () => void,
  charge: ModelRequestCharge,
  observe?: ModelRequestObserver,
  deviceImages?: EphemeralDeviceImages,
): ProviderStreams {
  const dispatch = (
    method: 'stream' | 'streamSimple',
    ...[model, context, options]: Parameters<ProviderStreams['stream']>
  ) => {
    authorize();
    let observation: ModelRequestObservation | undefined;
    try {
      observation = observe?.(context);
      observation?.admitted?.(Date.now());
    } catch {
      // Telemetry is never an admission or execution dependency.
    }
    const report = (fn: (value: ModelRequestObservation) => void) => {
      if (!observation) return;
      try {
        fn(observation);
      } catch {
        // Same rule applies to every later callback.
      }
    };
    let admission: ReturnType<ModelRequestCharge>;
    try {
      admission = charge(context, {
        signal: options?.signal,
        contextWindow: model.contextWindow,
        maxOutputTokens: options?.maxTokens ?? model.maxTokens,
        contextBytes:
          new TextEncoder().encode(JSON.stringify(context)).byteLength +
          (deviceImages?.byteBudget(context) ?? 0),
      });
    } catch (error) {
      const code = (error as { code?: unknown })?.code;
      const diagnosticCodes: ModelRequestDiagnosticCode[] = [
        code === 'budget_exceeded'
          ? 'budget_exceeded'
          : code === 'ledger_lock_conflict' ||
              code === 'ledger_read_failure' ||
              code === 'ledger_write_failure' ||
              code === 'ledger_integrity_failure'
            ? code
            : 'reservation_failure',
      ];
      report((value) =>
        value.finished?.({ kind: 'error', diagnosticCodes }, Date.now(), false),
      );
      throw error;
    }
    const output = new AssistantMessageEventStream();
    const deadline = new AbortController();
    let partial: AssistantMessage | undefined;
    let finished = false;
    let accounted = false;
    let accountingFailed = false;
    let permit: ModelRequestAdmission | void;
    let failureCode: string | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cancel: (() => void) | undefined;
    let requestStarted = false;
    let firstVisibleOutput = false;
    let providerSentError = false;
    let providerHttpStatus: number | undefined;
    const anthropicUsage = {
      messageStartSeen: false,
      inputTokensSeen: false,
      outputTokensSeen: false,
      invalid: false,
    };
    const captureAnthropicUsage = (data: unknown) => {
      if (!data || typeof data !== 'object' || Array.isArray(data)) return;
      const event = data as Record<string, unknown>;
      const readUsage = (usage: unknown, field: string): number | undefined => {
        if (!usage || typeof usage !== 'object' || Array.isArray(usage))
          return undefined;
        const value = (usage as Record<string, unknown>)[field];
        if (value === undefined || value === null) return undefined;
        if (
          typeof value !== 'number' ||
          !Number.isSafeInteger(value) ||
          value < 0
        ) {
          anthropicUsage.invalid = true;
          return undefined;
        }
        return value;
      };
      if (event.type === 'error') {
        providerSentError = true;
      } else if (event.type === 'message_start') {
        anthropicUsage.messageStartSeen = true;
        const message = event.message;
        const usage =
          message && typeof message === 'object'
            ? (message as Record<string, unknown>).usage
            : undefined;
        const input = readUsage(usage, 'input_tokens');
        anthropicUsage.inputTokensSeen = input !== undefined;
        for (const field of [
          'cache_read_input_tokens',
          'cache_creation_input_tokens',
        ])
          readUsage(usage, field);
      } else if (event.type === 'message_delta') {
        const usage = event.usage;
        const output = readUsage(usage, 'output_tokens');
        anthropicUsage.outputTokensSeen = output !== undefined;
        for (const field of [
          'input_tokens',
          'cache_read_input_tokens',
          'cache_creation_input_tokens',
        ])
          readUsage(usage, field);
      }
    };
    const anthropicUsageEvidence = (): 'complete' | 'missing' | 'invalid' => {
      if (anthropicUsage.invalid) return 'invalid';
      return anthropicUsage.messageStartSeen &&
        anthropicUsage.inputTokensSeen &&
        anthropicUsage.outputTokensSeen
        ? 'complete'
        : 'missing';
    };
    let observedFinished = false;
    const finishObservation = (result: ModelRequestResult) => {
      if (observedFinished) return;
      observedFinished = true;
      report((value) => value.finished?.(result, Date.now(), requestStarted));
    };
    const settle = (result: ModelRequestResult) => {
      if (accounted) return;
      accounted = true;
      try {
        permit?.settle(result);
        finishObservation(result);
      } catch (error) {
        accountingFailed = true;
        const code = (error as { code?: unknown })?.code;
        const knownCodes: readonly ModelRequestDiagnosticCode[] = [
          'provider_error',
          'network_error',
          'timeout',
          'stream_interrupted',
          'caller_cancelled',
          'usage_missing',
          'usage_invalid',
          'budget_exceeded',
          'ledger_lock_conflict',
          'ledger_read_failure',
          'ledger_write_failure',
          'ledger_integrity_failure',
          'reservation_failure',
          'settlement_failure',
        ];
        const diagnosticCodes = new Set(result.diagnosticCodes ?? []);
        if (
          typeof code === 'string' &&
          knownCodes.includes(code as ModelRequestDiagnosticCode)
        )
          diagnosticCodes.add(code as ModelRequestDiagnosticCode);
        if (diagnosticCodes.size === 0)
          diagnosticCodes.add('settlement_failure');
        finishObservation({
          kind: 'error',
          diagnosticCodes: [...diagnosticCodes],
        });
        throw error;
      }
    };
    // load-env installs the dispatcher from this undici package. Node's bundled
    // fetch may use a different dispatcher protocol; pair client and agent.
    const requestFetch =
      options?.fetch ??
      (undiciFetch as unknown as NonNullable<
        NonNullable<Parameters<ProviderStreams['stream']>[2]>['fetch']
      >);
    const fetch: typeof requestFetch = async (...args) => {
      if (!requestStarted) {
        requestStarted = true;
        report((value) => value.providerRequestStarted?.(Date.now()));
      }
      try {
        const response = await requestFetch(...args);
        providerHttpStatus = response.status;
        const contentType =
          response.headers.get('content-type')?.toLowerCase() ?? '';
        if (
          model.api === 'anthropic-messages' &&
          contentType.includes('text/event-stream')
        )
          return observeAnthropicErrorEvents(response, () => {
            providerSentError = true;
          });
        return response;
      } catch (error) {
        failureCode = networkCode(error);
        throw error;
      }
    };
    const timeoutMs =
      options?.timeoutMs &&
      Number.isFinite(options.timeoutMs) &&
      options.timeoutMs > 0
        ? Math.min(options.timeoutMs, PRODUCT_MODEL_REQUEST_TIMEOUT_MS)
        : PRODUCT_MODEL_REQUEST_TIMEOUT_MS;
    const fail = (
      reason: 'error' | 'aborted',
      message: string,
      diagnosticCodes?: ModelRequestDiagnosticCode[],
    ) => {
      if (finished) return;
      const codes =
        diagnosticCodes ??
        (reason === 'aborted'
          ? ['caller_cancelled' as const]
          : failureCode
            ? ['network_error' as const]
            : ['provider_error' as const]);
      const evidence =
        model.api === 'anthropic-messages' && requestStarted
          ? anthropicUsageEvidence()
          : undefined;
      const settledCodes = [...codes];
      if (evidence === 'missing') settledCodes.push('usage_missing');
      if (evidence === 'invalid') settledCodes.push('usage_invalid');
      try {
        settle({
          kind: reason,
          ...(evidence === undefined || evidence === 'complete'
            ? { usage: partial?.usage }
            : {}),
          usageEvidence: evidence,
          diagnosticCodes: settledCodes,
        });
      } catch (error) {
        message = admissionCode(error, 'MODEL_ACCOUNTING_UNCERTAIN');
      }
      finishObservation({
        kind: reason,
        ...(evidence === undefined || evidence === 'complete'
          ? { usage: partial?.usage }
          : {}),
        usageEvidence: evidence,
        diagnosticCodes: settledCodes,
      });
      finished = true;
      clearTimeout(timer);
      if (cancel) options?.signal?.removeEventListener('abort', cancel);
      const error: AssistantMessage = {
        ...(partial
          ? structuredClone(partial)
          : {
              role: 'assistant' as const,
              content: [],
              api: model.api,
              provider: model.provider,
              model: model.id,
              usage: {
                input: 0,
                output: 0,
                cacheRead: 0,
                cacheWrite: 0,
                totalTokens: 0,
                cost: {
                  input: 0,
                  output: 0,
                  cacheRead: 0,
                  cacheWrite: 0,
                  total: 0,
                },
              },
              timestamp: Date.now(),
            }),
        stopReason: reason,
        errorMessage: message,
      };
      output.push({ type: 'error', reason, error });
      output.end();
    };
    const begin = (value: ModelRequestAdmission | void) => {
      permit = value;
      if (options?.signal?.aborted) {
        fail('aborted', 'MODEL_REQUEST_CANCELLED');
        return;
      }
      authorize();
      const transformed = deviceImages?.take(context) ?? context;
      const requestContext = {
        ...transformed,
        messages: transformed.messages.map((message) => {
          if (
            message.role !== 'assistant' ||
            !('__opendot_trace_id' in message)
          )
            return message;
          const clean = { ...message } as typeof message & {
            __opendot_trace_id?: string;
          };
          delete clean.__opendot_trace_id;
          return clean;
        }),
      };
      authorize();
      permit?.dispatch();
      // A waiting generation does not consume the provider's request deadline.
      timer = setTimeout(() => {
        if (finished) return;
        deadline.abort(new Error('MODEL_REQUEST_TIMEOUT'));
        fail(
          options?.signal?.aborted ? 'aborted' : 'error',
          options?.signal?.aborted
            ? 'MODEL_REQUEST_CANCELLED'
            : 'MODEL_REQUEST_TIMEOUT',
          [options?.signal?.aborted ? 'caller_cancelled' : 'timeout'],
        );
      }, timeoutMs);
      timer.unref?.();
      cancel = () => {
        deadline.abort(new Error('MODEL_REQUEST_CANCELLED'));
        fail('aborted', 'MODEL_REQUEST_CANCELLED', ['caller_cancelled']);
      };
      options?.signal?.addEventListener('abort', cancel, { once: true });
      let source: AssistantMessageEventStream;
      try {
        const existingProviderEvent = options?.onProviderStreamEvent;
        source = api[method](model, requestContext, {
          ...options,
          onProviderStreamEvent: async (data, providerModel) => {
            if (model.api === 'anthropic-messages') captureAnthropicUsage(data);
            await existingProviderEvent?.(data, providerModel);
          },
          fetch,
          timeoutMs,
          maxRetries: 0,
          signal: options?.signal
            ? AbortSignal.any([options.signal, deadline.signal])
            : deadline.signal,
        });
        report((value) => value.dispatched?.(Date.now()));
      } catch (error) {
        clearTimeout(timer);
        settle({
          kind: 'error',
          diagnosticCodes: ['provider_error'],
        });
        throw error;
      }
      void (async () => {
        try {
          for await (const event of source) {
            if (finished) continue;
            if ('partial' in event) partial = event.partial;
            if (!firstVisibleOutput && event.type === 'text_delta') {
              firstVisibleOutput = true;
              report((value) => value.firstVisibleOutput?.(Date.now()));
            }
            if (event.type === 'done') {
              const evidence =
                model.api === 'anthropic-messages' && requestStarted
                  ? anthropicUsageEvidence()
                  : undefined;
              if (evidence && evidence !== 'complete' && permit) {
                const codes: ModelRequestDiagnosticCode[] = [
                  evidence === 'invalid' ? 'usage_invalid' : 'usage_missing',
                ];
                settle({
                  kind: 'error',
                  usageEvidence: evidence,
                  diagnosticCodes: codes,
                });
                fail(
                  'error',
                  evidence === 'invalid'
                    ? 'MODEL_USAGE_INVALID'
                    : 'MODEL_USAGE_MISSING',
                  codes,
                );
                continue;
              }
              const incompleteUsageCode =
                evidence === 'missing'
                  ? 'usage_missing'
                  : evidence === 'invalid'
                    ? 'usage_invalid'
                    : undefined;
              settle({
                kind: 'done',
                ...(evidence === undefined || evidence === 'complete'
                  ? { usage: event.message.usage }
                  : {}),
                usageEvidence: evidence,
                ...(incompleteUsageCode
                  ? { diagnosticCodes: [incompleteUsageCode] }
                  : {}),
              });
              finished = true;
            } else if (event.type === 'error') {
              const reason = event.reason === 'aborted' ? 'aborted' : 'error';
              const codes: ModelRequestDiagnosticCode[] =
                reason === 'aborted'
                  ? options?.signal?.aborted
                    ? ['caller_cancelled']
                    : ['timeout']
                  : failureCode
                    ? ['network_error']
                    : providerHttpStatus !== undefined &&
                        providerHttpStatus >= 400
                      ? ['provider_error']
                      : providerSentError
                        ? ['provider_error']
                        : ['stream_interrupted'];
              const evidence =
                model.api === 'anthropic-messages' && requestStarted
                  ? anthropicUsageEvidence()
                  : undefined;
              if (evidence === 'missing') codes.push('usage_missing');
              if (evidence === 'invalid') codes.push('usage_invalid');
              settle({
                kind: reason,
                ...(evidence === undefined || evidence === 'complete'
                  ? { usage: event.error.usage }
                  : {}),
                usageEvidence: evidence,
                diagnosticCodes: codes,
              });
              finished = true;
            }
            let forwarded = event;
            if (event.type === 'done') {
              const message = { ...event.message } as AssistantMessage & {
                __opendot_trace_id?: string;
              };
              delete message.__opendot_trace_id;
              try {
                const trace = requestStarted
                  ? observation?.completedTraceId?.()
                  : undefined;
                if (trace && /^[0-9a-f]{32}$/.test(trace))
                  message.__opendot_trace_id = trace;
              } catch {
                /* Observation cannot block the model. */
              }
              forwarded = { ...event, message };
            }
            output.push(
              forwarded.type === 'error' && failureCode
                ? {
                    ...forwarded,
                    error: {
                      ...forwarded.error,
                      errorMessage: `${forwarded.error.errorMessage ?? 'Connection error'} [${failureCode}]`,
                    },
                  }
                : forwarded,
            );
          }
        } catch (error) {
          const anthropicProviderError =
            model.api === 'anthropic-messages' && providerSentError;
          fail(
            options?.signal?.aborted ? 'aborted' : 'error',
            admissionCode(
              error,
              accountingFailed
                ? 'MODEL_ACCOUNTING_UNCERTAIN'
                : 'MODEL_PROVIDER_STREAM_ERROR',
            ),
            [
              options?.signal?.aborted
                ? 'caller_cancelled'
                : deadline.signal.aborted
                  ? 'timeout'
                  : failureCode
                    ? 'network_error'
                    : anthropicProviderError
                      ? 'provider_error'
                      : 'stream_interrupted',
            ],
          );
        } finally {
          if (!finished)
            fail(
              options?.signal?.aborted ? 'aborted' : 'error',
              'MODEL_PROVIDER_STREAM_ENDED',
              [
                options?.signal?.aborted
                  ? 'caller_cancelled'
                  : deadline.signal.aborted
                    ? 'timeout'
                    : 'stream_interrupted',
              ],
            );
          clearTimeout(timer);
          if (cancel) options?.signal?.removeEventListener('abort', cancel);
          output.end();
        }
      })();
    };
    if (admission && 'then' in admission) {
      void admission.then(begin).catch((error) => {
        fail(
          options?.signal?.aborted ? 'aborted' : 'error',
          admissionCode(error, 'MODEL_ADMISSION_FAILED'),
        );
      });
    } else {
      try {
        begin(admission);
      } catch (error) {
        clearTimeout(timer);
        settle({
          kind: 'error',
          diagnosticCodes: ['provider_error'],
        });
        throw error;
      }
    }
    return output;
  };
  return {
    ...api,
    stream: (...args) => dispatch('stream', ...args),
    streamSimple: (...args) => dispatch('streamSimple', ...args),
  };
}
