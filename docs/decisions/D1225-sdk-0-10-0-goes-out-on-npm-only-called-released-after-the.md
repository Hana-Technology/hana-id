### D1225. SDK 0.10.0 goes out on npm only, called released after the Sonic hand tests with a second deploy
- Date 2026-12-22 · Status: **decided by the Tech Lead 2026-12-22 (relayed by the hana-id-decisions session); docs on this branch; not deployed, not published** · Branch: `docs/release-route-b`
- **Decision.** The Tech Lead's answers on releasing Sonic and SDK 0.10.0:
  1. **"Released" only after the Sonic hand tests.** The first deploy goes out with the docs and READMEs saying 0.10.0 is not
     released. Once the hand tests pass, one pull request lifts the hold and says it is released, and a second small deploy
     follows. The READMEs inside the npm packages must be right in the tagged commit, so `sdk-v0.10.0` sits on the commit of
     that second deploy (`docs/operations.md` "Sonic switch-on on sandbox-dev").
  2. **npm only.** No GitHub pre-release for 0.10.0, and the sample partner app installs from npm too (D1195 point 1 and
     D1202 point 2 amended).
  3. **A CoinGecko key** (`COINGECKO_API_KEY`) is set on sandbox-dev's API, by a person, before the hand tests, if the
     deploy summary shows it isn't set.
  4. **Every test app with the mainnet demo on gets Sonic at the deploy**, not only Journear's own. The Tech Lead was told
     that this is real money, up to $9.99 each time. The list of those apps is shown to them before the deploy.
- **Why.** Nothing public calls 0.10.0 released while it is still being tested, and a failed hand test needs no docs
  change. One way to install (npm) is enough once npm publishing follows the tag at once.
- **Rejected.** Saying "released" before the deploy, which saves the second deploy (public text would be untrue during the
  tests). A GitHub pre-release as well as npm. Switching the mainnet demo off before the deploy for every app but the one
  being tested (the recommendation; not taken).
- Address impact: **none**.

Amends: D1195, D1202
