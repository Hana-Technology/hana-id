# Verified on 2026-12-14: `feat/passkey-link-piece5`

- `envs/README.md`: the `passkey` block also needs `emailIssuer` (D1062), checked against `packages/env/src/schema.ts` `passkeyEmailIssuerProblem` and `passkey.test.ts` (not merged, not deployed)
- `docs/security.md`: "A backup opens the passkey wallet" names the manifest rule; the Keep table of the linking design's section 6 under "Removing a passkey in the sign-in window", checked against `contracts/hana-signer/src/retire.rs` (`cancel_retire_root` by the root or any active member) and `links.rs` (`unlink_identity`, `acting_root`) (not merged, not deployed)
- `docs/operations.md`: "Passkey brakes" names the `emailIssuer` rule; "Removing a passkey: the API's part" gains the move-the-money limit, checked against the schema and the playbook (not merged, not deployed)
- `docs/playbooks.md`: `passkey-removal-disputed` gains the step "If the removal keeps being stopped", regenerated from `packages/playbooks/src/incidents.ts` (not merged, not deployed)
- `docs/architecture.md`: "The manifest's switch" names the `emailIssuer` rule, checked against `packages/env/src/schema.ts` (not merged, not deployed)
- `docs/passkey-spec.md`: a dated as-built note under D1045's open points (D1062) (not merged, not deployed)
