import { randomBytes } from "node:crypto";
import { join } from "node:path";

import { isSupportedPasswordHash } from "./passwords.js";
import { OperatorSessions, newAuthId, parseSetupToken } from "./sessions.js";
import { openUserDirectory } from "./sqlite-user-directory.js";
import type { DomainHistoryProbe, UserDirectory } from "./user-directory.js";

export class IdentityStartupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "IdentityStartupError";
  }
}

export interface IdentityStartup {
  readonly directory: UserDirectory;
  readonly sessions: OperatorSessions;
  readonly mode: "ready" | "setup";
}

export interface InitializeIdentityOptions {
  readonly dataRoot: string;
  readonly legacyPasswordHash: string | undefined;
  /** Explicit one-time authorization to import the pre-multi-user operator. */
  readonly allowLegacyImport?: boolean;
  readonly setupToken: string | undefined;
  readonly probe: DomainHistoryProbe;
  readonly interactiveTerminal: boolean;
  readonly secureCookies: boolean;
  readonly stdout?: { write(chunk: string): unknown };
  readonly random?: (bytes: number) => Buffer;
  readonly now?: () => number;
  readonly directory?: UserDirectory;
}

/**
 * Classifies identity state before the process listens. Failures throw and do
 * not write the domain ledger. See design section 5.1.
 */
export function initializeIdentity(options: InitializeIdentityOptions): IdentityStartup {
  const directory = options.directory ?? openUserDirectory(join(options.dataRoot, "auth.sqlite"));
  const users = directory.userCount();
  const marker = directory.hasRootMarker();
  const legacy = options.legacyPasswordHash;
  try {
    if (users > 0) {
      return ready(directory, options);
    }
    if (marker) {
      throw new IdentityStartupError("authentication database has a root marker but no users");
    }
    if (legacy !== undefined && legacy.length > 0) {
      if (options.allowLegacyImport !== true) {
        throw new IdentityStartupError(
          "legacy operator import requires DUMP_LEDGER_IMPORT_LEGACY_OPERATOR=true; otherwise use offline root recovery",
        );
      }
      if (!isSupportedPasswordHash(legacy)) {
        throw new IdentityStartupError("DUMP_LEDGER_OPERATOR_PASSWORD_HASH is not a supported scrypt value");
      }
      const now = new Date(options.now?.() ?? Date.now()).toISOString();
      const inserted = directory.tryInsertInitialRoot({
        userId: newAuthId("user", options.random ?? randomBytes),
        displayName: "root",
        passwordHash: legacy,
        mustChangePassword: false,
        now,
      });
      if (!inserted) throw new IdentityStartupError("root import lost a race with an existing user");
      directory.recordSecurityEvent({ action: "legacy_import", outcome: "success", now, detail: { username: "root" } });
      return ready(directory, options);
    }
    if (options.allowLegacyImport === true) {
      throw new IdentityStartupError("DUMP_LEDGER_IMPORT_LEGACY_OPERATOR requires DUMP_LEDGER_OPERATOR_PASSWORD_HASH");
    }
    if (options.probe.hasDomainHistory()) {
      throw new IdentityStartupError("domain history exists without an identity database; run offline root recovery");
    }
    const setupCode = resolveSetupCode(options);
    const sessions = new OperatorSessions({
      directory,
      secureCookies: options.secureCookies,
      setupCode,
      ...(options.now === undefined ? {} : { now: options.now }),
      ...(options.random === undefined ? {} : { random: options.random }),
    });
    return { directory, sessions, mode: "setup" };
  } catch (error) {
    if (options.directory === undefined) directory.close();
    throw error;
  }
}

function ready(directory: UserDirectory, options: InitializeIdentityOptions): IdentityStartup {
  return {
    directory,
    mode: "ready",
    sessions: new OperatorSessions({
      directory,
      secureCookies: options.secureCookies,
      ...(options.now === undefined ? {} : { now: options.now }),
      ...(options.random === undefined ? {} : { random: options.random }),
    }),
  };
}

function resolveSetupCode(options: InitializeIdentityOptions): string {
  const configured = options.setupToken;
  if (configured !== undefined && configured.length > 0) {
    if (parseSetupToken(configured) === undefined) {
      throw new IdentityStartupError("DUMP_LEDGER_SETUP_TOKEN must be canonical base64url of exactly 32 bytes");
    }
    return configured;
  }
  if (!options.interactiveTerminal) {
    throw new IdentityStartupError("fresh setup requires DUMP_LEDGER_SETUP_TOKEN when stdout is not a terminal");
  }
  const code = (options.random ?? randomBytes)(32).toString("base64url");
  (options.stdout ?? process.stdout).write(`DumpLedger setup code: ${code}\n`);
  return code;
}

export function securityEventRetentionDays(raw: string | undefined): number {
  if (raw === undefined || raw.length === 0) return 90;
  if (!/^[1-9][0-9]*$/.test(raw)) throw new IdentityStartupError("DUMP_LEDGER_SECURITY_EVENT_RETENTION_DAYS must be an integer from 1 through 3650");
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > 3650) {
    throw new IdentityStartupError("DUMP_LEDGER_SECURITY_EVENT_RETENTION_DAYS must be an integer from 1 through 3650");
  }
  return value;
}

export function pruneSecurityEvents(directory: UserDirectory, retentionDays: number, nowMs: number): void {
  const cutoff = new Date(nowMs - retentionDays * 24 * 60 * 60 * 1_000).toISOString();
  for (let batch = 0; batch < 20; batch += 1) {
    if (directory.pruneSecurityEvents(cutoff, 500) === 0) return;
  }
}
