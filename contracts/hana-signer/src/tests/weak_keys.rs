//! D987: small-order and non-canonical Ed25519 public keys are refused as session keys (where a session is opened and
//! wherever a session-key signature is checked) and as updater keys. NEAR's `env::ed25519_verify` alone accepts the
//! identity point with the trivial signature for any message (pinned in `email/fingerprints.rs` and the sandbox).

use ed25519_dalek::VerifyingKey;

use super::*;
use crate::fingerprints::WalletFingerprint;
use crate::sessions::{ed25519_key_is_weak, SMALL_ORDER_ED25519_KEYS};

const REFUSED: &str = "Session key is small-order or not canonical";

/// p = 2^255 − 19, little-endian, written here independently of the contract's constant.
fn p_le() -> [u8; 32] {
    let mut p = [0xff; 32];
    p[0] = 0xed;
    p[31] = 0x7f;
    p
}

/// `p` plus `add` (small), with the sign bit set if `sign`.
fn above_p(add: u8, sign: bool) -> [u8; 32] {
    let mut k = p_le();
    k[0] += add;
    if sign {
        k[31] |= 0x80;
    }
    k
}

/// Every key the contract must refuse: the ten listed encodings, then encodings with y ≥ p (each the non-canonical
/// form of a point with y < 19, or of no point), with and without the sign bit.
fn weak_keys() -> Vec<[u8; 32]> {
    let mut keys = SMALL_ORDER_ED25519_KEYS.to_vec();
    keys.extend([above_p(0, false), above_p(0, true), above_p(1, false), above_p(1, true), above_p(2, false), above_p(18, true)]);
    keys.push({
        let mut k = [0xff; 32];
        k[31] = 0x7f;
        k
    });
    keys.push([0xff; 32]);
    keys
}

/// The trivial signature: R = the identity, S = 0.
fn trivial_sig() -> Vec<u8> {
    let mut s = vec![0u8; 64];
    s[0] = 1;
    s
}

#[test]
fn the_list_is_the_eight_small_order_points_and_the_two_x_zero_sign_variants() {
    // ed25519-dalek, independently: every listed encoding decodes to a small-order ("weak") point, and the first eight
    // are distinct canonical encodings (decompress then compress gives them back).
    let mut canonical = std::collections::BTreeSet::new();
    for (i, key) in SMALL_ORDER_ED25519_KEYS.iter().enumerate() {
        let vk = VerifyingKey::from_bytes(key);
        if i < 8 {
            let vk = vk.unwrap_or_else(|e| panic!("entry {i} doesn't decode: {e}"));
            assert!(vk.is_weak(), "entry {i} is not small-order");
            assert_eq!(&vk.to_edwards().compress().to_bytes(), key, "entry {i} is not canonical");
            canonical.insert(*key);
        } else if let Ok(vk) = vk {
            // The x = 0 encodings with the sign bit: the same weak point, another (non-canonical) encoding.
            assert!(vk.is_weak(), "entry {i}");
            assert_ne!(&vk.to_edwards().compress().to_bytes(), key, "entry {i} should not be canonical");
        }
    }
    assert_eq!(canonical.len(), 8);
    for key in weak_keys() {
        assert!(ed25519_key_is_weak(&key), "{}", crate::links::hex(&key));
    }
}

#[test]
fn ordinary_keys_and_canonical_edges_still_pass() {
    for seed in 0..=255u8 {
        let key: [u8; 32] = pk(seed).try_into().unwrap();
        assert!(!ed25519_key_is_weak(&key), "seed {seed}");
        assert!(!VerifyingKey::from_bytes(&key).unwrap().is_weak());
    }
    // Canonical y just below p (p − 2, p − 3), and small y other than 0 and 1: not refused here (whether they are curve
    // points is for env::ed25519_verify).
    for key in [
        {
            let mut k = p_le();
            k[0] = 0xeb;
            k
        },
        {
            let mut k = p_le();
            k[0] = 0xea;
            k
        },
        {
            let mut k = [0u8; 32];
            k[0] = 2;
            k
        },
        {
            let mut k = [0u8; 32];
            k[0] = 18;
            k[31] = 0x80;
            k
        },
    ] {
        assert!(!ed25519_key_is_weak(&key), "{}", crate::links::hex(&key));
    }
}

#[test]
fn every_weak_key_is_refused_where_a_session_is_opened() {
    for key in weak_keys() {
        let mut c = setup();
        ctx(RELAYER, NOW_MS);
        let jwt = tok("session_a");
        expect_panic(REFUSED, || drop(c.create_session(jwt.clone(), "s1".into(), key.to_vec(), EXPIRES_MS, SALT.to_vec(), 0, 3, trivial_sig())));
        expect_panic(REFUSED, || {
            drop(c.create_session_and_derive(jwt.clone(), "s1".into(), key.to_vec(), EXPIRES_MS, SALT.to_vec(), 0, 3, trivial_sig(), "bls12381g1:A".into(), "bls12381g2:B".into(), None, None))
        });
        assert!(c.get_session(key.to_vec()).is_none());
    }
    // An ordinary key still opens a session.
    let mut c = setup();
    ctx(RELAYER, NOW_MS);
    assert_eq!(open(&mut c, "session_a", "s1", 7, 0).used, 0);
}

#[test]
fn a_weak_key_stored_before_the_upgrade_can_no_longer_be_used() {
    // A session under a weak key (as v4 code could have opened one): derive_key, revoke_session and the fingerprint
    // write all refuse it before the signature is checked, even with the trivial signature the host would accept.
    for key in weak_keys() {
        let mut c = setup();
        let path = format!("s1#google#{USER}#0");
        c.sessions.insert(
            key.to_vec(),
            sessions::StoredSession { path, scope_id: "s1".into(), expires_at_ms: EXPIRES_MS, max_uses: 3, used: 1, revoked: false, created_at_ms: Some(NOW_MS) },
        );
        ctx(RELAYER, NOW_MS);
        expect_panic(REFUSED, || drop(c.derive_key(key.to_vec(), 2, trivial_sig(), "bls12381g1:A".into(), "bls12381g2:B".into())));
        expect_panic(REFUSED, || c.revoke_session(key.to_vec(), 2, trivial_sig()));
        let entries = vec![WalletFingerprint { chain: "evm".into(), entry: [1; 32] }];
        expect_panic(REFUSED, || drop(c.record_wallet_fingerprints(key.to_vec(), trivial_sig(), 1, entries.clone())));
        assert_eq!(c.get_session(key.to_vec()).unwrap().used, 1, "nothing was spent");
    }
}

#[test]
fn weak_ed25519_updater_keys_are_refused_by_add_updater_key_and_new() {
    for key in weak_keys() {
        let near_key = near_sdk::PublicKey::from_parts(near_sdk::CurveType::ED25519, key.to_vec()).unwrap();
        let mut c = setup();
        ctx(ADMIN, NOW_MS);
        expect_panic("Updater key is small-order or not canonical", || drop(c.add_updater_key(near_key.clone())));
        assert!(c.get_governance().pending_updater_keys.is_empty());
        ctx_with_storage(ADMIN, NOW_MS, Default::default());
        expect_panic("Updater key is small-order or not canonical", || {
            drop(HanaSigner::new(acc(ADMIN), acc("v1.signer-prod.testnet"), 2, 0, 0, 0, vec![], vec![near_key.clone()]))
        });
    }
    // An ordinary Ed25519 key and a secp256k1 key are still accepted.
    let mut c = setup();
    ctx(ADMIN, NOW_MS);
    c.add_updater_key(near_pk(3)).detach();
    let secp = near_sdk::PublicKey::from_parts(near_sdk::CurveType::SECP256K1, vec![7; 64]).unwrap();
    c.add_updater_key(secp.clone()).detach();
    assert_eq!(c.get_governance().pending_updater_keys, vec![near_pk(3), secp]);
}
