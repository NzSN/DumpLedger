import type { UserRole } from "./actor.js";

/** Read-only question asked of the domain ledger. The auth store never opens it. */
export interface DomainHistoryProbe {
  hasDomainHistory(): boolean;
}

export interface UserRecord {
  readonly userId: string;
  readonly username: string;
  readonly usernameNormalized: string;
  readonly displayName: string;
  readonly passwordHash: string;
  readonly role: UserRole;
  readonly enabled: boolean;
  readonly mustChangePassword: boolean;
  readonly authzVersion: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly passwordChangedAt: string;
}

export interface NewUserInput {
  readonly username: string;
  readonly displayName: string;
  readonly passwordHash: string;
  readonly role: UserRole;
  readonly mustChangePassword: boolean;
  readonly now: string;
}

export type UserMutation =
  | { readonly displayName?: string; readonly role?: UserRole; readonly enabled?: boolean };

export type DirectoryResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly code: "conflict" | "not_found" | "last_admin" | "invalid" };

export interface SecurityEventInput {
  readonly action: string;
  readonly outcome: "success" | "failure";
  readonly actorUserId?: string;
  readonly targetUserId?: string;
  readonly remoteAddress?: string;
  readonly detail?: Readonly<Record<string, unknown>>;
  readonly now: string;
}

/**
 * Authentication and account port. Implementations own `auth.sqlite` only.
 * There is no user deletion.
 */
export interface UserDirectory {
  readonly databasePath: string;
  userCount(): number;
  hasRootMarker(): boolean;
  integrityCheck(): readonly string[];
  findById(userId: string): UserRecord | undefined;
  findByUsername(usernameNormalized: string): UserRecord | undefined;
  listUsers(): readonly UserRecord[];
  /**
   * Insert the first root administrator and the root marker in one transaction.
   * Returns false when a user or marker already exists. The caller supplies the
   * password hash; this method does not hash secrets.
   */
  tryInsertInitialRoot(input: {
    readonly userId: string;
    readonly displayName: string;
    readonly passwordHash: string;
    readonly mustChangePassword: boolean;
    readonly now: string;
  }): boolean;
  createUser(userId: string, input: NewUserInput): DirectoryResult<UserRecord>;
  updateUser(userId: string, patch: UserMutation, now: string): DirectoryResult<UserRecord>;
  /**
   * Replace a password hash. `revokeAuthz` increments `authzVersion` so existing
   * sessions fail closed. Last-admin protection refuses to disable the only
   * enabled administrator as a side effect; a password change itself is allowed.
   */
  setPassword(userId: string, passwordHash: string, options: {
    readonly mustChangePassword: boolean;
    readonly revokeAuthz: boolean;
    readonly now: string;
  }): DirectoryResult<UserRecord>;
  /**
   * Increment `authzVersion` without changing the password hash or
   * `password_changed_at`. Used for explicit session revocation.
   */
  bumpAuthzVersion(userId: string, now: string): DirectoryResult<UserRecord>;
  recordSecurityEvent(event: SecurityEventInput): void;
  pruneSecurityEvents(retainBeforeIso: string, batchSize: number): number;
  close(): void;
}

/** ASCII lowercase identity key. Display names stay separate. */
export function normalizeUsername(username: string): string | undefined {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(username)) return undefined;
  return username.toLowerCase();
}
