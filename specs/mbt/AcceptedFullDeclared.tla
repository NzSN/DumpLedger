--------------------------- MODULE AcceptedFullDeclared ---------------------------
EXTENDS DumpLedger

\* Deterministic upload-accept-purge path. WitnessNext is required now that
\* Next also contains LRU actions that would otherwise make the witness
\* traces ambiguous.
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
     /\ AcceptDump(1, "full-memory-declared", 0)
  \/ /\ action_taken = "AcceptDump"
     /\ BeginPurge(1)
  \/ /\ action_taken = "BeginPurge"
     /\ FinishPurge(1)

WitnessNotReached ==
  ~(dumpPhase[1] = "deleted" /\ coverage[1] = "full-memory-declared" /\ dumpToken[1] = 1)

=============================================================================
