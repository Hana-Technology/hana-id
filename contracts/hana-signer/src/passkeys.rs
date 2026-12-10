//! Passkeys in the contract's state (`docs/passkey-spec.md`, piece 3 of its build plan; layout v6, D998): where a
//! passkey proof enters, the on-chain record of each passkey's public key, and the owner's list of passkey domains
//! and web addresses. The proof's own checks are `webauthn.rs`, a pure module; everything that module cannot see is
//! here and in the methods that accept a proof (`sessions.rs`).
//!
//! - **The funnel.** `verify_session_proof` is the one place a text is read as a passkey proof: only a text that
//!   starts `passkey:` is, and such a text is never read as a token (`issuers.rs` `verify_token` refuses it: `A
//!   passkey proof is not accepted here`). It is called only where a session is opened. Every other method that takes
//!   a token (the link methods, a login's `link_jwt`, scope registration and client proofs, owner actions) calls
//!   `verify_token` and so refuses a passkey proof.
//! - **What the verifier is handed** (it trusts all three): the block time in milliseconds, never a caller's value;
//!   the pairs `(rp_id, origin)` in force, in that order, from owner-set state; and this contract's own `passkeys`
//!   map as the record reader. A refusal panics with exactly `Refusal::message`. Not while paused.
//! - **The record.** `passkeys[(cred, key_id)] = {alg, key}`, written only from a result whose `registering` is true,
//!   under the `cred` and `key_id` of that result, only if nothing is there, and never changed or deleted by any
//!   method. A record's place is worked out from its key (`key_id` is the key's fingerprint), so nobody's record can
//!   stand in another's way. An RSA key's `key_id` is also appended to a list under its `cred`
//!   (`rsa_passkey_counts`, `rsa_passkey_list`: one entry per storage record, so appending never reads the list).
//! - **The identity.** Provider `passkey`, `sub` = the hex of the fingerprint of the key the signature verified
//!   under, so the wallet path is `{scope_id}#passkey#{sub}#{key_index}`. No token of any issuer can carry that
//!   provider: `set_issuer("passkey")` is refused, `verify_token` refuses a token whose issuer is named so, and
//!   `migrate` refuses a state that holds one. ADDRESS IMPACT: none for existing wallets (`docs/decisions.md` D1001).
//! - **The address list.** At most `MAX_PASSKEY_ORIGINS` pairs, set by the owner. A pair that is new waits
//!   `governance_delay_ms` (it widens who can ask passkeys to sign); a pair dropped stops working at once. The pairs
//!   waiting are ADDITIONS to the list in force, never a replacement of it.

use near_sdk::serde_json::json;
use near_sdk::{env, near};

use crate::issuers::VerifiedToken;
use crate::webauthn::{self, PasskeyKey, Verified};
use crate::{events, HanaSigner, HanaSignerExt};

/// Pairs `(rp_id, origin)` in the list, in force and waiting together, at most.
pub const MAX_PASSKEY_ORIGINS: usize = 4;
/// The longest domain name (RFC 1035).
const MAX_HOST_BYTES: usize = 253;
/// The only audience a passkey exit client may have: Passport Home's (`docs/passkey-spec.md` "Passport Home").
pub const PASSKEY_EXIT_AUD: &str = "hana-home";
/// The most entries one `get_rsa_passkeys` call returns.
pub const MAX_RSA_PASSKEYS_PAGE: u32 = 100;
/// Bytes of one `opened` mark as the chain counts storage: 40 per record, the key (1-byte prefix ‖ 32-byte identity
/// key) and an empty value. A passkey proof's caller is charged it where the wallet's mark is not there yet.
pub const OPENED_RECORD_BYTES: u64 = 40 + 1 + 32;

/// A passkey's public key as recorded: `alg` and `key` are the identity rule's (`webauthn::PasskeyKey`).
#[near(serializers = [borsh])]
#[derive(Clone, Debug, PartialEq)]
pub struct PasskeyRecord {
    pub alg: u8,
    pub key: Vec<u8>,
}

/// A pair added by `set_passkey_origins`, in force from `effective_at_ms`.
#[near(serializers = [borsh, json])]
#[derive(Clone, Debug, PartialEq)]
pub struct PendingPasskeyOrigin {
    pub rp_id: String,
    pub origin: String,
    pub effective_at_ms: u64,
}

impl PendingPasskeyOrigin {
    fn pair(&self) -> (String, String) {
        (self.rp_id.clone(), self.origin.clone())
    }
}

/// `get_passkey_config`.
#[near(serializers = [json])]
#[derive(Debug, PartialEq)]
pub struct PasskeyConfigView {
    /// Pairs `[rp_id, origin]` in force now (matured additions included).
    pub origins: Vec<(String, String)>,
    /// Additions not yet in force. Each is added to `origins` at its `effective_at_ms`; none replaces anything.
    pub pending_origins: Vec<PendingPasskeyOrigin>,
}

/// `get_passkey`.
#[near(serializers = [json])]
#[derive(Debug, PartialEq)]
pub struct PasskeyView {
    /// 1 (ES256) or 2 (RS256).
    pub alg: u8,
    /// The key in the identity rule's byte form, lowercase hex.
    pub key: String,
}

/// A domain name in the one spelling a browser reports: lowercase ASCII letters, digits and hyphens in labels of 1
/// to 63 bytes separated by single dots, no label starting or ending with a hyphen, at most 253 bytes, and a last
/// label that is not all digits (so no IPv4 address).
fn valid_host(host: &str) -> bool {
    if host.is_empty() || host.len() > MAX_HOST_BYTES {
        return false;
    }
    let mut last_all_digits = false;
    for label in host.split('.') {
        let bytes = label.as_bytes();
        if bytes.is_empty() || bytes.len() > 63 || bytes[0] == b'-' || bytes[bytes.len() - 1] == b'-' {
            return false;
        }
        if !bytes.iter().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || *b == b'-') {
            return false;
        }
        last_all_digits = bytes.iter().all(u8::is_ascii_digit);
    }
    !last_all_digits
}

/// A port as a browser writes it in an origin: 1 to 65535 in decimal with no leading zero, and never the scheme's
/// own port (a browser leaves that out, so an address written with it could match no real one).
fn valid_port(port: &str, default_port: u32) -> bool {
    let bytes = port.as_bytes();
    if bytes.is_empty() || bytes.len() > 5 || bytes[0] == b'0' || !bytes.iter().all(u8::is_ascii_digit) {
        return false;
    }
    let value = bytes.iter().fold(0u32, |n, b| n * 10 + u32::from(b - b'0'));
    value <= 65535 && value != default_port
}

/// Why `(rp_id, origin)` is not a pair the list takes, or `None` when it is (`docs/passkey-spec.md` "Allowed passkey
/// domains and web addresses", "Shape rules in the contract"):
/// - `rp_id` is a domain name (`valid_host`) of two labels or more, or exactly `localhost`;
/// - `origin` is `https://` ‖ host, or `http://localhost`, then optionally `:` ‖ port, and nothing else: no path, no
///   trailing slash, no query, no user name. `http` only for the host `localhost` itself;
/// - the origin's host is `rp_id` itself or a name under it (`….` ‖ `rp_id`). So a "related origin" on another
///   domain can never be listed without an upgrade.
pub(crate) fn origin_shape_problem(rp_id: &str, origin: &str) -> Option<&'static str> {
    if !valid_host(rp_id) || (rp_id != "localhost" && !rp_id.contains('.')) {
        return Some("Invalid passkey domain");
    }
    let (rest, default_port, http) = match (origin.strip_prefix("https://"), origin.strip_prefix("http://")) {
        (Some(rest), _) => (rest, 443, false),
        (None, Some(rest)) => (rest, 80, true),
        (None, None) => return Some("A passkey address must be https, or http://localhost, with no path"),
    };
    let (host, port) = match rest.split_once(':') {
        Some((host, port)) => (host, Some(port)),
        None => (rest, None),
    };
    let port_ok = port.is_none_or(|port| valid_port(port, default_port));
    if !valid_host(host) || !port_ok || (http && host != "localhost") {
        return Some("A passkey address must be https, or http://localhost, with no path");
    }
    let under = host.len() > rp_id.len() && host.ends_with(rp_id) && host.as_bytes()[host.len() - rp_id.len() - 1] == b'.';
    if host != rp_id && !under {
        return Some("A passkey address must be on its passkey domain or a name under it");
    }
    None
}

fn parse_hash(text: &str) -> [u8; 32] {
    let bytes = text.as_bytes();
    let valid = bytes.len() == 64 && bytes.iter().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(b));
    assert!(valid, "cred and key_id are 64 lowercase hex characters");
    let mut out = [0u8; 32];
    for (i, byte) in out.iter_mut().enumerate() {
        let digit = |b: u8| if b.is_ascii_digit() { b - b'0' } else { b - b'a' + 10 };
        *byte = digit(bytes[2 * i]) << 4 | digit(bytes[2 * i + 1]);
    }
    out
}

#[near]
impl HanaSigner {
    /// Replaces the passkey domains and web addresses (≤ 4 pairs `[rp_id, origin]`). A pair dropped from the list (in
    /// force or still waiting) stops working at once: the passkey users of that address can't sign in until it is
    /// added back, an emergency stop for passkeys alone that can't steal anything. A pair that is new counts only
    /// after `governance_delay_ms` (the delay in force now): a new address for a passkey domain widens who can ask
    /// its passkeys to sign, close to an upgrade's power over passkey wallets. Pairs already waiting keep their
    /// `effective_at_ms`. Each pair must have the shape `origin_shape_problem` describes. Owner only; allowed while
    /// paused. Event `passkey_origins_set`.
    ///
    /// `expected` is the whole list as the caller read it from `get_passkey_config`: every pair in force and every
    /// pair waiting, sorted (by `rp_id`, then `origin`, as bytes). If the list on chain is not exactly that when
    /// this call runs, it is refused and changes nothing (`The passkey addresses changed since they were read`).
    /// An owner call can run long after it was written (a council proposal executes after its votes), and this
    /// method replaces the whole list: without the check, a pair another call added in between would be dropped
    /// with nobody having named it. Whether a pair is in force or still waiting is not part of the comparison, so
    /// a waiting pair coming into force in between refuses nothing.
    pub fn set_passkey_origins(&mut self, pairs: Vec<(String, String)>, expected: Vec<(String, String)>) {
        self.assert_owner();
        {
            let now = env::block_timestamp_ms();
            self.apply_matured_config(now);
            // The same as "expected == the list, sorted", without sorting on chain: as many pairs, each one in the
            // list, in strictly rising order (so none twice). The list itself holds no pair twice.
            let listed = |pair: &(String, String)| self.passkey_origins.contains(pair) || self.pending_passkey_origins.iter().any(|p| p.rp_id == pair.0 && p.origin == pair.1);
            let same = expected.len() == self.passkey_origins.len() + self.pending_passkey_origins.len() && expected.iter().all(listed) && expected.windows(2).all(|w| w[0] < w[1]);
            assert!(same, "The passkey addresses changed since they were read");
        }
        assert!(pairs.len() <= MAX_PASSKEY_ORIGINS, "Too many passkey addresses");
        for (i, pair) in pairs.iter().enumerate() {
            if let Some(problem) = origin_shape_problem(&pair.0, &pair.1) {
                env::panic_str(problem);
            }
            assert!(!pairs[..i].contains(pair), "Duplicate passkey address");
        }
        let now = env::block_timestamp_ms();
        self.apply_matured_config(now);
        let effective_at_ms = now.saturating_add(self.governance_delay_at(now));
        self.passkey_origins.retain(|p| pairs.contains(p));
        self.pending_passkey_origins.retain(|p| pairs.contains(&p.pair()));
        for pair in pairs {
            if !self.passkey_origins.contains(&pair) && !self.pending_passkey_origins.iter().any(|p| p.pair() == pair) {
                self.pending_passkey_origins.push(PendingPasskeyOrigin { rp_id: pair.0, origin: pair.1, effective_at_ms });
            }
        }
        // With a zero delay the additions are already in force.
        self.apply_matured_config(now);
        events::emit("passkey_origins_set", json!({ "origins": self.passkey_origins, "pending_origins": self.pending_passkey_origins }));
    }

    /// The passkey domains and web addresses: `origins` in force now, `pending_origins` waiting. A waiting pair is an
    /// addition: at its `effective_at_ms` it joins `origins`, and nothing leaves `origins` because of it.
    pub fn get_passkey_config(&self) -> PasskeyConfigView {
        let now = env::block_timestamp_ms();
        PasskeyConfigView {
            origins: self.passkey_origins_at(now),
            pending_origins: self.pending_passkey_origins.iter().filter(|p| now < p.effective_at_ms).cloned().collect(),
        }
    }

    /// The recorded public key of the passkey under `(cred, key_id)` (each 64 lowercase hex characters: SHA-256 of
    /// the credential id, and the key's fingerprint, whose hex is the passkey's `sub`), or `null` when there is none.
    pub fn get_passkey(&self, cred: String, key_id: String) -> Option<PasskeyView> {
        let place = (parse_hash(&cred), parse_hash(&key_id));
        self.passkeys.get(&place).map(|r| PasskeyView { alg: r.alg, key: crate::links::hex(&r.key) })
    }

    /// The `key_id`s (hex) of the RSA passkeys recorded under `cred`, oldest first, from index `from`, at most
    /// `limit` (≤ 100). A device that has an RSA passkey but not its key tests its signature against each
    /// (`docs/passkey-spec.md` "How the contract gets the public key"). Anyone holding an RSA key can add an entry
    /// under any `cred`; entries are never removed or reordered, so one recorded first stays first.
    pub fn get_rsa_passkeys(&self, cred: String, from: u32, limit: u32) -> Vec<String> {
        let cred = parse_hash(&cred);
        let count = self.rsa_passkey_counts.get(&cred).copied().unwrap_or(0);
        let end = count.min(from.saturating_add(limit.min(MAX_RSA_PASSKEYS_PAGE)));
        (from..end).filter_map(|i| self.rsa_passkey_list.get(&(cred, i))).map(|key_id| crate::links::hex(key_id)).collect()
    }
}

impl HanaSigner {
    /// The pairs `(rp_id, origin)` in force at `now`: the stored list, then the additions whose time has come, in
    /// the order they matured (ties in the order they were added). `fold_matured_passkey_origins` appends in the
    /// same order, so the result doesn't depend on whether or when anyone applied them.
    pub(crate) fn passkey_origins_at(&self, now: u64) -> Vec<(String, String)> {
        let mut matured: Vec<&PendingPasskeyOrigin> = self.pending_passkey_origins.iter().filter(|p| now >= p.effective_at_ms).collect();
        matured.sort_by_key(|p| p.effective_at_ms); // stable: ties keep insertion order
        let mut out = self.passkey_origins.clone();
        out.extend(matured.into_iter().map(PendingPasskeyOrigin::pair));
        out
    }

    /// Moves the additions matured at `now` to the end of the list in force (`apply_matured_config`). Changes
    /// nothing anyone can observe through views or checks.
    pub(crate) fn fold_matured_passkey_origins(&mut self, now: u64) {
        let (mut matured, rest): (Vec<_>, Vec<_>) = self.pending_passkey_origins.drain(..).partition(|p| now >= p.effective_at_ms);
        matured.sort_by_key(|p| p.effective_at_ms);
        self.pending_passkey_origins = rest;
        self.passkey_origins.extend(matured.iter().map(PendingPasskeyOrigin::pair));
    }

    /// Whether clients of `provider` can exist: it is an issuer, or it is `passkey` and a passkey domain is in force.
    pub(crate) fn provider_known(&self, provider: &str) -> bool {
        if provider == webauthn::PROVIDER {
            !self.passkey_origins_at(env::block_timestamp_ms()).is_empty()
        } else {
            self.has_issuer(provider)
        }
    }

    /// Checks 1 to 8 of a passkey proof (`webauthn::verify`), with what only the contract can supply: not paused, the
    /// block time, the pairs in force, and this contract's own records. Panics with exactly `Refusal::message` on a
    /// refusal. The caller checks the nonce and `aud`, as for a token: the challenge a passkey signs holds no signer
    /// account, scope or session key, so everything that ties a proof to this deployment, an app and a session comes
    /// from the nonce's preimage and the registry.
    fn verify_passkey(&self, text: &str) -> Verified {
        self.assert_not_paused();
        let now = env::block_timestamp_ms();
        let origins = self.passkey_origins_at(now);
        let record = |cred: &[u8; 32], key_id: &[u8; 32]| self.passkeys.get(&(*cred, *key_id)).map(|r| PasskeyKey { alg: r.alg, key: r.key.clone() });
        match webauthn::verify(text, now, &origins, record) {
            Ok(verified) => verified,
            Err(refusal) => env::panic_str(refusal.message()),
        }
    }

    /// A session's proof: a passkey proof (a text that starts `passkey:`) or a token. Called only where a session is
    /// opened. For a passkey the token's four fields are `("passkey", aud, sub, base64url(nonce))`, so every later
    /// check (the nonce against the session's preimage, the registry, `settle`, `path_identity`, the exit limits)
    /// runs as for a token; the second value is the verifier's whole result, for the record.
    pub(crate) fn verify_session_proof(&self, jwt: &str) -> (VerifiedToken, Option<Verified>) {
        if !webauthn::is_proof(jwt) {
            return (self.verify_token(jwt), None);
        }
        let verified = self.verify_passkey(jwt);
        let token = VerifiedToken { provider: webauthn::PROVIDER.to_string(), aud: verified.aud.clone(), sub: verified.sub.clone(), nonce: Some(verified.nonce_text()) };
        (token, Some(verified))
    }

    /// The proof of a sign-in acting on its account outside a session: a token, or an ORDINARY passkey proof, whose
    /// four fields are then `("passkey", aud, sub, base64url(nonce))` as in `verify_session_proof`. Called by
    /// `retire.rs` (`retire_root`, `cancel_retire_root`) and by `links.rs` for the account's proof of `link_identity`
    /// and the actor of `cancel_link` and `unlink_identity` (D1013): so a wallet whose root is a passkey can be given
    /// a backup, which a removal needs. The NEW identity of a link stays a token (`verify_token`).
    /// A registering proof is refused (`A registering proof is not accepted here`): a record is written only where a
    /// session is opened, and a passkey that acts on an account has had its record since it opened the wallet. The
    /// caller checks the nonce (a `link_*` preimage, whose domain string no session nonce shares, and which names
    /// the root and the epoch) and resolves `aud` through `session_scope`, never the exit list: a proof for
    /// `hana-home` is refused by every one of these methods.
    pub(crate) fn verify_account_proof(&self, jwt: &str) -> VerifiedToken {
        if !webauthn::is_proof(jwt) {
            return self.verify_token(jwt);
        }
        let verified = self.verify_passkey(jwt);
        assert!(!verified.registering, "A registering proof is not accepted here");
        VerifiedToken { provider: webauthn::PROVIDER.to_string(), aud: verified.aud.clone(), sub: verified.sub.clone(), nonce: Some(verified.nonce_text()) }
    }

    /// Check 9: records the key of a registering proof under `(cred, key_id)` if nothing is there, and an RSA key's
    /// `key_id` in the list under `cred`. An ordinary proof writes nothing; a record that exists is left exactly as
    /// it is (it is this same key: the place is worked out from the key). Returns the bytes of storage it added, for
    /// the caller to charge. Event `passkey_recorded` (the `cred` and the algorithm; never the `sub`).
    pub(crate) fn record_passkey(&mut self, verified: &Verified) -> u64 {
        if !verified.registering {
            return 0;
        }
        let place = (verified.cred, verified.key_id);
        if self.passkeys.contains_key(&place) {
            return 0;
        }
        let storage_before = env::storage_usage();
        self.passkeys.insert(place, PasskeyRecord { alg: verified.key.alg, key: verified.key.key.clone() });
        self.passkeys.flush();
        if verified.key.alg == webauthn::ALG_RS256 {
            let count = self.rsa_passkey_counts.get(&verified.cred).copied().unwrap_or(0);
            self.rsa_passkey_list.insert((verified.cred, count), verified.key_id);
            self.rsa_passkey_counts.insert(verified.cred, count + 1);
            self.rsa_passkey_list.flush();
            self.rsa_passkey_counts.flush();
        }
        events::emit("passkey_recorded", json!({ "cred": crate::links::hex(&verified.cred), "alg": verified.key.alg }));
        env::storage_usage().saturating_sub(storage_before)
    }
}
