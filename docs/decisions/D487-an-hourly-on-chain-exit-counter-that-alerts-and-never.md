### D487. An hourly on-chain exit counter that alerts and never refuses; one event per session
- Date 2026-11-09 · Status: **decided by the user 2026-11-09** · Not built (batch H6) · Reads D468's "each use" as each
  session · Source: `docs/hana-home-h6-design.md` section 2
- Decision: `get_config` exposes an hourly exit total for the watchdog. It alerts and never refuses. The contract emits one
  event per exit session, carrying no `sub`.
- Options: (a) an on-chain counter; (b) partners' indexers only.
- Why (a): the watchdog reads views, not logs. It never refuses, as D200 reasoned, because a refusing cap could be burned
  to lock users out of their rescue route. One event per session, because later derives in it release the same key. No new
  RPC or cron (D380, D417).


Amends: D468
