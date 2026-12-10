### D354. A fresh sign-in's action is used once whatever the outcome; where each refusal lands
- Date 2026-11-04 · Status: decided while building, confirmed by the user 2026-11-09, after reading the review's note · Built on `feat/batch-c-10` (`apps/console/src/actions.ts`,
  `auth-flow.ts` `callback`, `web/src/pages/Action.tsx`) · Source: spec "Fresh sign-in", "On-chain owner actions" step 5
- Decision:
  - Every step-up action has a page, `/actions/:id`, that shows the decoded action (what will be applied), the "Confirm
    with Google" button while it is pending, and its outcome (`GET /api/actions/:id`, the action's user only; any of
    their sessions may read it, only the creating session may start it).
  - A token the callback refuses (signature, nonce, `iat`, a claim outside the allow-list, a wrong `at_hash`) gets the
    static 400 page, like a sign-in, and the action stays pending until it expires. After the token verified, every
    refusal consumes the action and is stored as its outcome and audited (`step_up.failed`): `sub_mismatch`,
    `step_up_expired`, `session_ended` (revoked or expired between creation and callback), `forbidden` (no longer an
    owner of an active org).
  - API kinds consume the action before the RPC (so the token goes out once) and store the RPC's answer, success or
    refusal (`version_conflict`, `not_owner`, `token_used`, …). Console-only kinds consume it in the change's own batch;
    a change already in force (a no-op) consumes it with `noChange`.
  - Owner actions: the callback re-reads `get_scope`; a moved `action_nonce` fails the action (`nonce_moved`) without
    calling the API. The spec's "staff relay runbook" (showing the owner the signed body to send Hana when a safety call
    is `rate_limited`) is not built: the token is used in the callback and never stored, so the console has no signed
    body to show afterwards; the page tells the owner to contact Hana security, who can act through a staff proposal or
    `owner:relay` with a new token (to confirm).
- Why: one use per action and per token, whatever happens, is the simplest invariant to keep right; a refused token says
  nothing about the action, so it doesn't spend it.
- Rejected: letting a failed action be retried with a new sign-in (a second token for the same digest); storing the
  token for a later relay.

