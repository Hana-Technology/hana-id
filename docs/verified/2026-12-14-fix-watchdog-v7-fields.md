# Verified on 2026-12-14: `fix/watchdog-v7-fields`

- `apps/watchdog/README.md`: the chain read (get_passkey_config isolated, pre-v6 as none, `passkey_config_unavailable`) and step 7 (the removal wait, passkey addresses and `pending_updater_keys` critical, the pre-upgrade and older-build snapshot rule, the one-run limit) against `src/near.ts`, `src/diff.ts` and their tests (not merged, not deployed)
- `docs/operations.md`: the `governance_change`, `passkey_config_unavailable` and `config_matured` runbook rows and the v7 upgrade's removal-wait step against `apps/watchdog/src/diff.ts` and `checks.ts` (not merged, not deployed)
- `docs/playbooks.md`: regenerated from `packages/playbooks` (governance-change fields, impact, `passkey_config_unavailable` and the removal-wait/passkey-address steps; config-matured summary)
- `docs/security.md`: the removal-wait and passkey-address invariant rows name the watchdog's alert, against `apps/watchdog/src/diff.ts` (not merged, not deployed)
- `docs/contract-interface.md`: the monitoring hand-off table's pending delays (`pending_retire_delay`) and passkey addresses row against `contracts/hana-signer/src/lib.rs` `get_config` and `passkeys.rs` `get_passkey_config`
