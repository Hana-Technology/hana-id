# Verified on 2026-12-17: `feat/sodax-solsui-mainnet-m1`

- `docs/security.md`: the mainnet demo's threat table checked against `sodax-deposit.ts` (`listedNetworks`, `ownRecipient`), `sodax-networks.ts` (`SODAX_PAYOUT_NETWORKS`, `SODAX_USDC_VAULT_PAYOUT_MEMBERS`), `mainnet-demo.ts` (`MAINNET_DEMO.solana`, `.sui`) and `vault.ts` `reportDemoSignature`: Solana and Sui as payout-only destinations, 32-byte recipients bound to the session's own address, unchanged without one; the Solana stuck-payout note (not merged, not deployed)
- `docs/architecture.md`: the mainnet demo flow's step 2 checked against the same code: payout networks, their listing and vault members, the recipient binding, the wallets gate, and the unchanged rule, SDK event and reviewed listing (not merged, not deployed)
- `docs/sodax-sdk-integration.md`: section 5's demo gates checked against `MAINNET_DEMO` and `signingAddresses` (Solana and Sui payouts need the chain on and SDK 0.9.0) (not merged, not deployed)
- `docs/integration.md`: section 12's sandbox mainnet demo paragraph checked against the same code and `mainnetDemoState` (no change to the event) (not merged, not deployed)
