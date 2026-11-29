---------------------- MODULE LruReuseOnDumpRestore --------------------------
EXTENDS DumpLedger

\* RestoreDump reuses an archived PDB already referenced by kept index edges.
WitnessNext ==
  \/ /\ action_taken = "Init"
     /\ SetDumpMode("enforce")
  \/ /\ action_taken = "SetDumpMode"
     /\ SetPdbMode("enforce")
  \/ /\ action_taken = "SetPdbMode"
     /\ IngestSymbol(1)
  \/ /\ action_taken = "IngestSymbol"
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
     /\ AcceptDump(1, "partial", 1)
  \/ /\ action_taken = "AcceptDump"
     /\ SetRelease(1)
  \/ /\ action_taken = "SetRelease"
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
     /\ BeginLruDump(1)
  \/ /\ action_taken = "BeginLruDump"
     /\ FinishArchive(1)
  \/ /\ action_taken = "FinishArchive"
     /\ BeginLruPdb(1)
  \/ /\ action_taken = "BeginLruPdb"
     /\ FinishLruPdb(1)
  \/ /\ action_taken = "FinishLruPdb"
     /\ RestoreDump(1)

WitnessNotReached ==
  ~(action_taken = "RestoreDump" /\
    dumpPhase[1] = "available" /\
    pdbPhase[1] = "live" /\
    HasRef(1, 1) /\
    dumpDisp[1] = "work_needed")

=============================================================================
