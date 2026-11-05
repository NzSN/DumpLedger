# Multi-user authentication implementation task plan

Status: delegated implementation plan. Base revision:
`b82e0ba62d5cf6ae2fb48de77201854e8f71d06b`.

The authoritative behavior is in
[multi-user-auth-design.md](multi-user-auth-design.md). This plan decomposes
that design; it does not loosen its security or data-preservation gates.

## Executor contract

- Work in the existing DumpLedger worktree. There are no parallel executors.
- Preserve both this plan and the design document. Record any necessary design
  discrepancy explicitly instead of silently changing scope.
- Do not commit, push, reset, clean, rebase, or otherwise mutate Git refs.
- Do not edit `src/generated/`, `model-interface/`, checked-in MBT traces, or
  generated lock/coverage artifacts. Do not regenerate traces.
- Do not add a new authentication, password-hashing, session, JWT, ORM, or
  database dependency. Use Node 24 built-ins, Better SQLite 3, and the existing
  application patterns.
- Do not change existing domain rows, grant semantics, vault paths, bearer-token
  scopes, or export formats merely to implement identity.
- Do not print or retain real secrets in test output, logs, fixtures, or the
  handoff report. Test credentials must be obvious deterministic dummy values.
- Use strict TypeScript, explicit `.js` relative imports, existing runtime
  contract decoders, and `node:test`/`node:assert/strict`.
- Install dependencies only with `pnpm install --frozen-lockfile` if needed.
  Do not update `pnpm-lock.yaml`.
- Edit first, then run focused tests. Do not spend the implementation turn on
  another architecture proposal.

## Dependency graph

```text
T1 identity storage
   -> T2 bootstrap and password policy
      -> T3 sessions and HTTP contracts
         -> T4 authorization guards
         -> T5 actor attribution
         -> T6 browser setup/login/account UI
      -> T7 recovery, configuration, and documentation
T4 + T5 + T6 + T7 -> T8 verification and handoff
```

T4 and T5 may be implemented in either order after T3, but their integration
must be reviewed together: every interactive mutation needs both a permission
check and the correct actor.

## T1 — Independent identity storage

**Purpose.** Add durable named users without migrating or exporting the domain
ledger.

**Primary ownership.**

- New `src/auth/user-directory.ts` port and identity types.
- New `src/auth/sqlite-user-directory.ts` and authentication migrations.
- New focused unit/integration tests for the store.

**Work items.**

1. Implement the design's `users`, `auth_meta`, and `security_events` schema in
   a separate `auth.sqlite`, including WAL, foreign keys, integrity checking,
   owner-only filesystem handling, migration transactions, and clean close.
2. Implement normalized-username uniqueness and CRUD needed by later tasks.
   There is no user deletion.
3. Implement atomic root-marker access, `authzVersion` increments, last-enabled-
   admin protection, and bounded security-event writes/pruning.
4. Expose a read-only domain-history probe through the existing ledger/engine
   boundary; do not let the auth store open or mutate domain tables.
5. Test migration idempotence, concurrent first-user insertion, last-admin
   races, disabled-user lookup, and retention bounds.

**Done when.** The domain schema remains at its pre-feature version, the store
passes focused tests, and no identity table appears in `ledger.sqlite`.

## T2 — Bootstrap and password policy

**Purpose.** Support fresh root setup and lossless upgrades with fail-closed
startup classification.

**Primary ownership.**

- New password/setup/bootstrap modules under `src/auth/`.
- `src/main.ts` composition-root wiring and configuration parsing.
- New bootstrap/password tests and dummy secret-generator fixtures.

**Work items.**

1. Support the existing `scrypt$<salt>$<digest>` hash verbatim and add the
   design's versioned scrypt representation, verification, and transparent
   rehash.
2. Implement every row of design section 5.1. In particular, existing domain
   history plus missing identity state and missing legacy hash must fail before
   listening, not open setup.
3. Import the legacy hash into enabled admin `root` exactly once, atomically
   with `initial_root_created_at`, and only when
   `DUMP_LEDGER_IMPORT_LEGACY_OPERATOR=true` explicitly authorizes migration.
   Once users exist, ignore legacy configuration as a credential. Without the
   flag, identity-database loss must fail closed rather than re-import.
4. Implement canonical 32-byte base64url setup tokens, timing-safe comparison,
   non-TTY behavior, one-time invalidation, and concurrent setup arbitration.
5. Keep new-password policy separate from legacy verification so existing
   passwords continue to work.

**Done when.** Focused tests prove fresh setup, legacy login compatibility,
one-time import, setup replay rejection, concurrent setup, and fail-closed
restore behavior without touching domain fixtures.

## T3 — User-bound sessions and HTTP contracts

**Purpose.** Replace implicit operator sessions with revocable user principals
and expose setup/login/password/account APIs.

**Primary ownership.**

- `src/auth/sessions.ts` and focused session tests.
- `packages/http-contracts/src/auth.ts`, a user-admin contract module, exports,
  and contract tests.
- `src/http/routes/auth-routes.ts`, new user routes, `src/http/server.ts`, and
  HTTP integration support.

**Work items.**

1. Bind each opaque in-memory session to user ID, `authzVersion`, role,
   authentication time, CSRF digest, and absolute expiry. Revalidate enabled
   state and version on every request.
2. Add immediate revocation on password/role/enabled changes and explicit
   session revocation. Self-password change rotates the current cookie and
   CSRF token while revoking older sessions.
3. Add the design's setup, username/password login, enriched session response,
   self-password, user-admin, and revoke-session endpoints with strict runtime
   decoding.
4. Preserve cookie flags, CSRF, Origin, Fetch Metadata, generic login errors,
   dummy verification, and IP plus username rate limiting.
5. Enforce `mustChangePassword` at the server boundary while allowing session
   inspection, logout, and password change.

**Done when.** Existing cookie/CSRF regressions stay green and new HTTP tests
cover every endpoint, replay, revocation, reset, and malformed request.

## T4 — Central RBAC authorization

**Purpose.** Enforce admin/analyst/viewer permissions without changing machine
credential boundaries.

**Primary ownership.**

- `src/http/contracts/json.ts` and route guard call sites.
- Focused route-by-role integration tests.

**Work items.**

1. Implement the exact permission matrix in design section 7.1 using centralized
   read/mutation guards.
2. Apply permissions to every session-accessible route, including operations,
   transfers, symbols, webhooks, raw downloads, analysis, and grants.
3. Preserve pinned bearer precedence on every dual-auth route. Never fall back
   from a bad bearer token to a valid cookie.
4. Keep analyzer, symbol-ingest, and webhook-admin token scopes unchanged;
   viewer session restrictions must not silently broaden or narrow tokens.
5. Return 401 for missing/revoked authentication and 403 for insufficient role
   without clearing the browser session.

**Done when.** A route-by-role test matrix passes, including direct forbidden
requests and all dual-auth boundaries.

## T5 — Actor attribution

**Purpose.** Attribute new domain mutations without changing historical data or
the formal lifecycle model.

**Primary ownership.**

- `src/http/application.ts` interactive mutation signatures.
- `src/engine/dump-ledger-engine.ts`, `src/ledger/sqlite-ledger.ts`, and minimal
  adjacent types.
- Engine, ledger, HTTP, and transfer attribution tests.

**Work items.**

1. Add a typed interactive execution path requiring a user/service actor while
   retaining explicit system/upload-grant actors for internal callers.
2. Merge the reserved actor snapshot into audit `detail_json` after command
   details are built. Never include raw credentials or session tokens.
3. Attribute post-processing/recovery/retention to `system`, grant intake to
   `upload_grant`, and each browser mutation to its authenticated principal.
4. Leave existing audit rows byte-for-byte logically unchanged. Readers treat
   missing actor data as historical/unknown, never root.
5. Preserve actor detail through export/import without creating users or
   associating imported labels with local accounts.

**Done when.** Attribution tests pass for all actor kinds and no generated
binding, TLA+ state, lifecycle command shape, or checked-in trace changes.

## T6 — Browser setup and account experience

**Purpose.** Make fresh setup, upgraded root login, role-aware operation, and
account administration usable.

**Primary ownership.**

- `frontend/src/app/SessionProvider.tsx`, guards, router, and layouts.
- `frontend/src/features/auth/` and a new users feature.
- Frontend fake clients, fixtures, Vitest coverage, and focused e2e journeys.

**Work items.**

1. Add `/setup` and setup-required bootstrap without loading operator data on
   public setup/login/upload routes.
2. Change login to username/password, show the current user, support self-
   password change and forced temporary-password change.
3. Add an admin-only `/users` page for create, display name, role,
   enable/disable, reset, and session revocation, with last-admin errors.
4. Hide/disable unauthorized controls by role while correctly preserving the
   session on 403. Server authorization remains authoritative.
5. Add fresh-setup, legacy-root, analyst/viewer, reset/revocation, and last-admin
   browser coverage using only dummy credentials.

**Done when.** Frontend typecheck and focused Vitest journeys pass; e2e specs
are production-build compatible and do not depend on development-only routes.

## T7 — Recovery, configuration, export secrecy, and documentation

**Purpose.** Complete operational recovery and prevent credential disclosure.

**Primary ownership.**

- New local setup-token and root-recovery tools plus focused tests.
- `README.md`, `docs/security-model.md`, `docs/http-api.md`,
  `docs/architecture.md`, and relevant deployment guidance.
- Transfer/export secrecy tests.

**Work items.**

1. Add `generate:setup-token` and an offline root-recovery command. Recovery
   requires stopped service, reads passwords interactively, never accepts a
   password command-line argument, and does not edit domain data.
2. Document fresh setup, one-time legacy import, removal of the legacy variable,
   restart logout, retention, recovery, and the two-database backup requirement.
3. Prove transfer bundles contain no `auth.sqlite`, WAL/SHM, password hash,
   setup token, session token, or security event. Scan for representative dummy
   secret values, not only filenames.
4. Prove old bundles still import and new actor detail survives round-trip.
5. Update configuration examples without placing real-looking secrets in docs.

**Done when.** Focused recovery/export tests pass and documentation matches the
actual configuration and behavior.

## T8 — Verification and implementation handoff

**Purpose.** Establish an honest, reproducible result boundary.

**Work items.**

1. Run the populated pre-upgrade preservation gate from design section 10:
   logical domain rows/schemas and vault hashes before/after, old password,
   existing download, outstanding and terminal grants, and old bundle import.
2. Run typecheck, build, focused new tests, then existing unit/integration/MBT
   regressions. Run frontend Vitest and production-compatible e2e where the
   environment supports it.
3. Do not regenerate model artifacts to make a failure disappear. Report any
   environment dependency or unrun gate exactly.
4. Review `git status` and the complete diff for accidental secrets, generated
   files, lockfile changes, unrelated edits, and design discrepancies.
5. Return a concise handoff with changed modules, tests actually run and their
   exit status, unrun gates, known limitations, and any review concerns.

**Done when.** The implementation and its evidence are available in the shared
worktree for independent Codex review. Grok does not commit or push.
