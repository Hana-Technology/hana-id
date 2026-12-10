### D591. Row 7.4a: the Home keys are in `AdminRpc.relayerKeys`, the nonce check and the status page; one more call a day
- Date 2026-11-10 · Status: confirmed by the user 2026-11-10 · Built on `feat/hana-home-h11` (`apps/api/src/changes/admin.ts` `relayerKeys`, `apps/admin/src/ledger-cron.ts`, `status.ts` tile `home-pool`) · Closes D526
- Decision: `relayerKeys` lists the Home pool's public keys, tagged `home`. The daily nonce check reads each one (D323's rules unchanged), so a Home key whose nonce moved with no ledger row is `nonce_unexplained` and emailed. System status has a "Home pool keys" tile: the keys on chain and their lowest allowance against the watchdog's thresholds, a warning when the API holds a Home key the relayer account lacks, and "not measured" in an env with no Home key at all.
- Budget (D380): one `view_access_key` more at the 00:30 UTC run, so 3 instead of 2 with one key per pool, and never more than 3 in a run however many keys a pool has (D598). No new cron trigger (D417). In the measured worst case (every job due at once) the run still makes exactly 40 calls; the link-rate check, which needs two, waits for the next run 15 minutes later.
- With usage capture off (sandbox-dev): changed after the review, see D596. The check records baselines and raises no alert while the API says capture is off.


Amends: D526
Superseded by: `apps/admin/src/nonce-check.ts`: No alert while capture is off (D596) (was: D591: with capture off a Home derive shows as `nonce_unexplained` the next morning)
