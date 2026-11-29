--------------------------- MODULE LruPdbAutoFinish ---------------------------
EXTENDS DumpLedger

\* Automatic PDB archive in enforce when there is no warm reference.
WitnessNext ==
  \/ /\ action_taken = "Init"
     /\ SetPdbMode("enforce")
  \/ /\ action_taken = "SetPdbMode"
     /\ IngestSymbol(1)
  \/ /\ action_taken = "IngestSymbol"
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
     /\ FinishLruPdb(1)

WitnessNotReached ==
  ~(action_taken = "FinishLruPdb" /\
    pdbPhase[1] = "archived" /\
    pdbTrigger[1] = "lru" /\
    pdbMode = "enforce" /\
    1 \in symbolRegistered)

=============================================================================
