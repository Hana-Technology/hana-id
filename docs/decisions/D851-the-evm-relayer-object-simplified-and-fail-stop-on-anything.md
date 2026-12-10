### D851. The EVM relayer object: simplified and fail-stop (on anything odd it stops and waits for staff)
- Date 2026-11-18 · Status: the simplified fail-stop relayer replacing D837's self-repairing design **decided by the
  user 2026-11-18**, the PR (75) confirmed by the user 2026-11-18; the details below decided while building and amended
  after its independent review the same day (marked "Review"), **confirmed by the user 2026-11-18**; item 16 (fee refusals, branch
  `fix/evm-relayer-fee-refusals`) decided while fixing an automated review of the merged code, **confirmed by the user 2026-11-18** (with items 17 and 18) · Built (not deployed; nothing calls it yet: the handlers are PR 71's):
  `apps/api/src/evm-relayer.ts` (`EvmRelayer`; its header states the whole design), `apps/api/src/evm-relayer-staff.ts`
  (the staff tools, for the admin package), `apps/api/src/evm/sponsor-chain.ts` (`SponsorChain`), `apps/api/src/env.ts`
  (`EVM_RELAYER`, `EVM_SPONSOR_RPC_<chainId>`), `apps/api/src/index.ts` (the export), `apps/api/src/log.ts` (`chainId`,
  `evmTx`, `evmOps`), `apps/api/scripts/gen-wrangler.ts` (`durableObjectsConfig`); tests
  `apps/api/test/evm-relayer.test.ts` (the review's probes ported as tests), `evm-sponsor-chain.test.ts`, `evm-mock.ts`,
  `apps/api/scripts/test/evm-relayer-staff.test.ts`, `gen-evm-sponsor.test.ts`, `gen-wrangler.test.ts`. Current state:
  `docs/architecture.md` "EVM sponsored actions: the relayer object", `docs/security.md` "The EVM relayer object",
  `docs/operations.md` "EVM sponsorship relay (not live)". Note (D843, 2026-11-18): the staff methods are now reached
  through `AdminRpc` only (`rpc/admin.ts` imports the staff module's three admin-view functions, from staff-only
  methods; the source test's allowlist names it); the admin portal's "Free network fees" page runs them. After D843's
  re-check, a pause carries `leakSeen` when a leak-type condition or a staff Close/Fill/AdoptNonce is seen during it,
  and `staffResume(…, keyConfirmed)` refuses `key_confirmation_required` on such a pause without the confirmation.
- Principle (the user's): do the few things that are safe on our own evidence; on anything odd STOP, raise it in
  `status()`, wait for staff. When unsure whether money was spent, keep the reservation. Nothing in the user's account
  (its code, storage, or logs not from our own transaction hashes) is evidence. Review: no halt may be triggerable by
  a user's request; a nonce, once signed, is never given up.
- Interface (pinned; the handlers code against it; bigints as bigints over Workers RPC): `send({ chainId, execute,
  signature, authorization?, gas, maxFeePerGas, maxPriorityFeePerGas, reservedWei })` → `{ digest, transactionHash,
  relayerNonce, raw: Hex | null, replay, broadcast: 'accepted'|'rejected'|'unknown', rejection: null | { cause:
  'request'|'pricing'|'relayer', code } }` (`raw` null on a replay of a final batch; `broadcast: 'rejected'`: no
  endpoint took the batch and its cancel took the nonce, so don't wait for its receipt; `rejection.cause: 'pricing'`:
  the handler's fees were turned away, reprice and let the user retry; `'relayer'`: our fault; neither charges the
  user a failure); a send priced below the latest base fee × 1.125, or with no tip, is refused `fees_too_low`
  (nothing sent); `lookup(digest)` → `{ digest, relayerNonce, transactionHash, hashes, state:
  'pending'|'cancelling'|'mined'|'closed', minedHash, outcome: 'execute'|'cancel'|'consumed_elsewhere'|null, costWei,
  reservedWei } | null` (kept 7 days after a record is final); `status()` → `{ address, unmined, awaitingConfirmation,
  oldestUnminedMs, nextNonce, halted: null | { reason, since, nonce?, code? } }` (`code` for `relayer_cannot_send`). Errors `Error('evm_relayer:<code>[:<reason>]')`
  (`evmRelayerError`), `relayer_busy:account` for a second unmined batch of one account; a coded error means that call
  sent nothing.
- Evidence: ONE trusted read endpoint (the secret `EVM_SPONSOR_RPC_<chainId>` when set, else the manifest's `rpc`) for
  counts, receipts and blocks; `rpcFallback` (and `rpc`, when the keyed URL is the read one) receive the same raw
  transactions only. No voting, no cross-checks. Confirmed depth: the `safe` block, else head − 12.
- A record is final only by a receipt of ONE OF ITS OWN versions at confirmed depth with the confirmed count past its
  nonce (`mined`, with `minedHash`, `outcome` and the receipt's cost, L1 and operator fees included), or by
  `staffClose(consumed_elsewhere)` (`closed`). A receipt short of that is only `seen`; a reorg (the latest count falls
  to its nonce) un-sees it and the stored raw goes out again. Each unmined record is re-broadcast, bumped after 60 s
  (× 1.125 within the caps, at most 7 batch versions) or replaced by a 0-value self-transfer (the cancel, the 8th
  version) past its deadline or once the batch is definitely refused; every version's hash and raw kept until final.
- Halts (state `halted`, a reason; new sends `relayer_halted`; everything above continues): `nonce_consumed_elsewhere`,
  `nonce_gap`, `foreign_transactions`, `relayer_cannot_send` (a refusal only we can cause, with its code), `stuck_past_deadline`,
  `key_mismatch`, `storage_inconsistent` (the header has each rule, its evidence and why no user can cause it). Nothing
  clears a halt by itself; `staffResume` clears it only after a fresh run finds none of them.
- Staff tools (on the object, reached only through `evm-relayer-staff.ts`; a source test keeps every other file in
  `apps/api/src`, the handlers under `src/evm/` and the routes included, from naming them): `staffStatus`,
  `staffResume`, `staffClose(nonce, 'consumed_elsewhere')`, `staffCancel(nonce)`, `staffFill(nonce)`,
  `staffAdoptNonce(n)`; each acting one takes `who` and a note, re-reads the chain, refuses unsafe use, and is recorded
  (who, when, what, note, done or why refused). They return `{ done, refused, status }`.
- Details decided while building (**confirmed by the user 2026-11-18**):
  1. Review (H1): the object computes the transaction's intrinsic gas (21 000, calldata at 4 a token and at least
     EIP-7623's 10 a token, 25 000 per authorization; no access list is ever sent) and refuses (`invalid_request`) a
     gas below it plus `minGas`, and a raw transaction over 128 KiB, before anything is stored. Not checked here: the
     fee against the current base fee (it needs a fresh read; the handlers set the fee from one, and a fee refusal is
     covered by the next item).
  2. Review (H1): a definite refusal of the batch at send gets its cancel signed at the same nonce at once (persisted
     first), both versions kept, and the caller is told `broadcast: 'rejected'` and `rejection: { cause, code }`. A
     batch refused later (never accepted) gets its cancel on the next run. Re-review (N1): each classified refusal has
     an explicit cause (`REJECTION_CAUSE`; a test enumerates every code): `request` (`gas_limit`, `oversized`: the
     batch's own size or shape) only cancels, so no user can halt the relayer; `relayer` (`insufficient_funds`,
     `nonce_too_low`, `nonce_too_high`, `invalid_transaction`) cancels AND halts `relayer_cannot_send` with the code,
     as does any refusal of our own cancel (item 16 moved the fee codes to `pricing`); otherwise a short-funded relayer would fail every user quietly. An unclassified error is not a refusal
     (`unknown`: the node may hold it). `relayer_cannot_send` replaces the first review's `rejected_unsent`. The
     `rejected` error code stays in the type and is never thrown.
  3. Later, `nonce too low` for a record never accepted does not count as a refusal (it can be our own copy mined
     between the count read and the broadcast); the receipt rule settles it at confirmed depth.
  4. "Stays so" for `nonce_gap` is the same gap seen on two alarm runs in a row (a counter, no clock).
  5. A missing key halts nothing (it is the off switch): nothing is signed, stored transactions are still broadcast and
     checked. A key whose address is not `relayerAddress`, or not the address the records were signed by, halts
     (`key_mismatch`) while records exist. With no records, a new key starts a new nonce life by itself: its own
     pending count, read once.
  6. Review (M2, M3): `staffClose(never_sent)` is removed (closing, adopting and resuming could sign a second batch at
     a nonce whose old raw could still land). In its place `staffCancel(n)`: a record with no receipt whose nonce
     isn't mined at head gets a cancel version (bumped fees), old versions kept; it then resolves by receipt like any
     other. A nonce is never freed. `staffAdoptNonce(n)` refuses n below `nextNonce` (so it is always above every
     record) and needs no unmined record and the chain's latest and pending counts both n.
  7. `staffFill(n)` only at the chain's next nonce (pending count == n, latest ≤ n), with no record at n and n below
     `nextNonce`; the filler is an ordinary record (bumped, checked) with no batch.
  8. `staffResume` also refuses while a record past the confirmed count could not be fully checked (`incomplete_check`).
     `staffStatus` is not recorded (it takes no `who`); refusals are. The last 200 staff actions are kept, 50 shown.
  9. The daily backstop counts each send's reservation with its gas at the fee cap (so a bump never needs
     accounting), settles it to the receipt's cost at confirmation; `consumed_elsewhere` keeps it. 2 × `dailyBudgetEth`
     a UTC day.
  10. `lookup` gives `minedHash`, `outcome` and `costWei` only once `mined`; before that its `transactionHash` is the
      version seen mined, else the latest. Review (storage): a final batch keeps hashes only, never a raw transaction.
  11. The object's internals are JavaScript-private (`#`), so a Workers RPC stub reaches only the public methods; the
      staff methods also need the guard held by the staff module.
  12. Bounds: 8 unmined and 64 records (`relayer_busy`), one unmined batch per account (review M1: the delegate's
      batch nonce is sequential, so a second one can only revert or stall; the handlers add per-app caps and the
      type-4 checks), 16 sends waiting, 8 versions, 45 fetches, 20 receipt reads and 4 signatures a run, 50 000
      remembered batches; the alarm 15 s after a change, doubling to 5 minutes, and review (L3) hourly with no records,
      so `foreign_transactions` surfaces before the next send.
  13. Review (L1): finality needs the confirmed count past the nonce as well as a receipt at confirmed depth, so a
      fabricated receipt alone finalizes nothing. Known limit: an endpoint lying about both the receipt and the counts
      can still finalize a transaction that never landed; the honest counts later halt the relayer (`nonce_gap`), and
      the wrongly settled cost stays wrong (a test shows it).
  14. Review (M4): the relayer's address is derived once per isolate (cached under sha256 of the key, never the key).
      Each send, run and staff call logs `evmOps` (signatures, recoveries, fetches, key derivations: counts, no
      timings). Whether a cold first send stays under the free plan's 10 ms CPU is to be measured at deploy, from those
      counts and Cloudflare's own CPU time per invocation.
  15. Out of scope here (the handlers', PR 71): the account's code check, the simulation, the `Executed` check, the
      L1-fee reservation, the allowlist and per-app caps. The object re-checks the Execute itself (`verifySend`,
      exported and tested as a table).
  16. Fee refusals (branch `fix/evm-relayer-fee-refusals`, confirmed by the user 2026-11-18; amended after its review the same day): a
      batch's fees are the handler's, so a batch refused over its fees is not the relayer broken: `underpriced`,
      `fee_below_base_fee` and `replacement_underpriced` of a BATCH version are cause `pricing` (a third cause): its
      cancel at once, no halt, `rejection: { cause: 'pricing', code }`. Exception: `replacement_underpriced` on a
      batch's FIRST version is cause `relayer` (nothing of ours holds that nonce, so another sender with our key does)
      and halts `relayer_cannot_send` with that code. Before anything is stored, the object reads the latest base fee
      from the trusted endpoint (once per 5 s per instance; a failed read is `rpc_unavailable`) and refuses
      `fees_too_low` when `maxFeePerGas` is below base fee × 1.125 (one block's largest rise) or the tip is below 1 wei
      (geth's default price limit). Cancels and fillers are priced by the relayer from a FRESH base fee (the run's own
      block read; at send a new read): tip max(1.125 × the previous, 0.001 gwei), max fee max(1.125 × the previous,
      2 × base fee + tip), within the caps; when the caps leave no valid one (below base fee × 1.125, or under the
      nodes' +10% over the previous) the relayer halts `relayer_cannot_send` with code `fee_cap_too_low` (staffCancel
      and staffFill refuse with it). A cancel or filler refused over its price is repriced on the next run (no halt;
      `stuck_past_deadline` covers a persistent case); refused for any other reason (funds, nonce, signer) it halts.
      Consequence: a send needs the read endpoint (with it down, sends are refused `rpc_unavailable`; the handlers need
      it anyway). The handlers map `fees_too_low` and `pricing` to 503 `gas_price_too_high` with a short `retryAfterS`,
      everything given back, no failure charged.
      Narrowed (branch `fix/evm-relayer-halt-narrowing`, after an automated review of the merged code, confirmed by the user 2026-11-18):
      (a) a refusal halts only on our own evidence: the trusted read endpoint itself refused (`byRead` in the
      broadcast's answer); a relayer-cause refusal heard only from the fallback cancels the batch, halts nothing, and
      is counted for staff (`staffStatus().unconfirmedRefusal`: count, last time, nonce, code; log
      `evm_relay_refusal_unconfirmed`). (b) A first version's `replacement_underpriced` is the relayer's (halt) only
      when the read endpoint said so AND its pending count shows something past the nonce; otherwise it is `pricing`
      (cancel priced fresh, no halt, counted). (c) `fee_cap_too_low` only for a version that is REQUIRED and impossible
      (a staff cancel, a first cancel or a reprice of a record nothing accepted); a routine bump the caps stop is no new
      version (the latest is broadcast again), and a record an endpoint accepted never raises it.
  17. One unmined batch per account, checked on demand (branch `fix/evm-relayer-account-next`, from integrating the
      API, confirmed by the user 2026-11-18): when an account's earlier batch is still unmined in storage, `send` makes ONE bounded check of
      it inside the critical section on the run's own evidence (the trusted endpoint's latest count past its nonce,
      then its versions' receipts: at most 1 + 8 extra fetches, within the 45 a send may use) and, when that shows it
      mined, marks it `seen` and lets the new batch through; otherwise, or when a read fails, `relayer_busy:account` as
      before (the first batch is untouched). Finality (confirmed depth), nonce order and the caps are unchanged. A reorg
      after the second batch was let through: the first goes back to unmined and is broadcast again, and the relayer's
      nonce order (the first's nonce below the second's) keeps the account's two batches in order, so normally both
      land. Only if the first then never lands (cancelled past its deadline) does the second reach the account with
      the wrong batch nonce: the delegate reverts it (InvalidNonce), and the sponsor pays one reverted transaction.
      Accepted: rare (a reorg of an L2 block plus a lost first batch), bounded, and visible in the receipts.
  18. An unaccepted batch never holds the relayer up (branch `fix/evm-relayer-unaccepted-first`, after the API and
      relayer review, confirmed by the user 2026-11-18). A user could keep their own account's transactions waiting in the pools so that
      ours, a type-4 carrying their authorization, is refused with a text the relayer didn't know ("authority already
      reserved"), leaving our nonce in no pool and every later sponsored transaction (all apps) waiting behind it until
      the batch's deadline. Now: (a) the pools' EIP-7702 texts are classified (checked in go-ethereum's and op-geth's
      txpool source: `authority already reserved` → `authority_reserved`, cause `request`, cancelled at once;
      `in-flight transaction limit reached for delegated accounts`, `gapped-nonce tx from delegated accounts` and
      `address already reserved`, which concern the SENDER, our relayer, → `sender_restricted`, cause `relayer`), and a
      classified refusal is definite even when its text says "limit"; (b) whatever the text, a batch no endpoint ever
      took is broadcast again on each run and is replaced by its cancel before its deadline only when, on TWO
      consecutive runs, none of those broadcasts was taken and the trusted endpoint's pending count equalled its nonce
      (it is in no pool we can see), AND a later record is waiting behind it (its nonce below `nextNonce` − 1). With
      nothing behind it, nothing is blocked, so it is left to the deadline's cancel. (Amended after PR 86's review: a
      provider whose node keeps no pool and forwards to the sequencer never moves its pending count, so one run is no
      evidence; a definite classified refusal such as `authority_reserved` still cancels at once.) Owed before
      enabling, measured on Base Sepolia with the chosen read provider: (1) does `eth_getTransactionCount(pending)`
      rise between `eth_sendRawTransaction` and inclusion (send a low-tip transaction so it waits); (2) does re-sending
      the same raw answer "already known". If either is no, revisit this rule. Safe on
      our own evidence: the cancel takes the same nonce, so whichever lands ends the record by its receipt and the user's
      batch simply doesn't run; no halt. (c) The alarm never backs off while a record is unmined and untaken (15 s).
      (d) `status().oldestUnacceptedMs` gives the oldest untaken record's age for an alert. (e) `send` answers a coded
      refusal as a value, `{ ok: false, refused, reason }`, instead of throwing it: workerd reports any exception
      thrown from a Durable Object's RPC method as an uncaught rejection even when the caller handles it (shown with a
      probe), which filled the logs with `relayer_busy`, `relayer_halted` and the like. The API package must read the
      value (`ok`) instead of catching; anything still thrown is unknown, as before. `lookup`, `status` and the staff
      tools keep throwing their rare coded errors (malformed input, misconfiguration).
- Amended 2026-11-18 (branch `fix/deploy-check-sponsor-rpc`, decided while building, to confirm): the trusted read
  endpoint is **enforced** outside `local*` envs, not only documented as required. (a) The API: `evmSponsorReady`
  returns nothing (every route `503 sponsorship_unconfigured`, the 15-minute cron's relayer checks skipped, as with
  sponsorship off) unless each sponsored chain has `EVM_SPONSOR_RPC_<chainId>` holding an https URL
  (`keyedSponsorRpc`, the same rule `sponsorRpcEndpoints` already used); it logs `evm_sponsor_config`
  `evm_sponsor_rpc_missing` with `chainIds`, never a URL, once per isolate. `local*` envs (the e2e stack, the tests)
  are unchanged and still read `rpc` without it. (b) `deploy-check`'s `evm` group asks wrangler for the API Worker's
  secret NAMES (`wrangler secret list --name <worker> --format json` from `apps/api`; Cloudflare never returns a
  value) and FAILS, naming the secret, the upload command and go-live step 4.12, for each sponsored chain without it;
  an unlisted answer (not logged in, no generated config) fails too. Not changed: the relayer object itself
  (`#context`, `sponsorRpcEndpoints`) still falls back to `rpc` when the secret is deleted while it holds sent
  transactions, so it keeps following them up (cancels, re-broadcasts) rather than stopping mid-flight; no new action
  reaches it meanwhile. Why: a forgotten upload would otherwise run a deployed env on the public endpoint, which the
  relayer then believes, silently. `gen` output unchanged.
- Rejected: everything D837 used to repair itself (several endpoints' agreement, verdicts from the user's account, a
  record moved to a new nonce, gap fills on a timer, per-run budgets that defer a verdict); a stored halt for an RPC
  outage (the run just tries later); review: freeing a nonce by any staff tool, and halting on a refusal the user's
  input could have caused; re-review: treating every refusal alike (either users can halt it, or our own faults go
  unnoticed).
- Address impact: none.
- Amended by D890 (2026-11-23, decided by the Tech Lead): "Nothing clears a halt by itself" has one exception. A pause
  for money (`relayer_cannot_send` · `insufficient_funds`) ends by itself on an alarm run once the wallet is refilled,
  only when every check of D890 passes (not `leakSeen`; the run's own verdict is staffResume's; the counts explained by
  our own records; no code at the relayer's address; the one other endpoint agreeing; at most 3 a UTC day, never within
  30 minutes of the last one); recorded as a staff action and raised as `evm_relay_auto_resumed`. Every other reason
  still waits for staffResume, which is unchanged. The "no voting, no cross-checks" rule above holds for all evidence;
  the other endpoint's answer can only hold the automatic restart back.


Amends: D837
Superseded by: D890: A pause for money ends by itself after a refill when every check passes (at most 3 a UTC day, not within 30 minutes of the last one), recorded and raised as `evm_relay_auto_resumed`; every other pause as before; while paused for money every 15 s for 10 minutes, then every 60 s; the steps ask for the real minimum once and say it restarts by itself (was: D851: nothing clears a halt by itself; only staffResume; D882: while paused with a record no endpoint took, the relayer runs every 15 s for as long as the pause lasts; the out-of-money steps "Send at least {lowBalanceEth + dailyBudgetEth} … press Resume")
