### D1202. Release of 2026-12-21: SDK 0.10.0 held for Sonic
- Date 2026-12-21 · Status: **decided by the Tech Lead (2026-12-21); holding 0.10.0 is against the recommended option (release it this week), marked below** · Branch: `docs/d1200-d1202-decisions`
- **Decision.** The Tech Lead's answers of 2026-12-21 on what the release of this week includes:
  1. **The sandbox-dev release goes ahead** (D1196 point 1: all of `next` goes to `develop` once the queued PRs
     merge), **but SDK 0.10.0 is not tagged or published this week.** It ships when the Sonic pieces are built
     (D1201). **Against the recommendation.** The Tech Lead confirmed that this means Sodax gets no new SDK until
     then.
  2. **The GitHub pre-release is for 0.10.0 only, not 0.9.0** (D1195 point 1 amended), so it waits too. The four
     tarballs and `SHA256SUMS` of D1195 point 1 are for 0.10.0 when it ships.
  3. **The `sdk-v0.9.0` tag itself still happens**, on `3ab7bedae` (the `develop` commit), before the deploy.
  4. **Sonic PRs.** PR 627 (Sonic preview engine, probe-only) and PR 628 (Sonic sponsorship, off) go in if their
     reviews are clear and they have merged by the cut. PR 621 (the hub manager watch) stays out, paused.
  5. **The Sonic staff-tile faucet line is approved.**
- **Why.** The Tech Lead chose to give Sodax one SDK version that carries Sonic (D1201) rather than 0.9.0 now and
  0.10.0 soon after, accepting that Sodax waits. The deploy doesn't depend on the SDK version, so it goes ahead; the
  `sdk-v0.9.0` tag still marks the deployed commit (D1024: SDK releases are tagged on the deployed `develop`
  commit).
- **Rejected.** Publishing 0.9.0 as a GitHub pre-release now (D1195 point 1 as first written). Tagging and publishing
  0.10.0 this week without Sonic. Putting PR 621 into this release.
- Address impact: **none**.

Amends: D1196, D1195
Superseded by: D1225: 0.10.0 gets no GitHub pre-release (point 2), only npm
