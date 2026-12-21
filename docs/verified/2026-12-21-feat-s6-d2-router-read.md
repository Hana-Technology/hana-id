# Verified on 2026-12-21: `feat/s6-d2-router-read`

- `docs/sodax-sdk-integration.md`: new section 13 (the wallet router on Sonic and its wallets, read) checked against `packages/core/test/fixtures/sodax-sonic-router-read.json`, the two new watch records and the chain at Sonic block 84,401,945 from two providers; awaiting the Tech Lead's sign-off (not merged, not deployed)
- `docs/security.md`: the wallet router paragraph (source read, the owner Safe's powers over every wallet, `registerMe()`) checked against the same fixture and `scripts/lib/reviewed-programs-record.ts` (not merged, not deployed)
- `docs/architecture.md`: "Sodax on Sonic itself: the data", the watch bullet checked against the `sodax-sonic-router-wallet` and `sodax-sonic-wallet-router-settings` records and `SONIC_ROUTER_RECORDS` (not merged, not deployed)
- `docs/operations.md`: the deploy-check `reviewed-programs` row and the Sonic row of "Sodax upgrade watch" checked against the two new records (not merged, not deployed)
