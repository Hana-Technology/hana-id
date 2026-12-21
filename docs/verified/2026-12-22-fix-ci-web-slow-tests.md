# Verified on 2026-12-22: `fix/ci-web-slow-tests`

- `docs/operations.md`: "CI and git" gains the rule to split heavy combinatorial tests, checked against the split tests in `packages/web/test/auth/approval-preview.test.ts`, `queue-line.test.ts`, `home-passkey-remove.test.ts`, `packages/core/test/sodax-usdt-bridge.test.ts`, `sodax-bridge-to-sonic.test.ts` and `scripts/test/reviewed-programs-sui.test.ts`, and the per-test limits beside them; no `vitest.config.ts` changed (not merged, not deployed)
