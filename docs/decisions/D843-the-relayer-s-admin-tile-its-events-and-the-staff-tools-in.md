### D843. The relayer's admin tile, its events and the staff tools in the admin portal, in plain words
- Date 2026-11-18 · Status: building the admin tile, events and staff tools **decided by the user 2026-11-18**; the
  details below decided while building, to confirm; what the Tech Lead's hand test showed **confirmed by the Tech Lead
  2026-11-23** (hand-tested on the local stack 2026-11-19 and 2026-11-23: "for test 4 I think it looks clear", "test 4
  looks good"; "confirm the batch"), the rest still open (the dated note after "Rejected" below) · Built (not deployed, nothing live): `packages/console-core/src/
  evm-relay.ts` (the views and inputs), `health.ts` (`ApiSystemStatus.evmRelay`), `staff.ts` (the audit actions),
  `apps/api/src/
  evm-relayer-staff.ts` (the admin view: `evmRelayerStaffOverview`, `evmRelayerStaffDetail`, `evmRelayerStaffAct`),
  `rpc/admin.ts` (`systemStatus.evmRelay`, `evmRelayDetail`, `evmRelayAct`), `system-status.ts`, `evm-relayer.ts`
  (`staffStatus().day`); `apps/console/src/audit.ts`; `apps/admin/src/evm-relay.ts` (the words and the two routes),
  `status.ts` (the tile), `security.ts` (event titles and playbooks), `public/app.js` and `app.css` (the tile's words,
  the page `/free-network-fees/<chainId>`); `packages/playbooks` (six playbooks); tests `apps/api/test/
  rpc-evm-relay.test.ts`, `apps/api/scripts/test/evm-relayer-staff.test.ts`, `apps/console/test/staff-actions.test.ts`,
  `apps/admin/test/evm-relay.test.ts`, `status.test.ts`, `apps/admin/test-spa/evm-relay.test.ts`. Current state:
  `docs/operations.md` "Free network fees in the admin portal (D843)" and the relayer's halt table, `docs/architecture.md`
  "Free network fees in the admin portal", `docs/security.md` "The EVM relayer object", `docs/api.md` (AdminRpc and
  the admin routes), `apps/admin/README.md`.
- Details decided while building (to confirm):
  1. **Cost.** `systemStatus` reads the relayer only when the env has `evm.sponsor` (absent: the field is absent and
     nothing is called; `gen sandbox-dev` output unchanged): per chain the object's staff status (storage only) and
     two reads of the trusted endpoint (relayer balance, the pinned delegate's code), each with its own 5 s deadline,
     each failing on its own. The admin's 30 s status cache covers it. A refused block answers `bad_config`, nothing read.
  2. **Plain states.** The tile names its state in words: Working, Paused: needs a person, Low on money (under
     `lowBalanceEth`; red under one transaction's worst cost, deploy-check's floor), Not set up (no block: grey, never an
     issue; the key unset: amber, it is the off switch; the key or the block refused: red), Needs a person (the
     account helper program, the pinned delegate's address, without the pinned code hash, or a second problem worse
     than the main state), Can't check right now. Each halt reason (and each `relayer_cannot_send` code) has one
     sentence and numbered steps, the runbook's table reworded (D853); the code for engineers stays apart. A nonce is
     called a **slot** on these pages.
  3. **Today's spend** is the handlers' own count on the env's day budget (`RateLimiter.spent`, read only, 2.5 s
     deadline; the count `evm_relay_budget_high` fires on), shown against `dailyBudgetEth` (amber from 80%, red when
     used up). The relayer's own backstop count stays in the view (`spentTodayWei`), and `staffStatus()` now says
     which UTC day it counts (`day`), so an earlier day's count is never shown as today's.
  4. **Records.** Slot, action or staff filler, on the network or not, taken by a node or not, cancelling, sent and
     time limit, each copy's hash with a Basescan link built by the admin Worker for a well-formed hash only, the
     refusal code, and the app from `evm_sponsor_sends` by chain and digest (D848; a failed read: "Can't check right
     now"). Never the account, raw transaction, calldata or signature. "Waiting" is amber once the oldest transaction
     not on the network, or not taken by any node, passes 2 minutes (when `evm_relay_stuck` fires).
  5. **Tools by risk.** Resume (primary, offered only while paused); Cancel per slot (not on a slot already on the
     network, not past 8 copies, not without the key); under a folded "Advanced: rarely needed" with a red warning:
     Fill a gap (only with a `nextNonce` above 0 and the key), Close as "used by something else" (slots not on the
     network), Set the next slot number (only with nothing waiting). No tool on a relayer that never sent anything or
     whose records disagree. The relayer checks every one regardless; its refusal is shown in words, never retried.
  6. **Every use audited twice** with the existing `StaffRpc.recordStaffAction` pattern (the Support ID lookup's
     order): `evm_relay.staff_action` (tool, chain, slot, note; target the chain id) before the call, no row no
     action; `evm_relay.staff_result` (the answer) after, its failure only logged. Org-less: no partner's view; the
     feed mails them to the security alias. The audit's detail strings stay at 128 characters except this note (300).
  7. **Replay and stale pages.** The request id is the audit row's key (a replay is `already_applied`, nothing done);
     the page sends back the halt's start and the newest staff action's number it showed (`seen`), and the API acts
     only while the relayer still shows both (`version_conflict` otherwise), so a double submit or a stale tab does
     nothing. Notes: 10–300 characters, trimmed, one line, no control or bidirectional characters.
  8. **The source test's allowlist** gains exactly `rpc/admin.ts`, which may import only the three admin-view
     functions, never the guard, a tool or the binding, and use them only in `hana`-actor methods.
  9. **Events.** The six sponsorship kinds (D848, D852: `evm_relay_stuck`, `_balance_low`, `_budget_high`,
     `_receipt_odd`, `_nonce_taken`, `evm_billing_late`) and the NEAR relay's `near_billing_late` (D863) each have a
     playbook in plain words written from the alert tables as merged (the stuck alert's four causes and 2 minutes,
     `quarantined`, the five NEAR counts); the Feed and notices page shows each event's title and playbook.
  10. **No admin e2e.** `apps/e2e` has no admin portal coverage (the local stack runs no admin Worker), so the local
      relayer on chain 31337 isn't driven from the portal; AdminRpc is tested against the real relayer object (a fresh
      one) and fakes of every state, the SPA in happy-dom over the Worker's own answers (`test-spa/`), and the
      screenshots come from the SPA preview's fake scenarios.
- Amended after its independent review (2026-11-18, to confirm):
  11. **(H1) A possibly leaked key is an engineer's job first.** Every halt that means the relayer's key may be used by
      someone else (console-core `isLeakHalt`: `nonce_consumed_elsewhere`, `nonce_gap`, `foreign_transactions`, and
      `relayer_cannot_send` with `replacement_underpriced`, `sender_restricted`, `nonce_too_low` or `nonce_too_high`)
      has the same steps: tell an engineer now, no money to the wallet; the engineer follows "A relayer key leaked"
      (sponsorship off, the money moved out, the key replaced); the slot tools are the engineer's after that; Resume
      only when the engineer says so. No refill is asked or raised beside such a halt. Resume no longer says "always
      safe": the relayer checks the numbers, not whether its key is safe. After such a halt Resume isn't the primary
      button and needs the tick "An engineer has confirmed the key is safe or replaced", kept in the audit row
      (`keyConfirmed`) and in the relayer's note; the API refuses it otherwise (`key_confirmation_required`). The tile
      says when the records' signer differs from the settings' wallet (the key was replaced since the stop).
  12. **(M1) Replays and races.** The relayer's staff methods take what the page showed (`expect`: the halt's start,
      the newest staff action's number) and check it inside their single-threaded queue (`version_conflict`, recorded
      like any refusal); a small, additive change to the staff methods only, nothing in sending. Each page load carries
      a one-time token (`evmact_…`) that is the audit rows' request id, so the same form sent twice is `already_applied`
      (the request's own id is new per request and couldn't catch that).
  13. **(M2) Cancel only past a slot's time limit**, or during a `stuck_past_deadline` pause: offered so on the page and
      enforced in `evmRelayAct` (`not_past_deadline`) before the relayer is called.
  14. **(M3) The next slot number from the network**, never from an explorer's list (which counts incoming transfers):
      the detail page reads the relayer address's latest and pending counts from the trusted read endpoint, as the
      relayer does, and pre-fills them ("The network says the next slot number is N"); unreadable or still moving: ask
      an engineer, or wait.
  15. **(M4) Deploy order and older pieces.** `systemStatus.evmRelay` is always sent (`absent` included); a missing
      field means an older API: the tile says "This page is newer than the API: deploy the API first" (amber). The page
      and the tools say the same when the API lacks the method, and a tool asks `AdminRpc.evmRelayVersion` before its
      audit row, so nothing is recorded or done; an older console refusing the audit action is said too.
  16. **(L1–L8)** `stuck_past_deadline`'s steps say what to do when Cancel is refused over the fee limit or has no
      button (8 copies); after a refused Resume the answer shows the relayer's latest condition and its steps; the
      fence test also refuses a re-export or a dynamic import of the staff module in `rpc/admin.ts`, and the tool
      mapping is exhaustive (an unknown tool refused, never mapped to another); notes are checked as plain text in the
      API and in the console's audit input too, the filter adding U+061C, U+200B–U+200D, U+2060–U+2064 and U+FEFF; the
      overview has a 6 s deadline (`timeout`: only this tile degrades) and the helper program's code hash is cached 10
      minutes per isolate; a `nonce_gap` with several empty slots: fill each, lowest first.
  17. **The read endpoint (D851 as amended, PR 90).** Outside `local*` envs sponsorship is off without the secret
      `EVM_SPONSOR_RPC_<chainId>`: the tile's own "Not set up" case with the upload step (`readEndpoint: 'missing'`).
  18. **(L2) Closing a slot and billing.** In the code reviewed, `settleAsCharge(consumed_elsewhere)` kept the full
      reservation as the send's cost (counted on the app's and the env's day budgets) and wrote a billing record with
      that amount under the partner's app. Open question put to the Tech Lead, answered 2026-11-18: the partner is not
      charged (D869, a separate PR); the Close tool already says "The user's action in it is marked as not done. The
      app is not charged: Journear covers it."
  19. **(Re-check M, 2026-11-18) A leak seen during any pause.** The thief case: a pause for money, then someone with
      the key empties the wallet. The relayer now marks its pause `leakSeen` when, during it, it sees a leak-type
      condition (foreign transactions, a slot used elsewhere, a gap, a leak-type refusal: console-core `isLeakHalt`),
      or staff close, fill or set a slot; the mark goes with the pause (cleared by Resume). `staffResume` takes
      `keyConfirmed` and refuses `key_confirmation_required` on a marked pause without it, recorded in its staff log,
      so the relayer enforces the confirmation itself, not only the API. The change is confined to the relayer's halt
      and staff code (`#halt`, a new `#markLeak`, `staffResume`, `#staffAct`, the halt call in the alarm). The API's
      check and the page use `needsKeyConfirmation` (the halt's reason or the mark); the page also switches to the leak
      steps when the network counts more of the wallet's transactions than the relayer sent (the detail page's read;
      code `chain_ahead`). The out-of-money steps gain a first step: "Open the relayer wallet on Basescan (its address
      is below). If money went out in transfers nobody at Journear made, stop: tell an engineer now and don't send
      money."
  20. **(Re-check L1) What the tick is.** "An engineer has confirmed the key is safe or replaced" is the acting staff
      member's own recorded statement: a speed bump with an audit trail (the audit row, the relayer's note), not a
      second person's approval; nothing checks that an engineer said it. Two-person approval (a second staffer
      approving a Resume after a leak) is a possible later step.
  21. **(Re-check L2) What the page token is.** The one-time `evmact_…` token protects against the same form being sent
      twice (`already_applied`); it is not a security control (Access, the CSRF checks, the staff list and the relayer's
      own checks are).
  22. **(Re-check L3) A fresh view before the next send.** After any refused, conflicting or unclear answer (a stale
      page, a used token, an outage) the page reads its view and a new token again before anything else can be sent,
      and shows the answer at its top; only a check inside the page itself (nothing sent) stays on the form.
- Rejected: running the tools from the API's own routes (no public route may reach them); a precheck that refuses in
  the API what the relayer would refuse (the relayer is the one guard; a second copy of its rules drifts; the two
  page-level rules above, the time limit and the key confirmation, are the staff process's, not the relayer's);
  retrying a failed tool call (whether it acted is in its own log); showing the users' accounts (staff see a user only
  through the audited Users screen).
- **2026-11-23, the batch confirmation** ("confirm the batch", the note "Confirmed in one batch, 2026-11-23" at the
  end of this file): **confirmed by the Tech Lead** as hand-tested on the page (as renamed by D879): item 2 for the states
  the hand test reached, items 3 and 4, item 5 as far as Resume, and the out-of-money steps with item 19's first step,
  through out of money → refill → Resume as it was then (D890 changed that flow later). **Still open**: items 1, 6, 7, 8,
  12, 15, 16, 21 and 22 (behind the scenes, never on a screen); item 9 (the events' words on Feed and notices); items
  11, 19's leak marking and 20 (the steps after a possible key leak, not reached); items 13 and 14 and the rest of 5
  (Cancel and the rarely needed slot tools); item 17 (the "Not set up" case). Item 10 is replaced by D873; item 18 was
  answered by D869.
- Amended by D879 (2026-11-19): staff read the feature as **Gas sponsorship**, not "Free network fees": the tile
  "Gas sponsorship (Base Sepolia)", its page, now at `/gas-sponsorship/<chainId>` (no redirect: the old path was never
  deployed), the steps, confirmations and answers, the security events' titles, the playbooks and the audit labels.
  The words for users are unchanged.


Superseded by: `apps/admin/src/evm-relay.ts`, `status.ts`, `public/app.js`, `packages/console-core/src/audit-words.ts`, `packages/playbooks/src/incidents.ts`: Staff read **Gas sponsorship** (the page at `/gas-sponsorship/<chainId>`, no redirect; audit labels "Gas sponsorship tool used/result"), "gas" allowed on staff pages where clearer; users keep "free network fees" (D879) (was: D843: the staff admin portal names EVM gas sponsorship "Free network fees" (tile, page `/free-network-fees/<chainId>`, events, playbooks, audit labels "Network fee relayer tool used/result"); D853's "no gas above the fold" read as covering the staff pages too)
