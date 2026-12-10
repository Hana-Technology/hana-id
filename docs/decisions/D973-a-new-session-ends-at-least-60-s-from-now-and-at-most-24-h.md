### D973. A new session ends at least 60 s from now and at most 24 h less 60 s, for every sign-in method
- Date 2026-12-07 · Status: **decided by the Tech Lead** ("yes", 2026-12-07, to the question D972 raised) · Built:
  `apps/api/src/validate.ts` (`SESSION_EDGE_MARGIN_MS`, `toCreateSession`), the passkey-only check removed from
  `login.ts`; tests `session-expiry-margins.test.ts` and the email, Home and passkey edge tests; not deployed ·
  Docs: `api.md`, `security.md` · Relates to D972 (choice 13), D967 (the 23 h 50 min session), batch B's server clock
- Decision: at `POST /v1/sessions`, `POST /v1/login` and `POST /v1/home/login` (every place a session's
  `expiresAtMs` is accepted for a new session; all three go through `toCreateSession`), for Google, email and
  passkey sign-ins alike, the session must end in `[now + 60 s, now + 24 h − 60 s]`. Before: `(now, now + 24 h +
  5 min]`. Home keeps its own 20-minute upper limit. Outside: `400 bad_request`, "expiresAtMs must be at least 1
  minute and at most 23 hours 59 minutes from now" (developer-facing, as the 400s beside it), nothing relayed.
- Why: the contract takes `(block time, block time + 24 h]` (`sessions.rs`) and its clock is the block's, a few
  seconds after the Worker's check. A session ending a second from now, or anywhere in the old five minutes past
  24 h, passed the API and was refused by the contract with the relayer paying; the old "+ 5 min" was written as
  clock-skew tolerance, but it only ever admitted requests the contract then refused.
- **Checked before the change: no real client is affected.**
  - **Every Journear page computes the session's end on the API's clock, not the device's** (the vault's `Clock`
    and the auth pages' `ServerClock`: `Date.now()` plus an offset taken from `serverTimeMs` in `GET /v1/app`,
    `GET /v1/home/config` and relay reads). A device clock minutes or hours off changes nothing; what is left is
    the round trip of the read that set the offset (well under a second) and any step of the device's clock after
    it, until the next API answer resets it.
  - **What they send:** the vault `now + min(the app's session length, 23 h 50 min)`, so at most 9 minutes inside
    the new upper edge, and at least 1 hour (the shortest session an app can set); the export window and Passport
    Home's wallet opening 15 minutes (the API's limit for Home is 20).
  - **The SDK computes no session end** (the hosted pages do): no SDK change, no release note, nothing in
    `integration.md`, which describes `expiresAtMs` only as a value the partner reads.
  - **The email issuer** takes the same field earlier, inside the commitment of the code request, with its own
    check (`(now, now + 24 h + 5 min]`, `apps/email-issuer/src/commitment.ts`). Left as it is: the session is
    opened later at the API, which applies this rule; tightening the issuer would only refuse earlier for a
    hand-written client. To do with the issuer's next change if wanted.
  - **Slow people are not affected either.** The vault gives a sign-in up after 5 minutes (`LOGIN_PENDING_MS`), so
    an app's session reaches the API with at least 55 minutes left. On the 15-minute pages (the export window,
    Home) a Google sign-in is given up after 5 minutes too (`EXPORT_LOGIN_LIMIT_MS`, `HOME_EXPORT_LOGIN_LIMIT_MS`),
    leaving at least 10. **Their email route is not under that limit** (corrected after the review of PR 220): the
    code lives 10 minutes and a resend keeps the first expiry, so such a session reaches the API with about 5
    minutes left at the least. Still far from the 60-second band: no page can send a session inside either one.
  - **Others:** the smoke client (1 hour, on the device's clock: affected only with a clock 59 minutes slow) and
    the e2e stacks (1 hour and more) are far inside.
- **Follow-ups recorded, not built now:**
  - (a) **The pages' resend margin.** The vault's `RESEND_MARGIN_MS` (30 s, `packages/web/src/vault/login.ts`) and
    `chain-login.ts`'s `canResend` allow a login to be sent again until 30 s, or any time, before the session's
    end; to stay in step with this rule they should stop 60 s before it. It needs an SDK and pages release, and
    cannot happen in practice today (a session has minutes left at the least when a resend is possible).
  - (b) **The email issuer's lower bound.** Its commitment check should ask that the session ends after the code's
    life plus 60 s (today: any time after now), so a code is never mailed for a session the API will refuse. With
    the issuer's next change.
- Alternatives: clamp instead of refuse (the session's end is inside the nonce the token commits to and inside the
  session key's signature: the API cannot change it); a smaller margin (the block is usually 2 to 5 s behind, but
  under RPC failover the relay can take tens of seconds: 60 s is the margin the passkey path already used).
- 2026-12-08: **deployed to sandbox-dev** (PR 220, in `develop` @ `11f0c820`; `operations.md` "What sandbox-dev
  runs").
- Address impact: **none.** No path, key or nonce form changes; only which requests are relayed.

