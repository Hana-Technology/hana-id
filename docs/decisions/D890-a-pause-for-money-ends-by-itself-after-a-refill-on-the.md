### D890. A pause for money ends by itself after a refill, on the relayer's own evidence only (the one exception to "nothing clears a halt by itself")
- Date 2026-11-23 · Status: the automatic restart **decided by the Tech Lead 2026-11-23**, after hand-testing an
  out-of-money pause ("Why can't we auto resume after refilling? why did we decide we need someone to look at it before
  resuming?"; to the proposal below: "yes I want this"), with three staff-page fixes from the same test (a fresh
  "Check again" on the tile, the out-of-money steps reworded so nobody sends money twice, the tile's words once the
  money is there); the checks beyond the Tech Lead's four, the bounds, the cadence, the second endpoint, the amounts and
  the sentences decided while building, to confirm; three of them **confirmed by the Tech Lead 2026-11-23** from their
  description, not hand-tested ("confirm 1 to 8": the daily and 30-minute bounds, the relayer-code check on every run,
  shipping switched off), the split at the end of "To confirm" · Built: `apps/api/src/evm-relayer.ts` (`#autoRestart`,
  `#autoCheck`, `#autoBlocked`, `#resumeVerdict` and `#endHalt` shared with `staffResume`, the money cadence in
  `#schedule`, `staffStatus().autoRestart`, `status().autoRestartedAt`), `evm/sponsor-chain.ts`
  (`sponsorSecondEndpoint`), `evm/sponsor.ts` (the cron raises `evm_relay_auto_resumed`), `evm/sponsor-settle.ts`,
  `evm-relayer-staff.ts`, `migrations/0024_evm_relay_auto_resumed.sql`; `packages/console-core` (`EvmRelayAutoRestartView`,
  the event kind and title); `apps/admin/src/evm-relay.ts` (`moneyExplained`, `autoBlockedWords`, `testEthUp`, the
  states "Paused: needs money" and "Restarting by itself"), `status.ts` (`?fresh=1`, `FRESH_MIN_MS`, `STALE_AFTER_MS`,
  `checkAgain`), `security.ts`, `public/app.js`; `packages/playbooks` (`evm-relay-auto-resumed`, `evm-relay-paused`);
  `apps/e2e` (the admin lane's second endpoint and the scenarios `money-arrives`, `refill`, `out-of-money-again`);
  tests `apps/api/test/evm-relayer.test.ts` ("D890: …"), `evm-mock.ts`, `migration-0003/0006.test.ts`,
  `test-anvil/halts.test.ts` (9d, 9e), `apps/admin/test/evm-relay.test.ts`, `status.test.ts`,
  `test-spa/evm-relay.test.ts`, `apps/e2e/tests/admin-portal.spec.ts`. Current state: `docs/security.md` "The EVM
  relayer object", `docs/architecture.md`, `docs/operations.md` "EVM sponsorship relay", `docs/go-live-after-freeze.md`.
- The Tech Lead's four conditions, as agreed: (1) the only pause reason is out of money; (2) no sign of the key being
  used elsewhere was seen during the pause; (3) the wallet is back above the low-balance mark; (4) a fresh check finds
  nothing else wrong. Every other pause reason keeps waiting for a person, exactly as before.
- **The argument.** A thief draining the wallet must move its money, and an account's money moves only in these ways.
  Auto-restart is only as safe as this list is complete:
  1. *Our own sponsored actions, their bumps and cancels, staff fillers.* Each uses one of the relayer's own slots
     (nonces), is a record with its own receipts, and costs at most its gas at the gas price limit (plus the OP Stack
     L1 data fee and operator fee, which `receiptCostWei` counts); the day's backstop caps them (2 × `dailyBudgetEth`).
  2. *A transaction signed with the key somewhere else.* It uses a slot: the count goes above `nextNonce`
     (`foreign_transactions`), or one of our waiting slots is used (`nonce_consumed_elsewhere` at confirmed depth), or a
     gap, or a leak-type refusal. Each already halts or marks the pause `leakSeen` (D843 re-check M). Two windows the
     halts didn't cover, now closed for the restart: such a transaction mined at one of our slots but not yet at
     confirmed depth (no condition yet: the restart needs every record below the latest count to have its own receipt,
     `unexplained_slot`), and one waiting in the pool at our slot (our rebroadcast is turned away: the restart needs
     every waiting record taken by an endpoint, and in a money pause the record's refusal stays a condition).
  3. *An EIP-7702 authorization signed with the relayer's key and carried by another account's transaction.* It is
     valid only at the relayer's current count and, when applied, raises it by one (EIP-7702): seen as (2). But it
     installs code (`0xef0100` + an address) at the relayer's own address, and from then on anyone can call that
     address and move its money with **no further slot used**: no count would ever show it, and the relayer never read
     its own code (the handlers read the user's account's code, the admin the helper program's). A key leak handled with
     "Set the next slot number" but without replacing the key could leave that in place. So the restart needs no code
     at the relayer's address (on both endpoints), and code found there by the trusted endpoint marks the pause
     `leakSeen` (the leak steps; Resume needs the key confirmed).
  4. *The OP Stack L1 data fee and operator fee* are charged only on the relayer's own transactions: part of (1).
  5. *Anything else:* an account's balance also falls by nothing a user's batch does (its calls may not target the
     relayer, and with no code at the relayer nothing can call into it); money sent to it only raises it. **An L1→L2
     deposit transaction** sent from Sepolia with the same key (`OptimismPortal.depositTransaction`): per the OP Stack
     spec (from the spec, not yet tested; go-live "Checks on Base Sepolia" item 1), for an account with no code its L2
     `from` is the same address (not aliased), its `value` is taken from the relayer's L2 balance, and its L2 count rises
     whether it succeeds or fails (this predates Regolith, which only added `depositNonce` to receipts). It never sits in
     the L2 pool, so `pending` can't show it before it lands; once it lands the count is past `nextNonce`
     (`foreign_transactions`), so it is (2).
- **The exact conditions**, all of them, checked in this order on an alarm run only (`#autoCheck`; never by a
  request): the pause's reason is `relayer_cannot_send` with `insufficient_funds`; not `leakSeen`; fewer than 3
  automatic restarts this UTC day; the pause began 30 minutes or more after the last automatic restart; the settings
  readable and a second endpoint configured; the key loaded and the records' signer; the pause at least 60 s old;
  **the run's own verdict is staffResume's** (`#resumeVerdict`, the same code: no condition, a gap seen once
  included, and complete) on that run, which is the fresh check (it read the counts, the receipts and rebroadcast what
  waits); every record below the run's latest count has its own receipt and every record waiting at head was taken by
  an endpoint (not refused, no price refusal); the run left room for the reads below (≤ 41 of the 50 subrequests); then
  fresh reads of the trusted endpoint: the latest and pending counts not below the run's, not above `nextNonce`, every
  record below them with its own receipt; the balance at least **`lowBalanceEth` plus every waiting record's gas at the
  gas price limit (× 2 on an OP Stack chain)**; no code at the relayer's address; then the **one other endpoint**
  (`sponsorSecondEndpoint`: `rpcFallback`, else `rpc` when the keyed URL is the read one) gives the same latest count,
  a pending count from it to `nextNonce`, a balance at least the same amount, and no code. A failed read waits for the
  next run. Then the halt ends exactly as staffResume ends it (`#endHalt`). staffResume itself is unchanged in every
  state, the key confirmation gate included.
- **"No sign of the key used elsewhere", precisely:** the pause not `leakSeen` (set by any leak-type condition any run
  saw during it, the pause's own reason, a staff Close, Fill or Set the next slot number during it, and now code at the
  relayer's address); no condition on this run (a gap seen once included); the run's and a fresh read's counts
  explained by our own records alone (above); no code at the relayer's address; the other endpoint agreeing.
- **One trusted endpoint, and why a second check for this one decision.** D851 takes every piece of evidence from one
  read endpoint. Until now a person who refilled also looked at the wallet on the explorer before pressing Resume; the
  restart drops the look after the refill (the look before sending money stays the first step). A lying or lagging
  endpoint could under-report the count (hiding a thief's transaction) or show a refill that isn't there. So the
  automatic restart, and only it, also asks the one other configured endpoint (outside `local*` envs always set:
  `rpcFallback` is required there, a different provider) and waits for a person when it disagrees or doesn't answer.
  It can only hold the restart back: it is never evidence for a halt or a mark. A `local*` env without one never
  restarts by itself (`no_second_endpoint`). Cost: 5 calls, only on a run where the balance already covers it.
  Residual risk: both endpoints wrong the same way (both behind the same sequencer feed): a thief's transaction in the
  last moments before the check is unseen, it restarts, and the next runs see the transaction: for 10 minutes after an
  automatic restart the relayer runs every 15 to 60 s, records or not (amended after the review: it used to go hourly
  with nothing waiting), so a leak halt follows within about a minute. What a restart on a leaked key costs: users' actions go through for that time (no user's
  money is at risk: the relayer only pays gas for Executes each user signed), and money left in the wallet can be
  taken, which the thief can do with or without the restart. Each restart is raised as an event.
- **The amount.** The restart needs `lowBalanceEth` plus what is waiting at the gas price limit ("back above the
  low-balance mark", with what is waiting paid for); exactly that much restarts it (tested below, at and above).
  staffResume needs no amount: it passes once the waiting records' copies are taken, which a node checks against each
  one's own gas × max fee; that is why a wallet at about 1.0001 test ETH could be resumed. The tile's old "Send at least
  1.01 test ETH" was `lowBalanceEth` (0.01) + `dailyBudgetEth` (1) of the local stack's settings (`refill`, `explainChain`):
  the minimum of nothing. Now the tile asks for the real minimum of whichever restart applies, less the balance it read,
  rounded up to 0.0001: for a restart by itself `restartWei` (as above); for Resume `resumeWei` (what waits, at its own
  fees) plus one action's worst cost, so the next action doesn't pause it again; with the day's budget as context.
- **Bounds.** At most 3 automatic restarts a UTC day (`EVM_RELAYER_AUTO_RESTARTS_PER_DAY`); a pause that began within
  30 minutes of the last one (`EVM_RELAYER_AUTO_RAN_OUT_AGAIN_MS`: the money ran out fast) waits for a person however long
  it lasts; never in a pause's first 60 s (`EVM_RELAYER_AUTO_MIN_PAUSE_MS`: several runs looked at the chain first).
  Each restart is recorded as a staff action is (who `relayer (automatic)`, when, `resume`, done, a note with what it
  saw: the trusted endpoint's balance, the amount needed, its counts and the block, no code, the other endpoint's counts
  and balance; `auto: true`), so a page read before it acts on nothing (`version_conflict`), and raised by the API's
  15-minute cron as `evm_relay_auto_resumed` (one per restart, the status's `autoRestartedAt`; title "Gas sponsorship:
  restarted by itself after the relayer wallet was refilled", playbook `evm-relay-auto-resumed`; D1 migration 0024
  rebuilds `security_events` to allow it). **D851's review rule holds:** nothing a user sends to the API can halt or
  restart it (send, replays, status and lookup never run it; a refused send stores nothing and sets no alarm; tested).
  A transfer on chain by anyone can meet one condition only, the balance: that is money given to Journear, not a
  request, and every other condition is the relayer's own evidence; at worst someone restarts gas sponsorship by
  funding it, as a staff refill would, within the bounds above.
- **The cadence (D882's open question, answered).** While paused for money: every 15 s for the pause's first 10 minutes,
  then every 60 s, with or without a record waiting (never hourly): a refill is noticed within about a minute (it restarts within 2 minutes, after the review). Cost, with
  D882's measure of about 6 provider calls a run (now 7 with the run's balance read only when everything else allows a
  restart; usually the waiting record's refusal decides first, with no extra read): 5,760 runs a day before, about 1,480
  now (40 in the first 10 minutes, then 1,440), so about 35,000 calls a day become about 10,000. Other pauses keep their
  D882 cadence (unchanged here).
- **The staff page.** (a) **Check again** on the Gas sponsorship tile: `GET /api/status?fresh=1` (staff only, as the
  page): it skips the page's 30 s cache and reads every part again (about 20 outbound calls, two of them on the relayer's
  network: its balance and the helper program's code, the latter cached 10 minutes in the API), at most once per 10 s
  per isolate (`FRESH_MIN_MS`; sooner, the last read answers and the page says when the next fresh one can be taken).
  The tile says when its reading is older than 15 s: "This reading is from 25 s ago. Money sent since then shows after
  Check again." (b), (c) the words (staff side, D853 and D879): before the money arrives, **Paused: needs money**:
  "The relayer wallet is out of money, so gas sponsorship is paused for everyone. It restarts by itself once the wallet
  has enough." Steps: the safety check (unchanged: "Open the relayer wallet on Basescan (its address is below). If money
  went out in transfers nobody at Journear made, stop: tell an engineer now and don’t send money."); "Send at least
  {amount} to the relayer wallet ({0x12ab…cd34}; its whole address is below) from {faucet}. That is the least it needs
  to restart by itself. A day of gas sponsorship can use up to {budget}."; "It restarts by itself within 2 minutes
  of the money arriving. You don’t need to press Resume."; "Send it once. The balance on this page can be up to 30 s
  old: press Check again to see the new amount before you send more." The money there: **Restarting by itself** (amber):
  "The relayer wallet has money again ({balance}). Gas sponsorship restarts by itself within 2 minutes." Steps:
  "Nothing to do: don’t send more money, and you don’t need to press Resume."; "If it still says this after 2 minutes,
  press Check again. If it is still paused then, press Resume on the Gas sponsorship page." When it can't restart by
  itself (**Paused: needs a person**): "… It can’t restart by itself this time: {why}." with Resume's amount and "Then
  press Resume on the Gas sponsorship page.", or with the money there "The relayer wallet has money again ({balance}),
  but gas sponsorship can’t restart by itself: {why}." with "Don’t send more money.", the wallet check, "Then press
  Resume …"; {why}: "it has already restarted by itself 3 times today (UTC), the most it may", "it ran out of money
  again within 30 minutes of restarting by itself, so a person should look first", "this environment has no second
  network server to check the wallet with", "the relayer’s key isn’t loaded". The two servers disagreeing: "…, but gas
  sponsorship hasn’t restarted by itself: the two network servers it checks with don’t agree about the wallet." with
  the wallet check and Resume. Restarted: **Working**, the line "Last restart: Restarted by itself after a refill, 4 s
  ago (1 of 3 today)"; the staff log row "The relayer itself · Restarted by itself after a refill". A line "Restarts by
  itself: Yes, once the wallet has {amount} · 0 of 3 automatic restarts used today" (or "No: {why}") during a pause for
  money. No second "running low" issue beside a pause for money (it asked for money twice, in two amounts). The Resume
  tool says "You don’t need Resume for this pause: it restarts by itself within 2 minutes of the money arriving.
  Resume still works if you want it to restart now." A leak sign keeps the leak steps, never a refill.
- **Also found, fixed after the review:** at send, when a batch was refused for a relayer-side reason
  (`insufficient_funds` among them), its cancel was signed and stored but not broadcast until the next run (`code ??=
  this.#afterBroadcast(…)` in `#sendLocked` skipped the broadcast because `code` was already set). Now it is broadcast
  at once, as D851 item 2 says, and its own refusal counts only when the batch's didn't.
- **Amended after its security review (2026-11-23; the coordinator's call with the reviewer's recommendation, to
  confirm by the Tech Lead; the review found the restart stricter than staff Resume, and "no halt and no resume by a
  user's request", the bounds, the atomicity and the migration sound).** Safe to merge; NOT to be switched on before
  the checks on Base Sepolia (go-live) are recorded. Changes:
  1. *A common race read as a disagreement.* Our own waiting transaction often lands between the trusted endpoint's read
     and the other's (Base: 2 s blocks). A difference in the latest count made only of slots our own records hold
     (each waiting or with its own receipt) is now `counts_moving`: no restart that run, no alarm. Every check records
     how many runs in a row found the same blocker (`streak`); a disagreement is logged as an error, and named to staff,
     only from the second run.
  2. *Code at the relayer's address checked everywhere* (decided): one `eth_getCode` on the trusted endpoint per run, at
     the first send's nonce read (code there: nothing stored or sent) and in staffAdoptNonce (refused, never a re-baseline
     over code); code is a leak-type halt (`relayer_has_code`, console-core `isLeakHalt`), or marks a pause `leakSeen`.
     This closes the channel the counts can't see: a delegation planted before the relayer's first send (when it reads
     the pending count once) or before a staffAdoptNonce re-baseline. A code read that fails makes the run incomplete
     (no halt; staffResume and the restart wait). Staff words: "A program has been attached to the relayer wallet. Only
     someone with the relayer’s key can do that, and it lets them move the wallet’s money at any time." with the leak
     steps. Its event is the halt's (`evm_relay_stuck`, with the reason); the paused playbook names it among the leak
     signs. Cost: one more provider call a run.
  3. *Another condition seen during a pause for money* (a wrong key loaded then restored, a slot stuck past its time
     limit, another refusal code, a gap seen twice) now marks the pause `otherSeen` (the first such reason): the
     restart then waits for a person (`other_seen`), whatever clears later.
  4. *The second endpoint must be another provider:* outside `local*` envs a configured URL of the read endpoint's
     provider is skipped (the Worker compares the hosts' last two labels, `sponsorProviderOf`, stricter than the
     manifest's registrable domain; the manifest also checks `rpcFallback` against `rpc`, not against the keyed secret);
     none left: `no_second_endpoint`, said to staff.
  5. *Staff see every persistent blocker:* "Restarting by itself" only while the relayer's own latest check waits for the
     money or names a blocker seen once; a blocker seen on two runs in a row is named ("it can’t reach its second network
     server to check the wallet", "the network’s main server isn’t taking its waiting transaction", "it can’t read the
     wallet from the network right now", "it has too much to check on each run right now", "it can’t finish checking the
     network", "the network shows a transaction it can’t match to its own yet", "its own check of the network still finds
     a problem", "the two network servers it checks with don’t agree about the wallet"), with the wallet check and
     Resume. The money counts as arrived by this page's balance read or the relayer's own.
  6. *Watched after a restart:* for 10 minutes after an automatic restart the alarm runs every 15–60 s, records or not.
  7. *The trusted pool itself:* `accepted` is sticky and any endpoint's, so the restart now needs the TRUSTED endpoint
     to have taken (or already hold) each waiting record on that very run (the broadcast's answer says which endpoint
     took it: `byRead`); a thief's transaction holding our slot in that pool while the fallback takes ours blocks it
     (`waiting_not_taken`). "Every used slot has its own receipt" means one was seen at some point (`seen`), not re-read
     on that run (a reorg un-sees it on a later run).
  8. *The at-send cancel* is broadcast at once (above).
  9. *Words true in every state:* "within 2 minutes" (the 60 s cadence, one more run, the 60 s minimum age) everywhere;
     the Resume tool says "The wallet already has enough for Resume, if you want it to restart now." only when the
     balance covers what Resume needs, else "Resume needs at least {X} in the wallet first: before that it says no.";
     the restart's amount now also includes **one more action's worst cost** (`maxGasPerTx` at the gas price limit, ×2
     on OP Stack), so it doesn't restart into an immediate second pause that then needs a person (chosen over a manifest
     rule `lowBalanceEth` ≥ that cost: no schema rule, and the tile's X is exactly the code's threshold); the step reads
     "That is the least it needs to restart by itself, with room for the next action."
  10. *A switch, default off:* the chain's `autoRestart` (manifest `evm.sponsor.chains.<id>.autoRestart`, optional
      boolean, default false; `switched_off` otherwise): the restart stays off in every deployed env until the six
      checks on Base Sepolia (go-live) are recorded; staff Resume always works. On in the local stack's admin lane and the
      tests that need it.
  Tests: each condition alone (code at first send, while working, while paused, at staffAdoptNonce, at staff Resume,
  planted then cleared; another condition then cleared; the second endpoint a block ahead; the trusted pool refusing
  while the fallback takes; a fresh balance read failing; settings unreadable and switched off; eviction between checks;
  a foreign transaction at the next slot after the refill; the streak; the watch after a restart; the at-send cancel);
  the anvil lane's 9f (the relayer key's EIP-7702 authorization carried by another account: count +1, code, a leak,
  never a restart, cleared to the zero address). Not tested alone: `busy` (it needs a run of over 41 fetches, which the
  fake chain can't stage without many dozens of records) and an eviction in the middle of a check (the check writes
  nothing before its one final write, so an eviction then leaves the pause exactly as it was; tested between checks).
- Rejected: restarting by itself for any other reason (each needs a person's judgement, D851); the balance alone (the
  thief case: money there says nothing about who moved it); the second endpoint for staff Resume too (the Tech Lead kept
  Resume as it is; a person can look at the explorer); backing off to 5 minutes while paused for money (a refill noticed
  up to 5 minutes late); the event raised by the relayer object itself (D1 writes inside the relayer's queue; the cron
  already reads its status every 15 minutes); a minimum of `lowBalanceEth` + `dailyBudgetEth` (the old "1.01": not a
  minimum).
- Address impact: none (no path, key or derivation input changes).
- To confirm: (1) the checks beyond the Tech Lead's four (the counts explained by our own records, no code at the
  relayer's address, the second endpoint); (2) the bounds: 3 a UTC day, 30 minutes since the last restart, 60 s into a
  pause; (3) the cadence (15 s for 10 minutes, then 60 s); (4) the amounts (restart: the low-balance mark plus what waits
  at the gas price limit; Resume: what waits at its own fees plus one action's worst cost) and rounding up; (5) the
  sentences above, the labels "Paused: needs money" and "Restarting by itself", "network server(s)"; (6) Check again's
  10 s floor and the 15 s "old reading" note; (7) the event's title and its "info" playbook; (8) **for the Tech Lead**:
  should staff Resume and every run also check the relayer's own code (today only the automatic restart does: code at
  its address is a leaked key whatever the pause), and should the at-send cancel be broadcast at once (above); (9) on
  Base Sepolia before enabling: that a deposit transaction from L1 raises the relayer's L2 count (above), and the second
  provider's `pending` count behaviour (D851 item 18's checks, now for `rpcFallback` too).
  **2026-11-23** ("confirm 1 to 8", from the description, not hand-tested; quoted in "Confirmed in one batch,
  2026-11-23" at the end of this file): **confirmed by the Tech Lead**: of (2), at most 3 automatic restarts a UTC day
  and a person needed when it runs out again within 30 minutes ("At most 3 automatic restarts a day. If it runs out
  again within 30 minutes, a person is needed."); of (8), the relayer-code check on every run, amendment 2 ("The
  planted-code check runs on every check, not only at restart."); amendment 10, shipping switched off behind
  `autoRestart` ("It ships switched off until the six real-network checks are done."). Still open: of (2), never in a
  pause's first 60 s; (1), the second endpoint's exact rule included (amendment 4); (3); (4), with amendment 9's extra
  action's cost in the amount; (5); (6) Check again's timings; (7); of (8), the at-send cancel broadcast at once; (9)
  (checks on Base Sepolia before it is switched on).


Amends: D851, D882
