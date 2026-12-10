### D588. The price of a Home login is its gas, like a login's; no fee of its own
- Date 2026-11-10 · Status: confirmed by the user 2026-11-10 · Built: nothing new (the existing billing rule applies to the new rows)
- Decision: a Home login is billed exactly as every other relayed event: its settled gas at the day's NEAR/USD rate (about 38–40 Tgas, roughly $0.02 at the spec's figures). Relayed-then-rejected gas isn't billed (D91); gas of a relay that errored after the broadcast is (D324), as for a login. There is no per-login fee and no free allowance.
- Options: (a) gas only (built); (b) gas plus a fixed fee per Home login; (c) Hana absorbs Home gas up to a monthly allowance per org. (a) because D461 called the line cheap and the ledger bills only gas today; (b) and (c) would be the first non-gas price in the ledger and need the service contract's wording first (readiness 9.9).

