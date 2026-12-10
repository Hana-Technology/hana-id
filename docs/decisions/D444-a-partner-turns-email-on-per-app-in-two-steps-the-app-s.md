### D444. A partner turns email on per app in two steps: the app's setting, then the scope's email client on chain
- Date 2026-11-09 · Status: decided while building, confirmed by the user 2026-11-09 · Built on `feat/email-login-9`: `apps/console/src/email.ts`, `actions.ts`
  (`app.settings` `loginMethods`), `writes.ts` (`GET …/email`, `off` `what: 'email'`), `web/src/pages/app/EmailLogin.tsx`;
  `apps/api/src/changes/settings.ts`, `views.ts`; console-core `updateSettingsInput`, `turnOffInput`, `AppDetail.settings.loginMethods`,
  `AppSummary.emailOn`
- Decision: email login is per app (`apps.login_methods`) and needs the scope's client `("email", "email:<scope>")` on chain.
  Step 1: an owner turns the app's setting on with a fresh sign-in (`app.settings`, `loginMethods: 'google,email'`; the
  API's `updateSettings`; only with an email issuer bound). Step 2: an on-chain owner proposes `AddClient` (D447, timelocked);
  once it unlocks anyone executes it from the page or the Scope page. Email starts only when both hold; the issuer and `/v1/app`
  already require both. Turning off is a kill switch (`turnOff` `what: 'email'`: a second click, no sign-in, a frozen org
  too), immediate, for that app only. Removing the scope's client is a separate `remove_client` (immediate, fresh sign-in),
  offered only with no other app of the scope using email (the client is per scope).
- Why two steps: the client proof exists only once an active app of the scope has email on (the issuer's check, tokens
  review L6), so the setting goes first; a fresh sign-in can't commit to the settings digest and the owner-action digest at once.
- To confirm: "guarded like an origin change" (D32) is met by the fresh sign-in, the record in `app_changes`, and the chain's
  timelock on the client. A second app of a scope whose client already exists takes effect right after step 1, with no
  delay (that scope's users can already use email in another of its apps).
- Rejected: one fresh sign-in over both digests (the contract checks an owner-action nonce over its own args; a combined
  digest is a contract change); a 24 h D1 delay for the setting (the client's timelock is the delay that matters, and D1
  alone gives no access).
- Amended 2026-11-09 (branch `fix/batch-9-review`, batch 9's security review L3): the no-delay rule stands, and an out-of-band
  notice is added. Every `settings.changed` row with `loginMethods` gets a mail of its own to the alias and the org's security
  contacts: what changed, which app, and how to undo it (any owner, the app's Email login page, at once, no fresh sign-in). Both
  directions, and staff changes as well as a partner's, since the API writes the row. **The path:** the review asked for the origin
  change's `change_pending` path, but that is the guarded-change lifecycle: `guarded_changes.kind` is CHECK-limited to three kinds
  (a D1 table rebuild), and its ack starts a delay and issues a cancel token, neither of which applies to a change already in force.
  The notice instead rides the same 5-minute cron's `app_changes` feed, which already mailed these rows as a bare digest line: same
  sender, recipients as `change_pending` (alias and contacts), the run's call budget (D280, D380), a cursor that moves only past
  accepted sends. So it is at-least-once and after the fact. `src/feed.ts`, `email/messages.ts` `loginMethodsChanged`.

