# Recovery playbooks

Generated from `packages/playbooks` (D126) by `corepack pnpm --filter @hana-id/playbooks gen-docs`: edit the package,
not this file (a test fails when it is stale).

Last verified: one note per branch in `docs/verified/`; `pnpm docs:verified <file>` prints the newest.

One step-by-step guide for every watchdog alert kind and for every incident the watchdog does not raise. The admin
portal's "Security & monitoring" view renders the same playbooks (`docs/batch-c-spec.md`), and every watchdog
alert names its playbook (`Playbook: <id>` in the alert text, `playbook` in `GET /status` `alert_kinds`). What each
alert kind means: `docs/operations.md` "Watchdog alerts (runbook)".

## Before you start

- Testnet only. Placeholders in angle brackets (`<env>`, `<signer>`, `<apiUrl>`, `<member>`, …) come from `envs/<env>.json`; never type a mainnet account.
- Every `scripts` command prints its plan and sends nothing without `--yes`: run it once without `--yes` and read the plan before sending.
- Owner calls (`admin <env> owner:call …`) go through the manifest's owner: a 2-of-3 council proposal when `ownerKind` is `sputnik` (dev envs: add `--approve-with <second member>` to approve it in the same command; elsewhere each member signs the printed `act_proposal` command with their Ledger), or the owner account's keychain key.
- Never print, paste or log a key, token or secret file while following a playbook (CLAUDE.md); values go through pipes and files under `.secrets/` only.
- Acknowledging a watchdog alert stops only its 15-minute re-sends, never the first alert or a check.

## Index

| Playbook | Severity | Alert kinds |
|---|---|---|
| [Forged issuer key active: contract paused](#forged-active-key) | critical | `forged_active_key` |
| [Forged pending issuer key cancelled](#forged-key-change) | critical | `forged_key_change` |
| [Pending removal of a key Google still publishes](#published-key-removal) | critical | `published_key_removal` |
| [Pending key change for an issuer the watchdog cannot check](#unverifiable-key-change) | critical | `unverifiable_key_change` |
| [First run: an active key not in Google's JWKS](#unknown-active-key-first-run) | critical | `unknown_active_key_first_run` |
| [Governance change](#governance-change) | critical | `governance_change`, `passkey_config_unavailable`, `code_hash_unread` |
| [The watchdog acted again for an open incident](#watchdog-acted-again) | critical | `automatic_action` |
| [A cancel, pause or updater-key deletion the watchdog sent failed](#protective-action-failed) | critical | `protective_action_failed` |
| [The watchdog can't act](#watchdog-cannot-act) | critical | `not_a_watchdog`, `watchdog_key_missing`, `wrong_network`, `pins_invalid` |
| [The watchdog is partly blind or mute](#watchdog-degraded) | warning | `rpc_failing`, `jwks_failing`, `heartbeat_failing`, `channel_not_configured` |
| [Google key sync stalled](#key-sync-stalled) | warning | `unexecuted_key_change`, `stale_active_key` |
| [Retired Google key proposed and cancelled](#retired-key-change) | warning | `retired_key_change` |
| [New Google key the watchdog has not seen yet](#unseen-key-change) | warning | `unseen_key_change` |
| [Active keys checked by kid only](#active-key-material-unavailable) | warning | `active_key_material_unavailable` |
| [Shared clients, sponsors or public registration changed](#config-change) | warning | `config_change` |
| [The watchdog's confirmation of a Google key failed](#confirm-failed) | warning | `confirm_failed` |
| [Key change confirmed, executed or cancelled (info)](#key-change-lifecycle) | info | `key_change_confirmed`, `key_change_executed`, `key_change_cancelled` |
| [A scheduled config change came into force (info)](#config-matured) | info | `config_matured` |
| [The signer's code hash recorded as a baseline (info)](#code-hash-baseline) | info | `code_hash_baseline` |
| [The watchdog's first run (info)](#watchdog-first-run) | info | `first_run` |
| [Relayer running out of funds (balance or a pool key's allowance)](#relayer-out-of-funds) | critical | `relayer_balance_critical`, `relayer_allowance_critical`, `relayer_pool_empty`, `relayer_balance_low`, `relayer_allowance_low` |
| [Email signer policy differs from the pins](#signer-policy-mismatch) | critical | `signer_policy_mismatch`, `signer_policy_transition` |
| [unrecorded_wallets is set outside a dev env](#unrecorded-wallets) | critical | `unrecorded_wallets` |
| [Journear's email JWKS differs from the pins](#email-jwks-mismatch) | warning | `email_jwks_mismatch` |
| [Link volume past its alarm threshold](#link-volume) | critical | `link_threshold_reached`, `link_volume_high`, `link_stats_unavailable` |
| [Exit client not pinned, or exit volume high](#exit-client-unpinned) | critical | `exit_client_unpinned`, `exit_client_missing`, `exit_volume_high` |
| [Pending email key change (info)](#self-issued-key-change) | info | `self_issued_key_change` |
| [Journear's identity JWKS publishes a key the watchdog didn't pin, or can't be judged](#identity-jwks-forged) | critical | `identity_key_unpinned`, `identity_private_key_published`, `identity_discovery_mismatch`, `identity_jwks_unreadable` |
| [A pinned identity key isn't in Journear's identity JWKS](#identity-jwks-degraded) | warning | `identity_key_missing` |
| [An issuer key on chain has an identity key's kid](#identity-key-on-chain) | critical | `identity_key_on_chain` |
| [Passport Home's daily derive budget reached 80%](#home-budget-high) | warning | — |
| [The NEAR relay's daily budget reached 80%](#near-relay-budget-high) | warning | — |
| [The NEAR relay account is running low](#near-relay-balance-low) | warning | — |
| [Gas sponsorship is paused or slow](#evm-relay-paused) | critical | — |
| [Gas sponsorship: restarted by itself after the relayer wallet was refilled](#evm-relay-auto-resumed) | info | — |
| [Gas sponsorship: the relayer wallet is running low](#evm-relay-balance-low) | warning | — |
| [Gas sponsorship: today's budget is nearly used up](#evm-relay-budget-high) | warning | — |
| [Gas sponsorship: a payment looked wrong](#evm-relay-receipt-odd) | warning | — |
| [Gas sponsorship: a billing record is late](#evm-billing-late) | warning | — |
| [Gas sponsorship: a payment slot was used by another transaction](#evm-relay-slot-taken) | critical | — |
| [NEAR relay: a billing record is late](#near-billing-late) | warning | — |
| [The usage database’s free monthly allowance is running low](#neon-compute-high) | warning | — |
| [Auto-approve found on an app that shares a wallet](#shared-wallet-policy) | critical | — |
| [A shared wallet’s mark was removed by hand](#shared-scope-unmarked) | critical | — |
| [Many look-ups of one network’s people across its apps](#link-lookup-volume) | warning | — |
| [A network’s platform key reached a limit](#platform-quota) | warning | — |
| [Many failed requests for one platform key](#platform-auth-failures) | warning | — |
| [Passport Home: a wallet’s address differs from Journear’s record](#home-address-mismatch) | critical | — |
| [Passkeys: many new passkey sign-ups for one app](#passkey-first-time-high) | warning | — |
| [Passkeys: the contract refused a sign-in the API had accepted](#passkey-verifier-mismatch) | critical | — |
| [Instant sign-in: a wallet’s record was withdrawn](#fingerprint-mismatch) | critical | — |
| [Instant sign-in: the chain already holds other bytes for a wallet](#fingerprint-conflict) | critical | — |
| [Instant sign-in: reports held](#fingerprint-withdrawals-held) | critical | — |
| [Instant sign-in: an app or a person used up the lookup budget](#lookup-budget-exhausted) | warning | — |
| [Instant sign-in: early addresses were sent to a page and then not confirmed](#early-addresses-discarded) | warning | — |
| [Instant sign-in: a wallet record Journear served doesn’t match the one on chain](#fingerprint-record-unverified) | warning | — |
| [Removing a passkey: a user says they did not ask for it](#passkey-removal-disputed) | warning (planned) | — |
| [Removing a passkey: many removals asked, or cancelled by another sign-in, across the environment](#passkey-removal-burst) | critical | — |
| [The usage report copy has not updated for 6 hours](#usage-rollup-stale) | warning | — |
| [The check before a new wallet: no answers, left off, or a wallet it never saw](#one-wallet-check) | critical | — |
| [Instant sign-in: many more wallet records written in an hour than usual](#fingerprint-write-volume) | warning | — |
| [Instant sign-in: stop sending addresses](#instant-signin-stop-sending) | critical | — |
| [Instant sign-in: after a restore of the API’s database](#instant-signin-after-restore) | critical | — |
| [Instant sign-in: the salt key leaked](#fingerprint-salt-key-leaked) | critical | — |
| [`KEYS_UPDATER_KEY` stolen (API secrets leaked)](#updater-key-stolen) | critical | — |
| [A relayer key stolen (session pool or owner pool)](#relayer-key-stolen) | warning | — |
| [`VAULT_KEK` leaked (and routine rotation)](#vault-kek-leaked) | critical | — |
| [API Worker code or Journear's Cloudflare account compromised](#api-or-cloudflare-compromised) | critical | — |
| [Vault or auth origin compromised (domain or DNS)](#hana-origin-compromised) | critical | — |
| [Watchdog down (silent, heartbeat missing)](#watchdog-down) | critical | — |
| [Watchdog compromised (its Cloudflare account, `WATCHDOG_KEY` or status token)](#watchdog-compromised) | critical | — |
| [A council member's key lost or compromised](#council-member-key) | critical | — |
| [Unexpected owner action: upgrade, owner transfer, withdrawal or another council call](#unexpected-owner-action) | critical | — |
| [Contract paused (by the watchdog or by mistake): unpausing safely](#contract-paused) | critical | — |
| [Google's JWKS unreachable, or a Google rotation stuck](#google-jwks-outage) | warning | — |
| [Google enforces COOP on its sign-in pages (the COOP canary fails)](#google-enforces-coop) | warning | — |
| [NEAR RPC outage](#near-rpc-outage) | warning | — |
| [NEAR MPC / CKD outage](#mpc-ckd-outage) | critical | — |
| [The API's D1 lost or corrupted](#d1-data-loss) | critical | — |
| [A partner's own Google client compromised](#partner-google-client-compromised) | critical | — |
| [Journear's shared Google client or its Cloud project compromised](#shared-google-client-compromised) | critical | — |
| [A user's key leaked or exposed](#user-key-leaked) | warning | — |
| [Email-login issuer key compromised (planned)](#email-issuer-key-compromised) | critical (planned) | — |
| [Identity token signing key compromised (testnet Worker-secret key)](#identity-signing-key-compromised) | critical | — |
| [Identity token KMS signer misused (planned: staging and mainnet)](#identity-kms-signer-compromised) | critical (planned) | — |
| [Gas sponsorship: a slot staff closed went through after all](#evm-relay-closed-slot-mined) | warning | — |

## Alert playbooks

<a id="forged-active-key"></a>

### Forged issuer key active: contract paused

`forged-active-key` · critical · alert kinds: `forged_active_key`

A key Google doesn't publish, or an email key that isn't pinned, is active on chain: the watchdog paused the contract and deleted every updater key (D126). Recover in a fixed order: remove the key, raise the session floor, a fresh updater key, unpause.

**Signals**

- Critical `forged_active_key` page: "Active issuer key <kid>: …; paused, N updater key(s) deleted" (an email key: "Active email issuer key <kid>: its key is not pinned; …", `details.provider: email`, `details.reason` as in [forged-key-change](#forged-key-change)).
- Every login and derive answers `503 paused`; a `governance_change` alert for `paused` follows.
- The watchdog's actions log has `pause` and `delete_updater_key` rows with transaction hashes.

**Impact**

- While the key was active, anyone holding its private key could open sessions for any user's path (and derive their keys), and post OIDC-owner tokens and client proofs for any scope.
- Paused: logins and derivation stop for every app until the unpause. Revocation, cancels, governance and views still work.
- Sessions the forged key opened derive again after an unpause, for up to 7 days once the contract is layout v6 (24 h before it; `MAX_SESSION_MS`) with any `max_uses`, unless the session floor is raised first. Keys already derived through them can't be taken back: those users' keys are exposed and must be moved (see [user-key-leaked](#user-key-leaked)).

**Steps**

1. **Stay paused and acknowledge** (who: the Tech Lead). Acknowledge the page. The watchdog paused and deleted every updater key, and pauses again (and deletes any updater key added) at every run while the key stays active. Don't unpause until the key is removed, the session floor raised and a fresh updater key installed, in that order.

   ```sh
   curl -H "authorization: Bearer $(jq -r .WATCHDOG_STATUS_TOKEN .secrets/<env>/watchdog-secrets.json)" https://<workerName>.<subdomain>.workers.dev/actions
   ```

2. **Remove the forged key** (who: council (2 of 3)). The owner removes the kid at once (`remove_issuer_key`, immediate; it also drops a pending change for that kid). For an email key use `"provider":"email"`: email logins continue on the other pinned key, if one is active.

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> owner:call remove_issuer_key --args '{"provider":"<google | email>","kid":"<kid>"}' --yes
   ```

3. **Raise the session floor past the pause** (who: council (2 of 3)). `set_sessions_valid_from_ms` to the block time (ms) of the `paused` event + 1: the `pause` row in the watchdog's `GET /actions` has its transaction hash. Every session opened before the pause is then gone (`No such session`): users log in again. It can only be raised and never past the current block time. Then `admin <env> floor:refresh` (staff): the API ends the browsers' stays unlocked from before it at once, not at its next minute's read (D1077).

   ```sh
   curl -H "authorization: Bearer $(jq -r .WATCHDOG_STATUS_TOKEN .secrets/<env>/watchdog-secrets.json)" https://<workerName>.<subdomain>.workers.dev/actions
   corepack pnpm --filter @hana-id/scripts run admin <env> owner:call set_sessions_valid_from_ms --args '{"sessions_valid_from_ms":<pause block time ms + 1>}' --yes
   corepack pnpm --filter @hana-id/scripts run admin <env> floor:refresh
   ```

4. **Install a fresh updater key** (who: council (2 of 3)). Only after the key is removed (an updater key added while the forged key is still active is deleted again by the watchdog). The Tech Lead moves the key file aside and runs `deploy-contract` (generates a new key, plans the owner's `add_updater_key` as a council proposal), then uploads it as `KEYS_UPDATER_KEY` (needs `apps/api/wrangler.jsonc` for the env).

   ```sh
   mv .secrets/<env>/keys-updater.json .secrets/<env>/keys-updater.revoked-<yyyymmdd>.json
   corepack pnpm --filter @hana-id/scripts run deploy-contract <env>
   corepack pnpm --filter @hana-id/scripts run deploy-contract <env> --yes
   corepack pnpm --dir apps/api exec wrangler secret list --name <cloudflare.workerName> >/dev/null && node -e 'process.stdout.write(require("./.secrets/<env>/keys-updater.json").private_key)' | corepack pnpm --dir apps/api exec wrangler secret put KEYS_UPDATER_KEY
   ```

5. **Unpause** (who: council (2 of 3)). At once, no delay (D82). The unpause gives every pending scope change a full `change_delay_ms` again (`changes_unlock_floor_ms`), so OIDC owners can cancel changes the forged key's tokens proposed.

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> owner:call unpause --yes
   ```

6. **Review scope changes made with forged tokens** (who: scope owners). Journear lists every `change_proposed` event since the forged key's `issuer_key_set` and tells each scope's owners; they cancel the ones they didn't make (`cancel_change`, through `POST /v1/owner-actions` or directly on chain). Journear can't cancel scope changes. Changes that already executed, and immediate actions by forged owner tokens (`remove_client`, `disable_shared_login`), are reverted by the scope's owners.

7. **Find how the key got there** (who: the Tech Lead). A delay that ran out while the watchdog was down ([watchdog-down](#watchdog-down)), an owner post ([unexpected-owner-action](#unexpected-owner-action)), or an upgrade. An email key: the council posted it and the pins didn't list it, or an upgrade's migrate installed it; if it is Journear's own key that was never pinned, fix the pins (`watchdog.pinnedIssuerKeys.email`, then redeploy the watchdog) before the unpause, or the next run pauses again. Fix that path before closing.

**Verify**

- `admin <env> governance:status`: no findings (no active Google key Google doesn't publish, not paused, the updater key tracked); the watchdog's `/status` `email` shows every active email kid pinned.
- `GET /v1/governance` shows `paused: false`; logins resume within 10 s (the API caches the pause state 10 s while paused).
- The watchdog's `forged_active_key` alert resolves at its next run and it doesn't pause again.
- `get_config().sessions_valid_from_ms` is past the pause.

**Follow-ups**

- Tell partners (their security contacts) what happened and which window their users' sessions were exposed in.
- Users who derived during the window: treat their keys as exposed ([user-key-leaked](#user-key-leaked)).
- Post-mortem: how the forged key reached the active set; record any rule change as a decision (`pnpm decision:new`).

**Refs:** [`docs/operations.md#watchdog-alerts-runbook`](operations.md#watchdog-alerts-runbook), [`docs/operations.md#pause`](operations.md#pause), [`docs/contract-interface.md#pause`](contract-interface.md#pause), [`docs/email-login-spec.md#watchdog-appswatchdog`](email-login-spec.md#watchdog-appswatchdog), D82 (`docs/decisions.md`), D126 (`docs/decisions.md`), D190 (`docs/decisions.md`) · **See also:** [contract-paused](#contract-paused), [updater-key-stolen](#updater-key-stolen), [watchdog-down](#watchdog-down), [unexpected-owner-action](#unexpected-owner-action), [user-key-leaked](#user-key-leaked), [email-issuer-key-compromised](#email-issuer-key-compromised)

<a id="forged-key-change"></a>

### Forged pending issuer key cancelled

`forged-key-change` · critical · alert kinds: `forged_key_change`

A pending issuer key Google doesn't publish (or with other key material), an email key that isn't pinned for its signer, or a non-Google key the updater proposed: the watchdog cancelled it and, when the updater proposed it, deleted every updater key. A key Google published with the same material in the last 24 h is a [retired-key-change](#retired-key-change) instead (D153); an updater Add of a kid the watchdog never saw listed waits until its deadline first, as an [unseen-key-change](#unseen-key-change) (D432): `details.new_kid_deadline_ms` says it was judged then.

**Signals**

- Critical `forged_key_change` page (paging app, Slack, email), re-sent every 15 min until acknowledged. The title and `details.outcome` say what happened: `cancelled`, `gone` (someone else cancelled it first), `executed` (it took effect before the cancel), `unknown`, `failed` or `not_sent`.
- `details.by` is the proposer: the signer account means `KEYS_UPDATER_KEY`; the owner means the council. `reason: updater_other_provider`: the updater proposed a key for a provider other than Google (it only serves Google).
- `provider: email` (only the owner can post email keys, so the council proposed it): `reason` is `not_pinned` (its thumbprint isn't in `watchdog.pinnedIssuerKeys.email`; `details.pinned: false` means nothing is pinned at all), `pins_unreadable` (the pins themselves are broken: a `pins_invalid` page names it, see [watchdog-cannot-act](#watchdog-cannot-act)), `bad_material` (on-chain `n`/`e` that can't be hashed), `other_signer` (pinned for another signer), `kid_not_thumbprint` or `no_signer` (the email issuer isn't self-issued). `details.thumbprint` is the key's RFC 7638 thumbprint.
- The API cron logs `jwks_sync_note` `unpublished_change` / `pending_mismatch` (error) while it is pending, then `issuer_key_change_cancelled`, and `jwks_tx` `send_failed` once its updater key is gone.

**Impact**

- Whoever proposed it holds a key that can propose issuer keys. Had the forged key gone live, its holder could mint Google tokens for any `sub` and derive any user's key in any scope.
- With the updater keys deleted the API cron can't propose or execute Google's rotations: Google's next kid waits until a fresh updater key is in (logins signed with it get `503 issuer_key_pending`).

**Steps**

1. **Read what happened** (who: the Tech Lead). Acknowledge the page (it stops only the re-sends). Read `details.outcome` and `details.by` in the watchdog's alert history. `executed`: the key is active and the same run paused the contract: go to [forged-active-key](#forged-active-key) now. `failed`, `not_sent` or `unknown`: the change may still be pending: step 2 at once.

   ```sh
   curl -H "authorization: Bearer $(jq -r .WATCHDOG_STATUS_TOKEN .secrets/<env>/watchdog-secrets.json)" 'https://<workerName>.<subdomain>.workers.dev/alerts?severity=critical'
   curl -H "authorization: Bearer $(jq -r .WATCHDOG_STATUS_TOKEN .secrets/<env>/watchdog-secrets.json)" https://<workerName>.<subdomain>.workers.dev/actions
   ```

2. **Cancel the change if it is still pending** (who: council (2 of 3)). If `keyChanges` still lists it, the owner cancels it before its `executableAtMs` (the watchdog normally has; the owner may cancel any pending key change).

   ```sh
   curl -s <apiUrl>/v1/governance | jq '{paused, keyChanges, issuers, updater}'
   corepack pnpm --filter @hana-id/scripts run admin <env> owner:call cancel_issuer_key_change --args '{"id":<id>}' --yes
   ```

3. **Delete the updater keys if the watchdog didn't** (who: council (2 of 3)). When the signer account proposed it, every key in `updater_keys` must go (the watchdog deletes them itself; `protective_action_failed` says when it could not). `governance:status` lists the signer keys.

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> governance:status
   corepack pnpm --filter @hana-id/scripts run admin <env> owner:call delete_updater_key --args '{"public_key":"<ed25519:…>"}' --yes
   ```

4. **Find the leak** (who: the Tech Lead). Signer account as proposer: `KEYS_UPDATER_KEY` is stolen. It lives in the API Worker's secrets and `.secrets/<env>/keys-updater.json`: follow [updater-key-stolen](#updater-key-stolen) (and [api-or-cloudflare-compromised](#api-or-cloudflare-compromised) if the Worker or the Cloudflare account is how it leaked). Owner as proposer: the proposal needed two council votes: follow [unexpected-owner-action](#unexpected-owner-action).

5. **An email key that should have been pinned** (who: the Tech Lead). If the council meant to post a new email key (a rotation, or the first keys of batch 6), the pins were not updated first: the watchdog's pins come from its own manifest, never from chain or Journear's JWKS. Check the thumbprint against the key the issuer was given (`details.thumbprint`), add it under its signer in `watchdog.pinnedIssuerKeys.email`, regenerate and redeploy the watchdog, then the council posts the key again (it waits `governance_delay_ms`). Never pin a thumbprint you can't trace to Journear's own key.

   ```sh
   corepack pnpm --filter @hana-id/watchdog gen <env>
   corepack pnpm --filter @hana-id/watchdog run deploy
   ```

6. **Install a fresh updater key** (who: council (2 of 3)). The Tech Lead moves the old key file aside (never re-add a key that may be compromised) and runs `deploy-contract`, which generates a new key into `.secrets/<env>/keys-updater.json` and plans the owner's `add_updater_key` (a council proposal; dev envs add `--approve-with <member>`). Then the Tech Lead uploads it as `KEYS_UPDATER_KEY` from the repo root (needs `apps/api/wrangler.jsonc` for the env: `gen <env>`; the documented pipe can print a key fragment on a malformed file, security sweep OPER-5: check the file first).

   ```sh
   mv .secrets/<env>/keys-updater.json .secrets/<env>/keys-updater.revoked-<yyyymmdd>.json
   corepack pnpm --filter @hana-id/scripts run deploy-contract <env>
   corepack pnpm --filter @hana-id/scripts run deploy-contract <env> --yes
   corepack pnpm --dir apps/api exec wrangler secret list --name <cloudflare.workerName> >/dev/null && node -e 'process.stdout.write(require("./.secrets/<env>/keys-updater.json").private_key)' | corepack pnpm --dir apps/api exec wrangler secret put KEYS_UPDATER_KEY
   ```

7. **Re-sync Google's keys** (who: the API cron). The 15-min cron proposes Google kids that are neither active nor pending again (a proposal of ours that was cancelled is held 1 h). To sync at once the Tech Lead runs `post-google-keys` (it signs with the updater key only).

   ```sh
   corepack pnpm --filter @hana-id/scripts run post-google-keys <env> --dry-run
   corepack pnpm --filter @hana-id/scripts run post-google-keys <env>
   ```

**Verify**

- `admin <env> governance:status` shows no findings: no pending Google Add that Google's JWKS doesn't publish, exactly the tracked updater key(s) with the updater methods.
- `GET /v1/governance` `.updater` shows a clean last cron run, and Google's next rotation is confirmed by the watchdog (`key_change_confirmed`).
- The watchdog's `/status` has no open `forged_key_change` for this change.

**Follow-ups**

- Write down how the key leaked and what closed the hole; a decision (`pnpm decision:new`) if a rule changed.
- Keep the old key file (`keys-updater.revoked-<date>.json`) only until its deletion on chain is confirmed, then delete it.

**Refs:** [`docs/operations.md#watchdog-alerts-runbook`](operations.md#watchdog-alerts-runbook), [`docs/operations.md#keys-updater-key`](operations.md#keys-updater-key), [`apps/watchdog/README.md#what-a-run-does-every-5-min`](../apps/watchdog/README.md#what-a-run-does-every-5-min), D82 (`docs/decisions.md`), D126 (`docs/decisions.md`) · **See also:** [forged-active-key](#forged-active-key), [updater-key-stolen](#updater-key-stolen), [unexpected-owner-action](#unexpected-owner-action)

<a id="published-key-removal"></a>

### Pending removal of a key Google still publishes

`published-key-removal` · critical · alert kinds: `published_key_removal`

Someone proposed removing an issuer kid Google still publishes. The watchdog only alerts (D82): the owner decides and cancels.

**Signals**

- Critical `published_key_removal` page: "Pending removal of <kid>, which Google still publishes".
- The API cron logs `jwks_sync_note` `removal_of_published_kid`.

**Impact**

- If it executes, logins with tokens signed by that kid fail until the updater re-proposes it and it waits out the issuer-key delay. It can never remove the last key.
- A removal the updater (the signer account) proposed means `KEYS_UPDATER_KEY` is stolen (the API cron only proposes removals of kids missing from every fetch of Google's JWKS for ≥ 24 h that signed no token in the last 24 h, D422).

**Steps**

1. **Check who proposed it and whether it is intended** (who: the Tech Lead). Read `details.by` and the change id. Check Google's JWKS still lists the kid (`keyChanges` shows the verdict). An intended removal is rare: ask the council.

   ```sh
   curl -s <apiUrl>/v1/governance | jq '{paused, keyChanges, issuers, updater}'
   corepack pnpm --filter @hana-id/scripts run admin <env> owner:proposals
   ```

2. **Cancel it** (who: council (2 of 3)). Unless intended, the owner cancels it before its `executableAtMs`.

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> owner:call cancel_issuer_key_change --args '{"id":<id>}' --yes
   ```

3. **Treat the proposer as compromised** (who: the Tech Lead). Signer account as proposer: follow [updater-key-stolen](#updater-key-stolen) (the watchdog doesn't delete updater keys for a removal). Owner as proposer: [unexpected-owner-action](#unexpected-owner-action).

**Verify**

- The change is gone from `keyChanges`; the watchdog resolves the alert at its next run.
- `admin <env> governance:status`: no findings.

**Follow-ups**

- If it executed anyway: re-propose the kid (`post-google-keys <env>`) and expect `issuer_key_pending` for that kid until it is active again.

**Refs:** [`docs/operations.md#watchdog-alerts-runbook`](operations.md#watchdog-alerts-runbook), [`docs/operations.md#google-signing-keys-jwks`](operations.md#google-signing-keys-jwks), D82 (`docs/decisions.md`) · **See also:** [updater-key-stolen](#updater-key-stolen), [unexpected-owner-action](#unexpected-owner-action)

<a id="unverifiable-key-change"></a>

### Pending key change for an issuer the watchdog cannot check

`unverifiable-key-change` · critical · alert kinds: `unverifiable_key_change`

The owner proposed a key change for an issuer other than Google and email: the watchdog has neither a JWKS nor pins for it and only alerts.

**Signals**

- Critical `unverifiable_key_change` page: "Pending <op> of <provider> key <kid>: no JWKS known for <provider> (alert only)".

**Impact**

- A key for another issuer, once active, lets its holder mint that issuer's tokens: every scope with a client of that issuer is exposed. Only the owner can propose one (an updater proposal for another provider is a `forged_key_change`), so it needed two council votes.

**Steps**

1. **Check it with the whole council** (who: the Tech Lead). Ask every council member whether they proposed it; compare the key with the issuer's published keys by hand.

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> owner:proposals
   curl -s <apiUrl>/v1/governance | jq '{paused, keyChanges, issuers, updater}'
   ```

2. **Cancel anything unexpected** (who: council (2 of 3)). Before its executable time.

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> owner:call cancel_issuer_key_change --args '{"id":<id>}' --yes
   ```

3. **If nobody proposed it** (who: the Tech Lead). Two council keys were used: follow [unexpected-owner-action](#unexpected-owner-action).

**Verify**

- The change is gone from `keyChanges` (or verified and intended); the alert resolves at the next run.

**Follow-ups**

- Email keys are judged against the pins instead ([forged-key-change](#forged-key-change), [self-issued-key-change](#self-issued-key-change)). Another new issuer added on purpose needs its own watchdog rules first.

**Refs:** [`docs/operations.md#watchdog-alerts-runbook`](operations.md#watchdog-alerts-runbook), D82 (`docs/decisions.md`) · **See also:** [unexpected-owner-action](#unexpected-owner-action), [email-issuer-key-compromised](#email-issuer-key-compromised)

<a id="unknown-active-key-first-run"></a>

### First run: an active key not in Google's JWKS

`unknown-active-key-first-run` · critical · alert kinds: `unknown_active_key_first_run`

At its first run (empty D1) the watchdog found an active kid that Google doesn't publish today, or with other key material. It records it and doesn't pause.

**Signals**

- Critical `unknown_active_key_first_run` page, right after a watchdog deploy (or after its D1 was emptied).
- `details.reason`: `not_in_jwks` (often an old kid Google dropped) or `other_key_material`.

**Impact**

- `not_in_jwks`: usually harmless history, but the watchdog can't tell a dropped Google kid from a forged one. `other_key_material`: a present forgery: the next run pauses unless the owner removes it.

**Steps**

1. **Check the kid against Google's history** (who: the Tech Lead). Compare the kid and its `n`/`e` with what the API recorded (`admin <env> issuer-keys:lead-times --remote` lists every kid it has seen) and with Google's JWKS.

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> issuer-keys:lead-times --remote
   curl -s <apiUrl>/v1/governance | jq '{paused, keyChanges, issuers, updater}'
   ```

2. **Remove it if it isn't Google's** (who: council (2 of 3)). Immediate. Check `issuers` first: the owner may remove an issuer's last key (that stops every login, DoS only).

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> owner:call remove_issuer_key --args '{"provider":"google","kid":"<kid>"}' --yes
   ```

3. **A forgery: treat it as an active forged key** (who: the Tech Lead). With other key material, or if it was never Google's: follow [forged-active-key](#forged-active-key) from its step 2 (the session floor) as well, since sessions it opened may still derive.

4. **An unexpected first run** (who: the Tech Lead). A first run on a watchdog that ran before means its D1 was emptied or replaced: follow [watchdog-compromised](#watchdog-compromised).

**Verify**

- `admin <env> governance:status`: no active Google key that Google's JWKS doesn't publish.
- The next watchdog runs raise no `forged_active_key`.

**Refs:** [`docs/operations.md#watchdog-alerts-runbook`](operations.md#watchdog-alerts-runbook), [`docs/operations.md#setting-it-up-once-per-env`](operations.md#setting-it-up-once-per-env), [`apps/watchdog/README.md#what-a-run-does-every-5-min`](../apps/watchdog/README.md#what-a-run-does-every-5-min) · **See also:** [forged-active-key](#forged-active-key), [watchdog-first-run](#watchdog-first-run), [watchdog-compromised](#watchdog-compromised)

<a id="governance-change"></a>

### Governance change

`governance-change` · critical · alert kinds: `governance_change`, `passkey_config_unavailable`, `code_hash_unread`

An upgrade, owner transfer, withdrawal, watchdog, updater-key, delay (the passkey removal wait included) or console-audience change, a passkey address added or dropped, a pause or unpause, a raised session floor, new code on the signer, the owner DAO's code or policy, or the owner's immediate issuer actions. Alert only: confirm the council meant it.

**Signals**

- Critical `governance_change` page with one line per change (`field: before -> after`, lists as removed / added).
- Fields: `pending_upgrade`, `owner`, `pending_owner`, `pending_withdrawal`, `watchdogs`, `updater_keys`, `pending_updater_keys`, the delays, `console_audiences`, `paused`, `unpaused_at_ms`, `sessions_valid_from_ms`, `owner_code_hash`, `owner_policy`, `issuer`, `issuer_keys`, `email_issuer`, `email_issuer_keys`, `email_signer_policy`, `unrecorded_wallets`, `exit_clients`, `pending_exit_clients`, `retire_delay_ms`, `pending_retire_delay`, `passkey_origins`, `pending_passkey_origins`, `mpc`, `ckd_domain_id`, `state_version`, `code_hash`.
- `code_hash`: the signer's code hash differs from the last run's. Normally the run after an executed upgrade; on a dev env whose `governance_delay_ms` is under 5 min it can be the first sign of the upgrade (its `pending_upgrade` came and went between two runs). With no council upgrade at all it was a `DeployContract` signed with the signer's full-access key (sandbox-dev only). `details.views: "unread"`: the hash was read but the views failed (new code that broke one), so nothing else was diffed this run. Not seen: code swapped and swapped back between two runs, or an RPC that keeps answering the old hash.
- Critical `passkey_config_unavailable:<reason>`: `get_passkey_config` failed (`read_failed`), answered in another shape (`malformed`) or is missing on a contract whose `state_version` is 6 or more (`missing`). The passkey addresses are not diffed until a good read, which is then judged against the last good one.
- Critical `code_hash_unread`: the signer's code hash (`view_account`) failed while its views read. Every protective step still ran on the views; only the code was not checked. The last stored hash is kept, so the next run that reads it compares with it (and pages `code_hash` if the code changed meanwhile).

**Impact**

- Every owner action on `hana-signer` needs two council votes, so an unexpected one means two council keys acted. Upgrades, owner transfers and withdrawals wait `governance_delay_ms` (72 h on mainnet): that is the window to cancel and to warn partners.
- A changed `mpc` or `ckd_domain_id` (only possible through an upgrade) changes every user's address.
- A shorter passkey removal wait (`retire_delay_ms`, or a decrease waiting in `pending_retire_delay`) gives a stolen backup less time to be noticed before it removes a user's passkey; a new passkey address (`pending_passkey_origins`) widens where existing passkeys can be asked to sign.

**Steps**

1. **Match each line with a council action** (who: the Tech Lead). Find the council proposal that made it (`owner:proposals`, its votes) and ask the members who voted. Expected changes (a drill, a member change, a planned upgrade): acknowledge. A `paused` change: follow [contract-paused](#contract-paused). An `owner_policy` change during a planned member change: [council-member-key](#council-member-key).

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> owner:proposals
   corepack pnpm --filter @hana-id/scripts run admin <env> governance:status
   ```

2. **Undo what nobody meant** (who: council (2 of 3)). `cancel_upgrade`, `cancel_owner_proposal`, `cancel_withdrawal`, a delay change back (increases apply at once), `remove_watchdog` / `add_watchdog`, `delete_updater_key`. Nobody but the owner can cancel an upgrade (D84). Then follow [unexpected-owner-action](#unexpected-owner-action): treat the council as compromised.

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> owner:call cancel_upgrade --yes
   corepack pnpm --filter @hana-id/scripts run admin <env> owner:call cancel_owner_proposal --yes
   corepack pnpm --filter @hana-id/scripts run admin <env> owner:call cancel_withdrawal --yes
   ```

3. **A lowered passkey removal wait or a new passkey address** (who: council (2 of 3)). Unless the council meant it: `set_retire_delay_ms` back up (an increase applies at once and clears the waiting decrease; never below `change_delay_ms`), and drop an address nobody planned (a drop is immediate; a pending addition dropped never comes into force). Then follow [unexpected-owner-action](#unexpected-owner-action).

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> owner:call set_retire_delay_ms --args '{"retire_delay_ms":604800000}' --yes
   corepack pnpm --filter @hana-id/scripts run admin <env> passkey:origins --remove "<rp_id> <origin>" --yes
   ```

4. **The passkey addresses could not be read** (who: the Tech Lead). `passkey_config_unavailable`: read `get_passkey_config` yourself (`governance:status`, or a view call) and check the addresses against the council's proposals while the watchdog can't. `read_failed` that persists: the RPC (`rpc_failing` follows). `malformed` or `missing`: an upgrade changed the view, so match `pending_upgrade` / `state_version` with a council proposal ([unexpected-owner-action](#unexpected-owner-action) if none) and update the watchdog for the new view.

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> governance:status
   corepack pnpm --filter @hana-id/scripts run admin <env> owner:proposals
   ```

5. **New code on the signer** (who: the Tech Lead). `code_hash` changed: match `after` with the hash of the upgrade the council executed (`upgrade_executed` / `state_migrated` in the signer's receipts, `contract:verify`). No executed council upgrade with that hash: someone deployed with a key on the signer account (sandbox-dev keeps a full-access key): treat that key as compromised and follow [unexpected-owner-action](#unexpected-owner-action). With `details.views: "unread"` the new code broke a view: until the views read again the watchdog takes no protective action (no cancel, confirm or pause) and diffs nothing, so treat it as urgent and read the key queue and governance by hand (`admin <env> governance:status`) until it reports a full run again. `code_hash_unread`: read the signer's `view_account` code hash yourself (`governance:status`, `contract:verify`) and match it as above; one that persists while other reads work is the RPC failing (or lying about) that one read, so check the watchdog's RPC.

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> owner:proposals
   corepack pnpm --filter @hana-id/scripts run admin <env> governance:status
   ```

6. **A removed Google kid Google still publishes** (who: the Tech Lead). `issuer_keys` lost a kid without a queued removal (`remove_issuer_key`): logins signed with it break until the updater re-proposes it and it waits the issuer-key delay.

   ```sh
   corepack pnpm --filter @hana-id/scripts run post-google-keys <env> --dry-run
   corepack pnpm --filter @hana-id/scripts run post-google-keys <env>
   ```

7. **A DAO policy that is no longer 2 of 3** (who: the Tech Lead). `owner_policy` or `owner_code_hash` changed: `deploy-contract` now blocks on every run and `governance:status` reports it. Unless it was a planned member change, the council itself was reshaped: follow [unexpected-owner-action](#unexpected-owner-action).

   ```sh
   corepack pnpm --filter @hana-id/scripts run deploy-contract <env>
   corepack pnpm --filter @hana-id/scripts run admin <env> governance:status
   ```

**Verify**

- `admin <env> governance:status`: no findings, nothing pending that nobody proposed.
- Every line of the alert is matched to a council proposal or reverted.

**Follow-ups**

- Upgrades on mainnet: the reproducible build hash, commit and command are published before the proposal (D86): check the pending hash against it.

**Refs:** [`docs/operations.md#watchdog-alerts-runbook`](operations.md#watchdog-alerts-runbook), [`docs/operations.md#owner-actions-through-the-council`](operations.md#owner-actions-through-the-council), [`docs/contract-interface.md#monitoring-hand-off-batch-c-admin-portal`](contract-interface.md#monitoring-hand-off-batch-c-admin-portal), D84 (`docs/decisions.md`), D85 (`docs/decisions.md`), D86 (`docs/decisions.md`) · **See also:** [unexpected-owner-action](#unexpected-owner-action), [contract-paused](#contract-paused), [council-member-key](#council-member-key)

<a id="watchdog-acted-again"></a>

### The watchdog acted again for an open incident

`watchdog-acted-again` · critical · alert kinds: `automatic_action`

The watchdog repeated a protective action for an incident it already alerted: the incident is not over.

**Signals**

- Critical `automatic_action` page: "Paused again: active key <kid>", "Automatic action for active key <kid>: delete_updater_key", or "Automatic action for forged change <id>: …".

**Impact**

- A forged key is still active (the contract was unpaused, or a new updater key was added, before the key was removed), or the same forged change is still being acted on.

**Steps**

1. **Find the incident** (who: the Tech Lead). The title names the kid or change. Open the original `forged_active_key` or `forged_key_change` alert and its actions.

   ```sh
   curl -H "authorization: Bearer $(jq -r .WATCHDOG_STATUS_TOKEN .secrets/<env>/watchdog-secrets.json)" 'https://<workerName>.<subdomain>.workers.dev/alerts?severity=critical'
   curl -H "authorization: Bearer $(jq -r .WATCHDOG_STATUS_TOKEN .secrets/<env>/watchdog-secrets.json)" https://<workerName>.<subdomain>.workers.dev/actions
   ```

2. **Recover in order** (who: council (2 of 3)). Active key: follow [forged-active-key](#forged-active-key) in its order (remove the key, raise the session floor, a fresh updater key, unpause). Unpausing or adding an updater key first only makes the watchdog undo it.

**Verify**

- No new `automatic_action` at the next runs; the original alert resolves.

**Refs:** [`docs/operations.md#watchdog-alerts-runbook`](operations.md#watchdog-alerts-runbook), D126 (`docs/decisions.md`) · **See also:** [forged-active-key](#forged-active-key), [forged-key-change](#forged-key-change)

<a id="protective-action-failed"></a>

### A cancel, pause or updater-key deletion the watchdog sent failed

`protective-action-failed` · critical · alert kinds: `protective_action_failed`

The watchdog tried to protect the contract and the transaction failed, or a forged change it tried to cancel had already executed.

**Signals**

- Critical `protective_action_failed` page: "Deleting updater key <pk> failed", "Pausing for active key <kid> failed", or a cancel outcome (`executed`, `unknown`, `failed`).
- The watchdog's actions log has the failed row with its error.

**Impact**

- The forged key change may still execute, the forged active key may still be live, or a stolen updater key may still be installed: the protection the watchdog exists for is missing.

**Steps**

1. **Do it through the owner at once** (who: council (2 of 3)). Whichever failed: cancel the change, pause, delete the updater key. `executed`: the key is active: follow [forged-active-key](#forged-active-key) (the same run should have paused; pause by hand if not).

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> owner:call cancel_issuer_key_change --args '{"id":<id>}' --yes
   corepack pnpm --filter @hana-id/scripts run admin <env> owner:call pause --yes
   corepack pnpm --filter @hana-id/scripts run admin <env> owner:call delete_updater_key --args '{"public_key":"<ed25519:…>"}' --yes
   ```

2. **Fix the watchdog's ability to act** (who: the Tech Lead). Read the error in `GET /actions`. Usual causes: `WATCHDOG_KEY`'s 1 NEAR allowance is spent, the RPC failed, the account is no longer a watchdog. Follow [watchdog-cannot-act](#watchdog-cannot-act).

   ```sh
   curl -H "authorization: Bearer $(jq -r .WATCHDOG_STATUS_TOKEN .secrets/<env>/watchdog-secrets.json)" https://<workerName>.<subdomain>.workers.dev/actions
   curl -H "authorization: Bearer $(jq -r .WATCHDOG_STATUS_TOKEN .secrets/<env>/watchdog-secrets.json)" https://<workerName>.<subdomain>.workers.dev/status
   ```

**Verify**

- `admin <env> governance:status`: the change gone, the contract paused if a forged key is active, no untracked signer keys.
- The alert resolves at the next run.

**Refs:** [`docs/operations.md#watchdog-alerts-runbook`](operations.md#watchdog-alerts-runbook), [`apps/watchdog/README.md#what-a-run-does-every-5-min`](../apps/watchdog/README.md#what-a-run-does-every-5-min) · **See also:** [forged-active-key](#forged-active-key), [forged-key-change](#forged-key-change), [watchdog-cannot-act](#watchdog-cannot-act)

<a id="watchdog-cannot-act"></a>

### The watchdog can't act

`watchdog-cannot-act` · critical · alert kinds: `not_a_watchdog`, `watchdog_key_missing`, `wrong_network`, `pins_invalid`

Its account isn't a contract watchdog, its key is missing or malformed, or its RPC is on another chain: it can alert at most, never cancel or pause. Or its email pins are unreadable: it then cancels or pauses on every email key (fail closed).

**Signals**

- Critical `not_a_watchdog`, `watchdog_key_missing`, `wrong_network` or `pins_invalid` (condition alerts: open until a run no longer sees them).
- `/status` `last_run.checks`: `watchdog_role` or `config` not ok. With `pins_invalid`, email key alerts carry `reason: pins_unreadable`.

**Impact**

- Until fixed nothing cancels a forged pending key or pauses on a forged active one; with `wrong_network` nothing is sent at all. Google's rotations also wait their full delay (no confirmations).

**Steps**

1. **Watch the queue by hand meanwhile** (who: the Tech Lead). Check pending key changes at least hourly; any pending Add Google doesn't publish (`jwks: absent` / `mismatch`): the council cancels it.

   ```sh
   curl -s <apiUrl>/v1/governance | jq '{paused, keyChanges, issuers, updater}'
   corepack pnpm --filter @hana-id/scripts run admin <env> owner:call cancel_issuer_key_change --args '{"id":<id>}' --yes
   ```

2. **`not_a_watchdog`: add it again** (who: council (2 of 3)). `deploy-contract` plans `add_watchdog` for every manifest `watchdogs` account that exists (a council proposal). Cancel and pause powers start at once, confirm power after `governance_delay_ms`. A removal nobody planned also raised a `governance_change`: follow [unexpected-owner-action](#unexpected-owner-action).

   ```sh
   corepack pnpm --filter @hana-id/scripts run deploy-contract <env>
   corepack pnpm --filter @hana-id/scripts run deploy-contract <env> --yes
   ```

3. **`watchdog_key_missing`: restore the key** (who: the Tech Lead). `secrets <env> check` names what is missing. If `WATCHDOG_KEY` is in the file, upload the file again; if it was lost, `init` creates a new one and prints the near CLI command that adds it to `watchdog.account` (run it), then upload. Delete a lost key on chain once the new one works.

   ```sh
   corepack pnpm --filter @hana-id/watchdog secrets <env> check
   corepack pnpm --filter @hana-id/watchdog secrets <env> init
   corepack pnpm --dir apps/watchdog exec wrangler secret list --name <watchdog.cloudflare.workerName> >/dev/null && corepack pnpm --dir apps/watchdog exec wrangler secret bulk ../../.secrets/<env>/watchdog-secrets.json
   ```

4. **`wrong_network`: fix the RPC** (who: the Tech Lead). The manifest `rpc` (or `rpcFallback`) answers another `chain_id`. Fix `envs/<env>.json` (code-owner review), regenerate the watchdog config and redeploy it, logged in to the watchdog's Cloudflare account.

   ```sh
   corepack pnpm --filter @hana-id/watchdog gen <env>
   corepack pnpm --filter @hana-id/watchdog run deploy
   ```

5. **`pins_invalid`: regenerate the pins** (who: the Tech Lead). `EMAIL_PINS` doesn't parse, so no email key counts as pinned: pending email keys are cancelled and an active one pauses (D190). `gen` writes it from `watchdog.pinnedIssuerKeys.email`, which the schema validates: a broken value was set by hand or by a broken deploy. Regenerate and redeploy; if the watchdog paused on Journear's own keys meanwhile, the council unpauses once the next run is clean, and re-posts any email key it cancelled.

   ```sh
   corepack pnpm --filter @hana-id/watchdog gen <env>
   corepack pnpm --filter @hana-id/watchdog run deploy
   curl -H "authorization: Bearer $(jq -r .WATCHDOG_STATUS_TOKEN .secrets/<env>/watchdog-secrets.json)" https://<workerName>.<subdomain>.workers.dev/status
   ```

**Verify**

- `/status` `last_run.outcome: "ok"` with every check ok; the condition alert resolves.

**Refs:** [`docs/operations.md#watchdog-alerts-runbook`](operations.md#watchdog-alerts-runbook), [`docs/operations.md#setting-it-up-once-per-env`](operations.md#setting-it-up-once-per-env), [`docs/contract-interface.md#watchdogs`](contract-interface.md#watchdogs) · **See also:** [watchdog-down](#watchdog-down), [watchdog-compromised](#watchdog-compromised), [protective-action-failed](#protective-action-failed)

<a id="watchdog-degraded"></a>

### The watchdog is partly blind or mute

`watchdog-degraded` · warning · alert kinds: `rpc_failing`, `jwks_failing`, `heartbeat_failing`, `channel_not_configured`

Chain reads or Google's JWKS fetch failed 3 runs in a row, the dead-man's switch ping fails, or an alert channel has no credentials.

**Signals**

- Warning `rpc_failing`, `jwks_failing`, `heartbeat_failing` or `channel_not_configured` (Slack and email).
- sandbox-dev reports `channel_not_configured` on every run until its channels and the heartbeat are set (`docs/operations.md` "Watchdog service").

**Impact**

- `rpc_failing`: no checks or actions while it lasts. `jwks_failing`: no confirmations (rotations wait their full delay) and no forgery verdicts (a missing kid needs two successful fetches). `heartbeat_failing`: the dead-man's switch will page as if the watchdog were dead. `channel_not_configured`: one alert path fewer (D85 relies on three).

**Steps**

1. **RPC** (who: the Tech Lead). Both `rpc` and `rpcFallback` failed. A provider outage: follow [near-rpc-outage](#near-rpc-outage) (the watchdog reads its RPC from the manifest: `gen` and redeploy after a change).

   ```sh
   curl -H "authorization: Bearer $(jq -r .WATCHDOG_STATUS_TOKEN .secrets/<env>/watchdog-secrets.json)" https://<workerName>.<subdomain>.workers.dev/status
   ```

2. **Google's JWKS** (who: the Tech Lead). A Google-side outage or a network block on the watchdog: follow [google-jwks-outage](#google-jwks-outage).

3. **Heartbeat or a channel** (who: the Tech Lead). `secrets <env> check` names the missing credentials; paste them into `.secrets/<env>/watchdog-secrets.json` (never print them) and upload the file. A heartbeat provider outage needs nothing here.

   ```sh
   corepack pnpm --filter @hana-id/watchdog secrets <env> check
   corepack pnpm --dir apps/watchdog exec wrangler secret list --name <watchdog.cloudflare.workerName> >/dev/null && corepack pnpm --dir apps/watchdog exec wrangler secret bulk ../../.secrets/<env>/watchdog-secrets.json
   ```

**Verify**

- The condition alert resolves at the next run; `/status` shows every channel `configured` and `heartbeat.ok`.

**Follow-ups**

- A dead watchdog is caught by the dead-man's switch, not by these alerts: see [watchdog-down](#watchdog-down).

**Refs:** [`docs/operations.md#watchdog-alerts-runbook`](operations.md#watchdog-alerts-runbook), [`apps/watchdog/README.md#alerts-d85`](../apps/watchdog/README.md#alerts-d85) · **See also:** [near-rpc-outage](#near-rpc-outage), [google-jwks-outage](#google-jwks-outage), [watchdog-down](#watchdog-down)

<a id="key-sync-stalled"></a>

### Google key sync stalled

`key-sync-stalled` · warning · alert kinds: `unexecuted_key_change`, `stale_active_key`

A matured key change nobody executed for over 1 h, or an active kid Google dropped more than 27 h ago that nobody proposed to remove (the cron removes after 24 h missing, D422).

**Signals**

- Warning `unexecuted_key_change` or `stale_active_key`.
- API cron logs: `jwks_sync_skipped`, `jwks_tx` `send_failed`, `jwks_sync_note` `last_key_kept` / `queue_full`.

**Impact**

- Google's new key isn't active (its tokens get `503 issuer_key_pending`), or a key Google retired stays active longer than needed.

**Steps**

1. **Check the API cron** (who: the Tech Lead). It executes due changes and proposes removals every 15 min. A missing or deleted `KEYS_UPDATER_KEY` stops it (`jwks_sync_skipped`, `send_failed`): see the Keys-updater key runbook.

   ```sh
   curl -s <apiUrl>/v1/governance | jq '.updater'
   corepack pnpm --dir apps/api exec wrangler tail <cloudflare.workerName> --status error
   ```

2. **Execute the due change now** (who: anyone). Any funded account may execute a matured change (the contract checks the delay); `post-google-keys --execute` does it with the updater key, additions first, and never executes a change Google disagrees with.

   ```sh
   near contract call-function as-transaction <signer> execute_issuer_key_change json-args '{"id":<id>}' prepaid-gas '30 Tgas' attached-deposit '0 NEAR' sign-as <any funded account> network-config testnet sign-with-legacy-keychain send
   corepack pnpm --filter @hana-id/scripts run post-google-keys <env> --execute
   ```

3. **Propose the stale removal** (who: the API cron). The cron proposes removing a kid missing from every fetch for ≥ 24 h (never one that signed a token in the last 24 h, never the last key; D422); the Tech Lead can run the same sync at once.

   ```sh
   corepack pnpm --filter @hana-id/scripts run post-google-keys <env>
   ```

**Verify**

- `keyChanges` empty or not yet due; `issuers` matches Google's JWKS; the warning resolves.

**Refs:** [`docs/operations.md#google-signing-keys-jwks`](operations.md#google-signing-keys-jwks), [`docs/operations.md#common-failures`](operations.md#common-failures) · **See also:** [google-jwks-outage](#google-jwks-outage), [updater-key-stolen](#updater-key-stolen)

<a id="retired-key-change"></a>

### Retired Google key proposed and cancelled

`retired-key-change` · warning · alert kinds: `retired_key_change`

The updater proposed a key Google stopped publishing but did publish, with the same key material, within the last 24 h, and it is provably retired: known for over 7 days, unlisted for over 6 h, missed by 3+ fetches in a row over 30+ min (D153, D422). The API cron's fetch raced Google's retirement of the kid. The watchdog cancelled it and kept the updater keys. A kid that doesn't meet all three (a new key mid-rollout) is left pending, not cancelled.

**Signals**

- Warning `retired_key_change` (Slack, email): "Retired Google key <kid> proposed (change <id>): Google stopped publishing it after <time>; cancelled, updater key kept".
- `details.last_seen_jwks_at` is the watchdog's last fetch that listed the kid; `details.outcome` is `cancelled`, `gone`, `failed` (retried next run) or `not_sent`.

**Impact**

- None for logins: the key was Google's own, and the kid is retired. The API cron holds a re-proposal of a cancelled kid for 1 h and proposes only kids Google lists.

**Steps**

1. **Check it was a retirement** (who: the Tech Lead). Google's JWKS no longer lists the kid, and `details.n` matches what the watchdog recorded for it (`/status` `seen_kids`). Repeats for the same kid more than an hour apart, or any `forged_key_change`, are not a race: see [forged-key-change](#forged-key-change). Before D422 a new key mid-rollout could land here repeatedly (sandbox-dev, 2026-11-04/05): that no longer happens.

   ```sh
   curl -H "authorization: Bearer $(jq -r .WATCHDOG_STATUS_TOKEN .secrets/<env>/watchdog-secrets.json)" 'https://<workerName>.<subdomain>.workers.dev/alerts?severity=critical'
   curl -s <apiUrl>/v1/governance | jq '{paused, keyChanges, issuers, updater}'
   ```

**Verify**

- `keyChanges` no longer lists the change; `issuers` matches Google's JWKS.

**Refs:** [`docs/operations.md#watchdog-alerts-runbook`](operations.md#watchdog-alerts-runbook), D153 (`docs/decisions.md`) · **See also:** [forged-key-change](#forged-key-change), [key-sync-stalled](#key-sync-stalled), [unseen-key-change](#unseen-key-change)

<a id="unseen-key-change"></a>

### New Google key the watchdog has not seen yet

`unseen-key-change` · warning · alert kinds: `unseen_key_change`

The updater proposed a Google kid that no fetch of the watchdog has ever listed (D432). Usually Google's new key mid-rollout: the API cron's fetch reached an edge that already serves it. The watchdog leaves it pending until its deadline (6 h after the proposal at most, and at least 18 min before it is executable): confirmed as soon as one of its fetches lists it with the same material, otherwise cancelled as forged and the updater keys deleted.

**Signals**

- Warning `unseen_key_change` (Slack, email): "New Google key <kid> proposed by the updater (change <id>) isn't in Google's JWKS as the watchdog fetches it: cancelled as forged, and the updater keys deleted, at <time> unless a fetch lists it".
- `details.new_kid_deadline_ms` is the deadline; `details.n`/`details.e` the proposed key material; `details.absent_since` and `details.absent_fetches` the watchdog's misses so far.
- It ends one of two ways: info `key_change_confirmed` (a fetch listed the kid with the same material), or critical `forged_key_change` with `details.new_kid_deadline_ms` (the deadline passed, or the same run found the updater forging another change: `grace_ended: updater_forged`).

**Impact**

- None while it waits: the key isn't active, and the contract only accepts it after its delay. If it is Google's, logins signed with it get `503 issuer_key_pending` until it is confirmed or executed (as for any new Google key).
- If it is a forgery, the updater key is stolen and keeps working until the deadline (it can propose more keys, which wait the same way, and removals, which page `published-key-removal`).

**Steps**

1. **Check whether Google publishes it** (who: the Tech Lead). Fetch Google's JWKS (https://www.googleapis.com/oauth2/v3/certs) a few times, from more than one network if you can: during a rotation its edges serve different key sets. If one of them lists the kid with `n` and `e` equal to `details.n`/`details.e`, it is Google's key: nothing to do, the watchdog confirms it once its own fetch lists it (or the API cron executes it after the delay).

   ```sh
   curl -H "authorization: Bearer $(jq -r .WATCHDOG_STATUS_TOKEN .secrets/<env>/watchdog-secrets.json)" https://<workerName>.<subdomain>.workers.dev/status
   curl -s <apiUrl>/v1/governance | jq '{paused, keyChanges, issuers, updater}'
   ```

2. **Not listed anywhere, or listed with other material** (who: the Tech Lead). Treat it as forged now rather than waiting for the deadline: go to [forged-key-change](#forged-key-change) and [updater-key-stolen](#updater-key-stolen). Other key material for the same kid is forged for certain (the watchdog cancels it at its next fetch that lists the kid). Not listed anywhere 1 h after the proposal is very unlikely for a real rotation.

3. **Cancel early if it is forged** (who: council (2 of 3)). The owner cancels the change and deletes every updater key before the deadline when the Tech Lead judged it forged (the watchdog does both at the deadline, and at once if it sees the updater forge anything else). Never cancel it on a hunch alone: the updater keys of a real rotation are then gone too.

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> owner:call cancel_issuer_key_change --args '{"id":<id>}' --yes
   corepack pnpm --filter @hana-id/scripts run admin <env> owner:call delete_updater_key --args '{"public_key":"<ed25519:…>"}' --yes
   ```

**Verify**

- `keyChanges` no longer lists the change: it was confirmed (`issuers` lists the kid and Google's JWKS has it) or cancelled (`forged_key_change`).

**Follow-ups**

- Repeated warnings that end in a confirmation mean the watchdog's fetches lag the API cron's edges: note the lag (proposal to confirmation) for the issuer-key delay's review (D432).

**Refs:** [`docs/operations.md#watchdog-alerts-runbook`](operations.md#watchdog-alerts-runbook), D432 (`docs/decisions.md`) · **See also:** [forged-key-change](#forged-key-change), [updater-key-stolen](#updater-key-stolen), [retired-key-change](#retired-key-change)

<a id="active-key-material-unavailable"></a>

### Active keys checked by kid only

`active-key-material-unavailable` · warning · alert kinds: `active_key_material_unavailable`

The contract has no `get_issuer_keys` (code older than the watchdog): a forged key under a kid Google really publishes isn't caught once active.

**Signals**

- Warning `active_key_material_unavailable` every run.

**Impact**

- The active-key check compares kids only; a key that went live with Google's kid but other material (while the watchdog was down, or through an upgrade) isn't paused on.

**Steps**

1. **Upgrade the contract to current code** (who: council (2 of 3)). `deploy-contract --upgrade` builds and proposes the hash through the council; after `governance_delay_ms` the same command with `--skip-build` executes it (anyone may execute). No address change.

   ```sh
   corepack pnpm --filter @hana-id/scripts run deploy-contract <env> --upgrade --yes
   corepack pnpm --filter @hana-id/scripts run deploy-contract <env> --upgrade --skip-build --yes
   ```

**Verify**

- The warning stops; `/status` `active_keys` check ok.

**Refs:** [`docs/operations.md#upgrading-the-governance-contract`](operations.md#upgrading-the-governance-contract), [`docs/contract-interface.md#issuers`](contract-interface.md#issuers)

<a id="config-change"></a>

### Shared clients, sponsors or public registration changed

`config-change` · warning · alert kinds: `config_change`

An owner config change the watchdog reports as a warning: the shared-client list, the sponsors, or public registration.

**Signals**

- Warning `config_change` with one line per field (`shared_clients`, `sponsors`, `public_registration`).

**Impact**

- A shared client added by someone else would let that client's tokens open sessions in every `allow_shared` scope once in force; a removed one stops shared logins. Sponsors decide who may pay registrations with function-call keys.

**Steps**

1. **Match it with a council action** (who: the Tech Lead). Every one of these needed two council votes.

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> owner:proposals
   ```

2. **Revert what nobody meant** (who: council (2 of 3)). `deploy-contract` plans `set_shared_clients` and `set_sponsors` back to the manifest (shared-client removals apply at once, additions wait `change_delay_ms`). `enable_public_registration` can't be undone (one way; only an upgrade could). Then follow [unexpected-owner-action](#unexpected-owner-action).

   ```sh
   corepack pnpm --filter @hana-id/scripts run deploy-contract <env>
   corepack pnpm --filter @hana-id/scripts run deploy-contract <env> --yes
   ```

**Verify**

- `get_config()` (`governance:status --json` `config`) matches the manifest.

**Refs:** [`docs/contract-interface.md#shared-clients`](contract-interface.md#shared-clients), D86 (`docs/decisions.md`) · **See also:** [unexpected-owner-action](#unexpected-owner-action), [shared-google-client-compromised](#shared-google-client-compromised)

<a id="confirm-failed"></a>

### The watchdog's confirmation of a Google key failed

`confirm-failed` · warning · alert kinds: `confirm_failed`

A confirmation of a key change that matches Google's JWKS failed: the key still goes live, but only after the full issuer-key delay.

**Signals**

- Warning `confirm_failed` with the change and the error.
- Logins with the new kid get `503 issuer_key_pending` meanwhile.

**Impact**

- Users whose token is signed with Google's new kid can't log in until the change executes (the vault tells them to try again in a few minutes).

**Steps**

1. **Read the error** (who: the Tech Lead). Usual causes: the watchdog's confirm power hasn't started (`confirm_from_ms`, `governance_delay_ms` after `add_watchdog`), `WATCHDOG_KEY`'s allowance is spent, an RPC failure, or the change already left the queue.

   ```sh
   curl -H "authorization: Bearer $(jq -r .WATCHDOG_STATUS_TOKEN .secrets/<env>/watchdog-secrets.json)" https://<workerName>.<subdomain>.workers.dev/actions
   curl -s <apiUrl>/v1/governance | jq '{paused, keyChanges, issuers, updater}'
   ```

2. **Restore the watchdog key's allowance** (who: the Tech Lead). An allowance spent: rotate `WATCHDOG_KEY` ([watchdog-compromised](#watchdog-compromised) step "Rotate WATCHDOG_KEY") with a fresh 1 NEAR key.

3. **Let it mature** (who: the API cron). The cron executes it at `executableAtMs`; anyone may execute it then.

   ```sh
   near contract call-function as-transaction <signer> execute_issuer_key_change json-args '{"id":<id>}' prepaid-gas '30 Tgas' attached-deposit '0 NEAR' sign-as <any funded account> network-config testnet sign-with-legacy-keychain send
   ```

**Verify**

- The kid is in `issuers`; the next confirmation succeeds (`key_change_confirmed`).

**Refs:** [`docs/operations.md#google-signing-keys-jwks`](operations.md#google-signing-keys-jwks), [`docs/contract-interface.md#watchdogs`](contract-interface.md#watchdogs) · **See also:** [google-jwks-outage](#google-jwks-outage), [watchdog-cannot-act](#watchdog-cannot-act)

<a id="key-change-lifecycle"></a>

### Key change confirmed, executed or cancelled (info)

`key-change-lifecycle` · info · alert kinds: `key_change_confirmed`, `key_change_executed`, `key_change_cancelled`

Routine: Google rotations confirmed by the watchdog, changes that took effect, and changes that left the queue without effect.

**Signals**

- Info alerts in `/status`, the portal and the daily digest.

**Impact**

- None for confirmations and executions that match Google.

**Steps**

1. **Check unexpected cancellations** (who: the Tech Lead). A `key_change_cancelled` that the watchdog didn't make (no `forged_key_change`) was the owner or another watchdog. A cancelled genuine Google key stalls that rotation (the API cron re-proposes it after a 1 h hold); one nobody on the council made: [unexpected-owner-action](#unexpected-owner-action), or [watchdog-compromised](#watchdog-compromised) for another watchdog.

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> owner:proposals
   curl -s <apiUrl>/v1/governance | jq '{paused, keyChanges, issuers, updater}'
   ```

**Verify**

- `issuers` matches Google's JWKS after a rotation.

**Refs:** [`docs/operations.md#google-signing-keys-jwks`](operations.md#google-signing-keys-jwks) · **See also:** [unexpected-owner-action](#unexpected-owner-action), [watchdog-compromised](#watchdog-compromised)

<a id="config-matured"></a>

### A scheduled config change came into force (info)

`config-matured` · info · alert kinds: `config_matured`

A delay decrease (the passkey removal wait included) or a console-audience, shared-client, exit-client or passkey-address addition reached its effective time.

**Signals**

- Info `config_matured` (it was alerted critical as a `governance_change` when it was made).

**Impact**

- Shorter delays shorten everyone's reaction window; a new console audience may sign OIDC owner actions.

**Steps**

1. **Check it is still wanted** (who: the Tech Lead). Match it with the council proposal that scheduled it.

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> owner:proposals
   ```

2. **Revert at once if not** (who: council (2 of 3)). A delay increase applies now; a console audience dropped from `set_console_audiences` stops counting now. Then [unexpected-owner-action](#unexpected-owner-action).

**Verify**

- `get_config()` matches the manifest.

**Refs:** [`docs/contract-interface.md#delays`](contract-interface.md#delays), D86 (`docs/decisions.md`) · **See also:** [unexpected-owner-action](#unexpected-owner-action)

<a id="code-hash-baseline"></a>

### The signer's code hash recorded as a baseline (info)

`code-hash-baseline` · info · alert kinds: `code_hash_baseline`

The watchdog's last stored snapshot had no signer code hash, so this run's hash became the baseline without a comparison.

**Signals**

- Info `code_hash_baseline` with `details.code_hash`.

**Impact**

- Expected once, at the first run of the watchdog build that reads the code hash. Code deployed before that run is not compared: it is taken as the starting point.

**Steps**

1. **Check the baseline is the code the council deployed** (who: the Tech Lead). Match `details.code_hash` with the hash of the last upgrade the council executed (`contract:verify`, or `upgrade_executed` in the signer's receipts). Another hash, or this alert again without a watchdog deploy (its stored snapshot was replaced): follow [governance-change](#governance-change)'s "New code on the signer". If it follows a `code_hash_unread`, no earlier hash was compared, so check this one by hand before trusting it.

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> governance:status
   curl -H "authorization: Bearer $(jq -r .WATCHDOG_STATUS_TOKEN .secrets/<env>/watchdog-secrets.json)" https://<workerName>.<subdomain>.workers.dev/status
   ```

**Verify**

- Later runs raise no `code_hash_baseline`; a later code change pages `governance_change` (`code_hash`).

**Refs:** [`docs/operations.md#watchdog-alerts-runbook`](operations.md#watchdog-alerts-runbook) · **See also:** [governance-change](#governance-change), [watchdog-compromised](#watchdog-compromised)

<a id="watchdog-first-run"></a>

### The watchdog's first run (info)

`watchdog-first-run` · info · alert kinds: `first_run`

The first run with an empty D1 recorded Google's current JWKS as known.

**Signals**

- Info `first_run`; `/status` `last_run.first_run: true`.

**Impact**

- Expected right after a deploy. Anywhere else it means the watchdog lost its history: a forged active key present at that moment is only alerted, never paused (it is recorded as baseline).

**Steps**

1. **After a deploy: finish the setup checks** (who: the Tech Lead). `last_run.outcome: "ok"`, `heartbeat.ok`, every channel `configured`. Acknowledge the first-run critical alerts after checking them ([unknown-active-key-first-run](#unknown-active-key-first-run)). Then send a test critical page (D449): `watchdog:test-page` shows the channels the deployed watchdog would use, `--yes` sends one labelled TEST and "no action needed" through the real path, reports each channel and opens no alert; both founders confirm it arrived on the phone, in Slack and by email (operations "Test page"). It needs the watchdog deployed with D449.

   ```sh
   curl -H "authorization: Bearer $(jq -r .WATCHDOG_STATUS_TOKEN .secrets/<env>/watchdog-secrets.json)" https://<workerName>.<subdomain>.workers.dev/status
   corepack pnpm --filter @hana-id/scripts run admin <env> watchdog:test-page
   corepack pnpm --filter @hana-id/scripts run admin <env> watchdog:test-page --yes
   ```

2. **Not after a deploy: investigate** (who: the Tech Lead). Its D1 was emptied or replaced: follow [watchdog-compromised](#watchdog-compromised). A restore of its D1 to a minute before (Time Travel, 30 days; operations "The watchdog's D1") brings its history back; until then this first run's baseline stands.

   ```sh
   corepack pnpm --dir apps/watchdog exec wrangler d1 time-travel info <watchdog.cloudflare.d1Name> --timestamp=<RFC 3339 time before the loss>
   corepack pnpm --dir apps/watchdog exec wrangler d1 time-travel restore <watchdog.cloudflare.d1Name> --bookmark=<bookmark>
   ```

**Verify**

- The next runs report `first_run: false` and every check ok.

**Refs:** [`docs/operations.md#setting-it-up-once-per-env`](operations.md#setting-it-up-once-per-env), [`docs/operations.md#the-watchdogs-d1`](operations.md#the-watchdogs-d1) · **See also:** [unknown-active-key-first-run](#unknown-active-key-first-run), [watchdog-compromised](#watchdog-compromised)

<a id="relayer-out-of-funds"></a>

### Relayer running out of funds (balance or a pool key's allowance)

`relayer-out-of-funds` · critical · alert kinds: `relayer_balance_critical`, `relayer_allowance_critical`, `relayer_pool_empty`, `relayer_balance_low`, `relayer_allowance_low`

The relayer account's available balance, or a pool key's remaining allowance, is below its threshold, or a pool has no key: relays from it fail when it runs out.

**Signals**

- Watchdog alerts (read-only check `relayer_funds`, every 5 min): `relayer_balance_low` (warning, < 5 NEAR available by default) and `relayer_balance_critical` (< 1 NEAR, or the account doesn't exist); `relayer_allowance_low` / `relayer_allowance_critical` per pool key (session pool < 0.5 / 0.1 NEAR of its 2 NEAR, owner pool < 0.1 / 0.02 NEAR of its 0.5 NEAR); `relayer_pool_empty` (no key of a pool for the signer). Thresholds: the manifest's `watchdog.relayerFunds`.
- `/status` `relayer_funds`: the last reading (available balance, each pool key with its allowance, the thresholds).
- Once it has run out: relays failing with `502 near_rejected` for one key or all; logins and derives fail for the apps routed to those keys.

**Impact**

- Session pool: logins and derives fail for the apps on a used-up key (all apps when the balance is gone). Owner pool: OIDC owner actions fail. No security impact.
- The watchdog only alerts: it holds no key on the relayer account and never tops anything up. The alerts resolve by themselves at the first run after the refill.

**Steps**

1. **Read what is low** (who: the Tech Lead). The alert's details name the account, the pool and the key (`public_key`), what is left and the thresholds; `/status` `relayer_funds` lists every pool key. A drop that the request logs (`relayInstance` per relay) don't explain: follow [relayer-key-stolen](#relayer-key-stolen). 3 keys × 2 NEAR covered ~1,500 logins on testnet; allowances drop by gas burnt.

   ```sh
   curl -H "authorization: Bearer $(jq -r .WATCHDOG_STATUS_TOKEN .secrets/<env>/watchdog-secrets.json)" https://<workerName>.<subdomain>.workers.dev/status
   corepack pnpm --dir apps/api exec wrangler tail <cloudflare.workerName> --status error
   ```

2. **Low balance: fund the relayer account** (who: the Tech Lead). Send NEAR to `<relayer>` from a funded testnet account (testnet only, never a mainnet account). `relayer_balance_critical` saying the account does not exist: create it again first (operations "Create an environment" step 1), then re-run `deploy-contract` for its keys.

   ```sh
   near tokens <funded testnet account> send-near <relayer> '<amount> NEAR' network-config testnet sign-with-legacy-keychain send
   ```

3. **Low allowance: replace the key** (who: the Tech Lead). Same as a leaked key: delete it on chain, remove it from its `.secrets` file, re-run `deploy-contract` (pass larger `--relayer-allowance` / `--owner-relayer-allowance` if needed, and the same flags on every later re-run), upload the pool. Delete the used-up key: left there it keeps its last allowance and its alert stays open.

   ```sh
   near account delete-keys <relayer> public-keys <ed25519:…> network-config testnet sign-with-legacy-keychain send
   corepack pnpm --filter @hana-id/scripts run deploy-contract <env>
   corepack pnpm --filter @hana-id/scripts run deploy-contract <env> --yes
   corepack pnpm --dir apps/api exec wrangler secret list --name <cloudflare.workerName> >/dev/null && node -e 'process.stdout.write(JSON.stringify(require("./.secrets/<env>/relayer-keys.json")))' | corepack pnpm --dir apps/api exec wrangler secret put RELAYER_KEYS
   corepack pnpm --dir apps/api exec wrangler secret list --name <cloudflare.workerName> >/dev/null && node -e 'process.stdout.write(JSON.stringify(require("./.secrets/<env>/owner-relayer-keys.json")))' | corepack pnpm --dir apps/api exec wrangler secret put OWNER_RELAYER_KEYS
   corepack pnpm --dir apps/api exec wrangler secret list --name <cloudflare.workerName> >/dev/null && node -e 'process.stdout.write(JSON.stringify(require("./.secrets/<env>/home-relayer-keys.json")))' | corepack pnpm --dir apps/api exec wrangler secret put HOME_RELAYER_KEYS
   ```

4. **No key in a pool: add the pool again** (who: the Tech Lead). `deploy-contract` adds every key of `.secrets/<env>/relayer-keys.json` / `owner-relayer-keys.json` / `home-relayer-keys.json` that isn't on chain. Only the relayer account's full-access key can delete keys: if nobody here did, treat that key as compromised (follow [api-or-cloudflare-compromised](#api-or-cloudflare-compromised)).

   ```sh
   corepack pnpm --filter @hana-id/scripts run deploy-contract <env>
   corepack pnpm --filter @hana-id/scripts run deploy-contract <env> --yes
   corepack pnpm --dir apps/api exec wrangler secret list --name <cloudflare.workerName> >/dev/null && node -e 'process.stdout.write(JSON.stringify(require("./.secrets/<env>/relayer-keys.json")))' | corepack pnpm --dir apps/api exec wrangler secret put RELAYER_KEYS
   corepack pnpm --dir apps/api exec wrangler secret list --name <cloudflare.workerName> >/dev/null && node -e 'process.stdout.write(JSON.stringify(require("./.secrets/<env>/owner-relayer-keys.json")))' | corepack pnpm --dir apps/api exec wrangler secret put OWNER_RELAYER_KEYS
   corepack pnpm --dir apps/api exec wrangler secret list --name <cloudflare.workerName> >/dev/null && node -e 'process.stdout.write(JSON.stringify(require("./.secrets/<env>/home-relayer-keys.json")))' | corepack pnpm --dir apps/api exec wrangler secret put HOME_RELAYER_KEYS
   ```

5. **Thresholds that no longer fit** (who: the Tech Lead). After raising the allowances (or for a busier env), set `watchdog.relayerFunds` in `envs/<env>.json` (NEAR; `balance`, `sessionAllowance`, `ownerAllowance`, each `{warn, critical}` with critical below warn), then regenerate the watchdog's config and redeploy it.

   ```sh
   corepack pnpm --filter @hana-id/watchdog gen <env>
   corepack pnpm --filter @hana-id/watchdog run deploy
   ```

**Verify**

- The next watchdog run resolves the alert (`/status` `open_alerts` without it; `relayer_funds` above the thresholds).
- Relays succeed; the request logs show no `near_rejected`.

**Follow-ups**

- A used-up key replaced: delete its line from the secrets file only after the on-chain deletion is confirmed.

**Refs:** [`docs/operations.md#relayer-keys-either-pool`](operations.md#relayer-keys-either-pool), [`docs/api.md#relay-errors-any-relayed-call`](api.md#relay-errors-any-relayed-call), [`apps/watchdog/README.md#what-a-run-does-every-5-min`](../apps/watchdog/README.md#what-a-run-does-every-5-min), D150 (`docs/decisions.md`) · **See also:** [relayer-key-stolen](#relayer-key-stolen), [api-or-cloudflare-compromised](#api-or-cloudflare-compromised)

<a id="signer-policy-mismatch"></a>

### Email signer policy differs from the pins

`signer-policy-mismatch` · critical · alert kinds: `signer_policy_mismatch`, `signer_policy_transition`

The email issuer on chain (`get_issuer("email")`, `get_self_issued("email")`) doesn't match the watchdog's pins. Weaker (paused) or unexplained (an email issuer with nothing pinned, a pre-v3 one): critical `signer_policy_mismatch`. Mid-way through a planned change and none of it weaker: warning `signer_policy_transition`.

**Signals**

- Critical `signer_policy_mismatch` page: "Email signer policy differs from the pins: <differences>; <weaker, paused | alert only>". `details.pinned` and `details.chain` show both sides.
- Weaker (D191): `required` below the pinned one, a signer the pins don't list, active email keys without a signer policy, or an overlap with the previous policy longer than the contract's 10 minutes (a `migrate` keeping a weaker policy valid). Then every login answers `503 paused`.
- Warning `signer_policy_transition` (no page, no pause): a pinned signer not in the policy yet, the gap between `set_issuer("email")` and `mark_self_issued("email")` (batch 6's setup), a higher `required` on chain than pinned, or an overlap of normal length after a policy upgrade. It resolves once pins and chain match.

**Impact**

- A weaker policy lets fewer signers (or a signer nobody pinned) mint email tokens, and so derive every email wallet and every wallet linked to one. The signer list and `required` change only through a governed upgrade (`migrate`, public for `governance_delay_ms`), so a weaker one means an upgrade nobody reviewed for this, or a compromised council.
- Not weaker (a pinned signer not in the policy yet, a higher `required`): nothing is at risk; the pins are ahead of or behind a planned upgrade.

**Steps**

1. **Read both sides** (who: the Tech Lead). Acknowledge. Compare `details.pinned` (from the watchdog's manifest) with `details.chain`. Find the council action or upgrade that changed the chain side (`owner:proposals`; a `governance_change` alert for `email_signer_policy`, `email_issuer` or `pending_upgrade` should precede it).

   ```sh
   curl -H "authorization: Bearer $(jq -r .WATCHDOG_STATUS_TOKEN .secrets/<env>/watchdog-secrets.json)" https://<workerName>.<subdomain>.workers.dev/status
   corepack pnpm --filter @hana-id/scripts run admin <env> owner:proposals
   ```

2. **Planned change: bring the pins in line** (who: the Tech Lead). Level 1 (adding a co-signer): pin the new signer's keys first, with the current `required`; after the upgrade executes, raise the pinned `required` (D191). Replacing a signer: pin the new id's keys before the upgrade, drop the old id after. Edit `watchdog.pinnedIssuerKeys.email` in `envs/<env>.json`, regenerate the watchdog's config and redeploy it (the watchdog's own Cloudflare account). If it paused for a planned change, the council unpauses only after the pins match.

   ```sh
   corepack pnpm --filter @hana-id/watchdog gen <env>
   corepack pnpm --filter @hana-id/watchdog run deploy
   ```

3. **Nobody planned it: stay paused** (who: council (2 of 3)). A weaker policy can only come from an executed upgrade: follow [unexpected-owner-action](#unexpected-owner-action). Remove every email key that isn't Journear's own pinned key at once (`remove_issuer_key`, immediate), then raise the session floor past the pause before any unpause, as for a forged active key (follow [forged-active-key](#forged-active-key)).

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> owner:call remove_issuer_key --args '{"provider":"email","kid":"<kid>"}' --yes
   corepack pnpm --filter @hana-id/scripts run admin <env> owner:call set_sessions_valid_from_ms --args '{"sessions_valid_from_ms":<pause block time ms + 1>}' --yes
   corepack pnpm --filter @hana-id/scripts run admin <env> floor:refresh
   ```

**Verify**

- The next run resolves the alert (`/status` `email.differences` empty) and doesn't pause again.
- `admin <env> governance:status`: no findings.

**Follow-ups**

- Record a planned policy change and its pin order as a decision (`pnpm decision:new`).

**Refs:** [`docs/email-login-spec.md#watchdog-appswatchdog`](email-login-spec.md#watchdog-appswatchdog), [`docs/email-login-spec.md#signing-key-staged`](email-login-spec.md#signing-key-staged), [`docs/operations.md#watchdog-alerts-runbook`](operations.md#watchdog-alerts-runbook), D121 (`docs/decisions.md`), D191 (`docs/decisions.md`) · **See also:** [forged-active-key](#forged-active-key), [unexpected-owner-action](#unexpected-owner-action), [email-issuer-key-compromised](#email-issuer-key-compromised)

<a id="unrecorded-wallets"></a>

### unrecorded_wallets is set outside a dev env

`unrecorded-wallets` · critical · alert kinds: `unrecorded_wallets`

`get_config().unrecorded_wallets` is true on an env that isn't a dev env (D139): the contract was migrated from pre-v3 state, so wallets derived before v3 aren't in `opened`. Links are refused until the owner accepts, and mainnet must never show it.

**Signals**

- Critical `unrecorded_wallets` page, every run while the flag is set (alert only; the watchdog calls nothing).
- Every link (automatic or explicit) panics `Links wait until the owner accepts the wallets opened before v3`.

**Impact**

- While set: no link can be made, so email login can't join a Google wallet (and vice versa); nothing else stops.
- If accepted blindly: a funded pre-v3 Google wallet counts as having no wallet, so a case-A link could join it silently to an email account (D135). On mainnet the signer is created with `new` on v3, so the flag is false from the start; seeing it there means the runbook was not followed.

**Steps**

1. **Find how the env got here** (who: the Tech Lead). Only a migration from pre-v3 state (`migrate`, `migrate_v1`) sets it. Check the env's upgrade history (`owner:proposals`, the `governance_change` alert for `state_version`). On a staging or production env this is a deviation from the mainnet runbook (`docs/email-login-spec.md` "Migration").

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> owner:proposals
   corepack pnpm --filter @hana-id/scripts run admin <env> governance:status
   ```

2. **Decide whether pre-v3 wallets matter** (who: the Tech Lead). Accepting is only safe when every wallet derived before v3 is test data that will be discarded (as on sandbox-dev). Otherwise leave it set (links stay off) and plan a fresh signer created with `new` on v3.

3. **Accept, only if they are test data** (who: council (2 of 3)). One way: `accept_unrecorded_wallets` clears the flag (event `unrecorded_wallets_accepted`); the next watchdog run resolves the alert.

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> owner:call accept_unrecorded_wallets --yes
   ```

**Verify**

- `get_config().unrecorded_wallets` is false; the watchdog resolves the alert at its next run.

**Follow-ups**

- Write down why the env was migrated rather than created with `new` (a decision: `pnpm decision:new`).

**Refs:** [`docs/email-login-spec.md#migration`](email-login-spec.md#migration), [`docs/contract-interface.md#accounts-and-links`](contract-interface.md#accounts-and-links), D135 (`docs/decisions.md`), D139 (`docs/decisions.md`) · **See also:** [governance-change](#governance-change), [unexpected-owner-action](#unexpected-owner-action)

<a id="email-jwks-mismatch"></a>

### Journear's email JWKS differs from the pins

`email-jwks-mismatch` · warning · alert kinds: `email_jwks_mismatch`

Journear's published email JWKS (`{emailIssuer.url}/v1/email/jwks.json`, the watchdog's `jwksUrl`) lists a key that isn't pinned, or lacks an active email key, or can't be fetched while email keys are active. Informational: the contract never reads it and the watchdog doesn't trust it.

**Signals**

- Warning `email_jwks_mismatch` (Slack, email): `details.problems` lists each key; `email_jwks_mismatch:fetch` after 3 failed fetches, with why the fetch that raised it failed in its title and `details.last_error` (`http_<status>`, `http_<status>:cf_<code>` for a Cloudflare error page, `timeout`, `too_large`, `not_json`, `type_error` or `error`, the last two with `details.last_error_message`; kept while the warning stays open; D1067).

**Impact**

- No direct risk: logins check the keys on chain. A published key that isn't pinned means the issuer Worker holds (or advertises) a key the watchdog would cancel or pause on if the council posted it; a missing active key means the issuer and the chain disagree about which keys sign.

**Steps**

1. **Compare the three lists** (who: the Tech Lead). Pins (`watchdog.pinnedIssuerKeys.email`), the chain's active email kids (`/status` `email.chain.active_kids`) and the published JWKS. A rotation in progress (new key published before the council posts it) is expected: pin it before the post.

   ```sh
   curl -H "authorization: Bearer $(jq -r .WATCHDOG_STATUS_TOKEN .secrets/<env>/watchdog-secrets.json)" https://<workerName>.<subdomain>.workers.dev/status
   ```

2. **An unknown published key** (who: the Tech Lead). Nobody on the team added it: the issuer Worker or Journear's Cloudflare account may be compromised. Follow [email-issuer-key-compromised](#email-issuer-key-compromised) and [api-or-cloudflare-compromised](#api-or-cloudflare-compromised).

3. **Fetch failing** (who: the Tech Lead). Read `details.last_error`. `http_404:cf_1042`: Cloudflare refused the watchdog's fetch of a workers.dev URL on its own account, so the watchdog's build lacks `global_fetch_strictly_public` (D1067): regenerate and redeploy the watchdog. Otherwise the issuer Worker is down or its route moved (email logins then fail too): check the issuer's deployment, and `curl` the JWKS from outside Cloudflare. If the URL changed on purpose, set `jwksUrl` in the pins and redeploy the watchdog.

   ```sh
   corepack pnpm --filter @hana-id/watchdog gen <env>
   corepack pnpm --filter @hana-id/watchdog run deploy
   ```

**Verify**

- The next run resolves the warning.

**Refs:** [`docs/email-login-spec.md#issuer-configuration`](email-login-spec.md#issuer-configuration), [`docs/email-login-spec.md#watchdog-appswatchdog`](email-login-spec.md#watchdog-appswatchdog), D190 (`docs/decisions.md`), D1067 (`docs/decisions.md`) · **See also:** [email-issuer-key-compromised](#email-issuer-key-compromised), [api-or-cloudflare-compromised](#api-or-cloudflare-compromised)

<a id="link-volume"></a>

### Link volume past its alarm threshold

`link-volume` · critical · alert kinds: `link_threshold_reached`, `link_volume_high`, `link_stats_unavailable`

The contract counts every new link per scope and in total per UTC hour and flags a scope (or the total) whose links reach its alarm threshold (D200; default 50 per scope, 500 in all). Nothing is refused: the links went through. A threshold reached is critical: a partner launch, or a stolen email key taking over Google wallets by linking. Half the total threshold is a warning.

**Signals**

- Critical `link_threshold_reached` (`:total:<hour>`, `:scope:<scope>:<hour>`, `:more_scopes:<hour>`), from `get_link_stats()` each run for the current and the previous hour, so a threshold reached between two runs is seen. It resolves once that hour is neither window (and stays open while the view can't be read).
- Warning `link_volume_high:<hour>`: the hour's links in all scopes reached half of `total_per_hour`. Warning `link_stats_unavailable`: `:missing` (an email issuer is on chain but the contract has no `get_link_stats`: deploy the D200 contract), `:malformed` (an answer of another shape: the watchdog and the contract disagree on the view, fix the watchdog's reader) or `:read_failed`. Only the link check is affected; cancels and pauses still run.
- `/status` `link_stats` has the thresholds, a pending raise and both windows.

**Impact**

- A stolen email signing key (1-of-1 at launch) can link an email identity it mints to a victim's Google identity at once (D119) and so derive the victim's wallet; each such takeover is one link, so a burst shows here. The links went through: the alarm is detection, the pause is the council's call.
- What the counter can't see: with the email key alone a thief can also log into email-rooted wallets, and into Google wallets that already have an email member, without making any link. The defence there is the key's custody (KMS, a second signer, D121), not this alarm.

**Steps**

1. **Check for a partner launch** (who: the Tech Lead). Ask the scope's partner whether they launched or migrated users this hour, and compare with the API's logins for the window. Many automatic links (case B) for Google-hosted addresses the partner can't explain, links in scopes with no traffic, or every scope at once point to a stolen email key.

   ```sh
   curl -H "authorization: Bearer $(jq -r .WATCHDOG_STATUS_TOKEN .secrets/<env>/watchdog-secrets.json)" https://<workerName>.<subdomain>.workers.dev/status
   curl -H "authorization: Bearer $(jq -r .WATCHDOG_STATUS_TOKEN .secrets/<env>/watchdog-secrets.json)" 'https://<workerName>.<subdomain>.workers.dev/alerts?severity=critical'
   ```

2. **Suspected key compromise: pause and rotate the email key** (who: council (2 of 3)). Pause at once (stops every login and derive), remove the email issuer key on chain (immediate), then follow [email-issuer-key-compromised](#email-issuer-key-compromised) for the credential, the session floor and the affected users, and [forged-active-key](#forged-active-key) for the recovery order before the unpause. A new key is pinned first and waits `governance_delay_ms` ([forged-key-change](#forged-key-change)).

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> owner:call pause --yes
   corepack pnpm --filter @hana-id/scripts run admin <env> owner:call remove_issuer_key --args '{"provider":"email","kid":"<kid>"}' --yes
   ```

3. **Only if the alarm level is wrong for real traffic: change the threshold** (who: council (2 of 3)). A launch needs nothing (its links went through). If ordinary traffic keeps crossing the alarm, the council changes the threshold with `set_link_thresholds` (an owner action, through `admin <env> owner:call set_link_thresholds`): lowering applies at once, raising waits `governance_delay_ms` (72 h on mainnet) and pages as a `governance_change` (`pending_thresholds`) when proposed.

**Verify**

- The next hours show `link_stats.current.total` under the thresholds and the alerts resolve after the window passes.
- A compromise: the email key is gone from `get_issuer("email")` and the contract stays paused until the recovery order is done.

**Follow-ups**

- Tune the provisional thresholds (D200) from sandbox-dev and staging traffic before mainnet.

**Refs:** [`docs/email-login-spec.md#watchdog-appswatchdog`](email-login-spec.md#watchdog-appswatchdog), [`docs/email-login-spec.md#trust-statement`](email-login-spec.md#trust-statement), [`apps/watchdog/README.md#what-a-run-does-every-5-min`](../apps/watchdog/README.md#what-a-run-does-every-5-min), D200 (`docs/decisions.md`), D119 (`docs/decisions.md`), D121 (`docs/decisions.md`) · **See also:** [email-issuer-key-compromised](#email-issuer-key-compromised), [forged-active-key](#forged-active-key), [forged-key-change](#forged-key-change), [governance-change](#governance-change)

<a id="exit-client-unpinned"></a>

### Exit client not pinned, or exit volume high

`exit-client-unpinned` · critical · alert kinds: `exit_client_unpinned`, `exit_client_missing`, `exit_volume_high`

An exit client (D468) reaches every scope, even those with shared login off, so the watchdog holds the list the council is meant to have set (`watchdog.pinnedExitClients`). A client on chain that isn't pinned pages critical: pending, it can be removed for free; in force, the watchdog pauses the contract (unless the pins are unreadable: it still pages, and doesn't pause). `exit_volume_high` is the hourly counter (D487) past its alarm level, one hour alone or the current and previous hours together at 1.5 times it: exits never stop by themselves. `exit_client_missing` is a pin with nothing on chain (a warning).

**Signals**

- Critical `exit_client_unpinned:pending:<provider>:<aud>`: a `set_exit_clients` proposal, or an upgrade, left a client on `pending_exit_clients` that the manifest doesn't pin. It is not in force yet (`governance_delay_ms`, 72 h on mainnet).
- Critical `exit_client_unpinned:in_force:<provider>:<aud>`: that client is in force; the title says `paused`, `already paused`, `pause failed`, `the watchdog could not act` or `not paused: EXIT_PINS is unreadable` (with `pins_invalid:exit`: every in-force client then pages as unpinned, and an alert already open stays open; fix the var, see [watchdog-cannot-act](#watchdog-cannot-act)). Check id `exit_clients`.
- Critical `exit_volume_high:<hour>`: the contract counted that many `exit_session_opened` this hour (`get_config().exit_window`). It refuses nothing.
- Critical `exit_volume_high:combined:<hour>`: neither hour alone reached the level, but the current and previous hours together reached 1.5 times it (rounded up): a burst split across an hour boundary. With the default level of 20 that is 30 across the two hours.
- Warning `exit_client_missing:<provider>:<aud>`: a pinned client on neither list. Right after an emergency removal (D483) this is expected until the pin is taken out.
- A `governance_change` alert for the `exit_clients` or `pending_exit_clients` field follows any change to the lists.

**Impact**

- An unpinned exit client in force can open sessions in every registered scope for any user whose token it can get, including users of partners who turned off shared login (D468, D485). It can't mint a token by itself: it is a Google client id or the email issuer's Home audience, so the danger is whoever controls that client's redirect or the issuer key.
- A pause stops every login and derive (all apps), so a wrong pin costs a real outage: pin before the council runs `set_exit_clients`.
- `exit_volume_high` on its own may be a partner shutting down (users rushing out through Home) or a compromised Home page harvesting keys: the alert can't tell them apart, the steps below do.
- The counter is public to inflate: anyone with a Google account can open exit sessions on their own identity, each one counted, whether or not anything is wrong. That can page every hour (the alert is noise until proven otherwise) or keep the windows high so a real burst hides in them: don't read a quiet or a loud counter as proof either way, and read the `exit_session_opened` events (scope and identity key per session) before acting.
- The alarm doesn't catch a slow harvest paced under it: with the default level of 20, 14 sessions an hour never reach 20 in an hour or 30 across two, and that is over 300 a day with no page. It catches bursts; the events are the record for anything slower.

**Steps**

1. **Establish whether the list change was planned** (who: the Tech Lead). Compare `get_config().exit_clients` and `pending_exit_clients` with `watchdog.pinnedExitClients` in the manifest and with the council's recent proposals. A planned addition whose pin was forgotten: pin it (manifest, watchdog `gen` and deploy) and, if the watchdog already paused, unpause after the check.

   ```sh
   curl -H "authorization: Bearer $(jq -r .WATCHDOG_STATUS_TOKEN .secrets/<env>/watchdog-secrets.json)" https://<workerName>.<subdomain>.workers.dev/status
   curl -H "authorization: Bearer $(jq -r .WATCHDOG_STATUS_TOKEN .secrets/<env>/watchdog-secrets.json)" 'https://<workerName>.<subdomain>.workers.dev/alerts?severity=critical'
   ```

2. **Unplanned: remove it at once (free, and retired forever)** (who: council (2 of 3)). `set_exit_clients` with the list minus the client, the client named with `--retire-exit-client` (the scripts refuse a list that drops an unnamed client, D1069): a removal is immediate and permanent (D483), the client can never return. Then treat the council's keys or the code path that added it as compromised ([unexpected-owner-action](#unexpected-owner-action)). Other exit clients listed in the call are unaffected; a pending one stays pending.

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> owner:call set_exit_clients --args '{"clients":[["google","<the exit clients to keep>"]]}' --retire-exit-client "<provider> <aud of the client to remove>" --yes
   ```

3. **A compromised Home: remove the exit client or pause** (who: council (2 of 3)). Removing the exit client at once (the empty list below names each exit client on chain with its own `--retire-exit-client`) stops exit logins without touching any partner (D483); it also takes Home's rescue route away from every user until a new client has waited its delay, so weigh it. A watchdog pause stops everything; the council unpauses after the fix. Check which scopes the `exit_session_opened` events name.

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> owner:call pause --yes
   corepack pnpm --filter @hana-id/scripts run admin <env> owner:call set_exit_clients --args '{"clients":[]}' --retire-exit-client "<provider> <aud>" --yes
   ```

4. **Only if the alarm level is wrong for real traffic: change the threshold** (who: the Tech Lead). A rescue rush needs nothing (nothing was refused). If ordinary traffic, or someone inflating the counter on their own identity, keeps crossing the level, raise `watchdog.exitAlertPerHour` in the manifest and redeploy the watchdog (the combined level moves with it, at 1.5 times). 20 is provisional: raise it once real traffic is known.

**Verify**

- `get_config().exit_clients` and `pending_exit_clients` match `watchdog.pinnedExitClients`; the next run closes `exit_client_unpinned` and `exit_client_missing`.
- `exit_volume_high` resolves after its hour leaves both windows.

**Follow-ups**

- Tune the provisional alarm level (`DEFAULT_EXIT_ALERT_PER_HOUR`, D493) from sandbox-dev and staging traffic before mainnet, and raise it once real traffic is known.

**Refs:** [`docs/hana-home-h6-design.md`](hana-home-h6-design.md), [`docs/operations.md#hana-home-exit-client`](operations.md#hana-home-exit-client), D468 (`docs/decisions.md`), D483 (`docs/decisions.md`), D487 (`docs/decisions.md`), D493 (`docs/decisions.md`) · **See also:** [governance-change](#governance-change), [unexpected-owner-action](#unexpected-owner-action), [forged-active-key](#forged-active-key), [link-volume](#link-volume)

<a id="self-issued-key-change"></a>

### Pending email key change (info)

`self-issued-key-change` · info · alert kinds: `self_issued_key_change`

A pending email key pinned for its signer, or a pending email key removal. Self-issued keys can't be confirmed early (D121): it waits its `governance_delay_ms` (72 h on mainnet), then anyone executes it.

**Signals**

- Info `self_issued_key_change` in `/status`, the portal and the daily digest: the change id, kid (its thumbprint), signer and `executable_at_ms`.

**Impact**

- None when the council meant it: the key is Journear's own (pinned). A removal stops email logins signed with that key once it executes (DoS only).

**Steps**

1. **Match it with a council proposal** (who: the Tech Lead). A rotation or the first keys: expected. Unexpected: the council posted it without the team (follow [unexpected-owner-action](#unexpected-owner-action)), and cancel it before it executes.

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> owner:proposals
   corepack pnpm --filter @hana-id/scripts run admin <env> owner:call cancel_issuer_key_change --args '{"id":<id>}' --yes
   ```

2. **Execute it once due** (who: anyone). After `executable_at_ms`, anyone executes it (the API cron executes only Google changes). The watchdog warns `unexecuted_key_change` an hour after it is due.

   ```sh
   near contract call-function as-transaction <signer> execute_issuer_key_change json-args '{"id":<id>}' prepaid-gas '30 Tgas' attached-deposit '0 NEAR' sign-as <any funded account> network-config testnet sign-with-legacy-keychain send
   ```

**Verify**

- The key appears in `get_issuer("email")` and under its signer in `get_self_issued("email")`; the watchdog reports `key_change_executed`.

**Refs:** [`docs/email-login-spec.md#self-issued-issuers`](email-login-spec.md#self-issued-issuers), [`docs/contract-interface.md#self-issued-issuers-email-login-d121`](contract-interface.md#self-issued-issuers-email-login-d121), D121 (`docs/decisions.md`) · **See also:** [key-change-lifecycle](#key-change-lifecycle), [unexpected-owner-action](#unexpected-owner-action)

<a id="identity-jwks-forged"></a>

### Journear's identity JWKS publishes a key the watchdog didn't pin, or can't be judged

`identity-jwks-forged` · critical · alert kinds: `identity_key_unpinned`, `identity_private_key_published`, `identity_discovery_mismatch`, `identity_jwks_unreadable`

The partner identity token's JWKS (`{iss}/jwks.json`) lists a key whose RFC 7638 thumbprint isn't in `watchdog.pinnedIdentityKeys` (or with members beyond the public ones), or private key material; the discovery document names another issuer or `jwks_uri`; or an answer can't be judged (a redirect, padding over 64 KB, not JSON, duplicate members, the wrong shape, 3 failed fetches). Partners that trust the JWKS URL would accept tokens for any user. The chain isn't involved: no pause.

**Signals**

- Critical `identity_key_unpinned` (`details.keys`: each kid, thumbprint and `reason`: `not_pinned`, `not_p256`, `extra_members`, or `pins_unreadable` while `IDENTITY_PINS` is malformed, which also pages `pins_invalid:identity`). With nothing pinned at all, every published key is unpinned.
- Critical `identity_private_key_published` (`details.keys[].private`: the member names, never the values) and `identity_discovery_mismatch` (`details.field`: `issuer` or `jwks_uri`, with `expected` and `published`).
- Critical `identity_jwks_unreadable:<jwks|discovery>:answer:<reason>` (`redirect`, `too_large`, `not_json`, `duplicate_members`, `bad_shape`) at once, or `:sustained` after 3 failed fetches in a row: each can hide a key from the watchdog that partners still see.
- A `:sustained` page says why the fetch that raised it failed, in its title and `details.last_error` (D1067; kept while it stays open, the check's note says each run's): `http_<status>`, `http_<status>:cf_<code>` for a Cloudflare error page, `timeout`, `too_large`, `not_json`, `type_error` or `error` (the last two with `details.last_error_message`). Never a body.
- `/status` `identity`: the pins in force and the last good reads, each key judged. The outside probe (GitHub Actions workflow `identity-probe`, every 3 hours, from outside Cloudflare; turned off while only testnet runs, D387) failing on the same env is a second view: the watchdog's own fetch comes from Cloudflare's network and can be told apart.

**Impact**

- An unpinned key in the JWKS means whoever published it can sign identity tokens partners accept as any user of any app (identity at partners: credits, referrals, their accounts) until it is gone from the JWKS and the partners' caches (≤ 10 min). No wallet, key, Journear Passport API or contract call accepts an identity token.
- A private member published: anyone who fetched the JWKS holds that signing key. A wrong `issuer` or `jwks_uri`: partners that use discovery check tokens against another issuer or fetch keys the watchdog doesn't see. An unreadable answer: the watchdog can't tell what partners are served.
- Detection, not prevention: someone who controls Journear's Cloudflare account can serve the watchdog a clean JWKS and partners another, or publish a key between two runs. Only partners that pin thumbprints are safe from that.

**Steps**

1. **A `:sustained` page with `last_error` `http_404:cf_1042`** (who: the Tech Lead). Cloudflare's error 1042: a Worker fetched a workers.dev URL of its own Cloudflare account without `global_fetch_strictly_public` (sandbox* envs whose watchdog shares the API's account, D125). `gen` sets the flag on every watchdog since D1067: regenerate and redeploy the watchdog, then check the JWKS from outside Cloudflare (next step). Other codes, or 1042 from a watchdog that has the flag: go on below.

   ```sh
   corepack pnpm --filter @hana-id/watchdog gen <env>
   corepack pnpm --filter @hana-id/watchdog run deploy
   ```

2. **Rule out a rotation deployed in the wrong order, or a page expected during an incident** (who: the Tech Lead). Compare the published kids with `identity-key show` and the manifest's `watchdog.pinnedIdentityKeys`. After `next` (or `init`) the watchdog must be deployed before the API: if the API went first, deploy the watchdog now (the manifest already pins the key: `identity-key` writes both). After `retire` the API must be deployed before the watchdog: if the watchdog went first, the retired key is unpinned but still published until the API deploy, so deploy the API now. During an incident rotation that retires one key and publishes another (both keys exposed), this page is expected until both deploys are done (`docs/operations.md` "Identity token keys"): acknowledge it once both are deployed and the next run resolves it. Anything else is an incident.

   ```sh
   curl -H "authorization: Bearer $(jq -r .WATCHDOG_STATUS_TOKEN .secrets/<env>/watchdog-secrets.json)" https://<workerName>.<subdomain>.workers.dev/status
   corepack pnpm --filter @hana-id/scripts run identity-key <env> show
   corepack pnpm --filter @hana-id/watchdog gen <env>
   corepack pnpm --filter @hana-id/watchdog run deploy
   corepack pnpm --filter @hana-id/api run gen <env>
   corepack pnpm --filter @hana-id/api run deploy
   ```

3. **Read what is published, from outside Cloudflare** (who: the Tech Lead). Fetch the JWKS and the discovery document yourself and keep a copy for the post-mortem; run the outside probe too. Never paste a published private member anywhere: the key is burned either way. An unreadable answer whose cause you can't see from here (a redirect, padding, a failure only the watchdog gets) is treated as an unpinned key.

   ```sh
   curl -s <apiUrl>/v1/identity/jwks.json
   curl -s <apiUrl>/v1/identity/.well-known/openid-configuration
   corepack pnpm --filter @hana-id/scripts run identity-probe <env>
   ```

4. **Treat the API Worker or the Cloudflare account as compromised** (who: the Tech Lead). The JWKS and the discovery document come from the manifest at deploy time, so a key nobody on the team added means a deploy nobody made, a changed Worker, or a taken account. Follow [api-or-cloudflare-compromised](#api-or-cloudflare-compromised): take the account back and redeploy known-good code from the repo; the redeploy restores the pinned JWKS.

   ```sh
   corepack pnpm --filter @hana-id/api run gen <env>
   corepack pnpm --filter @hana-id/api run deploy
   ```

5. **Rotate the identity signing keys** (who: the Tech Lead). Whoever could change what the API serves could also read its secrets, the active identity key among them: follow [identity-signing-key-compromised](#identity-signing-key-compromised) (switch to the offline standby, or a fresh key if both may be exposed; unpublish the exposed ones; the watchdog's pins follow in the order it gives). A published private member: that key is exposed whatever else happened.

   ```sh
   corepack pnpm --filter @hana-id/scripts run identity-key <env> switch --to standby --yes
   corepack pnpm --filter @hana-id/scripts run identity-key <env> retire --key previous --yes
   ```

6. **Tell partners** (who: the Tech Lead). Their security contacts: the kids that were published, the window, and what to re-check (tokens accepted with an unknown kid). Partners that pin thumbprints were not exposed; tell them the new pins after the rotation.

**Verify**

- The next run resolves the alert: every published key pinned and clean, no private member, the discovery document's issuer and jwks_uri as configured, both answers readable.
- `/status` `identity.jwks.unpinned` and `identity.jwks.private` are 0, and the outside probe passes.

**Follow-ups**

- Write the post-mortem: how the key got into the JWKS. Check that the watchdog's own Cloudflare account wasn't touched ([watchdog-compromised](#watchdog-compromised)).

**Refs:** [`docs/identity-token-spec.md#jwks-and-discovery`](identity-token-spec.md#jwks-and-discovery), [`docs/operations.md#identity-token-keys`](operations.md#identity-token-keys), [`apps/watchdog/README.md#what-a-run-does-every-5-min`](../apps/watchdog/README.md#what-a-run-does-every-5-min), D210 (`docs/decisions.md`), D211 (`docs/decisions.md`), D1067 (`docs/decisions.md`) · **See also:** [api-or-cloudflare-compromised](#api-or-cloudflare-compromised), [identity-signing-key-compromised](#identity-signing-key-compromised), [identity-jwks-degraded](#identity-jwks-degraded), [watchdog-compromised](#watchdog-compromised)

<a id="identity-jwks-degraded"></a>

### A pinned identity key isn't in Journear's identity JWKS

`identity-jwks-degraded` · warning · alert kinds: `identity_key_missing`

A key in `watchdog.pinnedIdentityKeys` isn't in the identity JWKS under its thumbprint as kid with public members only. Usually a rotation half deployed; nothing is forged by this alone.

**Signals**

- Warning `identity_key_missing:<thumbprint>` (`details.reason`: `not_published`; `kid_differs`: the key is there under another kid; `not_clean`: under its kid but with other members, which also pages `identity_key_unpinned`).

**Impact**

- A pinned key that isn't published: tokens it signs fail at partners (if it is the active key, every mint fails verification). Partners that pin thumbprints and look keys up by kid fail on a renamed key.

**Steps**

1. **A rotation step half done** (who: the Tech Lead). `identity-key next` pins the new key and publishes it in the same manifest change: the watchdog is deployed first (it warns until the API deploy), then the API. After `retire`, the pin goes with the key: deploy the API first, then the watchdog. Finish whichever deploy is missing.

   ```sh
   corepack pnpm --filter @hana-id/scripts run identity-key <env> show
   corepack pnpm --filter @hana-id/api run gen <env>
   corepack pnpm --filter @hana-id/api run deploy
   corepack pnpm --filter @hana-id/watchdog gen <env>
   corepack pnpm --filter @hana-id/watchdog run deploy
   ```

2. **The key is missing for no planned reason** (who: the Tech Lead). Check the API's health and the JWKS itself; a 503 `identity_unavailable` means the API Worker lost its identity configuration (regenerate and redeploy). A key under another kid or with extra members is a changed Worker: see [identity-jwks-forged](#identity-jwks-forged).

   ```sh
   curl -s https://<worker-url>/v1/health
   curl -s <apiUrl>/v1/identity/jwks.json
   corepack pnpm --dir apps/api exec wrangler tail <cloudflare.workerName> --status error
   ```

**Verify**

- The next run resolves the warning; `/status` `identity.jwks.missing` is empty.

**Refs:** [`docs/operations.md#identity-token-keys`](operations.md#identity-token-keys), [`apps/watchdog/README.md#what-a-run-does-every-5-min`](../apps/watchdog/README.md#what-a-run-does-every-5-min), D211 (`docs/decisions.md`) · **See also:** [identity-jwks-forged](#identity-jwks-forged), [identity-signing-key-compromised](#identity-signing-key-compromised)

<a id="identity-key-on-chain"></a>

### An issuer key on chain has an identity key's kid

`identity-key-on-chain` · critical · alert kinds: `identity_key_on_chain`

An active Google or email issuer key, or a pending key addition of any provider, has as its kid the RFC 7638 thumbprint of a partner identity key (pinned, or published at the last JWKS read). The contract must never trust an identity key; its material (EC) can't even be stored there, so this is someone posting an identity kid.

**Signals**

- Critical `identity_key_on_chain:active:<provider>:<kid>` or `:pending:<change id>` (`details`: where, provider, kid, change, whether the kid is pinned).
- The same run's Google and email rules judge the key as usual: Google never publishes such a kid (a pending one is cancelled, an active one pauses), and an email kid must be its own RSA thumbprint (cancel, pause). Expect a `forged_key_change` or `forged_active_key` beside this alert; for a provider the watchdog doesn't know, an `unverifiable_key_change`.

**Impact**

- No identity token is accepted by the contract either way (it verifies RS256 issuer tokens only). The risk is what the key change itself is: an issuer key nobody vouches for, handled by the forged-key playbooks.

**Steps**

1. **Follow the issuer-key alert of the same run** (who: the Tech Lead). Follow [forged-key-change](#forged-key-change) or [forged-active-key](#forged-active-key): they cancel, pause and recover. This alert only says the kid is an identity key.

   ```sh
   curl -H "authorization: Bearer $(jq -r .WATCHDOG_STATUS_TOKEN .secrets/<env>/watchdog-secrets.json)" 'https://<workerName>.<subdomain>.workers.dev/alerts?severity=critical'
   ```

2. **Find who posted it** (who: the Tech Lead). The change's proposer (`details` of the issuer-key alert): the updater account means its key is stolen ([updater-key-stolen](#updater-key-stolen)); the owner means a council action nobody explained ([unexpected-owner-action](#unexpected-owner-action)). Using an identity kid suggests someone with access to Journear's identity configuration: check it with [identity-signing-key-compromised](#identity-signing-key-compromised) in mind.

   ```sh
   curl -s <apiUrl>/v1/governance | jq '{paused, keyChanges, issuers, updater}'
   ```

**Verify**

- The key change is cancelled or the key removed; the next run resolves the alert.

**Follow-ups**

- Record how an identity kid reached the chain in the post-mortem.

**Refs:** [`docs/identity-token-spec.md#jwks-and-discovery`](identity-token-spec.md#jwks-and-discovery), [`apps/watchdog/README.md#what-a-run-does-every-5-min`](../apps/watchdog/README.md#what-a-run-does-every-5-min), D212 (`docs/decisions.md`) · **See also:** [forged-key-change](#forged-key-change), [forged-active-key](#forged-active-key), [unverifiable-key-change](#unverifiable-key-change), [identity-signing-key-compromised](#identity-signing-key-compromised)

## Incident playbooks

<a id="home-budget-high"></a>

### Passport Home's daily derive budget reached 80%

`home-budget-high` · warning

A `home_budget_high` security event: a day's Passport Home derives reached 80% of `homeDerivesPerDay` (default 500).

**Signals**

- A `home_budget_high` row in the admin's Security & monitoring, emailed by the feed (one a day; counts only).

**Impact**

- At the ceiling Passport Home derives answer `429 home_busy` until the next UTC day. Partner logins and owner actions are on other pools and unaffected. Where links aren't open, identities not otherwise known can use only 20% of it.

**Steps**

1. **Tell real use from abuse** (who: the Tech Lead). Read the day's `home_usage` row in the API's D1: `derives` and `unrecorded` (derives held to the 20% share). Compare with the partner shutdowns you know of.

2. **Raise or stop it** (who: the Tech Lead). Real demand: raise `homeDerivesPerDay` in the manifest, regenerate and redeploy the API, and check the Home key's allowance. Abuse or a compromise: set it to `0`, which stops every Home derive until it is raised again.

**Verify**

- The next day's `home_usage` row stays under the ceiling, or Passport Home derives answer again after the ceiling was raised.

**Follow-ups**

- If real demand keeps reaching it, raise the Home key's allowance with the ceiling.

**Refs:** [`docs/operations.md#hana-home-derive-deploy`](operations.md#hana-home-derive-deploy), D541 (`docs/decisions.md`) · **See also:** [relayer-key-stolen](#relayer-key-stolen)

<a id="near-relay-budget-high"></a>

### The NEAR relay's daily budget reached 80%

`near-relay-budget-high` · warning

A `near_relay_budget_high` security event: a day's NEAR relay spend (gas and activations paid for Journear's NEAR wallets) reached 80% of `near.relay.dailyBudgetNear` (sandbox-dev 5 NEAR).

**Signals**

- A `near_relay_budget_high` row in the admin's Security & monitoring, emailed by the feed (one a day; amounts only).

**Impact**

- At the budget every relay and activation answers `503 relay_budget_exhausted` until 00:00 UTC; an app at its own day budget (`appDailyBudgetNear`) answers `429 app_budget_exhausted`. Logins, owner actions and Passport Home are on other accounts and unaffected.

**Steps**

1. **Tell real use from abuse** (who: the Tech Lead). In the API's request logs, count `/v1/near/relay` and `/v1/near/activate` answers per app (`appId`) for the day. One app far ahead of the others, or many activations without relays, points at a leaked publishable key or many sybil sign-ins.

2. **Raise or stop it** (who: the Tech Lead). Real demand: raise `near.relay.dailyBudgetNear` (and fund the relay account to at least `inFlightNear + lowBalanceNear + dailyBudgetNear`), regenerate and redeploy the API. Abuse: lower that app's limits, set `near.relay.receivers` to `[]`, or delete the `NEAR_RELAY_KEYS` secret to stop every relay at once.

**Verify**

- The next day's spend stays under 80%, or relays answer again after the budget was raised.

**Follow-ups**

- If one app keeps causing it, suspend the app or rotate its publishable key.

**Refs:** [`docs/operations.md#near-relay-meta-transactions-d730d739`](operations.md#near-relay-meta-transactions-d730d739), D736 (`docs/decisions.md`) · **See also:** [near-relay-balance-low](#near-relay-balance-low)

<a id="near-relay-balance-low"></a>

### The NEAR relay account is running low

`near-relay-balance-low` · warning

A `near_relay_balance_low` security event: the hourly check found `near.relay.account` below `near.relay.lowBalanceNear` (2 NEAR, sandbox-dev too), or missing.

**Signals**

- A `near_relay_balance_low` row in the admin's Security & monitoring, emailed by the feed (one a day; the account and its balance).
- `502 near_rejected` from `/v1/near/relay` with `near_relay_balance_short` in the API log (the relays in flight outgrew the balance).

**Impact**

- Relays and activations fail (`502 near_rejected`) once the account can no longer cover the relays in flight; their budget reservation is kept. Nothing else uses this account.

**Steps**

1. **Check the account** (who: the Tech Lead). Look at the relay account on a testnet explorer: a steady drain matching the day's relays is use; a single large transfer out means a relay key leaked (the keys are full-access): then delete it at once (docs/operations.md "NEAR relay", the runbook).

2. **Top it up** (who: the Tech Lead). Send testnet NEAR from a funded testnet account (never a mainnet one): `near tokens <funded testnet account> send-near <near.relay.account> '5 NEAR' network-config testnet sign-with-legacy-keychain send`, to at least `inFlightNear + lowBalanceNear + dailyBudgetNear`.

**Verify**

- The next hourly check writes no event, and relays answer 200 again.

**Follow-ups**

- If the account was missing, re-create it and re-add the keys (`near-relay-keys`), then re-upload `NEAR_RELAY_KEYS`.

**Refs:** [`docs/operations.md#near-relay-meta-transactions-d730d739`](operations.md#near-relay-meta-transactions-d730d739), D736 (`docs/decisions.md`) · **See also:** [near-relay-budget-high](#near-relay-budget-high)

<a id="evm-relay-paused"></a>

### Gas sponsorship is paused or slow

`evm-relay-paused` · critical

An `evm_relay_stuck` security event, or the System status tile “Gas sponsorship” saying “Paused: needs a person” or “Paused: needs money”: the relayer that pays users' gas stopped, turned a user's action away for a reason on our side, or has a transaction waiting too long.

**Signals**

- The tile “Gas sponsorship (Base Sepolia)” on System status says “Paused: needs a person” or “Paused: needs money”, with why in one sentence and numbered steps; or its “Waiting to go through” line is amber.
- An `evm_relay_stuck` row in the admin's security events, emailed by the feed (at most one an hour per network), with one of: `halted` (the relayer stopped itself; `haltCode` the network's refusal), `rejected` (a refusal on our side turned a user's action away), `oldestPendingMs` or `oldestUnacceptedMs` over 2 minutes (the oldest transaction not on the network, or not taken by any node), or a send still unsettled after 10 minutes.
- An `evm_relay_stuck` row with `rejected: gas_limit` and `gas model: yes` (its own row, at most one an hour per network): the network refused the gas Journear set for a user's action. The relayer does not pause for it and the user is not charged; it is a fault in Journear's gas settings or formula.

**Impact**

- While it is paused gas sponsorship is stopped for everyone: apps tell their users the offer is paused. Nothing is lost and no money moves by itself; transactions already sent are still looked after.
- How urgent: soon, not an emergency, unless the reason says the relayer's key is being used somewhere else: then at once.

**Steps**

1. **Read the tile** (who: anyone). Open System status. The tile says why in one sentence and what to do as numbered steps. The code for engineers under it (for example `relayer_cannot_send · insufficient_funds`) is what to quote to an engineer.

2. **Do the steps** (who: the Tech Lead). Follow the numbered steps on the tile. Most often the relayer wallet is out of its test coins (test ETH; test S on Sonic testnet): first open the wallet on the block explorer, and if money went out in transfers nobody at Journear made, stop and tell an engineer now (the next step); otherwise send the amount the tile names to its address from the faucet the tile names (a Base Sepolia faucet; the Sonic testnet faucet on Sonic testnet), once (the tile's balance can be up to 30 s old: press Check again on the tile to see the new amount, never send twice). It restarts by itself within 2 minutes of the money arriving (D890, where the settings switch it on), and the tile then says “Restarted by itself after a refill”: you don't need to press Resume. Press Resume on the Gas sponsorship page only when the tile says it can't or hasn't restarted by itself (it already restarted by itself 3 times today, it ran out again within 30 minutes of restarting by itself, the relayer saw another problem during the pause, restarting by itself is switched off in the settings, there is no second network server from another provider, the two network servers don't agree about the wallet, or the tile names another thing holding it back), after the same check of the wallet; if Resume says no, ask an engineer. Every tool there asks for a note, says what it will do before it does it, and is recorded in the audit log.

3. **If the key may be someone else’s, the engineer first** (who: the Tech Lead). If the box says the key may be used by someone else (a slot used by a transaction Journear didn't send, a gap, more transactions than the relayer sent, the network saying another sender holds its numbers, or a program attached to the relayer wallet, D890 review): don't send money to the wallet; tell an engineer now. The engineer follows “A relayer key leaked” in the runbook (gas sponsorship off, the money moved out, the key replaced), then uses the slot tools under Advanced. Press Resume only when the engineer says the key is safe or replaced: the page asks you to confirm that, also when such a sign was seen after a pause that started for another reason. Your tick is your own recorded statement, not a second person's approval.

4. **Ask an engineer when the steps say so** (who: the Tech Lead). If the records disagree (a bug), or Resume keeps being refused for the same reason, stop and ask an engineer. The relayer refuses anything unsafe itself; never work around a refusal.

5. **Not paused, only slow or one refusal** (who: anyone). With no pause, a transaction waiting over 2 minutes usually means the network is busy: the relayer raises its fee every minute and it clears by itself. With `rejected` only, check the wallet's balance on the tile. If either lasts an hour, ask an engineer to look. With `receiptsUnread` or `receiptsDeferred` above 0 two hours running, ask an engineer: those sends can't be closed. `receiptsUnread`: the network's read service isn't answering our checks; the engineer checks that the provider behind `EVM_SPONSOR_RPC_<chainId>` answers batches of 20 receipt reads, about 20 a second. `receiptsDeferred`: the cron had no room left to check them; the engineer checks the cron's call budget (docs/operations.md, the API cron's call budget).

6. **A gas refusal (`gas model: yes`)** (who: the Tech Lead). Nothing to fund and nothing to resume: give an engineer the time and the network. The engineer compares the refused transactions' gas (the relayer's records, `evm_sponsor_sends.gas_limit`) with the network's limits and the manifest's `maxGasPerTx`, and fixes the gas settings or the formula (apps/api/src/evm/op-fee.ts). Until then those actions keep being turned away with “couldn't send this right now”.

**Verify**

- The tile says “Working”, and the next sponsored action goes through.

**Follow-ups**

- If the wallet ran out of money, check whether the daily budget or the low-balance line in the settings should be higher.

**Refs:** [`docs/operations.md#gas-sponsorship-in-the-admin-portal-d843`](operations.md#gas-sponsorship-in-the-admin-portal-d843), [`docs/operations.md#the-relayer-what-it-does-when-it-stops-what-to-do-d851-built-not-live`](operations.md#the-relayer-what-it-does-when-it-stops-what-to-do-d851-built-not-live), D843 (`docs/decisions.md`), D851 (`docs/decisions.md`) · **See also:** [evm-relay-balance-low](#evm-relay-balance-low), [evm-relay-slot-taken](#evm-relay-slot-taken), [evm-relay-auto-resumed](#evm-relay-auto-resumed)

<a id="evm-relay-auto-resumed"></a>

### Gas sponsorship: restarted by itself after the relayer wallet was refilled

`evm-relay-auto-resumed` · info

An `evm_relay_auto_resumed` security event: the relayer had paused because its wallet was out of money, the wallet then had enough again, and the relayer restarted itself after checking the network (with a second network endpoint) found nothing else wrong.

**Signals**

- An `evm_relay_auto_resumed` row in the admin's security events, emailed by the feed (one per restart: the network, the time, and how many times it restarted by itself that UTC day).
- On the Gas sponsorship page, the staff log's newest line: “Restarted by itself after a refill”, by the relayer itself, with what it saw (the balance, the network's counts, the block) in its note.

**Impact**

- Nothing is wrong if someone at Journear just sent money to the relayer wallet: gas sponsorship works again.
- How urgent: look today. If nobody at Journear sent that money, someone else did (anyone can send money to a wallet): that is harmless in itself, but say so to an engineer.

**Steps**

1. **Check who sent the money** (who: anyone). Ask in the team who sent test ETH (or test S on Sonic testnet) to the relayer wallet. If it was one of us, there is nothing more to do.

2. **Check the wallet’s transactions** (who: anyone). On the Gas sponsorship page, open the relayer wallet on the block explorer. The money that went out should be Journear's own sponsored actions (many small transactions). If money went out in transfers nobody at Journear made, tell an engineer now: the engineer follows “A relayer key leaked” in docs/operations.md.

3. **If it keeps happening** (who: the Tech Lead). It restarts by itself at most 3 times a UTC day, never when it ran out again within 30 minutes of the last time, and never after another problem was seen during the pause: then it waits for a person. If it runs out every day, keep more in the wallet, or check whether the daily budget is right.

**Verify**

- The tile says “Working”, and the next sponsored action goes through.

**Follow-ups**

- If the money came from outside Journear, note it in the decision log.

**Refs:** [`docs/operations.md#the-relayer-what-it-does-when-it-stops-what-to-do-d851-built-not-live`](operations.md#the-relayer-what-it-does-when-it-stops-what-to-do-d851-built-not-live), D890 (`docs/decisions.md`), D851 (`docs/decisions.md`) · **See also:** [evm-relay-paused](#evm-relay-paused), [evm-relay-balance-low](#evm-relay-balance-low), [relayer-key-stolen](#relayer-key-stolen)

<a id="evm-relay-balance-low"></a>

### Gas sponsorship: the relayer wallet is running low

`evm-relay-balance-low` · warning

An `evm_relay_balance_low` security event, or the tile saying “Low on money”: the relayer's wallet holds less than `lowBalanceEth` (sandbox-dev on Base Sepolia: 0.05 test ETH; on Sonic testnet the agreed line is 2 test S), or too little to cover three times over everything in flight plus the next action.

**Signals**

- The tile “Gas sponsorship” says “Low on money”.
- An `evm_relay_balance_low` row in the admin's security events, emailed by the feed (one a day per network: the wallet, its balance, the low line, and `neededWei` when it fired at a send).

**Impact**

- Below the cover for what is in flight, new actions are already turned away (users read “paused”), so the wallet never runs dry by itself. Above it, nothing stops yet.
- How urgent: today.

**Steps**

1. **Check it is ordinary use** (who: anyone). On the Gas sponsorship page, open the relayer wallet on the block explorer. Many small transactions to users' accounts is ordinary use. A large transfer out that nobody at Journear made means the key leaked: tell an engineer at once.

2. **Add test coins** (who: the Tech Lead). Send test ETH from a Base Sepolia faucet (docs.base.org, “Network faucets”), or on Sonic testnet test S from the Sonic testnet faucet (testnet.soniclabs.com/account), to the relayer wallet's address shown on the tile: at least the low line plus a day's budget (sandbox-dev on Base Sepolia: 0.07 test ETH). Never send real money.

**Verify**

- The tile's “Money in the wallet” line shows the new amount and the state is “Working”; sends go through again within 30 seconds.

**Follow-ups**

- If it runs low every day, raise the amount you keep in it, or ask whether the daily budget is right.

**Refs:** [`docs/operations.md#gas-sponsorship-in-the-admin-portal-d843`](operations.md#gas-sponsorship-in-the-admin-portal-d843), D843 (`docs/decisions.md`), D836 (`docs/decisions.md`) · **See also:** [evm-relay-paused](#evm-relay-paused), [evm-relay-budget-high](#evm-relay-budget-high)

<a id="evm-relay-budget-high"></a>

### Gas sponsorship: today's budget is nearly used up

`evm-relay-budget-high` · warning

An `evm_relay_budget_high` security event: today's reservations for sponsored gas reached 80% of `dailyBudgetEth` on a network (sandbox-dev on Base Sepolia: 0.02 test ETH).

**Signals**

- An `evm_relay_budget_high` row in the admin's security events, emailed by the feed (one a day per network).
- The tile's “Spent today” line in amber (80%) or red (all of it).

**Impact**

- At the budget, new sponsored actions are turned away until 00:00 UTC; an app at its own day budget is turned away before that. Nothing else is affected.
- How urgent: today, if users need it today.

**Steps**

1. **Tell real use from abuse** (who: anyone). On the Gas sponsorship page, look at which app the waiting transactions belong to. A demo or a busy day is real use. One app far ahead of the others, or many users nobody knows, points at a leaked publishable key.

2. **Raise it or stop it** (who: the Tech Lead). Real use: it starts again at 00:00 UTC; to raise it, an engineer changes `dailyBudgetEth` in the settings and deploys (keep the wallet funded to match). Abuse: ask an engineer to take the app off the gas sponsorship list, or suspend the app.

**Verify**

- The next day's spend stays under 80%, or sponsored actions go through again after the change.

**Follow-ups**

- If one app keeps causing it, talk to the partner.

**Refs:** [`docs/operations.md#gas-sponsorship-in-the-admin-portal-d843`](operations.md#gas-sponsorship-in-the-admin-portal-d843), D843 (`docs/decisions.md`), D836 (`docs/decisions.md`) · **See also:** [evm-relay-balance-low](#evm-relay-balance-low)

<a id="evm-relay-receipt-odd"></a>

### Gas sponsorship: a payment looked wrong

`evm-relay-receipt-odd` · warning

An `evm_relay_receipt_odd` security event: a confirmation from the network provider didn't fit what was reserved (a broken or lying provider), so the transaction was counted at the most it could cost. With `price above max fee: yes` in its details: the network reported a higher price than the relayer's own limit for that transaction; billing used the limit; likely a misreporting node.

**Signals**

- An `evm_relay_receipt_odd` row in the admin's security events, emailed by the feed (at most one an hour per network, and one more for the `price above max fee` kind).

**Impact**

- Nothing stops, and no money was lost because of it: the budget counts the most that transaction could have cost. Billing records show the counted amount.
- With `price above max fee: yes`: no money was lost either. A transaction can never be charged more than the relayer's own limit for it, so billing used that limit; the provider (or the node behind it) reported the price wrong.
- How urgent: this week. Once is a curiosity; many in a day is a problem for an engineer.

**Steps**

1. **Note when and how often** (who: anyone). Look at the event's details (network, hour) and whether more arrive. Note the time.

2. **Ask an engineer** (who: the Tech Lead). Give an engineer the time and the network. The engineer compares the transaction on the block explorer with the API's records (`evm_sponsor_sends`) and checks the network provider (the secret `EVM_SPONSOR_RPC_<chainId>`), replacing it if it misbehaves.

**Verify**

- No further events of this kind after the engineer’s fix.

**Follow-ups**

- If the network provider gave wrong answers, the engineer may change the read provider (docs/operations.md, step 9).

**Refs:** [`docs/operations.md#gas-sponsorship-in-the-admin-portal-d843`](operations.md#gas-sponsorship-in-the-admin-portal-d843), D843 (`docs/decisions.md`), D847 (`docs/decisions.md`), D848 (`docs/decisions.md`) · **See also:** [evm-billing-late](#evm-billing-late)

<a id="evm-billing-late"></a>

### Gas sponsorship: a billing record is late

`evm-billing-late` · warning

An `evm_billing_late` security event: a finished sponsored send has no billing record, or records haven't reached the usage ledger, after an hour; or (`quarantined`) the ledger refused a record on its own, which is set aside so the others still copy.

**Signals**

- An `evm_billing_late` row in the admin's security events, emailed by the feed, with its counts (`quarantined`: records the ledger refused, set aside).

**Impact**

- Users are not affected. Until it is fixed, that transaction is missing from the records partners could later be billed from; it is kept in the API and copied again.
- How urgent: before the next monthly statement.

**Steps**

1. **Check the ledger is reachable** (who: anyone). Open System status: the usage ledger tiles under Data should be OK. If the ledger is down, the records go through once it is back.

2. **Ask an engineer for a set-aside record** (who: the Tech Lead). With `quarantined` above 0, or when the event repeats with the ledger working, give an engineer the event's details. The engineer looks at the set-aside rows in `evm_sponsor_billing` (`quarantined_at`) and why the ledger refused them.

**Verify**

- No new events of this kind, and the record shows in the ledger.

**Follow-ups**

- None.

**Refs:** [`docs/operations.md#gas-sponsorship-in-the-admin-portal-d843`](operations.md#gas-sponsorship-in-the-admin-portal-d843), D843 (`docs/decisions.md`), D852 (`docs/decisions.md`) · **See also:** [evm-relay-receipt-odd](#evm-relay-receipt-odd)

<a id="evm-relay-slot-taken"></a>

### Gas sponsorship: a payment slot was used by another transaction

`evm-relay-slot-taken` · critical

An `evm_relay_nonce_taken` security event: a slot (the relayer's transaction number) was closed as “used by something else”: a transaction the relayer didn't send used it, so someone else has used the relayer's key; the user's action didn't run and its reservation was kept as the cost.

**Signals**

- An `evm_relay_nonce_taken` row in the admin's security events, emailed by the feed.
- Before it, the tile “Gas sponsorship” paused with “used up on the network by a transaction the relayer didn't send”, and a staff member closed that slot.

**Impact**

- The relayer's key is in someone else's hands: they can spend what is in the relayer's wallet (test coins only: test ETH, test S). Users' own accounts are not at risk: the key can only pay fees.
- How urgent: at once.

**Steps**

1. **Treat the key as leaked** (who: the Tech Lead). Ask an engineer to follow “A relayer key leaked” in docs/operations.md now: gas sponsorship is switched off, the money left in the wallet is moved out, and a new key is made.

2. **Find out how it leaked** (who: the Tech Lead). With the engineer: where was the key kept or copied (the `.secrets` folder, the API Worker's secrets, a log or a paste)? Close that first, or the new key leaks the same way.

**Verify**

- With the new key in place, the tile says “Working” and no new event of this kind arrives.

**Follow-ups**

- Record what happened and when in the decision log.

**Refs:** [`docs/operations.md#gas-sponsorship-in-the-admin-portal-d843`](operations.md#gas-sponsorship-in-the-admin-portal-d843), [`docs/operations.md#the-relayer-what-it-does-when-it-stops-what-to-do-d851-built-not-live`](operations.md#the-relayer-what-it-does-when-it-stops-what-to-do-d851-built-not-live), D843 (`docs/decisions.md`), D851 (`docs/decisions.md`) · **See also:** [evm-relay-paused](#evm-relay-paused), [relayer-key-stolen](#relayer-key-stolen)

<a id="near-billing-late"></a>

### NEAR relay: a billing record is late

`near-billing-late` · warning

A `near_billing_late` security event (once a day, with counts): the NEAR relay's billing records are missing, waiting or not yet copied to the usage ledger.

**Signals**

- A `near_billing_late` row in the admin's security events, emailed by the feed, with its counts: `misses`, `parked`, `notFinal`, `unmirrored`, `unrecordedLast`, `uncheckedKeys`.

**Impact**

- Users are not affected: relays go on. The records a later bill to partners would come from may be missing or late.
- How urgent: before the next monthly statement; `misses` and `unrecordedLast` sooner.

**Steps**

1. **Read the counts** (who: anyone). `parked`: records waiting for D1, written by the cron once it works. `unmirrored`: records not copied to the usage ledger an hour on. `notFinal`: records not read back from the chain six hours on. `misses`: a relay may have gone out without a record. `unrecordedLast`: for that many relay keys, the day's last transaction on chain has no record. `uncheckedKeys`: for that many relay keys the daily check couldn't read the nonce since yesterday (the logs say why: `near_billing_nonce_unread`, `near_billing_key_missing`).

2. **Usually wait** (who: anyone). For `parked` and `unmirrored`, check that the usage ledger tiles on System status are OK; they catch up by themselves. For `notFinal` and `uncheckedKeys`, check the NEAR RPC tile; `uncheckedKeys` with `near_billing_key_missing` in the logs means a relay key left the relay account: tell the developer team.

3. **Tell an engineer about misses** (who: the Tech Lead). For `misses` or `unrecordedLast`, tell the developer team with the day: something was sent without a record. `unrecordedLast` checks only the last transaction per key per day, so it is a sign, not a count.

**Verify**

- The next day’s event is gone, or shows only `parked` or `unmirrored` going down.

**Follow-ups**

- None.

**Refs:** [`docs/operations.md#near-relay-billing-records-d863-built-not-deployed`](operations.md#near-relay-billing-records-d863-built-not-deployed), D863 (`docs/decisions.md`) · **See also:** [near-relay-balance-low](#near-relay-balance-low)

<a id="neon-compute-high"></a>

### The usage database’s free monthly allowance is running low

`neon-compute-high` · warning

A `neon_compute_high` security event (once at 70% and once at 90% a month), or the amber or red “Neon compute this month” tile on System status: by our estimate the usage database (Neon's free plan) has used most of its monthly compute-hours.

**Signals**

- A `neon_compute_high` row in the admin's security events, emailed by the feed, with `threshold` (70 or 90), `hoursUsed` and `allowanceHours`.
- The “Neon compute this month” tile on System status amber (70%) or red (90%), or amber with “Counted since <date>” when counting began more than 48 hours into the month (the deploy that turned it on): that month the tile and the alerts know only what was counted since then, so Neon’s own figure is higher and an alert can come late or not at all. A start within 48 hours counts the hours before it as awake, so that month’s figure errs high.
- Neon's own email saying the project has used most of its compute allowance.

**Impact**

- At 100% Neon pauses the database until its next monthly period starts. Logins, wallets and partner apps keep working: they never wait for it. The blocking notices keep going out.
- What stops while it is paused: usage records (each login's record is lost, not kept for later), the security feed and the on-chain watcher emails, gas settlement, the ledger's alerts, statements, reports and exports, the partner console's Usage and Statements pages, and the ledger part of the Support ID lookup.
- How urgent: at 70% within a day or two; at 90% today.

**Steps**

1. **Read the real figure** (who: anyone). Open Neon's console, the project, then Usage (or Billing): it shows the compute-hours used this period and when the period resets. The tile is our own estimate from the times our Workers opened the database; Neon's figure is the one that counts. In the month counting began the tile only knows the days since then. If they differ by more than a few hours otherwise, tell an engineer. Also check the compute's size: its autoscaling minimum and maximum should both be 0.25; if it can grow, the estimate is only a floor.

2. **Check what keeps it awake** (who: anyone). The tile says how many wake-ups there were this month. In Neon's console the compute's graph shows when it ran. Activity every 5 minutes means the admin console is on its 5-minute setting: check that the manifest's `admin.opsEveryMinutes` is 15 (testnet only) and that the admin Worker's triggers are `*/5` and `*/15` (Cloudflare: the admin Worker, Settings, Triggers).

3. **Slow it down for the rest of the month, by hand** (who: the Tech Lead). If it would run out before the period resets: change the admin Worker's 5-minute trigger to every 30 minutes, from apps/admin (or in Cloudflare's dashboard). Never change the `*/15` trigger: the Worker runs every other trigger as the 5-minute job, so the ledger work would stop. Notices, the feed and the watcher then run every 30 minutes until the next deploy of the admin Worker puts the triggers back.

   ```sh
   corepack pnpm exec wrangler triggers deploy --triggers "*/30 * * * *" "*/15 * * * *"
   ```

4. **If it runs out** (who: the Tech Lead). Nothing to repair: logins keep working. Wait for the next period (the database starts again by itself), or ask the user about Neon's paid plan: a decision (D417 keeps personal accounts on free tiers). Once it is back, the feed, the watcher and settlement catch up by themselves; the usage records of the paused days are lost.

**Verify**

- Neon's console shows the compute running again, and System status shows the “Usage ledger (Neon)” tile green.
- The month’s estimate grows by about 2 compute-hours a day or less on a quiet testnet.

**Follow-ups**

- Reading Neon's exact figure through its API needs a Neon API key held by the admin Worker: a decision, not built (docs/operations.md "Neon compute on the free plan").

**Refs:** [`docs/operations.md#neon-compute-on-the-free-plan-d872`](operations.md#neon-compute-on-the-free-plan-d872), D872 (`docs/decisions.md`), D417 (`docs/decisions.md`)

<a id="shared-wallet-policy"></a>

### Auto-approve found on an app that shares a wallet

`shared-wallet-policy` · critical

A `shared_wallet_policy` security event: the hourly check found an auto-approve policy (in force, waiting, or proposed) on an app whose scope is marked as a shared wallet, or on an app the platform created. No Journear tool can put one there, so it was written straight into the database.

**Signals**

- A `shared_wallet_policy` row in the admin's security events, emailed by the feed: the app, and where the policy sits (`source` `policy`, `policy_pending` or `change`).

**Impact**

- On a shared wallet, a policy lets one partner's site approve moves from a wallet every other site on the scope uses too. The vault serves no policy on such an app, so nothing is approved by it, but the database is not as our tools left it.
- How urgent: now.

**Steps**

1. **Remove the policy** (who: anyone). On the app's page in the admin portal, use the kill switch “Remove the policy” (it also cancels a waiting one); an open proposal is cancelled from the app's changes.

2. **Find who wrote it** (who: anyone). Nobody should be able to: find out who has write access to the API’s database and what wrote it (the audit trail shows no write of ours). Treat it as a security incident until it is explained.

**Verify**

- The next hourly check records no new `shared_wallet_policy` event for the app.

**Follow-ups**

- Note what wrote it, and how, in the decision log.

**Refs:** D915 (`docs/decisions.md`), D916 (`docs/decisions.md`) · **See also:** [shared-scope-unmarked](#shared-scope-unmarked), [api-or-cloudflare-compromised](#api-or-cloudflare-compromised)

<a id="shared-scope-unmarked"></a>

### A shared wallet’s mark was removed by hand

`shared-scope-unmarked` · critical

A `shared_scope_unmarked` security event: the ledger says a scope was marked as a shared wallet, but its row no longer is (or is gone). The mark is one way in every Journear tool, so it was undone straight in the database.

**Signals**

- A `shared_scope_unmarked` row in the admin's security events, emailed by the feed: the scope, the ledger row of its mark (`markSeq`), and whether the scope's row is still there.

**Impact**

- While the mark is off, the rules for a shared wallet (no auto-approve on its apps) are held only by the hourly check, which still counts the scope as marked from the ledger.
- How urgent: now.

**Steps**

1. **Find who undid it** (who: anyone). Nobody should be able to: find out who has write access to the API’s database and what changed the row. Treat it as a security incident until it is explained.

2. **Set the mark back** (who: anyone). Mark the scope as shared again from any of its apps' pages in the admin portal (“Shared wallet” → “Mark the scope as shared”), after removing any policy the check reports.

**Verify**

- The scope's apps show “Shared wallet” again, and the next hourly check records nothing new for it.

**Follow-ups**

- Note what undid it, and how, in the decision log.

**Refs:** D915 (`docs/decisions.md`), D916 (`docs/decisions.md`) · **See also:** [shared-wallet-policy](#shared-wallet-policy), [api-or-cloudflare-compromised](#api-or-cloudflare-compromised)

<a id="link-lookup-volume"></a>

### Many look-ups of one network’s people across its apps

`link-lookup-volume` · warning

A `link_lookup_volume` security event: an owner of a network's organisation looked up more than 30 people across the organisation's apps in a clock hour (`member_hour`, filed under no organisation: an owner's limits follow them across organisations), or the organisation's owners more than 200 in a UTC day (`org_day`) or 500 in a week (`org_week`), in the partner console (“This person on your apps” and the search by an app's ID). It is an alert, written once a window (a failed write is retried by the next look-up), not a refusal: the limits (60 an hour and 300 a day per owner, 1 000 a day per organisation) refuse past them on their own.

**Signals**

- A `link_lookup_volume` row in the admin's security events, emailed by the feed: `limit` (`member_hour`, `org_day` or `org_week`), the window's start and length, the threshold; an organisation's on the organisation, an owner's with `memberId` and `crossedInOrg` (the organisation whose look-up crossed it).

**Impact**

- Each look-up shows one person's User ID and Support ID on every app of the network: the mapping per-app IDs keep from partners. Many look-ups can mean someone is building a table to hand out (the network agreed not to give one partner another partner's ID), or an owner's account is being used by someone else.
- How urgent: today.

**Steps**

1. **See what was looked up** (who: anyone). In the admin portal's Audit log, filter by action `users.link_view` and the organisation, or for an owner by their actor id (every organisation their look-ups touched): who looked, when, which app's code matched, and the person's audit reference (`lr1_…`, never their ID; a Support ID lookup of a person shows theirs). Each row was written before its answer; refusals have a row too (a run of refused ones, one row an hour).

2. **Ask the network** (who: anyone). Contact the organisation's security contacts (not through the account that looked) and ask what the look-ups were for. Support work for one person needs a handful, not dozens.

3. **If it isn’t theirs** (who: anyone). Freeze the organisation (look-ups stop at once: a frozen organisation gets none, each refusal recorded), or disable the member (their sessions end at once). The limits keep refusing past 60 an hour per owner and 1 000 a day per organisation meanwhile.

**Verify**

- No further `link_lookup_volume` row for the organisation or the owner in the next windows, and the audit shows look-ups at the usual rate.

**Follow-ups**

- Note the cause and what was done in the decision log; if the network needs more for real support work, raise the thresholds there first.

**Refs:** D913 (`docs/decisions.md`), D925 (`docs/decisions.md`) · **See also:** [api-or-cloudflare-compromised](#api-or-cloudflare-compromised)

<a id="platform-quota"></a>

### A network’s platform key reached a limit

`platform-quota` · warning

A `platform_quota` security event: a network's backend, signing with its platform key, was refused by one of its organisation's limits for the first time in a clock hour (`limit`: `platform:creations:hour` or `:day` for new apps, `platform:proposals:hour` or `:day` for web addresses asked for, `platform:keys:hour` or `:day` for publishable keys, `platform:suspensions:hour` for suspensions, `platform:key-revokes:hour` for publishable key revocations, `platform:breaker_org` or `platform:breaker_global` for web address removals, `platform:budget_kill` for an organisation's off-switch budget (about 13 a minute, repeats that change nothing included), `platform:kill_orgs` when more than 20 organisations' off switches arrive in a minute, `kill:minute` or `kill:day` for a key whose kill-switch reserve is used up too; the key in `keyId`). It is written once an hour per limit; the requests past the limit were refused (`429 rate_limited`), nothing was written for them.

**Signals**

- A `platform_quota` row in the admin's security events, emailed by the feed: the organisation, `limit`, `keyId` and the hour (`windowStart`). The organisation's Platform keys panel lists the calls (Activity) with the refused ones as “Limit reached”.

**Impact**

- For the creation, address and key-creation limits: the network can’t create apps, ask for web addresses or make publishable keys until the window passes. Its apps keep working, and its off switches don’t count against those limits.
- For `platform:suspensions:hour`, `platform:key-revokes:hour`, `platform:breaker_*`, `platform:budget_kill`, `platform:kill_orgs` or `kill:*` the network’s own off switches were refused: its owners can still stop things in the partner portal, and staff here. Other organisations can’t cause these for it (each org’s first 5 removals an hour pass the global count, and each org’s off-switch budget is its own, D935), except `platform:kill_orgs`, which means more than 20 organisations’ off switches arrived in a minute: check that no more than 20 have the platform switched on; a `platform:breaker_global` means several organisations removed web addresses at once: look at each one’s Activity.
- A burst can be a normal onboarding day, a bug in the network’s backend retrying, or someone else using its key.
- How urgent: today.

**Steps**

1. **See what the key did** (who: anyone). Open the organisation in the admin portal: the Platform keys panel's Activity shows each call (when, what, which app, the result, the caller's network) and the Platform queue shows the web addresses waiting. Many new apps or web addresses nobody announced to you, or calls from an unusual network, point at a stolen key.

2. **Ask the network** (who: anyone). Contact the organisation's security contacts (not through the key's own backend) and ask whether the burst was theirs.

3. **If it isn’t theirs** (who: anyone). Stop the key on the Platform keys panel (it stops at once, and every web address it asked for that still waits is cancelled with it), or switch the platform off for the organisation. Cancel any waiting web address you don’t trust from its app’s page.

4. **If it is theirs and they need more** (who: anyone). The Tech Lead raises the organisation's `platform_orgs.max_apps`, `creations_per_day` or `proposals_per_day` by a reviewed D1 write (docs/operations.md “Platform app operations”). The hourly limits are fixed in code.

**Verify**

- No further `platform_quota` row for the organisation in the next hours, and the Activity shows calls at the usual rate.

**Follow-ups**

- Note the cause in the decision log if a limit was raised.

**Refs:** D929 (`docs/decisions.md`), D930 (`docs/decisions.md`), D935 (`docs/decisions.md`), [`docs/operations.md#platform-app-operations-hot-db-migration-0033-d929`](operations.md#platform-app-operations-hot-db-migration-0033-d929) · **See also:** [platform-auth-failures](#platform-auth-failures)

<a id="platform-auth-failures"></a>

### Many failed requests for one platform key

`platform-auth-failures` · warning

A `platform_auth_failures` security event: ten or more requests in a minute named one network's platform key (`keyId`) but failed its signature check. Written once an hour per key. Failed requests are only counted, never stored: they aren't in the Activity.

**Signals**

- A `platform_auth_failures` row in the admin's security events, emailed by the feed: the organisation, `keyId`, `failures` and the hour. The API's request log has `event: "platform"` lines with status 401 and the key id, and their IP prefix.

**Impact**

- Someone has the key’s id but not its private key (the id is not secret), or the network’s request signer is broken (a wrong clock, a changed body, a DER signature sent as it is).
- A flood from one network can hold that key’s ordinary calls out from the same network for a while (docs/security.md, “Platform API”); its other networks are unaffected.
- How urgent: today; now if the key’s own calls are failing too.

**Steps**

1. **See where they come from** (who: anyone). In the API’s request log, filter `event: "platform"` with status 401 and the key id: the IP prefixes and the reasons (`bad_signature`, `not_in_force`, `malformed_signature`). One prefix that is the network’s own usually means a broken signer.

2. **Ask the network** (who: anyone). Tell the organisation's security contacts what you see and ask whether their backend is failing. A broken signer is theirs to fix (the reference signer and test vectors in their guide).

3. **If the key may be stolen** (who: anyone). A failed signature can’t act, so nothing was done with the key by these requests. If the network also sees calls it didn’t make in the Activity, stop the key on the Platform keys panel and have the network register a new one.

**Verify**

- No further `platform_auth_failures` row for the key in the next hours.

**Follow-ups**

- If a shared egress address was the cause, remind the network that a production backend needs a dedicated egress IP (docs/operations.md “Platform API”).

**Refs:** D927 (`docs/decisions.md`), D930 (`docs/decisions.md`), [`docs/operations.md#platform-api-hot-db-migration-0032-d927`](operations.md#platform-api-hot-db-migration-0032-d927) · **See also:** [platform-quota](#platform-quota)

<a id="home-address-mismatch"></a>

### Passport Home: a wallet’s address differs from Journear’s record

`home-address-mismatch` · critical

A `home_address_mismatch` security event: Passport Home opened a wallet (to show its addresses or to move it) and an address on Journear's record for it differs from the one the wallet itself gives. The person was warned on the page and shown only the wallet's own addresses; where the page couldn't prove the wallet was theirs (an account root's path, or an answer it looked up on NEAR), it stopped and showed nothing.

**Signals**

- A `home_address_mismatch` row in the admin's security events, emailed by the feed: the wallet's scope, the person's Support ID, `chains` (which differ), `outcome` (`shown`: the page went on with the wallet's own addresses; `stopped`: it showed nothing), `path` (`own` or `root`), `source` (`api`: the API's own answer; `near`: one the page looked up on NEAR) and the UTC day. At most one a person, wallet, day and outcome. Never an address.
- A report is not proof of a real difference: any signed-in person can send one for their own wallets (at most two a wallet a day), and a compromised API can forge or drop them. Step 1 (compare the record with the wallet) comes before anything else.
- A report may also arrive from a partner: the warning tells the person to contact the app's support team with their Support ID, and partners are asked to forward such a report to Journear at once with it (docs/integration.md section 4, "Support ID"). Look up the Support ID's `home_address_mismatch` rows; a forwarded report with no row (the page's report was lost or blocked) still starts at step 1.

**Impact**

- Journear's wallet directory (D1) holds an address for this person that isn't their wallet's: an app or a support answer that reads the record could send someone's funds to an address that isn't theirs. It may be a bug in recording addresses, or someone who can write to the API's database or answer for the API.
- Several reports in a short time, or from several wallets, point at the API or its database being changed by someone else.
- How urgent: now.

**Steps**

1. **Compare the record with the wallet** (who: the Tech Lead). In the admin portal's Users screen, find the person by the Support ID and read the wallet's recorded addresses for the chains named. Ask the person (through support, never by asking them to paste an address from elsewhere) to open Passport Home themselves and read the addresses it shows after “Show my addresses”: those are worked out from the wallet itself.

2. **If the record is wrong** (who: the Tech Lead). Look in the `app_changes` and directory history for when that address was written and by which request. One row wrong after a known bug: fix the record and the bug. More than one, or a write nobody can explain: treat it as a compromise of the API or its database (playbook `api-or-cloudflare-compromised`).

3. **If the page stopped (`outcome: stopped`)** (who: the Tech Lead). The page refused to trust an answer it couldn't prove: on an account root's path, or with an answer looked up on NEAR. Check the identity's links on chain (`get_identity`) and whether the NEAR RPC providers agree; a disagreement there is its own incident.

**Verify**

- The record and the wallet agree (the person sees no warning when they open the wallet again), and no further `home_address_mismatch` row for the scope.

**Follow-ups**

- Note the cause and the fix in the decision log; if the database was written by someone else, follow the compromise playbook to its end.

**Refs:** [`docs/operations.md#address-mismatch-reports-hot-db-migration-0037-d967`](operations.md#address-mismatch-reports-hot-db-migration-0037-d967), D967 (`docs/decisions.md`) · **See also:** [api-or-cloudflare-compromised](#api-or-cloudflare-compromised)

<a id="passkey-first-time-high"></a>

### Passkeys: many new passkey sign-ups for one app

`passkey-first-time-high` · warning

A `passkey_first_time_high` security event: in one clock hour an app passed 80% of its limit on first-time passkey sign-ins (a passkey the app has not seen before, or any sign-up). A passkey costs nothing to make, so a script can make “users” without limit; the limit is what keeps that from spending the relayer's NEAR. Written only where passkey sign-in is on (the API's `PASSKEYS` switch, which only sandbox-dev's manifest sets, D972, D1068).

**Signals**

- A `passkey_first_time_high` row in the admin's security events, emailed by the feed: the app, its scope and org, `window` (`hour`), `windowStart`, `max` (the hour's limit) and `thresholdPct` (80). One per app and clock hour. Nothing of a passkey.
- At the limit itself, new passkey sign-ups for the app answer 429 `rate_limited` (reason `passkey_first_time`) until the hour ends; people whose passkey has signed in to the app before are not affected.

**Impact**

- Either the app is growing fast (a launch, a campaign) and real sign-ups are about to be refused for the rest of the hour, or a script is making identities to spend the relayer’s gas and the contract’s storage.
- No wallet is at risk: an identity made this way holds nothing.
- How urgent: today.

**Steps**

1. **Tell growth from a script** (who: the Tech Lead). In the admin portal's usage view for the app, compare the hour's sign-ins with the days before, and ask the partner whether they launched something. Many first-time sign-ins in a short time that the partner can't explain, with none of those people coming back on a later day, is a script. The admin does not show which networks the sign-ins came from.

2. **If it is a script** (who: the Tech Lead). The API already holds each network address to 30 new passkeys an hour by itself. If it goes on, suspend the app's publishable key in the admin portal (`suspend`) and tell the partner; the app's other sign-in methods stop with it, so say so.

3. **If it is real growth** (who: the Tech Lead). Nothing to do within the hour: the limit resets at the next clock hour. The figures live in `apps/api/src/passkey/limits.ts` (`PASSKEY_FIRST_TIME`); raising them is a code change and a deploy, decided by the Tech Lead; the per-app figures are confirmed with each partner at onboarding (docs/decisions.md D972).

**Verify**

- No further `passkey_first_time_high` row for the app in the next hours, or the partner confirms the sign-ups are theirs.

**Follow-ups**

- If the limit was too low for a real launch, record the figure that would have fitted in the decision log.

**Refs:** [`docs/operations.md#passkey-brakes-hot-db-migration-0039-d972`](operations.md#passkey-brakes-hot-db-migration-0039-d972), [`docs/passkey-spec.md`](passkey-spec.md), D972 (`docs/decisions.md`) · **See also:** [near-relay-budget-high](#near-relay-budget-high)

<a id="passkey-verifier-mismatch"></a>

### Passkeys: the contract refused a sign-in the API had accepted

`passkey-verifier-mismatch` · critical

A `passkey_verifier_mismatch` security event: the API checked a passkey sign-in, found it good, paid to relay it, and the contract refused it. The two checks are held to the same test vectors, so this should not happen: either they have drifted apart (a bug, or a contract upgrade the API does not match), or someone has found an input they read differently and is using it to spend the relayer's NEAR. Five for one app in a clock hour stop the app's passkey sign-in for an hour (the Tech Lead, 2026-12-07, D972; on since the contract's passkey refusals are listed in the API, D1003). Written only where passkey sign-in is on (the API's `PASSKEYS` switch, which only sandbox-dev's manifest sets, D1068).

**Signals**

- A `passkey_verifier_mismatch` row in the admin's security events, emailed by the feed: the app, its scope and org, `nearTx` (the refused transaction, public on chain), `overThreshold` (true from the fifth for the app in a clock hour), `threshold` (5) and `stopped`. One per refused transaction. Nothing of the passkey or its proof.
- Three from one network address in a clock hour: that address’s passkey sign-ins answer 429 for an hour.
- `overThreshold: true`: five or more for one app in a clock hour.
- `stopped: true`: this event wrote an automatic stop. The fifth in a clock hour for one app stops its passkey sign-in (503 `passkey_relays_stopped`) for one hour, after which the stop lifts by itself. The app's other sign-in methods go on. Only the contract's own passkey refusals count (`PASSKEY_VERIFIER_PANICS`, generated from the contract's source), and its two refusals about a sign-in's time never do.

**Impact**

- Each one cost the relayer the gas of a failed transaction. Each network address is held to three an hour, and the app stops for an hour at the fifth in a clock hour; after the hour it starts again, so a script with many addresses that has found such an input can spend the relayer’s NEAR again each hour, five failed transactions at a time, until a person writes a stop with no end.
- While the app is stopped (automatically for an hour, or by a person until cleared), its people cannot sign in with a passkey. Nobody loses a wallet: the stop only refuses new sign-ins.
- No wallet is at risk from the mismatch itself: the contract’s check is the one that counts, and it refused.
- How urgent: now when `overThreshold` or `stopped` is true, today otherwise.

**Steps**

1. **Read the refusal** (who: the Tech Lead). Open `nearTx` in a NEAR explorer and read the contract's panic text in the failed receipt. It names the check that refused (the signature, the time, the web address, the record). Only the texts of the contract's passkey check are counted (`apps/api/src/passkey/verifier-panics.ts`, written by `apps/api/scripts/passkey-verifier-panics.ts` from the contract's source, less the two about time; the two about the contract's address list count only after a second look at that list), so the text is always about the passkey. An event whose detail says `counted: false` is an address refusal that was not counted: its `reason` says why, and it blocked and stopped nothing (only the first of an app with a given reason in an hour is emailed, to the security alias; the rest are in the list). If the contract was upgraded and its texts changed, that list is stale: regenerate it and deploy the API.

2. **Find which side is wrong** (who: the Tech Lead). A refusal about the web address or the passkey domain is counted only when two RPC providers, read after the refusal, both still hold that address in force: then the API's address check and the contract's disagree about an address both list, which is a real difference (compare `packages/core` and the contract's `webauthn.rs` on that address, and add it to the shared vectors). Uncounted ones (`counted: false`) are expected for about a minute after the owner removes an address (`address_not_in_force`); any uncounted reason that keeps coming with no owner change behind it needs the same look: read `get_passkey_config` and one of the `nearTx`. Anything about the signature or the proof's bytes is a real difference between the two checks: add the case to the shared vectors (`packages/core/test/vectors/passkey-proof-v1.json`), fix the side that is wrong, and treat repeats from one network as an attack until shown otherwise.

3. **Stop the app by hand if it goes on** (who: the Tech Lead). If the refusals keep coming after the automatic stop lifts and the cause is not yet known, stop passkey sign-in for the app: `corepack pnpm --filter @hana-id/scripts run admin <env> passkey:stop:set --app <app id> --reason "<why>" --remote` shows what it would do, and the same with `--yes` writes it (one row in `passkey_relay_stops` with no end time; docs/operations.md “Passkey brakes”). The reason is required and the partner reads it as typed, in the app's history in their console and in their changes email, as “Journear paused passkey sign-in for this app. Other ways to sign in still work. Reason: <why>”: write it for them, in plain words, with no names of people and nothing secret (one line, 1 to 200 characters). `passkey:stop:list --remote` shows every stop. Tell the partner as well: their people cannot sign in with a passkey until it is cleared; the app's other sign-in methods go on.

4. **Clear a stop, only once the cause is known** (who: the Tech Lead). A stop a person wrote holds until it is deleted. After the cause is fixed or shown harmless: `corepack pnpm --filter @hana-id/scripts run admin <env> passkey:stop:clear --app <app id> --reason "<why>" --remote`, then the same with `--yes`. The reason is required here too and the partner reads it: “Journear turned passkey sign-in back on for this app. Reason: <why>”. An automatic stop ends by itself after an hour and can be cleared the same way sooner (clearing one that has already ended writes no line in the partner's history: nothing was switched back on).

**Verify**

- A passkey sign-in to the app succeeds, and no further `passkey_verifier_mismatch` row follows it.

**Follow-ups**

- Record the cause in the decision log; a real difference between the two checks becomes a shared vector before the fix merges.

**Refs:** [`docs/operations.md#passkey-brakes-hot-db-migration-0039-d972`](operations.md#passkey-brakes-hot-db-migration-0039-d972), [`docs/passkey-spec.md`](passkey-spec.md), D972 (`docs/decisions.md`) · **See also:** [relayer-key-stolen](#relayer-key-stolen), [near-relay-budget-high](#near-relay-budget-high)

<a id="fingerprint-mismatch"></a>

### Instant sign-in: a wallet’s record was withdrawn

`fingerprint-mismatch` · critical

A `fingerprint_mismatch` security event: a vault (or Passport Home) worked out a wallet's address for one chain, found it differs from Journear's record for that chain, and the record was taken out of service (`withdrawn`). That chain of that wallet is no longer shown early at sign-in; nothing else changes, and there is no way to bring the record back but a new generation (decision 3: no staff restore).

**Signals**

- A `fingerprint_mismatch` row in the admin's security events, emailed by the feed: the app (none for Home), the scope, the wallet's Support ID, `chain`, `source` (`vault` or `home`), `sentToPage` (the partner page had been sent the address), `shownInWindow` (the sign-in window showed it), `priorState` and the request id. One per wallet and chain, at most 10 per scope and hour. Never an address.
- Two other levels share this kind: `level: summary` (more than 10 in a scope in the hour: the rest are only in the Workers logs `fingerprint_withdrawal_trail` lines, by Support ID) and `level: pending` (more than 20 reports of records that were never on chain, in a scope in the hour: those are simply deleted and made again by the next sign-in, so it only points at a faulty release or a script).
- A report is not proof: anyone holding a live session on the wallet can send one. It costs that wallet its early display for the chain, nothing more.

**Impact**

- If the record was wrong: the wrong address may have reached the sign-in window (`shownInWindow`) or the partner page (`sentToPage`) for a few seconds before the key arrived and the vault stopped the sign-in. A partner that acted on it before the key confirmed broke the integration rules (docs/integration.md), but find out.
- If the record was right: someone with a session on the wallet (or a faulty vault build) reported falsely, and the wallet lost its early display for that chain.
- Several in a short time point at a faulty release or an attack: past D986’s threshold the scope’s later reports are held (each disputes only its own record), and on a spike across three busy scopes the API switches the env off (playbook `fingerprint-withdrawals-held`).
- How urgent: now when `sentToPage` is true; today otherwise.

**Steps**

1. **Check how many there are** (who: the Tech Lead). Read the env’s records by state. One or two withdrawals over days are expected noise (a person on an old build, a broken device). Many in an hour from one app or one release: look at that release first.

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:status --remote
   ```

2. **One person, or many?** (who: the Tech Lead). Look up the reported wallets by Support ID in the admin portal. New wallets (made in the last days), alike, from one app or one network address: one person making wallets to report them (a report costs only the reporter’s own wallets their early display). Long-standing wallets of different people: a faulty release or a real problem. For one person, nothing more is needed: their reports use up only their own wallets.

3. **If it is one app, switch that app off first** (who: the Tech Lead). Its partner page stops getting early addresses; every other app keeps them. The env’s switch (playbook `instant-signin-stop-sending`) only when several apps or a release are involved.

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> app:settings <app id> --early-addresses off --reason "<why>" --remote
   corepack pnpm --filter @hana-id/scripts run admin <env> app:settings <app id> --early-addresses off --reason "<why>" --remote --yes
   ```

4. **If the partner page had the address** (who: the Tech Lead). With `sentToPage: true`, tell the partner (by the app in the alert) that a wallet's early address was discarded, with the Support ID and the time, so they can check nothing was done with it. A partner page that follows the rules only showed it, marked as not yet confirmed.

5. **Talk to the person if needed** (who: the Tech Lead). Find the person by the Support ID in the admin portal. Their wallet is safe: the record is only a display aid, and every key is worked out fresh at sign-in. Nothing for them to do.

**Verify**

- The record shows `withdrawn` for that wallet and chain, and no further `fingerprint_mismatch` rows arrive from the same app or release.

**Follow-ups**

- If a faulty release caused it, note it in the decision log; the withdrawn records come back only with a new generation (docs/operations.md "Instant sign-in: raising the generation").

**Refs:** [`docs/operations.md#instant-sign-in-hot-db-migration-0040-d982`](operations.md#instant-sign-in-hot-db-migration-0040-d982), [`docs/operations.md#instant-sign-in-raising-the-generation-d982`](operations.md#instant-sign-in-raising-the-generation-d982), [`docs/instant-signin-spec.md`](instant-signin-spec.md), D982 (`docs/decisions.md`) · **See also:** [fingerprint-withdrawals-held](#fingerprint-withdrawals-held), [instant-signin-stop-sending](#instant-signin-stop-sending)

<a id="fingerprint-conflict"></a>

### Instant sign-in: the chain already holds other bytes for a wallet

`fingerprint-conflict` · critical

A `fingerprint_conflict` security event (written by the API's fingerprint write, `POST /v1/wallets/fingerprints`): the chain already held other bytes for a wallet and chain (seen in `get_wallet_fingerprints` before relaying, or the contract answered `different`), meaning an entry with other bytes was written first. The API keeps that chain's row out of service (`refused`), and nobody can change an entry on chain.

**Signals**

- A `fingerprint_conflict` row in the admin's security events: the app, the scope, the chain and the request id. Never an address or an entry.

**Impact**

- Someone who held a session on the wallet before the first honest write wrote other bytes (a poisoned entry), or two builds disagree on how an entry is computed. The wallet’s early display for that chain never works at this generation. Nobody can move funds with it: the key is still worked out fresh at every sign-in.
- How urgent: today; now if several arrive.

**Steps**

1. **Count them** (who: the Tech Lead). One is a single wallet. Several from one release mean the entry computation differs between the vault and the contract: compare the builds against the shared test vectors (packages/core/test/wallet-fingerprint.test.ts). Past 10 in a scope in an hour the rest are folded into one `level: summary` row for that scope and hour.

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:status --remote
   ```

2. **Who wrote the entry on chain** (who: the Tech Lead). Open the signer contract’s transactions in a NEAR explorer and find the `record_wallet_fingerprints` call for that wallet before the alert. Sent by the env’s relayer account (the manifest’s `relayer`): it came through the API (two builds disagree). Sent by any other account: someone wrote straight to the contract with a session on the wallet (a poisoned entry).

3. **One person, or many?** (who: the Tech Lead). Look up the wallets by Support ID in the admin portal. New, alike wallets written by one outside account: one person poisoning their own wallets, which costs only them their early display; nothing more to do. Different people’s long-standing wallets: switch the app off first (its partner page stops getting early addresses), and the env (playbook `instant-signin-stop-sending`) only when several apps or a release are involved.

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> app:settings <app id> --early-addresses off --reason "<why>" --remote
   corepack pnpm --filter @hana-id/scripts run admin <env> app:settings <app id> --early-addresses off --reason "<why>" --remote --yes
   ```

4. **Decide on a new generation** (who: the Tech Lead). A refused record can only be replaced by raising the generation (docs/operations.md "Instant sign-in: raising the generation": a release of the contract and the API). Only worth it if many wallets are affected.

**Verify**

- No further `fingerprint_conflict` rows after the cause is fixed.

**Follow-ups**

- Record the cause in the decision log.

**Refs:** [`docs/operations.md#instant-sign-in-hot-db-migration-0040-d982`](operations.md#instant-sign-in-hot-db-migration-0040-d982), [`docs/operations.md#instant-sign-in-raising-the-generation-d982`](operations.md#instant-sign-in-raising-the-generation-d982), [`docs/instant-signin-spec.md`](instant-signin-spec.md), D982 (`docs/decisions.md`) · **See also:** [instant-signin-stop-sending](#instant-signin-stop-sending)

<a id="fingerprint-withdrawals-held"></a>

### Instant sign-in: reports held

`fingerprint-withdrawals-held` · critical

A `fingerprint_withdrawals_held` security event (D986). Level `scope`: in an hour, more wallets of one scope reported their record wrong than max(5, 1% of the wallets looked up there, counting only lookups that returned a record); only records that were on chain count, each wallet once. From then on each report in that scope turns only its own record `disputed` instead of taking it out of service; everyone else's early display goes on. Level `all_scopes`: reports were held in two or more scopes within an hour, so every scope's reports are now held too (nothing is switched off; lookups and confirms go on). Level `environment`: three scopes, each with at least 50 wallets looked up in the hour, had at least 10% of them reporting (a faulty vault or Home release looks like this): the API switched instant sign-in off and holds every scope's reports. For this switch-off only, a report counts only if its record had been on chain for at least a day (D986, 2026-12-09): reports on younger records still set the scope and `all_scopes` holds, but never switch the env off. Only staff resolve the disputed records and release the hold.

**Signals**

- A `fingerprint_withdrawals_held` row in the admin's security events, emailed by the feed: `level`, the scope (for `scope`), the hour, the scope's reporting wallets (`scopeWallets`), how many of them count towards a switch-off (`scopeSpikeWallets`: records on chain for at least a day), wallets looked up and threshold, the number of spike scopes, whether the switch was turned off, the chain and source of the report that tripped it. Levels `all_scopes` and `environment` name no app or org (they are about the whole env). One per hold: a new hold after a release alerts again.
- `instant-signin:status` lists the scopes whose reports are held, the switch (off, changed by `api`, for `environment`) and the disputed count.
- The Workers logs (API Worker) `fingerprint_withdrawal_trail` lines name each report’s scope, Support ID, chain and outcome (`withdrawn` or `disputed`), never an address.

**Impact**

- Level `scope`: nothing changes for people who don’t report; a reporter loses only their own record’s early display while it is disputed. Nobody loses anything for good: disputed records can be put back.
- Level `environment`: sign-ins work as before, without the early display, until staff turn it on again.
- Either many records were wrong (an attack on the database or both RPC providers, or poisoned entries), or many reports were wrong (a faulty vault or Home release, which shows across busy scopes), or someone used several accounts of their own to report in a scope (each needs its own sign-in and a record written on chain): a scope hold with nothing elsewhere and wallets created recently points at the last, and costs only them.
- In a quiet env (fewer than three apps with 50 wallets signing in an hour) a faulty release is held per scope but not switched off automatically: if several scopes are held at once (level `all_scopes`), switch it off by hand (playbook `instant-signin-stop-sending`). Before any hold starts, up to max(5, 1%) reports per scope were final (withdrawn).
- Young records don’t count towards the automatic switch-off: only reports on records on chain for at least a day do. So in the first day after an env’s first records, even a faulty release across busy apps is only held and alerted, never switched off by the API: if several scopes are held then, switch it off by hand. A `scope` or `all_scopes` alert whose `scopeSpikeWallets` is 0 or low while `scopeWallets` is high means the reported records are young: wallets made in the last day (someone reporting on purpose) or a new env.
- How urgent: now for `environment` or several scopes; today for one scope.

**Steps**

1. **Read the disputed records** (who: the Tech Lead). List them (chain, the state each had, when). Look at which apps and releases the reports came from (the Workers logs `fingerprint_withdrawal` and `fingerprint_withdrawal_trail` lines), at what changed in the last day (a vault or Home deploy, an API deploy, a D1 edit), and, for one scope, whether the wallets are new (made in the last day or two: someone reporting on purpose).

   ```sh
   corepack pnpm --dir apps/api exec wrangler d1 execute <cloudflare.d1Name> --remote --command "SELECT chain, state, prior_state, disputed_at FROM wallet_fingerprints WHERE state = 'disputed' ORDER BY disputed_at"
   corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:status --remote
   ```

2. **If several scopes are held and it looks like a faulty release: switch it off** (who: the Tech Lead). In a quiet env, or in the first day after an env’s first records (young records don’t count towards the automatic switch-off), the API won’t do it by itself. Then stop sending (playbook `instant-signin-stop-sending`).

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:off --reason "<why>" --remote
   corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:off --reason "<why>" --remote --yes
   ```

3. **If the reports were right, or made on purpose by the wallets’ owners: withdraw them** (who: the Tech Lead). Two cases end the same way. The records were wrong (the vaults found other addresses than the records said): treat the cause as its own incident too (playbook `api-or-cloudflare-compromised` when the database was written by someone else). Or one person reported their own wallets on purpose (a scope hold with nothing elsewhere, the wallets new): withdrawing costs only that person, and it uses up their wallets, so the same wallets can’t hold the scopes again next hour. Never put on-purpose reports back. A record that was never on chain is deleted and made again by the next sign-in; the others lose their early display until a new generation. Add `--release` to release the hold in the same step (one transaction, both audit lines); `'*'` for every scope. A scope whose records were disputed only under the env’s `*` hold has no hold of its own: `--release` with its scope id is refused, so use `'*'`. A dry run first without `--yes`.

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:resolve-disputed <scope id> --as withdrawn --release --reason "<why>" --remote
   corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:resolve-disputed <scope id> --as withdrawn --release --reason "<why>" --remote --yes
   corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:resolve-disputed '*' --as withdrawn --release --reason "<why>" --remote
   corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:resolve-disputed '*' --as withdrawn --release --reason "<why>" --remote --yes
   ```

4. **Only for a faulty release, rolled back first: put them back** (who: the Tech Lead). A vault or Home release sent false reports and has been rolled back: put each disputed record back in service. A record that was confirmed comes back as `on_chain`, never straight to `confirmed`: a later sign-in confirms it again before any page gets it; a pending one stays pending. For one wallet only, add its Support ID (with its scope id; not with `--release`). The records reported before the hold stay withdrawn. Never use this for reports someone made on purpose: their wallets could hold every scope again within the hour.

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:resolve-disputed '*' --as restored --release --reason "<why>" --remote
   corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:resolve-disputed '*' --as restored --release --reason "<why>" --remote --yes
   corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:resolve-disputed <scope id> --as restored --support-id <HANA-XXXX-XXXX> --reason "<why>" --remote
   corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:resolve-disputed <scope id> --as restored --support-id <HANA-XXXX-XXXX> --reason "<why>" --remote --yes
   ```

5. **Release the hold (if not released above)** (who: the Tech Lead). Only once nothing there is disputed and the cause is fixed. A scope with `instant-signin:release` (its later reports are taken as final again). `instant-signin:release '*'` releases every hold at once, the env’s and every scope’s, leaving the switch as it is: releasing the env’s alone would be undone at the next report while two scope holds are still fresh. Turning the env on after a switch-off also releases every hold. Each is refused while a record there is disputed. A release is remembered: the hold rules then count only reports made after it, so the hour’s earlier reports can’t set the hold again (the dry run says how many it sets aside).

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:release <scope id> --reason "<why>" --remote
   corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:release <scope id> --reason "<why>" --remote --yes
   corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:release '*' --reason "<why>" --remote
   corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:release '*' --reason "<why>" --remote --yes
   corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:on --reason "<why>" --remote
   corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:on --reason "<why>" --remote --yes
   ```

**Verify**

- `instant-signin:status` shows no held reports (or only those you mean to keep), the switch as you mean it, no disputed record, and no new `fingerprint_withdrawals_held` row in the next hours.

**Follow-ups**

- Record the cause and which way the records were resolved in the decision log. If one person reported on purpose, consider blocking their accounts and note what it cost them.

**Refs:** [`docs/operations.md#instant-sign-in-hot-db-migration-0040-d982`](operations.md#instant-sign-in-hot-db-migration-0040-d982), [`docs/instant-signin-spec.md`](instant-signin-spec.md), D982 (`docs/decisions.md`), D986 (`docs/decisions.md`) · **See also:** [fingerprint-mismatch](#fingerprint-mismatch), [instant-signin-stop-sending](#instant-signin-stop-sending), [api-or-cloudflare-compromised](#api-or-cloudflare-compromised)

<a id="lookup-budget-exhausted"></a>

### Instant sign-in: an app or a person used up the lookup budget

`lookup-budget-exhausted` · warning

A `lookup_budget_exhausted` security event: an app passed its lookups a minute (twice its sign-ins a minute), or a person passed 30 lookups an hour (a member wallet counts as its root). A session key asking more than 3 times is also refused, with a log line only. Past a budget the lookup answers `known: false`: sign-in goes on as before, only without the early display.

**Signals**

- A `lookup_budget_exhausted` row in the admin's security events: `budget` and the hour. For `app`, the app and the scope, one per app and clock hour. For `identity`, no app or scope (one person may sign in through several), at most one per env and clock hour. A used-up `session_key` budget (one tab asking again) raises no alert: it is only in the Workers logs (`wallet_lookup`, code `lookup_budget_session_key`).

**Impact**

- People of that app sign in without the early display while it lasts. Nothing else.
- An app budget used up by real traffic means its sign-in limit is too low; an identity budget used up by one person is a script asking again and again (each lookup needs a fresh sign-in token, so it is the person’s own browser or someone who has their tokens).
- How urgent: today.

**Steps**

1. **Which budget** (who: the Tech Lead). `app`: compare with the app’s sign-ins in the console; if real, raise its plan’s sign-ins a minute. `identity`: one person (a member and its root count as one); look at the Workers logs `wallet_lookup` lines (code `lookup_budget_identity`) for the app and the network addresses calling. No action is needed if it stops.

2. **One person, or many?** (who: the Tech Lead). New, alike wallets from one network address: one person, who only slows their own sign-ins; nothing more to do. Many people of one app: the app.

3. **If it looks like abuse** (who: the Tech Lead). Turn the app’s early addresses off first (its partner page stops getting them; every other app keeps them), and the whole env’s switch only if several apps are involved.

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> app:settings <app id> --early-addresses off --reason "<why>" --remote
   corepack pnpm --filter @hana-id/scripts run admin <env> app:settings <app id> --early-addresses off --reason "<why>" --remote --yes
   ```

**Verify**

- No new `lookup_budget_exhausted` row for the app in the next hours.

**Follow-ups**

- If the budgets are too tight for real traffic, change them (`LOOKUP_*` in apps/api/src/fingerprints/lookup.ts) and note it in the decision log.

**Refs:** [`docs/operations.md#instant-sign-in-hot-db-migration-0040-d982`](operations.md#instant-sign-in-hot-db-migration-0040-d982), [`docs/instant-signin-spec.md`](instant-signin-spec.md), D982 (`docs/decisions.md`) · **See also:** [instant-signin-stop-sending](#instant-signin-stop-sending)

<a id="early-addresses-discarded"></a>

### Instant sign-in: early addresses were sent to a page and then not confirmed

`early-addresses-discarded` · warning

An `early_addresses_discarded` security event: a partner page was sent a wallet's early addresses, and the sign-in then ended some other way than with the key confirming them (a mismatch, a moved path, a failed key check, a timeout or another error). The page was told to discard them. A row with `offeredForCopy: true` is from before quiet sign-in (D1009): until then Journear's own sign-in card could offer a wallet's whole address for copying before the key (D997). The card no longer shows any address, so a current vault never sends such a row; one can still come from a browser tab that was opened before that release.

**Signals**

- An `early_addresses_discarded` row in the admin's security events: the app, the scope, the chains, `sentToPage: true` and `reason` (`mismatch`, `path_moved`, `pairing_failed`, `identity_unchecked`, `timeout` or `other`), and the wallet's Support ID. At most one per wallet, reason and day; past 20 an hour for one app, one `burst` row for that app and hour instead. `mismatch` and `path_moved` rows have 20 an hour of their own per app, so a burst of the other reasons never hides one; past that, a `burst` row of their own (its `reason` is `mismatch` or `path_moved`). A closed tab (`page_closed`) never makes a row alone: only past 20 in an hour for one app, one `burst` row with that reason (many people leaving mid sign-in, worth a look at the app). Only chains the vault's lookup had answered `confirmed` (the only ones ever sent to a page) are taken.
- A row with `sentToPage: false` and `offeredForCopy: true` (D997, removed by D1009): only from a tab still running a vault from before quiet sign-in. The same reasons and limits. It says a copy was OFFERED in that old card, never that one was made. The API still accepts these so that such a tab's report is not lost.

**Impact**

- `mismatch` or `path_moved`: the addresses the page had may have been wrong. A partner that follows the rules only showed them as not yet confirmed and has dropped them; a partner that acted on them early may have used a wrong address.
- Timeouts and errors: usually a slow network; the addresses were most likely right, but were never confirmed.
- A `burst` row: many at once, most likely a faulty release or an outage. A `burst` row whose `reason` is `mismatch` or `path_moved`: more than 20 wallets of one app in an hour were sent an address their key did not confirm; treat it as the mismatch playbook’s many-wallets case.
- With `offeredForCopy` (an old tab only): the person may have a whole address on their clipboard that the key never confirmed. The old card said, in plain words, not to use an address copied just now, and a current vault still shows that notice once if the warning was left owed (for one release). Money is at risk only if they paste it somewhere as a deposit address anyway.
- How urgent: now for `mismatch` and `path_moved`; today otherwise.

**Steps**

1. **A row with `offeredForCopy`** (who: the Tech Lead). It comes from a tab opened before quiet sign-in was released (the card offers no copy any more, D1009). For `mismatch` and `path_moved` follow the next two steps as for a page’s row (the record was wrong, or the wallet changed). There is no partner to tell: the page was sent nothing. If the wallet’s owner writes in (the row has the Support ID), tell them not to use any address copied during that sign-in and to copy it again from the app after signing in. Nothing needs switching off: reloading the page loads the current vault.

2. **Mismatch or moved path** (who: the Tech Lead). Follow the playbook `fingerprint-mismatch` for the same wallet (a `fingerprint_mismatch` row usually comes with it). A moved path with no mismatch means the identity’s links changed during the sign-in, or two providers disagreed: check the identity on chain.

3. **A mismatch with no `fingerprint_mismatch` row** (who: the Tech Lead). The vault’s own withdrawal report was lost (a closed tab, a network failure), so the record the person’s key disagreed with may still be in service. Use `instant-signin:check-record` with the row’s Support ID and the chain only to read the record’s state and that both providers agree. It will most likely print `matches`: that is expected here and is NOT a reason to stop. The record was written the same way in Journear’s database and on NEAR; what disagreed is the person’s key, which the check can’t see. Do not use the `fingerprint-record-unverified` reading of the outcomes for this. If the chain named in the `mismatch` discard is still `on_chain` or `confirmed`, replay the withdrawal as the lost report would have done: a dry run first, then with `--yes` (one audit line). It costs only that wallet its early display for that chain. Already `withdrawn` (or gone): nothing to do.

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:check-record <HANA-XXXX-XXXX> --chain <chain> --remote
   corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:replay <scope id> --support-id <HANA-XXXX-XXXX> --chain <chain> --reason "<why>" --remote
   corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:replay <scope id> --support-id <HANA-XXXX-XXXX> --chain <chain> --reason "<why>" --remote --yes
   ```

4. **Tell the partner** (who: the Tech Lead). For a row with `sentToPage: true` only. Send the app’s contact the time, the chains and the reason, and ask them to confirm their page dropped the addresses.

5. **A burst** (who: the Tech Lead). Turn the app’s early addresses off (or the env’s switch), find the release or outage, then turn them on again.

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> app:settings <app id> --early-addresses off --reason "<why>" --remote
   corepack pnpm --filter @hana-id/scripts run admin <env> app:settings <app id> --early-addresses off --reason "<why>" --remote --yes
   ```

**Verify**

- No further rows from the app after the cause is fixed.

**Follow-ups**

- Note repeated causes in the decision log.

**Refs:** [`docs/operations.md#instant-sign-in-hot-db-migration-0040-d982`](operations.md#instant-sign-in-hot-db-migration-0040-d982), [`docs/instant-signin-spec.md`](instant-signin-spec.md), D982 (`docs/decisions.md`), D997 (`docs/decisions.md`), D1009 (`docs/decisions.md`) · **See also:** [fingerprint-mismatch](#fingerprint-mismatch), [instant-signin-stop-sending](#instant-signin-stop-sending)

<a id="fingerprint-record-unverified"></a>

### Instant sign-in: a wallet record Journear served doesn’t match the one on chain

`fingerprint-record-unverified` · warning

A `fingerprint_record_unverified` security event: in a sign-in's early check, both NEAR providers agreed on a wallet's record for a chain, and the vault said the record the API served for it (its address and salt) didn't match. It is the vault's claim, not proof: check one before acting. Nothing wrong was shown: that chain simply got no early display, and the sign-in itself is unchanged.

**Signals**

- A `fingerprint_record_unverified` row in the admin's security events: the app, the scope, the chain and the wallet's Support ID. One per wallet, chain and served record (a record changed since, or a raised generation, alerts again); past 20 new ones an hour for one app, one `burst` row for that app and hour instead, and each folded report leaves a `fingerprint_unverified_trail` line in the API Worker's logs with its Support ID and chain. Only chains a lookup by that sign-in actually served, in the 10 minutes before, are taken; nothing is written while the environment's switch is off.
- Any signed-in person can make a report about their own wallet, and a linked member about their account root’s wallet: a few rows can be made on purpose. Many from many wallets at once are not.

**Impact**

- One row: that wallet and chain get no early display until the record is put right or the generation is raised. Nothing else.
- Several rows that check out (the row really differs from the chain): the API’s records were changed by something; other things in its database may be too.
- How urgent: today for one row; now if the first checks show real differences.

**Steps**

1. **Check one first** (who: the Tech Lead). Run the read-only check with the alert’s Support ID and always with its `--chain`. It reads the wallet’s record, reads its entry on both NEAR providers, recomputes it, and prints only the record’s state and the outcome (never a salt, an entry or an address). A real difference is ONLY `differs` or `no entry on chain` on a record whose printed state is `on_chain` or `confirmed` (the check marks it “a real difference”); on any other state (pending, refused, disputed, withdrawn) a difference is expected and is not an incident.

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:check-record <HANA-XXXX-XXXX> --chain <chain> --remote
   ```

2. **What each outcome means** (who: the Tech Lead). `matches`: the report was wrong (an old or faulty vault build, or someone reporting on purpose); note it, change nothing. `differs` on an `on_chain` or `confirmed` record: a real difference, go on. `no entry on chain` on an `on_chain` or `confirmed` record: first make sure the command ran against the right env (`<env>`, `--remote`) and its manifest’s providers; if so, a restore from another env or a wrong backup put the row there: a real difference, go on. `generation differs`: the contract and the API are at different generations, a release mismatch, not a record problem: do not switch off for it; raise it with engineering. `providers disagree`: a provider problem, not the record: check again later, and follow `near-rpc-outage` if it lasts.

3. **Only on a real difference: stop** (who: the Tech Lead). Switch the environment off only when the check found a real difference (never on reports alone, nor on `generation differs` or `providers disagree`: a few accounts could otherwise make staff switch the feature off for everyone). Then stop sending (playbook `instant-signin-stop-sending`).

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:off --reason "<why>" --remote
   corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:off --reason "<why>" --remote --yes
   ```

4. **Find the cause** (who: the Tech Lead). The real causes: (1) a release that changed how an entry or a canonical address is computed (the shared vectors would show it: packages/core/test/wallet-fingerprint.test.ts against the deployed builds); (2) a restore of the API’s D1 from another environment or a wrong backup (playbook `instant-signin-after-restore` for the replay); (3) a hand edit past the triggers: check they still exist (`SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'wallet_fingerprints'`), and if they don’t, or nobody made the edit, follow `api-or-cloudflare-compromised`.

5. **Not the salt key** (who: the Tech Lead). `FINGERPRINT_SALT_KEY` cannot cause this alert: each salt is computed once, when the row is made, and stored; changing the key later changes no stored salt. Do not rotate it for this.

**Verify**

- No new rows after the cause is fixed; sign-ins of those wallets show early again after their records are made right (or after a generation raise).

**Follow-ups**

- Note the cause in the decision log.

**Refs:** [`docs/operations.md#instant-sign-in-hot-db-migration-0040-d982`](operations.md#instant-sign-in-hot-db-migration-0040-d982), [`docs/security.md`](security.md), [`docs/instant-signin-spec.md`](instant-signin-spec.md), D982 (`docs/decisions.md`) · **See also:** [instant-signin-after-restore](#instant-signin-after-restore), [api-or-cloudflare-compromised](#api-or-cloudflare-compromised), [instant-signin-stop-sending](#instant-signin-stop-sending), [near-rpc-outage](#near-rpc-outage)

<a id="passkey-removal-disputed"></a>

### Removing a passkey: a user says they did not ask for it

`passkey-removal-disputed` · warning · **planned: not built yet**

A user says a passkey is being removed from their wallet, or was removed, and that they did not ask. Staff can read what the chain says and tell the user what to do; staff cannot stop, undo or hurry a removal, and must never say they can.

**Signals**

- A user writes in after the notice mail (“A passkey is being removed from your wallet on …”), after seeing the waiting removal when they signed in, or after a sign-in with the passkey was refused.
- A partner asks for a user of theirs (the SDK’s account object shows the removal).
- Many at once, through Journear: the env-wide burst alarm (`passkey_removal_burst`, playbook `passkey-removal-burst`) counts every request and cancel Journear relayed, and a cancel by another sign-in than the one that asked.
- Not built yet: nothing in Journear watches the chain for a removal asked straight at the contract with a Google sign-in, so no alert is raised for one (docs/mainnet-readiness.md row 4.30). For that one the user, the notice mail and the sign-in window are the only signals.

**Impact**

- While the removal waits (7 days by default; the env’s `retire_delay_ms`), nothing is lost: the passkey still opens the wallet, and the passkey or any active backup sign-in can stop it.
- Once it is in force, the passkey no longer opens the wallet and nobody can bring it back, staff included. The wallet is still opened by its backup sign-ins.
- If the user did not ask, someone else holds one of the wallet’s sign-ins (most often the mailbox or the Google account of a backup). That sign-in opens the wallet today, whatever happens to the removal: the money is at risk now, not in 7 days.
- How urgent: now. The wait is the user’s time to act, and the other sign-in can move money at any moment.

**Steps**

1. **Read what the chain says** (who: the Tech Lead). Run the read-only command with the wallet’s scope and the passkey’s key id (the 64 hex characters in the wallet’s path, `<scope>#passkey#<key id>#<index>`; support lookup shows the path). It reads both NEAR providers and prints: no removal, or waiting until when and asked by which kind of sign-in (the passkey itself, a Google sign-in, an email sign-in), or in force since when and whether that is final. It sends nothing. If it says NOT CONFIRMED (the providers differ, or the env has one provider), run it again in a minute and give the user no dates until both agree.

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> passkey:removal:show --scope <scope id> --key <key id>
   ```

2. **Tell the user the dates, and never promise an undo** (who: the Tech Lead). Give the user exactly what the command printed: when it was asked, by which kind of sign-in, and when it takes force (or since when it is in force). Say plainly that Journear staff cannot stop a removal, cannot undo one and cannot shorten or lengthen the wait: there is no such command, by design, because only the user opens their wallet. Do not ask for, or accept, a code, a passkey, a password or a recovery phrase.

3. **While it waits: the user stops it** (who: the user). Sign in to the app with the passkey. The waiting removal is shown before the wallet opens: choose “Keep this passkey”. That cancels it at once. Any active backup sign-in can do the same. Passport Home shows it too, with the same button. (The pages are not built yet in this env until passkey sign-in is switched on.)

4. **Then remove the sign-in that asked, and secure it** (who: the user). A removal the user did not ask for was asked with one of their own sign-ins, so someone else can use it. In the same window, remove the sign-in that asked (the command’s “asked by” line says which kind). Then change that mailbox’s or Google account’s password and sign its other devices out. Until that sign-in is removed it can ask again; each request is limited (3 an hour and 6 a day for one wallet through Journear) and each one mails the wallet’s other email sign-ins.

5. **If someone else may hold a sign-in: move the money** (who: the user). Say the line the product says: removing a passkey or a sign-in does not make the wallet safe. A sign-in that someone else holds, or held, may already have opened the wallet, and a session it opened can last up to 7 days. The safe step is to move the money to a new wallet made with sign-ins only the user holds.

6. **If the removal keeps being stopped** (who: the Tech Lead). A known limit (D1062). The user lost the passkey and holds one backup; someone else holds the wallet’s other backup and chooses “Keep this passkey” each time the user asks. A backup can’t remove another backup, and staff can’t either, so nothing inside this wallet ends it. The user still opens the wallet: tell them to move the money to a new wallet made with sign-ins only they hold.

7. **If it is already in force** (who: the Tech Lead). The passkey is gone from this wallet for good. The user signs in with a backup sign-in (the command lists the kinds the wallet has). If the user holds none of them, the wallet cannot be opened by them and Journear cannot open it either: say so, and do not suggest that waiting or a ticket will change it. If the backup that asked is not the user’s, the step above (move the money) can only be done by whoever holds a sign-in.

8. **If many users report it at once** (who: the Tech Lead). Many disputed removals in one app, a `passkey_removal_burst` security event, or the `passkey_removals_high` line in the API Worker’s logs (more than 20 requests an hour or 100 a day through one app) point at one taken-over mail provider or a fault in the app’s pages, not at single users: follow [passkey-removal-burst](#passkey-removal-burst). Stopping passkey relays for the app (playbook `passkey-verifier-mismatch`, “Stop the app by hand”) stops new removal requests made with the passkey’s own proof through that app; it never stops a cancel (the API does not apply the stop to cancels, so the passkey can still keep itself), and it does not stop a backup’s request. Lift the stop as soon as the cause is known.

**Verify**

- The command shows “removal: none” (cancelled), and the sign-in that asked is no longer in the wallet’s list of backups.
- Or, for one in force: the user has signed in with a backup and moved what they wanted to move.

**Follow-ups**

- Note the case in the decision log without the user’s address, `sub` or key id.
- A removal nobody was told about (a Google sign-in, asked straight at the contract) is the gap row 4.30 of docs/mainnet-readiness.md tracks: add the case to it.

**Refs:** [`docs/passkey-spec.md`](passkey-spec.md), [`docs/operations.md#removing-a-passkey-the-apis-part`](operations.md#removing-a-passkey-the-apis-part), [`docs/security.md`](security.md), D1005 (`docs/decisions.md`), D1013 (`docs/decisions.md`), D1017 (`docs/decisions.md`), D1062 (`docs/decisions.md`) · **See also:** [passkey-verifier-mismatch](#passkey-verifier-mismatch)

<a id="passkey-removal-burst"></a>

### Removing a passkey: many removals asked, or cancelled by another sign-in, across the environment

`passkey-removal-burst` · critical

A `passkey_removal_burst` security event: across the whole environment, the removal requests Journear relayed, or the cancels by a different sign-in than the one that asked (disputed cancels), reached a level of the manifest's `removalAlarm` in a window. Many taken-over backups asking at once, or a partner's page or script gone wrong. Alert only: nothing was refused or paused, and nothing ever is automatically.

**Signals**

- A `passkey_removal_burst` row in the admin's security events, emailed by the feed to the security alias (no org: the count is the environment's): `counter` (`requests` or `disputed_cancels`), `level` (`warn` or `alarm`), `window` (`hour`, `day` or `week`, fixed UTC windows), `windowStart`, `threshold`, `count` (the sliding count that reached it: this window's plus the previous window's share not yet elapsed), and the counts now: `requests` (hour, day, week), `cancels` (hour, day), `disputedCancels` (day). One per counter, level and window at most. Counts only: no app, wallet or sign-in.
- `source: api_relay`: it counts only what Journear relayed. A removal sent straight to the contract (a Google token or the passkey's own proof, with the sender's own gas) is not in it; the contract counter that sees those is planned for the next contract upgrade (D1060).
- The API Worker’s log lines: `passkey_removal_burst` for each event written, `passkey_removals_high` naming the app past 20 requests an hour or 100 a day, `passkey_removal_cancels_high` for one wallet past 20 cancels an hour.
- Testnet levels: requests warn at 10 an hour or 30 a day, alarm at 30 an hour or 100 a day; disputed cancels warn at 3, alarm at 10 a day. Mainnet: requests warn at 5 an hour or 20 a day, alarm at 20 an hour, 50 a day or 150 a week; disputed cancels 2 and 5 (the manifest's `removalAlarm`; envs/README.md).

**Impact**

- The removals are waiting, not done: each can be cancelled by the passkey or by any active backup sign-in until it takes force (the env’s `retire_delay_ms`: 7 days by default, minutes on sandbox envs). Staff cannot stop, undo or hurry one, and must never say they can.
- A removal does not make a wallet safe or unsafe by itself: whoever holds the backup that asked can already open that wallet today. A wave of removals is a sign of many taken-over backups, urgent whatever the wait is.
- Disputed cancels rising: owners are fighting removals they did not ask for. That is the sharpest signal.
- How urgent: now for `level: alarm`; today for `level: warn`.

**Steps**

1. **Read the numbers** (who: the Tech Lead). From the event: which counter, which window, and the requests, cancels and disputed cancels now. `counter: unavailable` means the alarm itself could not count (its `reason`): treat the alarm as off and read the logs below until it stops. From the API Worker’s logs for the same window: the `passkey_removals_high` lines say which app (or Passport Home) the requests came through, and `passkey_removal_cancels_high` names a wallet’s cancels past 20 an hour. One app or many? Requests with cancels close behind them, or requests nobody cancels?

2. **Check it is not one person: the window’s alert is spent** (who: the Tech Lead). The levels are env-wide and the per-app counts only write log lines, so one person can reach a level alone: one wallet’s own requests (up to 3 an hour and 6 a day through Journear) with its other sign-ins cancelling them (disputed cancels), or a handful of their own wallets. Then that window’s alert is spent: a real wave later in the same window sends no second email. So check the `passkey_removals_high` and `passkey_removal_cancels_high` lines and a few wallets (next step) first, and if it is one person or one test, keep reading the logs and the security events list by hand until the window ends (an hour, a UTC day or the week the event names).

3. **Tell a cause apart** (who: the Tech Lead). One app, asked by the passkey itself, no disputed cancels: that app’s page, a partner’s test or a migration: ask the partner. Many apps, asked by backups of one kind (email, or Google), disputed cancels rising: taken-over backups. Read a few wallets to see which kind of sign-in asked (the command below: scope and key id from support lookup). Never ask a user for a code, a passkey or a password.

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> passkey:removal:show --scope <scope id> --key <key id>
   ```

4. **One app at fault: stop its passkey requests** (who: the Tech Lead). Stop passkey relays for that app (playbook `passkey-verifier-mismatch`, “Stop the app by hand”). It stops new removal requests made with the passkey’s own proof through that app, and its passkey sign-ins; it never stops a cancel (the API does not apply the stop to cancels), and it does not stop a backup’s request. Tell the partner, and lift the stop once the cause is fixed.

5. **Email backups asking everywhere: treat it as an email key or mail provider compromise** (who: the Tech Lead). Many email backups asking across apps points at the email signing key or the mail provider: follow [email-issuer-key-compromised](#email-issuer-key-compromised), where the council removes the email key (that pause is part of that playbook, with its cost below).

6. **A pause is the council’s call, never automatic, and it stops the owners too** (who: council (2 of 3)). Nothing pauses on this alarm, by design (D1060). A pause stops `retire_root` and also every `cancel_retire_root`: while paused, owners cannot keep their passkey. The wait keeps running, and after the unpause each waiting removal waits at least the link wait again (`changes_unlock_floor_ms`), which may be the owners’ only window. Pause only when the cause is a key Journear can remove (the step above) or wallets are being emptied; never pause only to “freeze” removals asked with users’ own Google accounts: it stops the users too.

7. **Tell users** (who: the Tech Lead). For requests Journear relayed, the notice mails already went to the wallets’ other email sign-ins. For a confirmed wave, decide on a partner notice: sign in with the passkey and choose “Keep this passkey”, remove the sign-in that asked, and move the money if someone else may hold a sign-in (playbook `passkey-removal-disputed`, its steps 3 to 5).

8. **A level wrong for real traffic** (who: the Tech Lead). Change the env’s `removalAlarm` in envs/<env>.json by a reviewed PR and redeploy the API (`pnpm deploy:env <env>`); never during an open incident. A bad value is read as the strict mainnet levels, never as off.

**Verify**

- The next windows’ counts stay under the levels (no new `passkey_removal_burst` row).
- Disputed cancels stop rising; `passkey:removal:show` on the wallets read shows “removal: none” where owners cancelled.

**Follow-ups**

- Record the cause in the decision log, with counts only (no address, `sub` or key id).
- Mainnet needs the contract counter (layout v8, read by the watchdog) before this alarm is complete: it is planned for the next contract upgrade that happens anyway (D1060; docs/mainnet-readiness.md).

**Refs:** [`docs/operations.md#removing-a-passkey-the-apis-part`](operations.md#removing-a-passkey-the-apis-part), [`docs/security.md`](security.md), D1060 (`docs/decisions.md`) · **See also:** [passkey-removal-disputed](#passkey-removal-disputed), [passkey-verifier-mismatch](#passkey-verifier-mismatch), [email-issuer-key-compromised](#email-issuer-key-compromised), [contract-paused](#contract-paused)

<a id="usage-rollup-stale"></a>

### The usage report copy has not updated for 6 hours

`usage-rollup-stale` · warning

A `usage_rollup_stale` security event: the API's hourly copy of each platform-made app's usage figures (sign-ins, wallet opens, users, failures) from the usage database into the hot database has not run well for 6 hours. A network's usage report reads that copy, so its figures stop moving. Billing is not affected: statements read the usage database itself.

**Signals**

- A `usage_rollup_stale` row in the admin's security events, emailed by the feed, with `lastOkAt` (the last good run, or null), `failingSince`, `hours` and `code` (the last failure's code, or `not_run` when no run failed: the hourly job isn't running at all).
- The API Worker’s log lines `usage_rollup_failed` once an hour, each with a `code`: `connection` or `pg_…` (the usage database refused or did not answer), `pg_42883` (the usage database lacks its migration 0014), `d1_unavailable` (the hot database), `bad_row` (a figure out of shape).

**Impact**

- The figures a network reads for its apps stay as they were at the last good run. Nothing is lost while the outage is shorter than 7 days: the first good run after it reads back to the last good run's days and months before it marks them final.
- After a longer outage, the days more than 7 days back stay open (not final) with the figures they had, or missing, until a person rebuilds them with the backfill command below.
- How urgent: within a day. Sign-ins, wallets and statements are not affected.

**Steps**

1. **Read the code** (who: anyone). In Cloudflare's dashboard, the API Worker's logs, search for `usage_rollup_failed`. `connection` or a `pg_08…`/`pg_57…` code: the usage database is down or paused (see the `neon-compute-high` playbook, and System status's “Usage ledger (Neon)” tile). `pg_42883`: the usage database's migration 0014 is missing on this env. `d1_unavailable`: the hot database failed (Cloudflare status). `bad_row`: tell an engineer. `not_run` with no `usage_rollup_failed` lines: the hourly job isn't running; check that the API's cron trigger exists and that `usage_rollup` lines appear at minute 0 (an env without `USAGE_DB` never raises this).

2. **Apply the missing usage migration** (who: the Tech Lead). Only for `pg_42883`. List, then apply, the usage ledger migrations of the env; the next hourly run succeeds by itself.

   ```sh
   corepack pnpm --filter @hana-id/scripts usage-migrate <env>
   corepack pnpm --filter @hana-id/scripts usage-migrate <env> --yes
   ```

3. **Rebuild days that went final during the outage** (who: the Tech Lead). Only after an outage of more than 7 days. The backfill rebuilds the rows from the usage database (it never changes a final row): run it on the env from the 1st of the month the outage began in (a month row is only rebuilt when the backfill covers the whole month). It reads the usage database as the admin role and writes the hot database; a dry run first.

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> usage:rollup --from <YYYY-MM-DD> --remote
   corepack pnpm --filter @hana-id/scripts run admin <env> usage:rollup --from <YYYY-MM-DD> --remote --yes
   ```

**Verify**

- The next hourly run logs `usage_rollup` with `outcome: ok`, and no new `usage_rollup_stale` event follows.

**Follow-ups**

- If the cause was the usage database, check its compute use for the month (the `neon-compute-high` playbook).

**Refs:** [`docs/operations.md#per-app-usage-roll-up-hot-db-migration-0054-usage-ledger-0014-d1132`](operations.md#per-app-usage-roll-up-hot-db-migration-0054-usage-ledger-0014-d1132), D1132 (`docs/decisions.md`) · **See also:** [neon-compute-high](#neon-compute-high)

<a id="one-wallet-check"></a>

### The check before a new wallet: no answers, left off, or a wallet it never saw

`one-wallet-check` · critical

A `one_wallet` security event. Before a Google or email sign-in opens its first wallet in a scope, the API asks the email service whether the person's other sign-in already has one there. Without an answer the wallet is not opened. People who have a wallet sign in as before; adding another sign-in to it needs the check too.

**Signals**

- A `one_wallet` row in the admin's security events, emailed by the feed, with a `reason`: `unavailable` (10 or more new wallets in an hour got no answer), `no_answer` (20 or more, and over a tenth of those asked for, got no answer or had no address from Google), `off` (the check has been off for more than 2 hours; again every hour), `closing` (new wallets have been refused for more than 10 minutes, or 2 hours after a reset; again every hour), `unmarked_wallet` (a wallet opened while the check was on, but not through it, with the `scopes`). Counts and scopes only.
- The API Worker’s log lines `wallet_check_failed` (with a `code`), `one_wallet_import` and `one_wallet_job` with `outcome: error`. `POST /v1/login` lines carry `walletCheck`.
- `one-wallet:status` prints the switch, its last changes, and the counts of today and of 7 days.

**Impact**

- `unavailable`, `no_answer`: new people can’t open a wallet and see "try again". Everybody else signs in as before. Urgent: now, if a partner is live.
- `closing`: no new person gets in: a `one-wallet:on` stopped half-way, or nobody ran it after a reset. Urgent: now, if a partner is live. Turn it on again (below).
- `off`: a person can open a second wallet by signing in the other way. Two wallets opened meanwhile can’t be made one again. Urgent: today.
- `unmarked_wallet`: one person may have two wallets in the scope, or something opens wallets past the check. Urgent: today.

**Steps**

1. **Look at the switch and the counts** (who: anyone). Read-only. `refused:unavailable` rising: the email service. `refused:no_address` rising: people whose page didn’t ask Google for the address, usually a page left open from before a deploy. `refused:has_wallet` and `refused:in_use` are the check doing its work.

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> one-wallet:status --remote
   ```

2. **No answers: bring the email service back** (who: the Tech Lead). In the API Worker’s logs, the `code` of `wallet_check_failed`: `no_issuer_binding` means the API was deployed without its binding to the email service (deploy the API again with `deploy:env`); any other code, the email service itself: its logs, its database, its last deploy (roll that back first). The check works again by itself, at the next sign-in.

3. **Only in a long outage: turn the check off** (who: the Tech Lead). Each time a decision of the Tech Lead’s, never a routine step: new people get in again, and somebody with two sign-ins can end up with two wallets for good. A dry run without `--yes`. Sign-ins that open a wallet meanwhile are listed, and given to the email service by the next `one-wallet:on`. In production it also asks for the environment’s name, in a terminal.

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> one-wallet:off --reason "<why>" --remote --yes
   ```

4. **Turn it on again** (who: the Tech Lead). As soon as the email service answers. It takes about a minute, in which new wallets are refused. It first copies the list with new wallets still open, which can take longer. If it stops half-way, run the same command again: once it has said `closing`, new wallets stay refused until it ends.

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> one-wallet:on --reason "<why>" --remote --yes
   ```

5. **A wallet the check never saw** (who: the Tech Lead). First rule out the harmless cause: a person whose wallet is older than the directory, seen there for the first time now. Otherwise the wallet was opened past the API (a transaction straight to the contract), or by an API from before the check (a rollback). Was the API rolled back? Then `one-wallet:reset`, and `one-wallet:on` 70 minutes after the newer API is back. If neither explains it, tell an engineer, with the scope ids and the hour.

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> one-wallet:reset --reason "<why>" --remote
   ```

**Verify**

- `one-wallet:status` says `on`, `new` goes up and `refused:unavailable` doesn’t. No new `one_wallet` event in the next hour.

**Follow-ups**

- After an `off`: note how many sign-ins the next `one-wallet:on` copied. After a restore or a move of either database: `one-wallet:reset` before it and again right after, before anybody signs in (docs/operations.md “One wallet per person”).

**Refs:** [`docs/operations.md#one-wallet-per-person`](operations.md#one-wallet-per-person), D1231 (`docs/decisions.md`) · **See also:** [d1-data-loss](#d1-data-loss)

<a id="fingerprint-write-volume"></a>

### Instant sign-in: many more wallet records written in an hour than usual

`fingerprint-write-volume` · warning

A `fingerprint_write_volume` security event: in one clock hour more wallet records went on chain through the API than both 200 and five times the hourly average of the 24 hours before. Usually a partner's launch (many first sign-ins); it can also be a script making sign-ins to write records.

**Signals**

- A `fingerprint_write_volume` row in the admin's security events: the hour (`windowStart`), `records`, `baselinePerHour` and `threshold`. One per hour at most, written by the API's hourly run, and only while the environment's switch is on. Records written to the contract directly (not through the API) are not counted.

**Impact**

- A launch: none. Writes cost the relayer a little gas each; check its balance.
- A script: each record needs a real sign-in, so it is real accounts signing in; the records themselves can only be right (the contract and the API check them).
- How urgent: today.

**Steps**

1. **Which apps** (who: the Tech Lead). Compare with the apps’ sign-ins in the console for the same hour, and the Workers logs `fingerprint_write` lines for the hour.

2. **A launch** (who: the Tech Lead). Nothing to do; check the relayer’s balance (`near-relay-balance-low`).

3. **Not a launch** (who: the Tech Lead). Switch the environment off while you look: only the environment’s switch stops the writes (an app’s early addresses setting only decides what its page is sent; its sign-ins still write records).

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:off --reason "<why>" --remote
   corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:off --reason "<why>" --remote --yes
   ```

**Verify**

- The next hours are back to the usual count.

**Follow-ups**

- If launches trip it often, change `RECORD_SPIKE_MIN` or `RECORD_SPIKE_FACTOR` (apps/api/src/fingerprints/volume.ts) and note it in the decision log.

**Refs:** [`docs/operations.md#instant-sign-in-hot-db-migration-0040-d982`](operations.md#instant-sign-in-hot-db-migration-0040-d982), [`docs/instant-signin-spec.md`](instant-signin-spec.md), D982 (`docs/decisions.md`) · **See also:** [instant-signin-stop-sending](#instant-signin-stop-sending), [near-relay-balance-low](#near-relay-balance-low)

<a id="instant-signin-stop-sending"></a>

### Instant sign-in: stop sending addresses

`instant-signin-stop-sending` · critical

Stop instant sign-in quickly, in three layers: an app’s early addresses (that app’s partner page gets none), the env’s switch (no lookup answers anywhere; nothing is shown early), and the records (no record counts as confirmed any more, so even a stale vault sends nothing to a page).

**Signals**

- Any instant sign-in alert that looks like more than one wallet, a release that shows wrong addresses early, or a decision to pause the feature.

**Impact**

- Sign-in goes on exactly as before, a few seconds slower to show addresses. No wallet, key or address changes.
- The records step means every record has to be confirmed again by a later sign-in before a partner page gets it early.

**Steps**

1. **One app** (who: the Tech Lead). Its partner page stops getting early addresses at the vault’s next read of the app (within about 10 seconds for open pages).

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> app:settings <app id> --early-addresses off --reason "<why>" --remote
   corepack pnpm --filter @hana-id/scripts run admin <env> app:settings <app id> --early-addresses off --reason "<why>" --remote --yes
   ```

2. **The whole env** (who: the Tech Lead). Every lookup then answers `known: false` at once; no record is written or confirmed. Withdrawals are still taken.

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:off --reason "<why>" --remote
   corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:off --reason "<why>" --remote --yes
   ```

3. **The records** (who: the Tech Lead). Move every confirmed record back to `on_chain` (and a disputed record’s kept state with it), so none is sent to a partner page until a later sign-in confirms it again. `'*'` for the whole env, or one scope id. A dry run first without `--yes`; one audit line.

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:stop-sending '*' --reason "<why>" --remote
   corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:stop-sending '*' --reason "<why>" --remote --yes
   ```

**Verify**

- `instant-signin:status` shows the switch off and no `confirmed` record; the app’s GET /v1/app read by the vault has no `earlyAddresses`.

**Follow-ups**

- Turn it on again only with the cause fixed: `instant-signin:on` (it refuses with a disputed record or a contract without the views).

**Refs:** [`docs/operations.md#instant-sign-in-hot-db-migration-0040-d982`](operations.md#instant-sign-in-hot-db-migration-0040-d982), [`docs/instant-signin-spec.md`](instant-signin-spec.md), D982 (`docs/decisions.md`) · **See also:** [fingerprint-withdrawals-held](#fingerprint-withdrawals-held), [fingerprint-mismatch](#fingerprint-mismatch)

<a id="instant-signin-after-restore"></a>

### Instant sign-in: after a restore of the API’s database

`instant-signin-after-restore` · critical

A restore of the API’s D1 (Time Travel or a backup) brings back records as they were then: a record withdrawn or disputed since is in service again, a record confirmed since is back to `on_chain`, held reports are gone, and the env’s switch is as it was. Before turning instant sign-in on again, stop sending, then replay every withdrawal and dispute made since the restore point from the trail in the Workers logs (outside the restored database).

**Signals**

- Any restore of the API’s D1 ("Restoring a D1 database (Time Travel)") in an env where instant sign-in has ever been on.

**Impact**

- Until the replay, a wallet whose wrong record had been withdrawn or disputed would get that record shown early again (the next sign-in would find the mismatch and report it again).
- A record restored as `confirmed` would be sent to a partner page: the stop-sending step moves every confirmed record back to `on_chain` first.

**Steps**

1. **Switch it off before the restore, and again right after** (who: the Tech Lead). Before: so no record is written, confirmed or shown while the database changes under the API. Right after: the restored switch is as it was at the restore point, and may be on.

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:off --reason "<why>" --remote
   corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:off --reason "<why>" --remote --yes
   ```

2. **Stop sending** (who: the Tech Lead). Every confirmed record back to `on_chain`, so nothing restored is sent to a page until a later sign-in confirms it again.

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:stop-sending '*' --reason "restore" --remote
   corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:stop-sending '*' --reason "restore" --remote --yes
   ```

3. **Replay each report since the restore point** (who: the Tech Lead). In the Workers logs of the API Worker, list the `fingerprint_withdrawal_trail` lines since the restore point (each names the scope, the Support ID, the chain and `withdrawn` or `disputed`; never an address), including those made while a scope’s reports were held. Replay each: the record is withdrawn again (deleted if it was never on chain); one audit line each. A disputed one judged wrong (a faulty release) needs no replay. The trail reaches back only as far as the API Worker’s Workers Logs keep lines: the repo sets no retention of its own, so it is the Cloudflare plan’s (see the account’s plan and the API Worker’s Logs view, Workers & Pages → the API Worker → Logs).

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:replay <scope id> --support-id <HANA-XXXX-XXXX> --chain <chain> --reason "restore replay" --remote
   corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:replay <scope id> --support-id <HANA-XXXX-XXXX> --chain <chain> --reason "restore replay" --remote --yes
   ```

4. **If the trail is incomplete** (who: the Tech Lead). A `fingerprint_withdrawal_trail_capped` line (more than 200 in a scope in an hour), or a restore point older than the Workers Logs retention: the records of that scope (or, past the retention, of the whole env) can’t all be replayed. Keep the switch off until a new generation (docs/operations.md "Instant sign-in: raising the generation"), or until every wallet of that scope has signed in again with the early display off.

5. **Turn it on again** (who: the Tech Lead). Once every report is replayed.

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:on --reason "<why>" --remote
   corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:on --reason "<why>" --remote --yes
   ```

**Verify**

- Every wallet and chain named in a `fingerprint_withdrawal_trail` line since the restore point reads `withdrawn` (or has no row), and `instant-signin:status` shows no `confirmed` record before the switch goes on.

**Follow-ups**

- Note the restore and the replay in the decision log.

**Refs:** [`docs/operations.md#instant-sign-in-hot-db-migration-0040-d982`](operations.md#instant-sign-in-hot-db-migration-0040-d982), [`docs/operations.md#restoring-a-d1-database-time-travel`](operations.md#restoring-a-d1-database-time-travel), [`docs/operations.md#instant-sign-in-raising-the-generation-d982`](operations.md#instant-sign-in-raising-the-generation-d982), D982 (`docs/decisions.md`), D986 (`docs/decisions.md`) · **See also:** [fingerprint-mismatch](#fingerprint-mismatch), [fingerprint-withdrawals-held](#fingerprint-withdrawals-held), [instant-signin-stop-sending](#instant-signin-stop-sending)

<a id="fingerprint-salt-key-leaked"></a>

### Instant sign-in: the salt key leaked

`fingerprint-salt-key-leaked` · critical

`FINGERPRINT_SALT_KEY` (the API secret every fingerprint salt is worked out from) was exposed. With it and the public wallet paths, anyone can check a guessed address against the entries on NEAR: a proof, for good, that an address belongs to a person's wallet. It can't move funds or sign anything.

**Signals**

- The key file `.secrets/<env>/fingerprint-salt-key` or the Worker secret seen where it shouldn’t be (a log, a paste, a lost laptop), or the API or Cloudflare account compromised.

**Impact**

- Privacy: whoever has it can tie addresses they already know or guess to Journear wallets, and prove it. No key, no funds and no signing are at risk.
- What is on chain stays: every entry written with the leaked key can be tested with it for good, whatever is done now. Replacing the key at once protects every record made afterwards. Each record keeps its own salt in D1, so the records already made keep working unchanged.
- A record rebuilt later (after a loss of the API’s D1) gets a salt from the new key, no longer matches its entry on chain and ends `refused`: that wallet loses its early display until a new generation.
- How urgent: now.

**Steps**

1. **Stop new records** (who: the Tech Lead). Turn the env’s switch off: no new record or salt is written or served.

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:off --reason "<why>" --remote
   corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:off --reason "<why>" --remote --yes
   ```

2. **Find out how it leaked** (who: the Tech Lead). If the API or the Cloudflare account was compromised, follow the playbook `api-or-cloudflare-compromised`: the salt key is one of many secrets then.

3. **Replace the key now** (who: the Tech Lead). Keep the old file aside (0600, offline backup as before), make a new key and upload it. `env-secrets` refuses to replace a key the API already has unless `--replace-salt-key` is given; a dry run first. The new key is used only for records made afterwards. It also orphans the records of signed-out devices made so far and those of every sign-in live now (the impact above): accepted, there is nothing to run for it.

   ```sh
   mv .secrets/<env>/fingerprint-salt-key .secrets/<env>/fingerprint-salt-key.leaked-<yyyymmdd>
   umask 077 && openssl rand -base64 32 > .secrets/<env>/fingerprint-salt-key
   corepack pnpm --filter @hana-id/scripts run env-secrets <env> --worker api --secret FINGERPRINT_SALT_KEY
   corepack pnpm --filter @hana-id/scripts run env-secrets <env> --worker api --secret FINGERPRINT_SALT_KEY --yes --replace-salt-key
   ```

4. **Decide on a new generation** (who: the Tech Lead). Records already made keep salts worked out from the leaked key. Raising the generation (docs/operations.md "Instant sign-in: raising the generation": a release of the contract and the API) gives every wallet a new record with a salt from the new key; the old entries stay on chain. Tell partners with their own Google client, who get salts (decision 6).

5. **Turn it on again** (who: the Tech Lead). Once the new key is uploaded (and, if chosen, the new generation released). It checks that the API has a salt key.

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:on --reason "<why>" --remote
   corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:on --reason "<why>" --remote --yes
   ```

**Verify**

- `instant-signin:status` shows the salt key set; records made after the new key are written and confirmed as usual.

**Follow-ups**

- Record the leak and the decision in the decision log.

**Refs:** [`docs/operations.md#instant-sign-in-hot-db-migration-0040-d982`](operations.md#instant-sign-in-hot-db-migration-0040-d982), [`docs/operations.md#instant-sign-in-raising-the-generation-d982`](operations.md#instant-sign-in-raising-the-generation-d982), [`docs/security.md`](security.md), D982 (`docs/decisions.md`) · **See also:** [api-or-cloudflare-compromised](#api-or-cloudflare-compromised), [instant-signin-stop-sending](#instant-signin-stop-sending)

<a id="updater-key-stolen"></a>

### `KEYS_UPDATER_KEY` stolen (API secrets leaked)

`updater-key-stolen` · critical

The keys-updater key (an API Worker secret, a function-call key on the signer) leaked: it can propose issuer keys and removals, delayed and cancellable, and execute matured ones.

**Signals**

- A `forged_key_change` or `published_key_removal` alert with `by` = the signer account.
- The API Worker secrets, `.secrets/<env>/keys-updater.json` or a machine holding it was exposed.
- Proposals the API cron didn't make (`GET /v1/governance` `.updater` tracks the cron's own).

**Impact**

- Bounded by governance: every key it proposes waits `issuer_key_delay_ms` and the watchdog cancels keys Google doesn't publish (and deletes the updater keys). Forging needs every watchdog down for the whole delay, and the next watchdog run then pauses.
- It can fill the 6-slot pending queue (blocking Google's real rotations), propose removing Google's live keys (alert-only: the owner cancels), and burn up to its 1 NEAR allowance from the signer's balance.
- Until a fresh key is in, the API cron can't propose Google's rotations.

**Steps**

1. **Delete the key on chain** (who: council (2 of 3)). If the watchdog hasn't already (`updater_keys` in `governance:status`), the owner deletes every key that may have leaked.

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> governance:status
   corepack pnpm --filter @hana-id/scripts run admin <env> owner:call delete_updater_key --args '{"public_key":"<ed25519:…>"}' --yes
   ```

2. **Cancel what it queued** (who: council (2 of 3)). The watchdog cancels forged additions; removals of kids Google still publishes are alert-only, so the owner cancels them. Leave Google's genuine additions in place.

   ```sh
   curl -s <apiUrl>/v1/governance | jq '{paused, keyChanges, issuers, updater}'
   corepack pnpm --filter @hana-id/scripts run admin <env> owner:call cancel_issuer_key_change --args '{"id":<id>}' --yes
   ```

3. **Find and close the leak** (who: the Tech Lead). Where was it read: the Worker's secrets (then the Cloudflare account or the Worker code: [api-or-cloudflare-compromised](#api-or-cloudflare-compromised)), `.secrets/` on a machine, a log or a paste. Close that first, or the fresh key leaks the same way.

4. **Rotate** (who: council (2 of 3)). The Tech Lead moves the key file aside and runs `deploy-contract` (a new key generated into the file; the owner's `add_updater_key` as a council proposal; ≤ 2 tracked keys), then uploads it as `KEYS_UPDATER_KEY`.

   ```sh
   mv .secrets/<env>/keys-updater.json .secrets/<env>/keys-updater.revoked-<yyyymmdd>.json
   corepack pnpm --filter @hana-id/scripts run deploy-contract <env>
   corepack pnpm --filter @hana-id/scripts run deploy-contract <env> --yes
   corepack pnpm --dir apps/api exec wrangler secret list --name <cloudflare.workerName> >/dev/null && node -e 'process.stdout.write(require("./.secrets/<env>/keys-updater.json").private_key)' | corepack pnpm --dir apps/api exec wrangler secret put KEYS_UPDATER_KEY
   ```

**Verify**

- `admin <env> governance:status`: no findings; only the new key tracked, with exactly the updater methods.
- `curl -s <apiUrl>/v1/governance | jq '.signerAccessKeys[] | select(.updaterPermission | not)'` is empty outside sandbox-dev.
- The next cron run proposes and executes without `send_failed`.

**Follow-ups**

- Record the cause; delete the old key file once the on-chain deletion is confirmed.

**Refs:** [`docs/operations.md#keys-updater-key`](operations.md#keys-updater-key), [`docs/governance-spec.md#what-a-stolen-updater-key-can-still-do-bounded`](governance-spec.md#what-a-stolen-updater-key-can-still-do-bounded), [`docs/security.md#key-and-secret-inventory`](security.md#key-and-secret-inventory), D82 (`docs/decisions.md`) · **See also:** [forged-key-change](#forged-key-change), [api-or-cloudflare-compromised](#api-or-cloudflare-compromised)

<a id="relayer-key-stolen"></a>

### A relayer key stolen (session pool or owner pool)

`relayer-key-stolen` · warning

A function-call key of the relayer account (`RELAYER_KEYS`, `OWNER_RELAYER_KEYS` or `HOME_RELAYER_KEYS`) leaked: it can burn its allowance, nothing more.

**Signals**

- A watchdog `relayer_allowance_*` or `relayer_balance_*` alert without matching logins (allowance or balance dropping faster than the request logs explain); `relay_retry` `invalid_nonce` warnings (another sender used a pool key).
- The API Worker secrets or `.secrets/<env>/relayer-keys.json` / `owner-relayer-keys.json` / `home-relayer-keys.json` were exposed.

**Impact**

- Session pool: burn ≤ its allowance (2 NEAR default) and relay session methods, which still need a token or a session signature. DoS only: it can't derive anyone's key.
- Owner pool: burn ≤ 0.5 NEAR; every owner method still needs an owner proof on chain; logins are unaffected.

**Steps**

1. **Delete the key on chain** (who: the Tech Lead). With the relayer account's full-access key (keychain). Several keys or a whole leaked file: delete every key in it.

   ```sh
   near account delete-keys <relayer> public-keys <ed25519:…> network-config testnet sign-with-legacy-keychain send
   ```

2. **Remove it from the secrets file** (who: the Tech Lead). Edit `.secrets/<env>/relayer-keys.json` (or `owner-relayer-keys.json`, `home-relayer-keys.json`), or move the file aside for a whole new pool (then delete every old key on chain too: left there they keep their allowance).

3. **Add replacements** (who: the Tech Lead). `deploy-contract` generates and adds the missing keys (saved to the file before they go on chain). Pass the same allowance flags as before if you raised them.

   ```sh
   corepack pnpm --filter @hana-id/scripts run deploy-contract <env>
   corepack pnpm --filter @hana-id/scripts run deploy-contract <env> --yes
   ```

4. **Upload the pool again** (who: the Tech Lead). A replaced key at an index makes its Durable Object ignore the old reservation and read the nonce from chain once (one `relay_retry` `invalid_nonce` per re-added key is expected).

   ```sh
   corepack pnpm --dir apps/api exec wrangler secret list --name <cloudflare.workerName> >/dev/null && node -e 'process.stdout.write(JSON.stringify(require("./.secrets/<env>/relayer-keys.json")))' | corepack pnpm --dir apps/api exec wrangler secret put RELAYER_KEYS
   corepack pnpm --dir apps/api exec wrangler secret list --name <cloudflare.workerName> >/dev/null && node -e 'process.stdout.write(JSON.stringify(require("./.secrets/<env>/owner-relayer-keys.json")))' | corepack pnpm --dir apps/api exec wrangler secret put OWNER_RELAYER_KEYS
   corepack pnpm --dir apps/api exec wrangler secret list --name <cloudflare.workerName> >/dev/null && node -e 'process.stdout.write(JSON.stringify(require("./.secrets/<env>/home-relayer-keys.json")))' | corepack pnpm --dir apps/api exec wrangler secret put HOME_RELAYER_KEYS
   ```

**Verify**

- `deploy-contract <env>` dry run: no blockers, no missing keys.
- A smoke login relays without errors.

**Follow-ups**

- If the leak came from the Worker or the Cloudflare account: [api-or-cloudflare-compromised](#api-or-cloudflare-compromised).

**Refs:** [`docs/operations.md#relayer-keys-either-pool`](operations.md#relayer-keys-either-pool), [`docs/security.md#what-a-compromise-gives`](security.md#what-a-compromise-gives), [`docs/architecture.md#relayer-design`](architecture.md#relayer-design) · **See also:** [relayer-out-of-funds](#relayer-out-of-funds), [api-or-cloudflare-compromised](#api-or-cloudflare-compromised)

<a id="vault-kek-leaked"></a>

### `VAULT_KEK` leaked (and routine rotation)

`vault-kek-leaked` · critical

The key that wraps every vault share `K_s` in D1 leaked. Revoke every share first, then rotate; every user with a persisted login signs in again.

**Signals**

- The API Worker secrets, `.secrets/<env>/vault-kek` or a D1 copy together with the KEK were exposed.

**Impact**

- With the KEK and a D1 copy, every live share's `K_s` unwraps; with a device's IndexedDB record as well, that user's PRK. Rotation alone doesn't help: it re-wraps the same `K_s`.
- Revoking every share means every user with a persisted login signs in with Google again on their next visit. D1 backups and Time Travel keep the old rows under the old KEK for their retention: treat them as exposed for that long (can't be undone).

**Steps**

1. **Revoke every share (skip for a routine rotation)** (who: the Tech Lead). Every live share is revoked at once. Each revoked share answers "signed out" while its row is kept (7 days from its sign-in), then "unknown" (D1014: the record of sign-outs that outlived the row, D996, is retired).

   ```sh
   corepack pnpm --dir apps/api exec wrangler d1 execute <cloudflare.d1Name> --remote --command "UPDATE vault_shares SET revoked_at = CAST(strftime('%s','now') AS INTEGER) * 1000, share_enc = x'' WHERE revoked_at IS NULL"
   ```

2. **Rotate the KEK** (who: the Tech Lead). Copies the current key to `vault-kek.previous`, writes a new key with the next id, sets `VAULT_KEK_PREVIOUS` and `VAULT_KEK`. If it stops part way, run it again (it resumes with the same new key). It refuses while a previous rotation's `vault-kek.previous` is still there.

   ```sh
   corepack pnpm --filter @hana-id/scripts run vault-kek <env> rotate --yes
   ```

3. **Retire the old key** (who: the Tech Lead). Unlocks and the hourly cron re-wrap old rows (≤ 2000 per run). Once no row is left under the old id, delete `VAULT_KEK_PREVIOUS` and `.secrets/<env>/vault-kek.previous`.

   ```sh
   corepack pnpm --dir apps/api exec wrangler d1 execute <cloudflare.d1Name> --remote --command "SELECT COUNT(*) AS n FROM vault_shares WHERE kek_id = <old id> AND length(share_enc) > 0"
   corepack pnpm --dir apps/api exec wrangler secret list --name <cloudflare.workerName> >/dev/null && corepack pnpm --dir apps/api exec wrangler secret delete VAULT_KEK_PREVIOUS --name <cloudflare.workerName>
   rm .secrets/<env>/vault-kek.previous
   ```

**Verify**

- The old-id count is 0 before deleting the previous key; no `unknownKek` errors in the logs.
- A fresh login persists and unlocks after a reload.

**Follow-ups**

- If the KEK leaked with the Worker or the account: [api-or-cloudflare-compromised](#api-or-cloudflare-compromised).

**Refs:** [`docs/operations.md#vault_kek`](operations.md#vault_kek), [`docs/security.md#key-and-secret-inventory`](security.md#key-and-secret-inventory), D54 (`docs/decisions.md`) · **See also:** [api-or-cloudflare-compromised](#api-or-cloudflare-compromised), [d1-data-loss](#d1-data-loss)

<a id="api-or-cloudflare-compromised"></a>

### API Worker code or Journear's Cloudflare account compromised

`api-or-cloudflare-compromised` · critical

Someone changed what the API or page Workers run, or controls Journear's main Cloudflare account: the page-serving trust root, the updater key, the relayer pools, D1 and `VAULT_KEK`.

**Signals**

- Deploys nobody made (Cloudflare's deployment history), unknown API tokens or logins, changed Worker secrets or D1 rows (origins, settings).
- A `forged_key_change` from the signer account (the updater key is a Worker secret).
- The watchdog keeps alerting: it runs on its own Cloudflare account and can't be silenced from this one (except on sandbox-dev, D125).
- A critical `identity_key_unpinned`: the API publishes an identity token key the watchdog doesn't pin ([identity-jwks-forged](#identity-jwks-forged)).

**Impact**

- Every key of every user who loads the vault while it is compromised (the API renders the vault page; the same account deploys the vault and auth bundles). Pausing the contract stops new derivations, not a malicious vault page reading a persisted share: those users' keys are exposed and must be moved (can't be undone).
- Bounded by governance: the updater key can only propose delayed, cancellable issuer keys; the watchdog cancels forged ones.
- The admin portal's view and its acks (batch C) are on this account: a portal ack stops only re-sends of alerts already paged.

**Steps**

1. **Take the account back** (who: the Tech Lead). In the Cloudflare dashboard: password, MFA, revoke API tokens and sessions, review members and the audit log (no repo tooling).

2. **Pause if keys may be stolen right now** (who: council (2 of 3)). A malicious vault or auth bundle is live: pausing stops new logins and derivation everywhere (a DoS, but it ends new key extraction through logins). Unpause after the clean redeploy and the rename that follows it, and after partners are told. What unpausing risks: anyone who then signs in on a browser still running the other party’s page or service worker hands them the new key. The council weighs how long the window was (how many browsers loaded a page in it), that the shares are revoked, and that partners have been told to have their users clear site data (the two steps after the redeploy; [contract-paused](#contract-paused)).

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> owner:call pause --yes
   ```

3. **Redeploy known-good code** (who: the Tech Lead). From a reviewed commit: the API, then a fresh page build and both page Workers.

   ```sh
   corepack pnpm --filter @hana-id/api run gen <env>
   corepack pnpm --filter @hana-id/api run deploy
   corepack pnpm --filter @hana-id/web build
   corepack pnpm --filter @hana-id/api run deploy:pages
   ```

4. **Rename every script and stylesheet: raise the asset epoch, build and deploy the pages again** (who: the Tech Lead). Whoever served the pages chose how long browsers keep their files; our one hour does not apply to them. A browser that loaded their copy of a sign-in script, the stylesheet or the vault’s script may hold it, under the very name the clean source builds to, for as long as their header said (a year is possible). The clean pages name each file with a checksum, so such a browser refuses their copy: the sign-in page stays empty (a script) or shows unstyled (the stylesheet), and the vault does not start (its script is one file, refused in every browser: no sign-in or wallet in that browser), for that long. In Firefox and Safari the checksum does not reach every sign-in script, and a shared script of theirs keeps running. To end all of it: in a reviewed commit raise `ASSET_EPOCH` by one in `packages/web/scripts/build-auth-pages.ts` (never lower it), then build and deploy the pages again; if that commit is ready, make it the clean redeploy itself. Every script and stylesheet, the vault’s script included, then has a new name that no browser holds. The check line, run against a script named in the new `/login`, prints `public, max-age=3600, must-revalidate`: our Worker, our header. The rename does not fix what the next step lists.

   ```sh
   corepack pnpm --filter @hana-id/web build
   corepack pnpm --filter @hana-id/api run deploy:pages
   curl -sI https://<auth origin>/assets/<a script named in /login's HTML> | grep -i cache-control
   ```

5. **What may still run in browsers after the clean pages are up: there is no end time** (who: the Tech Lead). Two things neither the clean deploy nor the rename reaches, because the browser does not ask our origin for a fresh page: (1) a page they served with a long lifetime (ours are never kept; theirs may be), the vault page included: the browser shows their page again without asking, and it loads whatever script it names; (2) a service worker they left on either origin: it answers for that origin until the browser replaces or drops it. (The vault’s script is no longer a third: a clean vault page names it by a checksum and a renamed file, so their copy of it is refused, then never asked for.) Two things would bring their scripts back, so never do either after a compromise: lowering `ASSET_EPOCH`, and rolling the vault Worker back to a build from before 2026-12-09 (such a build serves the tag `src="/vault.js"` with no checksum, so a copy they left at that name runs again in every browser that kept it). So the hour is a minimum here, never an end: do not give partners an end time for the window. Say when the origin was taken back and when the clean pages went up, and that a browser which opened a Journear page in the window may run their code until its site data for both origins is cleared (a person can clear it in the browser’s settings). What unpausing risks: after the unpause, anyone who signs in on a browser still running their page or their service worker hands them the new key. What the council weighs before it: how long the window was (how many browsers loaded a page in it), that the vault shares are revoked, and that partners have been told to have their users clear site data. Decide the unpause knowing this ([contract-paused](#contract-paused)). Bounding it is an open issue: docs/security.md "Known open issues", the page-serving trust root.

6. **Rotate every API secret** (who: the Tech Lead). The updater key ([updater-key-stolen](#updater-key-stolen)), both relayer pools ([relayer-key-stolen](#relayer-key-stolen)), `VAULT_KEK` with every share revoked ([vault-kek-leaked](#vault-kek-leaked)), and the identity token signing key ([identity-signing-key-compromised](#identity-signing-key-compromised)). The admin Worker's copy of `WATCHDOG_STATUS_TOKEN` too, once batch C exists.

7. **Check D1 for tampering** (who: the Tech Lead). Origins decide `frame-ancestors` and parent-origin checks; settings include `raw_sign` and policies (a bare D1 write skips their pending delay). Remove origins nobody added; suspend apps you can't verify.

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> app:list --remote
   corepack pnpm --filter @hana-id/scripts run admin <env> app:settings <app id | publishable key> --remote
   corepack pnpm --filter @hana-id/scripts run admin <env> app:origins:remove --app <app id | publishable key> --origin <origin> --remote
   corepack pnpm --filter @hana-id/scripts run admin <env> app:suspend --app <app id | publishable key> --remote
   ```

8. **Instant sign-in: switch it off, wait out the sessions, then clean the records** (who: the Tech Lead). Only if instant sign-in has been on in the env (`instant-signin:status`). Whoever held the API or the account could change the records in D1 (an address, a salt, a state), read `FINGERPRINT_SALT_KEY` (playbook `fingerprint-salt-key-leaked`), and serve or relay anything: raise the generation unless you can show no record changed. First switch the env off: every lookup then answers "not known", so nothing is shown early anywhere and the API writes no record. Then wait 7 days (the longest a session lives on chain once the contract is layout v6; 24 hours before it), or retire every session at once with `set_sessions_valid_from_ms` (council): the contract takes a record from anyone holding a live session on the wallet, whatever the env’s switch says, so a session opened during the window could still write. Then choose: `instant-signin:stop-sending '*'` (no record counts as confirmed any more: a partner page gets a record only after a later full sign-in confirms it again, and a wrong record then fails that check and is withdrawn, though the sign-in window may show it for a few seconds first), or, if records may have been written or changed during the window, raise the generation (docs/operations.md "Instant sign-in: raising the generation": a release of the contract and the API, not a command), which starts every record afresh. Only then `instant-signin:on`.

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:off --reason "<why>" --remote
   corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:off --reason "<why>" --remote --yes
   corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:stop-sending '*' --reason "<why>" --remote
   corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:stop-sending '*' --reason "<why>" --remote --yes
   ```

9. **Tell partners** (who: the Tech Lead). Before the unpause. Their security contacts: when the window began and when the clean pages went up, with no end time (the step on what may still run in browsers says why), that users who opened their app in it should move funds to a new key, and that every user should clear the site data of the two Journear origins in their browser before signing in again. Not built yet: batch C's partner notice email (D86's notice channel).

**Verify**

- Deployed versions match the reviewed commit; `GET /v1/health` answers for the env.
- `admin <env> governance:status`: no findings; the watchdog quiet.
- Every app's origins and settings checked.

**Follow-ups**

- Post-mortem; any rule change becomes a decision (`pnpm decision:new`). Bounding the page-serving trust root is an open issue (`docs/security.md`).

**Refs:** [`docs/security.md#what-a-compromise-gives`](security.md#what-a-compromise-gives), [`docs/governance-spec.md#what-each-party-can-do-after-this-batch`](governance-spec.md#what-each-party-can-do-after-this-batch), D83 (`docs/decisions.md`), D994 (`docs/decisions.md`) · **See also:** [updater-key-stolen](#updater-key-stolen), [relayer-key-stolen](#relayer-key-stolen), [vault-kek-leaked](#vault-kek-leaked), [hana-origin-compromised](#hana-origin-compromised), [contract-paused](#contract-paused), [user-key-leaked](#user-key-leaked)

<a id="hana-origin-compromised"></a>

### Vault or auth origin compromised (domain or DNS)

`hana-origin-compromised` · critical

`vaultOrigin` or `authOrigin` serves someone else's code (a hijacked domain, DNS record or route).

**Signals**

- The pages serve unexpected content or certificates; registrar or DNS changes nobody made.
- sandbox-dev uses workers.dev origins: there it is the Cloudflare account ([api-or-cloudflare-compromised](#api-or-cloudflare-compromised)).

**Impact**

- `vaultOrigin`: every key of every user who loads it (PRK in memory; a page on that origin can read its IndexedDB records and unlock live shares). `authOrigin`: tokens of the logins it handles, approvals it shows, key exports.
- Users who loaded a hijacked page: their keys are exposed and must be moved (can't be undone).

**Steps**

1. **Take the domain back** (who: the Tech Lead). Registrar and DNS provider: credentials, MFA, records, registrar lock (no repo tooling). Production uses two registrable domains (D38), so check both.

2. **Stop key extraction** (who: council (2 of 3)). Pause (stops new logins and derivation), and the Tech Lead revokes every vault share so persisted logins can't be unlocked by the hijacked page (users log in again). Each revoked share answers "signed out" while its row is kept (7 days from its sign-in), then "unknown" (D1014: the record of sign-outs that outlived the row, D996, is retired).

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> owner:call pause --yes
   corepack pnpm --dir apps/api exec wrangler d1 execute <cloudflare.d1Name> --remote --command "UPDATE vault_shares SET revoked_at = CAST(strftime('%s','now') AS INTEGER) * 1000, share_enc = x'' WHERE revoked_at IS NULL"
   ```

3. **Redeploy the page Workers** (who: the Tech Lead). Once the origins are back.

   ```sh
   corepack pnpm --filter @hana-id/web build
   corepack pnpm --filter @hana-id/api run deploy:pages
   ```

4. **Rename every script and stylesheet: raise the asset epoch, build and deploy the pages again** (who: the Tech Lead). Whoever served the pages chose how long browsers keep their files; our one hour does not apply to them. A browser that loaded their copy of a sign-in script, the stylesheet or the vault’s script may hold it, under the very name the clean source builds to, for as long as their header said (a year is possible). The clean pages name each file with a checksum, so such a browser refuses their copy: the sign-in page stays empty (a script) or shows unstyled (the stylesheet), and the vault does not start (its script is one file, refused in every browser: no sign-in or wallet in that browser), for that long. In Firefox and Safari the checksum does not reach every sign-in script, and a shared script of theirs keeps running. To end all of it: in a reviewed commit raise `ASSET_EPOCH` by one in `packages/web/scripts/build-auth-pages.ts` (never lower it), then build and deploy the pages again; if that commit is ready, make it the clean redeploy itself. Every script and stylesheet, the vault’s script included, then has a new name that no browser holds. The check line, run against a script named in the new `/login`, prints `public, max-age=3600, must-revalidate`: our Worker, our header. The rename does not fix what the next step lists.

   ```sh
   corepack pnpm --filter @hana-id/web build
   corepack pnpm --filter @hana-id/api run deploy:pages
   curl -sI https://<auth origin>/assets/<a script named in /login's HTML> | grep -i cache-control
   ```

5. **What may still run in browsers after the clean pages are up: there is no end time** (who: the Tech Lead). Two things neither the clean deploy nor the rename reaches, because the browser does not ask our origin for a fresh page: (1) a page they served with a long lifetime (ours are never kept; theirs may be), the vault page included: the browser shows their page again without asking, and it loads whatever script it names; (2) a service worker they left on either origin: it answers for that origin until the browser replaces or drops it. (The vault’s script is no longer a third: a clean vault page names it by a checksum and a renamed file, so their copy of it is refused, then never asked for.) Two things would bring their scripts back, so never do either after a compromise: lowering `ASSET_EPOCH`, and rolling the vault Worker back to a build from before 2026-12-09 (such a build serves the tag `src="/vault.js"` with no checksum, so a copy they left at that name runs again in every browser that kept it). So the hour is a minimum here, never an end: do not give partners an end time for the window. Say when the origin was taken back and when the clean pages went up, and that a browser which opened a Journear page in the window may run their code until its site data for both origins is cleared (a person can clear it in the browser’s settings). What unpausing risks: after the unpause, anyone who signs in on a browser still running their page or their service worker hands them the new key. What the council weighs before it: how long the window was (how many browsers loaded a page in it), that the vault shares are revoked, and that partners have been told to have their users clear site data. Decide the unpause knowing this ([contract-paused](#contract-paused)). Bounding it is an open issue: docs/security.md "Known open issues", the page-serving trust root.

6. **Instant sign-in: switch it off, wait out the sessions, then clean the records** (who: the Tech Lead). Only if instant sign-in has been on in the env (`instant-signin:status`). A hijacked vault page holds each signed-in person’s session key: it could withdraw their records, write wrong entries on chain for wallets that had none yet, and show anything early. First switch the env off: every lookup then answers "not known", so nothing is shown early anywhere and the API writes no record. Then wait 7 days (the longest a session lives on chain once the contract is layout v6; 24 hours before it), or retire every session at once with `set_sessions_valid_from_ms` (council): the contract takes a record from anyone holding a live session on the wallet, whatever the env’s switch says, so a session opened during the window could still write. Then choose: `instant-signin:stop-sending '*'` (no record counts as confirmed any more: a partner page gets a record only after a later full sign-in confirms it again, and a wrong record then fails that check and is withdrawn, though the sign-in window may show it for a few seconds first), or, if records may have been written or changed during the window, raise the generation (docs/operations.md "Instant sign-in: raising the generation": a release of the contract and the API, not a command), which starts every record afresh. Only then `instant-signin:on`.

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:off --reason "<why>" --remote
   corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:off --reason "<why>" --remote --yes
   corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:stop-sending '*' --reason "<why>" --remote
   corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:stop-sending '*' --reason "<why>" --remote --yes
   ```

7. **Tell partners** (who: the Tech Lead). Before the unpause. When the window began and when the clean pages went up, with no end time (the step on what may still run in browsers says why); affected users move funds ([user-key-leaked](#user-key-leaked)); and every user should clear the site data of the two Journear origins in their browser before signing in again.

8. **Unpause** (who: council (2 of 3)). After the pages are verified and renamed and partners are told. What unpausing risks: anyone who then signs in on a browser still running the other party’s page or service worker hands them the new key. The council weighs how long the window was (how many browsers loaded a page in it), that the shares are revoked (the step above), and that partners have been told to have their users clear site data ([contract-paused](#contract-paused)).

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> owner:call unpause --yes
   ```

**Verify**

- Both origins serve the current build with their CSP; a smoke login works.

**Follow-ups**

- Changing an origin breaks every own-client partner's Google redirect registration (not addresses).

**Refs:** [`docs/security.md#what-a-compromise-gives`](security.md#what-a-compromise-gives), D38 (`docs/decisions.md`), D66 (`docs/decisions.md`), D994 (`docs/decisions.md`) · **See also:** [api-or-cloudflare-compromised](#api-or-cloudflare-compromised), [user-key-leaked](#user-key-leaked), [contract-paused](#contract-paused)

<a id="watchdog-down"></a>

### Watchdog down (silent, heartbeat missing)

`watchdog-down` · critical

The watchdog stopped running: no cancels of forged keys, no pause, no confirmations, no alerts. The dead-man's switch is what tells you.

**Signals**

- The heartbeat provider's own alert (pings stopped: 5-min period, ~10-min grace) to both founders.
- The portal's silence banner (`/status` `silent: true`, no finished run within two intervals); `last_run` old or `outcome: error` (a failing run skips the heartbeat on purpose).

**Impact**

- A forged pending key goes live if nobody cancels it within `issuer_key_delay_ms`. Google's rotations wait their full delay (no confirmations): `503 issuer_key_pending` for the new kid meanwhile.
- A Cloudflare-wide outage takes the API and the watchdog down together; the heartbeat on a third provider still reports it.

**Steps**

1. **Watch the queue by hand** (who: the Tech Lead). Until it runs again: check pending key changes well within `issuer_key_delay_ms`; any pending Add Google doesn't publish (`jwks: absent` / `mismatch`) is cancelled by the council at once.

   ```sh
   curl -s <apiUrl>/v1/governance | jq '{paused, keyChanges, issuers, updater}'
   corepack pnpm --filter @hana-id/scripts run admin <env> owner:call cancel_issuer_key_change --args '{"id":<id>}' --yes
   ```

2. **Find why** (who: the Tech Lead). Logged in to the watchdog's Cloudflare account: the cron trigger (trigger changes take minutes to apply), the Worker's errors, D1. `/status` `last_run` shows the last outcome and each check.

   ```sh
   curl -H "authorization: Bearer $(jq -r .WATCHDOG_STATUS_TOKEN .secrets/<env>/watchdog-secrets.json)" https://<workerName>.<subdomain>.workers.dev/status
   ```

3. **Redeploy** (who: the Tech Lead). From `apps/watchdog`, logged in to the watchdog's account (never from CI); secrets again from the file if they were lost. Secrets before the deploy: a run without them has no alert channels and no key, and a first run (a new D1) would record its state with its alerts lost. If the Worker itself is gone, the checked upload stops at `Worker … not found`: leave out its `secret list … &&` part (the upload then creates the Worker), then deploy.

   ```sh
   corepack pnpm --filter @hana-id/watchdog gen <env>
   corepack pnpm --dir apps/watchdog exec wrangler secret list --name <watchdog.cloudflare.workerName> >/dev/null && corepack pnpm --dir apps/watchdog exec wrangler secret bulk ../../.secrets/<env>/watchdog-secrets.json
   corepack pnpm --filter @hana-id/watchdog run deploy
   ```

4. **If its D1 was lost or damaged: restore it** (who: the Tech Lead). Logged in to the watchdog's account: Time Travel back to a minute before the loss (30 days). A point after its first run keeps `initialized_at`, so the pause still works; first compare the active kids with Google's JWKS (an active kid Google published and dropped entirely inside the gap would look never published and be paused). The next runs re-alert every governance change since the point (check, then acknowledge) and re-raise conditions still true.

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> governance:status
   corepack pnpm --dir apps/watchdog exec wrangler d1 time-travel info <watchdog.cloudflare.d1Name>
   corepack pnpm --dir apps/watchdog exec wrangler d1 time-travel info <watchdog.cloudflare.d1Name> --timestamp=<RFC 3339 time before the loss>
   corepack pnpm --dir apps/watchdog exec wrangler d1 time-travel restore <watchdog.cloudflare.d1Name> --bookmark=<bookmark>
   ```

5. **If it can't be restored: the first-run caveat** (who: the Tech Lead). Past 30 days, a point before its first run, or a new database: the next run is a first run. It records Google's current JWKS as known and alerts, without pausing, on any active kid not in it. Check every first-run alert by hand ([unknown-active-key-first-run](#unknown-active-key-first-run)) and the pending queue; a forged key active at that moment is not paused.

   ```sh
   curl -s <apiUrl>/v1/governance | jq '{paused, delays, keyChanges, pendingUpgrade, pendingOwner, pendingWithdrawal}'
   ```

**Verify**

- `/status`: `last_run.outcome: "ok"`, `silent: false`, `heartbeat.ok`; the heartbeat provider shows the check up.

**Follow-ups**

- A second watchdog on another provider (D125 later option) removes this single point.

**Refs:** [`docs/operations.md#watchdog-service-appswatchdog`](operations.md#watchdog-service-appswatchdog), [`docs/operations.md#the-watchdogs-d1`](operations.md#the-watchdogs-d1), [`apps/watchdog/README.md#alerts-d85`](../apps/watchdog/README.md#alerts-d85), D83 (`docs/decisions.md`), D125 (`docs/decisions.md`), D152 (`docs/decisions.md`) · **See also:** [watchdog-degraded](#watchdog-degraded), [watchdog-compromised](#watchdog-compromised), [forged-active-key](#forged-active-key), [unknown-active-key-first-run](#unknown-active-key-first-run)

<a id="watchdog-compromised"></a>

### Watchdog compromised (its Cloudflare account, `WATCHDOG_KEY` or status token)

`watchdog-compromised` · critical

Someone holds the watchdog's key, its status token or its Cloudflare account. Its key has DoS power only; the account also holds its alert credentials.

**Signals**

- Cancels of genuine Google keys, pauses or updater-key deletions without a matching forgery; the watchdog account sending what this watchdog didn't log.
- An unexpected `first_run` (its D1 emptied or replaced), acks nobody made, or logins to its Cloudflare account nobody made.

**Impact**

- `WATCHDOG_KEY`: cancel every key change (Google's next key never activates: logins with it fail), pause, delete updater keys, confirm early only a change someone already proposed. It can't post a key; forging needs the updater key or the owner as well.
- `WATCHDOG_STATUS_TOKEN`: read the status and ack alerts, which stops only re-sends of alerts already paged (never a first alert or a check), and send a test page labelled TEST, at most one per 5 min (D449).
- The account: the key, the token, its SendGrid, Slack and paging credentials, and its D1 (its history: an emptied D1 means a first run that never pauses).

**Steps**

1. **Cut the key off** (who: the Tech Lead). Delete `WATCHDOG_KEY`'s public key from `watchdog.account` with that account's full-access key (keychain): immediate, and the account stays a watchdog. `secrets <env> init` prints the public key of the key in the file. If the watchdog account itself is lost, the council removes it instead (`remove_watchdog`: immediate, but every key change then waits `governance_delay_ms` until another watchdog may confirm).

   ```sh
   corepack pnpm --filter @hana-id/watchdog secrets <env> init
   near account delete-keys <watchdog.account> public-keys <ed25519:…> network-config testnet sign-with-legacy-keychain send
   corepack pnpm --filter @hana-id/scripts run admin <env> owner:call remove_watchdog --args '{"account_id":"<watchdog.account>"}' --yes
   ```

2. **Undo what it did** (who: council (2 of 3)). Unpause if it paused without a forged active key ([contract-paused](#contract-paused)); re-add the updater key ([updater-key-stolen](#updater-key-stolen)'s Rotate step); Google's cancelled kids are re-proposed by the API cron after its 1 h hold.

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> owner:call unpause --yes
   corepack pnpm --filter @hana-id/scripts run post-google-keys <env>
   ```

3. **Take the account back** (who: the Tech Lead). The watchdog's Cloudflare account: password, MFA, API tokens, members (no repo tooling).

4. **Rotate WATCHDOG_KEY** (who: the Tech Lead). Remove `WATCHDOG_KEY` from `.secrets/<env>/watchdog-secrets.json` in an editor (never print it), run `secrets <env> init` (a new key; it prints the near CLI command that adds it as a function-call key: run it), upload the file, then delete the old key on chain if step 1 hasn't.

   ```sh
   corepack pnpm --filter @hana-id/watchdog secrets <env> init
   corepack pnpm --dir apps/watchdog exec wrangler secret list --name <watchdog.cloudflare.workerName> >/dev/null && corepack pnpm --dir apps/watchdog exec wrangler secret bulk ../../.secrets/<env>/watchdog-secrets.json
   ```

5. **Rotate the status token and the alert credentials** (who: the Tech Lead). The token the same way (remove it from the file, `init` makes a new one), then on both Workers (the admin Worker's copy too, once batch C exists). SendGrid, Slack, the paging app and the heartbeat URL: replace each in its provider and in the file, then upload.

   ```sh
   corepack pnpm --filter @hana-id/watchdog secrets <env> init
   corepack pnpm --filter @hana-id/watchdog secrets <env> check
   corepack pnpm --dir apps/watchdog exec wrangler secret list --name <watchdog.cloudflare.workerName> >/dev/null && corepack pnpm --dir apps/watchdog exec wrangler secret bulk ../../.secrets/<env>/watchdog-secrets.json
   ```

6. **A lost D1: restore it, or check the first run** (who: the Tech Lead). Restore its D1 with Time Travel to a minute before the intrusion (operations "The watchdog's D1"; a point after its first run keeps the pause working). Past 30 days or with nothing to restore: redeploy against a fresh D1 (setup step 5) and check every first-run alert by hand ([unknown-active-key-first-run](#unknown-active-key-first-run)).

   ```sh
   corepack pnpm --dir apps/watchdog exec wrangler d1 time-travel info <watchdog.cloudflare.d1Name> --timestamp=<RFC 3339 time before the loss>
   corepack pnpm --dir apps/watchdog exec wrangler d1 time-travel restore <watchdog.cloudflare.d1Name> --bookmark=<bookmark>
   corepack pnpm --filter @hana-id/watchdog gen <env>
   corepack pnpm --filter @hana-id/watchdog run deploy
   ```

**Verify**

- `/status`: every check ok, channels configured; only the new key on `watchdog.account` besides its full-access key.
- `admin <env> governance:status`: no findings, the watchdog listed (or re-added).

**Follow-ups**

- Re-adding a removed watchdog restarts its confirm delay (`governance_delay_ms`).

**Refs:** [`docs/operations.md#watchdog-service-appswatchdog`](operations.md#watchdog-service-appswatchdog), [`docs/security.md#key-and-secret-inventory`](security.md#key-and-secret-inventory), [`docs/contract-interface.md#watchdogs`](contract-interface.md#watchdogs), D86 (`docs/decisions.md`) · **See also:** [watchdog-down](#watchdog-down), [contract-paused](#contract-paused), [unknown-active-key-first-run](#unknown-active-key-first-run)

<a id="council-member-key"></a>

### A council member's key lost or compromised

`council-member-key` · critical

One of the three council keys (a founder's Ledger or the offline backup) is lost or in someone else's hands. The council still acts with the other two; replace the member.

**Signals**

- A lost or stolen Ledger, a backup holder who can't be reached, or a vote or proposal the member didn't make (`owner:proposals`).

**Impact**

- One key alone can propose and vote once: nothing executes without a second key, for every proposal kind (D81). One more compromise would give an attacker the council.
- Two keys compromised: the attacker is the owner ([unexpected-owner-action](#unexpected-owner-action)).

**Steps**

1. **Reject the member's stray proposals** (who: council (2 of 3)). List open proposals; never approve one nobody explained. Two remaining members each cast a `VoteReject` (`owner:vote --reject`): two rejections close it as `Rejected`, so it can never execute even if the lost key turns up again. Off dev envs each member signs the same `act_proposal` command as an approval, with `"action":"VoteReject"`.

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> owner:proposals
   corepack pnpm --filter @hana-id/scripts run admin <env> owner:vote <proposal id> --member <member> --reject --yes
   ```

2. **Replace the member** (who: council (2 of 3)). The new member creates their account first (a Ledger key on mainnet). `council:replace-member` proposes `RemoveMemberFromRole` for the old member, then `AddMemberToRole` for the new one, signed by a remaining member (the old one never signs): read the plan without `--yes`. The removal goes first and cuts the key off; until the addition executes the council is 2 of 2, so both remaining members approve it straight away. Dev envs: add `--approve-with <second member>` to approve both in the same command; elsewhere it prints each remaining member's `act_proposal` for each proposal. Each executed change raises a critical `governance_change` (`owner_policy`): expected, acknowledge it.

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> council:replace-member --remove <old member> --add <new member> --member <member>
   corepack pnpm --filter @hana-id/scripts run admin <env> council:replace-member --remove <old member> --add <new member> --member <member> --yes
   corepack pnpm --filter @hana-id/scripts run admin <env> owner:proposals
   ```

3. **Update the manifest** (who: the Tech Lead). Once both proposals executed, run `council:replace-member` again with `--yes` (on dev envs with `--approve-with` the first run already did): it checks the DAO's group is the new council at 2 of 3 and writes `council.members` in `envs/<env>.json`, the new member in the old one's place. Commit it (code-owner review); `deploy-contract` blocks until the DAO's policy is exactly the manifest's council at 2 of 3.

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> council:replace-member --remove <old member> --add <new member> --member <member> --yes
   corepack pnpm --filter @hana-id/scripts run admin <env> governance:status
   corepack pnpm --filter @hana-id/scripts run council-setup <env>
   corepack pnpm --filter @hana-id/scripts run deploy-contract <env>
   ```

**Verify**

- `admin <env> governance:status`: no findings (the policy is the manifest's council, 2 of 3 for every kind).
- `deploy-contract <env>` dry run without blockers (`council-setup <env>` dry run on dev envs).

**Follow-ups**

- Mainnet: where the backup key is held is decided before mainnet (D81); record the replacement.

**Refs:** [`docs/operations.md#replacing-a-council-member`](operations.md#replacing-a-council-member), [`docs/operations.md#owner`](operations.md#owner), [`docs/operations.md#owner-council-sputnik-dao-v2-d81`](operations.md#owner-council-sputnik-dao-v2-d81), D81 (`docs/decisions.md`), D151 (`docs/decisions.md`) · **See also:** [unexpected-owner-action](#unexpected-owner-action), [governance-change](#governance-change)

<a id="unexpected-owner-action"></a>

### Unexpected owner action: upgrade, owner transfer, withdrawal or another council call

`unexpected-owner-action` · critical

A council call nobody on the council made: two council keys were used. Cancel what is pending, and use the governance delay to warn partners.

**Signals**

- A `governance_change` (or `config_change`, `unverifiable_key_change`, `forged_key_change` with `by` = the owner) that matches no proposal anyone explains.
- A DAO proposal with approvals from members who didn't vote.

**Impact**

- Two of three council keys act as the owner: after `governance_delay_ms` any upgrade (anything, including forging tokens), owner transfer or surplus withdrawal; at once config, pause/unpause, removing issuer keys and watchdogs, updater keys.
- Can't install a key or code faster than the governance delay; a pending upgrade, owner transfer or withdrawal is public and cancellable until then. Pause doesn't stop `execute_upgrade`.
- If the attacker really holds two keys they can re-propose after each cancel and reshape the DAO: from inside the council that can't be undone; the delay is the defence.

**Steps**

1. **Establish who voted** (who: the Tech Lead). The proposal's votes name the members; talk to each of them on a channel you trust.

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> owner:proposals
   corepack pnpm --filter @hana-id/scripts run admin <env> governance:status
   curl -s <apiUrl>/v1/governance | jq '{paused, delays, keyChanges, pendingUpgrade, pendingOwner, pendingWithdrawal}'
   ```

2. **Reject open proposals nobody explained** (who: council (2 of 3)). Before a second key approves them: each honest member casts a `VoteReject`; two rejections close a proposal for good.

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> owner:proposals
   corepack pnpm --filter @hana-id/scripts run admin <env> owner:vote <proposal id> --member <member> --reject --yes
   ```

3. **Cancel what is pending** (who: council (2 of 3)). With the two honest keys, if there are two.

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> owner:call cancel_upgrade --yes
   corepack pnpm --filter @hana-id/scripts run admin <env> owner:call cancel_owner_proposal --yes
   corepack pnpm --filter @hana-id/scripts run admin <env> owner:call cancel_withdrawal --yes
   ```

4. **Replace the compromised member** (who: council (2 of 3)). One key compromised: [council-member-key](#council-member-key). Two: there is no honest majority; go to the next step.

5. **Warn partners and users within the delay** (who: the Tech Lead). Before the pending action's executable time: partners' security contacts, and users told to export keys and move funds (D41). Not built yet: batch C's notice email to every org's security contacts and the pending-upgrades page (D86).

**Verify**

- `get_governance()` has no pending upgrade, owner or withdrawal nobody made; `admin <env> governance:status`: no findings.

**Follow-ups**

- Record the incident as a decision (`pnpm decision:new`); review how the keys were reached.

**Refs:** [`docs/governance-spec.md#what-each-party-can-do-after-this-batch`](governance-spec.md#what-each-party-can-do-after-this-batch), [`docs/operations.md#owner-actions-through-the-council`](operations.md#owner-actions-through-the-council), [`docs/contract-interface.md#upgrades`](contract-interface.md#upgrades), D81 (`docs/decisions.md`), D84 (`docs/decisions.md`), D86 (`docs/decisions.md`) · **See also:** [governance-change](#governance-change), [council-member-key](#council-member-key)

<a id="contract-paused"></a>

### Contract paused (by the watchdog or by mistake): unpausing safely

`contract-paused` · critical

Logins and derivation answer `503 paused`. Find who paused and why; unpause only once the cause is gone.

**Signals**

- `503 paused` (`retry-after: 60`) on `/v1/sessions`, `/v1/login`, `/v1/derive`; a `governance_change` alert for `paused`.
- `get_config().paused`, the `paused {by}` event.

**Impact**

- Every login and derivation stops; revocation, vault share endpoints, cancels, governance, `execute_upgrade` and views still work. OIDC owner actions and `execute_change` fail on chain.
- Each unpause gives every pending scope change a full `change_delay_ms` again (`changes_unlock_floor_ms`): partners' legitimate changes wait longer.

**Steps**

1. **Find who paused** (who: the Tech Lead). The `paused` event's `by`, or the watchdog's actions log. The watchdog pauses only on an active key Google doesn't publish: then follow [forged-active-key](#forged-active-key) (unpausing first only makes it pause again).

   ```sh
   curl -H "authorization: Bearer $(jq -r .WATCHDOG_STATUS_TOKEN .secrets/<env>/watchdog-secrets.json)" https://<workerName>.<subdomain>.workers.dev/actions
   corepack pnpm --filter @hana-id/scripts run admin <env> governance:status
   ```

2. **Check nothing forged is active** (who: the Tech Lead). `governance:status` reports any active Google key Google's JWKS doesn't publish. A pause by mistake with no forged key needs no session floor.

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> governance:status
   ```

3. **A watchdog pausing wrongly** (who: council (2 of 3)). A buggy or rogue watchdog that keeps pausing: cut its key off or remove it ([watchdog-compromised](#watchdog-compromised)).

4. **Unpause** (who: council (2 of 3)). At once, no delay (D82). The API sees it within 10 s.

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> owner:call unpause --yes
   ```

**Verify**

- `GET /v1/governance` `paused: false`; a smoke login works; no new pause at the next watchdog run.

**Follow-ups**

- Tell partners when logins stopped and resumed, and that pending scope changes got a new timelock.

**Refs:** [`docs/operations.md#pause`](operations.md#pause), [`docs/contract-interface.md#pause`](contract-interface.md#pause), D82 (`docs/decisions.md`), D86 (`docs/decisions.md`) · **See also:** [forged-active-key](#forged-active-key), [watchdog-compromised](#watchdog-compromised)

<a id="google-jwks-outage"></a>

### Google's JWKS unreachable, or a Google rotation stuck

`google-jwks-outage` · warning

Google's signing keys can't be fetched, or Google's new kid isn't active on chain yet: logins signed with that kid get `503 issuer_key_pending`.

**Signals**

- `503 issuer_key_pending` on logins (the vault retries once, then tells users to try again in a few minutes).
- `jwks_failing` from the watchdog; API `issuer_keys_unavailable`; a pending Add in `keyChanges` with `jwks: match` that isn't confirmed.

**Impact**

- Existing logins with active kids keep working (the API serves its JWKS cache up to 6 h stale on a fetch failure; the contract checks on-chain keys).
- A new Google kid can't be used until it is active: confirmed by a confirm-capable watchdog, or after `issuer_key_delay_ms` (or `governance_delay_ms` while no watchdog may confirm, or after a watchdog removal). Nothing can make it faster.

**Steps**

1. **See where the kid is** (who: the Tech Lead). No pending change for it: the cron hasn't proposed (no `KEYS_UPDATER_KEY`, `send_failed`, `queue_full`). Pending with `jwks: match`: waiting for a confirmation or its executable time.

   ```sh
   curl -s <apiUrl>/v1/governance | jq '{paused, keyChanges, issuers, updater}'
   curl -s <apiUrl>/v1/governance | jq '.updater'
   ```

2. **Propose or execute it** (who: anyone). The Tech Lead syncs by hand (signs with the updater key); once due anyone may execute. The owner may post a key too, but it waits the same delay (D86).

   ```sh
   corepack pnpm --filter @hana-id/scripts run post-google-keys <env> --dry-run
   corepack pnpm --filter @hana-id/scripts run post-google-keys <env>
   corepack pnpm --filter @hana-id/scripts run post-google-keys <env> --execute
   near contract call-function as-transaction <signer> execute_issuer_key_change json-args '{"id":<id>}' prepaid-gas '30 Tgas' attached-deposit '0 NEAR' sign-as <any funded account> network-config testnet sign-with-legacy-keychain send
   ```

3. **Restore what blocks it** (who: the Tech Lead). A deleted updater key: install a fresh one ([updater-key-stolen](#updater-key-stolen)'s Rotate step). A watchdog that can't confirm: [confirm-failed](#confirm-failed) / [watchdog-cannot-act](#watchdog-cannot-act). A JWKS outage on Google's side: wait; nothing on Journear's side fixes it.

**Verify**

- The kid is in `issuers`; logins with it succeed.

**Follow-ups**

- Keep the issuer-key delay well under Google's measured lead time (`admin <env> issuer-keys:lead-times --remote`, D80).

**Refs:** [`docs/operations.md#google-signing-keys-jwks`](operations.md#google-signing-keys-jwks), [`docs/operations.md#issuer-key-lead-times-d33`](operations.md#issuer-key-lead-times-d33), D80 (`docs/decisions.md`), D86 (`docs/decisions.md`) · **See also:** [key-sync-stalled](#key-sync-stalled), [confirm-failed](#confirm-failed), [watchdog-degraded](#watchdog-degraded)

<a id="google-enforces-coop"></a>

### Google enforces COOP on its sign-in pages (the COOP canary fails)

`google-enforces-coop` · warning

A page of the login popup's trip (Google's sign-in pages, or Journear's callback) sends an enforcing Cross-Origin-Opener-Policy: the vault's popup-close watch (D347) can read a popup that is still at Google as closed and cancel the login.

**Signals**

- `coop-canary <env>` exits 1 with `enforces Cross-Origin-Opener-Policy` (or `-Embedder-Policy`) on a page other than Google's error page, or its browser check reads `popup.closed` true while the popup is open (D386).
- Partners or users report `login_cancelled` with `data.reason: 'popup_closed'` while the user was still signing in at Google.

**Impact**

- Enforcement on Google's first page: D347's 8 s rule takes the close for a COOP switch and stops the watch, so logins still finish through the relay; a user who really closes the popup waits for the 5-minute `login_timeout` instead of `login_cancelled`.
- Enforcement on a later page (one the user reaches after 8 s: the password, a second factor, consent): the login is cancelled while the user is still at Google. Those users cannot sign in with Google until the watch is changed.
- An enforcing policy on Journear's own callback or auth pages is a Journear regression: those pages must send none (docs/api.md), and the callback's `back` signal to the vault needs its opener.

**Steps**

1. **Confirm and find the page** (who: the Tech Lead). Run the canary again: the header check names each enforcing hop (status, host and path) under each User-Agent; the browser check says in which browsers `.closed` flips, and at what time. A Google change that comes and goes (an experiment) still counts. A finding on Journear's host: revert the change that added the header and redeploy the page Workers.

   ```sh
   corepack pnpm --filter @hana-id/scripts run coop-canary <env>
   ```

2. **Hold the release** (who: the Tech Lead). Release nothing (pages, SDK) while the canary fails. What is live keeps working on the first page (the 8 s rule); on a later page, tell partners that Google logins may end with `login_cancelled` and that a retry does not help.

3. **Change the watch for the new policy** (who: the Tech Lead). A reviewed change to `packages/web/src/vault/login.ts` (`PopupTask.watchPopup`, `POPUP_WATCH`) with a decision entry: the usual fix stops the watch from the popup's `google` signal until its `back` (the whole Google trip, not only 8 s), so a close at Google is the 5-minute `login_timeout` again. Test it with the e2e Google stub's enforcing COOP (`apps/e2e/src/google-stub.ts` `coop`) on the page that enforces, then deploy the vault page Worker.

**Verify**

- `coop-canary <env>` passes, or its remaining finding is on a page the changed watch tolerates and the decision says so (then update the canary's rules with it).
- A Google login that waits longer than 8 s on the enforcing page is not cancelled; closing the popup on a Journear page still ends the login within seconds.

**Follow-ups**

- Update D347 and the partner guide's "A closed popup" (docs/integration.md) with what the watch now does.

**Refs:** [`docs/operations.md#before-each-release-the-coop-canary`](operations.md#before-each-release-the-coop-canary), D347 (`docs/decisions.md`), D386 (`docs/decisions.md`) · **See also:** [google-jwks-outage](#google-jwks-outage)

<a id="near-rpc-outage"></a>

### NEAR RPC outage

`near-rpc-outage` · warning

The manifest's `rpc` provider is down or wrong. The API fails over to its `apiRpcFallbacks` in order (or `rpcFallback` when unset, D435); the vault, the export window and the watchdog fall back to `rpcFallback`.

**Signals**

- `near_rpc_failover` warnings in the API's logs (the endpoint index passed over and why: `network`, `timeout`, `http_5xx`, `http_429`, `not_jsonrpc`, `not_synced`).
- `502 near_unavailable` on API endpoints once every API endpoint fails; `rpc_failing` from the watchdog (both its RPCs failed 3 runs).

**Impact**

- While only `rpc` is down the API keeps working through its fallbacks: each isolate pays one failed attempt (up to 8 s for a read, 20 s for a transaction when the node hangs) and then asks the fallbacks first for 30 s, so logins are slower, not broken. A fallback answers only when the endpoints before it gave no JSON-RPC answer; a node's answer, an error answer included, is never retried elsewhere.
- Logins, derives and owner actions through the API fail only when every API endpoint is down. Users with an unlocked or persisted vault keep signing (no chain call needed for the key). Logins of a linked identity (a member's path, through its account root) also need `rpcFallback` to answer: the vault confirms that path on both providers and refuses when either is down (D263).
- A broadcast that fails over sends the same signed transaction again (one hash, one nonce: it executes at most once). The API then polls its hash instead of trusting the second node's InvalidNonce or Expired, so a relay whose transaction never reached any node can wait out its 60 s and answer `504 timeout`; the user retries.
- A lying RPC can fail derives or refuse logins. It can't forge a CKD result for a user's own path (pinned key, pairing check), but it could forge one for a path whose secret it knows if the vault took its word that the user is a member of that account: the vault and the export window therefore confirm every member path on `rpc` and `rpcFallback` separately (D263). Keep the two on independent providers (the manifest schema refuses one registrable domain for both). Every `apiRpcFallbacks` provider is trusted like `rpc` for the API's views whenever the ones before it fail.

**Steps**

1. **Confirm it is the provider** (who: the Tech Lead). Check the provider's status and another provider. The API's failover lines say which endpoint (0 is `rpc`, then `apiRpcFallbacks` in order) failed and how.

   ```sh
   curl -s https://<worker-url>/v1/health
   corepack pnpm --dir apps/api exec wrangler tail <cloudflare.workerName> --search near_rpc_failover
   corepack pnpm --dir apps/api exec wrangler tail <cloudflare.workerName> --status error
   ```

2. **If every API endpoint fails, or the outage lasts** (who: the Tech Lead). Change `rpc` (and keep `rpcFallback` a different provider), or reorder or replace `apiRpcFallbacks` (1–3 https URLs, none of them `rpc`), in `envs/<env>.json` (code-owner review; testnet only: every script and the watchdog refuse another `chain_id`). A new provider must answer browsers (CORS) and every read within its own request limit (dRPC's free plan ends a request after 2 s with HTTP 408, D977). An `apiRpcFallbacks` change is the API's alone (and the admin status page's probes): `gen` and redeploy the API, or run `deploy:env`. `rpc` and `rpcFallback` are in much more: the vault and auth bundles and their CSP, the API, the email issuer, the admin, the watchdog, and on `sandbox*` envs the demo and stamps sites. Redeploy all of it with `deploy:env` (the dry run first).

   ```sh
   corepack pnpm --filter @hana-id/api run gen <env>
   corepack pnpm --filter @hana-id/api run deploy
   corepack pnpm deploy:env <env> --dry-run
   corepack pnpm deploy:env <env>
   ```

**Verify**

- `GET /v1/health` and a smoke login work; `near_rpc_failover` lines stop (or name only the endpoint you replaced); the watchdog's `rpc_failing` resolves.

**Follow-ups**

- If the primary stays bad, make a healthy fallback `rpc` rather than living on failover: every isolate still tries `rpc` again every 30 s.

**Refs:** [`docs/operations.md#accounts-and-services-per-environment`](operations.md#accounts-and-services-per-environment), [`docs/architecture.md#components`](architecture.md#components), [`docs/security.md#parties`](security.md#parties), D65 (`docs/decisions.md`), D435 (`docs/decisions.md`) · **See also:** [watchdog-degraded](#watchdog-degraded)

<a id="mpc-ckd-outage"></a>

### NEAR MPC / CKD outage

`mpc-ckd-outage` · critical

The NEAR MPC network doesn't answer `request_app_private_key`: new logins can't derive keys. The MPC is NEAR's, not Journear's.

**Signals**

- `422 ckd_failed` on `/v1/login` and `/v1/derive` (the session is committed with its one use spent).
- Derive latency far above the ~4.5 s MPC share.

**Impact**

- New logins and derivations fail; users with an unlocked or persisted vault keep signing (their PRK is already on the device).
- Never change `mpc`, `ckdDomainId` or `ckdNetworkKey` to work around it: they are part of every user's address. A new MPC network key changes every address (can't be undone): that is a decision, not a fix.

**Steps**

1. **Confirm it is the MPC** (who: the Tech Lead). Request logs: `ckd_failed` and `relayOutcome` timings; NEAR's MPC status channels.

   ```sh
   corepack pnpm --dir apps/api exec wrangler tail <cloudflare.workerName> --status error
   ```

2. **Tell partners** (who: the Tech Lead). Logins fail until the MPC recovers; persisted sessions keep working. Nothing on Journear's side restarts it.

3. **If the MPC public key changed** (who: the Tech Lead). Derives fail the pairing check against the pinned key. Read the key from ≥ 3 providers without writing (`--dry-run`); never re-pin without a recorded decision: it changes every address.

   ```sh
   corepack pnpm --filter @hana-id/scripts run fetch-ckd-key <env> --dry-run
   ```

**Verify**

- A smoke login derives; `ckd_failed` stops in the logs.

**Refs:** [`docs/security.md#trust-roots-in-one-paragraph`](security.md#trust-roots-in-one-paragraph), [`docs/api.md#relay-errors-any-relayed-call`](api.md#relay-errors-any-relayed-call), [`docs/operations.md#accounts-and-services-per-environment`](operations.md#accounts-and-services-per-environment), D100 (`docs/decisions.md`)

<a id="d1-data-loss"></a>

### The API's D1 lost or corrupted

`d1-data-loss` · critical

The API's D1 (apps, origins, settings, usage, vault shares, issuer-key sync state) is gone or wrong. The contract and every address are unaffected.

**Signals**

- `/v1/app` and vault pages fail for known publishable keys; `unknownKek` or missing-table errors; `admin app:list --remote` empty or wrong.

**Impact**

- Every partner's logins stop (no app, no origins). Persisted logins can't be unlocked without their `vault_shares` rows: those users sign in again.
- Addresses, scopes and sessions live on chain and are unchanged.
- Recreating an app with `app:create` gives it a new app id and publishable key: partners must update their pages.

**Steps**

1. **One wallet per person: close the door before the restore, and again right after** (who: the Tech Lead). Where `one-wallet:status` ever said anything but `off`. Before: so nobody opens a wallet while the database changes. Right after: the restored switch is as it was at the restore point, and may be `on` or `off`. New wallets are refused until `one-wallet:on`, 70 minutes later at the earliest; everybody else signs in. The first command is a dry run. The email service’s own database needs the same two resets when it is the one restored (docs/operations.md "The email service's D1"). In production the command asks for the environment’s name.

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> one-wallet:reset --reason "<why>" --remote
   corepack pnpm --filter @hana-id/scripts run admin <env> one-wallet:reset --reason "<why>" --remote --yes
   ```

2. **Restore from Time Travel** (who: the Tech Lead). D1 Time Travel restores any minute of the last 30 days (7 on the Free plan), in place. Note the current bookmark first (it undoes the restore), get the bookmark of a time before the loss, export the damaged state to `.secrets/` (it holds wrapped vault shares: 0600), then restore. Everything written after that point is lost, including suspensions and share revocations made since.

   ```sh
   corepack pnpm --dir apps/api exec wrangler d1 time-travel info <cloudflare.d1Name>
   corepack pnpm --dir apps/api exec wrangler d1 time-travel info <cloudflare.d1Name> --timestamp=<RFC 3339 time before the loss>
   corepack pnpm --dir apps/api exec wrangler d1 export <cloudflare.d1Name> --remote --output=../../.secrets/<env>/d1-before-restore-<yyyymmdd>.sql
   corepack pnpm --dir apps/api exec wrangler d1 time-travel restore <cloudflare.d1Name> --bookmark=<bookmark>
   ```

3. **Re-run what the restore undid** (who: the Tech Lead). In order: apply the migrations (a point before a later migration has the older schema); re-apply security writes made since the point (`app:suspend`, `app:origins:remove`, and the revoke-all if every share was revoked since: before anything else); then the other app changes. A KEK rotated since: restored rows need the old key (`vault-kek <env> put --yes` sets both secrets from the files), else those users sign in again. The issuer-key cron rebuilds its own state from chain on its next run.

   ```sh
   corepack pnpm --dir apps/api exec wrangler d1 migrations apply <cloudflare.d1Name> --remote
   corepack pnpm --filter @hana-id/scripts run admin <env> app:suspend --app <app id | publishable key> --remote
   corepack pnpm --filter @hana-id/scripts run admin <env> app:origins:remove --app <app id | publishable key> --origin <origin> --remote
   corepack pnpm --dir apps/api exec wrangler d1 execute <cloudflare.d1Name> --remote --command "UPDATE vault_shares SET revoked_at = CAST(strftime('%s','now') AS INTEGER) * 1000, share_enc = x'' WHERE revoked_at IS NULL"
   corepack pnpm --filter @hana-id/scripts run vault-kek <env> put --yes
   ```

4. **Without a restore: rebuild** (who: the Tech Lead). Past 30 days, or nothing to restore: re-apply the migrations, then re-create each app, its origins and settings from what partners and the audit trail say. Not built yet: a scheduled export of the apps tables kept outside Cloudflare.

   ```sh
   corepack pnpm --dir apps/api exec wrangler d1 migrations apply <cloudflare.d1Name> --remote
   corepack pnpm --filter @hana-id/scripts run admin <env> app:create --name <name> --scope <scope_id> --origin <origin> --remote
   corepack pnpm --filter @hana-id/scripts run admin <env> app:settings <app id | publishable key> --remote
   ```

**Verify**

- `admin <env> app:list --remote` matches the known apps; suspended apps are still suspended; a smoke login and a reload unlock work. Where one wallet per person is in use, `one-wallet:status` says `closing` right after the restore, and `on` in the end.

**Follow-ups**

- Batch C moves the ledger to Neon with point-in-time restore (D73); the API's D1 still needs a backup kept beyond Time Travel's 30 days.
- Rehearse a Time Travel restore on sandbox-dev (D152).

**Refs:** [`docs/operations.md#restoring-a-d1-database-time-travel`](operations.md#restoring-a-d1-database-time-travel), [`docs/architecture.md#data-stores`](architecture.md#data-stores), [`docs/operations.md#admin-cli-scriptsadmints`](operations.md#admin-cli-scriptsadmints), [`docs/operations.md#vault_kek`](operations.md#vault_kek), D152 (`docs/decisions.md`) · **See also:** [vault-kek-leaked](#vault-kek-leaked), [api-or-cloudflare-compromised](#api-or-cloudflare-compromised), [one-wallet-check](#one-wallet-check)

<a id="partner-google-client-compromised"></a>

### A partner's own Google client compromised

`partner-google-client-compromised` · critical

Someone controls a partner's own Google OAuth client (e.g. added a redirect URI): they can get tokens with chosen nonces for that scope's users who sign in through them.

**Signals**

- The partner reports changes in their Google Cloud project, or logins in their scope Journear's vault didn't start.

**Impact**

- That scope's users who sign in through the attacker's flow: their keys in that scope are exposed (can't be undone: they move funds). Other scopes are unaffected.
- Journear can't remove a scope's client: only the scope's owners can.

**Steps**

1. **Remove the client from the scope** (who: scope owners). `remove_client` is immediate (the client stops resolving to the scope at once; quarantined for `change_delay_ms`). Through `POST /v1/owner-actions` with a console token (no CLI yet), or on chain from any funded account as for `cancel_change` (`docs/operations.md` "Cancelling a change when the API refuses"). The last client can go only if the scope has `allow_shared`.

2. **Fix the Google Cloud project** (who: scope owners). Credentials, redirect URIs, JavaScript origins, project members.

3. **Stop the app meanwhile if needed** (who: the Tech Lead). Suspending the app (D1 only) stops logins through Journear's API and vault for it; it doesn't stop direct contract calls with the client's tokens. A system-wide pause is the last resort (every app).

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> app:suspend --app <app id | publishable key> --remote
   corepack pnpm --filter @hana-id/scripts run admin <env> app:resume --app <app id | publishable key> --remote
   ```

4. **Instant sign-in: switch it off, wait out the sessions, then clean the records** (who: the Tech Lead). Only if instant sign-in has been on in the env (`instant-signin:status`). With the client’s tokens someone can open sessions on that scope’s wallets: withdraw their records, and write wrong entries on chain for wallets that had none yet (the honest write then ends `refused`, playbook `fingerprint-conflict`). For one scope, `stop-sending <scope id>` in place of `'*'` is enough unless many records are affected. First switch the env off: every lookup then answers "not known", so nothing is shown early anywhere and the API writes no record. Then wait 7 days (the longest a session lives on chain once the contract is layout v6; 24 hours before it), or retire every session at once with `set_sessions_valid_from_ms` (council): the contract takes a record from anyone holding a live session on the wallet, whatever the env’s switch says, so a session opened during the window could still write. Then choose: `instant-signin:stop-sending '*'` (no record counts as confirmed any more: a partner page gets a record only after a later full sign-in confirms it again, and a wrong record then fails that check and is withdrawn, though the sign-in window may show it for a few seconds first), or, if records may have been written or changed during the window, raise the generation (docs/operations.md "Instant sign-in: raising the generation": a release of the contract and the API, not a command), which starts every record afresh. Only then `instant-signin:on`.

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:off --reason "<why>" --remote
   corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:off --reason "<why>" --remote --yes
   corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:stop-sending '*' --reason "<why>" --remote
   corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:stop-sending '*' --reason "<why>" --remote --yes
   ```

**Verify**

- `get_scope(<scope>)` no longer lists the client.

**Follow-ups**

- A replacement client is added with a timelocked `propose_change(AddClient)`; addresses stay the same (same `sub`).

**Refs:** [`docs/security.md#what-a-compromise-gives`](security.md#what-a-compromise-gives), [`docs/operations.md#admin-cli-scriptsadmints`](operations.md#admin-cli-scriptsadmints), D11 (`docs/decisions.md`) · **See also:** [user-key-leaked](#user-key-leaked), [shared-google-client-compromised](#shared-google-client-compromised)

<a id="shared-google-client-compromised"></a>

### Journear's shared Google client or its Cloud project compromised

`shared-google-client-compromised` · critical

Someone controls Journear's shared login client: isolation of every `allow_shared` scope is broken.

**Signals**

- Changes in Journear's Google Cloud project nobody made (redirect URIs, credentials, members).

**Impact**

- Tokens with chosen nonces for every shared-login scope's users who sign in through the attacker's flow: their keys exposed (can't be undone). Own-client-only scopes are unaffected.
- Removing the shared client stops every shared-only scope's logins until a new shared client is in force (`change_delay_ms` later).

**Steps**

1. **Remove the shared client** (who: council (2 of 3)). `set_shared_clients` without it: removals apply at once. Remove it from `sharedGoogleClientIds` in the manifest and `deploy-contract` plans exactly that.

   ```sh
   corepack pnpm --filter @hana-id/scripts run deploy-contract <env>
   corepack pnpm --filter @hana-id/scripts run deploy-contract <env> --yes
   ```

2. **Secure the Cloud project** (who: the Tech Lead). Credentials, members, redirect URIs (only `{authOrigin}/login/callback`).

3. **Add a new shared client** (who: council (2 of 3)). A new client id in `sharedGoogleClientIds`; `deploy-contract` sets it pending for `change_delay_ms`; register its redirect URI. Addresses don't change (the path has no client id).

   ```sh
   corepack pnpm --filter @hana-id/scripts run deploy-contract <env> --yes
   ```

4. **Instant sign-in: switch it off, wait out the sessions, then clean the records** (who: the Tech Lead). Only if instant sign-in has been on in the env (`instant-signin:status`). With the shared client’s tokens someone can open sessions on any shared-login wallet: withdraw its records, and write wrong entries on chain for wallets that had none yet (the honest write then ends `refused`, playbook `fingerprint-conflict`). First switch the env off: every lookup then answers "not known", so nothing is shown early anywhere and the API writes no record. Then wait 7 days (the longest a session lives on chain once the contract is layout v6; 24 hours before it), or retire every session at once with `set_sessions_valid_from_ms` (council): the contract takes a record from anyone holding a live session on the wallet, whatever the env’s switch says, so a session opened during the window could still write. Then choose: `instant-signin:stop-sending '*'` (no record counts as confirmed any more: a partner page gets a record only after a later full sign-in confirms it again, and a wrong record then fails that check and is withdrawn, though the sign-in window may show it for a few seconds first), or, if records may have been written or changed during the window, raise the generation (docs/operations.md "Instant sign-in: raising the generation": a release of the contract and the API, not a command), which starts every record afresh. Only then `instant-signin:on`.

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:off --reason "<why>" --remote
   corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:off --reason "<why>" --remote --yes
   corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:stop-sending '*' --reason "<why>" --remote
   corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:stop-sending '*' --reason "<why>" --remote --yes
   ```

5. **Tell partners** (who: the Tech Lead). Shared-only apps are down until the new client is in force; affected users move funds.

**Verify**

- `get_config().shared_clients` lists only the new client once in force; a shared login works.

**Refs:** [`docs/security.md#what-a-compromise-gives`](security.md#what-a-compromise-gives), [`docs/contract-interface.md#shared-clients`](contract-interface.md#shared-clients) · **See also:** [partner-google-client-compromised](#partner-google-client-compromised), [user-key-leaked](#user-key-leaked)

<a id="user-key-leaked"></a>

### A user's key leaked or exposed

`user-key-leaked` · warning

A user's derived key (PRK or a chain key) was exposed: it can't be revoked; the user moves funds to a key at another `key_index`.

**Signals**

- A user reports it, or they were in the window of an incident that exposed keys (forged active key, compromised pages, a compromised client).

**Impact**

- Every chain and account under that `key_index` is exposed for good: the old key stays derivable by whoever can sign in as that user. Can't be undone.
- Rotation is not built: the vault fixes `keyIndex = 0` and nothing on chain marks an index retired.

**Steps**

1. **Move funds** (who: the user). The user moves funds using a session at the old index to an address under another `keyIndex` (today only `apps/smoke`'s direct page sets one; values ≥ 2^31 are reserved). Not built yet: key rotation in the vault and SDK.

**Verify**

- Funds are at the new address.

**Follow-ups**

- Key rotation hooks (`docs/batch-b-spec.md`) before mainnet.

**Refs:** [`docs/operations.md#a-users-leaked-key-key_index`](operations.md#a-users-leaked-key-key_index), [`docs/security.md#what-a-compromise-gives`](security.md#what-a-compromise-gives)

<a id="email-issuer-key-compromised"></a>

### Email-login issuer key compromised (planned)

`email-issuer-key-compromised` · critical · **planned: not built yet**

Email login isn't built (`docs/email-login-spec.md`). When it is: whoever can make Journear's email issuer key sign can mint email tokens for any `sub` and derive the wallet of any email user (and of accounts linked to one).

**Signals**

- The contract's hourly link counter and the watchdog's `link_threshold_reached` page ([link-volume](#link-volume), D200; links that take over Google wallets; email-rooted wallets and Google wallets that already have an email member are entered without a link, so only custody protects them, D121) and its pins (a swapped key is cancelled, [forged-key-change](#forged-key-change); an active one pauses, [forged-active-key](#forged-active-key)). Planned: the hourly CloudTrail reconciliation finds a `Sign` the issuer didn't log (critical); an IAM or KMS policy change alert. On testnet (Worker-secret key) there is no signing log: you notice only a leak of the Worker's secrets or a link burst.

**Impact**

- At 1-of-1 the use of the real key isn't bounded on chain: it is detected and stopped. A key swap is bounded by governance (owner-posted only, `governance_delay_ms`, the watchdog's pinned thumbprints).

**Steps**

1. **Revoke the credential** (who: the Tech Lead). Mainnet plan: the issuer's AWS access key. Not built yet: `scripts/email-issuer.ts rotate-aws-key`.

2. **Remove the key on chain** (who: council (2 of 3)). Immediate: `remove_issuer_key` for the email provider and the primary kid; email logins continue on the standby key while a replacement waits its delay. Not built yet: the email issuer, so the provider id isn't final.

3. **Retire sessions it opened** (who: council (2 of 3)). `set_sessions_valid_from_ms` past the detection: it retires every session opened before it, Google ones too (every user logs in again). Then `admin <env> floor:refresh` (staff), so browsers kept unlocked from before it are signed out at once (D1077).

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> owner:call set_sessions_valid_from_ms --args '{"sessions_valid_from_ms":<detection time ms>}' --yes
   corepack pnpm --filter @hana-id/scripts run admin <env> floor:refresh
   ```

4. **Instant sign-in: switch it off, wait out the sessions, then clean the records** (who: the Tech Lead). Only if instant sign-in has been on in the env (`instant-signin:status`). Forged email tokens open sessions on any email wallet: withdraw its records, and write wrong entries on chain for wallets that had none yet. Retiring the sessions (the step above) ends the wait at once. First switch the env off: every lookup then answers "not known", so nothing is shown early anywhere and the API writes no record. Then wait 7 days (the longest a session lives on chain once the contract is layout v6; 24 hours before it), or retire every session at once with `set_sessions_valid_from_ms` (council): the contract takes a record from anyone holding a live session on the wallet, whatever the env’s switch says, so a session opened during the window could still write. Then choose: `instant-signin:stop-sending '*'` (no record counts as confirmed any more: a partner page gets a record only after a later full sign-in confirms it again, and a wrong record then fails that check and is withdrawn, though the sign-in window may show it for a few seconds first), or, if records may have been written or changed during the window, raise the generation (docs/operations.md "Instant sign-in: raising the generation": a release of the contract and the API, not a command), which starts every record afresh. Only then `instant-signin:on`.

   ```sh
   corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:off --reason "<why>" --remote
   corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:off --reason "<why>" --remote --yes
   corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:stop-sending '*' --reason "<why>" --remote
   corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:stop-sending '*' --reason "<why>" --remote --yes
   ```

**Verify**

- Planned: the reconciliation shows no unlogged `Sign` after the cut-off.

**Follow-ups**

- Turn this playbook live with the email issuer's own commands when it ships.

**Refs:** [`docs/email-login-spec.md#signing-key-staged`](email-login-spec.md#signing-key-staged), [`docs/email-login-spec.md#trust-statement`](email-login-spec.md#trust-statement), D121 (`docs/decisions.md`) · **See also:** [forged-active-key](#forged-active-key), [link-volume](#link-volume), [signer-policy-mismatch](#signer-policy-mismatch)

<a id="identity-signing-key-compromised"></a>

### Identity token signing key compromised (testnet Worker-secret key)

`identity-signing-key-compromised` · critical

Whoever holds an identity signing key can forge any user's identity token for any app, until the key is out of the JWKS. Switch to a key the incident didn't touch, unpublish the exposed ones, tell partners.

**Signals**

- The API Worker's secrets, `.secrets/<env>/identity-signing-key*.json` or the operator's machine were exposed; a partner reports a token they didn't expect (a valid signature for a session that never existed).
- No watchdog alert: a stolen key signs under its own, pinned kid, so the JWKS doesn't change and the watchdog's pin check (D210) sees nothing. It pages only when a key of the attacker's own, or private key material, is published ([identity-jwks-forged](#identity-jwks-forged)). Not built yet (planned with step 7's KMS signer): the `Sign` reconciliation against `identity_issuance_hourly`, which would show signatures Journear didn't count.

**Impact**

- Forged tokens pass at every partner that trusts the JWKS URL, as any user of any app (identity at partners: credits, referrals, their own accounts), until the key is removed and their JWKS caches refresh (≤ 10 min). No wallet, key or Journear Passport API is reachable with a token.
- Tokens already accepted can't be recalled: partners must re-check what they granted in the window.

**Steps**

1. **Decide which keys are exposed** (who: the Tech Lead). The standby is published but never uploaded (D177): a leak of the Worker's secrets or the Cloudflare account exposes only the active key (and a `next` key already switched in). A leak of `.secrets/<env>/` or the operator's machine exposes every key whose file was there, the standby included unless it was moved offline. Unless the incident provably touches only the active key, treat BOTH as exposed.

   ```sh
   corepack pnpm --filter @hana-id/scripts run identity-key <env> show
   ```

2. **Only the active key exposed: switch to the standby** (who: the Tech Lead). Uploads the standby into the free Worker slot and makes it the manifest's active kid (no pin changes: the published set is the same). Put the manifest change in the repo, API `gen`, deploy: new tokens are signed by the standby, which partners already trust.

   ```sh
   corepack pnpm --filter @hana-id/scripts run identity-key <env> switch --to standby --yes
   corepack pnpm --filter @hana-id/api run gen <env>
   corepack pnpm --filter @hana-id/api run deploy
   ```

3. **Both keys exposed: retire the standby and rotate to a fresh key** (who: the Tech Lead). `retire --key standby` unpublishes and unpins the standby, `next` publishes and pins a fresh key: deploy the watchdog (it now pins the fresh key, not the standby), then the API. Between the two deploys the watchdog pages `identity_key_unpinned` for the standby the old API still publishes: expected, acknowledge it once the API is deployed (or deploy the API between the two commands to avoid it). Then `switch --to next` and an API deploy. Partners using the JWKS URL pick up the new kid at once (jose refetches on an unknown kid); partners that pin thumbprints need the new one from you.

   ```sh
   corepack pnpm --filter @hana-id/scripts run identity-key <env> retire --key standby --yes
   corepack pnpm --filter @hana-id/scripts run identity-key <env> next --yes
   corepack pnpm --filter @hana-id/watchdog gen <env>
   corepack pnpm --filter @hana-id/watchdog run deploy
   corepack pnpm --filter @hana-id/api run gen <env>
   corepack pnpm --filter @hana-id/api run deploy
   corepack pnpm --filter @hana-id/scripts run identity-key <env> switch --to next --yes
   corepack pnpm --filter @hana-id/api run gen <env>
   corepack pnpm --filter @hana-id/api run deploy
   ```

4. **Unpublish the exposed active key** (who: the Tech Lead). Removes it from the JWKS and the watchdog's pins and deletes its Worker secret, after the deploy of the switch; its file is set aside for the post-mortem (never put it in the repo). Deploy the API first (partners reject its tokens within 10 minutes), then the watchdog: the other order pages `identity_key_unpinned` until the API deploy. Don't wait the 2 h of a scheduled rotation.

   ```sh
   corepack pnpm --filter @hana-id/scripts run identity-key <env> retire --key previous --yes
   corepack pnpm --filter @hana-id/api run gen <env>
   corepack pnpm --filter @hana-id/api run deploy
   corepack pnpm --filter @hana-id/watchdog gen <env>
   corepack pnpm --filter @hana-id/watchdog run deploy
   ```

5. **Tell partners** (who: the Tech Lead). Their security contacts: the `kid`, the window in which forged tokens may have been accepted, and what to re-check (emails recorded, credits granted, sessions opened). Pinning partners update their pins.

6. **A new standby** (who: the Tech Lead). After a switch to the standby there is none: `next` publishes and pins a new key (not uploaded): deploy the watchdog first, then the API; move its file offline and keep it as the next standby.

   ```sh
   corepack pnpm --filter @hana-id/scripts run identity-key <env> next --yes
   corepack pnpm --filter @hana-id/watchdog gen <env>
   corepack pnpm --filter @hana-id/watchdog run deploy
   corepack pnpm --filter @hana-id/api run gen <env>
   corepack pnpm --filter @hana-id/api run deploy
   ```

**Verify**

- The API's JWKS lists no exposed kid, and a fresh mint's header `kid` is the new active key.
- `identity-key <env> show`: the active kid is in a Worker slot, no exposed kid is published.

**Follow-ups**

- If the Worker or the Cloudflare account was the way in: [api-or-cloudflare-compromised](#api-or-cloudflare-compromised). Before mainnet the key moves to AWS KMS (build step 7; [identity-kms-signer-compromised](#identity-kms-signer-compromised)).

**Refs:** [`docs/operations.md#identity-token-keys`](operations.md#identity-token-keys), [`docs/security.md#what-a-compromise-gives`](security.md#what-a-compromise-gives), D177 (`docs/decisions.md`) · **See also:** [api-or-cloudflare-compromised](#api-or-cloudflare-compromised), [identity-kms-signer-compromised](#identity-kms-signer-compromised), [identity-jwks-forged](#identity-jwks-forged)

<a id="identity-kms-signer-compromised"></a>

### Identity token KMS signer misused (planned: staging and mainnet)

`identity-kms-signer-compromised` · critical · **planned: not built yet**

No env signs with AWS KMS yet (the adapter is built, the AWS account isn't: docs/operations.md "Identity token keys on AWS KMS"). When one does: the KMS key can't be stolen, but whoever holds the signer's AWS access key (or controls the API Worker) can have KMS sign forged identity tokens until the access key is revoked. Revoke it, switch to the standby, unpublish the suspect key, tell partners.

**Signals**

- Planned: the hourly reconciliation of CloudTrail `Sign` events per key against `identity_issuance_hourly` finds more signatures than the API counted (critical); an EventBridge alert on `GetSessionToken` by the signer user, on `Sign` by another principal or with session credentials, or on an IAM or key-policy change. A leak of the API Worker's secrets or the Cloudflare account; a partner reports a token they didn't expect.

**Impact**

- Forged tokens pass at every partner that trusts the JWKS URL, as any user of any app, until the access key is revoked and the key is out of partners' JWKS caches (≤ 10 min after the deploy). Every forged signature is in CloudTrail, so the window and the count are known. No wallet, key or Journear Passport API is reachable with a token.

**Steps**

1. **Revoke the access key** (who: the Tech Lead). In the AWS account (break-glass role with MFA): deactivate every access key of the env's signer IAM user (`<iamUser>`, the manifest's `identityToken.signer.credentials.iamUser`). Mints answer 503 `identity_signer_unavailable` and partners fall back to no token. Deactivation alone isn't proven to end session credentials the holder made with `GetSessionToken` (no policy can deny that call): what stops them signing is the key policy's `NoSessionCredentials` deny, so check with `aws kms get-key-policy` that every identity key has it.

2. **Switch to the standby** (who: the Tech Lead). The IAM policy allows `kms:Sign` on the active key only and session credentials can't sign at all (D219), so the standby signed nothing during the leak: check CloudTrail by `userIdentity.arn` = the signer user (sessions included), not by access key id. Put the standby's ARN in the signer user's IAM policy, create a new access key into `.secrets/<env>/identity-aws-access-key.json`, run the pre-switch check (docs/operations.md), set the key on the Worker, switch, `gen`, deploy.

   ```sh
   corepack pnpm --filter @hana-id/scripts run identity-key <env> kms-put-aws-key --yes
   corepack pnpm --filter @hana-id/scripts run identity-key <env> kms-switch --to standby --yes
   corepack pnpm --filter @hana-id/api run gen <env>
   corepack pnpm --filter @hana-id/api run deploy
   ```

3. **Unpublish the suspect key** (who: the Tech Lead). After the switch's deploy: remove it from the JWKS and the watchdog's pins (partners reject its tokens within 10 minutes), remove its ARN from the IAM policy, disable it in KMS and schedule its deletion. Deploy the API first, then the watchdog: the other order pages `identity_key_unpinned` until the API deploy. Don't wait the 2 h of a scheduled rotation.

   ```sh
   corepack pnpm --filter @hana-id/scripts run identity-key <env> kms-retire --key previous --yes
   corepack pnpm --filter @hana-id/api run gen <env>
   corepack pnpm --filter @hana-id/api run deploy
   corepack pnpm --filter @hana-id/watchdog gen <env>
   corepack pnpm --filter @hana-id/watchdog run deploy
   ```

4. **Tell partners** (who: the Tech Lead). Their security contacts: the `kid`, the window and the count of forged signatures from CloudTrail (by `userIdentity.arn`), and what to re-check. Pinning partners update their pins.

5. **A new standby** (who: the Tech Lead). Create a new ECC_NIST_P256 key in another region than the new active key (with the same key policy), publish and pin it (`kms-add` writes both), deploy the watchdog first, then the API.

   ```sh
   corepack pnpm --filter @hana-id/scripts run identity-key <env> kms-add --role standby --key <get-public-key.json> --yes
   corepack pnpm --filter @hana-id/watchdog gen <env>
   corepack pnpm --filter @hana-id/watchdog run deploy
   corepack pnpm --filter @hana-id/api run gen <env>
   corepack pnpm --filter @hana-id/api run deploy
   ```

**Verify**

- CloudTrail shows no successful `Sign` by the signer user (`userIdentity.arn`, any credential) after the cut-off except the Worker's new key, and the API's JWKS lists no suspect kid.
- `identity-key <env> show`: the standby is active and a new standby is published.

**Follow-ups**

- Build the CloudTrail reconciliation and alarms before mainnet (docs/operations.md "Identity token keys on AWS KMS").

**Refs:** [`docs/operations.md#identity-token-keys-on-aws-kms`](operations.md#identity-token-keys-on-aws-kms), D215 (`docs/decisions.md`), D219 (`docs/decisions.md`) · **See also:** [identity-signing-key-compromised](#identity-signing-key-compromised), [api-or-cloudflare-compromised](#api-or-cloudflare-compromised)

<a id="evm-relay-closed-slot-mined"></a>

### Gas sponsorship: a slot staff closed went through after all

`evm-relay-closed-slot-mined` · warning

An `evm_relay_closed_slot_mined` security event: within 7 days of staff closing a relayer slot as “used by something else”, one of that slot's own transactions was found on the network. The close was mistaken: the user's action ran, for free.

**Signals**

- An `evm_relay_closed_slot_mined` row in the admin's security events, emailed by the feed (once per slot: the network and the send's id).

**Impact**

- The user's action happened, but it was recorded as not done and not charged (D869): the partner wasn't billed for it, and nothing will charge it now. Nothing else is affected.
- How urgent: this week. It means the slot was closed on wrong evidence: check how, so it doesn't happen again.

**Steps**

1. **Tell an engineer** (who: anyone). Give an engineer the event's details (the network and the send id). The engineer looks up the send's transactions on the block explorer and the relayer's staff log for who closed the slot and why.

2. **Find why the close looked right** (who: the Tech Lead). With the engineer: a slot is closed only when the relayer stopped because its number was used by something else. If the read endpoint gave wrong answers, replace it (the secret `EVM_SPONSOR_RPC_<chainId>`). Nothing is charged afterwards: the record stays at 0, Journear's own cost.

**Verify**

- No further events of this kind after the cause is fixed.

**Follow-ups**

- Note the case in the decision log if the read endpoint was at fault.

**Refs:** [`docs/operations.md#evm-gas-sponsorship-not-live-yet-d834d836-d847-d848-d851-d856`](operations.md#evm-gas-sponsorship-not-live-yet-d834d836-d847-d848-d851-d856), D869 (`docs/decisions.md`), D851 (`docs/decisions.md`)
