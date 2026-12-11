### D1029. Demo: Sign out stays clickable while an approval window is open
- Date 2026-12-11 · Status: **decided by the Tech Lead 2026-12-11; in force (not merged, not deployed)** · Branch: `feat/demo-signout-window-open`
- **Decision.** In the demo app (`apps/demo`), *Sign out* is also clickable while a request's Journear window asks
  the person: a Sign button's approval, the NEAR card's three actions, the gas-free check-in, the export window and the
  email sheet (D1025 had it disabled once the wallet had arrived and the window showed the request). The other actions
  still wait their turn (one request at a time); *Sign out other devices* and *Identity token* open no window and keep
  *Sign out* disabled while they run. Pressing it calls only `hana.logout()`. SDK 0.7.0 needs no change: the vault ends
  the session, which closes the open approval window (`approvals.cancelAll`, which tells the window to close and closes
  it), cancels an export and the email sheet, and refuses the request on show with 4900 (`disconnected`; nothing is
  signed or sent after that). The page shows the signed-out look and the usual "Signed out" toast with no words for the
  ended request, and nothing of it lands afterwards: a signature (or an export or sheet answer) that comes back after
  the click is dropped (`answered()` throws), with no "signed" or "not signed" entry, and a NEAR transaction or
  delegate action signed then is never sent or relayed; D1025's guards stay (the sign-out counter, the sign-in buttons
  disabled during the sign-out, focus to *Sign in* after). **What the window already approved and sends** (handling chosen on this branch, for review): a NEAR
  send (the guestbook write's relay, a transaction's send) starts only once the signature is back, so *Sign out* is
  disabled from then until the send ends (seconds; the window has answered), and clickable again for a second
  approval. The gas-free check-in approves and sends in one call, so the page can't tell; pressed after the Approve,
  the check-in can still complete on chain (the vault's send to the API isn't stopped by the sign-out). Then the page
  says so after "Signed out": a check-in that went through gets the card's own "Done. You checked in. Journear paid
  the network fee, so it cost you nothing." as a toast, and one Journear may have sent (`data.transactionHash` or
  `unknown_outcome`) gets the SDK's own sentence in the page's error box. No new words.
- **Why.** A user must always be able to sign out (D1025), also while an approval waits for them; and signing out
  must never hide that an approved action may have gone through.
- **Rejected.** Keeping *Sign out* disabled while the window asks (D1025's rule): the person must answer or close the
  window first. On this branch, for review: enabling it during every request, *Identity token* and *Sign out other devices* included: no window
  asks there, and they take about a second. Dropping a gas-free check-in's late outcome after the sign-out: it may
  have gone through on chain.
- Address impact: **none**.

Amends: D1025
