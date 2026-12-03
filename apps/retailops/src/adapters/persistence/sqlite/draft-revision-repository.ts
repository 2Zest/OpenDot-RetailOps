import type Database from 'better-sqlite3';
import { canTransitionDraft } from '../../../domain/decision/draft.js';
import {
  calculateDraftRevisionDigest,
  draftRiskReviewEventSchema,
  draftRevisionEventSchema,
  draftRevisionSchema,
  draftRevisionSeedSchema,
  draftRevisionStatusEventSchema,
  type DraftRevision,
  type DraftRevisionEvent,
  type DraftRevisionSeed,
  type DraftRevisionStatusEvent,
  type DraftRiskReviewEvent,
} from '../../../domain/decision/draft-revision.js';
import { riskReviewTargetStatus } from '../../../domain/decision/risk-review.js';
import type { DraftRevisionRepository } from '../../../application/ports/draft-revision-repository.js';
import {
  CorruptPersistedEntityError,
  ImmutableEntityConflictError,
  InvalidDomainEntityError,
  InvalidDomainRelationError,
  assertStoredFields,
  parseStoredEntity,
  withRetailOpsTransaction,
} from './database.js';

interface StoredRevision {
  draft_id: string;
  revision: number;
  contract_version: string;
  canonicalization_version: string;
  canonical_digest: string;
  initial_status: string;
  payload: string;
}

interface StoredEvent {
  sequence: number;
  event_id: string;
  draft_id: string;
  revision: number;
  kind: string;
  payload: string;
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  const record = value as Record<string, unknown>;
  return '{' + Object.keys(record).sort().map((key) => JSON.stringify(key) + ':' + canonicalJson(record[key])).join(',') + '}';
}

function assertRevisionDigest(revision: DraftRevision, identity: string): void {
  const expected = calculateDraftRevisionDigest(revision.contractVersion, revision.content);
  if (revision.canonicalDigest !== expected) {
    throw new CorruptPersistedEntityError('DraftRevision', identity, 'canonical digest does not match frozen content');
  }
}

function parseRevision(row: StoredRevision): DraftRevision {
  const identity = row.draft_id + '/' + row.revision;
  const revision = parseStoredEntity(draftRevisionSchema, row.payload, 'DraftRevision', identity);
  assertStoredFields({ ...row }, {
    draft_id: revision.draftId,
    revision: revision.revision,
    contract_version: revision.contractVersion,
    canonicalization_version: revision.canonicalizationVersion,
    canonical_digest: revision.canonicalDigest,
    initial_status: revision.initialStatus,
  }, 'DraftRevision', identity);
  assertRevisionDigest(revision, identity);
  return revision;
}

function parseEvent(row: StoredEvent): DraftRevisionEvent {
  const identity = row.draft_id + '/' + row.revision + '/' + row.event_id;
  const event = parseStoredEntity(draftRevisionEventSchema, row.payload, 'DraftRevisionEvent', identity);
  assertStoredFields({ ...row }, {
    event_id: event.eventId,
    draft_id: event.draftId,
    revision: event.revision,
    kind: event.kind,
  }, 'DraftRevisionEvent', identity);
  if (event.kind === 'DRAFT_REVISION_CREATED') assertRevisionDigest(event, identity);
  return event;
}

/**
 * Expects `draft_revisions` (UNIQUE draft_id/revision) and
 * `draft_revision_events` (globally UNIQUE event_id, ordered sequence, FK to
 * the revision). The migration is intentionally owned by the task holding
 * the shared SQLite migration lock; this adapter does not create schema.
 */
export class SqliteDraftRevisionRepository implements DraftRevisionRepository {
  constructor(private readonly database: Database.Database) {}

  findEventById(eventId: string): DraftRevisionEvent | undefined {
    const row = this.database.prepare(
      'SELECT sequence, event_id, draft_id, revision, kind, payload FROM draft_revision_events WHERE event_id = ?',
    ).get(eventId) as StoredEvent | undefined;
    return row === undefined ? undefined : parseEvent(row);
  }

  findRevisionByDraftIdAndNumber(draftId: string, revision: number): DraftRevision | undefined {
    const row = this.database.prepare(
      `SELECT draft_id, revision, contract_version, canonicalization_version,
        canonical_digest, initial_status, payload
       FROM draft_revisions WHERE draft_id = ? AND revision = ?`,
    ).get(draftId, revision) as StoredRevision | undefined;
    return row === undefined ? undefined : parseRevision(row);
  }

  findLatestRevision(draftId: string): DraftRevision | undefined {
    const row = this.database.prepare(
      `SELECT draft_id, revision, contract_version, canonicalization_version,
        canonical_digest, initial_status, payload
       FROM draft_revisions WHERE draft_id = ? ORDER BY revision DESC LIMIT 1`,
    ).get(draftId) as StoredRevision | undefined;
    return row === undefined ? undefined : parseRevision(row);
  }

  getCurrentStatus(draftId: string, revision: number): DraftRevision['initialStatus'] | DraftRevisionStatusEvent['toStatus'] | undefined {
    const snapshot = this.findRevisionByDraftIdAndNumber(draftId, revision);
    if (snapshot === undefined) return undefined;
    const rows = this.database.prepare(
      `SELECT sequence, event_id, draft_id, revision, kind, payload
       FROM draft_revision_events
       WHERE draft_id = ? AND revision = ?
       ORDER BY sequence`,
    ).all(draftId, revision) as StoredEvent[];
    let currentStatus: DraftRevision['initialStatus'] | DraftRevisionStatusEvent['toStatus'] = snapshot.initialStatus;
    let pendingRiskReview: DraftRiskReviewEvent | undefined;
    for (const row of rows) {
      const event = parseEvent(row);
      if (event.kind === 'DRAFT_REVISION_CREATED') {
        if (event.draftId !== draftId || event.revision !== revision || event.canonicalDigest !== snapshot.canonicalDigest) {
          throw new CorruptPersistedEntityError('DraftRevisionEvent', draftId + '/' + revision + '/' + row.event_id, 'create event does not match its frozen revision');
        }
        continue;
      }
      if (event.kind === 'DRAFT_RISK_REVIEW_RECORDED') {
        const disposition = snapshot.content.analysisDecision?.disposition;
        const expectedNoAction = disposition === 'NO_ACTION';
        if (event.canonicalDigest !== snapshot.canonicalDigest
          || (expectedNoAction && (event.decision !== 'NOT_APPLICABLE' || currentStatus !== 'DRAFTED' || snapshot.content.operations.length !== 0))
          || (!expectedNoAction && (event.decision === 'NOT_APPLICABLE' || currentStatus !== 'RISK_REVIEW'))
          || pendingRiskReview !== undefined) {
          throw new CorruptPersistedEntityError('DraftRiskReviewEvent', draftId + '/' + revision + '/' + row.event_id, 'review does not match the frozen revision or lifecycle');
        }
        pendingRiskReview = event;
        continue;
      }
      let transitionEvidence: { riskReview?: 'PASS' | 'REJECTED' | 'FAILED' | 'TIMEOUT' } = {};
      if (event.toStatus === 'AWAITING_MANAGER' || event.toStatus === 'RISK_REJECTED'
        || event.toStatus === 'RISK_FAILED' || event.toStatus === 'RISK_TIMEOUT') {
        const review = pendingRiskReview;
        const expectedStatus = review ? riskReviewTargetStatus(review.decision) : undefined;
        const expectedOutcome = review?.decision === 'NOT_APPLICABLE' ? undefined : review?.decision;
        if (!review || event.riskReviewEventId !== review.eventId || expectedStatus !== event.toStatus
          || expectedOutcome !== (event.toStatus === 'AWAITING_MANAGER' ? 'PASS'
            : event.toStatus === 'RISK_REJECTED' ? 'REJECTED'
              : event.toStatus === 'RISK_FAILED' ? 'FAILED' : 'TIMEOUT')) {
          throw new CorruptPersistedEntityError('DraftRevisionEvent', draftId + '/' + revision + '/' + row.event_id, 'risk transition lacks its matching immutable review receipt');
        }
        transitionEvidence = { riskReview: expectedOutcome };
        pendingRiskReview = undefined;
      }
      if (event.kind !== 'DRAFT_STATUS_TRANSITIONED'
        || event.fromStatus !== currentStatus
        || !canTransitionDraft(currentStatus, event.toStatus, transitionEvidence)) {
        throw new CorruptPersistedEntityError(
          'DraftRevisionEvent', draftId + '/' + revision + '/' + row.event_id,
          'status history is discontinuous or lacks trusted transition evidence',
        );
      }
      currentStatus = event.toStatus;
    }
    return currentStatus;
  }

  appendRevision(seedInput: DraftRevisionSeed): DraftRevision {
    const seedResult = draftRevisionSeedSchema.safeParse(seedInput);
    if (!seedResult.success) throw new InvalidDomainEntityError('DraftRevisionSeed', seedResult.error.message);
    const seed = seedResult.data;
    if (seed.canonicalDigest !== calculateDraftRevisionDigest(seed.contractVersion, seed.content)) {
      throw new InvalidDomainEntityError('DraftRevision', 'canonical digest does not match frozen content');
    }

    return withRetailOpsTransaction(this.database, () => {
      const existing = this.findEventById(seed.eventId);
      if (existing !== undefined) {
        if (existing.kind === 'DRAFT_REVISION_CREATED'
          && existing.draftId === seed.draftId
          && existing.canonicalDigest === seed.canonicalDigest
          && canonicalJson(existing.trace) === canonicalJson(seed.trace)) return existing;
        throw new ImmutableEntityConflictError('DraftRevisionEvent', seed.eventId);
      }

      const latest = this.database.prepare(
        'SELECT MAX(revision) AS revision FROM draft_revisions WHERE draft_id = ?',
      ).get(seed.draftId) as { revision: number | null };
      const nextRevision = (latest.revision ?? 0) + 1;
      const parsedRevision = draftRevisionSchema.safeParse({ ...seed, revision: nextRevision });
      if (!parsedRevision.success) throw new InvalidDomainEntityError('DraftRevision', parsedRevision.error.message);
      const revision = parsedRevision.data;
      this.database.prepare(
        `INSERT INTO draft_revisions(
          draft_id, revision, contract_version, canonicalization_version,
          canonical_digest, initial_status, payload
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(revision.draftId, revision.revision, revision.contractVersion, revision.canonicalizationVersion,
        revision.canonicalDigest, revision.initialStatus, JSON.stringify(revision));
      this.insertEvent(revision);
      return revision;
    });
  }

  appendStatusEvent(eventInput: DraftRevisionStatusEvent): DraftRevisionStatusEvent {
    const parsed = draftRevisionStatusEventSchema.safeParse(eventInput);
    if (!parsed.success) throw new InvalidDomainEntityError('DraftRevisionStatusEvent', parsed.error.message);
    const event = parsed.data;

    return withRetailOpsTransaction(this.database, () => {
      const existing = this.findEventById(event.eventId);
      if (existing !== undefined) {
        if (existing.kind === 'DRAFT_STATUS_TRANSITIONED' && canonicalJson(existing) === canonicalJson(event)) return existing;
        throw new ImmutableEntityConflictError('DraftRevisionEvent', event.eventId);
      }
      const currentStatus = this.getCurrentStatus(event.draftId, event.revision);
      if (currentStatus === undefined) throw new InvalidDomainRelationError('Draft revision does not exist for status event');
      if (event.fromStatus !== currentStatus || !canTransitionDraft(currentStatus, event.toStatus, {})) {
        throw new InvalidDomainEntityError('DraftRevisionStatusEvent', 'transition does not pass canTransitionDraft without trusted evidence');
      }
      this.insertEvent(event);
      return event;
    });
  }

  findRiskReviewByDraftRevision(draftId: string, revision: number): DraftRiskReviewEvent | undefined {
    const row = this.database.prepare(
      `SELECT sequence, event_id, draft_id, revision, kind, payload
       FROM draft_revision_events
       WHERE draft_id = ? AND revision = ? AND kind = 'DRAFT_RISK_REVIEW_RECORDED'`,
    ).get(draftId, revision) as StoredEvent | undefined;
    if (row === undefined) return undefined;
    const event = parseEvent(row);
    if (event.kind !== 'DRAFT_RISK_REVIEW_RECORDED')
      throw new CorruptPersistedEntityError('DraftRiskReviewEvent', row.event_id, 'event kind does not match its query');
    return event;
  }

  appendRiskReview(eventInput: DraftRiskReviewEvent): DraftRiskReviewEvent {
    const parsed = draftRiskReviewEventSchema.safeParse(eventInput);
    if (!parsed.success) throw new InvalidDomainEntityError('DraftRiskReviewEvent', parsed.error.message);
    const event = parsed.data;

    return withRetailOpsTransaction(this.database, () => {
      const existingById = this.findEventById(event.eventId);
      if (existingById !== undefined) {
        if (existingById.kind === 'DRAFT_RISK_REVIEW_RECORDED' && sameReviewIntent(existingById, event)) return existingById;
        throw new ImmutableEntityConflictError('DraftRevisionEvent', event.eventId);
      }
      const existing = this.findRiskReviewByDraftRevision(event.draftId, event.revision);
      if (existing !== undefined) {
        if (sameReviewIntent(existing, event)) return existing;
        throw new ImmutableEntityConflictError('DraftRiskReviewEvent', event.draftId + '/' + event.revision);
      }

      const revision = this.findRevisionByDraftIdAndNumber(event.draftId, event.revision);
      if (!revision || revision.canonicalDigest !== event.canonicalDigest)
        throw new InvalidDomainRelationError('Risk receipt does not bind the current frozen DraftRevision digest');
      const disposition = revision.content.analysisDecision?.disposition;
      if (disposition === 'NO_ACTION') {
        if (event.decision !== 'NOT_APPLICABLE' || revision.content.operations.length !== 0
          || this.getCurrentStatus(event.draftId, event.revision) !== 'DRAFTED')
          throw new InvalidDomainEntityError('DraftRiskReviewEvent', 'NO_ACTION remains DRAFTED with no Operations');
        this.insertEvent(event);
        return event;
      }
      if (disposition !== 'ACTION_PROPOSED' || event.decision === 'NOT_APPLICABLE')
        throw new InvalidDomainEntityError('DraftRiskReviewEvent', 'ACTION_PROPOSED requires an applicable risk result');
      const currentStatus = this.getCurrentStatus(event.draftId, event.revision);
      if (currentStatus !== 'DRAFTED' && currentStatus !== 'RISK_REVIEW')
        throw new InvalidDomainEntityError('DraftRiskReviewEvent', 'Revision is not available for risk review');

      const startId = event.eventId + ':risk-start';
      if (currentStatus === 'DRAFTED') {
        const start: DraftRevisionStatusEvent = {
          kind: 'DRAFT_STATUS_TRANSITIONED', draftId: event.draftId, revision: event.revision,
          fromStatus: 'DRAFTED', toStatus: 'RISK_REVIEW', eventId: startId,
          trace: { taskId: event.reviewer.taskId, sessionId: event.reviewer.sessionId, productInputId: event.reviewer.productInputId, toolCallIds: event.trace.toolCallIds },
        };
        this.insertEvent(start);
      }
      this.insertEvent(event);
      const targetStatus = riskReviewTargetStatus(event.decision);
      if (!targetStatus) throw new InvalidDomainEntityError('DraftRiskReviewEvent', 'ACTION_PROPOSED requires a terminal decision');
      const finalStatus: DraftRevisionStatusEvent = {
        kind: 'DRAFT_STATUS_TRANSITIONED', draftId: event.draftId, revision: event.revision,
        fromStatus: 'RISK_REVIEW', toStatus: targetStatus, eventId: event.eventId + ':risk-finish',
        riskReviewEventId: event.eventId,
        trace: { taskId: event.reviewer.taskId, sessionId: event.reviewer.sessionId, productInputId: event.reviewer.productInputId, toolCallIds: event.trace.toolCallIds },
      };
      const transition = draftRevisionEventSchema.safeParse(finalStatus);
      if (!transition.success || transition.data.kind !== 'DRAFT_STATUS_TRANSITIONED'
        || !canTransitionDraft('RISK_REVIEW', targetStatus, { riskReview: event.decision }))
        throw new InvalidDomainEntityError('DraftRevisionStatusEvent', 'risk result does not pass the lifecycle guard');
      this.insertEvent(transition.data);
      return event;
    });
  }

  private insertEvent(event: DraftRevisionEvent): void {
    this.database.prepare(
      `INSERT INTO draft_revision_events(event_id, draft_id, revision, kind, payload)
       VALUES (?, ?, ?, ?, ?)`,
    ).run(event.eventId, event.draftId, event.revision, event.kind, JSON.stringify(event));
  }
}

function sameReviewIntent(left: DraftRiskReviewEvent, right: DraftRiskReviewEvent): boolean {
  const stripHostFields = (event: DraftRiskReviewEvent) => {
    const { eventId: _eventId, recordedAt: _recordedAt, ...intent } = event;
    return intent;
  };
  return canonicalJson(stripHostFields(left)) === canonicalJson(stripHostFields(right));
}
