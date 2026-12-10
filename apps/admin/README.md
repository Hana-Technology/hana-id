# @hana-id/admin

The Journear Passport staff console ("Hana" in code: `hana-id-admin-<env>`, `docs/batch-c-spec.md` "Hana admin console"): a Cloudflare Worker on
`admin.origin` behind Cloudflare Access, serving a plain-JavaScript SPA (`public/`) and its `/api/*` backend. Every
`/api/*` request needs a valid Access JWT of an email on `admin.staffEmails` (checked in the Worker too, D88), then the
CSRF checks. It holds no D1 and no NEAR key: it calls the API's `AdminRpc` (`API`), the console's `StaffRpc`
(`CONSOLE`) and, for the Users screen, the email issuer's `DirectoryRpc` (`ISSUER`, C8b); it keeps its own state in the
usage ledger's `ops` schema (`USAGE_DB`, Hyperdrive, role `usage_admin`) and sends every email through SendGrid
(`@hana-id/sendgrid`, its own Mail-Send-only key `EMAIL_API_KEY`, D401).
**Live on sandbox-dev since M4 (2026-11-06)** (`docs/operations.md` "What sandbox-dev runs").

Reference: routes and crons in `docs/api.md` "Admin Worker"; setup, the crons' call budget, the Users screen's deploy
order and the runbooks in `docs/operations.md` "Admin Worker"; invariants in `docs/security.md` "Admin Worker";
decisions D278–D285 (C8), D320–D329 (C12), D330–D338 (C14), D360–D369 (C13), D380 (the call budget), D388–D392 (C8b).

## Screens

The left nav groups the screens by task (D420):

| Group | Screens |
|---|---|
| Overview | **Status** (D425): the landing page (`/`), every part of the env at a glance, below |
| Partners | **Organisations**: the list, "Invite a new partner" (a new organisation's first owner) and **Pending invites** (below); an organisation's members, invites, owner grants, "Register a scope for this organisation" (below), apps ("Create an app", "Move a legacy scope here"), security contacts, recent app changes and its danger zone (freeze, suspend every app); an app's suspension switches, allowed origins, guarded changes, signing settings, publishable keys and danger zone. **Legacy apps** (`org_legacy`) has its own page: its scopes, each with "Move to an organisation" |
| Support | **Users** (C8b), **Support ID lookup** (C15) |

An organisation's page also has a **Platform keys** panel (D918): the org's platform keys (state, fingerprint, scopes,
who registered them), **Register the key** (the fingerprint read back with the network: the reason says how; the key
then waits for an owner's acceptance or a second staff member's **Approve**, never yours), **Stop** and **Cancel**, and
the platform switch (**Switch platform keys on** names every key working or waiting as the review; off at once). The
5-minute run sends the platform key notices (announcement, confirmation, stop, expiry warnings) to the security alias,
the org's security contacts and its owners, and once an hour checks the freeze mirror (`src/platform.ts`). D930: the
panel also shows the org's limits, each key's last use and the **Activity** (each call: what, app, key, result, the
caller's network, request id; Older); **Platform queue** (Security) lists every waiting platform web address and key
across orgs; an app the platform made says so ("Made by the platform", its key) and who holds its partner suspension,
and its mainnet demo switch adds the shared wallet's warning to its confirmation (H3). The change notices send one email
per platform request, each web address with its own cancel link, with the real wait and no waiver. D931: those emails also
go to every owner of the org, with "or sooner if an owner of your organisation confirms them" and a **Check and confirm in
the partner portal** link (it only opens the console's page); staff web addresses on a platform-created app or a
shared wallet go the same way, grouped per request ("New web address(es) added by Journear staff for {app}", waiting
24 hours unless a second person confirms them); the confirmation's notice (`runConfirmationNotices`, purpose
`origin_confirmed`) goes to the alias, the contacts and the owners with one removal link per web address (7 days),
armed before the first send (a delivered link works while another recipient refuses), acked after every send, a
failed run retried later (at most an hour apart) until 7 days after the confirmation, `notice_stuck` logged from 24
failures and `notice_not_sent` once the 7 days end; staff are "Journear staff" in these emails. D934 (piece P12): a web
address the app may use only inside its other web addresses (a network's widget) shows "Only inside the app's other web
addresses" on the app page's Allowed origins, its guarded change and the Platform queue; the staff **Propose origins**
form has a tick box, "Only inside the app's other web addresses (a widget)", which marks every address of that request
(`POST /api/apps/:app/origins` with `frameOnly` → `AdminRpc.addOrigins`, each still guarded as any add); every other
address (not the `http://localhost:*` wildcard) offers **Make it frame-only**, a tightening at once behind a
confirmation (`POST /api/apps/:app/origins/frame-only` → `AdminRpc.frameOnlyOrigins`); the way back is a removal and a
new add, which waits. The change notice, the platform's and the four-eyes request emails and the confirmation's notice
add one row under such an address, "Where it works: Only inside the app's other web addresses (for example a widget in an
iframe). Opened on its own, the wallet won't load there."; every other email is byte for byte as before. The **Platform queue** adds "Waiting for a second person" (a second staff member's **Confirm…**
with a reason of at least 20 characters, `POST /api/platform/confirm-staff-origins` → `AdminRpc.confirmStaffOrigins`,
the Access identity as the actor; never the proposer) and "Confirmed in the last 7 days" (who asked, who confirmed and
when, working or removed since).
| Security | **Security & monitoring**, **Feed and notices**, **Partner labels** (D894, below), **Platform queue** (D930), **Pending upgrades**, **Playbooks** (C14), **Audit log** (the console's rows, an org's app changes, the issuer's directory reads) |
| Email login | **Email issuer**: the window's totals in a stats strip, then tokens, mail with bounce and complaint rates, refusals by limit, alert occurrences per app and day, and the signer policy against the pins (batch 10's KMS figures say so). **Account links**: the totals in a stats strip, links per app and day, today against the 7-day median (build plan batch 9, D446, D448). Both pick their window (7, 14 or 31 days) with a segmented control (D765) |
| Money | **Reports**, **Statements**, **Rates** (C12) |
| System | **Retention** (C13) |

**Pending invites (D696).** An invite to a new organisation has no organisation page until its first owner accepts
(the organisation is created then), so the Organisations page lists these invites itself, above the organisations,
whenever there is at least one (and at once after "Invite a new partner" sends one, the page re-reads it): the
organisation's name (the invite id under it), its type, the invited address, the state in words (**Waiting for the
email to go out**, **Email sent, waiting for them to accept**, **Accepted**, **Revoked**, **Expired**, an ended one with
when it ended), when the email went out, when it expires, and **Revoke** on an open one (confirmed in the page; the
existing `POST /api/invites/:id/revoke`). Open invites, then those that ended in the last 30 days, at most 100
(`GET /api/invites/new-orgs`, `StaffRpc.newOrgInvites`). A failed read is said in the panel; the list still shows.
Invitations into an existing organisation stay on that organisation's page ("Invites", where Revoke is likewise on open
invites only: an expired one can't be revoked).

**After "Create an app"** the green "Created app_…" box with the publishable key stays where it is and the Apps table
above it is re-read and redrawn in place (the page isn't re-rendered, so the key isn't lost); if that read fails, the
box says to reload. **`passkeys_required`** (D242's gate, which the console applies on every network but testnet,
D698) reads "Only one partner organisation for now", with the real cause and the two ways on (revoke the open partner
invite, or choose type Internal).

**Times in emails (D697).** A time in a sentence reads as a date ("18 November 2026, 04:54 UTC", `readableTime` in
`src/email/render.ts`): the invite's expiry, in the body and the preview line, and the retention job's "was due at".
Tables and lists keep the exact ISO time (`isoTime`) in staff mails and in the digests' text part (each digest row's
`rowTime`, which shows an invalid time raw and flagged instead of throwing, D704), so it can be copied and compared;
the designed partner notices below show their table times in words too, and so does the digests' HTML part (D704).

**Names and look (D765).** Every partner and staff mail names the product "Journear Passport" and the service
"Journear": the subject prefix is `[Journear Passport <env>]` (after D419's label), the body's first line on a labelled
env "Not production: this email is from Journear Passport <env> (testnet), for testing.", and the small print "Sent by
Journear Passport security. Journear never asks you to approve anything from an email. To reach Journear security,
reply to this address or write to your Journear contact." The words are otherwise as before. The designed mails take
the Journear Passport design system's look from `@hana-id/brand/email` (teal primary, the teal-biased neutrals, 8 px
buttons, 12 px cards, the Journear lockup as the hosted logo, alt "Journear Passport").

**Partner security notices (D699, D700).** The pending change (every kind), the invite notice to owners and contacts,
the owner grant, the login-methods change and the on-chain proposal and change use the designed layout
(`render(..., design)`, `notice` in `src/email/messages.ts`): a fixed heading, D419's banner, the hosted logo, the
cancel or console link as the one button, every value as unlinked text. The pending change's subject names the change
("New allowed origin proposed for {app}", "Auto-approve policy proposed for {app}", "Raw signing proposed for {app}")
and its "Change" row reads "Add an allowed origin (gc_…)". The statement notice and the staff alerts keep the plain
HTML.

**The feed's digests (D704).** `changesDigest`, `auditDigest` and `securityDigest` use the same layout with fixed
headings ("Changes to your apps", "Console activity", "Security events were recorded", singular forms for one row)
and no link. Their rows are a `rows` block (`src/email/render.ts`): each row's one line for the text part, as before,
and, for the HTML part, its title in words with its code under it, labelled lines (When in words, By, App, About,
Outcome, Scope) and its details in words, drawn by the brand's `entries` block with every value unlinked. The titles
and the details' words are `@hana-id/console-core` audit-words.ts, the console's Audit page's own (D704, chosen by
the user); how a row reads is `changeRow`, `auditLogRow` and `eventRow` in `src/email/messages.ts`. The intro and "End of the N rows." say how many rows there are; the HTML part stays under
`DIGEST_HTML_BUDGET` (90 KB as rendered) and says how many rows it left out and where to read them (the text part has
all). A row's invalid time reads "not a valid time: …" and is logged as `digest_bad_time` at error level (a count),
so the digest is still sent and the feed's cursors keep moving. Cuts (`cut`, `oneLine`) never split a surrogate pair.
`feed.ts` is unchanged.

**Register a scope for this organisation (D651).** A partner's apps need a scope on chain whose Google owners are
owners of the organisation, and registering one is a council action, so the panel prepares it and sends nothing. It
lists the organisation's owners who have accepted (each with their Google account, the digits-only `sub` the
contract stores) as checkboxes, none ticked (an on-chain owner stays one after leaving the organisation, and the panel
says so, D657; at most 5), and everyone who can't be one yet with why (an owner invite not accepted, an owner in the
grant period, a disabled owner). A new scope always gets Journear's shared login: there is no client-id field, and the
partner adds their own client with its proof from their console (D656). It checks the choices as the contract and
"Create an app" would and shows two commands for the env, the dry run and the one with `--yes` (`GET /api/me`
`scopeRegistration`, from the `SCOPE_REGISTRATION` var): both council votes in one run on a dev env on testnet
(`--member`/`--approve-with`), the member chosen by radio button elsewhere, the owner's key for an account owner; each
Copy re-reads the members and refuses if a ticked owner left meanwhile (D658); with what it prints (`Registered scope:
s…`) and the next steps ("Create an app" with that id; the partner's on-chain owner adds origins). No owner yet: "Waiting for the
partner" and no form. An organisation that already has an app keeps it behind "Prepare a scope:register command". The
`sub` is shown to staff and in the command only, never in a URL or a log. The organisation's registered scopes are not
offered in "Create an app" (no view lists them: D655). Tests: `test-spa/scope-register.test.ts`. The full onboarding
sequence: `docs/operations.md` "Onboarding a partner on testnet".

**Users (C8b; D275 as confirmed 2026-11-05).** Every row and opened user shows the person's Hana Home name (D714:
whatever they shared with apps; "not set" when none, "unknown" when it wasn't read, "Names unavailable" when the read
failed), read from the API (`AdminRpc.profileNames`, one call a page). Opening the screen lists everyone the directory has
seen sign in, most recently seen first, 25 a page, with no search and no support reference (D947): Next reads the
page after, Previous and Next again show the pages already read from the tab's memory, and coming back to the screen
shows what was read without reading it again (each listed row counts against the staff member's budget below). A
search's own pages are 25 too. Search the email issuer's user directory by address (a full address
exactly, else ≥ 3 characters of one), account kind, app, sub or "unverified only" (`POST /api/users/search`; a support
reference required for a sub or a full address, optional to browse; D410), or the wallet directory by wallet address,
User ID or internal id (`POST /api/users/find`; a support reference required, audited first as `users.find`); a
Support ID goes to the Support ID lookup. An opened user stays in the tab's memory at the fixed path `/users/open` (no
sub in a URL; back and forward move between the users opened, a reload opens nobody). Opening a user needs a support
reference (`POST /api/users/get`): the directory row and its apps,
the wallet directory's users holding the identity (User ID, Support ID, internal id, wallets), and each scope's
on-chain path read live (`get_identity`, `get_account`). The issuer verifies the staff JWT itself, audits every read
and limits each staff member to 300 identities and 30 look-ups (calls, found or not) in any 5 minutes, of which 5
broad searches (by part of an email, or by a filter alone, every page counted: the search box's hint says so beforehand) (D951); past any the
read is refused with which limit it was and the time to try again (said once), and nobody is emailed. Past 2 000 in a UTC day the email issuer emails the security alias once that day and
reads go on (this Worker sends nothing; the Email issuer page's Alerts table counts it, and says NOT SENT if it never
went, and NOT SENT YET, STILL TRYING while it keeps failing). Each staff member sees their own counts on **Your account** (`/account`, the link under "Signed in
as" at the foot of the menu, `GET /api/me/directory-reads`): the last 5 minutes' look-ups against 30, broad searches against 5 and records against 300, today, and whether the
alert went out; opening it counts nothing. No export.

**Key exports and mainnet demo signatures (D428, D430).** The Users detail and each Support ID lookup match list the
user's key exports (`key_exported`, recorded by the API at the export window's sign-in) and their mainnet demo
signatures (reported by the vault, bound to the user's session), from `user_events`, at most 20 of each kind, kept 24
months (the Retention screen's monthly job; an erasure removes them at once; D433), so an empty list says "in the last 24
months". The app page's **Signing settings** card has the
mainnet demo switch in a dev testnet env, for a test app only (`POST /api/apps/:app/mainnet-demo`). Its rows put the
buttons beside the text on a wide screen and below it at phone width (760 px and under; D922); the page's tables
(Allowed origins, Guarded changes, Publishable keys) scroll sideways inside their card instead.

**Support ID lookup (C15; D394–D396, D399).** A Support ID, User ID or internal id, a support reference (required),
optional request IDs (≤ 20) and a window (1–731 days, 30 by default) → `POST /api/support/lookup`: every user the code
names, by the scope's code or since D925 one app's own on a shared wallet (a collision lists each, `truncated` past 10;
each match says "Matched: This app’s own code: {app}" or "The scope’s code", and "This person on each app" lists each
app's User ID and Support ID with the sharing rule, and since PR 153's review the person's "Audit reference", which
the Audit log's "Person’s audit reference" filter takes to list the network owners' look-ups of them), their ids, identities with each one's address from the issuer's
directory (read as `support_lookup` under the same ticket; unverified Google claims marked), wallets, the scope's apps,
the vault shares not yet expired, the apps' changes, the ok ledger events, and the request IDs' events with their
errors; "ledger unavailable" with its reason when the ledger can't be read. Reached from the nav, from the Users search
(a Support ID, run at once with a support reference) and from any wallet-directory user's block (by User ID). Audited
first in the console's audit log (`support.lookup`, with the request IDs). The query and the answer stay in memory: no URL, no storage, no
export.

## System status (D425)

The landing page (`/`, nav **Overview → Status** at the top; asked for by the user 2026-11-06): one look says whether
every part of the env is up and working, and what to do when it isn't. Read-only: its one button, **Check again**,
reads again; everything else is a link.

**What it shows.** A verdict banner: **All systems operational** (green) only when every check answered and passed;
otherwise **N issues** (amber with warnings only, red with a critical one), with when it was checked ("N s ago",
refreshed in place) and how many checks passed, and under it the design system's stats strip: checks passed, critical,
warnings, unknown and not measured (D765). Then the **issues**, critical first: what is wrong in plain words,
what it affects (logins, the partner console, alerts, billing…), since when (from the source when it has a time: an
alert's, a proposal's, a cron's last run plus one interval, the oldest waiting notice; else **first seen** by this
isolate), which component, what to do, and the screen or playbook that resolves it. Then one **tile** per component,
grouped (Workers; Contract and watchdog; Relayer funds; Data; Partners; Scheduled jobs; External services; Free-tier
headroom): **OK** (green), **Warning** (amber), **Critical** (red), **Unknown** (grey, dashed: a check that should have
answered and didn't; always behind an issue, never green) or **Not measured** (outlined: nothing measures it yet, or the
piece isn't part of this env; not an issue), each with a line of detail (latency, build id, counts, ages) and "checked
N s ago". Last, **Not measured yet**: what the page can't see and how to check it meanwhile.

**The checks** (`GET /api/status`, `src/status.ts` and `src/status-probes.ts`; every source in parallel, each failing on
its own; when a source fails, the tiles it feeds are Unknown and the failure is said once, as one issue):

| Group | Tile | Source | Amber | Red |
|---|---|---|---|---|
| Workers | API, vault Worker, vault bundle, auth Worker, auth pages, email issuer, console Worker, console SPA, console-auth, files | the public build reads `deploy-check` makes (`/v1/health`, `/.well-known/hana-build`, `/vault.js`'s first line (the pointer to the vault's module since 2026-12-09), the `<meta name="hana-build">` of `/login` and the console's `/`, `/v1/email/health`): 5 s deadline with the body, 16 KiB read (256 B of `vault.js`), no redirect followed, no credential | slower than 2 s; no build id (deployed without its `run deploy`) | no answer in 5 s, unreachable, non-2xx, a redirect, an answer that isn't the build endpoint |
| | Admin console (this Worker) | its `HANA_BUILD`; `EMAIL_API_KEY`, `CANCEL_LINK_KEY`, `INVITE_LINK_KEY` present and usable (named, never shown) | no build id | a key missing: no blocking notice can go out |
| | Watchdog | its `GET /status` (the bearer, server-side, as Security & monitoring) and its `build` (D425) | no `build` (a watchdog before D425) or none stamped | unconfigured, unreachable, refused, timed out |
| | Same build everywhere | the build ids above, by commit (a `-dirty` build of the same commit is the same) | **mixed builds**: the pieces off the majority's build named (a half-done deploy) | — |
| Contract and watchdog | Contract (hana-signer) | `AdminRpc.systemStatus`'s governance snapshot, judged by Security & monitoring's own rules (`findingsOf`, its governance part, info dropped) | its warnings (a delay decrease, a due key change, a cancelled proposal of the API's cron…); unreadable (Unknown, with an issue) | paused, a pending upgrade, owner transfer or withdrawal, a forged or published-key change, an untracked signer key |
| | Watchdog checks | its `GET /status` | heartbeat off or failing; a channel off; an open warning alert; a check `error` | an open critical alert (marked "not acknowledged: re-sent every 15 min" until it is) |
| Relayer funds | Relayer balance, session pool keys, owner pool keys | the watchdog's last relayer reading (`relayer_funds`, its own warn/critical lines) and the API's pool keys (`systemStatus`) | below warn; the reading older than 30 min; no owner-pool key; an API owner-pool key not on the account | below critical; the account missing; no session-pool key; an API session-pool key not on the account (its relays fail) |
| | NEAR relay (D784–D786; lines Balance, Today's spend, Keys) | `AdminRpc.systemStatus`'s `nearRelay`, read live by the API: the relay account's available balance and full-access keys, the API's relay keys (compared by public key in the API), the env budget's spend this UTC day | the balance below `near.relay.lowBalanceNear`; spend from 80% of `dailyBudgetNear`; `NEAR_RELAY_KEYS` not set (the off switch); the reading older than 30 min; the account or spend unreadable, a balance or line that doesn't parse, or an API before this field (Unknown, with an issue) | the balance below a fifth of `lowBalanceNear`; the account missing; the budget used up; an API relay key not a full-access key on the account (counted from the API's list as sent, malformed entries included); keys or config the API refuses. No `near.relay` (or empty `receivers`, or not testnet): Not measured, "Off", no issue |
| | Gas sponsorship (Base Sepolia) (D843, named so for staff by D879; one per sponsored chain; lines Relayer wallet, Money in the wallet, Spent today, Waiting to go through, Account helper program, Send problems a backup server reported, Last staff action or Last restart, Restarts by itself; its own Check again, D890) | `AdminRpc.systemStatus`'s `evmRelay`, read live by the API only with `evm.sponsor`: the relayer object's staff status, its wallet's balance, the pinned delegate's code hash; judged in plain words by `src/evm-relay.ts` (a state label, why in a sentence, numbered steps, the code for engineers apart; the page `/gas-sponsorship/<chainId>` has the staff tools) | **Low on money** (under `lowBalanceEth`); today's spend from 80% of `dailyBudgetEth`; a transaction waiting over 10 min; the key not loaded ("Not set up", the off switch); a part unreadable ("Can't check right now", Unknown) | **Paused: needs a person** (any halt, why and what to do per reason), **Paused: needs money** (a pause for money that restarts by itself once refilled, D890; amber **Restarting by itself** once the money is there); the wallet under one transaction's worst cost; the budget used up; the key or the block refused; the account helper program missing or not the checked version. No `evm.sponsor`: one grey "Not set up" tile, no issue, nothing read |
| Data | Hot D1 (API), console D1, email issuer D1 | `AdminRpc.systemStatus`, `StaffRpc.health`, `DirectoryRpc.health`: one timed `SELECT 1` each | slower than 1 s; the Worker didn't answer its status call (Unknown, with an issue: often a Worker deployed before D425) | the query failed |
| | Usage ledger (Neon) | one Hyperdrive connection: `ops.state`, `partitionsAhead`, the settlement backlog; with `usage.neonPlan` (D872) none: the 15-minute run's `ledger.health` and the crons' records from `systemStatus`'s `neon` | not bound; fewer than 2 partitions ahead; settlement's oldest event older than 2 h; (`neonPlan`) no report yet or older than 35 min (Unknown) | unreachable (at the last 15-minute run with `neonPlan`); 0 partitions ahead |
| | R2: statements, exports, logos | a `get` of a key nothing writes (Class B; the console's `StaffRpc.health` reads LOGOS) | the read threw | — |
| Partners | Partner labels (D894; lines: each switch that is off, Off, who and when; Staff review when it is on) | `AdminRpc.labelControls` | a switch off: **Switched off for everyone**, **Switched off for N organisations**, **N sets switched off**, with one issue ("Partner labels are switched off …": "Users of those apps see the plain approval window, without the partner’s words. To turn a switch back on, open Partner labels.", linking `/labels`); the read failed, or an API without the method ("the API deployed here is older than this page": Unknown, with an issue) | — (OK: **No switch is off**, with "Staff review required for every change" or "for N organisations" when on) |
| Scheduled jobs | API every 15 min (Google key sync), admin every 5 min (with `admin.opsEveryMinutes` 15: "notices; feed and watcher every 15 min", judged on 15 min, D872), admin every 15 min, console hourly, watchdog every 5 min | the run each records: `issuer_key_sync_runs`, `ops.state` `cron.last_run` and `ledger_cron.last_run` (new, D425), the console's `cron_runs` (console migration 0003, D425), the watchdog's `last_run` and silence rule | later than 2 intervals + 5 min; the last run `skipped`/`error` or a step failed; the console's table missing (migration 0003 not applied); no run recorded (Unknown) | later than 6 intervals (30 min for the 5-minute admin cron, 90 min for the 15-minute ones, 6 h hourly); the watchdog silent (no run in 2 intervals) |
| External services | Google signing keys (JWKS) | the API's own fetch (`issuers[].jwksKids` in the snapshot) and the watchdog's `jwks_fetch` check | the watchdog's check failed | the API can't fetch them |
| | NEAR RPC (one tile, one line per endpoint: Primary, Backup 1…, labels only, no URL) | one `block` (`finality: final`) on every endpoint the API can use (`rpc`, `apiRpcFallbacks`, else `rpcFallback`), and on `rpcFallback` when that list doesn't include it (line "Vault's fallback") | an endpoint slower than 2 s or 2–10 min behind; a backup down or stuck; the primary down while a backup serves | none of the API's endpoints answers; the one serving the API over 10 min behind (an answer isn't failed over, D435); `rpc` and `rpcFallback` both down (the vault and the watchdog have only those) |
| | Email (SendGrid) | the blocking notices waiting (`systemStatus`, `StaffRpc.health`), the last 5-minute run's failed sends, `EMAIL_API_KEY` | a send not accepted; the oldest notice waiting over 15 min | over 1 h; no key (said once, on this Worker's tile) |
| Free-tier headroom (D417) | Cron triggers on this account | `ACCOUNT_CRONS` (`gen` counts the manifest's cron Workers on the API's account) against the Free plan's 5 | not counted (an older config: Unknown) | over 5 (at 5 it is green: "full: nothing else with a cron may be added") |
| | Admin crons' call budget | each last run's `calls` against its 40 (D380) | 38 or more | — |
| | Neon compute this month (D872) | `systemStatus`'s `neon`: the month's wake-ups as the API noted them, estimated compute-hours = awake hours × `computeUnits`, against `computeHoursPerMonth` ("About N of 100 compute-hours used this month (estimate) · W wake-ups · on course for about P · starts again on 1 Mmm") | from 70%; all month when counting began more than 48 h into the month ("Counted since <date>: about N compute-hours since then. Neon's own figure for the month is higher: check Neon's console.", no projection or share) | from 90%; Not measured without `usage.neonPlan`; Unknown with an older API, an API without `NEON_PLAN` or its D1 failing |
| | Requests, D1, Hyperdrive, R2 and SendGrid against free limits | — | Not measured: Cloudflare's GraphQL Analytics needs an API token this Worker doesn't hold, SendGrid's stats a key beyond Mail Send (`docs/mainnet-readiness.md` 5.12) | |

**Budget per page load** (Workers Free: 50 subrequests, 10 ms CPU): a cold read makes **21** outbound calls on
sandbox-dev, at most **23** with the most endpoints the manifest allows (1 watchdog `/status`; 4 RPCs:
`AdminRpc.systemStatus`, `AdminRpc.labelControls` (the Partner labels tile, D894), `StaffRpc.health`,
`DirectoryRpc.health`; 10 public build reads; one NEAR `block` per
endpoint, 3 on sandbox-dev and at most 5; 1 Hyperdrive connection, none with `usage.neonPlan` (D872); 2 R2 reads), plus the Access check's certs fetch on
a cold isolate (cached ≤ 10 min): **24** at most, and 4 of the 32 Worker invocations a request may make. The answer is kept in the isolate for **30 s**
and concurrent misses share one read, so a refresh, a second tab or the other staff member costs **0** calls within that
window (the page says when it shows a kept read). `test/status.test.ts` counts a cold and a warm load from outside (the
stubs) and inside (the answer's `calls`). The admin's crons gain no call for it: the 15-minute run writes its record on its
open connection (a query, D380; `test-ops/budget.test.ts`); with `usage.neonPlan` each run that opened the ledger
hands its record (and the 15-minute run the ledger's health) to the API in its one `AdminRpc.neonWake` call (D872). The NEAR relay tile adds no call here: its facts come in
`systemStatus`, whose API invocation makes two NEAR reads and one RateLimiter read for it when a relay config is set
(`apps/api/test/near-relay-status.test.ts`).

**Security.** Staff only behind Access and the Worker's own staff check like every `/api/*` route; GET only; `no-store`.
The three health methods are authenticated as their entrypoints' other methods are (`AdminRpc` and `StaffRpc`: a
`hana` actor; `DirectoryRpc`: the staff request's Access JWT, verified by the issuer before anything is read; no audit
row, not counted against the read limit) and answer no user data: build ids, timings, counts and timestamps. No secret, token or key is in
the answer (a test checks): the admin's keys are named present or missing only, the pool keys are public keys, the
watchdog's bearer stays server-side. The page writes text only; an issue's link becomes a link only when it is one of
the console's own paths.

**Preview scenarios** (`corepack pnpm --filter @hana-id/admin preview`; `test-spa/preview-status.ts`): the real
`buildStatus` over fake sources, `PREVIEW_STATUS=<scenario>` at start or `/preview/status/<scenario>` to switch:
`green`, `warnings` (the relayer under its warn line, a watchdog channel off, notices waiting 22 min, the console's
migration 0003 missing), `critical` (the API answering 503, every NEAR RPC endpoint down, an unacknowledged critical alert),
`mixed-build` (the page Workers and bundles on the previous build), `watchdog-down`, and the NEAR relay's
`relay-low` (1.4 NEAR, under its 2 NEAR line), `relay-budget` (86% of the day's budget), `relay-key-missing` (one of
two keys not on the account), `relay-off` (no relay in the env) and `relay-stale` (a 40-minute-old reading), and gas
sponsorship's `fees-working`, `fees-paused-money` (out of money, before the refill: it restarts by itself, D890),
`fees-money-arrived` (the money there: restarting by itself), `fees-money-held` (the money there, its second network
server unreachable on two checks in a row: named, Resume), `fees-auto-restarted` (working again, restarted by
itself 4 s ago), `fees-money-limit` and `fees-money-limit-refilled` (3 restarts by itself already today: a person
presses Resume), `fees-paused-money-leak`, `fees-paused-key` (the key used elsewhere) and `fees-low` (every other
scenario: Not set up); their "Gas sponsorship" page (`/gas-sponsorship/84532`) and its tools
answer through the Worker's own routes over the same fake views, and a done Resume there switches the page to working.
The Partner labels tile (D894): `labels-off` (one organisation's switched off and one set on its own: amber, with its
issue) and `labels-review` (review required for every change: OK, with the line); every other scenario: no switch off.

## Partner labels (D894)

Partners write the words the approval window shows for their apps' requests ("{App} says: collect the stamp “Fare
paid”"; partners call them **request labels**, staff **partner labels**). An on-chain owner proposes a set in the
console; it is a guarded change: the admin's 5-minute job emails the org's security contacts and the alias, and the
change goes live `appChangeDelayMs` after that email. **Every change shows here for its whole wait. Nothing is needed
for it to go live**; staff stop one that would mislead users (the Tech Lead's "go with 1": a staff veto, not a staff
approval), unless the required-review switch is on.

**The screen** (nav **Security → Partner labels**, `/labels`; `GET /api/labels`: `AdminRpc.labelQueue`, the orgs'
names from one `StaffRpc.listOrgs`, and a one-time token). **Waiting** first, soonest live first, each in words:
**Waiting for the notice email** (lapses 7 days after the proposal if it can't be sent), **Goes live {time} (in
{countdown})** (", once staff press Allow" while review holds it), **Waiting for a staff Allow (lapses {time})**; then
**Decided in the last 14 days**: **Live**, **Blocked by staff**, **Cancelled by the partner** (in the console or by the
emailed link), **Lapsed** (never emailed in time, or nobody allowed it in time), **Replaced by a newer change**,
**Removed by the partner**. Each change: the organisation (its name, the id under it), the apps, when it was proposed,
whether review holds it, **What users would see (example values)** (each line and its rows, from the API's own
parser), **Compared with what users see now** (each line new, changed with before and after, removed or unchanged,
what the document describes first), and a link to its page `/labels/<lc_ id>` (`GET /api/labels/:changeId`:
`AdminRpc.labelDetail` and a token), which adds when the notice went out, its time, when it lapses, whether users see
it now, a block's note, and the tools. The partner's words are always written as text (never markup; a test feeds the
page markup and finds text).

**The tools** (`POST /api/labels/:changeId/act` `{token, tool, note, seen}`, `seen` = the change's `labelsVersion` and
state as the page read them):

- **Block this change** (any change waiting or in force; a note of 10 to 300 characters, "Why (the partner is sent this
  note; it is kept in the audit log)"; confirmed in the page: "Block this change? Users will never see it, and the
  partner is told Journear blocked it.", or for one in force "Block this change? Users stop seeing it at once, and the
  partner is told Journear blocked it."). It never takes effect, or stops being served at once.
- **Allow** (only while review is required and the change hasn't been allowed; a note; "Allow this change? It goes live
  at its time, or at once if its time has passed."). The page's one primary action when it is offered.

**The switches** (`POST /api/labels/controls` `{token, target, what, note, seenVersion}`; target `{kind: 'all'}`,
`{kind: 'org', orgId}` or `{kind: 'entry', labelId}`; what `off`, `on`, `review_on`, `review_off`, review never for one
entry): **Every partner label** (Switch off / Turn back on), **Staff review for everyone** (Require / Turn off),
**Organisations with a switch** (their state, who set it and when, the note; "Turn back on…" and "Review off…"), **Sets
of labels switched off** ("Turn back on…") and **One organisation** (an org id and the switch). "Back on" only serves
versions that already passed their wait; nothing makes a change go live sooner. An org's or a set's switch is in the
org's `app_changes` (so the partner's activity digest has it, with the note); every switch is in the API's
`label_control_log`.

**Each tool**, as the Gas sponsorship tools (`src/partner-labels.ts`): checked here with console-core's own schema
(`labelStaffActInput`, `labelControlInput`: a bad token, tool, note, `seen` or an extra field is refused before
anything is recorded); then the API is asked for `labelControls` (an older API: "This page is newer than the API…",
nothing recorded or done); then the audit row `labels.staff_action` (org-less; the target the change id, `all`, the
org id or the entry id; details `{tool, target, note}`), keyed by the page's one-time token `lblact_…`, so a re-sent
form is `already_applied` ("This form was already sent once. Reload the page to see what happened, then act again if
it is still needed."); no row, no action (the console down, refusing, or older: "deploy it first"); then the API; then
`labels.staff_result` (`done`, `unchanged`, `stale_page`, `rpc_<code>`, `unknown`). A change that moved: "This change
moved since you opened the page (someone may have acted, or it went live). Nothing was done. Reload the page and look
again." (a switch: "This switch moved since you opened the page (someone else may have changed it). …"). An answer that
never came: "The API didn’t answer, so it isn’t clear whether this was done. Reload the page and look before you try
again." Nothing is retried. After any answer the page reads again (a fresh view and token) with the answer on top.

**The notice** (`label_pending`, `src/notices.ts` `runLabelNotices`, after the change notices in the 5-minute run, each
step on its own): `AdminRpc.labelNotices` → one message to the alias and each security contact → `AdminRpc.ackLabelNotice`
with sha256 of the cancel link's token, only after every send was accepted (the change's clock starts at the ack). The
link is the console's cancel page, `/cancel/<lc_ id>#t=<HMAC(CANCEL_LINK_KEY, "hana-id/cancel-link/v1" ‖ id)>`, as a
guarded change's. The same budget rules (a notice is started only with room for every email and its ack). The mail
(the designed partner notice, D699/D765; subject "Request labels proposed for {first app}"): who proposed it and what
it is, that it goes live {the wait in words} after the email unless someone cancels it and that Journear may block it,
the apps, organisation, scope, what it describes and the change id, **What users would see (example values):** each
line and its rows ("label: value"), **What changes:** the lines that aren't unchanged ("Added: …", "Changed: … → …",
"Removed: …"), and one button, **Cancel this change**. Every partner text is one line and unlinked. The feed leaves
`labels.proposed` (and its `change.announced`) out of the digest: the notice covers them.

**The blocked mail** (`labels_blocked`, from the feed's walk of `app_changes`, like the login-methods mail: its cursor,
budget and retries): a `labels.blocked` row gets a mail of its own to the alias and the org's contacts, subject
"Journear blocked a change to request labels for {app}": "Journear blocked a change to the request labels of {apps}
({change id}). Your users will never see it." (or, blocked while in force, "Your users no longer see it, from now."),
"Journear’s note: “{note}”", and "To ask why, reply to this email or write to your Journear contact. To try again,
change the labels in the console; the new change waits {the wait} again." The app names come from
`AdminRpc.labelDetail` (one call; unreadable: "your app"). The row is left out of the digest.

**Feed and notices** has a short **Partner label changes waiting** section: how many, how many wait for a staff Allow,
how many aren't emailed yet, and the link (from `AdminRpc.labelQueue` in `GET /api/security`'s `labels`).

## UI principles

The staff SPA is a working tool for two people doing onboarding, support and security; these rules hold on every
screen (D420; tests `test-spa/ux.test.ts`).

- **Never offer an action that can't work.** What the API would refuse for a reason the page already knows is hidden
  or disabled with one line saying why: Legacy apps (`org_legacy`) has no members, so it shows no invite, member,
  owner-grant, freeze, app or scope-registration form, and offers "Invite a new partner" and, per scope, "Move to an
  organisation" instead; an organisation without a security contact gets no "Create an app"; the scope-registration
  panel shows no command until its choices would work, and none while no owner has accepted; "Issue statement" is disabled until
  the month is over, settled and rated. Everything else is left to the server, its refusal mapped: a scope moves (or
  gets an app) only when each of its Google-account owners on chain is an owner of the target organisation (a scope
  owned only by a NEAR account moves freely), else `scope_conflict`.
- **Errors in plain words.** Every API code maps to a title and what to do next (`ERRORS` in `public/app.js`); the
  server's own message sits under it and the code is kept small (`Error code forbidden (HTTP 403)`) for support. A
  dropped connection and an unknown code get their own wording.
- **Confirm in the page.** A destructive or guarded action shows a strip under its button: what will happen (with
  the names and values involved), the action's own label, Cancel; Escape cancels, and nothing is sent before the
  confirm. No browser `alert`/`confirm`/`prompt` (a source check).
- **One header per page** with crumbs to its parents where there are any, the title, one line of what the page is for,
  and at most one primary action in the whole view (a form's submit is secondary unless it is the page's main task; a
  disclosure that opens one steps down to secondary while open). Sections are cards with a heading and, where needed,
  one line of help.
- **Names first, ids small.** Organisations, apps and people are shown by name with their id underneath in
  monospace; times as `2026-11-06 04:28 UTC` with "3 h ago" under them; system words (suspension bits, change kinds,
  feed sources) in words, the raw kind kept small where staff search for it.
- **Empty states say what to do** (the brand's dashed box with an icon), a part still loading is a skeleton (its
  words for screen readers, `role=status`), and a success re-renders the page and says what it did in a toast
  (`role=status`, bottom right; at the top on a phone): at most three, each gone after 5 s unless the pointer or the
  focus is on it; a danger toast stays until dismissed. What staff must read or copy (a new app's publishable key, an
  export's hash) stays in the page as an inline alert. Alerts are inline, never floating.
- **Support references are explained where they are asked**: what to type, its rule, and that it is recorded.
- **Fields**: the label above (6 px), the hint below, "optional" on the fields that are (required is the default).
  A field is checked when it is left, never while typing; its problem replaces its hint in plain words ("Enter a full
  email address, like name@partner.example.") and clears as soon as it is right; a submit with a problem sends nothing,
  marks every field and focuses the first (`novalidate`: the page's words, not the browser's bubbles).
- **Settings are rows** (a title, one line of what it means, the control on the right: an app's signing settings).
  A settings form that edits a value the page read (an organisation's security contacts) has no submit of its own:
  the brand's save bar slides up at the first change, counts the changed fields, and offers Discard and Save; Save
  still goes through the in-page confirmation. An app's signing settings are each their own guarded action, so they
  have no save bar.
- **Danger only behind a confirm**: a destructive trigger is a secondary button in the danger colour; the red danger
  button exists only inside its confirmation (an `actionButton` marked destructive without one isn't drawn).
- **Tables** are the brand's: caps headers that stay in view while the table scrolls in its box, numbers
  right-aligned under a right-aligned header and tabular, and the pager (Next page, First page; Older rows) for the
  API's cursors. Dashboards (System status, Email issuer, Account links) open with the brand's stats strip.
- **Accessible by default**: landmarks (nav, main), a skip link, a label and help text on every input, focus moved to
  the new page's heading after a navigation, a visible focus ring, keyboard-only flows, AA contrast in the light and
  the dark theme (`prefers-color-scheme`), layouts that hold at 1024 px (wide tables scroll inside their panel).
- **Security unchanged**: same routes, bodies, CSRF headers, Access flow and CSP; text-only DOM (no HTML sink; icons
  are SVG elements built with `createElementNS`), no inline script or style, no external font or file (the brand fonts
  are this Worker's own assets, D426, D765); the Users detail and the Support ID lookup stay in memory; nothing in
  `localStorage`.
- **Sign-in expiry is said, never a network error** (D424; tests `test-spa/session.test.ts`). The Access session lasts
  1 h (D409; up to 8 h in a dev env on testnet, `admin.accessSessionDuration`, D437: sandbox-dev is 8 h; the banner reads
  the token's own `exp`, so nothing here assumes a length) and ends silently: Access then answers every `/api/*` request with a redirect to its login page on the
  team's origin, which a followed `fetch` reports as a network error (CORS). Every request is sent with `redirect:
  'manual'` (one `fetch` in `public/app.js`, a source check): that redirect, or the Worker's own 401 `unauthenticated`,
  is the expired sign-in. The request waits, the page and every typed value stay, and the banner at the top
  (`role=alert`) says "Your sign-in has expired" with **Sign in again** (a link opening `/signed-in` in a new tab:
  Access signs in there, its `CF_Authorization` cookie is this tab's too, and the page says to come back) and **Try
  again** (sends exactly the waiting request again, the same bytes; still signed out, it says so). Back on this tab
  after signing in, the sign-in is checked and the banner turns to "You're signed in again" until Try again sends
  what waited; nothing is sent without it, and no success line shows before the server answers. Moving to another
  page drops what waited on the old one (never sent later). A real network failure keeps "Can't reach the admin
  console". Nothing of it is stored: a reload loses unsent input, as before.
- **The warning before it ends**: `GET /api/me` answers the Access token's `accessExp` (seconds; never the token).
  5 minutes before, the banner says "Your sign-in ends in N min" with **Renew**, which opens the Access team's login for
  this application (`GET /api/me` `renewUrl`; it mints a fresh token while the team session lasts, checked on
  sandbox-dev 2026-11-06; without it, the same new-tab sign-in; back here
  `exp` is read again). Cloudflare Access issues a new token only once the old session has ended, so a Renew while
  the session still runs usually changes nothing, and the banner then says so plainly ("Access kept your current
  sign-in: it still ends at …"). At `exp` the Worker is asked once (the reader's clock may be off), so the expired
  banner shows before the next click.

What the redesign fixed (the audit of 2026-11-06, before → after screenshots taken with the preview below): a
one-line header of 12 links → a grouped left nav with the current page marked; every action on one long page with
no hierarchy → panels, one primary action, a danger zone at the bottom; an invite form on Legacy apps that answered
`forbidden: org_legacy has no members` → no such form, the onboarding path stated, scopes moved from their row;
"Assign a legacy scope" as a free-text field on every org → "Move a legacy scope here", a list of Legacy apps'
scopes, only where it can work; raw `code: message` errors → plain words with the next step; browser `confirm()`
dialogs → in-page confirmations; "bits 2", "Clear bit 4", "Seen kids", D-numbers and JSON blobs in cells → words and
`key: value` pairs; empty tables reading "None" → what is missing or what to do; unlabeled placeholder-only inputs →
labels with help; a 19-column report → the main columns with "Show every column".

## Design (D426, D765)

The SPA follows the Journear Passport design system (v0.5), shared with the partner console and the sign-in pages
through `packages/brand` (D765, asked for by the user 2026-11-12): its tokens (`tokens.css`, `--jp-*`, light and dark
with `prefers-color-scheme`), its components (`components.css`, the `.jp-*` classes: buttons, fields, setting rows,
the save bar, alerts, toasts, badges, cards, tables, the key/value list, the stats strip, crumbs, the pager, the
segmented control, choice cards, empty and skeleton states) and its self-hosted fonts. `public/app.css` adds only the
console's layout, written with the tokens (no colour of its own: a source check forbids hex, `rgb()` and `hsl()` after
the brand block).

- **Chrome.** The left nav is Journear ink (`--jp-ink-surface`) in both themes, a `.jp-dark` subtree so its text,
  badges and focus ring read the brand's dark tokens, with the white Journear lockup at 196 px (inline, from
  `logo/journear-lockup-white.svg`: the teal card and orange bracket of the mark with white type, all outlined, D789, so
  no image is requested and no face is needed), "Staff admin" in caps, and the env as an amber badge; the current page is marked in teal. The partner console's nav is
  light, so the two consoles never look alike. The source check holds the nav's pairs at AA (ink text 7:1, muted
  4.5:1, the env badge, the focus ring 3:1).
- **Type.** IBM Plex Sans for everything people read, at the console's text scale (D946: one step above the brand's
  desktop scale, as its touch scale already is; set after the brand block in `public/app.css`): page titles at 24 px
  semibold, section titles at 17, page text 16, tables, fields, buttons and the nav 14, ids and hints 13, caps labels,
  table headers and badges 12 with wide tracking, nothing smaller, IBM Plex Mono for ids, keys, hashes and commands, tabular figures
  everywhere. No Archivo in the page's own text: the design system keeps it for the wordmark (outlined in the lockup)
  and marketing headings.
- **Colour.** Teal is the brand colour (the one primary button, links, the current nav item); orange appears only in
  the logo and the save bar's mark; red, amber, green and blue only for state (badges, alerts, the verdict, tiles).
- **Shape.** 8 px buttons and inputs, 12 px cards and tables, pill badges with a dot for live states; icons on the
  system's 20 px grid with a 1.75 px stroke, built as SVG elements (`ICONS` in `public/app.js`).
- **Names.** "Journear Passport", "Journear" (the company: "Journear staff", "Journear's suspension") and "Passport
  Home", from `BRAND`, mirrored from `packages/brand` (no build step; `test-spa/design.test.ts` holds the two equal
  and finds no "Hana" in what staff read). Code keeps "hana": the `hana` actor kind, `x-hana-admin`, package names,
  and the Support ID format `HANA-XXXX-XXXX` (a protocol string).

**Keeping it in step.** The SPA has no build: `public/fonts/` (the eight WOFF2 files and their three OFL licences),
the block at the top of `public/app.css` (`fonts.css`, `tokens.css`, `components.css`) and the lockup block in
`public/index.html` are copies of `packages/brand`, made by `corepack pnpm --filter @hana-id/admin sync-brand`. One
declaration is left out of the copy: `components.css` draws the select's chevron with a `data:` image, and the
stylesheet loads nothing but the fonts, so `app.css` draws that chevron with two gradients. A source check fails when
any copy drifts, when `public/fonts/` holds anything else, when the stylesheet loads anything but those fonts, or when
the nav's pairs miss AA (`scripts/test/gen-wrangler.test.ts`); `packages/brand`'s tests check the fonts and every token
pair in both themes.

## Local preview (design work and screenshots only)

```sh
corepack pnpm --filter @hana-id/admin preview     # http://127.0.0.1:8788 (PORT to change it)
```

`PREVIEW_SESSION_MIN` (default 60) sets when the fake Access sign-in ends: `GET /api/me` answers that `accessExp`, and
past it every `/api/*` request is a 302 to a fake Access login on another origin, as Access answers; opening
`/signed-in` (the tab "Sign in again" and "Renew" open) signs in again for 60 minutes. `PREVIEW_SESSION_MIN=4` shows
the warning at once and the expired banner 4 minutes later; `0.4` the expired banner after 24 s.

`test-spa/preview.ts` serves `public/` with the Worker's own headers and CSP and answers `/api/*` from
`test-spa/preview-data.ts`: fake organisations (Legacy apps with its scopes, pending invites to new organisations in each state (D696), partners with members, invites and
grants, a frozen one, one without a security contact, and for the scope-registration panel Orbit Labs (an owner invite
not accepted) and Corvid Pay (two owners, one in the grant period, an open owner invite, no app)), apps, users, a Support ID lookup, the feed, monitoring,
upgrades, the real playbooks, reports, statements, rates and retention. The Partner labels screen (`/labels`, D894)
answers from `test-spa/preview-labels.ts` through the Worker's own routes: a change in each state (announced, held for
review, waiting for its notice, live, blocked, cancelled) and the switches; Block, Allow and the switches change that
set in memory, and `/preview/labels/reset` puts it back. Your account (`/account`, D951) shows one of seven read
counts, normal, near the record limit, paused by it, near the look-up limit, paused by it, near the broad-search limit
or paused by it (then the Users screen's reads are refused with when to try again, in that limit's words; paused by
broad searches, only a search by part of an email, or by a filter alone, is refused):
`PREVIEW_READS=<normal|near|paused|near-calls|paused-calls|near-wide|paused-wide>` at start or `/preview/reads/<state>` to switch. Writes succeed, except the refusals the real
services give for `org_legacy`. It binds to the loopback address, has no Access, secret or network, and is not part
of the Worker (wrangler serves `public/` alone; a source check keeps `public/` to the SPA's three files and the brand
fonts, D426).

## Layout

| File | Role |
|---|---|
| `src/index.ts` | host dispatch, the Access check, CSRF, the headers, the two crons |
| `src/access.ts`, `src/csrf.ts`, `src/headers.ts`, `src/http.ts` | the staff check (`@hana-id/oidc`), CSRF, CSP and headers, error codes and body limits |
| `src/routes.ts` | the staff BFF route table (the audit view's three sources) |
| `src/users.ts` | the Users screen (C8b): search, find, the joined detail, the read limit's refusal words and `GET /api/me/directory-reads` (D951) |
| `src/support.ts` | the Support ID lookup (C15): the audit row, `AdminRpc.supportLookup`, the ledger part, the email join (D399) |
| `src/near.ts` | read-only NEAR views: `get_scope`, `tx`, `view_access_key`, `get_identity`, `get_account` |
| `src/notices.ts`, `src/feed.ts`, `src/watcher.ts`, `src/cron.ts`, `src/mail.ts` | the 5-minute cron's jobs and the call budget (D380) |
| `src/neon.ts` | Neon's free plan (D872): the feed and watcher interval (`OPS_EVERY_MINUTES`), the wake-up reports to the API (`NEON_PLAN`) |
| `src/ledger*.ts`, `src/settlement.ts`, `src/statement*.ts`, `src/rates.ts`, `src/report-routes.ts`, `src/alerts.ts` | C12's ledger work and routes |
| `src/monitoring*.ts`, `src/watchdog.ts`, `src/playbooks.ts`, `src/plain.ts` | C14's Security & monitoring |
| `src/partner-labels.ts` | Partner labels (D894): the screen's routes, its tools and switches (the audit rows before and after), their words |
| `src/status.ts`, `src/status-probes.ts` | the System status page (D425): the sources, every check, the verdict, the 30 s cache; the counted build and NEAR reads |
| `src/retention*.ts` | C13's monthly job and screen |
| `src/email/` | the `EmailSender` (SendGrid, `sendgridSender`) and every message; `src/mail.ts` `sendToAll` skips a message this isolate saw accepted (SendGrid has no idempotency key, D401). `render.ts` writes a text part and plain HTML; a message that passes `design` (today only the partner invite, `inviteLink`, D672) gets the shared designed layout from `@hana-id/brand/email` instead, built from the same blocks, its link a button with the URL again as text, its paragraphs written so clients don't link a name, and the logo from `FILES_ORIGIN` (D685, D687). The operational mails stay plain (D674) |
| `public/` | the SPA (no build, text only: a source check forbids HTML sinks and browser dialogs) and `fonts/`, the brand's fonts and licences (copied from `packages/brand`, D426, D765) |
| `scripts/sync-brand.ts` | copies `packages/brand`'s fonts, tokens, components and white lockup into `public/` (`sync-brand`) |
| `test-spa/` | the SPA's DOM tests (`boot.ts` runs `public/app.js` in happy-dom) and the local preview (`preview.ts`, `preview-data.ts`, `preview-status.ts`: the status page's scenarios over the real `buildStatus`; `preview-labels.ts`: the Partner labels set over the real routes; both typechecked with `test-ops/`) |
| `scripts/gen-wrangler.ts` | `wrangler.jsonc` from the manifest's dashboard blocks (`ISSUER` when the env has an email issuer) |

## Commands

```sh
corepack pnpm --filter @hana-id/admin test        # Worker tests over the real API, console and email issuer Workers, the config and source checks, the ops store on PGlite, the SPA in happy-dom
corepack pnpm --filter @hana-id/admin typecheck
corepack pnpm --filter @hana-id/admin preview     # the SPA on 127.0.0.1:8788 with fake data (above)
corepack pnpm --filter @hana-id/admin sync-brand  # after a change to packages/brand: its fonts, tokens, components and lockup into public/ (D426, D765, D789)
corepack pnpm --filter @hana-id/admin gen <env> [--admin-hyperdrive-id <id>|off]
corepack pnpm --filter @hana-id/admin run deploy     # after the API, the console and (for Users) the email issuer; stamped with the build id (D406)
```

The Worker tests reach no network: the Access certs, SendGrid, NEAR and the watchdog are stubbed in the test isolate,
and the email issuer (an auxiliary Worker, so `DirectoryRpc` runs for real) gets the suite's Access certs from a fake
team (`test/fake-access.js`). The SPA's tests (`test-spa/`, `vitest.spa.config.ts`) run `public/app.js` as the browser
does, in a fresh happy-dom window per test with the API answered at `fetch` (`test-spa/boot.ts`): the Support ID
lookup screen and the Users screen's ways into it (`support.test.ts`), the UI principles above (`ux.test.ts`), and
the sign-in's end: the Access redirect, Try again, the warning (`session.test.ts`), the System status page over each
preview scenario's real answer (`status.test.ts`), and the design system's patterns: the names, one primary per view,
danger only in a confirmation, toasts, fields checked when left, the save bar, setting rows, tables, the pager and
crumbs (`design.test.ts`); Security & monitoring's security events in words (`monitoring-events.test.ts`, D873); the
status route's checks, call count and cache are `test/status.test.ts`.

**In browsers, against real services (D873):** the local e2e stack runs this Worker and SPA (`apps/e2e`,
`tests/admin-portal.spec.ts`, Chromium, Firefox and WebKit) behind a stand-in for Cloudflare Access whose tokens this
Worker's own `src/access.ts` verifies (no test hook here: a source test in `apps/e2e/test/admin-lane.test.ts` holds
it), bound to the real `AdminRpc` (with the real EVM relayer), `StaffRpc`, the issuer's `DirectoryRpc` and a PGlite
ledger. To click through it by hand: `docs/operations.md` "Trying the staff admin portal by hand on the local stack".
A visit with no Access token at all shows the expired-sign-in banner over a page that stays "Loading…": unreachable
behind real Access, which answers before the page (seen only on the local stack, D873; left as it is).

Last verified: 2026-12-10 (branch `docs/deployed-round2`, docs only: live on sandbox-dev since M4, from the deploy record; nothing else re-checked); 2026-12-03 (branch `feat/staff-directory-rate-limit`, after the review of 8959e05b, not merged, not deployed: the broad-search wording (a filter alone, a support reference, each Next page), both end times on Your account, the unknown limit's title, D951); 2026-12-03 (branch `feat/staff-directory-rate-limit`, the Tech Lead's option a, not merged, not deployed: the broad-search limit's refusal words, title and `limitKind`, Your account's third count, the search box's hint, the preview's broad-search states, D951); 2026-12-02 (branch `feat/staff-directory-rate-limit`, after PR 183's review, not merged, not deployed: the look-up limit's refusal words and `limitKind`, Your account's two counts, the time said once on the Users screen, the "still trying" Alerts label, the preview's call states, D951); 2026-12-02 (branch `feat/staff-directory-rate-limit`, from `next`, not merged, not deployed: the read limit of 300 in any 5 minutes, the daily alert now the issuer's (its two Alerts labels), Your account, D951); 2026-12-02 (branch `feat/console-legibility-users-list`, not merged, not deployed: the Users screen lists everyone 25 a page on opening, D947; the console's text scale, D946); 2026-11-26 (branch `feat/widget-frames`, not merged, not deployed: frame-only web addresses on the app page, the add form's tick box, Make it frame-only and its route, the queue's mark, the emails' "Where it works" row, D934); 2026-11-26 (branch `feat/owner-confirmation`, after PR 159's third review: the confirmation notice retried for 7 days, `notice_not_sent`, the queue's notice states, D931); 2026-11-26 (branch `feat/owner-confirmation`, not merged, not deployed: the owners and the Confirm link in the change emails, the four-eyes staff emails, the confirmation's notice, the Platform queue's two new sections and the staff confirm route, D931); 2026-11-25 (branch `feat/platform-screens`, not merged, not deployed: the platform's panel, Activity and Platform queue, the app's platform marks, the mainnet demo's shared-wallet warning, one email per platform request, the preview's platform data, D930); 2026-11-25 (branch `feat/app-user-linking`, not merged, not deployed: the Support ID lookup's per-app codes, "Matched" and "This person on each app", the User IDs row's words, D925); 2026-11-25 (branch `feat/platform-keys`, from `next`, not merged, not deployed: the org page's Platform keys panel, the platform key notices and the freeze mirror's check, the preview's `/api/orgs/:org/platform`, D918); 2026-11-25 (branch `chore/tidy-1125`, from `next`, not merged, not deployed: the Signing settings rows stacked at phone width, `design.test.ts`, D922); 2026-11-23 (branch `feat/partner-labels-storage`, not merged, not deployed: "Partner labels", D894: the screen, its tools and switches, the label notice, the blocked mail, the System status tile, the Feed and notices count, the preview set); 2026-11-23 (branch `feat/evm-relayer-auto-resume`, from `next`, not merged, not deployed: the Gas sponsorship tile's pause for money that restarts by itself, its Check again (`GET /api/status?fresh=1`, at most once per 10 s), the old-reading note, the preview's new scenarios, D890); 2026-11-19 (branch `feat/admin-gas-sponsorship-wording`, from `next`, not merged, not deployed: the System status row and the preview's "Gas sponsorship" page at `/gas-sponsorship/84532`, D879); 2026-11-19 (branch `test/e2e-admin-portal`, not merged, not deployed: Security & monitoring's security events in words with their playbooks; the waiting-transactions row of a slot used by someone else's transaction; the portal in the local e2e stack, D873); 2026-11-19 (branch `fix/neon-compute-wakeups`, after review: the partial-month tile; from `next`, not merged, not deployed: the Neon compute tile, the ledger and 5-minute tiles with `usage.neonPlan` and `admin.opsEveryMinutes`, the page's Hyperdrive call, D872); 2026-11-18 (branch `feat/admin-evm-sponsor`, from `next`, not merged, not deployed: the Free network fees tile in the checks table and the preview's fee scenarios, D843); 2026-11-12 (branch `feat/admin-near-relay-tile`, not merged, not deployed, after its security review: the NEAR relay row's Unknown for an unparsable balance, a malformed missing key counted); 2026-11-12 (branch `feat/admin-near-relay-tile`, not merged, not deployed: the NEAR relay tile in the checks table, the budget's note, the preview's relay scenarios, D784–D786); 2026-11-12 (branch `feat/journear-new-mark`, not merged, not deployed: the new mark in the nav's white lockup, synced by `sync-brand`, outlined, D789); 2026-11-12 (branch `feat/journear-design-admin`, not merged, not deployed: the SPA on the Journear Passport design system and names, "Design", `sync-brand` with `components.css` and the lockup, `test-spa/design.test.ts`, the usage report's columns lined up with their headers, D765); 2026-11-12 (branch `feat/journear-design-email`, not merged, not deployed: the mails' names and the subject prefix, the Journear look from `@hana-id/brand/email`, D765); 2026-11-11 (branch `feat/designed-digests`, not merged, not deployed: the feed's digests designed, the `rows` block and `rowTime`, D704; after review: the row count, the HTML budget, `cut`, the error-level log; the rows in plain words); 2026-11-11 (branch `feat/admin-pending-invites`, not merged, not deployed: the Organisations page's "Pending invites" panel, `GET /api/invites/new-orgs`, `test-spa/pending-invites.test.ts`, D696; after the dry run: "Create an app" refreshes the Apps table in place, the Invites panel's Revoke on open invites only, `passkeys_required`'s words, readable times in email sentences, `test-spa/onboarding.test.ts`, D697; the gate's words for a network that keeps it, D698; the designed partner security notices, D699, D700); 2026-11-10 (branch `feat/html-emails`, not merged, not deployed: the invite's logo and unlinked paragraphs, D685, D687); 2026-11-10 (branch `feat/html-emails`, not merged, not deployed: the invite's designed HTML part, D672, D674); 2026-11-10 (branch `feat/partner-onboarding`, not merged, not deployed: "Register a scope for this organisation", the staff "Propose origins" help, `ux.test.ts`'s `scope:register` rule changed, D651, D652); 2026-11-10 (branch `fix/testing-1110`, not merged, not deployed: an alert's "Details and deliveries" shows the latest result per channel above the last 20 rows, D570); 2026-11-09 (branch `feat/email-login-9`, not merged: the Email login screens, D446, D448); 2026-11-09 (branch `chore/status-access-followups`: System status's NEAR RPC tile, one line per endpoint the API can use, the calls per load and the preview's `critical`, D435's note; the Access session's length, D437); 2026-11-06 (branch `feat/user-events-retention`: the Users detail and Support ID lookup's events kept 24 months and their empty state, the Retention screen's user events rows, D433); 2026-11-06 (branch `feat/hana-brand`: "Brand", the SPA in Hana's brand, `public/fonts`, `sync-brand`, the amended source check, D426); 2026-11-06 (branch `feat/admin-system-status`: the System status page, its checks, budget and preview scenarios, D425); 2026-11-06 (branch `fix/session-expiry-ux`: the sign-in's end said as such, Try again, the warning
before `exp`, `GET /api/me` `accessExp`, `/signed-in`, the preview's `PREVIEW_SESSION_MIN`, `session.test.ts`, D424);
2026-11-06 (branch `feat/admin-ux-redesign`: the grouped nav and screens, "UI principles", the local preview, `ux.test.ts`, D420); 2026-11-05 (branch `feat/sandbox-dev-dashboard-blocks`: email through SendGrid, D401); 2026-11-05 (branch `feat/deploy-check-all-workers`: `run deploy`, stamped with the build id, read by `deploy-check` from the deployed version, D406); 2026-11-05 (branch `feat/batch-c-15-screen`: the Support ID lookup screen, `src/support.ts`'s email join,
the SPA tests, D399); 2026-11-05 (branch `feat/batch-c-8b`: written with the Users screen, D388–D392).
