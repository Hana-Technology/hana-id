//! ADDRESS IMPACT pin for the passkey change (docs/passkey-spec.md piece 3, layout v6): what a Google or an email
//! login derives under, as literal bytes written down from the code BEFORE any passkey wiring (commit d1959b00, where
//! this file was added and passed with no other change). The passkey change must leave every literal here as it is:
//! the path sent to the MPC, the identity key the account maps are filed under, the session nonce a token must carry
//! and the payloads the session key signs for a token login. Editing a literal in this file is an address-changing
//! (or login-breaking) edit and must be called out as one.

use super::*;
use crate::links::ik;
use crate::sessions::{create_proof_bytes, linked_ckd_request_bytes};

fn sha(bytes: &[u8]) -> String {
    crate::links::hex(&env::sha256(bytes))
}

#[test]
fn token_logins_derive_under_the_same_bytes_as_before_the_passkey_change() {
    // ---- Google: the fixture's user through the combined login ----
    let mut c = setup();
    ctx(RELAYER, NOW_MS);
    let _ = c.create_session_and_derive(tok("session_a"), "s1".into(), pk(7), EXPIRES_MS, SALT.to_vec(), 0, 3, ckd_sig(7, 1, PK1, PK2), PK1.into(), PK2.into(), None, None);
    assert_eq!(mpc_path(), "s1#google#1098765432#0");
    assert_eq!(c.get_session(pk(7)).unwrap().path, "s1#google#1098765432#0");
    // ---- Google: the bare session, another key index ----
    let mut c = setup();
    ctx(RELAYER, NOW_MS);
    assert_eq!(c.create_session_signed(tok("session_a_k1"), "s1".into(), pk(8), EXPIRES_MS, SALT.to_vec(), 1, 3).path, "s1#google#1098765432#1");
    // ---- Email: an identity outside every account ----
    let mut c = email_setup();
    let sub = esub("alice@example.com");
    login(&mut c, e_session(&sub, 7), 7, None, None);
    assert_eq!(mpc_path(), format!("s1#email#{sub}#0"));
    assert_eq!(sub, "e1._42YGfwOEr8NJIkuRZh-JJoo3Og2qFytYOKOqqjG2XY");

    // ---- The identity keys the account maps (`opened`, `links`, `accounts`) are filed under ----
    assert_eq!(crate::links::hex(&ik("s1", "google", USER)), "8982b5c1e573b4e0d83402db6be98f0153f32c9568423342c6734d7e787ae607");
    assert_eq!(crate::links::hex(&ik("s1", "email", &sub)), "9cd64268a0a46c1bca0df5712ce821b5656cec03efa582c870541a921eb51cd7");
    assert_eq!(c.identity_key("s1".into(), "google".into(), USER.into()), "8982b5c1e573b4e0d83402db6be98f0153f32c9568423342c6734d7e787ae607");

    // ---- The session nonce a token must carry, and what the session key signs for a token login ----
    let key = pk(7);
    let preimage = session_nonce_preimage(&SessionCommitment { signer: ME, scope_id: "s1", session_public_key: &key, expires_at_ms: EXPIRES_MS, key_index: 0, max_uses: 3, salt: &SALT });
    assert_eq!(sha(&preimage), "6626c420e609ef05ddb3153fee121d0ffb297805bccfb7264a0a0887c5dec6c1");
    assert_eq!(session_nonce(&SessionCommitment { signer: ME, scope_id: "s1", session_public_key: &key, expires_at_ms: EXPIRES_MS, key_index: 0, max_uses: 3, salt: &SALT }), "ZibEIOYJ7wXdsxU_7hIdD_speAW8z7cmSgoIh8XexsE");
    assert_eq!(ckd_request_bytes("bls12381g1:A", "bls12381g2:B"), b"hana-id-ckd-v1:bls12381g1:A:bls12381g2:B");
    assert_eq!(sha(&linked_ckd_request_bytes("bls12381g1:A", "bls12381g2:B", "link.jwt.text", true)), "3972f951ae826d933b92fb61d63f1a102435d0bad0164e550eac2351f9bbf4a8");
    assert_eq!(sha(&create_proof_bytes(&env::sha256_array(&preimage))), "9a4cb9b247a068248d1acff378ea700a497efdbcd4e2f1d6e6edfa81277e66fb");
    assert_eq!(sha(&session_message_bytes(1, &ckd_request_bytes("bls12381g1:A", "bls12381g2:B"))), "60c4d1c3161d9ba0c3cd32ca9b86f2ac0d57aad66b7af7647de8bad79d8320a5");
}
