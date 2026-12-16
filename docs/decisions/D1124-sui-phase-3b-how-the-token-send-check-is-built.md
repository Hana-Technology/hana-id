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
     that); every merged coin must be there and deleted; a gas coin may be kept or merged; an object with no address
     owner before or after is allowed only as an accumulator write (an address balance's bookkeeping, whose effect is
     in the balance changes); types are compared parsed (`canonicalSuiType`). A run that leaves out `object_type` on the
     split coin or the new coin is "can't check" (unavailable, `malformed`), never a guess; a mismatch elsewhere in the
     same run still makes it red.
  6. "Would fail" (both say so, whatever the cause) leaves Approve on with the amber line, as the plan's 3.3; at
     Approve's re-check a send that is now "would fail" holds that press once (a coin spent in another tab), and the
     next press goes through.
  7. The probe's token run is `scripts/lib/sui-token-probe.ts`, behind `--token-from` (and `--token-runs`, 20 by
     default): the plan's items 1 to 5 and 7; item 6 (what `tx.build` makes for a token in the address balance) stays
     3a's offline test, and the run prints only that balance's amount.
- **Why.** With the gate set the window's hold is the only stop before a signature, so it must fail closed in every
  state and be shared with Solana's, where it was reviewed. A recipient read that differs between providers is as
  likely to settle as a run that differs, so the retry re-reads it. Allowing exactly one kind of owner-less object keeps
  the rule exact without guessing which bookkeeping objects a node lists. "Can't check" on a missing type keeps a
  provider that leaves a field out from passing anything.
- **Rejected.** A copy of Solana's window code for Sui (two holds to keep in step); re-simulating only at the retry
  (a lagging recipient read would end as "didn't agree"); any owner-less object allowed (a shared object's write
  would pass); reading a missing `object_type` as a match; holding Approve on "would fail" (the plan chose amber; a
  failed send costs only its fee, inside the budget shown).
- Address impact: **none**.
