### D1002. Who pays for a passkey's storage: the caller, for the record and the wallet mark; sponsors nothing
- Date 2026-12-09 · Status: **built; the exact rule chosen while building, for review in the PR** · Built:
  `charge_bytes` in `contracts/hana-signer/src/lib.rs`, `open_session` in `sessions.rs`, `OPENED_RECORD_BYTES` in
  `passkeys.rs` · Docs: `contract-interface.md` "Passkeys (v6)", `security.md` · Relates to D1001, the spec's "Who
  pays".
- The spec: "Storage of the passkey record and of `opened`: the contract for a sponsored caller; a direct caller
  attaches the deposit." Built as: `create_session` and `create_session_and_derive` are payable. For a passkey
  proof the caller is charged `storage_byte_cost` × (the bytes the record really added, measured + 73 bytes when
  the path's wallet mark `opened` is not there yet). A sponsor is charged nothing and gets any deposit back. A token
  session is charged 0 bytes, so any deposit comes back whole and callers that attach nothing are unaffected.
- **Why the 73 bytes are charged at the session and not at `derive_key`:** the mark is written by the first
  `derive_key`, which is not payable and may be relayed by someone else; charging there would change a method every
  existing caller uses. The cost: a direct caller who opens bare sessions and never derives pays the 73 bytes each
  time. They pay more than they cause, never less.
- The charge is made last in `open_session`, so nothing is refunded by a call that then panics.
- **Changed after the security review of PR 292 (2026-12-09): a passkey proof's direct caller also pays for the
  session itself.** As first built, a later session cost nothing once the wallet mark existed, and a proof costs
  nothing to make: a stranger could store a session record and a queue entry (about 285 bytes, for up to 7 days) per
  call for gas alone. Now `open_session` measures the bytes the session's record and queue entry add (before the
  prune, which only frees what earlier callers left) and adds them to the charge: 278 bytes and the scope's id
  twice. A first ES256 sign-up in a two-character scope is 143 + 73 + 282 bytes, every later session 282. **New
  code path only:** the measurement runs only for a passkey proof; a token session is not measured and is charged 0
  as before, and a sponsor is charged nothing as before. Tests:
  `a_direct_caller_pays_for_the_record_and_the_wallet_mark_and_a_sponsor_pays_nothing` (now also: every byte the call added is a byte charged),
  `every_session_of_a_direct_caller_is_charged_its_own_bytes_and_the_wallet_mark_only_while_it_is_missing`,
  `a_token_sign_in_is_charged_nothing_and_gets_its_deposit_back` (unchanged, and passing unchanged: direct and
  sponsored, bare and combined), and the sandbox test with real balances. Three changes made by hand (the charge
  dropped; the measurement made for tokens too; the flush dropped) each fail tests. The bytes are not paid back
  when the session is pruned: a price, not a rent. "More than the storage they cause, never less" is now true.
- **The queue.** Expired sessions leave from the head of one queue, three per new session. A live session at the
  head keeps ended ones behind it stored: at most 24 hours under v5, up to 7 days under v6. A token session opened
  by a direct caller has the same effect and is free, but needs a real token from a registered sign-in method per
  session; sessions through the API end within 24 hours. Not changed (it would change how every session is
  stored); `mainnet-readiness.md` rows 4.25 and 4.27 size the signer's balance for it and ask for an alert.
- Address impact: none.

