# Verified on 2026-12-21: `feat/s6-a4-preview-demo-windows`

- `envs/README.md`: the new `evm.mainnet.preview` entry checked against `packages/env/src/evm-preview.ts` (`evmMainnetPreviewProblems`, `evmMainnetPreviewPinProblems`), `packages/web/scripts/gen-envs.ts` and `apps/api/scripts/pages-wrangler.ts`, and against every checked-in manifest having no such block (not merged, not deployed)
- `docs/operations.md`: the new "The preview in the staff mainnet demo's window" section checked against the three refusals (page build, `gen api`, deploy:env's pre-flight) and their tests, and against `PERMIT2_PINS_AWAITING_TECH_LEAD` (8453 and 146 on it); the switch-on order not run (on in no env)
- `docs/architecture.md`: the window's "staff mainnet demo's mainnets" paragraph checked against `packages/web/src/auth/approve-page.ts`, `preview/window-preview.ts`, `pages.ts` and core `evm-preview/view.ts`, and the tests it names (unit tests and the Chromium e2e spec run locally on port base 34500)
- `docs/security.md`: the new window paragraph checked against the same code, the gate and CSP tests and their 12 mutations (each killed), and the Base residual risks above it
