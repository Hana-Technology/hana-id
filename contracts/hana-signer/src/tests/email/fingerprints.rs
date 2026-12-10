//! Wallet fingerprints (instant sign-in, option B; `docs/instant-signin-spec.md` "Tests", contract unit; D982 piece
//! 2): the shared vectors of `packages/core` reproduced byte for byte, every check of `record_wallet_fingerprints` with
//! its failing case, the write-once rules, storage, the views, and that nothing about sessions, derivation or paths
//! changes.

use std::collections::HashMap;

use super::*;
use crate::exit::{MAX_EXIT_SESSION_MS, MAX_EXIT_USES};
use crate::fingerprints::{parse_path, write_payload, WRITE_COUNTER, WRITE_PREFIX};
use crate::sessions::{create_proof_bytes, QueueEntry, StoredSession, REVOKE_PAYLOAD};
use crate::{WalletFingerprint, WalletFingerprintsView, FINGERPRINT_CHAINS, FINGERPRINT_DERIVATION_VERSIONS, FINGERPRINT_GENERATION};

// ===================================================================================================================
// The shared vectors (packages/core/test/vectors/wallet-fingerprint-v1.json, generated in TypeScript by piece 1)
// ===================================================================================================================

/// The vectors file's text, read at run time through the repo root: a Rust input outside contracts/, so it is listed in
/// `RUST_EXTERNAL_INPUTS` (scripts/ci-changes.mjs) and a change to it runs the Rust checks (the guard in
/// scripts/test/ci-changes.test.ts finds this path by its `expect("repo root")`).
fn vectors_text() -> String {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .and_then(|contracts| contracts.parent())
        .expect("repo root").join("packages").join("core").join("test").join("vectors").join("wallet-fingerprint-v1.json");
    std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()))
}
/// The vectors file this code was checked against (D982 piece 1 after PR 242's review, 8422f596). A changed file must be
/// read again here, not just re-pinned.
const VECTORS_SHA256: &str = "81757d64689e5299bc374d0c4620675092f330a150d702925223fcc4f74c6ff8";

/// The entry's leading text and its 0x00 terminator (spec "The fingerprint", as revised for PR 242). Test-only: the
/// contract never computes an entry, it only stores what a session signed.
const ENTRY_DOMAIN: &[u8] = b"hana-id/wallet-fingerprint/v1\0";

fn vectors() -> Value {
    serde_json::from_str(&vectors_text()).unwrap()
}

fn borsh_s(s: &str) -> Vec<u8> {
    near_sdk::borsh::to_vec(s).unwrap()
}

fn u32_of(v: &Value) -> Option<u32> {
    v.as_u64().and_then(|n| u32::try_from(n).ok())
}

/// RFC 4648 base32, no padding, upper case only: `None` for any other character.
fn base32_decode(text: &str) -> Option<Vec<u8>> {
    let (mut bits, mut acc, mut out) = (0u32, 0u32, Vec::new());
    for c in text.bytes() {
        let v = match c {
            b'A'..=b'Z' => c - b'A',
            b'2'..=b'7' => c - b'2' + 26,
            _ => return None,
        };
        acc = (acc << 5) | u32::from(v);
        bits += 5;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits) as u8);
            acc &= (1 << bits) - 1;
        }
    }
    Some(out)
}

fn crc16_xmodem(bytes: &[u8]) -> u16 {
    let mut crc: u16 = 0;
    for b in bytes {
        crc ^= u16::from(*b) << 8;
        for _ in 0..8 {
            crc = if crc & 0x8000 != 0 { (crc << 1) ^ 0x1021 } else { crc << 1 };
        }
    }
    crc
}

/// A Stellar account id: a `G…` StrKey of an Ed25519 key, 56 characters, its checksum right.
fn stellar_canonical(a: &str) -> bool {
    a.len() == 56
        && base32_decode(a).is_some_and(|b| b.len() == 35 && b[0] == 6 << 3 && crc16_xmodem(&b[..33]) == u16::from_le_bytes([b[33], b[34]]))
}

/// EIP-55, exactly.
fn evm_canonical(a: &str) -> bool {
    let Some(h) = a.strip_prefix("0x") else { return false };
    if h.len() != 40 || !h.bytes().all(|b| b.is_ascii_hexdigit()) {
        return false;
    }
    let hash = env::keccak256(h.to_ascii_lowercase().as_bytes());
    h.bytes().enumerate().all(|(i, c)| {
        let nibble = (hash[i / 2] >> if i % 2 == 0 { 4 } else { 0 }) & 0xf;
        c.is_ascii_digit() || (nibble >= 8) == c.is_ascii_uppercase()
    })
}

/// An Ed25519 implicit account id: 64 lowercase hex.
fn near_canonical(a: &str) -> bool {
    a.len() == 64 && a.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// An independent Rust implementation of piece 1's entry preimage, with its refusals: the layout of spec "The
/// fingerprint". The path rule is the contract's own (`parse_path`, which the view uses).
fn reference_preimage(i: &Value) -> Result<Vec<u8>, String> {
    let signer = i["signer"].as_str().ok_or("signer")?;
    signer.parse::<near_sdk::AccountId>().map_err(|_| "signer is not an account id")?;
    let path = i["path"].as_str().ok_or("path")?;
    parse_path(path).ok_or("path")?;
    let generation = u32_of(&i["generation"]).ok_or("generation")?;
    let derivation_version = u32_of(&i["derivation_version"]).ok_or("derivation_version")?;
    let chain = i["chain"].as_str().ok_or("chain")?;
    let address = i["address"].as_str().ok_or("address")?;
    let canonical = match chain {
        "stellar" => stellar_canonical(address),
        "evm" => evm_canonical(address),
        "near" => near_canonical(address),
        _ => return Err("chain".into()),
    };
    if !canonical {
        return Err("address".into());
    }
    let salt = unhex(i["salt_hex"].as_str().ok_or("salt")?);
    if salt.len() != 32 {
        return Err("salt".into());
    }
    let mut out = ENTRY_DOMAIN.to_vec();
    out.extend(salt);
    out.extend(borsh_s(signer));
    out.extend(borsh_s(path));
    out.extend(generation.to_le_bytes());
    out.extend(derivation_version.to_le_bytes());
    out.extend(borsh_s(chain));
    out.extend(borsh_s(address));
    Ok(out)
}

fn hexs(bytes: &[u8]) -> String {
    crate::links::hex(bytes)
}

fn parts_concat(parts: &Value) -> String {
    parts.as_array().unwrap().iter().map(|p| p[1].as_str().unwrap()).collect()
}

/// A vector write's entries as the contract takes them, or `None` if one isn't 32 bytes (JSON decoding refuses those).
fn vector_entries(input: &Value) -> Option<Vec<WalletFingerprint>> {
    input["entries"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| Some(WalletFingerprint { chain: e["chain"].as_str().unwrap().to_string(), entry: unhex(e["entry_hex"].as_str().unwrap()).try_into().ok()? }))
        .collect()
}

/// The vectors' session key (seed [9; 32]) is the test key `sk(9)`.
const VSEED: u8 = 9;

#[test]
fn the_vectors_file_is_the_one_checked() {
    assert_eq!(hexs(&env::sha256(vectors_text().as_bytes())), VECTORS_SHA256);
    let v = vectors();
    // The constants piece 1 states are the contract's.
    assert_eq!(v["write_prefix"].as_str().unwrap().as_bytes(), WRITE_PREFIX);
    assert_eq!(v["session_domain"].as_str().unwrap().as_bytes(), crate::sessions::SESSION_DOMAIN);
    assert_eq!(v["write_counter"], json!(WRITE_COUNTER));
    assert_eq!(v["generation"], json!(FINGERPRINT_GENERATION));
    assert_eq!(v["derivation_versions"], json!(FINGERPRINT_DERIVATION_VERSIONS));
    assert_eq!(v["chains"], json!(FINGERPRINT_CHAINS));
    assert_eq!(format!("{}\0", v["domain"].as_str().unwrap()).as_bytes(), ENTRY_DOMAIN);
    assert_eq!(hexs(&pk(VSEED)), v["session_pk_hex"].as_str().unwrap());
    assert_eq!(v["session_seed_hex"].as_str().unwrap(), hexs(&[VSEED; 32]));
}

#[test]
fn every_entry_vector_reproduces_byte_for_byte() {
    let v = vectors();
    let mut all = vec![];
    for (name, vector) in v["entries"].as_object().unwrap() {
        assert_eq!(vector["input"]["chain"].as_str().unwrap(), name);
        assert_eq!(vector["input"]["address"], v["addresses"][name]);
        all.push(vector.clone());
    }
    all.extend(v["must_differ"].as_array().unwrap().iter().cloned());
    assert!(all.len() >= 3 + 9, "{} entry vectors", all.len());
    let mut seen = std::collections::HashSet::new();
    for vector in &all {
        let title = vector["title"].as_str().unwrap();
        let preimage = reference_preimage(&vector["input"]).unwrap_or_else(|e| panic!("{title}: refused ({e})"));
        assert_eq!(hexs(&preimage), vector["preimage_hex"].as_str().unwrap(), "{title}: preimage");
        assert_eq!(parts_concat(&vector["parts"]), vector["preimage_hex"].as_str().unwrap(), "{title}: parts");
        let entry = env::sha256(&preimage);
        assert_eq!(hexs(&entry), vector["entry_hex"].as_str().unwrap(), "{title}: entry");
        assert!(seen.insert(entry), "{title}: an entry equal to another vector's");
    }
}

#[test]
fn every_refused_entry_vector_is_refused() {
    let v = vectors();
    let refused = v["refused_entries"].as_array().unwrap();
    assert!(refused.len() >= 40, "{} refused entries", refused.len());
    for vector in refused {
        let title = vector["title"].as_str().unwrap();
        assert!(reference_preimage(&vector["input"]).is_err(), "{title}: accepted");
        // A chain name outside the list is refused by the contract too.
        if let Some(chain) = vector["input"]["chain"].as_str().filter(|c| !FINGERPRINT_CHAINS.contains(c)) {
            let mut c = email_setup();
            put_session(&mut c, VSEED, "s1#google#g-v#0", 1);
            let e = vec![WalletFingerprint { chain: chain.to_string(), entry: [1; 32] }];
            ctx(RELAYER, NOW_MS);
            expect_panic("Unknown chain", || drop(c.record_wallet_fingerprints(pk(VSEED), fp_sig_at(VSEED, "s1#google#g-v#0", 1, &e), 1, e.clone())));
        }
    }
}

/// A session stored directly (path chosen freely, as the vectors' `scope_demo` can't be registered), live until
/// EXPIRES_MS, opened at NOW_MS.
fn put_session(c: &mut HanaSigner, seed: u8, path: &str, used: u32) {
    let stored = StoredSession { path: path.into(), scope_id: path.split('#').next().unwrap().into(), expires_at_ms: EXPIRES_MS, max_uses: 3, used, revoked: false, created_at_ms: Some(NOW_MS) };
    c.sessions.insert(pk(seed), stored);
    c.session_queue.insert(c.queue_tail, QueueEntry { expires_at_ms: EXPIRES_MS, key: pk(seed) });
    c.queue_tail += 1;
}

/// The session key `seed`'s write signature for `path` in this deployment (ME) at derivation version `dv`.
fn fp_sig_at(seed: u8, path: &str, dv: u32, entries: &[WalletFingerprint]) -> Vec<u8> {
    session_sig(seed, WRITE_COUNTER, &write_payload(ME, path, FINGERPRINT_GENERATION, dv, entries))
}

#[test]
fn every_write_vector_reproduces_byte_for_byte_and_the_contract_records_it() {
    let v = vectors();
    let writes = v["writes"].as_object().unwrap();
    assert!(writes.len() >= 4);
    for (name, w) in writes {
        let input = &w["input"];
        let entries = vector_entries(input).unwrap();
        let (signer, path) = (input["signer"].as_str().unwrap(), input["path"].as_str().unwrap());
        let (generation, dv) = (u32_of(&input["generation"]).unwrap(), u32_of(&input["derivation_version"]).unwrap());
        // The contract's payload and message, and the session key's signature, byte for byte.
        let payload = write_payload(signer, path, generation, dv, &entries);
        assert_eq!(hexs(&payload), w["payload_hex"].as_str().unwrap(), "{name}: payload");
        assert_eq!(parts_concat(&w["payload_parts"]), w["payload_hex"].as_str().unwrap(), "{name}: payload parts");
        let message = session_message_bytes(WRITE_COUNTER, &payload);
        assert_eq!(hexs(&message), w["message_hex"].as_str().unwrap(), "{name}: message");
        assert_eq!(message.len(), 59);
        assert_eq!(hexs(&session_sig(VSEED, 0, &payload)), w["signature_hex"].as_str().unwrap(), "{name}: signature (Ed25519 is deterministic)");
        // The entries are the entry vectors'.
        for e in &entries {
            assert_eq!(hexs(&e.entry), v["entries"][&e.chain]["entry_hex"].as_str().unwrap(), "{name}: {} entry", e.chain);
        }
        // Through the contract: the vectors' deployment (`hana-signer.testnet` = ME) and a session on their path.
        assert_eq!(signer, ME);
        let mut c = email_setup();
        put_session(&mut c, VSEED, path, 1);
        ctx(RELAYER, NOW_MS);
        let out = c.record_wallet_fingerprints(pk(VSEED), unhex(w["signature_hex"].as_str().unwrap()), dv, entries.clone());
        assert_eq!(out, vec!["recorded"; entries.len()], "{name}");
        assert_eq!(c.get_wallet_fingerprints(path.into(), dv), WalletFingerprintsView { generation: 1, entries: entries.clone() });
    }
}

#[test]
fn every_refused_write_vector_is_refused_by_the_contract() {
    let v = vectors();
    let refused = v["refused_writes"].as_array().unwrap();
    assert!(refused.len() >= 11);
    for w in refused {
        let title = w["title"].as_str().unwrap();
        let input = &w["input"];
        let path = input["path"].as_str().unwrap();
        let Some(entries) = vector_entries(input) else {
            // 31 or 33 bytes: the JSON decoding refuses the argument before the method runs.
            let arg = json!(input["entries"].as_array().unwrap().iter().map(|e| json!({"chain": e["chain"], "entry": unhex(e["entry_hex"].as_str().unwrap())})).collect::<Vec<_>>());
            assert!(serde_json::from_value::<Vec<WalletFingerprint>>(arg).is_err(), "{title}: decoded");
            println!("REFUSED_WRITE {title:?} -> JSON decoding");
            continue;
        };
        let mut c = email_setup();
        put_session(&mut c, VSEED, path, 1);
        // Signed by the session key over exactly these entries, so only the entry rules can refuse it.
        let sig = session_sig(VSEED, 0, &write_payload(ME, path, FINGERPRINT_GENERATION, 1, &entries));
        ctx(RELAYER, NOW_MS);
        let err = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| drop(c.record_wallet_fingerprints(pk(VSEED), sig.clone(), 1, entries.clone()))))
            .expect_err(title);
        let msg = panic_msg(err);
        assert!(
            ["A write carries 1 to 3 entries", "A chain appears twice", "Entries out of order", "Unknown chain", "An entry can't be all zeros"].iter().any(|m| msg.contains(m)),
            "{title}: {msg}"
        );
        if title.contains("all-zero") {
            assert!(msg.contains("An entry can't be all zeros"), "{title}: {msg}");
        }
        println!("REFUSED_WRITE {title:?} -> {msg}");
    }
}

#[test]
fn every_refused_signature_vector_is_refused_by_the_contract() {
    let v = vectors();
    let sigs = v["refused_signatures"].as_array().unwrap();
    assert!(sigs.len() >= 16);
    for s in sigs {
        let title = s["title"].as_str().unwrap();
        let w = &v["writes"][s["write"].as_str().unwrap()];
        assert_eq!(s["message_hex"], w["message_hex"], "{title}: the write's own message");
        let (key, sig, message) = (unhex(s["public_key_hex"].as_str().unwrap()), unhex(s["signature_hex"].as_str().unwrap()), unhex(s["message_hex"].as_str().unwrap()));
        // What the host function says on its own: it refuses S + L (a non-canonical S) but ACCEPTS the identity point
        // as a key with the trivial signature, for any message (cofactorless, no small-order check; the sandbox test
        // pins the same on the real runtime). So the contract refuses weak keys itself (D987): every vector here is
        // refused by the contract, and an ordinary key's by the host function.
        let weak_key = crate::sessions::ed25519_key_is_weak(&key.clone().try_into().unwrap());
        let host = env::ed25519_verify(&sig.clone().try_into().unwrap(), &message, &key.clone().try_into().unwrap());
        println!("REFUSED_SIGNATURE {title:?}: host function {}, weak key {weak_key}", if host { "accepts" } else { "refuses" });
        assert_eq!(s["contract"], "refused", "{title}");
        // A vector whose title says its KEY is small-order or non-canonical must be judged weak by the contract's own
        // function, and no other (so a bug in `ed25519_key_is_weak` can't hide behind the host refusing anyway). The
        // S + L vector says "non-canonical S": its key is ordinary, hence the prefixes rather than the words.
        let weak_by_title = title.starts_with("a small-order public key") || title.starts_with("a non-canonical key");
        assert_eq!(weak_key, weak_by_title, "{title}: ed25519_key_is_weak disagrees with the vector's title");
        if !weak_key {
            assert!(!host, "{title}: env::ed25519_verify accepted it");
        }
        if title.starts_with("a small-order public key (the identity point)") {
            assert!(weak_key && host, "{title}: the host function's answer changed (D987's check stays right either way; update this pin)");
        }
        // And through the contract, with a live used session under that key on the write's path.
        let entries = vector_entries(&w["input"]).unwrap();
        let mut c = email_setup();
        let stored = StoredSession {
            path: w["input"]["path"].as_str().unwrap().into(),
            scope_id: "scope_demo".into(),
            expires_at_ms: EXPIRES_MS,
            max_uses: 3,
            used: 1,
            revoked: false,
            created_at_ms: Some(NOW_MS),
        };
        c.sessions.insert(key.clone(), stored);
        ctx(RELAYER, NOW_MS);
        if weak_key {
            // D987: refused for the key itself, before the host function (which would accept the trivial signature).
            expect_panic("Session key is small-order or not canonical", || drop(c.record_wallet_fingerprints(key.clone(), sig.clone(), 1, entries.clone())));
        } else {
            expect_panic("Invalid session signature", || drop(c.record_wallet_fingerprints(key.clone(), sig.clone(), 1, entries.clone())));
        }
        assert_eq!(s["typescript"], "refused", "{title}");
    }
}

// ===================================================================================================================
// Who may write (spec "What authorises a write")
// ===================================================================================================================

fn fe(chain: &str, byte: u8) -> WalletFingerprint {
    WalletFingerprint { chain: chain.into(), entry: [byte; 32] }
}

fn three(byte: u8) -> Vec<WalletFingerprint> {
    vec![fe("stellar", byte), fe("evm", byte), fe("near", byte)]
}

/// The write of session `seed` (signed over its own path) as RELAYER at `ms`.
fn record_at(c: &mut HanaSigner, seed: u8, ms: u64, entries: Vec<WalletFingerprint>) -> Vec<String> {
    let path = c.sessions.get(&pk(seed)).expect("a session").path.clone();
    let sig = fp_sig_at(seed, &path, 1, &entries);
    ctx(RELAYER, ms);
    c.record_wallet_fingerprints(pk(seed), sig, 1, entries)
}

fn record(c: &mut HanaSigner, seed: u8, entries: Vec<WalletFingerprint>) -> Vec<String> {
    record_at(c, seed, NOW_MS, entries)
}

fn view(c: &HanaSigner, path: &str) -> Vec<WalletFingerprint> {
    c.get_wallet_fingerprints(path.into(), 1).entries
}

fn bob_path() -> String {
    format!("s1#google#{G2}#0")
}

/// email_setup() and a Google wallet for G2 (session 7, used once).
fn bob() -> HanaSigner {
    let mut c = email_setup();
    google_wallet(&mut c, G2, 7);
    c
}

#[test]
fn a_used_live_session_records_each_chain_once_and_answers_per_entry() {
    let mut c = bob();
    assert_eq!(view(&c, &bob_path()), vec![]);
    assert_eq!(record(&mut c, 7, vec![fe("evm", 1)]), vec!["recorded"]);
    let ik = hexs(&gik(G2));
    let ev = |name: &str, chain: &str| ev14(name, json!({"identity_key": ik, "key_index": 0, "generation": 1, "derivation_version": 1, "chain": chain}));
    assert_eq!(events(), vec![ev("wallet_fingerprint_recorded", "evm")]);
    // Same bytes: nothing changes; other bytes: nothing changes, and the refusal is an event, never a panic.
    assert_eq!(record(&mut c, 7, three(1)), vec!["recorded", "same", "recorded"]);
    assert_eq!(events(), vec![ev("wallet_fingerprint_recorded", "stellar"), ev("wallet_fingerprint_recorded", "near")]);
    assert_eq!(record(&mut c, 7, vec![fe("stellar", 1), fe("evm", 2), fe("near", 1)]), vec!["same", "different", "same"]);
    assert_eq!(events(), vec![ev("wallet_fingerprint_refused", "evm")]);
    // Stored and shown in the fixed order, whatever order the writes came in.
    assert_eq!(view(&c, &bob_path()), three(1));
    // A replay of an accepted write changes nothing.
    let sig = fp_sig_at(7, &bob_path(), 1, &three(1));
    for _ in 0..2 {
        ctx(MALLORY, NOW_MS);
        assert_eq!(c.record_wallet_fingerprints(pk(7), sig.clone(), 1, three(1)), vec!["same"; 3]);
        assert!(events().is_empty());
    }
    // The write counted no use.
    assert_eq!(c.get_session(pk(7)).unwrap().used, 1);
    assert_eq!(view(&c, &bob_path()), three(1));
}

#[test]
fn the_view_answers_for_any_path_and_refuses_what_is_not_one() {
    let mut c = bob();
    record(&mut c, 7, vec![fe("evm", 3), fe("near", 4)]);
    assert_eq!(c.get_wallet_fingerprints(bob_path(), 1), WalletFingerprintsView { generation: 1, entries: vec![fe("evm", 3), fe("near", 4)] });
    // Another derivation version, key_index, wallet, scope: none.
    for (path, dv) in [(bob_path(), 2), (bob_path(), 0), (format!("s1#google#{G2}#1"), 1), ("s1#google#g-carol#0".into(), 1), (format!("s2#google#{G2}#0"), 1)] {
        assert_eq!(c.get_wallet_fingerprints(path, dv), WalletFingerprintsView { generation: 1, entries: vec![] });
    }
    // One spelling per wallet: no other form of a path is read.
    for bad in ["", "s1#google#g-bob", "s1#google#g-bob#0#0", "s1#google##0", "#google#g-bob#0", "s1#Google#g-bob#0", "s1#google#g-bob#00", "s1#google#g-bob#+0", "s1#google#g-bob# 0", "s1#google#g-bob#2147483648", "s1#google#g-bob#99999999999", "s1#google#g-bob#-1"] {
        expect_panic("Invalid path", || drop(c.get_wallet_fingerprints(bad.into(), 1)));
    }
    // The largest key_index is a path.
    assert_eq!(c.get_wallet_fingerprints("s1#google#g-bob#2147483647".into(), 1).entries, vec![]);
}

#[test]
fn every_in_order_subset_is_accepted_and_every_other_order_refused() {
    let chains = FINGERPRINT_CHAINS;
    // The 7 non-empty subsets, each in the fixed order.
    for mask in 1u8..8 {
        let entries: Vec<_> = (0..3).filter(|i| mask & (1 << i) != 0).map(|i| fe(chains[i], 5)).collect();
        let mut c = bob();
        assert_eq!(record(&mut c, 7, entries.clone()), vec!["recorded"; entries.len()], "{entries:?}");
        assert_eq!(view(&c, &bob_path()), entries);
    }
    // Every permutation of 2 or 3 chains that isn't in that order, signed as sent: refused.
    let orders: [&[&str]; 6] = [&["evm", "stellar"], &["near", "evm"], &["near", "stellar"], &["near", "evm", "stellar"], &["stellar", "near", "evm"], &["evm", "stellar", "near"]];
    for order in orders {
        let mut c = bob();
        let entries: Vec<_> = order.iter().map(|ch| fe(ch, 5)).collect();
        expect_panic("Entries out of order (stellar, evm, near)", || drop(record(&mut c, 7, entries.clone())));
    }
    let more: [&[&str]; 3] = [&["evm", "near", "stellar"], &["near", "stellar", "evm"], &["evm", "evm"]];
    for order in more {
        let mut c = bob();
        let entries: Vec<_> = order.iter().map(|ch| fe(ch, 5)).collect();
        let msg = panic_msg(std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| drop(record(&mut c, 7, entries.clone())))).unwrap_err());
        assert!(["Entries out of order", "A chain appears twice"].iter().any(|m| msg.contains(m)), "{order:?}: {msg}");
    }
}

#[test]
fn entry_counts_names_and_repeats_are_refused() {
    let mut c = bob();
    let cases: Vec<(&str, Vec<WalletFingerprint>)> = vec![
        ("A write carries 1 to 3 entries", vec![]),
        ("A write carries 1 to 3 entries", vec![fe("stellar", 1), fe("evm", 1), fe("near", 1), fe("near", 2)]),
        ("A chain appears twice", vec![fe("evm", 1), fe("evm", 1)]),
        ("A chain appears twice", vec![fe("stellar", 1), fe("near", 1), fe("near", 2)]),
        ("Unknown chain", vec![fe("solana", 1)]),
        ("Unknown chain", vec![fe("stellar", 1), fe("EVM", 1)]),
        ("Unknown chain", vec![fe("near ", 1)]),
        ("Unknown chain", vec![fe("", 1)]),
        ("Unknown chain", vec![fe("stellar\0", 1)]),
        ("An entry can't be all zeros", vec![fe("stellar", 0)]),
        ("An entry can't be all zeros", vec![fe("stellar", 1), fe("evm", 0), fe("near", 1)]),
    ];
    for (expected, entries) in cases {
        expect_panic(expected, || drop(record(&mut c, 7, entries.clone())));
    }
    assert_eq!(view(&c, &bob_path()), vec![]);
}

/// The wallet_fingerprint_* events of the logs so far.
fn fingerprint_events() -> Vec<String> {
    near_sdk::test_utils::get_logs().into_iter().filter(|l| l.contains("\"event\":\"wallet_fingerprint_")).collect()
}

#[test]
fn an_entry_of_one_zero_byte_short_of_all_zeros_is_accepted() {
    // Only exactly 32 zero bytes are refused; any other value is an entry like any other.
    let mut c = bob();
    let mut entry = [0u8; 32];
    entry[31] = 1;
    let entries = vec![WalletFingerprint { chain: "evm".into(), entry }];
    assert_eq!(record(&mut c, 7, entries.clone()), vec!["recorded"]);
    assert_eq!(view(&c, &bob_path()), entries);
}

#[test]
fn no_event_is_logged_for_a_write_the_storage_charge_refuses() {
    let byte_cost = env::storage_byte_cost().as_yoctonear();
    // A direct caller one yocto short: the call panics in charge_storage, after the entries were decided.
    let mut c = bob();
    let sig = fp_sig_at(7, &bob_path(), 1, &three(1));
    ctx_with(ALICE, NOW_MS, NearToken::from_yoctonear(211 * byte_cost - 1));
    expect_panic("Attached deposit doesn't cover storage", || drop(c.record_wallet_fingerprints(pk(7), sig.clone(), 1, three(1))));
    assert_eq!(fingerprint_events(), Vec::<String>::new(), "a recorded event for a write that didn't happen");
    // A refusal ("different") in the same call as a new chain the deposit doesn't cover: no refusal event either.
    let mut c = bob();
    record(&mut c, 7, vec![fe("stellar", 1), fe("evm", 1)]);
    let entries = vec![fe("stellar", 2), fe("near", 1)];
    let sig = fp_sig_at(7, &bob_path(), 1, &entries);
    ctx_with(ALICE, NOW_MS, NearToken::from_yoctonear(0));
    expect_panic("Attached deposit doesn't cover storage", || drop(c.record_wallet_fingerprints(pk(7), sig.clone(), 1, entries.clone())));
    assert_eq!(fingerprint_events(), Vec::<String>::new(), "a refused event for a write that didn't happen");
    // Paid in full, the same call logs both, after the charge. (A fresh contract: unlike a real receipt, the unit
    // mock keeps what a panicking call wrote.)
    let mut c = bob();
    record(&mut c, 7, vec![fe("stellar", 1), fe("evm", 1)]);
    ctx(ALICE, NOW_MS);
    assert_eq!(c.record_wallet_fingerprints(pk(7), sig, 1, entries), vec!["different", "recorded"]);
    let logged = fingerprint_events();
    assert_eq!(logged.len(), 2);
    assert!(logged[0].contains("wallet_fingerprint_refused") && logged[0].contains("\"chain\":\"stellar\""), "{logged:?}");
    assert!(logged[1].contains("wallet_fingerprint_recorded") && logged[1].contains("\"chain\":\"near\""), "{logged:?}");
}

#[test]
fn only_derivation_version_1_and_the_contracts_own_generation_are_written() {
    let mut c = bob();
    for dv in [0u32, 2, u32::MAX] {
        let sig = fp_sig_at(7, &bob_path(), dv, &three(1));
        ctx(RELAYER, NOW_MS);
        expect_panic("Unknown derivation version", || drop(c.record_wallet_fingerprints(pk(7), sig.clone(), dv, three(1))));
    }
    // The generation is not an argument: a payload signed for another generation (0, 2) fails the signature check.
    for generation in [0u32, 2] {
        let sig = session_sig(7, 0, &write_payload(ME, &bob_path(), generation, 1, &three(1)));
        ctx(RELAYER, NOW_MS);
        expect_panic("Invalid session signature", || drop(c.record_wallet_fingerprints(pk(7), sig.clone(), 1, three(1))));
    }
    assert_eq!(view(&c, &bob_path()), vec![]);
}

#[test]
fn a_v1_and_a_later_derivation_version_are_two_records() {
    // Only version 1 can be written today, so the second record is put in the map directly: the map's key carries the
    // version, and the view reads one version only.
    let mut c = bob();
    record(&mut c, 7, three(1));
    c.wallet_fingerprints.insert((gik(G2), 0, FINGERPRINT_GENERATION, 2), vec![("evm".into(), [9; 32])]);
    assert_eq!(view(&c, &bob_path()), three(1));
    assert_eq!(c.get_wallet_fingerprints(bob_path(), 2).entries, vec![fe("evm", 9)]);
    // An old generation's entries are ignored by the view (a raised generation starts again).
    c.wallet_fingerprints.insert((gik(G2), 0, 0, 1), vec![("near".into(), [8; 32])]);
    assert_eq!(view(&c, &bob_path()), three(1));
}

#[test]
fn the_session_checks_in_order_paused_missing_revoked_floored_expired_unused_then_the_signature() {
    let mut c = bob();
    // Paused (by a watchdog); the view still answers.
    ctx(WATCHDOG, NOW_MS);
    c.pause();
    expect_panic("Paused", || drop(record(&mut c, 7, three(1))));
    assert_eq!(view(&c, &bob_path()), vec![]);
    ctx(ADMIN, NOW_MS);
    c.unpause();
    // No session under the key (and a key of the wrong length).
    let sig = fp_sig_at(7, &bob_path(), 1, &three(1));
    ctx(RELAYER, NOW_MS);
    expect_panic("No such session", || drop(c.record_wallet_fingerprints(pk(99), sig.clone(), 1, three(1))));
    expect_panic("No such session", || drop(c.record_wallet_fingerprints(vec![1; 31], sig.clone(), 1, three(1))));
    // Never used: a session that exists but never asked for the key.
    let s = open_at(&mut c, g_session(G2, 8), "s1", 8, NOW_MS, EXPIRES_MS, 3, 0);
    assert_eq!(s.used, 0);
    expect_panic("Session has not been used", || drop(record(&mut c, 8, three(1))));
    // Expired: at its expiry, not before.
    assert_eq!(record_at(&mut c, 7, EXPIRES_MS - 1, vec![fe("evm", 1)]), vec!["recorded"]);
    expect_panic("Session expired", || drop(record_at(&mut c, 7, EXPIRES_MS, vec![fe("near", 1)])));
    // Revoked (by its own key, counter 2).
    ctx(RELAYER, NOW_MS);
    c.revoke_session(pk(7), 2, session_sig(7, 2, REVOKE_PAYLOAD));
    expect_panic("No such session", || drop(record(&mut c, 7, vec![fe("near", 1)])));
    // Opened before the owner's session floor.
    let mut c = bob();
    ctx(ADMIN, NOW_MS + 1);
    c.set_sessions_valid_from_ms(NOW_MS + 1);
    expect_panic("No such session", || drop(record_at(&mut c, 7, NOW_MS + 1, three(1))));
    // A bad signature: another key's, a truncated one.
    let mut c = bob();
    let other = session_sig(8, 0, &write_payload(ME, &bob_path(), 1, 1, &three(1)));
    ctx(RELAYER, NOW_MS);
    expect_panic("Invalid session signature", || drop(c.record_wallet_fingerprints(pk(7), other.clone(), 1, three(1))));
    expect_panic("Signature must be 64 bytes", || drop(c.record_wallet_fingerprints(pk(7), vec![0; 63], 1, three(1))));
    // Signed for other entries than sent.
    let sig = fp_sig_at(7, &bob_path(), 1, &three(1));
    expect_panic("Invalid session signature", || drop(c.record_wallet_fingerprints(pk(7), sig.clone(), 1, three(2))));
    expect_panic("Invalid session signature", || drop(c.record_wallet_fingerprints(pk(7), sig.clone(), 1, vec![fe("stellar", 1), fe("evm", 1)])));
    assert_eq!(view(&c, &bob_path()), vec![]);
}

#[test]
fn a_signature_for_another_deployment_or_path_is_refused() {
    let mut c = bob();
    for (signer, path) in [(OTHER_ME.to_string(), bob_path()), (ME.to_string(), format!("s1#google#{G}#0")), (ME.to_string(), format!("s1#google#{G2}#1"))] {
        let sig = session_sig(7, 0, &write_payload(&signer, &path, 1, 1, &three(1)));
        ctx(RELAYER, NOW_MS);
        expect_panic("Invalid session signature", || drop(c.record_wallet_fingerprints(pk(7), sig.clone(), 1, three(1))));
    }
}

#[test]
fn a_write_signature_made_under_a_keys_earlier_session_on_another_path_is_refused_under_its_new_session() {
    // Key 20 opens a session on g-alice's own path (half an hour), derives, signs a write. After it expires the same
    // key opens a session on g-bob's path (a key may be registered again once its session expired).
    let mut c = email_setup();
    let first_expiry = NOW_MS + HOUR_MS / 2;
    open_at(&mut c, google_tok(A, G, &nonce_for("s1", 20, first_expiry, 3, 0)), "s1", 20, NOW_MS, first_expiry, 3, 0);
    ctx(RELAYER, NOW_MS);
    derive(&mut c, 20, 1);
    let old_sig = fp_sig_at(20, &format!("s1#google#{G}#0"), 1, &three(1));
    let later = first_expiry + 1;
    let second_expiry = later + HOUR_MS;
    let s = open_at(&mut c, google_tok(A, G2, &nonce_for("s1", 20, second_expiry, 3, 0)), "s1", 20, later, second_expiry, 3, 0);
    assert_eq!(s.path, bob_path());
    ctx(RELAYER, later);
    derive(&mut c, 20, 1);
    ctx(RELAYER, later);
    expect_panic("Invalid session signature", || drop(c.record_wallet_fingerprints(pk(20), old_sig.clone(), 1, three(1))));
    assert_eq!(view(&c, &bob_path()), vec![]);
    assert_eq!(view(&c, &format!("s1#google#{G}#0")), vec![]);
    // Its own signature, over the new path, works.
    assert_eq!(record_at(&mut c, 20, later, three(1)), vec!["recorded"; 3]);
}

#[test]
fn signatures_made_for_other_purposes_are_never_a_write_and_a_write_is_never_anything_else() {
    let mut c = bob();
    let path = bob_path();
    let payload = write_payload(ME, &path, 1, 1, &three(1));
    // A CKD request (counter 2, what derive_key takes next), a create proof (counter 0), a revoke: each refused here.
    let ckd = ckd_sig(7, 2, PK1, PK2);
    let create = session_sig(7, 0, &create_proof_bytes(&[3; 32]));
    let revoke = session_sig(7, 2, REVOKE_PAYLOAD);
    // The write's payload signed at counter 1 or 2 (the counters derive_key and revoke_session take).
    let at1 = session_sig(7, 1, &payload);
    let at2 = session_sig(7, 2, &payload);
    for sig in [ckd, create, revoke, at1, at2] {
        ctx(RELAYER, NOW_MS);
        expect_panic("Invalid session signature", || drop(c.record_wallet_fingerprints(pk(7), sig.clone(), 1, three(1))));
    }
    // A write signature is refused by derive_key and revoke_session: counter 0 is never theirs, and at counter 2 the
    // payloads differ.
    let write = fp_sig_at(7, &path, 1, &three(1));
    ctx(RELAYER, NOW_MS);
    expect_panic("Wrong counter", || drop(c.derive_key(pk(7), 0, write.clone(), PK1.into(), PK2.into())));
    expect_panic("Invalid session signature", || drop(c.derive_key(pk(7), 2, write.clone(), PK1.into(), PK2.into())));
    expect_panic("Wrong counter", || c.revoke_session(pk(7), 0, write.clone()));
    expect_panic("Invalid session signature", || c.revoke_session(pk(7), 2, write.clone()));
    // The prefixes differ from every other payload a session key signs, within their first bytes.
    for other in [b"hana-id-ckd-v1:".as_slice(), b"hana-id-ckd-link-v1:", b"hana-id-create-v1:", b"hana-id-create-passkey-v1:", b"hana-id-ckd-passkey-v1:", REVOKE_PAYLOAD] {
        let n = other.len().min(WRITE_PREFIX.len());
        assert_ne!(&WRITE_PREFIX[..n], &other[..n]);
    }
    assert_eq!(c.get_session(pk(7)).unwrap().used, 1);
}

#[test]
fn a_used_up_session_and_one_whose_mpc_call_failed_can_write_and_used_does_not_move() {
    // max_uses = 1, used once: derive_key refuses it, the write takes it (finding 4, pinned so it is known).
    let mut c = email_setup();
    open_at(&mut c, google_tok(A, G2, &nonce_for("s1", 9, EXPIRES_MS, 1, 0)), "s1", 9, NOW_MS, EXPIRES_MS, 1, 0);
    ctx(RELAYER, NOW_MS);
    derive(&mut c, 9, 1);
    expect_panic("Session use limit reached", || derive(&mut c, 9, 2));
    assert_eq!(record(&mut c, 9, three(1)), vec!["recorded"; 3]);
    assert_eq!(c.get_session(pk(9)).unwrap(), Session { path: bob_path(), scope_id: "s1".into(), expires_at_ms: EXPIRES_MS, max_uses: 1, used: 1 });
    // A combined login's session whose MPC call failed has used = 1 (the MPC call is a separate receipt; the unit
    // test's MPC never answers, which is the same state): it can write too.
    let mut c = email_setup();
    google_wallet(&mut c, G2, 7);
    assert_eq!(c.get_session(pk(7)).unwrap().used, 1);
    assert_eq!(record(&mut c, 7, three(1)), vec!["recorded"; 3]);
}

#[test]
fn a_linked_sign_ins_session_and_an_exit_session_write_under_the_roots_path() {
    // Case A: G joins the email wallet E at once; G's session (8) opens E's path, and writes there.
    let mut c = exit_setup();
    let e = esub("alice@gmail.com");
    email_wallet(&mut c, &e, 7);
    login(&mut c, g_session(G, 8), 8, Some(auto_link_tok(&e, 8, &gik(G), 0, true, ja(&e))), Some(true));
    let root = format!("s1#email#{e}#0");
    assert_eq!(path_of(&c, 8), root);
    assert_eq!(record(&mut c, 8, vec![fe("evm", 1)]), vec!["recorded"]);
    assert_eq!(events_named("wallet_fingerprint_recorded")[0]["identity_key"], json!(hexs(&eik(&e))));
    // The root's own session finds it there, and adds the others.
    assert_eq!(record(&mut c, 7, three(1)), vec!["recorded", "same", "recorded"]);
    // Nothing under the member's own path.
    assert_eq!(view(&c, &format!("s1#google#{G}#0")), vec![]);
    // An exit session (Hana Home) on the same wallet: through the member's exit token it opens the root's path.
    let expiry = EXIT_MS + MAX_EXIT_SESSION_MS;
    open_at(&mut c, google_tok(EXIT_G, G, &nonce_for("s1", 12, expiry, MAX_EXIT_USES, 0)), "s1", 12, EXIT_MS, expiry, MAX_EXIT_USES, 0);
    assert_eq!(path_of(&c, 12), root);
    ctx(RELAYER, EXIT_MS);
    derive(&mut c, 12, 1);
    assert_eq!(record_at(&mut c, 12, EXIT_MS, three(1)), vec!["same"; 3]);
    assert_eq!(record_at(&mut c, 12, EXIT_MS, three(2)), vec!["different"; 3]);
    assert_eq!(view(&c, &root), three(1));
}

#[test]
fn a_session_on_another_key_index_writes_under_that_key_index() {
    let mut c = email_setup();
    open_at(&mut c, google_tok(A, G2, &nonce_for("s1", 9, EXPIRES_MS, 3, 1)), "s1", 9, NOW_MS, EXPIRES_MS, 3, 1);
    ctx(RELAYER, NOW_MS);
    derive(&mut c, 9, 1);
    assert_eq!(record(&mut c, 9, three(1)), vec!["recorded"; 3]);
    assert_eq!(view(&c, &format!("s1#google#{G2}#1")), three(1));
    assert_eq!(view(&c, &bob_path()), vec![]);
    assert_eq!(events_named("wallet_fingerprint_recorded")[0]["key_index"], json!(1));
}

// ===================================================================================================================
// Storage
// ===================================================================================================================

/// What one wallet path's record of `chains` costs: the key (1-byte prefix ‖ 32 ‖ 4 ‖ 4 ‖ 4), the value (Borsh Vec of
/// (String, [u8; 32])) and the protocol's 40 bytes per record.
fn record_bytes(chains: &[&str]) -> u64 {
    let value: usize = 4 + chains.iter().map(|c| 4 + c.len() + 32).sum::<usize>();
    (45 + value + 40) as u64
}

#[test]
fn a_direct_caller_pays_exactly_the_bytes_added_and_a_sponsor_nothing() {
    assert_eq!(record_bytes(&FINGERPRINT_CHAINS), 211);
    let byte_cost = env::storage_byte_cost().as_yoctonear();
    // A direct caller (not a sponsor) attaching 1 NEAR: charged 211 bytes, the rest refunded.
    let mut c = bob();
    let sig = fp_sig_at(7, &bob_path(), 1, &three(1));
    ctx(ALICE, NOW_MS);
    let before = env::storage_usage();
    assert_eq!(c.record_wallet_fingerprints(pk(7), sig.clone(), 1, three(1)), vec!["recorded"; 3]);
    assert_eq!(env::storage_usage() - before, 211);
    assert_eq!(transfers(), vec![(ALICE.to_string(), NearToken::from_near(1).as_yoctonear() - 211 * byte_cost)]);
    // Adding a chain later costs only the value's growth; nothing added costs nothing.
    let mut c = bob();
    record(&mut c, 7, vec![fe("evm", 1)]);
    let sig = fp_sig_at(7, &bob_path(), 1, &[fe("stellar", 1), fe("evm", 1)]);
    ctx(ALICE, NOW_MS);
    let before = env::storage_usage();
    c.record_wallet_fingerprints(pk(7), sig, 1, vec![fe("stellar", 1), fe("evm", 1)]);
    assert_eq!(env::storage_usage() - before, (4 + 7 + 32) as u64);
    assert_eq!(transfers(), vec![(ALICE.to_string(), NearToken::from_near(1).as_yoctonear() - 43 * byte_cost)]);
    let sig = fp_sig_at(7, &bob_path(), 1, &[fe("evm", 1)]);
    ctx_with(ALICE, NOW_MS, NearToken::from_yoctonear(0));
    assert_eq!(c.record_wallet_fingerprints(pk(7), sig, 1, vec![fe("evm", 1)]), vec!["same"]);
    // Too small a deposit: refused (and as a receipt, nothing is written).
    let c = bob();
    let sig = fp_sig_at(7, &bob_path(), 1, &three(1));
    let (c, err) = as_receipt(c, |c| {
        ctx_with(ALICE, NOW_MS, NearToken::from_yoctonear(211 * byte_cost - 1));
        drop(c.record_wallet_fingerprints(pk(7), sig.clone(), 1, three(1)));
    });
    assert!(err.unwrap().contains("Attached deposit doesn't cover storage"));
    assert_eq!(view(&c, &bob_path()), vec![]);
    // The relayer (a sponsor) pays nothing and gets its whole deposit back.
    let mut c = bob();
    ctx(RELAYER, NOW_MS);
    let before = env::storage_usage();
    c.record_wallet_fingerprints(pk(7), fp_sig_at(7, &bob_path(), 1, &three(1)), 1, three(1));
    assert_eq!(env::storage_usage() - before, 211);
    assert_eq!(transfers(), vec![(RELAYER.to_string(), NearToken::from_near(1).as_yoctonear())]);
}

#[test]
fn byte_arguments_are_json_number_arrays_only() {
    let ok = json!({"chain": "evm", "entry": vec![7u8; 32]});
    assert_eq!(serde_json::from_value::<WalletFingerprint>(ok).unwrap(), fe("evm", 7));
    for bad in [
        json!({"chain": "evm", "entry": crate::oidc::b64url(&[7; 32])}),
        json!({"chain": "evm", "entry": hexs(&[7; 32])}),
        json!({"chain": "evm", "entry": vec![7; 31]}),
        json!({"chain": "evm", "entry": vec![7; 33]}),
        json!({"chain": "evm", "entry": ([vec![256u32], vec![7; 31]].concat())}),
        json!({"chain": "evm", "entry": ([vec![-1i32], vec![7; 31]].concat())}),
        json!({"chain": "evm"}),
        json!({"entry": vec![7u8; 32]}),
    ] {
        assert!(serde_json::from_value::<WalletFingerprint>(bad.clone()).is_err(), "{bad}");
    }
    // `Vec<u8>` arguments (the session key, the signature) as every method's: a string is not one.
    assert!(serde_json::from_value::<Vec<u8>>(json!(crate::oidc::b64url(&[7; 32]))).is_err());
    assert!(serde_json::from_value::<Vec<u8>>(json!(vec![7u8; 32])).is_ok());
    // The view answers in the same form.
    let mut c = bob();
    record(&mut c, 7, vec![fe("near", 4)]);
    assert_eq!(serde_json::to_value(c.get_wallet_fingerprints(bob_path(), 1)).unwrap(), json!({"generation": 1, "entries": [{"chain": "near", "entry": vec![4u8; 32]}]}));
}

// ===================================================================================================================
// get_session_opened, and get_session unchanged
// ===================================================================================================================

#[test]
fn get_session_opened_is_the_opening_time_of_a_live_session_only() {
    let mut c = bob();
    assert_eq!(c.get_session_opened(pk(7)), Some(NOW_MS));
    // get_session's answer is exactly the five fields it always had.
    assert_eq!(
        serde_json::to_value(c.get_session(pk(7))).unwrap(),
        json!({"path": bob_path(), "scope_id": "s1", "expires_at_ms": EXPIRES_MS, "max_uses": 3, "used": 1})
    );
    // None for a key with no session.
    assert_eq!(c.get_session_opened(pk(99)), None);
    // A session opened later answers its own time.
    let s = open_at(&mut c, google_tok(A, G2, &nonce_for("s1", 8, EXPIRES_LATE_MS, 3, 0)), "s1", 8, NOW_MS + 5, EXPIRES_LATE_MS, 3, 0);
    assert_eq!(s.used, 0);
    assert_eq!(c.get_session_opened(pk(8)), Some(NOW_MS + 5));
    // Expired: None from its expiry (get_session still shows it until pruned).
    ctx(ANYONE, EXPIRES_MS);
    assert_eq!(c.get_session_opened(pk(7)), None);
    assert!(c.get_session(pk(7)).is_some());
    ctx(ANYONE, EXPIRES_MS - 1);
    assert_eq!(c.get_session_opened(pk(7)), Some(NOW_MS));
    // Revoked: None.
    ctx(RELAYER, NOW_MS);
    c.revoke_session(pk(8), 1, session_sig(8, 1, REVOKE_PAYLOAD));
    assert_eq!(c.get_session_opened(pk(8)), None);
    // Opened before the session floor: None.
    ctx(ADMIN, NOW_MS + 1);
    c.set_sessions_valid_from_ms(NOW_MS + 1);
    assert_eq!(c.get_session_opened(pk(7)), None);
    // Opened by v1 code (no time stored), live: None, while get_session shows it.
    let mut c = bob();
    c.sessions.insert(pk(11), StoredSession { path: "s1#google#g-old#0".into(), scope_id: "s1".into(), expires_at_ms: NOW_MS + 23 * HOUR_MS, max_uses: 3, used: 1, revoked: false, created_at_ms: None });
    assert!(c.get_session(pk(11)).is_some());
    assert_eq!(c.get_session_opened(pk(11)), None);
    // Such a session can write (the checks read fields v1 sessions have).
    assert_eq!(record(&mut c, 11, vec![fe("evm", 1)]), vec!["recorded"]);
}

// ===================================================================================================================
// Migration v4 → v5 (the v4 state fixture, built by the v4 code sandbox-dev runs)
// ===================================================================================================================

fn v4_fixture() -> Value {
    serde_json::from_str(include_str!("../../v4_state_fixture.json")).unwrap()
}

fn v4_storage() -> HashMap<Vec<u8>, Vec<u8>> {
    v4_fixture()["storage"].as_array().unwrap().iter().map(|kv| (unhex(kv[0].as_str().unwrap()), unhex(kv[1].as_str().unwrap()))).collect()
}

#[test]
fn the_v4_layout_copy_round_trips_the_v4_state_fixture() {
    use near_sdk::borsh::BorshDeserialize;
    let storage = v4_storage();
    let raw = &storage[b"STATE".as_slice()];
    let v4 = crate::migrate::HanaSignerV4::try_from_slice(raw).expect("the v4 layout reads the v4 state");
    assert_eq!(&near_sdk::borsh::to_vec(&v4).unwrap(), raw);
    assert_eq!(v4.state_version, 4);
    // Neither the v5 nor the v3 layout reads it.
    assert!(HanaSigner::try_from_slice(raw).is_err());
    assert!(crate::migrate::HanaSignerV3::try_from_slice(raw).is_err());
}

#[test]
fn storage_key_of_the_fingerprint_map_is_appended_for_good() {
    use near_sdk::borsh::to_vec;
    assert_eq!(to_vec(&crate::StorageKey::LinkGcQueue).unwrap(), vec![12]);
    assert_eq!(to_vec(&crate::StorageKey::WalletFingerprints).unwrap(), vec![13]);
    // No storage key of the v4 state starts with it.
    assert!(v4_storage().keys().all(|k| k.first() != Some(&13)), "a v4 key under prefix 13");
    // A record's key: the prefix, the identity key, key_index, generation, derivation_version (45 bytes).
    let mut c = bob();
    record(&mut c, 7, vec![fe("evm", 1)]);
    drop(c);
    let storage = near_sdk::mock::with_mocked_blockchain(|b| b.take_storage());
    let ours: Vec<_> = storage.iter().filter(|(k, _)| k.first() == Some(&13)).collect();
    assert_eq!(ours.len(), 1);
    let mut key = vec![13];
    key.extend(gik(G2));
    key.extend([0, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]);
    assert_eq!(ours[0].0, &key);
    let mut value = vec![1, 0, 0, 0, 3, 0, 0, 0];
    value.extend(b"evm");
    value.extend([1; 32]);
    assert_eq!(ours[0].1, &value);
}

#[test]
fn migrate_v4_to_v7_keeps_every_storage_byte_view_session_and_path() {
    let f = v4_fixture();
    let e = f["email_sub"].as_str().unwrap().to_string();
    let before = v4_storage();
    ctx_with_storage(ME, NOW_MS, before.clone());
    let c = HanaSigner::migrate();
    assert_eq!(events(), vec![ev14("state_migrated", json!({"from_version":4,"to_version":7}))]);
    assert_eq!(c.state_version, 7);
    env::state_write(&c);
    drop(c);
    let after = near_sdk::mock::with_mocked_blockchain(|b| b.take_storage());
    // Every storage entry but the root struct, byte for byte; no entry added or removed.
    assert_eq!(after.len(), before.len());
    for (k, v) in &before {
        if k != b"STATE" {
            assert_eq!(after.get(k), Some(v), "entry {}", hexs(k));
        }
    }
    // The root struct: the v4 bytes with state_version 7, then the v5 map's prefix, then the v6 fields: two empty
    // lists and the three passkey maps' prefixes (storage keys 14, 15, 16), then the v7 fields: two map prefixes
    // (17, 18), the removal wait of 7 days and no scheduled change of it.
    use near_sdk::borsh::BorshDeserialize;
    let mut v4 = crate::migrate::HanaSignerV4::try_from_slice(&before[b"STATE".as_slice()]).unwrap();
    v4.state_version = 7;
    let mut expected = near_sdk::borsh::to_vec(&v4).unwrap();
    expected.extend([1, 0, 0, 0, 13]);
    expected.extend([0, 0, 0, 0, 0, 0, 0, 0]);
    expected.extend([1, 0, 0, 0, 14, 1, 0, 0, 0, 15, 1, 0, 0, 0, 16]);
    expected.extend([1, 0, 0, 0, 17, 1, 0, 0, 0, 18, 0, 132, 12, 36, 0, 0, 0, 0, 0]);
    assert_eq!(after[b"STATE".as_slice()], expected);

    // Every view the fixture recorded, byte for byte (only state_version differs).
    ctx_with_storage(ME, NOW_MS, after);
    let c: HanaSigner = env::state_read().unwrap();
    let mut views = views_of(&c, &e);
    assert_eq!(views["governance"]["state_version"], json!(7));
    views["governance"]["state_version"] = json!(4);
    views["config"] = serde_json::to_value(c.get_config()).unwrap();
    // The v7 fields the fixture predates: the removal wait at its default, no change of it scheduled.
    let config = views["config"].as_object_mut().unwrap();
    assert_eq!(config.remove("retire_delay_ms"), Some(json!(7 * 24 * HOUR_MS)));
    assert_eq!(config.remove("pending_retire_delay"), Some(Value::Null));
    views["session11"] = serde_json::to_value(c.get_session(pk(11))).unwrap();
    assert_eq!(views["identity_email"]["key"], json!(hexs(&eik(&e))));
    strip_identity_keys(&mut views);
    let recorded = f["views"].as_object().unwrap();
    assert_eq!(views.as_object().unwrap().len(), recorded.len());
    for (name, value) in views.as_object().unwrap() {
        assert_eq!(value, &recorded[name], "view {name}");
    }
    // No fingerprint anywhere; the opening times as stored (the v1-form session 11: none).
    for path in [format!("s1#email#{e}#0"), format!("s1#google#{G2}#0"), format!("s2#google#{USER}#0")] {
        assert_eq!(c.get_wallet_fingerprints(path, 1).entries, vec![]);
    }
    assert_eq!(c.get_session_opened(pk(7)), Some(NOW_MS));
    assert_eq!(c.get_session_opened(pk(11)), None);
}

#[test]
fn after_the_v4_to_v5_migration_sessions_derive_the_same_paths_revoke_and_write() {
    let f = v4_fixture();
    let e = f["email_sub"].as_str().unwrap().to_string();
    ctx_with_storage(ME, NOW_MS, v4_storage());
    let mut c = HanaSigner::migrate();
    // Every session the v4 code opened derives with its v4 path: the email root (7), a member on the root's path (8),
    // a Google wallet (9), a session in s2 (10, never used), and the v1-form session (11).
    for (seed, counter, path) in [(7u8, 2, format!("s1#email#{e}#0")), (8, 2, format!("s1#email#{e}#0")), (9, 2, bob_path()), (10, 1, format!("s2#google#{USER}#0")), (11, 2, "s1#google#g-old#0".to_string())] {
        ctx(RELAYER, NOW_MS);
        derive(&mut c, seed, counter);
        assert_eq!(mpc_path(), path, "session {seed}");
    }
    // A fresh login by the member reaches the same root path.
    let s = open_at(&mut c, google_tok(A, G, &sess_nonce("s1", 41)), "s1", 41, NOW_MS, EXPIRES_MS, 3, 0);
    assert_eq!(s.path, format!("s1#email#{e}#0"));
    // A session opened before the upgrade writes, then revokes as before.
    assert_eq!(record(&mut c, 9, three(1)), vec!["recorded"; 3]);
    ctx(RELAYER, NOW_MS);
    c.revoke_session(pk(9), 3, session_sig(9, 3, REVOKE_PAYLOAD));
    assert_eq!(c.get_session(pk(9)), None);
    // The exit clients the v4 code left pending come into force on time.
    ctx(ANYONE, EXIT_MS);
    assert_eq!(c.get_config().exit_clients, vec![google(EXIT_G), (EMAIL.into(), EXIT_E.into())]);
}

#[test]
fn migrate_refuses_a_v4_layout_that_claims_another_version_and_a_v7_state_runs_as_v7() {
    use near_sdk::borsh::BorshDeserialize;
    for version in [3u32, 5, 6, 0] {
        let mut storage = v4_storage();
        let raw = storage.get_mut(b"STATE".as_slice()).unwrap();
        let mut v4 = crate::migrate::HanaSignerV4::try_from_slice(raw).unwrap();
        v4.state_version = version;
        *raw = near_sdk::borsh::to_vec(&v4).unwrap();
        ctx_with_storage(ME, NOW_MS, storage);
        expect_panic("Unexpected state version", || drop(HanaSigner::migrate()));
    }
    // v4 bytes plus one stray byte: no layout reads it.
    let mut storage = v4_storage();
    storage.get_mut(b"STATE".as_slice()).unwrap().push(0);
    ctx_with_storage(ME, NOW_MS, storage);
    expect_panic("Unexpected state version", || drop(HanaSigner::migrate()));
    // A v7 state keeps its fingerprints through a v7 → v7 upgrade.
    let mut c = bob();
    record(&mut c, 7, three(1));
    env::state_write(&c);
    drop(c);
    ctx(ME, NOW_MS);
    let c = HanaSigner::migrate();
    assert_eq!(events(), vec![ev14("state_migrated", json!({"from_version":7,"to_version":7}))]);
    assert_eq!(view(&c, &bob_path()), three(1));
}

// ===================================================================================================================
// Nothing about sign-in, derive_key or revoke_session changes
// ===================================================================================================================

/// The MPC request of the last call: receiver, method, args, gas and deposit.
fn mpc_request() -> (String, Vec<u8>, Vec<u8>, String, u128) {
    let receipts = get_created_receipts();
    let r = receipts.last().expect("an MPC request");
    let MockAction::FunctionCallWeight { method_name, args, prepaid_gas, attached_deposit, .. } = &r.actions[0] else { panic!("not a function call") };
    (r.receiver_id.to_string(), method_name.clone(), args.clone(), format!("{prepaid_gas:?}"), attached_deposit.as_yoctonear())
}

#[test]
fn a_write_changes_nothing_about_the_next_derive_its_request_or_the_session() {
    // Two identical worlds; in one the session writes between the login and its next derive.
    let run = |write: bool| {
        let mut c = bob();
        if write {
            record(&mut c, 7, three(1));
        }
        let session = c.get_session(pk(7));
        ctx(RELAYER, NOW_MS);
        derive(&mut c, 7, 2);
        let request = mpc_request();
        ctx(RELAYER, NOW_MS);
        c.revoke_session(pk(7), 3, session_sig(7, 3, REVOKE_PAYLOAD));
        (session, request, c.get_session(pk(7)), c.get_identity("s1".into(), "google".into(), G2.into()))
    };
    assert_eq!(run(true), run(false));
    // The login's own MPC request, with the request a v4 test pins (the path text and the domain).
    let mut c = email_setup();
    google_wallet(&mut c, G2, 7);
    let (receiver, method, args, _, deposit) = mpc_request();
    assert_eq!((receiver.as_str(), method.as_slice(), deposit), ("v1.signer-prod.testnet", b"request_app_private_key".as_slice(), 1));
    let args: Value = serde_json::from_slice(&args).unwrap();
    assert_eq!(args, json!({"request": {"derivation_path": bob_path(), "app_public_key": {"AppPublicKeyPV": {"pk1": PK1, "pk2": PK2}}, "domain_id": 2}}));
}
