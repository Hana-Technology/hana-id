### D210. The identity JWKS check: pins in the watchdog's config, an outside probe, alerts only; detection, not prevention
- Date 2026-11-02 (amended the same day after the step 8 review: H1, H2, M2, L1, L2) · Status: **confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code)**; built
  (`packages/jwks/src/identity.ts`, `apps/watchdog/src/identity.ts`, `run.ts` `identityJwks`,
  `scripts/lib/identity-probe.ts`, `.github/workflows/identity-probe.yml`) · Source: spec "JWKS and discovery" ("the
  watchdog fetches the JWKS every run and raises a critical alert for any key whose thumbprint isn't in its pinned
  list"), D127 Q13, D86, D190
- Decision: the manifest's `watchdog.pinnedIdentityKeys` (RFC 7638 thumbprints of the P-256 keys, which are also their
  kids; 1–8) is passed by `watchdog gen` as `IDENTITY_PINS`, with `identityToken.iss` as `IDENTITY_ISS`. Each run, after
  the run is recorded and its lock released (the advisory phase, as the email JWKS: Hana's API is a party the watchdog
  must survive), it reads `{iss}/jwks.json` and `{iss}/.well-known/openid-configuration`, no cache, `redirect:
  'manual'`, 10 s timeout, body capped at 64 KB. It runs without a chain read (it needs none). The rules are one module,
  `@hana-id/jwks/identity`, shared with the outside probe. Each object entry is judged by its key material, never by
  its kid, whatever the other entries are. Findings and severities:
  - a published key whose thumbprint isn't pinned, that isn't a P-256 key with 32-byte coordinates, or that has any
    member beyond `kty crv x y kid use alg` (D214): critical `identity_key_unpinned` (`reason` `not_pinned`,
    `not_p256`, `extra_members`, `pins_unreadable`);
  - any private member (`d`, `p`, `q`, `dp`, `dq`, `qi`, `oth`, `k`) on any entry: critical
    `identity_private_key_published` (the member names are stored, never the values);
  - the discovery document's `issuer` or `jwks_uri` wrong (D213): critical `identity_discovery_mismatch`;
  - an answer that can't be judged as published, **critical at once**: a redirect (3xx, never followed), a 200 over the
    cap, a body that isn't JSON, duplicate members (D214), or the wrong shape (not an object, no `keys` array, a
    non-object entry): `identity_jwks_unreadable:<document>:answer:<reason>`. Padding or malformed content never
    downgrades a finding to a warning, and the object entries beside a malformed one are still judged;
  - a network error or any other status, 3 runs in a row: critical `identity_jwks_unreadable:<document>:sustained`
    (one counter per document): a failure only the watchdog gets is a way to hide a key from it. A failed read resolves
    nothing it would have judged;
  - a pinned key not published under its thumbprint as kid with public members only: warning `identity_key_missing`
    (`not_published`, `kid_differs`, `not_clean`).
  **No pause, ever:** the chain isn't involved. The contract never holds or accepts an identity key; partners verify
  identity tokens, so pausing would stop every login without stopping a forged token. Absent pins mean nothing is
  pinned (as D190): every published key is unpinned; unreadable pins page `pins_invalid:identity` and read as nothing
  pinned; pins without `IDENTITY_ISS` page `pins_invalid:identity_no_iss` (L2). An env without `identityToken` skips
  the check, and a skipped check resolves nothing.
  **What it catches, and the residual (H1):** an attacker who serves the same JWKS to everyone. Whoever controls Hana's
  Cloudflare account can recognise the watchdog's fetches (they leave from Cloudflare's network, through the
  watchdog's own Worker) and serve them a clean JWKS while partners get another, or publish a key between two runs
  (5 min) and remove it again. So the watchdog is detection against a non-cloaking attacker only. The **outside
  probe** narrows the cloaking: a scheduled GitHub Actions workflow (every 15 min, hourly since D382, every 3 hours since D383, turned off on testnet since D387, standard actions pinned by commit,
  no secrets) runs `scripts/identity-probe.ts` from GitHub's network with jose's User-Agent and Accept and no
  `CF-Worker` header, applies the same rules against every non-`local*` env's `watchdog.pinnedIdentityKeys` in the
  repo, and fails on any finding (GitHub emails the failure). Values from Hana's answers reach the Actions log only
  JSON-quoted, escaped to printable ASCII (`%` included) and cut, and no line can start with `::` (no workflow
  command injection). It doesn't close it either: an attacker can single out
  partners' addresses, or time the key. **Partner-side thumbprint pinning is the recommended default for anything of
  value** (`docs/integration.md`, the example verifier's `HANA_IDENTITY_PINS`): it is the only defence that doesn't
  depend on Hana noticing.
- Why: the JWKS is served by Hana's Cloudflare account, the one party this check must not trust; pins in the
  watchdog's own config change only with a redeploy on the watchdog's account. Judging by material catches a pinned
  kid placed over an attacker's key, which is what `jose` would then select.
- Rejected: pausing on an unpinned key (no effect on partners, stops every user); trusting the kid; a warning for an
  unpinned key (the spec says critical); a warning for an unreadable answer or a sustained failure (the first draft:
  padding or a selective failure would downgrade a forged key to a warning); following redirects; reading the JWKS
  before the protective work; probe secrets or a paid monitor (the probe needs neither).


Superseded by: `.github/workflows/identity-probe.yml`: Hourly, at minute 17 (D382) (was: The outside identity-JWKS probe runs every 15 min (D210))
