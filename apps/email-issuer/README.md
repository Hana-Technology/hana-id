# @hana-id/email-issuer

The Hana-run email issuer (`docs/email-login-spec.md` "Email issuer (Hana-run)", build plan batch 4): a Cloudflare
Worker, separate from the API, that sends sign-in codes, mints email tokens (JWS General JSON, RS256) whose nonces it
computes per purpose, answers `google-match` for automatic linking and `google-record` (D270: under the popup's
`'token_first'` flow, a Google login of an app without email login, for the user directory only), keeps the user
directory (D269: each identity's address, for Hana staff only), publishes its JWKS and serves the staff routes (client
proofs, unlock, unsuppress) behind Cloudflare Access. It is reached at `{emailIssuer.url}/v1/email/*` (D230): its own `workers.dev`
URL on a `workers.dev` env (sandbox-dev), the API's URL through a zone route in production; never through the API
Worker, so an address or a code never passes through it. `gen` turns on `workers_dev` only for a `workers.dev` `url`;
a `url` on another host (a dev env on custom domains) becomes the issuer's own Custom Domain (D404).
It binds no D1 of the API's: it reads apps through the API Worker's read-only `IssuerRpc` entrypoint (service binding
`API`, D434; it replaced the read-write `APP_DB` of D251), so the API must serve `IssuerRpc` before this Worker deploys.
**Live on sandbox-dev since 2026-11-03** (the sandbox-dev steps: `docs/operations.md` "Email login on sandbox-dev").

**Hana Home (H10, D616–D621).** `POST /v1/email/home/start` mails a code for Hana Home's own sign-in (audience
`hana-home`, nonce `homeNonce` of the Home key, end and salt it is sent) or for opening one app's wallet there (the
scope's `email:{scope}`, else `hana-home` through the exit list's email entry). It takes no publishable key and no nonce:
the nonce is computed here from typed fields (`src/commitment.ts` `homeCommitmentNonce`, with `@hana-id/core/home`), and
the gate is the chain alone. `resend` and `verify` are shared; a Home `verify` answers `{idToken}` only.

**Home's removal code (D1046).** `home/start` with `kind: 'retire'` (only on a contract with removals) mails the
removal code, without an app's name, to an address signed in to Passport Home, for "Remove this passkey". The body
names the scope, the passkey's identity key, the epoch and a salt; the issuer computes the `retire-root` nonce with
the address's own identity as the actor (`src/commitment.ts` `homeRetireNonce`) and reads the wallet from NEAR: only
an active email backup of that passkey's wallet gets a code, and every other state is one `409 retire_refused`
(`src/handlers.ts` `homeRetireGate`; Home's email sign-in out of force on the exit list is one of them), again at
`resend` and before `verify` compares. The address and the body's shape are checked before any chain read. Limits are Home's (`derive`'s).
The token is for `email:{scope}` with a `jti` of `home-retire.` and 22 characters, which only this route mints: the
API's `POST /v1/home/link/retire` takes an email proof only with it. Tests: `test/home-retire.test.ts`.

**The backup chosen at a passkey's sign-up (D1034).** `start`'s purpose `signup_backup` takes the sign-up's session
fields and the passkey's identity key, computes the `signup_backup` nonce (`src/layouts.ts`, the contract's
`signup_link`, D1030), and mails its own code wording; `verify` mints the token and mails the address a notice at
once (`linkNoticeMail` with `other: 'passkey'`), as the automatic link's is. Only for an app whose `IssuerRpc` view
says `signupBackupOn` (the API's `PASSKEYS` on and the app naming `passkey`), at `start` and again at `verify`; a
missing field (an older API) is off (`403 signup_backup_disabled`). Words chosen by the Tech Lead on 2026-12-11,
rendered under the house rules (subjects without the curly quotes, headings without the app's name, D687); tests in
`test/signup-backup.test.ts` and `test/apps-client.test.ts`.

Reference: endpoints, limits, Durable Objects, D1 and logs in `docs/api.md` "Email issuer"; setup and runbook in
`docs/operations.md` "Email issuer"; keys and invariants in `docs/security.md`; decisions D195–D199.

**The user directory (D269).** The issuer keeps each identity's verified address in its own D1 (`user_emails`,
`user_email_apps`, migration 0002), for Hana staff only: written after the answer at every successful `verify`
(`src/directory.ts`, best effort: a failure logs `directory_write_failed` and never fails a login; writes may land
out of order, and a row keeps the newest write's address, `email_verified`, `hosted` and scope), read with
`admin <env> user:list` / `user:find` (`docs/operations.md` "User directory (D269)") and by the admin console's Users
screen through **`DirectoryRpc`** (C8b, D275): a named entrypoint with no route, bound only by the admin Worker as
`ISSUER`, with three reads (`search`, `get`, `auditSince`; a `get` is audited `user_view`, or `support_lookup` for
the admin's Support ID lookup, D399). Every call carries the staff request's Access JWT, which
the issuer verifies itself against the admin application (`ADMIN_ACCESS_TEAM_DOMAIN`, `ADMIN_ACCESS_AUD`,
`ADMIN_STAFF_EMAILS`, written by `gen` from the manifest's `admin` block); each read takes its rows from the staff
member's read limits (300 identities and 30 calls in any 5 minutes, of which 5 broad searches that no index narrows (every narrow search reads through an index named in its SQL), one sliding window on the object's own clock; past 2 000 in a UTC day the staff member's limiter
object emails the security alias itself, from its alarm, one try at a time, retried for about a day and shown as
"still trying" on the admin's Email issuer page within about 30 minutes; reads go on, D951) and writes its `email_admin_audit` row in the same D1 batch
(migration 0003); the ticket is required to open one identity and optional to search. No route serves the directory;
partners never see it. Logs still never carry an address.

## What it holds

| Secret | What |
|---|---|
| `ISSUER_SIGNING_KEY` | RSA-2048 private JWK of signer `hana` (testnet only; mainnet: AWS KMS, `src/kms.ts`, not wired). The standby key is published but stays offline (D196) |
| `EMAIL_SUB_KEY` (K_sub) | feeds every email user's `sub` (`@hana-id/email` `emailSub`): never rotated. K_sup, derived from it, keys the suppressions (the exact address) |
| `EMAIL_CODE_KEY` (K_code) | code MACs in the challenge objects; K_device, derived from it, signs owner device tickets |
| `EMAIL_RL_KEY` (K_rl) | limiter keys: the mailbox (the address without its `+tag`) and the recipient domain |
| `SENDGRID_API_KEY` | Mail Send only, this Worker's alone (D194) |
| `IDENTITY_SEAL_KEY` | the sealed email's key (D438, `<id>:<base64 of 32 bytes>`, the API's same value; `scripts/identity-key.ts <env> email-keys`): every 200 of `google-match` and `google-record` for a Google-verified address, and a `verify` that mints a `session` token, carry `sealedEmail` (the address sealed for the app, the session key and its expiry, `@hana-id/email` `sealEmail`). Optional: without it (or malformed, logged once as `bad_seal_key`) no answer carries one |

It reads hana-signer views over the manifest's RPC and the API's apps through `IssuerRpc` (`src/apps.ts`; the API runs
the lookups in `apps/api/src/issuer-apps.ts`), finding an app as the API's gate does (a key in `app_keys` not revoked or in its grace, an undeleted app, active only with
`suspended_by = 0`; `apps.login_methods` for email, D233); it never reads the legacy `apps.publishable_key`, writes
nothing on chain and holds no chain key.

## Counters and the console (build plan batch 9, D446, D447)

`email_daily` (migration 0004): sent, bounced, complained, refused and alert counts per app and day, `src/daily.ts`. The webhook's counts
go in its one D1 batch with `email_webhook_events` (migration 0005, the events' dedupe keys), so a redelivery adds nothing. `ConsoleIssuerRpc`
(`src/console-rpc.ts`, bound only by the console Worker): an email client proof for an owner action and one app's deliverability; its
methods and tables are pinned by `scripts/test/console-issuer-rpc-source.test.ts`.

## Layout

| File | Role |
|---|---|
| `src/directory.ts` | the user directory's writer (D269): one upsert per identity and per (identity, app), after the answer, never throwing |
| `src/directory-rpc.ts` | `DirectoryRpc` (C8b, D275, D388–D392): the admin Users screen's reads; the staff check, the read limit and the daily alert (D951), `readCount`, the audit in the read's batch, the address term's keyed hash. A source check holds it to its SELECTs and one audit INSERT, its bindings and its imports (`scripts/test/directory-rpc-source.test.ts`) |
| `src/handlers.ts` | the routes: `start`, `resend`, `verify`, `google-match` and `google-record` (one set of Google checks, `checkGoogleSignIn`; both write the Google identity to the directory after the answer), `google-seen`, the API's private `wallet-check`, `wallet-result` and `wallet-import` (D1230), `admin/client-proof`, `admin/unlock`, `admin/unsuppress`, `admin/revoke-tickets`, the support pages' presses `unlock` and `confirm` (D866), JWKS, discovery, `health` (the deployed build id, D384), the SendGrid webhook |
| `run deploy` | the shared wrapper `packages/env/src/stamped-deploy.ts` (D406, D931): it checks the generated config and runs `wrangler deploy -c <it> --var HANA_BUILD:<build id>` (this checkout's commit, `-dirty` for uncommitted changes; of a person's arguments only `-c` and `--dry-run` are taken), which `GET /v1/email/health` reports and `deploy-check <env>` compares. It refuses while the remote D1 lacks the latest migration (`--require-migrations DB:0007_one_wallet.sql`; a test holds it to the folder) |
| `src/commitment.ts`, `src/layouts.ts` | purposes, commitments and every nonce (checked against the contract's `email_fixture.json`) |
| `src/decide.ts` | the four cases of automatic linking, judged as the contract's `auto_link` will, plus one rule the contract doesn't have: a target account whose root is a passkey is never linkable (D1061, `root: 'passkey'`; `test/passkey-root.test.ts`) |
| `src/one-wallet.ts` | one wallet per person (D1230; called by the API, D1231): the marks and addresses, their SQL, the judging of the other sign-ins, and what `wallet-check`, `wallet-result` and `wallet-import` do. The routes, `google-seen` included, are in `handlers.ts`; `docs/api.md` "One wallet per person" has the contract |
| `src/challenge.ts`, `src/challenge-id.ts` | `Challenge` Durable Object: one challenge, link ticket or support link (D866), atomic attempts, single use; the challengeId's public half (the object's name) and secret half (the address's encryption key) |
| `src/support-link.ts` | the support links' tokens (D866: `ug1.` unlock, `uc1.` confirm), their records' names, and the address sealed under the token |
| `src/keys.ts` | the HMAC keys, their derived keys (K_sup, K_device), codes, owner device tickets |
| `src/rate-limiter.ts`, `src/limits.ts` | `RateLimiter` Durable Object and every limit (D198): per (mailbox, requester), per mailbox, the device ticket's allowance, the 25-a-day guess ceiling, the budget's per-app shares. Dev envs (`local*`, `sandbox*`) get higher code, wrong-code and per-IP limits (D340): `limitsFor(ENV_NAME)` picks the set once per request (lowered, never raised, by the testnet-only `EMAIL_TIGHTER_LIMITS`; named apps' shares from `EMAIL_APP_SHARES`, read only when `NEAR_NETWORK` is `testnet`; a set var that is ignored logs `config_ignored` once, D793) and the mailbox object gets it with each call, so a change applies to the counters already stored. Also each staff member's directory read limit and the daily
alert it sends from its alarm (`DIRECTORY_READ_POLICY`, `DIRECTORY_ALERT_DELIVERY`, D951) |
| `src/directory-alert.ts` | the staff directory's daily alert mail (D951): its plain words, the sender the env names, the retry back-off |
| `src/domain.ts`, `src/ip.ts` | the recipient domain's cap (registrable domain, exempt consumer providers); IP subjects and their /24, /56, /48 prefixes |
| `src/jws.ts`, `src/signer.ts`, `src/kms.ts` | JWS JSON minting with a self-check; the Worker-secret signer; the KMS adapter (aws4fetch) |
| `src/sender.ts`, `src/sendgrid.ts`, `src/outbox.ts`, `src/mail.ts`, `src/labels.ts` | the sender interface, SendGrid v3, the `local*`-only outbox stub, the per-purpose mail texts: each a text part and a designed HTML part from `@hana-id/brand/email` (D670: no link in a code mail, the code never in the subject or the preview line, D671; one button in the link notice, unlock and confirm mails, D675; the env banner on testnet from `ENV_LABEL` and `NEAR_NETWORK`, and the logo from `FILES_ORIGIN`, D685, all written by `gen`; fixed headings and unlinked app names, D687; names breaking the app-name rule shown as "an app", D686, the rule refusing "Hana", "Journear" and "Passport Home", D765; the names "Journear Passport", "Journear" and "Passport Home" and the design system's look, D765) |
| `src/log.ts`, `src/timing.ts` | the log line's named fields, and the step times on the `request` line of `google-match`, `google-record`, `verify`, `wallet-check` and `google-seen` (`latencyMs`, `phases`, `firstInInstance`, `scopeCached`, `rpcFailover`; durations and yes/no only). How to read them: `docs/operations.md` "The email issuer's step times" |
| `src/google.ts`, `src/chain.ts`, `src/apps.ts`, `src/access.ts`, `src/webhook.ts` | Google (ID token, tokeninfo, userinfo; the access token is never revoked, D265), NEAR views, the app lookup, Cloudflare Access, SendGrid's signed events |
| `scripts/gen-contract-fixture.ts` | writes `contracts/hana-signer/src/issuer_tokens_fixture.json` (tokens from this code, for the contract's unit tests), deterministically from a public test seed; `scripts/test/gen-contract-fixture.test.ts` checks the committed file matches |
| `migrations/0001_init.sql` | the issuer's D1: `email_issuance`, `email_hints`, `email_suppressions`, `email_admin_audit` |
| `migrations/0003_directory_audit.sql` | `email_admin_audit` rebuilt with every row (C8b, D392): the actions `user_search`, `user_view`, `support_lookup`, the ticket optional on a search only, `detail` JSON |
| `migrations/0002_user_emails.sql` | the user directory (D269): `user_emails`, `user_email_apps`; written after the answer, best effort (`src/directory.ts` `recordUserEmailLater`: a failure logs `directory_write_failed` with the app and scope only) |
| `migrations/0006_removal_notices.sql` | removing a passkey (D1021; built, unreachable until the env's contract is layout v7): `email_identity_keys` (which identity key an email `sub` is in a scope, written after the answer when the address verifies a code for the scope; no address) and `removal_notices` (one row per notice sent: scope, root key, member key, epoch and the request's own time on chain; identity keys only). Used by `POST /v1/email/removal-notice` (reached only through the API Worker's binding) and by `verify` for a `retire-root` code; `docs/api.md` "`POST /v1/email/removal-notice`" has the route, the two new `link_change` actions and every mail text |
| `migrations/0007_one_wallet.sql` | one wallet per person (D1230): `google_addresses` (filled once from `email_hints`) and `wallet_marks`. Adds only, so the version before runs over it |

## Commands

```sh
corepack pnpm --filter @hana-id/email-issuer test        # Worker tests (miniflare) and the gen tests
corepack pnpm --filter @hana-id/email-issuer typecheck
corepack pnpm --filter @hana-id/scripts email-issuer <env> init --from "Journear Passport <login@…>" --budget <n> [--yes]   # keys + manifest, uploads nothing
corepack pnpm --filter @hana-id/email-issuer gen <env> [--d1-id <uuid>] [--dev-vars]     # binds the API's IssuerRpc; no API D1
corepack pnpm --filter @hana-id/scripts email-issuer <env> put [--standby] [--yes]    # the user uploads the secrets
corepack pnpm --filter @hana-id/email-issuer run deploy                               # stamped with the build id (never a raw wrangler deploy)
corepack pnpm --filter @hana-id/scripts run deploy-check <env> --d1                   # the issuer on the API's and the pages' commit (D384)
corepack pnpm --filter @hana-id/email-issuer exec tsx scripts/gen-contract-fixture.ts   # after a layout or token change
corepack pnpm --filter @hana-id/email-issuer dev
```

The tests reach no network: Google, NEAR, SendGrid and KMS are fakes; the `API` binding reaches the real API Worker
(bundled by `vitest.config.ts` with wrangler's dry run) and its `IssuerRpc`, on a D1 the tests seed as `API_TEST_DB`
(`test/apps-client.test.ts`, and `scripts/test/api-read-only.test.ts` for the binding rules, D434) (Google's real client code runs against a fake
fetch); the RSA keys and HMAC keys are throwaway values made per run. `test/privacy.test.ts` greps every log line of
every flow for the address, the code, the `sub`, the tokens and the secrets (google-record and the directory's failure
line included), and checks that a verified address is in `user_emails` and no other table;
`test/one-wallet-sql.test.ts` runs each atomic step over the real migrations (300 pairs and 200 replacements at once, query plans),
`test/one-wallet-check.test.ts` the private routes and the two providers' reads, `test/one-wallet-random.test.ts` random use with a fixed seed, `test/one-wallet-routes.test.ts` `google-seen`,
`google-match`, `google-record` and `verify` in each state of the check and every new log line;
`test/step-times.test.ts` the step times on a simulated clock (what each step holds, what still runs side by side, that
nothing but named steps, whole milliseconds and true or false can be written);
`test/sealed-email.test.ts` the sealed email (which answers carry it, what it opens to, never logged),
`test/directory-verify.test.ts` covers which `verify` answers record, `test/google-record.test.ts` google-record and
google-match's directory write, `test/directory.test.ts` the upserts in both arrival orders, `test/directory-rpc.test.ts`
DirectoryRpc (the staff check, the searches, the ticket rule, the audit's atomicity and `detail`, the read limit's window and races, the daily alert sent from the alarm with no later read, retried and sent once,
given up visibly after 30 tries, kept across a restart; no address in a log line).

Last verified: one note per branch in `docs/verified/`; `pnpm docs:verified <file>` prints the newest.
