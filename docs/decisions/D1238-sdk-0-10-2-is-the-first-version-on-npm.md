### D1238. SDK 0.10.2 is the first version on npm
- Date 2026-12-23 · Status: **decided by the Tech Lead 2026-12-23; not published** · Branch: `release/sdk-0.10.2`
- **Decision.** SDK 0.10.2 is the first version on npm, released from `next` with its own deploy and tag. 0.10.1 never goes to npm; its tag stays. The SDK minimums stay 0.10.0.
- **Why.** The npm build of 0.10.1 failed twice on 2026-12-23 on one test of our own checking script, which passed its 5-second limit on GitHub's machine. Nothing was published. The 60-second limit was already in `next`, and a tag can't change, so the fix needs a new one. The SDK's code is the same.
- **Rejected.** Running the 0.10.1 build until it passes: 25 minutes a try, with a test that took 5 and 7 seconds. Moving the tag `sdk-v0.10.1`: a pushed tag stays where it is.
- Address impact: **none**.

Amends: D1237
