# Verified on 2026-12-21: `fix/sonic-intents-token-by-address`

- `docs/architecture.md`: the held-USDT rule's Sonic-swap case checked against `assessEvm` (the spent token matched by the reader's `token` address against 146's listed tokens, case-insensitive) and `readSodaxSonicIntent`'s new `token` field (not merged, not deployed)
- `docs/security.md`: the D5b USDT row's `refuseHeldUsdt` Sonic-swap case checked against the same lookup and `test/mainnet-demo-usdt.test.ts` (separate token copies still refused while Sonic's USDT row awaits) (not merged, not deployed)
