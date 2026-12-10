### D409. `access-setup <env>` makes the admin console's Access application and staff policies through Cloudflare's API; sandbox* staff sign in with Google, exact emails only
- Date 2026-11-05 · Status: **decided by the user** (2026-11-05: sandbox staff sign in with Google, exact emails only,
  no GitHub team for sandbox; session 1 h; no service tokens; the Free plan; the user makes the Zero Trust team and
  the Google login method in the dashboard); implementation choices: confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) · Built on `feat/access-setup`:
  `scripts/access-setup.ts`, `scripts/lib/access-setup.ts`, `scripts/lib/cloudflare-api.ts`,
  `scripts/lib/manifest-edit.ts` `setAdminAccess`, `scripts/lib/secrets.ts` `readOneLineSecret`, `.gitleaks.toml`
  (`cloudflare-access-token` in `hana-secret-file`); tests `scripts/test/access-setup.test.ts` (a mocked Cloudflare
  API; the script was not run against Cloudflare), `scripts/secret-scan-selftest.mjs` · Amends D88 for `sandbox*`
  envs and D284's "Worker-level Access to be turned on in the dashboard" · Enforces D408 (the free tier)
  for `sandbox*` · Number: written as D407 (D403 the highest on `develop`, D401–D406 possibly taken by branches in
  flight), renumbered D409 because D408 merged first; renumber at merge if another branch took D409 first.
- Context: `docs/operations.md` "Admin Worker" step 1 was dashboard clicks only (the workers.dev toggle, a policy by
  hand, the AUD copied by hand), with nothing to tell later whether the live policy still matched `admin.staffEmails`.
- Decision:
  1. **What Access holds, from the manifest's `admin` block.** One self-hosted application `Hana ID admin (<env>)` on
     `admin.origin`'s host (`domain` and one `public` destination), session `1h`, `http_only_cookie_attribute: true`,
     `same_site_cookie_attribute: lax` (the Worker's CSRF check is written for Lax), `app_launcher_visible: false`, and
     reusable Allow policies, attached in order, none with a service-token rule:
     - `sandbox*`: `Hana staff (<env>)` = include each `admin.staffEmails` address (`email` rules, exact), require the
       Google login method (`login_method`); allowed IdPs = Google only, `auto_redirect_to_identity: true`.
     - every other env (D88): `Hana staff GitHub (<env>)` = include `github-organization` `Hana-Technology` / team
       `hana-admins` (precedence 1), then `Hana staff (<env>)` as above (the exact-email Google fallback); allowed IdPs
       = GitHub and Google, no auto-redirect (Cloudflare skips the picker only with one IdP). Both policies' session
       is `1h` too.
  2. **Endpoints** (`/accounts/{account_id}` + …; Cloudflare API v4): `GET /access/organizations` (`auth_domain`, the
     team domain), `GET /access/identity_providers` (the login method of type `google`, and `github` outside
     `sandbox*`; none, or several without `--google-idp`/`--github-idp`, is refused with where to add it), `GET`/`POST
     /access/policies`, `PUT /access/policies/{id}`, `GET`/`POST /access/apps`, `GET`/`PUT /access/apps/{id}`; `GET
     /accounts` only without `--account-id`/`CLOUDFLARE_ACCOUNT_ID`. Policies are found by name, the application by
     host, public destination or name; it refuses two matches, a non-self-hosted match, duplicate policy names and an
     `all_workers` application (it would front the admin Worker with another AUD), and points out a Worker-level
     (`worker`) one. It never deletes anything and never creates a login method or the team.
  3. **The token**: `.secrets/<env>/cloudflare-access-token` (0600, one line, refused otherwise), an account API token
     with exactly "Access: Apps and Policies Edit" and "Access: Organizations, Identity Providers, and Groups Read" on
     the API's account, made the same day and deleted after use (`--check` needs only "Apps and Policies Read").
     It goes only into the `Authorization` header of an in-process `fetch` (`redirect: 'error'`). No response body is
     printed or put in an error: an error carries the HTTP status, up to three of Cloudflare's `code: message` pairs
     (trimmed, the token removed) and, for 401/403, the permission the call needs.
  4. **Modes**: dry run by default (reads, prints per object `create`, `update (what differs)` or `matches`); `--yes`
     creates or updates the policies, then the application (a PUT of the whole object), and prints the application
     id, the team domain and the AUD tag (none is secret); `--write-manifest` (with `--yes`) puts `accessTeamDomain`
     and `accessAud` into `envs/<env>.json` in place, keeping the file's formatting; `--check` compares the emails,
     sessions, IdPs, auto-redirect, policies attached and their order, cookie settings, the team domain and the AUD
     with the manifest and exits 1 on any difference. Retries: 429 for any method, a 5xx or a lost answer only for GET
     and PUT; a POST is never sent twice (a re-run finds what it made).
  5. **workers.dev**: a hostname application, not the dashboard's Worker-level toggle. Cloudflare documents
     self-hosted applications on a `workers.dev` hostname (developers.cloudflare.com/workers/configuration/cloudflare-access/);
     the Worker-level kind (`destinations: [{type: "worker", worker_id}]`) is API-able but needs the Worker's id, so the
     token would also need Workers Scripts Read, and it covers preview URLs and routes, which the admin Worker doesn't
     have (`preview_urls: false`, no routes on workers.dev; D284). For the admin Worker the two protect the same
     requests and both send the JWT with the application's AUD; the same script works unchanged on a production Custom
     Domain.
  6. **The free tier on `sandbox*`** (D408, asked for by the user the same day): before any request, more than 50
     `admin.staffEmails` (the Free plan's seats) is refused and more than 10 warned about; `freeTierProblems` refuses
     to write a sandbox policy with any include but an exact email (no domain, `everyone`, group or IdP-group rule), a
     requirement but the Google login method, or an application allowing any IdP but Google; `--check` labels a live
     non-email include or another allowed IdP as a free-tier breach (`(free tier, D408: …)`) and exits 1, and `--yes`
     puts it back; other login methods on the account (e.g. One-time PIN) are pointed out for removal. The script
     calls only the Access endpoints above, so it enables no other Zero Trust feature; seat usage and billing stay a
     dashboard check (D408).
- Why: one command per env that is repeatable and checkable, so a staff change or a stray dashboard edit shows up as
  drift; the dashboard keeps only what isn't worth scripting (the team, the login methods, the token).
- Rejected: the dashboard only (no drift check; the AUD copied by hand); the Worker-level toggle or `worker`
  destination (a wider token, a different kind per env); application-only (inline) policies (the update semantics of
  inline policies on an application's PUT aren't documented; reusable policies have their own CRUD); one policy mixing
  the GitHub team and the emails without a Google requirement in production (an email rule would then match any
  allowed IdP, against D88's "exact-email Google identities"); Terraform (another tool and a state file for two
  objects); a content rule in gitleaks for Cloudflare tokens (40 characters with no prefix: too generic; the default
  `cloudflare-api-key` rule catches one next to the word "cloudflare").
- Trade-offs: while it exists the token can change or delete any Access application and policy of the account
  (`docs/security.md`), so it is short-lived and deleted after use; reusable policies are account-wide, so their names
  carry the env; a PUT resets application settings the script doesn't manage to Cloudflare's defaults; an
  application made by the dashboard toggle isn't matched (only pointed out), so it is turned off first.


Amends: D88, D284
Superseded by: `packages/env/src/dashboard.ts`, `scripts/lib/access-setup.ts`: 1 h by default and always on production; `admin.accessSessionDuration` up to `8h` only in a dev env on testnet (D437) (was: D409: the admin's Access session is 1 h on every env)
