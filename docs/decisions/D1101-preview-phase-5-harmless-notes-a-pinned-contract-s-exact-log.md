### D1101. Preview phase 5: harmless notes, a pinned contract's exact log keeps an honest send quiet
- Date 2026-12-16 · Status: **decided by the Tech Lead 2026-12-16** (option B for the side effect found in PR 455's re-review, relayed via the hana-id-decisions session); built on `feat/evm-preview-phase-5`, merged into `next` 2026-12-16 (PR 455), deployed to sandbox-dev on 2026-12-17 (its after-deploy browser check is not yet recorded); security review passed (merge, 2026-12-16); **the two WETH9 code hashes re-derived by the Tech Lead as the second person on 2026-12-16** (relayed via the hana-id-decisions session: all eight reads matched, from `sepolia.gateway.tenderly.co`, `ethereum-sepolia-rpc.publicnode.com`, `sepolia.drpc.org`, `base-sepolia.drpc.org`, `sepolia.base.org`, `base-sepolia-rpc.publicnode.com`, and both Blockscout explorers showing WETH9 verified) · Branch: `feat/evm-preview-phase-5` · Continues D1096, D1100
- **Decision.** A partial run beside an exact card shows the amber line (PR 455's review), and any log naming the user
  makes a run partial, so an honest coin send to a contract that logs its sender went amber. The engine now knows
  the common harmless notes, strictly, on every window (a double-check's and an estimate's alike: a direct `deposit()`
  to a pinned WETH9 is a complete run on an estimate window too, without the warning that not every change was measured): an exact contract (its address on the chain and its runtime code's
  keccak-256, pinned in `packages/core/src/evm-preview/harmless-notes.ts` and checked by the provider probe on both
  endpoints, as Permit2's pin), the exact event signature and shape, and only when that contract's own balance read
  for the user rose by exactly the logged amounts. Never the app's word. Anything else still gets amber, and a pinned
  contract that also moves something unexpected is still red.
  1. Pinned now: WETH9's `Deposit(address indexed dst, uint256 wad)` on Sepolia (`0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14`,
     code `0xc864e106…026083`) and Base Sepolia (the OP Stack predeploy `0x4200000000000000000000000000000000000006`,
     code `0x83f731a1…cbb21`), each read 2026-12-16 from two public providers (equal), the code containing the
     Deposit topic itself (no proxy). A second person re-derives both before the merge (operations.md "Harmless notes").
     Base Sepolia's is an OP Stack predeploy a network upgrade can replace, and the engine reads no code at run time:
     the probe is re-run after each OP Stack upgrade there.
  2. **Not covered: a Safe's `SafeReceived`.** It is logged by the receiving Safe's own proxy, at any address, running
     whatever singleton its storage names: no exact contract to pin without reading code at run time (the engine reads
     none). Sends to a Safe keep the amber line; covering them needs its own design (reading the proxy's code hash and
     its singleton inside the run).
  3. No other common note found for a plain coin send on these chains.
- **Why.** Honest sends to the most common receiver that logs (a wrapped coin) stay quiet without trusting anything a
  request or a contract says about itself.
- **Rejected.** Accepting the amber line for every logging receiver. Matching by event signature alone (any contract
  could write it). Matching a Safe by its event (any contract could).
- Address impact: **none**.
