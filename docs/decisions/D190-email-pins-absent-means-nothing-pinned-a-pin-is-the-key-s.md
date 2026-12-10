### D190. Email pins: absent means nothing pinned; a pin is the key's thumbprint, its kid and its signer
- Date 2026-11-02 · Status: confirmed by the user (2026-11-02); built (`feat/email-login-5`,
  `apps/watchdog/src/pins.ts`, `run.ts`), deployed on sandbox-dev 2026-11-02 (no pins yet) · Source: build of `docs/email-login-spec.md` "Watchdog"
- Decision:
  - The manifest's `watchdog.pinnedIssuerKeys.email` absent (sandbox-dev today, until batch 4 creates the key) means
    **nothing is pinned**, not "unchecked": a pending email Add is cancelled (`forged_key_change`, reason
    `not_pinned`), an active email key pauses (`forged_active_key`), and an email issuer or signer policy on chain is a
    critical `signer_policy_mismatch` (alert only while no key is active). A malformed `EMAIL_PINS` var is read the
    same way (and named in the `config` check). So the pins must be deployed before the owner posts the first email
    key, as batch 6 orders it.
  - A key is pinned when the RFC 7638 thumbprint of its on-chain `n`/`e` is listed for **its** signer (the pending
    change's `signer`; for an active key, the signer `get_self_issued` lists it under; an active key no signer lists,
    e.g. a dropped signer's, may be pinned under any signer) **and** its kid equals that thumbprint (Hana's issuer
    names keys so). Otherwise reasons `not_pinned`, `other_signer`, `kid_not_thumbprint`, `no_signer` (a pending Add
    without a signer: the email issuer isn't self-issued).
  - A pending pinned Add, and any pending email removal (owner only, DoS only), raise the info
    `self_issued_key_change` and nothing is called: the watchdog never confirms an email key (the contract refuses).
  - The pins are configuration, not history: unlike Google's first-run baseline, an unpinned active email key pauses
    at the first run too. As for Google (D82, D126), the pause also deletes every updater key.
  - Hana's published email JWKS (`jwksUrl`, default `{apiUrl}/v1/email/jwks.json`) is compared with the pins and the
    active email keys, warning `email_jwks_mismatch` only; a failed fetch warns after 3 runs and only while an email
    key is active (the issuer may not be deployed before that).
  - A v2 contract (no `get_self_issued`, `get_issuer("email")` null) reads as "no email issuer": no alert, pins or not.
  - Fail closed (review L1, L4): on-chain material that can't be hashed is `bad_material` (never judged by its kid); a
    malformed `EMAIL_PINS` raises the critical `pins_invalid` (check `config`) and the email key alerts it causes carry
    reason `pins_unreadable`, so the page names the config rather than a forgery.
  - Order (review H1, re-review): Hana's email JWKS is read after every protective step, the first alert delivery,
    the heartbeat, the run record and the lock release, guarded, with its body capped (64 KB); every body is capped:
    Google's JWKS and every RPC answer (4 MB). (The link scan that also ran there is gone with D200: link caps are a
    chain view, judged in the protective phase.)
    Hana's API is a party the watchdog must survive (D86): a huge or hostile body is a failed fetch.
  - `scripts/pin.ts` (`pnpm --filter @hana-id/watchdog pin <public key>`) prints a public key's pin with the same
    function the Worker uses, so batch 4's kid and the manifest's pin can't disagree.
- Why: the pins are the only truth for self-issued keys (no outside JWKS vouches for them); treating "no pins" as
  "skip the check" would let an owner post an email key unchecked on any env that forgot the block. A kid other than
  the thumbprint, or a key pinned for one signer posted for another, isn't what Hana's issuer produces.
- Rejected: absent pins = alert only (the old `unverifiable_key_change`); matching pins by kid alone (the kid is
  chosen by whoever posts the key).

