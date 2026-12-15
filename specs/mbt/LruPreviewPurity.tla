--------------------------- MODULE LruPreviewPurity ---------------------------
EXTENDS DumpLedger

\* Preview never begins automatic archive, even for a released cold dump.
WitnessNext ==
  \/ /\ action_taken = "Init"
     /\ SetDumpMode("preview")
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

WitnessNotReached ==
  ~(action_taken = "Tick" /\
    clock = 2 /\
    dumpMode = "preview" /\
    CandD(1) /\
    dumpPhase[1] = "available" /\
    dumpTrigger[1] = "none")

=============================================================================
