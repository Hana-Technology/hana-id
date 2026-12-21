# Verified on 2026-12-21: `fix/sonic-intents-token-by-address`

- `docs/architecture.md`: the held-USDT rule's Sonic-swap case checked against `assessEvm` (the held-USDT check given the reader's `token` address directly, whatever 146's own tokens list) and `readSodaxSonicIntent`'s new `token` field (not merged, not deployed)
- `docs/security.md`: the D5b USDT row's `refuseHeldUsdt` Sonic-swap case checked against the same lookup and `test/mainnet-demo-usdt.test.ts` (separate token copies, or 146 tokens without Sonic's USDT, still refused while its row awaits) (not merged, not deployed)
