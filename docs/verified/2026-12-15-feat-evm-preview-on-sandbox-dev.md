# Verified on 2026-12-15: `feat/evm-preview-on-sandbox-dev`

- `docs/operations.md`: "EVM transaction preview" rewritten as sandbox-dev's switch-on runbook (D1076, D3) and checked against `envs/sandbox-dev.json`'s block, `evmPreviewDevEnvProblem` and `evmPreviewPinProblems` (schema, `gen-envs`, `pages-wrangler.ts`, deploy:env's pre-flight), the probe's own pass lines (`describeRun`, `describeFeeRun`, `describePermit2`, `corsCheck`), the auth Worker's `preview_origins_misconfigured` log and the watchdog (which reads nothing of the auth origin); the pin table's new home (`packages/core/src/evm-preview/permit2-pins.ts`) in the probe and pins sections (not merged, not deployed)
- `docs/architecture.md`: the engine's and the window's sections checked against the manifest block, the dev-env rule, the pin check at build and deploy, and the import guard's pins-only importers (`transport.test.ts`) (not merged, not deployed)
- `docs/security.md`: the preview section's "in force" paragraphs checked against the switch on in sandbox-dev's manifest only, the dev-env refusals and the Permit2 pin refusal with their tests (not merged, not deployed)
- `docs/roadmap.md`: the preview row checked against this branch, PRs 415 and 419 and D1076's D3 (not merged, not deployed)
- `envs/README.md`: `evm.preview` checked against the schema's dev-env rule, the pin check and sandbox-dev's block (not merged, not deployed)
- `apps/e2e/README.md`: the preview env's note checked against sandbox-dev's manifest (not merged, not deployed)
