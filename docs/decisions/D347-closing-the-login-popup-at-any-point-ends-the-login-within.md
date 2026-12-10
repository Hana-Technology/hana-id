### D347. Closing the login popup at any point ends the login within seconds with `login_cancelled`
- Date 2026-11-04 · Status: confirmed by the user (2026-11-04, "yes") · Built on `fix/google-cancel-back-to-chooser`
  (`packages/web/src/vault/login.ts` `PopupTask.watchPopup`, `popupWait`, `POPUP_WATCH`; `vault/vault.ts`;
  `auth/callback-page.ts` `signalVault`; `auth/login-page.ts`, `auth/email-page.ts` `tellVault`; core `hana:auth-progress`
  stages `relayed` and `back`) · Amends D341 ("closing the popup at other points still leaves the vault waiting") and
  the partner guide's "An unfinished login" (a closed popup was `login_timeout` after 5 minutes)
- The signal: the vault's own handle on the popup window (the hello's `event.source`, partner and vault mode alike),
  read every 250 ms. It stays valid across the popup's navigations because Hana's auth pages send no
  Cross-Origin-Opener-Policy and Google's sign-in pages send it report-only (checked with `curl` on 2026-11-04 for the
  authorization endpoint, the identifier and account-chooser pages: `cross-origin-opener-policy-report-only:
  same-origin`; only Google's OAuth error page enforces `same-origin`). `pagehide` alone can't be the signal (it fires
  on every navigation, and no Hana code runs on Google's page); the SDK's handle isn't used after the popup connected,
  as before.
- Decision:
  - The popup tells the vault what the handle can't: every Hana page posts `hana:auth-progress` `google` before it
    navigates to Google; the callback posts `back` as it loads (it still has its opener, so that trip switched no
    browsing context group); a page that closes itself after relaying (the callback, the email step) posts `relayed`
    first. The callback doesn't know the vault frame's name, so it posts to the opener and each of its frames with
    `vaultOrigin` as the target origin; the vault takes the signal only from the popup it answered.
  - A close while the login waits on the popup (its first slot, a follow-up screen's answer, a link task's slots) ends
    it after a 1 s grace with `login_cancelled`, `data.reason: 'popup_closed'`: the login aborts (the freeze fix's
    abort-aware relay reads stop), its keys are dropped, and a later write to its slots is never read. The grace lets
    an answer the popup wrote just before it closed itself win even if `relayed` was lost.
  - A close while the vault works alone (google-match, the chain) lets the login finish; a later wait on the popup
    then ends at once.
  - A close within 8 s of a `google` signal, before `back`, is taken for an IdP's COOP switching the popup's browsing
    context group (the opener's handle then reads closed while the window is open: the spec makes the two
    indistinguishable). The watch stops for the rest of that login, which falls back to its 5-minute limit and to
    D341's own close report on the screen after a cancel.
- Why: Privy-like behaviour; a closed popup is the user's cancel, and a partner waiting 5 minutes for `login_timeout`
  can't tell the user anything meanwhile.
- Main trade-off: a user who closes the popup within 8 s of reaching Google's page gets the 5-minute
  `login_timeout`, not `login_cancelled`. The alternative is a false cancel of every login if Google starts enforcing
  COOP on its sign-in pages (it reports violations today). If Google switches to an enforcing policy on a later page
  (after the 8 s), a login would be cancelled while the user is still at Google: the watch's assumption to recheck
  before each release, with `coop-canary <env>` (D386; it replaced `curl -sI` on the authorization URL).
- Alternatives: (a) the SDK polling its own handle after connect: the same handle semantics, with one more hop. Not
  done. (b) The popup reporting its own close on every page (`pagehide` with a pre-encrypted relay write, as D341's
  screen does): it can't cover Google's page, and slot writes are single use. Kept only for D341's screen. (c) A
  heartbeat through the API: no Hana code runs on Google's page either. Not recommended.
- Amended 2026-11-05 by D398: a close within the 8 s still stops the watch, but the login then waits 90 s for the
  popup's answer and ends with `login_cancelled` (`popup_closed`) without one, rather than waiting for its 5-minute
  limit.
- Amended 2026-11-05 by D400: a page that posts `google` or `relayed` navigates or closes only once the vault acked
  it (`hana:auth-progress-ack`), or after 150 ms; Chromium delivered a signal posted in the navigation's own task with
  a null `event.source`, which the vault can't take.


Superseded by: `packages/web/src/vault/login.ts`: A `relayed` taken after that clears the grace and the close; the login waits for the answer (5-minute limit only) (D495) (was: After a close the watch has read, `relayed` changes nothing: the grace runs out and the login may end in `login_cancelled` (D347, D400))
Superseded by: `packages/web/src/vault/login.ts` `POPUP_WATCH.earlyCloseDeadlineMs`: The login waits 90 s for the popup's answer, then ends with `login_cancelled` (`popup_closed`), as after any close (D398) (was: A close within 8 s of the popup leaving for Google stops the watch; the login waits for its 5-minute limit (D347))
Superseded by: `scripts/lib/coop-canary.ts`; docs/operations.md "Before each release: the COOP canary": `coop-canary <env>` before each release: every hop of the product's requests under six User-Agents, and Chromium, Firefox and WebKit, with positive controls (D386) (was: D347's assumption rechecked with `curl -sI` on the authorization URL before each release)
Superseded by: `packages/web/src/auth/vault-signal.ts`; docs/architecture.md login step 4: The page navigates or closes once the vault acked (`hana:auth-progress-ack`), or after 150 ms: Chromium nulls the source of a message posted in the navigation's own task (D400) (was: D347: every Hana page posts `hana:auth-progress` (`google`, `relayed`) and then navigates or closes)
