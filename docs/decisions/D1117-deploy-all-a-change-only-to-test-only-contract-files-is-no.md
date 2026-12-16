### D1117. deploy:all: a change only to test-only contract files is no contract change
- Date 2026-12-16 · Status: **decided** (the task's own rule, for the 2026-12-16 sandbox-dev release) · Branch: `fix/deploy-all-test-only-contract` · Amends D1051's contract gate
- **Decision.** `deploy:all`'s contract gate no longer counts a change under `contracts/hana-signer` when all three
  hold: (1) every changed file is on an explicit list of test-only paths (`src/tests.rs`, `src/tests/`,
  `src/test_rsa.rs`, the five JSON fixtures only those modules read, the crate's `tests/`); (2) the crate at the
  commit being deployed has no `build.rs`, symlink or submodule, a `Cargo.toml` with only today's tables, keys and
  dependency names, and at most today's exact `.cargo/config.toml`; (3) at that commit (the checkout, crate clean
  before and after), `cargo check --lib --release --target wasm32-unknown-unknown --locked` passes twice, with
  cargo-near 0.22.0's RUSTFLAGS (`-C link-arg=-s --cfg near`, pinned and tied by a test to `CARGO_NEAR_VERSION`) and
  with none (the shell's flags, wrappers, `RUSTUP_TOOLCHAIN` and `RUSTC_BOOTSTRAP` unset), each after `cargo clean -p
  hana-signer` in its own target folder and refused if hana-signer is reported fresh, and the union of rustc's
  dep-info (the source files it read) lists none of the changed files, matched case-folded and by file identity.
  Anything failing, cargo or the wasm target missing included, refuses and says why (the step-by-step deploy still
  works). Any other file still refuses with the same message. A
  noted `contract:verify` pass for a build the checkout differs from only in such files counts too, when the pass's
  commit has the source it records; the live code hash is still checked. The check takes about 10 s cold and 2.5 s
  warm. It assumes the contract was built as `contract:prepare` builds it (cargo-near's defaults).
- **Why.** A test-file change (PR 444's `src/tests/email/passkeys.rs`) made `deploy:all` refuse a release whose wasm
  was unchanged, pushing the deploy to the step-by-step commands.
- **Rejected.** Comparing the wasm's code hash (strongest, but `deploy:all` never builds the contract, a reproducible
  build takes minutes in Docker, and no build is recorded by source: `CONTRACT_RELEASES` is empty); a pattern such as
  "any path with test in it" (a non-test file could match); trusting the path list alone (a `#[path]`, an include or
  a build script can pull a listed file into the wasm); denylists of bad patterns (PR 476's first review found a
  one-line `#[cfg(any(test, …))] mod tests;`, `include_dir!`, quoted `"path"` keys and `rustc-wrapper` passing them);
  a hand-written Rust lexer (the second review found a long `\u{…}` char, a lifetime before a string and a
  macro-made `#[path]` getting `src/tests.rs` into a non-test build past it): rustc's own dep-info is ground truth;
  a check without the build's `--cfg near`, and an exact-case path match (the third review got a `#[cfg(near)]`
  `#[path]`, a `#[cfg(near)]` include and `tests/ZZ.rs` / `TEST_FIXTURE.JSON` on APFS past them).
- **Known gap**, as before this rule: cargo also reads a `.cargo/config.toml` or a workspace `Cargo.toml` above the
  crate; the gate (which compares `contracts/hana-signer` only) never covered them.
- Address impact: **none**.
