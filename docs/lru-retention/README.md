# LRU time-window retention (design only)

This folder holds a design proposal, a LaTeX design note, and a TLA+
model for a **proposed DumpLedger** time-window LRU retention feature,
including archive of live serving and in-place restore/reuse of kept
vault bytes. It is **not** shipped DumpLedger behavior, and it is not a
description of the current DumpLedger scheduler.

Nothing in this folder has been implemented in DumpLedger application
code. Nothing has been deployed. These documents and the model are for
review only.

DumpLedger's existing formal model and model-based tests under `specs/`
and `test/mbt/` cover the current ledger. They are unrelated to this
proposal.

## Contents

- `lru-retention-proposal.md` — design proposal (archive outcome, pin
  rule, and restore/reuse).
- `lru-retention.tex`, `fig-architecture.tex`, `fig-cfg.tex`, and
  `lru-retention.pdf` — 19-page design note, compiled 29 November 2026
  at 14:58 Asia/Shanghai (UTC+8).
- `tla/` — TLA+ module `LRURetention`, TLC configurations, runner,
  pretty-printed spec, recorded TLC results, and graphs. See
  `tla/README.md`.
