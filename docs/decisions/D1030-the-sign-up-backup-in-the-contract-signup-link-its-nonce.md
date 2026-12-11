### D1030. The sign-up backup in the contract: signup_link, its nonce bytes and rules
- Date 2026-12-11 · Status: **built, not merged, not deployed** (the start approved by the Tech Lead on 2026-12-11:
  "build `signup_link`", D966 decision 6) · Branch: `feat/passkey-signup-link` (`contracts/hana-signer` `links.rs`,
  `sessions.rs`; `packages/core` `links.ts` and the shared vectors `passkey-signup-backup-v1.json`) · Docs:
  `architecture.md`, `security.md`, `contract-interface.md`, `passkey-spec.md` · Relates to D964, D966, D1001,
  D1013, PR 340's piece 6 design (item L, "D. The optional backup at sign-up").
- **Decision.** The contract part of PR L: a passkey's combined login (`create_session_and_derive` with a passkey
  proof) may carry the backup chosen at sign-up as its `link_jwt`, handled by a new internal function beside
  `auto_link`, `signup_link`, not a mode of it. No new public method, **no layout change** (layout v7 as it is; it
  comes with the next governed upgrade), events still `1.6.0`. What was decided while building, each the narrowest
  reading of the spec:
  1. **The nonce's bytes** (the sign-up half of `passkey-spec.md` "To confirm" 22): `signup_backup = SHA-256(
     "hana-id/signup-backup/v1" ‖ borsh(signer) ‖ borsh(scope_id) ‖ sha256(session nonce preimage) ‖ passkey_ik)`,
     where "the passkey's identity key" is `passkey_ik = ik(scope_id, "passkey", sub)`, the 32-byte identity key
     every other link nonce names an identity by. The token carries it as its `nonce` claim (base64url). Vectors:
     `packages/core/test/vectors/passkey-signup-backup-v1.json` (an independent generator), read by the TypeScript
     tests and the contract's.
  2. **"The wallet is being created by this transaction"** is: the passkey's identity has no wallet mark (`opened`),
     no link record and no account record in the scope, and the call is the combined login, which derives (and so
     writes the mark) in the same receipt. A registering proof is not required: an ordinary proof of a passkey whose
     wallet in this scope does not exist yet (a passkey first used in another scope, or one whose bare session never
     derived) makes a new wallet just the same. Refused: `A sign-up backup needs a new wallet`. An account record
     counts even when empty (its members all left), since it is never deleted.
  3. **The backup** must be a token (never a passkey proof) of a client of the scope through `session_scope` (never
     the exit list; an exit session carries no link at all), with that nonce (`Link token nonce doesn't match`,
     reused), no wallet (`Sign-in method already has a wallet`, reused), and in no account as a member or as a root,
     even an empty one (`Sign-in method is already linked`, reused). Google, email or any other issuer the scope
     lists. `assert_wallets_recorded` applies, as for every link.
  4. **Always immediate:** a `link_immediate` with a passkey proof is refused (`A sign-up backup takes no
     link_immediate`): the passkey CKD payload the session key signs has no mode byte, so an unsigned argument must
     have no meaning. The member is `active: true`, `auto: false`, `effective_at_ms` = the block time; the event is
     the existing `identity_linked` with `auto: false` (before this, `identity_linked` always had `auto: true`).
  5. **Who pays:** a passkey's direct caller is charged the bytes the link adds (the account, the member's record,
     the link counter's entries) on top of the record, the mark and the session; sponsors pay nothing. The root
     struct's link-counter window, which grows once, is not charged, as in every link method.
  6. **The refusal `A passkey login can't carry a link` is gone** (D1001 item 1, which was "forced by Not built");
     the generated `apps/api/src/passkey/signer-panics.ts` follows the source.
- **Why.** The spec's rules ("A backup chosen at sign-up") read literally, with the security checklist's point 8
  (every use not bound to a session needs a nonce that commits to the identity key): the backup's token commits to
  the session (so to the session key, which signs the token's hash) and to the passkey's identity key. Reusing the
  existing refusal texts keeps the API's error codes (`panics.ts`: `link_mismatch`, `has_wallet`,
  `already_linked`) meaningful without a change there.
- **Rejected.** A public method of its own (the spec puts the backup in the login, so no third prompt, and the
  session key's signature is what stops a backup being added, swapped or stripped). Requiring a registering proof
  (stricter than the spec's rule and it would refuse a passkey's first wallet in a second scope for no security
  gain: the rule that matters is that no wallet exists yet). Accepting `link_immediate: true` (an argument the
  session key never signs). A field or event of its own (an additive event change would bump the events version;
  `identity_linked` with `auto: false` is already unambiguous).
- Address impact: **none**. No path and no key derivation changes: the session opens the passkey's own path, and
  the backup opens that same path as any member opens its root's.
