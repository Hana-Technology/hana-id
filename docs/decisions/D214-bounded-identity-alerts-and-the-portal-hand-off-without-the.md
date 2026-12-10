### D214. Bounded identity alerts, and the portal hand-off without the portal
- Date 2026-11-02 · Status: **confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code)**; built (`run.ts`, `checks.ts`, `status.ts`, `@hana-id/playbooks`) · Source:
  spec step 8 ("portal rendering (D83)"), D83, D126
- Decision: an unpinned or private set is one condition keyed by a hash of what was found (a new key is a new page;
  the old set resolves), listing at most 20 entries; kids and URLs from Hana's answers are cut to 256 characters and
  shown through `ident` in titles. A published entry may have only `kty crv x y kid use alg`; anything else (an
  `x5u`, `jku`, private members) makes it unpinned, and a member twice in one object anywhere in either document is
  critical (`duplicate_members`): `JSON.parse` keeps the last, other parsers the first, so two readers could see two
  keys (review L1). Three playbooks: `identity-jwks-forged` (critical: unpinned, private, discovery, unreadable),
  `identity-jwks-degraded` (warning: missing), `identity-key-on-chain`. `/status` gains `identity`
  (`{iss, jwks_url, discovery_url, pinned, jwks, discovery}`: the pins and the last good reads, each key judged, public
  members only). The checks `identity_on_chain` and `identity_jwks` and the six kinds (`identity_key_unpinned`,
  `identity_private_key_published`, `identity_discovery_mismatch`, `identity_jwks_unreadable`, `identity_key_missing`,
  `identity_key_on_chain`) are in `CHECK_IDS` /
  `ALERT_KINDS` for the portal's registry test; the portal's "Security & monitoring" view isn't built yet (batch C),
  so step 8's "portal rendering" is that hand-off, rendered when the portal is.
- Why: a JWKS of a few hundred junk keys (64 KB) must not become hundreds of pages, and a stored alert must never hold a
  private value.
- Rejected: one alert per published key (page flood); one fixed condition per kind (a second forged key while the
  first is open would raise nothing new).

