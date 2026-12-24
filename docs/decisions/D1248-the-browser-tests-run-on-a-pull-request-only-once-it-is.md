### D1248. The browser tests run on a pull request only once it is ready to merge
- Date 2026-12-24 · Status: **decided by the Tech Lead 2026-12-24** ("Only when a change is ready to merge"); built · Branch: `ci/browser-tests-when-ready`
- **Decision.** GitHub skips the browser tests (Playwright) on a draft pull request. Marking it ready runs everything, and every later push does too. A last job, "Full run", passes only when every job passed or wasn't needed; it is skipped on a draft. Nothing merges without it green on the last commit.
- **Why.** On 2026-12-23 a run of `next` waited 6 to 24 minutes for free machines for jobs that take 9 minutes or less: each push to an unfinished change started the browser jobs too. No test is dropped, and the merge rule is as strict as before.
- **Accepted.** A browser problem in an unfinished change shows up later, when it is marked ready.
- **Rejected.** Skipping more jobs on drafts: the others are quick, and find most mistakes. Paid machines: not needed.
- Address impact: **none**.
