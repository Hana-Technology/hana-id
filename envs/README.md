# Environments

One JSON manifest per environment, validated by `packages/env` (`manifestSchema`; a file with a key twice in one
object is refused before that, since JSON keeps only the last and a reader may not see it, D904). Every NEAR account name, endpoint and
Cloudflare resource name comes from here. Names in `sandbox-dev.json` are throwaway; wallets derived on them are
disposable. Add an environment by copying `sandbox-dev.json`, changing `name` (must match the file name) and the accounts.

Google client fields:

- `googleClientIds`: Hana's own app's Google OAuth client IDs, registered as clients of the reserved `global` scope.
- `sharedGoogleClientIds`: Hana's shared login client(s), set with `set_shared_clients` (at most 5). Partner apps
  registered with `--allow-shared` log in through these instead of their own Google client. A client ID can be in only
  one of the two lists (the contract rejects a client that is both shared and a scope's own).

Governance fields (`docs/governance-spec.md`, `docs/operations.md` "Governance"):

- `ownerKind` (default `account`): `account` = `owner` is a plain account whose keychain key signs owner calls;
  `sputnik` = `owner` is the council DAO (`owner` must equal `council.dao`) and owner calls are DAO proposals.
  `deploy-contract --transfer-owner` switches it once the DAO has accepted ownership.
- `council` (optional): `{factory, dao, members}`, the owner council (D81): a Sputnik DAO v2 named
  `<one label>.<factory>` with exactly three distinct members, none of them an env account. sandbox-dev's is created by
  `council-setup` (member keys in `.secrets/sandbox-dev/council/`); it exists before it becomes the owner.
- `watchdogs` (default none, ≤ 3): accounts the contract lets cancel, confirm and pause (`add_watchdog`); none may be
  an env or council account.
- `issuerKeyDelayMs` (≤ 7 days), `governanceDelayMs` (≤ 30 days): the delays `new` starts with (D80;
  sandbox-dev 120 000 and 60 000). `deploy-contract` sets them on chain if they differ (decreases wait, per contract).
- `allowSignerFullAccessKey`: the signer may keep a full-access key (D86). Only for `local*` / `sandbox*` envs on
  testnet: the schema refuses it outside testnet, `deploy-contract` refuses it in any other env, and a test checks that
  no committed manifest but sandbox-dev's sets it. Without it, `deploy-contract` blocks on any full-access key on the
  signer, and a new env's signer is created with the `--creation-plan` batch.

Deploy field (`docs/operations.md` "Simpler deploy", D1051):

- `deployConfirmations` (optional, `one` or `two`): how many confirmations `pnpm deploy:all <env>` asks for. `one`
  covers the database changes and the Worker deploy together; `two` asks before the database changes and again before
  the Workers. Absent: `one` on testnet, `two` on any other network; the schema refuses `one` off testnet.
  sandbox-dev doesn't set it.

Values containing `UNSET` are placeholders: `deploy-contract` skips the step that needs them (with a warning) until
they are filled in.

Batch C fields (`docs/batch-c-spec.md` "Manifest", `packages/env/src/dashboard.ts`; plan: `docs/batch-c-build-plan.md`):

- `appChangeDelayMs` (required, 60 000 … 7 days): how long a guarded change (an origin add, an auto-approve policy, a
  raw-signing enable) waits after its notice. At least 24 h on a production network, where `changeDelayMs` must be no
  shorter. sandbox-dev: 60 000 (its `changeDelayMs`). `gen` passes it to the API as `APP_CHANGE_DELAY_MS`; nothing
  reads it until batch C3.
- `ownerOriginAdds` (optional, `wait` or `instant`): when a web address an owner adds in the partner portal works.
  `wait`, or no field: after `appChangeDelayMs`, as every other guarded change. `instant`: as soon as its notice email
  is accepted; testnet only. sandbox-dev: `instant`. `gen` writes the API's `OWNER_ORIGIN_ADDS` and the console's
  `NOTICE_NOW` binding only for `instant`. A new env leaves it out for its first deploy (`docs/operations.md`
  "Owner-added web addresses").
- `console`, `files`, `admin`, `usage`, `email`, `ownerGrantDelayMs` (optional, all or none): the dashboard. Without
  them the env runs the API only. sandbox-dev has them since 2026-11-05 (milestone M4; its Workers named
  `hana-id-<x>-sandbox-dev` on `tingtc.workers.dev`, `admin.accessAud` still `UNSET`, `admin.accessTeamDomain` a
  placeholder until the Zero Trust team exists). With them, `admin.ts app:changes:announce` refuses the env (its admin
  Worker announces), and the API's `gen` passes `FILES_ORIGIN` and the longer `REFUSED_ORIGINS` (below).
  - `console`: `{workerName, d1Name, origin, authWorkerName, authOrigin, usersScreen?}` (the partner console and its
    script-free Google sign-in origin; the console client's only redirect URI is `authOrigin + "/callback"`;
    `usersScreen: true` turns the partner Users screen on, `gen` writing `USERS_SCREEN = "1"`, off when absent, D702;
    on in `sandbox-dev`).
  - `files`: `{workerName, origin, logosBucket, statementsBucket, exportsBucket}` (logos origin and the R2 buckets).
  - `admin`: `{workerName, origin, accessTeamDomain, accessAud, staffEmails, accessSessionDuration?}`:
    `accessSessionDuration` is the Access session in whole hours, `1h` to `8h`, default `1h`, and anything but `1h` is
    refused outside a dev env on testnet (D437; sandbox-dev sets `8h`); `accessTeamDomain` is
    `<team>.cloudflareaccess.com`, `accessAud` the Access application's 64-hex AUD tag (or `UNSET`), `staffEmails`
    the admin Worker's own lowercased allowlist behind the Access policy (D88), and the exact emails that policy
    includes: `access-setup <env>` creates the application and policies from this block, prints the team domain and
    AUD tag (`--yes --write-manifest` writes both here) and `--check` reports drift (D409). `opsEveryMinutes?` (D872):
    how often the admin's 5-minute trigger opens the usage ledger for the security feed and the on-chain watcher, `5`
    (the default: every run) or `15` (only the runs at `:00`, `:15`, `:30`, `:45`, beside the 15-minute ledger run, so
    Neon's free plan is woken four times an hour instead of twelve); the blocking notices go every 5 minutes either
    way, and a quarter hour that didn't run or failed is caught up once by the next run. `15` is refused on any network
    but testnet, with no override, and without `usage.neonPlan` (the catch-up reads the record the plan's tracking
    keeps). It becomes the admin's `OPS_EVERY_MINUTES` var
    (absent at 5; the triggers are the same). sandbox-dev sets `15`.
  - `usage`: `{neonRegion: "aws-ap-southeast-2", writerHyperdrive, adminHyperdrive, neonPlan?}` (D73). `neonPlan`
    (D872): `{computeHoursPerMonth, computeUnits}`, for a Neon plan with a monthly compute allowance (the free plan:
    sandbox-dev sets `100` and `0.25`): both the API and the admin get it as `NEON_PLAN`, note each ledger wake-up and
    show "Neon compute this month" on System status with alerts at 70% and 90% (docs/operations.md "Neon compute on
    the free plan"). Leave it out on a paid plan: nothing is noted or shown.
  - `email`: `{from, securityAlias}`: `from` is `Name <address>` or an address on the sending subdomain (D87), a sender
    SendGrid has verified for the admin Worker's key (D401), with no
    line break, quote or second address; `securityAlias` gets every blocking notice and direct alert.
  - `ownerGrantDelayMs`: how long a new owner stays a viewer (D89); the bounds of `appChangeDelayMs`.
  - Every dashboard origin is a Hana origin by the `vaultOrigin` rules, distinct from every other Hana origin (the
    API's, `vaultOrigin`, `authOrigin`) and, outside dev envs, on a different site from `vaultOrigin` (D38). Worker,
    D1, bucket and Hyperdrive names are distinct (the API's and the watchdog's included). `gen` passes the list of
    all Hana origins to the API as `REFUSED_ORIGINS` (`hanaOwnOrigins`) and `files.origin` as `FILES_ORIGIN`; the
    same `files.origin` goes to the auth page Worker (`FILES_ORIGIN`) and into the page build (`HanaEnv.filesOrigin`),
    the logo pages' `img-src` (batch C11), and to the files Worker (`apps/files`, `gen <env>`), which is deployed on it:
    a `workers.dev` files origin must be `<files.workerName>.<subdomain>.workers.dev`.

`cloudflare.accountId` (optional, D404): the Cloudflare account (32 hex, not a secret) of every Worker of the env but
the watchdog's: the API, its page Workers, the email issuer, the dashboard Workers and the demo. Every `gen` writes it
as the config's `account_id` and refuses a shell `CLOUDFLARE_ACCOUNT_ID` that names another account; it must differ
from `watchdog.cloudflare.accountId` (D86) unless `watchdog.cloudflare.sameAccountAsApi` says they share it (below).
Every script that runs wrangler for these Workers (the deploy commands, `deploy-check`, `env-secrets`, the admin CLI's
`--remote`, the key commands) gives wrangler `CLOUDFLARE_ACCOUNT_ID` from it and stops when the shell's
`CLOUDFLARE_ACCOUNT_ID` names another account (2026-12-09, D989: a login that sees two accounts made wrangler stop
and ask); the watchdog's commands get `watchdog.cloudflare.accountId` the same way. The secret commands also check
each Worker is on the named account before uploading (`--new-worker` for one not deployed there yet;
`docs/operations.md` "Secrets go only to a Worker that is there"). sandbox-dev names its main account since
2026-12-09. Without it wrangler deploys to `CLOUDFLARE_ACCOUNT_ID` or the login's account, as before; outside
`local*`/`sandbox*` envs `watchdog gen` requires it, so D86 can be checked. Origins off `workers.dev` (`apiUrl`, then a bare origin; the Hana origins; `emailIssuer.url`; the dashboard
origins; `watchdog.url` on the watchdog's account) are Custom Domains on a zone of that account, created by the deploy.
A dev env may put them all under one registrable domain; production keeps `vaultOrigin` on its own site (below).
Moving an env: `docs/operations.md` "Moving an env to another Cloudflare account".

`cloudflare.durableObjectLocation` (optional): the region for the Durable Objects every login shares (relayer keys, the
per-app and owner-action limiters), as a Cloudflare location hint (`apac`, `weur`, `enam`, …). Without it each object
lives wherever its first request happened to arrive. Pick the region of most users (sandbox-dev: `apac`, next to its
D1 database). Per-IP limiters always stay near their client. Changing it creates new objects in the new region.

`watchdog` (optional): the independent watchdog service of the governance batch (`apps/watchdog/README.md`,
`docs/operations.md` "Watchdog service"). Without it the env has no watchdog Worker (`watchdog gen` refuses it).

```json
"watchdog": {
  "account": "hana-id-watchdog-dev1.testnet",
  "cloudflare": { "accountId": "UNSET", "workerName": "hana-id-watchdog-sandbox-dev", "d1Name": "hana-id-watchdog-sandbox-dev" },
  "alertEmails": ["founder-a@example.com", "founder-b@example.com"],
  "alertFrom": "alerts@notify.example.com",
  "pager": "ntfy",
  "digestHourUtc": 0
}
```

- `account`: the watchdog's own NEAR account; never the signer, relayer, owner or MPC account. It must also be listed
  in `watchdogs` (the schema refuses it otherwise), which is how `deploy-contract` adds it on chain with
  `add_watchdog`. Its key (`WATCHDOG_KEY`) is a function-call key on it.
- `cloudflare.accountId`: the watchdog's **own** Cloudflare account (separate login and MFA from the API's, D86;
  sandbox-dev alone uses the API's account, D125),
  32 hex characters; `UNSET` until it exists (`gen` refuses `UNSET`). `workerName` must differ from the API's.
- `cloudflare.sameAccountAsApi` (optional, `true` only): says the watchdog shares the API's account, so the two
  `accountId`s may be equal (D125). The schema refuses it off testnet and when the two ids differ; `watchdog gen`
  refuses it outside `local*`/`sandbox*` envs; a test keeps it to `sandbox-dev.json`. Without it equal ids are refused
  (D86). Remove it when the watchdog gets its own account.
- `url` (optional, batch C14, D330): the watchdog Worker's https origin on its own account
  (`https://<workerName>.<subdomain>.workers.dev`, or a custom domain), no path, port or credentials; a workers.dev
  host must name `cloudflare.workerName`. The admin Worker reads `/status`, `/alerts`, `/actions` and posts acks there
  (`WATCHDOG_URL`, with the `WATCHDOG_STATUS_TOKEN` secret). Not a secret. A production manifest's admin `gen` refuses
  without it (`docs/operations.md` "Admin Worker" → "Security & monitoring").
- `alertEmails`: both founders (D85); `alertFrom`: an address on the dedicated sending subdomain (D87), verified in
  SendGrid for the watchdog's own key (`SENDGRID_API_KEY`, D401). sandbox-dev's are still placeholders
  (`alerts@example.com`, `watchdog@example.com`): its email channel can't deliver until both are real.
- `pager`: `ntfy`, `pushover` or `pagerduty` (D85, chosen at setup); its credentials are Worker secrets.
- `digestHourUtc` (0–23, default 0): the daily digest goes out on the first run after this hour (UTC).
- `relayerFunds` (optional, D150): thresholds in NEAR of the watchdog's read-only relayer funds check, each pair
  optional, `critical` below `warn`: `balance` (the `relayer` account's available balance; default 5 / 1),
  `sessionAllowance` (each session-pool key; 0.5 / 0.1), `ownerAllowance` (each owner-pool key; 0.1 / 0.02). Raise the
  allowance pairs when `deploy-contract` runs with larger allowances. A change needs `watchdog gen` and a redeploy.
- `pinnedIssuerKeys.email` (optional; email login, `docs/email-login-spec.md` "Watchdog", D190, D191): the signer
  policy the watchdog expects of Hana's email issuer, `{"required": 1, "signers": {"hana": ["<thumbprint>", …]}}`,
  each key by its RFC 7638 JWK thumbprint (43 base64url characters, the email issuer's `kid` for it), 1–3 signers,
  ≤ 8 keys in all, each key pinned once; optional `jwksUrl` (https; default `{emailIssuer.url}/v1/email/jwks.json`, or under `apiUrl` without `emailIssuer.url`). Absent
  means **nothing is pinned**: every email key is then unpinned (a pending one is cancelled, an active one pauses the
  contract) and an email issuer on chain is a critical alert. So pin before the owner posts the first email key
  (build plan batch 6). sandbox-dev has none until batch 4 creates the key. Order around a signer-policy upgrade
  (D191): pin a new signer's keys before the upgrade executes, raise `required` after it. A change needs
  `watchdog gen` and a redeploy (on the watchdog's own account: a pin change is the operator's, outside Hana's main
  account).
- `pinnedExitClients` (optional; the exit client, D468, D493): Hana Home's exit clients the watchdog expects on chain,
  `[["google","<client id>"],["email","hana-home"]]`, 1–4, each once (sandbox-dev also pins `["passkey","hana-home"]`
  since D1068, before it goes on chain: a pinned client on neither list warns `exit_client_missing` until then). An
  exit client on chain that isn't pinned pages critical, and pauses the contract when it is in force; absent means
  nothing is pinned. Pin before `set_exit_clients` (`docs/operations.md` "Hana Home exit client"). `exitAlertPerHour` (optional, default 20): exit sessions per hour that page
  `exit_volume_high` (the contract never refuses). A change needs `watchdog gen` and a redeploy.
- `pinnedIdentityKeys` (optional; the partner identity token, `docs/identity-token-spec.md` "JWKS and discovery",
  D210, D211): the RFC 7638 thumbprints (43 base64url characters; the kids) of the identity token's P-256 keys the
  watchdog accepts in Hana's identity JWKS, 1–8, each once. With `identityToken` in the manifest, **every one of its
  `publicKeys` must be pinned** (the schema refuses the manifest otherwise; extra pins are allowed and warn
  `identity_key_missing` until published). `scripts/identity-key.ts` writes them with the keys: `init` and `next` pin
  (deploy the watchdog first, then the API), `retire` unpins (deploy the API first, then the watchdog). Absent means
  nothing is pinned: every published identity key pages as unpinned. sandbox-dev pins its active and standby keys.

`emailIssuer` (optional; no env has it yet): the email login's issuer Worker (`apps/email-issuer/README.md`,
`docs/operations.md` "Email issuer", D196). Written by `scripts/email-issuer.ts <env> init`, never by hand for the keys:
`url` (the origin the issuer is reached at, D230: required when `apiUrl` is on `workers.dev`, and then the issuer's own
`https://<emailIssuer.cloudflare.workerName>.<the API's subdomain>.workers.dev`; absent, the API's URL, with a zone
route sending `/v1/email/*` to the issuer), `iss` (`{url}/v1/email`, `url` defaulting to `apiUrl`), `cloudflare` (its
own Worker and D1, never the API's or the watchdog's), `signer`
(`{kind: "worker-secret", activeKid}` on testnet; `aws-kms` is refused by `gen` until batch 10 and by the schema off
testnet for `worker-secret`), `publicKeys` (the JWKS: 2048–4096-bit RSA, e = 65537, kid = RFC 7638 thumbprint, the
standby included), `from` (user mail's `From`, on the user-mail sending subdomain), `sender` (`sendgrid`; `outbox` only
in `local*` envs), and optionally `dailySendBudget` (default 1000), `access` (`{teamDomain, aud, staffEmails}` for staff
client proofs) and `sendgridWebhookPublicKey`. A change needs `email-issuer gen` and a redeploy; a key change is also an
owner proposal on chain and a watchdog pin change.

`longSessions` (optional, testnet `local*`/`sandbox*` envs only; D1008, D1074): `{ "enabled": true }` lets the env's API and email issuer accept a
sign-in that lasts up to 7 days (24 hours without it) and an app's session length of up to 7 days less 10 minutes
(23 h 50 min without it); both get the var `LONG_SESSIONS = "on"`. Absent or `false`: off. A manifest on any other
network with it on is refused, and both `gen`s refuse it in a testnet env not named `local*` or `sandbox*`. On in
`sandbox-dev` (D1074, 2026-12-15). It changes no app by itself, and it must not go on before the env's contract is at
layout v6: `docs/operations.md` "Longer sessions (up to 7 days): the switch and the order" has the order.

`addGoogleToEmailOnly` (optional; D1228): `{ "enabled": true }` lets Google be added to an app that offers email alone (the
API's var `ADD_GOOGLE_TO_EMAIL_ONLY = "on"`; the staff CLI reads the same switch). Absent or `false`: refused. Off in every
env until a person gets one wallet whichever way they sign in, and that build is deployed there.

`passkey` (optional, testnet only; passkey-spec.md piece 6, P5-a): `{ "rpId": "<host>" }`, the env's passkey domain,
which must be exactly the host of `authOrigin` (never a parent name; a manifest without `authOrigin` is refused), and
only beside `rpcFallback` (piece 6-1: the vault reads every passkey fact from two NEAR providers) and `emailIssuer`
(D1062: a backup of a passkey wallet is refused when there is nowhere to show its notice, and the email issuer is
that channel; without it, a person who lost the passkey would find their backup opens nothing). With
it the API gets the var `PASSKEYS = "on"` (`POST /v1/login` takes a passkey proof; `GET /v1/app` lists `passkey` for
an app whose `login_methods` has it and whose scope's `passkey:<scope_id>` client is in force) and the pages' build
gets `HanaEnv.passkey` (the vault's passkey sign-in, for pages on SDK 0.8.0 or later; the sign-in window draws no
passkey until piece 6-2), and the API's config binds the email issuer as `EMAIL_ISSUER` for removal notices and the check before a new wallet (D1231: in every env with `emailIssuer`;
the plain `gen <env>` writes it, so `deploy:env` and `deploy:all` keep it). Absent: all of it is off. Only sandbox-dev's manifest has it (D1068, its auth origin's
host; a test refuses it in any other checked-in manifest); it must not be deployed before the env's contract is layout
v7 with the `(rp_id, origin)` pair in force (`docs/operations.md` "Passkey brakes"; the order: `docs/operations.md` "Switching passkeys on (sandbox-dev)"). Its limits come with piece 7.

`removalAlarm` (optional; D1060): the passkey removal burst alarm's levels, `{ "requests": { "warn": {"hour"?,
"day"?, "week"?}, "alarm": {…} }, "disputedCancels": { "warn": n, "alarm": n } }`. The API counts, across the env,
the removal requests and cancels it relayed, in fixed UTC windows (the clock hour, the UTC day, the limiter's 7-day
week, each judged on a sliding estimate with the previous window); a count reaching a level writes one `passkey_removal_burst` security event for that window, which the admin
feed emails to the security alias. A disputed cancel is one by a different sign-in than the one that asked; its levels
are per UTC day. Every level is a whole number from 1 to 1,000,000; each request level names at least one window; a
warning must be below its alarm in the same window. Absent: testnet's levels (requests warn at 10 an hour or 30 a day, alarm at
30 an hour or 100 a day; disputed cancels warn at 3, alarm at 10 a day); the strict mainnet block (requests warn at 5
an hour or 20 a day, alarm at 20 an hour, 50 a day or 150 a week; disputed cancels 2 and 5) on any other network.
`gen` writes the resolved levels as the API var `REMOVAL_ALARM`; the API reads anything it can't parse as the mainnet
block, never as off. Alert only: it refuses and pauses nothing. sandbox-dev sets testnet's levels explicitly.

`approvalWindow` (optional; simpler approvals piece 3, D1049): `{ "rejectMainOnRed": true }` makes "Reject" the main
button on an approval or automatic-approvals window with a red line, the other reading "Approve anyway" ("Allow
anyway"), in the same places. Only the auth pages' build changes (`HanaEnv.rejectMainOnRed`); no Worker var or CSP.
Absent or `false`: off, the window as before. No manifest has it; the Tech Lead turns it on after piece 6 (D1070
kept it off on sandbox-dev; `docs/operations.md` "Reject first on red windows").
`{ "simplerConsent": true }` (simpler approvals piece 5, D1058) gives the automatic-approvals window a short main view
with its technical rows under "More details" (`HanaEnv.simplerConsent`, the auth pages' build only). Absent or
`false`: the window as before. The keys are independent, each optional, and the block names at least one (`{}` is
refused). sandbox-dev has it on (D1070); no other manifest has it (`docs/operations.md` "The shorter
automatic-approvals window").
`{ "queueLine": true }` (piece 7, D1056) makes a request window with more waiting say "{n} more after this." in its
"who is asking" box, each request after the first start with "New request.", and the screen between two requests say
"Loading the request…". Only the auth pages' build changes (`HanaEnv.queueLine`). Absent or `false`: off. sandbox-dev
has it on (D1070); no other manifest has it (`docs/operations.md` "The line for queued requests").
`{ "reviewedPrograms": true }` (piece 6, piece C, D1078) has the approval window read a request against Journear's
reviewed program calls (`packages/core/src/reviewed-programs.ts`): a Sodax swap or bridge read in full, paying the
user's own account, gets its own title and card; one whose money goes elsewhere gets a red line of its own. Only an
entry the Tech Lead has signed (`docs/program-review.md`) counts, and none is signed yet, so for now it changes
nothing on screen. The auth pages' build only (`HanaEnv.reviewedPrograms`). Absent or `false`: off. No manifest has it
(`docs/operations.md` "Reviewed program calls").
`{ "earlyLayout": true }` (D1245) has an approval window opened while the wallet loads show its normal layout at once
(who is asking, grey bars, Cancel; with an SDK after 0.10.2 a message's text too), and refuses once the request that
follows a Cancel by itself. The vault's build and
the auth pages' build (`HanaEnv.earlyLayout`). Absent or `false`: off. No manifest has it, sandbox-dev included, until
Sodax's testing period is over (`docs/operations.md` "The approval window's early layout").
`{ "logos": true }` (D1244) has the approval windows draw the coins and networks we list by their logos, name bridged
and wrapped coins "Bridged USDT" and "Wrapped ETH" ("On Journear's list" under them), and show the app's tile on the
sign-in, email, automatic-approvals, export and email-sharing windows. The auth pages' build only (`HanaEnv.logos`).
Absent or `false`: off, the windows as before the logos. No manifest has it, sandbox-dev included, until Sodax's testing
period is over (`docs/operations.md` "Coin and network logos").
Each of the six is refused `true` outside a testnet dev env (`local*`, `sandbox*`): turning one on for another env
needs its own decision first (`approvalWindowProblems`).

`rpcFallback` (optional): a second NEAR JSON-RPC endpoint, `https` only and not `rpc` itself, ideally from another
provider. The vault and the export window read from it (session re-syncs, the login's registry check, transaction
polling) only when `rpc` errors or doesn't answer within 8 s; each read's answer comes from one endpoint. It is built
into the pages and joins `rpc` in their CSP (`NEAR_RPC_FALLBACK` in the generated Worker configs), so a change needs
`gen`, a page build and a redeploy of the API and both page Workers, and it reaches the email issuer, the admin, the
watchdog and the demo and stamps sites too: run `pnpm deploy:env` (`docs/decisions.md` D65). It is also the second
provider of every "both providers agree" check, which waits for the slower of the two, so pick a fast one that answers
browsers (CORS). sandbox-dev uses `https://near-testnet.drpc.org`, dRPC's free endpoint, since D977 (2026-12-08):
about 0.25 s a read from Malaysia, against 3.2 to 3.7 s for `https://rpc.testnet.near.org`, its value before (primary
`test.rpc.fastnear.com`, about 0.23 s). dRPC's free plan ends a request after about 2 s (HTTP 408) and allows 25
requests a second by its own page. `rpc.testnet.near.org` is run by FastNear, as `rpc` is: a different domain is no
proof of a different operator. That dRPC is another operator than FastNear is assumed, not verified: dRPC routes each
request to one of several node providers.

`rpcFallbackSpares` (optional, D1209): 1 or 2 more second providers after `rpcFallback`, `https` only (http only for
a loopback host in `local*` envs). A read that must come from two providers (a linked identity's path, the passkey
check, a partner label's code hash, a test app's block and key reads) asks `rpc` and `rpcFallback`, each alone; only
when `rpcFallback`'s read FAILS (a network error, HTTP 429 or 5xx, an error answer, no answer in time) is the next
spare asked, alone, and so on. An answer ends the list whatever it says: a disagreeing or malformed one is never
skipped past, and `rpc` is never replaced. The whole list shares that read's one limit (8 s), so a sign-in waits no
longer than with `rpcFallback` alone. Each spare stands in for `rpcFallback`, so the schema holds it to the same
rules: not `rpc`'s host and, outside `local*` envs, not `rpc`'s registrable domain; no host twice in the list
(`rpcFallback` included); refused without `rpcFallback`. Its host must be a plain DNS name under a registrable domain
(or loopback): no wildcard (`*.zan.top`), no `;` or other punctuation that would widen or split the pages'
`connect-src`, no IP, and no user name or password in the URL; `rpc` and `rpcFallback` get the same host rule
(`nearHostProblem`). The plain fallback, the warm-up, the API's own list and the
operators' scripts don't read it. It is built into the pages and their CSP (`NEAR_RPC_FALLBACK_SPARES`), so a change
needs a page build and a redeploy of the API and both page Workers (`pnpm deploy:env`). sandbox-dev:
`https://api.zan.top/near-testnet` (ZAN, Ant Group's node service, another operator than FastNear), after dRPC.
`rpcFallbackSpareOperators` names who runs each spare, in order: optional on testnet; on a production network
required, and none may be `rpcOperator`'s (`nearOperatorProblems`, `deploy-check`).

`rpcOperator`, `rpcFallbackOperator` (optional on testnet, required on a production network; D903): who runs `rpc` and
`rpcFallback`, the company or project operating each endpoint as its own terms name it ("FastNear"), not the domain;
trimmed, 1 to 64 characters with a letter or digit and no control, bidi, zero-width or other invisible character. The pages' "both providers agree" checks (a member's path, D263; a
test app's delegate action, D729; a partner label's NEAR code hash, D900) protect only when the two are run by
different operators, so on any network but testnet the schema and `deploy-check` refuse a manifest without
`rpcFallback`, without either operator, or with one operator for both (compared ignoring case, spaces and punctuation:
"FastNear", "fast near" and "Fast-NEAR" are one). On testnet one operator behind both is accepted (the Tech Lead,
2026-11-24) and the fields may be left out or name the same operator; sandbox-dev names none. `rpcFallbackOperator` is
refused without `rpcFallback`. Nothing but the manifest's rules and `deploy-check` reads them, so a change needs no
`gen` or redeploy. **Not in force until the schema admits another network:** `network` accepts only `testnet` today,
so a production manifest is refused before this rule runs (it is tested on hand-built production manifests). **A
declaration, not proof:** the names are compared as written, so "FastNear" and "FastNear Inc", "fastnear.com" or a
name with a look-alike letter count as different operators; a reviewer reading the manifest is the check that they
name who really runs each endpoint.

`apiRpcFallbacks` (optional, D435): the API's own NEAR RPC fallbacks, 1 to 3 `https` URLs (http only for a loopback
host in `local*` envs), distinct and none of them `rpc`. The API asks them in this order after `rpc` when an endpoint
gives no JSON-RPC answer (a network error, a timeout, HTTP 5xx or 429, a body that isn't JSON-RPC, a node with no
synced block), never for an answer, a JSON-RPC error included. Unset, the API falls back to `rpcFallback` alone. Only
the API reads it (`NEAR_RPC_FALLBACKS` in its generated config): a change needs the API's `gen` and a redeploy, no page
build. Every provider listed is trusted like `rpc` for the API's views whenever the ones before it fail, so list only
providers you would accept as `rpc`; keep provider API keys out of these URLs (the manifest is committed). sandbox-dev:
`https://near-testnet.drpc.org`, then `https://api.zan.top/near-testnet` (ZAN) and `https://testnet-rpc.intea.rs`
(Intear) since D1082 (2026-12-15; `https://rpc.testnet.near.org` last before, from D977: deprecated, about 3.2 s a
call, then 429 "THIS ENDPOINT IS DEPRECATED", and run by FastNear as `rpc` is). The API's first two endpoints are also
the passkey pair, read side by side (D972): fastnear and dRPC. The sessions floor reads every one of them at once
(D1077, D1082): four companies, one good read is enough; docs/operations.md "Ending every session reaches the unlock"
has the measurements and the playbook.

`apiRpcFallbackOperators` (optional on testnet; on a production network required with `apiRpcFallbacks`; D903): who runs
each `apiRpcFallbacks` URL, one name per URL in the same order. They may share an operator with `rpc` (the API only
fails over to them and never compares two answers); refused without `apiRpcFallbacks` or with another count.

`ckdNetworkKeySource` (written by `fetch-ckd-key`, D100): where the pinned `ckdNetworkKey` was read, `{blockHeight,
blockHash, rpcs}`: the final block and the hosts (never URLs) of the sources that all returned the same block hash and
key there, on at least three registrable domains. `fetch-ckd-key` pins only when every source answers and agrees, so a
wrong pin needs every source to give the same wrong answer.

`ckdSourceOperators` (optional on testnet, required on a production network; D904): who runs each host the CKD key is
read from, an object from the host as `ckdNetworkKeySource.rpcs` records it (`"near-testnet.drpc.org"`) to the operator's
name as its own terms give it (`"dRPC"`), with the same rules and comparison as `rpcOperator`. Keyed by host, not a list
beside `rpcs`, because `fetch-ckd-key` rewrites the source whole on every pin: a host may be declared before it is first
read, and the map stays as it is when the key is re-pinned. On any network but testnet the schema, `deploy-check` and
`fetch-ckd-key` (before it reads anything) refuse a manifest whose pinned key has no recorded source, whose recorded
hosts aren't all named, or whose hosts are run by fewer than three different operators. On testnet the field may be
left out, name some hosts only, or name one operator for several; sandbox-dev names none (its three hosts are run by
two operators: FastNear runs `test.rpc.fastnear.com` and `rpc.testnet.near.org`, dRPC runs `near-testnet.drpc.org`).
On every network, a host named in two places (`rpc`'s, `rpcFallback`'s or an `apiRpcFallbacks` URL's host and a
`ckdSourceOperators` key, or two of D903's fields) must name one operator in both (compared the same way), or the
schema and `deploy-check` refuse it. Nothing but those three reads it, so a change needs no `gen` or redeploy. **Not in force until the schema admits
another network**, as for `rpcOperator`; and **a declaration, not proof**: a reviewer reading the manifest is the
check that each name is who really runs the host.

`demoScopes` (optional, D1069): the scope ids the env's public demo pages use (`["s2"]` on sandbox-dev), each once,
at most 16. `scope:add-passkey-client` refuses them without `--allow-demo-scope`: the demo keeps Google and email only.

`near` (optional, D740): NEAR as a wallet chain. `near.demoGuestbook` (optional) is the account of the hackathon demo
contract `contracts/hana-guestbook`, which `deploy-guestbook <env>` deploys (`docs/operations.md` "Hackathon demo
guestbook (NEAR)"). On testnet it must end in `.testnet` (a named account, never an implicit or `.near` one), and it
must be an account of its own: never the signer, relayer, owner, MPC, a council account or a watchdog (the deploy puts
code on it). sandbox-dev: `hana-id-guestbook-dev1.testnet`, named like its other accounts. Changing it means a new,
empty guestbook (the contract has no upgrade path).

`near.demoStamps` (optional, D797) is the account of the Journear Passport stamps demo contract `contracts/hana-stamps`,
which `deploy-stamps <env>` deploys (`docs/operations.md` "Hackathon demo stamps (NEAR)"). The same rules as
`demoGuestbook` (a `.testnet` account of its own, never the guestbook's either), and it must be one of
`near.relay.receivers`: most of its stamps are relayed meta transactions. sandbox-dev: `hana-id-stamps-dev1.testnet`.
Changing it means new, empty passports (no upgrade path); the relay needs the API's `gen` and a redeploy to take a new
receiver.

`near.demoStampsPublishableKey` (optional, D958) is the stamps site's app key: the publishable key of the app the
hosted stamps site (`apps/stamps`) signs in with, which `pnpm deploy:env <env>` hands the site's deploy as
`HANA_STAMPS_PUBLISHABLE_KEY` (`docs/operations.md` "One-command deploy"). Public by design (it ships in the page), so
it may sit here; a `pk_test_` key only, and only with `near.demoStamps`. sandbox-dev: Stamp Trail's key
(`docs/operations.md` "Hosted stamps demo").

`evm.sponsor` (optional, D834–D836; **not live**: no env sets it, and the API has no sponsored route yet). Core's
pinned delegate table (`@hana-id/core/evm-sponsor`) has **no entry for Base Sepolia (84532) or Sonic testnet (14601)
yet**, only the local
chain 31337 (the delegate's deterministic deployment, which only `local*` envs may use), so today the API's `gen` and
the page build refuse any non-local env that carries the block (until the delegate is deployed and pinned): don't add
it to a manifest yet. EVM gas sponsorship, where Journear's own
relayer submits a user's signed batch through the pinned EIP-7702 delegate and pays the network fee within daily
budgets. Absent means the feature is off everywhere (fail closed). Testnet only.
`packages/env/src/evm-sponsor.ts` holds the schema, its rules and its bounds; the API parses the generated var again
with the same bounds (`apps/api/src/evm/sponsor-config.ts`) and treats anything it refuses as unconfigured.

```json
"evm": { "sponsor": {
  "relayerAddress": "0x…",
  "chains": { "84532": {
    "rpc": "https://sepolia.base.org", "rpcFallback": "https://base-sepolia-rpc.publicnode.com",
    "delegate": "0x…", "opStack": true,
    "maxGasPerTx": 300000, "maxFeePerGasGwei": 1, "maxPriorityFeePerGasGwei": 0.01,
    "maxCallsPerBatch": 4, "deadlineMaxS": 300, "minGas": 100000,
    "dailyBudgetEth": 0.02, "appDailyBudgetEth": 0.01, "lowBalanceEth": 0.05,
    "perUserPerDay": 30, "perAppPerDay": 2000, "sendsPerDay": 5000, "sendsPerMinute": 60,
    "requireKnownAccount": true } },
  "apps": { "app_…": { "84532": [ { "address": "0x…", "selectors": ["0x183ff085"], "exactCalldata": ["0x183ff085"],
                                    "maxDataBytes": 4, "label": "Journear demo check-in" } ] } } } }
```

- Addresses (`relayerAddress`, `delegate`, each target's `address`) are written in their EIP-55 checksummed form (an
  all-lowercase or mistyped one is refused), never the zero address; the relayer, the delegates and the targets are
  all different.
- `relayerAddress`: the relayer's EOA, which signs and pays for every sponsored transaction and is the `relayer` each
  signed batch names. Its key is the API secret `EVM_RELAY_KEYS`: a JSON array of one `0x` + 64 lowercase hex key in
  `.secrets/<env>/evm-relay-keys.json` (0600), made once by `scripts/evm-relay-keys.ts <env>` (which prints only the
  address); `gen <env> --dev-vars` writes it to `.dev.vars` only when the key's address is `relayerAddress`. The
  delegate itself is deployed by `scripts/deploy-evm-delegate.ts` (`docs/operations.md` "EVM sponsorship relay (not
  live)", D849).
- `chains`: 1 to 4, by decimal chain ID. Each must be one of core's `TEST_EVM_CHAINS`; the local dev chains 31337 and
  1337 only in `local*` envs. `opStack` is true exactly for the OP Stack test chains (84532 Base Sepolia, 11155420 OP
  Sepolia), which also charge an L1 data fee. `rpc` and `rpcFallback` (required outside `local*` envs: the vault signs a user's one-time setup only when both
  answer and agree on the account, D855; optional in `local*` envs, where the setup may then rest on `rpc` alone) are
  https URLs of DNS names (no IP
  literal, no loopback or link-local `.local` host, a dot and no trailing dot) with no credentials, path, query or
  fragment; a loopback host (http or https) only in `local*` envs; outside them the two are different providers
  (registrable domains). **No API keys in manifest URLs**: the manifest is committed, so a keyed RPC goes in a secret
  (`EVM_SPONSOR_RPC_<chainId>`: the one endpoint the relayer and the handlers read, and `rpc` then only receives
  broadcasts; required for each sponsored chain outside `local*` envs, where the API keeps sponsorship off and
  `deploy-check` fails without it; `rpcFallback` is never read, it only receives broadcasts, D851). `delegate` must be the delegate core pins for that chain
  (`@hana-id/core/evm-sponsor` `SPONSOR_DELEGATES`), checked by both generators (their command lines pass core's table)
  and again by the API at run time; a chain with no pinned delegate can't be sponsored, and an entry core marks as a
  placeholder (`placeholder: true`, a test stand-in; core has none today, its 31337 entry being the delegate's
  deterministic deployment) is accepted only in `local*` envs. Chain 31337 itself is allowed only in `local*` envs.
- Limits per chain, every one required except `requireKnownAccount`, with hard bounds: `maxGasPerTx` (50 000 to
  2 000 000), `minGas` (10 000 to 1 000 000, below `maxGasPerTx`), `maxFeePerGasGwei` (above 0, at most 100) and
  `maxPriorityFeePerGasGwei` (0 to `maxFeePerGasGwei`), both to 1 wei, and the tip cap at least 0.000000003 (3 wei:
  after the relayer's two × 1.125 fee bumps a send must still start with a tip of 1 wei); `maxCallsPerBatch` (1 to 8,
  and `maxCallsPerBatch` × the largest target `maxDataBytes` on the chain at most 30 720 bytes, the relayer's calldata
  limit for a batch's calls), `deadlineMaxS` (60 to 300: a user's action is cancelled at its deadline, so a short one
  frees the relayer sooner); `dailyBudgetEth` and `appDailyBudgetEth` (above 0, at most 1, to 1 gwei; the app's below the env's) and
  `lowBalanceEth` (at most 10), all three in the chain's own coin whatever their names say (ETH; S on Sonic testnet,
14601, where `opStack` is `false`); `perUserPerDay` (1 to 10 000), `perAppPerDay` (1 to 1 000 000, below `sendsPerDay`),
  `sendsPerDay` (to 10 000 000), `sendsPerMinute` (to 100 000). One transaction's worst case, `maxGasPerTx` ×
  `maxFeePerGasGwei`, must fit in `appDailyBudgetEth`. `requireKnownAccount` (default true): sponsor only accounts the
  wallet directory holds for the app's users; `false` only in `local*` envs (the relayer would otherwise pay for
  anyone holding a publishable key; D836 as amended). `autoRestart` (optional, default false, D890): a pause because the
  relayer wallet ran out of money may end by itself after a refill, on the relayer's own checks; leave it off until the
  six "Checks on Base Sepolia before switching on" (docs/go-live-after-freeze.md) are recorded; staff Resume always works.
- `apps`: the staff-only allowlist (D835), at most 8 apps (`app_…` ids), each naming at least one configured chain
  with 1 to 8 targets in all. A target is a contract `address`, its allowed function `selectors` (1 to 8 distinct,
  `0x` + 8 lowercase hex), `maxDataBytes` (required, 4 to 8192: no sponsored call's data is longer), optional
  `exactCalldata` (1 to 8 distinct entries, `0x` + lowercase hex, whole bytes, 4 to 2048 bytes, each starting with one
  of `selectors` and no longer than `maxDataBytes`) and a staff-facing `label` (1 to 64 characters, no control or
  formatting characters, no outer spaces). A selector with `exactCalldata` entries matches only a call whose data is
  exactly one of them, so nothing can be appended at the sponsor's cost; use it for every function whose arguments
  are fixed (the demo's `checkIn()` takes none: `["0x183ff085"]`). A selector without entries matches any data starting
  with it, up to `maxDataBytes`. Calls carry no value: there is no field for one. An empty `apps` sponsors nothing.
- `gen` writes the block as the API var `EVM_SPONSOR` and the page build puts `{ chainId: { delegate, relayer, rpc,
  rpcFallback? } }` into the vault's envs (`HanaEnv.evmSponsor`; the vault reads the account's setup from those public
  endpoints itself, D855, so `rpc` and `rpcFallback` must stay key-free and reachable from a browser, CORS included); a change needs `gen`, a page build and a redeploy of the API and the
  pages. A `__proto__`, `constructor` or `prototype` key anywhere in the block
  is refused.

`evm.preview` (optional, D976 phase 2; testnet `local*`/`sandbox*` envs only; **on in `sandbox-dev`** since D1076,
2026-12-15, with the block below, off in every other env). The approval window's EVM transaction preview: for an
EVM transaction it can't read exactly, the window tries it out first on two public providers and shows what that run
moved, as an estimate (`docs/architecture.md` "EVM transaction preview: the approval window"; switching it on:
`docs/operations.md` "EVM transaction preview"). `packages/env/src/evm-preview.ts` holds the schema and its rules.

```json
"evm": { "preview": { "chains": {
  "84532": { "rpc": "https://sepolia.base.org", "rpcFallback": "https://base-sepolia-rpc.publicnode.com" },
  "11155111": { "rpc": "https://ethereum-sepolia-rpc.publicnode.com", "rpcFallback": "https://sepolia.drpc.org" }
} } }
```

- Testnet only, and there a `local*` or `sandbox*` env only (D1076: the schema, both `gen`s and deploy:env refuse it in
  any other env, which needs a decision of its own). One or two chains, each Sepolia (11155111) or Base Sepolia
  (84532), the engine's own list, each with its Permit2 code hash pinned in `PERMIT2_CODE_HASHES`
  (`packages/core/src/evm-preview/permit2-pins.ts`): the page build, `gen` and deploy:env refuse a chain without one
  (`docs/operations.md` "Permit2 code hash pins").
- `rpc` and `rpcFallback`: public, key-free endpoints of two different providers: https (plain http to loopback
  only in `local*` envs), no path, query, fragment, credentials or IP address; different origins, and outside
  `local*` envs different registrable domains (two companies: the window shows an estimate only when both agree).
- `gen` and the page build put `{ chainId: { rpc, rpcFallback } }` into the auth pages' envs (`HanaEnv.evmPreview`,
  checked again against the engine), and `pages-wrangler.ts` gives the auth Worker `EVM_PREVIEW_ORIGINS` (every
  origin, sorted, space-separated) for `/approve`'s CSP. A change needs `gen`, a page build and a redeploy of the page
  Workers. Without the block: no preview, no var, the CSP as before. A `__proto__`, `constructor` or `prototype` key
  anywhere in the block is refused.

`evm.mainnet.preview` (optional, D1212; testnet `local*`/`sandbox*` envs only; **in sandbox-dev's manifest alone**, for
Base and Sonic: Sonic's switch-on, `docs/operations.md` "Sonic switch-on on sandbox-dev"). The same preview in the staff mainnet demo's window, on the demo's
mainnets: the twin of `solana.mainnet.preview`, in `evm.preview`'s shape (`docs/architecture.md` "EVM transaction
preview: the approval window", "The staff mainnet demo's mainnets"; switching it on: `docs/operations.md` "The preview
in the staff mainnet demo's window").

```json
"evm": { "mainnet": { "preview": { "chains": {
  "8453": { "rpc": "https://mainnet.base.org", "rpcFallback": "https://base-rpc.publicnode.com" }
} } } }
```

- Testnet only, and there a `local*` or `sandbox*` env only (the schema, the page build, `gen` and deploy:env refuse it
  anywhere else). Base mainnet (8453) and Sonic mainnet (146), the engine's `PREVIEW_MAINNET_DEMO_CHAINS`; never a test
  network, and no other mainnet. A `"146"` entry is also Sonic's one switch in the staff mainnet demo (with the page's
  SDK at 0.10.0 or later, D1213): the vault then signs on 146 and `gen api` writes `MAINNET_DEMO_SONIC=on`. Both chains'
  Permit2 pins were re-derived by the Tech Lead on 2026-12-22, so no code gate remains: an entry is taken by the build,
  `gen` and deploy:env. Add one only after a person's probe run on both providers of that chain, in a reviewed change,
  then deploy. The endpoint rules are `evm.preview`'s
  (public, keyless, two companies), and outside `local*` envs neither endpoint may be an origin `evm.preview` uses.
- Each chain needs its Permit2 pin in `PERMIT2_CODE_HASHES` and **not** on `PERMIT2_PINS_AWAITING_TECH_LEAD`: the page
  build, `gen` and deploy:env refuse the block otherwise, and the page build also refuses to run at all while any
  manifest names a mainnet-demo chain whose pin awaits. Base and Sonic mainnet's pins are off it (re-derived
  2026-12-22).
- `gen` and the page build put `{ chainId: { rpc, rpcFallback } }` into the auth pages' envs (`HanaEnv.evmMainnetPreview`),
  and `pages-wrangler.ts` adds its origins to the auth Worker's `EVM_PREVIEW_ORIGINS` for `/approve`'s CSP. Without the
  block: no mainnet preview, no fetch, no origin.

`solana` (optional, Solana phase 1, D1095, D1098; testnet `local*`/`sandbox*` envs only; **off in every env**: no
checked-in manifest has it until the Tech Lead approves phase 1's wording). The switch for Solana: the address in
`hana.addresses`, the key export and a plain SOL send on devnet (`docs/architecture.md` "Solana requests").
`packages/env/src/solana.ts` holds the schema and its rules.

```json
"solana": { "network": "devnet", "rpc": "https://api.devnet.solana.com", "rpcFallback": "https://solana-devnet.gateway.tatum.io" }
```

- `network` is `devnet`, the only cluster phase 1 signs for (its genesis hash is pinned in core, not here).
- `rpc` (required) and `rpcFallback` (optional): public, key-free devnet endpoints, with `evm.sponsor`'s URL rules
  (https; plain http to loopback only in `local*` envs; no path, query, fragment, credentials or IP address). The
  vault asks every one before it signs and all must agree; a second must be another origin, and outside `local*`
  envs another registrable domain.
- `gen` and the page build put `{ network, rpc, rpcFallback? }` into the vault's envs (`HanaEnv.solana`), and
  `gen-wrangler` gives the API Worker `SOLANA_RPC_ORIGINS` (the origins, sorted, as JSON) for the vault page's CSP.
  A change needs `gen`, a page build and a redeploy. Without the block: no Solana anywhere, no var, the CSP as before.
- Outside `local*`/`sandbox*` envs (row 7.24 of `docs/mainnet-readiness.md`, written now though no such env may have
  the block yet) `rpcFallback` is required: two providers from two companies.
- `preview` (optional, Solana phase 2, D1104, D1109; off in every env): `{ "rpc": …, "rpcFallback": … }`, the two
  providers the approval window test-runs a plain SOL send with (`docs/architecture.md` "Solana test run"). Both are
  required, other origins, and outside `local*` envs other registrable domains. The URL rules are the ones above,
  except that a path of at most two plain lowercase words is allowed (letters and single hyphens, no digits, at most
  12 characters each; OnFinality's keyless endpoint is
  `https://solana-devnet.api.onfinality.io/public`); never a query or credentials. The page build puts it into the
  pages' envs (`HanaEnv.solanaPreview`; the vault only reads that it is there, below, and never fetches them) and
  `gen-wrangler` adds its origins to the auth Worker's `EVM_PREVIEW_ORIGINS` (beside the EVM preview's), so only
  `/approve`'s CSP names them. Check a pair first with the probe (`docs/operations.md` "Solana test run").
  **Token sends need it (Solana phase 3b, D1113):** the vault signs a Solana token send only in a build with this
  block, whose approval window runs the two-provider check that holds Approve; without it every token send is
  refused before any popup (`solana_token_check_off`). Run the probe's token run first (`docs/operations.md` "The
  probe's token run").

```json
"solana": { "network": "devnet", "rpc": "https://api.devnet.solana.com", "preview": { "rpc": "https://api.devnet.solana.com", "rpcFallback": "https://solana-devnet.api.onfinality.io/public" } }
```

`solana.mainnet` (optional, M2b, D1164, D1137, D1173; **off in every env**; nothing signs for mainnet without
`demoSends`, below). The mainnet providers. Nested in `solana`, so it can exist only where the
block can: a testnet `local*`/`sandbox*` env; anywhere else the whole block is refused.

- `rpc` (required) and `rpcFallback`: the public, key-free mainnet endpoints the vault will ask whether a transaction
  is on mainnet (both must answer and agree). **`rpcFallback` may be left out only where the env's mainnet use is the
  staff demo** (a testnet `local*`/`sandbox*` env; any one https host meeting the rules; D1173: the demo runs Solana
  mainnet on PublicNode alone, the chosen provider, an
  accepted risk bounded by the demo wallet's Solana balance); anywhere else one provider is refused
  (`solana.mainnet.rpcFallback is required outside the staff mainnet demo …`), and before live apps sign on Solana
  mainnet a second independent provider is a must (`docs/mainnet-readiness.md` row 7.31). The URL rules are `rpc`'s
  above, for the one provider too. Two origins, and outside `local*` envs two registrable domains, neither under a shared hosting suffix (the
  Public Suffix List's private section, such as `workers.dev`, `vercel.app` or `github.io`: two tenants there are
  not two companies). **The two must be run by independent operators**, which the schema can't see (one company can
  own two domains, or resell another's nodes): the Tech Lead checks it before the pair goes into a manifest.
- `preview` (optional): `{ "rpc": …, "rpcFallback": … }`, the approval window's mainnet test run, with `preview`'s
  rules above (a short plain path allowed); `rpcFallback` may be left out in the staff demo only, as above. It may use
  the vault pair's origins.
- Two given (anywhere): every pair rule here applies as written.
- No mainnet endpoint may be on a host the block's devnet endpoints use (`rpc`, `rpcFallback`, `preview`), on any
  port (in `local*` envs, where all are loopback ports, an origin): one host can't be asked to be two networks.
- With it, one devnet provider is still enough in a dev env (D1137 point 3: `rpcFallback` stays optional there).
- `gen` and the page build put `HanaEnv.solanaMainnet` (`{ rpc, rpcFallback? }`) and, with `preview`,
  `HanaEnv.solanaMainnetPreview` into the pages' envs. `gen-wrangler` adds the pair's origins to `SOLANA_RPC_ORIGINS`
  (the vault page's CSP; no new var) and `mainnet.preview`'s to the auth Worker's `EVM_PREVIEW_ORIGINS`, so only
  `/approve`'s CSP names those. Without the sub-block every field, var and policy is exactly as before. `gen-wrangler`
  refuses more than 4 origins in either var (the most the vault page reads).
- A top-level `mainnet` key is refused, with a message pointing here and to `sui.mainnet`.
- `demoSends` (optional, M3d, only `true`): lets the staff mainnet demo sign Solana mainnet sends in this env (a demo
  build; each app still needs the staff switch). Absent, every Solana mainnet request is refused before any popup.
  **Not set anywhere.** Set it only at the Tech Lead's switch-on, after the test-send check (D1165) is deployed to the
  env and seen working, and with the rest of M3 merged and deployed first: M3g's window pieces (built: Approve held when the agreed Solana setup fee is above `SOLANA_TOKEN_SETUP_MAX_LAMPORTS`; and the end-to-end test of one Solana and one Sui mainnet send through the popup, `apps/e2e/tests/mainnet-demo-solsui.spec.ts`) (`docs/operations.md`). `sui.mainnet.demoSends` is the same flag for Sui (M3e).

The staff demo's shape (D1173, sandbox-dev; not in any manifest yet):

```json
"solana": {
  "network": "devnet",
  "rpc": "https://api.devnet.solana.com",
  "mainnet": {
    "rpc": "https://solana-rpc.publicnode.com",
    "preview": { "rpc": "https://solana-rpc.publicnode.com" }
  }
}
```

A live or production env would add each `rpcFallback`: a second independent provider, not chosen yet (row 7.31).

`sui` (optional, Sui phase 1, D1095, D1103; testnet `local*`/`sandbox*` envs only; **off in every env**: no
checked-in manifest has it until the Tech Lead approves phase 1's wording). The switch for Sui: the address in
`hana.addresses`, the wallet record and Passport Home, the key export and a plain SUI send on Sui testnet
(`docs/architecture.md` "Sui requests"). `packages/env/src/sui.ts` holds the schema and its rules.

```json
"sui": { "network": "testnet", "graphql": "https://graphql.testnet.sui.io/graphql" }
```

- `network` is `testnet`, the only network phase 1 signs for (its chain identifier is pinned in core, not here).
- `graphql` (required) and `graphqlFallback` (optional): public, key-free Sui testnet GraphQL endpoints whose path is
  exactly `/graphql`, otherwise with `evm.sponsor`'s URL rules (https; plain http to loopback only in `local*` envs;
  no query, fragment, credentials or IP address). The vault asks every one before it signs and all must agree; a
  second must be another origin, and outside `local*` envs another registrable domain. One (Mysten's) is enough on
  testnet; mainnet needs two (`docs/mainnet-readiness.md` 7.25).
- `gen` and the page build put `{ network, graphql, graphqlFallback? }` into the vault's envs (`HanaEnv.sui`), and
  `gen-wrangler` gives the API Worker `SUI_GRAPHQL_ORIGINS` (the origins, sorted, as JSON) for the vault page's CSP
  and `SUI_WALLETS` `"on"` (the API then takes Sui records and export labels and lists `sui` in `walletChains`). A
  change needs `gen`, a page build and a redeploy. Without the block: no Sui anywhere, no var, the CSP as before.

`sui.preview` (optional, Sui phase 2, D1112, D1114; **off in every env**): the approval window's test run of a
plain SUI send (`docs/architecture.md` "Sui test run"). Two Sui testnet gRPC-web endpoints, `grpc` and `grpcFallback`,
each a bare `https` origin (no path, query or credentials; plain http to loopback only in `local*` envs), different
origins, and outside `local*` envs (so in `sandbox*` envs too) two registrable domains. They back only the test run, never signing (the
vault keeps `graphql`). `gen` puts them into the auth pages' envs (`HanaEnv.suiPreview`, not the vault's) and
`gen-wrangler` adds their origins to the auth Worker's `EVM_PREVIEW_ORIGINS`, so only `/approve`'s CSP names them.
Check a pair first with the probe (`docs/operations.md` "Sui test run"). **Token sends need it (Sui phase 3, D1122):**
the vault signs a Sui token send only in a build with this block, whose approval window runs the token-send check on
these two providers and holds Approve until both agree the send is exact; without it every token send is refused
before any popup (`sui_token_check_off`). So adding the block switches Sui token sends on (after the probe's token
run, `docs/operations.md` "Sui token sends"), and removing it switches them off.

```json
"sui": { "network": "testnet", "graphql": "https://graphql.testnet.sui.io/graphql", "preview": { "grpc": "https://fullnode.testnet.sui.io", "grpcFallback": "https://testnet.sui.rpcpool.com" } }
```

`sui.mainnet` (optional, M2b, D1164, D1137; **off in every env**; nothing signs for mainnet yet: the port still takes
only `testnet`, M3 opens mainnet). The mainnet providers, on gRPC-web (not GraphQL). Nested in `sui`, so it can exist
only where the block can: a testnet `local*`/`sandbox*` env; anywhere else the whole block is refused.

- `grpc` and `grpcFallback`, **both required**: the two public, key-free mainnet gRPC-web endpoints the vault will ask
  about a transaction's coins (both must answer and agree; there is no one-provider shape). Each a bare `https`
  origin, as `sui.preview`'s (no path, so no GraphQL URL; plain http to loopback only in `local*` envs). Two origins,
  and outside `local*` envs two registrable domains, neither under a shared hosting suffix (as `solana.mainnet`'s).
  **The two must be run by independent operators**, which the schema can't see: the Tech Lead checks it.
- `preview` (optional): `{ "grpc": …, "grpcFallback": … }`, the approval window's mainnet test run, with
  `sui.preview`'s rules. It may use the vault pair's origins.
- No mainnet endpoint may be on a host the block's testnet endpoints use (`graphql`, `graphqlFallback`, `preview`), on
  any port (in `local*` envs, an origin): one host can't be asked to be two networks.
- With it, one testnet provider is still enough in a dev env (D1137 point 3: `graphqlFallback` stays optional there).
- `gen` and the page build put `HanaEnv.suiMainnet` (`{ grpc, grpcFallback }`) and, with `preview`,
  `HanaEnv.suiMainnetPreview` into the pages' envs. `gen-wrangler` adds the pair's origins to `SUI_GRAPHQL_ORIGINS`
  (the vault page's CSP; the var keeps its name though it then holds gRPC origins too) and `mainnet.preview`'s to the
  auth Worker's `EVM_PREVIEW_ORIGINS`, so only `/approve`'s CSP names those. Without the sub-block every field, var
  and policy is exactly as before.

```json
"sui": {
  "network": "testnet",
  "graphql": "https://graphql.testnet.sui.io/graphql",
  "mainnet": {
    "grpc": "https://fullnode.mainnet.sui.io",
    "grpcFallback": "https://rpc-mainnet.suiscan.xyz",
    "preview": { "grpc": "https://fullnode.mainnet.sui.io", "grpcFallback": "https://rpc-mainnet.suiscan.xyz" }
  }
}
```

`vaultOrigin` and `authOrigin` (optional in the schema until every deployed env has them; `gen` refuses an env
without them and the page build skips it): the origins of Hana's key vault page and of its login, approval and export pages. Set both or neither. Each is a bare origin
(`https://host[:port]`, no path or trailing slash); `https` is required, and loopback (`localhost`, `*.localhost`,
127.0.0.0/8, `[::1]`, also with a trailing dot or as IPv4-mapped `[::ffff:7f00:1]`) is allowed only in envs whose name
starts with `local`. Any other host must be a real DNS name under a registrable domain: no IP address (`0.0.0.0` and
private ranges included), bare public suffix (`workers.dev`), single label or trailing dot, in any env. The two must be
different origins, neither may be `apiUrl`'s origin, and outside `local*`/`sandbox*` envs all three must be different
sites (registrable domains, Public Suffix List rules), so the key-holding frame shares no cookies or storage with the
pages that handle tokens or with the API. sandbox-dev's two `*.tingtc.workers.dev`
hostnames are one site, which only a dev env allows. Google redirects to `{authOrigin}/login/callback`, so changing
`authOrigin` breaks own-client partners' redirect registrations (not addresses). `@hana-id/web` builds its pages only
for envs that set both, and its published package (`build:lib`) carries exactly those envs. Both builds fail if one
of them still has an `UNSET` value; the package build also fails on a `local*` env (`docs/operations.md` "Releasing
the SDK packages").
