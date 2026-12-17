### D1150. hana-signer uses Rust's standard allocator, not wee_alloc
- Date 2026-12-17 · Status: **accepted** (the Tech Lead, 2026-12-17, option A, through the hana-id-decisions session) · Branch: `feat/contract-std-allocator`
- **Decision.** hana-signer's wasm uses Rust's standard allocator (dlmalloc on wasm32), not wee_alloc. Its
  `Cargo.toml` sets `default-features = false` on near-sdk 5.30.2, for the build and for the unit tests (`unit-testing`
  kept). near-sdk's only default feature is `wee_alloc`, so no other feature changes. wee_alloc and the 5 crates only
  it pulled in leave `contracts/hana-signer/Cargo.lock`. The source and the state layout (v7) are unchanged. The code
  hash changes: on the dev Mac the `--no-abi` build goes from `HFWuVq9J…` (724,329 bytes) to `FU7KVxU2…` (730,648
  bytes, +6,319). The change ships with the next governed upgrade of the contract, a v7 → v7 `migrate` that changes
  nothing. Dependabot alert #10 (RUSTSEC-2022-0054) stays open until that upgrade lands. The other contracts
  (guestbook, stamps, mock-mpc, webauthn-probe) keep wee_alloc: they are demo, sandbox or test contracts, and the
  guestbook and stamps lockfiles are pinned by sha256.
- **Why.** wee_alloc is unmaintained (RUSTSEC-2022-0054) and has open issues, memory leaks among them. The advisory
  recommends the standard allocator on wasm32. It describes no exploit, and each NEAR call runs in a fresh instance,
  so the risk was low. But wee_alloc was the allocator of the one contract we ship, and the fix is one Cargo line. The
  Tech Lead asked for the wasm size and gas to be checked first. The sandbox measured both builds side by side
  (`contracts/integration-tests/tests/allocator.rs`, and the whole sandbox suite on each): no method burns more than
  5% more gas, and the wasm stays far inside one upgrade transaction and NEAR's 4 MiB limit (figures in
  `contract-interface.md`, "Changed in the removal upgrade").
- **Rejected.** Keeping wee_alloc as a tolerated risk (option B): the alert would never close, and an unmaintained
  allocator would stay in shipped code. Waiting for near-sdk to change its default: there is no date for that.
- Address impact: **none**. No path, key, derivation or stored byte changes. The sandbox test upgrades the old build
  to the new one and back, and finds every storage byte, view, session and path the same.
