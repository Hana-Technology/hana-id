# Verified on 2026-12-18: `feat/near-read-retry`

- `docs/operations.md`: "Upgrading the contract" gains the read-retry paragraph, checked against `scripts/lib/near.ts` (`READ_METHODS` status/block/query/tx; 429, 408, 502-504 and network failures; 4 tries, 1/2/4 s ±20%, `Retry-After` capped at 10 s, 20 s in all; one stderr line per retry; `send_tx` and any other method once) and `scripts/test/near.test.ts` (not merged, not deployed)
