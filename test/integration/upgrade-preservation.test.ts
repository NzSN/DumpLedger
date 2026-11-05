import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { test } from "node:test";

import BetterSqlite3 from "better-sqlite3";
import {
  decodeGrantQuotaResponse,
  decodeSessionResponse,
  GRANT_QUOTA_PATH,
  X_UPLOAD_GRANT_HEADER,
} from "@dump-ledger/http-contracts";
import { initializeIdentity } from "../../src/auth/bootstrap.js";
import { hashOperatorPassword } from "../../src/auth/passwords.js";
import { openUserDirectory } from "../../src/auth/sqlite-user-directory.js";
import { createDumpLedgerEngine, DeterministicClock, DeterministicEntropy, DeterministicIds } from "../../src/engine/dump-ledger-engine.js";
import { EngineHttpApplication } from "../../src/http/application.js";
import { buildHttpServer } from "../../src/http/server.js";
import { EngineUploadLifecycle, EngineUploadPostProcessor, VaultUploadSink } from "../../src/intake/intake-facade.js";
import { FilesystemVault } from "../../src/vault/filesystem-vault.js";

const LEGACY_PASSWORD = "legacy-operator-12";
const FIXED_NOW = "2026-09-04T12:00:00.000Z";
const DUMP_BYTES = Uint8Array.of(1, 2, 3, 4);

function dumpSha256(): string {
  return createHash("sha256").update(DUMP_BYTES).digest("hex");
}

function walkFileHashes(root: string): Record<string, string> {
  const hashes: Record<string, string> = {};
  const visit = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const full = join(directory, entry.name);
      if (entry.isDirectory()) {
        visit(full);
        continue;
      }
      if (!entry.isFile()) continue;
      hashes[relative(root, full)] = createHash("sha256").update(readFileSync(full)).digest("hex");
    }
  };
  visit(root);
  return hashes;
}

function logicalLedger(databasePath: string): { schema: unknown; rows: Record<string, unknown[]> } {
  const db = new BetterSqlite3(databasePath, { readonly: true, fileMustExist: true });
  try {
    const schema = db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name").all();
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all() as readonly { name: string }[];
    const rows: Record<string, unknown[]> = {};
    for (const table of tables) {
      rows[table.name] = db.prepare(`SELECT * FROM "${table.name.replaceAll('"', '""')}"`).all();
    }
    return { schema, rows };
  } finally {
    db.close();
  }
}

test("populated pre-upgrade ledger is preserved and root logs in without setup", async t => {
  const dataRoot = mkdtempSync(join(tmpdir(), "dl-upgrade-"));
  t.after(() => rmSync(dataRoot, { recursive: true, force: true }));
  const vaultRoot = join(dataRoot, "vault");
  const ledgerPath = join(dataRoot, "ledger.sqlite");
  const vault = new FilesystemVault(vaultRoot);
  const engineOptions = {
    databasePath: ledgerPath,
    vault,
    inspection: { inspect: () => ({ ok: true as const, coverage: "partial" as const, facts: {} }) },
    grantSecretKey: Buffer.alloc(32, 0x5a),
    clock: new DeterministicClock(FIXED_NOW),
    entropy: new DeterministicEntropy([
      "g".repeat(44),
      "h".repeat(44),
      "i".repeat(44),
      "j".repeat(44),
    ]),
    ids: new DeterministicIds(),
  };
  let engine = createDumpLedgerEngine(engineOptions);
  const customer = engine.execute({ type: "CreateCustomer", displayName: "Acme" });
  assert.ok(customer.ok && customer.customerId);
  const supportCase = engine.execute({ type: "CreateCase", customerId: customer.customerId, title: "Crash" });
  assert.ok(supportCase.ok && supportCase.caseId);
  const dumpGrant = engine.execute({
    type: "IssueGrant",
    caseId: supportCase.caseId,
    expiresAt: "2026-09-05T00:00:00.000Z",
    maxBytes: 16n,
  });
  assert.ok(dumpGrant.ok && dumpGrant.grantSecret);
  const outstanding = engine.execute({
    type: "IssueGrant",
    caseId: supportCase.caseId,
    expiresAt: "2026-09-05T00:00:00.000Z",
    maxBytes: 16n,
  });
  assert.ok(outstanding.ok && outstanding.grantSecret);
  const terminal = engine.execute({
    type: "IssueGrant",
    caseId: supportCase.caseId,
    expiresAt: "2026-09-05T00:00:00.000Z",
    maxBytes: 16n,
  });
  assert.ok(terminal.ok && terminal.grantId && terminal.grantSecret);
  assert.ok(engine.execute({ type: "RevokeGrant", grantId: terminal.grantId }).ok);

  const begun = engine.execute({
    type: "BeginUpload",
    grantSecret: dumpGrant.grantSecret,
    originalName: "x.dmp",
  });
  assert.ok(begun.ok && begun.dumpId);
  vault.append(begun.dumpId, DUMP_BYTES);
  vault.syncAndClose(begun.dumpId);
  assert.ok(engine.execute({ type: "SealUpload", dumpId: begun.dumpId, byteSize: 4n, sha256: dumpSha256() }).ok);
  assert.ok(engine.execute({ type: "PromoteObject", dumpId: begun.dumpId }).ok);
  assert.ok(engine.execute({ type: "MarkQuarantined", dumpId: begun.dumpId }).ok);
  assert.ok(engine.execute({ type: "AcceptDump", dumpId: begun.dumpId }).ok);

  const dumpObject = join(vault.vaultRoot, begun.dumpId, "original.dmp");
  assert.equal(statSync(dumpObject).isFile(), true);
  const hadHistory = engine.hasDomainHistory();
  assert.equal(hadHistory, true);
  engine.close();

  const beforeLogical = logicalLedger(ledgerPath);
  const beforeVault = walkFileHashes(vaultRoot);

  const hash = await hashOperatorPassword(LEGACY_PASSWORD);
  const identity = initializeIdentity({
    dataRoot,
    legacyPasswordHash: hash,
    allowLegacyImport: true,
    setupToken: undefined,
    probe: { hasDomainHistory: () => hadHistory },
    interactiveTerminal: false,
    secureCookies: false,
    directory: openUserDirectory(join(dataRoot, "auth.sqlite")),
  });
  assert.equal(identity.mode, "ready");

  const afterInitLogical = logicalLedger(ledgerPath);
  const afterInitVault = walkFileHashes(vaultRoot);
  assert.deepEqual(afterInitLogical, beforeLogical);
  assert.deepEqual(afterInitVault, beforeVault);

  engine = createDumpLedgerEngine(engineOptions);
  const after = engine.snapshot();
  assert.equal(after.customers.length, 1);
  assert.equal(after.cases.length, 1);
  assert.equal(after.dumps.length, 1);
  assert.equal(after.dumps[0]?.phase, "available");
  assert.deepEqual(logicalLedger(ledgerPath), beforeLogical);
  assert.deepEqual(walkFileHashes(vaultRoot), beforeVault);

  const server = buildHttpServer({
    application: new EngineHttpApplication(engine, vault),
    sessions: identity.sessions,
    uploadLifecycle: new EngineUploadLifecycle(engine),
    uploadSink: new VaultUploadSink(vault),
    uploadPostProcessor: new EngineUploadPostProcessor(engine),
    now: () => Date.parse(FIXED_NOW),
  });
  t.after(() => {
    void server.close();
    engine.close();
    identity.directory.close();
  });

  const setup = await server.inject({ method: "GET", url: "/api/v1/setup" });
  assert.deepEqual(setup.json(), { required: false });
  const login = await server.inject({
    method: "POST",
    url: "/api/v1/session",
    headers: { "content-type": "application/json" },
    payload: JSON.stringify({ username: "root", password: LEGACY_PASSWORD }),
  });
  assert.equal(login.statusCode, 200);
  const session = decodeSessionResponse(login.json(), "$");
  assert.equal(session.authenticated, true);
  assert.equal(session.user?.username, "root");
  const setCookie = login.headers["set-cookie"];
  const cookie = (Array.isArray(setCookie) ? setCookie[0] : setCookie)?.split(";", 1)[0];
  assert.ok(cookie);

  const download = await server.inject({
    method: "GET",
    url: `/api/v1/dumps/${begun.dumpId}/content`,
    headers: { cookie },
  });
  assert.equal(download.statusCode, 200);
  assert.deepEqual(Buffer.from(download.rawPayload), Buffer.from(DUMP_BYTES));

  const outstandingQuota = await server.inject({
    method: "GET",
    url: GRANT_QUOTA_PATH,
    headers: { [X_UPLOAD_GRANT_HEADER]: outstanding.grantSecret },
  });
  assert.equal(outstandingQuota.statusCode, 200);
  const quota = decodeGrantQuotaResponse(outstandingQuota.json(), "$");
  assert.equal(quota.maxBytes, 16n);
  assert.equal(quota.uploadsUsed, 0);

  const terminalQuota = await server.inject({
    method: "GET",
    url: GRANT_QUOTA_PATH,
    headers: { [X_UPLOAD_GRANT_HEADER]: terminal.grantSecret },
  });
  assert.equal(terminalQuota.statusCode, 404);
});
