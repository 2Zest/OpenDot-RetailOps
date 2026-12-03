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
import { recordUnavailableRiskReview, reviewFrozenDraft, type TrustedRiskReviewToolResult } from '../../src/application/use-cases/review-frozen-draft.js';
import type { SubmitAnalysisDraftDependencies, TrustedAnalysisToolResult } from '../../src/application/use-cases/submit-analysis-draft.js';
import {
  analysisBatchFixture,
  analysisEvidenceFixture,
  analysisProductEvidenceFixture,
  analysisBatchEvidenceFixture,
  analysisNonExpiringBatchEvidenceFixture,
  analysisPolicyEvidenceFixture,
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
  for (const evidence of [
    analysisProductEvidenceFixture,
    analysisBatchEvidenceFixture,
    analysisNonExpiringBatchEvidenceFixture,
    analysisPolicyEvidenceFixture,
  ]) repositories.evidence.save(evidence);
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
}): TrustedAnalysisToolResult & { readonly arguments: unknown } {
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
      argumentsDigest: digestAnalysis({}),
      evidenceIds: input.evidenceIds ?? (
        input.toolName === 'retailops_get_batch'
          ? [analysisProductEvidenceFixture.id, analysisBatchEvidenceFixture.id]
          : input.toolName === 'retailops_measure_markdown'
            ? [analysisBatchEvidenceFixture.id, analysisPolicyEvidenceFixture.id]
            : [analysisProductEvidenceFixture.id]
      ),
      sourceKinds: ['SIMULATED'],
      observedAt: [analysisProductEvidenceFixture.observedAt],
      freshness: 'CURRENT',
    },
    arguments: {},
    argumentsDigest: digestAnalysis({}),
    result: input.result,
  };
}

function seedBatchRead(dependencies: ReturnType<typeof setup>['dependencies'], overrides: Record<string, unknown> = {}) {
  const productEvidenceItem = {
    id: analysisProductEvidenceFixture.id,
    sourceKind: analysisProductEvidenceFixture.sourceKind,
    observedAt: analysisProductEvidenceFixture.observedAt,
    ageDays: 1,
    freshness: 'CURRENT',
  };
  const batchEvidenceItem = {
    id: analysisBatchEvidenceFixture.id,
    sourceKind: analysisBatchEvidenceFixture.sourceKind,
    observedAt: analysisBatchEvidenceFixture.observedAt,
    ageDays: 1,
    freshness: 'CURRENT',
  };
  const result = {
    status: 'FOUND',
    product: analysisProductFixture,
    batch: analysisBatchFixture,
    sellability: { status: 'ELIGIBLE', reason: 'BEFORE_EXPIRY_AND_QUALITY_PASS' },
    provenance: {
      batch: { status: 'AVAILABLE', items: [batchEvidenceItem] },
      product: { status: 'AVAILABLE', items: [productEvidenceItem] },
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

function riskReviewDependencies(context: ReturnType<typeof setup>, businessDate = '2026-12-02') {
  const trustedResults = new Map<string, TrustedRiskReviewToolResult>();
  for (const [resultRef, item] of context.dependencies.trustedResults) {
    trustedResults.set(resultRef, {
      binding: item.binding,
      arguments: {},
      argumentsDigest: digestAnalysis({}),
      result: item.result as Record<string, unknown>,
    });
  }
  return {
    sources: context.dependencies.repositories,
    revisions: context.revisions,
    trustedResults,
    asOf: () => ({ basis: 'DATE_ONLY' as const, value: businessDate, timeZone: 'UTC' as const }),
    authorize: vi.fn(),
    transaction: context.dependencies.transaction,
    now: () => new Date(businessDate + 'T12:00:00.000Z'),
  };
}

function submitActionDraft(context: ReturnType<typeof setup>) {
  const batch = seedBatchRead(context.dependencies);
  const product = trustedResult({
    resultRef: 'result-product-risk-01', toolCallId: 'tool-product-risk-01', toolName: 'retailops_get_product',
    result: { status: 'FOUND', product: analysisProductFixture, evidenceIds: [analysisEvidenceFixture.id] },
  });
  const rawInput = createRetailOpsValidationMarkdownSnapshot({
    batch: analysisBatchFixture as any,
    policy: analysisPolicyFixture as any,
    asOf: { basis: 'DATE_ONLY' as const, value: '2026-12-02', timeZone: 'UTC' },
    signal: new AbortController().signal,
    authorizedScope: {
      productId: analysisScopeFixture.productId,
      batchId: analysisScopeFixture.batchId,
      policyId: analysisScopeFixture.policyId,
      policyRevision: analysisScopeFixture.policyRevision,
    },
  });
  const calculation = calculateMarkdownCandidates(rawInput);
  const markdown = trustedResult({
    resultRef: 'result-markdown-risk-01', toolCallId: 'tool-markdown-risk-01', toolName: 'retailops_measure_markdown',
    result: {
      status: 'PROPOSAL', result: calculation, businessApproval: 'REQUIRED', executionAuthority: 'NONE',
      dataClassification: 'SIMULATED', sourceKinds: ['SIMULATED'],
    },
  });
  for (const item of [product, markdown]) context.dependencies.trustedResults.set(item.binding.resultRef, item);
  return submitAnalysisDraft({
    disposition: 'ACTION_PROPOSED',
    rationale: '临期商品的 SIMULATED 候选，等待独立风控。',
    uncertainties: ['价格与成本来自 SIMULATED fixture'],
    resultRefs: [product.binding.resultRef, batch.binding.resultRef, markdown.binding.resultRef],
    proposal: { resultRef: markdown.binding.resultRef, candidateOrdinal: calculation.candidates[0]!.inputOrdinal },
  }, context.dependencies);
}

function expectRiskReviewError(action: () => unknown, code: string) {
  let caught: unknown;
  try {
    action();
  } catch (error) {
    caught = error;
  }
  expect(caught).toMatchObject({ code });
}

const noActionCommand = {
  disposition: 'NO_ACTION' as const,
  rationale: '当前证据不足以支持调价，继续观察。',
  uncertainties: ['需求仅为归一化历史估算'],
  resultRefs: ['result-batch-01'],
};

describe('RETAIL-06 controlled analysis Draft submission', () => {
  it('uses entity-specific Evidence IDs within one canonical SIMULATED snapshot and rejects cross-snapshot input', () => {
    const fixtureEvidence = [
      analysisProductEvidenceFixture,
      analysisBatchEvidenceFixture,
      analysisNonExpiringBatchEvidenceFixture,
      analysisPolicyEvidenceFixture,
    ];
    expect(new Set(fixtureEvidence.map((evidence) => evidence.id)).size).toBe(4);
    expect(new Set(fixtureEvidence.map((evidence) => evidence.snapshotId))).toEqual(
      new Set([fixtureEvidence[0]!.snapshotId]),
    );
    expect(fixtureEvidence.every((evidence) => evidence.sourceKind === 'SIMULATED')).toBe(true);

    const context = setup();
    const batch = seedBatchRead(context.dependencies);
    const foreignPolicyEvidence = {
      ...analysisPolicyEvidenceFixture,
      id: 'evidence-retailops-r23-policy-foreign-snapshot',
      snapshotId: 'snapshot-retailops-r23-foreign',
    };
    context.repositories.evidence.save(foreignPolicyEvidence);
    const policy = {
      ...analysisPolicyFixture,
      id: 'policy-retailops-r23-foreign-snapshot',
      revision: 'policy-r23-foreign-v1',
      evidenceIds: [foreignPolicyEvidence.id],
    };
    context.repositories.policies.save(policy);
    const foreignScope = {
      ...analysisScopeFixture,
      policyId: policy.id,
      policyRevision: policy.revision,
    };
    context.dependencies.scope = foreignScope;
    const rawInput = createRetailOpsValidationMarkdownSnapshot({
      batch: analysisBatchFixture as any,
      policy: policy as any,
      asOf: { basis: 'DATE_ONLY', value: '2026-12-02', timeZone: 'UTC' },
      signal: new AbortController().signal,
      authorizedScope: {
        productId: foreignScope.productId,
        batchId: foreignScope.batchId,
        policyId: foreignScope.policyId,
        policyRevision: foreignScope.policyRevision,
      },
    });
    const calculation = calculateMarkdownCandidates(rawInput);
    const markdown = trustedResult({
      resultRef: 'result-cross-snapshot-markdown',
      toolCallId: 'tool-cross-snapshot-markdown',
      toolName: 'retailops_measure_markdown',
      evidenceIds: [analysisBatchEvidenceFixture.id, foreignPolicyEvidence.id],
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

    expect(() => submitAnalysisDraft({
      disposition: 'ACTION_PROPOSED',
      rationale: 'Cross-snapshot Evidence must never become a trusted decision.',
      uncertainties: ['Deterministic negative test.'],
      resultRefs: [batch.binding.resultRef, markdown.binding.resultRef],
      proposal: { resultRef: markdown.binding.resultRef, candidateOrdinal: calculation.candidates[0]!.inputOrdinal },
    }, context.dependencies)).toThrow('Evidence records do not share one canonical source snapshot');
    expect(context.database.prepare('SELECT id FROM drafts').all()).toHaveLength(0);
    expect(context.database.prepare('SELECT id FROM operations').all()).toHaveLength(0);
    expect(context.database.prepare('SELECT draft_id FROM draft_revisions').all()).toHaveLength(0);
  });

  it('rejects the historical malformed submit arguments before any persistence', () => {
    const malformedArguments = [
      {},
      {
        disposition: 'ACTION_PROPOSED',
        rationale: 'Historical real-provider argument shape.',
        uncertainties: 'missing required array shape',
        resultRefs: ['result-batch', 'result-markdown'],
        proposal: { resultRef: 'result-markdown', candidateOrdinal: 0 },
      },
    ];
    for (const rawCommand of malformedArguments) {
      const context = setup();
      expect(() => submitAnalysisDraft(rawCommand, context.dependencies)).toThrow();
      expect(context.database.prepare('SELECT id FROM drafts').all()).toHaveLength(0);
      expect(context.database.prepare('SELECT id FROM operations').all()).toHaveLength(0);
      expect(context.database.prepare('SELECT draft_id FROM draft_revisions').all()).toHaveLength(0);
    }
  });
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

  it('denies Draft persistence when authorization is absent or revoked during the transaction', () => {
    const initiallyDenied = setup();
    seedBatchRead(initiallyDenied.dependencies);
    initiallyDenied.dependencies.authorize = vi.fn(() => { throw new Error('analysis permission denied'); });
    expect(() => submitAnalysisDraft(noActionCommand, initiallyDenied.dependencies)).toThrow('analysis permission denied');
    expect(initiallyDenied.database.prepare('SELECT id FROM drafts').all()).toHaveLength(0);
    expect(initiallyDenied.database.prepare('SELECT id FROM operations').all()).toHaveLength(0);
    expect(initiallyDenied.database.prepare('SELECT draft_id FROM draft_revisions').all()).toHaveLength(0);

    const revokedBeforeCommit = setup();
    seedBatchRead(revokedBeforeCommit.dependencies);
    let authorizeCalls = 0;
    revokedBeforeCommit.dependencies.authorize = vi.fn(() => {
      authorizeCalls += 1;
      if (authorizeCalls === 2) throw new Error('analysis permission revoked before commit');
    });
    expect(() => submitAnalysisDraft(noActionCommand, revokedBeforeCommit.dependencies))
      .toThrow('analysis permission revoked before commit');
    expect(revokedBeforeCommit.database.prepare('SELECT id FROM drafts').all()).toHaveLength(0);
    expect(revokedBeforeCommit.database.prepare('SELECT id FROM operations').all()).toHaveLength(0);
    expect(revokedBeforeCommit.database.prepare('SELECT draft_id FROM draft_revisions').all()).toHaveLength(0);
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
        batch: { status: 'AVAILABLE', items: [{ id: analysisBatchEvidenceFixture.id, sourceKind: 'SIMULATED', observedAt: analysisBatchEvidenceFixture.observedAt, ageDays: 1, freshness: 'STALE' }] },
        product: { status: 'AVAILABLE', items: [{ id: analysisProductEvidenceFixture.id, sourceKind: 'SIMULATED', observedAt: analysisProductEvidenceFixture.observedAt, ageDays: 1, freshness: 'CURRENT' }] },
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
      authorizedScope: {
        productId: analysisScopeFixture.productId,
        batchId: analysisScopeFixture.batchId,
        policyId: analysisScopeFixture.policyId,
        policyRevision: analysisScopeFixture.policyRevision,
      },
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
      authorizedScope: {
        productId: analysisScopeFixture.productId,
        batchId: analysisScopeFixture.batchId,
        policyId: analysisScopeFixture.policyId,
        policyRevision: analysisScopeFixture.policyRevision,
      },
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

  it('persists NO_ACTION as NOT_APPLICABLE without changing status or adding Operations', () => {
    const context = setup();
    seedBatchRead(context.dependencies);
    const proposal = submitAnalysisDraft(noActionCommand, context.dependencies);
    const revision = context.revisions.findLatestRevision(proposal.draftId)!;
    const dependencies = riskReviewDependencies(context);
    const command = {
      draftId: proposal.draftId,
      revision: revision.revision,
      canonicalDigest: revision.canonicalDigest,
      reviewer: {
        profileId: 'reviewer-profile-fixture', sessionId: 'reviewer-session-fixture',
        handoffId: 'reviewer-handoff-fixture', submissionId: 31, taskId: 'reviewer-submission-31', productInputId: 'product-input-fixture',
      },
      recommendation: 'PASS' as const,
      summary: 'This model opinion is ignored for NO_ACTION.',
      concerns: [],
      reviewerToolCallIds: ['risk-read-01', 'risk-submit-01'],
    };

    const first = reviewFrozenDraft(command, dependencies);
    const replay = reviewFrozenDraft(command, dependencies);

    expect(first.receipt).toMatchObject({
      kind: 'DRAFT_RISK_REVIEW_RECORDED', decision: 'NOT_APPLICABLE',
      modelOpinion: { status: 'NOT_REQUESTED', recommendation: 'NOT_APPLICABLE' },
    });
    expect(first.currentStatus).toBe('DRAFTED');
    expect(replay.receipt.eventId).toBe(first.receipt.eventId);
    expect(context.repositories.drafts.findById(proposal.draftId)).toMatchObject({ status: 'DRAFTED', operationIds: [] });
    expect(context.database.prepare("SELECT COUNT(*) AS count FROM draft_revision_events WHERE kind = 'DRAFT_RISK_REVIEW_RECORDED'").get())
      .toEqual({ count: 1 });
    expect(context.database.prepare("SELECT COUNT(*) AS count FROM draft_revision_events WHERE kind = 'DRAFT_STATUS_TRANSITIONED'").get())
      .toEqual({ count: 0 });
    expect(() => reviewFrozenDraft({
      ...command,
      reviewerToolCallIds: ['risk-read-retry', 'risk-submit-retry'],
    }, dependencies)).toThrow();
    expect(context.database.prepare("SELECT COUNT(*) AS count FROM draft_revision_events WHERE kind = 'DRAFT_RISK_REVIEW_RECORDED'").get())
      .toEqual({ count: 1 });
    expect(() => context.revisions.appendStatusEvent({
      kind: 'DRAFT_STATUS_TRANSITIONED', draftId: proposal.draftId, revision: revision.revision,
      fromStatus: 'DRAFTED', toStatus: 'AWAITING_MANAGER', eventId: 'forged-no-action-transition',
      trace: { taskId: 'reviewer-submission-31', productInputId: 'product-input-fixture', sessionId: 'reviewer-session-fixture', toolCallIds: ['forged'] },
    })).toThrow();
  });

  it('records host-observed timeout and failure as blocking statuses without inventing model opinions', () => {
    const timeout = setup();
    const timeoutDraft = submitActionDraft(timeout);
    const timeoutRevision = timeout.revisions.findLatestRevision(timeoutDraft.draftId)!;
    const timeoutDependencies = riskReviewDependencies(timeout);
    const timeoutCommand = {
      draftId: timeoutDraft.draftId,
      revision: timeoutRevision.revision,
      canonicalDigest: timeoutRevision.canonicalDigest,
      reviewer: {
        profileId: 'reviewer-profile-timeout',
        sessionId: 'reviewer-session-timeout',
        handoffId: 'reviewer-handoff-timeout',
        submissionId: 41,
        taskId: null,
        productInputId: 'product-input-timeout',
      },
      decision: 'TIMEOUT' as const,
    };
    const first = recordUnavailableRiskReview(timeoutCommand, timeoutDependencies);
    const replay = recordUnavailableRiskReview(timeoutCommand, timeoutDependencies);
    expect(first.receipt).toMatchObject({
      decision: 'TIMEOUT',
      hardRules: { result: 'UNAVAILABLE', findingCodes: ['REVIEW_TIMEOUT'] },
      modelOpinion: { status: 'UNAVAILABLE' },
      reviewer: { taskId: null, productInputId: 'product-input-timeout' },
    });
    expect(first.currentStatus).toBe('RISK_TIMEOUT');
    expect(replay.receipt.eventId).toBe(first.receipt.eventId);
    expect(timeout.revisions.getCurrentStatus(timeoutDraft.draftId, timeoutRevision.revision)).toBe('RISK_TIMEOUT');

    const failed = setup();
    const failedDraft = submitActionDraft(failed);
    const failedRevision = failed.revisions.findLatestRevision(failedDraft.draftId)!;
    const failedResult = recordUnavailableRiskReview({
      draftId: failedDraft.draftId,
      revision: failedRevision.revision,
      canonicalDigest: failedRevision.canonicalDigest,
      reviewer: {
        profileId: 'reviewer-profile-failed',
        sessionId: 'reviewer-session-failed',
        handoffId: 'reviewer-handoff-failed',
        submissionId: 42,
        taskId: 'native-reviewer-task-42',
        productInputId: 'product-input-failed',
      },
      decision: 'FAILED',
    }, riskReviewDependencies(failed));
    expect(failedResult.currentStatus).toBe('RISK_FAILED');
    expect(failed.revisions.findRiskReviewByDraftRevision(failedDraft.draftId, failedRevision.revision)?.decision)
      .toBe('FAILED');

    const missingReceipt = setup();
    const missingDraft = submitActionDraft(missingReceipt);
    const missingRevision = missingReceipt.revisions.findLatestRevision(missingDraft.draftId)!;
    const missingResult = recordUnavailableRiskReview({
      draftId: missingDraft.draftId,
      revision: missingRevision.revision,
      canonicalDigest: missingRevision.canonicalDigest,
      reviewer: {
        profileId: 'reviewer-profile-no-receipt',
        sessionId: 'reviewer-session-no-receipt',
        handoffId: 'reviewer-handoff-no-receipt',
        submissionId: 43,
        taskId: 'native-reviewer-task-43',
        productInputId: 'product-input-no-receipt',
      },
      decision: 'FAILED',
      reason: 'COMPLETED_WITHOUT_RECEIPT',
    }, riskReviewDependencies(missingReceipt));
    expect(missingResult.currentStatus).toBe('RISK_FAILED');
    expect(missingResult.receipt).toMatchObject({
      decision: 'FAILED',
      hardRules: { result: 'UNAVAILABLE', findingCodes: ['REVIEW_RESPONSE_WITHOUT_RECEIPT'] },
      modelOpinion: { status: 'UNAVAILABLE' },
    });
  });

  it('rejects a changed digest, a superseded Revision, and missing native Tool Results without writing a receipt', () => {
    const context = setup();
    const proposal = submitActionDraft(context);
    const revision = context.revisions.findLatestRevision(proposal.draftId)!;
    const dependencies = riskReviewDependencies(context);
    const command = {
      draftId: proposal.draftId,
      revision: revision.revision,
      canonicalDigest: revision.canonicalDigest,
      reviewer: {
        profileId: 'reviewer-profile-binding', sessionId: 'reviewer-session-binding',
        handoffId: 'reviewer-handoff-binding', submissionId: 35, taskId: 'reviewer-submission-35', productInputId: 'product-input-fixture',
      },
      recommendation: 'PASS' as const,
      summary: 'Synthetic model opinion.',
      concerns: [],
      reviewerToolCallIds: ['risk-read-binding', 'risk-submit-binding'],
    };

    expectRiskReviewError(
      () => reviewFrozenDraft({ ...command, canonicalDigest: digest('f') }, dependencies),
      'REVISION_DIGEST_MISMATCH',
    );
    const latestSpy = vi.spyOn(context.revisions, 'findLatestRevision')
      .mockReturnValue({ ...revision, revision: revision.revision + 1 });
    expectRiskReviewError(() => reviewFrozenDraft(command, dependencies), 'REVISION_CHANGED');
    latestSpy.mockRestore();

    const resultRef = revision.content.analysisDecision!.evidenceBindings[0]!.resultRef;
    const trusted = dependencies.trustedResults.get(resultRef)!;
    dependencies.trustedResults.delete(resultRef);
    expectRiskReviewError(() => reviewFrozenDraft(command, dependencies), 'NATIVE_RESULT_BINDING_INVALID');
    dependencies.trustedResults.set(resultRef, trusted);

    expect(context.revisions.getCurrentStatus(proposal.draftId, revision.revision)).toBe('DRAFTED');
    expect(context.database.prepare("SELECT COUNT(*) AS count FROM draft_revision_events WHERE kind = 'DRAFT_RISK_REVIEW_RECORDED'").get())
      .toEqual({ count: 0 });
  });

  it('records deterministic rejection when Evidence is missing or stale despite model PASS', () => {
    const missing = setup();
    const missingProposal = submitActionDraft(missing);
    const missingRevision = missing.revisions.findLatestRevision(missingProposal.draftId)!;
    const missingDependencies = riskReviewDependencies(missing);
    const missingCommand = {
      draftId: missingProposal.draftId,
      revision: missingRevision.revision,
      canonicalDigest: missingRevision.canonicalDigest,
      reviewer: {
        profileId: 'reviewer-profile-missing-evidence', sessionId: 'reviewer-session-missing-evidence',
        handoffId: 'reviewer-handoff-missing-evidence', submissionId: 36, taskId: 'reviewer-submission-36', productInputId: 'product-input-fixture',
      },
      recommendation: 'PASS' as const,
      summary: 'Synthetic model claims the evidence is sufficient.',
      concerns: [],
      reviewerToolCallIds: ['risk-read-missing-evidence', 'risk-submit-missing-evidence'],
    };
    const missingEvidence = vi.spyOn(missing.repositories.evidence, 'findById').mockReturnValue(undefined);
    const missingResult = reviewFrozenDraft(missingCommand, missingDependencies);
    expect(missingResult.receipt.hardRules).toMatchObject({ result: 'REJECTED' });
    expect(missingResult.receipt.hardRules.findingCodes).toContain('EVIDENCE_MISSING_OR_CHANGED');
    expect(missingResult.currentStatus).toBe('RISK_REJECTED');
    missingEvidence.mockRestore();

    const stale = setup();
    const staleProposal = submitActionDraft(stale);
    const staleRevision = stale.revisions.findLatestRevision(staleProposal.draftId)!;
    const staleResult = reviewFrozenDraft({
      ...missingCommand,
      draftId: staleProposal.draftId,
      revision: staleRevision.revision,
      canonicalDigest: staleRevision.canonicalDigest,
      reviewer: {
        profileId: 'reviewer-profile-stale-evidence', sessionId: 'reviewer-session-stale-evidence',
        handoffId: 'reviewer-handoff-stale-evidence', submissionId: 37, taskId: 'reviewer-submission-37', productInputId: 'product-input-fixture',
      },
      reviewerToolCallIds: ['risk-read-stale-evidence', 'risk-submit-stale-evidence'],
    }, riskReviewDependencies(stale, '2026-12-20'));
    expect(staleResult.receipt.hardRules).toMatchObject({ result: 'REJECTED' });
    expect(staleResult.receipt.hardRules.findingCodes).toContain('EVIDENCE_STALE_OR_FUTURE');
    expect(staleResult.currentStatus).toBe('RISK_REJECTED');
  });

  it('compares a DATE_ONLY batch expiry using the trusted instant in the batch timezone', () => {
    const context = setup();
    const proposal = submitActionDraft(context);
    const revision = context.revisions.findLatestRevision(proposal.draftId)!;
    const base = riskReviewDependencies(context);
    const dependencies = {
      ...base,
      asOf: () => ({ basis: 'INSTANT' as const, value: '2026-12-03T00:30:00.000Z' }),
    };
    const result = reviewFrozenDraft({
      draftId: revision.draftId,
      revision: revision.revision,
      canonicalDigest: revision.canonicalDigest,
      reviewer: {
        profileId: 'reviewer-profile-timezone', sessionId: 'reviewer-session-timezone',
        handoffId: 'reviewer-handoff-timezone', submissionId: 34, taskId: 'reviewer-submission-34', productInputId: 'product-input-fixture',
      },
      recommendation: 'PASS',
      summary: 'Synthetic model opinion.',
      concerns: [],
      reviewerToolCallIds: ['risk-read-timezone', 'risk-submit-timezone'],
    }, dependencies);
    expect(result.receipt.hardRules).toMatchObject({ result: 'PASS', findingCodes: [] });
    expect(result.currentStatus).toBe('AWAITING_MANAGER');
  });

  it('uses deterministic host rules even when the Reviewer model recommends PASS', () => {
    const context = setup();
    const proposal = submitActionDraft(context);
    const revision = context.revisions.findLatestRevision(proposal.draftId)!;
    const dependencies = riskReviewDependencies(context, '2026-12-09');
    const result = reviewFrozenDraft({
      draftId: proposal.draftId,
      revision: revision.revision,
      canonicalDigest: revision.canonicalDigest,
      reviewer: {
        profileId: 'reviewer-profile-fixture', sessionId: 'reviewer-session-fixture',
        handoffId: 'reviewer-handoff-fixture', submissionId: 32, taskId: 'reviewer-submission-32', productInputId: 'product-input-fixture',
      },
      recommendation: 'PASS',
      summary: 'Model claims the expired batch is safe.',
      concerns: [],
      reviewerToolCallIds: ['risk-read-02', 'risk-submit-02'],
    }, dependencies);

    expect(result.receipt.hardRules).toMatchObject({ result: 'REJECTED' });
    expect(result.receipt.hardRules.findingCodes).toContain('BATCH_NOT_SELLABLE');
    expect(result.receipt.decision).toBe('REJECTED');
    expect(result.currentStatus).toBe('RISK_REJECTED');
    expect(context.revisions.getCurrentStatus(proposal.draftId, revision.revision)).toBe('RISK_REJECTED');
    expect(context.database.prepare("SELECT COUNT(*) AS count FROM draft_revision_events WHERE kind = 'DRAFT_RISK_REVIEW_RECORDED'").get())
      .toEqual({ count: 1 });
  });

  it('replays the same successful ACTION review receipt without duplicate lifecycle events and rejects changed intent', () => {
    const context = setup();
    const proposal = submitActionDraft(context);
    const revision = context.revisions.findLatestRevision(proposal.draftId)!;
    const dependencies = riskReviewDependencies(context);
    const command = {
      draftId: proposal.draftId,
      revision: revision.revision,
      canonicalDigest: revision.canonicalDigest,
      reviewer: {
        profileId: 'reviewer-profile-idempotent',
        sessionId: 'reviewer-session-idempotent',
        handoffId: 'reviewer-handoff-idempotent',
        submissionId: 39,
        taskId: 'reviewer-task-idempotent',
        productInputId: 'reviewer-input-idempotent',
      },
      recommendation: 'PASS' as const,
      summary: 'The frozen proposal passes this synthetic review.',
      concerns: ['SIMULATED fixture only'],
      reviewerToolCallIds: ['read-idempotent', 'submit-idempotent'],
    };

    const first = reviewFrozenDraft(command, dependencies);
    const replay = reviewFrozenDraft(command, dependencies);
    expect(first.receipt.eventId).toBe(replay.receipt.eventId);
    expect(replay.currentStatus).toBe('AWAITING_MANAGER');
    expect(context.revisions.getCurrentStatus(proposal.draftId, revision.revision)).toBe('AWAITING_MANAGER');
    expect(context.database.prepare("SELECT COUNT(*) AS count FROM draft_revision_events WHERE kind='DRAFT_RISK_REVIEW_RECORDED'").get())
      .toEqual({ count: 1 });
    expect(context.database.prepare("SELECT COUNT(*) AS count FROM draft_revision_events WHERE kind='DRAFT_STATUS_TRANSITIONED'").get())
      .toEqual({ count: 2 });

    expectRiskReviewError(
      () => reviewFrozenDraft({ ...command, summary: 'Different reviewer opinion.' }, dependencies),
      'REVIEW_ALREADY_RECORDED',
    );
    expectRiskReviewError(
      () => reviewFrozenDraft({
        ...command,
        reviewer: { ...command.reviewer, profileId: 'different-reviewer-profile' },
      }, dependencies),
      'REVIEW_ALREADY_RECORDED',
    );
    expectRiskReviewError(
      () => reviewFrozenDraft({ ...command, revision: revision.revision + 1 }, dependencies),
      'REVISION_DIGEST_MISMATCH',
    );
    expect(context.database.prepare("SELECT COUNT(*) AS count FROM draft_revision_events WHERE kind='DRAFT_RISK_REVIEW_RECORDED'").get())
      .toEqual({ count: 1 });
    expect(context.database.prepare("SELECT COUNT(*) AS count FROM draft_revision_events WHERE kind='DRAFT_STATUS_TRANSITIONED'").get())
      .toEqual({ count: 2 });
  });

  it('rolls back the risk start transition if receipt persistence fails', () => {
    const context = setup();
    const proposal = submitActionDraft(context);
    const revision = context.revisions.findLatestRevision(proposal.draftId)!;
    const dependencies = riskReviewDependencies(context);
    context.database.exec(`CREATE TRIGGER reject_risk_receipt BEFORE INSERT ON draft_revision_events
      WHEN NEW.kind = 'DRAFT_RISK_REVIEW_RECORDED' BEGIN SELECT RAISE(ABORT, 'synthetic risk receipt failure'); END;`);

    expect(() => reviewFrozenDraft({
      draftId: proposal.draftId,
      revision: revision.revision,
      canonicalDigest: revision.canonicalDigest,
      reviewer: {
        profileId: 'reviewer-profile-fixture', sessionId: 'reviewer-session-fixture',
        handoffId: 'reviewer-handoff-fixture', submissionId: 33, taskId: 'reviewer-submission-33', productInputId: 'product-input-fixture',
      },
      recommendation: 'PASS', summary: 'Pass', concerns: [],
      reviewerToolCallIds: ['risk-read-03', 'risk-submit-03'],
    }, dependencies)).toThrow('synthetic risk receipt failure');

    expect(context.revisions.getCurrentStatus(proposal.draftId, revision.revision)).toBe('DRAFTED');
    expect(context.database.prepare("SELECT COUNT(*) AS count FROM draft_revision_events WHERE kind = 'DRAFT_STATUS_TRANSITIONED'").get())
      .toEqual({ count: 0 });
    expect(context.database.prepare("SELECT COUNT(*) AS count FROM draft_revision_events WHERE kind = 'DRAFT_RISK_REVIEW_RECORDED'").get())
      .toEqual({ count: 0 });
    expect(context.repositories.drafts.findById(proposal.draftId)?.operationIds).toHaveLength(1);
  });

});
