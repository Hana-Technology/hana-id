### D370. Three tabs for any member: Usage, Statements, Pending upgrades; reads only, frozen orgs included
- Date 2026-11-04 · Status: decided while building, confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) · Built on `feat/console-reports-upgrades`
  (`apps/console/web/src/pages/{Usage,Statements,Upgrades}.tsx`, `App.tsx`, `Shell.tsx`) · Source: spec "Roles and
  permissions" ("View … usage, statements": owner and viewer), D86 Q11, D335, D356
- Decision: the org shell gets the tabs Usage (`/orgs/:org/usage`), Statements (`/orgs/:org/statements`, one statement
  at `/orgs/:org/statements/:month`) and Pending upgrades (`/orgs/:org/upgrades`), shown to every member (owner, viewer,
  a pending owner) of an active or a frozen org, as the server's routes allow (`role: 'viewer'`, `frozenOk: true`). The
  screens have no write control, so there is no owner gate and nothing for a freeze to hide; a frozen org shows them
  under the shell's frozen note. The tab doesn't fetch the pending-upgrades view to badge itself (each read costs 2 in
  the org's hot-DB budget, D335).
- Rejected: hiding statements from viewers (the spec gives viewers usage and statements); a pending-upgrades badge on
  every org page.

