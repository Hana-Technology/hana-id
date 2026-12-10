### D603. The opened wallet's secret is erased when the tab is frozen
- Date 2026-11-10 · Status: built on `feat/hana-home-h8`; **confirmed by the user 2026-11-10** · Built: `home-export.ts` (the `freeze` listener) · From H8's review (L3) · Amends D580
- Decision: a frozen background tab runs no timers, so the 5 minutes could pass with PRK still in memory. The page locks the wallet on the document's `freeze` event (as "Lock now"), besides the timer, the server-clock check and `pagehide`. A browser without the event falls back on the check made when the tab is shown again, before anything can be shown or copied.
- Option not built: lock after a short time hidden (it would also lock a user who switches to their wallet app to paste the key).

