### D1012. `deploy-check --skip-head` no longer excuses a build from before D994: every env runs a D994 build
- Date 2026-12-10 · Status: **done, the owed follow-up of D994** ("remove the `--skip-head` leniency once every env
  runs a D994 build") · Built (branch `chore/deploy-check-skip-head`, not merged, not deployed).
- **What the leniency was.** D994 added two integrity reads to `deploy-check`'s `pages` group (the auth pages' scripts
  and stylesheet, and the vault's pointer and module). With `--skip-head` (the rollback point read before a deploy),
  auth pages with no integrity values at all, or a `/vault.js` that is the whole old bundle, were a note, not a
  failure, so the first deploy of D994 could read an env still on an older build. Over such old vault files it also
  read a vault page and failed only on a `503`.
- **Why it can go.** `envs/` holds one env, sandbox-dev. It runs `develop` @ `9ac745177016` since 2026-12-10 (tag
  `sandbox-dev-2026-12-10`, operations.md "What sandbox-dev runs"), which carries D994 (PRs 278 and 283). No other
  env exists or is deployed.
- **Now.** Both cases fail, with or without `--skip-head`; the `503` read over old files is gone (old files fail
  first). `checkPageIntegrity` and `checkVaultIntegrity` lose their `skipHead` option.
- **The cost, accepted.** sandbox-dev's recorded rollback point, `f858999307e5`, is from before D994. After rolling
  back to it (or anything older), `deploy-check --skip-head` from a newer checkout fails the two integrity reads:
  check from a checkout at that commit instead, which has no integrity reads (operations.md "Checking a deploy").
  `deploy:env`'s rollback-point step never fails the run, so a deploy over such an env still runs; its note then says
  "not one commit, or not read".
- **Tests.** `scripts/test/deploy-check-integrity.test.ts`: old pages and an old `/vault.js` fail, with and without
  `--skip-head`; the vault page is not asked for over old files.
- Address impact: **none** (a check script only).

