### D1156. 4001 carries data.reason; the demo says Not signed: rejected or window closed.
- Date 2026-12-17 · Status: **accepted by the Tech Lead 2026-12-17, through hana-id-decisions (Q1 shortened A, Q2 A)** · Branch: `feat/4001-reason`
- **Decision.**
  1. **SDK 0.9.0 adds `data.reason` to 4001**: `rejected` (the user pressed Reject, or Don't allow), `window_closed`
     (the window closed or went away with the request on show, without an answer) or `timed_out` (the request reached
     its 5 minutes). Additive: the code, the message ("The user rejected the request") and every other field are as
     before; `userMessage` is the same sentence for every reason. Core `USER_REJECTED_REASONS`,
     `isUserRejectedReason`, `REJECT_REASON_SDK_MIN` (`0.9.0`); `@hana-id/web` exports `USER_REJECTED_REASONS` and
     the type `UserRejectedReason`.
  2. **Where it is decided.** The vault's approval queue (`approvals.ts`) ends a request with its own outcome:
     `rejected`, `window_closed`, `timed_out`, `unmatched` (an Approve or Allow whose digest didn't match) or
     `cancelled` (logout, session end: 4900). `vault.ts` `notApproved` turns the first three into a 4001 with that
     reason, and `unmatched` into a 4001 without one. Every signing method on every chain goes through the vault's two
     approval calls (`sign` and the sponsored EVM action), so all of them carry it. The SDK's own 4001 for a quiet
     sign-in's waiting window the person closed (`client.ts` `#watchWaiting`) is `window_closed`. The EIP-1193
     provider's 4001 for a sign-in the user closed (`login_cancelled` with `popup_closed`) also gets
     `data.reason: 'window_closed'` beside `data.code`.
  3. **When causes overlap.** The first end the vault sees settles the request; nothing after it changes the outcome.
     - A Reject the vault takes before its 0.5 s poll sees the window closed is `rejected`; a window seen closed first
       is `window_closed`, and a Reject arriving after it is dropped without an answer.
     - A request past its 5 minutes is `timed_out` whatever ended it: a late (throttled) timer, then a Reject, an
       Approve or a close seen after the 5 minutes.
     - The vault closing the window itself never makes a reason: it closes one only after the request on show was
       settled (its answer, its 5 minutes, a logout's 4900) and stops watching it first.
     - A reload (D1155) is no end: the request shows again and its own end decides. A window that closed before the
       poll saw it, followed by a new window from the partner page, ends the request it showed `window_closed` (it
       used to wait for its 5 minutes).
     - Only the request on show ends with its window: the rest of the queue waits for the launcher, as before.
  4. **Versions.** The vault sends the reason only to an SDK whose hello names 0.9.0 or later: an older SDK gets the
     4001 it was built against. The SDK keeps a 4001's `data.reason` only when it is one of the three and drops
     anything else; a 4001 without one (an older vault) is unknown, never a Reject. The approval window sends nothing
     new: it needs no change, and an older window works as before.
  5. **The demo's line** for every signing 4001, whatever the reason: "Not signed: rejected or window closed."
     (`apps/demo/src/errors.ts`). The sign-in's and the export's 4001 lines are unchanged, and the gas-free check-in
     keeps the SDK's own words (D867).
- **Found, left without a reason (none of the three fits, no fourth made):** an Approve or Allow whose digest didn't
  match (`unmatched`); the EIP-1193 provider's other unfinished sign-ins (`login_cancelled` other than `popup_closed`,
  `login_timeout`, `popup_blocked`, `coop_blocks_popup`); the export window's 4001s (not a signature; the demo says
  "Export cancelled."). A consent screen's Don't allow, close or 5 minutes gives no 4001: `{granted: false}`, or the
  request goes on to its approval window. The Stellar Wallets Kit module's errors keep SWK's `{code, message, ext}`
  shape, which has no room for it.
- **Why.** A partner couldn't tell a Reject from a closed or timed-out window (the Safari reload findings, fix plan
  C); the demo's "Rejected in the Journear Passport window" was wrong for the other two.
- **Rejected.** A fourth reason for the digest mismatch or the sign-in's other ends (the Tech Lead: don't invent
  others). Sending the reason to every SDK (an older one would see a `data` it was never built for). The window
  telling the vault why it went away (it can't tell a close from a reload, D1155).
- Address impact: **none**.
