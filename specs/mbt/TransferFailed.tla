--------------------------- MODULE TransferFailed ---------------------------
EXTENDS DumpLedger

WitnessNext ==
  \/ /\ action_taken = "Init"
     /\ IssueToken(1)
  \/ /\ action_taken = "IssueToken"
     /\ BeginUpload(1, 1)
  \/ /\ action_taken = "BeginUpload"
     /\ FailUpload(1)
  \/ /\ action_taken = "FailUpload"
     /\ BeginPurge(1)
  \/ /\ action_taken = "BeginPurge"
     /\ FinishPurge(1)

WitnessNotReached ==
  ~(dumpPhase[1] = "deleted" /\ validation[1] = "transfer-failed" /\ dumpToken[1] = 1)

=============================================================================
