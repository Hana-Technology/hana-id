### D999. The contract's longest session becomes 7 days, in the same contract upgrade as passkeys (layout v6)
- Date 2026-12-09 · Status: **decided by the Tech Lead, 2026-12-09** ("yes to 7 days, going into  same contract
  upgrade as passkeys.") · Built: **nothing on this branch.** This branch changes no method of the contract; the cap
  is a change to `create_session` and `create_session_and_derive`, and goes with piece 3, which carries the layout
  change and the governed upgrade · Docs: `passkey-spec.md` (piece 3's list in the build plan, with a dated note) ·
  Relates to D967 item 3 and its reasons (the stay-unlocked window was lengthened to 23 h 50 min inside the on-chain
  session, and "the 7-day window (a share outliving the chain session) was looked at and not chosen"), D178 (share
  tombstones), D610, D971, D973 (the session's end at the API), D998.
- **What changes in the contract (piece 3):** `MAX_SESSION_MS` in `contracts/hana-signer/src/sessions.rs` (24 hours
  today) becomes 7 days, and the refusal text `Session expiry must be within 24 hours` changes with it.
- **What must follow it, or the longer session is unsafe or simply unused.** Listed here so piece 3 and the API's
  piece carry each one; none is done:
  1. **The share's tombstone.** `SHARE_TOMBSTONE_MS` (`apps/api/src/vault/cron.ts`, 24 hours) is "the contract's
     longest session: no session outlives its share row by more". A revoked or expired share's row must stay for as
     long as its on-chain session can live, because the identity token's mint refuses a dead share only while the
     row exists. It becomes 7 days with the cap, in the same deploy or before it, never after. The record of
     revoked shares (D996, merged into `next` the same day) begins where the row is pruned: the "24 hours old" in
     `apps/api/src/vault/revoked-shares.ts` and migration `0044_revoked_shares.sql` follows the tombstone, and D996's
     reasoning about a kept session key ("what the key can still do" in `security.md`) is to be re-read with a
     session that can live 7 days.
  2. **The API's own bound on a session's end** (`MAX_SESSION_MS` and the 60-second margins in
     `apps/api/src/validate.ts`, D973), which mirrors the contract's.
  3. **The app setting `session_ttl_ms`**: capped at 23 h 50 min by a `CHECK` in the database
     (`migrations/0003_vault.sql`), by `MAX_SESSION_TTL_MS` in `packages/core/src/policy/validate.ts`, and it is at
     once the on-chain session's length, the server share's absolute life, the saved record's end and the cap on
     auto-approve consents (`maxConsentMs`). Whether all four follow to 7 days or only the first three is a
     question for the Tech Lead before it is built (a 7-day auto-approve consent is a different thing from a 7-day
     sign-in).
  4. **D967's two reasons against 7 days no longer apply as written**, because the chain session itself is then 7
     days: a share no longer outlives it. What does change: a stolen session key (with its share) is useful for up
     to 7 days instead of 1, bounded as today by `max_uses`, by revocation and by the owner's lever that ends every
     session at once (`set_sessions_valid_from_ms`). `security.md`'s account of a stolen session is rewritten with
     the change.
  5. **Sessions opened before the open time was stored** fall back to "opened no earlier than expiry less
     `MAX_SESSION_MS`" (`opened_no_earlier_than`, `sessions.rs`). That fallback must keep the old 24 hours for those
     sessions, or `set_sessions_valid_from_ms` would judge them by a bound they were never opened under.
  6. **The 2-hour limit on the key in memory** (D967) and Passport Home's 20-minute sessions
     (`HOME_SESSION_MAX_MS`) are not session-length settings and do not move.
  7. The texts that say "24 hours" to people and partners (`api.md`, `integration.md`, `contract-interface.md`, the
     console's setting), the API's generated list of the contract's refusals (`apps/api/src/passkey/signer-panics.ts`
     holds `Session expiry must be within 24 hours`), and the contract's and the API's tests of the bound.
- **Why in the passkey upgrade:** one governed upgrade and one rehearsal instead of two; the passkey change already
  touches the two session methods.
- Address impact: **none** (a session's length is in no path and no derivation).

