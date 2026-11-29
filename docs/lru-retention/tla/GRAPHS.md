# Graphs of the LRU retention TLA+ model

These figures are derived from the design specification
`LRURetention.tla`. They are **not** a live-system trace, and they are
**not** a rendering of the checked enforce/enforce space (27,803,640
distinct states). That space is too large to draw. The proposed
retention outcome shown here is **archive, not delete**: vault bytes
and analysis reports are retained; objects leave live serving; and
archived objects can be restored in place, without re-ingest.

Render any `.dot` file with Graphviz 2.x:

```bash
cd graphs
dot -Tsvg -o lru-protocol-dump.svg lru-protocol-dump.dot
```

The SVGs checked in here were produced that way on 29 November 2026
(Asia/Shanghai), with Graphviz 2.42.4 (`dot`). The 18-node TLC figure
was piped through `unflatten -f -l 4` before `dot`, to reduce width.

## Primary figures — action and control-flow (from the spec)

These three graphs were written by hand from the `Next` relation and
the action preconditions in `LRURetention.tla`. Nodes are actions,
phases, dispositions, modes, and eligibility predicates (CandD,
ClaimableD, DueD, CandP, ClaimableP, WarmRef, HasWarmRef,
LinkageReady, IdentityFree). Bold edges are protocol order; dashed
edges are guards or recency/environment influence.

The dump protocol keeps the four stacked stages (modes, lifecycle,
eligibility, two-phase archive) and adds a compact fifth restore
stage, with no wrap-around guard edges.

| File | What it shows | Size (as rendered) |
| --- | --- | --- |
| `graphs/lru-protocol-dump.dot` + `.svg` | **Dump protocol** (four stacked stages plus a compact restore stage; guards written on the eligibility boxes; notes in a bottom legend). Modes (off / preview / enforce). Work needed ↔ Released via SetRelease (“Release for automatic archive”), SetWork, and Analyze; RejectDump. Eligibility: Work needed with a null `purge_at` is never CandD; Released or rejected and dump-cold with a null deadline is CandD; ClaimableD additionally requires enforce; DueD is the explicit-deadline path, runs in every mode, and archives rather than deletes. Two-phase archive: BeginLruDump or BeginDeadline → archiving → FinishDump → archived (vault bytes, reports, and index edges retained). RestoreDump, in every mode, returns the archived dump to Work needed under the same identifier; `purge_at` is left unchanged even if already due. | 26 nodes, 27 edges; ~1654×3077 px PNG |
| `graphs/lru-protocol-pdb.dot` + `.svg` | **PDB protocol and pin rule.** A PDB is pinned only by a WarmRef: a retained live dump still inside its own dump window. Cold retained dumps, including Work needed past the dump window, and finished archives do not pin. ClaimableP requires enforce, PDB-cold, LinkageReady, and no warm reference. BeginLruPdb → archiving (lru) then either FinishLruPdb (final recheck; bytes stay present) or CancelPdb (restore live serving if a warm reference appeared or linkage is no longer ready). ExplicitPdb is allowed even with warm references and is not cancelled; it finishes with FinishExplicitPdb. FirstRef / AddRef may arrive while the PDB is still archiving. From `archived`, RestorePdb (operator) and ReusePdb (a live dump newly records a matching identity) return the PDB to live serving in place; both run in every mode, require IdentityFree, and are not LRU claims. | 30 nodes, 33 edges; ~3333×1754 px PNG |
| `graphs/lru-recency-pin.dot` + `.svg` | **Recency, warmth, and the pin rule.** What advances last-use (`max(u, clock)`): TouchDump, Analyze, SetRelease, and RestoreDump for dumps; TouchPdb, FirstRef, RestorePdb, ReusePdb, and dump-restore bundled reuse for PDBs. What does not: SetWork, AddRef, and the unmodeled paths (HEAD, 304, catalog, failed open, identical analysis replay, duplicate ingest). Tick does not write `u` but may make an object cold. Recency advance on restore does not postpone `purge_at`. WarmRef and HasWarmRef, and the cold-unpin consequence. A finished archive does not pin; index edges may remain for restore, but they do not pin while the dump is archived. | 34 nodes, 36 edges; ~2586×2612 px PNG |

Companion `.png` files sit next to each SVG.

## Optional TLC state-graph fragment

The full safety campaign was re-run for the restore/reuse revision. A
**tiny** fragment, `LRURetentionViz.tla` with `graphs/LRURetentionViz.cfg`,
keeps one dump, one PDB, `MaxTime = 1`, both windows equal to 1, both
modes enforce, and Tick, SetRelease, SetDeadline, FirstRef,
ReleaseReader, the archive-protocol actions, and RestoreDump /
RestorePdb / ReusePdb.

TLC reported **595 distinct states**, 1,613 generated, diameter 13, in
under a second (the raw viz TLC log is not checked in; the counts are recorded here). A direct
`-dump dot,colorize,actionlabels` of those 595 states, even with
compact labels, is not usable as a reading figure. That compact DOT is
kept as `graphs/lru-states.dot` for exploration; it is not shipped as
an SVG.

What is shipped as an SVG is a **collapsed** view:

| File | What it shows | Size |
| --- | --- | --- |
| `graphs/lru-states-phase.dot` + `.svg` | States that agree on dump phase, dump disposition, and PDB phase are merged (×N is how many of the 595 concrete states land in the class). 18 protocol classes, 62 actions between them, plus a four-node legend. You can see SetRelease, the two-phase dump archive, explicit vs LRU PDB archive, CancelPdb restoring live serving, FinishDump, and RestoreDump / RestorePdb / ReusePdb returning archived objects to live serving. Self-loops such as Tick, which do not change the phase class, are omitted. This is still the design model, not a live-system trace. | 22 nodes (18 + legend), 62 edges; ~4010×1873 px PNG |

How it was produced:

```bash
java -Xmx2G -XX:+UseParallelGC -cp tla2tools.jar tlc2.TLC \
  -config graphs/LRURetentionViz.cfg \
  -workers 4 -checkpoint 0 -cleanup \
  -dump 'dot,colorize,actionlabels' graphs/lru-states-raw.dot \
  LRURetentionViz.tla

python3 graphs/compact_states.py graphs/lru-states-raw.dot \
  graphs/lru-states.dot graphs/lru-states-collapsed.dot
# The readable figure is the phase collapse, written as
# graphs/lru-states-phase.dot and rendered with:
unflatten -f -l 4 graphs/lru-states-phase.dot | dot -Tsvg -o graphs/lru-states-phase.svg
```

`graphs/compact_states.py` is the helper that shortens TLC labels and
builds the collapsed views, including the 18-class phase figure.
