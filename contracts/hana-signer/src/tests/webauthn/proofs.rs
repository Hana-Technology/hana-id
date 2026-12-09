//! Whole proofs: the shared vectors (`passkey-proof-v1.json`: 38 to accept, 225 to refuse, one fault each), the
//! text and byte form, the claims, and what a proof can and cannot be moved to.

use std::cell::Cell;

use near_sdk::serde_json::Value;

use super::support::*;
use crate::webauthn::*;

/// The vectors file this code was checked against (packages/core/scripts/gen-passkey-vectors.mjs writes it; the
/// TypeScript tests hold it current with `--check`). A changed file must be read again here, not just re-pinned.
const VECTORS_SHA256: &str = "a618fc696df0ae88fe5bdbcc8440e6fb629701b4a8459e269d2ac07e0a08bdb5";

#[test]
fn the_proof_vectors_are_the_file_this_code_was_checked_against() {
    fresh();
    assert_eq!(sha256_hex(proof_vectors_text().as_bytes()), VECTORS_SHA256);
}

fn decoded(a: &Value) -> Proof {
    decode(s(a, "proof")).unwrap_or_else(|r| panic!("{}: {}", s(a, "label"), r.code()))
}

#[test]
fn every_accepted_proof_of_the_vectors_is_accepted_as_the_vectors_say() {
    let v = ProofVectors::load();
    assert_eq!(v.accepted().len(), 38);
    let mut kinds = std::collections::HashSet::new();
    for a in v.accepted() {
        let label = s(a, "label");
        let text = s(a, "proof");
        assert!(is_proof(text), "{label}");
        let bytes = proof_bytes(text).unwrap_or_else(|r| panic!("{label}: {}", r.code()));
        assert_eq!(hex(&bytes), s(a, "borsh_hex"), "{label}");

        // The fields, as read.
        let proof = decoded(a);
        let f = &a["fields"];
        match &proof.form {
            Form::Registering { key, cred } => {
                assert_eq!(s(a, "form"), "registering", "{label}");
                assert_eq!((u64::from(key.alg), hex(&key.key)), (a["alg"].as_u64().unwrap(), s(f, "public_key").to_string()), "{label}");
                assert_eq!(hex(cred), s(f, "cred"), "{label}");
                assert!(f.get("key_id").is_none(), "{label}");
            }
            Form::Ordinary { cred, key_id } => {
                assert_eq!(s(a, "form"), "ordinary", "{label}");
                assert_eq!((hex(cred), hex(key_id)), (s(f, "cred").to_string(), s(f, "key_id").to_string()), "{label}");
                assert!(f.get("public_key").is_none(), "{label}");
            }
        }
        assert_eq!(hex(&proof.reserved), s(f, "reserved"), "{label}");
        assert_eq!(proof.aud, s(f, "aud"), "{label}");
        assert_eq!(Some(proof.expires_at_ms), f["expires_at_ms"].as_u64(), "{label}");
        assert_eq!(hex(&proof.nonce), s(f, "nonce"), "{label}");
        assert_eq!(hex(&proof.auth_data), s(f, "a_data"), "{label}");
        assert_eq!(hex(&proof.client_data), s(f, "client_data"), "{label}");
        assert_eq!(proof.client_data, s(a, "client_data_text").as_bytes(), "{label}");
        assert_eq!(hex(&proof.sig), s(f, "sig"), "{label}");
        assert_eq!(b64url(&challenge(&proof)), s(a, "challenge_b64url"), "{label}");
        // One byte form: what was read writes back to the same bytes.
        assert_eq!(encode(&proof), bytes, "{label}");

        // The verdict.
        let got = v.verify(text).unwrap_or_else(|r| panic!("{label}: refused, {}", r.code()));
        let e = &a["expect"];
        assert_eq!(s(e, "provider"), PROVIDER, "{label}");
        assert_eq!(got.aud, s(e, "aud"), "{label}");
        assert_eq!(got.sub, s(e, "sub"), "{label}");
        assert_eq!(got.nonce_text(), s(e, "nonce"), "{label}");
        assert_eq!(got.nonce_text(), crate::oidc::b64url(&got.nonce), "{label}: the text a token's nonce claim would be");
        assert_eq!(Some(u64::from(got.key.alg)), e["alg"].as_u64(), "{label}");
        assert_eq!(hex(&got.key.key), s(e, "public_key"), "{label}");
        assert_eq!(hex(&got.key_id), s(e, "key_id"), "{label}");
        assert_eq!(got.sub, hex(&got.key_id), "{label}");
        assert_eq!(hex(&got.cred), s(e, "cred"), "{label}");
        assert_eq!(got.rp_id, s(e, "rp_id"), "{label}");
        assert_eq!(got.origin, s(e, "origin"), "{label}");
        assert_eq!(Some(got.backup_eligible), e["backup_eligible"].as_bool(), "{label}");
        assert_eq!(Some(got.backed_up), e["backed_up"].as_bool(), "{label}");
        assert_eq!(got.registering, s(a, "form") == "registering", "{label}");
        assert_eq!(got.expires_at_ms, proof.expires_at_ms, "{label}");
        if let Some(not_sub) = a.get("not_sub").and_then(Value::as_str) {
            assert_ne!(got.sub, not_sub, "{label}");
        }
        kinds.insert((got.registering, got.key.alg));
    }
    assert_eq!(kinds.len(), 4, "both forms of both algorithms");
}

#[test]
fn every_refused_proof_of_the_vectors_is_refused_with_the_vectors_code() {
    let v = ProofVectors::load();
    let refused = list(&v.file, "refused");
    assert_eq!(refused.len(), 225);
    let mut wrong = Vec::new();
    let mut codes = std::collections::HashSet::new();
    for r in refused {
        let now_ms = r.get("now_ms").and_then(Value::as_u64).unwrap_or(v.now_ms);
        let got = v.verify_at(s(r, "proof"), now_ms);
        if code_of(&got) != s(r, "refusal") {
            wrong.push(format!("{}: {}, expected {}", s(r, "label"), code_of(&got), s(r, "refusal")));
        }
        codes.insert(s(r, "refusal").to_string());
    }
    assert!(wrong.is_empty(), "{} of {} wrong:\n{}", wrong.len(), refused.len(), wrong.join("\n"));
    // Every refusal the contract has is shown by a vector, but the one its own storage can't give.
    let missing: Vec<&str> = Refusal::ALL.iter().map(|r| r.code()).filter(|c| !codes.contains(*c)).collect();
    assert_eq!(missing, ["key_length", "record_mismatch"]);
}

// ===================================================================================================================
// The text (check 1)
// ===================================================================================================================

#[test]
fn the_text_is_at_most_4096_bytes_and_starts_with_the_prefix() {
    assert_eq!((PROOF_PREFIX, MAX_PROOF_BYTES), ("passkey:", 4096));
    let body = |len: usize| "A".repeat(len - PROOF_PREFIX.len());
    // At the limit the text is read (and refused for what it holds); one byte more and it is not read at all.
    assert_eq!(proof_bytes(&format!("passkey:{}", body(4096))).map(|b| b.len()), Ok(3066));
    assert_eq!(proof_bytes(&format!("passkey:{}", body(4097))), Err(Refusal::TextTooLong));
    assert_eq!(decode(&format!("passkey:{}", body(4096))).map_err(Refusal::code), Err("proof_version"));
    // The limit counts bytes, and comes before everything else.
    assert_eq!(proof_bytes(&"é".repeat(2049)), Err(Refusal::TextTooLong));
    assert_eq!(proof_bytes(&"x".repeat(4097)), Err(Refusal::TextTooLong));

    for text in ["", "eyJhbGciOiJSUzI1NiJ9.e30.AQ", "{\"payload\":\"e30\"}", "passkey", "Passkey:AQ", "PASSKEY:AQ", " passkey:AQ", "passkey AQ"] {
        assert!(!is_proof(text), "{text:?}");
        assert_eq!(proof_bytes(text), Err(Refusal::TextPrefix), "{text:?}");
    }
    assert!(is_proof("passkey:"));
    assert_eq!(proof_bytes("passkey:"), Ok(vec![]));
    assert_eq!(decode("passkey:").map_err(Refusal::code), Err("proof_truncated"));
}

#[test]
fn the_text_is_base64url_in_its_one_spelling() {
    // 1, 2 and 3 bytes: 2, 3 and 4 characters, the unused bits zero.
    assert_eq!(proof_bytes("passkey:AQ"), Ok(vec![1]));
    assert_eq!(proof_bytes("passkey:AQI"), Ok(vec![1, 2]));
    assert_eq!(proof_bytes("passkey:AQID"), Ok(vec![1, 2, 3]));
    assert_eq!(proof_bytes("passkey:-_-_"), Ok(vec![0xfb, 0xff, 0xbf]));
    let refused = [
        "passkey:AQ==",     // padding
        "passkey:AQI=",     // padding
        "passkey:AR",       // unused bits set (2 characters)
        "passkey:AQJ",      // unused bits set (3 characters)
        "passkey:A",        // an impossible length
        "passkey:AQIDA",    // an impossible length
        "passkey:+/+/",     // the other base64 alphabet
        "passkey:AQ ID",    // a space
        "passkey:AQID\n",   // a line end
        " passkey:AQID",    // (this one has no prefix: see below)
        "passkey:AQI.",     // a character outside the alphabet
        "passkey:AQIé",     // not ASCII
        "passkey:passkey:", // a second prefix
        "passkey:AQ\0D",    // a zero byte
    ];
    for text in refused {
        let expected = if text.starts_with("passkey:") { Refusal::TextBase64 } else { Refusal::TextPrefix };
        assert_eq!(proof_bytes(text), Err(expected), "{text:?}");
    }
    // Every text that is read writes back to itself: seeded, with every length around the 3-byte groups.
    let mut rng = Rng(0xb64);
    for round in 0..300 * rounds() {
        let bytes = rng.some_bytes(0, 40);
        let text = text_of(&bytes);
        assert_eq!(proof_bytes(&text), Ok(bytes.clone()), "round {round}");
        // Any other last character that decodes to the same bytes (unused bits set) is refused.
        if !bytes.len().is_multiple_of(3) {
            let alphabet = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
            let last = *text.as_bytes().last().unwrap();
            for other in alphabet.iter().filter(|c| **c != last) {
                let mut changed = text.clone().into_bytes();
                *changed.last_mut().unwrap() = *other;
                let changed = String::from_utf8(changed).unwrap();
                match proof_bytes(&changed) {
                    Err(Refusal::TextBase64) => {}
                    Ok(other_bytes) => assert_ne!(other_bytes, bytes, "round {round}: {changed} is a second spelling"),
                    Err(other) => panic!("round {round}: {}", other.code()),
                }
            }
        }
    }
}

// ===================================================================================================================
// The byte form (check 1)
// ===================================================================================================================

/// The bytes of an ordinary proof up to and excluding `aud`'s length: version, form, cred, key_id, reserved.
fn ordinary_head() -> Vec<u8> {
    let mut out = vec![PROOF_VERSION, FORM_ORDINARY];
    out.extend_from_slice(&[0x11; 96]);
    out
}

fn u32le(n: u32) -> [u8; 4] {
    n.to_le_bytes()
}

#[test]
fn each_length_is_checked_against_its_bound_as_it_is_read() {
    // A length outside its bound is that field's refusal even when no byte follows it: it is never "truncated",
    // and never an attempt to read (or reserve) what it claims.
    let head = ordinary_head();
    let with = |more: &[&[u8]]| [&head[..], &more.concat()].concat();
    let code = |bytes: Vec<u8>| decode_bytes(&bytes).map_err(Refusal::code).map(|_| "ok");

    for bad in [0u32, 129, 130, 0x100, 0x1_0000, 0x8000_0000, u32::MAX] {
        assert_eq!(code(with(&[&u32le(bad)])), Err("aud_invalid"), "aud length {bad}");
    }
    for good in [1u32, 2, 127, 128] {
        assert_eq!(code(with(&[&u32le(good)])), Err("proof_truncated"), "aud length {good}");
    }
    // Not UTF-8, in each way: a stray continuation byte, a cut character, an overlong form, a surrogate, beyond U+10FFFF.
    for bad in [&[0x80u8][..], &[0xc3], &[0xc0, 0xaf], &[0xed, 0xa0, 0x80], &[0xf4, 0x90, 0x80, 0x80], &[0xff]] {
        assert_eq!(code(with(&[&u32le(bad.len() as u32), bad])), Err("aud_invalid"), "aud {bad:02x?}");
    }

    let to_auth = with(&[&u32le(1), b"a", &[0u8; 8], &[0x22; 32]]);
    let after = |base: &[u8], more: &[&[u8]]| [base, &more.concat()].concat();
    for bad in [0u32, 36, 513, 0x1_0000, u32::MAX] {
        assert_eq!(code(after(&to_auth, &[&u32le(bad)])), Err("auth_data_size"), "auth_data length {bad}");
    }
    for good in [37u32, 512] {
        assert_eq!(code(after(&to_auth, &[&u32le(good)])), Err("proof_truncated"), "auth_data length {good}");
    }

    let to_client = after(&to_auth, &[&u32le(37), &[0x33; 37]]);
    for bad in [1025u32, 0x1_0000, u32::MAX] {
        assert_eq!(code(after(&to_client, &[&u32le(bad)])), Err("client_data_size"), "client_data length {bad}");
    }
    for good in [0u32, 1024] {
        assert_eq!(code(after(&to_client, &[&u32le(good)])), Err("proof_truncated"), "client_data length {good}");
    }

    let to_sig = after(&to_client, &[&u32le(2), b"{}"]);
    for bad in [0u32, 1, 63, 65, 128, 255, 257, 512, u32::MAX] {
        assert_eq!(code(after(&to_sig, &[&u32le(bad)])), Err("sig_size"), "sig length {bad}");
    }
    for good in [64u32, 256] {
        assert_eq!(code(after(&to_sig, &[&u32le(good)])), Err("proof_truncated"), "sig length {good}");
    }
    // Whole: an ordinary proof with a 256-byte signature (its algorithm is the record's, so its form is not judged yet).
    let whole = after(&to_sig, &[&u32le(256), &[0x44; 256]]);
    assert_eq!(code(whole.clone()), Ok("ok"));
    assert_eq!(code(after(&whole, &[&[0]])), Err("proof_trailing"));
    // The same with a 64-byte signature is held to ES256's form.
    assert_eq!(code(after(&to_sig, &[&u32le(64), &[0xff; 64]])), Err("sig_range"));
    assert_eq!(code(after(&to_sig, &[&u32le(64), &[0x01; 64]])), Ok("ok"));
}

#[test]
fn the_version_the_form_and_the_algorithm_have_no_other_value() {
    let v = ProofVectors::load();
    let registering = unhex(s(v.first("registering", ALG_ES256), "borsh_hex"));
    for byte in 0..=255u8 {
        let mut b = registering.clone();
        b[0] = byte;
        assert_eq!(decode_bytes(&b).is_ok(), byte == 1, "version {byte}");
        if byte != 1 {
            assert_eq!(decode_bytes(&b).map_err(Refusal::code), Err("proof_version"), "version {byte}");
        }
        let mut b = registering.clone();
        b[1] = byte;
        if byte > 1 {
            assert_eq!(decode_bytes(&b).map_err(Refusal::code), Err("proof_form"), "form {byte}");
        }
        let mut b = registering.clone();
        b[2] = byte;
        if byte != 1 && byte != 2 {
            assert_eq!(decode_bytes(&b).map_err(Refusal::code), Err("proof_alg"), "alg {byte}");
        }
    }
    // The checks are in the order of the bytes: a wrong version is named before a wrong form.
    let mut b = registering;
    b[0] = 2;
    b[1] = 9;
    assert_eq!(decode_bytes(&b).map_err(Refusal::code), Err("proof_version"));
    assert_eq!(decode_bytes(&[]).map_err(Refusal::code), Err("proof_truncated"));
    assert_eq!(decode_bytes(&[1]).map_err(Refusal::code), Err("proof_truncated"));
    assert_eq!(decode_bytes(&[1, 0]).map_err(Refusal::code), Err("proof_truncated"));
}

#[test]
fn a_registering_proofs_signature_has_its_algorithms_form() {
    let v = ProofVectors::load();
    // RS256 key, 64-byte signature; ES256 key, 256-byte signature: refused as the proof is read.
    let mut rs = decoded(v.first("registering", ALG_RS256));
    rs.sig = vec![1; 64];
    assert_eq!(decode_bytes(&encode(&rs)).map_err(Refusal::code), Err("sig_size"));
    let mut es = decoded(v.first("registering", ALG_ES256));
    es.sig = vec![1; 256];
    assert_eq!(decode_bytes(&encode(&es)).map_err(Refusal::code), Err("sig_size"));
}

#[test]
fn an_ordinary_proofs_signature_has_the_form_of_the_records_algorithm() {
    let v = ProofVectors::load();
    // The proof alone does not say its algorithm: the record does, and the signature's size is checked against it
    // before any host call.
    let mut es = decoded(v.first("ordinary", ALG_ES256));
    es.sig = vec![1; 256];
    assert_eq!(code_of(&v.verify(&text_of(&encode(&es)))), "sig_size");
    let mut rs = decoded(v.first("ordinary", ALG_RS256));
    rs.sig = decoded(v.first("ordinary", ALG_ES256)).sig;
    assert_eq!(code_of(&v.verify(&text_of(&encode(&rs)))), "sig_size");
}

// ===================================================================================================================
// The claims (check 3)
// ===================================================================================================================

#[test]
fn a_proof_is_good_from_now_until_its_end_and_ends_at_most_an_hour_ahead() {
    let v = ProofVectors::load();
    assert_eq!(MAX_AHEAD_MS, 3_600_000);
    let a = v.first("ordinary", ALG_ES256);
    let text = s(a, "proof");
    let exp = decoded(a).expires_at_ms;
    let at = |now: u64| code_of(&v.verify_at(text, now));
    assert_eq!(at(exp - 1), "ok");
    assert_eq!(at(exp), "expired");
    assert_eq!(at(exp + 1), "expired");
    assert_eq!(at(u64::MAX), "expired");
    assert_eq!(at(exp - MAX_AHEAD_MS), "ok");
    assert_eq!(at(exp - MAX_AHEAD_MS - 1), "expires_too_far");
    assert_eq!(at(0), "expires_too_far");

    // The end time is 8 bytes and every value is read: none wraps, none overflows the sum.
    let mut p = decoded(a);
    for (expires_at_ms, now, expected) in [
        (u64::MAX, u64::MAX, "expired"),
        (u64::MAX, u64::MAX - 1, "client_data_challenge"), // in time; the challenge is another now
        (u64::MAX, u64::MAX - MAX_AHEAD_MS - 1, "expires_too_far"),
        (u64::MAX, 0, "expires_too_far"),
        (0, 0, "expired"),
        (1, 0, "client_data_challenge"),
        (1 << 53, NOW_MS, "expires_too_far"),
    ] {
        p.expires_at_ms = expires_at_ms;
        assert_eq!(code_of(&v.verify_at(&text_of(&encode(&p)), now)), expected, "end {expires_at_ms}, now {now}");
    }
}

#[test]
fn reserved_is_all_zero() {
    let v = ProofVectors::load();
    let base = decoded(v.first("ordinary", ALG_ES256));
    for bit in 0..256 {
        let mut p = base.clone();
        p.reserved[bit / 8] ^= 1 << (bit % 8);
        assert_eq!(code_of(&v.verify(&text_of(&encode(&p)))), "reserved_not_zero", "bit {bit}");
    }
}

// ===================================================================================================================
// What a proof cannot be moved to
// ===================================================================================================================

#[test]
fn a_registering_proof_cannot_carry_another_key_or_another_passkeys_id() {
    let v = ProofVectors::load();
    let base = decoded(v.first("registering", ALG_ES256));
    let Form::Registering { key, cred } = base.form.clone() else { unreachable!() };

    // The two keys a signature verifies under (docs/passkey-spec.md "Why the key is signed"): the vectors name
    // them. With the other key in the proof, the expected challenge is another, so the statement no longer matches.
    let recovery = list(&v.file, "recovery").iter().find(|r| s(r, "sig") == hex(&base.sig)).expect("the recovery case of this signature");
    assert_eq!(s(recovery, "signer"), hex(&key.key));
    let other = list(recovery, "candidates").iter().map(|c| unhex(c.as_str().unwrap())).find(|c| *c != key.key).expect("the other key");
    // (The signature alone does verify under it: only the challenge stops the swap.)
    fresh();
    assert!(es256_verify(&other, &unhex(s(recovery, "message")), &base.sig));
    let swapped = Proof { form: Form::Registering { key: PasskeyKey::checked(ALG_ES256, &other).unwrap(), cred }, ..base.clone() };
    assert_eq!(code_of(&v.verify(&text_of(&encode(&swapped)))), "client_data_challenge");

    // Another passkey's id.
    let mut other_cred = cred;
    other_cred[7] ^= 0x40;
    let moved = Proof { form: Form::Registering { key: key.clone(), cred: other_cred }, ..base.clone() };
    assert_eq!(code_of(&v.verify(&text_of(&encode(&moved)))), "client_data_challenge");

    // Every other claim.
    let mut p = base.clone();
    p.aud = "passkey:s2".into();
    assert_eq!(code_of(&v.verify(&text_of(&encode(&p)))), "client_data_challenge");
    let mut p = base.clone();
    p.nonce[0] ^= 1;
    assert_eq!(code_of(&v.verify(&text_of(&encode(&p)))), "client_data_challenge");
    let mut p = base.clone();
    p.expires_at_ms += 1;
    assert_eq!(code_of(&v.verify(&text_of(&encode(&p)))), "client_data_challenge");
}

#[test]
fn a_proof_of_one_form_is_never_a_proof_of_the_other() {
    let v = ProofVectors::load();
    // A registering proof's statements and signature, sent as an ordinary proof for the same key (whose record
    // exists), and the reverse: the two challenges start with different words, so neither matches.
    let registering = decoded(v.first("registering", ALG_ES256));
    let Form::Registering { key, cred } = registering.form.clone() else { unreachable!() };
    assert!(v.records.contains_key(&(cred, key.id())));
    let as_ordinary = Proof { form: Form::Ordinary { cred, key_id: key.id() }, ..registering };
    assert_eq!(code_of(&v.verify(&text_of(&encode(&as_ordinary)))), "client_data_challenge");

    let ordinary = decoded(v.first("ordinary", ALG_ES256));
    let Form::Ordinary { cred, key_id } = ordinary.form.clone() else { unreachable!() };
    let key = v.records[&(cred, key_id)].clone();
    let as_registering = Proof { form: Form::Registering { key, cred }, ..ordinary };
    assert_eq!(code_of(&v.verify(&text_of(&encode(&as_registering)))), "client_data_challenge");
}

#[test]
fn an_ordinary_proof_is_verified_under_the_record_and_nothing_else() {
    let v = ProofVectors::load();
    let a = v.first("ordinary", ALG_ES256);
    let base = decoded(a);
    let Form::Ordinary { cred, key_id } = base.form.clone() else { unreachable!() };
    let key = v.records[&(cred, key_id)].clone();

    // Another place in the records: no record there.
    for bit in [0, 100, 255] {
        let mut other = cred;
        other[bit / 8] ^= 1 << (bit % 8);
        let p = Proof { form: Form::Ordinary { cred: other, key_id }, ..base.clone() };
        assert_eq!(code_of(&v.verify(&text_of(&encode(&p)))), "no_record", "cred bit {bit}");
        let mut other = key_id;
        other[bit / 8] ^= 1 << (bit % 8);
        let p = Proof { form: Form::Ordinary { cred, key_id: other }, ..base.clone() };
        assert_eq!(code_of(&v.verify(&text_of(&encode(&p)))), "no_record", "key_id bit {bit}");
    }

    // Another passkey's record (they exist): the signature is not that key's. (One signature does verify under
    // two keys, and the vectors hold a record for the other key of one of theirs: then the identity is that other
    // key's, never this one's.)
    let (mut refused, mut as_the_other_key) = (0, 0);
    for (place, other) in v.records.iter().filter(|(place, k)| k.alg == ALG_ES256 && place.1 != key_id) {
        let p = Proof { form: Form::Ordinary { cred: place.0, key_id: place.1 }, ..base.clone() };
        match v.verify(&text_of(&encode(&p))) {
            Err(refusal) => {
                assert_eq!(refusal, Refusal::SignatureInvalid);
                refused += 1;
            }
            Ok(got) => {
                assert_eq!((got.sub.clone(), got.sub == hex(&key_id)), (other.sub(), false));
                as_the_other_key += 1;
            }
        }
    }
    assert_eq!((refused, as_the_other_key), (1, 1));

    // A reader that answers with a key that is not the one `key_id` names is not believed, whatever the key: the
    // identity is always the key's own fingerprint, and it must be the fingerprint the proof asked for.
    let text = s(a, "proof");
    for (_, wrong) in v.records.iter().filter(|(place, _)| place.1 != key_id) {
        fresh();
        assert_eq!(code_of(&verify(text, v.now_ms, &v.origins, |_, _| Some(wrong.clone()))), "record_mismatch");
    }
    // Not even a key of an unknown algorithm, or of a wrong length, can be handed in.
    for bad in [PasskeyKey { alg: 3, key: key.key.clone() }, PasskeyKey { alg: ALG_ES256, key: key.key[..32].to_vec() }, PasskeyKey { alg: ALG_RS256, key: key.key.clone() }] {
        fresh();
        assert_eq!(code_of(&verify(text, v.now_ms, &v.origins, |_, _| Some(bad))), "record_mismatch");
    }
    fresh();
    assert_eq!(code_of(&verify(text, v.now_ms, &v.origins, |_, _| None)), "no_record");
    // Even when the proof names the fingerprint of such a thing, so that the reader's answer "matches": a record
    // that is no key of the identity rule's form is not a record. No registering proof could have carried it, so
    // the contract's storage never holds one; a reader that hands one in is refused before any signature check.
    let rsa = v.records.values().find(|k| k.alg == ALG_RS256).expect("an RS256 record").key.clone();
    let rsa_with = |at: usize, byte: u8| {
        let mut out = rsa.clone();
        out[at] = byte;
        PasskeyKey { alg: ALG_RS256, key: out }
    };
    let es_with = |at: usize, byte: u8| {
        let mut out = key.key.clone();
        out[at] = byte;
        PasskeyKey { alg: ALG_ES256, key: out }
    };
    let malformed = [
        PasskeyKey { alg: 3, key: key.key.clone() },
        PasskeyKey { alg: 0, key: key.key.clone() },
        PasskeyKey { alg: ALG_ES256, key: key.key[..32].to_vec() },
        PasskeyKey { alg: ALG_ES256, key: [&key.key[..], &[0]].concat() },
        PasskeyKey { alg: ALG_ES256, key: Vec::new() },
        PasskeyKey { alg: ALG_RS256, key: key.key.clone() },
        // ES256: an uncompressed-point prefix, a zero prefix, X at the field prime and above it.
        es_with(0, 0x04),
        es_with(0, 0x00),
        PasskeyKey { alg: ALG_ES256, key: [&[0x02][..], &P256_P[..]].concat() },
        PasskeyKey { alg: ALG_ES256, key: [&[0x03][..], &[0xff; 32][..]].concat() },
        // RS256: each rule of the form. The last two are the dangerous ones: with an exponent of 1 or 3 a
        // "signature" can be made without the private key.
        rsa_with(0, 0xff),
        rsa_with(4, 0x7f),
        rsa_with(4 + 255, rsa[4 + 255] & 0xfe),
        rsa_with(4 + 256, 2),
        rsa_with(4 + 256 + 4, 0x00),
        PasskeyKey { alg: ALG_RS256, key: [&rsa[..264], &[0x00, 0x00, 0x01][..]].concat() },
        PasskeyKey { alg: ALG_RS256, key: [&rsa[..264], &[0x00, 0x00, 0x03][..]].concat() },
        PasskeyKey { alg: ALG_RS256, key: rsa[..266].to_vec() },
        PasskeyKey { alg: ALG_RS256, key: [&rsa[..], &[0]].concat() },
    ];
    for bad in &malformed {
        // Whatever the signature's size: the record is judged first.
        for sig in [base.sig.clone(), vec![1u8; 256]] {
            fresh();
            let p = Proof { form: Form::Ordinary { cred, key_id: bad.id() }, sig, ..base.clone() };
            let got = verify(&text_of(&encode(&p)), v.now_ms, &v.origins, |_, _| Some(bad.clone()));
            assert_eq!(code_of(&got), "record_mismatch", "alg {} key {}", bad.alg, hex(&bad.key));
        }
    }
    // The one rule of the form that is not asked of a record is "on the curve" (it costs about twice a whole ES256
    // check): such a record goes on to the signature check, where no signature verifies under a key with no point.
    let no_point = PasskeyKey { alg: ALG_ES256, key: [&[0x02][..], &[0u8; 31][..], &[1][..]].concat() };
    assert_eq!(key_problem(ALG_ES256, &no_point.key), Some(Refusal::KeyNotOnCurve));
    fresh();
    let p = Proof { form: Form::Ordinary { cred, key_id: no_point.id() }, ..base.clone() };
    assert_eq!(code_of(&verify(&text_of(&encode(&p)), v.now_ms, &v.origins, |_, _| Some(no_point.clone()))), "signature_invalid");

    // WHAT THE CALLER MUST HOLD (piece 3): `cred` is not signed in an ordinary proof. It is only the record's place.
    // A reader that returned this key under another `cred` would let the proof through, as the same identity (the
    // `sub` is the key's, never the place's). The contract's record is written only by a registering proof, which
    // does sign `cred`, so a record's place is always one its key signed for.
    let mut elsewhere = cred;
    elsewhere[0] ^= 1;
    let p = Proof { form: Form::Ordinary { cred: elsewhere, key_id }, ..base };
    fresh();
    let got = verify(&text_of(&encode(&p)), v.now_ms, &v.origins, |_, _| Some(key.clone())).expect("accepted under the record's key");
    assert_eq!((got.sub.as_str(), got.cred), (s(&a["expect"], "sub"), elsewhere));
}

#[test]
fn the_record_is_read_once_for_an_ordinary_proof_and_never_for_a_registering_one() {
    let v = ProofVectors::load();
    for a in v.accepted() {
        let reads = Cell::new(0);
        let asked = Cell::new(None);
        fresh();
        let got = verify(s(a, "proof"), v.now_ms, &v.origins, |cred, key_id| {
            reads.set(reads.get() + 1);
            asked.set(Some((*cred, *key_id)));
            v.records.get(&(*cred, *key_id)).cloned()
        });
        assert!(got.is_ok(), "{}", s(a, "label"));
        if s(a, "form") == "registering" {
            assert_eq!(reads.get(), 0, "{}", s(a, "label"));
        } else {
            assert_eq!(reads.get(), 1, "{}", s(a, "label"));
            assert_eq!(asked.get().map(|(c, k)| (hex(&c), hex(&k))), Some((s(&a["fields"], "cred").to_string(), s(&a["fields"], "key_id").to_string())));
        }
    }
    // A proof refused for its form never reaches the records.
    fresh();
    let reads = Cell::new(0);
    let _ = verify("passkey:AQE", v.now_ms, &v.origins, |_, _| {
        reads.set(reads.get() + 1);
        None
    });
    assert_eq!(reads.get(), 0);
}

#[test]
fn the_checks_run_in_the_specs_order() {
    let v = ProofVectors::load();
    // An ordinary proof with every later fault at once is refused for the earliest check, one fault repaired at a
    // time: record (2), signature form (2), end time (3), reserved (3), challenge (4, shown at 5), statement (5),
    // authenticator data (6), signature (7).
    let a = v.first("ordinary", ALG_ES256);
    let good = decoded(a);
    let Form::Ordinary { cred, key_id } = good.form.clone() else { unreachable!() };
    let mut p = good.clone();
    p.form = Form::Ordinary { cred: [0; 32], key_id };
    p.sig = vec![1; 256];
    p.reserved[0] = 1;
    p.nonce[0] ^= 1;
    p.auth_data[32] = 0;
    p.auth_data[0] ^= 1;
    let late = v.now_ms + 2 * MAX_AHEAD_MS;
    let step = |p: &Proof, now: u64| code_of(&v.verify_at(&text_of(&encode(p)), now));
    assert_eq!(step(&p, late), "no_record");
    p.form = Form::Ordinary { cred, key_id };
    assert_eq!(step(&p, late), "sig_size");
    p.sig = good.sig.clone();
    p.sig[40] ^= 1;
    assert_eq!(step(&p, late), "expired");
    assert_eq!(step(&p, 0), "expires_too_far");
    assert_eq!(step(&p, v.now_ms), "reserved_not_zero");
    p.reserved[0] = 0;
    assert_eq!(step(&p, v.now_ms), "client_data_challenge");
    p.nonce = good.nonce;
    assert_eq!(step(&p, v.now_ms), "rp_id_hash");
    p.auth_data[0] ^= 1;
    assert_eq!(step(&p, v.now_ms), "user_not_present");
    p.auth_data[32] = 0x01;
    assert_eq!(step(&p, v.now_ms), "user_not_verified");
    p.auth_data[32] = 0x15;
    assert_eq!(step(&p, v.now_ms), "backup_flags");
    p.auth_data[32] = 0x1d;
    // The flags are signed: another value of them is another message.
    assert_eq!(step(&p, v.now_ms), "signature_invalid");
    p.auth_data[32] = good.auth_data[32];
    assert_eq!(step(&p, v.now_ms), "signature_invalid");
    p.sig = good.sig.clone();
    assert_eq!(step(&p, v.now_ms), "ok");
}

#[test]
fn a_refused_proof_proves_nothing_and_an_accepted_one_only_its_own_identity() {
    let v = ProofVectors::load();
    // No accepted proof of the vectors is accepted as any other `sub` than its key's, whatever the records say:
    // each is verified against a reader that offers every record of the vectors under every place.
    for a in v.accepted().iter().filter(|a| s(a, "form") == "ordinary") {
        for (_, offered) in v.records.iter() {
            fresh();
            match verify(s(a, "proof"), v.now_ms, &v.origins, |_, _| Some(offered.clone())) {
                Ok(got) => assert_eq!((got.sub.as_str(), &got.key), (s(&a["expect"], "sub"), offered), "{}", s(a, "label")),
                Err(refusal) => assert_eq!(refusal, Refusal::RecordMismatch, "{}", s(a, "label")),
            }
        }
    }
}
