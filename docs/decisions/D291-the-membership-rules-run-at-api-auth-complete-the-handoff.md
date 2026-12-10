### D291. The membership rules run at `/api/auth/complete`; the handoff row carries the verified identity, scrubbed when used; the state is derived from the start handle
- Date 2026-11-04 · Status: decided while building, confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) · Built on `feat/batch-c-9`
  (`apps/console/src/auth-flow.ts` `flowState`, `callback`; `sign-in.ts` `completeSignIn`)
- Decision:
  - The callback (auth origin) verifies the token and writes the handoff row; the membership rules and invite
    acceptance run at `/api/auth/complete` (console origin) after the pre-flow cookie matched (spec step 4). So an
    invite is consumed only by a flow bound to one browser from start to finish: `__Host-hana_pre` (create → complete)
    and `__Host-hana_af` (start → callback).
  - The handoff's `result_json` is therefore `{provider, sub, email, hd}` (the spec's comment says "user id, invite
    outcome"): never a token. It is overwritten with `{}` in the request that uses it; an unused one is purged by the
    hourly cron 24 h after its 60 s. The PKCE verifier is overwritten in `auth_flows` as soon as the callback consumed
    the flow.
  - The state is `b64url(sha256("hana-console/auth-state/v1\0" ‖ f))`, f being the 32-byte start handle: `/start` can
    send it to Google while `auth_flows` stores only `sha256(state)` and `sha256(f)`, as the schema has it.
  - The flow, the handoff code and the session are each found and consumed in one `UPDATE … RETURNING` that includes
    the cookie hash, so a wrong or missing cookie consumes nothing (the right browser can still finish).
- Why: the spec places the rules at complete; running them in the callback would accept invites for flows a different
  browser never finishes.
- Rejected: storing the state in clear (a D1 read would give a live state); keeping the identity until the purge.

