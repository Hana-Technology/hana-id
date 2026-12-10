### D1004. The 7-day session cap (D999) is built in the contract; what the API must do before any sign-in asks for more than 24 hours, and the order
- Date 2026-12-09 · Status: **the contract's part built; the API's followers not built, listed here for the next
  piece** · Built: `MAX_SESSION_MS` (7 days) and `V1_MAX_SESSION_MS` (24 hours) in
  `contracts/hana-signer/src/sessions.rs`, the refusal text `Session expiry must be within 7 days`; the API's
  generated list and its tests of that text · Docs: `contract-interface.md`, `security.md`, `operations.md`,
  `mainnet-readiness.md` · Relates to D999 (the decision and its seven followers), D967, D973, D996.
- **In the contract:** a session may end up to 7 days after the block's time. A session opened by v1 code (no open
  time stored) is still counted as opened no earlier than its end less **24 hours**, the bound it was opened under
  (D999 item 5), so `set_sessions_valid_from_ms` judges it as before.
- **Order: the API before the contract accepts longer sessions.** The release that carries this branch's API
  changes is deployed first, then the contract upgrade. And before any sign-in **asks** for more than 24 hours, the
  followers below are deployed; until then the API's own bound stays at 24 hours and the longer cap is unused by
  Journear's flows. A direct caller of the contract can open a 7-day session from the upgrade on.
- **Corrected after the security review of PR 292 (2026-12-09): that order alone was not safe, and the API now is
  whichever order things deploy in.** The share's row is the API's only "one share per session key" check, and a
  dead share's row is deleted 24 hours after the share was made. From the first v6 block a directly opened 7-day
  session could create a share, have it revoked or expire, see its row pruned, and create a share again for up to
  six more days (a sign-out and the partner's session length defeated; identity tokens, not funds). **Built in this
  branch:** `sessionTooLong` in `apps/api/src/validate.ts`; `checkChainSession` (`identity/token.ts`: every route
  that takes an on-chain session) and `spentSession` (`vault/endpoints.ts`: share creation) refuse a session that
  ends more than `MAX_SESSION_MS` ahead, `403 session_too_long`. `MAX_SESSION_MS` is now "the longest session the
  API accepts", and `session-expiry-margins.test.ts` states the rule: the tombstone is never shorter than that.
  No session the API opened is affected (it ends at most 24 hours less a minute after the API's own clock). Not
  guarded: `/v1/derive` and `/v1/sessions/revoke`, which relay the contract's own calls and keep no API state.
  **So in the list below, items 1 and 3 are one change: raising the guard (`MAX_SESSION_MS`) and the tombstone go
  together**, and a test fails if only the first moves.
- **The exact list for the next piece** (none built here; no contract test needed any of them). *(2026-12-10:
  built in D1008, behind a per-env switch that is off by default; D1008 says how each item was done.)*
  1. `SHARE_TOMBSTONE_MS` in `apps/api/src/vault/cron.ts` (24 hours → 7 days): **first, and never after item 3.**
     A share's row must outlive its on-chain session. `apps/api/test/session-expiry-margins.test.ts` holds it at or
     above the API's `MAX_SESSION_MS`.
  2. The record of revoked shares: the "24 hours old" in `apps/api/src/vault/revoked-shares.ts` and migration
     `0044_revoked_shares.sql` follows the tombstone; D996's "what the key can still do" in `security.md` re-read
     for a 7-day session.
  3. `MAX_SESSION_MS`, `SESSION_EDGE_MARGIN_MS` and `SESSION_EXPIRY_ERROR` ("at most 23 hours 59 minutes") in
     `apps/api/src/validate.ts`, with the tests that state the bound (`session-expiry-margins.test.ts`,
     `passkey-login.test.ts`, `email-login.test.ts`).
  4. The email issuer's copy: `MAX_SESSION_MS` and its message in `apps/email-issuer/src/commitment.ts`.
  5. The app setting `session_ttl_ms`: the `CHECK (… BETWEEN 3600000 AND 85800000)` in
     `apps/api/migrations/0003_vault.sql` (a new migration that rebuilds the check), `MAX_SESSION_TTL_MS` in
     `packages/core/src/policy/validate.ts`, the vault's `min(session_ttl_ms, 23 h 50 min)` in
     `packages/web/src/vault/login.ts`, the console's setting. **Decided 2026-12-10 (D1005):** the cap on auto-approve
     consents (`maxConsentMs`) does not follow; it stays at 24 hours, and only the sign-in's length moves.
  6. Texts: `security.md`'s account of a stolen session and the vault's "10 minutes of headroom under the contract's
     24 h cap"; the playbooks that say sessions "derive again … for up to 24 h (`MAX_SESSION_MS`)" (the forged-key
     playbooks in `packages/playbooks/src/incidents.ts`); `api.md` (the share prune's "24 h (the contract's
     `MAX_SESSION_MS`)"), `integration.md`, `roadmap.md`'s row, `passkey-spec.md` "The margins".
  7. `mainnet-readiness.md` row 4.25: the signer's minimum balance sized for sessions that live 7 days.
  Not moving (D999 item 6): the 2-hour limit on the key in memory, Passport Home's 20-minute sessions, the exit
  client's 30 minutes.
- Address impact: none (a session's length is in no path and no derivation).

