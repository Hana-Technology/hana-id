### D1009. Quiet sign-in: in a normal sign-in Journear shows nothing after the sign-in window closes; the card appears only when there is something to say; a four-piece build order
- Date 2026-12-10 · Status: **decided by the Tech Lead, 2026-12-10**: the direction, the build order, the wording
  and all eight of the design's questions as recommended; designed in `docs/quiet-signin-spec.md` (branch
  `feat/quiet-signin-design`, docs only); **nothing built** · Relates to D990 (the card, which this hides), D992 (the
  browser's saved copy, which loses its only use), D997 (copy before the key, which goes away), D982 (an opted-in
  page's `unconfirmedAddresses`, untouched), D995 (untouched), the 2026-11-17 direction for non-Web3 users.
- **Why.** The card at the bottom right ("Loading your wallet…", shortened addresses with chain names, "Still
  loading", "Copy", "Your wallet is ready") is intimidating to people who are not Web3 users.
- **Decided.** In a normal sign-in Journear shows **nothing** after the sign-in window closes; the wallet loads
  silently while the person uses the app. The card appears only when:
  (a) the person clicks Sign in / Connect again while it loads: "Almost ready…", and the **same** sign-in carries on;
  (b) the person tries to swap or sign early: the approval window opens in that click with "Almost ready…", then
  shows the request;
  (c) it is still loading after about 12 s (to be set from measured times): "Taking a bit longer…";
  (d) it fails: "Sign-in didn’t finish." with "Try again";
  (e) a safety stop: "Sign-in stopped." with "Sign in again".
  No addresses, chain names or "Still loading" lines in the card, and no "Ready" flash. Apps on an older SDK, which
  still restart the sign-in on a second click, keep a one-line "Loading your wallet…" card with no addresses until
  they update. The wording was approved by the Tech Lead on 2026-12-10 (the spec's table in 5.1, which also lists
  the alternatives not chosen).
- **Build order, agreed:** 1. a repeat `login()` / `eth_requestAccounts` / `getAddress()` during a loading sign-in
  joins the running one instead of replacing it (`cancelLogin()` still cancels; a different method still replaces);
  2. signing calls and `prepareApproval()` during the load wait for the wallet instead of failing with 4100 (the
  approval window opens inside the person's click; nothing signs before the key exists and the person approves);
  3. the quiet card in the vault, switched by SDK version so older SDKs keep the one-line card; 4. a `walletLoading`
  flag (web SDK and React), a `walletReady()` promise, and a screen-reader status in the partner's page.
- **What goes away when piece 3 is built:** the card's address lines (D990 step 1b), D997's copy control with its
  warnings and stored entries, and `mainnet-readiness.md` row 7.19. D990 and D997 are amended then, not now: until
  piece 3 merges the code and the reference docs describe the card as it is.
- **The eight decisions (the Tech Lead, 2026-12-10, each as the design recommended):**
  1. The wording: "Almost ready…"; "Taking a bit longer…"; "Sign-in didn’t finish." with "Try again"; "Sign-in
     stopped." with "Sign in again"; older SDKs "Loading your wallet…"; spoken "Signing in…" then "Signed in.".
  2. A sign-in that fails while an approval window waits: the window closes and the card says it.
  3. The browser's saved copy (D992) is removed with piece 3, its stored entries deleted.
  4. Copy warnings already owed (D997, at most 24 h old) are still shown for one release, then the reader goes.
  5. The SDK adds a spoken status to the partner's page, on by default, `announce: false` to turn it off.
  6. The slow notice is 12 s from the window closing; after the next sandbox-dev deploy, 20 or more measured
     sign-ins set it to the 95th percentile, between 8 and 20 s.
  7. One SDK release, 0.7.0, with pieces 1, 2 and 4, and the quiet card switched on that version; the version
     changes in the release commit only, so the card never goes quiet early.
  8. A repeat click while the sign-in window is still open joins the sign-in and brings the window to the front.
- **After the independent review of PR 308, 2026-12-10** (in the spec, marked "review"): a waiting signing call and
  its window are bound to the sign-in attempt they began under (a replace rejects 4100 and closes the window; an
  address that is not the finished wallet's is refused as today); a closed waiting window is "rejected by the user"
  only after the vault has told the SDK that a window accepted the wait, else the call keeps waiting and falls back
  to the card; "loading" is sticky (`chain` seen once: the vault can send `chain`, `key_pending`, `chain`), and
  before replacing on a closed window the SDK asks the vault whether its sign-in is past the window; after piece 3
  only a page that was sent addresses is stopped on a mismatch, the withdraw report still fires on every mismatch,
  and `shownInWindow` means the window only.
- Rejected: hiding the card first (a second click would then silently restart the sign-in, and an early swap would
  fail with "You may need to sign in again").
- 2026-12-10, **piece 1 built** on branch `feat/quiet-signin-join` (not merged, not deployed; no SDK version bump):
  a repeat `login()`, `eth_requestAccounts` or `getAddress()` joins the running sign-in by the spec's five rules; the
  new port method `hana_signinNudge`, answered `{ loading }`; "Almost ready…" on the loading card; the demo's two
  sign-in buttons stay enabled during a sign-in. **Decided while building** (the spec's "Piece 1 as built" has each):
  rule 2 ("waiting on a blocked window") holds only until a window connects, so a blocked sign-in whose window the
  person then opened from the card, and that is loading, is joined, not replaced; `chain` counts for an attempt only
  after its own `popup_connected`, so a replaced sign-in's late `chain` never marks the new one as loading; the nudge
  is sent on every joining call while loading (the card changes once); "Almost ready…" replaces "Loading your
  wallet…" and "Creating your wallet…" on today's card and leaves any address lines under it until piece 3 removes
  them; the vault answers `loading: true` from the moment it let the window go, before the window says it left;
  two repeat calls that are both told "not past the window" make one replacement, and the second joins it.
  **After PR 313's review (ready; two Low), 2026-12-10:** in an env with no email issuer the vault never writes
  `leave` and the window closes itself after the token, so the nudge now also answers `loading: true` once the
  token is read and the window said it closes itself (before, a repeat click in that gap replaced a good sign-in);
  a loading sign-in whose window is still open has that window focused as well as being joined and nudged; each
  joined call gets its own copy of the addresses object (before, joiners shared one object with the first call);
  an end-to-end spec in a real browser (`apps/e2e/tests/quiet-signin-join.spec.ts`, never retried). Open,
  for the Tech Lead: `integration.md` calls SDK 0.6.0 a draft that is not yet published, so this change is in that
  draft; decision 7 names 0.7.0 as the release that switches the card. Address impact: none.
- 2026-12-10, **piece 2 built** on branch `feat/quiet-signin-wait` (not merged, not deployed; no SDK version bump):
  a signing call or `prepareApproval()` made while the wallet loads waits for the wallet in the SDK; its approval
  window opens in the click and says "Almost ready…" (then "Taking a bit longer…"); new window messages
  `hana:approve-wait` and `hana:approve-waiting`, new port event `approvalWaiting`. With the review's two fixes:
  each waiting call and its window are bound to their sign-in attempt, and a close is 4001 only after the vault's
  acknowledgement. **Decided while building** (the spec's "Piece 2 as built" has each): the rejection's `data` is
  `{ reason: 'signin_ended', signin: <the sign-in's code> }` (`hana.evm.sendSponsored` passes the reason only, its
  errors carry fixed fields); the vault's "loading" for the window is "the pending sign-in's `chain` step began",
  the same event the SDK counts, not the card's state; the vault closes a waiting window at the abort itself
  (cancel, replace, sign-out), not when the aborted sign-in's last request returns; a waiting window holds its
  self-close for 5 min 30 s at most; an EVM transaction made during the wait is refused if the page switched chains
  meanwhile (it is for the chain current at the call); several waiting calls each hold the window, so one call that
  is refused does not close it for the others; a close of the waiting window by the user rejects every call that
  shared it; `approvalWaiting` goes to SDK 0.6.0 or later, the same unpublished draft as piece 1. Address impact:
  none. What is signed for a request is unchanged: the request sent after the wait is the one a signed-in page sends.
  **After PR 317's security review (ready, no blockers), 2026-12-10:** a waited request that fails lets go of the
  window in every entry point; a window never waits while a session is live (a sign-in started over a live session
  by a page speaking the port itself leaves approval windows as before: drawn for the live session's own account);
  a test for a request covered by auto-approval after a wait; the release steps check `APPROVAL_WAIT_SDK_MIN`;
  no deploy order is needed (the tool deploys the vault, then the pages; that mix falls back to the card's button).
- 2026-12-10, **piece 3 built** on branch `feat/quiet-signin-card` (stacked on piece 1; not merged, not deployed; no
  SDK version bump, so no released SDK is quiet yet): the card after the window closed is a heading and at most one
  button. SDK 0.7.0 or later (`QUIET_SIGNIN_SDK_MIN`): nothing in a normal sign-in. Older, a pre-release or no
  version: the one line "Loading your wallet…". For both: "Almost ready…" on a nudge, "Taking a bit longer…" 12 s
  after the window left (`CARD_SLOW_MS`), "Sign-in didn’t finish." with "Try again", "Sign-in stopped." with "Sign
  in again"; no address, chain name, copy or "ready" words. Removed: the card's lines (D990 step 1b), the saved copy
  (D992), the copy before the key (D997; an owed warning still shown for one release) and D996's vault side. Only a
  page that was sent an address is stopped on a mismatch; the withdraw report fires on every mismatch;
  `shownInWindow` is the sign-in window's alone. The SDK version has one reader, the card. Measurement: the marks
  `hana-early:window-left` and `hana-early:wallet-ready`, and `lastLogin.timings.loading` for test apps.
  **Found while building, each inside the approved design or listed as open** (the spec's "Piece 3 as built" has
  each): (1) the saved copy's lines also went to the sign-in window while it stayed, not only to the card, so the
  window now shows only the on-chain check's lines; (2) D996's "ask again" entry and its signed question existed
  only to forget saved copies, so they are removed with the copy and `ask|…` entries are deleted too; the API's
  record of revoked shares is untouched and now has no reader in a current vault; (3) "Creating your wallet…" is
  gone from the card with the other removed states (the old-SDK card is the one line for a first sign-in too); (4)
  the port's timings record was already full (48 names), so `loading` is added only while the record has room,
  which keeps every released SDK reading it; (5) a nudge before the window has left is still not remembered
  (piece 1's behaviour). **After PR 318's security review (ready; removing D996's vault side judged sound),
  2026-12-10:** the API side of D996 (`revoked_shares`: per signed-out device a masked session public key, kept 91
  days, personal data) now has no reader, so it **is to be retired in a follow-up change** (a migration that drops
  the table, its trigger and the two `vault_shares` columns, the cron's prune, the `410 share_revoked` answer for a
  pruned share, `mainnet-readiness.md` 7.18 closed), **pending the Tech Lead's answer**; until then it is written
  and pruned as before. **Answered 2026-12-10: retired (D1014; the two `vault_shares` columns stay, D1014 says why).** The e2e wrong-record spec no longer fixes `shownInWindow` (the window's leaving is not
  ordered against its notice in a browser) and names the unit tests that pin both values. **Open, for the Tech
  Lead:** confirm retiring the API's `revoked_shares` record (D996's last line; confirmed 2026-12-10, D1014); nothing else. **Owed in the release after this one:** remove the copy warning's
  reader and delete any `copy|…` entry left. Address impact: none.
- 2026-12-10, **piece 4 built** on branch `feat/quiet-signin-flag` (not merged, not deployed; no SDK version bump;
  on top of piece 2). `hana.walletLoading`, the `walletLoadingChanged` event, `hana.walletReady()`, and the
  screen-reader status in the partner's page with exactly the two approved strings ("Signing in…", "Signed in."),
  on by default, `createHana({ announce: false })` to turn it off (decision 5). React: `useHana().walletLoading`
  and `walletReady`. The demo's sign-in buttons show a loading mark from the flag, with no new words. Decided while
  building: the flag follows the page's own `login()` (a sign-in the page did not start has no flag);
  `walletReady()` before `ready` waits for it; the status says nothing whenever Journear's card or button is on
  show, whatever it shows. With an older SDK's one-line card, the card comes up just after "Signing in…" and is
  still up at the end, so "Signed in." is heard only with the quiet card (SDK 0.7.0 or later, piece 3; merged
  with it on 2026-12-10, and the end-to-end test requires both strings there).
  `docs/quiet-signin-spec.md` "Piece 4 as built" lists every difference from the design.
  **After PR 319's review (ready; two low accessibility fixes), 2026-12-10:** "Signed in." is emptied 5 seconds
  after it is said and at once when the status leaves `logged_in`; a loading sign-in that fails with no card on
  show says the card's own approved words, "Sign-in didn’t finish.", emptied the same way, never while the card
  shows and never for the page's own cancel, sign-out or other method.
  **After the security review of the merged pieces, 2026-12-10:** where there is no follow-up channel (no email
  issuer) the sign-in window closes itself with no `leave`, and the card stayed waiting; now a nudge or a waiting
  approval window tells the card its window left, so "Almost ready…", the slow words and a failure's card work
  there too (`Vault.cardWindowGone`). With neither, nothing is drawn, as before.
- Address impact: **none.** Nothing changes a key, a path, the derivation or a contract's code. No migration.

