### D315. The read APIs: staff get identities with subs; partners get their own org's users with kinds and wallets only
- Date 2026-11-04 · Status: confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) (decided while building D310) · Built on `feat/wallet-directory`
  (`apps/api/src/directory/read.ts`, `rpc/admin.ts`, `rpc/console.ts`, console-core `users.ts`) · Source: D310 point 5,
  D275
- Decision:
  - `AdminRpc.listUsers({orgId?, scopeId?, cursor?, limit ≤ 200})`, `getUser({userId})`, `findUsers({query,
    provider?})` (a wallet address, a user id, a Support ID, or a sub; `provider` makes it a sub search): `StaffUser`
    with each identity's provider, sub, identity key, role, status and times, each wallet's key index and `sharedWith`.
    The email's join point is each identity's `directoryKey` `{provider, sub}`, for D275's `DirectoryRpc` in the admin
    Worker; the API never reads the issuer.
  - `ConsoleRpc.listUsers({orgId, scopeId?, search?, cursor?, limit ≤ 100})` and `getUser({orgId, userId})`: only users
    of scopes whose `scopes.org_id` is the org; `PartnerUser` is the user id, Support ID, scope, created and last seen,
    the account kinds active or pending, and the wallets. The query never selects a sub or an identity key. A search
    may be a wallet address, a user id or a Support ID; a sub is refused (`bad_request`), so a partner can't test whether
    a Google account is a user. Another org's user is `not_found`, exactly as no user. Each call is one SELECT (cost 1).
  - Pages are newest first by last seen, with a `lastSeenAt:userId` cursor.
- Rejected: one shape for both with fields blanked (one mapping bug away from a sub reaching a partner).
- **Amended 2026-11-04 by D346:** `userId` in both shapes is now the User ID (`u1_…`, the identity token's `sub`);
  `StaffUser` adds `internalId` (`hu_…`); `PartnerUser`'s keys are unchanged and its query never selects
  `end_users.user_id`. `getUser` takes `{userId}` (u1_) on both, or `{internalId}` (hu_) for staff, exactly one;
  `findUsers` also takes an internal id (any case). A partner's search by an internal id is `bad_request`, as a sub is.
  Pages tie by User ID, so the cursor is `lastSeenAt:u1_…` (no internal id in a partner's hands).

