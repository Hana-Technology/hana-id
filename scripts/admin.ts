// admin.ts <env> <command> [options]
//
// Partner-app admin for one environment. App rows live in the env's D1 database (wrangler d1 execute, local by
// default, --remote for the deployed database), in the batch C schema of migration 0006 (lib/admin-apps.ts,
// lib/admin-sql.ts): origin adds, raw-signing enables and auto-approve policies are staff proposals that go live only
// after an announcement (the admin Worker's notice, or app:changes:announce in an env without one) plus
// appChangeDelayMs. app:settings sets the per-app vault settings (lib/admin-settings.ts).
// scope:register calls admin_register_scope (with allow_shared from
// --allow-shared) through the manifest's owner (lib/owner-tx.ts: the owner's full-access key from
// ~/.near-credentials/testnet/<owner>.json, or a council DAO proposal). owner:* and governance:status drive and read
// the governance contract (lib/admin-owner.ts); council:replace-member proposes a council member change
// (lib/council-members.ts). issuer-keys:lead-times reads the issuer key observations
// (lib/admin-lead-times.ts) for D33's issuer-key delay. scope:add-email-client (dev envs only, D253) adds a scope's
// email client with a locally minted client proof through the scope's NEAR owner (lib/admin-email-client.ts);
// scope:add-passkey-client (testnet only, D1069) adds a scope's passkey client, which takes no proof, through the same
// owner once the env's passkey address is in force on chain (lib/admin-passkey-client.ts).
// user:list and user:find read the user directory (D269) from the email issuer's own D1, read only, with each
// identity's user id, Support ID and wallets from the wallet directory in the API's D1 (D310, D316; both read without
// the statement in a process argument), and user:find --address / --user start from the wallet directory
// (lib/admin-users.ts): Hana staff only; addresses and subs go to this terminal and nowhere else. retention:issuer
// is the email issuer's part of the monthly retention (lib/admin-retention.ts, D365): the admin Worker has no binding
// to the issuer's D1. support:lookup is the Support ID lookup (lib/admin-support.ts, C15): the wallet directory, apps,
// shares and changes from the API's D1, addresses from the issuer's, and the ledger as usage_admin over
// .secrets/<env>/neon-usage-admin.url ("ledger unavailable" without it). labels:check re-parses every stored Request
// labels version waiting or in force with this checkout's parser and compares its lines with a baseline
// (lib/admin-labels-check.ts, D922), read only, through apiPrivateD1Execute. usage:rollup backfills the per-app usage
// report's copy (app_usage_days, D1132) from the ledger as usage_admin (lib/admin-usage-rollup.ts).
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { loadEnv, type Manifest } from '@hana-id/env';
import { assertCommandPositionals } from './lib/admin-args.ts';
import { type PasskeyStopDeps, passkeyStopClear, passkeyStopList, passkeyStopSet } from './lib/admin-passkey.ts';
import { passkeyRemovalShow } from './lib/admin-passkey-removal.ts';
import {
  type AppCmdDeps,
  appChangesAnnounce,
  appCreate,
  appList,
  appOriginsAdd,
  appOriginsPark,
  appOriginsRemove,
  appOriginsUnpark,
  appSuspension,
  cliActor,
  cliIds,
  requireC3ApiFor,
  withRehearsalD1,
} from './lib/admin-apps.ts';
import { LEAD_TIMES_SQL, type ObservationRow, leadTimesReport } from './lib/admin-lead-times.ts';
import { signInScopeFrom } from './lib/admin-sign-in.ts';
import { appSettings, defaultAppSettingsDeps, settingsAppArg } from './lib/admin-settings.ts';
import {
  type InstantSigninDeps,
  type RelayerKeyEntry,
  contractHasFingerprintViews,
  instantSigninRelease,
  instantSigninReplay,
  instantSigninResolveDisputed,
  instantSigninSet,
  instantSigninStatus,
  instantSigninStopSending,
  parseOnOff,
  parseReason,
  instantSigninCheckRecord,
  earlyCloseSet,
  lateMatchSet,
} from './lib/admin-instant-signin.ts';
import { CliError, parseCli, run } from './lib/cli.ts';
import { scopeRegister } from './lib/admin-scope.ts';
import { scopeAddEmailClient } from './lib/admin-email-client.ts';
import { scopeAddPasskeyClient } from './lib/admin-passkey-client.ts';
import { homeClientAdd, homeListing } from './lib/admin-home.ts';
import { consoleRemoveAudienceCmd } from './lib/admin-console-sink.ts';
import { exitClientsAddCmd, governanceStatusCmd, issuerIssCmd, ownerCallCmd, passkeyOriginsCmd, ownerProposalsCmd, ownerVoteCmd } from './lib/admin-owner.ts';
import { councilReplaceMemberCmd } from './lib/council-members.ts';
import { tryView } from './lib/contract.ts';
import { apiPrivateD1Execute, d1Execute, issuerD1Execute } from './lib/d1.ts';
import { type UserCmdDeps, userFindCommand, userList } from './lib/admin-users.ts';
import { retentionIssuer } from './lib/admin-retention.ts';
import { statusTokenFromSecrets, watchdogExitPins, watchdogTestPage } from './lib/admin-test-page.ts';
import { cloudflaredAccessToken, floorRefresh } from './lib/admin-floor.ts';
import { type SupportLedgerConn, supportLookupCommand } from './lib/admin-support.ts';
import { LABELS_CHECK_USAGE, labelsCheck, readBaselineFile, writeNewSecretJson } from './lib/admin-labels-check.ts';
import { ONE_WALLET_PAIRS_USAGE, PAIRS_DEFAULT_LIMIT, PAIRS_MAX_LIMIT, oneWalletPairs } from './lib/admin-one-wallet-pairs.ts';
import { ONE_WALLET_USAGE, type OneWalletDeps, oneWalletComplete, oneWalletOff, oneWalletOn, oneWalletReport, oneWalletReset, oneWalletStatus } from './lib/admin-one-wallet.ts';
import { USAGE_ROLLUP_USAGE, usageRollup } from './lib/admin-usage-rollup.ts';
import { apiSecretNames, observe } from './lib/deploy-check.ts';
import { localBuild } from '@hana-id/env/local-build';
import { secretsDir } from './lib/secrets.ts';
import { ROLE_FILES, readRoleUrl } from './lib/usage-setup.ts';
import { redact, verifyFullTls } from './lib/usage-migrate.ts';
import pg from 'pg';
import { NearRpc } from './lib/near.ts';

const USAGE = `Usage: admin.ts <env> <command> [options] [--remote]
  app:create --org org_legacy --name <name> --scope <scope_id> [--environment test|live] --origin <origin> [--origin …]
                [--shared-wallet]  (a new test scope created marked as shared by several partners' apps: no auto-approve)
             [--plan free]   (--environment is required for a scope with no app yet; the key is pk_test_/pk_live_ by it)
             [--login-methods google|email|google,email]   (by default the scope's other apps', or what a new scope takes)
  app:origins:add    --app <app id | publishable key> --origin <origin> [--origin …]   (staff proposals)
  app:origins:remove --app <app id | publishable key> --origin <origin> [--origin …]   (immediate)
  app:suspend        --app <app id | publishable key>   (sets Hana's suspension bit; immediate)
  app:resume         --app <app id | publishable key>   (clears Hana's bit only)
  app:list [--email-only]   apps with their org, keys, origins in force, sign-in methods, suspension bits and pending
               changes (--email-only: only the apps with email sign-in and nothing else)
  app:changes:announce <change id>
               only in an env with no admin Worker, never on a production network: announces a pending staff
               proposal (it goes live appChangeDelayMs later; nobody is emailed)
  app:origins:park [--yes]     before running an API from before batch C3 on this database (a rollback): deletes the
               origin rows not yet in force, which such an API would treat as in force (dry run without --yes)
  app:origins:unpark [--yes]   after redeploying batch C3 or later: rebuilds them from their guarded changes
  app:settings <app id | publishable key> [--persistence session|none] [--session-ttl <1h..23h50m; ..167h50m with the env's longSessions on>]
               [--idle-ttl <15m..session TTL>] [--raw-sign off|approval] [--google-web-client <client id>|default]
               [--auto-approve <policy.json>|off] [--identity-email off|on_request|at_login]
               (no setting flags: show the settings)
               [--mainnet-demo on|off]   (alone; a test app in a dev env on testnet only: D428)
               [--early-addresses on|off --reason "<why>" [--yes]]   (alone; instant sign-in's per-app switch, D982;
               needs migration 0040; a dry run without --yes; the reason goes in its app_changes row)
               [--passkey on|off --reason "<why>" [--allow-demo-scope] [--yes]]   (alone; D1069: adds or drops
               \`passkey\` in the app's login_methods, keeping its Google and email part; on only for a pk_test_ app
               with Google, in a dev env (local*, sandbox*) on testnet whose manifest has a \`passkey\` block, and not
               on a demoScopes scope without --allow-demo-scope (printed and recorded in the row); off always; needs migration 0048;
               a dry run without --yes; the reason goes in its app_changes row, passkey.login_on / passkey.login_off,
               which the partner reads)
               [--login-methods google|email|google,email --reason "<why>" [--yes]]   (alone: every app on the app's scope
               together; refused when it would take email away by adding Google, turn Google off where someone may have
               signed in or the scope still takes Google on chain, or add Google to an email-only app before the env's
               addGoogleToEmailOnly is on; a dry run without --yes; the reason goes in each app's app_changes row)
  scope:register [--client <google client id> …] [--allow-shared | --email-only] (--owner-near <account> | --owner-google <sub>) […]
                 [--member <council member>] [--approve-with <council member>] [--yes]
  scope:add-email-client --scope <scope id> [--yes]
               dev envs (local*, sandbox*) only, D253: adds the scope's email client ("email", "email:<scope>"): mints
               the client proof locally with .secrets/<env>/email-issuer-signing-key.json (checked against the manifest's
               and the chain's email keys), the scope's NEAR owner sends propose_change (0.01 NEAR), then once due
               (waited here up to 10 min) execute_change, and get_scope is checked. Elsewhere the proof comes from the
               issuer's staff route behind Cloudflare Access
  scope:add-passkey-client --scope <scope id> [--allow-demo-scope --reason "<why>"] [--yes] [--remote]
               dev envs (local*, sandbox*) on testnet with the manifest's passkey block only, D1069: adds the scope's
               passkey client ("passkey", "passkey:<scope>"), which takes no client proof. Refused for a scope in the
               manifest's demoScopes (the public demo's) without --allow-demo-scope and a --reason (an override is
               printed and recorded in the API D1's app_changes before anything is sent), and unless get_passkey_config
               has the env's auth origin pair in force; the scope's
               NEAR owner (key from ~/.near-credentials) sends propose_change (0.01 NEAR, 100 Tgas), then once due
               (waited here up to 10 min) execute_change, and get_scope is checked. Dry run without --yes prints the
               exact arguments
  issuer-keys:lead-times   per Google kid: first seen in the JWKS, first token, lead time, lifetime in the JWKS
  home:client:add --scope <scope id> --client <google client id> [--yes]
               records that Hana holds this Google client for the scope (Enterprise onboarding), which Hana Home's
               coverage reads; the chain must list the client in the scope. Dry run without --yes
  instant-signin:status   the env's instant sign-in switches (D982), its records by state, the latest switch changes,
               and whether the contract has the fingerprint views
  instant-signin:on --reason "<why>" [--yes]   turns the env's switch on (refused with disputed records or a contract
               before v5); instant-signin:off --reason "<why>" [--yes] turns it off (always allowed). Dry run without --yes
  instant-signin:member-pin --set on|off --reason "<why>" [--yes]   decision 16's member pin rule. Dry run without --yes
  early-close:off --reason "<why>" [--yes]   the sign-in window stays to the last word again (D990: it closes at the
               chain step by default); early-close:on --reason "<why>" [--yes] back to the default. One audit line each;
               needs migration 0043; shown by instant-signin:status. Dry run without --yes
  late-match:off --reason "<why>" [--yes]   every Google sign-in of an app with email login waits for the email match
               again (D995: a returning user whose own wallet both NEAR providers confirm goes ahead by default, the
               match in the background); late-match:on --reason "<why>" [--yes] back to the default. One audit line
               each; needs migration 0045; shown by instant-signin:status. Dry run without --yes
  instant-signin:release <scope id | *> --reason "<why>" [--yes]   ends a scope's held reports (D986: its later reports are
               taken as final again; refused while it has disputed records; '*' or instant-signin:on: every hold)
  instant-signin:resolve-disputed <scope id | *> --as withdrawn|restored [--support-id <HANA-XXXX-XXXX> | --release] --reason "<why>" [--yes]   the scope's disputed
               records (or one wallet's): withdrawn (the reports were right; a once-pending one is deleted) or restored (a confirmed one to on_chain)
  instant-signin:stop-sending <scope id | *> --reason "<why>" [--yes]   confirmed records back to on_chain (no page gets
               their addresses until a later sign-in confirms them again)
  instant-signin:replay <scope id> --support-id <HANA-XXXX-XXXX> --chain stellar|evm|near --reason "<why>" [--yes]
               applies again a withdrawal a database restore lost (from the fingerprint_withdrawal_trail log lines).
               Each of these writes one audit line; dry run without --yes
  instant-signin:check-record <HANA-XXXX-XXXX | hu_… | u1_…> [--chain stellar|evm|near]   read only: for each of the
               wallet's records, its state, whether both NEAR providers agree, and matches / differs / no entry on
               chain / providers disagree / generation differs (recomputed here; never a salt, an entry or an address
               shown); a difference is real only on an on_chain or confirmed record. Needs rpcFallback
  passkey:stop:list   every app whose passkey sign-in is or was stopped (docs/operations.md "Passkey brakes"): a
               person's stop (until cleared) or an automatic one (lifts by itself), in force or ended. Read only
  passkey:removal:show --scope <scope id> --key <the passkey's key id>   read only: what the chain says of a passkey's
               removal from its wallet (none, waiting until when and asked by which kind of sign-in, or in force since
               when), from both NEAR providers, which must agree. The key id is the 64 hex characters in the wallet's
               path (<scope>#passkey#<key id>#<index>). Sends nothing: staff can't remove, cancel or hurry a removal
  passkey:stop:set --app <app id | publishable key> --reason "<why>" [--yes]   stops the app's passkey sign-in until
               it is cleared (its other sign-in methods go on); passkey:stop:clear --app <app id | publishable key>
               --reason "<why>" [--yes] clears the app's stop, a person's or an automatic one. From the next request.
               --reason is required (one line, 1 to 200 characters) and THE PARTNER READS IT, as typed, in the app's history
               (console Audit page and the feed email): "Journear paused passkey sign-in for this app. Other ways to
               sign in still work. Reason: <why>" / "Journear turned passkey sign-in back on for this app. Reason:
               <why>". Write it for them: plain words, no names of people, nothing secret. Each writes that history
               line with the stop, in one write (clearing a stop that was no longer in force writes none). Dry run
               without --yes, which prints the sentence; needs migration 0039
  home:listing --scope <scope id> (--quiet | --normal) [--yes]
               a scope's quieter listing in Hana Home (D98): it then appears only for a search of its full app name, by
               its link, or for its own users; never removed. Dry run without --yes
  user:list [--app <app id>] [--provider email|google] [--search <part of the address> | -] [--limit 50] [--json]
               the user directory (D269, the email issuer's D1, read only), newest first by last seen: each user's
               address, provider, sub, verified, first and last seen, and per app its scope and on-chain path
               ({scope}#{provider}#{sub}#0), and per scope its User ID (u1_…, the identity token's sub), Support ID,
               internal id (hu_…), role in the account and wallets (the wallet directory, D310, D346, in the API's
               D1). --search -: the text on stdin (kept out of the shell history)
  user:find [--email <address> | --sub <sub> | --address <G…|0x…|NEAR account|Solana address> | --user <u1_…|hu_…|HANA-XXXX-XXXX>] [--provider email|google] [--json]
               one user by exact address (as typed, or normalized as email logins store it) or by sub, with its user
               ids and wallets; --address: every user listing that wallet, --user: a User ID, internal id or Support ID, each with
               its accounts (provider, sub, role, status, address); with no flag, any of these is read from stdin.
               Addresses are printed here only: never redirect the output to a file outside .secrets/
  support:lookup <HANA-XXXX-XXXX | u1_… | hu_… | -> [--request-id <id>]… [--days 30] [--json]
               the Support ID lookup (C15): every user the code (any case, dashes optional), User ID or internal id
               names, each with its ids, accounts and addresses, wallets, the scope's apps, the vault shares not
               expired, the apps' changes, and from the usage ledger (as usage_admin over
               .secrets/<env>/neon-usage-admin.url; "ledger unavailable" without it) the user's ok login, session and
               derive events by uid over --days (1–731), and the events of each --request-id (errors included; up to
               20). -: the code on stdin. Printed here only: never redirect the output to a file outside .secrets/
  retention:issuer [--yes]
               the email issuer's part of the monthly retention (D90): user_email_apps rows of apps deleted 30 days
               ago or more, email_admin_audit rows older than 60 months; dry run without --yes. Run after each
               month's retention job (docs/operations.md "Retention"). An end user's erasure is scripts/uid-erase.ts
  owner:call <method> [--args '<json>'] [--gas <Tgas, default 100>] [--member <m>] [--approve-with <m>] [--yes]
               an owner call on the contract through the manifest's owner: signed by the owner account, or a
               council DAO proposal by --member; --approve-with (dev envs on testnet only) approves it with a
               second member in the same command, so it executes; elsewhere it prints what members must sign.
               set_exit_clients is refused when its list leaves out an exit client on chain now, unless each is
               named with --retire-exit-client "<provider> <aud>" (an emergency removal: for good, D483)
  issuer:iss <provider> --add <iss> | --remove <iss> [--member <m>] [--approve-with <m>] [--yes]
  passkey:origins [--add "<rp_id> <origin>"]... [--remove "<rp_id> <origin>"]... [--member <m>] [--approve-with <m>] [--yes]
               one set_issuer owner call that adds an iss beside the provider's values on chain, or removes one
               (keys and addresses unchanged: paths name the provider, not the iss); moving an issuer's URL (D404)
  exit-clients:add --provider <provider> --aud <aud> [--member <m>] [--approve-with <m>] [--yes]
               D1069: one set_exit_clients owner call that keeps every exit client on chain (in force and waiting)
               and adds this one (a client left out would be retired for good, D483). Refused unless the manifest's
               watchdog.pinnedExitClients has it AND the deployed watchdog's /status pins it (deploy the watchdog
               first: an exit client it doesn't pin pages critical, and in force pauses the contract), and while
               another set_exit_clients proposal is open; a passkey client must be "passkey hana-home" and needs a
               passkey address in force. Passport Home's passkey sign-in: --provider passkey --aud hana-home
  console:remove-audience <aud> [--provider google] [--member <m>] [--approve-with <m>] [--yes]
               retire a console client from its console sink scope (D416): one remove_client through the manifest's
               owner, only once the audience is out of consoleAudiences, its scope is a Hana console sink owned by
               the manifest's owner, and another client stays; then deploy-contract sets console_audiences
  owner:vote <proposal id> --member <m> [--reject] [--yes]
               approve (or with --reject, reject) a council proposal (dev envs: key from .secrets). Approving a
               set_exit_clients proposal is refused when its list leaves out an exit client on chain now (read at
               vote time, D1069), unless each is named with --retire-exit-client "<provider> <aud>"
  owner:proposals [--limit 20] [--json]           the council's recent proposals, decoded
  governance:status [--json]                       contract governance state, signer keys, council, findings
  watchdog:test-page [--yes]
               a clearly labelled test critical page, sent by the deployed watchdog on every critical channel (D449):
               the channels it would use without --yes; with it, one send, each channel's result reported, and no
               alert opened (no ack, no re-send). At most one per 5 min. Reads .secrets/<env>/watchdog-secrets.json
  floor:refresh
               "refresh now" for the owner's "end every session" floor (D1077): the API reads
               get_config().sessions_valid_from_ms from the chain at once and ends the shares a raise cut off, instead
               of at its next 1-minute run. Sends no value. Through the admin Worker, as you: needs \`cloudflared access
               login <admin origin>\` first. Run it right after set_sessions_valid_from_ms executes
  council:replace-member --remove <old member> --add <new member> [--member <m>] [--approve-with <m>] [--yes]
               replace a council member: a RemoveMemberFromRole and an AddMemberToRole proposal on the council DAO
               (2 of 3 kept); --approve-with (dev envs on testnet only) approves both in the same command; elsewhere
               it prints what each remaining member must sign. Once the DAO has the new council, --yes writes
               council.members in envs/<env>.json (without --yes: prints that edit)
${LABELS_CHECK_USAGE}
${USAGE_ROLLUP_USAGE}
${ONE_WALLET_USAGE}
${ONE_WALLET_PAIRS_USAGE}

  --remote   act on the deployed D1 database (default: local, apps/api/.wrangler/state; user:*: the issuer's,
             apps/email-issuer/.wrangler/state, and the API's for the wallet directory)
  --d1-name <name>  act on a rehearsal database (name containing "rehearsal") instead of the env's
  --yes      scope:register, scope:add-email-client, scope:add-passkey-client, owner:call, exit-clients:add, issuer:iss, console:remove-audience, owner:vote, council:replace-member: send the transaction (without it, only
             print it); app:origins:park, app:origins:unpark, retention:issuer: write (without it, only list);
             watchdog:test-page: send the page (without it, only show the channels); usage:rollup: write (without it,
             only read and count)
  --allow-shared  scope:register only: the app may log in through Hana's shared Google client; with it, --client is
                  optional (an app with no Google client of its own)
  --email-only    scope:register only: a scope with our email client and nothing else, so its apps are email only. Its id
                  is worked out first; if another scope is registered before it, nothing is registered: run it again

  Proposals (app:create's origins, app:origins:add, app:settings --raw-sign approval and a new --auto-approve policy)
  and announcements are refused with --remote until the deployed API reports the batch C3 schema (GET /v1/health
  hotDb ≥ 6).

  app:settings: --raw-sign approval (live apps only) and a new --auto-approve policy are staff proposals that apply
  appChangeDelayMs after their announcement; --raw-sign off, --auto-approve off and the other settings are immediate.
  Durations: 12h, 23h50m, 15m, 3600000ms. --google-web-client must be one of the scope's Google clients on chain
  (default: the first one). --identity-email (D411): when Hana asks users to share their email with the app: off
  (never, the default), on_request (when the app calls requestEmailSharing()), at_login (at their first login); it
  needs migration 0014 on the hot D1. --mainnet-demo on lets a pk_test_ app sign on Base, Arbitrum, Sonic
  (where it's switched on) and Stellar's public network, up to $9.99 per transaction through the approval popup (the
  D39 exception for the Sodax demo, D428); immediate, and refused unless the manifest is a dev env (local*, sandbox*)
  on testnet and the app is a test app. Needs migration 0013.`;

const COMMANDS = [
  'app:create',
  'app:origins:add',
  'app:origins:remove',
  'app:suspend',
  'app:resume',
  'app:list',
  'app:changes:announce',
  'app:origins:park',
  'app:origins:unpark',
  'app:settings',
  'scope:register',
  'scope:add-email-client',
  'scope:add-passkey-client',
  'issuer-keys:lead-times',
  'owner:call',
  'issuer:iss',
  'passkey:origins',
  'exit-clients:add',
  'console:remove-audience',
  'owner:vote',
  'owner:proposals',
  'governance:status',
  'council:replace-member',
  'user:list',
  'user:find',
  'retention:issuer',
  'support:lookup',
  'usage:rollup',
  'watchdog:test-page',
  'floor:refresh',
  'home:client:add',
  'home:listing',
  'labels:check',
  'instant-signin:status',
  'instant-signin:on',
  'instant-signin:off',
  'instant-signin:member-pin',
  'instant-signin:release',
  'instant-signin:resolve-disputed',
  'instant-signin:stop-sending',
  'instant-signin:replay',
  'instant-signin:check-record',
  'one-wallet:status',
  'one-wallet:report',
  'one-wallet:on',
  'one-wallet:off',
  'one-wallet:complete',
  'one-wallet:reset',
  'one-wallet:pairs',
  'early-close:on',
  'early-close:off',
  'passkey:stop:list',
  'passkey:stop:set',
  'passkey:stop:clear',
  'passkey:removal:show',
  'late-match:on',
  'late-match:off',
] as const;
type Command = (typeof COMMANDS)[number];

function appDeps(m: Manifest, remote: boolean): AppCmdDeps {
  return {
    d1: (statement) => d1Execute(m, statement, { remote }),
    scopeOnChain: async (scopeId) => signInScopeFrom(await tryView<unknown>(new NearRpc(m.rpc), m.signer, 'get_scope', { scope_id: scopeId })),
    now: () => Date.now(),
    log: (line) => console.log(line),
    actor: cliActor(),
    ids: cliIds,
    requireC3Api: requireC3ApiFor(m, remote),
  };
}

function userDeps(m: Manifest, remote: boolean): UserCmdDeps {
  return {
    d1: m.emailIssuer ? (statement) => issuerD1Execute(m, statement, { remote }) : null,
    apiD1: (statement) => apiPrivateD1Execute(m, statement, { remote }),
    log: (line) => console.log(line),
    readLine: async (prompt) => {
      // The prompt on stderr, so --json output stays clean.
      const rl = createInterface({ input: process.stdin, output: process.stderr, terminal: process.stdin.isTTY });
      try {
        return await rl.question(prompt);
      } finally {
        rl.close();
      }
    },
  };
}

/**
 * The usage ledger as usage_admin (support:lookup, usage:rollup), from `.secrets/<env>/neon-usage-admin.url` (written by `usage-setup
 * <env> roles`, read as uid-erase reads it); null without the file. The URL and password never reach an error message.
 */
async function usageAdminLedger(env: string, command = 'support:lookup'): Promise<SupportLedgerConn | null> {
  const file = join(secretsDir(env), ROLE_FILES.usage_admin);
  if (!existsSync(file)) return null;
  const { url } = readRoleUrl(file, 'usage_admin', `.secrets/${env}/${ROLE_FILES.usage_admin}`);
  const client = new pg.Client({ connectionString: verifyFullTls(url), application_name: `hana-id ${command}` });
  try {
    await client.connect();
  } catch (e) {
    throw new Error(redact(e instanceof Error ? e.message : String(e), url));
  }
  return {
    async query(sql, params) {
      try {
        return (await client.query(sql, params)).rows as Record<string, unknown>[];
      } catch (e) {
        throw new Error(redact(e instanceof Error ? e.message : String(e), url));
      }
    },
    close: () => client.end(),
  };
}

const ownerDeps = (m: Manifest) => ({ rpc: new NearRpc(m.rpc), log: (line: string) => console.log(line) });

async function main(): Promise<void> {
  const args = parseCli(process.argv.slice(2), {
    strings: ['name', 'scope', 'plan', 'app', 'org', 'environment', 'persistence', 'session-ttl', 'idle-ttl', 'raw-sign', 'google-web-client', 'auto-approve', 'identity-email', 'mainnet-demo', 'early-addresses', 'passkey', 'login-methods', 'aud', 'reason', 'set', 'args', 'gas', 'member', 'approve-with', 'limit', 'd1-name', 'provider', 'search', 'email', 'sub', 'address', 'user', 'days', 'baseline', 'out', 'from', 'to'],
    multiple: ['origin', 'client', 'owner-near', 'owner-google', 'request-id', 'remove', 'add', 'retire-exit-client'],
    booleans: ['allow-demo-scope', 'remote', 'yes', 'allow-shared', 'email-only', 'shared-wallet', 'json', 'reject', 'help', 'quiet', 'normal', 'save', 'same-build', 'release', 'support-ids'],
  });
  if (args.flag('help')) return void console.log(USAGE);
  const [envName, command, ...rest] = args.positionals;
  if (!envName || !command) throw new CliError('Expected <env> <command>');
  if (!COMMANDS.includes(command as Command)) throw new CliError(`Unknown command ${command}`);
  // app:settings names its app positionally (docs/batch-b-spec.md) or with --app (settingsAppArg).
  assertCommandPositionals(command, rest);
  const m = withRehearsalD1(loadEnv(envName), args.str('d1-name'));
  const remote = args.flag('remote');
  const where = remote ? `remote D1 ${m.cloudflare.d1Name}` : `local D1 ${m.cloudflare.d1Name}`;
  if (command.startsWith('user:')) {
    if (args.str('d1-name') !== undefined) throw new CliError('--d1-name is for the API database’s app commands; user:* read the env’s own databases');
    const walletLookup = command === 'user:find' && (args.str('address') !== undefined || args.str('user') !== undefined);
    if (!m.emailIssuer && !walletLookup) throw new CliError(`envs/${m.name}.json has no emailIssuer: no user directory (user:find --address or --user read the wallet directory)`);
    const issuerWhere = m.emailIssuer ? `${remote ? 'remote' : 'local'} D1 ${m.emailIssuer.cloudflare.d1Name}` : 'no email issuer';
    const deps = userDeps(m, remote);
    if (command === 'user:list') await userList(args, issuerWhere, deps);
    else await userFindCommand(args, { issuer: issuerWhere, api: where }, deps);
    return;
  }

  if (command === 'support:lookup') {
    if (args.str('d1-name') !== undefined) throw new CliError('--d1-name is for the API database’s app commands; support:lookup reads the env’s own databases');
    const file = `.secrets/${m.name}/${ROLE_FILES.usage_admin}`;
    await supportLookupCommand(rest[0]!, args, {
      apiD1: (statement) => apiPrivateD1Execute(m, statement, { remote }),
      issuerD1: m.emailIssuer ? (statement) => issuerD1Execute(m, statement, { remote }) : null,
      ledger: () => usageAdminLedger(m.name),
      ledgerFile: file,
      log: (line) => console.log(line),
      readLine: userDeps(m, remote).readLine,
    });
    return;
  }

  if (command === 'usage:rollup') {
    if (args.str('d1-name') !== undefined) throw new CliError('--d1-name is for the API database’s app commands; usage:rollup writes the env’s own database');
    await usageRollup(args, where, {
      apiD1: (statement) => apiPrivateD1Execute(m, statement, { remote }),
      ledger: () => usageAdminLedger(m.name, 'usage:rollup'),
      ledgerFile: `.secrets/${m.name}/${ROLE_FILES.usage_admin}`,
      now: () => Date.now(),
      log: (line) => console.log(line),
    });
    return;
  }

  if (command === 'retention:issuer') {
    if (args.str('d1-name') !== undefined) throw new CliError('--d1-name is for the API database’s app commands; retention:issuer acts on the env’s own databases');
    if (!m.emailIssuer) throw new CliError(`envs/${m.name}.json has no emailIssuer: nothing to purge`);
    const issuerWhere = `${remote ? 'remote' : 'local'} D1 ${m.emailIssuer.cloudflare.d1Name}`;
    await retentionIssuer(args, { api: where, issuer: issuerWhere }, {
      apiD1: (statement) => d1Execute(m, statement, { remote }),
      issuerD1: (statement) => issuerD1Execute(m, statement, { remote }),
      now: () => Date.now(),
      log: (line) => console.log(line),
    });
    return;
  }

  switch (command as Command) {
    case 'app:create':
      await appCreate(m, args, where, appDeps(m, remote));
      return;
    case 'app:origins:add':
      await appOriginsAdd(m, args, where, appDeps(m, remote));
      return;
    case 'app:origins:remove':
      appOriginsRemove(args, where, appDeps(m, remote));
      return;
    case 'app:suspend':
    case 'app:resume':
      appSuspension(command === 'app:suspend', args, where, appDeps(m, remote));
      return;
    case 'app:list':
      appList(args, where, appDeps(m, remote));
      return;
    case 'app:changes:announce':
      await appChangesAnnounce(m, rest[0]!, where, appDeps(m, remote));
      return;
    case 'app:origins:park':
      appOriginsPark(args.flag('yes'), where, appDeps(m, remote));
      return;
    case 'app:origins:unpark':
      await appOriginsUnpark(args.flag('yes'), where, appDeps(m, remote));
      return;
    case 'app:settings': {
      const deps = appDeps(m, remote);
      await appSettings(m, settingsAppArg(rest, args.str('app')), args, where, {
        ...defaultAppSettingsDeps(m, remote),
        actor: deps.actor,
        newRequestId: deps.ids.request,
        newChangeId: deps.ids.change,
        requireC3Api: deps.requireC3Api,
      });
      return;
    }
    case 'scope:register':
      await scopeRegister(m, args);
      return;
    case 'scope:add-email-client':
      await scopeAddEmailClient(m, args, ownerDeps(m));
      return;
    case 'scope:add-passkey-client':
      await scopeAddPasskeyClient(m, args, { ...ownerDeps(m), d1: (statement) => d1Execute(m, statement, { remote }), actor: cliActor(), newRequestId: cliIds.request });
      return;
    case 'issuer-keys:lead-times':
      for (const line of leadTimesReport(d1Execute<ObservationRow>(m, LEAD_TIMES_SQL, { remote }), Date.now(), where)) console.log(line);
      return;
    case 'owner:call':
      await ownerCallCmd(m, rest[0]!, args, ownerDeps(m));
      return;
    case 'issuer:iss':
      await issuerIssCmd(m, rest[0]!, args, ownerDeps(m));
      return;
    case 'passkey:origins':
      await passkeyOriginsCmd(m, args, ownerDeps(m));
      return;
    case 'exit-clients:add':
      await exitClientsAddCmd(m, args, { ...ownerDeps(m), watchdogExitPins: () => watchdogExitPins(m, { fetch, token: () => statusTokenFromSecrets(m.name) }) });
      return;
    case 'console:remove-audience':
      await consoleRemoveAudienceCmd(m, rest[0]!, args, ownerDeps(m));
      return;
    case 'owner:vote':
      await ownerVoteCmd(m, rest[0]!, args, ownerDeps(m));
      return;
    case 'owner:proposals':
      await ownerProposalsCmd(m, args, ownerDeps(m));
      return;
    case 'governance:status':
      await governanceStatusCmd(m, args, ownerDeps(m));
      return;
    case 'council:replace-member':
      await councilReplaceMemberCmd(m, args, ownerDeps(m));
      return;
    case 'floor:refresh':
      await floorRefresh(m, { fetch, accessToken: cloudflaredAccessToken, log: (line) => console.log(line), now: () => Date.now() });
      return;
    case 'watchdog:test-page':
      await watchdogTestPage(m, args.flag('yes'), { fetch, token: () => statusTokenFromSecrets(m.name), log: (line) => console.log(line) });
      return;
    case 'home:client:add':
      await homeClientAdd(m, args, where, { d1: (statement) => d1Execute(m, statement, { remote }), rpc: new NearRpc(m.rpc), now: () => Date.now(), log: (line) => console.log(line) });
      return;
    case 'home:listing':
      homeListing(m, args, where, { d1: (statement) => d1Execute(m, statement, { remote }), log: (line) => console.log(line) });
      return;
    case 'labels:check':
      process.exitCode = await labelsCheck(
        { env: m.name, network: m.network, database: m.cloudflare.d1Name, remote, save: args.flag('save'), out: args.str('out'), baseline: args.str('baseline'), sameBuild: args.flag('same-build') },
        {
          read: (statement) => apiPrivateD1Execute(m, statement, { remote }),
          async build(isRemote) {
            const local = localBuild();
            // The API's deployed build id, as deploy-check reads it (GET /v1/health's `build`); never fails the check.
            const deployed = isRemote ? (await observe({ name: 'api', group: 'api', url: `${m.apiUrl.replace(/\/+$/u, '')}/v1/health`, kind: 'json' })).build?.id ?? null : null;
            return { commit: local.head, dirty: local.dirty, deployed };
          },
          secretsEnvDir: secretsDir,
          writeNew: writeNewSecretJson,
          readJson: readBaselineFile,
          log: (line) => console.log(line),
          now: () => new Date(),
        },
      );
      return;
    case 'instant-signin:check-record': {
      // Read only (the playbook fingerprint-record-unverified): the private executor, so no id goes in a process argument.
      await instantSigninCheckRecord(m, rest[0], args.str('chain'), where, {
        apiD1: (statement) => apiPrivateD1Execute(m, statement, { remote }),
        views: {
          primary: (method, a) => new NearRpc(m.rpc).view(m.signer, method, a),
          second: (method, a) => new NearRpc(m.rpcFallback ?? m.rpc).view(m.signer, method, a),
        },
        log: (line) => console.log(line),
      });
      return;
    }
    case 'one-wallet:status':
    case 'one-wallet:report':
    case 'one-wallet:on':
    case 'one-wallet:off':
    case 'one-wallet:complete':
    case 'one-wallet:reset': {
      if (args.str('d1-name') !== undefined) throw new CliError('--d1-name is for the API database’s app commands; one-wallet:* works on both of the env’s databases');
      const deps: OneWalletDeps = {
        api: (statement) => apiPrivateD1Execute(m, statement, { remote }),
        issuer: m.emailIssuer ? (statement) => issuerD1Execute(m, statement, { remote }) : null,
        signerConfig: () => new NearRpc(m.rpc).view<unknown>(m.signer, 'get_config', {}),
        now: () => Date.now(),
        wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
        log: (line) => console.log(line),
        actor: cliActor(),
        typeLine: async (prompt) => {
          if (!process.stdin.isTTY) throw new CliError('This asks for the environment’s name: run it in a terminal');
          const rl = createInterface({ input: process.stdin, output: process.stderr, terminal: true });
          try {
            return await rl.question(prompt);
          } finally {
            rl.close();
          }
        },
        newRequestId: cliIds.request,
      };
      if (command === 'one-wallet:status') return void (await oneWalletStatus(m, where, deps));
      const o = { reason: parseReason(args.str('reason')), yes: args.flag('yes'), where };
      if (command === 'one-wallet:report') await oneWalletReport(m, o, deps);
      else if (command === 'one-wallet:on') await oneWalletOn(m, o, deps);
      else if (command === 'one-wallet:off') await oneWalletOff(m, o, deps);
      else if (command === 'one-wallet:complete') await oneWalletComplete(m, args.str('scope'), o, deps);
      else await oneWalletReset(m, o, deps);
      return;
    }
    case 'one-wallet:pairs': {
      if (args.str('d1-name') !== undefined) throw new CliError('--d1-name is for the API database’s app commands; one-wallet:* works on both of the env’s databases');
      if (!m.emailIssuer) throw new CliError(`envs/${m.name}.json has no emailIssuer: nobody signs in with email there`);
      const rpc = new NearRpc(m.rpc);
      await oneWalletPairs(m, { limit: args.int('limit', PAIRS_DEFAULT_LIMIT, { min: 1, max: PAIRS_MAX_LIMIT }), supportIds: args.flag('support-ids'), where }, {
        issuer: (statement) => issuerD1Execute(m, statement, { remote }),
        api: (statement) => apiPrivateD1Execute(m, statement, { remote }),
        identity: (scopeId, provider, sub) => rpc.view<unknown>(m.signer, 'get_identity', { scope_id: scopeId, provider, sub }),
        now: () => Date.now(),
        log: (line) => console.log(line),
      });
      return;
    }
    case 'early-close:on':
    case 'early-close:off': {
      const ids = appDeps(m, remote);
      const reason = parseReason(args.str('reason'));
      await earlyCloseSet(m, command === 'early-close:on', { reason, yes: args.flag('yes'), where }, {
        d1: (statement) => d1Execute(m, statement, { remote }),
        now: () => Date.now(),
        log: (line) => console.log(line),
        actor: ids.actor,
        newRequestId: ids.ids.request,
      });
      return;
    }
    case 'passkey:stop:list':
    case 'passkey:stop:set':
    case 'passkey:stop:clear': {
      const deps: PasskeyStopDeps = { d1: (statement) => d1Execute(m, statement, { remote }), now: () => Date.now(), log: (line) => console.log(line), remote, actor: cliActor(), newRequestId: cliIds.request };
      if (command === 'passkey:stop:list') passkeyStopList(where, deps);
      else if (command === 'passkey:stop:set') passkeyStopSet(args, where, deps);
      else passkeyStopClear(args, where, deps);
      return;
    }
    case 'passkey:removal:show':
      // Read only (the playbook passkey-removal-disputed): view calls to the env's NEAR providers, nothing else.
      await passkeyRemovalShow(m, args.str('scope'), args.str('key'), {
        views: { primary: (method, a) => new NearRpc(m.rpc).view(m.signer, method, a), second: m.rpcFallback ? (method, a) => new NearRpc(m.rpcFallback!).view(m.signer, method, a) : null },
        now: () => Date.now(),
        log: (line) => console.log(line),
      });
      return;
    case 'late-match:on':
    case 'late-match:off': {
      const ids = appDeps(m, remote);
      const reason = parseReason(args.str('reason'));
      await lateMatchSet(m, command === 'late-match:on', { reason, yes: args.flag('yes'), where }, {
        d1: (statement) => d1Execute(m, statement, { remote }),
        now: () => Date.now(),
        log: (line) => console.log(line),
        actor: ids.actor,
        newRequestId: ids.ids.request,
      });
      return;
    }
    case 'instant-signin:status':
    case 'instant-signin:on':
    case 'instant-signin:off':
    case 'instant-signin:member-pin':
    case 'instant-signin:release':
    case 'instant-signin:resolve-disputed':
    case 'instant-signin:stop-sending':
    case 'instant-signin:replay': {
      const ids = appDeps(m, remote);
      const deps: InstantSigninDeps = {
        d1: (statement) => d1Execute(m, statement, { remote }),
        contractHasViews: () => contractHasFingerprintViews(new NearRpc(m.rpc), m.signer),
        relayerKeys: () => new NearRpc(m.rpc).accessKeys(m.relayer) as Promise<RelayerKeyEntry[]>,
        contractSponsors: async () => {
          const s = (await new NearRpc(m.rpc).view<{ sponsors?: unknown } | null>(m.signer, 'get_config', {}))?.sponsors;
          return Array.isArray(s) ? s.filter((x): x is string => typeof x === 'string') : null;
        },
        saltKeySet: async () => apiSecretNames(m).includes('FINGERPRINT_SALT_KEY'),
        now: () => Date.now(),
        log: (line) => console.log(line),
        actor: ids.actor,
        newRequestId: ids.ids.request,
      };
      if (command === 'instant-signin:status') return void (await instantSigninStatus(m, where, deps));
      const reason = parseReason(args.str('reason'));
      const o = { reason, yes: args.flag('yes'), where };
      if (command === 'instant-signin:release') await instantSigninRelease(m, rest[0], o, deps);
      else if (command === 'instant-signin:resolve-disputed') await instantSigninResolveDisputed(m, rest[0], args.str('as'), { ...o, supportId: args.str('support-id'), release: args.flag('release') }, deps);
      else if (command === 'instant-signin:stop-sending') await instantSigninStopSending(m, rest[0], o, deps);
      else if (command === 'instant-signin:replay') await instantSigninReplay(m, rest[0], args.str('support-id'), args.str('chain'), o, deps);
      else if (command === 'instant-signin:member-pin') await instantSigninSet(m, 'member_pin_rule', parseOnOff(args.str('set'), '--set'), { reason, yes: args.flag('yes'), where }, deps);
      else await instantSigninSet(m, 'instant_signin', command === 'instant-signin:on', { reason, yes: args.flag('yes'), where }, deps);
      return;
    }
    case 'user:list':
    case 'user:find':
    case 'retention:issuer':
    case 'support:lookup':
      return; // handled above, before the API database's commands
  }
}

run(main, USAGE);
