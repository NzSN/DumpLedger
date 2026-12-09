import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { configuredSecret, requiredConfiguredSecret } from "../../src/config/secrets.js";

describe("configured secrets", () => {
  it("retains direct environment-variable configuration", () => {
    assert.equal(configuredSecret("TEST_SECRET", { TEST_SECRET: "direct" }), "direct");
    assert.equal(configuredSecret("TEST_SECRET", {}), undefined);
  });

  it("reads and trims a mounted secret file", t => {
    const directory = mkdtempSync(join(tmpdir(), "dump-ledger-secret-"));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    const path = join(directory, "secret");
    writeFileSync(path, "mounted-secret\n", { mode: 0o600 });

    assert.equal(configuredSecret("TEST_SECRET", { TEST_SECRET_FILE: path }), "mounted-secret");
  });

  it("rejects ambiguous direct and file configuration", () => {
    assert.throws(
      () => configuredSecret("TEST_SECRET", { TEST_SECRET: "direct", TEST_SECRET_FILE: "/secret" }),
      /TEST_SECRET and TEST_SECRET_FILE are mutually exclusive/,
    );
  });

  it("rejects an empty mounted secret", t => {
    const directory = mkdtempSync(join(tmpdir(), "dump-ledger-secret-"));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    const path = join(directory, "secret");
    writeFileSync(path, "\n", { mode: 0o600 });

    assert.throws(() => configuredSecret("TEST_SECRET", { TEST_SECRET_FILE: path }), /must contain a nonempty secret/);
  });

  it("fails closed when a required secret is absent", () => {
    assert.throws(
      () => requiredConfiguredSecret("TEST_SECRET", {}),
      /TEST_SECRET is required \(set TEST_SECRET or TEST_SECRET_FILE\)/,
    );
  });
});
