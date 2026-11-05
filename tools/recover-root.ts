import { stdin, stdout } from "node:process";
import { resolve } from "node:path";

import { readConfirmedHiddenPassword } from "../src/auth/hidden-password.js";
import { hashNewPassword, validateNewPassword } from "../src/auth/passwords.js";
import { newAuthId } from "../src/auth/sessions.js";
import { openUserDirectory } from "../src/auth/sqlite-user-directory.js";

/**
 * Offline root recovery. The service must be stopped. The new password is read
 * from the terminal and is never accepted as a command-line argument.
 */
async function main(): Promise<void> {
  if (!stdin.isTTY || !stdout.isTTY) {
    throw new Error("root recovery requires an interactive terminal");
  }
  const dataRoot = resolve(process.env.DUMP_LEDGER_DATA_DIR ?? "data");
  const directory = openUserDirectory(`${dataRoot}/auth.sqlite`);
  try {
    const password = await readConfirmedHiddenPassword({
      prompt: "New root password: ",
      confirmPrompt: "Confirm root password: ",
      mismatchMessage: "passwords did not match",
    });
    if (!validateNewPassword(password)) throw new Error("password does not meet policy");
    const passwordHash = await hashNewPassword(password);
    const now = new Date().toISOString();
    const existing = directory.findByUsername("root");
    if (existing === undefined) {
      const inserted = directory.tryInsertInitialRoot({
        userId: newAuthId("user"),
        displayName: "root",
        passwordHash,
        mustChangePassword: false,
        now,
      });
      if (!inserted && directory.findByUsername("root") === undefined) {
        throw new Error("root recovery could not create the root user");
      }
    } else {
      const updated = directory.setPassword(existing.userId, passwordHash, {
        mustChangePassword: false,
        revokeAuthz: true,
        now,
      });
      if (!updated.ok) throw new Error("root recovery could not reset the root user");
      if (!existing.enabled || existing.role !== "admin") {
        const restored = directory.updateUser(existing.userId, { role: "admin", enabled: true }, now);
        if (!restored.ok) throw new Error("root recovery could not restore the root administrator");
      }
    }
    const root = directory.findByUsername("root");
    directory.recordSecurityEvent({
      action: "root_recovery",
      outcome: "success",
      ...(root === undefined ? {} : { targetUserId: root.userId }),
      now,
    });
    stdout.write("Root administrator is ready. Restart DumpLedger and sign in as root.\n");
  } finally {
    directory.close();
  }
}

main().catch(error => {
  process.stderr.write(`Root recovery failed: ${error instanceof Error ? error.message : "unknown error"}\n`);
  process.exitCode = 1;
});
