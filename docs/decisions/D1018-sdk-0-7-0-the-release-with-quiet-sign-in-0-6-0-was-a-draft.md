### D1018. SDK 0.7.0: the release with quiet sign-in; 0.6.0 was a draft and is never cut
- Date 2026-12-10 · Status: **prepared for the Tech Lead's review (asked for on 2026-12-10, after approving the demo's look in PR 327); not merged, not tagged, no tarballs sent, not deployed** · Branch: `release/sdk-0.7.0`
- **Decision.** The four packages (`@hana-id/core`, `web`, `react`, `sodax`) become 0.7.0 in one release commit
  (`sdk-version 0.7.0`), as D1009's decision 7 set: the release with quiet sign-in pieces 1, 2 and 4, on which the
  vault's card goes quiet (`QUIET_SIGNIN_SDK_MIN` `'0.7.0'`, unchanged).
  1. **There is no 0.6.0 release.** 0.6.0 was the version of the draft since instant sign-in's display and was
     never sent to a partner. Everything its release notes listed is in 0.7.0; the partner guide's notes now have
     one entry, 0.7.0 after 0.5.3, and its text names 0.7.0 wherever it named the draft.
  2. **`APPROVAL_WAIT_SDK_MIN` and `UNCONFIRMED_SDK_MIN` stay `'0.6.0'`.** A page on 0.7.0 is above both, so it
     gets the waiting approval windows, the early addresses (if switched on) and the quiet card. Raising them
     would change what a build of the 0.6.0 draft still open in a browser gets, for nothing.
  3. **What changes for a page that stays on a 0.6.0 build or older: nothing.** It keeps the one-line card
     "Loading your wallet…". Only a page whose SDK names 0.7.0 or later is quiet. The hosted demo becomes quiet at
     the first deploy built from this release.
  4. **Tests.** The e2e specs' quiet page is the stack's own SDK once the packages are quiet (`QUIET_PAGE`,
     `OWN_SDK_QUIET` in `apps/e2e/tests/instant-signin-steps.ts`); the specs that check the one-line card name
     0.6.0 (`openOldSdk`, `OLD_SDK`). The demo spec gains the slow case.
  5. **Not in this release:** the reader of a copy warning an older vault left owed stays one more release
     (D1009); no new environment; nothing is published to a registry.
  6. **Still to do by people:** the COOP canary against sandbox-dev (step 0; it must pass before the tag and the
     tarballs), then after the merge the tag `sdk-v0.7.0` on `main` and the tarballs with `SHA256SUMS` (`operations.md` "Releasing the SDK packages"); the sample partner app (on 0.5.2) needs
     the four 0.7.0 tarballs vendored and its stand-in SDK taught the join (`quiet-signin-spec.md` section 10).
- **Why.** The Tech Lead approved the demo that is usable while the wallet loads; with the 0.6.0 build Journear's
  card still says "Loading your wallet…" in its corner, which only the 0.7.0 release removes.
- **Rejected.** Keeping a 0.6.0 entry in the release notes beside 0.7.0: no partner ever had it, so two entries
  would describe an upgrade nobody makes. Raising `APPROVAL_WAIT_SDK_MIN` to 0.7.0 for tidiness: harmless either
  way (`operations.md`), but it changes behaviour for no gain.
- Address impact: **none**.
