# TLA+ model of DumpLedger time-window LRU retention

This directory is a checkable TLA+ formalization of the *proposed*
DumpLedger time-window LRU retention feature. The feature is not
implemented or deployed; these sources are a design-level model, not an
implementation claim.

The model follows:

- the design proposal (`../lru-retention-proposal.md`)
- the PFPL design note (`../lru-retention.tex`),
  including the pin-rule correction: a PDB is pinned only by a
  **warm reference** — a retained *live* dump that is still inside its
  own dump inactivity window. A cold retained dump, including a
  **Work needed** dump past its dump window, does not pin the PDB.
  Finished archives do not pin either.

The proposed retention outcome is **archive, not destroy**.
`BeginArchive` (the `BeginDeadline` / `BeginLruDump` / `BeginLruPdb` /
`ExplicitPdb` actions) disables new live downloads and live serving.
`FinishArchive` (`FinishDump` / `FinishLruPdb` / `FinishExplicitPdb`)
commits a durable `archived` state. Vault bytes stay present. Analysis
reports stay associated with the archived dump. There is no
destroy-forever path in this model.

Archived dumps and PDBs can be **restored in place** under the same
identifier, without re-ingest. `RestoreDump` and `RestorePdb` are
operator actions, allowed in every mode. `ReusePdb` automatically
restores an archived PDB when a live dump newly records a matching
identity; that is reuse of existing bytes, not an LRU claim, and it
also runs in every mode. A live or archiving occupant of the same
identity blocks restore or reuse of an archived row. Restore does not
write `purge_at`.

## Layout

| File | Role |
| --- | --- |
| `LRURetention.tla` | Pure TLA+ specification (statics as state predicates, dynamics as actions, safety as invariants and action properties) |
| `LRURetention.cfg` | TLC config: both kinds in **enforce** |
| `LRURetention-preview.cfg` | both kinds in **preview** |
| `LRURetention-off.cfg` | both kinds in **off** |
| `LRURetention-mixed.cfg` | dump **enforce**, PDB **preview** |
| `LRURetention-preview-enforce.cfg` | dump **preview**, PDB **enforce** |
| `run-tlc.sh` | Helper to invoke TLC (expects `tla2tools.jar` in this directory) |
| `RESULTS.md` | TLC outcomes, bounds, and abstractions |
| `LRURetention.pdf` | Pretty-printed spec (TLATeX) |
| `LRURetention.tex` | TLATeX source for that PDF |
| `graphs/` | Protocol, recency, and phase figures; see `GRAPHS.md` |

## How to run TLC

Java 11+ is required. Place [TLA+ tools](https://github.com/tlaplus/tlaplus/releases) v1.7.4 `tla2tools.jar` in this directory (the jar is not committed). The campaign recorded in `RESULTS.md` used that jar (SHA-1 `bee4a54f3ee3d4afc347c3240ec2d9e93b075104`, TLC 2.19, 8 August 2024, rev `5a47802`). Raw `tlc-out/` logs from that campaign are not checked in; the counts and timestamps are in `RESULTS.md`.

From this directory:

```bash
./run-tlc.sh                  # enforce / enforce (the main config)
./run-tlc.sh LRURetention-off.cfg
./run-tlc.sh --all            # all five mode configurations
```

Equivalent direct invocation:

```bash
java -Xmx3G -XX:+UseParallelGC -cp tla2tools.jar tlc2.TLC \
  -config LRURetention.cfg \
  -workers "$(nproc)" \
  -checkpoint 0 \
  -cleanup \
  LRURetention.tla
```

Deadlock checking is disabled (`CHECK_DEADLOCK FALSE`) because the
clock is bounded: once `clock = MaxTime` and no further environment
or scheduler step is enabled, the system may have no successor. That
is a finite-model artifact, not a proposal bug.

## What is modeled

Independent dump and PDB modes (`off`, `preview`, `enforce`); sliding
inactivity windows; monotone recency updated only on successful
server-side opens, fresh analysis / first canonical detail, first
matching dump reference (PDBs), operator **Release**, operator restore,
and automatic PDB reuse; **Work needed** as the default that blocks
automatic dump archive; explicit `purge_at` owning a dump's schedule
in every mode, with a due outcome of archive, and with that deadline
kept across restore; two-phase dump archive (`BeginArchive` then
`FinishArchive`, with vault bytes, reports, and index edges retained);
durable PDB `archiving` with a final warm-reference recheck that
cancels and restores *live* serving if a warm reference (or linkage
unreadiness) appears; explicit symbol archive, which is not cancelled
by a warm reference; in-place restore and automatic PDB reuse from a
finished `archived` record whose bytes are still present; and the pin
rule / cold-unpin tradeoff (a still-retained cold dump may lose *live*
PDB serving; PDB bytes remain archived and can be restored or reused).

## Properties checked

Aligned with the design-note theorems, plus a few action properties
the proposal clearly implies:

- `TypeOK`, `Wf` — preservation of well-formedness, including that a
  completed archive still has vault bytes present
- `Protection` — no automatic claim of a **Work needed** dump with
  null `purge_at`, of a dump whose explicit `purge_at` owns the
  schedule, or of a PDB that still has a warm reference; automatic
  finish re-checks the pin rule
- `PreviewPurity` — `preview` and `off` write no automatic archive intent
- `ColdUnpin` — cold-only references do not pin a PDB; `BeginLruPdb`
  is enabled in enforce once the PDB is itself cold, linkage is ready,
  and no reader is active
- `RecencyMonotone` — stored last-use times never decrease
- `DeadlineNotPostponedByUse` — a recency touch does not write `purge_at`
- `BeginPrecedesFinish` — an `archived` state is reached only from `archiving`
- `CancelOnWarmRef` — an automatic archiving PDB with a newly observed
  warm reference (or linkage unreadiness) cannot be finished and can
  cancel, restoring live serving
- `ArchiveRetainsBytes` — no rule sets a present vault object absent
  or clears an attached analysis report; a completed archive still
  has its bytes (and, for a dump, the same report flag)
- `RestoreFromArchived` — restore and reuse return only a finished
  `archived` object whose bytes are still present, under the same
  identifier
- `DeadlinePreservedOnRestore` — `RestoreDump` does not drop, clear,
  or postpone `purge_at`
- `WindowsFixed` — window lengths are constants (no disk-pressure
  action exists that could shorten them)

Liveness is not checked.

Bounds, abstractions, and the exact TLC numbers are in `RESULTS.md`.

## Graphs

Readable Graphviz figures live in `graphs/` and are described in
`GRAPHS.md`. The primary deliverable is three action / control-flow
SVGs derived from the specification (dump protocol, PDB protocol and
pin rule, recency and warmth). A small collapsed TLC state graph of a
tiny protocol fragment (18 phase classes, from 595 states) is included
as a supplement. The 27.8-million-state enforce/enforce space is not
drawn.

```bash
dot -Tsvg -o graphs/lru-protocol-dump.svg graphs/lru-protocol-dump.dot
```
