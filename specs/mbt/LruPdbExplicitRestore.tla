---------------------- MODULE LruPdbExplicitRestore --------------------------
EXTENDS DumpLedger

\* Operator explicit PDB archive (may override warm refs) and RestorePdb.
WitnessNext ==
  \/ /\ action_taken = "Init"
     /\ IngestSymbol(1)
  \/ /\ action_taken = "IngestSymbol"
     /\ TouchPdb(1)
  \/ /\ action_taken = "TouchPdb"
     /\ ExplicitPdb(1)
  \/ /\ action_taken = "ExplicitPdb"
     /\ FinishExplicitPdb(1)
  \/ /\ action_taken = "FinishExplicitPdb"
     /\ RestorePdb(1)

WitnessNotReached ==
  ~(action_taken = "RestorePdb" /\
    pdbPhase[1] = "live" /\
    1 \in symbolRegistered /\
    pdbTrigger[1] = "none")

=============================================================================
