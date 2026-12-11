//! Test passkeys for the sandbox tests (tests/passkeys.rs): they sign passkey proofs for the sandbox's own clock,
//! which the shared vectors (made for a fixed time and a fixed signer account) cannot be.
//!
//! Written from docs/passkey-spec.md ("The proof", "The challenge", "The identity"), not from the contract's code:
//! the byte form of a proof, the two challenge forms, the identity rule and the two session-key payloads are spelled
//! out again here, so a mistake in the contract's reading of the spec does not hide in a shared helper. The
//! signatures come from the `p256` and `rsa` crates.

use p256::ecdsa::signature::Signer as _;
use rsa::pkcs1v15::SigningKey as RsaSigningKey;
use rsa::sha2::Sha256 as RsaSha256;
use rsa::signature::SignatureEncoding;
use rsa::traits::PublicKeyParts;
use rsa::RsaPrivateKey;

use super::{b64url, session_message, sha256, TestSession};
use anyhow::Result;
use near_workspaces::AccountId;
use serde_json::{json, Value};

pub const PASSKEY: &str = "passkey";
pub const ALG_ES256: u8 = 1;
pub const ALG_RS256: u8 = 2;

enum Secret {
    Es(p256::ecdsa::SigningKey),
    Rs(Box<RsaSigningKey<RsaSha256>>),
}

pub struct TestPasskey {
    secret: Secret,
    pub alg: u8,
    /// The public key in the identity rule's form: ES256, the 33-byte compressed point; RS256,
    /// `u32le(256) ‖ n ‖ u32le(3) ‖ 01 00 01`.
    pub key: Vec<u8>,
    /// SHA-256 of the credential id (any 32 bytes the holder names).
    pub cred: [u8; 32],
}

/// What a proof claims and what its two statements name.
#[derive(Clone, Debug)]
pub struct Claims {
    pub registering: bool,
    pub aud: String,
    pub expires_at_ms: u64,
    pub nonce: [u8; 32],
    pub rp_id: String,
    pub origin: String,
    /// Bytes after byte 37 of the authenticator data (none in an ordinary assertion; up to 475).
    pub auth_data_extra: usize,
    /// Pads the browser's statement to this many bytes with an unknown field (0: no padding; at most 1024).
    pub client_data_bytes: usize,
}

impl TestPasskey {
    pub fn es256() -> TestPasskey {
        let secret = p256::ecdsa::SigningKey::random(&mut rand::rngs::OsRng);
        let key = secret.verifying_key().to_encoded_point(true).as_bytes().to_vec();
        TestPasskey { secret: Secret::Es(secret), alg: ALG_ES256, key, cred: rand::random() }
    }

    pub fn rs256() -> Result<TestPasskey> {
        let private = RsaPrivateKey::new(&mut rand::thread_rng(), 2048)?;
        let n = private.n().to_bytes_be();
        assert_eq!(n.len(), 256);
        let key = [&256u32.to_le_bytes()[..], &n, &3u32.to_le_bytes()[..], &[1, 0, 1]].concat();
        Ok(TestPasskey { secret: Secret::Rs(Box::new(RsaSigningKey::<RsaSha256>::new(private))), alg: ALG_RS256, key, cred: rand::random() })
    }

    /// The key's fingerprint: SHA-256("hana-id/passkey-sub/v1" ‖ alg ‖ key).
    pub fn key_id(&self) -> [u8; 32] {
        sha256(&[b"hana-id/passkey-sub/v1".as_slice(), &[self.alg], &self.key].concat()).try_into().expect("32 bytes")
    }

    /// The identity's `sub`: the fingerprint in lowercase hex.
    pub fn sub(&self) -> String {
        super::hex(&self.key_id())
    }

    pub fn cred_hex(&self) -> String {
        super::hex(&self.cred)
    }

    fn sign(&self, message: &[u8]) -> Vec<u8> {
        match &self.secret {
            Secret::Es(key) => {
                let sig: p256::ecdsa::Signature = key.sign(message);
                sig.normalize_s().unwrap_or(sig).to_bytes().to_vec()
            }
            Secret::Rs(key) => key.sign(message).to_vec(),
        }
    }

    /// The proof text for `claims`, signed as an authenticator signs: over `authenticatorData ‖
    /// SHA-256(clientDataJSON)`, the browser's statement carrying the challenge.
    pub fn proof(&self, claims: &Claims) -> String {
        let reserved = [0u8; 32];
        // The challenge: the form's domain ‖ borsh(aud) ‖ expires_at_ms u64le ‖ nonce ‖ reserved, and for a
        // registering proof ‖ cred ‖ alg ‖ key.
        let mut preimage = if claims.registering { b"hana-id/passkey-register/v1".to_vec() } else { b"hana-id/passkey/v1".to_vec() };
        preimage.extend_from_slice(&(claims.aud.len() as u32).to_le_bytes());
        preimage.extend_from_slice(claims.aud.as_bytes());
        preimage.extend_from_slice(&claims.expires_at_ms.to_le_bytes());
        preimage.extend_from_slice(&claims.nonce);
        preimage.extend_from_slice(&reserved);
        if claims.registering {
            preimage.extend_from_slice(&self.cred);
            preimage.push(self.alg);
            preimage.extend_from_slice(&self.key);
        }
        let challenge = b64url(&sha256(&preimage));
        let mut client_data = format!(r#"{{"type":"webauthn.get","challenge":"{challenge}","origin":"{}","crossOrigin":false}}"#, claims.origin);
        if claims.client_data_bytes > 0 {
            let open = r#","pad":""#;
            let fill = claims.client_data_bytes - client_data.len() - open.len() - 1;
            client_data = format!("{}{open}{}\"}}", &client_data[..client_data.len() - 1], "p".repeat(fill));
            assert_eq!(client_data.len(), claims.client_data_bytes);
        }
        let client_data = client_data.into_bytes();
        // SHA-256(rp_id) ‖ flags (user present 0x01, user verified 0x04) ‖ sign counter ‖ extra bytes.
        let mut auth_data = sha256(claims.rp_id.as_bytes());
        auth_data.extend_from_slice(&[0x05, 0, 0, 0, 0]);
        auth_data.extend(std::iter::repeat_n(0xa5u8, claims.auth_data_extra));
        let sig = self.sign(&[&auth_data[..], &sha256(&client_data)[..]].concat());

        // The proof's one byte form (borsh): version 1, then the form.
        let mut out = vec![1u8];
        if claims.registering {
            out.push(0);
            out.push(self.alg);
            out.extend_from_slice(&self.key);
            out.extend_from_slice(&self.cred);
        } else {
            out.push(1);
            out.extend_from_slice(&self.cred);
            out.extend_from_slice(&self.key_id());
        }
        out.extend_from_slice(&reserved);
        let field = |out: &mut Vec<u8>, bytes: &[u8]| {
            out.extend_from_slice(&(bytes.len() as u32).to_le_bytes());
            out.extend_from_slice(bytes);
        };
        field(&mut out, claims.aud.as_bytes());
        out.extend_from_slice(&claims.expires_at_ms.to_le_bytes());
        out.extend_from_slice(&claims.nonce);
        field(&mut out, &auth_data);
        field(&mut out, &client_data);
        field(&mut out, &sig);
        format!("passkey:{}", b64url(&out))
    }
}

/// What the session key signs with counter 1 for a combined login whose proof is a passkey proof:
/// "hana-id-ckd-passkey-v1:" ‖ sha256(proof text) ‖ 0 ‖ pk1 ‖ ":" ‖ pk2 (0: no sign-up backup token follows).
pub fn passkey_ckd_payload(proof: &str, pk1: &str, pk2: &str) -> Vec<u8> {
    let mut payload = b"hana-id-ckd-passkey-v1:".to_vec();
    payload.extend_from_slice(&sha256(proof.as_bytes()));
    payload.push(0);
    payload.extend_from_slice(pk1.as_bytes());
    payload.push(b':');
    payload.extend_from_slice(pk2.as_bytes());
    payload
}

/// The same with a sign-up backup: "hana-id-ckd-passkey-v1:" ‖ sha256(proof text) ‖ 1 ‖ sha256(link_jwt) ‖ pk1 ‖ ":" ‖
/// pk2.
pub fn passkey_signup_payload(proof: &str, link_jwt: &str, pk1: &str, pk2: &str) -> Vec<u8> {
    let mut payload = b"hana-id-ckd-passkey-v1:".to_vec();
    payload.extend_from_slice(&sha256(proof.as_bytes()));
    payload.push(1);
    payload.extend_from_slice(&sha256(link_jwt.as_bytes()));
    payload.extend_from_slice(pk1.as_bytes());
    payload.push(b':');
    payload.extend_from_slice(pk2.as_bytes());
    payload
}

/// What the session key signs with counter 0 for a bare `create_session` whose proof is a passkey proof:
/// "hana-id-create-passkey-v1:" ‖ sha256(session nonce preimage) ‖ sha256(proof text).
pub fn passkey_create_payload(session_preimage_hash: &[u8], proof: &str) -> Vec<u8> {
    let mut payload = b"hana-id-create-passkey-v1:".to_vec();
    payload.extend_from_slice(session_preimage_hash);
    payload.extend_from_slice(&sha256(proof.as_bytes()));
    payload
}

impl TestSession {
    /// The 32 nonce bytes a passkey proof for this session carries: SHA-256 of the session nonce's preimage.
    pub fn nonce_bytes(&self, signer: &AccountId) -> [u8; 32] {
        self.preimage_hash(signer).try_into().expect("32 bytes")
    }

    /// `create_session_and_derive` args for a passkey proof (counter 1 over the passkey CKD payload).
    pub fn passkey_login_args(&mut self, proof: &str, pk1: &str, pk2: &str) -> Value {
        self.counter = 1;
        let sig = ed25519_dalek::Signer::sign(&self.key, &session_message(1, &passkey_ckd_payload(proof, pk1, pk2)));
        let mut args = self.base_args(proof);
        args["signature"] = json!(sig.to_bytes().to_vec());
        args["pk1"] = json!(pk1);
        args["pk2"] = json!(pk2);
        args
    }

    /// `create_session_and_derive` args for a passkey sign-up that carries the backup token `link_jwt` (counter 1 over
    /// the passkey CKD payload with the link).
    pub fn passkey_signup_args(&mut self, proof: &str, link_jwt: &str, pk1: &str, pk2: &str) -> Value {
        self.counter = 1;
        let sig = ed25519_dalek::Signer::sign(&self.key, &session_message(1, &passkey_signup_payload(proof, link_jwt, pk1, pk2)));
        let mut args = self.base_args(proof);
        args["signature"] = json!(sig.to_bytes().to_vec());
        args["pk1"] = json!(pk1);
        args["pk2"] = json!(pk2);
        args["link_jwt"] = json!(link_jwt);
        args
    }

    /// `create_session` args for a passkey proof (counter 0 over the passkey proof-of-possession payload).
    pub fn passkey_create_args(&self, signer: &AccountId, proof: &str) -> Value {
        let sig = ed25519_dalek::Signer::sign(&self.key, &session_message(0, &passkey_create_payload(&self.preimage_hash(signer), proof)));
        let mut args = self.base_args(proof);
        args["signature"] = json!(sig.to_bytes().to_vec());
        args
    }
}
