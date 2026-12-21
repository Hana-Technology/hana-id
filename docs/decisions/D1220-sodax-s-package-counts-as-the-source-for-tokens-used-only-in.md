### D1220. Sodax's package counts as the source for tokens used only in Sodax routes
- Date 2026-12-22 · Status: **decided by the Tech Lead (2026-12-22); built on `chore/signoff-sonic-tokens`** · Branch: `chore/signoff-sonic-tokens`
- **Decision.** Journear's token list (`packages/core/src/known-tokens.ts`) normally takes an address only from the
  issuer's own page. The Tech Lead accepts Sodax's published package (`@sodax/types`) as the source for a token used in
  Sodax routes when no issuer's page lists it, after the Tech Lead's own check of the row. Scope: two rows, Base's USDT
  (8453, `0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2`) and Arbitrum's USDT (42161,
  `0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9`), both from `@sodax/types` 2.4.0. Base's is Base's standard-bridge copy of
  Tether's Ethereum USDT (`l1Token` is Tether's USDT, `l2Bridge` is `0x4200…0010`); Arbitrum's is USDT0, owned by the
  Safe USDT0's docs list. Neither Tether nor Base publishes either address. Any other row still needs its issuer's page.
- **Why.** Sodax is trusted, and the USDT bridge runs through Sodax's hub, which already treats these two as USDT (its
  USDT vault's spoke members). The bridge needs all three USDT rows (Sonic's, Base's, Arbitrum's) listed.
- **Rejected.** Deleting both rows: the USDT bridge would stay off for good, since it needs all three. Keeping them
  waiting: no issuer page is expected, so they would wait indefinitely.
- Address impact: **none**.
