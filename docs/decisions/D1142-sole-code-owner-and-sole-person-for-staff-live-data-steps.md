### D1142. Sole code owner and sole person for staff live-data steps
- Date 2026-12-17 · Status: **decided by the Tech Lead 2026-12-17** (the two follow-up questions D1136 left open,
  relayed by the hana-id-decisions session: question 1 answer A, question 2 answer B) · Branch:
  `docs/sole-signer-followups`
- **Decision.**
  1. **One code owner (question 1, A).** `@mj-hana` leaves `.github/CODEOWNERS`; `@tzechuen` (the Tech Lead) is the
     only code owner on every line. GitHub never counts a pull request's author's own approval for "Require review
     from Code Owners", so with one owner that setting would block every merge: no ruleset or branch protection may
     require a code-owner review while there is only one owner. As read through GitHub's API on 2026-12-17, no rule
     requires a review: `rules/branches/develop` and `rules/branches/next` and `rulesets?includes_parents=true`
     return none, there is no classic branch protection, and recent PRs merged with no reviews. The org ruleset
     settings page wasn't checked; the Tech Lead looks at it once by hand (`mainnet-readiness.md` 6.7). Accepted for
     now: no second human reviews derivation, contract or key code; the checks are `pnpm verify --full`, the agent
     security reviews and the audit; revisit before mainnet.
  2. **One person for staff live-data steps (question 2, B).** The Tech Lead alone does the staff operations steps
     that asked for a second person: confirming a passkey address removal before it is sent (`admin passkey:origins
     --remove`), a direct D1 statement on live data (revoking console sessions, redoing a console change lost to a
     restore, clearing an app's logo), and the gas sponsorship page's tick that an engineer said the relayer's key is
     safe or replaced (the engineer is the Tech Lead; no two-person approval is planned).
  3. By the Tech Lead's choice this extends D1136 from development sign-offs to these live-user operations.
  4. **An agent re-read stays as a check.** Before such a step (a D1 statement on live data, a passkey address
     removal), an agent that did not write it may read the statement or the dry run again and report what differs.
     As in D1136, an agent re-read is a check, not a signer: it approves nothing, and the Tech Lead decides alone.
  5. **Unchanged:** the contract councils (multi-approver contract upgrades and owner calls: `contract:approve` and
     `owner:vote` once per approving person, the sandbox and mainnet councils, the multisig owner), and partner four
     eyes (D914, D917, D931: the `four_eyes` mark on platform keys, staff-proposed web addresses on a shared scope or
     a platform-created app that a second person confirms, `confirmStaffOrigins`), with the rest of D1136's
     "Unchanged" list for product features.
- **Why.** The Tech Lead's call, following D1136: neither development nor these staff steps should wait on another
  person, and no one else is involved in development (D1136). A second code owner nobody asks is a setting that would
  block merges, not a review.
- **Rejected.** Keeping `@mj-hana` as a second code owner (D1136: never involved in development); keeping a second
  person for the staff steps (the Tech Lead chose B); turning "Require review from Code Owners" on (with one owner it
  blocks every merge); dropping the agent re-read (cheap, and it finds mistakes); counting an agent as a second
  person.
- Address impact: **none**.

Amends: D1136, D58, D100
