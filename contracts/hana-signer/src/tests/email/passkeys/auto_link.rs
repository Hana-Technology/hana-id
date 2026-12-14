//! Today's contract takes an automatic link into a wallet made with a passkey (`links.rs` `auto_link` doesn't look at
//! the target root's kind). D1061 (under D1059) refuses it off chain instead: the email issuer never mints such a
//! token, the API's precheck and the vault refuse one anyway. This test pins the contract's side as it is, so the docs'
//! "the issuer is the gate" stays honest, and the optional contract rule (design section 7: "a passkey wallet takes no
//! automatic link") has a test to flip when a later upgrade adds it. No contract code changes with it.

use super::retire::{epoch, etok, gtok, ok, rik, root_path, sess_at};
use super::signup::{signup_email, signup_google};
use super::*;
use crate::links::auto_link_preimage;
use crate::sessions::linked_ckd_request_bytes;

/// A Google login of `g` in s1 with session key `seed` at `ms`, carrying `link` (an email token) as its `auto_link`
/// `link_jwt`, signed over the linked CKD payload as the vault signs it.
fn linked_google_login(g: &str, seed: u8, ms: u64, link: String, immediate: bool) -> impl FnOnce(&mut HanaSigner) + '_ {
    move |c| {
        let s = sess_at(seed, ms);
        let jwt = gtok(g, &nonce_of(&s.preimage()), ms);
        let sig = session_sig(seed, 1, &linked_ckd_request_bytes(PK1, PK2, &link, immediate));
        let _ = c.create_session_and_derive(jwt, "s1".into(), pk(seed), s.expires_at_ms, SALT.to_vec(), 0, 3, sig, PK1.into(), PK2.into(), Some(link), Some(immediate));
    }
}

/// The `auto_link` token an issuer would mint for that login: `join` of `joiner` into the account rooted at `target`.
fn auto_link_token(e: &str, seed: u8, ms: u64, join: u8, joiner: &IdentityKey, target: &IdentityKey, target_epoch: u64, immediate: bool) -> String {
    let s = sess_at(seed, ms);
    etok(e, &nonce_of(&auto_link_preimage(ME, "s1", &s.nonce(), &gik(G), join, joiner, target, target_epoch, immediate)), ms)
}

#[test]
fn todays_contract_takes_an_automatic_link_into_a_passkey_wallet_both_shapes() {
    let e = esub("alice@mail.example");
    // A′: the email is the passkey wallet's backup; Google, with no wallet, joins that account at once.
    let key = Passkey::es(1);
    let c = ok(passkey_setup(), NOW_MS, signup_email(&key, &e, 40, NOW_MS));
    let at = NOW_MS + 1;
    let link = auto_link_token(&e, 41, at, JOIN_SESSION_IDENTITY, &gik(G), &rik(&key), epoch(&c, &key), true);
    let c = ok(c, at, linked_google_login(G, 41, at, link, true));
    let view = c.get_account("s1".into(), PASSKEY.into(), key.sub()).expect("the passkey's account");
    let google = view.members.iter().find(|m| m.key == h(&gik(G))).expect("Google joined the passkey's account");
    assert!(google.active && google.auto, "at once, as an automatic link");
    assert_eq!(view.members.len(), 2);
    assert_eq!(c.get_session(pk(41)).expect("session").path, root_path(&key));

    // B′: Google is the passkey wallet's backup; the email, with no wallet, joins that account (at once, or pending).
    for immediate in [true, false] {
        let key = Passkey::es(2);
        let c = ok(passkey_setup(), NOW_MS, signup_google(&key, G, 40, NOW_MS));
        let link = auto_link_token(&e, 41, at, JOIN_LINK_IDENTITY, &eik(&e), &rik(&key), epoch(&c, &key), immediate);
        let c = ok(c, at, linked_google_login(G, 41, at, link, immediate));
        let view = c.get_account("s1".into(), PASSKEY.into(), key.sub()).expect("the passkey's account");
        let email = view.members.iter().find(|m| m.key == h(&eik(&e))).expect("the email joined the passkey's account");
        assert_eq!((email.active, email.auto), (immediate, true), "immediate {immediate}");
        assert_eq!(c.get_session(pk(41)).expect("session").path, root_path(&key));
    }
}
