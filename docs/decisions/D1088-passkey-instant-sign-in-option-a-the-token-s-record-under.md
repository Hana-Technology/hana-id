### D1088. Passkey instant sign-in: option A, the token's record under the passkey's own path
- Date 2026-12-16 · Status: **decided by the Tech Lead, 2026-12-16** (relayed through the hana-id-decisions
  session; every question as recommended); **built** on `feat/passkey-instant-signin`, not merged, not deployed ·
  Branch: `feat/passkey-instant-signin` · Relates to D1087 (the design study this decides from), D982 and D990 (instant
  sign-in, direction B; the window leaves at the chain step), D986 (held reports), D995, D1009 (quiet sign-in),
  D1040 (shared clients in the lookup), D966 (the 32 reserved bytes), D967 · Number note: the numbers on either
  side of this one are other branches'.
- **Decision.** A passkey sign-in gets instant sign-in by the same address record a Google sign-in uses, under the
  passkey wallet's own path `{scope}#passkey#{sub}#0` (option A of the study):
  1. **The vault** starts the same early part (`early-signin.ts`) once the passkey's answer passed its own check and
     every notice it led to was answered, from the passkey's identity and the exact proof text `/v1/login` gets. The
     one rule at the chain step as for a token (own path, no link; a sign-up carrying its backup counts as a link).
     After the key: settle, a mismatch the page was sent stops the sign-in (`wallet_check_failed`), and the record is
     written after the sign-in. No Google link is needed.
  2. **The API's lookup** (`POST /v1/wallets/lookup`) takes a passkey proof where it takes a token: passkeys on and
     the app signing in by passkey; the proof's form, audience, expiry and nonce checked with no chain read; the
     session key's signature; then the proof verified as `/v1/login` verifies it; a passkey whose removal is in force
     or due gets `{known: false}`. Every other rule is the token's.
  3. **Q2: the same rule as Google.** Short addresses from the third passkey sign-in: the first writes, the second
     confirms, the third shows them.
  4. **Q3:** the 32 reserved bytes in what a passkey signs stay zero.
  5. **Q4:** nothing early while a passkey notice (a waiting removal) is unanswered.
  6. **Q5:** no saved copy in the browser (option C) now; decided after A is measured.
  7. **Q6:** the baseline is measured (the relay, 6.4 to 7.7 s, is most of the wait; the passkey check about 1 s).
     Target: short addresses about 1 to 2 s after Face ID; full addresses unchanged. The per-app opt-in
     (`--early-addresses`) and every guard (both NEAR providers agree; held, disputed and withdrawn records; the member
     pin) apply to a passkey exactly as to Google.
  8. **No contract change.** `record_wallet_fingerprints` asks only for a live session of the path and its key's
     signature; `valid_provider` takes any provider name (a test now shows a passkey session recording).
- **Why.** The Tech Lead's rule for sign-in (2026-12-09): it must feel instant. A reuses everything instant sign-in
  already proved for Google, needs no contract upgrade and moves no address. On the local stack the early addresses
  reached the page about 0.5 s after the passkey click, with the key 5 s later.
- **Rejected.** B, the reserved bytes (a contract change and a council upgrade, for the same picture). C, a saved
  copy in the browser now (decided after A is measured). Starting the lookup before the vault's own passkey check
  (it might save about 0.5 to 1 s, but the decision says "after the passkey check").
- Address impact: **none**. No path, key or derivation changes: the record is written under the passkey wallet's
  existing path, the reserved bytes stay zero, and the contract is unchanged.
