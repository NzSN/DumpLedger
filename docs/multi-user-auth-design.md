# Multi-user authentication and authorization design

Status: proposed. Related: [architecture.md](architecture.md),
[security-model.md](security-model.md), [http-api.md](http-api.md),
[import-export-design.md](import-export-design.md), and
[analyzer-integration-design.md](analyzer-integration-design.md).

## 1. Goals and decisions

DumpLedger currently has one password-only operator identity. This design adds
named local users, an initial root-account setup flow, global role-based
authorization, immediate session invalidation, and actor attribution without
changing the meaning or location of existing domain data.

The binding decisions are:

1. **Root chooses its password on a genuinely fresh installation.** There is no
   default password and no password hash committed to the repository or image.
2. **Initial setup requires a separate one-time setup code.** An unauthenticated
   network client cannot claim a fresh installation merely by reaching it
   first.
3. **An upgrade preserves the current operator password.** The existing
   `DUMP_LEDGER_OPERATOR_PASSWORD_HASH` value is imported once into the new
   root account. It is not reset and does not cause the setup screen to appear.
4. **Existing domain storage is not migrated for identity.** Customers, cases,
   grants, dumps, analyses, symbols, webhooks, audit rows, and vault objects
   retain their current schemas, identifiers, and bytes.
5. **Credentials live in a separate `auth.sqlite` database.** Transfer exports
   already carry a copy of `ledger.sqlite`; putting password hashes in that
   database would silently place them in every export.
6. **The first authorization model is global RBAC.** Every enabled user can see
   the same customers and cases, subject to role permissions. Per-case ACLs are
   not hidden inside this milestone.
7. **Browser sessions remain opaque cookies with CSRF protection.** They remain
   in memory initially, so a process restart logs out all users. Users and
   password hashes are durable; bearer tokens and upload grants are unchanged.
8. **Root is the initial administrator, not a permanent backdoor.** After
   bootstrap, root has the `admin` role and is subject to the same session and
   authorization checks as every other administrator.

## 2. Non-goals

- Public registration or customer accounts. Customer upload links remain
  case-bound upload grants.
- Per-case or per-customer visibility rules, teams, tenants, or delegated
  administration.
- OIDC/SAML, social login, local TOTP, passwordless authentication, or SCIM.
- Persistent browser sessions or support for multiple active web processes.
- Changing analyzer, symbol-ingest, webhook-admin, or upload-grant credential
  formats.
- Moving or encrypting existing dump bytes. The existing encrypted-volume and
  trusted-TLS deployment requirements remain in force.

These can be designed later without making the local identity model disposable.

## 3. Current-state constraints

The implementation must preserve the following behavior:

- `src/auth/sessions.ts` currently verifies one environment-provided scrypt
  hash and stores opaque session and CSRF digests in a process-local map.
- `src/http/contracts/json.ts` distinguishes 401 authentication failures from
  403 CSRF/authorization failures and pins bearer precedence on dual-auth
  routes. A malformed bearer header never falls back to a session cookie.
- `src/engine/commands.ts` and the TLA+ model describe domain lifecycle, not
  browser authentication. Identity work must not become an undocumented
  lifecycle command or require trace regeneration.
- `src/transfer/export-session.ts` places a consistent SQLite backup named
  `ledger.sqlite` into each transfer bundle. Authentication credentials and
  security logs must not enter that backup.
- Imported audit events preserve their original IDs, timestamps, actions, and
  detail JSON. Actor attribution therefore has to tolerate events from systems
  that predate named users.

## 4. Storage architecture

### 4.1 Two databases with different export semantics

The data directory becomes:

```text
data/
  ledger.sqlite          -- existing domain ledger; transfer-exported
  auth.sqlite            -- new local identity and security database; not exported
  auth.sqlite-wal        -- transient SQLite WAL, when present
  auth.sqlite-shm        -- transient SQLite shared memory, when present
  vault/                 -- unchanged
  exports/               -- transfer bundles; never contain auth.sqlite
```

`auth.sqlite` is created with owner-only access beneath the existing mode-0700
data directory. It runs with foreign keys and WAL enabled. It is opened and
closed by a new authentication store, not by route handlers.

The domain ledger continues to be owned by `SqliteLedger`. A new
`src/auth/user-directory.ts` defines the authentication/authorization port and
`src/auth/sqlite-user-directory.ts` owns the separate SQLite implementation.
Password verification, setup-token handling, and session policy remain in
`src/auth`; HTTP routes do not construct SQL.

Separating the databases has three deliberate consequences:

- A transfer export cannot contain password hashes, setup metadata, or login
  security events merely because it backs up the domain ledger.
- Actor attribution cannot use a cross-database foreign key. It is a snapshot,
  not a live join to the current user record.
- Disaster recovery must back up both databases. A transfer bundle remains a
  domain transfer, not a complete identity-aware disaster-recovery backup.

### 4.2 Authentication schema, version 1

The authentication database has its own independent `schema_migrations` table.
The first schema is logically:

```sql
CREATE TABLE users (
  user_id TEXT PRIMARY KEY,
  username TEXT NOT NULL,
  username_normalized TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin', 'analyst', 'viewer')),
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  must_change_password INTEGER NOT NULL CHECK (must_change_password IN (0, 1)),
  authz_version INTEGER NOT NULL CHECK (authz_version >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  password_changed_at TEXT NOT NULL
) STRICT;

CREATE TABLE auth_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
) STRICT;

CREATE TABLE security_events (
  event_id TEXT PRIMARY KEY,
  occurred_at TEXT NOT NULL,
  action TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('success', 'failure')),
  actor_user_id TEXT,
  target_user_id TEXT,
  remote_address TEXT,
  detail_json TEXT NOT NULL
) STRICT;

CREATE INDEX security_events_time_idx
  ON security_events(occurred_at, event_id);
CREATE INDEX security_events_target_idx
  ON security_events(target_user_id, occurred_at);
```

`auth_meta['initial_root_created_at']` records that bootstrap has completed.
It is written in the same transaction as the first root user. This marker
prevents an empty or damaged user table from silently reopening setup.

There is no session table in version 1. Session tokens remain only in memory
as SHA-256 digests; raw session tokens exist only in the browser cookie and the
short-lived login response construction.

Security events are authentication and account-administration records, not
domain events. They are never added to `/api/v1/events` or webhook delivery.
They default to 90 days of retention, pruned in bounded batches at startup and
by the daily maintenance pass. `DUMP_LEDGER_SECURITY_EVENT_RETENTION_DAYS` may
select an explicit value from 1 through 3650; zero, unlimited retention, and
malformed values are rejected. This prevents an unbounded second audit
database while allowing a deliberate deployment retention policy.

### 4.3 Domain actor attribution without a domain migration

New domain audit events add a reserved `actor` object to their existing
`detail_json`; the `audit_events` table itself does not change:

```json
{
  "actor": {
    "kind": "user",
    "userId": "user_01...",
    "label": "root",
    "role": "admin",
    "authenticatedAt": "2026-11-04T01:02:03.000Z"
  }
}
```

Allowed actor kinds are:

| Kind | Use |
|---|---|
| `user` | An interactive browser-session mutation |
| `service` | Analyzer, symbol-ingest, or webhook-admin bearer action |
| `upload_grant` | Public grant-authenticated intake |
| `system` | Recovery, retention, post-processing, and import orchestration |

The ledger merges actor metadata into detail JSON after constructing the
command-specific detail, so a command cannot overwrite the reserved `actor`
field. The snapshot deliberately excludes password data, CSRF values, session
token digests, setup codes, and bearer credentials.

Existing events have no `actor` member. Readers display them as
`historical/unknown`; they must not be backfilled as root. Imported events keep
the actor snapshot carried by the bundle, or remain historical when importing
an older bundle. The current generic audit-detail contract already carries
this object, so no domain schema or event-feed contract migration is needed.

## 5. Bootstrap and root password setup

### 5.1 Startup decision table

Identity initialization runs after the data directory and domain ledger are
open, but before the HTTP listener or periodic jobs start.

| Authentication state | Legacy hash | Import flag | Domain history | Required behavior |
|---|---|---|---|---|
| At least one user | Present or absent | Any | Any | Normal startup; ignore legacy configuration |
| No users, root marker present | Any | Any | Any | Fail closed as an integrity error; do not reopen setup |
| No users, no marker | Valid legacy hash | `DUMP_LEDGER_IMPORT_LEGACY_OPERATOR=true` | Any | Import root once in a transaction |
| No users, no marker | Any legacy hash | Absent or not exactly `true` | Any | Fail closed; never silently restore the legacy credential |
| No users, no marker | Absent | Absent | None | Enter setup-required mode |
| No users, no marker | Absent | Absent | Present | Fail startup and require offline recovery |
| No users, no marker | Malformed legacy hash | `true` | Any | Fail startup without modifying domain data |
| No users, no marker | Absent | `true` | Any | Fail startup because import lacks its source hash |

“Domain history” means any existing domain or operational records, including
customers, cases, grants, dumps, audit events, symbols, or webhook
subscriptions. The check is read-only. It prevents a restored or detached
`ledger.sqlite` from becoming a network-claimable fresh installation merely
because `auth.sqlite` is missing.

An empty legacy database is indistinguishable from a new one, but contains no
domain data to expose. The one-time setup code still gates account creation.

### 5.2 One-time legacy import

When a legacy hash is supplied during first identity initialization, the
operator must also set `DUMP_LEDGER_IMPORT_LEGACY_OPERATOR=true`. This is an
explicit migration action, not a persistent fallback credential:

1. Validate the existing `scrypt$<salt>$<digest>` representation without
   changing it.
2. In one authentication-database transaction, insert the enabled `root` user
   with role `admin`, copy the hash verbatim, set
   `must_change_password = false`, and write `initial_root_created_at`.
3. Start normally. Root logs in with username `root` and the existing password.
4. On a later successful login, the normal versioned-password policy may
   transparently upgrade the hash parameters. This does not change the
   password.

After any users exist, legacy configuration is not read as a credential and
cannot recreate root, reset a password, or provide an alternate login.
Operators should remove both variables after verifying the upgraded login.
Without the explicit import flag, deleting or losing `auth.sqlite` cannot
silently restore the former password; startup fails closed instead.

Existing sessions are process-local and are not migrated. Requiring one login
after the process upgrade is acceptable; requiring a new password is not.

### 5.3 Fresh-install setup code

Fresh setup uses a 256-bit random code, independent of the grant HMAC key:

- A non-interactive/service deployment supplies `DUMP_LEDGER_SETUP_TOKEN` as a
  canonical base64url encoding of exactly 32 random bytes. A new
  `generate:setup-token` command provides suitable output; arbitrary passwords
  and low-entropy human-readable codes are not accepted as substitutes.
- An interactive terminal may instead generate 32 random bytes and print the
  base64url code once to the controlling terminal. Non-TTY service logs must
  not receive an automatically generated code.
- The code is held only in process memory and compared using a fixed-length
  digest and timing-safe comparison. It is never written to either database.
- Restart before setup either uses the same explicitly supplied environment
  value or issues a new interactive code. Restart after setup never re-enters
  setup.

The existing non-loopback HTTPS assertion applies to setup as well as login.
Setup is not a reason to permit plaintext remote HTTP.

### 5.4 Setup transaction and race handling

The setup screen collects the setup code, root password, password confirmation,
and an optional display name. The username is fixed to `root`.

The server performs these steps:

1. Require setup to still be active and apply the setup rate limit.
2. Require the normal JSON content type plus acceptable Origin/Fetch Metadata
   evidence. The setup code is the unauthenticated bootstrap secret; no session
   or CSRF token exists yet.
3. Verify the setup code before reporting any password-policy detail.
4. Validate the new password and derive its scrypt hash outside the SQLite
   write transaction.
5. In one immediate transaction, recheck that no users and no root marker
   exist, insert root, write the marker, and record setup success.
6. Invalidate the in-memory setup code, revoke no domain grants, and issue a
   new root session with a fresh CSRF token.

Two simultaneous valid submissions may both perform password hashing, but only
one transaction can insert the first user. The loser receives the stable
`invalid_transition` response and receives no session. A setup code cannot be
reused after root exists.

## 6. Password and session policy

### 6.1 Password representation

Existing hashes remain valid. New and changed passwords use a versioned scrypt
format that records cost, block size, parallelization, salt, and derived-key
length, for example:

```text
scrypt-v2$N=32768$r=8$p=1$<salt-base64url>$<digest-base64url>
```

The exact parameters are implementation configuration and test vectors, not
user input. Verification supports both the legacy three-field representation
and the new versioned representation. Successful login rehashes only when the
password verifies and the encoded parameters are below current policy.

New passwords require at least 12 characters; existing shorter legacy passwords
continue to verify and are not rejected merely because policy changed. Maximum
request lengths remain bounded. Passwords and setup codes are never logged or
included in error details.

### 6.2 Login protections

- Normalize usernames with a documented ASCII lowercase policy; keep the
  original display name separate. Do not use Unicode normalization alone as an
  identity-uniqueness policy.
- Return the same `unauthenticated` envelope for unknown usernames, disabled
  users, and incorrect passwords.
- Run a dummy scrypt verification for an unknown username so account existence
  is not disclosed by an obvious fast path.
- Rate-limit on both client IP and normalized username, while retaining the IP
  limit to bound distributed guessing and dummy-hash cost.
- Record bounded security events for setup, login success/failure, logout,
  password changes, administrative resets, role changes, enable/disable, and
  session revocation. Never record submitted secrets.

### 6.3 Session principal and revocation

An authenticated browser request resolves to:

```ts
interface UserPrincipal {
  readonly kind: "user";
  readonly userId: string;
  readonly username: string;
  readonly role: "admin" | "analyst" | "viewer";
  readonly sessionId: string;
  readonly authzVersion: number;
  readonly authenticatedAt: string;
  readonly csrfToken: string;
  readonly expiresAt: number;
}
```

The in-memory session stores `userId`, the session's `authzVersion`, CSRF
digest, absolute expiry, and authentication time. Authentication loads the
current user row on every request and rejects the session when:

- the user is missing or disabled;
- the stored and current `authzVersion` differ;
- the session has expired; or
- the session has been explicitly removed from the process-local map.

The principal uses the current role only after the version check succeeds.
Password reset, role change, enable/disable, and administrative revocation
increment `authzVersion` and delete the target's known sessions. These changes
therefore take effect on the next request, not after the eight-hour expiry.

A self-service password change revokes all older sessions and returns a newly
rotated session cookie and CSRF token for the current browser. An administrator
reset revokes all target sessions and sets `must_change_password`. Until that
flag is cleared, only session inspection, logout, and the password-change route
are available.

Restart invalidates every browser session but does not disable any user or
change any password. Persistent sessions can later be added to `auth.sqlite`
using token digests if restart survival becomes a requirement.

## 7. Authorization model

### 7.1 Roles and permissions

Routes declare permissions; they do not contain ad hoc role comparisons.

| Permission | Admin | Analyst | Viewer |
|---|:---:|:---:|:---:|
| `case.read` — dashboard, customer/case/dump metadata | Yes | Yes | Yes |
| `event.read` — domain event feed | Yes | Yes | Yes |
| `analysis.read` | Yes | Yes | Yes |
| `case.mutate` — customers and case workflow | Yes | Yes | No |
| `grant.mutate` | Yes | Yes | No |
| `analysis.write` | Yes | Yes | No |
| `dump.download` | Yes | Yes | No |
| `symbols.read` | Yes | Yes | Yes |
| `symbols.ingest` | Yes | Yes | No |
| `retention.manage` | Yes | No | No |
| `symbols.purge` | Yes | No | No |
| `webhooks.manage` | Yes | No | No |
| `transfer.manage` | Yes | No | No |
| `operations.read` | Yes | No | No |
| `users.manage` | Yes | No | No |

All currently existing operator behavior is available to the migrated root
administrator. Analyst and viewer restrictions apply only to newly created
accounts.

Authenticated users lacking a permission receive `forbidden` (403), which does
not clear the browser session. Missing, expired, or revoked authentication
continues to produce `unauthenticated` (401).

### 7.2 Dual-auth routes and machine principals

Existing bearer precedence remains exact. On a route that admits both session
and bearer authentication:

- Any `Authorization` header selects only the bearer path. A bad bearer token
  is a generic 401 even if a valid admin cookie is present.
- Without the header, the session path requires the route's session permission
  and, for browser mutations, the existing CSRF/Origin/Fetch Metadata checks.
- Bearer requests have no ambient cookie authority and do not acquire the
  caller's browser role.

In particular:

- The analyzer token retains its current catalog, event, analysis, and raw-dump
  scope. A viewer cookie does not grant equivalent raw-dump access.
- The symbol-ingest token can ingest only; it cannot list or purge symbols.
- The webhook-admin token manages only webhook routes; it cannot manage users.
- Public upload-grant routes remain grant-authenticated and do not require or
  accept a user session as a substitute.

Machine actions use service or upload-grant actors. Runtime jobs use the system
actor. None of these actors can call `users.manage`.

### 7.3 Central guards and application propagation

Replace operator-only guards with permission-aware guards returning a principal,
for example:

```ts
requirePermission(request, reply, auth, "case.read")
requireMutationPermission(request, reply, auth, "case.mutate")
authorizeSessionOrAnalyzer(request, reply, auth, "analysis.read")
```

The `EngineHttpApplication` requires an actor argument for every interactive
mutation and passes it to a new `executeInteractive(command, actor)` engine
entry point. Background callers continue to use the system-oriented `execute`
path. This separation makes an omitted browser actor a type error rather than
silently attributing a user action to root or system.

The generated MirrorECMA interface and checked-in traces do not change: actor
attribution is HTTP/engine execution context and audit metadata, not a new TLA+
state variable or lifecycle transition.

## 8. HTTP and browser surface

### 8.1 Setup and session contracts

New or changed endpoints:

```text
GET    /api/v1/setup
POST   /api/v1/setup
GET    /api/v1/session
POST   /api/v1/session
DELETE /api/v1/session
PUT    /api/v1/session/password
```

`GET /api/v1/setup` is public and returns only `{ "required": boolean }`, with
`Cache-Control: no-store`. It reveals no domain history or account details.

Fresh setup accepts:

```json
{
  "setupCode": "<one-time-code>",
  "displayName": "Initial administrator",
  "password": "<new-password>"
}
```

Login changes from `{ password }` to `{ username, password }`. The browser may
prefill `root` on an upgraded installation, but the server does not infer a
missing username.

An authenticated session response now includes:

```json
{
  "authenticated": true,
  "csrfToken": "<csrf>",
  "expiresAt": "<canonical-utc>",
  "user": {
    "id": "user_01...",
    "username": "root",
    "displayName": "Initial administrator",
    "role": "admin",
    "mustChangePassword": false
  }
}
```

Setup and login establish the cookie only after the complete response can be
constructed. Logout and all session/password mutations retain the existing
CSRF and browser-origin defenses.

### 8.2 User administration

The admin-only API is:

```text
GET   /api/v1/users
POST  /api/v1/users
PATCH /api/v1/users/:userId
PUT   /api/v1/users/:userId/password
POST  /api/v1/users/:userId/revoke-sessions
```

Version 1 supports creating users with an administrator-supplied temporary
password, changing display name/role/enabled state, administrative password
reset, and session revocation. It has no public registration and no user-delete
route. Keeping disabled rows preserves current-account history and avoids
ambiguous reuse of user IDs.

The following checks occur in the same immediate transaction as the mutation:

- username uniqueness under normalized comparison;
- the last enabled administrator cannot be disabled, demoted, or reset into an
  unusable state;
- root receives no exemption from the last-admin rule; and
- every role/credential/disable change increments the target `authzVersion`.

The frontend gains `/setup`, username/password login, a self-service password
dialog, and an admin-only `/users` page. It hides controls the current role
cannot use, but server-side permission checks remain authoritative. Viewer and
analyst screens must handle a direct 403 without treating it as logout.

## 9. Recovery, backup, import, and export

### 9.1 Offline root recovery

Provide a local recovery command for a lost root password, missing
`auth.sqlite` alongside an existing domain ledger, or a disabled last admin.
The command:

- requires the service to be stopped and runs with access to the data
  directory;
- reads the new password interactively, never from a command-line argument;
- creates or resets the root administrator in `auth.sqlite`, sets
  `must_change_password` as appropriate, and increments `authzVersion`;
- never edits `ledger.sqlite`, grants, vault bytes, or historical actor labels;
- records a local security event without printing the password or hash.

Recovery is explicit host administration, not an always-on environment
variable or unauthenticated HTTP fallback.

### 9.2 Backup distinction

A complete disaster-recovery backup must consistently preserve at least
`ledger.sqlite`, `auth.sqlite`, grant-key configuration, and vault contents.
The documentation must not claim that the existing transfer bundle or the
current ledger-only backup operation includes user recovery.

### 9.3 Transfer compatibility

Transfer export continues to include only `ledger.sqlite`, the manifest, and
selected domain artifacts. It never includes `auth.sqlite` or its WAL/SHM
files. Consequently it contains no password hashes, setup metadata, security
events, or browser sessions.

New bundles may contain non-sensitive actor snapshots inside audit detail.
Old bundles without those snapshots remain valid. Import does not create users
from actor labels and does not associate historical actors with same-named
local accounts. The actor is evidence about the source event, not an imported
identity or login.

## 10. Non-destructive upgrade acceptance

The identity upgrade has no domain-ledger schema migration. Its acceptance
evidence must nevertheless prove preservation rather than infer it from the
absence of a migration.

Using a populated pre-upgrade database and vault:

1. Capture logical rows and schemas for every domain table, including exact
   audit detail JSON and grant secret digests.
2. Capture all vault relative paths, sizes, and SHA-256 digests.
3. Start the new version with the existing grant key and legacy operator hash.
4. Verify that the same password now authenticates `root` and that no setup is
   offered.
5. Re-run the logical comparison. Every pre-existing row, ID, state, digest,
   association, and timestamp must be identical. Only new audit rows caused by
   explicitly executed post-upgrade actions may differ.
6. Verify every vault path and digest remains identical and a previously
   available dump still passes its existing download gate.
7. Verify an outstanding upload grant still authorizes within its original
   expiry/slot limits and that consumed/revoked/expired grants do not regain
   capacity.
8. Verify old export bundles still import and new bundles contain neither an
   authentication database nor any configured password/session/setup secret.

SQLite physical file hashes are not an acceptance criterion: opening WAL
databases can legitimately change files. Logical row comparisons and vault
content hashes are the evidence.

If identity initialization fails, it must do so before listening and without
writing to the domain ledger or vault. The legacy configuration remains usable
with the previous binary as an operational rollback path, provided no later
domain migration has been introduced.

## 11. Verification plan

### 11.1 Unit and integration coverage

- Legacy hash verification, versioned rehash, malformed hashes, password
  bounds, and dummy verification for unknown users.
- Fresh setup success, wrong code, replay, restart before setup, restart after
  setup, non-TTY code handling, and two concurrent setup attempts yielding one
  root and one session.
- Every startup decision-table row, especially existing domain history without
  an identity database failing closed.
- Login response privacy, username normalization, IP plus username rate
  limits, secure cookies, CSRF, Origin, and Fetch Metadata behavior.
- A complete route-by-role matrix, including direct requests that bypass hidden
  UI controls and all dual-auth bearer-precedence cases.
- Immediate revocation after password reset, disablement, role change, and
  explicit revocation; ordinary logout of other users has no effect.
- Last-admin protection under concurrent disable/demote requests.
- Actor attribution for user, service, upload-grant, and system actions;
  historical events remain unattributed rather than becoming root actions.
- Authentication database file permissions and closure on startup/shutdown
  failures.

### 11.2 Browser journeys

- Fresh installation: setup code rejection, successful root password choice,
  automatic login, logout, and subsequent username/password login.
- Upgrade: root uses the old password, sees existing customers/cases/dumps, and
  can download an existing available dump.
- Admin creates an analyst and viewer; each role sees only permitted controls
  and receives the expected server response for a direct forbidden mutation.
- Admin reset revokes the target's existing browser session; a temporary
  password must be changed before ordinary application access.
- Last-admin demotion/disable is rejected with an explanatory safe message.

### 11.3 Release gates

The complete change must pass:

```sh
pnpm test
pnpm run test:web
pnpm run test:e2e
```

`pnpm test` already includes typecheck, model-interface freshness, build, unit,
integration, and MBT tiers. No MBT trace regeneration is part of this design.
Any implementation that finds itself changing generated bindings or lifecycle
traces must stop and record the scope discrepancy for review.

Security review must additionally inspect actual export tar entries and scan
the bundle for representative password-hash, setup-code, and session-token
values. A test that merely checks for the absence of a file named
`auth.sqlite` is insufficient if credentials could be copied elsewhere.

## 12. Implementation sequence

These are dependency-ordered milestones within one feature; partial milestones
are not independent production releases.

### MU1 — Identity store and safe bootstrap

- Add the independent authentication schema and user-directory port.
- Implement startup classification, one-time legacy import, setup-token
  handling, and offline root recovery.
- Add populated-domain preservation fixtures and fail-closed startup tests.

### MU2 — Root setup and named sessions

- Add setup/session/password contracts and routes.
- Replace the single-password session service with user-bound principals,
  version checks, revocation, and versioned password hashing.
- Add `/setup`, updated login, and self-service password UI.

### MU3 — Authorization and attribution

- Introduce centralized permission guards and apply the complete route matrix.
- Propagate interactive actors through the application and interactive engine
  entry point into audit detail JSON.
- Preserve every bearer-token and upload-grant boundary with regression tests.

### MU4 — Administration, recovery documentation, and acceptance

- Add user administration APIs and `/users` UI with last-admin invariants.
- Document fresh setup, upgrade, credential removal, recovery, backup, and
  transfer-export distinctions.
- Complete role/browser journeys and the non-destructive upgrade and export
  secrecy gates above.

OIDC, MFA, persistent sessions, and per-case ACLs require separate designs and
must not be slipped into MU1–MU4 as incidental implementation work.
