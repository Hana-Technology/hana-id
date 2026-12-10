### D733. Configuration: manifest `near.relay` beside `near.demoGuestbook`, the var NEAR_RELAY, testnet only, fail closed (proposed)
- Date 2026-11-11 · Status: as D730 · Built: `packages/env` `nearSchema`, `gen-wrangler` `NEAR_RELAY`, `relay-config.ts`
- Decision: `near: { demoGuestbook?, relay?: { account, receivers, maxGasTgas?, dailyBudgetNear?, perSenderPerDay?,
  perAppPerDay?, lowBalanceNear?, activationYocto? } }`; the relay account is its own (not the signer, relayer, owner,
  MPC, a watchdog or the guestbook), receivers never the signer, relayer or relay account. Absent, unreadable, without
  receivers or keys, or with `NETWORK` other than `testnet`: `503 relayer_unconfigured`. The request's `network` must be
  `testnet` (`mainnet` → `403 mainnet_not_allowed`), and the key object checks `NETWORK` again.
- Address impact: none.

