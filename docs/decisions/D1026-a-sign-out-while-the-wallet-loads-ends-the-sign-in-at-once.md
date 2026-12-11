### D1026. A sign-out while the wallet loads ends the sign-in at once
- Date 2026-12-11 · Status: **proposed (built, not merged, not deployed; the Tech Lead to confirm); in the vault, so every SDK gets it, 0.7.0 included: no 0.7.1** · Branch: `fix/logout-during-load`
- **Decision.** Found on PR 339 (the demo's Sign out during quiet sign-in's load). The sign-out always stuck: the
  vault aborts the pending sign-in at `hana_logout`, and when POST /v1/login answers later its key is dropped at the
  sign-in's next check, so no session, share, record or `accountsChanged` with addresses follows, in this tab, a
  reload or another tab (pinned by `test/vault/logout-during-load.test.ts` and `apps/e2e/tests/logout-during-load.spec.ts`).
  What lagged was the page: the vault answered the page's `hana_login` only when POST /v1/login came back (that
  request doesn't take the abort), so until then the SDK kept the attempt running (`status` `logging_in`,
  `walletLoading` true: the demo said "Signed in." and "Almost ready…" for the seconds left of the key), a click on
  Sign in joined the dying attempt, and the answer then came as a plain `login_cancelled` ("Sign-in cancelled." in
  the demo). Now:
  1. The vault answers a sign-in's `hana_login` at its abort (`PopupTask.whenAborted`, raced with `done` in
     `finishLoginInner`): a sign-out, the page's `cancelLogin()`, a newer sign-in and the 5-minute limit all answer
     at once, before the sign-out's own answer. Only before the key has arrived: once it has, the sign-in's own end
     stands (what is left is bounded, and a safety stop's `wallet_check_failed` must not become a cancel). A key that
     still comes afterwards is zeroed. The 5-minute timer goes at the abort.
  2. A sign-in ended by a sign-out (this tab's or another tab's) rejects `login_cancelled` with
     `data.reason: 'logout'`, so a page can tell its own sign-out from a cancel and show nothing. The demo does.
  With SDK 0.7.0 as it is, `await hana.logout()` (and wagmi's disconnect, the Stellar kit's disconnect) then
  resolves with `status` `logged_out`, `walletLoading` false and `login()` rejected; the next `login()` is fresh.
- **Why.** The user's last act was Sign out: the page must look it at once and stay so, with no failure words. In the
  vault it reaches every partner on every SDK with the next deploy; an SDK-side change would wait for 0.7.1 and for
  each partner to upgrade.
- **Rejected.** `logout()` in the SDK also ending the attempt itself (as `cancelLogin()` does): with the vault's
  answer it would gain one port round trip, and it needs a new SDK; an option for the next SDK release. Aborting
  POST /v1/login itself: the server runs it to its end either way, and nothing the user sees depends on it now.
- Address impact: **none**.

Amends: D1009, D949
