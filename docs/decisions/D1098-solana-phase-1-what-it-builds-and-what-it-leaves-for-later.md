### D1098. Solana phase 1: what it builds, and what it leaves for later
- Date 2026-12-16 · Status: **proposed by the phase 1 build; answered by the Tech Lead 2026-12-16 in D1099** (the
  wording approved; points 7 and 8 changed: the wallet record and the export's chain are built in phase 1; point 4's
  one provider accepted for testnet only) · Branch: `feat/solana-phase-1` · Follows D1092, D1095 · Amended by D1099
- **Decision.**
  1. **The key rule ships as D1095 states it** (`DERIVATION_V1_SOLANA`, account 0 only), with vectors reproduced by
     `@solana/web3.js` 1.99.0 in a test (a devDependency of `@hana-id/core` only; never in the wallet).
  2. **Own codec, no Solana SDK in the wallet.** The vault and the approval window decode and encode Solana's wire
     format with a small hand-written codec on the already-pinned `@noble/curves` and `@scure/base`
     (`packages/core/src/solana/`), tested byte for byte against `@solana/web3.js`.
  3. **One shape is signed:** one System Program transfer of SOL from the user's address (fee payer and only signer) to
     another account, legacy or v0 without lookup tables. Everything else is refused before any popup, in plain words:
     other programs, more than one instruction (so durable nonces, whose first instruction is AdvanceNonceAccount),
     lookup tables, another fee payer or signer, a send to oneself, a zero amount.
  4. **Devnet only, for every app** (test and live): the port takes `network: 'devnet'` alone; the vault asks every
     provider the manifest names (`solana.rpc`, and `rpcFallback` when set) for its genesis hash (must be devnet's,
     pinned in core) and whether the transaction's recent blockhash is valid at `processed`; every answer must pass,
     else the request is refused. **One provider is enough to sign** (the brief); a second is optional and must then
     agree. With one provider, that provider alone vouches that a blockhash is devnet's: accepted for testnet only,
     to be revisited before any mainnet Solana (D1099 point 3).
  5. **Behind a manifest switch, off everywhere:** the `solana` block; only a testnet `local*`/`sandbox*` env may have
     it; no checked-in manifest has it. Without it the vault derives and reports no Solana address and refuses every
     Solana request and export.
  6. **The address reaches the SDK from 0.9.0** (`SOLANA_SDK_MIN`; older SDKs check the address object's exact keys),
     as NEAR's did from 0.4.0; no version bump in this branch.
  7. **Left for phase 2:** message signing (D1095 point 9) and the two-provider preview (point 5). The wallet record
     and directory's Solana entry was first left here too; the Tech Lead moved it into phase 1 (D1099 point 2).
  8. **The key export** shows the 64-byte secret key in base58 (seed ‖ public key, what Phantom and `solana-keygen`
     import). As first built it sent no `exportChain`, so the `key_exported` row said a key left but not which chain's;
     with D1099 the export window sends `exportChain: 'solana'` to an API whose `GET /v1/app` lists it in
     `walletChains` (an older API refuses a value it doesn't know, so it gets none), and migration 0052 lets the row
     name it.
- **Why.** The smallest audited surface for a first chain on a new key: a few hundred lines of codec against a large
  SDK in the wallet, one shape a person can read in full, and nothing shown before the wording is approved.
- **Rejected.** `@solana/web3.js` or `@solana/kit` inside the vault (bundle size and audit surface). Signing on any
  cluster the app names (a mainnet blockhash would get a mainnet-valid signature from a testnet build). Message signing in this branch (keeps phase 1
  small; it needs its own off-chain message format parser and tests).
- Address impact: **new addresses only** (Solana, account 0); **no existing Stellar, EVM or NEAR address moves**
  (pinned vectors unchanged, tested). The Solana rule is final once shipped.
