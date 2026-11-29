# Time-window LRU retention for dumps and PDBs

**Status** — Proposed for review against `a848df7` (PR #1).

Keep a dump for at least 30 days after its last use and a PDB for at least
90 days after its last use. Apply these windows only when the operator enables
automatic retention. Once a window expires, archive the least recently used
eligible objects first: they leave the live catalog and live download / SymSrv
paths, but vault bytes stay in the vault, marked archived, and analysis
reports stay associated with the archived dump. LRU skips a dump awaiting
analysis or report review. A PDB stays in live serving while any retained
live dump that is still inside its own inactivity window references it,
including across customers and closed cases. A retained dump whose window has
already expired does not pin the PDB. An operator can still set a dump
deadline or explicitly archive a symbol.

The retention *outcome* of this proposal is archive, not destroy. At the
review base, the shipped scheduler still purges and deletes, as described
below. This revision does not add a destroy-forever path or a new archive
volume or object-storage tier. Archival ends live serving; it does not
free vault space. Archived dumps and PDBs can return to live serving by
reusing the retained vault bytes and, for dumps, the retained analysis
reports, in place, under the same identifier. No re-ingest and no fresh
ID are required for that reuse.

## Current behavior

| Area | Behavior at the review base |
| --- | --- |
| Dumps | `PUT /api/v1/dumps/:dumpId/retention` sets a future `purge_at` from the server clock for an `available` or `rejected` dump. The periodic job defaults to 60 seconds and attempts at most 32 dumps per run, finishing interrupted purges first. Coverage-specific retention defaults are deferred. [README](../../README.md), [architecture](../architecture.md), [scheduler](../../src/recovery/retention.ts), [runtime settings](../../src/main.ts) |
| Dump purge | `BeginPurge` commits `deleting` and disables new downloads. `FinishPurge` removes vault bytes, then commits the `deleted` tombstone and deletes the dump's analysis rows. Canonical rich details cascade with their compact rows. Startup reconciliation finishes interrupted deletion. [Engine](../../src/engine/dump-ledger-engine.ts), [ledger](../../src/ledger/sqlite-ledger.ts), [recovery](../../src/recovery/reconcile.ts), [rich reports](../rich-reports.md) |
| Symbol store | Milestones 1–3 shipped, including PDB and EXE/DLL ingest, dump linkage, and optional PDB transfer. The server parses a PDB's GUID and age from its bytes and takes its basename from the ingest filename. Ingest deduplicates the resulting identity within the artifact kind. Compressed `.pd_` storage and automatic symbol retention were v1 non-goals. [Symbols design and milestones](../symbols-design.md), [identity parser](../../src/symbols/identity.ts) |
| Symbol purge | Symbols are exempt from dump retention. An operator with `symbols.purge` can delete a referenced artifact. The UI warns that resolution will stop. The engine unlinks the artifact **before** the SQLite transaction removes its row and records `PurgeSymbol`. A crash between those operations can leave a row pointing at missing bytes. The current startup reconciler visits dumps. [Confirmation](../../frontend/src/features/symbols/SymbolsPage.tsx), [purge route](../../src/http/routes/symbol-admin-routes.ts), [engine](../../src/engine/dump-ledger-engine.ts) |

## Eligibility and ordering

Use one UTC server timestamp per scheduling pass. A day is 86,400 seconds.
An object is cold at the first instant `last_used_at + window_days × 86,400s <= now`.
Expiry makes it a candidate. The job can run late, and a protection can keep
an object in live serving indefinitely. Within each kind, order candidates by
`(last_used_at ASC, immutable ID ASC)`. LRU controls which expired object is
archived first even when thousands expire together. The first version has no
byte or count cap. Disk pressure raises an alert and cannot shorten a window.
Because archival retains vault bytes, disk pressure is not relieved by this
feature.

| Object | Start of recency | Activity that advances it |
| --- | --- | --- |
| Dump | Local acceptance, or rejection with retained vault bytes | An authorized content GET successfully opens and size-checks the vault object. A fresh compact analysis or first attachment of canonical detail commits. Releasing a dump for automatic archive starts a fresh review window. Restoring an archived dump to live serving also advances last-use, so the dump starts a fresh inactivity window. |
| PDB | First successful local seal of this artifact | A SymSrv GET resolves the exact PDB and opens its bytes for serving on either listener. Accepting a dump that first records a matching reference also counts. Operator restore of an archived PDB, and automatic reuse of an archived PDB when a live dump records a matching identity, also advance last-use and start a fresh inactivity window. |

“Used” on the read path means a successful server-side open. A client can
disconnect afterward. The server cannot observe a debugger's local cache hit
or prove that a debugger used the PDB to unwind a stack. Catalog browsing,
report listings, HEAD probes, conditional 304s, misses, failed opens,
identical analysis replays, duplicate ingest and backup/export scans do not
refresh either clock. A page refresh or a nightly re-upload must not keep a
release build forever. [Dump download](../../src/http/routes/dump-routes.ts),
[SymSrv serving](../../src/http/routes/symbol-routes.ts)

Store a UTC timestamp and last-use reason per object in SQLite. Update with
`max(stored, event_time)` so a late event or backward clock step cannot shorten
recency. Record lifecycle, reference and report uses in the transaction that
caused them. On reads, take a reader reservation, open and validate the
object, then persist the touch before handing bytes to the HTTP response. A
failed touch closes the reader and fails the request. Both symbol listeners
must use this same path. This costs one short indexed write per served open
and avoids losing recent uses on restart. Keep individual SymSrv hits out of
the audit feed. Live content GET and SymSrv opens apply only to objects that
are still in live serving, not to objects already `archiving` or `archived`.

## Which objects may be archived

**Dumps and reports.** Add one durable disposition to each available dump.
Default to **Work needed** at acceptance, import and migration. Only an
operator with `retention.manage` can choose **Release for automatic archive**.
The confirmation lists the compact reports and rich details that will remain
associated with the archived dump — they are not destroyed — and asks the
operator to confirm that all needed analyses and report work for *live
serving* are complete or waived, so the dump may leave the live catalog.
A completed report from one analyzer cannot answer that question for other
analyzers. A Case can close and resume, and write-back is optional. Neither
a case transition nor the mere presence of a report releases a dump. There
is no existing legal-hold entity in the ledger. This disposition governs
LRU eligibility only. The Work needed / Release gate is retained: automatic
archive must not take a dump out of live serving while review is still in
progress. [Case workflow](../../CONTEXT.md),
[analysis write-back](../analyzer-integration-design.md)

Before queueing reanalysis or requesting a missing report, set **Work
needed** again. Expose that operation to operators and a narrowly authorized
analyzer for its target dump. An analyzer can protect work but cannot release
it. Return any explicit deadline with the result so the caller can detect
when its work would overrun the deadline. The change must succeed before the
external job starts. Fresh report
writes also return the disposition to **Work needed** for review. An idle
or crashed analyzer therefore leaves evidence in live serving. Rejected dumps
with vault bytes can age out from rejection, since they cannot receive
analysis write-back. Skip byte-free transfer failures, already-archived
records, and, at the review base, existing deletion tombstones.
Receiving, sealed and quarantined dumps remain the intake reconciler's
responsibility.

**PDB references.** Build a reverse index of
`(debug_file, canonical_debug_id, dump_id)` from the inspector's recorded
module facts. Use the store's exact basename and uppercase GUID/age
convention. Include system modules and every Case. Key the reference by
identity so a dump can arrive before a PDB, and so a later matching ingest
or restore still matches the same key. Write the edges with acceptance or import and keep them for
audit through `archiving` and the archived record. Their contribution to automatic
PDB retention is described below.

The index must distinguish an inspected dump with no resolvable PDB
identities from an unindexed dump. Suppress automatic PDB claims while
intake or import is waiting for inspection, or while any retained analyzable
dump has legacy, unreadable or unverified linkage. Re-inspect legacy bytes
in bounded batches. Surface unresolved rows and the reason for the pause.
For new inspections, distinguish an absent CodeView identity from a parse
failure that could conceal one. An absent identity supplies no usable store
key. A parse failure keeps the uncertainty visible and blocks automatic PDB
archive until resolved or the dump itself is archived. The existing best-effort coverage
display alone cannot certify an empty reference set. [Inspector](../../src/inspection/minidump-inspector.ts),
[linkage history](../symbols-design.md)

Only a retained *live* dump that is still inside its dump window is a **warm
reference**. Count references across customers and Cases, and through
`archiving` only while that dump remains warm. A cold retained dump, a
finished archive and, at the review base, a deletion tombstone do not pin
the PDB. Release the retention-index edge in the same commit as
`FinishArchive`. Retention-index edges stay with the archived record for
audit and so they can be re-attached on restore; they do not pin while
the dump is archived, because an archived dump is not retained.

This means a still-retained dump under **Work needed** can lose *live* PDB
serving once that dump is itself cold and no warm reference or remaining PDB
window keeps the artifact in the live catalog. The PDB bytes remain in the
vault as archived and can be returned to live serving without re-ingest:
an operator can restore the PDB, or a live dump that records a matching
identity can reuse it automatically. That tradeoff is intentional:
unreleased dumps must not hold shared PDBs in live serving indefinitely.

For example, a 120-day-idle PDB shared by two dumps is unpinned as soon as
both dumps are cold, even if they are still retained. If one dump was used 10
days ago, the PDB stays live. When that last warm reference goes cold or is
archived, the PDB can enter the next pass immediately if it is itself cold.
Going cold does not fabricate a new PDB use. A SymSrv hit yesterday would
instead give that PDB another 89 days from its own window, with or without a
warm dump reference.

## Operator intent and archive protocol

| Trigger | Rule |
| --- | --- |
| Explicit dump deadline | Any non-null `purge_at` owns the schedule for that dump. LRU cannot archive it earlier or postpone it through use, **Work needed**, or **Release**. Once due, the scheduler begins archive, in every mode, including off and preview. Show the deadline and that the dump will leave live serving, with vault bytes and analysis reports retained, when assigning a date or requesting more work. An operator who needs longer must move the deadline before it fires. |
| Automatic dump archive | Require enforcement, a null `purge_at`, an eligible phase, expired recency and, for an available dump, a released disposition. Execute the two-phase archive below. Keep the Case, the archived dump record (identifier, vault bytes and analysis reports) and the audit trail. The object leaves the live catalog and live download paths. |
| Automatic PDB archive | Require PDB enforcement, expired recency, a live artifact, verified linkage and zero warm references: no retained live dump that is still inside its inactivity window may reference the PDB. Cold retained dumps do not block it. EXE/DLL artifacts remain under explicit operator control. |
| Explicit symbol archive | Preserve `DELETE /api/v1/symbols/:artifactId`, its session/CSRF checks and `symbols.purge`. The proposed effect of that action is archive, not delete. Show the number of known retained references and flag incomplete linkage in the confirmation. An operator can still confirm archival of a referenced PDB, including one with warm references. Preserve the module facts and record the actor and impact. |
| Operator restore | An operator with `retention.manage` can restore an `archived` dump, and an operator with `symbols.restore` can restore an `archived` PDB, in place, under the same identifier. Bytes must still be present. A dump returns to **Work needed** (`available`) with its analysis reports still attached. A PDB returns to live SymSrv serving. Recency advances, so restore starts a fresh inactivity window. Restore is allowed in every mode; it is not an automatic LRU claim. It is distinct from mid-`archiving` cancel, which already restores live serving if a warm reference appears before `FinishArchive`. A non-null `purge_at` is kept as-is: restore does not silently drop, clear, or postpone it. If the deadline is still in the future it remains; if it is already due or in the past, the restored dump is immediately due again unless the operator clears or replaces the deadline. |
| Automatic PDB reuse | If a live dump records a matching identity against an `archived` PDB — a first reference or a later dump with the same key — the ledger restores that PDB to live serving automatically, in place, under the same artifact ID, so analysis and SymSrv can reuse the kept bytes. Recency advances. After restore, the usual warm-reference pin rule applies. This is reuse of existing bytes, not an LRU claim, and it runs in every mode, including off and preview. A standing old edge from a dump that remained live and cold does not by itself pull the PDB back, or the pin rule would be undermined; the operator can still restore that PDB explicitly. Restoring a dump republishes its retained module facts and, in the same operation, reuses any matching archived PDB, subject to the identity rule below. |

Use the existing single-writer scheduler. Each pass first retries pending
archives that are ready, then services explicit deadlines, then alternates
cold dumps and PDBs within the remaining batch budget. Carry the turn across
passes for a batch size of one. Push limits into indexed SQLite selection
instead of materializing every due ID and slicing in memory. Give failed
archive commits a retry time and backoff so one stuck intent cannot consume
every pass. For example, with one dump slot left, archive a released dump
idle for 70 days before one idle for 40 days. A released dump used 10 days
ago cannot take that slot. At claim time, recheck the current mode, recency,
disposition, phase, deadline and, for a PDB, the current set of warm
references in the same SQLite write transaction as the archive intent. A
preview is never an archive queue.

For dumps, use `BeginArchive → FinishArchive`. For symbols, add a durable
`archiving` state and record the trigger and artifact ID before finish.
All live serving and live listing paths must respect it. Reserve the
identity until completion so ingest cannot deduplicate against an archiving
artifact. After `FinishArchive`, ingest that matches an archived identity
restores that artifact in place and does not mint a new ID. Restore never
allocates a fresh dump or artifact identifier or leaves a dead archived
twin. A live or archiving occupant of the same identity blocks restore of
an older archived row, and also blocks a second live occupant. Keep a
completion receipt keyed by the identifier; a later restore does not drop
it, and a later archive of the same object may complete against that
history.

1. Admit readers and archive under the same single-process gate. An automatic
   claim skips an active reader. A committed explicit intent rejects new
   live opens and lets existing streams drain. Release reservations on EOF,
   abort and error. Exclude in-progress archive from active transfer
   snapshots in both directions so an export of the live catalog cannot
   observe a torn state.
2. Do not unlink vault bytes. `BeginArchive` disables new live downloads and
   live serving. For an automatic PDB intent delayed by an error, check warm
   references and inspection readiness again immediately before
   `FinishArchive` under the gate. If protection arrived and bytes still
   exist, cancel the intent and restore *live* serving. Serialize the final
   check and finish with publication of dump references. A dump arriving
   after archival can legitimately miss live serving until the PDB is
   restored or automatically reused; the PDB bytes remain in the vault as
   archived and can be reused in place without re-ingest.
3. Finish only after the archived state is durably committed. Vault bytes
   remain in the vault, marked archived. Analysis reports remain associated
   with the archived dump. A crash before that commit leaves a retryable
   `archiving` intent. An unexplained missing file with an outstanding
   intent is an integrity alarm, not a successful completion, and must never
   earn an LRU archive receipt. Record one completion and count the object
   once. Explicit symbol archive returns 204 on completion or replay of a
   completed ID. A still-in-progress archive returns 202 with `Retry-After`.
   The Symbols page waits for confirmation of completion before reporting
   success. Unknown IDs retain their 404.
4. Before enabling listeners or the scheduler, reconcile dump and symbol
   intents. Resume interrupted archives, and alarm on a live row with
   missing bytes. Suppress serving of that row. Inspect symbol staging and
   promoted objects without rows, including an interrupted ingest.
   Quarantine unexplained objects for review and clean proven abandoned
   staging after a grace period. An unexplained absence or orphan must never
   earn an LRU archive receipt.

Do not invent a new archive volume or object-storage tier. Bytes stay in
the vault, marked archived, and are reused in place by the restore and
automatic-reuse paths above.

## Restore and reuse

Restore applies only to a finished `archived` record whose vault bytes are
still present. It is not a way to abort a due `purge_at` early, except by
the existing cancel-during-`archiving` rule, and it cannot be used to
restore a still-live object. Mid-`archiving` cancel remains a separate
path: it drops an uncommitted automatic PDB intent and restores live
serving when a warm reference appears or linkage is no longer ready.

**In place, same identifier.** The restored object keeps its dump or
artifact ID, its vault bytes, and, for a dump, its analysis reports and
historical module facts. The ledger must not mint a second ID and leave
the archived row behind.

**Identity conflict.** At most one live or archiving PDB may occupy a
given identity. Restore or automatic reuse of an archived PDB is blocked
while a different live or archiving artifact already occupies that
identity. Operations should surface the blocking occupant. Ingest should
reuse an archived match in place rather than creating that conflict.

**`purge_at` after dump restore.** Restore does not write `purge_at`. A
still-future deadline continues to own the schedule. A deadline that is
already due or in the past remains due: the restored dump can enter
`BeginArchive` again on the explicit path, in every mode, unless the
operator clears or replaces the deadline first. Recency advance on
restore does not postpone that deadline.

## Configuration and operator feedback

| Proposed startup setting | Default | Meaning |
| --- | --- | --- |
| `DUMP_LEDGER_DUMP_LRU_MODE`, `DUMP_LEDGER_PDB_LRU_MODE` | `off` each | Independent `off`, `preview` and `enforce`. Preview computes the same candidates and blockers without claiming objects. |
| `DUMP_LEDGER_DUMP_LRU_DAYS` | `30` | Inactivity window for dump bytes across coverage classes. |
| `DUMP_LEDGER_PDB_LRU_DAYS` | `90` | Longer reuse window for shared release artifacts that can be costly to recover. |
| Existing `DUMP_LEDGER_RETENTION_INTERVAL_MS`, `DUMP_LEDGER_RETENTION_BATCH_SIZE` | `60000`, `32` | One interval and one per-pass object budget across deadlines, retries and both LRU kinds. |

Accept whole window lengths from 1 to 3,650 days. Reject unknown modes and
invalid numbers at startup. Changing a window recalculates eligibility from
stored use times. Preview a reduction before enforcing it. Turning LRU off
stops new automatic *archive* claims. Recovery of committed intents,
processing of explicit deadlines, operator restore, and automatic PDB
reuse of archived bytes continue in every mode. Preview is never an
archive queue; automatic reuse is not an LRU claim.

On **Operations**, show effective settings, the time of the last pass,
candidate counts and bytes by kind, the oldest candidate, and counts blocked
by each protection, including PDBs pinned only by warm dump references and
PDBs whose remaining references are all cold. List archived dumps and PDBs
and offer restore. On dump and symbol detail,
show the actual last-use reason and time, earliest LRU eligibility, explicit
deadline if any, archived or live state, and why the object is protected or
why a restore is blocked (for example a live identity occupant, or a
still-due `purge_at` that will fire again after restore). Distinguish an
estimate from a scheduled deadline. Use the existing staff permission and
CSRF model for disposition changes and archives. Dump restore uses
`retention.manage`. PDB restore uses a new `symbols.restore` permission;
the shipped API today exposes only `DELETE` and `symbols.purge` for
explicit symbol removal, and those remain the archive path.

Audit disposition changes, archive intent, cancellation, completion,
operator restore and automatic PDB reuse with
target ID, actor, trigger (deadline, operator, LRU, or reuse), decision time,
window and last-use basis where applicable. Automatic reuse belongs in this
audit trail, not in the noisy per-hit SymSrv feed. Reuse the existing dump
transition events. Record report counts at dump archive and dump restore
(reports remain associated)
and the known reference count for explicit PDB archive or restore. Expose
aggregate bytes archived (still retained in the vault), restores, retries,
oldest pending intent, unresolved linkage and integrity alarms. Keep report
content, file paths, credentials and per-reader identifiers out of retention
telemetry.

## Migration, qualification and rollback

1. Add the recency fields, disposition, identity index, linkage status,
   symbol intent and completion receipt. Install the write paths before
   starting the backfill. Track uses in all three modes so the first preview
   includes actual local activity. Give existing and imported objects a full
   window from first local observation. Label this initial timestamp as a
   seed. Backfill only unset values so a restart or concurrent touch cannot
   be overwritten. Preserve
   explicit deadlines verbatim and default available dumps to **Work needed**.
   Rebuild local linkage on import. Keep disposal authorizations local to the
   installation.
2. Run each kind in preview on a local fixture ledger with controlled time.
   Compare predicted and actual decisions on a disposable copy. Exercise
   the exact expiry boundary, LRU ties with a batch of one, both listeners,
   a shared PDB across Cases, a PDB arriving after its dump, incomplete old
   facts, a PDB referenced only by cold **Work needed** dumps, a remaining
   warm reference that must keep the PDB in live serving, report
   attachment/replay, an operator deadline inside and outside the window,
   and explicit archive of a referenced PDB. Also exercise operator
   restore of an archived dump and PDB, automatic PDB reuse when a new
   live dump records a matching identity, restore of a dump whose
   `purge_at` is still in the future and of one already due, a restore
   blocked by a live identity occupant, and the distinction between
   mid-`archiving` cancel and restore from `archived`.
3. Inject crashes after intent and before the completion commit. Restart
   twice. Check lookup results (the object has left the live catalog),
   filesystem presence (vault bytes remain), reports still associated with
   the archived dump, receipts and counters. Race a fresh use, a new
   matching reference that should reuse an archived PDB, a transfer and a
   reader abort against selection.
   Extend the lifecycle and transfer models for the new `archiving` and
   `archived` states and for in-place restore and reuse, and check
   automatic-archive guards, disabled live serving, restore, and replay.
   Regenerating model-interface evidence is a future
   maintainer action.
4. Enable a kind only after preview explains the candidate set and recovery
   checks pass. An operator can return it to preview immediately on restart.
   Keep the recovery-capable binary until intents drain before considering a
   downgrade. Because vault bytes and analysis reports are retained in the
   archived state, this feature does not destroy content. Restore and
   automatic reuse return those retained bytes (and dump reports) to live
   serving in place. A v1 transfer bundle cannot rebuild rich reports
   from a bundle that never contained them.
   Qualification uses local fixtures and failure injection and
   requires no live win10 deployment. [Transfer limits](../rich-reports.md)

## Alternatives, non-goals and review questions

- **Fixed age from ingest** would archive a dump used yesterday and a shared
  PDB used by many retained dumps. A sliding window and a separate reference
  check cover both cases.
- **A hard storage cap** could free space faster by sacrificing recently
  used evidence. This proposal accepts temporary or sustained disk pressure
  when all remaining live-serving bytes are protected, and archival itself
  does not free vault space. Pinning a PDB to every retained dump,
  including cold **Work needed** dumps, would avoid later live-serving
  symbol misses on unreleased evidence, but those dumps could hold shared
  PDBs in the live catalog indefinitely.
  **Per-download audit events** would let busy debugger traffic dominate the
  operator event feed.
- Automatic EXE/DLL retention, `.pd_` compression, per-coverage or
  per-customer windows, report-only archival, legal-hold administration,
  debugger cache eviction, a destroy-forever path, and a
  separate archive volume or object-storage tier are outside this proposal.
- Do 30 days for dumps and 90 for PDBs match the investigation
  and release-support cycles? Is per-dump release practical, or do operators
  need a bulk review on Case closure? If unidentified legacy modules routinely
  block PDB archival, what evidence would justify clearing that uncertainty?
  Preview can quantify bytes pinned only by warm references, bytes of PDBs
  that would leave live serving while still referenced by cold retained
  dumps, and review volume before changing these defaults. Should a
  restored dump keep an already-due `purge_at`, as this proposal requires,
  or should restore refuse until the operator clears it? Is automatic PDB
  reuse on a newly recorded live reference the right default, including in
  off and preview?
