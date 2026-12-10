### D346. Partners see one user id, the identity token's `sub`; the Support ID is its first 40 bits; `hu_…` is internal
- Date 2026-11-04 · Status: confirmed by the user (2026-11-04: "ok go with your recommendation") · Built on
  `feat/user-id-identity-sub` (not merged, not deployed; hot-DB migration 0011 still applied nowhere) · Amends D276,
  D312, D313, D315, D316 · Source: the wallet directory review (D310–D317), Privy's DID
- Decision:
  1. **User ID** (what partners see, like Privy's DID) is the identity token's `sub`: `"u1_" ‖ b64url(HMAC-SHA256(
     IDENTITY_SUB_KEY, "hana-id/idt-sub/v1" ‖ 0x00 ‖ borsh(scope_id) ‖ borsh(root_provider) ‖ borsh(root_sub))[0..16])`,
     computed with core `identitySub` (the token's own code, not a copy). The value the partner's backend already
     stores from the token. Used in `ConsoleRpc.listUsers` / `getUser` (field `userId`), their search and the partner
     console. Stored as `end_users.token_sub` (unique index).
  2. **Support ID** is the User ID's short form: `"HANA-" ‖ c[0..4] ‖ "-" ‖ c[4..8]` with `c` = Crockford base32
     (alphabet `0123456789ABCDEFGHJKMNPQRSTVWXYZ`, most significant bit first) of the first 5 bytes (40 bits) of the
     same 16 HMAC bytes the User ID encodes. 8 characters exactly, no padding, D276's format kept. Anyone holding a User
     ID can compute it without a key (decode the 22 base64url characters, take 5 bytes): a partner can show it next to
     its own user records. It is not a visible prefix of the `u1_` text (base64url and base32 split the bits apart).
     Pinned against the identity token's vectors (`packages/console-core/test/users.test.ts`: `u1_EcoIFjT5lAWZsk0862e8Tg`
     → `HANA-2750-G5HM`). Stored as `end_users.support_code` (indexed); console-core `supportIdOf(userId)`.
  3. **Internal id** `hu_…` (D312's, the usage ledger's uid under `USER_ID_KEY`) stays: the hot DB's key and the
     join to the ledger's events. Staff only: `AdminRpc` (`StaffUser.internalId`, `getUser({internalId})`,
     `findUsers`) and the CLI. Never in a `ConsoleRpc` answer, cursor or accepted input (a search by it is
     `bad_request`, as a sub's is).
  4. **Staff** (`AdminRpc`, `admin user:*`) see all three and search by any of them.
  5. **Without `IDENTITY_SUB_KEY`** (missing or malformed) nothing is recorded, as without `USER_ID_KEY`: the record
     answers `503 directory_unavailable`, the login syncs write nothing, the log says which key (`no_sub_key`,
     `bad_sub_key`, `no_user_id_key`). A row without the id partners see would be a user the console can't name. Every
     env that mints identity tokens has the key already (D127).
- Why: one id across the token, the console and support, so a partner never maps between two pseudonyms; D312's
  reason for `hu_…` (joining the ledger) holds for staff, who keep it.
- Main trade-off: the Support ID now needs a directory row to resolve (the ledger keys on `hu_…`, so a code no longer
  is a prefix of a ledger uid): a user who hasn't logged in since the directory's deploy has no resolvable Support ID
  (D276's ledger-only fallback is gone). The 40 bits collide as before (every match listed).
- Rejected: keeping `hu_…` as the partner id (D312's choice: two pseudonyms for one user at the partner); a Support ID
  from `hu_…` beside a `u1_` User ID (a partner could not compute it from what it stores); a new key for the code.
- Not changed: wallet derivation, paths and every address (the ids are computed from the root identity, beside it).
  `IDENTITY_SUB_KEY` and `USER_ID_KEY` are never rotated (D127, D224): a new one would be new ids for every user.
- Not built: the vault and popup don't show a Support ID yet (D276 planned it in `hana_status` and the popup's account
  view, from the API's session answers); when built it must come from the API (`supportIdOf(sub)`), never be derived
  anywhere else.
- RPC change for C10: `PartnerUser.userId` is now `u1_…` (same key, new value); `ConsoleRpc.getUser({userId})` takes
  `u1_…`; the page cursor is `lastSeenAt:u1_…`. `StaffUser` adds `internalId`; `AdminRpc.getUser` takes `{userId}` or
  `{internalId}`.


Amends: D276, D312
