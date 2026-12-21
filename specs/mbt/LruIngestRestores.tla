-------------------------- MODULE LruIngestRestores ---------------------------
EXTENDS DumpLedger

\* Ingest of an archived identity restores in place (no twin).
\* Tick after the first ingest so the restore is distinguished from the
\* initial ingest: pdbUse[1] advances to clock = 1 on restore.
WitnessNext ==
  \/ /\ action_taken = "Init"
     /\ IngestSymbol(1)
  \/ /\ action_taken = "IngestSymbol"
     /\ clock = 0
     /\ Tick
  \/ /\ action_taken = "Tick"
     /\ ExplicitPdb(1)
  \/ /\ action_taken = "ExplicitPdb"
     /\ FinishExplicitPdb(1)
  \/ /\ action_taken = "FinishExplicitPdb"
     /\ IngestSymbol(1)

WitnessNotReached ==
  ~(action_taken = "IngestSymbol" /\
    pdbPhase[1] = "live" /\
    pdbPhase[2] = "absent" /\
    pdbUse[1] = 1 /\
    symbolRegistered = {1})

=============================================================================
