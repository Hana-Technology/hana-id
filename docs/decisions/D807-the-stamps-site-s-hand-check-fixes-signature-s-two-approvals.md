### D807. The stamps site's hand-check fixes: Signature's two approvals in one window with a Continue fallback; Own fare's faucet in the slot, one that takes implicit accounts
- Date 2026-11-13 · Status: found by the user's hand check 2026-11-13 (three findings: the Signature stamp's second
  approval needed the SDK's launcher; the faucet link was nowhere to be seen; the faucet refused the account), details
  decided while building, to confirm · Built: `apps/stamps/src/{collector,app,view,config}.ts`, `src/ui/`, `src/ui.css`,
  `apps/e2e/tests/stamps.spec.ts`.
- Confirmed by the user 2026-11-13.
- Cause (Signature): the second request (`signDelegateAction` with the proof) is made after awaits (the vault signs the
  NEP-413 message; the page then read NEAR when its read was older than 60 s; the vault checks the delegate's key on
  both RPC providers before it queues it, about 3.3 s on `rpc.testnet.near.org` today). It can only land in the window
  still open from the first approval (the window waits 15 s for a follow-up after an answer and says "You can go back
  to Stamp Trail", with Close now). Once that window is gone (closed by the user, timed out), the page has no user
  activation left (`packages/web/src/client/approval-window.ts` `prepare()`: no activation, no window) and the vault
  shows its "Review in Journear Passport" launcher (`packages/web/src/vault/approvals.ts` `pump()`/`syncLauncher()`).
- Decision: (1) The page awaits nothing between the two: the read the second request needs starts in the click (not
  awaited, so the first signing call is still made in it) and runs while the user approves the first; the second is
  sent the moment the first resolves. (2) The signed proof is kept in memory for the page session (cleared on success,
  a contract refusal, a relay that sent it, sign-out): a later click sends only the second request. (3) The slot shows
  a new UI state, `continue` (`{ stage, action }`): "Step 2 of 2: send your signed message to the contract." with
  **Continue** when the second approval waits on the launcher (its click calls `hana.prepareApproval()`, which opens
  the window the vault adopts for the waiting request) or was declined or closed (its click sends the second request
  from the click). Any other stamp whose approval waits on the launcher shows the same button ("Your approval is
  ready. Continue opens it in the Journear Passport window."). (4) Copy: the blurb "Two approvals: sign a message, then
  send it. The contract checks it on chain."; stages "Approval 1 of 2: sign the message…", "Approval 2 of 2: send it to
  the contract…".
- Decision (Own fare): the locked slot carries its own help (`detail`, `href`/`hrefLabel`, `copyAccount` on the UI's
  locked state): "The one stamp that needs your own testnet NEAR", "Copy your account id, paste it into NEAR’s faucet
  (free, no sign-up), then come back: this unlocks when the NEAR arrives.", **Get testnet NEAR ↗**, **Copy account id**
  (the full 64-hex id); "Get testnet NEAR ↗" also beside the balance. The faucet is NEAR's docs faucet
  (`https://docs.near.org/getting-started/faucet`): its page accepts `^[a-z0-9]+(?:[._-][a-z0-9]+)*$`, 2 to 64
  characters, creates a throwaway `docs-<hex>.testnet` account through `helper.testnet.near.org`, sends 5 NEAR to the id
  given and deletes the throwaway (checked on chain 2026-11-13: a 5 NEAR transfer to a 64-hex account). near-faucet.io,
  linked before, accepts only `*.testnet` names and `0x` addresses in its page, so every Journear Passport account was
  refused. While Own fare is locked for want of NEAR, the balance is read every 5 s while the tab is visible and at once
  when the window regains focus.
- Not changed: the SDK and the vault (no auto-approval, no skipped confirmation, nothing a ticket allows widened).
- Rejected: a Journear "starter NEAR" drip, for now (the relay's `activationYocto` can send up to 0.01 NEAR to new
  accounts by manifest, but it shares the sponsored-relay budget and reaches no existing account; a once-per-user drip
  is a new API route, about a day's work): the Tech Lead's call after the deadline.
- Possible later (SDK/vault): the approval window could say "One more approval is coming…" (and hold its idle close)
  while the vault prepares a follow-up from the same page, instead of "You can go back to Stamp Trail"; or a request
  flag letting the page say the next request is a follow-up.
- Address impact: none.

