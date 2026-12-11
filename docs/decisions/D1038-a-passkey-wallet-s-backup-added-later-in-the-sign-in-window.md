### D1038. A passkey wallet's backup added later, in the sign-in window (piece 6-4)
- Date 2026-12-11 · Status: **built in piece 6-4, for the Tech Lead's review on its PR** (not merged, not deployed); the Tech Lead decided items (8), (9), (11) and (12) on 2026-12-11; the sign-up step's backup is **built** (item 11) and Passport Home's add is **not built** · Branch: `feat/passkey-6-4-backups` · Relates to D1028, D1027, D1030, D1031, D1034, D1035, D990, D881
- **Decision.** (1) The vault drives the later backup over the follow-up channel. After a passkey sign-in with an
  ordinary proof, to a wallet already opened that has no member (active or waiting), with room for four more notices
  and no signing call of the page waiting for this sign-in, `leave` carries `backup: {deviceBound}` (the window
  stays) and the last word `done` carries the offer's proofs: Google's `link_new` nonce and, when the app has email,
  email's `link_new` commitment. (2) The window answers with the new sign-in's token (`as: 'proof'`); the vault judges
  it as a link's and refuses `has_wallet` / `already_linked` before anything is sent. (3) The vault then sends
  `prove` with provider `passkey` and purpose `link_account` (the commitment's two identity keys, epoch and salt, an
  end time 10 minutes on, the credential id); the window rebuilds the ordinary challenge from that commitment, this
  build's signer and the login's scope, asks for this credential only, and relays the answer; the vault checks it as
  the wallet's own passkey under that nonce (`checkPasskeyAnswer`) and sends `POST /v1/link` with it as
  `accountJwt` (P5-b). (4) The last word is the pending banner; the window shows W18. (5) The offer is shown at most
  once every 7 days per browser (`localStorage` `hana.bk`: time, count, never), "Don't ask again" from the second
  showing; "Not now" at `leave` leaves as before, at `done` answers `keep`. (6) `/login/email` may ask for a passkey
  (`Permissions-Policy: publickey-credentials-get=(self), publickey-credentials-create=()`), never make one.
  (7) A member's notice and banners name a passkey as "a passkey" (`memberKindWords`, `providerName`).
  (8) **The Tech Lead's decision, 2026-12-11:** for the later backup, Google's own account chooser
  (`prompt=select_account`, no `login_hint`) counts as showing the Google account to the person before the link is
  sent (D1034 item 8's requirement, for this path). (9) **The Tech Lead's decision, 2026-12-11:** the backup at
  sign-up offers **email only** (the person types the address, so it is shown); Google stays available through the
  later backup, with its 24-hour wait. (10) From the security review of PR 358: a `/v1/link` that fails with no
  refusal (the network, a timeout, a 5xx, an answer out of shape, `409 link_in_flight`) is judged from the chain:
  the root's account on both providers, up to three reads 2 s apart; the new identity a waiting member everywhere is
  success (the pending banner); anything else, absent included (a timed-out call may still land) and an env with no
  second provider, stops with `link_unknown` (the re-review of c026243d). No offer when a removal
  of the passkey waits; the window is told `login_timeout` when the vault's wait ends; a signing call waiting is
  checked again just before `/v1/link`. (11) **The Tech Lead's decision, 2026-12-11: the sign-up step's gate is the
  v7 mark.** The vault reads `get_config` on both NEAR providers at the start of a sign-in that offers a passkey and
  email; only if both list a positive `retire_delay_ms` (and the read finished before the window's hello) does
  auth-params carry `signupBackup: true`. One provider, a failure, a disagreement or a late read: no offer (fail
  closed). The assumption that every v7 build has `signup_link` is pinned by the contract test
  `the_v7_mark_the_window_gates_on_comes_with_signup_link` (`contracts/hana-signer/src/tests/email/passkeys/signup.rs`):
  it fails if a build lists `retire_delay_ms` and refuses a sign-up's `link_jwt`. The step itself (6.3 D, email
  only): between Create and Continue the window shows W12 with W13/W14, "Continue with email" and "Not now" (W15);
  email is the code step on `/login/email` for the `signup_backup` commitment (the sign-up's session and the
  passkey's identity key), then "Backup added." (W17) with W10 and Continue (W11), whose registering answer carries
  the token as `backup`. The vault takes it only where it offered it, only beside a registering answer, only as an
  email token for that session's and passkey's `signup_backup` nonce, of an address with no wallet in no account;
  it sends it as the passkey login's `linkJwt`, under the session key's signature. A refusal is a `passkey_check`
  `backup_refused` with its code: the window shows the offer again (W19 for `has_wallet` / `already_linked`, else the
  code), and its next registering answer, with another backup or none, answers that notice. Cancel on the email step
  skips the backup, not the sign-up; an address that opens a Google-made wallet (W19) or an issuer refusal that ends
  an email sign-in (its code) stays on the address screen there, so the sign-up never ends from the email step. (12) **The Tech Lead's line, 2026-12-11:** `link_unknown` shows "We couldn't
  tell if the backup was added." (`BACKUP_TEXT.unknown`), with its support code.
- **Why.** D1028 question 6 and 6.3 E. The follow-up channel already carries every link proof and banner; the vault
  already checks passkey proofs and calls `/v1/link`. The device-bound flag (W14) is read from the authenticator
  data's BE bit of the sign-in answer.
- **Rejected / open.** Google at sign-up (item 9): Google ID tokens here are `openid`-only (D25: no email claim), so
  the window would have no Google account to show. The sign-up step's gate (item 11): the contract has no mark of
  its own for `signup_link` (D1030 added no layout, method or config field); the v7 mark is the one the API already
  reads for P5-b and removals, and `signup_link` (PR 347, `505ed089`) merged into `next` before any v7 contract was
  deployed. Its one gap, a v7 built from an older commit, is what the pinning test guards. Rejected for now: a
  `get_config` field (`signup_link: true`), a contract change for the same answer. Passport Home's
  "Ways to sign in" add: Home has no passkey sign-in or wallet discovery yet (6-6), `/v1/link` needs an app, and the
  email issuer needs one too; the route needs its own design (body, checks, which scopes) after 6-6.
- Address impact: **none**. No path, key or derivation input changes; no contract change.

Amends: D1034
