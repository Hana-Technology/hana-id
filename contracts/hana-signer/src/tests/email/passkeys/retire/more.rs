//! More of the removal tests: the shared vectors, the pause and the unlock floor, a removal that comes due with no
//! backup, an unlinked member's sessions, the removal wait and who sets it, storage and who pays, the migration, and
//! the invariant under random sequences.

use std::collections::BTreeMap;
use std::path::Path;

use super::*;
use crate::migrate::HanaSignerV6;
use crate::webauthn::challenge;

// ===================================================================================================================
// The shared vectors (packages/core/test/vectors/passkey-removal-v1.json; the TypeScript side reads the same file)
// ===================================================================================================================

/// Read through the repo root, so it is listed in `RUST_EXTERNAL_INPUTS` (scripts/ci-changes.mjs).
fn removal_vectors() -> Value {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).parent().and_then(|c| c.parent()).expect("repo root").join("packages").join("core").join("test").join("vectors").join("passkey-removal-v1.json");
    serde_json::from_str(&std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()))).expect("JSON")
}

fn key32(v: &Value, name: &str) -> IdentityKey {
    wa::bytes_of(v, name).try_into().expect("32 bytes")
}

#[test]
fn the_removal_vectors_reproduce_byte_for_byte() {
    let file = removal_vectors();
    let i = &file["inputs"];
    let (signer, scope, epoch, salt) = (wa::s(i, "signer"), wa::s(i, "scope_id"), i["epoch"].as_u64().unwrap(), wa::bytes_of(i, "salt_hex"));
    // The identities: the passkey's `sub` is its key's fingerprint; the keys are the identity rule.
    let root_key = PasskeyKey { alg: i["root"]["alg"].as_u64().unwrap() as u8, key: wa::bytes_of(&i["root"], "public_key") };
    assert_eq!(root_key.sub(), wa::s(&i["root"], "sub"));
    let (root, backup) = (key32(&i["root"], "ik_hex"), key32(&i["backup"], "ik_hex"));
    assert_eq!(ik(scope, PASSKEY, &root_key.sub()), root);
    assert_eq!(ik(scope, wa::s(&i["backup"], "provider"), wa::s(&i["backup"], "sub")), backup);
    assert_eq!(wa::s(i, "aud"), format!("passkey:{scope}"));
    // What a vector must say for a preimage the contract builds.
    let check = |v: &Value, preimage: Vec<u8>| {
        let name = wa::s(v, "name");
        assert_eq!(hex(&preimage), wa::s(v, "preimage_hex"), "{name}");
        assert_eq!(preimage.len() as u64, v["preimage_bytes"].as_u64().unwrap(), "{name}");
        let nonce = env::sha256_array(&preimage);
        assert_eq!(hex(&nonce), wa::s(v, "nonce_hex"), "{name}");
        if wa::s(v, "by") == "token" {
            // What `nonce_of` hands a token's `nonce` claim to be compared with.
            assert_eq!(nonce_of(&preimage), wa::s(v, "nonce_claim"), "{name}");
        } else {
            // What an ordinary proof for this scope's passkey client makes its passkey sign.
            let proof = Proof {
                form: Form::Ordinary { cred: [0; 32], key_id: root_key.id() },
                reserved: [0; 32],
                aud: wa::s(i, "aud").to_string(),
                expires_at_ms: i["expires_at_ms"].as_u64().unwrap(),
                nonce,
                auth_data: vec![],
                client_data: vec![],
                sig: vec![],
            };
            assert_eq!(hex(&challenge(&proof)), wa::s(v, "challenge_hex"), "{name}");
        }
    };
    // The two removal actions: the member field names the actor.
    let removal = file["removal"].as_array().unwrap();
    assert_eq!(removal.iter().map(|v| (wa::s(v, "action"), wa::s(v, "by"))).collect::<Vec<_>>(), [(RETIRE, "token"), (RETIRE, "passkey"), (CANCEL, "passkey"), (CANCEL, "token")]);
    assert_eq!((crate::retire::RETIRE_ACTION, crate::retire::CANCEL_RETIRE_ACTION), (RETIRE, CANCEL));
    for v in removal {
        let actor = if wa::s(v, "by") == "passkey" { root } else { backup };
        assert_eq!(key32(v, "actor_ik_hex"), actor);
        check(v, link_change_preimage(signer, scope, wa::s(v, "action"), &root, &actor, epoch, &salt));
    }
    // What a passkey root signs to add, cancel and unlink a backup, and the backup's own token for the link.
    let links = file["links"].as_array().unwrap();
    assert_eq!(links.len(), 4);
    check(&links[0], link_account_preimage(signer, scope, &root, &backup, epoch, &salt));
    check(&links[1], link_new_preimage(signer, scope, &root, wa::s(&i["backup"], "provider"), epoch, &salt));
    check(&links[2], link_change_preimage(signer, scope, "cancel", &root, &backup, epoch, &salt));
    check(&links[3], link_change_preimage(signer, scope, "unlink", &root, &backup, epoch, &salt));
}

// ===================================================================================================================
// The pause and the unlock floor (the floor rule only, decided 2026-12-10)
// ===================================================================================================================

#[test]
fn a_removal_that_comes_due_during_a_pause_takes_force_at_the_unlock_floor() {
    let (key, e) = (Passkey::es(1), bob());
    let root = rik(&key);
    let c = retiring(&key, &e);
    // Paused before it is due, unpaused after: the wait kept running, and the floor is one link wait after the unpause.
    let c = owner(c, T2 - 10, |c| c.pause());
    let unpaused = T2 + 10;
    let c = owner(c, unpaused, |c| c.unpause());
    let floor = unpaused + DELAY_MS;
    assert_eq!(c.changes_unlock_floor_ms, floor);
    // Until the floor it waits again: the views name the floor, the passkey signs in, a cancel works.
    let (c, view) = removal_at(c, &key, unpaused);
    assert_eq!(view, waiting(&root, T1, floor));
    let c = ok(c, unpaused, key_login(&key, 31, unpaused));
    let (c, view) = removal_at(c, &key, floor - 1);
    assert_eq!(view, waiting(&root, T1, floor));
    let cancelled = ok(c, floor - 1, cancel(by_key(&key, CANCEL, 2, floor - 1), 2));
    assert_eq!(removal(&cancelled, &key), None);
    drop(cancelled);
    // Left alone, it takes force at the floor, and that is the moment a call records.
    let c = retiring(&key, &e);
    let c = owner(c, T2 - 10, |c| c.pause());
    let c = owner(c, unpaused, |c| c.unpause());
    let (c, view) = removal_at(c, &key, floor);
    assert_eq!(view, in_force(&root, T1, floor, false));
    let c = no(c, floor, REMOVED, key_login(&key, 32, floor));
    let c = ok(c, floor + 7, email_login(&e, 33, floor + 7));
    assert_eq!(events_named("root_retired"), vec![json!({"scope_id":"s1","root":h(&root),"in_force_at_ms":floor})]);
    assert_eq!(removal(&c, &key), in_force(&root, T1, floor, true));
}

#[test]
fn in_force_is_final_only_once_recorded_a_pause_can_undo_an_unrecorded_one_and_never_a_recorded_one() {
    let (key, e) = (Passkey::es(1), bob());
    let root = rik(&key);
    // Due at T2 and in force for every reader, but no call has touched the account. A pause and an unpause: it
    // waits again until the new floor, the passkey works again, and it can be cancelled.
    let c = retiring(&key, &e);
    let (c, view) = removal_at(c, &key, T2 + 1);
    assert_eq!(view, in_force(&root, T1, T2, false));
    let c = owner(c, T2 + 2, |c| c.pause());
    let c = owner(c, T2 + 3, |c| c.unpause());
    let floor = T2 + 3 + DELAY_MS;
    let (c, view) = removal_at(c, &key, T2 + 4);
    assert_eq!(view, waiting(&root, T1, floor));
    let c = ok(c, T2 + 4, key_login(&key, 31, T2 + 4));
    let c = ok(c, T2 + 5, cancel(by_key(&key, CANCEL, 2, T2 + 5), 2));
    assert_eq!(removal(&c, &key), None);
    drop(c);

    // Recorded by the email backup's sign-in (which marks that backup active for good, as every sign-in of a member
    // does). A later pause and unpause change nothing for the removal, the passkey or that backup: the wallet is never
    // left without a sign-in. A second backup that was still waiting when the removal was recorded is not marked:
    // it waits again until the floor, as it would today.
    let c = ok(retiring(&key, &e), T2 - 1, link_google(&key, G, 2, T2 - 1));
    let c = ok(c, T2, email_login(&e, 30, T2));
    assert_eq!(events_named("root_retired").len(), 1);
    let activated: Vec<Value> = events_named("identity_link_activated").into_iter().map(|d| d["provider"].clone()).collect();
    assert_eq!(activated, vec![json!("email")]);
    let c = owner(c, T2 + 2, |c| c.pause());
    let c = owner(c, T2 + 3, |c| c.unpause());
    let floor = T2 + 3 + DELAY_MS;
    let (c, view) = removal_at(c, &key, T2 + 4);
    assert_eq!(view, in_force(&root, T1, T2, true));
    let c = no(c, T2 + 4, REMOVED, key_login(&key, 31, T2 + 4));
    let c = ok(c, T2 + 4, email_login(&e, 33, T2 + 4));
    assert_eq!(path_of(&c, 33), root_path(&key));
    let c = no(c, floor - 1, "Sign-in method link is pending", google_login(G, 32, floor - 1));
    // The backup the removal rests on can't leave while the other waits: it would be the wallet's last sign-in.
    let member = eik(&e);
    let c = no(c, floor - 1, KEEP_ONE, unlink(etok(&e, &nonce_of(&change("unlink", &root, &member, 3)), floor - 1), member, 3));
    let c = ok(c, floor, google_login(G, 32, floor));
    assert_eq!(path_of(&c, 32), root_path(&key));
}

#[test]
fn a_removal_that_comes_due_with_no_active_backup_is_not_in_force_and_the_next_call_deletes_it() {
    let (key, e) = (Passkey::es(1), bob());
    let (root, member) = (rik(&key), eik(&e));
    // White box: the backup is taken out behind the methods' backs, as if the voiding in `unlink_identity` had been
    // missed. The rule does not rest on that one code path.
    let mut c = retiring(&key, &e);
    let mut account = c.accounts.get(&root).cloned().expect("the account");
    account.members.clear();
    c.accounts.insert(root, account);
    c.links.remove(&member);
    // Due, and not in force: it reads as absent, and the passkey still opens the wallet.
    let (c, view) = removal_at(c, &key, T2);
    assert_eq!(view, None);
    assert!(c.retired.contains_key(&root));
    let c = ok(c, T2, key_login(&key, 31, T2));
    // That call deleted it: the event says nobody cancelled it, and the epoch did not move.
    assert_eq!(events_named("root_retire_cancelled"), vec![json!({"scope_id":"s1","root":h(&root),"by":null})]);
    assert_eq!((c.retired.contains_key(&root), epoch(&c, &key)), (false, 2));
    // Before it is due nothing is deleted: the stored removal waits (and a backup added in time would still count).
    let mut c = retiring(&key, &e);
    let mut account = c.accounts.get(&root).cloned().expect("the account");
    account.members.clear();
    c.accounts.insert(root, account);
    c.links.remove(&member);
    let c = ok(c, T2 - 1, key_login(&key, 31, T2 - 1));
    assert!(c.retired.contains_key(&root));
    assert_eq!(removal(&c, &key), waiting(&root, T1, T2));
}

// ===================================================================================================================
// An unlinked member's sessions (the design's question 4)
// ===================================================================================================================

#[test]
fn an_unlink_refuses_every_session_on_the_wallets_path_opened_before_it() {
    let (key, e) = (Passkey::es(1), bob());
    let (root, member) = (rik(&key), eik(&e));
    let c = ok(wallet(&key, &e), T1, email_login(&e, 30, T1));
    let c = ok(c, T1, key_login(&key, 31, T1));
    assert_eq!(c.wallet_sessions_from.get(&root), None);
    // The passkey unlinks the backup ten seconds later. One millisecond before that, and in that very millisecond
    // (the same block, before the unlink runs), the member opens two more sessions.
    let cut = T1 + 10_000;
    let c = ok(c, cut - 1, email_login(&e, 36, cut - 1));
    let c = ok(c, cut, email_login(&e, 37, cut));
    assert_eq!((path_of(&c, 36), path_of(&c, 37)), (root_path(&key), root_path(&key)));
    let (c, before) = storage_of(c);
    let c = ok(c, cut, unlink(pproof(&key, "passkey:s1", &change("unlink", &root, &member, 1), cut, false), member, 1));
    assert_eq!(c.wallet_sessions_from.get(&root), Some(&cut));
    // One new entry: the cutoff, 8 bytes under storage key 18 and the root's key.
    let (c, after) = storage_of(c);
    let added: Vec<_> = after.keys().filter(|k| !before.contains_key(*k)).cloned().collect();
    assert_eq!(added, vec![[&[18u8][..], &root[..]].concat()]);
    assert_eq!(after[&added[0]], cut.to_le_bytes());
    // The member's session is refused, and so is the root's own (a session stores its path, not who opened it):
    // both sign in again. The views read them as gone; the keys stay taken.
    let c = no(c, cut, SESSION_CUT, derive_again(30));
    let c = no(c, cut, SESSION_CUT, derive_again(31));
    // The boundary (the Tech Lead, 2026-12-10, D1013): opened one millisecond before the unlink, refused; opened in
    // the same millisecond, refused too (the unlinked member can have opened it in the same block), at that moment
    // and later.
    let c = no(c, cut, SESSION_CUT, derive_again(36));
    let c = no(c, cut, SESSION_CUT, derive_again(37));
    let c = no(c, cut + 1, SESSION_CUT, derive_again(37));
    chain(ANYONE, cut, ZERO, storage_of(c).1);
    let c: HanaSigner = env::state_read().unwrap();
    assert_eq!((c.get_session(pk(30)), c.get_session(pk(31)), c.get_session_opened(pk(31)), c.session_key_in_use(pk(31))), (None, None, None, true));
    // Writing a wallet fingerprint is a use of the session too.
    let c = no(c, cut, SESSION_CUT, |c| ignore(c.record_wallet_fingerprints(pk(31), vec![0; 64], 1, vec![])));
    // A sign-in in the rest of that millisecond is refused with the same text (it derives in the same call); one
    // millisecond after the unlink a session opens and derives.
    let c = no(c, cut, SESSION_CUT, key_login(&key, 32, cut));
    let c = ok(c, cut + 1, key_login(&key, 32, cut + 1));
    let c = ok(c, cut + 2, derive_again(32));
    // The unlinked identity is on its own again: its next sign-in opens its own path, which no cutoff touches.
    let c = ok(c, cut + 1, email_login(&e, 33, cut + 1));
    assert_eq!(path_of(&c, 33), format!("s1#email#{e}#0"));
    let c = ok(c, cut + 2, derive_again(33));
    // A later unlink moves the cutoff forward: session 32 goes too.
    let c = ok(c, cut + 3, link_google(&key, G, 2, cut + 3));
    let later = cut + 3 + DELAY_MS;
    let g = gik(G);
    let c = ok(c, later, unlink(pproof(&key, "passkey:s1", &change("unlink", &root, &g, 3), later, false), g, 3));
    assert_eq!(c.wallet_sessions_from.get(&root), Some(&later));
    no(c, later, SESSION_CUT, derive_again(32));
}

#[test]
fn the_cutoff_is_for_token_wallets_too_and_cancelling_a_waiting_link_cuts_nothing() {
    let e = bob();
    let (g, member) = (gik(G), eik(&e));
    let c = ok(passkey_setup(), NOW_MS, google_login(G, 40, NOW_MS));
    let account = gtok(G, &nonce_of(&link_account_preimage(ME, "s1", &g, &member, 0, &SALT)), NOW_MS);
    let c = ok(c, NOW_MS, link(account, etok(&e, &nonce_of(&link_new_preimage(ME, "s1", &g, EMAIL, 0, &SALT)), NOW_MS), 0));
    // The member cancels its own waiting link: it never had a session on this path, so nothing is written and the
    // root's session goes on.
    let cancelled = ok(c, NOW_MS + 1, cancel_link(etok(&e, &nonce_of(&change("cancel", &g, &member, 1)), NOW_MS + 1), member, 1));
    assert_eq!(cancelled.wallet_sessions_from.get(&g), None);
    let cancelled = ok(cancelled, NOW_MS + 2, derive_again(40));
    // Linked again and active; then unlinked by the root: the root's own earlier session is refused.
    let account = gtok(G, &nonce_of(&link_account_preimage(ME, "s1", &g, &member, 2, &SALT)), NOW_MS + 2);
    let c = ok(cancelled, NOW_MS + 2, link(account, etok(&e, &nonce_of(&link_new_preimage(ME, "s1", &g, EMAIL, 2, &SALT)), NOW_MS + 2), 2));
    let active = NOW_MS + 2 + DELAY_MS;
    let c = ok(c, active, google_login(G, 41, active));
    let c = ok(c, active + 1, unlink(gtok(G, &nonce_of(&change("unlink", &g, &member, 3)), active + 1), member, 3));
    let c = no(c, active + 1, SESSION_CUT, derive_again(41));
    // A session whose stored path is not four parts is refused, never skipped (white box: no method stores one).
    let mut c = ok(c, active + 2, google_login(G, 42, active + 2));
    let mut session = c.sessions.get(&pk(42)).cloned().expect("the session");
    session.path = "s1#google#x".into();
    c.sessions.insert(pk(42), session);
    no(c, active + 2, "Corrupt session path", derive_again(42));
}

// ===================================================================================================================
// The removal wait
// ===================================================================================================================

#[test]
fn the_removal_wait_is_owner_set_between_the_link_wait_and_30_days_and_the_link_wait_never_passes_it() {
    const BOUNDS: &str = "Retire delay must be between the link wait and 30 days";
    const LINK_TOO_LONG: &str = "The link wait can't be longer than the removal wait";
    let day = 24 * HOUR_MS;
    assert_eq!((DEFAULT_RETIRE_DELAY_MS, MAX_RETIRE_DELAY_MS), (7 * day, 30 * day));
    let c = passkey_setup();
    assert_eq!((c.get_config().retire_delay_ms, c.get_config().pending_retire_delay, c.get_config().change_delay_ms), (7 * day, None, DELAY_MS));
    // Only the owner.
    let (c, err) = receipt(c, MALLORY, NOW_MS, ZERO, |c| c.set_retire_delay_ms(8 * day));
    assert!(err.is_some());
    // The bounds.
    let (c, err) = receipt(c, ADMIN, NOW_MS, ZERO, |c| c.set_retire_delay_ms(DELAY_MS - 1));
    assert_eq!(err.as_deref(), Some(BOUNDS));
    let (c, err) = receipt(c, ADMIN, NOW_MS, ZERO, |c| c.set_retire_delay_ms(30 * day + 1));
    assert_eq!(err.as_deref(), Some(BOUNDS));
    // An increase applies at once.
    let c = owner(c, NOW_MS, |c| c.set_retire_delay_ms(30 * day));
    assert_eq!(events(), vec![ev14("delay_changed", json!({"which":"retire","value_ms":30 * day,"effective_at_ms":NOW_MS}))]);
    assert_eq!((c.get_config().retire_delay_ms, c.get_config().pending_retire_delay), (30 * day, None));
    // A decrease waits the governance delay; until then the old value is in force.
    let c = owner(c, NOW_MS, |c| c.set_retire_delay_ms(DELAY_MS));
    let due = NOW_MS + GOV_DELAY_MS;
    assert_eq!(events(), vec![ev14("delay_changed", json!({"which":"retire","value_ms":DELAY_MS,"effective_at_ms":due}))]);
    assert_eq!((c.get_config().retire_delay_ms, c.get_config().pending_retire_delay), (30 * day, Some(DelayChange { change_delay_ms: DELAY_MS, effective_at_ms: due })));
    // The link wait may not pass the removal wait: neither the one in force nor the one it is going down to.
    let (c, err) = receipt(c, ADMIN, NOW_MS, ZERO, |c| c.set_change_delay_ms(DELAY_MS + 1));
    assert_eq!(err.as_deref(), Some(LINK_TOO_LONG));
    let (c, storage) = storage_of(c);
    drop(c);
    chain(ANYONE, due - 1, ZERO, storage.clone());
    let c: HanaSigner = env::state_read().unwrap();
    assert_eq!(c.get_config().retire_delay_ms, 30 * day);
    drop(c);
    chain(ANYONE, due, ZERO, storage);
    let c: HanaSigner = env::state_read().unwrap();
    assert_eq!((c.get_config().retire_delay_ms, c.get_config().pending_retire_delay), (DELAY_MS, None));
    // Equal is allowed, from both sides.
    let c = owner(c, due, |c| c.set_change_delay_ms(DELAY_MS));
    let c = owner(c, due, |c| c.set_retire_delay_ms(DELAY_MS));
    let (c, err) = receipt(c, ADMIN, due, ZERO, |c| c.set_change_delay_ms(DELAY_MS + 1));
    assert_eq!(err.as_deref(), Some(LINK_TOO_LONG));
    // The owner raises the removal wait first, then the link wait.
    let c = owner(c, due, |c| c.set_retire_delay_ms(2 * DELAY_MS));
    let c = owner(c, due, |c| c.set_change_delay_ms(2 * DELAY_MS));
    // While a decrease of the link wait is only scheduled, the one in force still bounds the removal wait.
    let c = owner(c, due, |c| c.set_change_delay_ms(0));
    let (c, err) = receipt(c, ADMIN, due, ZERO, |c| c.set_retire_delay_ms(2 * DELAY_MS - 1));
    assert_eq!(err.as_deref(), Some(BOUNDS));
    // The link wait is capped at 7 days as before, whatever the removal wait.
    let c = owner(c, due, |c| c.set_retire_delay_ms(30 * day));
    let (_, err) = receipt(c, ADMIN, due, ZERO, |c| c.set_change_delay_ms(7 * day + 1));
    assert_eq!(err.as_deref(), Some("change_delay_ms must be at most 7 days"));
}

#[test]
fn a_waiting_removal_keeps_the_time_it_was_given_when_the_wait_changes() {
    let (key, e) = (Passkey::es(1), bob());
    let root = rik(&key);
    let c = retiring(&key, &e);
    let c = owner(c, T1 + 1, |c| c.set_retire_delay_ms(MAX_RETIRE_DELAY_MS));
    assert_eq!(removal(&c, &key), waiting(&root, T1, T2));
    // One asked after the change gets the new wait.
    let c = ok(c, T1 + 2, cancel(by_key(&key, CANCEL, 2, T1 + 2), 2));
    let c = ok(c, T1 + 3, retire(by_key(&key, RETIRE, 3, T1 + 3), 3));
    assert_eq!(removal(&c, &key), waiting(&root, T1 + 3, T1 + 3 + MAX_RETIRE_DELAY_MS));
}

// ===================================================================================================================
// Storage and who pays
// ===================================================================================================================

#[test]
fn a_direct_caller_pays_for_the_removal_entry_nobody_is_refunded_and_a_sponsor_pays_nothing() {
    let (key, e) = (Passkey::es(1), bob());
    // The entry: 40 bytes of overhead, a 33-byte key (storage key 17, the root's key) and 56 bytes.
    let cost = yocto(40 + 33 + 56);
    let direct = |c: HanaSigner, deposit: u128, call: Box<dyn FnOnce(&mut HanaSigner)>| receipt(c, MALLORY, T1, NearToken::from_yoctonear(deposit), call);
    let c = wallet(&key, &e);
    let (c, err) = direct(c, cost - 1, Box::new(retire(by_key(&key, RETIRE, 1, T1), 1)));
    assert_eq!(err, Some(format!("Attached deposit doesn't cover storage: need {cost} yoctoNEAR")));
    assert_eq!(removal(&c, &key), None);
    // Exactly the cost: accepted, nothing comes back. More: the rest comes back.
    let (c, err) = direct(c, cost, Box::new(retire(by_key(&key, RETIRE, 1, T1), 1)));
    assert_eq!((err, transfers()), (None, vec![]));
    // A cancel frees the bytes and refunds nobody; whatever was attached comes back whole.
    let (c, err) = direct(c, 5, Box::new(cancel(by_key(&key, CANCEL, 2, T1), 2)));
    assert_eq!((err, transfers()), (None, vec![(MALLORY.to_string(), 5)]));
    let (c, err) = direct(c, cost + 7, Box::new(retire(by_key(&key, RETIRE, 3, T1), 3)));
    assert_eq!((err, transfers()), (None, vec![(MALLORY.to_string(), 7)]));
    // Recording that it took force adds no byte: the call that records it is charged nothing for it.
    let due = T1 + DELAY_MS;
    let (c, before) = storage_of(c);
    let (c, err) = receipt(c, MALLORY, due, ZERO, email_login(&e, 30, due));
    assert_eq!(err, None);
    assert_eq!(events_named("root_retired").len(), 1);
    let (_, after) = storage_of(c);
    let entry = [&[17u8][..], &rik(&key)[..]].concat();
    assert_eq!((before[&entry].len(), after[&entry].len()), (56, 56));
    // A sponsor (the relayer) pays nothing.
    let (_, err) = receipt(wallet(&key, &e), RELAYER, T1, ZERO, retire(by_key(&key, RETIRE, 1, T1), 1));
    assert_eq!((err, transfers()), (None, vec![]));
}

// ===================================================================================================================
// migrate: v6 → v7, and v5 through v6 to v7
// ===================================================================================================================

/// A v6 deployment in use: passkeys switched on, an RS256 and an ES256 passkey wallet with live sessions, a Google
/// wallet with an email backup waiting. Returned as its storage, the root struct in the v6 layout.
fn v6_storage() -> HashMap<Vec<u8>, Vec<u8>> {
    let c = signed_up(passkey_setup(), &Passkey::rs(0), 8);
    let c = signed_up(c, &Passkey::es(1), 9);
    let c = ok(c, NOW_MS, google_login(G, 7, NOW_MS));
    let (g, member) = (gik(G), eik(&bob()));
    let account = gtok(G, &nonce_of(&link_account_preimage(ME, "s1", &g, &member, 0, &SALT)), NOW_MS);
    let c = ok(c, NOW_MS, link(account, etok(&bob(), &nonce_of(&link_new_preimage(ME, "s1", &g, EMAIL, 0, &SALT)), NOW_MS), 0));
    let (_, mut storage) = storage_of(c);
    let root = storage.get_mut(b"STATE".as_slice()).unwrap();
    *root = v6_root(root);
    storage
}

fn v6_views(c: &HanaSigner) -> Value {
    json!({
        "all": views(c),
        "passkeys": c.get_passkey_config(),
        "rsa": c.get_rsa_passkeys(hex(&Passkey::rs(0).cred), 0, 10),
        "records": [record_of(c, &Passkey::rs(0)), record_of(c, &Passkey::es(1))],
        "identity": c.get_identity("s1".into(), PASSKEY.into(), Passkey::es(1).sub()),
        "member": c.get_identity("s1".into(), EMAIL.into(), bob()),
        "sessions": [c.get_session(pk(7)), c.get_session(pk(8)), c.get_session(pk(9))],
    })
}

#[test]
fn the_v7_layout_is_the_v6_layout_with_the_removal_fields_appended() {
    use near_sdk::borsh::BorshDeserialize;
    let storage = v6_storage();
    let raw = &storage[b"STATE".as_slice()];
    // The v6 struct reads it whole and writes the same bytes; the v7 struct and the older ones do not read it.
    let v6 = HanaSignerV6::try_from_slice(raw).expect("the v6 layout reads the v6 state");
    assert_eq!(&near_sdk::borsh::to_vec(&v6).unwrap(), raw);
    assert_eq!(v6.state_version, 6);
    assert!(HanaSigner::try_from_slice(raw).is_err());
    assert!(crate::migrate::HanaSignerV5::try_from_slice(raw).is_err());
    assert!(crate::migrate::HanaSignerV4::try_from_slice(raw).is_err());
    assert!(crate::migrate::HanaSignerV3::try_from_slice(raw).is_err());
    // And the v6 struct does not read a v7 state: v6 code's migrate would panic, so the upgrade can't be undone by
    // deploying v6 again.
    let v7 = near_sdk::borsh::to_vec(&passkey_setup()).unwrap();
    assert!(HanaSignerV6::try_from_slice(&v7).is_err());
    // The storage keys of the new maps are 17 and 18, after the passkey maps' 14 to 16.
    let tag = |key: StorageKey| near_sdk::borsh::to_vec(&key).unwrap();
    assert_eq!((tag(StorageKey::RsaPasskeyList), tag(StorageKey::Retired), tag(StorageKey::WalletSessionsFrom)), (vec![16], vec![17], vec![18]));
}

#[test]
fn migrate_v6_to_v7_keeps_every_storage_byte_view_session_and_path() {
    let before = v6_storage();
    chain(ME, NOW_MS, ZERO, before.clone());
    let c = HanaSigner::migrate();
    assert_eq!(events(), vec![ev14("state_migrated", json!({"from_version":6,"to_version":7}))]);
    assert_eq!(c.state_version, 7);
    let seen = v6_views(&c);
    env::state_write(&c);
    drop(c);
    let after = near_sdk::mock::with_mocked_blockchain(|b| b.take_storage());
    // Every storage entry but the root struct, byte for byte; no entry added or removed.
    assert_eq!(after.len(), before.len());
    for (k, v) in &before {
        if k != b"STATE" {
            assert_eq!(after.get(k), Some(v), "entry {}", hex(k));
        }
    }
    // The root struct: the v6 bytes with state_version 7, then the v7 fields (two map prefixes, the removal wait of
    // 7 days, no scheduled change).
    let mut expected = before[b"STATE".as_slice()].clone();
    set_version(&mut expected, 7);
    expected.extend(V7_TAIL);
    assert_eq!(after[b"STATE".as_slice()], expected);
    // Every view is what the same deployment answers without the migration (a v7 state built the same way).
    let mut unmigrated = v6_storage();
    let root = unmigrated.get_mut(b"STATE".as_slice()).unwrap();
    set_version(root, 7);
    root.extend(V7_TAIL);
    chain(ANYONE, NOW_MS, ZERO, unmigrated);
    let twin: HanaSigner = env::state_read().unwrap();
    assert_eq!(seen, v6_views(&twin));
    drop(twin);
    assert_eq!(seen["sessions"][2]["path"], json!(root_path(&Passkey::es(1))));
    assert_eq!(seen["identity"]["retirement"], Value::Null);

    // The migrated contract in use: no removal anywhere, the removal wait at 7 days, every wallet on its path.
    chain(RELAYER, NOW_MS, ZERO, after);
    let c: HanaSigner = env::state_read().unwrap();
    assert_eq!((c.get_config().retire_delay_ms, c.get_config().pending_retire_delay), (DEFAULT_RETIRE_DELAY_MS, None));
    let key = Passkey::es(1);
    let c = ok(c, NOW_MS + 1, key_login(&key, 31, NOW_MS + 1));
    assert_eq!(mpc_paths(), vec![root_path(&key)]);
    // A session opened before the upgrade derives again on its path.
    let c = ok(c, NOW_MS + 1, derive_again(9));
    assert_eq!(mpc_paths(), vec![root_path(&key)]);
    let c = ok(c, NOW_MS + 1, derive_again(7));
    assert_eq!(mpc_paths(), vec![format!("s1#google#{G}#0")]);
    // The link that was waiting becomes active when it was due, and the new methods work on the old wallets.
    let c = ok(c, T1, email_login(&bob(), 32, T1));
    assert_eq!(path_of(&c, 32), format!("s1#google#{G}#0"));
    let c = no(c, T1, KEEP_ONE, retire(by_key(&key, RETIRE, 0, T1), 0));
    let c = ok(c, T1, link_email(&key, &esub("carol@corp.example"), 0, T1));
    assert_eq!(epoch(&c, &key), 1);
}

#[test]
fn migrate_refuses_a_v6_layout_that_claims_another_version() {
    for version in [0, 5, 7, 8] {
        let mut storage = v6_storage();
        set_version(storage.get_mut(b"STATE".as_slice()).unwrap(), version);
        chain(ME, NOW_MS, ZERO, storage);
        expect_panic("Unexpected state version", || drop(HanaSigner::migrate()));
    }
    // v6 bytes plus one stray byte: no layout reads it.
    let mut storage = v6_storage();
    storage.get_mut(b"STATE".as_slice()).unwrap().push(0);
    chain(ME, NOW_MS, ZERO, storage);
    expect_panic("Unexpected state version", || drop(HanaSigner::migrate()));
}

#[test]
fn a_v5_state_migrated_straight_to_v7_is_the_state_a_v6_upgrade_then_a_v7_upgrade_leaves() {
    // sandbox-dev was still on v5 when v7 was written. Straight from v5:
    let v5 = v5_storage();
    chain(ME, NOW_MS, ZERO, v5.clone());
    let c = HanaSigner::migrate();
    assert_eq!(events(), vec![ev14("state_migrated", json!({"from_version":5,"to_version":7}))]);
    let (_, straight) = storage_of(c);
    // In two upgrades. The first is what v6 code's `migrate` writes: the v5 bytes with state_version 6 and the
    // passkey fields empty (pinned on v6 code by its own test; here by `HanaSignerV6` reading it back whole).
    let mut v6 = v5.clone();
    let root = v6.get_mut(b"STATE".as_slice()).unwrap();
    set_version(root, 6);
    root.extend(V6_TAIL);
    {
        use near_sdk::borsh::BorshDeserialize;
        let read = HanaSignerV6::try_from_slice(&v6[b"STATE".as_slice()]).expect("the v6 layout");
        assert_eq!(near_sdk::borsh::to_vec(&read).unwrap(), v6[b"STATE".as_slice()]);
    }
    chain(ME, NOW_MS, ZERO, v6);
    let c = HanaSigner::migrate();
    assert_eq!(events(), vec![ev14("state_migrated", json!({"from_version":6,"to_version":7}))]);
    let (_, two_steps) = storage_of(c);
    assert_eq!(straight, two_steps);
    // And every entry but the root struct is the v5 one.
    assert_eq!(straight.len(), v5.len());
    for (k, v) in &v5 {
        if k != b"STATE" {
            assert_eq!(straight.get(k), Some(v));
        }
    }
}

#[test]
fn a_backup_active_when_a_removal_is_recorded_or_when_another_leaves_is_active_for_good_so_an_unpause_never_closes_the_wallet() {
    // The route found after the review of PR 322 (D1013): a removal in force and recorded, the backup that signed
    // in gone, the only one left a backup that never signed in, then a pause and an unpause. Before the fix the
    // unlock floor sent that backup back to waiting and nobody could open the wallet until the floor.
    let (key, e) = (Passkey::es(1), bob());
    let (root, member, g) = (rik(&key), eik(&e), gik(G));
    let active_flag = |c: &HanaSigner, who: &IdentityKey| c.accounts.get(&root).and_then(|a| a.members.iter().find(|m| m.key == *who).map(|m| m.active));
    let activated = || events_named("identity_link_activated").into_iter().map(|d| d["provider"].clone()).collect::<Vec<Value>>();

    // 1. Marked when the removal's taking force is recorded. Google was linked at NOW_MS, so it is active by time
    // from T1 and never signs in. The email backup's sign-in at T2 records the removal: both are marked.
    let c = ok(wallet(&key, &e), NOW_MS, link_google(&key, G, 1, NOW_MS));
    let c = ok(c, T1, retire(by_key(&key, RETIRE, 2, T1), 2));
    assert_eq!((active_flag(&c, &member), active_flag(&c, &g)), (Some(false), Some(false)));
    let c = ok(c, T2, email_login(&e, 30, T2));
    assert_eq!(events_named("root_retired").len(), 1);
    assert_eq!(activated(), vec![json!("email"), json!("google")], "the one that signed in, then the other");
    assert_eq!((active_flag(&c, &member), active_flag(&c, &g)), (Some(true), Some(true)));
    // The email backup leaves; the owner pauses and unpauses. Google opens the wallet at once, on the same path.
    let c = ok(c, T2 + 1, unlink(etok(&e, &nonce_of(&change("unlink", &root, &member, 3)), T2 + 1), member, 3));
    let c = owner(c, T2 + 2, |c| c.pause());
    let c = owner(c, T2 + 3, |c| c.unpause());
    assert!(c.changes_unlock_floor_ms > T2 + 4);
    let c = no(c, T2 + 4, REMOVED, key_login(&key, 31, T2 + 4));
    let c = ok(c, T2 + 4, google_login(G, 32, T2 + 4));
    assert_eq!(path_of(&c, 32), root_path(&key));
    // It is the last sign-in and stays.
    no(c, T2 + 5, KEEP_ONE, unlink(gtok(G, &nonce_of(&change("unlink", &root, &g, 4)), T2 + 5), g, 4));

    // 2. Marked when a member leaves under a removal in force. Google is linked just before the removal takes
    // force, so it is still waiting when the email backup's sign-in records it: not marked then.
    let c = ok(retiring(&key, &e), T2 - 1, link_google(&key, G, 2, T2 - 1));
    let c = ok(c, T2, email_login(&e, 30, T2));
    assert_eq!((activated(), active_flag(&c, &g)), (vec![json!("email")], Some(false)));
    // While Google waits the email backup can't leave. Once Google is active by time it can, and its leaving marks
    // Google active for good.
    let google_active = T2 - 1 + DELAY_MS;
    let c = no(c, google_active - 1, KEEP_ONE, unlink(etok(&e, &nonce_of(&change("unlink", &root, &member, 3)), google_active - 1), member, 3));
    let c = ok(c, google_active, unlink(etok(&e, &nonce_of(&change("unlink", &root, &member, 3)), google_active), member, 3));
    assert_eq!((activated(), active_flag(&c, &g)), (vec![json!("google")], Some(true)));
    let c = owner(c, google_active + 1, |c| c.pause());
    let c = owner(c, google_active + 2, |c| c.unpause());
    let c = ok(c, google_active + 3, google_login(G, 33, google_active + 3));
    assert_eq!(path_of(&c, 33), root_path(&key));
    drop(c);

    // 3. Nothing is marked without a removal in force: with a removal only waiting, or none, a backup that never
    // signed in still waits again after an unpause when another member leaves.
    let c = ok(wallet(&key, &e), NOW_MS, link_google(&key, G, 1, NOW_MS));
    let c = ok(c, T1, retire(by_key(&key, RETIRE, 2, T1), 2));
    let c = ok(c, T1 + 1, unlink(etok(&e, &nonce_of(&change("unlink", &root, &member, 3)), T1 + 1), member, 3));
    assert_eq!((activated(), active_flag(&c, &g)), (vec![], Some(false)));
    let c = owner(c, T1 + 2, |c| c.pause());
    let c = owner(c, T1 + 3, |c| c.unpause());
    let floor = T1 + 3 + DELAY_MS;
    let c = no(c, floor - 1, "Sign-in method link is pending", google_login(G, 34, floor - 1));
    // The passkey is still the root and signs in throughout; the removal now waits for the floor too.
    let c = ok(c, floor - 1, key_login(&key, 35, floor - 1));
    ok(c, floor, google_login(G, 34, floor));
}

#[test]
fn a_waiting_member_cancelling_its_own_link_records_the_removal_and_the_backup_that_never_signed_in_survives_an_unpause() {
    // A second route to the same closed wallet (the second security review of PR 322): the first call after the
    // removal comes due is made by a member that is still waiting and cancels its own link. That actor is not
    // active and is never marked; the call still records the removal, and with it marks the email backup, which is
    // active by time and never signed in.
    // `cancel_link` reaches both halves of the fix (the recording, then the member's leaving), so either half alone
    // keeps this route closed; with both removed this test fails (tried 2026-12-10).
    let (key, e) = (Passkey::es(1), bob());
    let (root, member, g) = (rik(&key), eik(&e), gik(G));
    let c = ok(retiring(&key, &e), T2 - 1, link_google(&key, G, 2, T2 - 1));
    let flags = |c: &HanaSigner| c.accounts.get(&root).map(|a| a.members.iter().map(|m| (m.key, m.active)).collect::<Vec<_>>());
    assert_eq!(flags(&c), Some(vec![(member, false), (g, false)]));
    let c = ok(c, T2, cancel_link(gtok(G, &nonce_of(&change("cancel", &root, &g, 3)), T2), g, 3));
    assert_eq!(events_named("root_retired"), vec![json!({"scope_id":"s1","root":h(&root),"in_force_at_ms":T2})]);
    assert_eq!(events_named("identity_link_activated").into_iter().map(|d| d["member"].clone()).collect::<Vec<Value>>(), vec![json!(h(&member))]);
    assert_eq!(flags(&c), Some(vec![(member, true)]));
    assert_eq!(removal(&c, &key), in_force(&root, T1, T2, true));
    // Pause, then unpause: the floor is ahead, the passkey is removed, and the email backup opens the wallet.
    let c = owner(c, T2 + 1, |c| c.pause());
    let c = owner(c, T2 + 2, |c| c.unpause());
    assert!(c.changes_unlock_floor_ms > T2 + 3);
    let c = no(c, T2 + 3, REMOVED, key_login(&key, 31, T2 + 3));
    let c = ok(c, T2 + 3, email_login(&e, 32, T2 + 3));
    assert_eq!(path_of(&c, 32), root_path(&key));
}

// ===================================================================================================================
// The invariant, by random sequences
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

/// Whether `call` (a sign-in with session key `seed`) is accepted at `now` and opens `path`. Nothing it did is kept.
fn opens(c: HanaSigner, now: u64, seed: u8, path: &str, call: impl FnOnce(&mut HanaSigner)) -> (HanaSigner, bool) {
    let (c, storage) = storage_of(c);
    let (probe, err) = at(c, now, |c| {
        call(c);
        assert!(c.get_session(pk(seed)).is_some_and(|s| s.path == path), "another path");
    });
    drop(probe);
    chain(ANYONE, now, ZERO, storage);
    (env::state_read().expect("contract state"), err.is_none())
}

#[test]
fn after_any_sequence_the_wallet_keeps_a_sign_in_and_a_removal_in_force_has_an_active_backup() {
    let (key, e) = (Passkey::es(1), bob());
    let (root, em, g) = (rik(&key), eik(&e), gik(G));
    let path = root_path(&key);
    let mut seen: BTreeMap<&str, u32> = BTreeMap::new();
    // Ten sequences, and the one (18) that found the wallet closed after an unpause (D1013).
    for walk in (1..=10u64).chain([18]) {
        let mut rng = Rng(walk.wrapping_mul(0x9E37_79B9_7F4A_7C15));
        let mut c = signed_up(passkey_setup(), &key, 20);
        c.retire_delay_ms = DELAY_MS;
        let (mut now, mut seed, mut paused) = (NOW_MS, 30u8, false);
        for step in 0..45 {
            now += [0, 1, 60_000, DELAY_MS / 2, DELAY_MS, DELAY_MS + 1][rng.below(6) as usize];
            let ep = epoch(&c, &key);
            let member_of_it = |c: &HanaSigner, provider: &str, sub: &str| c.get_identity("s1".into(), provider.into(), sub.to_string()).status == "member";
            let token = |who: &IdentityKey, nonce: String| if *who == em { etok(&e, &nonce, now) } else { gtok(G, &nonce, now) };
            let key_change = |action: &str, about: &IdentityKey| pproof(&key, "passkey:s1", &change(action, &root, about, ep), now, false);
            let pick = rng.below(20);
            let (after, err, what): (HanaSigner, Option<String>, &str) = match pick {
                0 => (at(c, now, link_email(&key, &e, ep, now)), "link").into_named(),
                1 => (at(c, now, link_google(&key, G, ep, now)), "link").into_named(),
                2 => {
                    // The email backup adds Google.
                    let account = etok(&e, &nonce_of(&link_account_preimage(ME, "s1", &root, &g, ep, &SALT)), now);
                    (at(c, now, link(account, gtok(G, &nonce_of(&link_new_preimage(ME, "s1", &root, "google", ep, &SALT)), now), ep)), "link").into_named()
                }
                3 | 4 => {
                    let who = if pick == 3 { em } else { g };
                    (at(c, now, cancel_link(key_change("cancel", &who), who, ep)), "cancel_link").into_named()
                }
                5 | 6 => {
                    let who = if pick == 5 { em } else { g };
                    (at(c, now, unlink(key_change("unlink", &who), who, ep)), "unlink").into_named()
                }
                7 | 8 => {
                    // A member unlinks itself.
                    let who = if pick == 7 { em } else { g };
                    (at(c, now, unlink(token(&who, nonce_of(&change("unlink", &root, &who, ep))), who, ep)), "unlink").into_named()
                }
                9 => {
                    // One member unlinks the other (the root's power, once the root is removed).
                    (at(c, now, unlink(token(&em, nonce_of(&change("unlink", &root, &g, ep))), g, ep)), "unlink").into_named()
                }
                10 | 11 => (at(c, now, retire(by_key(&key, RETIRE, ep, now), ep)), "retire").into_named(),
                12 => (at(c, now, retire(by_email(&e, &key, RETIRE, ep, now), ep)), "retire").into_named(),
                13 => (at(c, now, cancel(by_key(&key, CANCEL, ep, now), ep)), "cancel").into_named(),
                14 => (at(c, now, cancel(by_google(G, &key, CANCEL, ep, now), ep)), "cancel").into_named(),
                15 => {
                    seed += 1;
                    (at(c, now, key_login(&key, seed, now)), "sign_in").into_named()
                }
                16 | 17 => {
                    // A backup signs in, only while it is a member: on its own it would open its own wallet and
                    // could never be a backup again, which is not what this walk is about.
                    let (provider, sub) = if pick == 16 { (EMAIL, e.as_str()) } else { ("google", G) };
                    if paused || !member_of_it(&c, provider, sub) {
                        (c, None, "skip")
                    } else {
                        seed += 1;
                        let call: Box<dyn FnOnce(&mut HanaSigner)> = if pick == 16 { Box::new(email_login(&e, seed, now)) } else { Box::new(google_login(G, seed, now)) };
                        (at(c, now, call), "sign_in").into_named()
                    }
                }
                _ => {
                    // The owner pauses, or unpauses.
                    paused = !paused;
                    let c = if paused { owner(c, now, |c| c.pause()) } else { owner(c, now, |c| c.unpause()) };
                    (c, None, if paused { "pause" } else { "unpause" })
                }
            };
            c = after;
            *seen.entry(what).or_default() += u32::from(err.is_none());
            if let Some(err) = &err {
                // Every refusal is one the methods name: nothing panics on a broken invariant.
                assert!(!err.contains("Corrupt") && !err.contains("expect") && !err.contains("account of a member"), "walk {walk} step {step}: {err}");
            }
            chain(ANYONE, now, ZERO, storage_of(c).1);
            c = env::state_read().expect("contract state");
            // No stored removal that is not yet recorded is ever due, or going to come due, with no active backup (the
            // security review of PR 322): such an entry reads as absent, and if a waiting member then became active
            // before any call deleted it, it would take force dated in the past. Checked after every call, paused or
            // not, at this moment and at the moment the removal comes due if nothing else is called.
            if let Some(stored) = c.retired.get(&root).cloned().filter(|r| r.in_force_at_ms == 0) {
                *seen.entry("stored_waiting").or_default() += 1;
                let due = stored.effective_at_ms.max(c.changes_unlock_floor_ms);
                assert!(now < due || c.has_active_backup(&root, now), "walk {walk} step {step}: a stored removal is due with no active backup");
                assert!(c.has_active_backup(&root, now.max(due)), "walk {walk} step {step}: a stored removal will come due with no active backup");
            }
            // A recorded removal always has a backup that is active for good: one no unlock floor sends back to
            // waiting (D1013, decided 2026-12-10). After every call, paused or not.
            if c.retired.get(&root).is_some_and(|r| r.in_force_at_ms != 0) {
                let for_good = c.accounts.get(&root).is_some_and(|a| a.members.iter().any(|m| m.active));
                assert!(for_good && c.has_active_backup(&root, now), "walk {walk} step {step}: a recorded removal with no backup active for good");
                if what == "unpause" {
                    *seen.entry("unpause_under_a_recorded_removal").or_default() += 1;
                }
            }
            if paused {
                continue;
            }
            // A removal in force always has an active backup.
            let removed = c.removal_in_force(&root, now);
            assert!(!removed || c.has_active_backup(&root, now), "walk {walk} step {step}: in force with no active backup");
            *seen.entry(if removed { "in_force" } else { "not_in_force" }).or_default() += 1;
            // The wallet has at least one sign-in the contract accepts, and it is the passkey unless it was removed.
            // Asked one millisecond on: a session opened in the very millisecond of an unlink is refused.
            now += 1;
            let removed = c.removal_in_force(&root, now);
            assert!(!removed || c.has_active_backup(&root, now), "walk {walk} step {step}: in force with no active backup a millisecond on");
            let (after, by_key) = opens(c, now, 250, &path, key_login(&key, 250, now));
            let (after, by_email) = opens(after, now, 251, &path, email_login(&e, 251, now));
            let (after, by_google) = opens(after, now, 252, &path, google_login(G, 252, now));
            c = after;
            assert!(by_key || by_email || by_google, "walk {walk} step {step}: no sign-in opens the wallet");
            assert_eq!(by_key, !removed, "walk {walk} step {step}");
        }
    }
    // The walks went where the rules are: removals were asked, cancelled and took force; links came and went.
    for what in ["link", "cancel_link", "unlink", "retire", "cancel", "sign_in", "unpause", "in_force", "not_in_force", "stored_waiting", "unpause_under_a_recorded_removal"] {
        assert!(seen.get(what).copied().unwrap_or(0) > 0, "the walks never did: {what} ({seen:?})");
    }
}

trait Named {
    fn into_named(self) -> (HanaSigner, Option<String>, &'static str);
}

impl Named for ((HanaSigner, Option<String>), &'static str) {
    fn into_named(self) -> (HanaSigner, Option<String>, &'static str) {
        (self.0 .0, self.0 .1, self.1)
    }
}
