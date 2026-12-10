### D920. The readiness page's Owner split is confirmed; the next sandbox-dev deploy is of the current setup, from 2026-11-26

- **Date:** 2026-11-25 · **Status:** confirmed by the Tech Lead (their words below); docs only, nothing built or
  deployed · **Closes:** group F of D917 ("put and not answered").
- **How it was put.** The readiness page (`docs/mainnet-readiness.md`) names an owner per row since branch
  `docs/readiness-owner-column` (2026-11-24): the Tech Lead for the technical and operational work, the founder for
  the business owner's part (money, contracts, legal sign-off, the brand and domains, the auditor, holding owner or
  council keys), both where a row needs a spending decision and the technical work. The Tech Lead was shown the 29 of
  138 rows that name the founder, in three groups: the founder alone (11: 1.1, 2.1, 2.2, 4.2, 6.1, 9.1 to 9.5, 9.7),
  counsel's wording signed off by the founder (5: 9.6, 9.9 to 9.12), and shared with the Tech Lead (13: 1.13, 1.15,
  1.20, 1.21, 2.4, 4.1, 4.7, 4.9, 4.11, 4.23, 7.15, 8.2, 9.8), with the rule above, and asked to reply "ok" or name
  rows to move.
- **The Tech Lead's words:** "ok".
- **Decided:** the split stands as the page has it; no row moved.
- **The deploy timing** (the other half of group F). The Tech Lead's words, the same day: "company accounts still not
  ready yet, founder is busy. We'll likely deploy the current setup from tomorrow." So the next deploy is planned on
  the current accounts (sandbox-dev, personal accounts on their free tiers, D417), from 2026-11-26, not on the company
  accounts. "Likely" is the Tech Lead's word: nothing is deployed until they say "go ahead deploy", and the deploy
  still needs `verify --full` on the deploy commit, the Neon usage figure, and the migrations applied by the Tech
  Lead. What the deploy holds is whatever is merged into `next` by then; pieces still in review wait for the next one.
- **Amended by D921 (2026-11-25):** the deploy no longer starts on 2026-11-26; it waits for Neon's monthly allowance
  to reset (98% used). The readiness half of this entry stands.
- Address impact: **none** (docs only).

