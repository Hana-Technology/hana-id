### D387. CI and the outside identity-JWKS probe are turned off while only testnet runs
- Date 2026-11-05 · Status: **decided by the user** · Built: the `CI` and `Identity JWKS probe` workflows disabled in
  GitHub (`gh workflow disable`; the files stay as D383 left them) · Amends D382 and D383
- Context: the org's included Actions minutes are shared by every repo and were used up by 2026-11-05 (D382, D383).
  Only sandbox-dev (testnet) runs: no real partners, users or funds depend on the identity token yet.
- Decision: both workflows off for now. Checks run locally before a merge (docs/operations.md "CI and git" lists the
  commands); the watchdog's own JWKS pin check (every 5 min, from Cloudflare) is unchanged. Before mainnet: CI back
  on (with D383's gating), and the outside probe moved to **AWS Lambda + EventBridge** (SNS email for findings) in an
  AWS account of its own, not the one holding the identity token's KMS key (D215): within Lambda's always-free
  allowance at any interval, so it can run every 15 min or tighter again, and its requests come from a network
  partners' own verifiers use. Tracked as `docs/mainnet-readiness.md` rows 4.20 and 5.10.
- Alternatives to weigh at that point (none chosen over Lambda yet): **Google Cloud Functions + Cloud Scheduler**
  (free at this volume: 3 scheduler jobs and the functions allowance; the same shape as Lambda, if another AWS account
  is unwelcome); **a small VPS with cron** (about $4–6 a month; a fixed IP partners don't share, and a machine to
  patch). Either still needs its own account and a findings alert by email.
- Trade-offs: nothing enforces the checks on a merge, and Linux-only failures (D381's WebKit one) can merge unseen;
  a key served only to partners and not to Cloudflare-origin fetches (D210's cloaking) goes unnoticed on testnet.
- Rejected: keeping the probe every 3 hours on GitHub (no testnet need for it; about 240 billed minutes a month); a
  separate public repo for the probe (it publishes what the probe looks like, and GitHub pauses scheduled workflows
  after 60 days without activity).
- Amended 2026-11-18 by D857: with the repository public, CI comes back before mainnet, at no cost, for `next` as
  well, when the Tech Lead switches it on; the probe stays off and still moves to Lambda.

Amends: D383
Superseded by: `.github/workflows/ci.yml`, `scripts/ci-changes.mjs`, `scripts/test/workflows.test.ts`; docs/operations.md "CI and git": CI ready to switch on at no cost while the repository is public (standard runners only, artifacts on failure, 3 days), on PRs and pushes to `develop`, `next` and `main`; all three browsers on each push, no nightly; the EVM delegate job; the probe still off (D857) (was: D387: CI off while only testnet runs; D383: Playwright's WebKit and Firefox nightly on `develop`, CI on pushes to `develop` and `main`)
Superseded by: `scripts/verify.mjs`, `scripts/verify-hook.mjs`, `.githooks/pre-push`; docs/operations.md "CI and git": `pnpm verify` (CI's checks for the change, D383's rules) before every merge into `develop`, `--full` before a deploy; an optional pre-push hook runs `--quick` on pushes to `develop` and `main` (D413) (was: D387: the checks run locally before a merge, from a list of commands in docs/operations.md)
