# Verification history: `apps/watchdog/README.md`

Frozen on 2026-12-10 (D1015). The "Last verified" text this doc carried at `next` @ `6daa88dc`, moved here
unchanged: one entry per line (an entry's line breaks became spaces), newest first. Nothing is added here any more:
each branch now writes its own note in `docs/verified/` (`pnpm docs:verified <file>` prints the newest).

- Last verified: 2026-12-09 (branch `feat/manifest-cloudflare-account`, after PR 273's review: `secrets <env> check` shows the Slack webhook as optional; `gen` needs `cloudflare.accountId` outside local*/sandbox* envs);
- 2026-12-09 (branch `feat/manifest-cloudflare-account`, not merged: `SLACK_WEBHOOK_URL` optional to the deploy scripts; `cloudflare.sameAccountAsApi`, which `gen` allows only on `local*`/`sandbox*` envs);
- 2026-11-12 (branches `feat/journear-design-sdk` and `feat/journear-design-email`, not merged, not deployed: the subjects, the alert bodies, the check descriptions, the label line, the digest's first line and the test page's text name Journear Passport, D765);
- 2026-11-10 (branch `fix/testing-1110`, not merged, not deployed: a channel with no credentials is recorded once per alert and held, migration 0003, `unconfigured_channels`, D570, D571);
- 2026-11-09 (branch `feat/hana-home-h6-2`, not merged, not deployed: step 5a': the combined exit alarm, unreadable pins, D493);
- 2026-11-09 (branch `feat/hana-home-h6`, not merged, not deployed: step 5a's exit client check, `EXIT_PINS`, `EXIT_ALERT_PER_HOUR`, D468, D493);
- 2026-11-09 (branch `feat/test-page-command`: `GET`/`POST /test-page`, D449, D450);
- 2026-11-06 (branch `feat/admin-system-status`: `GET /status` serves `build`, D425);
- 2026-11-05 (branch `fix/sendgrid-suppression`: every alert email bypasses SendGrid's suppression lists, D401 as amended);
- 2026-11-05 (branch `feat/sandbox-dev-dashboard-blocks`: alert email through SendGrid, `SENDGRID_API_KEY`, D401);
- 2026-11-05 (branch `feat/deploy-check-all-workers`: `run deploy` stamps the build id, `deploy-check --only watchdog`, D406);
- 2026-11-04 (branch `feat/batch-c-14`: the admin portal's registry test and client, `watchdog.url`);
- 2026-11-02 (branch `feat/email-login-6`: the email JWKS URL's default under `emailIssuer.url`, D230);
- 2026-11-02 (branch `feat/identity-token-8`: the identity JWKS and discovery check, step 5b, the `identity` status and `pinnedIdentityKeys`, D210–D214);
- 2026-11-02 (branch `docs/consistency-pass`: the deploy line, against `docs/operations.md`).
