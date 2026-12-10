### D493. The watchdog pins the exit list and pages on the hourly counter; an unpinned client in force pauses
- Date 2026-11-09 · Status: decided while building, confirmed by the user 2026-11-09 · Built: `apps/watchdog/src/run.ts` `exitClients`,
  `apps/watchdog/src/pins.ts` `parseExitPins`, `packages/env/src/schema.ts` `watchdog.pinnedExitClients`,
  `exitAlertPerHour` · For D468, D487 · Reads the design's "critical diff, plus a pinned expected value" (section 2) and
  "a watchdog pin mismatch is then critical and triggers a pause" (section 4)
- Decision: the lists (`exit_clients`, `pending_exit_clients`) go in the watchdog's critical diff, as the design says, and
  the manifest pins the expected list (`watchdog.pinnedExitClients`; `EXIT_PINS`). A client on chain not in the pins is
  critical (`exit_client_unpinned`): pending, alert only (it isn't in force, and the council removes it free, D483); in
  force, the watchdog pauses (design section 4), as it does for an unpinned active issuer key. A pinned client on neither
  list is a warning (`exit_client_missing`), since it is true both before the client is proposed and after an emergency
  removal (D483). The counter isn't a diffable value, so it pages by threshold instead: `exit_window.current` or `previous`
  at or above `watchdog.exitAlertPerHour` (default 20, provisional; the contract never refuses) is critical
  `exit_volume_high`, and so are the two hours together at 1.5 times that level, rounded up (30 by default), when neither
  reached it alone (`exit_volume_high:combined:<hour>`, a burst split across the hour boundary: H6's security review,
  2026-11-09). Absent pins = nothing pinned (as `pinnedIssuerKeys.email`, D190): set them before `set_exit_clients`.
  Unreadable pins page `pins_invalid:exit` and never pause, but every client in force still raises
  `exit_client_unpinned:in_force` (title `not paused: EXIT_PINS is unreadable`), so an already open alert doesn't
  auto-resolve while the pins can't be read.
- Options: pause on any mismatch (a pending unpinned client would stop every login for a mistake the council can undo for
  free); no pause at all (an unpinned client in force reaches every scope).
- Rejected: diffing the counter (it changes on every exit by design; it would page each one).
- Known limits of the alarm (H6's security review, 2026-11-09; not changed in code): (a) it catches bursts, not a slow
  harvest paced under it: with the default level, 14 sessions an hour reach neither 20 in an hour nor 30 across two, over 300
  a day with no page. The `exit_session_opened` events are the record for anything slower. (b) Anyone with a Google account
  can move the counter by opening sessions on their own identity (one count per session, no per-identity limit, since a
  refusing cap could be burned to lock users out of the rescue, D487): that can page every hour or keep the windows high
  enough to mask a real burst, so neither a loud nor a quiet counter proves anything alone. The alert's playbook says to
  read the events before acting. **The level needs raising once real traffic is known** (20 is provisional).

