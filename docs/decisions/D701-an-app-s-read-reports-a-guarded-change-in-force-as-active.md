### D701. An app's read reports a guarded change in force as `active`; the console never offers Cancel on it (proposed)
- Date 2026-11-11 · Status: **confirmed by the user 2026-11-11** · Built: `apps/api/src/changes/views.ts` (`changeView(r, now)`), `apps/api/src/changes/apps.ts`
  (`COUNTS`, `detailView`), `apps/console/web/src/pages/app/Changes.tsx` (`isWaiting`), `pages/Apps.tsx`
  (`nextEffectAt`, `useReloadAtNextEffect`), `pages/app/Overview.tsx`, `pages/app/Signing.tsx`
- Cause: a change is in force by the API's own predicate once `active_from <= now` (cas.ts `IN_FORCE`: the gate, the
  preflight, Cancel's refusal, removals), but its stored `status` stays `pending` until the hourly job (the API's cron
  run at :00, `guarded/cron.ts`) records it `active` and writes `<kind>.activated`. `getApp` and `listApps` answered the
  stored status, so for up to an hour a change already in force read as waiting: the console listed it with Cancel (which
  the API refuses, `not_pending` "already in force: remove it instead"), and the apps list counted it as waiting. Nothing
  was stuck: the next hourly run records it.
- Decision: `getApp` (ConsoleRpc and AdminRpc) answers a pending change whose `active_from` has passed as `active`
  (`changeView` with `now`), and `listApps`' `pendingChanges` counts only changes not yet in force (cas.ts `NOT_YET`).
  The stored row and the hourly job are unchanged (it still records the activation and the ledger row, so the Audit page
  shows `origin.activated` after the next :00 run). A write's answer (cancel, ack, expedite) still carries the stored
  status. The SPA judges "waiting" against the server's clock, not the reader's: the console's app read answers `now`,
  the SPA keeps the offset to its own clock and judges `isWaiting` (pending and not announced, or announced with its
  time ahead), the timeline's steps and the re-read timer by it, so a laptop running fast never hides a Cancel the
  server would still accept, and a page read before the time never shows a change in force as waiting. While the page
  is open, one timer to the next effective time (plus 1 s) re-reads the app once; the answer sets the next timer, if
  any. Of two `policy_set` changes in force before the hourly job (after a waiver or an expedite), the read shows only
  the latest by `active_from` as `active` and the older as `ended`, as the job will record.
- Rejected: running the guarded job every 15 minutes (shortens the window, doesn't close it); polling the app page.

