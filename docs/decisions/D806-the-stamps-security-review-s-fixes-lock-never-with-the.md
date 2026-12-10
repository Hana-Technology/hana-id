### D806. The stamps security review's fixes: lock never with the deploy, implicit accounts in the feed, plain notices
- Date 2026-11-13 · Status: decided while integrating after the contract's security review (nothing at medium or
  above), to confirm · Built: `scripts/lib/demo-deploy.ts`, `apps/stamps/src/{app,stamps,messages,collector}.ts`,
  `contracts/hana-stamps/src/tests.rs`, `apps/api/test-sandbox/{sandbox,stamps}.test.ts`.
- Confirmed by the user 2026-11-13.
- Decision: `deploy-stamps`/`deploy-guestbook` refuse `--lock` on the run that deploys (the check after the deploy ran
  after the keys were gone, so a wrong wasm could be made final): deploy, check, then `--lock`. The recent feed shows
  implicit accounts only (named accounts can be made by anyone, with any name), filtered before the cut. A note with
  nothing visible after neutralising reads "(blank note)". The contract's `LackBalanceForState` is one plain notice;
  fund the account to about 20 NEAR. The contract README states the real check order (the stamp's own argument last),
  pinned by a unit test; `collect` alone refuses deposits (a view called as a transaction keeps one); `sponsored`
  means only signer ≠ caller (a calling contract gets its own passport, tested on a real node).
- Address impact: none.

