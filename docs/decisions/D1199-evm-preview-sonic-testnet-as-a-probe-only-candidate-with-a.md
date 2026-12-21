### D1199. EVM preview: Sonic testnet as a probe-only candidate, with a Sonic chain family
- Date 2026-12-21 · Status: **built in this branch (the Sonic plan's piece S2), the engineering record; its independent security review found no blocking issue** · Branch: `feat/sonic-s2-preview-engine`
- Relates to D1197: where the preview runs (item 2) and Permit2 on Sonic testnet (item 3) are decided there.
- **Decision.**
  1. **Sonic testnet (14601) is a candidate, probe only.** It is in `PREVIEW_CANDIDATE_CHAINS`, not `PREVIEW_CHAINS` or the manifest's list. No env switches the preview on for it. Switching it on is piece S4, a later reviewed change.
  2. **A third chain family, `'sonic'`.** It uses the Ethereum reader byte for byte and the same checks, with Sonic's rules:
     - no `time` override is sent;
     - the simulated block must be exactly the base block's time + 12 s (`SONIC_SIMULATED_BLOCK_SECONDS`; a Sonic profile must say 12);
     - gas used is the real use plus a tenth of the unused gas, rounded down (`chargedGas`);
     - the blocks' `miner` is the zero address.
     Any other time fails closed.
  3. **Gas.** `MAX_TX_GAS[14601]` is 16,777,216, the engine's own limit. The room check uses each chain's own lowest provider cap (`PROVIDER_GAS_CAPS`: 31,000,000 on 14601, Sonic Labs' endpoint: a pool of 31,000,000 a request, counted on the gas charged, and at most 31,000,000 a call). A round's gas limits there come to 30,177,216, and no call is charged more than its limit.
  4. **The probe.**
     - It names 14601 and sends no `time` there.
     - The gas-cap check and the transfer replay expect the unused-gas charge. The replay must compare it on a real transfer that left gas unused (searched up to 1,200 blocks back); without one the probe fails "not proven".
     - It prints two information lines: the simulated block's time and the largest gas limit read.
     - Permit2 stays one isolated check. With no code at the address it reports `Permit2 missing` and fails, so the chain stays out. There is no "without Permit2" mode.
  5. **Permit2 and Sonic mainnet** follow D1197 items 3 and 2. For item 3, `docs/operations.md` "Sonic testnet" has the deploy command, and the probe's Permit2 line fails until the pin is in. Nothing in this piece runs on 146.
- **Why.** These rules were measured on 2026-12-21 from both keyless providers:
  - the time override is ignored, giving +12 with none, +1 or +77 asked;
  - the unused-gas charge rounds down;
  - Sonic Labs' endpoint gives a request's calls 31,000,000 in all, counted on the gas charged, and 31,000,000 at most to one call.
  As an `'ethereum'` entry, the chain would need a fake 12 s block time, and the probe's gas checks would fail on it. A family puts Sonic's rules in one place, and each fails closed if Sonic changes it.
- **Rejected.**
  - Sonic as a plain `'ethereum'` entry with `blockSeconds: 12`: the probe would fail, and the rule would look like a real block time.
  - The Permit2 options D1197 rejected (its item 3).
  - A 31,000,000 `MAX_TX_GAS`: the round would not fit under Sonic Labs' cap.
  - Sending a `time` that Sonic ignores.
- Address impact: **none**.
