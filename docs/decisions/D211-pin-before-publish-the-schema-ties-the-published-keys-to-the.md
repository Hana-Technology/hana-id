### D211. Pin before publish: the schema ties the published keys to the pins; identity-key writes both
- Date 2026-11-02 · Status: **confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code)**; built (`packages/env/src/schema.ts` `watchdogRules`,
  `scripts/lib/identity-key.ts` `withIdentityPins`) · Source: spec "Rotation playbook" step 1 ("add its thumbprint to
  the watchdog pins (operator redeploy)") and step 4 ("remove the old key from the JWKS and the pins")
- Decision: when a manifest has both `watchdog` and `identityToken`, every `identityToken.publicKeys` kid must be in
  `watchdog.pinnedIdentityKeys` (extra pins are allowed: a key pinned ahead warns `identity_key_missing` until
  published). `identity-key init` and `next` pin the new keys in the same manifest change, pins first; `retire` unpins
  the key it unpublishes, after removing it; `switch` changes no pin (the published set is the same). Deploy order:
  after `init` or `next`, the watchdog first (on its own account), then the API; after `retire`, the API first, then
  the watchdog. The wrong order is caught, not silent: a key published before its pin is deployed pages
  `identity_key_unpinned` until the watchdog deploy; a retired key unpinned before the API deploy pages the same.
  sandbox-dev pins its two published keys (active `17xAVaTf…`, standby `_MjNZC3l…`). `identity-key` rewrites only the
  `pinnedIdentityKeys` line of the manifest (review L3), and `init` and `next` validate the new manifest text before
  writing any key file (L4), so a manifest that can't take the key leaves no orphan key behind.
- Why: the operator can't forget the pin (the manifest won't validate, and `identity-key` writes it), and a retired key
  is never left pinned: a key that leaked can't be republished by whoever holds Hana's Cloudflare account without a
  page.
- Rejected: pins edited by hand (forgotten in a hurry, e.g. a compromise rotation); keeping a retired key pinned until
  someone removes it; a separate pins file outside the manifest (the email pins live in the manifest too).

