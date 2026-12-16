### D1077. The unlock checks the owner's end-every-session time: the Tech Lead's answers to the five questions
- Date 2026-12-15 · Status: **decided by the Tech Lead 2026-12-15 ("approve all as recommended"); built on
  `feat/unlock-sessions-valid-from` (migration 0050), merged into `next` 2026-12-15 (PR 422) and deployed to
  sandbox-dev the same day (tag `sandbox-dev-2026-12-15c`, migration 0050 applied); in no other env** · Branch: `feat/unlock-sessions-valid-from`
- **Decision.** The vault's unlock (page load and `wake`) and the touch stop handing `K_s` back for a session the
  owner's `set_sessions_valid_from_ms` ("end every session") has ended. That is the part of D999 that was never
  built, and the gap that PR 416 (7-day stays on sandbox-dev) holds long sessions for. The API keeps a copy of the chain's `sessions_valid_from_ms` in one
  D1 row (`sessions_floor`, per signer). Each share records its session's open time on the chain's clock
  (`vault_shares.session_opened_at`, read with `get_session_opened` when the share is made). A share is cut off when
  its open time is before the floor. A share with no open time (made before migration 0050, a v4 contract, or a read
  that failed) is cut off while `created_at` is before floor + 7 days + 2 minutes. This is the safe rule: it can only
  end more shares, never fewer. The cut-off condition sits in the statement that slides or wakes the share, so a raise
  that lands between the read and the counter move still refuses. A cut-off share is answered as any revoked share is
  (`410 share_revoked`), and it is revoked with its wrapped key blanked (D1008). After PR 422's security review: a
  consent's register and the auto-approve status carry the same condition (a cut-off share starts no auto-approval and
  its consent reads revoked at once), the open time is never taken past the API's now (a value past now + 2 minutes
  is NULL, one within that is held to now), and "refresh now" is audited with the staff member's email.
  The five answers, all (a):
  1. **When the chain can't be read.** Under 3 minutes since the last good read, the stored floor alone decides, with
     no chain call. From 3 to 15 minutes, the stored floor still decides at once and a refresh runs behind the answer
     (after PR 422's review: the design had the request read the chain itself, which could add seconds to an unlock).
     After 15 minutes (or with no row) the request reads `get_config` itself (1.5 s in all, every provider side by
     side), and with no good read unlock, wake and touch answer `503 sessions_floor_unavailable` ("try again"). Nothing is revoked and nobody
     is signed out: the vault treats it as "no answer". `share-status` never refuses: it says what the stored floor
     says. The sign-out routes (`revoke`, `revoke-all`, Home's) never read the floor or the chain.
  2. **How fresh.** The API's cron runs every minute (`* * * * *`; the 15-minute jobs keep their quarter hours and the
     hourly ones minute 0). It reads `get_config` from every RPC provider in the manifest on its own, and the highest
     good read wins: one lagging provider can't hide a raise. A good read has the right shape, comes from a block under
     60 s old, and is no more than now + 2 minutes. The stored value is never lowered (`MAX`). After a raise, a sweep
     revokes and blanks every cut-off live share in pages (`swept_ms` is written last; any run continues an unfinished
     sweep) and writes one `sessions_floor_raised` security event. Logs `sessions_floor_stale` at 3 and 15 minutes
     without a good read.
  3. **What the user sees.** The existing "signed out" (`share_revoked`). No vault change and no SDK release.
  4. **Order.** This is deployed before any app goes above 23 h 50 min. PR 416's hold and its docs rule stay
     until it is deployed on that env.
  5. **"Refresh now".** Staff run `pnpm admin <env> floor:refresh` after the owner's call executes. It reads the chain
     at once and sweeps, carries no value, and is a step in the playbooks (forged-active-key, the email policy alert,
     the email-key incident) and in `docs/operations.md`. Built as `AdminRpc.refreshSessionsFloor` (staff actor only),
     reached through the admin Worker's `POST /api/sessions-floor/refresh` with the staff member's own Access sign-in
     (`cloudflared access token`). The CLI can't call the API's RPC entrypoint itself, and Access takes no service
     token for staff routes, so this goes through the admin Worker where the design said "the CLI calls the job".
- **Why.** Without the check, a stolen but still-unlocked browser profile kept opening the wallet after the owner
  ended every session, until the share's own end: 23 h 50 min, or 7 days on an app raised under `longSessions`. Only
  the server refusing `K_s` binds a stolen profile, because the vault runs on the thief's machine. A row refreshed each
  minute keeps the unlock on its existing D1 statement, with no extra RPC on the normal path, so sign-in still feels
  instant. The 15-minute window bounds how long an RPC outage can delay the owner's lever, without stopping returning
  users on a short blip. The worst case after the owner's call is about 1 minute when healthy, a few seconds with
  "refresh now", 3 minutes with the cron stopped, and 15 minutes with every provider down. A tab with the key already
  in memory ends at its next contact (share-status about a minute, or the 2-hour wipe at most).
- **Rejected.** Reading the chain on every unlock: +0.3 s on every page load, and an RPC outage stops every unlock.
  A per-isolate cache: a new isolate has no value. A Durable Object holding the value: one more hop on every unlock.
  The watchdog pushing it: it is meant to stay independent, and runs every 5 minutes. A push or staff call carrying
  the value: whoever can push can end, or hide, every session; the chain stays the source. The vault checking it
  itself: it runs on the thief's machine. `created_at` alone with no open time: it lets a session opened before the
  floor pass when its share was made after it, or (with the margin on every row) signs out everyone who signed in up
  to 7 days after an emergency. The other options per question: (1b) 1 hour, (1c) never refuse; (2b) a Durable Object
  alarm, (2c) keep 15 minutes; (3b) a new "for your safety" reason (vault and SDK change); (4b) in parallel with long
  sessions; (5b) no command.
- **Deploy effect.** Migration 0050 goes before the API (`--require-migrations` checks it). Shares from before it have
  no open time, so if the env's `sessions_valid_from_ms` was raised in the 7 days before the deploy, the safe rule
  signs out those made within 7 days + 2 minutes after that raise. `docs/operations.md` has the pre-deploy read.
  While the safe rule applies, a share whose open time can't be read is refused (`404 unknown_session`). The sign-in
  then stays in that tab only (persistence `none`), and does not fail. Rolling the API back below this build reopens
  the gap; the migration stays (an older API ignores the column and the table).
- Address impact: **none**. No path, key or derivation is touched.
