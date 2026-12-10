### D848. The sponsorship audit table and its security events
- Date 2026-11-17 · Status: decided while building, **confirmed by the user 2026-11-18**; the amendments below
  **confirmed by the user 2026-11-18** · Built: `apps/api/migrations/0022_evm_sponsor.sql`,
  `apps/api/src/evm/sponsor.ts` (`insertAudit`, `updateAudit`, `replayAnswer`, `noteEvent`,
  `checkEvmSponsorRelay`), `src/index.ts` (the cron), `packages/console-core/src/types.ts` (`SECURITY_EVENT_KINDS`),
  `src/audit-words.ts`, `scripts/lib/uid-erase.ts`; tests `apps/api/test/evm-sponsor.test.ts`,
  `test/migration-0003.test.ts`, `test/migration-0006.test.ts`, `scripts/test/uid-erase.test.ts`. Migration 0022 is
  applied by the Tech Lead (local only here; nothing remote).
- Decision: `evm_sponsor_sends`, one row per send that reached the relayer step, written **before** the relayer is asked
  (no row, no send: `503 audit_unavailable`): `id` (`es_` + 32 hex), app, chain, account, the directory user (NULL
  without one; `REFERENCES end_users ON DELETE CASCADE`), digest, `executeNonce`, hash, relayer nonce, reserved and
  settled wei (decimal strings), status `sending` → `sent` → `executed` / `reverted` / `not_executed` / `timeout`, or
  `refused` (a coded relayer refusal: nothing sent) or `unknown` (the relayer failed otherwise), request id, times. A copy of a batch is answered from the latest row of its chain,
  digest and app. Erased with the user: the cascade (also the retention purge of a dead scope's users) and `uid-erase`,
  which deletes by the user's internal ids and every wallet address of theirs and prints the count on a `sponsored`
  line. No signature, authorization or raw transaction is stored.
- Security events (the table's CHECK widened, rebuilt as 0020 did): `evm_relay_budget_high` (the env's day reservations
  on a chain reach 80% of `dailyBudgetEth`; written by the send that crosses it, once a UTC day per chain),
  `evm_relay_balance_low` (the relayer's balance below `lowBalanceEth`; once a UTC day per chain) and `evm_relay_stuck`
  (the relayer object's oldest pending transaction older than 5 minutes; once an hour per chain), both from the
  15-minute cron (every run, outside the positional job list, never failing it; nothing without the config). Amounts,
  chain ids and the relayer's address only. The admin's Security & monitoring view titles them (`console-core`); their
  playbooks and the admin tile are WP11.
- `oldestPendingMs` is the relayer's age of its oldest pending transaction (a value that looks like an epoch
  timestamp is turned into an age anyway).
- Rejected: an audit row only for successes (failures cost the sponsor too); storing the raw transaction (the hash and
  the relayer's own record suffice).
- **Amended 2026-11-17 after the independent review** (branch `feat/evm-sponsor-api`; amended while building,
  **confirmed by the user 2026-11-18**). M3: everything from the reservation on runs inside the request's `waitUntil` (`handleEvmSponsorSend` takes
  the execution context), so a client that goes away doesn't stop the settlement; and the cron's reconciler
  (`apps/api/src/evm/sponsor-settle.ts` `reconcileEvmSends`, every run, 20 rows a run, oldest update first) settles
  every row still `sending`, `sent`, `timeout` or `unknown` a minute after its last update, from the relayer's `lookup`
  (the mined hash, else every hash) and the receipts. A settlement happens once: the row moves first by a conditional
  UPDATE from its open states, and only the caller that moved it changes the budgets, the failure slot and the floor;
  amounts settle into the day window of the row's `created_at`. Unknown to the relayer 2 to 9 minutes past the
  deadline: nothing was sent, everything back, `refused`; later and still no receipt: `lost` (the reservation kept).
  `state: 'taken'` with no version mined: `not_executed`, settled at zero, the failure slot back, and
  `evm_relay_nonce_taken` for staff; `outcome: 'cancel'` settles the self-transfer's cost and answers `not_executed`.
  A row open over 10 minutes writes `evm_relay_stuck`, as does the relayer's `blockedReason`. L2: a receipt with
  `gasUsed` below 21 000 or above the gas limit, `effectiveGasPrice` above the fee cap, `l1Fee` above twice the bound
  or an operator fee above its bound is settled at the reservation and writes `evm_relay_receipt_odd`. The row now keeps
  the deadline, the reservation's parts (gas limit, fee cap, L1 and operator bounds) and whether the relayer answered a
  replay, for the reconciler; statuses `refused` and `lost` are added. L5: rows are kept 24 months, then pruned by the
  cron (500 a run, with or without sponsorship on); they also go with the user's erasure (cascade, `uid-erase`).
- **Amended again 2026-11-17, after the automated review of the fixes** (amended while building, **confirmed by the user 2026-11-18**): a refund
  needs a verified "nothing ran". A row without a hash (`sending`, or `unknown` without one) is refunded only when the
  relayer answered (not an error) that it doesn't know the digest, 2 to 9 minutes past the deadline; later it is `lost`.
  A row with a hash the relayer no longer knows is never refunded (a third review, of 7c1ff932): the delegate nonce
  lives in the user's account, which the user can re-delegate and rewrite, and a version the row never saw may have
  mined, so no empty read proves nothing was paid for; it is `lost`, the reservation kept (failing reads retried, `lost`
  an hour past the deadline). Every hash the relayer reports (its answer, each lookup's list) is persisted on the row
  (`tx_hashes`, a union in one UPDATE, at most 80) and receipts are read for all of them (`readReceipts` tells a failed
  read from no receipt), so a version mined after the relayer forgot the digest is still found and settled. `state: 'taken'` settles at zero only on reads that all found nothing (in the request and
  the reconciler). Every give-back follows the durable move of its row, by the caller that moved it: a replay's row moves
  `sending` → `sent` with `replay = 1` first, and a coded refusal's to `refused` first; the reconciler takes `sending`
  rows only 5 minutes after their last update (`SENDING_LIFETIME_MS`, beyond a live request's insert-to-move time), so it
  never races a live request. A crash between the move and the give-back loses that give-back (errs high), never doubles
  it.
- **Open, before mainnet:** the relayer's `lookup` forgets a batch 10 minutes past its deadline, so a reconciler that
  can't run for longer leaves rows `lost` with their reservation (errs high); the playbooks and the admin tile for the
  five event kinds (WP11).
- **Amended 2026-11-18 for the simplified relayer (D851) and the billing records (D852)** (amended while building,
  **confirmed by the user 2026-11-18**): a row settles ONLY from (a) a receipt for one of its own persisted hashes (a lookup's mined hash counts only
  when the lookup also lists it as a version), or (b) the relayer's lookup: `mined` with `costWei` (used only when the
  receipt itself still can't be read an hour past the deadline: the row `mined`, the money the relayer's cost, at most
  the reservation), `closed` `never_sent` (refunded, `refused`) or `closed` `consumed_elsewhere` (the reservation kept as
  the cost, the row `consumed_elsewhere`, `evm_relay_nonce_taken`). Nothing is inferred from the relayer not knowing a
  digest any more (the 2-to-9-minute rule is gone): anything else stays open and an hour past the deadline is `lost`,
  the reservation kept. A row's final move writes its billing record (D852) in the same D1 batch. `status().halted`
  writes `evm_relay_stuck`, titled in plain words "Sponsored transactions are paused"; the other event titles are
  plain words too. New statuses `mined` and `consumed_elsewhere`; the row keeps the batch's shape (call count, each
  call's allowlisted target and selector, whether it carried the one-time setup) for its billing record.
- **Amended 2026-11-18 while integrating the relayer (D851)** (amended while building, **confirmed by the user 2026-11-18**): `never_sent` is
  gone from the relayer (staff cancel instead), and with it the reconciler's refund (`ReconcileCounts.refused`). New
  status `rejected` (open: a batch no node took, its nonce given to the relayer's own cancel) and column `rejection`
  (`<cause>:<code>`; migration 0022 edited, never applied anywhere); the reconciler takes `rejected` rows and settles
  them from the cancel's receipt (any hash but the batch's) or at once from the relayer's `mined` verdict with
  `costWei`, billed `cancelled`. A rejected batch's copy is answered as its send was. The app's in-flight slot (D847)
  is given back by whoever moves the row to its outcome. `evm_relay_stuck` is also written for the relayer's oldest
  unmined transaction over 10 minutes (was 5; now 2, below), with the halt's `haltCode`, and for a batch the relayer itself refused
  (`rejected`); `evm_relay_balance_low` also by a send the balance can't cover 3 times over (`neededWei`). Open: the
  billing record doesn't say whose doing a cancel was (the audit row's `rejection` does).
- Address impact: none.
