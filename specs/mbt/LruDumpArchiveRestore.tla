---------------------- MODULE LruDumpArchiveRestore --------------------------
EXTENDS DumpLedger

\* Enforce-mode automatic dump archive in place, then operator restore.
\* Vault bytes stay; restore returns Work needed under the same identifier.
WitnessNext ==
  \/ /\ action_taken = "Init"
     /\ SetDumpMode("enforce")
  \/ /\ action_taken = "SetDumpMode"
     /\ IssueToken(1)
  \/ /\ action_taken = "IssueToken"
     /\ BeginUpload(1, 1)
  \/ /\ action_taken = "BeginUpload"
     /\ SealUpload(1)
  \/ /\ action_taken = "SealUpload"
     /\ PromoteObject(1)
  \/ /\ action_taken = "PromoteObject"
     /\ MarkQuarantined(1)
  \/ /\ action_taken = "MarkQuarantined"
     /\ AcceptDump(1, "partial", 0)
  \/ /\ action_taken = "AcceptDump"
     /\ SetRelease(1)
  \/ /\ action_taken = "SetRelease"
     /\ Tick
  \/ /\ action_taken = "Tick"
     /\ clock = 1
     /\ Tick
  \/ /\ action_taken = "Tick"
     /\ clock = 2
     /\ BeginLruDump(1)
  \/ /\ action_taken = "BeginLruDump"
     /\ FinishArchive(1)
  \/ /\ action_taken = "FinishArchive"
     /\ RestoreDump(1)

WitnessNotReached ==
  ~(action_taken = "RestoreDump" /\
    dumpPhase[1] = "available" /\
    dumpDisp[1] = "work_needed" /\
    blobState[1] = "vault" /\
    dumpDeadline[1] = NoDeadline /\
    1 \in downloadable)

=============================================================================
