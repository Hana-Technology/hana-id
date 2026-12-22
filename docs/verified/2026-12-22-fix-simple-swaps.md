# Verified on 2026-12-22: `fix/simple-swaps`

- `docs/security.md`: the mainnet demo's threat table against the code after D1232: a new part on what is checked of a Sodax call and what is accepted, the rows on receivers, hub wallet, minimum and prices rewritten, the balance row removed (not merged, not deployed)
- `docs/architecture.md`: the demo's assessment and the approval window's demo card against `mainnet-demo.ts`, `sodax-spend.ts`, `decode/summary.ts` and `approve-page.ts`; the price floor, banner and balance parts removed
- `docs/integration.md`: the partner text on the sandbox mainnet demo: no refusal for a fixed price or a low minimum, no banner or balance; the 0.10.0 change notes (not published yet)
- `docs/api.md`: the page Workers' vars: `MAINNET_DEMO_BALANCE` is gone (`apps/api/scripts/pages-wrangler.ts`)
- `docs/operations.md`: the mainnet demo's section: refusals, the fixed table's effect on S swaps, no balance endpoints, no floor check before the Solana and Sui switch-on
- `docs/mainnet-readiness.md`: row 1.19 (the checks are decided again before a partner's app gets the exception) and row 7.32 (closed: the floor was removed)
- `docs/sodax-sdk-integration.md`: what the approval window shows in the demo, and the network labels
- `apps/e2e/README.md`: the test-app badge and mainnet demo specs, run in Chromium on this branch
- `envs/README.md`: the `demoSends` note without the balance line
