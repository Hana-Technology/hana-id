### D415. Deploys become automatic (CI/CD) later, for every part that can be automated without weakening security
- Date 2026-11-06 · Status: **decided by the user** (intent; not designed or built) · Built: nothing yet; row 4.22 of
  docs/mainnet-readiness.md tracks it · Number note: D415 was taken with D414 the highest on `origin/develop`
- Context: every deploy is run by hand from a local checkout (`run deploy` per Worker, `deploy-check` after, D384,
  D406), with `pnpm verify --full` before it as the only gate while CI is off (D387, D413).
- Decision: once CI is back on (row 4.20) and the company accounts exist (D404), design automatic deployment for
  whatever parts can be automated **only if it is fully secure**; a part that can't meet that stays manual. To be
  settled in that design, as the starting position:
  - **Candidates:** the Workers built from the repo (API, vault and auth pages, email issuer, console, console-auth,
    files, admin, the hosted demo), D1 migrations that only add, and the SDK's npm publish (with provenance).
  - **Stay manual:** the contract (deploys, upgrades and owner calls go through the council, D80), the watchdog (its own
    account, deployed by hand from a founder's machine so a compromised Hana account or pipeline can't silence it, D86,
    D125), every secret upload, and key generation or rotation. No private key, CKD secret, relayer or owner key ever
    reaches CI.
  - **Requirements:** deploy only from `develop`/`main` (or release tags) after the full check passes on that commit;
    a GitHub Environment per env with required reviewers (production: a second person); Cloudflare API tokens per
    account, least privilege (Workers Scripts and D1 edit on that account only), stored as environment secrets, never
    readable by pull-request or fork workflows; actions pinned by commit SHA; the build id stamped as today (D384) and
    `deploy-check` run after each deploy; the watchdog and audit trail notice a deploy nobody approved.
- Why: hand deploys are slow and depend on one machine and one person; automating them is only worth it if the pipeline
  can't become the easiest way to change production.
- Rejected: automating now (CI is off, D387, and the deploy tokens would sit on the personal account, D414).

