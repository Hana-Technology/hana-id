### D344. The feed's first run starts each cursor at the current position, without emailing the history (amends D281)
- Date 2026-11-04 · Status: **confirmed by the user** ("yes" to starting the feed at the current position rather than
  emailing the whole history) · Built (branch `feat/batch-c-14`): `apps/admin/src/feed.ts` (`initialise`,
  `FEED_INIT_PAGE`, `FEED_INIT_PAGES`, `initKey`), `test/feed.test.ts` · Source: coordinator, 2026-11-04
- Decision: when a feed cursor (`feed.app_changes.seq`, `feed.audit_log.seq`) has no row in `ops.state`, the run reads
  the source to its end without sending anything (pages of 500, at most 10 a run) and stores the last seq as the
  cursor (0 for an empty source). From then on only rows after it are emailed, as D281 says. A history longer than one
  run's walk keeps its place in `<cursor key>.init` and goes on silently next run; the cursor itself is written only
  once the end is reached, so the feed never starts mid-history. The run logs `feed` with `code:
  cursor_initialised` / `cursor_initialising`.
- Reading of "each source", decided while building, to confirm: security events have no cursor in `ops.state` (their
  per-row `notified_at` is the API's), so unnotified ones are still emailed on the first run. Each is a security signal
  (drift, a cap, an allowance alert), and marking them notified unsent would hide them.
- Why: an admin deploy into an env with history would otherwise send every org's contacts (and the alias, for legacy
  rows) digests of changes made long before, which reads as new activity.
- Trade-off: a row written between the deploy and the first run (at most 5 minutes) is in the silent walk and isn't
  emailed; the audit view and CSV still have it.


Amends: D281
