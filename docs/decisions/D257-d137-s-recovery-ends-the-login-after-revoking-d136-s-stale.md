### D257. D137's recovery ends the login after revoking; D136's stale session asks the user to sign in again
- Date 2026-11-03 · Status: confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code); built (`vault/login.ts` `LoginChain.onLinkedError`, `derive`) · Source: D137
  ("revokes that session and restarts with a fresh session key, a fresh Google token and a fresh link token"), D136
- Decision: a linked login resends only the API's "not executed" answers, and uses a known transaction's CKD answer
  when it has one. On `session_exists`, `session_key_in_use`, `ckd_failed`, a timeout, a NEAR error or an unknown
  outcome it reads the session and, if live, revokes it (`POST /v1/sessions/revoke`, counter `used + 1`), then ends
  the login with `derive_failed` (`data.reason: 'link_restart'`). The restart is the user's next sign-in (a fresh
  session key, Google token and link token; Google-hosted case A links silently again). A refusal the API makes
  before relaying (`link_refused`, `link_pending`, `links_unavailable`) ends it with that code. `identity_linked` from
  `/v1/derive` (a resynced session on an identity's own path that has since joined an account, D136) ends
  `session_consumed` with `data.reason: 'identity_linked'` (the vault's "Continue signing in" launcher).
- Why: a fresh Google token needs the user (a new nonce for a new session key); an automatic retry inside the popup
  would need a second Google round trip the user didn't ask for, and every failure path stays one rule.
- Rejected: an automatic restart through the follow-up channel (more states for a rare path).

