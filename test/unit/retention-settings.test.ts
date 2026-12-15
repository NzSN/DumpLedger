import assert from "node:assert/strict";
import { test } from "node:test";
import { isColdAt, maxTimestamp, parseLruWindowDays, retentionSettingsFromEnvironment } from "../../src/domain/retention.js";

test("LRU settings default to off with 30/90 day windows", () => {
  assert.deepEqual(retentionSettingsFromEnvironment({}), {
    dumpMode: "off",
    pdbMode: "off",
    dumpWindowDays: 30,
    pdbWindowDays: 90,
  });
});

test("LRU settings reject unknown modes and windows outside 1..3650", () => {
  assert.throws(() => retentionSettingsFromEnvironment({ DUMP_LEDGER_DUMP_LRU_MODE: "on" }), /DUMP_LEDGER_DUMP_LRU_MODE/);
  assert.throws(() => retentionSettingsFromEnvironment({ DUMP_LEDGER_DUMP_LRU_DAYS: "0" }), /DUMP_LEDGER_DUMP_LRU_DAYS/);
  assert.throws(() => retentionSettingsFromEnvironment({ DUMP_LEDGER_PDB_LRU_DAYS: "3651" }), /DUMP_LEDGER_PDB_LRU_DAYS/);
  assert.throws(() => parseLruWindowDays(1.5, "days"));
  assert.deepEqual(retentionSettingsFromEnvironment({
    DUMP_LEDGER_DUMP_LRU_MODE: "preview",
    DUMP_LEDGER_PDB_LRU_MODE: "enforce",
    DUMP_LEDGER_DUMP_LRU_DAYS: "14",
    DUMP_LEDGER_PDB_LRU_DAYS: "3650",
  }), { dumpMode: "preview", pdbMode: "enforce", dumpWindowDays: 14, pdbWindowDays: 3650 });
});

test("cold is true at the first instant last-use plus the window is due", () => {
  const last = "2026-09-04T00:00:00.000Z";
  assert.equal(isColdAt(last, 30, "2026-10-03T23:59:59.999Z"), false);
  assert.equal(isColdAt(last, 30, "2026-10-04T00:00:00.000Z"), true);
  assert.equal(maxTimestamp("2026-09-05T00:00:00.000Z", "2026-09-04T00:00:00.000Z"), "2026-09-05T00:00:00.000Z");
});
