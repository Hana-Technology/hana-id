### D1028. Passkey sign-in: the design's nine answers
- Date 2026-12-11 · Status: **decided by the Tech Lead, 2026-12-11** (on PR 340; nothing built) · Branch: `docs/passkey-piece-6-design` · Relates to D1027 (the wording, question 10), D1005 (question 6, superseded for Home's route), D966, D964, D1001
- **Decision.** The nine questions of `docs/passkey-spec.md` "Piece 6", section 6.12, each as recommended:
  1. **(a)** build `signup_link` (the links piece: a new contract method, no layout change, a governed upgrade), and
     ship the sign-up backup on it; staff test on sandbox-dev without it; partners only once it is in. The later
     backup is built either way.
  2. **(a)** one chooser button, "Continue with a passkey"; "Create a passkey" comes after "No passkey here?".
  3. **Yes:** passkeys are offered only to pages on SDK 0.8.0 or later.
  4. **Yes:** the window hands the proof to the vault before any chain read; the vault reads everything side by side.
  5. **(a)** Home finds a passkey's wallets by reading the chain per app that accepts passkeys; no directory row.
  6. The later backup is offered at most once every 7 days per browser, never on the sign-up's own run, "Don't ask
     again" from the second time.
  7. No app with a passkey but without Google in this piece; decided with piece 7's console switch.
  8. No device prompt without a click for now; revisited after the device round.
  9. **(a)** Home's passkey row gets "Remove this passkey", which opens the sign-in window for that one scope; the
     request goes through the app's route (`/v1/link/retire`) with a fresh Google or email sign-in for that scope.
     **This supersedes D1005 question 6 for Home's route:** "Home may not ask" now means Home's route may not ask
     (there is still no Home route that relays `retire_root`); D1005 says so too.
  Also confirmed: the backup at sign-up stays optional, and wallets whose only sign-in is a passkey are allowed (D964,
  D966).
- **Why.** Each recommendation's reason in section 6.12: fewest steps for a returning user and a guard against a
  second wallet by mistake (2); old SDKs unchanged (3); the window closes 0.2 to 0.4 s sooner (4); a backup that is
  active at once without a third prompt (1); a request from Home gets no more power than one app's window (9).
- **Rejected.** The other options in each row: dropping the sign-up backup (1 b), two chooser buttons or a sub-screen
  (2 b, c), passkeys for every SDK (3), a hashed directory row first (5 b), a request line in the window or only
  through support (9 b, c).
- Address impact: **none**.

Superseded by: D1042: question 9 (a) (Home's route may not ask; the sign-in window asks for it): Home has its own route, `POST /v1/home/link/retire`, for a backup sign-in to ask (the Tech Lead, 2026-12-11)
