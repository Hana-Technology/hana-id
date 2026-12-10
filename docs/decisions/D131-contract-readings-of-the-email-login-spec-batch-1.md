### D131. Contract readings of the email login spec (batch 1)
- Date 2026-10-30 · Status: confirmed by the user (2026-11-02), every reading; in contract v3 on develop, not deployed · Source: build of
  `docs/email-login-spec.md` "Contract changes", "Sessions", "Link methods"
- Decision:
  - `mark_self_issued` refuses an issuer that already has keys, active or pending (`Issuer already has keys`), and a
    second call (`Issuer is already self-issued`), so it can never reset an upgraded policy.
  - The updater key ("self") can't propose **any** key change of a self-issued issuer, removals included.
  - One RSA modulus is registered once per self-issued issuer, whatever its kid, exponent or signer (`Key is already
    registered`), including keys a future `migrate` installs: one stolen key never counts as two signers.
  - A self-issued key change waits `max(the usual rule, now + governance_delay_ms)`.
  - JWS JSON is parsed strictly: no flattened form, no unprotected `header`, no `crit`, no duplicate members; every
    signature must verify and every kid must be a counting signer's active key (an unknown extra signature fails the
    token rather than being ignored).
  - Case A (Google joining an email wallet) must carry `link_immediate = true` (`This link must be immediate`): a
    delayed case A would have to open the Google identity's own path, a second wallet.
  - `cancel_link` doesn't mark the pair `unlinked` (the spec names unlink only; confirmed by the user, D132); lazy activation of a pending member
    doesn't bump the epoch; an account record is never deleted (its epoch must not restart).
  - `get_account` also returns `unlinked` (hex keys), so the issuer can apply "an unlinked pair is not a match".
  - The panic for an unlisted kid stays today's `Unknown signing key` (the spec writes `Unknown key`); a
    `link_immediate` without `link_jwt` panics `link_immediate needs a link_jwt`; unlinking by another member panics
    `Only the root or the member itself can unlink`.
  - `migrate_v1` stays (now v1 → v3) until the sandbox suite moves to v2 → v3 (build-plan batch 2).
- Why: each is the stricter of the readings the spec allows, or fills a gap without a product choice.
- Rejected: the looser readings (accepting a delayed case A, ignoring unknown extra signatures, letting the updater
  propose email key removals).

