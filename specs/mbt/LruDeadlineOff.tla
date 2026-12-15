--------------------------- MODULE LruDeadlineOff -----------------------------
EXTENDS DumpLedger

\* Explicit purge_at archives in off mode, including after a recency touch
\* that must not postpone the deadline (DeadlineNotPostponedByUse).
WitnessNext ==
  \/ /\ action_taken = "Init"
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
     /\ SetDeadline(1, 2)
  \/ /\ action_taken = "SetDeadline"
     /\ TouchDump(1)
  \/ /\ action_taken = "TouchDump"
     /\ Tick
  \/ /\ action_taken = "Tick"
     /\ clock = 1
     /\ Tick
  \/ /\ action_taken = "Tick"
     /\ clock = 2
     /\ BeginDeadline(1)
  \/ /\ action_taken = "BeginDeadline"
     /\ FinishArchive(1)

WitnessNotReached ==
  ~(action_taken = "FinishArchive" /\
    dumpPhase[1] = "archived" /\
    dumpTrigger[1] = "deadline" /\
    dumpDeadline[1] = 2 /\
    dumpMode = "off" /\
    blobState[1] = "vault")

=============================================================================
