### D1219. npm publishing runs only from sdk-v* tags
- Date 2026-12-22 · Status: **decided by the Tech Lead 2026-12-22** · Branch: `chore/npm-publish-switchover`
- **Decision.** The release point D1195 left open is the SDK tag. `publish-sdk.yml` publishes only when it is run by
  hand against a tag `sdk-v<x.y.z>` (made on the deployed `develop` commit, D1024), and only when that version equals
  the `version` of all four packages; the version comes from the tag, not from an input. The `npm-publish` GitHub
  environment allows deployments from the tag rule `sdk-v*` only and has the Tech Lead as required reviewer, and a
  tag ruleset lets only admins create, move or delete `sdk-v*` tags; the workflow's gate refuses a run while any of
  the three is missing.
  Publishing uses npm trusted publishing (OIDC) with `--provenance` and no token; the first version of each package is
  published by hand from a checkout of the tag, then the trusted publisher is linked and any token is deleted. The four
  packages drop `"private": true` and set `publishConfig.access` to `public`.
- **Why.** There is no `main` branch (D1024), and an SDK release is already the `sdk-v*` tag on the deployed commit, so
  the tag is the one thing that names exactly what was deployed and checked. Taking the version from the tag removes a
  second place to get it wrong. The environment's tag rule alone is not enough: npm's trusted publisher matches only
  the repository, workflow file name and environment, and a tag carries its own copy of the workflow, so anyone with
  write access could push an `sdk-v*` tag on a commit of their own and publish it. The controls are the three settings
  together: the tag ruleset (only admins make or move a release tag), the environment's tag rule (GitHub gives the
  environment, and so the OIDC identity npm checks, only to a run on such a tag) and the required reviewer (the Tech
  Lead approves each publish run). The gate catches a lost setting; it is not a control, since it runs from the tag's
  own checkout. Required reviewers and rulesets are free only while the repository is public. Residual risk: an
  admin credential (including the Tech Lead's local `gh` token, which the deploy console and agents use) can bypass the
  ruleset and approve its own run; the Tech Lead approves only a run they started, for a tag they made.
- **Rejected.** Creating `main` only for publishing (a branch to keep in step with `develop`, for no extra safety);
  publishing from `develop` (every merge would be a candidate release); a version input checked against the tag (one
  more value to type, and the tag already says it).
- Address impact: **none**.

Amends: D1195
Superseded by: D1221: the first publish of each package is an empty `0.0.0` by hand, and 0.10.0 comes from the workflow with provenance (was: the first version by hand from a checkout of the tag)
