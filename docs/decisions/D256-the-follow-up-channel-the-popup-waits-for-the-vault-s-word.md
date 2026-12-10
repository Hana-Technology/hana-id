### D256. The follow-up channel: the popup waits for the vault's word through relay slots; the vault may write them; `verify` answers the case-B `sub`
- Date 2026-11-03 · Status: confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code); built (`packages/core/src/links.ts` `followSlot`, `relay.ts` `FollowNotice`,
  `vault/login.ts` `FollowChannel`, `auth/email-page.ts` follow-up mode, `apps/api/src/login-relay.ts` WRITERS,
  `apps/email-issuer/src/handlers.ts` `verify`) · Source: spec "Popup flow" (case A's "Link and continue" after the
  vault's google-match; banners in "every Hana popup"), D139 ("the `sub` of the address verified there (the issuer's
  `verify` answer)")
- Decision:
  - Google's pages sever `window.opener` (COOP), so the vault can't post to the popup after Google, yet case A's
    screen needs google-match's answer, which only the vault may ask for (D199's CORS, and the task's "from the vault
    only"). So a login of an app with email carries `followKey` (32 random bytes) in auth-params; slot `n` (1..12) has
    read key `HMAC-SHA256(followKey, "hana-id/relay-follow/v1" ‖ u8 n)` and id `b64url(sha256(read key))`; values are
    AES-GCM under `relayKey` with the slot's AAD. The vault writes notices in even slots, the popup answers notice `n`
    in `n + 1`, slot 1 is the access token. The API's login relay takes writes from `vaultOrigin` too (one write per
    slot as before). The popup stays open until the vault's last word (`done`, with banners or none; `stop`).
  - The email step needs the address's `sub` for D139, and the popup can't compute it (`K_sub`): the issuer's
    case-B `verify` answers `sub` beside `linkTicket` (a pseudonym already public once linked; only after a correct
    code; never the address).
- Why: one mechanism serves case A's screens, the banners, the proofs of `linkAccount` and the access token, with the
  relay's existing guarantees (end-to-end encryption, single use, nothing logged).
- Rejected: google-match from the popup (breaks D199's vault-only CORS and the "vault only" rule); a separate
  Durable Object kind (more surface for the same property); deriving the slot keys from `relayKey` (one key, two
  algorithms).

