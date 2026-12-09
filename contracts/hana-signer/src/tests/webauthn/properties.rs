//! Seeded properties of the parser and the whole check (docs/passkey-spec.md "Tests": "fuzzing of the proof parser
//! [and] the JSON scanner"; the JSON scanner's are in `client_data.rs`). Everything comes from a seeded generator, so
//! a failure reproduces from its seed and round. `PASSKEY_FUZZ_ROUNDS` multiplies the rounds (default 1), e.g.
//! `PASSKEY_FUZZ_ROUNDS=50 cargo test webauthn::properties` for a longer run.
//!
//!   1  a proof has one byte form: what is read writes back to the same bytes, and what is written reads back;
//!   2  every shorter form of a valid proof is "truncated" and every longer one "trailing";
//!   3  every single-bit change of a valid proof, and every changed character of its text, is refused: none
//!      verifies, so none opens the same identity or any other;
//!   4  no input makes the parser or the verifier panic.

use super::support::*;
use crate::webauthn::*;

const ALPHABET: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

fn random_aud(rng: &mut Rng) -> String {
    let target = rng.int(1, 128);
    let mut out = String::new();
    loop {
        let ch = match rng.int(0, 9) {
            0..=5 => char::from(rng.int(0x20, 0x7e) as u8),
            6 | 7 => char::from_u32(rng.int(0x80, 0x7ff) as u32).unwrap(),
            8 => char::from_u32(rng.int(0xe000, 0xffff) as u32).unwrap(),
            _ => char::from_u32(rng.int(0x10000, 0x10ffff) as u32).unwrap(),
        };
        if out.len() + ch.len_utf8() > target {
            return if out.is_empty() { "a".into() } else { out };
        }
        out.push(ch);
    }
}

/// A signature in ES256's form: r and s between 1 and (n − 1) / 2 (the first byte kept below 0x7f).
fn random_es256_sig(rng: &mut Rng) -> Vec<u8> {
    let mut sig = rng.bytes(64);
    sig[0] = rng.int(0, 0x7e) as u8;
    sig[32] = rng.int(0, 0x7e) as u8;
    sig[31] |= 1;
    sig[63] |= 1;
    sig
}

/// A proof in the one byte form, with random contents (it verifies under nothing).
fn random_proof(rng: &mut Rng, keys: &[PasskeyKey]) -> Proof {
    let registering = rng.chance(50);
    let key = rng.pick(keys).clone();
    let sig = if registering { key.alg == ALG_ES256 } else { rng.chance(50) };
    let (any_auth, any_client, any_time, soon) = (rng.int(37, 512), rng.int(0, 1024), rng.next(), NOW_MS + rng.int(0, 3_600_000) as u64);
    let auth_len = *rng.pick(&[37, 37, 512, any_auth]);
    let client_len = *rng.pick(&[0, 1, 1024, any_client]);
    Proof {
        form: if registering { Form::Registering { key, cred: arr32(&rng.bytes(32)) } } else { Form::Ordinary { cred: arr32(&rng.bytes(32)), key_id: arr32(&rng.bytes(32)) } },
        reserved: if rng.chance(80) { [0; 32] } else { arr32(&rng.bytes(32)) },
        aud: random_aud(rng),
        expires_at_ms: *rng.pick(&[0, 1, u64::MAX, any_time, soon]),
        nonce: arr32(&rng.bytes(32)),
        auth_data: rng.bytes(auth_len),
        client_data: rng.bytes(client_len),
        sig: if sig { random_es256_sig(rng) } else { rng.bytes(256) },
    }
}

fn vector_keys() -> Vec<PasskeyKey> {
    let file: near_sdk::serde_json::Value = near_sdk::serde_json::from_str(&identity_vectors_text()).unwrap();
    list(&file, "keys").iter().map(|k| PasskeyKey::checked(k["alg"].as_u64().unwrap() as u8, &bytes_of(k, "public_key")).unwrap()).collect()
}

/// One accepted proof of each form of each algorithm, as borsh bytes.
fn bases(v: &ProofVectors) -> Vec<(String, Vec<u8>)> {
    ["registering", "ordinary"]
        .iter()
        .flat_map(|form| [ALG_ES256, ALG_RS256].map(|alg| (format!("{} {form}", if alg == ALG_ES256 { "ES256" } else { "RS256" }), unhex(s(v.first(form, alg), "borsh_hex")))))
        .collect()
}

#[test]
fn property_1_what_is_written_reads_back_and_writes_back_to_the_same_bytes() {
    let keys = vector_keys();
    let mut rng = Rng(0x70a5_5e71);
    for round in 0..600 * rounds() {
        let proof = random_proof(&mut rng, &keys);
        let bytes = encode(&proof);
        let text = text_of(&bytes);
        if text.len() > MAX_PROOF_BYTES {
            assert_eq!(decode(&text), Err(Refusal::TextTooLong), "round {round}");
            continue;
        }
        assert_eq!(proof_bytes(&text), Ok(bytes.clone()), "round {round}");
        let back = decode(&text).unwrap_or_else(|r| panic!("round {round}: {}", r.code()));
        assert_eq!(back, proof, "round {round}");
        assert_eq!(encode(&back), bytes, "round {round}");
    }
}

#[test]
fn property_2_every_shorter_form_is_truncated_and_every_longer_one_trailing() {
    let v = ProofVectors::load();
    let mut rng = Rng(0x70a5_5e72);
    // Every accepted proof of the vectors, at every length.
    for a in v.accepted() {
        let bytes = unhex(s(a, "borsh_hex"));
        assert!(decode_bytes(&bytes).is_ok());
        for len in 0..bytes.len() {
            assert_eq!(decode_bytes(&bytes[..len]), Err(Refusal::ProofTruncated), "{}: cut to {len} of {} bytes", s(a, "label"), bytes.len());
        }
        for extra in [1usize, 2, 3, 4, 32, 64, 256] {
            let longer = [&bytes[..], &rng.bytes(extra)].concat();
            assert_eq!(decode_bytes(&longer), Err(Refusal::ProofTrailing), "{}: {extra} more", s(a, "label"));
            // In the text too (when it still fits): refused, never read as the shorter proof.
            let text = text_of(&longer);
            let got = v.verify(&text);
            assert!(matches!(got, Err(Refusal::ProofTrailing | Refusal::TextTooLong)), "{}: {}", s(a, "label"), code_of(&got));
        }
    }
}

#[test]
fn property_3_every_single_bit_change_of_a_valid_proof_is_refused() {
    let v = ProofVectors::load();
    let mut seen = std::collections::BTreeMap::new();
    for (kind, bytes) in bases(&v) {
        assert!(v.verify(&text_of(&bytes)).is_ok(), "{kind}");
        for bit in 0..bytes.len() * 8 {
            let mut changed = bytes.clone();
            changed[bit / 8] ^= 1 << (bit % 8);
            match v.verify(&text_of(&changed)) {
                Ok(got) => panic!("{kind}: bit {bit} changed and the proof still verifies, as {}", got.sub),
                Err(refusal) => *seen.entry(refusal.code()).or_insert(0usize) += 1,
            }
        }
    }
    // The changes land in every part of the proof: many different checks refuse them.
    assert!(seen.len() >= 20, "{seen:?}");
    for code in ["signature_invalid", "client_data_challenge", "no_record", "rp_id_hash", "reserved_not_zero", "client_data_json", "user_not_present", "user_not_verified"] {
        assert!(seen.contains_key(code), "{code}: {seen:?}");
    }
}

#[test]
fn property_3_a_sample_of_bit_changes_of_every_accepted_proof_is_refused() {
    let v = ProofVectors::load();
    let mut rng = Rng(0x70a5_5e73);
    for a in v.accepted() {
        let bytes = unhex(s(a, "borsh_hex"));
        for _ in 0..150 * rounds() {
            let bit = rng.int(0, bytes.len() * 8 - 1);
            let mut changed = bytes.clone();
            changed[bit / 8] ^= 1 << (bit % 8);
            let got = v.verify(&text_of(&changed));
            assert!(got.is_err(), "{}: bit {bit} changed and the proof still verifies", s(a, "label"));
        }
    }
}

#[test]
fn property_3_every_changed_dropped_or_added_character_of_the_text_is_refused() {
    let v = ProofVectors::load();
    let mut rng = Rng(0x70a5_5e74);
    for (kind, bytes) in bases(&v) {
        let text = text_of(&bytes);
        for round in 0..400 * rounds() {
            let mut chars = text.clone().into_bytes();
            let at = rng.int(0, chars.len() - 1);
            match rng.int(0, 3) {
                0 => {
                    let other = *rng.pick(ALPHABET);
                    if other == chars[at] {
                        continue;
                    }
                    chars[at] = other;
                }
                1 => {
                    chars.remove(at);
                }
                2 => chars.insert(at, *rng.pick(ALPHABET)),
                _ => chars[at] = *rng.pick(b"=+/. \n%"),
            }
            let changed = String::from_utf8(chars).unwrap();
            let got = v.verify(&changed);
            assert!(got.is_err(), "{kind}, round {round}: {changed} still verifies");
        }
        // Upper and lower case of the prefix, a space before it, a second copy of it.
        for other in [text.replacen("passkey:", "Passkey:", 1), format!(" {text}"), format!("passkey:{text}"), text.replacen("passkey:", "", 1), format!("{text}="), format!("{text}\n")] {
            assert!(v.verify(&other).is_err(), "{kind}: {other}");
        }
    }
}

#[test]
fn property_4_no_input_makes_the_parser_or_the_verifier_panic() {
    let v = ProofVectors::load();
    let keys = vector_keys();
    let mut rng = Rng(0x70a5_5e75);
    let all: Vec<Vec<u8>> = v.accepted().iter().map(|a| unhex(s(a, "borsh_hex"))).collect();
    for round in 0..3000 * rounds() {
        // Random bytes; a valid proof with a run of bytes replaced, removed or repeated; random fields in the form.
        let bytes = match round % 4 {
            0 => {
                let mut b = rng.some_bytes(0, 600);
                if rng.chance(70) && b.len() >= 3 {
                    b[0] = 1;
                    b[1] = rng.int(0, 1) as u8;
                    b[2] = rng.int(1, 2) as u8;
                }
                b
            }
            1 | 2 => {
                let mut b = rng.pick(&all).clone();
                for _ in 0..rng.int(1, 4) {
                    let at = rng.int(0, b.len() - 1);
                    let len = rng.int(1, 8).min(b.len() - at);
                    match rng.int(0, 3) {
                        0 => b.splice(at..at + len, rng.bytes(len)).for_each(drop),
                        1 => b.drain(at..at + len).for_each(drop),
                        2 => {
                            let run = b[at..at + len].to_vec();
                            b.splice(at..at, run).for_each(drop);
                        }
                        // A length field's worth of 0xff or 0x00.
                        _ => b.splice(at..at + len, vec![*rng.pick(&[0u8, 0xff]); len]).for_each(drop),
                    }
                    if b.is_empty() {
                        break;
                    }
                }
                b
            }
            _ => encode(&random_proof(&mut rng, &keys)),
        };
        let _ = decode_bytes(&bytes);
        let got = v.verify_at(&text_of(&bytes), *rng.pick(&[v.now_ms, 0, u64::MAX]));
        // Whatever it is, it is not one of the vectors' accepted proofs, so it is refused.
        assert!(got.is_err() || all.contains(&bytes), "round {round}: {} verifies", hex(&bytes));
    }
    // Any text at all.
    for _ in 0..2000 * rounds() {
        let len = rng.int(0, 120);
        let text: String = (0..len).map(|_| if rng.chance(80) { char::from(*rng.pick(ALPHABET)) } else { char::from_u32(rng.int(0, 0x2ff) as u32).unwrap_or('?') }).collect();
        let _ = decode(&text);
        let _ = decode(&format!("passkey:{text}"));
        assert!(v.verify(&format!("passkey:{text}")).is_err());
    }
}
