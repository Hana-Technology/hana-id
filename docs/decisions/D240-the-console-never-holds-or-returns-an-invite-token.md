### D240. The console never holds or returns an invite token ("`issueInvite` returns the token once")
- Date 2026-11-02 · Status: confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code); built (`apps/console/src/invites.ts`, `staff-rpc.ts`) · Source: spec "Tests:
  Invites and roles" ("`issueInvite` returns the token once; it is never stored, logged or returned again") against
  §Nonce layouts (T = HMAC(`INVITE_LINK_KEY`, …), a key only the admin Worker holds), §RPC `issueInvite` ("the admin
  Worker computes and emails the token") and §Invites "Notice first"
- Decision: `issueInvite` returns the invite view and no token. The token exists only in the admin Worker: its notice
  cron computes T from `INVITE_LINK_KEY` and the invite id, emails the link, and after every send is accepted calls
  `ackMemberNotice` with sha256(T), the only form the console ever sees. So the test row reads: no StaffRpc answer
  (`issueInvite`, `getOrg`, `listMembers`, `pendingMemberNotices`, `auditSince`) carries a token or a token hash, the
  views' column lists never select `token_hash` or `cancel_token_hash`, and the console's code names neither link key
  (a source check). The same holds for the owner-grant cancel token (`CANCEL_LINK_KEY`, admin Worker only).
- Why: a token returned at issue would be a working link before the notice went out (the spec's fail-closed rule), and
  the console would need the key; "once" is the admin Worker's single computation per notice.
- Rejected: the console generating a random token and returning it to the admin Worker (the console would hold live
  links; a re-sent notice after a failed ack could not carry the same link without storing it).

