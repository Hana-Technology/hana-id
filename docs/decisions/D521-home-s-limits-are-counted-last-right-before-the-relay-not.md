### D521. Home's limits are counted last, right before the relay, not after the standing read
- Date 2026-11-09 · Status: confirmed by the user 2026-11-09 · Built on `feat/hana-home-h3` (`home/login.ts`) · Deviates from `docs/hana-home-spec.md`'s order ("Home limits; counter hold; `checkClientScope`…")
- Decision: the per-wallet, per-user and daily limits come after every check that a request can fail (scope, session key, signature, BLS shape), as `appQuota` does (D100). Per-IP stays first (in the gate). A refused request spends nothing; on a refusal by a later window the earlier windows are taken back; a relay that certainly never ran gives back what it took.
- Why: the spec's order (limits before the chain checks) would let a request that can't succeed use up the user's 3-per-hour, for no gain: nothing is relayed either way, and the chain reads that order would save are already bounded by the per-IP hour. The user's windows are counted per identity (`sha256(provider#sub)`), the per-wallet one per path, so a linked account's two identities share the wallet window; only a user's own tokens can spend them.
- Confirmed: the deviation from the spec's listed order.

