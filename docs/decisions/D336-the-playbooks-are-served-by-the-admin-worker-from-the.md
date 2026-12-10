### D336. The playbooks are served by the admin Worker from the bundled package; the search runs there
- Date 2026-11-04 · Status: decided while building, confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) · Built: `apps/admin/src/playbooks.ts`,
  `public/app.js` · Source: spec "Security & monitoring: recovery playbooks" ("the admin SPA imports the package at
  build time"; search "client-side")
- Decision: the SPA has no build step (D278), so the Worker bundles `@hana-id/playbooks` and serves `GET
  /api/playbooks?q&kind&severity` and `GET /api/playbooks/:id` (behind Access like every route). The search (every
  word of `q` in the title, summary, signals or impact, case-insensitive; over every playbook, alerts included) runs in
  the Worker, where it is tested. Each playbook shows the spec's order (signals, impact, steps with `who` as a badge,
  detail, commands in copyable blocks, verbatim; verify, follow-ups, refs, related) under the "Before you start"
  notes. Refs link to the file on GitHub (`develop`; decision ids to `docs/decisions.md`). An alert links to the
  playbook id the watchdog serves for its kind when it names a package playbook, else `playbookForAlertKind`, else
  the visible "no playbook" error (also a finding).
- Why: nothing copied by hand, as the spec wants, without adding a build step to the SPA; a playbook edit ships with
  the next admin deploy.

