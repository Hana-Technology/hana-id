### D414. sandbox-dev's milestone M4 is set up on the personal Cloudflare account now; the company account move redoes it later
- Date 2026-11-05 · Status: **decided by the user** · Built: the held branches `feat/sandbox-dev-dashboard-blocks`
  (D401, D402) and `fix/sendgrid-suppression` merged into `develop` with this entry; `scripts/lib/env-secrets.ts` (D404)
  moved to the SendGrid keys (`admin-sendgrid-key`, the watchdog's `SENDGRID_API_KEY`) · Amends D404 ("testnet moves to
  company accounts", timing open, and the hold of the dashboard-blocks branch until the company account exists) ·
  Number note: D414 was taken with D413 the highest on `origin/develop`
- Context: the move to company accounts (D404) won't happen soon, and the admin console, the partner console, the files
  Worker, usage capture and SendGrid had nowhere to be tested: their manifest blocks were held so as not to build
  sandbox-dev's M4 on an account it will leave.
- Decision:
  - **Now, on the personal account** (`*.tingtc.workers.dev`): every M4 resource for sandbox-dev, by the manifest's
    blocks as merged: the admin console's Cloudflare Access application on Zero Trust team `bitter-hill-fe6f` (made by
    `access-setup`, D409), the console D1, the three R2 buckets, the Images binding, the usage Hyperdrive configs, the
    admin's and the watchdog's SendGrid keys, the console's Google OAuth client, and the admin, console, console-auth
    and files Workers.
  - **Later, on the company account**: the D404 runbook ("Moving an env to another Cloudflare account") re-creates all
    of it there, with the same manifest blocks under new origins; nothing here is reused across accounts except data
    the runbook copies.
  - **The free-tier guard stays** (D408): exact staff emails only, 2 seats, no Zero Trust add-ons, seats and billing
    checked after setup and monthly.
- Why: testing the M4 surfaces can't wait for the account move; redoing the setup once is cheaper than holding the work.
- Trade-offs: the setup is done twice (Access application, OAuth client, R2, D1, Hyperdrive, SendGrid keys); the console
  Google client's redirect URIs and the Access application's host are `tingtc` workers.dev hosts that change at the move. With the admin
  block in the manifest, `admin app:changes:announce` refuses sandbox-dev (staff proposals wait for the admin Worker's
  notices), and until `access-setup` writes the real team domain and AUD the admin Worker and the issuer's
  `DirectoryRpc` refuse every staff call.
- Amended 2026-11-06 (the user): the SendGrid plan has no subusers, so sandbox-dev's issuer, admin Worker and watchdog
  keys (each Mail Send only) sit in one account and share its suppression lists; accepted for testnet, D194's own
  issuer subuser stays required for production (docs/operations.md "Admin Worker" step 2).
- Rejected: waiting for the company account (no date); a separate throwaway env for M4 (another set of NEAR accounts,
  issuers and OAuth clients for no gain over redoing sandbox-dev's setup).


Amends: D404
