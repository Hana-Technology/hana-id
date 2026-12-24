# Architecture: how Hana ID works today

Current-state map of the whole system: components, flows, key derivation, data stores, environments and the relayer.

Last verified: one note per branch in `docs/verified/`; `pnpm docs:verified <file>` prints the newest.

Byte layouts and contract methods are in `docs/contract-interface.md`; this file links to it rather than repeating
them. The security model is `docs/security.md`, the decision log `docs/decisions.md`. Where a spec and the code
disagree, this file describes the code.

## Status of each part

Every part below is on `develop` unless the Where column names only a branch. sandbox-dev (testnet) is the only
deployed env; how each part was deployed is in `docs/operations.md`. **Since 2026-12-10's second deploy** every
Worker and site there runs `develop` @ `dc30cb6a32b9` (PR 324, tag `sandbox-dev-2026-12-10b`: everything merged into
`next` up to PR 321), with the API's D1 through migration 0047, the console's through 0007 and the Neon ledger through
0012. The signer is
**contract v5** (wallet fingerprints, D982; code hash `7VG1jN2vFCGijaaZVqEfRihXRRikDSRQW9aGTqWEjnSU`, state version 5,
upgraded 2026-12-09; no address changed). Layout v6 (passkeys, the 7-day session cap) is in this code but not on chain.
Switched off there: passkey sign-in (`PASSKEYS`; its brakes' tables are there), the platform API for every
organisation, the shared-wallet mark, partner labels, EVM gas sponsorship (no manifest block) and the EVM transaction
preview. A row or section below that still says "on `next`", "built, not deployed" or "not applied" from before that
deploy runs there now (instant sign-in's steps 1 to 4, D990 and D995; quiet sign-in's four pieces, D1009, with the
one-line card for SDK 0.6.0 and earlier; D1007 piece 1, D1011, D1010's marks and D1014 included), except those
switches, the 7-day sessions' switch (D1008, off), contract v6 and the parts only a branch holds. On 2026-12-10, before
that deploy, it was `develop` @ `9ac745177016` (PR 305, tag `sandbox-dev-2026-12-10`). From 2026-12-08 to
2026-12-10 it was, in turn, `develop` @ `11f0c8208473` (PR 229, with contract v4 rebuilt with the toolchain step and
D969, code hash `2Vv9ihzaKq1fWbP3isJgTtZJy8cJjUEg2PkVc7rUCKB3`), `9820ea49aa55`, `beba91b6a81b` (with the upgrade to
contract v5) and `f858999307e5`. From the afternoon of 2026-12-03 to 2026-12-08 it was `develop` @ `1a4d31f1ee65` (PR 191, D959, the
first `pnpm deploy:env`, D958), with contract v4 at `3tPsYzYPi9UqZ3QsoxGiaukSSDx8w2Krs1VS5ygAUyhh`. Before that, **as of 2026-11-12** every Worker and page there ran
`develop` 6ab570b1 (on 2026-11-10 it was 9b0ae580), the signer is **contract v4** (code hash `3tPsYzYPi9UqZ3QsoxGiaukSSDx8w2Krs1VS5ygAUyhh`, the Google and email
exit clients in force), and D1 migrations are applied through 0020 on the API and 0005 on the issuer; NEAR as a wallet
chain, its directory rows, the meta-transaction relay, the demo's NEAR card and the demo guestbook are live since
2026-11-12 (the NEAR row below); email login
batches 1–9, email sharing, the mainnet demo and Hana Home H1–H6 (server side and the vault) are live; Hana Home H7–H11
(the page at `{authOrigin}/home`, reached by its address only until H12 links it) are live from later deploys since
2026-11-10 (`docs/operations.md` "What sandbox-dev runs"); batch C as its rows below say. The versions and dates in the rest of this paragraph and in the rows below are those of each part's first
deploy. As of 2026-11-04: batch B and
governance (owned by the council DAO since 2026-10-30) run there, now as **contract v3** (state_version 3, upgraded
through the DAO with a delayed execute), with the API at `develop` f53d63e (version 9fe0343a: the claim allow-list on every route, D271, D274), the page
Workers (vault 0a9455d0, auth 9c068864: Google's `token_first` flow on, D270), the email issuer Worker (fa18b944: the user
directory, D269; dev-env limits, D340), the demo with email login and linking, and the identity token; D1 migrations 0006,
0009 and 0010 are applied to the API's D1, 0002 to the issuer's. Batch C1–C5 were merged and ran in the API then; C6–C15 followed (the batch C rows below). The watchdog runs with the email pins (redeployed 2026-11-03, version fd6d8b27).

| Part | Where | State |
|---|---|---|
| `contracts/hana-signer` (batch A, A.2) | `develop` | Deployed on sandbox-dev (`envs/sandbox-dev.json` `signer`); contract v2 since the governance migration, v3 since 2026-11-03, v4 since 2026-11-09 (the rows below); the toolchain step's build with D969 since 2026-12-08 (same v4 state) |
| `create_session_and_derive`, `key_index < 2^31` (batch B) | `develop` (merged 2026-10-29) | Deployed on sandbox-dev (contract upgraded 2026-10-29); ship gate passed (D76); gas measured in the sandbox with the mock MPC (`docs/contract-interface.md` "Gas of the email login calls"), not yet on testnet |
| `apps/api` batch A/A.2 endpoints, relayer, limits, cron | `develop` | Deployed on sandbox-dev (`apiUrl`) |
| `apps/api` `/v1/login` (incl. the export limit), login relay, origin rules, vault page, vault endpoints, migration 0003, vault cron, API-side policy validation (batch B) | `develop` | Deployed on sandbox-dev 2026-10-29 (migrations 0003 and 0004 applied, `VAULT_KEK` set) |
| Page Workers serving `vaultOrigin`/`authOrigin` (`apps/api/src/pages/`, `scripts/pages-wrangler.ts`) | `develop` | Deployed on sandbox-dev 2026-10-29 (both origins in `envs/sandbox-dev.json`) |
| `@hana-id/core` (layouts, CKD, derivation v1, signers, decoders, policies, verified contracts) | `develop` | In the deployed API and page Workers |
| `packages/env` `vaultOrigin`/`authOrigin`, `rpcFallback` | `develop` | In use (sandbox-dev's manifest sets all three; its `rpcFallback` is dRPC's `near-testnet.drpc.org` since D977, live since 2026-12-08) |
| `packages/env` `apiRpcFallbacks`, the API's RPC failover (`apps/api/src/near/rpc.ts`, D435) | `develop` (from `feat/api-near-rpc-fallback`) | Live on sandbox-dev (since D977, live since 2026-12-08: `near-testnet.drpc.org`, then `rpc.testnet.near.org`; D1082 replaces the latter with `api.zan.top/near-testnet` and `testnet-rpc.intea.rs`, not deployed yet) |
| `@hana-id/web`: vault, auth pages `/login`, `/login/callback`, `/approve`, `/export`, partner client `createHana` (EIP-1193, Stellar, SWK module) | `develop` (packaging from `feat/sdk-packaging`) | Deployed in sandbox-dev's page Workers; built as installable tarballs (`pnpm run pack:check`, D71); public npm under `@hana-id` from 0.10.2, published from the SDK tag (D1195, D1221); Apache-2.0, `core` BUSL-1.1 (D747) |
| `@hana-id/react` (`HanaProvider`, `useHana`, `useWallet`), `@hana-id/sodax` (Stellar and EVM wallet-provider adapters) | `develop` (packaging from `feat/sdk-packaging`) | Code done; tarballs and public npm as `@hana-id/web` |
| `@hana-id/sodax/solana` and `/sui` entry points, the Wallet Standard register helper, `@mysten/sui` as an optional peer (D1130, D1133, part 0 of the Solana and Sui providers) | `feat/sodax-solana-sui-entry-points` | Code done, not merged; the entries export only their chain ids until parts 1 to 4 |
| `registerSodaxSolanaWallet` in `@hana-id/sodax/solana`: Journear Passport in Solana wallet lists (Wallet Standard), devnet only, plain and token sends only (D1130, D1133, part 1 of the Solana and Sui providers) | `feat/sodax-solana-wallet` | Code done, not merged |
| `registerSodaxSuiWallet` in `@hana-id/sodax/sui`: Journear Passport in Sui wallet lists (Wallet Standard, Sodax's `@mysten/dapp-kit`), testnet only, plain and token sends only; `hana.sui.publicKey` (D1130, D1133, part 2 of the Solana and Sui providers) | `feat/sodax-sui-wallet` | Code done, not merged |
| `createSodaxSolanaProvider` and `createSodaxSuiProvider`: Sodax's `ISolanaWalletProvider` and `ISuiWalletProvider` for apps that call `@sodax/sdk` themselves, devnet and testnet only, plain and token sends only; core `compileSolanaMessage`, `solanaSignedBy`, `solanaTransactionId`, `suiTransactionSignedBy` (D1130, D1133, parts 3 and 4 of the Solana and Sui providers) | `feat/sodax-solsui-raw-providers` | Code done, not merged |
| `admin app:settings` | `develop` | Code done |
| `apps/smoke` | `develop` | `/` logs in through `@hana-id/web` (the vault); `/direct.html` signs in on the page itself through `POST /v1/login`, into wallets that exist only, with Google's implicit flow, `scope=openid` only (D271, D1231) |
| `apps/e2e` (Playwright: Chromium, WebKit, Firefox; local builds against the real API Worker; CI job: Chromium on a PR, all three after a merge, D857; CI disabled since 2026-11-05, D387, ready for the Tech Lead to switch on) | `develop` | Code done. Since D873 (on `develop` from 2026-12-01): the staff admin portal too, apps/admin's real Worker and SPA per browser in a worker thread of the stack, behind a stand-in for Cloudflare Access whose tokens the Worker's own Access check verifies, bound to the real `AdminRpc` (with the real EVM relayer on a chain the stack's controls drive), `StaffRpc`, the issuer's `DirectoryRpc` and a PGlite ledger over a loopback wire-protocol listener; a hand-test lane and `staff-demo` (`apps/e2e/README.md`). Since D880 (on `develop` from 2026-12-01): `hand-browser`, a headed Chromium with the suite's own Google stub and NEAR relay routes (shared modules the specs use too) for trying sign-ins, links and the NEAR sites by hand; test tooling only, no bundle changes |
| `apps/deploy-console` (D1086, D1094): a page on 127.0.0.1 for the person deploying (`pnpm deploy:console [env]`): where each testnet env landed, a running `deploy:all`/`deploy:env`, a standalone `deploy:prepare`/`deploy:migrate` and the contract upgrade's steps (linked by proposal and build, D1093) from their run records (`scripts/lib/run-record.ts`, `.secrets/<env>/runs/`), the contract's upgrade and council, the history; every read is a `scripts/lib` function the commands use (deploy-check, contract-upgrade, deploy-all's `contractState`). Phase 2's Deploy box (`src/deploy.ts`) runs `deployAll` itself with the Workers as `deploy:env --strict` (no terminal, so wrangler is never answered; a stop is finished in a terminal), behind same-origin JSON POSTs with tokens, a plan-bound answer and a lock. Its Release box's COOP check (`src/release.ts`) runs the COOP canary in the same slot (fixed argv, own process group, 5-minute limit) and notes a pass for a clean commit in `.secrets/<env>/coop-passed.json`; its SDK tag and tarballs (`src/sdk-release.ts`) tag the deployed develop commit `sdk-v<x>` after the deploy's checks and a fresh COOP pass on it (fixed push argv, never `--force`, origin's push URL checked) and build the four tarballs with `SHA256SUMS` and `PROVENANCE.json` from the tag in a temporary worktree (a staging folder renamed into place) into `~/Documents/hana-id-releases/sdk-<x>/`. Phase 3's Build and Check (`src/contract-run.ts`) run `contractPrepare` and `contractVerify` in the same slot, no key, nothing sent; its Propose, Approve and Execute (`runSigningStep`, on only with `--sign`, sandbox envs only through the console's own gate `src/sign-gate.ts`) run `contractPropose`, `contractApprove` and `contractExecute` asked for the transaction's code, one send per code, an unclear send checked by hash on both providers. The Release box's read-only panel (`src/release-panel.ts`) shows `origin/next` against `origin/develop`, the held PRs (GitHub label `hold`, D1187), the newest release PR's state and the recorded `verify --full` passes, through git reads and three fixed `gh` reads (host and repo pinned, a fork's PR skipped, refused while `GH_HOST`, `GH_REPO` or `GH_ENTERPRISE_TOKEN` is set); no Merge button | `feat/deploy-console-phase1`, `feat/deploy-console-phase2`, `feat/console-coop-check`, `feat/console-contract-build-check`, `feat/console-council-signing`, `feat/console-sdk-tag`, `feat/console-release-panel` | Built and tested; runs only on the operator's machine, not hosted (`docs/operations.md` "Simpler deploy": "Watching it", "Deploying from the console", "The COOP check", "The SDK tag and tarballs from the console", "Build and Check from the console", "Propose, Approve and Execute from the console", "The Release panel") |
| Developer dashboard, admin console, billing-grade usage (batch C; `docs/batch-c-spec.md`, `docs/batch-c-build-plan.md`) | `develop`: C1–C15 | C1 (manifest fields, the Neon ledger schema, `console-core`), C2 (`packages/oidc`), C3 (migration 0006, the gate on `app_keys` and `scopes`, the CLI on it), C4 (usage capture, `session_markers`) and C5 (below) merged. **Running on sandbox-dev** (2026-11-03): migrations 0006, 0009 and 0010 applied (after a rehearsal on a scratch D1; a Time Travel bookmark from before 0006 and an export backup are kept in `.secrets`), the API has the hot DB on (milestone M1, `docs/operations.md` "Hot DB migration 0006 and the new gate"). Since then C6–C15 are merged, with C8b; the console, console-auth, files and admin Workers run on sandbox-dev since M4 (2026-11-06), usage capture on (`docs/operations.md` "What sandbox-dev runs"). C16 (CLI completion) is deferred; C17 and what is left for production: `docs/mainnet-readiness.md` row 7.3 |
| Batch C5: the API's `ConsoleRpc` and `AdminRpc` entrypoints (CAS writes on `app_changes`, keys, settings, staff proposals, notice ack, cancel, expedite, the breaker and hot-DB budget) and drift detection | `develop` (from `feat/batch-c-5`) | Merged and in the sandbox-dev API; the console (C7) and admin (C8) Workers bind them there since M4 |
| Batch C6: member proposals (`ConsoleRpc.changeOrigins` / `proposeChange`, the API's own step-up check), `ConsoleRpc.ownerAction`, the owner-action precheck's nonce recompute, the safety budget and `owner_cap` events, the owner-pool allowance alert, the console sink scope in `deploy-contract` | `develop` (from `feat/batch-c-6-merge`) | Merged; in the sandbox-dev API, and the sink plan run there 2026-11-06 (sink `s3`, D416; milestone M3) |
| The wallet directory (D310–D317): the vault's signed wallet record after each login, `POST /v1/wallets/record`, hot-DB migration 0011 (`end_users`, `end_user_wallets`, `end_user_identities`), identities kept current after `/v1/login` and the link relays, `AdminRpc` / `ConsoleRpc` user reads, `admin user:*` with wallets | `develop` (from `feat/wallet-directory`; D346's ids and the record's session signature from `feat/user-id-identity-sub`) | Merged; in the sandbox-dev API and vault, 0011 applied there. Needs `USER_ID_KEY` (usage setup step 4) and `IDENTITY_SUB_KEY` (already set where identity tokens are) on the API. No UI: the staff Users screen is C8b (D275), the partner's C10 |
| Batch C7: the console Worker backend (`apps/console`: host dispatch, the security headers and CSRF, the two emailed-link confirms over the `API` → `ConsoleRpc` binding, `StaffRpc` for the admin Worker, invites and owner grants with acceptance's data path, the session model, the hourly cron; `CONSOLE_DB` migration 0002) | `develop` (from `feat/batch-c-7`) | Merged; on sandbox-dev since M4 (`hana-id-console-sandbox-dev`; the manifest's dashboard blocks and the setup in `docs/operations.md` "Partner console Worker"). C9 (below) turns the route on in the config; the admin Worker (C8, below) binds `StaffRpc` |
| Batch C8: the admin Worker (`apps/admin`: the Access JWT check on every `/api/*` with the staff list, host dispatch and the headers, the staff BFF and a plain SPA over `AdminRpc` and `StaffRpc`, `EmailSender` with Resend (SendGrid since D401), the blocking notices acked only after every send, the feed with cursors in `ops.state`, the on-chain watcher; `gen-wrangler` with the admin Hyperdrive binding) | `develop` (from `feat/batch-c-8`) | Merged; on sandbox-dev since M4 (`hana-id-admin-sandbox-dev`; milestone M4: Access, the admin's SendGrid key (D401), the link and email secrets, the admin Hyperdrive id; `docs/operations.md` "Admin Worker"). D278–D285 |
| Batch C8b: the admin console's Users screen (D275, confirmed 2026-11-05): the email issuer's `DirectoryRpc` (`apps/email-issuer/src/directory-rpc.ts`: no route, the issuer's own check of the admin application's Access JWT, the audit row in the read's D1 batch, the per-staff read limit on its `RateLimiter`, since D951 300 records, 30 look-ups and 5 broad searches in any 5 minutes with a daily alert), issuer migration 0003, the admin's `ISSUER` binding and `POST /api/users/search`, `/find`, `/get` with the wallet directory and the chain joined, the issuer's rows in the audit view, the limit's email (since D951 the issuer's own daily alert); `AdminRpc.appNames` | `develop` (from `feat/batch-c-8b`) | Merged; on sandbox-dev (the issuer's `DirectoryRpc` live with the admin Worker since M4; `docs/operations.md` "Users screen (C8b)"). D388–D392 |
| Batch C9: partner sign-in (the Google code flow with PKCE on console-auth, handoff codes, `__Host-` sessions, the membership rules and invite acceptance, `GET /api/me`, the read-only screens and SPA, the console route in the config) and the open-question-1 spike | `develop` (from `feat/batch-c-9`) | Merged; on sandbox-dev since M4 with console-auth (setup steps 5, 11, 12; `docs/operations.md` "Partner console Worker"); the spike: D295. Write paths: C10, merged |
| Batch C14: "Security & monitoring", the pending-upgrades page and the playbooks in the admin (`apps/admin/src/{watchdog,monitoring,monitoring-registry,playbooks,plain}.ts`, the SPA's `/security/monitoring`, `/security/upgrades`, `/security/playbooks`), `AdminRpc.governance` / `pendingUpgrades` and `ConsoleRpc.pendingUpgrades` over the `GET /v1/governance` snapshot, the release registry (`console-core` `CONTRACT_RELEASES`), the partner console's backend route (routed by C10, `feat/batch-c-10`), `watchdog.url`; the feed's silent first run (D344) | `develop` (from `feat/batch-c-14`) | Merged; on sandbox-dev with the admin Worker since M4 (`watchdog.url` set there, the `WATCHDOG_STATUS_TOKEN` admin secret; `docs/operations.md` "Admin Worker" → "Security & monitoring"). D330–D338 |
| Batch C11: the files Worker (`apps/files`: only `GET /logos/<app>/<sha256>.png` from R2, re-checked, sandboxed), the console's logo upload backend (`apps/console/src/logo.ts`: magic bytes, container and polyglot checks, the Images re-encode to a 256 × 256 PNG without metadata, `logo_objects`, `ConsoleRpc.setLogo`; routed behind the session by C10, `feat/batch-c-10`), `GET /v1/app` `logoUrl`, the logo beside the app's name on `/login`, `/login/email`, `/approve`, `/export` with `FILES_ORIGIN` in their `img-src` (D300–D308) | `develop` (from `feat/batch-c-11`) | Merged; the files Worker and its R2 buckets are on sandbox-dev since M4 (`hana-id-files-sandbox-dev`; `docs/operations.md` "Files Worker and logos"). Inert until a logo exists: an app without a logo gets exactly batch B's messages and policies |
| Governance contract (delayed issuer keys, watchdogs, pause, timelocked upgrades, DAO owner) | `develop` (from `feat/governance`) | Deployed on sandbox-dev 2026-10-30: migrated in place to v2 (same signer, same addresses), owned by the council DAO since 2026-10-30, one upgrade through the DAO (contract 0.1.1) (`docs/operations.md` "Governance migration (sandbox-dev)") |
| `apps/watchdog` (independent watchdog Worker, alerts, status endpoint for the admin portal) | `develop` (from `feat/governance`) | Deployed on sandbox-dev 2026-10-30 (forged-key and pause drills), redeployed 2026-11-02 with batch 5 (below); its pager (ntfy.sh) and heartbeat are set, Slack and email aren't (`docs/operations.md` "Watchdog service") |
| Governance API (delayed JWKS sync, `issuer_key_pending` / `paused` gate, `GET /v1/governance`) | `develop` (from `feat/governance`) | Deployed on sandbox-dev with the migration, 2026-10-30 (D1 migration 0005; `docs/operations.md` "Deploying the governance API") |
| Governance scripts (owner council, DAO-routed owner calls, timelocked upgrades, migration, `admin governance:status`) | `develop` (from `feat/governance`) | In use on sandbox-dev (`docs/operations.md` "Governance") |
| Partner identity token, build steps 1–4 (`docs/identity-token-spec.md`, D127): core layouts and ids, `POST /v1/identity/token`, JWKS and discovery, Worker-secret ES256 signer, migration 0008, `hana.getIdentityToken()`, `useIdentityToken()`, `scripts/identity-key.ts`, `examples/identity-verify` | `develop` (from `feat/identity-token-1`, `feat/identity-token-2`) | Deployed on sandbox-dev 2026-11-02 (active kid `17xAVaTf…`, standby offline; migration 0008; `docs/operations.md` "Identity token keys"). No `email` claim yet (steps 5–6); the watchdog pin check (step 8) is merged and deployed (below) |
| Identity token step 7, code only: the AWS KMS signer (`apps/api/src/identity/kms.ts`, selected by `IDENTITY_SIGNER`), the manifest's `aws-kms` signer, `identity-key kms-*` (D215–D219) | `develop` (from `feat/identity-token-7`) | Merged; tested against a fake KMS; no env uses it. The AWS account, keys, IAM, CloudTrail reconciliation and alarms are still to set up (`docs/operations.md` "Identity token keys on AWS KMS") |
| Partner identity token, build step 8: the watchdog's identity JWKS and discovery check against `watchdog.pinnedIdentityKeys` and `identityToken.iss` (critical, no pause), an outside probe from GitHub Actions with the same rules (`@hana-id/jwks/identity`), an identity key's thumbprint as an issuer kid on chain (critical), `identity-key` writing the pins, thumbprint pinning in the example verifier (D210–D214) | `develop` (from `feat/identity-token-8`) | Merged; the watchdog's identity checks deployed on sandbox-dev 2026-11-02 (version 67fe97cb; sandbox-dev's manifest pins its two keys); the probe runs once the workflow is on the default branch. Detection against an attacker who serves everyone the same JWKS, not prevention |
| Email login, contract v3 (self-issued email issuer with a signer policy, JWS JSON tokens, accounts and links, the hourly link counter (D200), `migrate` v2 → v3; `migrate_v1` removed) | `develop` (from `feat/email-login-1`, `feat/email-login-2`, `feat/link-cap`) | Code done, unit- and sandbox-tested (email login, links, the v2 → v3 upgrade through the DAO from sandbox-dev's v2 code, gas in `docs/contract-interface.md`); **deployed on sandbox-dev** (2026-11-03): `hana-id-signer-dev1.testnet` runs contract v3 (state_version 3), upgraded through the council DAO with a delayed execute; `get_config().unrecorded_wallets` is false (`accept_unrecorded_wallets`). The off-chain parts that call it (issuer, API, web) are the rows below |
| `@hana-id/email` (email normalization v1, the `e1.` `sub`, the Google-hosted rule, the pinned disposable-domain list; build-plan batch 3) | `develop` (from `feat/email-login-3`) | Code done, frozen vectors; imported by the email issuer |
| `apps/email-issuer` (build-plan batch 4: `start`/`resend`/`verify`/`google-match`, JWKS and discovery, staff client proofs, unlock and unsuppress, owner device tickets, the `Challenge` and `RateLimiter` objects, its D1, SendGrid and outbox senders, the Worker-secret signer and an unwired KMS adapter), manifest `emailIssuer`, `scripts/email-issuer.ts` | `develop` (from `feat/email-login-4`) | Code done and tested (miniflare, fake KMS, fake Google and chain); deployed on sandbox-dev 2026-11-03 (the next row). Batch 6: reached at its own URL (`emailIssuer.url`, D230), finds apps by `app_keys` (D233) |
| Email login, watchdog (batch 5): email pins and signer policy, the link alarms from `get_link_stats()` (D200), `unrecorded_wallets` (D190–D193) | `develop` (from `feat/email-login-5`) | Deployed on sandbox-dev 2026-11-02 (version b156e1b5, no new migration), while the contract was still v2. The manifest now has the email pins (`watchdog.pinnedIssuerKeys.email`: the issuer's active and standby kids): redeployed with the manifest's email pins 2026-11-03 (version fd6d8b27) |
| Email login, the email issuer (batch 4: `apps/email-issuer`, login codes by mail through SendGrid, D194) | `develop` (from `feat/email-login-4`) | Deployed on sandbox-dev 2026-11-03 with batch 8b (`hana-id-email-issuer-sandbox-dev.tingtc.workers.dev`), redeployed 2026-11-04 with the user directory and google-record (version b0cb9058, migration 0002 applied; again 2026-11-04 with the dev-env limits, D340, version fa18b944): its 5 secrets set, SendGrid sending from team@hanawallet.io for testnet. Its keys are on chain: active kid `v_H0YgrYDKczje-jsOa1eEdEWy9BECqRRCSp98pztsw`, standby `ziQVLEH8…` |
| Email login in the web, plain (batch 8a): the popup's method chooser and `/login/email` (address, code, resend, a different email, case B continues with Google, the device ticket on `authOrigin`), the vault's email-token check against the chain (`get_issuer_keys` / `get_self_issued("email")`, `scope_for_client("email", …)`), the `{scope}#email#{sub}#0` path and record check, `hana.login({method, emailHint})`, `loginProgress: email_code`, the new error codes; no linking | `develop` (from `feat/email-login-8a`) | Merged; live on sandbox-dev for the demo app (`hana-id-demo-sandbox-dev.tingtc.workers.dev`, the Smoke B app in scope `s2`, `login_methods` google,email; scope `s2`'s email client added with `admin scope:add-email-client`, D253) |
| The support pages (D866): `{authOrigin}/email/unlock` and `/email/confirm` (`packages/web/src/auth/support-page.ts`), behind the staff `admin/unlock` and `admin/unsuppress` mails; the issuer's `POST /v1/email/unlock` and the reworked `POST /v1/email/confirm`; the unlock grant active only after the press, for the exact address; the staff answers' `note` | `develop` (from `feat/email-support-pages`, through `next`) | Code done, unit- and e2e-tested in three browsers (`apps/e2e/tests/support-pages.spec.ts`); deployed on sandbox-dev 2026-12-01 (D940). Deploy order: the issuer, then the pages (`docs/operations.md` "Staff calls") |
| Email login in the web, linking (batches 7 and 8b): the path through `get_identity` (vault, export window), google-match before any chain call with Google's access token (since 2026-11-04 from `'token_first'`'s first request, D270; before that the second, silent `email` request, D254), the four cases' screens in the popup (the follow-up channel, D256), the vault's D133 checks before the linked CKD payload and D137's revoke-and-restart, case B only after the popup's email step (D139), link banners with Cancel and Remove, `hana.account()`, `linkChanged`, `hana.linkAccount()`, key export for email wallets (D246 lifted, D258); the issuer's case-B `verify` answers the address's `sub`; the API accepts the vault's relay writes and puts the issuer in the vault page's CSP | `develop` (from `feat/email-login-8b`) | Merged and live on sandbox-dev since 2026-11-03 (API version b215b589; page Workers deployed, auth version 548ec940, the vault's CSP listing both RPCs, fastnear and rpc.testnet.near.org, and the issuer; the demo). Tested in unit and Playwright (three browsers, `outbox` stub); steps: `docs/operations.md` "Turning linking on (batch 8b)" |
| Email login, API (batch 6): email tokens on `/v1/sessions` and `/v1/login` (`apps/api/src/email-token.ts`), the `create_session` proof of possession (D137) in the API, the vault's split path and the smoke page, `/v1/login`'s `linkJwt` precheck (D133), the link relays `/v1/link*` with share revocation, the email-login panics as errors, `GET /v1/app` `loginMethods`, D155's gas, migration 0010 (`apps.login_methods`, `email_usage`), the issuer on its own URL (D230) and its `app_keys` lookup (D233) | `develop` (from `feat/email-login-6`) | Merged; deployed on sandbox-dev 2026-11-03 with batch 8b (API version b215b589, hot DB on, `createProof` true, relayer keys rotated; migration 0010 applied; steps: `docs/operations.md` "Email login on sandbox-dev"). Apps stay Google-only (`login_methods` `'google'`) except the demo's Smoke B app in scope `s2` (google,email) |
| NEAR as a third wallet chain (`hana.near`, SDK 0.4.0, D720–D729), the wallet directory's NEAR rows (migration 0019, D755–D763), the meta-transaction relay (`POST /v1/near/activate` and `/v1/near/relay`, migration 0020, the relay account `near.relay.account`, D730–D739), the hosted demo's NEAR card (D750–D754), the demo guestbook `contracts/hana-guestbook` (`near.demoGuestbook`, D740–D744) | `develop` (PR 41 from `merge/near-all`; the guestbook PR 40) | Deployed on sandbox-dev 2026-11-12 at `develop` 6ab570b1: migrations 0019 and 0020 applied, the relay account with two relay keys and `NEAR_RELAY_KEYS`, `deploy-check` OK; the guestbook deployed and locked on 2026-11-12 (no access key). A new email-login user's account was created by the relay and wrote to the guestbook the same day with 0 NEAR (`docs/operations.md` "NEAR relay") |
| The Journear Passport stamps demo contract `contracts/hana-stamps` (`near.demoStamps`, in `near.relay.receivers`; six stamps checked on chain, the `signature` stamp's NEP-413 check, `deploy-stamps`; D794–D797); the site is `apps/stamps` (its own branches) | `develop` (from `feat/stamps-contract`) | Built and tested (unit, cross-language vector, near-workspaces sandbox, the relay's own code on near-sandbox); deployed and locked on sandbox-dev 2026-11-13 as `hana-id-stamps-dev1.testnet` (code hash `9pjHDkQQ5j37cU8kiVcnebh22788f6vAkS5JAY1pSNvA`, no access key; last checked on chain 2026-12-01, D885) (`docs/operations.md` "Hackathon demo stamps (NEAR)") |
| The passport stamps site (`apps/stamps`, the NEAR hackathon, D798–D802): a NEAR-only partner page on `@hana-id/web` (no EVM or Stellar), its own app, `/` and `/p/<account_id>`, six stamps collected on the stamps contract (`near.demoStamps`) through the relay (`activate`, a delegate action, `relay`), NEP-413 then the relay for Signature, `signTransaction` + `send_tx` for Own fare; its UI module `src/ui` (D803–D804) | `develop` (from `feat/stamps-site`) | Live on sandbox-dev since 2026-11-13 (the hackathon's site), redeployed with every piece on 2026-12-01 (D940) (`docs/operations.md` "Hosted stamps demo") |

## Components

| Component | Code | Runs on | Role |
|---|---|---|---|
| Partner page | partner's own | partner origin | Embeds the SDK; never sees keys or tokens |
| `@hana-id/web` client | `packages/web/src/client` | partner origin | Mounts the vault iframe, opens the login popup and (in the click, D99) the approval popup, exposes EIP-1193, Stellar signer, raw signer, SWK module. Announces the EIP-1193 provider through EIP-6963 with one page-lifetime announcement per environment (a random uuid in memory, and a provider forwarding to the `hana.ethereum` of the newest live client of that environment, else none), shared by every client of it in the page (D936) |
| `@hana-id/react`, `@hana-id/sodax` | `packages/react`, `packages/sodax` | partner origin | `HanaProvider`/`useHana`/`useWallet`/`useIdentityToken`; Sodax `IStellarWalletProvider`/`IEvmWalletProvider` adapters (the main entry). Two more entries, `@hana-id/sodax/solana` and `/sui` (D1130, D1133), so the main entry loads neither chain (`packages/sodax/test/entries.test.ts` pins each entry's module graph): their Wallet Standard chain ids (`solana:devnet`, `sui:testnet`); `/solana`'s `registerSodaxSolanaWallet` (`src/solana-wallet.ts`) lists Journear Passport in the page's Solana wallet lists and signs through `hana.solana` after core's own rule (`src/solana-sign.ts`), refusing every feature after `unregister`; `/sui`'s `registerSodaxSuiWallet` (`src/sui-wallet.ts`) does the same for the page's Sui wallet lists, building the app's transaction with its `@mysten/sui` against the partner's node (checked to be Sui testnet) and running core's own rule (`src/sui-sign.ts`) before `hana.sui`; `/solana`'s `createSodaxSolanaProvider` (`src/solana-provider.ts`) and `/sui`'s `createSodaxSuiProvider` (`src/sui-provider.ts`) are Sodax's direct providers over the same sign paths (Solana: Sodax's instructions compiled by core's `compileSolanaMessage`, the rule run before any RPC call or window, the signature checked with core's `solanaSignedBy`; Sui: the wallet entry's build-and-sign steps, `signSuiAppTransaction`, whose answer core's `suiTransactionSignedBy` checks to be exactly the built bytes signed by the user's key, then executed on the app's node), each node checked once to be the network's, 20 s per node call, `dispose()` refusing everything after it; `src/wallet-standard.ts` registers a wallet with every Wallet Standard app on the page (the `register-wallet` and `app-ready` window events, no library) and unregisters it from each (each app once); `src/sui-peer.ts` loads the app's `@mysten/sui` (an optional peer, `^2.23.2`; a 1.x or 3.x copy is refused) on first use, never at import, and `pnpm run pack:check` bundles the Sui entry with Vite and webpack without it; `packages/sodax/test/bundle-size.test.ts` bundles each entry with esbuild and fails if the main entry's own code grows more than 5 % past its baseline (9,947 B minified) or any entry carries a Solana or Sui library (the Sui entry's `@mysten/sui` only by `import()`; the numbers: `docs/sodax-sdk-integration.md` section 6) |
| Partner backend | partner's own (guide: `examples/identity-verify`) | partner servers | Verifies identity tokens against the API's JWKS with any JOSE library; never calls Hana |
| Vault | `packages/web/src/vault`; page HTML `apps/api/src/vault/page.ts` | hidden iframe on `vaultOrigin` | Holds the session key and PRK, computes nonces and paths, signs |
| Auth pages | `packages/web/src/auth` (styles: `auth.css`, which imports the brand's tokens, components and fonts, then `css/{base,sign-in,approval,export,home}.css`, written with tokens only; shared UI helpers `ui.ts` and `toast.ts`: `toaster`, `TOAST_MS` 5000, `TOAST_MAX` 3); page HTML from `packages/web/scripts/build-auth-pages.ts` (the popup shell's `PASSPORT_BADGE`, Home's `HOME_HEADER`) | popups / top-level windows on `authOrigin` | Login (the method chooser, Google, `/login/email`'s code step against the email issuer), approval, consent, key export, Passport Home; on the Journear Passport design system (D765). Exported for the pages and their tests: `key-reveal.ts`'s `EXPORT_STEPS`, `exportSteps`, `EXPORT_ACK`; `render-approval.ts`'s `amountHeadline()`; `home-email.ts`'s `checkedField`, `plausibleAddress`; `email-page.ts`'s `validAddress` |
| `@hana-id/core` | `packages/core` | everywhere (no DOM) | Layouts, CKD, derivation v1, signers, approval decoders, policy validator/matcher, ID-token check, message schemas; the passkey proof module (`src/passkey`, not in the root entry or the published build; inside the repository `@hana-id/core/passkey`, used by the API at `POST /v1/login` behind the `PASSKEYS` switch, which only sandbox-dev's manifest sets (D1068), D972: "Passkey proofs: core module") |
| API Worker | `apps/api/src/index.ts` | Cloudflare Workers (`apiUrl`) | Gate (key, origin, limits), verify-before-relay, relayer, vault shares, login relay, vault page HTML, crons; the identity token issuer (`src/identity/`: mint, JWKS, discovery; the signer behind `IdentitySigner`: a Worker-secret P-256 key on testnet, AWS KMS `Sign` on staging and mainnet, picked by `IDENTITY_SIGNER`); the `ConsoleRpc` and `AdminRpc` entrypoints (`src/rpc/`, `src/changes/`: the only writers of app config besides the CLI, no route); the email issuer's read-only `IssuerRpc` (`src/rpc/issuer.ts`, `src/issuer-apps.ts`: three app lookups, no route, D434); the wallet directory (`src/directory/`: the vault's wallet records, identities from its own chain reads, the RPC user reads; branch `feat/wallet-directory`) |
| Console Worker | `apps/console/src/index.ts` (`staff-rpc.ts`, `invites.ts`, `members.ts`, `grants.ts`, `cron.ts`; C9: `auth-flow.ts`, `auth-token.ts`, `auth-google.ts`, `auth-handler.ts`, `sign-in.ts`, `bff.ts`) | Cloudflare Workers (`console.origin`; the route on in the config from C9; on sandbox-dev since M4) | Runs first on every request (assets with `run_worker_first`): its own origin only, the console's CSP and headers on every response, CSRF on every non-GET; partner sign-in (C9: `/api/auth/*`, and the `AuthHandler` entrypoint for the auth origin's `/start` and `/callback`), `GET /api/me` and the read-only org views over `ConsoleRpc`; the emailed-link confirms (`POST /api/cancel` through the `API` → `ConsoleRpc` binding, `POST /api/owner-grants/cancel`); the `StaffRpc` entrypoint for the admin Worker (orgs, members, invites, owner grants, the audit feed); the hourly cron (invite expiry, matured owner grants, housekeeping purges, replaced logos) |
| Partner console SPA | `apps/console/web/` (React 18.3.1, React Router 7, Vite; built to `apps/console/dist`) | The console Worker's assets | Sign-in, invite and cancel pages; a sidebar frame; the org's apps; an app's overview (IDs, key, getting-started checklist) and sections (origins, keys, login and sessions, signing, branding, suspend) with the guarded changes; the fresh sign-in page; members and invites; the scope; users, usage, statements, pending upgrades and the audit (D297, D421). A dev-only preview with fake answers is `apps/console/preview` (never built or deployed) |
| console-auth Worker | `apps/console-auth/src/index.ts` | Cloudflare Workers (`console.authOrigin`, C9) | Forwards `GET /start` and `GET /callback` unchanged to the console's `AuthHandler` (service binding `CONSOLE`); everything else 404; no secret, D1 or Hyperdrive; the auth origin's no-script CSP and `no-store` on every answer |
| D1 `CONSOLE_DB` | `apps/console/migrations/` | Cloudflare D1, bound only by the console Worker | Orgs (`org_legacy` too), console users (Google `sub`, email for display), members, invites (sha256 of the link token, set only after the admin Worker's notice), owner grants, console sessions (sha256 of the cookie), auth flows, handoff codes, pending step-up actions, logo objects, the append-only `audit_log` (one row per request and action) |
| Admin Worker | `apps/admin/src/index.ts` (`access.ts`, `routes.ts`, `notices.ts`, `feed.ts`, `watcher.ts`, `email/`; SPA in `public/`) | Cloudflare Workers (`admin.origin` behind Cloudflare Access; on sandbox-dev since M4) | Runs first on every request: its own origin only, the admin CSP and headers; every `/api/*` needs a valid Access JWT of a listed staff email, then CSRF; the staff BFF over `API` → `AdminRpc` and `CONSOLE` → `StaffRpc` with the staff member as the actor; the 5-minute cron: blocking notices (`change_pending`, `member_invite`, `owner_grant`) acked only after every send is accepted, every run; the `NoticesNow` entrypoint (`notices-now.ts`, bound by the console alone) sends the notice of a web address an owner just added at once; the security feed (cursors in Neon `ops.state` through `USAGE_DB`, role `usage_admin`) and the on-chain watcher (`get_scope`, `ops.scope_snapshot`, `ops.scope_watch`), every run or, with `admin.opsEveryMinutes` 15 (testnet only, D872), only in the run at `:00`/`:15`/`:30`/`:45` (`neon.ts`); email only through SendGrid (`@hana-id/sendgrid`, its own Mail-Send-only key `EMAIL_API_KEY`, accepted only on `202`; no provider idempotency, so a per-isolate memo skips a message already accepted and a repeat is possible, a skip never; D401). From C14 (`feat/batch-c-14`): "Security & monitoring" over the watchdog's status endpoint (bearer server-side) and `AdminRpc.governance`, the pending-upgrades page, the playbooks bundled from `@hana-id/playbooks`. From C13 (`feat/batch-c-13`): the monthly retention job in the 15-minute trigger (`retention.ts`: the Neon functions, `AdminRpc.deletedApps` / `purgeDirectory` / `purgeAudit`, `StaffRpc.purgeAudit`), `retention_failed`, the Retention screen. The partner invite's HTML part is the shared designed layout (`@hana-id/brand/email`, D672); its other mails keep plain HTML (D674). No D1, no NEAR key |
| Files Worker | `apps/files/src/index.ts` (batch C11) | Cloudflare Workers (`files.origin`, D66) | Serves only `GET`/`HEAD /logos/<app id>/<sha256>.png` from the `LOGOS` R2 bucket, each object re-checked (PNG type and signature, ≤ 128 KiB, the sha256 its key names) with a `sandbox` CSP, `nosniff` and cross-origin CORP; reads only (`get`), no secret, D1 or cookie. The console writes the bucket: uploads re-encoded through the Images binding, replaced logos deleted by its hourly cron 30 days on Also serves the designed mails' logo (the Journear lockup, D765), `/brand/journear-mail-logo-<sha16>.png`, from bytes built into the Worker, with no log line and its invocation logs off (D685) |
| Page Workers | `apps/api/src/pages/` (`vault-worker.ts`, `auth-worker.ts`, `host.ts`) | one Cloudflare Worker per Hana origin (D66) | `vaultOrigin`: forwards `GET /vault` to the API Worker (service binding `API`), serves the vault bundle; `authOrigin`: the four auth pages with their CSP, and their assets. Nothing else; never a cookie (D70) |
| `RelayerKey` DO | `apps/api/src/relayer-key.ts` | one object per relayer access key | Serialises that key's nonces, signs and broadcasts |
| `RateLimiter` DO | `apps/api/src/rate-limiter.ts` | one object per subject (`ip:…`, `app:…`, `export:…`, `owner-actions:…`, `identity:global`, `identity-proof:<sessionPk>`, instant sign-in's `lookup-id:<identity key>` and `fingerprint-key:<sessionPk>`) | Fixed-window counters, global and exact; amount budgets (`spend`: the NEAR relay's and EVM sponsorship's day budgets) counted and settled in the window of the caller's time, which takes counts until 5 s after it ends on the object's clock (D956); owner-token and identity-proof single-use markers |
| Rate Limiting bindings | `apps/api/src/vault/limits.ts` (`VAULT_IP_LIMIT`, `VAULT_SHARE_LIMIT`, `VAULT_STATUS_IP_LIMIT`, `VAULT_STATUS_SHARE_LIMIT`), `apps/api/src/identity/limits.ts` (`IDENTITY_SESSION_LIMIT`), `apps/api/src/platform/ip-limit.ts` (`PLATFORM_IP_LIMIT`, `PLATFORM_REVOKE_IP_LIMIT`) | each Cloudflare location, no network hop | The vault's per-IP and per-share, the share-status read's per-IP and per-share (D690), the identity token's per-session and the platform API's per-IP (D943) flood limits, approximate (D95) |
| Email issuer Worker | `apps/email-issuer/src/index.ts` (`handlers.ts`) | Cloudflare Workers, its own Worker on Hana's main account, at `{emailIssuer.url}/v1/email/*`: its own `workers.dev` URL on sandbox-dev, the API's URL by a zone route in production, never through the API Worker (D230; deployed on sandbox-dev 2026-11-03, version d3dc7965) | Email codes (`start`, `resend`, `verify`), email tokens (JWS General JSON, RS256, nonces computed per purpose), `google-match` (automatic linking's four cases), the check that one person opens one wallet per scope (`src/one-wallet.ts`, D1230; the API calls it for every new wallet once its switch is not `off`, D1231; not deployed), JWKS and discovery, staff routes behind Access (client proofs, unlock and unsuppress, which mail the address, ticket revocation) and the mailed confirmation (`confirm`). Alone holds ISSUER_SIGNING_KEY, K_sub, K_code, K_rl and the SendGrid key, and keeps the user directory (each identity's verified address, for Hana staff, D269) in its own D1; reads the chain and, through the API's read-only `IssuerRpc` (service binding `API`, D434; no binding to the API's D1), its apps; writes neither. Its mails are text plus a designed HTML part from `@hana-id/brand/email` (D670): no link in a code mail, and one image, the logo served by the files Worker (D685) |
| `Challenge` DO (`EMAIL_CHALLENGE`) | `apps/email-issuer/src/challenge.ts` | one object per challenge, link ticket or support link (D866) | The code's HMAC, attempts, purpose and nonce, the address encrypted under the challengeId's client-held half (≤ 10 min, for resends); named by a hash of the id's public half; single use. A support link: its action, keys, staff ticket and the address under the token's key (24 h), then a tombstone without them for 7 days |
| Issuer `RateLimiter` DO | `apps/email-issuer/src/rate-limiter.ts` | one object per mailbox, recipient domain, IP subject or prefix, app, `global`, staff member | Exact limits; per mailbox: code mails per requester and overall, the device ticket's allowance, live challenges, wrong-code locks and the 18 + 4 + 3 ceiling, unlock grants and staff caps, each decision one atomic call; in `global` the budget's per-app shares (D198) |
| `LoginRelay` DO | `apps/api/src/login-relay.ts` | one object per `relayId` | Write-once, read-once slot for the encrypted Google token, 120 s |
| D1 `DB` | `apps/api/migrations/` | Cloudflare D1 | Scopes (one org and environment each), apps, publishable keys, origins (in force from `active_from`), plans, settings, guarded changes and the `app_changes` ledger, partner labels (entries, versions, the staff switches and their log; D894), session markers, vault shares, the server's record of auto-approve consents (`vault_consents`), identity token counts; the legacy `usage` counters (no longer written, batch C4) |
| Usage ledger | `apps/api/migrations-usage/`, `apps/api/src/usage/` | Neon Postgres (`aws-ap-southeast-2`, D73) through the optional Hyperdrive binding `USAGE_DB` (role `usage_writer`, which may only call `usage.record_event`, `usage.record_identity_tokens`, `usage.record_email_counts`, `usage.ensure_partitions` and the report functions, `usage.platform_report` among them) | One UsageEvent v1 per request past the gate, written after the response with one retry, fail open (a lost event is logged, never blocks or slows a request); the hourly copy of identity token counts per app and day (D220–D224) and of email login counts (`email_usage`, D233); and back the other way, the hourly per-app usage roll-up (D1132, `usage/rollup.ts`: `usage.platform_report`, migrations-usage 0014, into the hot DB's `app_usage_days`, in the same Neon window, with the pilot signatures counted from the hot DB's own `user_events` in the same D1 batch, D1158; built, deployed nowhere yet). Batch C12 (built, not merged): the owner's report, ledger and statement functions (`0006_reports.sql`), which the writer may also call for `ConsoleRpc.usage` / `statements` / `ledger`; the admin Worker (role `usage_admin`) settles each relayed event's gas at FINAL only for its own transaction (D321), checks the relayer nonces and the rejection rate daily, fetches the NEAR/USD rate and issues the frozen monthly statements (CSV, PDF, on-screen; D320–D329). Batch C13 (built, not merged): the retention functions (`0007_retention.sql`), which only the admin role may call, and the monthly job that applies D90 (D360). Neon's free plan (D872): the compute suspends after 5 idle minutes and the plan allows 100 compute-hours a month, so with `admin.opsEveryMinutes` 15 (testnet only, with `usage.neonPlan`) the admin's feed and watcher open the ledger only at `:00`/`:15`/`:30`/`:45`, the minute the 15-minute ledger run and the API's hourly work open it anyway, and a quarter hour that didn't run or failed is caught up once by the next 5-minute run (decided from the record the API keeps, `AdminRpc.neonAdminRun`, no Neon); with `usage.neonPlan` every ledger connection of both Workers is noted in the API's D1 (`neon_compute`; the admin's through `AdminRpc.neonWake`), the month's compute-hours are estimated from those wake-ups, `neon_compute_high` is raised at 70% and 90%, and the System status page reads the ledger's state from the crons' report (`neon_admin_runs`) without opening Neon |
| `hana-signer` | `contracts/hana-signer` | NEAR testnet, manifest `signer` | Issuers (Google RSA keys), scope registry, sessions, calls the MPC |
| NEAR MPC | external, manifest `mpc` | NEAR testnet MPC network | CKD (`request_app_private_key`, domain `ckdDomainId` = 2 on sandbox-dev: NEAR's older CKD domain, kept for now; mainnet is planned on domain 6, confirmed at the address freeze, D968) |
| Google OIDC | external | `accounts.google.com`, `www.googleapis.com` | Issues ID tokens whose `nonce` commits to the session |
| `packages/email` | `packages/email/src/` | email issuer (batch 4); Workers and browsers (Web Crypto, no Node API) | Email normalization v1 (UTS #46 via pinned `tr46`, characters newer than Unicode 15.0 refused, Gmail canonical form), `sub = "e1." ‖ b64url(HMAC-SHA256(K_sub, …))` with `K_sub` as an input, the Google-hosted rule, the pinned disposable-domain list; frozen at the address freeze by `vectors/email-v1.json`, tested in Node and workerd (D156–D159) |
| Watchdog Worker | `apps/watchdog/src/index.ts` | Cloudflare Workers on **its own account** (manifest `watchdog.cloudflare`, D86) | Every 5 min: Google's JWKS against the contract's pending and active issuer keys; cancels forged pending keys, deletes the updater keys that proposed one, pauses on a forged active key, confirms matches (D82); the email issuer's pending and active keys and signer policy against the manifest's pins (`watchdog.pinnedIssuerKeys.email`: cancels unpinned pending keys, pauses on an unpinned active key or a weaker policy, never confirms one, D190, D191), the contract's hourly link counts from `get_link_stats()` (an alarm threshold reached critical, half the total threshold a warning, a raise a critical governance change; alarms only, nothing is refused; D200); Hana's email JWKS against the pins (warning) and the partner identity token's JWKS and discovery document against `watchdog.pinnedIdentityKeys` and `identityToken.iss` (critical, never a pause, D210), read after the run is recorded and its lock released, guarded and size-capped; an identity key's thumbprint as an issuer kid on chain (critical, D212); `unrecorded_wallets` outside dev envs (critical, D193); alerts on governance changes and on the relayer's balance and pool-key allowances (read-only, D150); pages, Slack, email (D85); dead-man's switch; read-only `GET /status`, `/alerts`, `/actions` and `POST /alerts/:id/ack` for the admin portal (D83) |
| Watchdog D1 | `apps/watchdog/migrations/` | Cloudflare D1 on the watchdog's account | Seen kids, absences, runs and their checks, actions log, alerts, deliveries, acks |
| `packages/jwks` | `packages/jwks/src/index.ts` | API, watchdog, `packages/oidc` | JWKS parsing (`usableJwks`), RSA key comparison, RFC 7638 RSA thumbprints (`rsaThumbprint`, the watchdog's email pins) |
| `packages/oidc` | `packages/oidc/src/` | API (console and admin Workers in batch C); Workers (Web Crypto, no Node API) | Google ID-token checks moved out of the API: `verifyIdToken` (RS256, known `iss`, known `kid`, a finite `exp`, single-string `aud`; the identity-token refusal; the optional `email`, `email_verified`, `iat`, `hd`, `azp`, `amr`, `auth_time` returned when well typed, a wrong type dropped by default or refused with `optionalClaims: 'strict'`, the console's mode; the API ignores them), the isolate's Google JWKS cache (max-age 5 min..6 h, unknown-kid refetch ≤ 1/min, 10 s failure backoff, ≤ 6 h stale on fetch failure, 8 s timeout, 64 KiB cap) and `publishedKeys`; `AccessJwtVerifier` for the admin Worker's Cloudflare Access JWT (`type`, `iss`, `aud`, `exp`/`nbf`, non-empty `sub` and `email`; certs ≤ 10 min old, never stale; one per isolate); tested in Node and workerd (D201–D203) |
| `packages/playbooks` | `packages/playbooks/src/` | watchdog (playbook ids), admin portal (batch C), `docs/playbooks.md` | Recovery playbooks for every watchdog alert kind and incident (D126); the watchdog serves each alert kind's playbook id in `GET /status` and names it in every alert text |
| Scripts | `scripts/`, `apps/api/scripts/gen-wrangler.ts`, `apps/watchdog/scripts/` | operator's machine | Deploy contract and keys, JWKS one-off sync, CKD key fetch, `VAULT_KEK` init/rotate, admin CLI, watchdog config and secrets |

```
  partner origin                                   Google OIDC (accounts.google.com)
 ┌──────────────────────────────────┐                ▲ authorize      │ id_token in #fragment
 │ partner page + @hana-id/web      │                │ (scope=openid) ▼
 │   │ MessageChannel port          │   window.open ┌────────────────────────────────┐
 │   ▼                              │ ─────────────▶│ authOrigin: /login             │
 │ ┌──────────────────────────────┐ │  postMessage  │  /login/callback /approve      │
 │ │ vault iframe (vaultOrigin)   │◀┼──────────────▶│  /export                       │
 │ │ session key, PRK, signing    │ │ (origin+source└───────────────┬────────────────┘
 │ └──────┬──────────────┬────────┘ │  checked)                     │ POST /v1/login-relay (ciphertext)
 └────────┼──────────────┼──────────┘                               │ GET /v1/app
          │ HTTPS        │ get_session, tx status (NEAR RPC)        │
          │              │ Google JWKS (googleapis.com)             │
          ▼              ▼                                          ▼
 ┌─────────────────────────────────────────────────────────────────────────────┐
 │ API Worker (apiUrl; also renders GET {vaultOrigin}/vault)                   │
 │  /v1/app /v1/login /v1/login-relay /v1/vault/* /v1/sessions /v1/derive      │
 │  /v1/sessions/revoke /v1/owner-actions /v1/health        cron: 1 min        │
 │  DOs: RelayerKey (per key) · RateLimiter (per subject) · LoginRelay (per id)│
 │  D1: apps, app_origins, plans, vault_shares, issuer_key_missing, …          │
 │  USAGE_DB (Hyperdrive → Neon): usage events, after the response (optional)  │
 └──────────────┬──────────────────────────────────────────────────────────────┘
                │ signed function calls (relayer account keys) + views (NEAR RPC)
                ▼
 ┌──────────────────────────────┐  request_app_private_key   ┌───────────────────┐
 │ hana-signer (signer account) │ ─────────────────────────▶ │ NEAR MPC, CKD     │
 │ issuers · registry · sessions│ ◀─── {big_y, big_c} ────── │ domain 2          │
 └──────────────────────────────┘                            └───────────────────┘
```

Who talks to whom:

| From → to | Channel | What |
|---|---|---|
| Partner client → vault | `postMessage` hello, then a `MessageChannel` port (`packages/web/src/client/vault-connection.ts`) | Port methods (`hana_login`, `eth_signTransaction`, …) and events. Never key material. The vault says `connected` on the port once it has taken the hello (before storage and the unlock call), then `ready`; the SDK gives each frame 5 s to answer (5 s more while it is still loading), and a frame that has loaded 1.5 s after its `load` (the vault answers the hello in the same task, D427); a loaded frame that doesn't answer is replaced once; then it gives `ready` 20 s after `connected`, and on a failure removes the frame and reports `vault_unavailable` with `data.reason` (D262; `no_answer` also names the page's own origin in `data.origin`, D427) |
| Vault ↔ auth popups | `postMessage`, checked by `event.origin` and `event.source` (a popup the partner page opened reaches the vault as `opener.frames[v]`) | `hana:auth-params` (incl. `relayKey`, and `followKey` in a login that offers email), approval requests/results, `hana:approve-answered`, `hana:approve-confirms` (D1054) and `hana:approve-close`, export context |
| Partner client → approval popup | `window.open` only (it holds the WindowProxy; the popup takes no message from it) | — |
| Auth popup → Google | top-level navigation | Implicit flow. In an env with an email issuer (`'token_first'`, D270, in force): `response_type=token`, `scope=openid email`, `prompt=select_account` first, then a silent `response_type=id_token`, `scope=openid`, `prompt=none`, `login_hint=<sub>` (once more without `prompt=none` on a silent failure, D273; "Automatic linking" step 2). Otherwise (no issuer, a link task, a proof, the export window): `response_type=id_token`, `scope=openid`, `prompt=select_account` (or `login_hint` for a proof). Under the fallback `'second_request'` (D254): the openid login, then a silent `response_type=token`, `scope=email`, `prompt=none`, `login_hint=<sub>` in a login that offers email. Sign-in first on a returning browser (D1057; built, switched off: `SIGNIN_FIRST_FOR_RETURNING`): that same order under token_first, chosen per sign-in by a marker in the auth origin's `localStorage` ("Automatic linking" step 2) |
| `/login/callback` → Google tokeninfo | `fetch` `POST https://oauth2.googleapis.com/tokeninfo` (form body, no cookies; its CSP `connect-src` lists it in an env with an email issuer, in both the Worker's header and the built `<meta>` policy) | Under `'token_first'` (in force): the access token, for its client and `sub` (the login hint) |
| `/login/callback` → email issuer | `fetch`, `Origin: authOrigin`, no cookies, never awaited (`packages/web/src/auth/google-seen.ts`) | Under `'token_first'`, as soon as Google's access token arrives: `POST /v1/email/google-seen {accessToken}`, a head start for "one wallet per person", in every state of its switch. The answer is never read; lost, the login asks for the address itself. A Google sign-in being **added** to a wallet sends it only while that switch is on, because only then is Google asked for an access token there |
| `/login/callback`, `/login/email` → API | `POST /v1/login-relay`, the slot in `x-hana-relay-id` (`Origin: authOrigin`; D984: one URL, so the browser keeps its preflight; the API still answers `/v1/login-relay/:relayId` for pages built before) | AES-GCM ciphertext of the token; in a login that offers email also the access token and the answers to the vault's follow-up notices (follow-up slots) |
| Vault → API | `fetch`, `Origin: vaultOrigin`, `x-hana-key`, `x-hana-parent-origin` | `/v1/app`, relay read and (follow-up notices, batch 8b) relay write, `/v1/login`, `/v1/sessions/revoke`, `/v1/link*`, `/v1/vault/*`, `/v1/wallets/record` (after each login, in the background: "Wallet directory") |
| Vault → email issuer | `fetch`, `Origin: vaultOrigin`, no cookies | `POST /v1/email/google-match` (Google's ID and access tokens, the session commitment; batch 8b); under `'token_first'` in an app without email login `POST /v1/email/google-record` (the same tokens and commitment; the user directory only, D269) |
| Vault → NEAR RPC | JSON-RPC (manifest `rpc`; `rpcFallback` only when `rpc` errors or times out, one endpoint per answer: `packages/web/src/near-call.ts`; and both read separately to confirm any path that isn't the signed-in identity's own: `packages/web/src/path-check.ts`, D263, the second of them `rpcFallback` or, only when its read fails, the next `rpcFallbackSpares` entry, D1209; and one request per Google sign-in to `rpcFallback` that only opens its connection, its answer never read: D994's warm-up, "Sign-in speed in the browser") | `get_session` re-sync, the login's registry check (`scope_for_client`, or `get_scope` and `get_config`), `get_identity` (the path, batch 7), `get_account` and `get_config().unrecorded_wallets` (links), the email keys and policy, `EXPERIMENTAL_tx_status` polling; the export window the same |
| Vault, export window → Google | `https://www.googleapis.com/oauth2/v3/certs` | JWKS for the defence-in-depth RS256 check |
| Partner page → API | `fetch` from the partner origin | `GET /v1/app` (any key); `/v1/sessions`, `/v1/derive`, `/v1/sessions/revoke` only for test-scope apps in dev envs (`apps/smoke`) |
| API → NEAR | NEAR RPC: `rpc`, then `apiRpcFallbacks` in order (else `rpcFallback`), moving on only when an endpoint gives no JSON-RPC answer (network, timeout, 5xx, 429, not JSON-RPC, not synced), never for an answer; one request's calls stay on the endpoint that answered last; a failed-over `send_tx` resends the same signed bytes and is then polled by hash, never re-signed (`apps/api/src/near/rpc.ts`, D435); a cron run's shared budget (`CronBudget`, 40 a run: each job's share, the safety checks' reserved first, D1141 phase 2), taken in `callOne` before each fetch (requests pass none), or the platform's subrequest limit (only `fetch()`'s own throw: a provider's answer with the same words is an ordinary failure) stops a call where it is, never a failover and never an endpoint marked down, the limit logged as `subrequest_limit` (`apps/api/src/call-limit.ts`, D1141) | Views (`get_config`, `get_scope`, `scope_for_client`, `get_session`, `session_key_in_use`, `get_issuer`; for the cron and `GET /v1/governance` also `get_key_changes`, `get_governance`, `view_access_key_list`), `send_tx`, `tx` |
| `hana-signer` → MPC | cross-contract call, 20 Tgas, 1 yocto | `request_app_private_key {derivation_path, app_public_key, domain_id}` |
| API cron → Google, `hana-signer` | HTTPS, then `set_issuer_key` / `propose_issuer_key_removal` / `execute_issuer_key_change` signed with `KEYS_UPDATER_KEY` (delayed key changes, governance batch); the run's transactions at most 8 fetches, the rest deferred to the next quarter hour (D1141) | JWKS sync (`apps/api/src/issuer-keys.ts` `syncIssuerKeys`) |
| Watchdog → Google | `https://www.googleapis.com/oauth2/v3/certs`, `cache: no-store`, every 5 min (and once more 60 s later when a pending kid is missing) | Its own JWKS copy, never the API's |
| Watchdog → NEAR | its own RPC (manifest `rpc`, then `rpcFallback`): `status`, views `get_key_changes`, `get_issuer` and `get_issuer_keys` (`google`, `email`), `get_self_issued("email")` and `get_link_stats()` (absent on v2: read as no email issuer), `get_config`, `get_governance`, the owner's `view_account` and (a DAO) `get_policy`, the relayer's `view_account` and `view_access_key_list` (final; alert only, D150); `send_tx` from `WATCHDOG_KEY` on `watchdog.account` | `cancel_issuer_key_change`, `confirm_issuer_key_change`, `pause`, `delete_updater_key` only |
| Watchdog → Hana's email JWKS | `watchdog.pinnedIssuerKeys.email.jwksUrl` (default `{emailIssuer.url}/v1/email/jwks.json`, else under `apiUrl`), only with pins | Compared with the pins and the active email keys; warning only, never trusted |
| Watchdog → Hana's identity JWKS and discovery document | `{identityToken.iss}/jwks.json` and `/.well-known/openid-configuration`, `cache: no-store`, `redirect: manual`, 64 KB cap, every 5 min, only with `identityToken` in the manifest | Each key's RFC 7638 thumbprint against `watchdog.pinnedIdentityKeys`, public members only, private members, duplicate members, the shape, `issuer` and `jwks_uri`; critical alerts, never an action (D210, D213, D214) |
| Outside probe (GitHub Actions) → Hana's identity JWKS and discovery document | `.github/workflows/identity-probe.yml` every 3 hours (D383); **disabled in GitHub since 2026-11-05** (D387: testnet only; to move to AWS Lambda + EventBridge before mainnet), `scripts/identity-probe.ts`: jose's User-Agent, no redirect followed, 64 KB cap, every non-`local*` env with `identityToken` | The watchdog's rules (`@hana-id/jwks/identity`) from outside Cloudflare; a finding fails the run (GitHub's email). No secrets (D210) |
| Outside service check (GitHub Actions) → the API, issuer, vault and auth origins, NEAR RPC, npm | `.github/workflows/service-check.yml` every hour, `scripts/service-check.ts sandbox-dev`: GET requests and one `view_account` per paying account, three tries each | Reads only; a problem fails the run and GitHub emails it. Its partner app and extra pages come from the secret `SERVICE_CHECK_TARGETS`, never printed (operations.md "The outside service check") |
| Watchdog → paging app, Slack, SendGrid, heartbeat | HTTPS with its own credentials (`apps/watchdog/src/channels.ts`; email through `@hana-id/sendgrid` with its own key, D401) | Critical: page + Slack + email, re-sent every 15 min until acknowledged; warning: Slack + email; daily digest; dead-man's switch ping |
| Admin Worker (batch C8b) → email issuer | service binding `ISSUER` → the `DirectoryRpc` entrypoint (no route, no D1 binding): `search`, `get`, `auditSince`, `issuerStats`, `health`, and the staff member's own `readCount` (D951), each with the staff request's Access JWT, which the issuer verifies itself | The user directory's rows for the Users screen and the Support ID lookup's email join (`get` with `purpose: 'support_lookup'`, D399), and the issuer's staff audit; the issuer audits each read in the same D1 batch and keeps a per-staff read limit (D275, D388–D392; 300 records, 30 look-ups and 5 broad searches in any 5 minutes and an alert past 2 000 in a UTC day since D951) |
| Partner console Worker → email issuer (build plan batch 9) | service binding `ISSUER` → the `ConsoleIssuerRpc` entrypoint (no route): `clientProof`, `deliverability` (D447) | The AddClient proof for an owner action the console built (audited in the issuer's `email_admin_audit`, 20 per scope and day) and one app's mail counts; called only after `ConsoleRpc.getApp` confirmed the app is the org's |
| Email issuer → API | service binding `API` → the `IssuerRpc` entrypoint (no route; D434): `appByKey`, `appById`, `scopeHasEmailApp`, strict inputs, SELECTs only on the API's D1 | An app's issuer view (id, name, scope, active, email on, plan limits, its Google web client) and whether a scope has an email app; the issuer binds no API D1 (it had a read-write `APP_DB`, D251) |
| Admin Worker (batch C14) → watchdog | `GET /status`, `/alerts`, `/actions`, `POST /alerts/:id/ack` at `WATCHDOG_URL` (manifest `watchdog.url`), bearer `WATCHDOG_STATUS_TOKEN` (an admin secret, server-side only), redirects refused, 8 s deadline, size caps per route | The "Security & monitoring" view; text reduced to bounded plain data; acks (with the Access identity as `by`) stop re-sends only (D330–D332) |
| Operator → `hana-signer`, D1, Worker | `scripts/`, `wrangler` | Deploy, register scopes, apps, origins, secrets |
| Operator → watchdog | `GET`, `POST /test-page` at `watchdog.url`, bearer `WATCHDOG_STATUS_TOKEN` from `.secrets/<env>/watchdog-secrets.json`, redirects refused (`admin <env> watchdog:test-page`) | The test critical page (D449): sent by the Worker through its own channels, no alert opened |

## Flows

### Login, one transaction (`POST /v1/login`)

Browser steps: `packages/web/src/vault/login.ts`, `packages/web/src/auth/login-page.ts`, `callback-page.ts`.

1. Partner calls `hana.login()` in its click handler; the SDK opens `{authOrigin}/login?v=<vault frame name>` before
   any `await`, then sends `hana_login` on the port. Popup blocked → the vault shows a "Sign in with Journear Passport" launcher.
   Only with user activation (D959, `packages/web/src/client/login.ts`, the approval window's rule): a call the browser
   says isn't in a click (`navigator.userActivation.isActive` not true; a kit's reconnect on page load asking for an
   address, `eth_requestAccounts` or SWK's `getAddress()` while signed out) opens nothing and sends
   `hana_login {popupBlocked: true}`, even where the site allows popups, so the launcher asks for the click. A browser
   without `navigator.userActivation` decides itself. A window that finds no `opener` when `/login` starts (the
   partner tab was closed or reloaded first; for a `from=vault` window, the vault frame was removed by a reload,
   `destroy()` or the switch turned off; or the partner sends COOP `same-origin`) shows "This window lost its link to
   the app" and ends on `coop_blocks_popup` (D959).
2. The vault makes a non-extractable Ed25519 session key (`newSessionKey`, `packages/core/src/session.ts`: a WebCrypto
   `OperationError` is asked again, up to 4 attempts, since WebKit's Linux ports refuse about 1 in 128 Ed25519 keys,
   those whose seed or public key starts with a zero byte, D381, D385; a key it still can't make ends the login with
   `derive_failed`, `data.reason` `webcrypto_unsupported` (no Ed25519 in WebCrypto) or `webcrypto_failed`, D385; a
   link and the export window's own sign-in do the same), 32-byte salt, `expiresAtMs = now() + min(session_ttl_ms,
   24 h − 10 min)` on the server-corrected clock, `keyIndex = 0`, `maxUses` (1 in `'session'` mode, 2 in `'none'`),
   `nonce = sessionNonce(SIGNER, scopeId, …)` (`packages/core/src/layouts.ts:71`), `relayKey`, `relayReadKey` and
   `relayId = b64url(sha256(relayReadKey))` (`relayIdFor`, `layouts.ts:166`). `SIGNER` is a build constant; `scopeId`
   comes from the vault page's inlined D1 config. It needs `GET /v1/app` first (`apps/api/src/handlers.ts`
   `handleAppConfig`; normally answered already, the vault asks it right after `ready`; asked once more after a 5xx or
   a network failure, D261) for the Google client and refuses a `signer` or `scopeId` that differs. As soon as `GET /v1/app` answers it also starts
   the registry check (D56, `packages/web/src/vault/login.ts` `checkScope`), which runs while the user is at Google:
   own client `scope_for_client('google', clientId)` must be `scopeId`; shared client `get_scope(scopeId)` must exist
   with `allow_shared`, and `get_config().shared_clients` must list the client (both views in parallel, D117). Its
   answer is awaited after the token check, before step 6: a mismatch is `config_mismatch` (`scope_mismatch`), no
   answer `api_unavailable` (`scope_unchecked`).
3. The popup finds the vault (`opener.frames[v]`), gets `hana:auth-params` (accepted only from that window on
   `vaultOrigin`), checks `signer` against its own pinned constant, recomputes the nonce, stores `{relayKey}` under
   `hana.login.<relayId>` in its `sessionStorage`, and redirects to Google with `nonce` and `state = relayId`. It makes
   no API call (D77): the app's name, parent origin, scope and Google client are the vault's, and `POST /v1/login`
   checks them against the current app row before anything is relayed (`docs/security.md` "The login popup trusts the
   vault's app facts").
4. `/login/callback` reads `#id_token&state`, clears the fragment, requires and deletes `hana.login.<state>`,
   encrypts `{idToken}` under `relayKey` (AAD `"hana-id/relay/v1" ‖ relayId`) and posts it to
   `POST /v1/login-relay` with `x-hana-relay-id: <state>` (D984). API: Hana-origin check, per-IP limit, one write per
   slot (`apps/api/src/login-relay.ts` `handleLoginRelay`, `LoginRelay.write`).
   **A write with no answer** (D1118 Part B; built, not deployed): every page's relay write (`authApi.writeRelay`)
   that gets no HTTP answer at all is sent once more after 1 s, the same ciphertext; an HTTP answer is never sent
   again, and after a first send with no answer `409 relay_used` on the second counts as written (its answer was
   lost; `docs/security.md` "Login relay"). When the resend gets no answer either, this step (the callback's
   `relayLeg`) shows "Couldn’t load." with "Try again" instead of a dead end, and the button sends the same ciphertext
   again; the login's keys are zeroed once the write succeeds or the window goes away, not at the failure. Leaving
   (`pagehide`) ends the leg: the dead end replaces the button at once, and a page restored from the back/forward
   cache shows the dead end and never resumes; an all-zero key is refused before any later entry or slot. A 409 or
   any other HTTP answer shows the screens it did before. The other callers (`/login/email`, the passkey step,
   `/home/callback`, the callback's other writes) get the resend only and keep their screens.
   **A closed popup** (D347): from the hello on, the vault reads the popup window's `closed` every 250 ms
   (`PopupTask.watchPopup`; its handle is the hello's `event.source`, valid across the popup's navigations: Hana's
   auth pages send no COOP, and Google's sign-in pages send COOP report-only, checked 2026-11-04 and rechecked before
   each release by `coop-canary`, D386). Every Hana page
   posts `hana:auth-progress` `google` before it navigates to Google, the callback posts `back` on arrival (it has its
   opener, so the trip switched no browsing context group) and `relayed` before it closes itself, as `/login/email`
   does; the signals go to the opener and its frames with `vaultOrigin` as the target, and the vault takes them only
   from the popup it answered. The vault acks each signal it takes (`hana:auth-progress-ack`, to that popup on
   `authOrigin`), and a page navigates or closes only once its signals are acked, or after 150 ms
   (`auth/vault-signal.ts`, D400): Chromium delivers a message posted in the navigation's own task with a null
   `event.source`, which the vault can't take. A close while the login waits on the popup (its first slot; a follow-up screen's
   answer; a link task's slots) ends it after 1 s of grace (an answer the window wrote just before closing itself
   still wins) with `login_cancelled`, `data.reason: 'popup_closed'`: the relay reads abort (abort-aware `readSlot`),
   the keys are dropped, and a later write to the slot is never read. A `relayed` signal the vault takes after its poll
   read the close (a busy vault) turns that grace off: the window said it relayed its answer (D495). A close while the vault works alone (google-match,
   the chain) lets the login finish; a later wait on the popup ends at once. A close within 8 s of a `google` signal,
   before `back`, may be an IdP's COOP switch (the opener's handle then reads closed while the window is open): the
   watch stops and arms a 90 s deadline (`POPUP_WATCH.earlyCloseDeadlineMs`, D398). The popup's answer before it
   (only an open window writes one) clears it, and the login goes on with its 5-minute limit only (and D341's own close
   report on the screen after a cancel); no answer by then is taken as the close, with the same grace,
   `login_cancelled` (`popup_closed`), aborted reads and dropped keys. Any end of the login clears the deadline. This
   covers every trip to Google: the first, token_first's silent second trip and D273's retry (the callback's own
   `google` signal), a screen's "Google again", and link tasks. A reload of the window by its load watcher (D1118,
   "When a window's files fail to load" below) is not a close: a same-origin reload leaves `closed` false, and the
   `google` and `back` signals are unchanged (`back` comes a second or two later).
5. The vault long-polls `GET /v1/login-relay?wait=25` with `x-hana-relay-id: <relayId>` and `x-hana-relay-key` (D984:
   the same URL for every slot and every login, so the browser asks the preflight once per 2 h, not once per slot);
   the object checks `b64url(sha256(key)) === relayId` before consuming (`readKeyMatches`, `LoginRelay.read`).
   The vault decrypts, verifies RS256 against Google's JWKS (`packages/core/src/id-token.ts:151`), `iss`, `aud`,
   `nonce`, `exp`/`iat` (60 s skew), the claim allow-list and `sub`, then fixes `expectedPath = scopeId#google#sub#0`.
   D979: the JWKS is fetched while the user is at Google (at once when the login can only go to Google, else when the
   popup signals it is going there; an email sign-in never contacts Google); the check waits for that fetch (at most
   `EARLY_JWKS_WAIT_MS`, 2.5 s, then fetches itself), refetches at once for a `kid` the early set lacks, and fetches
   itself when the early fetch failed. With email offered, slot
   1's access token is read beside this check and used only after it passed (step 3 of "Automatic linking").
6. The vault makes the BLS app key (`newAppKey`, `packages/core/src/ckd.ts:84`), signs `sessionMessage(1,
   ckdPayload(pk1, pk2))` and sends `POST /v1/login` (`handleLogin`, `apps/api/src/login.ts:85`). The API, in order:
   `appGate` kind `relay` (`handlers.ts:157`; key, active, `scope_conflict`, caller rule, limits); body shape incl.
   `keyIndex ≤ 2^31 − 1` (`toLogin`, `login.ts:49`); RS256 + claims (`verifyIdToken`, `packages/oidc/src/id-token.ts`); claim allow-list
   (`apps/api/src/claims.ts`); nonce recomputed with `SIGNER_ACCOUNT` and the app's D1 `scope_id`; from `authOrigin`
   (an export) the export limit, 3 per hour per `(app, sha256(path))` (D59); per-isolate hold on counter 1
   (`apps/api/src/session-use.ts:76`); in parallel `checkClientScope` (`handlers.ts:384`) and `session_key_in_use`
   (409 `session_exists`); the session signature; BLS key shape (`apps/api/src/bls.ts:28`); pairing precheck only when
   `BLS_PRECHECK = "1"`. D979: once the body's shape passed and `jwt` parses as a JWT whose header names a `kid`
   (nothing verified; never for a passkey proof, whose stop and address block come before any chain read, D972),
   `get_config` starts beside the token check, and `get_issuer("google")` too when the unverified `iss` is Google's
   (no request input in either; only when the isolate's 60 s caches are empty; under `waitUntil`). D1040: for such a
   Google-shaped token on an app with no web client of its own, `get_scope` of the app's own scope starts there too
   (its 10 s cache unchanged; the scope check joins the read), so a shared-client sign-in no longer reads it only
   after `get_config` answered. D1006: Google's
   published keys are fetched beside the gate (step 1's app read and limit) when the isolate holds none that are
   fresh, and the token check takes that fetch's answer (`login-token.ts` `warmGoogleKeys`, oidc `warmKeys`); and
   once the token and its nonce passed, the relayer key object this session's relay will go to is told beside the
   chain reads (`relayer-pool.ts` `warmRelay`, `RelayerKey.warm`: its cold start and, when the kept block is older
   than 60 min, its block read; nothing signed, sent or stored, no nonce used; never for a passkey proof). The standing's
   `get_identity` (`session-standing.ts`, shared by `POST /v1/login`, `POST /v1/sessions` and `POST /v1/home/login`)
   is now always read, beside `get_config`, and used only once links are open; every read that takes request input
   still waits for the verified token and nonce, and the quota is still counted last (D100). D983: inside
   `checkClientScope`, `scope_for_client` and `get_config` start together, and `get_scope` of the app's D1 scope
   starts as soon as `get_config` names the token's client a shared one, without waiting for `scope_for_client`; the
   answers are judged in the old order (`scope_for_client`, then `get_config`, then `get_scope`); an early read that
   had already failed when the old code would have started it is read again there, one failing later is the answer
   (never slower to fail than before), and the early reads go to `waitUntil`. An own or unregistered client never
   reads `get_scope`.
   An email login (build plan batch 6, not yet in the web) sends an email token as `jwt` (JWS JSON, checked against
   the manifest's email keys and the on-chain signer policy `get_self_issued("email")`, for an app whose
   `login_methods` lists `email`; `apps/api/src/email-token.ts`, D231). A login carrying an automatic link adds
   `linkJwt` and `linkImmediate`; the session key then signs the linked CKD payload, and the API recomputes the
   link's `auto_link` nonce from fresh `get_identity` / `get_account` reads before relaying (`link-precheck.ts`, D133,
   D232), so a link the user didn't sign, or one the chain state no longer matches, costs no gas.
7. The API relays `create_session_and_derive` (150 Tgas; 250 with a link, D155) through the session pool. The contract runs `create_session`
   then `derive_key(…, counter 1, …)` in one receipt (`contracts/hana-signer/src/sessions.rs:208`), stores the session
   with `path = scope#provider#sub#key_index` (`sessions.rs:175`) and calls the MPC.
8. Failure mapping by the failing receipt's executor (`loginFailure`, `login.ts:72`): signer → 422 `contract_rejected`
   (with `reason: 'session_key_in_use'` for that panic); MPC → 422 `ckd_failed` (session committed, `used = 1`); else
   502 `near_error`. Timeouts → 504 with `nearTx`. Whatever the outcome, one usage event goes to the ledger after the
   response (`login`, relayed when the transaction can have executed, with the signing key, its nonce, the
   provisional gas and, on success, the uid; `src/usage/event.ts`). Nothing after the relay's answer waits on I/O:
   the first-login mark, the email and link counts and the directory's rows are written after the response
   (`waitUntil`, which keeps the Worker alive until they land), and the Support ID, which reads nothing, is worked out
   while NEAR works (since 2026-12-09) and used only after a successful relay. The request log's `tail` stage is that
   stretch and should read 0.
9. The vault decrypts: `S = decryptCkd(result, a, ckdAppId(SIGNER, expectedPath), pinnedKey)` with the pairing check
   (`packages/core/src/ckd.ts`; since 2026-12-09 the check's left-hand side may have been computed during the wait:
   "Sign-in speed in the browser", same result), `PRK = extractPrk(S)` (`packages/core/src/derivation.ts:46`, zeroes S), addresses from PRK. It never
   uses a path, session or counter from the API; recovery re-syncs `get_session` from NEAR RPC directly.
10. Result `{addresses, expiresAtMs, persistence}` to the partner, and `accountsChanged`. In `'session'` mode the share
    and record (below) are made afterwards, in the background (D79, `vault.ts` `persistLogin`): `POST /v1/vault/shares`
    is tried once more after 1 s if it fails. Giving up leaves the session working in memory with `persistence:
    'none'` (port event `persistenceChanged`, and `hana_status`), revokes the share if made and clears the older session's record (the next reload
    is a full login); a session that ends first (logout, a newer login, expiry) cancels it and no record or share
    survives it. Revoke-other-devices, touch and consent reads and writes wait for it. Also in the background, never
    awaited: the wallet record (`POST /v1/wallets/record`, "Wallet directory" below).

### Email login in the popup (build plan batches 8a and 8b)

Browser steps: `packages/web/src/auth/login-page.ts`, `email-page.ts`, `email-api.ts`, `email-storage.ts`,
`packages/web/src/vault/login.ts`, `packages/core/src/email-token.ts`. Differences from the Google login above:

1. Only when `GET /v1/app` answers `loginMethods` with `email` and `email.aud = "email:<scopeId>"`, and the env's
   bundle pins an email issuer (manifest `emailIssuer`: `emailIssuerUrl`, `emailIss`), does the vault add `methods:
   ["google", "email"]` (and `method`, `emailHint` from `hana.login(options)`) to `hana:auth-params`. A Google-only
   app's message is batch B's, key for key. `method: 'email'` for an app without email ends the login with
   `login_method_unavailable`. **An app without Google** (`google: null`): the message has `clientId` and `mode` null
   and `methods: ["email"]`, and `hana:auth-params` takes null only that way (`authGoogleFields`,
   `packages/core/src/protocol.ts`). The scope is confirmed by its email client instead of a Google one;
   `method: 'google'` and `linkAccount({method: 'google'})` end with `login_method_unavailable` before the window is
   told anything; no Google key is fetched and a Google token is `token_invalid`. In the background it reads `scope_for_client("email", "email:<scopeId>")`,
   `get_issuer_keys("email")` and `get_self_issued("email")` from its own RPC.
2. `/login` (still fetch-free, D77) shows "Continue with Google" (the primary provider) / "Continue with email" (or
   skips to the preselected method, or straight to email for an app without Google, for which no Google address is
   made; D765's login modal pattern, no passkey; the email step's fields are labelled above
   and checked on blur). Email: it stores the email context (public facts: app, parent origin, the session commitment, the Google
   client for case B; `hana.email.<relayId>` in `sessionStorage`, beside the relay key entry) and navigates the same
   window to `/login/email#<relayId>`.
3. `/login/email` (CSP `connect-src` = the issuer's origin and the API only): address → `POST {issuer}/v1/email/start`
   `{pk, email, purpose: "session", commitment, deviceTicket?}` (the issuer computes the nonce from the commitment) →
   it posts `hana:auth-progress` to the vault (`loginProgress: email_code`) → the 6-digit code →
   `POST /v1/email/verify` → the email token, encrypted under `relayKey` into the same relay slot as Google's answer
   (every 200 from `verify` also records the address in the issuer's user directory, after the answer: "Data stores");
   the device ticket goes to `localStorage` under a hash of the address. "Resend code", "Use a different email",
   inline wrong and expired codes, one generic "Too many attempts. Try again later." for every limit. Case B
   (`googleWallet: true`, no token: a Google identity that reported this address has the wallet) offers "Link and
   continue" when `verify` also answered a `linkTicket` and the address's `sub` (batch 8b), else "Continue with
   Google"; when `verify` says `root: 'passkey'` (that Google identity is a backup of a wallet made with a passkey,
   which takes no automatic link and so gets no ticket, D1061) a build with passkeys says "This email’s Google
   account opens a wallet here. Continue with Google." instead of the Google wallet's sentence (kept through a cancel
   on Google's screen, the entry's `pr`); both go to Google on the same slot, "Link and continue" with `caseB {linkTicket, emailSub}` stored in the
   relay key entry for the callback. Cancel relays `{error: "email_…"}`, which the vault maps (D245); a step that
   can't go on relays `email_unavailable` (or `email_other_wallet`: an app without Google, and an email whose wallet
   was made with Google; both end the login with `login_method_unavailable`), and the page stops at the vault's deadline. `/login` and case B post
   `hana:auth-progress` `google` when the user goes to Google. A staff unlock this browser's `/email/unlock` page
   pressed (`hana.ug` in `localStorage`, below) rides with every `start` as `unlockToken` while it lasts, and is
   dropped after a sign-in with its address.
4. The vault takes a JWS-JSON token only in a login that offered email, checks it with `verifyEmailIdToken` (exact
   form, pinned `iss`, `aud`, nonce, time, claim set, RS256 with the chain's active email keys, the signer policy; a
   kid the chain doesn't list is "try again later"), and requires the scope's email client on chain to be this scope.
   The path comes from `get_identity` (step 5 of the next section). From step 6 on it is the Google login's: the same
   `POST /v1/login` body with the email token as `jwt`, the same recovery, CKD decrypt and persistence.

### The support pages: unlock and confirm (D866)

Two things can stop a user whose only sign-in is email, and staff have a call for each that mails the address itself
a one-time link (`docs/operations.md` "Staff calls"). Browser: `packages/web/src/auth/support-page.ts` (entries
`unlock.ts`, `confirm.ts`), `email-storage.ts` (`hana.ug`); issuer: `handlers.ts` (`handleUnlock`, `handleUnsuppress`,
`handleUnlockLink`, `handleConfirm`), `support-link.ts`, `challenge.ts` (the link record), `rate-limiter.ts` (the
grant).

1. **The staff call.** `admin/unlock` (a mailbox locked by wrong codes) or `admin/unsuppress` (an address the issuer
   stopped mailing after a bounce or a spam report). Audited first; capped per mailbox (1 a day, 3 in 30 days; a
   refused mail gives its place back); an unlock of a suppressed address, or an unsuppress of one that isn't, mails
   nothing and uses no place. The token: `ug1.` (unlock) or `uc1.` (confirm) and 32 random bytes. The issuer stores a
   link record named by the token's sha256 (`g:` / `u:` in the `EmailChallenge` namespace: the action, the exact
   address's K_sup key, an unlock's mailbox key, the staff `ticket`, the expiry, and the address encrypted under a key
   derived from the token), and for an unlock the mailbox's grant (`ugrant:<sha256>@<issued>` in the mailbox's
   `RateLimiter`, state `mailed`, bound to the exact address). The mail carries `{authOrigin}/email/<unlock|confirm>#<token>`;
   staff get `{mailed, note}`, never the token.
2. **The page.** `GET /email/unlock` or `/email/confirm` on the auth host (CSP `connect-src` = the issuer's origin only,
   no referrer, no image from elsewhere). It reads the token from the fragment, checks its form (anything else is "not
   valid" at once, no request), and shows one button ("Unlock my email", "Yes, this is my email"). Nothing is sent on
   load: a scanner or a preview that opens the link only loads the page.
3. **The press.** One `POST {issuer}/v1/email/unlock` or `/v1/email/confirm` `{token}` per press (the button is
   disabled while it runs; "Try again" after a limit or an unreachable service is another press). Unlock: the grant
   becomes `active` (pressing again while it is unused answers the same; every press writes an audit row before the
   grant changes, until one was written; the first is logged `unlock_link_pressed`), and the answer `{unlocked, email,
   expiresAtMs}` lets the page keep `{token, sha256 of the address, until}` in `localStorage` (`hana.ug`). The page
   removes the token from the address bar as soon as it has read it (`history.replaceState`; kept in memory for the
   button and "Try again"). Confirm: the link is used up atomically, then one D1 batch writes the audit
   row and removes that exact address's suppression (a failed batch gives the link back). The page says done (the
   address, and for an unlock the time it lapses: "in this browser", one sign-in), already used, expired, not valid,
   too many tries, or can't be reached; after done it offers nothing else.
4. **The sign-in after an unlock.** `/login/email` sends `unlockToken` with `start`; the mailbox object honours it only
   when the grant is `active`, unexpired and for that exact address (with a device ticket too, the active grant
   decides: a locked owner has used the ticket's slot up), and then as D198 designed: one owner start past the
   live and daily caps, its mail free from the owner pool, its checks in the ticket slot then the grant's own 2 outside
   the ceiling (`unlock_grant_used`). It clears no lock and no counter. Its start takes the grant (`used`; given back
   if the start fails); the page then says "already used". Passport Home's own sign-in takes no unlock (D619).

### Automatic linking (build plan batch 8b)

Browser steps: `packages/web/src/vault/login.ts` (`PendingLogin.matchGoogle`, `judgeLink`, `ownPath`, `Afterword`,
`PendingLink`, `FollowChannel`), `vault/issuer.ts`, `auth/callback-page.ts`, `auth/email-page.ts` (follow-up mode),
`auth/google.ts`, `packages/core/src/links.ts`, `relay.ts`. Linking runs only in a login that offers email. Under
`'token_first'` (step 2, in force) a Google-only app's login in an env with an email issuer also carries the follow-up
key, for the user directory only (no google-match, no link); in an env without an issuer it is batch B's, message for
message.

1. **The follow-up channel** (D256). The vault adds `followKey` (32 random bytes) to `hana:auth-params`. Slot `n`
   (1..14) of the login's channel is a relay slot whose read key is `HMAC-SHA256(followKey, "hana-id/relay-follow/v1"
   ‖ u8 n)` and whose id is `b64url(sha256(read key))`; every value is AES-GCM under the login's `relayKey` with that
   slot's AAD. The vault writes its notices in slots 2, 4, 6, … (`POST /v1/login-relay` with the slot's id in
   `x-hana-relay-id`, from `vaultOrigin`, which the API now accepts) and reads the popup's answer to notice `n` in slot `n + 1`; slot 1 is Google's access token
   (token_first's first answer; under `'second_request'` the second request's). After its token is relayed the popup doesn't close: `/login/callback` hands over to
   `/login/email`'s follow-up mode (or the email step goes on in place), which long-polls the vault's next notice and
   shows it (`FollowNotice`: `link_code`, `use_email`, `prove`, `done`, `stop`). Slots 13 and 14 are kept: only the one
   question about a sign-in being added, and the word after it, may use them.
   Every read of the channel by the vault ends when what it waits for ends: the login (its 5-minute limit,
   `LOGIN_PENDING_MS`, `cancelLogin()`, a newer login, a logout), a `linkAccount` task, or the banners' 5 minutes
   (`AFTERWORD_MS`). The login then ends with its own error (`login_timeout`, `login_cancelled`) and writes `stop` to
   the popup, which shows it after its next answer. The page's `hana_login` is answered at the abort itself
   (`PopupTask.whenAborted`, raced with `done` in `finishLoginInner`, D1026), not when the login's last request comes
   back (POST /v1/login doesn't take the abort), before or after the key, except during a safety stop (it stays
   `wallet_check_failed`). A key that comes after the abort is zeroed, never used; a login ended after the key pins
   no root and sends no Google record (the abort is checked after the moved-path and link reads, before `writePin`
   and `recordGoogle`). (Before `fix/abandoned-login-freeze` such a read went on after the
   abort: an aborted fetch rejects at once, so it spun on microtasks, the vault frame froze, and with it the partner
   page in the same renderer process, which on sandbox-dev, where the demo and the vault are one site, was the demo.)
2. **Google's verified email**, by `GOOGLE_EMAIL_FLOW` (`packages/web/src/auth/google.ts`, a code constant; the
   pages and the vault take it as a dependency, `googleEmailFlow`, so the tests run both values):
   - **`'token_first'` (in force since 2026-11-04, D270: the user's spike passed every leg for a Gmail, a Workspace
     and an outside-address account; `docs/context.md`).** Every Google login of
     an env with an email issuer carries the follow-up key; an app without email login also gets `emailRecord: true`
     in auth-params. `/login` (and case B's Google request on `/login/email`) asks first for `response_type=token`,
     `scope=openid email` with the account chooser and the relay `state`, so Google's one sign-in screen lists the
     email; no ID token, no nonce. Its entry keeps the login's nonce (`n`) and marks it (`tf`; `r` for a record-only
     login). `/login/callback` then: reads the access token's client and `sub` with `POST
     https://oauth2.googleapis.com/tokeninfo` (form body, no cookies, no referrer; `accessTokenSub`; its answer holds
     the address, parsed in the popup's memory, only `sub` kept, nothing relayed, stored or logged): another
     client's token (`aud`/`azp`), no answer (a network error, a 5xx, a CORS refusal) or a refusal ends the login
     (`tokeninfo_client_mismatch`, `tokeninfo_unavailable`, `tokeninfo_invalid` in the login's slot, `google_error`
     with that `data.error` at the partner), never a request without the hint. A record-only login instead goes on
     without tokeninfo when it gives no answer or refuses the token (D269's directory is best effort; another
     client's token still ends it): the access token is dropped, nothing goes to slot 1, and the callback makes batch
     B's request (`response_type=id_token`, `scope=openid`, `prompt=select_account`, the login's nonce) under a plain
     entry, so its ID token is relayed without `access: 'follow'`, the popup closes and the vault records nothing.
     Otherwise it relays the access token to slot 1 at
     once (it is never stored across Google's page); stores the ID leg (`leg: 'id'`, `login_hint`) under the login's
     own slot and asks `response_type=id_token`, `scope=openid`, `prompt=none`, `login_hint=<sub>` with the login's
     nonce. On a silent failure (`consent_required`, `interaction_required`, `login_required`,
     `account_selection_required`) it asks once more without `prompt=none`, still openid only and
     for that account, with no Hana screen (D273); a second failure, or any other error, is relayed. An ID token whose
     `sub` isn't tokeninfo's ends the login (`google_account_mismatch`). **A cancel on Google's screen** (D341:
     `access_denied` answered to the first request, or to that interactive retry) is not relayed, so the vault's wait
     goes on under the login's own 5-minute limit: the callback parks the login's keys under its slot (entry `x`, with
     `bk` the screen to go back to and, after the retry, `h`: slot 1 already holds that account's access token) and
     navigates to `/login/email#<relayId>`, which takes them into memory and shows that screen: Hana's method chooser
     ("Google sign-in was cancelled.", Continue with Google, and Continue with email when the app offers it and the
     partner didn't start the login with `hana.login({method: 'google'})`, D348: the email context keeps `method`), or case
     B's own choices when its Google step was the one cancelled. Google again is a fresh attempt under a new random
     OAuth `state` whose entry names the login's slot (`s`; the ID leg keeps that state), with the login's nonce, so
     the cancelled attempt's state never finds an entry again (a parked entry is never a Google answer's either);
     after a cancelled retry it is that retry again (the same account, no chooser). Case B's Google step always takes
     such a fresh state under token_first. Email is the email step in place. Closing the window on that screen
     (`pagehide`, not a navigation the page made) sends `{error: 'google_cancelled'}`, encrypted when the screen was
     shown and written with `keepalive`, and the vault ends the login with `login_cancelled`; case B's Cancel there
     relays `email_cancelled` as before. The screen stops at the email step's deadline (15 s before the vault's limit)
     and starts nothing after it. With no email context to go back to (none was stored) the cancel is relayed
     as before (`google_error`, `access_denied`); every other Google error is still relayed (`google_error`). The ID token is relayed with `access:
     'follow'`; an ID token answered to the access token request is never relayed (`invalid_response`). Then an app
     with email login goes to the follow-up mode, google-match runs as in step 3 (no explainer: Google's first screen
     asked; declining it is the cancel above, back to the chooser; D264's consent screen stays for a google-match
     `google_account_mismatch`; D255 unchanged); a record-only login closes the
     popup, and once `/v1/login` has succeeded and the key passed its check (step 10; a refused, failed or cancelled
     login is never recorded) the vault sends the access token, the verified Google token and the session commitment
     to `POST {issuer}/v1/email/google-record` in the background, never awaited by the login (best effort: read slot
     1, one call, no retry, at most 30 s, `RECORD_TIMEOUT_MS`; any failure is dropped and never reaches the login; the
     next login writes the row; slot 1 lives 120 s from its write, so a login slower than that records nothing).
   - **`'second_request'` (the fallback, D254; in force until 2026-11-04, kept built and tested).** Only in a login of an app with email. The login's Google request stays
     `response_type=id_token`, `scope=openid`; the callback relays the token with `access: 'follow'`, then makes a
     second, silent request (`response_type=token`, `scope=email`, `prompt=none`, `login_hint=<sub>`) whose access
     token it relays to slot 1. When Google needs the user (`consent_required`, `interaction_required`,
     `login_required`, `account_selection_required`: the first time, since the token is never revoked, D265), it shows
     Hana's own screen (what Google will ask and why: Hana uses the address to find a wallet and keeps it with the
     account, never sharing it with the app; Continue or Not now, D264, D269), then asks once more without
     `prompt=none`.
   - **Sign-in first on a returning browser (D1057; switched on in the code on 2026-12-18, not deployed yet:
     `SIGNIN_FIRST_FOR_RETURNING = true` in `packages/web/src/auth/signin-first.ts`, a code constant; with it off the
     pages neither read nor write the marker and everything in this step is as above, which is what the deployed
     pages do until the next page deploy).** Under token_first, a browser that has signed in here before
     for this Google client uses second_request's order for the login's own request, so the ID token reaches the
     vault without waiting for tokeninfo and the silent second trip (about 1.2 s, measured stages). The marker is
     one `localStorage` entry on the auth origin per Google client id, `hana.signin-first.<clientId>` = `{v: 1, at}`
     (the last silent Google success here) or `{v: 1, nb}` ("not before"); no `sub`, address, token or hash. It is set
     by token_first's silent ID request answering (not D273's retry, and only for a token the allow-list takes) or by
     this order's silent email request answering; ignored after 30 days; anything unreadable, malformed, of another
     version or more than a day in the future is no marker. On a marked browser `/login` (only: case B's Google step,
     a Google attempt after a cancel, D264's "Try Google again", a link task, a proof, the export window and the
     passkey step's "Use another way" keep their requests) asks `response_type=id_token`, `scope=openid`,
     `prompt=select_account` with the login's nonce, and its entry says `sf` (with `n`; `r` for a record-only login,
     whose access token then goes to google-record after the login, as token_first's does). `/login/callback`
     relays the ID token with `access: 'follow'` (after the claim allow-list), then asks `response_type=token`,
     `scope=email`, `prompt=none`, `login_hint=<sub>`, no tokeninfo. Its answer: an access token goes to slot 1 and
     refreshes the marker. Google needing the user (`consent_required`, `interaction_required`,
     `login_required`, `account_selection_required`: another Google account on a shared computer, a revoked grant, a
     Workspace policy) turns the marker into a 30-day "not before" (the browser is back on token_first's order) and
     is written to slot 1 as `{error: 'access_denied'}` with **no screen**: never Hana's explainer, no second Google
     request; Google's own `access_denied` is taken the same way. Any other answer (`server_error`,
     `temporarily_unavailable`, `invalid_request`, a malformed one) is relayed as it is and turns the marker into a
     one-day "not before" (`PAUSE_MS`; a longer one in force is kept): a transient error costs a day of token_first,
     a lasting one can't make an identity with no wallet meet `email_match_unavailable` on every retry. A token the
     claim allow-list stops on this order's first leg (`token_has_pii`) turns the marker into a 30-day "not before"
     too. When google-match waits for slot 1, that is a wait on the window (`popupWait`, D347): a window
     closed before it writes slot 1 ends the sign-in with `login_cancelled` (`popup_closed`), not at the 5-minute
     limit. The window goes on to the follow-up mode, so the vault's rules in step 3 decide: a
     user with a wallet or an account signs in as usual and the window closes on `leave`; only a Google identity
     with no wallet sees "Your Google email address is needed" (D264, three rounds). A cancel on this order's
     chooser goes back to Hana's choices as token_first's does (D341; Google again from there is token_first's
     order). The binding is the same strength the other way round: the access token must be for the ID token's
     account (`login_hint`, and the issuer's `google_account_mismatch` check). D995's standing grace counts from
     slot 1's read, which comes later here, so a few more slow-provider sign-ins go ahead (`security.md`).
   - `'one_request'` (`id_token token`, `openid email`) is gone (D273): Google puts `email` in that ID token (D270).
   Under every flow the only request whose ID token is relayed is `response_type=id_token`, `scope=openid`
   (`googleAuthUrl` builds nothing else), and `/login/callback` checks every ID token against the claim allow-list
   before relaying it: one with any other claim (`email`, `email_verified`, `hd`, …) is never relayed, the slot says
   `{error: 'token_has_pii', claim}` and the vault ends the login with that code and `data.claim`, as its own refusal
   does (the window stays open with the error); the vault and the API refuse such a token too (D25,
   D271). The full address never reaches the vault or the partner page (the vault relays only case A's masked hint,
   `a…@domain`, to the popup, end to end). The issuer never revokes the access token (D265).
3. **google-match before any chain call.** The vault sends `POST {issuer}/v1/email/google-match {pk, accessToken,
   googleIdToken, commitment, link: true, linkTicket?}` (CORS for `vaultOrigin`, D199; the vault page's CSP
   `connect-src` names the issuer, `EMAIL_ISSUER_URL`). The issuer (D979) reads `get_scope` and `get_config` side by
   side, and after the ID token and its nonce pass, tokeninfo and userinfo side by side, then writes the hint beside
   the chain's judgement; D1246: once the app has passed, `get_config` and Google's public keys (when this instance holds none that are fresh)
   are read beside `get_scope`, and the fresh `get_config` a link needs beside that judgement; each answer is judged in the old order (tokeninfo's before userinfo's, the hint write's
   before the judgement's), so a failure gives the code it gave before. D983: once the per-IP limit passed and the
   key is well formed, the gate's `get_scope` starts beside the app lookup (`IssuerRpc.appByKey`) for the scope id
   this isolate remembers for the key (from the last gate that passed for it here); the lookup still decides every
   answer, an early answer for another scope id is dropped, and any refusal forgets the key. A `429` or `503` is retried within the login (its
   `retry-after` up to 20 s, which the issuer's CORS exposes, else a backoff; 45 s of waits at most; 30 s per call). No answer: a Google identity with
   no wallet and no account is refused (`api_unavailable`, `email_match_unavailable`: it might be case A, and a plain
   login would open a second wallet, D255); one with a wallet or an account logs in as usual. Declined consent
   (`access_denied`) or another Google account picked on Google's screen (`google_account_mismatch`), for such an
   identity: notice `email_consent {reason, loginHint}`, the popup explains and offers "Sign in with email instead" or
   "Try Google again" (at most 3 such screens per login, `EMAIL_CONSENT_ROUNDS`), else `login_cancelled` with `email_consent_declined` /
   `google_account_mismatch` (D264). Under `'token_first'` the first such screen can only be a `google_account_mismatch`
   (declining Google's one sign-in screen is no Google login at all); a decline on a "Try Google again" screen after
   it gets the declined screen. A popup that can't store its next leg writes `storage_unavailable` to the slot
   the vault waits on (the login ends `storage_unavailable`).
   **D995 (sign-in step 4; live on sandbox-dev since 2026-12-10):** a returning Google user whose own opened wallet both NEAR
   providers confirm no longer waits for this call: the sign-in goes on to step 5 at once and the same request runs in
   the background with `link: false`. Since D1043 so does an active member of a linked wallet whose link's word this
   browser remembers. Everyone else waits as written here. "Sign-in step 4: the email match is not
   waited for" below has the rules and what the late answer can and cannot do.
   **While "one wallet per person" is on** (`oneWallet: true` in `GET /v1/app`; off in every env), a new wallet's login is
   sent beside this call instead of after it: "One wallet per person: the sign-in" below. Off, the order is as written here.
4. **The four cases**, from google-match's `decision`:
   - `case_a` with `emailToken` (only when `googleHosted` and immediate; anything else is refused as the issuer's
     error): a linked login, silent.
   - `case_a` with `challenge` (not hosted): notice `link_code {challengeId, expiresAtMs, to: "a…@domain"}`; the popup
     shows "Link and continue" (`resend` sends google-match's prepared code, `verify` answers the `auto_link` token,
     relayed `as: 'link'`) or "Sign in with email" (an email login of that address, `as: 'session'`; Google's token is
     dropped unused). `case_a` that can't link: notice `use_email` (only "Sign in with email"). That includes a
     target account whose root is a passkey (D1061): the issuer answers `linkable: false` and mints nothing, so a
     Google account whose address is a passkey wallet's email backup signs in with that email instead (the member's
     notice, then the passkey's wallet). An older issuer's token for such a join is still refused by `judgeLink`
     (`login_method_unavailable`, `root_unsupported`).
   - `case_b` with `emailToken`: only when the first slot carried `caseB` and the token's `sub` is `caseB.emailSub`
     (D139); mode as the issuer said (immediate when Google hosts the mailbox, else after `change_delay_ms`).
   - anything else (`none`, `linked`, `pending`, `unlinked`, `both_wallets`, `case_b` without a token): a plain login.
5. **The path** (batch 7): without a link, `get_identity` of the signed-in identity (the view's key checked against
   the computed one): own → its own path, active member → its account root's, pending → `link_pending` (with
   `effectiveAtMs`, also told to the popup; for an email sign-in the popup gets `link_waiting` instead, step 7). Any path that isn't the identity's own (a member's root, a link's target
   root, a path a pairing failure moved to) is confirmed on `rpc` and a second provider, each read alone: the same view
   on both, and the root `own` on both; else `api_unavailable` with `path_unconfirmed` or `path_disputed`, never the
   own path instead (D263). The second provider is a short pinned list (D1209): `rpcFallback`, then the manifest's
   `rpcFallbackSpares` (sandbox-dev: dRPC, then ZAN), each read alone, the next asked only when the one before FAILED
   (a network error, HTTP 429 or 5xx, an error answer, no answer in time; `firstAnswerInTurn`). An answer ends the
   list whatever it says, so a disagreeing answer is still `path_disputed` and a malformed one is refused as before,
   never skipped past (`"error": null` beside a result is an answer, `hasRpcError`; on the list's other reads a
   no-error body out of shape is final, `usableOrMalformed`); `rpc` is never replaced. An attacker can cause an
   earlier entry's failure, so the guarantee is `rpc` plus any one listed operator (`docs/security.md`). The list shares one read's limit (8 s): each later entry gets only
   what is left, none with less than 1 s, so the worst case is what it was with one second provider. The same list
   serves the passkey check, a partner's contract code (D900) and a test app's block and key reads; the plain
   fallback (`rpc`, then `rpcFallback`) and the warm-up (`rpcFallback` alone) are unchanged. The two providers are read side by side (`confirmPath`, `packages/web/src/path-check.ts`:
   the view and the root on both at once, the verdict after every answer), in the vault and in the export window, so a
   slow second provider costs one round, not one per read; a read of that round that fails (a 429, a 5xx, a network
   error; never an answer) is asked once more on the same provider after a pause, within its 8 s (`retryAfterPause`,
   the vault's `retriedViews`; see the passkey sign-in's "A failed read is made once more"; with a list, the list once
   more from its first entry, in what is left of the same 8 s); still, that round is as slow as the slower provider
   (`rpc.testnet.near.org`, sandbox-dev's until D977: about 3.3 s on every member's sign-in; dRPC since, about
   0.25 s). These reads are inside the vault's `chain` timing stage, before `POST /v1/login`. D980: for a Google
   sign-in where google-match runs, they start beside it, right after the ID token's check, in one round:
   `get_identity`, and where the device's pin names a root, the identity and that root (its key the pin's) on both
   providers and the identity's `get_account`; used only if google-match answered, kept the identity, attached no link
   and showed no screen, within 5 s (`EARLY_PATH_MAX_AGE_MS`), else read again after it; the checks are the same. The vault pins the root it derived per identity (memory, and IndexedDB beside the record
   when the app keeps the wallet; identity keys only); a root that changed other than own → member is confirmed on
   both again, as is any path but the identity's own when the pin read fails or doesn't answer within 1 s. A pin
   outlives a logout; the vault deletes the identity's pin (memory at once, then this app's store, not waited for: a
   stuck store never holds up the removal) when a
   removal starts from its own notice (`MemberRemove`: "Remove this link" in the linked-wallet notice, or "Remove this
   email" after a cancel found the link active), whatever comes of the removal and whatever D982 decision 16's switch
   says (D982, "Clearing a pin"). The confirming reads and google-match
   also end when the login does (its abort signal). With a link (D133): fresh `get_config` (links open only when
   `unrecorded_wallets` is `false`), `get_identity` and `get_account` of both identities; `judgeAutoLink` (the
   contract's `auto_link` order) gives the join, the account root's path and the `auto_link` nonce; the join must be the
   case's, and the link token must verify against the chain's email keys with exactly that nonce. Then the session key
   signs the linked CKD payload (`signDeriveLinked`) and the body carries `linkJwt` and `linkImmediate`.
6. **Recovery** (D137, D257). A linked login is resent only for "not executed" answers, and a known transaction that
   returned the key is used; `session_exists`, `session_key_in_use`, `ckd_failed`, a timeout or an unknown outcome
   revoke the session (`POST /v1/sessions/revoke` at `used + 1`) and end with `derive_failed` (`link_restart`): the
   user signs in again with a fresh session, Google token and link token. A pairing failure in a plain login re-reads
   the session and the identity once: a path both now name that is the identity's own (a link removed meanwhile) is
   decrypted; one that moved to another identity's wallet (a link that took effect meanwhile) is refused,
   `api_unavailable` (`identity_unchecked`, D962), so that the member's notice isn't skipped; the next sign-in asks.
   A resynced own-path session whose identity has
   since joined an account answers `identity_linked` at `/v1/derive`: `session_consumed` (sign in again, D136).
7. **The last word** (`Afterword`; since D990 only when the window hasn't left at the chain step: "Instant sign-in
   step 1" below): `done` with the account's banners from `get_account` (a pending method with
   Cancel, the method this login linked, active methods added in the last 7 days with Remove for the root, and for the
   root its older active methods too, last, with Remove, D875), or `stop` with the error. The login has returned
   before this runs; with an action offered the vault waits for the popup's answer at most `AFTERWORD_MS`, and any
   answer that isn't a proof ends that wait. The popup shows a method past its 7 days (`RECENT_LINK_MS` in core, on
   the relay read's `serverTimeMs`) as one plain line (D887: under it, "Don’t recognise it?" and a small outlined
   **Remove it**), until **Done** is pressed on it in that browser
   (then `hana.ol.<sha256 of the line's kind and date>` in the auth origin's `localStorage`; Remove, the window's
   close button or the app closing it store nothing); when only dismissed lines are left, it closes as with no
   banners. Done, and that closing, answer `{choice: 'keep'}` first when an action was offered (the window waits for
   the write, at most `KEEP_WRITE_MS`). A banner's action is a fresh sign-in of this login's method over a `link_change` nonce (Google: the
   vault's nonce and `login_hint`; email: a code over the commitment, sent straight to the address this window just
   proved when it has it), relayed as `cancel_link` / `unlink_identity`. D887: every banner's Remove or Cancel is a
   small outlined button (border `--jp-fg-faint`) on its own line under its sentence, after "Don’t recognise it?" (a
   way to sign in this sign-in just added: the button alone, **Remove** or **Cancel this link**); its accessible name
   is its words, then what it changes in a visually hidden span ("Remove it (the email address)", "Cancel this link
   for the Google account"; `BANNER_ACTION_TEXT`), and its sentence describes it (`aria-describedby`). D881: Remove asks first ("Remove the … from
   this wallet?", **Remove it** / **Go back**; Go back writes nothing and marks nothing seen); Cancel doesn't. The
   window keeps which change it started in the email context (`bannerAction`: the change, the sign-in's kind, the
   proof's method, the outcome's slot, whether the sign-in finished), so the vault's next notice, also after the Google
   proof's round trip through `/login/callback`, shows as that change's outcome: `done` (removed, or "Link cancelled")
   or `stop` with the API's code (`token_invalid`: not this sign-in; `link_refused`: the sign-ins changed;
   refused before anything was relayed, a relay that certainly didn't run, or the contract's own refusal, which is
   reverted: nothing changed; anything else, and the window's own endings after a change: can't tell), each with
   **Close**;
   a check that didn't finish (the vault does nothing after an answer that isn't a proof) says "Nothing changed": an
   email check on the email page, a Google one on `/login/callback` from the same marker.
   A fresh active banner (the method this login linked) gets a heading and sentences by case (`FRESH_TEXT`: Google
   after case A's code, naming the masked address that screen showed; Google at once, Google-hosted; email, case B),
   and a line pointing to Passport Home's "Ways to sign in". The sign-in window's pages (`/login`, `/login/callback`,
   `/login/email`, `/home/callback`) set the window's title to each screen's heading (`dom.ts` `SIGN_IN_WINDOW`).
   An email sign-in refused because the email itself is a pending member (`LinkWaiting`, D864): the login ends
   `link_pending` as above, and the popup gets `link_waiting {provider (the root's), effectiveAtMs, prove}` from a
   fresh `get_identity`: "Cancel this link" sends one more code to the same address over a `link_change` "cancel"
   nonce for this member only (fresh salt, the account's epoch), answered `as: 'proof'`; the vault verifies it against
   the chain's email keys with that nonce and the signed-in `sub`, reads `get_identity` again (still pending at the
   same root and epoch), relays `POST /v1/link/cancel` (`cancel_link` by the pending identity itself), and tells the
   popup `link_cancel {outcome}`: `cancelled`, `already_cancelled`, `now_active` (the waiting period ended),
   `not_cancelled` or `unknown` (with a code), each from a read after the attempt. "Keep the link" answers nothing;
   the wait ends at `AFTERWORD_MS`. The root may be a Google or email identity, or (D1063, passkey linking piece 2) a
   passkey, only where `passkeyWalletsOpen` holds (the build's passkey switch and SDK 0.8.0 or later; elsewhere the
   plain `stop {link_pending}`, as before): the commitment's root is then the passkey's identity key, and the notice
   says `provider: 'passkey'`, so the window's heading is "A passkey is being linked to this email" (D1059 answer 7),
   "a passkey" in the body and "that passkey" in the results and in D865's removal after `now_active`. For a
   passkey root, `cancelled` and `already_cancelled` are said only once both NEAR providers show the email gone from
   the passkey's account (`memberGone`, read up to `LINK_LANDED_READS` times while the cancel may have landed; security
   review of PR 394): the API's word, one provider's, a disagreement or a failed read is `unknown` (`unchecked`).
   An active member's own sign-in (D865; no link made by this login, the follow-up channel open): after step 5 and
   before the chain step, the vault takes the `get_identity` view the login's path came from (already confirmed on both
   providers, `effective_at_ms` included; no second read, D962: a view that isn't an active member of the path's owner with `effective_at_ms`
   refuses the login, `api_unavailable`) and sends `member_link {method, rootProvider, sinceMs,
   linkId, how}` (`linkId` = sha256 of the root's and the member's keys and `sinceMs`, the on-chain time the link
   started working, so a later link of the same pair or into another wallet has another id; `how`, below). The popup
   (D961) says the other sign-in opens the same wallet since when, that it may not be the user's (named by its kind
   only), and that whoever can sign in with it can use the money, and answers `{choice: 'keep'}` (at once when its
   `localStorage` on `authOrigin` holds `hana.ml.<linkId>`; else after "That was me", which stores it, or "Remove this
   link" then "Sign in to move money out", which stores nothing): the login goes on as before. No time limit: shown for any age of link until "That was me"
   in that browser. `how`
   (`memberLinkHow`): an email member is `chosen` (case B's "Link and continue", or `linkAccount`); a Google member of
   an email root reads `Member.auto` from `get_account` and google-match's answer for this login: `auto` and `linked`
   and Google-hosted → no notice at all (case A's silent link of the same person's Gmail or Workspace address);
   `linked` and not hosted, or `auto` false → `chosen`; anything else (no google-match in the app, the issuer down,
   another decision, the account unreadable) → `automatic`, shown with words that don't push removal. Every login with
   the follow-up key has the channel, an app without email login (record) too: its callback goes to the follow-up
   mode, and the vault always sends its last word. On the D864 "can't be cancelled any more" screen the popup offers
   the same removal: its `{choice: 'remove'}` starts `MemberRemove` from `LinkWaiting`. `{choice: 'remove'}` (after a confirmation step): the login ends `login_cancelled`
   (`data.reason: 'link_remove'`) and `MemberRemove` takes the channel: from a fresh `get_identity` it sends
   `member_remove {prove}` (an email code over a `link_change` "unlink" nonce for this member only, or Google with its
   nonce and `login_hint`), checks the proof (the chain's keys, that nonce, the signed-in `sub`), re-reads (still an
   active member of the same root at the same epoch), relays `POST /v1/link/unlink` (`unlink_identity` by the member
   itself), and answers `member_removed {outcome}` (`removed`, `already_removed`, `not_removed`, `unknown`), waiting
   for the popup at most `AFTERWORD_MS`. The pair is then `unlinked`: google-match and the issuer's case-B lookup judge
   it `unlinked`, so the method's next sign-in opens its own path, a new wallet.
8. **The partner's view**: `linkChanged` after a login that linked, at the session's first `hana_account` for each
   pending method, and on any change `hana_account` sees; `hana.account()` lists the root and members (no `sub`).
   Calls within `ACCOUNT_CACHE_MS` (5 s) share one `get_account` read. Only the newest read fills that cache and only
   its result is compared with the last one for `linkChanged`: an older read that ends after a newer one answers its
   own callers and says nothing (it would report a change backwards, such as a `removed` for a link the newer read
   saw). A change the vault reports itself (`linkAccount`'s new link, a banner's Cancel or Remove) is written into
   that comparison's snapshot, so the fresh read after it doesn't report it a second time. A link change this tab relays (a banner's Cancel or Remove, D864's cancel, D865's removal after "Remove this link"), whatever the API answers, drops this tab's cache and the read in flight and broadcasts `links` on the
   app's channel (`hana-vault:<appId>`); every other tab of the app drops its own the same way, so its next
   `hana.account()` reads the chain. `links` carries nothing (`{v, t}` only, anything more is refused): it can only
   clear a cache, never supply a list, end a session or start a read. Tabs of other apps on a shared wallet aren't
   told (their channel is their own): they see the change when their 5 s run out.
9. **`hana.linkAccount({method})`** (`PendingLink`): the vault checks the account has room (≤ 3 members, no member of
   that provider, links open), sends `task {kind: 'link', provider, prove}` in auth-params (the new method's proof
   over `link_new`: a Google nonce, or a `link_new` commitment for the email step), checks the new identity has no
   wallet and no account, asks (`prove`) for the account root's proof over `link_account`, and relays
   `POST /v1/link`. The link is pending for `change_delay_ms`.
   **On a wallet made with a passkey** (passkey linking piece 4, D1065; only in a build with the passkey switch, for
   an SDK of 0.8.0 or later, an app whose `login_methods` name `passkey`): the new method is the wallet's backup and
   only the passkey proves it (D1059 answers 3 to 5). Before the window is given anything the vault refuses
   (`link_refused` `unsupported`) a removal of the passkey waiting or in force, and `busy` while one of the page's
   signing calls waits, from the passkey's account read on both NEAR providers (`readPasskeyAccount`; a
   disagreement is `api_unavailable` `identity_unchecked`), besides the checks above. The task carries
   `backup: true`: the window opens on "Add a backup?" (W12 as a question, W13, the one method as "Add Google as
   backup" or "Add email as backup", Cancel; D1084) and its follow-up mode
   draws piece 6-4's backup screens from `backup.at` 0 (the first notice is at slot 2). After the new sign-in's
   checks the vault runs the same passkey step as 6-4's offer (`passkeyLinkStep`, one function both use): `prove`
   with provider `passkey`, purpose `link_account` over `{rootIk, newIk, epoch, salt}`, ten minutes, and the
   credential id when the passkey opened this session (kept in memory with it; otherwise the sheet lists the site's
   passkeys and the check decides); the answer is checked as this wallet's own passkey (ordinary, its `sub`, both
   providers); a removal asked meanwhile refuses (`removal_waiting`); a signing call waiting sends nothing; then
   `POST /v1/link` with the proof as `accountJwt`, a lost answer judged by `linkLanded`. The window's last word is
   "Backup added." or why not (W19, "Wrong passkey.", "We couldn't tell if the backup was added.", D881's lines);
   the partner's answer is the usual `{provider, status: 'pending', effectiveAtMs}` or an existing code. The page
   closes the window when the call rejects (the SDK's rule), so after a refusal the window showed, the vault answers
   only once the window has gone (its handle reads closed; a handle Google's page cut off counts as gone), at most
   `AFTERWORD_MS`, and at once on a sign-out or a replacing sign-in (an abort before the failure isn't waited on);
   meanwhile the call no longer counts as running, so another `linkAccount()` or the email sheet may start. An abort
   while `/v1/link` runs doesn't hide a link that landed: the call answers with it. The API refuses such an add while the removal waits (`409 removal_waiting`) and by a backup
   (`passkey_required`).
   While "one wallet per person" is on, an added sign-in may be asked about or stopped: "One wallet per person: adding a
   sign-in" below.

### Wallet directory (D310–D317, D346)

Code: `packages/core/src/wallet-record.ts`, `packages/web/src/vault/wallet-record.ts`, `apps/api/src/directory/`,
`packages/console-core/src/users.ts`, `scripts/lib/admin-users.ts`, `apps/api/src/directory/near.ts`. Hot-DB migrations
0011, 0019 (NEAR, D756), 0052 (Solana, D1099) and 0053 (Sui, D1103).

1. **The record (vault).** When a login's session is adopted (`/v1/login` succeeded, the key passed the pairing check),
   the vault signs, with PRK, right after (a 0 ms timer, only while that session is still current), one record per
   chain: the Stellar key (Ed25519) over the statement
   `"hana-id/wallet-record/v1" ‖ 0x00 ‖ env ‖ signer ‖ app ‖ scope ‖ path ‖ chain ‖ address ‖ session_pk ‖ issued_at_ms`
   (borsh strings), the EVM key (ECDSA) over its sha256 (D311). Then the session key (its non-extractable WebCrypto
   key) signs the whole request: `"hana-id/wallet-record-session/v1" ‖ 0x00 ‖ env ‖ signer ‖ app ‖ scope ‖ path ‖
   session_pk ‖ issued_at_ms ‖ sha256(both addresses and chain signatures)` (D311 as amended after a security review:
   without it anyone could list their own address under a victim's public session key). The path is the session's,
   so a linked member reports its account root's wallet. It sends `POST /v1/wallets/record` without awaiting it: one
   call, aborted after 15 s, no retry, every failure dropped (D317). Only addresses and signatures leave the vault. A
   raw EVM request for the record's digest is refused for that session (D179).
   **NEAR (D755, D756).** For an SDK of 0.4.0 or later (the partner sees in its console what its SDK hands out, D725),
   and only when `GET /v1/app` lists `near` in `walletChains` (an older API refuses a three-chain body), the record also
   carries the NEAR implicit account, the NEAR key's Ed25519 signature over the same statement with `chain` `"near"`,
   and the session signature covers `"hana-id/wallet-record-proofs/v2"` over the three. The record can't be taken for
   a NEAR transaction, delegate action or NEP-413 message: those are Ed25519 over a 32-byte sha256, the statement is
   longer and Ed25519 binds the exact message (`packages/core/src/wallet-record.ts`'s header). A user who signed in
   before NEAR, or whose record was missed, gets it at the next unlock: the vault sends the record once at an unlock
   unless the mark beside its record (`near|<record id>`: the session public key the API last answered `near: true` for,
   IndexedDB; deleted with the record, at a logout too) names this session, or the API answered `near: false` for this
   session less than 30 minutes ago (24 hours for a conflict, D763). Old SDKs never send NEAR: such a user simply has
   no NEAR row. The SDK gate is the vault's: the API takes a three-chain body from any holder of a live session.
   **Solana (D1099).** Only beside NEAR, in a build with the `solana` switch on, for an SDK of 0.9.0 or later, and only
   when `GET /v1/app` lists `solana` in `walletChains` (an older API refuses a four-chain body, and so does an API
   whose env has the Solana switch off, `SOLANA_WALLETS`, from the same manifest block): the record also carries
   the Solana address and the Solana key's Ed25519 signature over the same statement with `chain` `"solana"`, and the
   session signature covers `"hana-id/wallet-record-proofs/v3"` over the four (v1 and v2 bodies are unchanged). The
   statement starts with `h`, a message asking for 104 signatures, so it is never a Solana transaction message, and the
   message rule refuses any text starting with `hana-id` (`solana_message_reserved`), so it is never a Solana message
   the vault signs either (the module's header). An unlock resends it only
   with NEAR's resend; otherwise the next sign-in records it.
   **Sui (D1103).** The same way, with the `sui` switch (`SUI_WALLETS` on the API) and `sui` in `walletChains`: only
   beside NEAR, for an SDK of 0.9.0 or later. The Sui entry is the Sui address and the Sui key's Ed25519 signature over
   the statement with `chain` `"sui"`, sent as Sui's serialized signature (`0x00 ‖ signature ‖ public key`, 97 bytes,
   since a Sui address is a hash of its key), and the session signature covers `"hana-id/wallet-record-proofs/v4"` over
   all the body's chains (Solana's too when it has one; v1 to v3 bodies are unchanged). Sui signs a transaction or a
   personal message as Ed25519 over a 32-byte BLAKE2b digest, the statement is longer, so it is never either; the
   vault's Sui key signs nothing else but plain sends and personal messages the message rule accepts, which refuses
   any text starting with `hana-id` (`sui_message_reserved`).
2. **The endpoint (API).** The vault gate and its limits, ±5 min on `issuedAtMs`, both records verified, the session
   signature verified against the body's session key, `USER_ID_KEY` and `IDENTITY_SUB_KEY` present (D346), the session
   live on chain in the app's scope and on exactly that path (`get_session`, as the identity token reads it), then one
   D1 batch: the user of the path's account root with its three ids (below), both wallets (`first_seen_at` MIN,
   `last_used_at` MAX: the last login, not on-chain activity), the root's identity row (D313); then the NEAR wallet in a
   statement of its own, so a database before migration 0021 (whose CHECK refuses `near`) keeps the other rows; the
   answer says `near: true | false` (with `nearCode`); then the Solana wallet the same way, after NEAR's whatever its
   outcome (before migration 0052 its CHECK refuses `solana`): `solana: true | false` (with `solanaCode`:
   `no_migration_0052`, `solana_address_taken`, `internal`); then the Sui wallet the same way, after Solana's (before
   migration 0053 its CHECK refuses `sui`): `sui: true | false` (with `suiCode`: `no_migration_0053`,
   `sui_address_taken`, `internal`). The relayer asks `nearAccountUser(db, scopeId, accountId)`
   whether an implicit account belongs to a user of the calling app's scope (D757).
   **What "listed" means (D757, D762).** A NEAR account is listed for a user when a session of that user's account
   root, live on chain on that path when the record arrived, sent a record whose NEAR entry was signed by that
   account's key. It proves the session's holder also held the key; it does not prove Hana derived it (the API can't
   derive keys), so a client of its own can list any key it holds under its own user. Two rules bound that: at most one
   NEAR account per user and key index (a second, different one: `409 near_account_mismatch`, nothing written, and
   0019's unique index for concurrent writes), and at most one user per NEAR account in a scope (another user's record
   of a listed account writes its other rows but not the NEAR one, `near_account_taken`; the lookup answers null if two
   ever list one). An honest vault derives the same account for a path every time, so it never meets either. Stellar
   and EVM rows have the same meaning but neither rule (D762). Solana rows have both rules, NEAR's way (D1099): another
   address for the same user and key index is `409 solana_address_mismatch` (0052's unique index for concurrent
   writes), an address another user of the scope lists is skipped (`solana_address_taken`). Sui rows the same
   (`409 sui_address_mismatch`, 0053's unique index; `sui_address_taken`).
   **A user's ids (D346)**, all from the scope and the root's provider and sub: the **User ID** partners see, the
   identity token's `sub` (`u1_…`, `IDENTITY_SUB_KEY`, computed with core `identitySub`); its **Support ID**
   `HANA-XXXX-XXXX` (Crockford base32 of the first 5 bytes of the same HMAC); and the **internal id** `hu_…` (the uid
   under `USER_ID_KEY`, the ledger's pseudonym, D312), the row's key, for staff only. Without either key nothing is
   written (`directory_unavailable`).
3. **Identities (API, after the answer).** After a successful link relay, a fresh `get_account` of the account root
   rewrites the account's rows (members active or pending, removed ones `unlinked` / `cancelled`); after a successful
   `/v1/login`, a linked login reads the session identity's account fresh, a plain one reuses the login's standing read
   (the user's last seen, the root's row, a member's own row). Rows are per (scope, identity key) and move when a member
   joins another account; an older read never overwrites a newer row (D314).
4. **Reads.** Staff: `AdminRpc.listUsers` / `getUser` / `findUsers` (by wallet, User ID, internal id, Support ID or
   sub; a NEAR wallet by its 64-hex implicit account id, any case, D758; a Solana wallet by its address, base58 of
   exactly 32 bytes as typed, D1099; a Sui wallet by `0x` and 64 hex characters, any case) with all three ids, identities and subs; the email comes from the issuer's directory through D275's
   `DirectoryRpc`, joined on each identity's `directoryKey` (the admin Worker's Users screen, C8b: "Staff reads of the
   user directory" below). Partners: `ConsoleRpc.listUsers` / `getUser`
   for their org's scopes only, with the User ID (`u1_…`), Support ID, times, account kinds and wallets, never the
   internal id, a sub, an identity key or an email (D315, D346). The CLI: `admin user:list` / `user:find` with each
   identity's user (all three ids) and wallets, `user:find --address` / `--user` (D316).
5. **The Support ID shown to the user (C15, D395).** The `/v1/login` and `/v1/sessions` answers carry `supportId`,
   computed with the directory's own `directoryUser` from the session's account root (for `/v1/sessions` the chain's
   session path; for `/v1/login` the standing read or, with an automatic link, the root the link precheck judged), so
   it is the code `end_users.support_code` stores; absent without either key or without a confirmed standing. The
   vault keeps it with the session (in its IndexedDB record, across reloads) and gives it in `hana_status`,
   `hana_login` and `ready` to an SDK of 0.2.0 or later (`hana.supportId`; older SDKs' validators refuse an unknown
   key, D393) and in the approval popup's details, first (D808, `docs/integration.md`); it never computes one.

### Linking one person across a network's apps (D925; partner-platform spec piece P7, B6)

On a scope marked as shared, each app made after the mark gives a person a User ID and Support ID of its own (D919).
The mapping between them is revealed to two parties only: the owners of the org that owns the scope, in the partner
console, and Journear staff, in the Support ID lookup below. Never to a partner, a publishable key, a platform key or
an end user's session: no `/v1/*` route reads `end_user_apps` for anyone but the person's own session answers.

```
owner ─session─▶ console Worker POST /api/orgs/:org/users/link {query, purpose: panel | search}
                  0. the route matrix: an owner now (a viewer: 403, nothing counted or read); the console's
                     own flood limit (10/min a member); a frozen org: 403, recorded
                  1. API ConsoleRpc.linkUser                     RateLimiter console-link:<member> (60/h, 300/day) and
                                                                 console-link-org:<org> (1 000/day), before the read;
                                                                 past 30/h, 200/day or 500/week: one
                                                                 link_lookup_volume event a window (retried
                                                                 until written; the feed emails it)
                                                                 hot DB, one SELECT: end_users | end_user_apps by a
                                                                 whole User ID or Support ID, held to the org's marked
                                                                 scopes and live apps of the org on the person's scope
                  2. CONSOLE_DB audit_log users.link_view        target the person's audit reference (lr1_…, a keyed
                                                                 hash, never the ID); inserted only while the member is
                                                                 an owner now and the org not frozen (read in the
                                                                 insert); no row → no answer
                  3. the answer, rebuilt field by field          person's scope-level IDs, which code matched, per app:
                                                                 id, name, User ID, Support ID, first and last sign-in
```

- **The panel** ("This person on your apps", a person's detail on the Users screen of a marked scope) asks by the
  person's scope-level User ID when the owner presses for it; **the search** ("Find a person by an app's ID") takes any
  app's User ID or Support ID, or the scope's. Each is one recorded look-up; the panel only ever by the person's
  scope-level User ID.
- **No oracle**: whole values only; another org's person, an unmarked scope, a deleted app's code and a code nobody
  holds give the same `not_found` from the same statement; a Support ID (40 bits) two people of the org hold is
  `ambiguous` and names no one.
- **Telling the person** (D913 question 10): Passport Home's page of a wallet on a marked scope says that the company
  behind these apps can see which of them they use (with two or more apps), and labels the person's scope-level
  Support ID as Journear's own (`GET /v1/home/apps` `sharedScope`, on the person's own listing only).
- **Not built** (D913 question 4): any look-up from the network's backend.

### Support ID lookup (staff; C15, D276 as amended, D394–D397, D399)

Code: `packages/console-core/src/support.ts`, `apps/api/src/directory/support.ts`, `apps/admin/src/support.ts`, the
admin SPA's `/support` screen (`apps/admin/public/app.js`), `scripts/lib/admin-support.ts`. No migration of its own.

```
staff ─Access─▶ admin Worker POST /api/support/lookup {query, ticket, requestIds?, days?}
                  1. CONSOLE StaffRpc.recordStaffAction(support.lookup)   audit_log, org-less; no row → nothing read
                  2. API AdminRpc.supportLookup                            hot DB: end_users (support_code | token_sub |
                                                                           user_id), identities, wallets, apps,
                                                                           vault_shares, app_changes
                  3. USAGE_DB (usage_admin)                                usage.events by uid (events_uid_at) and by
                                                                           request_id; "ledger unavailable" without it
                     with ISSUER DirectoryRpc.get(purpose support_lookup)  each identity's address (≤ 20), the same
                                                                           ticket and Access JWT; audited by the issuer
operator ─ admin <env> support:lookup ─▶ the same reads: the API's D1 (private executor), the issuer's D1 (addresses),
                                          Neon as usage_admin (.secrets/<env>/neon-usage-admin.url)
```

1. **Input**: a Support ID typed any way (`HANA-` and dashes optional, any case), a User ID or an internal id. A wallet
   or a sub goes through the user search first.
2. **Code → users**: `end_users.support_code` (or `token_sub`, `user_id`), and since D925 an app's own code
   (`end_user_apps.support_code`, `app_sub`), every match listed (40 bits collide; at most 10 in full, `truncated`
   beyond), each saying whose code it is (`matchedBy`: the scope's or that app's); each match's internal id is its
   ledger uid. On a marked scope each match also lists the apps the person signed in on with each app's IDs
   (`userApps`).
3. **Per match**: its ids, identities (with subs; the admin route joins each `directoryKey` with `DirectoryRpc.get`
   for the email, audited by the issuer as `support_lookup` with the lookup's ticket and request id (D399); the CLI
   joins the issuer's D1), wallets; the scope's apps; the shares not past
   `abs_expires_at` (the account root's path at each key index); the apps' `app_changes` in the window (30 days by
   default); the ledger's ok `login`, `session` and `derive` events by uid (at most 400).
4. **Errors** come only by the request IDs the partner's escalation gives (every outcome; `byMatch` when the event
   carries a match's uid): the ledger keeps a uid on ok events only. The partner has them from the SDK's errors: the
   vault keeps the request ID of the API answer a port error came from and sends it as `data.requestId` to an SDK of
   0.2.0 or later (`HanaError.requestId`; D405). Consents aren't shown (browser storage, D23).
5. **Partners** have no lookup: they see the code beside the User ID on their Users page (D310, D346).
6. **Erasure**: `uid-erase` (D361) deletes the account's directory rows and NULLs its uids, so the code resolves to
   nothing afterwards.
7. **The screen** (`/support`): the query, the ticket (required, the issuer's rule), the request IDs and the window
   are typed in and kept in memory only (no URL, no storage); the Users search sends a Support ID there (run at once
   when it carries a ticket) and each wallet-directory user's block links to it by User ID; "Wallet directory only"
   still asks `POST /api/users/find`. No export.

### Staff reads of the user directory (the admin Users screen, batch C8b)

`docs/batch-c-spec.md` "Users and Support ID"; D275 (confirmed 2026-11-05), D388–D392. Staff only: no partner Worker
binds the issuer, and nothing partner-facing names the directory (source and config tests).

1. **Search.** The SPA posts `{q?, provider?, appId?, sub?, unverifiedOnly?, cursor?, ticket?}` to `POST
   /api/users/search` (POST: no address in a URL). The admin Worker has checked the Access JWT and the staff list
   (`access.ts`) and forwards the same JWT with the filters to `ISSUER.search`.
2. **The issuer's own check.** `DirectoryRpc` verifies the JWT against the admin application (`ADMIN_ACCESS_*`,
   `@hana-id/oidc`) and its email against `ADMIN_STAFF_EMAILS`; that email is the actor. A refusal reads nothing.
3. **Read limit, then audit and read in one batch.** The staff member's `RateLimiter` object (`staff-dir:<sha256 of
   the email>`) grants up to the page's rows from a sliding 5-minute window of 300 records and 30 calls, of which 5
   broad searches (no index narrows them: a part of an address, a sub alone, a filter without a full address; every
   narrow read names its index in the SQL, `INDEXED BY`; D951; the window's grants are
   one stored list, checked and written in one synchronous call on the object's own clock, so concurrent reads can't
   pass any; every call counts, found or not); then one D1 batch inserts the `email_admin_audit` row
   (`user_search`, the ticket if given, `detail` with the filters, the address term as a keyed hash and the row count)
   and runs the SELECT. A failed insert returns nothing. The rows not returned go back (settle). Past the limit:
   `rate_limited` with which limit and when a read fits again (nothing written); the admin Worker answers `429` with
   `retryAt` and `limitKind` and emails nobody. The
   UTC day's count only alerts: when a settled read takes it past 2 000, the staff member's limiter object claims the
   day's alert in its storage and emails the security alias itself from its alarm, once per staff member and day,
   retried with back-off for about a day until the provider accepts it (no later read needed, the read not slowed;
   the Email issuer page shows "still trying" within about 30 minutes of failures, and `directory_alert_not_sent` and
   its count if it never goes).
   `GET /api/me/directory-reads` (the SPA's Your account page) reads the staff member's own counts
   (`DirectoryRpc.readCount`): nothing counted, no audit row.
4. **Open one identity.** `POST /api/users/get {provider, sub, ticket}`: the ticket is required (refused before any
   call). In parallel `ISSUER.get` (audited `user_view`, one row of the read limit) and `AdminRpc.findUsers({query: sub,
   provider})` (the wallet directory: User ID, Support ID, internal id, identities, wallets per scope); then
   `AdminRpc.appNames` for the apps' names, and per scope (at most 8) `get_identity` and, in an account, `get_account`
   from the admin's NEAR RPC with the block height. The path is the identity's own (`own`) or its account root's
   (`member`, `pending` from `effective_at_ms`); a failed read is "chain unavailable", never a guessed path. All of
   it inside one call budget of 40 (D380's numbers).
5. **Audit view.** `GET /api/audit` adds the issuer's rows (`ISSUER.auditSince`, newest first) beside the console's
   audit and the app changes.

### Login, two transactions (split path)

`POST /v1/sessions` then `POST /v1/derive` with counter 1. Used today by `apps/smoke`'s direct page (Google's implicit
flow, `scope=openid` only, D271; partner origin, `pk_test_`, dev env only: `apps/api/src/origins.ts:68`). The vault keeps it as a `loginFlow: 'split'`
constructor option (`packages/web/src/vault/login.ts` `split()`), not wired to any build or env flag, until the ship
gate decides. A sign-in with no wallet yet never takes it, whatever the option: `/v1/sessions` opens no new wallet.

`/v1/sessions` (`handleAppEndpoint`, `handlers.ts:251`): gate → shape (`scopeId` from the client is refused; the app's
D1 scope is used) → RS256 + claims → claim allow-list, always (`400 token_has_pii`, nothing relayed; D271) → nonce
recompute → the session key's proof of possession (D137: `signature` over
`sessionMessage(0, "hana-id-create-v1:" ‖ sha256(session nonce preimage))`, signed by the vault's `split()` and the
smoke page, relayed as `create_session`'s `signature`; contract v3 requires it, v2 ignores it) → `checkClientScope`
and `session_key_in_use` in parallel → relay `create_session` (100 Tgas) → cache the session view 10 s.

### Explicit links (`POST /v1/link`, `/v1/link/cancel`, `/v1/link/unlink`)

`apps/api/src/links.ts` (batch 6; the web calls them from batch 8): from the vault or the auth origin only, gate kinds
`link` / `link-change` (adds and removals in separate windows) → the tokens verified and in the app's scope → the
contract's nonce and state rules from fresh chain reads (`link_new` / `link_account` / `link_change` over the account
root, the epoch, has-wallet, room, who may cancel or unlink) → for an add, the check before a new wallet ("One wallet per
person: the API's side", D1234) → relay `link_identity` (250 Tgas), `cancel_link` or
`unlink_identity` (150) through the session pool → revoke the account's vault shares in every app of the scope (the
root path at `key_index` 0..63, D233), so its other devices sign in again → after the answer, the wallet directory's
identities from a fresh `get_account` of the root ("Wallet directory", D314).

### Derive (`POST /v1/derive`)

`handleAppEndpoint` (`handlers.ts:251`): gate → shape → Ed25519 signature over `sessionMessage(counter, ckdPayload)`
(`apps/api/src/session-crypto.ts:57`) → hold `(session key, counter)` in this isolate → `precheckSessionUse`
(`session-use.ts:57`): session exists, is the app's scope, unexpired, `used < max_uses`, `counter ≥ used + 1` and `≤
max_uses` (409 `counter_used`, `session_exhausted`, `counter_out_of_range` with `nextCounter`); a cached view that
would refuse is re-read fresh before refusing → optional BLS precheck → relay `derive_key` (60 Tgas) → count the use
in the cached view. A counter ahead of `used + 1` is still relayed (it may succeed once earlier ones land).

### Key persistence across reloads

`'session'` mode only (app setting `persistence`, default `'session'`, `apps/api/migrations/0003_vault.sql`). The
session has `max_uses = 1`, so once the login's derive is spent, the share is the only way back to the key.

Share creation, `POST /v1/vault/shares` (`apps/api/src/vault/endpoints.ts` `createShare`), sent by the vault right
after it reported the login (D79):

1. The vault gate (`endpoints.ts` `vaultApp`, `vaultLimits`): app known and active (the app row cached per isolate
   for 30 s, `apps/api/src/app-cache.ts`, D78), `Origin === VAULT_ORIGIN`, `x-hana-parent-origin` allowed for the app,
   no `scope_conflict`, vault limits (60/min per IP per app, a per-location binding; then 10 × plan `per_minute` per
   app on the `app:<id>` object; the share actions' 10/min per share, a per-location binding, comes after the body
   check; D95).
2. `VAULT_KEK` loaded, else 503 `vault_key_unavailable`. App `persistence` must be `'session'` (409 `persistence_off`).
3. Signature by the session key over the vault message (shareId zero, counter 0, payload
   `"share" ‖ borsh(parentOrigin)`; `apps/api/src/vault/message.ts`).
4. `get_session` straight from RPC (no cache), retried every 300 ms for up to 2 s: live, the app's scope,
   `used === max_uses` (`endpoints.ts:151`).
5. Insert with `UNIQUE(session_pk)`: one share per session key. `K_s` (32 random bytes) is stored only as `share_enc =
   iv ‖ AES-GCM(VAULT_KEK, K_s, aad = share_id ‖ app_id ‖ session_pk)` (`apps/api/src/vault/kek.ts:77`).
   `abs_expires_at = min(session expiry, now + session_ttl_ms)`, `idle_until = min(now + idle_ttl_ms,
   abs_expires_at)`. `K_s` goes back to the vault once.

The vault writes an IndexedDB record `hana-vault/records` keyed `<signer>|<appId>|<scopeId>|<keyIndex>` holding the
non-extractable session `CryptoKeyPair`, `shareId`, counter, addresses, and `ct = AES-GCM(K_s, PRK, aad)` with the AAD
of `recordAad` (`layouts.ts:143`; `packages/web/src/vault/record.ts`), then zeroes `K_s`.

Unlock on reload or new tab, `POST /v1/vault/unlock` (`apps/api/src/vault/endpoints.ts`, `settingsRefusal`): the
vault gate as above, then the per-share limit 10/min → share looked up by `share_id AND app_id` (another app's share is 404; the app's settings row is read beside it since 2026-12-09, D78's dated line, and judged where it always was) → if the share's partner origin
is no longer allowed, mark revoked, 410 → the app's settings as they are now: `persistence = 'none'` revokes the share
(410 `share_revoked`), and the share ends at `min(abs_expires_at, created_at + current session_ttl_ms)` (410
`share_expired`; the stored expiry is lowered) → vault signature with `counter = n + 1` → unwrap `K_s` (before the
counter moves) → one atomic `UPDATE … WHERE counter = n AND now < idle_until AND now < abs_expires_at AND revoked_at
IS NULL` that re-checks persistence and the TTL cap in the same statement, caps `abs_expires_at`, slides `idle_until`
to `min(now + current idle_ttl_ms, the cap)` and re-wraps under the current KEK if needed
(`apps/api/src/vault/shares.ts`, `advanceShare`) → `{ks, counter, idleUntilMs, absExpiresAtMs}`. No chain RPC on the
request while the floor row is fresh (D1162 part B's session read, when due, starts after the answer). Errors: 404 `unknown_share`, 409 `bad_counter {expected}`, 410 `share_expired`
/ `share_revoked`, 503 `sessions_floor_unavailable`. A 410 means a full login, never a derive.

The owner's "end every session" (D1077, migration 0050; `apps/api/src/vault/floor.ts`, `floor-sql.ts`): the share row
is read with the stored copy of the contract's `sessions_valid_from_ms` beside it, in the same statement (the
`sessions_floor` row, one per signer). A share whose session was opened before it (`session_opened_at`, the chain's
open time written when the share is made; a share without one is judged as cut off while `created_at` < floor +
7 days + 2 min) is revoked with its key blanked and answered 410 `share_revoked`, and the same condition is in the
`advanceShare` statement, so a raise between the read and the counter move still refuses. The row is refreshed by the
API's cron each minute (`refreshSessionsFloor`: `get_config` from every RPC provider on its own, the highest good read
wins, never lowered), which then sweeps the cut-off live shares in pages (`sweepFloor`, one `sessions_floor_raised`
security event). Staff's "refresh now" runs the same job (`AdminRpc.refreshSessionsFloor` through the admin Worker's
`POST /api/sessions-floor/refresh`, `admin <env> floor:refresh`; audited). A row 3 to 15 minutes old is used at once
and refreshed behind the answer (`waitUntil`); a row older than 15 minutes, or none, makes the request read the chain
itself (its own `floorRead` phase, 1.5 s in all) and with no good read answers 503 and changes nothing.
`share-status`, Passport Home's device list, a consent's register and its status read the same condition. Share creation reads `get_session_opened` beside `get_session` and refuses (404 `unknown_session`) a
session the stored floor already cuts off.

A share follows its session on the chain (D1162 part B, migration 0060; `apps/api/src/vault/session-check.ts`): the
unlock's or wake's `advanceShare` claims a background read when none was claimed for 15 minutes
(`SESSION_CHECK_EVERY_MS`; `vault_shares.session_checked_at`, and `session_check_counter` naming the claiming move, so
of moves that see the same clock only one claims; a share never claimed counts from its `created_at`). The claim is a
SET of that one statement: no added statement and no chain call before the answer. Once the answer is given
(`waitUntil`), `checkShareSession` reads `get_session` for the share's session key at `final` (3 s per provider,
through the env's failover client). A well-formed `null` (revoked, below the owner's floor, or cut off per wallet:
contract layout v7; also a session pruned after its expiry), read in a block under 60 s old and newer than the
share's `created_at` (the block's time read from the same provider, only on this path), revokes the share with
`markRevoked` (its key blanked), so the next unlock, `share-status` and the
share's consents read it as revoked; a live session changes nothing; a failed or malformed read changes nothing and
keeps its claim. One `get_session` view per share per 15 minutes at most, behind unlocks and wakes only. Logs:
`share_session_ended` (warn), `share_session_check_failed` (warn; `code` the transport's reason, `rpc_error`, `internal`, `malformed`,
`old_block`, `block_before_share`, `no_block_time` or `block_<reason>`; `error` with `storage_unavailable`). The claim is
made only when the request has an execution context to hand the read to. Keep `get_session`'s
`null` meaning "can't derive": the API ends a vault share on it (no comment in the contract's source, since any
`contracts/hana-signer/src` change makes `deploy:all` ask for an upgrade).

`/v1/vault/touch` follows the same settings rules and slides `idle_until` without returning `K_s` (the vault sends it
at most every 10 min after an approved signature, `TOUCH_EVERY_MS`). The hourly cron deletes shares past
`abs_expires_at` or revoked once they are older than 7 days (24 h before D1008; dead shares are the identity token's tombstones, D178) and
re-wraps up to 2000 rows from `VAULT_KEK_PREVIOUS` (`apps/api/src/vault/cron.ts:63`).

In-memory idle limit (D55, D967; `packages/web/src/vault/vault.ts` `memoryIdleMs`, `goIdle`, `wake`): every request
that uses the key (signing, export, revoke-other-devices, an auto-approve consent request) restarts a timer of
min(the app's `idle_ttl_ms`, `MEMORY_IDLE_MAX_MS` = 2 h). The 2 h is the vault's own constant, not a setting: the
server share's idle limit stays the app's `idle_ttl_ms`, which by default is as long as the session;
reads (status, `eth_accounts`, `stellar_getAddress`, `hana_autoApproveStatus`) don't, so polling can't keep PRK, and
every use re-checks it on the server-corrected clock (a throttled timer can't keep PRK). When it passes, PRK is
zeroed. In `'session'` mode the session goes dormant: the vault keeps only the addresses, expiry and share id and this
tab's last known consent, still answers status, addresses and auto-approve status (from that consent: its counters may
lag other tabs' auto-signs) without unlocking, and before the next request that needs the key unlocks the record again
(one `/v1/vault/unlock`, same share only; no sign-in, nothing shown). That unlock is a **wake** and says so
(`wake: true`, signed under its own action name, D971): any request from the partner's page can cause one, so the API
answers it as an unlock but counts it as nobody's use: it slides no idle limit and writes no last-use time. If the API says the share is gone (its own idle
or absolute limit passed, it was revoked or is unknown) or the record is gone or another session's, the session ends
with `sessionExpired`, as it does when the counter can't be written after the API answered (storage). If the API
gives no answer to the call (the network, nothing within 15 s (`UNLOCK_TIMEOUT_MS`, which a page load's unlock has
too), a 5xx, a 429, a response that isn't its JSON, which deletes no record on a page load either), the session
stays dormant, the request is refused with
`api_unavailable` (`data.reason: 'share_unconfirmed'`) and the next request tries again, at most one attempt per 5 s
(D967: a tab left alone is not signed out by an outage). A dormant session also ends at
`expiresAtMs`, on logout and on a `revoked` broadcast for its share, and it asks the API nothing in the background
(no `share-status` read). In `'none'` mode, and for a session whose share was never made, the in-memory limit ends
the session.

**The limits a new app gets (D967):** 23 h 50 min for both, `session_ttl_ms = idle_ttl_ms = 85,800,000`
(`DEFAULT_SESSION_TTL_MS`, `DEFAULT_IDLE_TTL_MS` in `packages/console-core/src/types.ts`; before D967: 12 h and 2 h).
The three writers that insert an app name both columns with those constants (`apps/api/src/changes/admin.ts`,
`apps/api/src/platform/ops.ts`, `scripts/lib/admin-sql.ts`); the columns' own DEFAULTs in migration 0003 (still 12 h
and 2 h: SQLite can't change one without rebuilding `apps`) are reached by no writer, which
`apps/api/scripts/test/hot-db-reads.test.ts` holds (the Playwright stack's seeds use the constants too). Migration
0036 sets the same values on every existing app that isn't deleted (data only, no ledger row). 23 h 50 min is the top
of the range an app may choose (1 h to 23 h 50 min; idle from 15 min to the session length) and 10 minutes under the
contract's 24 h cap (in an env whose manifest has `longSessions.enabled`, D1008, on in sandbox-dev only, D1074: 1 h to 7 days less 10
minutes, 10 minutes under the v6 contract's 7-day cap; the API serves every app's length held to the env's limit,
`effectiveSettings`, and no default moved). The on-chain session is asked for the same length, so the share, the record and the session end
at the same moment. With both limits equal, a share's `idle_until` equals its `abs_expires_at` from creation and no
unlock or touch moves it: a browser left alone for 23 hours still unlocks with one `/v1/vault/unlock`, on a page load
or, in a tab that stayed open and went dormant after 2 hours, before the next request that uses the key. A
`'none'`-mode session ends after 2 hours unused, as before. An app whose owner sets an idle limit under 2 hours gets
that limit for both the key in memory and the share, so there a dormant tab's next use is a new sign-in. The trade-off is in `docs/security.md` ("How long a
browser stays unlocked").

**A share's last use is stored (D971, migration 0038).** With the idle limit as long as the session, the slide of
`idle_until` no longer says when a browser was last used, so the share's row holds two times, both the API's clock,
both written only inside the statement a signed vault call already runs (`apps/api/src/vault/shares.ts`
`insertShare`, `advanceShare`; `consent-store.ts` `advance`):

| Time | Written by | Read by |
|---|---|---|
| `last_opened_at` | the sign-in (share creation); each page load's unlock | Passport Home |
| `last_approved_at` | the sign-in; the touch after an approval a person pressed (at most one per 10 minutes and tab; a press inside that window is reported by one delayed touch at its end; at once after any unlock and while the API says the consent is `idle`; given up after 15 s; sent once more after 30 s if the API gave no answer; never signed once the press is over 10 minutes old); an Allow of auto-approve (the register's counter move) | the auto-approve person check; Passport Home |

A quiet tab's wake, an auto-signature, a status read, a share check, an identity token, a consent's stop and a
sign-out write neither. Passport Home's "Last opened or approved here" is the later of the two
(`apps/api/src/home/devices.ts` `lastUsedAt`; for a share from before the migration, D610's estimate from the slide).
The person check reads `last_approved_at` alone, because a page can open the app by itself (a reload, a new frame)
but can't press anything in Journear's window: `GET /v1/app`'s `consent` reads `'idle'`, not `'active'`, once
`now ≥ last_approved_at + min(idle_ttl_ms, 2 h)` (`consentStatus`, `personRecent`; `AUTO_APPROVE_PERSON_MS` in
`@hana-id/core/home`). The vault auto-signs only on `'active'`; on `'idle'` nothing is auto-signed and nothing
ends: every request, covered or not, goes to the normal approval window, and one Approve there is told to the API at
once and makes the consent `'active'` again, with no sign-out and no new Allow (`packages/web/src/vault/vault.ts`
`sign`, `confirmConsent`, `maybeTouch`; the Tech Lead's decision of 2026-12-07, D971). The request right after an
approval waits for that touch and asks again. A request the live consent covers that is asked only because of this
pause carries `autoApprovePaused: true` in its `hana:approve-request`, and the window shows one line for it:
"Auto-approve is paused. Approving this turns it back on." The vault decides it (`coveredWhileIdle`, `pausedLine`;
`tryAutoSign`'s `'paused'` for a sign-in that isn't saved) and answers again when the request is put on screen, so
requests waiting together each show it until an Approve has been reported; the window never infers it, and nothing
signed, the digest or the Approve guard depends on it. A sign-in that isn't saved (`'none'` mode, or storage refused) has no
share and no stored time, and the API answers `'active'` for its consent: there the vault applies the same rule to
its own memory of the last press in that tab (the sign-in, a pressed approval, an Allow; `personSeen`), read in the
same step as the signature: no auto-signature once `max(wall time, monotonic time)` since that press reaches
`min(idle_ttl_ms, 2 h)` (`tryAutoSign`, `personHere`). No request, read or timer moves that time
(`docs/security.md` has the bound and what is not covered).

### Signing: approval popup vs auto-approve

Code: `packages/web/src/vault/` (queue, signing, policies), `packages/web/src/auth/approve-page.ts` (popup),
`packages/web/src/client/ethereum.ts` (EIP-1193), and the `@hana-id/core` pieces named here.

| Tier | Methods |
|---|---|
| Silent | `hana_status`, `stellar_getAddress`, `eth_accounts`, `eth_chainId`, `getNetwork`, `hana_logout` |
| Popup unless an accepted auto-approve policy matches | `stellar_signTransaction`, `stellar_signAuthEntry`, `eth_signTransaction` (and `eth_sendTransaction` via it), `eth_signTypedData_v4` |
| Popup every time | `stellar_signMessage`, `personal_sign`, and every NEAR request: `near_signTransaction`, `near_signMessage`, `near_signDelegateAction` (`NEVER_AUTO_APPROVED_KINDS`, `packages/core/src/approval.ts`; no policy format covers NEAR, D722); `solana_signTransaction` (D1095: never auto-approved at first); `solana_signMessage` (D1104); `sui_signTransaction` (likewise); `sui_signPersonalMessage` (D1112); `evm_sendSponsored` (D839; no policy is read for it, see "EVM gas sponsorship: the vault and the SDK") |
| Per app `raw_sign` | `hana_signRaw`: `'off'` → 4100; `'approval'` → popup with the raw warning, never auto-approved. The vault re-reads `rawSign` from `GET /v1/app` before each raw request when its last check is 10 s old (as for the policy); `'off'` there stops raw requests in that tab until a reload, and a failed re-read refuses (`api_unavailable`, `raw_sign_unconfirmed`). A `personal_sign` or `stellar_signMessage` whose message is a blind hash follows the same setting and the same re-read (below): `'off'` → 4100 `hash_message_off`; `'approval'` → raw signing's red window |

Test apps (D39, `packages/core/src/networks.ts`): for a `pk_test_` key the vault refuses, before any popup or
policy, a Stellar transaction or auth entry for the public network's passphrase, an EVM transaction on a chain outside
`TEST_EVM_CHAINS`, and typed data whose domain `chainId` is outside it (4100 `mainnet_not_allowed`). Messages, typed
data without a `chainId` name no network and pass. Raw requests are refused outright for test apps (4100
`raw_not_allowed_for_test_apps`, whatever `raw_sign` says): a raw digest can be a mainnet transaction's hash.
Sonic testnet (14601) is on `TEST_EVM_CHAINS` ("Sonic (test network)", coin S); Sonic (146) is only in
`KNOWN_EVM_MAINNETS` ("Sonic (mainnet)"), so a test app is refused there. The retired Sonic Blaze testnet (57054)
is on neither list (D1197): a test app refuses it like any unknown chain.

Blind hash messages (D1145, design D1139; D1147): a `personal_sign`, `stellar_signMessage`, `solana_signMessage` or
`sui_signPersonalMessage` whose message is a blind hash follows the raw-signing rule. `isHashMessage`
(`packages/core/src/decode/message.ts`) says a message is one when it is exactly 32 bytes, whatever they read as, or
readable text that, trimmed, is only a 32-byte hash in hex (`(0x|0X)?` and 64 hex digits, any case). That is the form
on-chain EIP-191 checks take (`toEthSignedMessageHash`: Safe owners, ERC-4337 accounts, Sodax's MPC relay for Monad
withdrawals and borrows). A Stellar message is one also when its text is exactly a 32-byte hash in canonical standard
base64 (`isBase64HashText`, `isStellarHashMessage`: 44 characters, the standard alphabet, the last data character's
unused bits zero, one "="; not trimmed, so whitespace, 43 or 45 characters, the URL-safe alphabet, other padding and
base64 of 31 or 33 bytes are not). Solana and Sui sign only readable text, so for them the rule reads the text the
window shows: a Solana off-chain message's body, else the whole message (`solanaMessageText` in `solana/message.ts`,
`isSolanaHashMessage`, `isSuiHashMessage`); there, text that is canonical base58 (the Bitcoin alphabet) of exactly 32
bytes is a hash too (`isBase58HashText`: 32 to 44 characters, checked before decoding; not trimmed; it must decode to
32 bytes and spell them back exactly), so a
bare Solana address is treated as a hash; their own message rule refuses first (32 bytes that aren't text stay
`solana_message_not_text` / `sui_message_not_text`). Every other message, readable or not, keeps its window (other
unreadable bytes the amber one). A test app's blind hash is refused before any popup and with no API read, the
real-money demo on or off (4100 `hash_message_not_allowed_for_test_apps`, `TEST_APP_HASH_RULE`); a live app's needs its
`raw_sign` at `'approval'` (else 4100 `hash_message_off`, `HASH_MESSAGE_OFF_RULE`; the vault re-reads the setting as
for a raw request: `isBlindHashRequest` in `networks.ts`, `approvalSubject` in `vault/signing.ts`). With raw signing
off, a raw request or a blind hash message is refused before a dormant session wakes (`refuseEarly` in `vault.ts`,
D1147): no unlock, no key read, no popup; a setting last known as on but checked more than 10 s ago is re-read first
(GET /v1/app needs no key), and a failed re-read refuses there too; `sign` reuses that read while it is fresh and
reads again when the wake took it past 10 s. With it
on, the approval window classes the message again from its own bytes and shows it exactly as raw signing (its title,
red box and note; the bytes only in the details; never as text); it is never auto-approved, and the signature is
unchanged (`personal_sign`'s, SEP-53's, Solana's or Sui's of the bytes). `mainnetOfRequest` still answers null for it:
a hash names no network. The partner client refuses a test app's blind hash itself before any window opens
(`client/ethereum.ts`, `client/stellar.ts`, `client/solana.ts`, `client/sui.ts`); the vault's answer is the one that
counts. NEAR (NEP-413, which names its recipient) is not covered. NEAR
(D726): a test app's `near_signTransaction` or `near_signDelegateAction` for `mainnet` is refused the same way (the
mainnet demo never covers NEAR). The
EIP-1193 provider refuses switching to or
adding such a chain, and `eth_sendTransaction`/`eth_signTransaction` on one, before anything is filled. Every
approval and consent screen of a test app says Journear Passport signs only for test networks (`testApp` in the popup messages);
with the mainnet demo on, as the vault last read it, the note says what the demo signs instead (`mainnetDemo` in the
same messages, shown only by a dev testnet build). The vault's launcher says whether it can be clicked in a port event
of its own, `launcherKind {clickable}`, sent just before each `ui` show (`ui` keeps exactly its two fields, which
shipped SDKs require): false for the 3-second "Signed by Journear Passport under …" notice, which the SDK passes on as the
`launcher` event's `clickable` (D572).

Approval (D99): a signing call made in a click opens `{authOrigin}/approve?from=partner&v=<vault frame>` in that click
(`packages/web/src/client/approval-window.ts`, synchronously, with user activation, unless an approval popup is
already open) and sends the request flagged `popupOpened`. The popup finds the vault as the login popup does
(`opener.frames[v]`, origin and window checked both ways); the vault adopts it for the head of its queue, holds its
launcher up to 3 s for that hello, and tells a popup that showed nothing to close (`hana:approve-close`) when the
request was auto-approved or refused. A window whose files failed to load reloads itself once before any hello (D1118,
"When a window's files fail to load"); its hello then comes a second or two later, and the launcher, if it came up,
hides again on it. Without activation or with `window.open` null (Safari after an await), the
vault queues the request and shows its launcher, whose click opens `{authOrigin}/approve` from the vault. Either way
the popup decodes the bytes itself (`decodeApprovalRequest`, `packages/core/src/decode/request.ts:71`; EIP-712 through
`normalizeTypedData`, `packages/core/src/typed-data.ts:266`), guards Approve (`approve-guard.ts`: 1 s after render,
1 s after focus, then a mouse move, a touch or pen press, or Tab/an arrow key; the arming gesture never approves;
decisions D36; a line under the buttons says what to do meanwhile, `guard-hint.ts`, D878), and returns `approvalDigest` (`approval.ts:215`; empty network context for messages, typed data and
raw, which the popup says count on every network, D35; a message's window shows the headline, then "The message" and
the message, then a note in blue, which for a test app also carries the test-app advice in one box, D886; since D1007
piece 1 the note says "Read all of this. Sign only if you agree. It counts everywhere, not only in {App}." and the
"every network" fact is the first line of the fold for a message the window reads, `noNetworkFold`; a message it can't
read and raw signing still say it in view). On an Ethereum-style transaction, sponsored action or typed data with a
"Network" row, the "Your account" row has no "(Ethereum-style)" (D1007 piece 1); every other window keeps the chain's
name there. After an approved request the window says "Go back to {App}." (an allowed consent: "You
can go back to {App}."). When a request or consent screen replaces an earlier one in the same window (the next queued
request after an answer, a follow-up in a kept-open window, one sent in place of another), screen readers hear it from
one polite live region (`approve-page.ts` `ANNOUNCE_ID`, `#approve-announce`: `role="status"`, `.sr-only`, so out of
the layout; made empty before any screen, after `#app` so `d.show` never replaces it), in the screen's own words only
(`announcementOf`, joined by ". "): the title first (the request's headline, else the consent's `h1`, else the
refusal's line for a request the window can't read), so an app's name can't pass for a boundary by ear; then "From
{App}" and the pill's "Request 2 of 3" when shown; then the risk in view, which the title alone would hide: the lead of
the red box and of the amber box (which has no role of its own), and on the automatic-approvals window its red lines
or its refusal line; nothing folded in the details. The window's first screen isn't announced (it is read as the
window opens); an answer and each new screen (`replaceCurrent`) empty the region first, so the same words are said
again; nothing moves focus (never onto Approve or Allow), and the guard and D1049's red form are unchanged by it. The popup's layout (D808–D813 as amended by D974 on 2026-12-07, the "at a glance" layout; `render-approval.ts`
`renderApproval` over `summarizeApproval`, `packages/core/src/decode/summary.ts`): who is asking (`requestHeader`:
a fixed 40 px tile with the name's first letter, or a wallet mark, under the app's logo when it has one, `appTile`;
the name, `appTitle`, and website; for a test app, at the header's right edge on the name's first line, in a
right-hand column of Journear's own with "2 of 3" under it, the test-app badge "Sandbox" (2026-12-08, the word, the
place and the build the Tech Lead's: the header a grid in `approval.css`, classes `with-badge` and `queued`; `approve-page.ts` `TEST_APP_BADGE`, `testAppMarks`,
`testAppRequestKind`; the system's neutral badge, since the security review of PR 232 its own element after the
name's paragraph in a `div.app-line`, its word hidden from screen readers, which hear, starting with that word and
naming Journear Passport, what it means for this request: "Sandbox, marked by Journear Passport: test app, test money
only" on a request limited to test money, the demo off; "…: test app, don't keep real money in this account" for any
other request of a test app, one the window can't read and the error screen; "…: test app with Journear's
real-money demo" with the demo on; Passport Home's app rows use the same word, `home-page.ts` `TEST_APP_WORD`, read
"Sandbox: test app" in a row's name; an app's name can't hold the badge's words: console-core
`test-app-words.ts`, refused at save time and shown as "Unnamed app"); a "2 of 3" pill read "Request 2 of 3" when more are
waiting (with the queue-line switch on, D1056, a last row under it: "2 more after this." / "New request.", the section
"The line for queued requests"); on every request window, the error screen too; the consent window keeps its "From {App}" box and its test-app
note in view), then, **since the Tech Lead's decision of 2026-12-09 (D976, "go with option 2")**, one compact block of
the rows "Your account" (the page's `accountValue`: the short account and its chain family) and "Network"
(`dl.jp-kv.facts.account-facts`, first in `.request`, rows 2 px apart, no rule above (the header's box is its edge),
its rule below with 8 px on each side; NEAR messages and other requests naming no network show the account only), so
nothing below it (boxes, cards, the test run) can push them off the first screen (the e2e specs measure them at 420 ×
680 and 403 px wide in every preview scene, 101–142 px, 140–201 px with a long app name and origin, and in the
approval specs' windows), then a short title built only from the decoded request (`summaryTitle`: the
headline without "{App} wants to", "Send 0.1 NEAR to bob.testnet"), then right under it one red box (D814: the most
serious red item in full, its first sentence in bold, every other as a short bullet, except a control bullet whose
step's own line is in view (`shownSteps`)) holding every red banner and danger line (account control and each
operation's or action's red line, D110, D723; the summary's red spend warnings; raw signing; the "Journear can't check
what this does" line without its bracketed reason, D810, D974), then the amber box likewise (the spend warnings: ERC-20
`approve` and `increaseAllowance`, `setApprovalForAll(true)`, EIP-2612, DAI and Permit2 typed data checked strictly,
SEP-41 `approve` anywhere in a Soroban authorization, NEP-178 `nft_approve`, red at no or no practical limit, D811;
NEP-413's recipient lines). Then the "What changes" card (D974, `movementsCard` over the summary's exact `movements`:
groups "You send", "You get", "You allow"; one row per movement with a lettered disc (with the logos switch on, D1244, the coin's logo over
the letter, below), the token (a listed one with
"Real USDC, checked by Journear", with that switch on a bridged or wrapped one with "On Journear's list" and no check mark, an unlisted one as "Unlisted token" and units), the amount ("−" red, "+" green, "at
most", "at least", "up to", "No limit", "and maybe more"), each row a `role="group"` named "You send 25 USDC"; then
the recipient, spender or program whole, or "Your account"), for an EVM coin send, an ERC-20 `transfer`, a listed
ERC-20 `approve`, NEAR transfers, one standard `ft_transfer`, a Stellar payment from the user's own account or a path
payment from and to it, and coin (more than NEAR's one-yoctoNEAR deposit) sent with a call Journear can't read ("and
maybe more", only under its "can't check" line); since D974's second pass (2026-12-08, `exactMovement`'s helpers
`evmCallMovements`, `typedDataMovements`, `stellarOpMovements`, `nearMovements`) also a listed token's `transferFrom`
from the user, `increaseAllowance` ("a further"), `setApprovalForAll(true)` ("All your collectibles"), ERC-721/1155
transfers from the user (a "#" disc, "Item {id}"), EIP-2612/DAI/Permit2 signatures for listed tokens on a named
network, sponsored batches of modelled calls without the setup, NEAR `ft_transfer_call`, `nft_transfer`,
`nft_approve` and several modelled actions, Stellar account creation, path payments to others (a "They get" group,
`arrive`, at least), Soroban `transfer`/`approve` whose authorization is exactly the call, and several modelled
operations. Inside each group, each counterparty's rows (in the order of the bytes) are followed right away by its
own labelled row ("To", "Who can spend it", "Who can take it/them", "Program" for coin attached to a call or a
`*_transfer_call` receiver), an address an earlier group named by its short form, "(written out above)"; a row's
accessible name ends with its counterparty (`movementWho`); "They get" is unlabelled only for one path payment's one
recipient. A one-time Permit2 transfer has no "now or later"; an expired Permit2 signature has no card (the page's
clock, `SummaryContext.nowMs`). The rows are the complete set of what
the request moves or allows, or there is no card (offers, relayed NEAR, unlisted-token permissions, Permit2 witness
forms and anything else unmodelled get none: `withMovements`). **Since D978 (2026-12-08)** the reading of a
function Journear recognises is trusted only on a contract whose code it knows (`knownContract` in `decode/summary.ts`:
a token on its reviewed list for that exact network, D860, or a contract verified by Journear): elsewhere an EVM call
(also inside a sponsored batch, where it takes an unknown call's place among the steps) and an EIP-2612 or DAI permit
for it, and a Soroban token call or authorization, keep their sentence but carry the red "Journear can't check what
this does. The title is only what the program says it does. …" line (`unknownProgramLine`), leading the red box unless
the call makes a red grant ("No limit. …", which then leads, the line its bullet in full, naming the program: "Journear
doesn't know the program {0x1111…1111}. It could take your money or tokens.", read aloud as "Journear doesn't know
this program. …" from the warning's `spoken`: `withClaimLine`, the page's `RED_RANK`
ranking the two alike; a batch of several calls keeps its one plain line), and get no card rows (coin sent with the call stays "and maybe more"); a NEAR standard method on a
contract not on the list carries the amber "may move tokens" line (D810's) and gets no card.
**Since D1011 (2026-12-10, wording approved by the Tech Lead the same day; live on sandbox-dev since 2026-12-10's second deploy)** no title
and no line carries a word the program's author chose. A lone EVM call to a program Journear doesn't know, when
Journear can say no more than "use the program" (a function it doesn't know, a multicall, or one it reads only by its
name, such as `deposit()`), is titled "Use an unknown program" (", sending it 0.01 ETH" with coin): `aloneCall` in
`decode/summary.ts`, for a transaction and for a sponsored action of one call. No sentence names the program then,
so the summary carries it (`ApprovalSummary.programRow`) and `renderApproval` writes it whole in the "Program" row
where the title's row was. Its red line is the plain "Journear can't check what this does. …" (the title sentence
is said only where the title is the program's claim). In a batch the line is "Use the program {0x12ab…cdef}",
without the function's name; a program on Journear's list keeps "(deposit)". A NEAR call's title and line are "Use
stamps.testnet", the amber line "This may move tokens or NEAR you keep with stamps.testnet. …"; plain calls to one
program group into one line whatever their methods ("Use c.testnet, 3 times (attaching 1 NEAR in total)"), so they
are never among the steps left out. The names are in the details as before ("Function deposit()", "Calls collect on
stamps.testnet"). The Stellar follow-up (same decision, branch `feat/approvals-titles-stellar`): a lone Stellar
program call to a program Journear doesn't know is "Use an unknown program", an authorization entry for one
"Approve using an unknown program", both with `programRow`; among several steps and under another authorization
the line names the program without the function (`sorobanFunctionName`); such calls are never merged. Where there is none, the amount headline of the design
system's confirm and sign (D765, `amountHeadline`) where it applies. Then the title's whole values in their rows
(D859), the summary's plain lines (at most four grouped lines, D814; a listed token's "This is the real … token" line
goes to the fold when the card names that token), a fee the user pays as a `dl.jp-kv.summary-facts` row (the account
and the network are in the block above the title); then the request's own facts (the NEAR leaving the account, a NEP-413
recipient, a message's text, a Stellar memo), the page's notes (the test-app note about this
signature for typed data naming no network ("Test app, but this signature isn't limited to test money. …"; with the
demo on "… Keep only small amounts in this account."), on a relayed NEAR call the test-app note (with the
demo on, the demo's paragraph: D729's caution), the out-of-policy line as a warning alert, the paused line; since the
test-app badge, on any other request the notes about the app, "Test app: test money only. Don't keep real money in
this account." and the real-money demo's paragraph, are no longer in view);
the partner's labels box (D896); and last the technical details in a native `<details>` ("More details"/"Hide
details": first a free fee (D884), why Journear can't check it ("Why Journear can't check it: …", the D810 reason), a
listed token's "real token" line, then the user's whole account with Copy, a test app's line about the app (the
test-app note word for word on a request limited to test money and on one the window can't read; with the real-money
demo on, but on a relayed NEAR call, `TEST_APP_DEMO_DETAILS`:
"Test app with Journear's real-money demo on: real-money requests on Base, Arbitrum and Stellar, up to $9.99 each, always ask you
first. Other real networks are refused. Its keys are test keys, so keep only small amounts in this account."; none on
a request for a demo mainnet, which has the test-key note there instead, or, the demo off, on a message, raw signing, typed data
naming no network or a relayed NEAR call, whose note in view says it),
the Support ID, nonces, hashes, gas, an EVM
value and fee as the coin and its raw number in the chain's own unit from `evmNativeUnits` (wei, weibars on Hedera,
whose gas price is then the coin and raw weibars, not gwei; D922), the operation and action lists, raw arguments,
typed-data trees). The details always start folded, raw signing included (D810, the Tech Lead's
decision): a request the summary can't explain (whenever it can't carry every term that decides what the user gives
up, e.g. a Soroban call whose authorizations hold anything but that call, a pool deposit, steps left out) states its
risk in a plain line above them, red where what can't be read could move value or control with no visible bound
(raw signing, unknown contract calls, unexplained typed data, extra authorizations, left-out value steps), amber
otherwise. A token's symbol and decimals come only from Journear's reviewed list (`packages/core/src/known-tokens.ts`,
D860: Circle's USDC and EURC where Circle lists them, wrapped NEAR, the Stellar asset contracts, Sonic mainnet's
four tokens, and Base's and Arbitrum's USDT from Sodax's package (the Tech Lead's exception for tokens used only in
Sodax routes, D1220); a row not yet checked waits in `KNOWN_TOKENS_AWAITING_TECH_LEAD`, which no lookup answers, empty
since 2026-12-22), with the line "This
is the real USDC token (…)."; any other amount reads "N units of an unlisted token" with a line that
Journear can't tell what it is worth. Addresses and keys in sentences are short, each written out once in its own
labelled row (D859), the label above it, in one piece on nearly even lines (D876; spacing them in groups of four
was rejected by the Tech Lead for the counterparty rows too, and stays one constant away, `COUNTERPARTY_GROUPS`); the details' first row
is the user's whole account with a Copy button (D876).
**Logos and the names of copies (D1244; built, switched off in every env).** All of this part, very narrow windows, the
app tile on five more windows and Passport Home's notices included, needs the manifest's `approvalWindow.logos`, a constant of
the auth pages' build only (`HanaEnv.logos`; no API, vault, SDK or contract change). Off, every window has the text and
markup it had before the logos (`packages/web/test/auth/logos-switch.test.ts` compares both ways with windows saved from
the code before and after): a letter for every coin, "USDT" and "Real USDT, checked by Journear" for a bridged coin too,
"This is the real USDT token (0x…)", and the app's plain logo, if it has one, on the five windows. The pictures are then
unused text in the approve page's script: never drawn, and nothing asks for them (on or off, no logo is a request). The
console's preview of a partner label has no env constants, so it always shows the windows without logos.
On: `packages/web/src/auth/marks.ts` is one table by
exact network and token id: each listed token's kind (`official`, `bridged`, `wrapped`), its logo and its coin. The row is
called "USDC", "Bridged USDT" or "Wrapped ETH" everywhere it is named (the card, a fee's "Part of the 10 Bridged USDT",
the test run's rows, the names for screen readers); titles and warnings keep the token's own symbol. In "More details" a
copy's line reads "This is USDT brought to Base by a bridge (0x…)." or "This is S in token form (0x…)." instead of "This
is the real …". The logos are SVG strings in `marks-register.ts` (with each owner's terms), drawn by `render-marks.ts` as a
`data:` image over the 32 px disc, always on white, and 16 px before the network's name in the "Network" row and in "On
Stellar". The letter stays under it, for a logo switched off or one that can't be drawn. A window with a red box, or one its
test run turns red (`lettersOnly`), shows letters; the network's logo stays. Sonic's WETH is minted by a bridge, so its line says "ETH brought to Sonic by a bridge"; its row keeps the
name it has there, "Wrapped ETH". Up to 300 px wide (a 420 px window zoomed to 200% is 210), every amount goes under its
token, so no name is broken inside a word. The overlapping discs of a "See all" row are
always letters. All of it is display only, in the approval page's own bundle: core, the SDK, the vault and every other page
have none of it. The tokens of three test networks (Arbitrum Sepolia, OP Sepolia, Sonic testnet) have no row: letters.
The sign-in, email, automatic-approvals, export and email-sharing windows show the request window's 40 px app tile too
(`logo.ts` `askerTile`: the app's logo, else its first letter, drawn by the stylesheet so the sentence beside it stays the
box's text). Passport Home's signed-out page ends with the trademark notices (`HOME_TEXT.trademarks`: Stellar's policy asks
for two of them); there is no legal page to hold them yet.
The facts' values are words in the text face, only exact values (addresses, keys, hashes, amounts, numbers) in mono;
a fee row in the main view means the user pays it: a fee the user doesn't pay (a sponsored EVM action, a relayed NEAR
action) is only in the details, first, as "Network fee: Free. Sponsored by {App}." ("Free." in bold after a check mark,
D877; the app's name as the header shows it; "the app" when there is none to show), and the relayed NEAR details name
the app the same way (D884). Every free action's main view still says what it costs: a plain relayed NEAR call "NEAR
leaving your account: None of your NEAR.", a sponsored call that moves nothing Journear sees "None of your ETH is
used." (`noCoinUsed`), the others their amount, check-in line, red or amber line or total row (D884's review).
Rows come and go without doubling a line: one rule where two lists of rows meet, none against a box or a group's
edge, the same space on each side, no list without rows, and every operation after the first its own rule
(`auth/css/approval.css` "the dividers", D884's note). A message Journear can't read: one amber box under the headline,
"Journear can’t read this message, so it’s shown below in its raw form. Approve only if you expected this from {App}."
(the Tech Lead's decision 2026-11-23; on NEAR its "proves to" line is the box's bullet), then "The message" right above
its raw form, then the amber note about networks, as before (D886's notes). Reject (secondary) and Approve (primary) side by side, with the guard's line
under them that says what turns the button on (D878; the guard is called first, the hint after it in a try/catch). Opening or closing the details doesn't
touch the guard; the overflow note is measured again when they toggle.
The guard, its timings and the facts decoded didn't change. The vault recomputes the digest from the queued request
and signs only on a match, deriving the chain key from PRK per signature and zeroing it (`withChainKey`,
`derivation.ts:149`). After an answer the popup says what the answer did ("Approved", "Rejected", or for a consent
"Allowed", "Not allowed") and counts down the 15 s it stays open for a follow-up, with Close now, which posts
`hana:approve-bye` as the timeout does (D471); a request the vault sent while that bye was on its way (the next of
a queue crossing Close now, for instance on "Still checking") was never seen and is queued again for the launcher,
not rejected (D1055's note). A request is answerable for 5 minutes: then the vault rejects it (the
partner gets 4001 `timed_out`, a consent `{granted: false}`), and when it was on show with nothing to show after it, the vault
tells the window to close (`hana:approve-close`, as at a logout; D1053, `approvals.ts` `expire`), so the window never
offers Approve for a request that can no longer be signed. "Approved" / "Allowed" only on the vault's word (D1054): the
vault answers every result from its popup with `hana:approve-answered {id, outcome}` (`approved` only for an approval
with the matching digest within the 5 minutes, `rejected` for anything else, a late answer whose timer had not fired
included) and tells each popup once, after its first request, `hana:approve-confirms`. After Approve or Allow such a
window keeps the request screen, buttons off, until that word: `approved` draws the answered screen; `rejected`, or no
vault to take the answer at the press (the opener closed, the partner page's vault frame gone, the post failing),
draws "Not approved" / "This request took too long. Nothing was sent or approved." (`NOT_APPROVED_TEXT`, every
request type and the consent window), with the countdown and Close now. A vault merely silent for 3 s (`ANSWER_WAIT_MS`; a suspended
partner tab) gets "Still checking" / "See {App}." (`STILL_CHECKING_TEXT`, D1055) with Close now and no countdown,
and the window goes on waiting: silence is never taken as "not approved", since that vault can still take the answer
and sign. While it waits it checks every second (`VAULT_CHECK_MS`) whether the vault is gone by the same strict rule
(opener closed or missing, vault frame gone; a suspended tab is not gone); since the answer was delivered at the press
and the vault may have signed before going, it then says "Still checking" at once, never "Nothing was sent", and a
late `approved` for that id still draws "Approved". A window an older
vault never told (a partner tab left open across a deploy) draws the answered screen at once, as before; Reject and
Don't allow draw theirs at once. The consent window's Allow (D1064) is answered only once the consent is
recorded with the API and stored (`Approvals.requestConsent` resolves `{outcome, saved}`; `askConsent` calls `saved`
in a `finally`): `approved` then ("Allowed"), else `not_recorded`, which draws the Don't allow screen's "Not allowed" /
"Automatic approvals weren't turned on." (`NOT_ALLOWED_TEXT`); a slow save gets the same "Still checking" after 3 s.
The vault waits at most `CONSENT_REGISTER_TIMEOUT_MS` (15 s) for each register call (not aborted: a late success is
seen); the consent is then never stored and is revoked to be safe: at once, again after 30 s, 60 s and 120 s
(`CONSENT_REVOKE_RETRY_MS`) while a revoke fails or finds nothing to stop, and again if the call still succeeds. Each
revoke is given up after 6 s (`CONSENT_REVOKE_TIMEOUT_MS`, the per-app lock), four tries at most; at the session's end the timers are cleared and each consent not yet stopped gets one last revoke
(outside the lock, not waited for), and a failed revoke is logged. At most 100 requests wait; one the popup couldn't show is refused at once. The SDK fills fees
and nonces and broadcasts through the partner's RPC: `eth_sendTransaction` runs one at a time per chain, broadcasts on
the chain it was filled on, and never fills a nonce below one past its last broadcast.

Auto-approve: the app owner sets an `AutoApprovePolicyV1` (D1 `auto_approve_policy`, pending + effective time on
set/change, immediate on removal; served only if it validates: `effectiveSettings`, `apps/api/src/vault/settings.ts`).
The vault page inlines the policy in force, and an open vault re-reads it from `GET /v1/app` before an auto-sign when
its last check is 10 s old or more (and every 60 s), so a removal stops auto-signing in open tabs within 10 s. A
policy rule whose `maxValueWei` is below its `maxFeeWei` is refused by the validator (value plus fees counts against
it, D37, D69). The user accepts that exact `policyId` (`packages/core/src/policy/id.ts`) once in a consent screen;
then the vault signs a request without a popup only if `matchAutoApprovePolicy`
(`packages/core/src/policy/match.ts:95`) passes and the per-day counters (`packages/core/src/policy/usage.ts`) allow
it. Rules in `docs/security.md`. The consent screen (`packages/web/src/auth/render-consent.ts`, D44) shows each policy
contract as "✓ {verified name}" when `(chain, address)` is on Hana's verified list, otherwise as "{partner name} ·
named by {app}" (flagged "— not the verified …" when the name imitates a verified one), always with the short address
and a "View on {explorer}" link when the chain's explorer is known. The list and the explorer URLs are pinned data in
`packages/core/src/verified-contracts.ts` (`EVM_EXPLORERS`: viem's explorer for each chain; Sonic testnet 14601 links
to `testnet.sonicscan.org` under the name `SONIC_TESTNET_EXPLORER_NAME`; local chains have no
link), built into the popup bundle; nothing reads them from D1 or the API. Besides
Sodax's contracts, the list has Journear's demo check-in on each chain where `packages/core/src/demo-check-in.ts` pins
it (31337 today; Base Sepolia's line comes with the delegate's deploy), whose `checkIn()` the approval summary reads
in plain words (D854). With the build's switch `approvalWindow.simplerConsent` on (D1058; on in sandbox-dev's
manifest since D1070, off in every other env) the window shows a short main view and these rows word for word under "More details": "The shorter
automatic-approvals window" below.

**Journear's reviewed NEAR calls (D885).** The NEAR side of the check-in: `packages/core/src/reviewed-near-calls.ts`
names Journear's two demo contracts (`collect` on the stamps contract, `add_message` on the demo guestbook), each
with the sha256 of the four files a person reviewed (`src/lib.rs`, `Cargo.toml`, `Cargo.lock`,
`rust-toolchain.toml`) and the build they were checked with (`REVIEWED_NEAR_BUILD`); `REVIEWED_NEAR_DEPLOYS` records,
per env name, the locked deploys (the sha256 of the account id, code hash, lock date, lock transaction; sandbox-dev's
two). `gen-envs` puts the manifest's `near.demoStamps` and `near.demoGuestbook` into `HanaEnv.nearReviewed` only for
an env with a record, and refuses to build when the env isn't on testnet or an account isn't the one recorded (the e2e
stack sets its own for its models); the approval page passes them to `summarizeApproval`
(`SummaryContext.reviewedNear`). `reviewedNearCall` matches only exactly the reviewed call (testnet, that account, one
function call of that method, no deposit, gas at most 30 Tgas, strict JSON of exactly the reviewed argument shape, the
Signature proof's ed25519 signature verified by the sender's key, Own fare direct and the other stamps relayed, a note
or message only as `reviewedText` allows: stored form, display-safe, no combining-mark run, no quotation mark) and
`reviewedNearMessage` only the Signature stamp's exact NEP-413 message; the summary then keeps the generic one's fee,
network and total rows and sets the reviewed headline and lines ("{App} wants to collect the Arrival stamp for you",
"It uses **Journear demo stamps** (…, checked by Journear).", a note or message as a label line and a `quote` part the
page renders in its own clipped box, `div.summary-quote`, never inside a sentence), drops the amber acts-as-you line,
and marks itself `reviewed` (the page: `data-reviewed`), which makes the page leave out the NEP-413 "proves to" and
recipient lines. Anything else gets exactly the generic summary. The raw account and method stay in the details. On
chain, `scripts/check-reviewed-near.ts` (or `deploy-check --only near-reviewed`) reads both NEAR endpoints for each
record; `verify --full` rebuilds the contracts against the recorded hashes.

**Partner labels (D892, D894, D896, D899, D900): the core, their storage and guarded change, the approval window's box, the console's editor, and the code a NEAR or Soroban label is tied to.**
`packages/core/src/partner-labels/` is piece 1 of 5 of letting partners describe their own calls so the window can say
"{App} says: collect the stamp “Fare paid”". It is reached only through the `@hana-id/core/partner-labels` subpath, by
four places: the API's `apps/api/src/labels/document.ts`, the vault's `packages/web/src/vault/partner-labels.ts`, the
approval window's `packages/web/src/auth/render-labels.ts` (with a type import in `render-approval.ts`) and the partner
console's Request labels tab (`apps/console/web/src/labels/`, `pages/app/Labels.tsx`, D899); core's test holds that
list. `parseLabelDocument` is the strict parser of a
`journear-labels/1` document (a `near`, `soroban` or `stellar` context bound to the network, the account or contract
and its code or Wasm hash; enumerations and an address book; per method a call's constraints, a verb from
`PARTNER_VERBS`, a checked object phrase, an ordered sentence and typed fields) with `LABEL_LIMITS` and a stable code,
path and plain message per refusal; `partnerTextProblem` is the one text rule for every piece of partner text (a Latin
allowlist, no claim words, no Journear or reviewed-list names (every listed token's symbol and name counts, on every
network and in every env, so a label holding the word "wS" or "Wrapped Sonic" is refused), no address- or amount-like runs, no "you", no jargon);
`labelRequestOf` reads a request from `decodeApprovalRequest`'s output (a pure helper beside the decoders, which are
unchanged); `matchLabel` takes the document, the request and, for NEAR, the code hash (the vault's read, D900; a
Soroban transaction's is its own footprint's, `sorobanFootprintCode`; missing means no match) and returns either the format, structured sentence parts and each field's true value with
where its meaning came from (symbols and decimals only from the known-token list, "your account" only for the user, an
address book name only for an exact entry, token amounts marked as the partner's description) and every true value of
the request (`values`), or a reason code with its kind (`noMatchKind`). It needs the vault's network check
(`networkChecked`) and refuses contracts and standard methods Journear reads itself. It never decides trust, warnings
or colours. `previewLabelDocument` (D894) renders every format with example values through the matcher's own renderer
(the console's and the staff feed's preview).

Piece 2 (D894, `apps/api/src/labels/`, migration 0025): an org's ENTRY (`partner_labels`, one scope, never moved)
holds VERSIONS (`label_changes`: the text as proposed, its schema version, sha256, size, the 1–8 attached apps of that
scope and org, the version it replaced; written once). A version is a guarded change of its own table with the
origins' and policies' lifecycle: proposed by an on-chain owner through `ConsoleRpc.proposeLabels` with a Google
step-up the API verifies (the console's step-up kind `labels.set`; nonce `labelChangeDigest` over the scope, the entry,
the sha256, the apps and `scopes.labels_version`), checked with core's parser plus the scope's network rule, piece 1's
refusals and the limits (`LABEL_STORE_LIMITS`; `previewLabels` runs the same checks without the step-up and answers the
preview); announced by the admin Worker's notice (`AdminRpc.labelNotices` → the security contacts, with the preview,
the diff and a cancel link → `ackLabelNotice`); in force `appChangeDelayMs` later, never a waiver; cancelled by an owner
or the link while waiting; lapsed after 7 days without a notice; removed at once by an owner (`removeLabels`, kind
`labels.remove`, the same proof). Staff see every waiting change in the admin portal's Partner labels screen for its
whole wait with the preview, the diff and when it goes live, and may **Block** it (before or after it takes effect;
nothing is needed for it to go live, the Tech Lead's option 1); with **required review** on for an org or for everyone
(default off) a change waits for a staff **Allow** and lapses 7 days after its time without one; **kill switches** (an
entry, an org, everyone) turn labels off at once, and back on only to what passed the guarded path (`label_controls`,
`label_control_log`). The hourly job records versions in force (`labels.activated`, the `label_live` event) and the
lapses; `labels/drift.ts` reports a version in force that the ledger doesn't explain, a block or a removal undone and a
switch that isn't what its log says. `GET /v1/app` carries `partnerLabels` (the app's served documents: text, version,
sha256, when in force, when the replaced one was) only on the vault's own read and only with `PARTNER_LABELS = "on"`
(manifest `partnerLabels.enabled`, on in no checked-in env; on in the local e2e stack's admin lanes), read from D1 on
every request. The local e2e stack's main API has it on too, with `/__e2e/labels` to seed one in force.

Piece 3 (D896, as amended after PR 123's review): the vault keeps what `verifyDeliveredLabels` passed from its latest
`GET /v1/app` (now also dropping both of two entries for one contract, core `withoutSharedContracts`) with that read's
time. When a sign request goes to the approval window (`approvals.ts` `labelsFor`), it carries `partnerLabels` (the
texts of the documents for the request's chain, at most 32 KiB) only while that read is younger than
`PARTNER_LABELS_FRESH_MS` (10 s, as `POLICY_FRESH_MS`); older, the request waits for one fresh read (at most
`PARTNER_LABELS_WAIT_MS`, 3 s) and then goes with what is fresh or with none. The window (`render-labels.ts`) parses the
texts again with its own parser (the build's network, no two for one contract) and matches its own decode of the
request (`labelRequestOf`, `matchLabel`): each matcher first decides whether the request is one its document speaks
about (a payment document: any classic operation moving the user's value to another account; a Soroban document: a
top-level call of its contract; a NEAR document: a call to its account; a fee bump: none yet), then the code hash (D900,
below), then the shape; muxed accounts are their base account. It
renders: a match as "{App} says: …" with "These are {App}’s words, not Journear’s." (D903) in a plain box (a
named group, at most 3 rows, none repeating the sentence, no row for a payment's destination) after everything
Journear says, with only the details below it; a matching classic payment's sentence ends with Journear's joining word
for its verb (`words.ts` `PAYMENT_DESTINATION_WORDS`: to, from after buy, with after stake and bid; a payment may use only
`PAYMENT_VERBS`, after PR 135's review) and
the address book's name of the destination's base account, a value part like any other (D907: `match.ts`
`destinationParts`, used by the match, the plain form and `previewLabelDocument` alike; the parser counts the longest
name in the sentence's 40 partner characters and refuses an account whose secret key is public, `public-accounts.ts`;
every preview lists every account, `addressBookLines`, and the API's diff has a line per account), while Journear's own
To row keeps the address; a described request that doesn't match as one amber line in Journear's voice; a payment, a strict-send or strict-receive path payment, an account creation, an account merge or a claimable balance (the five
operation types) to an account outside the app's address book as a red line (not covered: offers, liquidity pool
deposits, Soroban token transfers, and setOptions signer or weight changes, an account takeover rather than a value
move); anything else exactly as without labels; anything thrown
while reading labels as no label.

Piece 5 (D900): what ties a NEAR or Soroban label to code. NEAR: for a sign request whose receiver a fresh document
names (`vault.ts` `labelledNearReceiver`), the vault reads `view_account` at final finality from each of the env's two
providers on its own (`NearView.contractCode`, `reads(…, independent)`; one only in a `local*` env, none with one
provider elsewhere), keeps the hash both agree on with no global contract (`agreedCodeHash`) or "couldn't check" for
`NEAR_CODE_FRESH_MS` (10 s), and runs that read inside the labels' one wait (`refreshLabels(subject)`, at most 3 s);
the request's message carries it beside the texts as `partnerLabelFacts {near: {account, codeHash}}` (protocol.ts
checks its shape), and the window uses it only for a NEAR request to that account (`render-labels.ts` `labelOutcome`).
Soroban: nothing is read; `matchSoroban` takes the code from the transaction's footprint (its one `ContractCode`
entry, which the network enforces), never from outside, and an authorization entry has none. A different code is the
amber line; none is the plain window. A soft verb matches only a request that moves no value Journear can see (NEAR: no
deposit; Soroban: a footprint writing only the contract's own data), else `value_may_move`, amber. Nothing else in the
API or the vault's trust changed. After PR 128's review: whether a document speaks about a request (the source, a
described function or method) is decided before the code; the parser refuses the no-code hashes (NEAR all 1s, Wasm all
zeros) and reserves every state-changing Stellar asset contract function (`SAC_STATE_CHANGING`, protocol 26's `trust`
included), since the footprint can't tie a label to such a contract's built-in code; an account with no code of its own
is couldn't check; the vault reads no code for a request whose network it doesn't check. The two-provider read protects
only when the two endpoints are independently operated: sandbox-dev's were one operator (FastNear), which the Tech Lead
accepted for testnet (D903); its second is dRPC since D977, whose independence from FastNear is assumed, not verified
(dRPC routes each request to one of several node providers); a production network's manifest must name two different operators (`rpcOperator`,
`rpcFallbackOperator`), checked by the schema and `deploy-check` once the schema admits another network than testnet
(a declaration a reviewer checks, not proof).

Piece 4 (D899): the partner console's **Request labels** tab on each app (`apps/console/web/src/pages/app/Labels.tsx`,
its own lazily loaded chunk) lists the app's scope's entries from `GET /api/orgs/:org/scopes/:scope/labels`
(`ConsoleRpc.listLabels`: each entry's version in force and waiting one with their text, the versions that ended in the
last 14 days with Journear's note on a blocked one, removed entries, whether labels are on here, Journear's switch and
review), each with its state and what users see now; an owner cancels a waiting change (`POST …/changes/lc_…/cancel`,
immediate) and removes an entry (`labels.remove`, a fresh sign-in). The editor (`labels/Editor.tsx`) is a form per kind
(a classic Stellar payment; a NEAR program and a Soroban contract, each explained as tied to its code, D900, the NEAR
code hash readable from the network through `GET /api/orgs/:org/near-code/:account`, the console Worker's own
`NEAR_RPC`, shown for the partner to confirm) whose draft
(`labels/model.ts`) writes the `journear-labels/1` text on the scope's network, with an Advanced view of that text that
reads back into the form when it can (and says so when it can't); every problem is core's parser's and text rules', run
in the browser and placed beside the control that writes its path (`labels/problems.ts`). The preview
(`labels/Preview.tsx`) is the approval window's own `renderApproval` (imported from packages/web, never copied) over
example Stellar payments built with the Stellar SDK and read by `decodeApprovalRequest` (`labels/examples.ts`): a match,
a mismatch (amber) and a payment to an unlisted account (red), light or dark, at a phone's width; NEAR and Soroban
documents show the window too (D900): an example call of the first described request that matches, and the same call
after a code change (amber), built with core's `exampleCallArgs` and read by the same decoder. "Review the change" builds the `labels.set` action, whose confirmation page shows
the API's diff against what users see now, then D894's fresh sign-in. Every sentence about the wait names the env's
delay (`delayMs` on `listLabels` and `previewLabels`) in the admin notices' words (console-core `durationWords`). Both
previews, the labels one and the consent screen (`pages/ConsentView.tsx`, lazily loaded), are drawn inside a shadow root
with the popup's own stylesheets attached there only (`apps/console/web/src/window/`), each frame marked "Example: not a
real request", so the popup's CSS never styles a console page; the Stellar SDK, the decoders and the window's renderer
load only on the Request labels tab (packages/web `auth/format-units.ts` keeps the consent renderer off the window's
module). The consent preview is the window with piece 5's switch off (D1058): the console's build has no env
constants, so it shows today's view whatever an env's `approvalWindow.simplerConsent` says (`apps/console/README.md`).
The local e2e stack runs the console in
each browser lane (`apps/e2e/src/server/lane-console.ts`).

### The shared-wallet line (D912)

Apps on one scope share one wallet (the same sign-in gives the same addresses on each app's site; D909 puts every Sodax
partner site on one). When the app's scope has other apps, the sign-in window and the approval window say so right under
who is asking, outside its box, in muted text: "This wallet is also used on 2 other apps." with "See which" (a native
`<details>`: the names, at most 5, then "and N more apps", then "Any of them can ask you to approve payments from this
wallet, so check who is asking each time."). Code: `packages/web/src/auth/shared-wallet.ts`.

- Counted (`apps/api/src/other-apps.ts`): the scope's other apps not deleted, not suspended, that have had a sign-in
  (`first_login_at`, D462) and have a web address in force. Test and live apps never share a scope (D51). Each name is
  shown quoted in the partner-words box (it is the partner's text, set apart from Journear's sentence), the marks
  inside the box with the name, so they sit tight against it (2026-11-25).
- Path: `GET /v1/app` → `otherApps: {count, names}` on the vault's own read only (`Origin: VAULT_ORIGIN`), one D1
  statement a read, field left out on a failed read → the vault keeps the newest-sent answer that had it (by send order, never by
  clock)
  (`vault/other-apps.ts`, names cut by Passport Home's `homeAppName`) → `hana:auth-params` (the login popup, which hands
  it to the email step in its sessionStorage context) and each `hana:approve-request` / `hana:consent-request`, only
  when `count` ≥ 1. The vault keeps the last answer that named other apps in the vault origin's localStorage
  (`hana.other-apps.<appId>`, used for 24 hours, replaced by every read; a count of 0 is never kept, a fresh 0 deletes
  it), so a new tab whose reads fail still shows the line. A request queued while the vault has no fresh read and
  nothing kept waits once, at most 3 s, for a read (`approvals.ts` `otherAppsWait`); still nothing, the windows get
  `otherAppsUnknown` and say "This wallet may also be used on other apps." (no list). Only a fresh read of 0 shows
  nothing. A Journear page's
  `GET /v1/app` counts in a per-IP window of its own (`<appId>:config:hana:minute`), so a partner page can't use up the
  vault's reads.
- Screens: /login's chooser and its "Continuing to Google…", /login/email's address, code and wait screens and its
  chooser after a cancelled Google screen; /approve's request and consent screens (under "From {App}", before the
  account line and every warning). Not the follow-up screens after Google, not export mode.
- An app alone gets no field and every screen exactly as before. The partner page never gets it: not from its own
  `GET /v1/app`, not from the vault's port or window messages (tests: `packages/web/test/vault/other-apps.test.ts`,
  `apps/e2e/tests/shared-wallet.spec.ts`).

### A network's widget inside a partner's page (D934; partner-platform spec pieces P11 and P12)

A network (Sodax) serves its widget from its own web address inside an iframe on each partner's page; the widget runs
our SDK with the partner's publishable key, so the vault's parent is the widget and the partner's page is above it.
The partner's app lists both web addresses (D926); since D934 it can mark the widget's **frame-only**
(`app_origins.frame_only`, migration 0035):

- **Where it is set.** With the address's own proposal: a member's add (console tick box, bound to the fresh sign-in by
  the v2 origin-change digest), staff's add (admin), the platform's create or proposal (`{origin, frameOnly: true}`),
  each guarded as any add (announcement, wait, cancel, owner's confirmation, four eyes), the mark shown on every screen
  and email of that add. Later, an owner or staff can set it at once (`frameOnlyOrigins`, a tightening, ledger kind
  `origin.frame_only`). Never cleared in place (the database refuses it): the way back is a removal and a new add.
- **Where it is enforced: the vault.** The vault page inlines `frameOnly` (only when there is one) and still lists the
  address in `frame-ancestors`. At the hello (`vault/frame.ts` `frameRuleAllows`) the vault refuses a frame-only parent
  that is the top-level page (`window.parent === window.top`, every browser) and any frame whose top-level page is
  frame-only (the last `location.ancestorOrigins` entry, where the browser has it); every ancestor must still be one of
  the app's web addresses. The refusal is the vault's usual silence (`vault_unavailable`). The API keeps a frame-only
  origin off the dev-env session endpoints and Passport Home never lists one; `GET /v1/app` is as before.
- **What the windows say** (`frameSiteOf`, core `FrameSite`, the optional `frame` field of the sign-in, approval,
  consent, sharing-sheet and export messages; `auth/dom.ts` `frameNote`, `askerBox`): the page asking (the widget)
  stays the subject exactly as before ("Signing in to {App} at {widget}", "From {App}" and the widget's address, the
  consent sentence), with one neutral, muted line under it: "Shown inside a page at {top-level page}." where the
  browser named it, else "Shown inside another page. Check your browser's address bar shows a site you trust." The
  top-level page never headlines a window: an app can list any site (D934 after PR 162's review). Not framed: the
  windows are the older ones. Display only: the digests, shares, records and tokens still bind the parent origin (the
  widget's), so nothing derived or stored changes.
- **A tightening, a proposal of only frame-only adds or a create of only frame-only addresses is refused when it would
  leave the app no web address in force that isn't frame-only** (a waiting one and the `http://localhost:*` pattern
  don't count); removals and cancellations (by an owner, staff, the link, the hourly expiry or a platform key's
  revocation) never are, and can leave none. The database refuses clearing the flag or moving a row to another address
  or app (migration 0035), and the hourly drift check reports a row reading usable anywhere whose own change its
  proposal marked, or that a tightening of that same change named (one pass over the origin ledger kinds through
  `app_changes_kind_app`).

Per browser (tested in the e2e suite, `tests/widget-frames*.spec.ts`): Chromium, WebKit and Firefox with
`ancestorOrigins` (the suite's Nightly; current release Firefox has it too: Firefox 161.0 confirmed on 2026-12-01,
D940) name the partner's page and refuse a widget framed by its own address at the top, also through an
`about:srcdoc` frame of its own; a browser without `location.ancestorOrigins` (older Firefox releases; Firefox ESR not
checked; the e2e turns it off in Firefox) shows the "didn't say" line and takes a widget framed by a page of its own
address, plainly or through one `about:srcdoc` frame: any script on the widget's own
address defeats frame-only there (the residual, `docs/security.md`); every browser refuses the widget on
its own, in a window of its own, in a page the app doesn't list, in a sandboxed frame without its own origin and in a
`data:` frame.

### NEAR requests (D720–D729)

The user's NEAR account is the implicit account of the `("near", "ed25519")` key (below). The partner client's
`hana.near` (`packages/web/src/client/near.ts`) sends three sign methods, each a popup every time:
`near_signTransaction {network, transaction}` (borsh `Transaction`, approval kind `near_tx`, context
`{nearNetwork}`), `near_signDelegateAction {network, delegateAction}` (borsh NEP-366 `DelegateAction`, `near_delegate`,
`{nearNetwork}`) and `near_signMessage {message, recipient, nonce, callbackUrl?}` (NEP-413, `near_message`, no context;
the approval bytes are `u32le(2^31 + 413) ‖ borsh(Payload)`). The codec is `packages/core/src/near/codec.ts`: strict
borsh (trailing bytes, unknown tags, invalid UTF-8 and invalid account ids refused; `TransactionV1` and actions after
`UseGlobalContract` refused as `unsupported`), tested byte for byte against `@near-js/transactions`. The signers
(`near/sign.ts`) sign sha256(borsh(Transaction)) (also the transaction's hash), sha256(u32le(2^30 + 366) ‖
borsh(DelegateAction)) (NEP-461) and sha256 of the NEP-413 bytes, with the seed from `withChainKey(prk, 'near', 0)`.
The vault (`vault/signing.ts`) refuses a request whose signer, sender or key isn't the user's (4100). NEAR's bytes
name no network, so the vault checks the claimed one on its env's RPC (`vault/near.ts`, D726) before any popup: every
app's `testnet` transaction must name a block the RPC knows (`block`, fail closed), a `mainnet` one must not; a test
app's delegate action must have the user's key on testnet (`view_access_key`), a nonce above the key's, above
(height − 10,000) × 10^6 and below height × 10^6 (`nearDelegateNonce` in `@hana-id/core/near` picks one), and
`max_block_height` within `NEAR_DELEGATE_MAX_BLOCKS` (10,000) of testnet's height; for test apps both providers are
asked (`independentEndpoints`; one provider fails closed outside local* envs, `near_rpc_single_provider`) and every
answer must pass, and the delegate may hold only FunctionCall and Transfer actions to a `*.testnet` receiver
(`nearTestAppDelegateProblem`: a copy replayed on mainnet about a year later, when its height reaches the window,
calls an account that doesn't exist there; D729). A key created a moment ago is waited for (D941): `/v1/near/activate`
answers once the creating transfer has executed (optimistic finality, its key read back on the API's first provider),
while these checks read at final finality on both providers, a block or two (and one provider another) behind; so when
a final read misses the key but it is on its way (another provider has it at final, or one read at optimistic finality
shows it, `nearKeySettling`), the final reads are repeated after `NEAR_KEY_SETTLE_PAUSES_MS` (0.3, 0.5, 0.7, 1, 1.5,
2, 2, 2 s; at most 8) until both show it, else `near_key_unknown`. The wait has one deadline, 10 s after it starts
(`NEAR_KEY_SETTLE_MS`, on the vault's monotonic clock): no pause or read starts past it, the last pause is shortened
to leave 0.5 s for its read, every read during it gets min(time left, 3 s) (a slow provider can't stretch it; a read
that fails with its full 3 s is `api_unavailable`, one the deadline cut short ends the wait as `near_key_unknown`), and
it stops when the session ends (refused as signed out). A key that shows nowhere is refused at once. Only
reads repeat, after the window opened in the click ("Loading the request…") and before anything is signed; every check
still runs on the final reads. A transaction relaying a delegate action is refused
(`near_relayed_delegate`: its signer prepays the delegate's deposits). The popup
(`render-approval.ts`) says which network claims Hana checked. `hana.near.relay` posts a `SignedDelegateAction` to
`POST /v1/near/relay` on the env's `apiUrl` (where the environment runs a relayer); the vault isn't involved.
`hana.near.activate` posts the user's own account to `POST /v1/near/activate` the same way, so a new implicit account
exists on testnet before its first delegate action (signed straight after it, the vault's wait above covers the
lag). A refusal of either is a `HanaError` whose `data`
(`NearRelayErrorData`) holds the HTTP status, the API's code (`reason`), request id and nonce, and (D788) the
transaction the relay sent (`transactionHash`), NEAR's reason for a `delegate_rejected` (`nearReason`) and the
answer's `retry-after` (`retryAfterS`), each copied only in its exact shape. The hosted demo (`apps/demo`) writes to
the guestbook contract that way, and shows a timed-out relay with its transaction as sent, still confirming.

Addresses (D725): `PortAddresses` gains an optional `near`, sent only to an SDK whose hello names `NEAR_SDK_MIN`
(0.4.0) or later (0.3.x SDKs check the object's exact keys). The vault derives the NEAR account from PRK at login and
at every unlock and never stores it: the record's `addresses`, the identity token's wallet proofs and
`POST /v1/wallets/record` stay exactly Stellar and EVM.

### Solana requests (phase 1, D1095, D1098; message signing, phase 2a, D1104, D1105; phase 3a token sends, D1113; built, switched off in every env)

The user's Solana address is the `("solana", "ed25519")` key's public key in base58 (Key derivation, below): its own
key, never the Stellar or NEAR one. Everything Solana is behind the manifest's `solana` block (`packages/env/src/
solana.ts`: `network: 'devnet'`, `rpc`, optional `rpcFallback`; only a testnet `local*`/`sandbox*` env may have it,
and no checked-in manifest does). The build turns it into `HanaEnv.solana` (`gen-envs.ts`) and the API's
`SOLANA_RPC_ORIGINS` var (`gen-wrangler.ts`), which the vault page's CSP `connect-src` adds (`apps/api/src/vault/
page.ts` `solanaRpcOrigins`). Without the block nothing changes anywhere: no address is derived or reported, every
Solana request and export is refused (4200), no provider is asked. The block may also carry a `mainnet` sub-block
(M2b, D1164; no env has one; envs/README.md "solana.mainnet"): two mainnet providers, which become
`HanaEnv.solanaMainnet` (and `solanaMainnetPreview` for the window's test run) and join `SOLANA_RPC_ORIGINS` (and
`EVM_PREVIEW_ORIGINS`). Each pair's `rpcFallback` may be left out only where the env's mainnet use is the staff demo
(a testnet `local*`/`sandbox*` env, `isSolanaMainnetDemoEnv`): the demo runs Solana mainnet on PublicNode alone
(D1173); anywhere else the schema refuses one provider, and two given meet every pair rule. The vault builds a mainnet `SolanaView` from `solanaMainnet` only in a demo build (a test
app in a dev testnet env; else none, and no mainnet provider is ever asked). Since M3d the port takes `mainnet`, and
a mainnet request reaches the view only under the staff demo: the env's `solana.mainnet.demoSends` flag
(`HanaEnv.solanaMainnetSends`), the test-send check wired (`solanaTestSendWired`), a demo build and the staff switch
(`vault.ts` `solanaMainnetRules`, `signing.ts` `solanaMainnetAllowed`; any other app or build gets `mainnet_not_allowed`
before any popup). The subject's network is the one value the providers, the window and the signer see; a mainnet
request is asked of mainnet's view before the popup and again before signing. In such a build each devnet request is
also asked of it (M2g, the test-send check, below).

With it, the vault derives the address from PRK at login and every unlock (`vault.ts` `solanaOf`) and never stores
it. The identity token's wallet proofs stay as they were; the wallet record carries it beside NEAR's (v3 proofs, D1099:
"Wallet directory" above), and Passport Home shows, compares and moves it (below). `PortAddresses` gains an optional `solana`, sent only to an SDK whose hello names `SOLANA_SDK_MIN`
(0.9.0) or later; an older SDK can't sign for or export it either (`signingAddresses`, 4200). The approval window
refuses a Solana request itself in a build without the switch (shown unreadable, no Approve). The SDK's `hana.solana` (`packages/web/src/client/solana.ts`) has `address`, `publicKey`,
`signTransaction({ network: 'devnet' | 'mainnet', transaction })`, `signMessage({ message })` and
`offchainMessage(text)`; `hana.exportKey('solana')` exports the key. Since M4 of the Solana and Sui mainnet plan the
SDK (and `@hana-id/sodax/solana`, whose entry then lists `solana:mainnet`) passes `'mainnet'` on as asked, for any app:
the SDK is never the gate. The vault's any-app rule in `approvalSubject` (D1177) signs it only for a test app with the
fresh staff switch in a build with the Solana mainnet rule, and refuses every other app with `mainnet_not_allowed`
before any approval is shown or provider asked (the SDK has already opened the popup in the click, so a blank popup
opens and closes), in the chain's own words, `SOLANA_MAINNET_OFF` / `SUI_MAINNET_OFF` (D1185 point 2; the test-app
line stays for the other chains); `hana.sui` and `@hana-id/sodax/sui` likewise (`sui:mainnet`, D1179). The mainnet
wallet entries list the account only when `hana.mainnetDemo` is on once known (`listsMainnetAccount`, following
`mainnetDemoChanged`; D1185 point 1), and once the demo is known off their `connect()` refuses before `hana.login()`
with the same chain line (not known yet: sign-in goes on): advisory, the vault stays the gate. `tokenSend` takes an
optional `network` too (D1184): `'devnet'` by default for Solana (mainnet checks mainnet's listed tokens and rule),
`'testnet'` by default for Sui (mainnet builds the gas-coin form only; the fee-from-balance form names testnet and is
-32602 on mainnet, `SUI_TOKEN_SEND_ERRORS.mainnetBalanceFee`); it decides nothing about who may sign.

`solana_signTransaction` also takes an optional `sodaxData` (the M6 plan's section 2.5): a Sodax deposit's details
(the hub calls whose keccak256 the deposit signs) as `0x` and lowercase hex of 0 to 8 KiB (`SODAX_DATA_MAX_BYTES`,
`isSodaxDataHex`, `packages/core/src/protocol.ts`), one spelling only; the port drops any other. The SDK sends it only
when the app passes `hana.solana.signTransaction({ network, transaction, sodaxData })` and refuses another spelling
with -32602. The vault (`approvalSubject`, `packages/web/src/vault/signing.ts`) refuses it beside anything that isn't
a call to Sodax's pinned asset manager on mainnet (core `solanaSodaxDataAllowed`, the predicate
`solanaSodaxTransaction` uses too): 4100 `solana_other_program`, before any popup. Nothing reads it yet: the vault gives
its rule and its signer no Sodax option, so a Sodax deposit is refused as without it, and `signRequest` refuses a
Solana request carrying details before the key is derived. An older vault refuses the unknown key (no reply), so no
version gate is needed.

`solana_signTransaction {network: 'devnet', transaction}` (base64 of a wire transaction, at most 1,232 bytes; approval
kind `solana_tx`, context `{solanaNetwork: 'devnet'}`, so the digest binds it as `solana:devnet`). The approval bytes
are the transaction's message (what Ed25519 signs). The codec is `packages/core/src/solana/codec.ts`: strict
(minimal compact-u16 lengths, no trailing bytes, legacy or v0 only, no duplicate account keys, a sane header, indexes
in range, the fee payer not a program), tested byte for byte against `@solana/web3.js`. One shape is signed
(`solanaPlainTransfer`, the same function in the vault, the window and the signer): header 1/0/1, keys [the user,
the recipient, the System Program], one instruction `Transfer` (u32le 2 ‖ u64le lamports) from key 0 to key 1, more
than 0 lamports, no lookup tables. Anything else is refused before any popup, 4100 with the rule's words and its
reason: `solana_other_program`, `solana_not_one_instruction` (also a durable nonce, whose first instruction is
AdvanceNonceAccount), `solana_not_a_transfer`, `solana_lookup_tables`, `solana_other_fee_payer`,
`solana_other_signers`, `solana_send_to_self`, `solana_zero_amount`; bytes that don't decode are `invalid_request`.
A Solana message names no network, so before any popup the vault asks every provider in the block (`vault/solana.ts`
`SolanaView`), each time, the providers side by side and each one's two calls one after the other (nothing more of a
provider that isn't devnet): `getGenesisHash` (must be devnet's, `SOLANA_DEVNET_GENESIS_HASH` in core) and
`isBlockhashValid(recentBlockhash, {commitment: 'processed'})` (must be true on every one), with no credentials, no
referrer and no redirects, each answer read up to `SOLANA_RPC_MAX_BYTES` (16 KiB) and refused past it; a provider that fails, answers out of shape or is another cluster is `api_unavailable`
(`solana_rpc_unavailable`), a blockhash any of them doesn't vouch for is 4100 `solana_blockhash_unknown`. One
provider is enough (D1098 point 4). The check lives in `vault/chain-network.ts` (`checkSolanaNetwork(views, message,
network)`, the network the request names; a network without a view is 4200 "Solana mainnet is off in this Journear
Passport environment", nothing fetched) and `SolanaView` takes a network (M2d, D1166). On mainnet, which no request
can name yet, the view needs exactly two https providers on two hosts (not one host on two ports or paths, no
trailing-dot host, no IP literal or `localhost`, no credentials; a pair it refuses leaves mainnet off with a console warning, not the vault, and then devnet requests fail closed, below),
or one with the same refusals only when the vault tells it it is a demo build (`demoBuild: true`, the gate that builds
the view; D1173, the staff demo on PublicNode): that one must prove mainnet's genesis hash each time and call the
blockhash valid itself, with no re-ask ("no" is refused at once). A live app, a production build or a mainnet env
gets no mainnet view, one provider or two, so a mainnet request there is 4200. With two:
both proving mainnet's genesis hash each time,
both calling the blockhash valid, at `context.slot`s at most `SOLANA_MAX_SLOT_GAP` (32) apart (else unavailable);
exactly one "no" is asked again of both after `SOLANA_MAINNET_REASK_MS` (1,200 ms) and passes only as two "yes";
two "no" are refused at once. The slots are each provider's own word: the gap stops honest lag, not a liar. Mainnet refusals name "Solana mainnet" and carry `network: 'mainnet'`; devnet's words
and data are as above.
**The test-send check (M2g, Solana's half).** In a build with the mainnet view (a demo build whose env has
`solanaMainnet`), every devnet request is also asked of mainnet's view about the same recent blockhash, started at the
same time as the devnet check (`chain-network.ts` `withMainnetCheck`, shared with Sui): `SolanaView.blockhashOnAny`,
the reverse of the devnet question. Each mainnet provider is asked its genesis hash first, every time, then
`isBlockhashValid` at `processed`, and after a "no" its freshness: `getSlot` at `finalized` and `getBlockTime` of it
(on a JSON-RPC error answer, once more for the slot `SOLANA_BLOCK_TIME_FALLBACK_SLOTS`, 4, before it), within
`SOLANA_MAINNET_MAX_STATE_AGE_MS` (30 s) of the vault's server-corrected clock (`Clock`), so a node stuck behind can't
answer "no". A "no" read at a slot before that finalized slot (a load-balanced endpoint: the node that answered is a
slot or two behind the one that gave the finalized slot, common on mainnet) is asked once more after
`SOLANA_MIN_SLOT_REASK_MS` (800 ms) with `minContextSlot` set to it; behind again, a JSON-RPC error answer (-32016 or
any other code) or any other failure is unavailable (`SolanaView.atOrAfter`). One round otherwise, no other re-ask, the whole check
within `SOLANA_MAINNET_CHECK_BUDGET_MS` (20 s, as Sui's: the bound on up to five calls a provider, 8 s each), aborted
as soon as the devnet check refuses. Any mainnet provider calling the blockhash current is 4100 `solana_is_mainnet`
(whatever the other answered, or if it failed); a provider failing, out of time, out of shape, not on mainnet or not
fresh with no "current" from the other, or two "no" more than 32 slots apart, is `api_unavailable`
`solana_mainnet_check_unavailable`; only every provider answering a fresh "no" (one provider in the staff demo, or two
within the gap) lets the request go on. After Approve, right before the key is used, the vault asks mainnet's view the
same question once more (`chain-network.ts` `recheckSolanaMainnet`; the devnet providers aren't asked again), with
the same refusals: a refusal then signs nothing (Solana is never auto-approved, and `tryAutoSign` refuses a Solana
request outright, so every Solana signature passes it). In a demo build whose manifest names `solanaMainnet` but whose
providers the view refused at start-up (`mainnetRefused` in `SolanaViews`), every devnet request is refused as
`solana_mainnet_check_unavailable`; Sui does the same for a refused `suiMainnet` (`sui_mainnet_check_unavailable`, a
testnet request with a coin). Both refusals say "The request could not be signed"
(`errors.ts` `REQUEST_NOT_SIGNED`), with `chain: 'solana'`. When the devnet check refuses, its refusal is the
answer, words and data unchanged. A durable nonce never reaches the check: the signing rule refuses its
AdvanceNonceAccount in both shapes (a plain send's second instruction, a token send's System Program step). Without
the mainnet view, nothing changes. Left (security.md "Solana, phase 1"): a timing race, with one provider or two (a
mainnet blockhash made up to roughly 15-20 s ahead of a lagging provider (its finalized block under 30 s old)), which the ask before signing shrinks.
The window shows the EVM plain send's words ("{App} wants to send 0.5 SOL to
{recipient}", the network "Solana (test network)", or "Solana mainnet" for a staff mainnet demo request (D1178), the fee exact: 5,000 lamports per signature), the "What changes"
row, and in the folded details "Solana transaction": To, Amount (SOL and lamports) and Block hash. The signer
(`solana/sign.ts`) re-decodes and re-checks the message against its own key's address, signs it and returns
`{signature: base58, signedTransaction: base64}` (the one signature slot filled), ready for `sendTransaction`.

**Messages (phase 2a).** `solana_signMessage {message}` (base64 of the bytes, signed exactly as they are; the port
takes any size up to the sign cap, an empty one included, so the vault can say why it refuses one). Approval kind
`solana_message`, no context (a message names no network, as NEP-413), never auto-approved
(`NEVER_AUTO_APPROVED_KINDS`), no provider asked. A Solana message signature is Ed25519 over the bytes with no prefix,
the same as a transaction's, so `packages/core/src/solana/message.ts` `classifySolanaMessage` (the same function in
the vault before any popup, in the window on its own decode, and in the signer `signSolanaMessage` from its own key's
address) signs exactly two forms, 1 to 65,535 bytes in all:

- **Readable text**: valid UTF-8 and display-safe (`isDisplaySafeText`) with, on Solana and Sui (D1112), no default-ignorable
  code point, no blank-looking character (U+2800, U+3000, U+00A0, U+1D159), no `\r` but before `\n`, no enclosing or
  overlay mark (any of canonical combining class 1, `SOLANA_OVERLAY_MARKS`) and no more than three combining marks in a row (`SOLANA_MAX_MARKS`, D1110, raised from two by D1119; the other chains keep the
  display-safe rule as it is), a first byte of 0x20 or more, not starting
  with `hana-id`, not holding the user's raw 32-byte public key at any offset, and not accepted by the strict
  transaction decoder.
- **An off-chain message** (`\xffsolana offchain`, version 0 or 1), parsed strictly to the specification's layout
  (tested byte for byte against `@solana/offchain-messages` 8.6.0, a dev dependency of `@hana-id/core`'s tests only):
  v0's stated length equal to the bytes left, its format 0 (0x20 to 0x7e), 1 or 2 with 0 and 1 at most 1,232 bytes in
  all; v1's signers strictly ascending; at least one signer; a body that isn't empty and is display-safe text; the
  signer list exactly the user's own key, once.

Everything else is refused before any popup, 4100 with the approved words and its reason: `solana_message_empty`,
`solana_message_too_long`, `solana_message_not_text`, `solana_message_could_be_transaction` (holds the raw key, or
decodes as a transaction), `solana_message_reserved` (starts with `hana-id`), `solana_offchain_unsupported` (the
domain is there but the version, format or layout isn't one read; the older command-line "version 0" too),
`solana_offchain_other_signers`, `solana_sign_in_other_address` (D1110: a message, text or off-chain body, whose
whole text read as a to z only (NFKD, lower case, every other character taken away) holds the Sign In With Solana
header's words, unless its first
line ends with the exact header and its second, a trailing `\r` dropped, is exactly the user's address;
`solanaSignInLines`; a sign-in whose domain is empty, a bare `https://` or only spaces is `solana_message_not_text`). The window shows it as `personal_sign`: "{App} wants you to sign a message", the
text in full (an off-chain message's body only), the blue note that the signature counts everywhere; any first line
ending " wants you to sign in with your Solana account:" (a trailing `\r` dropped, a leading `http(s)://` taken off
the domain) gives EIP-4361's "{App} wants you to sign in to {domain}" and its amber line unless the domain is exactly
the page's host. The fold: "Solana message", "Kind" ("Text" or "Off-chain
message"), a v0 message's "App ID" (base58, the app's claim), the size and the bytes. The vault answers
`{address, signature: base58}`; the SDK resolves Wallet Standard's `{signature, signedMessage, publicKey}` as bytes,
`signedMessage` always exactly the bytes sent. `hana.solana.offchainMessage(text)` builds the version 1 off-chain
message of `text` for the user's address alone (`encodeSolanaOffchainMessageV1`).

**Token sends (phase 3a, D1113, D1115; built, refused in every build without phase 3b's check, below).** The vault, the
window and the signer all call `solanaTransaction` (`packages/core/src/solana/token.ts`): a message any of whose
instructions calls Token, Token-2022 or the ATA program goes to `solanaTokenSend`, anything else to
`solanaPlainTransfer` as above. The one token shape: the user the fee payer and only signer, no lookup tables, ATA
`Create` (data empty or 00) or `CreateIdempotent` (01) with accounts [the user, the recipient's token account, the
recipient's wallet, the mint, System Program, Token program], then Token `TransferChecked` (0c ‖ u64le amount ‖ u8
decimals) with [source, mint, destination, the user]; exactly those 8 keys, the two token accounts the only writable
non-signers, in any order. Both token accounts are computed (`solanaTokenAccount`, the associated token account
address on `@noble/*`) and must be the request's. Refusals (4100, the rule's words): `solana_token_2022`,
`solana_token_wrapped_sol`, `solana_token_no_recipient`, `solana_not_a_token_send`, `solana_token_other_source`,
`solana_token_wrong_account`, `solana_token_bad_recipient`, `solana_token_wrong_decimals`,
`solana_token_send_to_self`, `solana_token_zero_amount`, and phase 1's. The decoded request is `solana_tx` with
`send: 'token'` and `tokenSend` (`{from, to, mint, source, destination, amount, decimals, open, feeLamports,
recentBlockhash, version}`; a plain send is `send: 'sol'` with `transfer`). The window: "{App} wants to send 25 USDC
to {recipient}" and "This is the real USDC token ({mint})." for a mint on `KNOWN_TOKENS.solana` (devnet: Circle's
USDC and EURC; mainnet: USDC since M3c, D1172; a devnet request naming a mint only mainnet lists is
`solana_other_network`, refused before any popup), or "25,000,000 units of an unlisted token" and the unlisted line; one "What changes"
row to the recipient's wallet; the fee 5,000 lamports; no big "Sends" figure; in the fold To, Token, Amount (units),
"Token account", "Recipient’s token account" and Block hash. The vault refuses every token send before any popup
(`solana_token_check_off`) unless its `SubjectRules.solanaTokenSends` is set, which phase 3b does (`vault.ts` `solanaTokenRules`) where `solana.preview` is on,
together with the two-provider check that reads the setup fee and holds Approve until the send is exact. The
signer (`signSolanaTransfer`) signs either shape, re-checked from its key's own address.

**The SDK builds a token send (phase 3c, D1113 point 9; built, usable once token sends are on).**
`hana.solana.tokenSend({ mint, to, amount, decimals, recentBlockhash })` (`packages/web/src/client/solana.ts`) returns
the unsigned transaction for `hana.solana.signTransaction`, so an app needs no Solana library. It is synchronous and
pure: no port request, no network, no key. It calls core `buildSolanaTokenSend` (`packages/core/src/solana/
token-build.ts`), which writes the one shape with `CreateIdempotent` (open the recipient's account if missing) in a
legacy message, keys ordered as `@solana/web3.js`'s `TransactionMessage` compiles them (byte-equal to it, tested),
one zeroed signature slot, the user from the session's Solana address; then runs `solanaTokenSend` on its own output
against the devnet list. What the rule refuses throws 4100 with the rule's `reason` and words (`chain: 'solana'`, as
the vault answers); arguments of the wrong form throw -32602 with the three approved strings
(`SOLANA_TOKEN_SEND_ERRORS`); logged out or Solana off, 4100. Nothing trusts it: the vault, the window and the
signer still check the bytes as above.

### Sui requests (phase 1, D1095, D1103; personal messages, phase 2a, D1112, D1111; phase 3a token sends, D1122; built, switched off in every env)

The user's Sui address is `"0x"` ‖ hex(BLAKE2b-256(`0x00` ‖ the `("sui", "ed25519")` key's public key)) (Key
derivation, below): its own key, never the Stellar, NEAR or Solana one. Everything Sui is behind the manifest's `sui`
block (`packages/env/src/sui.ts`: `network: 'testnet'`, `graphql`, optional `graphqlFallback`, each a GraphQL URL whose
path is exactly `/graphql`; only a testnet `local*`/`sandbox*` env may have it, and no checked-in manifest does). The
build turns it into `HanaEnv.sui` (`gen-envs.ts`) and the API's `SUI_GRAPHQL_ORIGINS` and `SUI_WALLETS` vars
(`gen-wrangler.ts` `suiVars`); the vault page's CSP `connect-src` adds the origins (`page.ts` `suiGraphqlOrigins`).
Without the block nothing changes anywhere: no address is derived or reported, every Sui request and export is refused
(4200), no provider is asked, and the API takes no Sui record or export label (`apps/api/src/sui/switch.ts`). The
block may also carry a `mainnet` sub-block (M2b, D1164; no env has one; envs/README.md "sui.mainnet"): two mainnet
gRPC-web providers, both required, which become `HanaEnv.suiMainnet` (and `suiMainnetPreview` for the window's test
run) and join `SUI_GRAPHQL_ORIGINS` (and `EVM_PREVIEW_ORIGINS`). The vault builds a mainnet `SuiGrpcView` from
`suiMainnet` only in a demo build (a test app in a dev testnet env; else none, and no mainnet provider is ever asked),
Since M3e the port takes `mainnet`, and a mainnet request reaches the view only under the staff demo: the env's
`sui.mainnet.demoSends` flag (`HanaEnv.suiMainnetSends`), the test-send check wired (`suiTestSendWired`), a demo build
and the staff switch (`vault.ts` `suiMainnetRules`, `signing.ts` `suiMainnetAllowed`; any other app or build gets
`mainnet_not_allowed` before any popup). The subject's network is the one value the providers (with the signing rule
run for it), the window and the signer see; a Sui send has no ask again before signing (a coin at its version and
digest is a fixed fact). A mainnet send's network row reads "Sui mainnet". In such a build each testnet request is
also asked of it (M2g, the test-send check, below).

With it, the vault derives the address from PRK at login and every unlock (`vault.ts` `solanaOf`, which gives both)
and never stores it; the wallet record carries it beside NEAR's (v4 proofs, "Wallet directory" above), and Passport
Home shows, compares and moves it. `PortAddresses` gains an optional `sui`, sent only to an SDK whose hello names
`SUI_SDK_MIN` (0.9.0, Solana's release) or later; an older SDK can't sign for or export it either. The approval window
refuses a Sui request itself in a build without the switch. The SDK's `hana.sui` (`packages/web/src/client/sui.ts`) has
`address`, `publicKey`, `signTransaction({ network: 'testnet', transaction })` and `signPersonalMessage({ message })`;
`hana.exportKey('sui')` exports the key. Beside `sui` the vault sends `suiPublicKey`, base64 of the 32-byte Ed25519
public key (derived from PRK with the address, never stored, nothing about either changes); core's `isPortAddresses`
takes it only as canonical base64 of 32 bytes whose Sui address is the `sui` beside it, and the client keeps it out of
`hana.addresses` and `accountsChanged` (`hana.sui.publicKey` gives a copy). Wallet Standard accounts carry the key.

`sui_signTransaction {network: 'testnet', transaction}` (base64 of BCS `TransactionData`, at most 16 KiB; approval kind
`sui_tx`, never auto-approved, context `{suiNetwork: 'testnet'}`, so the digest binds it as `sui:testnet`). The
codec is `packages/core/src/sui/codec.ts`, our own minimal BCS reader on `@noble/hashes` and `@scure/base` (no Sui SDK
in the vault): strict (minimal ULEB128, no trailing bytes, V1 and programmable transactions only, every enum variant
known or refused, never skipped), tested byte for byte against `@mysten/sui` (`bcs.TransactionData.parse`, the digest
against `TransactionDataBuilder.getDigestFromBytes`). A shared-object input keeps its id, initial shared version and
whether it is passed `mutable` (true only for Sui's `Mutable` access; `NonExclusiveWrite` decodes and is not), and
`suiPureBytes` reads a pure input as exactly one BCS `vector<u8>` (shortest ULEB128 length, no byte after, else
`length_not_canonical`, `length_past_end` or `bytes_after_end`): what the Sodax Sui deposit reader reads
(`readSodaxSuiDeposit`, below). A rule that pins a shared object a
Move function takes `&mut` requires `mutable === true` and never accepts `false` (so `NonExclusiveWrite` is refused). For a plain SUI send (`suiPlainSend` in the vault,
window and signer), the sender is the user, who is also the gas owner (so the only signer) and pays
from 1 to 32 gas payment entries: their own coins and at most one coin reservation of their own SUI address balance
(D1108; as `tx.build` adds it first when the address has a balance). A reservation is an object ref whose digest is the
amount (u64le) ‖ the epoch (u32le) ‖ twenty `0xac` bytes and whose id is the balance's accumulator field id (a dynamic
field of `0xacc` keyed by the owner, type `Key<Balance<SUI>>`) XOR the chain identifier: core `suiCoinReservationId`
derives testnet's for the sender and the rule takes only that (the rule takes the request's network, M3c; mainnet's is `sui_other_network`, any other, such as
another coin's balance or another address's, `sui_other_inputs`, one reserving 0 `sui_no_gas_payment`; the decoder refuses an id listed twice). Sui's validators unmask
it with their own chain identifier and need the field to exist and be the sender's (`coin_reservation.rs`), so it binds
the transaction to testnet without a provider; exactly `SplitCoins(GasCoin,
[amount])` then `TransferObjects([that coin], recipient)`; exactly two pure inputs, an 8-byte amount over 0 and a
32-byte recipient other than the sender; an expiration that names a chain names testnet's. Anything else is refused
before any popup, 4100 with the rule's words and its reason: `sui_other_sender`, `sui_sponsored`,
`sui_no_gas_payment` (an empty payment), `sui_too_many_gas_coins`, `sui_other_network`, `sui_move_call`, `sui_not_a_send`,
`sui_other_inputs`, `sui_send_to_self`, `sui_zero_amount`; bytes that don't decode are `invalid_request`. Most Sui
transactions name no network, so before any popup the vault asks every provider in the block (`vault/sui.ts`
`SuiView`), each time and at once, one GraphQL query: `checkpoint(sequenceNumber: 0) { digest }` (must be testnet's
chain identifier, `SUI_TESTNET_CHAIN_IDENTIFIER` in core) and `multiGetObjects` of the gas coins (not the reservation, no object) at their exact versions
(each must exist with that digest, owned by the sender; by version, so this proves the coins exist on testnet, not
that they are unspent; with the reservation alone, the chain identifier only, `SUI_CHAIN_QUERY`), with no credentials, no referrer and no redirects, 8 s each,
each answer read up to 16 KiB; a provider that fails, answers out of shape or is another network is `api_unavailable`
(`sui_rpc_unavailable`), coins any of them doesn't vouch for are 4100 `sui_gas_unknown`. One provider is enough on
testnet (Mysten's; mainnet-readiness 7.25). The check lives in `vault/chain-network.ts` (`checkSuiNetwork(views, bytes,
owner, network)`, the network the request names, which is also the network `suiTransaction` reads the bytes with since
M3c, so a mainnet request sending a token only testnet lists is 4100 `sui_other_network` before any provider is asked; a network without a view is 4200 "Sui mainnet is off in this
Journear Passport environment", nothing fetched; M2e, D1166's Sui note). Mainnet, which no request can name yet, has
its own reader, `vault/sui-grpc.ts` `SuiGrpcView`, on gRPC-web: exactly two https origins on two hosts (no port, path,
query, credentials, trailing-dot host, IP literal or `localhost`, letter case normalised; a pair it refuses leaves mainnet
off with a console warning, not the vault). Per provider, one call after the other and the two side by side, every
time, one provider's failure stopping the other's calls: `LedgerService/GetServiceInfo` (its chain identifier must be
mainnet's, else nothing more is asked of it; its checkpoint height kept), then one `LedgerService/BatchGetObjects` of the gas and token coins at their versions (core
`parseBatchGetObjects`, strict). A coin stands only with the transaction's digest, owner kind address and the sender as
owner; a per-object `NOT_FOUND` (5) or `OUT_OF_RANGE` (11) is "not there", any other status or call failure is
unavailable. The two heights must be at most core's `SUI_MAX_CHECKPOINT_GAP` (60) apart, checked before the answers
are read (each height is the provider's own word: the gap stops honest lag, not a liar). The same answer from both is
the answer; exactly one `valid` is asked again of both after `SUI_MAINNET_REASK_MS` (1,000 ms) and passes only as two
`valid`, else the strictest refusal of either round; two refusals are the stricter at once, never re-asked. Each call
has 8 s (the body's read included, whatever the fetch does with the abort), the whole check `SUI_GRPC_CHECK_BUDGET_MS`
(20 s), answers up to 64 KiB, with the window transport's rules (no credentials, referrer, cache or redirect). With no
coin (the address balance alone) both must still answer mainnet's chain identifier within the gap. A transaction the signing rule refuses (`suiTransaction`, testnet's in M2) is refused in its words before any
provider is asked. Mainnet refusals
say "Sui mainnet" and carry `network: 'mainnet'`; testnet's words and data are as above.
**The test-send check (M2g).** In a build with the mainnet view (a demo build whose env has `suiMainnet`), a testnet
request with any coin object (gas or a token send's) is also asked of mainnet's pair, started at the same time as the
testnet check (`chain-network.ts` `withMainnetCheck`, the coins from the same single `suiTransaction` evaluation):
`SuiGrpcView.anyCoinOn`, one round of the same calls with the same gap check and 20 s budget, no re-ask, aborted as
soon as the testnet check refuses. Either provider holding any one coin at its id, version and digest (whoever owns
it) is 4100 `sui_is_mainnet`; either failing,
out of time, out of shape, not on mainnet, the two more than 60 checkpoints apart, or a coin named twice is
`api_unavailable` `sui_mainnet_check_unavailable`; only both answering that they hold none lets the request go on.
Both refusals say signing.ts's generic "The request could not be signed", with `chain: 'sui'`. Both checks are
settled before answering: when the testnet check refuses, its refusal is the answer, words and data unchanged. The
one shape with no coin object, a plain SUI send paid by the address balance's reservation alone, asks nothing of
mainnet: the reservation's mask binds it to testnet offline. The line is `errors.ts` `REQUEST_NOT_SIGNED`, shared
with signing.ts. Without the mainnet view, nothing changes. Solana's devnet path asks mainnet the same way
("Solana requests" above). The window shows "{App} wants to send 0.5 SUI to {recipient}", the
network "Sui (test network)" ("Sui mainnet" for a mainnet send, M3e), the fee as its most ("Up to {gas budget} SUI"), and in the folded details "Sui
transaction": To, Amount (SUI and MIST), Max fee (SUI and MIST) and Transaction ID. The signer (`sui/sign.ts`
`signSuiTransfer`) re-decodes and re-checks the bytes against its own key's address, signs BLAKE2b-256(`[0, 0, 0]` ‖
bytes) and returns `{bytes, signature, digest}` (`signature` base64 of `0x00 ‖ signature ‖ public key`, `digest` the
transaction's base58 id), ready for `executeTransaction`.

**Token sends (phase 3a, D1122; built; signed only where phase 3b's check runs, below, which is off in every env).** The vault, the window and
the signer all call `suiTransaction` (`packages/core/src/sui/token.ts`). In its default rule, `suiSendTransaction`, a transaction with a Move call, a coin object
or a `FundsWithdrawal` among its inputs goes to `suiTokenSend`, anything else to `suiPlainSend` as above. The decoder
now keeps every Move call's type arguments (`typeArguments`, canonical `SuiTypeTag`s; `suiTypeText` prints them as Sui
does, `0x` and 64 hex characters, `::module::Name`, `<…>` joined by ", ") and refuses a module, function or type name
that isn't a Move identifier of at most 128 characters (Sui's `max_move_identifier_len`, D1125) (`malformed`). The one token shape: Sui's own `0x2::pay::split_and_transfer<T>(coin,
amount, recipient)`, last, with `MergeCoins(Input coin 0, [Input coin 1 …])` before it only, and always, when there are
2 or more coins; inputs exactly 1 to 32 owned coin objects, an 8-byte amount over 0 and a 32-byte recipient, each used
once; `T` a struct with no type parameters, not `0x2::sui::SUI`; the gas coin used nowhere; no coin twice or also a gas
coin; the recipient not the user, not a coin or gas entry of the request, not `T`'s package, not below `0x10000`. So
the token, the amount and the recipient are all in the signed bytes, and the chain fails the send if the coin isn't a
`Coin<T>`. The sender, sponsor, gas and network rules are phase 1's (`suiGasRule`, first), with one addition: a token
send may name no gas payment at all when its expiration is `ValidDuring` or `Validity` naming testnet's chain, with
both epochs named, in order, at most one apart (`SUI_EMPTY_PAYMENT_MAX_EPOCHS`: this epoch and the next, as `tx.build`
makes it; else `sui_no_gas_payment`) (the fee then comes from the SUI address balance, as `tx.build` does it for a token send when that balance covers the
budget; a plain SUI send with an empty payment stays `sui_no_gas_payment`). Refusals (4100, the rule's words):
`sui_token_address_balance` (any `FundsWithdrawal`, or a coin input in the coin reservation form, checked before the
shape), `sui_token_no_type` (a coin split and
transferred, the shape `coinWithBalance` builds), `sui_token_no_amount` (a whole coin moved), `sui_token_is_sui`,
`sui_not_a_token_send`, `sui_token_too_many_coins`, `sui_token_bad_recipient`, `sui_token_send_to_self`,
`sui_token_zero_amount`, and phase 1's (another Move call is `sui_move_call`, whose words, with `sui_not_a_send`'s and
`sui_other_inputs'`, now say "a plain SUI or token send"). The decoded request is `sui_tx` with `send: 'token'` and
`tokenSend` (`{from, to, coinType, coinPackage, coinName, amount, coins, gasBudget, gasPrice, gasCoins, reservation,
feeFromBalance}`; a plain send is `send: 'sui'` with `transfer`, the only one the phase 2 test run reads). The window:
"{App} wants to send 25 USDC to {recipient}" and "This is the real USDC token ({type})." for a type on
`KNOWN_TOKENS.sui` (testnet and mainnet: Circle's USDC; the mainnet one is checked against Circle's page, D1175), or "25,000,000 units of an unlisted token" and the
unlisted line, with the amber copy line ("This is not the USDC Journear knows ({type}). It may be a copy.",
`suiImitatedSymbol`) for an unlisted type whose module or struct name, `_` taken out, has a listed symbol's shape; one "What changes" row
to the recipient; the fee "Up to {gas budget} SUI"; no big "Sends" figure; in the fold To, Token (the whole type),
Amount (units), "Coins used" (each coin's id), Max fee and Transaction ID. The vault's testnet check asks for the
token's coins in the same query as the gas coins (`SuiView.testnetGasCoins(gas, owner, tokenCoins)`, answers read up
to 32 KiB): a gas coin not vouched for stays `sui_gas_unknown`, a token coin not there as the user's at its version and
digest is 4100 `sui_coin_unknown`; with no gas coin the token's coins alone prove testnet. The coin's type isn't
checked there (a wrong one fails on chain). The vault refuses every token send before any popup
(`sui_token_check_off`, after the rule's own refusals) unless its `SubjectRules.suiTokenSends` is set, which
`vault.ts` `suiTokenRules` does only in a build with `sui` and `sui.preview` (phase 3b, in `refuseEarly` and `sign`),
the build whose window runs the two-provider check that holds Approve ("Sui token-send check", below). The signer
(`signSuiTransfer`) signs either shape, re-checked from its key's own address.

**Personal messages (phase 2a, D1112, D1111).** `sui_signPersonalMessage {message}` (base64 of the bytes; the port
takes any size up to the sign cap, an empty one included, so the vault can say why it refuses one). Approval kind
`sui_message`, no context (a message names no network), never auto-approved (`NEVER_AUTO_APPROVED_KINDS`), no provider
asked. The signer (`sui/sign.ts` `signSuiPersonalMessage`) signs Ed25519 over BLAKE2b-256(`[3, 0, 0]` ‖
ULEB128(length) ‖ bytes), Sui's personal-message intent and the message as a BCS byte vector (`sui/message.ts`
`suiPersonalMessageSigningDigest`, tested byte for byte against `@mysten/sui`'s `Ed25519Keypair.signPersonalMessage`
and `verifyPersonalMessageSignature`); a transaction is signed under `[0, 0, 0]`, so the two never stand for each
other. `sui/message.ts` `classifySuiMessage` (the same function in the vault before any popup, in the window on its
own decode, and in the signer) signs readable text only, 1 to 65,535 bytes: not starting with `hana-id`, valid UTF-8
and readable by Solana's strict text rule, the same function (`solana/message.ts` `readableText`: display-safe, no
default-ignorable code point, no blank-looking character, no lone `\r`, no enclosing or overlay mark, at most
`SOLANA_MAX_MARKS`, three, combining marks in a row), and, if Solana's loose sign-in detector (`signInHeaderIn`, letters only
over the whole text) finds the Sui header's words, the first line ending exactly " wants you to sign in with your Sui
account:", then, as Solana's, a second line (a trailing `\r` dropped) that is exactly the user's address (D1120: no
other case, no short form, no space; a missing or empty line too), and a domain that isn't empty or blank. The
signer checks the address from its own key, the vault and the window from the session's. No first-byte rule (Solana's is about transactions). Everything
else is refused before any popup, 4100 with the approved words and its reason: `sui_message_empty`,
`sui_message_too_long`, `sui_message_reserved` (Solana's words), `sui_message_not_text` (unreadable bytes are refused,
never shown raw; an inexact or site-less sign-in too), `sui_sign_in_other_address` ("This sign-in message is for
another Sui address", D1120). The window shows it as `personal_sign`: "{App} wants you to sign a message",
the text in full, the blue note that the signature counts everywhere, no network row; a first line with the exact
header gives "{App} wants you to sign in to {domain}" (a leading `http(s)://` taken off) and its amber line unless the
domain is exactly the page's host. The fold: "Sui message", the size and the bytes. The vault answers `{address,
signature}` (`signature` base64 of `0x00 ‖ signature ‖ public key`); the SDK resolves the Wallet Standard's `{bytes,
signature}`, `bytes` always exactly the base64 of what was sent.

**The SDK builds a token send (phase 3c, D1122 point 11, D1125; built, usable once token sends are on).**
`hana.sui.tokenSend({ coinType, to, amount, coins, gasPrice, gasBudget, gasPayment, epoch })`
(`packages/web/src/client/sui.ts`) returns the transaction's bytes for `hana.sui.signTransaction`, so an app needs no
Sui library to build it (it still reads the coins and the gas price from an RPC). It is synchronous and pure: no port
request, no network, no key. It calls core `buildSuiTokenSend` (`packages/core/src/sui/token-build.ts`), a small BCS
writer, the mirror of `codec.ts`'s reader, that writes the one shape: the coins (`ImmOrOwnedObject`, in the order
given), the amount (pure u64) and the recipient (pure address) as inputs; `MergeCoins(Input 0, [Input 1 …])` when
there are 2 or more coins, then `0x2::pay::split_and_transfer<T>(Input 0, amount, recipient)`; the user as sender and
gas owner; the expiration `None` with gas coins, or with `gasPayment` empty (the fee from the user's SUI address
balance) `ValidDuring { epoch, epoch + 1, testnet's chain identifier, a random u32 nonce }`, as `@mysten/sui`'s
resolver writes both (byte-equal to its `Transaction` for the same inputs, tested, and the partner guide's recipe,
built by that library's own resolver from an offline fake client, is the same bytes). The recipient must be `0x` and
64 hex characters (never padded); the type's package may be short (`0x2`), its module and name at most 128
characters. Each argument and each list entry is read once (a getter or a sparse list can't show the checks one
value and the writer another), and a gas coin listed twice is the shape error. Then it runs `suiTransaction` on its own
output from the session's Sui address. What the rule refuses throws 4100 with the rule's `reason` and words (`chain:
'sui'`, as the vault answers); arguments of the wrong form throw -32602 with the four approved strings
(`SUI_TOKEN_SEND_ERRORS`); logged out or Sui off, 4100. Nothing trusts it: the vault, the window and the signer still
check the bytes as above.

### Solana test run (phase 2, D1104, D1109; built, switched off in every env)

The approval window can test-run a plain SOL send with two providers and say only when something is wrong. It is
behind its own manifest block, `solana.preview` (`{rpc, rpcFallback}`, `packages/env/src/solana.ts`; with the
`solana` switch, so only in a testnet `local*`/`sandbox*` env; no checked-in manifest has it). The build puts it into
`HanaEnv.solanaPreview` (`gen-envs.ts`; the auth pages only, never the vault's envs) and its two origins into the
auth Worker's `EVM_PREVIEW_ORIGINS` beside the EVM preview's (`pages-wrangler.ts` `previewOriginsVar`), so only
`/approve`'s `connect-src` names them (`pages.ts` `previewOrigins`). It backs nothing: the vault's own devnet check
(above) gates signing, and the test run never holds Approve.

The engine is `@hana-id/core/solana-preview` (workspace only, not published): `solanaTestRunSource` asks each
provider devnet's genesis hash (on every run, not again on the agreement's retry within it; a provider not proved on
the latest run gets no re-check, D1163), `getMultipleAccounts([from, to])` and `simulateTransaction` of
the unsigned transaction (the window's own bytes, re-decoded and checked against the transfer; `sigVerify: false`,
`replaceRecentBlockhash: false`, both accounts asked back, `minContextSlot` the read's slot, commitment `confirmed`),
each call to one provider at least `SOLANA_PROVIDER_SPACING_MS` (1.2 s) after the one before and never overlapping
(OnFinality's keyless endpoint takes one request a second, its CORS preflight counted), one failed call tried once
more, the two providers side by side, through the EVM preview's `fetchTransport` (no credentials, referrer or cache;
answers size-capped: one over the cap is its own `too_large`, not tried again). `parse.ts` is strict (lamports past
2^53, a non-null `replacementBlockhash`, pre-balances not exactly one per account key, a simulation slot below the
read's, or a wrong shape are malformed). `agreeSolanaReads` (`agree.ts`) is the rule:

| The two answers | Result |
|---|---|
| either unavailable (network, timeout, refused, malformed, unsupported, not devnet), or more than 32 slots apart | unavailable |
| one fails, the other succeeds | disagree |
| both fail | would fail (for want of funds only when both name the same funds error) |
| both succeed, every watched account (lamports, owner, data, executable) the same before and after, the same pre-balances and fee | the run |
| both succeed, anything else differs | asked once more at the larger of the four slots; then disagree |

`solanaTestRunView` (`view.ts`) turns it into the EVM preview's view: nothing for a run that is exactly the card
(`notAsShown` false: the sender's balance changes by exactly −amount −fee and the recipient's by exactly +amount,
counted from the simulation's own pre-balances, and neither account's owner, data or executable flag changes); for
anything else, either way, the red "more leaving" line with one SOL row for the sender; would fail is
the amber would-fail line (its SOL wording for funds); disagree the amber "didn't agree" line; unavailable nothing.
The window's side is `packages/web/src/auth/preview/solana-test-run.ts` (`solanaWindowPreview`, a `WindowPreview` as
the EVM one): its slot is hidden until there is a line (no loading or quiet line), the run has 10 s, a red line
raises the buttons to red (D1049) and restarts the Approve guard. Approve's re-check, only after a run older than
`RECHECK_AFTER_MS` (10 s), simulates once more per provider within 3 s with "Checking it again before you approve…";
only both now failing stops the press (would fail, "This changed since you opened it"), and the next press goes
through. The digest and what is signed are never touched. Any page in the browser can silence the run by spending
OnFinality's one-a-second keyless limit (docs/security.md, mainnet-readiness row 7.27). The probe `scripts/solana-provider-probe.ts`
(docs/operations.md "Solana test run") checks a pair of endpoints by hand; with `--network mainnet` (M2c), a mainnet pair,
or one endpoint in the staff demo's one-provider mode (D1173, said on its first and last lines).

**By network (M2f).** The window keeps one source per network (`solanaWindowSources`): devnet's from
`solanaPreview`, built when the window opens, as before; mainnet's only from `solanaMainnetPreview` (manifest
`solana.mainnet.preview`), told `mainnet` (so both providers must answer mainnet-beta's genesis hash), built when a
mainnet request first asks and then kept. The request's decoded network picks it, for the plain send's run and the
token send's check alike. No mainnet pair, or any other name: no source (the plain send runs nothing, the token check
holds Approve). D1173: mainnet's may rest on one provider (`solanaMainnetPreview` without `rpcFallback`; any one
https host meeting the rules, PublicNode the chosen one) only for a test app's request in a demo build (`devEnv` on
testnet and the request's `testApp: true`, `solanaWindowDemoBuild`, checked on every request, as the vault's
`demoBuild`): core's source then takes one endpoint with `oneProvider:
true` (mainnet only), and its one reading stands for both sides of the agreement, so every shape, slot and
exact-change rule holds but no second company is asked. One provider for a live app's request, in any other build,
or for devnet, gives no source, a given one included; so does a second that isn't a URL string. Only devnet reaches the window today (the port), so the mainnet source is never built.

### Sui test run (phase 2, D1112, D1114; built, switched off in every env)

The approval window can test-run a plain SUI send with two providers and say only when something is wrong (the
Solana test run's pattern, above). It is behind its own manifest block, `sui.preview` (`{grpc, grpcFallback}`,
`packages/env/src/sui.ts`; with the `sui` switch, so only in a testnet `local*`/`sandbox*` env; no checked-in manifest
has it). Each is a bare `https` origin (no path: gRPC-web methods are paths of their own), another origin from the
other, and outside `local*` envs another registrable domain (so in `sandbox*` envs too). The build puts it into `HanaEnv.suiPreview`
(`gen-envs.ts`, the auth pages only, never the vault's `HanaEnv.sui`; `suiPreviewProblems` refuses any URL the
transport would refuse) and its two origins into the auth Worker's `EVM_PREVIEW_ORIGINS` beside the EVM and Solana
previews' (`pages-wrangler.ts` `previewOriginsVar`), so only `/approve`'s `connect-src` names them. It backs nothing:
the vault's own testnet check (GraphQL, "Sui requests" above) gates signing, and the run never holds Approve.

The engine is `@hana-id/core/sui-preview` (workspace only, not published; no Sui SDK). Sui's GraphQL has no
simulation a browser can use the same way, so it speaks Sui's gRPC API (`sui.rpc.v2`) over gRPC-web, binary
(`application/grpc-web+proto`): `grpc-web.ts` (framing, trailers, the gRPC status, an answer capped at 64 KiB; only the
headers `content-type` and `x-grpc-web` are sent, with no credentials, referrer or cache and redirects refused),
`protobuf.ts` (a strict reader: a singular field twice, a group or a truncated field is refused) and `messages.ts`
(the two requests, byte for byte what `@mysten/sui`'s generated encoder writes, and their answers, checked against
`@mysten/sui`'s generated types in the tests). `suiTestRunSource` (`source.ts`) asks each provider, per run,
`LedgerService/GetServiceInfo` (its chain identifier must be testnet's, `SUI_TESTNET_CHAIN_IDENTIFIER`; its latest
checkpoint is kept) and `TransactionExecutionService/SimulateTransaction` of the unsigned bytes (the window's own,
re-decoded and checked against the send; checks enabled, `do_gas_selection` false, a read mask of only the digest,
the effects' status, epoch, gas and changed objects, and the balance changes). A digest the provider gives must be the
bytes' own. A transaction the node refuses before running it because an object it names is stale or missing (gRPC
`INVALID_ARGUMENT` whose `grpc-message` holds one of Sui's own texts for that, `SUI_OBJECT_REFUSALS`: object not
found, unavailable for consumption, wrong digest, deleted) is that provider saying it fails; any other refusal,
`INVALID_ARGUMENT` included (an empty or misshapen request gets it too), is that provider unavailable, so a node
update can only make the run silent, never turn every send amber. Calls to one provider never overlap; the two providers run side by side;
each gets 2 calls per approval, at most 3. `agreeSuiRuns` (`agree.ts`) is the rule:

| The two answers | Result |
|---|---|
| either unavailable (network, timeout, refused, rate-limited, malformed, unsupported, too large, not testnet), or more than 60 checkpoints apart | unavailable |
| one fails, the other succeeds | asked once more after 1 s; then disagree |
| both fail | would fail (for want of funds only when both name the same funds error: `INSUFFICIENT_COIN_BALANCE` or `INSUFFICIENT_FUNDS_FOR_WITHDRAW`) |
| both succeed with the same epoch, gas, balance changes and changed objects | the run |
| both succeed, anything else differs | asked once more after 1 s; then disagree |

`suiTestRunView` (`view.ts`) turns it into the EVM preview's view: nothing for a run that is exactly the card
(`notAsShown` false: exactly two balance changes, the sender's SUI by exactly −amount −fee and the recipient's by
exactly +amount, the fee being the run's computation + storage − rebate and at most the gas budget; every object of
the sender's that changes is one of its gas coins, kept or merged away); for anything else the red "more leaving" line
with one SUI row for the sender (the fee apart); would fail the amber would-fail line (its SUI wording for funds);
disagree the amber "didn't agree" line; unavailable nothing. The window's side is
`packages/web/src/auth/preview/sui-test-run.ts` (`suiWindowPreview`, a `WindowPreview` as the Solana one): its slot is
hidden until there is a line, the run has 8 s, a red line raises the buttons to red (D1049) and restarts the Approve
guard. Approve's re-check, only after a run older than `RECHECK_AFTER_MS` (10 s), simulates once more per provider
within 3 s; only both now failing stops the press, and the next press goes through. The digest and what is signed are
never touched. The probe `scripts/sui-provider-probe.ts` (docs/operations.md "Sui test run") checks a pair by hand;
with `--network mainnet` (M2c), a mainnet pair.

**By network (M2f).** As Solana's (`suiWindowSources`): testnet's from `suiPreview`, built when the window opens;
mainnet's only from `suiMainnetPreview` (manifest `sui.mainnet.preview`), told `mainnet` (both must name mainnet's
chain identifier), built when a mainnet request first asks. No mainnet pair, or any other name: no source. Only testnet
reaches the window today.

### Solana token-send check (phase 3b, D1113; built, switched off in every env)

A token send can open the recipient's token account and lock a setup fee that is not in the signed bytes, so its
check **holds Approve** (D1113 point 5: no check, no token send), unlike the plain send's test run above. It runs only
where `solana.preview` is on; the vault takes token sends only there (`vault.ts` `solanaTokenRules` →
`SubjectRules.solanaTokenSends`, in `refuseEarly` and `sign`).

The engine is the same source, `solanaTestRunSource(...).tokenCheck({send, messageBytes})` (so one window keeps each
provider's calls spaced across both kinds). It re-reads the bytes with 3a's rule (`token-seam.ts` `readTokenSend`) and
refuses a request whose send differs, then per provider: `getGenesisHash` every time, `getMultipleAccounts` of six
accounts (the user, the user's token account, the recipient's, the recipient, the mint, the Rent sysvar) at
`confirmed`, and `simulateTransaction` of the unsigned send with the first five back (`minContextSlot` the read's).
`token-parse.ts` reads a mint (82 bytes), a token account (165 bytes; a COption's "none" ignores the bytes after it, as
spl-token writes only the tag) and the Rent sysvar (17 bytes) from raw bytes, and a success's `preBalances` and
`preTokenBalances` (required: `unsupported` without them; each balance's amount the exact decimal string, never
`uiAmount`). `token-check.ts` `tokenVerdict` holds one reading to the exact change:

| Account | Before → after must be exactly (from the run's own start) |
|---|---|
| the user (SOL) | −5,000 −setup fee; a plain System account |
| the user's token account | −amount; every other byte and its lamports the same; its start entry names the mint and the user |
| the recipient's token account, existing | +amount, the same way; its entry names the mint and the recipient |
| the recipient's token account, new | before missing or an empty System account; after the exact 165 bytes of a just-opened account, Token-owned, its start + setup fee |
| the recipient, the mint | lamports as at the start; everything else as read before (the mint's supply aside) |
| the run's `fee`, when given | 5,000 |

The setup fee is `rentMinimum` of 165 bytes ((128 + 165) × lamports per byte × threshold, only for a threshold of
exactly 1 or 2) less what the address holds at the start, never below 0. A reading whose two reads don't line up
(an account there before and not at the start, the recipient's or mint's bytes changed between them) is "unsettled".
`agreeTokenReads` combines two: either unavailable → unavailable; more than 32 slots apart → stale; both name the
recipient a mint or token account (`recipientKind`) → lost, before any "can't check" (a node lists every token account
among the keys in `preTokenBalances`, so such a recipient has an entry of its own, which the rule allows); either "can't
check" → unavailable; otherwise the same recipient kind and
verdict (exact with the same setup fee and "new account", not exact, would fail) and the user's two accounts the same
byte for byte, else one retry at the later slot, then disagree. `token-view.ts` says what Approve may do
(`solanaTokenCheckHolds`: on only for exact and would fail) and when a re-check says the same (`sameTokenCheck`).

The window's side is `packages/web/src/auth/preview/solana-token-check.ts` (`solanaTokenCheck`, a `WindowPreview`
with `holds()`; `approve-page.ts` disables Approve while `holds()` is true and checks it again on every press). Its slot
shows "Checking what this would do…" while it runs (12 s limit); then the "One-time setup fee" row ("Opens the
recipient's USDC account"; "token" for an unlisted one) when an account is opened, the amber "This isn't a normal
wallet. Check the address with {App}." (a multisig, a program's account, or an off-curve address), the amber would-fail
line, the red "more leaving" line, the red "This isn't a wallet address. Tokens sent to it would be lost.", or "Journear's
two checks didn't agree." / "Journear couldn't check this send." with "Check again" (runs it again, Approve off at
once). A red line raises the buttons to red (D1049). Approve's re-check, after a result older than 10 s, runs the whole
check again within 8 s ("Checking it again before you approve…"): the press goes through only when it says the same;
otherwise the fresh result is on show and the guard restarts; if it can't finish, the press doesn't go through. The
hold, the re-check and "Check again" are chain-neutral (`preview/held-check.ts` `heldCheck`, with the approved words
`TOKEN_CHECK_TEXT`), shared with Sui's check below. The probe's token run (`scripts/lib/solana-token-probe.ts`,
docs/operations.md) checks it on devnet by hand.

### Sui token-send check (phase 3b, D1122; built, switched off in every env)

Every fact the window shows of a Sui token send is in the signed bytes (the typed shape, above), so the check is the
net under that reader and the one place that finds a recipient's address to be an object's; it still **holds
Approve** (D1122 points 7 to 9: no check, no token send; anything but the exact send red with Approve off; an object
recipient red with Approve off). It runs only where `sui.preview` is on, and the vault takes token sends only there
(`vault.ts` `suiTokenRules` → `SubjectRules.suiTokenSends`, set in the same change as the window's hold).

The engine is the Sui test run's source, `suiTestRunSource(...).tokenCheck({send, txBytes})`. It re-reads the bytes
with 3a's entry (`suiTransaction`) and refuses a request whose send differs in any field (`unsupported`, nothing
asked), then per provider, one call after another: `GetServiceInfo` (testnet's chain identifier, every time),
`SimulateTransaction` of the unsigned bytes (as the plain run; a node's refusal of a stale or missing coin is "fails"),
and `LedgerService/GetObject` of the recipient's address (read mask `object_id`, `object_type`: gRPC `NOT_FOUND` is
"no object there"; an object answer naming that id is "an object"; any other answer makes that provider unavailable).
So three calls a provider; the agreement's one retry, a second later, asks the run and the recipient again (five at
most). Only the unsigned bytes and the recipient's address leave the browser. `token-check.ts`:

| The two readings | Result |
|---|---|
| either unavailable, or more than 60 checkpoints apart | unavailable |
| both find an object at the recipient's address | lost (before anything can make it "can't check") |
| one finds an object, the other doesn't | asked once more; then disagree |
| otherwise phase 2's `agreeSuiRuns`: retry, disagree, would fail as they are | the same |
| a run both gave | held to the exact change (`suiTokenVerdict`): exact, not exact, or unavailable (`malformed`) when a type it needs is left out |

The exact change (with amount a, token `T`, coins c0…ck and the run's own fee f = computation + storage − rebate):
f at most the gas budget; exactly these balance changes and no other: the user −a of `T`, the recipient +a of `T`, the
user −f of SUI (left out when f is 0), types compared parsed (`canonicalSuiType`: `0x2` and the full address are the
same), never as text; c0 still the user's, written, its `object_type` `0x2::coin::Coin<T>`; each of c1…ck there and
deleted; the gas coins still the user's or merged away; no other object of the user's changed; exactly one created
object, a `0x2::coin::Coin<T>` owned by the recipient; no other object ending with (or leaving) an address as its owner;
nothing else, except, when the fee comes from the SUI address balance (no gas coin, or a coin reservation), at most one
accumulator write with no owner before or after, read from its bytes (`parseAccumulatorWrite`): a split of exactly the
fee (over 0) from the user's `0x2::balance::Balance<0x2::sui::SUI>`. Any other accumulator write is not exact. `token-view.ts`:
`suiTokenCheckHolds` (Approve on only for exact and would fail) and `sameSuiTokenCheck` (the same kind: nothing else of
a result is shown).

The window's side is `packages/web/src/auth/preview/sui-token-check.ts` (`suiTokenCheck`, on the shared `heldCheck`;
`approve-page.ts` picks it for every decoded `send: 'token'` with the `sui` switch on, with or without providers;
without, nothing runs and it reads "couldn't check" with Approve off). "Checking what this would do…" while it runs
(8 s limit); exact: nothing; would fail: the amber would-fail line (Approve on); not exact: the red "more leaving"
line; an object recipient: the red "This isn't a wallet address. Tokens sent to it would be lost."; disagree and
unavailable: "Journear's two checks didn't agree." / "Journear couldn't check this send." with "Check again". Red raises
the buttons to red (D1049). Approve's re-check after 10 s runs the whole check again within 8 s and lets the press go
only when it is exact again (a coin spent in another tab meanwhile turns it amber and holds that press). No new string.
A plain SUI send is unchanged: silent, never held. The probe's token run (`scripts/lib/sui-token-probe.ts`,
docs/operations.md) checks it on testnet by hand.

### Solana and Sui mainnet network checks: core groundwork (M2a, D1137, D1163)

Core names both mainnets for the provider checks. `SOLANA_MAINNET_GENESIS_HASH` (mainnet-beta's, `5eykt4Us…`) and
`SUI_MAINNET_CHAIN_IDENTIFIER` (`4btiuiMP…`, exported now) sit beside the test networks' in frozen maps,
`SOLANA_GENESIS_HASH_OF` (`devnet`, `mainnet`) and `SUI_CHAIN_IDENTIFIER_OF` (`testnet`, `mainnet`), with
`isSolanaCheckNetwork` / `isSuiCheckNetwork` (own keys of those maps only). The port now recognizes `mainnet` on both
networks for staff demo sends (M3d and M3e). The SDK gates
(`SOLANA_SDK_MIN`, `SUI_SDK_MIN`, 0.9.0) are unchanged and the public SDK still uses the test networks. `suiTransaction` refuses a
testnet request's mainnet reservation or expiry, so the Sui signer refuses one. A Solana message names no network, so
`signSolanaTransfer`'s network only picks the token list: Solana's network gates are the port and the vault's provider
check. `test/solsui-mainnet-pins.test.ts` pins each by behaviour, and the signers' rule lines as a tripwire (gate 6
rewritten in M3c, below).

**The rules take a required network; Solana and Sui sends are valued (M3c, D1172).** Every
Solana and Sui rule and signer takes the network with no default and throws a TypeError without one:
`solanaTransaction`, `solanaTokenSend`, `buildSolanaTokenSend`, `signSolanaTransfer(seed, bytes, network)`,
`suiGasRule`, `suiPlainSend`, `suiTokenSend`, `suiTransaction` and `signSuiTransfer(seed, bytes, network)`. The decoder
passes the approval context's, each preview source the network it proves (its own `network` option, required), the Sui token-send builder testnet's (its
expiration is testnet's), and the vault's signer (`signing.ts` `signRequest`) the **approved subject's context**,
refusing (`invalid_request`, nothing signed) when the request names another network at signing time; every other
caller names devnet or testnet. On Sui the network picks the reservation id and the expiry chain the rule takes
(`SUI_CHAIN_IDENTIFIER_OF[network]`; the other network's is `sui_other_network`, `suiRefusal`: testnet's sentence as
before, a mainnet request's "This is for another Sui network"). A token send whose mint (Solana) or coin type (Sui) only the other network's list names is
refused offline: `solana_other_network` ("This token is on another Solana network"; approved by the Tech Lead 2026-12-17)
or `sui_other_network`; one both list passes on each, and SOL, SUI and unlisted tokens are untouched. The
signer is still no Solana network gate: the same plain SOL bytes sign to the same signature under either name.
`KNOWN_TOKENS.solana.mainnet` and `.sui.mainnet` list USDC, as `MAINNET_DEMO` does: Solana's sourced from @sodax/types 2.4.0
and the hub; Sui's from Circle's page (M5b, read by an agent); the Tech Lead checked both against Circle's page on 2026-12-18 and both match (D1175). The demo's valuation (`mainnet-demo.ts`
`assessSolana`, `assessSui`, and `assessMainnetDemoDecoded`, `assessMainnetDemo` after its decode) values a request
that claims mainnet and is the signer's own (a send from another address is `mainnet_demo_unknown_call`): a plain SOL send as its 5,000-lamport fee and the SOL; USDC on Solana as the fee, the USDC and a
`setup` movement of `SOLANA_TOKEN_SETUP_MAX_LAMPORTS` (2,039,280 lamports) always; a plain SUI send as its gas budget
and the SUI; USDC on Sui as the gas budget and the USDC; a token not in `MAINNET_DEMO` is `mainnet_demo_unpriced`. The Tech Lead's short lines (D1172): a can't-value refusal
reads "The demo can't value this, so it won't sign it", a send from another wallet "This send is from another wallet,
so the demo won't sign it." (`DEMO_OTHER_WALLET_WORDS`, the Tech Lead's wording, D1175 point 1, still
`mainnet_demo_unknown_call` with `detail` "a send from another address") and a missing price "No price for this
token, so the demo won't sign it"; the case stays in the assessment's `detail` (and the token in `token`), which the vault's 4100 data carries.
`demoNetworkOf` returns `{chain: 'solana' | 'sui', network: 'mainnet'}` only for a transaction that claims mainnet, so
a devnet or testnet request is valued by nothing. Since M3d (Solana) and M3e (Sui) the port takes `mainnet`, and the
vault lets such a request reach this code only under the staff demo's rule.

The test runs' sources take the network to prove: `solanaTestRunSource({network})` (`devnet` or `mainnet`; required
since M3c, no default) needs each provider's genesis hash to be that network's, and `suiTestRunSource({network})`
(`testnet` or `mainnet`; required too) its chain identifier; anything else (`mainnet-beta`, `null`, left out, another
case) throws when the source is built. The window's factories (`auth/preview/solana-test-run.ts`, `sui-test-run.ts`)
pass the network each is built for (devnet or testnet; mainnet's in a demo build). Each proves it on every run (the Solana plain run used to ask once per page; a provider re-pointed between
runs is now caught, and one not proved on the latest run gets no Approve re-check). The agreement rules are unchanged,
and no window passes a network yet (M2f). The two provider probes do (M2c): `solana-provider-probe --network
mainnet` and `sui-provider-probe --network mainnet` build their sources with it and check each endpoint's identity
against the same maps first, stopping on a mismatch (docs/operations.md "The probe on mainnet", under each test run).

For the vault's Sui mainnet check (M2e), `sui-preview/messages.ts` has `LedgerService/BatchGetObjects`:
`batchGetObjectsRequest(refs)` asks 1 to `SUI_MAX_BATCH_OBJECTS` (64, every coin a token send may name) distinct
objects, each at its version, with the read mask `SUI_COIN_REF_READ_MASK` (`object_id, version, digest, owner`), byte
for byte what `@mysten/sui`'s encoder writes and what went to both mainnet providers
(`test/sui-preview/recordings-batch-mainnet.json`, recorded 2026-12-17). `parseBatchGetObjects(bytes, refs)` gives,
per object in the order asked, `{there: true, version, digest, ownerKind, ownerAddress}` or `{there: false, code}`
(the per-object gRPC status); an object at another version than asked is `SuiAnswerError`. A node answers `NOT_FOUND` (5) for a version past the object's latest and `OUT_OF_RANGE`
(11, now in `GRPC`) for one below what it holds and for an id that was never an object (and, seen once while
recording, for a version just past one the object had moved on from), so both mean "not there"; the caller decides. More or fewer results, another order, another id, an
id twice, a result that is both an object and an error or neither, a missing version, digest or owner, a digest that
isn't base58 of 32 bytes, or an error code outside 1 to 16 is `SuiAnswerError`. The vault's check (M2e) must still
need, per coin, the digest of the transaction's reference, `ownerKind` exactly 1 (an address) and `ownerAddress` the
sender; 5 and 11 mean "not there"; any other code is that provider failing (`SuiBatchObject`'s comment, D1163).

### EVM sponsored actions: core module (D833, D846)

Built and tested; the approval popup decodes its subject and the vault builds and signs with it (next sections);
nothing is deployed. Sponsored
actions let Journear's relayer pay the network fee on Base Sepolia: the user's EVM account is delegated by EIP-7702 to
one pinned delegate contract (`HanaDelegateExecutor`, `contracts/evm-delegate`, D841) and the user signs an EIP-712
`Execute` for each batch of calls. The account's address does not change. `@hana-id/core/evm-sponsor`
(`packages/core/src/evm-sponsor/`, pure, no network, `@noble/*` only; not in the root entry):

| File | What |
|---|---|
| `delegates.ts` | `SPONSOR_DELEGATES`: the pinned delegate per chain (address, runtime code hash, domain `HanaDelegateExecutor` / `1`, ABI version). Today one entry: the local chain 31337, the delegate's deterministic CREATE2 deployment (`0xfC5e…e4AA`, the artifact's runtime code hash; a test checks it against `contracts/evm-delegate/artifacts/`); no Base Sepolia entry until the contract is deployed there and its code hash checked. `placeholder: true` marks an entry that is no deployed contract (tests only) |
| `authorization.ts` | `authorizationHash` = keccak256(0x05 ‖ rlp([chainId, address, nonce])); `signAuthorization` refuses chainId 0, a chain not passed in as enabled, a placeholder delegate (unless a test passes `allowPlaceholderDelegateInTests`), and any address but that chain's pinned delegate (the zero address only with `revoke: true`); `recoverAuthorization` refuses a high s; `delegationDesignator` / `delegationTarget` (0xef0100 ‖ address) |
| `execute.ts` | `executeTypedData` builds the Execute (domain `verifyingContract` = the account, `salt` = the implementation) through `normalizeTypedData` and hashes it with `hashTypedData`, the single EIP-712 hasher; `executeDigest`, `encodeExecuteCalldata`, `recoverExecuteSigner`; `signExecute` refuses an unpinned or placeholder implementation, a chain not enabled, another account, a deadline or minGas of 0, any call with value and any call to the zero address, the account or the delegate |
| `guard.ts` | `isSponsorDomain`: typed data whose domain `name` is a pinned delegate's (any version). The vault refuses it on `eth_signTypedData_v4` before any popup (4100 `sponsor_domain_reserved`, `vault/signing.ts`) and the popup's decoder refuses it (D833) |
| `subject.ts` | the approval subject: `"hana-id/evm-sponsored/v1"` ‖ rlp([chainId, account, delegate, [] or [authNonce], [[to, 0, data] × 1..8], executeNonce, deadline, relayer, minGas]); strict decoder (canonical RLP only, no trailing bytes, value 0, calldata ≤ 8 KiB per call, no call to the zero address, the account or the delegate, deadline and minGas above 0) |
| `tx.ts` | the relayer's own transactions: EIP-1559 (type 2) and EIP-7702 (type 4, with an authorization list for its own chain only) |

Signatures are RFC 6979 with low s. Every caller-supplied object is read once into a checked copy that alone is used.
Refusals are `EvmSponsorError` (fixed messages, no values); the subject decoder throws `DecodeError`. Tests check
every builder against viem (a devDependency only) and against `packages/core/test/vectors/evm-sponsor-v1.json`
(generated by `scripts/gen-evm-sponsor-vectors.mjs` with viem alone), the vector the delegate's forge test shares.
Already true on the generic paths: `eth_signTransaction` takes only type 0 and type 2 (`parseEvmTxRequest`), so no
authorization or type-4 transaction can be signed through it.

### EVM sponsored actions: the approval (D831, D839, D850)

The approval kind, the port method's schema, the popup's decode and its window. The vault's handler and the SDK are
the next section. The generic signing path refuses `evm_sendSponsored` (4200, `SPONSORED_ELSEWHERE`,
`packages/web/src/vault/signing.ts`): only the sponsored flow builds and signs one.

| Piece | What |
|---|---|
| Kind (`approval.ts`) | `evm_sponsored`: chain `evm`, context `{chainId}`, `bytes` = the subject (`encodeSponsorSubject`), never empty; in `NEVER_AUTO_APPROVED_KINDS` (D839). The approval digest binds the bytes and chain, so every subject field, the authorization nonce included |
| Port method (`protocol.ts`) | `evm_sendSponsored {chainId, calls: [{to, value: '0x0', data}]}`: 1 to 8 calls (`SPONSORED_MAX_CALLS`), `data` 4 to 8192 bytes, strict keys; answer `{transactionHash, status: 'executed'}`; a sign method (`APPROVAL_KIND` `evm_sponsored`, `popupOpened`); `approvalContent` throws for it (the vault builds the subject with `sponsoredApprovalContent`, `evm-sponsor/subject.ts`); `mainnetOfRequest` names a non-test chain. `StatusResult.sponsoredChains` (1 to 4 ascending chain IDs) only to an SDK of `EVM_SPONSOR_SDK_MIN` (0.5.0) or later. The approve-request message is unchanged (the subject is its `bytes`) |
| Decode (`decode/evm-sponsored.ts`) | `decodeApprovalRequest(subject, { sponsorChains })`: the popup passes its build's `HanaEnv.evmSponsor`. Refused (no Approve) unless the subject decodes strictly, names the context's chain, the build sponsors that chain, the delegate is the pinned non-placeholder `SPONSOR_DELEGATES` entry and the build's, the relayer is the build's, the account is the request's address, each call has a selector, and the deadline is at most 2 hours ahead of the popup's clock and at most 5 minutes past it. Each call is decoded by `decodeCall` (`decode/evm.ts`), as a transaction's call |
| Summary (`decode/summary.ts` `sponsoredAction`) | Each call through `evmCall`, the transaction's own summary: one call reads exactly as unsponsored; several are grouped (D814: at most four lines, identical calls only, a grant's line its warning's bullet) under "{App} wants to do N things in one transaction", with one "can't tell" line for the batch. The fee (`FREE_FEE`, the relayed NEAR action's too) "Free. Sponsored by {App}.", shown only in the details, first ("Free." in bold after a check mark, D877, D884); the amber `account_setup` note only when the subject carries an authorization nonce (D831) |
| Window (`render-approval.ts` `sponsoredDetails`) | The details (folded): chain, account, "Account setup (EIP-7702)" or "Account helper (EIP-7702)" with the delegate and "✓ Journear Passport account helper v1", "Sent by: Journear’s relayer 0x…" (under "EVM action, sent for you by Journear"; the fee row above them, D884), "Valid until" (`validUntil`), the action nonce, the gas floor, then every call as a transaction's call (`evmCallData`) |

The e2e env (`apps/e2e/src/stack.ts` `e2eEvmSponsor`, with the stack's relayer from `src/relayer-key.ts`) sponsors the
mocked chain 31337 with core's pinned delegate, so the real popup renders sponsored actions (`tests/evm-sponsor.spec.ts`, the whole flow; `tests/approval-summary.spec.ts`
injects requests the vault never builds, to show the popup refuses them).

### EVM gas sponsorship: the vault and the SDK (D838, D855, D856; built, not live)

**Not live:** no deployed env has `evm.sponsor` (so no build reports a sponsored chain) and no deployed Worker has the
relayer; nothing is deployed. The supported test chains include Base Sepolia (84532, OP Stack) and Sonic testnet
(14601, not OP Stack, coin S, 10% of unused gas billed): both off, neither has a pinned delegate (`docs/operations.md`
"Sonic testnet (14601): supported, switched off"). The local e2e stack runs the flow against apps/api's own routes (`docs/api.md` "EVM gas
sponsorship", the session proof checked) and the real relayer object (`EvmRelayer`), which signs with a key the stack
makes at its first run (`apps/e2e/src/relayer-key.ts`, in `.build/`) and broadcasts to the mocked EVM chain
(`apps/e2e/src/server/partner.ts` `MockEvm`: it mines each sponsored transaction at once and runs it as the delegate
would).

The partner page calls `hana.evm.sendSponsored({chainId, calls})` in a click (or EIP-5792 `wallet_sendCalls`); the vault
(`packages/web/src/vault/evm-sponsor.ts`, wired in `vault.ts` `sponsorEarly` / `sendSponsored`, `api.ts` `evmSponsor`)
does the rest and answers `{transactionHash, status: 'executed'}`. The signatures never reach the page (D832).

| Step | What the vault does |
|---|---|
| Build's chains | `sponsorChains(env)`: `HanaEnv.evmSponsor`'s entries whose key is a canonical chain ID of a test network (31337 and 1337 only in a `local*` build), whose delegate is the pinned, non-placeholder `SPONSOR_DELEGATES` entry, whose relayer is a valid address that isn't the delegate, and which has a public `rpc` (and optional `rpcFallback`; https, or http to a loopback host in a local build: the manifest's no-key URLs, generated into the build by `gen-envs` `evmSponsorPageChains`). Reported as `StatusResult.sponsoredChains` (status and `ready`) only to an SDK of `EVM_SPONSOR_SDK_MIN` (0.5.0) or later; also the signers' `enabledChains` |
| Before any window or API call | `refuseEarly` → `sponsorEarly`: a test app on a mainnet (4100 `mainnet_not_allowed`, D39); a chain not in the build's list (`chain_not_sponsored`); a call to the account, the delegate or the relayer (`target_not_allowed`); another sponsored action of this account in flight (`busy`, `sponsor_in_flight`). The port already refused value, a bare call, chain 0, more than 8 calls, extra keys and shared objects |
| One at a time | `SponsorFlights`: one action per account and chain from prepare to the send's answer, in this vault and across the vault origin's tabs and frames (the shared Web Lock `hana-evm-sponsor:<chain>:<account>`, `ifAvailable`); a second is refused, not queued (the batch nonce is sequential) |
| Prepare | `POST /v1/evm/sponsor/prepare {chainId, account, calls, sessionProof}` (15 s). Right after a sign-in the vault first waits for the session's share to be stored (`persisted`, D79; as the identity token, email sharing and consents do): the API checks that share and would answer `410 session_ended` (`unknown_share`) for a session that has only just begun; a session that ends while it waits is refused 4900 and nothing is sent. The wait always ends: each `POST /v1/vault/shares` is given up after 10 s (`PERSIST_SHARE_TIMEOUT_MS`), tried once more after 1 s, then the persist gives up (about 21 s at worst) and the session stays in memory with persistence `none`. What each waiter does then: the sponsored action is sent and refused by the API (`session_ended`, no window; the app gets "Your sign-in has ended. Sign in again, then try again."), the identity token is `identity_unavailable` (`no_share`), a consent is kept in memory, email sharing and a revoke go on as for a session with no share. A try the vault gave up but the API still stored leaves a share nobody holds the key of (the second try is refused `share_exists`, so the persist gives up); it unlocks nothing and expires. **Open wording point for the Tech Lead:** "Your sign-in has ended" is misleading after a give-up (the user is still signed in, only not kept across reloads); left as it is. The answer is read strictly (`parsePrepareAnswer`) and treated as hints: its relayer and implementation must be the build's (else `api_unavailable`, `bad_answer`; the subject always names the build's); `delegation: 'other'` is refused with the D840 sentence; `allowed: false` with its reason, before any window. Its `delegation` and `accountNonce` decide nothing on their own (next row) |
| The account's setup | `readAccount`: the vault reads the account itself from the build's endpoints (`eth_chainId`, `eth_getCode`, `eth_getTransactionCount` latest and pending; 8 s each; the vault page's CSP `connect-src` names them, `apps/api/src/vault/page.ts` `sponsorRpcOrigins` from `EVM_SPONSOR`). Each read is checked (`res.ok`, a body of at most 64 KiB read as a stream, then parsed). Every endpoint that answers must agree; none, another chain, a malformed or oversized answer or a disagreement is `bad_answer`, never the API's word. One endpoint down is fine for a later action, never for the one-time setup: an authorization needs both configured endpoints (`rpcFallback` is required outside `local*` envs) to answer and agree (a `local*` build with one configured endpoint excepted). `setupNonce`: no code → the one-time setup, only if the API said `none` and latest == pending == its `accountNonce`; exactly `0xef0100 ‖ the pinned delegate` → no setup, only if the API said `journear`; any other code → the D840 refusal |
| Clocks | The deadline is the vault's server-corrected clock (`Clock`) + min(5 min, `deadlineMaxS` − 60 s), refused below 2 minutes. `serverNow` only detects a wrong clock: the device's more than 240 s off it is "your device's clock is wrong"; the vault's more than 60 s off it is `bad_answer` |
| minGas | `maxMinGas` from the answer (the most the transaction cap leaves), accepted only when `minGasFloor ≤ maxMinGas ≤ 2,000,000` and at least 50,000 per call (about twice a first check-in). Before mainnet: a floor from the vault's own estimate through the build's endpoints (D855) |
| Approval | One window, kind `evm_sponsored` (`sponsoredApproval`), never auto-approved: no policy is read. The share is confirmed before and after (D682) |
| After Approve | `approvedSubject`: the approved bytes decoded again and checked against the build and the request (chain, pinned delegate, relayer, account, the calls exactly, at least 45 s before the deadline, else `deadline_passed`) |
| Sign | `signSponsored`: one derivation of the EVM key (`withChainKey`, zeroed after): `signAuthorization` only when the subject has an authorization nonce, then `signExecute`, both with the build's `enabledChains`, never the test-only option |
| Send | `POST /v1/evm/sponsor/send {…, signature, authorization?, sessionProof}` (60 s), every value from the decoded subject (`sendBody`). Only `{transactionHash, status: 'executed'}` is a success (`parseSendAnswer`); anything else, or no answer, is `unknown_outcome` |
| Errors | A reverted or not-executed batch that carried the setup says the setup may still have been done (`failedAfterSetup`: an applied authorization stays applied). `sponsorApiError`: 429 `rate_limited`, 410 `session_ended`, other 4xx 4100, 5xx `api_unavailable`; `data` = `status`, `reason` (the API's code), and only in exact shapes `retryAfterS`, `transactionHash`, `callIndex`, `retryable`; the request ID by the port (D405). Every message is a plain sentence a page may show (`SPONSOR_TEXT`) |

**Session binding (D856, `packages/core/src/sponsor-session.ts`):** both calls carry `sessionProof`: the session key's
Ed25519 signature over `identityMessage` with the payload `"evm-sponsor-request"` ‖ route ‖ parent origin ‖ chain ‖
account ‖ a hash of the body's own values ‖ the session's EVM wallet proof (made at login, `Session.walletProofs`).
`checkEvmSponsorSessionProof` is the API's stateless check; docs/api.md "The session proof" has the order.

**SDK (`packages/web/src/client/evm-sponsor.ts`, `client.ts`, `ethereum.ts`):** `hana.evm.sponsoredChains` (from
`ready`), `sendSponsored` (fresh `{to, value: '0x0', data}` copies, the window opened in the call, -32602 for a bad
call, 4100 for a chain not reported), `sponsorship(chainId)` (`GET /v1/evm/sponsor/status`, none for a chain not
reported); refusals are `HanaSponsorError` with `EvmSponsorErrorData`. EIP-5792 on the EIP-1193 provider:
`wallet_getCapabilities` (`atomic: supported` on the configured chains the vault sponsors), `wallet_sendCalls`
(version 2.0.0 → `sendSponsored`; 5700 for a capability not marked optional, 5710 another chain, 5720 a duplicate id,
5740 more than 8 calls), `wallet_getCallsStatus` (100 until the chain's RPC has the receipt, then 200 or 500 with it;
5730 for an id this page didn't send). `eth_sendTransaction` is never sponsored (D838).

**The hosted demo's check-in card (D867, `apps/demo/src/gas-free-card.ts`; not on any deployed demo):** "Try an action
with no network fee", one button "Check in" that calls `hana.evm.sendSponsored` with exactly one call, Journear's
pinned demo check-in (`{ to: DEMO_CHECK_IN[chain].address, data: '0x183ff085' }`, checked with `isDemoCheckInCall`
before each send; nothing from the user, the URL or an API answer goes into it). It exists only when (1) the env's
manifest has an `evm.sponsor` block (the demo's build bakes its chain IDs in as `evmSponsor`; without the block the key
is absent, the card module returns at once and nothing is added to the page, so sandbox-dev's demo is unchanged),
(2) one of those chains is in `hana.evm.sponsoredChains` and has a `DEMO_CHECK_IN` pin (today only 31337; Base
Sepolia's line comes with the delegate's deploy, D854), and (3) signed in, `hana.evm.sponsorship(chain)` answers
available, or not available for a passing reason (`budget_exhausted`, `app_budget_exhausted`, `paused`,
`sponsorship_paused`, `not_available`: the SDK's sentence, the button off). Any other answer: no card; no answer to the
first question: no card, while a failed later check keeps the last known state. After Done the count is read at once,
again 4 s later and on the next return to the page, and never shown lower than before.
Refusals show the SDK's `userMessage` (D861); a rejection is a quiet line. The count comes from the program's
`checkIns(address)` through the page's EVM provider, only when the sponsored chain is the demo's own (its RPC is
already in the CSP); the explorer link likewise. On the e2e stack the demo's app is allowlisted for the exact
check-in only (`E2E_DEMO_SPONSOR_TARGETS`, `exactCalldata`), and `MockEvm` counts check-ins as `CheckIn.sol` does.

### EVM sponsored actions: the relayer object (D851; built, nothing calls it yet, not deployed)

`EvmRelayer` (`apps/api/src/evm-relayer.ts`; its header states the whole design) is the Durable Object that holds the
relayer EOA's key (`EVM_RELAY_KEYS`) and its transaction nonces on one chain: one object per chain and key,
`evm-relayer-<chainId>-0`, SQLite-backed, bound as `EVM_RELAYER` (migration `v3`) only in an env whose manifest has
`evm.sponsor`. The sponsorship handlers (PR 71) check a batch, simulate it and reserve its worst case, then call
`send({ chainId, execute, signature, authorization?, gas, maxFeePerGas, maxPriorityFeePerGas, reservedWei })`. Inside
one critical section the object recomputes the digest, answers an earlier transaction for a digest it knows
(`replay: true`), re-checks the Execute (`verifySend`: the signer is the account, this relayer, the pinned deployed
delegate, the calls, value 0, the gas, fee and deadline bounds with room for two fee bumps, the gas at least the
transaction's intrinsic gas plus `minGas`, the authorization; one unmined batch per account), takes
the next nonce (a fresh object reads the pending count once), signs a type-2 transaction to the account (type 4 with
the authorization) with core's `signSponsorTx`, stores it, waits for storage to confirm, and only then broadcasts it.
A batch no endpoint takes is replaced at once by its 0-value self-transfer at the same nonce and answered with
`broadcast: 'rejected'` and the refusal's cause: one the batch's own size or shape explains (`request`), or its fees
(`pricing`: the handler reprices), only cancels (so no user's input or market move can stop the relayer); any other
is ours and also halts it (`relayer_cannot_send`). A send priced below the latest base fee × 1.125 is refused
`fees_too_low`; the relayer prices its own cancels from a fresh base fee and reprices one the pool turns away. A batch
no endpoint takes and the trusted pool doesn't hold, on two runs in a row with a later record waiting behind it, is
cancelled then (the alarm doesn't back off while one
exists; `status().oldestUnacceptedMs`). `send` answers a coded refusal as a value (`{ ok: false, refused, reason }`). It never waits for a receipt; `lookup(digest)` and
`status()` read storage only.

Its design is fail-stop: it believes ONE read endpoint (the secret `EVM_SPONSOR_RPC_<chainId>`, else `rpc`;
`rpcFallback` only receives broadcasts) and only its own transactions' receipts. An alarm, while it holds records,
finalizes each record by a receipt of one of its own versions at confirmed depth (`safe`, else head − 12, and the
confirmed count past its nonce), broadcasts
again what dropped out (also after a reorg), bumps a transaction pending 60 s, and replaces one past its batch's
deadline with a 0-value self-transfer; with no records it still checks the chain hourly. A nonce is never given up.
On anything odd that only our side can cause (a nonce used by something else, a gap, foreign transactions from the
key, a refusal only we can cause, a record stuck 30 minutes past its deadline, a key mismatch, inconsistent storage) it
halts: new sends get `relayer_halted`, the safe work above goes on, `status().halted` says
why, and only `staffResume` (after a fresh check) clears it, with one exception (D890, off unless the chain's
`autoRestart` is on, default off): a pause for money (`relayer_cannot_send` · `insufficient_funds`) with no other
condition seen during it ends by itself on an alarm run after a refill when that run's own verdict is staffResume's,
the counts are explained by the relayer's own records (its own read endpoint took each waiting transaction on that
run), the balance covers `lowBalanceEth` plus what waits at the gas price limit plus one more action, there is no code
at the relayer's own address and one other configured endpoint of another provider agrees; at most 3 a UTC day, never
within 30 minutes of the last one; recorded as a staff action by `relayer (automatic)` and raised by the cron as
`evm_relay_auto_resumed`. Paused for money it runs every 15 s for 10 minutes, then every 60 s; for 10 minutes after an
automatic restart every 15–60 s. Every run also reads the relayer's own code (as do its first send and
staffAdoptNonce): code there is a leak-type halt, `relayer_has_code` (D890 review). The staff tools (`apps/api/src/evm-relayer-staff.ts`:
`staffStatus`, `staffResume`, `staffClose`, `staffCancel`, `staffFill`, `staffAdoptNonce`) are reached only through
`AdminRpc` (D843, next section). RPC: `apps/api/src/evm/sponsor-chain.ts` (`SponsorChain`). Operations and the halt table:
`docs/operations.md` "EVM sponsorship relay (not live)"; why: D851 (superseding D837).

**Tested on a real node (the anvil lane, D868).** Besides the unit tests on a fake chain (`apps/api/test/evm-mock.ts`)
and the e2e stack's `MockEvm`, `apps/api/test-anvil/` runs the real handlers and the real relayer object (the Workers
test pool, as the unit tests) against a local `anvil --hardfork prague` with the delegate's and CheckIn's real bytecode
deployed by the repo's deploy library at core's pinned CREATE2 addresses, signing as the vault does: first and later
actions, reverting batches, the gas formula measured, deadline cancels, fee bumps, the node's refusal texts, the halts
and staff tools, a reorg's correction record, refusals before any spend. `pnpm verify` runs it when sponsorship code
changes and anvil is installed (`--full` always); `docs/operations.md` "The anvil lane" has the scenarios, the
measured gas and what only Base Sepolia can show (OP Stack fees, the provider's pool).

### Gas sponsorship in the admin portal (D843; built, not live)

```
staff ─Access─▶ admin Worker GET /api/status ─▶ AdminRpc.systemStatus ─▶ evmRelayerStaffOverview (only with evm.sponsor)
                                                                         ├─ EvmRelayer.staffStatus (storage only)
                                                                         └─ trusted read endpoint: relayer balance, delegate code
staff ─Access+CSRF─▶ POST /api/evm-relay/:chain/act {token, tool, slot?, note, seen, keyConfirmed?}
          1. StaffRpc.recordStaffAction evm_relay.staff_action (no row, no action)
          0. AdminRpc.evmRelayVersion (an older API: nothing recorded, nothing done)
          2. AdminRpc.evmRelayAct ─▶ evmRelayerStaffAct (leak halt or leakSeen needs keyConfirmed; Cancel only past its time limit)
               ─▶ EvmRelayer.staff<Tool>(guard, who, …, seen)  (`seen` checked inside the relayer's queue;
                  staffResume also takes keyConfirmed and refuses a `leakSeen` pause without it)
          3. StaffRpc.recordStaffAction evm_relay.staff_result
```

`AdminRpc.systemStatus` gains `evmRelay` per sponsored chain when the env has `evm.sponsor` (else nothing is read):
the relayer object's staff status, today's reservations on the env's day budget (the handlers' RateLimiter, read
only), the relayer's balance and the pinned delegate's code hash (two reads of the trusted read endpoint). The admin Worker turns it into one tile per chain, "Gas sponsorship (Base Sepolia)" (staff's name for it, D879; users still read "free network fees"; on Sonic testnet "Gas sponsorship (Sonic testnet)", amounts in the chain's coin from `EVM_RELAY_CHAINS`: "test S" there, "test ETH" elsewhere, and its SonicScan (testnet) links), in
plain words (`apps/admin/src/evm-relay.ts`: Working, Paused: needs a person, Paused: needs money and Restarting by
itself (a pause for money before and after the refill, D890), Low on money, Not set up; why in a sentence and numbered
steps per halt reason; the code for engineers apart), with its own Check again (`GET /api/status?fresh=1`: past the
page's 30 s cache, at most once per 10 s per isolate) and a note once its reading is older than 15 s. The page `/gas-sponsorship/<chainId>`
(`GET /api/evm-relay/:chain` → `AdminRpc.evmRelayDetail`) lists the transactions the relayer holds (slot, app from
`evm_sponsor_sends` by chain and digest, age, state, block-explorer links) and the staff tools ordered by risk
(Resume; Cancel per slot; Fill a gap, Close as "used by something else" and Set the next slot number folded under
Advanced), each with a note, a confirmation naming its consequence and the relayer's answer in words. A tool the
relayer would certainly refuse isn't offered; the relayer still checks every one. The staff module
(`apps/api/src/evm-relayer-staff.ts`) holds the guard and the admin view; `rpc/admin.ts` is the only other file that
may import it (a source test). The security events of gas sponsorship (D848, D852) and the NEAR relay's
`near_billing_late` carry titles and playbooks on the Feed and notices page and (D873) on Security & monitoring. During
a `nonce_consumed_elsewhere` pause, that slot's row says it was used by a transaction Journear didn't send and offers
no Cancel (Close is its tool). The local e2e stack runs all of this in the browsers against the real relayer (D873,
`apps/e2e/README.md` "The staff admin portal").

### Mainnet demo (D428, D429)

An exception to D39 for the Sodax demo; spec `docs/mainnet-demo-and-key-export-spec.md`. Hana staff set
`apps.mainnet_demo` for a test app (`admin app:settings --mainnet-demo on`, or the admin console: `AdminRpc
.setMainnetDemo`), in a dev env on testnet only.

0. **Prices (D436).** `GET /v1/app` answers `mainnetDemoPrices` for an app with the demo on, in a dev testnet env:
   the API Worker's CoinGecko prices × 1.05, clamped to a band per asset (`apps/api/src/mainnet-demo-prices.ts`:
   Pro key → Demo key → no key → fixed table; cached 5 minutes, used up to 15). The vault re-checks every book against
   the same band (`parseMainnetDemoPrices`, `@hana-id/core/mainnet-demo-prices`) and values requests with it, the
   fixed table standing in; it re-reads every 5 minutes while the demo is on and tells the SDK (`mainnetDemoPrices`
   port event, then `hana.mainnetDemo.prices`). The book has eight assets (ETH, XLM, USDC, EURC, SOL, SUI, S, USDT;
   SOL and SUI since M3a, D1167; M3c's Solana and Sui valuation, D1172, reads them; S, Sonic's coin, at $0.008 to
   $0.15 and USDT at $0.95 to $1.05 for Sonic mainnet, CoinGecko `sonic-3` and `tether`, which no request reaches
   until the demo signs on Sonic). A price belongs to a **price asset**, not a symbol: each listed token names the
   asset it is valued at (`DemoAsset.priceAsset`; for Sonic `MAINNET_DEMO_SONIC_PRICE_ASSETS`: wS as S, WETH as ETH),
   and the valuation, the stale-prices rule after the table's expiry (`demoValuation`'s `usedFixed`: any price asset
   the request was valued with on the fixed table) all key on it. The port event carries the whole
   book to an SDK whose hello names `MAINNET_DEMO_SOLSUI_PRICES_SDK_MIN` and `MAINNET_DEMO_SONIC_SDK_MIN` (both
   0.10.0) or later, and its four-asset view (`mainnetDemoPagePrices`) to an older one (`mainnetDemoPricesForSdk`):
   the set a 0.9.0 SDK's check takes, with the book's time (the oldest live price's, possibly one of the other four's)
   when one of the four is live; for that SDK a change to SOL, SUI, S or USDT alone sends nothing unless it moves that
   time. The SDK from 0.10.0 takes either (`parseMainnetDemoPricesEvent`; a six-asset book is refused); its
   `prices.assets` has `SOL`, `SUI`, `S` and `USDT` when the vault sent them. An API and a vault on either side of
   the asset list's change refuse each other's book whole and use the fixed table.
1. The vault page (`handleVaultPage`) inlines `settings.mainnetDemo: true`; the vault (a dev testnet build only,
   `demoBuild`) sends the SDK the `mainnetDemo` port event with the rules right after the hello. The SDK keeps it as
   `hana.mainnetDemo` and its EVM provider lets exactly those chains through its early D39 check: Base, and Arbitrum
   only for an SDK whose hello names `MAINNET_DEMO_ARBITRUM_SDK_MIN` (0.9.0) or later (`mainnetDemoState(sdk)`,
   `mainnetDemoEvmChainsForSdk`: an older SDK's check drops an event naming Arbitrum, which would turn the demo off for
   it on Base too). Sonic (146) is gated the same way at `MAINNET_DEMO_SONIC_SDK_MIN` (0.10.0): the SDK's check takes
   `MAINNET_DEMO_SDK_EVM_CHAINS` (8453, 42161, 146) from 0.10.0, but the vault names 146 to no SDK until 146 joins
   `MAINNET_DEMO_EVM_CHAINS` (it signs nothing there yet).
2. A sign request names Base, Arbitrum or Stellar's public network: `sign()` re-reads `GET /v1/app` if its `mainnetDemo` is
   older than 10 s (`freshMainnetDemo`; a failed read refuses), then `approvalSubject` runs
   `assessMainnetDemo(subject, serverNow)` (`packages/core/src/mainnet-demo.ts`): the request must decode into
   shapes Hana can value with its reviewed price table (in date), and the sum, fee included, be at most $9.99.
   Otherwise `4100` with the reason, before any popup, and the launcher flashes it. A Sodax deposit (Base or
   Stellar) is read by the shared Sodax reader (`packages/core/src/sodax-deposit.ts`: `readSodaxEvmDeposit`,
   `readSodaxStellarDeposit`, `readSodaxDeposit` for a whole request; the pinned Sodax programs in `SODAX`; the hub
   wallet derived offline). Sodax's networks are one table (`packages/core/src/sodax-networks.ts` `SODAX_NETWORKS`,
   Base, Stellar, Arbitrum (chain 42161, relay id 23), Optimism (10, 24), Polygon (137, 5), BNB Chain (56, 4),
   Avalanche (43114, 6) and Ethereum (1, 2) today: id, name, chain id or passphrase, relay id, asset manager;
   `SODAX_USDC_VAULT_MEMBERS`, the bridge's USDC on each but BNB Chain). **Arbitrum in the demo (piece F3, D1143).**
   The staff demo signs on Arbitrum exactly as on Base: `MAINNET_DEMO` holds Base and Arbitrum (42161: ETH and
   Circle's USDC only, the same prices, balance from Offchain Labs' `https://arb1.arbitrum.io/rpc`) and Stellar, and
   `MAINNET_DEMO_EVM_CHAINS` is `[8453, 42161]` (the SDK is told both from 0.9.0, Base alone before, step 1). The same
   switch, cap and checks apply; the
   demo doesn't wait on Journear's review of Arbitrum's entries, which gates only a partner app's card (below). The
   USDC bridge runs between any two of Base, Arbitrum and Stellar (three-way, amending D476); same-network swaps on
   Arbitrum are allowed, as on Base (D492), with relay id 23 for its hub wallet and `srcChain`. The fee counted is the
   transaction's `gas × maxFeePerGas`: on Arbitrum that already includes the L1 data cost (Nitro charges it as gas
   within the gas limit), unlike Base, whose L1 fee is outside it and small. The demo's listing names no later
   network, so a deposit on Optimism, Polygon, BNB Chain, Avalanche or Ethereum is unread ("a Sodax deposit on a chain
   Journear doesn't list") and a swap or bridge to one is refused as before. **Solana and Sui as payout networks
   (stage A1, D1137).** Both were destinations only at first (no asset manager, no reviewed entry, nothing signed on
   them read); Solana (relay id 1) became a Sodax spoke network in piece M6b (below). Sui (relay id 21) is a Sodax spoke network since piece M5b
   (stage A2, D1137): its `SODAX_NETWORKS` row pins Sui mainnet's chain identifier, the one reviewed asset manager package
   (version 11, `0xc43a…1a72`, immutable: `asset_manager::transfer`), the `Config` and the connection `State` (each by
   id and initial shared version, read from two providers 2026-12-17); its USDC member is in `SODAX_USDC_VAULT_MEMBERS`
   and SUI and Circle's USDC are in `SODAX_HUB_ASSETS` (Circle's mainnet USDC on the token list). As a destination it
   counts exactly as before (only when the receivers can receive on Sui), and the demo now lists it as a source too. `readSodaxSuiDeposit` reads a Sui mainnet deposit from the signed bytes alone: `not_sodax`
   unless the chain is mainnet's and a Move call names the pinned package (an earlier version, `0xa17a…` where the types
   live, or the same bytes on testnet are not Sodax's); then the sender is the signer and pays its own gas; exactly one
   of three command lists (SUI: split of the gas coin, then the call; a token: optional merge, a split, the call; a whole
   coin: optional merge, the call on the coin), every input used once and every coin its own object; one listed coin type, the amount one u64 above
   0; the Config and State exactly the pinned shared objects passed mutable; `to` one canonical 20-byte vector, the
   signer's own hub wallet for relay id 21; `data` one canonical vector, read by the same hub-call rules as EVM and
   Stellar. A whole coin has no amount in its bytes: it is `whole_coin` (its coins named, never an amount guessed), which a
   caller must treat as refused until it reads the balances and reads it again with `wholeCoin: { coins, amount }`,
   used only when `coins` is exactly the deposit's (id, version, digest, in order). Since M5g the vault does (below).
   M5g: in `sign()`, under the demo's Sodax option only, `readSuiWholeCoin` (chain-network.ts) asks both mainnet
   providers for the coins at their versions with the `bcs` read mask; `SuiGrpcView.wholeCoinTotal` counts a balance
   only from bytes that hash to the coin's digest in the transaction (core `suiCoinObjectBalance`) and needs both
   totals equal (one re-ask when exactly one vouches). The amount goes into `SubjectRules.sodaxSui.wholeCoin`, so the
   subject, the demo's value and cap, the coin check, the window's `ownAddresses` and the signer all read the deposit
   with it; the window gets it as `suiWholeCoin` (protocol.ts `SuiWholeCoinField`, decimal strings) beside the wide
   `ownAddresses`. The decoded request carries it (`wholeCoin`) so `readSodaxDeposit` reads it alike; the demo's
   assessment never takes it from there, only from its own parameter.
   In M5e, core's `suiTransaction` accepts a third shape only with a trusted `sodax` option on mainnet. The
   approval decoder's `sodaxSui` option produces `sui_tx` with `send: 'sodax'` for a swap or bridge. The
   whole-request reader and the demo read the transaction again with their own listings and receivers. The demo
   and the signer need both ends of the route reviewed (below, M5f). The signer checks the key's address and
   refuses the window's display-only mode. No change to address derivation.
   In M5f the vault supplies the option only in the staff demo (`SubjectRules.sodaxSui`, set by `suiSodaxRules`: a
   demo build with `sui`, Sui mainnet's view and the Sui mainnet rule, the staff switch on or the decision deferred to
   `sign()`), with the session's own wallets as receivers (`suiSodaxOptions`). `checkSuiNetwork` reads the deposit
   with the same option and asks both mainnet providers for every coin it spends beside the gas coins; only the option
   that check returns reaches `signRequest`, which passes it to `signSuiTransfer`. Another package given Sodax's pinned
   Config or connection State is refused `sui_sodax_changed` ("Sodax changed this program since Journear checked it.").
   The window decodes a Sui deposit only for a demo request in a dev testnet build with `sui` and `sui.mainnet`, with
   the recipient shown (the vault bound it), and shows the demo banner; the reviewed card ("Swap on Sodax" or "Move USDC
   to {network}") needs the entry live and the vault's wide `ownAddresses`. The window posts `hana:approve-takes
   { own: 2 }` right before each hello; `OwnAddresses` gains optional `sui` and `solana` (a `sui_tx` only with
   `sui` equal to its address). The vault sends that wide form only to a window that said so and only beside a request
   that needs it (signed on Sui, or paying out on Sui or Solana); any other window gets today's `{evm, stellar}`
   reading, and a Sodax deposit from Sui is never sent to it (`sui_reload`, "Reload this page and try again."). Both
   Sui entries stay unsigned and waiting on M5f until the Tech Lead signs. The demo (`assessSodaxSui`) and the signer
   (`signSuiTransfer`) accept a swap or bridge only when both ends of its route are live, as for Solana (the Tech Lead's
   decision of 2026-12-21): `liveSuiRoute` (`sui/sodax.ts`) over the shared `liveSodaxRoute` (`sodax-route.ts`), the Sui entry of the
   reading and the payout network's own entry of the same reading, by the rule the window's card uses
   (`destinationCovered`). A payout on Solana counts only while Solana takes payouts (`REVIEWED_SODAX_SOLANA_PAYOUTS`);
   a payout on Sui itself never does. The Sui entry alone (`liveSuiDeposit`) only decides whether the vault reads a
   whole-coin deposit's coins (`readSuiWholeCoin`). Tests: `packages/core/test/sui-sodax-demo.test.ts` ("both ends of
   the route"), `sui-sodax-route-switch-off.test.ts`.
   Sui has two reviewed entries (`sodax-sui-swap`, `sodax-sui-bridge`, both unsigned, the swap also waiting on
   S1, `ContractChain` `{ kind: 'sui', chainIdentifier }`, the program the
   package id, on the verified list) and is a destination of every entry; the reviewed listing has Sui as a source and
   a destination, and Solana (from the hub-asset table since piece M6b) likewise, with its own two entries since piece M6d. In the reviewed reading a swap paying out on Sui or Solana the user's
   own addresses can't receive on is no reviewed reading (null), no longer red `unchecked_chain`, so the window shows
   the generic red unless a window that takes the wide form gets the user's Sui or Solana address (M5f); a card on Sui needs Sui's
   entry of the reading live and the user's own Sui address, and a card on Solana the same on Solana (below, piece M6d; Solana's entries are unsigned, so none shows today). The upgrade watch reads Sui since piece M5c (`check-reviewed-programs`: the package, its
   `UpgradeCap`, the Config, connection State, rate limits and admin caps over gRPC-web from two providers, the
   multisig offline; `scripts/lib/sui-program-read.ts`; `sui-package-diff` for a new version). Fixtures: real deposits from two providers
   (`packages/core/test/fixtures/capture-sodax-sui-deposits.mjs`) and SDK-built ones, never signed or sent
   (`capture-sodax-sui-sdk.mjs`). **Solana as a Sodax source (M6, in pieces; nothing calls its reader yet).** Piece M6a
   adds the pure pieces a Solana deposit will be read with, in `packages/core/src/solana/sodax.ts`, and nothing calls
   them: `decodeSolanaComputeBudgetData` (`SetComputeUnitLimit`, 5 bytes, at most 1,400,000; `SetComputeUnitPrice`, 9
   bytes; any other Compute Budget instruction refused), `solanaComputeBudget(message)` (over the whole message: its
   Compute Budget instructions exactly a limit then a price with no accounts, and no Ed25519, secp256k1 or secp256r1
   signature-checking instruction anywhere, since the cluster bills their signatures too) with `solanaMaxFeeLamports`
   (5,000 a signature + ⌈limit × price ÷ 1,000,000⌉, bigint, never short),
   `decodeSodaxSolanaTransferData` and `sodaxSolanaTransferCall` (the asset manager's Anchor `transfer`: exactly 76
   bytes, amount above 0, a 20-byte `to`, a 32-byte hash; the program the caller pins and exactly eleven accounts),
   `solanaProgramDataAddress` (the upgradeable loader's address for a program's code, which the upgrade check will
   read; no user address involved) and `sodaxSolanaHubMessage` (the RLP `[token, from, to, amount, hash]` the asset
   manager hands the connection). Each refusal has a reason (`SodaxSolanaCodecReason`), nothing throws on hostile
   bytes. `packages/core/test/solana-sodax-codec.test.ts` checks them against three real deposits whose recorded
   signatures verify (`fixtures/sodax-solana-m6a-samples.json`: the fee each paid, and the `send_message` bytes the
   chain recorded), against `@solana/web3.js`, and with the hostile cases and a seeded fuzz. Piece M6b makes Solana a
   `SODAX_NETWORKS` row of its own kind (`SodaxSolanaNetwork`; `SODAX_PAYOUT_NETWORKS`, the payout members and
   `SODAX.bridge.payoutUsdc` are gone): Solana mainnet's genesis hash, relay id 1, the asset manager
   (`AnCCJjhe…V8qKH`) and the connection (`GxS8i6D9…MUXB`) with their program-data accounts, the asset manager's config
   (seed `config-seed`), the SOL vault (`vault_native`), the authority (`dapp_authority`), USDC's token vault
   (`vault_seed` and the mint), the connection's config (`config`), and the hub it hands deposits to (chain 146, the hub
   asset manager), read from two providers 2026-12-18 and each derived again offline by a test. Its USDC member joins
   `SODAX_USDC_VAULT_MEMBERS`, and SOL and Circle's USDC join `SODAX_HUB_ASSETS`, so the reviewed listing's Solana
   comes from the table. As a destination nothing changes (only where the receivers can receive on Solana), and the
   demo's bridge still names Solana's and Sui's members delivery-only (`MAINNET_DEMO.sodaxBridge.payoutUsdc`). Solana's
   records and entries came later (pieces M6c and M6d, below). `readSodaxSolanaDeposit(message, genesisHash, signer, { listing, receivers, nowMs, fees, data })`
   reads a Solana mainnet deposit from the signed message and the details the app hands over: `not_sodax` unless the
   genesis hash is mainnet's and an instruction calls the pinned asset manager; then no lookup table; one signer, not
   read-only, the session's own address (key 0, so it pays); exactly three instructions, the compute-unit limit, the
   price and `transfer`; each of the eleven accounts against its seat's pin, compared per seat (SOL's shape: the SOL
   vault and the asset manager's id as "none" in the three token seats; a token's: the mint listed, else
   `unlisted_asset`, its pinned vault, and the signer's own classic-Token account for it); the message's keys exactly
   those, the asset manager and the Compute Budget program, each once, with exactly the SDK's writable set (4 of 10 keys
   for SOL, 5 of 12 for a token); `to` the signer's own hub wallet for relay id 1, before the details; then the details:
   none is `needs_data` (everything else checked, a refusal for every caller), and given ones must hash (keccak256) to
   the signed 32 bytes, else `unknown_call`, and are read by the same hub-call rules as EVM, Stellar and Sui. A read
   deposit's `maxFee` is the bigint fee bound, and `solana` holds what the test run must see (piece M6e): the vault, the
   token account and mint, the connection, hub chain 146, the hub asset manager, and the `send_message` RLP built from
   the checked seats and the signer's key. Nothing calls it, and `readSodaxDeposit` still reads a Solana request as
   `not_sodax`. Fixtures: real deposits by other users (public chain data) from two Solana providers, with their
   details read back from the hub transaction Sodax's relay API names, on two Sonic providers
   (`packages/core/test/fixtures/capture-sodax-solana-deposits.mjs`, which takes further signatures on its command line
   for the Tech Lead's own deposits; `sodax-solana-deposits.json`); `packages/core/test/sodax-solana-deposit.test.ts`
   and `sodax-m6b-differential.test.ts`. Piece M6e adds the rules of the two gates every Solana deposit passes (the vault
   asks the first since M6g, the window the second since M6h). The upgrade check
   (`packages/core/src/solana/sodax-gate.ts`, in the root entry): `sodaxSolanaUpgradeParams()` is one
   `getMultipleAccounts` (base64, `confirmed`, a 219-byte slice) of the asset manager, its program data, the connection,
   its program data and the asset manager's config; `sodaxSolanaUpgradeCheck` (or `sodaxSolanaUpgradeCheckAnswer` on
   the raw result) holds it to `SODAX_SOLANA_UPGRADE_PINS` in `sodax-networks.ts` (each program the loader's and pointing
   at its derived program data; each program data's whole size and first 45 bytes: kind, last-deploy slot, upgrade
   authority; the config's sha256) and says `unchanged`, `changed` or `unavailable`. The deposit check
   (`packages/core/src/solana-preview/deposit-check.ts`, workspace only): `solanaTestRunSource` gains `depositCheck(req)`
   (`SolanaDepositCheckSource`; the `SolanaTestRunSource` interface itself is unchanged) on the same providers and
   spacing: genesis, `getMultipleAccounts` of the signer, the vault and the token account, then `simulateTransaction`
   with `innerInstructions: true`; `agreeDepositReads` holds each reading to the exact deposit (`depositVerdict`: the
   amounts measured from the run's own start, the token account's other bytes, exactly the transfer and `send_message`
   with its whole frame, `sodaxSolanaSendMessageData`) and gives `exact` (with the fee), `not_exact`, `would_fail`,
   `disagree` or `unavailable`; `sameDepositCheck` is Approve's re-check and `solanaDepositCheckHolds` what holds
   Approve (on only for `exact`: a deposit that would fail holds it too, unlike a token send; D1191). The request is the reader's `solana`, amount and `maxFee` with the message bytes, held to the bytes and the
   row (`solanaDepositKeys`: no lookup table, the one writable signer at key 0, the amount, `maxFee` and hub message,
   the vault the row's pin, the token account the signer's derived one; not the seats or the details, which are the
   reader's). Recorded provider answers (read-only, unsigned): `packages/core/test/fixtures/sodax-solana-gate-runs.json`;
   tests `packages/core/test/solana-sodax-gate.test.ts` and `packages/core/test/solana-preview/deposit-check.test.ts`.
   Piece M6d gives Solana its two reviewed entries, `sodax-solana-swap` and `sodax-solana-bridge` (`reviewed-programs.ts`),
   unsigned, the swap waiting on S1 (until piece M6h both also waited on `M6h`, a deposit signed on Solana read as a
   Sodax deposit with both gates around it; M6h lifted it): `ContractChain` gains `{ kind: 'solana', genesisHash }` (`verified-contracts.ts`, compared exactly, as
   are program ids), the asset manager program is on the verified list as "Sodax Asset Manager" on Solana mainnet (Solscan
   its explorer), each entry's program is that id and its function `transfer(amount: u64, to: bytes, data: bytes)` with
   its eleven seats named, and its `code` is every Solana record of the upgrade watch (the three programs, the two
   configs, the rate-limit state and each token's limit, the two vaults, the USDC account-creation fee, the multisig,
   the Squads v4 program it runs on, the three published interfaces) then the hub's and each destination's. Every other entry now delivers on Solana, so
   its `code` names Solana's records too (a swap, Solana's two hub assets; every bridge, Solana's USDC vault member, as
   the vault holds it). Whether Solana takes payouts at all is one switch, `REVIEWED_SODAX_SOLANA_PAYOUTS` in
   `sodax-hub-assets.ts` beside the reviewed listing (on, as before; off: no entry delivers on Solana or names its
   records, unless it is Solana's own, and `destinationCovered` refuses Solana, so no card pays out there whatever is
   signed). A card paying out on Solana needs Solana's own entry of that reading live, the switch on, and the user's
   own Solana address. Tests: `packages/core/test/reviewed-programs-solana.test.ts`.
   Piece M6f reads a Sodax deposit signed on Solana, but only where a caller asks for it. `solanaSodaxTransaction`
   (`packages/core/src/solana/sodax-transaction.ts`) is `solanaTransaction` exactly unless the caller passes the `sodax`
   option (`{ listing, receivers, nowMs, data? }`, trusted build and session data only) on mainnet; then a message that
   calls the pinned asset manager is read by `readSodaxSolanaDeposit` and nothing else: a swap or bridge read whole is
   its third result (`send: 'sodax'`); no details is `solana_sodax_needs_data` ("This is missing its details.",
   the Tech Lead's answer A to the plan's question 7), never a reading; a deposit with no hub calls, an unread one, and
   details beside anything that isn't a Sodax deposit (or off mainnet) are `solana_other_program`. The request decoder
   takes the same option (`sodaxSolana`) and returns the `solana_tx` variant `send: 'sodax'` with the reading, the
   details (a copy) and the message; with no option (the window and every other caller today) a Sodax deposit is
   refused as before. `signSolanaTransfer` takes the option too, reads the deposit again from the key's own address and
   hashes the details again, and signs only with the session's own receivers (never `'shown'`) and the route's own
   live entries (`liveSolanaRoute`, `solana/sodax-entry.ts`, since M6g: the source entry and the payout network's own entry of the same reading, the rule the window's card uses; the shared `liveSodaxRoute` in `sodax-route.ts`, Sui's rule too): a build that doesn't pass the option can't sign the shape.
   `readSodaxDeposit` reads the variant again from its own details (never a caller's `data`). The reviewed reading's
   `reviewedCallChainOf` names Solana's chain and the deposit's own `transfer` program for that variant only, and the
   signing address is checked against `own.solana` only (never `own.sui`). The demo (`assessMainnetDemo`, which takes
   the details as a sixth argument and passes the option for a Solana request with receivers) reads the variant again
   with its own listing, clock and receivers and accepts a swap or bridge only when both ends of its route are live
   (`liveSolanaRoute`): unsigned, as all are, `mainnet_demo_unknown_call`. Its movements are `maxFee` in SOL and the
   deposit, both in the cap.
   Tests: `packages/core/test/solana-sodax-demo.test.ts`, `solana-sodax-vault-core.test.ts`.
   **The vault (piece M6g).** `packages/web/src/vault/signing.ts`: `SubjectRules.sodaxSolana` (`{ nowMs }`) is set by
   `solanaSodaxRules` only for a Solana mainnet request in a demo build whose env has `solana`, the mainnet view (built,
   not refused), the build's Solana mainnet rule and the window's mainnet check (`solanaMainnetPreview`), with the
   staff switch read fresh (sign()) or deferred (the early check). With it, `approvalSubject` reads the request with
   `solanaSodaxOptions` (the demo's listing, the session's own wallets, never `'shown'`, and the request's details
   converted once by `requestSodaxData`; presence is `!== undefined`, so `0x` is present): no details is
   `solana_sodax_needs_data` before any popup; a deposit the reader reads but can't accept gets the demo's own reason
   and words; the demo's block values it with the same details. `vault.ts` `sign` then, for a request that reads as a
   deposit (`solanaSodaxDeposit`), asks gate 1 (`chain-network.ts` `checkSodaxSolanaUpgrade`, `SolanaView.sodaxUpgradeCheck`)
   after the blockhash check and before any popup, sends the window the wide `ownAddresses` (with `solana`, the request's
   address) and the details only to a window that posted `hana:approve-takes { own: 3 }` (any other ends `reload`, 4100
   `solana_reload`, "Reload this page and try again."; without the wide form it is refused before any popup), asks the
   blockhash again after the popup, reads the staff switch fresh (its time and prices), then asks gate 1 again as the
   last wait before the key, and passes `signRequest` a
   `SolanaSodaxSigning` (the option's receivers, the fresh time and prices). `signRequest` takes the details from the
   same request object, converted once, runs `assessMainnetDemo` on the approved bytes and those details with the
   session's wallets, and derives the key only if that is ok; details or the option without the other, off mainnet or
   with `'shown'` receivers are refused before the key, as the guard before M6g did. Gate 1 on each provider
   (`SolanaView.upgradeOn`): the genesis hash, then its finalized slot proved fresh (`getSlot` at `finalized`, that
   block's time within 30 s), then the sliced `getMultipleAccounts` with `minContextSlot` set to that slot
   (`sodaxSolanaUpgradeParams(minContextSlot)`); a node behind it (an answer from an earlier slot, or a JSON-RPC error
   answer: -32016 or any other code) is asked once more after 800 ms, then unavailable. A failure with no JSON-RPC
   answer (no answer, an HTTP error, too large, out of time, malformed) or an answer without its slot is unavailable at
   once, never asked again (`SolanaView.atOrAfter`). No slot-gap rule between the two providers: each is held to its own
   fresh finalized slot. Tests:
   `packages/web/test/vault/solana-sodax-vault.test.ts`, `solana-sodax-signer.test.ts`, `approvals-takes.test.ts`.
   **The window (piece M6h).** `packages/web/src/auth/approve-page.ts` posts `hana:approve-takes { own: 2 }`, then
   `{ own: 3 }`, then its hello (the vault keeps the last it accepts, so a vault cached from before M6g keeps 2;
   operations.md "Release note: M6g, then M6h"). It decodes a Solana request with the `sodaxSolana` option only for a
   demo request (`testApp`, the staff switch's `mainnetDemo`) in a dev testnet build with `solana`, `solana.mainnet`,
   its `demoSends` and the window's mainnet check, with the recipient shown (`'shown'`: the vault bound it) and the
   details the message carries (`sodaxData`, converted once): without them the request is unread ("This is missing its
   details."), and details that don't hash to the signed hash leave it unread too; either way there is no Approve and
   no check. A deposit read whole renders as a Sui deposit does: the summary's red, or the reviewed card ("Swap on Sodax", "Move USDC to {network}") with both ends live and
   the vault's wide `ownAddresses`; the fold has "Max fee" (`maxFee` in SOL and lamports) and "Block hash". Gate 2 is
   the third held check (`preview/solana-deposit-check.ts`, on the chain-neutral `held-check.ts`, beside the token
   sends'): the window's mainnet source (`solanaWindowSources`, one provider only in the staff demo) runs
   `depositCheck` on the reading's own `solana`, amount and `maxFee` with the exact bytes; Approve stays off while it
   runs and for every result but `exact` (`solanaDepositCheckHolds`). A run that would fail shows "This would fail if
   sent now. Check your balance, then check again." (D1191) with "Check again"; not exact the red "more leaving" line;
   disagree and couldn't check the token check's words with "Check again". Approve's re-check (result older than
   10 s) runs it again whole and lets the press through only on `exact` at the same fee (`sameDepositCheck`). The
   `'shown'` reading never lets Approve on: only the check does, and the vault values the deposit again with the
   session's own wallets before the key. Tests: `packages/web/test/auth/approve-solana-sodax.test.ts`,
   `apps/e2e/tests/mainnet-demo-solana-deposit.spec.ts`.
   Piece M6i is the add-on's side: `createSodaxSolanaProvider(…).signAndSendSodaxDeposit({ tx, relayData })`
   (`packages/sodax/src/solana-provider.ts`, mainnet only) takes Sodax's raw-mode result, checks the shape, the user's
   `from`, that `relayData.address` is the user's hub wallet (core's `sodaxHubWallet`, relay id 1; the vault's check of
   the deposit's `to` stays the real one), the details' spelling (`0x` hex, at most 8 KiB, sent lowercased as
   `sodaxData`) and that the message calls
   Sodax's asset manager (`solanaSodaxDataAllowed`), then asks `hana.solana.signTransaction` with the details, checks
   the signed bytes and broadcasts; it returns the signature and the relay data and never calls Sodax's relay. Before
   M6g the vault refused the deposit (`solana_not_one_instruction`); since M6g it reads it, and since M6h the window holds Approve on its test run (above). The kit path (`buildV0Txn`, a wallet's
   `signTransaction`) still refuses a deposit with the rule's reason, in developer words that name that member on
   mainnet and say deposits are mainnet's only on devnet. Positive fixtures:
   `packages/core/test/fixtures/sodax-solana-sdk-built.json`, built offline by `@sodax/sdk` 2.4.0 in raw mode. Tests:
   `packages/sodax/test/solana-sodax-deposit.test.ts`.
   `MAINNET_DEMO.solana` and `.sui` list what a swap may pay out
   there (SOL and Circle's USDC by mint; SUI and Circle's USDC by coin type; each carries the fixed table's price since
   M3a). The cap counts the deposit and maximum fee on the source chain. The USDC bridge lists Sui as a spoke and Solana for payout only (the demo's `sodaxBridge.payoutUsdc`: Solana is a spoke network of the shared reader since M6b, whose reader the demo doesn't call). The recipient is
   32 bytes, bound to the session's own Solana or Sui address (`SodaxReceivers` `wallets.solana`, `wallets.sui`), and
   in the vault the network counts as a destination only when the session has that address (a build with the switch on, an SDK of
   0.9.0 or later), so without one every request reads as before; the popup's 'shown' mode always lists the payout networks. The demo's lines name the network as for the others
   ("Receiver on Solana: …"); `MAINNET_DEMO_RULE` and the SDK's `mainnetDemo` event are unchanged (they list signing
   networks). The reviewed listing has Sui since M5d (its two entries unsigned, so a partner app's card doesn't change) and Solana only as a payout network until M6b adds its entries. Since M5f a window that posts `hana:approve-takes` also receives the user's Sui or Solana address in `ownAddresses` beside a payout there (the wide form, below). The reader takes a deposit's network from its own chain id (and asset manager), derives the
   hub wallet from that network's relay id, and lets a swap or bridge deliver only to a network the caller's listing
   has, a swap's output being one of that destination network's own listed assets. It never throws: a deposit is read completely (`deposit`, `swap`, `bridge`) or not
   (`unread`, with the reason and the words), and the demo turns `unread` into its refusal. The approval window
   reads Sodax deposits only through `assessMainnetDemo` for now. The vault also reads every app's request with it
   to decide whether to send the user's own addresses ("The user's own addresses for the Sodax rows").
   **What the demo asks of a Sodax call (D1232).** `assessMainnetDemo` values a call to Sodax's own contracts, signed on
   Base, Arbitrum, Stellar or Sonic, by what it takes from the signer (`sodax-spend.ts`: the asset, the amount and any
   coin beside it) plus the largest fee, and refuses it only when that can't be read or is over the cap; on Stellar the
   call must be the only operation. No minimum, receiver, deadline, solver, fee or output refuses it. The readers above
   run too, in `'shown'` mode with a swap's or a bridge's partner fee read (`fees`, `bridgeFee`), for the window alone (`assessment.sodax.route`, null when the
   call isn't read in full). Beside it `assessment.sodax.pays` (`sodax-payees.ts`) lists everyone the call names as paid
   or credited, each part read on its own, so a stranger is named even in a call that isn't read in full (D1235).
   Deposits signed on Solana or Sui keep the strict reading, without a price floor.
3. The approval popup decodes the bytes itself and runs the same assessment. For a Sodax call `demoSodaxView` gives its
   card: the title, what goes in, what comes out and on which network, compared with the user's own addresses the vault
   sent (`receiverIs`: `user`, `someone_else`, `unknown`). `demoSodaxSummary` (`decode/summary.ts`) draws it with at most
   one warning, and a token permission to Sodax's own accounts (`demoSodaxSpenders`) reads "Let Sodax use your USDC". The
   vault sends the addresses beside every demo Sodax call. No banner, value, limit or balance is shown, and `/approve`
   reads no balance: in the demo it connects to the preview's providers only. The test-key note is in the fold.
   Where the build has the test run for the chain (Base and Sonic), it is a silent double-check of what the card says goes
   in (`summary.takes`): it speaks only when it finds something else, or can't be done and the card has no warning.
   On a Solana mainnet token send the window's two-provider check also holds Approve, with the red "more leaving"
   line, when the setup fee both agree on is above `SOLANA_TOKEN_SETUP_MAX_LAMPORTS` (core
   `solanaTokenSetupOverMax`): the vault's cap counts that much, so a higher fee would be short.
   Never auto-approved.
4. After signing, the vault reports `POST /v1/mainnet-demo/events` (chain, network, kind, USD value), signed by the
   session key with the session's wallet proof of the address; no key or bytes. The API checks the proofs, the
   session on chain and single use, and stores a `mainnet_signature` row naming the session's user, shown to staff
   as "reported by the vault". Since M3b (hot-DB migration 0061) the API also takes a Solana or Sui report (`network`
   `mainnet`, `solana_tx` / `sui_tx`, the Sui proof's 97 bytes), only where the env has that chain's wallet switch on;
   since M3d the vault sends a Solana one and since M3e a Sui one (each wallet proof made with the signature, by the
   same key; it shows the session controls the address and is not tied to the transaction), once the switch-on sets
   `demoSends`.

### Revoke and logout

| Action | Path | Chain tx |
|---|---|---|
| Logout (default) | App-wide on the device, local first (D949): the vault moves its logout epoch on, aborts a pending sign-in (its `hana_login` is answered at once, before the logout's own answer, `login_cancelled` with `data.reason: 'logout'`, also in the other tabs, D1026; a POST /v1/login still out is left to answer, and its key is dropped unused), zeroes PRK and ends open approval windows; reads and deletes the record in one IndexedDB transaction without the per-app lock (every update of a record checks, in its own transaction, that it is still the same session's, so none brings it back); broadcasts `logout` on `hana-vault:<appId>`, which ends every tab of the app (and a sign-in pending there); signs and sends (`keepalive`, not awaited) `POST /v1/vault/revoke` for this tab's share and for the taken record's if it is another session's (if the one-step read-and-delete fails, a plain read and delete, so it is still revoked); then replies. Under the lock after the reply it takes the record once more (a sign-in another tab wrote meanwhile). Only if the browser refuses the delete does the reply wait for the revokes (15 s); if they fail too it is `storage_unavailable` (`logout_incomplete`). A sign-out the page did not live to finish (D1019): before anything else the logout sets a mark in the vault origin's localStorage (`hana.signed-out.<record key>`, synchronous), removed when the record is gone or a newer sign-in's record is written (a `hana_logout` arriving while the vault is still starting is marked on arrival, before the wait for the start); a vault that starts and finds it runs the logout again before it unlocks anything, so a page that reloaded while the delete still waited on the browser's storage (wagmi's disconnect waits only 100 ms) loads signed out, and unlocks nothing while the mark stands. On the page's side since SDK 0.7.0 (D1020): `hana.logout()` first writes a mark in the page's own localStorage (`hana.signed-out.<vault origin>|<publishable key>`, a random token), posts `hana_logout` as soon as the vault said `connected` (not after `ready`), and removes its mark at the vault's answer; a client that starts and finds a mark sends `hana_logout` before anything else and shows no restored sign-in (`unlocking`, then `logged_out`); a finished or reported sign-in removes the mark. Older SDKs have only the vault's mark. An unlock (reload, dormant wake) a logout overtakes is never adopted: zeroed, its share revoked. A tab that missed the broadcast re-reads the record when shown or restored and before a key request or an identity token, and ends if it is gone, or `signed_out` if it is another session's (a sign-in after the missed logout), revoking its own share (detached); never during its own sign-in. The unlock's deletes of a bad record are conditional, in one transaction (`RecordStore.deleteIf`), so a newer sign-in's record is kept. A share whose revoke fails dies at its idle limit and opens nothing without the record. `await hana.logout()` therefore resolves when the device is signed out, not when the API has answered. Reached by `hana.logout()`, by the SWK module's `disconnect()`, and by the EIP-1193 provider's `wallet_revokePermissions` naming `eth_accounts` (wagmi's disconnect, D949), which calls `hana.logout()` itself: one sign-out at a time per provider, `null` back, no popup, `accountsChanged []` and no `disconnect`; `eth_accounts`/`eth_requestAccounts` made while any logout of the client runs (any caller) wait for it, at most 5 s (`SIGN_OUT_WAIT_MS`; with the local-first logout normally a few milliseconds), so the next connect is a fresh login (Google's `prompt=select_account`). The session is one for every chain: an EVM disconnect ends Stellar and NEAR too | none |
| New login | Revokes this tab's previous share and the overwritten record's share, broadcasting `signedOut {shareId}` then `revoked {shareId}`; only tabs holding that share end, signed out (D695) | none |
| Lost device | `POST /v1/vault/revoke-all`, only with a share created < 5 min ago; revokes the user's other live shares for `(app_id, path_hash)` and moves its own counter in one D1 transaction (`shares.ts`, `revokeAllFrom`): both or neither | none |
| On-chain revoke | `POST /v1/sessions/revoke` → `revoke_session` (20 Tgas), signed `sessionMessage(counter, "revoke")`; the precheck allows counter up to `max_uses + 1` so a spent session can still be revoked | yes; not used by default |
| Origin removed | the next unlock of each share made for that origin marks it revoked (410) | none |
| App switched to `persistence = 'none'` | the next unlock or touch of each of its shares marks it revoked (410) | none |

### Partner identity token

`docs/identity-token-spec.md` (D120, D127); endpoints and order of checks: `docs/api.md` "Identity token".

1. **At login** (and at the unlock of a record written before this, which has no proofs), while PRK is in memory, the
   vault makes one **wallet proof** per address: the Stellar and the EVM key (each derived for one signature inside
   `withChainKey` and zeroed) sign `"hana-id/identity-wallet/v1" ‖ 0x00 ‖ signer ‖ appId ‖ sessionPk ‖ chain ‖
   address`. They are kept in the session and in the IndexedDB record (format 2, `vault/record.ts`), and copied to a
   dormant session, so no later step needs PRK.
2. **The partner page calls `hana.getIdentityToken({maxAgeMs?})`** → port `hana_identityToken`, a silent method like
   `hana_status`: no popup, no PRK, never activity (it doesn't wake a dormant session or restart the idle timer).
   Logged out: `{identityToken: null}`.
3. The vault returns its cached token while more than 5 min remain (or half the token's life when the session's end
   made it short) and it is within `maxAgeMs`. Otherwise, under the Web Lock `hana-identity:<appId>` (so the app's
   tabs mint one at a time; a tab that waited finds the other's token), it signs the **session proof**
   (`"hana-id-identity-v1:" ‖ signer ‖ appId ‖ sessionPk ‖ issuedAtMs ‖ nonce ‖ sha256("identity-token" ‖ parentOrigin ‖
   walletProofsHash ‖ sha256(sealedEmail or ""))`, with its server-corrected clock; the session's sealed address rides in
   the body when it has one, "Email sharing with partners" below) and calls `POST /v1/identity/token`. In an app
   that keeps logins it first waits for the login's background persist (D79): the API needs the share.
4. **The API** checks the proof (±60 s, signature), that the contract isn't paused, the share (never another app's;
   in a `session` app: live, read-only, nothing moves), the on-chain session (live, in the app's scope), both wallet
   proofs, then single use and its limits (per session, per account, per app and per scope before a global breaker,
   D176); computes `sub` (HMAC of the path's root identity with `IDENTITY_SUB_KEY`, per scope, `key_index`
   dropped; for an app whose `user_ids` is `'app'`, D919, a second HMAC of that with the app id under its own label,
   so each such app has its own; "Per-app User IDs" below) and `sid` (HMAC of app and session key); sets `exp = min(iat + 1 h, session end)`; adds `email` and
   `email_verified: true` when the user shared the address with this app (D441, below); signs ES256 with the active
   key and checks the signature with the published key before answering.
5. The vault caches the token, announces it on `hana-vault:<appId>` (`{t: 'identity', sessionPk, token, iatMs,
   expiresAtMs}`: the session's other tabs cache it too) and emits `identityTokenChanged` to its partner page. A `410
   session_ended` ends the session in the vault as a revoked share does (`sessionExpired`).
6. **The partner backend** verifies the token against `{iss}/jwks.json` (cached 10 min): `alg` ES256, `typ`
   `hana-identity+jwt`, `iss`, `aud` = its app id, `exp`. The token is never accepted by any Hana API or the contract.

**Per-app User IDs** (D919; `docs/partner-platform-spec.md` B2 to B4, piece P6). On a scope marked as shared by
several partners' apps (`scopes.app_user_ids`, D915), every app created after the mark gets `apps.user_ids = 'app'`,
written once by the create's `INSERT … SELECT` of the mark and fixed by triggers (migration 0030); every other app,
every app that existed before, and every app on an unmarked scope stays `'scope'`. For an `'app'` app the token's `sub`
is `appSub` = `"u1_"` ‖ b64url(HMAC-SHA256(`IDENTITY_SUB_KEY`, `"hana-id/idt-app-sub/v1"` ‖ 0x00 ‖ borsh(scope_id) ‖
borsh(app_id) ‖ the scope-level sub's 16 bytes)[0..16]) (core `identity.ts`, vectors from the independent generator),
and the Support ID the session answers carry (`hana.supportId`) is its short form, so a partner's
`supportIdFromSub(token.sub)` still matches its page. Two such apps give one person different IDs; nobody can turn one
into another, or tell they are one person's, without `IDENTITY_SUB_KEY`. The wallet is not touched: it comes from the
on-chain path, which has no app, mode or `sub` in it, so the addresses are the same on every app of the scope (and
partners who compare them can still match users: D913 question 6). What stays per scope: `end_users.token_sub`, the
email consents' and name shares' key, the per-account rate limit, Passport Home's Support ID, the internal id. After a
login on any app of a marked scope the directory also upserts `end_user_apps` (person, app, that app's User ID and
Support code, first and last seen), which the erase script, the linking view and the staff lookup resolve per-app IDs
through ("Linking one person across a network's apps" below, D925).

The token's `wallets` and wallet proofs stay exactly Stellar and EVM for every SDK, 0.4.0 included (D760): the spec
promises partners `chain` ∈ `stellar`, `evm` and "No other claim", so a NEAR entry could break a backend that checks
the shape. A partner reads the NEAR account from `hana.near.accountId` and proves it with `hana.near.signMessage`
(NEP-413) for now.

The cache is dropped (and `identityTokenChanged(null)` sent) at logout, expiry, revocation, a newer login, and when a
dormant session ends; it survives a session going dormant. The React hook `useIdentityToken` refreshes at `exp` − 5
min while the page is visible.

### Email sharing with partners (D411, D438–D443; live on sandbox-dev, migration 0014)

Code: `packages/email/src/sealed.ts`, the issuer's `handlers.ts`, `apps/api/src/identity/email.ts`,
`packages/web/src/vault/email-share.ts`, `vault.ts`, `auth/share-page.ts`, `auth/share-handoff.ts`; build note
`docs/email-sharing-spec.md`. Hot-DB migration 0014. A partner sees a user's address only after the user shared it
with that app; the app's `identity_email` says when Hana asks (`off`, `on_request`, `at_login`).

1. **The sealed address (D438).** Where the issuer already reads a verified address (google-match, google-record, an
   email `verify` that mints a `session` token) it also answers `sealedEmail`: the address, AES-256-GCM under
   `IDENTITY_SEAL_KEY`, bound to the app, the session key and the session's expiry. The vault keeps the blob with the
   session (memory, its IndexedDB record, a dormant session) and sends it with each mint and consent call; it can't open
   it. For a Google login of an app without email login it comes with token_first's google-record after the login.
2. **The sheet** is `/share-email` on the auth origin: the vault sends it `hana:email-share-request` (the app, the state,
   the blob and a single-use `preview` session proof); the page reads the address from `POST
   /v1/identity/email-consent/preview` (`Origin: AUTH_ORIGIN` only) and shows "Share email" (guarded, D36) / "Not now",
   or, for an address already shared, "Stop sharing" / "Done", with D42's caveat for an app on its own Google client. Its
   answer goes back to the vault, which records it (`POST /v1/identity/email-consent` or `/revoke`, signed by the
   session key) and says `hana:email-share-done`.
3. **At login (`at_login`).** Auth-params carry `emailShare`; `/login` marks the login, and the page that would close
   the popup at the end (the callback after its relay; the email step on the vault's `done`) goes to
   `/share-email?from=login` in the same window instead (by its full address, as every move between the auth origin's
   pages: WebKit can resolve a bare path against the vault's page, `page-window.ts` `ownPage`). The vault, once the key passed its check and before it
   answers `hana_login`, waits for google-record's blob if needed (30 s at most), then the share, reads the state, and
   shows the sheet in that window (the hello must come from the login popup's own window) when it is `not_asked`;
   otherwise it tells the window to close. A closed popup, no hello within 20 s, or any failure: the login goes on.
4. **`hana.requestEmailSharing()`** opens `/share-email?from=partner&v=<vault frame>` in the click (the vault's
   launcher when blocked, or when the call has no user activation, D959); the vault accepts the hello of a window the partner page opened, reads the state (`off` and
   no address are `email_sharing_unavailable`) and shows the sheet; it resolves `granted`, `declined` or `dismissed`.
5. **Revoke.** The approval popup's account line shows "Email shared with {App} · Stop sharing" while the vault's last
   known state (a mint's `emailStatus`, a state read, a decision) is `granted`; it and the sheet's Stop sharing revoke
   every address of the app × account. After any change the vault drops its cached token (silently) and sends
   `emailSharingChanged` to an SDK of 0.3.0 or later.
6. **The API (D439–D441)** checks every consent call as a mint (proof, share, chain session), keys the row by the
   app, the User ID and `EMAIL_CONSENT_KEY`'s MAC of the address, and keeps the address only while it is granted (the
   copy `ConsoleRpc` gives the partner console's Users screen; search by a full address only). The mint includes the
   session's own address when shared, else (no readable blob) the latest shared one.

Nothing here changes a wallet address, a path or a key derivation: the rows are keyed by the identity token's `sub`,
computed from the session's on-chain path.

### Profile names (D714; migration 0021; live on sandbox-dev since 2026-11-12)

Code: `packages/core/src/identity.ts` (`normalizeProfileName`), `apps/api/src/home/profile.ts`, `identity/name.ts`,
`identity/token.ts`, `directory/read.ts`; the Home page (`packages/web/src/auth`); the SDK's `getProfile`
(`packages/web/src/client`), React `useProfile`. A user's own first and last name, both optional, set in Passport Home and
shared per app.

1. **Set.** Signed in to Passport Home, the user types a first and/or last name in "Your name" (its own view under "Your account", D893); `POST /v1/home/profile` stores
   it for the sign-in identity (`home_profiles`, keyed by `(provider, sub)` as the wallet directory keys identities), so
   one Google or email login has one name in every scope. Each part is NFC, trimmed, at most 50 code points, one
   display-safe line. "Remove my name" deletes it and every share of it. On the page (D777): both parts are fields
   marked optional and checked on blur with the API's rule; Save is the one primary button; "Remove my name" is
   secondary, and the danger button is only in its confirmation; the shares and an app's apps are setting rows;
   outcomes are inline success alerts, refusals danger alerts; the styles are in `packages/web/src/auth/css/home.css`.
2. **Share.** On a wallet's page in Home the user turns sharing on, per app (`POST /v1/home/name-sharing`; off by default). The row
   (`name_shares`) is keyed by the app and the account's User ID in its scope (root.ts: a linked member's is its root's,
   confirmed on chain first, D661), and holds no copy of the name: it names the identity that shared it. Any identity of
   the account can stop it.
3. **Read by the partner.** At each mint (`POST /v1/identity/token`) the API joins the app's share for the token's `sub`
   to the sharer's name and adds `given_name` and `family_name`, each only when set. A linked login's share counts only
   while the directory lists it as a live member and the share is no older than its link (`LIVE_NAME_SHARE`), so an
   unlink stops it. In the page, the SDK decodes the token it already has (`hana.getProfile()`, `hana.profile`,
   `profileChanged`); no vault or protocol message changed. A change in Home reaches an open page at its next mint (the
   vault keeps a token until 5 minutes before its end, so up to about 55 minutes; `getProfile({maxAgeMs})` sooner), and
   the partner console's Users screen at once (`ConsoleRpc` joins the same rows: the name shared with one of the org's
   live apps in the user's scope).
4. **Staff.** The admin's Users screen shows every identity's name whatever was shared: the issuer directory's rows
   through `AdminRpc.profileNames`, the wallet directory's users with their identities.

Nothing here reaches the contract, a path, a key or the session nonce: no address changes.

### Hana Home identity (H1, `docs/hana-home-spec.md`, D473, D474; live on sandbox-dev, the Home page since 2026-11-10)

The Home page (H7) signs in with a token whose nonce commits to a non-extractable Ed25519 key only it holds, and sends it
with a fresh signature in `x-hana-home` on every call. `apps/api/src/home/identity.ts` `homeGate` checks the origin, the
per-IP limit, the token (`verifyLoginToken` with no app), the audience (`homeAudienceRoute`), the nonce, the expiry, the
Home key's signature and a single-use counter, and answers `{provider, sub}` with no chain transaction, no cookie and no
stored account. `GET /v1/home/config` gives the page the server clock, the signer, the shared Google client and the exit
Google client to sign in with (H6): Home uses the exit client only where a scope's normal route is gone (D490), and its
tokens carry a session nonce to open a session in any existing scope (`exit_scope`, contract v4, D468), never a link or an
owner action. The exit's Google client has one redirect only, `{authOrigin}/home/callback` (D491). Its `sub` is Google's for the
user, the same across clients in one Cloud project (confirmed live before use, D484). The email Home audience `hana-home` is
admitted only while `("email", "hana-home")` is in force on the exit list (D494), so an emergency removal stops it too.
With `PASSKEYS` on (no env yet; P5-c, D1032) the token may instead be a passkey's ordinary proof for `hana-home` with the
Home nonce, made on the auth origin, while `("passkey", "hana-home")` is on the exit list: the gate checks its bytes
first, then the Home key's signature, then the proof itself (the record on both RPC providers), and answers
`{provider: "passkey", sub}`; `POST /v1/home/login` then takes the same passkey's proof for the session and opens only a
scope where that passkey already has a wallet. The page's side is piece 6-6 (D1039, below: "Passport Home with a
passkey"); `GET /v1/home/config` says `passkeySignIn` only with `PASSKEYS` on.
Nothing here derives a key: that's H3. Layouts live in `packages/core/src/home.ts` (`@hana-id/core/home`), shared by the
page and the API, with Node vectors in `packages/core/test/vectors/home-v1.json`.

**Hana Home: email and the exit client (H10, D463, D490, D491, D616–D627; live on sandbox-dev since 2026-11-10).** `/home` offers each sign-in
method `GET /v1/home/config` says is open: "Continue with Google" and directly below it "Continue with email", two equal
buttons, neither the main one (the page serves every app, with Google or without; one of them alone is the main button).
*Google*: the shared client while one is in force, else the exit client, whose
answer Google sends to `{authOrigin}/home/callback` (that client's only redirect URI); the child `/login?mode=home` names
the exit client with `exit: true` in its message, stores its entry marked for `/home/callback` with the client and nonce,
and `/home/callback` relays only that client's ID token for that nonce to the login relay. *Email*: no child window; the
page shows the address and code screens itself (`home-email.ts`) and calls the issuer's `POST /v1/email/home/start` with
`kind: 'identity'` and the Home key, end and salt; the issuer computes `homeNonce` and, after `verify`, signs a token with
the audience `hana-home` and the address's usual `sub`. To open an app's wallet, an email account gets a new code to the
same address (`kind: 'derive'`, the one-use session's inputs): the token is for `email:{scope}` while the scope holds its
email client, else for `hana-home` through the email exit (D485). A Google account opens an app whose coverage is `exit`
through the exit client and `/home/callback` (D490). Either way the rest is H8's: the path on both NEAR providers, one
`POST /v1/home/login`, the decrypt and the reveal. No path, key rule or derivation changes: an email user's path is
`{scope}#email#{sub}#0`, or the account root's, as in the vault. The header names the account: "Signed in as
{address}" for an email account (the address the page already holds in memory for its codes, D623, as text that wraps at
`@` and `.`; masked as "a•••@example.com" once the sign-in has ended, D689), "Signed in with Google" for a Google account, whose openid-only token carries no address (D678; showing it
is not built: the user kept it for later, D679). The code screens, here and in the login popup's email step, take their spacing from one
column layout (`.email-step`, `.email-form`, D676).

**Home's derive (H3, `POST /v1/home/login`, D520–D529, D540–D542; `docs/api.md`).** A Home identity opens a wallet in any registered
scope with no app gate, relayed from a dedicated pool (`home`, the `HOME_RELAYER_KEYS` secret, one key by default, method
`create_session_and_derive` only, objects `home-relayer-key-<i>` in the same Durable Object namespace), so a Home flood can only spend that pool. The
per-wallet, per-user and daily limits are checked last, right before the relay, so a refused request spends nothing. The path
comes from the chain-resolved root as for any login: no path, key rule or derivation changes. Home derives one use, key
index 0, within 20 minutes, and is refused when the chain shows the identity never opened a wallet in the scope (D544: a derive marks it `opened` for good). The derive writes `key_exported` (no app: `user_events.app_id` NULL, D520) and, only for a linked
member or an identity the directory already has, the directory row (D500, D527), and counts in `home_usage` (one row per UTC day). It marks no app as launched and counts in no app's usage.

**Home's billing (H11, D461, D585–D599, confirmed by the user 2026-11-10; live on sandbox-dev since 2026-11-10).** A derive that reaches
the relay is one ledger event, `home_login`: a scope, no app, no uid. Its org is the payer, chosen after the response by
`apps/api/src/home/billing.ts` (`HOME_PAYER`, the one rule): the scope's org while the scope has a running app, Hana's own
org (`HANA_ORG_ID`, else `org_legacy`) when its apps are all suspended or gone. Neon migration 0008 admits the event and
gives `usage.org_report` a row per scope for Home logins (`kind: 'home'`), which a statement shows as "Passport Home logins"
with its count, gas and cost. The partner's ledger rows don't name a Home derive's transaction, request id or exact time
(`usage.org_ledger`; staff read `usage.org_ledger_full`, D595), though the chain shows the transaction to anyone. Settlement
holds a Home event to the Home pool's keys (D590). The Home keys are in `AdminRpc.relayerKeys`, so the admin's daily nonce
check reads them (at most three keys a run, D598) and System status has a "Home pool keys" tile (D591). With usage capture
off none of this runs and the derive is unchanged: the API says so, the nonce check records baselines and alerts nobody,
and `deploy-check` fails a production env in that state (D596).

**The app list (H2, `GET /v1/home/apps`, D462, D466, D500–D503; `docs/api.md`).** Home's listing needs no chain
transaction. `scopes.first_session_at`, with `apps.first_login_at` per app (written once at an app's first successful login; strangers see only apps with it, D462), gives every scope that has had a login (it survives the wallet directory's purge, so a
shut-down app stays listed); the wallet directory, read only by the verified `(provider, sub)`, marks the user's own
scopes first with their Support ID and addresses. A linked member's directory row names its account, so it reaches its
root's wallet, the same path a session of its opens. An unlinked identity, or a link still in its delay (or past it until the member's login
writes `active`, D500), sees none of an
account's rows. Coverage comes from cached `get_scope`, `get_config` and D1's `hana_held_clients`, at most 16 chain reads a
request, and only says which route Home would use (shared, a Hana-held client, the exit client, a partner's client, an
email client, or none); login and the contract decide for themselves (H3). A scope's quieter listing (`home_quiet`) changes how
it's found, never whether it can be: a whole-name search, its link and its own users still reach it. No path, key or
derivation is touched.

**The page (H7, `{authOrigin}/home`, D550–D556; `packages/web/src/auth/home-page.ts`, `home-api.ts`; live on sandbox-dev since 2026-11-10, linked
from nowhere).** A top-level page on the auth origin, shown to users as "Passport Home" in the Journear Passport
design system (D765: a static inline Journear lockup header, `HOME_HEADER`; a signed-out card with the sign-in
providers; wallets and apps as rows with badges, each group with its own loading, empty and failed state (D893);
devices, tabs and email sharing as `.jp-setting` rows; a
successful Copy shows a toast, while stop outcomes and problems stay inline). Its shell (D888, as amended after PR 109's review): a skip link ("Skip
to content", focus only, the address never changes), then the one `header`, a top bar with the lockup and, while signed
in, who is signed in and Sign out (a plain part of the header, no `nav`), and as its last row the sign-in's notice
(`#home-banner`: the 2-minute warning, the end, signing in again with Google or by email code, and a sign-in again
that failed): the bar grows with it and nothing is drawn over the page. The bar stays at the window's top on a desktop
(a mouse, a window of at least 641 × 600 px; focus scrolling keeps clear of it through `--home-bar-h`, which a
ResizeObserver writes to the root through the CSSOM; no scroll anchoring there, so what is in view moves down out from
under a growing bar) and scrolls with the page elsewhere (option A's phone bar; scrolled past it, what is in view stays
put: anchoring, or the page's own scroll by what WebKit didn't anchor). The warning and the end keep one height. The
move flow's guard starts over (`rendered()`) when the bar's height, its notice, a refusal or a tool above the move flow
changes, and, as a catch-all, on any pointer or key input after a guarded button's place in the page changed. One width of at most 1040 px for everything, reading text at 720 px; one section pattern
(sections 40 px apart, no dividers, their parts 12 px apart; devices, ways to sign in, the name and the move in a card
each); on an app's page the addresses as one card of rows beside the Support ID from 900 px; and the line a failed copy
leaves keeps the space of its longest sentence at the foot of the addresses' card. Served like the other auth pages (`home.html`,
`AUTH_PAGE_PATHS`) with `frame-ancestors 'none'; connect-src {apiUrl} {rpc} {rpcFallback} {rpcFallbackSpares} https://www.googleapis.com`
(the export window's list, D583) and the files origin in `img-src`. It drops its opener at load, refuses to run framed and acts only on real clicks. Sign-in: a click opens the
child `/login?mode=home`, which takes `hana:home-params` only from its same-origin opener at `/home` (D552), recomputes
`homeNonce`, and goes to Google with the shared client (`scope=openid`, the account chooser); `/login/callback` relays
Google's answer through the login relay as for any login; the page checks the token against Google's JWKS and from then
on signs every `GET /v1/home/apps` call with the key made for that sign-in. It shows the user's wallets first ("Your
wallets"), then "Your account", then "Other apps" with the search (15 a page; a row names up to 10 apps and says "and N
more apps", D922), and on a wallet's page its apps ("Show all apps" asks for the full answer, up to 100, in its own
rate window) and whether Journear
can open the wallet, its addresses and the Support ID where the API gives one (D893, below). Nothing of an address the
page has only from the list (the wallet directory, the API's word) is shown (D967): each chain on record is named,
"Stellar: hidden" and so on, under a line saying why and the button "Show my addresses" (where the page can't
open the wallet, came from a partner's link, or hasn't read the coverage yet, the line says what to do instead and there
is no button). "Show my addresses" opens the wallet for its addresses alone, on the Addresses tab: the move flow's first
steps below (a fresh sign-in in a child window, the same checks, one derive), then the three addresses are worked out
from the wallet's key and the key is zeroed at once, never kept, with no key screen and no timer. The wallet's own three
addresses are then shown in full with Copy and an explorer link (StellarExpert for Stellar, NearBlocks for NEAR,
Solscan on devnet for Solana, Suiscan on testnet for Sui), the record's never; Solana only in a build with the `solana` switch on (D1099:
without it a Solana address on record is neither named, compared nor reported), Sui likewise with the `sui` switch; where the record differs, a warning ("Check before you send", naming the networks that differ) says to
use these or contact the app's support team with the Support ID (on a wallet several partners' apps share, Journear support with the Journear Support ID, as its Support ID box says; partners forward such reports to Journear), and the page reports the difference to Journear's staff once (`POST /v1/home/address-mismatch`, a `home_address_mismatch`
security event the admin feed emails; no address in it). Where the page went on (the own path with the API's own
answer), the same difference also withdraws each differing chain's instant sign-in record
(`POST /v1/home/fingerprint-withdraw {scopeId, chain, address}`, one per chain, naming the wallet's own address there,
fire and forget; the API changes the record only if its address differs from that one; D982); where it stopped (a
root's path, or an answer the page looked up on NEAR) the derived address may be the wrong one, so nothing is
withdrawn and the D967 report alone tells staff. Nothing on the page shows it or waits for it. Opening the wallet to move it fills the tab the same way. Those
addresses stay for the sign-in (public values, in memory only) and go with a sign-out or another account. An app's name
or website shaped like a wallet address isn't shown on Home ("Unnamed app"); nor is such a name of the requesting app in
the sign-in, approval, export and email-sharing windows (2026-12-04: "Unnamed app" in their headings and "From …" /
"… at {website}" lines, "this app" in a sentence (2026-12-07), the request unchanged), and the app-name rule refuses it when an app is named or renamed. Each "Show my addresses" is one Home derive,
under the move's limits. Leaving the tab the flow is drawn in, or the page going away, stops it. Listing and viewing derive no key and read no
chain; only "Show my addresses" and "Move this wallet to another wallet app" do (below). The sign-in ends after 15 minutes, with a notice 2 minutes before; the
screen stays, nothing is fetched until the user signs in again, and each sign-in makes a new key (D553). The identity is
in memory only: a reload signs out. `/home?appId=app_…` is the partner's link (D555): it opens the wallet's page only when
the app is the user's own; otherwise the user's list comes first and the linked app sits under Hana's notice (D557). App
names are held to the display-safety rule, cut to 60 characters and never used as headings. `/home` alone sends
`Cross-Origin-Opener-Policy: same-origin-allow-popups` (D558).

**Views, words and Back (structure A's step 2, D893; PR 116, live on sandbox-dev since 2026-12-01).** Signed in, the page has four views at the one address `/home` (the address never changes, D555): "Your
wallets", the front page (the user's wallets as rows, one per listing, one button each, naming the apps that share it,
where the first runs, in a quieter line, and its coverage badge; a neutral placeholder tile where an app has no logo;
then "Your account" with two rows, "Devices and auto-approve" and "Your name"; then "Other apps": "Find an app by name"
and the apps where Journear has no wallet on record for the user); a wallet's page, "Wallet details" ("App details" for
an app where the user has none); and the two account views, "Devices and auto-approve" and "Your name", for every
wallet. Each view's `h1` names it and the window's title follows it ("Wallet details – Passport Home"); the product's
name is in the bar's lockup; a view other than the front page starts with "Your wallets", the way back. "Wallet" is the
main noun where the user's wallet is meant; "app" stays where the partner's app is meant. Opening a view from the front
page (a row, `?view=devices`, the partner's link to the user's own app) adds one history entry at the same address
(`history.pushState` with no URL) whose state is one opaque string, `home:{tag}:{step}`: `tag` is 16 random characters
made for this sign-in, `step` the entry's number; which view a step is stays in the page's memory. Back returns to the
front page (scroll restored by the page, `history.scrollRestoration = 'manual'`; focus on the row that opened the view),
Forward shows the view again from memory, and neither sends a request; "Your wallets" goes back to the front page's own
entry (`history.go`), so Back from the front page still leaves Home. A sign-out or another account's sign-in takes the
browser back to the first entry and gets a new tag: entries left from before show nothing of that account (the front
page, or the signed-out page). A reload signs out as before (D553) and its leftover entries show the signed-out page.
Leaving a wallet's page, by its way back or by Back, locks and erases a wallet opened in it (`home-export.ts` `leave`);
Forward shows the page with the move flow collapsed, never a key. Opening a row reads what that view needs once (an
unchecked coverage, the devices, the name); Back and Forward read nothing. A refusal shows where the user acted: under
the view's heading, or under the search. On a phone, for a change the page makes to the bar, it scrolls by the bar's
change only when nothing has moved the page since (WebKit, which doesn't anchor); if the browser anchored or the
person scrolled, it leaves the scroll alone (a fix to D888's compensation, which scrolled a second time). The partner's
link opens the wallet's page only while the front page is on screen. A row's accessible name is the apps (with their
state) and its badge; where the first app runs is its description.

**A wallet's tabs and the phone's chip (structure A's step 3, D895; PR 122, live on sandbox-dev since 2026-12-01).** A wallet's page ("Wallet details", or "App details") has its head (the way back, the `h1`, the apps
that use it, whether it needs them, "Check now") above three tabs, the design system's `.jp-tabs` with WAI-ARIA roles
(`tablist` named "This wallet" or "This app", `tab`, `tabpanel`): **Addresses** (open first: the addresses, the Support
ID), **Security** (Ways to sign in, Devices and auto-approve, then the card "What these apps get from you": the email
sharing and Your name, D901) and **Move wallet** (the move flow, its screens' titles `h2`). One tab stop; the arrow keys,
Home and End move between tabs and Enter or Space opens one (manual activation). History (D901, replacing D895's entry
per tab): only entering "Move wallet" adds a history entry (`home:{tag}:{step}`, D893); Addresses ↔ Security changes
what the wallet's entry shows (in memory only, nothing written to the browser), so Back from either goes to the list.
Back from "Move wallet" returns to the tab the person entered it from; another tab pressed on "Move wallet" sends the
browser back to that entry (`history.go(-1)`), which then shows the tab chosen, so Forward reaches "Move wallet" again
(collapsed) and toggling never adds entries (where the browser can't go back, the tab takes "Move wallet"'s entry and
"Move wallet" reuses it); "Your wallets" goes back to the list's own entry. A way back asked for while the page's own
is still on its way waits for it to land and goes on from the browser's real entry; a traversal landing after the page
stopped waiting (10 s) changes nothing on screen. Leaving "Move wallet"
(another tab, Back, the way back) locks and erases a wallet opened there (`home-export.ts` `leave`); the other tabs
keep what they show. On a phone
or a tablet (the bar scrolls away there), a "Sign in again" chip, fixed at the window's foot, shows while the bar's
notice offers "Sign in again" and is out of view, except on "Move wallet", and stays; while it shows the page gets
room at its foot; pressed, it scrolls to the top with focus on the notice's "Sign in again"; when it shows or goes the
move flow's guard starts over. Back or Forward to a tab scrolls the tab list into view; focus leaving the tab list puts
its tab stop back on the open tab.

**The Security tab and Home's polish (structure A's steps 4 and 5, D897; PR 124, live on sandbox-dev since
2026-12-01).** Security's three cards (Ways to sign in, Devices and auto-approve, and, D901, "What these apps
get from you" / "What this app gets from you", one card with two parts under `h3`s, "Your email" and "Your name") each
show a title and one line without a press, their details behind their buttons. Opening the tab by a press makes one
read, the wallet's `GET /v1/home/devices?scopeId=…` (never on Back or Forward, never twice while the wallet's page is
open), so the devices' line says in how many places the wallet is signed in and what may sign without asking, and the
email part's line which app gets the email (or that none does, or that Passport Home can't tell); "Show devices" and
"Show email sharing" then show the device cards, or the apps the email is shared with each with "Stop sharing email",
without another request while that read is at most a minute old (else they read again), and neither can be pressed
while a stop is on its way; a failed tab read is a quiet note in both parts, never an alert. A stop or refusal made in
the email part is said there; a stop answered after the person moved to another wallet says nothing there. The section is drawn again, with no request, when the
page is seen again, at midnight and when a date on it passes (an ended auto-approve shows as off, an ended sign-in goes).
A finished read moves the focus to its heading only if the focus is still there or nowhere. "Ways to sign in" reads nothing until pressed; once read in this
sign-in its line counts the sign-ins that open the wallet and those waiting. A device card: the name, its site on a line
of its own, one short sentence per date ("today at 2:20 PM", the full date in the `time`'s `title` and for screen
readers), the app's own words for auto-approve on a line of their own. Across Home: a wallet two or more apps share says
"Safe if the apps close" / "Needs the apps"; the coverage answer's "Yes." / "No." is read, not shown; the phone's chip
has a ring of the page's background and a deep shadow; under 300 px Sign out goes under the signed-in line, and dates
and buttons may wrap; up to 640 px every button, tab, field, the explorer link and a confirmation's "More" is at least
44 px tall, Sign out by an invisible tap area (the bar stays compact; from 380 px Google's "Signed in with Google" is on
its first row).

**Moving a wallet out (H8, D575–D584; `home-export.ts`, `key-reveal.ts`, `export-path.ts`; live on sandbox-dev since 2026-11-10).** A wallet's "Move wallet" tab (D895)
holds a collapsed section, "Move this wallet to another wallet app": collapsed, its heading, one sentence and a "Show
how to move it" button, the same shape as "Devices and auto-approve" above it (D677). Nothing in the address opens or starts it
(`?appId=` only chooses the app's page, and the app a link named isn't offered the move in that page load, D600). On "Sign in again to continue" the page opens the child `/login?mode=home` again
and sends it `hana:home-derive-params`: a session of its own for this app, one use, key index 0, 15 minutes, whose
`sessionNonce` the child recomputes; Google is asked to sign the user in again (`max_age=0`, no `login_hint`). The Google
client is the shared one (coverage `shared`) or the app's own (`hana_client`, `partner_client`), and the page first checks
on NEAR itself that it still opens this app (`get_scope` and `get_config`, or `scope_for_client`); coverage `exit` and
an email account open through H10's routes (`/home/callback` and the issuer's Home route: "Hana Home: email and the exit client" above). Back with the token, the page checks it against
Google's keys and against the account Hana Home is signed in as, resolves the path as the vault does (`exportPath`: the
identity's own, or its account root's only once `rpc` and `rpcFallback` each confirm it, D263), sends one `POST
/v1/home/login` (never re-sent, D581), and decrypts the answer with the pinned CKD key and the pairing check for that
path. It shows the wallet's three addresses, Stellar, EVM and NEAR (D779), and Solana's in a build with the `solana`
switch on (D1099, with its own "Solana key"; no fingerprint withdrawal is ever sent for it), and Sui's with the `sui`
switch (its own "Sui key", the same way), (and says so if the record differs; on a linked path, or for an answer it looked up
on NEAR, a difference shows nothing, D601; either way a difference is reported to staff once, D967), hands them to the
Addresses tab (the only addresses Home shows or lets the user copy, D967) with a line pointing there, then per chain the same three steps, the typed
`EXPORT`, the checkbox, and Show key / Copy key through the reveal it shares with the export window (the approval guard, the 60 s
hide). NEAR's steps 2 and 3 add three fixed notes under the shared warning, in an info alert: the key is the account,
an account never sent NEAR doesn't exist yet, and Journear pays fees only for its approved calls (D780). The derive's
`key_exported` row has no chain, whichever key is then shown, and is best effort (D781). PRK stays in memory for at most 5 minutes and is zeroed then, on "Lock now", on leaving the wallet's page (by "Your wallets" or the browser's Back, D893) or its "Move wallet" tab (D895), on
sign-out, on `pagehide` and when the tab is frozen; a chain key exists only inside one Show or Copy (D580). No path, key rule or derivation
differs from the vault's: a golden test holds Home to the frozen derivation vectors (`derivation-v1.json` and
`derivation-v1-near.json`), for an own path and a member's.

**Devices and auto-approve (H9, D606–D615; `home-devices.ts`, `apps/api/src/home/devices.ts`, `revoke.ts`, `root.ts`;
live on sandbox-dev since 2026-11-10).** Its own view under "Your account" (every wallet) and each wallet's Security tab (D895) have a section "Devices and auto-approve" (on a wallet's page its email sharing is the "Your email" part of "What these apps get from you", from the same read, D901) that reads `GET
/v1/home/devices` when the user presses "Show devices", opens the view from its row (D893), opens a wallet's Security tab (that wallet only, D897), or once after sign-in at `/home?view=devices` (which opens that view; the address
Journear Passport's own "Manage in Passport Home" links will use from H12; nothing links to it yet, D613). The API answers from D1 only,
for the account root the wallet directory records for the signed-in identity (else its own path, key index 0): the live
shares (a "device": one browser profile on one site for one app session, with the vault's coarse label such as "Chrome on
macOS", D611), each one's active consent with the policy's label, consents of apps with no share, and the addresses the
account shares per app. Liveness is the vault status read's own rule (`shareLive`, `consentActive`), so a 'session'-mode
logout reads as not active (D534, D608). "Stop auto-approving", "Sign out this device" and "Stop sharing email" (each a
secondary button on a `.jp-setting` row, D765) each ask first, in a confirmation whose confirm is the page's only
danger button, then send one `POST /v1/home/{consents,shares,email-sharing}/revoke`, which acts only on the same root's row (404
otherwise, D609). A member's account is confirmed on chain (`get_identity`) before any stop or shared address (D661). The open
partner tab learns of a stop from its existing 10-second status read, so auto-signing stops within about 10 seconds (D465);
a signed-out device's open tab ends at its next share check (D662, D680). Every app's vault checks about once a minute while a
session with a share is live in a shown, active tab, every 5 minutes once the tab has seen no activity for 5 minutes (D684,
D694): one timer (`armStatusRead`) serves the policy's re-check and the share check. An app with a policy uses its own
`GET /v1/app` (`x-hana-share`), one request a minute; any other app the light `POST /v1/vault/share-status` (D690: vault
only, by share id, its own per-share and per-IP Rate Limiting windows, one D1 statement, no chain call), each the other's
fallback; a read made in the minute for anything else counts. A hidden tab pauses the check and checks at once when shown
again (D681); failed checks back off to 8 minutes (D683); a dormant session and a `'none'`-mode session (no share) are not
checked by the timer. The check only ends a session, never extends one (D55, D539). An approval-popup signature and a cached
identity token also need a `'live'` answer younger than 60 s, checked first, with a 3-minute grace when no answer can be had
(D682, D691, D692). Home sees key index 0 only, the one index a vault opens (D665).

A session that ends because the API said its share was revoked tells the partner page so (D695): a status read's
`'revoked'` (the minute's check, or the one before a signature or a cached identity token), a `410 share_revoked` (or
`410 session_ended` with reason `share_revoked`) on a touch, `revoke-all` or a consent register, a newer login on this
device, or another tab's `signedOut` broadcast. The revocation itself may come from Hana Home, from `revoke-all` on
another device of the same user (`revokeAllFrom`), from a newer login on this device, or from the app's settings. The vault sends `disconnectReason {reason: 'signed_out'}` just before its
`disconnect` (`disconnect` keeps exactly `{code}`, so an SDK of 0.3.0 or older drops the new event and keeps the
`disconnect` it knows), the SDK adds `reason: 'signed_out'` to the page's `disconnect`, and every request the session
refuses at that moment (a signature, a consent screen, an export) gets 4900 with `data.reason: 'signed_out'`. To other
tabs it broadcasts `signedOut {shareId}` just before `revoked {shareId}`; a tab of an older build ignores `signedOut`.
An identity mint refused with `share_revoked` ends the session with `sessionExpired` as before, `session_ended` with
`data.reason: 'signed_out'`, and the `signedOut` broadcast. Every other end says nothing more: a logout (this tab's sends
no `disconnect`; another tab's `logout` broadcast is a `disconnect` without a reason), expiry and idle
(`sessionExpired`), a share the API reports expired or unknown (`410 share_expired`, `404 unknown_share`), a dormant
session's failed unlock (`sessionExpired`), a record that fails to open, and a lost vault connection (the SDK's own
4900).

**Ways to sign in (D874; `home-sign-ins.ts`; PR 98, live on sandbox-dev since 2026-12-01).** Each wallet's Security tab (D895) has a section "Ways to sign in"
after "Devices and auto-approve": the sign-ins that open that wallet. Nothing is read until the user presses
"Show ways to sign in"; then the page reads `get_identity` and `get_account` of the signed-in Home identity in that
scope on NEAR itself, on each of the env's two providers alone (`rpc` and `rpcFallback`, D263's `independent()`; 20 s
at most), checks that both views describe one account with this identity in it and that the two providers give the
same list (one down, no second provider or any difference: a failed read, never a partial list), and keeps a confirmed
answer in memory for this Home sign-in, per app ("Show again" reads again; a sign-out or another account drops it; a
failed read is never kept). No API endpoint is called and nothing is stored. Each line: the kind,
the signed-in one named in full (the address Home holds in memory, masked once the sign-in ends; "Your Google account")
and the others by kind only (the chain has no addresses: hashed keys and pseudonymous `sub`s), the wallet's own sign-in
(can't be removed), since when an added one opens the wallet or when a waiting one starts, and how it was added
(`Member.auto`). It removes nothing, and cancels only as below (D902): cancelling or removing needs a fresh
`link_change` proof relayed by the app-gated `/v1/link/cancel` and `/unlink`, which Home can't call (no app key, no
partner page) and whose email code the issuer's Home route can't mint. So each other line says where the change can be made today, only where the contract allows that
viewer: the sign-in window's banners (Cancel by any active sign-in; Remove by the wallet's own sign-in, at every
sign-in for 7 days, D259, then until Done is pressed on it in that browser, D875), the waiting email's own sign-in (D864), the added sign-in's
own sign-in (D865); where a line sends the user to
sign in, the section says once to sign out of the app first. D898 option A: on a waiting sign-in, where the wallet's
first active app has a plain `https://host[:port]` web address on Journear's record, a small outlined **Open {App} to
cancel it** opens that address in a new tab (`noopener noreferrer`, nothing added), says where it goes and what to do
there; otherwise the line is as before. No path, key or derivation changes.

**Ways to sign in against a layout v7 contract (D1013; branch `feat/passkey-removal-contract`; sandbox-dev's contract
since 2026-12-14).** The table's rules are copied from `links.rs` and `retire.rs` (a test pins the lines). Against a
v5 or v6 contract nothing changes: `get_account` has no `retirement`, and no wallet there has both a passkey and another sign-in. From
v7, `parseAccountView` (`packages/core/src/links.ts`) keeps `retirement` when the contract sends one. While a removal
only waits, the rules are the old ones (the passkey still holds the root's power) and Home shows nothing about it yet.
Once it is in force the passkey has no row and isn't counted, the oldest added sign-in that opens the wallet holds
the root's power (`rootPower`), and the only sign-in left can't be removed (`keep`). Where an existing sentence would
be untrue in a wallet made with a passkey, the row has no line rather than a new one: "The wallet was made with this
sign-in, so it can't be removed" (a passkey can be), "Only the sign-in this wallet was made with, or this sign-in
itself, can remove it" (once the passkey was removed), "Only the email this wallet was made with can cancel this"
(a waiting Google account, which keeps the warning that follows it, "If you didn't set this up, don't add money to
that wallet.", alone in the amber box), and the banner's "Remove it" (offered to the wallet's own sign-in only). The
words for these cases were chosen on 2026-12-10 (D1017) and **Home now says them (D1023, branch
`feat/passkey-removal-pages`, not merged, not deployed):** the passkey's row is titled "A passkey" (the Tech Lead,
2026-12-11) and says "This wallet was made with this passkey."; while its removal waits, a second line "This passkey
stops working on 17 December." (the row keeps everything else; Home offers no button for it); once the removal is in
force, recorded on chain or not (the Tech Lead, 2026-12-11), one line under the list "Passkey removed on 17 December"
(the moment it took force, `in_force_at_ms`), then the decided "move your money" line as a warning, "Removing this
passkey won't make this wallet safe. If someone else may have it, move your money to a new wallet."; the last sign-in
"A wallet must keep one sign-in."; another sign-in's row seen by one that is not the oldest "Only your oldest sign-in,
or this sign-in itself, can remove it."; a waiting Google account's own row "Only the passkey this wallet was made with
can cancel this." before its warning, **only where that is true** (`cancel_link`): nothing else opens the wallet (an
active added sign-in may cancel it too) and the passkey's removal is not in force (`assert_not_removed`); otherwise the
warning alone. The date is the day and the month in UTC, and where the removal waited under a day the time too, "17
December, 14:05 UTC" (`removalDate`, which is the notice mail's own rule, `@hana-id/core/removal-text`, so Home and the
mail say the same date on every device; the wait is the removal's own, `effective_at_ms` or `in_force_at_ms` less
`requested_at_ms`). Two accepted edges (D1023): a removal in force but not yet recorded can go back to waiting if a
pause and unpause raises the unlock floor, so Home may say "Passkey removed on …" and later "stops working on …"; and
the mail decides "under a day" from the env's set wait, Home from the removal's real wait, so a short wait stretched
past a day by the unlock floor shows a time in the mail but not in Home. The banner's "Remove it" is still
offered to the wallet's own sign-in only. Home signed in with the passkey itself is piece 6-6 (D1039, "Passport
Home with a passkey" below): its own row gets **Keep this passkey** while the removal waits, and once it is in force
the passkey sees the removed line and the money warning, with no list. Still not built (D1023 says why each waits): a
backup's flow in the sign-in window (words not chosen), and one of the three earlier follow-ups: the oldest sign-in
can remove another once the passkey is removed but no window offers it.

**Passport Home with a passkey (piece 6-6, D1039; branch `feat/passkey-6-6-home`, not merged, not deployed;
`home-passkey.ts`, `home-passkey-keep.ts`, `home-page.ts`, `home-export.ts`, `export-path.ts`).** Reached only where
`GET /v1/home/config` says `passkeySignIn: true` (sent only with `PASSKEYS` on, `true` while `("passkey",
"hana-home")` is in force on the exit list), the build has a passkey domain and that domain is the auth origin's host.
*Sign-in*: **Sign in with a passkey** (W1; Home has no create, D1083: it makes no wallet) makes the Home key, then asks the device (in the click, any passkey of the
domain) for an ordinary proof for `hana-home` over the Home nonce, ending with the Home sign-in. Before using it the
page checks it as the vault checks a window's answer (`checkPasskeyProof`, `vault/passkey.ts`): the record and the
passkey domains on both NEAR providers, this env's domain, the auth origin as the browser-signed address. Afterwards
every prompt offers only that passkey (`allowCredentials`) and refuses another's answer. *Wallets*: the API marks
nothing `mine` for a passkey (it has no directory row), so the page reads `get_identity(scope, "passkey", sub)` on
both providers for every listed scope, five at a time (`readPasskeyWallets`); an own, opened identity is the passkey's
wallet, shown under "Your wallets" with its addresses hidden until opened; one whose removal is in force can't be
opened here. A read that differs between the providers fails the list. *No name*: the "Your name" row and "What this
app gets" are hidden (D1032 point 6); the bar says "Signed in with a passkey", and moving a wallet out starts with
"Confirm with your passkey first." (the Tech Lead's words, D1039). Signed out, the small print starts "Sign in the way
you do in those apps." whatever ways Home offers. *Opening and moving a wallet* (`home-export.ts`):
the exit route only; the derive's proof is the signed-in passkey's for `hana-home` over the session nonce, the session
key signs the passkey CKD payload, and the path is `{scope}#passkey#{sub}#0` (`exportPath`; the vault's own); the
API's `409 sign_in_removed` reads "This passkey no longer works here". *Keep this passkey* (`home-passkey-keep.ts`):
on the passkey's own row in "Ways to sign in" while its removal waits; one prompt (an ordinary proof for
`passkey:<scope>` over `linkChangeNonce(…, "cancel-retire-root", passkey, passkey, epoch, salt)`) and one `POST
/v1/home/link/retire/cancel`; the chosen lines (passkey-spec 6.13: C, E, G, J, L, O) and Home's existing removal
cancel reasons for the rest; after every answer the passkey's identity is read again on both providers and a result
is shown only where the chain agrees (else O). *Remove this passkey, for a backup* (`home-passkey-remove.ts`,
`handleHomeRetire` in `apps/api/src/retire.ts`; the Tech Lead's decision of 2026-12-11, D1042): on the passkey's row
of a wallet made with one, when Home is signed in with a Google account that already opens that wallet, the wallet is
on Journear's shared Google client (`coverage` `shared`), no removal waits, and both providers give the same
`get_config.retire_delay_ms` (read with the list, only for such a list). The flow is "Cancel this link"'s, in the row:
the confirmation ("Remove this passkey", "Takes 7 days. You can stop it until then." from the contract's wait, the
"move your money" line, "Google will ask you to sign in again to check it’s you.", **Start removal** / **Go back**);
in that click the child `/login?mode=home` opens while the page reads the ways to sign in again on both providers and
checks the shared client on NEAR; the child gets `hana:home-retire-params` and recomputes `linkChangeNonce(…,
"retire-root", passkey, this sign-in, epoch, salt)` itself (the action is fixed by the message's type), then Google
(shared client, chooser, `max_age=0`); the answer comes back through the login relay and is checked on the page (that
client, that nonce, the same `sub`); then one `POST /v1/home/link/retire`. After every answer the ways to sign in are
read again on both providers: "Removal started" (D) only when the API said so and the chain shows this sign-in's own
removal waiting; one already waiting is F or D1017's line 6, in force L, refused with nothing waiting G with Home's
existing reasons, anything else O. Where the button is offered the read-only sentence under the list is left out
(neither existing sentence is true there). An email Home sign-in that opens the wallet is offered the same button
where the scope's email client is in force (the API's coverage `email`; D1046): the confirmation's last line is D881's
"We’ll send one more code to your email address to check it’s you.", and "Start removal" opens no window. The page
reads the wallet again, makes the salt, and asks the issuer's `POST /v1/email/home/start` with `kind: 'retire'` (the
scope, the passkey's identity key, the epoch, the salt, and Home's own sign-in token) for a code to the address Home
is signed in as; Home's code step is shown in the row ("Check your email", its Cancel and Resend). The issuer computes
the nonce with that address as the actor; the page checks the token (the nonce it expects, `email:{scope}`, the
issuer, unexpired, the same `sub`) and only then sends the one `POST /v1/home/link/retire`. The issuer's
`retire_refused` is "Removal not started" with the "may have changed" lines; an ended Home sign-in asks to sign in
again. The API takes an email proof on that route only when the issuer's Home route minted it (its `jti` mark; an
app's code flow gives `403 not_home_proof`). A request that reached the relay is one usage event
`home_link_retire` for Journear's own org. The wallets are read again at every sign-in (a renewal of the same
passkey too); a failed read on "Show more" or a search offers "Try again", and every later read includes the listed
scopes still unread. As the viewer, the passkey gets the same lines as any wallet's viewer sending it to the sign-in
window to remove or cancel a sign-in (D1059: since piece 1 the window offers them after a passkey sign-in; before it,
no line). The partner `hana_export` window's passkey
step is its own ("Key export", D1041). After a failed passkey sign-in Home's other sign-in
buttons stay on the page, so Home needs no "Use another way".

**Cancel this link inside Home (D902, D898 option B; `home-link-cancel.ts`, `apps/api/src/home/link-cancel.ts`; PR 131,
live on sandbox-dev since 2026-12-01).** On a waiting email or Google account that the viewer may cancel (an active sign-in of the wallet, not
the waiting one), when Home is signed in with Google and the wallet is on Journear's shared Google client (`coverage`
`shared`), the row's amber box says "Don’t recognise it? If you’re not sure, cancel it." with a small outlined **Cancel
this link** instead of option A's link; every other row keeps option A or its sentence (email sign-ins, wallets on a
partner's or Hana's own client, the exit client: B+email is not built). The flow, all inside the row: the confirmation
("Cancel this link?", **Cancel the link** / **Go back**); in that click the child `/login?mode=home` opens, while the
page reads the wallet's ways to sign in again on both providers (they must agree; the row must still be waiting, the
viewer still active, and the root and epoch are taken from this read) and checks on NEAR that shared login is on and the
client in force; the child gets `hana:home-cancel-params` and recomputes the contract's `link_change` "cancel" nonce over
(signer, scope, root, member, epoch, salt) itself, then Google (shared client, account chooser, `max_age=0`); Google's
answer comes back through the login relay and is checked against Google's keys (that client, that nonce, the same `sub`
as Home's sign-in); then one `POST /v1/home/link/cancel`, signed by the Home key, never sent twice. The API checks it all
again, stricter than the window's route (the same identity as Home's, a shared client only, the actor active and not the
member, the member pending in the actor's own account), relays one `cancel_link` from the session pool, revokes the
account's vault shares in every app of the scope, syncs the wallet directory and writes one `home_link_cancel` usage
event for Journear's own org. Outcomes: "Link cancelled" (the summary line and the row change at once, the row goes on
Close; "Devices signed in to this wallet will be asked to sign in again." only when the route answers
`sharesRevoked: true`, else "Devices already signed in to this wallet stay signed in until their sign-in ends."), "Nothing changed" (refused before anything was sent, or by the contract, which reverts), "It may not have been
cancelled" (anything else; **Show again** reads the list). Not changed: the delay, what a waiting sign-in can do,
derivation paths and keys (address impact: none).

### Auto-approve consents on the server (H4, H5, D45, D465, D510–D513, D530–D535; live on sandbox-dev)

`vault_consents` (D1, migration 0017) records each auto-approve consent: `POST /v1/vault/consents` (`apps/api/src/vault/consents.ts`)
registers one at Allow, `/revoke` stops it, both signed by the session key: over the share's counter in `'session'` mode, and with
`shareId` 0×16 and counter 0 in `'none'` mode (on-chain session checked instead, the row's id the replay check, D510). The
open vault's existing 10-second `GET /v1/app` read gains `x-hana-consent` and reads the status with no new polling: `active`,
`revoked` (a dead share counts) or `unknown`. A row can only stop auto-signing, never start it. A `'none'`-mode register reads the
chain once (`503 session_not_visible` if the session isn't visible yet), and a session key can hold at most 20 rows (D513). `vault_shares.device_label`
keeps a coarse "Chrome on macOS" the vault sends at share creation (D512) for Hana Home's device list (H9). The hourly
`vaultMaintenance` prunes consents; shares keep their tombstones (D178: 7 days since D1008).

The vault (H5, `packages/web/src/vault/vault.ts`): after Allow it records the consent first (`POST /v1/vault/consents`, with a random
128-bit `consentId` sealed into the record with the consent) and stores it only on the 201, so a failure grants nothing (D98 item 13,
D530). Its existing 10-second `GET /v1/app` read names that consent (`x-hana-consent`), and it auto-signs only when the sealed
consent and an `'active'` answer asked within 10 s agree; a covered request goes to the popup while it can't confirm that
(outage or no answer: the consent stays; `'revoked'`/`'unknown'`: it's cleared), D532. A consent stored before H5 is dropped at
its first read (D531). `hana_revokeAutoApprove` and "Stop auto-approving" clear locally first and tell the API, only for a consent
this tab holds; a logout or new login in `'session'` mode relies on the share's revoke to end it (D534).

### Owner and registry changes

| Change | Who / how | Code |
|---|---|---|
| Register a scope (pilot) | Hana: `admin scope:register` → `admin_register_scope` with the owner account's full-access key. With `--email-only` the scope has our email client from the start and nothing else: no Google client, shared login off (D1228). The client's name holds the scope's id, so the command reads which id is next; if another scope takes it first the contract refuses and nothing is registered | `scripts/admin.ts`, `scripts/lib/admin-scope.ts`, `scripts/lib/admin-scope-id.ts` |
| An app's sign-in methods | Google, email or both (`apps.login_methods`). A partner's owner through the console, Hana staff through `admin app:settings --login-methods` (every app on the scope together), and at creation from the scope's other apps or the chain; one set of rules for all of them (docs/api.md "Sign-in methods", D1228) | `packages/console-core/src/sign-in-methods.ts`, `apps/api/src/changes/settings.ts`, `scripts/lib/admin-sign-in.ts` |
| A scope's email client (dev envs only) | Hana: `admin scope:add-email-client` mints the client proof locally with the issuer's code and key file, checks it against the contract's rules, then the scope's NEAR owner sends `propose_change(AddClient)` and `execute_change` (D253). Elsewhere: the issuer's staff route behind Access, then the scope's owner | `scripts/lib/admin-email-client.ts`, `apps/email-issuer/src/client-proof.ts` |
| Register an app, origins, suspend/resume | Hana: `admin app:create --org` (writes the `scopes` row with the scope's environment, `pk_test_`/`pk_live_` by it, the first `app_keys` row), `app:origins:add` (a staff proposal: `guarded_changes` + an `app_origins` row with `active_from` NULL), `app:origins:remove` and `app:suspend/resume` (immediate; Hana's suspension bit 1), each with its `app_changes` row (D1 via `wrangler d1 execute`, compare-and-swap on the app's version) | `scripts/admin.ts`, `scripts/lib/admin-apps.ts`, `scripts/lib/admin-sql.ts`, migration 0006 |
| RPC writes (batches C5 and C6, unbound until C7/C8) | The console's members through `ConsoleRpc` (removals, turn-offs, settings, logo pointer, keys, the partner suspension bit, cancels, the emailed-link cancel; with a step-up token the API verifies itself, origin adds and policy / raw-signing proposals; on-chain owner actions relayed like `/v1/owner-actions`, scope checked against the org) and Hana staff through `AdminRpc` (the same for any org, plus `createApp`, `assignScopeOrg`, `deleteApp`, every suspension bit, security contacts, staff proposals, `ackNotice` after the admin Worker's notice, expedite, the feeds). One D1 batch per write with its `app_changes` row first (compare-and-swap); destructive calls through `ConsoleRpc` capped by the breaker (5 per org, 20 overall per hour, each org's first 3 past the 20 while an overflow of 60 has room: at most 80 an hour, D937; an app's suspension and a publishable key's revocation outside it, each by its org's own 20 an hour, D935, D937), kill switches by a kill budget of their own (each org's bucket and a global one, each org's first 5 a minute past the global, D937) and every other call by a hot-DB budget | `apps/api/src/rpc/`, `apps/api/src/changes/` |
| Partner labels (D894) | Proposed and removed by an on-chain `Owner::Oidc` of the scope through the console (step-up kinds `labels.set`, `labels.remove`; `ConsoleRpc.proposeLabels` / `removeLabels`, the API's own step-up check, nonce `labelChangeDigest`); announced by the admin Worker (`AdminRpc.labelNotices` → `ackLabelNotice`); in force `appChangeDelayMs` later; cancel by an owner, the link or staff; staff Block and Allow (`labelStaffAct`) and switches (`labelControl`); the hourly job's activations and lapses, drift (`labels/drift.ts`); only with `PARTNER_LABELS = "on"` | `apps/api/src/labels/`, migration 0025, console migration 0004 |
| Platform keys (D918; `docs/partner-platform-spec.md` A3; they authenticate the platform API since piece P3, D927) | A network's backend's ECDSA P-256 public key for one org and one or two of its test scopes. Registered by an on-chain `Owner::Oidc` of each scope in the console (step-up kind `platform.key_add`, its nonce over the env, the org, the scopes, the fingerprint and the label; `ConsoleRpc.proposePlatformKey`), or by staff (`AdminRpc.registerPlatformKey`), held until an owner of each scope accepts it (`platform.key_accept`, which counts as its confirmation) or a second staff member approves it. The admin Worker announces it to the security alias, every security contact and every owner (cancel link; a Confirm link that only opens the console page); it works 24 h after that email (a `local*` testnet env keeps its own delay), or at once when an owner confirms it (`platform.key_confirm`; on mainnet never the registrant: another console user, Google `sub` and email, an owner since before it was registered). Stopped at once by an owner, staff, the confirmation notice's link, or the key itself (`POST /v1/platform/credential/revoke`, D927); a stop, an expiry (a year in force), staff's platform switch-off and a freeze cancel every web address the platform proposed that still waits, in the same batch. Staff's per-org switch needs every key working or waiting reviewed to go back on | `apps/api/src/platform/`, migration 0028, console migration 0005, `apps/console/src/platform-keys.ts`, `apps/admin/src/notices.ts`, `apps/admin/src/platform.ts` |
| Platform API (D927; spec piece P3, A3) | `{API}/v1/platform/…`, a network's backend only (never a browser: an `Origin` is refused, no CORS). Each request signed with a platform key in force here: plain ES256 over ten lines (version, `ENV_NAME`, `SIGNER_ACCOUNT`, method, path and query, key id, timestamp, nonce, `Idempotency-Key`, the body's sha256), the signature raw `r ‖ s`, both S values. Checked in order: first the per-IP flood brake on every request (D943: the Rate Limiting binding `PLATFORM_IP_LIMIT`, 100 per 10 s, approximate and per Cloudflare location, before any body read, D1, Durable Object or signature work; `429 platform:ip:requests`; the self-revoke's path 20 more; fails closed, the self-revoke's path still asking its 20 before going on; the in-Worker stand-in for the zone rule while on `workers.dev`), then the per-IP window of requests not admitted (30 a minute; past it, an id not announced here gets the one 401 with no D1 read, an announced one goes on under its own overflow for that address, and a self-revoke's signature is checked before any refusal), no `Origin`, the shapes, ±60 s, the key and signature (one identical 401 for every failure, the same work for a known or unknown key), the org's switch and the freeze mirror, the nonce (held on a pinned object per key), the key's own windows (60 a minute, 2 000 a day), for an ordinary call the org's bucket and the platform's own global bucket, never the console's (D938: the two surfaces share no bucket), for a kill switch its org's kill bucket only (D935), and the platform's own breaker apart from the console's; every limiter on its object's monotone clock, and at most 20 organisations with the platform on (D935). Two routes in P3: the key's own state (`GET /v1/platform/credential`) and its self-revoke (allowed while switched off or frozen); every admitted call is written to `platform_calls` (13 months). The app operations are piece P4's (next row) | `apps/api/src/platform/request.ts`, `routes.ts`, `ip-limit.ts`, console-core `platform-request.ts`, migration 0032 |
| Platform app operations (D929; spec piece P4, A4, A8, A9) | Nine routes, only on the key's reach: apps its org created through the platform, on a test scope the key names, not deleted (anything else answers exactly like an app that doesn't exist). Create a test app on a scope staff marked as a shared wallet (its own User IDs and creator from the scope's row inside the batch; a name that reads like another app's on that scope refused; its first web addresses as platform proposals), list and read the apps (an allowlisted view), propose web addresses (the live rules on every scope: no loopback, no http, no mixed scripts), remove them (at once), cancel the platform's own waiting ones, suspend and resume (who holds the partner bit: a member's suspension, or one a member took over, is resumed only by a member), create and revoke publishable keys. Each write reuses the console's and staff's writer with the platform's reach in its plan read and its commit predicate (with the key in force and the org on and not frozen, but for the kill switches), an Idempotency-Key whose ledger request id answers a retry with the first result for 7 days (`platform_requests`) and `already_applied` after, and the org's quotas (2 creations an hour and 5 a day, 20 web addresses an hour and 30 a day, 30 waiting (a `429` from the plan read of a create or a proposal, after PR 160's review), 10 apps). A web address the platform proposed comes into force at least 24 h after its announcement (a `local*` test env's own delay), held by the database (`platform_origin_waits` and its triggers), with no waiver and no expedite; nothing brings it sooner until P10's owner confirmation | `apps/api/src/platform/ops.ts`, `routes.ts`, `src/changes/{cas,apps,origins,lifecycle,suspension}.ts`, console-core `platform-ops.ts`, migration 0033 |
| Platform usage report (D1132 phase 2; `apps/api/src/platform/usage.ts`) | Two reads, on the same reach as the app operations (not deleted, the org's switch on and not frozen, held in the one statement that reads the rows): `GET /v1/platform/usage` (every app) and `GET /v1/platform/apps/:appId/usage` (one, else `not_found`), per UTC day or month, from the hot DB's `app_usage_days` (never the usage ledger: no Neon wake-up), with each row's `final` state, `asOf` (the roll-up's last good run) and `stale` (none for 6 hours). Exact counts per app only, nothing across apps; built through console-core's allowlist (`platform-usage.ts`). Its own windows per key on top of the key's: 10 a minute, 100 a UTC day (a refusal gives back its address's slot of requests not admitted). A page is a keyset walk down the platform's live apps' partial index on `apps (org_id, id)` (migration 0055) and the table's primary key, so it reads about its own rows. Never billed on (statements are). Phase 3 (D1144): each row also carries `approvals`, the vault frame's own count of its approval windows by chain and kind (shown, approved, rejected, auto), from the hot DB's `app_activity_days` (migration 0057), marked `reportedByBrowser: true` (an estimate: the browser's word); a period with approvals and no ledger row has a row too. Phase 4 (D1158): each row also carries `pilotSignatures`, the staff mainnet demo's signatures counted by chain (`evm`, `stellar`), no amounts, from `app_usage_days.pilot_json` (migration 0058), which the hourly roll-up copies from the hot DB's `user_events` (no Neon read); marked `reportedByBrowser: true`, never billed on | `apps/api/src/platform/usage.ts`, `routes.ts`, `request.ts` (`PLATFORM_WINDOWS.report`), console-core `platform-usage.ts`, `apps/api/migrations/0055_platform_apps_index.sql`, `0058_app_usage_pilot.sql` |
| Approval counter (D1144, the usage report's phase 3; live on sandbox-dev since its 2026-12-18 deploy) | The vault frame counts each approval request it shows (`shown`), each approved and signed (`approved`), each ended without an Approve (`rejected`: every D1156 reason, rejected, window closed, timed out or unmatched) and each signed under an accepted auto-approve policy (`auto`), by chain and kind only, in memory (at most 64 keys); every 5 minutes while there are any (D1151), and when the tab is hidden or goes away (keepalive, best effort), it sends them, signed by the live session's key over core's `hana-id/activity/v1` layout, to `POST /v1/vault/activity` (at most 20 a tab an hour, at most 40 entries of at most 50 each, never retried, given up after 10 s; the counts leave the tab as the request is issued, so a report whose signing fails keeps them). Counting is a map update in a try and a report is never awaited by a request: it can't delay a window or a signature. The API checks the gate, the signature, the session on chain in the app's scope, a single-use marker and its own caps (40 an hour and 2 000 events a day a session, 50 000 events a day an app, and rows read and written a day per session, app and env: 20 000 / 400, 100 000 / 2 000 (an app a fifth of the env, D1151), 500 000 / 10 000, each report reserving its worst case and settled to D1's `meta`, an overage always added, a failed write keeping its reserve; a refused report gives back its day windows, never the session's hour; one reserve and one settle per limiter object, 7 Durable Object calls a report), then adds the counts to the app's row of the day and of the month in `app_activity_days` (one batch, two rows); no usage event, no Neon | `packages/web/src/vault/activity.ts`, `approvals.ts` (`onShown`), `vault.ts`, `packages/core/src/activity.ts`, `apps/api/src/vault/activity.ts`, `apps/api/migrations/0057_app_activity_days.sql` |
| Platform screens (D930; spec piece P5, A11) | Reads only. The partner console: Platform keys (each key's wallet settings, last use, who registered and accepted it, "Working, expires soon" in its last 30 days), Platform activity (the backend's calls, any member), each app the backend made marked "Made by your backend" with its key's label, its shared wallet and User IDs, the web addresses it asked for marked and their 24 h wait, who holds the app's suspension (Journear, an owner, or the backend, which an owner can take over), the Audit naming the key by its label with a filter. The admin portal: the org's limits, keys' last use and Activity, the Platform queue across orgs (every waiting platform web address and key), "Made by the platform" and the partner bit's holder on an app, the mainnet demo's shared-wallet warning (H3). The admin Worker's notice step sends one email per platform request (L14) with the real wait and no waiver. The owner's confirmation and its page are P10's (next row) | `apps/api/src/platform/activity.ts`, `apps/console/src/platform-keys.ts` (`activityRoute`), `apps/console/web/src/pages/PlatformActivity.tsx`, `apps/admin/src/notices.ts`, `apps/admin/public/app.js` |
| Owner confirmations (D931; spec piece P10, A15) | A web address the platform asked for, or one staff add to a platform-created app or a shared wallet (four eyes, D917), waits 24 h after its email unless a second person confirms it, then works at once. The email's Confirm link opens the console's confirmation page (`/confirm/:changeId`: the request's web addresses, one tick box each, none ticked, no "confirm all"; Confirm hidden from a viewer and from an owner who isn't an on-chain owner of the scope); Confirm is the fresh sign-in of kind `origin.confirm`, whose callback calls `ConsoleRpc.confirmOrigins`; the API verifies the token (its nonce over exactly those changes), reads the scope's owners on chain uncached, and commits one batch whose predicate holds every rule (the request, the state, the key, the switch, the freeze, the suspension). A second staff member confirms a staff one in the admin portal's Platform queue (`AdminRpc.confirmStaffOrigins`). `origin_confirmations` (migration 0034) is the only record that lets a web address come in early, held by triggers; `staff_origin_waits` holds four-eyes staff proposals' waits. The admin Worker emails owners too, with the Confirm link, and sends the confirmation's notice with a one-click removal link per web address (`/remove/:changeId#t=`, 7 days); the queue lists confirmed web addresses for 7 days. The `local*` exception to the 24 h needs the name, testnet and a loopback API URL | `apps/api/src/changes/confirm.ts`, `apps/api/migrations/0034_origin_confirmations.sql`, `apps/console/src/confirmations.ts`, `apps/console/migrations/0007_origin_confirm_step_up.sql`, `apps/admin/src/notices.ts`, `apps/admin/public/app.js` |
| Guarded changes (origin adds, auto-approve policies, raw signing on) | Proposed by Hana staff (the CLI, or `AdminRpc.addOrigins` / `proposeChange`) or by an on-chain `Owner::Oidc` of the scope through the console (`ConsoleRpc.changeOrigins` / `proposeChange`: a step-up token bound to the exact change and version, verified by the API: signature, console audience, `iat` ≤ 300 s, nonce, uncached owner check, single use; the console's screens are C10); in force only once announced and `appChangeDelayMs` later (24 h in production; 60 s on sandbox-dev). A web address an **owner** adds follows the env's own setting `ownerOriginAdds` (D1247; built, not deployed): `wait` (the same delay, and what a missing setting means) or `instant` (in force when its notice is accepted; testnet only, refused elsewhere by the manifest and by the API). With `instant` the console asks the admin Worker's `NoticesNow` entrypoint, right after the add, to send that notice now; the 5-minute job stays the backup, and the two share a claim (`AdminRpc.startOwnerNotice`) so they don't both email it. On testnet its email goes to every owner and security contact with a remove link that works for 7 days, also once the address is live. The admin Worker announces after its notice is accepted (batch C8); until then, in an env without an admin Worker, `admin app:changes:announce <id>` does it with no email. `AdminRpc.ackNotice` starts the clock the same way (and stores the cancel link's token hash). A change not announced within 7 days is cancelled by the API's hourly cron, which also records activations (the app reads answer a change in force as `active` before then, D701), promotes policies and raw signing, and flags origins, policies and raw signing no announced change or the 0006 baseline explains (drift, `apps/api/src/changes/drift.ts`). D915: an app on a scope Journear staff marked as shared by several partners' apps (`scopes.app_user_ids`, set by `AdminRpc.setScopeAppUserIds`, one way, refused while any app of the scope has a policy) or created by the platform (`apps.created_by_kind`) never gets an auto-approve policy: `proposeChange` (both entrypoints, in its plan read and its commit predicate), the console's `policy.set` and `admin app:settings` refuse it ("Auto-approve is off for apps that share a wallet"), the console and the admin portal show no policy editor for it, and drift flags any policy found on one (`shared_wallet_policy`). After PR 145's review: every reader of an app's settings serves no policy for such an app whatever D1 holds; only test scopes can be marked (live shared scopes need their own review first); `createApp` (`appUserIds`, the CLI's `--shared-wallet`) marks a scope it creates in the same write; migration 0026's triggers keep the mark one way against a direct write, and drift also reads the ledger's mark. The initial origins of an app whose scope `app:create` created skip the delay while the scope shows no sign of a user (`no_session` waiver: no `first_session_at`, which every session-pool relay attempt writes, no other origin ever in force, no share, session marker (written once the first session-pool relay settled; batch C4) or identity row; decided in the announcement's SQL) | `scripts/lib/admin-apps.ts`, `apps/api/src/guarded/cron.ts`, migrations 0006, 0009 and 0026 |
| Hana Home's held clients and quieter listing (H2) | Hana: `admin home:client:add` (records a Google client Hana holds, after checking the chain lists it in the scope) and `admin home:listing --quiet/--normal` (`scopes.home_quiet`); D1 only, dry run without `--yes` (D502, D503) | `scripts/lib/admin-home.ts`, migration 0016 |
| Vault settings (`persistence`, TTLs, `raw_sign`, policy, web client) | Hana: `admin app:settings` (D1; `--raw-sign approval`, live apps only, and a new or changed policy are guarded changes, above; turning either off and the other settings are immediate; every write bumps `settings_version`, applies only over the row it read and records an `app_changes` row) | `scripts/lib/admin-settings.ts`, migrations 0003 and 0006 |
| Propose / cancel / remove client / disable shared login (OIDC owner) | `POST /v1/owner-actions`, or `ConsoleRpc.ownerAction` for the console (same path, the console's `clientIp` on the per-IP limiter), with a console-client token (openid only: the owner token and an `AddClient` client proof are held to the claim allow-list on both paths, `token_has_pii`, D274, D277); off-chain precheck on an uncached `get_scope` (owner, the owner-action nonce recomputed at the scope's `action_nonce`, and for AddClient the client proof's client and nonce: a stale action is refused before any gas), single-use token marker, caps (a safety budget for cancel, remove client and disable shared login that proposals can't exhaust; `owner_cap` events), owner pool (`owner_allowance_low` hourly) | `runOwnerAction` in `apps/api/src/handlers.ts`, `apps/api/src/owner-actions.ts`, `apps/api/src/owner-pool.ts` |
| Execute a matured change | anyone; `POST /v1/owner-actions` relays `execute_change` | same |
| NEAR-account owners | call the contract directly (the API relays OIDC auth only, `apps/api/src/validate.ts`) | `contracts/hana-signer/src/registry.rs` |
| Shared clients, sponsors, console audiences, issuers | owner account via `deploy-contract` | `scripts/deploy-contract.ts`, `scripts/lib/deploy-plan.ts` |
| The console sink scope (D93 Q7, D238) | `deploy-contract`: the console audiences are the only clients of a Hana `sN` scope (owner `Owner::Near`, no shared login, no app), never of `global`. Fresh env: registered before `global`. Existing env: `remove_client` of each from `global`, then, after their quarantine (`change_delay_ms`), `admin_register_scope` for the sink | `scripts/lib/deploy-plan.ts` `consoleSinkPlan`, `scripts/lib/deploy-run.ts` |
| Google RSA keys | the cron at :00/:15/:30/:45 with `KEYS_UPDATER_KEY` (its transactions capped at 8 fetches a run, D1141) (three JWKS fetches a run, a kid any of them lists counts as published) proposes adds and (after ≥ 24 h missing from every fetch, never a kid that signed a token in the last 24 h, never the last key; D422) removals, and executes matured changes that match Google's JWKS; a key is active only after `issuer_key_delay_ms` or a watchdog's confirmation | `apps/api/src/issuer-keys.ts`, migrations 0002, 0005 |

Timelocks, quarantine and shared-client rules: `docs/contract-interface.md` "Registry" and "Shared clients".

### Partner sign-in to the console (batch C9)

Partners sign in to the console with Google's authorization-code flow and PKCE on a separate auth origin, so no page an
XSS on the console could run on ever receives a Google redirect (D75; `docs/api.md` "Console Worker and console-auth").

1. **Create** (`console.origin`): the SPA posts `POST /api/auth/start {purpose: "login", invite?}` (the invite token
   from `/invite#t=…`, a fragment). The console stores an `auth_flows` row (hashes of the start handle and of the state
   derived from it, the PKCE verifier, a login nonce in its own domain, `scope=openid email`, the invite), sets
   `__Host-hana_pre` and answers `{startUrl}`; the SPA navigates there.
2. **Start** (`console.authOrigin`, console-auth → the console's `AuthHandler`): the flow is marked started, the auth
   origin sets `__Host-hana_af`, and 303s to Google (`response_type=code`, S256 challenge, `prompt=select_account`,
   the invitee's address as `login_hint`).
3. **Callback** (auth origin): only a valid `code` and `state` of a started flow carrying this browser's
   `__Host-hana_af` gets a redirect, ending in `#` (the implicit-flow guard). The console exchanges the code with its
   client secret and the verifier, checks the ID token (`apps/console/src/auth-token.ts`: signature, `iss`, `aud`, the
   nonce, `iat` ≤ 120 s, the claim allow-list, which holds `at_hash` (D342), plus `email`, `email_verified`, `hd` for sign-in, D290), writes
   a 60-second handoff row with the verified identity and 303s to `console.origin/api/auth/complete?h=…#`.
4. **Complete** (console origin): with the flow's `__Host-hana_pre`, the handoff is used once; the membership rules run
   (a disabled user; an invite accepted in one D1 batch; or an existing member of an active org whose `required_hd`
   matches); a session (`__Host-hana_cs`, 2 h idle, 12 h absolute) and an audit row are written, and the browser goes
   to `/`; a refusal goes to `/signin#error=<code>` (D291–D293).

Every later request reads the session and the member's role from `CONSOLE_DB`; the screens (apps, an app's origins,
guarded changes, keys and settings, members and invites, the audit merged with the API's `app_changes`) come from
`ConsoleRpc` and `CONSOLE_DB`, shown without staff identities, Google `sub`s or network data (D296). Any member also
gets the usage report, the monthly statements (on screen, with the CSV, PDF and ledger CSV as plain links to the
console's routes, which serve a statement file only when it matches its hash) and the pending-upgrades page, frozen
orgs included (D370–D374). Nothing in the
console reads the email issuer's user directory (D269). Open question 1 (does Google's code flow keep the `openid`
token free of `email`?) is tested by `scripts/console-code-flow-spike.ts` (D295); the code flow's `at_hash` is in the
allow-list (D342).

**Writes (batch C10; `apps/console/src/writes.ts`, `actions.ts`).** An owner's immediate writes (removing an origin,
turning the policy or raw signing off, cancelling a guarded change, suspending, renaming, keys, the logo, revoking an
invite, cancelling an owner grant, executing a matured on-chain change) are `ConsoleRpc` calls with the member actor,
each with an outcome audit row; a viewer gets `403`, and a frozen org keeps only the cancels and kill switches (D356).
Everything the spec marks "fresh sign-in" is a **step-up**:

1. `POST /api/orgs/:org/actions {kind, params, returnTo?}`: the console builds the canonical action and its Google nonce (the
   origin-change or settings-change layout, which the API recomputes; the contract's owner-action layout at the scope's
   `action_nonce`, read uncached from NEAR; the generic step-up layout bound to the session otherwise), stores a
   5-minute `pending_actions` row and answers the decoded view, which `/actions/:id` shows (for a policy, the consent
   screen as users see it, packages/web's `renderConsent`, D352). It also stores where the page's back link returns:
   the page that started the action (`returnTo`, a page from the kind's allowlist, the path built from ids, D711), so
   both Email login steps come back to the Email login tab after Google.
2. `POST /api/actions/:id/google`: an `auth_flows` row with `purpose = 'step_up'`, `scope = 'openid'`, the action's
   nonce and the session's `sub` as `login_hint`; the same `/start` → Google → `/callback` path as sign-in.
3. The callback verifies the token (`openid`: exactly the claim allow-list), then runs the action with it: the token's
   `sub` must be the session's, the action unused, its session live, the member still an owner. Guarded changes and
   owner actions go to the API with the JWT, which verifies it again (`changes/step-up.ts`, the owner-action precheck)
   and, for an owner action, relays it through the owner pool; member changes and `org.policy` consume the action,
   apply the change and audit it in one D1 batch. The browser lands on `/actions/:id#`, which reads the outcome. The
   token is never stored; the action is used once whatever the outcome (D354).

An AddClient needs a client proof: the console offers a downloadable helper page (Google's implicit flow, `scope=openid`,
the scope's client-proof nonce; D351) that the partner opens on one of the client's own origins; the pasted token is
checked (signature, `aud`, nonce, the claim allow-list, D350) after a warning that it becomes public on chain. The scope
page also shows owner drift (the org's owners against the scope's on-chain `Oidc` owners) and offers a SetOwners built
from the org's owners (D353). The emailed cancel links land on `/cancel/:changeId#t=` and `/cancel-owner/:grantId#t=`,
SPA pages that POST only after a click. The partner Users screen (D310, D346: the User ID is the identity token's `sub`,
the Support ID its short form; account kinds and wallet addresses, and an email address only once the user shared it with one of the org's apps
(D411); never a Google account id or an unshared address) is behind
`USERS_SCREEN`, which the console's `gen` writes from the manifest's `console.usersScreen` (D357, D702: on in
sandbox-dev, off elsewhere). An app's page never shows a change in force as waiting: `getApp` answers a pending change
whose `active_from` has passed as `active` (D701), the SPA judges "waiting" on the server's clock (the app read's `now`, so a
reader's clock that runs fast never hides a Cancel the server would accept) and re-reads the app once at the next
effective time; of two `policy_set` changes in force before the hourly job, only the latest reads `active`; the client snippet names the env (`GET /api/me` `envName`, D703).

### Key export

`packages/web/src/auth/export-page.ts` (its reveal and its path rule are the modules Hana Home shares, `key-reveal.ts`
and `export-path.ts`): `hana_export {chain}` → launcher → top-level `{authOrigin}/export` window,
which runs its own fresh login (`/login?mode=export`, `max_age=0`, `max_uses = 1`) through `/v1/login`: Google, or in
an app with email (batch 8b, D246 lifted, D258) the child popup's chooser and `/login/email`'s code step over the export
window's own session (purpose `session`; the token checked against the chain's email keys as the vault does). It
resolves the path through `get_identity` on its own RPC (a linked identity exports its account root's key; a pending
one is refused, `link_pending`), decrypts against that path, aborts if the address differs from the vault's, and then walks the design system's
three export steps (`.jp-steps`, `EXPORT_STEPS` in `key-reveal.ts`: Verify, Understand with the typed `EXPORT`
confirmation, Export; D765). On the last step "Show key" (the page's one danger button) and "Copy key" stay disabled
until the user ticks a `.jp-check` box ("No one can see my screen, and I'll paste this key only into the wallet app
I'm moving to", `EXPORT_ACK`) with their own click: a scripted change unticks it, unticking hides a shown key, and the
erase disables the box. It shows the key (SEP-23 `S…`, `0x` hex, NEAR's `ed25519:` + base58(seed ‖ public key), D724, or Solana's
base58(seed ‖ public key), the 64-byte form Phantom and `solana-keygen` import, only in a build with the `solana`
switch, the window refusing a Solana context otherwise, or Sui's `suiprivkey1…`, Bech32 of `0x00 ‖ seed`, the form Sui
wallets and the `sui` CLI import, only with the `sui` switch, likewise) on a "Show key" / "Hide key" toggle, selectable while shown and
hidden again on window blur, a hidden tab and pagehide; "Copy key" writes it with `navigator.clipboard.writeText` in the
click, shown or not, and says how to copy by hand when the Clipboard API is missing or refuses (no `execCommand`
fallback). Both act only on real gestures. The window tries to blank the clipboard (an empty `writeText`, never a read)
60 s after the last copy, at the erase and at pagehide, only while it has focus: Chromium allows that, Firefox and Safari
likely refuse it without a gesture (D268). The key is erased 5 min after it is derived, or earlier when the
vault session ends: the context carries `sessionExpiresAtMs`, and the vault's `cancelExport` posts
`hana:export-end` on logout, revoke, expiry, a newer login or its 15 min job limit; the window also ends if its vault
frame goes away (D111). The vault's PRK is never used for export. The `auth_time` freshness
check is off (Google returns no `auth_time`, D27; `maxAuthAgeMs`, `packages/core/src/id-token.ts`). Encodings:
`packages/core/src/export.ts`. The export window takes its context only from the vault frame that opened it (its
`opener`, origin `vaultOrigin`), and the vault opens it only from its own launcher's click, so a partner page can't
start an export on its own. Its `/v1/login` is relayer-paid and limited to 3 per hour per user path per app
(`apps/api/src/login.ts`, D59). D430: Continue, Show key and Copy key are behind the approval popup's guard
(`ApproveGuard`), a shown key hides again 60 s after Show, the first and confirm screens carry the plain warning, and
the login body names the chain (`exportChain`; a NEAR export sends none, since the API takes `stellar` or `evm` there,
so its event has no chain, D724; a Solana export sends `solana` only to an API whose `GET /v1/app` lists it in
`walletChains`, D1099, migration 0052 letting the row name it; a Sui export `sui` the same way, migration 0053); when that login succeeds the API records a `key_exported` row in
`user_events` (the account's internal id, the app, the chain, the time), which the admin's Users detail and Support ID
lookup show; kept 24 months and erased with the user's other records (D433).

**A wallet a passkey opened** (passkey-spec.md piece 6 "Key export"; D1041; built, unreachable in every env: no build
has a passkey domain). The vault starts the export for a session whose path is a passkey's own
(`{scope}#passkey#{sub}#0`) only in a build with a passkey domain and for an SDK of 0.8.0 or later
(`exportPasskeySub`), and its `hana:export-context` then carries one more public value, `passkeySub` (the path's 64
hex characters); every other wallet's context is the message it was. With `passkeySub` the window's fresh sign-in is
that passkey, asked in the export window itself (no child window, no relay; `/export` is on the passkey domain and
its `Permissions-Policy` allows WebAuthn):

1. On the context: the build's passkey domain must be the auth origin's own host (else the export stops), the browser
   must have WebAuthn (else W23), and the next prompt's session key is made ahead of the click (`armSessionKey`).
2. On the click ("Sign in again to continue", under "Confirm with your passkey first."): `navigator.credentials.get`
   at once, user verification required, no credential named. The challenge is the window's own
   (`passkey-device.ts` `signInChallenge`): the hash of this export session's commitment (its session key, end, salt,
   `max_uses` 1) for the audience `passkey:<scope>`, with the proof's end (10 minutes, never past the session). The
   screen says "Signing in", "Use your passkey."; the passkey settings are read on both providers meanwhile.
3. The answer is checked by the vault's own check (`vault/passkey.ts` `checkPasskeyAnswer`, as a sign-in's): the
   settings, the record and the identity on both NEAR providers, the proof built and verified from the window's
   claims. Not ready: W20. Any doubt: W22 with its code. A removal in force: the sign-in window's screen ("Passkey
   removed on <date>" or "This passkey no longer works here", the "move your money" line), nothing sent. A removal
   waiting: the D1017 notice with **Continue**, then on (stopped as removed if it took force meanwhile, or is within
   `PASSKEY_REMOVAL_MARGIN_MS`); the key then held is erased at the removal's time at the latest, and the export
   stops as removed. Another passkey's removal is never shown: it is the wrong passkey ("Wrong passkey."). A closed sheet: back to the first screen, nothing sent, a new session key.
4. The proof is used only when its `sub` is the context's `passkeySub` (another passkey's proof sends nothing: "Wrong passkey."). Then
   `POST /v1/login` with the proof as `jwt`, the session key signing the passkey CKD payload (`passkeyCkdPayload`),
   `exportChain` as for Google, and the path `{scope}#passkey#{sub}#0`.
5. From the MPC's answer on, the same code as for Google and email (`chainKeyFrom`, `holdKey`): the pairing check
   for that path, the address the same as the vault's, the three steps, the guard, the erase.

Not built: a backup's export of a passkey wallet (no such session exists before piece 6-4). Tests:
`packages/web/test/auth/export-page-passkey.test.ts`, the "key export for a passkey's wallet" tests in
`packages/web/test/vault/passkey-signin.test.ts`, `packages/core/test/protocol.test.ts` (`passkeySub`), and
`apps/e2e/tests/passkey-export.spec.ts` (Chromium, the CDP authenticator; the vault's side, the API and the chain
played by the spec, the login body judged by the core verifier).

### Passkey proofs: core module (D964, D966; built, not used by any sign-in flow)

Piece 4 of `passkey-spec.md`'s build plan. **No sign-in flow uses it yet:** the contract has no `passkey` provider, no
page makes a proof, and no Google or email path changes. One caller exists, switched off: the API verifies a passkey
proof at `POST /v1/login` with it when its `PASSKEYS` var is `"on"`, which only sandbox-dev's manifest sets (D972, D1068; `api.md`
"`POST /v1/login`", `security.md` "Passkey proofs at the API"). The module is not in the root entry of
`@hana-id/core` and is left out of its published build (`packages/core/tsconfig.build.json` excludes it); inside the
repository it is `@hana-id/core/passkey`, straight from source (a test checks all three, and that nothing else in
`src/` imports it). `packages/core/src/passkey/` (pure, no network, **no WebCrypto**: ES256 is
verified with `@noble/curves` and RS256 by the contract's own steps, so Node, Workers and every browser engine give one
answer; WebCrypto is only a second opinion in the tests):

| File | What |
|---|---|
| `key.ts` | The identity rule: `sub` = lowercase hex of SHA-256(`"hana-id/passkey-sub/v1"` ‖ alg ‖ key), 64 characters; alg `0x01` ES256, `0x02` RS256. A key has one byte form and any other is refused, never normalised: ES256 is the 33-byte compressed point (`0x02` or `0x03` ‖ X) with X below the field prime and on the curve (checked with the module's own arithmetic); RS256 is `u32le(256)` ‖ n ‖ `u32le(3)` ‖ `01 00 01` (267 bytes) with n's top bit set and n odd. `passkeyKeyFromSpki` reads the public key a browser returns at creation, in its one DER form only |
| `challenge.ts` | What the passkey signs: the ordinary challenge SHA-256(`"hana-id/passkey/v1"` ‖ borsh(aud) ‖ `expires_at_ms` u64le ‖ nonce ‖ reserved) and the registering one (`"hana-id/passkey-register/v1"` ‖ the same ‖ cred ‖ alg ‖ key); `cred` = SHA-256(credential id); a sign-in's nonce is the SHA-256 the session nonce already is (`sessionNoncePreimage`, unchanged). What the session key signs: `passkeyCkdPayload` (`"hana-id-ckd-passkey-v1:"` ‖ SHA-256(proof text) ‖ link byte ‖ [SHA-256(backup token)] ‖ pk1 ‖ `:` ‖ pk2) and `passkeyCreateProofPayload` |
| `proof.ts` | The proof: `passkey:` + base64url (no padding) of one borsh structure, at most 4,096 bytes as UTF-8 (the contract's count; an accepted text is all ASCII, one byte a character): version `1` ‖ form (`0` registering, `1` ordinary) ‖ [registering: alg ‖ key] ‖ cred (32) ‖ [ordinary: key id (32)] ‖ reserved (32) ‖ aud ‖ `expires_at_ms` ‖ nonce (32) ‖ authenticator data (37 to 512 bytes) ‖ client data (at most 1,024) ‖ signature (64 or 256). Read strictly: one spelling of the text and of the bytes, nothing left over. Each length is checked against its limit before its bytes are read. The exact bytes are in `passkey-spec.md` "The proof's byte form", written from this module after its review |
| `client-data.ts` | The browser's statement (`clientDataJSON`), read by its own small JSON scanner whose grammar is written at the top of the file for the contract to match: strict UTF-8, one object, at most 8 levels, each of `type`, `challenge`, `origin`, `crossOrigin`, `topOrigin` at most once; then `type` is `webauthn.get`, the challenge is the expected one, the origin is on the allowed list, `crossOrigin` is absent or `false`, `topOrigin` is absent |
| `auth-data.ts` | The authenticator's statement: the first 32 bytes are SHA-256 of a passkey domain paired with that origin; "user present" and "user verified" both set; "backed up" only with "can be backed up". The sign counter and everything after byte 37 are not read |
| `signature.ts` | ES256 as `r ‖ s` with s in the lower half only (`es256DerToRaw` converts an authenticator's strict DER and takes the lower twin), RS256 as exactly 256 bytes; both verified over authenticator data ‖ SHA-256(client data) without WebCrypto: ES256 by `@noble/curves` (low-S on, the hash made here, the point decompressed by `key.ts`), RS256 as the contract's `verify_rs256` does it (the signature below the modulus, raised to 65537 with BigInt, compared with the one expected padded block; about 0.1 to 0.3 ms on Node, ES256 about 1.3 ms). `recoverEs256Keys` lists the 2 (rarely 4) keys an ES256 signature verifies under, for a new device to look its record up; none is trusted as the key |
| `verify.ts` | `verifyPasskeyProof`: the contract's checks 1 to 8 (form; the key, from the proof when registering and from the on-chain record under (cred, key id) otherwise; claims, with now < end ≤ now + 1 hour and reserved all zero; the expected challenge by form; the two statements; the signature; the identity). One difference in order: an ordinary proof's record is read after the claims and both statements, just before the signature, so a proof that is expired or made for another challenge or address costs no read of the chain. A proof with one fault is refused for the same reason as in the contract; one with several may be refused for another of them. `verifyPasskeyProofFor` adds the caller's audience and nonce |
| `build.ts`, `errors.ts` | `buildRegisteringProof` and `buildOrdinaryProof` from a WebAuthn answer; `PasskeyError` with a fixed code and message per refusal, never a value from the proof |

Tests (`packages/core/test/passkey-*.test.ts`): `vectors/passkey-v1.json` (the identity rule: accepted and refused
key forms, the challenges) is pinned by SHA-256 and fails with "address-changing edit" on any change;
`vectors/passkey-proof-v1.json` holds accepted proofs and refused ones with one fault each and the refusal expected.
Both are written by `scripts/gen-passkey-vectors.mjs` with `node:crypto` and its own encoders and signers (no part of
`src/`, no private key in the files), for the contract's tests to read unchanged. `vectors/wycheproof/` holds Project
Wycheproof's P-256 and RSA signature cases (Apache-2.0, trimmed by `scripts/gen-passkey-wycheproof.mjs`; `LICENSING.md`).
`passkey-fuzz.test.ts` is seeded: every prefix, extension and single-bit change of a valid proof is refused, no parser
throws on random input, and the JSON scanner accepts nothing `JSON.parse` refuses and refuses anything over 1,024 bytes
for its size (`PASSKEY_FUZZ_ROUNDS` for a longer run; 30 and 50 times the default were run on 2026-12-04). Not built here: the contract's side, the vault, the pages, the rest of the API's piece and the SDK (the spec's other pieces), the
`passkey` value of the provider type, and the proof-of-removal and sign-up backup nonces.
*(2026-12-09: the contract's verifier is built, next section. `errors.ts`'s text for `aud_invalid` changed with it,
to "The passkey proof has an invalid aud", so that no passkey refusal contains a text the contract already has.
`test/passkey-diff.ts` and `vectors/passkey-diff-v1.json` are the TypeScript half of the differential test described
there.)*

### Passkey proofs: the contract's verifier (D964, D966; piece 2; reached by one funnel since piece 3)

Piece 2 of `passkey-spec.md`'s build plan: `contracts/hana-signer/src/webauthn.rs`. Since piece 3 (2026-12-09, not
deployed) **one function reaches it**: `HanaSigner::verify_passkey` in `passkeys.rs`, called only from
`verify_session_proof`, which is called only where a session is opened (a unit test fails if any other file names
`webauthn::verify`). [Passkeys in the contract](#passkeys-in-the-contract-layout-v6-d998-piece-3-on-sandbox-dev-since-2026-12-14-switched-off)
is what stands around it. ADDRESS IMPACT of the verifier: none for any existing wallet.

The module is pure: no state, no storage, no promise, no log. Its only host calls are `sha256` and `p256_verify`;
RS256 goes through the contract's existing `oidc::verify_rs256`. One entry point:

```rust
webauthn::verify(text, now_ms, origins: &[(rp_id, origin)], record: FnOnce(&cred, &key_id) -> Option<PasskeyKey>)
    -> Result<Verified, Refusal>
```

| Part | What |
|---|---|
| The proof's text | `passkey:` + base64url without padding of the one borsh structure of `passkey-spec.md` "The proof's byte form", at most 4,096 bytes. Read by hand, field by field: each length is checked against its bound before its bytes are read, nothing may be left over, and the text must re-encode to itself |
| The key and the identity rule | `PasskeyKey { alg, key }`, `key_problem`, `id()` and `sub()`: the same byte forms and the same `sub` as `packages/core/src/passkey/key.ts`. "On the curve" is checked with the big-number crate already linked (`x³ − 3x + b` is a square mod p) |
| The signature's form | ES256: 64 bytes, `r` and `s` from 1 to the order less 1, `s` at most half the order, checked before the host call (the host accepts both twins). RS256: 256 bytes |
| The challenge | `challenge(&proof)`: the ordinary or the registering form by the proof's own form, as the TypeScript `challenge.ts` |
| The browser's statement | Its own scanner, written to the grammar at the top of `client-data.ts`: no JSON library, no number is converted, at most 8 levels, each of the five known fields at most once and compared after escapes are decoded |
| The authenticator's statement | The passkey domain's hash paired with the address the browser's statement named; "user present" and "user verified" set; "backed up" only with "can be backed up"; the counter and everything after byte 37 not read |
| `Verified` | `registering`, `aud`, `sub` (from the key the signature verified under), `nonce`, `expires_at_ms`, the key, `key_id`, `cred`, the passkey domain and address named, the two backup flags. `aud`, `sub` and `nonce_text()` with the provider `passkey` are a verified token's four fields |
| `Refusal` | 38 refusals, each with the code of the shared vectors (`code()`) and the contract's text (`message()`, word for word the TypeScript message). The module never panics: piece 3's funnel panics with the text |

**The order of the checks** is the spec's: the text and the structure; the key (a registering proof's own, or the
record for an ordinary one, which must hash to the `key_id` asked for and have the identity rule's byte form) and the
signature's form; the claims; the challenge; the browser's statement; the authenticator's; the signature; the
identity. The TypeScript verifier reads the record later, so for an input with several faults the two may name
different ones (`passkey-spec.md` "Notes from the build of piece 2" lists the known cases: two of order, its items
1 and 2; item 3, the text limit counted in bytes on one side and UTF-16 units on the other, ended on 2026-12-09 when
the TypeScript side began counting bytes; and item 4, which is one fault named differently: a record whose ES256 key is on no point of the curve, which the contract's own
storage cannot hold, is `record_mismatch` to the TypeScript verifier and `signature_invalid` to the contract).

**Tests** (`src/tests/webauthn/`, 61 tests in `cargo test`):

- `identity.rs`, `proofs.rs`: the shared vectors, read from `packages/core/test/vectors/` unchanged and pinned by the
  same SHA-256 as the TypeScript side, so there is one copy: the identity rule and both challenge forms
  (`passkey-v1.json`), 38 accepted and 225 refused proofs with the exact refusal (`passkey-proof-v1.json`); every
  boundary of every length and of the claims; the key and id swaps; what a lying record reader can and cannot do.
- `signatures.rs`: Project Wycheproof's P-256 and RSA cases (the files under `vectors/wycheproof/`), the lower-half
  rule against the host's wider one, every value of the flags byte.
- `client_data.rs`: the scanner against tables, against a generator that knows each document's verdict by
  construction, and against `serde_json` (it accepts nothing `serde_json` refuses).
- `properties.rs`: seeded: every prefix and extension of a proof and every single-bit change is refused; nothing
  panics on any input. `PASSKEY_FUZZ_ROUNDS` multiplies the rounds.
- `differential.rs`: the fixed corpus `vectors/passkey-diff-v1.json` (1,200 inputs, each with the TypeScript
  verifier's verdict, written by the seeded generator `packages/core/test/passkey-diff.ts` and held current by
  `passkey-diff.test.ts`): accept or refuse must agree on every input, and the refusal's name outside three listed
  differences. **A longer run** (`pnpm verify --full` runs it since 2026-12-09, as its step `passkey-diff`: 40,000
  inputs under seed 1, about 70 seconds; by hand, with any count and seed):
  `PASSKEY_DIFF_OUT=/tmp/corpus.json PASSKEY_DIFF_CASES=40000 PASSKEY_DIFF_SEED=7 corepack pnpm --filter @hana-id/core exec vitest run test/passkey-diff.test.ts`,
  then `PASSKEY_DIFF_CORPUS=/tmp/corpus.json cargo test --locked webauthn::differential` in `contracts/hana-signer`
  (40,000 inputs agreed on 2026-12-09: 10,614 accepted by both, 428 named differently for the order of checks, 175
  for the record on no point of the curve).
- `guards.rs`: the codes and texts equal `errors.ts`'s; no passkey text is, contains or is inside another text of the
  contract's source; the module has no panic and no `unsafe`; one funnel reaches the verifier and the module holds
  no state.

**In the sandbox** (`contracts/integration-tests/tests/webauthn.rs`, the real host functions): written when no
method of hana-signer reached the module, the tests deploy the test-only crate `contracts/webauthn-probe`, which compiles
hana-signer's `webauthn.rs` and `oidc.rs` themselves (by path, not a copy) with the same toolchain, SDK and release
profile, behind plain methods with no state. They check what the host's `p256_verify` does with each kind of input
(`passkey-spec.md` "To confirm" 1), Wycheproof and every shared proof and corpus input on the wasm, and the gas of a
verification against a budget (`contract-interface.md` "Gas of a passkey verification"). The probe is never deployed
outside a sandbox; its `Cargo.lock` is in the advisory check's list. Whole sign-ins on a real node are in
`tests/passkeys.rs` (below).

### Passkeys in the contract (layout v6, D998; piece 3; on sandbox-dev since 2026-12-14, switched off)

Piece 3 of `passkey-spec.md`'s build plan, in part (2026-12-09, D1001 to D1004): the contract accepts a passkey
proof where a session is opened. Not built in piece 3: links with a passkey party, the sign-up backup, removing a
passkey (`passkey-spec.md` "Notes from the build of piece 3"; removal and a passkey root's links came with v7, the
sign-up backup on 2026-12-11, both below). Nothing uses it: no env has the contract, and the API's
`PASSKEYS` switch is set only by sandbox-dev's manifest (D1068), whose switch-on is still to do. The reference is `contract-interface.md` "Passkeys (v6)".

**The flow of one passkey sign-in** (`create_session_and_derive`, or `create_session` then `derive_key`):

1. `open_session` makes the session's own checks (not paused, the session key, the salt, the expiry within 7 days,
   `max_uses`, `key_index`, the session key not in use). With a passkey proof a `link_jwt` is only ever the backup
   chosen at sign-up (`signup_link`, [below](#the-backup-chosen-at-sign-up-in-the-contract-d1030-on-sandbox-dev-since-2026-12-14-unreachable)),
   and `link_immediate` is refused.
2. `verify_session_proof`: a text that starts `passkey:` goes to `verify_passkey`; anything else to `verify_token`
   as before. `verify_passkey` calls `webauthn::verify` with the block time, the pairs of passkey domain and web
   address in force (`passkey_origins_at`) and a reader of the `passkeys` map, and panics with exactly the
   refusal's text. The result becomes a token's four fields: provider `passkey`, the proof's `aud`, `sub` = the hex
   fingerprint of the key the signature verified under, and the nonce.
3. `record_passkey`: a registering proof's key is stored under `(cred, key_id)` if nothing is there (an RS256 key
   also joins the list under its `cred`). Never overwritten, never deleted.
4. From here the code is the token's: the registry resolves `("passkey", aud)` to a scope (or the exit client), the
   nonce must be the session's, the account is settled, the path is `{scope_id}#passkey#{sub}#{key_index}`. Two
   passkey rules more: through the exit client a passkey opens only a scope where it already reaches a wallet, and
   the caller is charged for the record and the wallet mark (sponsors pay nothing).
5. The caller checks the session key's signature over a payload that holds SHA-256 of the proof's whole text, so a
   copied proof is useless without the session key.

**State (v6):** `passkey_origins`, `pending_passkey_origins` (additions waiting `governance_delay_ms`), `passkeys`
(`(cred, key_id)` → `{alg, key}`), `rsa_passkey_counts` and `rsa_passkey_list`. `migrate` adds them empty to a v5
state and refuses a state that already uses the provider name `passkey`.

**Where the name `passkey` is closed:** `set_issuer`, the token check, the self-issued issuer (only `email`), the
shared clients and console audiences, and `migrate`. A passkey client is `passkey:<scope_id>` and nothing else; a
passkey exit client is `hana-home` and nothing else. So the provider segment `passkey` of a path can only come from
a verified passkey proof, and a token identity's path can never equal a passkey identity's.

**The longest session is 7 days** (D999) for every sign-in method, in the same layout. The API still asks for at
most 24 hours less a minute (`apps/api/src/validate.ts`) unless the env's manifest turns longer sessions on
(`longSessions.enabled` → the var `LONG_SESSIONS`, D1008, on in sandbox-dev since D1074: then 7 days less a minute,
and an app's session length up to 7 days less 10 minutes); the order of deploys is in `operations.md` "Longer sessions (up to 7 days): the switch
and the order".

**Tests:** `src/tests/email/passkeys.rs` (41 unit tests: the shared vectors through the real methods, every refusal
text, the payload bytes against the TypeScript vectors, the address list, the record, charges, the registry, the
exit rule, the 7-day cap, `migrate` v5 → v6 with its bytes) and
`contracts/integration-tests/tests/passkeys.rs` (5 sandbox tests on a real node: sign-up and sign-in with ES256 and
RS256, replay, each refusal leaving no state, who pays, Home, the 7-day cap, the v5 → v6 upgrade of a deployment in
use and its refusal, gas, storage and size against budgets). A by-hand mutation pass over the new code is recorded
in D1001. The API's side: `apps/api/src/passkey/verifier-panics.ts` is generated from the contract's
`Refusal::message` and a test fails when it is stale (D1003).

### Removing a passkey in the contract (layout v7, D1013; on sandbox-dev since 2026-12-14, unreachable)

The contract part of the removal piece (`passkey-spec.md` "Removing a passkey: the design of its own piece", D1005),
built 2026-12-10 on branch `feat/passkey-removal-contract`, with the smallest change that lets a passkey wallet have
a backup (option A, the Tech Lead, 2026-12-10). Nothing uses it: sandbox-dev's contract has it since 2026-12-14
(v5 → v7, `operations.md` "What sandbox-dev runs"), but no passkey wallet exists before its switch-on (`operations.md` "Switching passkeys on (sandbox-dev)"; the manifest's block since D1068).
The reference is `contract-interface.md` "Removing a passkey (v7)".
**No path and no key derivation changes.**

**How a passkey wallet gets a backup.** `link_identity`, `cancel_link` and `unlink_identity` take, as the proof of
the sign-in that acts on its own account, a token or an ordinary passkey proof (`passkeys.rs`
`verify_account_proof`, which `retire.rs` uses too). The nonce is the same `link_account` or `link_change` nonce a
token carries; a passkey carries its 32 bytes. The new identity of a link is still a token (email or Google), so a
passkey wallet's backup is added after sign-up through these methods, with the link wait, or chosen in the sign-up
itself (`signup_link`, the next section), active at once. A passkey as the new identity of a link is the
links piece.

**The flow of a removal** (`src/retire.rs`):

1. `retire_root(scope_id, jwt, epoch, salt)`: the root passkey or an active member proves the `link_change` nonce
   with the action `retire-root`, the root's key and its own key. The contract checks the root is a passkey, the
   actor is the root or an active member, the epoch, that no removal waits or is in force and that the account has
   an active member, then stores `{requested_by, requested_at_ms, effective_at_ms, in_force_at_ms: 0}` under the
   root's key (`retired`), bumps the epoch and emits `root_retiring`.
2. While it waits, either side cancels with `cancel_retire_root` (action `cancel-retire-root`), and the passkey
   signs in as before. Leaving the account without an active member (`unlink_identity`, `cancel_link`) voids it.
3. At `max(effective_at_ms, changes_unlock_floor_ms)`, with an active member in the account, it is in force. This
   is a function of the block time that every reader computes the same way (`removal_at`); no call is needed and no
   epoch moves. The first successful call that touches the account afterwards stores the moment
   (`note_removal`, event `root_retired`) and marks every member active at that moment active for good
   (`settle_backups`; a member's leaving under a removal in force does the same), so a later unpause cannot send
   the wallet's only sign-ins back to waiting.
4. From then on `open_session` refuses the passkey (through the app's client and through Passport Home), the link
   methods refuse it as an actor, `use_session` and `record_wallet_fingerprints` refuse a session on the wallet's
   path opened before that moment (`session_cut_off`), and the oldest active member holds the root's power to
   unlink (`acting_root`). The backups open the same path as before: the path is built from the account's stored
   root, which never changes.
5. **The API's vault shares follow it (D1162 part A; not merged, not deployed).** The request ends every share of
   the wallet at once (`revokeAccountShares`), but a device signed in during the wait holds a share whose session the
   contract cuts off at step 3, and no call reaches the API then. So the API writes the due time the contract gave
   back (`retire_root`'s answer) to D1 (`passkey_removals`, migration 0059, one row per wallet), and the minute's cron
   (`apps/api/src/removal-cutoff.ts`, a backlog job of D1141's budget on the late outcomes' minutes but :05, at most 2
   rows a run) reads `get_account` at `final` once it is due. In force: the shares the contract cuts off end
   (`revokeAccountShares(…, openedBefore)`: `session_opened_at` before the moment, or with no open time `created_at`
   before it plus 7 days 2 minutes, `vault/floor-sql.ts` `cutOffSql`), so the device's next unlock is
   `410 share_revoked`; a backup's sign-in after it keeps its share. Waiting: read again at the chain's time. No
   removal (cancelled or voided): the row closes, nothing ends. No answer: read again a minute on. Unlinks and calls
   sent straight to the contract are not covered by it (part B, the background check after an unlock).

**The second cutoff.** `unlink_identity` writes the block time under the root's key (`wallet_sessions_from`), and
`session_cut_off` refuses a session on that path opened before it. Until v7 an unlinked member's open sessions kept
deriving until they ended. The contract can't tell whose sign-in opened a session, so the cutoff ends every session
on the wallet's path opened before the unlink; the others sign in again.

**State and migration.** Two maps and one setting with its waiting value, appended to the root struct (19 bytes);
`migrate` reads v6, or v5, v4, v3 through the v6 step. Nothing stored before is read, moved or rewritten.

**What is not built:** the API's routes and its handling of the two new refusals a signed-in user can meet (`This
sign-in was removed from its wallet`, `This session was opened before a sign-in was removed, sign in again`), the
relayer's method list for the two new calls, the notices, the pages and their wording (D1005 sections 4 to 9).
`apps/api/src/passkey/signer-panics.ts` (generated) lists the new texts, so none of them is ever counted as a
passkey verifier mismatch.

**Tests:** `src/tests/email/passkeys/retire.rs` and `retire/more.rs` (25 unit tests), three sandbox tests in
`contracts/integration-tests/tests/passkeys.rs`, the shared vectors
`packages/core/test/vectors/passkey-removal-v1.json` (D1013 lists what each covers).

### The backup chosen at sign-up in the contract (D1030; on sandbox-dev since 2026-12-14, unreachable)

The contract part of PR L of `passkey-spec.md`'s piece 6 design (D966 decision 6; the Tech Lead approved building it
on 2026-12-11). Code: `links.rs` (`signup_link`, `signup_backup_preimage`) and `sessions.rs` (`open_session` sends a
passkey login's `link_jwt` there, never to `auto_link`). **No new public method, no layout change** (v7), no path or
key derivation change; it reaches an env only with a governed upgrade (sandbox-dev's, 2026-12-14, carried it). Nothing calls it yet: the API refuses a
`linkJwt` with a passkey proof, and no page offers the step. The reference is `contract-interface.md` "The backup
chosen at sign-up".

**The flow.** The window's sign-up gets the backup's token (Google, or an email code) for the nonce
`SHA-256("hana-id/signup-backup/v1" ‖ borsh(signer) ‖ borsh(scope_id) ‖ sha256(session nonce preimage) ‖
passkey_ik)` (`passkey_ik` = the passkey's identity key in the scope; built by `signupBackupNonce` in
`packages/core/src/links.ts`), then the passkey signs the sign-up as usual, and the vault sends
`create_session_and_derive(jwt = the passkey proof, …, link_jwt = the backup's token)` with the session key's
signature over the passkey CKD payload with the link byte 1 and the token's hash. In that one receipt the contract:

1. refuses `link_immediate` (`A sign-up backup takes no link_immediate`: the payload has no mode byte), then makes
   the session's own checks;
2. verifies the passkey proof, records a registering proof's key, resolves the app and checks the session nonce,
   exactly as for any passkey sign-in; an exit session (Passport Home) carries no link;
3. `signup_link`: the passkey has no wallet, no link and no account in the scope (`A sign-up backup needs a new
   wallet`); the token is a token of a client of the scope, with the nonce above (`Link token nonce doesn't
   match`); the backup has no wallet and is in no account (`Sign-in method already has a wallet`, `Sign-in method is
   already linked`); then the backup joins the passkey's new account, active now (`identity_linked`, `auto: false`);
4. opens the session on the passkey's own path and derives it (counter 1), which writes the wallet mark: the wallet
   is made in the same receipt that gave it the backup, so no later call can take this path to skip the link wait.

A direct caller pays for the account and the member's record too; sponsors (the API's relayer) pay nothing.

**Tests:** `src/tests/email/passkeys/signup.rs` (15 unit tests: every rule and refusal, the attacks the design names,
removal and `acting_root` after a sign-up backup, who pays, the shared vectors, and a seeded random walk that holds
"active at once only in the call that made the wallet"), one sandbox test in
`contracts/integration-tests/tests/passkeys.rs` (ES256 and RS256 sign-ups with a Google backup on a real node, gas
against budgets), `packages/core/test/passkey-signup-backup.test.ts` with the vectors
`packages/core/test/vectors/passkey-signup-backup-v1.json`. **Not built:** the API's `linkJwt` on a passkey login,
the email issuer's code purpose and mail, the window's step (PR L's later part and piece 6's 6-4).

### `passkey` as a sign-in method (passkey-spec.md piece 6, P5-a; built, in sandbox-dev's manifest since D1068)

What the pages' passkey sign-in (piece 6) needs from the protocol, the API and the manifest. **Nothing changes for
any user or partner** until every switch below is on, and with any one off every answer and message is today's.
sandbox-dev's manifest has the switch since D1068; its apps' `login_methods` and the scopes' passkey clients are
still to set (`operations.md` "Switching passkeys on (sandbox-dev)").

- **The protocol** (`packages/core/src/protocol.ts`): `LOGIN_METHODS` is `google`, `email`, `passkey`.
  `AccountMethod.provider` and `LinkChange.provider` (`hana.account()`, `linkChanged`, `hana_linkAccount`'s answer)
  take `passkey` in an SDK built from this code; SDK 0.7.0 and earlier refuse a whole answer naming it, so a vault may
  name a passkey there only to an SDK of 0.8.0 or later (`PASSKEY_SDK_MIN`, piece 6's gate: the vault names one
  only as the root of a passkey wallet, which only such an SDK's page can hold, below; it reports a wallet's members
  as Google or email only). What may be asked for by name stays `TOKEN_LOGIN_METHODS` (`google`, `email`):
  `hana_login`'s `method`, `hana_linkAccount`, the window's `method` and its link task, and `hana.login()` /
  `hana.linkAccount()` in the SDK refuse `passkey` (`-32602`). The window's offered `methods` take `passkey` (last,
  beside a token method) only with `passkeyExpiresAtMs` and the follow-up key (piece 6-1, below).
- **`GET /v1/app`** (`apps/api/src/handlers.ts`) lists `passkey` last only with the API's `PASSKEYS` var `"on"`,
  `passkey` in the app's `login_methods` (migration 0048: `'google,passkey'`, `'google,email,passkey'`), the scope's
  `("passkey", "passkey:<scope_id>")` client in force and Google available; it never makes an app available on its
  own, and with any of these missing the answer is today's, its 409s included. `isAppConfig` takes such a list (beside
  Google, last). The vault offers the sign-in window a passkey only behind piece 6-1's locks (below); the export
  window passes nothing about it on. The console shows and sets `login_methods`' Google and email part only and keeps
  a `passkey` in it.
- **`POST /v1/login`** (`apps/api/src/login.ts`) takes a passkey proof only for an app whose `login_methods` names
  `passkey` (`403 login_method_disabled`; D1 unreadable `503 config_unavailable`), read before the app's stop, the
  address block and any chain read, as an email token needs `email` there. The scope's passkey client in force is not
  enough: in a shared scope it may be there for another app. Removing a passkey (`retire.ts`) is not gated on it, as
  removing email is not. With `PASSKEYS` off nothing is read and the answer is today's.
- **The manifest's switch** (`passkey: { rpId }`, testnet only, `rpId` exactly `host(authOrigin)`, and `rpcFallback`
  required beside it since piece 6-1: the vault refuses every passkey with one NEAR provider; `emailIssuer` too since
  D1062: a backup's notice needs the issuer, and without it the backup is refused): `gen-wrangler` writes
  `PASSKEYS = "on"` and `gen-envs` puts `HanaEnv.passkey = { rpId }` in the pages' build, which the vault's passkey
  sign-in reads (below). Only sandbox-dev's manifest has it (D1068; a test holds it so).

**Address impact: none.** No path, key or derivation input changes.

### A passkey relay's late outcome (D972 T8, D1097; migration 0051; built, unreachable in every env)

Every passkey relay (`/v1/login`, Home's derive, the link and removal routes) is recorded wherever its answer is
heard, so a refusal is never lost because nobody was waiting (`security.md` "Slots nobody settles").

1. The route takes its open-relay slot and passes the relayer a **ticket** with the relay's deadline
   (`passkey/relay.ts` `lateTicket`, `relayer-pool.ts` `opts.late`): the app (null for Home), the request id and
   endpoint, the proof's passkey domain and web address and whether they were in force, and the slot's lease (its id
   and the two rate limiter objects' Durable Object ids). No proof, token, key, `sub` or IP address.
2. The relayer object (`RelayerKey.relay`, 7th argument) writes one `passkey_late_outcomes` row in D1 for a relay that
   ended in a failure naming a transaction that may have run (a refusal, the deadline's `timeout` after the send, an
   unread outcome), before it answers, at most 3 s (`passkey/late-queue.ts`). It judges nothing. Successes, and
   failures that never ran, write nothing; no other caller passes a ticket.
3. The request's own wait, when it hears a refusal, takes the row (`claimOnTime`: `pending` to `on_time`) and records
   it as before (`settledPasskeyRelayRecorded`).
4. The API's minute cron (`passkey/late.ts` `settleLatePasskeyOutcomes`; every minute but the issuer-key and billing
   minutes, D1141) takes the rows still `pending` a minute after their write, one after another within a budget of 20 outbound calls a run (or one row's worst case, 21 with four RPC
   endpoints): one read of each transaction's
   outcome from the chain (no polling; the row holds no refusal text), then judged as the request would have, the row
   taken (`recorded` or `no_verdict`) and recorded, with `late: true` in the event and the log line; on a mismatch the
   address's slot is held for an hour. It never gives a slot back (leases end by themselves). An outcome not known
   yet, or a second look that could not read the address list, waits for the next run; a transaction unknown with
   the key's nonce past it in two runs is dropped (no verdict); after 24 h a row is given up
   (`passkey_late_outcome_unread`). Rows are deleted 7 days after their write (hourly).

One conditional UPDATE decides who takes a row, so each refusal is recorded once. **Address impact: none.**

### The vault's passkey sign-in (passkey-spec.md piece 6, PR 6-1, D1033; built, unreachable in every env)

What the vault does with a passkey's answer (`packages/web/src/vault/passkey.ts`, `login.ts` `passkeyLogin`). **No
user or partner reaches it:** only sandbox-dev's manifest has the switch (D1068), and no app there offers a passkey before the last step of `operations.md` "Switching passkeys on (sandbox-dev)" (SDK 0.8.0, which a passkey needs, is prepared on `release/sdk-0.8.0`, D1050). The window's side is
the next section (piece 6-2). The vault never calls WebAuthn.

- **The gate** (`passkeyOffered`): the env's build has `HanaEnv.passkey` whose `rpId` is the auth origin's exact host,
  `GET /v1/app` lists `passkey`, the page's hello names an SDK of `PASSKEY_SDK_MIN` (0.8.0) or later, and the page did
  not ask for another method by name (`hana.login({method: 'passkey'})`, piece 6-3, adds `method: 'passkey'` to
  auth-params; with a lock shut it is refused `login_method_unavailable`). Then auth-params carry `methods` with `passkey` last, `passkeyExpiresAtMs` (the
  server-corrected clock + `PASSKEY_PROOF_TTL_MS`, 10 min) and the follow-up key. Otherwise the message is today's,
  and a relayed `{passkey}` answer is refused `token_invalid`. The `passkey` progress stage (the device's sheet is up)
  reaches the partner's page only from such a sign-in and only for such an SDK. A Google sign-in in a login whose
  channel only the passkey needed (no email, no record) drops the channel when the token arrives: the window keeps no
  follow-up mode for it either, so Google's request and the vault's messages are today's.
- **The answer** (`RelayPasskeyAnswer`, core `relay.ts`): the window relays the device's answer as the browser gave
  it (`form`, credential id, the two statements, the signature; a registering answer adds the key it read at
  creation), under the relay key. It carries no claim: the vault builds the proof itself (`buildOrdinaryProof`,
  `buildRegisteringProof`) from its own audience `passkey:<scope_id>`, the end time it sent and the session nonce, so
  a challenge built from anything else fails the check.
- **The settings, on both providers** (`readPasskeySettings`, started when the window says `passkey`, read once more
  if that read failed): `get_passkey_config`'s pairs, plus each waiting addition 60 s after its time (the API's
  margin), and `scope_for_client("passkey", "passkey:<scope_id>")` naming this scope. Both providers must answer and
  agree; an env with one provider refuses every passkey.
- **A failed read is made once more** (`retryAfterPause`, `path-check.ts`; 2026-12-15, after a sandbox-dev sign-in
  said "Journear couldn't check your passkey" when one provider's per-IP limit answered a burst of reads with HTTP
  429): every view of the check (the settings, each record, the identity, the RSA list, and the account reads of a
  waiting removal's offer) that FAILS (a network error, an HTTP error such as 429 or 5xx, an error answer) is asked
  again on the same provider, never the other, after 300 ms plus up to 1.2 s at random (so one burst's retries are
  spread over more than a second). All inside the read's own limit (the NearView's `viewTimeoutMs`, 8 s,
  `NEAR_RPC_TIMEOUT_MS`, or the reader's shorter one): the retry is made only when the pause and 1 s still fit, and
  the time left is measured again after the pause (a hidden tab's throttled timer can stretch it), so the retry gets
  only what is really left, or is not made. A read that timed out is not made again and the check never waits longer
  than before. An answer is never asked again, whatever it says (a disagreement is still `providers_disagree`), nor a
  malformed one (`NearMalformedAnswer`: a body that isn't JSON or an object, a result that isn't JSON; or a shape the
  parser refuses). The same reads (the vault's `retriedViews`) serve the passkey's other checks: a backup's
  `link_account` proof (`passkeyLinkStep`), a banner's Cancel or Remove (`Afterword.passkeyChange`), Passport Home's
  passkey sign-in (`homePasskeyProof`) and the export window's passkey step; and the other reads that stop a sign-in
  when they fail: D263's `confirmPath` of a member's path (the vault's `confirmed`, the export window's `exportPath`)
  and a passkey wallet's account at the link gate (`hana.linkAccount()`). Where views are shared (`sharedViews`) the
  retry goes beneath, never above. Home's lists and `hana.account()` are not retried. Each sign-in's check reads each
  view once per provider (no view is read twice in one check; a try again reads afresh, since a record may have
  landed meanwhile).
- **Finding the key** (passkey-spec.md "How the contract gets the public key"): ES256, the two (rarely four) keys the
  signature verifies under, and for each its record (`get_passkey`) and identity (`get_identity`) read side by side
  on both providers; RS256, `get_rsa_passkeys(cred, 0, 20)` (`RSA_PASSKEYS_READ_MAX`) and each listed record, one at
  a time, until one verifies. Exactly one record, the same on both providers, filed under its own key; none is `not_ready`.
- **The check**: `verifyPasskeyProofFor` under those settings and that record only, on the server-corrected clock;
  then the proof must name this env's passkey domain and its auth origin's exact address. The passkey identity (both
  providers) must be its own root (`own`, no root: a passkey is never a member), and its `retirement` decides: in
  force, nothing is sent; waiting, the window is told before the wallet opens and answers `keep` to go on (checked
  again then: in force or within a minute of it, `PASSKEY_REMOVAL_MARGIN_MS`, it is told as removed instead).
- **Before anything is sent** every refusal is a `passkey_check` notice on the follow-up channel (`not_ready`,
  `unchecked` with a code, `removed`, `removal_waiting` with its date); the window answers with another passkey answer
  (try again, or a registering one that finishes a sign-up), `keep` after a waiting removal, or `{error}` (the
  sign-in ends `login_cancelled`). At most three notices (`PASSKEY_NOTICES_MAX`, room for `leave` after them); then
  an existing code. No new error code.
- **The path and the chain**: `{scope}#passkey#{sub}#0`, `sub` the identity rule's 64 hex characters (the contract's
  own path form: no existing path changes); the device's pin (D263) as for any root; the `leave` banners (D990, no
  actions for a passkey: its proof for a link change is a later piece's); always the combined `POST /v1/login`, never
  the split flow, the counter-1 signature over `passkeyCkdPayload` (it covers the proof's exact text); the API's
  answer recovered as a token's (`recoverExisting` derives with the plain payload); the key decrypted under the
  pairing check for that path only. No email sheet.
- **Instant sign-in** (D1088, option A of the passkey study; the same early part as a token's, "Instant sign-in: the
  vault's early check" below): started once the answer passed the vault's check and every notice it led to was
  answered (never while a removal of the passkey waits, even after `keep`: then no early part and no record write;
  a removed passkey never gets that far), from the
  passkey's identity and the exact proof text `/v1/login` gets (the lookup carries it in `jwt`). Since D1152 the lookup
  itself leaves earlier, the moment the answer reaches the vault, beside the check, and is held
  (`early-held.ts` `HeldLookup`): one lookup per key the answer's ES256 signature verifies under
  (`passkeyCandidateProofs`, at most two), because an ordinary proof names the key and only the check's chain read says
  which. Once the check passed, the early part takes the answer of the proof that passed, character for character, as
  its own lookup (no second one), and aborts the others. On anything else (a refused, removed or retried answer, a
  waiting removal even after `keep`, an abort) it drops them unseen: no mark, hook, event or timing. A sign-up, an RS256
  passkey and a retried answer get no held lookup; the early part sends its own after the check, as before. Nothing
  else moves: the early check and its reads, the release, the confirm and every write still wait for the check. At
  the API the lookup is counted in its budgets and, for a wallet with rows, recorded in `wallet_lookups` before the
  check ends (D1152 point 5, accepted); the candidate with no record gets `{known: false}` before any of that. The one rule at the
  chain step as for a token: the passkey's own path, no link (a sign-up carrying its backup counts as a link: nothing
  early and no record write). After the key: settle, a mismatch the page was sent stops the sign-in
  (`wallet_check_failed`), and the record is written after the sign-in (a sign-up or the first sign-in writes, a
  second confirms, the third shows), as for Google. No contract change: `record_wallet_fingerprints` asks only for a
  live session of the path. No path or key changes.
- **Afterwards**: a passkey wallet's saved session reopens only in a build with the switch and for an SDK of 0.8.0 or
  later; an older page of the same app leaves the record alone (it is not deleted). `hana.account()` names a passkey
  root only to such an SDK, and gives it `passkeyRemoval` (piece 6-3): null, or the identity's `retirement` as
  `{effectiveAtMs, requestedByKind, inForce, final}`, a passkey wallet's account read on both providers
  (`readPasskeyAccount`; a disagreement is `api_unavailable`). An older SDK gets `{methods}` exactly. `hana_linkAccount`
  adds a backup, proved by the passkey (D1065, "Linking" step 9); key export names the passkey to the export window, which asks for it
  ("Key export", D1041), unless a backup opened the session. A backup is offered in the sign-in window instead of
  `hana_linkAccount` (6-4, below), and a backup's own sign-in opens the wallet and exports its key ("A backup opens
  the passkey wallet", below).
- **Headers** (API): every Hana page sends `Permissions-Policy: publickey-credentials-get=(),
  publickey-credentials-create=()`; `/login`, `/home` and `/export` send `(self)` for both; `/login/email` sends
  `get=(self)` and `create=()` (6-4: it asks the wallet's passkey to prove a backup, never makes one). The vault's
  frame never may. No bundle calls a WebAuthn Signal API (`build.test.ts`, `pages.test.ts`).

- **Timings** (pk_test_ apps): a passkey sign-in has its own stages, `passkeyPrompt` (the device's sheets, from the
  window) and `passkey` (hello → answer, less the window's parts), never Google's or email's; a record holds one kind
  or the other, so `TIMINGS_MAX_KEYS` holds (`LOGIN_TIMING_PASSKEY_ONLY`, `LOGIN_TIMING_NOT_PASSKEY`).
- **The notice's date** (D1035): `removed` carries `waitMs` (the removal's own wait) and `recorded: true` once the
  chain recorded it; `removal_waiting` carries `waitMs`, so the window writes the date as D1023 does.

Tests: `packages/web/test/vault/passkey-signin.test.ts` (with real ES256 and RS256 devices and the fake contract's
verifier in `harness.ts`), `packages/core/test/passkey-relay.test.ts`, the window's in `test/auth/email-login.test.ts`.

**Address impact: none.** No path, key or derivation input changes; no contract change.

### The sign-in window's passkey step (passkey-spec.md piece 6, PR 6-2, D1035; built, unreachable in every env)

`packages/web/src/auth/passkey-page.ts` (screens, relay, notices), `passkey-device.ts` (the WebAuthn options, the
challenges, the answer's form, what a refusal means), `passkey-store.ts` (the saved passkeys), wired into
`login-page.ts`. Every line is the Tech Lead's choice (D1027, `passkey-spec.md` 6.13: W1 to W11, W20 to W23, W25,
W26 and the reused lines; W1's words and the two buttons from the start, D1083). **No user reaches it** before sandbox-dev's switch-on (the only manifest with the `passkey` block, D1068; `operations.md` "Switching passkeys on (sandbox-dev)"; it also needs SDK 0.8.0, prepared on `release/sdk-0.8.0`, D1050).

- **The chooser** gains two passkey buttons from the start (D1083), last: **Sign in with a passkey** (W1, the key
  icon) and **Create a passkey** (W6, the plus icon), with "This makes a new, empty wallet." (W7) under them (Create's
  `aria-describedby`, so a screen reader reaching it says W7 too), only
  behind two locks: the vault's auth-params offer `passkey` (6-1's gate) and this build's `HanaEnv.passkey.rpId` is
  the auth origin's host. Not in export mode or a link task. A browser without WebAuthn gets neither button, no W7,
  and one muted line, "Passkeys don't work in this browser." (W23). Otherwise `/login` is unchanged: the follow-up
  key sent only for a passkey is never stored for Google, and Google and email run as before. A page that asked for a
  passkey by name (`login({method: 'passkey'})`, auth-params `method: 'passkey'`, sent by the vault since piece 6-3)
  opens on the passkey step's first screen instead: "Sign in", the same two buttons with W7 (the sheet still needs a
  click here, 6.12 Q8), no other method, and **Use another way** (W5, the chooser); a browser without WebAuthn gets
  the chooser with W23.
- **Sign in** (6.3 A, B): the click calls `navigator.credentials.get()` at once with the ordinary challenge the window
  built (`passkey:<scope>`, `passkeyExpiresAtMs`, the session nonce it recomputed), no `allowCredentials`; "Use your
  passkey." (W2) while the sheet is up, and the `passkey` progress signal. The answer is relayed at once to the
  login's slot under the relay key (the login entry is taken then), with the window's timings (`passkeyPrompt`).
- **Sign up** (6.3 C): **Create a passkey** on the chooser (or the by-name screen) runs the create in its own click
  (D1083). A closed or empty sign-in sheet still shows "No passkey here?" (W3), W4, **Try again**, **Create a
  passkey** (W6, W7 beside it) and **Use another way** (W5, back to the chooser: nothing was relayed), as does a
  closed create sheet. Create calls
  `create()` (`rp.id` the passkey domain, a random 32-byte handle, the name W26, ES256 then RS256, discoverable,
  verified, no attestation, `excludeCredentials` = the passkeys saved here), reads the key (`getPublicKey()`), saves
  `{id, alg, key}` in `localStorage` (`hana.passkeys`, at most 20), then "Passkey created" (W9, W10) and **Continue**
  (W11): `get()` with the registering challenge and `allowCredentials` = that id. A second passkey on the same device
  is refused by the device (W8, with **Sign in with a passkey**, W1's words, and **Use another way**, back to the
  chooser, D1083); a device that can't make one shows W25 with **Use another way**; a
  `SecurityError` shows "Sign-in stopped" and W25's second sentence, the code in the report only.
- **The vault's word** (6-1's notices, read by this page on the follow-up channel): `passkey_check` `not_ready` shows
  W20 with **Continue** when this browser saved the key (a registering answer), else W20, W21, **Try again** and
  **Use another way** (below);
  `unchecked` W22 with **Try again**; `removed` "Passkey removed on …" (recorded) or "This passkey no longer works
  here", the "move your money" line, and the window ends the sign-in itself (`{error: 'passkey_removed'}`);
  `removal_waiting` D1017's line with its date and **Continue** (`keep`), and with the vault's offer **Keep this
  passkey** and **Remove that sign-in** (6-5, below). Each retry is
  written to the slot after its notice. `leave` with no banner shows D990's words and closes; any other notice (a
  banner, the last word) is handed to `/login/email`'s follow-up mode with the notice already read (the login entry's
  `ahead`, since a slot is read once), which needs no email issuer for it. The follow-up mode now starts before the
  email step's issuer check, so a Google sign-in's follow-up in an env without email login reads its notices too
  instead of stopping `email_unavailable`.
- **"Use another way" after a check** (D1035 item 8, the Tech Lead's decision): the window answers
  `{choice: 'other'}` after the notice and shows the chooser with Google and email only. The sign-in goes on as a
  fresh one on a **switch leg** (core `passkeySwitchLeg`: a first slot and a follow-up key of its own, derived from
  the login's follow-up key and the notice slot under `hana-id/relay-switch/v1`). The window stores the login entry
  again under the leg's slot (the same relay key, the login's own nonce, the leg's follow-up key where the app has
  email or a record, the login entry's time), so Google's callback, token_first's slot 1 and the email step run
  unchanged on it. The vault (`runLogin`) catches `PasskeyOther` from `passkeyLogin` (thrown only for `other` after `not_ready`; after any other check it is `token_invalid`), drops the attempt, closes its
  follow-up channel and opens the leg's, reads the leg's first slot and checks the token as a first answer; a passkey
  answer there is refused. Timings: the attempt's passkey stages go into the chosen method's residual.
- **Time**: each sheet's WebAuthn `timeout` is the time left before `passkeyExpiresAtMs` less 30 s, held to 30 s …
  300 s; with none left the window stops (`passkey_expired`) instead of prompting. Notices are read for at most 10
  minutes from the login entry's time, as the email step does.
- **The page's CSP**: `/login` lists the API in `connect-src` only in a build with the switch (`PASSKEYS=on`, set by the
  manifest's `passkey` block); otherwise it is fetch-free as before (D77).
- **Not here**: the export window's passkey step is the export window's own ("Key export", D1041): `/login` in
  export mode still offers no passkey.

Tests: `packages/web/test/auth/passkey-page.test.ts` (the screens, the locks, the relay, the notices, the hand-over,
the switch, a passkey by name; a software P-256 authenticator in `passkey-helpers.ts`), `passkey-device.test.ts`,
`packages/web/test/vault/passkey-signin.test.ts` "Use another way after a check" (the vault's side of the switch),
`packages/core/test/links.test.ts` (the leg), `apps/e2e/tests/passkey-window.spec.ts`
(Chromium's virtual authenticator against PASSKEY_ENV's real `/login` at `localhost`, the vault played by the spec,
each answer checked by the vault's own `checkPasskeyAnswer`).

**Address impact: none.** No path, key or derivation input changes; no contract change.

### A backup opens the passkey wallet (passkey-spec.md "Linking and recovery", D1045; built, unreachable in every env)

A Google or email sign-in that is an active member of a wallet made with a passkey (its backup) opens that wallet.
**No user reaches it** before sandbox-dev's switch-on (the only manifest with the `passkey` block, D1068; `operations.md` "Switching passkeys on (sandbox-dev)"; it also needs SDK 0.8.0, prepared on `release/sdk-0.8.0`, D1050). The contract and the API are
unchanged: the contract already gives such a session the root's path (`sessions.rs` `settle`), and `/v1/login`
relays the backup's token as any member's.

- **The path**: the passkey's own, `{scope}#passkey#{sub}#{key_index}`: the one the passkey's sign-in derives. Core's
  `pathIdentity` (`packages/core/src/links.ts`) names a passkey root only with `{passkeyRoot: true}` and only for a
  root `sub` of 64 lowercase hex characters; without the option it is `unsupported`, as before. Nothing builds a new
  path: no address changes.
- **The gate** (`passkeyWalletsOpen`, `vault/passkey.ts`): the build has the passkey switch and the page's SDK is
  0.8.0 or later, the rule a saved passkey session is reopened by. Not the app's list of methods (a backup still
  opens the wallet after an app stops offering passkeys). Elsewhere: `login_method_unavailable`,
  `reason: root_unsupported`, as before.
- **A member's rules, unchanged** (`LoginFlow.ownPath`, `memberNotice`): the backup's view and the passkey root's are
  confirmed on both NEAR providers (D263; `path_disputed`, `path_unconfirmed`); the member's notice comes first and
  names "a passkey" (`member_link` with `rootProvider: 'passkey'`; once that passkey's removal is in force it says
  "A passkey was removed" with the date, D1048); the device's pin; a waiting backup is
  `link_pending`. One rule is stricter: with no follow-up channel for the notice, a backup of a passkey wallet is
  refused (`root_unsupported`); other members go on without it, as before.
- **Removals** (the contract's rules): a removed backup is on its own again and opens its own wallet, once both
  providers say so; a removal of the passkey, waiting or in force, leaves the backup opening the same path. A
  waiting removal is shown to the backup before the wallet opens, with **Keep this passkey** ("A backup meets a
  waiting removal", below; D1048).
- **Key export**: a session records whether a member opened it (`Session.viaMember`, the record's optional
  `viaMember: true`). For a passkey wallet's session the passkey opened, `hana_export` names the passkey to the
  export window (`passkeySub`, D1041: the passkey step). For one a backup opened it never does
  (`passkeySub = s.viaMember ? null : …`): the person may no longer hold the passkey, so the window runs its Google
  and email flow, and its `exportPath` (`auth/export-path.ts`) passes `passkeyRoot` in a build with the switch, so
  the backup's fresh sign-in there gets the passkey's path, confirmed on both providers, and the address check
  holds. Passport Home's export does not pass the option.
- **The wallet directory and the Support ID (D1047)**: a wallet made with a passkey is in the directory like any
  other. The vault's `POST /v1/wallets/record` writes its user, its wallets and the passkey as the root row (its
  `sub` in clear) after any sign-in on the path, the passkey's own included. A backup's `/v1/login` adds the backup's
  row and carries the wallet's Support ID; a passkey's own `/v1/login` writes no row itself and carries none.
  Passport Home finds a backup as a member of the passkey root (`home/root.ts`), confirmed on chain before its
  devices and stops act on that wallet; it reads no row for a passkey itself.
- **No automatic link into it** (D1061; passkey linking piece 3): in both shapes two backups would pair while the
  passkey proves nothing. A′, the address is the wallet's email backup and Google signs in with it; B′, the
  address's Google account is the backup and the email signs in. Refused at three layers (only the first meets a direct contract call): the
  email issuer judges such a join not linkable (`decide.ts`, `root: 'passkey'`), so it mints no `auto_link` token,
  prepares no code challenge and gives no case-B ticket; the API's `/v1/login` precheck refuses a `linkJwt` whose
  target root is a passkey (`409 link_refused`, `passkey_root`, after the contract's own refusals; `link-precheck.ts`);
  the vault's `judgeLink` refuses it (`root_unsupported`). The contract still takes one (`auto_link` doesn't read the
  root's kind; pinned by `contracts/hana-signer/src/tests/email/passkeys/auto_link.rs`), so the issuer is the gate.
  The person gets the sign-in that already opens the wallet: A′ the `use_email` screen, B′ "Continue with Google"
  only, with the Tech Lead's line (above, step 3 of email login). No new switch: the rule keys on the chain's root
  kind, which only a passkey env has.
- **Not built**: a waiting Google backup's own "Cancel this link" (a separate decision, D1059 answer 11, as for
  every wallet kind). Built: no automatic link into it (D1061, above), the owner's Cancel or Remove from the
  passkey's own sign-in (D1059 piece 1, below), and a waiting email backup's own "Cancel this link" (D864's, D1063:
  the login steps above).
- **Tests**: `packages/web/test/vault/passkey-backup-signin.test.ts`, `packages/web/test/auth/export-path.test.ts`,
  `export-page.test.ts`, `packages/core/test/links.test.ts`, `apps/api/test/wallet-directory.test.ts`,
  `apps/e2e/tests/passkey-backup-signin.spec.ts`; D1061: `apps/email-issuer/test/passkey-root.test.ts`,
  `apps/api/test/email-login.test.ts`, `packages/web/test/auth/email-login.test.ts`, `google-cancel.test.ts`,
  `apps/e2e/tests/passkey-no-auto-link.spec.ts`.

### A passkey wallet's backup added later (passkey-spec.md piece 6, PR 6-4, D1038; built, unreachable in every env)

The vault drives it (`packages/web/src/vault/login.ts`, `BackupAfterword`); the window shows it (`/login/email`'s
follow-up mode, `email-page.ts`; the offer's policy in `backup-offer.ts`). Words: W11 to W19, W34, W35 (D1027) and
D881's reused lines. **No user reaches it** before sandbox-dev's switch-on (the only manifest with the `passkey` block, D1068; `operations.md` "Switching passkeys on (sandbox-dev)"; it also needs SDK 0.8.0, prepared on `release/sdk-0.8.0`, D1050).

- **When the vault offers it**: a passkey sign-in with an ordinary proof (never the sign-up's registering run), to a
  wallet already opened (`get_identity`'s `opened`), whose account has no member, active or waiting, and no removal
  of the passkey (a sign-in that went on past a waiting removal gets none); with room on the
  follow-up channel for four more notices (`BACKUP_NOTICES`); and no signing call of the page waiting, or having
  waited, for this sign-in's wallet. The account is read again before the proofs are sent; any doubt sends a plain
  last word: with `noBackup: true` when the wallet may still have no backup (a signing call waits, or the account
  couldn't be read), without it when a backup came some other way meanwhile (D1090; `isFollowNotice` takes
  `noBackup` only as `true`, never beside `backup` or a banner).
- **The notices**: `leave` carries `backup: {deviceBound}` (the BE bit of the sign-in answer's authenticator data:
  clear is W14, set is W13), so the window stays; the last word `done` carries `backup: {deviceBound, google, email?}`
  (Google's `link_new` nonce, `loginHint: null`; email's `link_new` commitment when the app has email). The window
  answers with the new sign-in's token (`as: 'proof'`, through Google and `/login/callback`, or the email code step
  under W12) or `keep`. Google's step opens Google's own account chooser (`prompt=select_account`, no hint): the
  Tech Lead's decision (D1038) that this shows the person the account before the link is sent.
- **The checks**: the vault verifies the token (its nonce), reads the new identity and refuses `has_wallet` or
  `already_linked` (W19) before anything is sent. It then sends `prove` with provider `passkey`, purpose
  `link_account`: `{rootIk, newIk, epoch, salt}`, `expiresAtMs` (now + 10 minutes) and the credential id. The window
  shows W12, W35 and **Continue**; the click asks for that credential only, with the ordinary challenge it rebuilt from
  the commitment, this build's signer and the login's scope (`linkAccountChallenge`). The vault checks the answer as
  the wallet's own passkey (`checkPasskeyAnswer` under the 32 bytes of the `link_account` nonce, both providers; an
  ordinary proof of the same `sub`), then `POST /v1/link` with it as `accountJwt` (P5-b). Its refusal is the last
  word (`stop` with the API's code; `contract_rejected` as `link_refused`). A failure with no refusal (the network, a
  timeout, a 5xx, an answer out of shape, `409 link_in_flight`) is judged from the chain (`linkLanded`: the root's
  account on both providers, up to `LINK_LANDED_READS` reads `LINK_LANDED_GAP_MS` apart): a waiting member
  everywhere is success; anything else (absent included: the call may still land; no second provider) is `stop`
  `link_unknown`. A signing call waiting is checked again just before
  `/v1/link`; when the vault's wait (`AFTERWORD_MS * 2`) ends while the window reads, it is told `login_timeout`.
- **The end**: the last word is the pending banner (`fresh`); the window shows "Backup added." and "It works from
  <date>." (W18; the date in D1023's form). The page hears `linkChanged` (`pending`, a kind and a time only).
  Refusals show W19 or D881's lines (we couldn't check it was you / the ways to sign in may have changed / couldn't
  do this just now) with the code for support.
- **The offer's screen** (`email-page.ts` `showBackupOffer`, the Tech Lead's wording D1084, confirmed 2026-12-16):
  **Add a backup?**, the box "Your wallet in {App} at {address}" (not "Signed in to": the offer can show at `leave`,
  before the chain step has finished), W13 or W14, **Add Google as backup**, **Add email as backup** (when the app has
  email), **Not now** and, from the second showing, **Don't ask again**. At `leave`, a tap on Add Google or Add email
  keeps the offer, its buttons off (a disabled `.jp-provider` fades as a disabled `.jp-btn` does, `css/base.css`;
  the style is global, so it also fades the main sign-in screen's provider buttons while a tap is handled and the
  link task's button),
  with **"Adding your backup…"** (`BACKUP_TEXT.adding`, D1090) in a polite status
  line (`#backup-wait`, rendered while empty from the start, never `display: none`, filled on the tap) until the vault's `done` brings the next
  screen or its `stop` the error; the wait reads on that screen, not the plain "Finishing sign-in…" one. Never after
  Not now or Don't ask again, nor at `done` (a choice there goes on at once). After a choice, a finish with nothing
  added while the wallet may still have none (the vault's `done` with `noBackup`, no proof for the method chosen, or
  the follow-up's time limit) shows **"Backup not added. Try again next time you sign in."** (`BACKUP_TEXT.notAdded`,
  `showBackupNotAdded`, D1090) on that finish's screen, which stays until Close, and puts `hana.bk` back as it was
  before this showing, so the offer comes back at the next sign-in. A plain `done` (a backup came some other way): the
  plain finish, the offer counted as shown. The screens after a choice keep W12
  ("Add a backup") and "Signing in to". The sign-up's offer and a link task's first screen use the same title and buttons
  (`BACKUP_TEXT.offerHeading`, `offerGoogle`, `offerEmail`).
- **How often**: this browser shows the offer at most once every 7 days (`localStorage` `hana.bk`: `{at, n, never}`,
  no key, id or address); **Don't ask again** (W16) from the second showing. **Not now** (W15) at `leave` leaves as
  D990; at `done` it answers `keep`. `passkey-page.ts` hands a `leave` with a due offer to `/login/email` instead of
  closing.
- **Names**: a member's notice and banners call a passkey "a passkey" (`memberKindWords`, `providerName`).
- **The line for `link_unknown`**: "We couldn't tell if the backup was added." (`BACKUP_TEXT.unknown`, the Tech
  Lead's choice, D1038 item 12) with its support code.
- **Not built**: Passport Home's "Ways to sign in" add.

**The backup chosen at sign-up (D1038 item 11; spec 6.3 D, email only).** The contract's `signup_link` (D1030) from
the sign-in window:

- **The gate**: at the start of a sign-in that offers a passkey and email, the vault reads `get_config` on both NEAR
  providers (`Vault.signupLinkOn`, through `LoginContext.signupLinkOn`); only if both list a positive
  `retire_delay_ms` (the v7 mark) and the read finished before the window's hello does auth-params carry
  `signupBackup: true` (core: only with `passkey` and `email` among `methods`). One provider, a failure, a
  disagreement or a late read is no offer. A true read is kept for the vault's life. The contract test
  `the_v7_mark_the_window_gates_on_comes_with_signup_link` pins that a v7 build has `signup_link`.
- **The window**: after `create()`, `passkey-page.ts` shows "Add a backup?" (W12 as a question, D1084) with W13 (W14
  when the create's authenticator data has the BE bit clear, `madeDeviceBound`), "Add email as backup" and "Not now"
  (W15: the sign-up as before).
  Email stores the email context with `proof: {purpose: 'signup_backup', commitment}` (the sign-up's session and
  `passkeyIk`, the new passkey's identity key) and `signup` (the passkey's public id, algorithm and key, its BE flag
  and the proof's end), keeps the login's entry, and goes to `/login/email`. There the code step runs under W12 for
  that commitment (no `email_code` progress to the vault; an address that opens a Google-made wallet shows W19 and an
  issuer refusal its code, both on the address screen); its token, or Cancel (no backup), resumes the passkey step
  in place (`startPasskeyStep` with `resume`): "Backup added." (W17), W10 and Continue (W11) ask for the registering
  proof of that credential only, and the first answer is `{passkey, backup}`. Other notices go to the page's own
  follow-up mode.
- **The vault**: takes `backup` only where it offered it, beside a registering answer, as an email token for
  `signupBackupNonceFor(session, sub)`, of an address with no wallet and in no account (`judgeSignupBackup`); then
  `/v1/login` carries it as `linkJwt` and the session key signs `passkeyCkdPayload(proof, pk1, pk2, linkJwt)`. A
  refusal is `passkey_check` `backup_refused` with a code (nothing sent): the window shows the offer again (W19 for
  `has_wallet` / `already_linked`, else the code), and its next registering answer, with another backup or none,
  answers that notice.

Tests: `packages/web/test/vault/passkey-backup.test.ts` (the fake API checks the passkey `accountJwt` as P5-b does,
`harness.ts`), `test/auth/email-backup.test.ts`, `test/auth/passkey-page.test.ts`,
`packages/core/test/passkey-backup-protocol.test.ts`, `apps/e2e/tests/passkey-backup.spec.ts` (Chromium's virtual
authenticator; the vault played; the backup's passkey answer checked by `checkPasskeyAnswer`).

### Removing a passkey in the sign-in window (passkey-spec.md 6.5, PR 6-5, D1037; built, unreachable in every env)

The passkey holder's part of a removal, inside a passkey sign-in: the vault (`vault/login.ts` `passkeyLogin`,
`passkeyRemoval`, `relayRemoval`; `vault/passkey.ts` `removalOffer`, `removalNonce`, `checkRemovalAnswer`) and the
window (`auth/passkey-page.ts` `promptChange`, `sendChange`, `showRemovalResult`; `passkey-device.ts`
`removalChallenge`); the protocol in `@hana-id/core` `relay.ts` (`PasskeyRemovalChange`, `RelayRemovalPayload`, the
`passkey_removal` notice, `passkeyRemovalFailure`). Every line is the Tech Lead's (D1017, D1027's A to P, D881's
reused lines in `auth/change-text.ts`).

- **The offer.** When the vault's check finds the removal waiting, it reads the passkey's account on both providers
  (they must agree) and, if the root is this passkey and the removal and epoch are the ones the identity read showed,
  adds `change` to the `removal_waiting` notice: the passkey's identity key, the epoch, a fresh salt, and `by` (the
  asking member's identity key and provider) only for an active Google or email member; `self` when the passkey
  asked. No sub, credential id or key. An offer is made only while `passkey_removal` and `leave` still fit the
  channel (`noticesSent + 2 <= PASSKEY_NOTICES_MAX + 1`); otherwise the notice is 6-2's (Continue only).
- **The screen.** D1017's line 6, or F ("You asked to remove this passkey. It stops working on …") with `self`, then
  **Keep this passkey**, **Remove that sign-in** (only with `by`) and **Continue** (W11, sign in with the removal left
  waiting). Remove first asks in D881's words ("Remove the Google account from this wallet?", what it costs, what a
  later sign-in with it opens, **Remove it** / **Go back**). Keep, or Remove it, prompts once more (`allowCredentials` = this sign-in's passkey) over an ordinary challenge
  for `passkey:<scope>` and the sign-in's end time whose nonce is the `link_change` nonce of the button's action
  (`cancel-retire-root` with the passkey as its own actor, or `unlink` of `by`), recomputed by the window, and relays
  `{removal: {action, passkey}}`. A closed sheet returns to the screen. While the vault works: "Stopping the removal"
  (C) or D881's "Removing the Google account" with "This takes a few seconds…".
- **The vault's side.** It recomputes the nonce for the named action from its own offer, builds the proof from its own
  claims and verifies it under the record this sign-in was checked under only (same credential, same sub; another
  action's answer or another passkey's is refused, nothing sent), then `POST /v1/link/retire/cancel` `{jwt, epoch,
  salt}` or `/v1/link/unlink` `{jwt, memberKey, epoch, salt}`. After every answer it reads the chain on both
  providers: a success is `done` only once both show the removal gone (or the member gone), else `unknown`
  (`unchecked`); after a failure, a stop is done when the removal is gone after a send that may have landed, `none`
  when someone else stopped it, `late` when it took force, `unknown` when it can't be told (another removal than the
  offered one waiting included), else `refused` with the code and the removal's date. It sends
  `passkey_removal` and waits for the window's next answer: after a stop that worked (or nothing to stop) the sign-in
  goes on; after a removed sign-in it reads the identity again (the removal is void only with no active backup left,
  else the waiting screen comes again without that member, or, with no notice left, the sign-in goes on as after
  Continue); otherwise it continues as Continue does (a removal due
  within the margin opens nothing). `late` ends the sign-in (`login_cancelled`, nothing opened).
- **The result.** "Removal stopped", "The passkey still works." and the devices line (E); "Sign-in removed." (W28)
  with the backup line (S2); "Removal not stopped" with J, L, or a failed stop's date line and H, M or N with D881's
  advice ("Close this window, then sign in to <app> again [later] to try again." / "… to see them as they are now.");
  "We couldn't check the removal" (O); for a sign-in's removal, D881's not-removed and can't-tell lines. The code, if
  any, only on the support line. An outcome for another action than the one sent ends the sign-in (`{error:
  'passkey_unavailable'}`, "Sign-in stopped", `passkey_removal_mismatch`). **Close** goes on signing in; after L it closes the window (the window already
  answered `{error: 'passkey_removed'}`).
- **The card after a session is cut off (D1044)**: when the API answers a sign-in's relay or derive `409
  session_cut_off` (the contract refuses a session opened before a sign-in of its wallet was removed: a passkey's
  removal taking force, `retire.rs`, or any unlink, `links.rs` `unlink_identity`, so not only with passkeys), `login.ts`
  `cutOffError` keeps the error's code (`api_unavailable` at the relay, `derive_failed` at the derive), sets its
  message to "A sign-in was removed." and adds `data.reason: 'session_cut_off'`. If the sign-in
  window has already left, the corner card (`signin-card.ts` `failed(code, reason)`) shows "A sign-in was removed."
  and the button **Sign in again** (no "Nothing was moved.": the Tech Lead dropped P from the card on 2026-12-11,
  because the vault can't know whether another sign-in moved money); the
  page is told "Sign in again". The card reads the reason only under those two codes. The tap opens a fresh sign-in window with a new session key. Any other answer,
  `404 unknown_session` with `sessionKeyInUse` included, is the plain failure card as before.
- **A backup meets a waiting removal (piece 6-5b part 1, D1048; `vault/login.ts` `backupRemoval`, `backupKeep`,
  `stopOutcome`; `vault/passkey.ts` `backupRemovalOffer`, `readBackupAccount`; `auth/email-page.ts`
  `showRemovalWaiting`, `drawRemovalResult`; `auth/removal-words.ts`; core `relay.ts` `removal_waiting`).** A Google
  or email sign-in that is an active member of a wallet made with a passkey (D1045), while the passkey's removal
  waits:
  - **When.** After the member's notice and before the wallet opens. Whether a removal waits is never one
    provider's word: the identity view the path came from (the first provider's; the path's confirmation doesn't
    compare `retirement`) is set against the member's account read now on both providers (`readBackupAccount`). Both
    showing the same decides: no removal or one in force, no notice; a waiting one, the notice. When they differ, or
    the account can't be read on both, a waiting removal either shows is still said (the earlier date, Continue
    only); when none shows one to date (also when only the view calls it in force), the notice is `removal_unchecked`: "We couldn't check the removal" with
    **Continue** only. So a lying or lagging provider can take Keep away, never the notice. The device's clock
    decides nothing but Keep (not offered within `PASSKEY_REMOVAL_MARGIN_MS` of the removal's time or past it): a
    removal the chain shows waiting is said either way. Nothing is sent only when the follow-up channel has fewer
    than three notice slots left (`FollowChannel.hasRoom`).
  - **The notice.** `removal_waiting`: `effectiveAtMs`, `waitMs`, `self` when this sign-in asked, and `prove` when a
    stop can be offered: the account on both providers must agree and match the view (the same passkey root, this
    sign-in an active member, the same removal and epoch), the removal must be more than the margin away, and four
    notice slots must be left. `prove` is
    Google's (the nonce and the account, as `loginHint`) or email's (`link_change` with the commitment). The nonce is
    the `link_change` nonce of `cancel-retire-root` for this root, this member as the actor, the epoch and a 32-byte
    salt made per notice. No key or address is in the notice; the only `sub` is this sign-in's own Google account,
    as the `loginHint` its own window passes to Google.
  - **The screen** (`/login/email`'s follow-up mode, for both methods): F ("You asked to remove this passkey. It
    stops working on …") with `self`, else D1017's line 6; **Keep this passkey** (only with `prove`) and **Continue**
    (`{choice: 'keep'}`: the sign-in goes on, nothing sent); under them D881's line for the check ("Google will ask
    you to sign in again…" / "We'll send one more code…"). Keep runs that check (Google through `/login/callback`'s
    `proof` leg; a code to the address this window proved) and answers `{idToken, as: 'proof'}`, or `{error}` when
    the check didn't finish. The window remembers that it started a stop (`removalKeep` in the email context: the
    slot, the method and the removal's date; nothing secret), so the vault's next word shows as its result after the
    Google round trip too.
  - **The vault's side.** It verifies the token itself (the same provider and `sub` as this sign-in, exactly the
    offered nonce, not expired; else `refused` with `token_invalid`, nothing sent), then one `POST
    /v1/link/retire/cancel` `{jwt, epoch, salt}`. After every answer it reads the account on both providers
    (`stopOutcome`, shared with the passkey's own Keep): `done` only when the API said so and both show no removal,
    else `unknown` (`unchecked`); after a refusal `none`, `late`, `refused` (with the code and the date) or `unknown`
    as for the passkey's own stop. An `{error}` answer sends nothing: `refused` with the code step's own reason or
    `google_not_proved` (`passkeyRemovalFailure`: `not_proved`). Any other answer ends the sign-in (`token_invalid`).
    It sends `passkey_removal` (`action: 'keep'`) and waits; `{choice: 'keep'}` goes on signing in, after `late` too.
  - **The result** (the removal set's words): "Removal stopped" / "The passkey still works." / the devices line (E);
    "Removal not stopped" with J, L, or the date line and H, I, M or N with D881's advice; "We couldn't check the
    removal" (O), also when the vault's word never comes, can't be read, or is the sign-in's `stop`. **Close** goes
    on signing in (without the vault's word it only closes the window). A `passkey_removal` for a stop this window
    didn't start, or for another action, ends the sign-in ("Sign-in stopped", `passkey_removal_mismatch`).
  - **Unchanged**: a build without passkeys and an SDK before 0.8.0 refuse such a backup as before
    (`root_unsupported`); the API, the contract and every path. Tests:
    `packages/web/test/vault/passkey-backup-keep.test.ts`, `test/auth/email-follow.test.ts` ("passkey piece 6-5b"),
    `test/auth/window-title.test.ts`, `test/vault/early-display-unit.test.ts` (`hasRoom`),
    `packages/core/test/passkey-relay.test.ts`, `apps/e2e/tests/passkey-backup-keep.spec.ts`.
  - **The member's notice once the passkey is removed (D1048).** With the passkey's removal in force, `memberNotice`
    adds `rootRemoved: {atMs, waitMs}` to `member_link` (a passkey root only, and only when the member's account on
    both providers shows the same removal in force as the view; else the older line), and the window's heading is "A passkey
    was removed" with the line "On 17 December. Whoever had it may still be able to use this wallet's money."; the
    advice, the two buttons and the browser's "won't ask again" are unchanged.
  - **Not built here**: a backup's own request is Home's "Remove this passkey" (`POST /v1/home/link/retire`: D1042,
    D1046).

Tests: `packages/core/test/passkey-relay.test.ts` (the protocol's shapes), `packages/web/test/vault/passkey-signin.test.ts`
("piece 6-5": the offer, both actions end to end through a fake contract in `test/vault/harness.ts`, every outcome,
the wrong action or passkey, two backups, the providers disagreeing, the channel's room),
`packages/web/test/auth/passkey-page.test.ts` (every screen and line, the challenge per action, Close),
`apps/e2e/tests/passkey-window.spec.ts` (Chromium: every screen, each change's answer checked by the vault's own
`checkRemovalAnswer`).

**Address impact: none.** No path, key or derivation input changes; no contract change.

### A passkey wallet's owner cancels or removes a sign-in from the banner (D1059 piece 1; built, unreachable in every env)

The wallet's own sign-in keeps its banners (D259, D875), and a passkey root's now carry the actions: after a sign-in
with the wallet's passkey, "A Google account will be able to open this wallet from …" has **Cancel this link** and "A
sign-in method was added: …" has **Remove it**, proved by that passkey. It is the spec's remedy for an unwanted or
stolen backup ("the owner removes it"), so it comes before every other linking piece (D1059 answer 6).

- **The offer (vault, `vault/login.ts` `Afterword`, `accountBanners`).** Only after a passkey sign-in whose answer
  was ordinary and carries its record (never the sign-up's own run), while the account, read on both NEAR providers
  and the same on both (`readPasskeyAccount`), shows the passkey as the root and its removal not in force, and while
  two more notices fit the follow-up channel
  (`PASSKEY_BANNER_NOTICES`, `FollowChannel.hasRoom`). One provider, a failed read or a disagreement: the banners
  from the vault's own RPC with no action (security review of PR 389), so one lying provider can neither hide a
  member nor relabel or redate one the owner then removes. Each banner's action gets a `PasskeyChangeProve`
  (`@hana-id/core` `relay.ts`): the root and member identity keys, the account's epoch, a fresh salt, an end time
  (`PASSKEY_PROOF_TTL_MS`, 10 minutes on) and the passkey's credential id. A removal waiting still allows it (the
  contract's `unlink_identity` and `cancel_link` take the root's proof until it is in force).
- **The window (`auth/email-page.ts` `startChange`, `promptPasskeyChange`; `passkey-device.ts`
  `linkChangeChallenge`).** The passkey step hands the vault's last word to `/login/email`'s follow-up mode, which
  shows it. Cancel goes straight to the prompt; Remove first shows D881's confirm with "Confirm with your passkey
  first." (D1039's line) in place of Google's or email's check line, then "Remove it" prompts. The click asks for that
  credential only (`allowCredentials`), over the ordinary challenge the window builds itself from this build's
  signer, the login's scope and `linkChangeNonce(…, action, root, member, epoch, salt)` for the action the button
  names (`cancel` or `unlink`). While the sheet is up: "Cancelling the link" or "Removing …" with "Use your passkey."
  (W2). A closed sheet shows the banners again with nothing written; a set-up fault, no WebAuthn or an end time too
  close is "Nothing changed … Try again later." and the vault is told not to wait (`keep`).
- **The check (vault, `passkeyChange`).** The answer must match one offered action under
  `checkRemovalAnswer` (D1037's: the same credential and `sub` as the sign-in, the env's passkey domain and the auth
  origin, the nonce's 32 bytes, the end time); no match sends nothing and stops with `passkey_mismatch` ("Wrong
  passkey.") or `token_invalid`. Then `POST /v1/link/cancel` or `/v1/link/unlink` with the proof as `jwt` (P5-b,
  unchanged; the API and the contract judge it again), then both NEAR providers' `get_account`, read as `linkLanded`
  does (up to `LINK_LANDED_READS` times, `LINK_LANDED_GAP_MS` apart, unless the API refused, so a provider a block
  behind doesn't turn a success into "We couldn't check"): only a member gone on both is `done` ("Link cancelled", "The … was removed", the partner's `linkChanged` `removed`); the API's word
  alone, a provider down or a lost answer that did not land is `unchecked` ("We couldn't check …"). A contract
  refusal is `link_refused`; `sign_in_removed` (the passkey's removal came into force meanwhile) reads as nothing
  sent. An unlink signs out every session on the path, this one too (the contract's rule; the existing line says so).
- **Passport Home** gives a passkey viewer the "Sign in to this app the way you signed in here, and choose …" lines
  (`home-sign-ins.ts` `pointerFor`), as for any wallet.
- **Tests**: `packages/web/test/vault/passkey-banner-change.test.ts` (the offer, both actions end to end through the
  fake contract, every doubt and outcome), `packages/web/test/auth/email-banner-passkey.test.ts` (every screen,
  the challenge per action, one press), `packages/core/test/passkey-banner-change-protocol.test.ts`,
  `home-sign-ins.test.ts`, `apps/e2e/tests/passkey-banner-change.spec.ts` (Chromium: each answer checked by the
  vault's own `checkRemovalAnswer`), `passkey-home.spec.ts`.

**Address impact: none.** No path, key or derivation input changes; no contract or API change.

### Removing a passkey: the API and the email issuer (D1021; built, unreachable in every env)

The second part of the removal (the first is the contract's, above). Code: `apps/api/src/retire.ts` (the three
routes), `link-views.ts` (`retirement` in the two reads), `views.ts` (`retire_delay_ms`), `session-use.ts` (the
cut-off flag), `panics.ts` (the new refusals), `relayer-config.ts` and `scripts/lib/contract.ts` (the two methods in
the session pool); `apps/email-issuer/src/handlers.ts` (the notice route, the notices at issue, the identity-key
index), `commitment.ts` and `layouts.ts` (the two actions), `mail.ts` and `removal-text.ts` (the texts; the date rule itself is `packages/core/src/removal-text.ts`, shared with Home's list, D1023), `chain.ts`
(`retireDelayMs`, `accountOnBoth`), migration `0006_removal_notices.sql`; `scripts/lib/admin-passkey-removal.ts`.

```
window / vault page ── POST /v1/link/retire {jwt, epoch, salt} ──▶ API
   API: gate → proof (token or passkey) → chain rules → limits → relay retire_root (session pool)
   API ── EMAIL_ISSUER binding: POST /v1/email/removal-notice {scopeId, rootSub} ──▶ issuer
   issuer: get_account from two RPC providers (must agree) → other active email members
           → identity key → sub (email_identity_keys) → address (user_emails) → one mail each (removal_notices)
```

- The gate that keeps it all off is one read: `get_config().retire_delay_ms`, which only a v7 contract has, behind
  the `PASSKEYS` switch at the API.
- The burst alarm (D1060, `removal-alarm.ts`): after each relay that succeeded, the API counts it in one env-wide
  RateLimiter object (`removal-alarm`: requests by hour, day and week, cancels by hour and day, disputed cancels by
  day, current and previous window; its `tally` method counts and names the levels reached on a sliding estimate, with
  the window start on its own clock; `markWindows` marks that window), and writes a `passkey_removal_burst` security event
  (migration 0049) per counter, level and window (and one `counter: unavailable` event an hour when it can't count);
  the admin feed emails it to the security alias. Levels from the var
  `REMOVAL_ALARM` (manifest `removalAlarm`, `@hana-id/env/removal-alarm`). Alert only. Phase 2 (a contract counter
  read by the watchdog, layout v8) is planned, not built.
- The API and the issuer already had one binding, issuer to API (`IssuerRpc`, read only). This adds the other
  direction, API to the issuer's default entrypoint, for the notice request and, since D1231, the check before a new
  wallet ("One wallet per person" below). `gen` writes it whenever the manifest has `emailIssuer` (`operations.md`).
- A code for a removal is an ordinary `link_change` code: the same challenge, limits and token, with two more
  values of `action`.
- Not built here: the pages (the window's and Home's removal screens), the vault and SDK parts, and a watcher of
  the chain's `root_retiring` events.

### One wallet per person: the API's side (D1231; `apps/api/src/one-wallet.ts`; built, off)

A person signs in with Google, later with the email code of the same address, and must land in the same wallet. The
email issuer knows which Google account and which address belong together (its side: D1230); NEAR knows which sign-in has a
wallet; only the API knows what it sent. So before the API relays the first sign-in of a wallet, it asks:

```
POST /v1/login ─ every other check ─┬─ the app's quota
                                    └─ issuer: wallet-check {marks, joins, markId} ─▶ mark written, or refused
   both yes ─▶ relay ─▶ wallet-result has_wallet | not_sent | (nothing: end unknown)
hourly (:31) ─ wallet directory ─▶ issuer: wallet-import
```

- **Two at the same moment.** The mark is written before the relay, in one transaction with the look for the other
  sign-in's mark: of two, one is refused. A mark is taken back only by its own attempt, and only when nothing was sent.
- **Refused is free.** A sign-in the check refuses gives its place in the app's quota back before it is answered; the per-IP
  count stays (D1242).
- **Who isn't asked.** A login without a link whose wallet NEAR shows: no call, no wait, whatever the state. The switch is
  read beside the chain reads and waited for only where it is needed. Two logins of people who have a wallet are asked
  about: one that links another sign-in, and one while NEAR can't be read (the issuer lets in whom it knows).
- **Adding a sign-in** (`/v1/link`, `links.ts`, D1234) goes through the same check: the added sign-in is marked, joining the
  account's root. While the switch is `on` an account without a wallet takes none (read at the final block on both NEAR
  providers). The link then waits a day: no result is reported, and the hourly job says "has a wallet" once it started.
- **The doors beside `/v1/login`.** `/v1/sessions`, an unused session at `/v1/derive`, and Passport Home open wallets that
  exist and never a new one, in every state. What is made straight on the contract without the API is out of reach.
- **The switch** is one row in the API's D1, read fresh for each new wallet (20 s at most between read and use), and
  changed by staff only. Turning it on hands the issuer the sign-ins that went out unchecked, closes the door for about a
  minute for the last of them, and then opens it (`operations.md` "One wallet per person"). It is refused while the contract has
  unrecorded wallets, and the first time also until the hourly job has sent the directory's older sign-ins. A scope made while it is on is `complete`: every
  wallet of it is known, and the issuer needs no read of NEAR there.
- **Trips** (D1246). A new person nothing stands against costs one trip to the issuer's database and no read of NEAR: the mark is tried
  before anything is looked up, in a scope that isn't `complete` only for an email sign-in, and only while no Google account is known at its address.
  A login that links has the link's own NEAR reads beside the other chain reads, judged after them as before.
- **When something is missing**, a new wallet or a link waits and everybody else signs in: the issuer down, the binding gone, an
  answer after 2 s. In report nobody waits: the same is tried beside each sign-in that is sent, and counted (`would:unavailable`). When the API's D1 is down nobody signs in, as before.

### One wallet per person: the sign-in (`packages/web/src/vault/one-wallet.ts`, `vault/login.ts`, `auth/email-page.ts`; built, off)

What the vault and the sign-in window do while `GET /v1/app` says `oneWallet: true`. Off, the requests, their order and
every screen are as before; the only new request is the head start (`google-seen`, in the table of connections above), which nothing waits for.

1. **Side by side.** A Google sign-in that NEAR shows no wallet for sends its login at once, with `ahead: true`, while
   google-match runs. An app without email sign-in asks google-match too then (instead of only google-record). Who has a
   wallet signs in as before, with no added wait: neither the login nor the window waits for anything new.
2. **Only the login's answer opens a wallet.** google-match's `check: 'clear'` lets the window leave early, no more. Until
   that or the login's success, a new person's window stays, because it may have to ask something.
3. **The API's refusals** (`api.md`, `POST /v1/login`; nothing was sent to NEAR, so the same session and token go on):

   | Answer | What happens |
   |---|---|
   | `other_sign_in_has_wallet`, email | google-match's answer: a link that joins the wallet, with the screens of step 4 above; in an app without email, "This email already has a wallet" |
   | `other_sign_in_has_wallet`, Google | "Sign in with Google", in the same window |
   | `other_sign_in_in_use` | "Continue with Google" or "Continue with email", in the same window |
   | `google_address_needed` | google-match stores the address, and the login is sent once more, never twice. Google hasn't confirmed the address: the window says so |
   | `google_wallet_unknown` | "Used Google here before?" **No**: sent again with `noGoogleHere`. **Yes**: Google in the same window; without Google in the app, Passport Home |
   | `match_first` | waits for google-match, then sent without `ahead` |
   | `wallet_check_unavailable` | sent once more after 2 s, then "try again" |

   A method the app doesn't offer is never named with a button: the window says that this email can't sign in here yet. The
   partner's page never learns the reason: once the check has said something about the person's other sign-in, an error
   about links, methods or the email step reaches it as the plain `login_cancelled` (`api_unavailable` when the window had
   already left), any other failure of the check as `api_unavailable` with no reason (`forPage`). `google_address_needed`
   and `match_first` say nothing about another sign-in: only their own failure is made plain. An app without email login
   hears `loginProgress` `chain` once per attempt and never `linking`.
4. **An app without email** never shows an email sign-in. "Link and continue" calls google-match again with
   `confirmed: true`, which may answer with a code to type; **No** goes back to the sign-in choices, with no wallet. Where
   the two can't be joined, the window points to Passport Home (`/home`).
5. **The other sign-in, in the same window**, runs on a leg of its own (core `passkeySwitchLeg`: a new first slot and
   follow-up key, the same relay key, session and time limit), as after a passkey window's "Use another way". At most 3
   changes and 6 refusals per sign-in. After one change more the vault waits for that leg's answer, then the window says
   to start again from the app. A sign-in left this way, or failed, has its google-match stopped, and no google-record
   follows it.
6. **A passkey's sign-up with an email backup** can be asked "Used Google here with the email you're adding?" about the backup. **No** sends it
   again; **Yes**, or a wallet found, ends the sign-up (the window says why, the page gets `login_cancelled`): it never
   goes on without the backup.
7. **Pages from before this** refuse the new notices as unreadable and end the sign-in; no wallet opens.

### One wallet per person: adding a sign-in (`packages/web/src/vault/one-wallet.ts` `sendLink`, `vault/login.ts` `PendingLink` and `passkeyLinkStep`, `auth/callback-page.ts` `addedGoogle`, `auth/email-page.ts`; built, off)

The two ways to add one: `hana.linkAccount()`, and the backup offered after a passkey's sign-in. Passport Home has none.
Off or in `report`, which a page can't tell apart, the screens, the requests and their order are as before.

1. **Google's address first.** The window asks Google for an access token (`openid email`, the account chooser), sends it to
   `google-seen` as it arrives, then asks for the ID token of that same account without a screen. Another account's token
   stops it (`google_account_mismatch`). When `tokeninfo` can't say whose token it is, Google is asked as before the check.
   The access token stays in the window, and never goes to the API; only the question of `google_address_needed` is answered
   to the vault with one, as at a sign-in, encrypted, and the vault makes no use of it there.
2. **The answers of `POST /v1/link`** (`api.md`). Nothing was sent to NEAR, so the same tokens are sent again:

   | Answer | What happens |
   |---|---|
   | `google_address_needed` | "Your Google email address is needed": Google once more, `google-seen`, the same body. Once. If `tokeninfo` then says that this very account's address isn't confirmed, nothing more is sent: "Google hasn't confirmed this email. Confirm it with Google, then try again." Unknown a second time for any other reason (another account picked, Google down): "try again" |
   | `google_wallet_unknown` | "Used Google here with the email you're adding?" **No**: the same body with `noGoogleHere`. **Yes**: "This email already has a wallet here. Use another one." A wallet that has a Google sign-in, waiting or not, is asked "Used another Google account here with the email you're adding?" instead (`another`): its owner has used Google here |
   | `other_sign_in_has_wallet`, `link_refused` (`has_wallet`, `already_linked`) | "This email (or: Google account) already has a wallet here. Use another one." |
   | `other_sign_in_in_use` | sent once more after 8 s (`IN_USE_WAIT_MS`), the window still saying "Finishing sign-in…"; then "Try again later." It comes to everybody who adds a second sign-in within about 7 s of using the first: the email service wants a final block 5 s later than that use |
   | `link_pending`, from here (while the check is on; off, it ends the add as before) or from `verify` | "This sign-in method was added to a wallet recently…"; at `verify` with the address field, for another one |
   | `wallet_not_open`, `near_unavailable`, `wallet_check_unavailable` | sent once more after 2 s, then "try again" |

   Each of these happens at most once per add: four requests at the most.
3. **Every stop has a Close button**, and the partner's call is answered when the window has gone (at most `AFTERWORD_MS`), as
   for a passkey's backup: the page closes the window as soon as the call fails. A window closed in one of the waits ends
   the call like any closed window, and nothing more is sent. The backup offered after a passkey's sign-in has no call to
   end: closed in a wait, it is still sent, as the person had confirmed it with the passkey.
4. **The partner's page** hears a plain `login_cancelled`, or `api_unavailable` for "try again" (`forPage`). `link_refused` with
   `has_wallet` or `already_linked` reaches it as before, unless the check had already said something about the person's
   other sign-in. A passkey wallet's `link_unknown` (the answer was lost) reaches it always.
5. **A passkey's sign-up with a backup** goes through `/v1/login` (step 6 above). Its stops have the same words and the
   Close button.

### EVM transaction preview: core engine (D976 phases 1, 3, 4 and 5; built, called only by the approval window behind its switch)

The EVM transaction preview: when the approval window can't say exactly what an EVM transaction does, it tries the
transaction out on a copy of the network first and shows what that run moved, as an estimate beside the exact card.
Phase 1 is the engine (this section), phase 3 its permissions (read from the contracts' own state, shown as "You
allow"), phase 4 its collectibles (each item read from its collection's own state, D1076), phase 5 a silent double-check of
every exact card (D1096: below, `expect.ts`); phase 2 is the window's part, behind a manifest switch that is **on in sandbox-dev's manifest only**
(D1076, from its next page deploy; off in every other env: "EVM transaction preview: the approval window" below). The engine is `@hana-id/core/evm-preview` inside the
repository (`packages/core/src/evm-preview/`, pure, `fetch` injected), not in the root entry and left out of the
published build (`tsconfig.build.json` excludes it, as `src/passkey`); a test checks that only its tests, the probe
script, the approval window's preview code (`packages/web/src/auth/preview/`, `approve-page.ts`), the build's env
check (`gen-envs.ts`) and their tests import it; the auth Worker's config generator (`apps/api/scripts/gen-wrangler.ts`)
and deploy:env's pre-flight (`scripts/lib/deploy-env.ts`) take its pinned Permit2 table (`PERMIT2_CODE_HASHES`,
`permit2-pins.ts`) and its list of pins awaiting the Tech Lead's re-derive (`PERMIT2_PINS_AWAITING_TECH_LEAD`,
counted as no pin; the pages' build refuses to run while a chain in `PREVIEW_CHAINS` is on it) and nothing else.

| File | What |
|---|---|
| `types.ts` | `PreviewRequest` (chain, the user's address, the decoded transaction exactly as it will be signed), `PreviewRun` (`ok` with every balance read before and after, the fee charged and every permission read before and after (`PermissionChange`: an ERC-20 `allowance(user, spender)`, a Permit2 allowance (amount, expiry), an operator for all of a collection, and since phase 4 a single item's `getApproved(id)`), every item read before and after (`ItemChange`: an ERC-721 item's owner, an ERC-1155 item's count held by the user) and every collection count its items account for (`CountChange`, phase 4); `partial`, the same but the logs show a change it doesn't measure; `too_many`; `reverted` with `revert`, `out_of_gas` or `insufficient_funds` and the contract's reason when it decodes as plain text; `unavailable` with why and, since phase 5, `cause: 'transaction'` when the transaction itself stopped the run;
`disagree`), the `PreviewSource` swap point (`run` never rejects), `PreviewTransport` |
| `source.ts` | `previewSource({ chainId, endpoints: [a, b] })`: two providers that must agree. Per provider at most 4 calls, each raced against the caller's signal: its latest block; block N (the lower of the two, only from the one ahead; another block at that height is `stale`); round 1; round 2 only when the logs nominate a token, a permission or an item not yet read (`too_many` only when each provider's own nominations are over 20 tokens, over 20 permissions or over 20 items (`MAX_ITEMS`, phase 4); one alone: unavailable; round 2 must name no permission or item it didn't read). Gas (D1102): a transaction whose gas limit is above the chain's `maxTxGas` (`limits.ts` `MAX_TX_GAS`, carried in each `PREVIEW_CHAINS` / `PREVIEW_CANDIDATE_CHAINS` profile beside the block time: Sepolia 16,777,216, EIP-7825's 2^24; Base Sepolia and OP Sepolia the same, from the largest gas limit seen in recent Base Sepolia transactions (16,700,000) and the OP Stack following Ethereum's limit, at or under what the chain accepts; Arbitrum Sepolia's 32,000,000, Nitro's per-transaction limit, in its candidate profile; Sonic testnet's 16,777,216 in its candidate profile, the engine's own, the chain having no such rule) is refused before any call, `unavailable` with `cause: 'transaction'`, because some providers silently give a simulated call less gas than it asked for (PublicNode and dRPC cap at 50,000,000 on Base Sepolia) and a contract reading `gasleft()` could then behave one way only in the test run. Every call of a round therefore asks for at most `maxTxGas` (each read at most `maxReaderGas(family, slotNumbers)`: 6.7 million, 6.81 million on Sepolia with the slot query, 8.8 million on an Arbitrum chain), and the whole round (user's call at the limit, both reads at their largest) fits in the chain's lowest provider cap (`providerGasCap`: `LOWEST_PROVIDER_GAS_CAP`, 50,000,000, the lowest cap seen, a provider taking one request's calls from one pool; on Sonic testnet `PROVIDER_GAS_CAPS`' 31,000,000, Sonic Labs' endpoint's silent cap, measured 2026-12-21: a pool of 31,000,000 a request, counted on the gas charged, and at most 31,000,000 a call; on Sonic mainnet its 40,000,000, Sonic Labs' silent cap a call there (PublicNode's 50,000,000); the round on either is 30,177,216), checked when the source is built (`roundFitsProviders`). The block check keeps room for every cap too: the transaction's gas limit plus twice the reader's gas at 60 queries (13.4 million gas reserved since phase 4; 13.62 million on Sepolia, 61 queries). When either provider's round 1 says "insufficient funds" without naming the account (anvil's and the spec's texts) and neither is unavailable, each such provider's `eth_getBalance(user, N)` decides (one more call, within the 4): short of the value plus gas limit × fee cap, "would fail, short of funds"; otherwise unavailable. Chains: Sepolia and Base Sepolia only (`PREVIEW_CHAINS`); a mainnet, another chain or contract creation is refused before any call, and so is a base block whose fee recipient is the user. Phase 6's candidates, OP Sepolia, Arbitrum Sepolia and Sonic testnet (`PREVIEW_CANDIDATE_CHAINS`), only with `probeCandidate: true`, which only the probe passes (web tests check the pages' source never names them or their chain ids). The staff mainnet demo's table (`PREVIEW_MAINNET_DEMO_CHAINS`: Base mainnet, 8453, Ethereum's family, a simulated block the base block's + 1 s (blocks come about 0.2 s apart, timestamps in whole seconds), `maxTxGas` 2^24, its block's 40,000,000 the round's bound, a 25-block gap between the providers' latest, `MAX_BLOCK_GAPS`, against the shared 8; and Sonic mainnet, 146, Sonic's family as Sonic testnet, a simulated block always the base block's + 12 s with no `time` sent, `maxTxGas` 2^24, the round under Sonic Labs' 40,000,000, a 3-block gap, `MAX_BLOCK_GAPS`, about 5 s of its real blocks at about 1.7 s each, proposed before the probe's cadence on the real pair) only with `mainnetDemo: true` (read only as the options' own field, as `probeCandidate`: a polluted prototype asks for neither), which only the probe and the demo's window pass; `PREVIEW_CHAINS` and `isPreviewChain` stay test networks only, and only a manifest's `evm.mainnet.preview` block switches a mainnet on (sandbox-dev's alone has one). Each profile has a family (`ChainFamily`, D1107): `'ethereum'`, `'sonic'` for Sonic testnet and Sonic mainnet (below, in `request.ts`), or `'arbitrum'` for Arbitrum Sepolia, whose rounds use the Arbitrum reader, the sequencer (`ARBITRUM_SEQUENCER`, `0xA4B0…6572`, Nitro's `BatchPosterAddress`) as the fee recipient whatever the base block's `miner` (a block made from a delayed message names its L1 sender), and the base block's `l1BlockNumber` read strictly (refused if absent; two providers reporting different ones: stale). The block-room check uses the family's read size. Phase 5's `cause: 'transaction'` (no result because of the transaction itself, so the window says so on a double-check): a gas limit above the chain's `maxTxGas` (D1102) or too near the block's (no simulation made); an ERC-1155 log from or to the user not in its standard shape; a token the call's own `Transfer` nominated whose balance can't be read, or a listed token the call left unreadable (read before, not after); an answer over 512 KiB to a simulation request. The first three count only when both providers say so (round 2 counts as the transaction's only the tokens each provider itself nominated in round 1, or listed ones); an oversized simulation answer from either provider is enough (`both()`; the security review of PR 455: a call padding its logs to the byte could otherwise put one answer just over the cap and one just under, and reach silence; one provider alone can force at most a false amber line). Since D1100 also both providers failing the test run itself after answering the block reads normally (each timed out, refused it with an error answer, or failed at the HTTP level: `both()`'s `simulation`); one failing stays without it, as do an unsupported method, a broken answer, a stale block or a failure before the test run. Since D1101 a pinned harmless note (`harmless-notes.ts`: WETH9's `Deposit` at its address on Sepolia and Base Sepolia, its code hash pinned and checked by the probe) doesn't make the run partial when the contract's balance read for the user rose by exactly the logged amounts (`measure.ts` `harmlessLogs`) |
| `request.ts` | One round = one `eth_simulateV1` request, one simulated block on N: reader, the user's call, reader, each read from its own fresh sender funded for its own call plus the same headroom (so `BALANCE(ORIGIN)` reads alike). Validation on; the transaction's own gas, fees and nonce (the user's nonce overridden to the transaction's, never their balance); block N + 1 with N's fee recipient and gas limit, N's timestamp plus the chain's block time, N's base fee capped at the transaction's fee cap, a fresh random `prevRandao` (the same for both providers); `traceTransfers` on. On an Arbitrum chain (D1107): the Arbitrum reader, the sequencer as fee recipient, no `prevRandao` sent (Nitro reads 1 whatever is sent) and each read 2,100,000 gas more (`ARBITRUM_READER_EXTRA_GAS`: two ArbSys calls of at most 50,000, and room for the L1 data fee Nitro takes out of a call's gas before it runs). On a Sonic chain (Sonic testnet, a candidate, probe only): no `time` sent, since Sonic's simulation ignores it and always makes the simulated block the base block's time + 12 s (`SONIC_SIMULATED_BLOCK_SECONDS`; the profile's block time must be 12, `previewChain` refuses another), and exactly that time is required in the returned block and both readings, so a provider giving any other time fails closed (`malformed`); the reader is the Ethereum program byte for byte and every other check is Ethereum's (the zero-address `miner` as fee recipient). Sonic charges a call its real use plus a tenth of the gas it left unused, rounded down (`chargedGas`), in a run as on the chain: the fee from the run's gas used is what leaves the account, and the out-of-gas test (gas used = gas limit) still holds |
| `reader.ts` | The reader: hand-assembled EVM code placed by a state override at a fresh random address. It returns the block as the EVM sees it (chain id, the base block's hash, number, timestamp, base fee, fee recipient, `prevRandao`, gas limit, `BLOBBASEFEE`), the user's coin balance, then each query in the calldata (7 words: the contract, the selector, the argument and answer sizes, up to 3 arguments; 4 words out: a flag and up to 3 answer words): a token's `balanceOf(user)`, `allowance(user, spender)`, `isApprovedForAll(user, operator)` or Permit2's `allowance(user, token, spender)`, and since phase 4 (the code unchanged, only new queries) an ERC-721 item's `ownerOf(id)`, an ERC-1155 item's `balanceOf(user, id)` and a single item's `getApproved(id)`, the id a whole 256-bit word (a STATICCALL with at most 100,000 gas; the flag says whether it answered exactly the expected size; with the flag set, unused answer words must be zero). On a chain marked `slotNumbers` (Sepolia), one more query, last, calls `SLOT_READER_CODE`: 9 bytes that answer SLOTNUM, placed by the same override at a fresh random address of its own, so where the opcode is missing only that query fails; the reader's own code is unchanged, and every other request holds nothing about slots. Since D1107 a second program, `ARBITRUM_READER_CODE` (223 bytes, pinned in its test; `readerCode(family)` picks it; a Sonic chain gets the Ethereum program), for an Arbitrum chain, where NUMBER is the L1 block number, BLOCKHASH reads L1 and BLOBBASEFEE fails the whole call: the same header words and the same query loop byte for byte, but word 1 is ArbSys's (0x64) `arbBlockHash(arbBlockNumber() - 1)`, word 8 ArbSys's `arbBlockNumber()` in place of the blob base fee, and word 2 still NUMBER; each ArbSys STATICCALL has at most 50,000 gas and must succeed with exactly 32 bytes, or the reader reverts (the run unavailable). The assembler pushes two-byte jump targets once a program passes 255 bytes (neither does) |
| `parse.ts`, `measure.ts` | Strict reading of answers (the decoders' JSON parser: duplicate keys refused; exact ids, shapes and hex; 512 KiB at most); every override checked in the returned block and in both readings (`BLOBBASEFEE`, not overridable: non-zero and the same in both); a `slotNumber` (EIP-7843) a provider gives must be readable (absent or null counts as none) and two different ones for one base block are `stale`, on every chain; on a chain marked `slotNumbers` in `limits.ts` (Sepolia only) at least one provider's base block must have one (else `malformed`, before any run), the returned block's must be that + 1, and so must SLOTNUM in both readings (the reader's last query: another number or a failed read is `malformed`); on an Arbitrum chain (D1107) instead `arbBlockNumber()` = N + 1, the base block's hash from `arbBlockHash`, NUMBER = the base block's `l1BlockNumber`, PREVRANDAO = 1 and COINBASE the sequencer, each in both readings, and no blob base fee; the fee = gas used × the price paid in the simulated block; a listed or `Transfer`-nominated token that can't be read makes the run unavailable, an emitter that can't be read is left out (the run is partial anyway); a permission is checked for its shape (an operator 0 or 1; Permit2's amount under 2^160, expiry and nonce under 2^48) and one that can't be read is left out, so its log keeps the run partial; phase 4: an owner word above 160 bits is a failed read, and a failed read counts as "no owner" (or "nobody approved") only before when the item's first ERC-721 `Transfer` in the run is a mint, or after when its last is a burn, otherwise the item is left out and the run partial; a collection's own count (`balanceOf(user)`) whose change equals the net of its read items is accounted for (no token row, D2 of D1076), otherwise it stays a token row and the run partial; "short of funds" when the provider's message names the user's address, `maybe_short` (the balance check above) when a funds error names nobody, intrinsic gas always the user's, every other error "unavailable" |
| `discover.ts` | ERC-20 `Transfer` logs (3 topics) that name the user nominate tokens to read; the coin's own logs don't (`isCoinLog`): a simulator's synthetic ones, from exactly `0xEeee…EEeE`, and the real ones a chain with EIP-7708 writes for every coin move of more than 0 between two accounts, from exactly the system address `0xffff…fffe` and in the EIP's one shape (Ethereum's Glamsterdam upgrade: Sepolia since 2026-10-06, Hoodi since 2026-12-15, no mainnet date yet). The coin is read before and after every call, so neither form is ever an amount and both at once count nothing twice. `unmeasuredChange`: any log naming the user's address in any topic other than an ERC-20 `Transfer` (approvals, operators of ERC-721/1155/777/6909, collectibles, ownership, roles, a wrapped coin's `Deposit`/`Withdrawal`), or a standard event it can't attribute, makes the run `partial`; `nominateEmitters`: the contracts that emitted such logs are read too (round 2), and left out if they can't be read. Phase 4: an ERC-721 `Transfer` (4 topics) from or to the user nominates the item's `ownerOf(id)`; an ERC-1155 `TransferSingle` or `TransferBatch` from or to the user its `balanceOf(user, id)` (a batch only in its canonical encoding of two equal arrays of at most 20, its length checked before anything is parsed; since the security review of PR 419 (`unreadableItems`), a batch from or to the user declaring more than 20 ids, zero values counted, makes the whole run `too_many` (each provider's own, as for every cap), and any other ERC-1155 log from or to the user that isn't in its standard shape makes it `unavailable`, so no row shows beside a send it couldn't read; the user only as the operator nominates nothing and stays partial); an ERC-721 `Approval` (4 topics) by the user its `getApproved(id)`. Such a log stops making the run partial only when the read agrees with it (`coveredItems`): an ERC-721 owner after equal to the last `Transfer`'s `to` (a burn: no owner), an ERC-1155 count change equal to the logs' net, an item approval after equal to the last `Approval`'s approved (its data empty). Nothing a collection says about itself is read: no `tokenURI`, `uri`, `name` or `symbol` (D1 of D1076; a test checks the engine's source for those selectors). Phase 3: an `Approval` (3 topics) or `ApprovalForAll` by the user nominates the emitter's `allowance(user, spender)` or `isApprovedForAll(user, operator)`, and Permit2's `Approval` or `Permit` by the user, only when emitted by Permit2 itself (`0x000000000022D473030F116dDEE9F6B43aC78BA3`), its `allowance(user, token, spender)` (`nominatePermissions`); such a log no longer makes the run partial once its permission was read and the read agrees with the last log for it (review M1 of PR 270: the log is used only to distrust the read): an ERC-20 `Approval`'s one-word value equal to the allowance after, `ApprovalForAll`'s flag equal to the operator after, Permit2's logged expiry (0: the block's time, as Permit2 stores it) equal and its amount no larger (Permit2's `transferFrom` spends with no log). A contract that logs a grant its own view hides stays partial. A change with no log at all is not seen (D976's known gaps). Amounts never come from logs, and neither do permissions: each is read from the contract before and after. `revertReason`: an exact `Error(string)` of display-safe text, cut to 120 characters |
| `expect.ts` | Phase 5 (D1096; an ERC-721 collection's own count may fall by the items the card sends, for an item whose owner couldn't be read: no false red): `cardPromise(summary, decoded)`, the exact card's promise in raw units read from the transaction itself, paired one to one with the card's rows (a coin send; a listed token's `transfer`, `transferFrom` from the user, `approve`, `increaseAllowance`; a collectible's transfers and `setApprovalForAll(true)` on a known contract), or `null` when any row doesn't pair (then no double-check, never a guess); `cardMismatch(promise, run)`: more leaving (coin: before − after − the fee counted, above the card's; any token or item leaving the card doesn't name, or more of it) and more allowed (an allowance grown past the card's; any operator, Permit2 grant or item approval to someone new the card doesn't name). Less leaving and anything arriving are not a mismatch |
| `agree.ts` | `agreeRuns`: either unavailable → unavailable (with `cause` only when both are, with the same cause); different outcomes (complete against partial too), base blocks, gas, fee, any balance, permission, item (its id, owner or count) or accounted-for collection count read → disagree; both fail → would fail |
| `view.ts` | `previewKind` (phase 5: `'estimate'` where the exact card is absent or says "and maybe more", `'check'` where it says exactly what moves and pairs with a promise, else `null`), `previewWanted` (either) and `previewView`. On a check window the view is silent (no line, no row) while loading, for a complete run matching the card, and for a provider's fault; a mismatch gives `more_leaving` / `more_allowed` (danger) with the run's rows, `not_tried` (amber) a no-result caused by the transaction and a partial run matching the card (a change it couldn't read; the security review of PR 455), `notTriedView` that line alone for Approve's re-check, and "would fail", "short of funds", "too many", "didn't agree" as on every window. Otherwise: estimated rows (`EstimatedMovement`, `basis: 'estimate'`, smallest units, token names only from `known-tokens.ts`) permissions (`EstimatedPermission`, `direction: 'allow'`, via a token, Permit2 or a collection, the spender, the amount or `null` for no limit, Permit2's expiry (not shown), `emptyBalance` (a token's own allowance on a token whose balance was read as 0 before and after): a row only when an allowance grows, a Permit2 allowance is non-zero and grows or lasts longer, an operator is newly given, or (phase 4) a single item's approval is given to someone new), collectible rows (phase 4: `token.kind: 'collectible'` with its collection, the item number as a decimal string, ERC-721 or ERC-1155, and a name only from Journear's list (`kind: 'collectible'`; none listed today), never from the collection; an ERC-721 item is a row when the user owned it before and not after (out, 1) or the reverse (in, 1), an ERC-1155 item by its count's change) and line codes (`loading`, `unavailable`, `nothing_found`, `would_fail`, `would_fail_funds`, `disagree`, `too_many`, `not_measured`, `more_leaving`, `more_allowed`: a permission beside an exact card that says "and maybe more", danger), no sentences yet (phase 2 words `nothing_found` as "no coin or token balance change found"). `complete` on the view and on every row (`CompletePreviewView` / `PartialPreviewView`): true only for a complete run. A call whose selector may change something other than a balance (approvals, permits, Permit2, `transferFrom`, ERC-721 and ERC-1155 transfers) is previewed and always partial, never skipped (kept in phase 4, D4 of D1076). Phase 1 applies only where the exact card is absent or is one coin row "and maybe more" leaving; any token leaving, or more coin than that row, is `more_leaving` (danger, first); a partial run adds `not_measured` and is never `nothing_found`, and neither is a run with a permission or a collectible row |
| `transport.ts` | `fetchTransport(url)`: https (plain http to the loopback only), POST with `credentials: 'omit'`, `referrerPolicy: 'no-referrer'`, `cache: 'no-store'`, `redirect: 'error'`; the answer read up to 512 KiB |

Tests: `packages/core/test/evm-preview/` (requests byte for byte, every refusal of the parser, the reader's pinned
code, two scripted nodes end to end, a seeded fuzz of broken answers, seeded properties for the agreement rule and
the view) and the anvil lane `packages/core/test-anvil/evm-preview/` (verify's `anvil-preview` step): Solidity
fixtures (`fixtures/src/Fixtures.sol`, compiled and checked in as `artifacts.json`, with a freshness test) for a coin
send, a listed token, a swap through a router (checked against the real transaction afterwards), fee on transfer,
rebasing (listed: caught; unlisted: the documented gap), lying logs, a red pill per zero value, a time switch (the
documented gap), revert, out of gas, insufficient funds (anvil doesn't name the account: unavailable), an unknown
call with coin (window B: `more_leaving`), an unreadable token, too many tokens, the base block alignment, a tampering
provider and one ignoring an override; and, after the security review of PR 230 (D976), an unlisted token's approve
and a collectible's transfer (previewed, partial), an operator granted and a multi-token moved under unknown names
(partial), a token returning its reader's origin coin (no row), and the user as the fee recipient; after its
re-review, a drainer named `transferFrom` using an old approval (every USDC leaving shown), a listed token's own
approve (the exact card: no preview), an ERC-777 and an ERC-6909 operator, ownership, an ERC-6909 transfer and a
role (partial; the emitter, no token, left out), a wrapped coin's deposit and withdraw (the wrapped token read), and
an owner changed with no log (the known gap: "nothing found"); for phase 3, a swap through a token that logs its
allowance going down in `transferFrom` (OpenZeppelin v4: complete, no "You allow"), a Permit2 permit inside a swap
(a stand-in Permit2 placed at its address; the real transaction then sets exactly what was read), Permit2's own
`approve`, an operator granted under an unknown name (read and shown), coin sent with a call that also gives an
unlimited allowance (`more_allowed`), a contract whose own `allowance` hides the grant its log names (partial, amber:
review M1 of PR 270; the window's red line stays), and not enough coin with anvil's unnamed error (the balance read: "short of funds"); for phase 4 (D1076), an item leaving by `transferFrom` (complete, no token row for the collection; the real transaction then moves exactly it), a marketplace buy (coin out, item in), a mint and a burn, a single item's `approve` (amber by its selector, D4), ERC-1155 batches out and in, a collection logging a transfer that never happens and one whose `ownerOf` hides a move (no row, partial), one moving two items and logging one (its count a row, partial), an `ownerOf` over the reader's 100,000 gas (left out, partial), an ERC-20 with an indexed amount (its balance row, partial), 21 items (too many) and 20 (every one a row), an honest ERC-1155 drain padded to 21 ids with zero values beside a bait token arriving (too many, no rows; at 20 ids both rows, the real transaction then taking exactly that), a collection calling itself "USDC" with a `tokenURI` (shown as "Collectible", never asked), and the documented gaps (an ERC-1155 logging another id, or nothing).
Set-up transactions wait for their receipt (`lane.test.ts`).
`scripts/evm-preview-probe.ts` checks two public endpoints by hand (`operations.md`). Phase 4's own unit tests are
`packages/core/test/evm-preview/collectibles.test.ts`. The coin's logs
(EIP-7708) are `packages/core/test/evm-preview/coin-logs.test.ts`, which also replays real Sepolia answers of two
different clients (reth and Nethermind, `recordings-sepolia-coin-logs.json`): a send, a send of nothing to oneself, a
WETH9 deposit and withdraw, a send to a new address, and what too little gas under the new prices gives. The slot number
(EIP-7843) is `packages/core/test/evm-preview/slot-number.test.ts`, over scripted nodes and recorded Sepolia answers
(`recordings-sepolia-slot.json`: the engine's own rounds as the probe recorded them, SLOTNUM read by reth and Nethermind);
on the anvil lane, whose EVM has no SLOTNUM, every run on the stand-in for Sepolia makes the nested call with NUMBER in its place (`lane.ts` `withSlots`), and one with the opcode missing. Phase 5's unit tests
are `packages/core/test/evm-preview/double-check.test.ts` (every exact card's promise, an honest run silent, a drain
beside each card red, every forced no-result, test networks only), and on the anvil lane a plain coin send to a
contract whose `receive()` pulls approved USDC (the red line, both rows) and its honest twin (silent). D1102's are
`packages/core/test/evm-preview/gas-cap.test.ts` (the values, every round's calls within the limit and the lowest
provider cap, one gas over refused with no call, the window's amber and quiet lines) and on the anvil lane
`test-anvil/evm-preview/gas-cap.test.ts` (a contract that fails unless it sees nearly the chain's limit in `gasleft()`
runs clean at exactly the limit; one gas more is not tried; a contract that stops only when `gasleft()` at its first
opcode equals a real send's, calldata and an access list included, runs clean in the run and one gas off fails: the
run starts the call exactly as a real send, since the engine sends the transaction's own gas limit and the node
charges the chain's own intrinsic gas). D1107's (Arbitrum Sepolia, a candidate) are
`packages/core/test/evm-preview/arbitrum.test.ts` (the profile and its gas, the reader pinned and its parts checked
against their signatures, the requests, an honest run on a scripted Nitro node and on a delayed-message base block,
every header word lied about once, a missing or differing `l1BlockNumber`, a Nitro node on an Ethereum-family chain and
the reverse) and on the anvil lane `test-anvil/evm-preview/arbitrum.test.ts`: anvil is not Nitro, so a stand-in ArbSys
at 0x64 (answering with NUMBER and BLOCKHASH) and a transport adding `l1BlockNumber` to headers and Nitro's
`prevRandao` of 1 stand in for it; a transfer (the real send then matches), a swap, an allowance and 16 nominated
tokens run clean, and no ArbSys, a lying one, a 64-byte answer, the wrong `prevRandao` or no `l1BlockNumber` are
unavailable. What the stand-in can't show (Nitro's L1 data fee, its real ArbSys, PREVRANDAO's constant) the probe
shows on the real chain. Sonic testnet's (a candidate) are `packages/core/test/evm-preview/sonic.test.ts` (the profile,
its 12 s rule and no Permit2 pin; the unused-gas rule against every number measured; the 31,000,000 room; the Ethereum
reader; no `time` sent; an honest run on a scripted Sonic node with the fee including the charge; another simulated
time, a wrong parent hash, NUMBER, COINBASE, PREVRANDAO or blob base fee, the two providers disagreeing on the gas
charged or a balance, and different base blocks, each failing closed; over 2^24 not tried; out of gas still found) and `room.test.ts` (a test-only profile whose round is over its chain's
provider cap is refused when the source is made). The mainnet demo's Base mainnet: `mainnet-demo.test.ts` (the table, both
mainnet Permit2 pins re-derived (off the awaiting list), every source without `mainnetDemo` refusing 8453 and 146 when made, a complete run on a
scripted Base node with a 40,000,000 block, each header word lied about once, disagreement, a block gap, over 2^24, no room
in the block). Its Sonic mainnet: `sonic-mainnet.test.ts` (the profile, as Sonic testnet's; `isPreviewChain(146)` false
and every source without `mainnetDemo` refusing it when made; its pin re-derived (off the awaiting list); the round under 40,000,000; a complete
run on a scripted Sonic node as 146 with a 50 gwei base fee and no `time` sent; the fee the gas charged, a tenth of the
unused gas in, at the price; a provider honouring `time` (any simulated time but + 12 s), each header word, a provider
without the unused-gas charge (and both without it: gas used under a plain call's charge is malformed, `measure.ts`),
another chain id and a block gap, each failing closed; over 2^24 not tried).
No anvil lane can act as Sonic (anvil honours `time` and has no unused-gas charge): Sonic's semantics rest on the
2026-12-21 measurements and the probe's real answers. Not built: phase 6's chains beyond the OP Sepolia, Arbitrum Sepolia
and Sonic testnet candidate entries (the steps to switch it on are in `operations.md` "Adding a chain to the preview"), and the move to the
server before mainnet (D976).

### EVM transaction preview: the approval window (D976 phases 2 to 5; built; on in sandbox-dev's manifest since D1076, off in every other env)

**The switch** is the manifest's `evm.preview` block (`envs/README.md`; `packages/env/src/evm-preview.ts`): per chain
(Sepolia 11155111 and Base Sepolia 84532 only, the engine's `PREVIEW_CHAINS`), the two public providers' endpoints
`rpc` and `rpcFallback` (https, no path, query or credentials; different origins, and outside `local*` envs different
registrable domains: two companies); testnet only, and there only in a `local*`/`sandbox*` env (D1076: the schema,
both generators below and deploy:env's pre-flight refuse it elsewhere, `evmPreviewDevEnvProblem`). Only sandbox-dev's
manifest has it (D1076, decision D3 of 2026-12-15: both chains, the design's providers), live from sandbox-dev's next
page deploy after the steps in `operations.md` "EVM transaction preview"; every other env is off. When a manifest has
it:

- `gen-envs` writes it into the pages' env as `evmPreview` (`HanaEnv`, chain id → `{ rpc, rpcFallback }`), after
  checking each chain and URL against the engine itself (`isPreviewChain`, `isEndpointUrl`), and that each chain it
  names has its Permit2 code hash pinned in core's `PERMIT2_CODE_HASHES` (`evmPreviewPinProblems`); `gen api`
  (`pages-wrangler.ts`, given the table by gen-wrangler's CLI) and deploy:env's pre-flight refuse the same, so a chain
  whose Permit2 code no person has checked never builds or deploys.
- The auth pages' CSP: `/approve`'s `connect-src` gains exactly the providers' origins, sorted, after the mainnet
  demo's balance origins (`pages.ts` `previewOrigins`, the build's meta policy), and the auth Worker's header policy
  the same from its `EVM_PREVIEW_ORIGINS` var (`scripts/pages-wrangler.ts` writes it; `apps/api/src/pages/host.ts`
  takes it only as a sorted, unique, space-separated list of https origins, http on loopback, else leaves it out
  whole and logs `preview_origins_misconfigured`). No other page changes. Without the block: no var, no origin, the
  policy as before.

**The slot** (`packages/web/src/auth/preview/render-preview.ts`; styles in `css/approval.css`): `renderApproval` asks
`ctx.preview(summary)` for a slot, placed right after the exact "What changes" card (or where it would be) and before
the address rows, plus an empty place at the end of the folded details. Only for an EVM transaction on a chain the
switch names (the engine's `previewKind`); contract creation, messages and other chains get none, and with the switch
off `ctx.preview` is never given. Since phase 5 (D1096) every ordinary transaction on those chains is tried, plain coin
sends included:

- **The double-check** (`previewKind` `'check'`: the exact card says exactly what moves: a coin send, a listed token's
  transfer or approval, a collectible's send or operator on a known contract). The slot is empty and hidden
  (`data-state="none"`, `previewSlot`'s `quiet`) from the first frame, with no loading line, and stays so while the
  run is out, for a run matching the card (less leaving or more arriving included) and for a provider's fault
  (timeout, refusal, error). A partial run (a change it couldn't read, such as an item's owner) gives the amber line
  below, never silence. On a mismatch it shows the "Test run" card with the red "more leaving" and/or "more
  allowed" line first and the run's rows under it, as on an estimate window; "would fail", "short of funds", "too
  many" and "didn't agree" show their amber lines as everywhere. When the transaction itself stopped the run (the
  engine's `cause: 'transaction'`), one amber line alone, no card: "Journear couldn’t try this out first. Approve only
  if you expected this from {App}." (the quiet line's sentence and the amber lines' ending, joined; "this app" when
  the name isn't shown). The red line turns the buttons red with D1049's switch on, as any red line does.
- **The estimate** (`'estimate'`: the exact card is absent or says "and maybe more"), unchanged. The slot holds in turn:

- the loading line ("Checking what this would do…", `role=status`);
- the "Test run" card, tagged "Estimate", its first line "Journear tried this just now without sending it. The real
  result can differ.", then its warning lines (red "more leaving" first; amber "would fail", "short of funds",
  "didn't agree", "too many", "may not show everything"; red "more allowed" with "more leaving"), then "You send",
  "You allow" (phase 3, below) and "You get" rows built like the exact card's
  but each named "Estimate: …" for screen readers, a listed token said as "Real USDC (on Journear's list)", or, with the logos switch on, "On Journear's list" for a bridged or wrapped one (D1244), with no
  check mark (the exact card's "checked by Journear" would vouch for an estimated amount), and, only for a complete
  run with no rows, "In the test run none of your coins or tokens moved, apart from the network fee. It can't see
  every kind of change.". Every outflow is in view, an unlisted one with its contract's row under it (which token
  leaves is what matters). At most 2 inflows are in view (the coin and listed tokens first, `IN_VIEW_INFLOWS`,
  `splitInflows`), with no contract rows: an arriving unlisted token's row carries a pointer for screen readers ("Its
  address is under “More details”.", or "is written out below/above" when the window already writes it out, as the
  program's row does for the program's own token). Past 2 (the Tech Lead's note on p3-6, 2026-12-09), the coin and
  listed tokens among the first 2 stay rows and the rest is one summary row that looks like many (`FOLD_VARIANT`,
  below): their discs overlapping (up to 4, else the first three and "+N"), "15 unlisted tokens" ("N more …" when
  arrivals are rows above it; "Not on Journear’s list", or "Some not on Journear’s list"), and "See all N ›"; the
  group's title then carries the whole count in a pill ("You get · 15 tokens", "coins and tokens" with the coin).
  Every inflow is listed again in a card of its own in the folded details ("Test run: everything
  arriving", also tagged "Estimate"), each unlisted one with its contract written out whole (D859: once on the
  window), whenever some aren't in view or an unlisted one's contract is written out nowhere else. The card is set a
  little tighter than the exact card, so with the cap reached the fee (and, since 2026-12-09, the account and the
  network in their block above the title: always) stay on the
  first screen of a 420 × 680 popup (the e2e spec measures it, Chromium). Phase 3: "You allow", between "You send" and
  "You get", every permission in view (listed tokens first, then unlisted, then collections) except allowances on
  unlisted tokens the user doesn't have (balance read 0 before and after): two or more of those are one summary row
  (review L3 of PR 270 and the Tech Lead's note on it): overlapping discs, "18 unlisted tokens", "Not on Journear’s
  list · you don’t have any of them", the strongest permission among them ("No limit" "on all of them" or "on some
  of them"; "up to" "5,000 units each"; "Limited" "a different amount on each"), "See all 18 ›"; screen readers hear
  "Estimate: You allow no limit on 18 unlisted tokens you don’t have; all listed under “More details”". All of them
  are listed with their addresses in a card of their own in the folded details ("Test run: allowed on tokens you
  don’t have"), so a spray of worthless tokens can't push the window's facts off the first screen. The group's title
  carries its whole count whenever it holds more than one ("You allow · 18 tokens"; "tokens" or "collections" when
  each is a different one, else "permissions"). A summary row is a button (`type=button`): it opens the folded
  details (when closed) and brings its card to the top, focused (`tabindex=-1`); it answers nothing, and it restarts
  the Approve guard (`PreviewSlotContext.onJump`, wired by `window-preview.ts` to the page's `onAdded`: the jump can
  bring anything under the pointer). `FOLD_VARIANT`
  (`render-preview.ts`, one line) picks the look: V1 (shipped) the summary row only; V2 one of them as its own row
  first (no address rows, a screen-reader pointer), when at least 2 are left for the summary row. The e2e spec
  measures the first screen at 420 and at 403 px wide (a classic scrollbar's width less) after the fonts load, with
  at least 20 px under the fee: V1 leaves 45 px (18 sprayed allowances) and 63 px (15 arrivals); V2 doesn't fit (the
  fee 22 px below the screen at 403 px with 18 allowances), so it would need other room before it ships. A run with a
  listed token's and a Permit2 permission besides the sprayed ones doesn't fit in either variant: those rows, with
  their addresses, always stay in view. Each row: the token (or "All your collectibles"), "Through a shared permission
  service (Permit2)" when it is, "up to" the amount (or "less than" below what is shown) or "No limit
  · all of it (them), now or later"; under it the unlisted token's or the collection's contract ("Token",
  "Collection") and who may take it ("Who can spend it", "Who can take them"), each address written out whole once on
  the window (D859; later mentions short, pointing to it). Screen readers hear "Estimate: You allow no limit on USDC
  through a shared permission service (Permit2)", say. In the folded details, the two folded cards (arriving tokens,
  allowances on tokens the user doesn't have) share what they have written out, so an address is whole once there too. Permit2's expiry isn't shown.
  Phase 4 (D1076): a collectible is a row in the exact card's look and words: the "#" disc, "Collectible", "Item 42"
  and "Not on Journear’s list" (or "Real {name} (on Journear’s list)" by the list's name only), "−1 item" or "+3
  items"; screen readers hear "Estimate: You send collectible 42", "Estimate: You get 3 of collectible 7". Leaving,
  every one is in view, its collection's row ("Collection", the address whole once, D859) once after that
  collection's rows; arriving, they come after the coin, listed and unlisted tokens, fold like unlisted tokens past 2
  ("20 items", "15 more items", the title's pill "20 items"), with a pointer to their collection in the folded details.
  A single item's permission: "You allow" "Collectible" "Item 42", "1 item", then "Collection" and "Who can take it".
  An item number longer than 12 digits is its first 6 and last 4 in view ("115792…9935", in the screen-reader name
  too, with "Full number under “More details”."), whole once in the folded details (`dl.preview-item-ids`).
  "Too many" reads "The test run involved more items than Journear can list." (tokens, permissions and items alike).
  No picture, name or link a collection gives is ever fetched or drawn (D1 of D1076): `/approve`'s `img-src` allows
  `data:` for Journear's own icons, so the rule is the renderer's, and a test over every fixture and outcome checks
  the slot and its fold hold no image, link, frame, `src` or `style`. A collectible call by its selector
  (`transferFrom`, `safeTransferFrom`, `approve`, `setApprovalForAll`) keeps the amber "may not show everything" even
  when every item was read (D4);
- or one quiet line, "Journear couldn't try this out first." (no card, not a warning).

A run that would fail puts the contract's own reason (at most 120 characters, as text) in the folded details only.
The wording table is the D976 dated line of 2026-12-09; phase 5's one new line is D1096's.

**The run** (`window-preview.ts`, wired in `approve-page.ts`): when a request is shown, the page asks the engine
(`previewSource` over two `fetchTransport`s, the page's own `fetch`) with the request's chain, the user's address and
the decoded transaction, within 8 s (`PREVIEW_TIMEOUT_MS`; past it, the run's signal is aborted and the quiet line
shows). A new request, Reject, Approve, closing or stopping the page aborts it, and a late answer for a request no
longer shown changes nothing. At most 4 calls per provider per run (8 per run).

**The Approve guard** (`approve-guard.ts` unchanged): when the slot gains something to read (a card, any warning) the
guard and its hint start again (`guard.rendered()`: 1 s and a fresh pointer move), so a click aimed at the button
before the card landed does nothing. The quiet line doesn't restart it, and neither does a silent double-check. Approve is never held for an estimate: a
press while it loads answers at once. On a double-check window (D1100) a press while the first run is out waits for
it at most 2 s (`FIRST_RUN_WAIT_MS`), with "Checking what this would do…" on show and further presses ignored: a red or
amber result landing by then holds the press (shown, the guard restarted); otherwise the press goes through, the slot
hidden again. At the 8 s limit the engine gets one turn to report what was out (`runWithin`).

**Approve's re-check** (decision 5 of D976): a press more than 10 s after the shown result (only a result with
something to compare: a card with rows, nothing found, or "would fail") runs the test again first, at most 3 s, with
"Checking it again before you approve…" in the slot and the guard restarted (`recheckVerdict`). Worse (now failing;
now too many tokens, or the providers now disagreeing, unless the result on show already said so; a new red or amber
line; a token leaving that wasn't, or more of one; a token arriving that no longer does, or less of one (a
collectible is its collection and its item number together, phase 4: another item of the same collection is a
different row); a permission given that wasn't, or a larger one, no limit the largest, or a Permit2 one lasting longer at the same or a
larger amount): no answer;
the fresh result shows with "This changed since you opened it. Check the test run again before you approve." first,
and the guard starts again. Not worse (the same, less leaving, more arriving): the answer goes as pressed, with the
fresh result on show; an older result is never put back once a fresh one exists. No result (unavailable, past 3 s):
the answer goes as pressed, the result on show staying, but only for a provider's own reason (a timeout, a refusal, an
error). When the transaction itself now stops the run (`cause: 'transaction'`) and the result on show didn't already
say so, it is worse (the security review of PR 455: a contract honest at the first run could otherwise switch the
re-check off by blocking it): no answer; "This changed…" and the amber "Journear couldn’t try this out first. Approve
only if you expected this from {App}." line (`notTriedView`, on every window), the guard restarted; a later press goes
through. Slowness only (both providers still out at the 3 s limit: `why: 'timeout'`, D1100 point 3) holds the same
way without "This changed…"; the second press goes through. A fault of ours in the re-check (a fresh result whose view
couldn't be built, or a throw before the fresh result is kept or shown) holds the press once, with the amber line if the
fresh result isn't on show (a fresh result never shown is never kept: the next re-check compares with what was on
show); the next press within 10 s goes through. If not even the amber line can be shown, the next press re-checks. A
worse result already on show stays on show. In the staff mainnet demo the answer decided from the run stands (see
below); a window that moved on never goes. Presses during the re-check are ignored; Reject still works. A double-check's silent
result counts as one to compare (it held the card's rows), so a press more than 10 s later re-checks it the same way.

**Not changed**: the approval digest (the preview is never part of it), the vault, the request, the window's own
warnings and exact card (the slot only adds: removing it gives today's window element for element, a test over
every fixture and outcome), auto-approve, the API.

Tests: `packages/web/test/auth/approval-double-check.test.ts` (phase 5: switch off; the quiet slot; silent outcomes;
a mismatch's red line, rows and guard restart; the amber line's exact words; "would fail", "too many", "didn't
agree"; every re-check path; the safety rules over the double-check's windows × outcomes; the digest on and off; the
pages never naming a candidate chain), `packages/web/test/auth/approval-preview.test.ts` (switch off: no slot, no call, the same CSP; where the slot
shows; each state; "You allow" and "more allowed"; phase 4's collectible rows, long item numbers, folding and words, and that nothing a collection gives reaches the window; the 8 s limit; the guard; every re-check path; the safety rules over fixtures × outcomes; a
recording fetch: only the two providers, no credentials, referrer or cache, nothing of the app's, at most 8 calls),
`packages/env/src/evm-preview.test.ts`, `packages/web/test/gen-envs.test.ts`, `apps/api/test/pages-host.test.ts` and
`apps/api/scripts/test/pages-wrangler.test.ts` (both policies, header and meta equal), and the Playwright spec
`apps/e2e/tests/approval-preview.spec.ts` (the e2e stack's `local-e2e-preview` env, providers answered by the
browser context's routes with core's scripted node).

**The staff mainnet demo's mainnets (D1212; built, on in sandbox-dev's manifest alone, for Base and Sonic).** A second, separate table in the page's env,
`evmMainnetPreview` (manifest `evm.mainnet.preview`, `envs/README.md`), per chain the two providers, only on the
engine's `PREVIEW_MAINNET_DEMO_CHAINS` (Base and Sonic mainnet). `env.evmPreview` and the test networks' path are untouched.
`approve-page.ts` decides per request with `mainnetDemoPreviewWanted` (`preview/window-preview.ts`): the build has the
table and is a testnet dev build; the request is an EVM transaction on a chain in the table and in the engine's
mainnet-demo table; and it is the demo's: the message has `testApp` and `mainnetDemo` (the vault's word that it opened
it under the demo), its chain is one of the demo's networks (the demo's own test), and the window's own
`assessMainnetDemo` of the bytes, at the vault's prices as the banner reads them, is ok; on Sonic (146) also the
vault's `mainnetDemoSonic` flag with this build's own 146 entry (the Sonic switch, D1213; the window then reads with
core's `MAINNET_DEMO_WITH_SONIC`), and a target the demo has pinned (`sonicPreviewTarget`: the Intents contract or a
listed token, never a send with no data, which runs any code at its address). Only then is a
`windowPreview` made with `mainnetDemo: true`: its source is `windowMainnetPreviewSource` (core's `previewSource` with
`mainnetDemo: true`; null for a test network or any chain outside the engine's table) and its view looks the chain up
in the mainnet-demo table only (core `previewKind`/`previewView`'s `mainnetDemo` option, read as an own field). Every
other request gets the test networks' path, where a mainnet is never tried. The run and its lines are the test networks', except that a run that can't be done (a provider failing or late, a
fault of ours) shows the amber "Journear couldn’t try this out first." line, and a press never waits for a run still
out or a re-check that can't be done (the Tech Lead's answer to A4's review, D1213); a press is still asked once more
when the result got worse, decided from the run before anything is shown, so a fault in showing it can't turn that. `/approve`'s `connect-src` adds the table's origins in a
testnet dev build only (`pages.ts` `previewOrigins`; the auth Worker's `EVM_PREVIEW_ORIGINS` from `pages-wrangler.ts`).
Tests: `packages/web/test/auth/evm-mainnet-preview.test.ts` (the gate, part by part, and the CSP over every checked-in
build), `packages/core/test/evm-preview/view-mainnet-demo.test.ts`, `packages/env/src/evm-mainnet-preview.test.ts`, the
mainnet blocks in `packages/web/test/gen-envs.test.ts`, `apps/api/scripts/test/pages-wrangler.test.ts` and
`scripts/test/deploy-env.test.ts`, and the Playwright spec `apps/e2e/tests/approval-preview-mainnet-demo.spec.ts` (the
`local-e2e-preview` env's `evmMainnetPreview`, Base mainnet's providers answered by core's scripted node).

### "Reject" first on red windows (simpler approvals piece 3, D1049; built, switched off in every env)

**The switch** is the manifest's `approvalWindow.rejectMainOnRed` (`envs/README.md`; `packages/env/src/schema.ts`), a
boolean, absent by default. No manifest has it, so it is off everywhere until piece 6 (D1070 kept it off on
sandbox-dev); `docs/operations.md` "Reject first on red windows" says how to turn it on. `gen-envs` writes `rejectMainOnRed: true` into the pages' env only when
it is `true` (false and absent give the same build). No CSP, Worker var, API or vault change.

**With it on**, the approval window (`packages/web/src/auth/approve-page.ts`) and the automatic-approvals window:

- ask the renderer to mark its view (`markRed`): `renderApproval` and `renderPolicy` put `data-red="true"` or
  `"false"` on the view's root (true when the view shows any red line: a red box, a danger line or label, the
  consent's "can send to anyone" or look-alike line) and `id="red-reason"` on the red box's bold first sentence (the
  consent's first red line);
- build the decision row as before ("Reject" outlined, then "Approve" filled; the consent's "Don’t allow" and
  "Allow") with `data-action` on each button and `data-form="plain"` on the row, and then turn it red unless the view
  says `data-red="false"`: "Reject" filled (`jp-btn-primary`), the approving button outlined (`jp-btn-secondary`) and
  reading "Approve anyway" ("Allow anyway"), `data-form="red"`, its `aria-describedby` "red-reason guard-hint". The
  hook classes `primary` and `secondary` keep naming the roles, so the guard and every test find the same buttons;
- fail closed: no view, a view that threw, a request the window can't read and a refusal (Reject alone) take the red
  form; a fault while turning the row is caught with the rest of the screen's building and shows the refusal;
- with the EVM preview on: a red line a test run adds later (the preview's `danger()`) turns the row in place, once,
  before the guard restarts for the new content; a later re-check never turns it back. A preview that throws counts
  as red.

The words are `DECIDE_TEXT` (frozen); nothing else in the window changes, nor the guard, its hint (which names the
button by its words), the answers or the queue. With the switch off the window's HTML is byte for byte as before: a
test compares it, for every kind of request and the automatic-approvals window, with golden HTML written from the code
before piece 3 (`packages/web/test/auth/reject-first-golden.json`). Tests: `packages/web/test/auth/reject-first.test.ts`, the
marks in `approval-glance.test.ts`, `packages/web/test/gen-envs.test.ts`, `packages/env/src/approval-window.test.ts`,
and `apps/e2e/tests/approvals-reject-first.spec.ts` (the e2e env `local-e2e-reject-first`, `apps/e2e/README.md`).

### The shorter automatic-approvals window (simpler approvals piece 5, D1058; built, on in sandbox-dev's manifest since D1070, off in every other env)

**The switch** is the manifest's `approvalWindow.simplerConsent` (`envs/README.md`; `packages/env/src/schema.ts`), a
boolean, absent by default; `approvalWindow` now takes either switch or both (`{}` is refused). sandbox-dev's manifest
has it on (D1070), no other; `docs/operations.md` "The shorter automatic-approvals window" says how to turn it on. `gen-envs` writes
`simplerConsent: true` into the pages' env only when it is `true`. No CSP, Worker var, API or vault change.

**With it on**, `showConsent` (`packages/web/src/auth/approve-page.ts`) passes `simple` to `renderConsent`
(`render-consent.ts`), and nothing else in the page changes (the header, the shared-wallet line, the test-app and
demo notes, the refusal, `buttons`, the guard and its hint). The view (`div.consent.consent-simple`) is: the title;
the red lines (word for word, now before the amber one); the amber line ("These won’t ask you again. Anything else
still asks you."); "Limits" (Until, Requests a day, short forms); per network (Stellar first, then each EVM chain) its
name, its limits (EVM: the coin each time and a day, without the raw number; Stellar: the fee), "Tokens" (Stellar
"XLM and tokens") "No limit" in plain bold, every "Can also send to" address whole (EVM: the extra addresses, then
each typed-data verifier that isn't one of the chain's programs, once each, since `match.ts` counts the verifiers as
listed addresses; `evmAlsoSendTo`), for a Stellar network Journear doesn't know its passphrase ("Network"), then each
program's line (a
checked one "✓ {name}"; one the app named "{name} · named by {App}", its short address and "· Not checked by
Journear", or a look-alike's red words) with one actions line ("N actions: only to you or the programs listed here",
"N actions: **K can send to anyone**", the decoder form "checked by Journear"), the number of signature kinds and of
tokens to hold; the short note ("You can stop this any time. Approvals {App} already has still work until they run
out."); and last, the request windows' own fold (`detailsSection`, exported from `render-approval.ts`), closed at
first, holding "{App} calls this “{label}”.", "You can stop this at any time from any Journear Passport window." and
today's rows word for word (`technicalRows`, the same function that draws them with the switch off, headings `h3`).
The words are `SIMPLER_CONSENT_TEXT` (frozen). Piece 3's marks are unchanged: `data-red` on the view, `red-reason` on
the first red line, which stays a direct child of the view (never in the fold). The CSS (`css/approval.css`, rules
scoped to `div.consent-simple`) puts the main view's values in the text face and turns scroll anchoring off on this
page only, so opening or closing the fold moves the buttons, never the toggle.

With the switch off the window's HTML is byte for byte as before: a test compares it, for every policy fixture alone
and with piece 3's switch, with golden HTML written from `next` @ `440e7c9b` (`packages/web/test/auth/consent-fold-golden.json`).
Tests: `packages/web/test/auth/consent-fold.test.ts` (the golden HTML; nothing dropped and never hidden over the
fixtures and generated policies; the fold; the guard; piece 3 in four combinations; the answer and digest; plain
words), `packages/env/src/approval-window.test.ts`, `packages/web/test/gen-envs.test.ts`, and
`apps/e2e/tests/consent-fold.spec.ts` (the e2e envs `local-e2e-simpler-consent` and
`local-e2e-simpler-consent-reject-first`, `apps/e2e/README.md`).

### The line for queued requests (simpler approvals piece 7, D1056; built, on in sandbox-dev's manifest since D1070, off in every other env)

**The switch** is the manifest's `approvalWindow.queueLine` (`envs/README.md`; `packages/env/src/schema.ts`: both of
`approvalWindow`'s keys are optional now, the block strict and holding at least one), a boolean, absent by default and
independent of `rejectMainOnRed` and of piece 6. sandbox-dev's manifest has it on (D1070), no other; `docs/operations.md` "The line for queued
requests" says how to turn it on. `gen-envs` writes `queueLine: true` into the pages' env only when it is `true`. No
CSP, Worker var, API, vault, protocol or SDK change.

**With it on**, a request window (`approve-page.ts` `requestHeader`, `queueLineParts`, `QUEUE_LINE_TEXT`, frozen):

- reads the two numbers every request already carries (`position`, `queued`: set by the vault when it sends that
  request, never updated, the same the "2 of 3" pill shows) and, when either is above 1, adds `p.queue-line` as the
  header's last child: "**New request.**" (a `strong`) when `position` > 1, then "{n} more after this." when
  `queued − position` ≥ 1 (n from 1 to 999). "1 of 1" has no line. The words are the Tech Lead's (2026-12-14). The
  vault caps `queued` at 1000 (`QUEUED_MAX`, `vault/approvals.ts` where it sends the next request; `position` is
  capped at `queued`), so in a window that has answered about 900 or more requests the pill and the count saturate:
  the count reads low, and from the 1000th request on the pill says "1000 of 1000" and the line only "New request."
  though more may be waiting (a known limit, accepted: the next window starts counting again);
- builds it with the rest of the screen, inside the same `try` (a fault there shows the refusal, never the previous
  screen), and never writes to it afterwards: no timer, no vault message, no live count. So the header's height is
  set in the first frame and nothing under it moves while the guard holds or after it lets go;
- places it in Journear's box, full width under a hairline (`approval.css` `header.app.app-head > p.queue-line`, grid
  row 4), in the page's normal text colour: no colour of its own, no icon, no motion, no button, link, focus, role or
  live region. It is outside the request's view, so the view's HTML, its `data-red` mark (piece 3's form) and the
  buttons are the same with it on or off;
- on the screen after an answer, when the request was drawn with more waiting (`queued > position`), says the
  window's loading line "Loading the request…" in place of "Go back to {App}." and "If it needs another approval,
  it'll appear here." (after Reject: under "Nothing was sent or approved."). The countdown and Close now stay, so if
  the waiting requests ended meanwhile the window still closes after 15 s.

The automatic-approvals window (and its answered screens) gets nothing (piece 5's). With the switch off the window's
HTML and both answered screens are byte for byte as before: a test compares them, for every kind of request at four
places in a queue, with golden HTML written from the code before piece 7 (`packages/web/test/auth/queue-line-golden.json`).
Tests: `packages/web/test/auth/queue-line.test.ts`, `packages/web/test/gen-envs.test.ts`,
`packages/env/src/approval-window.test.ts`, and `apps/e2e/tests/approvals-queue-line.spec.ts` (the e2e env
`local-e2e-queue-line`, `apps/e2e/README.md`).

### The user's own addresses for the Sodax rows (simpler approvals piece 6 with the Sodax rows, piece B; built, read by piece C's reviewed calls)

The vault tells the approval window the user's own two addresses, so that the reviewed program calls (piece C, below)
can prove from the window's own reading of the bytes that what a swap or bridge pays out goes to the user. Only they
read the field, with their switch on ("Reviewed program calls").

- **The field**: `ownAddresses: { evm, stellar }` on `hana:approve-request` (`packages/core/src/protocol.ts`
  `OwnAddresses`), the session's own EVM address (EIP-55) and Stellar account (G…). Not on the consent screen, not in
  the approval digest, never sent to the partner page or its SDK. Since M5f its wide form adds `sui` (canonical) and
  `solana`: only to a window that posted `hana:approve-takes { own: 2 }` (or, since M6g, `{ own: 3 }`) right before its
  hello, and only beside a request that needs it (a Sodax swap or bridge signed on Sui, where `sui` must equal the
  request's address, one signed on Solana, where `solana` must, or one paying out on Sui or Solana;
  `sodaxOwnAddresses` adds only that key). Any other window gets today's `{evm, stellar}` reading byte for byte, and a
  Sodax deposit from Sui is never sent to it (`vault/approvals.ts`: `reload`, 4100 `sui_reload`). M6g: a Sodax deposit
  signed on Solana also carries `sodaxData` (the request's details, the port's hex), only beside the wide form and only
  to a window that said `own: 3`; any other window never gets it (`reload`, 4100 `solana_reload`). Since M6h the window
  posts `{ own: 2 }`, then `{ own: 3 }`, before its hello; the vault keeps the last it accepts. The window message's
  validator takes `sodaxData` only on a Solana transaction with `ownAddresses`; it is no part of the digest (the bytes
  bind its hash).
- **When the vault sends it** (`packages/web/src/vault/vault.ts` `sign`, for every app; carried by
  `vault/approvals.ts` `requestApproval` and the message it builds): only beside a request that
  `packages/core/src/sodax-own-addresses.ts` `sodaxOwnAddresses` reads, with the shared Sodax reader's full checks
  (`readSodaxDeposit` with the session's two addresses as receivers, every reviewed Sodax asset (`REVIEWED_SODAX_LISTING`: Base, Stellar, Arbitrum, Optimism, Polygon, BNB Chain,
  Avalanche and Ethereum), the
  vault's server-corrected time), as a Sodax swap or the USDC bridge on Base, Arbitrum or Stellar paying the user's own wallet,
  signed by the session's own address on that chain. A swap may carry one partner fee entry, read whole (`fees:
  'read'`, piece D, D1089). Every other request (a plain deposit with no hub calls, other intent data, a
  swap to someone else, a deadline at or before now or over an hour away, anything that isn't Sodax) carries no field, so its message is
  exactly the one older windows take. It never refuses or throws; signing is unchanged. Sponsored EVM actions never
  carry it.
- **What the window takes** (`isOwnAddresses`, in the message's validator): exactly the two keys, the EVM address in
  its EIP-55 form only, a G… account (no contract, muxed account or seed), on an `evm_tx` or `stellar_tx` request, and
  the signing chain's address equal to the request's `address`. Anything else and the whole message is refused (not
  shown, not answered). The window keeps what it took with the request on screen (`approve-page.ts` `Current`, read
  through `ownAddressesOf`, `ApprovePage.ownAddresses`), from the authenticated vault only, like every request.
- **Bundles of two ages**: an older vault sends no field and the window reads the request as today. An older window
  refuses a message with the field (its exact keys), so it shows nothing and approves nothing for that request; the
  vault's request ends when the window closes (4001) or at 5 min.
- The shared reader's hub-call reading is internal now (`sodax-deposit.ts` `hubCalls`; the exported
  `readSodaxHubCalls` and the demo's `checkSodaxHubCalls`, which took hub calls with no contract or network check,
  are gone): every caller goes through `readSodaxDeposit` or a per-chain reader that checks the contract and network
  first.
- A swap's deadline, in the shared hub-call reading (so on every source network: EVM, Stellar, Sui and Solana), must be
  after the caller's `nowMs` and at most an hour after it, else `unknown_call` ("a swap with no deadline, a past one,
  or one more than an hour away"); with the receivers only shown (`'shown'`) neither limit applies. The vault passes its
  server-corrected clock, before the popup and again after Approve (the demo's whole assessment runs again with the
  fresh time and prices, on every chain; a Sui deposit's signer gets the same time); the window passes the device's,
  read once per render for both the card check and the view, and only for the card. No margin: Sodax's SDK sets a deadline
  5 minutes after the hub's latest block, the sample 10 minutes after the device's clock.

Tests: `packages/core/test/sodax-own-addresses.test.ts`, `packages/web/test/vault/sodax-own-addresses.test.ts`,
`packages/web/test/auth/approve-page.test.ts` ("the user’s own addresses from the vault"),
`apps/e2e/tests/approval-own-addresses.spec.ts`. `docs/security.md` "The approval window trusts the vault for the
user's own addresses" has the trust and its limits.

### Sodax on Sonic itself: the data (Sonic swaps piece A1; built, read by the demo behind the Sonic switch)

The data a swap that starts or pays out on Sonic mainnet (146) is read with. It switches nothing on: a build signs on
146 only behind the Sonic switch ("Sonic mainnet (146)" in `docs/operations.md`). The shared reader's payout on Sonic reads a listing's `hub` member ("Sodax on Sonic itself: paying out there", below).
- **`packages/core/src/sodax-sonic.ts`.** `SODAX_SONIC`: chain 146, Sodax's intents contract (the shared reader's
  `SODAX.intents`) and its wallet router `0xC67C…4733` (from `@sodax/sdk` 2.4.0's config, `walletRouter`).
  `sodaxSonicRouterWallet(user)`: the address the router's `getDeployedAddress(user)` answers, derived offline:
  salt = keccak256(router ‖ the user's 20 bytes), then the CREATE3 steps of `sodaxHubWallet` with the router as
  deployer. It is Sodax's contract wallet for a user on Sonic (a Sonic-start intent's creator), never one of
  Journear's addresses, and never the user's hub wallet for 146 (no relay id in its salt). `SODAX_SONIC_ROUTER_READING`:
  the router implementation and code hash it was read against. `SODAX_SONIC_TOKENS`: S (18 decimals) and wS (18),
  USDC (6), USDT (6) and WETH (18) by EIP-55 address, in the shape a listing's new optional `hub` member takes
  (`SodaxAssetListing.hub`, `SodaxHubListing`); no hub asset (Sonic's own tokens aren't hub assets), so none can
  match another network's output. Unpriced: S and USDT get prices, and WETH ETH's, in the prices piece.
- **The token rows.** Each of the four tokens has a row in `known-tokens.ts` `KNOWN_TOKENS.evm[146]`, moved there from
  `KNOWN_TOKENS_AWAITING_TECH_LEAD` by the Tech Lead's check of 2026-12-22 (wS, USDT and WETH from Sonic Labs' page,
  accepted as the source for USDT and WETH though it names no issuer, D1220; USDC from Circle's): `knownToken` and the preview's `listedTokens(146)` see all four. While a row awaits, no reader
  of the list sees it. A row moves into
  `KNOWN_TOKENS` in the reviewed change that records the Tech Lead's check, or is deleted if it fails; each row and
  each `SODAX_SONIC_TOKENS` entry stands alone, so dropping USDT or WETH touches nothing else. The demo counts a row as
  cleared only when it is off the awaiting list AND on `KNOWN_TOKENS` at the same address (exact, as Sodax names it)
  as a `token` with the same symbol and decimals (`mainnet-demo.ts` `rowCleared`): a deleted row is on neither list,
  so its token stays out, as while it awaited.
- **The shared intent check, split.** `sodax-deposit.ts` `checkSwapIntent` is now three parts, in the same order:
  `checkDepositSwapSource` (the creator is the deposit's own hub wallet, the source chain its relay id, the source
  address the signer), `checkSwapDestination` (a listed network, the user's own recipient there, a listed output) and
  `checkSwapTerms` (no solver, the data and fee rule, no partial fill, the deadline). Every reading is unchanged:
  `packages/core/test/sodax-s6a1-differential.test.ts` runs a frozen copy of the reader before the split
  (`test/sodax-before-s6a1/`) and the new one over every recorded EVM, Stellar, Sui and Solana fixture, every listing
  without a `hub` member (with one: the differential of the payout on Sonic, below), every receivers mode, with and without fees, now and later, and over every pair of
  ten broken intent fields on Base and Stellar swaps (which refusal comes first).
  After the PR's review it also runs fee-carrying swaps whose approval is one below the intent plus its fee (alone
  and with each other broken field), and the clock an hour and a second before each deadline, an hour before, a
  second before and at it. The chain-reads fixture records which tokens are upgradeable proxies: USDC by Circle's
  older slots (its `implementation()` and admin), USDT's EIP-1967 admin; USDC's row in `known-tokens.ts` says so.
- **The watch.** The router is a record of the upgrade watch, `sodax-sonic-wallet-router` (proxy, its code hash, the
  implementation and its code hash, owner Sodax's Safe, no admin or beacon); `check-reviewed-programs` names "the
  Sonic router wallet" when it differs. A core test holds `SODAX_SONIC_ROUTER_READING` equal to it.
  Since the router was read (piece D2; `docs/sodax-sdk-integration.md` section 13): two more records, the code every
  router wallet delegates to (`sodax-sonic-router-wallet`: the router's slot 0, its code hash, no upgrade opcode)
  and the router's pending owner (`sodax-sonic-wallet-router-settings`); each names the same reading when it
  differs (`SONIC_ROUTER_RECORDS`). The reading itself is `packages/core/test/fixtures/sodax-sonic-router-read.json`
  (`packages/core/test/sodax-sonic-router-read.test.ts`).
- **The bridge from Sonic, read (piece D3; its caller the staff demo's `assessEvm`, piece D4, behind the Sonic switch).** `sodax-sonic-bridge.ts` `readSodaxSonicBridge(tx, signer,
  { listing, receivers })`: `not_sodax` unless the chain is 146 and `tx.to` the wallet router; then exactly `route`
  with value 0 and five calls with no value, or `unread` (the deposit reader's reasons): call 1 `transferFrom(signer,
  the signer's router wallet, amount)` on Sonic's USDC (`SODAX_SONIC_USDC`, 6 decimals, which the listing's `hub`
  member must list), calls 2 to 5 the bridge's four vault calls from Sonic's USDC, checked by the deposit reader's own
  `checkBridgeVaultCalls` (split out of `checkBridgeCalls`; every other bridge reads as before). The result is the
  deposit reader's bridge with `fromChain: 'Sonic'`, the listing's USDC entry, the amount, the router wallet and the
  network fee. `SODAX_SONIC_BRIDGE_READING` (`reviewed-programs.ts`) pins what it rests on, held equal to the watch's
  records by `packages/core/test/sodax-sonic-bridge.test.ts`, which also reads the five bridges @sodax/sdk 2.4.0
  builds (`fixtures/sodax-sonic-bridge-sdk-built.json`, rebuilt byte for byte by
  `packages/sodax/test/sonic-sodax-bridge.test.ts`), refuses each field one at a time, flips every byte, and holds
  that only the staff mainnet demo calls it (`mainnet-demo.ts`; its cases in `mainnet-demo-sonic-bridge.test.ts`).
- **The router wallet as a checked spender in the window (behind the Sonic switch).** On 146 the window names the
  user's own router wallet "your Sodax wallet on Sonic" in the "Who gets the permission" row (`namedSpender`). An
  `approve` or `increaseAllowance` to it of a token the demo lets the signer approve there (`sonicRouterWalletTokens`:
  Sonic's USDC while the Sonic config lists it, and its USDT once cleared, exactly the demo's approval rule) also reads it as a checked spender: "Your Sodax wallet on Sonic
  ({address}, checked by Journear) can take …", the wording a verified contract gets, with no "(not checked by
  Journear)". The window builds it with `sonicOwnRouterWalletSpender(address, demo)` (`mainnet-demo.ts`): the address is
  `sodaxSonicRouterWallet` of the vault's address for the request (the user's own), never a field of the request, and
  there is none unless `SODAX_SONIC_BRIDGE_READING.routerWallet` pins the `sodax-sonic-router-wallet` record (held to
  the watch's record by test; a static pin, no chain read: upgrades are caught by the upgrade watch before each Sonic
  session). The window passes it only when its own `assessMainnetDemo` of the request is ok (the preview's gate), so a
  refused approval (unlimited, over the cap, `increaseAllowance`, S beside it) keeps the tag. It reaches the summary as
  `SummaryContext.ownSpender`, passed down as an argument to `summary.ts` `spenderOf` (no module state), read only for
  a single EVM transaction and named only on its own chain. With a Sonic token listed, the "What changes" card shows
  "You allow" and the address whole in "Who can spend it", as for a verified contract. Another address (a stranger's router wallet, the router, the intents
  contract, the user's hub wallet, a lookalike), another call, another token or the same address on Base reads as
  before. While Sonic's USDC awaits the Tech Lead, the red box on Sonic approvals is the token's (its code unknown, for
  every spender) and the demo allows no token to the router wallet; since the check of 2026-12-22 it is listed, so the
  demo allows USDC and USDT to it. Tests: `packages/core/test/sonic-own-router-wallet.test.ts`,
  `packages/web/test/auth/mainnet-demo-sonic-own-router-wallet-window.test.ts` (the token listed) and
  `…-today.test.ts` (the row held awaiting, by a module mock).
- **Where the values come from.** Read-only JSON-RPC on 2026-12-21 from Sonic Labs (`rpc.soniclabs.com`) and PublicNode
  (`sonic-rpc.publicnode.com`), agreeing (`packages/core/test/fixtures/sodax-sonic-chain-reads.json`): the router's
  slots and code, its answers for six addresses (the derivation equals all six), and each token's `symbol`, `name`,
  `decimals` and proxy slot. Sources: Sonic Labs' contract addresses page, Circle's USDC page (row "Sonic"), and
  `@sodax/types` 2.4.0.

Tests: `packages/core/test/sodax-sonic.test.ts` (the router's answers, the record, the token rows against the chain's
answers, awaiting rows answering nothing, and every existing derived address unchanged: the frozen derivation vectors
and the hub wallets), `packages/core/test/sodax-s6a1-differential.test.ts`, `scripts/test/reviewed-programs-check.test.ts`.

### A swap that starts on Sonic: the `createIntent` reader (Sonic swaps piece B1; built, called by the demo behind the Sonic switch)

`packages/core/src/sodax-sonic-intent.ts` `readSodaxSonicIntent(tx, signer, { listing, receivers, nowMs })`: pure, no
network, never throws. A swap that starts on Sonic is one plain transaction from the user's own address,
`createIntent(intent)` on Sodax's intents contract (`SODAX_SONIC.intents`), as `@sodax/sdk` 2.4.0 builds it
(`SonicSpokeService.createSwapIntent`); for a token, an exact `approve` to the intents contract goes before it (not
this reader's). The reader gives `not_sodax` unless the chain is 146 and `to` is exactly the intents contract; then
the deposit readers' `unread` (reason and words) or a `swap`: the listing's entry for the input (`asset`), `native`,
`amount` (the intent's input amount: what leaves the user), `creator`, `maxFee`, and the same `SodaxSwap` the deposit
readers give (its `approved` is the input amount: what the contract takes from the sender). Checks, in order (the first
that fails gives the refusal): exactly `createIntent`, canonical, nothing trailing; the caller's listing has its own
`hub` member (`SODAX_SONIC_TOKENS` is what a caller passes); the input S (`0x0`) or one of its own `tokens`
(an inherited `tokens` lists none; `unlisted_asset` otherwise), above 0; the value exactly the input for S, exactly 0 for a token; the receivers; the
source: `creator` the signer's `sodaxSonicRouterWallet`, `srcChain` 146, `srcAddress` the signer's 20 bytes; then
`sodax-deposit.ts` `checkSwapDestination` and `checkSwapTerms`, shared with the deposit readers (exported from that
module for this reader only; no package entry exports them, or the reader). No fee is read: any intent data is
refused. A destination of Sonic itself is read by the shared check (a swap from Sonic to Sonic: "Sodax on Sonic
itself: paying out there", below), never into the token the intent spends. `reviewed-programs.ts` `SODAX_SONIC_INTENT_READING` records the intents implementation, code hash, source hashes
and the lines the reading rests on (`AddressLib.sol` among them: how the contract reads a 20-byte address on Sonic); a test holds it equal to the upgrade watch's `sodax-intents` record, whose note
now also names "the Sonic-start swap reading" (every Sodax record is a trusted partner's since D1215: a change in one
is a "Note (trusted partner)", never a failure; `docs/operations.md` "Sodax upgrade watch"). Nothing calls the reader: the demo's EVM path doesn't reach it, and
the demo still refuses every Sonic request.

Fixtures: `packages/core/test/fixtures/sodax-sonic-sdk-built.json`, five swaps built offline by the installed SDK in
raw mode (`capture-sodax-sonic-sdk.mjs`; rebuilt byte for byte by `packages/sodax/test/sonic-sodax-intent.test.ts`
when the SDK is installed). Tests: `packages/core/test/sodax-sonic-intent.test.ts` (each fixture read with its amounts,
one refusal per rule, every one-byte change to each signed transaction, the pin against the watch record).

### Reviewed program calls (simpler approvals piece 6, piece C, D1078; built, off in every env, every entry unsigned)

Journear's own list of program calls it has read in full and the Tech Lead has signed: a call on it gets a title and
a "What changes" card of its own instead of the red "can't check" box. Today it holds Sodax's fifteen: one entry per
source network and reading (a swap and the USDC bridge from Base, Stellar, Arbitrum, Optimism, Polygon, Avalanche and
Ethereum; a swap only from BNB Chain, which has no vault member). Nothing on screen changes yet: the window's switch is
off in every env, and an entry without its signed review counts as absent. The vault sends `ownAddresses` for every
listed network's swaps and bridges (it reads with the reviewed listing, `REVIEWED_SODAX_LISTING`, since piece F3), so
the later networks' entries show once signed, like Base's and Stellar's.

- **The list** (`packages/core/src/reviewed-programs.ts` `REVIEWED_PROGRAMS`, frozen): each entry (`sodax-{network}-{swap|bridge}`)
  names its partner, its source network (`network`, a `SODAX_NETWORKS` id) with that network's chain and program
  (Base's, Arbitrum's, Optimism's, Polygon's and BNB Chain's Sodax Asset Manager `0x348B…7Bc3`, one address on all
  five, Avalanche's `0x5bDD…af86`, Ethereum's `0x39E7…59B4`, Stellar's `CCGF33…WHCJ3`), function
  (`transfer`), which of the reader's
  results it takes (`swap` or `bridge`), its pinned sources (`@sodax/types` and `@sodax/sdk` 2.2.0),
  the upgrade-watch records it rests on (`code`, `scripts/lib/reviewed-programs-record.ts`, built from the tables per
  destination: its own network's asset manager, message layer, validators and owner Safe, the hub programs and their
  settings, the hub wallet's code, its hub assets and every destination's for a swap, the vault and its members for a
  bridge, and each destination network's own records), what it still waits on and its
  review. `isSignedReview(review, entry, notes)` takes a review only signed by `PROGRAM_SIGNER` (the Tech Lead, the
  only signer; a record with any key but `ProgramReview`'s, a `second` or `reviewer` included, is refused, and an optional `agentRecheck` note, an independent
  agent's re-read, must be non-empty text when present and never signs), an ISO date, the entry's own id, program and `code` records, its note at
  `reviewNotePath` (`docs/program-reviews/<partner>/<date>-<entry>.md`) with a non-zero sha-256 that the checked-in
  notes table `PROGRAM_REVIEW_NOTES` holds for that path, and a decision; `isLiveReviewedCall` also needs `waitsOn`
  empty. The core tests check the table against the files on disk. All fifteen are `review: null` and the table is
  empty; the eight swaps wait on Sodax's S1 too, and Ethereum's two entries on S5 (its asset manager's delivery hook,
  `docs/security.md` open issue (u)), which also holds every route to Ethereum. Each EVM network's records in an
  entry's code list include its asset manager's own settings (`sodax-asset-manager-settings-<network>`) and its rate
  limit (`sodax-rate-limit-<network>`).
- **The hub-asset table** (`packages/core/src/sodax-hub-assets.ts` `SODAX_HUB_ASSETS`, `REVIEWED_SODAX_LISTING`): the
  seventeen assets the entries cover (ETH, USDC, EURC on Base; XLM, USDC, EURC on Stellar; ETH and USDC on Arbitrum,
  Optimism and Ethereum; POL and USDC on Polygon; AVAX and USDC on Avalanche; BNB on BNB Chain, without its
  Binance-Peg USDC, D1131 point 3; no USDT), each with its network (a
  `SODAX_NETWORKS` id), spoke token, decimals and hub asset, pinned against `@sodax/types`
  (`packages/sodax/test/sodax-hub-assets.test.ts`, which also checks each network's chain id, asset manager and relay
  id) and the demo's table (the later networks' from Sonic's `assetInfo`, not in the demo). The listing is built for
  every network the table has a token on (`sodaxListingOf`): each EVM network by its own chain id only (Base 8453,
  Arbitrum 42161, Optimism 10, Polygon 137, BNB Chain 56, Avalanche 43114, Ethereum 1), so the same bytes on any other
  EVM chain or Stellar's test network match no entry. Avalanche's USDC is on the known-token list from Circle's own
  USDC address page (read 2026-12-17).
- **The reading** (`sodaxReviewedReading(decoded, signer, { own, nowMs, list, notes })`, pure, never throws): the shared reader
  (`readSodaxDeposit`, piece A) over the table, with the user's own addresses (piece B's `ownAddresses`, used only when
  the signing chain's one is the request's `address`). A card needs a live entry for the program and the reading's
  kind, delivery to the user's own account on another network whose own entry of the same reading is live too
  (`destinationCovered`, the one function that decides the entry model; a payout on the source's own network matches
  no entry), the token that arrives found by its hub asset (a swap's `outputHubAsset`, the bridge's destination vault
  member; never by symbol), no extra native value, and for a swap the deposit,
  the approved amount and the intent's input equal (a bridge: the exact amount delivered); with a partner fee (piece
  D), the input and the fee together equal to both, and the entry's review covering the fee (`reviewCoversFees`: its
  `fees` names exactly `SODAX_FEE_READING`'s implementation and code hash). Its own red lines: W7
  "Journear can't check who gets paid." when the payout goes to a network the listing doesn't have; W8 "This pays someone
  else, not you." when the hub wallet, intent creator or source isn't the signer's own (from the bytes alone). A
  receiver that isn't the user's would be W8 too, but only with `ownAddresses`, which the vault never sends for one,
  so in practice that request shows today's red (kept so by the Tech Lead, D1081). Anything else (a fee the entry's
  review doesn't cover, intent data that isn't one fee entry, a second operation, a fee-bump, another network, no `ownAddresses`) is today's window. `nowMs` is the device's clock;
  the deadline check that counts is the vault's, made before it sends `ownAddresses`.
- **In the summary** (`summarizeApproval` with `ctx.reviewedPrograms` and `nowMs`; `reviewedSummary`): a card replaces the
  generic warning with the card's title (`cardTitle`: "Swap on Sodax"; "Move USDC to {network}", the destination's
  name: "Move USDC to Stellar", "Move USDC to Base") and two movements: what leaves to the program by its verified name, and what
  arrives (`at least` for a swap) with `network` (the destination network's name) and the user's account there; `reviewedCall` carries the hub wallet,
  intent id and deadline for the details. A swap with a partner fee adds a third movement, `direction: 'fee'` (the fee
  in the input token, to its receiver on Sonic, `partOf` what is sent), and the amber warning `high_fee` (W9, "The
  fee is {n}% of what you send.") when the fee is above 1% of the deposit. A red reading keeps today's view but its own
  line in place of "can't check".
- **In the window** (`approve-page.ts`, `render-approval.ts`, the switch `HanaEnv.reviewedPrograms`): with the switch on
  it passes the request's `ownAddresses` and the window's list and notes (`auth/reviewed-list.ts`, core's own) to the renderer;
  the card's "To" shows "Your account" with the whole address, "On Stellar"/"On Base" under what arrives, the details
  "Your Sodax hub wallet", "Intent ID" and "Deadline". A mainnet demo request has its own
  card instead, whatever this switch says (D1232). Piece 3's buttons follow
  the card: plain on a card, "Reject" first on W7/W8. The fee's group "Fee" comes after "You get": the amount with no
  sign, "Part of the {amount sent}", "To" and the receiver whole (never "Your account"); an amber W9 keeps piece 3's
  buttons plain. The approval digest and the bytes are the same either way. Not in it: "If it can't finish, Sodax
  sends your money back." (waits on S1).
- **The partner fee's basis** (piece D, D1089): `SODAX_FEE_READING` pins the intents implementation and runtime code
  hash Journear read the fee lines from (Sonicscan's verified source), equal to the upgrade watch's `sodax-intents`
  record (a core test); `check-reviewed-programs` names "the partner fee row" when that program differs. The draft for
  the Tech Lead is `docs/program-review-drafts/sodax-intents-fee.md`.

Tests: `packages/core/test/reviewed-programs.test.ts` (the SDK's own bytes for every pair with each fee mode and both
bridges; the fee row under a review that covers it, W9, and every fee shape that stays red; the sample partner's own requests, `fixtures/sodax-sample-requests.json` from `capture-sample-requests.mjs`;
unsigned is today's; the review records against the real files; what the vault sends; P6's wrong networks; one-byte
mutations; the bridge one field at a time), `packages/web/test/auth/reviewed-programs.test.ts`,
`apps/e2e/tests/approval-reviewed-programs.spec.ts` (a test-only fixture re-exported by a copy of the window's list,
REVIEWED_PROGRAMS_ENV).
`docs/operations.md` "Reviewed program calls" has signing, removing and the switch; D1080 the choices made while building.

### Sodax on Sonic itself: paying out there (Sonic swaps piece B2; built, in the demo behind the Sonic switch)

The shared reader can read a swap that pays out on Sonic itself, from any source it reads (Base, Arbitrum and the
other EVM networks, Stellar, Sui, Solana), but only for a caller whose listing has a `hub` member: the staff demo's Sonic config (`MAINNET_DEMO_WITH_SONIC`),
used behind Sonic's one switch. For every other caller (`MAINNET_DEMO`, the partner cards' listing) a payout on Sonic is
"a swap to a chain the demo doesn't list".
- **The destination.** `sodax-networks.ts` `SODAX_HUB_DESTINATION` (`Sonic`, relay id 146: the hub's own id, also
  its chain id) is no row of the table, and `checkedNetworks` refuses a spoke row with its id or name.
  `sodax-deposit.ts` `checkSwapDestination` reads `dstChain` 146 as Sonic only when the listing has `hub` as its own
  property (`sonicDestination`): the recipient by `ownRecipient`'s EVM rule (exactly 20 bytes, the session's EVM
  address; `'shown'` reads it without binding, as everywhere), and the output S (the zero address) or a token of the
  member's own `tokens` (an inherited `tokens` lists nothing) by its own address on Sonic, in any letter case. Every other destination is found and read as before, its
  output by hub asset among that network's own assets; a hub asset named for Sonic, or a Sonic token or S named for
  another network, matches nothing; nor may the output be the token the intent spends. The intent's terms (`checkSwapTerms`) and the deposit's source checks are the
  same for every destination.
- **The reading.** `SodaxSwap` is `SodaxSpokeSwap` (as before, `outputHubAsset`) or `SodaxSonicSwap` (`toChain:
  'Sonic'`, `outputToken`, EIP-55, the zero address for S; `outputSymbol` and `minimumOutput` from the member's entry);
  `paysOutOnSonic` tells them apart. `SodaxDestinationName` includes `'Sonic'`. A spoke swap's reading is field for
  field what it was. The reviewed card (`reviewed-programs.ts` `swapCard`) makes no card of a Sonic payout (no
  network an entry covers; W7 red, as for any chain the listing lacks), and `liveSodaxRoute` covers none.
- **The demo's floor.** `mainnet-demo.ts` keeps the swap's output as the reader named it: a Sonic payout's terms carry
  `outputToken`, and `sonicSwapFloor` values the output from the listing's `hub` entry for that token (by its own
  `tokens` only: the four listed in `known-tokens.ts`; any other is `unlisted` and refused), at the book's live price for the entry's price asset (wS at S's, WETH at
  ETH's), as `liveSwapFloor` does, never at the entry's own price; a refusal while valuing it is the request's.
- **The route from another network.** The deposit and its two hub calls are today's; only the intent's destination
  fields differ (`dstChain` 146, `outputToken` the Sonic token, `dstAddress` the user's 20 bytes, as `@sodax/sdk` 2.4.0
  builds them). The Intents contract's fill pays the output straight to that address on Sonic (`sendToken` to the hub's
  own id), so no asset manager or message layer is involved on the way out. Not yet seen in a real fill.

Tests: `packages/core/test/sodax-sonic-payout.test.ts` (the SDK's own payouts on Sonic from Base, Arbitrum, Stellar,
Sui and Solana into each of the five, with and without fees, and from Sonic itself through the `createIntent` reader
(S to USDC, USDT to WETH, USDC to S), `fixtures/sodax-sonic-payouts.json` built by
`capture-sodax-sonic-payouts.mjs`; each wrong recipient, token, chain and term refused; a session without Solana or
Sui addresses; the floor), `packages/core/test/sodax-s6b2-differential.test.ts` (every recorded and built request
against the reader from before, with and without the member: only payouts on Sonic differ, and only with it), and
`reviewed-programs.test.ts` (the partner cards: every built payout on Sonic still not read, red W7).

### Sodax on Sonic itself: the USDC bridge there (Sonic swaps piece D1; built, in the demo behind the Sonic switch)

The shared reader can read a USDC bridge to Sonic itself from every source it reads a bridge from (Base, Arbitrum and
the other EVM networks with a vault member, Stellar, Sui, Solana), but only for a caller whose listing has a `hub`
member that lists Sonic's USDC: the staff demo's Sonic config, used behind Sonic's one switch. For every other caller
such a bridge is "a bridge withdrawal that differs from the deposit". For a bridge to Sonic the user signs nothing new and nothing on Sonic: the deposit is today's deposit
on the source network, and the user's hub wallet runs the hub calls.
- **The bridge's members.** `sodax-networks.ts` `SODAX_USDC_VAULT_MEMBERS` are the vault's spoke members (one per
  network, each a network's USDC hub asset and its decimals), as before. `SODAX_USDC_VAULT_HUB_MEMBER` is the vault's
  member on Sonic itself, kept apart from them: Sonic's own USDC `0x2921…8894` (Circle's), 6 decimals, which the vault
  holds directly with no hub asset in front of it. `checkSodaxVaultMembers` (run when the module loads) refuses a spoke
  member with the same address. `SODAX.bridge.usdc` (the spoke members with their networks' facts) is unchanged. The
  reader of a bridge from Sonic (`sodax-sonic-bridge.ts` `SODAX_SONIC_USDC`) derives its USDC from this member: one pin.
- **The check.** `sodax-deposit.ts` `checkBridgeCalls` finds the source (the deposit's own network's member) and hands
  the four hub calls to `checkBridgeVaultCalls` (the same order and words as before; the reader of a bridge that starts
  on Sonic will share it). The first two calls are today's: `approve(vault, amount)` on the source's hub asset and
  `deposit(that hub asset, amount)` on the vault. If the withdrawal names Sonic's USDC and the listing's own `hub`
  member lists it (`deliversOnSonic`; never when the source is Sonic's USDC itself), `sonicBridgeDelivery` reads the
  rest: `withdraw(Sonic's USDC, w)` on the vault with w exactly `amount × 10^(18 − source decimals)`, then a fourth
  call on exactly Sonic's USDC, value 0, exactly `transfer(address,uint256)` (canonical, nothing trailing), to the
  user's one EVM address (`ownRecipient`'s EVM rule; `'shown'` reads it without binding), of exactly `w ÷ 10^12`, so
  a Stellar amount with dust is refused. Anything else in those calls is refused with the spoke bridge's words. Every
  other withdrawal is read as before.
- **The reading.** Today's `SodaxBridge`, with `toChain` "Sonic" (`SODAX_HUB_DESTINATION.name`) and the recipient the
  user's EVM address (EIP-55).
- **Why the fourth call.** The vault's `withdraw` pays its caller: a real withdrawal on Sonic (tx `0xd408…fc60`,
  recorded in the fixture below, both providers) burned the caller's sodaUSDC and sent the USDC from the vault straight
  to that caller, rounded down to 6 decimals. So the withdrawal leaves the USDC in the user's hub wallet, and only the
  plain transfer after it delivers it to the user.
- **The vault, read 2026-12-21** (both Sonic providers, `packages/core/test/fixtures/sodax-sonic-vault-reads.json`):
  `tokenInfo(Sonic's USDC)` 6 decimals, no deposit or withdrawal fee, supported, and `maxDeposit` 1,000,000 USDC. That
  is a cap on what the vault holds of Sonic's USDC in total, not on one deposit: it held about 37,042 USDC, so about
  962,957 USDC of room. Once the vault is full, a deposit of Sonic's USDC (a bridge from Sonic) fails on the hub; a
  bridge to Sonic deposits the source's hub asset (under that member's own cap) and needs the vault to hold the USDC
  it withdraws. Its `rateLimits()` is `0xA198…11CC`, an ERC-1967 proxy (implementation `0xda89…e41a`, 11,422 bytes)
  owned by Sodax's Safe on Sonic, on the upgrade watch since the USDT bridge piece (`sodax-vault-rate-limits`); the vault's own `rateLimits()` word (slot 6 in `VaultToken`'s source; set by `initialize` only) is watched too, so the vault still naming that contract is checked (`sodax-usdc-vault-settings`, a note when it differs, in every USDC bridge reading), and so is the sodaUSDT vault's, the same implementation and slot (`sodax-usdt-vault-settings`, in the Sonic-start and USDT bridge readings, as `sodax-usdt-vault`). Its verified source (read for the USDT bridge
  piece, `RateLimits` on SonicScan) limits a vault's share supply and a holder's share balance, nothing per token:
  the USDC vault has a floor of 100,000 sodaUSDC of supply, which a bridge can't trip (it mints and burns the same
  shares), and any of its admins can pause it, which stops every deposit and withdrawal on both Sodax vaults. A bridge
  to Sonic that the hub can't complete (the vault full or short of USDC, or paused) fails on the hub after the source
  deposit, and the USDC waits in the user's hub wallet, as for any bridge today.

Tests: `packages/core/test/sodax-bridge-to-sonic.test.ts` (the SDK's own bridges to Sonic from Base, Arbitrum,
Stellar, Sui and Solana, `fixtures/sodax-sonic-bridges.json` built by `capture-sodax-sonic-bridges.mjs`, each read
as the exact amount to the user's EVM address, and Stellar's with dust refused; each wrong recipient, each amount one
unit off in each call, the fourth call on another token, on the hub asset manager, with another function, value or
trailing bytes, and a fifth call, refused; without the member nothing changes; the vault's recorded `tokenInfo`; every
single-byte change of the hub calls) and `packages/core/test/sodax-s6d1-differential.test.ts` (every recorded and
built request against a frozen copy of the reader from before, `test/sodax-before-s6d1/`, with and without the member:
only the bridges to Sonic differ, and only with it).

### The USDT bridge through Sodax's sodaUSDT vault (Sonic swaps, the USDT bridge pieces; built, in the demo behind the Sonic switch, its three USDT rows listed)

The shared reader and the reader of a bridge that starts on Sonic also read a USDT bridge: Base or Arbitrum to
Sonic, Sonic to Base or Arbitrum, and directly between Base and Arbitrum (D1214), through Sodax's sodaUSDT vault
`0xbDf1…e876`. Only for a caller whose listing's own `hub` member lists Sonic's USDT `0x6047…eaF9`: the partner cards'
listing has no `hub` member, and the demo's Sonic config lists Sonic's USDT only once its row is cleared (off
`KNOWN_TOKENS_AWAITING_TECH_LEAD` and on `KNOWN_TOKENS`). In the demo (piece D5b, `mainnet-demo.ts`):
- **The tokens.** `MAINNET_DEMO_SPOKE_USDT`: Base's USDT `0xfde4…9bb2` and Arbitrum's `0xFd08…Cbb9` (6 decimals,
  USDT's price asset, $0.95 to $1.05; hub assets the vault's spoke members; Arbitrum's shown "USDT", D1214), marked
  `bridgeOnly`. `MAINNET_DEMO` never lists them; `mainnetDemoWithSonic(hub, awaiting, listed)` adds both only once all
  three USDT rows (`known-tokens.ts`: Sonic's, and Base's and Arbitrum's at 8453 and 42161) are cleared: off the
  awaiting list AND on `KNOWN_TOKENS` as a `token` named USDT with 6 decimals at that exact address (`allUsdtCleared`;
  a row deleted instead of listed stays held). Since the Tech Lead's check of 2026-12-22 all three are listed (Base's
  and Arbitrum's from Sodax's package, D1220), so the Sonic config lists Base's and Arbitrum's USDT; without the Sonic
  switch (every env but sandbox-dev) every USDT request is still refused (`mainnet_not_allowed` on 146, unpriced elsewhere).
- **All three at once, at request time** (`allUsdtCleared`, `refuseHeldUsdt`): while any USDT row awaits or is not
  listed so (deleted included), every call
  of any of the three USDTs is refused as unpriced, whatever the config lists: a send, an approval (to any spender, the
  intents contract and the router wallet included), a swap from Sonic spending Sonic's USDT (the spent token found by
  the address the intent names, which the `createIntent` reader returns as `token`, whether or not 146's own tokens list
  it, so a config whose 146 tokens are separate copies of its `hub` member's, or leave Sonic's USDT out, is held too), and a payout of it on Sonic.
- **The rule** (`checkBridgeToken`, after every bridge the demo reads, the asset-manager deposit branch and the
  wallet-router branch alike): USDC as before; USDT only when both ends' USDT and Sonic's (the vault's own member, the
  shared reader's gate) are listed in the config the request is read with and all three USDT rows are cleared (off the
  awaiting list and on `KNOWN_TOKENS`) at the time of the request (`usdtCleared`). Anything else is "a bridge of an asset other than USDC". So a config
  that lists a USDT still awaiting signs nothing with it, in either direction.
- **Bridge-only.** A swap that spends Base's or Arbitrum's USDT, or pays it out (by its hub asset, from any network,
  Sonic's intents contract included), and a plain deposit of it (no hub calls, which would leave it in the hub wallet),
  are "a Sodax call other than a bridge". Sends and approvals of them on Base and Arbitrum are read as any priced token's (the spoke
  approval `approve(asset manager, exact amount)` included; unlimited is over the cap).
- **The approval on Sonic.** The router-wallet spender takes Sonic's USDT too, once all three rows are cleared, on USDC's terms (the
  amount in full toward the cap; 0 allowed; another token, another wallet or S beside it refused).
- **The window.** The demo's card and the reviewed card share the title (`cardTitle`), which takes the bridged symbol ("Move USDT to Sonic"), though no reviewed listing reads USDT.
- **The vault table.** `sodax-networks.ts` `SODAX_BRIDGE_VAULTS`: one row per vault, `{ symbol, vault, members,
  hubMember }`. USDC's row is the sodaUSDC vault with `SODAX_USDC_VAULT_MEMBERS` and `SODAX_USDC_VAULT_HUB_MEMBER` (so
  `SODAX.bridge.vault` and the existing exports are views of it); USDT's is the sodaUSDT vault with
  `SODAX_USDT_VAULT_MEMBERS` (Base's USDT hub asset `0x2388…240F` and Arbitrum's `0x3C0a…5eE9`, 6 decimals each) and
  `SODAX_USDT_VAULT_HUB_MEMBER` (Sonic's USDT, 6 decimals). The vault has 16 more members on chain; none is listed, so
  none is a destination. Stellar, Sui and Solana have no USDT member. `checkSodaxBridgeVaults` (run when the module
  loads) refuses a table where a vault, a symbol or any member's hub asset is in two rows, a vault is a member, or USDC's
  row isn't first, and runs `checkSodaxVaultMembers` on each row.
- **The check.** `sodax-deposit.ts` `bridgeVaultsOf(listing)` is USDC's row for every caller, and USDT's too when the
  listing's own `hub` member's own `tokens` list Sonic's USDT. `checkBridgeCalls` finds the deposited hub asset among
  those rows' members on the deposit's own network; that row's vault is then the only one the four calls may name (the
  approval's spender, the `deposit` and `withdraw` targets), and the destination is a member of that row only:
  another listed spoke network's whose token there the listing lists by its hub asset (delivered by the hub asset
  manager; USDC's row too), or the row's member on Sonic (`sonicBridgeDelivery`, the plain `transfer` on that very
  token, listed in the `hub` member's own `tokens`; an inherited `tokens` lists nothing, for USDC too). So nothing crosses vaults: USDT in and USDC out, or
  the other way, matches no member or names another contract. A deposit of no row's member is "a bridge of an asset
  other than USDC" (or "USDC or USDT" when the caller reads both). `SodaxBridge.symbol` is the row's, `'USDC' | 'USDT'`.
- **From Sonic.** `sodax-sonic-bridge.ts` `SODAX_SONIC_BRIDGE_TOKENS` is each row's member on Sonic with its row.
  Call 1's target picks the token among those the listing reads; `asset` is the listing's own entry for it; calls 2
  to 5 go to `checkBridgeVaultCalls` bound to that token's row. A listing without Sonic's USDT reads a USDT route as
  before ("a bridge of an asset other than USDC").
- **The SDK's crossings.** In raw mode `bridge.createBridgeIntent` builds a bridge between the two vaults' tokens too
  (USDT to Stellar USDC, Base USDT to Sonic USDC, Sonic USDC to Base USDT, and the rest): it deposits into the source's
  vault and withdraws from the destination's. Each is refused at the withdrawal ("a bridge call on another contract").
- **What it rests on.** `reviewed-programs.ts` `SODAX_USDT_BRIDGE_READING`: the vault (the USDC vault's implementation
  `0xba52…bee8` and code hash at another proxy, the same owner Safe), the rate-limit contract both vaults call, and
  its `records`: the vault, `sodax-hub-asset-base-usdt`, `sodax-hub-asset-arbitrum-usdt`, `sodax-vault-rate-limits`,
  the hub's records, the router's, and Base's and Arbitrum's own. `SODAX_SONIC_BRIDGE_READING.records` gains the
  vault, its two members and the rate-limit contract, and every USDC bridge entry's `code` gains the rate-limit
  contract (the USDC vault calls it too). The USDT reading lists the hub's records but the hub manager's (it sets only
  the Solana and Sui payout limits, where no USDT bridge pays out). Sonic's USDT is pinned by address only, as Sonic's USDC is.
- **The vault, read 2026-12-21** (Sonic block 84,405,578, both providers, the same answers;
  `packages/core/test/fixtures/sodax-usdt-vault-reads.json`): each member supported with no deposit or withdrawal fee
  and 6 decimals; `maxDeposit` caps what the vault holds of each in total (Sonic's USDT 500,000, about 493,739 of room;
  Base's 20,000, about 6,864 of room; Arbitrum's 100,000); the two vaults take neither's Sonic token; the rate-limit
  contract was not paused. Once Base's room is used up, a USDT bridge from Base fails on the hub after the Base
  deposit, and the USDT waits in the user's hub wallet, as for any bridge today.

Tests: `packages/core/test/sodax-usdt-bridge.test.ts` (the table and its load-time check; the recorded reads; the SDK's
own USDT bridges, `fixtures/sodax-usdt-bridges.json` built offline by `capture-sodax-usdt-bridges.mjs` with @sodax/sdk
2.4.0, each read as the exact amount to the user's address; every crossing refused; one refusal per field; every
single-byte change; without the member every USDT bridge reads as before), `packages/core/test/sodax-s6d5a-differential.test.ts`
(every recorded and built request and route against frozen copies of both readers from before, `test/sodax-before-s6d5a/`,
with and without the member: only the requests that deposit or pull USDT differ, and only with it, plus one real
Solana deposit of SOL with bridge-shaped hub data, whose refusal now names both tokens), and
`scripts/test/reviewed-programs-check.test.ts` (the new records fail on an upgrade, other code or a new owner).

### Instant sign-in: the API's part (D982 piece 3; migration 0040; live on sandbox-dev since 2026-12-09, behind its switch)

The API side of instant sign-in (`instant-signin-spec.md`; routes in `api.md` "Instant sign-in"; checks in
`security.md` "Instant sign-in: the API"). Behind the env's switch, off unless a person sets it; on a contract before
v5 it does nothing on chain. The flow, once the contract (piece 2), the API's write relay (piece 3's second part) and
the vault (piece 4) exist:

1. **First sign-in.** The vault's wallet record (`POST /v1/wallets/record`) makes a `pending` row per chain in
   `wallet_fingerprints` with a salt the API works out from `FINGERPRINT_SALT_KEY` and answers with them; the vault
   computes each entry and writes it on chain through `POST /v1/wallets/fingerprints`: the API works each entry out
   again itself, reads `get_wallet_fingerprints`, and relays `record_wallet_fingerprints` from the session pool only for
   chains still missing and only once every session-pool key may call it (`fingerprints/pool.ts`); the row becomes
   `on_chain`, with that session as its writer.
2. **Sign-in after.** As soon as it has the Google token, the vault asks `POST /v1/wallets/lookup` beside the
   sign-in itself; the API answers the wallet's path (from the chain), its `on_chain` and `confirmed` records and their
   salts. As `/v1/login` does (D979), it starts the two request-independent views (`get_config`, `get_issuer`) beside
   its token check, and with them (D1040) `get_scope` of the app's own scope when the app has no web client of its
   own (a sign-in through a shared client needs that view; it was read only after `get_config` answered). Its checks after the signature (since 2026-12-09): the audience and chain-gate reads, then the identity
   budget's limiter object (beside those reads only when the audience is known good without a chain read: the app's
   own Google web client, a cached `scope_for_client`, or since D1040, for an app with no web client of its own, one of
   Journear's shared clients as the env's config lists them), then the app's budget beside the session-key count, judged
   and charged in the documented order; the path's `get_identity` read comes only after those (5b and step 6's three budgets: identity, app, session key), and beside it
   (since 2026-12-09) the D1 read of the rows of the token's own wallet, used only when the chain names that wallet
   (an identity on its own path) and no older than 1 s, else read again once the path is known; a member's root's budget (`pathBudget`) is judged after that rows read has started. The vault checks each against the entry on NEAR and shows the addresses at once; it sends a `confirmed` one
   to an opted-in partner page (`earlyAddresses` on GET /v1/app), marked "not yet confirmed".
3. **When the key arrives**, the vault compares: equal, and it asks `POST /v1/wallets/fingerprints/confirm` (a
   different, later session confirms an `on_chain` record); different, and it reports
   `POST /v1/wallets/fingerprints/withdraw` (the record goes out of service; a `pending` one is deleted and made again
   by the next record; past D986's threshold a scope's later reports only dispute their own record) and, if a page had addresses,
   `POST /v1/wallets/early-addresses/discarded`. Passport Home reports its own mismatches through
   `POST /v1/home/fingerprint-withdraw`: after the wallet is opened in Home, one call per chain whose directory
   address differs from the derived one, only where the page went on (`home-export.ts`, beside the D967 report).

New tables (migration 0040, the API's D1): `wallet_fingerprints` (one row per wallet and chain, its state machine
enforced by triggers), `wallet_lookups` and `fingerprint_withdrawals` (two days), `fingerprint_holds` (the scopes, or
the whole env, whose reports are held: D986, `security.md`), `env_settings` and
`env_setting_changes` (the env's switches and their append-only audit), and `apps.early_addresses`. Staff commands:
`admin <env> instant-signin:status|on|off|member-pin|release|resolve-disputed|stop-sending|replay|check-record` (each change with an
audit line), `app:settings <app> --early-addresses on|off`. No derivation
path, key or address changes: the records are computed from addresses after the key exists.

**Alerts (D982, the alerts piece; migration 0041; live on sandbox-dev since 2026-12-09, behind its switch).** Two staff alerts, both in the API and
both inert while the env's switch is off (the watchdog only makes view calls and can't read the switch, so it has no
part): the vault's "unverified record" report (`POST /v1/wallets/fingerprints/unverified`: a served record both NEAR
providers contradict, chains only, sent once per sign-in in the background) raises `fingerprint_record_unverified`
once per wallet, chain and served record, with the wallet's Support ID (a vault's claim: staff check one row before
acting); the hourly run's count of records written raises `fingerprint_write_volume` for an hour
past max(200, 5 × the previous day's hourly average). Both reach staff through the admin's security feed, each with
its playbook. A counter view on the contract (for records written straight to it) is a later choice; the contract
stays v5.

### Instant sign-in: the vault's early check (D982 piece 4a; live on sandbox-dev since 2026-12-09, behind its switch)

The vault's half of instant sign-in that decides what is true (`instant-signin-spec.md` "The early check", "One rule for
showing anything", "When the key arrives"; checks in `security.md` "Instant sign-in: the vault's early check"). Piece
4b (the sign-in window's lines, the partner event, SDK 0.6.0; the next section) is driven by it. Files: `packages/web/src/vault/early-wire.ts`
(every request and answer shape it depends on, in one place), `early-check.ts` (the check), `early-signin.ts` (one
sign-in's early part and the page's state), its calls in `vault/api.ts` (`early*`), and hooks in `login.ts` (full sign-ins only;
never an unlock).

**Off unless this sign-in's GET /v1/app answer switches it on**, and only in an env with a second provider
(`rpcFallback`). Two switches (`early-wire.ts` `earlySwitches`; D988 point 1), as the API sends them on the vault's own
read: `instantSignin: true` (the env's switch, `EARLY_CHECK_FIELD`) runs the check, for the sign-in window's lines, for
every app; `earlyAddresses: true` as well (the app's own setting) lets confirmed addresses go to the partner's page
(`page` on the result). Only `true` counts; `earlyAddresses` without `instantSignin: true` is off. Off, the vault makes
no extra request and does exactly what it did before (tests count every request); an unlock never makes one either.
On, a full sign-in:

1. **Once the ID token passed its local check** (login step 7), starts the check beside the rest of the sign-in;
   nothing waits for it. For a passkey sign-in (D1088): once the passkey's answer passed the vault's check and any
   notice it led to was answered, and never while a removal of the passkey waits; the passkey proof's text stands in the token's place in the lookup, which (D1152) was already sent beside the vault's check and held until it passed, so here it is taken, not sent. All at once: `POST /v1/wallets/lookup` (the sign-in's own session parameters and token,
   signed by the session key; no retry), `get_identity` of the signed-in identity and
   `get_wallet_fingerprints(path, 1)` of its own path on **each provider alone**. Since step 0 (D982, 2026-12-09)
   there is no display deadline: the lookup is the sign-in's early part's own (`EarlySignin.startLookup`), not the
   check's, and runs until it answers, the sign-in ends (fails, is cancelled, the page goes) or 15 s, whatever the
   check does; the check waits for it with a 15 s outer bound (they were 1 s and 2.5 s). A provider read that fails is
   made once more on the same provider (`retryOnce` over `sharedViews`, which forgets a settled failure).
2. **The check**: both providers agree on the identity (D263's `confirmPath`; a member's root confirmed as an account
   root on both, and the root path's entries read on both); a first-ever own path (`opened` false on both) is "new";
   otherwise the lookup's path must equal the chain's and its generation both providers'; each chain's entry is
   recomputed from the lookup's address and salt with core's builder and compared, in constant time, with both
   providers' entries. Chains that pass are kept with their record state; salts are zeroed after. A chain whose served
   record doesn't recompute to the entry both providers agree on (the API's copy isn't the chain's) is told to staff:
   once per sign-in, in the background, `POST /v1/wallets/fingerprints/unverified` with the chains only (the alerts
   piece); never when the providers disagree or one has no entry, nor after the check has stopped.
3. **At the `chain` step** the result is let through (to piece 4b's hook) only if no link is attached, the identity is
   still the token's, and the sign-in's path equals the check's; a result that comes later is let through then, until
   the key arrives. Each address is a frozen `EarlyAddress` (not a string, `verifiedByKey: false`, no address in its
   string or JSON form); `displayable` is false for a chain this browser marked after a mismatch, and for a member whose
   device pin (D263) doesn't name the root when the env's member pin rule (decision 16) is on. Only `confirmed`,
   displayable chains may be shown in the window (`windowAddresses`), and sent to a page only when the app's setting is
   on too (`sendableAddresses`).
4. **When the key arrives** (pairing check passed, same path as shown, no move), compared chain by chain: equal on
   every checked chain: `confirmed`. A check that ends only after the key (or whose result was never let through) is
   compared when it ends, as "nothing sent": a difference withdraws, stops the page and marks the browser, and the
   sign-in is not touched. **The confirm** is decoupled from the display (step 0): a background
   `POST /v1/wallets/fingerprints/confirm` once the key has arrived and the lookup has answered, in either order, for
   the lookup's `on_chain` records equal to the key's address, when the one rule held at `chain`, the path did not
   move, the lookup named that path, every record it served equals the key's address, the page has not stopped, the
   sign-in has not failed yet and this sign-in's own write doesn't cover the chain; up to 3 tries 2 s apart on a network
   failure, a time-out or a 5xx. The first try can go before `done`, so a sign-in that fails at a later step (the
   email-sharing step declined) may already have confirmed (this key did derive those addresses; the code before step
   0 did the same); only tries 2 and 3 are dropped after a failure. A chain that differs (a derived address not in its canonical form differs too, but is never
   withdrawn): `mismatch`; the page runs no early check again until it is reloaded, this browser stores a mark for that
   wallet, records generation and chain (`early|signer|app|hash`, in the app's record store), and
   `POST /v1/wallets/fingerprints/withdraw` names the key's own address. If no chain that differs was sent to the page
   ("nothing sent", decision 15) the sign-in finishes as before, the reports in the background. If one was, the
   sign-in is refused: the key is zeroed, the vault waits for the withdrawals and
   `POST /v1/wallets/early-addresses/discarded` (at most 3 s), tries to revoke the session, waiting at most 6 s
   (`EARLY_REVOKE_WAIT_MS`; the request is then aborted; a try that failed or ran out of time is made once more in
   the background, 2 s later, with the same limit; `LoginChain.revoker` holds only the session's keys, the NEAR view
   and the API client) and fails with `wallet_check_failed`, even if the user cancels during the wait (the partner is told "The sign-in stopped to keep
   your wallet safe. No money was moved. Please sign in again."). A moved path compares nothing (a `path_moved` report
   only if a page had addresses).
5. **The outcome for piece 4b**, with the page's end (`pageEnd`: `confirmed`, `discard`, or none when nothing was
   sent): a refusing mismatch at once, before the rejection; `confirmed` (and a mismatch that doesn't refuse, the
   page's chains then all equal to the key's) only when the sign-in is really done, just before `loginProgress: done`,
   since the vault's last steps can still fail; such a failure gives `void` instead. A `void` from the comparison (a
   moved path) is told at once, never held: the last steps can wait on the user (the email-sharing step).
6. **Every other exit ends it once.** An error, a cancel, a newer sign-in, a logout and the time limit end it through
   `PendingLogin.abort` at once (even while `/v1/login` is still outstanding, which doesn't take the abort) and again,
   harmlessly, through the sign-in's own catch or the vault's last steps' catch; the vault's page really going away
   (`pagehide` not into the back/forward cache) ends it with the report started at once (keepalive, best effort; the
   sign-in itself goes on). Piece 4b gets one `void` outcome if a result was let through; if a page had addresses the
   API gets one discard report (`pairing_failed`, `identity_unchecked`, `timeout`, `page_closed` or `other`), except
   for the user's own action (a cancel, the sign-in window closed, a newer sign-in, a logout: `login_cancelled`,
   `popup_blocked`), which raises no staff alert (the spec).

The two providers' reads are shared with D980's early reads (one request per provider, method and arguments; each
judges by its own rules). Performance marks `hana-early:start`, `:looked-up` (the lookup's answer: its round trip
from `start`; step 0), `:checked`, `:released`, `:settled` time each step (no address or identity in them); with no
display deadline, `:looked-up` and `:checked` may come after `:settled`. Every failure of the early path, and every hook that throws (a mark, piece 4b's
hooks), is swallowed. The sign-in waits for none of it except the comparison, which is synchronous (it decides, sets
the page's stop and the browser's mark after a mismatch, and starts the requests in the background), and the bounded
reports of a refusing mismatch. No derivation path, key or address changes.

**The record write** (piece 4c; `packages/web/src/vault/early-write.ts`, the spec's "The write path" steps 3 and 4;
decision 11 and D988 call 3: the first sign-in writes, a different later sign-in confirms, the third shows). After a
full sign-in, never an unlock:

1. **Allowed by the early part** (`EarlySignin.writePlan`): this sign-in's GET /v1/app said `instantSignin: true`, the
   env has its second NEAR provider (without one the early part still starts but no plan is made: a record nobody can
   check early is never written), the one rule held at `chain` (no link attached, the token's own
   identity), the key's path is that path (no move) and the comparison found no mismatch; any failure clears it. The
   plan names the path and the chains to skip (the check found them on chain on both providers, equal to the key's
   address). It holds no address.
2. **Waits for two things, in either order**: the wallet record's answer (POST /v1/wallets/record, sent as before)
   and the sign-in being done (vault.ts, just after `earlyDone`, before `loginProgress: done`). The record's answer
   carries `fingerprints: [{chain, address, state, salt?}]` only when the API's switch is on, the key index is 0, its
   salt key is set and the contract is v5; without it nothing is sent (the vault never probes the contract).
3. **Works out the entries** (core `walletFingerprint`) for each `pending` row whose address is exactly the address
   this sign-in's key derived, in its canonical form, for a chain not skipped, in the fixed order; the salts are
   zeroed once used. A row `on_chain` or `confirmed` with another address means other addresses were recorded: nothing
   is signed for it and it is reported (`POST /v1/wallets/fingerprints/withdraw`, the key's own address,
   `sentToPage` and `shownInWindow` false). A `pending` row with another address (another device's record in flight)
   is left alone.
4. **Signs and sends once**: the session key signs core's `walletFingerprintWriteMessage` (the contract's session
   message at counter 0 over the payload with this signer, the session's path, generation 1, derivation version 1
   and the entries) and the vault sends `POST /v1/wallets/fingerprints {sessionPublicKey, entries, signature}`, in
   the background, 15 s limit, never retried, every failure dropped, only while the session is still the signed-in
   one. The API checks it again, relays it and sets this session as the rows' writer.

**Session uses.** None: the write's message is the session message at counter 0, which `derive_key` and
`revoke_session` never accept, and the contract doesn't move `used` for it (it only requires `used >= 1`, which the
sign-in's own derive made true). A write can't take a use from the sign-in or a later unlock, in `'session'` or
`'none'` persistence alike, whatever `maxUses` is.

**Never confirms.** The writing sign-in's confirm names only records its lookup found `on_chain`, which another
session wrote; the entries it writes were not on chain then, and the writer tells its sign-in's early part the chains
it writes before sending them (`EarlyWriteDeps.writing`, `PendingLogin.earlyWriting`), so a lookup that answers after
the write landed still never makes it confirm its own. The API also refuses a confirm
from the writer's session (its rule 2) and from a session opened less than 5 s after the record went on chain (rule 3).

### Wallet fingerprints: core builders (D982 piece 1; built, nothing uses them)

Piece 1 of instant sign-in, option B (`instant-signin-spec.md` "The fingerprint" and "What authorises a write";
D967, D982): the bytes the contract, the API and the vault will share. Piece 3 added the off-chain messages
(`messages.ts`: the lookup, withdrawal, confirm and discard texts the session key signs); the API (piece 3) and the
vault's early check (piece 4a) are its users besides the tests (above); no address or key changes. It is `@hana-id/core/wallet-fingerprint` inside the
repository (`packages/core/src/wallet-fingerprint/`, pure, no I/O), not in the root entry and left out of the
published build (`tsconfig.build.json` excludes it, as `src/passkey`); a test checks that only its own tests, the
API (piece 3) and the vault's `early-*` files (piece 4a, pages build only, never the partner client) import it.

| What | Bytes |
|---|---|
| The entry, one per chain (`walletFingerprint`) | SHA-256(`"hana-id/wallet-fingerprint/v1"` (29 bytes, no length) ‖ 0x00 ‖ salt (32) ‖ borsh(signer) ‖ borsh(path) ‖ generation u32le ‖ derivation_version u32le ‖ borsh(chain) ‖ borsh(address)) |
| The write payload (`walletFingerprintWritePayload`) | `"hana-id-wallet-fp-v1:"` ‖ borsh(signer) ‖ borsh(path) ‖ generation u32le ‖ derivation_version u32le ‖ count u32le ‖ count × (borsh(chain) ‖ entry (32)), 1 to 3 entries in the fixed order `stellar`, `evm`, `near` (a subset keeps it: `[evm, near]` yes, `[near, evm]` refused); an all-zero entry is refused, as the contract refuses it ("An entry can't be all zeros") |
| What the session key signs (`walletFingerprintWriteMessage`) | the contract's session message at counter 0: `"hana-id-session-v1:"` ‖ 0 u64le ‖ SHA-256(payload), 59 bytes; `verifyWalletFingerprintWrite` checks it (Ed25519, strict) |

The chain names are the fixed list `stellar`, `evm`, `near` (the wallet record's). An address must already be in its
chain's canonical form (the `G…` StrKey, EIP-55, the 64-character lowercase implicit id) and is refused otherwise,
never normalised: a lowercase EVM address would give another entry and later read as a mismatch. Constants:
`FINGERPRINT_GENERATION` 1, `FINGERPRINT_DERIVATION_VERSIONS` [1]. The builders take any u32 for both so the vectors
can show each value gives another entry; the contract puts its own generation into the payload, accepts only the
derivation versions in its list and never 0 (piece 2). Every text must be well-formed UTF-16: a lone surrogate is
refused, since UTF-8 would turn it into U+FFFD and two strings would give the same bytes. `walletFingerprint` zeroes
the preimage (it holds the salt) once hashed. `verifyWalletFingerprintWrite` is `@noble/curves` with zip215 off
(canonical encodings, S below the group order, small-order keys refused, the cofactored equation) **and** the
cofactorless equation the contract's `env::ed25519_verify` checks (ed25519-dalek's `verify`: the encoding of
[S]B − [k]A must equal R's bytes), after `isWeakEd25519PublicKey` (D987: the contract refuses small-order and
non-canonical keys itself, since NEAR's check accepts the identity point with the trivial signature). Without the
cofactorless check a signature whose R carries a small-order part passed the API and failed on chain (checked on
near-sdk's unit-test host, which runs the node's host function; re-review of PR 248, B3), spending a relay on a refusal.

Tests (`packages/core/test/wallet-fingerprint.test.ts`): `vectors/wallet-fingerprint-v1.json`, written by
`scripts/gen-wallet-fingerprint-vectors.mjs` with `node:crypto` and its own encoders (no part of `src/`) and pinned by
SHA-256, for the contract's tests to read unchanged: each chain's entry, the inputs that must give another entry
(the salt, the signer, the path, a multi-byte sub, `key_index` 2^31 − 1, each number, the address, a character moved
between signer and path), the inputs that must be refused (non-canonical addresses, chain names outside the list,
wrong lengths), four writes with their payload, message and a test-key signature (all three chains, one, and two
subsets in order), the writes that must be refused (out of order, and an all-zero entry, among them), and `refused_signatures`: the payload
signed at counter 1, a create proof's signature, another key, S + L, and a small-order key with the trivial signature,
each with what the TypeScript check does and, since D987, `contract: "refused"` for all of them, plus the other seven
small-order points and four non-canonical encodings with the trivial signature (16 in all). Lone surrogates are tested
in TypeScript only (the JSON file stays readable by Rust's parser). Domain separation: a scan of the repository's sources checks that both
texts are prefix-free against every other versioned `hana-id…` text (the entry's text is also ended by 0x00), and the payload differs within its first 9 bytes
from every other payload a session key signs (`hana-id-ckd-v1:`, `hana-id-ckd-link-v1:`, `hana-id-ckd-passkey-v1:`,
`hana-id-create-v1:`, `hana-id-create-passkey-v1:`, `revoke`). Not built here: the contract, the API, the vault, the
lookup and withdrawal messages, record states and everything the spec's later pieces do.

### Wallet fingerprints: the contract (D982 piece 2; on sandbox-dev's contract since 2026-12-09)

Piece 2 (`instant-signin-spec.md` "Contract changes"): `hana-signer` layout v5 (`contracts/hana-signer/src/fingerprints.rs`)
stores the entries above, once per wallet path and chain. It is **on sandbox-dev since 2026-12-09**, by a governed upgrade
(`operations.md` "Upgrading the signer to v5"); the vault's record write (piece 4c) calls it through the API's relay.

1. After a sign-in, the vault (a later piece) computes each chain's entry from the address and the salt, and the
   session key signs session_message(0, payload) over them (counter 0: it counts no use).
2. Anyone, in practice the relayer, sends `record_wallet_fingerprints`. The contract checks the session is live,
   unexpired and used at least once, the derivation version (1) and the entries (1 to 3, fixed order, none all
   zeros), and the
   signature over a payload it builds itself from its own account, the session's stored path and its own generation,
   so a session can only write for its own wallet on this deployment.
3. Each chain's entry is written once under (the path's identity key, `key_index`, generation 1, derivation version 1)
   and never changed: a later write answers `same` or `different` per chain and changes nothing. A sponsor's write
   costs it nothing in storage (the contract pays, 211 bytes for three chains); another caller attaches it.
4. Anyone reads them with `get_wallet_fingerprints(path, 1)`; `get_session_opened` gives a live session's opening
   time (for the API's confirm rule, a later piece).

The same upgrade also refuses small-order and non-canonical Ed25519 keys as session keys and updater keys (D987),
since NEAR's own check accepts a trivial signature for the identity point; the vault's WebCrypto keys are never such
keys, so no sign-in changes.

Exact methods, checks, events and figures: `contract-interface.md` "Wallet fingerprints" and "Changed in the wallet
fingerprint upgrade". No path, key, address or sign-in transaction changes. Not built here: the API's write path and
relayer allowlist, the vault, the lookup, and everything the spec's later pieces do.

## Key derivation

```
path   = {scope_id}#{provider}#{sub}#{key_index}          sessions.rs:175, e.g. s1#google#1102…#0
app_id = SHA3-256("near-mpc v0.1.0 app_id derivation:" ‖ signer account ‖ "," ‖ path)    ckd.ts:90
CKD    : MPC returns big_y = y·G1, big_c = msk·H(pk ‖ app_id) + y·a·G1; S = big_c − a·big_y (48 bytes),
         checked by e(H, pk) = e(S, G2) against the pinned ckdNetworkKey                ckd.ts:97
PRK    = HKDF-Extract(SHA-256, salt = "hana-id/chain-keys/v1/extract", IKM = S)       derivation.ts:46
info   = borsh("hana-id/chain-keys/v1/expand") ‖ borsh(ns) ‖ borsh(curve) ‖ u32le(account)   derivation.ts:56
```

The app key `a` is fresh for every derive and never 0: `newAppKey` draws it in `[1, n − 1]`, and the API
(`appKeyProblem`) and the contract (`BLS key is the identity point`, D969) refuse the identity app key, with which
the MPC's `big_c` would be `S` itself, public in the receipt. The app key decides only who can read the answer, never
`S`: this changes no path, `app_id` or address.

| Tuple `(namespace, curve)` | Output | Key rule | Address |
|---|---|---|---|
| `("stellar", "ed25519")` | 32 bytes | RFC 8032 seed (`Keypair.fromRawEd25519Seed`) | StrKey `G…` |
| `("eip155", "secp256k1")` | 48 bytes | `d = (int_be(okm) mod (n − 1)) + 1` (`mapHashToField`, FIPS 186-5 A.2.1) | EIP-55, one key for all EVM chains |
| `("near", "ed25519")` (D720, added 2026-11-11) | 32 bytes | RFC 8032 seed | NEAR implicit account id: lowercase hex of the public key; key `ed25519:<base58>` |
| `("solana", "ed25519")` (D1095, added 2026-12-16; account 0 only) | 32 bytes | RFC 8032 seed | base58 (Bitcoin alphabet, no checksum) of the public key; key base58(seed ‖ public key), 64 bytes |
| `("sui", "ed25519")` (D1095, D1103, added 2026-12-16; account 0 only) | 32 bytes | RFC 8032 seed | `"0x"` ‖ lowercase hex of BLAKE2b-256(`0x00` ‖ public key); key `suiprivkey1…`, Bech32 of `0x00` ‖ seed |

`account = 0` and `key_index = 0` in the MVP. `key_index ≥ 2^31` is refused by the contract (`sessions.rs:27`), the
API (`apps/api/src/validate.ts:12`) and core (`layouts.ts:18`). Golden vectors: `packages/core/test/vectors/
derivation-v1.json`, guarded by a SHA-256 constant test that fails with "address-changing edit"
(`packages/core/test/derivation.test.ts:62`). NEAR's tuple is additive: `DERIVATION_V1_NEAR`, outside the frozen
`DERIVATION_V1` constants (whose hash is unchanged), with its own vectors (`derivation-v1-near.json`, the same S
inputs, from an independent generator) and its own guard (`packages/core/test/derivation-near.test.ts`). Solana's is
additive the same way (D1095): `DERIVATION_V1_SOLANA` beside it, `derivation-v1-solana.json` (the same S inputs, from
`scripts/gen-derivation-solana-vectors.mjs` on `node:crypto`), its own guard (`derivation-solana.test.ts`, which also
derives each vector's address and key again with `@solana/web3.js`, a devDependency only, signs with the exported key
there, and checks that every pinned Stellar, EVM and NEAR vector is unchanged). `solanaSeed` refuses any account
but 0. Sui's likewise (D1103): `DERIVATION_V1_SUI`, `derivation-v1-sui.json` (the same S inputs, from
`scripts/gen-derivation-sui-vectors.mjs`), its own guard (`derivation-sui.test.ts`, which derives each address and
`suiprivkey` again with `@mysten/sui`'s `Ed25519Keypair`, a devDependency only, and checks that every pinned Stellar,
EVM, NEAR and Solana vector is unchanged); `suiSeed` refuses any account but 0.

Another provider value, `passkey`, is built in core and, since 2026-12-09, in a contract module that nothing calls
("Passkey proofs: core module", "Passkey proofs: the contract's verifier"); it derives nothing yet. Both compute the
same `sub` from the same shared vectors (the contract's test pins `passkey-v1.json` by the same SHA-256). Its
path is `{scope_id}#passkey#{sub}#{key_index}` with `sub` the 64 hex characters of the passkey identity rule, so that
rule is an address input for passkey users from the day the contract accepts them. It is guarded like the vectors
above (`packages/core/test/passkey-identity.test.ts`, "address-changing edit"). It changes no Google or email path:
the path format, `DERIVATION_V1` and every existing vector are as they were.

What decides an address, and when it freezes:

| Input | Changes addresses? | Status |
|---|---|---|
| MPC network and its CKD domain (`ckdDomainId`: each domain has its own master key, which never changes) | yes, all | fixed at the address freeze (mainnet MPC; domain 6 planned, D968) |
| Signer account id (in `app_id`) | yes, all | fixed when final accounts deploy |
| Path format `scope#provider#sub#key_index` | yes, all | fixed now (contract) |
| Scope id, Google `sub`, `key_index` | yes, per user / app | per login; `sub` is the same across clients, also in different Cloud projects (D42) |
| HKDF labels, tuples, key rules (derivation v1) | yes, all | names confirmed 2026-10-28; frozen at the address freeze |
| New chain tuples, new `account` values | no (additive) | open; `("near", "ed25519")` added 2026-11-11 (D720), final before the address freeze; `("solana", "ed25519")` added 2026-12-16 (D1095), final once shipped; `("sui", "ed25519")` added 2026-12-16 (D1103), final once shipped |
| `vaultOrigin`, `authOrigin`, `create_session_and_derive`, persistence, own vs shared client | no | `authOrigin` still breaks own-client redirect registrations if changed |

Contract v3 (email login, merged on `develop`, live on sandbox-dev since 2026-11-03) adds no input to this table for existing identities:
the path's `(provider, sub)` is the session's path identity, which is the token's own unless the identity is a member
of an account, when it is the account root's (an existing path, so linking never creates or moves an address). Email
identities use provider `email` and a `sub` derived off chain (`docs/email-login-spec.md` "Address impact"; frozen
at the address freeze). The web (batch 7) resolves the path as the contract does, from `get_identity` on its own RPC
(`packages/core/src/links.ts` `pathIdentity`): an identity that is "own" derives `scope#provider#sub#0` (Google byte
for byte as before, golden tests in `packages/web/test/vault/linking.test.ts` and `email-login.test.ts`), an active
member its account root's path, a pending member nothing. Linking moves no address: a member opens a path that
already exists. No path layout or derivation input changed in batches 7 and 8b.

Before the freeze, anything that changes an address must be called out (CLAUDE.md); after it, never. A scheme change
would be `hana-id/chain-keys/v2/extract`, opt-in, with v1 still derivable.

### Instant sign-in: what the window and the page are shown early (D982 piece 4b; live on sandbox-dev since 2026-12-09, behind its switch)

Piece 4b of instant sign-in, option B (`instant-signin-spec.md` "What each surface shows", "The event"): how the
vault shows the early check's result (piece 4a, the section above, decides what is true; this piece shows what it is
handed, and only that). File: `packages/web/src/vault/early-addresses.ts` (`EarlyDisplay`), made by `PendingLogin` for
every full sign-in (`display`), inert unless the early part lets a result through. Production connects it in every
build (`vault.ts` `loginContext`: `early` and `earlyPort`); with the env's switch off nothing is shown and every
request and message is as before (tests compare every request, port message and window notice).

**Pushed, not pulled.** The early part calls the display's `observer()` (`EarlyObserver`): `onResult(result, control)`
when it lets a result through, `onOutcome(outcome)` when it tells one. `PendingLogin` calls `atChain(window, {linked})`
at the chain step (a link closes the display: nothing is shown), `keyArrived(addresses)` and then, in the same
synchronous block, the early part's `settle` and `settled(outcome)` when the key arrives. A result the early part never
lets through is "nothing early". The display maps the result itself and fails closed: the window's lines are
`windowAddresses(result)`, the page's `sendableAddresses(result)` (the app's setting, from the sign-in's own GET
/v1/app), each `unverifiedAddress` re-checked (canonical, a known chain, each chain once, the page's a subset of the
window's) and the attempt 32 hex; one that fails makes the whole result nothing. The page's `attempt` is the early
part's (one per sign-in). It never takes `confirmed` on the early part's word alone: it holds the key's own addresses
and compares them itself, at the outcome and again at the end (`close('success', session addresses)`). Once the key
has arrived, the outcome has come or the sign-in has ended, nothing new goes to the window or the page.

**One ordering for "nothing after the key".** The display stops sending at `keyArrived`, which comes before the early
part's `settle`, after which the early part ignores `sentToPage`; a page send reports first, `control.sentToPage(chains)`
then `page.send` in one synchronous block (a report that throws sends nothing). So every address that reaches a page
was reported before the comparison, and a mismatch on it refuses the sign-in (piece 4a). `control.shownInWindow()` is
called once the window's lines have landed in their slot (a write whose every try failed showed nothing).

**Stages.** A result let through also sends `loginProgress: wallet_found` (a found wallet) or `wallet_new` (a first
sign-in), after `chain`, only to an SDK of 0.6.0 or later (`vault.ts` `newPending`; core `LOGIN_STAGES`); React's
`useHana().loginStage` is the running sign-in's last step.

**The window** (Journear's sign-in window, every app, once the environment's switch `instantSignin` is on, D988 point 1) gets four follow-up notices that need no answer (`packages/core/src/relay.ts`), each carrying only
shortened forms (`shortWalletAddress`, core `early-addresses.ts`: `0x3623…fE72` in the address's own case,
`GA7QY…VSGZ`, `3f2a…9c01`): `early_found` (lines, 0 to 3) or `early_new` at the chain step, then `early_confirmed`
(the key's own lines: the "Still loading" mark goes) or `early_discard` (back to the plain wait) just before the last
word: `early_confirmed` when the key arrives with a confirming outcome (the early part's `confirmed`, or a mismatch on
chains the page never got), else `early_discard`, except a first sign-in whose key arrived: "Creating your wallet"
stays to the last word. A refusing mismatch or a `void` (a moved path, a check still running, any exit) sends
`early_discard` at once: a refusal's stop can be seconds away (the reports, the revocation), and lines from a record
known to be wrong must not stay on screen until then. The window (`email-page.ts` `showEarly`) shows "Loading your wallet" or "Creating your wallet", the lines
marked "Still loading", "Finishing sign-in…" under them; any other notice ends it. A notice is written only when
the follow-up channel has room for the ones that must follow (`FollowChannel.noticeIfRoom`: 4 slots for
`early_found`, 3 for `early_confirmed`), so the last word always fits. An early notice's write is tried up to 3
times, 700 ms apart (`EARLY_NOTICE_TRIES`, `EARLY_NOTICE_RETRY_MS`), on a network error, a 429 or a 5xx; a 409 (an
earlier try landed) or any other refusal ends it. The vault waits at most 2 s (`EARLY_VERDICT_WAIT_MS`) for the
verdict before its last word, then sends `early_discard`. A slot whose every try failed would hide everything after
it from a window not in its early wait (a lost `early_found` or `early_new`: the `done` banners, the `stop`), so
before the channel closes (after the last word, on every path: `done`, `stop`, a link's wait, a removal) the vault
writes `early_discard` into each early slot whose write hadn't landed within 6 s (`EarlyDisplay.fillHoles`,
`EARLY_HOLE_WAIT_MS`, bounded again for the rewrite; a 409 means the slot is filled). The last word is written
meanwhile in its own slot, and the sign-in's answer never waits on this. `shownInWindow` is reported only once the
`early_found` write has landed. In its early wait the window reads each slot with a 5 s
long-poll (25 s otherwise); only in its early wait, after an empty read it looks one slot ahead, and moves past the
empty slot only when the next one is the last word (`done` or `stop`: the empty one can only have been the early
wait's end). Anything else read ahead is kept for its turn (`readAhead`), so every other notice keeps its strict
order. Outside the early wait (instant sign-in off, or its wait over) nothing is read ahead: the window makes exactly
the reads it made before instant sign-in.

**The page** gets `unconfirmedAddresses {attempt, addresses}` (full canonical addresses, the chains found) only when
the result's `sendableAddresses` has them and all of these hold at the moment of sending: the port asked
(`hana_unconfirmedAddresses {mode: 'read-only'}`, answered `{enabled}`; an SDK older than 0.6.0 is answered
`{enabled: false}` at once and nothing is read), its SDK is 0.6.0 or later (`UNCONFIRMED_SDK_MIN`), and the
newest-sent `GET /v1/app` said `instantSignin: true` and `earlyAddresses: true` (`earlySwitches(app).page`) within 10 s on
the larger of two clocks (the server-corrected clock and the monotonic one, as `consentConfirmed`); only `true` counts.
Answers apply in the order their reads were sent (by send order, `readApp`'s `seq`, never by clock: two reads sent in
the same tick are still ordered), so an older `true` never overwrites a newer `false`. An answer older
than 10 s is read again before the send, at most once per 2 s (`EARLY_REREAD_MS`; a failed read is off until then),
and a fresh answer, yes or no, is kept for its 10 s, so a page that keeps asking can't make reads back to back. So
that the send rarely waits for that read (0.4 to 0.8 s on sandbox-dev, paid by almost every passkey sign-in), it is
started early: when the sign-in's answer (the Google token, or the passkey's answer) reaches the vault and the
sign-in's own `GET /v1/app` lets the page have early addresses, the display asks the page's side to prime
(`EarlyDisplay.answerReached` → `EarlyPagePort.prime` → `vault.ts` `primeEarlyAddresses`). The vault then reads
`GET /v1/app` once, in the background, unless the port never asked (or its SDK is too old), a read is already on its
way, or the answer in hand stays fresh for `EARLY_PRIME_LEFT_MS` (5 s) more; a read of its own, as the sign-in's start re-read
(`reReadForSignin`: the saved answer stays what a sign-in runs on while it runs, and it is saved only on the same terms;
the two never run side by side: a sign-in starting while the early read is on its way takes that read as its fresh
one; which answer is newest is decided by send order, never by clock). It counts as the release's re-read for
`EARLY_REREAD_MS`, so a failed early read leaves nothing sent unless 2 s have passed by the release. That read runs beside the token
check and the lookup, so by the release (about 2 s after the answer) it has landed. The rule at the send is unchanged:
the answer must be under 10 s old at that moment; a read still on its way is waited for (not sent again), and if what
it brought is 10 s old or more, or it failed, the send reads again as above (within `EARLY_REREAD_MS`'s limit) and
fails closed. The answer's arrival, not the
chain step, was chosen as the start: it is the earliest moment a release can follow, so the read is hidden behind the
token check and the lookup, and it stays fresh until 10 s after it, which covers the release unless the lookup or the
chain step takes longer than that. The
send also needs the key not yet arrived, no outcome yet and the sign-in still open: the read of the setting races
them and loses. Then exactly one `unconfirmedAddressesEnd {attempt, outcome}`: `confirmed` only at the sign-in's
success, just before `loginProgress: done` (then `accountsChanged` and the result, as before), only after the early
part's `confirmed` page end and only when every address sent is exactly the key's and the session's own; `discard` at
once on a refusing mismatch or a `void`, and on every other exit: an error, a cancel, a newer sign-in (`newPending`
closes the old display first), a logout, the time limit (each through `PendingLogin.abort`, which ends the early part:
`void`), the vault's page going away (`pagehide`: `void`), and `finishLogin`'s failure. A sign-in aborted before its
chain step (`offerContinue`'s blocked window) never had a result, so nothing was sent.

**A mismatch** where only the window had the lines: `early_confirmed` with the key's own lines, nothing to the page.
Where the page had them (refusing): `discard` to the page and `early_discard` to the window at once (back to the plain
"Finishing sign-in…"), then the sign-in fails with `wallet_check_failed` (piece 4a): the page hears `discard` before
the error, the window shows the stop text
"The sign-in stopped to keep your wallet safe. No money was moved. Please sign in again from the app."
(`auth/errors.ts` `WALLET_CHECK_FAILED_TEXT`), and the SDK's `userMessage` is the same without "from the app".

**The SDK** (`packages/web/src/client/unconfirmed.ts`, `client.ts`): `createHana({unconfirmedAddresses: 'read-only'})`
sends the request after `ready` (an older vault's 4200 is ignored). Each address becomes a frozen `UnconfirmedAddress`
(`chain`, `status: 'unconfirmed'`, `display`, `readOnlyAddress` as a getter over a private field, so spreading,
`structuredClone` and `postMessage` carry no full address; `toString`, `toJSON` and `Symbol.toPrimitive` give
`display`). `hana.unconfirmedAddresses` holds the open set. The SDK holds a `confirmed` end until `hana.addresses`
holds the signed-in addresses (just after their `accountsChanged`, or the login's result), then emits it, so a page,
and React, never has neither; it says `discard` instead if any unconfirmed address isn't the signed-in one for its
chain. Every `accountsChanged` settles a held end, also one that changes nothing (a sign-in back into the wallet the
page already has, e.g. "Continue signing in", which has no `login()` answer); should none come, it is settled
`EARLY_CONFIRM_BACKSTOP_MS` (2 s, on `HanaClientDeps.timers`) after `loginProgress: done`. The SDK sends `discard` itself when `login()` settles
without an end, on a new `login()`, on `destroy()` (before `destroyed`) and when the vault connection is lost (before
`disconnect`). Nothing goes into the address state, `accountsChanged` or the adapters. React: `useHana().unconfirmedAddresses`.
The demo app asks for them and shows the shortened lines only: at once in its *Signed in* pill (the EVM one,
`0x3Ab7…a5fd · loading`) and in the list under it (every early chain), for every login method, until the confirmed
addresses replace them (D1148); its *Copy diagnostics* says when, after the click, they came (`earlyShownMs`).

### Instant sign-in step 1: the window leaves at the chain step; Journear's card (D990; live on sandbox-dev since 2026-12-10)

The Tech Lead's call of 2026-12-09 (D990): the sign-in window may close before the wallet is ready, by default. Files:
`packages/web/src/vault/login.ts` (`PendingLogin.leaveAtChain`, `PopupTask`'s release), `signin-card.ts`
(`SigninCard`), `launcher.ts` (the card's drawing), `vault.ts` (one card per
sign-in, `retrySignIn`), `packages/web/src/auth/email-page.ts` (`showLeave`), core `relay.ts` (the `leave` notice) and
`protocol.ts` (the `left` stage). No contract, API or SDK change; every released SDK works with it. On by default;
staff turn it off per environment with `early-close:off` (GET /v1/app's `earlyClose: false`, read by `earlyCloseOn`
in `early-wire.ts` before the `leave` slot is reserved and before its banners read; migration 0043, D990). A page
already open follows a change: a sign-in whose vault's newest GET /v1/app answer is POLICY_FRESH_MS (10 s) old or more
re-reads it in the background as it starts (`reReadForSignin` in `vault.ts`, after the sign-in has taken its step-2
answer; never awaited), and the chain step takes the newest-sent answer (`earlyCloseNow`; by send order, never by
clock), the earlier one if the re-read
failed or hasn't answered. The re-read is its own read (`readApp`, the same apply path as `appConfig`): the saved
answer stays in place while it runs, so a sign-in started meanwhile takes it at once, and only a re-read that succeeds
replaces it, when nothing newer has begun or settled. A failed or timed-out one changes nothing. At most one runs. Everything else the sign-in reads stays on its step-2 answer.

**When the window may leave.** At the chain step (`ctx.progress('chain')`), before the early display's own notices,
`leaveAtChain` writes `{t: 'leave', banners}` to the next follow-up slot when all of these hold: the sign-in has a
follow-up channel (an app with email, or a token-first Google sign-in in an env with an email issuer), no link is
attached at the chain step, the app has no `at_login` email-sharing sheet (it is shown in the window after the key),
the sign-in wasn't aborted, and the channel has three free notice slots, this one included
(`FollowChannel.reserveIfRoom`, `LEAVE_RESERVE`). The slot is taken at once and settled once (`settleLeave`): the
banners come from a `get_account` read started right after the own-path check (`accountBanners` with no actions
offered). When that read answers within 1.5 s (`LEAVE_BANNERS_WAIT_MS`, `PopupWatch.leaveBannersWaitMs`) and the
sign-in is still going without its key, the slot gets `leave`. Otherwise it gets `early_discard` and the window stays,
as before D990: a failed or slower read (the link banners, a security notice, then come with the last word), a
failure, a cancel or a newer sign-in (`withStop` fills the slot through `beforeStop` before the stop is written, so
the window reads the stop at once), or the key arriving first. A failed write's slot is refilled with
`early_discard` like an early notice's (`fillWriteHoles`). Before the chain step nothing changes: email matches, consent screens, case A/B and the member's
notice (D961) are asked in the window as before.

**The wait's timer on a busy page (D990, 2026-12-09).** A timer can fire late when the page is busy, with the
banners' answer already waiting behind it in the same queue. When the 1.5 s timer fires more than 100 ms late
(`LEAVE_TIMER_LATE_MS`, measured on the vault's monotonic clock) the sign-in yields one more task before settling
the slot, so an answer already there wins and the window leaves. The extra task is a `MessageChannel` message, not a
timer (`yieldTask`): a page in the background holds even a 0 ms timer for a second or more, a message is not held. So
the added delay is one task (well under a millisecond on an idle page, as long as the page's queued work otherwise);
the 1.5 s timer itself is still a timer, and on a background page the browser may fire it up to a second late, which
is exactly the case this handles. If none is there the slot is settled with
`early_discard` as before, and the mark `hana-early:leave-timed-out` (`LEAVE_TIMED_OUT_MARK`) is set, so how often
the window stays for this reason can be counted (`operations.md` "Measuring the gain"). The window still never
leaves without the banners' answer.

**What the window does with it** (`showLeave`). It applies the filter it applies to `done`: any banner worth
showing (a pending link, a link added in the last 7 days, an older link not yet dismissed in this browser) and the
window stays, says nothing to the vault and reads the next slot, so the vault's notices and its last word (`done`
with the banners' actions) come as before. Otherwise it ends its follow-up, shows "Almost done" / "You can close this
window. Your wallet is loading in the app." (`LEAVE_TEXT`), tells the vault `hana:auth-progress {stage: 'left'}` (with
the D400 ack) and closes itself. A window the browser won't let close keeps those words.

**The vault's side.** Writing `leave` releases the popup (`PopupTask.releasePopup`, `released`; the vault tells the
card, `windowReleased`): from then a closed window is "gone", never a cancel (the D347 watch and `armClose` stop
acting; a `left` signal before the release is ignored). The vault learns the window has gone from `left`, from the
watch seeing it closed, from a close the watch saw before the release (the user closed it after the token: it has
left at the release), or from a possible COOP switch's deadline passing after the release; then it skips the 2 s wait for the verdict
(`beforeLastWord`), writes no more window notices and no last word (`afterword` closes the channel), and the card
takes over. If the window stays, the vault sees no `left` and goes on as before (window notices, the 2 s wait, the
last word).

**A repeat sign-in call joins (quiet sign-in piece 1, D1009; live on sandbox-dev since 2026-12-10).** `hana.login()` called while a
sign-in runs no longer replaces it (`client.ts` `login()`, `client/login.ts` `LoginAttempt`); `eth_requestAccounts`
and `hana.stellar.getAddress()` go through the same call. In order: (1) another `method` or `emailHint` than the
running one replaces, as before (a call with no options never does); (2) an attempt still waiting for a click on
"Sign in with Journear Passport" (its window was blocked and no window has connected) is replaced: the new call
has a click; (3) an attempt that is **loading** joins: the page has seen `loginProgress: chain` at least once for
it, counted only after that attempt's own `popup_connected`, and sticky, because the vault can send `chain`,
`key_pending`, `chain`; the SDK sends `hana_signinNudge`, and focuses the window if it is still open (it stayed
for a link, the email-sharing sheet or a slow read, and the card draws nothing while it is open); (4) an attempt whose window (the SDK's own handle) is
open joins, and the window is focused; (5) a closed handle with no `chain` seen: the SDK sends `hana_signinNudge`
and waits for `{ loading }` before it replaces anything: `true` joins; `false`, a refusal or the attempt ending
first replaces (the replacing window then opens one port round trip after the click; a browser that no longer
counts that as the click blocks it, and the card's "Sign in with Journear Passport" is the fallback). A joined call
gets the first call's outcome through a promise of its own, with its own copy of the addresses object. The vault
answers `hana_signinNudge` (`vault.ts` `signinNudge`) with `loading: true` only while its pending sign-in is not
aborted and past its window: `SigninCard.pastWindow` (the vault wrote `leave`, or the window has left), or, in an
env with no follow-up channel (no email issuer, so never a `leave`), `PendingLogin.windowClosedItselfAfterToken`
(the token was read and the window said it relayed and closes itself; a nudge or a waiting approval window then
tells the card its window left, `cardWindowGone`, so the nudge, the slow words and a failure's card work there
too; with neither, no card is drawn for that sign-in); where the card shows the loading wallet it then says "Almost ready…"
(`CARD_TEXT.almostReady`, state `almost-ready`, no click action, the same fixed words as the label the page is
told) until the sign-in ends or the slow words replace it. The nudge never starts, ends or
changes a sign-in. A sign-in still belongs to one tab: another tab's `login()` starts its own, as before.

**Signing while the wallet loads waits for the wallet (quiet sign-in piece 2, D1009; live on sandbox-dev since 2026-12-10).** The wait
lives in the SDK. While its sign-in attempt is loading (the same sticky `chain` as above) and not yet settled,
`HanaClient.#walletWait()` holds every signing entry point: `#request` for the approval methods (so
`hana.stellar`, `hana.signRaw`, `hana.requestAutoApprove`), and, before their own address checks, `hana.ethereum`
(`#afterWallet`: `personal_sign`, `eth_signTypedData_v4`, `eth_signTransaction`, `eth_sendTransaction`,
`wallet_sendCalls`), `hana.near` (`#afterWallet`) and `hana.evm.sendSponsored`. All of them run it synchronously, so
`ApprovalWindows.prepare(true)` opens `/approve?from=partner&v=…` in the click as a **waiting** window; with no
window (no activation, a blocker) the SDK sends `hana_signinNudge` and the card says "Almost ready…".
`prepareApproval()` during the load opens the same waiting window. Nothing is sent on the port until the attempt's
promise resolves; then `walletReady()` makes the window claimable for `CLAIM_MS` (8 s) from that moment, the calls
run in the order they were made, each exactly the call a signed-in page makes (`#own`, `#txCall`, the fill, the port
request), and the first claims the window (`popupOpened`). One wait per attempt (`WalletWait`), at most
`MAX_WAITING_CALLS` (100) calls. It rejects 4100 (`data.reason: 'signin_ended'`, `data.signin` the sign-in's code)
when the attempt fails, is cancelled, is replaced (its promise rejects `login_cancelled`) or `logout()` is called,
and the SDK closes its waiting window (a `logout()` during the load ends the attempt itself too: the vault answers its
`hana_login` at the sign-out, D1026, so by the time `logout()` resolves `status` is `logged_out` and `walletLoading`
false, with any SDK); a transaction call is refused if the chain changed during the wait; a call
that ends without a request lets go of its hold and the window closes when no call holds it. The SDK polls its
window's `closed` every 0.5 s (`WAITING_WINDOW_POLL_MS`): closed after the vault's `approvalWaiting` is the user's
"no" (4001 `window_closed` for every waiting call, D1156; the sign-in carries on); closed without it (an older approval page or vault
closed it after 8 s) keeps the calls waiting, nudges the card, and the request later goes to the card's "Review in
Journear Passport". In the vault (`approvals.ts`), a partner-opened window's hello with nothing queued asks
`signinWait()` (`vault.ts` `signinWaitFor`: the pending sign-in is not aborted and its `chain` step began): the
window is adopted, marked `waiting`, sent `hana:approve-wait {state: 'loading'}` (or `slow`), and counts as the
window in use (a second one is told to close). The window's `hana:approve-waiting` becomes the port event
`approvalWaiting` for an SDK of `APPROVAL_WAIT_SDK_MIN` (0.6.0) or later. The vault sends `slow` when the card's
slow timer fires, `done` when that same sign-in succeeds (the window is then an adopted, unused window like any
other: the flagged request reaches it, an auto-approved or refused one closes it, 8 s without a request and it
closes itself), and closes it (`hana:approve-close`) when that sign-in fails or is aborted (`abortPending`: a
cancel, a newer sign-in, a sign-out, at the abort itself). The approval page (`approve-page.ts` `onWait`) takes the
message only from the vault, only in a partner-opened window, only before any request was drawn: state
`signin-wait`, fixed words, no button, the adopt timeout held (`WAIT_HOLD_MS`, 5 min 30 s at most) until `done`.
The vault still refuses a signing request without a session, and the guard's delay counts from the request's draw.
Old and new mix safely: an older page ignores the wait message and closes after 8 s, an older vault sends none, an
older SDK is sent no `approvalWaiting`; each ends at the card's button. No deploy order is needed: `deploy:env`
deploys the vault and then the pages seconds apart, and that mix is one of these (`operations.md`). A window never
waits while a session is live (`signinWaitFor`): a sign-in started over a live session leaves approval windows as
they were, drawn for the live session's own account.

**The window's layout while the wallet loads (D1245; built, switched off in every env).** With the manifest's
`approvalWindow.earlyLayout` on, the waiting window shows its normal layout instead of the fixed words alone
(`packages/web/src/auth/early-layout.ts`). The switch is a constant of the vault's build and of the auth pages' build
(`HanaEnv.earlyLayout`); no API or contract change, and only the message below needs a newer SDK. Off, both are as described above, byte for byte.

- **What it shows.** Who is asking (the request's own header with the app's tile, from `hana:approve-app`, which the vault sends just before
  each `hana:approve-wait`: app name, site, logo, badge), "Your account" with a grey bar, grey bars, **Cancel**, a
  picture of Approve with a spinner, and "Almost ready…" or "Taking a bit longer…" under them. Never an address, amount,
  coin or network logo, fee or guess. Without `hana:approve-app` (an older vault) the header is grey too. The picture of Approve is not a
  button.
- **When the request arrives** it is drawn as always, by the same code. In a window that waited (`.waited`) the button
  row sits at the bottom, before and after, so Reject is where Cancel was; a request taller than the window (in a
  wide one, than the 720 px card) pushes the row down. The guard starts at that draw, as before; Approve
  keeps the spinner for the guard's first second. People may still be pressing the picture then, so in a window that
  waited every press (mouse, touch, pen or key, held keys too, anywhere in it) before Approve is on starts the guard's
  second again, and so does letting go; while anything is held (a finger, a mouse button, Enter or Space) nothing arms
  it, moves included (`approve-page.ts` `holdOff`, `pressedBeside`): Approve turns on only after a full second with
  nothing pressed. A release that never comes (a cancelled touch, a lost focus) doesn't keep it off. The guard itself
  (`approve-guard.ts`) and every window that didn't wait are unchanged.
  A press that began before the content came, or in the 500 ms after (`NEW_CONTENT_MS`), does nothing on anything new
  except Reject. A focus on Cancel moves to Reject. Screen readers hear one status: the wait's words, then the request's
  title.
- **After Cancel.** The window posts `hana:approve-cancel`, then its bye. That, or the window seen closed before it was
  sent a request, refuses (4001, `rejected`) every request the vault already had, those still in its own checks included
  (`arrive`), and the next new one that needs the user and comes without a new click, once, until 8 s after the wallet is
  ready (`AFTER_CANCEL_MS`, `approvals.ts` `refusedByCancel`). It is needed because an app that called
  `prepareApproval()` is not told its window closed. A new click (a request the SDK opened a window for, or a new
  window's hello), a failed sign-in and a sign-out end it. A request approved automatically never reaches it. A window
  that closes itself is no Cancel.
- **Limits.** The vault can't tell an app's own `ticket.cancel()` from the user closing the window, nor a new click
  whose app awaits something before it asks (and opened no window) from a request that follows by itself: each is
  refused once within that time. A request the SDK opened a window for that reaches the vault after the Cancel counts as
  a new click and goes to the card's button.
- **Old and new mix**: an old page ignores `hana:approve-app` and shows the words alone; an old vault ignores
  `hana:approve-cancel` and takes the bye; an old SDK needs nothing.

**A message at once (D1245's second part; same switch, off in every env; needs an SDK after 0.10.2).** A message needs
nothing from the wallet to be read, so the window can show it while the wallet loads.

- **SDK** (`client.ts` `#messageWait`). `hana.stellar.signMessage`, `hana.near.signMessage` and `hana.evm.signMessage`,
  called while the wallet loads, open the window as before and send the vault `hana_signEarly {method, params}`: the
  signing call's own params, with no address for EVM. Only the sign-in's first waiting call does. The vault answers
  `{wait: true}` or, at the end, `{method, result}`. On `wait`, and from an older vault (unsupported, 4200), the call
  waits for the wallet and is sent as today.
- **Vault** (`vault/early-message.ts`, `Approvals.holdMessage`). It takes one message a sign-in, only while that sign-in
  loads its wallet, and keeps one copy. `decodeEarlyMessage` (`packages/core/src/decode/early-message.ts`) decides
  whether it may show early: readable text up to 4 KiB, not a hash, not a sign-in message, and no address or public key
  anywhere in it, whole or shortened ("0x2c75…5c23"); names such as `alice.near` pass. The vault sends the waiting window `hana:approve-early {id, kind, bytes}`: no address. When the
  wallet is there, that copy goes through the ordinary signing path with every check, under the same id, and first in
  its window: no other request is sent to a window that still shows the message.
- **Window** (`approve-page.ts` `showEarlyMessage`). It runs the same check itself, then draws the message with the
  request's own code: a grey bar for the account, **Reject** instead of Cancel, still a picture of Approve. The request
  must then have the same id, kind, site and bytes, or it gets no Approve. Only the account changes on screen; open
  details, scroll and focus stay. The exception: when the account is out of view (a long message scrolled
  down, or a zoomed-in window), the window goes back to it, once, and nothing arms Approve until it has been in view for
  two frames; one too large to fit counts once its top is in view (`showAccount`). Approve and its guard start at the request, as above. What is known only with the
  wallet (the shared wallet's and the shared email's lines) goes under the message, above the buttons, instead of above
  it, so the text being read doesn't move.
- **How it ends.** That "no" is to the message and to any request the vault already had behind it (the rule a
  Cancel has); one that comes later is asked as usual, unlike after a Cancel on the grey bars. Reject: 4001 `rejected`; the window closed: 4001 `window_closed`; the sign-in failed, was replaced
  or the user signed out: 4100 `signin_ended`. A message refused by the ordinary checks closes its window.

**What the page is told while the wallet loads (quiet sign-in piece 4, D1009; live on sandbox-dev since 2026-12-10).**
All of it is in the SDK (`packages/web/src/client/client.ts`); nothing new leaves the vault. `hana.walletLoading` is
true while the page's own running `login()` has seen its window's part end (`loginProgress: chain` after its own
`popup_connected`, the same sticky mark piece 1 joins on) and has not settled; `walletLoadingChanged` says each
change once (`#syncLoading`, called wherever the running sign-in starts, loads, ends, or the client is destroyed or
disconnected). `hana.walletReady()` resolves with the addresses when signed in, with the running sign-in's own
copy while one runs, waits for `ready` while unlocking, and otherwise rejects 4100; it opens nothing and sends the
vault nothing. The SDK adds one visually hidden `role="status"` element (`data-hana-status`, polite) beside the
vault frame, in `config.container` or the body, and writes two fixed strings into it with `textContent`
(`ANNOUNCE_TEXT`): "Signing in…" when the flag turns true and "Signed in." when the sign-in ends with a wallet. A
loading sign-in that fails by itself (not the page's own cancel, sign-out, other method or `destroy()`), or whose
vault goes down, says the card's own failure heading, "Sign-in didn’t finish.". The two ends are emptied after
`ANNOUNCE_CLEAR_MS` (5 s), and "Signed in." at once when the status leaves `logged_in`. All of it is kept empty
while the vault's launcher is on show (the `ui` event), whose own frame speaks then. `createHana({ announce: false })` adds no element. `destroy()` removes it. React:
`useHana().walletLoading` (one render per change) and `useHana().walletReady`. The demo's two sign-in buttons show
a loading mark and `aria-busy` from the flag.

**The card (quiet sign-in piece 3, D1009; live on sandbox-dev since 2026-12-10).** `SigninCard` (one per sign-in, disposed of when a
newer one starts) draws in the vault frame's button, 320×72, through `Launcher.status` (shown when no flash and no
intent shows). A card is a heading and at most one button: `LauncherCard` is `{state, heading, button?}`, and there is
no type for an address line any more. What it shows after the window has gone:

| When | The card | The label the page is told |
|---|---|---|
| The wallet is loading, the page's SDK is 0.7.0 or later | nothing | nothing (no `ui` event) |
| The wallet is loading, any older SDK (or a pre-release, or no version) | "Loading your wallet…" | the same words |
| The page asked again while loading (`hana_signinNudge`) | "Almost ready…" | the same words |
| Still loading 12 s after the window left (`CARD_SLOW_MS`) | "Taking a bit longer…" | the same words |
| The wallet arrived | hidden (no "ready" words) | `launcher: hide`, if a card was on show |
| A failure once the window was let go | "Sign-in didn’t finish." and the button "Try again" | "Try signing in again" |
| A stop (`wallet_check_failed`) | "Sign-in stopped." and the button "Sign in again" | "Sign-in stopped" |
| A session cut off by a removal (`data.reason: 'session_cut_off'`, D1044; from contract v7 on, whose cut-off follows a passkey's removal taking force and any unlink, so a Google or email sign-in can meet it too, passkeys on or off) | "A sign-in was removed." and the button "Sign in again" | "Sign in again" |

The slow words replace "Almost ready…" and stay; a nudge after them changes nothing; a nudge before the window has left
is not remembered. The version test is `sdkAtLeast(hello.sdk, QUIET_SIGNIN_SDK_MIN)` (core `early-addresses.ts`,
`'0.7.0'`), read once at the hello into `sdkQuietSignin` and passed to the card as `quiet`; nothing else reads it, so a
page that names another version changes only its own card and its own `ui` events. The packages are 0.7.0 from the
release commit on (D1018, branch `release/sdk-0.7.0`): a page built from it is quiet; every older build gets the one line. A failure or a stop is a
clickable intent pushed once the window was let go (`released`, even before its `left` arrives); the stop's full words
("Sign-in stopped. We stopped it to keep your wallet safe. No money was moved.") are `login()`'s error message. A cancel
and a used-up session show nothing. A failure card goes after 30 s on show (`CARD_FAILED_MS`; time the tab was hidden
does not count), at a sign-out (`logout` disposes the card) and when a session starts (`adopt`); a `left` after the
sign-in ended draws nothing. A visually hidden `role="status"` `aria-live="polite"` node in the vault document
(`jp-card-live`) says the heading of a card that shows, once per change; when the frame shows from hidden it waits
200 ms (`LIVE_FIRST_DELAY_MS`). A window the watch already saw closed has left when the banners read fails or is too
slow: the slot gets `early_discard` and the card takes over. The tap is the frame's own trusted click (`isTrusted`): it
removes the card and opens a fresh sign-in window (`retrySignIn`: `newPending('vault')`, `openLoginPopup`; blocked, it
falls back to `offerContinue`). Nothing opens a window without that click. A sign-in whose window never left draws
nothing.

**No address in the card.** The card shows no address, shortened or whole, no chain name and nothing to copy, for any
SDK. `EarlyDisplay` (`early-addresses.ts`) writes the sign-in window's notices and sends an opted-in page its
`unconfirmedAddresses` (D982), and nothing to the card: `EarlyCardPort`, `cardDrawn` and the lines' drawing are gone.
So `shownInWindow` in a withdraw report means the sign-in window's notice landed, and nothing else.

**What stops a sign-in at the key.** `early-signin.ts` `settle`: a key that differs from an early address is a
`mismatch`, and it refuses the sign-in (`wallet_check_failed`, `earlyStop`) only when that chain's address was sent
to the page (`sentChains`). A mismatch on a chain no page was sent finishes the sign-in with the key's own addresses.
Either way the withdraw report to staff is sent for each differing chain. A moved path is `void` (an opted-in page is
told `discard`) and never a stop.

**Measuring the load.** Two User Timing marks in the vault frame, `hana-early:window-left` and
`hana-early:wallet-ready` (`CARD_MARKS`), beside the early part's marks; for `pk_test_` apps `lastLogin.timings.loading`
is the same span on the vault's clock (absent when the window stayed; added only while the port's record has room,
`timingIfRoom`). `CARD_SLOW_MS` is set from these (D1009 decision 6; `operations.md`). Since D1088
`lastLogin.timings.early` (also only while there is room) is the time from the sign-in's answer reaching the vault (the
Google token, or the passkey's answer) to the early part letting a returning wallet's result through at the chain step
(`EarlySignin.releasedAt`); absent when nothing was let through. The demo's diagnostics show it with the other stages.
Since D1152, a passkey sign-in's `lastLogin.timings.earlyLead` (also only while there is room) is how long before the
end of `verify` its held lookup was sent: the lookup's overlap with the vault's check. It is there only when the early
part took the held lookup.
The lookup itself is measured too (core `LOGIN_TIMING_LOOKUP`, `pk_test_` apps only, and only for a wallet answer: a
`{known: false}` is never timed, not even its round trip): `lookupRtt`, the
`POST /v1/wallets/lookup` request's round trip on the vault's clock (not its signing), and, from the API's own
`timings` on a wallet answer, `lookupServer` (its total) and its phases grouped as `lookupServerGate` (`app`),
`lookupServerLimits` (`ipLimit`), `lookupServerToken` (`tokenCheck`), `lookupServerBudgets` (the `budgets` lap: 5b's
chain reads and the budgets), `lookupServerChain` (`standing`: NEAR `get_identity`), `lookupServerReads` (`rowsRead`:
D1's wallet rows, both reads when there are two) and `lookupServerInsert` (`record`: the `wallet_lookups` row)
(`login.ts` `LOOKUP_SERVER_GROUPS`). The port's record has no room left for them, so they follow the if-room rule as a
group: added after `loading`, `early` and `earlyLead`, the entries supplied all or none, only while the record has room for every one
(`timingGroupIfRoom`); a record that would pass 48 keys gets none. The API adds `timings` only to a `pk_test_` app's
wallet answer: every "no" stays the same `{known: false}` body, so its phases never tell which step said no. Measuring
changes nothing in the lookup: its steps, their order, its budgets and its insert are as before.

### Removed by quiet sign-in piece 3: the card's lines, the saved copy and the copy before the key (D990 step 1b, D992, D997)

Live on sandbox-dev from 2026-12-10 until the second deploy that day (`dc30cb6a32b9`), which carried piece 3; a tab
opened before that deploy still runs them until it reloads.

- **Step 1b, the checked addresses in the card** (D990): removed. The early check still feeds the sign-in window and
  an opted-in page.
- **Step 2, this browser's saved copy** (D992; `saved-lines.ts`, `own|…` entries holding the wallet's shortened
  addresses and salted hashes, sealed, up to 90 days): the code is deleted, nothing writes an entry, and every `own|…`
  entry a browser still holds is deleted when a vault opens its store (`dropRemovedEntries`, in the background, each
  delete tried twice, never blocking a sign-in), whichever app wrote it. Besides the card, the copy's lines also went
  to the sign-in window while it stayed; the window now shows only the on-chain check's lines.
- **Step 3, the card's copy** (D997: a whole address offered for copying where the saved copy and the on-chain check
  agreed): deleted, with `EARLY_COPY_WHEN_AGREE`, the copy controls, the warnings and the stop on a moved path. One
  part stays for one release (D1009 decision 4): a warning an older vault left owed (`copy|…`, a time and nothing
  else, at most 24 hours old) is still shown at a vault start after `ready`, "If you copied an address just now, don’t
  use it." (`COPY_WARNING_NOTICE`, `showOwedCopyWarnings`), until tapped, then deleted. Nothing writes one. The release
  after removes that reader (`copy-warning.ts`) and deletes any entry left.
- The API still accepts `copy_` discard reports (`apps/api/src/fingerprints/discarded.ts`): an old tab can still
  send one.

### Sign-in speed in the browser: marks, the callback's two calls, the warm-up, kept files (D994; live on sandbox-dev since 2026-12-10)

Five small changes in `packages/web`, none of which changes a message a partner's page gets, a word on screen, a
policy (CSP) or a derivation input. What each saves is in D994.

**Marks (cut 16, the browser's half).** Fixed names on User Timing, nothing else in them (no token, key, `sub`,
address, app or slot id), set for every app (pk_live_ too), in the style of `hana-early:*`:

| Where | Mark | Set when |
|---|---|---|
| sign-in window, `/login/callback` (`CALLBACK_MARKS`, `auth/callback-page.ts`) | `hana-signin:callback` | the page's script starts (each of its runs) |
| | `hana-signin:google-seen` | the head start sent to the email issuer (an env with one; its answer has no mark, as nothing waits for it; D1246) |
| | `hana-signin:tokeninfo`, `hana-signin:tokeninfo-done` | Google's tokeninfo asked, answered |
| | `hana-signin:slot1`, `hana-signin:slot1-done` | the access token's write to follow-up slot 1 sent, stored |
| | `hana-signin:to-google` | leaving for Google's second, silent step |
| | `hana-signin:relay`, `hana-signin:relayed` | the ID token's write to the login relay sent, stored |
| sign-in window, `/login/email` (`EMAIL_PAGE_MARKS`, `auth/email-page.ts`; since 2026-12-09) | `hana-signin:follow-page` | a load of the page after a Google leg starts its follow-up mode, just before its first read of the vault's notices (once per load; not on a load that shows the address screen, nor when an email sign-in goes on to the follow-up mode without a load) |
| vault frame (`SIGNIN_MARKS`, `vault/login.ts`) | `hana-signin:token` | the relayed answer reached the vault |
| | `hana-signin:access-read` | slot 1's access token read (an app with email login) |
| | `hana-signin:match`, `hana-signin:matched` | google-match sent, answered (each attempt) |
| | `hana-signin:record`, `hana-signin:recorded` | an app without email login (D1006): google-record sent, answered or failed (after the sign-in succeeded) |
| | `hana-wallet:sent` (`NEW_WALLET_MARKS`, `vault/one-wallet.ts`; D1246) | only while one wallet per person is on: a login that would open a wallet is sent to the API (each try) |
| | `hana-wallet:refused` | the check answered that login instead of a wallet; why is never said |
| | `hana-wallet:clear` | google-match said `clear`, so the window may leave before the login's answer |

A window keeps its marks only until it navigates, so the first callback run's marks are read before the silent step
(operations.md "Measuring a sign-in in the browser"), and the same durations also ride to the vault in a pk_test_
app's `timings`: stages `firstLoad` (the first callback load, navigation start to script start) and `firstPrep`
(script start to leaving for Google: tokeninfo and slot 1's write), taken out of `google`; details `accessRead` and
`matchRtt` inside `verify` (`matchRtt` runs beside `chain` instead for a new wallet while one wallet per person is on, and is reported when it had answered by the end of `chain`; `packages/core/src/timings.ts`; `apps/smoke/README.md` has the table). The relay payload
takes at most eight timing keys (`RELAY_TIMINGS_MAX_KEYS`, unchanged, so a tab still running an older `vault.js`
takes the payload): the window's record is cut to fit (`auth/login-storage.ts` `fitRelayTimings` drops the first
leg's two names first), never the sign-in. That holds in both places a window builds a relay payload's timings: the
callback page's relay and the email page's (an email sign-in after a Google leg adds five names to what the entry
carried). And an entry parked for the chooser after Cancel at Google no longer carries the cancelled leg's two names
(`withoutFirstLeg` in `goBack`). The API's own phases are `apps/api`'s half of cut 16.
A sign-in in D1057's order (sign-in first on a returning browser; switched on in the code, not deployed yet) adds no mark and no timing
name, and none changes meaning: it has no `firstLoad`, `firstPrep` or tokeninfo marks (there is no token_first first
leg), `google` and the callback stages are its first callback load's, the callback page runs twice (`callback`,
`relay`, `relayed`, then `callback`, `google-seen`, `relay`, `relayed` for slot 1's write), and `accessRead` and `matchRtt` appear
only when the vault waited for the email check, as in any order.

**The pairing check's fixed half during the NEAR wait (2026-12-09, D994 item 11).** The pairing check in
`decryptCkd` has two sides. The left one depends only on the path's app id and the pinned network key (nothing
secret, nothing of the answer), so the vault computes it while NEAR and the MPC work. No request, timing name or mark
is added.

- `PendingLogin.checkAhead` arms one timer 2 s into the chain step (`CHECK_AHEAD_AFTER_MS`,
  `PopupWatch.checkAheadAfterMs`). Not at once: the computation blocks the frame's thread (about 10 ms on a laptop,
  several times that on a slow phone), and the start of the chain step is when the `leave` notice and the card's early
  lines are written; 2 s is past the longest wait for the banners (1.5 s), so the block cannot land inside it.
- Core's `ckdCheckAhead(appId, key)` returns an opaque handle that `decryptCkd` takes as an optional fifth argument.
  `decryptCkd` uses the handle only when it was made for exactly that app id (all 32 bytes) and that key text;
  otherwise (a path that moved, D962; another key; a handle it did not make; none, because the key came within the
  2 s) it computes the side itself, as before.
- The network key's own validation, the right-hand side and the equality are the same code either way, and the
  result is byte for byte the same (tested over the frozen derivation vectors). The timer is cleared when the chain
  step ends and never fires for an ended sign-in.

The app key and the derive signature are made at the chain step, as before: making them at the key step was built,
reviewed and removed (D994 item 11 says why). What the precompute saves is there too (about 10 ms on a laptop;
several times that on a slow phone).

**The callback's two calls side by side (cut 10).** token_first's first run asked Google's tokeninfo for the access
token's `sub`, waited, then wrote the access token to follow-up slot 1, waited, then left for Google. It now starts
both, waits for both and judges as before (tokeninfo's answer first, then the write's). One request is made that was
not made before: slot 1 is written for an access token tokeninfo then refuses or can't check. That value is encrypted
under the login's relay key, written once, and never read (security.md says why); it expires with the slot (120 s).

**The warm-up (cut 9).** When a sign-in's window goes to Google (at once when the sign-in can only go to Google, else
when the window says `google`, the JWKS prefetch's moment, D979), the vault frame (`warmForToken`) sends, once a
sign-in: one request to the env's **second** NEAR provider alone, shaped as a `get_config` view (`vault/near.ts`
`warmSecond`: the same POST and headers as a read, so the browser reuses its connection and its preflight answer; the
first provider is warm from the scope check; nothing in an env with one provider), and, in an app with email login,
an `OPTIONS` to `/v1/email/google-match` (`vault/issuer.ts` `warm`). `OPTIONS` is not a method a browser sends across
origins unasked, so on a browser with no preflight answer for that address the issuer sees two requests, the
browser's own preflight and then this one; it answers both before any handler, counting no limit. That is on purpose:
the browser's preflight cache then holds google-match's answer, so the real POST goes out at once (a plain GET to the
issuer's health line would open the connection but not do that). Neither request carries input (no token, identity,
app key, session). The vault never reads, parses, keeps or judges either answer's body (the second provider's is not
a read: whatever config it answers with decides nothing, and it gets no parse work out of the frame); what the
browser keeps is the open connection and its own preflight answers. A failure changes nothing; the NEAR request ends
after 5 s (`WARM_SECOND_TIMEOUT_MS`) at the latest, and both end with the sign-in. Both origins are in the vault
page's `connect-src` as written. So "the fallback is asked only when the primary fails" (Q9) now has one exception
per Google sign-in: that one request, whose answer is not used. An email sign-in and a link get nothing.

**An app without email login whose sign-in is recorded (D1006, 2026-12-10).** Its sign-in sends the issuer one
request, `google-record`, and only after `/v1/login` succeeded (D269: unchanged). The warm-up now readies that
address too: the same `OPTIONS`, to `/v1/email/google-record` (`warm(signal, 'google-record')`), at the same moment
and under the same rules (no input, answer untouched, once a sign-in, ends with it). So the record's POST finds the
connection open and the preflight answered, and the address reaches the session that much sooner after the wallet
opens (the gap of D995 item 15 is shorter by a connection and a preflight, not closed). Slot 1 is still not read,
and nothing of the sign-in goes to the issuer, before `/v1/login` succeeded. Two marks measure it:
`hana-signin:record` (the request left) and `hana-signin:recorded` (it answered or failed).

**Kept files (cut 8), integrity values, and the callback's preconnect hints.** The auth pages' build writes
`_headers` at the auth origin's assets root (`build-auth-pages.ts` `assetHeaders`): `/assets/*.js`, `/assets/*.css`
and `/assets/files/*.woff2` get `Cache-Control: public, max-age=3600, must-revalidate` (`KEPT_CACHE`; the lifetime is
the one constant `KEPT_SECONDS`, one hour, the Tech Lead's choice on 2026-12-09 over a year, D994). No `immutable`,
and no `stale-while-revalidate` or `stale-if-error`: past the hour a browser uses none of them without asking the
origin again (with the file's ETag: an unchanged file is a 304 and another hour). Cloudflare's static assets read the
file at deploy (it is never served) and apply it to what the Worker passes on from the assets binding
(`apps/api/src/pages/host.ts` `staticAsset` keeps the binding's headers), checked with wrangler 4.151.1's own asset
server. Before: every such file was asked for again on every page load (`max-age=0, must-revalidate`). So the gain is
within a visit (the sign-in window's later pages, `/login` → `/login/callback` → the second callback load, load
nothing again) and on a return within the hour; a return after that pays one conditional request per file, as before.
Only content-hashed names are reached, and the build refuses to write the file otherwise (`keptProblem`). The pages
themselves stay `no-store` (the Worker's own header) and name the hashed files of their build, so a deploy reaches
every browser at its next page load and `deploy-check` reads what it read. The hour is a property of our own
Worker's answers only: files served by anyone else on the origin have whatever lifetime that party chose
(security.md, "Sign-in speed in the browser").

**The asset epoch.** `ASSET_EPOCH` (`build-auth-pages.ts`, now 1) is written as the first line of every script and
stylesheet the build emits (`/* hana-assets <n> */`, esbuild's `banner`), so it is part of each one's content, of the
hash in its name and of its integrity value. Raising it by one and rebuilding renames every script, chunk and
stylesheet with no source change (the fonts keep their names); the same epoch and source always build to the same
names. It is the lever for the two compromise playbooks: after someone else served files under the names this source
builds to, the clean pages name files no browser holds. `pages.test.ts` builds at two epochs and checks that no name
and no integrity value survives.

Each page's HTML names its stylesheet, its module and each of the module's chunks with an `integrity` value
(`sha384-…` of the built file, `integrityOf`; `pageHtml`), so a browser refuses a copy of one that is not this
build's (kept from another deploy, or changed on the way): a refused module or chunk leaves the page empty rather
than running it, a refused stylesheet leaves the page unstyled with its scripts running. The chunks are covered
through their `modulepreload` links, which now come before the module's tag. What that reaches, as
measured in `static-cache.spec.ts`: the module and the stylesheet in Chromium, Firefox and WebKit; the chunks in
Chromium only (Firefox and WebKit don't apply a `modulepreload` link's value to the module's own import, so there a
wrong chunk lasts as long as its own lifetime: the hour for one our Worker served, until the epoch renames it
otherwise). Not covered anywhere: the fonts the stylesheet names (CSS has no integrity for them). The vault's script
has its own value on the vault page's tag (below). The build refuses a bundle that would load a script later, which no
tag would cover (`lateImportProblem`): an `import('./file')`, which esbuild's metafile lists, and an
`import(someVariable)`, which esbuild neither lists nor warns about (checked on 0.28.2), so every emitted script's
text is searched for `import(`; and it stops on any esbuild warning (`warningProblem`; esbuild runs silenced but its
warnings are returned). Because the values are of the exact bytes, nothing between the build and the browser may
rewrite a script or stylesheet (operations.md says which Cloudflare settings stay off). `deploy-check`'s `pages`
group checks that after every deploy (`scripts/lib/deploy-check-integrity.ts`): it reads each auth page, fetches each
script and stylesheet the page names (about 40 requests) and compares the served bytes' sha384 with the value on the
page's tag; a mismatch fails the check and names the file.

`/login/callback`'s HTML also names its
own `connect-src` origins (the API; Google's tokeninfo in an env with an email issuer) in
`<link rel="preconnect" crossorigin>` (`pages.ts` `authPagePreconnect`), so those connections open while its script
loads.

**The vault's script: content-hashed, kept for the hour, named with an integrity value (2026-12-09, the rest of cut
8; branch `perf/vault-js-kept`).** Before, the vault page named `/vault.js`, one name for every build, asked for again
on every vault load (a conditional request, usually a `304`). Now:

| File on `vaultOrigin` | What it is | Kept by a browser |
|---|---|---|
| `/vault?pk=…` | the vault page, rendered per request by the API Worker; its one script tag written by the vault Worker | never (`no-store`) |
| `/assets/vault-<hash>.js` | the vault, one module, no chunks (`packages/web/scripts/build-vault.ts`): line 1 the build id (`/* hana-build <id> */`), line 2 the asset epoch (`/* hana-assets <n> */`), so both are in its bytes, its name and its integrity value | one hour: `public, max-age=3600, must-revalidate` (`KEPT_CACHE`, the same constant `KEPT_SECONDS` as the auth pages' files; the vault root's `_headers` has the one rule `/assets/*.js`) |
| `/vault.js` | a pointer, not the script: two comment lines and no code, the build id and then `/* hana-vault-script /assets/vault-<hash>.js sha384-… */` (`@hana-id/env/build-id` `vaultPointer`) | never (`max-age=0, must-revalidate`, the assets' default) |

*Who writes the tag.* The API Worker renders the page and does not hold the build's files, so it still names the
script by its fixed address (`apps/api/src/vault/page.ts` `VAULT_SCRIPT_TAG`,
`<script type="module" src="/vault.js"></script>`: the page it renders is byte for byte what it was). The vault
origin's Worker (`apps/api/src/pages/host.ts` `vaultPage`), which is deployed with the files as one version (so the
page names a file its own version holds; the browser's separate request for that file can reach the other version
for the seconds a vault deploy spreads, a `404` and a vault that does not start for that one load: security.md "The
vault's script"), reads the
pointer from its own assets binding (side by side with the API call: the page waits for the API alone) and replaces
that one tag with `<script type="module" src="/assets/vault-<hash>.js" integrity="sha384-…"></script>`. Nothing else
of the page changes: every header is the API's (the CSP too: the module is same-origin, under the page's own
`script-src 'self'`; **no directive changed**), the config is untouched. Only a `200` page is rewritten (a `403` or
`503` has no script and is passed on as it came). It refuses, with the same `503` page as when the API can't be
reached (no config, no script; logged `vault_host` with `script_missing` or `page_unexpected`): a root with no
pointer or a file there that is not exactly one (only a path of the form `/assets/vault-<8 base32>.js` and a
`sha384-` value of 64 base64 characters are ever written into the tag), and a page that does not hold the API's tag
exactly once (the inlined config cannot contain it: `jsonForHtml` escapes `<` and `>`). So the page and the script it
names are always of one build, and the two Workers can be deployed in either order: the API's page did not change.
The tag's text is the one contract between them.

*Who still reads `/vault.js`.* No page a browser gets names it. The readers of the build id there read what they
read before (its first line): `deploy-check`'s `vault bundle` row and the admin's System status (`vault-bundle`),
also the builds of them already deployed. `deploy-check`'s new `vault integrity` row (`scripts/lib/
deploy-check-integrity.ts` `checkVaultIntegrity`) reads the pointer, fetches the module it names, compares the served
bytes' sha384 with the pointer's value and checks the module starts with the pointer's build id; when the manifest
names a public test app key (`near.demoStampsPublishableKey`; sandbox-dev does) it also reads that app's vault page
and requires its one script tag to be the pointer's. Released SDKs load the vault **page**
(`{vaultOrigin}/vault?pk=…` in an iframe, `packages/web/src/client/vault-connection.ts`; checked in the released
`@hana-id/web` 0.5.2 tarball, which names `vault.js` nowhere), so no partner build changes.

*One file.* The vault stays one module (`splitting: false`; the build stops unless esbuild wrote exactly one output,
on any esbuild warning, and on any `import()` left in the output: `lateImportProblem`), so the tag's value covers
every byte of script the vault frame runs, in Chromium, Firefox and WebKit alike (the auth pages' gap, a chunk not
covered in Firefox and WebKit, has nothing to apply to here). A copy that is not the build's is refused and the vault
does not start: the SDK reports `vault_unavailable`, as for any vault page that does not answer.

*The asset epoch* (`ASSET_EPOCH`, one number for both origins) renames the vault's module too. So does any new
commit, since the build id is in the module's bytes; a redeploy of the same commit at the same epoch keeps the name.

What it saves: one conditional request per vault load, for a browser that loaded the vault in the last hour (D994's
dated line has the estimate and what was measured). **Still not built:** the window reading `leave` in the callback
page (cut 7; D994 says why).

**The record of signed-out devices (D996): retired (D1014; on sandbox-dev since 2026-12-10's second deploy).** From 2026-12-09 to 2026-12-10 each explicit revoke left
a small record that outlived the share's row (`revoked_shares`, migration 0044: a keyed hash of the share id, the
app, the session public key under a mask, the time; 91 days), and the vault kept an "ask again" entry, so that a
browser coming back after the row was pruned was still told `410 share_revoked` and forgot its saved copy of
addresses. Quiet sign-in piece 3 (D1009) removed the saved copy and the "ask again" entry (the vault deletes every
`ask|…` entry at a start), which left the record with no reader. So it is retired: migration 0047 drops the trigger
that wrote it and empties the table, **deleting every record in it for good** (sandbox-dev's restore point covers
it), and the API neither reads it nor works out the two values a share's row carried for it. The empty table and
those two columns stay only so an API from before D1014 (until the deploy, or after a rollback) answers the same;
a later migration drops them. A share action about a share whose row was
pruned is `404 unknown_share` whatever had happened to it, as before D996 (`api.md` "After the row is pruned"). No
running session meets that answer: the row is kept 7 days from the share's creation, at least as long as the longest
session the API accepts, and the vault ends a session at its end on a clock set from the server's time. What a live
session does with the answers is unchanged: `410 share_revoked` (the row says revoked) ends it with
`disconnectReason {signed_out}` (D695), and `404` or `410 share_expired` ends it without a reason.

### When a window's files fail to load: the reload-once watcher (D1118; built, not deployed)

Every page of the auth origin (the ten of `AUTH_PAGES`: the three sign-in pages and `/approve` are the target; the
export, sharing, Home and support pages get the same for free) is one HTML file, one stylesheet and one module with
its chunks. When a network change fails one of those files after the HTML arrived (Chromium's
`net::ERR_NETWORK_CHANGED`, PR 467's finding; or a 404 between a deploy's HTML and its files, or a file its
`integrity` value refuses), not one line of the module runs: before D1118 the window stayed an empty card, and the app
waited for a word that couldn't come (up to 15 s for `/login`, the login's 5 minutes for `/login/callback` and
`/login/email`, the request's 5 minutes for `/approve`).

**The watcher** (`packages/web/src/auth/load-watch.ts` `LOAD_WATCH_JS`, about 1.6 kB of plain ES5) is the pages' one
inline script, written by `pageHtml` (`scripts/build-auth-pages.ts`) right after the `<meta>` policy, before the
title, every link and the module, and allowed by its SHA-256 alone in both policies (`docs/security.md` "Auth
pages"). Unless `window.__hanaLoad` already exists (then it does nothing), it sets `window.__hanaLoad = { failed,
started }` and listens, in the capture phase, for a load `error` on the build's own tags only, those carrying
`data-hana` (`LOAD_WATCH_ATTR`, written by `pageHtml` on the module, modulepreload and stylesheet tags): the module
`<script>` (which fires when the module or any chunk of its static import graph fails) or the `<link rel="stylesheet">`
(an unstyled signing window must not run; its `error` can come after the module ran, so the module waits for it:
below). Not a `modulepreload` link (a failed preload whose import then loads is
fine; if the import fails too the script's own event fires), a font, an image, or a script or stylesheet someone else
put in the page (a browser extension's, which can fail before the module runs, would otherwise make a healthy page
reload and then show the line for good). On the first
such error before the page started:

1. `failed` is set. If `sessionStorage['hana:load-retry']` is not this path, it is set to the path, and 1 s later
   (`LOAD_RETRY_WAIT_MS`: a reload at the instant of the change can fail as a navigation, onto the browser's own error
   page) the window reloads itself (`location.reload()`, after fresh requests for its files: below); while `navigator.onLine` is `false` it waits for `online`
   first, at most 10 s (`LOAD_OFFLINE_WAIT_MS`), and shows the line instead if it doesn't come.
2. If the mark is already this path (the reloaded page failed too), or storage refuses the read or the write, nothing
   reloads by itself: the watcher writes "Couldn’t load." and a "Try again" button that reloads the window on each
   click (with the same fresh requests first) into `#load-failed` beside `#app` and shows it (`LOAD_FAILED_HTML`: empty and hidden until then,
   `role="alert"`; a healthy page's document has no extra text or button).

**Once only, and only a page that never ran.** Every entry (`src/auth/entries/*.ts`) runs its page inside
`startPage(window, () => { … })`. `startPage` runs nothing when the watcher already recorded a failure (the stylesheet
failed but the module loaded). Otherwise it starts the page only once the build's own stylesheet (the `data-hana` link)
has its rules (a readable sheet with rules: a failed load leaves none in WebKit, an empty one in Firefox, an unreadable
one in Chromium): it then sets `started`, removes the mark and runs the page. The stylesheet has not always settled
when the module runs: with a dropped connection Firefox and WebKit (and Chromium at times) run the module first and
fire the link's `error` a moment later (PR 481's review, real sockets; `route.abort` doesn't show it). Then
`startPage` waits for the link's `load` or `error`, the page not started, so the watcher takes that `error` as any
other: the one reload, or the line. On `load` the page starts. With neither within 3 s (`LOAD_STYLE_WAIT_MS`) and
still no rules, it dispatches an `error` on the link itself, which the watcher takes the same way, so the window is
never left blank. A started page can't trigger the watcher again: the script's `error` fires only before it runs, its
stylesheet had loaded before it started, and the watcher ignores everything once `started`. So a window is reloaded
at most once without a click, per path (`/login`, `/login/callback` and `/login/email` each get their one reload in
one sign-in), and never after its page said or did anything.

**What a reload means for a sign-in or an approval** (nothing new for the app: the same events and result, a second or
two later; with the line, the call stays pending as before and ends the ways it did: the button, the window closed,
or a limit):

- `/login`: no hello was sent by the failed document. The reloaded page sends the first; the vault answers its one
  `hana:auth-params` (`acceptHello` answers once, which is why a page that ran is never reloaded). The SDK's 15 s
  connect limit still runs.
- `/login/callback`: `location.reload()` keeps the fragment, so Google's answer is still there, and the login's entry
  is still in `sessionStorage` (`takeLogin` was never called). The reloaded page does what the first would have.
  Never twice: the first document never ran; `takeLogin` gives an entry once (a second run shows "This sign-in has
  expired or was already used" and writes nothing); the relay slot is write-once (`409 relay_used`). D347's close watch
  reads `closed`, which a same-origin reload leaves false.
- `/login/email`: its entry and context are in `sessionStorage`; a never-run page is safe to load again.
- `/approve`: a never-run window showed and answered nothing; the reloaded one says hello and the vault sends the head
  of the queue (the launcher, if it came up after 3 s, hides again on the hello). The vault holds the guarantee
  anyway: a result counts once, for the request on show, by id and digest; a later hello from the same window shows
  the request again; a repeated result for an answered id is told `rejected` (`approvals.ts` `handleMessage`).
  A window that ran and had a request on show, then reloaded (Cmd+R, the reload button; D1155, PR 524; live on sandbox-dev since its 2026-12-18 deploy),
  gives up nothing either: the page answers nothing at `pagehide` (a reload and a close look the same there) and only
  stops, its guard cleared, so the request stays on show in the vault and the reloaded page's hello gets it again,
  after the line and "Try again" too. A page shown again from the back/forward cache (`pageshow` with `persisted`)
  reloads itself, so it says hello the same way. Before D1155 the page sent Reject at `pagehide`, which WebKit
  delivered (Chromium and Firefox drop it: `event.source` is null), so in Safari a reload ended the request with 4001.
  A closed window still ends it with 4001: the vault polls the window's `closed` every 0.5 s (`approvals.ts`
  `startClosedPoll`), whichever page opened it. That poll is a timer of the vault's frame, which browsers slow or
  pause in a background tab, so on a phone (where the window is a tab of its own) the 4001 may come only once the
  app's tab is in front again. A window navigated to another site keeps its request until it is closed or 5 min pass,
  or sooner in Safari, where the vault's handle then reads closed (4001 within about 2 s; `docs/security.md`, the
  partner's handle). `apps/e2e/tests/approve-reload.spec.ts` (both openers, three browsers) and
  `network-change.spec.ts` "the Safari hand check" check it.

**Why a request wasn't approved: the 4001's `data.reason` (D1156, PR 531, SDK 0.9.0; live on sandbox-dev since its 2026-12-18 deploy).** The approval
queue (`approvals.ts`) ends a request with its own `ApprovalOutcome`: `approved`; `rejected` (Reject, or Don't allow
on a consent screen, whatever its digest); `window_closed` (the window seen closed with the request on show: the
0.5 s poll, or a closed window found at a new partner window's hello, `partnerHello`); `timed_out` (its 5 min, the
timer's `expire`; also a result or a close the vault sees after the 5 min when a throttled timer had not fired,
`goneOutcome`); `unmatched` (an Approve or Allow whose digest didn't match); `cancelled` (logout, session end).
`vault.ts` `notApproved` makes the first three a 4001 with `data.reason` and `unmatched` a 4001 without one; a
`cancelled` or a session that changed meanwhile is 4900, as before. Both approval calls (`sign`, which every chain's
signing method goes through, and the sponsored EVM action) use it. A consent's end gives no 4001 (`{granted: false}`,
or the sign request goes on to its own window).

- **First end wins.** `settle` takes the first outcome; the request leaves `current` as it settles, so a later Reject
  is answered `rejected` to the window and changes nothing, and a later close finds nothing on show.
- **The vault's own close makes no reason.** `dropPopup` stops the poll before it closes the window, and the vault
  closes one only after the request on show was settled (an answer, `expire`, `cancelAll`).
- **A reload is no end** (D1155): the window's hello puts the request on show back at the head of the queue; a bye
  with an unseen request does the same.
- **Versions.** `errors.ts` `toProtocol` drops a 4001's `reason` unless the SDK's hello names
  `REJECT_REASON_SDK_MIN` (0.9.0; `vault.ts` `sdkTakesRejectReason`), so an older SDK gets the 4001 it was built
  against. The SDK (`client/errors.ts` `checkedData`) keeps a 4001's `data.reason` only when it is one of core's
  `USER_REJECTED_REASONS` and drops anything else, so a missing reason (an older vault) stays unknown. The approval
  window sends nothing new. The SDK's own 4001 for a waiting window the person closed (`client.ts` `#watchWaiting`)
  is `window_closed`; the EIP-1193 provider's 4001 for a sign-in closed by the user (`login_cancelled`
  `popup_closed`) gets `data.reason: 'window_closed'` beside `data.code` (`toProviderRpcErrorOf`). The SWK module's
  errors keep SWK's `{code, message, ext}`. The export window's 4001s carry none (not a signature).
- The demo (`apps/demo/src/errors.ts`) shows "Not signed: rejected or window closed." for a signing 4001 with one of
  the three reasons and "Not signed. Try again." for one with none (or one it doesn't know), as the SDK's
  `userMessage` does. Tests: `apps/demo/test/errors.test.ts` and `page.test.ts`,
  `packages/web/test/vault/units.test.ts` "D1156", `reject-reason.test.ts` (vault and client), the NEAR, Solana, Sui
  and sponsored-action files, `packages/core/test/protocol.test.ts`, and `apps/e2e/tests/reject-reason.spec.ts` (three
  browsers).

**Fresh files on every retry (WebKit, so every iPhone browser; the Tech Lead's call of 2026-12-21: fixed now, not at
mainnet prep).** WebKit keeps a failed script or `<link rel="modulepreload">` in its memory cache and can hand that
failure, without asking the network, to the reloaded page's load of the same URL: the window said "Couldn’t load."
again with the network back (in the e2e harness every time a preloaded chunk had failed; after a healthy first load,
on Linux WebKit on GitHub CI and about 1 run in 11 on macOS WebKit under load). So before each of its reloads, the one
reload and every Try again (never on a page's first load), the watcher asks once more for each of the page's own files:
for each `data-hana` tag (stylesheet, modulepreload chunks, module) whose URL is on the page's own origin, an `Image`
whose `src` is that URL. A request of another kind for the same URL makes WebKit drop what it kept, so the reloaded
page's tags go to the network. It waits until every request has answered (a JavaScript file is no image: an `error` is
the usual answer) or `LOAD_FRESH_WAIT_MS` (3 s), then reloads. Without `Image` or with no such tag it reloads at once.

- **Why an image:** `img-src 'self'` is the one same-origin request every auth page's policy already allows, so
  neither policy changes. A `fetch(…, { cache: 'reload' })` would need `connect-src` for the page's own origin, which
  most of these pages don't list (`/login` has no `connect-src` at all). A cache-busting query on the URLs would not
  reach the chunks: the module's static imports name the plain URLs.
- **Integrity and the policy are unchanged:** nothing the requests get is used. The reload loads the same HTML, whose
  tags name the same URLs with the same `integrity` values, under the same policies, so a changed copy of a file is
  still refused after Try again (the e2e test below serves one and sees the line again, the request still pending).
- **Tests:** `packages/web/test/auth/load-watch.test.ts` (no request on a first load or before the retry's wait; one
  per own tag at its own URL, own origin only; the reload once all answered, or at the bound, once; each Try again its
  own round; tags and URL left as built; no `Image` or no tags reloads at once). `apps/e2e/tests/network-change.spec.ts`
  now expects WebKit to recover in every case Chromium and Firefox do (the WebKit-only branches and Linux CI's skip of
  the Safari hand check are gone), plus "Try again asks for the page’s own files once more, and a changed copy of its
  scripts is still refused". A new window's first load is unchanged, so in WebKit it may still take a closed window's
  kept failures; its one reload then recovers (that test allows 3 or 4 loads in WebKit).

The vault frame is not a page of this template and is unchanged. Not covered, on purpose: the page's HTML itself
failing (the navigation lands on the browser's own error page, where no Hana code runs; Chromium reloads it by itself
when the network returns, Firefox and Safari show their own "Try Again"), and a load that hangs without an error (a
timer would reload slow but healthy pages). The relay write's own resend (`/login/callback` after its module ran, where
a reload would throw the sign-in away) is Part B of the same design: "Login, one transaction" step 4, "A write with no answer" (D1118).

Tests: `packages/web/test/auth/load-watch.test.ts` (the watcher's text run against a fake window: the one reload and
its wait, the line and its button, the stylesheet, what doesn't trigger it, refused storage, offline, per-path marks,
`startPage` and its wait for a stylesheet not yet loaded in each engine's form, a source check of what it never names,
the entries' `startPage` first), `load-watch-entries.test.ts` (each entry starts nothing after a recorded failure, and
only on the stylesheet's load when it wasn't loaded yet), `pages.test.ts` (the tag's place, the hash in every built page's
meta policy, the build refusing a mismatch), `apps/api/test/pages-host.test.ts` (the same hash in every auth page's
header, nowhere else), `callback-page.test.ts`, `test/vault/login.test.ts` and `test/vault/approvals-reload.test.ts`
(the three locks), and the browsers in `apps/e2e/tests/network-change.spec.ts` (with the stylesheet's real connection
dropped on the stack's server after the module arrived, `apps/e2e/src/server/drop-stylesheet.ts`, so its `error`
comes after the module ran).

### Sign-in step 4: the email match is not waited for (D995; live on sandbox-dev since 2026-12-10)

The Tech Lead's call of 2026-12-09 (D995): a returning Google user's sign-in stops waiting for the email issuer's
`google-match` (2.4 s median on sandbox-dev, 2026-12-08) when two NEAR providers confirm the account already has its
own opened wallet. The match still runs, in the background. Files: `packages/web/src/vault/standing.ts` (the rule,
`judgeStanding`), `login.ts` (`startAhead`, `standingInTime`, `matchLater`, the branch in `runLogin`), `vault.ts`
(`lateMatchRead`, `Session.emailArriving`), `early-wire.ts` (`lateMatchOn`), `apps/email-issuer/src/handlers.ts`
(`link: false`), the API's switch (`fingerprints/settings.ts` `lateMatchOff`, migration 0045). No contract change, no
SDK change, no new words on any screen. **Address impact: none** (no path, key or derivation input changes).

**Who goes ahead.** Only a Google sign-in of an app with email login (the only sign-in that calls `google-match`),
and only when every one of these holds; anything else waits for the match exactly as before:

1. The relayed answer is a plain Google sign-in's: a Google ID token the vault checked itself, with no `caseB` proof,
   no `as`, not an email token (`isPlainGoogleAnswer`).
2. Both of the env's NEAR providers, each asked alone (`near.independent`), answered `get_identity` for that
   identity, each answer has the documented shape and is this identity's (the key is recomputed), the two agree in
   every field, and both say `status: "own"` and `opened: true`.
3. The device's pin (D263) was read and names no other root: no pin, or the identity itself. A pin that can't be read
   does not qualify.
4. They answered in time: before the access token's slot (slot 1) was read plus 300 ms (`STANDING_GRACE_MS`,
   `PopupWatch.standingGraceMs`). The first answer that rules the sign-in out ends the wait at once, so a first-ever
   user normally loses nothing and at worst 300 ms.
5. The staff switch is on, both when the token arrives and again at the decision.

So first-ever users (`opened: false`), members (but see "A linked member" below, D1043), pending members, `caseB` sign-ins, wallets opened before the contract
recorded `opened` and not yet accepted, a disagreement between the providers, one provider down or slow, a pin naming
another root, and an env with one provider all wait as before, with `link: true`. A sign-in never changes its mind:
once the awaited match has started, a provider answering later changes nothing.

**The two reads** are the ones instant sign-in's early check makes (`sharedViews`): with instant sign-in on, step 4
adds no `get_identity`. With it off, the sign-in asks each provider once itself (two view calls more per Google
sign-in of an app with email login). They are never evidence for the path: the path is still read and checked as
before (`ownPath`, `confirmed`, `checkPin`). The banners (`get_account`) are begun when the token arrives, so a sign-in
that goes ahead has them for `leave`. Since 2026-12-09 a sign-in that asked the providers and then waited uses that
same answer too (under the same rule: the very path and identity, 5 s old at most), so it no longer reads the banners
a second time; only when the match took so long that the answer is over 5 s old is a new read made, as before
(`security.md` has the table).

**The background match** (`matchLater`, modelled on `recordGoogle`). The same request as the awaited one but with
`link: false`. It has its own abort controller, the access token (the relayed one, or slot 1's, read by
`earlyAccessRead` with its own copies of the relay keys so it outlives the follow-up channel), and nothing else: no
access to the follow-up channel, so it can write no notice, wait on no window and show no screen. It is retried after
a 429 or 503 by google-match's own rule, inside a bound of 30 s from its start (`RECORD_TIMEOUT_MS`); it ends when the
sign-in fails, is cancelled or is replaced, and its answer is then dropped. What its answer does:

| The late answer | What happens |
|---|---|
| A sealed address (D438) | Kept with the session: at once if it came before the key, else attached when it comes (`attachSealedEmail`, and written to the saved record). While it is on its way the readers of the session's address wait for it (`Session.emailArriving`): the identity token's mint, the on-request sharing sheet, and the `at_login` sheet (which already waited); that tab caches no token another tab minted meanwhile. "Later" is rare: the match takes about 2 s and the key about 7, so the address normally rides in the sign-in's result; and in an `on_request` app a sign-in whose match is still unanswered at the key holds its result for it, 2.5 s at most (the bounded hold, below). Past that, only the tab that signed in knows an address is coming: another tab that takes the session up from the record first has none until the record has it, then takes it from the record (`takeRecordedEmail`, before a mint and before the sharing sheet); a page that reloads or leaves before the match answers ends the match, and that session has no sealed address until the next sign-in (`security.md` "When the session has no sealed address" says what that costs). |
| `none`, `linked`, `pending`, `unlinked`, `both_wallets`, `case_b` | Nothing more. |
| `case_a`, or a link token or a code challenge in the answer | A disagreement with what both providers said. The token or challenge is never read; nothing is shown; the sign-in carries on to the identity's own wallet. The issuer logs `late_match_disagrees` (below). |
| `google_account_mismatch`, a refusal, a busy or unreachable issuer, the bound | Nothing. The directory row and the hint are written at the next sign-in. |
| `storage_unavailable` in slot 1 (the fallback flow `second_request` only) | Ends the sign-in with that error if the key has not arrived (as when the match was awaited); ignored once it has. |

**The issuer** (`handleGoogleMatch`): with `link: false` it still checks everything, writes the user directory row
and the `email_hints` row, judges the chain and seals the address, and then answers the decision and the sealed
address only: no link token, no notice mail, and (new) no code challenge for a non-hosted case A. `link: false`
together with `case_a` writes one warn-level log line, `late_match_disagrees` (request id, app id, the decision;
never the `sub`, the address or a token): staff's alert that the issuer's view of the chain and the vault's two
providers disagree.

**Also sooner.** The wallet's banners for D990's `leave` notice are read from the moment the token arrives, on the
identity's own path, when the pin names no other root and the early close is on. A sign-in that went ahead uses that
read at the chain step if it is for the very path it resolved and at most 5 s old (`EARLY_PATH_MAX_AGE_MS`, counted
from the read's start); a failed early read is read once more there. `leave` is still written only with an answered
read.

**The same for every sign-in (2026-12-09, D995 item 16).** Two changes, no condition widened:

- A sign-in that waited for the match keeps the read the token's arrival began (it used to drop it) and uses it under
  exactly the rule above: same path, same identity, at most 5 s old.
- A sign-in with no such read (an app without email login, an email-code sign-in, step 4 switched off or with one
  provider, or a kept read that is another identity's or too old) begins one beside its path read instead of after it
  (`bannersBeside`), under `startAhead`'s conditions exactly: the window can be let go at all (the follow-up
  channel, the early close on, no `at_login` sheet), and the device's pin, read there, names no other root (none, or
  the identity itself; a pin that can't be read is not "none"). It is used only when the path the sign-in then
  resolves is that very path, for that identity, and the read is at most 5 s old; otherwise the banners are read at
  the chain step, as before.

The path, the identity, the pin check (`checkPin`) and the member's confirmation are decided as before, by the same
reads; the banners read decides nothing. Both identity comparisons matter: a kept read and the sign-in can share a
path and still be two identities (the Google identity's read, then the user signs in with an email that is an active
member of that wallet), and the banners depend on who is asking (the root sees a member with Remove; the member does
not see itself). **A failed banners read is made once more, for every sign-in** (D995 item 17; before, only for a
sign-in that went ahead): one more `get_account`, same path and identity, inside the same 1.5 s wait for `leave`
(and not made at all once the sign-in ended, the wallet is ready or that wait is over);
two failures keep the window, as one did. The cost: one `get_account` that is
not used when the path turns out to be another root's (a member signing in on a device without a pin) or the sign-in
fails at the path read (`security.md` "Sign-in step 4", residual risks).

**The staff switch.** `env_settings` name `late_match`, on by default (migration 0045; no row is on, a row with 0 is
off). GET /v1/app sends `lateMatch: false` on the vault's read only when it is off; the vault takes only an exact
`false` as off (`lateMatchOn`). A page already open follows a change the way D990's switch does: the sign-in's
background re-read of GET /v1/app (`reReadForSignin`, never awaited), and the newest-sent answer (by send order) read when the token
arrives and again at the decision (`lateMatchNow`). Off: the sign-in is exactly as before D995 (nothing asked of the
providers for it, the match awaited with `link: true`, the banners read at the chain step). Commands: `admin <env>
late-match:off --reason "<why>" [--yes]` and `late-match:on` (`docs/operations.md` "Sign-in step 4: the email match
in the background").

**Why a sign-in waited (D1010, 2026-12-10; live on sandbox-dev since that day's second deploy).** A sign-in that waits for the match also sets one mark that names the
rule that stopped it (`LATE_MATCH_WHY_MARKS`, `vault/login.ts`): `hana-match:why-not-plain`, `why-one-provider`
(nothing was asked), `why-unread-primary`, `why-unread-second`, `why-malformed`, `why-other-identity`,
`why-disagree`, `why-not-own`, `why-not-opened`, `why-pin-unknown`, `why-pin-other-root`, `why-slow` (no answer by
slot 1's read plus 300 ms), `why-aborted`, `why-switched-off`; and, only for a sign-in that asked by D1043's
member rule, `why-member-root`, `why-member-retiring`, `why-account-unread`, `why-account-malformed`,
`why-account-mismatch`, `why-account-disagree`, `why-member-word` (what is remembered is for another link) and
`why-member-notice` (the remembered word is not the one this link's notice needs) and `why-word-unwritten` (the
store could not record that a remembered `silent` was used). Fixed names: no identity, key or address. Nothing
reads them back, and they decide nothing: every reason is the same wait as before. With staff's switch off there is
no mark at all. A mark, not a timing, because the port's timings record has no room for another name. The first
answer to rule a sign-in out is the one named, so a wait that ends within a few ms is the device's pin (it is read
from the browser's own store) or a provider read that failed at once.

**A linked member (D1043, decided by the Tech Lead on 2026-12-11; not deployed).** A second way to qualify, for a
Google sign-in that opens another identity's wallet (the account's root `R`). Measured on 2026-12-11, such a sign-in
waited 1.1 to 4.5 s for the match every time. For a member the match can attach no link, is not a gate (D255) and
does not choose the path; it only words the member's notice (D865). So the sign-in goes ahead, with the match in the
background exactly as above, when every one of these holds (`judgeMember`, `standing.ts`); anything else waits as
before:

1. Rules 1, 4 and 5 above (a plain Google answer, in time, the staff switch on).
2. The device's pin names another root, **and this browser remembers a word for that root** (below). Without one
   the sign-in waits at once, as before D1043 (`why-pin-other-root`), and asks nothing more.
3. Both providers, each asked alone, gave the same `get_identity` answer for this identity: `status: "member"`, a
   root `R` of a provider that has a path here, a known `effective_at_ms` that is not in the future, and no removal
   of the root (`retirement`) waiting or in force. The pin names exactly `R`.
4. Both providers, each asked alone, answered `get_account` for the identity, and each says: root `R`, this identity
   listed exactly once, `active: true`, the same `effective_at_ms` and epoch as its `get_identity`, its key not in
   `unlinked`, no removal; and the two agree on `auto`.
5. The remembered word is for this very link (its id recomputed from these answers) and is the one the notice
   needs: `silent` for a Google member of an email wallet whose link is automatic (`auto: true`); `chosen` for every
   other link.

Then the sign-in is a member's sign-in as before, only sooner: `ownPath`, the path confirmed on both providers
(D263), `checkPin`, the member's notice (shown for `chosen`, through the sign-in window as before; none for
`silent`), the contract and the pairing check. The identity reads are the two above (shared); the rule adds two
`get_account` reads, of which the first provider's replaces the one the notice read before, so a qualifying sign-in
makes one view call more (the second provider's `get_account`).

**The remembered word** (`MemberWord`; the vault's store, key `pinlink|signer|app|scope|identity key`, beside the
pin). The root's identity key, the link's id (`memberLinkId`: the hash the notice carries, of the root key, the
member key and the link's time) and one word. Hashes of public chain values only. After a sign-in whose key passed
the pairing check, the vault writes: `chosen` when the chain alone worded the notice so (the pair is not a Google
member of an email root, or `auto` is false); `silent` when the awaited match judged an automatic link `linked` and
Google-hosted; for any other wording it forgets the word. It is also forgotten with the pin (`pins.delete`, the
member's own removal) and when the pin is written with another root. **Confirm or forget:** a sign-in that goes
ahead on `silent` (it shows no notice) first replaces the word, in the page and in the store, by its own marker
(`{v: 1, t: "member-link-used", nonce}`: a random value per sign-in, "nothing remembered" to every reader), and only
if the store still holds the very word it was judged on, compared and replaced in one transaction. That write is
waited for, 1 s at most; if the store can't record it, or holds something else by then (another tab forgot the
word or used it), the sign-in does not go ahead and waits for the match (`why-word-unwritten`). Only that sign-in's own background match writes the word back, by answering `linked`
and Google-hosted with nothing contradicting, and only over that very marker, in one transaction: a confirmation
that comes late never undoes a newer forgetting or a newer word (another sign-in, another tab). Any
other end leaves it forgotten: another answer (the vault sets `hana-match:disagreed`), a failure, a refusal, no
access token, the 30 s bound, a cancel, a newer sign-in, the page closed. So the notice is skipped for one sign-in
at most, and the next waits and shows the notice the match words. A `chosen` word is forgotten when the background
match contradicts both providers (`case_a`, or a link token or a code challenge in the answer, whatever else it
says), and that sign-in's own end does not write it again. A page trusts its own copy of the word only when it
says "forgotten"; a word is read from the store, so another tab's forgetting counts at once. A new browser, a new link (another time, another id) and an entry of any other
shape are "nothing remembered". So the first sign-in on a browser, and the first after a link is made again, wait
as before; the gain starts at the next.

**Timings and marks.** A test app's `login()` timings gain `standing` (inside `verify`: from asking the providers to
the decision) and `matchLate` (the background match, when it answered before the sign-in was reported); `verify` no
longer contains the match for a sign-in that went ahead. The vault frame sets the User Timing marks
`hana-match:asked`, then `hana-match:ahead` (and `hana-match:ahead-member` beside it when it went ahead by D1043's
member rule) or `hana-match:waited`, then `hana-match:late`, and `hana-match:disagreed`
for a `case_a` answer or one that contradicts a remembered `silent` (`LATE_MATCH_MARKS`; names only). D994's `accessRead` and `matchRtt` timings and its marks
`hana-signin:access-read`, `hana-signin:match` and `hana-signin:matched` belong to the awaited match: a sign-in that
went ahead reports none of them (its background match is `matchLate` and `hana-match:late`; tested). D994's warm-up of
the issuer's connection serves both.

**The bounded hold** (`holdForAddress`, `ADDRESS_HOLD_MS` = 2.5 s; built 2026-12-09 at PR 279's re-check). When the
wallet is ready (the key passed its check, `leave` and the window's last word are out) and the background match has
still not answered, a sign-in of an app whose `identityEmail` is `on_request` waits for the match before it returns
its result: until the match answers (the address then rides in the result and the first saved record), until 2.5 s
have passed (the sign-in resolves and the address is attached if it comes, as above), or until the sign-in is
aborted (a cancel, a sign-out, a newer sign-in, its own deadline: `check()` throws as after any wait past the key).
It never stops the match. Not held: the usual sign-in (the match answered seconds earlier), an app whose setting is
off or absent, an `at_login` app (the vault waits for the address itself before its sheet), a sign-in that waited for
the match. Marks: `hana-match:held` when it begins, `hana-match:released` when it ends; there is no timing detail
for it because the port's timings record is full (`TIMINGS_MAX_KEYS`, which released SDKs enforce). 2.5 s is one
more match round trip: enough for the first retry after a busy answer, or a match that started late, to finish.

### WebCrypto on the login, export and signing paths

No address goes through WebCrypto: CKD (BLS12-381), the HKDF of the chain keys, the Stellar (Ed25519) and EVM
(secp256k1) keys and their signatures are `@noble/curves` and `@noble/hashes` (`ckd.ts`, `derivation.ts`,
`signers/`). WebCrypto holds the session key and the symmetric keys around it. Audited on 2026-11-05 (D385) in
Playwright 1.64.1's browsers on macOS and in its Linux image (WebKit 27.2, Chromium 156, Firefox 157), with
thousands of random keys per call and fixed keys starting with zero bytes; `apps/e2e/tests/webcrypto.spec.ts` keeps
the fixed-key checks on every browser CI runs.

| Call | Where | Key | Linux WebKit |
|---|---|---|---|
| Ed25519 `generateKey` (non-extractable), `exportKey('raw')` of its public half | `core/session.ts` `newSessionKey` | fresh random | refuses the keys whose seed or public key starts with `0x00` (`OperationError`, about 1 in 128): retried, up to 4 attempts (D381); a key it still can't make is `derive_failed`, `webcrypto_failed` / `webcrypto_unsupported` (D385) |
| Ed25519 `sign` | `core/session.ts`, `core/wallet-record.ts`, `web/vault/identity.ts` | the session key (also restored from IndexedDB) | fine |
| Ed25519 `importKey('raw')` public, `verify` | `core/session.ts` `verifyEd25519` (the e2e stack's mock API; not called in a browser) | given | fine, including public keys starting with `0x00` or `0x0000` |
| AES-256-GCM `importKey('raw')`, `encrypt`, `decrypt` | `core/relay.ts` (relay keys), `web/vault/record.ts` (K_s) | random (relay keys), the server-held share (K_s) | fine, including keys starting with zero bytes and the all-zero key |
| HKDF-SHA-256 `importKey('raw')`, `deriveKey` to AES-GCM | `web/vault/record.ts` `consentKey` | the PRK (derived) | fine, same bytes as Node |
| RSASSA-PKCS1-v1_5 `importKey('jwk')`, `verify` | `core/id-token.ts`, `core/email-token.ts` | Google's and the email issuer's keys | fine |

Linux WebKit also refuses a PKCS#8 import (`DataError`) of an Ed25519 or X25519 private key whose first byte is
`0x00`, and X25519 `generateKey` the same way as Ed25519's; Hana makes neither call (a JWK import of the same key
works). Safari on Apple platforms signs Ed25519 with a random nonce (valid signatures that differ from RFC 8032's
deterministic ones); nothing in Hana depends on a session signature's bytes.

## Data stores

| Store | Holds | Never holds |
|---|---|---|
| `hana-signer` state (public) | Config (owner, mpc, domain, sponsors, console audiences, shared clients, change delay), issuers and Google RSA public keys, scopes (owners, clients, pending changes, `action_nonce`), client index, quarantine / retired-client records, sessions (`path`, `scope_id`, `expires_at_ms`, `max_uses`, `used`), revoke tombstones, expiry FIFO | Keys, S, PRK |
| NEAR transaction args (public forever) | Google ID tokens used in `create_session*`, register proofs, owner tokens; session signatures; BLS `pk1`/`pk2`; MPC responses (encrypted to `a`) | Anything usable without the session key or `a` |
| D1 `DB` | `platform_keys` and `platform_orgs` (0028, D918: a network's backends' public keys with their life, and staff's per-org switch and freeze mirror; never a private key), `platform_calls` (0032, D927: one row per platform API request authenticated and admitted: time, org, key, method, route template, status, code, request id, IP prefix; append-only, 13 months), `platform_requests` and `platform_origin_waits` (0033, D929: which key sent which write under an Idempotency-Key, 7 days; each platform-proposed web address's wait and earliest time), `origin_confirmations` and `staff_origin_waits` (0034, D931: who confirmed a waiting web address and when, with the step-up token's sha256 and the removal link's hash; a four-eyes staff proposal's wait), `apps.partner_bit_by` (0033: who holds the partner suspension), `plans`, `hana_held_clients` (H2, the Google clients Hana holds for a scope), `scopes` (org, environment, `first_session_at`, `home_quiet`), `apps` (`first_login_at`, 0016; + 0003 settings: `persistence`, `session_ttl_ms`, `idle_ttl_ms`, `raw_sign*`, `auto_approve_*`, `google_web_client_id`; + 0006: `org_id`, `suspended_by`, the two versions, `logo_key`, `deleted_at`), `app_keys` (publishable keys, public), `app_origins` (+ `active_from`, `change_id`), `guarded_changes`, `app_changes` (append-only ledger of every app write, actors as staff ids or `cli:<login>`; the actor's kind `member`, `hana`, `system`, `link` or `platform`, a network's platform key (its self-revoke, D927, and its app operations, D929), held by a trigger since migration 0027, D916), `security_events`, `org_security_contacts` (staff-set emails; none yet), `session_markers` (the first session-pool relay per app, the waiver's sign), the legacy `usage` (`sessions`, `derives`, `unlocks` per app per UTC day; not written since batch C4), `issuer_key_missing`, `vault_shares` (`share_enc` under `VAULT_KEK`, `session_pk`, `path_hash`, `partner_origin`, counter, times, `device_label`; 0050 `session_opened_at`; 0060 `session_checked_at`, `session_check_counter`, D1162 part B's background check), `vault_consents` (0017: auto-approve consents, narrow-only), `identity_issuance_hourly` (tokens per signing key and hour), `identity_usage` (tokens per app and day); with migration 0011 (branch `feat/wallet-directory`), the wallet directory: `end_users` (internal id `hu_…` from the uid, User ID `token_sub` = the identity token's `sub`, Support code, scope, created, last seen; D346), `end_user_wallets` (chain, address, key index, first seen, last used), `end_user_identities` (scope, identity key, user, provider, `sub`, role, status, `effective_at`, times), `end_user_apps` (0030, D919: on a scope marked as shared, which apps the user signed in on, with that app's User ID and Support code, first and last seen): personal data, read by staff (`AdminRpc`, the CLI) and, without internal ids, subs or keys, by partners for their own scopes (`ConsoleRpc`); with migration 0013 (D428, D430), `apps.mainnet_demo` (staff's switch) and `user_events` (`key_exported` with the internal id, `mainnet_signature` with the wallet address, chain, network, USD value and time; staff only; kept 24 months and erased with the user, D433); with migration 0014 (D411, D439): `apps.identity_email` and `email_consents` (app, User ID, the address's MAC under `EMAIL_CONSENT_KEY`, `granted`/`declined`, and the address itself only while granted: the copy the partner console shows; deleted by `uid-erase` and 30 days after the app's deletion); with migration 0021 (D714): `home_profiles` (a sign-in identity's own first and last name, set in Hana Home) and `name_shares` (app, User ID, the identity whose name is shared, `own`/`member`, time; no copy of the name; deleted with the name, by "Stop sharing", by `uid-erase` and 30 days after the app's deletion) | Plaintext `K_s`, tokens, signatures, identity tokens, `sid`, a sealed address, an address the user didn't share; before 0011 also no `sub`, user id or address (only `sha256(path)`) |
| D1 `DB`: `app_usage_days`, `usage_rollup_state` (0054, D1132; built, deployed nowhere yet) | The per-app usage roll-up: per platform-made app and UTC day or month, the ledger's counts (sign-ins, wallet opens, unlocks, sign-outs, new and active users, identity tokens, rejected and failed requests, failure codes with counts) and whether the row is final (a day from D + 3, a month from the 4th; never changed after), copied hourly (at most 40 apps a run; only rows just recomputed are made final) so the platform usage report (phase 2, `GET /v1/platform/usage`) never wakes Neon; kept 25 months or until 30 days after the app's deletion; and the job's last good run and failure; since 0058 (D1158) the period's real-money pilot signatures by chain (`pilot_json`, `{"evm": n, "stellar": n}`, copied hourly from `user_events`) | A uid, User ID, sub, address, token, email, message, amount or network; anything billing reads (statements read the ledger) |
| D1 `DB`: `passkey_removals` (0059, D1162 part A; built, not merged, deployed nowhere) | Per wallet whose passkey removal this API relayed: the scope, the root's identity key, provider and `sub` (as the wallet directory holds them), when the removal takes force by the chain, the cron's next check, and what came of it (`waiting`, `ended` with the moment, `cancelled`, `expired`); closed rows deleted 30 days on | A token, proof, key or address; the `sub` is never logged |
| D1 `DB`: `evm_sponsor_polls` (0056, D1141 phase 2; built, deployed nowhere yet) | No longer written (D1146: a row's receipts are now read whole in one run, in JSON-RPC batches). Kept by the first build of phase 2: per open sponsored send, when its sweep started and the transaction hashes already read without a receipt (public chain data). `pruneEvmSponsorSends` deletes any row left | An address, user, amount, key or anything billing reads |
| D1 `DB`: `app_activity_days` (0057, D1144; built, deployed nowhere yet) | The browser-counted approvals: one row per app and period (a UTC day or month), holding the period's counts as a JSON object `{"<chain>:<kind>": [shown, approved, rejected, auto]}` (each 0 to 10^12, checked by triggers, its characters by the CHECK), counts that only grow (by UPDATE and by REPLACE alike), and the app's org; written by `POST /v1/vault/activity`, read by the platform usage report (marked `reportedByBrowser`); kept 25 months or until 30 days after the app's deletion (`AdminRpc.purgeUsageDays`, by the database's clock) | A uid, User ID, session key, address, message, amount, origin or anything billing reads |
| D1 `DB`: `neon_compute`, `neon_admin_runs` (0023, D872; only with `NEON_PLAN`) | One row a UTC month of the usage ledger's wake-ups (the awake windows' total, the open window, the count, the alert level reached), and the admin crons' last records and the ledger's health as the 15-minute run saw it: times and counts | Any user, org or request data |
| D1 `CONSOLE_DB` (console Worker only; batches C7 and C9) | Orgs, console users (Google `sub` in clear: it must equal the on-chain owner; the email lowercased, display only, refreshed at each sign-in), members and roles, invites (the invitee's address, 90 days after the invite ends), owner grants, console sessions (2 h idle, 12 h absolute; /24 or /48 network data), auth flows (5 min; the PKCE verifier overwritten once used, the invitee's address as `login_hint`), handoff codes (the verified `{provider, sub, email, hd}` for ≤ 60 s, overwritten once used), pending step-up actions, logo objects, `audit_log` (append-only, 5 years) | Invite, cancel-link, session, flow-cookie or handoff tokens (only their sha256), Google ID or access tokens, the client secret, link keys, any hot-DB app config (which app belongs to which org lives only in the hot DB); no invitee address in `audit_log` (a refused sign-in of someone with no account: the address's sha256 only) |
| R2 `LOGOS` (`files.logosBucket`; batch C11, not created yet) | App logos at `logos/<app id>/<sha256 hex>.png`: 256 × 256 PNGs the console re-encoded, with no metadata chunk; replaced ones until the console's cron deletes them 30 days on | The uploaded original, EXIF, text or ICC chunks, anything not re-encoded |
| Usage ledger (Neon, `usage` and `ops` schemas) | Per request past the gate, and per Hana Home derive that reached the relay (no app, no uid; H11): request id, time, org, app, scope, endpoint, outcome, code, status, latency, relayed, transaction, relayer key and nonce, provisional gas, and on ok login/session/derive the uid (`HMAC(USER_ID_KEY, scope ‖ provider ‖ sub)[0..16]`, a pseudonym, D96); `app_users` (first and last day per uid); identity tokens per app and day; (C12) settlements (billed gas or why not), daily NEAR/USD rates and their override history, frozen statements (hashes and totals; the files in R2 `STATEMENTS`), the admin's nonce checks, rejection and settlement alerts | A sub, JWT, email, IP, session key, share id or path |
| Email issuer D1 (`emailIssuer.cloudflare.d1Name`, the issuer's own; `apps/email-issuer/migrations`) | 0001: `email_issuance` (jti, app, purpose, kid, iat), `email_hints` (scope, email `sub`, Google `sub`, hosted, time; kept with no end date; nothing deletes them, not even when a scope has no app left; a non-hosted one counts only for 180 days after its last login: D199, D1227; read only while the wallet check is not on, written until every env has it on: D1230), `email_suppressions` (an HMAC of the address), `email_admin_audit` (staff, action, ticket, key prefix or scope). 0002, **the user directory** (D269, `src/directory.ts`): `user_emails` (provider, `sub` as on chain, the verified address in clear: email the normalized login address, Google userinfo's lowercased; `email_verified`, `hosted`, first and last seen; one row per identity: the address, `email_verified` and `hosted` of the write with the newest time, so a write landing late never restores an older one; first seen the earliest, last seen the latest) and `user_email_apps` (provider, `sub`, app, scope, first and last seen; the scope likewise the newest write's). Written best effort after the answer (`waitUntil`; a failure logs `directory_write_failed` with the app and scope only and never fails or slows the login) at every 200 of email `verify` (session, case B, the link purposes, auto_link); and for Google identities at google-match once its checks pass (whatever the decision) and at google-record (D270's `'token_first'`, an app without email login; built, the flow off): userinfo's address, lowercased. A Google row with `email_verified = 0` is only that account's claim to the address. Anyone can make google-record or google-match write rows for their own Google account and any active app, including one it never logged in to (`Origin` is forgeable server to server; accepted, D269: matching and linking never read the directory, so only the staff view's accuracy suffers; only the import of wallets from before the wallet check takes a verified address from it, D1230). Read only by Hana staff: `admin <env> user:list` / `user:find` (`scripts/lib/admin-users.ts`, `scripts/lib/d1.ts` `issuerD1Execute`: the local D1 through wrangler with the statement in a 0600 `--file` under `.secrets/tmp/`, the remote one through D1's REST API, never the statement in a process argument; wrangler's log file off; unverified Google rows listed apart under an UNVERIFIED warning, never as the owner). 0003 (C8b, D392): `email_admin_audit` rebuilt with every row (the directory reads `user_search`, `user_view`, C15's `support_lookup`; the ticket column optional on a search only, though DirectoryRpc requires it for a search by sub or full address, D410; a `detail` JSON, never an address). 0007 (D1230): `google_addresses` (Google `sub`, email `sub`, hosted by the latest sighting, when; never replaced, no end date; filled once from `email_hints`) and `wallet_marks` (one row per attempt to open a wallet: scope, sign-in, the attempt's id, its token's end, whether NEAR showed the wallet); never read through D1's Sessions API, where a replica could miss a mark just written. The admin console's Users screen reads the directory through the issuer's `DirectoryRpc` (each read audited in its batch, per-staff read limits: 300 records, 30 look-ups and 5 broad searches in any 5 minutes, D951). The API, the SDK and the partner console read nothing from this D1 | Codes, tokens, keys; an address anywhere but `user_emails` |
| Retention (D90; batch C13; live on sandbox-dev, in tag `sandbox-dev-2026-12-01`; December 2026's run `ok`) | What goes when: ledger uids after the month + 24 months (rows kept), `app_users` 24 months after last seen or 30 days after the app's deletion, whole months of events, settlements and day counts after 7 years (statements and rates counted for a person to delete); `app_changes`, `guarded_changes`, `audit_log`, owner grants after 60 months, keeping what drift detection reads (D364); the wallet directory of a scope whose apps were all deleted 30 days ago (D363); `user_events` (key exports, mainnet demo signatures) after 24 months or with their scope's directory (D433); the issuer directory's app rows of deleted apps and its staff audit by `admin retention:issuer` (D365). An erasure request: `uid-erase`, per scope, across the ledger, the wallet directory (with the user's `user_events`, by internal id and by each wallet address, D433) and the issuer directory, the account read from the chain, recorded in `ops.erasures` without whom (D361). Neither touches the chain: identities, accounts and paths stay, so wallets are unchanged (D366) | — |
| `RelayerKey` DO storage | Per key: `publicKey`, nonce reservation, last block hash and time | Secret keys (they are Worker secrets) |
| `RateLimiter` DO storage | `<window>@<start>` counters; `budget:<name>@<start>` amount totals (decimal strings), each deleted by the next `spend` once 5 s past its window's end (D956); `mark:<sha256(owner token)>` single-use markers until the token's `exp`; `mark:<sha256(identity proof signature)>` until the proof's `issuedAtMs` + 120 s | Tokens |
| `LoginRelay` DO storage | One slot: `{iv, ct}` for ≤ 120 s, then a tombstone for 120 s | Plaintext tokens (the API has no `relayKey`) |
| Per-isolate memory (API) | JWKS (≤ max-age, stale ≤ 6 h on fetch failure), config / scope / client views (≤ 60 s; "no scope" ≤ 10 s), sessions (≤ 10 s), parsed KEKs, counter holds | — |
| Browser, `vaultOrigin` | IndexedDB `hana-vault` records (partitioned by top-level site; format 2 adds the identity wallet proofs); beside them the root pins (`pin|…`), the NEAR marks (`near|…`), instant sign-in's mismatch marks (`early|…`); for one release, a copy warning an older vault left owed (`copy|…`, a time only; D997, D1009); memory: session key, PRK, consent and counters, the current identity token | S, `a` (memory only, dropped), plaintext PRK on disk, an identity token on disk |
| Browser, `authOrigin` | `sessionStorage` `hana.login.<relayId>` = `{v, createdAt, relayKey}` (≤ 10 min, single use), in a login that carries the follow-up key also `followKey` and the next leg's facts (the Google client, the `login_hint`, under `'token_first'` the login's nonce: `auth/login-storage.ts`). `localStorage` `hana.signin-first.<Google client id>` = `{v: 1, at}` or `{v: 1, nb}` (D1057's returning-browser marker, only with `SIGNIN_FIRST_FOR_RETURNING` on; 30 days) | Tokens (token_first's access token goes to slot 1 before Google's next page, never into storage) |
| `.secrets/<env>/` (operator machine, gitignored, 0700/0600) | `relayer-keys.json`, `owner-relayer-keys.json`, `keys-updater.json` (`scripts/lib/secrets.ts:66`), `vault-kek` (+ `vault-kek.previous` during a rotation; `scripts/lib/vault-kek.ts`), `identity-signing-key.json` (active), `identity-signing-key-standby.json` (published, never uploaded; keep it offline), `-next.json` / `-previous.json` during a rotation, `identity-slots.json`, `identity-sub-key` (`scripts/lib/identity-key.ts`, D177), `neon.json` (the ledger owner's URLs, the Neon project and branch ids), `neon-usage-writer.url`, `neon-usage-admin.url` (passwords Neon generated, D403), `neon-api-key` (a project-scoped Neon API key, only while `usage-setup <env> roles` runs; revoked after), `user-id-key` (`scripts/lib/usage-setup.ts`, D224) | — |
| `~/.near-credentials/testnet/` (operator machine) | Full-access keys of the owner, signer and relayer accounts (`scripts/lib/keys.ts`) | — |
| Worker secrets | `RELAYER_KEYS`, `OWNER_RELAYER_KEYS`, `KEYS_UPDATER_KEY`, `VAULT_KEK`, `VAULT_KEK_PREVIOUS`, `IDENTITY_SIGNING_KEY` / `IDENTITY_SIGNING_KEY_STANDBY` (two slots: the active identity key, and during a switch the incoming one), `IDENTITY_SUB_KEY` | — |
| Watchdog D1 (its own Cloudflare account) | `meta` (last chain snapshot with the email issuer and policy, failure counters, heartbeat, digest, run lock, the last relayer funds reading, the email policy verdict, the last link stats), `seen_kids` (kid, `n`, `e`, first/last seen; `baseline` kids from the first run), `absences`, `runs` (30 days), `actions` (method, args, tx hash), `alerts` (severity, details, acks), `deliveries` | Secrets, tokens |
| Watchdog Worker secrets | `WATCHDOG_KEY`, `WATCHDOG_STATUS_TOKEN`, `SENDGRID_API_KEY` (its own, D401), `SLACK_WEBHOOK_URL` (optional: without it the Slack alert channel is off, D570), the paging app's credentials, `HEARTBEAT_URL` (from `.secrets/<env>/watchdog-secrets.json`) | — |
| `apps/api/.dev.vars` (local, gitignored, 0600) | Relayer and updater keys and the identity token's secrets for `wrangler dev` (`gen-wrangler --dev-vars`) | — |
| Partner backends | Identity tokens they received (≤ 1 h each), and whatever they keep from them (`sub`, `sid`, addresses) | Anything that reaches a key |

## Environments and manifests

- One manifest per env, `envs/<env>.json`, validated by `packages/env/src/schema.ts` (zod) and loaded with `loadEnv`.
  Only `sandbox-dev` exists. `network` accepts only `testnet`. Every account name the code uses comes from here
  (`signer`, `relayer`, `owner`, `mpc`); code reads it via generated config, never by hard-coding names.
- Other fields: `ckdDomainId`, `ckdNetworkKey` (pinned with `scripts/fetch-ckd-key.ts`, its sources recorded in
  `ckdNetworkKeySource`; who runs each source host in `ckdSourceOperators`, three different operators required on a
  production network, D904), `rpc`, optional
  `rpcFallback` (https, not `rpc`, another registrable domain outside `local*`, required with `emailIssuer` outside
  `local*`; the vault's and the export window's second NEAR RPC, in their CSP, and the Workers'
  `NEAR_RPC_FALLBACK`; a member's path is confirmed on both, D263), optional `rpcFallbackSpares` (1–2 more second
  providers after `rpcFallback`, asked only when it fails a two-provider read; each not `rpc`'s host or, outside
  `local*`, its registrable domain, no host twice, https, a plain DNS host with no wildcard or punctuation and no
  user name or password, the host rule `rpc` and `rpcFallback` now share; in the same CSPs and the Workers' `NEAR_RPC_FALLBACK_SPARES`;
  `rpcFallbackSpareOperators` on a production network, none `rpcOperator`'s; D1209), optional `apiRpcFallbacks` (the API's own
  failover list after `rpc`, 1–3 https URLs, else `rpcFallback` alone; `NEAR_RPC_FALLBACKS`, D435), `apiUrl`,
  `vaultOrigin`/`authOrigin` (both or neither; bare origins; `https`; loopback only in `local*` envs; otherwise a real
  DNS name, never an IP, a bare public suffix, a single label or a trailing dot; different origins, neither
  `apiUrl`'s origin; different sites from each other and from `apiUrl` outside `local*`/`sandbox*`,
  `packages/env/src/schema.ts`, `origins.ts`), `changeDelayMs`,
  `googleClientIds` (the `global` scope), `sharedGoogleClientIds` (≤ 5, disjoint from scope clients),
  `consoleAudiences`, `cloudflare.{workerName, d1Name, durableObjectLocation}`, and the optional `watchdog` block
  (`account`, `cloudflare.{accountId, workerName, d1Name}`, `alertEmails`, `alertFrom`, `pager`, `digestHourUtc`;
  `apps/watchdog/scripts/gen-wrangler.ts` writes the gitignored `apps/watchdog/wrangler.jsonc` with that account id).
- Dev envs are `local*`/`sandbox*` by name (`packages/env/src/origins.ts:9`, mirrored in `apps/api/src/origins.ts:26`
  and as `devEnv` in the web build). They allow loopback partner origins and partner-origin session endpoints for
  `pk_test_` keys, and same-site Hana origins. No flag can turn these on elsewhere.
- `apps/api/scripts/gen-wrangler.ts` writes `apps/api/wrangler.jsonc` (vars from the manifest, D1 binding, DO bindings
  and migrations `v1` RelayerKey/RateLimiter, `v2` LoginRelay, the vault's two `ratelimits` bindings, the 1-minute cron (D1077) whose minutes each run their own jobs so no run passes 40 of the free plan's 50 calls: the issuer keys at :00/:15/:30/:45, the NEAR billing and EVM relay check a minute later, the usage ledger at :01, the safety checks at :05, the hourly D1 jobs at :10, the passkey removals that came due on the late outcomes' minutes but :05 (D1162) (D1141, `apps/api/src/cron-schedule.ts`), every run's calls out of one shared budget of 40, safety jobs first (`apps/api/src/cron-run.ts`)) and, with `--dev-vars`, `.dev.vars` from
  `.secrets/<env>/`, plus the page Workers' `wrangler.vault.jsonc` / `wrangler.auth.jsonc`. It refuses an env without
  both Hana origins. All three are per env and gitignored (the deployed D1 id is passed with `--d1-id` and never
  committed); the API tests generate their own `wrangler.vitest.jsonc` from a fixed test manifest.
- The build id (D384, D406, `packages/env/src/build-id.ts`): every Worker's `deploy` script (API, page Workers, email
  issuer, console, console-auth, files, admin, watchdog) runs the one wrapper `packages/env/src/stamped-deploy.ts`,
  which passes `HANA_BUILD` = the commit's first 12 hex characters (`-dirty` for a tree with uncommitted changes), never
  `gen`; the web build writes the same id into the first line of the vault's module and of the pointer to it at
  `/vault.js`, and into each auth page's `<meta name="hana-build">`,
  the console's `vite build` into its `index.html`. They are read back from `GET /v1/health`, `GET /v1/email/health`,
  `/.well-known/hana-build` on each page origin, the console, console-auth and files origins, and the bundles; the
  admin's (behind Access) and the watchdog's (behind its token, on its own account: `--only watchdog`) from the
  deployed version's metadata with wrangler. `scripts/deploy-check.ts` fails unless every piece (and, with `--d1`,
  every D1 migration) is this checkout's (`docs/operations.md` "Checking a deploy").
- `packages/web/scripts/gen-envs.ts` writes the gitignored `packages/web/src/envs.generated.ts` with the pinned
  per-env constants (`signer`, `relayer`, `rpc`, `rpcFallback` when set, `ckdNetworkKey`, origins, `devEnv`) for every
  manifest with both origins; it fails on an unusable CKD key.
- Runtime flags, `"0"` everywhere for now (`FLAG_DEFAULTS`, `gen-wrangler.ts`): `BLS_PRECHECK` (Workers Paid plan
  only, D64). The claim allow-list has no flag: `REJECT_PII_ON_SESSIONS` is retired and a leftover var is ignored
  (D271).
- sandbox-dev runs on `*.tingtc.workers.dev` (personal Cloudflare account, free plan); its move to a company account
  on Custom Domains is decided, not done (D404, `docs/operations.md` "Moving an env to another Cloudflare account"). A
  Worker is on its own `workers.dev` URL when its origin is one (dev envs only), else on a Custom Domain of its
  account's zone; `cloudflare.accountId` pins the account in every generated config. Production env and a Hana
  domain are deferred (`docs/decisions.md` D18; two registrable domains, D38). Its manifest has the dashboard blocks
  (`console`, `files`, `admin`, `usage`, `email`, `ownerGrantDelayMs`, for milestone M4; `hana-id-<x>-sandbox-dev`
  Workers, set up on the personal account until the move, D414), with the Access application still a placeholder
  (`admin.accessAud` `UNSET`: the admin Worker and the issuer's `DirectoryRpc` refuse every staff call). Regenerated
  with them, the API's `REFUSED_ORIGINS` lists all seven Hana origins, and the API and the auth page Worker get
  `FILES_ORIGIN` (logo pages' `img-src`); until a console stores a logo (`apps.logo_key`), `logoUrl` stays null and no
  page loads anything from it. Since the admin block exists, `admin.ts app:changes:announce` refuses sandbox-dev: staff
  proposals wait for the admin Worker's notices (M4).

## Relayer design

- **Two pools** of function-call keys on the relayer account, receiver = signer, in `apps/api/src/relayer-config.ts:15`
  and `scripts/lib/contract.ts`: session pool (`RELAYER_KEYS`, default 3 keys × 2 NEAR allowance:
  `create_session`, `create_session_and_derive`, `derive_key`, `revoke_session` and the link methods) and owner pool
  (`OWNER_RELAYER_KEYS`, default 1 key × 0.5 NEAR: `propose_change`, `cancel_change`, `remove_client`,
  `disable_shared_login`, `execute_change`); each holds only what an endpoint relays (D456). Abuse of `/v1/owner-actions`
  can only drain the owner pool. The session list is batch B allowlist state 1; state 2 or 3 follows the ship gate
  (each change swaps every session-pool key in one transaction, D456's note). `deploy-contract` replaces a key with
  another receiver, other or empty methods or an unlimited or too-large allowance, and treats a full-access key as a
  blocker.
- **Dispatch**: `relay()` picks a key round-robin per pool from a random start per isolate, except for a
  session-signed request: an HMAC of its session key under the pool's secret selects the key (`claimKeyIndex`, D455's
  note), so every copy of a request reaches one object from any isolate, and that object relays one of them (`RelayerKey`
  `claims`, D455). If the relay did not execute on that key it tries the next key once, with the same claim (D455's
  note: `relay()` `NOT_EXECUTED_ON_KEY`). The method is checked against the pool in the Worker and again in the object.
  Gas comes only from `apps/api/src/gas.ts` (per method, `GAS_<METHOD>_TGAS` overrides), never from the caller.
- **One `RelayerKey` DO per key** (`relayer-key-<i>`, `owner-relayer-key-<i>`). A critical section takes the next nonce,
  signs and starts `send_tx` without waiting for it (`relayer-key.ts:233`); outcomes are awaited outside it, so many
  transactions per key are in flight.
- **Nonce reservation in blocks of 100** (`NONCE_RESERVATION`, `relayer-key.ts:45`): storage holds R, "no tx of this
  key was sent with a nonce above R". A nonce above R is sent only after R' = n + 99 is written and
  `storage.sync()` resolved (`relayer-key.ts:335`). One confirmed write per 100 relays; a restart skips ≤ 99 nonces,
  which NEAR allows.
- **Cold start** (`relayer-key.ts` `initNonce`): with a stored reservation for this public key, start from it and
  reuse the stored block hash while under 60 min old (`BLOCK_HASH_MAX_AGE_MS`, D984; 5 min before it), with no chain
  read; a warm object refreshes it at the same age. The age is the block's own (its header's timestamp, not when it
  was read), so an old block from a stuck node is not kept a further 60 min. The hash is always a final block, and a transaction is valid for
  86,400 blocks past it (about 14 h at today's ~0.58 s blocks, testnet and mainnet). Only without a reservation (new
  or replaced key) read the access key nonce and a final block. A key used elsewhere shows up as `InvalidNonce`:
  re-read and retry once. A block the node refuses (`Expired`: too old or unknown to it; `InvalidChain`: a node whose
  head is behind the block, or that is on another fork) ran nothing: re-read the block and retry once.
- **Outcome**: `send_tx` with `wait_until: EXECUTED_OPTIMISTIC` (`apps/api/src/near/rpc.ts:75`), then polling `tx`.
  Dropped (a later nonce landed first) → resend once with a fresh nonce. Errors that certainly did not execute
  (`method_not_allowed`, `relayer_unconfigured`, `near_unavailable`, `near_rejected`, `relayer_busy`) are safe to
  resend; anything else carries `nearTx` for the caller to poll.
- **NEAR meta-transaction relay** (D730–D739, testnet only, on sandbox-dev since 2026-11-12; `docs/api.md` "NEAR relay"): a Hana user's
  NEAR implicit account (zero NEAR) acts through NEP-366. The SDK sends `POST /v1/near/activate` (a 0-yocto Transfer
  creates the account) and `POST /v1/near/relay` (the user's `SignedDelegateAction`) from the partner's page through
  the app gate (no session required, D735); the API
  decodes and checks the delegate (`apps/api/src/near/delegate.ts`: zero-deposit FunctionCalls to
  `near.relay.receivers` only, since the relayer pays every inner deposit and all the gas), reads the chain, counts the
  limits and the daily NEAR budget, and relays through `near-relay-key-<i>`: the same `RelayerKey` class and nonce
  machinery, with full-access keys (`NEAR_RELAY_KEYS`) of a separate account, `near.relay.account`, because a
  function-call key can't sign a `Delegate` action. The pools and their account are untouched by it. Staff see it on
  the admin's System status page (tile "NEAR relay", D784–D786): `AdminRpc.systemStatus`'s `nearRelay`, read live by
  the API (the account's balance and full-access keys against `NEAR_RELAY_KEYS`' public keys, the budget's spend today
  from its RateLimiter, read only); the hourly `near_relay_balance_low` check and the `near_relay_budget_high` alert are
  unchanged.
- **Location**: `DO_LOCATION_HINT` (manifest `cloudflare.durableObjectLocation`, sandbox-dev `apac`) pins relayer key
  objects, per-app limiters and owner-action limiters, with the region in the object name
  (`apps/api/src/placement.ts:20`). Per-IP limiters and `LoginRelay` objects are created near their caller. The
  vault's per-IP and per-share limits are Rate Limiting bindings, counted where the Worker runs (D95).
- **Request log** (`done`, `handlers.ts`): per-stage timings (`app`, `limits`, `checks`, `relay`, `relayQueue`,
  `relayChainRead`, `relaySign`, `relayPersist`, `relayOutcome`; the vault endpoints add `settings`, `session`,
  `insert`, `share`, `advance`), `colo`, `relayInstance` (cold, chain read, block refresh). Since 2026-12-09
  `/v1/login`, the vault endpoints and the wallet lookup also log the parts of a stage, each wait's own time
  (`handlers.ts` `timed`: `tokenCheck`, `standing`, `scope`, `sessionKey`, `chainGate`, `quota`, `ipLimit`,
  `appLimit`, `shareLimit`, `shareRow`, `settingsRow`, `switch`, `rowsRead`, `record` and so on; they overlap and are
  not added to the stages), and `/v1/login` a `tail` stage after the relay's answer (`docs/api.md` "Logs"). Never
  tokens, signatures, bodies, keys or CKD responses. A `pk_test_` app's `/v1/login`, `/v1/vault/shares` and
  `/v1/vault/unlock` also return the total and phases as `timings` (`docs/api.md` "Timings"), which the vault adds to
  the per-stage timings it reports to the partner client (`packages/core/src/timings.ts`).

## Glossary

| Term | Meaning |
|---|---|
| scope | A partner's on-chain namespace (`s1`, `s2`, …; `global` is Hana's). Part of every path, so two scopes never share a key |
| client | A `(provider, aud)` pair, e.g. `("google", "<id>.apps.googleusercontent.com")`. A scope's own clients resolve to it only |
| shared client | One of Hana's Google clients (`sharedGoogleClientIds`, ≤ 5), not tied to a scope; the scope comes from the session nonce and must have `allow_shared` |
| session key | Ed25519 key made in the browser (non-extractable WebCrypto). The ID token's nonce commits to it; it signs derives, revokes and vault messages |
| counter | Per-session request counter; each signed derive or revoke must carry `used + 1`. Vault shares have their own counter |
| `key_index` | Last path component, `u32 < 2^31`; 0 in the MVP; a new index is a new wallet (rotation hook) |
| CKD | NEAR MPC Confidential Key Derivation: the MPC returns a per-`app_id` BLS secret encrypted to the caller's ephemeral key `a` |
| `app_id` (CKD) | `SHA3-256("near-mpc v0.1.0 app_id derivation:" ‖ signer ‖ "," ‖ path)`. Not the D1 `apps.id` (which the vault message uses) |
| S | The 48-byte CKD secret after decryption and the pairing check; IKM of derivation v1; zeroed at once |
| PRK | `HKDF-Extract(salt "hana-id/chain-keys/v1/extract", S)`, 32 bytes; every v1 chain key comes from it |
| K_s | 32-byte AES-GCM key per vault share; server-held (wrapped by `VAULT_KEK`), returned on unlock; encrypts PRK in the browser record |
| `VAULT_KEK` | Worker secret that wraps every `K_s` in D1 |
| `relayKey` / `relayReadKey` | Per-login AES key for the token relay (vault and login popup) / read capability (vault only); `relayId = b64url(sha256(relayReadKey))` |
| `policyId` | `sha256("hana-id/auto-approve/v1" ‖ canonical JSON of the normalized policy)`; a user's consent is bound to it |
| ProtocolDecoder | Interface in `packages/core/src/policy/decoders.ts` that turns a call with opaque bytes into effects (recipients, targets, tokens); registry empty in batch B |
| `vaultOrigin` / `authOrigin` | Hana's two page origins: the key-holding iframe, and the login/approval/export pages Google redirects to |
| publishable key | `pk_test_…` / `pk_live_…`, public, identifies an app in D1; a test key never shares a scope with a live key |
| sponsor | Account the contract pays storage for (the relayer) |
| ship gate | If `create_session_and_derive` saves < 1.5 s median over 10 testnet runs, it is removed before the audit |
| identity token | An ES256 JWT (≤ 1 h, `typ: hana-identity+jwt`) for a partner's backend: `sub`, `sid`, proven `wallets`, `login_methods`; minted by the API for the vault's live session |
| `sub` (identity token) | `u1_` + HMAC-SHA256(`IDENTITY_SUB_KEY`, scope ‖ root provider ‖ root sub)[0..16]: per scope and account, never the Google `sub` |
| `sid` | `s1_` + HMAC-SHA256(`IDENTITY_SUB_KEY`, app id ‖ session key)[0..16]: one per session, new at each interactive login |
| wallet proof | A signature by an address's own key over the identity wallet message, bound to the session key and app |
| wallet record | A signature by an address's own key over the `hana-id/wallet-record/v1` statement (env, signer, app, scope, path, chain, address, session key, time), plus the session key's signature over the whole request (`hana-id/wallet-record-session/v1`): what the API stores an address for a user on (D311) |
| User ID | The identity token's `sub` (`u1_…`): the one id partners see for a user, in the token and the partner console (D346) |
| internal id | `hu_` + Crockford base32 of the uid (`HMAC(USER_ID_KEY, scope ‖ root provider ‖ root sub)[0..16]`): the wallet directory's key and the ledger's pseudonym, staff only (D312, D346) |
| Support ID | `HANA-XXXX-XXXX`: Crockford base32 of the first 5 bytes (40 bits) of the User ID's 16 HMAC bytes, its short form (D276 as amended by D346) |
