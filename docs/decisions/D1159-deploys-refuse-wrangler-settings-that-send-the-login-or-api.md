### D1159. Deploys refuse wrangler settings that send the login or API calls elsewhere
- Date 2026-12-17 · Status: **accepted** (the Tech Lead, 2026-12-17, option A, through hana-id-decisions) · Branch: `fix/deploy-refuse-endpoint-vars`
- **Decision.** Seven wrangler settings are now refused instead of only noted: `CLOUDFLARE_API_BASE_URL`,
  `CF_API_BASE_URL`, `WRANGLER_TOKEN_URL`, `WRANGLER_AUTH_DOMAIN`, `WRANGLER_AUTH_URL`, `WRANGLER_API_ENVIRONMENT`
  and `CLOUDFLARE_COMPLIANCE_REGION` (`WRANGLER_ENDPOINT_REFUSED` in `packages/env/src/wrangler-env.ts`). They are
  refused when set in the shell or in a `.env` file wrangler loads. Only `.env` and `.env.local` count: wrangler
  loads those from the folder it runs in, and adds `.env.<env>` only with `--env`, which no script passes. A tracked
  `.env.example` therefore refuses nothing (PR 535's security review). The refusal names the setting and where it is
  set, never its value: "<NAME> is set (in the shell / in apps/api/.env): it sends wrangler's API calls or login
  elsewhere; unset it and run again." Files are named repo-relative. One of the two files that can't be read (no
  permission, a folder, a broken link) is refused too. The check runs in six places:
  1. The deploy pre-flight, shared by deploy:env, deploy:prepare, deploy:migrate, deploy:all and the deploy
     console's run. It checks the shell and every app folder's two files.
  2. The stamped deploy (`wranglerEnvProblem`). It checks the shell and the app's and the config folder's files.
  3. `mainAccountEnv` and `watchdogAccountEnv`. Every secret uploader and every wrangler read goes through them
     before it writes or uploads anything. They check the shell.
  4. Every wrangler child process (`wranglerChildEnv`, `wranglerSecretEnv`). It checks the shell and the `.env*`
     files (`.env`, `.env.local`) of the folder the child runs in.
  5. The admin CLI's direct API calls (`cloudflareApiBase`). These now always use the public API.
  6. The demo's and the stamps' gens (`writeDemoWranglerConfig`, `writeStampsWranglerConfig`). They check the shell
     and the app folder's two files. Those two apps deploy with a plain `wrangler deploy` after the gen, outside the
     pre-flight, so the gen refusing stops the deploy (PR 535's security review).
  The token, the key, `CLOUDFLARE_API_HEADERS`, the client id and the Access variables stay noted only, as before.
- **Why.** These settings send the login's token, or every API call with its credentials, to another host. Naming
  them in the plan doesn't stop the run, so a deploy, a secret upload or a login refresh would go wherever they point.
  No sandbox env needs any of them: testnet uses Cloudflare's public API.
- **Rejected.**
  - Keeping them noted only (option B).
  - Removing them from the child process's environment: wrangler would load them again from a `.env` file, so only
    a refusal holds.
  - Following `CLOUDFLARE_API_BASE_URL` for the admin CLI's direct API calls: FedRAMP or staging can be added back
    when an env needs them.
- Address impact: **none**.
