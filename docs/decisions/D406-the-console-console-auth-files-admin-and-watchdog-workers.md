### D406. The console, console-auth, files, admin and watchdog Workers carry the build id; the admin's and the watchdog's are read from their deployed version with wrangler
- Date 2026-11-05 · Status: **asked for by the user** (implementation choices: confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code)) · Amends D384 (its
  "Limits": those five Workers weren't stamped; and its rejected "Cloudflare's version metadata", see "Why") · Built:
  `packages/env/src/stamped-deploy.ts` (the one wrapper), `build-id.ts` (`deployedBuild`, `buildBody`); each app's
  `deploy` script; `apps/console/src/index.ts`, `apps/console-auth/src/index.ts`, `apps/files/src/index.ts`
  (`/.well-known/hana-build`); `apps/console/scripts/build-stamp.ts`, `vite.config.ts` (the SPA's meta);
  `scripts/lib/deploy-check.ts` (groups, `--only`/`--skip`, wrangler reads, the console's and watchdog's D1 in `--d1`)
  · Number note: D406 was chosen with D401–D405 possibly taken by branches in flight (D403 and, by merge time, D408 on
  `origin/develop`; D404–D407 not there); a branch racing this one may take D406 too: renumber on merge
- Context: D384 stamped the API, both page Workers and the email issuer; the other five Workers of an env could run
  any commit unseen.
- Decision:
  - **One wrapper.** Every app that deploys a Worker of an env (api, email-issuer, console, console-auth, files, admin,
    watchdog) runs `tsx ../../packages/env/src/stamped-deploy.ts [args]` as its `deploy` (and the API's `deploy:pages`):
    `wrangler deploy <args> --var HANA_BUILD:<id>`. The per-app copies (`apps/api`, `apps/email-issuer`
    `scripts/deploy.ts`) are gone. The console's `deploy` stays `vite build &&` the wrapper. The watchdog's deploy, a
    raw `wrangler deploy` until now, goes through `run deploy` too.
  - **Public Workers: the page Workers' route.** The console, console-auth and files Workers answer `GET`/`HEAD
    /.well-known/hana-build` with `{"build": <id> | null}` on their own origin only, under their usual headers (the
    console's CSP and `no-store`; console-auth's allow-nothing CSP; the files Worker's sandbox CSP and `no-store`),
    without touching the console's AuthHandler or the logo bucket. Other methods: 405 (console, files) or 404
    (console-auth, which serves nothing else).
  - **The console SPA is stamped too**: `vite build` writes `<meta name="hana-build">` into `dist/index.html`, read from
    `{console.origin}/`. dist/ is gitignored and survives checkouts, so a dist/ built elsewhere is the vault's
    2026-11-05 risk again; the meta shows it.
  - **The admin: no route.** Its whole origin is behind Cloudflare Access, which deploy-check can't pass and which gets
    no exception. deploy-check reads the deployed version's `HANA_BUILD` with wrangler, logged in to the API's account
    (as for any deploy): `wrangler deployments status --name <worker> --json`, then `wrangler versions view <id>
    --name <worker> --json`, both read-only, run from an empty directory so no generated config applies. Only that
    var is taken from the output; nothing else (other vars, the author's email) is printed. A gradual deployment (two
    versions, or one under 100%) is a failure. The admin's `public/` assets ship in the same version from the same
    tree (no build step), so the var covers them.
  - **The watchdog: the same wrangler read, on its own account**, with `CLOUDFLARE_ACCOUNT_ID` =
    `watchdog.cloudflare.accountId`. Every watchdog route needs the status token (C14) and it has no public health
    route; none is added (D86 keeps its surface minimal). As its account has its own login, a default run doesn't read
    it (it says so): `deploy-check <env> --only watchdog`, logged in there, does.
  - **Groups and flags.** Each piece is in a group (api, pages, issuer, console, console-auth, files, admin,
    watchdog), read when the manifest has it; `--only` / `--skip` take groups. `--d1` adds the console's D1 (and the
    watchdog's, with `--only watchdog`).
- Why: the public Workers get the route the page Workers already have (one reader, one shape). For the admin, a hole
  in Access is not worth a build id; the authenticated admin API can't be reached by a script either. D384 rejected
  "Cloudflare's version metadata" for its version id and tags, which say nothing about the commit; here the metadata
  carries the `HANA_BUILD` var itself, so the read is as good as the HTTP one, needs no binding, and needs only the
  login the deploy already used.
- Limits: the admin's and the watchdog's reads need wrangler credentials for their account (a login with several
  accounts: set `CLOUDFLARE_ACCOUNT_ID` for the admin's); the hosted demo (`apps/demo`) isn't an env Worker and stays
  unstamped. As in D384, the id is reported by whoever deploys: a hygiene check, not an attestation.
- Rejected: a route on the admin excluded from Access (a hole in the staff console's perimeter); a `build` field on
  the watchdog's `/status` read with the status token (deploy-check would hold a secret); a public route on the
  watchdog; copying `scripts/deploy.ts` into each app.


Amends: D384
