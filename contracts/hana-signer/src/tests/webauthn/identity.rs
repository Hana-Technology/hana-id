//! The identity rule and the two challenge forms, against the shared vectors (`passkey-v1.json`).
//!
//! `sub = lowercase_hex(SHA-256("hana-id/passkey-sub/v1" ‖ alg ‖ key))` is an ADDRESS INPUT: a passkey wallet's path
//! is `{scope}#passkey#{sub}#{key_index}`. A failure here after the first real passkey wallet means every such
//! wallet's address would change.

use near_sdk::serde_json::{self, Value};
use num_bigint::BigUint;

use super::support::*;
use crate::fingerprints::parse_path;
use crate::sessions::{session_nonce_preimage, SessionCommitment};
use crate::webauthn::*;

/// The vectors file this code was checked against: the same value as `VECTORS_SHA256` in
/// `packages/core/test/passkey-identity.test.ts`. A changed file is an address-changing edit on both sides.
const VECTORS_SHA256: &str = "247a681fcc48a8c9c5b2f8985958b8c5caa0fc66bc4d17edfa3a2a02b550566a";

fn vectors() -> Value {
    serde_json::from_str(&identity_vectors_text()).expect("passkey-v1.json")
}

fn parts(v: &Value) -> Vec<Vec<u8>> {
    list(v, "parts").iter().map(|p| unhex(p[1].as_str().expect("a part's hex"))).collect()
}

#[test]
fn the_pinned_identity_vectors_are_unchanged() {
    fresh();
    assert_eq!(sha256_hex(identity_vectors_text().as_bytes()), VECTORS_SHA256, "address-changing edit: packages/core/test/vectors/passkey-v1.json changed");
}

#[test]
fn the_constants_of_the_identity_rule_are_unchanged() {
    let v = vectors();
    assert_eq!(PROVIDER, "passkey", "address-changing edit");
    assert_eq!(s(&v, "sub_domain").as_bytes(), SUB_DOMAIN, "address-changing edit");
    assert_eq!(SUB_DOMAIN, b"hana-id/passkey-sub/v1", "address-changing edit");
    assert_eq!((ALG_ES256, ALG_RS256), (1, 2), "address-changing edit");
    assert_eq!(v["algs"]["es256"].as_u64(), Some(1));
    assert_eq!(v["algs"]["rs256"].as_u64(), Some(2));
    assert_eq!((ES256_KEY_BYTES, RS256_KEY_BYTES, RS256_EXPONENT), (33, 267, [1, 0, 1]), "address-changing edit");
}

#[test]
fn the_curve_constants_are_p256s() {
    let big = BigUint::from_bytes_be;
    let two = BigUint::from(2u32);
    // The field prime, from its definition.
    assert_eq!(big(&P256_P), two.pow(256) - two.pow(224) + two.pow(192) + two.pow(96) - 1u32);
    assert_eq!(hex(&P256_N), "ffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551");
    assert_eq!(hex(&P256_B), "5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604b");
    // The largest `s` accepted is (n − 1) / 2: the spec's constant.
    assert_eq!(big(&P256_HALF_N), (big(&P256_N) - 1u32) / 2u32);
    assert_eq!(hex(&P256_HALF_N), "7fffffff800000007fffffffffffffffde737d56d38bcf4279dce5617e3192a8");
    // The base point (FIPS 186-4 D.1.2.3) is on the curve these constants describe.
    let p = big(&P256_P);
    let gx = big(&unhex("6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296"));
    let gy = big(&unhex("4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5"));
    assert_eq!((&gy * &gy) % &p, (&gx * &gx * &gx + (&p - 3u32) * &gx + big(&P256_B)) % &p);
}

#[test]
fn every_key_of_the_vectors_has_the_vectors_fingerprint_sub_and_path() {
    let v = vectors();
    let keys = list(&v, "keys");
    assert_eq!(keys.len(), 10);
    let mut subs = std::collections::HashSet::new();
    for k in keys {
        fresh();
        let label = s(k, "label");
        let alg = k["alg"].as_u64().expect("alg") as u8;
        let key = PasskeyKey::checked(alg, &bytes_of(k, "public_key")).unwrap_or_else(|r| panic!("{label}: {}", r.code()));
        // The preimage, rebuilt here from the rule's words, is the vectors' and the parts'.
        let preimage = [b"hana-id/passkey-sub/v1".as_slice(), &[alg], &key.key].concat();
        assert_eq!(hex(&preimage), s(k, "preimage_hex"), "address-changing edit: {label}");
        assert_eq!(preimage, parts(k).concat(), "{label}");
        assert_eq!(sha256_hex(&preimage), s(k, "key_id"), "{label}");
        assert_eq!(hex(&key.id()), s(k, "key_id"), "address-changing edit: the fingerprint of \"{label}\" changed");
        assert_eq!(key.sub(), s(k, "sub"), "address-changing edit: the sub of \"{label}\" changed");
        assert_eq!(key.sub(), s(k, "key_id"), "{label}: the sub is the fingerprint's hex");
        // The sub is a `sub` by the contract's own rules, and the path is one the contract can read back.
        assert!(crate::valid_sub(&key.sub()) && key.sub().len() == 64 && key.sub().bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)));
        let path = format!("s1#{PROVIDER}#{}#0", key.sub());
        assert_eq!(path, s(k, "path_s1_k0"), "address-changing edit: the path of \"{label}\" changed");
        let (identity, key_index) = parse_path(&path).expect("a path the contract reads");
        assert_eq!((identity, key_index), (crate::links::ik("s1", PROVIDER, &key.sub()), 0));
        assert!(subs.insert(key.sub()), "{label}: two keys with one sub");
    }
}

#[test]
fn every_refused_key_form_is_refused_with_the_vectors_code() {
    let v = vectors();
    let refused = list(&v, "refused_keys");
    assert_eq!(refused.len(), 35);
    for k in refused {
        let label = s(k, "label");
        let alg = k["alg"].as_u64().expect("alg") as u8;
        let key = bytes_of(k, "public_key");
        assert_eq!(key_problem(alg, &key).map(Refusal::code), Some(s(k, "refusal")), "{label}");
        assert_eq!(PasskeyKey::checked(alg, &key).map_err(Refusal::code), Err(s(k, "refusal")), "{label}");
    }
}

/// The curve check by another formula (Euler's criterion): a is a square mod p exactly when a^((p−1)/2) is 0 or 1.
fn is_square(x: &[u8]) -> bool {
    let p = BigUint::from_bytes_be(&P256_P);
    let x = BigUint::from_bytes_be(x);
    let rhs = (x.modpow(&BigUint::from(3u32), &p) + &p * 3u32 - &x * 3u32 + BigUint::from_bytes_be(&P256_B)) % &p;
    let euler = rhs.modpow(&((&p - 1u32) / 2u32), &p);
    euler == BigUint::from(0u32) || euler == BigUint::from(1u32)
}

#[test]
fn an_es256_key_is_accepted_exactly_when_its_x_is_below_the_prime_and_on_the_curve() {
    let mut rng = Rng(0x1d);
    let (mut on, mut off) = (0, 0);
    for round in 0..400 * rounds() {
        let mut key = vec![if rng.chance(50) { 0x02 } else { 0x03 }];
        key.extend(rng.bytes(32));
        // About one X in 2^32 is at or above the prime: force some.
        if round % 16 == 0 {
            key[1..5].copy_from_slice(&[0xff; 4]);
            key[5..9].copy_from_slice(&[0, 0, 0, if rng.chance(50) { 1 } else { 2 }]);
        }
        let expected = if key[1..] >= P256_P[..] {
            Some(Refusal::KeyRange)
        } else if is_square(&key[1..]) {
            None
        } else {
            Some(Refusal::KeyNotOnCurve)
        };
        assert_eq!(key_problem(ALG_ES256, &key), expected, "round {round}: {}", hex(&key));
        if expected.is_none() {
            on += 1;
        } else {
            off += 1;
        }
        // The other parity of Y is on the curve exactly when this one is, and is another key with another sub.
        let mut twin = key.clone();
        twin[0] ^= 1;
        assert_eq!(key_problem(ALG_ES256, &twin), expected, "round {round}");
    }
    // About half of all X have a point.
    assert!(on > 100 && off > 100, "{on} on the curve, {off} off");
}

#[test]
fn only_the_two_compressed_prefixes_are_a_key_and_each_parity_is_its_own_identity() {
    fresh();
    let v = vectors();
    let key = bytes_of(&list(&v, "keys")[0], "public_key");
    let mut ids = Vec::new();
    for prefix in 0..=255u8 {
        let mut k = key.clone();
        k[0] = prefix;
        let expected = if prefix == 2 || prefix == 3 { None } else { Some(Refusal::KeyPrefix) };
        assert_eq!(key_problem(ALG_ES256, &k), expected, "prefix {prefix:#04x}");
        if expected.is_none() {
            ids.push(PasskeyKey { alg: ALG_ES256, key: k }.id());
        }
    }
    assert_ne!(ids[0], ids[1]);
    // The algorithm byte is in the preimage: the same bytes under another alg would be another fingerprint.
    assert_ne!(PasskeyKey { alg: ALG_ES256, key: key.clone() }.id(), PasskeyKey { alg: ALG_RS256, key }.id());
}

#[test]
fn an_rs256_key_has_exactly_one_form() {
    fresh();
    let n = crate::test_rsa::key(0).n.to_bytes_be();
    assert_eq!(n.len(), 256);
    let form = |n: &[u8], e: &[u8]| [&(n.len() as u32).to_le_bytes()[..], n, &(e.len() as u32).to_le_bytes()[..], e].concat();
    let good = form(&n, &[1, 0, 1]);
    assert_eq!(good.len(), RS256_KEY_BYTES);
    assert_eq!(key_problem(ALG_RS256, &good), None);

    // Every single-bit change of the two length prefixes and of the exponent is refused; so is an even modulus and
    // one whose top bit is clear.
    for bit in 0..32 {
        let mut k = good.clone();
        k[bit / 8] ^= 1 << (bit % 8);
        assert_eq!(key_problem(ALG_RS256, &k), Some(Refusal::RsaModulusSize), "modulus length bit {bit}");
        let mut k = good.clone();
        k[260 + bit / 8] ^= 1 << (bit % 8);
        assert_eq!(key_problem(ALG_RS256, &k), Some(Refusal::RsaExponent), "exponent length bit {bit}");
    }
    for bit in 0..24 {
        let mut k = good.clone();
        k[264 + bit / 8] ^= 1 << (bit % 8);
        assert_eq!(key_problem(ALG_RS256, &k), Some(Refusal::RsaExponent), "exponent bit {bit}");
    }
    let mut even = good.clone();
    even[259] &= 0xfe;
    assert_eq!(key_problem(ALG_RS256, &even), Some(Refusal::RsaModulusEven));
    let mut short = good.clone();
    short[4] &= 0x7f;
    assert_eq!(key_problem(ALG_RS256, &short), Some(Refusal::RsaModulusSize));
    // Every other length of the whole.
    for len in 0..=300 {
        if len != RS256_KEY_BYTES {
            let mut k = good.clone();
            k.resize(len, 0);
            assert!(key_problem(ALG_RS256, &k).is_some(), "length {len}");
        }
    }
    // A modulus with a leading zero byte is another byte form of a (smaller) number: refused, never stripped.
    let mut padded = vec![0u8];
    padded.extend_from_slice(&n);
    assert_eq!(key_problem(ALG_RS256, &form(&padded, &[1, 0, 1])), Some(Refusal::RsaModulusSize));
    assert_eq!(key_problem(ALG_RS256, &form(&n, &[0, 1, 0, 1])), Some(Refusal::RsaExponent));
    assert_eq!(key_problem(ALG_RS256, &form(&n, &[3])), Some(Refusal::RsaExponent));
}

#[test]
fn no_other_algorithm_has_a_key() {
    let v = vectors();
    let key = bytes_of(&list(&v, "keys")[0], "public_key");
    for alg in 0..=255u8 {
        if alg != ALG_ES256 && alg != ALG_RS256 {
            assert_eq!(key_problem(alg, &key), Some(Refusal::ProofAlg), "alg {alg}");
        }
    }
}

// ===================================================================================================================
// The challenge
// ===================================================================================================================

/// A proof with the claims of a challenge vector (its `parts`, in the spec's order). The fields a challenge does not
/// cover are filled with bytes that must not matter.
fn proof_of(c: &Value) -> Proof {
    let p = parts(c);
    let registering = s(c, "form") == "registering";
    assert_eq!(p.len(), if registering { 8 } else { 5 });
    let aud = String::from_utf8(p[1][4..].to_vec()).expect("aud");
    assert_eq!(p[1][..4], (aud.len() as u32).to_le_bytes());
    let form = if registering {
        assert_eq!(p[6].len(), 1);
        Form::Registering { key: PasskeyKey { alg: p[6][0], key: p[7].clone() }, cred: arr32(&p[5]) }
    } else {
        Form::Ordinary { cred: [0xc1; 32], key_id: [0xc2; 32] }
    };
    Proof {
        form,
        reserved: arr32(&p[4]),
        aud,
        expires_at_ms: u64::from_le_bytes(p[2].clone().try_into().expect("8 bytes")),
        nonce: arr32(&p[3]),
        auth_data: vec![0xa1; 37],
        client_data: vec![0xa2; 5],
        sig: vec![0xa3; 64],
    }
}

#[test]
fn both_challenge_forms_match_the_vectors_byte_for_byte() {
    let v = vectors();
    assert_eq!(s(&v["challenge_domains"], "ordinary").as_bytes(), CHALLENGE_DOMAIN);
    assert_eq!(s(&v["challenge_domains"], "registering").as_bytes(), REGISTER_DOMAIN);
    assert_eq!((CHALLENGE_DOMAIN.len(), REGISTER_DOMAIN.len(), SUB_DOMAIN.len()), (18, 27, 22));
    let challenges = list(&v, "challenges");
    assert_eq!(challenges.len(), 7);
    let (mut ordinary, mut registering) = (0, 0);
    for c in challenges {
        fresh();
        let label = s(c, "label");
        let proof = proof_of(c);
        let preimage = challenge_preimage(&proof);
        assert_eq!(hex(&preimage), s(c, "preimage_hex"), "{label}");
        assert_eq!(preimage, parts(c).concat(), "{label}");
        assert_eq!(hex(&challenge(&proof)), s(c, "challenge_hex"), "{label}");
        assert_eq!(sha256_hex(&preimage), s(c, "challenge_hex"), "{label}");
        // As the browser writes it in clientDataJSON: base64url without padding, 43 characters.
        assert_eq!(b64url(&challenge(&proof)), s(c, "challenge_b64url"), "{label}");
        assert_eq!(s(c, "challenge_b64url").len(), 43);
        match proof.form {
            Form::Ordinary { .. } => {
                ordinary += 1;
                assert!(preimage.starts_with(b"hana-id/passkey/v1") && preimage.len() == 18 + 4 + proof.aud.len() + 8 + 32 + 32, "{label}");
            }
            Form::Registering { ref key, .. } => {
                registering += 1;
                assert!(preimage.starts_with(b"hana-id/passkey-register/v1") && preimage.len() == 27 + 4 + proof.aud.len() + 8 + 32 + 32 + 32 + 1 + key.key.len(), "{label}");
            }
        }
    }
    assert_eq!((ordinary, registering), (3, 4));
}

#[test]
fn a_challenge_covers_every_claim_and_a_registering_one_the_key_and_the_passkeys_id() {
    fresh();
    let v = vectors();
    let base = proof_of(list(&v, "challenges").iter().find(|c| s(c, "form") == "registering").expect("a registering challenge"));
    let expected = challenge(&base);
    let Form::Registering { key, cred } = base.form.clone() else { unreachable!() };

    let mut changed: Vec<(&str, Proof)> = Vec::new();
    let mut p = base.clone();
    p.aud.push('x');
    changed.push(("aud", p));
    let mut p = base.clone();
    p.expires_at_ms += 1;
    changed.push(("expires_at_ms", p));
    let mut p = base.clone();
    p.nonce[31] ^= 1;
    changed.push(("nonce", p));
    let mut p = base.clone();
    p.reserved[0] ^= 1;
    changed.push(("reserved", p));
    let mut other_cred = cred;
    other_cred[0] ^= 1;
    changed.push(("cred", Proof { form: Form::Registering { key: key.clone(), cred: other_cred }, ..base.clone() }));
    let mut other_key = key.clone();
    other_key.key[0] ^= 1;
    changed.push(("key (the other parity)", Proof { form: Form::Registering { key: other_key, cred }, ..base.clone() }));
    changed.push(("alg", Proof { form: Form::Registering { key: PasskeyKey { alg: ALG_RS256, key: key.key.clone() }, cred }, ..base.clone() }));
    // The other form, with the same claims: another domain string, so never the same challenge.
    changed.push(("form", Proof { form: Form::Ordinary { cred, key_id: key.id() }, ..base.clone() }));
    for (what, proof) in changed {
        assert_ne!(challenge(&proof), expected, "{what} is not covered by the challenge");
    }

    // What a challenge does not cover leaves it as it is: the two statements and the signature (they are what the
    // signature covers), and an ordinary proof's place in the records.
    let mut p = base.clone();
    p.auth_data[0] ^= 1;
    p.client_data[0] ^= 1;
    p.sig[0] ^= 1;
    assert_eq!(challenge(&p), expected);
    let ordinary = Proof { form: Form::Ordinary { cred, key_id: key.id() }, ..base.clone() };
    let moved = Proof { form: Form::Ordinary { cred: [9; 32], key_id: [8; 32] }, ..base };
    assert_eq!(challenge(&ordinary), challenge(&moved));
}

#[test]
fn the_session_nonce_of_the_vectors_is_the_contracts_own() {
    fresh();
    let v = vectors();
    let session = &v["session"];
    let public_key = bytes_of(session, "session_public_key_hex");
    let salt = bytes_of(session, "salt_hex");
    let preimage = session_nonce_preimage(&SessionCommitment {
        signer: s(session, "signer"),
        scope_id: s(session, "scope_id"),
        session_public_key: &public_key,
        expires_at_ms: session["expires_at_ms"].as_u64().expect("expires_at_ms"),
        key_index: session["key_index"].as_u64().expect("key_index") as u32,
        max_uses: session["max_uses"].as_u64().expect("max_uses") as u32,
        salt: &salt,
    });
    // A passkey proof's nonce is the 32 bytes a token's `nonce` claim is the base64url of: same preimage, same hash.
    assert_eq!(hex(&preimage), s(session, "preimage_hex"));
    assert_eq!(sha256_hex(&preimage), s(session, "nonce_hex"));
    assert_eq!(crate::oidc::b64url(&unhex(s(session, "nonce_hex"))), s(session, "nonce_b64url"));
    // The first challenge of the vectors signs that nonce.
    let first = proof_of(&list(&v, "challenges")[0]);
    assert_eq!(hex(&first.nonce), s(session, "nonce_hex"));
}
