### D1199. EVM preview: Sonic testnet as a probe-only candidate, with a Sonic chain family
- Date 2026-12-21 · Status: **built in this branch (the Sonic plan's piece S2); Permit2 per the Tech Lead's answer to the plan's question 3 (A, 2026-12-21); awaits an independent security review** · Branch: `feat/sonic-s2-preview-engine`
- **Decision.**
  1. **Sonic testnet (14601) is a candidate, probe only.** It is in `PREVIEW_CANDIDATE_CHAINS`, not `PREVIEW_CHAINS` or the manifest's list. No env switches the preview on for it. Switching it on is a later, reviewed piece (S4).
  2. **A third chain family, `'sonic'`.** It uses the Ethereum reader byte for byte and the same checks, with Sonic's rules:
     - no `time` override is sent;
     - the simulated block must be exactly the base block's time + 12 s (`SONIC_SIMULATED_BLOCK_SECONDS`; a Sonic profile must say 12);
     - gas used is the real use plus a tenth of the unused gas, rounded down (`chargedGas`);
     - the blocks' `miner` is the zero address.
     Any other time fails closed.
  3. **Gas.** `MAX_TX_GAS[14601]` is 16,777,216, the engine's own limit. The room check uses each chain's own lowest provider cap (`PROVIDER_GAS_CAPS`: 31,000,000 on 14601, Sonic Labs' per-call cap). A round there takes 30,177,216.
  4. **The probe.**
     - It names 14601 and sends no `time` there.
     - The gas-cap check and the transfer replay expect the unused-gas charge.
     - It prints two information lines: the simulated block's time and the largest gas limit read.
     - Permit2 stays one isolated check. With no code at the address it reports `Permit2 missing` and fails, so the chain stays out. There is no "without Permit2" mode.
  5. **Permit2 (question 3, answer A).** The Tech Lead deploys the standard Permit2 on 14601. `docs/operations.md` "Sonic testnet" has the exact `cast send` step. It proves the salt and init code from Sepolia's own deploy transaction with the CREATE2 address, and sets the expected code hash, `0x87480a3e…cdfc7`. After the deploy, the pin is re-derived as for every chain.
  6. **Sonic mainnet (146).** Nothing in this piece (question 2: it is designed separately, with the Sonic-start swaps).
- **Why.** These rules were measured on 2026-12-21 from both keyless providers:
  - the time override is ignored, giving +12 with none, +1 or +77 asked;
  - the unused-gas charge rounds down;
  - Sonic Labs caps a simulated call at 31,000,000.
  As an `'ethereum'` entry, the chain would need a fake 12 s block time, and the probe's gas checks would fail on it. A family puts Sonic's rules in one place, and each fails closed if Sonic changes it. Pinning the standard Permit2 keeps one rule for every chain.
- **Rejected.**
  - Sonic as a plain `'ethereum'` entry with `blockSeconds: 12`: the probe would fail, and the rule would look like a real block time.
  - Teaching the preview "no Permit2 on this chain" (question 3, B): more code, and it would turn amber the day anyone deploys Permit2.
  - A 31,000,000 `MAX_TX_GAS`: the round would not fit under Sonic Labs' cap.
  - Sending a `time` that Sonic ignores.
- Address impact: **none**.
