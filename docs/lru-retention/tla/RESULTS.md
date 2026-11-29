# TLC results for the LRU retention model

All runs were performed on the box, Sunday 29 November 2026, in
Asia/Shanghai (UTC+8). The specification formalizes the design
proposal only; it is not an implementation or deployment claim. This
campaign checks the restore/reuse revision: retention still commits a
durable `archived` state and retains vault bytes and analysis reports,
and archived dumps and PDBs can return to live serving in place,
without re-ingest and without minting a new identifier.

## Toolchain

- TLA+ tools v1.7.4, `tla2tools.jar` SHA-1
  `bee4a54f3ee3d4afc347c3240ec2d9e93b075104`
- TLC 2.19 of 8 August 2024 (rev `5a47802`)
- OpenJDK 21.0.13.1, 8 workers, 2731 MB heap, breadth-first search
- Command (enforce configuration):

  ```bash
  java -Xmx3G -XX:+UseParallelGC -cp tla2tools.jar tlc2.TLC \
    -config LRURetention.cfg \
    -workers 8 \
    -checkpoint 0 \
    -cleanup \
    LRURetention.tla
  ```

  The other four mode configurations were run with the same flags and
  their respective `.cfg` files. Raw logs from that campaign were written
  as `tlc-out/tlc-enforce.log`, `tlc-preview.log`, `tlc-off.log`,
  `tlc-mixed.log`, and `tlc-preview-enforce.log`. Those log directories
  are not checked in; the counts, diameters, and timestamps below are the
  record of the runs.

## Model bounds used by every configuration

The bounds are unchanged from the earlier archive-outcome campaign.

| Parameter | Value | Role |
| --- | --- | --- |
| `DumpIds` | `{d1, d2}` | two dumps, enough for a shared PDB and for first vs subsequent reference |
| `PdbIds` | `{p1}` | one PDB |
| `Identities` | `{k1}` | one identity key |
| `MaxTime` | `2` | abstract clock `0..2`; `Tick` is disabled at the bound |
| `DumpWindow` | `1` | dump inactivity window, in ticks |
| `PdbWindow` | `2` | PDB inactivity window, in ticks (strictly longer, as 30 vs 90 days) |
| `DeadlineTimes` | `{1}` | the only `purge_at` an operator may assign (future at clock 0, due at clock 1) |
| `UsedLinkages` | `{readyKeys, parseFail}` | certified index vs blocking parse failure |
| Symmetry | `Permutations(DumpIds)` | the two dumps start interchangeable |

Time is not a literal day count. A dump with last use `u` is cold at
the first instant `u + DumpWindow <= clock`, matching the proposal's
`last_used_at + window_days * 86400s <= now` on this discrete clock.

Modes are TLC constants, so each run fixes one mode pair. The five
configurations cover both kinds in enforce, both in preview, both in
off, and the two mixed pairs. Mid-run mode changes are defined in the
spec (`SetDumpMode`, `SetPdbMode`) but are not in the checked `Next`.

## Outcomes

Every configuration reported **Model checking completed. No error has
been found.** There was no counterexample. All of the following passed
in every run:

**Invariants.** `TypeOK`, `Wf` (preservation of well-formedness,
including that a completed archive has vault bytes present, and that
at most one live or `archiving` PDB occupies a given identity),
`ColdUnpin`, `CancelOnWarmRef`, `WindowsFixed`.

**Action properties.** `RecencyMonotone`, `Protection`,
`PreviewPurity`, `DeadlineNotPostponedByUse`, `BeginPrecedesFinish`,
`ArchiveRetainsBytes`, `RestoreFromArchived`,
`DeadlinePreservedOnRestore`.

| Configuration | Modes (dump / PDB) | Distinct initial | States generated | Distinct states | Diameter | Time | Log |
| --- | --- | ---: | ---: | ---: | ---: | --- | --- |
| `LRURetention.cfg` | enforce / enforce | 3 | 308,157,308 | 27,803,640 | 28 | 5 min 50 s, 14:55:00–15:00:50 Asia/Shanghai | `tlc-out/tlc-enforce.log` |
| `LRURetention-preview.cfg` | preview / preview | 3 | 158,698,052 | 14,112,288 | 27 | 3 min 43 s, 15:01:19–15:05:02 Asia/Shanghai | `tlc-out/tlc-preview.log` |
| `LRURetention-off.cfg` | off / off | 3 | 158,698,052 | 14,112,288 | 27 | 2 min 59 s, 15:05:03–15:08:03 Asia/Shanghai | `tlc-out/tlc-off.log` |
| `LRURetention-mixed.cfg` | enforce / preview | 3 | 268,107,156 | 24,024,528 | 27 | 6 min 04 s, 15:08:03–15:14:07 Asia/Shanghai | `tlc-out/tlc-mixed.log` |
| `LRURetention-preview-enforce.cfg` | preview / enforce | 3 | 181,650,588 | 16,265,568 | 28 | 3 min 26 s, 15:14:08–15:17:34 Asia/Shanghai | `tlc-out/tlc-preview-enforce.log` |

Preview and off have the same state-space size because neither mode
enables automatic LRU *archive* claims, and the remaining actions
coincide — including operator restore and automatic PDB reuse, which
run in every mode. Enforce is larger because `BeginLruDump` and
`BeginLruPdb` (and the states they reach) are enabled. Mixed runs sit
in between: only one kind can be claimed automatically. The
dump-enforce increment is larger than the PDB-enforce increment.

Compared with the earlier archive-outcome campaign (5,889,448 distinct
enforce/enforce states, diameter 20), this restore/reuse space is
larger (~4.7×) at the *same* bounds, because `RestoreDump` /
`RestorePdb` / `ReusePdb` add archive–restore cycles and because
`FinishDump` now keeps retention-index edges for restore rather than
releasing them.

Fingerprint-collision estimates (probability that two distinct states
shared a fingerprint) are higher than in the smaller archive-outcome
campaign, as expected from the larger space. The enforce/enforce run
was the largest: optimistic `4.2E-4`, based on actual fingerprints
`3.8E-5`. The other four runs had optimistic values between `1.1E-4`
and `3.2E-4`, and actual-fingerprint values between `4.1E-6` and
`1.2E-5`. That is small for this state-space size; it is not zero.

Deadlock checking was off, as explained in `README.md`. Liveness was
not checked.

## What was modeled

- Independent dump and PDB modes; preview and off write no automatic
  archive intent; already-committed intents and explicit `purge_at`
  deadlines still run in every mode, and the due outcome is archive.
  Operator restore and automatic PDB reuse also run in every mode;
  they are not LRU claims. `PreviewPurity` still only forbids
  automatic *archive* begins.
- Sliding windows, LRU eligibility, and the pin rule (`WarmRef` /
  `HasWarmRef` / `CandP` / `ClaimableP`) as in the design note. Only a
  retained *live* dump still inside its dump window pins a PDB.
- Recency advances only on: successful dump open, successful SymSrv
  open, fresh analysis / first canonical detail, first matching dump
  reference for a live or archiving PDB, operator **Release**,
  operator restore of a dump or PDB, automatic PDB reuse, and the
  bundled PDB reuse that accompanies dump restore. Catalog browsing,
  HEAD, 304, failed opens, identical analysis replay, and duplicate
  ingest have no actions, so they cannot refresh recency. Recency is
  updated with `max` and is checked never to decrease.
- Available dumps default to **Work needed**. Only **Release** (or a
  rejected dump with vault bytes) can become an automatic dump
  candidate, and only when `purge_at` is null and the dump is cold.
- Any non-null `purge_at` removes the dump from LRU candidacy and is
  serviced by `BeginDeadline` once due, in every mode. Use, **Work
  needed**, **Release**, and restore do not write `purge_at`. A
  restored dump whose deadline is still future, or already due or in
  the past, keeps that deadline (`DeadlinePreservedOnRestore`).
- Two-phase dump archive: `BeginLruDump` / `BeginDeadline` commit
  `archiving` and disable new live downloads; `FinishDump` commits
  `archived`, keeps vault bytes present, leaves the analysis-report
  flag unchanged, *keeps* index edges for restore, and records a
  completion receipt. Those edges do not pin while the dump is
  archived.
- Durable PDB `archiving`, recorded before finish. Automatic
  `FinishLruPdb` re-derives zero warm references and `LinkageReady`
  at that instant and leaves vault bytes present. If a warm reference
  is published after the claim (or linkage becomes unready) and bytes
  still exist, `CancelPdb` restores `live` serving. Explicit symbol
  archive is not cancelled that way.
- Operator `RestoreDump` / `RestorePdb` fire only from a finished
  `archived` record whose bytes are still present, in place, under
  the same identifier. A dump returns to **Work needed**. Recency is
  advanced. Mid-`archiving` cancel remains a separate path.
- Automatic `ReusePdb` fires only when a live dump *newly records* a
  matching identity against an archived PDB (`<<key, d>> \notin refs`).
  A standing old edge from a dump that remained live and cold does
  not auto-pull the PDB back. `RestoreDump` may, in the same step,
  reuse archived PDBs already referenced by that dump's kept edges
  (`ReuseOnDumpRestore`), subject to `IdentityFree`.
- `IdentityFree`: a live or `archiving` occupant of the same identity
  blocks `RestorePdb`, `ReusePdb`, and the bundled PDB reuse on dump
  restore. The main campaign has only one PDB, so a conflicting twin
  is not generated; the uniqueness invariant and the side condition
  still hold.
- Automatic claims skip an active reader. New live opens are refused
  once a PDB is `archiving`.
- Cold-unpin: a still-retained cold dump, including **Work needed**,
  does not keep a cold PDB from being `CandP` / `ClaimableP`. The PDB
  may then leave live serving; its bytes remain archived and can be
  restored or reused later.
- `ArchiveRetainsBytes`: no transition sets a present vault object
  absent or clears an attached report.
- `RestoreFromArchived`: restore and reuse take an object to live
  serving only from `archived` (with bytes present). `CancelPdb` is
  the only path from `archiving` back to `live`.

## Abstractions and intentional mismatches

These keep the state space finite and TLC inside several minutes. They
are not weakenings of the safety properties above.

1. **Discrete clock.** Ticks stand in for days. The checked fragment
   uses `MaxTime = 2`, `DumpWindow = 1`, `PdbWindow = 2`.
2. **Small population.** Two dumps, one PDB, one identity. Customers
   and cases are not partitioned; references are already global, which
   is what the pin rule requires. A second PDB, which would be needed
   to *exhibit* an identity-conflict counterexample, is not in the
   main campaign; uniqueness and `IdentityFree` are still checked.
3. **Intake phases.** `receiving`, `sealed`, and `quarantined` are not
   individual dump records. A boolean `intakePending` stands for
   “some intake or import is still waiting for inspection,” which is
   the first conjunct of `Link-Ready`.
4. **Linkage fragment.** The checked `SetLinkage` writes only
   `readyKeys` and `parseFail`. `unindexed` and `unverified` have the
   same `Link-Ready` effect as `parseFail`; `readyEmpty` is
   non-blocking, like `readyKeys`, and simply contributes no key.
5. **Single deadline value.** An operator may assign `purge_at = 1`
   only, which is enough to test ownership (LRU cannot claim a dump
   with a non-null deadline; the deadline path can fire once due,
   including in off and preview, and archives rather than deletes)
   and to test that restore does not drop or postpone that deadline.
6. **Modes fixed per run.** Mid-run switches are not in `Next`. All
   three modes, and mixed pairs, are still checked from the initial
   state. `PreviewPurity` is a predicate on the *current* mode, so a
   mid-run switch would be the same check against a different starting
   mode.
7. **Scheduler bookkeeping.** Batch budget, alternation turn, retry
   clocks, and a pass program counter are omitted, as in the design
   note's theorems. Scheduler actions interleave freely with operator
   and client actions, which is at least as general as one frozen-time
   pass plus concurrent environment steps.
8. **Readers.** At most one reservation per object (a set, not a bag).
   Touch event time is the current clock; late events with
   `t_e < clock` are not generated (they would still go through `max`).
9. **Reports.** A boolean “has a fresh analysis report” stands in for
   a finite set of report identifiers. Replay of an identical analysis
   is not an action. The flag is retained through `FinishDump` and
   through restore.
10. **Reconciliation.** There is no separate `Reconcile` action. The
    dynamics never create a live row with missing bytes or an
    unexplained orphan, so “do not invent an LRU receipt for an
    unexplained absence” holds vacuously. Interrupted `archiving`
    objects can still be finished by `FinishDump` / `FinishLruPdb`.
11. **Identity and ingest.** Restore and reuse are in place, under the
    same identifier. The model does not mint a fresh artifact ID.
    Identity uniqueness among live and archiving PDBs is an invariant.
    Automatic reuse requires a *new* recorded edge; a standing
    cold-live edge does not by itself restore an archived PDB.
12. **Preview observation.** The paper's `Preview-Dump` and
    `Preview-Pdb` rules are stuttering (`sigma' = sigma`) and are
    omitted from `Next`. Preview purity is the statement that no
    automatic *archive* intent is written.
13. **Out of scope, as in the proposal.** EXE/DLL automatic retention,
    byte or count caps, disk-pressure shortening of windows, legal
    hold, per-coverage windows, HTTP status codes, crash/filesystem
    retry clocks, a destroy-forever path, and a separate archive
    volume.

No safety property from the design note was dropped or weakened to
obtain a green run. `RestoreFromArchived` and
`DeadlinePreservedOnRestore` were added for this revision.
`BeginPrecedesFinish` is the intended statement: an `archived` state
is *reached* only from `archiving`. Live serving after a finished
archive is restored only by the restore/reuse actions, not by finish
running backwards.
