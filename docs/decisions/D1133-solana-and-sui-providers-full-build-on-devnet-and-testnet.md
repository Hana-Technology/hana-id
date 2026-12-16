### D1133. Solana and Sui providers: full build on devnet and testnet; mainnet studied first
- Date 2026-12-17 · Status: **decided by the Tech Lead 2026-12-17** (relayed by the hana-id-decisions session) · Branch: `docs/sodax-solana-sui-answers`
- **Decision.** On the Solana and Sui providers for `@hana-id/sodax` (D1130):
  1. The full build: wallet-list entries (Wallet Standard) and direct providers, for both chains.
  2. Networks: built on Solana devnet and Sui testnet now. The Tech Lead asked whether Solana mainnet and Sui mainnet
     can also be supported so the Sodax demo can swap there; that is studied first and not built yet. The study
     covers widening the staff mainnet demo (D428) to both chains under its $9.99 cap and D429 prices, own-address and
     hub-wallet binding as in D476/D492, the reviewed-program review of Sodax's Solana and Sui swap programs (which
     would lift D1130's swap refusal for the demo), mainnet providers (D1099: two must agree for Solana; Sui has only
     Mysten today), the four-eyes reviews, and confirming no address changes. The devnet/testnet build is shaped so
     the mainnet part can be added on top.
  3. The providers live in the Sodax add-on, not in `@hana-id/web`.
  4. `hana.sui.publicKey` is added (a vault change; no address impact).
  5. "Disconnect" in a wallet list forgets the account only; it does not sign the user out.
- **Why.** Sodax is the first customer (D1126); the full build lets Sodax apps list and use Journear's Solana and Sui
  wallets, and mainnet needs its own reviews before any real-money swap.
- **Rejected.** Wallet-list entries only; providers in `@hana-id/web`; an empty Sui public key; Disconnect signing the
  user out; building mainnet before the study.
- Address impact: **none**.

Amends: D1130
