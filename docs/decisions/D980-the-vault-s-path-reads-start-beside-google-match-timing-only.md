### D980. The vault's path reads start beside google-match (timing only; D263's and D962's checks unchanged)
- Date 2026-12-08 · Status: **approved by the Tech Lead, 2026-12-08** (through the main session, with seven
  conditions, each shown below) · Built: branch `perf/signin-speed-safe`, after D979's commits, not merged, not
  deployed · Docs: `architecture.md` (the login's step 5), `context.md` (the fresh sign-ins section),
  `packages/core/src/timings.ts` (`verify`, `chain`) · Amends the timing in D263 (the path confirmed on both providers)
  and D962 (the member notice from the confirmed view), nothing else · Relates to D865 (the member notice), D979.
- **What.** A Google sign-in of an app with email login (where `matchGoogle` runs) starts its path reads right after
  the ID token's local check, beside google-match, in one round (`startEarlyPath`, `packages/web/src/vault/login.ts`):
  always `get_identity` of the token's identity on the vault's RPC; and only where the device's D263 pin names a root
  other than the identity itself (it opened a member's path last time): `get_identity` of the identity on each
  provider alone, of the root on each provider alone (once the first view names it, and only if that root's key is
  the pin's), and `get_account` of the identity (the member-link reading, D865/D962). Before D980 these were three
  rounds after google-match (the view; both providers; the account). An ordinary own-wallet user gets only the one
  `get_identity` early (and a local pin read, IndexedDB, no network).
- **When the early answers are used.** Only when google-match answered (`matched` set), left the identity the same
  (the same verified `who`), attached no link (`link === null`), and showed no screen (no follow-up notice written
  meanwhile), and only within `EARLY_PATH_MAX_AGE_MS` (5 s) of their start. Anything else (a switch to the email
  identity, case A or B, a failure, any screen, a slow google-match) drops them, and the path is read after
  google-match exactly as before. A link attached by google-match is judged only from reads made after its answer
  (`judgeLink` never sees the early set).
- **The seven conditions.**
  1. Every check still runs and gates: `identityOf`'s key check, `pathIdentity` (pending, unsupported), D263's
     `confirmPath` (the same function, judging the four early answers: both providers, every answer in, all agreeing),
     D962's member notice from the confirmed view, `checkPin`; `POST /v1/login` is sent only after all of them, and
     after google-match. Tests: `packages/web/test/vault/path-early.test.ts` (no `/v1/login` while google-match is
     held; the notice comes before it).
  2. Early results are used only as above; else dropped and read after (tests: google-match failing, a link attached,
     early reads too old).
  3. Freshness. What the contract re-checks when the transaction runs: a pending member is refused (the login panics);
     the path is the contract's own (from its state, not the vault's word): a vault that read an older state gets a
     CKD answer for another path, its pairing check fails, and D962's `movedPath` refuses a path moved to a root
     (`identity_unchecked`), so the notice can't be skipped that way; the token, nonce and session. What only the vault
     checks: the both-provider agreement (D263, against one lying RPC: timing doesn't matter to it, both answers come
     from the same moment); the member notice and its wording (`how` from `get_account`'s `auto`, which a member link
     keeps until it is removed). The window between a read and `POST /v1/login` grows by at most google-match's time,
     capped at 5 s (past that, read again); before D980 these reads already preceded the transaction by seconds (the
     notice's answer, the app key, the API's checks), and the contract's own checks close the gap where it matters.
  4. The early reads take their input only from the locally verified token (`provider`, `sub` of the checked ID
     token, its `aud` already checked) and the device's pin: the root read early is the one the first view names,
     and only when its key is the pin's. Nothing from google-match's answer (unverified at that point) reaches them.
  5. The both-provider rule is the same code (`confirmPath`). An early read that failed or timed out is dropped and
     retried live, so the codes are the same (`identity_unchecked`, `path_unconfirmed`, `path_disputed`), but a
     sign-in whose early read hit a transient failure gets a second try: where it used to end `identity_unchecked` or
     `path_unconfirmed`, it can now succeed if the live read answers. The early and live sets are never mixed:
     confirmPath judges either the four early answers (all in) or four live ones. Disagreements end as before (an
     early `path_disputed` set is judged as it is, never retried). Every early promise is settled (no unhandled
     rejection when they're dropped). Tests: early reads failing, the second provider unreachable, providers
     disagreeing.
  6. Timing stages keep their meaning; they are laps between marks, so overlap is never counted twice or negative: the
     early reads run inside `verify` (google-match's time) and only what is left of them when google-match answers
     falls in `chain`.
  7. An ordinary own-wallet user: only `get_identity` early (test).
- **New calls (when the early set is dropped):** the early `get_identity`, and for a pinned member the four
  confirming reads and `get_account`; free read-only views, no side effect. On every such sign-in where the vault
  keeps pins, the pin is read twice (once for the early round, once by `checkPin` as before; local, IndexedDB).
  After the security review of PR 236, a test pins the "showed no screen" condition: the account-mismatch consent
  round, then a match, reads the path again after google-match.
- **Saves** about one RPC round trip (~0.15 to 0.3 s) on every such Google sign-in, and two more (~0.3 to 0.6 s, as
  slow as the slower provider) for a member signing in again. Not measured.
- Address impact: **none.** No path, key, derivation input or contract changes.

