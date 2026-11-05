# Multi-user authentication: Grok implementation and independent review

Date: 2026-11-04

Base revision: `b82e0ba62d5cf6ae2fb48de77201854e8f71d06b`

Authoritative inputs:

- `docs/multi-user-auth-design.md`
- `docs/multi-user-auth-task-plan.md`

## Delegation

The design was decomposed into eight dependency-ordered tasks: identity
storage, bootstrap/passwords, sessions/contracts, RBAC, audit attribution,
frontend flows, recovery/documentation, and verification.

Grok received the pinned base revision and explicit prohibitions on Git
mutations, generated-model changes, dependency changes, lockfile edits, and
silent design deviations. The initial implementation job stalled on npm
registry downloads and was stopped for review. Two subsequent remediation jobs
completed and left their edits uncommitted in the shared worktree.

## Review findings and resolution

### First review

- **P0 — Fresh setup was unusable.** The backend setup endpoint existed, but
  there was no `/setup` browser route, setup page, session-provider flow, or
  static deep-link handling. Grok added all four and browser tests.
- **P0 — Compilation failed.** Scrypt wrapper types, exact-optional contract
  decoding, the application actor port, and an engine test wrapper were fixed.
- **P1 — Browser import attribution was wrong.** `BeginImport`/`FinishImport`
  now receive the initiating administrator while historical events stay
  verbatim and reconstruction mechanics remain system-attributed.
- **P1 — New security coverage was insufficient.** Setup races/replay, RBAC,
  revocation/reset/disable, last-admin protection, attribution, upgrade, and
  frontend tests were added.
- **P2 — Explicit revocation changed password metadata.** A separate authz
  version bump now revokes sessions without changing `password_changed_at`.

### Second review

- The proxy regression reused `root` for its fresh-client assertion, so the new
  per-username limiter correctly returned 429. The test now separates fresh-IP
  and same-username throttling cases without weakening either limiter.
- Keyboard order needed to include the new admin Users link; the regression was
  updated and the full frontend suite passes.
- Offline root recovery echoed passwords. Recovery and the legacy generator now
  share hidden-input handling with terminal restoration on errors.
- The upgrade test initially used only an in-memory vault and row counts. It now
  reopens a filesystem-backed populated ledger, compares logical schema/rows
  and vault hashes, downloads pre-existing bytes, and checks outstanding and
  terminal grant behavior.
- Export checks now reject representative password-hash, setup-token, and raw
  session-cookie material in the actual bundle without printing those values.
- Role-aware UI initially hid only Users. Operations navigation and
  viewer/analyst-accessible mutation controls now use a shared permission
  helper; server guards remain authoritative.

No reviewed finding remains open from these two rounds.

## Independent verification

All commands below were run by Codex against the final worktree, not inferred
from Grok's report.

| Gate | Result |
|---|---|
| Contracts TypeScript build | Pass |
| Backend TypeScript build | Pass |
| Frontend TypeScript check | Pass |
| Unit + integration tiers | **348 passed, 0 failed** |
| MBT tiers | **28 passed, 0 failed** |
| Frontend Vitest | **167 passed, 0 failed** |
| Playwright production e2e | **13 passed, 0 failed** |
| HTTP-contract test files | **8 passed, 0 failed** |
| Model-interface freshness and negative diagnostics | Pass |
| Production Vite bundle | Pass using review-local config |
| `git diff --check` | Pass |

Environment corrections used for evidence:

- Loopback-dependent integration and mTLS tests ran outside the network
  sandbox after first showing `listen EPERM`.
- MBT used `MIRROR_BIN=/home/lsz/Codebase/Mirrors/.lake/build/bin/mirror`.
- Model freshness used `MIRRORS_ROOT=/home/lsz/Codebase/Mirrors`.
- The frontend production bundle used a temporary config outside the
  repository to place Vite's cache in `/tmp`.
- Playwright used the pinned full Chromium v1243 in new-headless mode. The
  browser was downloaded to Playwright's normal cache; missing NSPR/NSS
  packages were downloaded and extracted only under `/tmp`, with
  `LD_LIBRARY_PATH` supplied for the run. Windows Chrome was not used because
  its remote-debugging pipe is incompatible with this WSL-hosted Playwright
  process.

No files under `src/generated/`, `model-interface/`, `specs/`, or
`pnpm-lock.yaml` changed. No node_modules path is part of the source diff.

## Remaining evidence boundaries

- The exact `pnpm test`, `pnpm run test:web`, `pnpm run test:e2e`, and standard
  `pnpm run build` wrappers were not run. npm registry timeouts prevented a
  normal frozen install, so verification used an existing review-local set of
  the same locked packages. The production Vite build emitted
  unresolved-`esbuild` warnings from that dependency layout, although it
  completed and emitted the bundle. Playwright was invoked directly with a
  temporary external config, and all 13 journeys passed.
- This is an uncommitted implementation and review result, not a commit, push,
  release, deployment, or production security approval.
