### D805. The app is "Stamp Trail"; the site is proven against the real contract; email on by the dev-env D1 step
- Date 2026-11-13 · Status: the name **chosen by the user 2026-11-13**; the rest decided while integrating, to confirm ·
  Built: `apps/api/test-sandbox/stamps-site.test.ts`, `apps/api/src/near/relay-answer.ts`, `apps/api/src/near/outcome.ts`,
  `apps/e2e/src/server/stamps-contract.ts`, `docs/operations.md` "Setting it up".
- Confirmed by the user 2026-11-13.
- Decision: the stamps site's app is named **Stamp Trail** (the Journear Passport window shows it); the page's title
  stays "Journear Passport stamps". The site's own collector, the SDK's `HanaNear` and the API's relay code run against
  the deployed wasm on near-sandbox for all six stamps (only the vault's approval and the HTTP hop are stood in for);
  the e2e stack's contract model is held against the wasm call by call. To make that possible without the Worker's
  types, the relay's answer (`relayAnswerBody`) and the outcome readers moved, unchanged, to pure modules.
- Email for the app: an app of scope `s2` (Legacy apps) inherits the scope's email client, so only its `login_methods`
  is set, by the direct D1 update the docs prescribe for dev envs (batch 8a step 2): Legacy apps has no console members
  and the admin CLI has no command for it.
- Rejected: a new partner org for the app (its console Email login tab needs an on-chain owner of a new scope: more
  steps the day before the deadline).
- Address impact: none.

