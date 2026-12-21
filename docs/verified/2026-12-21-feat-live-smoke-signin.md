# Verified on 2026-12-21: `feat/live-smoke-signin`

- `docs/security.md`: the live smoke inbox key's inventory row and "The live smoke test's sign-in" checked against `apps/live-smoke/runner/signin/` (mailbox.ts, agentmail.ts, redact.ts, signin.ts) and its tests; the subject and text format against `apps/email-issuer/src/mail.ts` `codeMail` (not merged, not run live)
- `docs/operations.md`: "Live smoke test", the sign-in helper's bullet checked against `apps/live-smoke/runner/signin/signin.ts` (selectors, read cadence, resend, reasons) and `envs/sandbox-dev.json` `emailIssuer.from` (not merged, not run live)
