### D1221. npm set-up starts with empty 0.0.0 placeholders; the workflow publishes 0.10.0
- Date 2026-12-22 · Status: **decided by the Tech Lead 2026-12-22** · Branch: `feat/npm-placeholder`
- **Decision.** The Tech Lead publishes by hand only an empty `0.0.0` of `@hana-id/core`, `web`, `react` and `sodax`
  (no code, no dependencies, no scripts; packed by `scripts/npm-placeholder.mjs`), deprecates it and turns on "disallow
  tokens", on any day before the release. 0.10.0 is then built and published by `publish-sdk.yml` from the tag
  `sdk-v0.10.0`, with provenance, by the same steps as every later version. Everything else in D1219 stands: the tag
  gate, the three GitHub settings, no token.
- **When the trusted publishers are linked.** On the release day, after the dry run, not in the set-up as first
  planned. npm's documentation (read 2026-12-22, https://docs.npmjs.com/trusted-publishers) says a new link must complete
  its first publish within 2 days or it expires and must be made again. It also says direct `npm publish` must be allowed on the
  link (staged publishing is the only default).
- **Why.** npm links a trusted publisher only to a package that exists. Publishing 0.10.0 by hand to create the names
  would have left the first real version without provenance, built on a laptop, and with steps no later release has.
- **Also.** While a package's `latest` is the empty `0.0.0`, the workflow refuses a release under any other dist-tag:
  otherwise a run left on the default `next` would leave `npm install @hana-id/web` on the empty version.
  The `npm-publish` environment also turns off GitHub's default that lets administrators bypass its rules, and the gate
  refuses a run while it is on (from the PR's review, 2026-12-22).
- **Rejected.** 0.10.0 by hand (no provenance on the first version); a first publish from CI with a token (a
  long-lived credential the design exists to avoid); npm's staged publishing to create the names (it makes its own
  public `0.0.0-stage`, plus a staged version to reject, for the same result).
- Address impact: **none**.

Amends: D1219, D1195
