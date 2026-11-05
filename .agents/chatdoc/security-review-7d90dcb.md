# Security review — multi-user authentication changes

Date: 2026-11-05

Reviewed revision: `7d90dcbd4a24c92696c5cbac2ec49873973d6a97`

Scope: identity bootstrap and recovery, password handling, sessions, RBAC,
user-administration APIs, CSRF/origin checks, bearer precedence, actor
attribution, and export separation. Source code was not changed during the
review.

## Finding 1 — Medium: deleting `auth.sqlite` resurrects the legacy root password

**Affected code:** `src/auth/bootstrap.ts:39-68`, with the bootstrap marker in
`src/auth/sqlite-user-directory.ts:123-169`.

`initializeIdentity` imports `DUMP_LEDGER_OPERATOR_PASSWORD_HASH` whenever the
current authentication database has no users and no root marker. Both the user
rows and `initial_root_created_at` marker live in `auth.sqlite`, so deleting or
losing that file erases all evidence that the one-time legacy import already
happened. If the legacy environment variable remains configured, the next
startup creates a fresh root with the old password instead of failing closed
and requiring offline recovery.

This remains true after an administrator has changed root's password.

### Reproduction

A local probe using dummy credentials performed these steps:

1. Initialize identity over existing domain history with a legacy hash.
2. Change root to a new password.
3. Delete `auth.sqlite`.
4. Restart with the same legacy environment variable and domain history.
5. Attempt both logins.

Observed result:

```json
{"oldPasswordAccepted":true,"newPasswordAccepted":false}
```

This contradicts the intended property that the legacy variable is only a
one-time upgrade input and cannot recreate root after migration.

### Deployment relevance

The win10 deployment currently still has
`DUMP_LEDGER_OPERATOR_PASSWORD_HASH` configured. Its live `auth.sqlite` is
present and healthy, so this is not an active authentication bypass today.
It becomes exploitable after identity-database deletion/loss, or during an
incomplete restore, for anyone who knows the former operator password.

The prerequisite is host-side deletion/loss or an operational restore mistake,
not an unauthenticated remote request. That limits severity to Medium.

### Remediation

**Immediate deployment action:** remove
`DUMP_LEDGER_OPERATOR_PASSWORD_HASH` from the win10 runtime environment now
that the new root login has been verified. No password value needs to be
printed or copied to perform that removal.

**Code fix:** make legacy import an explicit one-time migration action, not a
default startup branch that can recur. For example, require an explicit
`DUMP_LEDGER_IMPORT_LEGACY_OPERATOR=true` for the initial import and otherwise
fail closed when domain history exists without identity state. Persisting
migration evidence only inside the disposable identity database is insufficient
for this case.

Add a regression shaped exactly like the reproduction above and assert that
startup refuses legacy re-import after identity-database loss.

## Additional hardening observations

These are not classified as independently exploitable vulnerabilities:

- A complete disaster-recovery procedure must preserve both `ledger.sqlite`
  and `auth.sqlite`. Transfer bundles intentionally exclude identity data, so
  they are not complete account-recovery backups. Incomplete restoration also
  activates Finding 1 when the legacy variable remains configured.
- Expired sessions remain in the in-memory session map until their own token
  is presented again (`src/auth/sessions.ts:445-465`). Periodic cleanup or a
  per-user/session cap would reduce long-lived memory growth; current login
  rate limits make this a low-severity availability concern.
- Administrative password resets, role changes, and user creation require an
  admin session and CSRF evidence but no recent-password step-up. Consider
  recent authentication for these high-impact operations as defense in depth.

## Areas reviewed without a confirmed bypass

- Route permission coverage for admin, analyst, and viewer roles.
- Viewer raw-dump denial and analyst admin-only route denial.
- CSRF, Origin, and Fetch Metadata checks on browser mutations and setup.
- Pinned bearer precedence on analyzer, symbol-ingest, and webhook-admin routes.
- Setup-token entropy, one-time setup arbitration, and setup replay rejection.
- Disabled-user and `authzVersion` session invalidation.
- Last-enabled-admin protection.
- Separation of password hashes, setup tokens, and session tokens from export
  bundles.
- Actor attribution for interactive and import mutations.

Focused verification during this review passed:

```text
dist/test/integration/http-auth-multiuser.test.js
dist/test/integration/http-transfer-routes.test.js
dist/test/unit/auth-directory.test.js
dist/test/unit/auth-sessions.test.js
```

Those passing tests do not cover the legacy-reimport scenario in Finding 1.

## Resolution — 2026-11-05

Finding 1 is fixed in the working tree:

- `InitializeIdentityOptions.allowLegacyImport` must now be explicitly true
  before a legacy hash can be imported. `src/main.ts` derives it only from
  `DUMP_LEDGER_IMPORT_LEGACY_OPERATOR=true`.
- A legacy hash without that explicit flag fails closed. The flag without a
  source hash is also rejected.
- The regression reproduces legacy import, root password change, and
  `auth.sqlite` deletion, then verifies that startup refuses silent
  re-import. Existing upgrade tests explicitly authorize their one-time
  migration.
- README and the multi-user design/task plan now document the explicit flag
  and removal of both legacy variables after verifying the upgraded login.
- Backend typecheck passed, and the complete unit/integration tier passed
  **350 tests with zero failures**.

The live win10 runtime was also remediated without printing credentials:
`DUMP_LEDGER_OPERATOR_PASSWORD_HASH` was removed from `.env` using an atomic
replacement, a backup was retained, the variable's absence was verified, and
the backend remained healthy.

The reviewed source patch was subsequently applied to win10 and rebuilt. An
isolated probe against the deployed JavaScript confirmed
`failClosedAfterIdentityLoss: true`. The patched backend runs as PID 11852,
direct and TLS-proxy health checks pass, root login succeeds with the current
password, the admin users route returns 200, and the live ledger has schema 11,
integrity `ok`, and zero foreign-key violations. Legitimate activity after the
original backup increased domain counts; it was not misreported as migration
data loss. The source fix remains uncommitted locally and on win10.
