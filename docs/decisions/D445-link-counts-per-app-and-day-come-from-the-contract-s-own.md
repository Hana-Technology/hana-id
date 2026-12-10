### D445. Link counts per app and day come from the contract's own events, seen as each relayed transaction settles
- Date 2026-11-09 · Status: decided while building, confirmed by the user 2026-11-09 · Built on `feat/email-login-9`: `apps/api/src/link-usage.ts`,
  `near/tx.ts` (`linkEventsFrom`), `relayer-key.ts`, `login.ts`, `handlers.ts`, `links.ts`; migration 0015 `link_usage`;
  `AdminRpc.linkStats`
- Decision: `link_usage` (app, UTC day) counts `identity_link_proposed`, `identity_linked`, `identity_link_activated`,
  `identity_link_cancelled`, `identity_unlinked` and the `auto` flag, parsed from the settled outcome's NEP-297 lines of
  receipts the signer executed; counted after the response on every session-pool relay (`/v1/login`, `/v1/sessions`,
  `/v1/derive`, `/v1/sessions/revoke`, `/v1/link*`, since a pending link can activate on any of them). Keys in those lines
  are never read out. Staff read it through `AdminRpc.linkStats` (a member actor is refused; counts only).
- Why: the spec's four counters and auto vs explicit are facts about the chain, and activation happens lazily on a later
  call. A transaction that fails counts nothing; a call direct to the contract (the partner's own relayer) isn't seen.
- Kept like `email_usage` (aggregate counts, deleted with the app).
- Rejected: an indexer over the contract's logs (a new cron, D417); counting at the request (activation isn't visible there).

