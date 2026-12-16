### D1103. Sui phase 1: what it builds and what it leaves for later
- Date 2026-12-16 · Status: **proposed by the phase 1 build; the new wording waits for the Tech Lead's approval
  (listed in the PR); answered by the Tech Lead 2026-12-16 in D1108** (the key rule final, the wording approved with one change, address-balance gas supported in phase 1: point 3's address-balance refusal and point 9's deferral no longer hold) · Branch: `feat/sui-phase-1` · Follows D1095, D1098, D1099 · Amended by D1108
- **Decision.**
  1. **The key rule ships as D1095 states it** (`DERIVATION_V1_SUI`, beside the other constants, never inside
     `DERIVATION_V1`; account 0 only), with vectors reproduced by `@mysten/sui` 3.1.2's `Ed25519Keypair` in a test (a
     devDependency of `@hana-id/core` only; never in the wallet). The key exports as `suiprivkey1…` (Bech32 of `0x00 ‖
     seed`), what Sui wallets and the `sui` CLI import.
  2. **Own codec, no Sui SDK in the wallet.** The vault and the approval window read BCS `TransactionData` with a small
     hand-written reader on the already-pinned `@noble/hashes`, `@noble/curves` and `@scure/base`
     (`packages/core/src/sui/`), checked byte for byte against `@mysten/sui` (`bcs.TransactionData.parse`, the digest,
     and the signature against `verifyTransactionSignature`). Signing is Ed25519 over BLAKE2b-256(`[0, 0, 0]` ‖ bytes);
     the result is Sui's serialized signature, `0x00 ‖ signature ‖ public key`.
  3. **One shape is signed:** a programmable transaction of exactly `SplitCoins(GasCoin, [amount])` then
     `TransferObjects([that coin], recipient)`, exactly two pure inputs, from the user's address, which is the gas owner
     (no sponsor) and so the only signer, paying from 1 to 32 of its own coins. Everything else is refused before any
     popup, each with its own reason: another sender, a sponsor, a fee from the address balance (a coin reservation in
     the gas payment, which `tx.build` makes when the address has one), more than 32 gas coins, an expiration naming
     another chain, a Move call, any other command, other inputs (so objects, tokens and NFTs), a send to oneself, a
     zero amount.
  4. **Sui testnet only, for every app**: the port takes `network: 'testnet'` alone. Before any popup the vault asks
     every provider the manifest names (`sui.graphql`, and `graphqlFallback` when set), in one GraphQL query each, for
     the genesis checkpoint's digest (must be testnet's chain identifier, pinned in core) and the gas coins at their
     exact versions (each must exist with that digest, owned by the sender); every answer must pass. **One provider
     (Mysten's) is enough on testnet** (D1095 point 4); before any mainnet Sui, two from different companies must agree
     (mainnet-readiness 7.25).
  5. **The wallet record and directory carry Sui in phase 1, as Solana's do (D1099):** beside NEAR only, under a v4
     proofs domain (v1 to v3 unchanged, pinned), with NEAR's rules (one address per user and key index, one user per
     address in a scope). Migration 0053 widens `end_user_wallets` (a 66-character address) and `user_events.chain`
     (`sui`, never on a mainnet signature). Passport Home shows, compares and moves the Sui address, with a Suiscan
     testnet link.
  6. **Behind a manifest switch, off everywhere:** the `sui` block; only a testnet `local*`/`sandbox*` env may have it;
     no checked-in manifest has it. The API has its own switch from the same block (`SUI_WALLETS`), separate from
     Solana's: off, it lists no `sui` in `walletChains` and refuses a Sui record or export label.
  7. **The address reaches the SDK from 0.9.0** (`SUI_SDK_MIN`, Solana's release); no version bump in this branch.
  8. **Never auto-approved** (`sui_tx`). The window shows the amount, the recipient and the gas budget as the most the
     fee can be ("Up to … SUI").
  9. **Left for phase 2:** personal-message signing and the preview of what moves (D1095 points 4, 9); a fee from the
     address balance; sends of other coins.
- **Why.** The same smallest audited surface as Solana's phase 1: a few hundred lines of BCS reader against a large
  SDK in the wallet, one shape a person can read in full, and nothing switched on before the wording is approved.
- **Rejected.** `@mysten/sui` inside the vault (bundle size and audit surface). Trusting the manifest or the provider
  for the network (the chain identifier is pinned in core). Accepting address-balance gas in phase 1 (the window
  couldn't check what a coin reservation spends against the user's coins). Reusing Solana's API switch (Sui would come
  on with Solana's).
- Address impact: **new addresses only** (Sui, account 0); **no existing Stellar, EVM, NEAR or Solana address moves**
  (pinned vectors unchanged, tested). The Sui rule is final once shipped.

Amends: D1095
