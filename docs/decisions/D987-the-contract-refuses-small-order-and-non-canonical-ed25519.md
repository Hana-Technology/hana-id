### D987. The contract refuses small-order and non-canonical Ed25519 keys as session keys and updater keys; it ships with the v5 (wallet fingerprint) upgrade
- Date 2026-12-08 · Status: **the Tech Lead approved it, 2026-12-08** ("The degenerate key fix: yes"), to go in B's
  contract upgrade (v5, D982 piece 2) · Built: branch `feat/instant-signin-contract` (PR 244), not merged, not
  deployed: `contracts/hana-signer/src/sessions.rs` (`SMALL_ORDER_ED25519_KEYS`, `ed25519_key_is_weak`,
  `assert_session_key_strong`), `governance.rs` (`install_updater_key`), unit tests `src/tests/weak_keys.rs`, sandbox
  test `small_order_and_non_canonical_session_keys_are_refused_and_were_accepted_by_v4`
  (`contracts/integration-tests/tests/fingerprints.rs`), and on the TypeScript side `isWeakEd25519PublicKey` in
  `packages/core/src/wallet-fingerprint/` with 11 new `refused_signatures` vectors · Docs: `contract-interface.md`,
  `security.md`, `operations.md` ("Upgrading the signer to v5") · Relates to D137 (the proof of possession), D982.
- **What was found** (building D982 piece 2): NEAR's `env::ed25519_verify` checks Ed25519 cofactorless and doesn't
  refuse small-order public keys. With the identity point `01 00…00` as the key, the trivial signature (R = identity,
  S = 0) verifies for **any** message; so do two non-canonical encodings of that point (the sign bit set; y = p + 1).
  It refuses S + L. Sandbox nearcore 2.13.4 and the unit-test mock agree. The contract checked every session-key
  signature with it alone, so v4 (sandbox-dev's live code) opens a session under such a key (`create_session`'s proof
  of possession passes) and `derive_key` then accepts the trivial signature: anyone who reads the session on chain can
  spend its remaining uses with an app key of their own choosing and get the wallet's key encrypted to them. The
  trivial signature verifies for every message only under the identity key (and its encodings); under a key of order
  2, 4 or 8 it verifies for 1 message in 2, 4 or 8 (those whose hash is a multiple of the key's order), and an
  attacker can grind for one (vary a free argument such as the app key until it fits). So every listed key was
  usable on v4, which is why the fix refuses the full list and not only the identity point.
- **Severity: low, pre-existing** (in every version since sessions had signatures). Opening such a session needs a
  token whose nonce commits to that key, so only someone who holds the user's token can; they could already open a
  normal session and take the key. A client bug can't realistically make one (a WebCrypto key is never small-order;
  corrupted key bytes fail the vault's own signature). The real extra harm is to everyone else: a third party reading
  the chain can use that session. Confirmed by PR 244's independent review.
- **What changes.** An Ed25519 key is refused if it is one of the eight small-order points (canonical encodings), one
  of the two x = 0 points with the sign bit set, or an encoding whose y (low 255 bits) is not below p = 2^255 − 19.
  As a session key: where a session is opened (`create_session`, `create_session_and_derive`, before the token and the
  proof are checked) and wherever a session-key signature is checked (`derive_key`, `revoke_session`,
  `record_wallet_fingerprints`), panic `Session key is small-order or not canonical`. As an updater key
  (`add_updater_key`, `new`'s `updater_keys`): `Updater key is small-order or not canonical`; secp256k1 and ml-dsa-65
  keys are unchanged. A constant list and a comparison: no new dependency. Gas: +0.06 Tgas on a first Google login
  (v4 build against today's, side by side in the sandbox, which also includes v5's other changes); the write's gas
  is unchanged. Wasm +746 bytes.
- **Existing state needs no migration.** A session or updater key already stored can't be proven absent from code
  (v4 accepted them). A stored session under such a key becomes unusable at the upgrade (every signature check
  refuses it first) and expires within 24 hours; the runbook's read-only check of the session map (step 2), of
  `get_governance().updater_keys` and of the signer's own access keys shows whether any exists before the upgrade.
  The check only detects past use, so one that can't be run (an RPC node's limit on reading a large account's state;
  the runbook gives fallbacks) does not block the upgrade. Updater keys are made by
  `deploy-contract` from random secret keys.
- **Address impact: none.** No path, key derivation, CKD request or address uses a session key's bytes, and no key
  that ever derived (an ordinary Ed25519 key) is refused (`ordinary_keys_and_canonical_edges_still_pass`).
- **The TypeScript side agrees by construction.** piece 1's `verifyWalletFingerprintWrite` (noble, zip215 off)
  already refused these keys; it now also calls `isWeakEd25519PublicKey` (the same list and rule), so the API and the
  contract refuse the same keys whatever the library does. The vectors gain the seven other small-order points and
  four non-canonical encodings, each with the trivial signature, all marked `contract: "refused"` (the two earlier
  "to be pinned by piece 2" cases are now `refused` too); new SHA-256 `4c9eb111…297d`, pinned in both test suites.
- **Rejected:** checking only the identity point (the other small-order points and the non-canonical encodings are
  the same class, and the host accepts two of the latter); switching to a strict verifier inside the contract (a new
  dependency and more gas for what a 32-byte comparison covers); refusing at the API only (the chain must not depend
  on the API).

