# Verified on 2026-12-10: `fix/approval-window-closes-early`

- `docs/architecture.md`: the sponsored action's "Prepare" row: the vault waits for the session's share before the first API call, checked against `packages/web/src/vault/vault.ts` `sendSponsored`, `packages/web/test/vault/evm-sponsor.test.ts` and `apps/e2e/tests/demo-gas-free.spec.ts` (not merged, not deployed)
