### D443. SDK 0.3.0: requestEmailSharing() resolves granted, declined or dismissed; emailSharingChanged; useEmailSharing
- Date 2026-11-06 · Status: decided while building, **confirmed by the user 2026-11-09** · Built: `packages/web/src/client/client.ts`,
  `packages/react/src/email-sharing.ts`, `packages/core/src/protocol.ts`; all four packages at 0.3.0
- Decision: `hana.requestEmailSharing(): Promise<'granted' | 'declined' | 'dismissed'>` (`dismissed`: the window
  closed, nothing recorded); errors `email_sharing_unavailable` (`data.reason` `off`, `no_address`, `unavailable`) and
  4100 when logged out. The vault sends `emailSharingChanged {state}` only to an SDK of `EMAIL_SHARING_SDK_MIN` (0.3.0)
  or later (D393's gate) and drops its cached identity token silently (not `identityTokenChanged(null)`, which means
  logged out). React: `useEmailSharing()` → `{request, state, error}`.
- Why: the spec's `'granted' | 'declined'` can't tell a closed window from "Not now"; a closed window must record
  nothing (never mandatory, D411 point 7).


Amends: D127
