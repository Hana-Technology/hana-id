### D1152. Passkey early lookup runs alongside the vault's passkey check
- Date 2026-12-17 · Status: **accepted (the Tech Lead, 2026-12-17, in chat)** · Branch: `feat/passkey-early-lookup-parallel`
- **Decision.** A passkey sign-in's early lookup (`POST /v1/wallets/lookup`) is sent the moment the passkey's answer
  reaches the vault, beside the vault's own check of that answer, not after it (D1088 point 1 started the whole early
  part after the check). Only the read-only lookup moves; it is held in the vault until the check passes:
  1. **Nothing reaches the page early unless the vault's check passes.** The vault keeps the answer
     (`packages/web/src/vault/early-held.ts`) and hands it to the early part only after the check passed for the exact
     proof the lookup carried. The early part then treats it as its own lookup: the early check, the release at the
     chain step (after the scope check), the key comparison, the confirm and the record write are as before. A failed
     check, a refused or removed passkey, a waiting removal (even after "keep", D1088 decision 4), a sign-up, a retried
     answer, an abort or a stopped page drops it unseen: no mark, no hook, no timing, no event. A page can't tell a
     dropped lookup from no lookup (a test compares what the page sees with instant sign-in off).
  2. **The server is unchanged.** The lookup still needs the exact proof text `/v1/login` gets, and an ordinary
     proof names the passkey's key, which the vault's check learns only from the chain. So the vault sends one lookup
     for each key the answer's ES256 signature verifies under (usually two; four, which is rare, gets no early lookup),
     built from the same claims, so the proof the check passes is one of them, character for character. The API checks
     each one as it always has. A candidate with no record is refused at the proof check, before any lookup budget or
     the per-session-key count. A sign-up (registering answer) and an RS256 passkey get no early lookup: the early part
     sends its own after the check, as before. Only the first answer is held: a retried answer's lookup goes after its
     check.
  3. **Order of side effects.** No fingerprint write, confirm, withdrawal, report or provider read of the fingerprints
     starts before the vault's check passes; D1088's rule stays (the first sign-in writes, the second confirms, the
     third shows).
  4. **Timings.** The stages stay as they are. A new detail, `earlyLead` (pk_test_ apps only, added only if the record
     has room), is how long before the end of `verify` the held lookup was sent. It is there only when the early part
     took the held lookup.
- **Why.** It saves about 0.5 to 1 s (the vault's check, `verify`) toward D1088's target of short addresses 1 to 2 s
  after Face ID (a timed run had them about 3.5 s after). D1088 rejected this only because its wording said "after the
  passkey check". The rules above keep what that wording protected: nothing is shown or written before the check.
- **Rejected.** Starting the whole early part before the check (it would read, report and possibly release before
  the vault had judged the answer). Changing the lookup to accept something other than the exact proof, or reading the
  record on one provider first to pick the key (a server change, or a small saving for more code). Sending all four
  candidates in the rare four-key case (twice the extra requests for a rare case). A saved copy of the passkey's key in
  the browser to skip the extra request (more stored state; maybe later).
- Address impact: **none**. No path, key or derivation changes; the contract and the API are unchanged.

Amends: D1088
