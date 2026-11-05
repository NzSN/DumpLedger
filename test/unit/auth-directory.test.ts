import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { initializeIdentity } from "../../src/auth/bootstrap.js";
import { hashNewPassword, hashOperatorPassword } from "../../src/auth/passwords.js";
import { openUserDirectory } from "../../src/auth/sqlite-user-directory.js";
import { createDumpLedgerEngine } from "../../src/engine/dump-ledger-engine.js";
import { MemoryVault } from "../../src/vault/memory-vault.js";

test("auth schema is idempotent and stays out of the domain ledger", () => {
  const directory = openUserDirectory(":memory:");
  directory.close();
  const again = openUserDirectory(":memory:");
  assert.deepEqual(again.integrityCheck(), ["ok"]);
  again.close();
  const engine = createDumpLedgerEngine({
    databasePath: ":memory:",
    vault: new MemoryVault(),
    inspection: { inspect: () => ({ ok: true, coverage: "partial", facts: {} }) },
    grantSecretKey: Uint8Array.from({ length: 32 }, () => 7),
  });
  const names = engine.hasDomainHistory();
  assert.equal(names, false);
  engine.close();
});

test("legacy import is once and domain history without identity fails closed", async () => {
  const hash = await hashOperatorPassword("legacy-password-ok");
  const empty = initializeIdentity({
    dataRoot: mkdtempSync(join(tmpdir(), "dl-auth-")),
    legacyPasswordHash: hash,
    allowLegacyImport: true,
    setupToken: undefined,
    probe: { hasDomainHistory: () => false },
    interactiveTerminal: false,
    secureCookies: false,
    directory: openUserDirectory(":memory:"),
  });
  assert.equal(empty.mode, "ready");
  assert.equal(empty.directory.findByUsername("root")?.role, "admin");
  const again = initializeIdentity({
    dataRoot: "unused",
    legacyPasswordHash: "not-a-hash",
    setupToken: undefined,
    probe: { hasDomainHistory: () => true },
    interactiveTerminal: false,
    secureCookies: false,
    directory: empty.directory,
  });
  assert.equal(again.mode, "ready");
  assert.equal(again.directory.userCount(), 1);
  empty.directory.close();

  assert.throws(() => initializeIdentity({
    dataRoot: "unused",
    legacyPasswordHash: undefined,
    setupToken: undefined,
    probe: { hasDomainHistory: () => true },
    interactiveTerminal: false,
    secureCookies: false,
    directory: openUserDirectory(":memory:"),
  }), /offline root recovery/);
});

test("last enabled administrator cannot be disabled", async () => {
  const hash = await hashOperatorPassword("legacy-password-ok");
  const started = initializeIdentity({
    dataRoot: "unused",
    legacyPasswordHash: hash,
    allowLegacyImport: true,
    setupToken: undefined,
    probe: { hasDomainHistory: () => false },
    interactiveTerminal: false,
    secureCookies: false,
    directory: openUserDirectory(":memory:"),
  });
  const root = started.directory.findByUsername("root");
  assert.ok(root);
  const updated = started.directory.updateUser(root.userId, { enabled: false }, "2026-11-04T00:00:00.000Z");
  assert.equal(updated.ok, false);
  if (!updated.ok) assert.equal(updated.code, "last_admin");
  started.directory.close();
});

test("bumpAuthzVersion increments authz without touching password metadata", async () => {
  const hash = await hashOperatorPassword("legacy-password-ok");
  const started = initializeIdentity({
    dataRoot: "unused",
    legacyPasswordHash: hash,
    allowLegacyImport: true,
    setupToken: undefined,
    probe: { hasDomainHistory: () => false },
    interactiveTerminal: false,
    secureCookies: false,
    directory: openUserDirectory(":memory:"),
  });
  const root = started.directory.findByUsername("root");
  assert.ok(root);
  const bumped = started.directory.bumpAuthzVersion(root.userId, "2026-11-04T01:00:00.000Z");
  assert.equal(bumped.ok, true);
  if (!bumped.ok) return;
  assert.equal(bumped.value.authzVersion, root.authzVersion + 1);
  assert.equal(bumped.value.passwordHash, root.passwordHash);
  assert.equal(bumped.value.passwordChangedAt, root.passwordChangedAt);
  assert.equal(bumped.value.updatedAt, "2026-11-04T01:00:00.000Z");
  started.directory.close();
});

test("legacy hash cannot be silently re-imported after identity database loss", async () => {
  const dataRoot = mkdtempSync(join(tmpdir(), "dl-legacy-reimport-"));
  const oldPassword = "old-dummy-password";
  const legacyHash = await hashOperatorPassword(oldPassword);
  const probe = { hasDomainHistory: () => true };
  try {
    const first = initializeIdentity({
      dataRoot,
      legacyPasswordHash: legacyHash,
      allowLegacyImport: true,
      setupToken: undefined,
      probe,
      interactiveTerminal: false,
      secureCookies: false,
    });
    const root = first.directory.findByUsername("root");
    assert.ok(root);
    first.directory.setPassword(root.userId, await hashNewPassword("new-dummy-password"), {
      mustChangePassword: false,
      revokeAuthz: true,
      now: new Date().toISOString(),
    });
    first.directory.close();

    rmSync(join(dataRoot, "auth.sqlite"), { force: true });
    assert.throws(() => initializeIdentity({
      dataRoot,
      legacyPasswordHash: legacyHash,
      setupToken: undefined,
      probe,
      interactiveTerminal: false,
      secureCookies: false,
    }), /DUMP_LEDGER_IMPORT_LEGACY_OPERATOR=true/);
  } finally {
    rmSync(dataRoot, { recursive: true, force: true });
  }
});

test("explicit legacy import requires a legacy hash", () => {
  assert.throws(() => initializeIdentity({
    dataRoot: "unused",
    legacyPasswordHash: undefined,
    allowLegacyImport: true,
    setupToken: undefined,
    probe: { hasDomainHistory: () => false },
    interactiveTerminal: false,
    secureCookies: false,
    directory: openUserDirectory(":memory:"),
  }), /requires DUMP_LEDGER_OPERATOR_PASSWORD_HASH/);
});
