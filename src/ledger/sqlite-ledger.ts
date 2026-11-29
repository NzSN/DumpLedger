import type { RichAnalysisDetail } from "../domain/rich-report.js";
import { createHash } from "node:crypto";
import BetterSqlite3 from "better-sqlite3";
import { DumpLedgerError } from "../domain/errors.js";
import { parseAnalysisId, parseAuditEventId, parseCaseId, parseCustomerId, parseDumpId, parseGrantId, parseSymbolArtifactId, type AnalysisId, type AuditEventId, type CaseId, type CustomerId, type DumpId, type GrantId, type SymbolArtifactId } from "../domain/ids.js";
import { isCoverageKind, parseBlobState, parseCaseStatus, parseDumpPhase, parseSymbolArtifactKind, parseTokenState, parseValidationState, type CaseStatus, type CoverageKind, type DumpPhase, type SymbolArtifactKind, type SymbolIngestAuthChannel, type TokenState, type ValidationState } from "../domain/lifecycle.js";
import { archiveRetryAt, maxTimestamp, parseArchiveTrigger, parseDumpDisposition, parseDumpLinkageStatus, parseLastUsedReason, parseSymbolServingState, type ArchiveTrigger, type DumpDisposition, type DumpLinkageStatus, type LastUsedReason, type RestoreTrigger } from "../domain/retention.js";
import type { AnalysisOutcome } from "../engine/commands.js";
import { isDebugSymbolArtifact, type AuditEventProjection, type DumpLedgerProjection, type DumpProjection, type GrantProjection, type StoredAnalysisReport, type StoredSymbolArtifact } from "../engine/projection.js";
import { SqliteWebhookStorage } from "../webhooks/sqlite-storage.js";
import type { WebhookStorage } from "../webhooks/storage.js";
import { assessInspectionLinkage } from "./linkage.js";
import { applyMigrations } from "./migrations.js";

/** Mirrors the contract cap; kept local so the ledger imports no HTTP module. */
export const MAX_GRANT_UPLOAD_SLOTS = 128;

/** Mirrors the catalog page cap (docs/analyzer-integration-design.md, "Dump
 * catalog search"); kept local so the ledger imports no HTTP module. */
export const MAX_CATALOG_PAGE = 200;

/** Mirrors the event-feed page cap (docs/analyzer-integration-design.md,
 * "Event feed"); kept local so the ledger imports no HTTP module. */
export const MAX_AUDIT_FEED_PAGE = 500;

/** Filters for a catalog search; every field is optional and absent fields
 * impose no constraint. */
export interface DumpCatalogFilter {
  readonly caseId?: CaseId;
  readonly customerId?: CustomerId;
  readonly phase?: DumpPhase;
  readonly validation?: ValidationState;
  /** Inclusive bounds on `received_at` (canonical UTC timestamps). */
  readonly receivedAfter?: string;
  readonly receivedBefore?: string;
  /** Exact inspector architecture; only a stored inspection that succeeded
   * can match. */
  readonly architecture?: string;
  /** Exact unsigned 32-bit exception code. */
  readonly exceptionCode?: number;
  readonly sha256?: string;
}

/** Keyset position: the `(receivedAt, dumpId)` pair of the last delivered row. */
export interface DumpCatalogAfter { readonly receivedAt: string; readonly dumpId: DumpId }

/** One dump row of a catalog page: dump and case identity, lifecycle state,
 * and the inspector facts carried by the stored inspection. */
export interface DumpCatalogRow {
  readonly dumpId: DumpId;
  readonly caseId: CaseId;
  readonly customerId: CustomerId;
  readonly phase: DumpPhase;
  readonly validation: ValidationState;
  readonly originalName: string;
  readonly byteSize: bigint | null;
  readonly sha256: string | null;
  readonly receivedAt: string;
  readonly availableAt: string | null;
  readonly purgeAt: string | null;
  /** Inspector fact, present only when the stored inspection succeeded and
   * carried it. */
  readonly architecture?: string;
  /** Inspector fact: unsigned 32-bit code. */
  readonly exceptionCode?: number;
  /** Inspector fact: unsigned 64-bit address. */
  readonly exceptionAddress?: bigint;
}

/** One keyset page: up to {@link MAX_CATALOG_PAGE} rows plus the cursor of the
 * following page, present exactly while another row exists. */
export interface DumpCatalogPage {
  readonly rows: readonly DumpCatalogRow[];
  readonly nextAfter?: DumpCatalogAfter;
}

/** One audit row of the event feed (docs/analyzer-integration-design.md,
 * "Event feed"): the append-only `audit_events` row addressed by its SQLite
 * `rowid`, plus the subject identifiers and the parsed `detail_json` payload. */
export interface AuditFeedEntry {
  readonly rowid: number;
  readonly eventId: AuditEventId;
  readonly occurredAt: string;
  readonly action: string;
  readonly customerId: CustomerId | null;
  readonly caseId: CaseId | null;
  readonly dumpId: DumpId | null;
  readonly detail: Record<string, unknown>;
}

export interface GrantRecord extends GrantProjection { readonly secretDigest: string }
export interface ImportCustomerInsert { readonly customerId: CustomerId; readonly displayName: string; readonly createdAt: string; readonly customerNo?: number }
export interface ImportCaseInsert { readonly caseId: CaseId; readonly customerId: CustomerId; readonly title: string; readonly status: CaseStatus; readonly createdAt: string }
export interface ImportGrantInsert { readonly grantId: GrantId; readonly caseId: CaseId; readonly secretDigest: string; readonly state: TokenState; readonly expiresAt: string; readonly maxBytes: bigint; readonly maxUploads: number; readonly uploadsUsed: number; readonly consumedByDumpId: DumpId | null; readonly createdAt: string }
export interface ImportDumpStagedInsert { readonly dumpId: DumpId; readonly caseId: CaseId; readonly originalName: string; readonly byteSize: bigint; readonly sha256: string; readonly receivedAt: string; readonly purgeAt: string | null }
export interface ImportDumpTombstoneInsert { readonly dumpId: DumpId; readonly caseId: CaseId; readonly phase: "rejected" | "deleted"; readonly originalName: string; readonly byteSize: bigint | null; readonly sha256: string | null; readonly validation: ValidationState; readonly coverage: CoverageKind | null; readonly inspectionError: string | null; readonly inspectionFacts: Readonly<Record<string, unknown>> | null; readonly receivedAt: string; readonly availableAt: string | null; readonly purgeAt: string | null; readonly purgedAt: string | null; readonly lastUsedAt?: string | null; readonly lastUsedReason?: string | null }
export interface ImportAuditEventInsert { readonly eventId: AuditEventId; readonly occurredAt: string; readonly action: string; readonly customerId: CustomerId | null; readonly caseId: CaseId | null; readonly dumpId: DumpId | null; readonly detail: Readonly<Record<string, unknown>> }
/** Insert shape of one immutable analysis report (docs/analyzer-integration-design.md,
 * "Analysis write-back"). The engine assigns `analysisId` and `createdAt`; the
 * identity tuple `(dump_id, analyzer_name, analyzer_version, kind, input_sha256)`
 * is unique, so a repeat insert is refused by the database as a backstop. */
export interface AnalysisInsert {
  readonly analysisId: AnalysisId;
  readonly dumpId: DumpId;
  readonly analyzerName: string;
  readonly analyzerVersion: string;
  readonly kind: string;
  readonly inputSha256: string;
  readonly outcome: AnalysisOutcome;
  readonly summary: string;
  readonly facts: Readonly<Record<string, unknown>> | null;
  readonly duplicateOf: DumpId | null;
  readonly createdAt: string;
}
interface EventIdentity { readonly eventId: AuditEventId; readonly occurredAt: string }
type Row = Record<string, unknown>;
function requiredString(row: Row, key: string): string { const value = row[key]; if (typeof value !== "string") throw new DumpLedgerError("integrity_failure", `invalid database ${key}`); return value; }
function nullableString(row: Row, key: string): string | null { const value = row[key]; if (value === null) return null; if (typeof value !== "string") throw new DumpLedgerError("integrity_failure", `invalid database ${key}`); return value; }
function nullableIsoTimestamp(row: Row, key: string): string | null { const value = nullableString(row, key); if (value !== null && (!Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value)) throw new DumpLedgerError("integrity_failure", `invalid database ${key}`); return value; }
function nullableMember<T>(row: Row, key: string, parse: (value: unknown) => T): T | null {
  const value = row[key];
  if (value === null || value === undefined) return null;
  try { return parse(value); } catch (error) { throw new DumpLedgerError("integrity_failure", `invalid database ${key}`, { cause: error }); }
}
function booleanInteger(row: Row, key: string): boolean { const value = row[key]; if (value === 0 || value === 0n) return false; if (value === 1 || value === 1n) return true; throw new DumpLedgerError("integrity_failure", `invalid database ${key}`); }
function boundedInteger(row: Row, key: string, min: number, max: number): number {
  const value = row[key];
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) throw new DumpLedgerError("integrity_failure", `invalid database ${key}`);
  return value;
}
function parseJsonObject(value: string): Readonly<Record<string, unknown>> { const parsed: unknown = JSON.parse(value); if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) throw new DumpLedgerError("integrity_failure", "invalid database detail_json"); return parsed as Readonly<Record<string, unknown>>; }
function stringifyJson(value: Readonly<Record<string, unknown>>): string { return JSON.stringify(value, (_key, item: unknown) => typeof item === "bigint" ? item.toString() : item); }
function databaseValue<T>(label: string, parse: (value: unknown) => T, value: unknown): T { try { return parse(value); } catch (error) { throw new DumpLedgerError("integrity_failure", `invalid database ${label}`, { cause: error }); } }

function dumpFromRow(row: Row): DumpProjection {
  const coverageValue = row.coverage;
  if (coverageValue !== null && !isCoverageKind(coverageValue)) throw new DumpLedgerError("integrity_failure", "invalid database coverage");
  const byteSize = nullableString(row, "byte_size");
  const inspectionFactsJson = row.inspection_facts_json;
  return {
    dumpId: databaseValue("dump_id", parseDumpId, row.dump_id), caseId: databaseValue("case_id", parseCaseId, row.case_id),
    phase: databaseValue("phase", parseDumpPhase, row.phase), blobState: databaseValue("blob_state", parseBlobState, row.blob_state),
    originalName: requiredString(row, "original_name"), byteSize: byteSize === null ? null : BigInt(byteSize), sha256: nullableString(row, "sha256"),
    validation: databaseValue("validation", parseValidationState, row.validation), coverage: coverageValue, downloadable: booleanInteger(row, "downloadable"),
    inspectionError: nullableString(row, "inspection_error"),
    inspectionFacts: inspectionFactsJson === null ? null : parseJsonObject(requiredString(row, "inspection_facts_json")),
    receivedAt: requiredString(row, "received_at"),
    availableAt: nullableIsoTimestamp(row, "available_at"), purgeAt: nullableIsoTimestamp(row, "purge_at"), purgedAt: nullableIsoTimestamp(row, "purged_at"),
    lastUsedAt: nullableIsoTimestamp(row, "last_used_at"),
    lastUsedReason: nullableMember(row, "last_used_reason", parseLastUsedReason),
    disposition: nullableMember(row, "disposition", parseDumpDisposition),
    archiveTrigger: nullableMember(row, "archive_trigger", parseArchiveTrigger),
    archivedAt: nullableIsoTimestamp(row, "archived_at"),
  };
}
function grantFromRow(row: Row): GrantRecord {
  const consumed = row.consumed_by_dump_id;
  return {
    grantId: databaseValue("grant_id", parseGrantId, row.grant_id), caseId: databaseValue("case_id", parseCaseId, row.case_id),
    secretDigest: requiredString(row, "secret_digest"), state: databaseValue("grant state", parseTokenState, row.state),
    expiresAt: requiredString(row, "expires_at"), maxBytes: BigInt(requiredString(row, "max_bytes")),
    maxUploads: boundedInteger(row, "max_uploads", 1, MAX_GRANT_UPLOAD_SLOTS), uploadsUsed: boundedInteger(row, "uploads_used", 0, MAX_GRANT_UPLOAD_SLOTS),
    consumedByDumpId: consumed === null ? null : databaseValue("consumed_by_dump_id", parseDumpId, consumed), createdAt: requiredString(row, "created_at"),
  };
}

/** Maps one `dump_analyses` row: the stored JSON `facts` parse like the stored
 * inspector facts, `duplicate_of` is a dump identifier when present, and the
 * closed outcome vocabulary is re-checked against the stored text. */
function analysisFromRow(row: Row): StoredAnalysisReport {
  const outcome = row.outcome;
  if (outcome !== "completed" && outcome !== "failed") throw new DumpLedgerError("integrity_failure", "invalid database outcome");
  const factsJson = nullableString(row, "facts_json");
  const duplicateOf = nullableString(row, "duplicate_of");
  return {
    analysisId: databaseValue("analysis_id", parseAnalysisId, row.analysis_id),
    dumpId: databaseValue("dump_id", parseDumpId, row.dump_id),
    analyzer: { name: requiredString(row, "analyzer_name"), version: requiredString(row, "analyzer_version") },
    kind: requiredString(row, "kind"), inputSha256: requiredString(row, "input_sha256"),
    outcome, summary: requiredString(row, "summary"),
    facts: factsJson === null ? null : parseJsonObject(factsJson),
    duplicateOf: duplicateOf === null ? null : databaseValue("duplicate_of", parseDumpId, duplicateOf),
    createdAt: requiredString(row, "created_at"),
  };
}

/** Catalog reads join the case row for `customer_id` and keep the inspector
 * facts in their stored JSON; the fact filters extract them in SQL. */
const CATALOG_COLUMNS = "d.dump_id, d.case_id, c.customer_id, d.phase, d.validation, d.original_name, d.byte_size, d.sha256, d.received_at, d.available_at, d.purge_at, d.inspection_error, d.inspection_facts_json";
const CATALOG_SELECT = `SELECT ${CATALOG_COLUMNS} FROM dumps d JOIN cases c ON c.case_id = d.case_id`;

/** Audit feed columns; `rowid` is selected explicitly because `SELECT *`
 * does not include it. */
const AUDIT_FEED_SELECT = "SELECT rowid, event_id, occurred_at, action, customer_id, case_id, dump_id, detail_json FROM audit_events";

/** Stored inspector facts stringify their 64-bit integers (`serializeFacts`
 * in src/inspection/vault-inspection-port.ts), so the catalog parses decimal
 * text rather than JSON numbers. */
const CANONICAL_UNSIGNED_TEXT = /^(0|[1-9][0-9]*)$/;
const MAX_UINT32 = 0xffff_ffffn;
const MAX_UINT64 = 0xffff_ffff_ffff_ffffn;
const MAX_CATALOG_ARCHITECTURE_LENGTH = 64;

function factUnsigned(value: unknown): bigint | null {
  return typeof value === "string" && CANONICAL_UNSIGNED_TEXT.test(value) ? BigInt(value) : null;
}
function factUint32(value: unknown): number | null {
  const parsed = factUnsigned(value);
  return parsed === null || parsed > MAX_UINT32 ? null : Number(parsed);
}
function factUint64(value: unknown): bigint | null {
  const parsed = factUnsigned(value);
  return parsed === null || parsed > MAX_UINT64 ? null : parsed;
}
/** Bounded, control-character-free fact text; anything else reads as absent,
 * mirroring the tolerant stored-fact readers in the HTTP layer. */
function factArchitecture(value: unknown): string | null {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_CATALOG_ARCHITECTURE_LENGTH) return null;
  return /[\u0000-\u001f\u007f]/.test(value) ? null : value;
}

/** Maps one `CATALOG_SELECT` row. Inspector facts are read only when the
 * stored inspection succeeded (`inspection_error IS NULL`); a flagged
 * inspection's stored facts stay out of the catalog. */
function catalogRowFromRow(row: Row): DumpCatalogRow {
  const facts = nullableString(row, "inspection_error") === null && row.inspection_facts_json !== null
    ? parseJsonObject(requiredString(row, "inspection_facts_json"))
    : null;
  const architecture = facts === null ? null : factArchitecture(facts.architecture);
  const exceptionCode = facts === null ? null : factUint32(facts.exceptionCode);
  const exceptionAddress = facts === null ? null : factUint64(facts.exceptionAddress);
  const byteSize = nullableString(row, "byte_size");
  return {
    dumpId: databaseValue("dump_id", parseDumpId, row.dump_id), caseId: databaseValue("case_id", parseCaseId, row.case_id),
    customerId: databaseValue("customer_id", parseCustomerId, row.customer_id),
    phase: databaseValue("phase", parseDumpPhase, row.phase), validation: databaseValue("validation", parseValidationState, row.validation),
    originalName: requiredString(row, "original_name"), byteSize: byteSize === null ? null : BigInt(byteSize), sha256: nullableString(row, "sha256"),
    receivedAt: requiredString(row, "received_at"),
    availableAt: nullableIsoTimestamp(row, "available_at"), purgeAt: nullableIsoTimestamp(row, "purge_at"),
    ...(architecture === null ? {} : { architecture }),
    ...(exceptionCode === null ? {} : { exceptionCode }),
    ...(exceptionAddress === null ? {} : { exceptionAddress }),
  };
}

/** Builds the optional AND clauses of a catalog read into `parameters`. The
 * fact filters extract the stored JSON in SQL (no per-row JavaScript scan)
 * and require a successful stored inspection; the keyset clause compares the
 * `(received_at, dump_id)` row value so equal timestamps cannot skip rows. */
function catalogWhere(filter: DumpCatalogFilter, after: DumpCatalogAfter | undefined, parameters: Record<string, unknown>): string {
  const clauses: string[] = [];
  if (filter.caseId !== undefined) { clauses.push("d.case_id = @caseId"); parameters.caseId = filter.caseId; }
  if (filter.customerId !== undefined) { clauses.push("c.customer_id = @customerId"); parameters.customerId = filter.customerId; }
  if (filter.phase !== undefined) { clauses.push("d.phase = @phase"); parameters.phase = filter.phase; }
  else { clauses.push("d.phase NOT IN ('archiving', 'archived')"); }
  if (filter.validation !== undefined) { clauses.push("d.validation = @validation"); parameters.validation = filter.validation; }
  if (filter.receivedAfter !== undefined) { clauses.push("d.received_at >= @receivedAfter"); parameters.receivedAfter = filter.receivedAfter; }
  if (filter.receivedBefore !== undefined) { clauses.push("d.received_at <= @receivedBefore"); parameters.receivedBefore = filter.receivedBefore; }
  if (filter.architecture !== undefined) { clauses.push("d.inspection_error IS NULL AND CAST(json_extract(d.inspection_facts_json, '$.architecture') AS TEXT) = @architecture"); parameters.architecture = filter.architecture; }
  if (filter.exceptionCode !== undefined) {
    const code = filter.exceptionCode;
    if (!Number.isSafeInteger(code) || code < 0 || code > 0xffff_ffff) throw new DumpLedgerError("invalid_input", "exceptionCode must be an unsigned 32-bit integer");
    /* The stored code is decimal text (serializeFacts); CAST keeps the compare
     * textual whichever storage class the JSON scalar has. */
    clauses.push("d.inspection_error IS NULL AND CAST(json_extract(d.inspection_facts_json, '$.exceptionCode') AS TEXT) = @exceptionCode");
    parameters.exceptionCode = String(code);
  }
  if (filter.sha256 !== undefined) { clauses.push("d.sha256 = @sha256"); parameters.sha256 = filter.sha256; }
  if (after !== undefined) {
    clauses.push("(d.received_at, d.dump_id) > (@afterReceivedAt, @afterDumpId)");
    parameters.afterReceivedAt = after.receivedAt;
    parameters.afterDumpId = after.dumpId;
  }
  return clauses.length === 0 ? "" : ` WHERE ${clauses.join(" AND ")}`;
}

/** Builds the optional AND clauses of an audit-feed read into `parameters`.
 * The action allowlist binds one parameter per action; an explicitly empty
 * allowlist matches no action (a filter over zero actions, not "all"). */
function auditFeedWhere(afterRowid: number | undefined, filter: { readonly actions?: readonly string[]; readonly caseId?: CaseId } | undefined, parameters: Record<string, unknown>): string {
  const clauses: string[] = [];
  if (afterRowid !== undefined) { clauses.push("rowid > @afterRowid"); parameters.afterRowid = afterRowid; }
  if (filter !== undefined && filter.actions !== undefined) {
    if (filter.actions.length === 0) clauses.push("1 = 0");
    else {
      clauses.push(`action IN (${filter.actions.map((_action, index) => `@action${index}`).join(", ")})`);
      filter.actions.forEach((action, index) => { parameters[`action${index}`] = action; });
    }
  }
  if (filter !== undefined && filter.caseId !== undefined) { clauses.push("case_id = @caseId"); parameters.caseId = filter.caseId; }
  return clauses.length === 0 ? "" : ` WHERE ${clauses.join(" AND ")}`;
}

/** Feed page sizes are clamped into `[1, MAX_AUDIT_FEED_PAGE]`; an absent or
 * non-finite size reads as the default, which is the cap. */
function auditFeedPageSize(limit: number | undefined): number {
  if (limit === undefined) return MAX_AUDIT_FEED_PAGE;
  const size = Math.floor(limit);
  if (!Number.isFinite(size)) return MAX_AUDIT_FEED_PAGE;
  return Math.min(Math.max(size, 1), MAX_AUDIT_FEED_PAGE);
}

/** Maps one audit row to the feed shape; `detail_json` parses to a plain
 * object exactly as `snapshot()` reads it. */
function auditFeedEntryFromRow(row: Row): AuditFeedEntry {
  return {
    rowid: boundedInteger(row, "rowid", 1, Number.MAX_SAFE_INTEGER),
    eventId: databaseValue("event_id", parseAuditEventId, row.event_id),
    occurredAt: requiredString(row, "occurred_at"),
    action: requiredString(row, "action"),
    customerId: row.customer_id === null ? null : databaseValue("customer_id", parseCustomerId, row.customer_id),
    caseId: row.case_id === null ? null : databaseValue("case_id", parseCaseId, row.case_id),
    dumpId: row.dump_id === null ? null : databaseValue("dump_id", parseDumpId, row.dump_id),
    detail: parseJsonObject(requiredString(row, "detail_json")),
  };
}

export interface SymbolArtifactInsert {
  readonly artifactId: SymbolArtifactId;
  readonly kind: SymbolArtifactKind;
  /** Debug identity (PDB); null exactly when the kind is `exe`. */
  readonly debugFile: string | null;
  readonly debugId: string | null;
  /** Code identity (EXE/DLL); null exactly when the kind is `pdb`. */
  readonly codeFile: string | null;
  readonly codeId: string | null;
  readonly byteSize: bigint;
  readonly sha256: string;
  readonly product: string | null;
  readonly version: string | null;
  readonly arch: string | null;
  /** Auth channel of the HTTP ingest that sealed this artifact; null for
   * non-HTTP paths (transfer import), which have no auth channel. */
  readonly ingestAuth: SymbolIngestAuthChannel | null;
}

/** module_id is deterministic: the same stored identity pair always maps to
 * the same module row, which makes ingest idempotent by construction. */
function moduleIdFor(file: string, id: string): string {
  const digest = createHash("sha256").update(`${file}\0${id}`, "utf8").digest("hex").toUpperCase();
  const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
  let value = BigInt(`0x${digest.slice(0, 32)}`);
  let body = "";
  for (let index = 0; index < 26; index += 1) {
    body = alphabet[Number(value % 32n)] + body;
    value /= 32n;
  }
  return `module_${body}`;
}

/** Every symbol read joins the module row; the four identity columns are
 * nullable and exactly one pair applies to a stored artifact. */
const SYMBOL_ARTIFACT_COLUMNS = "a.artifact_id, a.kind, a.byte_size, a.sha256, a.created_at, a.last_used_at, a.last_used_reason, a.serving_state, a.archive_trigger, a.archived_at, m.debug_file, m.debug_id, m.code_file, m.code_id, m.product, m.version, m.arch";
const SYMBOL_ARTIFACT_SELECT = `SELECT ${SYMBOL_ARTIFACT_COLUMNS} FROM symbol_artifacts a JOIN modules m ON m.module_id = a.module_id`;

function symbolArtifactFromRow(row: Row): StoredSymbolArtifact {
  return {
    artifactId: databaseValue("artifact_id", parseSymbolArtifactId, row.artifact_id),
    kind: databaseValue("symbol artifact kind", parseSymbolArtifactKind, row.kind),
    debugFile: nullableString(row, "debug_file"), debugId: nullableString(row, "debug_id"),
    codeFile: nullableString(row, "code_file"), codeId: nullableString(row, "code_id"),
    byteSize: BigInt(requiredString(row, "byte_size")), sha256: requiredString(row, "sha256"),
    product: nullableString(row, "product"), version: nullableString(row, "version"), arch: nullableString(row, "arch"),
    createdAt: requiredString(row, "created_at"),
    lastUsedAt: nullableIsoTimestamp(row, "last_used_at"),
    lastUsedReason: nullableMember(row, "last_used_reason", parseLastUsedReason),
    servingState: databaseValue("serving_state", parseSymbolServingState, row.serving_state ?? "live"),
    archiveTrigger: nullableMember(row, "archive_trigger", parseArchiveTrigger),
    archivedAt: nullableIsoTimestamp(row, "archived_at"),
  };
}

/** The identity pair an artifact resolves by, per kind; ingest and purge agree
 * on it, and a row that violates it is a database integrity failure. */
function artifactIdentityPair(artifact: {
  readonly kind: SymbolArtifactKind;
  readonly debugFile: string | null; readonly debugId: string | null;
  readonly codeFile: string | null; readonly codeId: string | null;
}): { readonly name: string; readonly id: string } {
  const name = artifact.kind === "pdb" ? artifact.debugFile : artifact.codeFile;
  const id = artifact.kind === "pdb" ? artifact.debugId : artifact.codeId;
  if (name === null || id === null) throw new DumpLedgerError("integrity_failure", `${artifact.kind} symbol artifact has no ${artifact.kind === "pdb" ? "debug" : "code"} identity`);
  return { name, id };
}

export class SqliteLedger {
  private readonly database: BetterSqlite3.Database;
  private readonly statements = new Map<string, BetterSqlite3.Statement<unknown[], unknown>>();
  private readonly webhookStore: WebhookStorage;
  constructor(path: string) { this.database = new BetterSqlite3(path); this.database.pragma("foreign_keys = ON"); if (path !== ":memory:") this.database.pragma("journal_mode = WAL"); applyMigrations(this.database); this.webhookStore = new SqliteWebhookStorage(this.database); }
  close(): void { this.database.close(); }
  webhookStorage(): WebhookStorage { return this.webhookStore; }
  integrityCheck(): readonly string[] { return (this.database.pragma("integrity_check") as Array<{integrity_check:string}>).map(row => row.integrity_check).filter(finding => finding !== "ok"); }
  async backup(destination: string): Promise<void> { await this.database.backup(destination); }

  createCustomer(customerId: CustomerId, displayName: string, event: EventIdentity): number {
    return this.database.transaction(() => {
      const no = (this.prepare("SELECT COALESCE(MAX(customer_no), 0) + 1 AS n FROM customers").get() as { n: number | bigint }).n;
      const customerNo = Number(no);
      this.prepare("INSERT INTO customers(customer_id, display_name, created_at, customer_no) VALUES (?, ?, ?, ?)").run(customerId, displayName, event.occurredAt, customerNo);
      this.insertAudit(event, "CreateCustomer", customerId, null, null, {});
      return customerNo;
    })();
  }
  createCase(caseId: CaseId, customerId: CustomerId, title: string, event: EventIdentity): void { this.database.transaction(() => { this.prepare("INSERT INTO cases(case_id, customer_id, title, status, created_at) VALUES (?, ?, ?, 'new', ?)").run(caseId, customerId, title, event.occurredAt); this.insertAudit(event, "CreateCase", customerId, caseId, null, {}); })(); }
  startInvestigation(caseId: CaseId, event: EventIdentity): void { this.transitionCase(caseId, ["new"], event, "StartInvestigation", "investigating"); }
  waitForCustomer(caseId: CaseId, event: EventIdentity): void { this.transitionCase(caseId, ["investigating"], event, "WaitForCustomer", "waiting-for-customer"); }
  resumeInvestigation(caseId: CaseId, event: EventIdentity): void { this.transitionCase(caseId, ["waiting-for-customer", "resolved", "closed"], event, "ResumeInvestigation", "investigating"); }
  resolveCase(caseId: CaseId, event: EventIdentity): void { this.transitionCase(caseId, ["investigating", "waiting-for-customer"], event, "ResolveCase", "resolved"); }
  closeCase(caseId: CaseId, event: EventIdentity): readonly GrantId[] {
    return this.database.transaction(() => {
      const status = this.caseStatusFor(caseId);
      if (this.prepare("UPDATE cases SET status = 'closed' WHERE case_id = ? AND status = 'resolved'").run(caseId).changes !== 1) throw new DumpLedgerError("invalid_transition", `cannot CloseCase from status ${status}`);
      const rows = this.prepare("SELECT grant_id FROM upload_grants WHERE case_id = ? AND state = 'issued' ORDER BY grant_id").all(caseId) as Row[];
      const revokedGrantIds = rows.map(row => databaseValue("grant_id", parseGrantId, row.grant_id));
      for (const grantId of revokedGrantIds) {
        if (this.prepare("UPDATE upload_grants SET state = 'revoked' WHERE grant_id = ? AND state = 'issued'").run(grantId).changes !== 1) throw new DumpLedgerError("integrity_failure", "issued grant could not be revoked during CloseCase");
      }
      this.insertAudit(event, "CloseCase", this.customerForCase(caseId), caseId, null, { revokedGrantIds });
      return revokedGrantIds;
    })();
  }
  issueGrant(grantId: GrantId, caseId: CaseId, secretDigest: string, expiresAt: string, maxBytes: bigint, maxUploads: number, event: EventIdentity): void {
    this.database.transaction(() => {
      if (this.caseStatusFor(caseId) === "closed") throw new DumpLedgerError("invalid_transition", "cannot IssueGrant on a closed case");
      const customerId = this.customerForCase(caseId);
      this.prepare("INSERT INTO upload_grants(grant_id, case_id, secret_digest, state, expires_at, max_bytes, max_uploads, uploads_used, consumed_by_dump_id, created_at) VALUES (?, ?, ?, 'issued', ?, ?, ?, 0, NULL, ?)").run(grantId, caseId, secretDigest, expiresAt, maxBytes.toString(), maxUploads, event.occurredAt);
      this.insertAudit(event, "IssueGrant", customerId, caseId, null, { grantId, maxUploads });
    })();
  }
  findGrantByDigest(secretDigest: string): GrantRecord | null { const row = this.prepare("SELECT * FROM upload_grants WHERE secret_digest = ?").get(secretDigest) as Row | undefined; return row === undefined ? null : grantFromRow(row); }
  transitionGrant(grantId: GrantId, next: "revoked" | "expired", event: EventIdentity): void {
    this.database.transaction(() => {
      const row = this.prepare("SELECT g.*, c.customer_id FROM upload_grants g JOIN cases c ON c.case_id = g.case_id WHERE g.grant_id = ?").get(grantId) as Row | undefined;
      if (row === undefined) throw new DumpLedgerError("not_found", "upload grant was not found");
      if (this.prepare("UPDATE upload_grants SET state = ? WHERE grant_id = ? AND state = 'issued'").run(next, grantId).changes !== 1) throw new DumpLedgerError("invalid_transition", "upload grant is not issued");
      this.insertAudit(event, next === "revoked" ? "RevokeGrant" : "ExpireGrant", parseCustomerId(row.customer_id), parseCaseId(row.case_id), null, { grantId });
    })();
  }
  beginUpload(grantId: GrantId, dumpId: DumpId, originalName: string, event: EventIdentity): void {
    this.database.transaction(() => {
      const row = this.prepare("SELECT g.case_id, c.customer_id, c.status AS case_status FROM upload_grants g JOIN cases c ON c.case_id = g.case_id WHERE g.grant_id = ?").get(grantId) as Row | undefined;
      if (row === undefined) throw new DumpLedgerError("grant_invalid", "upload grant is invalid");
      if (row.case_status === "closed") throw new DumpLedgerError("invalid_transition", "cannot BeginUpload on a closed case");
      const caseId = parseCaseId(row.case_id);
      /* One atomic statement enforces the slot bound: issued stays issued until
       * the last slot is taken, and two races for the final slot have exactly
       * one winner. consumed_by_dump_id keeps its audit meaning (first dump). */
      if (this.prepare(`UPDATE upload_grants
        SET uploads_used = uploads_used + 1,
            state = CASE WHEN uploads_used + 1 >= max_uploads THEN 'consumed' ELSE 'issued' END,
            consumed_by_dump_id = COALESCE(consumed_by_dump_id, ?)
        WHERE grant_id = ? AND state = 'issued' AND uploads_used < max_uploads`).run(dumpId, grantId).changes !== 1) throw new DumpLedgerError("grant_consumed", "upload grant has no remaining upload slots");
      this.prepare("INSERT INTO dumps(dump_id, case_id, phase, blob_state, original_name, byte_size, sha256, validation, coverage, downloadable, inspection_error, inspection_facts_json, received_at, available_at, purged_at) VALUES (?, ?, 'receiving', 'staging', ?, NULL, NULL, 'not-checked', NULL, 0, NULL, NULL, ?, NULL, NULL)").run(dumpId, caseId, originalName, event.occurredAt);
      this.insertAudit(event, "BeginUpload", parseCustomerId(row.customer_id), caseId, dumpId, { grantId });
    })();
  }
  getDump(dumpId: DumpId): DumpProjection | null { const row = this.prepare("SELECT * FROM dumps WHERE dump_id = ?").get(dumpId) as Row | undefined; return row === undefined ? null : dumpFromRow(row); }
  sealUpload(dumpId: DumpId, byteSize: bigint, sha256: string, event: EventIdentity): void { this.transitionDump(dumpId, ["receiving"], event, "SealUpload", "phase = 'sealed', byte_size = @byteSize, sha256 = @sha256", {byteSize: byteSize.toString(), sha256}); }
  failUpload(dumpId: DumpId, event: EventIdentity): void { this.transitionDump(dumpId, ["receiving"], event, "FailUpload", "phase = 'rejected', blob_state = 'none', validation = 'transfer-failed', downloadable = 0"); }
  recordPromoted(dumpId: DumpId, event: EventIdentity): void { this.transitionDump(dumpId, ["sealed"], event, "PromoteObject", "blob_state = 'vault'", {}, "blob_state = 'staging'"); }
  markQuarantined(dumpId: DumpId, event: EventIdentity): void { this.transitionDump(dumpId, ["sealed"], event, "MarkQuarantined", "phase = 'quarantined'", {}, "blob_state = 'vault' AND sha256 IS NOT NULL"); }
  acceptDump(dumpId: DumpId, coverage: CoverageKind, facts: Readonly<Record<string, unknown>>, event: EventIdentity): void {
    this.database.transaction(() => {
      this.transitionDump(dumpId, ["quarantined"], event, "AcceptDump", "phase = 'available', validation = 'valid', coverage = @coverage, downloadable = 1, inspection_error = NULL, inspection_facts_json = @facts, available_at = @availableAt, last_used_at = @availableAt, last_used_reason = 'seed', disposition = 'work_needed'", {coverage, facts: stringifyJson(facts), availableAt:event.occurredAt}, "blob_state = 'vault' AND sha256 IS NOT NULL");
      this.writeDumpLinkageFromFacts(dumpId, facts, event.occurredAt);
    })();
  }
  rejectDump(dumpId: DumpId, reason: string, event: EventIdentity): void {
    this.database.transaction(() => {
      this.transitionDump(dumpId, ["quarantined"], event, "RejectDump", "phase = 'rejected', validation = 'invalid', downloadable = 0, inspection_error = @reason, last_used_at = @rejectedAt, last_used_reason = 'seed'", {reason, rejectedAt:event.occurredAt}, "blob_state = 'vault'");
      this.upsertDumpLinkage(dumpId, "uncertain", "rejected dump inspection was unreadable or unverified", event.occurredAt);
    })();
  }
  beginPurge(dumpId: DumpId, event: EventIdentity): void { this.transitionDump(dumpId, ["available", "rejected"], event, "BeginPurge", "phase = 'deleting', downloadable = 0"); }
  finishPurge(dumpId: DumpId, event: EventIdentity): void {
    this.database.transaction(() => {
      this.transitionDump(dumpId, ["deleting"], event, "FinishPurge", "phase = 'deleted', blob_state = 'none', downloadable = 0, purged_at = @purgedAt", {purgedAt:event.occurredAt});
      /* Dump rows are tombstoned (phase = 'deleted'), never deleted, so the
       * FK's ON DELETE CASCADE never fires; the analysis cascade is this
       * explicit delete in the same transaction as the phase change. */
      this.prepare("DELETE FROM dump_analyses WHERE dump_id = ?").run(dumpId);
    })();
  }
  setRetention(dumpId: DumpId, purgeAt: string | null, event: EventIdentity): void {
    this.database.transaction(() => {
      const dump = this.getDump(dumpId); if (dump === null) throw new DumpLedgerError("not_found", "dump was not found");
      if (this.prepare("UPDATE dumps SET purge_at = ? WHERE dump_id = ? AND phase IN ('available', 'rejected')").run(purgeAt, dumpId).changes !== 1) throw new DumpLedgerError("invalid_transition", `cannot SetRetention from phase ${dump.phase}`);
      this.insertAudit(event, "SetRetention", this.customerForCase(dump.caseId), dump.caseId, dumpId, {purgeAt});
    })();
  }
  dueForPurge(at: string): readonly DumpId[] { return (this.prepare("SELECT dump_id FROM dumps WHERE phase IN ('available', 'rejected') AND purge_at IS NOT NULL AND purge_at <= ? ORDER BY dump_id").all(at) as Row[]).map(row => databaseValue("dump_id", parseDumpId, row.dump_id)); }
  authorizeDownload(dumpId: DumpId, event: EventIdentity): DumpProjection {
    return this.database.transaction(() => { const dump = this.getDump(dumpId); if (dump === null) throw new DumpLedgerError("not_found", "dump was not found"); if (dump.phase !== "available" || !dump.downloadable) throw new DumpLedgerError("invalid_transition", "dump is not available for download"); this.insertAudit(event, "AuthorizeDownload", this.customerForCase(dump.caseId), dump.caseId, dumpId, {}); return dump; })();
  }

  /**
   * Records one immutable analysis report and its `RecordAnalysis` audit event
   * in a single transaction (docs/analyzer-integration-design.md, "Analysis
   * write-back"). A repeat of the identity tuple is an idempotent replay: the
   * stored report is returned and nothing is written, so the audit trail gains
   * no second event. The audit detail carries identifiers and outcome only —
   * never the summary or the analyzer's facts.
   */
  recordAnalysis(insert: AnalysisInsert, event: EventIdentity, detail?: RichAnalysisDetail): { readonly report: StoredAnalysisReport; readonly deduplicated: boolean } {
    return this.database.transaction(() => {
      const dump = this.getDump(insert.dumpId);
      if (dump === null) throw new DumpLedgerError("not_found", "dump was not found");
      const existing = this.findAnalysisByIdentity(insert.dumpId, insert.analyzerName, insert.analyzerVersion, insert.kind, insert.inputSha256);
      if (existing !== null) {
        if (detail === undefined) return { report: existing, deduplicated: true };
        // V1 summary fallback may be promoted only with its original immutable
        // metadata and explicit v2 digest/report-ID binding. Never bless legacy facts.
        const equalJson = (a: unknown, b: unknown): boolean => {
          const stable = (v: unknown): unknown => Array.isArray(v) ? v.map(stable) : v !== null && typeof v === "object" ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)).map(([k, value]) => [k, stable(value)])) : v;
          return JSON.stringify(stable(a)) === JSON.stringify(stable(b));
        };
        if (existing.outcome !== insert.outcome || existing.summary !== insert.summary || existing.duplicateOf !== insert.duplicateOf || !equalJson(existing.facts, insert.facts) || existing.facts?.schemaVersion !== 2 || existing.facts?.reportDigest !== detail.reportDigest || typeof existing.facts?.reportId !== "string") throw new DumpLedgerError("invalid_transition", "analysis identity has conflicting compact metadata");
        const stored = this.analysisDetail(existing.analysisId);
        if (stored !== null) {
          if (stored.reportDigest !== detail.reportDigest || stored.reportJson !== detail.reportJson) throw new DumpLedgerError("invalid_transition", "analysis identity has conflicting canonical content");
          return { report: existing, deduplicated: true };
        }
        this.prepare("INSERT INTO analysis_details(analysis_id, report_digest, report_json) VALUES (?, ?, ?)").run(existing.analysisId, detail.reportDigest, detail.reportJson);
        this.insertAudit(event, "AttachAnalysisDetail", this.customerForCase(dump.caseId), dump.caseId, insert.dumpId, { analysisId: existing.analysisId, reportDigest: detail.reportDigest });
        this.touchDumpUse(insert.dumpId, event.occurredAt, "analysis");
        this.forceDumpDisposition(insert.dumpId, "work_needed", event);
        return { report: existing, deduplicated: false };
      }
      this.prepare("INSERT INTO dump_analyses(analysis_id, dump_id, analyzer_name, analyzer_version, kind, input_sha256, outcome, summary, facts_json, duplicate_of, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(insert.analysisId, insert.dumpId, insert.analyzerName, insert.analyzerVersion, insert.kind, insert.inputSha256, insert.outcome, insert.summary, insert.facts === null ? null : stringifyJson(insert.facts), insert.duplicateOf, insert.createdAt);
      if (detail !== undefined) this.prepare("INSERT INTO analysis_details(analysis_id, report_digest, report_json) VALUES (?, ?, ?)").run(insert.analysisId, detail.reportDigest, detail.reportJson);
      this.insertAudit(event, "RecordAnalysis", this.customerForCase(dump.caseId), dump.caseId, insert.dumpId, {
        analysisId: insert.analysisId, dumpId: insert.dumpId, caseId: dump.caseId,
        analyzerName: insert.analyzerName, analyzerVersion: insert.analyzerVersion, kind: insert.kind, outcome: insert.outcome,
      });
      const report = this.findAnalysisByIdentity(insert.dumpId, insert.analyzerName, insert.analyzerVersion, insert.kind, insert.inputSha256);
      if (report === null || report.analysisId !== insert.analysisId) throw new DumpLedgerError("integrity_failure", "recorded analysis report was not found after insert");
      this.touchDumpUse(insert.dumpId, event.occurredAt, "analysis");
      this.forceDumpDisposition(insert.dumpId, "work_needed", event);
      return { report, deduplicated: false };
    })();
  }

  /** Read only the selected canonical report, never part of list queries. */
  analysisDetail(analysisId: string): RichAnalysisDetail | null {
    const row = this.prepare("SELECT report_digest, report_json FROM analysis_details WHERE analysis_id = ?").get(analysisId) as Row | undefined;
    return row === undefined ? null : { reportDigest: requiredString(row, "report_digest"), reportJson: requiredString(row, "report_json") };
  }

  /** Identity-tuple lookup, served by the UNIQUE `(dump_id, analyzer_name, analyzer_version, kind, input_sha256)`. */
  findAnalysisByIdentity(dumpId: DumpId, analyzerName: string, analyzerVersion: string, kind: string, inputSha256: string): StoredAnalysisReport | null {
    const row = this.prepare("SELECT * FROM dump_analyses WHERE dump_id = ? AND analyzer_name = ? AND analyzer_version = ? AND kind = ? AND input_sha256 = ?").get(dumpId, analyzerName, analyzerVersion, kind, inputSha256) as Row | undefined;
    return row === undefined ? null : analysisFromRow(row);
  }

  /** Every stored report of one dump, ordered by `(created_at, analysis_id)`. */
  listAnalyses(dumpId: DumpId): readonly StoredAnalysisReport[] {
    return (this.prepare("SELECT * FROM dump_analyses WHERE dump_id = ? ORDER BY created_at, analysis_id").all(dumpId) as Row[]).map(analysisFromRow);
  }
  /**
   * One keyset page of the dump catalog (docs/analyzer-integration-design.md,
   * "Dump catalog search"), ordered by `(received_at, dump_id)` ascending.
   * The scan reads {@link MAX_CATALOG_PAGE} + 1 rows so `nextAfter` is present
   * exactly while another page exists; pagination does not pin a snapshot, so
   * intake that lands after the cursor surfaces on a later page.
   */
  searchDumps(filter: DumpCatalogFilter, after?: DumpCatalogAfter): DumpCatalogPage {
    const parameters: Record<string, unknown> = {};
    const rows = this.prepare(`${CATALOG_SELECT}${catalogWhere(filter, after, parameters)} ORDER BY d.received_at, d.dump_id LIMIT ${MAX_CATALOG_PAGE + 1}`).all(parameters) as Row[];
    const page = rows.slice(0, MAX_CATALOG_PAGE).map(catalogRowFromRow);
    const last = page[MAX_CATALOG_PAGE - 1];
    return rows.length > MAX_CATALOG_PAGE && last !== undefined
      ? { rows: page, nextAfter: { receivedAt: last.receivedAt, dumpId: last.dumpId } }
      : { rows: page };
  }
  /** Every dump carrying exactly these bytes, in catalog order (answered by
   * `dumps_sha256_idx`). */
  findDumpsBySha256(sha256: string): readonly DumpCatalogRow[] {
    return (this.prepare(`${CATALOG_SELECT} WHERE d.sha256 = ? ORDER BY d.received_at, d.dump_id`).all(sha256) as Row[]).map(catalogRowFromRow);
  }

  /**
   * One `rowid` page of the audit event feed (docs/analyzer-integration-design.md,
   * "Event feed"), ordered by `rowid` ascending. The trail is append-only, so a
   * poller passing `lastRowid` back as `afterRowid` never sees a row twice and
   * never misses one; an empty page echoes the request cursor (0 without one),
   * which is how a caught-up poller sleeps.
   */
  readAuditEvents(afterRowid?: number, filter?: { readonly actions?: readonly string[]; readonly caseId?: CaseId }, limit?: number): { readonly events: readonly AuditFeedEntry[]; readonly lastRowid: number } {
    const parameters: Record<string, unknown> = {};
    const events = (this.prepare(`${AUDIT_FEED_SELECT}${auditFeedWhere(afterRowid, filter, parameters)} ORDER BY rowid LIMIT ${auditFeedPageSize(limit)}`).all(parameters) as Row[]).map(auditFeedEntryFromRow);
    const last = events[events.length - 1];
    return { events, lastRowid: last !== undefined ? last.rowid : (afterRowid ?? 0) };
  }

  beginImport(event: EventIdentity, detail: Readonly<Record<string, unknown>>): void {
    this.database.transaction(() => {
      if (!this.isEmpty()) throw new DumpLedgerError("invalid_transition", "import requires an empty ledger");
      if (this.unfinishedImportId() !== null) throw new DumpLedgerError("invalid_transition", "an import is already in progress");
      this.insertAudit(event, "BeginImport", null, null, null, detail);
    })();
  }
  finishImport(event: EventIdentity, importId: AuditEventId, detail: Readonly<Record<string, unknown>>): void {
    this.database.transaction(() => {
      const marker = this.prepare("SELECT detail_json FROM audit_events WHERE event_id = ? AND action = 'BeginImport'").get(importId) as Row | undefined;
      if (marker === undefined) throw new DumpLedgerError("not_found", "import was not found");
      if (this.importIsFinished(importId)) throw new DumpLedgerError("invalid_transition", "import has already been finished");
      const manifestDigest = parseJsonObject(requiredString(marker, "detail_json")).manifestDigest;
      this.insertAudit(event, "FinishImport", null, null, null, { manifestDigest: typeof manifestDigest === "string" ? manifestDigest : null, ...detail });
    })();
  }
  importCustomer(record: ImportCustomerInsert, event: EventIdentity): void {
    this.database.transaction(() => {
      this.requireImportInProgress();
      if (this.customerExists(record.customerId)) throw new DumpLedgerError("invalid_input", "import customer already exists");
      const assigned = record.customerNo ?? Number((this.prepare("SELECT COALESCE(MAX(customer_no), 0) + 1 AS n FROM customers").get() as { n: number | bigint }).n);
      this.prepare("INSERT INTO customers(customer_id, display_name, created_at, customer_no) VALUES (?, ?, ?, ?)").run(record.customerId, record.displayName, record.createdAt, assigned);
      this.insertAudit(event, "ImportCustomer", record.customerId, null, null, {});
    })();
  }
  importCase(record: ImportCaseInsert, event: EventIdentity): void {
    this.database.transaction(() => {
      this.requireImportInProgress();
      if (!this.customerExists(record.customerId)) throw new DumpLedgerError("not_found", "import customer was not found");
      if (this.caseExists(record.caseId)) throw new DumpLedgerError("invalid_input", "import case already exists");
      this.prepare("INSERT INTO cases(case_id, customer_id, title, status, created_at) VALUES (?, ?, ?, ?, ?)").run(record.caseId, record.customerId, record.title, record.status, record.createdAt);
      this.insertAudit(event, "ImportCase", record.customerId, record.caseId, null, { status: record.status });
    })();
  }
  importGrant(record: ImportGrantInsert, forcedState: "revoked" | undefined, event: EventIdentity): void {
    this.database.transaction(() => {
      this.requireImportInProgress();
      if (!this.caseExists(record.caseId)) throw new DumpLedgerError("not_found", "import case was not found");
      if (this.grantExists(record.grantId)) throw new DumpLedgerError("invalid_input", "import grant already exists");
      if (this.findGrantByDigest(record.secretDigest) !== null) throw new DumpLedgerError("invalid_input", "import grant secret digest already exists");
      const state = record.state === "issued" && forcedState === "revoked" ? "revoked" : record.state;
      this.prepare("INSERT INTO upload_grants(grant_id, case_id, secret_digest, state, expires_at, max_bytes, max_uploads, uploads_used, consumed_by_dump_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(record.grantId, record.caseId, record.secretDigest, state, record.expiresAt, record.maxBytes.toString(), record.maxUploads, record.uploadsUsed, record.consumedByDumpId, record.createdAt);
      this.insertAudit(event, "ImportGrant", this.customerForCase(record.caseId), record.caseId, null, { grantId: record.grantId, state, forced: state !== record.state });
    })();
  }
  importDumpStaged(record: ImportDumpStagedInsert, event: EventIdentity): void {
    this.database.transaction(() => {
      this.requireImportInProgress();
      if (!this.caseExists(record.caseId)) throw new DumpLedgerError("not_found", "import case was not found");
      if (this.dumpExists(record.dumpId)) throw new DumpLedgerError("invalid_input", "import dump already exists");
      this.prepare("INSERT INTO dumps(dump_id, case_id, phase, blob_state, original_name, byte_size, sha256, validation, coverage, downloadable, inspection_error, inspection_facts_json, received_at, available_at, purge_at, purged_at) VALUES (?, ?, 'sealed', 'staging', ?, ?, ?, 'not-checked', NULL, 0, NULL, NULL, ?, NULL, ?, NULL)").run(record.dumpId, record.caseId, record.originalName, record.byteSize.toString(), record.sha256, record.receivedAt, record.purgeAt);
      this.insertAudit(event, "ImportDumpStaged", this.customerForCase(record.caseId), record.caseId, record.dumpId, { exportedPhase: "available", disposition: "staged" });
    })();
  }
  importDumpTombstone(record: ImportDumpTombstoneInsert, event: EventIdentity): void {
    this.database.transaction(() => {
      this.requireImportInProgress();
      if (!this.caseExists(record.caseId)) throw new DumpLedgerError("not_found", "import case was not found");
      if (this.dumpExists(record.dumpId)) throw new DumpLedgerError("invalid_input", "import dump already exists");
      this.prepare("INSERT INTO dumps(dump_id, case_id, phase, blob_state, original_name, byte_size, sha256, validation, coverage, downloadable, inspection_error, inspection_facts_json, received_at, available_at, purge_at, purged_at, last_used_at, last_used_reason) VALUES (?, ?, ?, 'none', ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?)").run(record.dumpId, record.caseId, record.phase, record.originalName, record.byteSize === null ? null : record.byteSize.toString(), record.sha256, record.validation, record.coverage, record.inspectionError, record.inspectionFacts === null ? null : stringifyJson(record.inspectionFacts), record.receivedAt, record.availableAt, record.purgeAt, record.purgedAt, record.lastUsedAt ?? null, record.lastUsedReason ?? null);
      this.insertAudit(event, "ImportDumpStaged", this.customerForCase(record.caseId), record.caseId, record.dumpId, { exportedPhase: record.phase, disposition: "tombstone" });
    })();
  }
  importAuditEvent(record: ImportAuditEventInsert): void {
    this.database.transaction(() => {
      this.requireImportInProgress();
      if (this.prepare("SELECT 1 AS present FROM audit_events WHERE event_id = ?").get(record.eventId) !== undefined) throw new DumpLedgerError("invalid_input", "import audit event already exists");
      this.prepare("INSERT INTO audit_events(event_id, occurred_at, action, customer_id, case_id, dump_id, detail_json) VALUES (?, ?, ?, ?, ?, ?, ?)").run(record.eventId, record.occurredAt, record.action, record.customerId, record.caseId, record.dumpId, stringifyJson(record.detail));
    })();
  }
  /** Idempotent symbol ingest: returns the stored artifact and whether the
   * identity was already registered (docs/symbols-design.md). */
  sealSymbolArtifact(insert: SymbolArtifactInsert, event: EventIdentity): { readonly artifact: StoredSymbolArtifact; readonly deduplicated: boolean } {
    return this.database.transaction(() => {
      const identity = artifactIdentityPair(insert);
      const existing = this.findSymbolArtifact(identity.name, identity.id, insert.kind);
      if (existing !== undefined) return { artifact: existing, deduplicated: true };
      const moduleId = moduleIdFor(identity.name, identity.id);
      if (insert.kind === "pdb") {
        this.prepare("INSERT INTO modules(module_id, debug_file, debug_id, product, version, arch, created_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (debug_file, debug_id) DO NOTHING")
          .run(moduleId, insert.debugFile, insert.debugId, insert.product, insert.version, insert.arch, event.occurredAt);
      } else {
        this.prepare("INSERT INTO modules(module_id, code_file, code_id, product, version, arch, created_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (code_file, code_id) DO NOTHING")
          .run(moduleId, insert.codeFile, insert.codeId, insert.product, insert.version, insert.arch, event.occurredAt);
      }
      this.prepare("INSERT INTO symbol_artifacts(artifact_id, module_id, kind, byte_size, sha256, created_at, last_used_at, last_used_reason, serving_state) VALUES (?, ?, ?, ?, ?, ?, ?, 'seed', 'live')")
        .run(insert.artifactId, moduleId, insert.kind, insert.byteSize.toString(), insert.sha256, event.occurredAt, event.occurredAt);
      this.insertAudit(event, "IngestSymbol", null, null, null, insert.kind === "pdb"
        ? { artifactId: insert.artifactId, kind: insert.kind, debugFile: insert.debugFile, debugId: insert.debugId, deduplicated: false, ingestAuth: insert.ingestAuth }
        : { artifactId: insert.artifactId, kind: insert.kind, codeFile: insert.codeFile, codeId: insert.codeId, deduplicated: false, ingestAuth: insert.ingestAuth });
      const artifact = this.findSymbolArtifact(identity.name, identity.id, insert.kind);
      if (artifact === undefined || artifact.artifactId !== insert.artifactId) throw new DumpLedgerError("integrity_failure", "sealed symbol artifact was not found after insert");
      return { artifact, deduplicated: false };
    })();
  }

  /** Identity lookup by the pair `kind` resolves by (debug identity for `pdb`,
   * code identity for `exe`); served by that pair's unique index. */
  findSymbolArtifact(name: string, id: string, kind: SymbolArtifactKind): StoredSymbolArtifact | undefined {
    const row = (kind === "pdb"
      ? this.prepare(`${SYMBOL_ARTIFACT_SELECT} WHERE a.kind = 'pdb' AND m.debug_file = ? AND m.debug_id = ?`)
      : this.prepare(`${SYMBOL_ARTIFACT_SELECT} WHERE a.kind = 'exe' AND m.code_file = ? AND m.code_id = ?`)
    ).get(name, id) as Row | undefined;
    return row === undefined ? undefined : symbolArtifactFromRow(row);
  }

  /** Store-path lookup for the symsrv read route: matches either identity pair
   * in one query, both identity indexes eligible. When both pairs match (a
   * pathological name collision), the lowest artifact id wins deterministically. */
  findSymbolArtifactByStorePath(name: string, id: string): StoredSymbolArtifact | undefined {
    const row = this.prepare(`${SYMBOL_ARTIFACT_SELECT} WHERE (a.kind = 'pdb' AND m.debug_file = ? AND m.debug_id = ?) OR (a.kind = 'exe' AND m.code_file = ? AND m.code_id = ?) ORDER BY a.artifact_id LIMIT 1`).get(name, id, name, id) as Row | undefined;
    return row === undefined ? undefined : symbolArtifactFromRow(row);
  }

  findSymbolArtifactById(artifactId: SymbolArtifactId): StoredSymbolArtifact | undefined {
    const row = this.prepare(`${SYMBOL_ARTIFACT_SELECT} WHERE a.artifact_id = ?`).get(artifactId) as Row | undefined;
    return row === undefined ? undefined : symbolArtifactFromRow(row);
  }

  listSymbolArtifacts(): readonly StoredSymbolArtifact[] {
    return (this.prepare(`${SYMBOL_ARTIFACT_SELECT} ORDER BY COALESCE(m.debug_file, m.code_file), COALESCE(m.debug_id, m.code_id)`).all() as Row[]).map(symbolArtifactFromRow);
  }

  purgeSymbolArtifact(artifactId: SymbolArtifactId, event: EventIdentity): void {
    this.database.transaction(() => {
      const artifact = this.findSymbolArtifactById(artifactId);
      if (artifact === undefined) throw new DumpLedgerError("not_found", "symbol artifact was not found");
      const identity = artifactIdentityPair(artifact);
      if (this.prepare("DELETE FROM symbol_artifacts WHERE artifact_id = ?").run(artifactId).changes !== 1) throw new DumpLedgerError("integrity_failure", "symbol artifact could not be purged");
      const moduleId = moduleIdFor(identity.name, identity.id);
      if ((this.prepare("SELECT COUNT(*) AS remaining FROM symbol_artifacts WHERE module_id = ?").get(moduleId) as { remaining: number }).remaining === 0) {
        this.prepare("DELETE FROM modules WHERE module_id = ?").run(moduleId);
      }
      this.insertAudit(event, "PurgeSymbol", null, null, null, artifact.kind === "pdb"
        ? { artifactId, kind: artifact.kind, debugFile: artifact.debugFile, debugId: artifact.debugId }
        : { artifactId, kind: artifact.kind, codeFile: artifact.codeFile, codeId: artifact.codeId });
    })();
  }


  touchDumpUse(dumpId: DumpId, eventTime: string, reason: LastUsedReason): void {
    const dump = this.getDump(dumpId);
    if (dump === null) throw new DumpLedgerError("not_found", "dump was not found");
    if (dump.lastUsedAt !== null && eventTime < dump.lastUsedAt) return;
    const next = maxTimestamp(dump.lastUsedAt, eventTime);
    if (this.prepare("UPDATE dumps SET last_used_at = ?, last_used_reason = ? WHERE dump_id = ?").run(next, reason, dumpId).changes !== 1) {
      throw new DumpLedgerError("integrity_failure", "dump recency could not be updated");
    }
  }

  touchSymbolUse(artifactId: SymbolArtifactId, eventTime: string, reason: LastUsedReason): void {
    const artifact = this.findSymbolArtifactById(artifactId);
    if (artifact === undefined) throw new DumpLedgerError("not_found", "symbol artifact was not found");
    if (artifact.lastUsedAt !== null && eventTime < artifact.lastUsedAt) return;
    const next = maxTimestamp(artifact.lastUsedAt, eventTime);
    if (this.prepare("UPDATE symbol_artifacts SET last_used_at = ?, last_used_reason = ? WHERE artifact_id = ?").run(next, reason, artifactId).changes !== 1) {
      throw new DumpLedgerError("integrity_failure", "symbol recency could not be updated");
    }
  }

  /** Returns true when the disposition actually changed. */
  forceDumpDisposition(dumpId: DumpId, disposition: DumpDisposition, event: EventIdentity, audit = false): boolean {
    const dump = this.getDump(dumpId);
    if (dump === null) throw new DumpLedgerError("not_found", "dump was not found");
    if (dump.phase !== "available") throw new DumpLedgerError("invalid_transition", `cannot set disposition from phase ${dump.phase}`);
    if (dump.disposition === disposition) return false;
    if (this.prepare("UPDATE dumps SET disposition = ? WHERE dump_id = ? AND phase = 'available'").run(disposition, dumpId).changes !== 1) {
      throw new DumpLedgerError("invalid_transition", `cannot set disposition from phase ${dump.phase}`);
    }
    if (audit) this.insertAudit(event, "SetDumpDisposition", this.customerForCase(dump.caseId), dump.caseId, dumpId, { disposition, previous: dump.disposition });
    return true;
  }

  setDumpDisposition(dumpId: DumpId, disposition: DumpDisposition, event: EventIdentity): DumpProjection {
    return this.database.transaction(() => {
      const changed = this.forceDumpDisposition(dumpId, disposition, event, true);
      if (changed && disposition === "released") this.touchDumpUse(dumpId, event.occurredAt, "release");
      const dump = this.getDump(dumpId);
      if (dump === null) throw new DumpLedgerError("integrity_failure", "dump was not found after disposition change");
      return dump;
    })();
  }

  writeDumpLinkageFromFacts(dumpId: DumpId, facts: Readonly<Record<string, unknown>> | null, occurredAt: string): readonly { debugFile: string; debugId: string; created: boolean }[] {
    const assessment = assessInspectionLinkage(facts);
    this.upsertDumpLinkage(dumpId, assessment.status, assessment.detail, occurredAt);
    const created: { debugFile: string; debugId: string; created: boolean }[] = [];
    for (const ref of assessment.refs) {
      const result = this.prepare("INSERT INTO dump_pdb_refs(dump_id, debug_file, debug_id, created_at) VALUES (?, ?, ?, ?) ON CONFLICT (debug_file, debug_id, dump_id) DO NOTHING").run(dumpId, ref.debugFile, ref.debugId, occurredAt);
      created.push({ debugFile: ref.debugFile, debugId: ref.debugId, created: result.changes === 1 });
    }
    return created;
  }

  upsertDumpLinkage(dumpId: DumpId, status: DumpLinkageStatus, detail: string | null, occurredAt: string): void {
    this.prepare("INSERT INTO dump_linkage(dump_id, status, detail, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (dump_id) DO UPDATE SET status = excluded.status, detail = excluded.detail, updated_at = excluded.updated_at").run(dumpId, status, detail, occurredAt);
  }

  dumpLinkageStatus(dumpId: DumpId): DumpLinkageStatus | null {
    const row = this.prepare("SELECT status FROM dump_linkage WHERE dump_id = ?").get(dumpId) as Row | undefined;
    return row === undefined ? null : databaseValue("linkage status", parseDumpLinkageStatus, row.status);
  }

  backfillUnsetLinkage(occurredAt: string): void {
    const dumps = (this.prepare("SELECT dump_id, phase, blob_state, inspection_facts_json, inspection_error FROM dumps WHERE phase IN ('available','rejected','archiving','archived')").all() as Row[]);
    for (const row of dumps) {
      const dumpId = databaseValue("dump_id", parseDumpId, row.dump_id);
      if (this.dumpLinkageStatus(dumpId) !== null) continue;
      if (row.phase === "rejected" || nullableString(row, "inspection_error") !== null) {
        this.upsertDumpLinkage(dumpId, "uncertain", "legacy or unreadable inspection", occurredAt);
        continue;
      }
      const facts = row.inspection_facts_json === null ? null : parseJsonObject(requiredString(row, "inspection_facts_json"));
      this.writeDumpLinkageFromFacts(dumpId, facts, occurredAt);
    }
  }

  beginArchive(dumpId: DumpId, trigger: ArchiveTrigger, event: EventIdentity): DumpProjection {
    return this.database.transaction(() => {
      const dump = this.getDump(dumpId);
      if (dump === null) throw new DumpLedgerError("not_found", "dump was not found");
      if (dump.phase !== "available" && dump.phase !== "rejected") throw new DumpLedgerError("invalid_transition", `cannot BeginArchive from phase ${dump.phase}`);
      if (this.prepare("UPDATE dumps SET phase = 'archiving', downloadable = 0, archive_trigger = ?, archive_retry_at = NULL WHERE dump_id = ? AND phase IN ('available','rejected')").run(trigger, dumpId).changes !== 1) {
        throw new DumpLedgerError("invalid_transition", `cannot BeginArchive from phase ${dump.phase}`);
      }
      const reportCount = this.countAnalyses(dumpId);
      this.insertAudit(event, "BeginArchive", this.customerForCase(dump.caseId), dump.caseId, dumpId, { trigger, reportCount, lastUsedAt: dump.lastUsedAt, lastUsedReason: dump.lastUsedReason });
      const next = this.getDump(dumpId);
      if (next === null) throw new DumpLedgerError("integrity_failure", "dump was not found after BeginArchive");
      return next;
    })();
  }

  finishArchive(dumpId: DumpId, event: EventIdentity, receiptId: string): DumpProjection {
    return this.database.transaction(() => {
      const dump = this.getDump(dumpId);
      if (dump === null) throw new DumpLedgerError("not_found", "dump was not found");
      if (dump.phase !== "archiving") throw new DumpLedgerError("invalid_transition", `cannot FinishArchive from phase ${dump.phase}`);
      const reportCount = this.countAnalyses(dumpId);
      if (this.prepare("UPDATE dumps SET phase = 'archived', downloadable = 0, archived_at = ?, archive_retry_at = NULL WHERE dump_id = ? AND phase = 'archiving'").run(event.occurredAt, dumpId).changes !== 1) {
        throw new DumpLedgerError("invalid_transition", "cannot FinishArchive from the current phase");
      }
      this.prepare("INSERT INTO archive_receipts(receipt_id, object_kind, object_id, completed_at, trigger, report_count, reference_count) VALUES (?, 'dump', ?, ?, ?, ?, NULL)").run(receiptId, dumpId, event.occurredAt, dump.archiveTrigger ?? "lru", reportCount);
      this.insertAudit(event, "FinishArchive", this.customerForCase(dump.caseId), dump.caseId, dumpId, { trigger: dump.archiveTrigger, reportCount });
      const next = this.getDump(dumpId);
      if (next === null) throw new DumpLedgerError("integrity_failure", "dump was not found after FinishArchive");
      return next;
    })();
  }

  markArchiveRetry(dumpId: DumpId, now: string): void {
    const row = this.prepare("SELECT archive_attempts FROM dumps WHERE dump_id = ?").get(dumpId) as Row | undefined;
    if (row === undefined) throw new DumpLedgerError("not_found", "dump was not found");
    const attempts = Number(row.archive_attempts ?? 0) + 1;
    this.prepare("UPDATE dumps SET archive_attempts = ?, archive_retry_at = ? WHERE dump_id = ?").run(attempts, archiveRetryAt(now, attempts - 1), dumpId);
  }

  restoreDump(dumpId: DumpId, event: EventIdentity): DumpProjection {
    return this.database.transaction(() => {
      const dump = this.getDump(dumpId);
      if (dump === null) throw new DumpLedgerError("not_found", "dump was not found");
      if (dump.phase !== "archived") throw new DumpLedgerError("invalid_transition", `cannot RestoreDump from phase ${dump.phase}`);
      if (dump.blobState !== "vault") throw new DumpLedgerError("invalid_transition", "archived dump bytes are not present");
      const reportCount = this.countAnalyses(dumpId);
      if (this.prepare("UPDATE dumps SET phase = 'available', downloadable = 1, disposition = 'work_needed', archive_trigger = NULL, archive_retry_at = NULL, archive_attempts = 0, archived_at = NULL WHERE dump_id = ? AND phase = 'archived'").run(dumpId).changes !== 1) {
        throw new DumpLedgerError("invalid_transition", "cannot RestoreDump from the current phase");
      }
      this.touchDumpUse(dumpId, event.occurredAt, "restore");
      this.insertAudit(event, "RestoreDump", this.customerForCase(dump.caseId), dump.caseId, dumpId, { reportCount, purgeAt: dump.purgeAt });
      const next = this.getDump(dumpId);
      if (next === null) throw new DumpLedgerError("integrity_failure", "dump was not found after RestoreDump");
      return next;
    })();
  }

  beginSymbolArchive(artifactId: SymbolArtifactId, trigger: ArchiveTrigger, event: EventIdentity, referenceCount: number): StoredSymbolArtifact {
    return this.database.transaction(() => {
      const artifact = this.findSymbolArtifactById(artifactId);
      if (artifact === undefined) throw new DumpLedgerError("not_found", "symbol artifact was not found");
      if (artifact.servingState === "archived") return artifact;
      if (artifact.servingState !== "live") throw new DumpLedgerError("invalid_transition", `cannot BeginSymbolArchive from state ${artifact.servingState}`);
      if (this.prepare("UPDATE symbol_artifacts SET serving_state = 'archiving', archive_trigger = ?, archive_retry_at = NULL WHERE artifact_id = ? AND serving_state = 'live'").run(trigger, artifactId).changes !== 1) {
        throw new DumpLedgerError("invalid_transition", "cannot BeginSymbolArchive from the current state");
      }
      this.insertAudit(event, "BeginSymbolArchive", null, null, null, { artifactId, kind: artifact.kind, trigger, referenceCount, lastUsedAt: artifact.lastUsedAt, lastUsedReason: artifact.lastUsedReason });
      const next = this.findSymbolArtifactById(artifactId);
      if (next === undefined) throw new DumpLedgerError("integrity_failure", "symbol artifact was not found after BeginSymbolArchive");
      return next;
    })();
  }

  finishSymbolArchive(artifactId: SymbolArtifactId, event: EventIdentity, receiptId: string, referenceCount: number): StoredSymbolArtifact {
    return this.database.transaction(() => {
      const artifact = this.findSymbolArtifactById(artifactId);
      if (artifact === undefined) throw new DumpLedgerError("not_found", "symbol artifact was not found");
      if (artifact.servingState === "archived") return artifact;
      if (artifact.servingState !== "archiving") throw new DumpLedgerError("invalid_transition", `cannot FinishSymbolArchive from state ${artifact.servingState}`);
      if (this.prepare("UPDATE symbol_artifacts SET serving_state = 'archived', archived_at = ?, archive_retry_at = NULL WHERE artifact_id = ? AND serving_state = 'archiving'").run(event.occurredAt, artifactId).changes !== 1) {
        throw new DumpLedgerError("invalid_transition", "cannot FinishSymbolArchive from the current state");
      }
      this.prepare("INSERT INTO archive_receipts(receipt_id, object_kind, object_id, completed_at, trigger, report_count, reference_count) VALUES (?, 'pdb', ?, ?, ?, NULL, ?)").run(receiptId, artifactId, event.occurredAt, artifact.archiveTrigger ?? "lru", referenceCount);
      this.insertAudit(event, "FinishSymbolArchive", null, null, null, { artifactId, kind: artifact.kind, trigger: artifact.archiveTrigger, referenceCount });
      const next = this.findSymbolArtifactById(artifactId);
      if (next === undefined) throw new DumpLedgerError("integrity_failure", "symbol artifact was not found after FinishSymbolArchive");
      return next;
    })();
  }

  cancelSymbolArchive(artifactId: SymbolArtifactId, event: EventIdentity, reason: string): StoredSymbolArtifact {
    return this.database.transaction(() => {
      const artifact = this.findSymbolArtifactById(artifactId);
      if (artifact === undefined) throw new DumpLedgerError("not_found", "symbol artifact was not found");
      if (artifact.servingState !== "archiving") throw new DumpLedgerError("invalid_transition", `cannot CancelSymbolArchive from state ${artifact.servingState}`);
      if (this.prepare("UPDATE symbol_artifacts SET serving_state = 'live', archive_trigger = NULL, archive_retry_at = NULL, archive_attempts = 0, archived_at = NULL WHERE artifact_id = ? AND serving_state = 'archiving'").run(artifactId).changes !== 1) {
        throw new DumpLedgerError("invalid_transition", "cannot CancelSymbolArchive from the current state");
      }
      this.insertAudit(event, "CancelSymbolArchive", null, null, null, { artifactId, kind: artifact.kind, reason });
      const next = this.findSymbolArtifactById(artifactId);
      if (next === undefined) throw new DumpLedgerError("integrity_failure", "symbol artifact was not found after CancelSymbolArchive");
      return next;
    })();
  }

  markSymbolArchiveRetry(artifactId: SymbolArtifactId, now: string): void {
    const row = this.prepare("SELECT archive_attempts FROM symbol_artifacts WHERE artifact_id = ?").get(artifactId) as Row | undefined;
    if (row === undefined) throw new DumpLedgerError("not_found", "symbol artifact was not found");
    const attempts = Number(row.archive_attempts ?? 0) + 1;
    this.prepare("UPDATE symbol_artifacts SET archive_attempts = ?, archive_retry_at = ? WHERE artifact_id = ?").run(attempts, archiveRetryAt(now, attempts - 1), artifactId);
  }

  /**
   * Restores an archived PDB in place. A live or archiving occupant of the same
   * identity (a different artifact id) blocks the call.
   */
  restoreSymbol(artifactId: SymbolArtifactId, trigger: RestoreTrigger, event: EventIdentity): StoredSymbolArtifact {
    return this.database.transaction(() => {
      const artifact = this.findSymbolArtifactById(artifactId);
      if (artifact === undefined) throw new DumpLedgerError("not_found", "symbol artifact was not found");
      if (artifact.servingState !== "archived") throw new DumpLedgerError("invalid_transition", `cannot RestoreSymbol from state ${artifact.servingState}`);
      if (artifact.kind === "pdb" && artifact.debugFile !== null && artifact.debugId !== null) {
        const occupant = this.liveIdentityOccupant(artifact.debugFile, artifact.debugId, artifactId);
        if (occupant !== undefined) throw new DumpLedgerError("invalid_transition", `identity is occupied by ${occupant.artifactId}`);
      }
      if (this.prepare("UPDATE symbol_artifacts SET serving_state = 'live', archive_trigger = NULL, archive_retry_at = NULL, archive_attempts = 0, archived_at = NULL WHERE artifact_id = ? AND serving_state = 'archived'").run(artifactId).changes !== 1) {
        throw new DumpLedgerError("invalid_transition", "cannot RestoreSymbol from the current state");
      }
      this.touchSymbolUse(artifactId, event.occurredAt, trigger === "reuse" ? "reuse" : "restore");
      const refs = artifact.kind === "pdb" && artifact.debugFile !== null && artifact.debugId !== null ? this.knownReferenceCount(artifact.debugFile, artifact.debugId) : 0;
      this.insertAudit(event, trigger === "reuse" ? "ReusePdb" : "RestoreSymbol", null, null, null, { artifactId, kind: artifact.kind, trigger, referenceCount: refs });
      const next = this.findSymbolArtifactById(artifactId);
      if (next === undefined) throw new DumpLedgerError("integrity_failure", "symbol artifact was not found after RestoreSymbol");
      return next;
    })();
  }

  liveIdentityOccupant(debugFile: string, debugId: string, except?: SymbolArtifactId): StoredSymbolArtifact | undefined {
    const artifact = this.findSymbolArtifact(debugFile, debugId, "pdb");
    if (artifact === undefined) return undefined;
    if (except !== undefined && artifact.artifactId === except) return undefined;
    if (artifact.servingState === "archived") return undefined;
    return artifact;
  }

  pendingDumpArchives(now: string): readonly DumpId[] {
    return (this.prepare("SELECT dump_id FROM dumps WHERE phase = 'archiving' ORDER BY dump_id").all() as Row[]).map(row => databaseValue("dump_id", parseDumpId, row.dump_id));
  }

  pendingSymbolArchives(now: string): readonly SymbolArtifactId[] {
    return (this.prepare("SELECT artifact_id FROM symbol_artifacts WHERE serving_state = 'archiving' AND kind = 'pdb' ORDER BY artifact_id").all() as Row[]).map(row => databaseValue("artifact_id", parseSymbolArtifactId, row.artifact_id));
  }

  dueForDeadlineArchive(at: string): readonly DumpId[] {
    return (this.prepare("SELECT dump_id FROM dumps WHERE phase IN ('available', 'rejected') AND purge_at IS NOT NULL AND purge_at <= ? ORDER BY dump_id").all(at) as Row[]).map(row => databaseValue("dump_id", parseDumpId, row.dump_id));
  }

  coldDumpCandidates(at: string, windowDays: number, limit: number): readonly DumpId[] {
    const cutoff = new Date(Date.parse(at) - windowDays * 86_400 * 1_000).toISOString();
    return (this.prepare(`SELECT dump_id FROM dumps
      WHERE phase IN ('available', 'rejected') AND purge_at IS NULL AND last_used_at IS NOT NULL AND last_used_at <= ?
        AND blob_state = 'vault'
        AND (phase = 'rejected' OR disposition = 'released')
      ORDER BY last_used_at ASC, dump_id ASC LIMIT ?`).all(cutoff, limit) as Row[]).map(row => databaseValue("dump_id", parseDumpId, row.dump_id));
  }

  coldPdbCandidates(at: string, windowDays: number, limit: number): readonly SymbolArtifactId[] {
    const cutoff = new Date(Date.parse(at) - windowDays * 86_400 * 1_000).toISOString();
    return (this.prepare(`SELECT artifact_id FROM symbol_artifacts
      WHERE kind = 'pdb' AND serving_state = 'live' AND last_used_at IS NOT NULL AND last_used_at <= ?
      ORDER BY last_used_at ASC, artifact_id ASC LIMIT ?`).all(cutoff, limit) as Row[]).map(row => databaseValue("artifact_id", parseSymbolArtifactId, row.artifact_id));
  }

  /**
   * A warm reference is a retained live dump (available, rejected, or still-
   * warm mid-archiving) that is inside its own dump window and holds an edge
   * to this identity. Archived dumps and tombstones do not pin.
   */
  warmReferenceCount(debugFile: string, debugId: string, at: string, dumpWindowDays: number): number {
    const cutoff = new Date(Date.parse(at) - dumpWindowDays * 86_400 * 1_000).toISOString();
    const row = this.prepare(`SELECT COUNT(*) AS n FROM dump_pdb_refs r
      JOIN dumps d ON d.dump_id = r.dump_id
      WHERE r.debug_file = ? AND r.debug_id = ?
        AND d.last_used_at IS NOT NULL AND d.last_used_at > ?
        AND (d.phase IN ('available','rejected') OR d.phase = 'archiving')`).get(debugFile, debugId, cutoff) as { n: number };
    return Number(row.n);
  }

  knownReferenceCount(debugFile: string, debugId: string): number {
    const row = this.prepare("SELECT COUNT(*) AS n FROM dump_pdb_refs WHERE debug_file = ? AND debug_id = ?").get(debugFile, debugId) as { n: number };
    return Number(row.n);
  }

  /** Automatic PDB claims are suppressed while any retained analyzable dump has unverified linkage, or intake is still waiting. */
  linkageBlocksAutomaticPdbArchive(): boolean {
    const row = this.prepare(`SELECT COUNT(*) AS n FROM dumps d
      LEFT JOIN dump_linkage l ON l.dump_id = d.dump_id
      WHERE d.phase IN ('receiving','sealed','quarantined')
         OR (d.phase IN ('available','rejected','archiving') AND d.blob_state = 'vault'
             AND (l.status IS NULL OR l.status IN ('pending','uncertain','unindexed')))`).get() as { n: number };
    return Number(row.n) > 0;
  }

  dumpPdbRefs(dumpId: DumpId): readonly { readonly debugFile: string; readonly debugId: string }[] {
    return (this.prepare("SELECT debug_file, debug_id FROM dump_pdb_refs WHERE dump_id = ? ORDER BY debug_file, debug_id").all(dumpId) as Row[]).map(row => ({
      debugFile: requiredString(row, "debug_file"),
      debugId: requiredString(row, "debug_id"),
    }));
  }

  countAnalyses(dumpId: DumpId): number {
    const row = this.prepare("SELECT COUNT(*) AS n FROM dump_analyses WHERE dump_id = ?").get(dumpId) as { n: number };
    return Number(row.n);
  }

  listArchivedDumps(): readonly DumpProjection[] {
    return (this.prepare("SELECT * FROM dumps WHERE phase IN ('archiving','archived') ORDER BY last_used_at, dump_id").all() as Row[]).map(dumpFromRow);
  }

  listArchivedSymbols(): readonly StoredSymbolArtifact[] {
    return (this.prepare(`${SYMBOL_ARTIFACT_SELECT} WHERE a.serving_state IN ('archiving','archived') ORDER BY COALESCE(m.debug_file, m.code_file), COALESCE(m.debug_id, m.code_id)`).all() as Row[]).map(symbolArtifactFromRow);
  }

  previewDumpBlockers(at: string, windowDays: number): { readonly workNeeded: number; readonly deadline: number; readonly intake: number } {
    const cutoff = new Date(Date.parse(at) - windowDays * 86_400 * 1_000).toISOString();
    const workNeeded = Number((this.prepare("SELECT COUNT(*) AS n FROM dumps WHERE phase = 'available' AND disposition = 'work_needed' AND purge_at IS NULL AND last_used_at IS NOT NULL AND last_used_at <= ? AND blob_state = 'vault'").get(cutoff) as { n: number }).n);
    const deadline = Number((this.prepare("SELECT COUNT(*) AS n FROM dumps WHERE phase IN ('available','rejected') AND purge_at IS NOT NULL AND purge_at > ?").get(at) as { n: number }).n);
    const intake = Number((this.prepare("SELECT COUNT(*) AS n FROM dumps WHERE phase IN ('receiving','sealed','quarantined')").get() as { n: number }).n);
    return { workNeeded, deadline, intake };
  }

  previewPdbBlockers(at: string, pdbWindowDays: number, dumpWindowDays: number): { readonly warmRefs: number; readonly coldRefsOnly: number; readonly incompleteLinkage: boolean } {
    const pdbCutoff = new Date(Date.parse(at) - pdbWindowDays * 86_400 * 1_000).toISOString();
    const dumpCutoff = new Date(Date.parse(at) - dumpWindowDays * 86_400 * 1_000).toISOString();
    const cold = this.prepare(`SELECT a.artifact_id, m.debug_file, m.debug_id FROM symbol_artifacts a JOIN modules m ON m.module_id = a.module_id
      WHERE a.kind = 'pdb' AND a.serving_state = 'live' AND a.last_used_at IS NOT NULL AND a.last_used_at <= ?`).all(pdbCutoff) as Row[];
    let warmRefs = 0;
    let coldRefsOnly = 0;
    for (const row of cold) {
      const file = requiredString(row, "debug_file");
      const id = requiredString(row, "debug_id");
      const warm = this.warmReferenceCount(file, id, at, dumpWindowDays);
      if (warm > 0) { warmRefs += 1; continue; }
      const known = this.knownReferenceCount(file, id);
      const coldRetained = Number((this.prepare(`SELECT COUNT(*) AS n FROM dump_pdb_refs r JOIN dumps d ON d.dump_id = r.dump_id
        WHERE r.debug_file = ? AND r.debug_id = ? AND d.phase IN ('available','rejected','archiving') AND (d.last_used_at IS NULL OR d.last_used_at <= ?)`).get(file, id, dumpCutoff) as { n: number }).n);
      if (known > 0 && warm === 0 && coldRetained > 0) coldRefsOnly += 1;
    }
    return { warmRefs, coldRefsOnly, incompleteLinkage: this.linkageBlocksAutomaticPdbArchive() };
  }

  recordRetentionPass(occurredAt: string, report: Readonly<Record<string, unknown>>): void {
    this.prepare("INSERT INTO retention_pass(id, occurred_at, report_json) VALUES (1, ?, ?) ON CONFLICT (id) DO UPDATE SET occurred_at = excluded.occurred_at, report_json = excluded.report_json").run(occurredAt, stringifyJson(report));
  }

  loadRetentionPass(): { readonly occurredAt: string; readonly report: Readonly<Record<string, unknown>> } | null {
    const row = this.prepare("SELECT occurred_at, report_json FROM retention_pass WHERE id = 1").get() as Row | undefined;
    return row === undefined ? null : { occurredAt: requiredString(row, "occurred_at"), report: parseJsonObject(requiredString(row, "report_json")) };
  }

  raiseRetentionAlarm(alarmId: string, occurredAt: string, kind: string, objectId: string, detail: string): void {
    this.prepare("INSERT INTO retention_alarms(alarm_id, occurred_at, kind, object_id, detail, resolved_at) VALUES (?, ?, ?, ?, ?, NULL) ON CONFLICT (alarm_id) DO NOTHING").run(alarmId, occurredAt, kind, objectId, detail);
  }

  listOpenRetentionAlarms(): readonly { readonly alarmId: string; readonly occurredAt: string; readonly kind: string; readonly objectId: string; readonly detail: string }[] {
    return (this.prepare("SELECT alarm_id, occurred_at, kind, object_id, detail FROM retention_alarms WHERE resolved_at IS NULL ORDER BY occurred_at, alarm_id").all() as Row[]).map(row => ({
      alarmId: requiredString(row, "alarm_id"),
      occurredAt: requiredString(row, "occurred_at"),
      kind: requiredString(row, "kind"),
      objectId: requiredString(row, "object_id"),
      detail: requiredString(row, "detail"),
    }));
  }

  snapshot(): DumpLedgerProjection {
    const customers = (this.prepare("SELECT * FROM customers ORDER BY customer_id").all() as Row[]).map(row => ({ customerId: databaseValue("customer_id", parseCustomerId, row.customer_id), displayName: requiredString(row, "display_name"), createdAt: requiredString(row, "created_at"), customerNo: Number(row.customer_no) }));
    const cases = (this.prepare("SELECT * FROM cases ORDER BY case_id").all() as Row[]).map(row => ({ caseId: databaseValue("case_id", parseCaseId, row.case_id), customerId: databaseValue("customer_id", parseCustomerId, row.customer_id), title: requiredString(row, "title"), status: databaseValue("case status", parseCaseStatus, row.status), createdAt: requiredString(row, "created_at") }));
    const grants = (this.prepare("SELECT * FROM upload_grants ORDER BY grant_id").all() as Row[]).map(grantFromRow).map(({secretDigest: _secretDigest, ...grant}) => grant);
    const dumps = (this.prepare("SELECT * FROM dumps ORDER BY dump_id").all() as Row[]).map(dumpFromRow);
    const symbols = this.listSymbolArtifacts().filter(isDebugSymbolArtifact);
    const auditEvents: AuditEventProjection[] = (this.prepare("SELECT * FROM audit_events ORDER BY rowid").all() as Row[]).map(row => ({
      eventId: databaseValue("event_id", parseAuditEventId, row.event_id), occurredAt: requiredString(row, "occurred_at"), action: requiredString(row, "action"),
      customerId: row.customer_id === null ? null : databaseValue("customer_id", parseCustomerId, row.customer_id),
      caseId: row.case_id === null ? null : databaseValue("case_id", parseCaseId, row.case_id),
      dumpId: row.dump_id === null ? null : databaseValue("dump_id", parseDumpId, row.dump_id), detail: parseJsonObject(requiredString(row, "detail_json")),
    }));
    return { customers, cases, grants, dumps, downloadable: dumps.filter(dump => dump.downloadable).map(dump => dump.dumpId), symbols, auditEvents };
  }
  private transitionDump(dumpId: DumpId, expected: readonly DumpPhase[], event: EventIdentity, action: string, assignments: string, values: Readonly<Record<string,string>> = {}, extraPredicate = "1 = 1"): void {
    this.database.transaction(() => {
      const dump = this.getDump(dumpId); if (dump === null) throw new DumpLedgerError("not_found", "dump was not found");
      const placeholders = expected.map(() => "?").join(", ");
      const result = this.prepare(`UPDATE dumps SET ${assignments} WHERE dump_id = @dumpId AND phase IN (${placeholders}) AND ${extraPredicate}`).run({dumpId, ...values}, ...expected);
      if (result.changes !== 1) throw new DumpLedgerError("invalid_transition", `cannot ${action} from phase ${dump.phase}`);
      this.insertAudit(event, action, this.customerForCase(dump.caseId), dump.caseId, dumpId, {});
    })();
  }
  private caseStatusFor(caseId: CaseId): CaseStatus {
    const row = this.prepare("SELECT status FROM cases WHERE case_id = ?").get(caseId) as Row | undefined;
    if (row === undefined) throw new DumpLedgerError("not_found", "case was not found");
    return databaseValue("case status", parseCaseStatus, row.status);
  }
  private transitionCase(caseId: CaseId, expected: readonly CaseStatus[], event: EventIdentity, action: string, next: CaseStatus): void {
    this.database.transaction(() => {
      const status = this.caseStatusFor(caseId);
      const placeholders = expected.map(() => "?").join(", ");
      if (this.prepare(`UPDATE cases SET status = ? WHERE case_id = ? AND status IN (${placeholders})`).run(next, caseId, ...expected).changes !== 1) throw new DumpLedgerError("invalid_transition", `cannot ${action} from status ${status}`);
      this.insertAudit(event, action, this.customerForCase(caseId), caseId, null, {});
    })();
  }
  private customerForCase(caseId: CaseId): CustomerId {
    const row = this.prepare("SELECT customer_id FROM cases WHERE case_id = ?").get(caseId) as Row | undefined;
    if (row === undefined) throw new DumpLedgerError("not_found", "case was not found");
    return databaseValue("customer_id", parseCustomerId, row.customer_id);
  }
  private isEmpty(): boolean {
    const row = this.prepare("SELECT (SELECT COUNT(*) FROM customers) AS customers, (SELECT COUNT(*) FROM cases) AS cases, (SELECT COUNT(*) FROM upload_grants) AS grants, (SELECT COUNT(*) FROM dumps) AS dumps").get() as Row;
    return Number(row.customers) === 0 && Number(row.cases) === 0 && Number(row.grants) === 0 && Number(row.dumps) === 0;
  }
  private unfinishedImportId(): AuditEventId | null {
    const rows = this.prepare("SELECT event_id, action, detail_json FROM audit_events WHERE action IN ('BeginImport', 'FinishImport') ORDER BY rowid").all() as Row[];
    const finished = new Set<string>();
    const begun: AuditEventId[] = [];
    for (const row of rows) {
      if (requiredString(row, "action") === "BeginImport") begun.push(databaseValue("event_id", parseAuditEventId, row.event_id));
      else { const importId = parseJsonObject(requiredString(row, "detail_json")).importId; if (typeof importId === "string") finished.add(importId); }
    }
    return begun.find(candidate => !finished.has(candidate)) ?? null;
  }
  private importIsFinished(importId: AuditEventId): boolean {
    const rows = this.prepare("SELECT detail_json FROM audit_events WHERE action = 'FinishImport'").all() as Row[];
    return rows.some(row => parseJsonObject(requiredString(row, "detail_json")).importId === importId);
  }
  private requireImportInProgress(): void {
    if (this.unfinishedImportId() === null) throw new DumpLedgerError("invalid_transition", "no import is in progress");
  }
  private customerExists(customerId: CustomerId): boolean { return this.prepare("SELECT 1 AS present FROM customers WHERE customer_id = ?").get(customerId) !== undefined; }
  private caseExists(caseId: CaseId): boolean { return this.prepare("SELECT 1 AS present FROM cases WHERE case_id = ?").get(caseId) !== undefined; }
  private grantExists(grantId: GrantId): boolean { return this.prepare("SELECT 1 AS present FROM upload_grants WHERE grant_id = ?").get(grantId) !== undefined; }
  private dumpExists(dumpId: DumpId): boolean { return this.prepare("SELECT 1 AS present FROM dumps WHERE dump_id = ?").get(dumpId) !== undefined; }
  /** Reserved actor snapshot merged after command detail. Import copies do not use this path. */
  setAuditActor(actor: Readonly<Record<string, unknown>> | undefined): void {
    this.auditActor = actor;
  }
  hasDomainHistory(): boolean {
    const tables = ["customers", "cases", "upload_grants", "dumps", "audit_events", "modules", "symbol_artifacts", "dump_analyses", "analysis_details", "webhook_subscriptions", "webhook_deliveries"];
    for (const table of tables) {
      const row = this.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as Row;
      if (Number(row.n) > 0) return true;
    }
    return false;
  }
  private auditActor: Readonly<Record<string, unknown>> | undefined;
  private insertAudit(event: EventIdentity, action: string, customerId: CustomerId | null, caseId: CaseId | null, dumpId: DumpId | null, detail: Readonly<Record<string,unknown>>): void {
    const stored = this.auditActor === undefined ? detail : { ...detail, actor: this.auditActor };
    this.prepare("INSERT INTO audit_events(event_id, occurred_at, action, customer_id, case_id, dump_id, detail_json) VALUES (?, ?, ?, ?, ?, ?, ?)").run(event.eventId, event.occurredAt, action, customerId, caseId, dumpId, stringifyJson(stored));
  }
  private prepare(sql: string): BetterSqlite3.Statement<unknown[],unknown> {
    const cached = this.statements.get(sql); if (cached !== undefined) return cached;
    const statement = this.database.prepare(sql); this.statements.set(sql, statement); return statement;
  }
}
