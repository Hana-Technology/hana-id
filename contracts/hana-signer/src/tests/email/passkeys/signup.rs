//! The backup chosen at sign-up (`links.rs` `signup_link`; docs/passkey-spec.md "A backup chosen at sign-up", its
//! piece 6 design "D. The optional backup at sign-up", D966 decision 6): a passkey's combined login carries the
//! backup's token as `link_jwt`, and the backup is a member of the passkey's new account at once.
//!
//! What is checked here, as an attacker would try it: a backup attached to someone else's wallet or to a wallet that
//! already exists (the 24-hour wait of a later link skipped), a backup token or a sign-up moved to another session,
//! passkey, app or deployment, a link added, swapped or stripped, a replay, an identity that already has a wallet or
//! an account, the exit client, the pause, the session cap, removal (`retire_root`) and `acting_root` afterwards, who
//! pays, the shared vectors, and a random walk that holds the rule "at once only in the call that makes the wallet".

use std::path::Path;

use super::retire::{at, by_email, by_key, cancel, change, email_login, epoch, etok, google_login, gtok, key_login, no, ok, owner, pproof, removal, retire, rik, root_path, sess_at, unlink, KEEP_ONE, REMOVED};
use super::*;
use crate::links::{link_account_preimage, link_new_preimage, signup_backup_preimage, AccountView, IdentityRef, Member, MemberView};
use crate::retire::{CANCEL_RETIRE_ACTION, DEFAULT_RETIRE_DELAY_MS, RETIRE_ACTION};

const NEEDS_NEW: &str = "A sign-up backup needs a new wallet";
const NO_MODE: &str = "A sign-up backup takes no link_immediate";
const LINK_NONCE: &str = "Link token nonce doesn't match";
const HAS_WALLET: &str = "Sign-in method already has a wallet";
const LINKED: &str = "Sign-in method is already linked";
const BAD_SIG: &str = "Invalid session signature";

fn alice_email() -> String {
    esub("alice@mail.example")
}

/// The `signup_backup` nonce of a sign-up of `key` in session `s` (signer `ME`).
fn backup_nonce(key: &Passkey, s: Sess) -> String {
    nonce_of(&signup_backup_preimage(ME, s.scope, &s.nonce(), &ik(s.scope, PASSKEY, &key.sub())))
}

/// A passkey proof for session `s` at `ms` (registering: a sign-up as the window makes it).
fn proof_at(key: &Passkey, s: Sess, ms: u64, registering: bool) -> String {
    pproof(key, &format!("passkey:{}", s.scope), &s.preimage(), ms, registering)
}

/// `create_session_and_derive` with a passkey proof and a backup token, signed by the session key over the passkey
/// CKD payload with the link (`signed_link`: the token the session key signed, normally `link` itself).
fn signup_signed(proof: String, link: String, signed_link: Option<String>, s: Sess, immediate: Option<bool>) -> impl FnOnce(&mut HanaSigner) {
    move |c| {
        let sig = session_sig(s.seed, 1, &passkey_ckd_request_bytes(&env::sha256_array(proof.as_bytes()), PK1, PK2, signed_link.as_deref()));
        let _ = c.create_session_and_derive(proof, s.scope.into(), pk(s.seed), s.expires_at_ms, SALT.to_vec(), s.key_index, s.max_uses, sig, PK1.into(), PK2.into(), Some(link), immediate);
    }
}

fn signup(proof: String, link: String, s: Sess) -> impl FnOnce(&mut HanaSigner) {
    signup_signed(proof, link.clone(), Some(link), s, None)
}

/// A sign-up of `key` at `ms` with session key `seed` that carries the email `e` as its backup.
pub(super) fn signup_email(key: &Passkey, e: &str, seed: u8, ms: u64) -> impl FnOnce(&mut HanaSigner) {
    let s = sess_at(seed, ms);
    signup(proof_at(key, s, ms, true), etok(e, &backup_nonce(key, s), ms), s)
}

/// The same with the Google identity `g`.
pub(super) fn signup_google(key: &Passkey, g: &str, seed: u8, ms: u64) -> impl FnOnce(&mut HanaSigner) {
    let s = sess_at(seed, ms);
    signup(proof_at(key, s, ms, true), gtok(g, &backup_nonce(key, s), ms), s)
}

fn account(c: &HanaSigner, key: &Passkey) -> Option<AccountView> {
    c.get_account("s1".into(), PASSKEY.into(), key.sub())
}

// ===================================================================================================================
// The backup works at once, and the wallet is the passkey's
// ===================================================================================================================

#[test]
fn a_backup_chosen_at_sign_up_is_active_at_once_and_opens_the_passkeys_wallet() {
    let e = alice_email();
    for (key, backup, provider, sub) in [(Passkey::es(1), "email", EMAIL, e.as_str()), (Passkey::rs(0), "google", "google", G)] {
        let s = sess_at(40, NOW_MS);
        let link = if backup == "email" { etok(&e, &backup_nonce(&key, s), NOW_MS) } else { gtok(G, &backup_nonce(&key, s), NOW_MS) };
        let c = passkey_setup();
        let (c, err) = at(c, NOW_MS, signup(proof_at(&key, s, NOW_MS, true), link, s));
        assert_eq!(err, None, "{backup}");
        // The passkey's own path, its record, its wallet mark; the MPC was asked for that path.
        assert_eq!(mpc_paths(), vec![root_path(&key)]);
        assert_eq!(path_of(&c, 40), root_path(&key));
        assert!(record_of(&c, &key).is_some());
        assert!(c.opened.contains(&rik(&key)));
        // The backup is a member, active now: not automatic, effective from this block.
        let b = ik("s1", provider, sub);
        let linked = events_named("identity_linked");
        assert_eq!(linked, vec![json!({"scope_id": "s1", "root": h(&rik(&key)), "member": h(&b), "provider": provider, "effective_at_ms": NOW_MS, "auto": false})]);
        assert!(events_named("identity_link_proposed").is_empty());
        let view = account(&c, &key).expect("an account");
        assert_eq!(view.root, IdentityRef { provider: PASSKEY.into(), sub: key.sub() });
        assert_eq!(view.members, vec![MemberView { key: h(&b), provider: provider.into(), effective_at_ms: NOW_MS, active: true, auto: false }]);
        assert_eq!((view.epoch, view.unlinked.clone(), view.retirement.clone()), (1, vec![], None));
        let identity = c.get_identity("s1".into(), provider.into(), sub.into());
        assert_eq!((identity.status.as_str(), identity.opened, identity.effective_at_ms), ("member", false, Some(NOW_MS)));
        assert_eq!(identity.root, Some(IdentityRef { provider: PASSKEY.into(), sub: key.sub() }));
        // In the next block the backup signs in and opens the same wallet: no wait.
        let login: Box<dyn FnOnce(&mut HanaSigner)> = if backup == "email" { Box::new(email_login(&e, 41, NOW_MS + 1)) } else { Box::new(google_login(G, 41, NOW_MS + 1)) };
        let c = ok(c, NOW_MS + 1, login);
        assert_eq!(path_of(&c, 41), root_path(&key));
        assert_eq!(mpc_paths(), vec![root_path(&key)]);
        // And the passkey signs in as before.
        let c = ok(c, NOW_MS + 2, key_login(&key, 42, NOW_MS + 2));
        assert_eq!(path_of(&c, 42), root_path(&key));
    }
}

#[test]
fn a_sign_up_without_a_backup_is_unchanged_and_the_backup_is_optional() {
    let key = Passkey::es(1);
    let c = ok(passkey_setup(), NOW_MS, |c| login_call(&proof_at(&key, sess_at(40, NOW_MS), NOW_MS, true), sess_at(40, NOW_MS))(c));
    assert!(events_named("identity_linked").is_empty());
    assert_eq!(account(&c, &key), None);
    assert_eq!(path_of(&c, 40), root_path(&key));
}

// ===================================================================================================================
// Only in the call that makes the wallet
// ===================================================================================================================

#[test]
fn a_passkey_whose_wallet_exists_or_that_is_in_an_account_gets_no_backup_at_once() {
    let (key, e) = (Passkey::es(1), alice_email());
    // Its wallet was made by an earlier sign-up: a backup later is `link_identity`'s, with its wait.
    let c = signed_up(passkey_setup(), &key, 20);
    let c = no(c, NOW_MS, NEEDS_NEW, signup_email(&key, &e, 40, NOW_MS));
    let c = no(c, NOW_MS, NEEDS_NEW, signup_google(&key, G, 41, NOW_MS));
    // With an ordinary proof too.
    let s = sess_at(42, NOW_MS);
    let c = no(c, NOW_MS, NEEDS_NEW, signup(proof_at(&key, s, NOW_MS, false), etok(&e, &backup_nonce(&key, s), NOW_MS), s));
    assert_eq!(account(&c, &key), None, "refused calls left nothing");
    // The way that stays open: link_identity, pending for the link wait.
    let c = ok(c, NOW_MS, super::retire::link_email(&key, &e, 0, NOW_MS));
    assert_eq!(account(&c, &key).expect("account").members[0].active, false);
    let c = no(c, NOW_MS, "Sign-in method link is pending", email_login(&e, 43, NOW_MS));

    // A passkey with a record and a bare session but no wallet yet (its key never derived): its wallet is made by
    // this call, so the backup is taken, and the session opens the passkey's own path.
    let key2 = Passkey::es(2);
    let s = sess_at(50, NOW_MS);
    let (c, err) = at(c, NOW_MS, open_call(&proof_at(&key2, s, NOW_MS, true), s));
    assert_eq!(err, None);
    assert!(!c.opened.contains(&rik(&key2)));
    let s = sess_at(51, NOW_MS);
    let e2 = esub("second@mail.example");
    let c = ok(c, NOW_MS, signup(proof_at(&key2, s, NOW_MS, false), etok(&e2, &backup_nonce(&key2, s), NOW_MS), s));
    assert!(c.opened.contains(&rik(&key2)));
    assert_eq!(account(&c, &key2).expect("account").members[0].active, true);

    // A passkey with no wallet that is already the root of an account (it proposed a link with its bare session's
    // record): it is in an account, so no backup at once, however the account's members came and went.
    let key3 = Passkey::es(3);
    let s = sess_at(60, NOW_MS);
    let (c, err) = at(c, NOW_MS, open_call(&proof_at(&key3, s, NOW_MS, true), s));
    assert_eq!(err, None);
    let e3 = esub("third@mail.example");
    let c = ok(c, NOW_MS, super::retire::link_email(&key3, &e3, 0, NOW_MS));
    assert!(!c.opened.contains(&rik(&key3)));
    let c = no(c, NOW_MS, NEEDS_NEW, signup_google(&key3, G2, 61, NOW_MS));
    // The waiting member is cancelled: the account is empty, and still an account.
    let cancel_proof = pproof(&key3, "passkey:s1", &change("cancel", &rik(&key3), &eik(&e3), 1), NOW_MS, false);
    let c = ok(c, NOW_MS, super::retire::cancel_link(cancel_proof, eik(&e3), 1));
    assert_eq!(account(&c, &key3).expect("account").members, vec![]);
    let c = no(c, NOW_MS, NEEDS_NEW, signup_google(&key3, G2, 62, NOW_MS));
    drop(c);
}

#[test]
fn no_link_is_made_until_the_owner_accepts_the_wallets_opened_before_v3() {
    let (key, e) = (Passkey::es(1), alice_email());
    let mut c = passkey_setup();
    c.unrecorded_wallets = true;
    let c = no(c, NOW_MS, "Links wait until the owner accepts the wallets opened before v3", signup_email(&key, &e, 40, NOW_MS));
    let c = owner(c, NOW_MS, |c| c.accept_unrecorded_wallets());
    ok(c, NOW_MS, signup_email(&key, &e, 40, NOW_MS));
}

// ===================================================================================================================
// The backup: a fresh sign-in of this app
// ===================================================================================================================

#[test]
fn the_backup_must_have_no_wallet_and_be_in_no_account() {
    let e = alice_email();
    let base = passkey_setup();
    // It has a wallet of its own.
    let c = ok(base, NOW_MS, email_login(&e, 30, NOW_MS));
    let c = no(c, NOW_MS, HAS_WALLET, signup_email(&Passkey::es(1), &e, 40, NOW_MS));
    let c = no(c, NOW_MS, HAS_WALLET, signup_email(&Passkey::rs(0), &e, 41, NOW_MS));
    // It is a waiting member of another passkey's account: refused, and so is that account's root (a passkey
    // root's identity can't be a backup: its kind is passkey, and it is in an account).
    let other = Passkey::es(2);
    let c = signed_up(c, &other, 20);
    let g = "g-carol";
    let c = ok(c, NOW_MS, super::retire::link_google(&other, g, 0, NOW_MS));
    let c = no(c, NOW_MS, LINKED, signup_google(&Passkey::es(3), g, 42, NOW_MS));
    // It is that member once active.
    let later = NOW_MS + DELAY_MS;
    let c = ok(c, later, google_login(g, 43, later));
    assert_eq!(c.get_identity("s1".into(), "google".into(), g.into()).status, "member");
    let c = no(c, later, LINKED, signup_google(&Passkey::es(3), g, 44, later));
    // It is the root of an account and has no wallet (a Google identity that proposed a link before it derived).
    let root_g = "g-dave";
    let root = gik(root_g);
    let e2 = esub("dave@mail.example");
    let account_jwt = gtok(root_g, &nonce_of(&link_account_preimage(ME, "s1", &root, &eik(&e2), 0, &SALT)), later);
    let new_jwt = etok(&e2, &nonce_of(&link_new_preimage(ME, "s1", &root, EMAIL, 0, &SALT)), later);
    let c = ok(c, later, super::retire::link(account_jwt, new_jwt, 0));
    assert!(!c.opened.contains(&root));
    let c = no(c, later, LINKED, signup_google(&Passkey::es(3), root_g, 45, later));
    let c = no(c, later, LINKED, signup_email(&Passkey::es(3), &e2, 46, later));
    // That account emptied: still an account, still refused.
    let cancel_jwt = gtok(root_g, &nonce_of(&link_change_preimage(ME, "s1", "cancel", &root, &eik(&e2), 1, &SALT)), later);
    let c = ok(c, later, super::retire::cancel_link(cancel_jwt, eik(&e2), 1));
    assert!(c.accounts.get(&root).is_some_and(|a| a.members.is_empty()));
    let c = no(c, later, LINKED, signup_google(&Passkey::es(3), root_g, 47, later));
    // The member that left is free again: it has no wallet and no account of its own.
    let c = ok(c, later, signup_email(&Passkey::es(3), &e2, 48, later));
    assert_eq!(account(&c, &Passkey::es(3)).expect("account").members[0].key, h(&eik(&e2)));
}

#[test]
fn the_backup_is_a_token_of_a_client_of_this_scope() {
    let key = Passkey::es(1);
    let s = sess_at(40, NOW_MS);
    let proof = proof_at(&key, s, NOW_MS, true);
    let nonce = backup_nonce(&key, s);
    let claims = |aud: &str| super::retire::token_claims("https://accounts.google.com", aud, G, &nonce, NOW_MS);
    let cases = [
        // Another scope's client, Home's exit clients (Google's and the email issuer's).
        (compact(rk(4), GOOGLE_KID, &claims(B)), "Token is for another app"),
        (compact(rk(4), GOOGLE_KID, &claims(EXIT_G)), "Token is for an unregistered app"),
        (jws(&super::retire::token_claims(&email_iss(), EXIT_E, &alice_email(), &nonce, NOW_MS), &[(rk(0), HANA_KID)]), "Token is for an unregistered app"),
        // Expired, and signed by a key no issuer has.
        (compact(rk(4), GOOGLE_KID, &super::retire::token_claims("https://accounts.google.com", A, G, &nonce, NOW_MS - 3_600_000)), "Token expired"),
        (compact(rk(3), GOOGLE_KID, &claims(A)), "Invalid token signature"),
        // A passkey proof is never a backup, not even the passkey's own or another passkey's for the same nonce.
        (proof.clone(), "A passkey proof is not accepted here"),
        (Passkey::es(2).proof(&Claims { registering: true, aud: "passkey:s1".into(), expires_at_ms: NOW_MS + 600_000, nonce: env::sha256_array(signup_backup_preimage(ME, "s1", &s.nonce(), &rik(&key))), rp_id: RP.into(), origin: ORIGIN.into() }), "A passkey proof is not accepted here"),
    ];
    let mut c = passkey_setup();
    for (link, refused) in cases {
        let (after, err) = at(c, NOW_MS, signup(proof.clone(), link, s));
        assert_eq!(err.as_deref(), Some(refused));
        c = after;
    }
    assert_eq!(record_of(&c, &key), None, "every refused sign-up left nothing");
    assert!(!c.opened.contains(&rik(&key)));
}

// ===================================================================================================================
// Bound to this sign-up: the session, the passkey, the app, the deployment, the session key's signature
// ===================================================================================================================

#[test]
fn the_backup_token_is_bound_to_this_session_this_passkey_this_app_and_this_deployment() {
    let (key, e) = (Passkey::es(1), alice_email());
    let s = sess_at(40, NOW_MS);
    let proof = proof_at(&key, s, NOW_MS, true);
    let me = rik(&key);
    let other_session = sess_at(41, NOW_MS);
    let nonces = [
        // Another session (another key; the same key another expiry), another passkey, another scope, another
        // deployment.
        nonce_of(&signup_backup_preimage(ME, "s1", &other_session.nonce(), &me)),
        nonce_of(&signup_backup_preimage(ME, "s1", &Sess { expires_at_ms: s.expires_at_ms + 1, ..s }.nonce(), &me)),
        nonce_of(&signup_backup_preimage(ME, "s1", &s.nonce(), &rik(&Passkey::es(2)))),
        nonce_of(&signup_backup_preimage(ME, "s2", &s.nonce(), &me)),
        nonce_of(&signup_backup_preimage(OTHER_ME, "s1", &s.nonce(), &me)),
        // Nonces of other purposes: the session's own (a sign-in token), an automatic link's, a later link's.
        nonce_of(&s.preimage()),
        nonce_of(&crate::links::auto_link_preimage(ME, "s1", &s.nonce(), &me, JOIN_LINK_IDENTITY, &eik(&e), &me, 0, true)),
        nonce_of(&link_new_preimage(ME, "s1", &me, EMAIL, 0, &SALT)),
    ];
    let mut c = passkey_setup();
    for nonce in nonces {
        let (after, err) = at(c, NOW_MS, signup(proof.clone(), etok(&e, &nonce, NOW_MS), s));
        assert_eq!(err.as_deref(), Some(LINK_NONCE));
        c = after;
    }
    // A token with no nonce at all.
    let bare = jws(&json!({ "iss": email_iss(), "aud": "email:s1", "sub": e, "iat": NOW_MS / 1000 - 60, "exp": NOW_MS / 1000 + 600, "jti": "AAECAwQFBgcICQoLDA0ODw" }), &[(rk(0), HANA_KID)]);
    let c = no(c, NOW_MS, LINK_NONCE, signup(proof.clone(), bare, s));
    // The right one.
    let c = ok(c, NOW_MS, signup(proof, etok(&e, &backup_nonce(&key, s), NOW_MS), s));
    assert!(account(&c, &key).is_some());
}

#[test]
fn nobody_can_add_swap_or_strip_the_backup_of_someone_elses_sign_up() {
    let (key, e) = (Passkey::es(1), alice_email());
    let s = sess_at(40, NOW_MS);
    let proof = proof_at(&key, s, NOW_MS, true);
    let theirs = etok(&e, &backup_nonce(&key, s), NOW_MS);
    // An attacker's own backup, made for this very sign-up (they saw the session's parameters).
    let mine = gtok("g-mallory", &backup_nonce(&key, s), NOW_MS);
    let mut c = passkey_setup();
    // Added to a sign-up the user signed without one; swapped for the user's; the user's attached to a signature
    // over the plain payload.
    for (link, signed) in [(mine.clone(), None), (mine.clone(), Some(theirs.clone())), (theirs.clone(), None)] {
        let (after, err) = at(c, NOW_MS, signup_signed(proof.clone(), link, signed, s, None));
        assert_eq!(err.as_deref(), Some(BAD_SIG));
        c = after;
    }
    // Stripped: the user signed with the backup, the attacker sends the sign-up without it.
    let stripped = |c: &mut HanaSigner| {
        let sig = session_sig(40, 1, &passkey_ckd_request_bytes(&env::sha256_array(proof.as_bytes()), PK1, PK2, Some(&theirs)));
        let _ = c.create_session_and_derive(proof.clone(), "s1".into(), pk(40), s.expires_at_ms, SALT.to_vec(), 0, 3, sig, PK1.into(), PK2.into(), None, None);
    };
    let c = no(c, NOW_MS, BAD_SIG, stripped);
    // A mode can't be sent with it, whichever: the session key signs no mode byte for a passkey.
    let c = no(c, NOW_MS, NO_MODE, signup_signed(proof.clone(), theirs.clone(), Some(theirs.clone()), s, Some(true)));
    let c = no(c, NOW_MS, NO_MODE, signup_signed(proof.clone(), theirs.clone(), Some(theirs.clone()), s, Some(false)));
    // The token login's linked payload (with a mode byte) is not the passkey's.
    let linked = |c: &mut HanaSigner| {
        let sig = session_sig(40, 1, &crate::sessions::linked_ckd_request_bytes(PK1, PK2, &theirs, true));
        let _ = c.create_session_and_derive(proof.clone(), "s1".into(), pk(40), s.expires_at_ms, SALT.to_vec(), 0, 3, sig, PK1.into(), PK2.into(), Some(theirs.clone()), None);
    };
    let c = no(c, NOW_MS, BAD_SIG, linked);
    assert_eq!(record_of(&c, &key), None);
    // The user's own sign-up still goes through, with the user's backup.
    let c = ok(c, NOW_MS, signup(proof, theirs, s));
    assert_eq!(account(&c, &key).expect("account").members[0].key, h(&eik(&e)));
}

#[test]
fn a_sign_up_with_a_backup_works_once() {
    let (key, e) = (Passkey::es(1), alice_email());
    let s = sess_at(40, NOW_MS);
    let proof = proof_at(&key, s, NOW_MS, true);
    let link = etok(&e, &backup_nonce(&key, s), NOW_MS);
    let c = ok(passkey_setup(), NOW_MS, signup(proof.clone(), link.clone(), s));
    // The same call again, now and later in the session's life.
    let c = no(c, NOW_MS, "Session key already in use", signup(proof.clone(), link.clone(), s));
    let c = no(c, NOW_MS + 60_000, "Session key already in use", signup(proof.clone(), link.clone(), s));
    // The backup token with a fresh sign-up of the same passkey (a new session): its wallet exists now.
    let s2 = sess_at(41, NOW_MS);
    let c = no(c, NOW_MS, NEEDS_NEW, signup(proof_at(&key, s2, NOW_MS, true), link.clone(), s2));
    // A second backup at once, with everything fresh: the wallet exists now.
    let c = no(c, NOW_MS, NEEDS_NEW, signup_google(&key, G, 42, NOW_MS));
    // The same backup for another passkey's sign-up: the token names this passkey, and the backup is now a member.
    let other = Passkey::es(2);
    let s3 = sess_at(43, NOW_MS);
    let c = no(c, NOW_MS, LINK_NONCE, signup(proof_at(&other, s3, NOW_MS, true), link, s3));
    let c = no(c, NOW_MS, LINKED, signup_email(&other, &e, 44, NOW_MS));
    // Once the session has ended its key can be used again, but not with this proof or token: their nonce names the
    // old expiry, which is in the past.
    let after = s.expires_at_ms + 1;
    let c = no(c, after, "Session expiry must be within 7 days", signup(proof_at(&key, s, after, true), etok(&e, &backup_nonce(&key, s), after), s));
    assert_eq!(account(&c, &key).expect("account").members.len(), 1);
}

// ===================================================================================================================
// The exit client, the pause, the session cap
// ===================================================================================================================

#[test]
fn not_through_home_not_while_paused_and_within_the_session_cap() {
    let (key, e) = (Passkey::es(1), alice_email());
    let c = passkey_setup();
    // Through Passport Home (the passkey exit client): an exit session carries no link.
    let s = Sess { scope: "s1", seed: 40, expires_at_ms: NOW_MS + 600_000, max_uses: 1, key_index: 0 };
    let home = pproof(&key, HOME, &s.preimage(), NOW_MS, true);
    let c = no(c, NOW_MS, "An exit session can't carry a link", signup(home, etok(&e, &backup_nonce(&key, s), NOW_MS), s));
    // While paused: refused before anything is read.
    let c = owner(c, NOW_MS, |c| c.pause());
    let c = no(c, NOW_MS, "Paused", signup_email(&key, &e, 41, NOW_MS));
    let c = owner(c, NOW_MS, |c| c.unpause());
    // The unpause raised the unlock floor: a backup chosen at sign-up is active at once all the same (as an immediate
    // automatic link is; the wallet is new, so there is nothing for the floor to hold back).
    assert!(c.changes_unlock_floor_ms > NOW_MS);
    // A session of exactly 7 days carries a backup; a millisecond more is refused as for any session.
    let long = Sess { scope: "s1", seed: 42, expires_at_ms: NOW_MS + MAX_SESSION_MS + 1, max_uses: 3, key_index: 0 };
    let c = no(c, NOW_MS, "Session expiry must be within 7 days", signup(proof_at(&key, long, NOW_MS, true), etok(&e, &backup_nonce(&key, long), NOW_MS), long));
    let week = Sess { expires_at_ms: NOW_MS + MAX_SESSION_MS, ..long };
    let c = ok(c, NOW_MS, signup(proof_at(&key, week, NOW_MS, true), etok(&e, &backup_nonce(&key, week), NOW_MS), week));
    let view = account(&c, &key).expect("account");
    assert!(view.members[0].active && c.member_active(&c.accounts.get(&rik(&key)).unwrap().members[0], NOW_MS));
    let c = ok(c, NOW_MS + 1, email_login(&e, 43, NOW_MS + 1));
    assert_eq!(path_of(&c, 43), root_path(&key));
}

// ===================================================================================================================
// Removal and the root's power afterwards
// ===================================================================================================================

#[test]
fn a_sign_up_backup_can_ask_for_a_removal_at_once_and_the_removal_still_waits_its_own_seven_days() {
    let (key, e) = (Passkey::es(1), alice_email());
    let c = ok(passkey_setup(), NOW_MS, signup_email(&key, &e, 40, NOW_MS));
    assert_eq!(epoch(&c, &key), 1);
    // The backup asks at once (it is active); the removal waits the removal wait, not a moment less.
    let (c, err) = at(c, NOW_MS + 1, retire(by_email(&e, &key, RETIRE_ACTION, 1, NOW_MS + 1), 1));
    assert_eq!(err, None);
    let due = NOW_MS + 1 + DEFAULT_RETIRE_DELAY_MS;
    assert_eq!(removal(&c, &key).map(|r| (r.effective_at_ms, r.in_force)), Some((due, false)));
    // The passkey still signs in and can stop it.
    let c = ok(c, NOW_MS + 2, key_login(&key, 41, NOW_MS + 2));
    let c = ok(c, NOW_MS + 3, cancel(by_key(&key, CANCEL_RETIRE_ACTION, 2, NOW_MS + 3), 2));
    assert_eq!(removal(&c, &key), None);
    // Asked again and left to take force: the passkey is refused, the backup holds the wallet and the root's power
    // (`acting_root`), and as the last sign-in it can't leave.
    let c = ok(c, NOW_MS + 4, retire(by_email(&e, &key, RETIRE_ACTION, 3, NOW_MS + 4), 3));
    let due = NOW_MS + 4 + DEFAULT_RETIRE_DELAY_MS;
    assert_eq!(c.acting_root(&rik(&key), due - 1), rik(&key));
    assert_eq!(c.acting_root(&rik(&key), due), eik(&e));
    let c = no(c, due, REMOVED, key_login(&key, 42, due));
    let c = ok(c, due, email_login(&e, 43, due));
    assert_eq!(path_of(&c, 43), root_path(&key));
    let ep = epoch(&c, &key);
    no(c, due, KEEP_ONE, unlink(etok(&e, &nonce_of(&change("unlink", &rik(&key), &eik(&e), ep)), due), eik(&e), ep));
}

#[test]
fn the_passkey_can_remove_its_sign_up_backup_and_then_gets_no_new_one_at_once() {
    let key = Passkey::es(1);
    let c = ok(passkey_setup(), NOW_MS, signup_google(&key, G, 40, NOW_MS));
    // The root unlinks the backup it chose (the passkey's ordinary proof): sessions on the wallet opened before are
    // refused from then, and the backup opens its own path again.
    let proof = pproof(&key, "passkey:s1", &change("unlink", &rik(&key), &gik(G), 1), NOW_MS + 1, false);
    let c = ok(c, NOW_MS + 1, unlink(proof, gik(G), 1));
    assert_eq!(account(&c, &key).expect("account").unlinked, vec![h(&gik(G))]);
    let c = ok(c, NOW_MS + 2, google_login(G, 41, NOW_MS + 2));
    assert_eq!(path_of(&c, 41), format!("s1#google#{G}#0"));
    // The passkey has its wallet and an account: a new backup waits the link wait.
    no(c, NOW_MS + 2, NEEDS_NEW, signup_email(&key, &alice_email(), 42, NOW_MS + 2));
}

// ===================================================================================================================
// Who pays
// ===================================================================================================================

#[test]
fn a_direct_caller_pays_for_the_account_and_the_member_too_and_a_sponsor_pays_nothing() {
    let (key, e) = (Passkey::es(1), alice_email());
    let s = sess_at(40, NOW_MS);
    let call = || signup(proof_at(&key, s, NOW_MS, true), etok(&e, &backup_nonce(&key, s), NOW_MS), s);
    // What a sign-up without a backup costs, measured, then what the backup adds.
    let (c, err) = receipt(passkey_setup(), MALLORY, NOW_MS, NearToken::from_near(1), login_call(&proof_at(&key, s, NOW_MS, true), s));
    assert_eq!(err, None);
    let plain = NearToken::from_near(1).as_yoctonear() - transfers()[0].1;
    drop(c);
    let (before_c, before) = storage_of(passkey_setup());
    let (c, err) = receipt(before_c, MALLORY, NOW_MS, NearToken::from_near(1), call());
    assert_eq!(err, None);
    let with_backup = NearToken::from_near(1).as_yoctonear() - transfers()[0].1;
    let (c, after) = storage_of(c);
    // Every record the call added was charged: the passkey's record, the wallet mark, the session, and now the
    // account, the member's record and the link counter's entries. Not the contract's own state entry, whose link
    // counter window grows once, as in every link method (`link_identity` measures the same way).
    let size = |m: &HashMap<Vec<u8>, Vec<u8>>| m.iter().filter(|(k, _)| k.as_slice() != b"STATE").map(|(k, v)| 40 + k.len() as u64 + v.len() as u64).sum::<u64>();
    assert_eq!(with_backup, yocto(size(&after) - size(&before)));
    assert!(with_backup > plain);
    drop(c);
    // One yoctoNEAR short: refused, nothing stored.
    let (c, before) = storage_of(passkey_setup());
    let (c, err) = receipt(c, MALLORY, NOW_MS, NearToken::from_yoctonear(with_backup - 1), call());
    assert_eq!(err, Some(format!("Attached deposit doesn't cover storage: need {with_backup} yoctoNEAR")));
    assert_eq!(storage_of(c).1, before);
    // A sponsor pays nothing and gets back what it attached.
    let (_, err) = receipt(passkey_setup(), RELAYER, NOW_MS, NearToken::from_yoctonear(5), call());
    assert_eq!((err, transfers()), (None, vec![(RELAYER.to_string(), 5)]));
}

// ===================================================================================================================
// The shared vectors (packages/core/test/vectors/passkey-signup-backup-v1.json; the TypeScript side reads the same file)
// ===================================================================================================================

/// Read through the repo root, so it is listed in `RUST_EXTERNAL_INPUTS` (scripts/ci-changes.mjs).
fn signup_vectors() -> Value {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).parent().and_then(|c| c.parent()).expect("repo root").join("packages").join("core").join("test").join("vectors").join("passkey-signup-backup-v1.json");
    serde_json::from_str(&std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()))).expect("JSON")
}

#[test]
fn the_sign_up_backup_vectors_reproduce_byte_for_byte() {
    let file = signup_vectors();
    let i = &file["inputs"];
    let (signer, scope) = (wa::s(i, "signer"), wa::s(i, "scope_id"));
    let session = &i["session"];
    let key = wa::bytes_of(session, "session_public_key_hex");
    let salt = wa::bytes_of(session, "salt_hex");
    let preimage = sessions::session_nonce_preimage(&SessionCommitment {
        signer,
        scope_id: scope,
        session_public_key: &key,
        expires_at_ms: session["expires_at_ms"].as_u64().unwrap(),
        key_index: session["key_index"].as_u64().unwrap() as u32,
        max_uses: session["max_uses"].as_u64().unwrap() as u32,
        salt: &salt,
    });
    assert_eq!(hex(&preimage), wa::s(session, "preimage_hex"));
    let session_hash = env::sha256_array(&preimage);
    assert_eq!(hex(&session_hash), wa::s(session, "hash_hex"));
    let passkey = &i["passkey"];
    let passkey_key = PasskeyKey { alg: passkey["alg"].as_u64().unwrap() as u8, key: wa::bytes_of(passkey, "public_key") };
    assert_eq!(passkey_key.sub(), wa::s(passkey, "sub"));
    let passkey_ik: IdentityKey = wa::bytes_of(passkey, "ik_hex").try_into().unwrap();
    assert_eq!(ik(scope, PASSKEY, &passkey_key.sub()), passkey_ik);
    for v in file["vectors"].as_array().unwrap() {
        let name = wa::s(v, "name");
        let v_scope = v["scope_id"].as_str().unwrap_or(scope);
        let v_hash: [u8; 32] = v.get("session_hash_hex").map_or(session_hash, |_| wa::bytes_of(v, "session_hash_hex").try_into().unwrap());
        let v_ik: IdentityKey = v.get("root_ik_hex").map_or(passkey_ik, |_| wa::bytes_of(v, "root_ik_hex").try_into().unwrap());
        let bytes = signup_backup_preimage(v["signer"].as_str().unwrap_or(signer), v_scope, &v_hash, &v_ik);
        assert_eq!(hex(&bytes), wa::s(v, "preimage_hex"), "{name}");
        assert_eq!(bytes.len() as u64, v["preimage_bytes"].as_u64().unwrap(), "{name}");
        assert_eq!(hex(&env::sha256(&bytes)), wa::s(v, "nonce_hex"), "{name}");
        assert_eq!(nonce_of(&bytes), wa::s(v, "nonce_claim"), "{name}");
    }
    // The login's payload with this backup: the passkey CKD payload with the link byte 1 and the token's hash.
    let p = &file["payload"];
    let link = wa::s(p, "link_jwt");
    let proof_hash: [u8; 32] = wa::bytes_of(p, "proof_hash_hex").try_into().unwrap();
    let payload = passkey_ckd_request_bytes(&proof_hash, wa::s(p, "pk1"), wa::s(p, "pk2"), Some(link));
    assert_eq!(hex(&payload), wa::s(p, "payload_hex"));
}

// ===================================================================================================================
// The rule, by random sequences
// ===================================================================================================================

/// xorshift64*: a fixed stream per seed, so a failure names a seed that replays.
struct Rng(u64);

impl Rng {
    fn below(&mut self, n: u64) -> u64 {
        self.0 ^= self.0 >> 12;
        self.0 ^= self.0 << 25;
        self.0 ^= self.0 >> 27;
        (self.0.wrapping_mul(0x2545_F491_4F6C_DD1D) >> 33) % n
    }
}

/// Over random sequences of sign-ups (with and without a backup, registering and ordinary), bare sessions, sign-ins,
/// later links and unlinks by three passkeys and four backups: a member is active in the very call that added it only
/// in a call that found the root with no wallet, no link and no account, and left it with its wallet opened (the
/// call made the wallet); every other member made by a call waits the link wait.
#[test]
fn after_any_sequence_a_backup_is_active_at_once_only_in_the_call_that_made_its_wallet() {
    let keys = [Passkey::es(1), Passkey::es(2), Passkey::rs(0)];
    let emails = [esub("one@mail.example"), esub("two@mail.example")];
    let googles = ["g-one", "g-two"];
    let mut seen: std::collections::BTreeMap<&str, u32> = std::collections::BTreeMap::new();
    for walk in 1..=8u64 {
        let mut rng = Rng(walk.wrapping_mul(0x9E37_79B9_7F4A_7C15));
        let mut c = passkey_setup();
        let (mut now, mut seed) = (NOW_MS, 100u8);
        for step in 0..40 {
            now += [0, 1, 60_000, DELAY_MS][rng.below(4) as usize];
            seed = seed.wrapping_add(1).max(100);
            let key = &keys[rng.below(3) as usize];
            let which = rng.below(4) as usize;
            let (provider, sub) = if which < 2 { (EMAIL, emails[which].clone()) } else { ("google", googles[which - 2].to_string()) };
            let backup = ik("s1", provider, &sub);
            let s = sess_at(seed, now);
            let backup_token = |nonce: String| if provider == EMAIL { etok(&sub, &nonce, now) } else { gtok(&sub, &nonce, now) };
            let root = rik(key);
            let before = (c.opened.contains(&root), c.links.contains_key(&root), c.accounts.contains_key(&root));
            let members_before: Vec<IdentityKey> = c.accounts.get(&root).map(|a| a.members.iter().map(|m| m.key).collect()).unwrap_or_default();
            let ep = epoch(&c, key);
            let pick = rng.below(7);
            let call: Box<dyn FnOnce(&mut HanaSigner)> = match pick {
                0 | 1 => Box::new(signup(proof_at(key, s, now, pick == 0), backup_token(backup_nonce(key, s)), s)),
                2 => Box::new(login_call_owned(proof_at(key, s, now, true), s)),
                3 => Box::new(open_call_owned(proof_at(key, s, now, true), s)),
                4 => {
                    let account = pproof(key, "passkey:s1", &link_account_preimage(ME, "s1", &root, &backup, ep, &SALT), now, false);
                    Box::new(super::retire::link(account, backup_token(nonce_of(&link_new_preimage(ME, "s1", &root, provider, ep, &SALT))), ep))
                }
                5 => Box::new(unlink(pproof(key, "passkey:s1", &change("unlink", &root, &backup, ep), now, false), backup, ep)),
                _ => {
                    if provider == EMAIL {
                        Box::new(email_login(&sub, seed, now))
                    } else {
                        Box::new(google_login(&sub, seed, now))
                    }
                }
            };
            let (after, err) = at(c, now, call);
            c = after;
            let name = ["signup_registering", "signup_ordinary", "login", "bare", "link_identity", "unlink", "backup_login"][pick as usize];
            if err.is_none() {
                *seen.entry(name).or_default() += 1;
            }
            if let Some(err) = &err {
                assert!(!err.contains("Corrupt") && !err.contains("expect") && !err.contains("account of a member"), "walk {walk} step {step}: {err}");
            }
            // Every member this call added to the root's account.
            let added: Vec<Member> = c.accounts.get(&root).map(|a| a.members.iter().filter(|m| !members_before.contains(&m.key)).cloned().collect()).unwrap_or_default();
            for m in added {
                if c.member_active(&m, now) {
                    *seen.entry("active_at_once").or_default() += 1;
                    assert!(pick <= 1, "walk {walk} step {step}: a member active at once from {name}");
                    assert_eq!(before, (false, false, false), "walk {walk} step {step}: at once, but the passkey was not new");
                    assert!(c.opened.contains(&root), "walk {walk} step {step}: at once, and the call made no wallet");
                    assert!(m.active && !m.auto && m.effective_at_ms == now);
                } else {
                    *seen.entry("waiting").or_default() += 1;
                    assert!(m.effective_at_ms >= now + DELAY_MS, "walk {walk} step {step}: a later link that waits less than the link wait");
                }
            }
        }
    }
    for what in ["signup_registering", "signup_ordinary", "login", "link_identity", "unlink", "backup_login", "active_at_once", "waiting"] {
        assert!(seen.get(what).copied().unwrap_or(0) > 0, "the walks never did: {what} ({seen:?})");
    }
}

fn login_call_owned(proof: String, s: Sess) -> impl FnOnce(&mut HanaSigner) {
    move |c| login_call(&proof, s)(c)
}

fn open_call_owned(proof: String, s: Sess) -> impl FnOnce(&mut HanaSigner) {
    move |c| open_call(&proof, s)(c)
}

// ===================================================================================================================
// The client's gate (D1038): the sign-in window offers the sign-up backup only where `get_config` lists
// `retire_delay_ms` (layout v7), on both providers. That is sound only while every build whose config lists
// `retire_delay_ms` also has `signup_link`: this test fails if the two are ever parted.
// ===================================================================================================================

#[test]
fn the_v7_mark_the_window_gates_on_comes_with_signup_link() {
    let e = alice_email();
    let key = Passkey::es(7);
    let s = sess_at(70, NOW_MS);
    let c = passkey_setup();
    // The mark: `get_config` lists `retire_delay_ms`, as a positive number (serialised under that name).
    let config = serde_json::to_value(c.get_config()).expect("config");
    assert!(config.get("retire_delay_ms").and_then(|v| v.as_u64()).is_some_and(|ms| ms > 0), "the v7 mark");
    // The same build takes a passkey sign-up's backup as `link_jwt`: no refusal, and the backup is a member at once.
    let (c, err) = at(c, NOW_MS, signup(proof_at(&key, s, NOW_MS, true), etok(&e, &backup_nonce(&key, s), NOW_MS), s));
    assert_eq!(err, None);
    let view = account(&c, &key).expect("an account");
    assert_eq!(view.members.len(), 1);
    assert!(view.members[0].active);
}
