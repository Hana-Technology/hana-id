### D173. Identity signing configuration: `activeKid` in the manifest, `iss` under the API
- Date 2026-10-30 · Status: in force; the global ceiling amended by D176, the standby slot by D177 · Was on `feat/identity-token-1` (`packages/env/src/identity.ts`,
  `apps/api/scripts/gen-wrangler.ts`, `scripts/lib/identity-key.ts`) · Source: build step 2; the spec's "Manifest"
- Decision: the Worker-secret signer is `{kind: "worker-secret", activeKid}`: the API signs with whichever of
  `IDENTITY_SIGNING_KEY` / `IDENTITY_SIGNING_KEY_STANDBY` has that RFC 7638 thumbprint, so the rotation playbook's
  "switch to the standby" is a manifest change and a deploy. The schema requires every `publicKeys` kid to be its
  key's thumbprint, refuses any private member, requires the signer's kids in the list and refuses a Worker-secret
  signer off testnet; `identityToken.iss` must be `{apiUrl}/v1/identity` until the production hostname exists (D127
  Q14). `gen` refuses the `aws-kms` shape until build step 7 and, with `--dev-vars`, signing keys the manifest
  doesn't publish. The API verifies each signature with the published key before answering, and serves the JWKS from
  the manifest's list alone. The global hourly ceiling is 100 000 mints (var `IDENTITY_GLOBAL_HOURLY_MAX` overrides).
- Why: the standby switch must not need a secret upload in an incident, and a secret that doesn't match the published
  key must never produce a token.

