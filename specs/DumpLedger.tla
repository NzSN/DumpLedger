------------------------------ MODULE DumpLedger ------------------------------
EXTENDS FiniteSets, Naturals, Sequences

\* Finite model slots. Production identifiers remain opaque strings; the
\* client-local adapter maps these integer slots to real branded identifiers.
Customers == 1..2
Cases     == 1..2
Tokens    == 1..2
Dumps     == 1..2
\* Debug identities modeled abstractly: each slot is one distinct
\* (debug_file, debug_id, kind) triple (docs/symbols-design.md).
Symbols   == 1..2

NoCase     == 0
NoDump     == 0
NoCoverage == "unclassified"

TokenStates      == {"unused", "issued", "consumed", "revoked", "expired"}
CaseStatuses     == {"new", "investigating", "waiting-for-customer",
                     "resolved", "closed"}
DumpPhases       == {"absent", "receiving", "sealed", "quarantined",
                     "available", "rejected", "archiving", "archived",
                     "deleting", "deleted"}
LruModes         == {"off", "preview", "enforce"}
Dispositions     == {"work_needed", "released"}
DumpTriggers     == {"none", "lru", "deadline"}
PdbPhases        == {"absent", "live", "archiving", "archived"}
PdbTriggers      == {"none", "lru", "operator"}
NoMode           == "none"
NoDeadline       == 0
\* Finite MBT clock: one tick is one day in the adapter. Windows are
\* small so LRU traces stay short; production defaults stay 30/90.
DumpWindow       == 2
PdbWindow        == 4
MaxTime          == 8
BlobStates       == {"none", "staging", "vault"}
ValidationStates == {"not-checked", "valid", "invalid", "transfer-failed"}
CoverageKinds    == {"partial", "full-memory-declared", "unknown"}

\* Every case has exactly one customer. Every token is minted for exactly one
\* case. Sequence indexing is the finite-slot representation used by traces.
\* @type: Seq(Int);
CaseCustomer == <<1, 2>>
\* @type: Seq(Int);
TokenCase    == <<1, 2>>
\* Upload slots per grant (docs/batch-upload-design.md): token 1 models a
\* one-time grant, token 2 a two-slot batch grant.
\* @type: Seq(Int);
TokenMaxUploads == <<1, 2>>

VARIABLES
  \* @type: Seq(Str);
  caseStatus,       \* case slot -> CaseStatuses
  \* @type: Seq(Str);
  tokenState,       \* token slot -> TokenStates
  \* @type: Seq(Int);
  dumpToken,        \* dump slot -> token slot or 0
  \* @type: Seq(Int);
  tokenUploads,     \* token slot -> upload slots consumed
  \* @type: Seq(Str);
  dumpPhase,        \* dump slot -> DumpPhases
  \* @type: Seq(Int);
  dumpCase,         \* dump slot -> case slot or 0; immutable once assigned
  \* @type: Seq(Str);
  blobState,        \* dump slot -> BlobStates
  \* @type: Set(Int);
  digestRecorded,   \* dump slots whose original SHA-256 is durably recorded
  \* @type: Set(Int);
  analysisRecorded, \* dump slots with at least one recorded analysis report
  \* @type: Seq(Str);
  validation,       \* dump slot -> ValidationStates
  \* @type: Seq(Str);
  coverage,         \* dump slot -> CoverageKinds or NoCoverage
  \* @type: Set(Int);
  downloadable,     \* dump slots currently authorized for download
  \* @type: Set(Int);
  symbolRegistered, \* symbol identity slots currently registered
  \* @type: Str;
  dumpMode,         \* independent dump LRU mode (startup config)
  \* @type: Str;
  pdbMode,          \* independent PDB LRU mode (startup config)
  \* @type: Int;
  clock,            \* discrete server time, advanced only by Tick
  \* @type: Seq(Str);
  dumpDisp,         \* dump slot -> work_needed or released
  \* @type: Seq(Int);
  dumpUse,          \* dump slot -> last-use tick (monotone)
  \* @type: Seq(Int);
  dumpDeadline,     \* dump slot -> explicit purge_at tick, or 0
  \* @type: Seq(Str);
  dumpTrigger,      \* how an archiving/archived dump was claimed
  \* @type: Seq(Str);
  pdbPhase,         \* symbol slot -> PdbPhases
  \* @type: Seq(Int);
  pdbUse,           \* symbol slot -> last-use tick (monotone)
  \* @type: Seq(Str);
  pdbTrigger,       \* how an archiving/archived PDB was claimed
  \* @type: Set(Int);
  symbolRefs,       \* encoded edges 10 * dump + symbol
  \* @type: Str;
  action_taken,     \* last non-stuttering transition, for traces
  \* @type: { case: Int, token: Int, dump: Int, kind: Str, symbol: Int, time: Int, mode: Str };
  parameters        \* complete inputs of the last transition

vars == <<caseStatus, tokenState, dumpToken, tokenUploads, dumpPhase, dumpCase, blobState,
          digestRecorded, analysisRecorded, validation, coverage, downloadable,
          symbolRegistered, dumpMode, pdbMode, clock, dumpDisp, dumpUse,
          dumpDeadline, dumpTrigger, pdbPhase, pdbUse, pdbTrigger, symbolRefs,
          action_taken, parameters>>

lruVars == <<dumpMode, pdbMode, clock, dumpDisp, dumpUse, dumpDeadline,
            dumpTrigger, pdbPhase, pdbUse, pdbTrigger, symbolRefs>>

Max(a, b) == IF a >= b THEN a ELSE b
RefOf(d, p) == 10 * d + p
HasRef(d, p) == RefOf(d, p) \in symbolRefs

Init ==
  /\ caseStatus = <<"new", "new">>
  /\ tokenState = <<"unused", "unused">>
  /\ dumpToken = <<NoDump, NoDump>>
  /\ tokenUploads = <<0, 0>>
  /\ dumpPhase = <<"absent", "absent">>
  /\ dumpCase = <<NoCase, NoCase>>
  /\ blobState = <<"none", "none">>
  /\ digestRecorded = {}
  /\ analysisRecorded = {}
  /\ validation = <<"not-checked", "not-checked">>
  /\ coverage = <<NoCoverage, NoCoverage>>
  /\ downloadable = {}
  /\ symbolRegistered = {}
  /\ dumpMode = "off"
  /\ pdbMode = "off"
  /\ clock = 0
  /\ dumpDisp = <<"work_needed", "work_needed">>
  /\ dumpUse = <<0, 0>>
  /\ dumpDeadline = <<NoDeadline, NoDeadline>>
  /\ dumpTrigger = <<"none", "none">>
  /\ pdbPhase = <<"absent", "absent">>
  /\ pdbUse = <<0, 0>>
  /\ pdbTrigger = <<"none", "none">>
  /\ symbolRefs = {}
  /\ action_taken = "Init"
  /\ parameters = [case |-> 0, token |-> 0, dump |-> 0,
                     kind |-> NoCoverage, symbol |-> 0, time |-> 0,
                     mode |-> NoMode]

\* Case status is operator-controlled workflow metadata. Dump lifecycle actions
\* never change it implicitly.
StartInvestigation(c) ==
  /\ c \in Cases
  /\ caseStatus[c] = "new"
  /\ caseStatus' = [caseStatus EXCEPT ![c] = "investigating"]
  /\ action_taken' = "StartInvestigation"
  /\ parameters' = [case |-> c, token |-> 0, dump |-> 0,
                      kind |-> NoCoverage,
                      symbol |-> 0, time |-> 0, mode |-> "none"]
  /\ UNCHANGED <<tokenState, dumpToken, tokenUploads, dumpPhase, dumpCase, blobState,
                 digestRecorded, analysisRecorded, validation, coverage, downloadable,
                 symbolRegistered,
                 lruVars>>

WaitForCustomer(c) ==
  /\ c \in Cases
  /\ caseStatus[c] = "investigating"
  /\ caseStatus' = [caseStatus EXCEPT ![c] = "waiting-for-customer"]
  /\ action_taken' = "WaitForCustomer"
  /\ parameters' = [case |-> c, token |-> 0, dump |-> 0,
                      kind |-> NoCoverage,
                      symbol |-> 0, time |-> 0, mode |-> "none"]
  /\ UNCHANGED <<tokenState, dumpToken, tokenUploads, dumpPhase, dumpCase, blobState,
                 digestRecorded, analysisRecorded, validation, coverage, downloadable,
                 symbolRegistered,
                 lruVars>>

\* Waiting, resolved, and closed cases reopen explicitly. Reopening a closed
\* case does not restore grants revoked when it was closed.
ResumeInvestigation(c) ==
  /\ c \in Cases
  /\ caseStatus[c] \in {"waiting-for-customer", "resolved", "closed"}
  /\ caseStatus' = [caseStatus EXCEPT ![c] = "investigating"]
  /\ action_taken' = "ResumeInvestigation"
  /\ parameters' = [case |-> c, token |-> 0, dump |-> 0,
                      kind |-> NoCoverage,
                      symbol |-> 0, time |-> 0, mode |-> "none"]
  /\ UNCHANGED <<tokenState, dumpToken, tokenUploads, dumpPhase, dumpCase, blobState,
                 digestRecorded, analysisRecorded, validation, coverage, downloadable,
                 symbolRegistered,
                 lruVars>>

ResolveCase(c) ==
  /\ c \in Cases
  /\ caseStatus[c] \in {"investigating", "waiting-for-customer"}
  /\ caseStatus' = [caseStatus EXCEPT ![c] = "resolved"]
  /\ action_taken' = "ResolveCase"
  /\ parameters' = [case |-> c, token |-> 0, dump |-> 0,
                      kind |-> NoCoverage,
                      symbol |-> 0, time |-> 0, mode |-> "none"]
  /\ UNCHANGED <<tokenState, dumpToken, tokenUploads, dumpPhase, dumpCase, blobState,
                 digestRecorded, analysisRecorded, validation, coverage, downloadable,
                 symbolRegistered,
                 lruVars>>

\* Closing is administrative: dump bytes, downloadability, and retention are
\* unchanged. Every issued grant for the case is revoked atomically, while an
\* upload that already consumed its grant may finish normally.
CloseCase(c) ==
  /\ c \in Cases
  /\ caseStatus[c] = "resolved"
  /\ caseStatus' = [caseStatus EXCEPT ![c] = "closed"]
  \* Enumerate the fixed Tokens == 1..2 slots so the result remains Seq(Str)
  \* for both the model-interface compiler and Apalache's type checker.
  /\ tokenState' =
       [tokenState EXCEPT
          ![1] = IF TokenCase[1] = c /\ tokenState[1] = "issued"
                  THEN "revoked" ELSE tokenState[1],
          ![2] = IF TokenCase[2] = c /\ tokenState[2] = "issued"
                  THEN "revoked" ELSE tokenState[2]]
  /\ action_taken' = "CloseCase"
  /\ parameters' = [case |-> c, token |-> 0, dump |-> 0,
                      kind |-> NoCoverage,
                      symbol |-> 0, time |-> 0, mode |-> "none"]
  /\ UNCHANGED <<dumpToken, tokenUploads, dumpPhase, dumpCase, blobState, digestRecorded,
                 analysisRecorded, validation, coverage, downloadable, symbolRegistered,
                 lruVars>>

\* Mint a one-time upload grant for its statically modeled case.
IssueToken(t) ==
  /\ t \in Tokens
  /\ tokenState[t] = "unused"
  /\ caseStatus[TokenCase[t]] /= "closed"
  /\ tokenState' = [tokenState EXCEPT ![t] = "issued"]
  /\ action_taken' = "IssueToken"
  /\ parameters' = [case |-> 0, token |-> t, dump |-> 0,
                      kind |-> NoCoverage,
                      symbol |-> 0, time |-> 0, mode |-> "none"]
  /\ UNCHANGED <<caseStatus, dumpToken, tokenUploads, dumpPhase, dumpCase, blobState,
                 digestRecorded, analysisRecorded, validation, coverage, downloadable,
                 symbolRegistered,
                 lruVars>>

RevokeToken(t) ==
  /\ t \in Tokens
  /\ tokenState[t] = "issued"
  /\ tokenState' = [tokenState EXCEPT ![t] = "revoked"]
  /\ action_taken' = "RevokeToken"
  /\ parameters' = [case |-> 0, token |-> t, dump |-> 0,
                      kind |-> NoCoverage,
                      symbol |-> 0, time |-> 0, mode |-> "none"]
  /\ UNCHANGED <<caseStatus, dumpToken, tokenUploads, dumpPhase, dumpCase, blobState,
                 digestRecorded, analysisRecorded, validation, coverage, downloadable,
                 symbolRegistered,
                 lruVars>>

ExpireToken(t) ==
  /\ t \in Tokens
  /\ tokenState[t] = "issued"
  /\ tokenState' = [tokenState EXCEPT ![t] = "expired"]
  /\ action_taken' = "ExpireToken"
  /\ parameters' = [case |-> 0, token |-> t, dump |-> 0,
                      kind |-> NoCoverage,
                      symbol |-> 0, time |-> 0, mode |-> "none"]
  /\ UNCHANGED <<caseStatus, dumpToken, tokenUploads, dumpPhase, dumpCase, blobState,
                 digestRecorded, analysisRecorded, validation, coverage, downloadable,
                 symbolRegistered,
                 lruVars>>

\* Allocation consumes one grant slot and fixes the dump-to-case association
\* before customer bytes are trusted. A dump slot never returns to "absent".
\* The grant stays issued until its last slot is taken (batch upload design).
BeginUpload(t, d) ==
  /\ t \in Tokens
  /\ d \in Dumps
  /\ tokenState[t] = "issued"
  /\ caseStatus[TokenCase[t]] /= "closed"
  /\ tokenUploads[t] < TokenMaxUploads[t]
  /\ dumpPhase[d] = "absent"
  /\ dumpCase[d] = NoCase
  /\ tokenUploads' = [tokenUploads EXCEPT ![t] = @ + 1]
  /\ tokenState' = [tokenState EXCEPT ![t] =
                     IF tokenUploads[t] + 1 >= TokenMaxUploads[t]
                     THEN "consumed" ELSE "issued"]
  /\ dumpToken' = [dumpToken EXCEPT ![d] = t]
  /\ dumpPhase' = [dumpPhase EXCEPT ![d] = "receiving"]
  /\ dumpCase' = [dumpCase EXCEPT ![d] = TokenCase[t]]
  /\ blobState' = [blobState EXCEPT ![d] = "staging"]
  /\ action_taken' = "BeginUpload"
  /\ parameters' = [case |-> 0, token |-> t, dump |-> d,
                      kind |-> NoCoverage,
                      symbol |-> 0, time |-> 0, mode |-> "none"]
  /\ UNCHANGED <<caseStatus, digestRecorded, analysisRecorded, validation, coverage,
                 downloadable, symbolRegistered,
                 lruVars>>

\* Sealing represents a complete, flushed staging file plus durable length and
\* digest metadata. Bytes are still quarantined from readers.
SealUpload(d) ==
  /\ d \in Dumps
  /\ dumpPhase[d] = "receiving"
  /\ blobState[d] = "staging"
  /\ dumpPhase' = [dumpPhase EXCEPT ![d] = "sealed"]
  /\ digestRecorded' = digestRecorded \cup {d}
  /\ action_taken' = "SealUpload"
  /\ parameters' = [case |-> 0, token |-> 0, dump |-> d,
                      kind |-> NoCoverage,
                      symbol |-> 0, time |-> 0, mode |-> "none"]
  /\ UNCHANGED <<caseStatus, tokenState, dumpToken, tokenUploads, dumpCase, blobState,
                 analysisRecorded, validation, coverage, downloadable, symbolRegistered,
                 lruVars>>

\* A failed stream consumes the grant and dump slot but publishes no bytes.
FailUpload(d) ==
  /\ d \in Dumps
  /\ dumpPhase[d] = "receiving"
  /\ dumpPhase' = [dumpPhase EXCEPT ![d] = "rejected"]
  /\ blobState' = [blobState EXCEPT ![d] = "none"]
  /\ validation' = [validation EXCEPT ![d] = "transfer-failed"]
  /\ action_taken' = "FailUpload"
  /\ parameters' = [case |-> 0, token |-> 0, dump |-> d,
                      kind |-> NoCoverage,
                      symbol |-> 0, time |-> 0, mode |-> "none"]
  /\ UNCHANGED <<caseStatus, tokenState, dumpToken, tokenUploads, dumpCase, digestRecorded,
                 analysisRecorded, coverage, downloadable, symbolRegistered,
                 lruVars>>

\* Promotion is a filesystem rename. It is deliberately separate from the
\* following ledger transition so a crash between the two remains representable.
PromoteObject(d) ==
  /\ d \in Dumps
  /\ dumpPhase[d] = "sealed"
  /\ blobState[d] = "staging"
  /\ blobState' = [blobState EXCEPT ![d] = "vault"]
  /\ action_taken' = "PromoteObject"
  /\ parameters' = [case |-> 0, token |-> 0, dump |-> d,
                      kind |-> NoCoverage,
                      symbol |-> 0, time |-> 0, mode |-> "none"]
  /\ UNCHANGED <<caseStatus, tokenState, dumpToken, tokenUploads, dumpPhase, dumpCase,
                 digestRecorded, analysisRecorded, validation, coverage, downloadable,
                 symbolRegistered,
                 lruVars>>

\* This action is also the recovery step after a crash following promotion.
MarkQuarantined(d) ==
  /\ d \in Dumps
  /\ dumpPhase[d] = "sealed"
  /\ blobState[d] = "vault"
  /\ d \in digestRecorded
  /\ dumpPhase' = [dumpPhase EXCEPT ![d] = "quarantined"]
  /\ action_taken' = "MarkQuarantined"
  /\ parameters' = [case |-> 0, token |-> 0, dump |-> d,
                      kind |-> NoCoverage,
                      symbol |-> 0, time |-> 0, mode |-> "none"]
  /\ UNCHANGED <<caseStatus, tokenState, dumpToken, tokenUploads, dumpCase, blobState,
                 digestRecorded, analysisRecorded, validation, coverage, downloadable,
                 symbolRegistered,
                 lruVars>>

AcceptDump(d, kind, p) ==
  /\ d \in Dumps
  /\ kind \in CoverageKinds
  /\ p \in Symbols \cup {0}
  /\ dumpPhase[d] = "quarantined"
  /\ blobState[d] = "vault"
  /\ d \in digestRecorded
  /\ p = 0 \/ pdbPhase[p] /= "absent"
  /\ dumpPhase' = [dumpPhase EXCEPT ![d] = "available"]
  /\ validation' = [validation EXCEPT ![d] = "valid"]
  /\ coverage' = [coverage EXCEPT ![d] = kind]
  /\ downloadable' = downloadable \cup {d}
  /\ dumpDisp' = [dumpDisp EXCEPT ![d] = "work_needed"]
  /\ dumpUse' = [dumpUse EXCEPT ![d] = clock]
  /\ symbolRefs' = IF p = 0 THEN symbolRefs ELSE symbolRefs \cup {RefOf(d, p)}
  /\ pdbPhase' = IF p = 0 \/ pdbPhase[p] /= "archived"
                 THEN pdbPhase
                 ELSE [pdbPhase EXCEPT ![p] = "live"]
  /\ pdbUse' = IF p = 0
               THEN pdbUse
               ELSE [pdbUse EXCEPT ![p] = Max(pdbUse[p], clock)]
  /\ pdbTrigger' = IF p = 0 \/ pdbPhase[p] /= "archived"
                   THEN pdbTrigger
                   ELSE [pdbTrigger EXCEPT ![p] = "none"]
  /\ action_taken' = "AcceptDump"
  /\ parameters' = [case |-> 0, token |-> 0, dump |-> d,
                      kind |-> kind, symbol |-> p, time |-> 0,
                      mode |-> NoMode]
  /\ UNCHANGED <<caseStatus, tokenState, dumpToken, tokenUploads, dumpCase, blobState,
                 digestRecorded, analysisRecorded, symbolRegistered,
                 dumpMode, pdbMode, clock, dumpDeadline, dumpTrigger>>

\* Structurally invalid input can remain in the vault until retention purges
\* it, but it is never downloadable through the normal analyst interface.
\* Recency is seeded so a rejected dump with vault bytes can age out.
RejectDump(d) ==
  /\ d \in Dumps
  /\ dumpPhase[d] = "quarantined"
  /\ blobState[d] = "vault"
  /\ dumpPhase' = [dumpPhase EXCEPT ![d] = "rejected"]
  /\ validation' = [validation EXCEPT ![d] = "invalid"]
  /\ dumpUse' = [dumpUse EXCEPT ![d] = clock]
  /\ action_taken' = "RejectDump"
  /\ parameters' = [case |-> 0, token |-> 0, dump |-> d,
                      kind |-> NoCoverage, symbol |-> 0, time |-> 0,
                      mode |-> NoMode]
  /\ UNCHANGED <<caseStatus, tokenState, dumpToken, tokenUploads, dumpCase, blobState,
                 digestRecorded, analysisRecorded, coverage, downloadable, symbolRegistered,
                 dumpMode, pdbMode, clock, dumpDisp, dumpDeadline, dumpTrigger,
                 pdbPhase, pdbUse, pdbTrigger, symbolRefs>>

\* Disable download before touching the filesystem. A crash in this phase is
\* recoverable and cannot re-authorize the dump.
BeginPurge(d) ==
  /\ d \in Dumps
  /\ dumpPhase[d] \in {"available", "rejected"}
  /\ dumpPhase' = [dumpPhase EXCEPT ![d] = "deleting"]
  /\ downloadable' = downloadable \ {d}
  /\ action_taken' = "BeginPurge"
  /\ parameters' = [case |-> 0, token |-> 0, dump |-> d,
                      kind |-> NoCoverage, symbol |-> 0, time |-> 0,
                      mode |-> NoMode]
  /\ UNCHANGED <<caseStatus, tokenState, dumpToken, tokenUploads, dumpCase, blobState,
                 digestRecorded, analysisRecorded, validation, coverage, symbolRegistered,
                 lruVars>>

\* Finish purge after byte removal. Association, digest, validation, and
\* coverage remain as a minimal tombstone; recorded analyses are cascade-deleted
\* with the bytes they describe.
FinishPurge(d) ==
  /\ d \in Dumps
  /\ dumpPhase[d] = "deleting"
  /\ dumpPhase' = [dumpPhase EXCEPT ![d] = "deleted"]
  /\ blobState' = [blobState EXCEPT ![d] = "none"]
  /\ analysisRecorded' = analysisRecorded \ {d}
  /\ action_taken' = "FinishPurge"
  /\ parameters' = [case |-> 0, token |-> 0, dump |-> d,
                      kind |-> NoCoverage, symbol |-> 0, time |-> 0,
                      mode |-> NoMode]
  /\ UNCHANGED <<caseStatus, tokenState, dumpToken, tokenUploads, dumpCase,
                 digestRecorded, validation, coverage, downloadable, symbolRegistered,
                 lruVars>>

\* A fresh analysis advances recency and returns disposition to Work needed.
\* An identical replay (already recorded) leaves recency and disposition
\* unchanged and only advances action_taken.
RecordAnalysis(d) ==
  /\ d \in Dumps
  /\ dumpPhase[d] = "available"
  /\ analysisRecorded' = analysisRecorded \cup {d}
  /\ dumpUse' = IF d \in analysisRecorded
                THEN dumpUse
                ELSE [dumpUse EXCEPT ![d] = Max(dumpUse[d], clock)]
  /\ dumpDisp' = IF d \in analysisRecorded
                 THEN dumpDisp
                 ELSE [dumpDisp EXCEPT ![d] = "work_needed"]
  /\ action_taken' = "RecordAnalysis"
  /\ parameters' = [case |-> 0, token |-> 0, dump |-> d,
                      kind |-> NoCoverage, symbol |-> 0, time |-> 0,
                      mode |-> NoMode]
  /\ UNCHANGED <<caseStatus, tokenState, dumpToken, tokenUploads, dumpPhase,
                 dumpCase, blobState, digestRecorded, validation, coverage,
                 downloadable, symbolRegistered, dumpMode, pdbMode, clock,
                 dumpDeadline, dumpTrigger, pdbPhase, pdbUse, pdbTrigger, symbolRefs>>

\* Symbol ingest is idempotent on a live identity. Ingest of an archived
\* identity restores in place (no twin). An in-progress archive reserves
\* the identity, so ingest is disabled.
IngestSymbol(m) ==
  /\ m \in Symbols
  /\ pdbPhase[m] /= "archiving"
  /\ symbolRegistered' = symbolRegistered \cup {m}
  /\ pdbPhase' = [pdbPhase EXCEPT ![m] = "live"]
  /\ pdbUse' = IF pdbPhase[m] = "archived"
               THEN [pdbUse EXCEPT ![m] = Max(pdbUse[m], clock)]
               ELSE IF pdbPhase[m] = "absent"
                    THEN [pdbUse EXCEPT ![m] = clock]
                    ELSE pdbUse
  /\ pdbTrigger' = IF pdbPhase[m] = "archived"
                   THEN [pdbTrigger EXCEPT ![m] = "none"]
                   ELSE pdbTrigger
  /\ action_taken' = "IngestSymbol"
  /\ parameters' = [case |-> 0, token |-> 0, dump |-> m,
                      kind |-> NoCoverage, symbol |-> 0, time |-> 0,
                      mode |-> NoMode]
  /\ UNCHANGED <<caseStatus, tokenState, dumpToken, tokenUploads, dumpPhase,
                 dumpCase, blobState, digestRecorded, analysisRecorded, validation, coverage,
                 downloadable, dumpMode, pdbMode, clock, dumpDisp, dumpUse,
                 dumpDeadline, dumpTrigger, symbolRefs>>

PurgeSymbol(m) ==
  /\ m \in Symbols
  /\ m \in symbolRegistered
  /\ symbolRegistered' = symbolRegistered \ {m}
  /\ pdbPhase' = [pdbPhase EXCEPT ![m] = "absent"]
  /\ pdbUse' = [pdbUse EXCEPT ![m] = 0]
  /\ pdbTrigger' = [pdbTrigger EXCEPT ![m] = "none"]
  /\ symbolRefs' = symbolRefs \ {RefOf(1, m), RefOf(2, m)}
  /\ action_taken' = "PurgeSymbol"
  /\ parameters' = [case |-> 0, token |-> 0, dump |-> m,
                      kind |-> NoCoverage, symbol |-> 0, time |-> 0,
                      mode |-> NoMode]
  /\ UNCHANGED <<caseStatus, tokenState, dumpToken, tokenUploads, dumpPhase,
                 dumpCase, blobState, digestRecorded, analysisRecorded, validation, coverage,
                 downloadable, dumpMode, pdbMode, clock, dumpDisp, dumpUse,
                 dumpDeadline, dumpTrigger>>

\* ---------------------------------------------------------------------------
\* LRU retention: time, modes, recency, disposition, deadlines, archive,
\* restore, and warm-reference pin.  Modes are startup configuration and
\* may be set only on a fresh ledger (no dumps or symbols yet).  Automatic
\* reuse of an archived PDB is bundled into AcceptDump and RestoreDump,
\* matching the production engine.  BeginPurge / FinishPurge / PurgeSymbol
\* remain the destroy path for compatibility with the existing corpus.
\* ---------------------------------------------------------------------------

FreshForModeChange ==
  /\ \A d \in Dumps: dumpPhase[d] = "absent"
  /\ symbolRegistered = {}

SetDumpMode(m) ==
  /\ m \in LruModes
  /\ m /= dumpMode
  /\ FreshForModeChange
  /\ dumpMode' = m
  /\ action_taken' = "SetDumpMode"
  /\ parameters' = [case |-> 0, token |-> 0, dump |-> 0,
                      kind |-> NoCoverage, symbol |-> 0, time |-> 0,
                      mode |-> m]
  /\ UNCHANGED <<caseStatus, tokenState, dumpToken, tokenUploads, dumpPhase, dumpCase, blobState,
                 digestRecorded, analysisRecorded, validation, coverage, downloadable,
                 symbolRegistered, pdbMode, clock, dumpDisp, dumpUse, dumpDeadline,
                 dumpTrigger, pdbPhase, pdbUse, pdbTrigger, symbolRefs>>

SetPdbMode(m) ==
  /\ m \in LruModes
  /\ m /= pdbMode
  /\ FreshForModeChange
  /\ pdbMode' = m
  /\ action_taken' = "SetPdbMode"
  /\ parameters' = [case |-> 0, token |-> 0, dump |-> 0,
                      kind |-> NoCoverage, symbol |-> 0, time |-> 0,
                      mode |-> m]
  /\ UNCHANGED <<caseStatus, tokenState, dumpToken, tokenUploads, dumpPhase, dumpCase, blobState,
                 digestRecorded, analysisRecorded, validation, coverage, downloadable,
                 symbolRegistered, dumpMode, clock, dumpDisp, dumpUse, dumpDeadline,
                 dumpTrigger, pdbPhase, pdbUse, pdbTrigger, symbolRefs>>

Tick ==
  /\ clock < MaxTime
  /\ clock' = clock + 1
  /\ action_taken' = "Tick"
  /\ parameters' = [case |-> 0, token |-> 0, dump |-> 0,
                      kind |-> NoCoverage, symbol |-> 0, time |-> clock + 1,
                      mode |-> NoMode]
  /\ UNCHANGED <<caseStatus, tokenState, dumpToken, tokenUploads, dumpPhase, dumpCase, blobState,
                 digestRecorded, analysisRecorded, validation, coverage, downloadable,
                 symbolRegistered, dumpMode, pdbMode, dumpDisp, dumpUse, dumpDeadline,
                 dumpTrigger, pdbPhase, pdbUse, pdbTrigger, symbolRefs>>

\* Successful live content GET.  Catalog / HEAD / 304 / failed opens have
\* no action, so they cannot refresh recency.  Recency is monotone.
TouchDump(d) ==
  /\ d \in Dumps
  /\ dumpPhase[d] = "available"
  /\ d \in downloadable
  /\ dumpUse' = [dumpUse EXCEPT ![d] = Max(dumpUse[d], clock)]
  /\ action_taken' = "TouchDump"
  /\ parameters' = [case |-> 0, token |-> 0, dump |-> d,
                      kind |-> NoCoverage, symbol |-> 0, time |-> 0,
                      mode |-> NoMode]
  /\ UNCHANGED <<caseStatus, tokenState, dumpToken, tokenUploads, dumpPhase, dumpCase, blobState,
                 digestRecorded, analysisRecorded, validation, coverage, downloadable,
                 symbolRegistered, dumpMode, pdbMode, clock, dumpDisp, dumpDeadline,
                 dumpTrigger, pdbPhase, pdbUse, pdbTrigger, symbolRefs>>

TouchPdb(p) ==
  /\ p \in Symbols
  /\ pdbPhase[p] = "live"
  /\ pdbUse' = [pdbUse EXCEPT ![p] = Max(pdbUse[p], clock)]
  /\ action_taken' = "TouchPdb"
  /\ parameters' = [case |-> 0, token |-> 0, dump |-> p,
                      kind |-> NoCoverage, symbol |-> 0, time |-> 0,
                      mode |-> NoMode]
  /\ UNCHANGED <<caseStatus, tokenState, dumpToken, tokenUploads, dumpPhase, dumpCase, blobState,
                 digestRecorded, analysisRecorded, validation, coverage, downloadable,
                 symbolRegistered, dumpMode, pdbMode, clock, dumpDisp, dumpUse, dumpDeadline,
                 dumpTrigger, pdbPhase, pdbTrigger, symbolRefs>>

SetWork(d) ==
  /\ d \in Dumps
  /\ dumpPhase[d] = "available"
  /\ dumpDisp[d] /= "work_needed"
  /\ dumpDisp' = [dumpDisp EXCEPT ![d] = "work_needed"]
  /\ action_taken' = "SetWork"
  /\ parameters' = [case |-> 0, token |-> 0, dump |-> d,
                      kind |-> NoCoverage, symbol |-> 0, time |-> 0,
                      mode |-> NoMode]
  /\ UNCHANGED <<caseStatus, tokenState, dumpToken, tokenUploads, dumpPhase, dumpCase, blobState,
                 digestRecorded, analysisRecorded, validation, coverage, downloadable,
                 symbolRegistered, dumpMode, pdbMode, clock, dumpUse, dumpDeadline,
                 dumpTrigger, pdbPhase, pdbUse, pdbTrigger, symbolRefs>>

\* Operator-only Release for automatic archive.  Advances recency.  Does
\* not postpone an explicit purge_at.
SetRelease(d) ==
  /\ d \in Dumps
  /\ dumpPhase[d] = "available"
  /\ dumpDisp' = [dumpDisp EXCEPT ![d] = "released"]
  /\ dumpUse' = [dumpUse EXCEPT ![d] = Max(dumpUse[d], clock)]
  /\ action_taken' = "SetRelease"
  /\ parameters' = [case |-> 0, token |-> 0, dump |-> d,
                      kind |-> NoCoverage, symbol |-> 0, time |-> 0,
                      mode |-> NoMode]
  /\ UNCHANGED <<caseStatus, tokenState, dumpToken, tokenUploads, dumpPhase, dumpCase, blobState,
                 digestRecorded, analysisRecorded, validation, coverage, downloadable,
                 symbolRegistered, dumpMode, pdbMode, clock, dumpDeadline,
                 dumpTrigger, pdbPhase, pdbUse, pdbTrigger, symbolRefs>>

\* Any non-null purge_at owns that dump's schedule.  time = 0 clears it.
\* No other action writes dumpDeadline (DeadlineNotPostponedByUse,
\* DeadlinePreservedOnRestore).
SetDeadline(d, tpi) ==
  /\ d \in Dumps
  /\ dumpPhase[d] \in {"available", "rejected"}
  /\ tpi \in 0..MaxTime
  /\ tpi /= dumpDeadline[d]
  /\ dumpDeadline' = [dumpDeadline EXCEPT ![d] = tpi]
  /\ action_taken' = "SetDeadline"
  /\ parameters' = [case |-> 0, token |-> 0, dump |-> d,
                      kind |-> NoCoverage, symbol |-> 0, time |-> tpi,
                      mode |-> NoMode]
  /\ UNCHANGED <<caseStatus, tokenState, dumpToken, tokenUploads, dumpPhase, dumpCase, blobState,
                 digestRecorded, analysisRecorded, validation, coverage, downloadable,
                 symbolRegistered, dumpMode, pdbMode, clock, dumpDisp, dumpUse,
                 dumpTrigger, pdbPhase, pdbUse, pdbTrigger, symbolRefs>>

Retained(d) ==
  /\ d \in Dumps
  /\ dumpPhase[d] \in {"available", "rejected", "archiving"}
  /\ (dumpPhase[d] = "rejected" => blobState[d] = "vault")

DumpCold(d) == dumpUse[d] + DumpWindow <= clock
DumpWarm(d) == dumpUse[d] + DumpWindow > clock
PdbCold(p)  == pdbUse[p]  + PdbWindow  <= clock

WarmRef(p, d) ==
  /\ HasRef(d, p)
  /\ Retained(d)
  /\ DumpWarm(d)

HasWarmRef(p) == \E d \in Dumps: WarmRef(p, d)

\* Linkage is ready when every retained available dump either has no
\* recorded identity or already contributes its index edges.  The MBT
\* adapter records edges at AcceptDump; rejected dumps do not block.
LinkageReady ==
  \A d \in Dumps:
    dumpPhase[d] = "available" => TRUE

CandD(d) ==
  /\ d \in Dumps
  /\ dumpDeadline[d] = NoDeadline
  /\ blobState[d] = "vault"
  /\ DumpCold(d)
  /\ \/ dumpPhase[d] = "rejected"
     \/ (dumpPhase[d] = "available" /\ dumpDisp[d] = "released")

ClaimableD(d) == dumpMode = "enforce" /\ CandD(d)

DueD(d) ==
  /\ d \in Dumps
  /\ dumpDeadline[d] /= NoDeadline
  /\ dumpDeadline[d] <= clock
  /\ blobState[d] = "vault"
  /\ dumpPhase[d] \in {"available", "rejected"}

CandP(p) ==
  /\ p \in Symbols
  /\ pdbPhase[p] = "live"
  /\ PdbCold(p)
  /\ LinkageReady
  /\ ~HasWarmRef(p)

ClaimableP(p) == pdbMode = "enforce" /\ CandP(p)

IdentityFree(p) ==
  \A p2 \in Symbols:
    (p2 /= p /\ pdbPhase[p2] \in {"live", "archiving"}) => TRUE

\* BeginArchive for a due explicit deadline.  Allowed in every mode,
\* including off and preview.
BeginDeadline(d) ==
  /\ DueD(d)
  /\ dumpPhase' = [dumpPhase EXCEPT ![d] = "archiving"]
  /\ downloadable' = downloadable \ {d}
  /\ dumpTrigger' = [dumpTrigger EXCEPT ![d] = "deadline"]
  /\ action_taken' = "BeginDeadline"
  /\ parameters' = [case |-> 0, token |-> 0, dump |-> d,
                      kind |-> NoCoverage, symbol |-> 0, time |-> 0,
                      mode |-> NoMode]
  /\ UNCHANGED <<caseStatus, tokenState, dumpToken, tokenUploads, dumpCase, blobState,
                 digestRecorded, analysisRecorded, validation, coverage, symbolRegistered,
                 dumpMode, pdbMode, clock, dumpDisp, dumpUse, dumpDeadline,
                 pdbPhase, pdbUse, pdbTrigger, symbolRefs>>

BeginLruDump(d) ==
  /\ ClaimableD(d)
  /\ dumpPhase' = [dumpPhase EXCEPT ![d] = "archiving"]
  /\ downloadable' = downloadable \ {d}
  /\ dumpTrigger' = [dumpTrigger EXCEPT ![d] = "lru"]
  /\ action_taken' = "BeginLruDump"
  /\ parameters' = [case |-> 0, token |-> 0, dump |-> d,
                      kind |-> NoCoverage, symbol |-> 0, time |-> 0,
                      mode |-> NoMode]
  /\ UNCHANGED <<caseStatus, tokenState, dumpToken, tokenUploads, dumpCase, blobState,
                 digestRecorded, analysisRecorded, validation, coverage, symbolRegistered,
                 dumpMode, pdbMode, clock, dumpDisp, dumpUse, dumpDeadline,
                 pdbPhase, pdbUse, pdbTrigger, symbolRefs>>

\* FinishArchive: vault bytes and analysis reports stay; the dump leaves
\* the live catalog and live download path.
FinishArchive(d) ==
  /\ d \in Dumps
  /\ dumpPhase[d] = "archiving"
  /\ blobState[d] = "vault"
  /\ dumpPhase' = [dumpPhase EXCEPT ![d] = "archived"]
  /\ action_taken' = "FinishArchive"
  /\ parameters' = [case |-> 0, token |-> 0, dump |-> d,
                      kind |-> NoCoverage, symbol |-> 0, time |-> 0,
                      mode |-> NoMode]
  /\ UNCHANGED <<caseStatus, tokenState, dumpToken, tokenUploads, dumpCase, blobState,
                 digestRecorded, analysisRecorded, validation, coverage, downloadable,
                 symbolRegistered, dumpMode, pdbMode, clock, dumpDisp, dumpUse,
                 dumpDeadline, dumpTrigger, pdbPhase, pdbUse, pdbTrigger, symbolRefs>>

BeginLruPdb(p) ==
  /\ ClaimableP(p)
  /\ pdbPhase' = [pdbPhase EXCEPT ![p] = "archiving"]
  /\ pdbTrigger' = [pdbTrigger EXCEPT ![p] = "lru"]
  /\ action_taken' = "BeginLruPdb"
  /\ parameters' = [case |-> 0, token |-> 0, dump |-> p,
                      kind |-> NoCoverage, symbol |-> 0, time |-> 0,
                      mode |-> NoMode]
  /\ UNCHANGED <<caseStatus, tokenState, dumpToken, tokenUploads, dumpPhase, dumpCase, blobState,
                 digestRecorded, analysisRecorded, validation, coverage, downloadable,
                 symbolRegistered, dumpMode, pdbMode, clock, dumpDisp, dumpUse,
                 dumpDeadline, dumpTrigger, pdbUse, symbolRefs>>

\* Operator explicit PDB archive may override warm references.
ExplicitPdb(p) ==
  /\ p \in Symbols
  /\ pdbPhase[p] = "live"
  /\ pdbPhase' = [pdbPhase EXCEPT ![p] = "archiving"]
  /\ pdbTrigger' = [pdbTrigger EXCEPT ![p] = "operator"]
  /\ action_taken' = "ExplicitPdb"
  /\ parameters' = [case |-> 0, token |-> 0, dump |-> p,
                      kind |-> NoCoverage, symbol |-> 0, time |-> 0,
                      mode |-> NoMode]
  /\ UNCHANGED <<caseStatus, tokenState, dumpToken, tokenUploads, dumpPhase, dumpCase, blobState,
                 digestRecorded, analysisRecorded, validation, coverage, downloadable,
                 symbolRegistered, dumpMode, pdbMode, clock, dumpDisp, dumpUse,
                 dumpDeadline, dumpTrigger, pdbUse, symbolRefs>>

\* Automatic finish rechecks the pin rule.  A newly observed warm reference
\* (or linkage unreadiness) cannot finish and must cancel instead.
FinishLruPdb(p) ==
  /\ p \in Symbols
  /\ pdbPhase[p] = "archiving"
  /\ pdbTrigger[p] = "lru"
  /\ ~HasWarmRef(p)
  /\ LinkageReady
  /\ pdbPhase' = [pdbPhase EXCEPT ![p] = "archived"]
  /\ action_taken' = "FinishLruPdb"
  /\ parameters' = [case |-> 0, token |-> 0, dump |-> p,
                      kind |-> NoCoverage, symbol |-> 0, time |-> 0,
                      mode |-> NoMode]
  /\ UNCHANGED <<caseStatus, tokenState, dumpToken, tokenUploads, dumpPhase, dumpCase, blobState,
                 digestRecorded, analysisRecorded, validation, coverage, downloadable,
                 symbolRegistered, dumpMode, pdbMode, clock, dumpDisp, dumpUse,
                 dumpDeadline, dumpTrigger, pdbUse, pdbTrigger, symbolRefs>>

FinishExplicitPdb(p) ==
  /\ p \in Symbols
  /\ pdbPhase[p] = "archiving"
  /\ pdbTrigger[p] = "operator"
  /\ pdbPhase' = [pdbPhase EXCEPT ![p] = "archived"]
  /\ action_taken' = "FinishExplicitPdb"
  /\ parameters' = [case |-> 0, token |-> 0, dump |-> p,
                      kind |-> NoCoverage, symbol |-> 0, time |-> 0,
                      mode |-> NoMode]
  /\ UNCHANGED <<caseStatus, tokenState, dumpToken, tokenUploads, dumpPhase, dumpCase, blobState,
                 digestRecorded, analysisRecorded, validation, coverage, downloadable,
                 symbolRegistered, dumpMode, pdbMode, clock, dumpDisp, dumpUse,
                 dumpDeadline, dumpTrigger, pdbUse, pdbTrigger, symbolRefs>>

CancelPdb(p) ==
  /\ p \in Symbols
  /\ pdbPhase[p] = "archiving"
  /\ pdbTrigger[p] = "lru"
  /\ (HasWarmRef(p) \/ ~LinkageReady)
  /\ pdbPhase' = [pdbPhase EXCEPT ![p] = "live"]
  /\ pdbTrigger' = [pdbTrigger EXCEPT ![p] = "none"]
  /\ action_taken' = "CancelPdb"
  /\ parameters' = [case |-> 0, token |-> 0, dump |-> p,
                      kind |-> NoCoverage, symbol |-> 0, time |-> 0,
                      mode |-> NoMode]
  /\ UNCHANGED <<caseStatus, tokenState, dumpToken, tokenUploads, dumpPhase, dumpCase, blobState,
                 digestRecorded, analysisRecorded, validation, coverage, downloadable,
                 symbolRegistered, dumpMode, pdbMode, clock, dumpDisp, dumpUse,
                 dumpDeadline, dumpTrigger, pdbUse, symbolRefs>>

ReuseOnDumpRestore(d, p) ==
  /\ HasRef(d, p)
  /\ pdbPhase[p] = "archived"
  /\ IdentityFree(p)

RestoreDump(d) ==
  /\ d \in Dumps
  /\ dumpPhase[d] = "archived"
  /\ blobState[d] = "vault"
  /\ dumpPhase' = [dumpPhase EXCEPT ![d] = "available"]
  /\ dumpDisp' = [dumpDisp EXCEPT ![d] = "work_needed"]
  /\ dumpUse' = [dumpUse EXCEPT ![d] = Max(dumpUse[d], clock)]
  /\ dumpTrigger' = [dumpTrigger EXCEPT ![d] = "none"]
  /\ downloadable' = downloadable \cup {d}
  \* Bundled reuse of archived PDBs already referenced by kept index edges.
  /\ pdbPhase' = [pdbPhase EXCEPT
                    ![1] = IF ReuseOnDumpRestore(d, 1) THEN "live" ELSE @,
                    ![2] = IF ReuseOnDumpRestore(d, 2) THEN "live" ELSE @]
  /\ pdbUse' = [pdbUse EXCEPT
                    ![1] = IF ReuseOnDumpRestore(d, 1) THEN Max(@, clock) ELSE @,
                    ![2] = IF ReuseOnDumpRestore(d, 2) THEN Max(@, clock) ELSE @]
  /\ pdbTrigger' = [pdbTrigger EXCEPT
                    ![1] = IF ReuseOnDumpRestore(d, 1) THEN "none" ELSE @,
                    ![2] = IF ReuseOnDumpRestore(d, 2) THEN "none" ELSE @]
  /\ action_taken' = "RestoreDump"
  /\ parameters' = [case |-> 0, token |-> 0, dump |-> d,
                      kind |-> NoCoverage, symbol |-> 0, time |-> 0,
                      mode |-> NoMode]
  /\ UNCHANGED <<caseStatus, tokenState, dumpToken, tokenUploads, dumpCase, blobState,
                 digestRecorded, analysisRecorded, validation, coverage, symbolRegistered,
                 dumpMode, pdbMode, clock, dumpDeadline, symbolRefs>>

RestorePdb(p) ==
  /\ p \in Symbols
  /\ pdbPhase[p] = "archived"
  /\ IdentityFree(p)
  /\ pdbPhase' = [pdbPhase EXCEPT ![p] = "live"]
  /\ pdbUse' = [pdbUse EXCEPT ![p] = Max(pdbUse[p], clock)]
  /\ pdbTrigger' = [pdbTrigger EXCEPT ![p] = "none"]
  /\ action_taken' = "RestorePdb"
  /\ parameters' = [case |-> 0, token |-> 0, dump |-> p,
                      kind |-> NoCoverage, symbol |-> 0, time |-> 0,
                      mode |-> NoMode]
  /\ UNCHANGED <<caseStatus, tokenState, dumpToken, tokenUploads, dumpPhase, dumpCase, blobState,
                 digestRecorded, analysisRecorded, validation, coverage, downloadable,
                 symbolRegistered, dumpMode, pdbMode, clock, dumpDisp, dumpUse,
                 dumpDeadline, dumpTrigger, symbolRefs>>

Next ==
  \/ \E c \in Cases: StartInvestigation(c)
  \/ \E c \in Cases: WaitForCustomer(c)
  \/ \E c \in Cases: ResumeInvestigation(c)
  \/ \E c \in Cases: ResolveCase(c)
  \/ \E c \in Cases: CloseCase(c)
  \/ \E t \in Tokens: IssueToken(t)
  \/ \E t \in Tokens: RevokeToken(t)
  \/ \E t \in Tokens: ExpireToken(t)
  \/ \E t \in Tokens, d \in Dumps: BeginUpload(t, d)
  \/ \E d \in Dumps: SealUpload(d)
  \/ \E d \in Dumps: FailUpload(d)
  \/ \E d \in Dumps: PromoteObject(d)
  \/ \E d \in Dumps: MarkQuarantined(d)
  \/ \E d \in Dumps, kind \in CoverageKinds, p \in Symbols \cup {0}: AcceptDump(d, kind, p)
  \/ \E d \in Dumps: RejectDump(d)
  \/ \E d \in Dumps: BeginPurge(d)
  \/ \E d \in Dumps: FinishPurge(d)
  \/ \E d \in Dumps: RecordAnalysis(d)
  \/ \E m \in Symbols: IngestSymbol(m)
  \/ \E m \in Symbols: PurgeSymbol(m)
  \/ \E m \in LruModes: SetDumpMode(m)
  \/ \E m \in LruModes: SetPdbMode(m)
  \/ Tick
  \/ \E d \in Dumps: TouchDump(d)
  \/ \E p \in Symbols: TouchPdb(p)
  \/ \E d \in Dumps: SetWork(d)
  \/ \E d \in Dumps: SetRelease(d)
  \/ \E d \in Dumps, tpi \in 0..MaxTime: SetDeadline(d, tpi)
  \/ \E d \in Dumps: BeginDeadline(d)
  \/ \E d \in Dumps: BeginLruDump(d)
  \/ \E d \in Dumps: FinishArchive(d)
  \/ \E p \in Symbols: BeginLruPdb(p)
  \/ \E p \in Symbols: ExplicitPdb(p)
  \/ \E p \in Symbols: FinishLruPdb(p)
  \/ \E p \in Symbols: FinishExplicitPdb(p)
  \/ \E p \in Symbols: CancelPdb(p)
  \/ \E d \in Dumps: RestoreDump(d)
  \/ \E p \in Symbols: RestorePdb(p)

SafetySpec == Init /\ [][Next]_vars

\* ---------------------------------------------------------------------------
\* Safety invariants
\* ---------------------------------------------------------------------------

TypeOK ==
  /\ Len(caseStatus) = Cardinality(Cases)
  /\ \A c \in Cases: caseStatus[c] \in CaseStatuses
  /\ Len(tokenState) = Cardinality(Tokens)
  /\ \A t \in Tokens: tokenState[t] \in TokenStates
  /\ Len(dumpToken) = Cardinality(Dumps)
  /\ \A d \in Dumps: dumpToken[d] \in Tokens \cup {NoDump}
  /\ Len(tokenUploads) = Cardinality(Tokens)
  /\ \A t \in Tokens: tokenUploads[t] \in 0..TokenMaxUploads[t]
  /\ Len(dumpPhase) = Cardinality(Dumps)
  /\ \A d \in Dumps: dumpPhase[d] \in DumpPhases
  /\ Len(dumpCase) = Cardinality(Dumps)
  /\ \A d \in Dumps: dumpCase[d] \in Cases \cup {NoCase}
  /\ Len(blobState) = Cardinality(Dumps)
  /\ \A d \in Dumps: blobState[d] \in BlobStates
  /\ digestRecorded \subseteq Dumps
  /\ analysisRecorded \subseteq Dumps
  /\ Len(validation) = Cardinality(Dumps)
  /\ \A d \in Dumps: validation[d] \in ValidationStates
  /\ Len(coverage) = Cardinality(Dumps)
  /\ \A d \in Dumps: coverage[d] \in CoverageKinds \cup {NoCoverage}
  /\ downloadable \subseteq Dumps
  /\ symbolRegistered \subseteq Symbols
  /\ dumpMode \in LruModes
  /\ pdbMode \in LruModes
  /\ clock \in 0..MaxTime
  /\ Len(dumpDisp) = Cardinality(Dumps)
  /\ \A d \in Dumps: dumpDisp[d] \in Dispositions
  /\ Len(dumpUse) = Cardinality(Dumps)
  /\ \A d \in Dumps: dumpUse[d] \in 0..MaxTime
  /\ Len(dumpDeadline) = Cardinality(Dumps)
  /\ \A d \in Dumps: dumpDeadline[d] \in 0..MaxTime
  /\ Len(dumpTrigger) = Cardinality(Dumps)
  /\ \A d \in Dumps: dumpTrigger[d] \in DumpTriggers
  /\ Len(pdbPhase) = Cardinality(Symbols)
  /\ \A m \in Symbols: pdbPhase[m] \in PdbPhases
  /\ Len(pdbUse) = Cardinality(Symbols)
  /\ \A m \in Symbols: pdbUse[m] \in 0..MaxTime
  /\ Len(pdbTrigger) = Cardinality(Symbols)
  /\ \A m \in Symbols: pdbTrigger[m] \in PdbTriggers
  /\ symbolRefs \subseteq {10 * d + p : d \in Dumps, p \in Symbols}
  /\ action_taken \in {
       "Init", "StartInvestigation", "WaitForCustomer",
       "ResumeInvestigation", "ResolveCase", "CloseCase", "IssueToken",
       "RevokeToken", "ExpireToken", "BeginUpload",
       "SealUpload", "FailUpload", "PromoteObject", "MarkQuarantined",
       "AcceptDump", "RejectDump", "BeginPurge", "FinishPurge",
       "RecordAnalysis", "IngestSymbol", "PurgeSymbol",
       "SetDumpMode", "SetPdbMode", "Tick", "TouchDump", "TouchPdb",
       "SetWork", "SetRelease", "SetDeadline",
       "BeginDeadline", "BeginLruDump", "FinishArchive",
       "BeginLruPdb", "ExplicitPdb", "FinishLruPdb", "FinishExplicitPdb",
       "CancelPdb", "RestoreDump", "RestorePdb"
     }
  /\ parameters \in [case: Cases \cup {0},
                       token: Tokens \cup {0},
                       dump: Dumps \cup {0},
                       kind: CoverageKinds \cup {NoCoverage},
                       symbol: Symbols \cup {0},
                       time: 0..MaxTime,
                       mode: LruModes \cup {NoMode}]

AssociationIntegrity ==
  /\ Len(CaseCustomer) = Cardinality(Cases)
  /\ \A c \in Cases: CaseCustomer[c] \in Customers
  /\ Len(TokenCase) = Cardinality(Tokens)
  /\ \A t \in Tokens: TokenCase[t] \in Cases
  /\ \A d \in Dumps:
       (dumpPhase[d] = "absent") <=> (dumpCase[d] = NoCase)

\* Dumps begun under a grant, enumerated over the fixed 1..2 model slots so
\* the invariant stays cheap arithmetic for Apalache (no set comprehensions).
DumpsUnderToken(t) ==
  (IF dumpToken[1] = t THEN 1 ELSE 0) + (IF dumpToken[2] = t THEN 1 ELSE 0)

TokenIntegrity ==
  /\ \A t \in Tokens:
       (tokenState[t] = "consumed") <=> (tokenUploads[t] = TokenMaxUploads[t])
  /\ \A t \in Tokens:
       tokenUploads[t] = DumpsUnderToken(t)
  /\ \A d \in Dumps:
       dumpToken[d] \in Tokens => dumpCase[d] = TokenCase[dumpToken[d]]
  /\ \A d \in Dumps:
       (dumpPhase[d] = "absent") <=> (dumpToken[d] = NoDump)

\* Slot bounds (docs/batch-upload-design.md): no grant delivers more dumps
\* than its slots, and no dump outlives its grant association.
TokenSlotBounds ==
  /\ \A t \in Tokens: tokenUploads[t] <= TokenMaxUploads[t]
  /\ \A t \in Tokens: DumpsUnderToken(t) <= TokenMaxUploads[t]

\* Closing revokes every still-usable grant for that case. Consumed grants and
\* their already-started dumps remain intact, and reopening mints no grant.
ClosedCaseHasNoIssuedGrant ==
  \A c \in Cases:
    caseStatus[c] = "closed" =>
      \A t \in Tokens:
        TokenCase[t] = c => tokenState[t] /= "issued"

AvailableHasEvidence ==
  /\ downloadable = {d \in Dumps: dumpPhase[d] = "available"}
  /\ \A d \in Dumps:
       dumpPhase[d] = "available" =>
         /\ blobState[d] = "vault"
         /\ d \in digestRecorded
         /\ validation[d] = "valid"
         /\ coverage[d] \in CoverageKinds

SealedAndQuarantinedHaveEvidence ==
  /\ \A d \in Dumps:
       dumpPhase[d] = "sealed" =>
         /\ blobState[d] \in {"staging", "vault"}
         /\ d \in digestRecorded
  /\ \A d \in Dumps:
       dumpPhase[d] = "quarantined" =>
         /\ blobState[d] = "vault"
         /\ d \in digestRecorded
         /\ validation[d] = "not-checked"

NoPrematureBlob ==
  \A d \in Dumps:
    blobState[d] /= "none" =>
      dumpPhase[d] \in {"receiving", "sealed", "quarantined",
                        "available", "rejected", "archiving", "archived",
                        "deleting"}

ArchivingOrArchivedIsNotDownloadable ==
  \A d \in Dumps:
    dumpPhase[d] \in {"archiving", "archived"} => d \notin downloadable

ArchivedKeepsVault ==
  /\ \A d \in Dumps:
        dumpPhase[d] \in {"archiving", "archived"} => blobState[d] = "vault"
  /\ \A p \in Symbols:
        pdbPhase[p] \in {"archiving", "archived"} => p \in symbolRegistered

PdbPhaseMatchesRegister ==
  symbolRegistered = {m \in Symbols: pdbPhase[m] /= "absent"}

\* Preview and off never write an automatic (lru-triggered) archive intent.
PreviewHasNoAutomaticArchive ==
  /\ dumpMode /= "enforce" =>
       \A d \in Dumps: dumpTrigger[d] /= "lru"
  /\ pdbMode /= "enforce" =>
       \A p \in Symbols: pdbTrigger[p] /= "lru"

RejectedIsNotDownloadable ==
  \A d \in Dumps:
    dumpPhase[d] = "rejected" => d \notin downloadable

DeletingIsNotDownloadable ==
  \A d \in Dumps:
    dumpPhase[d] = "deleting" => d \notin downloadable

DeletedHasNoBlob ==
  \A d \in Dumps:
    dumpPhase[d] = "deleted" =>
      /\ blobState[d] = "none"
      /\ d \notin downloadable
      /\ dumpCase[d] \in Cases

\* The register holds only modeled identities, and identity uniqueness is
\* structural (a set). Ingest idempotence is action semantics:
\* IngestSymbol(m); IngestSymbol(m) leaves the register equal to one ingest.
SymbolInvariant ==
  symbolRegistered \subseteq Symbols

SafetyInvariant ==
  /\ TypeOK
  /\ SymbolInvariant
  /\ AssociationIntegrity
  /\ TokenIntegrity
  /\ TokenSlotBounds
  /\ ClosedCaseHasNoIssuedGrant
  /\ AvailableHasEvidence
  /\ SealedAndQuarantinedHaveEvidence
  /\ NoPrematureBlob
  /\ RejectedIsNotDownloadable
  /\ DeletingIsNotDownloadable
  /\ DeletedHasNoBlob
  /\ ArchivingOrArchivedIsNotDownloadable
  /\ ArchivedKeepsVault
  /\ PdbPhaseMatchesRegister
  /\ PreviewHasNoAutomaticArchive

=============================================================================
