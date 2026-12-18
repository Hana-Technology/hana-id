### D1134. The @sodax/types pin moves to 2.4.0; Monad stays unsupported and unnamed
- Date 2026-12-17 · Status: **decided 2026-12-17** (the brief for this branch, relayed by the coordinating session) · Branch: `chore/sodax-types-2.4.0`
- **Decision.** `packages/sodax` is type-checked against `@sodax/types` 2.4.0 (the sample partner's version; the peer
  range moves with it to `^2.4.0`, as the package's rule ties it to the pin), and the
  verified Sodax contracts cite 2.4.0's package files (every address and role re-checked: the same as 2.2.0).
  2.4.0 adds six chains: Monad (EVM chain 143, Sodax relay id 48), Tron (728126428), XRP Ledger (66), TON (607),
  Zcash (133) and Cardano (1815). None is supported: no name, no coin, no verified contract, no new wording, and
  today's handling stays:
  1. Monad in the window reads as any chain Journear doesn't know ("A network Journear doesn't know (no. 143)"). A test
     app's transaction or typed data for chain 143 is refused. A `personal_sign` is **not** refused (a message names no
     network), including the 32-byte hash with which `@sodax/sdk` 2.4.0 has a wallet authorise a hub-wallet withdrawal
     or borrow paid out on Monad, an MPC-relay chain. `@hana-id/sodax`'s EVM adapter has no `signMessage`, so Sodax
     refuses that path before signing through it; a partner calling `hana.ethereum` directly is not stopped. Whether
     to warn on it is open with the Tech Lead; a test pins today's behaviour.
  2. A swap paying out on any of the six is not read by the Sodax reader (it takes only relay ids 30 and 27:
     `wrong_destination`), and the window shows the red "can't check who gets paid" line, as for Arbitrum.
  3. A USDC bridge to Monad (the SDK's own bytes, captured offline) is not read (`unknown_call`: its withdrawal is to a
     hub asset the Base and Stellar pair doesn't have), and the window shows the generic red "can't check what this
     does" line, not the destination-chain line.
  Tests pin each of these. The reviewed-call entries and the upgrade watch's record keep their 2.2.0 sources until the
  two people of the program review re-read them at 2.4.0. The peer range `^2.4.0` (tied to the pin by a test) is open
  with the Tech Lead: it makes an npm install fail for a partner on 2.2 or 2.3.
- **Why.** Naming a chain is a reviewed step (each name checked against the chain's own docs and the registries), and
  nobody has asked for these chains; keeping it unknown changes nothing a user sees. The record's own rule is that only the
  two people change it.
- **Rejected.** Naming Monad or the five others now (unreviewed wording and coin); staying on 2.2.0 (the sample partner and Sodax's
  current release are on 2.4.0); updating the reviewed-call sources here (that is the two-person review's to do).
- Address impact: **none**.

Superseded by: D1145: point 1, a test app's `personal_sign` of the 32-byte hash is refused (4100 `hash_message_not_allowed_for_test_apps`), and a live app's needs `raw_sign` on: a blind hash message follows the raw-signing rule (was: not refused, a message names no network)
