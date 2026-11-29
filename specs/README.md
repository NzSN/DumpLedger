# DumpLedger formal specification

`DumpLedger.tla` is a finite executable model of operator-controlled case
workflow, closure-time grant revocation, one-time grant consumption, immutable
case association, crash-sensitive object promotion, validation, availability,
rejection, purge, and LRU retention (archive-in-place, restore/reuse, and the
warm-reference pin).

![DumpLedger TLA+ lifecycle](DumpLedger.svg)

Run the complete finite-state exploration with TLC:

```sh
tlc -config specs/DumpLedger.cfg specs/DumpLedger.tla
```

Run a bounded symbolic check with Apalache:

```sh
apalache-mc check \
  --no-deadlock \
  --init=Init \
  --next=Next \
  --inv=SafetyInvariant \
  --length=8 \
  specs/DumpLedger.tla
```

![DumpLedgerTransfer state machines](DumpLedgerTransfer.svg)

`DumpLedgerTransfer.tla` is a companion model of the export/import
transfer behavior (`docs/import-export-design.md`). It extends DumpLedger with
one abstract bundle slot and a single-job transfer lock, reuses the base dump
lifecycle actions so imported dumps re-earn `available` through quarantine,
and checks the bundle-integrity, empty-ledger-precondition, tamper-rejection,
and grant-key-fingerprint policies. The grant-key fingerprint match is chosen
once per behavior, so one run covers both policies. Its MBT surface is the
MirrorECMA low-level path only: a handwritten StateComputer
(`src/mbt/transfer-harness.ts`) replays the witness corpus in
`test/fixtures/mbt/transfer-traces/` against the real export/import sessions
(`pnpm run generate:transfer-mbt-traces` regenerates it as an explicit
maintainer action). It stays outside the generated model interface:
`DumpLedger.tla` and its generated artifacts remain untouched.

```sh
tlc -config specs/DumpLedgerTransfer.cfg specs/DumpLedgerTransfer.tla

apalache-mc check   --no-deadlock   --init=TransferInit   --next=TransferNext   --inv=TransferSafetyFull   --length=8   specs/DumpLedgerTransfer.tla
```

The diagram `DumpLedgerTransfer.svg` is generated from the checked-in
`DumpLedgerTransfer.dot` source; regenerate after editing with
`dot -Tsvg specs/DumpLedgerTransfer.dot -o specs/DumpLedgerTransfer.svg`.

`mbt/` contains falsifiable witness invariants used by MirrorECMA
`runClientGenTraces`. The resulting Apalache traces live under
`test/fixtures/mbt/traces/`; they are generation evidence, not substitutes for
the complete TLC check or bounded `SafetyInvariant` check.

The checked-in model interface and MBT traces cover case workflow and LRU
retention. After editing the TLA, regenerate traces and run
`pnpm run check:model-interface` so locks, generated bindings, and fixtures
stay in lockstep with the model.

See `docs/formal-model.md` for the abstraction map and evidence limits.
