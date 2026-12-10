### D526. The Home pool is kept out of the usage ledger and the nonce check until H11; the watchdog goes in after the key
- Date 2026-11-09 · Status: confirmed by the user 2026-11-09 · Built on `feat/hana-home-h3` (`relayer-config.ts`, `apps/api/src/changes/admin.ts` unchanged, `apps/watchdog/src/relayer.ts`)
- Decision: `AdminRpc.relayerKeys` keeps listing the session and owner pools only, and `/v1/home/login` writes no usage event, so the daily nonce check and settlement don't see Home keys or relays until H11 adds the statement line. The watchdog does watch the pool (allowance thresholds, `relayer_pool_empty:home`); deploying it before the Home key exists would page, so it goes last.
- H11 must add the Home keys here when it adds the ledger rows. Readiness row 7.4a holds it before mainnet (H3's security review, L4).
- Done on `feat/hana-home-h11`, 2026-11-10 (D585, D590, D591; not merged).


Superseded by: `apps/api/src/changes/admin.ts`, `apps/api/src/usage/event.ts`: The Home pool's keys are listed and each derive that reaches the relay is a `home_login` event (D585, D591; built on `feat/hana-home-h11`) (was: D526: `AdminRpc.relayerKeys` lists the session and owner pools only, and `/v1/home/login` writes no usage event)
