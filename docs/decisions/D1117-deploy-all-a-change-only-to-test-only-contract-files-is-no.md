### D1117. deploy:all: a change only to test-only contract files is no contract change
- Date 2026-12-16 · Status: **decided** (the task's own rule, for the 2026-12-16 sandbox-dev release) · Branch: `fix/deploy-all-test-only-contract` · Amends D1051's contract gate
- **Decision.** `deploy:all`'s contract gate no longer counts a change under `contracts/hana-signer` made only to an
  explicit list of test-only paths (`src/tests.rs`, `src/tests/`, `src/test_rsa.rs`, the five JSON fixtures only those
  modules read, the crate's `tests/`), when the crate at the commit being deployed passes three allowlists that fail
  closed: (1) in every `.rs` file off the list, comments and literals stripped, `tests` / `test_rsa` appear only as
  `#[cfg(test)] mod <name>;` at the top level with exactly that one attribute right after the previous item, no
  identifier starting `include` and no attribute naming `path`; (2) `Cargo.toml`, parsed as TOML, has only today's
  tables, keys and dependency names (a dependency only version, features, default-features); (3) `.cargo/` holds at
  most today's exact `config.toml` (no legacy `.cargo/config`), and there is no `build.rs`, symlink or submodule. Any
  other file still refuses with the same message. A noted `contract:verify` pass for a build the checkout differs
  from only in such files counts too, when the pass's commit has the source it records; the live code hash is still
  checked, and a failure on that path says why.
- **Why.** A test-file change (PR 444's `src/tests/email/passkeys.rs`) made `deploy:all` refuse a release whose wasm
  was unchanged, pushing the deploy to the step-by-step commands.
- **Rejected.** Comparing the wasm's code hash (strongest, but `deploy:all` never builds the contract, a reproducible
  build takes minutes in Docker, and no build is recorded by source: `CONTRACT_RELEASES` is empty); a pattern such as
  "any path with test in it" (a non-test file could match); trusting the path list without the proof on the crate (a
  `#[path]`, an include or a build script could pull a listed file into the wasm); denylists of bad patterns (PR 476's
  first review found a one-line `#[cfg(any(test, …))] mod tests;`, `include_dir!`, quoted `"path"` keys and
  `rustc-wrapper` passing them).
- **Known gap**, as before this rule: cargo also reads a `.cargo/config.toml` or a workspace `Cargo.toml` above the
  crate; the gate (which compares `contracts/hana-signer` only) never covered them.
- Address impact: **none**.
