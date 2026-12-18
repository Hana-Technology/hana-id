### D1107. EVM preview: Arbitrum Sepolia as a probe-only candidate, its reader and checks
- Date 2026-12-16 · Status: **built on `feat/evm-preview-arbitrum-sepolia`, merged into `next` 2026-12-16 (PR 465) after its independent security review; deployed to sandbox-dev on 2026-12-17 as a probe-only candidate** (the builder's choices within D1102's answers) · Branch: `feat/evm-preview-arbitrum-sepolia` · Continues D976, D1096, D1101, D1102
- **Decision.**
  1. **Arbitrum Sepolia (421614) is a candidate chain, probe only**, as OP Sepolia: in core's `PREVIEW_CANDIDATE_CHAINS`
     with `blockSeconds: 1` (about 0.33 s a block, whole-second timestamps), `maxTxGas` 32,000,000 (D1102) and a new
     field, the chain's **family** (`'ethereum'` for Sepolia, Base and OP Sepolia; `'arbitrum'`). Not in
     `PREVIEW_CHAINS`, the manifest's list or any manifest: the window, the builds and deploy:env refuse it.
  2. **A second reader program for the Arbitrum family**, the same 10 header words and the same query loop (byte for
     byte), three words read otherwise: word 1 is ArbSys's `arbBlockHash(arbBlockNumber() - 1)` (the base block's
     hash), word 2 NUMBER (Nitro's L1 block number), word 8 ArbSys's `arbBlockNumber()` (no BLOBBASEFEE: it fails the
     whole call on Nitro). Each ArbSys call is a STATICCALL to 0x64 with at most 50,000 gas that must succeed and
     answer exactly 32 bytes, or the whole reader call reverts (no value from a failed call is ever used). The
     assembler now pushes jump targets in two bytes when a program passes 255 bytes (neither reader does; the
     Ethereum reader's bytes are unchanged).
  3. **The checks on Arbitrum**, each failing closed (`unavailable`, malformed): the base block's hash from ArbSys;
     `arbBlockNumber()` = N + 1; NUMBER = the base block's `l1BlockNumber`, which the header parser now reads strictly
     on an Arbitrum chain (refused if absent) and both providers must report the same (else stale); PREVRANDAO = 1,
     and no `prevRandao` is sent (Nitro ignores it); no blob base fee check.
  4. **The fee recipient on Arbitrum is always the sequencer**, `0xA4B000000000000000000073657175656e636572`
     (Nitro's `BatchPosterAddress`, `arbos/l1pricing/l1pricing.go`; it charges the L1 data fee only for that poster,
     and on its `master` of 2026-12-16 uses it outright for a call not executed on the chain), whatever the base
     block's `miner` (a block made from a delayed message has its L1 sender there), and COINBASE must read it back.
  5. **More gas for each read on Arbitrum**: 2,100,000 on top of the usual (50,000 for each ArbSys call, 2,000,000 for
     the L1 data fee Nitro takes out of a call's gas limit before it runs), the same for both reads: 8.8 million at
     the most, so a round at 32,000,000 (32 + 2 × 8.8 = 49.6 million) still fits the lowest provider cap seen, which
     the source checks per chain. The block-room check and the probe's gas checks use the chain's read size.
  6. **The probe** (every chain unless said): a tipped run (base fee plus as much again: the coin must fall by
     exactly the fee counted; falling by less is named as a tip the chain doesn't collect) and a data run (1,000
     non-zero, non-repeating bytes: the fee must match; on Arbitrum it prints the gas above 21,000 + 16 a byte as the
     L1 data gas), both required on a candidate like the base-fee run; a gap line (both latest blocks five times, for
     information); on Arbitrum the L1 price line (`ArbGasInfo.getL1BaseFeeEstimate()` on both endpoints: zero prints
     `L1 data fee: not exercised (the price is 0 today)` and the result line carries it) and a sequencer line (for
     information); its gas checks with the chain's read size and the sequencer as fee recipient; its intrinsic-gas
     replays, on Arbitrum, compare the receipt's gas less `gasUsedForL1` with a replay at a zero base fee (Nitro then
     charges no L1 gas), since a simulation estimates the L1 part from the unsigned call.
  7. **The Permit2 candidate pin** `0x055d90ff6146107f315c7c306b841138ec59c541a8e4e04df787c38ce400a1e4` is committed in
     `PERMIT2_CODE_HASHES` and its code in the probe's fixture, as the other pins, and marked awaiting the second
     person's re-derive in operations.md (Tenderly's gateway as the third source; Sourcify for the verified source,
     Blockscout's API having refused the design study's machine). It can reach no window before the chain moves to
     `PREVIEW_CHAINS`. No WETH pin (an upgradeable proxy; D1101).
  - **Measured on 2026-12-16 (about 09:00 UTC)**, read-only, both chosen providers: the L1 data price was **not** zero
    (600,588 wei a unit; the plan saw 0 at 07:20 to 08:10 UTC), so the probe's fee runs did exercise the L1 data fee:
    every run's coin fell by exactly the fee the engine counts, with 67 L1 gas on the plain base-fee run, 33 on the
    tipped one and 554 on the 1,000-byte data run, on both providers. D1102's Q2 stays as decided: the probe says each
    time whether it was exercised. PublicNode refused every intrinsic-gas replay (it keeps only recent state on this
    chain), so the probe fails that one line for it; everything else passed on both.
  - **After the independent review of PR 465** (fit to merge as a probe-only candidate, three switch-on blockers):
    gas at the first opcode on Arbitrum can't be made exact before signing (Nitro pads its L1 estimate inside the
    node, 256 units plus 1 %, and the real deduction is the compressed size of the signed transaction, whose signature
    doesn't exist yet), so it is switch-on gate A1 for the Tech Lead, not built; a pin no second person has
    re-derived goes on `PERMIT2_PINS_AWAITING_SECOND_PERSON` (Arbitrum Sepolia's today), which the pages' build
    refuses for any chain in `PREVIEW_CHAINS` and the build and deploy checks refuse in any env's `evm.preview`
    (gate A4); the probe's transfer search follows the head (back to it once 24 blocks behind) and replays each
    transfer on both endpoints at once, after which PublicNode passed in 4 of 4 full runs (about half had failed before) (no pass for "no old state": a run
    that finds none fails; gate A2); and the 8-block gap (about 2 s there) and untried Stylus contracts are gate A3.
- **Why.** Each Arbitrum check is as strong as the one it replaces (the design study's section 3); the sequencer
  constant makes a run charge the L1 data fee as a sequencer block does; a fixed read allowance keeps both reads
  identical and fails closed if it ever runs short.
- **Rejected.** One reader for both families with a runtime switch (one program per family is easier to review and
  pin); a read allowance by calldata size (a fixed one is simpler and still fits); the base block's own `miner` as fee
  recipient on Arbitrum (a delayed-message base block would leave the L1 data fee out of the run).
- Address impact: **none**.
