//! TEST-ONLY. hana-signer's passkey verifier behind plain methods, for the sandbox tests
//! (`contracts/integration-tests/tests/webauthn.rs`): the real `p256_verify` and `sha256` host functions instead of
//! the unit tests' mock, and the gas of a verification as the chain charges it.
//!
//! `webauthn.rs` and `oidc.rs` are hana-signer's own source files, compiled here by path: not a copy, so what is
//! measured is what hana-signer runs. Until piece 3 of docs/passkey-spec.md's build plan wires the verifier into
//! hana-signer's funnel, no method of hana-signer reaches it, which is why it is measured through this crate.
//!
//! No state, no owner, no promise: every method is a pure function of its arguments. Never deploy outside a sandbox.

use near_sdk::json_types::U64;
use near_sdk::{env, near, PanicOnDefault};

#[allow(dead_code)]
#[path = "../../hana-signer/src/oidc.rs"]
mod oidc;
#[allow(dead_code)]
#[path = "../../hana-signer/src/webauthn.rs"]
mod webauthn;

use webauthn::{PasskeyKey, Refusal};

/// An on-chain record as a test hands it in: hexadecimal.
#[near(serializers = [json])]
pub struct Record {
    pub cred: String,
    pub key_id: String,
    pub alg: u8,
    pub public_key: String,
}

/// What a verification answered: `code` is `ok` or the refusal's code; the rest is set when accepted.
#[near(serializers = [json])]
#[derive(Default)]
pub struct Outcome {
    pub code: String,
    pub message: Option<String>,
    pub registering: Option<bool>,
    pub sub: Option<String>,
    pub aud: Option<String>,
    pub nonce: Option<String>,
    pub cred: Option<String>,
    pub key_id: Option<String>,
    pub alg: Option<u8>,
    pub public_key: Option<String>,
    pub rp_id: Option<String>,
    pub origin: Option<String>,
    pub backup_eligible: Option<bool>,
    pub backed_up: Option<bool>,
}

/// One signature to check: key, message and signature, hexadecimal.
#[near(serializers = [json])]
pub struct SigCase {
    pub key: String,
    pub msg: String,
    pub sig: String,
}

fn unhex(text: &str) -> Vec<u8> {
    let digit = |b: u8| match b {
        b'0'..=b'9' => b - b'0',
        b'a'..=b'f' => b - b'a' + 10,
        _ => env::panic_str("probe: not lowercase hex"),
    };
    let bytes = text.as_bytes();
    if !bytes.len().is_multiple_of(2) {
        env::panic_str("probe: odd hex length");
    }
    bytes.chunks(2).map(|pair| (digit(pair[0]) << 4) | digit(pair[1])).collect()
}

fn hex(bytes: &[u8]) -> String {
    const DIGITS: &[u8; 16] = b"0123456789abcdef";
    bytes.iter().flat_map(|b| [char::from(DIGITS[usize::from(b >> 4)]), char::from(DIGITS[usize::from(b & 15)])]).collect()
}

// The host function itself (the SDK exposes it only through a wrapper typed to the right lengths).
#[cfg(target_arch = "wasm32")]
extern "C" {
    fn p256_verify(sig_len: u64, sig_ptr: u64, msg_len: u64, msg_ptr: u64, pub_key_len: u64, pub_key_ptr: u64) -> u64;
}

#[cfg(target_arch = "wasm32")]
fn host_p256_verify(sig: &[u8], prehash: &[u8], key: &[u8]) -> bool {
    // SAFETY: each pointer is to a live buffer of the length passed with it; the host only reads them.
    unsafe { p256_verify(sig.len() as u64, sig.as_ptr() as u64, prehash.len() as u64, prehash.as_ptr() as u64, key.len() as u64, key.as_ptr() as u64) == 1 }
}

/// Off the chain (the ABI step of the build compiles the crate natively) there is no host.
#[cfg(not(target_arch = "wasm32"))]
fn host_p256_verify(_sig: &[u8], _prehash: &[u8], _key: &[u8]) -> bool {
    env::panic_str("probe: p256_raw runs on chain only")
}

#[near(contract_state)]
#[derive(PanicOnDefault)]
pub struct Probe {}

#[near]
impl Probe {
    #[init]
    pub fn new() -> Self {
        Self {}
    }

    /// Takes `verify`'s arguments and does nothing with them: what a call costs before any verification (reading
    /// and decoding the arguments), to subtract from `verify`'s gas.
    pub fn nothing(&self, proof: String, now_ms: U64, origins: Vec<(String, String)>, records: Vec<Record>) -> u32 {
        (proof.len() + origins.len() + records.len()) as u32 + (now_ms.0 % 2) as u32
    }

    /// `webauthn::verify`, the records handed in as a list.
    pub fn verify(&self, proof: String, now_ms: U64, origins: Vec<(String, String)>, records: Vec<Record>) -> Outcome {
        let result = webauthn::verify(&proof, now_ms.0, &origins, |cred, key_id| {
            let (cred, key_id) = (hex(cred), hex(key_id));
            records.iter().find(|r| r.cred == cred && r.key_id == key_id).map(|r| PasskeyKey { alg: r.alg, key: unhex(&r.public_key) })
        });
        match result {
            Ok(v) => Outcome {
                code: "ok".into(),
                message: None,
                registering: Some(v.registering),
                nonce: Some(v.nonce_text()),
                sub: Some(v.sub),
                aud: Some(v.aud),
                cred: Some(hex(&v.cred)),
                key_id: Some(hex(&v.key_id)),
                alg: Some(v.key.alg),
                public_key: Some(hex(&v.key.key)),
                rp_id: Some(v.rp_id),
                origin: Some(v.origin),
                backup_eligible: Some(v.backup_eligible),
                backed_up: Some(v.backed_up),
            },
            Err(refusal) => Outcome { code: refusal.code().into(), message: Some(refusal.message().into()), ..Default::default() },
        }
    }

    /// `webauthn::verify` on many proofs in one call: each proof's `ok` or refusal code.
    pub fn verify_many(&self, proofs: Vec<(String, U64)>, origins: Vec<(String, String)>, records: Vec<Record>) -> Vec<String> {
        let records: Vec<(String, String, PasskeyKey)> = records.into_iter().map(|r| (r.cred, r.key_id, PasskeyKey { alg: r.alg, key: unhex(&r.public_key) })).collect();
        proofs
            .iter()
            .map(|(proof, now_ms)| {
                let result = webauthn::verify(proof, now_ms.0, &origins, |cred, key_id| {
                    let (cred, key_id) = (hex(cred), hex(key_id));
                    records.iter().find(|r| r.0 == cred && r.1 == key_id).map(|r| r.2.clone())
                });
                match result {
                    Ok(v) => format!("ok {}", v.sub),
                    Err(refusal) => refusal.code().to_string(),
                }
            })
            .collect()
    }

    /// `webauthn::es256_verify` on each case: the form check, then the host's `p256_verify`.
    pub fn es256_many(&self, cases: Vec<SigCase>) -> Vec<bool> {
        cases.iter().map(|c| webauthn::es256_verify(&unhex(&c.key), &unhex(&c.msg), &unhex(&c.sig))).collect()
    }

    /// `webauthn::rs256_verify` on each case.
    pub fn rs256_many(&self, cases: Vec<SigCase>) -> Vec<bool> {
        cases.iter().map(|c| webauthn::rs256_verify(&unhex(&c.key), &unhex(&c.msg), &unhex(&c.sig))).collect()
    }

    /// `webauthn::key_problem` on each `(alg, key)`: `ok` or the refusal's code.
    pub fn key_problems(&self, keys: Vec<(u8, String)>) -> Vec<String> {
        keys.iter().map(|(alg, key)| webauthn::key_problem(*alg, &unhex(key)).map(Refusal::code).unwrap_or("ok").to_string()).collect()
    }

    /// The host's `p256_verify` alone, with the bytes as given, whatever their lengths: what the host function does
    /// with input the SDK's typed wrapper would not let through (docs/passkey-spec.md "To confirm" 1). `prehash` is
    /// passed as it is, not hashed.
    pub fn p256_raw(&self, sig: String, prehash: String, key: String) -> bool {
        let (sig, prehash, key) = (unhex(&sig), unhex(&prehash), unhex(&key));
        host_p256_verify(&sig, &prehash, &key)
    }

    /// The host's `p256_verify` on each case with no check in front: `msg` is hashed, the signature and the key go
    /// in as they are (64 and 33 bytes).
    pub fn p256_host_many(&self, cases: Vec<SigCase>) -> Vec<bool> {
        cases
            .iter()
            .map(|c| {
                let (key, sig) = (unhex(&c.key), unhex(&c.sig));
                let (Ok(key), Ok(sig)) = (<[u8; 33]>::try_from(key), <[u8; 64]>::try_from(sig)) else {
                    env::panic_str("probe: a 33-byte key and a 64-byte signature");
                };
                env::p256_verify(&sig, &env::sha256_array(unhex(&c.msg)), &key)
            })
            .collect()
    }
}
