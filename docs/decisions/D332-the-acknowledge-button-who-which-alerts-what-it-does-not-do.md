### D332. The acknowledge button: who, which alerts, what it does not do
- Date 2026-11-04 · Status: decided while building, confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) · Built: `apps/admin/src/monitoring.ts` (`ackRoute`,
  `ackBy`, `alertView`), `public/app.js` · Source: governance-spec "Monitoring in the admin portal" ("acknowledge
  (posted to the watchdog's ack endpoint, recorded with the Access identity)"), D85
- Decision:
  - `by` is `<Access email> (access:<Access sub>)`, or `access:<sub>` alone when the email has a character the
    watchdog's `by` rule refuses; the request body can't set it. The watchdog's record (`acked_by`, `acked_via:
    portal`) is the record: nothing is written to Hana's `audit_log` (the watchdog is the party that must keep it),
    and the admin logs `watchdog_ack` with the alert id only.
  - The button shows only on an unacknowledged alert that is re-sent until acknowledged (critical). The route forwards
    any positive integer id and lets the watchdog answer (`404`, `409 already_acknowledged` keeping the first ack).
  - The confirmation and every alert row say it plainly: an ack stops only that alert's 15-minute re-sends. It never
    clears a condition (`open` stays as the watchdog has it, and the "not acknowledged" finding goes but the
    condition's own finding stays), never stops a first alert, never acts on chain.
  - Alert #11 on sandbox-dev (the expected `governance_change` of the updater-key rotation) is acknowledged this way
    once the view is deployed (`docs/operations.md` "Security & monitoring" step 5; `docs/mainnet-readiness.md` 5.9).
- Why: the identity must be the one Access verified; an ack button on a warning or info alert would stop nothing.

