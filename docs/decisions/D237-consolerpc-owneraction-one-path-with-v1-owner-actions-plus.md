### D237. `ConsoleRpc.ownerAction`: one path with `/v1/owner-actions`, plus three console rules
- Date 2026-11-02 · Status: confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code); built (`apps/api/src/rpc/console.ts`, `handlers.ts` `runOwnerAction`) ·
  Source: spec "On-chain owner actions" (steps 4–5, API changes), §RPC `ownerAction`
- Decision:
  - The RPC runs the HTTP endpoint's code (`runOwnerAction`): the per-IP limiter fed `clientIp` (the same object as
    the endpoint's, so a console user and a direct caller from one address share it), the precheck, the reservation,
    the caps, the usage event (endpoint `owner_action`, with the org), the request log line (`endpoint:
    ConsoleRpc.ownerAction`).
  - Console rules: the scope must be a row of `scopes` with the caller's org (`not_found`, before any chain read), so a
    scope with no app in the hot DB can't be acted on through the console; the owner token's optional claims are
    checked strictly and it must carry no `email`, `email_verified` or `hd` (`forbidden`), because it is public once
    relayed (the client proof may carry them: it is the partner's own token, pasted after the console's warning).
  - A refusal before the relay is `{ok: false, code}` with an RpcCode (`owner_nonce_mismatch`, `invalid_client_proof`,
    `token_used`, `not_owner`, `rate_limited`, `not_found`, `conflict`, `forbidden`, `near_unavailable`,
    `bad_request`), the precheck's own code first in `error`. Once relayed, `{ok: true, status, result?, nearTx?,
    code?, error?}`: the spec's shape plus `error` (a contract panic's text, like the endpoint's).
  - The safety methods may spend the budget's kill-switch reserve; no breaker (the on-chain caps bound them); cost 2
    hot-DB statements (the org read and a cap's event).
- Rejected: a separate RPC implementation of the relay (two paths would drift); refusing email-carrying tokens on
  `/v1/owner-actions` too (a behaviour change for its other callers, and nothing there stores them).
- **Amended 2026-11-04 (D277):** the console's own token rule is replaced by the claim allow-list both paths share
  (D274): any claim outside it on the owner token or an `AddClient` client proof is refused, on
  `/v1/owner-actions` too (D274 made the refusal this entry rejected). The strict optional claims stay console-only.


Superseded by: `docs/api.md` "`POST /v1/owner-actions`": The claim allow-list on every Google token the API verifies: both owner-action tokens on both paths, and the step-up token (D274, D277) (was: Console owner tokens refused for `email`, `email_verified` or `hd` on `ConsoleRpc.ownerAction` only, client proofs unchecked there, `/v1/owner-actions` ignoring them (D237, D239))
