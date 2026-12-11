### D1038. A passkey wallet's backup added later, in the sign-in window (piece 6-4)
- Date 2026-12-11 · Status: **built in piece 6-4, for the Tech Lead's review on its PR** (not merged, not deployed); the sign-up step's backup and Passport Home's add are **not built, open for the Tech Lead** · Branch: `feat/passkey-6-4-backups` · Relates to D1028, D1027, D1030, D1031, D1034, D1035, D990, D881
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
- **Why.** D1028 question 6 and 6.3 E. The follow-up channel already carries every link proof and banner; the vault
  already checks passkey proofs and calls `/v1/link`. The device-bound flag (W14) is read from the authenticator
  data's BE bit of the sign-in answer.
- **Rejected / open.** The sign-up step's backup (D1034): D1034's 6-4 note asks the window to show the backup's email
  or Google account before it is sent, but Google ID tokens here are `openid`-only (D25: no email claim), so the
  window has no Google account to show; and the contract has no mark for `signup_link` (D1030 added no layout or
  method). Options for the Tech Lead: email-only at sign-up (the window shows the typed address); ask Google for the
  email scope for this one step; or treat the v7 mark (`retire_delay_ms` in `get_config`) as the gate. Passport Home's
  "Ways to sign in" add: Home has no passkey sign-in or wallet discovery yet (6-6), `/v1/link` needs an app, and the
  email issuer needs one too; the route needs its own design (body, checks, which scopes) after 6-6.
- Address impact: **none**. No path, key or derivation input changes; no contract change.
