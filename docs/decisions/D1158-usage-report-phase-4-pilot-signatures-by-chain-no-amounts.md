### D1158. Usage report phase 4: pilot signatures by chain, no amounts
- Date 2026-12-17 · Status: **accepted by the Tech Lead 2026-12-17** (through hana-id-decisions: "Q2 A, build phase 4 after it") · Branch: `feat/usage-pilot-signatures`
- **Decision.** D1132's item 10 (Q10 A) is built: each row of the platform usage report carries `pilotSignatures`,
  the staff mainnet demo's signatures (D428, the `mainnet_signature` rows of `user_events`) counted per app, UTC day or
  month and chain (`evm`, `stellar`: every chain such a row may carry), `{ "chain", "n" }` only, marked
  `reportedByBrowser: true`. Never an amount, a value in USD, an address, a user id, a network or a transaction hash.
  The hourly roll-up copies the counts from the hot DB's own `user_events` into a new column of `app_usage_days`
  (`pilot_json`, hot-DB migration 0058), in its existing D1 batch, before the ledger's upsert; the backfill does the
  same for its range. A period with pilot signatures and no ledger row gets a row of zeros for the ledger's counts.
  D1132's rules hold: Sodax-only reader, exact counts, 25 months' retention (the row's), a deleted app leaves at once,
  never billed on, `test`/`live` marking unchanged. No CSV route (Q7 A).
- **Why.** The events are in D1 already, so the copy needs no Neon read and no wake-up, and the report keeps its one
  read (the counts ride the ledger's row, under the same reach). Copied rather than read live because `user_events`
  keeps 24 months (D433) and is erased per person (`uid-erase`), while a final row of the report must never change and
  is kept 25 months. A column of the existing row, not a new table, so the report's keyset walk needs no third source;
  the CHECK keeps an amount or an address from ever being stored there.
- **Rejected.** Reading `user_events` live in the report (a final day would drop with an erasure, the 25th month would
  read zero, and periods with signatures alone would need a third walk); a new table like `app_activity_days` (one more
  table to purge and walk for at most two counts); counting the value or naming the network (Q10's "no amounts", and
  a network names the pilot's chains beyond what Sodax needs); a CSV route (Q7 A).
- Address impact: **none**.

Amends: D1132
