### D1237. SDK 0.10.1 is the first version on npm
- Date 2026-12-22 · Status: **decided by the Tech Lead 2026-12-22 (relayed to this branch); not published** · Branch: `docs/sdk-0-10-0-on-npm`
- **Decision.** SDK 0.10.1 is published right after the email-only deploy, and is the first version on npm. 0.10.0 never goes to npm; its tag stays. The SDK minimums stay 0.10.0.
- **Why.** The publish of 0.10.0 on 2026-12-22 failed on a mistake in our publish workflow: `npm publish "packs/…"` is read by npm as a GitHub repository. Nothing was published, and the workflow in a tag can't change, so the fix needs a new tag.
- **Rejected.** Publishing 0.10.0 by hand: it would have no provenance, and the workflow would stay unproven.
- Address impact: **none**.

Amends: D1225
