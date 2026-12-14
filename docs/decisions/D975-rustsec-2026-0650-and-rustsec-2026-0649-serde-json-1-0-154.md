### D975. RUSTSEC-2026-0650 and RUSTSEC-2026-0649 (serde_json 1.0.154) are triaged until 2026-12-15, not fixed today: the code they are about is not compiled into any build here, and the only fixed release, 1.0.157, is inside the 7-day release age; serde_json moves to it on or after 2026-12-14 03:08 UTC
- Date 2026-12-08 · Status: **the Tech Lead chose this, 2026-12-08** ("yes" to option 1 of three: triage and go on with
  the sandbox-dev deploy, keep the 7-day rule, update on or after 2026-12-14; the others were holding the deploy until
  then, or an exception to the release age) · Built: branch `fix/serde-json-advisories`, from `next` @ `93ec6fc8`,
  merged with `next` @ `94238660`, not merged, nothing deployed: `scripts/dep-audit-allow.json` (two entries) · Docs:
  `security.md` (OPER-9), `operations.md` ("Dependency advisories"), `roadmap.md` (a row under "Now") · Relates to
  D451 and D454 (the audit and its allow list), D948 (an advisory fixed rather than triaged), D966 item 1 (the
  release age applied to crates), D969 (the pending upgrade and its recorded hash), the reviewed demo contracts
  (`packages/core/src/reviewed-near-calls.ts`) · Number note: D976 is reserved for another change started the same day.
- **What was found.** `pnpm verify --full` on `develop` @ `61d3185d` failed on 2026-12-08 at "dependency advisories":
  two advisories published 2026-12-06 against serde_json 1.0.154, in all five Cargo.lock files.
  - RUSTSEC-2026-0650 (upstream issue serde-rs/json#1383), denial of service. With the `raw_value` feature, decoding
    a `serde_json::Value` treats an object whose key is `"$serde_json::private::RawValue"` as a raw value and decodes
    the string under it again with a fresh 128-level depth limit. Nested again and again, a modest input overflows the
    stack. Fixed in 1.0.157 or later.
  - RUSTSEC-2026-0649 (serde-rs/json#1382). Decoding a `RawValue` from a `Map<String, Value>` skipped the check that
    it holds exactly one valid JSON value, so code that writes that `RawValue` into a larger JSON text could be made
    to add fields. Fixed in 1.0.157 or later.
- **Exposure: none, in any build.**
  1. Both paths exist only with serde_json's `raw_value` feature. In 1.0.154 the re-parse is behind
     `#[cfg(feature = "raw_value")]` (`src/value/de.rs:131-134`, `Value`'s `visit_map`; the key check at `1364-1365`
     and `1378-1379`; `src/de.rs:1284` and `1726-1729`), and `RawValue` itself exists only with it
     (`src/value/mod.rs:108-110`, `src/lib.rs:440`). Without the feature the key is an ordinary map key.
  2. No build here turns it on. `cargo tree -e features -i serde_json`, with `--target wasm32-unknown-unknown` and
     with `--target all` (dev-dependencies included), names `raw_value` 0 times in all five crates. The features on
     are `std`, `alloc` and `default`, plus `preserve_order`/`indexmap` in the four contract crates. Existing wasm
     build fingerprints agree (`["default","std"]`).
  3. Nothing uses `RawValue`: none in the repo's Rust or `Cargo.toml` files, and none in near-sdk or near-sdk-macros
     (5.30.2 and 5.24.0). So nothing writes a `RawValue` into JSON, and 0649 has nothing to act on.
  4. Where hana-signer reads JSON a caller chose:
     - Every method's arguments: near-sdk's generated `serde_json::from_slice` into typed structs. Unknown fields
       are skipped by `ignore_value`, which keeps its stack on the heap rather than recursing.
     - The compact token's header and claims (`oidc.rs:113-114`). `Header` and `Claims` hold no `Value`.
     - The JSON-form token, its claims and each protected header (`oidc.rs:129`, `136`, `139`). The only `Value` is
       `crit: Option<Value>` (`oidc.rs:73`). It is decoded with the normal 128-level limit, and any `crit` is
       refused (`oidc.rs:140`). Tokens are capped at 7,168 bytes (`oidc.rs:15`).
     - The MPC's answer is never decoded: `derive_with` returns the MPC promise itself (`sessions.rs:366-375`), and
       `PromiseOrValue<Value>` (`sessions.rs:160`) is only the call's declared type.
     - The one callback, `on_updater_key_added` (`governance.rs:247-251`, `#[private]`), reads only whether the
       promise succeeded.
     - mock-mpc, the guestbook and the stamps take no `Value`.
  5. Had the feature been on, a stack overflow in a NEAR contract is a wasm trap. The receipt fails, nothing it
     changed is kept, and whoever signed the transaction pays the gas burnt. Our relayer would only pay for tokens
     the API has already verified (`apps/api/src/login-token.ts:69`, `owner-actions.ts:72`), counted against the
     app's quota after those checks and behind per-IP limits (`security.md`, the relay quotas, `appQuota`, D100).
     Google or our issuer signs the header, so a relayed token can't carry crafted nesting. A direct caller pays
     their own gas, and the 7,168-byte cap leaves room for far fewer layers than the roughly 127 KB the upstream
     report needed. No state change or skipped check is possible.
  6. The TypeScript side has no Rust crate. `git grep serde_json` outside `contracts/` and `docs/` finds nothing
     (`legacy/` included), and the five contract crates are the repo's only Cargo projects.
  - Severity in plain words: none on testnet today, and none for mainnet as built. It would matter only if a
    dependency added to a contract later switched `raw_value` on (Cargo turns a feature on for the whole build).
    **Re-check `cargo tree -e features -i serde_json` for `raw_value` whenever a contract gains a dependency.**
- **Why it isn't fixed today.** The repo keeps new releases out for 7 days (`minimumReleaseAge` in
  `pnpm-workspace.yaml`), and D966 item 1 applied that to crates (near-sdk 5.31.0 waited). 1.0.155 and 1.0.156
  (2026-12-06) don't fix either advisory. 1.0.157 was published on 2026-12-07 at 03:08 UTC by dtolnay, the
  maintainer who publishes every release. Its crates.io checksum `debc07d7…7eb9cc` matches the downloaded crate, and
  its recorded commit `fb0e0849` is the one tag `v1.0.157` points to. It turns 7 days old on 2026-12-14 at 03:08 UTC.
  The diff from 1.0.154 was read in full (about 370 lines without tests) and holds nothing unexpected:
  - the `RawValue` check when one is built, and the refusal of a nested raw value: the two fixes;
  - the bool map-key fix (below);
  - unreachable lines removed from `ignore_value`;
  - `Display for Value` buffered in 128 bytes;
  - a test-only API moved into a trait (`arbitrary_precision` only);
  - a `build.rs` that writes two small generated files into `OUT_DIR`, no network access and no new dependency;
  - `trybuild` (a test-only dependency) 1.0.108 → 1.0.125.
  `cargo update -p serde_json --precise 1.0.157 --dry-run` in hana-signer moves serde_json alone.
- **Decision.** Both ids go in `scripts/dep-audit-allow.json` for all five lockfiles, `reviewBy` 2026-12-15. The
  file has one `reviewBy` per entry, so the demo contracts' two places carry the earlier date too, for now. The audit
  then reads 28 advisories, 28 triaged, 0 failing. The sandbox-dev deploy goes on, and the pending governed upgrade
  keeps its reviewed hash `2Vv9ihzaKq1fWbP3isJgTtZJy8cJjUEg2PkVc7rUCKB3` (D969). That upgrade has not been proposed
  on chain: `operations.md` says the live contract changes only at the next governed upgrade.
- **Follow-up, due on or after 2026-12-14 03:08 UTC and before 2026-12-15 ends** (the entries expire then and
  `verify --full` fails):
  1. Run `cargo update -p serde_json --precise 1.0.157` in `contracts/hana-signer`, `contracts/mock-mpc` and
     `contracts/integration-tests`, nothing else moved.
  2. Rebuild hana-signer the reviewed way and record its **new code hash** where `2Vv9ihza…` is recorded today:
     `contract-interface.md` ("Gas and size after the toolchain step") and D969's "Measured" line. If the earlier
     upgrade was already proposed or executed by then, the new build is a later governed upgrade of its own.
  3. Remove those three lockfiles from both entries, and set the remaining two (guestbook and stamps) to
     `reviewBy` 2026-12-31.
- **Why the guestbook and the stamps stay on 1.0.154.** Their `Cargo.lock` files are pinned by sha256 in
  `packages/core/src/reviewed-near-calls.ts` (`REVIEWED_NEAR_CONTRACTS`). Their sandbox-dev copies are locked with no
  access key, so that code can never change. A new lockfile would break the reviewed rebuild's match with what runs
  on chain, and the advisories don't reach them (above). Moving them would be a new review and new accounts, not
  this change.
- **A third serde_json advisory, not yet numbered.** In the advisory database as `RUSTSEC-0000-0000`
  (serde-rs/json#1364, 2026-12-06): decoding a map with `bool` keys (`HashMap<bool, …>`) from JSON text can build an
  error message that isn't valid UTF-8 (undefined behaviour). Fixed in 1.0.156 or later, so 1.0.157 covers it. It
  doesn't apply here: no contract decodes a map with `bool` keys (`grep "Map<\s*bool"` finds none). cargo-audit
  doesn't report it yet. Once it has a number, before the follow-up, it needs the same triage, in the same lockfiles,
  with the same dates.
  2026-12-08, later: numbered RUSTSEC-2026-0659 and reported by cargo-audit; triaged the same way in D981.
- Rejected:
  - Holding the deploy until 2026-12-14. It isn't needed, because the code isn't in any build.
  - An exception to the release age for 1.0.157. It weakens a supply-chain rule for a bug that doesn't reach us.
  - Changing the demo contracts' lockfiles (above).
- 2026-12-08, after the deploy: the upgrade called pending above was executed on sandbox-dev the same day
  (`2Vv9ihza…`, D969's dated line). The follow-up's new build (step 2) is therefore a later governed upgrade of its
  own, with a new hash, recorded where `2Vv9ihza…` is.
- 2026-12-14, the follow-up done (branch `chore/contracts-serde-json-1-0-157`, from `next` @ `54b91303`): 1.0.157's
  crates.io record reads published 2026-12-07T03:08:15Z, checksum `debc07d7…7eb9cc`, not yanked; the update ran at
  about 03:35 UTC, past the 7-day age. Step 1 in hana-signer, mock-mpc, integration-tests and webauthn-probe (D1000's
  test-only crate, added 2026-12-09): serde_json alone moved in each, no transitive change; `raw_value` still on in
  none. Step 2: sandbox-dev moved on to v5 (`7VG1jN2v…`) on 2026-12-09 and the source is now layout v7, so the new
  build is the one the v5 → v7 upgrade carries: 724,329 bytes `--no-abi`, code hash
  `HFWuVq9Jb27GXgW22ZAFgtTHRNeWjkyreBv3VcsxapE`, recorded in `contract-interface.md` ("Changed in the removal
  upgrade") and `operations.md` ("Upgrading the signer to v7", step 3) rather than beside `2Vv9ihza…`, which is no
  longer the pending build. Step 3: the four lockfiles left all three entries; the guestbook's and the stamps' were
  renewed to 2027-03-31 (the date the review of 2026-12-11 set). `node scripts/dep-audit.mjs`: 21 advisories, 21
  triaged, 0 failing.
- Address impact: **none.** Nothing here changes a path, a key or a contract's code.

