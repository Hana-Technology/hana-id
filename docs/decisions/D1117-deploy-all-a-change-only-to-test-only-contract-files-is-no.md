### D1117. deploy:all: a change only to test-only contract files is no contract change
- Date 2026-12-16 · Status: **decided** (the task's own rule, for the 2026-12-16 sandbox-dev release) · Branch: `fix/deploy-all-test-only-contract` · Amends D1051's contract gate
- **Decision.** `deploy:all`'s contract gate no longer counts a change under `contracts/hana-signer` made only to an
  explicit list of test-only paths (`src/tests.rs`, `src/tests/`, `src/test_rsa.rs`, the five JSON fixtures only those
  modules read, the crate's `tests/`), when the crate at the commit being deployed proves those paths compile under
  `cargo test` alone (each `mod tests` / `mod test_rsa` right under `#[cfg(test)]`; no `#[path]` or `include*!` macro
  off the list; no `build.rs`, no `path` / `build` key in `Cargo.toml`, no rustflags or cfg in `.cargo/config.toml`;
  no symlink or submodule). Any other file still refuses with the same message. A noted `contract:verify` pass for a
  build the checkout differs from only in such files counts too; the live code hash is still checked.
- **Why.** A test-file change (PR 444's `src/tests/email/passkeys.rs`) made `deploy:all` refuse a release whose wasm
  was unchanged, pushing the deploy to the step-by-step commands.
- **Rejected.** Comparing the wasm's code hash (strongest, but `deploy:all` never builds the contract, a reproducible
  build takes minutes in Docker, and no build is recorded by source: `CONTRACT_RELEASES` is empty); a pattern such as
  "any path with test in it" (a non-test file could match); trusting the path list without the proof on the crate (a
  `#[path]`, an include or a build script could pull a listed file into the wasm).
- Address impact: **none**.
