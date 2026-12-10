# Verified on 2026-12-10: `fix/approval-window-closes-early`

- `docs/architecture.md`: the sponsored action's "Prepare" row: the vault waits for the session's share before the first API call, the 10 s limit per try of the share's store, what each waiter does after a give-up and the open wording point, checked against `packages/web/src/vault/vault.ts` `sendSponsored`, `packages/web/test/vault/evm-sponsor.test.ts` and `apps/e2e/tests/demo-gas-free.spec.ts` (not merged, not deployed)
