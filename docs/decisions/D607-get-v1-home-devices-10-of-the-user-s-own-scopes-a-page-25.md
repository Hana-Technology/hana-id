### D607. `GET /v1/home/devices`: 10 of the user's own scopes a page, 25 devices and 25 tab consents a scope, D1 only
- Date 2026-11-10 · Status: built on `feat/hana-home-h9`; **confirmed by the user 2026-11-10** · Built: `apps/api/src/home/devices.ts`
- Decision: no parameter or `?cursor=` pages the directory's scopes for this identity, 10 at a time in scope order; `?scopeId=` reads one scope (an app's page, with the identity's own path when the directory has no row). Per scope: the live shares (newest first, 25, `more: true` past that), each with its active consent, the active consents of apps that keep no share (25), the shared addresses per app (25), and the names of the apps named. One D1 read for the roots and one D1 batch of four small statements per scope; no chain read. 30/min per IP and 60/min per Home key, as the app list (the spec's table).
- Why: the spec allows 50 a page; 10 keeps the batch at 40 statements, well inside 10 ms CPU and 50 subrequests (D417).
- Address impact: none.

