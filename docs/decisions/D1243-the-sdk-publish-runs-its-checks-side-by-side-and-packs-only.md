### D1243. The SDK publish runs its checks side by side and packs only after all of them passed
- Date 2026-12-23 · Status: **decided by the Tech Lead 2026-12-23; built, not yet run on a real tag** · Branch: `feat/publish-split-tests`
- **Decision.** The publish workflow's one build job becomes: a quick check of the tag and the inputs; then the typecheck, four test groups and the pack check, each on its own machine; then the pack, on a machine that has run no test; then the publish, as before. The pack names every earlier job and needs `success` from each. Nothing that ran before is dropped. Only the publish job has the OIDC permission and the `npm-publish` environment, as before.
- **Why.** The build job took 30 minutes for 0.10.2, and one slow test cost a whole run each time (D1238). Side by side, the longest check sets the time. The groups are CI's, so a commit that passed CI has already passed the same groups.
- **Rejected.** Skipping the tests because CI ran them: a release should prove itself on its own commit. Faster paid machines: not needed. Packing beside the checks: tarballs would exist before the checks had passed.
- Not proven yet: only a dry run on an `sdk-v*` tag that holds this workflow shows the whole run. The next release's dry run does that.
- Address impact: **none**.
