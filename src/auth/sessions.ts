import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

import type { AuditActor, UserRole } from "./actor.js";
import {
  DUMMY_PASSWORD_HASH,
  hashNewPassword,
  hashOperatorPassword,
  isSupportedPasswordHash,
  passwordHashNeedsRehash,
  validateNewPassword,
  verifyPassword,
} from "./passwords.js";
import { FixedWindowRateLimiter } from "./rate-limiter.js";
import { openUserDirectory } from "./sqlite-user-directory.js";
import {
  normalizeUsername,
  type DirectoryResult,
  type UserDirectory,
  type UserMutation,
  type UserRecord,
} from "./user-directory.js";

export { hashOperatorPassword } from "./passwords.js";

const COOKIE_NAME = "dump_ledger_session";
const SESSION_TTL_MS = 8 * 60 * 60 * 1_000;
const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

export interface UserPrincipal {
  readonly kind: "user";
  readonly userId: string;
  readonly username: string;
  readonly displayName: string;
  readonly role: UserRole;
  readonly sessionId: string;
  readonly authzVersion: number;
  readonly authenticatedAt: string;
  readonly csrfToken: string;
  readonly expiresAt: number;
  readonly mustChangePassword: boolean;
  /** Compatibility alias used by existing CSRF helpers. */
  readonly id: string;
}

export type OperatorSession = UserPrincipal;

interface StoredSession {
  readonly userId: string;
  readonly authzVersion: number;
  readonly csrfDigest: Buffer;
  readonly csrfToken: string;
  readonly expiresAt: number;
  readonly authenticatedAt: string;
}

export interface LoginResult {
  readonly setCookie: string;
  readonly csrfToken: string;
  readonly expiresAt: number;
  readonly principal: UserPrincipal;
}

export interface OperatorSessionsOptions {
  readonly directory?: UserDirectory;
  readonly secureCookies: boolean;
  readonly setupCode?: string;
  readonly now?: () => number;
  readonly random?: (bytes: number) => Buffer;
  readonly ttlMs?: number;
  /** Test/upgrade compatibility: import this hash as root when the directory is empty. */
  readonly passwordHash?: string;
}

function digest(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

function equalDigest(left: Buffer, right: Buffer): boolean {
  return left.byteLength === right.byteLength && timingSafeEqual(left, right);
}

export function newAuthId(prefix: "user" | "secevt", random: (bytes: number) => Buffer = randomBytes): string {
  const bytes = random(26);
  let body = "";
  for (const byte of bytes) body += CROCKFORD[byte % 32];
  return `${prefix}_${body}`;
}

function cookieValue(cookieHeader: string | undefined, name: string): string | undefined {
  if (cookieHeader === undefined) return undefined;
  for (const part of cookieHeader.split(";")) {
    const separator = part.indexOf("=");
    if (separator === -1) continue;
    if (part.slice(0, separator).trim() === name) {
      const value = part.slice(separator + 1).trim();
      return /^[A-Za-z0-9_-]{16,}$/.test(value) ? value : undefined;
    }
  }
  return undefined;
}

export function parseSetupToken(value: string): Buffer | undefined {
  if (!/^[A-Za-z0-9_-]{43}$/.test(value)) return undefined;
  const decoded = Buffer.from(value, "base64url");
  if (decoded.byteLength !== 32 || decoded.toString("base64url") !== value) return undefined;
  return decoded;
}

export function userActor(principal: UserPrincipal): AuditActor {
  return {
    kind: "user",
    userId: principal.userId,
    label: principal.username,
    role: principal.role,
    authenticatedAt: principal.authenticatedAt,
  };
}

export class OperatorSessions {
  readonly directory: UserDirectory;
  readonly #secureCookies: boolean;
  readonly #now: () => number;
  readonly #random: (bytes: number) => Buffer;
  readonly #ttlMs: number;
  readonly #sessions = new Map<string, StoredSession>();
  readonly #usernameLimiter: FixedWindowRateLimiter;
  #setupDigest: Buffer | undefined;

  constructor(options: OperatorSessionsOptions) {
    const directory = options.directory ?? openUserDirectory(":memory:");
    if (options.directory === undefined && options.passwordHash === undefined && options.setupCode === undefined) {
      throw new Error("an authentication directory or bootstrap credential is required");
    }
    this.directory = directory;
    this.#secureCookies = options.secureCookies;
    this.#now = options.now ?? Date.now;
    this.#random = options.random ?? randomBytes;
    this.#ttlMs = options.ttlMs ?? SESSION_TTL_MS;
    this.#usernameLimiter = new FixedWindowRateLimiter({
      limit: 10,
      windowMs: 5 * 60_000,
      maxKeys: 2_048,
      now: this.#now,
    });
    if (options.passwordHash !== undefined) {
      if (!isSupportedPasswordHash(options.passwordHash)) {
        throw new Error("operator password hash is not a supported scrypt value");
      }
      if (this.directory.userCount() === 0 && !this.directory.hasRootMarker()) {
        const now = new Date(this.#now()).toISOString();
        this.directory.tryInsertInitialRoot({
          userId: newAuthId("user", this.#random),
          displayName: "root",
          passwordHash: options.passwordHash,
          mustChangePassword: false,
          now,
        });
      }
    }
    if (options.setupCode !== undefined) {
      const token = parseSetupToken(options.setupCode);
      if (token === undefined) throw new Error("DUMP_LEDGER_SETUP_TOKEN must be canonical base64url of 32 bytes");
      this.#setupDigest = digest(token.toString("base64url"));
    }
  }

  /** In-memory directory preloaded with one root hash. Keeps existing test constructors working. */
  static withPasswordHash(options: {
    readonly passwordHash: string;
    readonly secureCookies: boolean;
    readonly now?: () => number;
    readonly random?: (bytes: number) => Buffer;
  }): OperatorSessions {
    return new OperatorSessions({
      directory: openUserDirectory(":memory:"),
      secureCookies: options.secureCookies,
      passwordHash: options.passwordHash,
      ...(options.now === undefined ? {} : { now: options.now }),
      ...(options.random === undefined ? {} : { random: options.random }),
    });
  }

  get setupRequired(): boolean {
    return this.#setupDigest !== undefined && this.directory.userCount() === 0 && !this.directory.hasRootMarker();
  }

  armSetupCode(code: string): void {
    const token = parseSetupToken(code);
    if (token === undefined) throw new Error("setup code is not canonical");
    this.#setupDigest = digest(code);
  }

  invalidateSetupCode(): void {
    this.#setupDigest = undefined;
  }

  takeUsernameAttempt(usernameNormalized: string): boolean {
    return this.#usernameLimiter.take(`user:${usernameNormalized}`);
  }

  verifySetupCode(presented: string): boolean {
    const expected = this.#setupDigest;
    const actual = digest(presented);
    if (expected === undefined) return equalDigest(actual, digest("setup-inactive"));
    return equalDigest(actual, expected);
  }

  async login(username: string, password: string, remoteAddress?: string): Promise<LoginResult | undefined> {
    const normalized = normalizeUsername(username) ?? username.toLowerCase();
    const nowIso = new Date(this.#now()).toISOString();
    const user = normalizeUsername(username) === undefined ? undefined : this.directory.findByUsername(normalized);
    const hash = user?.passwordHash ?? DUMMY_PASSWORD_HASH;
    const matches = await verifyPassword(password, hash);
    if (user === undefined || !user.enabled || !matches) {
      this.directory.recordSecurityEvent({
        action: "login",
        outcome: "failure",
        ...(user === undefined ? {} : { targetUserId: user.userId }),
        ...(remoteAddress === undefined ? {} : { remoteAddress }),
        now: nowIso,
        detail: { username: normalized },
      });
      return undefined;
    }
    if (passwordHashNeedsRehash(user.passwordHash)) {
      const upgraded = await hashNewPassword(password);
      this.directory.setPassword(user.userId, upgraded, {
        mustChangePassword: user.mustChangePassword,
        revokeAuthz: false,
        now: nowIso,
      });
    }
    const current = this.directory.findById(user.userId) ?? user;
    const issued = this.#issue(current);
    this.directory.recordSecurityEvent({
      action: "login",
      outcome: "success",
      actorUserId: current.userId,
      targetUserId: current.userId,
      ...(remoteAddress === undefined ? {} : { remoteAddress }),
      now: nowIso,
    });
    return issued;
  }

  authenticate(cookieHeader: string | undefined): UserPrincipal | undefined {
    const token = cookieValue(cookieHeader, COOKIE_NAME);
    if (token === undefined) return undefined;
    const id = digest(token).toString("hex");
    const stored = this.#sessions.get(id);
    if (stored === undefined) return undefined;
    if (stored.expiresAt <= this.#now()) {
      this.#sessions.delete(id);
      return undefined;
    }
    const user = this.directory.findById(stored.userId);
    if (user === undefined || !user.enabled || user.authzVersion !== stored.authzVersion) {
      this.#sessions.delete(id);
      return undefined;
    }
    return this.#principal(id, stored, user);
  }

  verifyCsrf(session: UserPrincipal, presented: string | undefined): boolean {
    if (presented === undefined) return false;
    const stored = this.#sessions.get(session.sessionId);
    return stored !== undefined && equalDigest(stored.csrfDigest, digest(presented));
  }

  logout(session: UserPrincipal): string {
    this.#sessions.delete(session.sessionId);
    this.directory.recordSecurityEvent({
      action: "logout",
      outcome: "success",
      actorUserId: session.userId,
      targetUserId: session.userId,
      now: new Date(this.#now()).toISOString(),
    });
    return this.#clearCookie();
  }

  revokeUser(userId: string): number {
    let removed = 0;
    for (const [id, stored] of this.#sessions) {
      if (stored.userId === userId) {
        this.#sessions.delete(id);
        removed += 1;
      }
    }
    return removed;
  }

  async completeSetup(input: {
    readonly setupCode: string;
    readonly displayName: string;
    readonly password: string;
    readonly remoteAddress?: string;
  }): Promise<{ readonly ok: true; readonly login: LoginResult } | { readonly ok: false; readonly code: "unauthenticated" | "invalid_request" | "invalid_transition" }> {
    if (!this.setupRequired) return { ok: false, code: "invalid_transition" };
    if (!this.verifySetupCode(input.setupCode)) {
      this.directory.recordSecurityEvent({
        action: "setup",
        outcome: "failure",
        ...(input.remoteAddress === undefined ? {} : { remoteAddress: input.remoteAddress }),
        now: new Date(this.#now()).toISOString(),
      });
      return { ok: false, code: "unauthenticated" };
    }
    if (!validateNewPassword(input.password)) return { ok: false, code: "invalid_request" };
    const displayName = input.displayName.trim();
    if (displayName.length === 0 || displayName.length > 200) return { ok: false, code: "invalid_request" };
    const passwordHash = await hashNewPassword(input.password);
    const now = new Date(this.#now()).toISOString();
    const inserted = this.directory.tryInsertInitialRoot({
      userId: newAuthId("user", this.#random),
      displayName,
      passwordHash,
      mustChangePassword: false,
      now,
    });
    if (!inserted) return { ok: false, code: "invalid_transition" };
    this.invalidateSetupCode();
    const root = this.directory.findByUsername("root");
    if (root === undefined) return { ok: false, code: "invalid_transition" };
    this.directory.recordSecurityEvent({
      action: "setup",
      outcome: "success",
      actorUserId: root.userId,
      targetUserId: root.userId,
      ...(input.remoteAddress === undefined ? {} : { remoteAddress: input.remoteAddress }),
      now,
    });
    return { ok: true, login: this.#issue(root) };
  }

  async changeOwnPassword(session: UserPrincipal, currentPassword: string, nextPassword: string): Promise<LoginResult | undefined> {
    const user = this.directory.findById(session.userId);
    if (user === undefined || !user.enabled) return undefined;
    if (!await verifyPassword(currentPassword, user.passwordHash)) return undefined;
    if (!validateNewPassword(nextPassword)) return undefined;
    const passwordHash = await hashNewPassword(nextPassword);
    const now = new Date(this.#now()).toISOString();
    const updated = this.directory.setPassword(user.userId, passwordHash, {
      mustChangePassword: false,
      revokeAuthz: true,
      now,
    });
    if (!updated.ok) return undefined;
    this.revokeUser(user.userId);
    this.directory.recordSecurityEvent({
      action: "password_change",
      outcome: "success",
      actorUserId: user.userId,
      targetUserId: user.userId,
      now,
    });
    return this.#issue(updated.value);
  }

  async resetPassword(actor: UserPrincipal, userId: string, temporaryPassword: string): Promise<DirectoryResult<UserRecord>> {
    if (!validateNewPassword(temporaryPassword)) return { ok: false, code: "invalid" };
    const passwordHash = await hashNewPassword(temporaryPassword);
    const now = new Date(this.#now()).toISOString();
    const updated = this.directory.setPassword(userId, passwordHash, {
      mustChangePassword: true,
      revokeAuthz: true,
      now,
    });
    if (!updated.ok) return updated;
    this.revokeUser(userId);
    this.directory.recordSecurityEvent({
      action: "password_reset",
      outcome: "success",
      actorUserId: actor.userId,
      targetUserId: userId,
      now,
    });
    return updated;
  }

  createUser(actor: UserPrincipal, input: { readonly username: string; readonly displayName: string; readonly password: string; readonly role: UserRole }): Promise<DirectoryResult<UserRecord>> {
    return this.#create(actor, input);
  }

  updateUser(actor: UserPrincipal, userId: string, patch: UserMutation): DirectoryResult<UserRecord> {
    const now = new Date(this.#now()).toISOString();
    const updated = this.directory.updateUser(userId, patch, now);
    if (!updated.ok) return updated;
    if (patch.role !== undefined || patch.enabled !== undefined) this.revokeUser(userId);
    this.directory.recordSecurityEvent({
      action: patch.enabled === false ? "disable_user" : patch.role !== undefined ? "role_change" : "update_user",
      outcome: "success",
      actorUserId: actor.userId,
      targetUserId: userId,
      now,
    });
    return updated;
  }

  revokeSessions(actor: UserPrincipal, userId: string): boolean {
    if (this.directory.findById(userId) === undefined) return false;
    const now = new Date(this.#now()).toISOString();
    const updated = this.directory.bumpAuthzVersion(userId, now);
    if (!updated.ok) return false;
    this.revokeUser(userId);
    this.directory.recordSecurityEvent({
      action: "revoke_sessions",
      outcome: "success",
      actorUserId: actor.userId,
      targetUserId: userId,
      now,
    });
    return true;
  }

  clearCookie(): string {
    return this.#clearCookie();
  }

  async #create(actor: UserPrincipal, input: { readonly username: string; readonly displayName: string; readonly password: string; readonly role: UserRole }): Promise<DirectoryResult<UserRecord>> {
    if (normalizeUsername(input.username) === undefined) return { ok: false, code: "invalid" };
    if (input.displayName.trim().length === 0 || input.displayName.length > 200) return { ok: false, code: "invalid" };
    if (!validateNewPassword(input.password)) return { ok: false, code: "invalid" };
    const passwordHash = await hashNewPassword(input.password);
    const now = new Date(this.#now()).toISOString();
    const created = this.directory.createUser(newAuthId("user", this.#random), {
      username: input.username,
      displayName: input.displayName.trim(),
      passwordHash,
      role: input.role,
      mustChangePassword: true,
      now,
    });
    this.directory.recordSecurityEvent({
      action: "create_user",
      outcome: created.ok ? "success" : "failure",
      actorUserId: actor.userId,
      ...(created.ok ? { targetUserId: created.value.userId } : {}),
      now,
      detail: { username: normalizeUsername(input.username) },
    });
    return created;
  }

  #issue(user: UserRecord): LoginResult {
    const token = this.#random(32).toString("base64url");
    const csrfToken = this.#random(32).toString("base64url");
    const expiresAt = this.#now() + this.#ttlMs;
    const authenticatedAt = new Date(this.#now()).toISOString();
    const id = digest(token).toString("hex");
    const stored: StoredSession = {
      userId: user.userId,
      authzVersion: user.authzVersion,
      csrfDigest: digest(csrfToken),
      csrfToken,
      expiresAt,
      authenticatedAt,
    };
    this.#sessions.set(id, stored);
    return {
      csrfToken,
      expiresAt,
      principal: this.#principal(id, stored, user),
      setCookie: this.#setCookie(token),
    };
  }

  #principal(id: string, stored: StoredSession, user: UserRecord): UserPrincipal {
    return {
      kind: "user",
      id,
      sessionId: id,
      userId: user.userId,
      username: user.username,
      displayName: user.displayName,
      role: user.role,
      authzVersion: user.authzVersion,
      authenticatedAt: stored.authenticatedAt,
      csrfToken: stored.csrfToken,
      expiresAt: stored.expiresAt,
      mustChangePassword: user.mustChangePassword,
    };
  }

  #setCookie(token: string): string {
    const secure = this.#secureCookies ? "; Secure" : "";
    return `${COOKIE_NAME}=${token}; Path=/; Max-Age=${Math.floor(this.#ttlMs / 1_000)}; HttpOnly; SameSite=Strict${secure}`;
  }

  #clearCookie(): string {
    return `${COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict${this.#secureCookies ? "; Secure" : ""}`;
  }
}

/**
 * Compatibility constructor used by tests and call sites that still pass
 * `{ passwordHash, secureCookies }`. New composition uses {@link OperatorSessions}.
 */
export function operatorSessionsFromPasswordHash(options: {
  readonly passwordHash: string;
  readonly secureCookies: boolean;
  readonly now?: () => number;
}): OperatorSessions {
  return OperatorSessions.withPasswordHash(options);
}
