---------------------------- MODULE LRURetention ----------------------------
(***************************************************************************)
(* TLA+ model of the proposed DumpLedger time-window LRU retention         *)
(* feature.  This formalizes the design proposal only; the feature is      *)
(* not implemented or deployed, and this specification is not an           *)
(* implementation claim.                                                   *)
(*                                                                         *)
(* Sources followed:                                                       *)
(*   - proposal/lru-retention (box copy: /workspace/lru/lru-retention-     *)
(*     proposal.md)                                                        *)
(*   - PFPL design note /workspace/lru-paper/lru-retention.tex             *)
(*                                                                         *)
(* Pin rule (Ayden's correction): a PDB is pinned only by a retained       *)
(* live dump that is still inside its own dump inactivity / keep window    *)
(* (a warm reference).  A cold retained dump, including a Work needed      *)
(* dump past its dump window, does not pin the PDB.  Finished archives     *)
(* do not pin either.                                                      *)
(*                                                                         *)
(* Retention outcome is archive, not destroy.  BeginArchive (the           *)
(* BeginDeadline / BeginLruDump / BeginLruPdb / ExplicitPdb actions)       *)
(* disables new live downloads and live serving.  FinishArchive            *)
(* (FinishDump / FinishLruPdb / FinishExplicitPdb) commits a durable       *)
(* archived state.  Vault bytes stay present.  Analysis reports stay       *)
(* associated with the archived dump.  Objects leave the live catalog.     *)
(* There is no destroy-forever path and no separate archive volume.        *)
(*                                                                         *)
(* Restore and reuse return an archived object to live serving in place,   *)
(* under the same identifier, without re-ingest.  RestoreDump /            *)
(* RestorePdb are operator actions, allowed in every mode.  ReusePdb is    *)
(* automatic when a live dump newly records a matching identity against    *)
(* an archived PDB; it is reuse of existing bytes, not an LRU claim, and   *)
(* also runs in every mode.  A live or archiving occupant of the same      *)
(* identity blocks restore or reuse of an archived row.  Restore does      *)
(* not write purge_at.                                                     *)
(*                                                                         *)
(* Time is an abstract discrete clock (natural-number ticks) with a        *)
(* small finite bound for TLC, rather than literal 86,400-second days.     *)
(* The recommended 30-day dump and 90-day PDB windows are represented by   *)
(* the constants DumpWindow and PdbWindow with DumpWindow < PdbWindow.     *)
(* There is no v1 byte or count cap; disk pressure is not a control        *)
(* input and cannot shorten a window.                                      *)
(*                                                                         *)
(* Scheduler batch budget, alternation turn, retry backoff, HTTP status,  *)
(* and crash/orphan reconcile states are abstracted.  Scheduler actions    *)
(* interleave freely with operator and client actions, which is at least   *)
(* as general as one frozen-time pass plus concurrent environment steps.   *)
(* Safety theorems of the design note are therefore checked under a        *)
(* weaker scheduling assumption.                                           *)
(***************************************************************************)

EXTENDS Integers, FiniteSets, TLC

CONSTANTS
  DumpIds,       \* finite set of dump identifiers
  PdbIds,        \* finite set of PDB identifiers
  Identities,    \* identity keys (store basename + uppercase GUID/age)
  MaxTime,       \* maximum clock value; Tick is disabled at the bound
  DumpWindow,    \* w_d in ticks (paper: 30 days)
  PdbWindow,     \* w_p in ticks (paper: 90 days)
  NoDeadline,    \* formal bot / null purge_at (model value, not a time)
  DeadlineTimes, \* subset of Time that SetDeadline may write (TLC bound)
  UsedLinkages,  \* subset of linkage statuses SetLinkage may write
  DumpMode,      \* mu_d, fixed for a TLC run (all three values are checked)
  PdbMode        \* mu_p, fixed for a TLC run

ASSUME
  /\ DumpIds # {}
  /\ PdbIds # {}
  /\ Identities # {}
  /\ MaxTime \in Nat
  /\ DumpWindow \in Nat \ {0}
  /\ PdbWindow \in Nat \ {0}
  /\ NoDeadline \notin (0 .. MaxTime)
  /\ DeadlineTimes \subseteq (0 .. MaxTime)
  /\ DumpMode \in {"off", "preview", "enforce"}
  /\ PdbMode  \in {"off", "preview", "enforce"}

(***************************************************************************)
(* Auxiliary sorts, matching Definition "Modes, phases, and auxiliary      *)
(* sorts" of the design note, with one intentional abstraction: intake     *)
(* phases (receiving, sealed, quarantined) are not individual dump         *)
(* records.  A boolean intakePending stands for "some intake or import     *)
(* is still waiting for inspection," which is exactly the first conjunct   *)
(* of Link-Ready.                                                          *)
(***************************************************************************)

Modes         == {"off", "preview", "enforce"}
DumpPhases    == {"available", "rejected", "archiving", "archived"}
PdbPhases     == {"live", "archiving", "archived"}
Dispositions  == {"Work", "Release"}
Linkages      == {"unindexed", "readyEmpty", "readyKeys", "parseFail",
                  "unverified"}

ASSUME UsedLinkages \subseteq {"unindexed", "readyEmpty", "readyKeys",
                               "parseFail", "unverified"}
Vaults        == {"present", "absent"}
DumpTriggers  == {"none", "lru", "deadline"}
PdbTriggers   == {"none", "lru", "explicit"}

Time          == 0 .. MaxTime
Deadlines     == Time \cup {NoDeadline}
ObjectIds     == DumpIds \cup PdbIds

VARIABLES
  dumpMode,       \* mu_d : independent dump LRU mode
  pdbMode,        \* mu_p : independent PDB LRU mode
  clock,          \* frozen-pass server time t, advanced only by Tick
  dumpPhase,      \* phi
  dumpDisp,       \* delta  (Work needed | Release for automatic archive)
  dumpUse,        \* u      (last-use / recency)
  dumpDeadline,   \* pi     (optional explicit purge_at; due outcome is archive)
  dumpLink,       \* L      (linkage status)
  dumpVault,      \* V
  dumpReport,     \* whether a fresh analysis report is attached (A nonempty)
  dumpTrigger,    \* how an archiving dump was claimed (lru | deadline)
  pdbPhase,       \* psi
  pdbUse,         \* u
  pdbKey,         \* kappa
  pdbVault,       \* V
  pdbTrigger,     \* none | lru | explicit  (elided flag in the paper)
  refs,           \* R \subseteq Identities \X DumpIds  (retention index)
  readers,        \* rho : at most one reservation per object
  receipts,       \* K : completion receipts
  intakePending   \* abstracts outstanding intake / import inspection

vars == <<dumpMode, pdbMode, clock,
          dumpPhase, dumpDisp, dumpUse, dumpDeadline, dumpLink,
          dumpVault, dumpReport, dumpTrigger,
          pdbPhase, pdbUse, pdbKey, pdbVault, pdbTrigger,
          refs, readers, receipts, intakePending>>

Max(a, b) == IF a >= b THEN a ELSE b

-----------------------------------------------------------------------------
(* Type invariant and well-formedness (statics: Cfg, DumpRec, PdbRec,      *)
(* State-Wf).                                                              *)
-----------------------------------------------------------------------------

TypeOK ==
  /\ dumpMode \in Modes
  /\ pdbMode \in Modes
  /\ clock \in Time
  /\ dumpPhase    \in [DumpIds -> DumpPhases]
  /\ dumpDisp     \in [DumpIds -> Dispositions]
  /\ dumpUse      \in [DumpIds -> Time]
  /\ dumpDeadline \in [DumpIds -> Deadlines]
  /\ dumpLink     \in [DumpIds -> Linkages]
  /\ dumpVault    \in [DumpIds -> Vaults]
  /\ dumpReport   \in [DumpIds -> BOOLEAN]
  /\ dumpTrigger  \in [DumpIds -> DumpTriggers]
  /\ pdbPhase     \in [PdbIds -> PdbPhases]
  /\ pdbUse       \in [PdbIds -> Time]
  /\ pdbKey       \in [PdbIds -> Identities]
  /\ pdbVault     \in [PdbIds -> Vaults]
  /\ pdbTrigger   \in [PdbIds -> PdbTriggers]
  /\ refs \subseteq (Identities \X DumpIds)
  /\ readers \subseteq ObjectIds
  /\ receipts \subseteq ObjectIds
  /\ intakePending \in BOOLEAN

\* A dump is retained when it still stands as live or mid-archive evidence
\* (Retained in the design note).  A finished archive is not retained
\* and does not pin a PDB.  Intake phases are not modeled as records;
\* a byte-free rejection is not retained.
Retained(d) ==
  /\ d \in DumpIds
  /\ dumpPhase[d] \in {"available", "rejected", "archiving"}
  /\ (dumpPhase[d] = "rejected" => dumpVault[d] = "present")

\* State-Wf plus the record-level implications of DumpRec / PdbRec.
Wf ==
  /\ TypeOK
  \* Completed archive retains vault bytes.  Reports are not cleared.
  /\ \A d \in DumpIds:
       dumpPhase[d] = "archived" => dumpVault[d] = "present"
  /\ \A p \in PdbIds:
       pdbPhase[p] = "archived" => pdbVault[p] = "present"
  /\ \A pair \in refs: pair[1] \in Identities /\ pair[2] \in DumpIds
  \* Retention-index edges may remain on an archived dump for audit and
  \* restore.  They do not pin, because an archived dump is not Retained.
  \* Identity-deduplication: at most one live or archiving PDB occupies a key.
  \* An archived artifact may be restored in place if no live or archiving
  \* twin occupies that key.
  /\ \A p1, p2 \in PdbIds:
       /\ pdbPhase[p1] # "archived"
       /\ pdbPhase[p2] # "archived"
       /\ pdbKey[p1] = pdbKey[p2]
       => p1 = p2
  \* A finished archive carries a completion receipt.  The model never
  \* invents a receipt for an unexplained absence (Reconcile is not a
  \* receipt-forging step).
  /\ \A d \in DumpIds: dumpPhase[d] = "archived" => d \in receipts
  /\ \A p \in PdbIds:  pdbPhase[p]  = "archived" => p \in receipts
  /\ readers \subseteq ObjectIds
  /\ \A d \in DumpIds \cap readers: dumpPhase[d] # "archived"
  /\ \A p \in PdbIds  \cap readers: pdbPhase[p]  # "archived"

-----------------------------------------------------------------------------
(* Coldness, warmth, the pin rule, linkage readiness, and eligibility.     *)
(* These are the static judgments of the design note, as state predicates. *)
-----------------------------------------------------------------------------

DumpCold(d) == dumpUse[d] + DumpWindow <= clock
DumpWarm(d) == dumpUse[d] + DumpWindow >  clock
PdbCold(p)  == pdbUse[p]  + PdbWindow  <= clock
PdbWarm(p)  == pdbUse[p]  + PdbWindow  >  clock

\* Warm-Ref: a retention-index edge, a retained dump, and dump-window
\* warmth.  Counted across the whole ledger (the model does not
\* partition customers or cases).  An archiving dump still pins while warm.
\* A cold retained dump, including Work needed past the dump window,
\* and a finished archive do not derive WarmRef.
WarmRef(p, d) ==
  /\ <<pdbKey[p], d>> \in refs
  /\ Retained(d)
  /\ DumpWarm(d)

HasWarmRef(p) == \E d \in DumpIds: WarmRef(p, d)

\* Link-Ready: no outstanding intake inspection, and no retained
\* available dump with unindexed, parse-failed, or unverified linkage.
\* readyEmpty does not block others; it simply contributes no index key.
\* parseFail blocks, because a concealed identity cannot be ruled out.
LinkageReady ==
  /\ ~intakePending
  /\ \A d \in DumpIds:
       ~(/\ Retained(d)
         /\ dumpPhase[d] = "available"
         /\ dumpLink[d] \in {"unindexed", "parseFail", "unverified"})

\* LRU dump candidate.  Preview and enforce share this predicate.
\* Any non-null purge_at removes the dump from CandD, even if the
\* deadline is already due: due deadlines are judged by DueD and
\* serviced on the explicit path, never as LRU.
CandD(d) ==
  /\ d \in DumpIds
  /\ dumpDeadline[d] = NoDeadline
  /\ dumpVault[d] = "present"
  /\ DumpCold(d)
  /\ \/ dumpPhase[d] = "rejected"
     \/ (dumpPhase[d] = "available" /\ dumpDisp[d] = "Release")

ClaimableD(d) == dumpMode = "enforce" /\ CandD(d)

DueD(d) ==
  /\ d \in DumpIds
  /\ dumpDeadline[d] # NoDeadline
  /\ dumpDeadline[d] <= clock
  /\ dumpVault[d] = "present"
  /\ dumpPhase[d] \in {"available", "rejected"}

\* LRU PDB candidate.  Requires expired PDB recency, a live present
\* artifact, verified linkage, and zero warm references.  Cold retained
\* dumps are invisible to HasWarmRef and do not block CandP.
CandP(p) ==
  /\ p \in PdbIds
  /\ pdbPhase[p] = "live"
  /\ pdbVault[p] = "present"
  /\ PdbCold(p)
  /\ LinkageReady
  /\ ~HasWarmRef(p)

ClaimableP(p) == pdbMode = "enforce" /\ CandP(p)

-----------------------------------------------------------------------------
(* Environment and operator actions (time, recency touches, disposition,   *)
(* deadlines, references, linkage).                                        *)
-----------------------------------------------------------------------------

\* Time advances only by Tick, and never backwards.  At MaxTime the
\* action is disabled so the state space stays finite.
Tick ==
  /\ clock < MaxTime
  /\ clock' = clock + 1
  /\ UNCHANGED <<dumpMode, pdbMode,
                 dumpPhase, dumpDisp, dumpUse, dumpDeadline, dumpLink,
                 dumpVault, dumpReport, dumpTrigger,
                 pdbPhase, pdbUse, pdbKey, pdbVault, pdbTrigger,
                 refs, readers, receipts, intakePending>>

\* Successful authorized dump content GET: server-side open and size
\* check.  Recency is monotone (max).  Catalog browsing, HEAD, 304,
\* failed opens, and backup/export scans have no corresponding action,
\* so they cannot refresh recency.  New live downloads are not modeled
\* once the dump has entered archiving (BeginArchive disables them).
TouchDump(d) ==
  /\ dumpPhase[d] \in {"available", "rejected"}
  /\ dumpVault[d] = "present"
  /\ ~ (d \in readers /\ dumpUse[d] = Max(dumpUse[d], clock))
  /\ dumpUse' = [dumpUse EXCEPT ![d] = Max(dumpUse[d], clock)]
  /\ readers' = readers \cup {d}
  /\ UNCHANGED <<dumpMode, pdbMode, clock,
                 dumpPhase, dumpDisp, dumpDeadline, dumpLink,
                 dumpVault, dumpReport, dumpTrigger,
                 pdbPhase, pdbUse, pdbKey, pdbVault, pdbTrigger,
                 refs, receipts, intakePending>>

\* Successful SymSrv GET that resolves the exact PDB and opens its
\* bytes.  Individual SymSrv hits are not modeled as audit events.
TouchPdb(p) ==
  /\ pdbPhase[p] = "live"
  /\ pdbVault[p] = "present"
  /\ ~ (p \in readers /\ pdbUse[p] = Max(pdbUse[p], clock))
  /\ pdbUse' = [pdbUse EXCEPT ![p] = Max(pdbUse[p], clock)]
  /\ readers' = readers \cup {p}
  /\ UNCHANGED <<dumpMode, pdbMode, clock,
                 dumpPhase, dumpDisp, dumpUse, dumpDeadline, dumpLink,
                 dumpVault, dumpReport, dumpTrigger,
                 pdbPhase, pdbKey, pdbVault, pdbTrigger,
                 refs, receipts, intakePending>>

\* Reader reservation released on EOF, abort, or error (administrative
\* step omitted as a named rule in the paper).
ReleaseReader(o) ==
  /\ o \in readers
  /\ readers' = readers \ {o}
  /\ UNCHANGED <<dumpMode, pdbMode, clock,
                 dumpPhase, dumpDisp, dumpUse, dumpDeadline, dumpLink,
                 dumpVault, dumpReport, dumpTrigger,
                 pdbPhase, pdbUse, pdbKey, pdbVault, pdbTrigger,
                 refs, receipts, intakePending>>

\* First dump to record this identity against an already-sealed artifact
\* advances PDB recency and writes the index edge.  Allowed while the
\* PDB is live or mid-archive with bytes still present, so a newly
\* published warm reference can race an automatic PDB intent and force
\* Cancel-Pdb at the final recheck.  After FinishArchive, a late dump
\* may miss live serving until the PDB is restored or automatically
\* reused; ReusePdb, not this action, writes a new edge against an
\* archived PDB and returns it to live.
FirstRef(d, p) ==
  /\ dumpPhase[d] \in {"available", "rejected"}
  /\ pdbPhase[p] \in {"live", "archiving"}
  /\ pdbVault[p] = "present"
  /\ <<pdbKey[p], d>> \notin refs
  /\ \A d2 \in DumpIds: <<pdbKey[p], d2>> \notin refs
  /\ refs' = refs \cup {<<pdbKey[p], d>>}
  /\ pdbUse' = [pdbUse EXCEPT ![p] = Max(pdbUse[p], clock)]
  /\ UNCHANGED <<dumpMode, pdbMode, clock,
                 dumpPhase, dumpDisp, dumpUse, dumpDeadline, dumpLink,
                 dumpVault, dumpReport, dumpTrigger,
                 pdbPhase, pdbKey, pdbVault, pdbTrigger,
                 readers, receipts, intakePending>>

\* A subsequent dump that records the same key extends R and does not
\* by itself fabricate PDB use.
AddRef(d, p) ==
  /\ dumpPhase[d] \in {"available", "rejected"}
  /\ pdbPhase[p] \in {"live", "archiving"}
  /\ pdbVault[p] = "present"
  /\ <<pdbKey[p], d>> \notin refs
  /\ \E d2 \in DumpIds: <<pdbKey[p], d2>> \in refs
  /\ refs' = refs \cup {<<pdbKey[p], d>>}
  /\ UNCHANGED <<dumpMode, pdbMode, clock,
                 dumpPhase, dumpDisp, dumpUse, dumpDeadline, dumpLink,
                 dumpVault, dumpReport, dumpTrigger,
                 pdbPhase, pdbUse, pdbKey, pdbVault, pdbTrigger,
                 readers, receipts, intakePending>>

\* Fresh compact analysis or first attachment of canonical detail.
\* Advances dump recency and returns the disposition to Work needed.
\* An identical analysis replay is not an action, so it changes neither
\* recency nor the report set.
Analyze(d) ==
  /\ dumpPhase[d] = "available"
  /\ dumpVault[d] = "present"
  /\ dumpReport[d] = FALSE
  /\ dumpUse'    = [dumpUse    EXCEPT ![d] = Max(dumpUse[d], clock)]
  /\ dumpDisp'   = [dumpDisp   EXCEPT ![d] = "Work"]
  /\ dumpReport' = [dumpReport EXCEPT ![d] = TRUE]
  /\ UNCHANGED <<dumpMode, pdbMode, clock,
                 dumpPhase, dumpDeadline, dumpLink,
                 dumpVault, dumpTrigger,
                 pdbPhase, pdbUse, pdbKey, pdbVault, pdbTrigger,
                 refs, readers, receipts, intakePending>>

\* An analyzer, or an operator preparing reanalysis, may protect work
\* but cannot release it.  Set-Work does not refresh recency.
SetWork(d) ==
  /\ dumpPhase[d] = "available"
  /\ dumpDisp[d] # "Work"
  /\ dumpDisp' = [dumpDisp EXCEPT ![d] = "Work"]
  /\ UNCHANGED <<dumpMode, pdbMode, clock,
                 dumpPhase, dumpUse, dumpDeadline, dumpLink,
                 dumpVault, dumpReport, dumpTrigger,
                 pdbPhase, pdbUse, pdbKey, pdbVault, pdbTrigger,
                 refs, readers, receipts, intakePending>>

\* Operator-only Release for automatic archive.  Starts a fresh review
\* window by advancing u.  Does not postpone an explicit purge_at.
SetRelease(d) ==
  /\ dumpPhase[d] = "available"
  /\ ~ (dumpDisp[d] = "Release" /\ dumpUse[d] = Max(dumpUse[d], clock))
  /\ dumpDisp' = [dumpDisp EXCEPT ![d] = "Release"]
  /\ dumpUse'  = [dumpUse  EXCEPT ![d] = Max(dumpUse[d], clock)]
  /\ UNCHANGED <<dumpMode, pdbMode, clock,
                 dumpPhase, dumpDeadline, dumpLink,
                 dumpVault, dumpReport, dumpTrigger,
                 pdbPhase, pdbUse, pdbKey, pdbVault, pdbTrigger,
                 refs, readers, receipts, intakePending>>

\* Any non-null purge_at owns that dump's schedule.  The operator may
\* move the deadline, including to a time already in the past (which
\* becomes immediately DueD).  No other action writes dumpDeadline.
SetDeadline(d, tpi) ==
  /\ dumpPhase[d] \in {"available", "rejected"}
  /\ tpi \in DeadlineTimes
  /\ tpi # dumpDeadline[d]
  /\ dumpDeadline' = [dumpDeadline EXCEPT ![d] = tpi]
  /\ UNCHANGED <<dumpMode, pdbMode, clock,
                 dumpPhase, dumpDisp, dumpUse, dumpLink,
                 dumpVault, dumpReport, dumpTrigger,
                 pdbPhase, pdbUse, pdbKey, pdbVault, pdbTrigger,
                 refs, readers, receipts, intakePending>>

\* Rejected dumps with vault bytes can age out from rejection; they
\* cannot receive analysis write-back.
RejectDump(d) ==
  /\ dumpPhase[d] = "available"
  /\ dumpVault[d] = "present"
  /\ dumpPhase' = [dumpPhase EXCEPT ![d] = "rejected"]
  /\ UNCHANGED <<dumpMode, pdbMode, clock,
                 dumpDisp, dumpUse, dumpDeadline, dumpLink,
                 dumpVault, dumpReport, dumpTrigger,
                 pdbPhase, pdbUse, pdbKey, pdbVault, pdbTrigger,
                 refs, readers, receipts, intakePending>>

\* Inspection / linkage updates.  Moving a dump off parseFail /
\* unindexed / unverified can unblock automatic PDB archive.
SetLinkage(d, L) ==
  /\ dumpPhase[d] # "archived"
  /\ L \in UsedLinkages
  /\ L # dumpLink[d]
  /\ dumpLink' = [dumpLink EXCEPT ![d] = L]
  /\ UNCHANGED <<dumpMode, pdbMode, clock,
                 dumpPhase, dumpDisp, dumpUse, dumpDeadline,
                 dumpVault, dumpReport, dumpTrigger,
                 pdbPhase, pdbUse, pdbKey, pdbVault, pdbTrigger,
                 refs, readers, receipts, intakePending>>

\* Outstanding intake or import inspection.  When TRUE, LinkageReady
\* fails and automatic PDB claims / automatic finishes are blocked.
SetIntakePending(b) ==
  /\ b \in BOOLEAN
  /\ b # intakePending
  /\ intakePending' = b
  /\ UNCHANGED <<dumpMode, pdbMode, clock,
                 dumpPhase, dumpDisp, dumpUse, dumpDeadline, dumpLink,
                 dumpVault, dumpReport, dumpTrigger,
                 pdbPhase, pdbUse, pdbKey, pdbVault, pdbTrigger,
                 refs, readers, receipts>>

\* Modes are startup configuration in the proposal; an operator may
\* also return a kind to preview (or move it to enforce) on restart.
\* Modeling the change as an action lets TLC check that leaving
\* enforce immediately stops new automatic claims, while recovery of
\* committed intents and explicit deadlines continues.
SetDumpMode(m) ==
  /\ m \in Modes
  /\ m # dumpMode
  /\ dumpMode' = m
  /\ UNCHANGED <<pdbMode, clock,
                 dumpPhase, dumpDisp, dumpUse, dumpDeadline, dumpLink,
                 dumpVault, dumpReport, dumpTrigger,
                 pdbPhase, pdbUse, pdbKey, pdbVault, pdbTrigger,
                 refs, readers, receipts, intakePending>>

SetPdbMode(m) ==
  /\ m \in Modes
  /\ m # pdbMode
  /\ pdbMode' = m
  /\ UNCHANGED <<dumpMode, clock,
                 dumpPhase, dumpDisp, dumpUse, dumpDeadline, dumpLink,
                 dumpVault, dumpReport, dumpTrigger,
                 pdbPhase, pdbUse, pdbKey, pdbVault, pdbTrigger,
                 refs, readers, receipts, intakePending>>

-----------------------------------------------------------------------------
(* Scheduler and archive-protocol actions.                                 *)
(*                                                                         *)
(* Preview is never an archive queue: there is no action that writes       *)
(* automatic archive intent unless the kind is in enforce.  Explicit       *)
(* purge_at deadlines are serviced in every mode, including off and        *)
(* preview; when due, the dump is archived, not deleted.  Already-         *)
(* committed intents may Finish or Cancel in every mode.                   *)
(*                                                                         *)
(* The paper's Preview-Dump / Preview-Pdb rules are stuttering             *)
(* observations (sigma' = sigma) and are omitted from Next.                *)
-----------------------------------------------------------------------------

\* BeginArchive for a due explicit deadline.  Disabled while a reader is
\* active (automatic and deadline claims skip an active reader).
BeginDeadline(d) ==
  /\ DueD(d)
  /\ d \notin readers
  /\ dumpPhase'   = [dumpPhase   EXCEPT ![d] = "archiving"]
  /\ dumpTrigger' = [dumpTrigger EXCEPT ![d] = "deadline"]
  /\ UNCHANGED <<dumpMode, pdbMode, clock,
                 dumpDisp, dumpUse, dumpDeadline, dumpLink,
                 dumpVault, dumpReport,
                 pdbPhase, pdbUse, pdbKey, pdbVault, pdbTrigger,
                 refs, readers, receipts, intakePending>>

\* Automatic dump claim.  The claimable judgment is re-derived in this
\* same step (nRecheck in the same write as the intent).
BeginLruDump(d) ==
  /\ ClaimableD(d)
  /\ d \notin readers
  /\ dumpPhase'   = [dumpPhase   EXCEPT ![d] = "archiving"]
  /\ dumpTrigger' = [dumpTrigger EXCEPT ![d] = "lru"]
  /\ UNCHANGED <<dumpMode, pdbMode, clock,
                 dumpDisp, dumpUse, dumpDeadline, dumpLink,
                 dumpVault, dumpReport,
                 pdbPhase, pdbUse, pdbKey, pdbVault, pdbTrigger,
                 refs, readers, receipts, intakePending>>

\* FinishArchive for a dump: commit a durable archived state.  Vault
\* bytes stay present.  Analysis reports stay associated (dumpReport is
\* unchanged).  Retention-index edges are kept for audit and restore;
\* they do not pin while the dump is archived.  A completion receipt is
\* recorded.  The Case and the archived dump record itself are kept
\* (the identifier remains in the maps).  The object has left live
\* serving (TouchDump requires available or rejected).
FinishDump(d) ==
  /\ dumpPhase[d] = "archiving"
  /\ dumpVault[d] = "present"
  /\ d \notin readers
  /\ dumpPhase'   = [dumpPhase   EXCEPT ![d] = "archived"]
  /\ receipts'    = receipts \cup {d}
  /\ UNCHANGED <<dumpMode, pdbMode, clock,
                 dumpDisp, dumpUse, dumpDeadline, dumpLink,
                 dumpVault, dumpReport, dumpTrigger,
                 pdbPhase, pdbUse, pdbKey, pdbVault, pdbTrigger,
                 refs, readers, intakePending>>

\* Automatic PDB claim.  Requires ClaimableP, hence enforce, expired
\* recency, LinkageReady, zero warm references, and no active reader.
BeginLruPdb(p) ==
  /\ ClaimableP(p)
  /\ p \notin readers
  /\ pdbPhase'   = [pdbPhase   EXCEPT ![p] = "archiving"]
  /\ pdbTrigger' = [pdbTrigger EXCEPT ![p] = "lru"]
  /\ UNCHANGED <<dumpMode, pdbMode, clock,
                 dumpPhase, dumpDisp, dumpUse, dumpDeadline, dumpLink,
                 dumpVault, dumpReport, dumpTrigger,
                 pdbUse, pdbKey, pdbVault,
                 refs, readers, receipts, intakePending>>

\* Operator archive of a symbol remains possible even in the presence of
\* warm references.  Records durable archiving state before finish.
\* Existing readers drain; new live opens are rejected (TouchPdb requires live).
ExplicitPdb(p) ==
  /\ pdbPhase[p] = "live"
  /\ pdbVault[p] = "present"
  /\ pdbPhase'   = [pdbPhase   EXCEPT ![p] = "archiving"]
  /\ pdbTrigger' = [pdbTrigger EXCEPT ![p] = "explicit"]
  /\ UNCHANGED <<dumpMode, pdbMode, clock,
                 dumpPhase, dumpDisp, dumpUse, dumpDeadline, dumpLink,
                 dumpVault, dumpReport, dumpTrigger,
                 pdbUse, pdbKey, pdbVault,
                 refs, readers, receipts, intakePending>>

\* Final recheck plus FinishArchive on the automatic path.  Warm-reference
\* and linkage premises are re-derived at this instant, not recalled from
\* the earlier claim.  If a warm reference has appeared, this action is
\* disabled and CancelPdb is the only legal step.  Vault bytes stay present.
FinishLruPdb(p) ==
  /\ pdbPhase[p] = "archiving"
  /\ pdbVault[p] = "present"
  /\ pdbTrigger[p] = "lru"
  /\ p \notin readers
  /\ LinkageReady
  /\ ~HasWarmRef(p)
  /\ pdbPhase'  = [pdbPhase  EXCEPT ![p] = "archived"]
  /\ receipts'  = receipts \cup {p}
  /\ UNCHANGED <<dumpMode, pdbMode, clock,
                 dumpPhase, dumpDisp, dumpUse, dumpDeadline, dumpLink,
                 dumpVault, dumpReport, dumpTrigger,
                 pdbUse, pdbKey, pdbVault, pdbTrigger,
                 refs, readers, intakePending>>

\* Explicit-trigger variant: a committed operator archive is not
\* cancelled by a newly observed warm reference or by linkage unreadiness.
\* Readers must have drained.  Vault bytes stay present.
FinishExplicitPdb(p) ==
  /\ pdbPhase[p] = "archiving"
  /\ pdbVault[p] = "present"
  /\ pdbTrigger[p] = "explicit"
  /\ p \notin readers
  /\ pdbPhase'  = [pdbPhase  EXCEPT ![p] = "archived"]
  /\ receipts'  = receipts \cup {p}
  /\ UNCHANGED <<dumpMode, pdbMode, clock,
                 dumpPhase, dumpDisp, dumpUse, dumpDeadline, dumpLink,
                 dumpVault, dumpReport, dumpTrigger,
                 pdbUse, pdbKey, pdbVault, pdbTrigger,
                 refs, readers, intakePending>>

\* nCancel: if protection arrived (a warm reference, or linkage no
\* longer ready) and bytes still exist, drop the automatic intent and
\* restore live serving (phase live).  Does not apply to a committed
\* explicit intent.
CancelPdb(p) ==
  /\ pdbPhase[p] = "archiving"
  /\ pdbVault[p] = "present"
  /\ pdbTrigger[p] = "lru"
  /\ (HasWarmRef(p) \/ ~LinkageReady)
  /\ pdbPhase'   = [pdbPhase   EXCEPT ![p] = "live"]
  /\ pdbTrigger' = [pdbTrigger EXCEPT ![p] = "none"]
  /\ UNCHANGED <<dumpMode, pdbMode, clock,
                 dumpPhase, dumpDisp, dumpUse, dumpDeadline, dumpLink,
                 dumpVault, dumpReport, dumpTrigger,
                 pdbUse, pdbKey, pdbVault,
                 refs, readers, receipts, intakePending>>

-----------------------------------------------------------------------------
(* Restore and reuse.  These are not LRU claims.  They run in every        *)
(* mode, including off and preview.  They apply only to a finished         *)
(* archived record whose vault bytes are still present.                    *)
-----------------------------------------------------------------------------

\* A live or archiving occupant of p's identity blocks in-place restore.
IdentityFree(p) ==
  \A p2 \in PdbIds:
    (p2 # p /\ pdbKey[p2] = pdbKey[p]) =>
      pdbPhase[p2] \notin {"live", "archiving"}

\* PDBs that a dump restore republishes and therefore reuses.
ReuseOnDumpRestore(d, p) ==
  /\ <<pdbKey[p], d>> \in refs
  /\ pdbPhase[p] = "archived"
  /\ pdbVault[p] = "present"
  /\ IdentityFree(p)

\* Operator restore of an archived dump.  Returns to Work needed,
\* available, with reports and vault bytes unchanged, recency advanced,
\* and purge_at left as-is.  Republished module facts reuse any matching
\* archived PDB in the same step (subject to IdentityFree).
RestoreDump(d) ==
  /\ dumpPhase[d] = "archived"
  /\ dumpVault[d] = "present"
  /\ dumpPhase'   = [dumpPhase   EXCEPT ![d] = "available"]
  /\ dumpDisp'    = [dumpDisp    EXCEPT ![d] = "Work"]
  /\ dumpUse'     = [dumpUse     EXCEPT ![d] = Max(dumpUse[d], clock)]
  /\ dumpTrigger' = [dumpTrigger EXCEPT ![d] = "none"]
  /\ pdbPhase'    = [p \in PdbIds |->
                       IF ReuseOnDumpRestore(d, p) THEN "live" ELSE pdbPhase[p]]
  /\ pdbUse'      = [p \in PdbIds |->
                       IF ReuseOnDumpRestore(d, p)
                       THEN Max(pdbUse[p], clock)
                       ELSE pdbUse[p]]
  /\ pdbTrigger'  = [p \in PdbIds |->
                       IF ReuseOnDumpRestore(d, p) THEN "none" ELSE pdbTrigger[p]]
  /\ UNCHANGED <<dumpMode, pdbMode, clock,
                 dumpDeadline, dumpLink, dumpVault, dumpReport,
                 pdbKey, pdbVault, refs, readers, receipts, intakePending>>

\* Operator restore of an archived PDB.  Returns to live SymSrv serving
\* in place, advances recency, and is blocked by a live or archiving twin.
RestorePdb(p) ==
  /\ pdbPhase[p] = "archived"
  /\ pdbVault[p] = "present"
  /\ IdentityFree(p)
  /\ pdbPhase'   = [pdbPhase   EXCEPT ![p] = "live"]
  /\ pdbUse'     = [pdbUse     EXCEPT ![p] = Max(pdbUse[p], clock)]
  /\ pdbTrigger' = [pdbTrigger EXCEPT ![p] = "none"]
  /\ UNCHANGED <<dumpMode, pdbMode, clock,
                 dumpPhase, dumpDisp, dumpUse, dumpDeadline, dumpLink,
                 dumpVault, dumpReport, dumpTrigger,
                 pdbKey, pdbVault, refs, readers, receipts, intakePending>>

\* Automatic reuse: a live dump newly records a matching identity
\* against an archived PDB.  Restores that PDB in place, writes the
\* index edge, and advances PDB recency.  A standing old edge alone
\* does not enable this action (that would undermine the pin rule).
ReusePdb(d, p) ==
  /\ dumpPhase[d] \in {"available", "rejected"}
  /\ pdbPhase[p] = "archived"
  /\ pdbVault[p] = "present"
  /\ IdentityFree(p)
  /\ <<pdbKey[p], d>> \notin refs
  /\ refs'        = refs \cup {<<pdbKey[p], d>>}
  /\ pdbPhase'    = [pdbPhase   EXCEPT ![p] = "live"]
  /\ pdbUse'      = [pdbUse     EXCEPT ![p] = Max(pdbUse[p], clock)]
  /\ pdbTrigger'  = [pdbTrigger EXCEPT ![p] = "none"]
  /\ UNCHANGED <<dumpMode, pdbMode, clock,
                 dumpPhase, dumpDisp, dumpUse, dumpDeadline, dumpLink,
                 dumpVault, dumpReport, dumpTrigger,
                 pdbKey, pdbVault, readers, receipts, intakePending>>

-----------------------------------------------------------------------------
(* Initial states and next-state relation.                                 *)
-----------------------------------------------------------------------------

\* Seeded, well-formed starting ledgers.  Both dumps exist with a full
\* window from first local observation (u = 0 at clock 0), default Work
\* needed, certified readyKeys linkage, and an optional reference to
\* the single sealed PDB.  Modes are taken from the TLC constants
\* DumpMode and PdbMode; every mode pair is checked in a separate
\* configuration.  Existing objects are already accepted; ingest
\* itself is not modeled.  Release remains an operator action.
Init ==
  /\ dumpMode = DumpMode
  /\ pdbMode  = PdbMode
  /\ clock = 0
  /\ dumpPhase    = [d \in DumpIds |-> "available"]
  /\ dumpDisp     = [d \in DumpIds |-> "Work"]
  /\ dumpUse      = [d \in DumpIds |-> 0]
  /\ dumpDeadline = [d \in DumpIds |-> NoDeadline]
  /\ dumpLink     = [d \in DumpIds |-> "readyKeys"]
  /\ dumpVault    = [d \in DumpIds |-> "present"]
  /\ dumpReport   = [d \in DumpIds |-> FALSE]
  /\ dumpTrigger  = [d \in DumpIds |-> "none"]
  /\ pdbPhase     = [p \in PdbIds |-> "live"]
  /\ pdbUse       = [p \in PdbIds |-> 0]
  /\ pdbKey       = [p \in PdbIds |-> CHOOSE k \in Identities: TRUE]
  /\ pdbVault     = [p \in PdbIds |-> "present"]
  /\ pdbTrigger   = [p \in PdbIds |-> "none"]
  /\ refs \in SUBSET {<<k, d>> : k \in Identities, d \in DumpIds}
  /\ \A pair \in refs:
       \E p \in PdbIds: pair[1] = pdbKey[p]
  /\ readers = {}
  /\ receipts = {}
  /\ intakePending = FALSE

EnvNext ==
  \/ Tick
  \/ \E d \in DumpIds: TouchDump(d)
  \/ \E p \in PdbIds:  TouchPdb(p)
  \/ \E o \in ObjectIds: ReleaseReader(o)
  \/ \E d \in DumpIds: \E p \in PdbIds: FirstRef(d, p)
  \/ \E d \in DumpIds: \E p \in PdbIds: AddRef(d, p)
  \/ \E d \in DumpIds: RestoreDump(d)
  \/ \E p \in PdbIds:  RestorePdb(p)
  \/ \E d \in DumpIds: \E p \in PdbIds: ReusePdb(d, p)
  \/ \E d \in DumpIds: Analyze(d)
  \/ \E d \in DumpIds: SetWork(d)
  \/ \E d \in DumpIds: SetRelease(d)
  \/ \E d \in DumpIds: \E tpi \in Time: SetDeadline(d, tpi)
  \/ \E d \in DumpIds: RejectDump(d)
  \/ \E d \in DumpIds: \E L \in Linkages: SetLinkage(d, L)
  \/ \E b \in BOOLEAN: SetIntakePending(b)
  \* Mode changes (SetDumpMode / SetPdbMode) are defined above but
  \* omitted from the checked Next so that modes are fixed at Init.
  \* All 9 mode pairs are still covered by the initial-state predicate.
  \* PreviewPurity is an action property on the current mode, so a
  \* mid-run switch is the same predicate on a different starting mode.

SchedNext ==
  \/ \E d \in DumpIds: BeginDeadline(d)
  \/ \E d \in DumpIds: BeginLruDump(d)
  \/ \E d \in DumpIds: FinishDump(d)
  \/ \E p \in PdbIds:  BeginLruPdb(p)
  \/ \E p \in PdbIds:  ExplicitPdb(p)
  \/ \E p \in PdbIds:  FinishLruPdb(p)
  \/ \E p \in PdbIds:  FinishExplicitPdb(p)
  \/ \E p \in PdbIds:  CancelPdb(p)

Next == EnvNext \/ SchedNext

Spec == Init /\ [][Next]_vars

-----------------------------------------------------------------------------
(* Safety properties, aligned with the design-note theorems.               *)
(*                                                                         *)
(* Preservation of well-formedness is checked by making Wf an invariant    *)
(* of Spec (and TypeOK a separate, slightly weaker invariant).             *)
-----------------------------------------------------------------------------

\* Lemma: recency is monotone.  A backward movement of the server clock
\* is not a Tick, and no rule updates u except via max(u, event time),
\* with event time taken to be the current clock in this model.
RecencyMonotone ==
  [][ /\ \A d \in DumpIds: dumpUse'[d] >= dumpUse[d]
      /\ \A p \in PdbIds:  pdbUse'[p]  >= pdbUse[p]
      /\ clock' >= clock
    ]_vars

\* Theorem "Protection: no silent drop of protected objects."
\* (1) beginLruD requires ClaimableD, so it cannot auto-claim a Work
\*     needed available dump with null purge_at, and cannot auto-claim
\*     a dump whose explicit purge_at owns the schedule.
\* (2) beginLruP requires ClaimableP, hence no remaining warm reference.
\* (3) Automatic finish re-checks zero warm references and LinkageReady.
Protection ==
  [][ /\ \A d \in DumpIds:
           (/\ dumpPhase[d] # "archiving"
            /\ dumpPhase'[d] = "archiving"
            /\ dumpTrigger'[d] = "lru")
           =>
           /\ ClaimableD(d)
           /\ ~(/\ dumpPhase[d] = "available"
                /\ dumpDisp[d] = "Work"
                /\ dumpDeadline[d] = NoDeadline)
           /\ dumpDeadline[d] = NoDeadline
      /\ \A p \in PdbIds:
           (/\ pdbPhase[p] # "archiving"
            /\ pdbPhase'[p] = "archiving"
            /\ pdbTrigger'[p] = "lru")
           =>
           /\ ClaimableP(p)
           /\ ~HasWarmRef(p)
           /\ pdbPhase[p] = "live"
           /\ PdbCold(p)
           /\ LinkageReady
      /\ \A p \in PdbIds:
           (/\ pdbPhase[p] = "archiving"
            /\ pdbTrigger[p] = "lru"
            /\ pdbPhase'[p] = "archived")
           =>
           /\ ~HasWarmRef(p)
           /\ LinkageReady
    ]_vars

\* Theorem "Preview performs no mutating automatic archive claim."
\* Turning a kind off, or leaving it in preview, stops new automatic
\* claims.  Recovery of committed intents and processing of explicit
\* deadlines may still occur, in every mode.
PreviewPurity ==
  [][ /\ dumpMode # "enforce"
        => \A d \in DumpIds:
             ~(/\ dumpPhase[d] # "archiving"
               /\ dumpPhase'[d] = "archiving"
               /\ dumpTrigger'[d] = "lru")
      /\ pdbMode # "enforce"
        => \A p \in PdbIds:
             ~(/\ pdbPhase[p] # "archiving"
               /\ pdbPhase'[p] = "archiving"
               /\ pdbTrigger'[p] = "lru")
    ]_vars

\* Theorem "Cold-only references do not pin a PDB."
\* A non-empty set of references from still-retained but already-cold
\* dumps, including Work needed dumps past their dump window, does not
\* block CandP once the PDB's own window has expired and linkage is
\* ready.  If additionally the PDB kind is in enforce and no reader is
\* active, BeginLruPdb is enabled.
ColdUnpin ==
  \A p \in PdbIds:
    LET hyps ==
          /\ pdbPhase[p] = "live"
          /\ pdbVault[p] = "present"
          /\ PdbCold(p)
          /\ LinkageReady
          /\ \A d \in DumpIds:
               <<pdbKey[p], d>> \in refs =>
                 (~Retained(d) \/ DumpCold(d))
    IN  /\ (hyps => CandP(p))
        /\ ((hyps /\ pdbMode = "enforce" /\ p \notin readers)
              => ENABLED BeginLruPdb(p))

\* Additional action properties clearly implied by the proposal.

\* Recency touches, analysis, Release, and Work needed never write
\* purge_at, so they cannot postpone an explicit deadline.
DeadlineNotPostponedByUse ==
  [][ \A d \in DumpIds:
        dumpUse'[d] # dumpUse[d] => dumpDeadline'[d] = dumpDeadline[d]
    ]_vars

\* BeginArchive precedes FinishArchive: an archived state is reached
\* only from archiving.  The same holds for PDBs (intent before finish).
BeginPrecedesFinish ==
  [][ /\ \A d \in DumpIds:
           (dumpPhase[d] # "archived" /\ dumpPhase'[d] = "archived")
             => dumpPhase[d] = "archiving"
      /\ \A p \in PdbIds:
           (pdbPhase[p] # "archived" /\ pdbPhase'[p] = "archived")
             => pdbPhase[p] = "archiving"
    ]_vars

\* An archiving PDB on the automatic path, with bytes still present and
\* a newly observed warm reference (or linkage no longer ready), cannot
\* be finished and can (must be able to) cancel and restore live serving.
CancelOnWarmRef ==
  \A p \in PdbIds:
    (/\ pdbPhase[p] = "archiving"
     /\ pdbVault[p] = "present"
     /\ pdbTrigger[p] = "lru"
     /\ (HasWarmRef(p) \/ ~LinkageReady))
    =>
    /\ ~ENABLED FinishLruPdb(p)
    /\ ENABLED CancelPdb(p)

\* Archival retains vault bytes and analysis reports.  No rule sets a
\* present vault object absent, or clears an attached report.  A
\* completed archive therefore still has bytes (and, for a dump, the
\* same report flag it had at finish).
ArchiveRetainsBytes ==
  [][ /\ \A d \in DumpIds:
           dumpVault[d] = "present" => dumpVault'[d] = "present"
      /\ \A p \in PdbIds:
           pdbVault[p] = "present" => pdbVault'[p] = "present"
      /\ \A d \in DumpIds:
           dumpReport[d] => dumpReport'[d]
      /\ \A d \in DumpIds:
           dumpPhase'[d] = "archived" =>
             /\ dumpVault'[d] = "present"
             /\ dumpReport'[d] = dumpReport[d]
      /\ \A p \in PdbIds:
           pdbPhase'[p] = "archived" => pdbVault'[p] = "present"
    ]_vars

\* Restore and automatic reuse apply only to a finished archive whose
\* bytes are still present.  A dump returns to Work needed, available,
\* with reports kept and recency advanced.  A PDB returns to live only
\* from archived (reuse/restore) or from archiving (Cancel).  A live or
\* archiving twin of the same identity cannot exist in the pre-state.
RestoreFromArchived ==
  [][ /\ \A d \in DumpIds:
           (dumpPhase[d] # "available" /\ dumpPhase'[d] = "available") =>
             /\ dumpPhase[d] = "archived"
             /\ dumpVault[d] = "present"
             /\ dumpVault'[d] = "present"
             /\ dumpReport'[d] = dumpReport[d]
             /\ dumpDisp'[d] = "Work"
             /\ dumpUse'[d] >= dumpUse[d]
             /\ dumpUse'[d] >= clock
      /\ \A p \in PdbIds:
           (pdbPhase[p] = "archived" /\ pdbPhase'[p] = "live") =>
             /\ pdbVault[p] = "present"
             /\ pdbVault'[p] = "present"
             /\ pdbUse'[p] >= pdbUse[p]
             /\ pdbUse'[p] >= clock
             /\ IdentityFree(p)
      /\ \A p \in PdbIds:
           (pdbPhase[p] # "live" /\ pdbPhase'[p] = "live") =>
             pdbPhase[p] \in {"archiving", "archived"}
    ]_vars

\* RestoreDump does not write purge_at, so a still-future or already-due
\* deadline still owns the schedule after the dump returns to available.
DeadlinePreservedOnRestore ==
  [][ \A d \in DumpIds:
        (dumpPhase[d] = "archived" /\ dumpPhase'[d] # "archived") =>
          dumpDeadline'[d] = dumpDeadline[d]
    ]_vars

\* Windows are constants, so disk pressure (which is not an action)
\* cannot shorten them.  The following invariant records that fact.
WindowsFixed ==
  /\ DumpWindow \in Nat \ {0}
  /\ PdbWindow  \in Nat \ {0}

\* The two dumps are interchangeable at Init (both Work needed).
DumpSymmetry == Permutations(DumpIds)

=============================================================================
