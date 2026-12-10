### D262. The SDK's vault load: an early `connected`, one frame retry, reasons for `vault_unavailable`
- Date 2026-11-03 · Status: confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) · Source: "Could not load the Hana vault" for several minutes after a round of
  deploys, with wallet extensions installed, later fine with them on
- Findings: the SDK gave the whole load 5 s from inserting the frame to `ready`, with no retry. `ready` waits for the
  vault page (page Worker → API Worker → 3 D1 reads), `/vault.js`, IndexedDB and, with a stored session, the
  `POST /v1/vault/unlock` round trip (measured 2.0–3.0 s on a normal cold-ish session, `docs/context.md`). Right after
  deploys every hop is cold (new isolates without the app cache, restarted limiter objects), and extensions that inject
  into every frame add to the frame's load, so 5 s is easily passed; then the failure is final. The vault itself waits
  on no chain read before `ready`, only that one API call. Not conclusive without that session's logs, but the margin
  explains "minutes after a deploy, then fine" without the extensions being the cause.
- Decision: the vault posts `connected` (no data) on the port as soon as it takes the hello, before storage and the
  unlock. The SDK gives each frame 5 s to answer (`connected`, or `ready` from an older vault), draining one task at
  the deadline so a queued answer still counts. A frame still loading gets 5 s more, then `frame_timeout`; a frame
  that loaded but didn't answer is removed and inserted again once (same name and `src`, the first port closed, its
  late events ignored); after `connected`, `ready` has 20 s. Any failure removes the frame and closes its port. `vault_unavailable` carries `data.reason` (`csp_frame_src` at once without a retry,
  `no_answer`, `frame_timeout`, `ready_timeout`, `frame_replaced`) and `data.attempts`, with a message for each. A
  misconfigured page (origin, key) now fails after about 10 s instead of 5 (`docs/integration.md` section 3). `frame-ancestors`, the hello's origin and ancestor checks and
  the one-hello rule are unchanged; a refused hello and the vault's error page still get no answer, so "blocked by
  the vault page" and "the vault refused" are one reason (`no_answer`) by design. Unlock timings gain `retry`.
- Rejected: the vault answering a refused hello with a reason (tells a framing page whether a key or origin is
  valid); retrying after `ready_timeout` (the vault is alive; a reload repeats the slow unlock); a longer single
  timeout (a missing vault would still fail as late, and a slow one still fail).


Superseded by: `docs/integration.md` section 3: A loaded frame has 1.5 s after its `load`; `no_answer` in about 3 s, its message and `data.origin` naming the page's origin (D427) (was: D262: each vault frame has 5 s from its insertion to answer, a loaded one included; a wrong origin fails `no_answer` after about 10 s with a generic message)
