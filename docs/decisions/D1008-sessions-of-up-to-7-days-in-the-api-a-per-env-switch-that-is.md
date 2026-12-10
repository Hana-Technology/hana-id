### D1008. Sessions of up to 7 days in the API: a per-env switch that is off by default, the tombstone at 7 days everywhere, consents held at 24 hours
- Date 2026-12-10 · Status: **built, merged into `next` (PR 302), not deployed, on in no env.** The questions it
  left were decided by the Tech Lead on 2026-12-10 (below); mainnet stays its own readiness row (1.26) · Docs: `operations.md` "Longer sessions (up to 7 days): the switch
  and the order", `security.md` "Sessions of up to 7 days through Journear", `api.md`, `architecture.md`,
  `mainnet-readiness.md` rows 1.26 and 4.25, `roadmap.md`, `envs/README.md` · Relates to D999 (the decision), D1004
  (the list this builds), D967, D973, D996, D178.
- **Decided by the Tech Lead on 2026-12-10: auto-approve consents stay at 24 hours** when the session lasts 7 days
  (D999's open question). Built as `MAX_CONSENT_MS` (23 h 50 min) in `packages/core/src/policy/validate.ts`: a
  policy's `maxConsentMs` is at most min(the app's session length, that), and the vault caps a consent the same way
  it did. New: **the API enforces it too** (`apps/api/src/vault/consents.ts`): a consent that ends after `now +
  maxConsentMs` of the policy in force, plus 2 minutes for the vault's clock (`CONSENT_CLOCK_SLACK_MS`), is `400
  bad_expiry`. Before this the API held a consent only to the share's or session's end, which was the same thing
  while a session could not outlive a day; with a 7-day session a changed vault script could have stored a
  week-long consent.
- **The switch (chosen while building; none existed).** The manifest's `longSessions: { "enabled": true }`
  (`packages/env/src/schema.ts`; refused on any network but testnet, `longSessionsProblem`) makes `gen-wrangler`
  write the var `LONG_SESSIONS = "on"` for the API and the email issuer. Absent, `false` or any other value: off.
  **Off, nothing changes for a user or partner.** On:
  - a new session may end up to 7 days less 60 seconds ahead (`maxSessionMs(env)` in `apps/api/src/validate.ts`,
    used by `/v1/sessions`, `/v1/login`, and as the figure of the `session_too_long` guard in `checkChainSession`
    and `spentSession`); the email issuer takes a commitment that far ahead (`apps/email-issuer/src/commitment.ts`);
  - an app's session length may be set up to **7 days less 10 minutes** (604,200,000 ms; `sessionTtlMaxMs(env)`
    in `apps/api/src/vault/settings.ts`), by the console (which reads the limit from the API's answer,
    `settings.sessionTtlMaxMs`) or the CLI (which reads the manifest).
  Rejected: raising the constants outright (a deploy of the API would then ask for sessions the v5 contract
  refuses the moment an app's length is raised, and there would be no way to hold mainnet back); a D1 `env_settings`
  row flipped by staff (the order with the contract upgrade matters and a manifest change is reviewed and deployed,
  where a staff switch is one click); a per-app flag (a second thing to set for every app, with no reason yet).
- **The tombstone is 7 days in every env, whatever the switch** (`SHARE_TOMBSTONE_MS = LONG_MAX_SESSION_MS`,
  `apps/api/src/vault/cron.ts`): D1004's "items 1 and 3 are one change" is kept by never letting the row's life
  depend on a switch. A dead share's row now always outlives the longest session the contract can hold from v6,
  so a signed-out or ended sign-in stays refused (a second share, the identity token's mint) for its session's whole
  possible life whichever of the API, the contract and the switch is deployed first, and when the switch is turned
  off again. The cost: `vault_shares` holds about a week of ended sign-ins instead of a day. The rule's test
  ("the tombstone covers the longest session of every env") fails if either figure moves alone.
- **The app setting's database limit: migration `0046_session_ttl_week.sql`.** The `CHECK` on `apps.session_ttl_ms`
  goes from 85,800,000 to 604,200,000. Not by rebuilding `apps` (D1004 item 5 said "a new migration that rebuilds
  the check"): `apps` has children with `ON DELETE CASCADE`, and dropping it would delete them. Instead the two
  columns are added again under new names with the new checks, copied, **the copy checked inside the migration**
  (a row that differs makes it fail and change nothing), the old ones dropped, the new ones renamed. No value
  changes; the two columns end up last in the table. What an env accepts is the API's own range, so the wider
  database limit lets nothing through where the switch is off.
- **A stored length over the env's limit** (the switch turned off after an app was set longer) is served held to
  the limit (`effectiveSettings`), shown as stored, and does not block another setting's change: the API, the
  console and the CLI check the range only when the length itself changes.
- **D1004's list, item by item.** 1: done (7 days, every env). 2: the comment in `revoked-shares.ts` follows;
  migration 0044's comment is history and was left; D996's "what the key can still do" was re-read and two notes
  added in `security.md` (the reasoning holds, the windows are up to 7 days). 3: done per env; the margin
  (`SESSION_EDGE_MARGIN_MS`, 60 seconds) did not move; the long text is "expiresAtMs must be at least 1 minute
  and at most 6 days 23 hours 59 minutes from now". 4: done per env. 5: done as above; `MAX_SESSION_TTL_MS` in
  core is kept (the length a policy is validated against when none is given) and is no longer the consent's cap;
  the vault's own cap is the 7-day figure and the API serves it the env's. 6: the two playbook sentences now say
  "7 days once the contract is layout v6 (24 h before it)"; `security.md`, `api.md`, `architecture.md`,
  `roadmap.md` and `passkey-spec.md`'s row changed; **`integration.md` was not changed** (it is the partner's
  guide and every figure in it is still what a partner gets; it changes when the switch goes on in an env partners
  use). 7: row 4.25 notes it.
- **Not moved, on purpose:** the defaults a new app gets (`DEFAULT_SESSION_TTL_MS`, 23 h 50 min) and every
  existing app's stored length; the 2-hour limit on the key in memory; Passport Home's 20-minute sessions
  (`/v1/home/login` keeps the 24-hour bound's code path untouched); the exit client's 30 minutes; the 90 days a
  saved copy is kept and the 91 days of `revoked_shares`; the vault's list of other apps (24 hours); every
  per-session-key limiter (each is a fixed window, none assumed a session's length).
- **Open when this was built** (answered below): (1) should existing apps, and new apps, get 7 days once the
  switch is on, or does each partner choose; (2) mainnet: the switch is refused off testnet until decided
  (`mainnet-readiness.md` 1.26, with the other mainnet decisions; not asked here). Also noted then: the console's
  field is in hours, so 7 days read "167.83 hours".
- **Decided by the Tech Lead on 2026-12-10, after the merge; nothing of these four is left open.**
  1. **Apps stay at 23 h 50 min until each is raised, one at a time** (as built). No default moves and no
     migration moves an existing app.
  2. **The partner console shows the limit in days and hours, not "167.83 hours".** Built on
     `feat/session-7d-console-unit`: the row reads "How long a user stays signed in. 1 hour to 6 days 23 hours."
     where the env's limit is 7 days less 10 minutes (the two largest units, `durationWords`, as the console's
     other waits are worded; the 50 minutes are left out of the sentence and still accepted); the field's error
     reads "Enter 1 to 167 hours (6 days 23 hours)."; the action's refusal reads "The session length must be
     between 1 hour and 6 days 23 hours". With the 23 h 50 min limit all three read as before. **The field stays
     in hours** (one number, as before, and the same field for a 2-hour and a 7-day app): beside it, a length of a
     day or more is also said in days and hours ("hours (4 days 4 hours)"), so nobody divides by 24. Wherever a
     session length or idle timeout is shown (the app's pages, a viewer's settings, the review of a change), a day
     or more reads "6 d 23 h 50 min", never "167 h 50 min" (`sessionSpan`). Not changed: the staff CLI's
     `--session-ttl 167h50m` (a staff tool; it takes hours and minutes only). **A length that isn't whole minutes**
     (the hours field takes 23.99, which is 23 h 59 min 24 s; asked for 2026-12-10, it had read "86364 s") is
     rounded to the nearest minute for display only, in `apps/console/web/src/lib.tsx` (`duration` and
     `sessionSpan`, through `oddMinutes`), and marked: "about 23 h 59 min" on the app's pages and a viewer's
     settings. The review of a change (`pages/Action.tsx`) and the queued delay changes on the Upgrades page show
     it exactly, to the second ("23 h 59 min 24 s"), so a person approving sees what will be saved. The stored and
     sent value is never rounded.
  3. **Sign-ins made while the switch was on run out naturally if it is turned off** (as built): no enforcement
     point is held to the served limit, and Passport Home keeps showing them until their own end.
  4. **"The consent must end no later than its policy allows" is approved** as the API's `bad_expiry` text.
- **After the security review of PR 302 (2026-12-10), three additions.** (1) **A rollback floor**: an API from
  before this build prunes at 24 hours and guards at 24 hours, so rolling back while a longer session can be live
  lets a signed-out session's key make a share again in the session's last day. Once any app has a longer length,
  the API is not rolled back below this build until 7 days after the last longer session was opened; sooner only
  after the longer apps are set back and the 7 days waited out, or `set_sessions_valid_from_ms`
  (`operations.md`, in the section, at the deploy's rollback note and beside the batch C3 floor). (2) **Passport
  Home.** The apps read for a scope count an ended sign-in for 24 hours after the sign-in, as before
  (`HOME_ENDED_APP_LISTED_MS`), not for the row's 7 days. The reviewer also asked for Home's session length to be
  held to the env's limit like the `effectiveSettings` callers; **not done, on purpose**: Home decides "is this
  device signed in" with the app's stored length because the share actions do (`CAPPED_ABS` in
  `vault/shares.ts`, `settingsRefusal`, the identity token's share check), and with the switch on the two are the
  same number. Held to the served limit, a longer sign-in still running after the switch is turned off would
  vanish from Home while the vault still unlocks it, and the user could not sign it out. A test holds Home and the
  vault to the same answer. Ending such sign-ins at the switch-off instead (holding every enforcement point) is a
  larger change and a product choice; not made. (3) **A dead share's row holds no wrapped key**: `share_enc` is
  emptied by every revoking statement and, for shares that ran out, by the hourly cron; readers pass blank rows by
  (`security.md`). Done in the statements and not by a trigger, so no migration; a test reads the sources for a
  revoking statement without it. Checked and stated: **`policyId` does not depend on the session length** (it is
  the hash of the normalized policy alone), and a policy valid under a longer length is valid under 23 h 50 min,
  so turning the switch on or off ends no consent.
- **Order of deploys** (`operations.md`): migration 0046 and the API of this build (switch off) → the contract at
  v6 → the manifest's switch, with the email issuer and the API redeployed → apps given a longer length.
- Address impact: none (a session's length, a row's lifetime and a consent's end are in no path and no derivation).

