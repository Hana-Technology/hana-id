# Verified on 2026-12-18: `feat/console-council-signing`

- `docs/operations.md`: "Watching it" and "Propose, Approve and Execute from the console" (new) checked against `apps/deploy-console/src/sign-gate.ts`, `contract-run.ts` (`runSigningStep`, `checkSend`), `deploy.ts` (`startSigning`, the unclear-send checks, Check after Execute), `args.ts` (`--sign`), `server.ts` and `public/render.js`; "Upgrading the contract" points to it (not merged, not deployed)
- `docs/security.md`: "Signing from the deploy console" (new) checked against the same code and the tests in `apps/deploy-console/test/sign-gate.test.ts` and `contract-run.test.ts`; the guided-upgrade bullet's two forward references now describe what was built (not merged, not deployed)
- `docs/architecture.md`: the deploy console row names Propose, Approve and Execute, `--sign` and the sign gate, checked against `apps/deploy-console/src` (not merged, not deployed)
