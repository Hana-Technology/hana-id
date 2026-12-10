//! Wallet fingerprints (instant sign-in, option B: `docs/instant-signin-spec.md` "The fingerprint", "What authorises a
//! write", "Contract changes"; D982). A session on a wallet's path records, per chain, a 32-byte salted hash of the
//! wallet's address, so a later sign-in can check addresses read from the API against the chain before the key arrives.
//!
//! - **Not an address input.** An entry is computed by the vault from an address after the key exists; the contract
//!   never sees an address or a salt and can't look inside an entry. Nothing here touches a session's use count, a
//!   path, an account, `opened` or the MPC request: no path, key or address changes.
//! - **Written once.** Under `(the path's identity key, key_index, generation, derivation_version)` each chain has at
//!   most one entry, written by the first accepted write and never changed or deleted. A later write for that chain
//!   changes nothing: `"same"` for the same bytes, `"different"` (and `wallet_fingerprint_refused`) for others.
//! - **Who may write.** Any live session on the path that has been used at least once, by the session key's Ed25519
//!   signature over session_message(0, payload). The payload has its own prefix and carries this contract's account
//!   and the session's path (both supplied here, never by the caller), so a signature is good for one wallet in one
//!   deployment and can never be read as a CKD request, a create proof or a revoke. Counter 0 counts no use, and
//!   `derive_key` / `revoke_session` never accept it.
//! - **Fixed lists.** The generation is the contract's own constant (`FINGERPRINT_GENERATION`, a reset lever raised
//!   only by an upgrade); derivation versions only those in `FINGERPRINT_DERIVATION_VERSIONS`; chains only those in
//!   `FINGERPRINT_CHAINS`, 1 to 3 entries, in that list's order (a subset keeps it), since the order is signed. 0 is
//!   never a generation or a derivation version.
//!
//! Byte layouts (mirrored by `packages/core/src/wallet-fingerprint/`, pinned by
//! `packages/core/test/vectors/wallet-fingerprint-v1.json`):
//!
//! ```text
//! payload   = "hana-id-wallet-fp-v1:" ‖ borsh(signer) ‖ borsh(path) ‖ generation u32 LE ‖ derivation_version u32 LE
//!           ‖ count u32 LE ‖ count × ( borsh(chain) ‖ entry(32) )
//! message   = "hana-id-session-v1:" ‖ 0 as u64 LE ‖ sha256(payload)
//! ```

use near_sdk::serde_json::json;
use near_sdk::{env, near};

use crate::links::{hex, ik, IdentityKey};
use crate::sessions::{session_message_bytes, verify_session_signature, KEY_INDEX_LIMIT};
use crate::{events, valid_provider, valid_sub, HanaSigner, HanaSignerExt};

/// The generation this code writes and reads. Raised only by an upgrade; the old entries then stay and are ignored.
pub const FINGERPRINT_GENERATION: u32 = 1;
/// The chain names accepted, in the fixed order entries are signed, stored and shown. A new chain is a new name here,
/// by upgrade, appended.
pub const FINGERPRINT_CHAINS: [&str; 3] = ["stellar", "evm", "near"];
/// The derivation versions accepted (`DERIVATION_V1.version`). Never 0.
pub const FINGERPRINT_DERIVATION_VERSIONS: [u32; 1] = [1];
/// The write payload's prefix. Differs from every other payload a session key signs ("hana-id-ckd-v1:",
/// "hana-id-ckd-link-v1:", "hana-id-create-v1:", "revoke").
pub const WRITE_PREFIX: &[u8] = b"hana-id-wallet-fp-v1:";
/// The session-message counter of a write: it counts no use.
pub const WRITE_COUNTER: u64 = 0;

/// The map's key: the path's identity key, key_index, generation, derivation_version.
pub type FingerprintKey = (IdentityKey, u32, u32, u32);

/// One chain's entry, as a write carries it and the view answers it. `entry` is a JSON array of 32 numbers.
#[near(serializers = [json])]
#[derive(Clone, Debug, PartialEq)]
pub struct WalletFingerprint {
    pub chain: String,
    pub entry: [u8; 32],
}

/// `get_wallet_fingerprints`: the entries of the current generation, in the fixed chain order (empty when none).
#[near(serializers = [json])]
#[derive(Clone, Debug, PartialEq)]
pub struct WalletFingerprintsView {
    pub generation: u32,
    pub entries: Vec<WalletFingerprint>,
}

/// The chain's position in `FINGERPRINT_CHAINS`, or `None` for a name outside it.
fn chain_rank(chain: &str) -> Option<usize> {
    FINGERPRINT_CHAINS.iter().position(|c| *c == chain)
}

/// The write payload (layout in the module header).
pub fn write_payload(signer: &str, path: &str, generation: u32, derivation_version: u32, entries: &[WalletFingerprint]) -> Vec<u8> {
    let mut payload = WRITE_PREFIX.to_vec();
    payload.extend(near_sdk::borsh::to_vec(signer).unwrap());
    payload.extend(near_sdk::borsh::to_vec(path).unwrap());
    payload.extend_from_slice(&generation.to_le_bytes());
    payload.extend_from_slice(&derivation_version.to_le_bytes());
    payload.extend_from_slice(&u32::try_from(entries.len()).unwrap().to_le_bytes());
    for e in entries {
        payload.extend(near_sdk::borsh::to_vec(&e.chain).unwrap());
        payload.extend_from_slice(&e.entry);
    }
    payload
}

/// The identity key and key_index of a path `{scope_id}#{provider}#{sub}#{key_index}`, or `None` unless it has
/// exactly that form: four parts, a valid provider and sub, and key_index in canonical decimal (no sign, no leading
/// zero) below 2^31, so one wallet has one spelling.
pub(crate) fn parse_path(path: &str) -> Option<(IdentityKey, u32)> {
    let parts: Vec<&str> = path.split('#').collect();
    let [scope_id, provider, sub, key_index] = parts.as_slice() else { return None };
    let canonical = !key_index.is_empty() && key_index.bytes().all(|b| b.is_ascii_digit()) && (*key_index == "0" || !key_index.starts_with('0'));
    if scope_id.is_empty() || !valid_provider(provider) || !valid_sub(sub) || !canonical || key_index.len() > 10 {
        return None;
    }
    let key_index: u32 = key_index.parse().ok()?;
    (key_index < KEY_INDEX_LIMIT).then(|| (ik(scope_id, provider, sub), key_index))
}

fn assert_derivation_version(derivation_version: u32) {
    assert!(FINGERPRINT_DERIVATION_VERSIONS.contains(&derivation_version), "Unknown derivation version");
}

/// 1 to 3 entries, each chain in the fixed list, in its order, none twice, none all zeros (an unset buffer, never a
/// SHA-256 output in practice; written once, it would block the chain's real entry for good).
fn assert_entries(entries: &[WalletFingerprint]) {
    assert!((1..=FINGERPRINT_CHAINS.len()).contains(&entries.len()), "A write carries 1 to 3 entries");
    let mut last: Option<usize> = None;
    for e in entries {
        let rank = chain_rank(&e.chain).unwrap_or_else(|| env::panic_str("Unknown chain"));
        if let Some(last) = last {
            assert!(rank != last, "A chain appears twice");
            assert!(rank > last, "Entries out of order (stellar, evm, near)");
        }
        last = Some(rank);
        assert!(e.entry != [0u8; 32], "An entry can't be all zeros");
    }
}

#[near]
impl HanaSigner {
    /// Records the wallet's fingerprint entries under the session's path. `signature` is the session key's Ed25519
    /// signature over session_message(0, payload), the payload built with this contract's account, the session's path,
    /// `FINGERPRINT_GENERATION`, `derivation_version` and `entries` exactly as given. Refused while paused; for a
    /// session that is missing, revoked, opened before `sessions_valid_from_ms`, expired or never used; for an unknown
    /// derivation version; for anything but 1 to 3 entries in the fixed chain order, or an all-zero entry. Returns, per entry in order,
    /// `"recorded"` (written now), `"same"` (already there with these bytes) or `"different"` (already there with other
    /// bytes: nothing changes, event `wallet_fingerprint_refused`). Never changes an existing entry and never panics for
    /// one. Doesn't count a use. Payable: the caller pays the storage it adds (sponsors pay nothing, any deposit
    /// refunded).
    #[payable]
    pub fn record_wallet_fingerprints(&mut self, session_public_key: Vec<u8>, signature: Vec<u8>, derivation_version: u32, entries: Vec<WalletFingerprint>) -> Vec<String> {
        self.assert_not_paused();
        let storage_before = env::storage_usage();
        let session = self.live_session(&session_public_key);
        assert!(env::block_timestamp_ms() < session.expires_at_ms, "Session expired");
        if self.session_cut_off(&session, env::block_timestamp_ms()) {
            crate::retire::refuse_cut_session();
        }
        assert!(session.used >= 1, "Session has not been used");
        assert_derivation_version(derivation_version);
        assert_entries(&entries);
        let signer = env::current_account_id();
        let payload = write_payload(signer.as_str(), &session.path, FINGERPRINT_GENERATION, derivation_version, &entries);
        verify_session_signature(&session_public_key, signature, &session_message_bytes(WRITE_COUNTER, &payload));

        let (identity, key_index) = parse_path(&session.path).unwrap_or_else(|| env::panic_str("Corrupt session path"));
        let key = (identity, key_index, FINGERPRINT_GENERATION, derivation_version);
        let mut stored = self.wallet_fingerprints.get(&key).cloned().unwrap_or_default();
        let mut outcomes = Vec::with_capacity(entries.len());
        // Emitted only after the storage charge, which can still panic (a direct caller's deposit too small), so no
        // event ever names a write that didn't happen.
        let mut to_emit = Vec::with_capacity(entries.len());
        let mut added = false;
        for e in entries {
            let event_data = json!({
                "identity_key": hex(&identity),
                "key_index": key_index,
                "generation": FINGERPRINT_GENERATION,
                "derivation_version": derivation_version,
                "chain": e.chain,
            });
            let outcome = match stored.iter().find(|(chain, _)| *chain == e.chain) {
                None => {
                    // Kept in the fixed chain order: before the first stored chain that comes after this one.
                    let rank = chain_rank(&e.chain);
                    let at = stored.iter().position(|(chain, _)| chain_rank(chain) > rank).unwrap_or(stored.len());
                    stored.insert(at, (e.chain, e.entry));
                    added = true;
                    to_emit.push(("wallet_fingerprint_recorded", event_data));
                    "recorded"
                }
                Some((_, existing)) if *existing == e.entry => "same",
                Some(_) => {
                    to_emit.push(("wallet_fingerprint_refused", event_data));
                    "different"
                }
            };
            outcomes.push(outcome.to_string());
        }
        if added {
            self.wallet_fingerprints.insert(key, stored);
        }
        // charge_storage measures storage_usage, which counts only what is flushed.
        self.wallet_fingerprints.flush();
        self.charge_storage(storage_before, 0);
        for (name, data) in to_emit {
            events::emit(name, data);
        }
        outcomes
    }

    /// The entries recorded for `path` (`{scope_id}#{provider}#{sub}#{key_index}`, as a session stores it; a linked
    /// member's sessions store the account root's) and `derivation_version`, for the current generation, in the fixed
    /// chain order; an empty list when there are none. Panics `Invalid path` for any other form. Needs no session.
    pub fn get_wallet_fingerprints(&self, path: String, derivation_version: u32) -> WalletFingerprintsView {
        let (identity, key_index) = parse_path(&path).unwrap_or_else(|| env::panic_str("Invalid path"));
        let entries = self
            .wallet_fingerprints
            .get(&(identity, key_index, FINGERPRINT_GENERATION, derivation_version))
            .map(|stored| stored.iter().map(|(chain, entry)| WalletFingerprint { chain: chain.clone(), entry: *entry }).collect())
            .unwrap_or_default();
        WalletFingerprintsView { generation: FINGERPRINT_GENERATION, entries }
    }
}
