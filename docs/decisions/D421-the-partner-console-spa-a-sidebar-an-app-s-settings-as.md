### D421. The partner console SPA: a sidebar, an app's settings as sections, plain-language errors, no control that can't work
- Date 2026-11-06 · Status: asked for by the user ("the best possible UI/UX … straightforward, least confusing"),
  design choices decided while building, **confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code)** (screenshots for review) · Built on `feat/console-ux-redesign`
  (`apps/console/web/src`, `apps/console/preview`, `apps/console/README.md`) · Number note: D421 (taken as D420 on its branch; renumbered at merge, the admin redesign holding D420) was taken with D419
  the highest on `origin/develop`; the admin console's redesign runs in parallel and may take the same number, so the
  later merge renumbers
- Decision: (1) A sidebar frame (the org, a switcher with several, Apps, Members, Users, Usage, Statements, Pending
  upgrades, Audit, sign out), the information architecture of Privy's and Dynamic's dashboards in Hana's words. (2) An
  app's page is a header (name, Live/Test, status, the copyable App ID and newest publishable key) over sections as
  nested routes (`/orgs/:org/apps/:app` stays the overview; `/origins`, `/keys`, `/sessions`, `/signing`, `/branding`,
  `/suspend`); the overview has the changes waiting, a getting-started checklist (the partner guide's steps, ticking
  what the console sees) and a settings summary. (3) Every API error in plain words for its code with what to do
  (`web/src/messages.ts`), the server's detail when it adds something, the code and HTTP status small. (4) Where the
  console would refuse (a viewer, a frozen org, 5 active keys, the last owner, a disabled member, 10 open invites,
  session values out of range, a logo of the wrong type or size, a pending policy, raw signing on a test app), one line
  says why instead of the control. (5) Guarded changes show requested → announced → in effect with times and Cancel on
  the section they belong to; the fresh sign-in page says when the change takes effect, which Google account to
  choose, the 5 minutes, and goes back to the section it came from (one org). (6) In-page confirms say what the action
  does (Escape backs out). (7) Fragment tokens are read once even under React's development double effect (the
  invite and cancel pages lost the token in `vite` dev). (8) A dev-only preview (`apps/console/preview`: `vite serve`,
  127.0.0.1, fake answers per scenario, never built) for design review.
- Unchanged: every route and request body, CSRF, cookies and sessions, the step-up flows, the CSP and headers, the
  dependencies (no new package, font or CDN); nothing in browser storage (the source check stays: no UI prefs either).
- Why: the old SPA was one long page per app with raw codes as errors (`version_conflict`), controls that vanished or
  failed without a reason, and no first steps for a new org.
- Not done, recommended: the guide has no hosted URL, so the checklist names sections instead of linking; the
  statement notes carry decision numbers (console-core's `statementView`, the same text the PDF prints).

