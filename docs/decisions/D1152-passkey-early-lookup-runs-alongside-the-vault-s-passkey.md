### D1152. Passkey early lookup runs alongside the vault's passkey check
- Date 2026-12-17 · Status: **accepted (the Tech Lead, 2026-12-17, in chat)** · Branch: `feat/passkey-early-lookup-parallel`
- **Decision.** A passkey sign-in's early lookup (`POST /v1/wallets/lookup`) is sent the moment the passkey's answer
  reaches the vault, beside the vault's own check of that answer, not after it (D1088 point 1 started the whole early
  part after the check). Only the lookup moves; its answer is held in the vault until the check passes:
  1. **Nothing reaches the page early unless the vault's check passes.** The vault keeps the answer
     (`packages/web/src/vault/early-held.ts`) and hands it to the early part only after the check passed for the exact
     proof the lookup carried. The early part then treats it as its own lookup: the early check, the release at the
     chain step (after the scope check), the key comparison, the confirm and the record write are as before. A failed
     check, a refused or removed passkey, a waiting removal (even after "keep", D1088 decision 4), a sign-up, a retried
     answer, an abort or a stopped page drops it unseen: no mark, no hook, no timing, no event. A page can't tell a
     dropped lookup from no lookup (a test compares what the page sees with instant sign-in off). This is about what
     the vault does with the answer: the server has already counted and recorded the lookup (point 5).
  2. **The server is unchanged.** The lookup still needs the exact proof text `/v1/login` gets, and an ordinary
     proof names the passkey's key, which the vault's check learns only from the chain. So the vault sends one lookup
     for each key the answer's ES256 signature verifies under (usually two; four, which is rare, gets no early lookup),
     built from the same claims, so the proof the check passes is one of them, character for character. The API checks
     each one as it always has, with one change: a candidate whose key has no record on chain gets the quiet
     `{known: false}` (request-log code `lookup_passkey_no_record`) in place of `/v1/login`'s `409 passkey_not_set_up`,
     so a good passkey sign-in no longer shows a red 409 in the vault frame's console. It is answered after the same
     proof checks and the session signature, before any budget, path read or `wallet_lookups` row. It reveals nothing:
     whether a (credential, key) pair has a record is public chain data (`get_passkey`), and `{known: false}` is
     already the answer for a sign-up, a removed passkey and a wallet with no record. Each sign-in's wrong candidate
     costs one Worker request, about 4 D1 reads, 1 Durable Object read, 2 NEAR `get_passkey` views and one slot of
     the vault's per-IP `fp-ip` limit (60 a minute). A sign-up (registering answer) and an RS256 passkey get no early lookup: the early part
     sends its own after the check, as before. Only the first answer is held: a retried answer's lookup goes after its
     check.
  3. **Order of side effects.** In the vault, no fingerprint write, confirm, withdrawal, report or provider read of
     the fingerprints starts before the vault's check passes; D1088's rule stays (the first sign-in writes, the second
     confirms, the third shows). The lookup itself is not free of effects at the server; that is point 5.
  4. **Timings.** The stages stay as they are. A new detail, `earlyLead` (pk_test_ apps only, added only if the record
     has room), is how long before the end of `verify` the held lookup was sent. It is there only when the early part
     took the held lookup.
  5. **What the server counts and records before the vault's check (accepted by the Tech Lead, option A, 2026-12-17,
     through hana-id-decisions).** For the candidate whose record exists, the lookup goes through every step it went
     through after the check before: it counts against the identity's lookup budget (`LOOKUP_IDENTITY_PER_HOUR`, 30
     an hour), the app's lookup budget and the session key's count (3; a count of `wallet_lookups` rows, so a removed
     passkey, which writes no row, doesn't add to it), and, for any wallet found in the directory, inserts a
     `wallet_lookups` row (with empty `chains` when the wallet has none, and the answer is then `{known: false}`; the
     alarm and the confirm filter on chains, so that row is harmless). That row is what the confirm, the discard report and the unverified report accept as proof
     of a lookup, and what the withdrawal alarm counts. Since this decision all of that happens before the vault has
     judged the answer, including for sign-ins the vault then refuses or holds back:
     - a waiting removal of the passkey, even after "keep" (no early part, so the row is never used);
     - a removed passkey (counted in the budgets, then answered `{known: false}` with no row: the removal is read
       after the budgets);
     - refusals only the vault makes: another env's passkey domain or web address (`origin_not_this_env`), an
       identity that isn't the passkey's own (`identity_unexpected`), the two providers disagreeing or failing;
     - a refused backup chosen at sign-up, and a first answer the window retried (the retried answer's own lookup is
       then counted too);
     - an abort or a cancel while the check runs.
     The vault still uses none of it: the early part, and so every confirm, report and write, starts only after the
     check passes. Misusing the row would need this sign-in's session key, which never leaves the vault. A sign-in
     that hits these cases uses a little more of its budgets, so a later early lookup can be refused sooner, which
     only means no early addresses.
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
