### D735. Who may call: the app gate only (the SDK from the partner's page), for a directory-listed account (proposed)
- Date 2026-11-11 · Status: as D730 · Built: `relay.ts` (`knownAccount`, `nearDirectory`; the session proof's
  `nearRelayPayload` / `provenUser` were removed after the re-review of 8b6fbdf5)
- Decision: the core build's SDK (`hana.near.relay`, `hana.near.activate`) calls both routes from the partner's page
  with the publishable key and no session credential, so both take the app gate (`appGate` kinds `near` and
  `near-activate`: an origin in force for the app, or the vault; their own per-IP windows) and require nothing more.
  Bodies: relay `{network?, signedDelegateAction}`, activate `{accountId, network?}`. The spend is bounded by the
  policy (D732), the limits and the budget (D736). A body may add the vault's session proof (the session key signs
  `identityMessage` with payload `"near-relay" ‖ borsh(network) ‖ sha256(signed delegate bytes)`, activate
  `"near-activate" ‖ borsh(network) ‖ borsh(accountId)`; within 60 s, the session live in the app's scope, once); when
  present it is checked and the request counts per user. Open (security.md (s)): anyone with a publishable key can use
  the relay within the limits; before mainnet the vault sends the proof and the routes require it, then the wallet
  directory's NEAR record binds `sender_id` to the user.
- Amended the same day after the security review: with `near.relay.requireKnownAccount` (default true) both routes
  act only for a NEAR account the wallet directory holds for a user of the app's scope (the `feat/near-directory`
  build records it at login, signed by the NEAR key), through one seam, `nearAccountKnown`; an unknown account is
  `409 near_account_unrecorded` (activate: `retryable`, `retry-after: 2`, since the record can lag the login); per-user
  limits key on the directory's user. `false` is testnet only (the schema); sandbox-dev runs `true` (the directory build is
  merged into this branch; the seam calls its `nearAccountUser`). The session proof was later removed (below).
- Rejected for this round: requiring the session proof (the SDK built in parallel calls from the partner page, D720–D729);
  a wallet proof by the NEAR key over the session key (any key the caller holds can sign it, so it proves nothing more).
- Address impact: none.

