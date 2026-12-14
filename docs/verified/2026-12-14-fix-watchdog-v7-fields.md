# Verified on 2026-12-14: `fix/watchdog-v7-fields`

- `apps/watchdog/README.md`: the chain read (get_passkey_config, pre-v6 as none) and step 7 (the removal wait and passkey addresses critical, the pre-upgrade baseline rule) against `src/near.ts`, `src/diff.ts` and their tests (not merged, not deployed)
- `docs/operations.md`: the `governance_change` and `config_matured` runbook rows and the v7 upgrade's removal-wait step against `apps/watchdog/src/diff.ts` and `checks.ts` (not merged, not deployed)
- `docs/playbooks.md`: regenerated from `packages/playbooks` (governance-change fields, impact and the removal-wait/passkey-address step; config-matured summary)
- `docs/security.md`: the removal-wait and passkey-address invariant rows name the watchdog's alert, against `apps/watchdog/src/diff.ts` (not merged, not deployed)
- `docs/contract-interface.md`: the monitoring hand-off table's pending delays (`pending_retire_delay`) and passkey addresses row against `contracts/hana-signer/src/lib.rs` `get_config` and `passkeys.rs` `get_passkey_config`
