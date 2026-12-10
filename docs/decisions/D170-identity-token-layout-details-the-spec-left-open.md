### D170. Identity token layout details the spec left open
- Date 2026-10-30 · Status: in force on `feat/identity-token-1` (`packages/core/src/identity.ts`, frozen in
  `packages/core/test/vectors/identity-v1.json`) · Source: build step 1
- Decision: the session proof's prefix is the spec's `"hana-id-identity-v1:"` (the build brief said
  `hana-identity-v1:`; the spec wins). `wallet_proofs_hash`, which the spec names but doesn't define, is
  `sha256("hana-id/identity-wallet-proofs/v1" ‖ 0x00 ‖ for stellar then evm: borsh(chain) ‖ borsh(address) ‖
  borsh(Vec<u8> signature))`. The EVM address in a wallet-proof message is EIP-55; the API accepts any valid case in
  the body and canonicalizes before checking. `sub`'s root identity is the session path after the app's `scope#`:
  exactly `provider#sub#key_index` with a lowercase provider, a non-empty sub and a decimal `key_index`, else no token
  (`502 bad_contract_result`). `login_methods` is `[root provider]` until account linking exists (email login, D119).
  The claims are built in the spec's order and the builder throws on anything off-spec.
- Why: a frozen, unambiguous layout before any vault signs one; the proofs hash commits to the chain names, addresses
  and signatures so a session proof can't be paired with other proofs.

