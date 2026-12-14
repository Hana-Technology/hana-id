### D1066. The mainnet demo's price table re-reviewed on 2026-12-14: same prices, valid until 2027-01-28
- Date 2026-12-14 · Status: **prepared, awaiting the Tech Lead's check of the numbers** (asked for by the Tech Lead
  2026-12-14: a refreshed table with a new end date, checked before it merges) · Branch:
  `chore/mainnet-demo-prices-2026-12` · Amends D429 (point 1: the review date and the end date)
- **Decision.** Option A, built on the branch: keep the fixed table (ETH $8,000, XLM $1.00, USDC $1.05, EURC $1.35;
  also the band's ceiling, D436) and move only `MAINNET_DEMO.reviewedAt` to 2026-12-14 and `validUntilMs` to
  2027-01-28 00:00 UTC (45 days, as D429). Floors unchanged.
  - **The market, 2026-12-14 09:34:56 UTC**, CoinGecko's public `/api/v3/simple/price` (no key): ETH $1,462.59, USDC
    $0.999733, EURC $1.076, XLM $0.122856. Cross-checked at 09:35:01 UTC: Coinbase spot ETH $1,462.12, USDC $1.00,
    EURC $1.0762, XLM $0.12287; Kraken last trade ETH $1,461.91, USDC $0.9998, EURC $1.0762, XLM $0.12283.
  - **Margin above the market:** ETH 5.47× (+447%), XLM 8.14× (+714%), EURC +25.5% (EUR/USD would have to reach
    1.35), USDC +5.0% (a stablecoin's narrow band, as before). The fixed table is the strict side: with it alone the
    $9.99 cap lets about $1.83 of ETH or $1.23 of XLM through at today's market.
  - **D436's worst case at today's market** (a lying feed drives a price to its floor; floors unchanged so the amounts
    are too): 0.00999 ETH ≈ $14.61 (was $21.42 on 2026-11-09), at most $79.92 with ETH at the band's top; 142.71 XLM ≈
    $17.53 (was $21.12), at most $142.71; USDC 10.52 ≈ $10.51, at most $11.04; EURC 9.99 ≈ $10.75, at most $13.49.
- **Why.** Every price is still above the market by a margin no plausible 45-day move closes, so the cap still errs
  strict; the live prices (D436) are what a demo request is normally valued with, and the table only stands in.
  Lowering the ceiling only lowers the "band's top" figures, which assume the market itself is at the ceiling.
- **Rejected (option B, offered to the Tech Lead).** Ceilings at about the market × 1.5, rounded up: ETH $2,200, XLM
  $0.19 (USDC and EURC kept: × 1.5 would raise them). Worst case at today's market unchanged ($14.61, $17.53: it
  depends on the floor); at the band's top $21.98 for ETH and $27.12 for XLM (from $79.92, $142.71); the table alone
  would allow about $6.64 of ETH or $6.46 of XLM. But a rise of +43% (ETH above $2,095) or +47% (XLM above $0.181)
  within the 45 days would clamp live prices to a ceiling below the market × 1.05, and above +50% / +55% the cap would
  let more than $9.99 through (by that ratio). ETH fell 32% in the five weeks to 2026-12-14; XLM moves more. Not
  worth that for the demo's fallback.
- Address impact: **none**.

Amends: D429
