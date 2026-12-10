### D1003. The API's list of the contract's passkey refusals is generated from the contract; a mismatch is exactly a listed text; the two refusals about time are left out; the automatic stop is on
- Date 2026-12-09 · Status: **built as D972 and the spec's "To confirm" 26 and 29 set out; one choice (the time
  refusals) made from the two the spec offered, for the Tech Lead to confirm** · Built:
  `apps/api/scripts/passkey-verifier-panics.ts` (new generator), `apps/api/src/passkey/verifier-panics.ts`
  (generated), `apps/api/src/passkey/limits.ts`, `apps/api/src/passkey/signer-panics.ts` (regenerated: the
  contract's new texts), tests `apps/api/scripts/test/passkey-verifier-panics.test.ts`,
  `scripts/test/signer-panics.test.ts`, `test/passkey-login.test.ts`; `packages/playbooks/src/incidents.ts` · Docs:
  `api.md`, `security.md` "Passkey proofs at the API", `operations.md` "Passkey brakes", `playbooks.md`,
  `passkey-spec.md` · Relates to D972, D1001.
- `PASSKEY_VERIFIER_PANICS` was empty "until the contract piece writes them", and filling it "is the whole change
  that turns the automatic stop on" (the Tech Lead, 2026-12-07). It is now the 37 texts of `Refusal::message`
  (38 refusals, two share a text), read from `webauthn.rs` by a generator that throws on any arm it cannot read,
  **less two**: "The passkey proof has expired" and "The passkey proof expires too far ahead".
- **Why those two are out.** The spec ("Before the switch goes on" 2) left it to piece 3: a passkey relay may run
  150 s while a proof needs only 60 s left when the API takes it, so a slow relay alone can land a good proof after
  its end, and "that refusal must never count as a mismatch": either the texts stay out, or the proof's margin
  becomes longer than the relay's deadline. Keeping them out changes nothing a user sees; the other way would refuse
  sign-ins with under 150 s left. To confirm.
- **`isPasskeyVerifierMismatch` is now "the text is listed"** (it was "none of the contract's other refusals").
  A text the API does not know counts as nothing. The cost: after a contract change to a passkey refusal, an API
  with the old list misses real mismatches until it is regenerated; the tests fail on the branch that changes the
  contract, and the deploy order is API first.
- **The generated list of every other refusal stays** (`signer-panics.ts`, PR 288's generator): a test shows the
  two lists share no text and that no text of one sits inside a text of the other.
- **The stop was tested through the login handler** as the spec asked: five listed refusals, the row and its end,
  503 for everyone, another app unaffected, the lift at the hour.
- Nothing of this runs anywhere: `PASSKEYS` is off in every env.
- **2026-12-09, after the security review of PR 292: two more texts are left out, 33 count.** "The client data
  names a web address that is not allowed" and "The authenticator data names another passkey domain" depend on the
  contract's address list, which the API reads through a cache of up to 60 s (`PASSKEY_CONFIG_TTL_MS`): for a minute
  after the owner removes an address, an isolate accepts a proof for it that the contract refuses. Counted, an
  owner's own removal could block addresses and stop the app. They are `PASSKEY_STATE_REFUSALS` in `limits.ts`;
  such a refusal still drops the cached read (`login.ts`), so the next proof is judged on the list in force. The
  generator still writes all 37; the filter and its tests are in `limits.ts` and `passkey-login.test.ts`.
- **2026-12-09, after the re-check of PR 292: an address refusal is settled by a second look, not dropped.** Left
  out silently, a real difference between the TypeScript and Rust checks of the web address or the passkey domain
  would produce exactly these two texts and look like ordinary failed sign-ins. So after such a refusal the API
  looks at the contract's list again (`passkeyAddressVerdict`, `chain.ts`). **Counted as a mismatch** (the same
  event, block and stop as the 33) only when there is no doubt: the API had accepted the pair from the list in
  force (not as a waiting addition just past its margin); the first two RPC providers are each asked on their own;
  each answers from a block at or after the block the refused receipt ran in (the outcome's receipt `block_hash`,
  now carried on the relay result as `failedBlock`; blocks compared by their header times); the two lists are the
  same; and the pair is in force in both. **Everything else is uncounted but written**: a
  `passkey_verifier_mismatch` event with `counted: false` and a `reason`, and an error log line
  `passkey_address_refusal`. Reasons: `address_not_in_force`, `address_newly_in_force`,
  `address_list_unreadable`, `address_list_one_provider`, `address_list_disagrees`,
  `address_read_before_refusal`, `address_refusal_block_unknown`.
  - *Why "at or after the refusal's block" and two providers* (the automated security review of the first
    version, which read once from one provider): a read from a node that is behind, or one that raced the owner's
    removal, shows the list as it was before the refusal, and an honest removal would have been counted and could
    have stopped the app. A list at or after the refusal's block that still holds the pair in force means the
    contract refused an address its own list held; the owner can't have dropped and restored it in between,
    because an addition waits the governance delay (on an env whose delay is zero, a developer's, a drop and a
    restore inside two blocks could be read as a mismatch).
  - *The verdict is reached before the slot is settled* (same review): `settledPasskeyRelay` now awaits the
    verdict and only then settles the address's open-relay slot, so a confirmed address mismatch keeps the slot as
    every other mismatch does, and side-by-side refused proofs from one address can't outrun the 3-an-hour rule
    through this path. A doubt gives the slot back.
  - *"Accepted from the list in force" is said by the verifier of its own read* (same review, third point):
    `verifyPasskeyLogin` returns `pairInForce` from the one read it judged the proof against
    (`passkeyOriginsRead`, both lists copied from one cached answer at one moment). The first version asked the
    shared cache again after the verification; another request, or a refusal dropping the cache, could change
    what that saw, and a mismatch could be missed or a matter of time counted. The shared cache is never asked
    for this.
  - *An env with one RPC provider never counts an address refusal* (`address_list_one_provider`): one node's word
    is not taken. sandbox-dev has fallbacks; a mainnet env must (mainnet-readiness 4.28).
  - *No new event kind*: `security_events.kind` has a CHECK constraint, so a new kind is a table-rebuild
    migration with its ledger check, console words and admin mapping. The uncounted form of the same alarm, told
    apart by `counted: false`, needs none. The coordinator suggested a kind named `passkey_address_refusal`; that
    name is the log line's.
  - **2026-12-09, follow-up to the final re-check of PR 292 (branch `feat/passkey-address-verdict-retry`).**
    1. *One retry when a provider is behind.* With one read, a fallback provider that habitually trails by a block
       would make every real address difference `address_read_before_refusal`, uncounted. On that doubt alone the
       API waits about a second (`addressVerdictTiming.retryWaitMs`, one NEAR block) and reads both providers once
       more; still behind, the doubt stands. Never a third read. The whole look, retry included, ends at 20 s
       (`deadlineMs`) as `address_list_unreadable`, because the address's slot is held meanwhile and its lease
       leaves 25 s for the settle.
    2. *Does a failed receipt carry `block_hash`?* Nothing in the repo relied on it before (only
       `transaction_outcome.block_hash` was read, in `relay-billing.ts`). Established on a real node:
       `apps/api/test-sandbox/stamps.test.ts` now asserts that a failed receipt's outcome has it, in the
       broadcast's answer and in a `tx` read at the relay's wait level, and that the block reads back (nearcore
       2.13.4). Not established, and not possible without a live call: that each hosted provider passes it
       through. Marked to check in `operations.md` ("Upgrading the signer to v6", before `PASSKEYS` goes on) and
       mainnet-readiness 4.29. Without it every address refusal is `address_refusal_block_unknown`.
    3. *Alerts.* The admin feed emails every security event not yet notified, to the security alias and the org's
       contacts, so each uncounted row would have been a mail to the partner for a minute after an owner removal.
       Chosen: every uncounted row stays in the list; the first of an app in a clock hour is left for the feed
       and the rest of the hour are written with `notified_at` set (one alert per app per hour; if the count can't
       be read the row is left for the feed); and the feed sends an uncounted row to the security alias only
       (`apps/admin/src/feed.ts`, as `label_blocked`). *After the review of PR 295:* the hour's one alert is per
       app AND per reason (`uncountedAlertLimit`), so a harmless first row (`address_not_in_force` after an owner
       removal) does not silence a more telling one (`address_list_disagrees`, `address_read_before_refusal`) for
       the rest of the hour: at most seven such mails per app per hour. Not chosen: no alert at all, which would leave a real
       difference that ends in a doubt to be found only by someone reading the list.
    4. *A settle after the lease ended.* The slot's lease is 180 s from the take. A settle that lands later: "no
       verdict" does nothing (`unlease` of an ended lease); a mismatch still takes the address's slot for an hour
       from that moment (`holdLease` writes it held or not) and is recorded and counted as usual. In between the
       address had its slot back, so more relays from it could start: the cost of a lease that frees itself, and
       bounded by the 20 s above in the ordinary case. Tested.
  - Tests (`passkey-login.test.ts`): counted when in force on both; the owner's removal; waiting again; newly in
    force; each doubt, four times from one address without a block or a stop; a read at exactly the refusal's
    block; the cache dropped or replaced while the relay is in flight (both ways round); six at once from one address; the slots held while the second look is still being read; a doubt giving
    the slots back.
- Address impact: none.

