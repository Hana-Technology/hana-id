### D313. `POST /v1/wallets/record`: the vault gate, the records, the session on that exact path; no session-key signature
- Date 2026-11-04 · Status: confirmed by the user 2026-11-09 in bulk, on the review's recommendation (not re-checked line by line against the code) (decided while building D310) · Built on `feat/wallet-directory`
  (`apps/api/src/directory/record.ts`, `test/wallet-directory.test.ts`) · Source: D310 point 3
- Decision: the endpoint takes `{sessionPublicKey, issuedAtMs, path, wallets: {stellar, evm}}` (≤ 4 KiB) from the vault
  origin only (the vault gate and `vaultLimits`, as `/v1/vault/*`), refuses a statement time outside ±5 min
  (`stale_record`), a path outside the app's scope, a record that doesn't verify (`bad_wallet_record`), an env without
  `USER_ID_KEY` (503 `directory_unavailable`), then reads the session as the identity token does (`checkChainSession`:
  live, the app's scope, re-read fresh before refusing, `410 session_ended`) and requires its path to be exactly the
  record's (`403 session_mismatch`). One D1 batch writes the user, both wallets (per user: an address may be under two
  users) and the root's identity row; times only move forward (MIN/MAX), so a replay changes nothing.
- No session-key signature and no single-use marker: each chain key's signature already binds the session key, and the
  chain binds the session to the path; a replayed request rewrites the same rows with the same times. Not paused-gated:
  it relays nothing.
- `HOT_DB_SCHEMA` stays 9: an API on a database without 0011 still serves every login; only the record answers 503
  (`directory_write_failed`, logged `no_table`) and the syncs log the same.
- **Amended 2026-11-04 (security review finding; branch `feat/user-id-identity-sub`):** "no session-key signature" was
  wrong: a chain key's signature binds a session key it names, not one its signer holds, so anyone could attach their
  own address to a victim's live session (D311's amendment). The body now carries `sessionSignature` (64 bytes, D311's
  session message) and the endpoint checks it against `sessionPublicKey` right after the chain-key records and before
  any key check, chain read or write (`401 invalid_signature`; a missing or malformed one is `400 bad_request`). Still
  no single-use marker: a replay within ±5 min rewrites the same rows, outside it is `stale_record`.
- **Amended 2026-11-04 by D346:** `directory_unavailable` also when `IDENTITY_SUB_KEY` is missing or malformed (the
  User ID and Support ID come from it); the log's `code` says which (`no_user_id_key`, `no_sub_key`, `bad_sub_key`).


Superseded by: `packages/core/src/wallet-record.ts`; `apps/api/src/directory/record.ts`: It needs the session key's signature over the whole record (D311, D313 amended: a security review finding) (was: `POST /v1/wallets/record` needs no session-key signature (D313))
