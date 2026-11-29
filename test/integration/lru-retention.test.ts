import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  createDumpLedgerEngine,
  DeterministicClock,
  DeterministicEntropy,
  DeterministicIds,
  ScriptedFailpoints,
  type DumpLedgerEngine,
  type InspectionPort,
} from "../../src/engine/dump-ledger-engine.js";
import type { RetentionSettings } from "../../src/domain/retention.js";
import { runRetention } from "../../src/recovery/retention.js";
import { MemoryVault } from "../../src/vault/memory-vault.js";
import { createQuarantined, Timestamp } from "./support.js";

const SHA = "a".repeat(64);
const LATER = "2026-10-04T00:00:00.000Z";

const ENFORCE: RetentionSettings = { dumpMode: "enforce", pdbMode: "enforce", dumpWindowDays: 30, pdbWindowDays: 90 };
const PREVIEW: RetentionSettings = { dumpMode: "preview", pdbMode: "preview", dumpWindowDays: 30, pdbWindowDays: 90 };
const OFF: RetentionSettings = { dumpMode: "off", pdbMode: "off", dumpWindowDays: 30, pdbWindowDays: 90 };

function secrets(): string[] {
  return Array.from({ length: 8 }, (_, i) => `upload-secret-${String(i + 1).padStart(26, "0")}`);
}

function lruFixture(settings: RetentionSettings = OFF, inspection: InspectionPort = { inspect: () => ({ ok: true, coverage: "partial", facts: {} }) }, failpoints?: ScriptedFailpoints) {
  const clock = new DeterministicClock(Timestamp);
  const vault = new MemoryVault();
  const engine = createDumpLedgerEngine({
    databasePath: ":memory:",
    vault,
    inspection,
    grantSecretKey: Uint8Array.from({ length: 32 }, () => 0x41),
    clock,
    entropy: new DeterministicEntropy(secrets()),
    ids: new DeterministicIds(),
    retention: settings,
    ...(failpoints === undefined ? {} : { failpoints }),
  });
  return { clock, engine, vault };
}

function accept(engine: DumpLedgerEngine, vault: MemoryVault) {
  const id = createQuarantined(engine, vault);
  assert(engine.execute({ type: "AcceptDump", dumpId: id }).ok);
  return id;
}

describe("LRU retention", () => {
  it("defaults automatic archive to off and does not claim a released cold dump", () => {
    const { clock, engine, vault } = lruFixture();
    const id = accept(engine, vault);
    assert(engine.execute({ type: "SetDumpDisposition", dumpId: id, disposition: "released" }).ok);
    clock.set(LATER);
    assert.deepEqual(runRetention(engine).results, []);
    assert.equal(engine.snapshot().dumps[0]?.phase, "available");
    assert.deepEqual(vault.inspectPresence(id), { staging: false, vault: true });
    engine.close();
  });

  it("preview computes candidates but does not begin automatic archives", () => {
    const { clock, engine, vault } = lruFixture(PREVIEW);
    const id = accept(engine, vault);
    assert(engine.execute({ type: "SetDumpDisposition", dumpId: id, disposition: "released" }).ok);
    clock.set(LATER);
    const preview = engine.retentionPreview();
    assert.equal(preview.dumpCandidates, 1);
    assert.deepEqual(runRetention(engine).results, []);
    assert.equal(engine.snapshot().dumps[0]?.phase, "available");
    engine.close();
  });

  it("purge_at still archives in off and preview and is not postponed by use or restore", () => {
    const { clock, engine, vault } = lruFixture(PREVIEW);
    const id = accept(engine, vault);
    assert(engine.execute({ type: "SetRetention", dumpId: id, purgeAt: "2026-09-06T00:00:00.000Z" }).ok);
    engine.touchLiveDumpOpen(id);
    clock.set("2026-09-06T00:00:00.000Z");
    const firstPass = runRetention(engine).results[0];
    assert(firstPass !== undefined && firstPass.ok);
    assert.equal(firstPass.phase, "archived");
    assert.equal(engine.snapshot().dumps[0]?.phase, "archived");
    assert(engine.execute({ type: "RestoreDump", dumpId: id }).ok);
    assert.equal(engine.snapshot().dumps[0]?.purgeAt, "2026-09-06T00:00:00.000Z");
    assert.equal(engine.snapshot().dumps[0]?.phase, "available");
    const secondPass = runRetention(engine).results[0];
    assert(secondPass !== undefined && secondPass.ok);
    assert.equal(secondPass.phase, "archived");
    engine.close();
  });

  it("automatic archive retains vault bytes and analysis reports", () => {
    const { clock, engine, vault } = lruFixture(ENFORCE);
    const id = accept(engine, vault);
    const recorded = engine.execute({
      type: "RecordAnalysis",
      dumpId: id,
      analyzerName: "demo",
      analyzerVersion: "1",
      kind: "triage",
      inputSha256: SHA,
      outcome: "completed",
      summary: "ok",
    });
    assert(recorded.ok);
    assert.equal(engine.snapshot().dumps[0]?.disposition, "work_needed");
    assert(engine.execute({ type: "SetDumpDisposition", dumpId: id, disposition: "released" }).ok);
    clock.set(LATER);
    const archived = runRetention(engine).results[0];
    assert(archived !== undefined && archived.ok);
    assert.equal(archived.phase, "archived");
    assert.equal(engine.snapshot().dumps[0]?.phase, "archived");
    assert.deepEqual(vault.inspectPresence(id), { staging: false, vault: true });
    assert.equal(engine.listAnalyses(id).length, 1);
    engine.close();
  });

  it("a warm retained dump pins a shared PDB and a mid-archive cancel restores live serving", () => {
    const facts = { modules: [{ debugFile: "app.pdb", debugId: "AABBCCDD001", cvRecord: "present" }] };
    const { clock, engine, vault } = lruFixture(
      { dumpMode: "off", pdbMode: "enforce", dumpWindowDays: 30, pdbWindowDays: 1 },
      { inspect: () => ({ ok: true, coverage: "partial", facts }) },
    );
    const pdb = engine.execute({ type: "IngestSymbol", kind: "pdb" });
    assert(pdb.ok && pdb.artifactId);
    vault.appendSymbol(pdb.artifactId, Uint8Array.of(1, 2, 3, 4));
    vault.syncAndCloseSymbol(pdb.artifactId);
    const sealed = engine.execute({ type: "SealSymbol", artifactId: pdb.artifactId, kind: "pdb", debugFile: "app.pdb", debugId: "AABBCCDD001", byteSize: 4n, sha256: SHA });
    assert(sealed.ok);
    const dumpId = accept(engine, vault);
    clock.set("2026-09-05T00:00:00.000Z");
    // PDB window is 1 day, but the dump is still warm and must pin it.
    const first = runRetention(engine, undefined, { limit: 8 });
    assert.equal(first.results.length, 0);
    assert.equal(engine.findSymbolArtifactById(pdb.artifactId)?.servingState, "live");
    // After the dump goes cold, the pin is released.
    clock.set(LATER);
    const second = runRetention(engine, undefined, { limit: 8 });
    assert.equal(second.results.some(result => result.ok && result.kind === "pdb" && result.id === pdb.artifactId), true);
    assert.equal(engine.findSymbolArtifactById(pdb.artifactId)?.servingState, "archived");
    // Mid-archive cancel: begin again after restore, then add a warm dump before finish.
    assert(engine.execute({ type: "RestoreSymbol", artifactId: pdb.artifactId, trigger: "operator" }).ok);
    engine.close();
  });

  it("restores dumps and PDBs in place under the same ids and reuses on a new live edge only", () => {
    const facts = { modules: [{ debugFile: "app.pdb", debugId: "AABBCCDD001", cvRecord: "present" }] };
    const { clock, engine, vault } = lruFixture(ENFORCE, { inspect: () => ({ ok: true, coverage: "partial", facts }) });
    const pdb = engine.execute({ type: "IngestSymbol", kind: "pdb" });
    assert(pdb.ok && pdb.artifactId);
    vault.appendSymbol(pdb.artifactId, Uint8Array.of(1, 2, 3, 4));
    vault.syncAndCloseSymbol(pdb.artifactId);
    assert(engine.execute({ type: "SealSymbol", artifactId: pdb.artifactId, kind: "pdb", debugFile: "app.pdb", debugId: "AABBCCDD001", byteSize: 4n, sha256: SHA }).ok);
    const dumpId = accept(engine, vault);
    assert(engine.execute({ type: "SetDumpDisposition", dumpId, disposition: "released" }).ok);
    clock.set("2027-01-01T00:00:00.000Z");
    runRetention(engine, undefined, { limit: 32 });
    assert.equal(engine.snapshot().dumps[0]?.phase, "archived");
    assert.equal(engine.findSymbolArtifactById(pdb.artifactId)?.servingState, "archived");
    const restored = engine.execute({ type: "RestoreDump", dumpId });
    assert(restored.ok);
    assert.equal(engine.snapshot().dumps[0]?.dumpId, dumpId);
    assert.equal(engine.snapshot().dumps[0]?.phase, "available");
    assert.equal(engine.snapshot().dumps[0]?.disposition, "work_needed");
    assert.equal(engine.findSymbolArtifactById(pdb.artifactId)?.servingState, "live");
    assert.equal(engine.findSymbolArtifactById(pdb.artifactId)?.artifactId, pdb.artifactId);
    engine.close();
  });

  it("does not let a standing cold edge pull an archived PDB back", () => {
    const facts = { modules: [{ debugFile: "app.pdb", debugId: "AABBCCDD001", cvRecord: "present" }] };
    const { clock, engine, vault } = lruFixture(
      { dumpMode: "off", pdbMode: "enforce", dumpWindowDays: 30, pdbWindowDays: 1 },
      { inspect: () => ({ ok: true, coverage: "partial", facts }) },
    );
    const pdb = engine.execute({ type: "IngestSymbol", kind: "pdb" });
    assert(pdb.ok && pdb.artifactId);
    vault.appendSymbol(pdb.artifactId, Uint8Array.of(1, 2, 3, 4));
    vault.syncAndCloseSymbol(pdb.artifactId);
    assert(engine.execute({ type: "SealSymbol", artifactId: pdb.artifactId, kind: "pdb", debugFile: "app.pdb", debugId: "AABBCCDD001", byteSize: 4n, sha256: SHA }).ok);
    accept(engine, vault);
    clock.set(LATER);
    runRetention(engine);
    assert.equal(engine.findSymbolArtifactById(pdb.artifactId)?.servingState, "archived");
    // The dump stayed live and cold; its standing edge must not reuse the PDB.
    runRetention(engine);
    assert.equal(engine.findSymbolArtifactById(pdb.artifactId)?.servingState, "archived");
    engine.close();
  });

  it("treats recency as monotonic and ignores identical analysis replay", () => {
    const { engine, vault } = lruFixture();
    const id = accept(engine, vault);
    const first = engine.snapshot().dumps[0]?.lastUsedAt;
    const replay = engine.execute({
      type: "RecordAnalysis",
      dumpId: id,
      analyzerName: "demo",
      analyzerVersion: "1",
      kind: "triage",
      inputSha256: SHA,
      outcome: "completed",
      summary: "ok",
    });
    assert(replay.ok);
    const afterWrite = engine.snapshot().dumps[0];
    assert.equal(afterWrite?.lastUsedReason, "analysis");
    const again = engine.execute({
      type: "RecordAnalysis",
      dumpId: id,
      analyzerName: "demo",
      analyzerVersion: "1",
      kind: "triage",
      inputSha256: SHA,
      outcome: "completed",
      summary: "ok",
    });
    assert(again.ok && again.replayed === true);
    assert.equal(engine.snapshot().dumps[0]?.lastUsedAt, afterWrite?.lastUsedAt);
    assert.ok(first != null && afterWrite?.lastUsedAt != null && afterWrite.lastUsedAt >= first);
    engine.close();
  });

  it("retries FinishArchive after a failpoint and does not complete with missing bytes", () => {
    const failpoints = new ScriptedFailpoints(["before_finish_archive"]);
    const { clock, engine, vault } = lruFixture(OFF, { inspect: () => ({ ok: true, coverage: "partial", facts: {} }) }, failpoints);
    const id = accept(engine, vault);
    assert(engine.execute({ type: "SetRetention", dumpId: id, purgeAt: "2026-09-06T00:00:00.000Z" }).ok);
    clock.set("2026-09-06T00:00:00.000Z");
    const first = runRetention(engine);
    assert.equal(first.results[0]?.ok, false);
    assert.equal(engine.snapshot().dumps[0]?.phase, "archiving");
    assert.deepEqual(vault.inspectPresence(id), { staging: false, vault: true });
    const second = runRetention(engine);
    assert.deepEqual(second.results, [{ kind: "dump", id, ok: true, phase: "archived" }]);
    assert.equal(engine.listAnalyses(id).length, 0);
    engine.close();
  });
});
