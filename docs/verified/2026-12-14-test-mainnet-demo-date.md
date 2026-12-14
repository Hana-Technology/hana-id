# Verified on 2026-12-14: `test/mainnet-demo-date`

- `docs/roadmap.md`: Test stability row's mainnet demo sentence checked against the branch's e2e stub, `pinClock` tests and the faked-date runs of 2026-12-22 and 2027-01-15 (test-only, not merged)
- `apps/e2e/README.md`: the CoinGecko stub, `pinClock`, `HANA_E2E_FAKE_DATE` and `e2eNow()` checked against `src/clock-offset.ts`, `src/server/stack-clock.ts`, `src/server/google-backend.ts` and `tests/fixtures.ts` (test-only, not merged)
