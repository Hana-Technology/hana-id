### D428. The mainnet demo: an exception to D39 for the Sodax demo, a per-transaction cap under $10, Base and Stellar only
- Date 2026-11-06 · Status: **decided by the user 2026-11-06** ("exception for the Sodax demo, also we should limit
  funds to <$10. warnings are good"; then "per-transaction cap only; balance above $10 warns, doesn't block"; then
  "the Sodax demo will swap between Base (8453, cheap gas) and Stellar pubnet only") · Built: `packages/core/src/
  mainnet-demo.ts`, `demo-config.ts`, `networks.ts`; `packages/web/src/vault/signing.ts`, `vault.ts`
  (`freshMainnetDemo`, `subjectOf`, `reportDemoSignature`), `client/ethereum.ts`, `auth/approve-page.ts`,
  `auth/demo-balance.ts`, `auth/pages.ts`; `apps/api/migrations/0013_mainnet_demo_events.sql`, `src/mainnet-demo.ts`,
  `src/mainnet-demo-setting.ts`, `src/handlers.ts` (`GET /v1/app` `mainnetDemo`), `src/changes/settings.ts`
  (`setMainnetDemo`), `src/pages/host.ts`; `scripts/lib/admin-settings.ts` (`--mainnet-demo`); `apps/admin`
  (the switch, the events table) · Amends D39
- Decision:
  1. **What it allows.** A `pk_test_` app whose `apps.mainnet_demo` Hana staff switched on may sign on Base (8453)
     and Stellar's public network, and no other mainnet (Sonic isn't needed: the user signs only on the spoke chain,
     Sodax's relayer runs the hub's call; `needsRelay` in `@sodax/sdk` 2.2.0). Everything else of D39 stays.
  2. **Only Hana staff, only in a dev testnet env.** `admin <env> app:settings <app> --mainnet-demo on|off` and the
     admin console's app page (`AdminRpc.setMainnetDemo`), both refused unless the manifest is a dev env (`isDevEnv`)
     on testnet and the app is a test app; a D1 trigger refuses it for a live scope. The API serves `mainnetDemo: true`
     only in such an env for a test scope; the vault honours it only when its own build is a dev testnet build. No
     partner method or control; partners don't see it (ConsoleRpc's view leaves it out), only its `app_changes` row.
  3. **A per-transaction cap, fail closed.** At most $9.99 per transaction, its maximum fee included, valued by a
     reviewed price table (D429); a request whose movements Hana can't value (an unknown call, token, operation or
     Soroban call; typed data; auth entries) is refused. No daily cap (the user: repeated swap tests are needed).
  4. **Warnings.** Every demo approval shows the red banner "Real funds, test custody: these funds may be lost", the
     value and the cap, and the wallet's balance; above $10: "This wallet holds about $N: keep test funds under $10 —
     move the rest out" (a warning, never a block); unreadable: "Balance unknown". A refusal is said to the page (4100
     with the reason) and in Hana's launcher.
  5. **Never auto-approved**, whatever policy the app has. Each signature is reported to the API (no key, signature
     or bytes) as a `mainnet_signature` event staff see.
- Why: Sodax has no testnet, and the partner demo needs real swaps; testnet MPC keys can be lost or stolen (D39's
  reason), so the exposure is bounded per transaction, said loudly, and confined to dev envs and staff.
- Rejected: a per-user daily cap kept in the vault (the user, 2026-11-06: repeated tests); allowing every mainnet;
  letting partners set it; trusting the partner's RPC for the balance.
- Amended 2026-12-08 by D974's second pass: the demo window's lines are shorter, every fact kept: "This test app uses
  real money with Journear's test keys, which can be reset or broken. Use small amounts only." (was "…with keys from
  Journear's test system…") and "This can move about $X with fees. Journear's limit is $9.99 each time." (was "…, fees
  included.").


Amends: D39
