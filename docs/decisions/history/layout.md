# The old decision log's layout, frozen

Frozen on 2026-12-10 (D1015), from `docs/decisions.md` at `next` @ `6daa88dc`. Its `## ` sections, verbatim (their
intros, the unnumbered entries of "Confirmed in one batch, 2026-11-23", the "Superseded or amended" table and the
"Proposed, not yet confirmed" list), in the old order, with a `<!-- D<number> -->` line where each decision stood.
The decisions themselves are the files beside this folder. Nothing is added here any more.

<!-- the layout starts on the next line -->
<!-- section -->
## Product and scope

<!-- D1 -->
<!-- D2 -->
<!-- D3 -->
<!-- D4 -->
<!-- D5 -->
<!-- D6 -->
<!-- section -->
## Keys and derivation

<!-- D7 -->
<!-- D8 -->
<!-- D9 -->
<!-- section -->
## Registry and isolation

<!-- D10 -->
<!-- D11 -->
<!-- D12 -->
<!-- D13 -->
<!-- D14 -->
<!-- D15 -->
<!-- section -->
## Infrastructure and API

<!-- D16 -->
<!-- D17 -->
<!-- D18 -->
<!-- D19 -->
<!-- D20 -->
<!-- D21 -->
<!-- section -->
## Batch B (SDK), confirmed by the user

<!-- D22 -->
<!-- D23 -->
<!-- D24 -->
<!-- D25 -->
<!-- D26 -->
<!-- D27 -->
<!-- D35 -->
<!-- D36 -->
<!-- D37 -->
<!-- section -->
## Batch C (dashboard), decided 2026-10-27

The batch C spec (`docs/batch-c-spec.md`) is a draft; only the entries below were decided with the user.

<!-- D28 -->
<!-- D29 -->
<!-- D30 -->
<!-- D31 -->
<!-- D32 -->
<!-- section -->
## Pre-mainnet and batch C scope, decided 2026-10-28

<!-- D33 -->
<!-- D34 -->
<!-- D38 -->
<!-- D39 -->
<!-- D40 -->
<!-- D41 -->
<!-- D42 -->
<!-- D43 -->
<!-- D44 -->
<!-- D45 -->
<!-- D46 -->
<!-- section -->
## Defaults approved by the user, 2026-10-28

Each entry below is a default the user approved on 2026-10-28 (source: conversation, "default approved by the user").
The matching question in `docs/batch-b-spec.md` "Open questions" points here.

<!-- D47 -->
<!-- D48 -->
<!-- D49 -->
<!-- D50 -->
<!-- D51 -->
<!-- D52 -->
<!-- D53 -->
<!-- D54 -->
<!-- D55 -->
<!-- D56 -->
<!-- D57 -->
<!-- D58 -->
<!-- D59 -->
<!-- D60 -->
<!-- D61 -->
<!-- D62 -->
<!-- D63 -->
<!-- D64 -->
<!-- D65 -->
<!-- D66 -->
<!-- D67 -->
<!-- D68 -->
<!-- D69 -->
<!-- D70 -->
<!-- D71 -->
<!-- D72 -->
<!-- D73 -->
<!-- D74 -->
<!-- D75 -->
<!-- D76 -->
<!-- D77 -->
<!-- D78 -->
<!-- D79 -->
<!-- section -->
## Governance and batch C, confirmed by the user 2026-10-29

Each entry below was decided by the user on 2026-10-29 (source: conversation, "confirmed by the user"). D80–D86
answer `docs/governance-spec.md` "Open questions" and D87–D93 answer `docs/batch-c-spec.md` "Open questions"; each
answered question there points here.

<!-- D80 -->
<!-- D81 -->
<!-- D82 -->
<!-- D83 -->
<!-- D84 -->
<!-- D85 -->
<!-- D86 -->
<!-- D87 -->
<!-- D88 -->
<!-- D89 -->
<!-- D90 -->
<!-- D91 -->
<!-- D92 -->
<!-- D93 -->
<!-- D94 -->
<!-- D95 -->
<!-- D96 -->
<!-- D97 -->
<!-- D98 -->
<!-- D99 -->
<!-- D100 -->
<!-- section -->
## Security sweep fixes: core, web and SDK (2026-10-29)

From the security sweep of `develop` @ 91609c4 (findings CORE-*, AUTH-*, VAUL-*, PART-*). Numbered from D110 so they
can't collide with the entries the parallel API, contract and watchdog fixes add from D100.

<!-- D110 -->
<!-- D111 -->
<!-- D112 -->
<!-- D113 -->
<!-- D114 -->
<!-- D115 -->
<!-- D116 -->
<!-- D117 -->
<!-- D118 -->
<!-- D120 -->
<!-- section -->
## Email login and account linking, confirmed by the user 2026-10-29/30

From `docs/email-login-spec.md` (its 22 open questions, all answered). D119 is the number the spec reserved; D120 was
taken in the meantime, so the rest start at D121. D4, D25 and D96 are amended above.

<!-- D119 -->
<!-- D121 -->
<!-- D122 -->
<!-- D123 -->
<!-- D124 -->
<!-- section -->
## Governance and watchdog follow-ups, 2026-10-30

Decided while governance went live on sandbox-dev (the watchdog's hosting and drills) and while its recovery
playbooks were written (branches `feat/recovery-playbooks`, `feat/playbook-gaps`, `fix/watchdog-retired-key-race`).

<!-- D125 -->
<!-- D126 -->
<!-- D150 -->
<!-- D151 -->
<!-- D152 -->
<!-- D153 -->
<!-- section -->
## Batch C build, step C1 (ledger, manifest fields), 2026-10-30

Made while building `docs/batch-c-build-plan.md` C1 (branch `feat/batch-c-1`), and its open questions 1, 2, 4 and 5.

<!-- D140 -->
<!-- D141 -->
<!-- D142 -->
<!-- D143 -->
<!-- D144 -->
<!-- D145 -->
<!-- section -->
## Partner identity token spec, confirmed by the user 2026-10-30

The answers to `docs/identity-token-spec.md`'s open questions (the roadmap decision is D120).

<!-- D127 -->
<!-- section -->
## Batch C5: `AdminRpc` and `ConsoleRpc` core (2026-11-02)

Readings made while building `docs/batch-c-build-plan.md` C5 on `feat/batch-c-5`, where `docs/batch-c-spec.md` left a
detail open. Each follows the spec's intent; all five are **to confirm** by the user.

<!-- D225 -->
<!-- D226 -->
<!-- D227 -->
<!-- D228 -->
<!-- D229 -->
<!-- section -->
## Batch C6: owner-verified changes, owner actions, the console sink scope (2026-11-02)

Readings made while building `docs/batch-c-build-plan.md` C6 on `feat/batch-c-6`, where `docs/batch-c-spec.md` left a
detail open or a safer reading was needed. Each follows the spec's intent; all five are **to confirm** by the user.

<!-- D235 -->
<!-- D236 -->
<!-- D237 -->
<!-- D238 -->
<!-- D239 -->
<!-- section -->
## Batch C7: the console Worker backend (2026-11-02)

Readings made while building `docs/batch-c-build-plan.md` C7 on `feat/batch-c-7` (`apps/console`: dispatch, headers,
CSRF, `StaffRpc`, invites and owner grants, the hourly cron; no public route), where `docs/batch-c-spec.md` left a
detail open or two of its lines pull apart. Each follows the spec's intent; all five are **to confirm** by the user.

<!-- D240 -->
<!-- D241 -->
<!-- D242 -->
<!-- D243 -->
<!-- D244 -->
<!-- section -->
## Partner identity token, build steps 1–4 (2026-10-30)

Choices made while building `docs/identity-token-spec.md` steps 1–4 on `feat/identity-token-1`, where the spec left a
detail open or a safer reading was needed. Each follows the spec's intent; the user can revisit any of them.

<!-- D170 -->
<!-- D171 -->
<!-- D172 -->
<!-- D173 -->
<!-- D174 -->
<!-- D175 -->
<!-- section -->
## Partner identity token, review fixes (2026-10-30)

From the identity token's security review, built on `feat/identity-token-2`.

<!-- D176 -->
<!-- D177 -->
<!-- D178 -->
<!-- D179 -->
<!-- section -->
## Email login build, batch 1 (contract v3), 2026-10-30

Made while building `docs/email-login-build-plan.md` batch 1 (branch `feat/email-login-1`), where the spec was silent,
ambiguous or unsafe as written. Each takes the safest reading and is listed for the user under the plan's "Open
points for the user"; none changes an address.

<!-- D130 -->
<!-- D131 -->
<!-- D132 -->
<!-- D133 -->
<!-- D134 -->
<!-- D135 -->
<!-- D136 -->
<!-- D137 -->
<!-- D138 -->
<!-- D139 -->
<!-- section -->
## Email login build, batch 2 (contract v3 upgrade path and gas), 2026-11-02

Made while building `docs/email-login-build-plan.md` batch 2 (branch `feat/email-login-2`).

<!-- D154 -->
<!-- D155 -->
<!-- section -->
## Email login build, batch 3 (`packages/email`), 2026-11-02

Made while building `docs/email-login-build-plan.md` batch 3 (branch `feat/email-login-3`), where the spec was silent
or allowed two readings. Each takes the stricter reading. D156 and D159 define every email user's address (frozen at
the address freeze; until then a change moves every sandbox-dev email address and must be called out); D157 and D158
change no address.

<!-- D156 -->
<!-- D157 -->
<!-- D158 -->
<!-- D159 -->
<!-- section -->
## Sign in with Apple, 2026-11-02

Decided in conversation on the Apple spec's questions (`docs/apple-login-spec.md`; the roadmap decision is D124).

<!-- D160 -->
<!-- section -->
## Email login build, batch 5 (watchdog), 2026-11-02

Made while building `docs/email-login-build-plan.md` batch 5 (branch `feat/email-login-5`), where the spec's
"Watchdog (`apps/watchdog`)" section was silent or ambiguous. Each takes the stricter reading; none changes an
address. D190, D191 and D193 are confirmed by the user (2026-11-02); D192 is superseded by D200.

<!-- D190 -->
<!-- D191 -->
<!-- D192 -->
<!-- D193 -->
<!-- section -->
## Email login: user mail and link volume, 2026-11-02

Decided in conversation before email login batch 4 (D194), and after the batch 5 and link-cap reviews (D200).

<!-- D194 -->
<!-- D200 -->
<!-- section -->
## Email login build, batch 4 (`apps/email-issuer`), 2026-11-02

Made while building `docs/email-login-build-plan.md` batch 4 (branch `feat/email-login-4`), where the spec was silent,
contradicted itself or allowed two readings. Each takes the stricter or safer reading. None changes an address: `sub`
is computed by `@hana-id/email` alone, from the normalized address including any Gmail `+tag` (D159).

<!-- D195 -->
<!-- D196 -->
<!-- D197 -->
<!-- D198 -->
<!-- D199 -->
<!-- section -->
## Batch C build, step C2 (`packages/oidc`), 2026-11-02

Made while building `docs/batch-c-build-plan.md` C2 (branch `feat/batch-c-2`), where `docs/batch-c-spec.md` was silent
or allowed two readings. None changes a derivation path or an address.

<!-- D201 -->
<!-- D202 -->
<!-- D203 -->
<!-- section -->
## Batch C3: hot DB expand, the gate on it, the CLI on it (2026-11-02)

Readings made while building `docs/batch-c-build-plan.md` C3 on `feat/batch-c-3`, where `docs/batch-c-spec.md` left a
detail open. Each follows the spec's intent; all five are **to confirm** by the user.

<!-- D205 -->
<!-- D206 -->
<!-- D207 -->
<!-- D208 -->
<!-- D209 -->
<!-- section -->
## Partner identity token, build step 8 (watchdog), 2026-11-02

Made while building `docs/identity-token-spec.md` "Build order" step 8 (branch `feat/identity-token-8`), where the
spec ("JWKS and discovery", "Pinning") was silent or allowed two readings. None changes a derivation path, an address
or the contract. All five are **to confirm** by the user.

<!-- D210 -->
<!-- D211 -->
<!-- D212 -->
<!-- D213 -->
<!-- D214 -->
<!-- section -->
## Batch C4: usage capture (2026-11-02)

Readings made while building `docs/batch-c-build-plan.md` C4 on `feat/batch-c-4`, where `docs/batch-c-spec.md` left a
detail open. Each follows the spec's intent; all five are **to confirm** by the user.

<!-- D220 -->
<!-- D221 -->
<!-- D222 -->
<!-- D223 -->
<!-- D224 -->
<!-- section -->
## Identity token build, step 7 (the AWS KMS signer, code only), 2026-11-02

Made while building `docs/identity-token-spec.md` build step 7's code (branch `feat/identity-token-7`): the KMS adapter,
the manifest's signer selection, the scripts and the runbook. The AWS account, keys, IAM, CloudTrail reconciliation
and alarms are the operator's setup before mainnet (`docs/operations.md` "Identity token keys on AWS KMS"); no env
uses the KMS signer yet. None changes a derivation path or an address.

<!-- D215 -->
<!-- D216 -->
<!-- D217 -->
<!-- D218 -->
<!-- D219 -->
<!-- section -->
## Email login build, batch 6 (API and sandbox-dev chain setup), 2026-11-02

Made while building `docs/email-login-build-plan.md` batch 6 (branch `feat/email-login-6`), where the spec's "API
changes" and the plan's deploy order were silent, ambiguous or unworkable as written. Each takes the safer reading. All
five are **to confirm** by the user. None changes an address: no path, derivation or `sub` is touched.

<!-- D230 -->
<!-- D231 -->
<!-- D232 -->
<!-- D233 -->
<!-- D234 -->
<!-- D250 -->
<!-- D251 -->
<!-- D252 -->
<!-- section -->
## Email login build, batch 8a (plain email login in the popup), 2026-11-02

Spec ambiguities met while building the minimal slice of batch 8 (no linking). All to confirm.

<!-- D245 -->
<!-- D246 -->
<!-- D247 -->
<!-- D248 -->
<!-- D249 -->
<!-- section -->
## Email login build, batch 8b (linking in the popup and the vault, with batch 7), 2026-11-03

Spec ambiguities met while building batch 7 (path resolution) and batch 8b (google-match, the four cases, D133/D137/
D139 in the vault, banners, `linkAccount`, email export). Each takes the safer reading. All to confirm.

<!-- D254 -->
<!-- D255 -->
<!-- D256 -->
<!-- D257 -->
<!-- D258 -->
<!-- D259 -->
<!-- section -->
## Demo polish (branch `fix/demo-polish`), 2026-11-03

<!-- D260 -->
<!-- D261 -->
<!-- D262 -->
<!-- section -->
## Email login build, batch 8b review fixes (branch `feat/email-login-8b`), 2026-11-03

<!-- D263 -->
<!-- D264 -->
<!-- D265 -->
<!-- D266 -->
<!-- D267 -->
<!-- section -->
## Operator tooling for the email demo, 2026-11-03

<!-- D253 -->
<!-- section -->
## Key export: copying the key, 2026-11-04

<!-- D268 -->
<!-- section -->
## User emails for Hana staff, Google's email on one screen, 2026-11-04

<!-- D269 -->
<!-- D270 -->
<!-- D271 -->
<!-- section -->
## Google's email on Google's sign-in screen: the build (branch `feat/google-token-first`), 2026-11-04

<!-- D273 -->
<!-- section -->
## Claim allow-list on owner actions (branch `fix/sessions-allow-list`), 2026-11-04

<!-- D274 -->
<!-- section -->
## Batch C6 on current `develop` (branch `feat/batch-c-6-merge`), 2026-11-04

<!-- D277 -->
<!-- section -->
## Batch C8: the admin Worker (branch `feat/batch-c-8`), 2026-11-04

<!-- D278 -->
<!-- D279 -->
<!-- D280 -->
<!-- D281 -->
<!-- D282 -->
<!-- D283 -->
<!-- D284 -->
<!-- D285 -->
<!-- section -->
## Users and their wallets for staff and partners, 2026-11-04

<!-- D310 -->
<!-- D311 -->
<!-- D312 -->
<!-- D313 -->
<!-- D314 -->
<!-- D315 -->
<!-- D316 -->
<!-- D317 -->
<!-- section -->
## Partner User ID = the identity token's `sub`; the Support ID its short form (branch `feat/user-id-identity-sub`), 2026-11-04

<!-- D346 -->
<!-- section -->
## Batch C11: the files Worker and logos (branch `feat/batch-c-11`), 2026-11-04

Readings of `docs/batch-c-spec.md` ("Other app settings, name and logo", "R2", "Response headers", "Login-path reads")
made while building C11, where the spec is silent or loose. Each took the safer reading.

<!-- D300 -->
<!-- D301 -->
<!-- D302 -->
<!-- D303 -->
<!-- D304 -->
<!-- D305 -->
<!-- D306 -->
<!-- D307 -->
<!-- D308 -->
<!-- section -->
## Batch C9: partner sign-in (branch `feat/batch-c-9`), 2026-11-04

Readings of `docs/batch-c-spec.md` "Partner sign-in" taken while building C9, each the safest one found. All: Status
decided while building, to confirm.

<!-- D290 -->
<!-- D291 -->
<!-- D292 -->
<!-- D293 -->
<!-- D294 -->
<!-- D295 -->
<!-- D296 -->
<!-- D297 -->
<!-- section -->
## Batch C10: partner management (branch `feat/batch-c-10`), 2026-11-04

<!-- D342 -->
<!-- D343 -->
<!-- D350 -->
<!-- D351 -->
<!-- D352 -->
<!-- D353 -->
<!-- D354 -->
<!-- D355 -->
<!-- D356 -->
<!-- D357 -->
<!-- D358 -->
<!-- section -->
## Batch C14: Security & monitoring and the pending-upgrades page (branch `feat/batch-c-14`), 2026-11-04

Readings of `docs/governance-spec.md` "Monitoring in the admin portal", `docs/batch-c-spec.md` "Hana admin console"
(the Playbooks requirements) and D83, D86, D126, made while building C14 where they are silent or loose. Each took the
safer reading.

<!-- D330 -->
<!-- D331 -->
<!-- D332 -->
<!-- D333 -->
<!-- D334 -->
<!-- D335 -->
<!-- D336 -->
<!-- D337 -->
<!-- D338 -->
<!-- D344 -->
<!-- D345 -->
<!-- section -->
## Batch C12: reports and statements (branch `feat/batch-c-12`), 2026-11-04

Made while building C12 (`docs/batch-c-build-plan.md` C12, `docs/batch-c-spec.md` "Usage capture and reporting"). None
changes a derivation path or an address. Every one is **decided while building, to confirm**.

<!-- D320 -->
<!-- D321 -->
<!-- D322 -->
<!-- D323 -->
<!-- D324 -->
<!-- D325 -->
<!-- D326 -->
<!-- D327 -->
<!-- D328 -->
<!-- D329 -->
<!-- section -->
## Batch C13: retention (branch `feat/batch-c-13`), 2026-11-04

<!-- D360 -->
<!-- D361 -->
<!-- D362 -->
<!-- D363 -->
<!-- D364 -->
<!-- D365 -->
<!-- D366 -->
<!-- D367 -->
<!-- D368 -->
<!-- D369 -->
<!-- section -->
## The partner console's report, statement and pending-upgrades screens (branch `feat/console-reports-upgrades`), 2026-11-04

The SPA screens over C12's report backend and C14's pending-upgrades route, both routed by C10 (D358) and left for a
follow-up there.

<!-- D370 -->
<!-- D371 -->
<!-- D372 -->
<!-- D373 -->
<!-- D374 -->
<!-- section -->
## The admin crons' call budget (branch `fix/admin-cron-budget`), 2026-11-04

<!-- D380 -->
<!-- section -->
## WebKit Linux's Ed25519 keys and the e2e flakes (branch `fix/e2e-flakes`), 2026-11-05

<!-- D381 -->
<!-- D382 -->
<!-- D383 -->
<!-- D384 -->
<!-- section -->
## The vault's WebCrypto failures and the WebKit Linux audit (branch `fix/webcrypto-linux-webkit`), 2026-11-05

<!-- D385 -->
<!-- section -->
## The COOP canary before each release (branch `feat/coop-canary`), 2026-11-05

<!-- D386 -->
<!-- D394 -->
<!-- D395 -->
<!-- D396 -->
<!-- D397 -->
<!-- D393 -->
<!-- D387 -->
<!-- section -->
## A quick close on Google's page (branch `fix/popup-early-close-deadline`), 2026-11-05

<!-- D398 -->
<!-- section -->
## Batch C8b: the admin console's Users screen (branch `feat/batch-c-8b`), 2026-11-05

Built over D275 as the user confirmed it on 2026-11-05 (below, under "Proposed, not yet confirmed", D275's entry).
Number note: D388 was the next free number on `origin/develop` (D387, merged from `chore/ci-cost` the same day);
C15, merged into `develop` while this was built, took D393–D397, so D388–D392 stayed free. A branch racing this one may
still take them: renumber on merge.

<!-- D388 -->
<!-- D389 -->
<!-- D390 -->
<!-- D391 -->
<!-- D392 -->
<!-- section -->
## The Support ID lookup's admin screen (branch `feat/batch-c-15-screen`), 2026-11-05

<!-- D399 -->
<!-- section -->
## The popup's signals before it leaves (branch `fix/popup-signal-before-navigate`), 2026-11-05

<!-- D400 -->
<!-- section -->
## SendGrid for every Hana email, and sandbox-dev's statement lock (branch `feat/sandbox-dev-dashboard-blocks`), 2026-11-05

Numbered D401 and D402: D400 was taken on `develop` (merged into this branch before writing) by
`fix/popup-signal-before-navigate`, and D403 by `fix/usage-setup-neon-api-passwords`, which left D401–D402 for this
branch.

<!-- D401 -->
<!-- D402 -->
<!-- section -->
## Ledger role passwords from Neon's API (branch `fix/usage-setup-neon-api-passwords`), 2026-11-05

<!-- D403 -->
<!-- D404 -->
<!-- section -->
## Staff login: Cloudflare Access kept, on the free tier (branch `docs/zero-trust-free-guard`), 2026-11-05

<!-- D408 -->
<!-- section -->
## The API request ID in the SDK's errors (branch `feat/sdk-error-request-id`), 2026-11-05

<!-- D405 -->
<!-- section -->
## The admin console's Cloudflare Access by script (branch `feat/access-setup`), 2026-11-05

<!-- D409 -->
<!-- section -->
## Every Worker stamped: the dashboard Workers and the watchdog in `deploy-check` (branch `feat/deploy-check-all-workers`), 2026-11-05

<!-- D406 -->
<!-- section -->
## Partners and user emails: the sharing design (branch `docs/email-sharing-decisions`), 2026-11-05

<!-- D411 -->
<!-- section -->
## Security review fixes of 2026-11-05's merges (branch `fix/security-review-1105`), 2026-11-05

<!-- D410 -->
<!-- D412 -->
<!-- section -->
## The local gate while CI is off (branch `feat/local-verify`), 2026-11-05

<!-- D413 -->
<!-- section -->
## M4 on the personal account (branch `feat/m4-personal-account`), 2026-11-05

<!-- D414 -->
<!-- section -->
## Automatic deployment later (branch `docs/auto-deploy-intent`), 2026-11-06

<!-- D415 -->
<!-- section -->
## Retiring a console client (branch `feat/console-remove-audience`), 2026-11-06

<!-- D416 -->
<!-- section -->
## Free tiers only on the personal account (branch `docs/personal-account-free-tier`), 2026-11-06

<!-- D417 -->
<!-- section -->
## C16 after the pilot (branch `fix/hyperdrive-account-id-hint`), 2026-11-06

<!-- D418 -->
<!-- section -->
## The env label on alerts and emails (branch `feat/env-alert-label`), 2026-11-06

<!-- D419 -->
<!-- D420 -->
<!-- section -->
## The partner console's redesign (branch `feat/console-ux-redesign`), 2026-11-06

<!-- D421 -->
<!-- section -->
## Google key rollout hysteresis (branch `fix/google-key-hysteresis`), 2026-11-06

<!-- D422 -->
<!-- D423 -->
<!-- section -->
## Session expiry in both consoles (branch `fix/session-expiry-ux`), 2026-11-06

<!-- D424 -->
<!-- D425 -->
<!-- section -->
## Hana's brand on Hana ID's own pages (branch `feat/hana-brand`), 2026-11-06

<!-- D426 -->
<!-- section -->
## Partner integration friction fixes (branch `feat/partner-friction-fixes`), 2026-11-06

<!-- D427 -->
<!-- section -->
## Mainnet demo and key export (branch `feat/mainnet-demo-key-export`), 2026-11-06

Spec: `docs/mainnet-demo-and-key-export-spec.md` (with its security self-review). Number note: D428–D431 were the next
free numbers on `origin/develop` (D427 the highest: D426 the Hana brand, D427 the partner friction fixes; first built as D426–D429 and renumbered when develop was merged in); renumber at the merge if another branch took them.

<!-- D428 -->
<!-- D429 -->
<!-- D430 -->
<!-- D431 -->
<!-- section -->
## Watchdog grace for a Google kid it hasn't seen yet (branch `fix/watchdog-new-key-grace`), 2026-11-06

<!-- D432 -->
<!-- section -->
## `user_events` in retention and erasure (branch `feat/user-events-retention`), 2026-11-06

Readiness row 7.17: migration 0013's `user_events` (D428, D430) were outside C13's purge (D360–D369) and `uid-erase`
(D361).

<!-- D433 -->
<!-- D434 -->
<!-- section -->
## The API's NEAR RPC fallback (branch `feat/api-near-rpc-fallback`), 2026-11-06

<!-- D435 -->
<!-- section -->
## The admin console's Access session per environment (branch `chore/status-access-followups`), 2026-11-09

<!-- D437 -->
<!-- section -->
## Email sharing with partners, built (branch `feat/email-sharing`, up to date on `feat/email-sharing-2`), 2026-11-06, 2026-11-09

D411's details that it left open, decided while building `docs/email-sharing-spec.md` (the build note). All **to
confirm** by the user (none is confirmed; the user approved merging the build in the next batch, D411 point 9 as amended
2026-11-09). Number note: written as D419–D424 with D418 the highest on `origin/develop`; renumbered D420–D425 when
`feat/env-alert-label` merged D419 first; renumbered again to D438–D443 (same order) on `feat/email-sharing-2`, when
`develop`'s own decisions had taken those numbers: text outside this branch's work that says D420–D425 means develop's
decisions, not these.

<!-- D438 -->
<!-- D439 -->
<!-- D440 -->
<!-- D441 -->
<!-- D442 -->
<!-- D443 -->
<!-- D436 -->
<!-- D444 -->
<!-- D445 -->
<!-- D446 -->
<!-- D447 -->
<!-- D448 -->
<!-- section -->
## Hana Home: the build plan's decisions (branch `docs/hana-home-h0`), 2026-11-09

Settled by the user on the review of the Hana Home spec against `develop` (`docs/hana-home-build-plan.md`). None changes a
path, a key or derivation.

<!-- D460 -->
<!-- D461 -->
<!-- D462 -->
<!-- D463 -->
<!-- D464 -->
<!-- D465 -->
<!-- D466 -->
<!-- D467 -->
<!-- section -->
## The test critical page (branch `feat/test-page-command`), 2026-11-09

<!-- D449 -->
<!-- D450 -->
<!-- D468 -->
<!-- D470 -->
<!-- section -->
## The sweep's before-mainnet items and open issues (g), (h) (branch `fix/before-mainnet-sweep`), 2026-11-09

Readiness rows 6.4 and 6.6. All decided while building, confirmed by the user 2026-11-09. Nothing here changes the contract or any derivation.

<!-- D451 -->
<!-- D452 -->
<!-- D453 -->
<!-- D454 -->
<!-- D455 -->
<!-- D456 -->
<!-- D457 -->
<!-- D471 -->
<!-- section -->
## Hana Home H1: the identity (branch `feat/hana-home-h1`), 2026-11-09

<!-- D473 -->
<!-- D474 -->
<!-- D475 -->
<!-- section -->
## Sodax's USDC bridge in the mainnet demo (branch `feat/mainnet-demo-usdc-bridge`), 2026-11-09

<!-- D476 -->
<!-- section -->
## Hana Home H6: the exit client's design (branch `docs/hana-home-h6-design`), 2026-11-09

Decided by the user on the review of H6's design (`docs/hana-home-h6-design.md`, which holds the code references and the
tests). Not built. None changes a path, a key or derivation: `aud` never enters the path, `ik`, `settle` or
`path_identity`, so every wallet keeps its address.

<!-- D480 -->
<!-- D481 -->
<!-- D482 -->
<!-- D483 -->
<!-- D484 -->
<!-- D485 -->
<!-- D486 -->
<!-- D487 -->
<!-- D488 -->
<!-- D489 -->
<!-- D490 -->
<!-- D491 -->
<!-- D492 -->
<!-- D493 -->
<!-- D494 -->
<!-- section -->
## Hana Home H2: the app list (branch `feat/hana-home-h2`), 2026-11-09

<!-- D500 -->
<!-- D501 -->
<!-- D502 -->
<!-- D503 -->
<!-- section -->
## Hana Home H4: consents on the server (branch `feat/hana-home-h4`), 2026-11-09

<!-- D510 -->
<!-- D511 -->
<!-- D512 -->
<!-- D513 -->
<!-- section -->
## Hana Home H3: the derive (branch `feat/hana-home-h3`), 2026-11-09

Decided during the build and its security review; confirmed by the user 2026-11-09 (D540–D543 decided then). Not merged, not deployed.

<!-- D544 -->
<!-- D545 -->
<!-- D540 -->
<!-- D541 -->
<!-- D542 -->
<!-- D543 -->
<!-- D520 -->
<!-- D521 -->
<!-- D522 -->
<!-- D523 -->
<!-- D524 -->
<!-- D525 -->
<!-- D527 -->
<!-- D528 -->
<!-- D529 -->
<!-- D526 -->
<!-- section -->
## A late `relayed` signal ends the close grace (branch `test/flake-fixes`), 2026-11-09

<!-- D495 -->
<!-- section -->
## Hana Home H5: the vault's side of device consents (branch `feat/hana-home-h5`), 2026-11-09

<!-- D530 -->
<!-- D531 -->
<!-- D532 -->
<!-- D533 -->
<!-- D534 -->
<!-- D535 -->
<!-- D536 -->
<!-- D537 -->
<!-- D538 -->
<!-- D539 -->
<!-- section -->
## Hana Home H11: billing and the Home keys' visibility (branch `feat/hana-home-h11`), 2026-11-10

D585–D599 were **confirmed by the user on 2026-11-10**, with D605 (the review's open finding, left uncapped for now).
D595–D599 are the fixes from the batch's independent review (no Critical or High). One thing stays open: who pays for a
suspended app's Home logins (D586's `suspended` line, built as "Hana pays"), to be discussed with the user's colleagues.

<!-- D585 -->
<!-- D586 -->
<!-- D587 -->
<!-- D588 -->
<!-- D589 -->
<!-- D590 -->
<!-- D591 -->
<!-- D592 -->
<!-- D593 -->
<!-- D594 -->
<!-- D595 -->
<!-- D596 -->
<!-- D597 -->
<!-- D598 -->
<!-- D599 -->
<!-- D605 -->
<!-- section -->
## Superseded or amended

| Was | Now | Source |
|---|---|---|
| D996: a record of each explicitly revoked share (`revoked_shares`, 91 days) answers `410 share_revoked` to a share action about a pruned share signed by its own key | Retired: migration 0047 drops its trigger and deletes every record (the empty table is kept for an older API and dropped later); a pruned share is `404 unknown_share` to everyone (the Tech Lead, 2026-12-10, after D1009 removed its only reader) | D1014 |
| D982, decision 19 as refined: a scope held past max(5, 1%) wallets stops its lookups, confirms and reports; the env held past max(10, 1%) wallets summed over scopes, or 3 scopes held | A held report disputes only its own record (lookups and confirms go on); the env switches itself off only when 3 scopes each have ≥ 50 wallets looked up and ≥ 10% (and ≥ 2) of them reporting (the Tech Lead, 2026-12-08) | D986 |
| D967 item 3: the stay-unlocked window stays inside the on-chain session's 24 hours; 7 days looked at and not chosen | 7 days, by raising the contract's own ceiling on a session's length (never a share outliving its session, which stays refused), shipped with the passkey contract upgrade (layout version 6); decided by the Tech Lead on 2026-12-09, not built | D995 |
| D967 item 2: the fingerprint, if built, in the passkey upgrade (v5), in the same migration | In a governed upgrade of its own before the passkey change (its layout v5; the passkey change becomes v6): the Tech Lead's answer to the spec's decision 10, 2026-12-08 | D982 |
| D967 (the direction): C for now, parked; A, B or C decided before the passkey contract work reaches its piece 3 (A closed 2026-12-08) | Direction B chosen by the Tech Lead on 2026-12-08; the design awaits their approval, with the open decisions put to them (`instant-signin-spec.md`); item 5's display-only rule stands until they approve the design (decision 0); item 2 amended (row above) | D982 |
| D21: a cold start reuses the stored block hash while under 5 min old; a warm object refreshes it at 5 min | 60 min, counted from the block's own timestamp (`BLOCK_HASH_MAX_AGE_MS`; a transaction is valid for 86,400 blocks, about 14 h), and a block refused as `InvalidChain` is re-read and retried once like an `Expired` one (D984, the Tech Lead 2026-12-08) | `apps/api/src/relayer-key.ts`, `apps/api/src/near/rpc.ts` `isExpired` |
| D65 and D435 (sandbox-dev's values): `rpcFallback` `https://rpc.testnet.near.org`; `apiRpcFallbacks` `rpc.testnet.near.org`, then `near-testnet.drpc.org` | `rpcFallback` `https://near-testnet.drpc.org` (dRPC); `apiRpcFallbacks` dRPC, then `rpc.testnet.near.org` last: the old second provider took 3.2 to 3.7 s a read, and every both-provider check waited for it (D977, the Tech Lead 2026-12-08) | `envs/sandbox-dev.json` |
| D610: "Last used" is worked out from the share's idle limit (`idle_until − idle_ttl_ms`), with no new column; option (b), a stored time, was not recommended | A last-use time is stored per signed-in browser, in a column on `vault_shares` written by the UPDATE that unlock and touch already run, because with the idle limit as long as the session (D967 item 3) the calculation gives nothing; a follow-up to the stay-unlocked change, with its own review (D967, the Tech Lead 2026-12-04) | `apps/api/src/home/devices.ts` `lastUsedAt` (D610's, until the follow-up is built); not built |
| D964 item 11: the passkey contract change is built and tested on testnet before the audit's code freeze (D960); D964's open point on the audit: passkeys intended to be in the first audit's scope | The first audit covers today's system; passkeys get a follow-up review of the change after it, before the address freeze. Only the toolchain step comes before the first audit's freeze (D966 items 1 and 2, the Tech Lead 2026-12-04, "agree to all") | `docs/passkey-spec.md` "Two variants for the audit" (not built) |
| D865 (and its amendment 1): the member's notice "This email now also opens another wallet", with **Remove this email**, **Not now** (stores nothing) and a small **Don't ask again on this device** | "This email address and a Google account open the same wallet" (the other "may not be yours"), **That was me** (remembered for that link in that browser) or **I didn't do this** (the confirmation, with **Sign in to move money out**); no time limit (D961) | `packages/web/src/auth/email-page.ts` `showMemberLink`, `showMemberConfirm` |
| D865: when the vault's own read of the member's identity before the notice failed or disagreed, the notice was skipped and the sign-in went on | The notice reads the view the path came from and was confirmed with (no second read); a view that disagrees refuses the sign-in (`api_unavailable`) (D962) | `packages/web/src/vault/login.ts` `ownPath`, `memberNotice` |
| D263: after a pairing failure, a moved path to a root's wallet that both providers confirm is decrypted and opened; `confirmPath` compares key, status and root | Such a path is refused (`api_unavailable`, `identity_unchecked`), so a member's notice isn't skipped; a moved path back to the identity's own is still taken; `confirmPath` also compares a member's `effective_at_ms` (D962) | `packages/web/src/vault/login.ts` step 10; `packages/web/src/path-check.ts` |
| D275 and D390 (and D947's arithmetic): each staff member capped at 500 user records an hour and 2 000 a UTC day, a read past either refused and the security alias emailed `directory_budget` | At most 300 records in any 5 minutes (a sliding window, refused with when to try again, nobody emailed); the UTC day's count only alerts: past 2 000 the issuer emails the alias once that day from the staff member's limiter object (retried for about a day, a visible failure if it never goes) and reads go on, so a staff session reads up to 86 400 a day instead of 2 000; each staff member sees their own counts on Your account (D951, the Tech Lead 2026-12-02, for the testnet stage) | `packages/console-core/src/directory.ts`, `apps/email-issuer/src/rate-limiter.ts`, `src/directory-alert.ts`, `src/directory-rpc.ts`, `apps/admin/src/users.ts`, `public/app.js` |
| D914 (proposal 5): a staff proposal on a platform-created app or a flagged shared scope waits the 24 h platform minimum, with no waiver and no expedite | Four eyes: in force at once when a different staff member (admin portal) or an owner of the org (console, fresh sign-in) confirms it, else after 24 h; the proposer never confirms (D917, the Tech Lead 2026-11-25 "four eyes") | `docs/partner-platform-spec.md` A15, P10 (not built) |
| D913 (question 8): staff may restore, without the 24 h wait, an origin a stolen platform key removed (to re-confirm) | Refused: no staff restore; the network proposes it again and an owner confirms it, or a member adds it (D914, the Tech Lead 2026-11-25) | `docs/partner-platform-spec.md` A14 (not built) |
| D913 (point 6): a site the network's backend adds waits the usual delay (60 s on the dev testnet env) | In force at once when an owner of the org confirms it, else after a 24 h platform minimum in every env but `local*` (D914, N3) | `docs/partner-platform-spec.md` A15 (not built) |
| D896 (after PR 123's review): no address book name for a classic payment; the partner's box showed nothing of the destination | A matching payment's sentence ends with Journear's joining word for the verb and the address book's name of the destination's base account ("pay the fare to Coffee Club till"), set apart as a partner value; still no partner "To" row; the name counts in the sentence's 40 partner characters (D907, Tech Lead 2026-11-24 "go with A") | `packages/core/src/partner-labels/words.ts` `PAYMENT_DESTINATION_WORDS`, `match.ts` `destinationParts`, `schema.ts` `sentenceTextFits` |
| D905 (item 2): under reduced motion a loading spinner stands still (a still three-quarter ring), as every other animation of the brand's components ends at once | The loading spinners stop turning and fade slowly instead: opacity between full and 0.6, 2 s a cycle, ease-in-out, for ever (`jp-spin-pulse`); everything else still ends at once (D906, the Tech Lead 2026-11-24) | `packages/brand/components.css` (and its admin copy by `sync-brand`), `apps/demo/src/style.css`, `apps/stamps/src/ui.css` |
| D100 (and D903's open point): the pinned CKD key's sources counted only by registrable domain (≥ 3), so two of them can be one operator | On a production network also by declared operator: every recorded host named in `ckdSourceOperators`, ≥ 3 different operators (D904, the Tech Lead 2026-11-24); testnet as before | `packages/env/src/schema.ts` `ckdSourceOperatorProblems`, `scripts/lib/deploy-check.ts`, `scripts/lib/ckd.ts` |
| D896/D899: the line under a partner's words: "These are {App}’s words. Journear hasn’t checked them." | "These are {App}’s words, not Journear’s." (D903, the Tech Lead 2026-11-24) | `packages/core/src/partner-labels/words.ts` `partnerAttribution`, `packages/web/src/auth/render-labels.ts` `labelBox` |
| D891 as narrowed: Elite, Platinum, Deluxe and version numbers ("Passport 2.0", "Passport V2") beside "Passport" pass | Refused: the three as edition words (before "Passport" only when the name ends there), a version number with "Passport" alone (D903) | `packages/console-core/src/names.ts` |
| D900 item 1: one operator behind both NEAR providers, a must-fix before any env turns labels on | Accepted on testnet; on a production network the manifest names two different operators (`rpcOperator`, `rpcFallbackOperator`), refused by the schema and `deploy-check` otherwise (D903) | `packages/env/src/schema.ts` `nearOperatorProblems`, `scripts/lib/deploy-check.ts` |
| D810: a message that isn't text: "Journear can’t check what this does (the message isn’t readable text). Approve only if you expected this from {App}." (amber), with the window's own line "This message isn’t readable text, so it’s shown in its raw form." under it | One amber box: "Journear can’t read this message, so it’s shown below in its raw form. Approve only if you expected this from {App}." (still amber; the window's own line is gone) | D886's note of 2026-11-23; `packages/core/src/decode/summary.ts` `unreadableMessage`, `packages/web/src/auth/render-approval.ts` `message` |
| D686/D765: "Passport" on its own is an allowed app name ("Passport", "My Passport", "Passport Pay" passed); only Journear's look-alike table guards letters | "Passport" alone or as the wallet (prefixes, wallet, claim or edition words beside it, "Passport Pro", "Passport, by …") is refused at create and rename; also imitation letters (blocks, mixed-alphabet words), check marks, a claim word after sentence punctuation, and a vouching word last (D891) | `packages/console-core/src/names.ts` |
| D851: nothing clears a halt by itself; only staffResume; D882: while paused with a record no endpoint took, the relayer runs every 15 s for as long as the pause lasts; the out-of-money steps "Send at least {lowBalanceEth + dailyBudgetEth} … press Resume" | A pause for money ends by itself after a refill when every check passes (at most 3 a UTC day, not within 30 minutes of the last one), recorded and raised as `evm_relay_auto_resumed`; every other pause as before; while paused for money every 15 s for 10 minutes, then every 60 s; the steps ask for the real minimum once and say it restarts by itself | D890 |
| D259/D875/D881: the sign-in window's banners end their sentence with a link-style **Remove** or **Cancel this link** (`button.link`); Home says "choose Remove" and "that browser stops offering Remove"; the unknown-removal advice "you’ll see it there with Remove" | Under the sentence, on its own line, "Don’t recognise it?" and a small outlined button, **Remove it** or **Cancel this link** (a just-added sign-in: the button alone, **Remove**), each named by its words and then what it changes; Home asks "Don’t recognise it?" (was "Didn’t add it?") and names buttons in quotation marks ("choose “Remove it”", "press “Done”"), "stops offering to remove it"; the advice "with a button to remove it" | D887 |
| D35/D813: a message's window: headline, the blue "This signature isn't tied to one network.", then the message; a test app's plain note after it | Headline, "The message" and the message, then "Your signature counts on every network, real-money ones included. Sign only if you agree with what the message says.", a test app's in one box with its advice; typed data's amber line reworded (D886) | `packages/web/src/auth/render-approval.ts` `message`, `NO_NETWORK_NOTE`, `testAppNoteKind`; `approve-page.ts` `testAppNote` |
| D858/D877: a free network fee in the main view's facts, "✓ **Free.** Journear pays it for you." (sponsored EVM) and "✓ **Free for you.** Someone else pays it." (relayed NEAR); the relayed details "NEAR transaction, fee paid by a relayer" and "Someone else (a relayer) sends this for you…"; "NEAR it sends, paid by someone else"; the sponsored details' "Paid by" | Only in the folded details, first: "✓ **Free.** Sponsored by {App}." for both; "NEAR transaction, sent for you", "Someone else sends this for you, sponsored by {App}…"; "NEAR it sends, not from your account"; "EVM action, sent for you by Journear", "Sent by" (D884) | `packages/core/src/decode/summary.ts` `FREE_FEE`, `packages/web/src/auth/render-approval.ts` `renderApproval`, `nearDelegate`, `sponsoredDetails` |
| D843: the staff admin portal names EVM gas sponsorship "Free network fees" (tile, page `/free-network-fees/<chainId>`, events, playbooks, audit labels "Network fee relayer tool used/result"); D853's "no gas above the fold" read as covering the staff pages too | Staff read **Gas sponsorship** (the page at `/gas-sponsorship/<chainId>`, no redirect; audit labels "Gas sponsorship tool used/result"), "gas" allowed on staff pages where clearer; users keep "free network fees" (D879) | `apps/admin/src/evm-relay.ts`, `status.ts`, `public/app.js`, `packages/console-core/src/audit-words.ts`, `packages/playbooks/src/incidents.ts` |
| D280/D380: the admin's 5-minute cron opens the ledger every run for the feed and the watcher; each run's budget shares as listed | With `admin.opsEveryMinutes` 15 (testnet only) only the `:00`/`:15`/`:30`/`:45` run opens it; with `usage.neonPlan` each run that opens it sets aside one call for its wake-up report (`neon_mark`) (D872) | `apps/admin/src/cron.ts`, `ledger-cron.ts`, `neon.ts` |
| D425: the System status page reads the crons' records, partitions and settlement from the ledger itself | With `usage.neonPlan` it opens no ledger connection: the crons hand the API what it shows (`AdminRpc.neonWake`, `systemStatus`'s `neon`) (D872) | `apps/admin/src/status.ts`, `apps/api/src/usage/neon-compute.ts` |
| D723: a NEAR call's arguments shown in full in view (never folded); each action's red line inside its action | The arguments still whole, in the details (closed when the summary names the call, open when the arguments aren't JSON); the red lines above the details, the action keeping its red frame inside them (D808, D809) | `packages/web/src/auth/render-approval.ts` |
| D110: each Stellar account-control operation's warning inside its operation | Above the details with the banner, the operation keeping its red frame inside them (D809) | `packages/web/src/auth/render-approval.ts` `stellarAlerts` |
| D765: the request's kind as the window's heading, the facts in view | The plain summary as the heading, the technical facts in the details (D808, D813) | `packages/web/src/auth/render-approval.ts` |
| D765: the mark (a rounded frame and an orange chevron, `MARK_FRAME`/`MARK_CHEVRON`, a 106 × 100 viewBox); D770's badge, D773's mail logo and D774's wallet-picker icon drawn with it; the lockup's type teal and its "PASSPORT" live text | The supplied new mark (a teal card and an orange bracket, `MARK_CARD`/`MARK_BRACKET`), the lockup laid out as the supplied file with ink type, everything outlined, from `packages/brand/src/logo.ts` (D789) | `packages/brand/src/logo.ts`, `logo/`, `mail/` |
| D695: "no version gate and no SDK version bump" | No gate still (a separate port event); partners get `reason: 'signed_out'` and `clickable` with SDK 0.3.1, decided by the user (D705) | `packages/*/package.json`, `docs/integration.md` section 2 "Release notes" |
| D674: the admin Worker's change notices (guarded changes, owner grants, login methods) and on-chain watcher mails keep the plain form | The security notices partners receive (pending change, invite notice, owner grant, login methods, on-chain proposal and change) get the designed layout; digests and staff alerts stay plain (D700) | `apps/admin/src/email/messages.ts` `notice` |
| D700: the feed's digests (`changesDigest`, `auditDigest`, `securityDigest`) keep the plain HTML | Designed too: fixed headings, the row count said, one entry per row in plain words with its code (the text part keeps codes, ISO times and JSON), no link, the HTML part under a 90 KB budget with left-out rows counted; a row's invalid time shown flagged instead of stopping the feed (D704) | `apps/admin/src/email/messages.ts` `changesDigest`, `auditDigest`, `securityDigest` |
| D703: the Audit page's details leave null fields out | A null field reads "none"; a string holding a separator is quoted; `…Start` and `asOf` are times; 8 levels at most; shared with the feed digests (D704; confirmed by the user 2026-11-11) | `packages/console-core/src/audit-words.ts` `detailValue` |
| D697 (as D700 left it): the digests' lists keep the exact ISO time | The digests' HTML part reads row times in words ("11 November 2026, 05:01 UTC"); their text part keeps ISO (D704, the plain-word rows chosen by the user) | `apps/admin/src/email/messages.ts` `rowTimes` |
| D697: tables keep the exact ISO time in every mail | The designed partner notices show their table times in words too ("11 November 2026, 05:01 UTC"); staff mails and digests keep ISO (D699, D700) | `apps/admin/src/email/render.ts` `readableTime` |
| D673: no image in any mail; the wordmark is text | The designed mails show the hosted logo, "Hana ID" its styled fallback (D685) | `packages/brand/src/email.ts` `header` |
| D670: the HTML part's heading is the subject (which may name the app) | Fixed words per purpose; the app's name only in the body, unlinked (D687) | `apps/email-issuer/src/mail.ts` `CODE_HEADINGS` |
| D419: the email issuer's user mail carries no env label | Subjects and text parts still don't; the HTML part opens with the label's sentence on testnet (D670) | `apps/email-issuer/src/mail.ts` `mailEnvNotice` |
| D575: an app's page ends with one collapsed button, "Move this wallet to another wallet app" | Collapsed, a heading, one sentence and a "Show how to move it" button (D677) | `home-export.ts` |
| D465: "No new polling"; D662: an app without a policy ends a signed-out tab only at a touch (within about 10 minutes of use), an unlock or a reload | Every app's vault reads its share about once a minute while the tab is shown (D680, D681), and an approval signature or a cached identity token needs a fresh answer (D682, D692; built on `feat/signout-reach`) | `packages/web/src/vault/vault.ts` (`armStatusRead`, `shareConfirmed`) |
| D526: `AdminRpc.relayerKeys` lists the session and owner pools only, and `/v1/home/login` writes no usage event | The Home pool's keys are listed and each derive that reaches the relay is a `home_login` event (D585, D591; built on `feat/hana-home-h11`) | `apps/api/src/changes/admin.ts`, `apps/api/src/usage/event.ts` |
| D221: every answer past the gate is one usage event | True of the app-gated endpoints and owner actions; a Home derive is recorded only once it reaches the relay (D585) | `apps/api/src/home/login.ts` |
| D321 check 2: `relayer_pk` is a key of the session or owner pool | A key of the pool its endpoint relays from: the Home pool for `home_login`, the session or owner pool for anything else (D590) | `apps/admin/src/settlement.ts` |
| D324, batch C spec "CSV": the statement CSV's column list | Two more columns appended last, `row_kind` and `home_logins` (D587) | `packages/console-core/src/reports.ts` |
| D323: the nonce check runs once at 00:30 UTC and alerts on any nonce with no ledger row | At most three keys a run from 00:30 on (D598); with usage capture off, baselines only and no alert (D596) | `apps/admin/src/nonce-check.ts` |
| D587: a partner sees nothing about who | True of the report and the statement; the partner's ledger rows no longer name a Home derive's transaction, request id or time (D595); the chain still shows it to anyone | `0008_home_logins.sql` `usage.org_ledger` |
| D591: with capture off a Home derive shows as `nonce_unexplained` the next morning | No alert while capture is off (D596) | `apps/admin/src/nonce-check.ts` |
| D85: a first delivery is retried on each run until every channel accepted it | Not on a channel with no credentials: recorded once per alert and held, sent when the channel is configured only if the alert is still open (D570, D571) | `apps/watchdog/src/alerts.ts` |
| Home spec, "Vault behaviour" 1: a failed register gives the caller `{granted: false}` with `api_unavailable` | A port error `api_unavailable` with `data: {granted: false, reason: 'consent_not_recorded'}`: the port can't carry both, and a plain `{granted: false}` would mean the user declined (D530) | `packages/web/src/vault/vault.ts`, `errors.ts` |
| Home spec, "Vault behaviour" 3: logout and a new login send a consent revoke | `'none'` mode does; `'session'` mode relies on the share's revoke, which ends the consent server-side (D534) | `packages/web/src/vault/vault.ts` |
| D474: `("email","hana-home")` is on no scope only because nothing signs it; H6 or H10 must refuse it | Guaranteed by H6's audience-shape rule at registration, propose and execute (D494; `registry.rs` `assert_client_shape`) | `docs/contract-interface.md` |
| D474: `homeAudienceRoute` accepts the email Home audience by audience alone, with no chain read | Only while `("email","hana-home")` is in force on the exit list (D494 point 5), so an emergency removal (D483) covers it; refused on an older contract or an empty list | `apps/api/src/home/identity.ts` |
| D429 point 3: a Sodax deposit's `data` is empty or exactly a swap's two hub calls | Also exactly the four hub calls of a USDC ⇄ USDC bridge between Base and Stellar, with exact amounts, delivered to the user's own wallet on the other chain (D476) | `packages/core/src/mainnet-demo.ts` |
| D429 point 3 and the spec's R5: a swap's or a plain deposit's spoke `to` and a swap's destination aren't checked | Every Sodax deposit's spoke `to` must be the signing address's own hub wallet, and a swap's creator, source, destination, solver, data and output asset are bound to the user's own, on Base and Stellar, in the vault and the popup (D492); the minimum output isn't enforced, but the popup shows it | `packages/core/src/mainnet-demo.ts` |
| D460: turning off shared login waits the scope's delay and needs a remaining Google client (carrying out D98 item 4) | Dropped: it stays immediate with no remaining Google client needed; `disable_shared_login` works unchanged; `remove_client` of the last Google client keeps today's rule (D480) | `docs/hana-home-h6-design.md` section 3 |
| D464: Hana is an on-chain owner of every Enterprise scope from onboarding (and D98 item 3's right to enable shared login at exit) | Dropped: no owner rights over partner scopes; the council note in D464 is history only (D481) | `docs/hana-home-h6-design.md` section 3 |
| D468: the exit client list changed only by the council under a timelock; each use emits an event | Additions wait `governance_delay_ms` (D482); removals are immediate and retired forever (D483); one event per session and an hourly alert-only counter (D487) | `docs/hana-home-h6-design.md` sections 1, 2 |
| D40: Hana Home covers apps on Hana's shared Google login | Email-only users too, at launch, through an issuer Home route gated on the scope's email client on chain (D463) | `docs/hana-home-spec.md`; batch H10 |
| D55: a revoked share ends an open tab only at its next unlock, touch or idle, and can auto-sign until then | Auto-signing stops within about 10 s, in the vault's existing 10-second read; other requests as before (D465) | `docs/hana-home-spec.md`; batches H4, H5 |
| D98 item 1: Home's discovery is the directory only, no new user index | The list from `scopes.first_session_at`, the wallet directory (D310) as a "your apps" overlay, disclosed in the privacy notice (D462, D466) | `docs/hana-home-spec.md`; batch H2 |
| D98 item 3: the Enterprise contract lets Hana enable shared login at exit | Hana is an on-chain scope owner from onboarding, with contract wording saying why (D464) | `docs/mainnet-readiness.md` 9.11 |
| `disable_shared_login` turns shared login off at once, with any client left (the contract today; D98 item 4 not built) | `SetAllowShared {allow:false}`: waits the scope's delay and needs a remaining Google client (D460) | `contracts/hana-signer/src/registry.rs`; batch H6 |
| The issuer's client proof "for staff only" (spec "Per app"); partners ask Hana to turn email on | Partners turn email on in the console; the issuer also mints a proof for the console over `ConsoleIssuerRpc`, audited (D444, D447, to confirm) | `apps/email-issuer/src/console-rpc.ts`, `apps/console/src/actions.ts` |
| D409: the admin's Access session is 1 h on every env | 1 h by default and always on production; `admin.accessSessionDuration` up to `8h` only in a dev env on testnet (D437) | `packages/env/src/dashboard.ts`, `scripts/lib/access-setup.ts` |
| D425: System status probes `rpc` and `rpcFallback`, two tiles; the primary down is red. D435: the admin keeps those two | One NEAR RPC tile, a line per endpoint the API can use plus a separate `rpcFallback`; red only when none serves the API, or the serving one is stuck, or both `rpc` and `rpcFallback` are down; else amber (D435's note, 2026-11-09) | `apps/admin/src/status.ts`, `status-probes.ts`, `scripts/gen-wrangler.ts` |
| D153, D422: an updater Add of a Google kid the watchdog never saw listed is forged once two fetches 60 s apart miss it (cancel, every updater key deleted) | It waits until min(proposed + 6 h, executable − 18 min) with an `unseen_key_change` warning, confirmed if a fetch lists it; forged at the deadline, at once when the watchdog can't act, the owner proposed it, the run found the updater forging, or the delay is ≤ 18 min (D432) | `apps/watchdog/src/run.ts` `newKidDeadline` |
| `user_events` outside C13's purge and `uid-erase`, an erasure request deleting its rows by hand (D430, readiness 7.17) | 24 months and no longer than the scope's directory, in the monthly job (`AdminRpc.purgeUserEvents`); `uid-erase` deletes them by internal id and by each wallet address (D433) | `apps/api/src/changes/retention.ts`, `scripts/lib/uid-erase.ts` |
| The issuer's `APP_DB`, a read-write D1 binding of the API's D1, held to reads by a source test until a read-only RPC replaces it (D251) | No API D1 binding: the API's `IssuerRpc` entrypoint (service binding `API`) with the three reads; `gen --app-d1-id` gone; the API deploys before the issuer (D434) | `apps/api/src/rpc/issuer.ts`, `apps/email-issuer/scripts/gen-wrangler.ts`; docs/operations.md "Deploy order: the API before the issuer" |
| D261: transactions (`send_tx`, `tx`) and the relayer's access-key and block reads wait as long as the node does; the API reads only `NEAR_RPC` | Every read gives an endpoint 8 s, `send_tx` and `tx` 20 s; the API fails over to `apiRpcFallbacks` (else `rpcFallback`) when an endpoint gives no JSON-RPC answer, never for an answer; a failed-over broadcast is polled by hash, never re-signed (D435) | `apps/api/src/near/rpc.ts`; docs/api.md "RPC view timeout and failover" |
| D262: each vault frame has 5 s from its insertion to answer, a loaded one included; a wrong origin fails `no_answer` after about 10 s with a generic message | A loaded frame has 1.5 s after its `load`; `no_answer` in about 3 s, its message and `data.origin` naming the page's origin (D427) | `docs/integration.md` section 3 |
| `docs/batch-b-spec.md` "Relayer allowlists": each state keeps `prune_sessions`; the owner pool has `register_scope` and `apply_pending_config` | Neither pool holds a method no endpoint relays (D456) |
| D429: the mainnet demo values requests only with a fixed, deliberately high price table | With CoinGecko's live prices (× 1.05, floor to the fixed table as ceiling) when it can get them; the fixed table is still what stands in, per asset, and its expiry still refuses a request depending on it | D436, 2026-11-09 |
| D39: a `pk_test_` app never signs for a mainnet; the partner client refuses a test app's switch to any chain outside the testnet list | A test app Hana staff switched to the mainnet demo, in a dev testnet env, signs on Base and Stellar's public network up to $9.99 per transaction through the popup (D428, D429); the client lets a test app through on Base, the vault decides | `packages/core/src/mainnet-demo.ts`, `packages/web/src/vault/signing.ts` |
| D111, D268: a shown key stays shown until Hide, blur, a hidden tab or pagehide; Continue and Show act on any real click | A shown key also hides 60 s after Show; Continue, Show key and Copy key are behind the approval popup's guard (D430) | `packages/web/src/auth/export-page.ts` |
| D413: verify's phases ran one step at a time except gitleaks beside the typecheck and the docs checks beside the unit tests; the sandbox e2e one test at a time (`--test-threads=1`, also CI's) | Lanes side by side in four phases (sandbox e2e beside the pack check then Playwright; the contract beside the typecheck; the unit tests still alone but for the docs checks); the sandbox e2e 8 tests at a time, in verify and CI | D423 |
| D153 (an updater Add of a kid Google listed with the same material within 24 h is retired: cancelled), the JWKS cron's 55-min removal grace, the watchdog's Remove confirmed on two fetches 60 s apart | Retired only when known > 7 days, unlisted > 6 h and missed by 3+ fetches over 30+ min (else left pending); removal after 24 h missing from every fetch of 3 a run, never with a token in the last 24 h; a Remove confirmed early only after 3+ fetches over 10+ min and no listing for 24 h; `stale_active_key` after 27 h (D422) | `apps/api/src/issuer-keys.ts`, `apps/watchdog/src/run.ts`, migrations API 0012 and watchdog 0002 |
| D387: the checks run locally before a merge, from a list of commands in docs/operations.md | `pnpm verify` (CI's checks for the change, D383's rules) before every merge into `develop`, `--full` before a deploy; an optional pre-push hook runs `--quick` on pushes to `develop` and `main` (D413) | `scripts/verify.mjs`, `scripts/verify-hook.mjs`, `.githooks/pre-push`; docs/operations.md "CI and git" |
| D127 Q6/Q7: email sharing asked once per app at first login, for apps with the email claim on | A three-value app setting (`off` default / `on_request` / `at_login`), per app × account, a stored copy for the dashboard, re-ask for a second linked address, search only over shared addresses (D411); built as D438–D443 | merged at 41e8f9c; `docs/email-sharing-spec.md` |
| docs/identity-token-spec.md's email design: the consent asked in the login popup before the relay (`/v1/identity/email-consent/lookup`), one `identity_email_consents` row per app and `sub` with no address, `identity_email` `'off'`/`'on'`, Hana Home's revoke | The sealed address kept with the session; the sheet as its own page after the key's check (`at_login`) or from `requestEmailSharing()`; `email_consents` per app × account × address MAC with the shared copy; the approval popup's and the sheet's Stop sharing (D438–D443) | merged at 41e8f9c |
| The email issuer is reached at its own `workers.dev` URL on a `workers.dev` env, else under the API's URL by a zone route (D230); `gen` gives an `emailIssuer.url` on another host neither a route nor a `workers.dev` URL | An `emailIssuer.url` on another host is the issuer's own Custom Domain (a dev env on custom domains); the zone route stays production's way (D404) | branch `feat/account-migration` |
| sandbox-dev's admin Access: the GitHub team `hana-admins` plus exact-email Google rules (D88), the workers.dev Worker-level toggle turned on in the dashboard (D284), the policy and AUD by hand | `sandbox*`: Google, exact emails only; every env's application and policies made and checked by `access-setup <env>` from the manifest, a hostname application on workers.dev (D409) | `scripts/lib/access-setup.ts`; docs/operations.md "Admin Worker" step 1 |
| D384: the watchdog, console, console-auth, admin and files Workers unstamped; `deploy-check` reads the API, the page Workers and bundles and the issuer; each of the API and issuer has its own `scripts/deploy.ts` | Every env Worker deploys through `packages/env/src/stamped-deploy.ts`; the console, console-auth and files Workers serve `/.well-known/hana-build`, the console SPA carries the meta; the admin's and the watchdog's id is read from the deployed version with wrangler (`--only watchdog` for the watchdog); `--only`/`--skip` (D406) | `packages/env/src/stamped-deploy.ts`, `scripts/lib/deploy-check.ts`; docs/operations.md "Checking a deploy" |
| D87: the admin Worker's notices and the watchdog's alerts through Resend, each with its own Resend key; D279: a Resend `Idempotency-Key` per message, so a retry within 24 h isn't delivered twice | SendGrid for every Hana email through one shared adapter, each Worker its own Mail-Send-only key (admin `EMAIL_API_KEY`, watchdog `SENDGRID_API_KEY`); no provider idempotency: a per-isolate memo of accepted messages, a repeat possible, a skip never (D401) | `packages/sendgrid`; `docs/operations.md` "Admin Worker" step 2, "Watchdog service" |
| D308: the `STATEMENTS` lock is 2557 days in every env | 1 day on sandbox-dev, 2557 days in production (D402) | `docs/operations.md` "Files Worker and logos" step 2 |
| `usage-setup roles`: a locally generated password per role, set as a SCRAM-SHA-256 verifier by `ALTER ROLE … LOGIN PASSWORD`; a re-run reuses the role files (D224) | SQL gives `LOGIN` only; Neon's API (`reset_password`) generates each password, written straight to the role file; every run resets both and replaces the files, so Hyperdrive configs from older files are re-created; the key in `.secrets/<env>/neon-api-key` (D403) | `scripts/lib/usage-setup.ts`, `scripts/lib/neon-api.ts`; docs/operations.md "Usage capture" step 2 |
| D347: every Hana page posts `hana:auth-progress` (`google`, `relayed`) and then navigates or closes | The page navigates or closes once the vault acked (`hana:auth-progress-ack`), or after 150 ms: Chromium nulls the source of a message posted in the navigation's own task (D400) | `packages/web/src/auth/vault-signal.ts`; docs/architecture.md login step 4 |
| The lookup's ticket: 1–64 printable ASCII characters, no `@`, no leading or trailing space (D396) | console-core `SUPPORT_TICKET_RE`, 1–64 letters, digits or `._#:-`: the issuer's rule, the same ticket in both audits (D399) | `packages/console-core/src/support.ts` `supportTicket` |
| The issuer's `support_lookup` audit action unused; every `DirectoryRpc.get` audited `user_view` (D392) | `get` takes `purpose`; the Support ID lookup's email join is audited `support_lookup` with the lookup's request id (D399) | `apps/email-issuer/src/directory-rpc.ts` `get` |
| Every DirectoryRpc call carries a required ticket (spec "Data path", D275 as proposed) | Required to open one identity (`get`); optional for a search or list page; every read audited either way (D275 as confirmed 2026-11-05) | `apps/email-issuer/src/directory-rpc.ts`, migration 0003 |
| C8b's issuer migration 0003 adds `user_email_apps.uid` (build plan C8b) | No uid column (D346 dropped it); 0003 rebuilds `email_admin_audit` only (D392) | `apps/email-issuer/migrations/0003_directory_audit.sql` |
| D381: a session key WebCrypto can't make ends the login `api_unavailable` (a different code rejected) | `derive_failed` with `data.reason` `webcrypto_unsupported` / `webcrypto_failed` (D385) | `packages/web/src/vault/errors.ts` |
| D347's assumption rechecked with `curl -sI` on the authorization URL before each release | `coop-canary <env>` before each release: every hop of the product's requests under six User-Agents, and Chromium, Firefox and WebKit, with positive controls (D386) | `scripts/lib/coop-canary.ts`; docs/operations.md "Before each release: the COOP canary" |
| D276's code → user through the issuer's `user_email_apps.uid` (`IssuerRpc.uid`, `DirectoryRpc.byUid`) with a ledger-only fallback; the code from the uid; `user:erase` | Through the wallet directory's `end_users.support_code` / `token_sub` / `user_id` (no issuer uid, no `IssuerRpc.uid`, no `byUid`, no fallback); the code from the identity token's `sub` (D346); the lookup's hot-DB part in `AdminRpc`, its ledger part read as `usage_admin` (D394); erasure by `uid-erase` (D361) | `apps/api/src/directory/support.ts`, `apps/admin/src/support.ts`, `scripts/lib/admin-support.ts` |
| D387: CI off while only testnet runs; D383: Playwright's WebKit and Firefox nightly on `develop`, CI on pushes to `develop` and `main` | CI ready to switch on at no cost while the repository is public (standard runners only, artifacts on failure, 3 days), on PRs and pushes to `develop`, `next` and `main`; all three browsers on each push, no nightly; the EVM delegate job; the probe still off (D857) | `.github/workflows/ci.yml`, `scripts/ci-changes.mjs`, `scripts/test/workflows.test.ts`; docs/operations.md "CI and git" |
| The outside identity-JWKS probe runs every 3 hours on GitHub Actions (D383); CI runs on every push and PR (D383) | Both workflows disabled while only testnet runs; before mainnet CI back on and the probe on AWS Lambda + EventBridge (D387) | GitHub workflow settings; `docs/mainnet-readiness.md` 4.20, 5.10 |
| A close within 8 s of the popup leaving for Google stops the watch; the login waits for its 5-minute limit (D347) | The login waits 90 s for the popup's answer, then ends with `login_cancelled` (`popup_closed`), as after any close (D398) | `packages/web/src/vault/login.ts` `POPUP_WATCH.earlyCloseDeadlineMs` |
| The outside identity-JWKS probe runs hourly (D382) | Every 3 hours, at minute 17 (D383) | `.github/workflows/identity-probe.yml` |
| The outside identity-JWKS probe runs every 15 min (D210) | Hourly, at minute 17 (D382) | `.github/workflows/identity-probe.yml` |
| The admin crons' budget counts emails and NEAR reads only, with room for the RPCs (D280); C12's `relayerKeys` and statement-notice reads uncharged (D360's note) | Every outbound call counts: the connection, every RPC (at most 30), every email, NEAR read and rate fetch; a unit of work starts only when it fits (D380) | `apps/admin/src/mail.ts`, `cron.ts`, `ledger-cron.ts` |
| `usage.erase_uid(app_ids text[], uid bytea)` (spec "Usage ledger" functions) | `usage.erase_uid(uid bytea)`: by uid alone, in any app (D362); the uid indexes C15 planned are in 0007 | `apps/api/migrations-usage/0007_retention.sql` |
| `uid:erase` (ledger only) and the proposed `user:erase` (issuer only), separately (spec "CLI", D276) | One script, `uid-erase`, per scope across the ledger, the wallet directory and the issuer directory (D361) | `scripts/lib/uid-erase.ts` |
| The client-proof helper loads Google Identity Services; the console warns the proof carries the staffer's email and name (spec "On-chain owner actions" step 3) | Google's implicit flow with `scope=openid`; a proof with an email or a name is refused, and the warning names the account id that stays public (D350, D351) | `apps/console/src/scopes.ts`, `auth-token.ts` |
| The claim allow-list is the ten names of the 2026-10-28 spike (D271) | The same plus `at_hash` (D342) | `packages/core/src/id-token.ts`, `apps/api/src/claims.ts`, `apps/console/src/auth-token.ts` |
| The wallet directory's user id shown to partners is `hu_…` (the ledger's uid) and the Support ID its first 8 characters (D312, D276) | The User ID is the identity token's `sub` (`u1_…`); the Support ID is Crockford base32 of its first 5 bytes; `hu_…` is the internal id, staff only (D346) | `packages/console-core/src/users.ts`; `apps/api/src/directory/` |
| `POST /v1/wallets/record` needs no session-key signature (D313) | It needs the session key's signature over the whole record (D311, D313 amended: a security review finding) | `packages/core/src/wallet-record.ts`; `apps/api/src/directory/record.ts` |
| The admin feed's cursors start at 0, so its first runs email the whole history (D281) | A cursor with no row starts at the source's current position, read silently; only later rows are emailed (D344) | `apps/admin/src/feed.ts` |
| The console's hourly purge deletes a replaced logo's R2 object, then its row (D244) | Its row first (only while still marked), then the object; the rows come back if the delete fails (D301) | `apps/console/src/cron.ts` `purgeLogos` |
| Local git only, branch `develop`, no remotes (batch A) | Remote `Hana-Technology/hana-id`; feature branches, PRs into `develop`, `main` for releases | `docs/batch-a-spec.md`; CLAUDE.md |
| One relayer key pool, 300 Tgas for everything (batch A) | Two pools, per-method gas (D19) | `docs/batch-a2-shared-client.md` |
| Hana can never block derivation for a scope (batch A) | True for scopes with their own client; Hana can stop a shared-only scope by removing shared clients | `docs/contract-interface.md` security notes |
| Provisional HKDF salt `hana-embed-ckd-v1` | Derivation v1 (D9) | `docs/batch-b-spec.md` "Address impact" |
| PoC keys in plaintext `sessionStorage` | Vault iframe on a Hana origin (D22, D47) | `docs/context.md` "Known issues for batch B" |
| CKD network key read over RPC | Pinned per env (`ckdNetworkKey`) | same |
| Full Google token with email on chain | `scope=openid` and the claim allow-list (D25) | same |
| Login page computes the shared-mode nonce (A.2) | The vault computes it; the login page only checks and relays it (D47) | `docs/batch-b-spec.md` "Amends" |
| Contract upgradeable with no lock (batch A, PoC) | Still so on testnet; upgrade governance before mainnet (D2, D33) | `docs/batch-a-spec.md` |
| Partners build the SDK from this repository and compile its TypeScript sources | Built tarballs (`pnpm pack`), installed with npm; no registry yet (D71, D72) | `docs/integration.md` "Install" |
| Only Hana staff issue invites (D29) | Hana invites each org's first owner; owners invite viewers and owners, a new owner waits 24 h as a viewer (D89) | `docs/batch-c-spec.md` "Invites" |
| Governance draft: owner DAO 3-of-3 for policy and member changes; sandbox-dev signer full-access key deleted | 2-of-3 for every kind (D81); sandbox-dev keeps the key, staging and mainnet never have one (D86) | `docs/governance-spec.md` |
| Vault per-IP and per-share limits on `RateLimiter` objects, the share hit sent alongside the IP one and refunded (D78) | Rate Limiting bindings `VAULT_IP_LIMIT` and `VAULT_SHARE_LIMIT`, per location and approximate, asked in turn with no refund; the app quota stays on the object (D95) | `docs/api.md` "Rate limits" |
| Batch C draft retention: ledger 400 days, uid stripped 35 days after the month, audit 36 months | Statements and settlements 7 years, raw usage 24 months then de-identified, audit 5 years (D90) | `docs/batch-c-spec.md` "Retention" |
| Sodax Stellar `signAndSendTransaction(p)` is `sendTransaction(signTransaction(p.data))` | It signs as `p.from`: `sendTransaction(signTransaction(p.data, {address: p.from}))`, so a raw transaction built for another account (a muxed `M…` address included) is 4100 before any popup. Sodax builds every raw transaction for `getWalletAddress()`'s `G…` address. Confirmed (D67) | `docs/batch-b-spec.md` "Sodax adapter"; `packages/sodax/src/stellar.ts` |
| `/login` calls `GET /v1/app` itself and cross-checks the vault's signer, scope and client before Google (batch B "Login" step 4) | It checks the pinned signer and the nonce only, makes no API call, and shows the vault's app name (D77) | `docs/security.md` "The login popup trusts the vault's app facts" |
| Every approval popup opens from the vault's "Review in Hana" launcher (batch B "Approval flow" steps 1–2) | A signing call from a click opens it in that click (`/approve?from=partner&v=…`); the launcher is the fallback without user activation or when `window.open` returns null (D99) | `docs/batch-b-spec.md` "Approval flow" |
| CODEOWNERS on derivation, vectors, the contract and the env schema (D58) | Also `/envs/`, the API, web, core and watchdog sources, `scripts/`, lockfiles, `.gitleaks.toml`, `.githooks/`, `.github/`; two owners, `@tzechuen` and `@mj-hana` (D100) | `.github/CODEOWNERS` |
| One global owner-action cap (20/min, 200/day); the relay quota counted in the gate, before verification | Caps per owner, per scope and global, `execute_change` and `cancel_change` on windows of their own; the relay quota counted right before the relay (D100) | `docs/api.md` "Rate limits" |
| D100's owner-action caps: 50/day per scope, only `cancel_change` outside the general windows, the owner nonce left to the contract | 20 a UTC day per scope; a safety budget (`cancel_change`, `remove_client`, `disable_shared_login`) on the former cancel windows; the precheck recomputes the owner and client-proof nonces on an uncached scope (D236) | `docs/api.md` "Rate limits", "`POST /v1/owner-actions`" |
| Console owner tokens refused for `email`, `email_verified` or `hd` on `ConsoleRpc.ownerAction` only, client proofs unchecked there, `/v1/owner-actions` ignoring them (D237, D239) | The claim allow-list on every Google token the API verifies: both owner-action tokens on both paths, and the step-up token (D274, D277) | `docs/api.md` "`POST /v1/owner-actions`" |
| Console audiences registered as clients of `global` (deploy-contract, batch A) | Their own console sink scope, never `global` (D93 Q7, D238) | `docs/operations.md` "Console sink scope" |
| `fetch-ckd-key` reads the CKD key from the manifest's `rpc` | From ≥ 3 independent providers at one final block, all agreeing, with the block recorded (D100) | `docs/operations.md` "Create an environment" step 3 |
| Stellar classic operations other than changeTrust, payment and createAccount shown by type with their raw XDR (batch B "Approval flow" step 4) | Every operation decoded field by field; account-control operations get a red banner and per-operation warning and are never auto-approved (D110) | `packages/core/src/decode/stellar.ts` |
| The export window shows the key while a button is held until the window closes (batch B "Key export" step 5) | The key is erased 5 min after it is derived or when the session ends, whichever is first; a new export needs a new sign-in (D111). It is shown on a Show key / Hide key toggle, not while a button is held (D268) | `packages/web/src/auth/export-page.ts` |
| The export window shows the key only while a button is held, and nothing is copied to the clipboard (batch B "Key export" step 5) | A Show key / Hide key toggle with the key selectable while shown, and a Copy key button (`navigator.clipboard.writeText` in the click); the window tries to blank the clipboard 60 s after the last copy, at the erase and at pagehide, while it has focus, and never reads it (D268) | `packages/web/src/auth/export-page.ts` |
| The vault persists (share, record) before it replies to `hana_login` (batch B "Login" steps 11–12) | It replies first; the share and record follow in the background, and a failure turns `persistence` to `'none'` (`persistenceChanged`, D79) | `packages/web/src/vault/vault.ts` `persistLogin` |
| Email login deferred (D4) | Confirmed: a Hana-run issuer (D4, D119, D121–D123); contract v3, `packages/email` and the watchdog part merged, the issuer not yet (`docs/email-login-build-plan.md`) | `docs/email-login-spec.md` |
| Hana requests only `scope=openid` from Google (D25) | The on-chain token stays openid-only; the popup also requests `email`, which the issuer handles transiently off chain at link time, keeping only an HMAC (D25 amended) | `docs/email-login-spec.md` "How the popup gets Google's verified email" |
| End users are never contacted by Hana (D96) | Still no stored address; Hana sends only sign-in codes and link notices the user's action triggered (D96 amended) | `docs/email-login-spec.md` "Notices" |
| Email spec draft: AWS KMS key from the start, single-signature tokens | Worker-secret key on testnet, AWS KMS before mainnet; a signer policy and multi-signature JWS JSON tokens from day one (D121) | `docs/email-login-spec.md` "Signing key (staged)" |
| Email spec draft: Gmail-only immediate linking, case B always 24 h, a switcher for two wallets (case D) | Google-hosted (Gmail or matching `hd`) links at once in cases A and B, others need a code (A) or 24 h (B) (D119); never a second wallet, no switcher (D122) | `docs/email-login-spec.md` "The four cases" |
| Email spec draft: disposable-address domains allowed | Blocked (D123) | `docs/email-login-spec.md` "Rate limits and abuse" |
| Email spec: `opened` recorded at every `create_session*` | Recorded at derivation (D130) | `docs/contract-interface.md` "Accounts and links" |
| Email spec: `auto_link` nonce over the session, the session identity, the target epoch and the mode; the combined login signed over the plain CKD payload | The nonce also commits to the join (who joins which account), and with a link the session key signs the linked CKD payload (D133) | `docs/email-login-spec.md` "Byte layouts (new)", "Sessions" |
| Email spec: `mark_self_issued(provider)` for any issuer | Only `email` (D134) | `docs/contract-interface.md` "Self-issued issuers" |
| Email spec Q7: Gmail `+tag` dropped (one wallet per inbox) | Each `+tag` its own identity; dots still ignored (D159) | `packages/email/README.md` |
| Identity spec: KMS signer `{kind: "aws-kms", awsRegion, keys: {active, standby, next?, previous?}}` (kids) | Each key `{kid, arn}` (region from the ARN, the standby in another region), a `credentials` block naming the IAM user; only the active ARN reaches the Worker (D215) | `packages/env/src/identity.ts` |
| Identity spec: the signer's IAM user may `kms:Sign` on the identity key ARNs | On the active key's ARN only (both during a switch), so the standby stays clean (D219) | `docs/operations.md` "Identity token keys on AWS KMS" |
| `create_session` opens a session for anyone holding the token; after a front-run `create_session` the key holder derives with counter `used + 1` | A bare `create_session` needs the session key's proof of possession bound to its parameters; a session meant to carry a link is revoked and restarted, never derived plainly (D137) | `docs/contract-interface.md` "Sessions and CKD" |
| Email spec: the testnet signing keys (primary and standby) both Worker secrets | The standby is published and posted on chain but kept off the Worker (D196) | `docs/operations.md` "Email issuer" |
| Email spec: case A's code started with `start` (purpose `auto_link`) and google-match called again with `link: true` | google-match prepares the `auto_link` challenge with Google's verified address; the popup sends its first code with `resend` (D195) | `docs/api.md` "Email issuer" |
| Batch 8a: the vault fixes the path from the token (D249); no key export for email wallets (D246); email for demo scopes only (D248) | The path from `get_identity` (batch 7); email export over the export window's own session (D258); D248's limit lifted where Google logins write hints | `docs/architecture.md` "Automatic linking", "Key export" |
| Email spec: the vault sends google-match with the popup's `{idToken, accessToken}` from one Google request | A second, silent `email` request by default (D254), relayed in a follow-up slot (D256) | `packages/web/src/auth/google.ts` |
| D254: `GOOGLE_EMAIL_FLOW` `'second_request'` or `'one_request'` (`id_token token`, `openid email`) | `'token_first'` (in force since the spike passed on 2026-11-04, D270) or `'second_request'` (the tested fallback); `'one_request'` removed (D273) | `packages/web/src/auth/google.ts` |
| google-match revokes Google's access token (D195, D254; the interactive email consent "the first time only") | Never revoked: revocation ends the whole grant, so the consent came back every login (D265) | batch 8b review |
| A path through `get_identity` on the vault's RPC alone (batch 7) | A non-own path confirmed on `rpc` and `rpcFallback` separately; root pins (D263) | batch 8b review |
| D255: no access token (declined) → `email_match_unavailable` | Declined or another account: the popup's consent screen, `email_consent_declined` / `google_account_mismatch` (D264) | batch 8b review |
| D264, D270, D273: cancelling token_first's Google screen ends the login, `google_error` (`data.error: 'access_denied'`) | The popup goes back to Hana's method chooser (or case B's choices) and the login goes on; closing it there is `login_cancelled`; `google_error` only for Google's real failures (D341) | `packages/web/src/auth/callback-page.ts`, `auth/email-page.ts` |
| The API's D1 holds no `sub`, address or user id (only `sha256(path)`, `docs/architecture.md` "Data stores") | The wallet directory (hot-DB migration 0011): each user's uid-based id, the account's identities with their subs, and the wallets its logins reported (D310, D312–D314) | `docs/architecture.md` "Data stores" |
| Hana stores no end-user email address; the Google email is handled transiently, only its HMAC kept (D25 and D96 amended, D119, D230); the screens say "it isn't kept" (D264) | The issuer keeps each identity's verified address in its own D1 (`user_emails`, `user_email_apps`), for Hana staff only (`admin user:list` / `user:find`); partners never see it; the screens say Hana keeps it with the account and doesn't share it with the app (D269) | conversation 2026-11-04 |
| D392: the directory search's ticket optional on every search; D391: `POST /api/users/find` unticketed, unaudited; the SPA's detail at `/users/<provider>/<sub>` | A search by `sub` or a full address needs the ticket; `find` ticketed and audited first (`users.find`); the detail at `/users/open` from memory (D410) | security review 2026-11-05 |
| D224: Hyperdrive configs by `wrangler hyperdrive create --connection-string` (the password a process argument) | Cloudflare's REST API, the password in the HTTPS body (D412) | security review 2026-11-05 |
| D404: testnet moves to company accounts, timing open; the dashboard blocks held until the company account exists | sandbox-dev's M4 is set up on the personal Cloudflare account now; the move redoes it with the D404 runbook (D414) | branch `feat/m4-personal-account`; docs/operations.md "Moving an env to another Cloudflare account" |
| After a close the watch has read, `relayed` changes nothing: the grace runs out and the login may end in `login_cancelled` (D347, D400) | A `relayed` taken after that clears the grace and the close; the login waits for the answer (5-minute limit only) (D495) | `packages/web/src/vault/login.ts` |
| D837: the EVM relayer repairs itself (endpoints' agreement, verdicts from the user's account, moved records, timed gap fills); never merged (PR 70) | The relayer does only what is safe on its own evidence and stops for staff on anything odd only our side can cause; staff tools resolve it, and a nonce is never given up (D851) | `apps/api/src/evm-relayer.ts` |
| D419 (user mail only): the HTML banner "[SANDBOX] Not production: this email is from Journear Passport sandbox-dev (testnet), for testing." | "Test email: this comes from a test version of Journear Passport. Don’t use it with real money.", the same in every test env, the label only switching it on; admin and watchdog mail keep D419's (D853, D861) | `apps/email-issuer/src/mail.ts` `mailEnvNotice` |
| D670's notice button ("Open the cancel page" to `{authOrigin}/link/cancel`, a page never built, D259) | No link: "Not you?" says where a cancel or removal is today, the sign-in window's banners (D862) | `apps/email-issuer/src/mail.ts` `linkNoticeMail` |
| D259: a login names its own method in the banners only when it made the link (`self && !fresh` skipped), so an active member's sign-in opens the shared wallet with nothing said; D864 (a): a member can't remove itself | Before an active member's sign-in opens the shared wallet, its own notice: **Remove this email** (a confirmation, one more sign-in, `unlink_identity` by the member) or **Keep it** (not asked again in that browser) (D865) | `packages/web/src/vault/login.ts` `memberNotice`, `MemberRemove`; `auth/email-page.ts` |
| D259 / D862: a pending link is cancelled only by a sign-in of the wallet's active method (the Google account); the pending notice says to sign in with that Google account | The email that waits to join cancels it from its own sign-in: the refused sign-in shows the link with "Cancel this link" (one more code); the notice says to sign in with this email (D864) | `packages/web/src/vault/login.ts` `LinkWaiting`, `auth/email-page.ts`, `apps/email-issuer/src/mail.ts` `linkNoticeMail` |
| D259: Remove offered to the wallet's own sign-in only for 7 days after an added sign-in started (`RECENT_LINK_MS`); D874: after them Home says "Nothing can remove it now"; the active link notice mail says "Within 7 days" | At any age: past the 7 days the sign-in window shows the root one quiet line with Remove until Done is pressed on it in that browser, then closes by itself; Home and the mail point there (D875) | `packages/web/src/vault/login.ts` `Afterword`, `packages/web/src/auth/email-page.ts` `showDone`, `home-sign-ins.ts` `pointerFor`, `apps/email-issuer/src/mail.ts` |
| D859: a whole value in groups of four characters, spaced by CSS; the account row without a copy button | One piece on nearly even lines, the label above (the counterparty rows too, the Tech Lead's decision; groups one switch away); the details' "Your account" row has Copy (D876) | `packages/web/src/auth/render-approval.ts` `fullId`, `auth/approve-page.ts` `accountRow` |
| D850: the sponsored fee row "none. Journear pays it for you."; every row value in mono; "Local test network (Hardhat, Anvil)" | "✓ **Free.** Journear pays it for you."; words in the text face, exact values mono; "Local test network" (D877) | `packages/core/src/decode/summary.ts` `SPONSORED_FEE`, `networks.ts` `evmChainInfo` |

<!-- section -->
## Proposed, not yet confirmed

All the readings listed in this section were settled in the user's review of 2026-11-09; each decision's Status is the record.

Still open in `docs/batch-b-spec.md` "Open questions": Q2 (near-zero-click returning login), Q4 (partitioned IndexedDB
retention, to measure), Q6 (a "remember this device" option), Q10 (the ship gate's 1.5 s threshold), Q11 (the real
MPC's timeout and failure behaviour), Q13 (dropping partner-origin CORS for `pk_test_` in sandbox envs), Q15 (the
production domain names and Cloudflare account; only "two registrable domains" is decided, D38), Q17 (approval popup
lifetime and mobile behaviour), Q24 (mobile and in-app webviews), Q25 (SWK 1.9.x and 2.x), Q26 (the EIP-6963 `rdns`,
after Q15), Q29 (runtime dependencies and bundle budget). Also open: the mainnet launch date (D39); the mainnet
issuer-key delay is provisional until the lead-time measurement is in (D80).

Still open in `docs/governance-spec.md`: where the mainnet backup council key is held (D81, before mainnet), the
paging app (D85, at setup), and open question 17 (cancel by a compromised OIDC owner, from batch C Q9). Still open in
`docs/batch-c-spec.md`: Q1, Q3, Q4's fallback addresses, Q5 (D93). Everything else in both specs follows D80–D93 or
is a proposal there.

Still open from `docs/email-login-spec.md`: the user-mail provider. D194 names SendGrid, provisional until the
colleague agrees; the watchdog's alert email and the admin Worker's notices moved to SendGrid too (D401, asked for
by the user 2026-11-05). The contract readings
D130 and D131, batch 2's D154 and D155, and the `packages/email` readings D156–D159 are confirmed (2026-11-02).
The watchdog's D190, D191 and D193 (batch 5) are confirmed (2026-11-02); D192 is superseded by D200. The email
issuer's D195–D199 (batch 4) wait for the user's confirmation.
To confirm from batch C step C2 (`packages/oidc`): D201 (the new claims typed on request, ignored by the API), D202
(the Access JWT check and its cert cache) and D203 (the package's logging hook, Google's fetch limits).

Batch C3's readings D205–D209 (hot DB 0006, the gate, the CLI) are to confirm. So are batch C5's D225–D229 (the
legacy key column and deleted apps, the notice fields, keys and no-op writes, drift and breaker events, RPC actors
and codes).
Batch C4's readings D220–D224 (the session marker and migration 0009, the event's bounds, the writer, the
identity-count copy, `usage-setup`) are to confirm.
To confirm from email login batch 6 (`feat/email-login-6`): D230 (the issuer on its own URL, never through the API),
D231 (email tokens at the API, `login_methods`, `GET /v1/app`), D232 (the link precheck, relays and panics), D233
(share revocation, `email_usage`, the issuer's app lookup), D234 (the corrected deploy order, the email clients in
batch 8), and from its reviews D250 (requests bound to fail, per-account link limits, gas per signature, stale email
keys), D251 (the issuer's read-write APP_DB, to replace by an RPC) and D252 (the session pool carries the link
methods, with a global cap).
To confirm from email login batch 8a (`feat/email-login-8a`): D245 (the email step's cancel codes and progress), D246
(no key export for email wallets yet), D247 (the SDK surface: `login_method_unavailable`, hints, no email-only apps),
D248 (turning email on for the demo by hand) and D249 (paths without `get_identity`, the popup's storage).
To confirm from email login batch 8b (`feat/email-login-8b`): D254 (Google's email by a second, silent request, one
interactive retry), D255 (a Google identity without a wallet is refused when google-match can't answer), D256 (the
follow-up channel; `verify` answers the case-B `sub`), D257 (D137's recovery ends the login after revoking), D258
(email export over the export window's own `session` code) and D259 (banners in the login popup, `hana.account()`,
`linkChanged`, `linkAccount`; what isn't built).
To confirm from the batch 8b review (`feat/email-login-8b`): D263 (non-own paths confirmed on two RPC providers, root
pins), D264 (the email permission's explainer, consent screen and reasons; D42's warning), D265 (the access token never
revoked, google-match retried; the spike gate, passed 2026-11-04), D266 (the issuer's word on the match, accepted) and D267 (the relay's and
google-match's per-IP limits, the relay body cap).
To confirm from the demo polish (`fix/demo-polish`): D260 (an email login's own timing stages), D261 (`GET /v1/app`'s
side-by-side reads, view timeouts, the login's retry and its timings) and D262 (the vault's `connected`, the SDK's one
frame retry, `vault_unavailable`'s reasons).
To confirm from batch C6 (`feat/batch-c-6`, on current `develop` as `feat/batch-c-6-merge`): D235 (the step-up check's
order, codes and added checks), D236 (the precheck's nonce, the caps reconciled with D100, the allowance alert), D237
(`ConsoleRpc.ownerAction` on the endpoint's path), D238 (the console sink scope in deploy-contract) and D239 (what the
API keeps of a token), with D277 (the claim allow-list on every token batch C6 verifies).
To confirm from `feat/google-token-first`: D273 (token_first's one interactive openid-only retry, `'one_request'`
removed, the callback's claim allow-list before relaying).
To confirm from `fix/user-emails-review`: D269's review fixes (the CLI's remote read through D1's REST API instead of
wrangler; a record-only login that still ends on another client's access token).
To confirm from `feat/scope-email-client-tool`: D253 (dev envs mint the email client proof locally; production keeps
the issuer's Access route).
Batch C7's D240–D244 (the console never holds an invite token, an owner invite's grant and its two notices,
`invites.new_org_kind` and the passkey gate, StaffRpc's actors, commit rows and codes, the console's C7 routes and
cron) are to confirm.
To confirm from the identity token's step 7 (the KMS signer's code): D215 (the manifest shape and credentials), D216
(`DIGEST`), D217 (strict DER, the self-check), D218 (one `Sign`, no retry, limits) and D219 (the standby's region, the
IAM policy on the active key only).

Identity token step 8's readings D210–D214 (the watchdog's identity JWKS and discovery check, pin before publish, the
"identity key on chain" kid check, the discovery fields, bounded alerts and the portal hand-off) are to confirm.

To confirm from `feat/wallet-directory` (D310's build, 2026-11-04): D311 (the record's format and its raw-signing
residual), D312 (the user id is the uid, the Support ID its first 8 characters), D313 (the record endpoint's checks),
D314 (identities from chain reads), D315 (what the read APIs return), D316 (the CLI's private reads of the hot DB) and
D317 (the vault's background report).

From `docs/batch-c-users-support-id` (2026-11-04): D275 (the admin console's Users screen over D269's directory)
**confirmed by the user on 2026-11-05 with amendments** and built in C8b (D388–D392, to confirm); D276 (the Support ID
made consistent with D269) confirmed by the user on 2026-11-05 as amended by D346 and built in C15 (D393–D397). Both
below.

- Note, 2026-11-09 (independent security review: no critical, high or medium finding): CoinGecko calls are bounded per
  isolate, not globally (one refresh per isolate per 5 min, per 60 s while failing), so traffic reaching many isolates
  spends more of the key's quota; exhaustion only falls back to the keyless source and then the fixed table. Accepted
  for the sandbox demo; a global slot from `RATE_LIMITER` is the fix if a shared key's quota ever suffers.
<!-- D275 -->
<!-- D276 -->
<!-- section -->
## Dev env email limits, 2026-11-04

<!-- D340 -->
<!-- section -->
## A cancel on Google's sign-in screen (branch `fix/google-cancel-back-to-chooser`), 2026-11-04

<!-- D341 -->
<!-- D347 -->
<!-- D348 -->
<!-- D550 -->
<!-- D551 -->
<!-- D552 -->
<!-- D553 -->
<!-- D554 -->
<!-- D555 -->
<!-- D556 -->
<!-- D557 -->
<!-- D558 -->
<!-- D559 -->
<!-- section -->
## Hana Home H8: key export in Home (branch `feat/hana-home-h8`), 2026-11-10

Built on `feat/hana-home-h8` (on top of H7), not merged, not deployed. Every decision here was **confirmed by the user 2026-11-10** (D575–D584 and, from the security review, D600–D604). No path, key rule or derivation changes in any of them.

<!-- D575 -->
<!-- D576 -->
<!-- D577 -->
<!-- D578 -->
<!-- D579 -->
<!-- D580 -->
<!-- D581 -->
<!-- D582 -->
<!-- D583 -->
<!-- D584 -->
<!-- D600 -->
<!-- D601 -->
<!-- D602 -->
<!-- D603 -->
<!-- D604 -->
<!-- section -->
## User-testing fixes (branch `fix/testing-1110`), 2026-11-10

<!-- D570 -->
<!-- D571 -->
<!-- D572 -->
<!-- D573 -->
<!-- section -->
## Partner onboarding (branch `feat/partner-onboarding`), 2026-11-10

<!-- D651 -->
<!-- D652 -->
<!-- D653 -->
<!-- D654 -->
<!-- D655 -->
<!-- D656 -->
<!-- D657 -->
<!-- D658 -->
<!-- D659 -->
<!-- section -->
## Hana Home H9: devices and revocation (branch `feat/hana-home-h9`), 2026-11-10

Built on `feat/hana-home-h9` (from `develop` with H7 and H8), not merged, not deployed. Every decision here was **confirmed by the user
2026-11-10** (D606–D615, and D661–D665 from H9's security review). No path, key rule or derivation changes in any of them; no migration, no cron.

<!-- D606 -->
<!-- D607 -->
<!-- D608 -->
<!-- D609 -->
<!-- D610 -->
<!-- D611 -->
<!-- D612 -->
<!-- D613 -->
<!-- D614 -->
<!-- D615 -->
<!-- D661 -->
<!-- D662 -->
<!-- D663 -->
<!-- D664 -->
<!-- D665 -->
<!-- section -->
## Hana Home H10: email users, and signing in through the exit client (branch `feat/hana-home-h10`), 2026-11-10

Built on `feat/hana-home-h10`, not merged, not deployed. Every decision here was **confirmed by the user 2026-11-10** (D616–D627, and D628, D629, D666–D669 from H10's security review). None changes a path, a key rule or derivation: an email user's Home path is `{scope}#email#{sub}#0` or its account root's, exactly as in the vault, and `aud` never enters a path.

<!-- D616 -->
<!-- D617 -->
<!-- D618 -->
<!-- D619 -->
<!-- D620 -->
<!-- D621 -->
<!-- D622 -->
<!-- D623 -->
<!-- D624 -->
<!-- D625 -->
<!-- D626 -->
<!-- D627 -->
<!-- D628 -->
<!-- D629 -->
<!-- D666 -->
<!-- D667 -->
<!-- D668 -->
<!-- D669 -->
<!-- section -->
## Designed HTML emails (branch `feat/html-emails`), 2026-11-10

<!-- D670 -->
<!-- D671 -->
<!-- D672 -->
<!-- D673 -->
<!-- D674 -->
<!-- D675 -->
<!-- section -->
## Hana Home: the code screens' spacing, the move section, who is signed in (branch `feat/html-emails`), 2026-11-10

<!-- D676 -->
<!-- D677 -->
<!-- D678 -->
<!-- D679 -->
<!-- D685 -->
<!-- D686 -->
<!-- D687 -->
<!-- D688 -->
<!-- D689 -->
<!-- section -->
## Sign-out reach: every app's vault checks its share each minute (branch `feat/signout-reach`), 2026-11-10

Built on `feat/signout-reach` (from `develop` 0882d71b), not merged, not deployed. D680 was **confirmed by the user 2026-11-10**;
after the branch's independent security review (no Critical or High) the user confirmed D681 and D683 as built, amended D682
(a 3-minute grace) and had D684's idle slow-down built (2026-11-10). D690–D694 are the review's fixes, built as asked, with the
choices made inside them **proposed, awaiting the user's confirmation**. No path, key rule or derivation changes; no migration,
secret or cron. The API gains `POST /v1/vault/share-status` and two Rate Limiting bindings (D690): the API deploys first (D693).

<!-- D680 -->
<!-- D681 -->
<!-- D682 -->
<!-- D683 -->
<!-- D684 -->
<!-- D690 -->
<!-- D691 -->
<!-- D692 -->
<!-- D693 -->
<!-- D694 -->
<!-- section -->
## A sign-out tells the page so (branch `fix/signed-out-reason`), 2026-11-11

Built on `fix/signed-out-reason` (from `develop` 0867313a), not merged, not deployed. Found in live testing on sandbox-dev:
a device signed out from Hana Home while its demo tab was open; the next approved signature there was refused (as it
should be) but the demo said "The connection to the Hana vault was lost. Reload the page.", which is wrong: the vault was
fine and only a new login was needed. A page could not tell a sign-out from a lost vault (both a bare 4900). No path, key
rule or derivation changes; no API, migration, secret or cron change.

<!-- D695 -->
<!-- section -->
## Admin pending invites, the onboarding dry run's fixes, the one-partner gate on testnet (branch `feat/admin-pending-invites`), 2026-11-11

<!-- D696 -->
<!-- D697 -->
<!-- D698 -->
<!-- D699 -->
<!-- D700 -->
<!-- section -->
## The console's app page after a partner dry run (branch `fix/console-getting-started`), 2026-11-11

Built on `fix/console-getting-started` (from `develop` 670ad2d8), not merged, not deployed. Found in a live dry run of
onboarding a new partner on sandbox-dev: a staff-created test app's first origin (`http://localhost:5173`, the
`no_session` waiver) was in force from its announcement (13:05) and sign-in from it worked, but 20 minutes later the
app page still listed it under "Changes waiting" with Cancel and every timeline step reached, while "Getting started"
said "1 origin is active"; the client snippet asked for an environment name a new partner can't know; the Audit page
showed epoch times, `null` fields and raw JSON. No path, key rule or derivation changes; no migration, secret or cron
change.

<!-- D701 -->
<!-- D702 -->
<!-- D703 -->
<!-- section -->
## The feed's digests in the designed layout (branch `feat/designed-digests`), 2026-11-11

Built on `feat/designed-digests` (from `merge/dry-run-fixes` 78b500c4), not merged, not deployed. No path, key rule or
derivation changes; no migration, secret or cron change.

<!-- D704 -->
<!-- D707 -->
<!-- section -->
## SDK 0.3.1 (branch `release/sdk-0.3.1`), 2026-11-11

Built on `release/sdk-0.3.1` (from `merge/designed-digests` bd38a690), not merged, not tagged, not deployed. The four
SDK packages move from 0.3.0 to 0.3.1 together (D72). No path, key rule or derivation changes; no API, vault, migration,
secret or cron change: only the version, the docs and the tarballs.

<!-- D705 -->
<!-- D706 -->
<!-- section -->
## Auto-approved Sodax swaps: deferred, with what it would take (no branch, no code), 2026-11-11

<!-- D708 -->
<!-- section -->
## A Google account's address changes: two open items (no branch, no code), 2026-11-11

<!-- D709 -->
<!-- D710 -->
<!-- section -->
## Tests that don't depend on the clock or on another checkout (branch `test/flaky-pass-1111`), 2026-11-11

<!-- D712 -->
<!-- section -->
## Partner console: the way back from a fresh sign-in, the Email login tab's live state (branch `fix/console-email-login-flow`), 2026-11-11

<!-- D711 -->
<!-- D713 -->
<!-- section -->
## NEAR as a third wallet chain, core (branch `feat/near-core`), 2026-11-11

Built on `feat/near-core` (from `develop` @ 9854fb97), not merged, not deployed. Asked for by the user 2026-11-11 (NEAR
support for the NEAR hackathon); details decided while building, confirmed by the user 2026-11-12. The shared interface of the parallel
builds is the main session's spec (relayer build D730–D739, contract build D740–D744, docs build D745–D749).

<!-- D720 -->
<!-- D721 -->
<!-- D722 -->
<!-- D723 -->
<!-- D724 -->
<!-- D725 -->
<!-- D726 -->
<!-- D727 -->
<!-- D728 -->
<!-- D729 -->
<!-- section -->
## NEAR support: the hackathon demo guestbook (branch `feat/near-guestbook`), 2026-11-11

<!-- D740 -->
<!-- D741 -->
<!-- D742 -->
<!-- D743 -->
<!-- D744 -->
<!-- section -->
## NEAR HACKATHON submission write-up (branches `docs/near-hackathon`, then `docs/hackathon-submission`), 2026-11-11 and 2026-11-13

Asked for by the user 2026-11-11 (NEAR support for the NEAR hackathon). First written on `docs/near-hackathon`
(2026-11-11, paused by the user 2026-11-12, never merged); rewritten on `docs/hackathon-submission` on 2026-11-13
against what sandbox-dev runs (`develop` 1ac3bc36) and the event's pages read that day, with the Tech Lead's statements
of 2026-11-13.

<!-- D745 -->
<!-- D746 -->
<!-- D747 -->
<!-- D748 -->
<!-- D749 -->
<!-- section -->
## NEAR wallets: the meta-transaction relay (branch `feat/near-relayer`), 2026-11-11

Asked for by the user 2026-11-11 (NEAR support for the NEAR hackathon); details decided while building, confirmed by the user 2026-11-12.
Shared interface: the NEAR builds' spec (core D720–D729, relayer D730–D739, contract D740–D744). Current state:
`docs/api.md` "NEAR relay", `docs/security.md` "The NEAR meta-transaction relay", `docs/operations.md` "NEAR relay".

<!-- D730 -->
<!-- D731 -->
<!-- D732 -->
<!-- D733 -->
<!-- D734 -->
<!-- D735 -->
<!-- D736 -->
<!-- D737 -->
<!-- D738 -->
<!-- D739a -->
<!-- D739 -->
<!-- section -->
## NEAR in the wallet directory (branch `feat/near-directory`), 2026-11-11

Built on `feat/near-directory` (from `feat/near-core` @ 67df4405, with `develop` merged), not merged, not deployed.
Asked for by the user 2026-11-11 (NEAR support for the NEAR hackathon); details decided while building, confirmed by the user 2026-11-12.
D728's two API items, the screens that list a user's wallets, and the lookup the gasless relayer (D730–D739) needs.

<!-- D755 -->
<!-- D756 -->
<!-- D757 -->
<!-- D758 -->
<!-- D759 -->
<!-- D760 -->
<!-- D761 -->
<!-- D762 -->
<!-- D763 -->
<!-- D764 -->
<!-- section -->
## NEAR support: the hosted demo's NEAR card (branch `feat/near-demo`), 2026-11-11

Built on `feat/near-demo` (from `feat/near-core` @ 67df4405 with `develop` merged), not merged, not deployed. Asked for
by the user 2026-11-11 (NEAR support for the NEAR hackathon); details decided while building, confirmed by the user 2026-11-12.

<!-- D750 -->
<!-- D751 -->
<!-- D752 -->
<!-- D753 -->
<!-- D754 -->
<!-- section -->
## Profile names: set in Hana Home, shared per app (branch `feat/profile-names`), 2026-11-11

<!-- D714 -->
<!-- section -->
## The Journear Passport rebrand and redesign (branch `feat/journear-design`), 2026-11-12

Built on `feat/journear-design` (from `develop` 6ab570b1) and its area branches; merged as PR 46 (`develop` b37ebb51) and deployed to sandbox-dev on 2026-11-12 by the user (checked by hand). No path, key
rule, protocol string or address changes: only what users read and how pages look.

<!-- D765 -->
<!-- D766 -->
<!-- D767 -->
<!-- D768 -->
<!-- D769 -->
<!-- D770 -->
<!-- D771 -->
<!-- D772 -->
<!-- D773 -->
<!-- D774 -->
<!-- D775 -->
<!-- D776 -->
<!-- D777 -->
<!-- section -->
## NEAR in Passport Home's "Move this wallet" (branch `feat/near-move-wallet`), 2026-11-12

Built on `feat/near-move-wallet` (from `develop` @ 6ab570b1, ported onto `develop` @ b37ebb51 after the Journear
Passport redesign, D765–D777), not merged, not deployed. Closes the gap D761 left: the section offered the Stellar and
EVM keys only. Decided while building 2026-11-12, confirmed by the user 2026-11-12. First built as D768–D774, renumbered D779–D783 when the
rebrand took D765–D777 (the reserved D773 and D774 dropped).

<!-- D779 -->
<!-- D780 -->
<!-- D781 -->
<!-- D782 -->
<!-- D783 -->
<!-- section -->
## NEAR in the partner docs (branch `docs/near-partner-guide`), 2026-11-12

Docs and the pack check only, from `develop` @ 6ab570b1 (NEAR merged in PR 41, on sandbox-dev since 2026-11-12). No
SDK, API or contract behaviour changed.

<!-- D778 -->
<!-- section -->
## The NEAR relay on the admin's System status page (branch `feat/admin-near-relay-tile`), 2026-11-12

From `develop` @ 1464a744. The staff System status page (D425, D772) gains a "NEAR relay" tile in Relayer funds, so
staff see the gasless relay (D730–D739) without a block explorer. No migration, no new var or secret, no route.

<!-- D784 -->
<!-- D785 -->
<!-- D786 -->
<!-- D787 -->
<!-- section -->
## NEAR relay refusals: what the SDK passes on (branch `fix/sdk-near-relay-error-details`), 2026-11-12

From `develop` @ 1464a744, not merged, not deployed. Found while writing the partner guide's NEAR section (D778), which
documented it as a limitation. No API, vault or contract change. Numbered D788: D784–D787 are another branch's.

<!-- D788 -->
<!-- section -->
## The new Journear mark (branch `feat/journear-new-mark`), 2026-11-12

From `develop` @ 20289908, not merged, not deployed. Only artwork: no name, colour token, layout, path, key or protocol
string changes.

<!-- D789 -->
<!-- section -->
## SDK 0.4.1 (branch `release/sdk-0.4.1`), 2026-11-12

<!-- D790 -->
<!-- section -->
## Pre-public tidy (branch `chore/pre-public-tidy`), 2026-11-13

<!-- D791 -->
<!-- D792 -->
<!-- section -->
## Judging-week limits on sandbox-dev (branch `chore/judging-week-limits`), 2026-11-13

From `develop` @ 35bc103e, not merged, not deployed. No path, key or derivation changes; the code changes are two
testnet-only manifest overrides whose absence leaves every env as it was.

<!-- D793 -->
<!-- section -->
## Passport stamps: the contract (branch `feat/stamps-contract`), 2026-11-13

Asked for by the user 2026-11-13 (a NEAR-only passport stamps demo for the hackathon). Three builds in parallel from
one shared interface: the contract D794–D797 (this branch), the site D798–D802, the art D803–D804. Current state:
`contracts/hana-stamps/README.md`, `docs/operations.md` "Hackathon demo stamps (NEAR)", `docs/security.md` "The
passport stamps demo contract".

<!-- D794 -->
<!-- D795 -->
<!-- D796 -->
<!-- D797 -->
<!-- section -->
## Passport stamps: the site (branch `feat/stamps-site`), 2026-11-13

From `develop` @ 8c6a0eda (with `develop` @ 54010b41 merged), not merged, not deployed. One of three parallel builds
(contract D794–D797, site D798–D802, art D803–D804) to the shared spec of 2026-11-13.

<!-- D798 -->
<!-- D799 -->
<!-- D800 -->
<!-- D801 -->
<!-- D802 -->
<!-- section -->
## Passport stamps demo: the UI (branch `feat/stamps-art`), 2026-11-13

<!-- D803 -->
<!-- D804 -->
<!-- section -->
## Passport stamps: the integration (branch `merge/stamps-all`), 2026-11-13

The three builds merged (contract, site, art) and reconciled. Current state: `apps/stamps/README.md`,
`contracts/hana-stamps/README.md`, `docs/operations.md` "Hosted stamps demo (`apps/stamps`)", `docs/security.md`.

<!-- D805 -->
<!-- D806 -->
<!-- D807 -->
<!-- section -->
## The approval window in plain words (branch `feat/approval-plain-summary`), 2026-11-17

The Tech Lead's decision after stakeholder feedback: Journear Passport's users aren't Web3 users, and an approval window
that decodes or shows a transaction's raw payload confuses them. Current state: `docs/architecture.md` "Signing:
approval popup vs auto-approve", `docs/security.md` "Browser (`packages/web`)".

<!-- D808 -->
<!-- D809 -->
<!-- D810 -->
<!-- D811 -->
<!-- D812 -->
<!-- D813 -->
<!-- D814 -->
<!-- section -->
## EVM gas sponsorship (D831–D852), 2026-11-17

The parallel EVM gas sponsorship builds to the shared spec of 2026-11-17, in number order: D833 and D846 from
`feat/evm-sponsor-core` (the signing core, merged into `next` at d39d1d69), D832, D840, D847, D848 and D836's addendum
from `feat/evm-sponsor-api` (the API handlers; from `next` @ d14607a6, `next` @ d95b5ff5 merged in; not merged, not
deployed), D849 from `feat/evm-deploy-scripts` (the deploy and key scripts, merged into `next` at d95b5ff5), D834–D836 from `feat/evm-sponsor-manifest`
(the manifest block, its generation and the API's config parser; from `next` @ 7243d2af, `next` merged in; not
deployed), D841 and D845 from `feat/evm-delegate-contract` (the delegate contract, MIT, in `contracts/evm-delegate`;
from `next` @ 7243d2af, `next` merged in; not deployed), D831, D839 and D850 from `feat/evm-sponsored-approval` (the
approval kind, its decoder, summary and window; from `next` @ e4ee9762; not merged, not deployed), D851 from `feat/evm-relayer-simple` (the relayer object, from `next` @ c6b434f4; not merged, not deployed), superseding D837 (PR 70's first relayer, never merged). Decided by the user 2026-11-17: non-Web3 users who don't know what gas is; EVM first, Base Sepolia (84532)
only for now; a self-hosted relayer with an EIP-7702 delegate behind an API gate (no third-party bundler or
paymaster); Journear absorbs the fees within daily budgets, 0.02 test ETH a day overall and 0.01 per app; the user's
address never changes; testnet only; free tiers; a staff-only allowlist in the manifest.
Current state of the delegate: `contracts/evm-delegate/README.md`, `docs/security.md` "The EVM delegate contract",
`docs/operations.md` "CI and git", `LICENSING.md`.

<!-- D831 -->
<!-- D832 -->
<!-- D833 -->
<!-- D834 -->
<!-- D835 -->
<!-- D836 -->
<!-- D840 -->
<!-- D837 -->
<!-- D838 -->
<!-- D839 -->
<!-- D841 -->
<!-- D845 -->
<!-- D846 -->
<!-- D847 -->
<!-- D848 -->
<!-- D849 -->
<!-- D850 -->
<!-- D851 -->
<!-- section -->
## Plain words and the demo check-in, 2026-11-18

<!-- D853 -->
<!-- D854 -->
<!-- section -->
## EVM gas sponsorship: the vault and the SDK (branch `feat/evm-sponsor-vault`), 2026-11-18

<!-- D855 -->
<!-- D856 -->
<!-- section -->
## CI back on for `next`, at no cost (branch `chore/ci-on-next`), 2026-11-18

<!-- D857 -->
<!-- section -->
## The approval window in plain words, and three display changes (branch `feat/plain-approval-wording`), 2026-11-18

The plain-wording pass of D853 over the approval window (recorded under D853 and D810), then three display changes the
Tech Lead approved on 2026-11-18. Current state: `docs/security.md` "Browser (`packages/web`)".

<!-- D858 -->
<!-- D859 -->
<!-- D860 -->
<!-- section -->
## Plain words outside the approval window (branch `feat/plain-wording-other`), 2026-11-18

From `next` @ 1ab92329, not merged, not deployed. D853 applied to the sign-in, email-code, sharing and export windows,
Passport Home, the SDK's errors, the user mails, the stamps site and the hosted demo's verb; the approval window is
another branch's. Only words change: no code, `data.reason`, event, flow, colour or order (the brief's "What must NOT
change"). The stamps site's new words are on `next` only: the site deployed for the hackathon's judging, and the
frozen `README.md` judges' section and `docs/hackathon*.md` that quote it, keep the earlier words until it is
redeployed after judging.

<!-- D861 -->
<!-- D862 -->
<!-- section -->
## A pending link cancelled from the email's own sign-in (branch `feat/link-cancel-by-email`), 2026-11-18

From `next` @ 2b25fc75 (PR 78 merged in), not merged, not deployed.

<!-- D864 -->
<!-- D852 -->
<!-- section -->
## NEAR relay billing records (branch `feat/near-relay-billing`), 2026-11-18

From `feat/evm-sponsor-api` @ 69ee88aa (to merge after PR #71, whose migrations it follows), not merged, not
deployed. The Tech Lead, 2026-11-18: "go ahead with NEAR billing records".

<!-- D863 -->
<!-- section -->
## A linked sign-in's own notice, and its removal of itself (branch `feat/link-member-banner`), 2026-11-18

From `feat/link-cancel-by-email` (PR 83) @ 88104036, then `next` @ 6db2bb8b merged in (PR 83 merged); not merged, not deployed.

<!-- D865 -->
<!-- section -->
## The support pages: unlock and confirm (branch `feat/email-support-pages`), 2026-11-18

From `next` @ 0a636344; not merged, not deployed.

<!-- D866 -->
<!-- section -->
## Free network fees in the admin portal (branch `feat/admin-evm-sponsor`), 2026-11-18

<!-- D843 -->
<!-- section -->
## The hosted demo's gas-free check-in card (branch `feat/demo-gas-free-card`), 2026-11-18

From `next` @ 9a4db48f, then `next` @ 25aaada3 and c0f14a8e merged in; not merged, not deployed.

<!-- D867 -->
<!-- section -->
## A slot lost to Journear's own key is not charged (branch `fix/evm-sponsor-consumed-elsewhere-not-charged`), 2026-11-18

<!-- D869 -->
<!-- section -->
## The partner guide for SDK 0.5.0 (branch `docs/partner-guide-0-5-0`), 2026-11-18

From `next` @ 6d0c6800 (then `next` @ c0f14a8e, PR 88, merged in), not merged, not deployed. Docs, doc comments and
tests only: no behaviour, endpoint, key or flow changes.

<!-- D870 -->
<!-- section -->
## SDK 0.5.0's partner polish (branch `feat/sdk-0-5-0-partner-polish`), 2026-11-18

From `docs/partner-guide-0-5-0` @ a8d74f8e (PR 92, not merged yet; it holds `next` @ c0f14a8e), not merged, not
deployed. SDK 0.5.0 has never been sent to a partner (its commits are on `next` only; `develop` and `main` are at
0.4.1; no release tag), so it stays 0.5.0.

<!-- D871 -->
<!-- section -->
## The anvil lane (branch `test/evm-sponsor-anvil-lane`), 2026-11-18

From `next` @ 6d0c6800 (then `next` @ bbf139fb merged in), not merged, nothing deployed. Tests and docs; in product
code two classifier variants and the settlement's bound on a receipt's gas price (item 6).

<!-- D868 -->
<!-- D872 -->
<!-- section -->
## Ways to sign in on Passport Home (branch `feat/home-sign-in-list`), 2026-11-19

From `next` @ 675d03a1; not merged, not deployed.

<!-- D874 -->
<!-- section -->
## The staff admin portal on the local stack (branch `test/e2e-admin-portal`), 2026-11-19

From `next` @ 675d03a1, not merged, nothing deployed. Tests, the local stack and docs; in product code two fixes the
new tests found (item 7).

<!-- D873 -->
<!-- section -->
## Remove an added sign-in at any age (branch `feat/remove-added-sign-in-any-age`), 2026-11-19

From `next` @ 57bfa1e2, not merged, nothing deployed.

<!-- D875 -->
<!-- section -->
## The approval window's whole account, fee row and guard line (branch `feat/unbroken-address-copy`), 2026-11-19

<!-- D876 -->
<!-- D877 -->
<!-- D878 -->
<!-- section -->
## A hand-test browser for sign-ins and NEAR actions (branch `test/e2e-hand-browser`), 2026-11-19

<!-- D880 -->
<!-- section -->
## Staff say "gas sponsorship" (branch `feat/admin-gas-sponsorship-wording`), 2026-11-19

From `next` @ a8692ea0; not merged, not deployed.

<!-- D879 -->
<!-- section -->
## The sign-in window says what a link did, asks before Remove, and says what became of it (branch `feat/link-notice-wording`), 2026-11-19

<!-- D881 -->
<!-- section -->
## The local stack's relayer alarm (branch `fix/e2e-local-alarm-cadence`), 2026-11-19

From `next` @ 365ded2d; not merged, not deployed.

<!-- D882 -->
<!-- section -->
## A free network fee moves into the details (branch `feat/free-fee-in-details`), 2026-11-19

From `next` @ 032711e8; not merged, not deployed.

<!-- D884 -->
<!-- D886 -->
<!-- section -->
## Journear's reviewed NEAR calls (branch `feat/near-reviewed-calls`), 2026-11-19

From `next` @ 032711e8, not merged, not deployed. Step 1 of a longer plan the Tech Lead agreed to on 2026-11-19 ("yes"):
hand-reviewed entries for NEAR contract calls, Journear's own demos first. A later step (not this branch) may let
partners declare structured labels of their own, attributed to them.

<!-- D885 -->
<!-- section -->
## The hosted demo's NEAR card in plain words (branch `feat/demo-plain-wording-2`), 2026-11-23

From `next` @ 0c47747b, not merged, not deployed. The second plain-wording pass on the hosted demo (`apps/demo`): what
D881 left, listed there (the NEAR card's refusals that still said "Journear's relayer", and "NEAR testnet" across the
page).

<!-- D889 -->
<!-- section -->
## The sign-in window's Remove and Cancel are findable (branch `feat/remove-findable`), 2026-11-23

From `next` @ 0c47747b; not merged, not deployed.

<!-- D887 -->
<!-- section -->
## Gas sponsorship restarts by itself after a refill (branch `feat/evm-relayer-auto-resume`), 2026-11-23

From `next` @ 0c47747b; not merged, not deployed (gas sponsorship is off everywhere).

<!-- D890 -->
<!-- section -->
## Passport Home's structure (option A), and step 1: the shell (branch `feat/home-shell-step1`), 2026-11-23

<!-- D888 -->
<!-- section -->
## "Passport" alone is not an app name (branch `fix/app-name-passport`), 2026-11-23

From `next` @ e20a1c00; not merged, not deployed.

<!-- D891 -->
<!-- section -->
## Partner labels, piece 1 of 5: the format, the checker and the matcher (branch `feat/partner-labels-core`), 2026-11-23

From `next` @ e20a1c00; not merged, not deployed. Pure code in `packages/core/src/partner-labels/`, wired to nothing:
no screen, vault, API, console or manifest reads it, and core's entry points don't export it yet.

<!-- D892 -->
<!-- D893 -->
<!-- section -->
## Confirmed in one batch, 2026-11-23

Branch `docs/batch-confirmed-2026-11-23`, from `next`; docs only, not deployed. Not numbered: other branches in flight
are taking the next numbers. Each entry named below carries its own dated note saying which of its items this settles
and which stay open; nothing in those entries was rewritten.

### The batch confirmation ("confirm the batch")
- Date 2026-11-23 · Source: conversation. Asked by the coordinator: '"Confirm the batch" settles everything you've
  seen and tested. I'd then bring you separately the handful you haven't seen'. The Tech Lead's answer, verbatim:
  "confirm the batch."
- What it confirms: what the Tech Lead saw and hand-tested on the local stack on 2026-11-19 and 2026-11-23, in their
  words:
  - D843, the staff admin page for gas sponsorship ("for test 4 I think it looks clear"; "test 4 looks good"),
    out of money → refill → Resume as it was then;
  - D866, the staff support pages and their emails ("yes looks ok to me"; "I tested and this looks all clear."), and
    D867, the demo's gas-free check-in card ("I've checked in a few times, works fine"; the one-time setup box: "leave
    as is, it looks ok for now"; the "Done. You checked in…" text "was clear enough"): both already confirmed on
    2026-11-18, now hand-tested as well; their entries are unchanged;
  - D873, the admin portal in the local stack, and D880, the hand-test browser (used throughout);
  - D874, Passport Home's "Ways to sign in" list ("I just tested passport home, looks ok.");
  - D875, removing an added sign-in at any age, and D881, the clearer added-sign-in notice and Remove's confirmation
    and result screens ("Step 1 looks good."; "I carried on and it looks ok to me");
  - D876, the whole address with Copy, and D878, the line under Approve ("both unbroken address and the hint under
    Approve looks good."); D877, the fee and network rows as later changed by D884;
  - D879, "Gas sponsorship" as the staff side's term (tested on the renamed page);
  - D884, the free network fee under "Show details" as "Sponsored by {App}" ("yes first row network fee looks as you
    expected."), and D886, the message order and the merged note ("yes the message signing note from step 2 is
    clear.");
  - D885, plain words for the stamps and guestbook approvals ("This is so much better.");
  - D864 and D865, the linking flows as they stood ("the whole flow for step 2 testing seems ok", "ok I just tested
    this step 3, it looks good", "ok step 4 looks good", "step 5 looks good").
- What it doesn't confirm: anything in those entries the Tech Lead didn't see (a sentence shown only when something
  fails, a rarely used tool, a choice behind the scenes). Where an entry's "to confirm" list mixed the two, its note
  splits it; what stays open is in "Open for the Tech Lead as of 2026-11-23" below.

### Eight more, confirmed from their description ("confirm 1 to 8")
- Date 2026-11-23 · Source: conversation. After "confirm the batch" the coordinator put eight items the Tech Lead had
  not seen, each with the recommendation built in, and the Tech Lead answered, verbatim: "confirm 1 to 8". Confirmed
  from the description, not hand-tested. As put:
  - The relayer's automatic restart (D890): 1. "At most 3 automatic restarts a day. If it runs out again within 30
    minutes, a person is needed." 2. "The planted-code check runs on every check, not only at restart." 3. "It ships
    switched off until the six real-network checks are done."
  - The app-name rule (D891): 4. "Names ending in a vouching word are refused: 'Acme Verified', 'Acme Official'."
    5. "'Passports' and 'Passport's' are refused." 6. "Letters from alphabets used only to imitate ours are refused."
  - Passport Home (D888): 7. "On desktop, content shifts down when the 'sign-in ends soon' notice appears. It's safe,
    but you can see it happen." 8. "In the move-wallet flow, the guard resets whenever anything around it shifts, so
    someone may occasionally need to move the mouse once more."

### Decided by the Tech Lead in conversation the same day (recorded in their entries)
- Checked on `next`, each says "decided by the Tech Lead 2026-11-23": D887 ("Don't recognise it?" and the small Remove
  button); D888 (structure A, "wallet" as the main noun, Back inside Home); D884 ("Sponsored by {App}" stays: partners
  are meant to pay eventually); D879 (the partner guide says "gas sponsorship"); D793 (the relay limits' put-back goes
  with the December deploy); D874 (Cancel and Remove inside Home, to be built later); D891 (refuse "Passport" alone);
  D885 (item 11 left as is, and the on-chain check run: "run it"); D890 (the automatic restart: "yes I want this").
- Fixed here, as they still said "to confirm" on `next`: D892's verb list ("Keep the jargon verbs") and its review step
  ("go with 1": a staff veto, with no required review); D892's 12 recommendations were already recorded as adopted.
- Recorded on branches still in flight, not repeated here: the phone's "Sign in again" chip for Passport Home's step 3
  (`feat/home-step2-wallet-list`, D893); refusing tier words beside "Passport", narrowed to plus, pro, premium, prime,
  max, ultra, lite, mini, basic, classic, one, beta ("narrow it"; `fix/app-name-passport-tiers`); one amber box for a
  message Journear can't read, with the approved sentence, and two amber boxes accepted ("ok for two.";
  `feat/unreadable-message-one-box`).

### Open for the Tech Lead as of 2026-11-23
Each line names the decision, says in plain words what is still open, and gives the recommendation where the entry
has one. Everything here was decided while building and is built (or proposed) as the entry describes; nothing here
changes an address.

Best settled by looking, on your next pass over a refreshed local copy:
- D889: every reworded message on the hosted demo's NEAR card (the guestbook's errors, "Check the guestbook list for
  your message before you try again", "NEAR test network" and the other network names), and its small changes after
  review (it reads the guestbook before asking for a second approval).
- D870 and D871: the partner guide for SDK 0.5.0 and the SDK's polish, a read rather than a click-through (the
  upgrade note, the gas sponsorship section, the sentences partners show their users).
- D872: the "Neon compute this month" tile on the staff System status page, and how it estimates the month.

Gas sponsorship restarting by itself (D890):
- It never restarts in a pause's first 60 seconds.
- The amount it waits for includes one more action's cost, so it doesn't pause again straight after restarting.
- "Check again" on the staff page: at most once every 10 seconds, and a "this reading is N seconds old" line after
  15 seconds.
- The second network server it checks with must be from a different provider; with none, it never restarts by itself.
- The other details: Journear's own records must explain every used slot; it checks every 15 seconds for the first 10
  minutes, then every minute; the staff page's words ("Paused: needs money", "Restarting by itself"); the event's
  title; a refused action's cancel is sent at once; and two checks on Base Sepolia before it is switched on.

App names (D891):
- Which names read as the wallet: "Passport" next to words such as Wallet, ID, Support or Pay, and a name that starts
  with "Passport" and then another name ("Passport | Acme", "Passport, by Acme"); "Acme Passport" stays allowed.
- A claim word after a full stop or other punctuation is refused ("Acme. Verified"), instead of refusing punctuation.
- Later, in the approval window: putting the app's name in quotation marks inside Journear's own sentences, as the
  defence for names shaped like a sentence.
- The tier words ("Passport Pro" and the like): your "Refuse" is being built on another branch with the narrowed list.

Passport Home, step 1 (D888):
- The empty lines kept under the addresses for the "couldn't copy" message (up to four on a narrow phone).
- The top bar stays at the top only with a mouse and a window of at least 641 × 600 pixels; on phones and tablets it
  scrolls with the page; the sign-in notice is a row of the bar, and the phone bar's layout.
- The rest of step 1's layout: one 1040-pixel width, no dividers, the tools in cards, the addresses beside the Support
  ID on wide screens, the logo's size, "Skip to content", a failed "Sign in again" shown in the bar, and the page
  keeping its place on a phone when the notice comes or goes.

Other screens you haven't seen:
- D887: the details of the small "Remove it" and "Cancel this link" buttons: their words, the names screen readers
  hear, the same look on the other two banners, Passport Home's quotation marks, the stronger outline and the size.
- D843: the parts of the gas sponsorship page the hand test didn't reach: the steps after a possible key leak and the
  "An engineer has confirmed the key is safe or replaced" tick, Cancel and the rarely needed slot tools, the "Not set
  up" case, the events' words, and the checks behind the page.
- D874: in "Ways to sign in", the two "couldn't check" messages (both network servers must agree, or no list is
  shown) and the lines only some viewers get.
- D875: a dismissed line can be shared by two wallets in one browser; once dismissed it never comes back; the 1.5
  second wait; closing the window shows it again; the softer words for an automatic Google link; the notice email's
  words.
- D876: Copy's name for screen readers, and "Couldn’t copy. …", shown only when copying fails.
- D877: which values are in the code font; the check mark in plain colour beside a red box; the capitalised fee and
  the wording for a network Journear doesn't know.
- D878: the line under a guarded button for touch and keyboard users, the Enter wait and "isn’t in front"; its first
  guess and timings; the same line on Share email, the export screens and Passport Home; what screen readers hear.
- D879: staff sentences shown only in rarer states ("gas prices", "gas price limit", "a little ETH for gas"), the
  audit log's labels, and "NEAR relay: a billing record is late".
- D881: the screens after a Remove or Cancel that fails or can't be checked, the window's title following each
  screen, and the SDK's sentence for a sign-in waiting to be linked ("This sign-in is waiting to be linked to a
  wallet, so it can’t open one yet. …"); the demo's own sentences are D889's.
- D884: "Sponsored by the app." when there is no name; the NEAR rows and the details' headings; the two "None of your
  …" lines; a Stellar fee paid by another account; the demo's and stamps site's own texts; a list between two boxes
  with no line. Proposed, not built: after "None of your ETH is used." the warning "It may still use tokens you've
  already let this program use."
- D885: no code check at approval time; one reading per contract, not per app; the 30 Tgas limit; Own fare only as
  the user's own transaction; unusual notes falling back to the usual screen; the signature checked in the window;
  which commit each demo deploy was built from (not known).
- D886: the network note for a live app, raw signing and typed data, and the amber box before a NEAR message.
- D865: the partner page's message after choosing Remove, the question now asked in every app of the wallet (not
  only apps with email sign-in), and the re-check's fixes.
- D889 (also listed above), the stamps site: proposed, not built: "Free for you: the network fee is paid for you, so
  you need no NEAR." and "Free: the network fee was paid for you", so it doesn't name a second payer beside
  "Sponsored by Stamp Trail".
- D892, partner labels: the text rules' details, the limits and the reason codes, and the changes after its review;
  the single meaning of "checked by Journear" (proposed: Journear itself confirmed the one fact it is attached to,
  never that a request is safe); whether to allow one token transfer inside a Soroban call later (open, not built).

Test tooling (nothing users see):
- D868, the anvil lane (EVM sponsorship tested on a real local node).
- D880 (4), the hand browser's own test runs in Chromium only.
- D882, the local stack's relayer alarm: items 2 and 4.

Earlier technical changes never shown on a screen (2026-11-17 and 2026-11-18):
- D834 and D836: the sponsorship settings' extra checks (made-up accounts only allowed locally, the tip and batch-size
  limits, the L1 fee counted in what is set aside).
- D840: a user's action may wait at most 5 minutes before it is cancelled.
- D847: the billing corrections N1 and N2, a gas-limit refusal not counted against the user, and the bill capped at
  the most the relayer could have paid.
- D851: the trusted network server required outside local stacks (its secret), and the changes after 2026-11-18.
- D854 to D863: the details and review amendments of the demo check-in, the vault's sponsored action, the session proof, CI on
  `next`, the approval window's wording (D858 to D860), the SDK's user messages, the link notice email, and the NEAR
  relay's billing records.
- D869: a reorg after a closed slot corrected to not charged, and the 7-day watch after a slot is closed.

Older, not part of this batch (each entry says what):
- D708: when auto-approved swaps are picked up, check whether anything compares a swap's minimum to a fair price.
- D711 and D713: two proposed partner console details (where a fresh sign-in returns to; one re-read after a change
  unlocks).
- D745 and D748: the hackathon write-up and what was submitted.
- D761: where a third chain shows up in text, and the NEAR key in "Move this wallet".
- D765 and D770 to D777: the details of moving every page, the consoles, the emails, the SDK's names, the demo, the
  sample partner site and the profile names onto the design system.
- D794 to D807: the stamps demo's details.
- From before 2026-11-10: D194, D198, D199, D206, D207, D219, D228, D236, D248, D290, D303, D325, D334, D344, D354,
  D363, D365, D380, D411 (a legal check for counsel), D425, D436, D444, D451, D501 and D502, and the build readings
  listed under "Proposed, not yet confirmed".

<!-- section -->
## Partner labels, piece 2 of 5: storage, the guarded change, the staff veto, the switches, delivery (branch `feat/partner-labels-storage`), 2026-11-23

From `next` @ e575d586; not merged, not deployed; migrations 0025 (API) and 0004 (console) applied nowhere. Nothing in a
deployed env changes: every proposal is refused and `GET /v1/app` carries nothing unless the manifest turns
`partnerLabels.enabled` on, which no checked-in manifest does (only the local e2e stack's lane runs with it on).

<!-- D894 -->
<!-- D895 -->
<!-- D896 -->
<!-- D897 -->
<!-- D898 -->
<!-- D899 -->
<!-- D900 -->
<!-- D901 -->
<!-- section -->
## The line under a partner's words, more app-name words, one NEAR operator on testnet (branch `feat/labels-line-names-provider-rule`), 2026-11-24

From `next` @ 65209713; not merged, not deployed. No manifest turns `partnerLabels.enabled` on; `envs/sandbox-dev.json`
is unchanged.

<!-- D903 -->
<!-- section -->
## Cancelling a waiting sign-in inside Passport Home (branch `feat/home-cancel-waiting-sign-in`), 2026-11-24

From `next` @ 65209713, with `next` @ 52d34b41 (D901, D903) merged in; not merged, not deployed, no migration applied
anywhere. Numbered D902 when it was built; it sits after D903, which reached `next` first.

<!-- D902 -->
<!-- section -->
## Developers read "gas sponsorship" too; the brand's motion stands still for reduced motion (branch `feat/dev-wording-reduced-motion`), 2026-11-24

From `next` @ 663520d0; not merged, not deployed.

<!-- D905 -->
<!-- section -->
## Who runs the pinned CKD key's sources, one display-safety module (branch `feat/key-source-operators-text-safety`), 2026-11-24

From `next` @ 663520d0, with `next` @ f8c5c51d (D905) merged in; not merged, not deployed. No `envs/` value changes;
every committed env validates as it is. Numbered D904 when it was built; it sits after D905, which reached `next` first.

<!-- D904 -->
<!-- section -->
## The Tech Lead's "confirm all" for D901 to D905; loading spinners pulse under reduced motion (branch `chore/confirmations-pulse`), 2026-11-24

From `next` @ 7ecaae60; not merged, not deployed. No `envs/` value, route, key, field or user-facing text changes.

<!-- D906 -->
<!-- section -->
## Journear Passport inside Sodax's SDK, switched on from Sodax's partner portal (branch `docs/sodax-sdk-integration`), 2026-11-24

Investigated on `docs/sodax-sdk-integration` (from `next`), docs only: no product code changed, nothing deployed. Number
note: D907 and D908 are taken by `feat/payment-account-name`; D909 is the next free number after both. Current state
and plan: `docs/sodax-sdk-integration.md`.

Context: the aim of the investigation is our SDK inside Sodax's SDK, so that a Sodax partner switches Journear
Passport on from Sodax's partner portal. That aim is what was investigated, not a decision.

<!-- D909 -->
<!-- section -->
## A payment's account name in the partner's sentence (branch `feat/payment-account-name`), 2026-11-24

From `next` @ 7ecaae60, with `next` @ adc40e36 (D906) and 9750f25f (D909) merged in; not merged, not deployed. Numbered D907 and D908 when they were built; they sit after D909, which reached `next` first.

<!-- D907 -->
<!-- D908 -->
<!-- section -->
## "The Tech Lead", not "the founder", 2026-11-24

Branch `docs/tech-lead-wording`, from `next`; docs only, not deployed. Not numbered: a wording correction, not a
decision. Source: conversation, 2026-11-24 ("don't refer me as the founder, I'm just the Tech Lead"). Entries and notes
that named "the founder" as the person who decided, confirmed, asked for, reviewed or hand-tested something now say
"the Tech Lead", here and in the other docs and code comments that used the word that way. Who decided what, the dates
and the quoted words are unchanged, and entries that already said "the user" stay as written. "Founders" ("a founder",
"both founders") in the governance and incident documents (`docs/governance-spec.md`, `docs/playbooks.md`,
`packages/playbooks`, the watchdog's alert recipients, the mainnet council) still names the role that holds the owner
and council keys and receives the alerts. Since branch `docs/readiness-owner-column`, the Owner column of
`docs/mainnet-readiness.md` tells the two apart row by row: "Tech Lead" for technical and operational work, "founder"
for business-owner matters (legal, contracts, the company, the brand, owner and council keys).

<!-- section -->
## The partner platform: the Tech Lead's answers of 2026-11-24 (branch `docs/partner-platform-spec`)

From `next` @ 6f51a033; docs only, not merged, not built, not deployed. Numbered D913: parallel branches may take D910
to D912. Revised after PR 139's security review (same day).

<!-- D913 -->
<!-- section -->
## The approval window names all of Sodax's EVM chains (branch `feat/name-sodax-evm-chains`), 2026-11-24

From `next` @ 9a0e8df7; not merged, not deployed. D910 was the next free number (no open pull request or remote branch
held it) when it was built; it sits after D913, which reached `next` first.

<!-- D910 -->
<!-- section -->
## The shared-wallet line (branch `feat/shared-wallet-line`), 2026-11-24

From `next` @ 9a0e8df7, with `next` @ 6f51a033, 29d6e88f and 0b99ec12 merged in; not merged, not deployed. Numbered D912 when it
was built (D910 and D911 are taken by branches open beside it); it sits after D913 and D910, which reached `next` first.

<!-- D912 -->
<!-- section -->
## The partner platform: the Tech Lead's answers of 2026-11-25 (branch `docs/platform-answers`)

From `next` @ 0b99ec12; docs only, not merged, not built, not deployed. Numbered D914: D912 is held by an open pull
request, D915 and D916 by two branches being built at the same time. Revised the same day with the Tech Lead's rule on
platform keys, their answer on the fresh sign-in, and PR 142's review.

<!-- D914 -->
<!-- section -->
## Shared-scope rules in code (branch `feat/shared-scope-rules`), 2026-11-25

From `next` @ 0b99ec12, with `next` @ 57e30825 merged in after PR 145's review; not merged, not deployed. Piece P0 of
`partner-platform-spec.md` (finding H3). D915 is the number the caller assigned for this piece; it sits between D914
and D917, in number order.

<!-- D915 -->
<!-- section -->
## The `platform` actor: the ledger rebuilt with its kinds as triggers (branch `feat/platform-actor`), 2026-11-25

From `next` @ 0b99ec12; not merged, not deployed, migration applied nowhere. Piece P1 of `docs/partner-platform-spec.md`
(its A7, finding M9). D916 was given to this piece when it was started; P0, built at the same time, holds migration 0026.

<!-- D916 -->
<!-- section -->
## The Tech Lead's confirmations of 2026-11-25; four eyes for staff proposals on a shared scope (branch `docs/confirmations-1125`)

From `next` @ b3783b46; docs only, not merged, not built, not deployed. Numbered D917: D915 and D916 are held by
branches being built at the same time. A dated note sits under each entry it confirms (D906, D907, D908 and its "After
PR 135's review" list, D910, D914); D912 is recorded on its own branch.

<!-- D917 -->
<!-- section -->
## Platform keys: the credential's life cycle and records (branch `feat/platform-keys`), 2026-11-25

From `next` @ e59e9c64; not merged, not deployed, migrations applied nowhere. Piece P2 of
`docs/partner-platform-spec.md` (A3, A5, A6, A7; findings M5 and L6; the Tech Lead's rules of 2026-11-25, D914 and
D917). D918 is the number the caller assigned; API migration 0028 and console migration 0005 (0030 is held by piece P6).

<!-- D918 -->
<!-- section -->
## Per-app User IDs on a shared scope (branch `feat/app-user-ids`), 2026-11-25

From `next` @ e59e9c64; not merged, not deployed, migration applied nowhere. Piece P6 of `partner-platform-spec.md`
(findings M8, L10, L12). D919 is the number the caller assigned for this piece; API migration 0030, as assigned (0028
and 0029 are piece P2's, built at the same time; 0030 doesn't depend on them).

<!-- D919 -->
<!-- D920 -->
<!-- D921 -->
<!-- D922 -->
<!-- section -->
## Sodax follow-ups: the naming clash, the Stellar change for Sodax's kit, the add-on example, the widget in an iframe (branch `feat/sodax-followups`), 2026-11-25

From `next` @ ca37652b, with `next` @ 4776f6af merged in; not merged, not deployed. D923 is the number the caller
assigned. Three follow-ups to a survey of Sodax's public source (`gosodax/sodax-sdks`, read at `7c1ff2e`, tags
`@sdks@2.3.0` and `@sdks@2.4.0-rc.1`); `docs/sodax-sdk-integration.md` sections 1, 2, 6 and 10 to 12 have the detail.

<!-- D923 -->
<!-- section -->
## Deploy readiness: what preparing the December deploy found, and the fixes (branch `fix/deploy-readiness`), 2026-11-25

From `next` @ `ca37652b` (with `4776f6af`, PR 148, merged in), not merged, not deployed. The deploy preparation (a read of `git diff origin/develop...origin/next`
and the runbooks, and `verify --full` on `ca37652b`; nothing run against Cloudflare, Neon or NEAR) found what follows;
this branch fixes it. The deploy list it produced is kept outside the repository.

<!-- D924 -->
<!-- section -->
## Linking one person across a network's apps (branch `feat/app-user-linking`), 2026-11-25

From `next` @ 4776f6af (`next` @ 2545dee2 and a6ccd7e3 merged in); not merged, not deployed; no migration at first, then after PR 153's review two index migrations, API 0031 and console 0006. Piece P7 of `partner-platform-spec.md` (B6, findings
L9 and N7). D925 is the number the caller assigned for this piece.

<!-- D925 -->
<!-- section -->
## Sodax: the Tech Lead's answers to D923 (branch `docs/sodax-decisions`), 2026-11-25

From `next` @ 287ec88e; not merged, docs only. D926 is the number the caller assigned (D925 is another branch's).

<!-- D926 -->
<!-- section -->
## The platform API's request authentication and admission (branch `feat/platform-auth`), 2026-11-25

From `next` @ 2d309362, `origin/next` @ 75c5de42 merged in; not merged, not deployed, migration applied nowhere. Piece
P3 of `docs/partner-platform-spec.md` (A3 "The request", A5, A7, A8; findings M2, M3, M4, L1, L2, L5, L8). D927 is the
number the caller assigned; API migration 0032 (0031 is piece P7's).

<!-- D927 -->
<!-- section -->
## The Tech Lead's confirmations of 2026-11-25/26 for PRs 143, 145, 148, 149, 150 and 153; the Sodax fork's follow-ups (branch `docs/confirmations-1126`)

From `next` @ 75c5de42; docs only, not merged, not built, not deployed. Numbered D928: D927 is held by another branch.
A dated note sits under each entry it confirms (D914, D915, D916, D918, D919, D922, D925) and under D926.

<!-- D928 -->
<!-- section -->
## The platform API's app operations (branch `feat/platform-ops`), 2026-11-25

From `next` @ bcb121bd; not merged, not deployed, migration applied nowhere. Piece P4 of `partner-platform-spec.md`
(findings H1, H2, L3, L4, L15, L16, M7). D929 is the number the caller assigned; API migration 0033.

<!-- D929 -->
<!-- section -->
## The partner platform's screens (branch `feat/platform-screens`), 2026-11-25

From `next` @ 62daa39a; not merged, not deployed, no migration. Piece P5 of `partner-platform-spec.md` (A11; findings
L7, L14 and H3's warning), with the residual of P4 (D929's found (g): the platform proposal's email). D930 is the
number the caller assigned.

<!-- D930 -->
<!-- section -->
## The owner's confirmation of web addresses, and four eyes on staff ones on a shared wallet (branch `feat/owner-confirmation`), 2026-11-25

From `feat/platform-screens` @ fed39677 (PR 158, not yet in `next`); not merged, not deployed, migrations applied
nowhere. Piece P10 of `partner-platform-spec.md` (A15, A7, A11; the Tech Lead's D914 and D917; what D929 and D930 left
for it). D931 is the number the caller assigned; API migration 0034 and console migration 0007.

<!-- D931 -->
<!-- section -->
## The network's guide to the platform API (branch `docs/platform-guide`), 2026-11-26

From `feat/owner-confirmation` @ c0822331 (PR 159, which contains PR 158; neither in `next` yet); docs and one test,
no behaviour change, not merged, nothing deployed. Piece P8 of `partner-platform-spec.md`. D932 is the number the
caller assigned.

<!-- D932 -->
<!-- section -->
## A network's widget inside a partner's page: the partner's page in our windows (P11) and the widget's address only as a frame (P12) (branch `feat/widget-frames`), 2026-11-26

From `next` @ `96fb0ec7` (with PR 160 merged in at `bd7917f1`), not merged, not deployed. D934 is the number the
caller assigned (D933 is unused, D935 another branch's).

<!-- D934 -->
<!-- section -->
## Kill switches no other organisation can block (branch `fix/kill-switch-limits`), 2026-11-26

From `next` @ 96fb0ec7, merged with `next` @ bd7917f1 (PR 160) and @ 8e9cfe9a (PR 162, D934); not merged, not
deployed, no migration. The Tech Lead's decision 10 of 2026-11-26: "stopping a publishable key must not be blockable by
the shared breaker". D933 is unused and D934 is PR 162's, so this is D935.

<!-- D935 -->
<!-- D936 -->
<!-- D937 -->
<!-- D938 -->
<!-- D939 -->
<!-- section -->
## The first sandbox-dev deploy after the freeze, recorded; four small fixes found on the day (branch `chore/post-deploy-1201`), 2026-12-01

<!-- D940 -->
<!-- section -->
## A new NEAR account's first gasless request in one click (branch `fix/near-first-send`), 2026-12-01

<!-- D941 -->
<!-- section -->
## `pnpm verify` faster on the same checks (branch `chore/verify-speed`), 2026-12-01

<!-- D942 -->
<!-- section -->
## The platform API's per-IP flood limit (branch `feat/platform-ip-limit`), 2026-12-01

<!-- D943 -->
<!-- section -->
## Four chance test failures after D942, fixed at their cause (branch `fix/flaky-tests-1201`), 2026-12-01

<!-- D944 -->
<!-- section -->
## The network's guide after the 2026-12-01 deploy (branch `fix/flaky-tests-1201`), 2026-12-02

<!-- D945 -->
<!-- section -->
## The consoles' text one step larger; the staff Users screen lists everyone on opening (branch `feat/console-legibility-users-list`), 2026-12-02

<!-- D946 -->
<!-- D947 -->
<!-- section -->
## The partner console's router moved to React Router 7 for two new advisories (branch `fix/console-react-router-advisories`), 2026-12-02

<!-- D948 -->
<!-- section -->
## An EVM disconnect signs the user out, as on Stellar (branch `feat/evm-disconnect-signs-out`), 2026-12-02

<!-- D949 -->
<!-- section -->
## The second sandbox-dev deploy after the freeze, recorded (branch `chore/deploy-record-1202`), 2026-12-02

<!-- D950 -->
<!-- section -->
## The staff portal's user-directory limit: a 5-minute limit that blocks, a daily count that only alerts (branch `feat/staff-directory-rate-limit`), 2026-12-02

<!-- D951 -->
<!-- section -->
## The partner console's address ids checked, every API path encoded (branch `fix/console-param-ids`), 2026-12-02

<!-- D952 -->
<!-- section -->
## Four more chance test failures, fixed at their cause (branch `fix/flaky-tests-1202`), 2026-12-02

<!-- D953 -->
<!-- D954 -->
<!-- D955 -->
<!-- section -->
## The remaining chance test failures of 2026-12-02, fixed at their cause (branch `fix/flaky-tests-1203`), 2026-12-03

<!-- D956 -->
<!-- section -->
## A roadmap doc (branch `docs/roadmap`), 2026-12-03

<!-- D957 -->
<!-- section -->
## One command for an env's Worker deploys (branch `feat/deploy-env-script`), 2026-12-03

<!-- D958 -->
<!-- section -->
## The external audit's plan (branch `docs/audit-decisions`), 2026-12-03

<!-- D959 -->
<!-- D960 -->
<!-- section -->
## The member's link notice in plain words (branch `feat/link-notice-wording`), 2026-12-03

From `next` @ `06ad22b0`; not merged, not deployed.

<!-- D961 -->
<!-- D962 -->
<!-- section -->
## Gas sponsorship parked, passkey answers, the audit before the address freeze, and a deploy caught up in the docs (branch `docs/catchup-1204`), 2026-12-04

From `next` @ `437a6ecf`; docs and one test, not merged.

<!-- D963 -->
<!-- D964 -->
<!-- D965 -->
<!-- section -->
## The passkey spec's 14 decisions answered (branch `docs/d966-passkey-decisions`), 2026-12-04

<!-- D966 -->
<!-- section -->
## Instant sign-in (branch `docs/instant-signin-spec`), 2026-12-04

<!-- D967 -->
<!-- section -->
## The CKD domain for mainnet and sandbox-dev (branch `docs/d968-ckd-domain`), 2026-12-04

From `next` @ `afaff4a7`; docs only, not merged.

<!-- D968 -->
<!-- section -->
## The identity point refused as an app key on chain (branch `fix/refuse-identity-app-key`), 2026-12-04

From `next` @ `afaff4a7`, merged with `next` @ `1781edae`; not merged, not deployed.

<!-- D969 -->
<!-- section -->
## Passport Home's address change: its cost, the address-shape rule's reach, where a mismatch is reported (branch `docs/d968-ckd-domain`), 2026-12-04

From `next` @ `afaff4a7`; docs only, not merged.

<!-- D970 -->
<!-- section -->
## The stored last-use time (branch `feat/share-last-use`), 2026-12-04

From `next` @ `1781edae` (with PR 200); not merged, not deployed. The follow-up D967 item 3 decided (D610 reopened).

<!-- D971 -->
<!-- section -->
## Passkey sign-in, the server piece's first part (branch `feat/passkey-server`), 2026-12-07

From `next` @ `9abc0486`; not merged, not deployed.

<!-- D972 -->
<!-- D973 -->
<!-- D974 -->
<!-- section -->
## Two serde_json advisories triaged until the fixed release is 7 days old (branch `fix/serde-json-advisories`), 2026-12-08

<!-- D975 -->
<!-- D976 -->
<!-- section -->
## sandbox-dev's second NEAR provider: dRPC instead of NEAR's public endpoint (branch `fix/sandbox-dev-drpc-fallback`), 2026-12-08

From `next` @ `56e9aed2`; not merged, not deployed.
- 2026-12-09, **the Tech Lead approved phase 3's wording and screens** ("you allow preview: OK") as built at
  `9ac8231e`, and, asked separately, the change of the live exact card from "through Permit2" to "through a shared
  permission service (Permit2)" ("yes"). PR 270 merges into `next` with the preview still switched off in every env
  manifest. Still owed before any switch-on: a person runs the probe against the real providers and pins Permit2's
  code hash per chain (operations.md). Address impact: none.
- 2026-12-09, **after PR 270's standard verify failed** (at `80d13c57`: the preview spec's first-screen check for
  allowances sprayed on 18 worthless tokens; "Network fee" half below the 420 × 680 popup). Cause, not chance: with 2
  such allowances in view the count line ("And 16 more for tokens you don’t have, under “More details”.") was exactly
  the card's width (362 px at 13 px), so whether it wrapped (subpixel text layout) decided whether the fee row was
  on the first screen: 9 px to spare on one line, 10 px short on two. It passed on the branch by chance and failed
  in verify and in 3 of 4 runs by hand. Fixed in the layout: **1** such allowance in view, not the review's 2 (the
  rest counted and all of them in the folded details, as before); the fee row now ends at 646 px with the count line
  wrapped, 34 px to spare, and the e2e spec also checks at 403 px wide (a classic 17 px scrollbar, as on Windows),
  after the fonts load. The screen `p3-6` changes (one row fewer; the count says 17): it was in the set approved at
  `9ac8231e`, so it goes back to the Tech Lead. Address impact: none.
- 2026-12-09, **the Tech Lead on screen `p3-6` (1 row, then "And 17 more …")**, verbatim: "I feel that the text 'And 17
  more ...' etc doesn't clearly communicate that the user will be approving for more than 1 token, the user may glance
  pass and think it's just for 1 token, I'm thinking the token / graphical / layout itself should also indicate more
  visually rather than just text". Asked for (main session's brief): the group's title carries the whole group's count
  as a small pill whenever "You allow" holds more than one permission; the folded allowances become one summary row
  that looks like many (overlapping discs, "N unlisted tokens", the strongest permission among them) and is a real
  button that opens "More details" at their card; the same idea for "You get" when arrivals are folded. Two variants
  for the Tech Lead to choose from: V1 (count pill and summary row only) and V2 (one sample row before the summary
  row); V1 built as the default behind one constant. Rules that stand: the window's facts on the first screen (420 and
  403 px wide), each address written out once (D859), the count in screen-reader names, no reassuring words, the
  re-check untouched. Address impact: none.
- 2026-12-09, **built on `feat/evm-preview-p3`** (pending the Tech Lead's choice of variant and ok of the words):
  `FOLD_VARIANT` in `render-preview.ts`, V1 shipped. Two or more allowances on unlisted tokens the user doesn't have
  fold (no longer "past 1"); past 2 arrivals, the coin and listed tokens among the first 2 stay rows and the rest
  fold. The summary row's right side says "No limit" "on all of them" (not a row's "all of it, now or later": with it
  the name wrapped and the window's fee fell 5 px short of the margin at 403 px; each row in the folded details still
  says it). Up to 4 discs show each; past that three and "+N". Measured (room under the fee, 420 / 403 px): V1 45 /
  45 px with 18 allowances, 63 / 63 px with 15 arrivals; V2 1 / −22 px and 19 / 19 px: **V2 breaks the first-screen
  rule** for the 18 allowances. Recommendation: V1 (the count reads at a glance in the pill and the row; a sample row
  repeats what the row says and costs the room). Found: with a listed token's and a Permit2 permission in view besides
  the sprayed ones (p3-7), the fee is off the first screen in either variant, because those rows and their addresses
  always stay in view: a rule conflict for the Tech Lead, not caused by the fold. Address impact: none.
- 2026-12-09, **the Tech Lead approved V1, its words and the trade-off**, at `9cad24bf`: asked (1) is V1 with this
  wording ok, (2) is it ok for the network fee to fall below the first screen when several serious permissions are
  shown in full (p3-7), (3) does it now read as "many"; answered, verbatim: "for the three questions: ok for all".
  So: V1 stays the shipped variant; the first-screen rule for "Network fee" holds for the folded cases the spec
  measures and yields when rows that must stay in view (a listed token's, a Permit2, a collection's or a held
  token's permission, with their addresses) take the room. (Corrected later the same day: this line first said
  "'Your account' and 'Network' are unchanged"; in fact they sat in the facts with the fee and were below the first
  screen with it in p3-7, at 803–850 px of 680; fixed by the Tech Lead's decision below, option 2.) Not asked
  separately and left as built: "You get" shows its count pill only when arrivals fold. Address impact: none.
- 2026-12-09, **PR 270's review of the summary row** (at `9cad24bf`): pressing "See all" moved the page without
  restarting the Approve guard (L1): it now restarts it (`PreviewSlotContext.onJump`), with a unit test and an e2e.
  security.md's bounded-on-screen bullet now names the measured scenes and the accepted exception (L2). Measured for
  the Tech Lead: in p3-7 (no limit on USDC, one Permit2 permission, 6 folded) not only the fee but all three facts
  are below the first screen of 680 px: "Your account" at 803–822 px, "Network" 830–850, "Network fee" 858–877 at
  420 px wide (821–895 at 403 px). Address impact: none.
- 2026-12-09, **the Tech Lead chose option 2 for the account and the network** ("go with option 2"), asked to
  choose between (1) accepting "Your account" and "Network" below the first screen in mixed scenes and (2) moving
  them above the preview so they are always on the first screen and only the fee can fall below. Built on
  `feat/evm-preview-p3`: one compact block (`dl.jp-kv.facts.account-facts`) first in every approval window's
  `.request`, right under the app's header and before the title, every box, the card and the test run; the same words,
  values and row names; rows 2 px apart, no rule above it (the header's box is its edge), its rule below with 8 px on
  each side (an operation's rule spacing, not the window's 12). The fee stays in the facts after the request's lines; the full account stays in the details' "Your account" row with Copy (D859, D876).
  One block for every kind (`renderApproval`: EVM transactions, messages, typed data, NEAR, Stellar); a request naming
  no network shows the account alone. Measured (e2e, 420 × 680 and 403 px): the account at 101–121 px and the network
  at 123–142 px in every preview scene, 140–201 px in the worst padded case (a long app name and origin, the red box,
  19 permissions: the engine's cap is 20 tokens with the coin), and asserted fully in view in every window the
  approval-glance, approval-summary, approval-window-ui and approval-plain-shots specs open; the fee's room in the
  folded scenes 64 px (arrivals) and 46 px (18 allowances), 1 px more than before (63 and 45), and 45 and 27 px at
  403 px with the fallback font (the brand's font files blocked: `font-display: optional` skips them when they are
  late, as on a busy machine, and the red box then wraps one more line; with the first spacing, 12 px each side of
  the rule, that case fell to 18.9 px in a busy e2e run); in p3-7 the fee at 857–876 px, accepted. Screen-reader
  order follows: the account and network are read before the title. Pending the Tech Lead's look at the before/after screens before merge. Address impact: none.
- 2026-12-09, **the Tech Lead approved the new layout** (the account and network block under the app's header), shown
  the before/after screens of `9394fc29` (plain send, swap with preview, p3-6, p3-7, a message, a NEAR approval, the
  worst padded case) and told that screen readers now read the account and network before the title; answered,
  verbatim: "if the new layout you're referring is from the screenshots then yes ok to merge." No new words.
  Address impact: none.

<!-- D977 -->
<!-- section -->
## A recognised function on a contract Journear doesn't know reads as a claim (branch `fix/unknown-contract-warning`), 2026-12-08

<!-- D978 -->
<!-- D979 -->
<!-- D980 -->
<!-- D981 -->
<!-- D983 -->
<!-- D984 -->
<!-- section -->
## Instant sign-in, option B (branch `docs/instant-signin-b-design`), 2026-12-08

From `next` @ `bd5c7796`; docs only, not merged.

<!-- D982 -->
<!-- D985 -->
<!-- D986 -->
<!-- D987 -->
<!-- section -->
## Instant sign-in: three design calls confirmed, and spec corrections (branch `docs/instant-signin-decisions-1208`), 2026-12-08

From `next` @ `2833caf6`; docs only, not merged.

<!-- D988 -->
<!-- D989 -->
<!-- D990 -->
<!-- D991 -->
<!-- D992 -->
<!-- D994 -->
<!-- D995 -->
<!-- D996 -->
<!-- D997 -->
<!-- section -->
## Passkeys, the contract's verifier (piece 2; branch `feat/passkey-contract-p2`), 2026-12-09

From `next` @ `e8e075f7`. Two decisions of the Tech Lead recorded as given, and what was decided while building.
- 2026-12-10, **superseded by D1009 (quiet sign-in piece 3)**, branch `feat/quiet-signin-card` (not merged, not
  deployed): the card shows no address and offers nothing to copy. Deleted: `EARLY_COPY_WHEN_AGREE`, the copy
  controls, zone and hidden buttons, `copyText`, the three warning sentences on the failure and stop cards, the
  `copy_` reports from the vault, the stop on a moved path, the marks `hana-early:agreed` and `hana-early:card-copy`.
  **Kept for one release (D1009 decision 4):** a warning an older vault left owed (`copy|…`, at most 24 hours old) is
  still shown at a vault start, "If you copied an address just now, don’t use it.", until tapped, then deleted;
  nothing writes one. **The release after removes that reader** (`copy-warning.ts`, `showOwedCopyWarnings`) and
  deletes any entry left. The API still accepts `copy_` reports (an old tab can send one). `mainnet-readiness.md`
  7.19 is closed as no longer applying. Address impact: none.

<!-- D998 -->
<!-- D999 -->
<!-- D1000 -->
<!-- D1001 -->
<!-- D1002 -->
<!-- D1003 -->
<!-- D1004 -->
<!-- D1005 -->
<!-- D1006 -->
<!-- D1007 -->
<!-- D1008 -->
<!-- D1009 -->
<!-- D1010 -->
<!-- D1011 -->
<!-- D1012 -->
<!-- D1014 -->
