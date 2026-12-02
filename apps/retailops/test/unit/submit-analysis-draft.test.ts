import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  SqliteBatchRepository,
  SqliteDraftRepository,
  SqliteDraftRevisionRepository,
  SqliteEvidenceRepository,
  SqliteOperationRepository,
  SqlitePolicyRepository,
  SqliteProductRepository,
  createRetailOpsValidationMarkdownSnapshot,
  openRetailOpsDatabase,
  withRetailOpsTransaction,
} from '../../src/index.js';
import { DraftRevisionApplicationService } from '../../src/application/use-cases/freeze-draft-revision.js';
import { calculateMarkdownCandidates } from '../../src/domain/decision/markdown-calculation.js';
import { submitAnalysisDraft } from '../../src/application/use-cases/submit-analysis-draft.js';
import type { SubmitAnalysisDraftDependencies, TrustedAnalysisToolResult } from '../../src/application/use-cases/submit-analysis-draft.js';
import {
  analysisBatchFixture,
  analysisEvidenceFixture,
  analysisPolicyFixture,
  analysisProductFixture,
  analysisScopeFixture,
} from '../fixtures/analysis-scenarios.js';

const roots: string[] = [];
const openDatabases: ReturnType<typeof openRetailOpsDatabase>[] = [];
const sessionId = 'session-retail-06-fixture';
const taskId = 'task-retail-06-fixture';
const idempotencyKey = 'retail-06-submit-call-01';
const digest = (letter: string) => 'sha256:' + letter.repeat(64);

afterEach(() => {
  for (const database of openDatabases.splice(0)) database.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'retail-06-submit-'));
  roots.push(root);
  const database = openRetailOpsDatabase(join(root, 'retail.sqlite'));
  openDatabases.push(database);
  const repositories = {
    products: new SqliteProductRepository(database),
    batches: new SqliteBatchRepository(database),
    policies: new SqlitePolicyRepository(database),
    evidence: new SqliteEvidenceRepository(database),
    drafts: new SqliteDraftRepository(database),
    operations: new SqliteOperationRepository(database),
  };
  repositories.evidence.save(analysisEvidenceFixture);
  repositories.products.save(analysisProductFixture);
  repositories.batches.save(analysisBatchFixture);
  repositories.policies.save(analysisPolicyFixture);
  const revisions = new SqliteDraftRevisionRepository(database);
  const revisionService = new DraftRevisionApplicationService(repositories, revisions);
  let callOrdinal = 0;
  const transaction = ((action: () => unknown) =>
    withRetailOpsTransaction(database, action as () => never)) as SubmitAnalysisDraftDependencies['transaction'];
  const dependencies = {
    repositories,
    revisions,
    revisionService,
    scope: analysisScopeFixture,
    sessionId,
    taskId,
    submitCallId: 'submit-call-' + (++callOrdinal),
    idempotencyKey,
    trustedResults: new Map<string, TrustedAnalysisToolResult>(),
    authorize: vi.fn(),
    now: () => new Date('2026-12-02T00:00:00.000Z'),
    transaction,
  };
  return { database, repositories, revisions, revisionService, dependencies };
}

function trustedResult(input: {
  resultRef: string;
  toolCallId: string;
  toolName: TrustedAnalysisToolResult['binding']['toolName'];
  result: unknown;
  evidenceIds?: string[];
}): TrustedAnalysisToolResult {
  return {
    binding: {
      sessionId,
      taskId,
      submissionId: 21,
      generationTaskId: 11,
      toolTaskId: 12,
      resultRef: input.resultRef,
      toolCallId: input.toolCallId,
      toolName: input.toolName,
      resultDigest: digestAnalysis(input.result),
      argumentsDigest: digest('b'),
      evidenceIds: input.evidenceIds ?? [analysisEvidenceFixture.id],
      sourceKinds: ['SIMULATED'],
      observedAt: [analysisEvidenceFixture.observedAt],
      freshness: 'CURRENT',
    },
    argumentsDigest: digest('b'),
    result: input.result,
  };
}

function seedBatchRead(dependencies: ReturnType<typeof setup>['dependencies'], overrides: Record<string, unknown> = {}) {
  const evidenceItem = {
    id: analysisEvidenceFixture.id,
    sourceKind: analysisEvidenceFixture.sourceKind,
    observedAt: analysisEvidenceFixture.observedAt,
    ageDays: 1,
    freshness: 'CURRENT',
  };
  const result = {
    status: 'FOUND',
    product: analysisProductFixture,
    batch: analysisBatchFixture,
    sellability: { status: 'ELIGIBLE', reason: 'BEFORE_EXPIRY_AND_QUALITY_PASS' },
    provenance: {
      batch: { status: 'AVAILABLE', items: [evidenceItem] },
      product: { status: 'AVAILABLE', items: [evidenceItem] },
    },
    freshnessRule: { basis: 'evidence.observedAt', maxAgeDays: 7 },
    ...overrides,
  };
  const item = trustedResult({
    resultRef: 'result-batch-01',
    toolCallId: 'tool-batch-01',
    toolName: 'retailops_get_batch',
    result,
  });
  dependencies.trustedResults.set(item.binding.resultRef, item);
  return item;
}

function digestAnalysis(value: unknown): string {
  // Match the exported host-side canonical result digest function.
  return createDigest(value);
}

import { digestAnalysisData as createDigest } from '../../src/application/use-cases/submit-analysis-draft.js';

const noActionCommand = {
  disposition: 'NO_ACTION' as const,
  rationale: '当前证据不足以支持调价，继续观察。',
  uncertainties: ['需求仅为归一化历史估算'],
  resultRefs: ['result-batch-01'],
};

describe('RETAIL-06 controlled analysis Draft submission', () => {
  it('persists an immutable NO_ACTION revision in DRAFTED and cannot enter approval lifecycle', () => {
    const context = setup();
    seedBatchRead(context.dependencies);

    const result = submitAnalysisDraft(noActionCommand, context.dependencies);

    expect(result).toMatchObject({ status: 'DRAFTED', disposition: 'NO_ACTION', revision: 1, idempotentReplay: false });
    expect(context.repositories.drafts.findById(result.draftId)).toMatchObject({ status: 'DRAFTED', operationIds: [] });
    const revision = context.revisions.findLatestRevision(result.draftId);
    expect(revision).toMatchObject({ initialStatus: 'DRAFTED', content: { operations: [], analysisDecision: { disposition: 'NO_ACTION' } } });
    expect(() => context.revisionService.transition({
      draftId: result.draftId,
      revision: 1,
      eventId: 'attempt-approve-no-action',
      toStatus: 'RISK_REVIEW',
      trace: { taskId, sessionId, toolCallIds: ['approval-attempt'] },
    })).toThrow('NO_ACTION Drafts remain DRAFTED');
    expect(context.dependencies.authorize).toHaveBeenCalledTimes(2);
  });

  it('replays an identical idempotency key without duplicate Drafts and rejects changed input', () => {
    const context = setup();
    seedBatchRead(context.dependencies);
    const first = submitAnalysisDraft(noActionCommand, context.dependencies);
    context.dependencies.submitCallId = 'submit-call-different-tool-id';
    const second = submitAnalysisDraft(noActionCommand, context.dependencies);
    expect(second.idempotentReplay).toBe(true);
    expect(context.database.prepare('SELECT id FROM drafts').all()).toHaveLength(1);
    expect(context.database.prepare('SELECT draft_id FROM draft_revisions').all()).toHaveLength(1);
    expect(() => submitAnalysisDraft({ ...noActionCommand, rationale: '改用不同理由' }, context.dependencies))
      .toThrow('Idempotency key was already used with different input');
    expect(context.repositories.drafts.findById(first.draftId)?.analysisDecision?.rationale).toBe(noActionCommand.rationale);
  });

  it('requires current Batch facts and rejects unknown, cross-scope, stale and non-persisted Evidence results', () => {
    const context = setup();
    expect(() => submitAnalysisDraft(noActionCommand, context.dependencies))
      .toThrow('Tool Result is absent');

    const rejectedContext = setup();
    const rejected = trustedResult({
      resultRef: 'result-rejected-batch',
      toolCallId: 'tool-batch-rejected',
      toolName: 'retailops_get_batch',
      result: { status: 'REJECTED', code: 'NOT_FOUND', message: 'Batch unavailable' },
    });
    rejectedContext.dependencies.trustedResults.set(rejected.binding.resultRef, rejected);
    expect(() => submitAnalysisDraft({
      ...noActionCommand,
      resultRefs: [rejected.binding.resultRef],
    }, rejectedContext.dependencies)).toThrow('result status is not valid');
    expect(rejectedContext.database.prepare('SELECT id FROM drafts').all()).toHaveLength(0);

    const productOnly = trustedResult({
      resultRef: 'result-batch-01', toolCallId: 'tool-product-01', toolName: 'retailops_get_product',
      result: { status: 'FOUND', product: analysisProductFixture, evidenceIds: [analysisEvidenceFixture.id] },
    });
    context.dependencies.trustedResults.set(productOnly.binding.resultRef, productOnly);
    expect(() => submitAnalysisDraft(noActionCommand, context.dependencies))
      .toThrow('Product Evidence alone is insufficient');

    const crossScope = trustedResult({
      resultRef: 'result-batch-01', toolCallId: 'tool-batch-01', toolName: 'retailops_get_batch',
      result: {
        status: 'FOUND',
        product: analysisProductFixture,
        batch: { ...analysisBatchFixture, id: 'different-batch' },
        sellability: { status: 'ELIGIBLE', reason: 'BEFORE_EXPIRY_AND_QUALITY_PASS' },
        provenance: { batch: { status: 'AVAILABLE', items: [] }, product: { status: 'AVAILABLE', items: [] } },
        freshnessRule: { basis: 'evidence.observedAt', maxAgeDays: 7 },
      },
    });
    context.dependencies.trustedResults.set(crossScope.binding.resultRef, crossScope);
    expect(() => submitAnalysisDraft(noActionCommand, context.dependencies)).toThrow('authorized scope');

    const staleContext = setup();
    const stale = seedBatchRead(staleContext.dependencies, {
      provenance: {
        batch: { status: 'AVAILABLE', items: [{ id: analysisEvidenceFixture.id, sourceKind: 'SIMULATED', observedAt: analysisEvidenceFixture.observedAt, ageDays: 1, freshness: 'STALE' }] },
        product: { status: 'AVAILABLE', items: [{ id: analysisEvidenceFixture.id, sourceKind: 'SIMULATED', observedAt: analysisEvidenceFixture.observedAt, ageDays: 1, freshness: 'CURRENT' }] },
      },
    });
    staleContext.dependencies.trustedResults.set(stale.binding.resultRef, stale);
    expect(() => submitAnalysisDraft(noActionCommand, staleContext.dependencies)).toThrow('digest, freshness or result status');

    const missingEvidenceContext = setup();
    const missingEvidence = trustedResult({
      resultRef: 'result-batch-01', toolCallId: 'tool-batch-01', toolName: 'retailops_get_batch',
      result: {
        status: 'FOUND',
        product: analysisProductFixture,
        batch: { ...analysisBatchFixture, evidenceIds: ['not-persisted'] },
        sellability: { status: 'ELIGIBLE', reason: 'BEFORE_EXPIRY_AND_QUALITY_PASS' },
        provenance: { batch: { status: 'AVAILABLE', items: [] }, product: { status: 'AVAILABLE', items: [] } },
        freshnessRule: { basis: 'evidence.observedAt', maxAgeDays: 7 },
      },
      evidenceIds: ['not-persisted'],
    });
    missingEvidenceContext.dependencies.trustedResults.set(missingEvidence.binding.resultRef, missingEvidence);
    expect(() => submitAnalysisDraft(noActionCommand, missingEvidenceContext.dependencies)).toThrow('Evidence record is not persisted');
  });

  it('rejects a native Batch result bound to another Task', () => {
    const context = setup();
    const batch = seedBatchRead(context.dependencies);
    context.dependencies.trustedResults.set(batch.binding.resultRef, {
      ...batch,
      binding: { ...batch.binding, taskId: 'submission-foreign-task' },
    });
    expect(() => submitAnalysisDraft(noActionCommand, context.dependencies))
      .toThrow('belongs to another Task');
    expect(context.database.prepare('SELECT id FROM drafts').all()).toHaveLength(0);
  });

  it('rejects Batch content changed after the trusted read and unresolved quality/expiry facts', () => {
    const changed = setup();
    seedBatchRead(changed.dependencies);
    changed.repositories.batches.save({
      ...analysisBatchFixture,
      expiry: { basis: 'DATE_ONLY', value: '2026-12-09', timeZone: 'UTC' },
    });
    expect(() => submitAnalysisDraft(noActionCommand, changed.dependencies)).toThrow('differ from the current');

    const unresolved = setup();
    const unknownQuality = {
      ...analysisBatchFixture,
      qualityStatus: 'UNKNOWN',
      stockBalance: {
        physicalOnHand: { value: '0', unitCode: 'EACH' },
        unavailable: { value: '0', unitCode: 'EACH' },
        availableToSell: { value: '0', unitCode: 'EACH' },
        reserved: { value: '0', unitCode: 'EACH' },
      },
    };
    unresolved.repositories.batches.save(unknownQuality as any);
    const item = seedBatchRead(unresolved.dependencies, {
      batch: unknownQuality,
      sellability: { status: 'UNRESOLVED', reason: 'UNKNOWN_QUALITY' },
    });
    unresolved.dependencies.trustedResults.set(item.binding.resultRef, item);
    expect(() => submitAnalysisDraft(noActionCommand, unresolved.dependencies)).toThrow('Expiry/quality status is incomplete');
  });

  it('rechecks frozen Product/Batch/Evidence inside the persistence transaction', () => {
    const context = setup();
    seedBatchRead(context.dependencies);
    const transaction = context.dependencies.transaction;
    context.dependencies.transaction = ((action: () => unknown) => {
      context.repositories.batches.save({
        ...analysisBatchFixture,
        expiry: { basis: 'DATE_ONLY', value: '2026-12-09', timeZone: 'UTC' },
      });
      return transaction(action as never);
    }) as SubmitAnalysisDraftDependencies['transaction'];

    expect(() => submitAnalysisDraft(noActionCommand, context.dependencies))
      .toThrow('Authorized Product/Batch/Policy changed before Draft persistence');
    expect(context.database.prepare('SELECT id FROM drafts').all()).toHaveLength(0);
    expect(context.database.prepare('SELECT draft_id FROM draft_revisions').all()).toHaveLength(0);
  });

  it('creates a DRAFTED ACTION_PROPOSED Operation only from the trusted SIMULATED calculation', () => {
    const context = setup();
    const batch = seedBatchRead(context.dependencies);
    const product = trustedResult({
      resultRef: 'result-product-01', toolCallId: 'tool-product-01', toolName: 'retailops_get_product',
      result: { status: 'FOUND', product: analysisProductFixture, evidenceIds: [analysisEvidenceFixture.id] },
    });
    const rawInput = createRetailOpsValidationMarkdownSnapshot({
      batch: analysisBatchFixture as any,
      policy: analysisPolicyFixture as any,
      asOf: { basis: 'DATE_ONLY', value: '2026-12-02', timeZone: 'UTC' },
      signal: new AbortController().signal,
    });
    const calculation = calculateMarkdownCandidates(rawInput);
    const markdownResult = {
      status: 'PROPOSAL',
      result: calculation,
      businessApproval: 'REQUIRED',
      executionAuthority: 'NONE',
      dataClassification: 'SIMULATED',
      sourceKinds: ['SIMULATED'],
    };
    const markdown = trustedResult({
      resultRef: 'result-markdown-01', toolCallId: 'tool-markdown-01', toolName: 'retailops_measure_markdown',
      result: markdownResult,
    });
    for (const item of [product, markdown])
      context.dependencies.trustedResults.set(item.binding.resultRef, item);
    const proposal = submitAnalysisDraft({
      disposition: 'ACTION_PROPOSED',
      rationale: '临期且模拟政策计算通过，形成待审查的调价候选。',
      uncertainties: ['价格与成本来自 SIMULATED fixture'],
      resultRefs: [product.binding.resultRef, batch.binding.resultRef, markdown.binding.resultRef],
      proposal: { resultRef: markdown.binding.resultRef, candidateOrdinal: calculation.candidates[0]!.inputOrdinal },
    }, context.dependencies);
    expect(proposal).toMatchObject({ status: 'DRAFTED', disposition: 'ACTION_PROPOSED' });
    const draft = context.repositories.drafts.findById(proposal.draftId)!;
    expect(draft).toMatchObject({ status: 'DRAFTED', operationIds: [expect.any(String)] });
    const operation = context.repositories.operations.findById(draft.operationIds[0]!);
    expect(operation).toMatchObject({ status: 'PROPOSED', kind: 'MARKDOWN_PROPOSAL', draftId: proposal.draftId });
    expect(context.revisions.findLatestRevision(proposal.draftId)?.initialStatus).toBe('DRAFTED');
  });

  it('binds a second-batch markdown fixture to its exact non-legacy policy revision', () => {
    const secondBatch = {
      ...analysisBatchFixture,
      id: 'batch-retailops-non-expiring-fixture',
      expiry: { basis: 'DATE_ONLY', value: '2027-06-30', timeZone: 'UTC' },
    } as any;
    const secondPolicy = {
      ...analysisPolicyFixture,
      id: 'policy-retailops-non-expiring-fixture',
      revision: 'policy-fixture-v2',
    } as any;
    const args = {
      batch: secondBatch,
      policy: secondPolicy,
      asOf: { basis: 'DATE_ONLY' as const, value: '2026-12-02', timeZone: 'UTC' },
      signal: new AbortController().signal,
    };
    expect(() => createRetailOpsValidationMarkdownSnapshot(args)).toThrow('identity mismatch');
    const authorizedScope = {
      productId: analysisProductFixture.id,
      batchId: secondBatch.id,
      policyId: secondPolicy.id,
      policyRevision: secondPolicy.revision,
    };
    const snapshot = createRetailOpsValidationMarkdownSnapshot({
      ...args,
      authorizedScope,
    });
    expect(snapshot.inputSnapshot.batchId).toBe(secondBatch.id);
    expect(snapshot.batch.expiry.value).toBe('2027-06-30');
    expect(snapshot.discountPolicy.source).toMatchObject({
      policyId: secondPolicy.id,
      policyRevision: secondPolicy.revision,
    });
    expect(snapshot.discountList.source).toMatchObject({
      policyId: secondPolicy.id,
      policyRevision: secondPolicy.revision,
    });
    expect(() => createRetailOpsValidationMarkdownSnapshot({
      ...args,
      authorizedScope: {
        ...authorizedScope,
        productId: 'other-product',
      },
    })).toThrow('identity mismatch');
  });

  it('rolls back the Draft when revision persistence fails inside the transaction', () => {
    const context = setup();
    seedBatchRead(context.dependencies);
    vi.spyOn(context.revisions, 'appendRevision').mockImplementation(() => { throw new Error('synthetic persistence failure'); });
    expect(() => submitAnalysisDraft(noActionCommand, context.dependencies)).toThrow('synthetic persistence failure');
    vi.restoreAllMocks();
    expect(context.database.prepare('SELECT id FROM drafts').all()).toHaveLength(0);
  });
  it('rolls back Draft, Operation and Revision when ACTION revision persistence fails', () => {
    const context = setup();
    const batch = seedBatchRead(context.dependencies);
    const rawInput = createRetailOpsValidationMarkdownSnapshot({
      batch: analysisBatchFixture as any,
      policy: analysisPolicyFixture as any,
      asOf: { basis: 'DATE_ONLY', value: '2026-12-02', timeZone: 'UTC' },
      signal: new AbortController().signal,
    });
    const calculation = calculateMarkdownCandidates(rawInput);
    const markdown = trustedResult({
      resultRef: 'result-markdown-01',
      toolCallId: 'tool-markdown-01',
      toolName: 'retailops_measure_markdown',
      result: {
        status: 'PROPOSAL',
        result: calculation,
        businessApproval: 'REQUIRED',
        executionAuthority: 'NONE',
        dataClassification: 'SIMULATED',
        sourceKinds: ['SIMULATED'],
      },
    });
    context.dependencies.trustedResults.set(markdown.binding.resultRef, markdown);
    vi.spyOn(context.revisions, 'appendRevision').mockImplementation(() => { throw new Error('synthetic persistence failure'); });
    expect(() => submitAnalysisDraft({
      disposition: 'ACTION_PROPOSED',
      rationale: 'Synthetic rollback probe.',
      uncertainties: ['SIMULATED inputs'],
      resultRefs: [batch.binding.resultRef, markdown.binding.resultRef],
      proposal: { resultRef: markdown.binding.resultRef, candidateOrdinal: calculation.candidates[0]!.inputOrdinal },
    }, context.dependencies)).toThrow('synthetic persistence failure');
    vi.restoreAllMocks();
    expect(context.database.prepare('SELECT id FROM drafts').all()).toHaveLength(0);
    expect(context.database.prepare('SELECT id FROM operations').all()).toHaveLength(0);
    expect(context.database.prepare('SELECT draft_id FROM draft_revisions').all()).toHaveLength(0);
  });

});
