//! Removing a passkey from its wallet (`retire.rs`, layout v7; docs/passkey-spec.md "Removing a passkey: the design of
//! its own piece", D1005, D1013), and what it needs from the link methods: a passkey wallet that can be given a
//! backup (`link_identity`, `cancel_link` and `unlink_identity` take the account's ordinary passkey proof).
//!
//! The times: the passkey signs up at `NOW_MS` and links its backup in the same block, so the backup is active at
//! `T1` (one link wait later). The removal wait is set to the link wait here (as on sandbox-dev), so a removal asked
//! at `T1` is due at `T2`. Every proof and token is made for the time of its call.

use super::*;
use crate::links::{link_account_preimage, link_change_preimage, link_new_preimage};
use crate::retire::{Retirement, RetirementView, DEFAULT_RETIRE_DELAY_MS, MAX_RETIRE_DELAY_MS};

mod more;

pub(super) const T1: u64 = NOW_MS + DELAY_MS;
pub(super) const T2: u64 = T1 + DELAY_MS;
pub(super) const RETIRE: &str = "retire-root";
pub(super) const CANCEL: &str = "cancel-retire-root";
pub(super) const REMOVED: &str = "This sign-in was removed from its wallet";
pub(super) const KEEP_ONE: &str = "A wallet must keep one sign-in";
pub(super) const SESSION_CUT: &str = "This session was opened before a sign-in was removed, sign in again";
pub(super) const WAITING: &str = "A removal is already waiting";
pub(super) const NONE_WAITING: &str = "No removal is waiting";
pub(super) const BAD_NONCE: &str = "Link nonce doesn't match";
pub(super) const NOT_REGISTERING: &str = "A registering proof is not accepted here";

// ===================================================================================================================
// Proofs, tokens and calls
// ===================================================================================================================

pub(super) fn rik(key: &Passkey) -> IdentityKey {
    ik("s1", PASSKEY, &key.sub())
}

pub(super) fn root_path(key: &Passkey) -> String {
    format!("s1#passkey#{}#0", key.sub())
}

/// A passkey proof for `aud` whose nonce is the hash of `preimage`, good for ten minutes from `ms`.
pub(super) fn pproof(key: &Passkey, aud: &str, preimage: &[u8], ms: u64, registering: bool) -> String {
    key.proof(&Claims { registering, aud: aud.into(), expires_at_ms: ms + 600_000, nonce: env::sha256_array(preimage), rp_id: RP.into(), origin: ORIGIN.into() })
}

pub(super) fn token_claims(iss: &str, aud: &str, sub: &str, nonce: &str, ms: u64) -> Value {
    json!({ "iss": iss, "aud": aud, "sub": sub, "iat": ms / 1000 - 60, "exp": ms / 1000 + 600, "nonce": nonce, "jti": "AAECAwQFBgcICQoLDA0ODw" })
}

/// An email token in s1's email client, good around `ms`.
pub(super) fn etok(e: &str, nonce: &str, ms: u64) -> String {
    jws(&token_claims(&email_iss(), "email:s1", e, nonce, ms), &[(rk(0), HANA_KID)])
}

/// A Google token in s1's client `A`, good around `ms`.
pub(super) fn gtok(g: &str, nonce: &str, ms: u64) -> String {
    compact(rk(4), GOOGLE_KID, &token_claims("https://accounts.google.com", A, g, nonce, ms))
}

/// The `link_change` preimage in s1 (signer `ME`, salt `SALT`). For the two removal actions `actor` is who asks; for
/// the link actions the same field is the member acted on.
pub(super) fn change(action: &str, root: &IdentityKey, actor: &IdentityKey, epoch: u64) -> Vec<u8> {
    link_change_preimage(ME, "s1", action, root, actor, epoch, &SALT)
}

/// The root passkey's own proof of a removal action.
pub(super) fn by_key(key: &Passkey, action: &str, epoch: u64, ms: u64) -> String {
    pproof(key, "passkey:s1", &change(action, &rik(key), &rik(key), epoch), ms, false)
}

/// The email backup's token for a removal action on `key`'s wallet.
pub(super) fn by_email(e: &str, key: &Passkey, action: &str, epoch: u64, ms: u64) -> String {
    etok(e, &nonce_of(&change(action, &rik(key), &eik(e), epoch)), ms)
}

pub(super) fn by_google(g: &str, key: &Passkey, action: &str, epoch: u64, ms: u64) -> String {
    gtok(g, &nonce_of(&change(action, &rik(key), &gik(g), epoch)), ms)
}

/// One relayed call at `ms` as a receipt: the state after it and the refusal, if any.
pub(super) fn at(c: HanaSigner, ms: u64, call: impl FnOnce(&mut HanaSigner)) -> (HanaSigner, Option<String>) {
    receipt(c, RELAYER, ms, ZERO, call)
}

#[track_caller]
pub(super) fn ok(c: HanaSigner, ms: u64, call: impl FnOnce(&mut HanaSigner)) -> HanaSigner {
    let (c, err) = at(c, ms, call);
    assert_eq!(err, None);
    c
}

#[track_caller]
pub(super) fn no(c: HanaSigner, ms: u64, expected: &str, call: impl FnOnce(&mut HanaSigner)) -> HanaSigner {
    let (c, err) = at(c, ms, call);
    assert_eq!(err.as_deref(), Some(expected));
    c
}

pub(super) fn owner(c: HanaSigner, ms: u64, call: impl FnOnce(&mut HanaSigner)) -> HanaSigner {
    let (c, err) = receipt(c, ADMIN, ms, ZERO, call);
    assert_eq!(err, None);
    c
}

pub(super) fn retire(jwt: String, epoch: u64) -> impl FnOnce(&mut HanaSigner) {
    move |c| ignore(c.retire_root("s1".into(), jwt, epoch, SALT.to_vec()))
}

pub(super) fn cancel(jwt: String, epoch: u64) -> impl FnOnce(&mut HanaSigner) {
    move |c| c.cancel_retire_root("s1".into(), jwt, epoch, SALT.to_vec())
}

/// `link_identity`: `new` (a token whose nonce `new_nonce` makes) joins the account `account_jwt` proves.
pub(super) fn link(account_jwt: String, new_jwt: String, epoch: u64) -> impl FnOnce(&mut HanaSigner) {
    move |c| ignore(c.link_identity("s1".into(), account_jwt, new_jwt, epoch, SALT.to_vec()))
}

/// The root passkey adds the email identity `e` as a backup.
pub(super) fn link_email<'a>(key: &'a Passkey, e: &'a str, epoch: u64, ms: u64) -> impl FnOnce(&mut HanaSigner) + 'a {
    let (root, new) = (rik(key), eik(e));
    let account = pproof(key, "passkey:s1", &link_account_preimage(ME, "s1", &root, &new, epoch, &SALT), ms, false);
    link(account, etok(e, &nonce_of(&link_new_preimage(ME, "s1", &root, EMAIL, epoch, &SALT)), ms), epoch)
}

/// The root passkey adds the Google identity `g` as a backup.
pub(super) fn link_google<'a>(key: &'a Passkey, g: &'a str, epoch: u64, ms: u64) -> impl FnOnce(&mut HanaSigner) + 'a {
    let (root, new) = (rik(key), gik(g));
    let account = pproof(key, "passkey:s1", &link_account_preimage(ME, "s1", &root, &new, epoch, &SALT), ms, false);
    link(account, gtok(g, &nonce_of(&link_new_preimage(ME, "s1", &root, "google", epoch, &SALT)), ms), epoch)
}

pub(super) fn unlink(jwt: String, member: IdentityKey, epoch: u64) -> impl FnOnce(&mut HanaSigner) {
    move |c| c.unlink_identity("s1".into(), jwt, h(&member), epoch, SALT.to_vec())
}

pub(super) fn cancel_link(jwt: String, member: IdentityKey, epoch: u64) -> impl FnOnce(&mut HanaSigner) {
    move |c| c.cancel_link("s1".into(), jwt, h(&member), epoch, SALT.to_vec())
}

/// How long the sessions opened here last: longer than the waits, so that what ends one is never its own expiry.
pub(super) const SESSION_MS: u64 = 6 * HOUR_MS;

/// The session a login at `ms` with key `seed` commits to: `SESSION_MS` long, 3 uses, key index 0.
pub(super) fn sess_at(seed: u8, ms: u64) -> Sess {
    Sess { scope: "s1", seed, expires_at_ms: ms + SESSION_MS, max_uses: 3, key_index: 0 }
}

/// A sign-in with the passkey (an ordinary proof for `aud`) that derives once.
pub(super) fn key_login_for<'a>(key: &'a Passkey, aud: &'a str, seed: u8, ms: u64) -> impl FnOnce(&mut HanaSigner) + 'a {
    move |c| {
        let s = sess_at(seed, ms);
        let proof = pproof(key, aud, &s.preimage(), ms, false);
        login_call(&proof, s)(c)
    }
}

pub(super) fn key_login(key: &Passkey, seed: u8, ms: u64) -> impl FnOnce(&mut HanaSigner) + '_ {
    key_login_for(key, "passkey:s1", seed, ms)
}

pub(super) fn token_login(jwt: String, seed: u8, ms: u64) -> impl FnOnce(&mut HanaSigner) {
    move |c| {
        let _ = c.create_session_and_derive(jwt, "s1".into(), pk(seed), ms + SESSION_MS, SALT.to_vec(), 0, 3, login_sig(seed, None, None), PK1.into(), PK2.into(), None, None);
    }
}

pub(super) fn email_login(e: &str, seed: u8, ms: u64) -> impl FnOnce(&mut HanaSigner) {
    token_login(etok(e, &nonce_for("s1", seed, ms + SESSION_MS, 3, 0), ms), seed, ms)
}

pub(super) fn google_login(g: &str, seed: u8, ms: u64) -> impl FnOnce(&mut HanaSigner) {
    token_login(gtok(g, &nonce_for("s1", seed, ms + SESSION_MS, 3, 0), ms), seed, ms)
}

pub(super) fn derive_again(seed: u8) -> impl FnOnce(&mut HanaSigner) {
    move |c| derive(c, seed, 2)
}

/// The removal as `get_account` shows it at the mocked block time.
pub(super) fn removal(c: &HanaSigner, key: &Passkey) -> Option<RetirementView> {
    c.get_account("s1".into(), PASSKEY.into(), key.sub()).and_then(|a| a.retirement)
}

/// The same at `ms`, with nothing else changed.
pub(super) fn removal_at(c: HanaSigner, key: &Passkey, ms: u64) -> (HanaSigner, Option<RetirementView>) {
    let (c, storage) = storage_of(c);
    drop(c);
    chain(ANYONE, ms, ZERO, storage);
    let c: HanaSigner = env::state_read().expect("contract state");
    let view = removal(&c, key);
    // Both views say the same.
    assert_eq!(c.get_identity("s1".into(), PASSKEY.into(), key.sub()).retirement, view);
    (c, view)
}

pub(super) fn epoch(c: &HanaSigner, key: &Passkey) -> u64 {
    c.get_identity("s1".into(), PASSKEY.into(), key.sub()).account_epoch
}

pub(super) fn waiting(by: &IdentityKey, asked: u64, due: u64) -> Option<RetirementView> {
    Some(RetirementView { requested_by: h(by), requested_at_ms: asked, effective_at_ms: due, in_force: false, in_force_at_ms: None, recorded: false })
}

fn in_force(by: &IdentityKey, asked: u64, since: u64, recorded: bool) -> Option<RetirementView> {
    Some(RetirementView { requested_by: h(by), requested_at_ms: asked, effective_at_ms: since, in_force: true, in_force_at_ms: Some(since), recorded })
}

/// A passkey wallet (the passkey signed up at `NOW_MS` with session key 20) whose root added the email identity `e`
/// as a backup in the same block: epoch 1, the backup active from `T1`. The removal wait is the link wait.
fn wallet(key: &Passkey, e: &str) -> HanaSigner {
    let mut c = signed_up(passkey_setup(), key, 20);
    c.retire_delay_ms = DELAY_MS;
    ok(c, NOW_MS, link_email(key, e, 0, NOW_MS))
}

/// `wallet` with the removal asked by the passkey at `T1`: epoch 2, due at `T2`.
fn retiring(key: &Passkey, e: &str) -> HanaSigner {
    ok(wallet(key, e), T1, retire(by_key(key, RETIRE, 1, T1), 1))
}

fn bob() -> String {
    esub("bob@corp.example")
}

// ===================================================================================================================
// A passkey wallet gets a backup (D1013: the link methods take the account's ordinary passkey proof)
// ===================================================================================================================

#[test]
fn a_passkey_root_adds_a_backup_that_opens_the_same_wallet_after_the_link_wait() {
    let (key, e) = (Passkey::es(1), bob());
    let c = wallet(&key, &e);
    assert_eq!(events_named("identity_link_proposed"), vec![json!({"scope_id":"s1","root":h(&rik(&key)),"member":h(&eik(&e)),"provider":"email","effective_at_ms":T1,"auto":false})]);
    let account = c.get_account("s1".into(), PASSKEY.into(), key.sub()).expect("the account");
    assert_eq!((account.root.provider.as_str(), account.root.sub.clone(), account.epoch, account.members.len(), account.retirement.clone()), (PASSKEY, key.sub(), 1, 1, None));
    assert_eq!(c.get_identity("s1".into(), EMAIL.into(), e.clone()).status, "pending");
    // Before the wait the backup opens nothing; after it, the passkey's path, which the MPC is asked for.
    let c = no(c, T1 - 1, "Sign-in method link is pending", email_login(&e, 30, T1 - 1));
    let c = ok(c, T1, email_login(&e, 30, T1));
    assert_eq!(mpc_paths(), vec![root_path(&key)]);
    assert_eq!(path_of(&c, 30), root_path(&key));
    // The passkey goes on opening it too.
    let c = ok(c, T1, key_login(&key, 31, T1));
    assert_eq!(path_of(&c, 31), root_path(&key));
}

#[test]
fn the_account_proof_of_a_link_must_be_an_ordinary_passkey_proof_for_this_scope_and_these_bytes() {
    let (key, e) = (Passkey::es(1), bob());
    let (root, new) = (rik(&key), eik(&e));
    let c = signed_up(passkey_setup(), &key, 20);
    let preimage = link_account_preimage(ME, "s1", &root, &new, 0, &SALT);
    let new_tok = || etok(&e, &nonce_of(&link_new_preimage(ME, "s1", &root, EMAIL, 0, &SALT)), NOW_MS);
    // A registering proof, however right its bytes.
    let c = no(c, NOW_MS, NOT_REGISTERING, link(pproof(&key, "passkey:s1", &preimage, NOW_MS, true), new_tok(), 0));
    // A proof made for Passport Home, or for another scope's client: `session_scope` decides, never the exit list.
    let c = no(c, NOW_MS, "Token is for an unregistered app", link(pproof(&key, HOME, &preimage, NOW_MS, false), new_tok(), 0));
    let mut c = no(c, NOW_MS, "Token is for an unregistered app", link(pproof(&key, "passkey:s2", &preimage, NOW_MS, false), new_tok(), 0));
    // The nonce: a session's, another epoch's, another new identity's, the new identity's own preimage.
    let other = link_account_preimage(ME, "s1", &root, &gik(G), 0, &SALT);
    for wrong in [sess_at(31, NOW_MS).preimage(), link_account_preimage(ME, "s1", &root, &new, 1, &SALT), other, link_new_preimage(ME, "s1", &root, EMAIL, 0, &SALT)] {
        let (after, err) = at(c, NOW_MS, link(pproof(&key, "passkey:s1", &wrong, NOW_MS, false), new_tok(), 0));
        assert_eq!(err.as_deref(), Some(BAD_NONCE));
        c = after;
    }
    // A passkey that has no record (it never signed in) proves nothing.
    let stranger = Passkey::es(2);
    let (c, err) = at(c, NOW_MS, link(pproof(&stranger, "passkey:s1", &link_account_preimage(ME, "s1", &rik(&stranger), &new, 0, &SALT), NOW_MS, false), new_tok(), 0));
    assert!(is_passkey_refusal(&err.expect("refused")));
    // The new identity is a token still: a passkey can't join an account as a member in this layout.
    let second = signed_up(c, &Passkey::es(3), 21);
    let as_new = pproof(&Passkey::es(3), "passkey:s1", &link_new_preimage(ME, "s1", &root, PASSKEY, 0, &SALT), NOW_MS, false);
    let c = no(second, NOW_MS, "A passkey proof is not accepted here", link(pproof(&key, "passkey:s1", &preimage, NOW_MS, false), as_new, 0));
    // The right one works, once: the epoch moved.
    let c = ok(c, NOW_MS, link_email(&key, &e, 0, NOW_MS));
    no(c, NOW_MS, "Sign-in method is already linked", link_email(&key, &e, 0, NOW_MS));
}

#[test]
fn a_passkey_root_cancels_a_waiting_backup_and_unlinks_an_active_one() {
    let (key, e) = (Passkey::es(1), bob());
    let (root, member) = (rik(&key), eik(&e));
    let proof = |action: &str, epoch: u64, ms: u64| pproof(&key, "passkey:s1", &change(action, &root, &member, epoch), ms, false);
    // Cancel while it waits. A registering proof and a proof for Home are refused; so is the unlink action's proof.
    let c = wallet(&key, &e);
    let c = no(c, NOW_MS, NOT_REGISTERING, cancel_link(pproof(&key, "passkey:s1", &change("cancel", &root, &member, 1), NOW_MS, true), member, 1));
    let c = no(c, NOW_MS, "Token is for an unregistered app", cancel_link(pproof(&key, HOME, &change("cancel", &root, &member, 1), NOW_MS, false), member, 1));
    let c = no(c, NOW_MS, BAD_NONCE, cancel_link(proof("unlink", 1, NOW_MS), member, 1));
    let c = ok(c, NOW_MS, cancel_link(proof("cancel", 1, NOW_MS), member, 1));
    assert_eq!(events_named("identity_link_cancelled").len(), 1);
    assert_eq!((epoch(&c, &key), c.get_identity("s1".into(), EMAIL.into(), e.clone()).status), (2, "own".to_string()));
    // Unlink once it is active.
    let c = wallet(&key, &e);
    let c = no(c, T1, NOT_REGISTERING, unlink(pproof(&key, "passkey:s1", &change("unlink", &root, &member, 1), T1, true), member, 1));
    let c = no(c, T1, "Token is for an unregistered app", unlink(pproof(&key, HOME, &change("unlink", &root, &member, 1), T1, false), member, 1));
    let c = no(c, T1, BAD_NONCE, unlink(proof("cancel", 1, T1), member, 1));
    let c = ok(c, T1, unlink(proof("unlink", 1, T1), member, 1));
    assert_eq!(events_named("identity_unlinked"), vec![json!({"scope_id":"s1","root":h(&root),"member":h(&member),"provider":"email","by":h(&root)})]);
    assert_eq!(epoch(&c, &key), 2);
    // The proof is spent: the epoch moved.
    no(c, T1, "No such member", unlink(proof("unlink", 1, T1), member, 1));
}

// ===================================================================================================================
// Asking, waiting, taking force
// ===================================================================================================================

#[test]
fn the_passkey_asks_for_its_own_removal_and_it_takes_force_after_the_wait() {
    let (key, e) = (Passkey::es(1), bob());
    let (root, member) = (rik(&key), eik(&e));
    let c = ok(wallet(&key, &e), T1, email_login(&e, 30, T1));
    let c = ok(c, T1, key_login(&key, 35, T1));
    // Asked at T1 by the passkey: due one removal wait later, the epoch moves, the event names keys only.
    let (c, storage_before) = storage_of(c);
    let c = ok(c, T1, |c| assert_eq!(c.retire_root("s1".into(), by_key(&key, RETIRE, 1, T1), 1, SALT.to_vec()), T2));
    assert_eq!(events(), vec![ev14("root_retiring", json!({"scope_id":"s1","root":h(&root),"by":h(&root),"effective_at_ms":T2}))]);
    assert_eq!((epoch(&c, &key), removal(&c, &key)), (2, waiting(&root, T1, T2)));
    assert_eq!(c.get_identity("s1".into(), EMAIL.into(), e.clone()).retirement, waiting(&root, T1, T2));
    // One entry was added: the removal, under storage key 17 and the root's key.
    let (c, storage_after) = storage_of(c);
    let added: Vec<_> = storage_after.keys().filter(|k| !storage_before.contains_key(*k)).cloned().collect();
    assert_eq!(added, vec![[&[17u8][..], &root[..]].concat()]);
    assert_eq!(storage_after[&added[0]].len(), 32 + 8 + 8 + 8);
    // While it waits nothing else changes: the passkey and the backup sign in, sessions derive.
    let c = ok(c, T2 - 1, key_login(&key, 31, T2 - 1));
    let c = ok(c, T2 - 1, derive_again(30));
    let (c, view) = removal_at(c, &key, T2 - 1);
    assert_eq!(view, waiting(&root, T1, T2));

    // At T2 it is in force for every reader, though no call has recorded it.
    let (c, view) = removal_at(c, &key, T2);
    assert_eq!(view, in_force(&root, T1, T2, false));
    // The passkey opens nothing: through the app, through a bare create_session, through Home.
    let c = no(c, T2, REMOVED, key_login(&key, 32, T2));
    let c = no(c, T2, REMOVED, |c| {
        let s = sess_at(32, T2);
        let proof = pproof(&key, "passkey:s1", &s.preimage(), T2, false);
        open_call(&proof, s)(c)
    });
    let c = no(c, T2 + 1, REMOVED, |c| {
        let s = Sess { scope: "s1", seed: 32, expires_at_ms: T2 + 1 + 600_000, max_uses: 3, key_index: 0 };
        let proof = pproof(&key, HOME, &s.preimage(), T2 + 1, false);
        login_call(&proof, s)(c)
    });
    // Those refusals wrote nothing, and the views say what they said.
    let (c, view) = removal_at(c, &key, T2);
    assert_eq!((view, c.retired.get(&root).map(|r| r.in_force_at_ms)), (in_force(&root, T1, T2, false), Some(0)));
    // Sessions opened before T2 are refused wherever a session is used, whoever opened them; the views read them
    // as gone.
    let c = no(c, T2, SESSION_CUT, derive_again(35));
    let c = no(c, T2, SESSION_CUT, derive_again(30));
    let c = no(c, T2, SESSION_CUT, derive_again(31));
    chain(ANYONE, T2, ZERO, storage_of(c).1);
    let c: HanaSigner = env::state_read().unwrap();
    assert_eq!((c.get_session(pk(30)), c.get_session_opened(pk(30)), c.session_key_in_use(pk(30))), (None, None, true));

    // The backup signs in again, some minutes later: the same path, and its call records the moment the removal took
    // force (T2, not the call's own time).
    let later = T2 + 5 * 60_000;
    let c = ok(c, later, email_login(&e, 33, later));
    assert_eq!(mpc_paths(), vec![root_path(&key)]);
    assert_eq!(events_named("root_retired"), vec![json!({"scope_id":"s1","root":h(&root),"in_force_at_ms":T2})]);
    assert_eq!(removal(&c, &key), in_force(&root, T1, T2, true));
    assert_eq!(c.retired.get(&root), Some(&Retirement { requested_by: root, requested_at_ms: T1, effective_at_ms: T2, in_force_at_ms: T2 }));
    assert_eq!(epoch(&c, &key), 2, "taking force moves no epoch");
    let c = ok(c, later, derive_again(33));
    // Recorded once: the next call emits nothing more.
    let c = ok(c, later, email_login(&e, 34, later));
    assert_eq!(events_named("root_retired"), Vec::<Value>::new());
    // The passkey's record is still there (it may be the root of wallets elsewhere), and its key is still an opened
    // wallet's: it can never come back as a member.
    assert!(record_of(&c, &key).is_some() && c.opened.contains(&root));
    // Neither method works any more, whatever the epoch, for either sign-in.
    let c = no(c, later, REMOVED, retire(by_email(&e, &key, RETIRE, 2, later), 2));
    let c = no(c, later, REMOVED, cancel(by_email(&e, &key, CANCEL, 2, later), 2));
    let c = no(c, later, REMOVED, cancel(by_key(&key, CANCEL, 2, later), 2));
    no(c, later, REMOVED, retire(by_key(&key, RETIRE, 2, later), 2));
    let _ = member;
}

#[test]
fn a_backup_asks_and_either_sign_in_cancels_while_it_waits() {
    let (key, e) = (Passkey::es(1), bob());
    let (root, member) = (rik(&key), eik(&e));
    // The backup asks (a token); the passkey cancels.
    let c = ok(wallet(&key, &e), T1, retire(by_email(&e, &key, RETIRE, 1, T1), 1));
    assert_eq!(events_named("root_retiring"), vec![json!({"scope_id":"s1","root":h(&root),"by":h(&member),"effective_at_ms":T2})]);
    assert_eq!(removal(&c, &key), waiting(&member, T1, T2));
    let c = ok(c, T1 + 1, cancel(by_key(&key, CANCEL, 2, T1 + 1), 2));
    assert_eq!(events(), vec![ev14("root_retire_cancelled", json!({"scope_id":"s1","root":h(&root),"by":h(&root)}))]);
    assert_eq!((epoch(&c, &key), removal(&c, &key), c.retired.contains_key(&root)), (3, None, false));
    // Each proof worked once: replayed with the epoch it names it is stale; with the new epoch it is another message.
    let c = no(c, T1 + 1, "Wrong epoch", retire(by_email(&e, &key, RETIRE, 1, T1 + 1), 1));
    let c = no(c, T1 + 1, BAD_NONCE, retire(by_email(&e, &key, RETIRE, 1, T1 + 1), 3));
    let c = no(c, T1 + 1, "Wrong epoch", cancel(by_key(&key, CANCEL, 2, T1 + 1), 2));
    // The passkey asks; the backup cancels, as late as the last millisecond.
    let c = ok(c, T1 + 2, retire(by_key(&key, RETIRE, 3, T1 + 2), 3));
    let due = T1 + 2 + DELAY_MS;
    assert_eq!(removal(&c, &key), waiting(&root, T1 + 2, due));
    let c = ok(c, due - 1, cancel(by_email(&e, &key, CANCEL, 4, due - 1), 4));
    assert_eq!(events_named("root_retire_cancelled"), vec![json!({"scope_id":"s1","root":h(&root),"by":h(&member)})]);
    assert_eq!((epoch(&c, &key), removal(&c, &key)), (5, None));
    // Nothing took force: the passkey signs in after the time the cancelled removal named.
    ok(c, due, key_login(&key, 31, due));
}

// ===================================================================================================================
// Every refusal of the two methods
// ===================================================================================================================

#[test]
fn the_proof_must_be_for_this_action_this_actor_this_scope_and_this_epoch() {
    let (key, e) = (Passkey::es(1), bob());
    let (root, member) = (rik(&key), eik(&e));
    let mut c = wallet(&key, &e);
    // The salt's length, before anything is verified.
    for salt in [vec![9u8; 15], vec![9u8; 65]] {
        let (jwt, salt2) = (by_key(&key, RETIRE, 1, T1), salt.clone());
        c = no(c, T1, "Salt must be 16-64 bytes", move |c| ignore(c.retire_root("s1".into(), jwt, 1, salt)));
        let jwt = by_key(&key, CANCEL, 1, T1);
        c = no(c, T1, "Salt must be 16-64 bytes", move |c| c.cancel_retire_root("s1".into(), jwt, 1, salt2));
    }
    for action in [RETIRE, CANCEL] {
        let call = |jwt: String, epoch: u64| -> Box<dyn FnOnce(&mut HanaSigner)> {
            if action == RETIRE {
                Box::new(retire(jwt, epoch))
            } else {
                Box::new(cancel(jwt, epoch))
            }
        };
        let own = change(action, &root, &root, 1);
        // A registering proof, however right its bytes.
        c = no(c, T1, NOT_REGISTERING, call(pproof(&key, "passkey:s1", &own, T1, true), 1));
        // A proof made for Passport Home (the exit list is never asked) or for another scope's passkey client.
        c = no(c, T1, "Token is for an unregistered app", call(pproof(&key, HOME, &own, T1, false), 1));
        c = no(c, T1, "Token is for an unregistered app", call(pproof(&key, "passkey:s2", &own, T1, false), 1));
        // A proof whose scope argument is another scope's.
        let jwt = by_key(&key, action, 1, T1);
        c = no(c, T1, "Token is for another app", move |c| {
            if action == RETIRE {
                ignore(c.retire_root("s3".into(), jwt, 1, SALT.to_vec()))
            } else {
                c.cancel_retire_root("s3".into(), jwt, 1, SALT.to_vec())
            }
        });
        // The nonce: the other removal action's, a link action's, a session's, another epoch's, another salt's,
        // another deployment's, another scope's, and one that names the other sign-in as the actor.
        let other_action = if action == RETIRE { CANCEL } else { RETIRE };
        let wrong: Vec<Vec<u8>> = vec![
            change(other_action, &root, &root, 1),
            change("unlink", &root, &root, 1),
            change("cancel", &root, &root, 1),
            sess_at(31, T1).preimage(),
            change(action, &root, &root, 2),
            link_change_preimage(ME, "s1", action, &root, &root, 1, &[8; 16]),
            link_change_preimage(OTHER_ME, "s1", action, &root, &root, 1, &SALT),
            link_change_preimage(ME, "s3", action, &root, &root, 1, &SALT),
            change(action, &root, &member, 1),
            change(action, &member, &root, 1),
        ];
        for preimage in wrong {
            c = no(c, T1, BAD_NONCE, call(pproof(&key, "passkey:s1", &preimage, T1, false), 1));
        }
        // The backup's token naming the root as the actor, or the root's proof's bytes under the backup's name.
        c = no(c, T1, BAD_NONCE, call(etok(&e, &nonce_of(&own), T1), 1));
        // A proof whose signature is another passkey's is no proof at all.
        let (after, err) = at(c, T1, call(pproof(&Passkey::es(9), "passkey:s1", &own, T1, false), 1));
        assert!(is_passkey_refusal(&err.expect("refused")));
        c = after;
        // The epoch the proof names must be the account's.
        c = no(c, T1, "Wrong epoch", call(by_key(&key, action, 0, T1), 0));
        c = no(c, T1, "Wrong epoch", call(by_email(&e, &key, action, 2, T1), 2));
    }
    // Nothing above changed anything.
    assert_eq!((epoch(&c, &key), removal(&c, &key)), (1, None));
}

#[test]
fn who_may_ask_and_cancel() {
    let (key, e) = (Passkey::es(1), bob());
    let root = rik(&key);
    const ONLY_PASSKEY: &str = "Only a passkey can be removed from its wallet";
    // A wallet whose root is a token: nobody can ask, root or member, and there is nothing to cancel.
    let mut c = passkey_setup();
    c.retire_delay_ms = DELAY_MS;
    let c = ok(c, NOW_MS, google_login(G, 40, NOW_MS));
    let (g, member) = (gik(G), eik(&e));
    let account = gtok(G, &nonce_of(&link_account_preimage(ME, "s1", &g, &member, 0, &SALT)), NOW_MS);
    let c = ok(c, NOW_MS, link(account, etok(&e, &nonce_of(&link_new_preimage(ME, "s1", &g, EMAIL, 0, &SALT)), NOW_MS), 0));
    let c = no(c, T1, ONLY_PASSKEY, retire(gtok(G, &nonce_of(&change(RETIRE, &g, &g, 1)), T1), 1));
    let c = no(c, T1, ONLY_PASSKEY, retire(etok(&e, &nonce_of(&change(RETIRE, &g, &member, 1)), T1), 1));
    let c = no(c, T1, ONLY_PASSKEY, cancel(gtok(G, &nonce_of(&change(CANCEL, &g, &g, 1)), T1), 1));
    // A token identity in no account at all.
    let c = no(c, T1, ONLY_PASSKEY, retire(gtok(G2, &nonce_of(&change(RETIRE, &gik(G2), &gik(G2), 0)), T1), 0));
    // A passkey with no backup: it would be the wallet's last sign-in. Nothing to cancel either.
    let lone = Passkey::es(2);
    let c = signed_up(c, &lone, 21);
    let c = no(c, T1, KEEP_ONE, retire(by_key(&lone, RETIRE, 0, T1), 0));
    let c = no(c, T1, NONE_WAITING, cancel(by_key(&lone, CANCEL, 0, T1), 0));
    drop(c);

    // A backup that is still waiting can't ask or cancel, and does not count as a backup for the passkey's own ask.
    let c = wallet(&key, &e);
    let c = no(c, T1 - 1, "Sign-in method link is pending", retire(by_email(&e, &key, RETIRE, 1, T1 - 1), 1));
    let c = no(c, T1 - 1, "Sign-in method link is pending", cancel(by_email(&e, &key, CANCEL, 1, T1 - 1), 1));
    let c = no(c, T1 - 1, KEEP_ONE, retire(by_key(&key, RETIRE, 1, T1 - 1), 1));
    // An identity outside the account that names this root: its own root is itself, so its nonce can't match.
    let c = no(c, T1, BAD_NONCE, retire(gtok(G, &nonce_of(&change(RETIRE, &root, &gik(G), 1)), T1), 1));
    // Nothing waits: nothing to cancel.
    let c = no(c, T1, NONE_WAITING, cancel(by_key(&key, CANCEL, 1, T1), 1));
    let c = no(c, T1, NONE_WAITING, cancel(by_email(&e, &key, CANCEL, 1, T1), 1));
    // One waits: a second ask is refused, from either sign-in.
    let c = ok(c, T1, retire(by_key(&key, RETIRE, 1, T1), 1));
    let c = no(c, T1, WAITING, retire(by_key(&key, RETIRE, 2, T1), 2));
    let c = no(c, T2 - 1, WAITING, retire(by_email(&e, &key, RETIRE, 2, T2 - 1), 2));
    // Paused: neither method runs, for anyone.
    let c = owner(c, T1 + 1, |c| c.pause());
    let c = no(c, T1 + 2, "Paused", retire(by_email(&e, &key, RETIRE, 2, T1 + 2), 2));
    no(c, T1 + 2, "Paused", cancel(by_key(&key, CANCEL, 2, T1 + 2), 2));
}

// ===================================================================================================================
// Voiding, the last sign-in, the root's power
// ===================================================================================================================

#[test]
fn unlinking_the_last_active_backup_voids_a_waiting_removal_and_cancelling_a_waiting_link_does_not() {
    let (key, e) = (Passkey::es(1), bob());
    let (root, member) = (rik(&key), eik(&e));
    // The passkey unlinks its only backup while the removal waits: the removal goes with it.
    let c = retiring(&key, &e);
    let c = ok(c, T1 + 1, unlink(pproof(&key, "passkey:s1", &change("unlink", &root, &member, 2), T1 + 1, false), member, 2));
    assert_eq!(events_named("root_retire_cancelled"), vec![json!({"scope_id":"s1","root":h(&root),"by":h(&root)})]);
    assert_eq!((removal(&c, &key), c.retired.contains_key(&root), epoch(&c, &key)), (None, false, 3));
    let c = ok(c, T2, key_login(&key, 31, T2));
    drop(c);
    // The backup unlinks itself: the same.
    let c = retiring(&key, &e);
    let c = ok(c, T1 + 1, unlink(etok(&e, &nonce_of(&change("unlink", &root, &member, 2)), T1 + 1), member, 2));
    assert_eq!(events_named("root_retire_cancelled"), vec![json!({"scope_id":"s1","root":h(&root),"by":h(&member)})]);
    assert_eq!(removal(&c, &key), None);
    drop(c);
    // A second backup still waiting is cancelled: the first is still active, so the removal stays.
    let c = retiring(&key, &e);
    let c = ok(c, T1 + 1, link_google(&key, G, 2, T1 + 1));
    let g = gik(G);
    let c = ok(c, T1 + 2, cancel_link(pproof(&key, "passkey:s1", &change("cancel", &root, &g, 3), T1 + 2, false), g, 3));
    assert_eq!((removal(&c, &key), events_named("root_retire_cancelled")), (waiting(&root, T1, T2), vec![]));
    // With two active backups, unlinking one leaves the removal waiting.
    let c = ok(c, T1 + 3, link_google(&key, G, 4, T1 + 3));
    let both = T1 + 3 + DELAY_MS;
    let c = ok(c, T2 - 1, cancel(by_key(&key, CANCEL, 5, T2 - 1), 5));
    let c = ok(c, both, retire(by_google(G, &key, RETIRE, 6, both), 6));
    let c = ok(c, both + 1, unlink(etok(&e, &nonce_of(&change("unlink", &root, &member, 7)), both + 1), member, 7));
    assert_eq!(removal(&c, &key), waiting(&g, both, both + DELAY_MS));
}

#[test]
fn once_in_force_the_last_sign_in_stays_and_the_removed_passkey_acts_on_nothing() {
    let (key, e) = (Passkey::es(1), bob());
    let (root, member) = (rik(&key), eik(&e));
    let key_proof = |action: &str, about: &IdentityKey, epoch: u64, ms: u64| pproof(&key, "passkey:s1", &change(action, &root, about, epoch), ms, false);
    // In force and not yet recorded: every answer is already the final one.
    let c = retiring(&key, &e);
    // The backup can't unlink itself, the passkey can't unlink it: the wallet would have no sign-in.
    let c = no(c, T2, KEEP_ONE, unlink(etok(&e, &nonce_of(&change("unlink", &root, &member, 2)), T2), member, 2));
    let c = no(c, T2, REMOVED, unlink(key_proof("unlink", &member, 2, T2), member, 2));
    // The removed passkey adds nobody and cancels nobody.
    let c = no(c, T2, REMOVED, link_google(&key, G, 2, T2));
    // The backup adds a second sign-in (its own token as the account's proof); the removed passkey can't cancel it.
    let g = gik(G);
    let account = etok(&e, &nonce_of(&link_account_preimage(ME, "s1", &root, &g, 2, &SALT)), T2);
    let c = ok(c, T2, link(account, gtok(G, &nonce_of(&link_new_preimage(ME, "s1", &root, "google", 2, &SALT)), T2), 2));
    assert_eq!(events_named("root_retired"), vec![json!({"scope_id":"s1","root":h(&root),"in_force_at_ms":T2})]);
    let c = no(c, T2 + 1, REMOVED, cancel_link(key_proof("cancel", &g, 3, T2 + 1), g, 3));
    // The passkey kind no longer fills its slot in the account: a new passkey may join (when a passkey can be a new
    // identity at all, which is the links piece); the kinds the members hold stay taken.
    chain(ANYONE, T2 + 1, ZERO, storage_of(c).1);
    let c: HanaSigner = env::state_read().unwrap();
    c.assert_room(&root, PASSKEY, PASSKEY);
    expect_panic("Account already has a sign-in method of this kind", || c.assert_room(&root, PASSKEY, EMAIL));
    // Once the second is active the first may leave; then the second is the last and stays.
    let second = T2 + DELAY_MS;
    let c = ok(c, second, unlink(etok(&e, &nonce_of(&change("unlink", &root, &member, 3)), second), member, 3));
    let c = no(c, second, KEEP_ONE, unlink(gtok(G, &nonce_of(&change("unlink", &root, &g, 4)), second), g, 4));
    // The wallet still opens, on the passkey's path, for the one sign-in left (one millisecond after the unlink: a
    // session opened in the unlink's own millisecond is refused).
    let c = no(c, second, SESSION_CUT, google_login(G, 41, second));
    let c = ok(c, second + 1, google_login(G, 41, second + 1));
    assert_eq!(path_of(&c, 41), root_path(&key));
    assert_eq!(removal(&c, &key), in_force(&root, T1, T2, true));

    // Before a waiting removal is due, an unlink that would leave no backup voids it; at the very millisecond it is
    // due the same unlink is refused.
    let c = retiring(&key, &e);
    let c = no(c, T2, KEEP_ONE, unlink(etok(&e, &nonce_of(&change("unlink", &root, &member, 2)), T2), member, 2));
    ok(c, T2 - 1, unlink(etok(&e, &nonce_of(&change("unlink", &root, &member, 2)), T2 - 1), member, 2));
}

#[test]
fn the_roots_power_passes_to_the_oldest_active_backup() {
    let (key, e) = (Passkey::es(1), bob());
    let (root, member, g) = (rik(&key), eik(&e), gik(G));
    // Email linked at NOW_MS, Google a minute later: both active when the removal takes force.
    let c = ok(wallet(&key, &e), NOW_MS + 60_000, link_google(&key, G, 1, NOW_MS + 60_000));
    let asked = T1 + 60_000;
    let c = ok(c, asked, retire(by_key(&key, RETIRE, 2, asked), 2));
    let due = asked + DELAY_MS;
    // While it waits the root's power is the root's: a member can't unlink another.
    let c = no(c, due - 1, "Only the root or the member itself can unlink", unlink(etok(&e, &nonce_of(&change("unlink", &root, &g, 3)), due - 1), g, 3));
    chain(ANYONE, due - 1, ZERO, storage_of(c).1);
    let c: HanaSigner = env::state_read().unwrap();
    assert_eq!(c.acting_root(&root, due - 1), root);
    // In force: the older backup holds it, the younger does not.
    assert_eq!(c.acting_root(&root, due), member);
    let c = no(c, due, "Only the root or the member itself can unlink", unlink(gtok(G, &nonce_of(&change("unlink", &root, &member, 3)), due), member, 3));
    let c = ok(c, due, unlink(etok(&e, &nonce_of(&change("unlink", &root, &g, 3)), due), g, 3));
    assert_eq!(events_named("identity_unlinked"), vec![json!({"scope_id":"s1","root":h(&root),"member":h(&g),"provider":"google","by":h(&member)})]);
    drop(c);
    // Linked in the same millisecond: the lower identity key holds it.
    let c = ok(wallet(&key, &e), NOW_MS, link_google(&key, G, 1, NOW_MS));
    let c = ok(c, T1, retire(by_key(&key, RETIRE, 2, T1), 2));
    assert_eq!(c.acting_root(&root, T2), member.min(g));
    // When the older one leaves, the next holds it.
    let (older, younger) = (member.min(g), member.max(g));
    let leave = |who: &IdentityKey, epoch: u64, ms: u64| {
        let nonce = nonce_of(&change("unlink", &root, who, epoch));
        if *who == member {
            etok(&e, &nonce, ms)
        } else {
            gtok(G, &nonce, ms)
        }
    };
    let c = ok(c, T2, unlink(leave(&older, 3, T2), older, 3));
    chain(ANYONE, T2, ZERO, storage_of(c).1);
    let c: HanaSigner = env::state_read().unwrap();
    assert_eq!(c.acting_root(&root, T2), younger);
}
