### D452. The npm token lives in a main-only GitHub environment; the job holding it runs none of the repo's code
- Date 2026-11-09 · Status: decided while building, confirmed by the user 2026-11-09 · Built on `fix/before-mainnet-sweep`
  (`.github/workflows/publish-sdk.yml`, `scripts/publish-gate.mjs`) · Security sweep OPER-4
- Decision: three jobs. `gate` (no environment) fails on a repository or organisation `NPM_TOKEN` and on an
  `npm-publish` environment not limited to exactly `main`, and skips while the environment doesn't exist. `build` runs
  install, tests and packing with no token and no OIDC. `publish`, on the environment, holds both, gated to `main` at the
  job level, and only downloads the tarballs and runs `npm publish`.
- Why: GitHub enforces an environment's deployment branches server-side, so a workflow edited on a branch can't reach
  the secret; a step's `if` can be edited away. Required reviewers aren't available on a private repository on GitHub
  Team (checked in GitHub's docs, 2026-11-09), so the branch rule is the control. Can't be run while CI is off and
  nothing is published; a misconfiguration fails closed.
- Alternatives: npm Trusted Publishing (no token; recommended once the repository or a public mirror exists, since
  npm generates provenance only from public repositories).

