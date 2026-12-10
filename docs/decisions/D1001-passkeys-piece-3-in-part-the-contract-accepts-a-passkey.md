### D1001. Passkeys piece 3, in part: the contract accepts a passkey proof where a session is opened (layout v6); links, the sign-up backup and removal are not built and wait for the Tech Lead
- Date 2026-12-09 · Status: **built in part as `passkey-spec.md` piece 3 describes; the choices below made while
  building, for review in the PR; five questions open for the Tech Lead** · Built (branch
  `feat/passkey-contract-p3`, not merged, not deployed): `contracts/hana-signer/src/passkeys.rs` (new) and changes
  to `sessions.rs`, `issuers.rs`, `registry.rs`, `exit.rs`, `links.rs` (one visibility), `lib.rs`, `init.rs`,
  `events.rs`, `governance.rs`, `migrate.rs`, `webauthn.rs` (the module-wide `allow` removed); unit tests
  `src/tests/email/passkeys.rs` (41) and the address pin in `src/tests.rs`; sandbox tests
  `contracts/integration-tests/tests/passkeys.rs` (5) with `tests/common/passkey.rs` · Docs: `passkey-spec.md`
  ("Notes from the build of piece 3"), `contract-interface.md` ("Passkeys (v6)", "Changed in the passkey upgrade",
  "Gas, storage and size of the passkey calls"), `architecture.md` ("Passkeys in the contract"), `security.md`
  ("Passkeys in the contract's sign-in"), `operations.md` ("Upgrading the signer to v6 (passkeys)"),
  `mainnet-readiness.md` (row 4.25), `README.md` · Relates to D964, D966, D972, D998, D999, D1000, D1002, D1003,
  D1004.
- **Scope built.** A passkey proof as the `jwt` of `create_session` and `create_session_and_derive`; the passkey
  session payloads; the record (written only from a verified registering proof, only if absent, never changed) and
  the RSA list; `set_passkey_origins` with its shape rules and the governance delay on additions; the registry and
  exit rules for `passkey`; the reserved provider name; layout v6 and `migrate` v5 → v6; the 7-day cap (D1004);
  events `1.5.0`; views `get_passkey_config`, `get_passkey`, `get_rsa_passkeys`. The thirteen points of the spec's
  checklist are answered one by one in the spec's "Notes from the build of piece 3".
- **Not built, because the spec is silent or contradicts itself on something that decides who can change a wallet's
  sign-ins or what is stored. Questions for the Tech Lead:**
  1. **Links with a passkey party.** The spec's table says the three link methods accept a proof for either party;
     its checklist (point 8) requires a nonce that commits to the identity key for an ordinary proof outside a
     session; its "To confirm" 22 says the exact bytes and a shared vector are still to be defined "before piece 3".
     They are not defined. Recommended: define the bytes and vectors in the spec first, then build links as a piece
     of their own. Until then every link method refuses a passkey proof.
  2. **The sign-up backup** (`signup_link`): the same gap.
  3. **Removing a passkey** (`retire_root`, `cancel_retire_root`, "a removed root is refused"): not built.
  4. **Must its state (`retired`, `retire_delay_ms`) be in v6?** The spec's table lists it with this layout; the v6
     built here does not have it. Recommended: decide before v6 is deployed anywhere; until then adding fields to v6
     costs nothing, afterwards it is a v7.
  5. **The two refusals about a proof's time** stay out of the API's stop list (D1003). Confirm.
  So a passkey wallet on this contract has one way in and no recovery: acceptable only while `PASSKEYS` is off
  everywhere, which it is.
- **The questions after the security review of PR 292 (2026-12-09): builder / reviewer / state.**
  1. Links: both say a piece of its own, bytes and vectors first. **Agreed.**
  2. The sign-up backup: the same; the reviewer adds that **the backup must exist before `PASSKEYS` goes on for
     anyone but staff**. **Agreed.**
  3. Removal: after links. **Agreed.** To carry into its design: under v6 a removed passkey's open sessions can
     last up to 7 days for a direct caller (24 hours through the API), so the design must say whether a removed
     root is also refused at `derive_key` (`passkey-spec.md` "Removing a lost or copied passkey").
  4. `retired` and `retire_delay_ms` in v6 before any deploy? Builder: decide first (adding to an undeployed v6
     costs nothing). Reviewer: not needed; a v7 `migrate` appends them, and adding fields nobody has designed risks
     freezing a wrong shape; v6 may go to sandbox-dev on condition that no real user's passkey wallet exists
     before v7. **Decided 2026-12-10 (D1005): they stay out of v6; removal is built soon as its own piece.**
  5. The time refusals out of the stop list: **agreed**, and the two address-list refusals went out with them
     (D1003).
  6. (D999's open point) Does `maxConsentMs` follow to 7 days? Reviewer: no by default, keep auto-approve consents
     at 24 hours or less, decide with the simpler-approvals work. **Decided 2026-12-10 (D1005): they stay at 24 hours.**
- **Decided while building:**
  1. **A passkey login can't carry a link** (`A passkey login can't carry a link`). It follows from question 1; the
     payload's link byte is defined (always 0 today) so the later piece changes no existing byte.
  2. **`verify_token` does not dispatch.** A second function, `verify_session_proof`, is called only by
     `open_session`; `verify_token` refuses a text that starts `passkey:` (`A passkey proof is not accepted here`).
     So a method can't come to accept a proof without a change someone has to write.
  3. **The passkey exit client is `hana-home` and nothing else**, and through it a passkey opens only a scope where
     it already reaches a wallet (`Nothing to open here`).
  4. **`pending_origins` are additions**, never a replacement list (the open point of "To confirm" 26); a pair left
     out of `set_passkey_origins` stops at once, in force or waiting.
  5. **The address shape is stricter than the spec's three rules**, each addition refusing only what no browser
     would report: `rp_id` a lowercase domain name of two labels or more (or `localhost`), no IPv4 address, a port
     only in its one written form and never the scheme's own port.
  6. **The RSA list** is a count per `cred` and one stored entry per index, read 100 at a time, so no stored value
     grows without bound.
  7. **`migrate` on a v6 state skips the exit lists** in its name check: v6's own `set_exit_clients` lets
     `("passkey", "hana-home")` in. A unit test found the first version refusing its own state.
  8. **A failed `migrate` uses the proposal up** (existing behaviour of `execute_upgrade`, now documented): the old
     code and state stay, the owner proposes again. And **a v5 state with an issuer named `passkey` can never take
     this upgrade**, because v5 has no method that removes an issuer; `operations.md` checks before proposing.
  9. **Events `1.5.0`**, additive: `passkey_origins_set`, `passkey_recorded {cred, alg}` (never the `sub`).
  10. **`p256` as a dev-dependency** of the contract crate and of the sandbox tests (`=0.13.2`, no default
      features): the tests make real ES256 passkeys. It is not linked into the wasm.
  11. **The staff command `instant-signin:check` accepts `state_version` 5 or later** (it required exactly 5, and
      would have failed on every env after this upgrade): `scripts/lib/instant-signin-check.ts`, with a test. The
      upgrade tool reads the version from `governance.rs` and needed no change.
  13. **The address list is changed through `admin <env> passkey:origins`** (after the security review of PR 292;
      `scripts/lib/admin-owner.ts`, tests in `scripts/test/admin-owner.test.ts`, `operations.md` "Passkey
      addresses"). `set_passkey_origins` replaces the whole list, a pair left out stops at once, and adding it back
      waits the governance delay: one mistyped list would lock every passkey user of an address out for the delay.
      The command reads the list on chain, shows the difference, drops nothing a `--remove` does not name, is a dry
      run until `--yes`, refuses to send if the list changed since it was read, and refuses a `localhost` pair on
      any network but testnet. A removal is confirmed by a second person. **Considered and not done: separate
      `add` and `remove` methods on the contract**, which would make the mistake impossible at the source. Kept as
      one replacing method because it is the form of `set_shared_clients`, `set_exit_clients` and
      `set_console_audiences`, the empty list is the one-call emergency stop, and the method's shape is what the
      spec, the API's reading and the security review were written against; it can be added in a later layout
      without changing state.
  14. **`set_passkey_origins` takes the list its caller read, and refuses if the list on chain is another one**
      (2026-12-09, the coordinator's decision after the re-check of PR 292; cheap while v6 is deployed nowhere).
      The race: the method replaces the whole list, and through a council the list is frozen in a proposal and
      runs only after the votes. Two proposals written from one reading, each adding a pair: the one that runs
      second drops the pair the first added, with no `--remove` naming it; the command's own re-read happens at
      proposal time and can't see it. The choice: a second argument, `expected`, the whole list as read (in force
      and waiting, sorted by `rp_id` then `origin`), compared on chain when the call runs; a difference is refused
      with `The passkey addresses changed since they were read` and nothing changes. In force against waiting is
      not compared, so a pair maturing in between refuses nothing. The check is "as many pairs, each in the list,
      strictly rising", which is the same as equality with the sorted list and needs no sort on chain (a sort cost
      5.5 KB of wasm; this costs 0.9 KB: 690,931 bytes). The staff command passes what it read
      (`passkeyExpectedList`); a refused proposal ends as Failed in the council, and the owner runs the command
      again for a new proposal (`operations.md` "Passkey addresses"; the failed one is not finalized). The
      emergency stop by `owner:call` now needs the list too. The text is an owner refusal, not a passkey verifier
      refusal: it is in the generated `signer-panics.ts`, not in `verifier-panics.ts`, and can never count as a
      mismatch. Tests: unit `set_passkey_origins_is_refused_when_the_list_is_not_the_one_its_caller_read`; sandbox,
      at the end of `a_proof_for_another_address_time_or_place_is_refused_and_leaves_nothing` (state byte for byte
      after the refusals); `scripts/test/admin-owner.test.ts` (two proposals through the simulated council).
      Considered: an order-free comparison (as cheap, but two spellings of one reading); a counter of changes
      (`expected_version`: smaller arguments, but a new stored field and view, and the voter could no longer read
      in the proposal what list it was written against). Address impact: none.
  12. **`set_passkey_origins` is in the staff tool's list of owner calls** (`OWNER_METHODS` in
      `scripts/lib/contract.ts`, and the contract's own `owner_only_calls()` test list that it is checked
      against), so `admin owner:call` can send it; and `pnpm verify` runs the new sandbox tests (`--test passkeys`)
      with the other short ones.
- **ADDRESS IMPACT: NONE for any existing wallet.** The path of a token identity is built by the same line from
  the same four values (`{scope_id}#{provider}#{sub}#{key_index}`); the test
  `existing_token_logins_ask_the_mpc_for_exactly_the_paths_they_always_did` was written and committed before any
  other change of this branch and passes unchanged after it, and the sandbox upgrade test shows a session opened by
  the v5 code deriving the same key after the upgrade and a fresh login getting the same path. A passkey identity
  derives under `{scope_id}#passkey#{sub}#{key_index}` with `sub` = hex(SHA-256(`"hana-id/passkey-sub/v1"` ‖ alg ‖
  key)), the rule D966 decision 3 fixed, pinned by the shared vectors. It cannot collide with a token identity:
  the provider segment `passkey` can come only from a verified passkey proof (`set_issuer` refuses the name, the
  token check asserts against it, only `email` can be self-issued, `migrate` refuses a state that has it), and a
  provider name can't contain `#`. **This is the first code under which that rule derives an address: from the first
  deployment that takes a passkey sign-up, the rule is frozen for those users.**
- **Measured** (sandbox, near-sandbox 2.13.4; `contract-interface.md` has the table): the signer's receipts of a
  whole login: ES256 8.7 TGas (sign-up) and 5.2 (sign-in), RS256 21.3 and 20.6, the largest proof 21.7, a Google
  token 20.4. A record: ES256 143 bytes, RS256 563. The wasm: 689,846 bytes, +63,247 over v5, 16.4% of the limit.
  `execute_upgrade` v5 → v6: 112.9 TGas in all of 300 attached.
- **Mutation pass by hand** over the new contract code (2026-12-09; each change made alone, the unit suite run):
  73 changes: `passkeys.rs` 39 (the address list's limits, owner check, shape rules, timelock, immediate removal,
  folding and view; the verifier's inputs and refusal text; the record's write rules, the RSA list, the charge's
  bytes, the event; the views' hex rule), `sessions.rs` 14 (the link refusal, the exit rule, the charge, the 7-day
  cap and the v1 bound, both payloads and the branch that chooses them), `issuers.rs` 3, `registry.rs` 3,
  `exit.rs` 1, `lib.rs` 3, `migrate.rs` 10 (each clause of the name check, the v6 → v6 exception both ways, the
  version check). **70 were killed by the tests as first written. 3 survived**, each a guard its only caller
  already covers, so removing it changed nothing observable: `verify_passkey`'s own "not paused" (`open_session`
  asserts it first), `record_passkey`'s "only a registering result" (an ordinary proof verifies only where the
  record exists, and an existing record returns before any write), and the 100-entry cap of `get_rsa_passkeys` (no
  test had more than 4 entries). A test was added that holds each directly
  (`the_funnels_own_guards_hold_without_their_callers`); **all 73 are now killed.** Not mutated: `webauthn.rs`
  (piece 2's own tests and differential corpus), the struct copies in `migrate.rs` (held by the byte-exact tests).
- **Tests are race-free by construction**: no retries; the sandbox tests take their times from the chain and use
  two-minute margins at the 7-day edge (the unit tests try the exact millisecond).

