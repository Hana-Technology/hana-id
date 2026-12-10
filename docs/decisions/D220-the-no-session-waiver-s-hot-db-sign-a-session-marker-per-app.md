### D220. The `no_session` waiver's hot-DB sign: a session marker per app (migration 0009)
- Date 2026-11-02 · Status: confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code); built (`apps/api/migrations/0009_session_markers.sql`, `apps/api/src/apps.ts`
  `markSession`, `handlers.ts` `firstSession`, `scripts/lib/admin-sql.ts` `noSessionWaiver`) · Source: D205's forward
  obligation; build plan C4
- Decision: a new hot-DB table `session_markers (app_id PK → apps, first_at)`. When the gate saw no
  `first_session_at` on the scope, the API writes the scope's `first_session_at` beside the relay (as since C3) and,
  once that relay settled whatever its outcome, the app's marker (`INSERT … ON CONFLICT DO NOTHING`): two independent
  writes, so one lost write never leaves the waiver open, as the `usage` row did for a lost `first_session_at`. The
  waiver reads the marker in place of the legacy `usage` rows; nothing it decides reads Neon. The migration is
  numbered **0009** (the next free number): 0007 stays C4b's drop and 0008 the identity token's, so no merged doc
  renumbers; it reads no other table, so it applies the same before or after 0007. The existing `usage` rows are
  carried into markers by a one-off idempotent statement before 0007 (`docs/operations.md` "Usage capture" step 5).
  The same rule in C5's `AdminRpc.ackNotice` (`apps/api/src/changes/lifecycle.ts` `noSessionWaiver`, merged before C4)
  now reads `session_markers` too, with a test row of its own; nothing reads `usage`.
- Review fixes (2026-11-02): `HOT_DB_SCHEMA` is 9 and `app:changes:announce --remote` needs `hotDb` ≥ 9 (proposals
  still ≥ 6), so no announcement runs against an API that writes no markers; the one-off `usage` → markers statement
  runs after the C4 deploy (and again before 0007), since the API before it still wrote `usage` rows only.
- Why: the build plan asked for a hot-DB marker beside the relay; per app (not per scope) so its test rows match the
  old ones and a scope's apps each leave their own sign.
- Rejected: dropping the `usage` check and relying on `first_session_at` alone (one write, one point of failure);
  taking 0007 and renumbering C4b's drop to 0009 (a backfill inside the drop would be cleaner, but every merged doc
  and decision names 0007 as the drop).

