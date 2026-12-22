### D1195. SDK publishing: GitHub pre-release now, public npm @hana-id later
- Date 2026-12-21 · Status: **decided by the Tech Lead 2026-12-21** (relayed by the hana-id-findings session) · Branch: `docs/sdk-publishing-decision`
- **Decision.**
  1. **For Sodax now.** Once the `sdk-v0.9.0` tag is cut, SDK 0.9.0 is published as a GitHub pre-release on the public
     repository `Hana-Technology/hana-id`, with the four tarballs (`hana-id-{core,web,react,sodax}-0.9.0.tgz`) and
     `SHA256SUMS`. The partner installs with `npm install <the four release URLs>`. A pnpm user adds `overrides` for
     `@hana-id/core` and `@hana-id/web` pointing at the same URLs: pnpm otherwise fetches those two from public npm.
  2. **The npm scope.** The Tech Lead claims the free `hana-id` npm organisation with their own account and 2FA. This is
     protection only, against dependency confusion: a stranger publishing `@hana-id/core` that a pnpm install would
     then fetch. Nothing is published to npm yet.
  3. **Later: public npm under `@hana-id`**, from the one manual `publish-sdk.yml` workflow, with provenance (npm
     trusted publishing). CI stays off. This lifts D1129's "npm publishing stays deferred" (point 2). The first version
     of each package is published by hand; then the trusted publisher is linked and any token is deleted. The workflow's
     `main`-only gate must move to the release point, which is still to be decided (there is no `main`, D1024).
  4. **Core's licence.** `@hana-id/core` stays `BUSL-1.1` (D747 unchanged).
  5. **Checksums.** `SHA256SUMS` goes in the release notes and also to the partner by a second channel (email or chat):
     anyone with write access to the repository could swap the release files, and sums beside the files catch damage,
     not a swap.
- **Why.** Sodax needs the 0.9.0 SDK to build against now, and the repository is public, so a GitHub release gives them
  a stable, checkable download with no registry account and no token. Claiming the npm scope costs nothing and closes
  the one risk of leaving it unclaimed (a look-alike package under our name). Publishing to npm waits for the release
  point and the trusted-publisher link, so no long-lived token is ever needed.
- **Rejected.** Publishing to npm now (the scope is claimed but nothing goes out until the release point is decided); a
  private registry or a paid npm organisation (no partner needs it yet); leaving the scope unclaimed; sending the
  tarballs by email only (no stable URL for a lockfile); relicensing `@hana-id/core` (D747 stands).
- Address impact: **none**.

Amends: D1129
Superseded by: D1225: no GitHub pre-release for 0.10.0 (point 1); it goes out on npm only, the sample partner app included
