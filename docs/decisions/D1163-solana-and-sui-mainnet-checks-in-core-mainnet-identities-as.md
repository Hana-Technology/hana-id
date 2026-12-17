### D1163. Solana and Sui mainnet checks in core: mainnet identities as check names, sources take a network, a strict BatchGetObjects
- Date 2026-12-17 · Status: **decided by the hana-id-build session as engineering choices of piece M2a (no wording, contract or product change), for the Tech Lead's review** · Branch: `feat/solsui-mainnet-m2a-core`
- **Decision.** Core's groundwork for the Solana and Sui mainnet network checks (D1137 points 2, 3, 5):
  1. The mainnet identities are **check names**, kept apart from the port's: `SOLANA_GENESIS_HASH_OF` (`devnet`,
     `mainnet`) and `SUI_CHAIN_IDENTIFIER_OF` (`testnet`, `mainnet`), frozen, with `isSolanaCheckNetwork` /
     `isSuiCheckNetwork` (own keys only). `isSolanaNetwork` / `isSuiNetwork` stay devnet / testnet only, and a test
     file pins every gate of the M2 plan's section 2 that lives in core.
  2. `solanaTestRunSource` and `suiTestRunSource` take an optional `network` (default the test network). Anything
     else, `null` included, throws when the source is built, before any provider is asked. The per-endpoint flag is
     "proved" (on the asked network), not "devnet" / "testnet". The Solana plain run now asks the genesis hash on
     every run (not again on the agreement's retry within it), clearing "proved" while it asks and on a mismatch, as
     the Sui run and the Solana token check already did (security review of PR 542, M1).
  3. `BatchGetObjects` (for the vault's Sui mainnet check): 1 to 64 distinct objects (every coin a token send may
     name), each at its version, one read mask for the batch; the answer is read per object in the order asked, and
     anything out of shape (more or fewer results, another id or order, an id twice, both or neither of object and
     error, a missing version, digest or owner, **a version other than the one asked**, a digest that isn't base58 of
     32 bytes, an error code outside 1 to 16) is `SuiAnswerError`. The parser reports the per-object code and the
     digest and owner as given. **What the vault's check (M2e) must still do, per coin:** need the digest to equal the
     transaction's object reference; need `ownerKind === OWNER_ADDRESS` (1) exactly and `ownerAddress` equal to the
     sender; read 5 (NOT_FOUND) and 11 (OUT_OF_RANGE) alike as "not there"; read any other code as that provider
     failing (unavailable), never as there or not there.
  4. `GRPC.OUT_OF_RANGE` (11) joins the status table. The request bytes and three answers are a real recording from
     both mainnet providers (2026-12-17), of Sui's own system objects only (the system state `0x5`, the Clock `0x6`,
     the Random object `0x8`), not field numbers from memory.
  5. The pins are behaviour first (port, approval context, `mainnetOfRequest`, the SDK gates, the Sui signer refusing
     a mainnet expiry) and source lines second, as a tripwire. A Solana message names no network, so the Solana
     signer is no network gate (its `'devnet'` picks the token list only); the port and the vault's provider check
     are Solana's gates, and the pin says so.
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
