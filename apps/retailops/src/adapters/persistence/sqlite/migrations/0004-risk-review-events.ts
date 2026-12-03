import type Database from 'better-sqlite3';
import type { RetailOpsMigration } from './0001_initial.js';

/**
 * Extends the existing immutable revision event stream with structured risk
 * receipts. Existing rows, sequence numbers, FK and append-only behavior are
 * copied without rewriting their payloads.
 */
export const riskReviewEventsMigration: RetailOpsMigration = {
  version: 4,
  name: 'draft-risk-review-events',
  up(database: Database.Database) {
    database.exec('ALTER TABLE draft_revision_events RENAME TO draft_revision_events_v3');
    database.exec([
      'CREATE TABLE draft_revision_events (',
      '  sequence INTEGER PRIMARY KEY AUTOINCREMENT,',
      '  event_id TEXT NOT NULL UNIQUE,',
      '  draft_id TEXT NOT NULL,',
      '  revision INTEGER NOT NULL,',
      "  kind TEXT NOT NULL CHECK (kind IN ('DRAFT_REVISION_CREATED', 'DRAFT_STATUS_TRANSITIONED', 'DRAFT_RISK_REVIEW_RECORDED')),",
      '  payload TEXT NOT NULL CHECK (json_valid(payload)),',
      '  FOREIGN KEY (draft_id, revision) REFERENCES draft_revisions(draft_id, revision) ON DELETE RESTRICT',
      ');',
      'INSERT INTO draft_revision_events(sequence,event_id,draft_id,revision,kind,payload)',
      'SELECT sequence,event_id,draft_id,revision,kind,payload FROM draft_revision_events_v3 ORDER BY sequence;',
      'DROP TABLE draft_revision_events_v3;',
      'CREATE INDEX idx_draft_revision_events_order ON draft_revision_events(draft_id, revision, sequence);',
      "CREATE UNIQUE INDEX idx_draft_risk_review_revision ON draft_revision_events(draft_id, revision) WHERE kind = 'DRAFT_RISK_REVIEW_RECORDED';",
      "CREATE TRIGGER draft_revision_events_immutable_update BEFORE UPDATE ON draft_revision_events BEGIN SELECT RAISE(ABORT, 'draft revision events are append-only'); END;",
      "CREATE TRIGGER draft_revision_events_immutable_delete BEFORE DELETE ON draft_revision_events BEGIN SELECT RAISE(ABORT, 'draft revision events are append-only'); END;",
    ].join('\n'));
  },
};
