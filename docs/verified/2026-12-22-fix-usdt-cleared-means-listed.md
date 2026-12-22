# Verified on 2026-12-22: `fix/usdt-cleared-means-listed`

- `docs/security.md`: Sonic and USDT rows of the mainnet demo threat table checked against `mainnet-demo.ts` `rowCleared`, `allUsdtCleared` and `mainnetDemoSonicListing`: a token is cleared only when off `KNOWN_TOKENS_AWAITING_TECH_LEAD` and on `KNOWN_TOKENS` at the exact address with the same kind, symbol and decimals; a deleted row stays held (not merged, not deployed)
- `docs/operations.md`: Sonic switch, USDC bridge and USDT bridge paragraphs now say a row must move onto `KNOWN_TOKENS`, and a deleted row keeps the token refused (not merged, not deployed)
- `docs/architecture.md`: Sonic token rows and the USDT bridge's demo rules (`mainnetDemoWithSonic(hub, awaiting, listed)`, `allUsdtCleared`, `usdtCleared`) checked against the code (not merged, not deployed)
