### D772. The staff admin console on the design system
- Date 2026-11-12 · Status: asked for by the user (D765); the details decided while building, for the user to confirm · Built: `apps/admin/public/` (`index.html`, `app.css`, `app.js`, `fonts/`), `scripts/sync-brand.ts`, `apps/admin/src/` (staff-visible messages), `apps/watchdog/src/` (check titles); tests `test-spa/design.test.ts`, `status.test.ts`, `test/http.test.ts`
- Decision:
  - **Type:** page titles are IBM Plex Sans 24 px semibold and section titles 17 px, because the system's 44 px h1 is too large for a dense staff tool. Archivo appears only in the logo.
  - **Nav:** the left nav uses the dark ink surface with the white lockup and a "Staff admin" label.
  - Success messages are toasts, while anything to copy (a new key, a hash) stays on the page.
  - The security contacts form gets a save bar. An app's signing settings are setting rows, each change its own guarded action.
  - The council members are choice cards.
  - Lists use the pager, breadcrumbs and badges.
  - Stats strips on System status and the Email login and Account links dashboards, with a 7/14/31-day segmented control.
  - `sync-brand` drops the select chevron's `data:` line, and `app.css` draws it with gradients, so the stylesheet still loads only fonts.
  - Fixed while restyling: on Reports, several cells sat under the wrong header.
- Address impact: none.

