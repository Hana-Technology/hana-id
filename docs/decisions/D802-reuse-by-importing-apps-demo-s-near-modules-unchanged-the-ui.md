### D802. Reuse by importing `apps/demo`'s NEAR modules unchanged; the UI module carried from the art build
- Date 2026-11-13 · Status: asked for by the user 2026-11-13 (a NEAR-only passport stamps demo for the hackathon); details decided while building, to confirm · Built: `apps/stamps/src/*.ts` (imports of `apps/demo/src/near.ts`, `errors.ts`, `config.ts`, `csp.ts`), `packages/env/src/stamped-deploy.test.ts` (the stamps site deploys on its own, as the demo), `apps/e2e` (`STAMPS_ORIGIN` at base + 3, `buildStamps`, `stampsHost`, the fingerprint's stamps dirs)
- Confirmed by the user 2026-11-13.
- Decision: the site imports the demo's `NearRpc`, nonce rules, `displayText`, Rust's trim, `errorInfo`, `webOrigin` and `securityHeaders` rather than extracting a shared package: the demo's files, tests and bundle are unchanged. The flow logic (near-card.ts's closure over its DOM) is re-expressed in `collector.ts` for `collect`. The art build's `src/ui/**`, `src/ui.css`, `test/ui/` and `preview/` are carried byte for byte from `feat/stamps-art` @ 264cc49f, so the site's tests and the e2e spec run against the real UI and the merge of those files is clean.
- Rejected: a new shared workspace package now (a lockfile and build change across both apps the day before the deadline; proposed follow-up if a third page needs it).
- Address impact: none.

