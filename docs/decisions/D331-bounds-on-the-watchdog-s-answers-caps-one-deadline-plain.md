### D331. Bounds on the watchdog's answers: caps, one deadline, plain text
- Date 2026-11-04 · Status: decided while building, confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) · Built: `apps/admin/src/watchdog.ts`
  (`WATCHDOG_LIMITS`, `watchdogTiming`), `src/plain.ts`, `src/monitoring.ts` · Source: build plan C14 ("size-cap and
  time out the watchdog responses, and render them as text only")
- Decision:
  - Caps per route, by `Content-Length` and while streaming: `/status` 1 MiB, `/alerts` 2 MiB (a critical alert left
    unacknowledged gathers three deliveries every 15 minutes: alert #11 has hundreds), `/actions` 512 KiB, an ack 64
    KiB. One 8 s deadline per call covers the headers and the body. The alert history asks for 25 a page, the actions
    50.
  - What comes back is reduced to plain data before the SPA sees it: C0/C1 controls and the bidi overrides become
    U+FFFD (a kid that displays reversed is a lie even as text), strings are cut at 2 000 characters, arrays at 500
    items, objects at 200 keys, depth at 8; only JSON's own types survive. Each alert keeps its last 20 deliveries and
    their total. A row without a positive integer id is dropped, never half-shown.
  - Failures are the admin's codes (`watchdog_unconfigured`, `_unauthorized`, `_timeout`, `_too_large`,
    `_bad_answer`, `_unavailable`), never the watchdog's text.
- Why: the watchdog runs on another account and is a party this Worker must survive; the SPA writes text only, and
  these bounds keep that text honest and the page usable.

