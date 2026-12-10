### D747. Licences: the Business Source License 1.1 for the repository, Apache-2.0 for three SDK packages
- Date 2026-11-11, decided 2026-11-13 · Status: **decided by the user 2026-11-13** ("let's proceed with BUSL", for the
  service, with Apache-2.0 for the SDK packages partners install, as recommended); **the licensor name and the
  parameters confirmed by the user 2026-11-13**; `@hana-id/core` stays BUSL-1.1 (decided 2026-11-13, below) · Built: `LICENSE`, `LICENSING.md`,
  `packages/web/LICENSE`, `packages/react/LICENSE`, `packages/sodax/LICENSE`, the `license` field in every
  `package.json` and `Cargo.toml`, `scripts/lib/pack-check.ts` (the `license`/`LICENSE` rule) and its test in
  `scripts/test/sdk-pack.test.ts`, `docs/operations.md` "Releasing the SDK packages", the partner guide's "After 0.4.1"
- Confirmed by the user 2026-11-13, with `@hana-id/core`: it stays under BUSL-1.1 (the user chose to keep the derivation, decoders and policy engine protected; it can be opened later, not closed again). The Apache-2.0 packages depend on it, so a partner's production use needs an agreement; test networks are covered by the Additional Use Grant.
- Decision: the root `LICENSE` is the Business Source License 1.1, its text as MariaDB publishes it (checked against
  SPDX's `BUSL-1.1`; only the parameters are ours). Licensor: Hana Tech Pty Ltd. Licensed Work: Journear Passport, the
  hana-id repository, every version, except the parts `LICENSING.md` lists. Additional Use Grant: production use on
  test networks whose tokens have no monetary value, but not with a network whose tokens have monetary value and not
  as a commercial hosted or managed service for third parties; it adds to the licence's own non-production use
  (testing, evaluation, development). Change Date 2030-11-14. Change License: Apache License, Version 2.0.
  `@hana-id/web`, `@hana-id/react` and `@hana-id/sodax` are Apache-2.0, each with the Apache text as its `LICENSE`.
  For `@hana-id/web` that covers what the npm package ships, its client (`LICENSING.md`); its vault and pages stay
  under BUSL. Every other `package.json` and every crate says `BUSL-1.1` (an SPDX id; `private`/`publish = false`, so
  no registry validates it; the contracts' wasm is byte-identical with the field).
- `@hana-id/core` (open, for the user): it is the shared library of both sides, and its tarball, with inlined sources,
  carries the key derivation, the CKD client, the approval decoders, the auto-approve policy engine, the Passport
  Home protocol and the identity layouts the vault, the pages and the API run. Making it Apache-2.0 would license that
  service code too, so the branch did not decide it. Until then it says `BUSL-1.1`, which is what its tarball carries
  anyway: pnpm copies the workspace root's `LICENSE` into a package with none. `@hana-id/web` depends on it, so a
  partner's production use needs this settled before the next SDK release.
- Partners: the 0.4.1 tarballs (D790) say `UNLICENSED` and ship no licence; the licences reach partners with the next
  release, 0.4.2 (the guide's "After 0.4.1"), not cut here.
- Why: a licence can be loosened later but not tightened for versions already out; BUSL keeps the hosted service from
  being resold while letting judges, partners and anyone else read, run and test everything on testnets, and it turns
  into Apache-2.0 on the Change Date. The SDK partners embed has to be usable in their production apps, hence
  Apache-2.0 (with its patent grant) for it. The event's Q-014 accepts any licence.
- Rejected: MIT or Apache-2.0 for everything (no protection for the service); an all-rights-reserved notice (partners
  couldn't ship the SDK); AGPL (unusual for an SDK partners embed). The options page, `docs/hackathon-license-draft.md`,
  is folded into this entry and `LICENSING.md`.
- Address impact: none.

