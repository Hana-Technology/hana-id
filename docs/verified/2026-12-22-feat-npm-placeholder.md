# Verified on 2026-12-22: `feat/npm-placeholder`

- `docs/operations.md`: "Releasing the SDK packages": "npm set-up, once" and "Publish a version to npm" (D1221) against `scripts/npm-placeholder.mjs` (run: four tarballs of three files each), `publish-sdk.yml` (its publish step run as written against a stand-in npm with only `0.0.0` there: dry run, `latest`, the refusal of `next`, a half-finished re-run), the npm CLI's publish code and npm's documentation on trusted publishers (package must exist, `npm publish` to allow, 2-day expiry), dist-tags, deprecation and 2FA; "A release" steps 1 and 4 match (not merged, nothing published, no npm or GitHub setting changed)
- `docs/security.md`: OPER-4 names the hand-made empty `0.0.0` packages, "disallow tokens" and the release-day link (D1221), against the script and its tests (`scripts/test/npm-placeholder.test.ts`)
- `docs/roadmap.md`: the SDK publishing row says 0.10.0 comes from the workflow after an empty `0.0.0` by hand (D1221)
- `docs/mainnet-readiness.md`: 4.17 says the same (D1221)
- `docs/sodax-sdk-integration.md`: the npm paragraph says public npm comes with 0.10.0 (D1221)
