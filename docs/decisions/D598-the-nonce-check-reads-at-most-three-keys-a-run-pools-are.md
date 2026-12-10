### D598. The nonce check reads at most three keys a run; pools are read one by one; a key belongs to one pool (review L1, L2, L6)
- Date 2026-11-10 · Status: confirmed by the user 2026-11-10 · Built on `feat/hana-home-h11` (`apps/admin/src/nonce-check.ts`, `ledger-cron.ts`, `apps/api/src/relayer-config.ts` `poolsSharingAKey`, `relayer-pool.ts`, `changes/admin.ts`) · Amends D323, D380's table and D591
- Decision:
  - The check is no longer one burst at 00:30 UTC. Its day starts at 00:30; each 15-minute run reads at most three keys not yet tried that day (`ops.state` `nonce_check.day`), and later runs finish the round. A key is tried once a day whatever the outcome. With one key per pool nothing changes (three reads at 00:30); with more keys the other jobs keep their calls. An unexplained key's email goes out in the run that read it.
  - `relayerKeys` reads each pool on its own: a secret that doesn't parse loses only that pool's keys (`unreadablePools`, logged by the admin every run as `relayer_pool_unreadable`), so a malformed `HOME_RELAYER_KEYS` can't stop the check and settlement for logins.
  - One key in two pools is refused: neither pool relays (`503 relayer_unconfigured`) or lists a key until the secrets are fixed. Settlement tells a Home derive from everything else by its key's pool (D590), so a shared key would make that ambiguous.
- Trade-off: with more than three keys the last ones are read up to an hour or so after 00:30 instead of at once.


Amends: D323
