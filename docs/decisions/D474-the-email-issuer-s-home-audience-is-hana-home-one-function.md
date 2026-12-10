### D474. The email issuer's Home audience is `hana-home`; one function decides which clients make a Home identity
- Date 2026-11-09 · Status: decided while building, confirmed by the user 2026-11-09 · Built: `HOME_EMAIL_AUDIENCE`
  (`packages/core/src/home.ts`), `homeAudienceRoute` (`apps/api/src/home/identity.ts`) · For D463 and D468
- Decision: the audience of a Home identity's email token is the constant `hana-home`, meant to be on no scope. It isn't
  `email:`-prefixed, and the issuer's client-proof route mints only for `email:{scope}`. That alone is **not yet a
  guarantee** (H1's review, 2026-11-09): `propose_change`'s `AddClient` checks a client proof's provider, `aud` and nonce
  and nothing about the `aud`'s form (`registry.rs`), so once H10's route signs `hana-home` over a caller-supplied nonce,
  an owner could put `client_proof_nonce` in it for their own mailbox and register `("email", "hana-home")` on their
  scope. Today nothing signs `hana-home`, so nothing can register it. H6 or H10 must refuse that client (the build
  plan's H10); until then "on no scope" holds only because the route doesn't exist. H10's issuer route signs it and
  imports the constant; each env's tokens are already bound by `iss` and keys, so it needs no env-specific value.
  `homeAudienceRoute` is the single place that says which clients are accepted (shared Google in force, this audience,
  never a scope client). H6 adds the exit client (D468) there and in the `get_config` read, nothing else: the gate, the
  nonce, the header and the routes above it don't change.
- Options: an env-specific audience (no gain over `iss`); registering a real on-chain client for Home (it could then be
  claimed or removed through the registry, which spec item 14 avoids).
- Open for H6: whether Home signs in through the exit client instead of the first shared client, which would add a field to
  `/v1/home/config` (`sharedGoogleClientId` stays). Settled 2026-11-09: Home signs in through a dedicated exit client (D484).
- Note, 2026-11-09 (H6's security review): the email route is no longer by audience alone. `homeAudienceRoute` also requires
  `("email", "hana-home")` in force on the exit list (D494 point 5), so D483's emergency removal covers email. An older contract
  or an empty list refuses it, as they refuse Google's exit client.


Superseded by: `apps/api/src/home/identity.ts`: Only while `("email","hana-home")` is in force on the exit list (D494 point 5), so an emergency removal (D483) covers it; refused on an older contract or an empty list (was: D474: `homeAudienceRoute` accepts the email Home audience by audience alone, with no chain read)
Superseded by: `docs/contract-interface.md`: Guaranteed by H6's audience-shape rule at registration, propose and execute (D494; `registry.rs` `assert_client_shape`) (was: D474: `("email","hana-home")` is on no scope only because nothing signs it; H6 or H10 must refuse it)
