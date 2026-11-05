import { chmodSync, existsSync } from "node:fs";
import { randomBytes } from "node:crypto";
import BetterSqlite3 from "better-sqlite3";

import type { UserRole } from "./actor.js";
import {
  normalizeUsername,
  type DirectoryResult,
  type NewUserInput,
  type SecurityEventInput,
  type UserDirectory,
  type UserMutation,
  type UserRecord,
} from "./user-directory.js";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  applied_at TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS users (
  user_id TEXT PRIMARY KEY,
  username TEXT NOT NULL,
  username_normalized TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin', 'analyst', 'viewer')),
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  must_change_password INTEGER NOT NULL CHECK (must_change_password IN (0, 1)),
  authz_version INTEGER NOT NULL CHECK (authz_version >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  password_changed_at TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS auth_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS security_events (
  event_id TEXT PRIMARY KEY,
  occurred_at TEXT NOT NULL,
  action TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('success', 'failure')),
  actor_user_id TEXT,
  target_user_id TEXT,
  remote_address TEXT,
  detail_json TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS security_events_time_idx ON security_events(occurred_at, event_id);
CREATE INDEX IF NOT EXISTS security_events_target_idx ON security_events(target_user_id, occurred_at);
`;

interface UserRow {
  readonly user_id: string;
  readonly username: string;
  readonly username_normalized: string;
  readonly display_name: string;
  readonly password_hash: string;
  readonly role: string;
  readonly enabled: number;
  readonly must_change_password: number;
  readonly authz_version: number;
  readonly created_at: string;
  readonly updated_at: string;
  readonly password_changed_at: string;
}

function tighten(path: string): void {
  if (path === ":memory:" || path.length === 0) return;
  if (existsSync(path)) chmodSync(path, 0o600);
}

function rowToUser(row: UserRow): UserRecord {
  const role = row.role;
  if (role !== "admin" && role !== "analyst" && role !== "viewer") {
    throw new Error("auth database contains an unknown role");
  }
  return {
    userId: row.user_id,
    username: row.username,
    usernameNormalized: row.username_normalized,
    displayName: row.display_name,
    passwordHash: row.password_hash,
    role,
    enabled: row.enabled === 1,
    mustChangePassword: row.must_change_password === 1,
    authzVersion: Number(row.authz_version),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    passwordChangedAt: row.password_changed_at,
  };
}

export class SqliteUserDirectory implements UserDirectory {
  readonly databasePath: string;
  readonly #db: BetterSqlite3.Database;

  constructor(databasePath: string) {
    this.databasePath = databasePath;
    this.#db = new BetterSqlite3(databasePath);
    this.#db.pragma("foreign_keys = ON");
    this.#db.pragma("journal_mode = WAL");
    this.#db.exec(SCHEMA);
    const applied = this.#db.prepare("SELECT 1 AS present FROM schema_migrations WHERE version = 1").get();
    if (applied === undefined) {
      this.#db.prepare("INSERT INTO schema_migrations(version, applied_at) VALUES (1, ?)").run(new Date().toISOString());
    }
    tighten(databasePath);
    tighten(`${databasePath}-wal`);
    tighten(`${databasePath}-shm`);
    const integrity = this.integrityCheck();
    if (integrity.length !== 1 || integrity[0] !== "ok") {
      this.#db.close();
      throw new Error("auth database integrity check failed");
    }
  }

  userCount(): number {
    const row = this.#db.prepare("SELECT COUNT(*) AS n FROM users").get() as { n: number };
    return Number(row.n);
  }

  hasRootMarker(): boolean {
    return this.#db.prepare("SELECT 1 AS present FROM auth_meta WHERE key = 'initial_root_created_at'").get() !== undefined;
  }

  integrityCheck(): readonly string[] {
    const rows = this.#db.pragma("integrity_check") as Array<{ integrity_check: string }>;
    return rows.map(row => row.integrity_check);
  }

  findById(userId: string): UserRecord | undefined {
    const row = this.#db.prepare("SELECT * FROM users WHERE user_id = ?").get(userId) as UserRow | undefined;
    return row === undefined ? undefined : rowToUser(row);
  }

  findByUsername(usernameNormalized: string): UserRecord | undefined {
    const row = this.#db.prepare("SELECT * FROM users WHERE username_normalized = ?").get(usernameNormalized) as UserRow | undefined;
    return row === undefined ? undefined : rowToUser(row);
  }

  listUsers(): readonly UserRecord[] {
    const rows = this.#db.prepare("SELECT * FROM users ORDER BY username_normalized").all() as UserRow[];
    return rows.map(rowToUser);
  }

  tryInsertInitialRoot(input: {
    readonly userId: string;
    readonly displayName: string;
    readonly passwordHash: string;
    readonly mustChangePassword: boolean;
    readonly now: string;
  }): boolean {
    const insert = this.#db.transaction(() => {
      const users = Number((this.#db.prepare("SELECT COUNT(*) AS n FROM users").get() as { n: number }).n);
      if (users > 0 || this.hasRootMarker()) return false;
      this.#db.prepare(`INSERT INTO users(
        user_id, username, username_normalized, display_name, password_hash, role, enabled,
        must_change_password, authz_version, created_at, updated_at, password_changed_at
      ) VALUES (?, 'root', 'root', ?, ?, 'admin', 1, ?, 1, ?, ?, ?)`).run(
        input.userId,
        input.displayName,
        input.passwordHash,
        input.mustChangePassword ? 1 : 0,
        input.now,
        input.now,
        input.now,
      );
      this.#db.prepare("INSERT INTO auth_meta(key, value) VALUES ('initial_root_created_at', ?)").run(input.now);
      return true;
    });
    return insert.immediate();
  }

  createUser(userId: string, input: NewUserInput): DirectoryResult<UserRecord> {
    const normalized = normalizeUsername(input.username);
    if (normalized === undefined) return { ok: false, code: "invalid" };
    try {
      this.#db.prepare(`INSERT INTO users(
        user_id, username, username_normalized, display_name, password_hash, role, enabled,
        must_change_password, authz_version, created_at, updated_at, password_changed_at
      ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, 1, ?, ?, ?)`).run(
        userId,
        input.username,
        normalized,
        input.displayName,
        input.passwordHash,
        input.role,
        input.mustChangePassword ? 1 : 0,
        input.now,
        input.now,
        input.now,
      );
    } catch (error) {
      if (isConstraint(error)) return { ok: false, code: "conflict" };
      throw error;
    }
    const created = this.findById(userId);
    if (created === undefined) return { ok: false, code: "invalid" };
    return { ok: true, value: created };
  }

  updateUser(userId: string, patch: UserMutation, now: string): DirectoryResult<UserRecord> {
    const run = this.#db.transaction(() => {
      const current = this.findById(userId);
      if (current === undefined) return { ok: false as const, code: "not_found" as const };
      const role = patch.role ?? current.role;
      const enabled = patch.enabled ?? current.enabled;
      if (this.#losesLastAdmin(current, role, enabled)) return { ok: false as const, code: "last_admin" as const };
      const authzChanged = role !== current.role || enabled !== current.enabled;
      this.#db.prepare(`UPDATE users SET display_name = ?, role = ?, enabled = ?, updated_at = ?,
        authz_version = authz_version + ? WHERE user_id = ?`).run(
        patch.displayName ?? current.displayName,
        role,
        enabled ? 1 : 0,
        now,
        authzChanged ? 1 : 0,
        userId,
      );
      const updated = this.findById(userId);
      if (updated === undefined) return { ok: false as const, code: "not_found" as const };
      return { ok: true as const, value: updated };
    });
    return run.immediate();
  }

  setPassword(userId: string, passwordHash: string, options: {
    readonly mustChangePassword: boolean;
    readonly revokeAuthz: boolean;
    readonly now: string;
  }): DirectoryResult<UserRecord> {
    const run = this.#db.transaction(() => {
      const current = this.findById(userId);
      if (current === undefined) return { ok: false as const, code: "not_found" as const };
      this.#db.prepare(`UPDATE users SET password_hash = ?, must_change_password = ?, password_changed_at = ?,
        updated_at = ?, authz_version = authz_version + ? WHERE user_id = ?`).run(
        passwordHash,
        options.mustChangePassword ? 1 : 0,
        options.now,
        options.now,
        options.revokeAuthz ? 1 : 0,
        userId,
      );
      const updated = this.findById(userId);
      if (updated === undefined) return { ok: false as const, code: "not_found" as const };
      return { ok: true as const, value: updated };
    });
    return run.immediate();
  }

  bumpAuthzVersion(userId: string, now: string): DirectoryResult<UserRecord> {
    const run = this.#db.transaction(() => {
      const current = this.findById(userId);
      if (current === undefined) return { ok: false as const, code: "not_found" as const };
      this.#db.prepare(`UPDATE users SET updated_at = ?, authz_version = authz_version + 1 WHERE user_id = ?`).run(now, userId);
      const updated = this.findById(userId);
      if (updated === undefined) return { ok: false as const, code: "not_found" as const };
      return { ok: true as const, value: updated };
    });
    return run.immediate();
  }

  recordSecurityEvent(event: SecurityEventInput): void {
    const detail = JSON.stringify(event.detail ?? {});
    this.#db.prepare(`INSERT INTO security_events(
      event_id, occurred_at, action, outcome, actor_user_id, target_user_id, remote_address, detail_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(
      newEventId(),
      event.now,
      event.action,
      event.outcome,
      event.actorUserId ?? null,
      event.targetUserId ?? null,
      event.remoteAddress ?? null,
      detail,
    );
  }

  pruneSecurityEvents(retainBeforeIso: string, batchSize: number): number {
    const limit = Math.max(1, Math.min(batchSize, 1_000));
    const result = this.#db.prepare(`DELETE FROM security_events WHERE event_id IN (
      SELECT event_id FROM security_events WHERE occurred_at < ? ORDER BY occurred_at, event_id LIMIT ?
    )`).run(retainBeforeIso, limit);
    return Number(result.changes);
  }

  close(): void {
    this.#db.close();
  }

  #losesLastAdmin(current: UserRecord, role: UserRole, enabled: boolean): boolean {
    if (current.role !== "admin" || !current.enabled) return false;
    if (role === "admin" && enabled) return false;
    const row = this.#db.prepare(
      "SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND enabled = 1",
    ).get() as { n: number };
    return Number(row.n) <= 1;
  }
}

function isConstraint(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { code?: string }).code === "SQLITE_CONSTRAINT_UNIQUE";
}

function newEventId(): string {
  const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
  const bytes = randomBytes(26);
  let body = "";
  for (const byte of bytes) body += alphabet[byte % 32];
  return `secevt_${body}`;
}

export function openUserDirectory(databasePath: string): SqliteUserDirectory {
  return new SqliteUserDirectory(databasePath);
}
