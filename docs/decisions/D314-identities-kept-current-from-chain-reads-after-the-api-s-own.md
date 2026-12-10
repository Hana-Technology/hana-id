### D314. Identities kept current from chain reads after the API's own relays; one row per identity per scope
- Date 2026-11-04 · Status: confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) (decided while building D310) · Built on `feat/wallet-directory`
  (`apps/api/src/directory/sync.ts`, `links.ts`, `login.ts`, `session-standing.ts` `confirmed`) · Source: D310 point 4
- Decision:
  - After a successful link relay (`/v1/link`, `/v1/link/cancel`, `/v1/link/unlink`) the API reads the account root's
    `get_account` fresh and rewrites the account's rows from it: the root, each member (active, or pending with its
    `effective_at`), and members no longer listed marked `unlinked` or `cancelled` (the relay's own action wins for its
    member). The request only lends the subs its verified tokens carried; the chain lists members by key and provider.
  - After a successful `/v1/login`: with a link, a fresh `get_identity` of the session identity, then its account, as
    above; without one, the login's own standing read (no extra chain read): the user's last seen, the root's row, and
    a member's own row (a member that logs in is active). A standing that is only the fail-open guess (the read failed,
    `confirmed: false`) writes nothing.
  - Rows are keyed by (scope, identity key), so a member that leaves one account and joins another moves; a write only
    lands when its chain read is no older than the row's (`observed_at`). A pending member reads as active once
    `effective_at` passes (at read time). A member Hana saw only on chain (a link made by calling the contract
    directly) has a NULL sub until it logs in through Hana.
  - Everything runs after the answer (`waitUntil`) and never fails or slows the request.
- Rejected: trusting the request's view of the account (a relay that later fails, or another caller's change between
  the precheck and the relay, would be stored); a read per plain login (an RPC call on every login for a state the
  standing read already has).

