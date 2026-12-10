### D419. Every alert title and Hana email subject from a non-production env starts with the env's label
- Date 2026-11-06 · Status: **asked for by the user, 2026-11-06** ("make sure those alerts include a [SANDBOX] or
  [STAGING] in the title so I don't get spooked thinking it's production"); the choices below decided while
  building, confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) · Built: `@hana-id/env` `envAlertLabel` / `ENV_ALERT_LABELS`; the watchdog's channels
  (`apps/watchdog/src/channels.ts`, `alertLabel` in `env.ts`, `alertLabelFor` in `names.ts`) and the admin Worker's
  `render` (`apps/admin/src/email/render.ts`, `mailLabel` in `env.ts`); both `gen` scripts write `ENV_LABEL` · Number
  note: D419 was taken with D418 the highest on `origin/develop`; a branch in flight (D411's build) may take D419
  too: renumber on merge
- Decision:
  - **The label:** `[SANDBOX]` for `sandbox*`, `[STAGING]` for `staging*`, `[LOCAL]` for `local*`, `[TESTNET]` for any
    other env on testnet; none on any other network, whatever the env's name, so a production manifest can't carry
    one (and a mislabelled test env can't drop it while on testnet).
  - **Where:** first in every title, before the severity, so a phone's lock screen shows it: the watchdog's email
    subject and body's first line, the paging app's title (ntfy, Pushover, PagerDuty), Slack's text and the daily
    digest's subject; the admin Worker's every email subject and first body line.
  - **Partner mail too:** invitations, guarded-change and owner-grant notices and statements carry it as well, not
    only staff mail: on a sandbox or staging env they are test mail, and a partner on staging must know that.
  - **Not the email issuer:** users' login-code emails are unchanged; their sender already reads "Hana ID (testnet)"
    (`emailIssuer.from`), and the code email's wording is part of the login flow's tested text.
    Amended 2026-11-10 (D670): the HTML part of the issuer's user mail opens with the label's sentence on testnet
    (`ENV_LABEL` and `NEAR_NETWORK` from `gen`); subjects and text parts unchanged.
  - **How it flows:** `gen` writes `ENV_LABEL` from the manifest; the Workers use it only with `NEAR_NETWORK` `testnet`
    (the watchdog derives it from `ENV_NAME` when an older config has none; the admin, which has had `NEAR_NETWORK`
    since C14, sends unlabelled mail until `gen` and a redeploy).
- Why: alerts from sandbox look exactly like production's, and the user was paged by sandbox alerts on 2026-11-06.
- Rejected: a label from a free-text manifest field (a production manifest could carry one by mistake); only staff
  mail labelled (a staging partner would read test notices as real).


Superseded by: `apps/email-issuer/src/mail.ts` `mailEnvNotice`: "Test email: this comes from a test version of Journear Passport. Don’t use it with real money.", the same in every test env, the label only switching it on; admin and watchdog mail keep D419's (D853, D861) (was: D419 (user mail only): the HTML banner "[SANDBOX] Not production: this email is from Journear Passport sandbox-dev (testnet), for testing.")
Superseded by: `apps/email-issuer/src/mail.ts` `mailEnvNotice`: Subjects and text parts still don't; the HTML part opens with the label's sentence on testnet (D670) (was: D419: the email issuer's user mail carries no env label)
