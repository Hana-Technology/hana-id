### D401. The admin Worker's notices and the watchdog's alerts go through SendGrid too; Resend is gone (amends D87, settles D194's open point)
- Date 2026-11-05 · Status: asked for by the user ("can we replace Resend with Sendgrid?", 2026-11-05), recommended and
  accepted; the isolate memo below decided while building, confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) · Built on `feat/sandbox-dev-dashboard-blocks`
  (`packages/sendgrid` `sendgridSend`; `apps/admin/src/email/sender.ts` `sendgridSender`, `mail.ts` `sendToAll`,
  `messageKey`; `apps/watchdog/src/channels.ts` `sendgridEmail`; `apps/email-issuer/src/sendgrid.ts` on the shared
  adapter) · Amends D87 (the provider of the admin Worker's notices and the watchdog's alerts) and D279 (the
  `Idempotency-Key`); settles D194's "whether they move to SendGrid too is decided separately".
- Decision:
  - One provider for every email Hana sends: SendGrid's v3 Mail Send, through one shared adapter
    (`@hana-id/sendgrid`) used by the email issuer, the admin Worker and the watchdog. Each sender keeps its interface
    (one message → accepted or an error). Accepted = SendGrid's `202`; anything else (a network error, the 10 s
    timeout, a 4xx, a 5xx, any other 2xx) is a failure. A result carries the HTTP status at most, never the key, a body
    or an address. Click, open and subscription tracking are off on every message (a notice's cancel link must stay a
    console link). Each Worker's mail has its own category (`hana-id-admin`, `hana-id-watchdog`; the issuer's are
    `hana-id-<kind>`), so the issuer's event webhook never acts on another Worker's bounces (D194 M3).
  - Each Worker has **its own restricted API key, Mail Send only**: the admin Worker's is still the secret
    `EMAIL_API_KEY` (provider-neutral, unchanged; file `.secrets/<env>/admin-sendgrid-key`); the watchdog's secret is
    renamed `RESEND_API_KEY` → `SENDGRID_API_KEY` (in `watchdog-secrets.json`; `secrets check` names the old name as
    retired); the issuer's stays `SENDGRID_API_KEY`. None of the three is ever used by another Worker. Not the
    issuer's subuser (D194 M3): SendGrid applies a subuser's suppression list to everything it sends, so an admin
    notice's bounce must not suppress a login address. Where the plan has subusers (Pro and up, up to 15), the admin
    Worker and the watchdog get their own, each with its own authenticated sending domain.
  - The Resend adapters are deleted (admin `resendSender`, watchdog `resendEmail`); nothing calls Resend.
- Idempotency, the trade-off: Resend's `Idempotency-Key` dropped a retried message for 24 h; SendGrid's Mail Send has
  none. A retry after a lost answer (a timeout after SendGrid queued the message) therefore sends it **again**: a
  duplicate at worst, never a skip, because a send counts only when its own `202` came back. The fail-closed rule is
  unchanged: a blocking notice is acked only when every recipient's message was accepted. To keep repeats rare,
  `sendToAll` remembers, per isolate and for 24 h (at most 5 000 entries), each message (sha256 of purpose and
  recipient) SendGrid accepted, and doesn't send it again: the retry of a notice that failed for one recipient goes to
  that recipient only, and the Users screen's `directory_budget` alert goes out once per window per isolate. The memo
  is lost when the isolate is evicted (a cron run may well start in a new one), so a recipient can get a notice, a
  digest or that alert twice; never zero times.
- Blast radius (`docs/security.md`): a SendGrid key can be limited to Mail Send but not to one sending domain or
  sender identity: a leaked key can send as any verified sender of its account or subuser. Resend's keys could be
  limited to one domain. Hence one key per Worker, separate subusers where the plan allows, and the rotation in
  `docs/operations.md`.
- Why: one provider the team already runs (the issuer, Hana Wallet, Wend), one adapter to maintain and test, one set
  of DNS records per sending domain; the interface keeps a later switch to one new adapter.
- Main trade-off: the lost 24 h deduplication (a rare duplicate email) and keys that can't be limited to a domain.
- Rejected: keeping Resend for the admin Worker and the watchdog (two providers, two sets of DNS records and keys for
  low volume); the same key for the admin Worker and the watchdog (one leak silences or forges both); sending SendGrid
  a `custom_args` idempotency value (SendGrid doesn't deduplicate on it); persisting accepted messages in the ledger
  (a write per email on every cron run, to save a rare duplicate).
- Tests: `packages/sendgrid/test/sendgrid.test.ts` (the request, 202 only, every status, a timeout, no key, the capped
  drain); `apps/admin/test/email.test.ts` (the adapter, the memo, a timeout retried), `notices.test.ts`,
  `feed.test.ts`, `users.test.ts`, `test-ops/budget.test.ts` (every run with an empty memo: no message twice);
  `apps/watchdog/test/channels.test.ts`, `worker.test.ts`, `scripts/test/secrets.test.ts`;
  `apps/email-issuer/test/adapters.test.ts` (its categories); `scripts/secret-scan-selftest.mjs` (the key files and
  an `EMAIL_API_KEY` line).
- Amended 2026-11-05 (security review, branch `fix/sendgrid-suppression`): 202 is accepted, not delivered (SendGrid
  then drops mail to a suppressed address silently), so every watchdog alert and the admin Worker's alerts and blocking
  notices (`apps/admin/src/mail.ts` `BYPASS_PURPOSES`; invitee links, statement notices and the org audit digest keep
  the lists) set `mail_settings.bypass_bounce_management`, `bypass_spam_management` and
  `bypass_unsubscribe_management` (the granular filters; `bypass_list_management` is "for emergencies" and can't be
  combined with them, [Mail Send](https://www.twilio.com/docs/sendgrid/api-reference/mail-send/mail-send)); the
  issuer's login mail never does (D194's suppression handling). Tests: `packages/sendgrid/test/sendgrid.test.ts`,
  `apps/admin/test/email.test.ts`, `apps/admin/scripts/test/mail-purposes.test.ts`,
  `apps/watchdog/test/channels.test.ts`, `apps/email-issuer/test/adapters.test.ts`.


Amends: D87, D279
