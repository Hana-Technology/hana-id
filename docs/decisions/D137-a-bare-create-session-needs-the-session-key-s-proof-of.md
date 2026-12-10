### D137. A bare create_session needs the session key's proof of possession; linked logins never recover unlinked
- Date 2026-10-30 · Status: built (`feat/email-login-1-r2`), from the second review (N1) and the automated review of
  its first form · Source: review of e225d2e
- Decision:
  - `create_session` takes `signature`: Ed25519 by the session key over `session_message(0, "hana-id-create-v1:" ‖
    sha256(session nonce preimage))`. Only the key holder can open a session, and the proof is bound to that call's
    parameters (signer, scope, key, expiry, key_index, max_uses, salt), so a proof seen in one transaction can't open
    the key with any other parameters. Counter 0 is never accepted by `derive_key` or `revoke_session`, and the domain
    differs from every other signed payload. `create_session_and_derive` is unchanged (its counter-1 signature already
    proves possession).
  - Recovery rule for the vault (batch 8): a session it meant to carry a link is never derived on with the plain
    payload; on `Session key already in use` (or any failure after publishing) it revokes that session and restarts
    with a fresh session key, Google token and link token.
- Why: a front-runner could copy the Google token of a published case-A linked login into a bare `create_session`
  with the same session key and no link. The user's call then failed `Session key already in use`, and the documented
  recovery (derive with counter `used + 1`, plain payload) derived the Google identity's own path, splitting the person
  into two wallets (D122). A constant proof (the first form of this fix) would still have been replayable for that key
  with other parameters.
- Interface: the one change to an existing method. The API's split-path relay, `packages/web`'s split path and the
  smoke page's direct flow must send `signature` before the v3 upgrade lands (v2 ignores the extra field); batch 6.
  No path, CKD request or derivation changes.
- Built in batch 6 (`feat/email-login-6`): the API requires and verifies `signature` on `/v1/sessions` and relays it;
  the vault's split path and the smoke page sign it (`@hana-id/core` `signCreate`); the sandbox test
  `v2_ignores_the_create_session_proof_that_v3_requires` proves v2 ignores it (D234).
- Rejected: relying on the vault rule alone (the contract can make the bad recovery impossible to set up).

