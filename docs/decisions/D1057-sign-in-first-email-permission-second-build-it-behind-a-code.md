### D1057. Sign-in first, email permission second: build it behind a code constant, off until the go-live steps
- Date 2026-12-14 · Status: **in force** (PR 387, on sandbox-dev since 2026-12-15, switched off there); go-live steps
  1 to 3 done 2026-12-18 and the switch-on, with three rule changes beyond answer 3, is D1186 (PR 588, not merged, not
  deployed) · Branch: `feat/signin-first-email-second`
- **Decision.** The Tech Lead's four answers of 2026-12-14, each as the investigation recommended:
  1. **Build it.** On a browser that has signed in here before (a per-browser, per-Google-client marker in the auth
     origin's `localStorage`: a version and a time, never a `sub`, an address or a token), a Google sign-in asks
     Google for the openid-only ID token first (with the account chooser) and the email permission second, silently,
     in the window, while the wallet loads: the existing `second_request` flow (D254), chosen per sign-in. A browser
     with no marker (a new browser, a first-ever user, a marker past 30 days, unreadable or of another version) keeps
     today's token_first (D270) exactly.
  2. **The off-switch is a code constant**, not a staff switch: `SIGNIN_FIRST_FOR_RETURNING`, a reviewed one-line
     change, as `GOOGLE_EMAIL_FLOW` is. With it off the auth pages neither read nor write the marker.
  3. **When Google won't give the email permission silently** on a marked browser, the window shows nothing extra: it
     writes "not given" (`access_denied`) to follow-up slot 1, clears the marker (30 days before it may be set
     again) and goes on. A user with a wallet or an account is signed in as normal (D255, D995, D1043); only a Google
     identity with no wallet sees the existing "Your Google email address is needed" screen (D264), with its three
     rounds. Hana's explainer ("One more step with Google") stays for the constant-selected `second_request` only.
  4. **Before switching it on for real users:** re-run the Google spike's legs B, C and D (apps/smoke/spike-email.html,
     on sandbox-dev's client), a security review of the built change, and the Tech Lead confirms. Then measure on
     sandbox-dev (docs/operations.md "Sign-in first, email permission second").
- **Why.** About 1.2 s off "wallet ready" for every returning Google sign-in (tokeninfo, about 0.8 s, and the silent
  second trip, about 0.42 s, leave the token's path), and about 0.6 to 0.9 s off the window's close; the largest saving
  left in our own code (D1010). It reuses a flow that is built and tested and whose Google side passed the spike on
  2026-11-04. A code constant because a failure costs one extra screen once and the marker turns the browser back by
  itself, while a staff switch would need a migration, an API field and a new key in the vault-to-window message
  (whose strict key list breaks windows cached from before a deploy). Nothing extra on a silent refusal because the
  user's wallet may already be loading: an explainer would interrupt a sign-in that needs no answer, and would leave a
  window open after the app is signed in (the stray window PR 383's e2e run showed under `second_request`). The
  go-live steps because two Google request orders are then live at once, and the change touches the order the
  on-chain token is asked for in.
- **Not changed.** The on-chain ID token (`googleAuthUrl`: `scope=openid`, the same client and nonce) and its three
  allow-list checks; derivation and addresses; the contract, the API, the issuer, the vault, the SDK; linking's rules
  (case A, case B, D995's and D1043's conditions); case B's Google step, link tasks, proofs, the export window, a
  Google attempt after a cancel (D341) and D264's "Try Google again", which keep their order. No
  `include_granted_scopes` on any request.
- **Rejected.** A staff switch (`env_settings`; see Why). Hana's explainer for everyone on a silent refusal (it
  interrupts users whose wallet is loading; answer 3). Keeping the marker written while the constant is off (the
  pages' behaviour would change before the go-live steps). Skipping the background email check for users who go ahead
  (it refreshes the directory, staff's disagreement alert and D1043's word). A remembered `sub` with no chooser (an
  account identifier in the browser; a separate idea).
- Address impact: **none**.

Superseded by: D1186: the switch on after the go-live steps; answer 3 widened (a one-day pause on other silent-leg answers, Google's own `access_denied` as a silent error, `token_has_pii` on the first leg clearing the marker)
