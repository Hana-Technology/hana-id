### D404. Dev envs may run on Custom Domains (one registrable domain allowed); an env moves to another Cloudflare account by a scripted procedure; testnet moves to company accounts
- Date 2026-11-05 · Status: **testnet moves to company accounts, decided by the user** (2026-11-05: Cloudflare, Neon
  and the Google Cloud project that owns the OAuth clients, from the personal accounts; timing to be agreed with the
  colleague; pending in `docs/mainnet-readiness.md` row 4.21 and `docs/operations.md` "Moving an env to another
  Cloudflare account"). Custom domains for the dev envs: recommended by the user. The tooling and the runbook as built
  on `feat/account-migration`: **confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code)** · Built: `packages/env/src/cloudflare.ts` (`accountIdFields`,
  `customDomainPlacement`), the manifest's `cloudflare.accountId` (`schema.ts`), `apiPlacement` in
  `apps/api/scripts/gen-wrangler.ts`, `issuerPlacement` in `apps/email-issuer/scripts/gen-wrangler.ts`, the watchdog's
  Custom Domain, the demo's `HANA_DEMO_ORIGIN`, `account_id` in every `gen`; `scripts/env-secrets.ts`,
  `scripts/d1-move.ts`, `admin <env> issuer:iss` (`scripts/lib/admin-owner.ts`); tests in each package
  (`packages/env/src/cloudflare.test.ts` with the fixture `custom-domain.fixture.ts`, the gen tests,
  `scripts/test/env-secrets.test.ts`, `d1-move.test.ts`, `admin-owner.test.ts`) · Number: D403 was the highest on
  `develop` when written; `feat/sandbox-dev-dashboard-blocks` may take D401–D402 and other branches started at the
  same time: renumber at merge if another branch took D404 first.
- Context: sandbox-dev runs on the user's personal Cloudflare account (`*.tingtc.workers.dev`), so every origin, the
  email `iss` and the identity token's `iss` name that account's `workers.dev` subdomain; the ledger is in a personal
  Neon organization and the OAuth clients in a personal Google Cloud project.
- Decision:
  1. **What a dev env may be served on.** Each Worker's placement follows from its origin in the manifest: a
     `workers.dev` origin is the Worker's own `workers.dev` URL (dev envs only, as before); any other https origin is a
     Cloudflare Custom Domain (`routes: [{pattern: <host>, custom_domain: true}]`, `workers_dev: false`,
     `preview_urls: false`) on a zone of the Worker's account. Already so for the page, console, console-auth, files
     and admin Workers; new for the API (`apiUrl`, then a bare origin; before, its config had no route at all and only
     a `workers.dev` API could be reached), the email issuer when `emailIssuer.url` is not on `workers.dev` (before,
     such a URL deployed with neither a route nor a `workers.dev` URL), the watchdog when `watchdog.url` is not on
     `workers.dev`, and the demo (`HANA_DEMO_ORIGIN`, required when the API isn't on `workers.dev`). A loopback or
     `workers.dev` API adds nothing, so sandbox-dev's generated configs are unchanged.
  2. **Which account.** An optional `cloudflare.accountId` (32 hex) is the account of every Worker but the watchdog;
     every `gen` writes it as `account_id`, and refuses a shell `CLOUDFLARE_ACCOUNT_ID` naming another account than the
     manifest's for that Worker (the watchdog's `watchdog.cloudflare.accountId` included), so a shell left on the other
     account during a move can't deploy a Worker or a secret there. The schema refuses `cloudflare.accountId` equal to
     the watchdog's (D86). Without it nothing changes (wrangler's login or `CLOUDFLARE_ACCOUNT_ID` decide).
  3. **Sites.** A dev env (`local*`, `sandbox*`) may put every origin under one registrable domain (`api.`, `vault.`,
     `auth.`, `email.id-dev.hanawallet.io`): the schema's dev-env exemption (D38) is unchanged and covers it, and a
     test pins it. There the vault is same-site with the pages that show content and with the API, so desktop
     browsers don't guarantee it its own process (`docs/security.md` (j)), and nothing may set a domain-wide cookie on
     that domain. Production is unchanged: `vaultOrigin` on a different site from `authOrigin`, `apiUrl` and every
     dashboard origin (the schema refuses the same layout under a non-dev name, tested), so production needs the
     vault's own registrable domain beside the user-visible one.
  4. **The move** (`docs/operations.md` "Moving an env to another Cloudflare account"): the env is re-created on the
     new account (Cloudflare moves no Worker, D1, Durable Object, Hyperdrive config or R2 bucket between accounts, as
     far as its docs show), its origins put on Custom Domains so the next move keeps them; the watchdog stays on its
     own account. Order: freeze and Time Travel bookmarks; the manifest in one commit (URLs, account id, both `iss`);
     new D1s (never `migrations apply`d); the new email `iss` beside the old one on chain; `d1-move` each database
     before any Worker runs there; `gen` with the new ids; deploys (API, pages, issuer, then the dashboard Workers);
     `env-secrets --yes`; `deploy-check --d1`; Google redirect URIs; the watchdog's redeploy; the demo's origin; a
     smoke test comparing two recorded test users' addresses; then the old Workers deleted and the old `iss` removed.
  5. **Tools.** `env-secrets <env> [--worker …] [--yes]` lists every Worker secret with its source in
     `.secrets/<env>/` (present, 0600, well-formed) and uploads them through wrangler's stdin, refusing while a
     required one is missing (never invented) or a Worker's generated config names another Worker or account.
     `d1-move <env> --db api|issuer|watchdog|console --from-account … [--to-account …]` exports (0600, never
     overwritten), imports only into a database with no table (the export carries the schema and `d1_migrations`, so
     `migrations list` stays right), and compares every table's rows in the export, the new database and the old one
     now; wrangler runs in an empty scratch directory with each side's account and token or profile, so no generated
     config can bind a name to the other account's id. `admin <env> issuer:iss <provider> --add|--remove <iss>` reads
     `get_issuer` and sends the whole list in one `set_issuer`; it refuses a 5th value, the last value, Google's values
     and the `iss` the manifest's issuer signs with.
  6. **No derivation change, no address change.** Nothing here changes how a key or a path is derived. Evidence: the
     path is `scope#provider#sub#key_index` (`contracts/hana-signer/src/sessions.rs`, `format!("{}#{}#{}#{}",
     scope_id, path_provider, path_sub, key_index)`), the provider is the one `iss_index` maps the token's `iss` to
     (`issuers.rs` `verify_token`), and `set_issuer` maps 1 to 4 `iss` values to a provider, keeps its keys and refuses
     an `iss` another provider uses (`issuers.rs` `set_issuer`, `MAX_ISS_VALUES = 4`); identities and links key on
     `(scope, provider, sub)` (`links.rs` `ik`); the email `sub` is HMAC(K_sub, label ‖ 0 ‖ normalized address)
     (`packages/email/src/sub.ts` `emailSub`), with no `iss`, origin or account in it. So moving the issuer's URL keeps
     every address as long as the new `iss` is added to provider `email` first and K_sub, `USER_ID_KEY` and
     `IDENTITY_SUB_KEY` come from their files.
  7. **What users see**: logged out once (sessions, vault state and device tickets live in the old origins' storage);
     addresses unchanged; logins and codes in flight and the Durable Objects' limiter counts lost. Partners: the new
     `vaultOrigin` in their CSP, the SDK release with the new origins, `{authOrigin}/login/callback` on their own Google
     clients, the identity token's new `iss` and JWKS.
  8. **Neon and Google Cloud.** The ledger's project is transferred to the company's Neon organization (connection
     strings unchanged, per Neon's docs) rather than re-created; the OAuth clients' Google Cloud project is migrated
     into the company's organization (project ID and number unchanged, per Google's docs; client ids to check after)
     or given company Owners, never replaced (new client ids would need new chain registrations).
- Why: origins that don't name an account survive the next move; the files in `.secrets/<env>/` are the only copies of
  every secret, so the move has to start from them and list what is missing rather than generate it; a pinned
  `account_id` and the shell check turn a wrong-account deploy into a refusal; an export imported whole keeps the
  schema, the data and `d1_migrations` consistent; the contract's multi-`iss` issuers make the URL change a two-step,
  address-neutral owner action.
- Rejected: staying on `workers.dev` on the new account (every origin, both `iss` and every partner's CSP and redirect
  URIs change again on the next move); `migrations apply` on the new database and a data-only import (two sources of
  the schema, and `d1_migrations` from the apply rather than the old database); `wrangler secret bulk` for every Worker
  (the per-secret `secret put` through stdin is what `vault-kek`, `identity-key` and `email-issuer` already use; one
  bad value fails one secret); a new Neon project or a new Google Cloud project (new credentials and roles; new client
  ids on chain); one registrable domain for production's vault (D38).
- Open: the company accounts and the dev domain (`id-dev.hanawallet.io` assumes the `hanawallet.io` zone is on the
  new Cloudflare account, or a plan with subdomain zones); the date (the user, with the colleague); a rehearsal on a
  throwaway `sandbox-*` env before sandbox-dev.


Amends: D230
Superseded by: branch `feat/m4-personal-account`; docs/operations.md "Moving an env to another Cloudflare account": sandbox-dev's M4 is set up on the personal Cloudflare account now; the move redoes it with the D404 runbook (D414) (was: D404: testnet moves to company accounts, timing open; the dashboard blocks held until the company account exists)
