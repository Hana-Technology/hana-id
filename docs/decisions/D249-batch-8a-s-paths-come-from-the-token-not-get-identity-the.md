### D249. Batch 8a's paths come from the token, not `get_identity`; the popup's storage
- Date 2026-11-02 · Status: retired by the user 2026-11-09 (replaced: The path now comes from on-chain get_identity, confirmed on two providers (D263); only the popup storage rules survive, with D256's follow-up key added) · Source: build plan batch 7 ("compute the path from `get_identity`"), batch 8;
  spec "Codes, attempts, expiry, replay" (`challengeId` in `sessionStorage`), D198 (device tickets)
- Decision:
  - Batch 7 isn't built. The vault fixes `{scope}#{provider}#{sub}#0` from the token it verified (`loginPath`; Google
    byte for byte as before, golden test), the record check accepts `#google#` and `#email#` paths of its scope, and
    the export window keeps `#google#`. Batch 8a creates no link (the vault never sends `linkJwt`), but links can still
    exist on chain: an explicit `/v1/link` relay, or a link made by another client of the scope. For a linked identity
    the computed path is not the session's (its root's): the vault refuses on its own checks, never derives another
    key. A re-synced session whose path isn't the computed one is `derive_failed`, a CKD answer for the root's path
    fails the pairing check (both tested in `packages/web/test/vault/email-login.test.ts`), and D136 refuses derivation
    on a linked identity's own path. So a linked user can't log in through 8a's web until `get_identity` resolution
    (batch 7/8b), which must come before any app enables linking.
  - `/login` → `/login/email` hands over the public login facts in `sessionStorage` (`hana.email.<relayId>`, 10 min:
    app, parent origin, the session commitment, the Google client for case B, the `challengeId` once started, and the
    partner's `emailHint` only until /login/email loads, which drops it from storage and keeps it in memory; never
    the relay key, a typed address, a code or a token). Device tickets go to `localStorage` on `authOrigin`, keyed by
    `sha256(trimmed lowercased address)` (not the issuer's full normalization: a key that misses only means no ticket
    is sent; the issuer checks the exact address), at most 5, 30 days.
  - Case B (`verify` says the address belongs to a Google wallet here) would continue as a plain Google login on the
    same relay slot, with no `linkTicket`. It can't happen in 8a: the issuer learns hints only from google-match, which
    8a doesn't call, so nothing writes `email_hints` (see D248: email identities opened in 8a stay separate wallets).
    The screen is built and unit-tested for 8b.
- Rejected: building `get_identity` resolution now (not needed while no links exist, and batch 6 is still in review).
- **Superseded by batch 7/8b (2026-11-03, `feat/email-login-8b`):** the vault and the export window resolve the path
  through `get_identity` (`packages/core/src/links.ts` `pathIdentity`); the "path from the token" shortcut is gone.
  The popup's storage rules stand, with the follow-up key added beside the relay key (D256).


Superseded by: `docs/architecture.md` "Automatic linking", "Key export": The path from `get_identity` (batch 7); email export over the export window's own session (D258); D248's limit lifted where Google logins write hints (was: Batch 8a: the vault fixes the path from the token (D249); no key export for email wallets (D246); email for demo scopes only (D248))
