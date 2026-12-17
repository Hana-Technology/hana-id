### D1167. SOL and SUI join the mainnet demo's price book; the page keeps a four-asset view
- Date 2026-12-17 · Status: **engineering choice while building M3a** (the M3 plan's sections 1.1 to 1.3; the limits are D1137 point 4's) · Branch: `feat/solsui-mainnet-m3a-prices`
- **Decision.**
  1. The book (`MAINNET_DEMO_ASSETS`) is six assets, ETH, XLM, USDC, EURC, SOL, SUI. SOL's band is $35 to $300, SUI's
     $0.30 to $3.00; the fixed table is each ceiling. `parseMainnetDemoPrices` takes exactly the six, so a four-asset
     book (an older API, an older cached entry) is refused whole and the vault uses the fixed table. Version skew
     either way fails closed.
  2. The API asks CoinGecko for all six in its one call (`solana`, `sui`). Each asset falls back to its fixed price on
     its own. The Cache API key moves to `…/v2`, so the four-asset build's entry is never read.
  3. The SDK's page keeps the four it has (`MAINNET_DEMO_PAGE_ASSETS`): the vault sends `mainnetDemoPagePrices(book)`
     in the `mainnetDemoPrices` port event, and the event's check is `parseMainnetDemoPagePrices`. A 0.9.0 SDK takes
     exactly ETH, XLM, USDC and EURC and drops any other book. The view's `atMs` is the book's when one of the four is
     live, else null; that time is the oldest live price's, so it may be SOL's or SUI's, never newer than the four's
     own (the book keeps no time per asset). The vault compares and remembers the view, so a change to SOL or SUI
     alone sends nothing unless it moves the book's time. A
     frozen copy of 0.9.0's check (`packages/core/test/mainnet-demo-prices-sdk-0.9.ts`) pins that the page still gets
     a book it takes. M4 widens the view behind its own SDK gate.
  4. `MAINNET_DEMO.solana` and `.sui` carry the fixed price on each asset (SOL $300, SUI $3.00, USDC $1.05). Nothing
     reads them yet. The table's `reviewedAt` (2026-12-14) and `validUntilMs` (2027-01-28) are not moved. The question
     about the date is with the Tech Lead (the M3 plan's question 2).
  5. Nothing switches on. A price signs nothing. A Solana or Sui mainnet request is still no approval subject, and the
     demo values no Solana or Sui request. Both are pinned in `mainnet-demo-prices.test.ts`.
- **Why.** These are the plan's narrowest changes that let M3c value Solana and Sui sends. No shipped SDK loses its
  prices, and no feed answer outside the limits changes anything.
- **Rejected.** Sending the six-asset book to the page: a 0.9.0 SDK would drop every price event, so
  `hana.mainnetDemo.prices` would stay at its last value or null. A version-gated six-asset event now: that is M4's,
  with the SDK that reads it. Keeping the old cache key: harmless, since the parser refuses the old entry, but it
  would cost one wasted read per colo and hide the change.
- Address impact: **none**.
