# Verified on 2026-12-22: `chore/npm-publish-switchover`

- `docs/operations.md`: "Releasing the SDK packages" against `publish-sdk.yml`, `scripts/publish-gate.mjs`, `scripts/lib/pack-check.ts` and the four `package.json` files: release point `sdk-v*` tags (D1219); the three controls (tag ruleset, environment tag rule, required reviewer) and what the gate checks of them; version from the tag and the develop-ancestor check; OIDC with no token; the sums, the per-tarball name check and the skip of a version already on npm, with the half-finished-publish recovery; `private` dropped, `access` public, `prepublishOnly` guard; the bare-import check; the Release day steps (step 1 the ruleset and reviewer, the checks before logout) and later releases (pack:check passed on 0.10.0; not merged, nothing published)
- `docs/security.md`: OPER-4 against the tag-gated workflow and gate: the controls are the tag ruleset, the environment tag rule and the required reviewer; the gate only catches a lost one (tests in `release-supply-chain.test.ts` and `npm-publish.test.ts`)
- `docs/roadmap.md`: the SDK publishing row's release point is D1219's `sdk-v*` tags
- `docs/mainnet-readiness.md`: 4.17 notes `private` dropped and tag-only publishing (D1219)
- `docs/partner-start-here.md`: the install note says the packages go on npm from 0.10.0, once published; files or release addresses until then
- `docs/sodax-sdk-integration.md`: the npm pointer names "Publishing to npm" and the tag-only release point
