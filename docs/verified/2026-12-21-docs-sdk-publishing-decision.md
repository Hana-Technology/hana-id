# Verified on 2026-12-21: `docs/sdk-publishing-decision`

- `docs/operations.md`: "Releasing the SDK packages" (intro, the new GitHub pre-release section, "A release" step 3, "Publishing: what is left to enable it", the onboarding table's step 9) rewritten for D1195; checked against `.github/workflows/publish-sdk.yml` (manual dispatch, `main`-only gate, `--provenance`), D1129, D747 and D1024; not run (no release cut, nothing published, no npm or GitHub setting changed)
- `docs/partner-start-here.md`: "What you get back" (the SDK as a GitHub pre-release, the checksum check against a second-channel copy) and "Your first sign-in" step 1 (install by release address, pnpm `overrides` for core and web) written for D1195; the release does not exist yet, so the addresses are the pattern for `sdk-v<version>`
- `docs/roadmap.md`: the "SDK on npm" row replaced by "SDK publishing" (D1195)
- `docs/mainnet-readiness.md`: item 4.17 updated for D1195 (scope claim owed by the Tech Lead; trusted publishing, no long-lived token)
- `docs/sodax-sdk-integration.md`: the npm paragraph and the parked-publishing line updated for D1195
