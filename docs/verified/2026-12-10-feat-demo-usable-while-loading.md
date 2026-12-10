# Verified on 2026-12-10: `feat/demo-usable-while-loading`

- `docs/integration.md`: section 4 "Your own loading state", the new "Usable while it loads" example (`prepareApproval()` in the click, `walletReady()`, then the signing call; `announce: false` when the page announces sign-in itself), checked against `apps/demo/src/page.ts` and its tests (not merged, not deployed)
- `apps/demo/README.md`: the "usable while the wallet loads" bullet (signed-in look from the sign-in window closing, the addresses list, actions that wait, the failure words, `announce: false`), checked against `apps/demo/src/page.ts`, `src/near-card.ts`, `test/page.test.ts` and `apps/e2e/tests/demo-usable-while-loading.spec.ts` (not merged, not deployed)
