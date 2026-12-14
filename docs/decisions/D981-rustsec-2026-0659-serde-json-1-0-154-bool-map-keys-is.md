### D981. RUSTSEC-2026-0659 (serde_json 1.0.154, `bool` map keys) is triaged until 2026-12-15 beside D975's two: no build here decodes a map keyed by `bool`, and the same 1.0.157 update on or after 2026-12-14 03:08 UTC fixes it
- Date 2026-12-08 · Status: **the Tech Lead chose this, 2026-12-08** (option 1 of the same three as D975: "go with
  1": triage and go on with the sandbox-dev deploy, keeping the 7-day rule and updating on or after 2026-12-14,
  given the search below found no exposure; the others were holding the deploy until then, or an exception to the
  release age) · Built: branch `fix/serde-json-advisory-0659`,
  from `next` @ `931fed7d`, not merged, nothing deployed: `scripts/dep-audit-allow.json` (one entry) · Docs:
  `security.md` (OPER-9), `operations.md` ("Dependency advisories"), `roadmap.md` (the "serde_json 1.0.157" row) ·
  Relates to D975 (the advisory it called "not yet numbered"), D451 and D454 (the audit and its allow list), D966 item
  1 (the release age applied to crates), D969 (the reviewed hash) · Number note: D978 is used by open PR 234.
- **What was found.** `pnpm verify --full` on `develop` @ `b231a999` failed on 2026-12-08 at "dependency advisories":
  RUSTSEC-2026-0659 (serde-rs/json#1364, published 2026-12-06) against serde_json 1.0.154, in all five Cargo.lock
  files. Decoding JSON text straight into a typed map keyed by `bool` (`HashMap<bool, …>`) builds an error message
  that is not valid UTF-8 when a key starts with a non-ASCII character: undefined behaviour. Going through
  `serde_json::Value` first is not affected. Patched in 1.0.156 or later; unaffected below 1.0.105. D975 noted it
  before it had a number.
- **Where the bug is, in 1.0.154.** The map-key decoder `MapKey::deserialize_bool` (`src/de.rs:2243-2276`) takes the
  key's first byte (`2249`), and for anything but `t`/`f` reads the rest of the key as a string for the error
  (`2267-2268`). The rest starts inside a character when the first was multi-byte. Whether that string is checked
  depends on the reader:
  - `from_str` (`StrRead`, `src/read.rs:744-749`) trusts its input is UTF-8 and builds the `&str` with
    `from_utf8_unchecked`: the undefined behaviour.
  - `from_slice` (`SliceRead`, `src/read.rs:614-615`) and `from_reader` (`IoRead`, `339-341`) pass the bytes through
    `as_str` (`903`), `str::from_utf8`, and return an ordinary "invalid unicode" error.
  - The path is reached only when the target's key type asks for a `bool`: `bool`, `Option<bool>` (`visit_some(self)`,
    `2284`) or a newtype around `bool` (`2300`). `deserialize_bool` is generic, so without such a key type it is not
    even compiled into a binary.
- **Exposure: none, in any build.** Evidence (commands run in the branch's worktree, 2026-12-08):
  1. The repo's Rust (33 tracked `.rs` files; the five contract crates are the only Cargo projects, `evm-delegate` is
     Solidity and `sputnik` holds JSON pins): `git grep -nP '(Map|Set)\s*<\s*(Option\s*<\s*)?bool\b' -- '*.rs'`
     finds 0. Every map or set type in the repo's Rust: hana-signer's `LookupMap`/`LookupSet` state (Borsh, never
     JSON), `Issuer.keys: BTreeMap<String, RsaKey>` (Borsh only, `issuers.rs:42`), the stamps' `LookupMap<AccountId,
     …>` (Borsh), and two unit-test helpers' `HashMap<Vec<u8>, Vec<u8>>` (test storage, never decoded from JSON). No type alias or generic
     type holds a map (the one alias is `IdentityKey = [u8; 32]`; the four generic structs take only a lifetime), and
     no `deserialize_with`, `#[serde(flatten)]` or hand-written `Deserialize`.
  2. Every dependency compiled into each build: `cargo tree --offline --locked --target wasm32-unknown-unknown -e
     normal` (hana-signer 84 crates, mock-mpc, guestbook and stamps 57 each; integration-tests is host-only) and
     `--target all -e normal,build,dev` (267, 360, 62, 226, 226), 482 name-and-version pairs in all. The five
     lockfiles hold 521 unique pairs: 516 from crates.io, all present in `~/.cargo/registry/src`, and 5 that are this
     repo's own crates (`hana-signer` 0.1.1, `integration-tests`, `mock-mpc`, `hana-guestbook`, `hana-stamps` 0.1.0;
     searched in item 1). Every compiled crate is among the 516, so nothing needs fetching. (The main session's first
     search counted 523 and 518; the 5 missing were these same workspace crates.) Searching all 16,301 `.rs` files of
     the 516 for a map or set keyed by `bool` or `Option<bool>` (single-line and across lines) gives 16 hits, all in
     tests: `enum-map` 2.7.3 `tests/`, `serde_with` 3.17.0, 3.24.0 and 3.25.0 `tests/serde_as/lib.rs`, and
     near-sdk 5.24.0 / 5.30.2 `src/store/index_map.rs` inside `#[cfg(test)]` (a Borsh `IndexMap<bool>` of values, not
     a map key). A dependency's tests are never compiled into a crate that depends on it. The only other
     `.deserialize_bool(` calls outside serde and serde_json are YAML and TOML deserializers (`serde_yaml`,
     `toml_edit`, host-only) forwarding to their own formats.
  3. Where JSON text is decoded in the wasm builds: the non-test `serde_json::from_*` calls among the 92 wasm crates
     are near-sdk-macros' generated code and hana-signer's `oidc.rs`; every other hit is in a `#[cfg(test)]` module or
     a doc comment (serde_with's `JsonString`, which calls `from_str`, is named only in near-sdk's doc comments).
     - Method arguments and callback results: near-sdk-macros 5.30.2 and 5.24.0 generate `serde_json::from_slice`
       (`impl_item_method_info.rs:122`, `attr_sig_info.rs:341`): the checked reader. Their target structs have no map
       field (item 1). The types they use from near-sdk (`AccountId`, `PublicKey`, `NearToken`, `Gas`,
       `Base58CryptoHash`, `Promise`, `PromiseOrValue`, `Allowance`, `CryptoHash`) are not maps.
     - hana-signer's tokens: `from_slice` for the compact token's header and claims (`oidc.rs:113-114`) and the
       JSON-form token's claims and protected headers (`136`, `139`); `from_str` once, for the JSON-form token itself
       (`129`), into `JwsJson { payload: String, signatures: Vec<JwsJsonSignature { protected: String, signature:
       String }> }`, no map. `ProtectedHeader.crit` is a `Value` (the unaffected path).
     - mock-mpc, the guestbook and the stamps decode only their method arguments (generated `from_slice`).
  4. Host and test builds: integration-tests and the unit tests decode checked-in fixtures and sandbox logs into
     `Value` or into argument structs (`OwnerAuth`, `SignatureProof`, `Input`), no map keyed by `bool`; they never
     ship.
  - Severity in plain words: none on testnet today, and none for mainnet as built. It would matter only if a contract
    later decoded a map keyed by `bool` with `from_str`. 1.0.157 removes the question.
- **Decision.** `RUSTSEC-2026-0659` goes in `scripts/dep-audit-allow.json` for all five lockfiles,
  `reviewBy` 2026-12-15, in the shape of D975's entries. `node scripts/dep-audit.mjs` then reads 33 advisories, 33
  triaged, 0 failing (all three serde_json ids in all five lockfiles). The release age is unchanged.
- **Follow-up.** D975's, unchanged: on or after 2026-12-14 03:08 UTC and before 2026-12-15 ends, `cargo update -p
  serde_json --precise 1.0.157` in hana-signer, mock-mpc and integration-tests (1.0.157 also fixes 0659: patched
  from 1.0.156), the new hana-signer code hash recorded, those three lockfiles taken out of all three entries, and
  the guestbook's and the stamps' places renewed to 2026-12-31 (their lockfiles are pinned in
  `packages/core/src/reviewed-near-calls.ts` and their deployed code is locked).
- Rejected (as D975): holding the deploy until 2026-12-14, an exception to the release age, changing the demo
  contracts' lockfiles.
- 2026-12-14: done with D975's follow-up (its dated line): RUSTSEC-2026-0659 is gone from hana-signer's,
  mock-mpc's, integration-tests' and webauthn-probe's lockfiles (serde_json 1.0.157) and stays triaged for the
  guestbook and the stamps until 2027-03-31.
- Address impact: **none.** Nothing here changes a path, a key or a contract's code.

