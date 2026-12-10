### D454. Dependency advisories: a script with a dated allow list, in CI and `pnpm verify --full`
- Date 2026-11-09 · Status: decided while building, confirmed by the user 2026-11-09 · Built on `fix/before-mainnet-sweep`
  (`scripts/dep-audit.mjs`, `.github/workflows/ci.yml` job `audit`, `scripts/verify.mjs`) · Security sweep OPER-9
- Decision: `pnpm audit --prod` and `cargo audit` on all three lockfiles; anything not triaged, triaged for another
  place or past its `reviewBy` fails. In `--full` only (before deploys), not `--quick` or the default tier: it needs
  the network and an advisory can fail it with no change in the branch. cargo-audit in CI is the pinned release binary
  with a checksum, like cargo-near. Dependabot alerts are a repository setting for the Tech Lead (off on 2026-11-09).

