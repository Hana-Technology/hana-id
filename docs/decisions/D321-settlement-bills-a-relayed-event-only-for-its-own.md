### D321. Settlement bills a relayed event only for its own transaction (the C4 obligation, review L7)
- Date 2026-11-04 · Status: decided while building, confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) · Built: `apps/admin/src/settlement.ts`, `near.ts`
  (`txFinal`, `parseTxResult`), `0006_reports.sql` (`gas_settlements.reason`, `ops.settlement_alerts`,
  `usage.classified`), `apps/admin/test-ops/settlement.test.ts` · Source: build plan C12 "Obligation from C4", D222
- Decision: before a relayed event is billed:
  1. **Unique transaction**: no other relayed event in the ledger (any org, any month) carries its `near_tx`. A
     duplicate bills **neither**: settlement writes each `unsettled` with reason `duplicate_tx`, and `usage.classified`
     also refuses at read time any `final` event whose transaction another relayed event received by the same `as_of`
     carries, so a copy written after the first was settled un-bills the first too (under-bills Hana, never over-bills a
     partner), while a statement already issued stays reproducible from its `as_of`.
  2. **A pool key**: `relayer_pk` is one of the env's relayer keys (`AdminRpc.relayerKeys`, session and owner pools,
     read once per run); otherwise `signer_mismatch` without a chain read.
  3. **Its signature**: the transaction read with `tx` at `wait_until: FINAL` has that hash, `signer_id` =
     `RELAYER_ACCOUNT`, `public_key` = `relayer_pk`, `nonce` = `relayer_nonce` and `receiver_id` = `SIGNER_ACCOUNT`;
     any difference is `signer_mismatch`, with the chain's values in the alert.
  - A refusal is written `unsettled` with its reason (`gas_settlements.reason`; a CHECK keeps reasons on unsettled rows
    only), never billed, counted on the statement, and recorded in `ops.settlement_alerts` (first, so no refusal goes
    unheard), which the security screen lists and the alert step emails once to the security alias
    (`settlement_mismatch`).
- Why: a leaked writer credential can attach a real transaction (public on chain, with its key and nonce) to an org it
  isn't for; the key and nonce check alone can't see that, uniqueness can. A JSON nonce past 2^53 is treated as
  malformed rather than rounded.
- Trade-off: a key rotated out of the pool before its events settle makes them `signer_mismatch` (unbilled, alerted).
  Settlement runs within minutes, rotations are rare and announced.
- Rejected: billing the first of two duplicates (the order the writer chose decides who pays); checking the call's
  arguments against the scope (borsh/JSON per method, more surface for the same guarantee).


Superseded by: `apps/admin/src/settlement.ts`: A key of the pool its endpoint relays from: the Home pool for `home_login`, the session or owner pool for anything else (D590) (was: D321 check 2: `relayer_pk` is a key of the session or owner pool)
