### D847. The sponsorship API: its order of checks, the simulation, success = the account's `Executed` log, and the per-user identity
- Date 2026-11-17 · Status: the API gate, budgets, simulation and success rule from the shared spec (decided by the user
  2026-11-17); the details decided while building, **confirmed by the user 2026-11-18**; the amendments below up to and
  including the re-review of a0a83e25 **confirmed by the user 2026-11-18**; later ones amended while building, to confirm · Built: `apps/api/src/evm/sponsor.ts`,
  `sponsor-checks.ts`, `op-fee.ts`, `sponsor-status.ts`, `sponsor-ports.ts`; `src/index.ts` (routes, the cron's relayer
  check), `src/handlers.ts` (gate kind `evm-sponsor`), `src/origins.ts`, `src/env.ts` (`EVM_RELAYER`,
  `EVM_SPONSOR_RPC_<chainId>`); `packages/core/src/api-types.ts` (`EvmSponsor*` types and guards); tests
  `apps/api/test/evm-sponsor.test.ts`, `test/evm-sponsor-units.test.ts`, `test/evm-sponsor-helpers.ts`,
  `packages/core/test/evm-sponsor-api-types.test.ts`; docs `docs/api.md` "EVM gas sponsorship", `docs/security.md`
  "EVM gas sponsorship: the API's checks", `docs/operations.md`. Not live: no env has the block, no Worker the binding.
- Fail closed: every route answers `503 sponsorship_unconfigured`, before the gate and before reading anything, unless
  `EVM_SPONSOR` parses with core's `SPONSOR_DELEGATES` as the pinned table, the `EVM_RELAYER` binding exists and
  `EVM_RELAY_KEYS` is set (only its presence is read; the relayer object parses it). Envs without the block behave as
  before; `gen sandbox-dev` is unchanged by this package.
- The order of `send` (docs/api.md has it with every code): chain, app, every call (count, value 0, never the account,
  delegate, relayer or zero address, the allowlist); relayer, minGas window, deadline window (now + 30 s to
  `deadlineMaxS`); the Execute signature over the **pinned** implementation (never one the request names) recovering
  to the account; the authorization (this chain, never 0, the pinned delegate, the account's signature); the replay
  checks (the account's durable nonce floor, the digest's mark, both answered from the audit row with no count and no
  chain read); the directory; the minute windows (account 6, app 120, env `sendsPerMinute`); the chain reads; the
  delegation (D840) and both nonces; the gas limit and fee; the digest's atomic mark; the day windows (user, app,
  env); the user's failure slot (3 a UTC day); the worst-case reservation (D836 addendum); the simulation; the audit
  row; the relayer; the receipt; the settlement. Difference from the spec's list: the directory lookup comes before the
  chain reads (one indexed D1 read is cheaper than three RPCs, and its user id keys the later windows), and the day
  windows after the gas and fee checks (a refusal there would otherwise have to give them back).
- The gas limit: `ceil((21 000 + 10 × calldata tokens + 25 000 per authorization + 2 600 delegated-code access + 29 800
  + 1 400 per further call + 2 per byte of the calls' data + minGas + 3 000) × 1.1)`, refused above `maxGasPerTx`
  (`403 gas_too_high`). 10 per token is EIP-7623's floor price (above the standard 4), so the limit covers both of its
  sums; the 2 600 is the README's "the delegated account's access"; 29 800 and 1 400 round up the README's 29 719 and
  ≈1 360; the per-byte term covers copying and hashing data longer than the measured 4-byte calls. Prepare's
  `maxMinGas` (an addition to the spec's answer) is the largest `minGas` that fits, so the vault can refuse above it.
  Fees: `min(2 × base + tip, cap)`; a base above the cap is `503 gas_price_too_high`, never a raised cap.
- The simulation: `eth_call` from the relayer, to the account, the exact calldata, at exactly the gas limit, with the
  account's code overridden to the designator when the authorization is attached (and for prepare's `nonce()` of an
  account without code). Success there means the pinned delegate ran the whole batch: its only successful path emits
  `Executed` (eth_call shows no logs; the code check makes "the account ran the delegate" hold). A revert is `422
  simulation_reverted` with `revertData` (well-formed, ≤ 2 KiB, else left out, never truncated) and `callIndex` (only from
  a `CallFailed` naming a call of the batch). It spends nothing, keeps the day windows and counts as a failure.
- Success is status 1 **and** a log from the account itself with topic 0 `Executed(bytes32,uint256,uint256)` and topic 1
  the signed digest; status 0 is `422 reverted`, status 1 without it `422 not_executed` (e.g. an authorization the
  network skipped), both with the hash, charged and counted as failures. The receipt is polled up to 30 s by the
  handler; nothing holds a lock meanwhile (the relayer object's critical section ends at the broadcast); a timeout is
  `504 timeout {transactionHash}` with the reservation kept.
- The relayer's answers (its branch's convention, `feat/evm-relayer-do`): a coded refusal `Error('evm_relayer:<code>[:<
  reason>]')` sent nothing, so everything comes back and the row is `refused` (`relayer_busy`, `relayer_rejected`,
  `sponsorship_unconfigured`, `evm_rpc_unavailable`, `deadline_out_of_range` or `relayer_unavailable` answered). Any
  other failure is unknown (it may have broadcast): `503 relayer_unavailable`, the row `unknown`, the reservation and
  counts kept, the mark dropped so the same batch can go to the relayer again (idempotent per digest: it answers the
  first transaction with `replay: true`, and that copy's reservation and counts come back; the first attempt's
  reservation stays, erring high). The answer is trusted only when its hash is its raw transaction's keccak. The
  receipt is polled over every hash `lookup(digest)` lists (the newest 4 and the answered one: the relayer's alarm
  replaces a transaction with bumped fees, or with a self-transfer past the deadline, at the same nonce), the first
  mined deciding, settled from that receipt with any excess charged; a self-transfer has no `Executed` log, so `422
  not_executed`.
- **The per-user identity for `requireKnownAccount`** (the rule the spec asked to number): the account must be listed
  in the wallet directory (`end_user_wallets`, chain `evm`, the EIP-55 address) for **exactly one** user
  (`end_users.user_id`, the internal `hu_…` id) of **the app's scope**; that id keys the user's day window and failure
  count (across chains for the failures). The directory is per scope, so a user recorded through another app of the
  same scope counts, as the NEAR relay's D735 does; an account known only in **another scope** (or to two users of this
  one: ambiguous, logged `evm_account_ambiguous`) is `409 account_unrecorded` (retryable, `retry-after: 2`: the vault's
  record can lag a fresh login), and the answer never says whether it is known elsewhere. A failed read is `503
  directory_unavailable`, never "unknown". With `requireKnownAccount: false` (testnet only) the account itself keys the
  failure count and there is no user window. Prepare reports the same as `allowed: false, reason:
  "account_unrecorded"`, which tells a holder of the publishable key whether an address is a user of the scope (as
  `near_account_unrecorded` does; noted for the review).
- Error shapes: the API's usual `{error, code, requestId, …}` with the extra fields named in docs/api.md
  (`callIndex`, `revertData`, `transactionHash`, `executeNonce`, `accountNonce`, `minGasFloor`, `maxGas`,
  `maxCalls`, `serverNow`, `deadlineMaxS`, `retryable`, `retryAfterS`), each set by the API in its exact shape. The
  spec's "`{ error: { status, reason, requestId, … } }`" is the SDK's error object (D788's `data.status`,
  `data.reason`), which the SDK builds from this body; the API's body keeps the shape every other route has.
- Ports: the handlers reach the relayer and the chain only through `sponsorPorts`: `EvmRelayerPort` is the relayer
  branch's `EvmRelayer` RPC interface (`send`, `status`, `lookup`; bigints as DO RPC carries them) and
  `SponsorChainPort` the subset of its `SponsorChain` client the handlers use, with the same names and shapes (`code`,
  `transactionCount`, `balance`, `latestBlock`, `call(req, {stateOverride})` throwing a revert as `rpc_error` with its
  data, `receipt`; checked by type against that branch's files). Until the merge a minimal JSON-RPC client of their own
  (`minimalSponsorChain`: the keyed secret, `rpc`, `rpcFallback`; `eth_chainId` checked once per endpoint and isolate;
  a JSON-RPC error is an answer, not a failover) stands in; at the merge `sponsorPorts.chain` becomes `sponsorChainFor`.
  The binding is read untyped (`relayerBinding`) so `env.ts` is the relayer branch's alone. The
  relayer object is `evm-relayer-<chainId>-0` exactly, never with a location suffix (one nonce sequence per key).
- Fixed limits (not in the manifest; `EVM_SPONSOR_LIMITS`): per IP 30 a minute across apps and the three routes; per
  account 6 sends and 20 prepares a minute; per app 120 sends and 600 prepares a minute; 3 failures per user a day; the
  budget alert at 80%; stuck after 5 minutes.
- Rejected: `eth_estimateGas` for the limit; `eth_simulateV1` for the simulation's logs (not on every node; the code
  check gives the same guarantee); answering a replay with a fresh chain read (a public batch would cost the sponsor RPC
  reads on every re-post); a per-user ETH budget (the manifest has counts per user; the app's and env's budgets bound
  the money).
- **Amended 2026-11-17 after the independent review** (branch `feat/evm-sponsor-api`; amended while building,
  **confirmed by the user 2026-11-18**). M1: before the chain reads only what the account's key holder pays for is counted: the account's minute (6)
  and the user's day of **attempts**, `perUserPerDay × 3` (90 at D836's 30; the account's without a directory user),
  so one user can't make the sponsor read the chain without bound; the app's and the env's minute and every day window
  are counted only after the delegation, nonce, gas and fee checks, so free refusals (a future nonce, no delegation, a
  stale authorization, too much gas, an RPC failure) never use up shared windows. M2: prepare answers `409
  account_unrecorded` (with `requireKnownAccount`) before any window or chain read; its per-account window is keyed by
  (account, IP) on the IP's own limiter (10 a minute); an env-wide prepare minute (2000) sits beside the app's (600);
  the user's failure count is never named (a generic `not_available`); `status` has its own per-IP window (60 a
  minute, kind `evm-sponsor-status`). L1: the simulation runs at `gasLimit − 25 000 × authorizations` (eth_call has no
  authorization list, so its intrinsic charge is that much lower: the batch gets exactly the gas it will have). L2: a
  nonce the chain shows used raises the floor to the request's `executeNonce + 1`, never to the figure an RPC reported
  (superseded by N2 below: no floor rise from a head read at all);
  a receipt outside what was reserved settles at the reservation (D848). The relayer interface is PR #70's final one:
  `send({chainId, execute, signature, authorization?, gas, maxFeePerGas, maxPriorityFeePerGas, reservedWei})` → `{digest,
  transactionHash, relayerNonce, raw, replay}` (its digest must equal the handler's, else unknown with the reservation
  kept; the handler keeps every check of its own), `lookup` with `state` `taken`, `minedHash`, `outcome`, `status` with
  `blockedReason`, the codes `fees_too_high` (→ `503 gas_price_too_high`) and `daily_cap` (→ `429 budget_exhausted`),
  each meaning nothing was sent.
- **Open: the session binding (M2).** What exists: the vault's authenticated calls (`POST /v1/wallets/record`,
  `/v1/identity/token`, `/v1/mainnet-demo/events`) prove the session with an Ed25519 signature by the session key over
  core's `identityMessage` (signer, app, session key, `issuedAtMs`, a nonce, a payload; single use through the
  `identity-proof:<session key>` markers) and `checkChainSession` (the session live on chain in the app's scope), and the
  mainnet demo adds a `walletProof` tying an address to the session. Binding prepare and send to it needs a new payload
  kind in core, the vault (WP3, not built) sending it, and the API checking that the session's account root is the
  directory user of the account: a protocol addition across core, the vault and the API, so not done here. Until then a
  holder of the publishable key can still learn from prepare whether an address is a user of the scope, and can fill the
  app's or the env's prepare minute from about 20 or 70 IPs; send is bounded by the account's own signature.
  Before mainnet. **Done 2026-11-18** (the amendment below: D856's proof is checked on both routes).
- **Open, before mainnet:** a per-user ETH budget (today counts per user, money per app and env); sliding (not fixed
  UTC-day) windows; a review of the sybil and IPv6 limits (a /64 is one IP subject); a fork test of the gas constants
  (pre-loop overhead, the 2 600 access, the event) on Base.
- **Amended 2026-11-18 for the simplified relayer (D851)** (amended while building, **confirmed by the user 2026-11-18**): the relayer's
  interface is D851's (PR #70 is closed unmerged): `send` unchanged; `lookup` → `state` `pending`/`cancelling`/`mined`/
  `closed`, `minedHash`, `outcome` `execute`/`cancel`/`consumed_elsewhere`/`never_sent`, `costWei`, remembered at least 7
  days; `status()` → `unmined`, `awaitingConfirmation`, `oldestUnminedMs`, `nextNonce`, `halted`. Its new coded error
  `relayer_halted` (nothing was sent) is answered `503 sponsorship_paused` with everything given back, and a halted
  relayer makes `GET /v1/evm/sponsor/status` answer `available: false, reason: "paused"` (a 2-second bounded read of
  `status()`). The `taken` state is gone, and so is every handling that existed only for it. In the request, a send
  settles only from a receipt for one of its own hashes.
- **Amended 2026-11-18 while integrating the relayer (D851) and the vault (D856)** (amended while building,
  **confirmed by the user 2026-11-18**). (1) The ports are the real modules: the chain is the relayer's own client (`sponsorChainFor`: ONE trusted
  read endpoint, no read failover; the minimal client is gone), the relayer stub is typed from `evm-relayer.ts`; the
  receipt's operator fee is the client's. (2) **The session proof (D856) is checked** on prepare and send, as
  `docs/api.md` specifies, before any window, replay check, directory read or chain read: core's
  `checkEvmSponsorSessionProof` (method from the path, the hash over the one parsed body, `chainId` a safe positive
  integer first), the single-use `identity-proof:` marker to `issuedAtMs + 120 s`, the share in `session` mode, the
  session on chain with one read (`singleRead`, D513: a session not visible yet is `503 session_not_visible`, not `410`,
  so a lagging node ends nothing), and with `requireKnownAccount` the account's directory user must be the session's
  account root's (`403 account_mismatch`). This closes M2's open item: prepare's `account_unrecorded` answers only the
  account's own session, and its per-account minute is keyed by the account alone (the (account, IP) keying is gone).
  The open item "the session binding (M2)" above is done. (3) **A batch no node took** (`broadcast: rejected`) is
  answered at once (no 30 s wait), the row `rejected` with `rejection` `<cause>:<code>`, the money settled later to the
  cancel's cost from the relayer's `lookup` (`outcome: cancel`, `costWei`) or the cancel's receipt. `request` charges a
  failure (`422 not_executed`); `pricing` (the relayer's follow-up) is `503 gas_price_too_high` (15 s); `relayer` and any
  cause not known yet are `503 sponsorship_paused` and `evm_relay_stuck`; neither of the last two charges the user's
  failure slot, attempts or shared windows. The relayer's coded `fees_too_low` (PR 81) is `503
  gas_price_too_high` (15 s), with the relayer's own types since `next` @ e70ac794; `relayer_busy` (also `:account`) is `429` with
  `retryAfterS` 2 (5 for `account`); a coded refusal not caused by the user's input gives their attempts back too. (4)
  **The relayer's funds:** before each send its balance (cached 3 s per isolate, forgotten after each send) must be at
  least `lowBalanceEth` and cover 3 × this send's worst case; then, binding, the audit row is inserted by one `INSERT …
  SELECT … WHERE` only while the balance covers 3 × (the reserved worst cases of every committed send of the chain plus
  this one's), so a burst across isolates can't each pass alone (after the automated review of the first version,
  which compared each request alone); else `503 sponsorship_paused` and the day's `evm_relay_balance_low` (with
  `neededWei`), so no user triggers the relayer's own low-funds halt; prepare reports `paused` for that and for a halted
  relayer. (5) **One app can't fill the
  relayer:** at most 4 of an app's sends unsettled per chain (an amount slot on `app:<id>`, a UTC-day window, given back
  by whoever settles the row), else `429 relayer_busy` (5 s). (6) **The authorization** is attached only when the account
  has no code and its pending and latest counts both equal its nonce (nothing of the account's own in flight). (7)
  **Gas** uses the relayer's own `intrinsicGas` (imported, not re-implemented: 4 a token, EIP-7623's floor of 10 a
  token, 25 000 per authorization) plus the README overhead and minGas, refused above `maxGasPerTx` before reserving;
  fees start at the relayer's own `maxStartingFees`. (8) **Success at head (an accepted risk):** the user's 200 comes
  from the first receipt of one of the row's own hashes with the account's `Executed(digest)`, before confirmed depth;
  a reorg in between could answer success for a batch that then doesn't run (on testnet, accepted; the money follows
  the receipt, and the relayer's own verdict at depth is what the reconciler uses when a receipt can't be read). (9)
  `status().halted` and the relayer's oldest unmined transaction over 10 minutes (was 5; now 2, below) write `evm_relay_stuck`, its
  title now "Free network fees: paused or slow, needs a look". (10) The e2e stack runs these routes and the real relayer
  object over its mocked chain (the stand-in is deleted); `apps/api/test/evm-sponsor-relayer.test.ts` runs the routes
  against the real object over `test/evm-mock.ts`. Found while integrating: the relayer takes a second batch of one
  account only after its own run saw the first mined (its alarm, 15 s after a change), so a user's next action within
  about that long is `429 relayer_busy` (retry in 5 s). Also found by the e2e: the vault sends `minGas = maxMinGas`
  exactly, so prepare's calldata shape must cost at least any real batch's: its deadline, minGas and signature words
  have no zero byte (a real deadline's zero byte made a shape cheaper than the batch, `403 gas_too_high`). Every new
  code has a plain sentence in the vault's `SPONSOR_TEXT` and the SDK's `SPONSOR_REASONS` (D853): paused, fees too high,
  busy, the session check, the wrong account.
- **Amended 2026-11-18 after the re-review of a0a83e25** (amended while building, **confirmed by the user 2026-11-18**). M1: the whole send after
  the session check runs inside the request's `waitUntil`, and an app's share of the relayer is derived from its open
  audit rows (checked first, then atomically in the audit row's insert with the funds check): no counter, nothing to
  leak. M2: a full share settles the app's own open rows inline first (the reconciler, at most 4, never a live
  request's); the Worker keeps its one 15-minute cron (no 1-minute pattern exists in `gen-wrangler`). M3: `lost` needs
  the relayer's `lookup` to have answered and every receipt read to have succeeded empty. L1: a second row of one digest
  whose transaction is billed to the other is `duplicate` (zero, reservation back). L2: the account's nonce floor rises
  only on the relayer's verdict at confirmed depth; every row settled at head is checked against that verdict and a reorg
  corrected by a correction billing record. **Residual:** the user's 200 (and a revert's 422) still come from the first
  receipt at head; a reorg between it and confirmed depth answers the user something the chain then contradicts (the
  books are corrected, the answer isn't: on testnet accepted); a row older than the relayer's 7-day memory is never
  checked; a corrected row's failure slot isn't revisited. L3: calldata over the relayer's limit (`batch_too_large`) and
  fees under its floor (its own `feesTooLow`) are refused before anything is sent; the relayer's `invalid_request` is our
  mismatch: `503 internal_error`, everything back, an event. L4: `/status` keeps the halt state 15 s per isolate. L5:
  `outcome_unknown` (an unknown send, a lost or unread row: "check before you try again"), `account_busy` ("your last
  action is still going through"). L6: a body that repeats a key is refused. L7: a record the ledger refuses alone is
  quarantined with an alert; without the block a cron run makes one D1 read. `evm_relay_stuck` at 2 minutes (oldest
  unmined, and unaccepted once the relayer reports it). Found while testing: workerd logs every Durable Object RPC method
  that rejects as "Uncaught (in promise)" on the callee's side even when the caller handles it (RateLimiter too): the
  handlers catch every relayer refusal; the log line is the runtime's (since PR 86 the relayer returns its coded refusals
  as values, `{ok: false, refused, reason}`, which the handlers branch on; a thrown coded error is still read the same
  way). With PR 86: the relayer's `authority_reserved` (cause `request`: the user's account had other transactions
  waiting, the batch cancelled at once) is `422 account_pending` with its own plain sentence and a failure charged;
  `sender_restricted` (cause `relayer`) is `sponsorship_paused`; `oldestUnacceptedMs` over 2 minutes raises
  `evm_relay_stuck`; fixtures within the new caps (`deadlineMaxS` 300). PR 84 removed the 15-second wait for a user's
  second action noted above.
- **Amended 2026-11-18 after the final check of 811a0c1e** (amended while building, to confirm). N1: a billing
  correction is never written for a relayer replay's row (the correction's insert requires `replay = 0`, as the first
  record's does); the reconciler only confirms a replay row and raises the floor after an executed verdict, so a reorg
  that changes the original send's transaction is corrected once, on the original's record. N2: a `nonce_stale` answer
  no longer raises the account's nonce floor (it came from `nonce()` read at head: a reorg in which the batch then fails
  would have left the floor above the chain's nonce for good); only the relayer's verdict at confirmed depth raises it.
  A stale copy now reads the chain each time (the account's minute and the user's day still bound it). **Known and
  accepted** (no code): up to four `unknown` rows whose sends never reached the relayer object hold the app's
  in-flight share until the reconciler settles them (about 65 minutes); a full share re-runs the inline settle (at
  most 4 rows, never a live request's) on each attempt, bounded.
- Address impact: none.

- Amendment, 2026-11-18 (branch `fix/evm-sponsor-gas-limit-not-users-fault`; decided while building, **to confirm**): a
  batch the network refuses over its gas (`gas_limit`) is not the user's failure. The gas is the handler's own
  (`sponsorGasLimit`, bounded by the relayer's checks), so such a refusal is a gas-model or settings fault on our side,
  and the Tech Lead's rule is that failures not of the user's making are not counted against them. Of the two ways, the
  smaller: the relayer keeps the cause `request` (the batch is cancelled at once and the relayer never halts, so no user
  can pause it; making it `pricing` would also change how the relayer reprices its own cancels and give the "fees too
  high" sentence), and only the handler treats `request:gas_limit` as ours: `503 relayer_unavailable` ("This action
  couldn't be sent right now", retry after 60 s), the user's attempts, the shared windows and the failure slot back
  (as for `pricing`), every one logged `evm_sponsor_gas_refused`, and the hour's `evm_relay_stuck` with
  `{rejected: "gas_limit", gasModel: true}` (its own row) so staff see a gas-model bug; the playbook "Free network fees
  are paused or slow" says to hand it to an engineer. A copy is answered the same from the row. Also the playbook of
  `evm_relay_receipt_odd` explains its `priceAboveMaxFee` variant (D868): the network reported a higher price than the
  relayer's own limit; billing used the limit; likely a misreporting node, no money lost. Not changed (same argument,
  for a later decision): `oversized`, whose bound (32 KiB of calldata) the handler also enforces before sending.
  Tests: `apps/api/test/evm-sponsor.test.ts`, `apps/api/test/evm-sponsor-relayer.test.ts`.
