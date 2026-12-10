### D412. `usage-setup hyperdrive` creates the configs through Cloudflare's API; a failed reset sets the roles not reset NOLOGIN
- Date 2026-11-05 · Status: decided while fixing the security review (confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code)) · Built on
  `fix/security-review-1105`: `scripts/lib/usage-setup.ts` (`hyperdriveCommand`, `hyperdriveBody`, `lockRoles`,
  `CLOUDFLARE_HYPERDRIVE_TOKEN_FILE`), `scripts/lib/cloudflare-api.ts` (`resolveAccount` moved from
  `access-setup.ts`; `readCloudflareToken`'s `how`), `scripts/usage-setup.ts`, `.gitleaks.toml`; tests
  `scripts/test/usage-setup.test.ts` (a mocked Cloudflare API; not run against Cloudflare) · Amends D224 (the wrangler
  create) and D403 (the throwaway password) · Closes `docs/mainnet-readiness.md` 4.18.
- Context: `hyperdrive` ran `wrangler hyperdrive create … --connection-string=<role URL>`, so each role's password was
  in the local process list while wrangler ran, though the file's header said no password travelled in an argument.
  wrangler has no other input for it (`--origin-password` is an argument too; its docs list no stdin, file or
  environment input). And `roles` gives both roles LOGIN with a throwaway password before Neon's resets: a reset that
  failed left the role after it with LOGIN and that password (never stored, but valid until a later run).
- Decision:
  1. **The configs through Cloudflare's REST API** (`POST /accounts/{account}/hyperdrive/configs`, CloudflareApi):
     body `{name, origin: {scheme: postgres, host, port, database, user, password}, caching: {disabled: true}}` from
     the role file, the password only in the HTTPS body (Cloudflare documents it as write-only, never returned). The
     token is read from `.secrets/<env>/cloudflare-hyperdrive-token` (one line, 0600; an account token with only
     Hyperdrive Edit, revoked after), the account from `--account-id`, the manifest's `cloudflare.accountId`,
     `CLOUDFLARE_ACCOUNT_ID`, else the token's only account. A refusal prints Cloudflare's code and message with the
     token, the URLs and the passwords removed; a taken name (code 2017) says how to delete and re-create; a POST whose
     answer is lost isn't sent again. wrangler stays for `user-id-key` (stdin).
  2. **NOLOGIN after a failed reset.** When a reset fails after the throwaway's COMMIT, `roles` opens a new owner
     connection and runs `ALTER ROLE <role> NOLOGIN` for each role Neon didn't reset, then fails with the usual
     message plus what it locked; if that fails too, the message says which role still has LOGIN and the SQL to run,
     the owner URL and every password removed. The next successful run gives LOGIN back.
- Why: the password stays where it was already allowed (a 0600 file and an HTTPS body); a dead-end throwaway login is
  closed as soon as the run knows it won't be replaced.
- Rejected: `--origin-password` (still an argument); wrangler's `--env-file` (undocumented for this command); keeping
  wrangler and only correcting the comment (4.18 open for mainnet with a known fix of this size).
- Trade-offs: one more short-lived token to create and revoke per setup; NOLOGIN is best effort (a dropped
  connection after the failed reset can stop it too, and then the message says so).


Amends: D224
