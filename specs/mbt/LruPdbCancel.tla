----------------------------- MODULE LruPdbCancel -----------------------------
EXTENDS DumpLedger

\* Mid-archive cancel: BeginLruPdb, then a new warm reference from a second
\* live dump, then the finish recheck cancels and restores live serving.
WitnessNext ==
  \/ /\ action_taken = "Init"
     /\ SetPdbMode("enforce")
  \/ /\ action_taken = "SetPdbMode"
     /\ IngestSymbol(1)
  \/ /\ action_taken = "IngestSymbol"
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
     /\ AcceptDump(1, "partial", 0)
  \/ /\ action_taken = "AcceptDump"
     /\ Tick
  \/ /\ action_taken = "Tick"
     /\ clock = 1
     /\ Tick
  \/ /\ action_taken = "Tick"
     /\ clock = 2
     /\ Tick
  \/ /\ action_taken = "Tick"
     /\ clock = 3
     /\ Tick
  \/ /\ action_taken = "Tick"
     /\ clock = 4
     /\ BeginLruPdb(1)
  \/ /\ action_taken = "BeginLruPdb"
     /\ BeginUpload(2, 2)
  \/ /\ action_taken = "BeginUpload"
     /\ SealUpload(2)
  \/ /\ action_taken = "SealUpload"
     /\ PromoteObject(2)
  \/ /\ action_taken = "PromoteObject"
     /\ MarkQuarantined(2)
  \/ /\ action_taken = "MarkQuarantined"
     /\ AcceptDump(2, "partial", 1)
  \/ /\ action_taken = "AcceptDump"
     /\ CancelPdb(1)

WitnessNotReached ==
  ~(action_taken = "CancelPdb" /\
    pdbPhase[1] = "live" /\
    pdbTrigger[1] = "none" /\
    HasWarmRef(1) /\
    dumpPhase[2] = "available")

=============================================================================
