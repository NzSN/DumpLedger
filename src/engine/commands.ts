import type { RichAnalysisDetail } from "../domain/rich-report.js";
import type { AuditEventId, CaseId, CustomerId, DumpId, GrantId, SymbolArtifactId } from "../domain/ids.js";
import type { CaseStatus, CoverageKind, SymbolArtifactKind, SymbolIngestAuthChannel, TokenState, ValidationState } from "../domain/lifecycle.js";
import type { ArchiveTrigger, DumpDisposition, RestoreTrigger } from "../domain/retention.js";

/** Entity counts advertised by an export manifest and reported back at import completion. */
export interface ImportCounts {
  readonly customers: number;
  readonly cases: number;
  readonly grants: number;
  readonly dumps: number;
  readonly auditEvents?: number;
}
/** Completion summary recorded by FinishImport; the manifest digest is echoed from the BeginImport marker. */
export interface ImportSummary {
  readonly imported: ImportCounts;
  readonly skipped: number;
}
/** A customer row as exported: original branded ID and original creation timestamp. */
export interface ImportCustomerRecord {
  readonly customerId: CustomerId;
  readonly displayName: string;
  readonly createdAt: string;
  /** Display number carried by the bundle; absent from pre-v10 bundles. */
  readonly customerNo?: number;
}
/** A case row as exported: case workflow status is preserved as recorded. */
export interface ImportCaseRecord {
  readonly caseId: CaseId;
  readonly customerId: CustomerId;
  readonly title: string;
  readonly status: CaseStatus;
  readonly createdAt: string;
}
/** A grant row as exported, including the secret digest so grants stay verifiable under the same key. */
export interface ImportGrantRecord {
  readonly grantId: GrantId;
  readonly caseId: CaseId;
  readonly secretDigest: string;
  readonly state: TokenState;
  readonly expiresAt: string;
  readonly maxBytes: bigint;
  /** Batch slots (docs/batch-upload-design.md); absent in pre-batch bundles, defaults to 1. */
  readonly maxUploads?: number;
  /** Slots already consumed; absent in pre-batch bundles, defaults to 0. */
  readonly uploadsUsed?: number;
  readonly consumedByDumpId: DumpId | null;
  readonly createdAt: string;
}
/**
 * A dump row as exported. Phase "available" records are re-entered at sealed/staging and must pass
 * quarantine and inspection again; "rejected"/"deleted" records import as metadata-only tombstones.
 */
export interface ImportDumpRecord {
  readonly dumpId: DumpId;
  readonly caseId: CaseId;
  readonly phase: "available" | "rejected" | "deleted";
  readonly originalName: string;
  readonly byteSize: bigint | null;
  readonly sha256: string | null;
  readonly validation: ValidationState;
  readonly coverage: CoverageKind | null;
  readonly inspectionError: string | null;
  readonly inspectionFacts?: Readonly<Record<string, unknown>>;
  readonly receivedAt: string;
  readonly availableAt: string | null;
  readonly purgeAt: string | null;
  readonly purgedAt: string | null;
  readonly lastUsedAt?: string | null;
  readonly lastUsedReason?: string | null;
}

/**
 * An audit event row as exported. Imported verbatim (original event ID and
 * timestamp) so the historical audit trail survives instance migration; the
 * command writes no additional audit event of its own.
 */
export interface ImportAuditEventRecord {
  readonly eventId: AuditEventId;
  readonly occurredAt: string;
  readonly action: string;
  readonly customerId: CustomerId | null;
  readonly caseId: CaseId | null;
  readonly dumpId: DumpId | null;
  readonly detail: Readonly<Record<string, unknown>>;
}

/** Verdict vocabulary of one analysis report (docs/analyzer-integration-design.md,
 * "Analysis write-back"): a closed set, unlike `kind`. */
export type AnalysisOutcome = "completed" | "failed";

export type LifecycleCommand =
  | { readonly type: "CreateCustomer"; readonly displayName: string }
  | { readonly type: "CreateCase"; readonly customerId: CustomerId; readonly title: string }
  | { readonly type: "StartInvestigation"; readonly caseId: CaseId }
  | { readonly type: "WaitForCustomer"; readonly caseId: CaseId }
  | { readonly type: "ResumeInvestigation"; readonly caseId: CaseId }
  | { readonly type: "ResolveCase"; readonly caseId: CaseId }
  | { readonly type: "CloseCase"; readonly caseId: CaseId }
  | { readonly type: "IssueGrant"; readonly caseId: CaseId; readonly expiresAt: string; readonly maxBytes: bigint; readonly maxUploads?: number }
  | { readonly type: "RevokeGrant"; readonly grantId: GrantId }
  | { readonly type: "ExpireGrant"; readonly grantId: GrantId }
  | { readonly type: "BeginUpload"; readonly grantSecret: string; readonly originalName: string }
  | { readonly type: "SealUpload"; readonly dumpId: DumpId; readonly byteSize: bigint; readonly sha256: string }
  | { readonly type: "FailUpload"; readonly dumpId: DumpId }
  | { readonly type: "PromoteObject"; readonly dumpId: DumpId }
  | { readonly type: "MarkQuarantined"; readonly dumpId: DumpId }
  | { readonly type: "AcceptDump"; readonly dumpId: DumpId }
  | { readonly type: "RejectDump"; readonly dumpId: DumpId }
  | { readonly type: "AuthorizeDownload"; readonly dumpId: DumpId }
  | { readonly type: "SetRetention"; readonly dumpId: DumpId; readonly purgeAt: string | null }
  | { readonly type: "SetDumpDisposition"; readonly dumpId: DumpId; readonly disposition: DumpDisposition }
  | { readonly type: "BeginArchive"; readonly dumpId: DumpId; readonly trigger: ArchiveTrigger }
  | { readonly type: "FinishArchive"; readonly dumpId: DumpId }
  | { readonly type: "RestoreDump"; readonly dumpId: DumpId }
  | { readonly type: "BeginPurge"; readonly dumpId: DumpId }
  | { readonly type: "FinishPurge"; readonly dumpId: DumpId }
  | { readonly type: "IngestSymbol"; readonly kind: SymbolArtifactKind }
  /* SealSymbol carries exactly the identity pair its kind resolves by
   * (docs/symbols-design.md, "Identity model"): a PDB its RSDS debug identity,
   * an EXE/DLL image its PE code identity. `ingestAuth` is audit attribution
   * only (docs/security-model.md, "CI symbol-ingest tokens"); paths that do
   * not ride an HTTP auth channel (transfer import) leave it absent. */
  | { readonly type: "SealSymbol"; readonly artifactId: SymbolArtifactId; readonly kind: "pdb"; readonly debugFile: string; readonly debugId: string; readonly byteSize: bigint; readonly sha256: string; readonly product?: string; readonly version?: string; readonly arch?: string; readonly ingestAuth?: SymbolIngestAuthChannel }
  | { readonly type: "SealSymbol"; readonly artifactId: SymbolArtifactId; readonly kind: "exe"; readonly codeFile: string; readonly codeId: string; readonly byteSize: bigint; readonly sha256: string; readonly product?: string; readonly version?: string; readonly arch?: string; readonly ingestAuth?: SymbolIngestAuthChannel }
  | { readonly type: "FailSymbol"; readonly artifactId: SymbolArtifactId }
  | { readonly type: "PurgeSymbol"; readonly artifactId: SymbolArtifactId }
  | { readonly type: "BeginSymbolArchive"; readonly artifactId: SymbolArtifactId; readonly trigger: ArchiveTrigger; readonly overrideWarmRefs?: boolean }
  | { readonly type: "FinishSymbolArchive"; readonly artifactId: SymbolArtifactId }
  | { readonly type: "CancelSymbolArchive"; readonly artifactId: SymbolArtifactId }
  | { readonly type: "RestoreSymbol"; readonly artifactId: SymbolArtifactId; readonly trigger: RestoreTrigger }
  | { readonly type: "BeginImport"; readonly manifestDigest: string; readonly counts: ImportCounts }
  | { readonly type: "ImportCustomer"; readonly record: ImportCustomerRecord }
  | { readonly type: "ImportCase"; readonly record: ImportCaseRecord }
  | { readonly type: "ImportGrant"; readonly record: ImportGrantRecord; readonly forcedState?: "revoked" }
  | { readonly type: "ImportDumpStaged"; readonly record: ImportDumpRecord }
  | { readonly type: "ImportAuditEvent"; readonly record: ImportAuditEventRecord }
  | { readonly type: "FinishImport"; readonly importId: AuditEventId; readonly summary: ImportSummary }
  /* Analysis write-back (docs/analyzer-integration-design.md, milestone AI3):
   * one analyzer verdict pinned to the exact dump bytes named by `inputSha256`.
   * The entity identity is (dumpId, analyzerName, analyzerVersion, kind,
   * inputSha256); a repeat of an existing identity is an idempotent replay, so
   * the engine returns the stored report instead of recording a second row. */
  | { readonly type: "RecordAnalysis"; readonly dumpId: DumpId; readonly analyzerName: string; readonly analyzerVersion: string; readonly kind: string; readonly inputSha256: string; readonly outcome: AnalysisOutcome; readonly summary: string; readonly facts?: Readonly<Record<string, unknown>>; readonly duplicateOf?: DumpId | null; readonly detail?: RichAnalysisDetail };
export type LifecycleAction = LifecycleCommand["type"];
