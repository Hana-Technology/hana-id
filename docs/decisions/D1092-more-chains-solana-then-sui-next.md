### D1092. More chains: Solana, then Sui, next
- Date 2026-12-16 · Status: **decided by the Tech Lead 2026-12-16 (which chains come next, and their order); a design
  study is in progress; nothing built** · Branch: `docs/more-chains-solana-sui` · Relates to D909, D910, D957, D720,
  D726, D976
- **Decision.** The Tech Lead, 2026-12-16, in chat: "For more chains, let's decide on doing Solana, Sui next." It picks
  from the roadmap's "More chains" row, which lists Solana, Sui, Bitcoin, Injective, ICON and Stacks as Sodax's chains
  Journear lacks (D909, `docs/sodax-sdk-integration.md` section 6, "Chains"). The order is as said: Solana first, then
  Sui; the Tech Lead may still change the order. Bitcoin, Injective, ICON and Stacks stay planned with no dates (D909),
  in no decided order.
- **What happens now.** A design study for both chains (keys and addresses, signing, the approval window, providers,
  the SDK and partner surface, monitoring, phases and open questions). It is a working document, not in the
  repository, as D976's design was. Its open questions go to the Tech Lead before anything is built. No product code,
  dependency, manifest value or contract changes with this decision.
- **Why.** The Tech Lead's direction is to cover as many of Sodax's chains as possible in the long run (D909). Solana
  and Sui head the order section 6 proposed (cheapest first, then by expected use; the EVM names of D910 are done), and
  both are found by Sodax's kit through the Wallet Standard, so no change in Sodax's kit is expected to be needed for
  either (section 6's table; to be confirmed by the study).
- **Rejected.** Nothing was weighed against it in the conversation. Not chosen for now: Bitcoin, Injective, ICON and
  Stacks (still planned, D909). NEAR stays out of the Sodax swap (the Tech Lead, 2026-11-12).
- Address impact: **none**. Nothing is built. When built, each chain adds one derivation pair (section 6 proposes
  `solana`/`ed25519` and `sui`/`ed25519`): additive, so no Stellar, EVM or NEAR address moves
  (`docs/architecture.md` "Key derivation", "New chain tuples … no (additive)"), but each pair's name, curve, key rule
  and address rule are final from the day it ships, or from the address freeze if it ships before it (D909). To be
  called out in the branch that builds it (`CLAUDE.md`).
