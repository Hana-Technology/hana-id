// @hana-id/playbooks: the one source of Hana ID's recovery playbooks (D126). Every watchdog alert kind has one
// (`apps/watchdog/test/registry.test.ts`), and so does every incident the watchdog doesn't raise. The admin portal's
// "Security & monitoring" view renders them (docs/batch-c-spec.md); docs/playbooks.md is generated from them
// (`pnpm --filter @hana-id/playbooks gen-docs`). Plain data, no dependencies: safe to bundle into any Worker.
import { ALERT_PLAYBOOKS } from './alerts.ts';
import { INCIDENT_PLAYBOOKS } from './incidents.ts';
import type { Playbook } from './types.ts';

export type { Actor, Playbook, Severity, Step } from './types.ts';
export { ACTORS } from './types.ts';

/** Bumped whenever the playbooks are re-checked against the code and the runbooks. */
export const LAST_VERIFIED = '2026-12-07 (branch `feat/passkey-server`, from `next` @ `9abc0486`, not merged, not deployed: `passkey-first-time-high` and `passkey-verifier-mismatch` added, D972; the mismatch is an alert, not a stop, until the contract piece; 30 new passkeys an hour per address); 2026-12-04 (branch `fix/app-name-windows-and-support`, from `next` @ `199046e0`, not merged, not deployed: `home-address-mismatch` signals say a report may also arrive from a partner, whose users are told to contact the app\'s support team with their Support ID); 2026-12-04 (branch `fix/home-address-copy`, from `next` @ `91aa4536`, not merged, not deployed: `home-address-mismatch` added (D967): its signals say a report is not proof (any signed-in person can send one for their own wallets), at most one a person, wallet, day and outcome); 2026-11-26 (branch `fix/kill-switch-limits`, after PR 161\'s second full review: `platform-quota` names `platform:budget_kill` and `platform:kill_orgs`, D935); 2026-11-26 (branch `fix/kill-switch-limits`: `platform-quota` names the suspensions and key revocations limits, the breaker and each key\'s kill-switch reserve, D935 and PR 161\'s review); 2026-11-25 (branch `fix/deploy-readiness`: `near-relay-budget-high` and `near-relay-balance-low` give sandbox-dev\'s NEAR relay values after judging, 5 and 2 NEAR, D793, D924); 2026-11-19 (branch `feat/admin-gas-sponsorship-wording`, after its review: `evm-relay-balance-low` is “Gas sponsorship: the relayer wallet is running low”, `near-billing-late` is “NEAR relay: a billing record is late”, D879); 2026-11-19 (branch `feat/admin-gas-sponsorship-wording`, from `next`, not merged, not deployed: the seven EVM relayer playbooks name the feature “Gas sponsorship” for staff, D879); 2026-11-18 (branch `feat/admin-evm-sponsor` after its re-check: `evm-relay-paused` checks the wallet for a thief before a refill); 2026-11-18 (branch `feat/admin-evm-sponsor`, after its independent review: `evm-relay-paused` sends a possibly leaked key to an engineer first, no refill, Resume only on the engineer’s word, D843); 2026-11-18 (branch `feat/admin-evm-sponsor`, not merged, not deployed: the six free-network-fee playbooks `evm-relay-paused`, `evm-relay-balance-low`, `evm-relay-budget-high`, `evm-relay-receipt-odd`, `evm-billing-late` and `evm-relay-slot-taken` for the sponsorship’s events as merged (the stuck alert at 2 minutes, `quarantined`), and `near-billing-late` (its five counts), D843); 2026-11-18 (branch `fix/evm-sponsor-consumed-elsewhere-not-charged`, not merged, not deployed: the new `evm-relay-closed-slot-mined`, D869); 2026-11-13 (branch `chore/judging-week-limits`, not merged, not deployed: `near-relay-budget-high` and `near-relay-balance-low` quote sandbox-dev\'s 6 NEAR and 9 NEAR, D793); 2026-11-09 (branch `feat/hana-home-h6-2`, not merged, not deployed: `exit-client-unpinned`: the combined alarm, unreadable pins, the alarm\'s limits and the threshold, D493); 2026-11-09 (branch `feat/test-page-command`: `watchdog-first-run` with the test page, `watchdog-compromised` with what the status token can do, D449, D450); 2026-11-06 (branch `feat/api-near-rpc-fallback`: `near-rpc-outage` with the API-side RPC failover, `apiRpcFallbacks`, D435); 2026-11-06 (branch `fix/watchdog-new-key-grace`: `unseen-key-change`, and `forged-key-change` with the new-kid grace, D432); 2026-11-06 (branch `fix/google-key-hysteresis`: `retired-key-change`, `key-sync-stalled` and `updater-key-stolen` with the rollout hysteresis, D422); 2026-11-05 (branch `feat/deploy-check-all-workers`: the watchdog deploys through `run deploy`, stamped with the build id, D406); 2026-11-05 (branch `chore/ci-cost`: CI and the outside identity-JWKS probe turned off on testnet, D387); 2026-11-05 (branch `feat/coop-canary`: the `google-enforces-coop` incident, D386); 2026-11-05 (branch `chore/ci-cost`: the outside identity-JWKS probe runs every 3 hours, D383); 2026-11-05 (branch `chore/identity-probe-hourly`: the outside identity-JWKS probe runs hourly, D382); 2026-11-03 (branch `feat/email-login-8b`: `near-rpc-outage` impact, member paths confirmed on both RPCs, D263; before it branch `docs/consistency-pass`)';

/** Shown above every playbook: how its commands are meant to be run. */
export const NOTES: readonly string[] = [
  'Testnet only. Placeholders in angle brackets (`<env>`, `<signer>`, `<apiUrl>`, `<member>`, …) come from `envs/<env>.json`; never type a mainnet account.',
  'Every `scripts` command prints its plan and sends nothing without `--yes`: run it once without `--yes` and read the plan before sending.',
  "Owner calls (`admin <env> owner:call …`) go through the manifest's owner: a 2-of-3 council proposal when `ownerKind` is `sputnik` (dev envs: add `--approve-with <second member>` to approve it in the same command; elsewhere each member signs the printed `act_proposal` command with their Ledger), or the owner account's keychain key.",
  'Never print, paste or log a key, token or secret file while following a playbook (CLAUDE.md); values go through pipes and files under `.secrets/` only.',
  "Acknowledging a watchdog alert stops only its 15-minute re-sends, never the first alert or a check.",
];

export const PLAYBOOKS: readonly Playbook[] = [...ALERT_PLAYBOOKS, ...INCIDENT_PLAYBOOKS];

export function getPlaybook(id: string): Playbook | undefined {
  return PLAYBOOKS.find((p) => p.id === id);
}

/** The playbook that answers a watchdog alert kind (`ALERT_KINDS` key), or undefined. */
export function playbookForAlertKind(kind: string): Playbook | undefined {
  return PLAYBOOKS.find((p) => p.alertKinds?.includes(kind));
}
