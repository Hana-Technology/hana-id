# Quiet sign-in spec (design of 2026-12-10; decided by the Tech Lead the same day, D1009; all four pieces built, live on sandbox-dev since 2026-12-10)

Last verified: one note per branch in `docs/verified/`; `pnpm docs:verified <file>` prints the newest.

Status: a spec. Sections 1 and 2 are a snapshot of `next` @ `80081048` (2026-12-10), read from the code. Section 3 on
is the design: the Tech Lead decided the direction and the build order, and on the same day the wording and all
eight questions of section 12 as recommended (D1009). Nothing is left open. All four pieces are merged (PRs 313, 317,
318 and 319, the last three through PR 321) and live on sandbox-dev since the second deploy of 2026-12-10 (`develop` @ `dc30cb6a32b9`, tag
`sandbox-dev-2026-12-10b`); the hosted demo is on SDK 0.6.0, so it shows the one-line card, and the fully quiet
sign-in comes with SDK 0.7.0, prepared on `release/sdk-0.7.0` (D1018; not merged, not deployed). Where a reference doc
(`architecture.md`, `security.md`, `integration.md`) and
this file disagree, the reference doc and the code win. Each piece records what it built in its own section at the
end, as `simpler-approvals-spec.md` does.

Changed since (D1245, 2026-12-23; built, switched off in every env): this spec's waiting window shows fixed words and no
button. With `approvalWindow.earlyLayout` on it shows the window's normal layout instead (who is asking, grey bars,
Cancel, a picture of Approve), and a request that follows a Cancel by itself is refused once. With an SDK version after
0.10.2 a message's text is in it too, before the wallet is there; of any other request, still nothing. See `architecture.md` "The window's layout while the wallet loads".

Paths are relative to the repo root. The files that carry almost everything:

- `packages/web/src/client/client.ts`, `client/login.ts`, `client/ethereum.ts`, `client/approval-window.ts`: the SDK
  in the partner's page (short: "the SDK").
- `packages/web/src/vault/vault.ts`, `vault/signin-card.ts`, `vault/launcher.ts`, `vault/approvals.ts`: Journear's
  hidden frame in the partner's page (short: "the vault") and its 320 × 72 px card.
- `packages/web/src/auth/approve-page.ts`: the approval window.

Words used here: **the card** is the dark box Journear's frame shows at the bottom right of the partner's page.
**Loading** is the part of a sign-in after it reaches its last step on NEAR (`loginProgress: chain`), when the
sign-in window normally closes itself (D990) and the wallet's key is still on its way: 5 to 7 seconds on a usual
day. **Old SDK** is any released SDK up to 0.6.0; **new SDK** is the first release with pieces 1 and 2 (decided:
0.7.0).

## 0. The short version

1. **Today the card shows during every sign-in**: "Loading your wallet…", then often three shortened addresses with
   chain names and "Still loading" or "Copy", then "Your wallet is ready". To a non-Web3 person that is noise at best
   and alarming at worst (the Tech Lead, 2026-12-10).
2. **Decided: a normal sign-in shows nothing** once the sign-in window has closed. The wallet loads while the person
   uses the app. The card comes back only when there is something to say: the person clicked Sign in again, tried to
   sign early with no window, the load is slow, it failed, or it was stopped for safety.
3. **Two things must be true first, or hiding the card hurts.** Today a second click on Sign in throws the running
   sign-in away and starts a new one, and a swap pressed during the load fails with "You may need to sign in again".
   With a card on screen people wait; with nothing on screen they will click. So the SDK first learns to **join** a
   running sign-in (piece 1) and to **wait** for the wallet when asked to sign (piece 2). Only then is the card
   hidden (piece 3), and only for pages whose SDK does both.
4. **Old SDKs keep a card**, cut down to one line: "Loading your wallet…". No addresses, no chain names.
5. **"Copy before the key" (D997) goes away**, with its three warnings, its stored entries and mainnet-readiness
   row 7.19. With no address in any card there is nothing to copy. The browser's saved copy (D992) loses its only
   use and is removed too (decision 3).
6. **Nothing here changes a key, a path or an address.** No contract change, no migration, no new secret, no API
   endpoint. One new SDK release.

## 1. What exists today (verified in the code)

### 1.1 A second click replaces the sign-in

- `client.ts` `login()` (about lines 540 to 593): "A second call while one is pending supersedes it". Every call that is
  not already signed in opens a new sign-in window (`openLoginPopup`), calls `this.#attempt?.supersede()` (the first
  promise rejects with `login_cancelled`, "A newer sign-in replaced this one") and sends a new `hana_login`.
- `vault.ts` `newPending()` (line 2338) does the same on its side: it aborts the pending sign-in, disposes of its
  card and starts over. `hana_login` always reaches `newPending` (line 2281, then `login()` at 2652).
- `client/ethereum.ts` `#requestAccounts()` (line 329) and `client/stellar.ts` `getAddress()` (line 62) call the
  same `login()` whenever they have no address, so a wallet kit's second "Connect" restarts the sign-in too.
- `cancelLogin()` (`client.ts` 607) ends the pending sign-in and tells the vault (`hana_cancelLogin`).

### 1.2 Signing during the load fails

- `client.ts` `prepareApproval()` (line 601) opens nothing unless `status === 'logged_in'`.
- `client/ethereum.ts` `#own()` (489) and `#txCall()` (499) throw 4100 "Not logged in to Journear Passport" while the
  page has no EVM address; `client/near.ts` (211, 265) does the same. A request that reaches the vault without a
  session gets `notLoggedIn()` (`vault/errors.ts` 42; `vault.ts` `sign()` 4519).
- What the person reads for 4100 is `client/user-messages.ts` line 24: "Journear Passport didn’t allow this. You may
  need to sign in again."
- The page does not know its addresses before `login()` resolves (an app that opted in gets them marked "not yet
  confirmed", D982, for reading only).

### 1.3 The approval window and the click

- The SDK opens the approval window inside the person's click (`client/approval-window.ts` `prepare()`), and only
  with the browser's user activation. A signing request sent within 8 s claims it (`CLAIM_MS`).
- The window says hello to the vault and closes itself if no request arrives in 8 s
  (`auth/approve-page.ts` `ADOPT_TIMEOUT_MS`, line 106; `idleClose` at 1048). Until a request arrives it is blank,
  then "Review request" / "Loading the request…" after 0.6 s (`LOADING_DELAY_MS`, `loadingView` at 950).
- Without a window (a blocker, no activation, an `await` before the call in Safari) the request goes to the card's
  button "Review in Journear Passport" (`vault/approvals.ts`).

### 1.4 The card: every state today

The SDK shows the frame as a fixed 320 × 72 px box, 16 px from the bottom right (`client/vault-connection.ts`
`#show`, line 384; the size is the SDK's, the vault cannot change it). What is drawn: `vault/signin-card.ts`
(`CARD_TEXT`, line 65) through `vault/launcher.ts`. The page is told only a fixed label (`ui` event).

| # | State today | Words today | Fate with a new SDK | Fate with an old SDK |
|---|---|---|---|---|
| 1 | Window left, wallet loading | "Loading your wallet…" | **hidden** | kept, one line |
| 2 | The same, first sign-in | "Creating your wallet…" | **hidden** | "Loading your wallet…" |
| 3 | Address lines (D990 1b, D992) | chain name, shortened address, "Still loading" | **removed** | **removed** |
| 4 | Copy control on a line (D997) | "Copy", "Copied" | **removed** | **removed** |
| 5 | Slow, after 20 s | "Still loading your wallet. This is taking longer than usual." | "Taking a bit longer…" after about 12 s | the same new words |
| 6 | Success | "Your wallet is ready" for 3 s | **removed** (the card just hides) | **removed** |
| 7 | Failure after the window left | "Sign-in didn’t finish. Tap to try again." | "Sign-in didn’t finish." + button "Try again" | the same |
| 8 | Safety stop (`wallet_check_failed`) | "Sign-in stopped" + "Sign in again" | "Sign-in stopped." + "Sign in again" | the same |
| 9 | Failure or stop after a copy was offered (D997) | "… Don’t use an address you copied just now." | **removed** | **removed** |
| 10 | Notice after a copy was offered (D997) | "If you copied an address just now, don’t use it." | **removed**; owed ones still shown for one release (section 7) | the same |
| 11 | Sign-in window was blocked | "Sign in with Journear Passport" | unchanged | unchanged |
| 12 | A used sign-in link (`session_consumed`) | "Continue signing in" | unchanged | unchanged |
| 13 | Approval waiting with no window | "Review in Journear Passport" | unchanged | unchanged |
| 14 | Auto-approved notice | "Signed by Journear Passport under {label}" | unchanged | unchanged |
| new | The person asked again while loading | | "Almost ready…" | not reachable (an old SDK restarts) |

Rows 11 to 14 are not part of the load and are not touched. Timings kept: the failure card (row 7) stays 30 s of
on-screen time or until a sign-out or a new session; the stop card (row 8) the same.

## 2. Why the order matters

Hide the card first and three things go wrong, each silently:

- A person who sees nothing after the window closes clicks Sign in again. Today that cancels the sign-in that was two
  seconds from done and opens Google again.
- A person who sees the app looking signed in presses Swap. Today that is an error that tells them to sign in again.
- A blind person hears nothing at all: the card's spoken status lives in the frame, and a hidden frame is silent.

So: join (1), wait (2), then hide (3), then give the page a flag and a spoken status (4).

## 3. Piece 1: a repeat sign-in call joins the running one

**What changes (SDK only, plus one small message).** `login()`, and through it `eth_requestAccounts` and
`getAddress()`, called while a sign-in is already running, returns the running sign-in's result and opens no window.

The rule, in order, for a call that arrives while an attempt is pending:

1. The call asks for a **different method** than the running one (`method` or `emailHint` given and not equal):
   **replace**, as today.
2. The running attempt is **waiting on a blocked window** ("Sign in with Journear Passport" in the card): **replace**,
   as today. The new call has a click, so it can open the window the first could not.
3. The running attempt is **loading**: the page has seen `loginProgress: chain` **at least once** for this attempt.
   **Join.** The call gets the same outcome as the first (same addresses or same error). The SDK sends the vault one
   message, `hana_signinNudge`, so the card can say "Almost ready…" (the card's side is piece 3; before it, the
   vault answers and draws nothing). *Review:* loading is sticky. The vault can send `chain`, `key_pending`, `chain`
   (`vault/login.ts` `keyPending()`, near line 3832, while Google's new key settles), so "the last step seen is
   `chain`" would be wrong; once `chain` has been seen the attempt stays loading until it ends.
4. Otherwise the sign-in window is still in use. If the SDK's own handle says it is **open**: **join and focus it**
   (decision 8).
5. The handle says it is **closed** and no `chain` was seen. Either the person closed it (the vault's cancel is a
   moment behind) or the window closed itself and the `chain` step has not reached the page yet. *Review:* the SDK
   does not guess. It sends `hana_signinNudge` and waits for the answer, `{ loading }`: whether the vault's sign-in
   is past the window (it released the window, or the window has left). `loading: true`: **join**. `loading: false`,
   an error, or the running attempt ending first: **replace**, as today. The cost: the replacing window opens after
   one port round trip (milliseconds). Where the browser no longer counts that as the click (Safari), the window is
   blocked and the card's "Sign in with Journear Passport" is the fallback, as for any blocked window.

`cancelLogin()` still cancels: every joined call rejects with `login_cancelled`. A sign-out still ends the sign-in.

State machine (the SDK's view of one attempt):

```
            login()                 popup_connected            chain                    key arrives
  idle ─────────────▶ opening ───────────────────▶ in window ─────────▶ loading ───────────────────▶ signed in
                         │ blocked                     │                    │
                         ▼                             │ window closed      │ failure / stop / cancelLogin / sign-out
                   waiting on card                     ▼ by the person      ▼
                                                    cancelled             failed (every joined call rejects)

  repeat call:  opening, in window (handle open) → join + focus     loading (chain seen once) → join + nudge
                handle closed, no chain → ask the vault: past the window → join; else → replace
                waiting on card, other method → replace (today's behaviour)
```

- **Popup blockers.** A joined call opens no window, so there is nothing to block. A replaced call opens one in its
  own click, as today.
- **Two tabs.** A sign-in belongs to one tab's vault. A second tab does not know the first is loading: its
  `login()` starts its own sign-in, as today. Unchanged; a test pins it.
- **Leaving the page** during the load loses the sign-in, as today (D990's residual risk). Joining changes nothing.

**Tests.** Unit (`client.test.ts`, `login.test.ts`): each row of the rule; the joined promise's value and error are
the first's; exactly one `hana_login` and one `window.open`; `cancelLogin()` rejects all; `eth_requestAccounts` and
Stellar `getAddress()` join; a different method replaces; a blocked attempt is replaced; `chain`, `key_pending`,
`chain` stays loading; a closed handle before `chain` asks the vault and joins or replaces on its answer, and
replaces when the attempt ends first. Vault: `hana_signinNudge` with and without a loading sign-in, and from an old SDK (never sent).
End to end: click Sign in twice during the load, one Google round, one session.

**Partners:** nothing. **Size:** small (2 to 3 days with tests).

## 4. Piece 2: signing during the load waits for the wallet

**What changes.** A signing call (`personal_sign`, `eth_sendTransaction`, the Stellar and NEAR signers,
`requestAutoApprove()`) or `prepareApproval()` made while the sign-in is **loading** no longer fails with 4100. It
opens the approval window in the click, waits for the wallet, then carries on exactly as a call made after sign-in.

**Where the wait lives: in the SDK.** The request is sent to the vault only after the sign-in has finished. Reason:
an EVM transaction needs the address to be filled in (nonce, gas, `from`), and the page has no address yet. It also
keeps the vault's rule simple and unchanged: it never holds a signing request without a session.

Second by second, the usual case:

| When | The person sees | What happens |
|---|---|---|
| The click on Swap, wallet still loading | the approval window opens: "Almost ready…" | the SDK opens the window in the click (the only moment the browser allows it), then waits for the sign-in |
| The window says hello | the same | the vault sees a window with no request while its sign-in is loading and tells it to wait (`hana:approve-wait`): the 8 s self-close is held |
| About 12 s after the sign-in window closed, if still loading | "Taking a bit longer…" | the vault tells the window |
| The key arrives | the request, as today | `login()` resolves; the SDK checks the address, fills the transaction and sends the request; the window shows it; the Approve button starts its usual guard delay from the moment the request is drawn |
| Approve | the window closes | signed, as today |

Every other path:

- **No window could open** (a blocker; no activation because the app awaited first; Safari after an `await`). The
  call still waits. The SDK sends `hana_signinNudge`, so the card says "Almost ready…". When the wallet is ready the
  request goes to the card's "Review in Journear Passport", as today. Apps that await before signing should call
  `prepareApproval()` at the top of the click, as today; it now works during the load too.
- **How long a click stays usable.** A browser lets a page open a window only for a moment after a click (about 5 s
  in Chromium, and only before the first `await` in Safari), and one click opens one window. So the window is
  always opened at once, never "when the wallet is ready". The window then waits as long as the sign-in does.
- **The person closes the waiting window.** *Review:* a closed handle alone does not say who closed it: an older
  approval page (deployed before this piece) ignores the wait message and closes itself after 8 s. So the vault
  tells the SDK over the port when a window has **accepted** the wait (the window answers the wait message; the
  vault passes that on as the event `approvalWaiting`). A close **after** that acknowledgement is the person's:
  the call rejects 4001 (rejected by the user), and the sign-in carries on. A close **without** it is not: the call
  keeps waiting, the SDK sends `hana_signinNudge` so the card says "Almost ready…", and the request goes to the
  card's button when the wallet is ready.
- **Bound to its sign-in.** *Review:* each waiting call, and the window opened for it, belongs to the sign-in
  attempt it began under. If that attempt is replaced (another method, rule 1 of piece 1, or any other replace), the
  call rejects 4100 and its window closes: it never carries over to the newer sign-in, which may be another
  person's wallet. When the wallet arrives, a request that names an address is checked against the finished
  wallet's exactly as `#own()` and `#txCall()` do today: an address that is not the wallet's is refused 4100, and
  the window closes.
- **Cancel** (`cancelLogin()`, a sign-out). The sign-in ends; every waiting call rejects 4100; the SDK closes the
  window it opened.
- **The sign-in fails or is stopped while a window waits.** Every waiting call rejects 4100 with the sign-in's
  reason in `data`. The window closes and the card says "Sign-in didn’t finish." or "Sign-in stopped." (decision 2). Nothing was sent to the vault, so nothing can be signed.
- **Timeout.** The wait has no clock of its own: it ends when the sign-in ends, and the sign-in has its own limits
  (`TX_POLL_FOR_MS` 120 s on chain, `LOGIN_PENDING_MS` 5 min overall). After the wallet is ready the window's usual
  8 s rule applies again.
- **Several calls.** They wait in order and share the one window. At most 100 may wait (the vault's own limit,
  `MAX_PENDING_APPROVALS`); more reject 4100.
- **Before the load** (the person is still in the sign-in window): unchanged, 4100. Opening an approval window over
  the sign-in window would take the person away from signing in.
- **Two tabs.** Only the tab that is loading waits. Another tab is signed out until the session reaches it: 4100, as
  today.
- **A request the app's accepted automatic-approvals policy covers** signs without a window once the wallet is ready,
  as it does today right after sign-in; the waiting window is told to close.

State machine (one signing call made during the load):

```
  click ──▶ window opened? ──yes──▶ waiting, window says "Almost ready…" ──┐
                 │ no                                                     │
                 └──────────────▶ waiting, card says "Almost ready…" ─────┤
                                                                          │
     wallet ready ◀───────────────────────────────────────────────────────┤
        │  checks, fill, request sent ──▶ window (or card button) shows the request ──▶ Approve / Reject (today)
        │
     sign-in failed, stopped or cancelled ──▶ 4100, window closed
     waiting window closed by the person ───▶ 4001, sign-in carries on
```

**What is built.** SDK: one internal promise per attempt for "this sign-in's end"; the signing entry points and
`prepareApproval()` use it while loading; `ApprovalWindows` keeps a waiting window claimable until 8 s after the
wallet is ready; the close watch, which counts a close only after `approvalWaiting`. Vault: on a partner-opened
window's hello with nothing queued and a sign-in loading, send `hana:approve-wait`; when the window answers
(`hana:approve-waiting`), tell the SDK (`approvalWaiting`, new SDKs only); send the wait message again with `slow` at the slow threshold and with `done` when the
sign-in succeeds (the 8 s clock starts then); send the existing `hana:approve-close` when it fails. Approval window:
the wait view (fixed words, nothing to approve, no request data) and the held self-close. The auth pages deploy
before the vault, as for D990: an older approval page ignores the new message and closes itself after 8 s, and the
request then goes to the card's button.

**Tests.** Unit: every path above (SDK, vault, approval page); the wait view never arms a button; the guard delay
counts from the request being drawn, not from the window opening; a wait message from anything but the adopted
vault is ignored; a waiting call sends nothing to the port before the sign-in ends; a replace rejects every waiting
call with 4100 and closes the window; an address that is not the finished wallet's is refused; a window closed
before the acknowledgement keeps the call waiting (the older-page case), one closed after it is 4001. End to end, never retried:
click Swap during a slowed load (window, then request, then a real signature); the same with the window blocked;
a sign-in failure while waiting; the waiting window closed by hand; two calls in one load.

**Partners:** nothing required. Apps that drew their own "please wait" around early signing can drop it.
**Size:** medium (about a week with tests): three surfaces and a deploy order.

## 5. Piece 3: the quiet card (vault)

**What changes.** For a page on a new SDK, the card shows nothing during the load. For every SDK the card loses its
address lines, chain names, "Still loading", the copy control and "Your wallet is ready".

### 5.1 States and wording (approved by the Tech Lead, 2026-12-10)

The Tech Lead's rule: user-facing text as short and plain as possible. The "Approved" column is what is built; the
alternatives were offered and not chosen.

| When | Approved | Button | Alternatives not chosen | The label the page is told |
|---|---|---|---|---|
| (a) Sign in / Connect clicked again while loading; (b) a signing call waiting with no window | Almost ready… | none | "One moment…"; "Signing you in…" | the same words |
| (b) The approval window, waiting | Almost ready… | none | the same alternatives | (a window, no label) |
| (c) Still loading about 12 s after the window closed (card, and a waiting window) | Taking a bit longer… | none | "Still working…"; "Nearly there…" | the same words |
| (d) Failure | Sign-in didn’t finish. | Try again | "Couldn’t sign you in."; "Sign-in failed." | "Try signing in again" (unchanged) |
| (e) Safety stop | Sign-in stopped. | Sign in again | "Sign-in stopped for your safety." (too long for one line at 15 px) | "Sign-in stopped" (unchanged) |
| Old SDK, loading | Loading your wallet… | none | "Signing you in…" (no "wallet"); "Almost ready…" | "Loading your wallet…" (unchanged) |
| Screen reader, in the partner's page (piece 4) | Signing in… then Signed in. | | "Loading…" then "Ready." | (spoken only) |

Rules for all of them: no address, no chain name, no "Still loading" line, no "Ready" flash. When the wallet
arrives the card simply hides. "Almost ready…" stays until the sign-in ends or the slow words replace it (a card
that came and went would look like a failure). The stop's full sentence ("We stopped it to keep your wallet safe. No
money was moved.") stays in `login()`'s error, as today.

### 5.2 How the vault tells old from new

The SDK names its version in its first message (`hana:hello`, `sdk`), and the vault already switches six behaviours
on it (`sdkAtLeast`, `vault.ts` 1084 to 1089). One more constant in core, `QUIET_SIGNIN_SDK_MIN`
(`'0.7.0'`), set to the first release that has **both** piece 1 and piece 2. A pre-release (`0.7.0-rc.1`) and anything
that is not a version count as old: the safe answer is the one-line card.

*Review:* the packages' version moves to 0.7.0 **in the release commit only**. Pieces 1, 2 and 4 merge into `next`
with the version still 0.6.0, so a build of `next` with some of them never names 0.7.0 and the card never goes
quiet before the SDK both joins and waits. Piece 3's tests name the versions themselves.

A page can lie about its version. All it gains is a quiet card on its own site while its real SDK still restarts
sign-ins: its own users' worse experience and nothing else. No check, key or approval depends on the version.

### 5.3 The slow notice

Today: 20 s after the window left (`CARD_SLOW_MS`). Decided: **12 s, then set from measurements** (decision 6).
The clock starts when the sign-in window leaves, because that is when the person starts waiting with nothing in
front of them.

How to measure: two User Timing marks in the vault frame, at the window leaving and at the key arriving (beside the
existing `hana-early:*` marks, read by hand as `operations.md` already describes), and for test apps a `loading`
stage in `lastLogin.timings`. Take at least 20 real sign-ins on sandbox-dev after the next deploy: new and
returning, Google and email, Chrome and Safari on a Mac, an iPhone and an Android phone. Set the threshold to the
95th percentile rounded up to a whole second, never under 8 s or over 20 s. Known today (D980, five Chrome
sign-ins, 2026-12-08): 9.88 s median from Google's token to the addresses, of which about 5.6 s is the NEAR part
the load covers. 12 s is about twice that. It is a constant: changing it is a vault deploy.

### 5.4 What is removed

- From the card and launcher: address lines, `CARD_CHAIN_NAMES`, `stillLoading`, `creating`, `ready` and its 3 s
  timer, `slowWithLines`; every D997 part (`copy`, `copied`, the three warning sentences, the copy zone and hidden
  buttons, `copyText`, the two spoken labels, the marks `hana-early:card-lines` and `hana-early:card-copy`).
- From the early part: what the card reported back (`cardDrawn`, `cardCopyDrawn`, `tellAgreed`, the `copy_*` stop
  reasons and the stop on a moved path, which existed only for an offered copy). The early check itself, the sign-in
  window's own address lines and an opted-in page's `unconfirmedAddresses` (D982) are **not** touched.
- *Review:* what a mismatch does after piece 3 (`vault/early-signin.ts`, near line 932). Today the key disagreeing
  with an early address stops the sign-in if that chain's address was sent to the page **or** offered for copying.
  With no copy, **only a page that was sent addresses is stopped** (an opted-in app, D982): `refuse` is the
  `sentChains` test alone. The withdraw report to staff **still fires on every mismatch**, stopped or not, as today.
  And `shownInWindow` in that report then means the sign-in window only: the card no longer draws a line, so it
  never reports one as shown.
- D997's stored entries and D992's saved copy: section 7.
- The API keeps accepting `copy_` discard reports for now: a tab opened before the deploy still runs the old vault.
- An accepted disclosure goes away: the card's first show used to tell the page whether the window had stayed.

**Tests.** `signin-card.test.ts` rewritten around the table in 5.1, for a new and an old SDK; the label the page is
told for each state; nothing drawn during a normal load (new SDK); the nudge shows "Almost ready…" only while
loading; the slow words at the threshold; failure and stop fit 72 px unclipped; no address text can reach the frame
(a test that fails if a line type comes back). End to end against SDKs 0.0.0, 0.3.1, 0.5.3, 0.6.0 and the new one,
as D997's comparison did. Mutation checks listed in the pull request.

**Partners:** nothing required. **Size:** medium (about a week): mostly deletion, with the tests rewritten.

## 6. Piece 4: `walletLoading`, `walletReady()` and a spoken status

**SDK surface (web).**

- `hana.walletLoading: boolean`: true from `loginProgress: chain` until the sign-in ends. Event `walletLoadingChanged`.
  It is worked out from what the page is already told (its status and the `chain` step): nothing new leaves the vault.
- `hana.walletReady(): Promise<HanaAddresses>`: resolves at once when signed in; while a sign-in runs, with that
  sign-in's addresses (or rejects with its error); rejects 4100 when signed out with nothing running. Opens no
  window. Worth having: it is the promise piece 2 uses inside, and it lets an app write
  `await hana.walletReady()` before its own first read.
- `status` keeps its values (`logging_in` during the load): no app breaks.

**React.** `useHana()` gains `walletLoading`; `walletReady` is passed through. `useWallet()` is unchanged.

**Spoken status in the partner's page.** With the frame hidden, its live region says nothing. The SDK adds one
visually hidden element to the partner's page (`role="status"`, polite), beside the frame it already adds, and puts
fixed words in it: "Signing in…" when the load starts, "Signed in." when the wallet is ready. When the card is on
show (the five cases), the card's own live region speaks, as today, and the SDK's stays silent. Text goes in with
`textContent`, styles through the CSSOM (a strict CSP still allows it). On by default; an app that announces
sign-in itself turns it off: `createHana({ announce: false })` (decision 5).

**Accessibility, the whole picture.** Focus returns to the partner's page when the sign-in window closes (the
browser does this). A screen-reader user then hears "Signing in…" and, seconds later, "Signed in.". The card's
states are spoken by the frame (heading only, 200 ms after it shows, as today). The failure and stop cards are one
real button each. The approval window's wait view is a status too, and moves no focus when the request replaces it.

**Tests.** Unit: the flag's every edge (success, failure, cancel, sign-out, replace, destroy); `walletReady()` in
each state; the live element's words, that it is absent with `announce: false`, and that it is removed on
`destroy()`; React re-renders once per change. End to end: an accessibility-tree check of the two announcements.

**Partners:** optional: show their own "loading" from `walletLoading`. **Size:** small (2 to 3 days).

## 7. D997's code and stored state, and D992's saved copy

- **D997's code** is deleted in piece 3 (5.4). `EARLY_COPY_WHEN_AGREE` goes. D997 is marked superseded by D1009 when
  piece 3 merges, and `mainnet-readiness.md` row 7.19 is closed as "no longer applies": there is no copy before the
  key to decide about. `security.md` "The card's copy", `architecture.md` and `operations.md` "Instant sign-in
  step 3" and the first step of playbook `early-addresses-discarded` are removed or rewritten in the same branch.
- **D997's stored warning entries** (`copy|…` in the vault's record store: a time and nothing else, kept at most
  24 hours). D997 is in `develop`, so a deployed browser may hold one when piece 3 arrives. Decided (decision 4):
  the vault stops writing them, but for one release still shows an owed notice ("If you copied an address just now,
  don’t use it.", until tapped) and deletes it. The release after removes the reader and deletes any entry left. A
  warning that was promised is still given; it can only reach someone who used the copy in the day before the deploy.
- **D992's saved copy** (shortened addresses and salted hashes, sealed, up to 90 days, in the vault's store). Its
  only reader was the card. Decided (decision 3): stop writing it and delete the entries at the next vault start,
  in piece 3. Less kept in the browser, less code, and D992's "look at again before mainnet" item goes with it.

## 8. Security and trust notes

- **No key or path derivation changes. No address changes.** Nothing here touches the contract, the derivation, a
  path, a session or the API's checks. No migration and no new secret.
- **Nothing signs earlier.** The wait is in the SDK; the vault gets a signing request only after it has a session,
  and still signs only after the window's digest matches and the person presses a guarded Approve. The wait view has
  no button and shows no request data.
- **The primed click.** A person watching "Almost ready…" may click where Approve will appear. The existing guard
  (`approve-guard.ts`) must start its delay when the request is drawn. A test pins it.
- **The wait message** goes only from the vault to the approval window it adopted, and only while that vault's own
  sign-in is loading. The page cannot send it. The window accepts it only before any request is on show.
- **The page learns less than today.** No card during a normal sign-in means no label events and no "the window
  stayed" bit. `walletLoading` is built from what the page already has.
- **Removing the copy control removes a risk** (an unconfirmed address on the clipboard) and its whole warning
  system.
- **What a hidden card costs.** A failure or a stop still shows, so the trust message is not lost. A page can still
  cover the card (unchanged residual risk). Leaving the page during the load still loses the sign-in, and now nothing
  on screen hints at a load: `integration.md` keeps "don't load a new page until `login()` resolves" and adds
  `walletLoading` as the thing to check.
- **The SDK writes one hidden element into the partner's page**: fixed words, never an address or a name.

## 9. SDK surface and versioning, in one place

| Piece | Web SDK | React | Protocol | Vault | Auth pages | Release |
|---|---|---|---|---|---|---|
| 1 | `login()` joins; `eth_requestAccounts`, `getAddress()` through it | none | port method `hana_signinNudge`, answered `{ loading }` (new SDK only) | answers it | none | merged, held |
| 2 | signing calls and `prepareApproval()` wait while loading | none | window messages `hana:approve-wait` and its answer `hana:approve-waiting`; port event `approvalWaiting` | sends and relays them | wait view | merged, held |
| 3 | none | none | `QUIET_SIGNIN_SDK_MIN` | the quiet card | none | vault deploy |
| 4 | `walletLoading`, `walletLoadingChanged`, `walletReady()`, `announce` | `walletLoading` | none | none | none | **0.7.0** |

Decided (decision 7): one SDK release, 0.7.0, with pieces 1, 2 and 4; the version changes in the release commit
only (5.2). Deploy order: auth pages, then the vault
(pieces 2 and 3), then the SDK tarballs. Until a partner updates, their users see the one-line card. An old vault
never meets a new SDK in practice (the vault is hosted and deployed first); if it did, it answers 4200 to the nudge,
which the SDK ignores.

## 10. The demo app and the sample partner repo

- **`apps/demo`** (`src/page.ts`): today it disables both sign-in buttons while `logging_in` (line 303), which hides
  exactly what piece 1 fixes. Change: keep them enabled during the load, show `walletLoading`, and add one "Sign a
  message" button that is live during the load (piece 2). Its `launcher` log line already shows each label.
  `apps/demo/README.md` and the e2e specs that wait for "Your wallet is ready" or address lines are updated in
  piece 3.
- **`~/Documents/hana-id-sample-partner`** (read only for this design; at `2fe4aa8`, SDK 0.5.2 from vendored
  tarballs). Until its tarballs are updated it is an old SDK and shows the one-line card: a live check of the
  fallback. When 0.7.0 is vendored: `src/pages/ConnectPage.tsx` keeps its Cancel button and can drop to
  `walletLoading` for its badge (`src/App.tsx` "Signing in"); the note in `src/sodax/swap.ts` about the window
  opening outside the click stays true. `examples/sodax-wallet-kit/test/fake-hana.ts` stands in for the SDK and is
  compared with the real one (`fake-matches-sdk.test.ts`): it must learn the join, or that test fails on purpose.
  With Sodax's wallet kit the swap screen appears only after Connect resolves, so the early-swap case (b) is rare
  there; the repeat-Connect case (a) is the common one.

## 11. What partners must do, and rough size

Partners must do **nothing**. Old SDKs keep working with a simpler card. Updating to 0.7.0 gives their users the
quiet sign-in. Two things to tell them in `integration.md` when each piece ships (sections 4, 5 and 8, the release
notes, and the "Journear's card" paragraphs): a second `login()` no longer rejects the first with
`login_cancelled`; signing during the load waits instead of rejecting 4100.

Rough size, with tests and docs: piece 1 small, piece 2 medium, piece 3 medium, piece 4 small: about three working
weeks for one person, less in parallel (1 and 2 touch different parts of the SDK; 3 needs both merged).

Docs that change as pieces ship: `integration.md` (sections 4, 5, 8, 10, 13 and the release notes),
`architecture.md` "Instant sign-in step 1" to "step 3", `security.md` (the card, the card's copy, the saved copy),
`operations.md` (the card's words, the marks, the deploy order), `mainnet-readiness.md` 7.19, the package READMEs,
`apps/demo/README.md`.

## 12. The Tech Lead's decisions (2026-12-10, D1009)

All eight questions were decided as the design recommended, with the wording table, on 2026-12-10. Nothing is open.

1. **The wording** is the table in 5.1: "Almost ready…", "Taking a bit longer…", "Sign-in didn’t finish." + "Try
   again", "Sign-in stopped." + "Sign in again", old SDKs "Loading your wallet…", spoken "Signing in…" then "Signed
   in.".
2. **A sign-in fails while an approval window waits:** the window closes and the card says it. (Not chosen: the
   window says "Sign-in didn’t finish." with a Close button.)
3. **The browser's saved copy (D992) is removed** with piece 3, stored entries deleted. (Not chosen: keep storing
   it, unused.)
4. **Copy warnings already owed (D997, at most 24 h old) are still shown for one release**, then the reader is
   removed. (Not chosen: drop them silently on deploy.)
5. **A spoken status in the partner's page, on by default**, with `announce: false` to turn it off. (Not chosen: off
   by default.)
6. **The slow notice is 12 s from the window closing**; after the next sandbox-dev deploy, 20 or more measured
   sign-ins set it to the 95th percentile, between 8 and 20 s.
7. **One SDK release (0.7.0) with pieces 1, 2 and 4**, and the quiet card switched on that version. (Not chosen: a
   release per piece.)
8. **A repeat click while the sign-in window is still open** joins and brings the window to the front. (Not chosen:
   replace it with a new window, as today.)

## 13. What this design did not look at

- No window, card or browser was run. Every statement about today's behaviour is from reading the code at
  `next` @ `80081048`.
- Whether a browser lets the SDK focus the sign-in window from a later click (decision 8) on iOS Safari and Android
  Chrome: to be tried in piece 1.
- Real screen readers (VoiceOver, TalkBack, NVDA) with a live region the SDK adds to the partner's page.
- The measured load times on phones and Safari (5.3 says how).
- Native apps (`native-apps-spec.md`): no card exists there; not covered.
- Whether any deployed environment already holds D997 warning entries or D992 saved copies (section 7 assumes yes).
- `linkAccount()`, `requestEmailSharing()` and key export during the load: unchanged, not studied.
- The sample partner repo's tests were read, not run.

## Piece 1 as built: a repeat sign-in call joins

Branch `feat/quiet-signin-join` (2026-12-10; PR 313, live on sandbox-dev since 2026-12-10; no SDK version bump). Section 3 is built as
written, with rule 5's wait for the vault's answer. Where things are:

- **SDK** (`packages/web/src/client/client.ts` `login()` and `#startLogin()`, `client/login.ts` `LoginAttempt`):
  `asksOther` (rule 1), `waitingOnBlockedWindow` (rule 2), `loading` and `sawChain()` (rule 3), `windowOpen` and
  `focusWindow()` (rule 4); rule 5 races the nudge's answer against the running sign-in's end. A joined call gets
  the first call's outcome (see the review's change 3 below). `eth_requestAccounts` and Stellar `getAddress()` needed no change: they call
  `login()`.
- **Protocol** (`packages/core/src/protocol.ts`): port method `hana_signinNudge`, no params, answered
  `{ loading: boolean }`.
- **Vault** (`vault.ts` `signinNudge`, `signin-card.ts` `pastWindow`, `nudge()`, `CARD_TEXT.almostReady`).
- **Demo** (`apps/demo/src/page.ts`): both sign-in buttons stay enabled during a sign-in; a joined click adds no
  second row to the timings table.

Decided while building, each inside the spec's wording or noted as differing:

1. **Rule 2 holds only until a window connects.** "Waiting on a blocked window" is: the SDK's window was blocked
   and no `popup_connected` has come. If the person then opens the window from the card and the sign-in reaches
   `chain`, a repeat call joins it (rule 3). Before `chain`, with the vault-opened window in use, the SDK has no
   handle to look at, so rule 5 asks the vault, which says "not past the window", and the call replaces: today's
   behaviour for that case.
2. **`chain` counts only after the attempt's own `popup_connected`.** A replaced sign-in's `chain` can reach the page
   after the new `hana_login` was sent; the new attempt's `popup_connected` always comes later, so the late `chain`
   is never taken for the new attempt's.
3. **The nudge is sent on every joining call while loading**, not once per sign-in; the card changes once and the
   page is told once.
4. **On today's card** (before piece 3), "Almost ready…" replaces "Loading your wallet…" and "Creating your
   wallet…", in the frame and in the label, and any address lines stay under it. The slow words still replace it
   at 20 s. A nudge is not remembered: one that arrives before the window has left draws nothing later.
5. **The vault says `loading: true` from the moment it lets the window go** (it wrote `leave`), before the window
   says it left: that is exactly rule 5's case, the window closed itself and `chain` has not reached the page.
6. **Two repeat calls both told "not past the window" make one replacement**; the second is judged again against
   the replacement and joins it.
7. **An opted-in page's `unconfirmedAddresses`** (D982) are kept by a joining call (it is the same sign-in) and
   ended, as before, by a replacing one.
8. **Differs from section 9:** `integration.md` describes SDK 0.6.0 as a draft that is not yet published, so the
   join is listed in that draft's release notes rather than "merged, held for 0.7.0". The packages' version is
   unchanged (0.6.0). Whether the quiet card's switch stays at 0.7.0 is for the Tech Lead when piece 3 is built.

Tests: `packages/web/test/client/login.test.ts` "a repeat login() joins the running sign-in" (every rule, sticky
loading with `chain`, `key_pending`, `chain`, the late `chain`, each of rule 5's answers and races, the adapters);
`test/client/unconfirmed.test.ts`; `test/vault/window-leaves.test.ts` "hana_signinNudge" (the real vault: no
sign-in, window in use, let go, left, slow, ended, cancelled, the labels); `test/vault/signin-card.test.ts` "the
page asked again"; `packages/core/test/protocol.test.ts`; `apps/demo/test/page.test.ts`. Two mutation checks were
run by hand (counting `chain` before `popup_connected`; joining whatever the vault answers in rule 5): each fails
tests.

Changed after PR 313's review (ready; two Low findings), 2026-12-10:

1. **An env with no email issuer.** There is no follow-up channel, the vault never writes `leave`, and the window
   closes itself right after it relayed the token. Between that close and `chain` reaching the page a repeat click
   hit rule 5, the vault answered `loading: false`, and a good sign-in was replaced. Now the vault also answers
   `loading: true` once the pending sign-in has read its token and its window said it closes itself
   (`PendingLogin.windowClosedItselfAfterToken`; only where there is no follow-up channel). No card is drawn for it:
   that sign-in never had one. A window the person closed by hand without that signal still answers `false`.
2. **Loading with the window still open** (a linked method to show, the email-sharing sheet, a slow read): the
   repeat call is joined and nudged as before, and the window is now also brought to the front. The card draws
   nothing while its window is open, so before this the second click showed nothing at all.
3. **Each joined call gets its own copy of the addresses object.** As first built, a joined call was given the first
   call's own promise, so every caller held the same object and one caller changing it changed it for the others.
   Now a joined call gets a promise of its own that resolves with a copy; a failure still rejects every call with
   the same error.
4. **End to end** (`apps/e2e/tests/quiet-signin-join.spec.ts`, Chromium, never retried; real vault, the suite's
   Google stub, POST /v1/login delayed 5 s): a second click after the window closed and before the wallet is ready
   gives one window, one POST /v1/login, one `done`, one `accountsChanged`, the same addresses for both calls, and
   the card saying "Almost ready…"; a second click while the window is open opens no second window and the same
   single sign-in finishes for both.

Still untried: whether a browser lets the page focus the sign-in window from a later click on iOS Safari and Android
Chrome (section 13); the browser spec runs in Chromium only and does not assert that the window really came to the
front (the unit tests assert the `focus()` call).

## Piece 2 as built: signing during the load waits for the wallet

Built 2026-12-10 on branch `feat/quiet-signin-wait` (from piece 1's branch; PR 317, live on sandbox-dev since
2026-12-10; no SDK version bump). Section 4 is the design; this is what the code does and where it differs.

**SDK** (`packages/web/src/client`).

- `client.ts` `#walletWait()`: null unless this client's sign-in attempt is loading (piece 1's sticky `chain`) and
  not settled. Otherwise, synchronously: it opens the waiting window (`ApprovalWindows.prepare(true)`), or sends
  `hana_signinNudge` when none can open; it takes a hold on the window; and it returns a promise that settles with
  the attempt. One wait per attempt (`WalletWait`); at most `MAX_WAITING_CALLS` (100) calls.
- Every signing entry point calls it before anything else: `#request` for the approval methods (`hana.stellar.*`,
  `hana.signRaw`, `hana.requestAutoApprove`); `hana.ethereum` (`personal_sign`, `eth_signTypedData_v4`,
  `eth_signTransaction`, `eth_sendTransaction`, `wallet_sendCalls`), `hana.near.sign*` and `hana.evm.sendSponsored`
  before their own "not signed in" checks. After the wait each runs exactly the code a signed-in call runs, so the
  address checks are made against the finished wallet and the request sent is the same request.
- `prepareApproval()` during the load opens the waiting window too; its ticket closes a window nothing used.
- `approval-window.ts`: a waiting window cannot be claimed; `walletReady()` makes it claimable for 8 s from then;
  `hold()` per waiting call; `waitingAcked()` on the vault's `approvalWaiting`; `waitingWindow()` for the close watch
  (`WAITING_WINDOW_POLL_MS`, 0.5 s).
- Ends: the attempt fails, is cancelled or is replaced: 4100, `data: { reason: 'signin_ended', signin: <code> }`,
  window closed. `logout()`: the same at once (`signin: 'logout'`). `destroy()` or a dead vault: 4900. The window
  closed after `approvalWaiting`: 4001 for every call that shared it, the sign-in carries on. Closed without it: the
  calls keep waiting, the card is nudged, the request later goes unflagged to the card's button.

**Protocol** (`packages/core/src/protocol.ts`): window messages `hana:approve-wait { state: 'loading' | 'slow' |
'done' }` (vault to window) and `hana:approve-waiting` (window to vault); port event `approvalWaiting` (data null),
sent to an SDK of `APPROVAL_WAIT_SDK_MIN` (0.6.0) or later.

**Vault** (`packages/web/src/vault`). `approvals.ts`: a partner-opened window's hello with nothing queued asks
`signinWait()`; while the pending sign-in is loading the window is adopted as `waiting` and told `loading` (or
`slow`); it is the window in use; its `hana:approve-waiting` is relayed. `signinChanged('slow' | 'done' |
'failed')` moves it on. `vault.ts`: `signinWaitFor` (binds the window to that pending sign-in), `signinEnded`,
`abortPending`. `signin-card.ts`: a `slowed` hook at the slow threshold.

**Approval page** (`packages/web/src/auth/approve-page.ts` `onWait`): state `signin-wait`; "Almost ready…" or
"Taking a bit longer…" in a `role="status"` panel, no button, nothing of a request; the adopt timeout held until
`done` (and for `WAIT_HOLD_MS`, 5 min 30 s, at most). Taken only from the vault, only in a partner-opened window,
only before any request was drawn.

**Where it differs from section 4, or adds to it.**

1. **The vault's "loading" for a window is "the pending sign-in's `chain` step began"**, the event the SDK counts,
   not the card's state. So the two sides agree even where the sign-in window is still open.
2. **The vault closes a waiting window at the abort itself** (cancel, a newer sign-in, a sign-out), not when the
   aborted sign-in's last request comes back.
3. **The rejection's data** is `{ reason: 'signin_ended', signin }`. `hana.evm.sendSponsored` gives the reason only:
   its errors carry a fixed set of fields. Too many waiting calls: `{ reason: 'too_many_waiting' }`.
4. **A hold per call.** Section 4 says a refused call's window closes. With several calls on one window, a refused
   call lets go of its hold and the window closes only when no call holds it and no request claimed it.
5. **An EVM transaction is for the chain current at the call.** If the page switched chains during the wait, it is
   refused (-32602, the words the fill uses today for the same case).
6. **A waiting window holds its self-close for 5 min 30 s at most**, a little over a sign-in's own limit, so a vault
   that went away leaves no window behind.
7. **`requestAutoApprove()` waits too** (it opens the same window). `wallet_getCapabilities` does not: it signs
   nothing.
8. **A call with bad arguments** made during the load opens the window, waits, and is refused when the wallet is
   ready (the checks run then, unchanged); the window closes. Before, it was refused at once.
9. **A signing request that reaches the vault while a window waits** (only an SDK without the wait could send one)
   is refused 4100 as before and does not close the waiting window.

10. **No deploy order is needed.** Section 4 and section 9 say the auth pages deploy before the vault. The deploy
    tool does the reverse (`deploy:pages`: the vault, then the pages, seconds apart). That is safe: a new vault that
    meets an older approval page sends a wait message the page ignores, the page closes after 8 s, and the request
    goes to the card's button. `docs/operations.md` says so beside the instant sign-in order; the tool is unchanged.

Changed after PR 317's security review (ready, no blockers), 2026-12-10:

1. **A waited request that fails lets go of the window** in `#request` too (the Stellar signer, `signRaw`,
   `requestAutoApprove`), as the EVM, NEAR and sponsored calls already did. A window the request claimed is the
   vault's to close (it closes one it drew nothing in); one it did not claim closes at once.
2. **A window never waits while a session is live.** A page that speaks the port itself can start a sign-in over a
   live session (the SDK's `login()` resolves at once when signed in, so the SDK never does). Before this fix a
   window opened during that second sign-in was told to wait, and a request of the live session was then drawn in
   it. That request was always the live session's own, shown with its own account and signed only by it after
   Approve, so no request was drawn for another wallet; but the wait served nothing there. Now `signinWaitFor`
   answers null while a session is live: such a window is adopted exactly as before piece 2. Pinned by a test.
3. **A request covered by auto-approval after a wait** has its test (`auto-approve.test.ts`): the window that waited
   takes the consent screen, and a covered request sent with its own window is signed as always, nothing drawn, the
   unused window told to close.
4. **`APPROVAL_WAIT_SDK_MIN` is the unpublished 0.6.0**: the SDK release steps in `docs/operations.md` now say to
   check it.

**Tests.** `packages/web/test/client/wallet-wait.test.ts` (every entry point: the window in the click, nothing sent
before the end, the same request as a signed-in call, 4100 on failure, unchanged before the load; replace, a foreign
address, a chain switch, cancel, sign-out, time-out, safety stop, destroy; the close with and without the
acknowledgement; no activation, a blocker, an older vault; several calls, the limit; `prepareApproval()` and the 8 s
from ready; a second tab). `packages/web/test/vault/approval-wait.test.ts` (adoption and the three states, the relay
and its SDK gate, success then Approve, Reject, a request during the load, fail, cancel, sign-out, replace, a second
window, a reload, a foreign opener, a closed window, a second tab, before the chain step, signed in).
`packages/web/test/auth/approve-page.test.ts` (the wait view, `done`, the guard's delay from the request's draw,
never over or after a request, only from the vault, malformed messages, close, the hold's limit).
`packages/core/test/protocol.test.ts`. End to end, Chromium, never retried:
`apps/e2e/tests/quiet-signin-wait.spec.ts` (the window says "Almost ready…", then shows the request with Approve
held, and the signature is the wallet's; the user closes the waiting window: 4001; the sign-in fails: the window
closes, 4100, the card says "Sign-in didn’t finish").

**Not covered.** Real iOS Safari and Android Chrome are untried: whether
the window opened in the click survives a long load in a background tab there.

## Piece 3 as built: the quiet card

Branch `feat/quiet-signin-card` (2026-12-10; stacked on piece 1; PR 318, live on sandbox-dev since 2026-12-10; no SDK
version bump).
Section 5 and section 7 are built as written. The wording table of 5.1 and the eight decisions are unchanged.

**Every state of the card** (`packages/web/src/vault/signin-card.ts` `CARD_TEXT`; one heading, at most one button):

| When | SDK 0.7.0 or later | Any older SDK, a pre-release, no version | The label the page is told |
|---|---|---|---|
| The wallet is loading (the window has left) | nothing | Loading your wallet… | the same words (nothing for a new SDK) |
| The page asked again while loading | Almost ready… | Almost ready… | the same words |
| Still loading 12 s after the window left | Taking a bit longer… | Taking a bit longer… | the same words |
| The wallet arrived | the card hides | the card hides | hidden |
| A failure | Sign-in didn’t finish. + **Try again** | the same | Try signing in again |
| A safety stop | Sign-in stopped. + **Sign in again** | the same | Sign-in stopped |
| A copy warning an older vault left owed (one release) | If you copied an address just now, don’t use it. | the same | the same words |

Where things are:

- **The switch** (`packages/core/src/early-addresses.ts` `QUIET_SIGNIN_SDK_MIN = '0.7.0'`; `vault.ts`
  `sdkQuietSignin`, read at the hello, passed to `SigninCard` as `quiet`). The packages stay 0.6.0, so quiet is off for
  every SDK that exists; the tests and the e2e spec name 0.7.0 themselves. The field has one reader, which a test
  holds (`window-leaves.test.ts` "the vault reads the version for the card and nothing else").
- **The card** (`signin-card.ts`, rewritten; `launcher.ts` `LauncherCard {state, heading, button?}`): no line type, no
  `port()`, no `ready`, `creating`, `stillLoading` or copy states. `CARD_SLOW_MS` is 12 000.
- **The early part** (`early-signin.ts`, `early-addresses.ts`, `login.ts`): no saved copy, no `tellAgreed`, no copy
  control, no `EarlyCardPort`. `refuse` is the `sentChains` test alone; a moved path is `void`, never a stop;
  `earlyStop` returns `{reported}` only; `shownInWindow` is reported from the window's landed notice alone.
- **Stored state** (`record.ts` `REMOVED_KEY_PREFIXES`, `vault.ts` `dropRemovedEntries`, `copy-warning.ts`): `own|…`
  and `ask|…` entries are deleted when a vault opens its store (background, each delete tried twice); the copy
  warning's reader stays for one release (`showOwedCopyWarnings`, `COPY_WARNING_NOTICE`), and its file's header says
  what the release after removes.
- **Measuring** (5.3): the marks `hana-early:window-left` and `hana-early:wallet-ready` (`CARD_MARKS`), and
  `lastLogin.timings.loading` for test apps (`packages/core/src/timings.ts`).

Found while building. Each is inside the approved design, or is listed as open; no wording changed and no new
decision was taken:

1. **Section 7 says the saved copy's "only reader was the card". It had a second one:** its lines also went to the
   sign-in window while the window stayed. With the copy removed (decision 3) the window shows only the on-chain
   check's lines, as before D992. Nothing was added to keep them.
2. **D996's vault side goes with the saved copy.** The signed question "was this device signed out?" and the "ask
   again" entry (`ask|…`, an ended session's key pair) existed only to forget saved copies. They are removed and
   the entries deleted. The API's record of revoked shares (`revoked_shares`, migration 0044, 91 days, personal
   data) is untouched and now has no reader in a current vault. After PR 318's security review (2026-12-10): it
   **is to be retired in a follow-up change** (the table, its trigger and columns, the cron's prune, the answer for
   a pruned share, `mainnet-readiness.md` 7.18), **pending the Tech Lead's answer**; until then it is written and
   pruned as before.
3. **"Creating your wallet…" is gone** with the other removed states (5.4 lists `creating`): an old SDK's card says
   "Loading your wallet…" for a first sign-in too.
4. **`loading` is added to the timings only while the record has room.** The port's timings record was already
   full (48 names, a limit every released SDK enforces, and a record over it would fail the reply). So `loading`
   is one of `LOGIN_TIMING_IF_ROOM` (`timingIfRoom`): present in every real sign-in seen so far, left out rather
   than break a reply if a record were ever full.
5. **A nudge before the window has left is not remembered** (piece 1's behaviour, kept): the card draws nothing
   then or later for it. In an env with no follow-up channel the card never shows (the sign-in never has one).
6. **Piece 1's note 8** (whether the switch stays at 0.7.0) is taken as settled: 0.7.0, as decision 7 and the
   piece's brief say.
7. **The frame's button still refuses copy, cut, selection and drag**, though it now holds only fixed words.
8. **The API and core keep the `copy_` discard reasons** (5.4), and the playbook `early-addresses-discarded` now says
   such a row can only come from a tab opened before this release.

Tests (all never retried where they check an order or a guard):

- `packages/web/test/vault/signin-card.test.ts` (rewritten: each state and its label for both SDK paths, 12 s, the
  nudge only while loading, failure and stop for both, the two marks, and "no line type can come back", a source
  check on `signin-card.ts` and `launcher.ts`).
- `test/vault/dom.test.ts` (heading-only cards, a smuggled `lines` field never drawn, failure and stop fit 72 px,
  the screen reader's status for a card that shows).
- `test/vault/window-leaves.test.ts` (through the whole vault: the old-SDK card; "the card, a new SDK (quiet)":
  nothing in a normal sign-in, each state, the version table from no version to 1.0.0, a page that lies about its
  version, the one reader, `timings.loading`).
- `test/vault/early-display.test.ts` "D1009 piece 3" and `test/vault/early-signin.test.ts` "D1009" (no address on
  any card, label or port message for either SDK; a mismatch with nothing sent finishes the sign-in and still
  withdraws; with an address sent it stops; `shownInWindow` is the window's alone).
- `test/vault/quiet-removed.test.ts` (new: `own|` and `ask|` entries of any app deleted at a start; a sign-in, a
  reload, a session running out and a sign-out write none and ask the API nothing; the owed copy warning read and
  shown after `ready` until tapped, once for SDK 0.6.0 and once for 0.7.0, its age limit, another app's entry, a
  sign-in over it).
- `shownInWindow` on the staff report, both values, where the order is forced: `early-display.test.ts`
  "`shownInWindow` is the window’s alone" (the window stayed: true; it left first: false). The e2e wrong-record
  spec checks only that it is a boolean and points there.
- `test/vault/copy-warning.test.ts` (rewritten for the reader that is left).
- `packages/core/test/early-addresses.test.ts`, `test/timings.test.ts`.
- End to end, `apps/e2e/tests/quiet-signin-card.spec.ts` (Chromium, never retried): the stack's own SDK and pages
  naming 0.0.0, 0.3.1 and 0.5.3 (the one line); a page naming 0.7.0 (nothing, "Almost ready…", "Taking a bit
  longer…" not before 12 s, the failure and its tap, the stop with a planted record, a planted record with nothing
  sent to the page); the owed notice and the deleted entries. Each card is checked to fit the 320 × 72 frame and
  saved as a screenshot with `HANA_SHOTS_DIR`. The older instant sign-in specs are updated to the card without
  lines, and the sweep now allows no form of an address in the vault frame's markup.

Deleted with the code they tested: `test/vault/saved-lines.test.ts` (the saved copy's format, seal and
housekeeping), `test/vault/early-saved.test.ts` (the early part's reading and cross-check of a saved copy, the copy
rule hook by hook), `test/vault/early-saved-copy.test.ts` (the saved copy, the copy before the key and the "ask
again" question through the whole vault) and `apps/e2e/tests/instant-signin-saved-copy.spec.ts` (the same in a
browser). `quiet-removed.test.ts` holds what replaces them: that none of it is written, read or asked any more.

Mutation checks run by hand, each restored afterwards: the card ignoring `quiet` (16 tests fail); the switch at
0.6.0 (24); a mismatch refusing whatever was sent (10); the entries not deleted at a start (2); the owed notice not
shown (5); the slow notice back at 20 s (1); `shownInWindow` reported when the result arrives after the window left,
as the card's drawing used to (1).

Not checked: any phone or Safari (the e2e spec runs in Chromium only); a screen reader on a real device; the
measured load times that set the 12 s (after the next sandbox-dev deploy, `operations.md`); a real 0.7.0 package
(the version is named by the tests).

## Pieces 2 and 3 together (merged 2026-12-10)

Piece 2 (`feat/quiet-signin-wait`) and piece 3 (`feat/quiet-signin-card`) were built side by side and meet in
`signin-card.ts` and `vault.ts`. As merged:

- The card keeps piece 3's shape (a heading, at most one button, quiet for SDK 0.7.0 or later) and piece 2's two
  additions: `isSlow` and the `slowed` callback, so a waiting approval window is told "slow" at the same moment
  the card says "Taking a bit longer…" (`CARD_SLOW_MS`, 12 s since piece 3; piece 2 was written against 20 s and
  reads the constant).
- A waiting window is not a nudge: with a quiet SDK the card stays hidden while the window says "Almost ready…".
  A call that waits with no window nudges the card, and "Almost ready…" is then the first thing the quiet card
  shows. A failure closes the window and brings the card up with "Sign-in didn’t finish." and "Try again".
- Piece 2's hooks into what piece 3 removed are gone with it: the card's `drawn`, `copyDrawn` and `copyOwed`
  callbacks (D997) and the saved copy written after a sign-in and forgotten at a sign-out in another tab (D992).
  Every place that ends a pending sign-in goes through `abortPending`, so a waiting window closes at once.
- The two version switches differ on purpose: a waiting window is told to wait for SDK 0.6.0 or later
  (`APPROVAL_WAIT_SDK_MIN`), the card is quiet for 0.7.0 or later (`QUIET_SIGNIN_SDK_MIN`). A build of `next`
  (0.6.0) waits and shows the one-line card.

Tests: `packages/web/test/vault/approval-wait.test.ts` "with the quiet card" (three cases).

## Where there is no follow-up channel (fixed after the merge's security review, 2026-12-10)

On an env with no email issuer the vault never writes `leave`: the sign-in window closes itself after it relayed
the token, and the card stayed waiting for a window that was gone. A nudge was answered `loading: true` but drew
nothing, the slow threshold never started, a waiting approval window never heard "slow", and a failure drew no
card (silent, not stuck). Fixed on `feat/quiet-signin-flag` (`Vault.cardWindowGone`): once something waits on such
a sign-in, a nudge or a waiting approval window, the card is told its window left.

- A nudge: "Almost ready…" in one drawing (never the loading line first), for a quiet SDK and an older one.
- A waiting approval window with no nudge: the card is as in the usual case (nothing for a quiet SDK, the one
  line for an older one).
- The slow threshold counts from that moment, and reaches the card and the waiting window together.
- A failure after it draws "Sign-in didn’t finish." with "Try again".
- With no nudge and no waiting window nothing changes: nothing is drawn, and a failure draws no card. The SDK's
  status then says "Sign-in didn’t finish." (piece 4), which it never does while a card is on show.
- The `hana-card:window-left` timing mark is written at that moment there, not when the window really closed.

Tests: `packages/web/test/vault/window-leaves.test.ts`, "an env without an email issuer".

## Piece 4 as built: `walletLoading`, `walletReady()` and the spoken status

Built 2026-12-10 on branch `feat/quiet-signin-flag` (on top of piece 2; PR 319, live on sandbox-dev since 2026-12-10;
no SDK version bump). Section 6 is the design; this is what the code does.

- **`hana.walletLoading`** and **`walletLoadingChanged`** (`packages/web/src/client/client.ts`, `#syncLoading`):
  true from the running `login()`'s `chain` step until that sign-in settles. One event per change.
- **`hana.walletReady()`**: signed in, the addresses at once; a sign-in running, its own copy of that sign-in's
  result or its error; signed out, 4100. It opens nothing and sends the vault nothing.
- **The status element**: one `div` with `role="status"`, `aria-live="polite"`, `aria-atomic="true"` and
  `data-hana-status`, visually hidden through the CSSOM, in `config.container` or the body. Words only through
  `textContent`: "Signing in…", "Signed in." and, after the review below, "Sign-in didn’t finish."
  (`ANNOUNCE_TEXT`). `announce: false` adds no element.
  `destroy()` removes it.
- **React**: `useHana().walletLoading` and `useHana().walletReady`; the store listens to `walletLoadingChanged`.
- **Demo** (`apps/demo/src/page.ts`): both sign-in buttons get the brand's button spinner (`.jp-btn .spin`) and `aria-busy` while
  the flag is true. They keep their words and stay enabled.

**Differs from the design.**

1. **The flag follows the page's own `login()`**, not every sign-in the vault runs. It is worked out from the SDK's
   running sign-in (the sticky mark piece 1 joins on). A sign-in the page did not start through this client has
   no flag. Section 6 says "from what the page is already told (its status and the `chain` step)": the same
   information, tied to the call.
2. **`walletReady()` before `ready` waits for `ready`**, then answers as above (a reload that restores a session
   resolves; one that does not rejects 4100). After `destroy()` it rejects 4900; with the vault down, with the
   vault's error. The design named only three states.
3. **The status is silent whenever Journear's card or button is on show**, whatever it shows (the SDK is told only
   that it is shown, not which case). The design says "when the card is on show (the five cases)".
4. **Both strings are heard only with the quiet card** (a page whose SDK is 0.7.0 or later, piece 3). With an
   older SDK's one-line card, the card comes up a moment after `chain` and is still up when the sign-in ends: the
   status says "Signing in…", is emptied when the card shows, and the card's own frame speaks from there. Pieces 3
   and 4 were merged on 2026-12-10 and the end-to-end test now requires both strings, in order, with nothing
   drawn, for a page naming 0.7.0; the packages are still 0.6.0, so the build of `next` itself is the older case.
5. **A sign-in the page ends itself empties the status** (`cancelLogin()`, `logout()`, another method,
   `destroy()`): no words for what the page did.
6. **No SDK version bump**, and `docs/integration.md` names these under the 0.6.0 draft, as pieces 1 and 2 do
   (section 9 says 0.7.0 in the release commit).
7. **`ANNOUNCE_TEXT` is exported from the client module only**, not from the package's index: it is not public API.
8. **The end-to-end check** finds the element by its role in the page's accessibility tree (Playwright's role
   query) and records every text it ever holds; it is not a screen-reader run.
9. **The sample partner repo is untouched** (read only). The demo is the sample for partners.
10. **Section 10's "Sign a message" button live during the load** is not part of this piece.

Changed after PR 319's review (ready; two low accessibility fixes), 2026-12-10:

1. **"Signed in." is cleared.** It is emptied 5 seconds after it is said (`ANNOUNCE_CLEAR_MS`) and at once when
   the status leaves `logged_in` (sign-out, session expiry, the vault down). Left in place it would be read again
   later and be untrue after a sign-out. "Signing in…" stays for as long as it is true.
2. **A failure is never silent.** When a loading sign-in fails by itself, or the vault goes down mid-load, and
   Journear's card is not on show, the status says "Sign-in didn’t finish." (the card's own failure heading from
   the wording table; no new wording), emptied after 5 seconds. Never while the card shows; emptied if the card
   comes up a moment later. A failure while the person is still in the sign-in window says nothing here: the
   window says it.

**Tests.** `packages/web/test/client/wallet-loading.test.ts` (the flag's every edge: success, failure, cancel,
sign-out, replace, a joining call, destroy; `walletReady()` in each state; the element's words, silence over the
card, `announce: false`, the container, removal on `destroy()`), `packages/react/test/store.test.ts` and
`hooks.test.tsx` (one render per change, `walletReady` passed through), `apps/demo/test/page.test.ts` (the loading
mark), `apps/e2e/tests/quiet-signin-flag.spec.ts` (a real browser: the flag and its events around a delayed
sign-in, `walletReady()` meanwhile, the status element by role, only the approved strings and never over the card,
`announce: false`).

**Not covered.** A real screen reader (VoiceOver, NVDA, TalkBack) has not been run against it.

## The 0.7.0 release as prepared (D1018)

Branch `release/sdk-0.7.0`, not merged. The version moves in the release commit only, as section 9 says.

- The four packages are 0.7.0. There is no 0.6.0 release: the draft was never sent out, and the partner guide's
  notes have one entry for all of it.
- `QUIET_SIGNIN_SDK_MIN` stays `'0.7.0'`, `APPROVAL_WAIT_SDK_MIN` stays `'0.6.0'`: a page on 0.7.0 gets the quiet
  card and the waiting windows; a page on any older build keeps the one-line card.
- "A real 0.7.0 package" (piece 3's "Not checked") is now checked: the e2e specs' quiet page is the stack's own SDK
  (`QUIET_PAGE` in `apps/e2e/tests/instant-signin-steps.ts`); the one-line card is checked with pages naming 0.6.0
  and older.
- The demo (`apps/demo`, usable while the wallet loads) shows no Journear card in a normal sign-in.
- Left for the next release, as decided: the reader of a copy warning an older vault left owed.
- The sample partner app is untouched (section 10 lists what it needs).

## Sign-in first, email permission second (D1057; switched on in the code 2026-12-18, not deployed yet)

Not a piece of this spec: a later change to the sign-in window that serves the same goal (the window closes fast, the
app feels signed in at once). Recorded here because it touches what this spec relies on: the window leaving at the
chain step (D990) and the card staying quiet.

- **What changes, with the switch on** (`SIGNIN_FIRST_FOR_RETURNING` in `packages/web/src/auth/signin-first.ts`, on
  as it ships since 2026-12-18): on a browser that has signed in here before, Google is asked for the sign-in first and the email
  permission second, silently, while the wallet loads (`architecture.md` "Automatic linking" step 2). The token
  reaches the vault about 1.2 s sooner, and the window closes about 0.6 to 0.9 s sooner (estimates; measured after
  the switch-on, `operations.md`).
- **The window never waits for an answer the sign-in doesn't need.** Under the fallback flow `second_request` a
  returning user could be signed in while the window still asked "One more step with Google" and stayed open until
  answered (seen in PR 383's e2e run). In this order Google not giving the permission silently shows nothing: the
  vault is told "not given", a user with a wallet signs in, and the window closes on `leave` as usual. Only a Google
  identity with no wallet sees a screen (D264's, as today).
- **Nothing in this spec changes.** The card's states and words, `walletLoading`, `walletReady()`, the join and the
  wait (pieces 1 to 4) are untouched; no SDK change. A new browser sees today's flow exactly.
