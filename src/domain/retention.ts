/**
 * LRU retention vocabulary and helpers (docs/lru-retention/lru-retention-proposal.md).
 *
 * Modes, windows, recency, disposition, and archive triggers live here so the
 * engine, ledger, HTTP layer, and tests share one closed set of literals.
 * Settings are process-wide startup values; a later window change recalculates
 * eligibility from stored use times rather than rewriting last-use.
 */

export const LruModes = ["off", "preview", "enforce"] as const;
export type LruMode = (typeof LruModes)[number];

export const DumpDispositions = ["work_needed", "released"] as const;
export type DumpDisposition = (typeof DumpDispositions)[number];

export const LastUsedReasons = [
  "seed",
  "download",
  "analysis",
  "release",
  "restore",
  "reuse",
  "pdb_reference",
] as const;
export type LastUsedReason = (typeof LastUsedReasons)[number];

export const ArchiveTriggers = ["deadline", "lru", "operator"] as const;
export type ArchiveTrigger = (typeof ArchiveTriggers)[number];

export const RestoreTriggers = ["operator", "reuse", "ingest"] as const;
export type RestoreTrigger = (typeof RestoreTriggers)[number];

export const SymbolServingStates = ["live", "archiving", "archived"] as const;
export type SymbolServingState = (typeof SymbolServingStates)[number];

export const DumpLinkageStatuses = ["pending", "ready", "uncertain", "unindexed", "no_identity"] as const;
export type DumpLinkageStatus = (typeof DumpLinkageStatuses)[number];

export const MIN_LRU_WINDOW_DAYS = 1;
export const MAX_LRU_WINDOW_DAYS = 3_650;
export const DEFAULT_DUMP_LRU_DAYS = 30;
export const DEFAULT_PDB_LRU_DAYS = 90;
export const LRU_DAY_MS = 86_400 * 1_000;
export const DEFAULT_RETENTION_INTERVAL_MS = 60_000;
export const DEFAULT_RETENTION_BATCH_SIZE = 32;

export interface RetentionSettings {
  readonly dumpMode: LruMode;
  readonly pdbMode: LruMode;
  readonly dumpWindowDays: number;
  readonly pdbWindowDays: number;
}

export const DEFAULT_RETENTION_SETTINGS: RetentionSettings = {
  dumpMode: "off",
  pdbMode: "off",
  dumpWindowDays: DEFAULT_DUMP_LRU_DAYS,
  pdbWindowDays: DEFAULT_PDB_LRU_DAYS,
};

function parseMember<T extends string>(values: readonly T[], value: unknown, label: string): T {
  if (typeof value !== "string" || !values.includes(value as T)) throw new TypeError(`invalid ${label}`);
  return value as T;
}

export const parseLruMode = (value: unknown): LruMode => parseMember(LruModes, value, "LRU mode");
export const parseDumpDisposition = (value: unknown): DumpDisposition => parseMember(DumpDispositions, value, "dump disposition");
export const parseLastUsedReason = (value: unknown): LastUsedReason => parseMember(LastUsedReasons, value, "last-used reason");
export const parseArchiveTrigger = (value: unknown): ArchiveTrigger => parseMember(ArchiveTriggers, value, "archive trigger");
export const parseRestoreTrigger = (value: unknown): RestoreTrigger => parseMember(RestoreTriggers, value, "restore trigger");
export const parseSymbolServingState = (value: unknown): SymbolServingState => parseMember(SymbolServingStates, value, "symbol serving state");
export const parseDumpLinkageStatus = (value: unknown): DumpLinkageStatus => parseMember(DumpLinkageStatuses, value, "dump linkage status");

export function isLruMode(value: unknown): value is LruMode {
  return typeof value === "string" && (LruModes as readonly string[]).includes(value);
}

export function parseLruWindowDays(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < MIN_LRU_WINDOW_DAYS || value > MAX_LRU_WINDOW_DAYS) {
    throw new TypeError(`${label} must be an integer from ${MIN_LRU_WINDOW_DAYS} through ${MAX_LRU_WINDOW_DAYS}`);
  }
  return value;
}

/** Environment parser used at process start; unknown modes and invalid numbers fail boot. */
export function retentionSettingsFromEnvironment(env: NodeJS.Dict<string>): RetentionSettings {
  return {
    dumpMode: parseEnvMode(env.DUMP_LEDGER_DUMP_LRU_MODE, "DUMP_LEDGER_DUMP_LRU_MODE"),
    pdbMode: parseEnvMode(env.DUMP_LEDGER_PDB_LRU_MODE, "DUMP_LEDGER_PDB_LRU_MODE"),
    dumpWindowDays: parseEnvDays(env.DUMP_LEDGER_DUMP_LRU_DAYS, DEFAULT_DUMP_LRU_DAYS, "DUMP_LEDGER_DUMP_LRU_DAYS"),
    pdbWindowDays: parseEnvDays(env.DUMP_LEDGER_PDB_LRU_DAYS, DEFAULT_PDB_LRU_DAYS, "DUMP_LEDGER_PDB_LRU_DAYS"),
  };
}

function parseEnvMode(value: string | undefined, name: string): LruMode {
  const text = value === undefined || value.length === 0 ? "off" : value;
  if (!isLruMode(text)) throw new Error(`${name} must be off, preview, or enforce`);
  return text;
}

function parseEnvDays(value: string | undefined, fallback: number, name: string): number {
  const text = value === undefined || value.length === 0 ? String(fallback) : value;
  const parsed = Number(text);
  if (!Number.isInteger(parsed) || parsed < MIN_LRU_WINDOW_DAYS || parsed > MAX_LRU_WINDOW_DAYS) {
    throw new Error(`${name} must be an integer from ${MIN_LRU_WINDOW_DAYS} through ${MAX_LRU_WINDOW_DAYS}`);
  }
  return parsed;
}

/**
 * An object is cold at the first instant last_used_at + window_days * 86400s <= now.
 * ISO-8601 UTC timestamps compare correctly as instants via Date.parse.
 */
export function isColdAt(lastUsedAt: string, windowDays: number, now: string): boolean {
  const lastMs = Date.parse(lastUsedAt);
  const nowMs = Date.parse(now);
  if (!Number.isFinite(lastMs) || !Number.isFinite(nowMs)) throw new TypeError("last-used and now must be canonical ISO timestamps");
  return lastMs + windowDays * LRU_DAY_MS <= nowMs;
}

/** Earliest instant the object becomes LRU-eligible; null when last-use is missing. */
export function lruEligibleAt(lastUsedAt: string | null, windowDays: number): string | null {
  if (lastUsedAt === null) return null;
  const lastMs = Date.parse(lastUsedAt);
  if (!Number.isFinite(lastMs)) throw new TypeError("last-used must be a canonical ISO timestamp");
  return new Date(lastMs + windowDays * LRU_DAY_MS).toISOString();
}

/** Recency is monotonic: a late event or backward clock step cannot shorten it. */
export function maxTimestamp(stored: string | null, eventTime: string): string {
  if (stored === null) return eventTime;
  return stored >= eventTime ? stored : eventTime;
}

const INITIAL_RETRY_MS = 60_000;
const MAX_RETRY_MS = 3_600_000;

/** Retry backoff for a failed archive finish; attempt 0 is the first retry. */
export function archiveRetryAt(now: string, attempts: number): string {
  if (!Number.isSafeInteger(attempts) || attempts < 0) throw new TypeError("archive attempts must be a nonnegative integer");
  const shift = Math.min(attempts, 6);
  const delay = Math.min(INITIAL_RETRY_MS * (2 ** shift), MAX_RETRY_MS);
  return new Date(Date.parse(now) + delay).toISOString();
}
