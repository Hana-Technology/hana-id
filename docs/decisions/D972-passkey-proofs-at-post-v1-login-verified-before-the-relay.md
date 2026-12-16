### D972. Passkey proofs at `POST /v1/login`: verified before the relay, with the first-time limits, the mismatch alarm and stop, behind a switch that is off; the build's choices
- Date 2026-12-07 · Status: **the build's choices (1 to 24), then the Tech Lead's decisions of 2026-12-07 (T1 to
  T7), which replace choices 5 and 6.** Each build's choice is the conservative option, marked in the code, and open
  to the Tech Lead's change · Built: `apps/api/src/passkey/` (`verify.ts`, `chain.ts`, `limits.ts`), `apps/api/src/login.ts`,
  `validate.ts`, migration `0039_passkey_limits.sql`, two security event kinds with their playbooks, tests; nothing
  deployed, no testnet transaction · Docs: `passkey-spec.md` (status, the Abuse section's "Built so far", build
  plan, To confirm 25 and 26, the stale "(WebCrypto)" in Flows step 6), `api.md`, `security.md`, `operations.md`,
  `playbooks.md`, `apps/api/README.md`, `README.md` · Relates to D964, D966, D413, D417, D962, D967 · Number note:
  D971 is PR 210's; D972 appeared on no remote branch on 2026-12-07.
- **Scope.** The spec's piece 5 (API) needs pieces 3 (contract) and 4 (core). Piece 4 is built; pieces 2 and 3 are
  not. This is the part of piece 5 that can be built and tested without the contract: a passkey proof at
  `POST /v1/login`. Left for later parts: `/v1/sessions`, `/v1/link*`, removing a passkey, Home's gate and login,
  `passkey` in `login_methods` and `GET /v1/app`, the sign-up backup's `linkJwt` (its bytes are not defined, the
  spec's To confirm 22; refused, never dropped), the usage ledger's `first_time` mark, the gas table, the limits in
  the manifest, a staff command that clears a stop, the bot check.
- The choices:
  1. **A switch, off everywhere.** `PASSKEYS = "on"` on the API Worker, else every passkey proof is refused before
     it is read (`403 login_method_disabled`). Nothing writes the variable: not `gen-wrangler` (a test), not a
     manifest field. So nothing half-built is reachable in a deployed env. The manifest's own switch comes with
     piece 7.
  2. **The contract's two views, in assumed shapes.** `get_passkey_config` and `get_passkey` do not exist yet and
     the spec gives no JSON for them. The shapes are assumed in one file (`passkey/chain.ts`), read strictly, and
     anything else refuses the request. Piece 3 fixes them (To confirm 26).
  3. **The record is read on both RPC providers and they must agree** (the spec's "Verifier wiring"): the first two
     configured endpoints, side by side, no failover inside the read; a difference is `502
     passkey_record_unconfirmed`. With one endpoint configured, that one. The cost: an ordinary passkey sign-in
     needs both providers up, where a token sign-in needs one.
  4. **A 60-second margin on both sides of the proof's end time.** The contract judges it against the block's time,
     seconds after the API's check; a proof at either edge would pass here, fail there, cost gas and count as a
     mismatch.
  5. **The limits' figures** (in code, `passkey/limits.ts`, until the manifest carries them): first-time identities
     10 an hour per IP address across apps, 100 an hour and 500 a day per app, the alarm at 80% of the hour;
     mismatches 3 an hour per IP address (then the address is refused for an hour), 5 an hour per app (then the app
     is stopped). The spec says "a handful"; these are the build's numbers.
  6. **The stop holds until staff clear it** (a row in `passkey_relay_stops`; today a D1 statement,
     `operations.md`), as the spec says ("until someone looks"). It does not lift by itself.
  7. **What counts as a mismatch is provisional and errs wide:** any refusal in the signer's own receipt except a
     link state, a session key in use and a pause. The contract's passkey panic texts are not written; when they
     are, this becomes their list. Until then a refusal that was not the verifier's can count.
  8. **`passkey_seen` stores a hash only** (of the app id and the key's fingerprint, under its own domain string):
     no fingerprint, `sub`, credential id or key. The key is public on chain, but the table then says nothing about
     who signed in where to someone who reads only D1.
  9. **The first-time count is taken just before the relay, before the app's own quota,** and given back only if
     the quota then refuses (nothing was relayed). A proof the contract refuses stays counted, as the spec says.
  10. **The refused-request memory's key** for a passkey request: method, scope, `cred`, the key's fingerprint and
      the nonce (the spec's four, plus the fingerprint, so two passkeys that share a credential id never share an
      entry).
  11. **`@hana-id/core/passkey`** is a workspace-only export of the core module's source (`package.json`
      `exports`, not `publishConfig.exports`; the published build still leaves `src/passkey` out).
  12. **Two security event kinds**, `passkey_first_time_high` and `passkey_verifier_mismatch` (migration 0039
      rebuilds `security_events` as 0037 did), each with a playbook.
- The four leftovers of the core piece's review: the CPU measurement (the spec's To confirm 25: warm checks fit the
  free plan's 10 ms with a wide margin; an isolate's first ES256 check, 10 to 25 ms on a laptop, does not fit that
  figure alone and rests on Cloudflare's stated allowance for occasional overruns, to be confirmed on a deployed
  free-plan Worker; no paid plan is needed); the stale "(WebCrypto)" in the spec's Flows step 6 corrected; a guard
  test on noble's verify options (`packages/core/test/passkey-noble-guard.test.ts`); the Wycheproof and proof
  vectors run inside workerd (`apps/api/test/passkey-workerd.test.ts`).
- **For the Tech Lead to decide** (asked here; **answered 2026-12-07, see "The Tech Lead's decisions" below**): the limit figures (5); whether
  a stop should also lift by itself after a time (6); whether the first ES256 check should be moved to Worker
  startup now or only if a deployed run shows it is needed (To confirm 25); whether the both-providers rule for the
  record is worth its cost in availability (3).
- **After the security review of PR 213 (2026-12-07; the reviewer's finding M1 and its relatives; none needed a
  decision).** The reviewer made any app's passkey sign-in stop for everyone: a valid registering proof with a
  session ending 1.5 s ahead passed the API, the contract refused it on the block's time ("Session expiry must be
  within 24 hours"), that counted as a mismatch, and six requests sent at once from one address all passed the
  address's block before any was recorded. Changed:
  13. **A passkey session ends at least 60 s from now and at most 24 h less 60 s** (the API refuses otherwise;
      token logins keep their rule).
  14. **A mismatch is a refusal that is none of the contract's refusals of today** (choice 7 narrowed): a list
      generated from the contract's source (`apps/api/scripts/signer-panics.ts` →
      `src/passkey/signer-panics.ts`), held current by a test. The session's times, the registry and login-method
      refusals, link states and a pause never count. When the contract's passkey check exists, its refusals become
      the list, and must not simply be added to the generated one.
  15. **Open-relay slots**: every passkey relay takes one per address (3) and per app (20) before it is sent, kept
      only by a mismatch. One address gets at most 3 mismatches an hour however it times its requests.
  16. **The stop and the address's block are checked before the chain is read.**
  17. **A waiting passkey address counts 60 s after its time.**
  18. **A passkey sign-in writes no wallet directory row and gets no Support ID** (choice 8 made true: the
      directory keeps a `sub` in clear; its passkey part is a later piece of the spec).
- **For the later `apps` rebuild** (`passkey` in `login_methods`): `passkey_seen` and `passkey_relay_stops` both
  `REFERENCES apps (id) ON DELETE CASCADE`. A rebuild that drops and re-creates `apps` with foreign keys on would
  delete every stop and every seen row: it must keep them (as the earlier rebuilds kept their dependants: foreign
  keys deferred or the rows copied out and back), and its test must hold a stop row across the migration.
- **After the automated review of the second push (2026-12-07; a denial of service, real).** A slot (15) was an
  hourly count given back only on the handled paths: a request cancelled mid-relay, or an evicted Worker, left it
  taken until the hour ended, so abandoned requests from seven addresses could hold an app's 20 slots and block its
  passkey sign-in for everyone. Changed:
  19. **A slot is a lease, settled on every path** (`RateLimiter.lease` / `unlease` / `holdLease`;
      `settledPasskeyRelay`): unsettled, it frees itself. The chain "relay, settle, record a mismatch" is handed to
      `waitUntil` before it is awaited, a throw settles it as no verdict, and the mismatch's record runs in that
      chain (so a hang-up does not lose it while `waitUntil` runs, about 30 s). A recorded mismatch keeps the
      address's slot for an hour from the mismatch (was: the rest of the clock hour).
- **After the reviewer's re-check at `5c12ba7b` (2026-12-07; L1 to L3).** The first lease was 90 s from the
  request's start, called "the relay's 60 s time limit and half again". That was wrong twice: 60 s is only the
  outcome wait, checked between polls (the broadcast and each poll can take 20 s per endpoint over up to three
  endpoints, a dropped or stale-nonce transaction gets a second attempt, a claimed relay a second key: minutes in
  the worst case), and the lease started before the slot was taken. The reviewer took 3 slots, moved the clock 91 s
  and took 3 more with the first still open. Changed:
  20. **A passkey login's relay has an overall deadline: 150 s from the reserve** (`PASSKEY_RELAY_DEADLINE_MS`,
      passed as `notAfterMs` through `relay()` to the relayer object). Nothing starts after it (first send, retry,
      failover to the next key), and the wait behind a copy, the broadcast's answer, the outcome wait and each poll
      are cut to fit; the handler has its answer 5 s after it at the latest. **The lease is 180 s from the moment
      the slot is taken** (150 + 5 + 25 for the settle). Why 150: one attempt at its slowest ordinary pace is 20 s
      for the broadcast on one endpoint and 60 s of outcome wait; 150 s leaves room for the one retry a dropped
      transaction is allowed, where 90 s would have cut retries that succeed today. **No other caller passes a
      deadline** (Google and email logins, owner actions, Home, the NEAR relay): for them the relayer is called
      with the same five arguments and takes the same paths, tested. Bound: at most 3 passkey relays waited for
      per address and 20 per app at any moment.
  21. **The gap that remains:** a relay that answers after a caller hung up and `waitUntil`'s allowance (about
      30 s) ran out is never settled (its slots free at the lease's end) and a mismatch it ended in is not
      recorded. Recording it from the relayer object was not built (the object knows neither the app, the address
      nor what a mismatch is); `security.md` "Slots nobody settles" states the gap and its bound. A follow-up.
      (Added 2026-12-07, after the merge's re-check: the same holds for a relay that ends in the deadline's
      `timeout` after its transaction was sent. It is settled as "no verdict", so a refusal when the transaction
      lands later is never recorded. One follow-up for both, a queue the relayer writes and the API reads: due
      before mainnet, by the Tech Lead's decision T8.)
  22. **The generated list of today's refusals also reads `Err("…")` texts** that reach `env::panic_str(&err)`
      (`oidc.rs`: "JWT must have three parts", "Invalid token signature" and ten more), which the first generator
      missed, so they counted as mismatches.
  23. **The event's `stopped` is true only when that call wrote the stop** (it was true whenever the threshold was
      passed, even with a stop already in force and no row written).
  24. **For the piece-3 branch** (also in the spec's "Before the switch goes on"): test `login.ts` end to end with
      a non-empty `PASSKEY_VERIFIER_PANICS`; never reuse an existing refusal text for a passkey refusal.
- **The Tech Lead's decisions, 2026-12-07** (the Tech Lead's own, not the build's; asked after the review of PR 213,
  answered "agreed" to the four questions and "ok" to the wording; built in the same branch). They replace choices
  5 and 6 and settle the questions above:
  - **T1. The brake alerts; it stops nothing until the contract piece exists.** Until piece 3 the automatic path
    writes no `passkey_relay_stops` row: a mismatch is an event (`overThreshold` from the fifth for an app in a
    clock hour) and nothing else for the app. After piece 3 it stops only on the contract's **own passkey
    refusals**, a positive list of the verifier's panic texts fixed in that piece, and the stop **lifts by itself
    after an hour**. Built now so that the later change is the list alone: `PASSKEY_VERIFIER_PANICS` in
    `passkey/limits.ts` (empty; a test holds it so), a count of listed refusals of its own, and `expires_at` on the
    stop's row (migration 0039, which no env has applied, was edited for it). A stop a person writes has no end and
    is never replaced by an automatic one; the table and that stop work today. The per-address block after three
    mismatches stays. Following from it, in the build: a mismatch no longer keeps the app's open-relay slot (20
    kept slots would have been a stop by another name); it keeps the address's.
  - **T2. New passkeys per network address: 30 an hour** (was 10; an office or a mobile network shares an
    address). Per app 100 an hour and 500 a day stay, **to be confirmed with each partner at onboarding**.
  - **T3. Two NEAR RPC providers must agree on a passkey's record: kept** (choice 3). Two reliable providers are
    chosen before the switch goes on in an env; sandbox-dev's second is the rate-limited public testnet RPC
    (`operations.md` "Passkey brakes", the spec's "Before the switch goes on").
  - **T4. The first ES256 check is made at Worker startup, now** (`passkey/warm.ts`): one known-answer check in
    global scope, inside the startup budget. A failure never stops the Worker: it is logged once
    (`passkey_warm_failed`) and the first real check pays as before. The build's choice inside T4: it runs **only
    where `PASSKEYS` is on**, read at startup from the runtime's module-level `env` (`cloudflare:workers`), because
    that was one line and keeps every env of today, all with the switch off, at no added startup cost; a test shows
    that `env` holds the Worker's bindings at module scope. Re-measured (the spec's To confirm 25): startup check 14
    to 28 ms, a request's first check then 0 to 2 ms (one sample of 15 ms on a loaded laptop). A deployed free-plan
    run is still the confirmation.
  - **T5. The wording.** Five sentences changed as the Tech Lead wrote them: "We couldn’t confirm this passkey just
    now, try again"; "We couldn’t read this passkey just now, try again"; "This passkey sign-in was made for a
    different sign-in attempt, start again"; "The passkey sign-in has the wrong time, check the device clock and
    start again"; "Passkey sign-in is paused for this app, try again later or use another way to sign in". The other
    eleven messages and the two staff titles are approved as built.
  - **T6. One deploy, one apply** (the Tech Lead, the same day): the deploy waits for this change, so 0039 ships in
    the same remote `migrations apply` as 0036, 0037 and 0038 (`operations.md` "Longer stay-unlocked limits": the
    combined steps list all four, with each one's checks; the deploy gate names 0039).
  - **T7. The three later sentences: approved as built** (the Tech Lead, 2026-12-07, "ok"): "Too many passkey
    sign-ins from this network at once, try again shortly", "Too many passkey sign-ins for this app at once, try
    again shortly" (`429`, `reason: "passkey_busy"`), and the `400` for a passkey session's end ("expiresAtMs must
    be at least 1 minute and at most 23 hours 59 minutes from now for a passkey sign-in").
  - **T8. The unrecorded-mismatch gap: accepted for testnet, the fix due before mainnet** (the Tech Lead,
    2026-12-07, "yes"). Both cases of 21: (1) a passkey relay that answers after the caller hung up and
    `waitUntil`'s allowance (about 30 s) ran out; (2) a relay ended by the 150 s deadline after its transaction
    was sent, settled as "no verdict", whose later refusal is never recorded. Accepted because passkeys are off
    until the contract piece exists, no funds are at risk (the contract still refuses), the cost is relayer gas
    inside the app's quota, and an outsider cannot make a relay slow. The fix, **due before mainnet**: the relayer
    writes late outcomes to a queue the API reads and records. Tracked in the spec's "Before the switch goes on"
    (line 7) and in `roadmap.md` "Later".
- **A question raised by 13, answered:** token logins accept a session that ends any time after the Worker's "now"
  and up to 24 h plus 5 minutes ahead, while the contract refuses one not later than the block's time or more than
  24 h after it. The same margins would save the relayer the same paid refusals there, but would change what Google
  and email logins accept; not changed in this branch. The Tech Lead decided "yes" on 2026-12-07: **D973**
  (branch `fix/session-expiry-margins`). Since D973 the rule and its sentence are every sign-in method's: the
  passkey-only check of 13 and the "…for a passkey sign-in" ending of T7's third sentence are gone with it.
- **Still open:** the fix for the unrecorded-mismatch gap (21; accepted for testnet and due before mainnet, T8),
  and everything in the spec's "Before the switch goes on".
- 2026-12-08: migration 0039 and this API are **on sandbox-dev** (`develop` @ `11f0c820`), with the switch still off
  (`PASSKEYS` set nowhere): `passkey_seen` and `passkey_relay_stops` exist and are empty, and `security_events`' CHECK
  lists `passkey_first_time_high` and `passkey_verifier_mismatch` (`operations.md` "What sandbox-dev runs").
- 2026-12-16: the fix for 21 (T8) is **built** on `feat/passkey-late-relay-outcomes` (D1097, not merged): the relayer
  queues the failure in D1's `passkey_late_outcomes` (migration 0051), the API's minute cron records it.
- 2026-12-09 (branch `feat/passkey-p5-next`, not merged, not deployed; piece 5's second part): **the staff commands
  for a stop are built**, the scope's "a staff command that clears a stop": `passkey:stop:list`, `passkey:stop:set
  --app <app> [--yes]` and `passkey:stop:clear --app <app> [--yes]` in the admin CLI (`scripts/lib/admin-passkey.ts`,
  `scripts/test/admin-passkey.test.ts`; `operations.md` "Passkey brakes"; the playbook `passkey-verifier-mismatch`
  steps 3 and 4 name them). They do what the three statements `operations.md` gave did, and no other write; the
  hand statements are the unguarded equivalents, not the same text (the commands' clear is a guarded `DELETE`, both
  writes end in `RETURNING`, and `stopped_at` is the operator's clock where the hand statement used the
  database's). The build's
  choices, each the conservative one: the app is looked up first and a deleted app refused; a write is a dry run
  until `--yes`; a person's stop already in force is not written again (its first time stays); `set` puts a
  person's stop in place of an automatic one, live or ended (the reverse of the API's rule, which never lets an
  automatic stop replace a person's); `clear` deletes only the row it read (the app, its time and its end in the
  statement), so a stop written in between stays and the command says nothing was cleared; "in force" is the API's
  own test, and a test reads the API's statement from `limits.ts` to hold the two equal. **Not chosen here, asked
  of the Tech Lead:** whether a staff stop and its clear write a row in `app_changes` (which the partner's console
  shows, in words that would be new) with a `--reason`. They write none today, as the hand-typed statement wrote
  none; recommended: yes, before the switch goes on in an env partners use (`passkey-spec.md` "Before the switch
  goes on" line 4). What is still left of piece 5, and what each item waits for, is in the spec's build plan.
  *After the review of PR 291 (2026-12-09, at `6fd047dd`: ready to merge, three lows, all taken):* `clear` accepts
  an app deleted since its stop was written (deletion is soft, the row stays; `set` still refuses, `list` marks the
  row "(deleted app)" and does not count it in force); against the local database each command says the deployed
  API is not affected and to run again with `--remote`, in place of "from the next request"; the wording above
  about the three statements. Checked the same day through the real CLI on a local D1 (never `--remote`): wrangler
  returns the `RETURNING` rows of the insert and of the delete, so set, list and clear work as the tests say. The
  `app_changes` row with a required `--reason` stays **open**: builder, reviewer and coordinator recommend it; it
  waits for the Tech Lead's word on what the partner reads, and is not built.
- 2026-12-09 (branch `fix/signer-panics-scan`; found in the contract's passkey piece 2, `passkey-spec.md` "To
  confirm" 29 on that branch): **14's generated list was short.** `scripts/signer-panics.ts` stopped reading each
  file at its first `#[cfg(test)]`, which in `lib.rs` is the `mod test_rsa;` declaration near the top, so the
  refusals written in `lib.rs`'s body were missing. It now reads the contract's module tree from `lib.rs` and cuts
  each `#[cfg(test)]` item on its own (a `mod tests;` declaration, whose file is then not read, an inline
  `mod unit { … }`, a test `fn`); any other `cfg`, a `#[path]` module, a module with no file, or a `#[cfg(test)]`
  on a match arm or a field makes it throw. `assert!` / `require!` messages are now taken with its lexer: the old
  pattern refused a `;` in the condition, so `assert!(e.entry != [0u8; 32], "An entry can't be all zeros")` in
  `fingerprints.rs` was missed too (found in this branch's review). Nine texts joined the list: `Invalid aud`,
  `Only the owner can do this`, `Too many sponsors`, `Too many shared clients`, `Duplicate shared client`,
  `Too many console audiences`, `Duplicate console audience`, `Attached deposit doesn't cover storage: need` (all in
  `lib.rs`'s body) and `An entry can't be all zeros`; none left it. No behaviour changes where anything runs
  (`PASSKEYS` is set nowhere and the contract has no passkey check); with the switch on, these nine would no longer
  count as mismatches, which is what 14 meant. Not a new decision: the fix of 14's list. A test now reads the
  contract a second way, line by line, with its own way of finding texts (every string literal on a line naming a
  refusal, outside test code, must be listed or on its short list of non-refusals with a reason), and fails if one
  is missing from the list or a test-only text is in it.
- Address impact: **none.** The identity rule, the challenge forms and the proof's bytes are the core module's,
  unchanged (the vectors file's hash is as it was); nothing here derives a path or a key.

