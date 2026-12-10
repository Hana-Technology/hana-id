//! Passkey (WebAuthn) proofs, checked entirely on-chain (`docs/passkey-spec.md` "What the contract verifies",
//! piece 2 of its build plan).
//!
//! **Pure and not wired in.** This module holds no state and reads none: the caller hands it the proof's text, the
//! block time, the passkey domains and web addresses in force and a reader for the on-chain record. No method of the
//! contract calls it yet (piece 3 does: the funnel in `issuers.rs`, the record, the address list), so nothing here can
//! change what the deployed contract does. ADDRESS IMPACT of this module on its own: none.
//!
//! **The identity rule is an address input from the first real passkey wallet on** (`key_id`, `sub`):
//!
//! ```text
//! sub = lowercase_hex( SHA-256( "hana-id/passkey-sub/v1" ‖ alg ‖ key ) )
//! ```
//!
//! A passkey user's wallet path is `{scope}#passkey#{sub}#{key_index}`. The rule is pinned by the shared vectors
//! (`packages/core/test/vectors/passkey-v1.json`, the same file the TypeScript side pins), which the unit tests read.
//!
//! A proof is the text `passkey:` followed by ONE borsh structure written as base64url without padding. The checks,
//! in the spec's order (a refusal names the first that fails; `Refusal::code` is the code the shared vectors use):
//!
//! 1. the text is the one form (at most 4,096 bytes, canonical base64url), version 1, every length inside its bound;
//! 2. the key: a registering proof's own, in its one byte form (ES256: a compressed point, X below the field prime
//!    and on the curve; RS256: 2048 bits, odd, exponent 65537); an ordinary proof's from the record under
//!    `(cred, key_id)`; the signature's form (ES256: 64 bytes, `r` and `s` in range, `s` in the lower half; RS256:
//!    256 bytes);
//! 3. claims: `now < expires_at_ms ≤ now + 1 hour`; `reserved` all zero (`aud` was checked as the proof was read);
//! 4. the expected challenge, by the proof's form;
//! 5. the browser's statement (`clientDataJSON`), read by the exact grammar below, never by a general JSON reader;
//! 6. the authenticator's statement (`authenticatorData`): the passkey domain paired with step 5's address, "user
//!    present" and "user verified" set, "backed up" only with "can be backed up";
//! 7. the signature over `auth_data ‖ SHA-256(client_data)`: ES256 through the host's `p256_verify` (the contract
//!    passes the 32-byte SHA-256 of those bytes), RS256 through `oidc::verify_rs256`;
//! 8. the identity: `sub` by the identity rule from the key the signature verified under.
//!
//! "Not paused" (the spec's first words of check 1) and the record's write (check 9) need state: piece 3.
//!
//! **What an ordinary proof relies on.** It carries no key: it is verified under whatever key the record reader
//! returns for `(cred, key_id)`. The module checks that this key hashes to `key_id` and has the identity rule's byte
//! form, and nothing more; that only a registering proof made by that very key can have written the record is the
//! caller's guarantee (piece 3). `cred` is not covered by an ordinary proof's signature: it only names the record.
//!
//! No text here is a panic by itself: `verify` answers `Result<Verified, Refusal>` and the caller panics with
//! `Refusal::message`. Those texts are the contract's passkey refusals, the list the API is to count
//! (`docs/passkey-spec.md` "To confirm" 26): none repeats or contains a text the contract already has, which a unit
//! test holds.

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use near_sdk::env;
use num_bigint::BigUint;

use crate::oidc::verify_rs256;

/// The provider name in every passkey path (frozen with the identity rule).
pub const PROVIDER: &str = "passkey";
/// A passkey proof's text starts with this (a compact JWT starts with a base64url character, the email token with
/// `{`).
pub const PROOF_PREFIX: &str = "passkey:";
/// The whole text, its `passkey:` prefix included.
pub const MAX_PROOF_BYTES: usize = 4096;
pub const PROOF_VERSION: u8 = 1;
pub const FORM_REGISTERING: u8 = 0;
pub const FORM_ORDINARY: u8 = 1;
/// ECDSA on P-256 with SHA-256 (COSE −7).
pub const ALG_ES256: u8 = 1;
/// RSASSA-PKCS1-v1_5 with SHA-256 (COSE −257).
pub const ALG_RS256: u8 = 2;

pub const ES256_KEY_BYTES: usize = 33;
pub const RS256_MODULUS_BYTES: usize = 256;
/// 65537, in its one accepted form. Never widened (`docs/passkey-spec.md` "Why two forms").
pub const RS256_EXPONENT: [u8; 3] = [0x01, 0x00, 0x01];
/// `u32le(256) ‖ n ‖ u32le(3) ‖ e`.
pub const RS256_KEY_BYTES: usize = 4 + RS256_MODULUS_BYTES + 4 + RS256_EXPONENT.len();
pub const ES256_SIG_BYTES: usize = 64;
pub const RS256_SIG_BYTES: usize = 256;

pub const MAX_AUD_BYTES: usize = 128;
pub const AUTH_DATA_MIN_BYTES: usize = 37;
pub const AUTH_DATA_MAX_BYTES: usize = 512;
pub const CLIENT_DATA_MAX_BYTES: usize = 1024;
/// The most levels of arrays and objects in the browser's statement, the outer object counted as the first.
pub const CLIENT_DATA_MAX_DEPTH: usize = 8;
/// A proof's `expires_at_ms` may be at most this far ahead of the block time.
pub const MAX_AHEAD_MS: u64 = 3_600_000;

/// The identity rule's domain string: 22 ASCII bytes, no length prefix, no terminator. ADDRESS INPUT.
pub const SUB_DOMAIN: &[u8] = b"hana-id/passkey-sub/v1";
/// An ordinary proof's challenge starts with these 18 ASCII bytes.
pub const CHALLENGE_DOMAIN: &[u8] = b"hana-id/passkey/v1";
/// A registering proof's challenge starts with these 27 ASCII bytes.
pub const REGISTER_DOMAIN: &[u8] = b"hana-id/passkey-register/v1";
pub const CLIENT_DATA_TYPE_GET: &str = "webauthn.get";

/// User present.
pub const FLAG_UP: u8 = 0x01;
/// User verified (Face ID, a fingerprint or the device PIN).
pub const FLAG_UV: u8 = 0x04;
/// Backup eligible: the passkey can be synced.
pub const FLAG_BE: u8 = 0x08;
/// Backup state: the passkey is synced.
pub const FLAG_BS: u8 = 0x10;

// ---- P-256 (NIST FIPS 186-4 D.1.2.3), big-endian. The unit tests rebuild each from its definition. ----

/// The field prime, 2^256 − 2^224 + 2^192 + 2^96 − 1.
pub const P256_P: [u8; 32] = [
    0xff, 0xff, 0xff, 0xff, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
    0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
];
/// The curve's `b` (y² = x³ − 3x + b).
pub const P256_B: [u8; 32] = [
    0x5a, 0xc6, 0x35, 0xd8, 0xaa, 0x3a, 0x93, 0xe7, 0xb3, 0xeb, 0xbd, 0x55, 0x76, 0x98, 0x86, 0xbc, 0x65, 0x1d, 0x06, 0xb0, 0xcc, 0x53, 0xb0, 0xf6, 0x3b, 0xce,
    0x3c, 0x3e, 0x27, 0xd2, 0x60, 0x4b,
];
/// The order of the base point.
pub const P256_N: [u8; 32] = [
    0xff, 0xff, 0xff, 0xff, 0x00, 0x00, 0x00, 0x00, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xbc, 0xe6, 0xfa, 0xad, 0xa7, 0x17, 0x9e, 0x84, 0xf3, 0xb9,
    0xca, 0xc2, 0xfc, 0x63, 0x25, 0x51,
];
/// The largest `s` accepted: `(n − 1) / 2`.
pub const P256_HALF_N: [u8; 32] = [
    0x7f, 0xff, 0xff, 0xff, 0x80, 0x00, 0x00, 0x00, 0x7f, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xde, 0x73, 0x7d, 0x56, 0xd3, 0x8b, 0xcf, 0x42, 0x79, 0xdc,
    0xe5, 0x61, 0x7e, 0x31, 0x92, 0xa8,
];

/// Why a key, a proof or a signature is refused. `code` is the name the shared vectors and the TypeScript verifier
/// use (`packages/core/src/passkey/errors.ts`); `message` is the contract's refusal text. Neither carries a value
/// from the proof. Normative for an input with ONE fault; an input with several is refused by both sides, but each
/// may name another of its faults.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Refusal {
    // ---- the proof's text and byte form (check 1) ----
    /// More than 4,096 bytes.
    TextTooLong,
    /// Does not start with `passkey:`. The funnel never asks about such a text: it is read as a token.
    TextPrefix,
    /// Not canonical base64url: a character outside the alphabet, padding, an impossible length, unused bits set.
    TextBase64,
    /// The structure ends before its last field.
    ProofTruncated,
    /// Bytes left over after the structure.
    ProofTrailing,
    ProofVersion,
    ProofForm,
    ProofAlg,
    /// `aud` is empty, over 128 bytes or not UTF-8.
    AudInvalid,
    /// `auth_data` is not 37 to 512 bytes.
    AuthDataSize,
    /// `client_data` is over 1,024 bytes.
    ClientDataSize,
    // ---- the key (check 2; the identity rule's byte forms) ----
    /// ES256: not 33 bytes. RS256: not the 267-byte form.
    KeyLength,
    /// ES256: the first byte is not 0x02 or 0x03.
    KeyPrefix,
    /// ES256: X is at or above the field prime.
    KeyRange,
    /// ES256: no point of the curve has this X.
    KeyNotOnCurve,
    /// RS256: the modulus is not exactly 256 bytes with its top bit set (2048 bits).
    RsaModulusSize,
    RsaModulusEven,
    /// RS256: the exponent is not exactly the three bytes 01 00 01.
    RsaExponent,
    /// Ordinary proof: no record under `(cred, key_id)`.
    NoRecord,
    /// Ordinary proof: the record handed in is not the key `key_id` names, or is no key of the identity rule's
    /// form. The contract's own storage can't give this; the check stays so that no reader, whatever it does, can
    /// make a proof open another identity or be verified under a key no registering proof could have carried.
    RecordMismatch,
    // ---- the signature's form (check 2) ----
    /// ES256: not 64 bytes. RS256: not 256 bytes.
    SigSize,
    /// ES256: `r` or `s` is not between 1 and the curve's order minus 1.
    SigRange,
    /// ES256: `s` is in the upper half of the order.
    SigHighS,
    // ---- claims (check 3) ----
    /// `expires_at_ms` is not after now.
    Expired,
    /// `expires_at_ms` is more than 1 hour ahead.
    ExpiresTooFar,
    ReservedNotZero,
    // ---- the browser's statement, clientDataJSON (check 5) ----
    /// Not valid UTF-8, or it starts with a byte-order mark.
    ClientDataUtf8,
    /// Not one JSON object in the accepted grammar, or a known field is repeated.
    ClientDataJson,
    ClientDataType,
    ClientDataChallenge,
    ClientDataOrigin,
    ClientDataCrossOrigin,
    ClientDataTopOrigin,
    // ---- the authenticator's statement, authenticatorData (check 6) ----
    RpIdHash,
    UserNotPresent,
    UserNotVerified,
    /// "Backed up" is set without "can be backed up".
    BackupFlags,
    // ---- the signature (check 7) ----
    SignatureInvalid,
}

impl Refusal {
    /// Every refusal, in the order of the checks. Read by the tests and by what is generated from this file (the
    /// API's list of passkey refusals); the contract itself needs only `message`.
    #[allow(dead_code)]
    pub const ALL: [Refusal; 38] = [
        Refusal::TextTooLong,
        Refusal::TextPrefix,
        Refusal::TextBase64,
        Refusal::ProofTruncated,
        Refusal::ProofTrailing,
        Refusal::ProofVersion,
        Refusal::ProofForm,
        Refusal::ProofAlg,
        Refusal::AudInvalid,
        Refusal::AuthDataSize,
        Refusal::ClientDataSize,
        Refusal::KeyLength,
        Refusal::KeyPrefix,
        Refusal::KeyRange,
        Refusal::KeyNotOnCurve,
        Refusal::RsaModulusSize,
        Refusal::RsaModulusEven,
        Refusal::RsaExponent,
        Refusal::NoRecord,
        Refusal::RecordMismatch,
        Refusal::SigSize,
        Refusal::SigRange,
        Refusal::SigHighS,
        Refusal::Expired,
        Refusal::ExpiresTooFar,
        Refusal::ReservedNotZero,
        Refusal::ClientDataUtf8,
        Refusal::ClientDataJson,
        Refusal::ClientDataType,
        Refusal::ClientDataChallenge,
        Refusal::ClientDataOrigin,
        Refusal::ClientDataCrossOrigin,
        Refusal::ClientDataTopOrigin,
        Refusal::RpIdHash,
        Refusal::UserNotPresent,
        Refusal::UserNotVerified,
        Refusal::BackupFlags,
        Refusal::SignatureInvalid,
    ];

    /// The code the shared vectors name (`PasskeyRefusal` in `packages/core/src/passkey/errors.ts`). For the tests
    /// and the gas probe; the contract panics with `message`.
    #[allow(dead_code)]
    pub fn code(self) -> &'static str {
        match self {
            Refusal::TextTooLong => "text_too_long",
            Refusal::TextPrefix => "text_prefix",
            Refusal::TextBase64 => "text_base64",
            Refusal::ProofTruncated => "proof_truncated",
            Refusal::ProofTrailing => "proof_trailing",
            Refusal::ProofVersion => "proof_version",
            Refusal::ProofForm => "proof_form",
            Refusal::ProofAlg => "proof_alg",
            Refusal::AudInvalid => "aud_invalid",
            Refusal::AuthDataSize => "auth_data_size",
            Refusal::ClientDataSize => "client_data_size",
            Refusal::KeyLength => "key_length",
            Refusal::KeyPrefix => "key_prefix",
            Refusal::KeyRange => "key_range",
            Refusal::KeyNotOnCurve => "key_not_on_curve",
            Refusal::RsaModulusSize => "rsa_modulus_size",
            Refusal::RsaModulusEven => "rsa_modulus_even",
            Refusal::RsaExponent => "rsa_exponent",
            Refusal::NoRecord => "no_record",
            Refusal::RecordMismatch => "record_mismatch",
            Refusal::SigSize => "sig_size",
            Refusal::SigRange => "sig_range",
            Refusal::SigHighS => "sig_high_s",
            Refusal::Expired => "expired",
            Refusal::ExpiresTooFar => "expires_too_far",
            Refusal::ReservedNotZero => "reserved_not_zero",
            Refusal::ClientDataUtf8 => "client_data_utf8",
            Refusal::ClientDataJson => "client_data_json",
            Refusal::ClientDataType => "client_data_type",
            Refusal::ClientDataChallenge => "client_data_challenge",
            Refusal::ClientDataOrigin => "client_data_origin",
            Refusal::ClientDataCrossOrigin => "client_data_cross_origin",
            Refusal::ClientDataTopOrigin => "client_data_top_origin",
            Refusal::RpIdHash => "rp_id_hash",
            Refusal::UserNotPresent => "user_not_present",
            Refusal::UserNotVerified => "user_not_verified",
            Refusal::BackupFlags => "backup_flags",
            Refusal::SignatureInvalid => "signature_invalid",
        }
    }

    /// The contract's refusal text: the TypeScript verifier's message for the same code, word for word (a unit test
    /// reads `errors.ts` and compares).
    pub fn message(self) -> &'static str {
        match self {
            Refusal::TextTooLong => "The passkey proof is too long",
            Refusal::TextPrefix => "Not a passkey proof",
            Refusal::TextBase64 => "The passkey proof is not canonical base64url",
            Refusal::ProofTruncated => "The passkey proof ends early",
            Refusal::ProofTrailing => "The passkey proof has bytes left over",
            Refusal::ProofVersion => "Unsupported passkey proof version",
            Refusal::ProofForm => "Unknown passkey proof form",
            Refusal::ProofAlg => "Unsupported passkey algorithm",
            Refusal::AudInvalid => "The passkey proof has an invalid aud",
            Refusal::AuthDataSize => "The authenticator data has the wrong size",
            Refusal::ClientDataSize => "The client data is too large",
            Refusal::KeyLength => "The passkey public key has the wrong length",
            Refusal::KeyPrefix => "The passkey public key is not a compressed point",
            Refusal::KeyRange => "The passkey public key is out of range",
            Refusal::KeyNotOnCurve => "The passkey public key is not on the curve",
            Refusal::RsaModulusSize => "The RSA modulus is not 2048 bits",
            Refusal::RsaModulusEven => "The RSA modulus is even",
            Refusal::RsaExponent => "The RSA exponent is not 65537 in its one form",
            Refusal::NoRecord => "No such passkey",
            Refusal::RecordMismatch => "The passkey record does not match its fingerprint",
            Refusal::SigSize => "The passkey signature has the wrong size",
            Refusal::SigRange => "The passkey signature is out of range",
            Refusal::SigHighS => "The passkey signature is not in its low-S form",
            Refusal::Expired => "The passkey proof has expired",
            Refusal::ExpiresTooFar => "The passkey proof expires too far ahead",
            Refusal::ReservedNotZero => "The reserved bytes are not zero",
            Refusal::ClientDataUtf8 => "The client data is not UTF-8 without a byte-order mark",
            Refusal::ClientDataJson => "The client data is not one JSON object",
            Refusal::ClientDataType => "The client data is not a sign-in statement",
            Refusal::ClientDataChallenge => "The client data carries another challenge",
            Refusal::ClientDataOrigin => "The client data names a web address that is not allowed",
            Refusal::ClientDataCrossOrigin => "The passkey was used inside a frame",
            Refusal::ClientDataTopOrigin => "The passkey was used inside a frame",
            Refusal::RpIdHash => "The authenticator data names another passkey domain",
            Refusal::UserNotPresent => "The authenticator did not report the user present",
            Refusal::UserNotVerified => "The authenticator did not verify the user",
            Refusal::BackupFlags => "The authenticator data has inconsistent backup flags",
            Refusal::SignatureInvalid => "Invalid passkey signature",
        }
    }
}

// ===================================================================================================================
// The key and the identity rule (check 2, check 8)
// ===================================================================================================================

/// A passkey's public key in the identity rule's form: ES256, the 33-byte compressed SEC1 point; RS256, the 267 bytes
/// `u32le(256) ‖ n ‖ u32le(3) ‖ 01 00 01`. `alg ‖ key` are exactly the bytes the identity rule and a registering
/// challenge hash, and the bytes a registering proof carries.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PasskeyKey {
    /// `ALG_ES256` or `ALG_RS256`.
    pub alg: u8,
    pub key: Vec<u8>,
}

impl PasskeyKey {
    /// The key, if `key` is the one byte form of a key of `alg` (every rule of `key_problem`).
    pub fn checked(alg: u8, key: &[u8]) -> Result<PasskeyKey, Refusal> {
        match key_problem(alg, key) {
            Some(problem) => Err(problem),
            None => Ok(PasskeyKey { alg, key: key.to_vec() }),
        }
    }

    /// The key's fingerprint: `SHA-256("hana-id/passkey-sub/v1" ‖ alg ‖ key)`, 32 bytes. `key_id` in a proof and in
    /// the on-chain record; its hex is the `sub`. ADDRESS INPUT.
    pub fn id(&self) -> [u8; 32] {
        let mut preimage = Vec::with_capacity(SUB_DOMAIN.len() + 1 + self.key.len());
        preimage.extend_from_slice(SUB_DOMAIN);
        preimage.push(self.alg);
        preimage.extend_from_slice(&self.key);
        env::sha256_array(&preimage)
    }

    /// The passkey's `sub`: the fingerprint as 64 lowercase hexadecimal characters, nothing before or after.
    /// ADDRESS INPUT. (`verify` builds the same text for `Verified::sub`; this is the tests' way to it.)
    #[allow(dead_code)]
    pub fn sub(&self) -> String {
        hex(&self.id())
    }
}

/// Lowercase hexadecimal.
fn hex(bytes: &[u8]) -> String {
    const DIGITS: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        out.push(char::from(DIGITS[usize::from(b >> 4)]));
        out.push(char::from(DIGITS[usize::from(b & 0x0f)]));
    }
    out
}

fn u32le(n: usize) -> [u8; 4] {
    // Every length written here is a constant below 2^32.
    (n as u32).to_le_bytes()
}

/// Whether some point of the curve has this X (32 big-endian bytes, already below the field prime): whether
/// `x³ − 3x + b` is a square mod p. The prime is 3 mod 4, so a square root of `a` is `a^((p+1)/4)`; it is one only if
/// its square is `a` again.
fn es256_x_on_curve(x: &[u8]) -> bool {
    let p = BigUint::from_bytes_be(&P256_P);
    let x = BigUint::from_bytes_be(x);
    let rhs = ((&x * &x % &p) * &x + (&p - 3u32) * &x + BigUint::from_bytes_be(&P256_B)) % &p;
    let root = rhs.modpow(&((&p + 1u32) >> 2u32), &p);
    (&root * &root) % &p == rhs
}

/// The rules of an ES256 key that are byte comparisons: every rule but "on the curve".
fn es256_key_bytes_problem(key: &[u8]) -> Option<Refusal> {
    if key.len() != ES256_KEY_BYTES {
        return Some(Refusal::KeyLength);
    }
    if key[0] != 0x02 && key[0] != 0x03 {
        return Some(Refusal::KeyPrefix);
    }
    // Both are 32 big-endian bytes, so the byte order is the numeric order. An X at or above the prime would be a
    // second spelling of the X it reduces to: two `sub`s for one key. Checked here, not left to the host function.
    if key[1..] >= P256_P[..] {
        return Some(Refusal::KeyRange);
    }
    None
}

fn es256_key_problem(key: &[u8]) -> Option<Refusal> {
    if let Some(problem) = es256_key_bytes_problem(key) {
        return Some(problem);
    }
    if !es256_x_on_curve(&key[1..]) {
        return Some(Refusal::KeyNotOnCurve);
    }
    None
}

fn rs256_key_problem(key: &[u8]) -> Option<Refusal> {
    // The two length prefixes are part of the one form: a modulus or an exponent of any other length has no form
    // here. A leading zero byte is refused, never stripped (`issuers::checked_rsa_key` strips: not for passkeys).
    if key.len() < 4 {
        return Some(Refusal::KeyLength);
    }
    if key[..4] != u32le(RS256_MODULUS_BYTES) {
        return Some(Refusal::RsaModulusSize);
    }
    let e_at = 4 + RS256_MODULUS_BYTES;
    if key.len() < e_at + 4 {
        return Some(Refusal::KeyLength);
    }
    let n = &key[4..e_at];
    if n[0] < 0x80 {
        return Some(Refusal::RsaModulusSize);
    }
    if n[RS256_MODULUS_BYTES - 1] & 1 == 0 {
        return Some(Refusal::RsaModulusEven);
    }
    if key[e_at..e_at + 4] != u32le(RS256_EXPONENT.len()) {
        return Some(Refusal::RsaExponent);
    }
    if key.len() != RS256_KEY_BYTES {
        return Some(Refusal::KeyLength);
    }
    if key[e_at + 4..] != RS256_EXPONENT {
        return Some(Refusal::RsaExponent);
    }
    None
}

/// Why `key` is not the one byte form of a key of `alg`, or `None` when it is. Two byte forms of one key would be
/// two `sub`s, so two wallets for one passkey: every rule here is checked, none assumed.
pub fn key_problem(alg: u8, key: &[u8]) -> Option<Refusal> {
    match alg {
        ALG_ES256 => es256_key_problem(key),
        ALG_RS256 => rs256_key_problem(key),
        _ => Some(Refusal::ProofAlg),
    }
}

/// Whether a key read from a record has the identity rule's byte form, by every rule that is a byte comparison: all
/// of them for RS256; for ES256 all but "on the curve", which costs about twice a whole ES256 verification and
/// which the signature check covers (the host function answers `false` for an X with no point, so such a key
/// verifies nothing). A record is only ever written from a registering proof's key, which passed `key_problem`, so
/// the contract's own storage cannot fail this; it is asked of whatever a reader hands in.
fn record_key_in_form(key: &PasskeyKey) -> bool {
    match key.alg {
        ALG_ES256 => es256_key_bytes_problem(&key.key).is_none(),
        ALG_RS256 => rs256_key_problem(&key.key).is_none(),
        _ => false,
    }
}

// ===================================================================================================================
// The proof's byte form (check 1)
// ===================================================================================================================

/// What a proof says about its key.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Form {
    /// A passkey's first proof: it carries the key, and its signature covers the key and the passkey's id.
    Registering { key: PasskeyKey, cred: [u8; 32] },
    /// Every later proof: no key, only the record's place `(cred, key_id)`.
    Ordinary { cred: [u8; 32], key_id: [u8; 32] },
}

/// A proof as read. Nothing in it is verified.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Proof {
    pub form: Form,
    /// All zero in this version; `verify` refuses anything else.
    pub reserved: [u8; 32],
    pub aud: String,
    pub expires_at_ms: u64,
    pub nonce: [u8; 32],
    /// `authenticatorData`, raw, as returned.
    pub auth_data: Vec<u8>,
    /// `clientDataJSON`, raw, as returned.
    pub client_data: Vec<u8>,
    /// ES256: `r ‖ s`, 64 bytes, low-S. RS256: 256 bytes.
    pub sig: Vec<u8>,
}

/// Whether `text` is a passkey proof by its first bytes (how the funnel tells the three proof forms apart).
pub fn is_proof(text: &str) -> bool {
    text.starts_with(PROOF_PREFIX)
}

fn is_base64url(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'-' || b == b'_'
}

/// The borsh bytes of a proof's text, read strictly: the length limit, the prefix, and base64url in its one
/// spelling (the alphabet only, so no padding and nothing that is not ASCII; a possible length; unused bits zero).
pub fn proof_bytes(text: &str) -> Result<Vec<u8>, Refusal> {
    if text.len() > MAX_PROOF_BYTES {
        return Err(Refusal::TextTooLong);
    }
    let Some(body) = text.strip_prefix(PROOF_PREFIX) else {
        return Err(Refusal::TextPrefix);
    };
    if !body.bytes().all(is_base64url) || body.len() % 4 == 1 {
        return Err(Refusal::TextBase64);
    }
    let Ok(bytes) = URL_SAFE_NO_PAD.decode(body) else {
        return Err(Refusal::TextBase64);
    };
    // The text must re-encode to itself, whatever the decoder tolerates.
    if URL_SAFE_NO_PAD.encode(&bytes) != body {
        return Err(Refusal::TextBase64);
    }
    Ok(bytes)
}

/// Reads fields off the front of the proof's bytes. Missing bytes are `ProofTruncated`, and only that.
struct Reader<'a> {
    bytes: &'a [u8],
    at: usize,
}

impl<'a> Reader<'a> {
    fn take(&mut self, n: usize) -> Result<&'a [u8], Refusal> {
        let bytes: &'a [u8] = self.bytes;
        match self.at.checked_add(n) {
            Some(end) if end <= bytes.len() => {
                let out = &bytes[self.at..end];
                self.at = end;
                Ok(out)
            }
            _ => Err(Refusal::ProofTruncated),
        }
    }

    fn u8(&mut self) -> Result<u8, Refusal> {
        Ok(self.take(1)?[0])
    }

    fn array<const N: usize>(&mut self) -> Result<[u8; N], Refusal> {
        let mut out = [0u8; N];
        out.copy_from_slice(self.take(N)?);
        Ok(out)
    }

    /// A length: 4 little-endian bytes.
    fn length(&mut self) -> Result<usize, Refusal> {
        Ok(u32::from_le_bytes(self.array()?) as usize)
    }
}

/// Reads a proof's borsh bytes: the structure, every size limit, a registering proof's key in its one byte form, and
/// the signature's form as far as the proof alone says it. Each length is checked against its bound as soon as it is
/// read, before the field's bytes, so an out-of-bound length is that field's refusal and never "truncated".
/// `reserved` is returned as sent (`verify` refuses one that is not all zero).
pub fn decode_bytes(bytes: &[u8]) -> Result<Proof, Refusal> {
    let mut r = Reader { bytes, at: 0 };
    if r.u8()? != PROOF_VERSION {
        return Err(Refusal::ProofVersion);
    }
    let form = r.u8()?;
    if form != FORM_REGISTERING && form != FORM_ORDINARY {
        return Err(Refusal::ProofForm);
    }

    let mut key: Option<PasskeyKey> = None;
    if form == FORM_REGISTERING {
        let alg = r.u8()?;
        let bytes = match alg {
            ALG_ES256 => r.take(ES256_KEY_BYTES)?.to_vec(),
            ALG_RS256 => {
                // The key's own two length prefixes are fixed in this version.
                let n_length = r.take(4)?;
                if n_length != u32le(RS256_MODULUS_BYTES) {
                    return Err(Refusal::RsaModulusSize);
                }
                let n = r.take(RS256_MODULUS_BYTES)?;
                let e_length = r.take(4)?;
                if e_length != u32le(RS256_EXPONENT.len()) {
                    return Err(Refusal::RsaExponent);
                }
                let e = r.take(RS256_EXPONENT.len())?;
                [n_length, n, e_length, e].concat()
            }
            _ => return Err(Refusal::ProofAlg),
        };
        // Checked as soon as it is read, before `cred`.
        key = Some(PasskeyKey::checked(alg, &bytes)?);
    }

    let cred: [u8; 32] = r.array()?;
    let key_id: Option<[u8; 32]> = if form == FORM_ORDINARY { Some(r.array()?) } else { None };
    let reserved: [u8; 32] = r.array()?;

    let aud_length = r.length()?;
    if !(1..=MAX_AUD_BYTES).contains(&aud_length) {
        return Err(Refusal::AudInvalid);
    }
    // Strict UTF-8; a byte-order mark is an ordinary character and kept, so the challenge is rebuilt from exactly
    // the bytes that were sent.
    let Ok(aud) = String::from_utf8(r.take(aud_length)?.to_vec()) else {
        return Err(Refusal::AudInvalid);
    };

    let expires_at_ms = u64::from_le_bytes(r.array()?);
    let nonce: [u8; 32] = r.array()?;

    let auth_length = r.length()?;
    if !(AUTH_DATA_MIN_BYTES..=AUTH_DATA_MAX_BYTES).contains(&auth_length) {
        return Err(Refusal::AuthDataSize);
    }
    let auth_data = r.take(auth_length)?.to_vec();
    let client_length = r.length()?;
    if client_length > CLIENT_DATA_MAX_BYTES {
        return Err(Refusal::ClientDataSize);
    }
    let client_data = r.take(client_length)?.to_vec();
    let sig_length = r.length()?;
    if sig_length != ES256_SIG_BYTES && sig_length != RS256_SIG_BYTES {
        return Err(Refusal::SigSize);
    }
    let sig = r.take(sig_length)?.to_vec();
    if r.at != bytes.len() {
        return Err(Refusal::ProofTrailing);
    }

    // The signature's form. With the algorithm known (a registering proof) it is that algorithm's; without it (an
    // ordinary proof, whose algorithm is the record's) it is one of the two, and a 64-byte one is held to ES256's
    // rules, since only an ES256 record can accept it.
    let sig_problem = match key.as_ref().map(|k| k.alg) {
        Some(ALG_RS256) => (sig.len() != RS256_SIG_BYTES).then_some(Refusal::SigSize),
        Some(_) => es256_sig_problem(&sig),
        None if sig.len() == RS256_SIG_BYTES => None,
        None => es256_sig_problem(&sig),
    };
    if let Some(problem) = sig_problem {
        return Err(problem);
    }

    let form = match (key, key_id) {
        (Some(key), _) => Form::Registering { key, cred },
        (None, Some(key_id)) => Form::Ordinary { cred, key_id },
        // An ordinary proof always read its key_id above.
        (None, None) => return Err(Refusal::ProofForm),
    };
    Ok(Proof { form, reserved, aud, expires_at_ms, nonce, auth_data, client_data, sig })
}

/// Reads a proof's text (`passkey:` ‖ base64url).
pub fn decode(text: &str) -> Result<Proof, Refusal> {
    decode_bytes(&proof_bytes(text)?)
}

// ===================================================================================================================
// The signature's form (check 2) and the signature (check 7)
// ===================================================================================================================

/// Why `sig` is not the one byte form of an ES256 signature, or `None` when it is: exactly 64 bytes `r ‖ s`, each
/// between 1 and the order minus 1, and `s` at most `(n − 1) / 2`. The host function accepts both twins of a
/// signature on purpose; the contract is narrower, so one signature has one byte form. Checked before the host call.
pub fn es256_sig_problem(sig: &[u8]) -> Option<Refusal> {
    if sig.len() != ES256_SIG_BYTES {
        return Some(Refusal::SigSize);
    }
    let (r, s) = sig.split_at(32);
    // 32 big-endian bytes each: the byte order is the numeric order.
    let in_range = |v: &[u8]| v.iter().any(|b| *b != 0) && v < &P256_N[..];
    if !in_range(r) || !in_range(s) {
        return Some(Refusal::SigRange);
    }
    if s > &P256_HALF_N[..] {
        return Some(Refusal::SigHighS);
    }
    None
}

/// What the passkey signs: `authenticatorData ‖ SHA-256(clientDataJSON)`.
fn signed_message(auth_data: &[u8], client_data: &[u8]) -> Vec<u8> {
    let mut message = Vec::with_capacity(auth_data.len() + 32);
    message.extend_from_slice(auth_data);
    message.extend_from_slice(&env::sha256_array(client_data));
    message
}

/// Whether `sig` is `key`'s ES256 signature over `message`: the signature in its one byte form, then the host's
/// `p256_verify` with the SHA-256 of `message` (the host function does not hash; always exactly 32 bytes). `key` is
/// passed as it is: the caller has checked its form (a registering proof) or read it from the record.
pub fn es256_verify(key: &[u8], message: &[u8], sig: &[u8]) -> bool {
    if es256_sig_problem(sig).is_some() {
        return false;
    }
    let (Ok(sig), Ok(key)) = (<&[u8; ES256_SIG_BYTES]>::try_from(sig), <&[u8; ES256_KEY_BYTES]>::try_from(key)) else {
        return false;
    };
    env::p256_verify(sig, &env::sha256_array(message), key)
}

/// Whether `sig` is `key`'s RS256 signature over `message`, `key` in the identity rule's 267-byte form:
/// `oidc::verify_rs256`, which requires the signature below the modulus and rebuilds the one padded block, so an RSA
/// signature has one valid form.
pub fn rs256_verify(key: &[u8], message: &[u8], sig: &[u8]) -> bool {
    if key.len() != RS256_KEY_BYTES || sig.len() != RS256_SIG_BYTES {
        return false;
    }
    let e_at = 4 + RS256_MODULUS_BYTES;
    verify_rs256(message, sig, &key[4..e_at], &key[e_at + 4..])
}

// ===================================================================================================================
// The challenge (check 4)
// ===================================================================================================================

/// `borsh(aud) ‖ expires_at_ms u64le ‖ nonce ‖ reserved`.
fn claim_bytes(out: &mut Vec<u8>, proof: &Proof) {
    out.extend_from_slice(&u32le(proof.aud.len()));
    out.extend_from_slice(proof.aud.as_bytes());
    out.extend_from_slice(&proof.expires_at_ms.to_le_bytes());
    out.extend_from_slice(&proof.nonce);
    out.extend_from_slice(&proof.reserved);
}

/// The preimage of the challenge the proof's passkey must have signed, by the proof's form:
///
/// ```text
/// ordinary     "hana-id/passkey/v1"          ‖ borsh(aud) ‖ expires_at_ms u64le ‖ nonce ‖ reserved
/// registering  "hana-id/passkey-register/v1" ‖ borsh(aud) ‖ expires_at_ms u64le ‖ nonce ‖ reserved ‖ cred ‖ alg ‖ key
/// ```
///
/// Not an address input: it can change by upgrade without moving an address.
pub fn challenge_preimage(proof: &Proof) -> Vec<u8> {
    let mut out = Vec::with_capacity(512);
    match &proof.form {
        Form::Ordinary { .. } => {
            out.extend_from_slice(CHALLENGE_DOMAIN);
            claim_bytes(&mut out, proof);
        }
        Form::Registering { key, cred } => {
            out.extend_from_slice(REGISTER_DOMAIN);
            claim_bytes(&mut out, proof);
            out.extend_from_slice(cred);
            out.push(key.alg);
            out.extend_from_slice(&key.key);
        }
    }
    out
}

/// The expected challenge: SHA-256 of `challenge_preimage`, 32 bytes.
pub fn challenge(proof: &Proof) -> [u8; 32] {
    env::sha256_array(challenge_preimage(proof))
}

// ===================================================================================================================
// The browser's statement, clientDataJSON (check 5)
// ===================================================================================================================
//
// The grammar that is accepted (`packages/core/src/passkey/client-data.ts` reads the same bytes by the same rules,
// and the shared vectors hold a case for each):
//
// - The bytes are valid UTF-8 and do not start with a byte-order mark (EF BB BF).
// - They are one RFC 8259 JSON value, an object, with only JSON's own whitespace (space, tab, LF, CR) around tokens
//   and nothing after it.
// - Numbers follow the JSON grammar exactly; their size is not limited (none is read, none is converted).
// - Every string, a key or a value at any depth, has only the JSON escapes and decodes to well-formed Unicode: a
//   `\uD800`–`\uDBFF` escape must be followed at once by a `\uDC00`–`\uDFFF` escape, and the second never stands
//   alone.
// - Arrays and objects nest at most CLIENT_DATA_MAX_DEPTH levels, the outer object counted as the first.
// - Keys are compared after their escapes are decoded. Of the five known keys of the outer object (`type`,
//   `challenge`, `origin`, `crossOrigin`, `topOrigin`) each appears at most once. Any other key, in any order and any
//   number of times, is accepted and its value only checked against the grammar.
//
// Then, in this order: `type` is the string "webauthn.get"; `challenge` is the expected string; `origin` is a string
// on the allowed list; `crossOrigin` is absent or the literal `false`; `topOrigin` is absent. A known field present
// with a value of the wrong kind, `null` included, is refused. Strings are compared by value (after escapes), not by
// their spelling in the JSON.

/// A known field that must be a string: absent, a string (its value), or present with a value of another kind.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum StringField {
    Absent,
    Str(String),
    Other,
}

/// `crossOrigin`: absent, the literal `false`, or anything else.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CrossOrigin {
    Absent,
    False,
    Other,
}

/// The five known fields of the browser's statement, as read.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ClientData {
    pub type_: StringField,
    pub challenge: StringField,
    pub origin: StringField,
    pub cross_origin: CrossOrigin,
    pub top_origin_present: bool,
}

/// The text is not in the grammar.
struct Malformed;

struct Json<'a> {
    text: &'a [u8],
    at: usize,
}

impl Json<'_> {
    fn peek(&self) -> Option<u8> {
        self.text.get(self.at).copied()
    }

    fn peek_at(&self, at: usize) -> Option<u8> {
        self.text.get(at).copied()
    }

    /// JSON's own whitespace, nothing else (no form feed, no no-break space, no byte-order mark).
    fn ws(&mut self) {
        while matches!(self.peek(), Some(b' ' | b'\t' | b'\n' | b'\r')) {
            self.at += 1;
        }
    }

    /// Four hexadecimal digits at `at`, as a UTF-16 code unit.
    fn hex4(&mut self) -> Result<u32, Malformed> {
        let mut unit = 0u32;
        for _ in 0..4 {
            let digit = match self.peek() {
                Some(c @ b'0'..=b'9') => c - b'0',
                Some(c @ b'a'..=b'f') => c - b'a' + 10,
                Some(c @ b'A'..=b'F') => c - b'A' + 10,
                _ => return Err(Malformed),
            };
            unit = (unit << 4) | u32::from(digit);
            self.at += 1;
        }
        Ok(unit)
    }

    /// A string at `at` (its opening quote): the decoded value.
    fn string(&mut self) -> Result<String, Malformed> {
        self.at += 1;
        let mut out: Vec<u8> = Vec::new();
        loop {
            let Some(c) = self.peek() else {
                return Err(Malformed);
            };
            self.at += 1;
            match c {
                b'"' => break,
                // A raw control character. (Bytes of 0x80 and above are parts of UTF-8 characters: kept as they are.)
                0x00..=0x1f => return Err(Malformed),
                b'\\' => {
                    let Some(e) = self.peek() else {
                        return Err(Malformed);
                    };
                    self.at += 1;
                    match e {
                        b'"' | b'\\' | b'/' => out.push(e),
                        b'b' => out.push(0x08),
                        b'f' => out.push(0x0c),
                        b'n' => out.push(b'\n'),
                        b'r' => out.push(b'\r'),
                        b't' => out.push(b'\t'),
                        b'u' => {
                            let unit = self.hex4()?;
                            let scalar = match unit {
                                // The first half of a pair: the second must follow at once, as an escape.
                                0xd800..=0xdbff => {
                                    if self.peek() != Some(b'\\') || self.peek_at(self.at + 1) != Some(b'u') {
                                        return Err(Malformed);
                                    }
                                    self.at += 2;
                                    let low = self.hex4()?;
                                    if !(0xdc00..=0xdfff).contains(&low) {
                                        return Err(Malformed);
                                    }
                                    0x10000 + ((unit - 0xd800) << 10) + (low - 0xdc00)
                                }
                                // The second half of a pair, standing alone.
                                0xdc00..=0xdfff => return Err(Malformed),
                                other => other,
                            };
                            let Some(ch) = char::from_u32(scalar) else {
                                return Err(Malformed);
                            };
                            let mut buffer = [0u8; 4];
                            out.extend_from_slice(ch.encode_utf8(&mut buffer).as_bytes());
                        }
                        _ => return Err(Malformed),
                    }
                }
                other => out.push(other),
            }
        }
        // The text is UTF-8 and only whole characters were copied or written, so this never fails.
        String::from_utf8(out).map_err(|_| Malformed)
    }

    fn literal(&mut self, word: &[u8]) -> Result<(), Malformed> {
        if !self.text[self.at..].starts_with(word) {
            return Err(Malformed);
        }
        self.at += word.len();
        Ok(())
    }

    fn digits(&mut self) {
        while matches!(self.peek(), Some(b'0'..=b'9')) {
            self.at += 1;
        }
    }

    /// A number at `at`, scanned and never converted: `-? (0 | [1-9][0-9]*) (\. [0-9]+)? ([eE] [+-]? [0-9]+)?`. It
    /// ends where the grammar stops matching, so "1." is the number 1 followed by a point the caller refuses.
    fn number(&mut self) -> Result<(), Malformed> {
        if self.peek() == Some(b'-') {
            self.at += 1;
        }
        match self.peek() {
            Some(b'0') => self.at += 1,
            Some(b'1'..=b'9') => self.digits(),
            _ => return Err(Malformed),
        }
        if self.peek() == Some(b'.') && matches!(self.peek_at(self.at + 1), Some(b'0'..=b'9')) {
            self.at += 1;
            self.digits();
        }
        if matches!(self.peek(), Some(b'e' | b'E')) {
            let mut digits_at = self.at + 1;
            if matches!(self.peek_at(digits_at), Some(b'+' | b'-')) {
                digits_at += 1;
            }
            if matches!(self.peek_at(digits_at), Some(b'0'..=b'9')) {
                self.at = digits_at;
                self.digits();
            }
        }
        Ok(())
    }

    /// Any JSON value at `at`, checked against the grammar and not kept. `depth`: the level a container here would
    /// be. The recursion is at most CLIENT_DATA_MAX_DEPTH deep.
    fn skip(&mut self, depth: usize) -> Result<(), Malformed> {
        match self.peek() {
            Some(b'"') => self.string().map(|_| ()),
            Some(open @ (b'{' | b'[')) => {
                if depth > CLIENT_DATA_MAX_DEPTH {
                    return Err(Malformed);
                }
                let close = if open == b'{' { b'}' } else { b']' };
                self.at += 1;
                self.ws();
                if self.peek() == Some(close) {
                    self.at += 1;
                    return Ok(());
                }
                loop {
                    if open == b'{' {
                        if self.peek() != Some(b'"') {
                            return Err(Malformed);
                        }
                        self.string()?;
                        self.ws();
                        if self.peek() != Some(b':') {
                            return Err(Malformed);
                        }
                        self.at += 1;
                        self.ws();
                    }
                    self.skip(depth + 1)?;
                    self.ws();
                    match self.peek() {
                        Some(b',') => {
                            self.at += 1;
                            self.ws();
                        }
                        Some(c) if c == close => {
                            self.at += 1;
                            return Ok(());
                        }
                        _ => return Err(Malformed),
                    }
                }
            }
            Some(b't') => self.literal(b"true"),
            Some(b'f') => self.literal(b"false"),
            Some(b'n') => self.literal(b"null"),
            _ => self.number(),
        }
    }

    /// The outer object.
    fn document(&mut self) -> Result<ClientData, Malformed> {
        let mut out =
            ClientData { type_: StringField::Absent, challenge: StringField::Absent, origin: StringField::Absent, cross_origin: CrossOrigin::Absent, top_origin_present: false };
        // Which of the five known keys were met, in the order of the fields above.
        let mut seen = [false; 5];

        self.ws();
        if self.peek() != Some(b'{') {
            return Err(Malformed);
        }
        self.at += 1;
        self.ws();
        if self.peek() == Some(b'}') {
            self.at += 1;
        } else {
            loop {
                if self.peek() != Some(b'"') {
                    return Err(Malformed);
                }
                let key = self.string()?;
                let known = match key.as_str() {
                    "type" => Some(0),
                    "challenge" => Some(1),
                    "origin" => Some(2),
                    "crossOrigin" => Some(3),
                    "topOrigin" => Some(4),
                    _ => None,
                };
                if let Some(k) = known {
                    // A repeated known field: which one a reader takes is a parser's habit, so neither is taken.
                    if seen[k] {
                        return Err(Malformed);
                    }
                    seen[k] = true;
                }
                self.ws();
                if self.peek() != Some(b':') {
                    return Err(Malformed);
                }
                self.at += 1;
                self.ws();
                let start = self.at;
                match known {
                    Some(k @ 0..=2) => {
                        let field = if self.peek() == Some(b'"') {
                            StringField::Str(self.string()?)
                        } else {
                            self.skip(2)?;
                            StringField::Other
                        };
                        match k {
                            0 => out.type_ = field,
                            1 => out.challenge = field,
                            _ => out.origin = field,
                        }
                    }
                    Some(3) => {
                        self.skip(2)?;
                        out.cross_origin = if &self.text[start..self.at] == b"false" { CrossOrigin::False } else { CrossOrigin::Other };
                    }
                    Some(_) => {
                        self.skip(2)?;
                        out.top_origin_present = true;
                    }
                    None => self.skip(2)?,
                }
                self.ws();
                match self.peek() {
                    Some(b',') => {
                        self.at += 1;
                        self.ws();
                    }
                    Some(b'}') => {
                        self.at += 1;
                        break;
                    }
                    _ => return Err(Malformed),
                }
            }
        }
        self.ws();
        if self.at != self.text.len() {
            return Err(Malformed);
        }
        Ok(out)
    }
}

/// Reads `clientDataJSON` by the grammar above.
pub fn parse_client_data(bytes: &[u8]) -> Result<ClientData, Refusal> {
    // Refused for its size before anything is read.
    if bytes.len() > CLIENT_DATA_MAX_BYTES {
        return Err(Refusal::ClientDataSize);
    }
    if bytes.starts_with(&[0xef, 0xbb, 0xbf]) {
        return Err(Refusal::ClientDataUtf8);
    }
    // Strict: no overlong form, no surrogate written as UTF-8, nothing cut short.
    if std::str::from_utf8(bytes).is_err() {
        return Err(Refusal::ClientDataUtf8);
    }
    Json { text: bytes, at: 0 }.document().map_err(|_| Refusal::ClientDataJson)
}

/// Check 5: the browser's statement is a sign-in (`webauthn.get`) for `challenge` (base64url without padding), from
/// one of the addresses of `origins` (pairs `(rp_id, origin)`), made in a top-level window. Answers the address it
/// names.
pub fn check_client_data(bytes: &[u8], challenge: &str, origins: &[(String, String)]) -> Result<String, Refusal> {
    let data = parse_client_data(bytes)?;
    if data.type_ != StringField::Str(CLIENT_DATA_TYPE_GET.to_string()) {
        return Err(Refusal::ClientDataType);
    }
    if data.challenge != StringField::Str(challenge.to_string()) {
        return Err(Refusal::ClientDataChallenge);
    }
    let origin = match data.origin {
        StringField::Str(origin) if origins.iter().any(|(_, allowed)| *allowed == origin) => origin,
        _ => return Err(Refusal::ClientDataOrigin),
    };
    if data.cross_origin == CrossOrigin::Other {
        return Err(Refusal::ClientDataCrossOrigin);
    }
    if data.top_origin_present {
        return Err(Refusal::ClientDataTopOrigin);
    }
    Ok(origin)
}

// ===================================================================================================================
// The authenticator's statement, authenticatorData (check 6)
// ===================================================================================================================

/// What the authenticator's statement says, once checked.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AuthData {
    /// The passkey domain whose hash it carries.
    pub rp_id: String,
    pub backup_eligible: bool,
    pub backed_up: bool,
}

/// Check 6: bytes 0–31 (`rpIdHash`) are SHA-256 of a passkey domain that `origins` pairs with `origin` (the address
/// the browser's statement named); in byte 32, "user present" and "user verified" are both set, and "backed up" only
/// with "can be backed up". Bits 0x02, 0x20, 0x40 and 0x80 are not read. Bytes 33–36 (the sign counter: synced
/// passkeys report 0) and everything from byte 37 on are not read: they are covered by the signature.
pub fn check_auth_data(auth_data: &[u8], origin: &str, origins: &[(String, String)]) -> Result<AuthData, Refusal> {
    if !(AUTH_DATA_MIN_BYTES..=AUTH_DATA_MAX_BYTES).contains(&auth_data.len()) {
        return Err(Refusal::AuthDataSize);
    }
    let rp_id_hash = &auth_data[..32];
    let Some((rp_id, _)) = origins.iter().find(|(rp_id, allowed)| allowed == origin && env::sha256_array(rp_id.as_bytes())[..] == *rp_id_hash) else {
        return Err(Refusal::RpIdHash);
    };
    let flags = auth_data[32];
    if flags & FLAG_UP == 0 {
        return Err(Refusal::UserNotPresent);
    }
    if flags & FLAG_UV == 0 {
        return Err(Refusal::UserNotVerified);
    }
    let backup_eligible = flags & FLAG_BE != 0;
    let backed_up = flags & FLAG_BS != 0;
    if backed_up && !backup_eligible {
        return Err(Refusal::BackupFlags);
    }
    Ok(AuthData { rp_id: rp_id.clone(), backup_eligible, backed_up })
}

// ===================================================================================================================
// The whole check
// ===================================================================================================================

/// What a passkey proof proves. `(PROVIDER, aud, sub, nonce_text())` are the four fields of a verified token, so
/// every later check (the nonce against the session or link preimage, the registry, the path) runs as for a token.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Verified {
    /// Whether the proof was a registering one: the only kind whose key the caller may record.
    pub registering: bool,
    pub aud: String,
    /// 64 lowercase hexadecimal characters, computed from the key the signature verified under. Never a caller's.
    pub sub: String,
    /// The 32 nonce bytes: SHA-256 of the purpose's preimage.
    pub nonce: [u8; 32],
    pub expires_at_ms: u64,
    /// The key the signature verified under, in the identity rule's form.
    pub key: PasskeyKey,
    /// The key's fingerprint (its hex is `sub`).
    pub key_id: [u8; 32],
    /// SHA-256 of the credential id, AS THE PROOF NAMED IT: never evidence of which passkey signed.
    ///
    /// - Ordinary proof: chosen by whoever wrote the proof and covered by no signature. It only names the record the
    ///   reader is asked for, and a key verifies under every `cred` it has a record under. It must never drive a
    ///   decision: the identity is `key_id` / `sub` and nothing else.
    /// - Registering proof: covered by the signature (it is in the challenge), so it is the value the key's holder
    ///   chose to be recorded under. It is never checked against the authenticator's real credential id (nothing
    ///   the contract is given carries one), so it says no more than "this key's holder named it".
    pub cred: [u8; 32],
    /// The passkey domain and the web address the two statements named.
    pub rp_id: String,
    pub origin: String,
    /// The authenticator's backup flags (the contract stores neither).
    pub backup_eligible: bool,
    pub backed_up: bool,
}

impl Verified {
    /// base64url(nonce) without padding: byte for byte what a token's `nonce` claim would be.
    pub fn nonce_text(&self) -> String {
        URL_SAFE_NO_PAD.encode(self.nonce)
    }
}

/// Verifies a passkey proof (checks 1 to 8 of the module's header).
///
/// - `now_ms`: the block time.
/// - `origins`: the pairs `(rp_id, origin)` in force.
/// - `record`: the on-chain record under `(cred, key_id)`, or `None` when there is none. Asked at most once, and only
///   for an ordinary proof.
///
/// Never panics on any input. Writes nothing and reads no state.
pub fn verify(text: &str, now_ms: u64, origins: &[(String, String)], record: impl FnOnce(&[u8; 32], &[u8; 32]) -> Option<PasskeyKey>) -> Result<Verified, Refusal> {
    // 1: the one byte form (and, for a registering proof, its key's form and its signature's: check 2).
    let proof = decode(text)?;

    // 2: the key. A registering proof's is its own. An ordinary proof's is the record's, and the record must be the
    // key the proof named.
    let (key, cred, registering) = match &proof.form {
        Form::Registering { key, cred } => (key.clone(), *cred, true),
        Form::Ordinary { cred, key_id } => {
            let Some(key) = record(cred, key_id) else {
                return Err(Refusal::NoRecord);
            };
            if key.id() != *key_id || !record_key_in_form(&key) {
                return Err(Refusal::RecordMismatch);
            }
            (key, *cred, false)
        }
    };
    // The signature's form for that key's algorithm, before any host call.
    let sig_problem = match key.alg {
        ALG_ES256 => es256_sig_problem(&proof.sig),
        ALG_RS256 => (proof.sig.len() != RS256_SIG_BYTES).then_some(Refusal::SigSize),
        _ => Some(Refusal::RecordMismatch),
    };
    if let Some(problem) = sig_problem {
        return Err(problem);
    }

    // 3: claims. (`aud` was checked as the proof was read.)
    if now_ms >= proof.expires_at_ms {
        return Err(Refusal::Expired);
    }
    if proof.expires_at_ms > now_ms.saturating_add(MAX_AHEAD_MS) {
        return Err(Refusal::ExpiresTooFar);
    }
    if proof.reserved != [0u8; 32] {
        return Err(Refusal::ReservedNotZero);
    }

    // 4: the expected challenge, by the proof's form, as browsers write it.
    let expected = URL_SAFE_NO_PAD.encode(challenge(&proof));

    // 5: the browser's statement.
    let origin = check_client_data(&proof.client_data, &expected, origins)?;

    // 6: the authenticator's statement, for a passkey domain paired with that address.
    let auth = check_auth_data(&proof.auth_data, &origin, origins)?;

    // 7: the signature.
    let message = signed_message(&proof.auth_data, &proof.client_data);
    let valid = match key.alg {
        ALG_ES256 => es256_verify(&key.key, &message, &proof.sig),
        _ => rs256_verify(&key.key, &message, &proof.sig),
    };
    if !valid {
        return Err(Refusal::SignatureInvalid);
    }

    // 8: the identity, from the key the signature verified under.
    let key_id = key.id();
    Ok(Verified {
        registering,
        aud: proof.aud,
        sub: hex(&key_id),
        nonce: proof.nonce,
        expires_at_ms: proof.expires_at_ms,
        key,
        key_id,
        cred,
        rp_id: auth.rp_id,
        origin,
        backup_eligible: auth.backup_eligible,
        backed_up: auth.backed_up,
    })
}
