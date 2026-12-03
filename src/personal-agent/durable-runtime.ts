import fs from 'node:fs';
import {
  MCP_CALL_MEMO,
  MCP_GENERATION_GRANTS_MEMO,
  McpCallIntentSchema,
  McpGenerationGrantsSchema,
  mcpDigest,
  type McpCallIntent,
} from '../mcp-contract.js';
import {
  nativeProductSource,
  type NativeProductSource,
  type NativeSourceLive,
} from './native-product-source.js';
import {
  applyQueueControl,
  type PreparedQueueCommand,
} from './queue-control.js';
import type { Context as ChordContext } from '@earendil-works/chord';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import type { Op } from '@earendil-works/chord/delta';
import { createModels, type Models } from '@earendil-works/pi-ai/models';
import {
  Harness,
  createRegistry,
  type Conversation,
  type ConversationView,
  type HarnessOptions,
  type Registry,
  type Submission,
  type SubmissionId,
  type TaskId,
  type ConversationId,
  type WatchHandle,
  type AgentChange,
  type SubmissionRecord,
  type Cursor,
  type Storage,
  AssistantEntry,
  ToolResultEntry,
  UserEntry,
  type EntryRecord,
  type EntryId,
  LiveDoc,
  ToolTask,
  type ToolTaskInput,
  type ToolTaskResult,
  type ToolTaskCheckpoint,
  type GenerationCheckpoint,
  GenerationTask,
} from '@earendil-works/pi-durable';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import {
  bindDurableInputPayload,
  validateDurableInput,
  verifyDurableInputPayload,
} from './durable-input-ledger.js';
import {
  acquireDurableDatabaseOwnership,
  type DurableDatabaseOwnership,
} from './durable-ownership.js';
import {
  DEVICE_MEMO,
  DeviceBindingSchema,
  deviceDigest,
} from './device-protocol.js';

/** Pi Durable is opt-in until MiniClaw session ownership and ACL routing land. */
export function isDurableRuntimeEnabled(
  value = process.env.MINICLAW_DURABLE_RUNTIME,
): boolean {
  return value?.trim().toLowerCase() === 'true';
}

export type DurableRuntimeOpenOptions = {
  databasePath: string;
  models?: Models;
  registry: Registry;
  settings?: HarnessOptions['settings'];
  authorizeConversationCreation?: () => void | Promise<void>;
  /** Called before each conversation lookup or mutation, including after restart. */
  authorizeConversation: (
    conversationId: ConversationId,
    operation: 'read' | 'write',
  ) => void | Promise<void>;
  /** Persist/check a MiniClaw request-ID-to-payload digest before Durable admission. */
  recordInputRequest: (
    conversationId: ConversationId,
    requestId: string,
    content: string,
  ) => void | Promise<void>;
};

export type AuthorizedConversationWatch = {
  readonly value: ConversationView;
  readonly closed: WatchHandle<ConversationView>['closed'];
  start(
    listener: (
      value: ConversationView,
      ops: readonly Op[],
      context: ChordContext,
    ) => Promise<void>,
  ): void;
  stop(): Promise<Awaited<WatchHandle<ConversationView>['closed']>>;
};

/** Native proof for product tools; no transcript contents or client claims. */
export type ProductToolSource = NativeProductSource<ConversationId>;

export type ProductToolResultRecord = {
  readonly conversationId: ConversationId;
  readonly generationTaskId: number;
  readonly submissionId: number;
  readonly toolTaskId: number;
  readonly callId: string;
  readonly toolName: string;
  readonly arguments: unknown;
  readonly outputText: string;
  readonly details?: unknown;
};

/**
 * Small host adapter around the official Pi Durable Harness. This deliberately
 * does not impersonate MiniClaw's RuntimeSession: product routing must first
 * persist the MiniClaw owner/workspace to Pi conversation mapping and enforce
 * its ACL before enabling this path for user sessions.
 */
export class PiDurableRuntimeAdapter {
  private active = false;

  /** Stop a checkpoint after a host restart without restoring model or tool
   * credentials. Native abort may resume its scheduler to finalize cancellation;
   * this owner deliberately has no providers, extensions or executable tools. */
  static async stopProductCheckpoint(options: {
    databasePath: string;
    conversationId: ConversationId;
    authorize: () => void | Promise<void>;
    verifySubmission: (record: SubmissionRecord) => void;
  }): Promise<void> {
    await options.authorize();
    if (!fs.existsSync(options.databasePath))
      throw new Error('Trusted stop checkpoint is missing');
    const adapter = await PiDurableRuntimeAdapter.open({
      databasePath: options.databasePath,
      models: createModels(),
      registry: createRegistry(),
      settings: { compaction: { enabled: false }, retry: { enabled: false } },
      authorizeConversation: (id) => {
        if (id !== options.conversationId)
          throw new Error('Stop checkpoint ownership changed');
        return options.authorize();
      },
      recordInputRequest: () => {
        throw new Error('Stop cannot admit input');
      },
    });
    try {
      const before = await adapter.productRecoverySubmissions(
        options.conversationId,
      );
      for (const submission of before) options.verifySubmission(submission);
      const conversation = await adapter.conversation(
        options.conversationId,
        'write',
      );
      await conversation.abort(BACKGROUND_CONTEXT, { background: true });
      const after = await adapter.productRecoverySubmissions(
        options.conversationId,
      );
      if (
        after.some(
          (record) =>
            record.type === 'input' &&
            !['done', 'unanswered'].includes(record.status),
        )
      )
        throw new Error('Native stop has unsettled inputs');
      const inspection = await adapter.harness.inspect(BACKGROUND_CONTEXT);
      if (
        inspection.tasks.some((task) => task.record.state.status !== 'terminal')
      )
        throw new Error('Native stop has unfinished tasks');
      await options.authorize();
    } finally {
      await adapter.close();
    }
  }

  private constructor(
    private readonly harness: Harness,
    private readonly ownership: DurableDatabaseOwnership,
    private readonly authorizeConversation: DurableRuntimeOpenOptions['authorizeConversation'],
    private readonly recordInputRequest: DurableRuntimeOpenOptions['recordInputRequest'],
    private readonly authorizeConversationCreation: DurableRuntimeOpenOptions['authorizeConversationCreation'],
    private readonly storage: Storage,
  ) {}

  static async open(
    options: DurableRuntimeOpenOptions,
  ): Promise<PiDurableRuntimeAdapter> {
    assertSupportedNodeVersion();
    const ownership = acquireDurableDatabaseOwnership(options.databasePath);
    const { databasePath } = ownership;
    let storage: Awaited<ReturnType<typeof openNodeSqliteStorage>> | undefined;
    try {
      storage = await openNodeSqliteStorage(databasePath);
      fs.chmodSync(databasePath, 0o600);
      const harness = await Harness.open(
        storage,
        {
          models: options.models ?? createModels(),
          registry: options.registry,
          ...(options.settings ? { settings: options.settings } : {}),
        } satisfies HarnessOptions,
        BACKGROUND_CONTEXT,
      );
      return new PiDurableRuntimeAdapter(
        harness,
        ownership,
        options.authorizeConversation,
        options.recordInputRequest,
        options.authorizeConversationCreation,
        storage,
      );
    } catch (error) {
      if (storage) {
        try {
          await storage.close(BACKGROUND_CONTEXT);
        } catch {
          // Preserve the initialization error as the actionable failure.
        }
      }
      ownership.release();
      throw error;
    }
  }

  /**
   * Validate MiniClaw's persisted session/owner map before enabling work. Pi
   * Durable's scheduler is Harness-wide, so callers must verify every live
   * conversation before this starts any recovered task.
   */
  async activate(
    verifyRecoveredOwnership: () => void | Promise<void>,
  ): Promise<void> {
    if (this.active) return;
    await verifyRecoveredOwnership();
    this.harness.resume();
    this.active = true;
  }

  static async openWhenEnabled(
    options: DurableRuntimeOpenOptions,
  ): Promise<PiDurableRuntimeAdapter | undefined> {
    if (!isDurableRuntimeEnabled()) return undefined;
    return PiDurableRuntimeAdapter.open(options);
  }

  private async conversation(
    id: ConversationId,
    operation: 'read' | 'write' = 'read',
  ): Promise<Conversation> {
    await this.authorizeConversation(id, operation);
    const conversation = await this.harness.conversation(
      id,
      BACKGROUND_CONTEXT,
    );
    if (!conversation) throw new Error('Durable conversation not found');
    return conversation;
  }

  async submitInput(
    id: ConversationId,
    requestId: string,
    content: string,
    whenBusy?: 'steer' | 'followUp',
  ): Promise<{ id: SubmissionId; submission: Submission }> {
    if (!this.active) {
      throw new Error(
        'Durable runtime is not active; session ownership must be verified first.',
      );
    }
    const conversation = await this.conversation(id, 'write');
    validateDurableInput(requestId, content);
    const binding = whenBusy ? JSON.stringify({ content, whenBusy }) : content;
    await this.recordInputRequest(id, requestId, binding);
    await bindDurableInputPayload(conversation, requestId, binding);
    const submission = await conversation.submit(
      { type: 'input', requestId, content, ...(whenBusy ? { whenBusy } : {}) },
      BACKGROUND_CONTEXT,
    );
    return { id: submission.id, submission };
  }

  /** One product Session owns one storage file/root; creation never resumes tasks. */
  async initializeProductRoot(
    agent: AgentChange,
    expected?: ConversationId,
  ): Promise<ConversationId> {
    if (!this.authorizeConversationCreation)
      throw new Error('Product root creation is not authorized');
    await this.authorizeConversationCreation();
    if (expected !== undefined) {
      const existing = await this.harness.conversation(
        expected,
        BACKGROUND_CONTEXT,
      );
      if (!existing) throw new Error('Trusted product checkpoint is missing');
      await this.authorizeConversation(existing.id, 'write');
      return existing.id;
    }
    const root = await this.harness.root(BACKGROUND_CONTEXT, { agent });
    await this.authorizeConversation(root.id, 'write');
    return root.id;
  }

  async productRecoverySubmissions(
    id: ConversationId,
  ): Promise<readonly SubmissionRecord[]> {
    if (this.active)
      throw new Error('Product recovery inspection must precede activation');
    await this.authorizeConversation(id, 'read');
    const conversations = await this.storage.scanConversations(
      {},
      2,
      undefined,
      BACKGROUND_CONTEXT,
    );
    if (
      conversations.next ||
      conversations.items.some((record) => record.id !== id)
    )
      throw new Error('Product storage contains a foreign conversation');
    const inspection = await this.harness.inspect(BACKGROUND_CONTEXT);
    if (inspection.tasks.some((task) => task.record.conversationId !== id))
      throw new Error('Product storage contains a foreign task');
    const result: SubmissionRecord[] = [];
    let cursor: Cursor | undefined;
    do {
      const page = await this.storage.scanSubmissions(
        { conversationId: id },
        100,
        cursor,
        BACKGROUND_CONTEXT,
      );
      result.push(...page.items);
      cursor = page.next;
    } while (cursor !== undefined);
    return result;
  }
  async verifyProductControlReceipts(
    id: ConversationId,
    controlIds: readonly string[],
  ) {
    if (this.active)
      throw new Error('Control validation must precede activation');
    await this.authorizeConversation(id, 'read');
    const expected = new Set(controlIds.map((key) => `${id}:${key}`));
    let cursor: Cursor | undefined;
    do {
      const page = await this.storage.scanDocuments(
        {
          scope: { kind: 'session' },
          kind: 'miniclaw.queue-control',
          at: 'current',
        },
        100,
        cursor,
        BACKGROUND_CONTEXT,
      );
      if (page.items.some((record) => !record.key || !expected.has(record.key)))
        throw new Error('Recovered control lacks a product intent receipt');
      cursor = page.next;
    } while (cursor !== undefined);
  }

  async verifyRecoveredProductInput(
    id: ConversationId,
    requestId: string,
    binding: string,
  ) {
    if (this.active)
      throw new Error('Recovery validation must precede activation');
    const conversation = await this.conversation(id, 'write');
    await this.recordInputRequest(id, requestId, binding);
    await bindDurableInputPayload(conversation, requestId, binding);
  }

  /** Committed Storage only: no submit, wait, resume or checkpoint mutation. */
  async committedInputResult(id: ConversationId, submissionId: SubmissionId) {
    await this.authorizeConversation(id, 'read');
    const settled = await this.storage.submission(
      submissionId,
      BACKGROUND_CONTEXT,
    );
    if (!settled || settled.conversationId !== id)
      throw new Error('Product submission not found');
    if (settled.status !== 'done' || settled.type !== 'input')
      return {
        completed: false,
        text: '',
        answerEntryId: null,
        taskId: null,
        traceId: undefined,
        reason: settled.status === 'unanswered' ? settled.reason : null,
        // pi-durable records the provider/runtime text here for model errors.
        // It is sanitized by the product projection before it reaches users.
        reasonDetail:
          settled.status === 'unanswered' && typeof settled.detail === 'string'
            ? settled.detail
            : null,
      };
    const stored = await this.storage.entry(
      id,
      settled.answer,
      BACKGROUND_CONTEXT,
    );
    if (!stored || !AssistantEntry.is(stored.entry))
      throw new Error('Trusted assistant answer checkpoint missing');
    const entry = stored.entry;
    let text = '';
    const traces = (entry.model ?? [])
      .filter((message) => message.role === 'assistant')
      .map(
        (message) =>
          (message as typeof message & { __opendot_trace_id?: unknown })
            .__opendot_trace_id,
      )
      .filter(
        (trace): trace is string =>
          typeof trace === 'string' && /^[0-9a-f]{32}$/.test(trace),
      );
    const traceId = traces.length === 1 ? traces[0] : undefined;
    for (const message of entry.model ?? [])
      if (message.role === 'assistant')
        for (const block of message.content)
          if (block.type === 'text') text += block.text;
    await this.authorizeConversation(id, 'read');
    return {
      completed: true,
      text,
      answerEntryId: settled.answer as number,
      taskId: (entry.byTaskId as number | undefined) ?? null,
      traceId,
      reason: null,
      reasonDetail: null,
    };
  }
  async waitForInputResult(id: ConversationId, submissionId: SubmissionId) {
    const submission = await this.recoverSubmission(id, submissionId);
    if (!submission) throw new Error('Product submission not found');
    await submission.wait(BACKGROUND_CONTEXT);
    return this.committedInputResult(id, submissionId);
  }

  async controlQueue(
    id: ConversationId,
    controlId: string,
    digest: string,
    prepared: PreparedQueueCommand,
    authorize: (mutating: boolean) => boolean | void,
    mustExist = false,
  ) {
    return applyQueueControl(
      await this.conversation(id, 'write'),
      controlId,
      digest,
      prepared,
      authorize,
      mustExist,
    );
  }

  async abortProductTask(
    id: ConversationId,
    taskId: number,
    verifyOnly = false,
  ) {
    await this.authorizeConversation(id, 'write');
    const task = await this.harness.getTask(
      taskId as TaskId,
      BACKGROUND_CONTEXT,
    );
    if (!task || task.conversationId !== id)
      throw new Error('Abort task scope unavailable');
    if (verifyOnly) {
      if (!task.abortRequested && task.state.status !== 'terminal')
        throw new Error('Product abort receipt is ahead of checkpoint');
      return;
    }
    await this.harness.abortTask(taskId as TaskId, BACKGROUND_CONTEXT);
  }

  /** Read committed task ancestry; never infer dispatch authority from a client stream. */
  async productToolGeneration(id: ConversationId, taskId: number) {
    return (await this.productToolAncestry(id, taskId)).at(-1)!;
  }
  async productToolAncestry(
    id: ConversationId,
    taskId: number,
  ): Promise<number[]> {
    await this.authorizeConversation(id, 'read');
    const seen = new Set<number>();
    let current = taskId;
    for (let depth = 0; depth < 32; depth++) {
      if (seen.has(current)) throw new Error('Device task ancestry is invalid');
      seen.add(current);
      const task = await this.harness.getTask(
        current as TaskId,
        BACKGROUND_CONTEXT,
      );
      if (
        !task ||
        task.conversationId !== id ||
        task.background ||
        task.abortRequested ||
        ['terminal', 'completing'].includes(task.state.status)
      )
        throw new Error('Device task is not active');
      if (task.owner === undefined) return [...seen];
      current = Number(task.owner);
    }
    throw new Error('Device task ancestry exceeds its bound');
  }

  /** Bind a native tool to inputs the current generation actually consumed.
   * Queued follow-ups are not read merely because their admission succeeded.
   * The caller must take taskId from native ToolAPI and still verify product
   * receipt/Group authority; this read never grants execution permission. */
  async productToolSource(
    id: ConversationId,
    taskId: number,
  ): Promise<ProductToolSource> {
    return nativeProductSource({
      ...this.nativeSourceAccess(id, taskId),
      kind: 'tool',
    });
  }

  /** Read committed model-issued Tool Results for this exact native submission.
   * A submission may cross several GenerationTasks as Pi Durable runs tool
   * rounds. The entry interval is anchored at its admitted user entry and ends
   * at the active generation's assistant checkpoint, so results from another
   * submission/task are never trusted. */
  async productToolResults(
    id: ConversationId,
    taskId: number,
  ): Promise<readonly ProductToolResultRecord[]> {
    const source = await this.productToolSource(id, taskId);
    if (source.inputs.length !== 1)
      throw new Error('Product tool result recovery requires one native submission');
    const generation = await this.harness.getTask(
      source.generationTaskId as TaskId,
      BACKGROUND_CONTEXT,
    );
    if (
      !generation ||
      generation.conversationId !== id ||
      generation.kind !== GenerationTask.definition.name ||
      generation.background ||
      !['running', 'waiting'].includes(generation.state.status)
    )
      throw new Error('Native Product generation is not active');
    const checkpoint = generation.state.checkpoint as GenerationCheckpoint;
    if (
      checkpoint.phase !== 'tools' ||
      !Array.isArray(checkpoint.tools) ||
      checkpoint.tools.length > 64 ||
      new Set(checkpoint.tools.map(Number)).size !== checkpoint.tools.length ||
      !checkpoint.tools.map(Number).includes(source.toolTaskId)
    )
      throw new Error('Native Product tool result checkpoint is unavailable');
    const assistantRecord = await this.storage.entry(
      id,
      checkpoint.assistant,
      BACKGROUND_CONTEXT,
    );
    if (
      !assistantRecord ||
      !AssistantEntry.is(assistantRecord.entry) ||
      Number(assistantRecord.entry.byTaskId) !== source.generationTaskId
    )
      throw new Error('Native Product assistant tool-call checkpoint is unavailable');

    const submissionEntry = await this.storage.entry(
      id,
      source.inputs[0]!.entryId as EntryId,
      BACKGROUND_CONTEXT,
    );
    if (!submissionEntry || !UserEntry.is(submissionEntry.entry))
      throw new Error('Native Product submission entry is unavailable');

    const entries: EntryRecord[] = [];
    let cursor: Cursor | undefined;
    let reachedAssistant = false;
    for (let pageNumber = 0; pageNumber < 8; pageNumber++) {
      const page = await this.storage.scanEntries(
        {
          conversationId: id,
          minEntryId: source.inputs[0]!.entryId as EntryId,
          maxEntryId: checkpoint.assistant,
          order: 'ascending',
        },
        256,
        cursor,
        BACKGROUND_CONTEXT,
      );
      entries.push(...page.items);
      if (entries.length > 2048)
        throw new Error('Native Product submission history exceeds its bound');
      if (page.items.some((record) => Number(record.id) === Number(checkpoint.assistant)))
        reachedAssistant = true;
      if (!page.next) break;
      cursor = page.next;
    }
    if (
      entries.length === 0 ||
      Number(entries[0]?.id) !== Number(source.inputs[0]!.entryId) ||
      !reachedAssistant
    )
      throw new Error('Native Product submission history is incomplete');
    const userEntries = entries.filter((record) => UserEntry.is(record));
    if (
      userEntries.length !== 1 ||
      Number(userEntries[0]?.id) !== Number(source.inputs[0]!.entryId)
    )
      throw new Error('Native Product result range contains another submission');

    const callsByAssistant = new Map<
      number,
      Map<string, { generationTaskId: number; name: string; arguments: unknown }>
    >();
    for (const record of entries) {
      if (!AssistantEntry.is(record)) continue;
      const generationTaskId = Number(record.byTaskId);
      if (!Number.isSafeInteger(generationTaskId) || generationTaskId <= 0)
        throw new Error('Native Product assistant task identity is invalid');
      const owner = await this.harness.getTask(generationTaskId as TaskId, BACKGROUND_CONTEXT);
      if (
        !owner ||
        owner.conversationId !== id ||
        owner.kind !== GenerationTask.definition.name ||
        owner.background
      )
        throw new Error('Native Product assistant generation ownership changed');
      const calls = (record.model ?? []).flatMap((message) =>
        message.role === 'assistant'
          ? message.content.filter((block) => block.type === 'toolCall')
          : [],
      );
      const byCallId = new Map<string, { generationTaskId: number; name: string; arguments: unknown }>();
      for (const call of calls) {
        if (byCallId.has(call.id))
          throw new Error('Native Product assistant has duplicate tool call IDs');
        byCallId.set(call.id, {
          generationTaskId,
          name: call.name,
          arguments: call.arguments,
        });
      }
      callsByAssistant.set(Number(record.id), byCallId);
    }

    const records: ProductToolResultRecord[] = [];
    for (const record of entries) {
      if (!ToolResultEntry.is(record)) continue;
      const toolTaskId = Number(record.byTaskId);
      if (!Number.isSafeInteger(toolTaskId) || toolTaskId <= 0)
        throw new Error('Native Product tool result task identity is invalid');
      const task = await this.harness.getTask(toolTaskId as TaskId, BACKGROUND_CONTEXT);
      if (
        !task ||
        task.conversationId !== id ||
        task.kind !== ToolTask.definition.name
      )
        throw new Error('Native Product ToolTask ownership changed');
      const input = task.input as ToolTaskInput;
      if (input.kind !== 'model') continue;
      const assistantCall = callsByAssistant.get(Number(input.assistant))?.get(input.callId);
      if (!assistantCall) continue;
      if (Number(task.owner) !== assistantCall.generationTaskId)
        throw new Error('Native Product ToolTask assistant ownership changed');
      if (
        task.state.status !== 'terminal' ||
        task.state.outcome.status !== 'completed'
      )
        continue;
      const result = task.state.outcome.result as ToolTaskResult;
      const entryId = 'entryId' in result ? result.entryId : undefined;
      if (
        (result.kind !== undefined && result.kind !== 'model') ||
        entryId === undefined ||
        Number(entryId) !== Number(record.id)
      )
        throw new Error('Native Product ToolTask result entry is invalid');
      const messages = record.model ?? [];
      if (messages.length !== 1 || messages[0]?.role !== 'toolResult')
        throw new Error('Native Product ToolResultEntry transcript is invalid');
      const message = messages[0];
      if (
        message.toolCallId !== input.callId ||
        message.toolName !== assistantCall.name
      )
        throw new Error('Native Product ToolResultEntry does not match its tool call');
      const text = message.content.find((part) => part.type === 'text');
      if (!text || text.type !== 'text')
        throw new Error('Native Product ToolResultEntry has no text payload');
      records.push({
        conversationId: id,
        generationTaskId: assistantCall.generationTaskId,
        submissionId: source.inputs[0]!.submissionId,
        toolTaskId,
        callId: input.callId,
        toolName: assistantCall.name,
        arguments: assistantCall.arguments,
        outputText: text.text,
        details: message.details,
      });
    }
    const after = await this.productToolSource(id, taskId);
    if (
      after.conversationId !== source.conversationId ||
      after.generationTaskId !== source.generationTaskId ||
      after.toolTaskId !== source.toolTaskId ||
      JSON.stringify(after.inputs) !== JSON.stringify(source.inputs)
    )
      throw new Error('Native Product result source changed during recovery');
    await this.authorizeConversation(id, 'read');
    return records;
  }

  /**
   * Read only the already committed successful tool results cited by one exact
   * completed Submission. This does not activate or resume a Harness. The
   * caller must supply a current, task-scoped authorization check binding this
   * conversation, Submission and exact Tool Call IDs; it is checked before and
   * after the native read so a blocked source Session is never reactivated.
   */
  async completedProductToolResults(
    id: ConversationId,
    submissionId: number,
    expectedToolCallIds: readonly string[],
    authorizeRead: () => void | Promise<void>,
  ): Promise<readonly ProductToolResultRecord[]> {
    if (!this.active) throw new Error('Completed Product result reads require an active owner');
    if (!Number.isSafeInteger(submissionId) || submissionId <= 0
      || expectedToolCallIds.length < 1 || expectedToolCallIds.length > 32
      || expectedToolCallIds.some((callId) => typeof callId !== 'string' || callId.length < 1 || callId.length > 128)
      || new Set(expectedToolCallIds).size !== expectedToolCallIds.length)
      throw new Error('Completed Product result binding is invalid');
    await authorizeRead();
    const settled = await this.storage.submission(submissionId as SubmissionId, BACKGROUND_CONTEXT);
    if (!settled || settled.conversationId !== id || settled.type !== 'input' || settled.status !== 'done'
      || !Number.isSafeInteger(Number(settled.entry)) || !Number.isSafeInteger(Number(settled.answer)))
      throw new Error('Completed Product Submission is unavailable');
    const input = await this.storage.entry(id, settled.entry as EntryId, BACKGROUND_CONTEXT);
    const answer = await this.storage.entry(id, settled.answer as EntryId, BACKGROUND_CONTEXT);
    if (!input || !UserEntry.is(input.entry) || !answer || !AssistantEntry.is(answer.entry))
      throw new Error('Completed Product Submission endpoints are unavailable');
    const answerTaskId = Number(answer.entry.byTaskId);
    if (!Number.isSafeInteger(answerTaskId) || answerTaskId <= 0)
      throw new Error('Completed Product answer task identity is invalid');
    const answerTask = await this.harness.getTask(answerTaskId as TaskId, BACKGROUND_CONTEXT);
    if (!answerTask || answerTask.conversationId !== id || answerTask.kind !== GenerationTask.definition.name
      || answerTask.background || answerTask.state.status !== 'terminal')
      throw new Error('Completed Product answer is not owned by a terminal native generation');

    const entries: EntryRecord[] = [];
    let cursor: Cursor | undefined;
    let reachedAnswer = false;
    for (let pageNumber = 0; pageNumber < 8; pageNumber++) {
      const page = await this.storage.scanEntries({
        conversationId: id,
        minEntryId: settled.entry as EntryId,
        maxEntryId: settled.answer as EntryId,
        order: 'ascending',
      }, 256, cursor, BACKGROUND_CONTEXT);
      entries.push(...page.items);
      if (entries.length > 2048) throw new Error('Completed Product result range exceeds its bound');
      if (page.items.some((record) => Number(record.id) === Number(settled.answer))) reachedAnswer = true;
      if (!page.next) break;
      cursor = page.next;
    }
    if (entries.length === 0 || Number(entries[0]?.id) !== Number(settled.entry) || !reachedAnswer
      || entries.filter((record) => UserEntry.is(record)).length !== 1)
      throw new Error('Completed Product result range is incomplete or crosses a Submission');

    const callsByAssistant = new Map<number, Map<string, { generationTaskId: number; name: string; arguments: unknown }>>();
    for (const record of entries) {
      if (!AssistantEntry.is(record)) continue;
      const generationTaskId = Number(record.byTaskId);
      const generation = Number.isSafeInteger(generationTaskId) && generationTaskId > 0
        ? await this.harness.getTask(generationTaskId as TaskId, BACKGROUND_CONTEXT)
        : undefined;
      if (!generation || generation.conversationId !== id || generation.kind !== GenerationTask.definition.name
        || generation.background || generation.state.status !== 'terminal')
        throw new Error('Completed Product generation ownership changed');
      const calls = (record.model ?? []).flatMap((message) => message.role === 'assistant'
        ? message.content.filter((block) => block.type === 'toolCall') : []);
      const byCallId = new Map<string, { generationTaskId: number; name: string; arguments: unknown }>();
      for (const call of calls) {
        if (byCallId.has(call.id)) throw new Error('Completed Product assistant has duplicate Tool Call IDs');
        byCallId.set(call.id, { generationTaskId, name: call.name, arguments: call.arguments });
      }
      callsByAssistant.set(Number(record.id), byCallId);
    }

    const records: ProductToolResultRecord[] = [];
    for (const record of entries) {
      if (!ToolResultEntry.is(record)) continue;
      const toolTaskId = Number(record.byTaskId);
      const task = Number.isSafeInteger(toolTaskId) && toolTaskId > 0
        ? await this.harness.getTask(toolTaskId as TaskId, BACKGROUND_CONTEXT)
        : undefined;
      if (!task || task.conversationId !== id || task.kind !== ToolTask.definition.name)
        throw new Error('Completed Product ToolTask ownership changed');
      const nativeInput = task.input as ToolTaskInput;
      if (nativeInput.kind !== 'model') continue;
      const call = callsByAssistant.get(Number(nativeInput.assistant))?.get(nativeInput.callId);
      if (!call || Number(task.owner) !== call.generationTaskId) continue;
      if (task.state.status !== 'terminal' || task.state.outcome.status !== 'completed') continue;
      const result = task.state.outcome.result as ToolTaskResult;
      const resultEntryId = 'entryId' in result ? result.entryId : undefined;
      if ((result.kind !== undefined && result.kind !== 'model') || resultEntryId === undefined
        || Number(resultEntryId) !== Number(record.id))
        throw new Error('Completed Product ToolTask result entry is invalid');
      const messages = record.model ?? [];
      if (messages.length !== 1 || messages[0]?.role !== 'toolResult')
        throw new Error('Completed Product ToolResult transcript is invalid');
      const message = messages[0];
      if (message.toolCallId !== nativeInput.callId || message.toolName !== call.name)
        throw new Error('Completed Product ToolResult does not match its native call');
      if (!expectedToolCallIds.includes(nativeInput.callId)) continue;
      const text = message.content.find((part) => part.type === 'text');
      if (!text || text.type !== 'text') throw new Error('Completed Product ToolResult has no text payload');
      records.push({
        conversationId: id,
        generationTaskId: call.generationTaskId,
        submissionId,
        toolTaskId,
        callId: nativeInput.callId,
        toolName: call.name,
        arguments: call.arguments,
        outputText: text.text,
        details: message.details,
      });
    }
    if (records.length !== expectedToolCallIds.length
      || expectedToolCallIds.some((callId) => records.filter((item) => item.callId === callId).length !== 1))
      throw new Error('A cited native Tool Result is missing or ambiguous');
    await authorizeRead();
    const after = await this.storage.submission(submissionId as SubmissionId, BACKGROUND_CONTEXT);
    if (!after || after.conversationId !== settled.conversationId || after.status !== settled.status
      || after.type !== settled.type || after.entry !== settled.entry || after.answer !== settled.answer
      || after.requestId !== settled.requestId)
      throw new Error('Completed Product Submission changed during result recovery');
    return records;
  }

  /** Observation metadata is read from the native tool-call checkpoint, never
   * from model arguments. Failure only suppresses trace association. */
  async productToolObservationTrace(
    id: ConversationId,
    taskId: number,
    callId: string,
    source: ProductToolSource,
  ): Promise<string> {
    try {
      const task = await this.harness.getTask(
        taskId as TaskId,
        BACKGROUND_CONTEXT,
      );
      if (!task || task.conversationId !== id) return '';
      const input = task.input as ToolTaskInput;
      if (input.kind !== 'model' || input.callId !== callId) return '';
      const record = await this.storage.entry(
        id,
        input.assistant,
        BACKGROUND_CONTEXT,
      );
      if (
        !record ||
        !AssistantEntry.is(record.entry) ||
        Number(record.entry.byTaskId) !== source.generationTaskId
      )
        return '';
      const messages = (record.entry.model ?? []).filter(
        (message) =>
          message.role === 'assistant' &&
          message.content.some(
            (block) => block.type === 'toolCall' && block.id === callId,
          ),
      );
      if (messages.length !== 1) return '';
      const trace = (
        messages[0] as (typeof messages)[0] & { __opendot_trace_id?: unknown }
      ).__opendot_trace_id;
      const current = await this.productToolSource(id, taskId);
      if (
        current.generationTaskId !== source.generationTaskId ||
        JSON.stringify(current.inputs) !== JSON.stringify(source.inputs)
      )
        return '';
      return typeof trace === 'string' && /^[0-9a-f]{32}$/.test(trace)
        ? trace
        : '';
    } catch {
      return '';
    }
  }

  /** A model/IPC claim is insufficient: verify committed ToolTask call, repaired
   * arguments, original consumed inputs and both native grant/intent memos. */
  async verifyMcpToolIntent(
    intent: McpCallIntent,
    inputBindings: readonly { requestId: string; binding: string }[],
  ): Promise<void> {
    const parsed = McpCallIntentSchema.parse(intent);
    if (parsed.source.runtime !== 'pi-durable')
      throw new Error('Native Durable MCP source required');
    const source = parsed.source,
      id = source.conversation_id as ConversationId;
    const actual = await this.productToolSource(id, source.tool_task_id);
    if (
      mcpDigest(await this.productToolAncestry(id, source.tool_task_id)) !==
      mcpDigest(source.ancestor_task_ids)
    )
      throw new Error('MCP native task ancestry changed');
    if (
      new Set(inputBindings.map((row) => row.requestId)).size !==
        inputBindings.length ||
      inputBindings.length !== source.inputs.length
    )
      throw new Error('MCP product input bindings unavailable');
    for (const input of source.inputs) {
      const binding = inputBindings.find(
        (row) => row.requestId === input.request_id,
      );
      if (!binding) throw new Error('MCP product input binding unavailable');
      await verifyDurableInputPayload(
        this.storage,
        id,
        input.request_id,
        binding.binding,
      );
    }
    if (
      actual.generationTaskId !== source.generation_task_id ||
      mcpDigest(
        actual.inputs.map((input) => ({
          submission_id: input.submissionId,
          request_id: input.requestId,
          entry_id: input.entryId,
        })),
      ) !== mcpDigest(source.inputs)
    )
      throw new Error('MCP native input source changed');
    const task = await this.harness.getTask(
      source.tool_task_id as TaskId,
      BACKGROUND_CONTEXT,
    );
    const memo = McpCallIntentSchema.safeParse(task?.memos?.[MCP_CALL_MEMO]);
    if (
      !task ||
      task.state.status !== 'running' ||
      !memo.success ||
      mcpDigest(memo.data) !== mcpDigest(parsed)
    )
      throw new Error('MCP intent has no matching trusted memo');
    const checkpoint = task.state.checkpoint as ToolTaskCheckpoint;
    if (
      checkpoint.phase !== 'execute' ||
      mcpDigest(checkpoint.arguments) !== parsed.arguments_digest
    )
      throw new Error('MCP arguments differ from native execution intent');
    const input = task.input as ToolTaskInput;
    let call;
    if (input.kind === 'nested') call = input.call;
    else {
      const record = await this.storage.entry(
        id,
        input.assistant,
        BACKGROUND_CONTEXT,
      );
      if (!record || !AssistantEntry.is(record.entry))
        throw new Error('MCP assistant call checkpoint unavailable');
      const message = record.entry.model?.[0];
      if (message?.role === 'assistant')
        call = message.content.find(
          (block) => block.type === 'toolCall' && block.id === input.callId,
        );
    }
    if (
      !call ||
      call.type !== 'toolCall' ||
      call.id !== source.call_id ||
      call.name !== parsed.registered_name
    )
      throw new Error('MCP original native call changed');
    const generation = await this.harness.getTask(
      source.generation_task_id as TaskId,
      BACKGROUND_CONTEXT,
    );
    const grants = McpGenerationGrantsSchema.safeParse(
      generation?.memos?.[MCP_GENERATION_GRANTS_MEMO],
    );
    const {
      operation: _operation,
      call_id: _id,
      arguments_digest: _args,
      source: _source,
      ...expected
    } = parsed;
    if (
      !grants.success ||
      !grants.data.some(
        (grant) =>
          mcpDigest(grant) ===
          mcpDigest({
            ...expected,
            ...(source.member ? { member: source.member } : {}),
          }),
      )
    )
      throw new Error('MCP grant was not frozen for the native generation');
    await this.authorizeConversation(id, 'read');
  }
  async productGenerationSource(id: ConversationId, taskId: number) {
    const source = await nativeProductSource({
      ...this.nativeSourceAccess(id, taskId),
      kind: 'generation',
    });
    return {
      conversationId: id,
      taskId,
      generationTaskId: source.generationTaskId,
      inputs: source.inputs,
      attempt: source.attempt,
    };
  }
  private nativeSourceAccess(id: ConversationId, taskId: number) {
    return {
      conversationId: id,
      taskId,
      generationKind: GenerationTask.definition.name,
      toolKind: ToolTask.definition.name,
      liveVersion: LiveDoc.definition.version,
      task: (task: number) =>
        this.storage.task(task as TaskId, BACKGROUND_CONTEXT),
      submission: (submission: number) =>
        this.storage.submission(submission as SubmissionId, BACKGROUND_CONTEXT),
      readLive: async () => {
        const record = await this.storage.findDocument(
          {
            kind: LiveDoc.definition.kind,
            scope: { kind: 'conversation', conversationId: id },
          },
          'current',
          BACKGROUND_CONTEXT,
        );
        const doc =
          record &&
          (await this.storage.document(
            record.id,
            'current',
            BACKGROUND_CONTEXT,
          ));
        return doc
          ? {
              version: doc.version,
              value: doc.value as unknown as NativeSourceLive,
            }
          : undefined;
      },
      active: () => this.active,
      authorize: () => this.authorizeConversation(id, 'read'),
    };
  }
  async configureProductAgent(id: ConversationId, change: AgentChange) {
    await (
      await this.conversation(id, 'write')
    ).configure(change, BACKGROUND_CONTEXT);
  }
  async verifyActiveDeviceTask(
    id: ConversationId,
    taskId: number,
    commandId: string,
    paramsDigest: string,
    generationId: number,
  ) {
    if ((await this.productToolGeneration(id, taskId)) !== generationId)
      throw new Error('Device generation binding changed');
    const task = await this.harness.getTask(
      taskId as TaskId,
      BACKGROUND_CONTEXT,
    );
    const memo = DeviceBindingSchema.safeParse(task?.memos?.[DEVICE_MEMO]);
    if (
      !memo.success ||
      memo.data.id !== commandId ||
      memo.data.conversation_id !== id ||
      memo.data.tool_task_id !== taskId ||
      deviceDigest(memo.data) !== paramsDigest
    )
      throw new Error('Device intent has no matching trusted memo');
    await this.authorizeConversation(id, 'read');
  }

  async abortConversation(id: ConversationId): Promise<void> {
    if (!this.active) throw new Error('Durable runtime is not active');
    const conversation = await this.conversation(id, 'write');
    await conversation.abort(BACKGROUND_CONTEXT);
  }

  async snapshot(id: ConversationId): Promise<unknown> {
    const conversation = await this.conversation(id, 'read');
    return conversation.context(BACKGROUND_CONTEXT);
  }

  /** Fresh committed structural snapshot; acquiring/stopping a reader runs no work. */
  async view(id: ConversationId): Promise<ConversationView> {
    const watch = await this.watchConversation(id);
    try {
      return watch.value;
    } finally {
      await watch.stop();
    }
  }

  /**
   * Return a Durable snapshot plus exact ordered updates. Re-check read ACL
   * before every delivered frame so revocation stops a connected client too.
   */
  async watchConversation(
    id: ConversationId,
  ): Promise<AuthorizedConversationWatch> {
    const conversation = await this.conversation(id, 'read');
    const watch = await conversation.watch(BACKGROUND_CONTEXT);
    return {
      value: watch.value,
      closed: watch.closed,
      start: (listener) =>
        watch.start(async (value, ops, context) => {
          await this.authorizeConversation(id, 'read');
          await listener(value, ops, context);
        }),
      stop: () => watch.stop(),
    };
  }

  async recoverSubmission(
    conversationId: ConversationId,
    submissionId: SubmissionId,
  ): Promise<Submission | undefined> {
    if (!this.active) {
      throw new Error(
        'Durable runtime is not active; session ownership must be verified first.',
      );
    }
    await this.authorizeConversation(conversationId, 'read');
    const submission = await this.harness.submission(
      submissionId,
      BACKGROUND_CONTEXT,
    );
    if (!submission) return undefined;
    // Harness.submission is session-wide. Verify its conversation owner before
    // returning a handle, so an opaque ID cannot cross the MiniClaw ACL edge.
    const record = await submission.status(BACKGROUND_CONTEXT);
    return record.conversationId === conversationId ? submission : undefined;
  }

  async close(): Promise<void> {
    await this.harness.close(BACKGROUND_CONTEXT);
    this.ownership.release();
  }
}

function assertSupportedNodeVersion(): void {
  const [major = 0, minor = 0] = process.versions.node
    .split('.')
    .slice(0, 2)
    .map(Number);
  if (major < 22 || (major === 22 && minor < 19)) {
    throw new Error(
      'Pi Durable requires Node.js >=22.19.0; keep this session on the existing runtime.',
    );
  }
}
