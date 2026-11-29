--------------------------- MODULE LruSetWorkBlocks ---------------------------
EXTENDS DumpLedger

\* Work needed blocks automatic dump archive even when the dump is cold.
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
     /\ SetWork(1)
  \/ /\ action_taken = "SetWork"
     /\ Tick
  \/ /\ action_taken = "Tick"
     /\ clock = 1
     /\ Tick

WitnessNotReached ==
  ~(action_taken = "Tick" /\
    clock = 2 /\
    dumpDisp[1] = "work_needed" /\
    dumpPhase[1] = "available" /\
    DumpCold(1) /\
    dumpMode = "enforce")

=============================================================================
