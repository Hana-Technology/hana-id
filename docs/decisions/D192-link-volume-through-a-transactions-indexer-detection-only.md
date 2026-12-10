### D192. Link volume through a transactions indexer, detection only, with provisional thresholds
- Date 2026-11-02 · Status: **superseded by D200** (2026-11-02): the indexer scan, `apps/watchdog/src/links.ts`, the
  never-applied migration `0002_link_events.sql`, `watchdog.linkVolume`, `link_events_unavailable` and
  `link_block_unscanned` are removed; the contract counts and caps links and the watchdog reads `get_link_stats()`.
  Kept below as history · Source: build of `docs/email-login-spec.md` "Watchdog" ("Link-volume check from
  `identity_link_*` events (warning above the threshold)"; the spec names no threshold or event source)
- Decision:
  - Events are receipt logs, which no JSON-RPC view lists, and a block scan is far beyond a Worker run's budget. The
    watchdog reads the signer's transactions from a NEAR transactions indexer (manifest `watchdog.linkVolume.indexerUrl`,
    FastNear's transactions API: `/status`, `/v0/account`, `/v0/transactions`) and keeps only `EVENT_JSON` logs of
    standard `hana-id` the signer emitted in receipts that didn't fail. At most 100 transactions per run, 60 blocks
    behind the indexer's head; events are stored 8 days in D1 with scope and provider only (no identity key).
  - New links = `identity_linked` + `identity_link_proposed`; warning `link_volume_high` above 20 per scope or 100 in
    all in the last hour (provisional, `watchdog.linkVolume.perScopePerHour` / `perHour`). The other link events are
    counted in `/status` only.
  - Nothing is scanned while no email issuer is on chain (no link is possible); the first scan after it appears starts
    at the chain's head. Warning `link_events_unavailable` when no indexer is configured while email is on chain, after
    3 failed reads, or when the scan is more than 1 h behind.
  - Detection only: the indexer can hide events (a missed warning) or invent some (a false warning), never make the
    watchdog act.
  - Hardening (review M1, M2, L2, L8 and the re-review): the check runs after the run is recorded and the lock
    released (a CPU kill there can't hold the lock and skip the next run's protections), guarded (a throw marks
    `links` `error`, resolves nothing, and leaves the run `degraded`); it is skipped in a run that took protective
    actions (subrequests). The indexer answers of one scan share a 1 MB budget (a testnet login with its MPC
    receipts is ~75 KB, so ~13 per run: a busy signer falls behind, which warns); each answer is also capped, receipt
    ids must be NEAR ids, at most 2 000 events per scan. The indexer's head is clamped to the RPC's final block, and
    events dated more than 5 min in the future are ignored and pruned. Pages hold 200 transactions; a block the scan
    can't read whole even with a fresh budget (≥ 200 of the signer's transactions, or over 1 MB) is counted as far as
    the budget goes and skipped, so the scan moves on, with a critical `link_block_unscanned:<height>` open for a week
    (holding the cursor instead would stop detection for good). The schema refuses an indexer host naming another
    network.
- Why: the spec wants link bursts (the visible trace of a compromised issuer using the real key at 1-of-1) to alert;
  an indexer is the only source of events within the free plan's limits, and nothing on chain depends on it.
- Rejected: a contract view counting links (a contract change, outside this batch); scanning blocks through the
  watchdog's RPC (hundreds of requests per run); the console spec's relative rule ("5× its 7-day median", batch 9) for
  now: absolute thresholds work from the first day.

