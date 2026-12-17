### D1148. Demo shows early addresses in the Signed-in pill, for every login method and chain
- Date 2026-12-17 · Status: **accepted** (the Tech Lead, 2026-12-17, in chat) · Branch: `feat/demo-early-address-pill`
- **Decision.**
  1. As soon as a sign-in's early (unconfirmed) addresses reach the demo page (`unconfirmedAddresses`), the header's
     *Signed in* pill shows the EVM address in its usual short form followed by ` · loading`, exactly
     `0x3Ab7…a5fd · loading` (the SDK's `display`; never the whole address). When the confirmed addresses arrive the
     mark goes and the confirmed address shows. If they differ the confirmed one wins; the existing discard path
     (`unconfirmedAddressesEnd: discard`, the vault's `early-addresses-discarded` report, `wallet_check_failed` on a
     mismatch the page was sent) is unchanged. The pill shows the EVM chain, as before; the list under it still shows
     every early chain, marked "(still loading)".
  2. A standing rule from now on: the same for every login method (Google, email, passkey) and every chain the early
     path carries. Checked 2026-12-17: the vault's early part (`packages/web/src/vault/early-signin.ts`, started from
     `login.ts` for a token sign-in, Google or email, and for a passkey sign-in) and the SDK's events take no login
     method; the one exception is by design (D1088: no early part while a removal of that passkey waits). The early
     chains are Stellar, EVM and NEAR (`EARLY_CHAINS`, `FINGERPRINT_CHAINS`). Solana and Sui have no wallet record and
     no early address: adding them means new record chains in the contract and API, not a demo change, so it is left
     for a later decision.
  3. The demo's *Copy diagnostics* gets `earlyShownMs` in each login's record: ms from the click to the page
     receiving the early addresses (the moment the pill shows them), or null. A time only: no address, token or key.
- **Why.** The early addresses sat in the list under the pill, hidden until it was clicked, and the pill itself waited
  for the confirmed addresses, so a timed run on sandbox-dev (2026-12-17) showed nothing early even when the page had
  them. The pill is where the eye is. The diagnostics field lets a timed run prove what the page showed and when.
- **Rejected.** Showing early addresses only in the list (today's, invisible without a click); other wording for the
  mark (only ` · loading` is new); a pill per chain (the pill keeps the one chain it shows today).
- Address impact: **none**.

Amends: D1088
