### D126. The watchdog's pause for an active forged key also deletes every updater key
- Date 2026-10-30 · Status: confirmed by the user, built · Source: conversation (sandbox-dev pause drill)
- Decision: when the watchdog pauses because a key Google doesn't publish is active, it then deletes every updater key
  in `updater_keys`, whoever proposed the key (the executed change record is gone, and only the updater or the owner
  can post keys). An updater key added while such a key is still active is deleted at the next run, so recovery runs
  in order: remove the key, raise the session floor, install a fresh updater key, unpause (`docs/operations.md`
  "Watchdog alerts"). The pending path is unchanged (cancel, and delete the updater keys when the updater proposed).
- Why: in the drill the pause left the proposing updater key installed. A stolen updater key could then fill the
  6-slot pending-change queue (blocking Google's real rotations) and post again after an unpause if the council forgot
  to rotate it. A needless deletion costs one council vote in a recovery that needs council votes anyway.
- Also decided: every incident scenario gets a step-by-step recovery guide in the admin portal's "Security &
  monitoring" view (D83), from one source that a test keeps complete for every watchdog alert kind. Built (branch
  `feat/recovery-playbooks`): the source is `packages/playbooks` (`@hana-id/playbooks`), rendered as
  `docs/playbooks.md` by `gen-docs` (a test fails when it is stale); `apps/watchdog/test/registry.test.ts` fails when
  an alert kind has no playbook; `GET /status` serves each kind's `playbook` id and every alert text names it; the
  portal's Playbooks page is specified in `docs/batch-c-spec.md` (batch C, not built). `admin owner:call` now also
  sends `set_sessions_valid_from_ms` (the `forged_active_key` recovery needs it; it was missing from
  `OWNER_METHODS`).
- 2026-12-07, the Tech Lead: the playbooks' actor "a founder" (`ACTORS` in `packages/playbooks/src/types.ts`) is now
  "the Tech Lead", in every step, the generated `docs/playbooks.md`, the admin portal's badges and the docs and staff
  text that named the operator who acts that way. Display text only: nothing stores or compares the value. "Founders"
  as the alert recipients and the council's key holders, and past entries, are unchanged.
- 2026-12-07, the Tech Lead: "founders" stays wherever it means the business-owner role (the alert recipients, the
  council's key holders). The review before deleting statements and rates past 7 years is a founder's, not the Tech
  Lead's: `operations.md` ("Deleting statements and rates past 7 years (by hand)") says "a founder" again, the one
  place PR 216 had changed for that review. No playbook has a step for that deletion, so `ACTORS` is unchanged.

