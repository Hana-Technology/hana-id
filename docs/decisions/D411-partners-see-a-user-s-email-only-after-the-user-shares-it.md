### D411. Partners see a user's email only after the user shares it with that app; a three-value app setting decides when Hana asks
- Date 2026-11-05 · Status: **decided by the user** ("all as recommended", 2026-11-05); **built on
  `feat/email-sharing` (2026-11-06), brought up to date on `feat/email-sharing-2` and merged into `develop` at 41e8f9c
  (2026-11-09), not deployed** (point 9 as amended); the details D411 left open are D438–D443, decided while building,
  confirmed by the user 2026-11-09; the build note is `docs/email-sharing-spec.md` · Amends D127 (Q6, Q7: the identity token spec's "Verified email: opt-in per app") ·
  Source: the proposal of 2026-11-05 (Privy, Dynamic, Magic, Web3Auth and Turnkey compared: wallets the developer owns
  show emails with no consent step; Magic's cross-app Universal Wallet asked per app, as Hana Home's wallets put Hana)
- Decisions (1–9 of the proposal, each as recommended):
  1. **Model:** a partner sees a user's email only after the user shares it with that app (not Privy's shown-by-
     default). Until this ships, partners see none (as today: `emailStatus` is always `off`, `partnerUserView` drops
     it).
  2. **When Hana asks:** a per-app setting `identity_email` = `off` (default: never asked, never shared) /
     `on_request` (asked only when the partner calls `requestEmailSharing()`, e.g. from its own button) /
     `at_login` (asked once per user and app, at first login, before the wallet opens). One sheet showing the app's
     name and the exact address: "Share email" / "Not now".
  3. **Consent unit:** per app × account (the User ID `u1_…`, so a linked account has one consent), not per scope.
  4. **Dashboard source:** on a grant the API keeps a copy of the shared address in its hot D1 (deleted on revoke and
     by erasure, C13); the partner console reads that copy through `ConsoleRpc`, never the issuer (D275's boundary).
     Consents live in the hot D1 too: not on chain (public: it would show which apps a user uses, as D310 rejected
     on-chain addresses) and not in the vault's browser storage (per device; the dashboard couldn't read it).
  5. **A second address after linking** (e.g. `ada@gmail.com` shared, then `ada@work.com` linked): asked once more for
     the new address; a consent covers only the address it was given for (stored as a MAC).
  6. **Revoke before Hana Home exists:** the popup's account view, and the partner's `requestEmailSharing()` to ask
     again; Hana Home lists every consent later. A revoke drops the email from new identity tokens (tokens already
     issued keep it until they expire, ≤ 1 h) and from the dashboard at once; the screen says the partner may keep the
     copy it already received.
  7. **Never mandatory:** "Not now" always continues the login (D127 Q7).
  8. **Partner search by email:** only over addresses shared with that partner's apps, so an unshared address can't be
     probed (D315's rule).
  9. **Timing:** built after the M4 consoles; emails stay hidden until then.
     **Amended 2026-11-06 (the user):** built now, on its own branch (`feat/email-sharing`), but not merged into
     `develop` until after the user's first round of testing the M4 dashboards on sandbox-dev; it merges then. Until it
     merges, sandbox-dev's partners still see no email.
     **Amended 2026-11-09 (the user):** it merges in the next batch, from `feat/email-sharing-2` (the branch brought up
     to date with `develop`: its decisions renumbered D438–D443, its migration 0014). Not deployed by the merge: the
     deploy needs migration 0014 and the email keys on the env (`docs/operations.md` "Turning email sharing on").
- What the partner gets once shared: `email` with `email_verified: true` in identity tokens (`emailStatus:
  'included'`), and an **Email** column on the console's Users screen ("Not shared" otherwise).
- Privacy: off by default; specific, informed consent (the sheet names the app and shows the address); withdrawing as
  easy as giving; login never depends on it (GDPR Art. 4(11), 5(1)(b–c), 7(3–4)). Partner terms to require stated
  purposes and deletion on request; counsel to confirm roles (`docs/mainnet-readiness.md` legal). Caveat (D42): an app
  on its own Google client can read the email through Google regardless; the sheet must not promise otherwise.
- No wallet address, path or key derivation changes.
- Rejected: Privy's shown-by-default (the user's rule); a checkbox on the login screen (low coverage, a vague promise
  before a Google user's address is known, shown on every login); a live issuer read for the dashboard (breaks D275).


Amends: D127
