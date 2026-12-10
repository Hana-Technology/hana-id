### D388. DirectoryRpc as built: the admin application's Access check in the issuer, three reads, no `byUid`
- Date 2026-11-05 · Status: decided while building, confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) · Built: `apps/email-issuer/src/directory-rpc.ts`,
  `src/index.ts` (the export), `src/env.ts`, `scripts/gen-wrangler.ts`; `packages/console-core/src/directory.ts`;
  `apps/admin/scripts/gen-wrangler.ts` (`ISSUER`) · Source: D275 (confirmed with amendments), spec "Users and Support
  ID" → "Data path"
- Decision:
  - **The staff check** is `@hana-id/oidc`'s `AccessJwtVerifier` (the admin Worker's own: `type = 'app'`, `iss`, `aud`,
    expiry, `nbf`, a `sub`, an email, the certs never served stale) against three new issuer vars written by the
    issuer's `gen` from the manifest's `admin` block: `ADMIN_ACCESS_TEAM_DOMAIN` (`admin.accessTeamDomain`),
    `ADMIN_ACCESS_AUD` (`admin.accessAud`) and `ADMIN_STAFF_EMAILS` (`admin.staffEmails`, JSON). No new manifest field.
    The issuer's own `emailIssuer.access` (its staff routes' application) is a different AUD: its tokens don't open the
    directory. A missing, `UNSET` or malformed value, or unreachable certs, is `access_unavailable` (fail closed); a
    refused token `unauthenticated`; an email off the list `not_staff`. Neither writes an audit row.
  - **Methods**: `search`, `get`, `auditSince`. `byUid` is not built and not left for C15 either: D346 dropped the
    issuer's uid column and `IssuerRpc.uid` (code → user is the wallet directory's `end_users.support_code`).
  - **Answers**: `{ok: true, …}` or `{ok: false, code, error?, budget?}` with console-core's `DIRECTORY_CODES`. The
    admin BFF maps the issuer's `unauthenticated` / `not_staff` (a staff identity the admin Worker accepted: config
    drift between the two lists or AUDs) to `502 directory_refused` and `access_unavailable` (or a binding that throws,
    or no `ISSUER`) to `503 directory_unavailable`; the rest keep console-core's statuses.
  - **`auditSince`** takes `id` (rows after it, oldest first, as the spec's signature) or `before` (rows before it,
    newest first: the audit screen), exactly one, filtered by staff email and action, at most 200. It returns no end
    user's address (`detail` never holds one), so it takes no row budget and writes no audit row of its own.
  - The source test (`apps/email-issuer/scripts/test/directory-rpc-source.test.ts`) holds the module to SELECTs on
    `user_emails`, `user_email_apps` and `email_admin_audit` and one INSERT into `email_admin_audit`; to the `DB` and
    `RATE_LIMITER` bindings, its Access vars, `ENV_NAME` and `EMAIL_RL_KEY` (the keyed hash, D389); to value imports of
    `bytes.ts`, `limits.ts` and `log.ts` only (no signer, keys, KMS, challenge, mail, sender, handlers or deps module,
    directly or through another); and checks that no other module imports it (no route).
- Why: one verifier implementation for the admin Worker and the issuer, so the two checks can't drift in what they
  accept; the admin block already holds the three values, and a second copy in `emailIssuer` could disagree.
- Rejected: reusing the issuer's own `AccessVerifier` (no `type` check, a different cache); a new
  `emailIssuer.adminAccess` manifest block (a copy of `admin`'s).

