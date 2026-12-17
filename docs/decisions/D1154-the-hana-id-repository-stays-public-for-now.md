### D1154. The hana-id repository stays public for now
- Date 2026-12-17 · Status: **accepted** (decided by the Tech Lead in chat, 2026-12-17) · Branch: `docs/council-votes-public-repo`
- **Decision.** The `Hana-Technology/hana-id` repository is public on GitHub (likely since the hackathon). The Tech
  Lead leaves it public for now and will discuss it with a colleague. `CLAUDE.md`'s "(private)" is left as written
  until that is decided. Also recorded: the organisation's "PR Required Ruleset" is not enforced, because
  organisation rulesets need the paid GitHub Team plan, so `develop` has no enforced protection today. The Tech Lead
  chose to leave it as it is and revisit before mainnet. Merges into `develop` still go only through PRs, by
  practice.
- **Why.** Nothing in the repository needs to be secret (secrets are kept out by the gitleaks hook and `.secrets/`),
  and the visibility is a business call to make with the colleague. A paid plan is not worth it on testnet.
- **Rejected.** Making it private now, and buying the GitHub Team plan now to enforce the ruleset.
- Address impact: **none**.
