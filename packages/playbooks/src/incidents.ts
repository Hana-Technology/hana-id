// Playbooks for incidents the watchdog doesn't raise (from docs/security.md "What a compromise gives",
// docs/governance-spec.md "What each party can do after this batch" and docs/operations.md). Where the honest answer
// is "this can't be undone" or "users must log in again", the playbook says so.
import * as c from './commands.ts';
import type { Playbook } from './types.ts';

const updaterKeyStolen: Playbook = {
  id: 'updater-key-stolen',
  title: '`KEYS_UPDATER_KEY` stolen (API secrets leaked)',
  kind: 'incident',
  severity: 'critical',
  status: 'live',
  summary: "The keys-updater key (an API Worker secret, a function-call key on the signer) leaked: it can propose issuer keys and removals, delayed and cancellable, and execute matured ones.",
  signals: [
    'A `forged_key_change` or `published_key_removal` alert with `by` = the signer account.',
    'The API Worker secrets, `.secrets/<env>/keys-updater.json` or a machine holding it was exposed.',
    "Proposals the API cron didn't make (`GET /v1/governance` `.updater` tracks the cron's own).",
  ],
  impact: [
    "Bounded by governance: every key it proposes waits `issuer_key_delay_ms` and the watchdog cancels keys Google doesn't publish (and deletes the updater keys). Forging needs every watchdog down for the whole delay, and the next watchdog run then pauses.",
    "It can fill the 6-slot pending queue (blocking Google's real rotations), propose removing Google's live keys (alert-only: the owner cancels), and burn up to its 1 NEAR allowance from the signer's balance.",
    "Until a fresh key is in, the API cron can't propose Google's rotations.",
  ],
  steps: [
    {
      title: 'Delete the key on chain',
      who: 'council (2 of 3)',
      detail: 'If the watchdog hasn\'t already (`updater_keys` in `governance:status`), the owner deletes every key that may have leaked.',
      commands: [c.governanceStatus, c.ownerCall('delete_updater_key', '{"public_key":"<ed25519:…>"}')],
    },
    {
      title: 'Cancel what it queued',
      who: 'council (2 of 3)',
      detail: "The watchdog cancels forged additions; removals of kids Google still publishes are alert-only, so the owner cancels them. Leave Google's genuine additions in place.",
      commands: [c.apiGovernance, c.ownerCall('cancel_issuer_key_change', '{"id":<id>}')],
    },
    {
      title: 'Find and close the leak',
      who: 'the Tech Lead',
      detail: "Where was it read: the Worker's secrets (then the Cloudflare account or the Worker code: api-or-cloudflare-compromised), `.secrets/` on a machine, a log or a paste. Close that first, or the fresh key leaks the same way.",
    },
    {
      title: 'Rotate',
      who: 'council (2 of 3)',
      detail: "The Tech Lead moves the key file aside and runs `deploy-contract` (a new key generated into the file; the owner's `add_updater_key` as a council proposal; ≤ 2 tracked keys), then uploads it as `KEYS_UPDATER_KEY`.",
      commands: [c.moveUpdaterKeyAside, c.deployContractPlan, c.deployContract, c.uploadUpdaterKey],
    },
  ],
  verify: [
    '`admin <env> governance:status`: no findings; only the new key tracked, with exactly the updater methods.',
    "`curl -s <apiUrl>/v1/governance | jq '.signerAccessKeys[] | select(.updaterPermission | not)'` is empty outside sandbox-dev.",
    'The next cron run proposes and executes without `send_failed`.',
  ],
  followUps: ['Record the cause; delete the old key file once the on-chain deletion is confirmed.'],
  refs: ['docs/operations.md#keys-updater-key', 'docs/governance-spec.md#what-a-stolen-updater-key-can-still-do-bounded', 'docs/security.md#key-and-secret-inventory', 'D82'],
  related: ['forged-key-change', 'api-or-cloudflare-compromised'],
};

const homeBudgetHigh: Playbook = {
  id: 'home-budget-high',
  title: "Passport Home's daily derive budget reached 80%",
  kind: 'incident',
  severity: 'warning',
  status: 'live',
  summary: "A `home_budget_high` security event: a day's Passport Home derives reached 80% of `homeDerivesPerDay` (default 500).",
  signals: ['A `home_budget_high` row in the admin\'s Security & monitoring, emailed by the feed (one a day; counts only).'],
  impact: ["At the ceiling Passport Home derives answer `429 home_busy` until the next UTC day. Partner logins and owner actions are on other pools and unaffected. Where links aren't open, identities not otherwise known can use only 20% of it."],
  steps: [
    { title: 'Tell real use from abuse', who: 'the Tech Lead', detail: 'Read the day\'s `home_usage` row in the API\'s D1: `derives` and `unrecorded` (derives held to the 20% share). Compare with the partner shutdowns you know of.' },
    { title: 'Raise or stop it', who: 'the Tech Lead', detail: 'Real demand: raise `homeDerivesPerDay` in the manifest, regenerate and redeploy the API, and check the Home key\'s allowance. Abuse or a compromise: set it to `0`, which stops every Home derive until it is raised again.' },
  ],
  verify: ['The next day\'s `home_usage` row stays under the ceiling, or Passport Home derives answer again after the ceiling was raised.'],
  followUps: ['If real demand keeps reaching it, raise the Home key\'s allowance with the ceiling.'],
  refs: ['docs/operations.md#hana-home-derive-deploy', 'D541'],
  related: ['relayer-key-stolen'],
};

const nearRelayBudgetHigh: Playbook = {
  id: 'near-relay-budget-high',
  title: "The NEAR relay's daily budget reached 80%",
  kind: 'incident',
  severity: 'warning',
  status: 'live',
  summary: "A `near_relay_budget_high` security event: a day's NEAR relay spend (gas and activations paid for Journear's NEAR wallets) reached 80% of `near.relay.dailyBudgetNear` (sandbox-dev 5 NEAR).",
  signals: ["A `near_relay_budget_high` row in the admin's Security & monitoring, emailed by the feed (one a day; amounts only)."],
  impact: ["At the budget every relay and activation answers `503 relay_budget_exhausted` until 00:00 UTC; an app at its own day budget (`appDailyBudgetNear`) answers `429 app_budget_exhausted`. Logins, owner actions and Passport Home are on other accounts and unaffected."],
  steps: [
    { title: 'Tell real use from abuse', who: 'the Tech Lead', detail: "In the API's request logs, count `/v1/near/relay` and `/v1/near/activate` answers per app (`appId`) for the day. One app far ahead of the others, or many activations without relays, points at a leaked publishable key or many sybil sign-ins." },
    { title: 'Raise or stop it', who: 'the Tech Lead', detail: "Real demand: raise `near.relay.dailyBudgetNear` (and fund the relay account to at least `inFlightNear + lowBalanceNear + dailyBudgetNear`), regenerate and redeploy the API. Abuse: lower that app's limits, set `near.relay.receivers` to `[]`, or delete the `NEAR_RELAY_KEYS` secret to stop every relay at once." },
  ],
  verify: ["The next day's spend stays under 80%, or relays answer again after the budget was raised."],
  followUps: ['If one app keeps causing it, suspend the app or rotate its publishable key.'],
  refs: ['docs/operations.md#near-relay-meta-transactions-d730d739', 'D736'],
  related: ['near-relay-balance-low'],
};

const nearRelayBalanceLow: Playbook = {
  id: 'near-relay-balance-low',
  title: 'The NEAR relay account is running low',
  kind: 'incident',
  severity: 'warning',
  status: 'live',
  summary: "A `near_relay_balance_low` security event: the hourly check found `near.relay.account` below `near.relay.lowBalanceNear` (2 NEAR, sandbox-dev too), or missing.",
  signals: ["A `near_relay_balance_low` row in the admin's Security & monitoring, emailed by the feed (one a day; the account and its balance).", "`502 near_rejected` from `/v1/near/relay` with `near_relay_balance_short` in the API log (the relays in flight outgrew the balance)."],
  impact: ['Relays and activations fail (`502 near_rejected`) once the account can no longer cover the relays in flight; their budget reservation is kept. Nothing else uses this account.'],
  steps: [
    { title: 'Check the account', who: 'the Tech Lead', detail: "Look at the relay account on a testnet explorer: a steady drain matching the day's relays is use; a single large transfer out means a relay key leaked (the keys are full-access): then delete it at once (docs/operations.md \"NEAR relay\", the runbook)." },
    { title: 'Top it up', who: 'the Tech Lead', detail: "Send testnet NEAR from a funded testnet account (never a mainnet one): `near tokens <funded testnet account> send-near <near.relay.account> '5 NEAR' network-config testnet sign-with-legacy-keychain send`, to at least `inFlightNear + lowBalanceNear + dailyBudgetNear`." },
  ],
  verify: ['The next hourly check writes no event, and relays answer 200 again.'],
  followUps: ['If the account was missing, re-create it and re-add the keys (`near-relay-keys`), then re-upload `NEAR_RELAY_KEYS`.'],
  refs: ['docs/operations.md#near-relay-meta-transactions-d730d739', 'D736'],
  related: ['near-relay-budget-high'],
};

// Gas sponsorship (EVM, D843, D851; staff's name for it since D879): one playbook per security event kind, written for
// the Tech Lead or a support person (D853: plain words; technical names only where an engineer acts). The events are
// the sponsorship handlers' (D848, D852; docs/operations.md's alert table); sponsorship isn't switched on in any env
// yet.
const evmRelayPaused: Playbook = {
  id: 'evm-relay-paused',
  title: 'Gas sponsorship is paused or slow',
  kind: 'incident',
  severity: 'critical',
  status: 'live',
  summary: "An `evm_relay_stuck` security event, or the System status tile “Gas sponsorship” saying “Paused: needs a person” or “Paused: needs money”: the relayer that pays users' gas stopped, turned a user's action away for a reason on our side, or has a transaction waiting too long.",
  signals: [
    "The tile “Gas sponsorship (Base Sepolia)” on System status says “Paused: needs a person” or “Paused: needs money”, with why in one sentence and numbered steps; or its “Waiting to go through” line is amber.",
    "An `evm_relay_stuck` row in the admin's security events, emailed by the feed (at most one an hour per network), with one of: `halted` (the relayer stopped itself; `haltCode` the network's refusal), `rejected` (a refusal on our side turned a user's action away), `oldestPendingMs` or `oldestUnacceptedMs` over 2 minutes (the oldest transaction not on the network, or not taken by any node), or a send still unsettled after 10 minutes.",
    "An `evm_relay_stuck` row with `rejected: gas_limit` and `gas model: yes` (its own row, at most one an hour per network): the network refused the gas Journear set for a user's action. The relayer does not pause for it and the user is not charged; it is a fault in Journear's gas settings or formula.",
  ],
  impact: [
    "While it is paused gas sponsorship is stopped for everyone: apps tell their users the offer is paused. Nothing is lost and no money moves by itself; transactions already sent are still looked after.",
    "How urgent: soon, not an emergency, unless the reason says the relayer's key is being used somewhere else: then at once.",
  ],
  steps: [
    { title: 'Read the tile', who: 'anyone', detail: "Open System status. The tile says why in one sentence and what to do as numbered steps. The code for engineers under it (for example `relayer_cannot_send · insufficient_funds`) is what to quote to an engineer." },
    { title: 'Do the steps', who: 'the Tech Lead', detail: "Follow the numbered steps on the tile. Most often the relayer wallet is out of its test coins (test ETH; test S on Sonic testnet): first open the wallet on the block explorer, and if money went out in transfers nobody at Journear made, stop and tell an engineer now (the next step); otherwise send the amount the tile names to its address from the faucet the tile names (a Base Sepolia faucet; the Sonic testnet faucet on Sonic testnet), once (the tile's balance can be up to 30 s old: press Check again on the tile to see the new amount, never send twice). It restarts by itself within 2 minutes of the money arriving (D890, where the settings switch it on), and the tile then says “Restarted by itself after a refill”: you don't need to press Resume. Press Resume on the Gas sponsorship page only when the tile says it can't or hasn't restarted by itself (it already restarted by itself 3 times today, it ran out again within 30 minutes of restarting by itself, the relayer saw another problem during the pause, restarting by itself is switched off in the settings, there is no second network server from another provider, the two network servers don't agree about the wallet, or the tile names another thing holding it back), after the same check of the wallet; if Resume says no, ask an engineer. Every tool there asks for a note, says what it will do before it does it, and is recorded in the audit log." },
    { title: 'If the key may be someone else’s, the engineer first', who: 'the Tech Lead', detail: "If the box says the key may be used by someone else (a slot used by a transaction Journear didn't send, a gap, more transactions than the relayer sent, the network saying another sender holds its numbers, or a program attached to the relayer wallet, D890 review): don't send money to the wallet; tell an engineer now. The engineer follows “A relayer key leaked” in the runbook (gas sponsorship off, the money moved out, the key replaced), then uses the slot tools under Advanced. Press Resume only when the engineer says the key is safe or replaced: the page asks you to confirm that, also when such a sign was seen after a pause that started for another reason. Your tick is your own recorded statement, not a second person's approval." },
    { title: 'Ask an engineer when the steps say so', who: 'the Tech Lead', detail: "If the records disagree (a bug), or Resume keeps being refused for the same reason, stop and ask an engineer. The relayer refuses anything unsafe itself; never work around a refusal." },
    { title: 'Not paused, only slow or one refusal', who: 'anyone', detail: "With no pause, a transaction waiting over 2 minutes usually means the network is busy: the relayer raises its fee every minute and it clears by itself. With `rejected` only, check the wallet's balance on the tile. If either lasts an hour, ask an engineer to look. With `receiptsUnread` or `receiptsDeferred` above 0 two hours running, ask an engineer: those sends can't be closed. `receiptsUnread`: the network's read service isn't answering our checks; the engineer checks that the provider behind `EVM_SPONSOR_RPC_<chainId>` answers batches of 20 receipt reads, about 20 a second. `receiptsDeferred`: the cron had no room left to check them; the engineer checks the cron's call budget (docs/operations.md, the API cron's call budget)." },
    { title: 'A gas refusal (`gas model: yes`)', who: 'the Tech Lead', detail: "Nothing to fund and nothing to resume: give an engineer the time and the network. The engineer compares the refused transactions' gas (the relayer's records, `evm_sponsor_sends.gas_limit`) with the network's limits and the manifest's `maxGasPerTx`, and fixes the gas settings or the formula (apps/api/src/evm/op-fee.ts). Until then those actions keep being turned away with “couldn't send this right now”." },
  ],
  verify: ['The tile says “Working”, and the next sponsored action goes through.'],
  followUps: ["If the wallet ran out of money, check whether the daily budget or the low-balance line in the settings should be higher."],
  refs: ['docs/operations.md#gas-sponsorship-in-the-admin-portal-d843', 'docs/operations.md#the-relayer-what-it-does-when-it-stops-what-to-do-d851-built-not-live', 'D843', 'D851'],
  related: ['evm-relay-balance-low', 'evm-relay-slot-taken', 'evm-relay-auto-resumed'],
};

// The relayer's one automatic restart (D890): a pause for money ended by itself after a refill, on its own evidence.
const evmRelayAutoResumed: Playbook = {
  id: 'evm-relay-auto-resumed',
  title: 'Gas sponsorship: restarted by itself after the relayer wallet was refilled',
  kind: 'incident',
  severity: 'info',
  status: 'live',
  summary: "An `evm_relay_auto_resumed` security event: the relayer had paused because its wallet was out of money, the wallet then had enough again, and the relayer restarted itself after checking the network (with a second network endpoint) found nothing else wrong.",
  signals: ["An `evm_relay_auto_resumed` row in the admin's security events, emailed by the feed (one per restart: the network, the time, and how many times it restarted by itself that UTC day).", "On the Gas sponsorship page, the staff log's newest line: “Restarted by itself after a refill”, by the relayer itself, with what it saw (the balance, the network's counts, the block) in its note."],
  impact: ["Nothing is wrong if someone at Journear just sent money to the relayer wallet: gas sponsorship works again.", "How urgent: look today. If nobody at Journear sent that money, someone else did (anyone can send money to a wallet): that is harmless in itself, but say so to an engineer."],
  steps: [
    { title: 'Check who sent the money', who: 'anyone', detail: "Ask in the team who sent test ETH (or test S on Sonic testnet) to the relayer wallet. If it was one of us, there is nothing more to do." },
    { title: 'Check the wallet’s transactions', who: 'anyone', detail: "On the Gas sponsorship page, open the relayer wallet on the block explorer. The money that went out should be Journear's own sponsored actions (many small transactions). If money went out in transfers nobody at Journear made, tell an engineer now: the engineer follows “A relayer key leaked” in docs/operations.md." },
    { title: 'If it keeps happening', who: 'the Tech Lead', detail: "It restarts by itself at most 3 times a UTC day, never when it ran out again within 30 minutes of the last time, and never after another problem was seen during the pause: then it waits for a person. If it runs out every day, keep more in the wallet, or check whether the daily budget is right." },
  ],
  verify: ['The tile says “Working”, and the next sponsored action goes through.'],
  followUps: ['If the money came from outside Journear, note it in the decision log.'],
  refs: ['docs/operations.md#the-relayer-what-it-does-when-it-stops-what-to-do-d851-built-not-live', 'D890', 'D851'],
  related: ['evm-relay-paused', 'evm-relay-balance-low', 'relayer-key-stolen'],
};

const evmRelayBalanceLow: Playbook = {
  id: 'evm-relay-balance-low',
  title: "Gas sponsorship: the relayer wallet is running low",
  kind: 'incident',
  severity: 'warning',
  status: 'live',
  summary: "An `evm_relay_balance_low` security event, or the tile saying “Low on money”: the relayer's wallet holds less than `lowBalanceEth` (sandbox-dev on Base Sepolia: 0.05 test ETH; on Sonic testnet the agreed line is 2 test S), or too little to cover three times over everything in flight plus the next action.",
  signals: ["The tile “Gas sponsorship” says “Low on money”.", "An `evm_relay_balance_low` row in the admin's security events, emailed by the feed (one a day per network: the wallet, its balance, the low line, and `neededWei` when it fired at a send)."],
  impact: ["Below the cover for what is in flight, new actions are already turned away (users read “paused”), so the wallet never runs dry by itself. Above it, nothing stops yet.", "How urgent: today."],
  steps: [
    { title: 'Check it is ordinary use', who: 'anyone', detail: "On the Gas sponsorship page, open the relayer wallet on the block explorer. Many small transactions to users' accounts is ordinary use. A large transfer out that nobody at Journear made means the key leaked: tell an engineer at once." },
    { title: 'Add test coins', who: 'the Tech Lead', detail: "Send test ETH from a Base Sepolia faucet (docs.base.org, “Network faucets”), or on Sonic testnet test S from the Sonic testnet faucet (testnet.soniclabs.com/account), to the relayer wallet's address shown on the tile: at least the low line plus a day's budget (sandbox-dev on Base Sepolia: 0.07 test ETH). Never send real money." },
  ],
  verify: ["The tile's “Money in the wallet” line shows the new amount and the state is “Working”; sends go through again within 30 seconds."],
  followUps: ['If it runs low every day, raise the amount you keep in it, or ask whether the daily budget is right.'],
  refs: ['docs/operations.md#gas-sponsorship-in-the-admin-portal-d843', 'D843', 'D836'],
  related: ['evm-relay-paused', 'evm-relay-budget-high'],
};

const evmRelayBudgetHigh: Playbook = {
  id: 'evm-relay-budget-high',
  title: "Gas sponsorship: today's budget is nearly used up",
  kind: 'incident',
  severity: 'warning',
  status: 'live',
  summary: "An `evm_relay_budget_high` security event: today's reservations for sponsored gas reached 80% of `dailyBudgetEth` on a network (sandbox-dev on Base Sepolia: 0.02 test ETH).",
  signals: ["An `evm_relay_budget_high` row in the admin's security events, emailed by the feed (one a day per network).", "The tile's “Spent today” line in amber (80%) or red (all of it)."],
  impact: ["At the budget, new sponsored actions are turned away until 00:00 UTC; an app at its own day budget is turned away before that. Nothing else is affected.", "How urgent: today, if users need it today."],
  steps: [
    { title: 'Tell real use from abuse', who: 'anyone', detail: "On the Gas sponsorship page, look at which app the waiting transactions belong to. A demo or a busy day is real use. One app far ahead of the others, or many users nobody knows, points at a leaked publishable key." },
    { title: 'Raise it or stop it', who: 'the Tech Lead', detail: "Real use: it starts again at 00:00 UTC; to raise it, an engineer changes `dailyBudgetEth` in the settings and deploys (keep the wallet funded to match). Abuse: ask an engineer to take the app off the gas sponsorship list, or suspend the app." },
  ],
  verify: ["The next day's spend stays under 80%, or sponsored actions go through again after the change."],
  followUps: ['If one app keeps causing it, talk to the partner.'],
  refs: ['docs/operations.md#gas-sponsorship-in-the-admin-portal-d843', 'D843', 'D836'],
  related: ['evm-relay-balance-low'],
};

const evmRelayReceiptOdd: Playbook = {
  id: 'evm-relay-receipt-odd',
  title: 'Gas sponsorship: a payment looked wrong',
  kind: 'incident',
  severity: 'warning',
  status: 'live',
  summary: "An `evm_relay_receipt_odd` security event: a confirmation from the network provider didn't fit what was reserved (a broken or lying provider), so the transaction was counted at the most it could cost. With `price above max fee: yes` in its details: the network reported a higher price than the relayer's own limit for that transaction; billing used the limit; likely a misreporting node.",
  signals: ["An `evm_relay_receipt_odd` row in the admin's security events, emailed by the feed (at most one an hour per network, and one more for the `price above max fee` kind)."],
  impact: ["Nothing stops, and no money was lost because of it: the budget counts the most that transaction could have cost. Billing records show the counted amount.", "With `price above max fee: yes`: no money was lost either. A transaction can never be charged more than the relayer's own limit for it, so billing used that limit; the provider (or the node behind it) reported the price wrong.", "How urgent: this week. Once is a curiosity; many in a day is a problem for an engineer."],
  steps: [
    { title: 'Note when and how often', who: 'anyone', detail: "Look at the event's details (network, hour) and whether more arrive. Note the time." },
    { title: 'Ask an engineer', who: 'the Tech Lead', detail: "Give an engineer the time and the network. The engineer compares the transaction on the block explorer with the API's records (`evm_sponsor_sends`) and checks the network provider (the secret `EVM_SPONSOR_RPC_<chainId>`), replacing it if it misbehaves." },
  ],
  verify: ['No further events of this kind after the engineer’s fix.'],
  followUps: ['If the network provider gave wrong answers, the engineer may change the read provider (docs/operations.md, step 9).'],
  refs: ['docs/operations.md#gas-sponsorship-in-the-admin-portal-d843', 'D843', 'D847', 'D848'],
  related: ['evm-billing-late'],
};

const evmBillingLate: Playbook = {
  id: 'evm-billing-late',
  title: 'Gas sponsorship: a billing record is late',
  kind: 'incident',
  severity: 'warning',
  status: 'live',
  summary: "An `evm_billing_late` security event: a finished sponsored send has no billing record, or records haven't reached the usage ledger, after an hour; or (`quarantined`) the ledger refused a record on its own, which is set aside so the others still copy.",
  signals: ["An `evm_billing_late` row in the admin's security events, emailed by the feed, with its counts (`quarantined`: records the ledger refused, set aside)."],
  impact: ["Users are not affected. Until it is fixed, that transaction is missing from the records partners could later be billed from; it is kept in the API and copied again.", "How urgent: before the next monthly statement."],
  steps: [
    { title: 'Check the ledger is reachable', who: 'anyone', detail: "Open System status: the usage ledger tiles under Data should be OK. If the ledger is down, the records go through once it is back." },
    { title: 'Ask an engineer for a set-aside record', who: 'the Tech Lead', detail: "With `quarantined` above 0, or when the event repeats with the ledger working, give an engineer the event's details. The engineer looks at the set-aside rows in `evm_sponsor_billing` (`quarantined_at`) and why the ledger refused them." },
  ],
  verify: ['No new events of this kind, and the record shows in the ledger.'],
  followUps: ['None.'],
  refs: ['docs/operations.md#gas-sponsorship-in-the-admin-portal-d843', 'D843', 'D852'],
  related: ['evm-relay-receipt-odd'],
};

const evmRelaySlotTaken: Playbook = {
  id: 'evm-relay-slot-taken',
  title: 'Gas sponsorship: a payment slot was used by another transaction',
  kind: 'incident',
  severity: 'critical',
  status: 'live',
  summary: "An `evm_relay_nonce_taken` security event: a slot (the relayer's transaction number) was closed as “used by something else”: a transaction the relayer didn't send used it, so someone else has used the relayer's key; the user's action didn't run and its reservation was kept as the cost.",
  signals: ["An `evm_relay_nonce_taken` row in the admin's security events, emailed by the feed.", "Before it, the tile “Gas sponsorship” paused with “used up on the network by a transaction the relayer didn't send”, and a staff member closed that slot."],
  impact: ["The relayer's key is in someone else's hands: they can spend what is in the relayer's wallet (test coins only: test ETH, test S). Users' own accounts are not at risk: the key can only pay fees.", "How urgent: at once."],
  steps: [
    { title: 'Treat the key as leaked', who: 'the Tech Lead', detail: "Ask an engineer to follow “A relayer key leaked” in docs/operations.md now: gas sponsorship is switched off, the money left in the wallet is moved out, and a new key is made." },
    { title: 'Find out how it leaked', who: 'the Tech Lead', detail: "With the engineer: where was the key kept or copied (the `.secrets` folder, the API Worker's secrets, a log or a paste)? Close that first, or the new key leaks the same way." },
  ],
  verify: ['With the new key in place, the tile says “Working” and no new event of this kind arrives.'],
  followUps: ['Record what happened and when in the decision log.'],
  refs: ['docs/operations.md#gas-sponsorship-in-the-admin-portal-d843', 'docs/operations.md#the-relayer-what-it-does-when-it-stops-what-to-do-d851-built-not-live', 'D843', 'D851'],
  related: ['evm-relay-paused', 'relayer-key-stolen'],
};

const nearBillingLate: Playbook = {
  id: 'near-billing-late',
  title: 'NEAR relay: a billing record is late',
  kind: 'incident',
  severity: 'warning',
  status: 'live',
  summary: "A `near_billing_late` security event (once a day, with counts): the NEAR relay's billing records are missing, waiting or not yet copied to the usage ledger.",
  signals: ["A `near_billing_late` row in the admin's security events, emailed by the feed, with its counts: `misses`, `parked`, `notFinal`, `unmirrored`, `unrecordedLast`, `uncheckedKeys`."],
  impact: ["Users are not affected: relays go on. The records a later bill to partners would come from may be missing or late.", "How urgent: before the next monthly statement; `misses` and `unrecordedLast` sooner."],
  steps: [
    { title: 'Read the counts', who: 'anyone', detail: "`parked`: records waiting for D1, written by the cron once it works. `unmirrored`: records not copied to the usage ledger an hour on. `notFinal`: records not read back from the chain six hours on. `misses`: a relay may have gone out without a record. `unrecordedLast`: for that many relay keys, the day's last transaction on chain has no record. `uncheckedKeys`: for that many relay keys the daily check couldn't read the nonce since yesterday (the logs say why: `near_billing_nonce_unread`, `near_billing_key_missing`)." },
    { title: 'Usually wait', who: 'anyone', detail: "For `parked` and `unmirrored`, check that the usage ledger tiles on System status are OK; they catch up by themselves. For `notFinal` and `uncheckedKeys`, check the NEAR RPC tile; `uncheckedKeys` with `near_billing_key_missing` in the logs means a relay key left the relay account: tell the developer team." },
    { title: 'Tell an engineer about misses', who: 'the Tech Lead', detail: "For `misses` or `unrecordedLast`, tell the developer team with the day: something was sent without a record. `unrecordedLast` checks only the last transaction per key per day, so it is a sign, not a count." },
  ],
  verify: ['The next day’s event is gone, or shows only `parked` or `unmirrored` going down.'],
  followUps: ['None.'],
  refs: ['docs/operations.md#near-relay-billing-records-d863-built-not-deployed', 'D863'],
  related: ['near-relay-balance-low'],
};

const neonComputeHigh: Playbook = {
  id: 'neon-compute-high',
  title: 'The usage database’s free monthly allowance is running low',
  kind: 'incident',
  severity: 'warning',
  status: 'live',
  summary: "A `neon_compute_high` security event (once at 70% and once at 90% a month), or the amber or red “Neon compute this month” tile on System status: by our estimate the usage database (Neon's free plan) has used most of its monthly compute-hours.",
  signals: [
    "A `neon_compute_high` row in the admin's security events, emailed by the feed, with `threshold` (70 or 90), `hoursUsed` and `allowanceHours`.",
    'The “Neon compute this month” tile on System status amber (70%) or red (90%), or amber with “Counted since <date>” when counting began more than 48 hours into the month (the deploy that turned it on): that month the tile and the alerts know only what was counted since then, so Neon’s own figure is higher and an alert can come late or not at all. A start within 48 hours counts the hours before it as awake, so that month’s figure errs high.',
    "Neon's own email saying the project has used most of its compute allowance.",
  ],
  impact: [
    "At 100% Neon pauses the database until its next monthly period starts. Logins, wallets and partner apps keep working: they never wait for it. The blocking notices keep going out.",
    "What stops while it is paused: usage records (each login's record is lost, not kept for later), the security feed and the on-chain watcher emails, gas settlement, the ledger's alerts, statements, reports and exports, the partner console's Usage and Statements pages, and the ledger part of the Support ID lookup.",
    'How urgent: at 70% within a day or two; at 90% today.',
  ],
  steps: [
    {
      title: 'Read the real figure',
      who: 'anyone',
      detail: "Open Neon's console, the project, then Usage (or Billing): it shows the compute-hours used this period and when the period resets. The tile is our own estimate from the times our Workers opened the database; Neon's figure is the one that counts. In the month counting began the tile only knows the days since then. If they differ by more than a few hours otherwise, tell an engineer. Also check the compute's size: its autoscaling minimum and maximum should both be 0.25; if it can grow, the estimate is only a floor.",
    },
    {
      title: 'Check what keeps it awake',
      who: 'anyone',
      detail: "The tile says how many wake-ups there were this month. In Neon's console the compute's graph shows when it ran. Activity every 5 minutes means the admin console is on its 5-minute setting: check that the manifest's `admin.opsEveryMinutes` is 15 (testnet only) and that the admin Worker's triggers are `*/5` and `*/15` (Cloudflare: the admin Worker, Settings, Triggers).",
    },
    {
      title: 'Slow it down for the rest of the month, by hand',
      who: 'the Tech Lead',
      detail: "If it would run out before the period resets: change the admin Worker's 5-minute trigger to every 30 minutes, from apps/admin (or in Cloudflare's dashboard). Never change the `*/15` trigger: the Worker runs every other trigger as the 5-minute job, so the ledger work would stop. Notices, the feed and the watcher then run every 30 minutes until the next deploy of the admin Worker puts the triggers back.",
      commands: ['corepack pnpm exec wrangler triggers deploy --triggers "*/30 * * * *" "*/15 * * * *"'],
    },
    {
      title: 'If it runs out',
      who: 'the Tech Lead',
      detail: "Nothing to repair: logins keep working. Wait for the next period (the database starts again by itself), or ask the user about Neon's paid plan: a decision (D417 keeps personal accounts on free tiers). Once it is back, the feed, the watcher and settlement catch up by themselves; the usage records of the paused days are lost.",
    },
  ],
  verify: ["Neon's console shows the compute running again, and System status shows the “Usage ledger (Neon)” tile green.", 'The month’s estimate grows by about 2 compute-hours a day or less on a quiet testnet.'],
  followUps: ["Reading Neon's exact figure through its API needs a Neon API key held by the admin Worker: a decision, not built (docs/operations.md \"Neon compute on the free plan\")."],
  refs: ['docs/operations.md#neon-compute-on-the-free-plan-d872', 'D872', 'D417'],
};

const relayerKeyStolen: Playbook = {
  id: 'relayer-key-stolen',
  title: 'A relayer key stolen (session pool or owner pool)',
  kind: 'incident',
  severity: 'warning',
  status: 'live',
  summary: "A function-call key of the relayer account (`RELAYER_KEYS`, `OWNER_RELAYER_KEYS` or `HOME_RELAYER_KEYS`) leaked: it can burn its allowance, nothing more.",
  signals: [
    'A watchdog `relayer_allowance_*` or `relayer_balance_*` alert without matching logins (allowance or balance dropping faster than the request logs explain); `relay_retry` `invalid_nonce` warnings (another sender used a pool key).',
    'The API Worker secrets or `.secrets/<env>/relayer-keys.json` / `owner-relayer-keys.json` / `home-relayer-keys.json` were exposed.',
  ],
  impact: [
    "Session pool: burn ≤ its allowance (2 NEAR default) and relay session methods, which still need a token or a session signature. DoS only: it can't derive anyone's key.",
    'Owner pool: burn ≤ 0.5 NEAR; every owner method still needs an owner proof on chain; logins are unaffected.',
  ],
  steps: [
    {
      title: 'Delete the key on chain',
      who: 'the Tech Lead',
      detail: "With the relayer account's full-access key (keychain). Several keys or a whole leaked file: delete every key in it.",
      commands: [c.deleteRelayerKey],
    },
    {
      title: 'Remove it from the secrets file',
      who: 'the Tech Lead',
      detail: "Edit `.secrets/<env>/relayer-keys.json` (or `owner-relayer-keys.json`, `home-relayer-keys.json`), or move the file aside for a whole new pool (then delete every old key on chain too: left there they keep their allowance).",
    },
    {
      title: 'Add replacements',
      who: 'the Tech Lead',
      detail: '`deploy-contract` generates and adds the missing keys (saved to the file before they go on chain). Pass the same allowance flags as before if you raised them.',
      commands: [c.deployContractPlan, c.deployContract],
    },
    {
      title: 'Upload the pool again',
      who: 'the Tech Lead',
      detail: "A replaced key at an index makes its Durable Object ignore the old reservation and read the nonce from chain once (one `relay_retry` `invalid_nonce` per re-added key is expected).",
      commands: [c.uploadRelayerKeys, c.uploadOwnerRelayerKeys, c.uploadHomeRelayerKeys],
    },
  ],
  verify: ['`deploy-contract <env>` dry run: no blockers, no missing keys.', 'A smoke login relays without errors.'],
  followUps: ['If the leak came from the Worker or the Cloudflare account: api-or-cloudflare-compromised.'],
  refs: ['docs/operations.md#relayer-keys-either-pool', 'docs/security.md#what-a-compromise-gives', 'docs/architecture.md#relayer-design'],
  related: ['relayer-out-of-funds', 'api-or-cloudflare-compromised'],
};

const vaultKekLeaked: Playbook = {
  id: 'vault-kek-leaked',
  title: '`VAULT_KEK` leaked (and routine rotation)',
  kind: 'incident',
  severity: 'critical',
  status: 'live',
  summary: 'The key that wraps every vault share `K_s` in D1 leaked. Revoke every share first, then rotate; every user with a persisted login signs in again.',
  signals: ['The API Worker secrets, `.secrets/<env>/vault-kek` or a D1 copy together with the KEK were exposed.'],
  impact: [
    "With the KEK and a D1 copy, every live share's `K_s` unwraps; with a device's IndexedDB record as well, that user's PRK. Rotation alone doesn't help: it re-wraps the same `K_s`.",
    "Revoking every share means every user with a persisted login signs in with Google again on their next visit. D1 backups and Time Travel keep the old rows under the old KEK for their retention: treat them as exposed for that long (can't be undone).",
  ],
  steps: [
    {
      title: 'Revoke every share (skip for a routine rotation)',
      who: 'the Tech Lead',
      detail: 'Every live share is revoked at once. Each revoked share answers "signed out" while its row is kept (7 days from its sign-in), then "unknown" (D1014: the record of sign-outs that outlived the row, D996, is retired).',
      commands: [c.revokeAllShares],
    },
    {
      title: 'Rotate the KEK',
      who: 'the Tech Lead',
      detail: "Copies the current key to `vault-kek.previous`, writes a new key with the next id, sets `VAULT_KEK_PREVIOUS` and `VAULT_KEK`. If it stops part way, run it again (it resumes with the same new key). It refuses while a previous rotation's `vault-kek.previous` is still there.",
      commands: [c.vaultKekRotate],
    },
    {
      title: 'Retire the old key',
      who: 'the Tech Lead',
      detail: 'Unlocks and the hourly cron re-wrap old rows (≤ 2000 per run). Once no row is left under the old id, delete `VAULT_KEK_PREVIOUS` and `.secrets/<env>/vault-kek.previous`.',
      commands: [c.countOldKekRows, c.deletePreviousKek, 'rm .secrets/<env>/vault-kek.previous'],
    },
  ],
  verify: ['The old-id count is 0 before deleting the previous key; no `unknownKek` errors in the logs.', 'A fresh login persists and unlocks after a reload.'],
  followUps: ['If the KEK leaked with the Worker or the account: api-or-cloudflare-compromised.'],
  refs: ['docs/operations.md#vault_kek', 'docs/security.md#key-and-secret-inventory', 'D54'],
  related: ['api-or-cloudflare-compromised', 'd1-data-loss'],
};

/**
 * D994, after a party other than us served the Hana pages. The one hour (`packages/web/scripts/build-auth-pages.ts`
 * KEPT_SECONDS) bounds only files our own Worker served with our own headers; whoever else served the origin chose
 * their files' lifetime. Two steps, the same in each playbook where that may have happened: rename every script and
 * stylesheet (the asset epoch; since 2026-12-09 it renames the vault's script too, `build-vault.ts`), then what no
 * redeploy reaches.
 */
const renamePageFiles = {
  title: 'Rename every script and stylesheet: raise the asset epoch, build and deploy the pages again',
  who: 'the Tech Lead' as const,
  detail:
    'Whoever served the pages chose how long browsers keep their files; our one hour does not apply to them. A browser that loaded their copy of a sign-in script, the stylesheet or the vault’s script may hold it, under the very name the clean source builds to, for as long as their header said (a year is possible). ' +
    'The clean pages name each file with a checksum, so such a browser refuses their copy: the sign-in page stays empty (a script) or shows unstyled (the stylesheet), and the vault does not start (its script is one file, refused in every browser: no sign-in or wallet in that browser), for that long. In Firefox and Safari the checksum does not reach every sign-in script, and a shared script of theirs keeps running. ' +
    'To end all of it: in a reviewed commit raise `ASSET_EPOCH` by one in `packages/web/scripts/build-auth-pages.ts` (never lower it), then build and deploy the pages again; if that commit is ready, make it the clean redeploy itself. Every script and stylesheet, the vault’s script included, then has a new name that no browser holds. ' +
    'The check line, run against a script named in the new `/login`, prints `public, max-age=3600, must-revalidate`: our Worker, our header. The rename does not fix what the next step lists.',
  commands: [c.webBuild, c.pagesDeploy, "curl -sI https://<auth origin>/assets/<a script named in /login's HTML> | grep -i cache-control"],
};

const pageFilesNotBounded = {
  title: 'What may still run in browsers after the clean pages are up: there is no end time',
  who: 'the Tech Lead' as const,
  detail:
    'Two things neither the clean deploy nor the rename reaches, because the browser does not ask our origin for a fresh page: (1) a page they served with a long lifetime (ours are never kept; theirs may be), the vault page included: the browser shows their page again without asking, and it loads whatever script it names; ' +
    '(2) a service worker they left on either origin: it answers for that origin until the browser replaces or drops it. (The vault’s script is no longer a third: a clean vault page names it by a checksum and a renamed file, so their copy of it is refused, then never asked for.) ' +
    'Two things would bring their scripts back, so never do either after a compromise: lowering `ASSET_EPOCH`, and rolling the vault Worker back to a build from before 2026-12-09 (such a build serves the tag `src="/vault.js"` with no checksum, so a copy they left at that name runs again in every browser that kept it). ' +
    'So the hour is a minimum here, never an end: do not give partners an end time for the window. Say when the origin was taken back and when the clean pages went up, and that a browser which opened a Journear page in the window may run their code until its site data for both origins is cleared (a person can clear it in the browser’s settings). ' +
    'What unpausing risks: after the unpause, anyone who signs in on a browser still running their page or their service worker hands them the new key. What the council weighs before it: how long the window was (how many browsers loaded a page in it), that the vault shares are revoked, and that partners have been told to have their users clear site data. ' +
    'Decide the unpause knowing this (contract-paused). Bounding it is an open issue: docs/security.md "Known open issues", the page-serving trust root.',
};

/**
 * Review item 7: what a compromise means for instant sign-in (D982), the same step in each compromise playbook. `why`
 * says what this compromise could have done to the records.
 */
const instantSigninAfterCompromise = (why: string) => ({
  title: 'Instant sign-in: switch it off, wait out the sessions, then clean the records',
  who: 'the Tech Lead' as const,
  detail:
    `Only if instant sign-in has been on in the env (\`instant-signin:status\`). ${why} First switch the env off: every lookup then answers "not known", so nothing is shown early anywhere and the API writes no record. ` +
    'Then wait 7 days (the longest a session lives on chain once the contract is layout v6; 24 hours before it), or retire every session at once with `set_sessions_valid_from_ms` (council): the contract takes a record from anyone holding a live session on the wallet, whatever the env’s switch says, so a session opened during the window could still write. ' +
    'Then choose: `instant-signin:stop-sending \'*\'` (no record counts as confirmed any more: a partner page gets a record only after a later full sign-in confirms it again, and a wrong record then fails that check and is withdrawn, though the sign-in window may show it for a few seconds first), or, if records may have been written or changed during the window, raise the generation (docs/operations.md "Instant sign-in: raising the generation": a release of the contract and the API, not a command), which starts every record afresh. Only then `instant-signin:on`.',
  commands: [
    'corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:off --reason "<why>" --remote',
    'corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:off --reason "<why>" --remote --yes',
    'corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:stop-sending \'*\' --reason "<why>" --remote',
    'corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:stop-sending \'*\' --reason "<why>" --remote --yes',
  ],
});

const apiCompromised: Playbook = {
  id: 'api-or-cloudflare-compromised',
  title: "API Worker code or Journear's Cloudflare account compromised",
  kind: 'incident',
  severity: 'critical',
  status: 'live',
  summary: "Someone changed what the API or page Workers run, or controls Journear's main Cloudflare account: the page-serving trust root, the updater key, the relayer pools, D1 and `VAULT_KEK`.",
  signals: [
    "Deploys nobody made (Cloudflare's deployment history), unknown API tokens or logins, changed Worker secrets or D1 rows (origins, settings).",
    'A `forged_key_change` from the signer account (the updater key is a Worker secret).',
    "The watchdog keeps alerting: it runs on its own Cloudflare account and can't be silenced from this one (except on sandbox-dev, D125).",
    "A critical `identity_key_unpinned`: the API publishes an identity token key the watchdog doesn't pin (identity-jwks-forged).",
  ],
  impact: [
    'Every key of every user who loads the vault while it is compromised (the API renders the vault page; the same account deploys the vault and auth bundles). Pausing the contract stops new derivations, not a malicious vault page reading a persisted share: those users\' keys are exposed and must be moved (can\'t be undone).',
    'Bounded by governance: the updater key can only propose delayed, cancellable issuer keys; the watchdog cancels forged ones.',
    "The admin portal's view and its acks (batch C) are on this account: a portal ack stops only re-sends of alerts already paged.",
  ],
  steps: [
    {
      title: 'Take the account back',
      who: 'the Tech Lead',
      detail: 'In the Cloudflare dashboard: password, MFA, revoke API tokens and sessions, review members and the audit log (no repo tooling).',
    },
    {
      title: 'Pause if keys may be stolen right now',
      who: 'council (2 of 3)',
      detail: 'A malicious vault or auth bundle is live: pausing stops new logins and derivation everywhere (a DoS, but it ends new key extraction through logins). Unpause after the clean redeploy and the rename that follows it, and after partners are told. What unpausing risks: anyone who then signs in on a browser still running the other party’s page or service worker hands them the new key. The council weighs how long the window was (how many browsers loaded a page in it), that the shares are revoked, and that partners have been told to have their users clear site data (the two steps after the redeploy; contract-paused).',
      commands: [c.ownerCall('pause')],
    },
    {
      title: 'Redeploy known-good code',
      who: 'the Tech Lead',
      detail: 'From a reviewed commit: the API, then a fresh page build and both page Workers.',
      commands: [c.apiGen, c.apiDeploy, c.webBuild, c.pagesDeploy],
    },
    renamePageFiles,
    pageFilesNotBounded,
    {
      title: 'Rotate every API secret',
      who: 'the Tech Lead',
      detail: 'The updater key (updater-key-stolen), both relayer pools (relayer-key-stolen), `VAULT_KEK` with every share revoked (vault-kek-leaked), and the identity token signing key (identity-signing-key-compromised). The admin Worker\'s copy of `WATCHDOG_STATUS_TOKEN` too, once batch C exists.',
    },
    {
      title: 'Check D1 for tampering',
      who: 'the Tech Lead',
      detail: "Origins decide `frame-ancestors` and parent-origin checks; settings include `raw_sign` and policies (a bare D1 write skips their pending delay). Remove origins nobody added; suspend apps you can't verify.",
      commands: [c.appList, c.appSettings, c.appOriginsRemove, c.appSuspend],
    },
    instantSigninAfterCompromise(
      'Whoever held the API or the account could change the records in D1 (an address, a salt, a state), read `FINGERPRINT_SALT_KEY` (playbook `fingerprint-salt-key-leaked`), and serve or relay anything: raise the generation unless you can show no record changed.',
    ),
    {
      title: 'Tell partners',
      who: 'the Tech Lead',
      detail: "Before the unpause. Their security contacts: when the window began and when the clean pages went up, with no end time (the step on what may still run in browsers says why), that users who opened their app in it should move funds to a new key, and that every user should clear the site data of the two Journear origins in their browser before signing in again. Not built yet: batch C's partner notice email (D86's notice channel).",
    },
  ],
  verify: ['Deployed versions match the reviewed commit; `GET /v1/health` answers for the env.', '`admin <env> governance:status`: no findings; the watchdog quiet.', 'Every app\'s origins and settings checked.'],
  followUps: ['Post-mortem; any rule change becomes a decision (`pnpm decision:new`). Bounding the page-serving trust root is an open issue (`docs/security.md`).'],
  refs: ['docs/security.md#what-a-compromise-gives', 'docs/governance-spec.md#what-each-party-can-do-after-this-batch', 'D83', 'D994'],
  related: ['updater-key-stolen', 'relayer-key-stolen', 'vault-kek-leaked', 'hana-origin-compromised', 'contract-paused', 'user-key-leaked'],
};

const originCompromised: Playbook = {
  id: 'hana-origin-compromised',
  title: 'Vault or auth origin compromised (domain or DNS)',
  kind: 'incident',
  severity: 'critical',
  status: 'live',
  summary: '`vaultOrigin` or `authOrigin` serves someone else\'s code (a hijacked domain, DNS record or route).',
  signals: ['The pages serve unexpected content or certificates; registrar or DNS changes nobody made.', 'sandbox-dev uses workers.dev origins: there it is the Cloudflare account (api-or-cloudflare-compromised).'],
  impact: [
    "`vaultOrigin`: every key of every user who loads it (PRK in memory; a page on that origin can read its IndexedDB records and unlock live shares). `authOrigin`: tokens of the logins it handles, approvals it shows, key exports.",
    "Users who loaded a hijacked page: their keys are exposed and must be moved (can't be undone).",
  ],
  steps: [
    { title: 'Take the domain back', who: 'the Tech Lead', detail: 'Registrar and DNS provider: credentials, MFA, records, registrar lock (no repo tooling). Production uses two registrable domains (D38), so check both.' },
    {
      title: 'Stop key extraction',
      who: 'council (2 of 3)',
      detail: 'Pause (stops new logins and derivation), and the Tech Lead revokes every vault share so persisted logins can\'t be unlocked by the hijacked page (users log in again). Each revoked share answers "signed out" while its row is kept (7 days from its sign-in), then "unknown" (D1014: the record of sign-outs that outlived the row, D996, is retired).',
      commands: [c.ownerCall('pause'), c.revokeAllShares],
    },
    { title: 'Redeploy the page Workers', who: 'the Tech Lead', detail: 'Once the origins are back.', commands: [c.webBuild, c.pagesDeploy] },
    renamePageFiles,
    pageFilesNotBounded,
    instantSigninAfterCompromise(
      'A hijacked vault page holds each signed-in person’s session key: it could withdraw their records, write wrong entries on chain for wallets that had none yet, and show anything early.',
    ),
    { title: 'Tell partners', who: 'the Tech Lead', detail: 'Before the unpause. When the window began and when the clean pages went up, with no end time (the step on what may still run in browsers says why); affected users move funds (user-key-leaked); and every user should clear the site data of the two Journear origins in their browser before signing in again.' },
    {
      title: 'Unpause',
      who: 'council (2 of 3)',
      detail:
        'After the pages are verified and renamed and partners are told. What unpausing risks: anyone who then signs in on a browser still running the other party’s page or service worker hands them the new key. The council weighs how long the window was (how many browsers loaded a page in it), that the shares are revoked (the step above), and that partners have been told to have their users clear site data (contract-paused).',
      commands: [c.ownerCall('unpause')],
    },
  ],
  verify: ['Both origins serve the current build with their CSP; a smoke login works.'],
  followUps: ['Changing an origin breaks every own-client partner\'s Google redirect registration (not addresses).'],
  refs: ['docs/security.md#what-a-compromise-gives', 'D38', 'D66', 'D994'],
  related: ['api-or-cloudflare-compromised', 'user-key-leaked', 'contract-paused'],
};

const watchdogDown: Playbook = {
  id: 'watchdog-down',
  title: "Watchdog down (silent, heartbeat missing)",
  kind: 'incident',
  severity: 'critical',
  status: 'live',
  summary: "The watchdog stopped running: no cancels of forged keys, no pause, no confirmations, no alerts. The dead-man's switch is what tells you.",
  signals: [
    "The heartbeat provider's own alert (pings stopped: 5-min period, ~10-min grace) to both founders.",
    "The portal's silence banner (`/status` `silent: true`, no finished run within two intervals); `last_run` old or `outcome: error` (a failing run skips the heartbeat on purpose).",
  ],
  impact: [
    "A forged pending key goes live if nobody cancels it within `issuer_key_delay_ms`. Google's rotations wait their full delay (no confirmations): `503 issuer_key_pending` for the new kid meanwhile.",
    'A Cloudflare-wide outage takes the API and the watchdog down together; the heartbeat on a third provider still reports it.',
  ],
  steps: [
    {
      title: 'Watch the queue by hand',
      who: 'the Tech Lead',
      detail: "Until it runs again: check pending key changes well within `issuer_key_delay_ms`; any pending Add Google doesn't publish (`jwks: absent` / `mismatch`) is cancelled by the council at once.",
      commands: [c.apiGovernance, c.ownerCall('cancel_issuer_key_change', '{"id":<id>}')],
    },
    {
      title: 'Find why',
      who: 'the Tech Lead',
      detail: "Logged in to the watchdog's Cloudflare account: the cron trigger (trigger changes take minutes to apply), the Worker's errors, D1. `/status` `last_run` shows the last outcome and each check.",
      commands: [c.watchdogStatus],
    },
    {
      title: 'Redeploy',
      who: 'the Tech Lead',
      detail: "From `apps/watchdog`, logged in to the watchdog's account (never from CI); secrets again from the file if they were lost. Secrets before the deploy: a run without them has no alert channels and no key, and a first run (a new D1) would record its state with its alerts lost. If the Worker itself is gone, the checked upload stops at `Worker … not found`: leave out its `secret list … &&` part (the upload then creates the Worker), then deploy.",
      commands: [c.watchdogGen, c.watchdogSecretBulk, c.watchdogDeploy],
    },
    {
      title: 'If its D1 was lost or damaged: restore it',
      who: 'the Tech Lead',
      detail: "Logged in to the watchdog's account: Time Travel back to a minute before the loss (30 days). A point after its first run keeps `initialized_at`, so the pause still works; first compare the active kids with Google's JWKS (an active kid Google published and dropped entirely inside the gap would look never published and be paused). The next runs re-alert every governance change since the point (check, then acknowledge) and re-raise conditions still true.",
      commands: [c.governanceStatus, c.watchdogD1Bookmark, c.watchdogD1BookmarkAt, c.watchdogD1Restore],
    },
    {
      title: 'If it can\'t be restored: the first-run caveat',
      who: 'the Tech Lead',
      detail: "Past 30 days, a point before its first run, or a new database: the next run is a first run. It records Google's current JWKS as known and alerts, without pausing, on any active kid not in it. Check every first-run alert by hand (unknown-active-key-first-run) and the pending queue; a forged key active at that moment is not paused.",
      commands: [c.apiGovernancePending],
    },
  ],
  verify: ['`/status`: `last_run.outcome: "ok"`, `silent: false`, `heartbeat.ok`; the heartbeat provider shows the check up.'],
  followUps: ['A second watchdog on another provider (D125 later option) removes this single point.'],
  refs: ['docs/operations.md#watchdog-service-appswatchdog', 'docs/operations.md#the-watchdogs-d1', 'apps/watchdog/README.md#alerts-d85', 'D83', 'D125', 'D152'],
  related: ['watchdog-degraded', 'watchdog-compromised', 'forged-active-key', 'unknown-active-key-first-run'],
};

const watchdogCompromised: Playbook = {
  id: 'watchdog-compromised',
  title: "Watchdog compromised (its Cloudflare account, `WATCHDOG_KEY` or status token)",
  kind: 'incident',
  severity: 'critical',
  status: 'live',
  summary: "Someone holds the watchdog's key, its status token or its Cloudflare account. Its key has DoS power only; the account also holds its alert credentials.",
  signals: [
    'Cancels of genuine Google keys, pauses or updater-key deletions without a matching forgery; the watchdog account sending what this watchdog didn\'t log.',
    'An unexpected `first_run` (its D1 emptied or replaced), acks nobody made, or logins to its Cloudflare account nobody made.',
  ],
  impact: [
    "`WATCHDOG_KEY`: cancel every key change (Google's next key never activates: logins with it fail), pause, delete updater keys, confirm early only a change someone already proposed. It can't post a key; forging needs the updater key or the owner as well.",
    '`WATCHDOG_STATUS_TOKEN`: read the status and ack alerts, which stops only re-sends of alerts already paged (never a first alert or a check), and send a test page labelled TEST, at most one per 5 min (D449).',
    'The account: the key, the token, its SendGrid, Slack and paging credentials, and its D1 (its history: an emptied D1 means a first run that never pauses).',
  ],
  steps: [
    {
      title: 'Cut the key off',
      who: 'the Tech Lead',
      detail:
        "Delete `WATCHDOG_KEY`'s public key from `watchdog.account` with that account's full-access key (keychain): immediate, and the account stays a watchdog. `secrets <env> init` prints the public key of the key in the file. If the watchdog account itself is lost, the council removes it instead (`remove_watchdog`: immediate, but every key change then waits `governance_delay_ms` until another watchdog may confirm).",
      commands: [c.watchdogSecretsInit, c.deleteWatchdogKey, c.ownerCall('remove_watchdog', '{"account_id":"<watchdog.account>"}')],
    },
    {
      title: 'Undo what it did',
      who: 'council (2 of 3)',
      detail: "Unpause if it paused without a forged active key (contract-paused); re-add the updater key (updater-key-stolen's Rotate step); Google's cancelled kids are re-proposed by the API cron after its 1 h hold.",
      commands: [c.ownerCall('unpause'), c.postGoogleKeys],
    },
    {
      title: 'Take the account back',
      who: 'the Tech Lead',
      detail: "The watchdog's Cloudflare account: password, MFA, API tokens, members (no repo tooling).",
    },
    {
      title: 'Rotate WATCHDOG_KEY',
      who: 'the Tech Lead',
      detail:
        "Remove `WATCHDOG_KEY` from `.secrets/<env>/watchdog-secrets.json` in an editor (never print it), run `secrets <env> init` (a new key; it prints the near CLI command that adds it as a function-call key: run it), upload the file, then delete the old key on chain if step 1 hasn't.",
      commands: [c.watchdogSecretsInit, c.watchdogSecretBulk],
    },
    {
      title: 'Rotate the status token and the alert credentials',
      who: 'the Tech Lead',
      detail:
        "The token the same way (remove it from the file, `init` makes a new one), then on both Workers (the admin Worker's copy too, once batch C exists). SendGrid, Slack, the paging app and the heartbeat URL: replace each in its provider and in the file, then upload.",
      commands: [c.watchdogSecretsInit, c.watchdogSecretsCheck, c.watchdogSecretBulk],
    },
    {
      title: 'A lost D1: restore it, or check the first run',
      who: 'the Tech Lead',
      detail: "Restore its D1 with Time Travel to a minute before the intrusion (operations \"The watchdog's D1\"; a point after its first run keeps the pause working). Past 30 days or with nothing to restore: redeploy against a fresh D1 (setup step 5) and check every first-run alert by hand (unknown-active-key-first-run).",
      commands: [c.watchdogD1BookmarkAt, c.watchdogD1Restore, c.watchdogGen, c.watchdogDeploy],
    },
  ],
  verify: ['`/status`: every check ok, channels configured; only the new key on `watchdog.account` besides its full-access key.', '`admin <env> governance:status`: no findings, the watchdog listed (or re-added).'],
  followUps: ['Re-adding a removed watchdog restarts its confirm delay (`governance_delay_ms`).'],
  refs: ['docs/operations.md#watchdog-service-appswatchdog', 'docs/security.md#key-and-secret-inventory', 'docs/contract-interface.md#watchdogs', 'D86'],
  related: ['watchdog-down', 'contract-paused', 'unknown-active-key-first-run'],
};

const councilMemberKey: Playbook = {
  id: 'council-member-key',
  title: "A council member's key lost or compromised",
  kind: 'incident',
  severity: 'critical',
  status: 'live',
  summary: 'One of the three council keys (a founder\'s Ledger or the offline backup) is lost or in someone else\'s hands. The council still acts with the other two; replace the member.',
  signals: ['A lost or stolen Ledger, a backup holder who can\'t be reached, or a vote or proposal the member didn\'t make (`owner:proposals`).'],
  impact: [
    'One key alone can propose and vote once: nothing executes without a second key, for every proposal kind (D81). One more compromise would give an attacker the council.',
    'Two keys compromised: the attacker is the owner (unexpected-owner-action).',
  ],
  steps: [
    {
      title: "Reject the member's stray proposals",
      who: 'council (2 of 3)',
      detail: "List open proposals; never approve one nobody explained. Two remaining members each cast a `VoteReject` (`owner:vote --reject`): two rejections close it as `Rejected`, so it can never execute even if the lost key turns up again. Off dev envs each member signs the same `act_proposal` command as an approval, with `\"action\":\"VoteReject\"`.",
      commands: [c.ownerProposals, c.ownerVoteReject],
    },
    {
      title: 'Replace the member',
      who: 'council (2 of 3)',
      detail:
        "The new member creates their account first (a Ledger key on mainnet). `council:replace-member` proposes `RemoveMemberFromRole` for the old member, then `AddMemberToRole` for the new one, signed by a remaining member (the old one never signs): read the plan without `--yes`. The removal goes first and cuts the key off; until the addition executes the council is 2 of 2, so both remaining members approve it straight away. Dev envs: add `--approve-with <second member>` to approve both in the same command; elsewhere it prints each remaining member's `act_proposal` for each proposal. Each executed change raises a critical `governance_change` (`owner_policy`): expected, acknowledge it.",
      commands: [c.councilReplaceMemberPlan, c.councilReplaceMember, c.ownerProposals],
    },
    {
      title: 'Update the manifest',
      who: 'the Tech Lead',
      detail: "Once both proposals executed, run `council:replace-member` again with `--yes` (on dev envs with `--approve-with` the first run already did): it checks the DAO's group is the new council at 2 of 3 and writes `council.members` in `envs/<env>.json`, the new member in the old one's place. Commit it (code-owner review); `deploy-contract` blocks until the DAO's policy is exactly the manifest's council at 2 of 3.",
      commands: [c.councilReplaceMember, c.governanceStatus, 'corepack pnpm --filter @hana-id/scripts run council-setup <env>', c.deployContractPlan],
    },
  ],
  verify: ['`admin <env> governance:status`: no findings (the policy is the manifest\'s council, 2 of 3 for every kind).', '`deploy-contract <env>` dry run without blockers (`council-setup <env>` dry run on dev envs).'],
  followUps: ['Mainnet: where the backup key is held is decided before mainnet (D81); record the replacement.'],
  refs: ['docs/operations.md#replacing-a-council-member', 'docs/operations.md#owner', 'docs/operations.md#owner-council-sputnik-dao-v2-d81', 'D81', 'D151'],
  related: ['unexpected-owner-action', 'governance-change'],
};

const unexpectedOwnerAction: Playbook = {
  id: 'unexpected-owner-action',
  title: 'Unexpected owner action: upgrade, owner transfer, withdrawal or another council call',
  kind: 'incident',
  severity: 'critical',
  status: 'live',
  summary: "A council call nobody on the council made: two council keys were used. Cancel what is pending, and use the governance delay to warn partners.",
  signals: ['A `governance_change` (or `config_change`, `unverifiable_key_change`, `forged_key_change` with `by` = the owner) that matches no proposal anyone explains.', 'A DAO proposal with approvals from members who didn\'t vote.'],
  impact: [
    "Two of three council keys act as the owner: after `governance_delay_ms` any upgrade (anything, including forging tokens), owner transfer or surplus withdrawal; at once config, pause/unpause, removing issuer keys and watchdogs, updater keys.",
    "Can't install a key or code faster than the governance delay; a pending upgrade, owner transfer or withdrawal is public and cancellable until then. Pause doesn't stop `execute_upgrade`.",
    "If the attacker really holds two keys they can re-propose after each cancel and reshape the DAO: from inside the council that can't be undone; the delay is the defence.",
  ],
  steps: [
    {
      title: 'Establish who voted',
      who: 'the Tech Lead',
      detail: 'The proposal\'s votes name the members; talk to each of them on a channel you trust.',
      commands: [c.ownerProposals, c.governanceStatus, c.apiGovernancePending],
    },
    {
      title: 'Reject open proposals nobody explained',
      who: 'council (2 of 3)',
      detail: "Before a second key approves them: each honest member casts a `VoteReject`; two rejections close a proposal for good.",
      commands: [c.ownerProposals, c.ownerVoteReject],
    },
    {
      title: 'Cancel what is pending',
      who: 'council (2 of 3)',
      detail: 'With the two honest keys, if there are two.',
      commands: [c.ownerCall('cancel_upgrade'), c.ownerCall('cancel_owner_proposal'), c.ownerCall('cancel_withdrawal')],
    },
    {
      title: 'Replace the compromised member',
      who: 'council (2 of 3)',
      detail: 'One key compromised: council-member-key. Two: there is no honest majority; go to the next step.',
    },
    {
      title: 'Warn partners and users within the delay',
      who: 'the Tech Lead',
      detail:
        "Before the pending action's executable time: partners' security contacts, and users told to export keys and move funds (D41). Not built yet: batch C's notice email to every org's security contacts and the pending-upgrades page (D86).",
    },
  ],
  verify: ['`get_governance()` has no pending upgrade, owner or withdrawal nobody made; `admin <env> governance:status`: no findings.'],
  followUps: ['Record the incident as a decision (`pnpm decision:new`); review how the keys were reached.'],
  refs: ['docs/governance-spec.md#what-each-party-can-do-after-this-batch', 'docs/operations.md#owner-actions-through-the-council', 'docs/contract-interface.md#upgrades', 'D81', 'D84', 'D86'],
  related: ['governance-change', 'council-member-key'],
};

const contractPaused: Playbook = {
  id: 'contract-paused',
  title: 'Contract paused (by the watchdog or by mistake): unpausing safely',
  kind: 'incident',
  severity: 'critical',
  status: 'live',
  summary: 'Logins and derivation answer `503 paused`. Find who paused and why; unpause only once the cause is gone.',
  signals: ['`503 paused` (`retry-after: 60`) on `/v1/sessions`, `/v1/login`, `/v1/derive`; a `governance_change` alert for `paused`.', '`get_config().paused`, the `paused {by}` event.'],
  impact: [
    'Every login and derivation stops; revocation, vault share endpoints, cancels, governance, `execute_upgrade` and views still work. OIDC owner actions and `execute_change` fail on chain.',
    "Each unpause gives every pending scope change a full `change_delay_ms` again (`changes_unlock_floor_ms`): partners' legitimate changes wait longer.",
  ],
  steps: [
    {
      title: 'Find who paused',
      who: 'the Tech Lead',
      detail: "The `paused` event's `by`, or the watchdog's actions log. The watchdog pauses only on an active key Google doesn't publish: then follow forged-active-key (unpausing first only makes it pause again).",
      commands: [c.watchdogActions, c.governanceStatus],
    },
    {
      title: 'Check nothing forged is active',
      who: 'the Tech Lead',
      detail: "`governance:status` reports any active Google key Google's JWKS doesn't publish. A pause by mistake with no forged key needs no session floor.",
      commands: [c.governanceStatus],
    },
    {
      title: 'A watchdog pausing wrongly',
      who: 'council (2 of 3)',
      detail: 'A buggy or rogue watchdog that keeps pausing: cut its key off or remove it (watchdog-compromised).',
    },
    {
      title: 'Unpause',
      who: 'council (2 of 3)',
      detail: 'At once, no delay (D82). The API sees it within 10 s.',
      commands: [c.ownerCall('unpause')],
    },
  ],
  verify: ['`GET /v1/governance` `paused: false`; a smoke login works; no new pause at the next watchdog run.'],
  followUps: ['Tell partners when logins stopped and resumed, and that pending scope changes got a new timelock.'],
  refs: ['docs/operations.md#pause', 'docs/contract-interface.md#pause', 'D82', 'D86'],
  related: ['forged-active-key', 'watchdog-compromised'],
};

const googleJwksOutage: Playbook = {
  id: 'google-jwks-outage',
  title: "Google's JWKS unreachable, or a Google rotation stuck",
  kind: 'incident',
  severity: 'warning',
  status: 'live',
  summary: "Google's signing keys can't be fetched, or Google's new kid isn't active on chain yet: logins signed with that kid get `503 issuer_key_pending`.",
  signals: [
    '`503 issuer_key_pending` on logins (the vault retries once, then tells users to try again in a few minutes).',
    '`jwks_failing` from the watchdog; API `issuer_keys_unavailable`; a pending Add in `keyChanges` with `jwks: match` that isn\'t confirmed.',
  ],
  impact: [
    'Existing logins with active kids keep working (the API serves its JWKS cache up to 6 h stale on a fetch failure; the contract checks on-chain keys).',
    "A new Google kid can't be used until it is active: confirmed by a confirm-capable watchdog, or after `issuer_key_delay_ms` (or `governance_delay_ms` while no watchdog may confirm, or after a watchdog removal). Nothing can make it faster.",
  ],
  steps: [
    {
      title: 'See where the kid is',
      who: 'the Tech Lead',
      detail: "No pending change for it: the cron hasn't proposed (no `KEYS_UPDATER_KEY`, `send_failed`, `queue_full`). Pending with `jwks: match`: waiting for a confirmation or its executable time.",
      commands: [c.apiGovernance, c.apiGovernanceUpdater],
    },
    {
      title: 'Propose or execute it',
      who: 'anyone',
      detail: 'The Tech Lead syncs by hand (signs with the updater key); once due anyone may execute. The owner may post a key too, but it waits the same delay (D86).',
      commands: [c.postGoogleKeysDry, c.postGoogleKeys, c.postGoogleKeysExecute, c.executeIssuerKeyChange],
    },
    {
      title: 'Restore what blocks it',
      who: 'the Tech Lead',
      detail: 'A deleted updater key: install a fresh one (updater-key-stolen\'s Rotate step). A watchdog that can\'t confirm: confirm-failed / watchdog-cannot-act. A JWKS outage on Google\'s side: wait; nothing on Journear\'s side fixes it.',
    },
  ],
  verify: ['The kid is in `issuers`; logins with it succeed.'],
  followUps: ["Keep the issuer-key delay well under Google's measured lead time (`admin <env> issuer-keys:lead-times --remote`, D80)."],
  refs: ['docs/operations.md#google-signing-keys-jwks', 'docs/operations.md#issuer-key-lead-times-d33', 'D80', 'D86'],
  related: ['key-sync-stalled', 'confirm-failed', 'watchdog-degraded'],
};

const googleEnforcesCoop: Playbook = {
  id: 'google-enforces-coop',
  title: 'Google enforces COOP on its sign-in pages (the COOP canary fails)',
  kind: 'incident',
  severity: 'warning',
  status: 'live',
  summary:
    "A page of the login popup's trip (Google's sign-in pages, or Journear's callback) sends an enforcing Cross-Origin-Opener-Policy: the vault's popup-close watch (D347) can read a popup that is still at Google as closed and cancel the login.",
  signals: [
    '`coop-canary <env>` exits 1 with `enforces Cross-Origin-Opener-Policy` (or `-Embedder-Policy`) on a page other than Google\'s error page, or its browser check reads `popup.closed` true while the popup is open (D386).',
    "Partners or users report `login_cancelled` with `data.reason: 'popup_closed'` while the user was still signing in at Google.",
  ],
  impact: [
    "Enforcement on Google's first page: D347's 8 s rule takes the close for a COOP switch and stops the watch, so logins still finish through the relay; a user who really closes the popup waits for the 5-minute `login_timeout` instead of `login_cancelled`.",
    'Enforcement on a later page (one the user reaches after 8 s: the password, a second factor, consent): the login is cancelled while the user is still at Google. Those users cannot sign in with Google until the watch is changed.',
    "An enforcing policy on Journear's own callback or auth pages is a Journear regression: those pages must send none (docs/api.md), and the callback's `back` signal to the vault needs its opener.",
  ],
  steps: [
    {
      title: 'Confirm and find the page',
      who: 'the Tech Lead',
      detail:
        "Run the canary again: the header check names each enforcing hop (status, host and path) under each User-Agent; the browser check says in which browsers `.closed` flips, and at what time. A Google change that comes and goes (an experiment) still counts. A finding on Journear's host: revert the change that added the header and redeploy the page Workers.",
      commands: ['corepack pnpm --filter @hana-id/scripts run coop-canary <env>'],
    },
    {
      title: 'Hold the release',
      who: 'the Tech Lead',
      detail:
        'Release nothing (pages, SDK) while the canary fails. What is live keeps working on the first page (the 8 s rule); on a later page, tell partners that Google logins may end with `login_cancelled` and that a retry does not help.',
    },
    {
      title: 'Change the watch for the new policy',
      who: 'the Tech Lead',
      detail:
        "A reviewed change to `packages/web/src/vault/login.ts` (`PopupTask.watchPopup`, `POPUP_WATCH`) with a decision entry: the usual fix stops the watch from the popup's `google` signal until its `back` (the whole Google trip, not only 8 s), so a close at Google is the 5-minute `login_timeout` again. Test it with the e2e Google stub's enforcing COOP (`apps/e2e/src/google-stub.ts` `coop`) on the page that enforces, then deploy the vault page Worker.",
    },
  ],
  verify: [
    "`coop-canary <env>` passes, or its remaining finding is on a page the changed watch tolerates and the decision says so (then update the canary's rules with it).",
    'A Google login that waits longer than 8 s on the enforcing page is not cancelled; closing the popup on a Journear page still ends the login within seconds.',
  ],
  followUps: ['Update D347 and the partner guide\'s "A closed popup" (docs/integration.md) with what the watch now does.'],
  refs: ['docs/operations.md#before-each-release-the-coop-canary', 'D347', 'D386'],
  related: ['google-jwks-outage'],
};

const nearRpcOutage: Playbook = {
  id: 'near-rpc-outage',
  title: 'NEAR RPC outage',
  kind: 'incident',
  severity: 'warning',
  status: 'live',
  summary:
    "The manifest's `rpc` provider is down or wrong. The API fails over to its `apiRpcFallbacks` in order (or `rpcFallback` when unset, D435); the vault, the export window and the watchdog fall back to `rpcFallback`.",
  signals: [
    '`near_rpc_failover` warnings in the API\'s logs (the endpoint index passed over and why: `network`, `timeout`, `http_5xx`, `http_429`, `not_jsonrpc`, `not_synced`).',
    '`502 near_unavailable` on API endpoints once every API endpoint fails; `rpc_failing` from the watchdog (both its RPCs failed 3 runs).',
  ],
  impact: [
    "While only `rpc` is down the API keeps working through its fallbacks: each isolate pays one failed attempt (up to 8 s for a read, 20 s for a transaction when the node hangs) and then asks the fallbacks first for 30 s, so logins are slower, not broken. A fallback answers only when the endpoints before it gave no JSON-RPC answer; a node's answer, an error answer included, is never retried elsewhere.",
    "Logins, derives and owner actions through the API fail only when every API endpoint is down. Users with an unlocked or persisted vault keep signing (no chain call needed for the key). Logins of a linked identity (a member's path, through its account root) also need `rpcFallback` to answer: the vault confirms that path on both providers and refuses when either is down (D263).",
    "A broadcast that fails over sends the same signed transaction again (one hash, one nonce: it executes at most once). The API then polls its hash instead of trusting the second node's InvalidNonce or Expired, so a relay whose transaction never reached any node can wait out its 60 s and answer `504 timeout`; the user retries.",
    "A lying RPC can fail derives or refuse logins. It can't forge a CKD result for a user's own path (pinned key, pairing check), but it could forge one for a path whose secret it knows if the vault took its word that the user is a member of that account: the vault and the export window therefore confirm every member path on `rpc` and `rpcFallback` separately (D263). Keep the two on independent providers (the manifest schema refuses one registrable domain for both). Every `apiRpcFallbacks` provider is trusted like `rpc` for the API's views whenever the ones before it fail.",
  ],
  steps: [
    {
      title: 'Confirm it is the provider',
      who: 'the Tech Lead',
      detail: "Check the provider's status and another provider. The API's failover lines say which endpoint (0 is `rpc`, then `apiRpcFallbacks` in order) failed and how.",
      commands: [c.apiHealth, c.apiTailRpcFailover, c.apiTailErrors],
    },
    {
      title: 'If every API endpoint fails, or the outage lasts',
      who: 'the Tech Lead',
      detail:
        "Change `rpc` (and keep `rpcFallback` a different provider), or reorder or replace `apiRpcFallbacks` (1–3 https URLs, none of them `rpc`), in `envs/<env>.json` (code-owner review; testnet only: every script and the watchdog refuse another `chain_id`). A new provider must answer browsers (CORS) and every read within its own request limit (dRPC's free plan ends a request after 2 s with HTTP 408, D977). An `apiRpcFallbacks` change is the API's alone (and the admin status page's probes): `gen` and redeploy the API, or run `deploy:env`. `rpc` and `rpcFallback` are in much more: the vault and auth bundles and their CSP, the API, the email issuer, the admin, the watchdog, and on `sandbox*` envs the demo and stamps sites. Redeploy all of it with `deploy:env` (the dry run first).",
      commands: [c.apiGen, c.apiDeploy, c.deployEnvPlan, c.deployEnv],
    },
  ],
  verify: ["`GET /v1/health` and a smoke login work; `near_rpc_failover` lines stop (or name only the endpoint you replaced); the watchdog's `rpc_failing` resolves."],
  followUps: ["If the primary stays bad, make a healthy fallback `rpc` rather than living on failover: every isolate still tries `rpc` again every 30 s."],
  refs: ['docs/operations.md#accounts-and-services-per-environment', 'docs/architecture.md#components', 'docs/security.md#parties', 'D65', 'D435'],
  related: ['watchdog-degraded'],
};

const mpcOutage: Playbook = {
  id: 'mpc-ckd-outage',
  title: 'NEAR MPC / CKD outage',
  kind: 'incident',
  severity: 'critical',
  status: 'live',
  summary: "The NEAR MPC network doesn't answer `request_app_private_key`: new logins can't derive keys. The MPC is NEAR's, not Journear's.",
  signals: ['`422 ckd_failed` on `/v1/login` and `/v1/derive` (the session is committed with its one use spent).', 'Derive latency far above the ~4.5 s MPC share.'],
  impact: [
    "New logins and derivations fail; users with an unlocked or persisted vault keep signing (their PRK is already on the device).",
    "Never change `mpc`, `ckdDomainId` or `ckdNetworkKey` to work around it: they are part of every user's address. A new MPC network key changes every address (can't be undone): that is a decision, not a fix.",
  ],
  steps: [
    { title: 'Confirm it is the MPC', who: 'the Tech Lead', detail: 'Request logs: `ckd_failed` and `relayOutcome` timings; NEAR\'s MPC status channels.', commands: [c.apiTailErrors] },
    { title: 'Tell partners', who: 'the Tech Lead', detail: 'Logins fail until the MPC recovers; persisted sessions keep working. Nothing on Journear\'s side restarts it.' },
    {
      title: 'If the MPC public key changed',
      who: 'the Tech Lead',
      detail: "Derives fail the pairing check against the pinned key. Read the key from ≥ 3 providers without writing (`--dry-run`); never re-pin without a recorded decision: it changes every address.",
      commands: [c.fetchCkdKeyDry],
    },
  ],
  verify: ['A smoke login derives; `ckd_failed` stops in the logs.'],
  followUps: [],
  refs: ['docs/security.md#trust-roots-in-one-paragraph', 'docs/api.md#relay-errors-any-relayed-call', 'docs/operations.md#accounts-and-services-per-environment', 'D100'],
};

const d1Loss: Playbook = {
  id: 'd1-data-loss',
  title: "The API's D1 lost or corrupted",
  kind: 'incident',
  severity: 'critical',
  status: 'live',
  summary: "The API's D1 (apps, origins, settings, usage, vault shares, issuer-key sync state) is gone or wrong. The contract and every address are unaffected.",
  signals: ['`/v1/app` and vault pages fail for known publishable keys; `unknownKek` or missing-table errors; `admin app:list --remote` empty or wrong.'],
  impact: [
    "Every partner's logins stop (no app, no origins). Persisted logins can't be unlocked without their `vault_shares` rows: those users sign in again.",
    "Addresses, scopes and sessions live on chain and are unchanged.",
    "Recreating an app with `app:create` gives it a new app id and publishable key: partners must update their pages.",
  ],
  steps: [
    {
      title: 'One wallet per person: close the door before the restore, and again right after',
      who: 'the Tech Lead',
      detail: 'Where `one-wallet:status` ever said anything but `off`. Before: so nobody opens a wallet while the database changes. Right after: the restored switch is as it was at the restore point, and may be `on` or `off`. New wallets are refused until `one-wallet:on`, 70 minutes later at the earliest; everybody else signs in. The first command is a dry run. The email service’s own database needs the same two resets when it is the one restored (docs/operations.md "The email service\'s D1"). In production the command asks for the environment’s name.',
      commands: [c.oneWalletReset, `${c.oneWalletReset} --yes`],
    },
    {
      title: 'Restore from Time Travel',
      who: 'the Tech Lead',
      detail: "D1 Time Travel restores any minute of the last 30 days (7 on the Free plan), in place. Note the current bookmark first (it undoes the restore), get the bookmark of a time before the loss, export the damaged state to `.secrets/` (it holds wrapped vault shares: 0600), then restore. Everything written after that point is lost, including suspensions and share revocations made since.",
      commands: [c.apiD1Bookmark, c.apiD1BookmarkAt, c.apiD1Export, c.apiD1Restore],
    },
    {
      title: 'Re-run what the restore undid',
      who: 'the Tech Lead',
      detail: "In order: apply the migrations (a point before a later migration has the older schema); re-apply security writes made since the point (`app:suspend`, `app:origins:remove`, and the revoke-all if every share was revoked since: before anything else); then the other app changes. A KEK rotated since: restored rows need the old key (`vault-kek <env> put --yes` sets both secrets from the files), else those users sign in again. The issuer-key cron rebuilds its own state from chain on its next run.",
      commands: [c.d1Migrate, c.appSuspend, c.appOriginsRemove, c.revokeAllShares, c.vaultKekPut],
    },
    {
      title: 'Without a restore: rebuild',
      who: 'the Tech Lead',
      detail: 'Past 30 days, or nothing to restore: re-apply the migrations, then re-create each app, its origins and settings from what partners and the audit trail say. Not built yet: a scheduled export of the apps tables kept outside Cloudflare.',
      commands: [c.d1Migrate, 'corepack pnpm --filter @hana-id/scripts run admin <env> app:create --name <name> --scope <scope_id> --origin <origin> --remote', c.appSettings],
    },
  ],
  verify: ['`admin <env> app:list --remote` matches the known apps; suspended apps are still suspended; a smoke login and a reload unlock work. Where one wallet per person is in use, `one-wallet:status` says `closing` right after the restore, and `on` in the end.'],
  followUps: ['Batch C moves the ledger to Neon with point-in-time restore (D73); the API\'s D1 still needs a backup kept beyond Time Travel\'s 30 days.', 'Rehearse a Time Travel restore on sandbox-dev (D152).'],
  refs: ['docs/operations.md#restoring-a-d1-database-time-travel', 'docs/architecture.md#data-stores', 'docs/operations.md#admin-cli-scriptsadmints', 'docs/operations.md#vault_kek', 'D152'],
  related: ['vault-kek-leaked', 'api-or-cloudflare-compromised', 'one-wallet-check'],
};

const partnerClientCompromised: Playbook = {
  id: 'partner-google-client-compromised',
  title: "A partner's own Google client compromised",
  kind: 'incident',
  severity: 'critical',
  status: 'live',
  summary: "Someone controls a partner's own Google OAuth client (e.g. added a redirect URI): they can get tokens with chosen nonces for that scope's users who sign in through them.",
  signals: ["The partner reports changes in their Google Cloud project, or logins in their scope Journear's vault didn't start."],
  impact: [
    "That scope's users who sign in through the attacker's flow: their keys in that scope are exposed (can't be undone: they move funds). Other scopes are unaffected.",
    "Journear can't remove a scope's client: only the scope's owners can.",
  ],
  steps: [
    {
      title: 'Remove the client from the scope',
      who: 'scope owners',
      detail:
        "`remove_client` is immediate (the client stops resolving to the scope at once; quarantined for `change_delay_ms`). Through `POST /v1/owner-actions` with a console token (no CLI yet), or on chain from any funded account as for `cancel_change` (`docs/operations.md` \"Cancelling a change when the API refuses\"). The last client can go only if the scope has `allow_shared`.",
    },
    { title: "Fix the Google Cloud project", who: 'scope owners', detail: 'Credentials, redirect URIs, JavaScript origins, project members.' },
    {
      title: 'Stop the app meanwhile if needed',
      who: 'the Tech Lead',
      detail: "Suspending the app (D1 only) stops logins through Journear's API and vault for it; it doesn't stop direct contract calls with the client's tokens. A system-wide pause is the last resort (every app).",
      commands: [c.appSuspend, c.appResume],
    },
    instantSigninAfterCompromise(
      'With the client’s tokens someone can open sessions on that scope’s wallets: withdraw their records, and write wrong entries on chain for wallets that had none yet (the honest write then ends `refused`, playbook `fingerprint-conflict`). For one scope, `stop-sending <scope id>` in place of `\'*\'` is enough unless many records are affected.',
    ),
  ],
  verify: ['`get_scope(<scope>)` no longer lists the client.'],
  followUps: ['A replacement client is added with a timelocked `propose_change(AddClient)`; addresses stay the same (same `sub`).'],
  refs: ['docs/security.md#what-a-compromise-gives', 'docs/operations.md#admin-cli-scriptsadmints', 'D11'],
  related: ['user-key-leaked', 'shared-google-client-compromised'],
};

const sharedClientCompromised: Playbook = {
  id: 'shared-google-client-compromised',
  title: "Journear's shared Google client or its Cloud project compromised",
  kind: 'incident',
  severity: 'critical',
  status: 'live',
  summary: "Someone controls Journear's shared login client: isolation of every `allow_shared` scope is broken.",
  signals: ['Changes in Journear\'s Google Cloud project nobody made (redirect URIs, credentials, members).'],
  impact: [
    "Tokens with chosen nonces for every shared-login scope's users who sign in through the attacker's flow: their keys exposed (can't be undone). Own-client-only scopes are unaffected.",
    "Removing the shared client stops every shared-only scope's logins until a new shared client is in force (`change_delay_ms` later).",
  ],
  steps: [
    {
      title: 'Remove the shared client',
      who: 'council (2 of 3)',
      detail: '`set_shared_clients` without it: removals apply at once. Remove it from `sharedGoogleClientIds` in the manifest and `deploy-contract` plans exactly that.',
      commands: [c.deployContractPlan, c.deployContract],
    },
    { title: 'Secure the Cloud project', who: 'the Tech Lead', detail: 'Credentials, members, redirect URIs (only `{authOrigin}/login/callback`).' },
    {
      title: 'Add a new shared client',
      who: 'council (2 of 3)',
      detail: 'A new client id in `sharedGoogleClientIds`; `deploy-contract` sets it pending for `change_delay_ms`; register its redirect URI. Addresses don\'t change (the path has no client id).',
      commands: [c.deployContract],
    },
    instantSigninAfterCompromise(
      'With the shared client’s tokens someone can open sessions on any shared-login wallet: withdraw its records, and write wrong entries on chain for wallets that had none yet (the honest write then ends `refused`, playbook `fingerprint-conflict`).',
    ),
    { title: 'Tell partners', who: 'the Tech Lead', detail: 'Shared-only apps are down until the new client is in force; affected users move funds.' },
  ],
  verify: ['`get_config().shared_clients` lists only the new client once in force; a shared login works.'],
  followUps: [],
  refs: ['docs/security.md#what-a-compromise-gives', 'docs/contract-interface.md#shared-clients'],
  related: ['partner-google-client-compromised', 'user-key-leaked'],
};

const userKeyLeaked: Playbook = {
  id: 'user-key-leaked',
  title: "A user's key leaked or exposed",
  kind: 'incident',
  severity: 'warning',
  status: 'live',
  summary: "A user's derived key (PRK or a chain key) was exposed: it can't be revoked; the user moves funds to a key at another `key_index`.",
  signals: ['A user reports it, or they were in the window of an incident that exposed keys (forged active key, compromised pages, a compromised client).'],
  impact: [
    "Every chain and account under that `key_index` is exposed for good: the old key stays derivable by whoever can sign in as that user. Can't be undone.",
    'Rotation is not built: the vault fixes `keyIndex = 0` and nothing on chain marks an index retired.',
  ],
  steps: [
    { title: 'Move funds', who: 'the user', detail: "The user moves funds using a session at the old index to an address under another `keyIndex` (today only `apps/smoke`'s direct page sets one; values ≥ 2^31 are reserved). Not built yet: key rotation in the vault and SDK." },
  ],
  verify: ['Funds are at the new address.'],
  followUps: ['Key rotation hooks (`docs/batch-b-spec.md`) before mainnet.'],
  refs: ['docs/operations.md#a-users-leaked-key-key_index', 'docs/security.md#what-a-compromise-gives'],
};

const emailIssuerKey: Playbook = {
  id: 'email-issuer-key-compromised',
  title: 'Email-login issuer key compromised (planned)',
  kind: 'incident',
  severity: 'critical',
  status: 'planned',
  summary: "Email login isn't built (`docs/email-login-spec.md`). When it is: whoever can make Journear's email issuer key sign can mint email tokens for any `sub` and derive the wallet of any email user (and of accounts linked to one).",
  signals: [
    "The contract's hourly link counter and the watchdog's `link_threshold_reached` page (link-volume, D200; links that take over Google wallets; email-rooted wallets and Google wallets that already have an email member are entered without a link, so only custody protects them, D121) and its pins (a swapped key is cancelled, forged-key-change; an active one pauses, forged-active-key). Planned: the hourly CloudTrail reconciliation finds a `Sign` the issuer didn't log (critical); an IAM or KMS policy change alert. On testnet (Worker-secret key) there is no signing log: you notice only a leak of the Worker's secrets or a link burst.",
  ],
  impact: [
    'At 1-of-1 the use of the real key isn\'t bounded on chain: it is detected and stopped. A key swap is bounded by governance (owner-posted only, `governance_delay_ms`, the watchdog\'s pinned thumbprints).',
  ],
  steps: [
    { title: 'Revoke the credential', who: 'the Tech Lead', detail: 'Mainnet plan: the issuer\'s AWS access key. Not built yet: `scripts/email-issuer.ts rotate-aws-key`.' },
    {
      title: 'Remove the key on chain',
      who: 'council (2 of 3)',
      detail: "Immediate: `remove_issuer_key` for the email provider and the primary kid; email logins continue on the standby key while a replacement waits its delay. Not built yet: the email issuer, so the provider id isn't final.",
    },
    {
      title: 'Retire sessions it opened',
      who: 'council (2 of 3)',
      detail: "`set_sessions_valid_from_ms` past the detection: it retires every session opened before it, Google ones too (every user logs in again). Then `admin <env> floor:refresh` (staff), so browsers kept unlocked from before it are signed out at once (D1077).",
      commands: [c.ownerCall('set_sessions_valid_from_ms', '{"sessions_valid_from_ms":<detection time ms>}'), c.floorRefresh],
    },
    instantSigninAfterCompromise(
      'Forged email tokens open sessions on any email wallet: withdraw its records, and write wrong entries on chain for wallets that had none yet. Retiring the sessions (the step above) ends the wait at once.',
    ),
  ],
  verify: ['Planned: the reconciliation shows no unlogged `Sign` after the cut-off.'],
  followUps: ['Turn this playbook live with the email issuer\'s own commands when it ships.'],
  refs: ['docs/email-login-spec.md#signing-key-staged', 'docs/email-login-spec.md#trust-statement', 'D121'],
  related: ['forged-active-key', 'link-volume', 'signer-policy-mismatch'],
};

const identitySigningKey: Playbook = {
  id: 'identity-signing-key-compromised',
  title: 'Identity token signing key compromised (testnet Worker-secret key)',
  kind: 'incident',
  severity: 'critical',
  status: 'live',
  summary:
    "Whoever holds an identity signing key can forge any user's identity token for any app, until the key is out of the JWKS. Switch to a key the incident didn't touch, unpublish the exposed ones, tell partners.",
  signals: [
    "The API Worker's secrets, `.secrets/<env>/identity-signing-key*.json` or the operator's machine were exposed; a partner reports a token they didn't expect (a valid signature for a session that never existed).",
    "No watchdog alert: a stolen key signs under its own, pinned kid, so the JWKS doesn't change and the watchdog's pin check (D210) sees nothing. It pages only when a key of the attacker's own, or private key material, is published (identity-jwks-forged). Not built yet (planned with step 7's KMS signer): the `Sign` reconciliation against `identity_issuance_hourly`, which would show signatures Journear didn't count.",
  ],
  impact: [
    'Forged tokens pass at every partner that trusts the JWKS URL, as any user of any app (identity at partners: credits, referrals, their own accounts), until the key is removed and their JWKS caches refresh (≤ 10 min). No wallet, key or Journear Passport API is reachable with a token.',
    "Tokens already accepted can't be recalled: partners must re-check what they granted in the window.",
  ],
  steps: [
    {
      title: 'Decide which keys are exposed',
      who: 'the Tech Lead',
      detail:
        "The standby is published but never uploaded (D177): a leak of the Worker's secrets or the Cloudflare account exposes only the active key (and a `next` key already switched in). A leak of `.secrets/<env>/` or the operator's machine exposes every key whose file was there, the standby included unless it was moved offline. Unless the incident provably touches only the active key, treat BOTH as exposed.",
      commands: [c.identityKeyShow],
    },
    {
      title: 'Only the active key exposed: switch to the standby',
      who: 'the Tech Lead',
      detail: "Uploads the standby into the free Worker slot and makes it the manifest's active kid (no pin changes: the published set is the same). Put the manifest change in the repo, API `gen`, deploy: new tokens are signed by the standby, which partners already trust.",
      commands: [c.identityKeySwitchStandby, c.apiGen, c.apiDeploy],
    },
    {
      title: 'Both keys exposed: retire the standby and rotate to a fresh key',
      who: 'the Tech Lead',
      detail:
        "`retire --key standby` unpublishes and unpins the standby, `next` publishes and pins a fresh key: deploy the watchdog (it now pins the fresh key, not the standby), then the API. Between the two deploys the watchdog pages `identity_key_unpinned` for the standby the old API still publishes: expected, acknowledge it once the API is deployed (or deploy the API between the two commands to avoid it). Then `switch --to next` and an API deploy. Partners using the JWKS URL pick up the new kid at once (jose refetches on an unknown kid); partners that pin thumbprints need the new one from you.",
      commands: [c.identityKeyRetireStandby, c.identityKeyNext, c.watchdogGen, c.watchdogDeploy, c.apiGen, c.apiDeploy, c.identityKeySwitchNext, c.apiGen, c.apiDeploy],
    },
    {
      title: 'Unpublish the exposed active key',
      who: 'the Tech Lead',
      detail: "Removes it from the JWKS and the watchdog's pins and deletes its Worker secret, after the deploy of the switch; its file is set aside for the post-mortem (never put it in the repo). Deploy the API first (partners reject its tokens within 10 minutes), then the watchdog: the other order pages `identity_key_unpinned` until the API deploy. Don't wait the 2 h of a scheduled rotation.",
      commands: [c.identityKeyRetirePrevious, c.apiGen, c.apiDeploy, c.watchdogGen, c.watchdogDeploy],
    },
    {
      title: 'Tell partners',
      who: 'the Tech Lead',
      detail: 'Their security contacts: the `kid`, the window in which forged tokens may have been accepted, and what to re-check (emails recorded, credits granted, sessions opened). Pinning partners update their pins.',
    },
    {
      title: 'A new standby',
      who: 'the Tech Lead',
      detail: 'After a switch to the standby there is none: `next` publishes and pins a new key (not uploaded): deploy the watchdog first, then the API; move its file offline and keep it as the next standby.',
      commands: [c.identityKeyNext, c.watchdogGen, c.watchdogDeploy, c.apiGen, c.apiDeploy],
    },
  ],
  verify: [
    "The API's JWKS lists no exposed kid, and a fresh mint's header `kid` is the new active key.",
    '`identity-key <env> show`: the active kid is in a Worker slot, no exposed kid is published.',
  ],
  followUps: ['If the Worker or the Cloudflare account was the way in: api-or-cloudflare-compromised. Before mainnet the key moves to AWS KMS (build step 7; identity-kms-signer-compromised).'],
  refs: ['docs/operations.md#identity-token-keys', 'docs/security.md#what-a-compromise-gives', 'D177'],
  related: ['api-or-cloudflare-compromised', 'identity-kms-signer-compromised', 'identity-jwks-forged'],
};

const identityKmsSigner: Playbook = {
  id: 'identity-kms-signer-compromised',
  title: 'Identity token KMS signer misused (planned: staging and mainnet)',
  kind: 'incident',
  severity: 'critical',
  status: 'planned',
  summary:
    "No env signs with AWS KMS yet (the adapter is built, the AWS account isn't: docs/operations.md \"Identity token keys on AWS KMS\"). When one does: the KMS key can't be stolen, but whoever holds the signer's AWS access key (or controls the API Worker) can have KMS sign forged identity tokens until the access key is revoked. Revoke it, switch to the standby, unpublish the suspect key, tell partners.",
  signals: [
    "Planned: the hourly reconciliation of CloudTrail `Sign` events per key against `identity_issuance_hourly` finds more signatures than the API counted (critical); an EventBridge alert on `GetSessionToken` by the signer user, on `Sign` by another principal or with session credentials, or on an IAM or key-policy change. A leak of the API Worker's secrets or the Cloudflare account; a partner reports a token they didn't expect.",
  ],
  impact: [
    'Forged tokens pass at every partner that trusts the JWKS URL, as any user of any app, until the access key is revoked and the key is out of partners\' JWKS caches (≤ 10 min after the deploy). Every forged signature is in CloudTrail, so the window and the count are known. No wallet, key or Journear Passport API is reachable with a token.',
  ],
  steps: [
    {
      title: 'Revoke the access key',
      who: 'the Tech Lead',
      detail:
        "In the AWS account (break-glass role with MFA): deactivate every access key of the env's signer IAM user (`<iamUser>`, the manifest's `identityToken.signer.credentials.iamUser`). Mints answer 503 `identity_signer_unavailable` and partners fall back to no token. Deactivation alone isn't proven to end session credentials the holder made with `GetSessionToken` (no policy can deny that call): what stops them signing is the key policy's `NoSessionCredentials` deny, so check with `aws kms get-key-policy` that every identity key has it.",
    },
    {
      title: 'Switch to the standby',
      who: 'the Tech Lead',
      detail:
        "The IAM policy allows `kms:Sign` on the active key only and session credentials can't sign at all (D219), so the standby signed nothing during the leak: check CloudTrail by `userIdentity.arn` = the signer user (sessions included), not by access key id. Put the standby's ARN in the signer user's IAM policy, create a new access key into `.secrets/<env>/identity-aws-access-key.json`, run the pre-switch check (docs/operations.md), set the key on the Worker, switch, `gen`, deploy.",
      commands: [c.identityKmsPutAwsKey, c.identityKmsSwitchStandby, c.apiGen, c.apiDeploy],
    },
    {
      title: 'Unpublish the suspect key',
      who: 'the Tech Lead',
      detail: "After the switch's deploy: remove it from the JWKS and the watchdog's pins (partners reject its tokens within 10 minutes), remove its ARN from the IAM policy, disable it in KMS and schedule its deletion. Deploy the API first, then the watchdog: the other order pages `identity_key_unpinned` until the API deploy. Don't wait the 2 h of a scheduled rotation.",
      commands: [c.identityKmsRetirePrevious, c.apiGen, c.apiDeploy, c.watchdogGen, c.watchdogDeploy],
    },
    {
      title: 'Tell partners',
      who: 'the Tech Lead',
      detail: 'Their security contacts: the `kid`, the window and the count of forged signatures from CloudTrail (by `userIdentity.arn`), and what to re-check. Pinning partners update their pins.',
    },
    {
      title: 'A new standby',
      who: 'the Tech Lead',
      detail: 'Create a new ECC_NIST_P256 key in another region than the new active key (with the same key policy), publish and pin it (`kms-add` writes both), deploy the watchdog first, then the API.',
      commands: [c.identityKmsAddStandby, c.watchdogGen, c.watchdogDeploy, c.apiGen, c.apiDeploy],
    },
  ],
  verify: [
    "CloudTrail shows no successful `Sign` by the signer user (`userIdentity.arn`, any credential) after the cut-off except the Worker's new key, and the API's JWKS lists no suspect kid.",
    '`identity-key <env> show`: the standby is active and a new standby is published.',
  ],
  followUps: ['Build the CloudTrail reconciliation and alarms before mainnet (docs/operations.md "Identity token keys on AWS KMS").'],
  refs: ['docs/operations.md#identity-token-keys-on-aws-kms', 'D215', 'D219'],
  related: ['identity-signing-key-compromised', 'api-or-cloudflare-compromised'],
};

// A relayer slot staff closed as used elsewhere whose own transaction went through after all (D869 review L2).
const evmRelayClosedSlotMined: Playbook = {
  id: 'evm-relay-closed-slot-mined',
  title: 'Gas sponsorship: a slot staff closed went through after all',
  kind: 'incident',
  severity: 'warning',
  status: 'live',
  summary: "An `evm_relay_closed_slot_mined` security event: within 7 days of staff closing a relayer slot as “used by something else”, one of that slot's own transactions was found on the network. The close was mistaken: the user's action ran, for free.",
  signals: ["An `evm_relay_closed_slot_mined` row in the admin's security events, emailed by the feed (once per slot: the network and the send's id)."],
  impact: ["The user's action happened, but it was recorded as not done and not charged (D869): the partner wasn't billed for it, and nothing will charge it now. Nothing else is affected.", "How urgent: this week. It means the slot was closed on wrong evidence: check how, so it doesn't happen again."],
  steps: [
    { title: 'Tell an engineer', who: 'anyone', detail: "Give an engineer the event's details (the network and the send id). The engineer looks up the send's transactions on the block explorer and the relayer's staff log for who closed the slot and why." },
    { title: 'Find why the close looked right', who: 'the Tech Lead', detail: "With the engineer: a slot is closed only when the relayer stopped because its number was used by something else. If the read endpoint gave wrong answers, replace it (the secret `EVM_SPONSOR_RPC_<chainId>`). Nothing is charged afterwards: the record stays at 0, Journear's own cost." },
  ],
  verify: ['No further events of this kind after the cause is fixed.'],
  followUps: ['Note the case in the decision log if the read endpoint was at fault.'],
  refs: ['docs/operations.md#evm-gas-sponsorship-not-live-yet-d834d836-d847-d848-d851-d856', 'D869', 'D851'],
};

// D915's two drift findings, security events of their own since migration 0027 (D916).
const sharedWalletPolicy: Playbook = {
  id: 'shared-wallet-policy',
  title: 'Auto-approve found on an app that shares a wallet',
  kind: 'incident',
  severity: 'critical',
  status: 'live',
  summary: "A `shared_wallet_policy` security event: the hourly check found an auto-approve policy (in force, waiting, or proposed) on an app whose scope is marked as a shared wallet, or on an app the platform created. No Journear tool can put one there, so it was written straight into the database.",
  signals: ["A `shared_wallet_policy` row in the admin's security events, emailed by the feed: the app, and where the policy sits (`source` `policy`, `policy_pending` or `change`)."],
  impact: [
    "On a shared wallet, a policy lets one partner's site approve moves from a wallet every other site on the scope uses too. The vault serves no policy on such an app, so nothing is approved by it, but the database is not as our tools left it.",
    'How urgent: now.',
  ],
  steps: [
    { title: 'Remove the policy', who: 'anyone', detail: "On the app's page in the admin portal, use the kill switch “Remove the policy” (it also cancels a waiting one); an open proposal is cancelled from the app's changes." },
    { title: 'Find who wrote it', who: 'anyone', detail: 'Nobody should be able to: find out who has write access to the API’s database and what wrote it (the audit trail shows no write of ours). Treat it as a security incident until it is explained.' },
  ],
  verify: ['The next hourly check records no new `shared_wallet_policy` event for the app.'],
  followUps: ['Note what wrote it, and how, in the decision log.'],
  refs: ['D915', 'D916'],
  related: ['shared-scope-unmarked', 'api-or-cloudflare-compromised'],
};

const sharedScopeUnmarked: Playbook = {
  id: 'shared-scope-unmarked',
  title: 'A shared wallet’s mark was removed by hand',
  kind: 'incident',
  severity: 'critical',
  status: 'live',
  summary: "A `shared_scope_unmarked` security event: the ledger says a scope was marked as a shared wallet, but its row no longer is (or is gone). The mark is one way in every Journear tool, so it was undone straight in the database.",
  signals: ["A `shared_scope_unmarked` row in the admin's security events, emailed by the feed: the scope, the ledger row of its mark (`markSeq`), and whether the scope's row is still there."],
  impact: [
    'While the mark is off, the rules for a shared wallet (no auto-approve on its apps) are held only by the hourly check, which still counts the scope as marked from the ledger.',
    'How urgent: now.',
  ],
  steps: [
    { title: 'Find who undid it', who: 'anyone', detail: 'Nobody should be able to: find out who has write access to the API’s database and what changed the row. Treat it as a security incident until it is explained.' },
    { title: 'Set the mark back', who: 'anyone', detail: "Mark the scope as shared again from any of its apps' pages in the admin portal (“Shared wallet” → “Mark the scope as shared”), after removing any policy the check reports." },
  ],
  verify: ["The scope's apps show “Shared wallet” again, and the next hourly check records nothing new for it."],
  followUps: ['Note what undid it, and how, in the decision log.'],
  refs: ['D915', 'D916'],
  related: ['shared-wallet-policy', 'api-or-cloudflare-compromised'],
};

// D925: the linking view's volume alert (docs/partner-platform-spec.md B6, finding L9).
const linkLookupVolume: Playbook = {
  id: 'link-lookup-volume',
  title: 'Many look-ups of one network’s people across its apps',
  kind: 'incident',
  severity: 'warning',
  status: 'live',
  summary:
    "A `link_lookup_volume` security event: an owner of a network's organisation looked up more than 30 people across the organisation's apps in a clock hour (`member_hour`, filed under no organisation: an owner's limits follow them across organisations), or the organisation's owners more than 200 in a UTC day (`org_day`) or 500 in a week (`org_week`), in the partner console (“This person on your apps” and the search by an app's ID). It is an alert, written once a window (a failed write is retried by the next look-up), not a refusal: the limits (60 an hour and 300 a day per owner, 1 000 a day per organisation) refuse past them on their own.",
  signals: ["A `link_lookup_volume` row in the admin's security events, emailed by the feed: `limit` (`member_hour`, `org_day` or `org_week`), the window's start and length, the threshold; an organisation's on the organisation, an owner's with `memberId` and `crossedInOrg` (the organisation whose look-up crossed it)."],
  impact: [
    "Each look-up shows one person's User ID and Support ID on every app of the network: the mapping per-app IDs keep from partners. Many look-ups can mean someone is building a table to hand out (the network agreed not to give one partner another partner's ID), or an owner's account is being used by someone else.",
    'How urgent: today.',
  ],
  steps: [
    { title: 'See what was looked up', who: 'anyone', detail: "In the admin portal's Audit log, filter by action `users.link_view` and the organisation, or for an owner by their actor id (every organisation their look-ups touched): who looked, when, which app's code matched, and the person's audit reference (`lr1_…`, never their ID; a Support ID lookup of a person shows theirs). Each row was written before its answer; refusals have a row too (a run of refused ones, one row an hour)." },
    { title: 'Ask the network', who: 'anyone', detail: "Contact the organisation's security contacts (not through the account that looked) and ask what the look-ups were for. Support work for one person needs a handful, not dozens." },
    { title: 'If it isn’t theirs', who: 'anyone', detail: 'Freeze the organisation (look-ups stop at once: a frozen organisation gets none, each refusal recorded), or disable the member (their sessions end at once). The limits keep refusing past 60 an hour per owner and 1 000 a day per organisation meanwhile.' },
  ],
  verify: ['No further `link_lookup_volume` row for the organisation or the owner in the next windows, and the audit shows look-ups at the usual rate.'],
  followUps: ['Note the cause and what was done in the decision log; if the network needs more for real support work, raise the thresholds there first.'],
  refs: ['D913', 'D925'],
  related: ['api-or-cloudflare-compromised'],
};

// D930: the platform API's two security events (D927, D929; docs/partner-platform-spec.md A5).
const platformQuota: Playbook = {
  id: 'platform-quota',
  title: 'A network’s platform key reached a limit',
  kind: 'incident',
  severity: 'warning',
  status: 'live',
  summary:
    "A `platform_quota` security event: a network's backend, signing with its platform key, was refused by one of its organisation's limits for the first time in a clock hour (`limit`: `platform:creations:hour` or `:day` for new apps, `platform:proposals:hour` or `:day` for web addresses asked for, `platform:keys:hour` or `:day` for publishable keys, `platform:suspensions:hour` for suspensions, `platform:key-revokes:hour` for publishable key revocations, `platform:breaker_org` or `platform:breaker_global` for web address removals, `platform:budget_kill` for an organisation's off-switch budget (about 13 a minute, repeats that change nothing included), `platform:kill_orgs` when more than 20 organisations' off switches arrive in a minute, `kill:minute` or `kill:day` for a key whose kill-switch reserve is used up too; the key in `keyId`). It is written once an hour per limit; the requests past the limit were refused (`429 rate_limited`), nothing was written for them.",
  signals: ["A `platform_quota` row in the admin's security events, emailed by the feed: the organisation, `limit`, `keyId` and the hour (`windowStart`). The organisation's Platform keys panel lists the calls (Activity) with the refused ones as “Limit reached”."],
  impact: [
    'For the creation, address and key-creation limits: the network can’t create apps, ask for web addresses or make publishable keys until the window passes. Its apps keep working, and its off switches don’t count against those limits.',
    'For `platform:suspensions:hour`, `platform:key-revokes:hour`, `platform:breaker_*`, `platform:budget_kill`, `platform:kill_orgs` or `kill:*` the network’s own off switches were refused: its owners can still stop things in the partner portal, and staff here. Other organisations can’t cause these for it (each org’s first 5 removals an hour pass the global count, and each org’s off-switch budget is its own, D935), except `platform:kill_orgs`, which means more than 20 organisations’ off switches arrived in a minute: check that no more than 20 have the platform switched on; a `platform:breaker_global` means several organisations removed web addresses at once: look at each one’s Activity.',
    'A burst can be a normal onboarding day, a bug in the network’s backend retrying, or someone else using its key.',
    'How urgent: today.',
  ],
  steps: [
    { title: 'See what the key did', who: 'anyone', detail: "Open the organisation in the admin portal: the Platform keys panel's Activity shows each call (when, what, which app, the result, the caller's network) and the Platform queue shows the web addresses waiting. Many new apps or web addresses nobody announced to you, or calls from an unusual network, point at a stolen key." },
    { title: 'Ask the network', who: 'anyone', detail: "Contact the organisation's security contacts (not through the key's own backend) and ask whether the burst was theirs." },
    { title: 'If it isn’t theirs', who: 'anyone', detail: 'Stop the key on the Platform keys panel (it stops at once, and every web address it asked for that still waits is cancelled with it), or switch the platform off for the organisation. Cancel any waiting web address you don’t trust from its app’s page.' },
    { title: 'If it is theirs and they need more', who: 'anyone', detail: "The Tech Lead raises the organisation's `platform_orgs.max_apps`, `creations_per_day` or `proposals_per_day` by a reviewed D1 write (docs/operations.md “Platform app operations”). The hourly limits are fixed in code." },
  ],
  verify: ['No further `platform_quota` row for the organisation in the next hours, and the Activity shows calls at the usual rate.'],
  followUps: ['Note the cause in the decision log if a limit was raised.'],
  refs: ['D929', 'D930', 'D935', 'docs/operations.md#platform-app-operations-hot-db-migration-0033-d929'],
  related: ['platform-auth-failures'],
};

const platformAuthFailures: Playbook = {
  id: 'platform-auth-failures',
  title: 'Many failed requests for one platform key',
  kind: 'incident',
  severity: 'warning',
  status: 'live',
  summary:
    "A `platform_auth_failures` security event: ten or more requests in a minute named one network's platform key (`keyId`) but failed its signature check. Written once an hour per key. Failed requests are only counted, never stored: they aren't in the Activity.",
  signals: ["A `platform_auth_failures` row in the admin's security events, emailed by the feed: the organisation, `keyId`, `failures` and the hour. The API's request log has `event: \"platform\"` lines with status 401 and the key id, and their IP prefix."],
  impact: [
    'Someone has the key’s id but not its private key (the id is not secret), or the network’s request signer is broken (a wrong clock, a changed body, a DER signature sent as it is).',
    'A flood from one network can hold that key’s ordinary calls out from the same network for a while (docs/security.md, “Platform API”); its other networks are unaffected.',
    'How urgent: today; now if the key’s own calls are failing too.',
  ],
  steps: [
    { title: 'See where they come from', who: 'anyone', detail: 'In the API’s request log, filter `event: "platform"` with status 401 and the key id: the IP prefixes and the reasons (`bad_signature`, `not_in_force`, `malformed_signature`). One prefix that is the network’s own usually means a broken signer.' },
    { title: 'Ask the network', who: 'anyone', detail: "Tell the organisation's security contacts what you see and ask whether their backend is failing. A broken signer is theirs to fix (the reference signer and test vectors in their guide)." },
    { title: 'If the key may be stolen', who: 'anyone', detail: 'A failed signature can’t act, so nothing was done with the key by these requests. If the network also sees calls it didn’t make in the Activity, stop the key on the Platform keys panel and have the network register a new one.' },
  ],
  verify: ['No further `platform_auth_failures` row for the key in the next hours.'],
  followUps: ['If a shared egress address was the cause, remind the network that a production backend needs a dedicated egress IP (docs/operations.md “Platform API”).'],
  refs: ['D927', 'D930', 'docs/operations.md#platform-api-hot-db-migration-0032-d927'],
  related: ['platform-quota'],
};

// D967: Passport Home found a wallet's own address differs from Journear's record (migration 0037).
const homeAddressMismatch: Playbook = {
  id: 'home-address-mismatch',
  title: 'Passport Home: a wallet’s address differs from Journear’s record',
  kind: 'incident',
  severity: 'critical',
  status: 'live',
  summary:
    "A `home_address_mismatch` security event: Passport Home opened a wallet (to show its addresses or to move it) and an address on Journear's record for it differs from the one the wallet itself gives. The person was warned on the page and shown only the wallet's own addresses; where the page couldn't prove the wallet was theirs (an account root's path, or an answer it looked up on NEAR), it stopped and showed nothing.",
  signals: [
    "A `home_address_mismatch` row in the admin's security events, emailed by the feed: the wallet's scope, the person's Support ID, `chains` (which differ), `outcome` (`shown`: the page went on with the wallet's own addresses; `stopped`: it showed nothing), `path` (`own` or `root`), `source` (`api`: the API's own answer; `near`: one the page looked up on NEAR) and the UTC day. At most one a person, wallet, day and outcome. Never an address.",
    "A report is not proof of a real difference: any signed-in person can send one for their own wallets (at most two a wallet a day), and a compromised API can forge or drop them. Step 1 (compare the record with the wallet) comes before anything else.",
    "A report may also arrive from a partner: the warning tells the person to contact the app's support team with their Support ID, and partners are asked to forward such a report to Journear at once with it (docs/integration.md section 4, \"Support ID\"). Look up the Support ID's `home_address_mismatch` rows; a forwarded report with no row (the page's report was lost or blocked) still starts at step 1.",
  ],
  impact: [
    "Journear's wallet directory (D1) holds an address for this person that isn't their wallet's: an app or a support answer that reads the record could send someone's funds to an address that isn't theirs. It may be a bug in recording addresses, or someone who can write to the API's database or answer for the API.",
    'Several reports in a short time, or from several wallets, point at the API or its database being changed by someone else.',
    'How urgent: now.',
  ],
  steps: [
    { title: 'Compare the record with the wallet', who: 'the Tech Lead', detail: "In the admin portal's Users screen, find the person by the Support ID and read the wallet's recorded addresses for the chains named. Ask the person (through support, never by asking them to paste an address from elsewhere) to open Passport Home themselves and read the addresses it shows after “Show my addresses”: those are worked out from the wallet itself." },
    { title: 'If the record is wrong', who: 'the Tech Lead', detail: "Look in the `app_changes` and directory history for when that address was written and by which request. One row wrong after a known bug: fix the record and the bug. More than one, or a write nobody can explain: treat it as a compromise of the API or its database (playbook `api-or-cloudflare-compromised`)." },
    { title: 'If the page stopped (`outcome: stopped`)', who: 'the Tech Lead', detail: "The page refused to trust an answer it couldn't prove: on an account root's path, or with an answer looked up on NEAR. Check the identity's links on chain (`get_identity`) and whether the NEAR RPC providers agree; a disagreement there is its own incident." },
  ],
  verify: ['The record and the wallet agree (the person sees no warning when they open the wallet again), and no further `home_address_mismatch` row for the scope.'],
  followUps: ['Note the cause and the fix in the decision log; if the database was written by someone else, follow the compromise playbook to its end.'],
  refs: ['docs/operations.md#address-mismatch-reports-hot-db-migration-0037-d967', 'D967'],
  related: ['api-or-cloudflare-compromised'],
};

const passkeyFirstTimeHigh: Playbook = {
  id: 'passkey-first-time-high',
  title: 'Passkeys: many new passkey sign-ups for one app',
  kind: 'incident',
  severity: 'warning',
  status: 'live',
  summary:
    "A `passkey_first_time_high` security event: in one clock hour an app passed 80% of its limit on first-time passkey sign-ins (a passkey the app has not seen before, or any sign-up). A passkey costs nothing to make, so a script can make “users” without limit; the limit is what keeps that from spending the relayer's NEAR. Written only where passkey sign-in is on (the API's `PASSKEYS` switch, which only sandbox-dev's manifest sets, D972, D1068).",
  signals: [
    "A `passkey_first_time_high` row in the admin's security events, emailed by the feed: the app, its scope and org, `window` (`hour`), `windowStart`, `max` (the hour's limit) and `thresholdPct` (80). One per app and clock hour. Nothing of a passkey.",
    'At the limit itself, new passkey sign-ups for the app answer 429 `rate_limited` (reason `passkey_first_time`) until the hour ends; people whose passkey has signed in to the app before are not affected.',
  ],
  impact: [
    'Either the app is growing fast (a launch, a campaign) and real sign-ups are about to be refused for the rest of the hour, or a script is making identities to spend the relayer’s gas and the contract’s storage.',
    'No wallet is at risk: an identity made this way holds nothing.',
    'How urgent: today.',
  ],
  steps: [
    { title: 'Tell growth from a script', who: 'the Tech Lead', detail: "In the admin portal's usage view for the app, compare the hour's sign-ins with the days before, and ask the partner whether they launched something. Many first-time sign-ins in a short time that the partner can't explain, with none of those people coming back on a later day, is a script. The admin does not show which networks the sign-ins came from." },
    { title: 'If it is a script', who: 'the Tech Lead', detail: "The API already holds each network address to 30 new passkeys an hour by itself. If it goes on, suspend the app's publishable key in the admin portal (`suspend`) and tell the partner; the app's other sign-in methods stop with it, so say so." },
    { title: 'If it is real growth', who: 'the Tech Lead', detail: 'Nothing to do within the hour: the limit resets at the next clock hour. The figures live in `apps/api/src/passkey/limits.ts` (`PASSKEY_FIRST_TIME`); raising them is a code change and a deploy, decided by the Tech Lead; the per-app figures are confirmed with each partner at onboarding (docs/decisions.md D972).' },
  ],
  verify: ['No further `passkey_first_time_high` row for the app in the next hours, or the partner confirms the sign-ups are theirs.'],
  followUps: ['If the limit was too low for a real launch, record the figure that would have fitted in the decision log.'],
  refs: ['docs/operations.md#passkey-brakes-hot-db-migration-0039-d972', 'docs/passkey-spec.md', 'D972'],
  related: ['near-relay-budget-high'],
};

const passkeyVerifierMismatch: Playbook = {
  id: 'passkey-verifier-mismatch',
  title: 'Passkeys: the contract refused a sign-in the API had accepted',
  kind: 'incident',
  severity: 'critical',
  status: 'live',
  summary:
    "A `passkey_verifier_mismatch` security event: the API checked a passkey sign-in, found it good, paid to relay it, and the contract refused it. The two checks are held to the same test vectors, so this should not happen: either they have drifted apart (a bug, or a contract upgrade the API does not match), or someone has found an input they read differently and is using it to spend the relayer's NEAR. Five for one app in a clock hour stop the app's passkey sign-in for an hour (the Tech Lead, 2026-12-07, D972; on since the contract's passkey refusals are listed in the API, D1003). Written only where passkey sign-in is on (the API's `PASSKEYS` switch, which only sandbox-dev's manifest sets, D1068).",
  signals: [
    "A `passkey_verifier_mismatch` row in the admin's security events, emailed by the feed: the app, its scope and org, `nearTx` (the refused transaction, public on chain), `overThreshold` (true from the fifth for the app in a clock hour), `threshold` (5) and `stopped`. One per refused transaction. Nothing of the passkey or its proof.",
    'Three from one network address in a clock hour: that address’s passkey sign-ins answer 429 for an hour.',
    '`overThreshold: true`: five or more for one app in a clock hour.',
    "`stopped: true`: this event wrote an automatic stop. The fifth in a clock hour for one app stops its passkey sign-in (503 `passkey_relays_stopped`) for one hour, after which the stop lifts by itself. The app's other sign-in methods go on. Only the contract's own passkey refusals count (`PASSKEY_VERIFIER_PANICS`, generated from the contract's source), and its two refusals about a sign-in's time never do.",
  ],
  impact: [
    'Each one cost the relayer the gas of a failed transaction. Each network address is held to three an hour, and the app stops for an hour at the fifth in a clock hour; after the hour it starts again, so a script with many addresses that has found such an input can spend the relayer’s NEAR again each hour, five failed transactions at a time, until a person writes a stop with no end.',
    'While the app is stopped (automatically for an hour, or by a person until cleared), its people cannot sign in with a passkey. Nobody loses a wallet: the stop only refuses new sign-ins.',
    'No wallet is at risk from the mismatch itself: the contract’s check is the one that counts, and it refused.',
    'How urgent: now when `overThreshold` or `stopped` is true, today otherwise.',
  ],
  steps: [
    { title: 'Read the refusal', who: 'the Tech Lead', detail: "Open `nearTx` in a NEAR explorer and read the contract's panic text in the failed receipt. It names the check that refused (the signature, the time, the web address, the record). Only the texts of the contract's passkey check are counted (`apps/api/src/passkey/verifier-panics.ts`, written by `apps/api/scripts/passkey-verifier-panics.ts` from the contract's source, less the two about time; the two about the contract's address list count only after a second look at that list), so the text is always about the passkey. An event whose detail says `counted: false` is an address refusal that was not counted: its `reason` says why, and it blocked and stopped nothing (only the first of an app with a given reason in an hour is emailed, to the security alias; the rest are in the list). If the contract was upgraded and its texts changed, that list is stale: regenerate it and deploy the API." },
    { title: 'Find which side is wrong', who: 'the Tech Lead', detail: "A refusal about the web address or the passkey domain is counted only when two RPC providers, read after the refusal, both still hold that address in force: then the API's address check and the contract's disagree about an address both list, which is a real difference (compare `packages/core` and the contract's `webauthn.rs` on that address, and add it to the shared vectors). Uncounted ones (`counted: false`) are expected for about a minute after the owner removes an address (`address_not_in_force`); any uncounted reason that keeps coming with no owner change behind it needs the same look: read `get_passkey_config` and one of the `nearTx`. Anything about the signature or the proof's bytes is a real difference between the two checks: add the case to the shared vectors (`packages/core/test/vectors/passkey-proof-v1.json`), fix the side that is wrong, and treat repeats from one network as an attack until shown otherwise." },
    { title: 'Stop the app by hand if it goes on', who: 'the Tech Lead', detail: "If the refusals keep coming after the automatic stop lifts and the cause is not yet known, stop passkey sign-in for the app: `corepack pnpm --filter @hana-id/scripts run admin <env> passkey:stop:set --app <app id> --reason \"<why>\" --remote` shows what it would do, and the same with `--yes` writes it (one row in `passkey_relay_stops` with no end time; docs/operations.md “Passkey brakes”). The reason is required and the partner reads it as typed, in the app's history in their console and in their changes email, as “Journear paused passkey sign-in for this app. Other ways to sign in still work. Reason: <why>”: write it for them, in plain words, with no names of people and nothing secret (one line, 1 to 200 characters). `passkey:stop:list --remote` shows every stop. Tell the partner as well: their people cannot sign in with a passkey until it is cleared; the app's other sign-in methods go on." },
    { title: 'Clear a stop, only once the cause is known', who: 'the Tech Lead', detail: "A stop a person wrote holds until it is deleted. After the cause is fixed or shown harmless: `corepack pnpm --filter @hana-id/scripts run admin <env> passkey:stop:clear --app <app id> --reason \"<why>\" --remote`, then the same with `--yes`. The reason is required here too and the partner reads it: “Journear turned passkey sign-in back on for this app. Reason: <why>”. An automatic stop ends by itself after an hour and can be cleared the same way sooner (clearing one that has already ended writes no line in the partner's history: nothing was switched back on)." },
  ],
  verify: ['A passkey sign-in to the app succeeds, and no further `passkey_verifier_mismatch` row follows it.'],
  followUps: ['Record the cause in the decision log; a real difference between the two checks becomes a shared vector before the fix merges.'],
  refs: ['docs/operations.md#passkey-brakes-hot-db-migration-0039-d972', 'docs/passkey-spec.md', 'D972'],
  related: ['relayer-key-stolen', 'near-relay-budget-high'],
};

// D982: instant sign-in (docs/instant-signin-spec.md; migration 0040). Every alert names no address and no `sub`.
const fingerprintMismatch: Playbook = {
  id: 'fingerprint-mismatch',
  title: 'Instant sign-in: a wallet’s record was withdrawn',
  kind: 'incident',
  severity: 'critical',
  status: 'live',
  summary:
    "A `fingerprint_mismatch` security event: a vault (or Passport Home) worked out a wallet's address for one chain, found it differs from Journear's record for that chain, and the record was taken out of service (`withdrawn`). That chain of that wallet is no longer shown early at sign-in; nothing else changes, and there is no way to bring the record back but a new generation (decision 3: no staff restore).",
  signals: [
    "A `fingerprint_mismatch` row in the admin's security events, emailed by the feed: the app (none for Home), the scope, the wallet's Support ID, `chain`, `source` (`vault` or `home`), `sentToPage` (the partner page had been sent the address), `shownInWindow` (the sign-in window showed it), `priorState` and the request id. One per wallet and chain, at most 10 per scope and hour. Never an address.",
    'Two other levels share this kind: `level: summary` (more than 10 in a scope in the hour: the rest are only in the Workers logs `fingerprint_withdrawal_trail` lines, by Support ID) and `level: pending` (more than 20 reports of records that were never on chain, in a scope in the hour: those are simply deleted and made again by the next sign-in, so it only points at a faulty release or a script).',
    'A report is not proof: anyone holding a live session on the wallet can send one. It costs that wallet its early display for the chain, nothing more.',
  ],
  impact: [
    'If the record was wrong: the wrong address may have reached the sign-in window (`shownInWindow`) or the partner page (`sentToPage`) for a few seconds before the key arrived and the vault stopped the sign-in. A partner that acted on it before the key confirmed broke the integration rules (docs/integration.md), but find out.',
    'If the record was right: someone with a session on the wallet (or a faulty vault build) reported falsely, and the wallet lost its early display for that chain.',
    'Several in a short time point at a faulty release or an attack: past D986’s threshold the scope’s later reports are held (each disputes only its own record), and on a spike across three busy scopes the API switches the env off (playbook `fingerprint-withdrawals-held`).',
    'How urgent: now when `sentToPage` is true; today otherwise.',
  ],
  steps: [
    { title: 'Check how many there are', who: 'the Tech Lead', detail: 'Read the env’s records by state. One or two withdrawals over days are expected noise (a person on an old build, a broken device). Many in an hour from one app or one release: look at that release first.', commands: ["corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:status --remote"] },
    { title: 'One person, or many?', who: 'the Tech Lead', detail: 'Look up the reported wallets by Support ID in the admin portal. New wallets (made in the last days), alike, from one app or one network address: one person making wallets to report them (a report costs only the reporter’s own wallets their early display). Long-standing wallets of different people: a faulty release or a real problem. For one person, nothing more is needed: their reports use up only their own wallets.' },
    { title: 'If it is one app, switch that app off first', who: 'the Tech Lead', detail: 'Its partner page stops getting early addresses; every other app keeps them. The env’s switch (playbook `instant-signin-stop-sending`) only when several apps or a release are involved.', commands: ["corepack pnpm --filter @hana-id/scripts run admin <env> app:settings <app id> --early-addresses off --reason \"<why>\" --remote", "corepack pnpm --filter @hana-id/scripts run admin <env> app:settings <app id> --early-addresses off --reason \"<why>\" --remote --yes"] },
    { title: 'If the partner page had the address', who: 'the Tech Lead', detail: "With `sentToPage: true`, tell the partner (by the app in the alert) that a wallet's early address was discarded, with the Support ID and the time, so they can check nothing was done with it. A partner page that follows the rules only showed it, marked as not yet confirmed." },
    { title: 'Talk to the person if needed', who: 'the Tech Lead', detail: 'Find the person by the Support ID in the admin portal. Their wallet is safe: the record is only a display aid, and every key is worked out fresh at sign-in. Nothing for them to do.' },
  ],
  verify: ['The record shows `withdrawn` for that wallet and chain, and no further `fingerprint_mismatch` rows arrive from the same app or release.'],
  followUps: ['If a faulty release caused it, note it in the decision log; the withdrawn records come back only with a new generation (docs/operations.md "Instant sign-in: raising the generation").'],
  refs: ['docs/operations.md#instant-sign-in-hot-db-migration-0040-d982', 'docs/operations.md#instant-sign-in-raising-the-generation-d982', 'docs/instant-signin-spec.md', 'D982'],
  related: ['fingerprint-withdrawals-held', 'instant-signin-stop-sending'],
};

const fingerprintConflict: Playbook = {
  id: 'fingerprint-conflict',
  title: 'Instant sign-in: the chain already holds other bytes for a wallet',
  kind: 'incident',
  severity: 'critical',
  status: 'live',
  summary:
    "A `fingerprint_conflict` security event (written by the API's fingerprint write, `POST /v1/wallets/fingerprints`): the chain already held other bytes for a wallet and chain (seen in `get_wallet_fingerprints` before relaying, or the contract answered `different`), meaning an entry with other bytes was written first. The API keeps that chain's row out of service (`refused`), and nobody can change an entry on chain.",
  signals: [
    "A `fingerprint_conflict` row in the admin's security events: the app, the scope, the chain and the request id. Never an address or an entry.",
  ],
  impact: [
    'Someone who held a session on the wallet before the first honest write wrote other bytes (a poisoned entry), or two builds disagree on how an entry is computed. The wallet’s early display for that chain never works at this generation. Nobody can move funds with it: the key is still worked out fresh at every sign-in.',
    'How urgent: today; now if several arrive.',
  ],
  steps: [
    { title: 'Count them', who: 'the Tech Lead', detail: 'One is a single wallet. Several from one release mean the entry computation differs between the vault and the contract: compare the builds against the shared test vectors (packages/core/test/wallet-fingerprint.test.ts). Past 10 in a scope in an hour the rest are folded into one `level: summary` row for that scope and hour.', commands: ["corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:status --remote"] },
    { title: 'Who wrote the entry on chain', who: 'the Tech Lead', detail: 'Open the signer contract’s transactions in a NEAR explorer and find the `record_wallet_fingerprints` call for that wallet before the alert. Sent by the env’s relayer account (the manifest’s `relayer`): it came through the API (two builds disagree). Sent by any other account: someone wrote straight to the contract with a session on the wallet (a poisoned entry).' },
    { title: 'One person, or many?', who: 'the Tech Lead', detail: 'Look up the wallets by Support ID in the admin portal. New, alike wallets written by one outside account: one person poisoning their own wallets, which costs only them their early display; nothing more to do. Different people’s long-standing wallets: switch the app off first (its partner page stops getting early addresses), and the env (playbook `instant-signin-stop-sending`) only when several apps or a release are involved.', commands: ["corepack pnpm --filter @hana-id/scripts run admin <env> app:settings <app id> --early-addresses off --reason \"<why>\" --remote", "corepack pnpm --filter @hana-id/scripts run admin <env> app:settings <app id> --early-addresses off --reason \"<why>\" --remote --yes"] },
    { title: 'Decide on a new generation', who: 'the Tech Lead', detail: 'A refused record can only be replaced by raising the generation (docs/operations.md "Instant sign-in: raising the generation": a release of the contract and the API). Only worth it if many wallets are affected.' },
  ],
  verify: ['No further `fingerprint_conflict` rows after the cause is fixed.'],
  followUps: ['Record the cause in the decision log.'],
  refs: ['docs/operations.md#instant-sign-in-hot-db-migration-0040-d982', 'docs/operations.md#instant-sign-in-raising-the-generation-d982', 'docs/instant-signin-spec.md', 'D982'],
  related: ['instant-signin-stop-sending'],
};

const fingerprintWithdrawalsHeld: Playbook = {
  id: 'fingerprint-withdrawals-held',
  title: 'Instant sign-in: reports held',
  kind: 'incident',
  severity: 'critical',
  status: 'live',
  summary:
    "A `fingerprint_withdrawals_held` security event (D986). Level `scope`: in an hour, more wallets of one scope reported their record wrong than max(5, 1% of the wallets looked up there, counting only lookups that returned a record); only records that were on chain count, each wallet once. From then on each report in that scope turns only its own record `disputed` instead of taking it out of service; everyone else's early display goes on. Level `all_scopes`: reports were held in two or more scopes within an hour, so every scope's reports are now held too (nothing is switched off; lookups and confirms go on). Level `environment`: three scopes, each with at least 50 wallets looked up in the hour, had at least 10% of them reporting (a faulty vault or Home release looks like this): the API switched instant sign-in off and holds every scope's reports. For this switch-off only, a report counts only if its record had been on chain for at least a day (D986, 2026-12-09): reports on younger records still set the scope and `all_scopes` holds, but never switch the env off. Only staff resolve the disputed records and release the hold.",
  signals: [
    "A `fingerprint_withdrawals_held` row in the admin's security events, emailed by the feed: `level`, the scope (for `scope`), the hour, the scope's reporting wallets (`scopeWallets`), how many of them count towards a switch-off (`scopeSpikeWallets`: records on chain for at least a day), wallets looked up and threshold, the number of spike scopes, whether the switch was turned off, the chain and source of the report that tripped it. Levels `all_scopes` and `environment` name no app or org (they are about the whole env). One per hold: a new hold after a release alerts again.",
    '`instant-signin:status` lists the scopes whose reports are held, the switch (off, changed by `api`, for `environment`) and the disputed count.',
    'The Workers logs (API Worker) `fingerprint_withdrawal_trail` lines name each report’s scope, Support ID, chain and outcome (`withdrawn` or `disputed`), never an address.',
  ],
  impact: [
    'Level `scope`: nothing changes for people who don’t report; a reporter loses only their own record’s early display while it is disputed. Nobody loses anything for good: disputed records can be put back.',
    'Level `environment`: sign-ins work as before, without the early display, until staff turn it on again.',
    'Either many records were wrong (an attack on the database or both RPC providers, or poisoned entries), or many reports were wrong (a faulty vault or Home release, which shows across busy scopes), or someone used several accounts of their own to report in a scope (each needs its own sign-in and a record written on chain): a scope hold with nothing elsewhere and wallets created recently points at the last, and costs only them.',
    'In a quiet env (fewer than three apps with 50 wallets signing in an hour) a faulty release is held per scope but not switched off automatically: if several scopes are held at once (level `all_scopes`), switch it off by hand (playbook `instant-signin-stop-sending`). Before any hold starts, up to max(5, 1%) reports per scope were final (withdrawn).',
    'Young records don’t count towards the automatic switch-off: only reports on records on chain for at least a day do. So in the first day after an env’s first records, even a faulty release across busy apps is only held and alerted, never switched off by the API: if several scopes are held then, switch it off by hand. A `scope` or `all_scopes` alert whose `scopeSpikeWallets` is 0 or low while `scopeWallets` is high means the reported records are young: wallets made in the last day (someone reporting on purpose) or a new env.',
    'How urgent: now for `environment` or several scopes; today for one scope.',
  ],
  steps: [
    { title: 'Read the disputed records', who: 'the Tech Lead', detail: 'List them (chain, the state each had, when). Look at which apps and releases the reports came from (the Workers logs `fingerprint_withdrawal` and `fingerprint_withdrawal_trail` lines), at what changed in the last day (a vault or Home deploy, an API deploy, a D1 edit), and, for one scope, whether the wallets are new (made in the last day or two: someone reporting on purpose).', commands: ["corepack pnpm --dir apps/api exec wrangler d1 execute <cloudflare.d1Name> --remote --command \"SELECT chain, state, prior_state, disputed_at FROM wallet_fingerprints WHERE state = 'disputed' ORDER BY disputed_at\"", "corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:status --remote"] },
    { title: 'If several scopes are held and it looks like a faulty release: switch it off', who: 'the Tech Lead', detail: 'In a quiet env, or in the first day after an env’s first records (young records don’t count towards the automatic switch-off), the API won’t do it by itself. Then stop sending (playbook `instant-signin-stop-sending`).', commands: ["corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:off --reason \"<why>\" --remote", "corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:off --reason \"<why>\" --remote --yes"] },
    { title: 'If the reports were right, or made on purpose by the wallets’ owners: withdraw them', who: 'the Tech Lead', detail: 'Two cases end the same way. The records were wrong (the vaults found other addresses than the records said): treat the cause as its own incident too (playbook `api-or-cloudflare-compromised` when the database was written by someone else). Or one person reported their own wallets on purpose (a scope hold with nothing elsewhere, the wallets new): withdrawing costs only that person, and it uses up their wallets, so the same wallets can’t hold the scopes again next hour. Never put on-purpose reports back. A record that was never on chain is deleted and made again by the next sign-in; the others lose their early display until a new generation. Add `--release` to release the hold in the same step (one transaction, both audit lines); `\'*\'` for every scope. A scope whose records were disputed only under the env’s `*` hold has no hold of its own: `--release` with its scope id is refused, so use `\'*\'`. A dry run first without `--yes`.', commands: ["corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:resolve-disputed <scope id> --as withdrawn --release --reason \"<why>\" --remote", "corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:resolve-disputed <scope id> --as withdrawn --release --reason \"<why>\" --remote --yes", "corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:resolve-disputed '*' --as withdrawn --release --reason \"<why>\" --remote", "corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:resolve-disputed '*' --as withdrawn --release --reason \"<why>\" --remote --yes"] },
    { title: 'Only for a faulty release, rolled back first: put them back', who: 'the Tech Lead', detail: 'A vault or Home release sent false reports and has been rolled back: put each disputed record back in service. A record that was confirmed comes back as `on_chain`, never straight to `confirmed`: a later sign-in confirms it again before any page gets it; a pending one stays pending. For one wallet only, add its Support ID (with its scope id; not with `--release`). The records reported before the hold stay withdrawn. Never use this for reports someone made on purpose: their wallets could hold every scope again within the hour.', commands: ["corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:resolve-disputed '*' --as restored --release --reason \"<why>\" --remote", "corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:resolve-disputed '*' --as restored --release --reason \"<why>\" --remote --yes", "corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:resolve-disputed <scope id> --as restored --support-id <HANA-XXXX-XXXX> --reason \"<why>\" --remote", "corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:resolve-disputed <scope id> --as restored --support-id <HANA-XXXX-XXXX> --reason \"<why>\" --remote --yes"] },
    { title: 'Release the hold (if not released above)', who: 'the Tech Lead', detail: 'Only once nothing there is disputed and the cause is fixed. A scope with `instant-signin:release` (its later reports are taken as final again). `instant-signin:release \'*\'` releases every hold at once, the env’s and every scope’s, leaving the switch as it is: releasing the env’s alone would be undone at the next report while two scope holds are still fresh. Turning the env on after a switch-off also releases every hold. Each is refused while a record there is disputed. A release is remembered: the hold rules then count only reports made after it, so the hour’s earlier reports can’t set the hold again (the dry run says how many it sets aside).', commands: ["corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:release <scope id> --reason \"<why>\" --remote", "corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:release <scope id> --reason \"<why>\" --remote --yes", "corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:release '*' --reason \"<why>\" --remote", "corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:release '*' --reason \"<why>\" --remote --yes", "corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:on --reason \"<why>\" --remote", "corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:on --reason \"<why>\" --remote --yes"] },
  ],
  verify: ['`instant-signin:status` shows no held reports (or only those you mean to keep), the switch as you mean it, no disputed record, and no new `fingerprint_withdrawals_held` row in the next hours.'],
  followUps: ['Record the cause and which way the records were resolved in the decision log. If one person reported on purpose, consider blocking their accounts and note what it cost them.'],
  refs: ['docs/operations.md#instant-sign-in-hot-db-migration-0040-d982', 'docs/instant-signin-spec.md', 'D982', 'D986'],
  related: ['fingerprint-mismatch', 'instant-signin-stop-sending', 'api-or-cloudflare-compromised'],
};

const lookupBudgetExhausted: Playbook = {
  id: 'lookup-budget-exhausted',
  title: 'Instant sign-in: an app or a person used up the lookup budget',
  kind: 'incident',
  severity: 'warning',
  status: 'live',
  summary:
    "A `lookup_budget_exhausted` security event: an app passed its lookups a minute (twice its sign-ins a minute), or a person passed 30 lookups an hour (a member wallet counts as its root). A session key asking more than 3 times is also refused, with a log line only. Past a budget the lookup answers `known: false`: sign-in goes on as before, only without the early display.",
  signals: [
    "A `lookup_budget_exhausted` row in the admin's security events: `budget` and the hour. For `app`, the app and the scope, one per app and clock hour. For `identity`, no app or scope (one person may sign in through several), at most one per env and clock hour. A used-up `session_key` budget (one tab asking again) raises no alert: it is only in the Workers logs (`wallet_lookup`, code `lookup_budget_session_key`).",
  ],
  impact: [
    'People of that app sign in without the early display while it lasts. Nothing else.',
    'An app budget used up by real traffic means its sign-in limit is too low; an identity budget used up by one person is a script asking again and again (each lookup needs a fresh sign-in token, so it is the person’s own browser or someone who has their tokens).',
    'How urgent: today.',
  ],
  steps: [
    { title: 'Which budget', who: 'the Tech Lead', detail: '`app`: compare with the app’s sign-ins in the console; if real, raise its plan’s sign-ins a minute. `identity`: one person (a member and its root count as one); look at the Workers logs `wallet_lookup` lines (code `lookup_budget_identity`) for the app and the network addresses calling. No action is needed if it stops.' },
    { title: 'One person, or many?', who: 'the Tech Lead', detail: 'New, alike wallets from one network address: one person, who only slows their own sign-ins; nothing more to do. Many people of one app: the app.' },
    { title: 'If it looks like abuse', who: 'the Tech Lead', detail: 'Turn the app’s early addresses off first (its partner page stops getting them; every other app keeps them), and the whole env’s switch only if several apps are involved.', commands: ["corepack pnpm --filter @hana-id/scripts run admin <env> app:settings <app id> --early-addresses off --reason \"<why>\" --remote", "corepack pnpm --filter @hana-id/scripts run admin <env> app:settings <app id> --early-addresses off --reason \"<why>\" --remote --yes"] },
  ],
  verify: ['No new `lookup_budget_exhausted` row for the app in the next hours.'],
  followUps: ['If the budgets are too tight for real traffic, change them (`LOOKUP_*` in apps/api/src/fingerprints/lookup.ts) and note it in the decision log.'],
  refs: ['docs/operations.md#instant-sign-in-hot-db-migration-0040-d982', 'docs/instant-signin-spec.md', 'D982'],
  related: ['instant-signin-stop-sending'],
};

const earlyAddressesDiscarded: Playbook = {
  id: 'early-addresses-discarded',
  title: 'Instant sign-in: early addresses were sent to a page and then not confirmed',
  kind: 'incident',
  severity: 'warning',
  status: 'live',
  summary:
    "An `early_addresses_discarded` security event: a partner page was sent a wallet's early addresses, and the sign-in then ended some other way than with the key confirming them (a mismatch, a moved path, a failed key check, a timeout or another error). The page was told to discard them. A row with `offeredForCopy: true` is from before quiet sign-in (D1009): until then Journear's own sign-in card could offer a wallet's whole address for copying before the key (D997). The card no longer shows any address, so a current vault never sends such a row; one can still come from a browser tab that was opened before that release.",
  signals: [
    "An `early_addresses_discarded` row in the admin's security events: the app, the scope, the chains, `sentToPage: true` and `reason` (`mismatch`, `path_moved`, `pairing_failed`, `identity_unchecked`, `timeout` or `other`), and the wallet's Support ID. At most one per wallet, reason and day; past 20 an hour for one app, one `burst` row for that app and hour instead. `mismatch` and `path_moved` rows have 20 an hour of their own per app, so a burst of the other reasons never hides one; past that, a `burst` row of their own (its `reason` is `mismatch` or `path_moved`). A closed tab (`page_closed`) never makes a row alone: only past 20 in an hour for one app, one `burst` row with that reason (many people leaving mid sign-in, worth a look at the app). Only chains the vault's lookup had answered `confirmed` (the only ones ever sent to a page) are taken.",
    "A row with `sentToPage: false` and `offeredForCopy: true` (D997, removed by D1009): only from a tab still running a vault from before quiet sign-in. The same reasons and limits. It says a copy was OFFERED in that old card, never that one was made. The API still accepts these so that such a tab's report is not lost.",
  ],
  impact: [
    '`mismatch` or `path_moved`: the addresses the page had may have been wrong. A partner that follows the rules only showed them as not yet confirmed and has dropped them; a partner that acted on them early may have used a wrong address.',
    'Timeouts and errors: usually a slow network; the addresses were most likely right, but were never confirmed.',
    'A `burst` row: many at once, most likely a faulty release or an outage. A `burst` row whose `reason` is `mismatch` or `path_moved`: more than 20 wallets of one app in an hour were sent an address their key did not confirm; treat it as the mismatch playbook’s many-wallets case.',
    'With `offeredForCopy` (an old tab only): the person may have a whole address on their clipboard that the key never confirmed. The old card said, in plain words, not to use an address copied just now, and a current vault still shows that notice once if the warning was left owed (for one release). Money is at risk only if they paste it somewhere as a deposit address anyway.',
    'How urgent: now for `mismatch` and `path_moved`; today otherwise.',
  ],
  steps: [
    { title: 'A row with `offeredForCopy`', who: 'the Tech Lead', detail: 'It comes from a tab opened before quiet sign-in was released (the card offers no copy any more, D1009). For `mismatch` and `path_moved` follow the next two steps as for a page’s row (the record was wrong, or the wallet changed). There is no partner to tell: the page was sent nothing. If the wallet’s owner writes in (the row has the Support ID), tell them not to use any address copied during that sign-in and to copy it again from the app after signing in. Nothing needs switching off: reloading the page loads the current vault.' },
    { title: 'Mismatch or moved path', who: 'the Tech Lead', detail: 'Follow the playbook `fingerprint-mismatch` for the same wallet (a `fingerprint_mismatch` row usually comes with it). A moved path with no mismatch means the identity’s links changed during the sign-in, or two providers disagreed: check the identity on chain.' },
    { title: 'A mismatch with no `fingerprint_mismatch` row', who: 'the Tech Lead', detail: 'The vault’s own withdrawal report was lost (a closed tab, a network failure), so the record the person’s key disagreed with may still be in service. Use `instant-signin:check-record` with the row’s Support ID and the chain only to read the record’s state and that both providers agree. It will most likely print `matches`: that is expected here and is NOT a reason to stop. The record was written the same way in Journear’s database and on NEAR; what disagreed is the person’s key, which the check can’t see. Do not use the `fingerprint-record-unverified` reading of the outcomes for this. If the chain named in the `mismatch` discard is still `on_chain` or `confirmed`, replay the withdrawal as the lost report would have done: a dry run first, then with `--yes` (one audit line). It costs only that wallet its early display for that chain. Already `withdrawn` (or gone): nothing to do.', commands: [
      "corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:check-record <HANA-XXXX-XXXX> --chain <chain> --remote",
      "corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:replay <scope id> --support-id <HANA-XXXX-XXXX> --chain <chain> --reason \"<why>\" --remote",
      "corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:replay <scope id> --support-id <HANA-XXXX-XXXX> --chain <chain> --reason \"<why>\" --remote --yes",
    ] },
    { title: 'Tell the partner', who: 'the Tech Lead', detail: 'For a row with `sentToPage: true` only. Send the app’s contact the time, the chains and the reason, and ask them to confirm their page dropped the addresses.' },
    { title: 'A burst', who: 'the Tech Lead', detail: 'Turn the app’s early addresses off (or the env’s switch), find the release or outage, then turn them on again.', commands: ["corepack pnpm --filter @hana-id/scripts run admin <env> app:settings <app id> --early-addresses off --reason \"<why>\" --remote", "corepack pnpm --filter @hana-id/scripts run admin <env> app:settings <app id> --early-addresses off --reason \"<why>\" --remote --yes"] },
  ],
  verify: ['No further rows from the app after the cause is fixed.'],
  followUps: ['Note repeated causes in the decision log.'],
  refs: ['docs/operations.md#instant-sign-in-hot-db-migration-0040-d982', 'docs/instant-signin-spec.md', 'D982', 'D997', 'D1009'],
  related: ['fingerprint-mismatch', 'instant-signin-stop-sending'],
};

const fingerprintRecordUnverified: Playbook = {
  id: 'fingerprint-record-unverified',
  title: 'Instant sign-in: a wallet record Journear served doesn’t match the one on chain',
  kind: 'incident',
  severity: 'warning',
  status: 'live',
  summary:
    "A `fingerprint_record_unverified` security event: in a sign-in's early check, both NEAR providers agreed on a wallet's record for a chain, and the vault said the record the API served for it (its address and salt) didn't match. It is the vault's claim, not proof: check one before acting. Nothing wrong was shown: that chain simply got no early display, and the sign-in itself is unchanged.",
  signals: [
    "A `fingerprint_record_unverified` row in the admin's security events: the app, the scope, the chain and the wallet's Support ID. One per wallet, chain and served record (a record changed since, or a raised generation, alerts again); past 20 new ones an hour for one app, one `burst` row for that app and hour instead, and each folded report leaves a `fingerprint_unverified_trail` line in the API Worker's logs with its Support ID and chain. Only chains a lookup by that sign-in actually served, in the 10 minutes before, are taken; nothing is written while the environment's switch is off.",
    'Any signed-in person can make a report about their own wallet, and a linked member about their account root’s wallet: a few rows can be made on purpose. Many from many wallets at once are not.',
  ],
  impact: [
    'One row: that wallet and chain get no early display until the record is put right or the generation is raised. Nothing else.',
    'Several rows that check out (the row really differs from the chain): the API’s records were changed by something; other things in its database may be too.',
    'How urgent: today for one row; now if the first checks show real differences.',
  ],
  steps: [
    { title: 'Check one first', who: 'the Tech Lead', detail: 'Run the read-only check with the alert’s Support ID and always with its `--chain`. It reads the wallet’s record, reads its entry on both NEAR providers, recomputes it, and prints only the record’s state and the outcome (never a salt, an entry or an address). A real difference is ONLY `differs` or `no entry on chain` on a record whose printed state is `on_chain` or `confirmed` (the check marks it “a real difference”); on any other state (pending, refused, disputed, withdrawn) a difference is expected and is not an incident.', commands: ['corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:check-record <HANA-XXXX-XXXX> --chain <chain> --remote'] },
    { title: 'What each outcome means', who: 'the Tech Lead', detail: '`matches`: the report was wrong (an old or faulty vault build, or someone reporting on purpose); note it, change nothing. `differs` on an `on_chain` or `confirmed` record: a real difference, go on. `no entry on chain` on an `on_chain` or `confirmed` record: first make sure the command ran against the right env (`<env>`, `--remote`) and its manifest’s providers; if so, a restore from another env or a wrong backup put the row there: a real difference, go on. `generation differs`: the contract and the API are at different generations, a release mismatch, not a record problem: do not switch off for it; raise it with engineering. `providers disagree`: a provider problem, not the record: check again later, and follow `near-rpc-outage` if it lasts.' },
    { title: 'Only on a real difference: stop', who: 'the Tech Lead', detail: 'Switch the environment off only when the check found a real difference (never on reports alone, nor on `generation differs` or `providers disagree`: a few accounts could otherwise make staff switch the feature off for everyone). Then stop sending (playbook `instant-signin-stop-sending`).', commands: ["corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:off --reason \"<why>\" --remote", "corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:off --reason \"<why>\" --remote --yes"] },
    { title: 'Find the cause', who: 'the Tech Lead', detail: 'The real causes: (1) a release that changed how an entry or a canonical address is computed (the shared vectors would show it: packages/core/test/wallet-fingerprint.test.ts against the deployed builds); (2) a restore of the API’s D1 from another environment or a wrong backup (playbook `instant-signin-after-restore` for the replay); (3) a hand edit past the triggers: check they still exist (`SELECT name FROM sqlite_master WHERE type = \'trigger\' AND tbl_name = \'wallet_fingerprints\'`), and if they don’t, or nobody made the edit, follow `api-or-cloudflare-compromised`.' },
    { title: 'Not the salt key', who: 'the Tech Lead', detail: '`FINGERPRINT_SALT_KEY` cannot cause this alert: each salt is computed once, when the row is made, and stored; changing the key later changes no stored salt. Do not rotate it for this.' },
  ],
  verify: ['No new rows after the cause is fixed; sign-ins of those wallets show early again after their records are made right (or after a generation raise).'],
  followUps: ['Note the cause in the decision log.'],
  refs: ['docs/operations.md#instant-sign-in-hot-db-migration-0040-d982', 'docs/security.md', 'docs/instant-signin-spec.md', 'D982'],
  related: ['instant-signin-after-restore', 'api-or-cloudflare-compromised', 'instant-signin-stop-sending', 'near-rpc-outage'],
};

const passkeyRemovalDisputed: Playbook = {
  id: 'passkey-removal-disputed',
  title: 'Removing a passkey: a user says they did not ask for it',
  kind: 'incident',
  severity: 'warning',
  status: 'planned',
  summary:
    'A user says a passkey is being removed from their wallet, or was removed, and that they did not ask. Staff can read what the chain says and tell the user what to do; staff cannot stop, undo or hurry a removal, and must never say they can.',
  signals: [
    'A user writes in after the notice mail (“A passkey is being removed from your wallet on …”), after seeing the waiting removal when they signed in, or after a sign-in with the passkey was refused.',
    'A partner asks for a user of theirs (the SDK’s account object shows the removal).',
    'Many at once, through Journear: the env-wide burst alarm (`passkey_removal_burst`, playbook `passkey-removal-burst`) counts every request and cancel Journear relayed, and a cancel by another sign-in than the one that asked.',
    'Not built yet: nothing in Journear watches the chain for a removal asked straight at the contract with a Google sign-in, so no alert is raised for one (docs/mainnet-readiness.md row 4.30). For that one the user, the notice mail and the sign-in window are the only signals.',
  ],
  impact: [
    'While the removal waits (7 days by default; the env’s `retire_delay_ms`), nothing is lost: the passkey still opens the wallet, and the passkey or any active backup sign-in can stop it.',
    'Once it is in force, the passkey no longer opens the wallet and nobody can bring it back, staff included. The wallet is still opened by its backup sign-ins.',
    'If the user did not ask, someone else holds one of the wallet’s sign-ins (most often the mailbox or the Google account of a backup). That sign-in opens the wallet today, whatever happens to the removal: the money is at risk now, not in 7 days.',
    'How urgent: now. The wait is the user’s time to act, and the other sign-in can move money at any moment.',
  ],
  steps: [
    {
      title: 'Read what the chain says',
      who: 'the Tech Lead',
      detail:
        'Run the read-only command with the wallet’s scope and the passkey’s key id (the 64 hex characters in the wallet’s path, `<scope>#passkey#<key id>#<index>`; support lookup shows the path). It reads both NEAR providers and prints: no removal, or waiting until when and asked by which kind of sign-in (the passkey itself, a Google sign-in, an email sign-in), or in force since when and whether that is final. It sends nothing. If it says NOT CONFIRMED (the providers differ, or the env has one provider), run it again in a minute and give the user no dates until both agree.',
      commands: ['corepack pnpm --filter @hana-id/scripts run admin <env> passkey:removal:show --scope <scope id> --key <key id>'],
    },
    {
      title: 'Tell the user the dates, and never promise an undo',
      who: 'the Tech Lead',
      detail:
        'Give the user exactly what the command printed: when it was asked, by which kind of sign-in, and when it takes force (or since when it is in force). Say plainly that Journear staff cannot stop a removal, cannot undo one and cannot shorten or lengthen the wait: there is no such command, by design, because only the user opens their wallet. Do not ask for, or accept, a code, a passkey, a password or a recovery phrase.',
    },
    {
      title: 'While it waits: the user stops it',
      who: 'the user',
      detail:
        'Sign in to the app with the passkey. The waiting removal is shown before the wallet opens: choose “Keep this passkey”. That cancels it at once. Any active backup sign-in can do the same. Passport Home shows it too, with the same button. (The pages are not built yet in this env until passkey sign-in is switched on.)',
    },
    {
      title: 'Then remove the sign-in that asked, and secure it',
      who: 'the user',
      detail:
        'A removal the user did not ask for was asked with one of their own sign-ins, so someone else can use it. In the same window, remove the sign-in that asked (the command’s “asked by” line says which kind). Then change that mailbox’s or Google account’s password and sign its other devices out. Until that sign-in is removed it can ask again; each request is limited (3 an hour and 6 a day for one wallet through Journear) and each one mails the wallet’s other email sign-ins.',
    },
    {
      title: 'If someone else may hold a sign-in: move the money',
      who: 'the user',
      detail:
        'Say the line the product says: removing a passkey or a sign-in does not make the wallet safe. A sign-in that someone else holds, or held, may already have opened the wallet, and a session it opened can last up to 7 days. The safe step is to move the money to a new wallet made with sign-ins only the user holds.',
    },
    {
      title: 'If the removal keeps being stopped',
      who: 'the Tech Lead',
      detail:
        'A known limit (D1062). The user lost the passkey and holds one backup; someone else holds the wallet’s other backup and chooses “Keep this passkey” each time the user asks. A backup can’t remove another backup, and staff can’t either, so nothing inside this wallet ends it. The user still opens the wallet: tell them to move the money to a new wallet made with sign-ins only they hold.',
    },
    {
      title: 'If it is already in force',
      who: 'the Tech Lead',
      detail:
        'The passkey is gone from this wallet for good. The user signs in with a backup sign-in (the command lists the kinds the wallet has). If the user holds none of them, the wallet cannot be opened by them and Journear cannot open it either: say so, and do not suggest that waiting or a ticket will change it. If the backup that asked is not the user’s, the step above (move the money) can only be done by whoever holds a sign-in.',
    },
    {
      title: 'If many users report it at once',
      who: 'the Tech Lead',
      detail:
        'Many disputed removals in one app, a `passkey_removal_burst` security event, or the `passkey_removals_high` line in the API Worker’s logs (more than 20 requests an hour or 100 a day through one app) point at one taken-over mail provider or a fault in the app’s pages, not at single users: follow passkey-removal-burst. Stopping passkey relays for the app (playbook `passkey-verifier-mismatch`, “Stop the app by hand”) stops new removal requests made with the passkey’s own proof through that app; it never stops a cancel (the API does not apply the stop to cancels, so the passkey can still keep itself), and it does not stop a backup’s request. Lift the stop as soon as the cause is known.',
    },
  ],
  verify: ['The command shows “removal: none” (cancelled), and the sign-in that asked is no longer in the wallet’s list of backups.', 'Or, for one in force: the user has signed in with a backup and moved what they wanted to move.'],
  followUps: ['Note the case in the decision log without the user’s address, `sub` or key id.', 'A removal nobody was told about (a Google sign-in, asked straight at the contract) is the gap row 4.30 of docs/mainnet-readiness.md tracks: add the case to it.'],
  refs: ['docs/passkey-spec.md', 'docs/operations.md#removing-a-passkey-the-apis-part', 'docs/security.md', 'D1005', 'D1013', 'D1017', 'D1062'],
  related: ['passkey-verifier-mismatch'],
};

// D1060: the passkey removal burst alarm, phase 1 (the API's own count; apps/api/src/removal-alarm.ts, migration 0049).
const usageRollupStale: Playbook = {
  id: 'usage-rollup-stale',
  title: 'The usage report copy has not updated for 6 hours',
  kind: 'incident',
  severity: 'warning',
  status: 'live',
  summary:
    "A `usage_rollup_stale` security event: the API's hourly copy of each platform-made app's usage figures (sign-ins, wallet opens, users, failures) from the usage database into the hot database has not run well for 6 hours. A network's usage report reads that copy, so its figures stop moving. Billing is not affected: statements read the usage database itself.",
  signals: [
    "A `usage_rollup_stale` row in the admin's security events, emailed by the feed, with `lastOkAt` (the last good run, or null), `failingSince`, `hours` and `code` (the last failure's code, or `not_run` when no run failed: the hourly job isn't running at all).",
    'The API Worker’s log lines `usage_rollup_failed` once an hour, each with a `code`: `connection` or `pg_…` (the usage database refused or did not answer), `pg_42883` (the usage database lacks its migration 0014), `d1_unavailable` (the hot database), `bad_row` (a figure out of shape).',
  ],
  impact: [
    "The figures a network reads for its apps stay as they were at the last good run. Nothing is lost while the outage is shorter than 7 days: the first good run after it reads back to the last good run's days and months before it marks them final.",
    'After a longer outage, the days more than 7 days back stay open (not final) with the figures they had, or missing, until a person rebuilds them with the backfill command below.',
    'How urgent: within a day. Sign-ins, wallets and statements are not affected.',
  ],
  steps: [
    {
      title: 'Read the code',
      who: 'anyone',
      detail:
        "In Cloudflare's dashboard, the API Worker's logs, search for `usage_rollup_failed`. `connection` or a `pg_08…`/`pg_57…` code: the usage database is down or paused (see the `neon-compute-high` playbook, and System status's “Usage ledger (Neon)” tile). `pg_42883`: the usage database's migration 0014 is missing on this env. `d1_unavailable`: the hot database failed (Cloudflare status). `bad_row`: tell an engineer. `not_run` with no `usage_rollup_failed` lines: the hourly job isn't running; check that the API's cron trigger exists and that `usage_rollup` lines appear at minute 0 (an env without `USAGE_DB` never raises this).",
    },
    {
      title: 'Apply the missing usage migration',
      who: 'the Tech Lead',
      detail: 'Only for `pg_42883`. List, then apply, the usage ledger migrations of the env; the next hourly run succeeds by itself.',
      commands: ['corepack pnpm --filter @hana-id/scripts usage-migrate <env>', 'corepack pnpm --filter @hana-id/scripts usage-migrate <env> --yes'],
    },
    {
      title: 'Rebuild days that went final during the outage',
      who: 'the Tech Lead',
      detail:
        'Only after an outage of more than 7 days. The backfill rebuilds the rows from the usage database (it never changes a final row): run it on the env from the 1st of the month the outage began in (a month row is only rebuilt when the backfill covers the whole month). It reads the usage database as the admin role and writes the hot database; a dry run first.',
      commands: ['corepack pnpm --filter @hana-id/scripts run admin <env> usage:rollup --from <YYYY-MM-DD> --remote', 'corepack pnpm --filter @hana-id/scripts run admin <env> usage:rollup --from <YYYY-MM-DD> --remote --yes'],
    },
  ],
  verify: ['The next hourly run logs `usage_rollup` with `outcome: ok`, and no new `usage_rollup_stale` event follows.'],
  followUps: ['If the cause was the usage database, check its compute use for the month (the `neon-compute-high` playbook).'],
  related: ['neon-compute-high'],
  refs: ['docs/operations.md#per-app-usage-roll-up-hot-db-migration-0054-usage-ledger-0014-d1132', 'D1132'],
};

const oneWalletCheck: Playbook = {
  id: 'one-wallet-check',
  title: 'The check before a new wallet: no answers, left off, or a wallet it never saw',
  kind: 'incident',
  severity: 'critical',
  status: 'live',
  summary:
    "A `one_wallet` security event. Before a Google or email sign-in opens its first wallet in a scope, the API asks the email service whether the person's other sign-in already has one there. Without an answer the wallet is not opened. People who have a wallet sign in as before; adding another sign-in to it needs the check too.",
  signals: [
    "A `one_wallet` row in the admin's security events, emailed by the feed, with a `reason`: `unavailable` (10 or more new wallets in an hour got no answer), `no_answer` (20 or more, and over a tenth of those asked for, got no answer or had no address from Google), `off` (the check has been off for more than 2 hours; again every hour), `closing` (new wallets have been refused for more than 10 minutes, or 2 hours after a reset; again every hour), `unmarked_wallet` (a wallet opened while the check was on, but not through it, with the `scopes`). Counts and scopes only.",
    'The API Worker’s log lines `wallet_check_failed` (with a `code`), `one_wallet_import` and `one_wallet_job` with `outcome: error`. `POST /v1/login` lines carry `walletCheck`.',
    '`one-wallet:status` prints the switch, its last changes, and the counts of today and of 7 days.',
  ],
  impact: [
    '`unavailable`, `no_answer`: new people can’t open a wallet and see "try again". Everybody else signs in as before. Urgent: now, if a partner is live.',
    '`closing`: no new person gets in: a `one-wallet:on` stopped half-way, or nobody ran it after a reset. Urgent: now, if a partner is live. Turn it on again (below).',
    '`off`: a person can open a second wallet by signing in the other way. Two wallets opened meanwhile can’t be made one again. Urgent: today.',
    '`unmarked_wallet`: one person may have two wallets in the scope, or something opens wallets past the check. Urgent: today.',
  ],
  steps: [
    {
      title: 'Look at the switch and the counts',
      who: 'anyone',
      detail: 'Read-only. `refused:unavailable` rising: the email service. `refused:no_address` rising: people whose page didn’t ask Google for the address, usually a page left open from before a deploy. `refused:has_wallet` and `refused:in_use` are the check doing its work.',
      commands: ['corepack pnpm --filter @hana-id/scripts run admin <env> one-wallet:status --remote'],
    },
    {
      title: 'No answers: bring the email service back',
      who: 'the Tech Lead',
      detail:
        'In the API Worker’s logs, the `code` of `wallet_check_failed`: `no_issuer_binding` means the API was deployed without its binding to the email service (deploy the API again with `deploy:env`); any other code, the email service itself: its logs, its database, its last deploy (roll that back first). The check works again by itself, at the next sign-in.',
    },
    {
      title: 'Only in a long outage: turn the check off',
      who: 'the Tech Lead',
      detail:
        'Each time a decision of the Tech Lead’s, never a routine step: new people get in again, and somebody with two sign-ins can end up with two wallets for good. A dry run without `--yes`. Sign-ins that open a wallet meanwhile are listed, and given to the email service by the next `one-wallet:on`. In production it also asks for the environment’s name, in a terminal.',
      commands: ['corepack pnpm --filter @hana-id/scripts run admin <env> one-wallet:off --reason "<why>" --remote --yes'],
    },
    {
      title: 'Turn it on again',
      who: 'the Tech Lead',
      detail: 'As soon as the email service answers. It takes about a minute, in which new wallets are refused. It first copies the list with new wallets still open, which can take longer. If it stops half-way, run the same command again: once it has said `closing`, new wallets stay refused until it ends.',
      commands: ['corepack pnpm --filter @hana-id/scripts run admin <env> one-wallet:on --reason "<why>" --remote --yes'],
    },
    {
      title: 'A wallet the check never saw',
      who: 'the Tech Lead',
      detail:
        'First rule out the harmless cause: a person whose wallet is older than the directory, seen there for the first time now. Otherwise the wallet was opened past the API (a transaction straight to the contract), or by an API from before the check (a rollback). Was the API rolled back? Then `one-wallet:reset`, and `one-wallet:on` 70 minutes after the newer API is back. If neither explains it, tell an engineer, with the scope ids and the hour.',
      commands: [c.oneWalletReset],
    },
  ],
  verify: ['`one-wallet:status` says `on`, `new` goes up and `refused:unavailable` doesn’t. No new `one_wallet` event in the next hour.'],
  followUps: ['After an `off`: note how many sign-ins the next `one-wallet:on` copied. After a restore or a move of either database: `one-wallet:reset` before it and again right after, before anybody signs in (docs/operations.md “One wallet per person”).'],
  related: ['d1-data-loss'],
  refs: ['docs/operations.md#one-wallet-per-person', 'D1231'],
};

const passkeyRemovalBurst: Playbook = {
  id: 'passkey-removal-burst',
  title: 'Removing a passkey: many removals asked, or cancelled by another sign-in, across the environment',
  kind: 'incident',
  severity: 'critical',
  status: 'live',
  summary:
    "A `passkey_removal_burst` security event: across the whole environment, the removal requests Journear relayed, or the cancels by a different sign-in than the one that asked (disputed cancels), reached a level of the manifest's `removalAlarm` in a window. Many taken-over backups asking at once, or a partner's page or script gone wrong. Alert only: nothing was refused or paused, and nothing ever is automatically.",
  signals: [
    "A `passkey_removal_burst` row in the admin's security events, emailed by the feed to the security alias (no org: the count is the environment's): `counter` (`requests` or `disputed_cancels`), `level` (`warn` or `alarm`), `window` (`hour`, `day` or `week`, fixed UTC windows), `windowStart`, `threshold`, `count` (the sliding count that reached it: this window's plus the previous window's share not yet elapsed), and the counts now: `requests` (hour, day, week), `cancels` (hour, day), `disputedCancels` (day). One per counter, level and window at most. Counts only: no app, wallet or sign-in.",
    "`source: api_relay`: it counts only what Journear relayed. A removal sent straight to the contract (a Google token or the passkey's own proof, with the sender's own gas) is not in it; the contract counter that sees those is planned for the next contract upgrade (D1060).",
    'The API Worker’s log lines: `passkey_removal_burst` for each event written, `passkey_removals_high` naming the app past 20 requests an hour or 100 a day, `passkey_removal_cancels_high` for one wallet past 20 cancels an hour.',
    "Testnet levels: requests warn at 10 an hour or 30 a day, alarm at 30 an hour or 100 a day; disputed cancels warn at 3, alarm at 10 a day. Mainnet: requests warn at 5 an hour or 20 a day, alarm at 20 an hour, 50 a day or 150 a week; disputed cancels 2 and 5 (the manifest's `removalAlarm`; envs/README.md).",
  ],
  impact: [
    'The removals are waiting, not done: each can be cancelled by the passkey or by any active backup sign-in until it takes force (the env’s `retire_delay_ms`: 7 days by default, minutes on sandbox envs). Staff cannot stop, undo or hurry one, and must never say they can.',
    'A removal does not make a wallet safe or unsafe by itself: whoever holds the backup that asked can already open that wallet today. A wave of removals is a sign of many taken-over backups, urgent whatever the wait is.',
    'Disputed cancels rising: owners are fighting removals they did not ask for. That is the sharpest signal.',
    'How urgent: now for `level: alarm`; today for `level: warn`.',
  ],
  steps: [
    {
      title: 'Read the numbers',
      who: 'the Tech Lead',
      detail:
        'From the event: which counter, which window, and the requests, cancels and disputed cancels now. `counter: unavailable` means the alarm itself could not count (its `reason`): treat the alarm as off and read the logs below until it stops. From the API Worker’s logs for the same window: the `passkey_removals_high` lines say which app (or Passport Home) the requests came through, and `passkey_removal_cancels_high` names a wallet’s cancels past 20 an hour. One app or many? Requests with cancels close behind them, or requests nobody cancels?',
    },
    {
      title: 'Check it is not one person: the window’s alert is spent',
      who: 'the Tech Lead',
      detail:
        'The levels are env-wide and the per-app counts only write log lines, so one person can reach a level alone: one wallet’s own requests (up to 3 an hour and 6 a day through Journear) with its other sign-ins cancelling them (disputed cancels), or a handful of their own wallets. Then that window’s alert is spent: a real wave later in the same window sends no second email. So check the `passkey_removals_high` and `passkey_removal_cancels_high` lines and a few wallets (next step) first, and if it is one person or one test, keep reading the logs and the security events list by hand until the window ends (an hour, a UTC day or the week the event names).',
    },
    {
      title: 'Tell a cause apart',
      who: 'the Tech Lead',
      detail:
        'One app, asked by the passkey itself, no disputed cancels: that app’s page, a partner’s test or a migration: ask the partner. Many apps, asked by backups of one kind (email, or Google), disputed cancels rising: taken-over backups. Read a few wallets to see which kind of sign-in asked (the command below: scope and key id from support lookup). Never ask a user for a code, a passkey or a password.',
      commands: ['corepack pnpm --filter @hana-id/scripts run admin <env> passkey:removal:show --scope <scope id> --key <key id>'],
    },
    {
      title: 'One app at fault: stop its passkey requests',
      who: 'the Tech Lead',
      detail:
        'Stop passkey relays for that app (playbook `passkey-verifier-mismatch`, “Stop the app by hand”). It stops new removal requests made with the passkey’s own proof through that app, and its passkey sign-ins; it never stops a cancel (the API does not apply the stop to cancels), and it does not stop a backup’s request. Tell the partner, and lift the stop once the cause is fixed.',
    },
    {
      title: 'Email backups asking everywhere: treat it as an email key or mail provider compromise',
      who: 'the Tech Lead',
      detail: 'Many email backups asking across apps points at the email signing key or the mail provider: follow email-issuer-key-compromised, where the council removes the email key (that pause is part of that playbook, with its cost below).',
    },
    {
      title: 'A pause is the council’s call, never automatic, and it stops the owners too',
      who: 'council (2 of 3)',
      detail:
        'Nothing pauses on this alarm, by design (D1060). A pause stops `retire_root` and also every `cancel_retire_root`: while paused, owners cannot keep their passkey. The wait keeps running, and after the unpause each waiting removal waits at least the link wait again (`changes_unlock_floor_ms`), which may be the owners’ only window. Pause only when the cause is a key Journear can remove (the step above) or wallets are being emptied; never pause only to “freeze” removals asked with users’ own Google accounts: it stops the users too.',
    },
    {
      title: 'Tell users',
      who: 'the Tech Lead',
      detail:
        'For requests Journear relayed, the notice mails already went to the wallets’ other email sign-ins. For a confirmed wave, decide on a partner notice: sign in with the passkey and choose “Keep this passkey”, remove the sign-in that asked, and move the money if someone else may hold a sign-in (playbook `passkey-removal-disputed`, its steps 3 to 5).',
    },
    {
      title: 'A level wrong for real traffic',
      who: 'the Tech Lead',
      detail: 'Change the env’s `removalAlarm` in envs/<env>.json by a reviewed PR and redeploy the API (`pnpm deploy:env <env>`); never during an open incident. A bad value is read as the strict mainnet levels, never as off.',
    },
  ],
  verify: ['The next windows’ counts stay under the levels (no new `passkey_removal_burst` row).', 'Disputed cancels stop rising; `passkey:removal:show` on the wallets read shows “removal: none” where owners cancelled.'],
  followUps: [
    'Record the cause in the decision log, with counts only (no address, `sub` or key id).',
    'Mainnet needs the contract counter (layout v8, read by the watchdog) before this alarm is complete: it is planned for the next contract upgrade that happens anyway (D1060; docs/mainnet-readiness.md).',
  ],
  refs: ['docs/operations.md#removing-a-passkey-the-apis-part', 'docs/security.md', 'D1060'],
  related: ['passkey-removal-disputed', 'passkey-verifier-mismatch', 'email-issuer-key-compromised', 'contract-paused'],
};

const fingerprintWriteVolume: Playbook = {
  id: 'fingerprint-write-volume',
  title: 'Instant sign-in: many more wallet records written in an hour than usual',
  kind: 'incident',
  severity: 'warning',
  status: 'live',
  summary:
    "A `fingerprint_write_volume` security event: in one clock hour more wallet records went on chain through the API than both 200 and five times the hourly average of the 24 hours before. Usually a partner's launch (many first sign-ins); it can also be a script making sign-ins to write records.",
  signals: [
    "A `fingerprint_write_volume` row in the admin's security events: the hour (`windowStart`), `records`, `baselinePerHour` and `threshold`. One per hour at most, written by the API's hourly run, and only while the environment's switch is on. Records written to the contract directly (not through the API) are not counted.",
  ],
  impact: [
    'A launch: none. Writes cost the relayer a little gas each; check its balance.',
    'A script: each record needs a real sign-in, so it is real accounts signing in; the records themselves can only be right (the contract and the API check them).',
    'How urgent: today.',
  ],
  steps: [
    { title: 'Which apps', who: 'the Tech Lead', detail: 'Compare with the apps’ sign-ins in the console for the same hour, and the Workers logs `fingerprint_write` lines for the hour.' },
    { title: 'A launch', who: 'the Tech Lead', detail: 'Nothing to do; check the relayer’s balance (`near-relay-balance-low`).' },
    { title: 'Not a launch', who: 'the Tech Lead', detail: 'Switch the environment off while you look: only the environment’s switch stops the writes (an app’s early addresses setting only decides what its page is sent; its sign-ins still write records).', commands: ["corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:off --reason \"<why>\" --remote", "corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:off --reason \"<why>\" --remote --yes"] },
  ],
  verify: ['The next hours are back to the usual count.'],
  followUps: ['If launches trip it often, change `RECORD_SPIKE_MIN` or `RECORD_SPIKE_FACTOR` (apps/api/src/fingerprints/volume.ts) and note it in the decision log.'],
  refs: ['docs/operations.md#instant-sign-in-hot-db-migration-0040-d982', 'docs/instant-signin-spec.md', 'D982'],
  related: ['instant-signin-stop-sending', 'near-relay-balance-low'],
};

const instantSigninStopSending: Playbook = {
  id: 'instant-signin-stop-sending',
  title: 'Instant sign-in: stop sending addresses',
  kind: 'incident',
  severity: 'critical',
  status: 'live',
  summary:
    'Stop instant sign-in quickly, in three layers: an app’s early addresses (that app’s partner page gets none), the env’s switch (no lookup answers anywhere; nothing is shown early), and the records (no record counts as confirmed any more, so even a stale vault sends nothing to a page).',
  signals: [
    'Any instant sign-in alert that looks like more than one wallet, a release that shows wrong addresses early, or a decision to pause the feature.',
  ],
  impact: [
    'Sign-in goes on exactly as before, a few seconds slower to show addresses. No wallet, key or address changes.',
    'The records step means every record has to be confirmed again by a later sign-in before a partner page gets it early.',
  ],
  steps: [
    { title: 'One app', who: 'the Tech Lead', detail: 'Its partner page stops getting early addresses at the vault’s next read of the app (within about 10 seconds for open pages).', commands: ["corepack pnpm --filter @hana-id/scripts run admin <env> app:settings <app id> --early-addresses off --reason \"<why>\" --remote", "corepack pnpm --filter @hana-id/scripts run admin <env> app:settings <app id> --early-addresses off --reason \"<why>\" --remote --yes"] },
    { title: 'The whole env', who: 'the Tech Lead', detail: 'Every lookup then answers `known: false` at once; no record is written or confirmed. Withdrawals are still taken.', commands: ["corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:off --reason \"<why>\" --remote", "corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:off --reason \"<why>\" --remote --yes"] },
    { title: 'The records', who: 'the Tech Lead', detail: 'Move every confirmed record back to `on_chain` (and a disputed record’s kept state with it), so none is sent to a partner page until a later sign-in confirms it again. `\'*\'` for the whole env, or one scope id. A dry run first without `--yes`; one audit line.', commands: ["corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:stop-sending \'*\' --reason \"<why>\" --remote", "corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:stop-sending \'*\' --reason \"<why>\" --remote --yes"] },
  ],
  verify: ['`instant-signin:status` shows the switch off and no `confirmed` record; the app’s GET /v1/app read by the vault has no `earlyAddresses`.'],
  followUps: ['Turn it on again only with the cause fixed: `instant-signin:on` (it refuses with a disputed record or a contract without the views).'],
  refs: ['docs/operations.md#instant-sign-in-hot-db-migration-0040-d982', 'docs/instant-signin-spec.md', 'D982'],
  related: ['fingerprint-withdrawals-held', 'fingerprint-mismatch'],
};

const instantSigninAfterRestore: Playbook = {
  id: 'instant-signin-after-restore',
  title: 'Instant sign-in: after a restore of the API’s database',
  kind: 'incident',
  severity: 'critical',
  status: 'live',
  summary:
    'A restore of the API’s D1 (Time Travel or a backup) brings back records as they were then: a record withdrawn or disputed since is in service again, a record confirmed since is back to `on_chain`, held reports are gone, and the env’s switch is as it was. Before turning instant sign-in on again, stop sending, then replay every withdrawal and dispute made since the restore point from the trail in the Workers logs (outside the restored database).',
  signals: [
    'Any restore of the API’s D1 ("Restoring a D1 database (Time Travel)") in an env where instant sign-in has ever been on.',
  ],
  impact: [
    'Until the replay, a wallet whose wrong record had been withdrawn or disputed would get that record shown early again (the next sign-in would find the mismatch and report it again).',
    'A record restored as `confirmed` would be sent to a partner page: the stop-sending step moves every confirmed record back to `on_chain` first.',
  ],
  steps: [
    { title: 'Switch it off before the restore, and again right after', who: 'the Tech Lead', detail: 'Before: so no record is written, confirmed or shown while the database changes under the API. Right after: the restored switch is as it was at the restore point, and may be on.', commands: ["corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:off --reason \"<why>\" --remote", "corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:off --reason \"<why>\" --remote --yes"] },
    { title: 'Stop sending', who: 'the Tech Lead', detail: 'Every confirmed record back to `on_chain`, so nothing restored is sent to a page until a later sign-in confirms it again.', commands: ["corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:stop-sending \'*\' --reason \"restore\" --remote", "corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:stop-sending \'*\' --reason \"restore\" --remote --yes"] },
    { title: 'Replay each report since the restore point', who: 'the Tech Lead', detail: 'In the Workers logs of the API Worker, list the `fingerprint_withdrawal_trail` lines since the restore point (each names the scope, the Support ID, the chain and `withdrawn` or `disputed`; never an address), including those made while a scope’s reports were held. Replay each: the record is withdrawn again (deleted if it was never on chain); one audit line each. A disputed one judged wrong (a faulty release) needs no replay. The trail reaches back only as far as the API Worker’s Workers Logs keep lines: the repo sets no retention of its own, so it is the Cloudflare plan’s (see the account’s plan and the API Worker’s Logs view, Workers & Pages → the API Worker → Logs).', commands: ["corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:replay <scope id> --support-id <HANA-XXXX-XXXX> --chain <chain> --reason \"restore replay\" --remote", "corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:replay <scope id> --support-id <HANA-XXXX-XXXX> --chain <chain> --reason \"restore replay\" --remote --yes"] },
    { title: 'If the trail is incomplete', who: 'the Tech Lead', detail: 'A `fingerprint_withdrawal_trail_capped` line (more than 200 in a scope in an hour), or a restore point older than the Workers Logs retention: the records of that scope (or, past the retention, of the whole env) can’t all be replayed. Keep the switch off until a new generation (docs/operations.md "Instant sign-in: raising the generation"), or until every wallet of that scope has signed in again with the early display off.' },
    { title: 'Turn it on again', who: 'the Tech Lead', detail: 'Once every report is replayed.', commands: ["corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:on --reason \"<why>\" --remote", "corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:on --reason \"<why>\" --remote --yes"] },
  ],
  verify: ['Every wallet and chain named in a `fingerprint_withdrawal_trail` line since the restore point reads `withdrawn` (or has no row), and `instant-signin:status` shows no `confirmed` record before the switch goes on.'],
  followUps: ['Note the restore and the replay in the decision log.'],
  refs: ['docs/operations.md#instant-sign-in-hot-db-migration-0040-d982', 'docs/operations.md#restoring-a-d1-database-time-travel', 'docs/operations.md#instant-sign-in-raising-the-generation-d982', 'D982', 'D986'],
  related: ['fingerprint-mismatch', 'fingerprint-withdrawals-held', 'instant-signin-stop-sending'],
};

const fingerprintSaltKeyLeaked: Playbook = {
  id: 'fingerprint-salt-key-leaked',
  title: 'Instant sign-in: the salt key leaked',
  kind: 'incident',
  severity: 'critical',
  status: 'live',
  summary:
    "`FINGERPRINT_SALT_KEY` (the API secret every fingerprint salt is worked out from) was exposed. With it and the public wallet paths, anyone can check a guessed address against the entries on NEAR: a proof, for good, that an address belongs to a person's wallet. It can't move funds or sign anything.",
  signals: [
    'The key file `.secrets/<env>/fingerprint-salt-key` or the Worker secret seen where it shouldn’t be (a log, a paste, a lost laptop), or the API or Cloudflare account compromised.',
  ],
  impact: [
    'Privacy: whoever has it can tie addresses they already know or guess to Journear wallets, and prove it. No key, no funds and no signing are at risk.',
    'What is on chain stays: every entry written with the leaked key can be tested with it for good, whatever is done now. Replacing the key at once protects every record made afterwards. Each record keeps its own salt in D1, so the records already made keep working unchanged.',
    'A record rebuilt later (after a loss of the API’s D1) gets a salt from the new key, no longer matches its entry on chain and ends `refused`: that wallet loses its early display until a new generation.',
    'How urgent: now.',
  ],
  steps: [
    { title: 'Stop new records', who: 'the Tech Lead', detail: 'Turn the env’s switch off: no new record or salt is written or served.', commands: ["corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:off --reason \"<why>\" --remote", "corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:off --reason \"<why>\" --remote --yes"] },
    { title: 'Find out how it leaked', who: 'the Tech Lead', detail: 'If the API or the Cloudflare account was compromised, follow the playbook `api-or-cloudflare-compromised`: the salt key is one of many secrets then.' },
    { title: 'Replace the key now', who: 'the Tech Lead', detail: 'Keep the old file aside (0600, offline backup as before), make a new key and upload it. `env-secrets` refuses to replace a key the API already has unless `--replace-salt-key` is given; a dry run first. The new key is used only for records made afterwards. It also orphans the records of signed-out devices made so far and those of every sign-in live now (the impact above): accepted, there is nothing to run for it.', commands: [
      'mv .secrets/<env>/fingerprint-salt-key .secrets/<env>/fingerprint-salt-key.leaked-<yyyymmdd>',
      'umask 077 && openssl rand -base64 32 > .secrets/<env>/fingerprint-salt-key',
      'corepack pnpm --filter @hana-id/scripts run env-secrets <env> --worker api --secret FINGERPRINT_SALT_KEY',
      'corepack pnpm --filter @hana-id/scripts run env-secrets <env> --worker api --secret FINGERPRINT_SALT_KEY --yes --replace-salt-key',
    ] },
    { title: 'Decide on a new generation', who: 'the Tech Lead', detail: 'Records already made keep salts worked out from the leaked key. Raising the generation (docs/operations.md "Instant sign-in: raising the generation": a release of the contract and the API) gives every wallet a new record with a salt from the new key; the old entries stay on chain. Tell partners with their own Google client, who get salts (decision 6).' },
    { title: 'Turn it on again', who: 'the Tech Lead', detail: 'Once the new key is uploaded (and, if chosen, the new generation released). It checks that the API has a salt key.', commands: ["corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:on --reason \"<why>\" --remote", "corepack pnpm --filter @hana-id/scripts run admin <env> instant-signin:on --reason \"<why>\" --remote --yes"] },
  ],
  verify: ['`instant-signin:status` shows the salt key set; records made after the new key are written and confirmed as usual.'],
  followUps: ['Record the leak and the decision in the decision log.'],
  refs: ['docs/operations.md#instant-sign-in-hot-db-migration-0040-d982', 'docs/operations.md#instant-sign-in-raising-the-generation-d982', 'docs/security.md', 'D982'],
  related: ['api-or-cloudflare-compromised', 'instant-signin-stop-sending'],
};

export const INCIDENT_PLAYBOOKS: readonly Playbook[] = [
  homeBudgetHigh,
  nearRelayBudgetHigh,
  nearRelayBalanceLow,
  evmRelayPaused,
  evmRelayAutoResumed,
  evmRelayBalanceLow,
  evmRelayBudgetHigh,
  evmRelayReceiptOdd,
  evmBillingLate,
  evmRelaySlotTaken,
  nearBillingLate,
  neonComputeHigh,
  sharedWalletPolicy,
  sharedScopeUnmarked,
  linkLookupVolume,
  platformQuota,
  platformAuthFailures,
  homeAddressMismatch,
  passkeyFirstTimeHigh,
  passkeyVerifierMismatch,
  fingerprintMismatch,
  fingerprintConflict,
  fingerprintWithdrawalsHeld,
  lookupBudgetExhausted,
  earlyAddressesDiscarded,
  fingerprintRecordUnverified,
  passkeyRemovalDisputed,
  passkeyRemovalBurst,
  usageRollupStale,
  oneWalletCheck,
  fingerprintWriteVolume,
  instantSigninStopSending,
  instantSigninAfterRestore,
  fingerprintSaltKeyLeaked,
  updaterKeyStolen,
  relayerKeyStolen,
  vaultKekLeaked,
  apiCompromised,
  originCompromised,
  watchdogDown,
  watchdogCompromised,
  councilMemberKey,
  unexpectedOwnerAction,
  contractPaused,
  googleJwksOutage,
  googleEnforcesCoop,
  nearRpcOutage,
  mpcOutage,
  d1Loss,
  partnerClientCompromised,
  sharedClientCompromised,
  userKeyLeaked,
  emailIssuerKey,
  identitySigningKey,
  identityKmsSigner,
  evmRelayClosedSlotMined,
];
