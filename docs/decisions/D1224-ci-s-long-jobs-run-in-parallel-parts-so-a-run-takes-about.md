### D1224. CI's long jobs run in parallel parts, so a run takes about ten minutes
- Date 2026-12-22 · Status: **proposed by the assistant, built 2026-12-22**, for the Tech Lead to confirm by merging;
  measured on GitHub's runners · Branch: `ci/faster-runs`
- **Decision.** The three long jobs of `ci.yml` become plain matrices, side by side, `fail-fast` off, no check dropped:
  (1) TypeScript: the typecheck with the two anvil lanes, and four groups of packages' tests (`api`; `core`; `web` and
  `scripts`; every other package, written as exclusions so a new package is tested by itself), two packages at a time;
  (2) Playwright: four shards per browser; (3) the sandbox e2e: `e2e` and `governance`, and the rest with the API's
  sandbox tests, no longer waiting for the contract job. `scripts/test/workflows.test.ts` fails unless each package
  with a `test` script, and each sandbox test file, is in exactly one part. Timeouts: TypeScript 45 to 30 minutes,
  Playwright 55 to 40. The cancel rule stays as built on 2026-12-21: a PR's older run is cancelled, a run on `next`,
  `develop` or `main` never, and only the newest waiting one is kept.
- **Why.** The green run on `next` of 2026-12-22 (50955113588) took 32 minutes: TypeScript 32 (the tests 26 of them,
  12 vitest workers on 4 cores), Playwright 24 to 28 per browser, contract then sandbox 18. Splitting one of them only
  would have left the others. Merges into `next` come faster than that, so most of its runs were replaced unseen.
- **Rejected.** Vitest's `--shard` for one package: no package needs it (the slowest group takes 9 minutes), and it
  would not reach the first command of a `test` script that runs vitest several times. Three Playwright shards: the
  slowest would take about 12 minutes. More Playwright workers: timing-sensitive tests (D1203). Installing once and
  passing `node_modules` on as an artifact: the install takes 15 seconds from the cache, and artifacts count toward
  storage. Larger runners: billed (D857).
- **Known limit.** GitHub's free plan runs 20 jobs at once for the organisation; a run with everything is 25 jobs. With
  several PRs running, jobs wait for a runner:
  the first PR run (50974024227) took 14 minutes with jobs waiting up to 7; its longest job took 10.
- Address impact: **none**.

Amends: D857, D1203
