### D252. The session pool carries the link methods, with a global daily cap on link adds
- Date 2026-11-02 · Status: confirmed by the user 2026-11-09, after reading the review's note · Source: the deploy review of batch 6 (M5)
- Decision: `link_identity`, `cancel_link` and `unlink_identity` are relayed by the session pool (its keys' allowance
  pays them), as built in batch 6. Their spend is bounded by the per-IP, per-account and per-app limits (D250) and a
  global ceiling of 5 000 link adds a UTC day across apps (`link-global`, refused above; removals can only follow adds).
  The alternative, to choose before mainnet: a third pool for links (its own keys and allowance), so a link flood can
  never use up the allowance logins share.
- Why: a third pool is another set of keys, secrets and deploy-plan states; the cap gives the bound now.
