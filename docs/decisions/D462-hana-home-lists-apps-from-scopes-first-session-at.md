### D462. Hana Home lists apps from `scopes.first_session_at`
- Date 2026-11-09 · Status: **decided by the user 2026-11-09** · Not built (batch H2) · Source:
  `docs/mainnet-readiness.md` 1.16
- Decision: Home's list is every scope with `scopes.first_session_at` set, and the wallet directory is a "your apps" overlay
  on it (D466).
- Options: (a) `session_markers`, as the readiness row proposed; (b) `scopes.first_session_at`; (c) the wallet directory only.
- Why (b) with (c) as an overlay: `session_markers` is written only while the scope's `first_session_at` is null, so later
  apps in a scope never get one. The directory is purged 30 days after a scope dies, exactly the shutdown case Home exists
  for. Home is keyed by scope anyway. It can over-list a scope whose first login failed, which is harmless.
- Amended 2026-11-09 (the owner's choice after H2's security review; exposure closed): the listing was per scope but its
  contents per app, so an unreleased app or staging origin in a scope with a login was visible to any Google account. Each app
  now has `apps.first_login_at` (migration 0016), written once on its first successful login, Google or email (`markFirstLogin`,
  only while the gate read it as null, so no write after the first; a failure is logged and the next login retries). Strangers
  see only apps with it set, in the list, a search, `?scopeId=` and `?appId=`, and a scope with none isn't listed at all. A link
  to an app with no login answers nothing to a stranger: nobody can have a wallet there. A scope's own users (`mine`) see all of
  its apps, marked or not, since the marker's write can fail and the directory is per scope, so it can't say which app they
  used. The backfill sets the earliest time proved by a session marker, a vault share, a user event, identity tokens or email
  sessions; any other app waits for its next successful login.


Amends: D98
