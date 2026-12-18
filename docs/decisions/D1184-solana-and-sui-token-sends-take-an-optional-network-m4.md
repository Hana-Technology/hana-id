### D1184. Solana and Sui token sends take an optional network (M4)
- Date 2026-12-18 · Status: **decided by the Tech Lead (2026-12-18); to be built on `feat/solsui-mainnet-m4-sdk` (PR 583)** · Branch: `docs/d1183-d1184-m6-m4-answers`
- **Decision.** 
  1. `hana.solana.tokenSend` takes an optional `network: 'devnet' | 'mainnet'`, default `'devnet'`, so existing calls
     don't change.
  2. Sui's `tokenSend` takes an optional `network: 'testnet' | 'mainnet'`, default `'testnet'`. On mainnet it builds
     the gas-coin form only (the fee-from-balance form names testnet and is refused on mainnet). This replaces D1181
     point 4's "stays testnet-only".
  3. As for `signTransaction` (M4), the SDK decides nothing: the vault's mainnet rule still refuses every app outside
     the staff demo.
- **Why.** Without it the demo or a partner page can't build a mainnet token send without its own Solana or Sui library, while `signTransaction` already takes mainnet.
- **Rejected.** Leaving both devnet/testnet only: a gap beside `signTransaction`'s mainnet option. A required `network`: breaks existing calls.
- Address impact: **none**.

Amends: D1181
