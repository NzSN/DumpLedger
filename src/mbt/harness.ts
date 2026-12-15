import { createHash } from "node:crypto";

import type { CaseId, DumpId, GrantId, SymbolArtifactId } from "../domain/ids.js";
import { isCoverageKind, type CoverageKind } from "../domain/lifecycle.js";
import {
  isLruMode,
  LRU_DAY_MS,
  type LruMode,
  type RetentionSettings,
} from "../domain/retention.js";
import {
  createDumpLedgerEngine,
  DeterministicClock,
  DeterministicEntropy,
  DeterministicIds,
  type DumpLedgerEngine,
  type LifecycleCommand,
} from "../engine/dump-ledger-engine.js";
import type { InspectionOutcome, InspectionPort } from "../engine/inspection-port.js";
import type { TransitionSuccess } from "../engine/projection.js";
import type {
  AcceptDumpInput,
  BeginDeadlineInput,
  BeginLruDumpInput,
  BeginLruPdbInput,
  BeginPurgeInput,
  BeginUploadInput,
  CancelPdbInput,
  CloseCaseInput,
  DumpLedgerBinding,
  DumpLedgerObservation,
  DumpLedgerPort,
  ExpireTokenInput,
  ExplicitPdbInput,
  FailUploadInput,
  FinishArchiveInput,
  FinishExplicitPdbInput,
  FinishLruPdbInput,
  FinishPurgeInput,
  IngestSymbolInput,
  IssueTokenInput,
  MarkQuarantinedInput,
  PromoteObjectInput,
  PurgeSymbolInput,
  RecordAnalysisInput,
  RejectDumpInput,
  ResolveCaseInput,
  RestoreDumpInput,
  RestorePdbInput,
  ResumeInvestigationInput,
  RevokeTokenInput,
  SealUploadInput,
  SetDeadlineInput,
  SetDumpModeInput,
  SetPdbModeInput,
  SetReleaseInput,
  SetWorkInput,
  StartInvestigationInput,
  TickInput,
  TouchDumpInput,
  TouchPdbInput,
  WaitForCustomerInput,
} from "../generated/dump-ledger/DumpLedgerMirror.generated.js";
import { createVaultMinidumpInspectionPort } from "../inspection/index.js";
import { MemoryVault } from "../vault/memory-vault.js";
import type { SymbolVault, Vault } from "../vault/vault.js";

const MODEL_SLOTS = [1n, 2n] as const;
/* Mirrors TokenMaxUploads == <<1, 2>> in specs/DumpLedger.tla: token slot 1
 * models a one-time grant, slot 2 a two-slot batch grant. */
const MODEL_TOKEN_MAX_UPLOADS = new Map<bigint, number>([[1n, 1], [2n, 2]]);
const DEFAULT_UPLOAD_BYTES = new TextEncoder().encode("DumpLedger model-based test payload");
const MBT_EPOCH = "2026-09-04T00:00:00.000Z";
const MBT_DUMP_WINDOW_DAYS = 2;
const MBT_PDB_WINDOW_DAYS = 4;

function mbtRetention(dumpMode: LruMode, pdbMode: LruMode): RetentionSettings {
  return {
    dumpMode,
    pdbMode,
    dumpWindowDays: MBT_DUMP_WINDOW_DAYS,
    pdbWindowDays: MBT_PDB_WINDOW_DAYS,
  };
}

function symbolIdentity(symbolSlot: bigint): { debugFile: string; debugId: string } {
  return {
    debugFile: `mod${symbolSlot}.pdb`,
    debugId: `${symbolSlot.toString(16).toUpperCase().padStart(2, "0")}${"0".repeat(30)}1`,
  };
}

function daysFromEpoch(iso: string): bigint {
  const delta = Date.parse(iso) - Date.parse(MBT_EPOCH);
  if (!Number.isFinite(delta) || delta < 0 || delta % LRU_DAY_MS !== 0) {
    throw new Error(`timestamp ${iso} is not a whole number of model days from ${MBT_EPOCH}`);
  }
  return BigInt(delta / LRU_DAY_MS);
}

function isoFromDays(days: bigint): string {
  return new Date(Date.parse(MBT_EPOCH) + Number(days) * LRU_DAY_MS).toISOString();
}

export interface MbtProbe {
  factoryCalls: number;
  portCalls: number;
  engineCalls: number;
  observationCalls: number;
  bindingDisposeCalls: number;
  harnessDisposeCalls: number;
  sessionCreates: number;
  sessionCloses: number;
  generatedBinding?: DumpLedgerBinding;
  readonly events: string[];
}

export function createMbtProbe(): MbtProbe {
  return {
    factoryCalls: 0,
    portCalls: 0,
    engineCalls: 0,
    observationCalls: 0,
    bindingDisposeCalls: 0,
    harnessDisposeCalls: 0,
    sessionCreates: 0,
    sessionCloses: 0,
    events: [],
  };
}

interface ControlledInspector extends InspectionPort {
  accept(coverage: CoverageKind, facts?: Readonly<Record<string, unknown>>): void;
  reject(): void;
}

class ScriptedInspector implements ControlledInspector {
  private outcome: InspectionOutcome = {
    ok: false,
    error: "inspection outcome was not configured",
  };

  accept(coverage: CoverageKind, facts: Readonly<Record<string, unknown>> = { source: "mbt-scripted-inspector" }): void {
    this.outcome = {
      ok: true,
      coverage,
      facts,
    };
  }

  reject(): void {
    this.outcome = {
      ok: false,
      error: "scripted structural validation failure",
    };
  }

  inspect(_dumpId: DumpId): InspectionOutcome {
    return this.outcome;
  }
}

class ProductionInspector implements ControlledInspector {
  private readonly delegate: InspectionPort;

  constructor(vault: Vault) {
    this.delegate = createVaultMinidumpInspectionPort(vault);
  }

  accept(_coverage: CoverageKind): void {}
  reject(): void {}

  inspect(dumpId: DumpId): InspectionOutcome {
    return this.delegate.inspect(dumpId);
  }
}

interface Session {
  readonly engine: DumpLedgerEngine;
  readonly vault: Vault;
  readonly inspector: ControlledInspector;
  readonly clock: DeterministicClock;
  readonly cases: readonly [CaseId, CaseId];
  readonly grants: Map<bigint, { readonly grantId: GrantId; readonly secret: string }>;
  readonly symbols: Map<bigint, { readonly artifactId: string }>;
  readonly dumps: Map<bigint, DumpId>;
  readonly dumpSha256: Map<bigint, string>;
}

function slot(value: bigint, label: string): 1n | 2n {
  if (value !== 1n && value !== 2n) {
    throw new RangeError(`${label} slot must be 1 or 2`);
  }
  return value;
}

function requireSuccess(
  receipt: ReturnType<DumpLedgerEngine["execute"]>,
): TransitionSuccess {
  if (!receipt.ok) {
    throw new Error(
      `${receipt.action} failed: ${receipt.error.code}: ${receipt.error.message}`,
    );
  }
  return receipt;
}

function requireResult<T>(value: T | undefined, label: string): T {
  if (value === undefined) {
    throw new Error(`${label} was not returned by the production engine`);
  }
  return value;
}

function assertNoPromiseLike(value: unknown, path = "observation"): void {
  if (typeof value !== "object" || value === null) return;
  if ("then" in value && typeof (value as { then?: unknown }).then === "function") {
    throw new TypeError(`${path} must be synchronous`);
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertNoPromiseLike(item, `${path}[${index}]`));
    return;
  }
  for (const [key, item] of Object.entries(value)) {
    assertNoPromiseLike(item, `${path}.${key}`);
  }
}

export interface MbtHarnessOptions {
  readonly vaultFactory?: () => Vault;
  readonly uploadBytes?: Uint8Array;
  readonly productionInspection?: boolean;
}

/**
 * Session-local production composition used by the generated model port.
 * It contains no expected model state and is deliberately not passed prevState.
 */
export class MbtHarness {
  private session: Session | undefined;
  private disposed = false;

  constructor(
    private readonly probe: MbtProbe,
    private readonly options: MbtHarnessOptions = {},
  ) {}

  initialize(): void {
    if (this.disposed) throw new Error("MBT harness is disposed");
    this.closeSession();
    this.openSession(new DeterministicClock(MBT_EPOCH), mbtRetention("off", "off"), true);
  }

  startInvestigation(caseValue: bigint): void {
    this.execute({ type: "StartInvestigation", caseId: this.caseFor(caseValue) });
  }
  waitForCustomer(caseValue: bigint): void {
    this.execute({ type: "WaitForCustomer", caseId: this.caseFor(caseValue) });
  }
  resumeInvestigation(caseValue: bigint): void {
    this.execute({ type: "ResumeInvestigation", caseId: this.caseFor(caseValue) });
  }
  resolveCase(caseValue: bigint): void {
    this.execute({ type: "ResolveCase", caseId: this.caseFor(caseValue) });
  }
  closeCase(caseValue: bigint): void {
    this.execute({ type: "CloseCase", caseId: this.caseFor(caseValue) });
  }

  issueToken(tokenValue: bigint): void {
    const token = slot(tokenValue, "token");
    const session = this.requireSession();
    if (session.grants.has(token)) {
      throw new Error(`token slot ${token} was already issued`);
    }
    const receipt = this.execute({
      type: "IssueGrant",
      caseId: session.cases[Number(token - 1n)]!,
      expiresAt: "2099-01-01T00:00:00.000Z",
      maxBytes: 1024n,
      maxUploads: MODEL_TOKEN_MAX_UPLOADS.get(token) ?? 1,
    });
    session.grants.set(token, {
      grantId: requireResult(receipt.grantId, "grantId"),
      secret: requireResult(receipt.grantSecret, "grantSecret"),
    });
  }

  revokeToken(tokenValue: bigint): void {
    this.execute({
      type: "RevokeGrant",
      grantId: this.requireGrant(tokenValue).grantId,
    });
  }

  expireToken(tokenValue: bigint): void {
    this.execute({
      type: "ExpireGrant",
      grantId: this.requireGrant(tokenValue).grantId,
    });
  }

  beginUpload(tokenValue: bigint, dumpValue: bigint): void {
    const dump = slot(dumpValue, "dump");
    const session = this.requireSession();
    if (session.dumps.has(dump)) {
      throw new Error(`dump slot ${dump} was already allocated`);
    }
    const grant = this.requireGrant(tokenValue);
    const receipt = this.execute({
      type: "BeginUpload",
      grantSecret: grant.secret,
      originalName: `model-dump-${dump}.dmp`,
    });
    session.dumps.set(dump, requireResult(receipt.dumpId, "dumpId"));
  }

  sealUpload(dumpValue: bigint): void {
    const session = this.requireSession();
    const dumpId = this.requireDump(dumpValue);
    const uploadBytes = this.options.uploadBytes ?? DEFAULT_UPLOAD_BYTES;
    const sha256 = createHash("sha256").update(uploadBytes).digest("hex");
    session.vault.append(dumpId, uploadBytes);
    session.vault.syncAndClose(dumpId);
    this.execute({
      type: "SealUpload",
      dumpId,
      byteSize: BigInt(uploadBytes.byteLength),
      sha256,
    });
    session.dumpSha256.set(slot(dumpValue, "dump"), sha256);
  }

  failUpload(dumpValue: bigint): void {
    this.execute({
      type: "FailUpload",
      dumpId: this.requireDump(dumpValue),
    });
  }

  promoteObject(dumpValue: bigint): void {
    this.execute({
      type: "PromoteObject",
      dumpId: this.requireDump(dumpValue),
    });
  }

  markQuarantined(dumpValue: bigint): void {
    this.execute({
      type: "MarkQuarantined",
      dumpId: this.requireDump(dumpValue),
    });
  }

  acceptDump(dumpValue: bigint, kind: string, symbolValue = 0n): void {
    if (!isCoverageKind(kind)) {
      throw new RangeError(`unsupported coverage kind ${kind}`);
    }
    const session = this.requireSession();
    const facts: Record<string, unknown> = { source: "mbt-scripted-inspector", modules: [] };
    if (symbolValue !== 0n) {
      const symbolSlot = slot(symbolValue, "symbol");
      const identity = symbolIdentity(symbolSlot);
      facts["modules"] = [{
        name: `model-module-${symbolSlot}.dll`,
        debugFile: identity.debugFile,
        debugId: identity.debugId,
      }];
    }
    session.inspector.accept(kind, facts);
    this.execute({
      type: "AcceptDump",
      dumpId: this.requireDump(dumpValue),
    });
  }

  rejectDump(dumpValue: bigint): void {
    const session = this.requireSession();
    session.inspector.reject();
    this.execute({
      type: "RejectDump",
      dumpId: this.requireDump(dumpValue),
    });
  }

  beginPurge(dumpValue: bigint): void {
    this.execute({
      type: "BeginPurge",
      dumpId: this.requireDump(dumpValue),
    });
  }

  finishPurge(dumpValue: bigint): void {
    this.execute({
      type: "FinishPurge",
      dumpId: this.requireDump(dumpValue),
    });
  }

  recordAnalysis(dumpValue: bigint): void {
    const dump = slot(dumpValue, "dump");
    const session = this.requireSession();
    const inputSha256 = session.dumpSha256.get(dump);
    if (inputSha256 === undefined) {
      throw new Error(`dump slot ${dump} has no sealed sha256 to analyze`);
    }
    // A repeat of the same (dump, analyzer, version, kind, inputSha256)
    // identity is an idempotent replay: the engine returns the stored report
    // and stores nothing new (receipt.replayed), so re-firing while recorded
    // only advances action_taken, exactly like the model action.
    this.execute({
      type: "RecordAnalysis",
      dumpId: this.requireDump(dump),
      analyzerName: "mbt",
      analyzerVersion: "1",
      kind: "triage",
      inputSha256,
      outcome: "completed",
      summary: "model-based test analysis record",
    });
  }

  ingestSymbol(dumpValue: bigint): void {
    const symbolSlot = slot(dumpValue, "symbol");
    const session = this.requireSession();
    // Drive the real ingest lifecycle: allocate staging, append bytes, seal
    // with a deterministic per-slot identity (idempotent on the server too).
    const begun = this.execute({ type: "IngestSymbol", kind: "pdb" });
    const artifactId = requireResult(begun.artifactId, "artifactId");
    const bytes = new TextEncoder().encode(`symbol-bytes-${symbolSlot}`);
    const symbolVault = session.vault as unknown as SymbolVault;
    symbolVault.appendSymbol(artifactId as never, bytes);
    symbolVault.syncAndCloseSymbol(artifactId as never);
    const identity = symbolIdentity(symbolSlot);
    const sealed = this.execute({
      type: "SealSymbol",
      artifactId: artifactId as never,
      debugFile: identity.debugFile,
      debugId: identity.debugId,
      kind: "pdb",
      byteSize: BigInt(bytes.byteLength),
      sha256: createHash("sha256").update(bytes).digest("hex"),
    });
    // On a dedup re-ingest the engine discards the new staging object and
    // returns the EXISTING artifact's id; storing the staging id here would
    // point the slot at a purged-on-seal object and the next PurgeSymbol
    // would fail not_found (live-Apalache flake 2026-09-18).
    session.symbols.set(symbolSlot, { artifactId: requireResult(sealed.artifactId, "artifactId") });
  }

  purgeSymbol(dumpValue: bigint): void {
    const symbolSlot = slot(dumpValue, "symbol");
    const session = this.requireSession();
    const symbol = session.symbols.get(symbolSlot);
    if (symbol === undefined) throw new Error(`symbol slot ${symbolSlot} is not registered`);
    this.execute({ type: "PurgeSymbol", artifactId: symbol.artifactId as never });
    session.symbols.delete(symbolSlot);
  }


  setDumpMode(mode: string): void {
    if (!isLruMode(mode)) throw new RangeError(`unsupported dump LRU mode ${mode}`);
    const current = this.requireSession().engine.retentionSettings();
    if (current.dumpMode === mode) {
      throw new Error(`dump LRU mode is already ${mode}`);
    }
    this.rebuildRetention(mode, current.pdbMode);
  }

  setPdbMode(mode: string): void {
    if (!isLruMode(mode)) throw new RangeError(`unsupported PDB LRU mode ${mode}`);
    const current = this.requireSession().engine.retentionSettings();
    if (current.pdbMode === mode) {
      throw new Error(`PDB LRU mode is already ${mode}`);
    }
    this.rebuildRetention(current.dumpMode, mode);
  }

  tick(time: bigint): void {
    this.requireSession().clock.set(isoFromDays(time));
  }

  touchDump(dumpValue: bigint): void {
    this.requireSession().engine.touchLiveDumpOpen(this.requireDump(dumpValue));
  }

  touchPdb(symbolValue: bigint): void {
    this.requireSession().engine.touchLiveSymbolOpen(this.requireSymbol(symbolValue));
  }

  setWork(dumpValue: bigint): void {
    this.execute({
      type: "SetDumpDisposition",
      dumpId: this.requireDump(dumpValue),
      disposition: "work_needed",
    });
  }

  setRelease(dumpValue: bigint): void {
    this.execute({
      type: "SetDumpDisposition",
      dumpId: this.requireDump(dumpValue),
      disposition: "released",
    });
  }

  setDeadline(dumpValue: bigint, time: bigint): void {
    this.execute({
      type: "SetRetention",
      dumpId: this.requireDump(dumpValue),
      purgeAt: time === 0n ? null : isoFromDays(time),
    });
  }

  beginDeadline(dumpValue: bigint): void {
    this.execute({
      type: "BeginArchive",
      dumpId: this.requireDump(dumpValue),
      trigger: "deadline",
    });
  }

  beginLruDump(dumpValue: bigint): void {
    this.execute({
      type: "BeginArchive",
      dumpId: this.requireDump(dumpValue),
      trigger: "lru",
    });
  }

  finishArchive(dumpValue: bigint): void {
    this.execute({
      type: "FinishArchive",
      dumpId: this.requireDump(dumpValue),
    });
  }

  beginLruPdb(symbolValue: bigint): void {
    this.execute({
      type: "BeginSymbolArchive",
      artifactId: this.requireSymbol(symbolValue),
      trigger: "lru",
    });
  }

  explicitPdb(symbolValue: bigint): void {
    this.execute({
      type: "BeginSymbolArchive",
      artifactId: this.requireSymbol(symbolValue),
      trigger: "operator",
      overrideWarmRefs: true,
    });
  }

  finishLruPdb(symbolValue: bigint): void {
    this.execute({
      type: "FinishSymbolArchive",
      artifactId: this.requireSymbol(symbolValue),
    });
  }

  finishExplicitPdb(symbolValue: bigint): void {
    this.execute({
      type: "FinishSymbolArchive",
      artifactId: this.requireSymbol(symbolValue),
    });
  }

  cancelPdb(symbolValue: bigint): void {
    this.execute({
      type: "CancelSymbolArchive",
      artifactId: this.requireSymbol(symbolValue),
    });
  }

  restoreDump(dumpValue: bigint): void {
    this.execute({
      type: "RestoreDump",
      dumpId: this.requireDump(dumpValue),
    });
  }

  restorePdb(symbolValue: bigint): void {
    this.execute({
      type: "RestoreSymbol",
      artifactId: this.requireSymbol(symbolValue),
      trigger: "operator",
    });
  }

  observe(): DumpLedgerObservation {
    const session = this.requireSession();
    const projection = session.engine.snapshot();
    const grantBySlot = (token: bigint) => {
      const mapped = session.grants.get(token);
      if (mapped === undefined) return undefined;
      const grant = projection.grants.find(
        (candidate) => candidate.grantId === mapped.grantId,
      );
      if (grant === undefined) {
        throw new Error(`mapped token slot ${token} is missing from the ledger`);
      }
      return grant;
    };
    const dumpBySlot = (dump: bigint) => {
      const mapped = session.dumps.get(dump);
      if (mapped === undefined) return undefined;
      const found = projection.dumps.find(
        (candidate) => candidate.dumpId === mapped,
      );
      if (found === undefined) {
        throw new Error(`mapped dump slot ${dump} is missing from the ledger`);
      }
      return found;
    };
    const reverseDump = new Map(
      [...session.dumps].map(([modelSlot, realId]) => [realId, modelSlot]),
    );
    const reverseCase = new Map(
      session.cases.map((realId, index) => [realId, BigInt(index + 1)]),
    );

    // Batch upload design: a grant may begin several dumps, so the dump ->
    // grant-slot association is recovered from BeginUpload audit events.
    const grantSlotByGrantId = new Map<string, bigint>(
      [...session.grants].map(([slot, grant]) => [grant.grantId as string, slot]),
    );
    const grantIdByDumpId = new Map<string, string>();
    for (const event of projection.auditEvents) {
      if (event.action !== "BeginUpload" || event.dumpId === null) continue;
      const grantId = event.detail["grantId"];
      if (typeof grantId === "string") grantIdByDumpId.set(event.dumpId, grantId);
    }

    const observation: DumpLedgerObservation = {
      caseStatus: session.cases.map((caseId) => {
        const found = projection.cases.find(
          (candidate) => candidate.caseId === caseId,
        );
        if (found === undefined) {
          throw new Error(`case ${caseId} is missing from the ledger`);
        }
        return found.status;
      }),
      tokenState: MODEL_SLOTS.map(
        (modelSlot) => grantBySlot(modelSlot)?.state ?? "unused",
      ),
      tokenUploads: MODEL_SLOTS.map(
        (modelSlot) => BigInt(grantBySlot(modelSlot)?.uploadsUsed ?? 0),
      ),
      dumpToken: MODEL_SLOTS.map((modelSlot) => {
        const dump = dumpBySlot(modelSlot);
        if (dump === undefined) return 0n;
        const grantId = grantIdByDumpId.get(dump.dumpId);
        if (grantId === undefined) {
          throw new Error(`dump ${dump.dumpId} has no BeginUpload grant association`);
        }
        const slot = grantSlotByGrantId.get(grantId);
        if (slot === undefined) {
          throw new Error(`dump grant ${grantId} has no model slot`);
        }
        return slot;
      }),
      dumpPhase: MODEL_SLOTS.map(
        (modelSlot) => dumpBySlot(modelSlot)?.phase ?? "absent",
      ),
      dumpCase: MODEL_SLOTS.map((modelSlot) => {
        const caseId = dumpBySlot(modelSlot)?.caseId;
        if (caseId === undefined) return 0n;
        const mapped = reverseCase.get(caseId);
        if (mapped === undefined) {
          throw new Error(`dump case ${caseId} has no model slot`);
        }
        return mapped;
      }),
      blobState: MODEL_SLOTS.map(
        (modelSlot) => dumpBySlot(modelSlot)?.blobState ?? "none",
      ),
      digestRecorded: MODEL_SLOTS.filter((modelSlot) => {
        const sha256 = dumpBySlot(modelSlot)?.sha256;
        return sha256 !== null && sha256 !== undefined;
      }),
      analysisRecorded: MODEL_SLOTS.filter((modelSlot) => {
        const dumpId = session.dumps.get(modelSlot);
        return dumpId !== undefined && session.engine.listAnalyses(dumpId).length > 0;
      }),
      validation: MODEL_SLOTS.map(
        (modelSlot) => dumpBySlot(modelSlot)?.validation ?? "not-checked",
      ),
      coverage: MODEL_SLOTS.map(
        (modelSlot) => dumpBySlot(modelSlot)?.coverage ?? "unclassified",
      ),
      symbolRegistered: MODEL_SLOTS.filter((modelSlot) => session.symbols.has(modelSlot)),
      downloadable: projection.downloadable
        .map((realId) => {
          const mapped = reverseDump.get(realId);
          if (mapped === undefined) {
            throw new Error(`downloadable dump ${realId} has no model slot`);
          }
          return mapped;
        })
        .sort((left, right) => Number(left - right)),
      dumpMode: session.engine.retentionSettings().dumpMode,
      pdbMode: session.engine.retentionSettings().pdbMode,
      clock: daysFromEpoch(session.clock.now()),
      dumpDisp: MODEL_SLOTS.map(
        (modelSlot) => dumpBySlot(modelSlot)?.disposition ?? "work_needed",
      ),
      dumpUse: MODEL_SLOTS.map((modelSlot) => {
        const lastUsedAt = dumpBySlot(modelSlot)?.lastUsedAt;
        return lastUsedAt === null || lastUsedAt === undefined ? 0n : daysFromEpoch(lastUsedAt);
      }),
      dumpDeadline: MODEL_SLOTS.map((modelSlot) => {
        const purgeAt = dumpBySlot(modelSlot)?.purgeAt;
        return purgeAt === null || purgeAt === undefined ? 0n : daysFromEpoch(purgeAt);
      }),
      dumpTrigger: MODEL_SLOTS.map(
        (modelSlot) => dumpBySlot(modelSlot)?.archiveTrigger ?? "none",
      ),
      pdbPhase: MODEL_SLOTS.map((modelSlot) => {
        return this.symbolProjection(session, modelSlot)?.servingState ?? "absent";
      }),
      pdbUse: MODEL_SLOTS.map((modelSlot) => {
        const lastUsedAt = this.symbolProjection(session, modelSlot)?.lastUsedAt;
        return lastUsedAt === null || lastUsedAt === undefined ? 0n : daysFromEpoch(lastUsedAt);
      }),
      pdbTrigger: MODEL_SLOTS.map((modelSlot) => {
        return this.symbolProjection(session, modelSlot)?.archiveTrigger ?? "none";
      }),
      symbolRefs: this.observedSymbolRefs(session, dumpBySlot),
    };
    assertNoPromiseLike(observation);
    return observation;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.probe.harnessDisposeCalls += 1;
    this.closeSession();
  }

  private execute(command: LifecycleCommand): TransitionSuccess {
    return this.executeOn(this.requireSession().engine, command);
  }

  private executeOn(
    engine: DumpLedgerEngine,
    command: LifecycleCommand,
  ): TransitionSuccess {
    this.probe.engineCalls += 1;
    this.probe.events.push(`engine:${command.type}`);
    return requireSuccess(engine.execute(command));
  }

  private requireSession(): Session {
    if (this.session === undefined) {
      throw new Error("MBT harness has not been initialized");
    }
    return this.session;
  }

  private caseFor(caseValue: bigint): CaseId {
    const caseSlot = slot(caseValue, "case");
    return this.requireSession().cases[Number(caseSlot - 1n)]!;
  }

  private requireGrant(
    tokenValue: bigint,
  ): { readonly grantId: GrantId; readonly secret: string } {
    const token = slot(tokenValue, "token");
    const grant = this.requireSession().grants.get(token);
    if (grant === undefined) {
      throw new Error(`token slot ${token} has not been issued`);
    }
    return grant;
  }

  private requireDump(dumpValue: bigint): DumpId {
    const dump = slot(dumpValue, "dump");
    const dumpId = this.requireSession().dumps.get(dump);
    if (dumpId === undefined) {
      throw new Error(`dump slot ${dump} has not been allocated`);
    }
    return dumpId;
  }

  private closeSession(): void {
    if (this.session === undefined) return;
    this.session.engine.close();
    this.session = undefined;
    this.probe.sessionCloses += 1;
  }

  private openSession(
    clock: DeterministicClock,
    retention: RetentionSettings,
    countSession: boolean,
  ): void {
    const vault = this.options.vaultFactory?.() ?? new MemoryVault();
    const inspector = this.options.productionInspection === true
      ? new ProductionInspector(vault)
      : new ScriptedInspector();
    const engine = createDumpLedgerEngine({
      databasePath: ":memory:",
      vault,
      inspection: inspector,
      grantSecretKey: new Uint8Array(32).fill(0x44),
      clock,
      entropy: new DeterministicEntropy([
        "dump-ledger-mbt-secret-token-1",
        "dump-ledger-mbt-secret-token-2",
      ]),
      ids: new DeterministicIds(),
      retention,
    });
    if (countSession) this.probe.sessionCreates += 1;

    try {
      const customerOne = requireResult(this.executeOn(engine, {
        type: "CreateCustomer",
        displayName: "Model customer 1",
      }).customerId, "customerId");
      const caseOne = requireResult(this.executeOn(engine, {
        type: "CreateCase",
        customerId: customerOne,
        title: "Model case 1",
      }).caseId, "caseId");
      const customerTwo = requireResult(this.executeOn(engine, {
        type: "CreateCustomer",
        displayName: "Model customer 2",
      }).customerId, "customerId");
      const caseTwo = requireResult(this.executeOn(engine, {
        type: "CreateCase",
        customerId: customerTwo,
        title: "Model case 2",
      }).caseId, "caseId");

      this.session = {
        engine,
        vault,
        inspector,
        clock,
        cases: [caseOne, caseTwo],
        grants: new Map(),
        symbols: new Map(),
        dumps: new Map(),
        dumpSha256: new Map(),
      };
    } catch (error) {
      engine.close();
      if (countSession) this.probe.sessionCloses += 1;
      throw error;
    }
  }

  private rebuildRetention(dumpMode: LruMode, pdbMode: LruMode): void {
    const session = this.requireSession();
    if (session.dumps.size > 0 || session.symbols.size > 0) {
      throw new Error("LRU mode can change only on a fresh ledger");
    }
    const clock = session.clock;
    session.engine.close();
    this.session = undefined;
    this.openSession(clock, mbtRetention(dumpMode, pdbMode), false);
  }

  private requireSymbol(symbolValue: bigint): SymbolArtifactId {
    const symbolSlot = slot(symbolValue, "symbol");
    const symbol = this.requireSession().symbols.get(symbolSlot);
    if (symbol === undefined) {
      throw new Error(`symbol slot ${symbolSlot} is not registered`);
    }
    return symbol.artifactId as SymbolArtifactId;
  }

  private symbolProjection(session: Session, symbolSlot: bigint) {
    const mapped = session.symbols.get(symbolSlot);
    if (mapped === undefined) return undefined;
    const found = session.engine.listSymbolArtifacts().find(
      (candidate) => candidate.artifactId === mapped.artifactId,
    );
    if (found === undefined) {
      throw new Error(`mapped symbol slot ${symbolSlot} is missing from the ledger`);
    }
    return found;
  }

  private observedSymbolRefs(
    session: Session,
    dumpBySlot: (dump: bigint) => { inspectionFacts: Readonly<Record<string, unknown>> | null } | undefined,
  ): bigint[] {
    const refs: bigint[] = [];
    for (const dumpSlot of MODEL_SLOTS) {
      const facts = dumpBySlot(dumpSlot)?.inspectionFacts;
      const modules = facts?.["modules"];
      if (!Array.isArray(modules)) continue;
      for (const symbolSlot of MODEL_SLOTS) {
        const identity = symbolIdentity(symbolSlot);
        const hit = modules.some((entry) => {
          if (typeof entry !== "object" || entry === null) return false;
          const record = entry as Record<string, unknown>;
          return record["debugFile"] === identity.debugFile &&
            record["debugId"] === identity.debugId;
        });
        if (hit) refs.push(10n * dumpSlot + symbolSlot);
      }
    }
    return refs.sort((left, right) => Number(left - right));
  }
}

/** The sole handwritten implementation of the compiler-generated port. */
export class DumpLedgerMbtPort implements DumpLedgerPort {
  constructor(
    private readonly harness: MbtHarness,
    private readonly probe: MbtProbe,
    private readonly mutateObservation?: (
      observation: DumpLedgerObservation,
    ) => DumpLedgerObservation,
  ) {}

  initialize(): void {
    this.call("Initialize", () => this.harness.initialize());
  }
  acceptDump(input: AcceptDumpInput): void {
    this.call("AcceptDump", () => this.harness.acceptDump(input.dump, input.kind, input.symbol));
  }
  beginDeadline(input: BeginDeadlineInput): void {
    this.call("BeginDeadline", () => this.harness.beginDeadline(input.dump));
  }
  beginLruDump(input: BeginLruDumpInput): void {
    this.call("BeginLruDump", () => this.harness.beginLruDump(input.dump));
  }
  beginLruPdb(input: BeginLruPdbInput): void {
    this.call("BeginLruPdb", () => this.harness.beginLruPdb(input.dump));
  }
  cancelPdb(input: CancelPdbInput): void {
    this.call("CancelPdb", () => this.harness.cancelPdb(input.dump));
  }
  explicitPdb(input: ExplicitPdbInput): void {
    this.call("ExplicitPdb", () => this.harness.explicitPdb(input.dump));
  }
  finishArchive(input: FinishArchiveInput): void {
    this.call("FinishArchive", () => this.harness.finishArchive(input.dump));
  }
  finishExplicitPdb(input: FinishExplicitPdbInput): void {
    this.call("FinishExplicitPdb", () => this.harness.finishExplicitPdb(input.dump));
  }
  finishLruPdb(input: FinishLruPdbInput): void {
    this.call("FinishLruPdb", () => this.harness.finishLruPdb(input.dump));
  }
  restoreDump(input: RestoreDumpInput): void {
    this.call("RestoreDump", () => this.harness.restoreDump(input.dump));
  }
  restorePdb(input: RestorePdbInput): void {
    this.call("RestorePdb", () => this.harness.restorePdb(input.dump));
  }
  setDeadline(input: SetDeadlineInput): void {
    this.call("SetDeadline", () => this.harness.setDeadline(input.dump, input.time));
  }
  setDumpMode(input: SetDumpModeInput): void {
    this.call("SetDumpMode", () => this.harness.setDumpMode(input.mode));
  }
  setPdbMode(input: SetPdbModeInput): void {
    this.call("SetPdbMode", () => this.harness.setPdbMode(input.mode));
  }
  setRelease(input: SetReleaseInput): void {
    this.call("SetRelease", () => this.harness.setRelease(input.dump));
  }
  setWork(input: SetWorkInput): void {
    this.call("SetWork", () => this.harness.setWork(input.dump));
  }
  tick(input: TickInput): void {
    this.call("Tick", () => this.harness.tick(input.time));
  }
  touchDump(input: TouchDumpInput): void {
    this.call("TouchDump", () => this.harness.touchDump(input.dump));
  }
  touchPdb(input: TouchPdbInput): void {
    this.call("TouchPdb", () => this.harness.touchPdb(input.dump));
  }
  beginPurge(input: BeginPurgeInput): void {
    this.call("BeginPurge", () => this.harness.beginPurge(input.dump));
  }
  beginUpload(input: BeginUploadInput): void {
    this.call("BeginUpload", () => this.harness.beginUpload(input.token, input.dump));
  }
  closeCase(input: CloseCaseInput): void {
    this.call("CloseCase", () => this.harness.closeCase(input.case_));
  }
  expireToken(input: ExpireTokenInput): void {
    this.call("ExpireToken", () => this.harness.expireToken(input.token));
  }
  failUpload(input: FailUploadInput): void {
    this.call("FailUpload", () => this.harness.failUpload(input.dump));
  }
  finishPurge(input: FinishPurgeInput): void {
    this.call("FinishPurge", () => this.harness.finishPurge(input.dump));
  }
  ingestSymbol(input: IngestSymbolInput): void {
    this.call("IngestSymbol", () => this.harness.ingestSymbol(input.dump));
  }
  purgeSymbol(input: PurgeSymbolInput): void {
    this.call("PurgeSymbol", () => this.harness.purgeSymbol(input.dump));
  }
  recordAnalysis(input: RecordAnalysisInput): void {
    this.call("RecordAnalysis", () => this.harness.recordAnalysis(input.dump));
  }
  issueToken(input: IssueTokenInput): void {
    this.call("IssueToken", () => this.harness.issueToken(input.token));
  }
  markQuarantined(input: MarkQuarantinedInput): void {
    this.call("MarkQuarantined", () => this.harness.markQuarantined(input.dump));
  }
  promoteObject(input: PromoteObjectInput): void {
    this.call("PromoteObject", () => this.harness.promoteObject(input.dump));
  }
  rejectDump(input: RejectDumpInput): void {
    this.call("RejectDump", () => this.harness.rejectDump(input.dump));
  }
  resolveCase(input: ResolveCaseInput): void {
    this.call("ResolveCase", () => this.harness.resolveCase(input.case_));
  }
  resumeInvestigation(input: ResumeInvestigationInput): void {
    this.call("ResumeInvestigation", () => this.harness.resumeInvestigation(input.case_));
  }
  revokeToken(input: RevokeTokenInput): void {
    this.call("RevokeToken", () => this.harness.revokeToken(input.token));
  }
  sealUpload(input: SealUploadInput): void {
    this.call("SealUpload", () => this.harness.sealUpload(input.dump));
  }
  startInvestigation(input: StartInvestigationInput): void {
    this.call("StartInvestigation", () => this.harness.startInvestigation(input.case_));
  }
  waitForCustomer(input: WaitForCustomerInput): void {
    this.call("WaitForCustomer", () => this.harness.waitForCustomer(input.case_));
  }

  observe(): DumpLedgerObservation {
    this.probe.observationCalls += 1;
    this.probe.events.push("observe");
    const observation = this.harness.observe();
    const result = this.mutateObservation?.(observation) ?? observation;
    assertNoPromiseLike(result);
    return result;
  }

  private call(action: string, block: () => void): void {
    this.probe.portCalls += 1;
    this.probe.events.push(`port:${action}`);
    block();
  }
}

type IsExactly<Left, Right> = [Left] extends [Right]
  ? [Right] extends [Left]
    ? true
    : false
  : false;
type Assert<Condition extends true> = Condition;

type InitializeReturnsVoid = Assert<
  IsExactly<ReturnType<DumpLedgerMbtPort["initialize"]>, void>
>;
type AcceptDumpReturnsVoid = Assert<
  IsExactly<ReturnType<DumpLedgerMbtPort["acceptDump"]>, void>
>;
type BeginPurgeReturnsVoid = Assert<
  IsExactly<ReturnType<DumpLedgerMbtPort["beginPurge"]>, void>
>;
type BeginUploadReturnsVoid = Assert<
  IsExactly<ReturnType<DumpLedgerMbtPort["beginUpload"]>, void>
>;
type ExpireTokenReturnsVoid = Assert<
  IsExactly<ReturnType<DumpLedgerMbtPort["expireToken"]>, void>
>;
type FailUploadReturnsVoid = Assert<
  IsExactly<ReturnType<DumpLedgerMbtPort["failUpload"]>, void>
>;
type FinishPurgeReturnsVoid = Assert<
  IsExactly<ReturnType<DumpLedgerMbtPort["finishPurge"]>, void>
>;
type IngestSymbolReturnsVoid = Assert<
  IsExactly<ReturnType<DumpLedgerMbtPort["ingestSymbol"]>, void>
>;
type PurgeSymbolReturnsVoid = Assert<
  IsExactly<ReturnType<DumpLedgerMbtPort["purgeSymbol"]>, void>
>;
type RecordAnalysisReturnsVoid = Assert<
  IsExactly<ReturnType<DumpLedgerMbtPort["recordAnalysis"]>, void>
>;
type IssueTokenReturnsVoid = Assert<
  IsExactly<ReturnType<DumpLedgerMbtPort["issueToken"]>, void>
>;
type MarkQuarantinedReturnsVoid = Assert<
  IsExactly<ReturnType<DumpLedgerMbtPort["markQuarantined"]>, void>
>;
type PromoteObjectReturnsVoid = Assert<
  IsExactly<ReturnType<DumpLedgerMbtPort["promoteObject"]>, void>
>;
type RejectDumpReturnsVoid = Assert<
  IsExactly<ReturnType<DumpLedgerMbtPort["rejectDump"]>, void>
>;
type RevokeTokenReturnsVoid = Assert<
  IsExactly<ReturnType<DumpLedgerMbtPort["revokeToken"]>, void>
>;
type SealUploadReturnsVoid = Assert<
  IsExactly<ReturnType<DumpLedgerMbtPort["sealUpload"]>, void>
>;
type CloseCaseReturnsVoid = Assert<
  IsExactly<ReturnType<DumpLedgerMbtPort["closeCase"]>, void>
>;
type ResolveCaseReturnsVoid = Assert<
  IsExactly<ReturnType<DumpLedgerMbtPort["resolveCase"]>, void>
>;
type ResumeInvestigationReturnsVoid = Assert<
  IsExactly<ReturnType<DumpLedgerMbtPort["resumeInvestigation"]>, void>
>;
type StartInvestigationReturnsVoid = Assert<
  IsExactly<ReturnType<DumpLedgerMbtPort["startInvestigation"]>, void>
>;
type WaitForCustomerReturnsVoid = Assert<
  IsExactly<ReturnType<DumpLedgerMbtPort["waitForCustomer"]>, void>
>;


type BeginDeadlineReturnsVoid = Assert<
  IsExactly<ReturnType<DumpLedgerMbtPort["beginDeadline"]>, void>
>;
type BeginLruDumpReturnsVoid = Assert<
  IsExactly<ReturnType<DumpLedgerMbtPort["beginLruDump"]>, void>
>;
type BeginLruPdbReturnsVoid = Assert<
  IsExactly<ReturnType<DumpLedgerMbtPort["beginLruPdb"]>, void>
>;
type CancelPdbReturnsVoid = Assert<
  IsExactly<ReturnType<DumpLedgerMbtPort["cancelPdb"]>, void>
>;
type ExplicitPdbReturnsVoid = Assert<
  IsExactly<ReturnType<DumpLedgerMbtPort["explicitPdb"]>, void>
>;
type FinishArchiveReturnsVoid = Assert<
  IsExactly<ReturnType<DumpLedgerMbtPort["finishArchive"]>, void>
>;
type FinishExplicitPdbReturnsVoid = Assert<
  IsExactly<ReturnType<DumpLedgerMbtPort["finishExplicitPdb"]>, void>
>;
type FinishLruPdbReturnsVoid = Assert<
  IsExactly<ReturnType<DumpLedgerMbtPort["finishLruPdb"]>, void>
>;
type RestoreDumpReturnsVoid = Assert<
  IsExactly<ReturnType<DumpLedgerMbtPort["restoreDump"]>, void>
>;
type RestorePdbReturnsVoid = Assert<
  IsExactly<ReturnType<DumpLedgerMbtPort["restorePdb"]>, void>
>;
type SetDeadlineReturnsVoid = Assert<
  IsExactly<ReturnType<DumpLedgerMbtPort["setDeadline"]>, void>
>;
type SetDumpModeReturnsVoid = Assert<
  IsExactly<ReturnType<DumpLedgerMbtPort["setDumpMode"]>, void>
>;
type SetPdbModeReturnsVoid = Assert<
  IsExactly<ReturnType<DumpLedgerMbtPort["setPdbMode"]>, void>
>;
type SetReleaseReturnsVoid = Assert<
  IsExactly<ReturnType<DumpLedgerMbtPort["setRelease"]>, void>
>;
type SetWorkReturnsVoid = Assert<
  IsExactly<ReturnType<DumpLedgerMbtPort["setWork"]>, void>
>;
type TickReturnsVoid = Assert<
  IsExactly<ReturnType<DumpLedgerMbtPort["tick"]>, void>
>;
type TouchDumpReturnsVoid = Assert<
  IsExactly<ReturnType<DumpLedgerMbtPort["touchDump"]>, void>
>;
type TouchPdbReturnsVoid = Assert<
  IsExactly<ReturnType<DumpLedgerMbtPort["touchPdb"]>, void>
>;

type ConcreteVoidAssertions =
  | InitializeReturnsVoid
  | AcceptDumpReturnsVoid
  | BeginDeadlineReturnsVoid
  | BeginLruDumpReturnsVoid
  | BeginLruPdbReturnsVoid
  | BeginPurgeReturnsVoid
  | BeginUploadReturnsVoid
  | CancelPdbReturnsVoid
  | ExpireTokenReturnsVoid
  | ExplicitPdbReturnsVoid
  | FailUploadReturnsVoid
  | FinishArchiveReturnsVoid
  | FinishExplicitPdbReturnsVoid
  | FinishLruPdbReturnsVoid
  | FinishPurgeReturnsVoid
  | IssueTokenReturnsVoid
  | MarkQuarantinedReturnsVoid
  | PromoteObjectReturnsVoid
  | RecordAnalysisReturnsVoid
  | RejectDumpReturnsVoid
  | RestoreDumpReturnsVoid
  | RestorePdbReturnsVoid
  | RevokeTokenReturnsVoid
  | SealUploadReturnsVoid
  | SetDeadlineReturnsVoid
  | SetDumpModeReturnsVoid
  | SetPdbModeReturnsVoid
  | SetReleaseReturnsVoid
  | SetWorkReturnsVoid
  | TickReturnsVoid
  | TouchDumpReturnsVoid
  | TouchPdbReturnsVoid
  | CloseCaseReturnsVoid
  | ResolveCaseReturnsVoid
  | ResumeInvestigationReturnsVoid
  | StartInvestigationReturnsVoid
  | WaitForCustomerReturnsVoid;

const concreteVoidAssertions: ConcreteVoidAssertions = true;
void concreteVoidAssertions;
