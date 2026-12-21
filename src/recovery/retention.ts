import { SimulatedCrash, type StableError } from "../domain/errors.js";
import type { DumpId, SymbolArtifactId } from "../domain/ids.js";
import type { DumpLedgerEngine } from "../engine/dump-ledger-engine.js";

export type RetentionObjectKind = "dump" | "pdb";

export type RetentionRunResult =
  | { readonly kind: RetentionObjectKind; readonly id: string; readonly ok: true; readonly phase: "archived" | "cancelled" | "archiving" }
  | { readonly kind: RetentionObjectKind; readonly id: string; readonly ok: false; readonly step: "begin" | "finish"; readonly error: StableError };

export interface RetentionRunReport {
  readonly results: readonly RetentionRunResult[];
  readonly hasMore: boolean;
  readonly preview: boolean;
}

export interface RetentionRunOptions {
  readonly limit?: number;
}

function systemActor(): { kind: "system" } {
  return { kind: "system" };
}

/**
 * One scheduler pass (docs/lru-retention/lru-retention-proposal.md).
 *
 * Order: retry pending archives, then explicit deadlines, then alternate
 * cold dumps and PDBs within the remaining batch budget. A preview mode
 * never begins an automatic archive; deadline processing and recovery of
 * committed intents run in every mode.
 */
export function runRetention(engine: DumpLedgerEngine, at?: string, options: RetentionRunOptions = {}): RetentionRunReport {
  const limit = options.limit ?? 32;
  if (!Number.isSafeInteger(limit) || limit <= 0) throw new RangeError("retention limit must be a positive safe integer");
  const results: RetentionRunResult[] = [];
  const settings = engine.retentionSettings();
  const now = at ?? timestampNow(engine);

  const seen = new Set<string>();
  const pending = engine.pendingArchiveCompletion();
  for (const dumpId of pending.dumps) {
    if (results.length >= limit) break;
    seen.add(dumpId);
    results.push(finishDump(engine, dumpId));
  }
  for (const artifactId of pending.symbols) {
    if (results.length >= limit) break;
    seen.add(artifactId);
    results.push(finishSymbol(engine, artifactId));
  }

  const due = engine.dueForDeadlineArchive(now);
  for (const dumpId of due) {
    if (results.length >= limit) break;
    if (seen.has(dumpId) || engine.hasActiveReader(dumpId)) continue;
    seen.add(dumpId);
    results.push(archiveDump(engine, dumpId, "deadline"));
  }

  const dumpPreview = settings.dumpMode === "preview";
  const pdbPreview = settings.pdbMode === "preview";
  const dumpEnforce = settings.dumpMode === "enforce";
  const pdbEnforce = settings.pdbMode === "enforce";

  let turn = loadTurn(engine);
  let skippedForBudget = false;
  while (results.length < limit) {
    const remaining = limit - results.length;
    if (!dumpEnforce && !pdbEnforce) break;
    let progressed = false;
    if ((turn === "dump" && dumpEnforce) || (turn === "pdb" && !pdbEnforce && dumpEnforce)) {
      const claimed = claimColdDumps(engine, now, remaining, results, seen);
      progressed = claimed.progressed;
      skippedForBudget = skippedForBudget || claimed.hasMore;
      turn = "pdb";
    } else if (pdbEnforce) {
      const claimed = claimColdPdbs(engine, now, remaining, results, seen);
      progressed = claimed.progressed;
      skippedForBudget = skippedForBudget || claimed.hasMore;
      turn = "dump";
    } else {
      turn = turn === "dump" ? "pdb" : "dump";
    }
    if (!progressed && !dumpEnforce) break;
    if (!progressed && !pdbEnforce && turn === "pdb") break;
    if (!progressed && dumpEnforce && pdbEnforce) {
      // Both kinds were empty or skipped this cycle.
      const moreDumps = dumpEnforce && engine.coldDumpCandidates(now, 1).length > 0;
      const morePdbs = pdbEnforce && engine.coldPdbCandidates(now, 1).length > 0;
      if (!moreDumps && !morePdbs) break;
      if (results.length === 0 || (!moreDumps && turn === "dump") || (!morePdbs && turn === "pdb")) break;
    }
    if (!progressed) break;
  }

  const pendingAfter = engine.pendingArchiveCompletion();
  const hasMore = skippedForBudget
    || results.some(result => !result.ok)
    || pendingAfter.dumps.length > 0
    || pendingAfter.symbols.length > 0
    || engine.dueForDeadlineArchive(now).length > 0
    || (dumpEnforce && engine.coldDumpCandidates(now, 1).length > 0)
    || (pdbEnforce && engine.coldPdbCandidates(now, 1).length > 0);

  engine.recordRetentionPass({
    preview: dumpPreview || pdbPreview,
    dumpMode: settings.dumpMode,
    pdbMode: settings.pdbMode,
    resultCount: results.length,
    hasMore,
    nextTurn: turn,
    deadlineDue: due.length,
  });

  return { results, hasMore, preview: false };
}

function claimColdDumps(engine: DumpLedgerEngine, now: string, remaining: number, results: RetentionRunResult[], seen: Set<string>): { progressed: boolean; hasMore: boolean } {
  const candidates = engine.coldDumpCandidates(now, remaining + 8);
  let progressed = false;
  let consumed = 0;
  for (const dumpId of candidates) {
    if (consumed >= remaining) return { progressed, hasMore: true };
    if (seen.has(dumpId) || engine.hasActiveReader(dumpId)) continue;
    seen.add(dumpId);
    const result = archiveDump(engine, dumpId, "lru");
    results.push(result);
    consumed += 1;
    progressed = true;
  }
  return { progressed, hasMore: candidates.length > consumed };
}

function claimColdPdbs(engine: DumpLedgerEngine, now: string, remaining: number, results: RetentionRunResult[], seen: Set<string>): { progressed: boolean; hasMore: boolean } {
  const candidates = engine.coldPdbCandidates(now, remaining + 8);
  let progressed = false;
  let consumed = 0;
  let pinned = 0;
  for (const artifactId of candidates) {
    if (consumed >= remaining) return { progressed, hasMore: true };
    if (seen.has(artifactId) || engine.hasActiveReader(artifactId)) continue;
    const artifact = engine.findSymbolArtifactById(artifactId);
    if (artifact !== undefined && artifact.debugFile !== null && artifact.debugId !== null && engine.warmReferenceCount(artifact.debugFile, artifact.debugId, now) > 0) {
      seen.add(artifactId);
      pinned += 1;
      continue;
    }
    seen.add(artifactId);
    const result = archiveSymbol(engine, artifactId, "lru");
    results.push(result);
    consumed += 1;
    progressed = true;
  }
  return { progressed, hasMore: candidates.length > consumed + pinned };
}

function archiveDump(engine: DumpLedgerEngine, dumpId: DumpId, trigger: "deadline" | "lru"): RetentionRunResult {
  const begun = engine.executeInteractive({ type: "BeginArchive", dumpId, trigger }, systemActor());
  if (!begun.ok) return { kind: "dump", id: dumpId, ok: false, step: "begin", error: begun.error };
  return finishDump(engine, dumpId);
}

function finishDump(engine: DumpLedgerEngine, dumpId: DumpId): RetentionRunResult {
  try {
    const finished = engine.executeInteractive({ type: "FinishArchive", dumpId }, systemActor());
    if (!finished.ok) {
      engine.scheduleArchiveRetry("dump", dumpId);
      return { kind: "dump", id: dumpId, ok: false, step: "finish", error: finished.error };
    }
    return { kind: "dump", id: dumpId, ok: true, phase: "archived" };
  } catch (error) {
    if (error instanceof SimulatedCrash) {
      engine.scheduleArchiveRetry("dump", dumpId);
      return { kind: "dump", id: dumpId, ok: false, step: "finish", error: { code: "integrity_failure", message: error.message } };
    }
    throw error;
  }
}

function archiveSymbol(engine: DumpLedgerEngine, artifactId: SymbolArtifactId, trigger: "lru" | "operator"): RetentionRunResult {
  const begun = engine.executeInteractive({ type: "BeginSymbolArchive", artifactId, trigger }, systemActor());
  if (!begun.ok) return { kind: "pdb", id: artifactId, ok: false, step: "begin", error: begun.error };
  return finishSymbol(engine, artifactId);
}

function finishSymbol(engine: DumpLedgerEngine, artifactId: SymbolArtifactId): RetentionRunResult {
  try {
    const finished = engine.executeInteractive({ type: "FinishSymbolArchive", artifactId }, systemActor());
    if (!finished.ok) {
      engine.scheduleArchiveRetry("pdb", artifactId);
      return { kind: "pdb", id: artifactId, ok: false, step: "finish", error: finished.error };
    }
    const current = engine.findSymbolArtifactById(artifactId);
    const phase = current?.servingState === "live" ? "cancelled" as const : current?.servingState === "archiving" ? "archiving" as const : "archived" as const;
    return { kind: "pdb", id: artifactId, ok: true, phase };
  } catch (error) {
    if (error instanceof SimulatedCrash) {
      engine.scheduleArchiveRetry("pdb", artifactId);
      return { kind: "pdb", id: artifactId, ok: false, step: "finish", error: { code: "integrity_failure", message: error.message } };
    }
    throw error;
  }
}

function loadTurn(engine: DumpLedgerEngine): "dump" | "pdb" {
  const pass = engine.loadRetentionPass();
  const turn = pass?.report.nextTurn;
  return turn === "pdb" || turn === "dump" ? turn : "dump";
}

function timestampNow(engine: DumpLedgerEngine): string {
  const inventory = engine.backupInventory();
  return inventory.generatedAt;
}
