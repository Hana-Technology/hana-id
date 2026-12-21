### D1219. npm publishing runs only from sdk-v* tags
- Date 2026-12-22 · Status: **decided by the Tech Lead 2026-12-22** · Branch: `chore/npm-publish-switchover`
- **Decision.** The release point D1195 left open is the SDK tag. `publish-sdk.yml` publishes only when it is run by
  hand against a tag `sdk-v<x.y.z>` (made on the deployed `develop` commit, D1024), and only when that version equals
  the `version` of all four packages; the version comes from the tag, not from an input. The `npm-publish` GitHub
  environment allows deployments from the tag rule `sdk-v*` only, and the workflow's gate refuses any other limit.
  Publishing uses npm trusted publishing (OIDC) with `--provenance` and no token; the first version of each package is
  published by hand from a checkout of the tag, then the trusted publisher is linked and any token is deleted. The four
  packages drop `"private": true` and set `publishConfig.access` to `public`.
- **Why.** There is no `main` branch (D1024), and an SDK release is already the `sdk-v*` tag on the deployed commit, so
  the tag is the one thing that names exactly what was deployed and checked. Taking the version from the tag removes a
  second place to get it wrong. GitHub gives the environment (and so the publish job's OIDC identity, which npm checks
  against the trusted publisher's environment) only to a run whose ref matches the environment's rule, so a branch copy
  of the workflow can't publish.
- **Rejected.** Creating `main` only for publishing (a branch to keep in step with `develop`, for no extra safety);
  publishing from `develop` (every merge would be a candidate release); a version input checked against the tag (one
  more value to type, and the tag already says it).
- Address impact: **none**.

Amends: D1195
