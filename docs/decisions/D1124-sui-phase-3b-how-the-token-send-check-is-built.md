### D1124. Sui phase 3b: how the token-send check is built
- Date 2026-12-16 · Status: **decided by the builder within D1122 (implementation choices; the Tech Lead's answers 7 to 9 unchanged)** · Branch: `feat/sui-token-check`
- **Decision.**
  1. The gate and the hold in one change: `vault.ts` `suiTokenRules` sets `SubjectRules.suiTokenSends` (D1122 point
     18) only where the build has `sui` and `sui.preview`, and the window picks the token check for every decoded
     `send: 'token'` with the `sui` switch on, with or without providers (without: "couldn't check", Approve off).
  2. The window's hold is Solana's, made chain-neutral (`preview/held-check.ts` `heldCheck`, with the approved words
     `TOKEN_CHECK_TEXT`): Solana's check now runs on it unchanged, Sui's beside it. Limits: 8 s for the check, 8 s for
     Approve's re-check, which is the whole check again; the press goes through only when the fresh result is the
     same kind and doesn't hold. A result says only its kind: every other fact shown is in the signed bytes.
  3. Per provider: `GetServiceInfo` every time, `SimulateTransaction`, then `LedgerService/GetObject` of the recipient
     (read mask `object_id`, `object_type`). Only gRPC `NOT_FOUND` is "no object"; an answer must name the asked id;
     anything else makes that provider unavailable. The agreement's one retry asks the run and the recipient again (so
     three calls a provider, five at most; the plan said four, re-simulating only).
  4. The agreement: unavailable or more than 60 checkpoints apart first; both finding an object is lost, before any
     "can't check" or retry; the recipient reads differing is asked once more, then "disagree"; then phase 2's
     `agreeSuiRuns` unchanged, and a run both gave is held to the exact change.
  5. The exact change as the plan's 3.2, with these readings: the user's SUI entry is left out when the fee is exactly
     0, and the fee may be negative (more rebate than cost when many coins merge: the user's SUI then rises by exactly
     that); every merged coin must be there and deleted; a gas coin may be kept or merged; types are compared parsed
     (`canonicalSuiType`). An accumulator write (an address balance changed; no owner field shows it) is allowed only
     when the fee comes from the SUI address balance (no gas coin, or a coin reservation), at most one, with no owner
     before or after and not created or deleted, and only after its bytes are read (`parseAccumulatorWrite`): the
     sender's address, the type `0x2::balance::Balance<0x2::sui::SUI>`, a split, an integer value of exactly the fee
     (over 0). Anything else is not exact. (First built as "any accumulator write passes"; the security review of PR
     486 forged a run crediting another address 1,000,000,000 USDC through one and it read as exact.) If testnet's
     real runs report the draw in another shape, the probe's token run shows the balance form as not exact, and the
     rule is widened then, on evidence. A run that leaves out `object_type` on the
     split coin or the new coin is "can't check" (unavailable, `malformed`), never a guess; a mismatch elsewhere in the
     same run still makes it red.
  6. "Would fail" (both say so, whatever the cause) leaves Approve on with the amber line, as the plan's 3.3; at
     Approve's re-check a send that is now "would fail" holds that press once (a coin spent in another tab), and the
     next press goes through.
  7. The probe's token run is `scripts/lib/sui-token-probe.ts`, behind `--token-from` (and `--token-runs`, 20 by
     default): the plan's items 1 to 5 and 7; item 6 (what `tx.build` makes for a token in the address balance) stays
     3a's offline test, and the run prints only that balance's amount.
  8. **#482 and #486 ship in the same deploy.** The vault's gate (this PR) lets token sends through only where the
     window holds Approve; a 3a approval window still cached in a browser next to a 3b vault would show a token send
     with no hold at all. No risk today (no env has `sui`), but a deploy that switches Sui on must carry both, and the
     auth pages and the vault come from one build.
- **Why.** With the gate set the window's hold is the only stop before a signature, so it must fail closed in every
  state and be shared with Solana's, where it was reviewed. A recipient read that differs between providers is as
  likely to settle as a run that differs, so the retry re-reads it. An accumulator write moves an address balance that no
  owner field shows, so it is held to the one draw the send makes, read from its bytes. "Can't check" on a missing type keeps a
  provider that leaves a field out from passing anything.
- **Rejected.** A copy of Solana's window code for Sui (two holds to keep in step); re-simulating only at the retry
  (a lagging recipient read would end as "didn't agree"); any owner-less object or any accumulator write allowed
  unread (a shared object's write, or a credit to another address, would pass); reading a missing `object_type` as a match; holding Approve on "would fail" (the plan chose amber; a
  failed send costs only its fee, inside the budget shown).
- Address impact: **none**.
