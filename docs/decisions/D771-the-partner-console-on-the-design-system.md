### D771. The partner console on the design system
- Date 2026-11-12 · Status: asked for by the user (D765); the details decided while building, for the user to confirm · Built: `apps/console/web/src/styles.css`, `ui.tsx` (`Lockup`, `ConfirmButton`), `toast.tsx`, `icons.tsx`, the pages, `messages.ts`, `apps/console/vite.config.ts`, `packages/console-core/src/reports.ts`, `origins.ts`; tests `web/test/design.test.tsx`, `scripts/test/brand.test.ts`
- Decision:
  - A write's success is a toast; errors stay as inline alerts.
  - **Setting rows and a save bar** on Login & sessions, Branding and Members' Workspace domain. Where a change needs step-up, Save reads "Review and confirm with Google" and opens `/actions/:id` as before.
  - Fields are checked on blur, then follow typing until the value is fixed. Optional fields are marked.
  - Choice cards for email sharing and the invite role; persistence stays a switch row.
  - A stats strip on the app overview and email deliverability. Usage gets none, because D373 says that page adds nothing up.
  - `ConfirmButton`'s second click is the danger button. The emailed cancel page's button is primary, because the page itself is the confirmation.
  - Labels: "Passport Home logins", and "Journear Passport usage statement {month}". Statements already issued keep their PDF's old words, while the screen shows the new ones (a gap D92 accepts, for the user to confirm).
- Address impact: none.

