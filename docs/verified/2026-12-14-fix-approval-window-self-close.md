# Verified on 2026-12-14: `fix/approval-window-self-close`

- `docs/roadmap.md`: the known issue of the approval window that closes by itself marked fixed (PR 329), with its cause, checked against `packages/web/src/vault/vault.ts` `sendSponsored` (the share wait), `apps/api/src/evm/sponsor.ts` (`checkShare`) and a trace of `apps/e2e/tests/demo-gas-free.spec.ts:119` failing with that wait taken out (3 of 90) and passing with it (90 of 90; 30 of 30 in Chromium) (not merged, not deployed)
