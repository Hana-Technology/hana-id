### D724. The NEAR key export: `ed25519:` + base58(seed ‖ public key); the API's `exportChain` left out for NEAR
- Date 2026-11-11 · Status: asked for by the user 2026-11-11 (NEAR support for the NEAR hackathon); details decided while building, confirmed by the user 2026-11-12 · Built: `packages/core/src/export.ts` (`nearSecretKey`, `exportStringOf`, `addressOfExport('near', …)` checks the two halves agree), `packages/web/src/auth/export-page.ts`, `key-reveal.ts`
- Decision: the export window shows and copies the NEAR key in the form near-cli, near-api-js and NEAR wallets import, with the safeguards unchanged (fresh login, typed confirmation, guarded buttons, auto-hide, erase). The API takes `exportChain` `'stellar'` or `'evm'` only (`apps/api/src/login.ts`), so a NEAR export sends none and its `key_exported` event is recorded with no chain until the API accepts `'near'` (D728).
- Address impact: none.

