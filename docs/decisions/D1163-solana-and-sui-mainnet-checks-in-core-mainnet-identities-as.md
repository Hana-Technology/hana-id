### D1163. Solana and Sui mainnet checks in core: mainnet identities as check names, sources take a network, a strict BatchGetObjects
- Date 2026-12-17 · Status: **decided by the hana-id-build session as engineering choices of piece M2a (no wording, contract or product change), for the Tech Lead's review** · Branch: `feat/solsui-mainnet-m2a-core`
- **Decision.** Core's groundwork for the Solana and Sui mainnet network checks (D1137 points 2, 3, 5):
  1. The mainnet identities are **check names**, kept apart from the port's: `SOLANA_GENESIS_HASH_OF` (`devnet`,
     `mainnet`) and `SUI_CHAIN_IDENTIFIER_OF` (`testnet`, `mainnet`), frozen, with `isSolanaCheckNetwork` /
     `isSuiCheckNetwork` (own keys only). `isSolanaNetwork` / `isSuiNetwork` stay devnet / testnet only, and a test
     file pins every gate of the M2 plan's section 2 that lives in core.
  2. `solanaTestRunSource` and `suiTestRunSource` take an optional `network` (default the test network). Anything
     else, `null` included, throws when the source is built, before any provider is asked. The per-endpoint flag is
     "proved" (on the asked network), not "devnet" / "testnet".
  3. `BatchGetObjects` (for the vault's Sui mainnet check): 1 to 64 distinct objects (every coin a token send may
     name), each at its version, one read mask for the batch; the answer is read per object in the order asked, and
     anything out of shape (more or fewer results, another id or order, an id twice, both or neither of object and
     error, a missing version, digest or owner, a digest that isn't base58 of 32 bytes, an error code outside 1 to 16)
     is `SuiAnswerError`. The parser reports the per-object code; it does not decide what 5 or 11 means.
  4. `GRPC.OUT_OF_RANGE` (11) joins the status table. The request bytes and three answers are a real recording from
     both mainnet providers (2026-12-17, public chain data only), not field numbers from memory.
- **Why.** One set of names for "may sign" and another for "may be checked" keeps M2 from switching anything on: a
  check can ask for mainnet while the port, the approval context and the signers refuse it. Refusing an unknown
  network at construction means a typo can't fall back to the test network silently. A strict, ordered batch means
  one provider can't make another coin's answer stand for a missing one. Recording showed `OUT_OF_RANGE` is what a
  node gives an id that was never an object, as well as an old version, so the caller (M2e) must treat 5 and 11 alike
  as "not there" and any other code as the provider failing.
- **Rejected.** Widening `isSolanaNetwork` / `isSuiNetwork` now (that is M3, with the cap and prices); a `network`
  default for an unknown value; allowing the same id twice in a batch (a transaction names each coin once, and errors
  carry no id, so a repeat could not be matched); comparing digest, version and owner inside the parser (the view
  owns that rule, with the sender it knows).
- Address impact: **none**. No derivation path, key, domain string or address call changes; the derivation vector
  tests pass untouched.
