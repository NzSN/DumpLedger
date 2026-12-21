import type Database from "better-sqlite3";
import { DumpLedgerError } from "../domain/errors.js";
interface Migration { readonly version: number; readonly sql?: string; readonly apply?: (database: import("better-sqlite3").Database) => void }
const migrations: readonly Migration[] = [
  { version: 1, sql: `
    CREATE TABLE customers (customer_id TEXT PRIMARY KEY, display_name TEXT NOT NULL, created_at TEXT NOT NULL) STRICT;
    CREATE TABLE cases (case_id TEXT PRIMARY KEY, customer_id TEXT NOT NULL REFERENCES customers(customer_id), title TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('new','investigating','waiting-for-customer','resolved','closed')), created_at TEXT NOT NULL) STRICT;
    CREATE TABLE upload_grants (grant_id TEXT PRIMARY KEY, case_id TEXT NOT NULL REFERENCES cases(case_id), secret_digest TEXT NOT NULL UNIQUE, state TEXT NOT NULL CHECK (state IN ('issued','consumed','revoked','expired')), expires_at TEXT NOT NULL, max_bytes TEXT NOT NULL, consumed_by_dump_id TEXT, created_at TEXT NOT NULL) STRICT;
    CREATE TABLE dumps (
      dump_id TEXT PRIMARY KEY, case_id TEXT NOT NULL REFERENCES cases(case_id),
      phase TEXT NOT NULL CHECK (phase IN ('receiving','sealed','quarantined','available','rejected','deleting','deleted')),
      blob_state TEXT NOT NULL CHECK (blob_state IN ('staging','vault','none')), original_name TEXT NOT NULL,
      byte_size TEXT, sha256 TEXT, validation TEXT NOT NULL CHECK (validation IN ('not-checked','valid','invalid','transfer-failed')),
      coverage TEXT CHECK (coverage IS NULL OR coverage IN ('partial','full-memory-declared','unknown')),
      downloadable INTEGER NOT NULL CHECK (downloadable IN (0,1)), inspection_error TEXT, inspection_facts_json TEXT,
      received_at TEXT NOT NULL, available_at TEXT, purged_at TEXT
    ) STRICT;
    CREATE TABLE audit_events (event_id TEXT PRIMARY KEY, occurred_at TEXT NOT NULL, action TEXT NOT NULL, customer_id TEXT REFERENCES customers(customer_id), case_id TEXT REFERENCES cases(case_id), dump_id TEXT REFERENCES dumps(dump_id), detail_json TEXT NOT NULL) STRICT;
    CREATE TRIGGER dumps_case_immutable BEFORE UPDATE OF case_id ON dumps WHEN OLD.case_id <> NEW.case_id BEGIN SELECT RAISE(ABORT, 'dump case association is immutable'); END;
    CREATE TRIGGER grant_terminal_state_immutable BEFORE UPDATE OF state ON upload_grants WHEN OLD.state IN ('consumed','revoked','expired') AND NEW.state <> OLD.state BEGIN SELECT RAISE(ABORT, 'grant terminal state is immutable'); END;
    CREATE INDEX dumps_case_idx ON dumps(case_id);
    CREATE INDEX grants_case_idx ON upload_grants(case_id);
    CREATE INDEX audit_case_idx ON audit_events(case_id, occurred_at);
  ` },
  { version: 2, sql: `ALTER TABLE dumps ADD COLUMN purge_at TEXT; CREATE INDEX dumps_purge_due_idx ON dumps(purge_at, phase);` },
  /* Batch upload (docs/batch-upload-design.md): grants become multi-slot.
   * Existing rows take the defaults and keep exact one-time semantics. */
  { version: 3, sql: `
    ALTER TABLE upload_grants ADD COLUMN max_uploads INTEGER NOT NULL DEFAULT 1 CHECK (max_uploads BETWEEN 1 AND 16);
    ALTER TABLE upload_grants ADD COLUMN uploads_used INTEGER NOT NULL DEFAULT 0 CHECK (uploads_used BETWEEN 0 AND 16);
  ` },
  /* Symbol store (docs/symbols-design.md): module identities and immutable
   * symbol artifacts. Purely additive; identity is unique per kind. */
  { version: 4, sql: `
    CREATE TABLE modules (
      module_id TEXT PRIMARY KEY,
      debug_file TEXT NOT NULL,
      debug_id TEXT NOT NULL,
      product TEXT,
      version TEXT,
      arch TEXT,
      created_at TEXT NOT NULL,
      UNIQUE (debug_file, debug_id)
    ) STRICT;
    CREATE TABLE symbol_artifacts (
      artifact_id TEXT PRIMARY KEY,
      module_id TEXT NOT NULL REFERENCES modules(module_id),
      kind TEXT NOT NULL CHECK (kind IN ('pdb')),
      byte_size TEXT NOT NULL,
      sha256 TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE (module_id, kind)
    ) STRICT;
    CREATE INDEX modules_identity_idx ON modules(debug_file, debug_id);
  ` },
  /* EXE artifact kind (docs/symbols-design.md, milestone 3; decision D2
   * lifted). A module row now carries either a debug identity (PDB) or a code
   * identity (PE image), so the debug columns become nullable and code_file/
   * code_id join the entity; the artifact CHECK admits a `pdb`/`exe` kind.
   * SQLite cannot drop a NOT NULL or widen a CHECK constraint in place, so both
   * tables are rebuilt and their rows copied (preservation covered by
   * test/unit/migrations.test.ts). UNIQUE treats NULLs as distinct, so each
   * identity constraint binds exactly the rows that carry it. */
  { version: 5, sql: `
    CREATE TABLE modules_rebuilt (
      module_id TEXT PRIMARY KEY,
      debug_file TEXT,
      debug_id TEXT,
      code_file TEXT,
      code_id TEXT,
      product TEXT,
      version TEXT,
      arch TEXT,
      created_at TEXT NOT NULL,
      UNIQUE (debug_file, debug_id),
      UNIQUE (code_file, code_id)
    ) STRICT;
    INSERT INTO modules_rebuilt(module_id, debug_file, debug_id, code_file, code_id, product, version, arch, created_at)
      SELECT module_id, debug_file, debug_id, NULL, NULL, product, version, arch, created_at FROM modules;
    CREATE TABLE symbol_artifacts_rebuilt (
      artifact_id TEXT PRIMARY KEY,
      module_id TEXT NOT NULL REFERENCES modules(module_id),
      kind TEXT NOT NULL CHECK (kind IN ('pdb','exe')),
      byte_size TEXT NOT NULL,
      sha256 TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE (module_id, kind)
    ) STRICT;
    INSERT INTO symbol_artifacts_rebuilt(artifact_id, module_id, kind, byte_size, sha256, created_at)
      SELECT artifact_id, module_id, kind, byte_size, sha256, created_at FROM symbol_artifacts;
    DROP TABLE symbol_artifacts;
    DROP TABLE modules;
    ALTER TABLE modules_rebuilt RENAME TO modules;
    ALTER TABLE symbol_artifacts_rebuilt RENAME TO symbol_artifacts;
    CREATE INDEX modules_identity_idx ON modules(debug_file, debug_id);
    CREATE INDEX modules_code_identity_idx ON modules(code_file, code_id);
  ` },
  /* Raise the per-grant batch bound while preserving issued and consumed grants.
   * SQLite cannot widen the existing column CHECK constraints in place. */
  { version: 6, sql: `
    CREATE TABLE upload_grants_rebuilt (
      grant_id TEXT PRIMARY KEY,
      case_id TEXT NOT NULL REFERENCES cases(case_id),
      secret_digest TEXT NOT NULL UNIQUE,
      state TEXT NOT NULL CHECK (state IN ('issued','consumed','revoked','expired')),
      expires_at TEXT NOT NULL,
      max_bytes TEXT NOT NULL,
      consumed_by_dump_id TEXT,
      created_at TEXT NOT NULL,
      max_uploads INTEGER NOT NULL DEFAULT 1 CHECK (max_uploads BETWEEN 1 AND 128),
      uploads_used INTEGER NOT NULL DEFAULT 0 CHECK (uploads_used BETWEEN 0 AND 128)
    ) STRICT;
    INSERT INTO upload_grants_rebuilt(grant_id, case_id, secret_digest, state, expires_at, max_bytes, consumed_by_dump_id, created_at, max_uploads, uploads_used)
      SELECT grant_id, case_id, secret_digest, state, expires_at, max_bytes, consumed_by_dump_id, created_at, max_uploads, uploads_used FROM upload_grants;
    DROP TABLE upload_grants;
    ALTER TABLE upload_grants_rebuilt RENAME TO upload_grants;
    CREATE TRIGGER grant_terminal_state_immutable BEFORE UPDATE OF state ON upload_grants
      WHEN OLD.state IN ('consumed','revoked','expired') AND NEW.state <> OLD.state
      BEGIN SELECT RAISE(ABORT, 'grant terminal state is immutable'); END;
    CREATE INDEX grants_case_idx ON upload_grants(case_id);
  ` },
  /* Analyzer catalog reads (docs/analyzer-integration-design.md, "Dump catalog
   * search"): the catalog scans keyset-ordered by (received_at, dump_id), and
   * the by-sha256 lookup answers "which dumps carry these bytes" directly. */
  { version: 7, sql: `
    CREATE INDEX dumps_received_idx ON dumps(received_at, dump_id);
    CREATE INDEX dumps_sha256_idx ON dumps(sha256);
  ` },
  /* Analysis write-back (docs/analyzer-integration-design.md, "Analysis
   * write-back"): immutable analyzer verdicts pinned to a dump's exact bytes.
   * The identity tuple (dump_id, analyzer_name, analyzer_version, kind,
   * input_sha256) is UNIQUE, so re-running the same analyzer version against
   * the same bytes is an idempotent replay. Dump rows are tombstoned, never
   * deleted, on purge, so the relationship has no ON DELETE CASCADE; the
   * purge-finish cascade is the explicit DELETE in sqlite-ledger.ts. */
  { version: 8, sql: `
    CREATE TABLE dump_analyses (
      analysis_id TEXT PRIMARY KEY,
      dump_id TEXT NOT NULL REFERENCES dumps(dump_id),
      analyzer_name TEXT NOT NULL,
      analyzer_version TEXT NOT NULL,
      kind TEXT NOT NULL,
      input_sha256 TEXT NOT NULL,
      outcome TEXT NOT NULL CHECK (outcome IN ('completed','failed')),
      summary TEXT NOT NULL,
      facts_json TEXT,
      duplicate_of TEXT,
      created_at TEXT NOT NULL,
      UNIQUE (dump_id, analyzer_name, analyzer_version, kind, input_sha256)
    ) STRICT;
    CREATE INDEX dump_analyses_dump_idx ON dump_analyses(dump_id);
  ` },
  /* Canonical rich reports are immutable children of their compact identity.
   * Purge explicitly deletes the summary, cascading this detail atomically. */
  { version: 9, sql: `
    CREATE TABLE analysis_details (
      analysis_id TEXT PRIMARY KEY REFERENCES dump_analyses(analysis_id) ON DELETE CASCADE,
      report_digest TEXT NOT NULL CHECK (length(report_digest) = 64 AND report_digest NOT GLOB '*[^0-9a-f]*'),
      report_json TEXT NOT NULL CHECK (length(CAST(report_json AS BLOB)) <= 524288)
    ) STRICT;
  ` },
  /* Customer display numbers: every customer carries an instance-wide
   * sequential customer_no (#N) assigned at creation. Backfill follows
   * (created_at, customer_id) so existing ledgers keep deterministic,
   * creation-ordered numbers. */
  { version: 10, sql: `
    ALTER TABLE customers ADD COLUMN customer_no INTEGER;
    WITH ordered AS (SELECT customer_id, ROW_NUMBER() OVER (ORDER BY created_at, customer_id) AS n FROM customers)
      UPDATE customers SET customer_no = (SELECT n FROM ordered WHERE ordered.customer_id = customers.customer_id);
    CREATE UNIQUE INDEX customers_no_idx ON customers(customer_no);
  ` },
  /* Webhook notifications (docs/webhook-notifications-design.md, "Storage
   * (migration 11)"): operator subscriptions and their durable delivery rows.
   * Purely additive operational state; a retry reuses its delivery row through
   * the UNIQUE (subscription_id, event_rowid) pair. */
  { version: 11, sql: `
    CREATE TABLE webhook_subscriptions (
      subscription_id TEXT PRIMARY KEY,
      url TEXT NOT NULL CHECK (length(url) BETWEEN 1 AND 2048),
      secret TEXT NOT NULL,
      actions_json TEXT,                              -- NULL = all actions
      case_id TEXT REFERENCES cases(case_id),         -- NULL = all cases
      cursor_rowid INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    ) STRICT;
    CREATE TABLE webhook_deliveries (
      delivery_id TEXT PRIMARY KEY,
      subscription_id TEXT NOT NULL REFERENCES webhook_subscriptions(subscription_id) ON DELETE CASCADE,
      event_rowid INTEGER NOT NULL,
      action TEXT NOT NULL,
      dump_id TEXT,
      status TEXT NOT NULL CHECK (status IN ('pending', 'delivered', 'exhausted')),
      attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
      last_status_code INTEGER,
      last_error TEXT,
      next_attempt_at TEXT,
      delivered_at TEXT,
      created_at TEXT NOT NULL,
      UNIQUE (subscription_id, event_rowid)
    ) STRICT;
    CREATE INDEX webhook_deliveries_recent_idx ON webhook_deliveries(subscription_id, created_at);
  ` },
  /* LRU retention (docs/lru-retention/lru-retention-proposal.md): recency,
   * disposition, archiving/archived dump phases, symbol serving state,
   * identity index, linkage status, and completion receipts. Existing objects
   * receive a seed last-use from first local observation; available dumps
   * default to Work needed; explicit purge_at values are preserved verbatim. */
  { version: 12, apply(database) {
    const tables = new Set((database.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{ name: string }>).map(row => row.name));
    if (tables.has("dumps")) {
      database.exec(`
    CREATE TABLE dumps_rebuilt (
      dump_id TEXT PRIMARY KEY, case_id TEXT NOT NULL REFERENCES cases(case_id),
      phase TEXT NOT NULL CHECK (phase IN ('receiving','sealed','quarantined','available','rejected','archiving','archived','deleting','deleted')),
      blob_state TEXT NOT NULL CHECK (blob_state IN ('staging','vault','none')), original_name TEXT NOT NULL,
      byte_size TEXT, sha256 TEXT, validation TEXT NOT NULL CHECK (validation IN ('not-checked','valid','invalid','transfer-failed')),
      coverage TEXT CHECK (coverage IS NULL OR coverage IN ('partial','full-memory-declared','unknown')),
      downloadable INTEGER NOT NULL CHECK (downloadable IN (0,1)), inspection_error TEXT, inspection_facts_json TEXT,
      received_at TEXT NOT NULL, available_at TEXT, purged_at TEXT, purge_at TEXT,
      last_used_at TEXT, last_used_reason TEXT CHECK (last_used_reason IS NULL OR last_used_reason IN ('seed','download','analysis','release','restore','reuse','pdb_reference')),
      disposition TEXT CHECK (disposition IS NULL OR disposition IN ('work_needed','released')),
      archive_trigger TEXT CHECK (archive_trigger IS NULL OR archive_trigger IN ('deadline','lru','operator')),
      archive_retry_at TEXT, archive_attempts INTEGER NOT NULL DEFAULT 0 CHECK (archive_attempts >= 0),
      archived_at TEXT
    ) STRICT;
    INSERT INTO dumps_rebuilt(dump_id, case_id, phase, blob_state, original_name, byte_size, sha256, validation, coverage, downloadable, inspection_error, inspection_facts_json, received_at, available_at, purged_at, purge_at, last_used_at, last_used_reason, disposition, archive_trigger, archive_retry_at, archive_attempts, archived_at)
      SELECT dump_id, case_id, phase, blob_state, original_name, byte_size, sha256, validation, coverage, downloadable, inspection_error, inspection_facts_json, received_at, available_at, purged_at, purge_at, NULL, NULL, NULL, NULL, NULL, 0, NULL FROM dumps;
    DROP TABLE dumps;
    ALTER TABLE dumps_rebuilt RENAME TO dumps;
    CREATE TRIGGER dumps_case_immutable BEFORE UPDATE OF case_id ON dumps WHEN OLD.case_id <> NEW.case_id BEGIN SELECT RAISE(ABORT, 'dump case association is immutable'); END;
    CREATE INDEX dumps_case_idx ON dumps(case_id);
    CREATE INDEX dumps_purge_due_idx ON dumps(purge_at, phase);
    CREATE INDEX dumps_received_idx ON dumps(received_at, dump_id);
    CREATE INDEX dumps_sha256_idx ON dumps(sha256);
    CREATE INDEX dumps_lru_idx ON dumps(phase, last_used_at, dump_id);
    UPDATE dumps SET last_used_at = COALESCE(available_at, received_at), last_used_reason = 'seed'
      WHERE last_used_at IS NULL AND phase IN ('available','rejected') AND blob_state = 'vault';
    UPDATE dumps SET disposition = 'work_needed' WHERE phase = 'available' AND disposition IS NULL;
      `);
    }
    if (tables.has("symbol_artifacts")) {
      database.exec(`
    ALTER TABLE symbol_artifacts ADD COLUMN last_used_at TEXT;
    ALTER TABLE symbol_artifacts ADD COLUMN last_used_reason TEXT;
    ALTER TABLE symbol_artifacts ADD COLUMN serving_state TEXT NOT NULL DEFAULT 'live' CHECK (serving_state IN ('live','archiving','archived'));
    ALTER TABLE symbol_artifacts ADD COLUMN archive_trigger TEXT;
    ALTER TABLE symbol_artifacts ADD COLUMN archive_retry_at TEXT;
    ALTER TABLE symbol_artifacts ADD COLUMN archive_attempts INTEGER NOT NULL DEFAULT 0 CHECK (archive_attempts >= 0);
    ALTER TABLE symbol_artifacts ADD COLUMN archived_at TEXT;
    UPDATE symbol_artifacts SET last_used_at = created_at, last_used_reason = 'seed' WHERE last_used_at IS NULL;
    CREATE INDEX symbol_artifacts_lru_idx ON symbol_artifacts(kind, serving_state, last_used_at, artifact_id);
      `);
    }
    if (tables.has("dumps")) {
      database.exec(`
    CREATE TABLE dump_pdb_refs (
      dump_id TEXT NOT NULL REFERENCES dumps(dump_id),
      debug_file TEXT NOT NULL,
      debug_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (debug_file, debug_id, dump_id)
    ) STRICT;
    CREATE INDEX dump_pdb_refs_dump_idx ON dump_pdb_refs(dump_id);
    CREATE INDEX dump_pdb_refs_identity_idx ON dump_pdb_refs(debug_file, debug_id);

    CREATE TABLE dump_linkage (
      dump_id TEXT PRIMARY KEY REFERENCES dumps(dump_id),
      status TEXT NOT NULL CHECK (status IN ('pending','ready','uncertain','unindexed','no_identity')),
      detail TEXT,
      updated_at TEXT NOT NULL
    ) STRICT;
      `);
    }
    database.exec(`
    CREATE TABLE archive_receipts (
      receipt_id TEXT PRIMARY KEY,
      object_kind TEXT NOT NULL CHECK (object_kind IN ('dump','pdb')),
      object_id TEXT NOT NULL,
      completed_at TEXT NOT NULL,
      trigger TEXT NOT NULL CHECK (trigger IN ('deadline','lru','operator')),
      report_count INTEGER,
      reference_count INTEGER
    ) STRICT;
    CREATE INDEX archive_receipts_object_idx ON archive_receipts(object_kind, object_id, completed_at);

    CREATE TABLE retention_pass (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      occurred_at TEXT NOT NULL,
      report_json TEXT NOT NULL
    ) STRICT;

    CREATE TABLE retention_alarms (
      alarm_id TEXT PRIMARY KEY,
      occurred_at TEXT NOT NULL,
      kind TEXT NOT NULL,
      object_id TEXT NOT NULL,
      detail TEXT NOT NULL,
      resolved_at TEXT
    ) STRICT;
    `);
  } },
];
/**
 * Applies pending migrations in ascending version order, each inside its own
 * transaction. `throughVersion` exists for schema-version tests that need a
 * historical database state; production callers apply everything.
 */
export function applyMigrations(database: Database.Database, throughVersion: number = Number.POSITIVE_INFINITY): void {
  database.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL) STRICT;`);
  const applied = new Set((database.prepare("SELECT version FROM schema_migrations").all() as Array<{version: number | bigint}>).map(row => Number(row.version)));
  const pending = migrations.filter(migration => migration.version <= throughVersion && !applied.has(migration.version));
  if (pending.length === 0) return;
  /* Table rebuilds (migration 5) drop a parent table while its rows still live
   * in the rebuilt child table, which foreign key enforcement rejects. The
   * documented rebuild procedure (SQLite: "Making Other Kinds Of Table Schema
   * Changes") runs with foreign keys off and verifies with foreign_key_check
   * once they are back on; `PRAGMA foreign_keys` is a no-op inside a
   * transaction, so the switch wraps the whole pending batch -- every migration
   * still commits in its own transaction. */
  database.pragma("foreign_keys = OFF");
  try {
    for (const migration of pending) {
      database.transaction(() => {
        if (migration.apply !== undefined) migration.apply(database);
        else if (migration.sql !== undefined) database.exec(migration.sql);
        else throw new DumpLedgerError("integrity_failure", `migration ${migration.version} has no body`);
        database.prepare("INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)").run(migration.version, new Date().toISOString());
      })();
    }
  } finally {
    database.pragma("foreign_keys = ON");
  }
  const violations = database.pragma("foreign_key_check") as readonly unknown[];
  if (violations.length > 0) throw new DumpLedgerError("integrity_failure", `migrations left ${violations.length} foreign key violation(s)`);
}
