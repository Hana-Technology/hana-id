### D728. The API changes NEAR still needs (not in this branch)
- Date 2026-11-11 · Status: asked for by the user 2026-11-11 (NEAR support for the NEAR hackathon); written down for the next build, confirmed by the user 2026-11-12 · Where: `apps/api/src/login.ts`, `packages/core/src/api-types.ts`, `wallet-record.ts`, `identity.ts`
- Decision: nothing in this branch needs the API to change. When NEAR should be recorded: (1) `exportChain` takes `'near'` (`login.ts` line 76's check, `CreateSessionRequest`, `LoginBody`, `recordKeyExport`'s chain), then the export page sends it; (2) the wallet directory (`POST /v1/wallets/record`) and the identity token's `wallets` and proofs gain a NEAR entry under new layouts (a new proofs domain, so the old one keeps verifying), with the vault sending it only once the API accepts it. Until then the vault sends today's shapes.
- Address impact: none.

