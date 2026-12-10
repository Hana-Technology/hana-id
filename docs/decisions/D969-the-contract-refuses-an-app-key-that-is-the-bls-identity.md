### D969. The contract refuses an app key that is the BLS identity point, with which NEAR's MPC would answer with the wallet's secret unencrypted; low severity, defence in depth, shipped in the next governed upgrade with the toolchain step
- Date 2026-12-04 · Status: **approved by the Tech Lead 2026-12-04** ("go", to adding this refusal) · Built: branch
  `fix/refuse-identity-app-key`, not merged, not deployed (the live contract changes at the next governed upgrade,
  the same one as the toolchain step, D966 item 1) · Docs: `security.md` (the invariant, the severity),
  `contract-interface.md` (the panic, the security note, the gas), `architecture.md` ("Key derivation"),
  `operations.md` (what the pending upgrade carries) · Relates to D100 (APIW-4, the API's check), D137, D966, D968 ·
  Number note: D968's branch (now on `next`) reserved D969 for this branch.
- The gap: `hana-signer` sends the caller's app key `(pk1, pk2) = (a·G1, a·G2)` to the MPC's
  `request_app_private_key`, and the MPC encrypts the wallet's secret `S` to it: `big_c = S + y·a·G1`. NEAR's MPC
  contract accepts the identity point (`a = 0`) on purpose, "to support use cases where the derived key is
  intentionally public (no encryption)" (near/mpc `crates/contract/src/api/ckd.rs`, read at commit 40479822); its
  pairing check `e(pk1, −g2)·e(g1, pk2) = 1` holds for two identities. Then `big_c` is `S`, in a public receipt. The
  API refused identity keys (`apps/api/src/bls.ts`, D100), but the contract only checked lengths.
- Severity as found: **low; defence in depth.** Who can do it: only a holder of a live session key. `derive_key` and
  `create_session_and_derive` need the session key's signature over `pk1:pk2` (or the linked payload), so a relayer
  or a front-runner can't swap the key. A session isn't bound to one app key: the holder picks a fresh one at every
  derive, so they can already get `S` privately with a key of their own, or publish it with a key whose `a` is public
  (`a = 1`, the generators, any small `a`), which no on-chain check can tell from a random key. What the refusal
  stops is an accidental public answer: a bug in code holding a session key, or a direct caller unaware of the MPC's
  rule, would have published that one wallet's secret for good.
- Decided and built:
  1. **One shared check, in `sessions.rs` `derive_with`**, the contract's only call to the MPC (`derive_key`,
     `create_session_and_derive` with or without `link_jwt`, through own, shared and exit clients), beside the length
     check, after `Paused`: `BLS key is the identity point` when `pk1` or `pk2` is the identity. A panic reverts the
     receipt: no use is counted, no MPC request is made, and a combined login leaves no session (its token stays
     reusable).
  2. **Two exact string comparisons.** Checked against **MPC contract 3.19.0** (near/mpc commit 40479822, read
     2026-12-04); the argument below holds for that version and must be re-read when it changes (`operations.md`).
     The MPC reads exactly one text as each identity: its key types take exactly
     48 / 96 bytes, base58 has one text per byte string, and the host's decompression (blst) takes the infinity flag
     only as `0xc0` followed by zeros (`0xe0`, or any other bit set, fails as malformed; uncompressed forms don't fit
     the key types). So `bls12381g1:` ‖ base58(`0xc0` ‖ 47 zeros) and `bls12381g2:` ‖ base58(`0xc0` ‖ 95 zeros), as
     constants; unit tests decode them, check them against the host's decompression and check the neighbouring
     encodings are refused by the host.
  3. **Nothing heavier.** No on-chain curve or subgroup check: the MPC already refuses off-curve points, points
     outside the prime-order subgroup (which includes every small-order point) and a `pk1`/`pk2` with different
     scalars, and none of them would make the answer readable. Known-scalar keys (`a = 1` and so on) are not refused:
     a list can't be complete and would suggest a guarantee the contract can't give.
  4. **No version bump.** The Cargo version stays 0.1.1, as for every change since the upgrade drill (D966 item 1:
     builds are told apart by code hash, settled with readiness row 3.3). No method, argument, state layout, byte
     layout, path or derivation changes; `migrate` stays 4 → 4 with every byte kept
     (`v4_upgrade_across_the_toolchain_step_changes_no_state_byte_or_path` now runs the live code → this build).
  5. **The API and the browser already agree.** `appKeyProblem` refuses any key with the infinity flag, compressed
     or not, so the server is stricter than the contract; `newAppKey` draws `a` in `[1, n − 1]` (noble refuses 0 and
     n rather than reducing them), now pinned by a test in `packages/core/test/ckd.test.ts`.
- Measured: `derive_key` 4.942 → 4.943 Tgas (+0.001); `create_session_and_derive` 22.281 → 22.326, most of it run and
  build variation (`create_session`, which never runs the check, moved +0.030 between the same runs); the `--no-abi`
  wasm 588,229 → 588,600 bytes, code hash `2Vv9ihzaKq1fWbP3isJgTtZJy8cJjUEg2PkVc7rUCKB3` on the dev Mac
  (`contract-interface.md`, "Gas and size after the toolchain step"). The ABI's body is unchanged.
- Rejected: decoding base58 on chain (more gas, no case it catches that the exact texts miss); a curve or subgroup
  check on chain (the MPC does it, and it costs a pairing); refusing known-scalar keys (incomplete by nature).
- 2026-12-08: **deployed to sandbox-dev**, with the toolchain step, by a governed upgrade from
  `3tPsYzYPi9UqZ3QsoxGiaukSSDx8w2Krs1VS5ygAUyhh` to `2Vv9ihzaKq1fWbP3isJgTtZJy8cJjUEg2PkVc7rUCKB3` (588,600 bytes,
  `--no-abi`, Rust 1.95.0, cargo-near 0.22.0: the hash measured above). The DAO's proposal #19, made by council member
  `a` and approved by `a` and `b`: `propose_upgrade` transaction `Chr4iktv233Z4TZq2MgkCX1k1xqLNHn2cbWTVFKtN5Gv`,
  approvals `EwU8Re1fAX9QrvvBPP3cEZY1t1a4Bgj9XhrYfhc7nc22` and `FCSRSc2jJtCSsPATq5SNAD1CihHCG3iKFxnQmoYv6N7o`;
  executable from 05:35:27.846Z; `execute_upgrade` transaction `5APATVX6LmeTmY2jyjQox8tbXHcYR13Roj4gWALe5kpK`. Read
  from the RPC afterwards: `view_account.code_hash` `2Vv9…`, `get_governance().state_version` 4, `pending_upgrade`
  null. The live contract now refuses the identity app key (`operations.md` "What sandbox-dev runs").
- Address impact: **none.** The app key decides only who can read the MPC's answer, never `S`, the path or
  `app_id`; every address stays as it is.

