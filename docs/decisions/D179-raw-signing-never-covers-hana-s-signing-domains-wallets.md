### D179. Raw signing never covers Hana's signing domains; `wallets` proves control, not derivation
- Date 2026-10-30 · Status: in force on `feat/identity-token-2` (`packages/web/src/vault/signing.ts`
  `refuseReservedRaw`, `docs/integration.md` section 15) · Source: the identity token's security review (L4, L6)
- Decision: in apps with raw signing on, the vault refuses (4100, `reason: raw_reserved_domain`, before any popup) a
  Stellar raw request whose bytes start with `hana-id`, and an EVM raw digest equal to the session's own identity
  wallet-proof digest, so an approved raw signature can't serve as a wallet proof. The guide says what `wallets`
  proves: the session's holder controls each address's key, not that it is the Hana-derived wallet of that `sub`; one
  address can appear under several `sub`s (an exported or reused key, an old `key_index`), so partners must not treat
  wallet → `sub` as unique (per-wallet credits).
- Why: defence in depth for the wallet proof; the guide overstated the claim.
- Accepted residual (automated review, 2026-10-30): the EVM check covers only this session's own proof digest. A raw
  EVM digest is opaque, so a user who approves a raw signature over another session's wallet-proof digest lets that
  session list their address. Not fixable at the source: raw signing signs any digest, whatever structure (EIP-191,
  EIP-712) the proof used, and the API can't check that an address is the account's Hana-derived wallet (CKD output
  is never on chain). The approval already authorizes arbitrary signatures (transactions included, with the popup's
  warning), and partners must not treat wallet → `sub` as unique, so the impact is within what the guide states.
  Revisit if addresses are ever recorded on chain.

