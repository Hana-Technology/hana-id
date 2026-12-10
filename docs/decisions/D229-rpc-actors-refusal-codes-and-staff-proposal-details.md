### D229. RPC actors, refusal codes and staff proposal details
- Date 2026-11-02 · Status: confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code); built (`apps/api/src/rpc/`, `src/changes/`) · Source: spec §RPC, "Guarded
  changes", "Apps, scopes"
- Decision:
  - **Actors.** `ConsoleRpc` takes only `member` actors (`cancelChangeByLink` only `link`), and never `org_legacy`.
    `AdminRpc` takes `hana`; the methods the admin Worker's crons call also take `system`, and `ackNotice` takes
    `system` only (a staffer can't start a clock by hand). Any other actor is `forbidden`.
  - **Replays.** A request id used before answers `already_applied` only when the stored row is the same write (one of
    the method's ledger kinds, the same app, the same actor); otherwise `conflict`.
  - **The link cancel's read budget** (follow-up scan, `fix/c5-budgets`): after its per-IP limit, a link cancel takes
    one token of a global link-read budget sized to protect D1 (one plan read each: 50/s, burst 100), then reads the
    token. Nothing limits it after that: a cancel whose token verifies on a pending change always runs. This replaces
    the 1/s, burst 20 link bucket, which many addresses each within their limit could drain, refusing the token
    holder. Residual: denial needs a sustained 50 bogus reads a second from ≥ 600 IPv4 addresses or IPv6 /64s. A token
    that isn't canonical b64url of 32 bytes is `forbidden`, like a wrong one (it was `internal`). `actor_sub` is left
    NULL in C5: it holds only an API-verified step-up's sub (C6).
  - **Codes the spec doesn't name.** `conflict` for a staff proposal inside `appChangeDelayMs` of the scope's
    assignment (also `createApp` with origins on an existing scope, D206), a duplicate origin, the 20-origin cap,
    another pending change of the kind, or a value already in force. `env_mismatch` for `raw_sign_on` on a test app.
    `forbidden` for a cancel link that doesn't match (or a change not announced yet) and for expediting a staff
    proposal. `bad_request` for removing an origin the app doesn't have.
  - **Waivers at the ack.** A member proposal is a `no_session` candidate only with `proposer_sub` set (C6 sets it
    after verifying the step-up). Members get the same fail-closed signals as the CLI's waiver: `first_session_at`; an
    origin of the scope in force other than the same request's; a vault share, legacy usage row or identity count.
    C3 review M1 holds for every path built here. `createApp` marks the candidate only on a scope row it created.
    `addOrigins` and `proposeChange` never mark it. Hana proposals never get `loopback`. C4's replacement of the
    legacy `usage` check must change `changes/lifecycle.ts` `noSessionWaiver` as well as the CLI's.
  - **`deleteApp`** also cancels the app's pending changes and deletes its pending origin rows, so no notice goes out
    for a deleted app.
  - **`addOrigins`** counts every open `origin_add` (a parked one with no row included) for duplicates and the
    20-origin cap.
  - **App names** follow console-core `normaliseAppName`: NFC, trimmed, 1–64 code points, and
    `@hana-id/core` `isDisplaySafeLine`'s rule. It is copied, because the Worker can't typecheck core's root entry; a
    test compares the two on every code point.

