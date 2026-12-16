//! Passkeys in the contract (`passkeys.rs`, `sessions.rs`; docs/passkey-spec.md "What piece 3 must do that the module
//! cannot", piece 3 of its build plan). `tests/webauthn/` tests the verifier alone; here the contract around it: where
//! a proof is accepted and where it is refused, what it is bound to, the record, the address list, the charges, the
//! reserved provider name, the migration and the 7-day cap.
//!
//! Two sources of proofs:
//! - the shared vectors (`packages/core/test/vectors/passkey-proof-v1.json`), made by a script that shares no code
//!   with the contract. Their session is this file's default: signer `hana-signer.testnet`, scope s1, session key 7,
//!   expiry `EXPIRES_MS`, key index 0, max_uses 3, salt `SALT`, at `NOW_MS`. Their `payloads` hold the session key's
//!   signatures as the TypeScript side builds them, so a login from them proves both sides agree on every byte;
//! - `Passkey`, a test passkey that signs any claims (ES256 with the `p256` crate, RS256 with `test_rsa.rs`), for
//!   other sessions, audiences and times.

mod auto_link;
mod retire;
mod signup;

use std::collections::HashMap;

use p256::ecdsa::signature::Signer as _;
use p256::ecdsa::{Signature, SigningKey as P256Key};

use super::*;
use crate::passkeys::{origin_shape_problem, PasskeyConfigView, PasskeyRecord, PasskeyView, PendingPasskeyOrigin, MAX_PASSKEY_ORIGINS, MAX_RSA_PASSKEYS_PAGE, OPENED_RECORD_BYTES};
use crate::sessions::{passkey_ckd_request_bytes, passkey_create_proof_bytes, MAX_SESSION_MS};
use crate::tests::webauthn::support::{self as wa, ProofVectors};
use crate::webauthn::{Form, PasskeyKey, Proof, Refusal, ALG_ES256, ALG_RS256};

const RP: &str = "auth.example";
const ORIGIN: &str = "https://auth.example";
const PASSKEY: &str = "passkey";
const HOME: &str = "hana-home";
const DAY_MS: u64 = 24 * HOUR_MS;
/// The sub of the vectors' ES256 test key 1 (`expect.sub` of its proofs): the fingerprint of its public key.
const VECTOR_SUB: &str = "5707b4582bedac7c91ad05fa5e1745220537a5f218e31891d0cbe64849aeee5a";
const ZERO: NearToken = NearToken::from_yoctonear(0);

fn pairs() -> Vec<(String, String)> {
    vec![(RP.into(), ORIGIN.into()), ("localhost".into(), "http://localhost:8788".into())]
}

fn passkey_client(scope: &str) -> (String, String) {
    (PASSKEY.into(), format!("passkey:{scope}"))
}

/// `exit_setup()` with passkeys switched on as an owner and a partner would, every step through its own method and
/// back-dated so that all of it is in force at `NOW_MS`: the vectors' two addresses (they wait the governance delay),
/// then `("passkey", "hana-home")` as an exit client (the governance delay again) and `passkey:s1` as a client of s1
/// (proposed by the scope's owner with no client proof; it waits the change delay).
/// The whole list on chain as `set_passkey_origins` wants it back: in force and waiting, sorted.
fn listed(c: &HanaSigner) -> Vec<(String, String)> {
    let view = c.get_passkey_config();
    let mut all: Vec<(String, String)> = view.origins.into_iter().chain(view.pending_origins.into_iter().map(|p| (p.rp_id, p.origin))).collect();
    all.sort();
    all
}

/// `set_passkey_origins` by a caller who read the list just before (what the staff command does).
fn set_origins(c: &mut HanaSigner, pairs: Vec<(String, String)>) {
    let expected = listed(c);
    c.set_passkey_origins(pairs, expected);
}

fn passkey_setup() -> HanaSigner {
    let mut c = exit_setup();
    ctx(ADMIN, NOW_MS - 2 * GOV_DELAY_MS);
    set_origins(&mut c, pairs());
    ctx(ADMIN, NOW_MS - GOV_DELAY_MS);
    c.set_exit_clients(vec![google(EXIT_G), (EMAIL.into(), EXIT_E.into()), (PASSKEY.into(), HOME.into())]);
    ctx(ALICE, NOW_MS - DELAY_MS);
    let id = c.propose_change("s1".into(), OwnerAuth::Near, Change::AddClient { provider: PASSKEY.into(), aud: "passkey:s1".into() }, None);
    ctx(ANYONE, NOW_MS);
    c.execute_change("s1".into(), id);
    assert_eq!(c.get_passkey_config(), PasskeyConfigView { origins: pairs(), pending_origins: vec![] });
    assert_eq!(c.scope_for_client(PASSKEY.into(), "passkey:s1".into()), Some("s1".into()));
    assert!(c.get_config().exit_clients.contains(&(PASSKEY.into(), HOME.into())));
    c
}

// ===================================================================================================================
// A mocked chain per call, as the runtime runs one receipt
// ===================================================================================================================

fn chain(caller: &str, ms: u64, deposit: NearToken, storage: HashMap<Vec<u8>, Vec<u8>>) {
    env::set_blockchain_interface(near_sdk::MockedBlockchain::new(
        vm_context(caller, ms, deposit),
        near_sdk::test_vm_config(),
        near_sdk::RuntimeFeesConfig::test(),
        vec![],
        storage,
        Default::default(),
        None,
    ));
}

/// `as_receipt` for any caller, time and deposit: runs `call` on `c` as one receipt. A panic restores storage as the
/// runtime reverts a failed receipt, and its message is returned; after a success the call's logs and receipts are
/// there to read.
fn receipt(c: HanaSigner, caller: &str, ms: u64, deposit: NearToken, call: impl FnOnce(&mut HanaSigner)) -> (HanaSigner, Option<String>) {
    env::state_write(&c);
    drop(c);
    let before = near_sdk::mock::with_mocked_blockchain(|b| b.take_storage());
    chain(caller, ms, deposit, before.clone());
    let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let mut c: HanaSigner = env::state_read().expect("contract state");
        call(&mut c);
        env::state_write(&c);
    }));
    let err = outcome.err().map(panic_msg).map(|message| plain(&message));
    if err.is_some() {
        chain(caller, ms, deposit, before);
    }
    (env::state_read().expect("contract state"), err)
}

/// The text a call panicked with. `env::panic_str` (how a passkey refusal is raised: the text and nothing else, no
/// source location) reaches a unit test wrapped by the mocked host as `…GuestPanic { panic_msg: "<text>" }…`; a Rust
/// `assert!` reaches it as the text itself. On a chain both arrive as the receipt's failure text (the sandbox tests).
fn plain(message: &str) -> String {
    const OPEN: &str = "GuestPanic { panic_msg: \"";
    match (message.find(OPEN), message.rfind("\" })")) {
        (Some(start), Some(end)) if start + OPEN.len() <= end => message[start + OPEN.len()..end].to_string(),
        _ => message.to_string(),
    }
}

/// Every storage entry, the root struct included.
fn storage_of(c: HanaSigner) -> (HanaSigner, HashMap<Vec<u8>, Vec<u8>>) {
    env::state_write(&c);
    drop(c);
    let storage = near_sdk::mock::with_mocked_blockchain(|b| b.take_storage());
    chain(ANYONE, NOW_MS, ZERO, storage.clone());
    (env::state_read().expect("contract state"), storage)
}

// ===================================================================================================================
// A test passkey
// ===================================================================================================================

enum Secret {
    Es(P256Key),
    Rs(&'static crate::test_rsa::TestRsaKey),
}

struct Passkey {
    secret: Secret,
    cred: [u8; 32],
}

/// A proof's claims and statements; `Passkey::proof` signs them as a real authenticator would.
#[derive(Clone)]
struct Claims {
    registering: bool,
    aud: String,
    expires_at_ms: u64,
    nonce: [u8; 32],
    rp_id: String,
    origin: String,
}

impl Passkey {
    /// An ES256 test passkey: the private scalar is a hash of the seed. Never a real key.
    fn es(seed: u8) -> Passkey {
        let scalar = env::sha256_array([b"hana-id test passkey ".as_slice(), &[seed]].concat());
        Passkey { secret: Secret::Es(P256Key::from_slice(&scalar).expect("a scalar in range")), cred: env::sha256_array([b"cred ".as_slice(), &[seed]].concat()) }
    }

    /// An RS256 test passkey on `test_rsa.rs` key `index`.
    fn rs(index: usize) -> Passkey {
        Passkey { secret: Secret::Rs(rk(index)), cred: env::sha256_array([b"rsa cred ".as_slice(), &[index as u8]].concat()) }
    }

    /// The public key in the identity rule's form.
    fn key(&self) -> PasskeyKey {
        match &self.secret {
            Secret::Es(key) => PasskeyKey { alg: ALG_ES256, key: key.verifying_key().to_encoded_point(true).as_bytes().to_vec() },
            Secret::Rs(key) => {
                let n = key.n.to_bytes_be();
                assert_eq!(n.len(), 256);
                PasskeyKey { alg: ALG_RS256, key: [&256u32.to_le_bytes()[..], &n, &3u32.to_le_bytes()[..], &[1, 0, 1]].concat() }
            }
        }
    }

    fn key_id(&self) -> [u8; 32] {
        self.key().id()
    }

    fn sub(&self) -> String {
        self.key().sub()
    }

    fn sign(&self, message: &[u8]) -> Vec<u8> {
        match &self.secret {
            Secret::Es(key) => {
                let sig: Signature = key.sign(message);
                sig.normalize_s().unwrap_or(sig).to_bytes().to_vec()
            }
            Secret::Rs(key) => key.sign(message),
        }
    }

    fn proof(&self, claims: &Claims) -> String {
        let form = if claims.registering { Form::Registering { key: self.key(), cred: self.cred } } else { Form::Ordinary { cred: self.cred, key_id: self.key_id() } };
        let mut proof = Proof { form, reserved: [0; 32], aud: claims.aud.clone(), expires_at_ms: claims.expires_at_ms, nonce: claims.nonce, auth_data: vec![], client_data: vec![], sig: vec![] };
        let challenge = wa::b64url(&crate::webauthn::challenge(&proof));
        proof.client_data = format!(r#"{{"type":"webauthn.get","challenge":"{challenge}","origin":"{}","crossOrigin":false}}"#, claims.origin).into_bytes();
        // SHA-256(rp_id) ‖ flags (user present, user verified) ‖ sign counter.
        proof.auth_data = [&env::sha256(claims.rp_id.as_bytes())[..], &[0x05, 0, 0, 0, 0]].concat();
        proof.sig = self.sign(&[&proof.auth_data[..], &env::sha256(&proof.client_data)[..]].concat());
        wa::text_of(&wa::encode(&proof))
    }
}

/// What a session's nonce commits to (salt `SALT`, signer `ME`).
#[derive(Clone, Copy)]
struct Sess {
    scope: &'static str,
    seed: u8,
    expires_at_ms: u64,
    max_uses: u32,
    key_index: u32,
}

/// The vectors' session: s1, key 7, `EXPIRES_MS`, 3 uses, key index 0.
fn sess(seed: u8) -> Sess {
    Sess { scope: "s1", seed, expires_at_ms: EXPIRES_MS, max_uses: 3, key_index: 0 }
}

impl Sess {
    fn preimage(&self) -> Vec<u8> {
        let key = pk(self.seed);
        sessions::session_nonce_preimage(&SessionCommitment {
            signer: ME,
            scope_id: self.scope,
            session_public_key: &key,
            expires_at_ms: self.expires_at_ms,
            key_index: self.key_index,
            max_uses: self.max_uses,
            salt: &SALT,
        })
    }

    fn nonce(&self) -> [u8; 32] {
        env::sha256_array(self.preimage())
    }

    /// Claims of a proof for this session in its scope's own passkey client, ending 10 minutes after `NOW_MS`.
    fn claims(&self, registering: bool) -> Claims {
        Claims { registering, aud: format!("passkey:{}", self.scope), expires_at_ms: NOW_MS + 600_000, nonce: self.nonce(), rp_id: RP.into(), origin: ORIGIN.into() }
    }
}

/// `create_session_and_derive` with a passkey proof, signed by the session key as the vault signs it: counter 1 over
/// the passkey CKD payload, which covers the proof's exact text.
fn login_call(proof: &str, s: Sess) -> impl FnOnce(&mut HanaSigner) + '_ {
    move |c| {
        let sig = session_sig(s.seed, 1, &passkey_ckd_request_bytes(&env::sha256_array(proof.as_bytes()), PK1, PK2, None));
        let _ = c.create_session_and_derive(proof.to_string(), s.scope.into(), pk(s.seed), s.expires_at_ms, SALT.to_vec(), s.key_index, s.max_uses, sig, PK1.into(), PK2.into(), None, None);
    }
}

/// A bare `create_session` with a passkey proof: counter 0 over the passkey proof-of-possession payload.
fn open_call(proof: &str, s: Sess) -> impl FnOnce(&mut HanaSigner) + '_ {
    move |c| {
        let sig = session_sig(s.seed, 0, &passkey_create_proof_bytes(&s.nonce(), &env::sha256_array(proof.as_bytes())));
        c.create_session(proof.to_string(), s.scope.into(), pk(s.seed), s.expires_at_ms, SALT.to_vec(), s.key_index, s.max_uses, sig);
    }
}

/// A relayed passkey login at `NOW_MS` (the relayer is a sponsor and attaches nothing).
fn login_now(c: HanaSigner, proof: &str, s: Sess) -> (HanaSigner, Option<String>) {
    receipt(c, RELAYER, NOW_MS, ZERO, login_call(proof, s))
}

fn open_now(c: HanaSigner, proof: &str, s: Sess) -> (HanaSigner, Option<String>) {
    receipt(c, RELAYER, NOW_MS, ZERO, open_call(proof, s))
}

/// Registers `passkey` in s1 with session key `seed` and derives once: the passkey has a record and a wallet.
fn signed_up(c: HanaSigner, passkey: &Passkey, seed: u8) -> HanaSigner {
    let (c, err) = login_now(c, &passkey.proof(&sess(seed).claims(true)), sess(seed));
    assert_eq!(err, None);
    c
}

/// For a call made only for its panic.
fn ignore<T>(_: T) {}

fn refusal(code: &str) -> Refusal {
    *Refusal::ALL.iter().find(|r| r.code() == code).unwrap_or_else(|| panic!("no refusal {code}"))
}

fn is_passkey_refusal(message: &str) -> bool {
    Refusal::ALL.iter().any(|r| r.message() == message)
}

/// White box: the records the vectors assume, written straight into the map (no vector holds the private keys, so
/// they can't be registered through a proof for another session).
fn with_vector_records(mut c: HanaSigner, v: &ProofVectors) -> HanaSigner {
    for (place, key) in &v.records {
        c.passkeys.insert(*place, PasskeyRecord { alg: key.alg, key: key.key.clone() });
    }
    c
}

fn record_of(c: &HanaSigner, passkey: &Passkey) -> Option<PasskeyView> {
    c.get_passkey(hex(&passkey.cred), hex(&passkey.key_id()))
}

fn mpc_paths() -> Vec<String> {
    get_created_receipts()
        .iter()
        .flat_map(|r| r.actions.iter())
        .filter_map(|a| match a {
            MockAction::FunctionCallWeight { method_name, args, .. } if method_name == b"request_app_private_key" => {
                let args: Value = serde_json::from_slice(args).unwrap();
                Some(args["request"]["derivation_path"].as_str().unwrap().to_string())
            }
            _ => None,
        })
        .collect()
}

// ===================================================================================================================
// A passkey opens a wallet: the shared vectors, end to end (checklist 1 to 7, 13)
// ===================================================================================================================

#[test]
fn the_vectors_sign_up_opens_the_passkey_path_records_the_key_and_asks_the_mpc_for_that_path() {
    let v = ProofVectors::load();
    let p = &v.file["payloads"];
    let (proof, sig) = (wa::s(&p["ckd"], "proof").to_string(), wa::bytes_of(&p["ckd"], "signature_seed7_hex"));
    let (pk1, pk2) = (wa::s(p, "pk1").to_string(), wa::s(p, "pk2").to_string());
    assert_eq!(wa::bytes_of(p, "session_public_key_hex"), pk(7));
    let (c, err) = receipt(passkey_setup(), RELAYER, NOW_MS, ZERO, |c| {
        let _ = c.create_session_and_derive(proof.clone(), "s1".into(), pk(7), EXPIRES_MS, SALT.to_vec(), 0, 3, sig, pk1, pk2, None, None);
    });
    assert_eq!(err, None);
    // The path: the scope, the reserved provider, the hex fingerprint of the key the signature verified under.
    let path = format!("s1#passkey#{VECTOR_SUB}#0");
    assert_eq!(c.get_session(pk(7)), Some(Session { path: path.clone(), scope_id: "s1".into(), expires_at_ms: EXPIRES_MS, max_uses: 3, used: 1 }));
    assert_eq!(mpc_paths(), vec![path]);
    // The record, under the cred and key_id of the verified result, and its event (the cred and the algorithm only).
    let first = v.first("registering", ALG_ES256);
    let (cred, key) = (wa::s(&first["expect"], "cred"), wa::s(&first["expect"], "public_key"));
    assert_eq!(c.get_passkey(cred.into(), VECTOR_SUB.into()), Some(PasskeyView { alg: 1, key: key.into() }));
    assert_eq!(events_named("passkey_recorded"), vec![json!({"cred": cred, "alg": 1})]);
    assert!(!get_logs().iter().any(|l| l.contains(VECTOR_SUB)), "no event carries the sub");
    // The wallet mark of that identity.
    assert!(c.opened.contains(&ik("s1", PASSKEY, VECTOR_SUB)));
    // A sponsored caller attached nothing and nothing was sent back.
    assert_eq!(transfers(), vec![]);
}

#[test]
fn the_passkey_payloads_are_byte_for_byte_the_typescript_sides() {
    let v = ProofVectors::load();
    let p = &v.file["payloads"];
    let (pk1, pk2, link) = (wa::s(p, "pk1"), wa::s(p, "pk2"), wa::s(p, "link_jwt"));
    let proof_hash = |name: &str| env::sha256_array(wa::s(&p[name], "proof").as_bytes());
    let cases = [
        ("ckd", 1u64, passkey_ckd_request_bytes(&proof_hash("ckd"), pk1, pk2, None)),
        ("ckd_with_backup", 1, passkey_ckd_request_bytes(&proof_hash("ckd_with_backup"), pk1, pk2, Some(link))),
        ("create", 0, passkey_create_proof_bytes(&sess(7).nonce(), &proof_hash("create"))),
    ];
    for (name, counter, payload) in cases {
        assert_eq!(hex(&payload), wa::s(&p[name], "preimage_hex"), "{name}");
        assert_eq!(p[name]["counter"], json!(counter), "{name}");
        assert_eq!(hex(&session_message_bytes(counter, &payload)), wa::s(&p[name], "session_message_hex"), "{name}");
        assert_eq!(hex(&session_sig(7, counter, &payload)), wa::s(&p[name], "signature_seed7_hex"), "{name}");
    }
    // The two forms of the CKD payload differ in the byte after the proof's hash, so neither reads as the other.
    let (plain, backed) = (passkey_ckd_request_bytes(&[7; 32], "a", "b", None), passkey_ckd_request_bytes(&[7; 32], "a", "b", Some("t")));
    let at = crate::sessions::CKD_PASSKEY_PREFIX.len() + 32;
    assert_eq!((plain[at], backed[at], backed.len() - plain.len()), (0, 1, 32));
    // And no passkey payload starts as a token session's payload does.
    assert!(!plain.starts_with(b"hana-id-ckd-v1:") && !ckd_request_bytes("a", "b").starts_with(crate::sessions::CKD_PASSKEY_PREFIX));
}

#[test]
fn the_vectors_later_sign_in_opens_a_bare_session_and_writes_nothing() {
    let v = ProofVectors::load();
    let p = &v.file["payloads"]["create"];
    let (proof, sig) = (wa::s(p, "proof").to_string(), wa::bytes_of(p, "signature_seed7_hex"));
    let (c, before) = storage_of(with_vector_records(passkey_setup(), &v));
    let (c, err) = receipt(c, RELAYER, NOW_MS, ZERO, |c| {
        c.create_session(proof.clone(), "s1".into(), pk(7), EXPIRES_MS, SALT.to_vec(), 0, 3, sig);
    });
    assert_eq!(err, None);
    assert_eq!(c.get_session(pk(7)), Some(Session { path: format!("s1#passkey#{VECTOR_SUB}#0"), scope_id: "s1".into(), expires_at_ms: EXPIRES_MS, max_uses: 3, used: 0 }));
    assert_eq!((mpc_paths(), events_named("passkey_recorded")), (vec![], vec![]));
    // An ordinary proof adds the session and its queue entry and nothing else: no record, no list entry.
    let (_, after) = storage_of(c);
    let added: Vec<u8> = after.keys().filter(|k| !before.contains_key(*k)).map(|k| k[0]).collect();
    let mut added = added;
    added.sort();
    let tag = |key: StorageKey| near_sdk::borsh::to_vec(&key).unwrap()[0];
    assert_eq!(added, vec![tag(StorageKey::Sessions), tag(StorageKey::SessionQueue)]);
}

#[test]
fn every_accepted_vector_passes_the_verifier_and_then_meets_the_contracts_own_checks() {
    // The contract hands the verifier what the vectors' context says (the block time, the pairs in their order, its
    // own records), so each accepted proof verifies; what happens next is the contract's: the registry and the nonce.
    let v = ProofVectors::load();
    let session_nonce = hex(&sess(7).nonce());
    let mut outcomes = HashMap::new();
    for a in v.accepted() {
        let (aud, nonce) = (wa::s(&a["fields"], "aud"), wa::s(&a["fields"], "nonce"));
        let expected = if aud == HOME {
            Some("Exit session expiry must be within 30 minutes") // an exit client: the vectors' session is an hour long
        } else if aud != "passkey:s1" {
            Some("Token is for an unregistered app")
        } else if nonce != session_nonce {
            Some("Token nonce doesn't commit to this session")
        } else {
            None
        };
        let c = with_vector_records(passkey_setup(), &v);
        let (c, err) = open_now(c, wa::s(a, "proof"), sess(7));
        assert_eq!(err.as_deref(), expected, "{}", wa::s(a, "label"));
        assert_eq!(c.get_session(pk(7)).is_some(), expected.is_none());
        *outcomes.entry(expected).or_insert(0) += 1;
    }
    // Each kind is there, so each branch above was taken.
    assert!(outcomes[&None] >= 20 && outcomes.len() == 4, "{outcomes:?}");
}

#[test]
fn every_refused_vector_panics_with_exactly_its_refusals_message() {
    let v = ProofVectors::load();
    let mut seen = std::collections::BTreeSet::new();
    let (mut c, before) = storage_of(with_vector_records(passkey_setup(), &v));
    for r in wa::list(&v.file, "refused") {
        let (label, proof) = (wa::s(r, "label"), wa::s(r, "proof"));
        let expected = refusal(wa::s(r, "refusal"));
        // Two cases are judged at a later block time (the proof's last moment and after).
        let now_ms = r["now_ms"].as_u64().unwrap_or(NOW_MS);
        let (after, err) = receipt(c, RELAYER, now_ms, ZERO, open_call(proof, sess(7)));
        c = after;
        let err = err.unwrap_or_else(|| panic!("accepted: {label}"));
        if proof.starts_with("passkey:") {
            assert_eq!(err, expected.message(), "{label}");
            seen.insert(expected.code());
        } else {
            // Not a passkey proof by its first bytes: it is read as a token and refused as one, never by the verifier.
            assert_eq!(expected, Refusal::TextPrefix, "{label}");
            assert!(!is_passkey_refusal(&err), "{label}: {err}");
        }
    }
    // Nothing a refused proof did is left.
    assert_eq!(storage_of(c).1, before);
    // Every refusal came out of the contract as its own text, but three no proof can cause: the prefix one (a text
    // without the prefix is a token to the funnel), a key of the wrong length (a proof's key field has its
    // algorithm's length by its byte form), and a record that is not its place's key (next test).
    let unreachable = [Refusal::TextPrefix, Refusal::KeyLength, Refusal::RecordMismatch];
    let all: std::collections::BTreeSet<&str> = Refusal::ALL.iter().filter(|r| !unreachable.contains(r)).map(|r| r.code()).collect();
    assert_eq!(seen, all);
}

#[test]
fn a_record_that_is_not_its_places_key_is_refused_and_never_used() {
    // White box: no method can write such a record (the place is worked out from the key that is written). Were one
    // there, the verifier is handed it as it is and refuses: the contract adds no trust of its own to a record.
    let (key, other) = (Passkey::es(1), Passkey::es(2));
    let mut c = passkey_setup();
    c.passkeys.insert((key.cred, key.key_id()), PasskeyRecord { alg: 1, key: other.key().key });
    // The proof of the key the place names, and a proof signed by the key that sits there.
    let (c, err) = login_now(c, &key.proof(&sess(8).claims(false)), sess(8));
    assert_eq!(err.as_deref(), Some(Refusal::RecordMismatch.message()));
    // The key that sits there, under that cred: its own place (cred, its key_id) holds nothing.
    let squatter = Passkey { cred: key.cred, ..Passkey::es(2) };
    let (_, err) = login_now(c, &squatter.proof(&sess(8).claims(false)), sess(8));
    assert_eq!(err.as_deref(), Some(Refusal::NoRecord.message()));
}

// ===================================================================================================================
// Checklist 1: the time is the block's
// ===================================================================================================================

#[test]
fn a_proof_is_judged_by_the_block_time_at_both_ends() {
    let key = Passkey::es(1);
    // A session an hour and a half long, so that the session's own bounds never decide here.
    let s = Sess { expires_at_ms: NOW_MS + 2 * HOUR_MS, ..sess(8) };
    let proof = key.proof(&Claims { expires_at_ms: NOW_MS + HOUR_MS, ..s.claims(true) });
    let at = |ms: u64| receipt(passkey_setup(), RELAYER, ms, ZERO, login_call(&proof, s)).1;
    // One millisecond before the proof may exist (it ends more than an hour ahead), then the first allowed.
    assert_eq!(at(NOW_MS - 1).as_deref(), Some(Refusal::ExpiresTooFar.message()));
    assert_eq!(at(NOW_MS), None);
    // Its last millisecond, then expired.
    assert_eq!(at(NOW_MS + HOUR_MS - 1), None);
    assert_eq!(at(NOW_MS + HOUR_MS).as_deref(), Some(Refusal::Expired.message()));
    assert_eq!(Refusal::Expired.message(), "The passkey proof has expired");
}

// ===================================================================================================================
// Checklist 2 and 11: the pairs, their order, their timelock
// ===================================================================================================================

#[test]
fn a_proof_is_checked_against_the_pairs_in_force_and_only_those() {
    let key = Passkey::es(1);
    let proof = key.proof(&sess(8).claims(true));
    let local = key.proof(&Claims { rp_id: "localhost".into(), origin: "http://localhost:8788".into(), ..sess(8).claims(true) });
    // Both pairs in force: each address signs in for its own domain.
    assert_eq!(login_now(passkey_setup(), &proof, sess(8)).1, None);
    assert_eq!(login_now(passkey_setup(), &local, sess(8)).1, None);
    // The domain of one pair with the address of the other is no pair (the order (rp_id, origin) matters: a list
    // handed over as (origin, rp_id) would match nothing).
    let crossed = key.proof(&Claims { rp_id: "localhost".into(), ..sess(8).claims(true) });
    assert_eq!(login_now(passkey_setup(), &crossed, sess(8)).1.as_deref(), Some(Refusal::RpIdHash.message()));
    // A pair removed stops working at once.
    let mut c = passkey_setup();
    ctx(ADMIN, NOW_MS);
    set_origins(&mut c, vec![pairs()[1].clone()]);
    assert_eq!(login_now(c, &proof, sess(8)).1.as_deref(), Some(Refusal::ClientDataOrigin.message()));
    let mut c = passkey_setup();
    ctx(ADMIN, NOW_MS);
    set_origins(&mut c, vec![]);
    assert_eq!(login_now(c, &local, sess(8)).1.as_deref(), Some(Refusal::ClientDataOrigin.message()));
}

#[test]
fn a_new_passkey_address_counts_only_after_the_governance_delay_whoever_applies_it() {
    let key = Passkey::es(1);
    let (rp, origin) = ("auth.example".to_string(), "https://login.auth.example".to_string());
    let s = Sess { expires_at_ms: NOW_MS + 3 * HOUR_MS, ..sess(8) };
    let proof_at = |ms: u64| key.proof(&Claims { origin: origin.clone(), expires_at_ms: ms + 600_000, ..s.claims(true) });
    let mut c = passkey_setup();
    ctx(ADMIN, NOW_MS);
    set_origins(&mut c, [pairs(), vec![(rp.clone(), origin.clone())]].concat());
    let pending = PendingPasskeyOrigin { rp_id: rp.clone(), origin: origin.clone(), effective_at_ms: NOW_MS + GOV_DELAY_MS };
    assert_eq!(c.get_passkey_config(), PasskeyConfigView { origins: pairs(), pending_origins: vec![pending.clone()] });
    assert_eq!(
        events_named("passkey_origins_set"),
        vec![json!({"origins": [[RP, ORIGIN], ["localhost", "http://localhost:8788"]], "pending_origins": [{"rp_id": rp, "origin": origin, "effective_at_ms": NOW_MS + GOV_DELAY_MS}]})]
    );
    // Waiting: refused one millisecond before its time. The pairs in force keep working (a waiting pair is an
    // addition, it replaces nothing).
    let last = NOW_MS + GOV_DELAY_MS - 1;
    let (c, err) = receipt(c, RELAYER, last, ZERO, login_call(&proof_at(last), s));
    assert_eq!(err.as_deref(), Some(Refusal::ClientDataOrigin.message()));
    let old = key.proof(&Claims { expires_at_ms: last + 600_000, ..s.claims(true) });
    let (c, err) = receipt(c, RELAYER, last, ZERO, login_call(&old, s));
    assert_eq!(err, None);
    // At its time it counts, with nobody having applied it: the stored lists are as they were.
    assert_eq!((c.passkey_origins.clone(), c.pending_passkey_origins.clone()), (pairs(), vec![pending]));
    let s9 = Sess { seed: 9, ..s };
    let due = NOW_MS + GOV_DELAY_MS;
    let late = key.proof(&Claims { origin: origin.clone(), expires_at_ms: due + 600_000, ..s9.claims(false) });
    let (mut c, err) = receipt(c, RELAYER, due, ZERO, login_call(&late, s9));
    assert_eq!(err, None);
    ctx(ANYONE, due);
    let all = [pairs(), vec![(rp, origin)]].concat();
    assert_eq!(c.get_passkey_config(), PasskeyConfigView { origins: all.clone(), pending_origins: vec![] });
    // Applying it (anyone may) moves it into the stored list and changes nothing anyone can see.
    c.apply_matured_config(due);
    assert_eq!((c.passkey_origins.clone(), c.pending_passkey_origins.clone()), (all.clone(), vec![]));
    assert_eq!(c.get_passkey_config(), PasskeyConfigView { origins: all, pending_origins: vec![] });
}

#[test]
fn set_passkey_origins_is_refused_when_the_list_is_not_the_one_its_caller_read() {
    const CHANGED: &str = "The passkey addresses changed since they were read";
    let extra = |n: u8| (RP.to_string(), format!("https://a{n}.auth.example"));
    let both = pairs(); // in force, already sorted: auth.example, then localhost
    assert_eq!(listed(&passkey_setup()), both);

    // Two owner calls written from the same reading (two council proposals): the first adds a1, the second a2. The
    // second runs after the first and would drop a1, which nobody named. It is refused and changes nothing.
    let mut c = passkey_setup();
    ctx(ADMIN, NOW_MS);
    c.set_passkey_origins(vec![both[0].clone(), both[1].clone(), extra(1)], both.clone());
    let after_first = c.get_passkey_config();
    let (mut c, before) = storage_of(c);
    ctx(ADMIN, NOW_MS + 1000);
    expect_panic(CHANGED, || c.set_passkey_origins(vec![both[0].clone(), both[1].clone(), extra(2)], both.clone()));
    let (mut c, unchanged) = storage_of(restore(&before));
    assert_eq!(unchanged, before);
    ctx(ADMIN, NOW_MS + 1000);
    assert_eq!(c.get_passkey_config(), after_first);
    // Written again from a fresh reading, it goes through and keeps a1 with its time.
    let read = listed(&c);
    assert_eq!(read, vec![extra(1), both[0].clone(), both[1].clone()]);
    c.set_passkey_origins(vec![both[0].clone(), both[1].clone(), extra(1), extra(2)], read.clone());
    let waiting: Vec<(String, u64)> = c.get_passkey_config().pending_origins.iter().map(|p| (p.origin.clone(), p.effective_at_ms)).collect();
    assert_eq!(waiting, vec![(extra(1).1, NOW_MS + GOV_DELAY_MS), (extra(2).1, NOW_MS + 1000 + GOV_DELAY_MS)]);

    // A removal in between refuses a call written before it, too (it would add the removed pair back, to wait).
    let mut c = passkey_setup();
    ctx(ADMIN, NOW_MS);
    c.set_passkey_origins(vec![both[0].clone()], both.clone());
    expect_panic(CHANGED, || c.set_passkey_origins(vec![both[0].clone(), both[1].clone(), extra(1)], both.clone()));
    assert_eq!(listed(&c), vec![both[0].clone()]);

    // The list exactly, in its one order: anything else is refused, whatever `pairs` says (the empty list, the
    // emergency stop, included).
    let mut c = passkey_setup();
    ctx(ADMIN, NOW_MS);
    for wrong in [
        vec![],
        vec![both[0].clone()],
        vec![both[1].clone(), both[0].clone()],
        vec![both[0].clone(), both[0].clone(), both[1].clone()],
        vec![both[0].clone(), both[1].clone(), extra(1)],
        vec![both[0].clone(), ("localhost".to_string(), "http://localhost:8789".to_string())],
    ] {
        for pairs in [vec![], both.clone()] {
            let wrong = wrong.clone();
            expect_panic(CHANGED, || c.set_passkey_origins(pairs, wrong));
        }
    }
    assert_eq!(listed(&c), both);
    // The owner check still comes first, and a list with a fault is refused for the fault when `expected` is right.
    ctx(MALLORY, NOW_MS);
    expect_panic("Only the owner can do this", || c.set_passkey_origins(vec![], vec![]));
    ctx(ADMIN, NOW_MS);
    expect_panic("Duplicate passkey address", || c.set_passkey_origins(vec![extra(1), extra(1)], both.clone()));

    // Whether a pair is in force or still waiting is not compared: a call written while a1 waited runs after a1
    // came into force.
    let mut c = passkey_setup();
    ctx(ADMIN, NOW_MS);
    c.set_passkey_origins(vec![both[0].clone(), both[1].clone(), extra(1)], both.clone());
    let read = listed(&c);
    ctx(ADMIN, NOW_MS + GOV_DELAY_MS + 1);
    assert_eq!(c.get_passkey_config().pending_origins, vec![]);
    c.set_passkey_origins(vec![both[0].clone(), extra(1)], read);
    assert_eq!(c.get_passkey_config(), PasskeyConfigView { origins: vec![both[0].clone(), extra(1)], pending_origins: vec![] });
    // And an empty list is read as an empty list.
    c.set_passkey_origins(vec![], listed(&c));
    c.set_passkey_origins(vec![extra(3)], vec![]);
    assert_eq!(listed(&c), vec![extra(3)]);
}

#[test]
fn set_passkey_origins_drops_at_once_keeps_waiting_times_and_is_the_owners() {
    let extra = |n: u8| (RP.to_string(), format!("https://a{n}.auth.example"));
    let mut c = passkey_setup();
    ctx(ADMIN, NOW_MS);
    set_origins(&mut c, vec![pairs()[0].clone(), extra(1)]);
    // Dropped at once: the localhost pair. Kept: the first. New: a1, waiting.
    assert_eq!(c.get_passkey_config().origins, vec![pairs()[0].clone()]);
    let waiting = |c: &HanaSigner| c.get_passkey_config().pending_origins.iter().map(|p| (p.origin.clone(), p.effective_at_ms)).collect::<Vec<_>>();
    assert_eq!(waiting(&c), vec![(extra(1).1, NOW_MS + GOV_DELAY_MS)]);
    // A later call that still lists a1 does not restart its wait; a2 gets its own.
    ctx(ADMIN, NOW_MS + 1000);
    set_origins(&mut c, vec![pairs()[0].clone(), extra(1), extra(2)]);
    assert_eq!(waiting(&c), vec![(extra(1).1, NOW_MS + GOV_DELAY_MS), (extra(2).1, NOW_MS + 1000 + GOV_DELAY_MS)]);
    // A waiting pair that is dropped is gone, and listing it again starts a new wait.
    set_origins(&mut c, vec![pairs()[0].clone(), extra(2)]);
    assert_eq!(waiting(&c), vec![(extra(2).1, NOW_MS + 1000 + GOV_DELAY_MS)]);
    ctx(ADMIN, NOW_MS + 2000);
    set_origins(&mut c, vec![pairs()[0].clone(), extra(2), extra(1)]);
    assert_eq!(waiting(&c), vec![(extra(2).1, NOW_MS + 1000 + GOV_DELAY_MS), (extra(1).1, NOW_MS + 2000 + GOV_DELAY_MS)]);
    // They join the list in the order their times come, not the order of the call.
    ctx(ANYONE, NOW_MS + 2000 + GOV_DELAY_MS);
    assert_eq!(c.get_passkey_config().origins, vec![pairs()[0].clone(), extra(2), extra(1)]);
    // At most four pairs, no duplicate, the owner only; allowed while paused (dropping a pair is an emergency stop).
    ctx(ADMIN, NOW_MS + 2000);
    assert_eq!(MAX_PASSKEY_ORIGINS, 4);
    set_origins(&mut c, (1..=4).map(extra).collect());
    expect_panic("Too many passkey addresses", || set_origins(&mut c, (1..=5).map(extra).collect()));
    expect_panic("Duplicate passkey address", || set_origins(&mut c, vec![extra(1), extra(1)]));
    for other in [ALICE, RELAYER, WATCHDOG, ME] {
        ctx(other, NOW_MS + 2000);
        expect_panic("Only the owner can do this", || set_origins(&mut c, vec![]));
    }
    ctx(ADMIN, NOW_MS + 2000);
    c.pause();
    set_origins(&mut c, vec![]);
    assert_eq!(c.get_passkey_config(), PasskeyConfigView { origins: vec![], pending_origins: vec![] });
}

#[test]
fn a_passkey_address_has_one_shape() {
    const DOMAIN: &str = "Invalid passkey domain";
    const ADDRESS: &str = "A passkey address must be https, or http://localhost, with no path";
    const UNDER: &str = "A passkey address must be on its passkey domain or a name under it";
    let long_label = "a".repeat(63);
    let too_long_label = "a".repeat(64);
    let host_253 = format!("{}.{}.{}.{}", "a".repeat(63), "b".repeat(63), "c".repeat(63), "d".repeat(61));
    let host_254 = format!("{host_253}e");
    let accepted: Vec<(String, String)> = vec![
        ("auth.example".into(), "https://auth.example".into()),
        ("auth.example".into(), "https://auth.example:8443".into()),
        ("auth.example".into(), "https://login.auth.example".into()),
        ("auth.example".into(), "https://a.b.auth.example:1".into()),
        ("auth.example".into(), "https://x.auth.example:65535".into()),
        ("auth.example".into(), "https://auth.example:80".into()), // not https's own port
        ("xn--bcher-kva.example".into(), "https://xn--bcher-kva.example".into()),
        ("a-1.example".into(), "https://9.a-1.example".into()),
        ("localhost".into(), "http://localhost".into()),
        ("localhost".into(), "http://localhost:8788".into()),
        ("localhost".into(), "https://localhost".into()),
        ("localhost".into(), "http://localhost:443".into()), // not http's own port
        ("localhost".into(), "https://app.localhost:3000".into()),
        (format!("{long_label}.example"), format!("https://{long_label}.example")),
        (host_253.clone(), format!("https://{host_253}")),
    ];
    for (rp, origin) in &accepted {
        assert_eq!(origin_shape_problem(rp, origin), None, "({rp}, {origin})");
    }
    let refused: Vec<(String, String, &str)> = vec![
        // ---- the passkey domain ----
        ("".into(), "https://auth.example".into(), DOMAIN),
        ("example".into(), "https://example".into(), DOMAIN), // one label and not localhost
        ("Auth.example".into(), "https://auth.example".into(), DOMAIN),
        ("auth.example.".into(), "https://auth.example".into(), DOMAIN),
        (".auth.example".into(), "https://auth.example".into(), DOMAIN),
        ("auth..example".into(), "https://auth.example".into(), DOMAIN),
        ("-auth.example".into(), "https://auth.example".into(), DOMAIN),
        ("auth-.example".into(), "https://auth.example".into(), DOMAIN),
        ("auth_x.example".into(), "https://auth.example".into(), DOMAIN),
        ("bücher.example".into(), "https://auth.example".into(), DOMAIN),
        ("auth.example:443".into(), "https://auth.example".into(), DOMAIN),
        ("https://auth.example".into(), "https://auth.example".into(), DOMAIN),
        ("127.0.0.1".into(), "https://127.0.0.1".into(), DOMAIN),
        ("10.1".into(), "https://10.1".into(), DOMAIN),
        (format!("{too_long_label}.example"), "https://auth.example".into(), DOMAIN),
        (host_254.clone(), format!("https://{host_254}"), DOMAIN),
        // ---- the web address ----
        ("auth.example".into(), "http://auth.example".into(), ADDRESS),
        ("auth.example".into(), "http://localhost.auth.example".into(), ADDRESS),
        ("localhost".into(), "http://app.localhost".into(), ADDRESS), // http is for localhost itself
        ("auth.example".into(), "auth.example".into(), ADDRESS),
        ("auth.example".into(), "HTTPS://auth.example".into(), ADDRESS),
        ("auth.example".into(), "ftp://auth.example".into(), ADDRESS),
        ("auth.example".into(), "https://auth.example/".into(), ADDRESS),
        ("auth.example".into(), "https://auth.example/login".into(), ADDRESS),
        ("auth.example".into(), "https://auth.example?x=1".into(), ADDRESS),
        ("auth.example".into(), "https://auth.example#x".into(), ADDRESS),
        ("auth.example".into(), "https://user@auth.example".into(), ADDRESS),
        ("auth.example".into(), "https://Auth.example".into(), ADDRESS),
        ("auth.example".into(), "https://auth.example.".into(), ADDRESS),
        ("auth.example".into(), "https://auth.example:".into(), ADDRESS),
        ("auth.example".into(), "https://auth.example:443".into(), ADDRESS), // a browser never writes the scheme's port
        ("localhost".into(), "http://localhost:80".into(), ADDRESS),
        ("auth.example".into(), "https://auth.example:0".into(), ADDRESS),
        ("auth.example".into(), "https://auth.example:08443".into(), ADDRESS),
        ("auth.example".into(), "https://auth.example:65536".into(), ADDRESS),
        ("auth.example".into(), "https://auth.example:99999".into(), ADDRESS),
        ("auth.example".into(), "https://auth.example:123456".into(), ADDRESS),
        ("auth.example".into(), "https://auth.example:84a".into(), ADDRESS),
        ("auth.example".into(), "https://auth.example:8443:1".into(), ADDRESS),
        ("auth.example".into(), "https://auth.example:8443/".into(), ADDRESS),
        ("auth.example".into(), "https://".into(), ADDRESS),
        ("auth.example".into(), "https://*.auth.example".into(), ADDRESS),
        ("auth.example".into(), "https://[::1]".into(), ADDRESS),
        ("auth.example".into(), " https://auth.example".into(), ADDRESS),
        ("auth.example".into(), "https://auth.example ".into(), ADDRESS),
        // ---- the address is on the domain or under it ----
        ("auth.example".into(), "https://example".into(), UNDER),
        ("auth.example".into(), "https://other.example".into(), UNDER),
        ("auth.example".into(), "https://xauth.example".into(), UNDER), // ends with it, but not at a dot
        ("auth.example".into(), "https://auth.example.evil.example".into(), UNDER),
        ("login.auth.example".into(), "https://auth.example".into(), UNDER), // the parent is not under the child
        ("localhost".into(), "https://notlocalhost".into(), UNDER),
    ];
    let mut c = passkey_setup();
    for (rp, origin, problem) in &refused {
        assert_eq!(origin_shape_problem(rp, origin), Some(*problem), "({rp}, {origin})");
        // And through the method: one bad pair refuses the whole call, wherever it stands in the list.
        ctx(ADMIN, NOW_MS);
        expect_panic(problem, || set_origins(&mut c, vec![pairs()[0].clone(), (rp.clone(), origin.clone())]));
    }
    assert_eq!(c.get_passkey_config().origins, pairs());
}

// ===================================================================================================================
// Checklist 3 and 4: the reader is the contract's own storage; the record's write
// ===================================================================================================================

#[test]
fn an_ordinary_proof_needs_the_record_a_registering_proof_wrote() {
    let key = Passkey::es(1);
    let ordinary = key.proof(&sess(9).claims(false));
    // No record: refused, whatever else is right.
    let (c, err) = login_now(passkey_setup(), &ordinary, sess(9));
    assert_eq!(err.as_deref(), Some(Refusal::NoRecord.message()));
    assert_eq!(record_of(&c, &key), None);
    // The sign-up writes it; the same ordinary proof then signs in.
    let c = signed_up(c, &key, 8);
    assert_eq!(record_of(&c, &key), Some(PasskeyView { alg: 1, key: hex(&key.key().key) }));
    let (c, err) = login_now(c, &ordinary, sess(9));
    assert_eq!(err, None);
    assert_eq!(path_of(&c, 9), format!("s1#passkey#{}#0", key.sub()));
    assert_eq!(path_of(&c, 9), path_of(&c, 8));
    // A record under another cred is not this proof's record: the reader is asked for exactly (cred, key_id).
    let elsewhere = Passkey { cred: [0xee; 32], ..Passkey::es(1) };
    assert_eq!(elsewhere.key_id(), key.key_id());
    let (_, err) = login_now(c, &elsewhere.proof(&sess(10).claims(false)), sess(10));
    assert_eq!(err.as_deref(), Some(Refusal::NoRecord.message()));
}

#[test]
fn only_a_registering_proof_writes_and_what_is_written_never_changes() {
    let key = Passkey::es(1);
    let c = signed_up(passkey_setup(), &key, 8);
    assert_eq!(events_named("passkey_recorded"), vec![json!({"cred": hex(&key.cred), "alg": 1})]);
    let record = c.passkeys.get(&(key.cred, key.key_id())).cloned();
    assert_eq!(record, Some(PasskeyRecord { alg: 1, key: key.key().key }));
    let records = |storage: &HashMap<Vec<u8>, Vec<u8>>| -> Vec<(Vec<u8>, Vec<u8>)> {
        let tags: Vec<u8> = [StorageKey::Passkeys, StorageKey::RsaPasskeyCounts, StorageKey::RsaPasskeyList].iter().map(|k| near_sdk::borsh::to_vec(k).unwrap()[0]).collect();
        let mut found: Vec<_> = storage.iter().filter(|(k, _)| tags.contains(&k[0])).map(|(k, v)| (k.clone(), v.clone())).collect();
        found.sort();
        found
    };
    let (c, before) = storage_of(c);
    assert_eq!(records(&before).len(), 1);
    // A second registering proof of the same passkey (a retried sign-up) signs in and writes nothing: no event.
    let (c, err) = login_now(c, &key.proof(&sess(9).claims(true)), sess(9));
    assert_eq!((err, events_named("passkey_recorded")), (None, vec![]));
    // An ordinary proof writes nothing.
    let (c, err) = login_now(c, &key.proof(&sess(10).claims(false)), sess(10));
    assert_eq!((err, events_named("passkey_recorded")), (None, vec![]));
    let (c, after) = storage_of(c);
    assert_eq!(records(&after), records(&before));
    // The same key under another cred is another record (a key's holder may name any cred); the first is untouched.
    let twin = Passkey { cred: [0xee; 32], ..Passkey::es(1) };
    let (c, err) = login_now(c, &twin.proof(&sess(11).claims(true)), sess(11));
    assert_eq!(err, None);
    let (mut c, after) = storage_of(c);
    assert_eq!(records(&after).len(), 2);
    assert!(records(&before).iter().all(|entry| records(&after).contains(entry)));
    assert_eq!(path_of(&c, 11), path_of(&c, 8), "one key is one identity, under whatever cred");

    // White box: were another value ever under a place (it cannot be: the place is worked out from the key), a
    // registering proof would leave it exactly as it is.
    let other = Passkey::es(2);
    let squatter = PasskeyRecord { alg: 1, key: key.key().key };
    c.passkeys.insert((other.cred, other.key_id()), squatter.clone());
    let (c, _) = login_now(c, &other.proof(&sess(12).claims(true)), sess(12));
    assert_eq!(c.passkeys.get(&(other.cred, other.key_id())), Some(&squatter));
    assert_eq!(events_named("passkey_recorded"), Vec::<Value>::new());
}

#[test]
fn a_proof_whose_login_fails_leaves_no_record() {
    // The record is written in the receipt of its first use: a registering proof for a session the contract then
    // refuses (here another session key than its nonce names) records nothing.
    let key = Passkey::es(1);
    let (c, err) = login_now(passkey_setup(), &key.proof(&sess(8).claims(true)), sess(9));
    assert_eq!(err.as_deref(), Some("Token nonce doesn't commit to this session"));
    assert_eq!(record_of(&c, &key), None);
}

/// Three guards that their callers already cover today, each held on its own so it stays when a caller changes
/// (the mutation pass of 2026-12-09 found each could be removed with every other test passing).
#[test]
fn the_funnels_own_guards_hold_without_their_callers() {
    use crate::webauthn::Verified;
    let key = Passkey::es(0);
    // 1. `verify_session_proof` refuses a passkey proof on a paused contract by itself, before `open_session`'s own
    //    check is asked.
    let mut c = passkey_setup();
    let proof = key.proof(&sess(21).claims(true));
    ctx(RELAYER, NOW_MS);
    assert!(c.verify_session_proof(&proof).1.is_some());
    ctx(ADMIN, NOW_MS);
    c.pause();
    ctx(RELAYER, NOW_MS);
    expect_panic("Paused", || ignore(c.verify_session_proof(&proof)));

    // 2. `record_passkey` writes nothing for a result that is not a registering one, even where no record exists
    //    (the verifier never returns such a result without a record; this holds if it ever did).
    let mut c = passkey_setup();
    let k = key.key();
    let mut verified = Verified {
        registering: false,
        aud: "passkey:s1".into(),
        sub: key.sub(),
        nonce: [7; 32],
        expires_at_ms: NOW_MS + 1,
        key_id: k.id(),
        key: k,
        cred: key.cred,
        rp_id: RP.into(),
        origin: ORIGIN.into(),
        backup_eligible: false,
        backed_up: false,
    };
    ctx(RELAYER, NOW_MS);
    assert_eq!(c.record_passkey(&verified), 0);
    assert_eq!(record_of(&c, &key), None);
    assert_eq!(events_named("passkey_recorded"), Vec::<Value>::new());
    verified.registering = true;
    assert_eq!(c.record_passkey(&verified), 143);
    assert!(record_of(&c, &key).is_some());

    // 3. `get_rsa_passkeys` answers at most 100 a call, whatever `limit` says.
    let mut c = passkey_setup();
    let cred = [9u8; 32];
    for i in 0..(MAX_RSA_PASSKEYS_PAGE + 5) {
        c.rsa_passkey_list.insert((cred, i), [(i % 251) as u8; 32]);
    }
    c.rsa_passkey_counts.insert(cred, MAX_RSA_PASSKEYS_PAGE + 5);
    assert_eq!(MAX_RSA_PASSKEYS_PAGE, 100);
    assert_eq!(c.get_rsa_passkeys(hex(&cred), 0, u32::MAX).len(), 100);
    assert_eq!(c.get_rsa_passkeys(hex(&cred), 0, 101).len(), 100);
    assert_eq!(c.get_rsa_passkeys(hex(&cred), 0, 99).len(), 99);
    assert_eq!(c.get_rsa_passkeys(hex(&cred), 100, u32::MAX), (100..105u32).map(|i| hex(&[(i % 251) as u8; 32])).collect::<Vec<_>>());
}

#[test]
fn an_rsa_passkey_is_recorded_with_an_entry_in_its_creds_list() {
    let key = Passkey::rs(0);
    let cred = hex(&key.cred);
    let c = passkey_setup();
    assert_eq!(c.get_rsa_passkeys(cred.clone(), 0, 100), Vec::<String>::new());
    let c = signed_up(c, &key, 8);
    assert_eq!(events_named("passkey_recorded"), vec![json!({"cred": cred, "alg": 2})]);
    assert_eq!(path_of(&c, 8), format!("s1#passkey#{}#0", key.sub()));
    assert_eq!(record_of(&c, &key), Some(PasskeyView { alg: 2, key: hex(&key.key().key) }));
    assert_eq!(c.get_rsa_passkeys(cred.clone(), 0, 100), vec![key.sub()]);
    // The later sign-in, and a retried sign-up, add no entry.
    let (c, err) = login_now(c, &key.proof(&sess(9).claims(false)), sess(9));
    assert_eq!(err, None);
    let (c, err) = login_now(c, &key.proof(&sess(10).claims(true)), sess(10));
    assert_eq!(err, None);
    assert_eq!(c.get_rsa_passkeys(cred.clone(), 0, 100), vec![key.sub()]);
    // Other RSA keys under the same cred are appended, oldest first, and paged; an ES256 key under it has no entry.
    let mut c = c;
    let mut subs = vec![key.sub()];
    for (i, seed) in [(1usize, 11u8), (2, 12), (3, 13)] {
        let other = Passkey { cred: key.cred, ..Passkey::rs(i) };
        subs.push(other.sub());
        c = signed_up(c, &other, seed);
    }
    let c = signed_up(c, &Passkey { cred: key.cred, ..Passkey::es(5) }, 14);
    assert_eq!(c.get_rsa_passkeys(cred.clone(), 0, 100), subs);
    assert_eq!(c.get_rsa_passkeys(cred.clone(), 1, 2), subs[1..3].to_vec());
    assert_eq!(c.get_rsa_passkeys(cred.clone(), 3, u32::MAX), subs[3..].to_vec());
    assert_eq!(c.get_rsa_passkeys(cred.clone(), 4, 5), Vec::<String>::new());
    assert_eq!(c.get_rsa_passkeys(cred.clone(), u32::MAX, u32::MAX), Vec::<String>::new());
    assert_eq!(c.get_rsa_passkeys(cred.clone(), 0, 0), Vec::<String>::new());
    assert_eq!(c.get_rsa_passkeys(hex(&[1; 32]), 0, 100), Vec::<String>::new());
    assert_eq!(c.rsa_passkey_counts.get(&key.cred), Some(&4));
}

#[test]
fn the_passkey_views_take_64_lowercase_hex_characters() {
    let c = passkey_setup();
    let good = "ab".repeat(32);
    assert_eq!(c.get_passkey(good.clone(), good.clone()), None);
    for bad in ["".to_string(), "ab".repeat(31), "ab".repeat(33), "AB".repeat(32), format!("{}g", "a".repeat(63)), format!("0x{}", "a".repeat(62)), "é".repeat(32)] {
        expect_panic("cred and key_id are 64 lowercase hex characters", || drop(c.get_passkey(bad.clone(), good.clone())));
        expect_panic("cred and key_id are 64 lowercase hex characters", || drop(c.get_passkey(good.clone(), bad.clone())));
        expect_panic("cred and key_id are 64 lowercase hex characters", || drop(c.get_rsa_passkeys(bad.clone(), 0, 1)));
    }
}

// ===================================================================================================================
// Checklist 5, 6, 7, 9: the nonce, the app, the session key's signature, replay
// ===================================================================================================================

#[test]
fn a_proof_opens_only_the_session_its_nonce_names() {
    const NONCE: &str = "Token nonce doesn't commit to this session";
    let key = Passkey::es(1);
    let c = signed_up(passkey_setup(), &key, 20);
    let proof = key.proof(&sess(8).claims(false));
    let base = sess(8);
    // Each field of the session the nonce commits to, changed alone.
    let cases = [
        ("another session key", Sess { seed: 9, ..base }, NONCE),
        ("another expiry", Sess { expires_at_ms: EXPIRES_MS - 1, ..base }, NONCE),
        ("more uses", Sess { max_uses: 4, ..base }, NONCE),
        ("another key index", Sess { key_index: 1, ..base }, NONCE),
        // Another scope: the proof's aud is s1's client, which the registry ties to s1.
        ("another scope", Sess { scope: "s2", ..base }, "Token is for another app"),
    ];
    let mut c = c;
    for (what, s, expected) in cases {
        for bare in [false, true] {
            let (after, err) = if bare { open_now(c, &proof, s) } else { login_now(c, &proof, s) };
            c = after;
            assert_eq!(err.as_deref(), Some(expected), "{what}, bare {bare}");
            assert_eq!(c.get_session(pk(s.seed)), None);
        }
    }
    // Another salt.
    let (c, err) = receipt(c, RELAYER, NOW_MS, ZERO, |c| {
        let sig = session_sig(8, 0, &passkey_create_proof_bytes(&base.nonce(), &env::sha256_array(proof.as_bytes())));
        c.create_session(proof.clone(), "s1".into(), pk(8), EXPIRES_MS, vec![8; 16], 0, 3, sig);
    });
    assert_eq!(err.as_deref(), Some(NONCE));
    // Another deployment: the same call on a contract under another account name.
    let (_, state) = storage_of(c);
    CURRENT_ACCOUNT.with(|a| a.set(OTHER_ME));
    let (_, err) = receipt(restore(&state), RELAYER, NOW_MS, ZERO, login_call(&proof, base));
    CURRENT_ACCOUNT.with(|a| a.set(ME));
    assert_eq!(err.as_deref(), Some(NONCE));
    // And the session it does name.
    let (c, err) = login_now(restore(&state), &proof, base);
    assert_eq!(err, None);
    assert_eq!(c.get_session(pk(8)).unwrap().used, 1);
}

#[test]
fn a_proofs_aud_must_be_its_scopes_own_passkey_client() {
    let key = Passkey::es(1);
    let with_aud = |aud: &str, s: Sess| key.proof(&Claims { aud: aud.into(), ..s.claims(true) });
    // s2 has no passkey client: its would-be audience is no client at all.
    let s2 = Sess { scope: "s2", ..sess(8) };
    assert_eq!(login_now(passkey_setup(), &with_aud("passkey:s2", s2), s2).1.as_deref(), Some("Token is for an unregistered app"));
    // An audience of another kind of client of the scope is not a passkey client: the provider is part of the key.
    for aud in [A, "email:s1", "p:s1", "passkey:S1", "passkey:s1 ", "passkey:", "s1"] {
        assert_eq!(login_now(passkey_setup(), &with_aud(aud, sess(8)), sess(8)).1.as_deref(), Some("Token is for an unregistered app"), "{aud}");
    }
    // s1's client names s1 and nothing else, whatever scope the call names.
    assert_eq!(login_now(passkey_setup(), &with_aud("passkey:s1", s2), s2).1.as_deref(), Some("Token is for another app"));
    // The owner removes the client: passkeys are off for the app at once.
    let mut c = signed_up(passkey_setup(), &key, 20);
    ctx(ALICE, NOW_MS);
    c.remove_client("s1".into(), OwnerAuth::Near, PASSKEY.into(), "passkey:s1".into());
    assert_eq!(login_now(c, &key.proof(&sess(8).claims(false)), sess(8)).1.as_deref(), Some("Token is for an unregistered app"));
}

#[test]
fn the_session_key_signs_the_proofs_exact_text() {
    const BAD: &str = "Invalid session signature";
    let key = Passkey::es(1);
    let c = signed_up(passkey_setup(), &key, 20);
    let proof = key.proof(&sess(8).claims(false));
    let other = key.proof(&Claims { expires_at_ms: NOW_MS + 600_001, ..sess(8).claims(false) });
    let hash = |text: &str| env::sha256_array(text.as_bytes());
    let login_with = |c: HanaSigner, sig: Vec<u8>| {
        receipt(c, RELAYER, NOW_MS, ZERO, |c| {
            let _ = c.create_session_and_derive(proof.clone(), "s1".into(), pk(8), EXPIRES_MS, SALT.to_vec(), 0, 3, sig, PK1.into(), PK2.into(), None, None);
        })
    };
    let open_with = |c: HanaSigner, sig: Vec<u8>| {
        receipt(c, RELAYER, NOW_MS, ZERO, |c| {
            c.create_session(proof.clone(), "s1".into(), pk(8), EXPIRES_MS, SALT.to_vec(), 0, 3, sig);
        })
    };
    let nonce = sess(8).nonce();
    // The combined login: a token login's payload, another proof's hash, other app keys, the wrong counter, another
    // session key's signature, the backup form of the payload.
    let wrong_logins = [
        ckd_sig(8, 1, PK1, PK2),
        session_sig(8, 1, &passkey_ckd_request_bytes(&hash(&other), PK1, PK2, None)),
        session_sig(8, 1, &passkey_ckd_request_bytes(&hash(&proof), PK2, PK1, None)),
        session_sig(8, 0, &passkey_ckd_request_bytes(&hash(&proof), PK1, PK2, None)),
        session_sig(9, 1, &passkey_ckd_request_bytes(&hash(&proof), PK1, PK2, None)),
        session_sig(8, 1, &passkey_ckd_request_bytes(&hash(&proof), PK1, PK2, Some("x"))),
        session_sig(8, 1, &passkey_create_proof_bytes(&nonce, &hash(&proof))),
    ];
    let mut c = c;
    for (i, sig) in wrong_logins.into_iter().enumerate() {
        let (after, err) = login_with(c, sig);
        c = after;
        assert_eq!(err.as_deref(), Some(BAD), "login case {i}");
        assert_eq!(c.get_session(pk(8)), None);
    }
    // The bare session: a token session's proof of possession, another proof's hash, another session's preimage, the
    // login's payload.
    let wrong_opens = [
        session_sig(8, 0, &crate::sessions::create_proof_bytes(&nonce)),
        session_sig(8, 0, &passkey_create_proof_bytes(&nonce, &hash(&other))),
        session_sig(8, 0, &passkey_create_proof_bytes(&sess(9).nonce(), &hash(&proof))),
        session_sig(8, 0, &passkey_ckd_request_bytes(&hash(&proof), PK1, PK2, None)),
        session_sig(8, 1, &passkey_create_proof_bytes(&nonce, &hash(&proof))),
    ];
    for (i, sig) in wrong_opens.into_iter().enumerate() {
        let (after, err) = open_with(c, sig);
        c = after;
        assert_eq!(err.as_deref(), Some(BAD), "open case {i}");
        assert_eq!(c.get_session(pk(8)), None);
    }
    // A token session never takes the passkey payloads (its own are unchanged: tests/email/address_pin.rs).
    let token = g_session(G, 8);
    let (c, err) = receipt(c, RELAYER, NOW_MS, ZERO, |c| {
        let sig = session_sig(8, 1, &passkey_ckd_request_bytes(&hash(&token), PK1, PK2, None));
        let _ = c.create_session_and_derive(token.clone(), "s1".into(), pk(8), EXPIRES_MS, SALT.to_vec(), 0, 3, sig, PK1.into(), PK2.into(), None, None);
    });
    assert_eq!(err.as_deref(), Some(BAD));
    let (c, err) = receipt(c, RELAYER, NOW_MS, ZERO, |c| {
        let sig = session_sig(8, 0, &passkey_create_proof_bytes(&nonce, &hash(&token)));
        c.create_session(token.clone(), "s1".into(), pk(8), EXPIRES_MS, SALT.to_vec(), 0, 3, sig);
    });
    assert_eq!(err.as_deref(), Some(BAD));
    // The right ones.
    let (c, err) = open_with(c, session_sig(8, 0, &passkey_create_proof_bytes(&nonce, &hash(&proof))));
    assert_eq!((err, c.get_session(pk(8)).map(|s| s.used)), (None, Some(0)));
}

#[test]
fn a_proof_cannot_be_used_twice() {
    let key = Passkey::es(1);
    let c = signed_up(passkey_setup(), &key, 20);
    let proof = key.proof(&sess(8).claims(false));
    let (c, err) = login_now(c, &proof, sess(8));
    assert_eq!(err, None);
    let (_, used) = storage_of(c);
    // Again, while the proof still verifies (it does for its whole ten minutes): the session key is in use.
    for ms in [NOW_MS, NOW_MS + 1, NOW_MS + 599_999] {
        for bare in [false, true] {
            let call: Box<dyn FnOnce(&mut HanaSigner) + '_> = if bare { Box::new(open_call(&proof, sess(8))) } else { Box::new(login_call(&proof, sess(8))) };
            let (_, err) = receipt(restore(&used), RELAYER, ms, ZERO, call);
            assert_eq!(err.as_deref(), Some("Session key already in use"), "at {ms}, bare {bare}");
        }
    }
    // With another session key the nonce no longer matches.
    assert_eq!(login_now(restore(&used), &proof, sess(9)).1.as_deref(), Some("Token nonce doesn't commit to this session"));
    // Once the session has ended its key is free again, and by then the session the nonce names is in the past (and
    // the proof has expired): the proof never opens a second session.
    let (_, err) = receipt(restore(&used), RELAYER, EXPIRES_MS, ZERO, login_call(&proof, sess(8)));
    assert_eq!(err.as_deref(), Some("Session expiry must be within 7 days"));
    // Revoking the session does not free its key before the session's expiry (as for a token).
    let (c, err) = receipt(restore(&used), RELAYER, NOW_MS, ZERO, |c| c.revoke_session(pk(8), 2, session_sig(8, 2, crate::sessions::REVOKE_PAYLOAD)));
    assert_eq!(err, None);
    let (c, err) = login_now(c, &proof, sess(8));
    assert_eq!(err.as_deref(), Some("Session key already in use"));
    // Even a proof as long-lived as a proof can be, for a session that ends when the proof does.
    let s = sess(10);
    let long = key.proof(&Claims { expires_at_ms: EXPIRES_MS, ..s.claims(false) });
    let (c, err) = login_now(c, &long, s);
    assert_eq!(err, None);
    let (_, used) = storage_of(c);
    for ms in [EXPIRES_MS - 1, EXPIRES_MS] {
        let (_, err) = receipt(restore(&used), RELAYER, ms, ZERO, login_call(&long, s));
        assert_eq!(err.as_deref(), Some(if ms < EXPIRES_MS { "Session key already in use" } else { "Session expiry must be within 7 days" }));
    }
}

/// The contract on a fresh chain whose storage is a copy of `snapshot` (`storage_of`): one state, tried again.
fn restore(snapshot: &HashMap<Vec<u8>, Vec<u8>>) -> HanaSigner {
    chain(ANYONE, NOW_MS, ZERO, snapshot.clone());
    env::state_read().expect("contract state")
}

// ===================================================================================================================
// Checklist 13: not while paused; refused wherever a proof is not accepted
// ===================================================================================================================

#[test]
fn no_passkey_proof_is_accepted_while_paused() {
    let key = Passkey::es(1);
    let mut c = signed_up(passkey_setup(), &key, 20);
    ctx(ADMIN, NOW_MS);
    c.pause();
    let proof = key.proof(&sess(8).claims(false));
    let (c, err) = login_now(c, &proof, sess(8));
    assert_eq!(err.as_deref(), Some("Paused"));
    let (mut c, err) = open_now(c, &key.proof(&sess(8).claims(true)), sess(8));
    assert_eq!(err.as_deref(), Some("Paused"));
    ctx(ADMIN, NOW_MS);
    c.unpause();
    assert_eq!(login_now(c, &proof, sess(8)).1, None);
}

#[test]
fn a_passkey_proof_is_refused_everywhere_but_where_a_session_opens_and_as_an_account_s_own_proof() {
    const NOT_HERE: &str = "A passkey proof is not accepted here";
    const NOT_REGISTERING: &str = "A registering proof is not accepted here";
    let key = Passkey::es(1);
    let mut c = signed_up(passkey_setup(), &key, 20);
    // Valid proofs, so that only the place refuses them.
    let proof = key.proof(&sess(8).claims(false));
    let registering = key.proof(&sess(8).claims(true));
    let salt = SALT.to_vec();
    let member = h(&ik("s1", PASSKEY, &key.sub()));
    let token = g_session(G, 8);
    ctx(RELAYER, NOW_MS);
    for (p, is_registering) in [(&proof, false), (&registering, true)] {
        // The three link methods. Since layout v7 (D1013) the ACCOUNT's proof of `link_identity` and the actor's of
        // `cancel_link` and `unlink_identity` may be an ordinary passkey proof: it gets past the verifier and is
        // refused by what comes next (these proofs carry a session's nonce and name no member). A registering proof
        // is refused there by name. The NEW identity of a link is a token still. `tests/email/passkeys/retire.rs` has the
        // accepting cases.
        let past_the_verifier = |next: &'static str| if is_registering { NOT_REGISTERING } else { next };
        expect_panic(past_the_verifier("Link nonce doesn't match"), || ignore(c.link_identity("s1".into(), p.clone(), token.clone(), 0, salt.clone())));
        expect_panic(NOT_HERE, || ignore(c.link_identity("s1".into(), token.clone(), p.clone(), 0, salt.clone())));
        expect_panic(past_the_verifier(NOT_HERE), || ignore(c.link_identity("s1".into(), p.clone(), p.clone(), 0, salt.clone())));
        expect_panic(past_the_verifier("No such member"), || c.cancel_link("s1".into(), p.clone(), member.clone(), 0, salt.clone()));
        expect_panic(past_the_verifier("No such member"), || c.unlink_identity("s1".into(), p.clone(), member.clone(), 0, salt.clone()));
        // A login's link token, whatever the session's proof is.
        expect_panic(NOT_HERE, || {
            let sig = login_sig(8, Some(p), Some(true));
            let _ = c.create_session_and_derive(token.clone(), "s1".into(), pk(8), EXPIRES_MS, salt.clone(), 0, 3, sig, PK1.into(), PK2.into(), Some(p.clone()), Some(true));
        });
        // A scope owner's proof of an action, and a client proof.
        expect_panic(NOT_HERE, || ignore(c.propose_change("s1".into(), OwnerAuth::Oidc { jwt: p.clone() }, Change::SetAllowShared { allow: true }, None)));
        expect_panic(NOT_HERE, || c.remove_client("s1".into(), OwnerAuth::Oidc { jwt: p.clone() }, PASSKEY.into(), "passkey:s1".into()));
        expect_panic(NOT_HERE, || c.disable_shared_login("s1".into(), OwnerAuth::Oidc { jwt: p.clone() }));
        expect_panic(NOT_HERE, || c.cancel_change("s1".into(), OwnerAuth::Oidc { jwt: p.clone() }, 0));
        ctx(ALICE, NOW_MS);
        expect_panic(NOT_HERE, || ignore(c.propose_change("s1".into(), OwnerAuth::Near, Change::AddClient { provider: "google".into(), aud: E.into() }, Some(p.clone()))));
        ctx(RELAYER, NOW_MS);
    }
    // Registering a scope with a passkey proof as a client proof.
    ctx(ADMIN, NOW_MS);
    c.enable_public_registration();
    ctx(RELAYER, NOW_MS);
    expect_panic(NOT_HERE, || drop(c.register_scope(vec![near_owner(CAROL)], vec![proof.clone()], false)));
    // A passkey login carries a link only as the backup chosen at sign-up (`signup.rs` has the accepting cases): never
    // with a mode, and never for a passkey that already has its wallet here, whatever the link is.
    for (link, immediate, refused) in [
        (token.clone(), Some(false), "A sign-up backup takes no link_immediate"),
        (token.clone(), Some(true), "A sign-up backup takes no link_immediate"),
        (token.clone(), None, "A sign-up backup needs a new wallet"),
        (proof.clone(), None, "A sign-up backup needs a new wallet"),
    ] {
        let (after, err) = receipt(c, RELAYER, NOW_MS, ZERO, |c| {
            let sig = session_sig(8, 1, &passkey_ckd_request_bytes(&env::sha256_array(proof.as_bytes()), PK1, PK2, Some(&link)));
            let _ = c.create_session_and_derive(proof.clone(), "s1".into(), pk(8), EXPIRES_MS, SALT.to_vec(), 0, 3, sig, PK1.into(), PK2.into(), Some(link.clone()), immediate);
        });
        c = after;
        assert_eq!(err.as_deref(), Some(refused));
    }
    // "passkey:" decides, exactly: any other start is read as a token and fails as one.
    for text in [proof.replacen("passkey:", "Passkey:", 1), format!(" {proof}"), proof.replacen("passkey:", "passkey", 1), proof["passkey:".len()..].to_string()] {
        let (after, err) = open_now(c, &text, sess(8));
        c = after;
        let err = err.expect("refused");
        assert!(!is_passkey_refusal(&err) && err != NOT_HERE, "{err}");
    }
}

// ===================================================================================================================
// Checklist 10: the provider name
// ===================================================================================================================

#[test]
fn no_issuer_can_be_named_passkey_and_no_token_can_carry_the_name() {
    let mut c = passkey_setup();
    ctx(ADMIN, NOW_MS);
    expect_panic("The provider name passkey is reserved", || c.set_issuer(PASSKEY.into(), vec!["https://passkey.example".into()]));
    assert_eq!(c.get_issuer(PASSKEY.into()), None);
    // No method that needs an issuer can name it.
    expect_panic("Unknown issuer", || ignore(c.set_issuer_key(PASSKEY.into(), "k".into(), rk(5).n_b64(), rk(5).e_b64(), None)));
    expect_panic("Only the email issuer can be self-issued", || c.mark_self_issued(PASSKEY.into()));

    // White box: were an issuer of that name in the state all the same (no method and no migration lets one in), its
    // tokens would still be refused, at the one place every token passes. Here p1's issuer entry is renamed and the
    // passkey client's audience is the token's, so nothing else would stop it.
    let p1 = c.issuers.get("p1").cloned().expect("p1");
    c.issuers.insert(PASSKEY.to_string(), p1);
    c.iss_index.insert("https://p1.example".to_string(), PASSKEY.to_string());
    let forged = compact(rk(5), P_KID, &claims("https://p1.example", "passkey:s1", VECTOR_SUB, &nonce_of(&sess(8).preimage())));
    let (c, err) = receipt(c, RELAYER, NOW_MS, ZERO, |c| {
        c.create_session_signed(forged.clone(), "s1".into(), pk(8), EXPIRES_MS, SALT.to_vec(), 0, 3);
    });
    assert_eq!(err.as_deref(), Some("No token can carry the passkey provider"));
    assert_eq!(c.get_session(pk(8)), None);
}

// ===================================================================================================================
// The registry: which apps accept passkeys
// ===================================================================================================================

fn add_passkey(aud: &str) -> Change {
    Change::AddClient { provider: PASSKEY.into(), aud: aud.into() }
}

#[test]
fn a_passkey_client_is_its_scopes_own_added_by_its_owner_with_no_proof_after_the_change_delay() {
    let key = Passkey::es(1);
    let mut c = passkey_setup();
    let s2 = Sess { scope: "s2", ..sess(8) };
    let proof = key.proof(&s2.claims(true));
    ctx(BOB, NOW_MS);
    // Only the scope's own name.
    for aud in ["passkey:s1", "passkey:s3", "passkey:", "passkey:s2x", "passkey:S2", "s2", HOME] {
        expect_panic("A passkey client must be passkey and its scope", || ignore(c.propose_change("s2".into(), OwnerAuth::Near, add_passkey(aud), None)));
    }
    // No client proof of any kind.
    for proof in [g_session(G, 8), proof.clone()] {
        expect_panic("A passkey client takes no client_proof", || ignore(c.propose_change("s2".into(), OwnerAuth::Near, add_passkey("passkey:s2"), Some(proof.clone()))));
    }
    // By an owner of the scope only.
    ctx(ALICE, NOW_MS);
    expect_panic("Caller is not a NEAR owner of this scope", || ignore(c.propose_change("s2".into(), OwnerAuth::Near, add_passkey("passkey:s2"), None)));
    ctx(BOB, NOW_MS);
    let id = c.propose_change("s2".into(), OwnerAuth::Near, add_passkey("passkey:s2"), None);
    // Timelocked like any client: not usable, and not executable, before the change delay.
    let (mut c, err) = login_now(c, &proof, s2);
    assert_eq!(err.as_deref(), Some("Token is for an unregistered app"));
    ctx(ANYONE, NOW_MS + DELAY_MS - 1);
    expect_panic("Change is still timelocked", || c.execute_change("s2".into(), id));
    ctx(ANYONE, NOW_MS + DELAY_MS);
    c.execute_change("s2".into(), id);
    assert_eq!(c.scope_for_client(PASSKEY.into(), "passkey:s2".into()), Some("s2".into()));
    let at = NOW_MS + DELAY_MS;
    let s2 = Sess { expires_at_ms: at + HOUR_MS, ..s2 };
    let proof = key.proof(&Claims { expires_at_ms: at + 600_000, ..s2.claims(true) });
    let (c, err) = receipt(c, RELAYER, at, ZERO, login_call(&proof, s2));
    assert_eq!(err, None);
    // The same passkey has another wallet in each app: the scope is part of the path.
    assert_eq!(path_of(&c, 8), format!("s2#passkey#{}#0", key.sub()));
}

#[test]
fn a_passkey_client_needs_a_passkey_domain_in_force() {
    // No address set: the provider is not known, in a proposal or in a registration.
    let mut c = exit_setup();
    ctx(ALICE, NOW_MS);
    expect_panic("No passkey domain is in force", || ignore(c.propose_change("s1".into(), OwnerAuth::Near, add_passkey("passkey:s1"), None)));
    ctx(ADMIN, NOW_MS);
    expect_panic("Unknown issuer", || drop(c.admin_register_scope(vec![near_owner(CAROL)], vec![passkey_client("s4")], None, false)));
    // Waiting is not in force.
    set_origins(&mut c, pairs());
    ctx(ALICE, NOW_MS + GOV_DELAY_MS - 1);
    expect_panic("No passkey domain is in force", || ignore(c.propose_change("s1".into(), OwnerAuth::Near, add_passkey("passkey:s1"), None)));
    ctx(ALICE, NOW_MS + GOV_DELAY_MS);
    c.propose_change("s1".into(), OwnerAuth::Near, add_passkey("passkey:s1"), None);
    // The admin registers a scope with its passkey client: the id it will get, and no other (the next scope is s5).
    ctx(ADMIN, NOW_MS + GOV_DELAY_MS);
    assert_eq!(c.admin_register_scope(vec![near_owner(CAROL)], vec![passkey_client("s4")], None, false), "s4");
    for other in ["s6", "s1", "s50"] {
        let (after, err) = receipt(c, ADMIN, NOW_MS + GOV_DELAY_MS, ZERO, |c| drop(c.admin_register_scope(vec![near_owner(CAROL)], vec![passkey_client(other)], None, false)));
        c = after;
        assert_eq!(err.as_deref(), Some("A passkey client must be passkey and its scope"), "{other}");
    }
}

#[test]
fn passkey_is_never_a_shared_client_or_a_console_audience_and_only_home_is_its_exit_client() {
    let mut c = passkey_setup();
    ctx(ADMIN, NOW_MS);
    for aud in ["passkey:s1", HOME, "passkey:shared"] {
        let client = (PASSKEY.to_string(), aud.to_string());
        expect_panic("A passkey client can't be a shared client", || c.set_shared_clients(vec![google(SHARED), client.clone()]));
        expect_panic("A passkey client can't be a console audience", || c.set_console_audiences(vec![google(CONSOLE), client.clone()]));
    }
    for aud in ["passkey:s1", "hana-home2", "Hana-home", "passkey:hana-home"] {
        expect_panic("A passkey exit client must be hana-home", || c.set_exit_clients(vec![(PASSKEY.to_string(), aud.to_string())]));
    }
    c.set_exit_clients(vec![(PASSKEY.into(), HOME.into())]);
    // And only once a passkey domain is in force.
    let mut c = exit_setup();
    ctx(ADMIN, NOW_MS);
    expect_panic("Unknown issuer", || c.set_exit_clients(vec![(PASSKEY.into(), HOME.into())]));
}

// ===================================================================================================================
// Passport Home: the exit client
// ===================================================================================================================

/// An exit session's shape: 30 minutes, 3 uses.
fn exit_sess(scope: &'static str, seed: u8, ms: u64) -> Sess {
    Sess { scope, seed, expires_at_ms: ms + crate::exit::MAX_EXIT_SESSION_MS, max_uses: crate::exit::MAX_EXIT_USES, key_index: 0 }
}

fn home_claims(s: Sess, ms: u64, registering: bool) -> Claims {
    Claims { aud: HOME.into(), expires_at_ms: ms + 600_000, ..s.claims(registering) }
}

#[test]
fn through_home_a_passkey_opens_only_a_scope_where_it_already_has_a_wallet() {
    let key = Passkey::es(1);
    let c = signed_up(passkey_setup(), &key, 20);
    // s1, where it has a wallet: the same path as through the app.
    let s = exit_sess("s1", 8, NOW_MS);
    let (c, err) = login_now(c, &key.proof(&home_claims(s, NOW_MS, false)), s);
    assert_eq!(err, None);
    assert_eq!(path_of(&c, 8), path_of(&c, 20));
    assert_eq!(events_named("exit_session_opened").len(), 1);
    // s2 and s3, where it has none: nothing to open, and nothing written (no wallet mark, no session, no count).
    let (mut c, before) = storage_of(c);
    for scope in ["s2", "s3"] {
        for registering in [false, true] {
            let s = exit_sess(scope, 9, NOW_MS);
            let (after, err) = login_now(c, &key.proof(&home_claims(s, NOW_MS, registering)), s);
            c = after;
            assert_eq!(err.as_deref(), Some("Nothing to open here"), "{scope}");
        }
    }
    assert_eq!(storage_of(c).1, before);
    // A passkey that has signed up nowhere, registering through Home: nothing to open, and no record left behind.
    let fresh = Passkey::es(2);
    let s = exit_sess("s1", 9, NOW_MS);
    let (c, err) = login_now(passkey_setup(), &fresh.proof(&home_claims(s, NOW_MS, true)), s);
    assert_eq!(err.as_deref(), Some("Nothing to open here"));
    assert_eq!(record_of(&c, &fresh), None);
    // A session opened but never used made no wallet: still nothing to open.
    let (c, err) = open_now(c, &fresh.proof(&sess(10).claims(true)), sess(10));
    assert_eq!(err, None);
    let (_, err) = login_now(c, &fresh.proof(&home_claims(s, NOW_MS, false)), s);
    assert_eq!(err.as_deref(), Some("Nothing to open here"));
}

#[test]
fn a_token_through_home_is_not_asked_for_a_wallet() {
    // The rule is the passkey's alone: a Google identity with no wallet in s1 still opens it through exit, as before.
    let c = passkey_setup();
    let s = exit_sess("s1", 8, EXIT_MS);
    let token = google_tok(EXIT_G, G2, &nonce_of(&s.preimage()));
    let (c, err) = receipt(c, RELAYER, EXIT_MS, ZERO, |c| {
        c.create_session_signed(token.clone(), "s1".into(), pk(8), s.expires_at_ms, SALT.to_vec(), 0, s.max_uses);
    });
    assert_eq!(err, None);
    assert_eq!(path_of(&c, 8), format!("s1#google#{G2}#0"));
}

#[test]
fn a_passkey_exit_session_has_the_exit_limits_and_home_is_not_an_app_client() {
    let key = Passkey::es(1);
    let c = signed_up(passkey_setup(), &key, 20);
    let long = Sess { expires_at_ms: NOW_MS + crate::exit::MAX_EXIT_SESSION_MS + 1, ..exit_sess("s1", 8, NOW_MS) };
    let (c, err) = login_now(c, &key.proof(&home_claims(long, NOW_MS, false)), long);
    assert_eq!(err.as_deref(), Some("Exit session expiry must be within 30 minutes"));
    let many = Sess { max_uses: 4, ..exit_sess("s1", 8, NOW_MS) };
    let (mut c, err) = login_now(c, &key.proof(&home_claims(many, NOW_MS, false)), many);
    assert_eq!(err.as_deref(), Some("Exit session max_uses must be 1-3"));
    // With Home's passkey client dropped from the exit list, its audience is no client at all.
    ctx(ADMIN, NOW_MS);
    c.set_exit_clients(vec![google(EXIT_G), (EMAIL.into(), EXIT_E.into())]);
    let s = exit_sess("s1", 8, NOW_MS);
    let (_, err) = login_now(c, &key.proof(&home_claims(s, NOW_MS, false)), s);
    assert_eq!(err.as_deref(), Some("Token is for an unregistered app"));
}

// ===================================================================================================================
// Checklist 12: who pays for what a proof stores
// ===================================================================================================================

fn yocto(bytes: u64) -> u128 {
    env::storage_byte_cost().as_yoctonear() * u128::from(bytes)
}

fn passkey_bytes(storage: &HashMap<Vec<u8>, Vec<u8>>) -> u64 {
    let tags: Vec<u8> = [StorageKey::Passkeys, StorageKey::RsaPasskeyCounts, StorageKey::RsaPasskeyList].iter().map(|k| near_sdk::borsh::to_vec(k).unwrap()[0]).collect();
    storage.iter().filter(|(k, _)| tags.contains(&k[0])).map(|(k, v)| 40 + k.len() as u64 + v.len() as u64).sum()
}

/// Bytes of the session records and queue entries in `storage`, as the chain counts them.
fn session_bytes(storage: &HashMap<Vec<u8>, Vec<u8>>) -> u64 {
    let tags: Vec<u8> = [StorageKey::Sessions, StorageKey::SessionQueue].iter().map(|k| near_sdk::borsh::to_vec(k).unwrap()[0]).collect();
    storage.iter().filter(|(k, _)| tags.contains(&k[0])).map(|(k, v)| 40 + k.len() as u64 + v.len() as u64).sum()
}

/// One session of a passkey wallet in scope `s1` and its queue entry: what a direct caller is charged for each
/// session (the path holds the scope's id and the 64-character `sub`, so it differs by scope only).
const SESSION_BYTES: u64 = 282;

#[test]
fn the_wallet_mark_is_73_bytes() {
    let (mut c, before) = storage_of(passkey_setup());
    c.opened.insert([7; 32]);
    let (_, after) = storage_of(c);
    // As the chain counts a record: 40 bytes, its key and its value.
    let added: u64 = after.iter().filter(|(k, _)| !before.contains_key(*k)).map(|(k, v)| 40 + k.len() as u64 + v.len() as u64).sum();
    assert_eq!(added, OPENED_RECORD_BYTES);
    assert_eq!(OPENED_RECORD_BYTES, 73);
}

#[test]
fn a_direct_caller_pays_for_the_record_and_the_wallet_mark_and_a_sponsor_pays_nothing() {
    for (key, record_bytes) in [(Passkey::es(1), 40 + 65 + 5 + 33), (Passkey::rs(0), (40 + 65 + 5 + 267) + (40 + 37 + 32) + (40 + 33 + 4))] {
        let s = sess(8);
        let proof = key.proof(&s.claims(true));
        let cost = yocto(record_bytes + OPENED_RECORD_BYTES + SESSION_BYTES);
        // One yoctoNEAR short: refused, and nothing is stored.
        let (c, before) = storage_of(passkey_setup());
        let (c, err) = receipt(c, MALLORY, NOW_MS, NearToken::from_yoctonear(cost - 1), login_call(&proof, s));
        assert_eq!(err, Some(format!("Attached deposit doesn't cover storage: need {cost} yoctoNEAR")));
        let (c, unchanged) = storage_of(c);
        assert_eq!(unchanged, before);
        // Nothing attached at all.
        let (c, err) = receipt(c, MALLORY, NOW_MS, ZERO, login_call(&proof, s));
        assert_eq!(err, Some(format!("Attached deposit doesn't cover storage: need {cost} yoctoNEAR")));
        // Exactly the cost: accepted, nothing comes back. The record's bytes are what was charged.
        let (c, err) = receipt(c, MALLORY, NOW_MS, NearToken::from_yoctonear(cost), login_call(&proof, s));
        assert_eq!((err, transfers()), (None, vec![]));
        let (_, after) = storage_of(c);
        assert_eq!(passkey_bytes(&after), record_bytes);
        assert_eq!(session_bytes(&after) - session_bytes(&before), SESSION_BYTES);
        // Every byte the call added is a byte that was charged, but the mark's, which `derive_key` wrote in the
        // same call here: nothing is stored for free.
        let added: u64 = after.iter().filter(|(k, _)| !before.contains_key(*k)).map(|(k, v)| 40 + k.len() as u64 + v.len() as u64).sum();
        assert_eq!(added, record_bytes + OPENED_RECORD_BYTES + SESSION_BYTES);
        // More than the cost: the rest comes back to the caller.
        let (_, err) = receipt(passkey_setup(), MALLORY, NOW_MS, NearToken::from_near(1), login_call(&proof, s));
        assert_eq!((err, transfers()), (None, vec![(MALLORY.to_string(), NearToken::from_near(1).as_yoctonear() - cost)]));
        // A sponsor (the relayer) pays nothing, and whatever it attached comes back whole.
        let (_, err) = receipt(passkey_setup(), RELAYER, NOW_MS, ZERO, login_call(&proof, s));
        assert_eq!((err, transfers()), (None, vec![]));
        let (_, err) = receipt(passkey_setup(), RELAYER, NOW_MS, NearToken::from_yoctonear(5), login_call(&proof, s));
        assert_eq!((err, transfers()), (None, vec![(RELAYER.to_string(), 5)]));
    }
}

#[test]
fn every_session_of_a_direct_caller_is_charged_its_own_bytes_and_the_wallet_mark_only_while_it_is_missing() {
    let key = Passkey::es(1);
    let session = yocto(SESSION_BYTES);
    let mark = yocto(OPENED_RECORD_BYTES) + session;
    // A bare session by a direct caller on a passkey with a record and no wallet yet: the mark's bytes, for the
    // derive_key that will write it at no charge.
    let (c, err) = receipt(passkey_setup(), MALLORY, NOW_MS, NearToken::from_near(1), open_call(&key.proof(&sess(8).claims(true)), sess(8)));
    assert_eq!(err, None);
    let record = yocto(40 + 65 + 5 + 33);
    assert_eq!(transfers(), vec![(MALLORY.to_string(), NearToken::from_near(1).as_yoctonear() - record - mark)]);
    assert_eq!(mark, yocto(73 + 282));
    assert!(!c.opened.contains(&ik("s1", PASSKEY, &key.sub())));
    let ordinary = key.proof(&sess(9).claims(false));
    let (c, err) = receipt(c, MALLORY, NOW_MS, NearToken::from_yoctonear(mark - 1), open_call(&ordinary, sess(9)));
    assert_eq!(err, Some(format!("Attached deposit doesn't cover storage: need {mark} yoctoNEAR")));
    let (c, err) = receipt(c, MALLORY, NOW_MS, NearToken::from_yoctonear(mark), open_call(&ordinary, sess(9)));
    assert_eq!((err, transfers()), (None, vec![]));
    // The first derive writes the mark; derive_key takes no deposit.
    let (c, err) = receipt(c, MALLORY, NOW_MS, ZERO, |c| derive(c, 9, 1));
    assert_eq!(err, None);
    assert!(c.opened.contains(&ik("s1", PASSKEY, &key.sub())));
    // From then on a sign-in is charged its session's bytes and nothing else, each time (a proof costs nothing to
    // make, and each session is stored until it has ended and been pruned): nothing attached is refused, a
    // yoctoNEAR short is refused, the exact cost is kept, more comes back.
    let again = key.proof(&sess(10).claims(false));
    let mut c = c;
    for short in [ZERO, NearToken::from_yoctonear(session - 1)] {
        let (kept, before) = storage_of(c);
        let (kept, err) = receipt(kept, MALLORY, NOW_MS, short, login_call(&again, sess(10)));
        assert_eq!(err, Some(format!("Attached deposit doesn't cover storage: need {session} yoctoNEAR")));
        let (kept, unchanged) = storage_of(kept);
        assert_eq!(unchanged, before);
        c = kept;
    }
    let (c, before) = storage_of(c);
    let (c, err) = receipt(c, MALLORY, NOW_MS, NearToken::from_yoctonear(session), login_call(&again, sess(10)));
    assert_eq!((err, transfers()), (None, vec![]));
    let (c, after) = storage_of(c);
    assert_eq!(session_bytes(&after) - session_bytes(&before), SESSION_BYTES);
    let (c, err) = receipt(c, MALLORY, NOW_MS, NearToken::from_yoctonear(session + 9), open_call(&key.proof(&sess(11).claims(false)), sess(11)));
    assert_eq!((err, transfers()), (None, vec![(MALLORY.to_string(), 9)]));
    // A sponsor's further sessions are free as before, and what it attached comes back whole.
    let (c, err) = receipt(c, RELAYER, NOW_MS, ZERO, open_call(&key.proof(&sess(12).claims(false)), sess(12)));
    assert_eq!((err, transfers()), (None, vec![]));
    let (_, err) = receipt(c, RELAYER, NOW_MS, NearToken::from_yoctonear(7), open_call(&key.proof(&sess(13).claims(false)), sess(13)));
    assert_eq!((err, transfers()), (None, vec![(RELAYER.to_string(), 7)]));
}

#[test]
fn a_token_sign_in_is_charged_nothing_and_gets_its_deposit_back() {
    for caller in [MALLORY, RELAYER] {
        for deposit in [0u128, 1, NearToken::from_near(1).as_yoctonear()] {
            let expected = if deposit == 0 { vec![] } else { vec![(caller.to_string(), deposit)] };
            // The combined login, a first one (it writes the wallet mark, which a token sign-in was never charged).
            let (_, err) = receipt(passkey_setup(), caller, NOW_MS, NearToken::from_yoctonear(deposit), |c| {
                let _ = c.create_session_and_derive(g_session(G, 8), "s1".into(), pk(8), EXPIRES_MS, SALT.to_vec(), 0, 3, ckd_sig(8, 1, PK1, PK2), PK1.into(), PK2.into(), None, None);
            });
            assert_eq!((err, transfers()), (None, expected.clone()), "{caller} {deposit}");
            // The bare session.
            let (_, err) = receipt(passkey_setup(), caller, NOW_MS, NearToken::from_yoctonear(deposit), |c| {
                c.create_session_signed(g_session(G, 8), "s1".into(), pk(8), EXPIRES_MS, SALT.to_vec(), 0, 3);
            });
            assert_eq!((err, transfers()), (None, expected), "{caller} {deposit}");
        }
    }
    // A refused call keeps nothing either: the whole receipt fails and the runtime returns the deposit.
}

// ===================================================================================================================
// The identity: what a passkey derives under, and that no token identity can be the same
// ===================================================================================================================

#[test]
fn a_passkey_identity_is_its_keys_fingerprint_under_the_reserved_provider() {
    let (a, b, r) = (Passkey::es(1), Passkey::es(2), Passkey::rs(0));
    let mut c = passkey_setup();
    for (key, seed) in [(&a, 8u8), (&b, 9), (&r, 10)] {
        c = signed_up(c, key, seed);
        // provider "passkey"; sub = hex(SHA-256("hana-id/passkey-sub/v1" ‖ alg ‖ key)), 64 lowercase hex characters.
        let key_bytes = key.key();
        let sub = hex(&env::sha256([b"hana-id/passkey-sub/v1".as_slice(), &[key_bytes.alg], &key_bytes.key].concat()));
        assert_eq!(path_of(&c, seed), format!("s1#passkey#{sub}#0"));
        assert_eq!(mpc_paths(), vec![format!("s1#passkey#{sub}#0")]);
        assert!(c.opened.contains(&ik("s1", PASSKEY, &sub)));
        assert!(sub.len() == 64 && sub.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)));
    }
    assert_ne!(path_of(&c, 8), path_of(&c, 9));
    // Another key index is another path of the same identity.
    let s = Sess { key_index: 3, ..sess(11) };
    let (c, err) = login_now(c, &a.proof(&s.claims(false)), s);
    assert_eq!(err, None);
    assert_eq!(path_of(&c, 11), format!("s1#passkey#{}#3", a.sub()));
    // A Google token whose sub is the passkey's sub is another identity on another path: the provider is part of the
    // path, and no token's provider can be "passkey" (no_issuer_can_be_named_passkey…).
    let token = google_tok(A, &a.sub(), &nonce_of(&sess(12).preimage()));
    let (c, err) = receipt(c, RELAYER, NOW_MS, ZERO, |c| {
        c.create_session_signed(token.clone(), "s1".into(), pk(12), EXPIRES_MS, SALT.to_vec(), 0, 3);
    });
    assert_eq!(err, None);
    assert_eq!(path_of(&c, 12), format!("s1#google#{}#0", a.sub()));
    assert_ne!(ik("s1", "google", &a.sub()), ik("s1", PASSKEY, &a.sub()));
}

// ===================================================================================================================
// The 7-day cap (D999)
// ===================================================================================================================

#[test]
fn a_session_lasts_at_most_seven_days_for_a_token_and_for_a_passkey() {
    assert_eq!(MAX_SESSION_MS, 7 * DAY_MS);
    const BOUND: &str = "Session expiry must be within 7 days";
    let key = Passkey::es(1);
    let (_, start) = storage_of(signed_up(passkey_setup(), &key, 20));
    for (expires_at_ms, expected) in [
        (NOW_MS + DAY_MS + 1, None), // past the old cap
        (NOW_MS + 7 * DAY_MS, None), // the last allowed
        (NOW_MS + 7 * DAY_MS + 1, Some(BOUND)),
        (NOW_MS + 8 * DAY_MS, Some(BOUND)),
        (u64::MAX, Some(BOUND)),
        (NOW_MS, Some(BOUND)), // not in the future
        (NOW_MS - 1, Some(BOUND)),
        (NOW_MS + 1, None), // the first allowed
    ] {
        for passkey in [false, true] {
            let s = Sess { expires_at_ms, ..sess(if passkey { 8 } else { 9 }) };
            let call: Box<dyn FnOnce(&mut HanaSigner)> = if passkey {
                restore(&start);
                let proof = key.proof(&s.claims(false));
                Box::new(move |c: &mut HanaSigner| login_call(&proof, s)(c))
            } else {
                let token = google_tok(A, G, &nonce_of(&s.preimage()));
                Box::new(move |c: &mut HanaSigner| {
                    let _ = c.create_session_and_derive(token, "s1".into(), pk(9), expires_at_ms, SALT.to_vec(), 0, 3, ckd_sig(9, 1, PK1, PK2), PK1.into(), PK2.into(), None, None);
                })
            };
            let (after, err) = receipt(restore(&start), RELAYER, NOW_MS, ZERO, call);
            assert_eq!(err.as_deref(), expected, "expiry {expires_at_ms}, passkey {passkey}");
            assert_eq!(after.get_session(pk(s.seed)).map(|s| s.expires_at_ms), expected.is_none().then_some(expires_at_ms));
        }
    }
    let c = restore(&start);
    // A 7-day session derives on its last millisecond and not after; its key is free again then.
    let s = Sess { expires_at_ms: NOW_MS + 7 * DAY_MS, max_uses: 500, ..sess(8) };
    let (c, err) = login_now(c, &key.proof(&s.claims(false)), s);
    assert_eq!(err, None);
    let (c, err) = receipt(c, RELAYER, s.expires_at_ms - 1, ZERO, |c| derive(c, 8, 2));
    assert_eq!(err, None);
    assert_eq!(c.get_session(pk(8)).unwrap().used, 2);
    let (c, err) = receipt(c, RELAYER, s.expires_at_ms, ZERO, |c| derive(c, 8, 3));
    assert_eq!(err.as_deref(), Some("Session expired"));
    assert!(!c.session_key_in_use(pk(8)));
    // An exit session's own cap is unchanged: 30 minutes.
    assert_eq!(crate::exit::MAX_EXIT_SESSION_MS, 30 * 60 * 1000);
}

// ===================================================================================================================
// migrate: v5 → v6
// ===================================================================================================================

/// The v5 root struct of a v6 state whose passkey fields are empty: every field as it is, without the v6 fields.
/// (The v5 bytes of a state the v5 code wrote are exactly this: the v6 layout is the v5 layout with fields appended,
/// which `the_v6_layout_is_the_v5_layout_with_the_passkey_fields_appended` shows on the bytes.)
fn v5_root(v7: &[u8]) -> Vec<u8> {
    let v6 = v6_root(v7);
    // Two empty lists (4 + 4 bytes) and three one-byte map prefixes (5 bytes each).
    let (v5, tail) = v6.split_at(v6.len() - V6_TAIL.len());
    assert_eq!(tail, V6_TAIL);
    let mut v5 = v5.to_vec();
    set_version(&mut v5, 5);
    v5
}

/// What layout v6 appended to v5 when the passkey fields are empty.
pub(super) const V6_TAIL: [u8; 23] = [0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 14, 1, 0, 0, 0, 15, 1, 0, 0, 0, 16];
/// What layout v7 appends to v6 (removing a passkey): the two maps' prefixes (17, 18), the removal wait of 7 days
/// (604 800 000 ms, a little-endian u64) and no scheduled change of it.
pub(super) const V7_TAIL: [u8; 19] = [1, 0, 0, 0, 17, 1, 0, 0, 0, 18, 0, 132, 12, 36, 0, 0, 0, 0, 0];

/// The v6 root struct of a v7 state whose removal wait was never changed: every field as it is, without the v7
/// fields. The v6 bytes of a state the v6 code wrote are exactly this (`retire.rs` here shows it on the bytes).
pub(super) fn v6_root(v7: &[u8]) -> Vec<u8> {
    let (v6, tail) = v7.split_at(v7.len() - V7_TAIL.len());
    assert_eq!(tail, V7_TAIL);
    let mut v6 = v6.to_vec();
    set_version(&mut v6, 6);
    v6
}

/// Rewrites `state_version` in a root struct of any layout from v3 on (the field sits in the v1 part, before every
/// later field; found by reading the struct as v3).
fn set_version(root: &mut Vec<u8>, version: u32) {
    use near_sdk::borsh::BorshDeserialize;
    let mut rest = root.as_slice();
    let mut v3 = crate::migrate::HanaSignerV3::deserialize(&mut rest).expect("the v3 part");
    let tail = rest.to_vec();
    v3.state_version = version;
    *root = [near_sdk::borsh::to_vec(&v3).unwrap(), tail].concat();
}

/// A v5 deployment in use: the email and exit setup (scopes, clients, issuer keys, pending exit clients), a Google
/// wallet with a live session and a recorded fingerprint path, an email wallet, a session opened and not used, a
/// revoked one. Returned as its storage, the root struct in the v5 layout.
fn v5_storage() -> HashMap<Vec<u8>, Vec<u8>> {
    let mut c = exit_setup();
    google_wallet(&mut c, G, 7);
    email_wallet(&mut c, &esub("alice@gmail.com"), 8);
    ctx(RELAYER, NOW_MS);
    c.create_session_signed(g_session(G2, 9), "s1".into(), pk(9), EXPIRES_MS, SALT.to_vec(), 0, 3);
    c.create_session_signed(g_session(G2, 10), "s1".into(), pk(10), EXPIRES_MS, SALT.to_vec(), 0, 3);
    c.revoke_session(pk(10), 1, session_sig(10, 1, crate::sessions::REVOKE_PAYLOAD));
    let (_, mut storage) = storage_of(c);
    let root = storage.get_mut(b"STATE".as_slice()).unwrap();
    *root = v5_root(root);
    storage
}

fn views(c: &HanaSigner) -> Value {
    json!({
        "config": c.get_config(),
        "governance": c.get_governance(),
        "key_changes": c.get_key_changes(),
        "s1": c.get_scope("s1".into()),
        "s2": c.get_scope("s2".into()),
        "s3": c.get_scope("s3".into()),
        "sessions": (7..=10).map(|seed| c.get_session(pk(seed))).collect::<Vec<_>>(),
        "opened_at": (7..=10).map(|seed| c.get_session_opened(pk(seed))).collect::<Vec<_>>(),
        "in_use": (7..=10).map(|seed| c.session_key_in_use(pk(seed))).collect::<Vec<_>>(),
        "google": c.get_issuer("google".into()),
        "email": c.get_self_issued(EMAIL.into()),
        "account": c.get_account("s1".into(), "google".into(), G.into()),
    })
}

#[test]
fn the_v6_layout_is_the_v5_layout_with_the_passkey_fields_appended() {
    use near_sdk::borsh::BorshDeserialize;
    let storage = v5_storage();
    let raw = &storage[b"STATE".as_slice()];
    // The v5 struct reads it whole and writes the same bytes; the v6 struct and the older ones do not read it.
    let v5 = crate::migrate::HanaSignerV5::try_from_slice(raw).expect("the v5 layout reads the v5 state");
    assert_eq!(&near_sdk::borsh::to_vec(&v5).unwrap(), raw);
    assert_eq!(v5.state_version, 5);
    assert!(HanaSigner::try_from_slice(raw).is_err());
    assert!(crate::migrate::HanaSignerV4::try_from_slice(raw).is_err());
    assert!(crate::migrate::HanaSignerV3::try_from_slice(raw).is_err());
    // And the v5 struct does not read a v6 state: v5 code's migrate would panic, so the upgrade can't be undone by
    // deploying v5 again.
    let v6 = near_sdk::borsh::to_vec(&passkey_setup()).unwrap();
    assert!(crate::migrate::HanaSignerV5::try_from_slice(&v6).is_err());
    // The storage keys of the new maps are 14, 15 and 16, after the fingerprints' 13.
    let tag = |key: StorageKey| near_sdk::borsh::to_vec(&key).unwrap();
    assert_eq!((tag(StorageKey::WalletFingerprints), tag(StorageKey::Passkeys), tag(StorageKey::RsaPasskeyCounts), tag(StorageKey::RsaPasskeyList)), (vec![13], vec![14], vec![15], vec![16]));
}

#[test]
fn migrate_v5_to_v7_keeps_every_storage_byte_view_session_and_path() {
    let before = v5_storage();
    // What the v5 state answers, read through this code on the same bytes migrated (the views below) and pinned
    // against the state before the layout change by the bytes: every entry but the root struct is identical.
    chain(ME, NOW_MS, ZERO, before.clone());
    let c = HanaSigner::migrate();
    assert_eq!(events(), vec![ev14("state_migrated", json!({"from_version":5,"to_version":7}))]);
    assert_eq!(c.state_version, 7);
    let seen = views(&c);
    env::state_write(&c);
    drop(c);
    let after = near_sdk::mock::with_mocked_blockchain(|b| b.take_storage());
    assert_eq!(after.len(), before.len());
    for (k, v) in &before {
        if k != b"STATE" {
            assert_eq!(after.get(k), Some(v), "entry {}", hex(k));
        }
    }
    // The root struct: the v5 bytes with state_version 7, then the v6 fields (two empty lists and the three maps'
    // prefixes), then the v7 fields.
    let mut expected = before[b"STATE".as_slice()].clone();
    set_version(&mut expected, 7);
    expected.extend(V6_TAIL);
    expected.extend(V7_TAIL);
    assert_eq!(after[b"STATE".as_slice()], expected);

    // Every view is what the same deployment answers without the migration (a v7 state built the same way), but for
    // nothing: state_version is 7 in both.
    let mut unmigrated = v5_storage();
    let root = unmigrated.get_mut(b"STATE".as_slice()).unwrap();
    set_version(root, 7);
    root.extend(V6_TAIL);
    root.extend(V7_TAIL);
    chain(ANYONE, NOW_MS, ZERO, unmigrated);
    let twin: HanaSigner = env::state_read().unwrap();
    assert_eq!(seen, views(&twin));
    drop(twin);
    // The live sessions: paths, expiries and uses as they were.
    assert_eq!(seen["sessions"][0], json!({"path": format!("s1#google#{G}#0"), "scope_id": "s1", "expires_at_ms": EXPIRES_MS, "max_uses": 3, "used": 1}));
    assert_eq!(seen["sessions"][2]["used"], json!(0));
    assert_eq!(seen["sessions"][3], Value::Null);

    // The migrated contract in use.
    chain(RELAYER, NOW_MS, ZERO, after);
    let mut c: HanaSigner = env::state_read().unwrap();
    // No passkey address, no record: the upgrade alone lets no passkey in.
    assert_eq!(c.get_passkey_config(), PasskeyConfigView { origins: vec![], pending_origins: vec![] });
    let key = Passkey::es(1);
    expect_panic(Refusal::ClientDataOrigin.message(), || login_call(&key.proof(&sess(11).claims(true)), sess(11))(&mut c));
    // The session opened before the upgrade derives again on its path; the unused one derives its first.
    derive(&mut c, 7, 2);
    derive(&mut c, 9, 1);
    assert_eq!(mpc_paths(), vec![format!("s1#google#{G}#0"), format!("s1#google#{G2}#0")]);
    // The revoked one stays revoked and its key stays taken.
    expect_panic("No such session", || derive(&mut c, 10, 2));
    assert!(c.session_key_in_use(pk(10)));
    // The same Google identity signs in again to the same path.
    let _ = c.create_session_and_derive(g_session(G, 12), "s1".into(), pk(12), EXPIRES_MS, SALT.to_vec(), 0, 3, ckd_sig(12, 1, PK1, PK2), PK1.into(), PK2.into(), None, None);
    assert_eq!(path_of(&c, 12), format!("s1#google#{G}#0"));
    // A session opened before the upgrade keeps the expiry it was given: the longer cap is for new sessions.
    assert_eq!(c.get_session(pk(7)).unwrap().expires_at_ms, EXPIRES_MS);
}

#[test]
fn migrate_twice_changes_nothing_the_second_time() {
    chain(ME, NOW_MS, ZERO, v5_storage());
    let c = HanaSigner::migrate();
    let (_, once) = storage_of(c);
    chain(ME, NOW_MS, ZERO, once.clone());
    let c = HanaSigner::migrate();
    assert_eq!(events(), vec![ev14("state_migrated", json!({"from_version":7,"to_version":7}))]);
    let (_, twice) = storage_of(c);
    assert_eq!(once, twice);
    // And on a v6 state in use: its passkey addresses, records and RSA lists are kept.
    let key = Passkey::rs(0);
    let c = signed_up(passkey_setup(), &key, 8);
    let (_, used) = storage_of(c);
    chain(ME, NOW_MS, ZERO, used.clone());
    let c = HanaSigner::migrate();
    assert_eq!(c.get_passkey_config().origins, pairs());
    assert_eq!(record_of(&c, &key).map(|r| r.alg), Some(2));
    assert_eq!(c.get_rsa_passkeys(hex(&key.cred), 0, 10), vec![key.sub()]);
    assert_eq!(storage_of(c).1, used);
}

#[test]
fn migrate_refuses_a_state_in_which_the_name_passkey_is_taken() {
    use near_sdk::borsh::BorshDeserialize;
    const TAKEN: &str = "The provider name passkey is taken";
    let pending = |aud: &str| PendingSharedClient { provider: PASSKEY.into(), aud: aud.into(), effective_at_ms: NOW_MS + 1 };
    let client = || (PASSKEY.to_string(), "x".to_string());
    type Edit = Box<dyn Fn(&mut crate::migrate::HanaSignerV5)>;
    let edits: Vec<(&str, Edit)> = vec![
        ("a console audience", Box::new(move |s| s.console_audiences.push(client()))),
        ("a waiting console audience", Box::new(move |s| s.pending_console_audiences.push(pending("x")))),
        ("a shared client", Box::new(move |s| s.shared_clients.push(client()))),
        ("a waiting shared client", Box::new(move |s| s.pending_shared_clients.push(pending("x")))),
        ("an exit client", Box::new(move |s| s.exit_clients.push(client()))),
        ("a waiting exit client", Box::new(move |s| s.pending_exit_clients.push(pending(HOME)))),
        ("a self-issued issuer", Box::new(move |s| {
            let mut copy = s.self_issued[0].clone();
            copy.provider = PASSKEY.into();
            s.self_issued.push(copy);
        })),
    ];
    for (what, edit) in &edits {
        let mut storage = v5_storage();
        let raw = storage.get_mut(b"STATE".as_slice()).unwrap();
        let mut v5 = crate::migrate::HanaSignerV5::try_from_slice(raw).unwrap();
        edit(&mut v5);
        *raw = near_sdk::borsh::to_vec(&v5).unwrap();
        chain(ME, NOW_MS, ZERO, storage.clone());
        expect_panic(TAKEN, || drop(HanaSigner::migrate()));
        // The refusal is clean: nothing was written (the deploy is reverted with it).
        assert_eq!(near_sdk::mock::with_mocked_blockchain(|b| b.take_storage()), storage, "{what}");
    }
    // An issuer named passkey (an entry of the issuers map; here p1's, copied under the name).
    let mut storage = v5_storage();
    let issuers_tag = near_sdk::borsh::to_vec(&StorageKey::Issuers).unwrap();
    let key_of = |name: &str| [issuers_tag.clone(), near_sdk::borsh::to_vec(name).unwrap()].concat();
    let p1 = storage.get(&key_of("p1")).cloned().expect("p1's issuer entry");
    storage.insert(key_of(PASSKEY), p1);
    chain(ME, NOW_MS, ZERO, storage.clone());
    expect_panic(TAKEN, || drop(HanaSigner::migrate()));
    assert_eq!(near_sdk::mock::with_mocked_blockchain(|b| b.take_storage()), storage);
    // On a v6 state (a later v6 → v6 fix) Home's passkey exit client is there by right (passkey_setup has it, and
    // migrate_twice… runs on it); an issuer, a console audience or a shared client of the name is refused as before.
    let (_, v6) = storage_of(passkey_setup());
    let mut storage = v6.clone();
    let p1 = storage.get(&key_of("p1")).cloned().unwrap();
    storage.insert(key_of(PASSKEY), p1);
    chain(ME, NOW_MS, ZERO, storage);
    expect_panic(TAKEN, || drop(HanaSigner::migrate()));
    type Edit6 = Box<dyn Fn(&mut HanaSigner)>;
    let edits6: Vec<Edit6> = vec![
        Box::new(move |s| s.console_audiences.push(client())),
        Box::new(move |s| s.pending_console_audiences.push(pending("x"))),
        Box::new(move |s| s.shared_clients.push(client())),
        Box::new(move |s| s.pending_shared_clients.push(pending("x"))),
        Box::new(move |s| {
            let mut copy = s.self_issued[0].clone();
            copy.provider = PASSKEY.into();
            s.self_issued.push(copy);
        }),
    ];
    for (i, edit) in edits6.iter().enumerate() {
        let mut c = restore(&v6);
        edit(&mut c);
        let (_, storage) = storage_of(c);
        chain(ME, NOW_MS, ZERO, storage);
        let err = std::panic::catch_unwind(|| drop(HanaSigner::migrate())).map_err(panic_msg);
        assert_eq!(err, Err(TAKEN.to_string()), "v6 case {i}");
    }
    // Untouched, the same state migrates.
    chain(ME, NOW_MS, ZERO, v5_storage());
    drop(HanaSigner::migrate());
}

#[test]
fn migrate_refuses_a_v5_layout_that_claims_another_version() {
    for version in [4u32, 6, 7, 0] {
        let mut storage = v5_storage();
        set_version(storage.get_mut(b"STATE".as_slice()).unwrap(), version);
        chain(ME, NOW_MS, ZERO, storage);
        expect_panic("Unexpected state version", || drop(HanaSigner::migrate()));
    }
    let mut storage = v5_storage();
    storage.get_mut(b"STATE".as_slice()).unwrap().push(0);
    chain(ME, NOW_MS, ZERO, storage);
    expect_panic("Unexpected state version", || drop(HanaSigner::migrate()));
    // That only the contract itself may call it (`#[private]`) is the runtime's to show: the sandbox tests.
}

/// D1088 (passkey instant sign-in, option A): a passkey session records its wallet's fingerprints exactly as a token's
/// does, under the passkey's own path, with no contract change: `record_wallet_fingerprints` asks only for a live session
/// and its key's signature over that session's path, whatever the provider in it.
#[test]
fn a_passkey_session_records_its_wallet_fingerprints_under_its_own_path() {
    use crate::fingerprints::{write_payload, WRITE_COUNTER};
    use crate::{WalletFingerprint, FINGERPRINT_GENERATION};
    let key = Passkey::es(1);
    let mut c = signed_up(passkey_setup(), &key, 8);
    let path = path_of(&c, 8);
    assert_eq!(path, format!("s1#passkey#{}#0", key.sub()));
    let entries: Vec<WalletFingerprint> = ["stellar", "evm", "near"].iter().map(|ch| WalletFingerprint { chain: (*ch).into(), entry: [7; 32] }).collect();
    let sig = session_sig(8, WRITE_COUNTER, &write_payload(ME, &path, FINGERPRINT_GENERATION, 1, &entries));
    ctx(RELAYER, NOW_MS);
    let written = c.record_wallet_fingerprints(pk(8), sig, 1, entries.clone());
    assert_eq!(written, vec!["recorded"; 3]);
    assert_eq!(c.get_wallet_fingerprints(path.clone(), 1).entries, entries);
    // A later passkey sign-in (another session of the same key) reads the same record for the same path.
    let (c, err) = login_now(c, &key.proof(&sess(9).claims(false)), sess(9));
    assert_eq!(err, None);
    assert_eq!(path_of(&c, 9), path);
    assert_eq!(c.get_wallet_fingerprints(path, 1).entries, entries);
}
