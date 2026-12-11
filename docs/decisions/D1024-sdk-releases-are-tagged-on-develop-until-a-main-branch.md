### D1024. SDK releases are tagged on develop until a main branch exists
- Date 2026-12-11 · Status: **decided by the Tech Lead 2026-12-11; in force** · Branch: `docs/release-on-develop`
- **Decision.** The repository has no `main` branch on GitHub, and none is needed while the product is in internal
  testing. Until one is created, an SDK release is cut on `develop`: the version change merges into `develop` through
  `next` like any other work, and the `sdk-v<x.y.z>` tag goes on the `develop` commit that was deployed to sandbox-dev
  and passed the COOP canary. The tarballs are built from that tag. For 0.7.0 that commit is
  `e907409b58e09b2535d38098c89801a3ab63f8ce`, deployed on 2026-12-11 (tag `sandbox-dev-2026-12-11`), and `sdk-v0.7.0`
  is on it. Creating `main` is revisited before the first release to an outside partner or before mainnet, whichever
  comes first; the publishing workflow's `main`-only rules (`docs/operations.md` "Publishing: what is left to enable
  it") describe enabling it then and are unchanged.
- **Why.** The release process said "merge `develop` into `main`, tag on `main`", but `main` does not exist, so the
  written steps could not be followed. Tagging the deployed `develop` commit ties each release to code that is running
  on sandbox-dev and passed the canary, which is what a partner on testnet tests against.
- **Rejected.** Creating `main` now: one more branch to keep in step and one more merge per release, for no gain while
  only the team tests; its reason (a protected branch for npm publishing and outside releases) arrives with the first
  outside partner or mainnet, when it is revisited.
- Address impact: **none**.
