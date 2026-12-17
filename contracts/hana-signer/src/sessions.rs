//! Sessions (an ID token binds a browser-held Ed25519 key to a derivation path) and CKD key release.
//!
//! The path is `{scope_id}#{provider}#{sub}#{key_index}` of the session's **path identity**: the token's own identity,
//! or, for a member of an account (`links.rs`), the account root's. An identity in no account opens exactly the path
//! it opened before accounts existed.
//!
//! A session's proof is a token or a **passkey proof** (`passkeys.rs`, `webauthn.rs`, `docs/passkey-spec.md`), told
//! apart by the text `passkey:`. For a passkey session the session key signs the proof's exact text too: the
//! counter-1 payload of the combined login and the counter-0 payload of a bare `create_session` are the passkey ones
//! below, which carry SHA-256 of the `jwt` argument as sent. Token sessions keep their two payloads unchanged.

// create_session takes 8 arguments and create_session_and_derive 12 (plus self): the JSON interface is flat on purpose.
#![allow(clippy::too_many_arguments)]

use near_sdk::borsh::{self, BorshDeserialize, BorshSerialize};
use near_sdk::serde::{Deserialize, Serialize};
use near_sdk::{env, ext_contract, near, Gas, NearToken, Promise, PromiseOrValue};
use schemars::JsonSchema;

use crate::exit::{MAX_EXIT_SESSION_MS, MAX_EXIT_USES};
use crate::passkeys::OPENED_RECORD_BYTES;
use crate::{events, oidc, webauthn, HanaSigner, HanaSignerExt};

/// What the NEAR MPC charges per CKD request.
const MPC_FEE: NearToken = NearToken::from_yoctonear(1);
/// The MPC requires at least 15 TGas attached to `request_app_private_key`.
const CKD_GAS: Gas = Gas::from_tgas(20);
/// Domain-separates CKD requests from anything else the session key signs.
pub const CKD_PREFIX: &str = "hana-id-ckd-v1:";
/// Domain-separates session-key signatures from anything else the key might sign.
pub const SESSION_DOMAIN: &[u8] = b"hana-id-session-v1:";
/// Domain-separates session nonces from the other nonces (registry.rs).
const SESSION_NONCE_DOMAIN: &[u8] = b"hana-id/session/v1";
pub const REVOKE_PAYLOAD: &[u8] = b"revoke";
/// Domain of the proof of possession of a bare `create_session` (D137).
pub const CREATE_PREFIX: &[u8] = b"hana-id-create-v1:";

/// What the session key signs, with counter 0, to prove possession in a bare `create_session` (D137):
/// "hana-id-create-v1:" ‖ sha256(session nonce preimage). It binds the proof to this session's parameters (signer,
/// scope, session key, expiry, key_index, max_uses, salt), so a proof seen once can't open the key with other ones.
/// Counter 0 is never accepted by `derive_key` or `revoke_session` (they need `used + 1` ≥ 1), and its domain differs
/// from every other signed payload ("hana-id-ckd-v1:", "hana-id-ckd-link-v1:", "revoke").
pub fn create_proof_bytes(session_preimage_hash: &[u8; 32]) -> Vec<u8> {
    let mut payload = CREATE_PREFIX.to_vec();
    payload.extend_from_slice(session_preimage_hash);
    payload
}

/// Domain of the CKD payload of a combined login whose proof is a passkey proof.
pub const CKD_PASSKEY_PREFIX: &[u8] = b"hana-id-ckd-passkey-v1:";
/// Domain of the proof of possession of a bare `create_session` whose proof is a passkey proof.
pub const CREATE_PASSKEY_PREFIX: &[u8] = b"hana-id-create-passkey-v1:";

/// What the session key signs, with counter 1, for the CKD request of a `create_session_and_derive` whose proof is a
/// passkey proof: "hana-id-ckd-passkey-v1:" ‖ sha256(proof) ‖ link u8 ‖ [ sha256(link_jwt) ] ‖ pk1 ‖ ":" ‖ pk2.
/// `proof_hash` is SHA-256 of the `jwt` argument exactly as sent (the ASCII text, `passkey:` included); `link` is 1
/// when the login carries a `link_jwt`, whose hash follows, else 0 and nothing follows. A passkey's signature names
/// neither its key nor its id, so this is what ties the proof's exact bytes to the one session key its vault chose:
/// nobody can resubmit the login with one byte of the proof changed. Its own domain, with fixed-length fields before
/// the strings, keeps it from ever reading as a token login's payload.
pub fn passkey_ckd_request_bytes(proof_hash: &[u8; 32], pk1: &str, pk2: &str, link_jwt: Option<&str>) -> Vec<u8> {
    let mut payload = CKD_PASSKEY_PREFIX.to_vec();
    payload.extend_from_slice(proof_hash);
    match link_jwt {
        Some(link_jwt) => {
            payload.push(1);
            payload.extend_from_slice(&env::sha256(link_jwt.as_bytes()));
        }
        None => payload.push(0),
    }
    payload.extend_from_slice(pk1.as_bytes());
    payload.push(b':');
    payload.extend_from_slice(pk2.as_bytes());
    payload
}

/// What the session key signs, with counter 0, to prove possession in a bare `create_session` whose proof is a
/// passkey proof: "hana-id-create-passkey-v1:" ‖ sha256(session nonce preimage) ‖ sha256(proof). As
/// `create_proof_bytes`, and it also covers the proof's exact text.
pub fn passkey_create_proof_bytes(session_preimage_hash: &[u8; 32], proof_hash: &[u8; 32]) -> Vec<u8> {
    let mut payload = CREATE_PASSKEY_PREFIX.to_vec();
    payload.extend_from_slice(session_preimage_hash);
    payload.extend_from_slice(proof_hash);
    payload
}

/// The longest a session may last: 7 days (D999; 24 hours before layout v6).
pub const MAX_SESSION_MS: u64 = 7 * 24 * 60 * 60 * 1000;
/// The longest a session could last when sessions stored no open time (v1 code): 24 hours. Kept for those records
/// only (`StoredSession::opened_no_earlier_than`), so the owner's `sessions_valid_from_ms` floor judges them by the
/// bound they were opened under and not by today's longer one.
pub const V1_MAX_SESSION_MS: u64 = 24 * 60 * 60 * 1000;
pub const MAX_USES: u32 = 500;
/// `key_index` values from 2^31 up are reserved (for a later rotation scheme): `create_session` refuses them.
pub const KEY_INDEX_LIMIT: u32 = 0x8000_0000;
pub const MAX_PRUNE: u32 = 100;
/// Expired sessions pruned by every `create_session`.
const PRUNE_ON_CREATE: u32 = 3;
const MAX_BLS_KEY_BYTES: usize = 512;

/// The identity point (point at infinity) as an app key, in the only texts NEAR's MPC (contract 3.19.0, near/mpc
/// 40479822; re-read its key parser when that changes, docs/operations.md) reads as it: `bls12381g1:` / `bls12381g2:`
/// ‖ base58 of the compressed 0xc0 ‖ zeros (48 bytes in G1, 96 in G2). Its key types take exactly 48 / 96 bytes (no
/// uncompressed form), base58 gives each byte string one text, and the host's blst takes the infinity flag only with
/// every other bit zero. The MPC accepts the identity on purpose, for public keys (near/mpc `api/ckd.rs`); with a = 0
/// its answer `big_c` would be the wallet's secret itself, in a public receipt (D969).
pub(crate) const G1_IDENTITY_KEY: &str = "bls12381g1:83VnBdpeT9ioHuUTBD2zcitXg7JqNiebUs5yxDaYaLgZYDLLk2gayHrJKNyRt4vBQB";
pub(crate) const G2_IDENTITY_KEY: &str =
    "bls12381g2:2995BcogDeU9PQxbssLWhG9J76ubezYVpjbceWnwcmRs9ypA2vYDikf8mpuzankQX6WMsDockieKarmDerS2xTPzR1dktiHiGkjvPpRYpDip6unu4WgtPqeCPtxqppMzuGwy";

/// Refuses an app key that is the identity in `pk1` or `pk2` (D969). Exact comparisons: any other text is passed on
/// to the MPC, which checks the key itself (on the curve, in the subgroup, e(pk1, g2) = e(g1, pk2)).
pub(crate) fn assert_app_key_not_identity(pk1: &str, pk2: &str) {
    assert!(pk1 != G1_IDENTITY_KEY && pk2 != G2_IDENTITY_KEY, "BLS key is the identity point");
}

/// A session as returned by `create_session` / `get_session`.
#[near(serializers = [json])]
#[derive(Clone, Debug, PartialEq)]
pub struct Session {
    /// MPC derivation path: `{scope_id}#{provider}#{sub}#{key_index}`.
    pub path: String,
    pub scope_id: String,
    pub expires_at_ms: u64,
    pub max_uses: u32,
    /// Uses so far; the next request must carry counter = used + 1.
    pub used: u32,
}

/// A session as stored. Borsh: path ‖ scope_id ‖ expires_at_ms u64 ‖ max_uses u32 ‖ used u32 ‖ revoked u8, then
/// `created_at_ms` u64 for sessions opened by v2 code. Sessions opened by v1 code (before the governance migration)
/// end after `revoked`: the codec below reads both, so they keep working without a migration of every record.
#[derive(Clone, Debug, PartialEq)]
pub struct StoredSession {
    pub path: String,
    pub scope_id: String,
    pub expires_at_ms: u64,
    pub max_uses: u32,
    pub used: u32,
    /// Revoked sessions stay as tombstones until expiry, so their (public) token can't reopen them.
    pub revoked: bool,
    /// When `create_session` opened it; `None` for a session opened by v1 code.
    pub created_at_ms: Option<u64>,
}

impl BorshSerialize for StoredSession {
    fn serialize<W: borsh::io::Write>(&self, writer: &mut W) -> borsh::io::Result<()> {
        BorshSerialize::serialize(&self.path, writer)?;
        BorshSerialize::serialize(&self.scope_id, writer)?;
        BorshSerialize::serialize(&self.expires_at_ms, writer)?;
        BorshSerialize::serialize(&self.max_uses, writer)?;
        BorshSerialize::serialize(&self.used, writer)?;
        BorshSerialize::serialize(&self.revoked, writer)?;
        // A v1 session stays in the v1 form when it is written back (e.g. after a use).
        if let Some(t) = self.created_at_ms {
            BorshSerialize::serialize(&t, writer)?;
        }
        Ok(())
    }
}

impl BorshDeserialize for StoredSession {
    fn deserialize_reader<R: borsh::io::Read>(reader: &mut R) -> borsh::io::Result<Self> {
        let path = String::deserialize_reader(reader)?;
        let scope_id = String::deserialize_reader(reader)?;
        let expires_at_ms = u64::deserialize_reader(reader)?;
        let max_uses = u32::deserialize_reader(reader)?;
        let used = u32::deserialize_reader(reader)?;
        let revoked = bool::deserialize_reader(reader)?;
        // Optional trailing u64: absent (a v1 record) or all 8 bytes; anything in between is corrupt.
        let mut tail = [0u8; 8];
        let mut filled = 0;
        while filled < tail.len() {
            match reader.read(&mut tail[filled..])? {
                0 => break,
                n => filled += n,
            }
        }
        let created_at_ms = match filled {
            0 => None,
            8 => Some(u64::from_le_bytes(tail)),
            _ => return Err(borsh::io::Error::new(borsh::io::ErrorKind::InvalidData, "truncated session record")),
        };
        Ok(Self { path, scope_id, expires_at_ms, max_uses, used, revoked, created_at_ms })
    }
}

impl StoredSession {
    fn view(&self) -> Session {
        Session { path: self.path.clone(), scope_id: self.scope_id.clone(), expires_at_ms: self.expires_at_ms, max_uses: self.max_uses, used: self.used }
    }

    /// The earliest time it can have been opened: `created_at_ms`, or for a v1 session `expires_at_ms -
    /// V1_MAX_SESSION_MS` (v1's `create_session` refused an expiry more than 24 hours ahead, so it was opened no
    /// earlier). Not `MAX_SESSION_MS`: that is 7 days since layout v6, a bound no v1 session was opened under.
    pub(crate) fn opened_no_earlier_than(&self) -> u64 {
        self.created_at_ms.unwrap_or(self.expires_at_ms.saturating_sub(V1_MAX_SESSION_MS))
    }
}

#[near(serializers = [borsh])]
pub struct QueueEntry {
    pub expires_at_ms: u64,
    pub key: Vec<u8>,
}

#[allow(dead_code)]
#[ext_contract(mpc_contract)]
pub trait MpcContract {
    fn request_app_private_key(&mut self, request: CkdRequestArgs) -> PromiseOrValue<near_sdk::serde_json::Value>;
}

/// The browser's ephemeral BLS12-381 key in the MPC's publicly verifiable form: `{"AppPublicKeyPV":{"pk1","pk2"}}`
/// (near/mpc crates/near-mpc-crypto-types/src/ckd.rs). The MPC checks e(pk1, g2) = e(g1, pk2).
#[derive(Serialize, Deserialize, JsonSchema, Debug, Clone)]
#[serde(crate = "near_sdk::serde")]
pub enum CkdAppPublicKey {
    AppPublicKeyPV { pk1: String, pk2: String },
}

#[derive(Serialize, Deserialize, JsonSchema, Debug, Clone)]
#[serde(crate = "near_sdk::serde")]
pub struct CkdRequestArgs {
    pub derivation_path: String,
    pub app_public_key: CkdAppPublicKey,
    pub domain_id: u64,
}

/// What a session nonce commits to. Mirrors `create_session`'s arguments (minus the token) plus the deployment.
pub struct SessionCommitment<'a> {
    pub signer: &'a str,
    pub scope_id: &'a str,
    pub session_public_key: &'a [u8],
    pub expires_at_ms: u64,
    pub key_index: u32,
    pub max_uses: u32,
    pub salt: &'a [u8],
}

/// "hana-id/session/v1" ‖ borsh(signer) ‖ borsh(scope_id) ‖ session_public_key ‖ expires_at_ms u64 LE ‖
/// key_index u32 LE ‖ max_uses u32 LE ‖ salt.
pub fn session_nonce_preimage(c: &SessionCommitment) -> Vec<u8> {
    let mut preimage = SESSION_NONCE_DOMAIN.to_vec();
    preimage.extend(near_sdk::borsh::to_vec(c.signer).unwrap());
    preimage.extend(near_sdk::borsh::to_vec(c.scope_id).unwrap());
    preimage.extend_from_slice(c.session_public_key);
    preimage.extend_from_slice(&c.expires_at_ms.to_le_bytes());
    preimage.extend_from_slice(&c.key_index.to_le_bytes());
    preimage.extend_from_slice(&c.max_uses.to_le_bytes());
    preimage.extend_from_slice(c.salt);
    preimage
}

/// nonce = b64url(sha256(session_nonce_preimage)). (`create_session` hashes the preimage itself: the `auto_link` nonce
/// commits to that hash too.)
#[cfg_attr(not(test), allow(dead_code))]
pub fn session_nonce(c: &SessionCommitment) -> String {
    oidc::b64url(&env::sha256(session_nonce_preimage(c)))
}

/// What the session key signs for a CKD request: "hana-id-ckd-v1:" ‖ pk1 ‖ ":" ‖ pk2.
pub fn ckd_request_bytes(pk1: &str, pk2: &str) -> Vec<u8> {
    format!("{}{}:{}", CKD_PREFIX, pk1, pk2).into_bytes()
}

/// Domain of the CKD payload of a combined login that carries an automatic link (D133).
pub const CKD_LINK_PREFIX: &str = "hana-id-ckd-link-v1:";

/// What the session key signs for the CKD request of a `create_session_and_derive` that carries `link_jwt`:
/// "hana-id-ckd-link-v1:" ‖ sha256(link_jwt) ‖ mode u8 (1 = `link_immediate`) ‖ pk1 ‖ ":" ‖ pk2. The user's own
/// signature thus decides whether a link is attached, which one and in which mode: nobody can add, swap or strip it.
/// Its own domain (and fixed-length fields before the strings) keeps it from ever reading as a plain CKD payload.
pub fn linked_ckd_request_bytes(pk1: &str, pk2: &str, link_jwt: &str, immediate: bool) -> Vec<u8> {
    let mut payload = CKD_LINK_PREFIX.as_bytes().to_vec();
    payload.extend_from_slice(&env::sha256(link_jwt.as_bytes()));
    payload.push(u8::from(immediate));
    payload.extend_from_slice(pk1.as_bytes());
    payload.push(b':');
    payload.extend_from_slice(pk2.as_bytes());
    payload
}

/// "hana-id-session-v1:" ‖ counter u64 LE ‖ sha256(payload).
pub fn session_message_bytes(counter: u64, payload: &[u8]) -> Vec<u8> {
    let mut message = SESSION_DOMAIN.to_vec();
    message.extend_from_slice(&counter.to_le_bytes());
    message.extend_from_slice(&env::sha256(payload));
    message
}

#[near]
impl HanaSigner {
    /// Opens a session in scope `scope_id` for the user in `jwt`, bound to `session_public_key`. The token's
    /// `(provider, aud)` must be a client of that scope, or a shared client if the scope has `allow_shared`; its nonce
    /// must equal session_nonce(...), which commits to this deployment, the scope and every other argument. The path
    /// is the path identity's (the account root's for a member); a pending member is refused (`Sign-in method link is
    /// pending`). `signature` is the session key's proof of possession: Ed25519 over session_message(0,
    /// `create_proof_bytes(sha256(session nonce preimage))`) (D137). Only the key holder can open the session, and only
    /// with the parameters it signed, so a token copied from a published login (for instance a case-A login with a
    /// link) can't be used to occupy its session key with a plain session.
    ///
    /// `jwt` may be a passkey proof (a text that starts `passkey:`): then `signature` is over session_message(0,
    /// `passkey_create_proof_bytes(sha256(session nonce preimage), sha256(jwt))`), a registering proof's key is
    /// recorded, and the caller is charged the storage that adds (see `open_session`). Payable for that reason only:
    /// a token session is charged nothing and any deposit comes back.
    #[payable]
    pub fn create_session(
        &mut self,
        jwt: String,
        scope_id: String,
        session_public_key: Vec<u8>,
        expires_at_ms: u64,
        salt: Vec<u8>,
        key_index: u32,
        max_uses: u32,
        signature: Vec<u8>,
    ) -> Session {
        let proof_hash = webauthn::is_proof(&jwt).then(|| env::sha256_array(jwt.as_bytes()));
        let session = self.open_session(jwt, scope_id, session_public_key.clone(), expires_at_ms, salt.clone(), key_index, max_uses, None);
        let signer = env::current_account_id();
        let preimage = session_nonce_preimage(&SessionCommitment {
            signer: signer.as_str(),
            scope_id: &session.scope_id,
            session_public_key: &session_public_key,
            expires_at_ms,
            key_index,
            max_uses,
            salt: &salt,
        });
        let preimage_hash = env::sha256_array(&preimage);
        let payload = match &proof_hash {
            Some(proof_hash) => passkey_create_proof_bytes(&preimage_hash, proof_hash),
            None => create_proof_bytes(&preimage_hash),
        };
        verify_session_signature(&session_public_key, signature, &session_message_bytes(0, &payload));
        session
    }

    /// Full-key mode: asks the MPC's CKD domain for the session path's secret, encrypted to the browser's BLS key
    /// (`pk1`, `pk2`). `signature` is the session key's Ed25519 signature over
    /// session_message(counter, "hana-id-ckd-v1:{pk1}:{pk2}"). Returns the MPC's `{big_y, big_c}`. Not while paused.
    /// Records that the path's identity has a wallet (`opened`). Refused once the path's identity is a member of an
    /// account (`Sign-in method is linked to an account`): a session opened on its own path before it joined can't
    /// make a second wallet (D136).
    pub fn derive_key(&mut self, session_public_key: Vec<u8>, counter: u64, signature: Vec<u8>, pk1: String, pk2: String) -> Promise {
        let payload = ckd_request_bytes(&pk1, &pk2);
        self.derive_with(session_public_key, counter, signature, pk1, pk2, &payload)
    }

    /// One-transaction login: exactly `create_session` followed by `derive_key` with counter 1, in one receipt.
    /// `signature` is the session key's signature over session_message(1, "hana-id-ckd-v1:{pk1}:{pk2}"). Any panic
    /// in either half (token, nonce, signature, BLS key length, ...) reverts the whole call, so no session is left
    /// behind. Returns the MPC's `{big_y, big_c}`. If the MPC itself fails, the session stays with `used = 1` (the
    /// MPC call is a separate receipt), and only a session with `max_uses ≥ 2` can retry, with `derive_key` and
    /// counter 2.
    ///
    /// `link_jwt` (optional, email login's automatic linking): a self-issued token for this scope whose nonce is the
    /// `auto_link` nonce over this session's nonce preimage, the session identity, the join (who joins which account),
    /// the target account's epoch and `link_immediate` (default false). It links the two identities before the path is
    /// chosen (`links.rs` `auto_link`); a panic there reverts the whole login too. With a link, `signature` is over
    /// session_message(1, `linked_ckd_request_bytes`) instead, so the session key holder alone decides the link (D133).
    /// Callers that pass neither are unaffected.
    ///
    /// `jwt` may be a passkey proof: then `signature` is over session_message(1, `passkey_ckd_request_bytes(sha256(jwt),
    /// pk1, pk2, link_jwt)`). A passkey is never linked automatically: with a passkey proof, `link_jwt` is the backup
    /// chosen at sign-up (`links.rs` `signup_link`: a token whose nonce is the `signup_backup` nonce over this session
    /// and this passkey, accepted only while the passkey's wallet is being made by this very call, and active at
    /// once). It is always immediate, so `link_immediate` is refused with it (`A sign-up backup takes no
    /// link_immediate`): the session key signs no mode byte for a passkey. Payable as `create_session`.
    #[payable]
    pub fn create_session_and_derive(
        &mut self,
        jwt: String,
        scope_id: String,
        session_public_key: Vec<u8>,
        expires_at_ms: u64,
        salt: Vec<u8>,
        key_index: u32,
        max_uses: u32,
        signature: Vec<u8>,
        pk1: String,
        pk2: String,
        link_jwt: Option<String>,
        link_immediate: Option<bool>,
    ) -> Promise {
        assert!(link_jwt.is_some() || link_immediate.is_none(), "link_immediate needs a link_jwt");
        assert!(link_immediate.is_none() || !webauthn::is_proof(&jwt), "A sign-up backup takes no link_immediate");
        let link = link_jwt.map(|jwt| (jwt, link_immediate.unwrap_or(false)));
        let payload = if webauthn::is_proof(&jwt) {
            passkey_ckd_request_bytes(&env::sha256_array(jwt.as_bytes()), &pk1, &pk2, link.as_ref().map(|(link_jwt, _)| link_jwt.as_str()))
        } else {
            match &link {
                Some((link_jwt, immediate)) => linked_ckd_request_bytes(&pk1, &pk2, link_jwt, *immediate),
                None => ckd_request_bytes(&pk1, &pk2),
            }
        };
        self.open_session(jwt, scope_id, session_public_key.clone(), expires_at_ms, salt, key_index, max_uses, link);
        self.derive_with(session_public_key, 1, signature, pk1, pk2, &payload)
    }

    /// Ends a session early. Signed by the session key over session_message(counter, "revoke").
    pub fn revoke_session(&mut self, session_public_key: Vec<u8>, counter: u64, signature: Vec<u8>) {
        let mut session = self.live_session(&session_public_key);
        assert!(counter == u64::from(session.used) + 1, "Wrong counter (replayed or out of order)");
        verify_session_signature(&session_public_key, signature, &session_message_bytes(counter, REVOKE_PAYLOAD));
        session.revoked = true;
        self.sessions.insert(session_public_key, session);
    }

    /// Deletes up to `limit` (≤ 100) expired sessions from the head of the expiry FIFO. Returns how many it deleted.
    pub fn prune_sessions(&mut self, limit: u32) -> u32 {
        self.prune(limit.min(MAX_PRUNE))
    }

    /// `null` if there is no session for this key, it was revoked, or it was opened before `sessions_valid_from_ms`.
    pub fn get_session(&self, session_public_key: Vec<u8>) -> Option<Session> {
        let now = env::block_timestamp_ms(); // The API ends a vault share when this answers `null` (D1162 part B): keep `null` for "can't derive".
        self.sessions.get(&session_public_key).filter(|s| self.in_force(s) && !self.session_cut_off(s, now)).map(StoredSession::view)
    }

    /// When the session was opened (`created_at_ms`), for a live session: `null` if there is none for this key, it was
    /// revoked, opened before `sessions_valid_from_ms`, or has expired, and for a session opened by v1 code, which
    /// stored no time. Instant sign-in's confirm route reads it (`docs/instant-signin-spec.md`, D982). A view of its own
    /// so `get_session`'s answer doesn't change.
    pub fn get_session_opened(&self, session_public_key: Vec<u8>) -> Option<u64> {
        let now = env::block_timestamp_ms();
        self.sessions.get(&session_public_key).filter(|s| self.in_force(s) && now < s.expires_at_ms && !self.session_cut_off(s, now)).and_then(|s| s.created_at_ms)
    }

    /// True if create_session would refuse this key with "Session key already in use": a session for it, revoked or
    /// not, has not expired yet. Lets a relayer reject a replayed create_session without paying for it.
    pub fn session_key_in_use(&self, session_public_key: Vec<u8>) -> bool {
        self.sessions.get(&session_public_key).is_some_and(|s| s.expires_at_ms > env::block_timestamp_ms())
    }

    /// The bytes a session key signs for request number `counter`: "hana-id-session-v1:" ‖ counter (u64 LE) ‖ sha256(payload).
    pub fn session_message(&self, counter: u64, payload: Vec<u8>) -> Vec<u8> {
        session_message_bytes(counter, &payload)
    }
}

/// The eight small-order points of edwards25519 (the torsion subgroup: orders 1, 2, 4 and 8) in their canonical
/// encodings, then the two other encodings with y below p: the points whose x is 0 (the identity and the order-2
/// point) with the sign bit set (D987). NEAR's `env::ed25519_verify` checks cofactorless without refusing these
/// (sandbox nearcore 2.13.4): with the identity as the key, R = identity and S = 0 verify for any message, so a session
/// or access key that is one of them can be used by anyone. Encodings with y ≥ p are refused by `ed25519_key_is_weak`
/// separately.
pub const SMALL_ORDER_ED25519_KEYS: [[u8; 32]; 10] = [
    // order 1 (the identity, y = 1)
    [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    // order 2 (y = p − 1)
    [0xec, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x7f],
    // order 4 (y = 0, both signs of x)
    [0; 32],
    [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x80],
    // order 8
    [
        0x26, 0xe8, 0x95, 0x8f, 0xc2, 0xb2, 0x27, 0xb0, 0x45, 0xc3, 0xf4, 0x89, 0xf2, 0xef, 0x98, 0xf0, 0xd5, 0xdf, 0xac, 0x05, 0xd3, 0xc6, 0x33, 0x39, 0xb1, 0x38, 0x02, 0x88, 0x6d, 0x53,
        0xfc, 0x05,
    ],
    [
        0x26, 0xe8, 0x95, 0x8f, 0xc2, 0xb2, 0x27, 0xb0, 0x45, 0xc3, 0xf4, 0x89, 0xf2, 0xef, 0x98, 0xf0, 0xd5, 0xdf, 0xac, 0x05, 0xd3, 0xc6, 0x33, 0x39, 0xb1, 0x38, 0x02, 0x88, 0x6d, 0x53,
        0xfc, 0x85,
    ],
    [
        0xc7, 0x17, 0x6a, 0x70, 0x3d, 0x4d, 0xd8, 0x4f, 0xba, 0x3c, 0x0b, 0x76, 0x0d, 0x10, 0x67, 0x0f, 0x2a, 0x20, 0x53, 0xfa, 0x2c, 0x39, 0xcc, 0xc6, 0x4e, 0xc7, 0xfd, 0x77, 0x92, 0xac,
        0x03, 0x7a,
    ],
    [
        0xc7, 0x17, 0x6a, 0x70, 0x3d, 0x4d, 0xd8, 0x4f, 0xba, 0x3c, 0x0b, 0x76, 0x0d, 0x10, 0x67, 0x0f, 0x2a, 0x20, 0x53, 0xfa, 0x2c, 0x39, 0xcc, 0xc6, 0x4e, 0xc7, 0xfd, 0x77, 0x92, 0xac,
        0x03, 0xfa,
    ],
    // x = 0 with the sign bit set: the identity and the order-2 point again, not canonical
    [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x80],
    [0xec, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff],
];

/// p = 2^255 − 19, little-endian.
const ED25519_P: [u8; 32] = [
    0xed, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x7f,
];

/// True for an Ed25519 public key the contract never accepts (D987): one of `SMALL_ORDER_ED25519_KEYS`, or an
/// encoding whose y (the low 255 bits) is not below p. Any other 32 bytes pass here (a key that isn't a curve point
/// fails `env::ed25519_verify` anyway). Changes no path, key or address: paths never contain a session key.
pub fn ed25519_key_is_weak(key: &[u8; 32]) -> bool {
    if SMALL_ORDER_ED25519_KEYS.contains(key) {
        return true;
    }
    let mut y = *key;
    y[31] &= 0x7f;
    // y ≥ p, compared from the most significant byte.
    for i in (0..32).rev() {
        if y[i] != ED25519_P[i] {
            return y[i] > ED25519_P[i];
        }
    }
    true
}

/// Refuses a weak session key (`ed25519_key_is_weak`) where a session is opened and wherever its signature is checked.
pub(crate) fn assert_session_key_strong(key: &[u8; 32]) {
    assert!(!ed25519_key_is_weak(key), "Session key is small-order or not canonical");
}

pub(crate) fn verify_session_signature(session_public_key: &[u8], signature: Vec<u8>, message: &[u8]) {
    let pk: [u8; 32] = session_public_key.try_into().unwrap_or_else(|_| env::panic_str("Bad session key"));
    assert_session_key_strong(&pk);
    let sig: [u8; 64] = signature.try_into().unwrap_or_else(|_| env::panic_str("Signature must be 64 bytes"));
    assert!(env::ed25519_verify(&sig, message, &pk), "Invalid session signature");
}

impl HanaSigner {
    /// `derive_key` with the signed `payload` given (the plain or the linked CKD payload). The contract's only call to
    /// the MPC: every check of the app key is here, before the use is counted.
    fn derive_with(&mut self, session_public_key: Vec<u8>, counter: u64, signature: Vec<u8>, pk1: String, pk2: String, payload: &[u8]) -> Promise {
        self.assert_not_paused();
        assert!(pk1.len() <= MAX_BLS_KEY_BYTES && pk2.len() <= MAX_BLS_KEY_BYTES, "BLS key too long");
        assert_app_key_not_identity(&pk1, &pk2);
        let path = self.use_session(&session_public_key, counter, signature, payload);
        self.note_opened(&path);
        mpc_contract::ext(self.mpc.clone())
            .with_attached_deposit(MPC_FEE)
            .with_static_gas(CKD_GAS)
            .request_app_private_key(CkdRequestArgs { derivation_path: path, app_public_key: CkdAppPublicKey::AppPublicKeyPV { pk1, pk2 }, domain_id: self.ckd_domain_id })
    }

    /// `Some(scope_id)` when `(provider, aud)` is an exit client in force now and the scope exists (its `clients` and
    /// `allow_shared` don't matter, D468); `None` when it isn't an exit client (then `session_scope` decides). Private
    /// and called only from `open_session`: an exit token must never pass the link methods or owner auth.
    fn exit_scope(&self, provider: &str, aud: &str, scope_id: &str) -> Option<String> {
        let client = (provider.to_string(), aud.to_string());
        if !self.exit_clients_at(env::block_timestamp_ms()).contains(&client) {
            return None;
        }
        let scope = self.scopes.get(scope_id).unwrap_or_else(|| env::panic_str("No such scope"));
        Some(scope.id.clone())
    }

    /// `create_session`, with an optional automatic link `(link_jwt, link_immediate)` made before the path is chosen.
    ///
    /// With a passkey proof (`docs/passkey-spec.md` "What piece 3 must do that the module cannot"):
    /// - the proof is bound to this deployment, this scope and this session key by the same nonce a token carries
    ///   (`Token nonce doesn't commit to this session`), and to the app by `aud` through the registry
    ///   (`session_scope`, or the exit list), whose scope is the one the nonce's preimage names;
    /// - replay: a proof verifies again for up to an hour, so what stops a second use is what stops a token's, the
    ///   session key that can't be reused while its session lives and the expiry the nonce fixes; the caller then
    ///   checks the session key's signature over the proof's exact text;
    /// - a registering proof's key is recorded here, in the same receipt as its first use (`record_passkey`);
    /// - through an exit client, only where the passkey already reaches a wallet in the scope (`Nothing to open
    ///   here`);
    /// - its only link is the backup chosen at sign-up (`signup_link`), never an automatic one, and never through an
    ///   exit client; the caller is charged the storage that link adds too;
    /// - the caller is charged for the record and, where the path's wallet mark (`opened`) isn't there yet, for
    ///   that mark, which a later `derive_key` writes at no charge. Sponsors pay nothing.
    fn open_session(
        &mut self,
        jwt: String,
        scope_id: String,
        session_public_key: Vec<u8>,
        expires_at_ms: u64,
        salt: Vec<u8>,
        key_index: u32,
        max_uses: u32,
        link: Option<(String, bool)>,
    ) -> Session {
        self.assert_not_paused();
        assert!(session_public_key.len() == 32, "Session key must be a 32-byte Ed25519 public key");
        assert_session_key_strong(&session_public_key.as_slice().try_into().unwrap());
        assert!((16..=64).contains(&salt.len()), "Salt must be 16-64 bytes");
        let now = env::block_timestamp_ms();
        assert!(expires_at_ms > now && expires_at_ms <= now.saturating_add(MAX_SESSION_MS), "Session expiry must be within 7 days");
        assert!(max_uses > 0 && max_uses <= MAX_USES, "max_uses must be 1-500");
        assert!(key_index < KEY_INDEX_LIMIT, "key_index must be below 2^31");
        if let Some(existing) = self.sessions.get(&session_public_key) {
            assert!(existing.expires_at_ms <= now, "Session key already in use");
        }

        let (token, passkey) = self.verify_session_proof(&jwt);
        // Storage the caller is charged for: nothing for a token. For a passkey proof: the record if this call writes
        // it, the wallet mark if it is not there yet, and the session itself.
        let mut charged_bytes = passkey.as_ref().map_or(0, |verified| self.record_passkey(verified));
        // An exit client (D468) reaches any existing scope, whatever its clients and allow_shared say. Decided here only:
        // `session_scope`, which every link method and owner action shares, stays closed to exit tokens.
        let exit = self.exit_scope(&token.provider, &token.aud, &scope_id);
        let is_exit = exit.is_some();
        let scope_id = exit.unwrap_or_else(|| self.session_scope(&token.provider, &token.aud, &scope_id));
        if is_exit {
            assert!(link.is_none(), "An exit session can't carry a link");
            assert!(expires_at_ms <= now.saturating_add(MAX_EXIT_SESSION_MS), "Exit session expiry must be within 30 minutes");
            assert!(max_uses <= MAX_EXIT_USES, "Exit session max_uses must be 1-3");
        }
        let signer = env::current_account_id();
        let preimage = session_nonce_preimage(&SessionCommitment {
            signer: signer.as_str(),
            scope_id: &scope_id,
            session_public_key: &session_public_key,
            expires_at_ms,
            key_index,
            max_uses,
            salt: &salt,
        });
        let preimage_hash = env::sha256_array(&preimage);
        let nonce = oidc::b64url(&preimage_hash);
        assert!(token.nonce.as_deref() == Some(nonce.as_str()), "Token nonce doesn't commit to this session");

        // The path identity: the token's own, or its account root's (a pending member is refused).
        let x = crate::links::ik(&scope_id, &token.provider, &token.sub);
        let mut root = self.settle(&scope_id, &x, now);
        // A root whose removal is in force opens nothing, through an app or through Home (`retire.rs`). Its record
        // stays: the same passkey may be the root of wallets in other scopes.
        self.note_removal(&scope_id, &root, now);
        self.assert_not_removed(&x, now);
        if let Some((link_jwt, immediate)) = link {
            if passkey.is_some() {
                // The backup chosen at sign-up joins the passkey's account; the path stays the passkey's own.
                charged_bytes += self.signup_link(&scope_id, x, &token, &link_jwt, &preimage_hash, now);
            } else {
                root = self.auto_link(&scope_id, x, root, &token, &link_jwt, immediate, &preimage_hash, now).path_root;
            }
        }
        let (path_provider, path_sub) = self.path_identity(&root, (&token.provider, &token.sub));

        if passkey.is_some() {
            // Passkey identities cost nothing to make: exit is for reaching wallets that exist, never for writing a
            // wallet mark in a scope the passkey was never in.
            assert!(!is_exit || self.reaches_wallet(&x, now), "Nothing to open here");
            if !self.opened.contains(&crate::links::ik(&scope_id, &path_provider, &path_sub)) {
                charged_bytes += OPENED_RECORD_BYTES;
            }
        }

        if is_exit {
            // One per session (D487). The identity key only, as `links.rs` requires: never a `sub`.
            self.count_exit(now);
            events::emit(
                "exit_session_opened",
                near_sdk::serde_json::json!({
                    "scope_id": scope_id,
                    "provider": token.provider,
                    "aud": token.aud,
                    "identity_key": crate::links::hex(&x),
                    "expires_at_ms": expires_at_ms,
                    "max_uses": max_uses,
                }),
            );
        }

        let stored = StoredSession {
            path: format!("{}#{}#{}#{}", scope_id, path_provider, path_sub, key_index),
            scope_id,
            expires_at_ms,
            max_uses,
            used: 0,
            revoked: false,
            created_at_ms: Some(now),
        };
        let session = stored.view();
        // A passkey proof costs nothing to make, so its caller also pays for the session itself (the record and its
        // queue entry, measured; a sponsor is charged nothing, below). Measured before the prune, which only frees
        // what earlier callers left. A token session is not measured and not charged: its path here is unchanged.
        let storage_before = passkey.is_some().then(env::storage_usage);
        self.sessions.insert(session_public_key.clone(), stored);
        self.session_queue.insert(self.queue_tail, QueueEntry { expires_at_ms, key: session_public_key });
        self.queue_tail += 1;
        if let Some(before) = storage_before {
            self.sessions.flush();
            self.session_queue.flush();
            charged_bytes += env::storage_usage().saturating_sub(before);
        }
        self.prune(PRUNE_ON_CREATE);
        // Last, so nothing is refunded by a call that is about to panic above. A token session: 0 bytes, so whatever
        // was attached comes back.
        self.charge_bytes(charged_bytes);
        session
    }

    /// Not revoked, and not opened before the owner's `sessions_valid_from_ms` floor. Expiry is checked by the caller.
    fn in_force(&self, s: &StoredSession) -> bool {
        !s.revoked && s.opened_no_earlier_than() >= self.sessions_valid_from_ms
    }

    pub(crate) fn live_session(&self, session_public_key: &Vec<u8>) -> StoredSession {
        self.sessions.get(session_public_key).filter(|s| self.in_force(s)).cloned().unwrap_or_else(|| env::panic_str("No such session"))
    }

    /// Checks expiry, use limit, counter and signature over `payload`, counts the use, returns the path.
    fn use_session(&mut self, session_public_key: &Vec<u8>, counter: u64, signature: Vec<u8>, payload: &[u8]) -> String {
        let mut session = self.live_session(session_public_key);
        let now = env::block_timestamp_ms();
        assert!(now < session.expires_at_ms, "Session expired");
        if self.session_cut_off(&session, now) {
            crate::retire::refuse_cut_session();
        }
        assert!(session.used < session.max_uses, "Session use limit reached");
        assert!(counter == u64::from(session.used) + 1, "Wrong counter (replayed or out of order)");
        verify_session_signature(session_public_key, signature, &session_message_bytes(counter, payload));
        session.used += 1;
        let path = session.path.clone();
        self.sessions.insert(session_public_key.clone(), session);
        path
    }

    /// Pops up to `limit` queue entries while the head has expired; deletes each entry's session unless it is
    /// already gone or was replaced by a newer session for the same key. Returns how many sessions it deleted.
    pub(crate) fn prune(&mut self, limit: u32) -> u32 {
        let now = env::block_timestamp_ms();
        let mut deleted = 0;
        for _ in 0..limit {
            if self.queue_head >= self.queue_tail {
                break;
            }
            let Some(entry) = self.session_queue.get(&self.queue_head) else { break };
            if entry.expires_at_ms > now {
                break;
            }
            let (expires_at_ms, key) = (entry.expires_at_ms, entry.key.clone());
            self.session_queue.remove(&self.queue_head);
            self.queue_head += 1;
            if self.sessions.get(&key).is_some_and(|s| s.expires_at_ms == expires_at_ms) {
                self.sessions.remove(&key);
                deleted += 1;
            }
        }
        deleted
    }
}
