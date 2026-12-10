### D418. Batch C's C16 (CLI completion and cleanup) waits until after the pilot
- Date 2026-11-06 · Status: **decided by the user** (in conversation, 2026-11-05; recorded 2026-11-06 when the
  readiness refresh found no entry) · Built: nothing · Number note: D418 was taken with D417 the highest on
  `origin/develop`
- Decision: C16 (`scope:register --owners-from-org`, `owner:relay`, the `app:*` retirement plan; docs/batch-c-build-plan.md)
  is built after the pilot; C17 (the sandbox-dev smoke) goes ahead without it, using the current CLI.
- Why: the pilot's partners are onboarded through the consoles (M4); the CLI keeps working as it is, and its cleanup
  is easier to scope once the pilot shows which commands staff still use.

