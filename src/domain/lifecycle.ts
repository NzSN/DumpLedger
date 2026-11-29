export const TokenStates = ["issued", "consumed", "revoked", "expired"] as const;
export type TokenState = (typeof TokenStates)[number];
export const DumpPhases = ["receiving", "sealed", "quarantined", "available", "rejected", "archiving", "archived", "deleting", "deleted"] as const;
export type DumpPhase = (typeof DumpPhases)[number];
export const BlobStates = ["staging", "vault", "none"] as const;
export type BlobState = (typeof BlobStates)[number];
export const ValidationStates = ["not-checked", "valid", "invalid", "transfer-failed"] as const;
export type ValidationState = (typeof ValidationStates)[number];
export const CoverageKinds = ["partial", "full-memory-declared", "unknown"] as const;
export type CoverageKind = (typeof CoverageKinds)[number];
export const CaseStatuses = ["new", "investigating", "waiting-for-customer", "resolved", "closed"] as const;
export type CaseStatus = (typeof CaseStatuses)[number];
/* Symbol artifact kinds (docs/symbols-design.md): `pdb` resolves by its RSDS
 * debug identity, `exe` (EXE/DLL images) by its PE code identity. */
export const SymbolArtifactKinds = ["pdb", "exe"] as const;
export type SymbolArtifactKind = (typeof SymbolArtifactKinds)[number];
/* How a symbol ingest authenticated (docs/security-model.md, "CI symbol-ingest
 * tokens"): the interactive operator session+CSRF path (`operator`) or the CI
 * bearer token (`token`). Recorded on the ingest audit event; auth channels
 * are deliberately not modeled in TLA+. */
export const SymbolIngestAuthChannels = ["token", "operator"] as const;
export type SymbolIngestAuthChannel = (typeof SymbolIngestAuthChannels)[number];

export function isCoverageKind(value: unknown): value is CoverageKind {
  return typeof value === "string" && CoverageKinds.includes(value as CoverageKind);
}

export function isSymbolArtifactKind(value: unknown): value is SymbolArtifactKind {
  return typeof value === "string" && SymbolArtifactKinds.includes(value as SymbolArtifactKind);
}

function parseMember<T extends string>(values: readonly T[], value: unknown, label: string): T {
  if (typeof value !== "string" || !values.includes(value as T)) throw new TypeError(`invalid ${label}`);
  return value as T;
}

export const parseTokenState = (value: unknown): TokenState => parseMember(TokenStates, value, "token state");
export const parseDumpPhase = (value: unknown): DumpPhase => parseMember(DumpPhases, value, "dump phase");
export const parseBlobState = (value: unknown): BlobState => parseMember(BlobStates, value, "blob state");
export const parseValidationState = (value: unknown): ValidationState => parseMember(ValidationStates, value, "validation state");
export const parseCaseStatus = (value: unknown): CaseStatus => parseMember(CaseStatuses, value, "case status");
export const parseSymbolArtifactKind = (value: unknown): SymbolArtifactKind => parseMember(SymbolArtifactKinds, value, "symbol artifact kind");
export const parseSymbolIngestAuthChannel = (value: unknown): SymbolIngestAuthChannel => parseMember(SymbolIngestAuthChannels, value, "symbol ingest auth channel");
