# Verified on 2026-12-22: `feat/pays-someone-else`

- `docs/security.md`: the mainnet demo's Sodax rows and their introduction, against `packages/core/src/sodax-payees.ts`, `mainnet-demo.ts` `demoSodaxView`, `decode/summary.ts` `demoSodaxSummary` and `packages/web/test/vault/pays-someone-else-window.test.ts` (Base, Arbitrum, Stellar and Sonic, swap and bridge, through the real vault and the real window, with each result the test run can have; each reading removed in turn makes it fail): a call that names a stranger anywhere it can be read shows "This pays someone else, not you." with the whole address, and never "You get" (not deployed)
- `docs/architecture.md`: "What the demo asks of a Sodax call", against `assessMainnetDemo` (`assessment.sodax.pays`) and the vault's own addresses, sent beside every demo Sodax call (`packages/web/src/vault/vault.ts`) (not deployed)
- `docs/operations.md`: the Sonic switch's paragraph on a swap or bridge to Sonic with the switch off, against the same test (not deployed)
- `docs/mainnet-readiness.md`: row 1.19 says D1235: Sodax's own test app has the demo's rules, decided again before other partners or bigger amounts (docs only)
