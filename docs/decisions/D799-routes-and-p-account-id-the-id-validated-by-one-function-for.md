### D799. Routes `/` and `/p/<account_id>`, the id validated by one function for page and Worker
- Date 2026-11-13 · Status: asked for by the user 2026-11-13 (a NEAR-only passport stamps demo for the hackathon); details decided while building, to confirm · Built: `apps/stamps/src/routes.ts`, `worker/index.ts`, `src/app.ts` (history, sign-in from a public passport), `test/routes.test.ts`, `test/worker.test.ts`
- Confirmed by the user 2026-11-13.
- Decision: `/` is the user's passport or the cover; `/p/<id>` is anyone's, read-only, for a 64-hex implicit account or a named `.testnet` account, lowercase, nothing else (no trailing slash, encoding or query); the Worker 404s any other `/p/` path. The share link is the absolute `/p/<id>`; explorer links are NearBlocks testnet: a stamp's transaction when collected in this session, else the account's page. Signing in on a public passport goes to `/`.
- Why: one validator means the Worker never serves the page for an id the page would refuse.
- Address impact: none.

