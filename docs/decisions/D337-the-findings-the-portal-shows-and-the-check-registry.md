### D337. The findings the portal shows, and the check registry
- Date 2026-11-04 · Status: decided while building, confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) · Built: `apps/admin/src/monitoring.ts`
  (`findingsOf`), `src/monitoring-registry.ts` · Source: D83 (the view's list and the standing rule), `api.md` "What
  the portal derives from it", operations.md "Governance status for the admin portal"
- Decision:
  - Findings, critical first, each with its playbook where one answers it: the watchdog unreadable or silent for more
    than two intervals (`watchdog-down`); a check of the last run with `error` (warning) or `alert` (info); every
    unacknowledged critical alert by id; an alert kind or check the portal can't render; the heartbeat or a channel
    not configured or failing; the contract paused (`contract-paused`); a pending upgrade, owner transfer or withdrawal
    (critical), a delay decrease or console-audience addition (warning; `governance-change`); a pending Add Google's
    JWKS doesn't publish or has other material (`forged-key-change`), a pending Remove Google still publishes
    (`published-key-removal`), a due change nobody executed (`key-sync-stalled`); no watchdog on chain; a signer key
    that isn't an updater key or has the wrong permission (`updater-key-stolen`), a full-access key (info in a dev
    env, D86 Q9; critical elsewhere), an updater key missing from the account; the API cron's last run not `ok`, a
    proposal of ours cancelled.
  - `CHECK_VIEWS` gives every watchdog check id a title and the part of the view that shows it; a test compares it
    with the watchdog's `CHECK_IDS`, and another walks every `ALERT_KINDS` kind to its playbook. A check or kind the
    watchdog serves and the portal doesn't know is shown (`known: false`, "no playbook") and is a finding, so a newer
    watchdog is never silently half-rendered.
- Why: D83's standing rule, enforced by a test on each side.

