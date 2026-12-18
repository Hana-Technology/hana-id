### D1176. Rust toolchain: mock-mpc to 1.95 (not 1.88)
- Date 2026-12-18 · Status: **decided by the Tech Lead 2026-12-18** (relayed by the hana-id-decisions session) · Branch: `docs/d1175-wording-rust`
- **Decision.** Raise the pinned Rust toolchain from 1.85.1 to 1.88 now, on its own branch with the contract's tests,
  to clear Dependabot alert #21.
  *Corrected 2026-12-18:* 1.88 can't build a NEAR contract (cargo-near caps near-sdk 5.24 at rustc 1.86; newer
  SDKs need 1.93 or later). The Tech Lead chose to move mock-mpc to Rust 1.95.0 and near-sdk 5.30.2, hana-signer's
  pair. hana-signer was already on 1.95 since 2026-12-04; hana-guestbook and hana-stamps stay on 1.85.1 for their
  reviewed rebuild.
- **Why.** The alert's fix needs Rust 1.88. Nothing deployed changes until the next contract build, and doing it now
  keeps the upgrade small and separate from a contract change.
- **Rejected.** Waiting for the next contract upgrade: it would mix a toolchain change into a contract change.
- Address impact: **none expected**. The derivation code doesn't change; the contract tests on the new toolchain
  confirm it, and the next contract build is checked as usual.
