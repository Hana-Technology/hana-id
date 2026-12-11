### D1038. A passkey wallet's backup added later, in the sign-in window (piece 6-4)
- Date 2026-12-11 · Status: **built in piece 6-4, for the Tech Lead's review on its PR** (not merged, not deployed); the Tech Lead decided items (8) and (9) on 2026-12-11; the sign-up step's backup is **not built** (its gate is open, below) and Passport Home's add is **not built** · Branch: `feat/passkey-6-4-backups` · Relates to D1028, D1027, D1030, D1031, D1034, D1035, D990, D881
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
  refusal (the network, a 5xx, an answer out of shape) is judged from the chain: the root's account on each
  provider, up to three reads 2 s apart; the new identity a waiting member everywhere is success (the pending
  banner), absent everywhere is the failure screen, anything else stops with `link_unknown`. No offer when a removal
  of the passkey waits; the window is told `login_timeout` when the vault's wait ends; a signing call waiting is
  checked again just before `/v1/link`.
- **Why.** D1028 question 6 and 6.3 E. The follow-up channel already carries every link proof and banner; the vault
  already checks passkey proofs and calls `/v1/link`. The device-bound flag (W14) is read from the authenticator
  data's BE bit of the sign-in answer.
- **Rejected / open.** Google at sign-up (item 9): Google ID tokens here are `openid`-only (D25: no email claim), so
  the window would have no Google account to show. **Open: the sign-up step's gate.** The contract has no mark for
  `signup_link` (D1030 added no layout, method or config field). The proposal: the v7 mark the API already reads for
  P5-b and removals (`get_config` lists `retire_delay_ms`), since `signup_link` (PR 347, `505ed089`) merged into
  `next` before any v7 contract was deployed, so every v7 build since carries it; its one gap is a v7 built from an
  older commit. The direct alternative is a `get_config` field (`signup_link: true`) in the same governed upgrade (a
  contract change, no layout change). The step is not built until the gate is chosen. Passport Home's
  "Ways to sign in" add: Home has no passkey sign-in or wallet discovery yet (6-6), `/v1/link` needs an app, and the
  email issuer needs one too; the route needs its own design (body, checks, which scopes) after 6-6.
- Address impact: **none**. No path, key or derivation input changes; no contract change.

Amends: D1034
