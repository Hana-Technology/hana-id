### D1108. Sui phase 1: the Tech Lead's answers (key rule final, address-balance gas now, wording approved)
- Date 2026-12-16 · Status: **decided by the Tech Lead 2026-12-16** (answers to PR 462's three questions, relayed by
  the decisions session); address-balance gas **built in phase 1; its security review passed (merge)** · Branch:
  `feat/sui-phase-1` · Follows D1103
- **Decision.**
  1. **Q1, A:** the Sui key rule is final once shipped, exactly as D1095 states it (`DERIVATION_V1_SUI`, account 0).
  2. **Q2, B: a fee paid from the user's SUI address balance is supported now, before phase 1 ships,** and the rest of
     D1103 point 3 stays refused. As `@mysten/sui`'s `tx.build` makes it for a plain send (which uses the gas coin): a
     coin reservation first in the gas payment, then the user's coins if any (none when only the balance holds SUI).
     The rule takes at most one reservation, and only the sender's own SUI balance masked for testnet: its id must be
     the accumulator field id of `Key<Balance<SUI>>` for the sender XOR testnet's chain identifier (core
     `suiCoinReservationId`, checked against `@mysten/sui`'s own helper), reserving more than 0. A mainnet-masked one
     is `sui_other_network`; anything else (another coin's balance of the user, another address's) `sui_other_inputs`; one reserving 0, or an empty gas
     payment, `sui_no_gas_payment` (a new reason replacing `sui_address_balance`). The vault looks up only the coins
     on the providers; with the reservation alone it asks them the chain identifier only.
  3. **Q3, A: the wording is approved as written,** with one change: the gas-coin message is "This transaction’s gas
     coins aren’t on Sui testnet: build it again from a testnet RPC" (the house apostrophes). One new string comes with
     point 2: `sui_no_gas_payment`, "This Sui transaction names nothing to pay its fee from", approved by the Tech
     Lead on 2026-12-16 (relayed via the hana-id-decisions session).
- **Why.** Point 2: users with SUI in their address balance would otherwise be refused by a default build. The
  reservation adds no trust assumption: Sui masks its id with the chain identifier against cross-chain replay, and the
  validator unmasks it with its own and requires the field to exist and be the sender's (Sui's
  `crates/sui-types/src/coin_reservation.rs`), so a testnet-masked reservation names nothing on mainnet, checked
  offline. The user's spend stays bounded by the amount and the gas budget the window shows.
- **Rejected.** Keeping address-balance gas for phase 2 (Q2 A). A gas payment with no reservation and no coin (the
  ValidDuring form `tx.build` uses only for transactions without the gas coin): not a plain send's shape, refused.
- Address impact: **none** beyond D1103's new Sui addresses (the key rule itself unchanged).

Amends: D1103
