--------------------------- MODULE LRURetentionViz ---------------------------
(***************************************************************************)
(* A deliberately tiny fragment of LRURetention, used only to dump a       *)
(* readable TLC state graph.  It is not a substitute for the checked       *)
(* model in LRURetention.cfg, and it is not a live-system trace.           *)
(*                                                                         *)
(* Next is restricted to Tick, SetRelease, SetDeadline, FirstRef,          *)
(* ReleaseReader, and the dump/PDB archive protocol, plus restore and reuse.  One dump, one PDB,     *)
(* MaxTime = 1.                                                            *)
(***************************************************************************)

EXTENDS LRURetention

VizNext ==
  \/ Tick
  \/ \E d \in DumpIds: SetRelease(d)
  \/ \E d \in DumpIds: \E tpi \in DeadlineTimes: SetDeadline(d, tpi)
  \/ \E d \in DumpIds: \E p \in PdbIds: FirstRef(d, p)
  \/ \E o \in ObjectIds: ReleaseReader(o)
  \/ \E d \in DumpIds: BeginDeadline(d)
  \/ \E d \in DumpIds: BeginLruDump(d)
  \/ \E d \in DumpIds: FinishDump(d)
  \/ \E p \in PdbIds:  BeginLruPdb(p)
  \/ \E p \in PdbIds:  ExplicitPdb(p)
  \/ \E p \in PdbIds:  FinishLruPdb(p)
  \/ \E p \in PdbIds:  FinishExplicitPdb(p)
  \/ \E p \in PdbIds:  CancelPdb(p)
  \/ \E d \in DumpIds: RestoreDump(d)
  \/ \E p \in PdbIds:  RestorePdb(p)
  \/ \E d \in DumpIds: \E p \in PdbIds: ReusePdb(d, p)

VizSpec == Init /\ [][VizNext]_vars

\* A compact view used only when post-processing a dump; the checked
\* next-state relation above does not itself collapse states.
VizLabel(d, p) ==
  <<clock,
    dumpMode, pdbMode,
    dumpPhase[d], dumpDisp[d], dumpDeadline[d],
    pdbPhase[p], pdbTrigger[p],
    dumpUse[d], pdbUse[p],
    refs, readers, receipts>>

=============================================================================
