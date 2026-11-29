import type { UserRole } from "./actor.js";

export type Permission =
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

const ANALYST: readonly Permission[] = [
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

const VIEWER: readonly Permission[] = ["case.read", "event.read", "analysis.read", "symbols.read"];

const ALL: readonly Permission[] = [
  ...ANALYST,
  "retention.manage",
  "symbols.purge",
  "symbols.restore",
  "webhooks.manage",
  "transfer.manage",
  "operations.read",
  "users.manage",
];

const GRANTED: Readonly<Record<UserRole, ReadonlySet<Permission>>> = {
  admin: new Set(ALL),
  analyst: new Set(ANALYST),
  viewer: new Set(VIEWER),
};

export function roleAllows(role: UserRole, permission: Permission): boolean {
  return GRANTED[role].has(permission);
}
