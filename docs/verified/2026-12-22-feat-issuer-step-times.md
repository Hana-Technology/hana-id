# Verified on 2026-12-22: `feat/issuer-step-times`

- `docs/operations.md`: "The email issuer's step times": the fields, the order and the overlaps against `apps/email-issuer/src/handlers.ts`, `src/timing.ts` and `test/step-times.test.ts`; the `wrangler tail` command was not run, and no deployed line has been read (not merged, not deployed)
- `docs/api.md`: "Email issuer", "Logs": the step-time fields and which request has which step, against `src/log.ts`, `src/timing.ts`, `src/chain.ts` and `src/handlers.ts` (not merged, not deployed)
- `apps/email-issuer/README.md`: the layout row for `src/log.ts` and `src/timing.ts`, and the test list (not merged, not deployed)
