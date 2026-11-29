/**
 * Browser copy of the global RBAC matrix (design section 7.1). Server guards
 * remain authoritative; this only hides controls the current session cannot use.
 */

export type SessionPermission =
  | "case.read"
  | "event.read"
  | "analysis.read"
  | "case.mutate"
  | "grant.mutate"
  | "analysis.write"
  | "dump.download"
  | "symbols.read"
  | "symbols.ingest"
  | "retention.manage"
  | "symbols.purge"
  | "symbols.restore"
  | "webhooks.manage"
  | "transfer.manage"
  | "operations.read"
  | "users.manage";

export type SessionRole = "admin" | "analyst" | "viewer";

const ANALYST: readonly SessionPermission[] = [
  "case.read",
  "event.read",
  "analysis.read",
  "case.mutate",
  "grant.mutate",
  "analysis.write",
  "dump.download",
  "symbols.read",
  "symbols.ingest",
];

const VIEWER: readonly SessionPermission[] = ["case.read", "event.read", "analysis.read", "symbols.read"];

const ALL: readonly SessionPermission[] = [
  ...ANALYST,
  "retention.manage",
  "symbols.purge",
  "symbols.restore",
  "webhooks.manage",
  "transfer.manage",
  "operations.read",
  "users.manage",
];

const GRANTED: Readonly<Record<SessionRole, ReadonlySet<SessionPermission>>> = {
  admin: new Set(ALL),
  analyst: new Set(ANALYST),
  viewer: new Set(VIEWER),
};

export function roleAllows(role: SessionRole, permission: SessionPermission): boolean {
  return GRANTED[role].has(permission);
}
