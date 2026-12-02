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

function seedProductRead(dependencies: ReturnType<typeof setup>['dependencies']) {
  const item = trustedResult({
    resultRef: 'result-product-01',
    toolCallId: 'tool-product-01',
    toolName: 'retailops_get_product',
    result: { status: 'FOUND', product: analysisProductFixture, evidenceIds: [analysisEvidenceFixture.id] },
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
  resultRefs: ['result-product-01'],
};

describe('RETAIL-06 controlled analysis Draft submission', () => {
  it('persists an immutable NO_ACTION revision in DRAFTED and cannot enter approval lifecycle', () => {
    const context = setup();
    seedProductRead(context.dependencies);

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
    seedProductRead(context.dependencies);
    const first = submitAnalysisDraft(noActionCommand, context.dependencies);
    const second = submitAnalysisDraft(noActionCommand, context.dependencies);
    expect(second.idempotentReplay).toBe(true);
    expect(context.database.prepare('SELECT id FROM drafts').all()).toHaveLength(1);
    expect(context.database.prepare('SELECT draft_id FROM draft_revisions').all()).toHaveLength(1);
    expect(() => submitAnalysisDraft({ ...noActionCommand, rationale: '改用不同理由' }, context.dependencies))
      .toThrow('Idempotency key was already used with different input');
    expect(context.repositories.drafts.findById(first.draftId)?.analysisDecision?.rationale).toBe(noActionCommand.rationale);
  });

  it('rejects unknown, cross-scope, stale and non-persisted Evidence results', () => {
    const context = setup();
    seedProductRead(context.dependencies);
    expect(() => submitAnalysisDraft({ ...noActionCommand, resultRefs: ['not-a-native-result'] }, context.dependencies))
      .toThrow('Tool Result is absent');

    const crossScope = trustedResult({
      resultRef: 'result-product-01', toolCallId: 'tool-product-01', toolName: 'retailops_get_product',
      result: { status: 'FOUND', product: { ...analysisProductFixture, id: 'different-product' }, evidenceIds: [analysisEvidenceFixture.id] },
    });
    context.dependencies.trustedResults.set(crossScope.binding.resultRef, crossScope);
    expect(() => submitAnalysisDraft(noActionCommand, context.dependencies)).toThrow('authorized scope');

    const stale = trustedResult({
      resultRef: 'result-product-01', toolCallId: 'tool-product-01', toolName: 'retailops_get_product',
      result: { status: 'FOUND', product: analysisProductFixture, evidenceIds: [analysisEvidenceFixture.id], freshness: 'STALE' },
    });
    context.dependencies.trustedResults.set(stale.binding.resultRef, stale);
    expect(() => submitAnalysisDraft(noActionCommand, context.dependencies)).toThrow('digest, freshness or result status');

    const missingEvidence = trustedResult({
      resultRef: 'result-product-01', toolCallId: 'tool-product-01', toolName: 'retailops_get_product',
      result: { status: 'FOUND', product: analysisProductFixture, evidenceIds: ['not-persisted'] },
      evidenceIds: ['not-persisted'],
    });
    context.dependencies.trustedResults.set(missingEvidence.binding.resultRef, missingEvidence);
    expect(() => submitAnalysisDraft(noActionCommand, context.dependencies)).toThrow('Evidence record is not persisted');
  });

  it('creates a DRAFTED ACTION_PROPOSED Operation only from the trusted SIMULATED calculation', () => {
    const context = setup();
    const product = trustedResult({
      resultRef: 'result-product-01', toolCallId: 'tool-product-01', toolName: 'retailops_get_product',
      result: { status: 'FOUND', product: analysisProductFixture, evidenceIds: [analysisEvidenceFixture.id] },
    });
    const batch = trustedResult({
      resultRef: 'result-batch-01', toolCallId: 'tool-batch-01', toolName: 'retailops_get_batch',
      result: { status: 'FOUND', batch: analysisBatchFixture, evidenceIds: [analysisEvidenceFixture.id] },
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
    for (const item of [product, batch, markdown]) {
          context.dependencies.trustedResults.set(item.binding.resultRef, item);
    }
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

  it('rolls back the Draft when revision persistence fails inside the transaction', () => {
    const context = setup();
    seedProductRead(context.dependencies);
    vi.spyOn(context.revisions, 'appendRevision').mockImplementation(() => { throw new Error('synthetic persistence failure'); });
    expect(() => submitAnalysisDraft(noActionCommand, context.dependencies)).toThrow('synthetic persistence failure');
    vi.restoreAllMocks();
    expect(context.database.prepare('SELECT id FROM drafts').all()).toHaveLength(0);
  });
});
