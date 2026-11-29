--------------------------- MODULE InvalidRejected ---------------------------
EXTENDS DumpLedger

WitnessNext ==
  \/ /\ action_taken = "Init"
     /\ IssueToken(2)
  \/ /\ action_taken = "IssueToken"
     /\ BeginUpload(2, 1)
  \/ /\ action_taken = "BeginUpload"
     /\ SealUpload(1)
  \/ /\ action_taken = "SealUpload"
     /\ PromoteObject(1)
  \/ /\ action_taken = "PromoteObject"
     /\ MarkQuarantined(1)
  \/ /\ action_taken = "MarkQuarantined"
     /\ RejectDump(1)
  \/ /\ action_taken = "RejectDump"
     /\ BeginPurge(1)
  \/ /\ action_taken = "BeginPurge"
     /\ FinishPurge(1)

WitnessNotReached ==
  ~(dumpPhase[1] = "deleted" /\ validation[1] = "invalid" /\ dumpToken[1] = 2)

=============================================================================
