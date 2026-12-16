### D1095. Solana and Sui: the design's twelve answers and the two key rules
- Date 2026-12-16 · Status: **decided by the Tech Lead 2026-12-16** (relayed via the hana-id-decisions session: "all
  recommended" on the design study's twelve questions) · Branch: `docs/decisions-console-p2-chains` · Follows the Tech Lead's choice of Solana, then Sui, next (2026-12-16)
  (Solana, then Sui, next) · Built: nothing yet
- **Decision.**
  1. Solana's test network is **devnet**; Sui's is **testnet**.
  2. Both key rules ship on sandbox-dev **before the address freeze**.
  3. **A separate key per chain**; the Stellar and NEAR keys are never reused (Stellar's raw signing could otherwise
     sign a Solana transaction).
  4. Sui starts with **one provider (Mysten) and no preview** of what moves: only Mysten answers the dry-run call, so
     D976's two-providers-must-agree rule can't be met yet.
  5. The approval window may send the address and the unsigned transaction to **two Solana devnet providers** for the
     preview, as it does for EVM (D976).
  6. "Signing proven on testnet, Sodax swaps unproven" is accepted for now: Sodax supports both chains on mainnet only.
  7. Early addresses in instant sign-in come **later**, by appending `"solana"` and `"sui"` to the contract's
     `FINGERPRINT_CHAINS` in the next contract upgrade that happens anyway (never one of its own).
  8. Sui's library (`@mysten/sui`) loads only on the partner's page, as an opt-in peer, **never in the wallet**.
  9. Solana message signing accepts readable text and the standard off-chain message form only, and refuses anything
     that could be a transaction.
  10. Neither chain is ever auto-approved at first.
  11. Order: Solana, then Sui, with both small phase 1s back to back.
  12. Phase 1 allows **only a plain send** of the chain's own coin (plus the address and key export); everything else
      is refused.
- **The two key rules (address-affecting: each is FINAL once shipped).** Both are new, additive derivations from the
  existing CKD secret; neither moves any existing Stellar, EVM or NEAR address, and neither needs a contract change.
  Under CLAUDE.md's rule these change how a key is derived: allowed before the address freeze, and once shipped on
  sandbox-dev their namespace, curve, seed rule and address rule must never change again.
  - **Solana:** `seed = HKDF-Expand(PRK, info("solana", "ed25519", account), 32)` (the RFC 8032 Ed25519 seed),
    `public = ed25519.getPublicKey(seed)`, `address = base58(public)` (Bitcoin alphabet, no checksum); `account = 0`
    only. A new constant `DERIVATION_V1_SOLANA = { namespace: 'solana', curve: 'ed25519', length: 32 }` beside
    `DERIVATION_V1_NEAR`, never inside `DERIVATION_V1`.
  - **Sui:** `seed = HKDF-Expand(PRK, info("sui", "ed25519", account), 32)`, `public = ed25519.getPublicKey(seed)`,
    `address = "0x" ‖ hex(BLAKE2b-256(0x00 ‖ public))` (64 lowercase hex characters; `0x00` is Sui's Ed25519 flag).
  - The builds pin test vectors reproduced by an official library (`@solana/web3.js` or `@solana/kit`; `@mysten/sui`)
    before anything ships; the study's vectors are candidates only.
- **Why.** The design study (2026-12-16) found both chains fit the existing derivation without moving an address or
  changing the contract; separate keys keep one chain's signature from being valid on another.
- **Rejected.** Solana testnet (less to test with). Reusing the Stellar or NEAR ed25519 key. Waiting for a second Sui
  provider, or a keyed provider behind our server. The Sui library inside the wallet. Token sends in phase 1. Early
  addresses now (would need a contract upgrade of its own).
- Address impact: **new addresses only** (Solana and Sui); **no existing address moves**. The two rules are final
  once shipped.
