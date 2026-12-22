### D1220. Sodax's package counts as the source for tokens used only in Sodax routes
- Date 2026-12-22 · Status: **decided by the Tech Lead (2026-12-22); built on `chore/signoff-sonic-tokens`** · Branch: `chore/signoff-sonic-tokens`
- **Decision.** Journear's token list (`packages/core/src/known-tokens.ts`) normally takes an address only from the
  issuer's own page. The Tech Lead accepts Sodax's published package (`@sodax/types`) as the source for a token used in
  Sodax routes when no issuer's page lists it, after the Tech Lead's own check of the row. Scope: two rows, Base's USDT
  (8453, `0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2`) and Arbitrum's USDT (42161,
  `0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9`), both from `@sodax/types` 2.4.0. Base's is Base's standard-bridge copy of
  Tether's Ethereum USDT (`l1Token` is Tether's USDT, `l2Bridge` is `0x4200…0010`); Arbitrum's is USDT0, owned by the
  Safe USDT0's docs list. Neither Tether nor Base publishes Base's. Tether's page doesn't list Arbitrum's; USDT0's own
  docs page (`docs.usdt0.to/technical-documentation/deployments`) does, but that domain now redirects to
  `docs.tenet.network`, which could not be explained, so the Tech Lead chose Sodax's package as the source. **Also (the Tech Lead, 2026-12-22):** Sonic
  Labs' contract addresses page counts as the source for Sonic's USDT (146,
  `0x6047828dc181963ba44974801FF68e538dA5eaF9`, "USDT (Bridged)") and Sonic's WETH (146,
  `0x50c42dEAcD8Fc9773493ED674b675bE577f2634b`), though the page names no issuer for either and Tether's page doesn't
  list Sonic. wS (146, `0x039e2fB66102314Ce7b64Ce5Ce3E5183bc94aD38`) needs no exception, as Sonic Labs issues it; the
  Tech Lead confirmed having looked at its contract code on sonicscan, the check that row still owed. So this
  decision covers four rows (USDT on Base, Arbitrum and Sonic, and Sonic's WETH); any other row still needs its issuer's
  page.
- **Why.** Sodax is trusted, and the USDT bridge runs through Sodax's hub, which already treats these two as USDT (its
  USDT vault's spoke members). The bridge needs all three USDT rows (Sonic's, Base's, Arbitrum's) listed.
- **Rejected.** Deleting both rows: the USDT bridge would stay off for good, since it needs all three. Keeping them
  waiting: no issuer page that can be relied on is expected, so they would wait indefinitely.
- Address impact: **none**.
