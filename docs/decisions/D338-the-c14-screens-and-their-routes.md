### D338. The C14 screens and their routes
- Date 2026-11-04 · Status: decided while building, confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) · Built: `apps/admin/public/app.js`, `app.css` ·
  Source: spec "Security & monitoring: recovery playbooks" (`/security/playbooks`, `/security/playbooks/<id>`)
- Decision: three nav entries: Security & monitoring (`/security/monitoring`), Pending upgrades (`/security/upgrades`)
  and Playbooks (`/security/playbooks`, one page per id); C8's "Feed and notices" keeps `/security`. The monitoring
  page shows the findings, the watchdog (with the silence banner), its checks, the open alerts with acknowledge, the
  governance part (pause, pending key changes, pending upgrades and owner actions, updater keys against the signer's
  keys, watchdogs, the API cron), the alert history (25 a page, a severity filter, details and deliveries folded), the
  actions log with explorer links, seen kids, relayer funds, the email and identity pins, link stats, the alert-kind
  registry and the security events. Everything is text; external links only https. No auto-refresh: the page is read
  on load (a staff member reloads), so a countdown is as of that moment.
- Why: one place for staff, as D83 asks; reloads are cheap and keep the Worker's outbound calls per staff member low.

