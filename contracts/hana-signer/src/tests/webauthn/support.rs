//! What the passkey tests share: the vector files, a mocked chain, a test-only encoder and a seeded generator.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use near_sdk::serde_json::{self, Value};
use near_sdk::test_utils::VMContextBuilder;
use near_sdk::{env, testing_env};

use crate::webauthn::{verify, Form, PasskeyKey, Proof, Refusal, Verified, PROOF_VERSION};

// ===================================================================================================================
// Files outside contracts/: each is read through the repo root, so each is listed in `RUST_EXTERNAL_INPUTS`
// (scripts/ci-changes.mjs) and a change to it runs the Rust checks. The guard in scripts/test/ci-changes.test.ts finds
// these paths by their `expect("repo root")`, which is why each chain is written out.
// ===================================================================================================================

fn read(path: PathBuf) -> String {
    std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()))
}

fn crate_dir() -> &'static Path {
    Path::new(env!("CARGO_MANIFEST_DIR"))
}

/// The identity rule and both challenge forms.
pub fn identity_vectors_text() -> String {
    read(crate_dir().parent().and_then(|c| c.parent()).expect("repo root").join("packages").join("core").join("test").join("vectors").join("passkey-v1.json"))
}

/// Proofs to accept and to refuse.
pub fn proof_vectors_text() -> String {
    read(crate_dir().parent().and_then(|c| c.parent()).expect("repo root").join("packages").join("core").join("test").join("vectors").join("passkey-proof-v1.json"))
}

/// The differential corpus: inputs with the TypeScript verifier's verdicts.
pub fn diff_corpus_path() -> PathBuf {
    crate_dir().parent().and_then(|c| c.parent()).expect("repo root").join("packages").join("core").join("test").join("vectors").join("passkey-diff-v1.json")
}

pub fn wycheproof_p1363_text() -> String {
    read(
        crate_dir()
            .parent()
            .and_then(|c| c.parent())
            .expect("repo root").join("packages").join("core").join("test").join("vectors").join("wycheproof").join("ecdsa-p256-sha256-p1363.json"),
    )
}

pub fn wycheproof_der_text() -> String {
    read(
        crate_dir()
            .parent()
            .and_then(|c| c.parent())
            .expect("repo root").join("packages").join("core").join("test").join("vectors").join("wycheproof").join("ecdsa-p256-sha256-der.json"),
    )
}

pub fn wycheproof_rsa_text() -> String {
    read(
        crate_dir()
            .parent()
            .and_then(|c| c.parent())
            .expect("repo root").join("packages").join("core").join("test").join("vectors").join("wycheproof").join("rsa-2048-sha256-pkcs1v15.json"),
    )
}

/// The TypeScript side's refusal codes and messages.
pub fn ts_errors_text() -> String {
    read(crate_dir().parent().and_then(|c| c.parent()).expect("repo root").join("packages").join("core").join("src").join("passkey").join("errors.ts"))
}

/// A file of this crate's own sources.
pub fn source_text(name: &str) -> String {
    read(crate_dir().join("src").join(name))
}

// ===================================================================================================================
// Bytes
// ===================================================================================================================

pub fn unhex(text: &str) -> Vec<u8> {
    assert!(text.len().is_multiple_of(2), "odd hex length");
    (0..text.len()).step_by(2).map(|i| u8::from_str_radix(&text[i..i + 2], 16).expect("hex")).collect()
}

pub fn hex(bytes: &[u8]) -> String {
    crate::links::hex(bytes)
}

pub fn arr32(bytes: &[u8]) -> [u8; 32] {
    bytes.try_into().expect("32 bytes")
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    hex(&env::sha256(bytes))
}

pub fn s<'a>(v: &'a Value, field: &str) -> &'a str {
    v[field].as_str().unwrap_or_else(|| panic!("{field} is not a string in {v}"))
}

pub fn bytes_of(v: &Value, field: &str) -> Vec<u8> {
    unhex(s(v, field))
}

pub fn list<'a>(v: &'a Value, field: &str) -> &'a Vec<Value> {
    v[field].as_array().unwrap_or_else(|| panic!("{field} is not a list"))
}

// ===================================================================================================================
// A mocked chain
// ===================================================================================================================

/// The block time of the vectors (`context.now_ms`).
pub const NOW_MS: u64 = 1_800_000_000_000;

/// A mocked chain with gas left for a verification: the host functions (`sha256`, `p256_verify`) charge the mock's
/// 300 Tgas allowance as the real ones would (about 1.4 Tgas for one ES256 check), so a test that verifies thousands
/// of proofs asks for a new allowance before each. A new chain is made only when a good part of the allowance is
/// spent (making one costs more time than a verification).
pub fn fresh() {
    thread_local! {
        static READY: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
    }
    if !READY.with(|r| r.get()) || env::used_gas().as_tgas() >= 150 {
        testing_env!(VMContextBuilder::new().block_timestamp(NOW_MS * 1_000_000).build());
        READY.with(|r| r.set(true));
    }
}

// ===================================================================================================================
// The proof vectors' context
// ===================================================================================================================

pub struct ProofVectors {
    pub file: Value,
    pub now_ms: u64,
    /// `(rp_id, origin)`.
    pub origins: Vec<(String, String)>,
    /// The on-chain records the vectors assume, by `(cred, key_id)`.
    pub records: HashMap<([u8; 32], [u8; 32]), PasskeyKey>,
}

pub fn records_of(file: &Value) -> HashMap<([u8; 32], [u8; 32]), PasskeyKey> {
    list(file, "records")
        .iter()
        .map(|r| {
            let key = PasskeyKey { alg: r["alg"].as_u64().expect("alg") as u8, key: bytes_of(r, "public_key") };
            ((arr32(&bytes_of(r, "cred")), arr32(&bytes_of(r, "key_id"))), key)
        })
        .collect()
}

pub fn origins_of(context: &Value) -> Vec<(String, String)> {
    list(context, "origins").iter().map(|o| (s(o, "rp_id").to_string(), s(o, "origin").to_string())).collect()
}

impl ProofVectors {
    pub fn load() -> ProofVectors {
        let file: Value = serde_json::from_str(&proof_vectors_text()).expect("passkey-proof-v1.json");
        let now_ms = file["context"]["now_ms"].as_u64().expect("now_ms");
        assert_eq!(now_ms, NOW_MS);
        let origins = origins_of(&file["context"]);
        let records = records_of(&file);
        ProofVectors { file, now_ms, origins, records }
    }

    /// Verifies `text` at `now_ms` against the vectors' addresses and records, on a fresh chain.
    pub fn verify_at(&self, text: &str, now_ms: u64) -> Result<Verified, Refusal> {
        fresh();
        verify(text, now_ms, &self.origins, |cred, key_id| self.records.get(&(*cred, *key_id)).cloned())
    }

    pub fn verify(&self, text: &str) -> Result<Verified, Refusal> {
        self.verify_at(text, self.now_ms)
    }

    pub fn accepted(&self) -> &Vec<Value> {
        list(&self.file, "accepted")
    }

    /// The first accepted proof of a form (`registering` or `ordinary`) and algorithm.
    pub fn first(&self, form: &str, alg: u8) -> &Value {
        self.accepted().iter().find(|a| s(a, "form") == form && a["alg"].as_u64() == Some(u64::from(alg))).expect("an accepted proof of that kind")
    }
}

/// The code of a result: `ok` or the refusal's.
pub fn code_of<T>(result: &Result<T, Refusal>) -> &'static str {
    match result {
        Ok(_) => "ok",
        Err(refusal) => refusal.code(),
    }
}

// ===================================================================================================================
// A test-only encoder (the contract never writes a proof)
// ===================================================================================================================

fn field(out: &mut Vec<u8>, bytes: &[u8]) {
    out.extend_from_slice(&(bytes.len() as u32).to_le_bytes());
    out.extend_from_slice(bytes);
}

/// The borsh bytes of a proof, written from the spec's table, with no rule checked: a test can write any field wrong.
pub fn encode(p: &Proof) -> Vec<u8> {
    let mut out = vec![PROOF_VERSION];
    match &p.form {
        Form::Registering { key, cred } => {
            out.push(0);
            out.push(key.alg);
            out.extend_from_slice(&key.key);
            out.extend_from_slice(cred);
        }
        Form::Ordinary { cred, key_id } => {
            out.push(1);
            out.extend_from_slice(cred);
            out.extend_from_slice(key_id);
        }
    }
    out.extend_from_slice(&p.reserved);
    field(&mut out, p.aud.as_bytes());
    out.extend_from_slice(&p.expires_at_ms.to_le_bytes());
    out.extend_from_slice(&p.nonce);
    field(&mut out, &p.auth_data);
    field(&mut out, &p.client_data);
    field(&mut out, &p.sig);
    out
}

/// `passkey:` ‖ base64url without padding.
pub fn text_of(bytes: &[u8]) -> String {
    format!("passkey:{}", URL_SAFE_NO_PAD.encode(bytes))
}

pub fn b64url(bytes: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(bytes)
}

// ===================================================================================================================
// A seeded generator: the same numbers on every machine, so a failure reproduces from its seed and round
// ===================================================================================================================

/// splitmix64.
pub struct Rng(pub u64);

impl Rng {
    pub fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        z ^ (z >> 31)
    }

    /// A number from `min` to `max`, both included.
    pub fn int(&mut self, min: usize, max: usize) -> usize {
        min + (self.next() % (max - min + 1) as u64) as usize
    }

    pub fn chance(&mut self, percent: usize) -> bool {
        self.int(0, 99) < percent
    }

    pub fn bytes(&mut self, len: usize) -> Vec<u8> {
        (0..len).map(|_| (self.next() & 0xff) as u8).collect()
    }

    /// From `min` to `max` bytes.
    pub fn some_bytes(&mut self, min: usize, max: usize) -> Vec<u8> {
        let len = self.int(min, max);
        self.bytes(len)
    }

    pub fn pick<'a, T>(&mut self, list: &'a [T]) -> &'a T {
        &list[self.int(0, list.len() - 1)]
    }
}

/// How many times the default number of rounds the seeded properties run: `PASSKEY_FUZZ_ROUNDS` (default 1), the
/// same variable as the TypeScript side's (`packages/core/test/passkey-fuzz.test.ts`).
pub fn rounds() -> usize {
    std::env::var("PASSKEY_FUZZ_ROUNDS").ok().and_then(|v| v.parse::<usize>().ok()).filter(|n| *n >= 1).unwrap_or(1)
}
