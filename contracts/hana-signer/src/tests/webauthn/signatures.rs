//! The signature's form and the signature itself (checks 2 and 7), Project Wycheproof's cases included, and the
//! authenticator's statement (check 6).

use near_sdk::env;
use near_sdk::serde_json::{self, Value};
use num_bigint::BigUint;

use super::support::*;
use crate::webauthn::*;

fn big(bytes: &[u8]) -> BigUint {
    BigUint::from_bytes_be(bytes)
}

fn be32(n: &BigUint) -> Vec<u8> {
    let bytes = n.to_bytes_be();
    assert!(bytes.len() <= 32);
    [vec![0u8; 32 - bytes.len()], bytes].concat()
}

fn rs(r: &BigUint, s: &BigUint) -> Vec<u8> {
    [be32(r), be32(s)].concat()
}

/// The other twin of an ES256 signature: `(r, n − s)`.
fn twin(sig: &[u8]) -> Vec<u8> {
    rs(&big(&sig[..32]), &(big(&P256_N) - big(&sig[32..])))
}

// ===================================================================================================================
// ES256: the form
// ===================================================================================================================

#[test]
fn an_es256_signature_is_64_bytes_with_r_and_s_in_range_and_s_in_the_lower_half() {
    let n = big(&P256_N);
    let half = big(&P256_HALF_N);
    let one = BigUint::from(1u32);
    let zero = BigUint::from(0u32);
    let max = BigUint::from(2u32).pow(256) - 1u32;
    let form = |r: &BigUint, s: &BigUint| es256_sig_problem(&rs(r, s)).map(Refusal::code);

    // r: 1 to n − 1.
    assert_eq!(form(&zero, &one), Some("sig_range"));
    assert_eq!(form(&one, &one), None);
    assert_eq!(form(&(&n - 1u32), &one), None);
    assert_eq!(form(&n, &one), Some("sig_range"));
    assert_eq!(form(&(&n + 1u32), &one), Some("sig_range"));
    assert_eq!(form(&max, &one), Some("sig_range"));
    // s: 1 to (n − 1) / 2. Above that and below n it is the upper twin; from n on it is out of range.
    assert_eq!(form(&one, &zero), Some("sig_range"));
    assert_eq!(form(&one, &half), None);
    assert_eq!(form(&one, &(&half + 1u32)), Some("sig_high_s"));
    assert_eq!(form(&one, &(&n - 1u32)), Some("sig_high_s"));
    assert_eq!(form(&one, &n), Some("sig_range"));
    assert_eq!(form(&one, &max), Some("sig_range"));
    // The range comes before the half: r out of range with s in the upper half is "out of range".
    assert_eq!(form(&zero, &(&n - 1u32)), Some("sig_range"));

    // The size.
    for len in [0usize, 1, 32, 63, 65, 70, 71, 72, 128, 256] {
        assert_eq!(es256_sig_problem(&vec![1u8; len]).map(Refusal::code), Some("sig_size"), "{len} bytes");
    }
    assert_eq!(es256_sig_problem(&[1u8; 64]), None);

    // Seeded: the verdict is the rule's, computed here with big numbers.
    let mut rng = Rng(0x516);
    for round in 0..2000 * rounds() {
        let mut sig = rng.bytes(64);
        // Random bytes are almost never near a limit: put some there.
        match round % 8 {
            0 => sig[..32].copy_from_slice(&be32(&(&n - 2u32 + rng.int(0, 4)))),
            1 => sig[32..].copy_from_slice(&be32(&(&half - 2u32 + rng.int(0, 4)))),
            2 => sig[32..].copy_from_slice(&be32(&(&n - 2u32 + rng.int(0, 4)))),
            3 => sig[32..].copy_from_slice(&be32(&BigUint::from(rng.int(0, 2)))),
            4 => sig[..32].copy_from_slice(&be32(&BigUint::from(rng.int(0, 2)))),
            _ => {}
        }
        let (r, s) = (big(&sig[..32]), big(&sig[32..]));
        let expected = if r == zero || r >= n || s == zero || s >= n {
            Some(Refusal::SigRange)
        } else if s > half {
            Some(Refusal::SigHighS)
        } else {
            None
        };
        assert_eq!(es256_sig_problem(&sig), expected, "round {round}: {}", hex(&sig));
    }
}

#[test]
fn the_upper_twin_of_a_valid_signature_is_refused_though_the_host_function_accepts_it() {
    let v = ProofVectors::load();
    let recovery = &list(&v.file, "recovery")[0];
    let (message, sig, key) = (bytes_of(recovery, "message"), bytes_of(recovery, "sig"), bytes_of(recovery, "signer"));
    fresh();
    assert!(es256_verify(&key, &message, &sig));
    let upper = twin(&sig);
    assert_eq!(es256_sig_problem(&upper), Some(Refusal::SigHighS));
    assert!(!es256_verify(&key, &message, &upper));
    // The host function alone would accept both twins (it is deliberately not narrowed, NEP-635): a second byte form
    // of one signature. The form check in front of it is what leaves one.
    let digest = env::sha256_array(&message);
    assert!(env::p256_verify(&upper.clone().try_into().unwrap(), &digest, &key.clone().try_into().unwrap()));
    assert!(env::p256_verify(&sig.clone().try_into().unwrap(), &digest, &key.clone().try_into().unwrap()));

    // In a whole proof: the upper twin of an accepted proof's signature is refused for its form.
    for form in ["registering", "ordinary"] {
        let mut p = decode(s(v.first(form, ALG_ES256), "proof")).unwrap();
        p.sig = twin(&p.sig);
        assert_eq!(code_of(&v.verify(&text_of(&encode(&p)))), "sig_high_s", "{form}");
    }
}

#[test]
fn es256_verify_hashes_the_message_once_and_takes_only_the_one_key_form() {
    let v = ProofVectors::load();
    let recovery = &list(&v.file, "recovery")[0];
    let (message, sig, key) = (bytes_of(recovery, "message"), bytes_of(recovery, "sig"), bytes_of(recovery, "signer"));
    fresh();
    assert!(es256_verify(&key, &message, &sig));
    // The message is what the passkey signed, auth_data ‖ SHA-256(client_data): 37 bytes or more, then 32.
    assert!(message.len() >= 37 + 32);
    // Not the digest in place of the message, not a changed message, not a key of another length.
    assert!(!es256_verify(&key, &env::sha256(&message), &sig));
    let mut other = message.clone();
    other[0] ^= 1;
    assert!(!es256_verify(&key, &other, &sig));
    assert!(!es256_verify(&key[..32], &message, &sig));
    assert!(!es256_verify(&[&key[..], &[0]].concat(), &message, &sig));
    assert!(!es256_verify(&[], &message, &sig));
    // The other parity of Y is another key.
    let mut odd = key.clone();
    odd[0] ^= 1;
    assert!(!es256_verify(&odd, &message, &sig));
    // A key that is no point of the curve (X = 1): the host function answers false, it does not stop the call.
    let mut off = vec![0x02];
    off.extend_from_slice(&be32(&BigUint::from(1u32)));
    assert_eq!(key_problem(ALG_ES256, &off), Some(Refusal::KeyNotOnCurve));
    assert!(!es256_verify(&off, &message, &sig));
    // An X at or above the field prime: refused by the key's form; the host function is not relied on for it.
    let mut high = vec![0x02];
    high.extend_from_slice(&be32(&(big(&P256_P) + 5u32)));
    assert_eq!(key_problem(ALG_ES256, &high), Some(Refusal::KeyRange));
    assert!(!es256_verify(&high, &message, &sig));
}

// ===================================================================================================================
// Project Wycheproof (packages/core/test/vectors/wycheproof/, trimmed from https://github.com/C2SP/wycheproof by
// packages/core/scripts/gen-passkey-wycheproof.mjs, which says how each `expect` was computed)
// ===================================================================================================================

fn cases(file: &Value) -> Vec<(&Value, &Value)> {
    list(file, "groups").iter().flat_map(|g| list(g, "tests").iter().map(move |t| (g, t))).collect()
}

fn count(file: &Value, name: &str) -> usize {
    file["counts"][name].as_u64().unwrap_or_else(|| panic!("counts.{name}")) as usize
}

#[test]
fn es256_accepts_and_refuses_each_wycheproof_signature_as_expected() {
    let file: Value = serde_json::from_str(&wycheproof_p1363_text()).expect("the P1363 file");
    let all = cases(&file);
    assert_eq!((all.len(), count(&file, "tests"), count(&file, "accept"), count(&file, "refuse"), count(&file, "narrowed_high_s")), (262, 262, 103, 159, 70));
    let mut wrong = Vec::new();
    let (mut accepted, mut twins) = (0, 0);
    for (g, t) in &all {
        fresh();
        let (key, msg, sig) = (bytes_of(g, "public_key"), bytes_of(t, "msg"), bytes_of(t, "sig"));
        // Every key of the file is a key of the identity rule.
        assert_eq!(key_problem(ALG_ES256, &key), None, "#{}", t["tc_id"]);
        let got = es256_verify(&key, &msg, &sig);
        accepted += usize::from(got);
        if got != (s(t, "expect") == "accept") {
            wrong.push(format!("#{} {}: {}", t["tc_id"], s(t, "comment"), if got { "accepted" } else { "refused" }));
        }
        // Nothing upstream calls invalid is accepted.
        assert!(!(got && s(t, "result") != "valid"), "#{}", t["tc_id"]);
        // An upper-half signature is refused for its form only: its lower twin verifies, and so would it under the
        // host function alone.
        if t.get("narrowed").and_then(Value::as_str) == Some("high_s") {
            twins += 1;
            assert_eq!(es256_sig_problem(&sig), Some(Refusal::SigHighS), "#{}", t["tc_id"]);
            assert!(es256_verify(&key, &msg, &twin(&sig)), "#{}", t["tc_id"]);
            assert!(env::p256_verify(&sig.clone().try_into().unwrap(), &env::sha256_array(&msg), &key.clone().try_into().unwrap()), "#{}", t["tc_id"]);
        }
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
    assert_eq!((accepted, twins), (103, 70));
}

#[test]
fn es256_verifies_each_wycheproof_der_signature_once_it_is_converted_as_expected() {
    // The page converts a browser's DER signature to r ‖ s with s in the lower half; the contract only ever sees
    // that form. The file holds the converted form (`raw`) of every DER signature that has one.
    let file: Value = serde_json::from_str(&wycheproof_der_text()).expect("the DER file");
    let all = cases(&file);
    assert_eq!((all.len(), count(&file, "raw_verifies"), count(&file, "raw_does_not_verify")), (484, 174, 23));
    let (mut verified, mut not_verified, mut no_raw) = (0, 0, 0);
    for (g, t) in &all {
        let Some(raw) = t.get("raw").and_then(Value::as_str) else {
            assert!(matches!(s(t, "refusal"), "sig_der" | "sig_range") && s(t, "expect") == "refuse", "#{}", t["tc_id"]);
            no_raw += 1;
            continue;
        };
        fresh();
        let raw = unhex(raw);
        assert_eq!(es256_sig_problem(&raw), None, "#{}", t["tc_id"]);
        let got = es256_verify(&bytes_of(g, "public_key"), &bytes_of(t, "msg"), &raw);
        assert_eq!(got, s(t, "expect") == "accept", "#{} {}", t["tc_id"], s(t, "comment"));
        if got {
            verified += 1;
        } else {
            not_verified += 1;
        }
    }
    assert_eq!((verified, not_verified, no_raw), (174, 23, 229 + 58));
}

#[test]
fn rs256_accepts_and_refuses_each_wycheproof_signature_as_expected() {
    let file: Value = serde_json::from_str(&wycheproof_rsa_text()).expect("the RSA file");
    let all = cases(&file);
    assert_eq!((all.len(), count(&file, "accept"), count(&file, "refuse")), (259, 7, 252));
    let form = |n: &[u8], e: &[u8]| [&(n.len() as u32).to_le_bytes()[..], n, &(e.len() as u32).to_le_bytes()[..], e].concat();
    let mut wrong = Vec::new();
    let (mut accepted, mut no_key) = (0, 0);
    for (g, t) in &all {
        fresh();
        let key = form(&bytes_of(g, "n"), &bytes_of(g, "e"));
        let (msg, sig) = (bytes_of(t, "msg"), bytes_of(t, "sig"));
        if let Some(refusal) = g.get("key_refusal").and_then(Value::as_str) {
            // A key whose exponent is not 65537 has no form in the identity rule: no proof can carry it, no record
            // can hold it. Written out by hand in the rule's shape it is refused too.
            assert_eq!(key_problem(ALG_RS256, &key).map(Refusal::code), Some(refusal), "#{}", t["tc_id"]);
            assert_eq!(s(t, "expect"), "refuse");
            let padded = form(&bytes_of(g, "n"), &[0, 0, 3]);
            assert_eq!(key_problem(ALG_RS256, &padded), Some(Refusal::RsaExponent));
            assert!(!rs256_verify(&key, &msg, &sig), "#{}", t["tc_id"]);
            no_key += 1;
            continue;
        }
        assert_eq!(key_problem(ALG_RS256, &key), None, "#{}", t["tc_id"]);
        let got = rs256_verify(&key, &msg, &sig);
        accepted += usize::from(got);
        if got != (s(t, "expect") == "accept") {
            wrong.push(format!("#{} {}: {}", t["tc_id"], s(t, "comment"), if got { "accepted" } else { "refused" }));
        }
        assert!(!(got && s(t, "result") != "valid"), "#{}", t["tc_id"]);
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
    assert_eq!((accepted, no_key), (7, 2));
}

// ===================================================================================================================
// RS256
// ===================================================================================================================

#[test]
fn an_rs256_signature_has_one_form() {
    fresh();
    let k = crate::test_rsa::key(0);
    let n = k.n.to_bytes_be();
    let key = [&256u32.to_le_bytes()[..], &n, &3u32.to_le_bytes()[..], &[1, 0, 1]].concat();
    assert_eq!(key_problem(ALG_RS256, &key), None);
    let message = b"auth data and the hash of the client data".to_vec();
    let sig = k.sign(&message);
    assert_eq!(sig.len(), 256);
    assert!(rs256_verify(&key, &message, &sig));
    // Another message, another key.
    assert!(!rs256_verify(&key, b"another message", &sig));
    let other = crate::test_rsa::key(1).n.to_bytes_be();
    assert!(!rs256_verify(&[&256u32.to_le_bytes()[..], &other, &3u32.to_le_bytes()[..], &[1, 0, 1]].concat(), &message, &sig));
    // The signature plus the modulus is the same number mod n: a second byte form, when it fits 256 bytes. Refused
    // (the signature must be below the modulus). A signature of another length is not read at all.
    let twin = BigUint::from_bytes_be(&sig) + &k.n;
    if twin.bits() <= 2048 {
        assert!(!rs256_verify(&key, &message, &twin.to_bytes_be()));
    }
    assert!(!rs256_verify(&key, &message, &sig[1..]));
    assert!(!rs256_verify(&key, &message, &[&[0u8][..], &sig].concat()));
    assert!(!rs256_verify(&key, &message, &[]));
    // Every single-bit change of the signature is refused (a sample of the 2,048).
    for bit in (0..2048).step_by(37) {
        let mut changed = sig.clone();
        changed[bit / 8] ^= 1 << (bit % 8);
        assert!(!rs256_verify(&key, &message, &changed), "bit {bit}");
    }
    // A key that is not in the rule's form verifies nothing, whatever it holds.
    assert!(!rs256_verify(&key[..266], &message, &sig));
    assert!(!rs256_verify(&[&key[..], &[0]].concat(), &message, &sig));
    assert!(!rs256_verify(&n, &message, &sig));
}

#[test]
fn a_twin_of_an_rs256_signature_that_fits_256_bytes_is_refused() {
    // Among signatures by the test keys, find ones whose value plus the modulus still fits 256 bytes (about one in
    // five for a modulus starting 0xc…), and check each such twin is refused where the signature is accepted.
    fresh();
    let k = crate::test_rsa::key(2);
    let key = [&256u32.to_le_bytes()[..], &k.n.to_bytes_be(), &3u32.to_le_bytes()[..], &[1, 0, 1]].concat();
    let mut found = 0;
    for i in 0..40u32 {
        let message = format!("message {i}").into_bytes();
        let sig = k.sign(&message);
        assert!(rs256_verify(&key, &message, &sig));
        let twin = BigUint::from_bytes_be(&sig) + &k.n;
        if twin.bits() <= 2048 {
            found += 1;
            assert!(!rs256_verify(&key, &message, &twin.to_bytes_be()), "message {i}");
        }
    }
    assert!(found >= 1, "no signature of the sample had a twin that fits");
}

// ===================================================================================================================
// The authenticator's statement (check 6)
// ===================================================================================================================

fn pairs() -> Vec<(String, String)> {
    vec![("auth.example".into(), "https://auth.example".into()), ("localhost".into(), "http://localhost:8788".into())]
}

fn auth_data(rp_id: &str, flags: u8, tail: &[u8]) -> Vec<u8> {
    [&env::sha256(rp_id.as_bytes())[..], &[flags], &[0, 0, 0, 0], tail].concat()
}

#[test]
fn every_value_of_the_flags_byte_is_judged_by_the_three_rules_only() {
    fresh();
    assert_eq!((FLAG_UP, FLAG_UV, FLAG_BE, FLAG_BS), (0x01, 0x04, 0x08, 0x10));
    let origins = pairs();
    let mut accepted = 0;
    for flags in 0..=255u8 {
        let expected = if flags & 0x01 == 0 {
            Err(Refusal::UserNotPresent)
        } else if flags & 0x04 == 0 {
            Err(Refusal::UserNotVerified)
        } else if flags & 0x10 != 0 && flags & 0x08 == 0 {
            Err(Refusal::BackupFlags)
        } else {
            Ok(AuthData { rp_id: "auth.example".into(), backup_eligible: flags & 0x08 != 0, backed_up: flags & 0x10 != 0 })
        };
        accepted += usize::from(expected.is_ok());
        assert_eq!(check_auth_data(&auth_data("auth.example", flags, &[]), "https://auth.example", &origins), expected, "flags {flags:#04x}");
    }
    // UP and UV both set (1 value in 4), and not BS without BE (3 in 4): 256 × 1/4 × 3/4.
    assert_eq!(accepted, 48);
}

#[test]
fn the_passkey_domain_must_be_the_one_paired_with_the_address_the_browser_named() {
    fresh();
    let origins = pairs();
    let ok = |rp: &str, origin: &str, list: &[(String, String)]| check_auth_data(&auth_data(rp, 0x05, &[]), origin, list).map(|a| a.rp_id).map_err(Refusal::code);
    assert_eq!(ok("auth.example", "https://auth.example", &origins), Ok("auth.example".into()));
    assert_eq!(ok("localhost", "http://localhost:8788", &origins), Ok("localhost".into()));
    // Each domain is allowed, each address is allowed, but not this pair.
    assert_eq!(ok("localhost", "https://auth.example", &origins), Err("rp_id_hash"));
    assert_eq!(ok("auth.example", "http://localhost:8788", &origins), Err("rp_id_hash"));
    // Not on the list at all; an address that is not on the list; an empty list.
    assert_eq!(ok("evil.example", "https://auth.example", &origins), Err("rp_id_hash"));
    assert_eq!(ok("auth.example", "https://evil.example", &origins), Err("rp_id_hash"));
    assert_eq!(ok("auth.example", "https://auth.example", &[]), Err("rp_id_hash"));
    // The hash is of the domain's exact bytes: no other case, no trailing dot, not the address.
    for near in ["Auth.example", "auth.example.", " auth.example", "https://auth.example", ""] {
        assert_eq!(ok(near, "https://auth.example", &origins), Err("rp_id_hash"), "{near:?}");
    }
    // One address may be paired with two domains (a sub-domain's page may use the parent domain): either is taken,
    // and the answer names the one the statement carries.
    let two = vec![("example".to_string(), "https://auth.example".to_string()), ("auth.example".to_string(), "https://auth.example".to_string())];
    assert_eq!(ok("auth.example", "https://auth.example", &two), Ok("auth.example".into()));
    assert_eq!(ok("example", "https://auth.example", &two), Ok("example".into()));
    // Every bit of the hash counts.
    for bit in 0..256 {
        let mut data = auth_data("auth.example", 0x05, &[]);
        data[bit / 8] ^= 1 << (bit % 8);
        assert_eq!(check_auth_data(&data, "https://auth.example", &origins).map_err(Refusal::code), Err("rp_id_hash"), "bit {bit}");
    }
}

#[test]
fn the_authenticator_data_is_37_to_512_bytes_and_nothing_after_the_flags_is_read() {
    fresh();
    let origins = pairs();
    let size = |len: usize| {
        let mut data = auth_data("auth.example", 0x05, &[]);
        data.resize(len, 0xee);
        check_auth_data(&data, "https://auth.example", &origins).map(|_| ()).map_err(Refusal::code)
    };
    for bad in [0, 1, 32, 33, 36, 513, 600, 1024] {
        assert_eq!(size(bad), Err("auth_data_size"), "{bad} bytes");
    }
    for good in [37, 38, 100, 511, 512] {
        assert_eq!(size(good), Ok(()), "{good} bytes");
    }
    assert_eq!((AUTH_DATA_MIN_BYTES, AUTH_DATA_MAX_BYTES), (37, 512));
    // The counter (bytes 33 to 36) and whatever follows are not read: any value gives the same answer.
    let mut rng = Rng(0xa07);
    for _ in 0..200 {
        let mut data = auth_data("auth.example", 0x1d, &rng.some_bytes(0, 475));
        data[33..37].copy_from_slice(&rng.bytes(4));
        assert_eq!(
            check_auth_data(&data, "https://auth.example", &origins),
            Ok(AuthData { rp_id: "auth.example".into(), backup_eligible: true, backed_up: true })
        );
    }
}
