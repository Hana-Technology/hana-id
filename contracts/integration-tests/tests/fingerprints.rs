//! Sandbox tests of wallet fingerprints (instant sign-in, option B; `docs/instant-signin-spec.md` "Tests", sandbox;
//! D982 piece 2):
//!
//! - a full sign-in, then the write and the views, against the mock MPC; its gas (failing above a budget) and the bytes
//!   one wallet's record holds; who pays the storage;
//! - written once: the same bytes again, a second writer with other bytes, a replay;
//! - refusals on the real runtime: a wrong signature, a session on another path, an expired, a revoked and an unused
//!   session, entries out of order, byte arguments in another form;
//! - what NEAR's `env::ed25519_verify` does with the two signatures piece 1's vectors left to the contract (S + L, and
//!   a small-order key with the trivial signature);
//! - the v4 → v5 upgrade through a 2-of-3 council on real state made by the v4 code sandbox-dev runs (`V4_COMMIT`):
//!   every storage byte but the root struct's kept, every view and path the same, then a write from a session opened
//!   before the upgrade; the v4 code can't come back.
//!
//! The write payload and message are built here from the spec, not from the contract's code.
//!
//!   cd contracts/integration-tests && cargo test --test fingerprints -- --nocapture

mod common;

use anyhow::{Context, Result};
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use common::*;
use ed25519_dalek::Signer as _;
use near_workspaces::result::ExecutionFinalResult;
use near_workspaces::types::{Gas, NearToken};
use near_workspaces::{Account, AccountId, Contract};
use serde_json::{json, Value};

const PK1: &str = "bls12381g1:A";
const PK2: &str = "bls12381g2:B";
/// The most gas a three-entry write may burn in all (the spec's estimate is 3–5 Tgas; the API will attach 30).
const WRITE_GAS_BUDGET_TGAS: f64 = 6.0;
/// The gas this test attaches to a write, as the API is expected to.
const WRITE_GAS: Gas = Gas::from_tgas(30);

/// "hana-id-wallet-fp-v1:" ‖ borsh(signer) ‖ borsh(path) ‖ generation u32 LE ‖ derivation_version u32 LE ‖ count u32 LE
/// ‖ count × (borsh(chain) ‖ entry).
fn fp_payload(signer: &str, path: &str, generation: u32, derivation_version: u32, entries: &[(&str, [u8; 32])]) -> Vec<u8> {
    let mut p = b"hana-id-wallet-fp-v1:".to_vec();
    p.extend(borsh_str(signer));
    p.extend(borsh_str(path));
    p.extend(generation.to_le_bytes());
    p.extend(derivation_version.to_le_bytes());
    p.extend((entries.len() as u32).to_le_bytes());
    for (chain, entry) in entries {
        p.extend(borsh_str(chain));
        p.extend(entry);
    }
    p
}

fn entries_json(entries: &[(&str, [u8; 32])]) -> Value {
    json!(entries.iter().map(|(chain, entry)| json!({"chain": chain, "entry": entry.to_vec()})).collect::<Vec<_>>())
}

/// `record_wallet_fingerprints` args: session `s`'s key signs session_message(0, payload) for `path` on `signer`.
fn fp_args(s: &TestSession, signer: &AccountId, path: &str, entries: &[(&str, [u8; 32])]) -> Value {
    let sig = s.key.sign(&session_message(0, &fp_payload(signer.as_str(), path, 1, 1, entries)));
    json!({"session_public_key": s.public_key(), "signature": sig.to_bytes().to_vec(), "derivation_version": 1, "entries": entries_json(entries)})
}

fn three(byte: u8) -> Vec<(&'static str, [u8; 32])> {
    vec![("stellar", [byte; 32]), ("evm", [byte; 32]), ("near", [byte; 32])]
}

async fn write(caller: &Account, signer: &AccountId, args: Value) -> Result<ExecutionFinalResult> {
    Ok(caller.call(signer, "record_wallet_fingerprints").args_json(args).gas(WRITE_GAS).transact().await?)
}

async fn fingerprints(signer: &Contract, path: &str) -> Result<Value> {
    Ok(signer.view("get_wallet_fingerprints").args_json(json!({"path": path, "derivation_version": 1})).await?.json()?)
}

async fn storage_usage(account: &Account) -> Result<u64> {
    Ok(account.view_account().await?.storage_usage)
}

fn events_named(events: &[Value], name: &str) -> Vec<Value> {
    events.iter().filter(|e| e["event"] == name).map(|e| e["data"][0].clone()).collect()
}

/// A combined login of `sub` in scope A through APP_A, as the API relays it (session pool key). Returns the session
/// (counter 1 spent) and its path.
async fn login(env: &Env, sub: &str, ttl_ms: u64) -> Result<(TestSession, String)> {
    let (mut s, jwt) = env.new_session_with_uses(APP_A, sub, &env.scope_a, 0, 5, ttl_ms).await?;
    let ckd: CkdResponse = env.login(&env.relayer_fc, &s.login_args(&jwt, PK1, PK2)).await?.into_result()?.json()?;
    let path = format!("{}#{PROVIDER}#{sub}#0", env.scope_a);
    assert_eq!(ckd, env.expected_ckd(&path, PK1, PK2).await?);
    Ok((s, path))
}

#[tokio::test]
async fn a_sign_in_then_the_write_written_once_gas_storage_and_every_refusal() -> Result<()> {
    let env = Env::setup().await?;
    let signer = env.signer.id().clone();
    let (s, path) = login(&env, USER_SUB, 600_000).await?;
    let opened: Option<u64> = env.signer.view("get_session_opened").args_json(json!({"session_public_key": s.public_key()})).await?.json()?;
    let session_view = env.get_session(&s).await?.context("session")?;
    assert_eq!(session_view.used, 1);
    let now = env.now_ms().await?;
    assert!(opened.is_some_and(|t| t <= now), "{opened:?}");
    assert_eq!(fingerprints(&env.signer, &path).await?, json!({"generation": 1, "entries": []}));

    // The write, relayed by the sponsor with no deposit: its gas, and the bytes it adds.
    let before = storage_usage(env.signer.as_account()).await?;
    let outcome = write(&env.relayer, &signer, fp_args(&s, &signer, &path, &three(1))).await?;
    report_gas("record_wallet_fingerprints, three entries, first write", &outcome, WRITE_GAS);
    let burnt = outcome.total_gas_burnt.as_gas() as f64 / 1e12;
    let events = hana_events(&outcome);
    let answer: Vec<String> = outcome.into_result()?.json()?;
    assert_eq!(answer, vec!["recorded"; 3]);
    assert!(burnt <= WRITE_GAS_BUDGET_TGAS, "a three-entry write burnt {burnt:.2} Tgas, over the {WRITE_GAS_BUDGET_TGAS} Tgas budget");
    let added = storage_usage(env.signer.as_account()).await? - before;
    println!("STORAGE one wallet path's record of three chains: {added} B");
    assert_eq!(added, 211);
    let ik = hex(&identity_key(&env.scope_a, PROVIDER, USER_SUB));
    let recorded = events_named(&events, "wallet_fingerprint_recorded");
    assert_eq!(recorded.len(), 3);
    assert_eq!(recorded[0], json!({"identity_key": ik, "key_index": 0, "generation": 1, "derivation_version": 1, "chain": "stellar"}));
    assert!(events.iter().all(|e| e["version"] == "1.6.0"));
    let view = fingerprints(&env.signer, &path).await?;
    assert_eq!(view, json!({"generation": 1, "entries": entries_json(&three(1))}));
    // The write counted no use, and changed nothing in get_session.
    assert_eq!(env.get_session(&s).await?.context("session")?, session_view);

    // The same bytes again (a replay of the same signature): "same", nothing added, cheaper.
    let outcome = write(&env.relayer, &signer, fp_args(&s, &signer, &path, &three(1))).await?;
    report_gas("record_wallet_fingerprints, three entries, already there", &outcome, WRITE_GAS);
    assert_eq!(outcome.into_result()?.json::<Vec<String>>()?, vec!["same"; 3]);
    assert_eq!(storage_usage(env.signer.as_account()).await? - before, 211);

    // A second writer: another sign-in on the same wallet, with other bytes. Nothing changes; the refusal is an event.
    let (s2, path2) = login(&env, USER_SUB, 600_000).await?;
    assert_eq!(path2, path);
    let outcome = write(&env.relayer, &signer, fp_args(&s2, &signer, &path, &[("evm", [2; 32]), ("near", [1; 32])])).await?;
    let events = hana_events(&outcome);
    assert_eq!(outcome.into_result()?.json::<Vec<String>>()?, vec!["different", "same"]);
    assert_eq!(events_named(&events, "wallet_fingerprint_refused"), vec![json!({"identity_key": ik, "key_index": 0, "generation": 1, "derivation_version": 1, "chain": "evm"})]);
    assert_eq!(fingerprints(&env.signer, &path).await?, view);

    // A wrong signature: another key's, or the session's own over other entries.
    let mut args = fp_args(&s2, &signer, &path, &three(1));
    args["session_public_key"] = json!(s.public_key());
    expect_failure(write(&env.relayer, &signer, args).await, "Invalid session signature");
    let mut args = fp_args(&s, &signer, &path, &three(1));
    args["entries"] = entries_json(&three(3));
    expect_failure(write(&env.relayer, &signer, args).await, "Invalid session signature");

    // A session on another path: signing for this wallet's path fails; its own write lands under its own path only.
    let (other, other_path) = login(&env, "another-user-777", 600_000).await?;
    expect_failure(write(&env.relayer, &signer, fp_args(&other, &signer, &path, &three(9))).await, "Invalid session signature");
    assert_eq!(write(&env.relayer, &signer, fp_args(&other, &signer, &other_path, &three(9))).await?.into_result()?.json::<Vec<String>>()?, vec!["recorded"; 3]);
    assert_eq!(fingerprints(&env.signer, &path).await?, view);
    // Another deployment's signature (its account in the payload) is refused here.
    let mut args = fp_args(&s, &signer, &path, &three(1));
    let other_signer: AccountId = "signer-other.test.near".parse()?;
    args["signature"] = json!(s.key.sign(&session_message(0, &fp_payload(other_signer.as_str(), &path, 1, 1, &three(1)))).to_bytes().to_vec());
    expect_failure(write(&env.relayer, &signer, args).await, "Invalid session signature");

    // Entries out of order are refused even when signed as sent; a subset in order is accepted.
    let wrong_order = [("near", [5; 32]), ("evm", [5; 32])];
    expect_failure(write(&env.relayer, &signer, fp_args(&s, &signer, &path, &wrong_order)).await, "Entries out of order");
    let (fresh, fresh_path) = login(&env, "subset-user-1", 600_000).await?;
    assert_eq!(write(&env.relayer, &signer, fp_args(&fresh, &signer, &fresh_path, &[("evm", [5; 32]), ("near", [5; 32])])).await?.into_result()?.json::<Vec<String>>()?, vec!["recorded"; 2]);

    // Byte arguments in another form than JSON number arrays: refused by the decoding, before the method runs.
    let mut args = fp_args(&s, &signer, &path, &three(1));
    args["session_public_key"] = json!(B64.encode(s.public_key()));
    expect_failure(write(&env.relayer, &signer, args).await, "Failed to deserialize input from JSON");
    let mut args = fp_args(&s, &signer, &path, &three(1));
    args["entries"][0]["entry"] = json!(hex(&[1; 32]));
    expect_failure(write(&env.relayer, &signer, args).await, "Failed to deserialize input from JSON");
    let mut args = fp_args(&s, &signer, &path, &three(1));
    args["entries"][0]["entry"] = json!(vec![1u8; 33]);
    expect_failure(write(&env.relayer, &signer, args).await, "Failed to deserialize input from JSON");

    // A direct caller pays for the bytes it adds; without a deposit it is refused.
    let (direct, direct_path) = login(&env, "direct-user-2", 600_000).await?;
    let short = write(&env.alice, &signer, fp_args(&direct, &signer, &direct_path, &three(4))).await?;
    let short_logs = short.logs().iter().map(|l| l.to_string()).collect::<Vec<_>>();
    expect_failure(Ok(short), "Attached deposit doesn't cover storage");
    // The events are logged after the storage charge, so a refused charge logs none.
    assert!(short_logs.iter().all(|l| !l.contains("wallet_fingerprint_")), "{short_logs:?}");
    // Does NEAR keep the logs of a receipt that fails? propose_change logs change_proposed before its storage charge,
    // which panics for a scope owner who attaches nothing.
    let probe = env
        .alice
        .call(&signer, "propose_change")
        .args_json(json!({"scope_id": env.scope_a, "auth": "Near", "change": {"SetAllowShared": {"allow": true}}, "client_proof": null}))
        .gas(GAS)
        .transact()
        .await?;
    let probe_logs = probe.logs().iter().map(|l| l.to_string()).collect::<Vec<_>>();
    expect_failure(Ok(probe), "Attached deposit doesn't cover storage");
    let kept = probe_logs.iter().any(|l| l.contains("\"event\":\"change_proposed\""));
    println!("LOGS a failed receipt's logs (change_proposed before a refused storage charge) are {} in the outcome", if kept { "KEPT" } else { "NOT kept" });
    assert!(kept, "the runtime no longer keeps a failed receipt's logs: update contract-interface.md \"Events\" ({probe_logs:?})");
    let paid = env.alice.call(&signer, "record_wallet_fingerprints").args_json(fp_args(&direct, &signer, &direct_path, &three(4))).deposit(NearToken::from_millinear(10)).gas(WRITE_GAS).transact().await?;
    let paid_events = hana_events(&paid);
    assert_eq!(paid.into_result()?.json::<Vec<String>>()?, vec!["recorded"; 3]);
    assert_eq!(events_named(&paid_events, "wallet_fingerprint_recorded").len(), 3);

    // An all-zero entry is refused.
    let (zero, zero_path) = login(&env, "zero-user-6", 600_000).await?;
    expect_failure(write(&env.relayer, &signer, fp_args(&zero, &signer, &zero_path, &[("evm", [0; 32])])).await, "An entry can't be all zeros");
    assert_eq!(fingerprints(&env.signer, &zero_path).await?["entries"], json!([]));

    // An unused session (a bare create_session, no derive) can't write.
    let (unused, jwt) = env.new_session(APP_A, "unused-user-3", &env.scope_a, 0, 600_000).await?;
    env.create_session(&env.relayer_fc, &unused, &jwt).await?.into_result()?;
    let unused_path = format!("{}#{PROVIDER}#unused-user-3#0", env.scope_a);
    expect_failure(write(&env.relayer, &signer, fp_args(&unused, &signer, &unused_path, &three(1))).await, "Session has not been used");

    // A session whose MPC call failed (used = 1, no key delivered) can write: pinned so it is known (finding 4).
    env.set_mpc_fail(true).await?;
    let (mut failed, jwt) = env.new_session(APP_A, "mpc-failed-user-4", &env.scope_a, 0, 600_000).await?;
    let outcome = env.login(&env.relayer_fc, &failed.login_args(&jwt, PK1, PK2)).await?;
    assert!(outcome.into_result().is_err(), "the mock MPC was told to fail");
    env.set_mpc_fail(false).await?;
    assert_eq!(env.get_session(&failed).await?.context("session")?.used, 1);
    let failed_path = format!("{}#{PROVIDER}#mpc-failed-user-4#0", env.scope_a);
    assert_eq!(write(&env.relayer, &signer, fp_args(&failed, &signer, &failed_path, &three(6))).await?.into_result()?.json::<Vec<String>>()?, vec!["recorded"; 3]);

    // Revoked: no write. get_session_opened answers null.
    let mut s2 = s2;
    env.relayer_fc.call(&signer, "revoke_session").args_json(s2.revoke_args()).gas(api_gas("revoke_session")).transact().await?.into_result()?;
    expect_failure(write(&env.relayer, &signer, fp_args(&s2, &signer, &path, &three(1))).await, "No such session");
    let gone: Option<u64> = env.signer.view("get_session_opened").args_json(json!({"session_public_key": s2.public_key()})).await?.json()?;
    assert_eq!(gone, None);

    // Expired: a short session, then past its expiry.
    let (short, short_path) = login(&env, "short-user-5", 20_000).await?;
    env.advance_to(short.expires_at_ms + 1_000).await?;
    expect_failure(write(&env.relayer, &signer, fp_args(&short, &signer, &short_path, &three(1))).await, "Session expired");
    let expired: Option<u64> = env.signer.view("get_session_opened").args_json(json!({"session_public_key": short.public_key()})).await?.json()?;
    assert_eq!(expired, None);
    assert_eq!(fingerprints(&env.signer, &short_path).await?["entries"], json!([]));

    // The session pool's keys may call the method (D982: the API relays the write with them, after the access-key
    // change `deploy-contract <env> --yes` makes; SESSION_ALLOWLIST_STATES). A pool key's write is the contract's like
    // any other: written once, then "same", and refused on an expired session.
    let (pooled, pooled_path) = login(&env, "pool-user-7", 600_000).await?;
    assert_eq!(write(&env.relayer_fc, &signer, fp_args(&pooled, &signer, &pooled_path, &three(7))).await?.into_result()?.json::<Vec<String>>()?, vec!["recorded"; 3]);
    assert_eq!(write(&env.relayer_fc, &signer, fp_args(&pooled, &signer, &pooled_path, &three(7))).await?.into_result()?.json::<Vec<String>>()?, vec!["same"; 3]);
    assert_eq!(fingerprints(&env.signer, &pooled_path).await?["entries"].as_array().map(Vec::len), Some(3));
    expect_failure(write(&env.relayer_fc, &signer, fp_args(&short, &signer, &short_path, &three(1))).await, "Session expired");
    let _ = &mut failed;
    Ok(())
}

/// L, the order of the Ed25519 base point, little-endian.
const ED25519_L: [u8; 32] = [
    0xed, 0xd3, 0xf5, 0x5c, 0x1a, 0x63, 0x12, 0x58, 0xd6, 0x9c, 0xf7, 0xa2, 0xde, 0xf9, 0xde, 0x14, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x10,
];

/// `sig` with S replaced by S + L (the same point, a non-canonical scalar).
fn s_plus_l(sig: &[u8]) -> Vec<u8> {
    let mut out = sig.to_vec();
    let mut carry = 0u16;
    for i in 0..32 {
        let v = u16::from(sig[32 + i]) + u16::from(ED25519_L[i]) + carry;
        out[32 + i] = v as u8;
        carry = v >> 8;
    }
    assert_eq!(carry, 0);
    out
}

/// create_session with `key` as the session key and the trivial signature (R = identity, S = 0) as its proof, on
/// `signer`, for `sub` in `scope`, sent by the relayer account (its full key: the session-pool key is for the main
/// deployment only).
async fn create_with_key(env: &Env, signer: &AccountId, scope: &str, sub: &str, key: &[u8]) -> Result<ExecutionFinalResult> {
    let trivial: Vec<u8> = std::iter::once(1u8).chain([0u8; 63]).collect();
    let now = env.now_ms().await?;
    let (expires, salt, max_uses) = (now + 600_000, vec![7u8; 16], 3u32);
    let nonce = session_nonce(signer.as_str(), scope, key, expires, 0, max_uses, &salt);
    let jwt = env.jwt(APP_A, sub, Some(&nonce)).await?;
    Ok(env
        .relayer
        .call(signer, "create_session")
        .args_json(json!({"jwt": jwt, "scope_id": scope, "session_public_key": key, "expires_at_ms": expires, "salt": salt, "key_index": 0, "max_uses": max_uses, "signature": trivial}))
        .gas(GAS)
        .transact()
        .await?)
}

/// D987 on the real runtime. NEAR's `env::ed25519_verify` refuses S + L, but accepts the identity point as a public key
/// with the trivial signature (R = identity, S = 0) for any message, and also two non-canonical encodings of it (the
/// sign bit set; y = p + 1). Shown on the v4 code sandbox-dev runs (`V4_COMMIT`), where such a session opens and
/// derives with a signature anyone can make; today's build refuses every small-order and non-canonical key before
/// any signature is checked, as a session key (create_session, create_session_and_derive) and as an updater key.
/// Also measures the login gas of the two builds side by side (the check's cost).
#[tokio::test]
async fn small_order_and_non_canonical_session_keys_are_refused_and_were_accepted_by_v4() -> Result<()> {
    let env = Env::setup().await?;
    let signer = env.signer.id().clone();
    let (s, path) = login(&env, USER_SUB, 600_000).await?;
    // S + L over the right message: refused (by the host function).
    let mut args = fp_args(&s, &signer, &path, &three(1));
    let sig: Vec<u8> = serde_json::from_value(args["signature"].clone())?;
    args["signature"] = json!(s_plus_l(&sig));
    expect_failure(write(&env.relayer, &signer, args).await, "Invalid session signature");
    println!("ED25519 S + L: refused by env::ed25519_verify");

    let identity: Vec<u8> = std::iter::once(1u8).chain([0u8; 31]).collect();
    let identity_signed: Vec<u8> = std::iter::once(1u8).chain([0u8; 30]).chain([0x80]).collect();
    let identity_y_p1: Vec<u8> = std::iter::once(0xeeu8).chain([0xffu8; 30]).chain([0x7f]).collect();
    let order8 = hex_bytes("c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a");

    // The v4 build: the identity point (and its non-canonical encodings) open a session with the trivial signature.
    let v4 = v4_wasm()?;
    let root = env.worker.root_account()?;
    let old = deploy_signer_code(&root, "signe4", &v4, &env.admin, &env.watchdog, env.mpc.id(), &env.issuer, env.relayer.id()).await?;
    let old_scope = env.admin_register_on(old.id(), vec![near_owner(env.alice.id())], &[APP_A], false).await?;
    let relayer_v4 = env.relayer.clone();
    for (i, key) in [&identity, &identity_signed, &identity_y_p1].into_iter().enumerate() {
        let outcome = create_with_key(&env, old.id(), &old_scope, &format!("v4-weak-{i}"), key).await?;
        println!("ED25519 v4 build, session key {}: create_session {}", hex(key), if outcome.is_success() { "ACCEPTED" } else { "refused" });
        assert!(outcome.is_success(), "v4 refused {}: {:?}", hex(key), outcome.into_result().err());
    }
    let trivial: Vec<u8> = std::iter::once(1u8).chain([0u8; 63]).collect();
    let derive = relayer_v4
        .call(old.id(), "derive_key")
        .args_json(json!({"session_public_key": identity, "counter": 1, "signature": trivial, "pk1": PK1, "pk2": PK2}))
        .gas(api_gas("derive_key"))
        .transact()
        .await?;
    assert!(derive.is_success(), "v4 derive_key with the trivial signature: {:?}", derive.into_result().err());
    println!("ED25519 v4 build: derive_key with the trivial signature ACCEPTED (anyone could spend the session)");

    // Today's build: every one refused where the session is opened, before the signature, both entry points.
    for (i, key) in [&identity, &identity_signed, &identity_y_p1, &order8, &vec![0u8; 32], &vec![0xffu8; 32]].into_iter().enumerate() {
        let outcome = create_with_key(&env, &signer, &env.scope_a, &format!("v5-weak-{i}"), key).await?;
        expect_failure(Ok(outcome), "Session key is small-order or not canonical");
    }
    let now = env.now_ms().await?;
    let nonce = session_nonce(signer.as_str(), &env.scope_a, &identity, now + 600_000, 0, 3, &[7u8; 16]);
    let jwt = env.jwt(APP_A, "v5-weak-login", Some(&nonce)).await?;
    let login_args = json!({"jwt": jwt, "scope_id": env.scope_a, "session_public_key": identity, "expires_at_ms": now + 600_000, "salt": vec![7u8; 16], "key_index": 0, "max_uses": 3, "signature": trivial, "pk1": PK1, "pk2": PK2});
    expect_failure(env.login(&env.relayer_fc, &login_args).await, "Session key is small-order or not canonical");
    // ...and as an updater key.
    let weak_updater = format!("ed25519:{}", bs58_encode(&identity));
    expect_failure(
        tx(env.admin.call(&signer, "add_updater_key").args_json(json!({"public_key": weak_updater})).gas(GAS).transact().await),
        "Updater key is small-order or not canonical",
    );
    println!("ED25519 today's build: small-order and non-canonical keys refused as session and updater keys");

    // The check's cost: the same Google login on both builds (same-length account names).
    let mut burnt = vec![];
    for (id, scope) in [(old.id().clone(), old_scope.clone()), (signer.clone(), env.scope_a.clone())] {
        let now = env.now_ms().await?;
        let mut t = TestSession::new(&scope, now + 600_000, 0, 3);
        let jwt = env.jwt(APP_A, "gas-user-7", Some(&t.nonce(&id))).await?;
        let outcome = env.relayer.call(&id, "create_session_and_derive").args_json(t.login_args(&jwt, PK1, PK2)).gas(api_gas("create_session_and_derive")).transact().await?;
        burnt.push((signer_receipts_gas(&outcome, &id).as_gas() as f64 / 1e12, outcome.total_gas_burnt.as_gas() as f64 / 1e12));
        outcome.into_result()?;
    }
    println!(
        "GAS create_session_and_derive (Google, first login): v4 {:.3} Tgas in the signer's receipts ({:.3} in all), v5 {:.3} ({:.3}); +{:.3} Tgas",
        burnt[0].0,
        burnt[0].1,
        burnt[1].0,
        burnt[1].1,
        burnt[1].0 - burnt[0].0
    );
    assert!(burnt[1].0 - burnt[0].0 < 0.5, "v5's login costs more than 0.5 Tgas over v4's: {burnt:?}");
    Ok(())
}

fn hex_bytes(h: &str) -> Vec<u8> {
    (0..h.len()).step_by(2).map(|i| u8::from_str_radix(&h[i..i + 2], 16).unwrap()).collect()
}

fn bs58_encode(bytes: &[u8]) -> String {
    const A: &[u8] = b"123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
    let mut digits: Vec<u8> = vec![];
    for &b in bytes {
        let mut carry = u32::from(b);
        for d in digits.iter_mut() {
            carry += u32::from(*d) << 8;
            *d = (carry % 58) as u8;
            carry /= 58;
        }
        while carry > 0 {
            digits.push((carry % 58) as u8);
            carry /= 58;
        }
    }
    let zeros = bytes.iter().take_while(|&&b| b == 0).count();
    std::iter::repeat_n(b'1', zeros).chain(digits.iter().rev().map(|&d| A[d as usize])).map(char::from).collect()
}

// ---------------------------------------------------------------------------------------------------------------
// The v4 → v5 upgrade through the council

struct Council<'a> {
    dao: &'a Contract,
    bond: NearToken,
    members: &'a [Account; 3],
    signer: &'a AccountId,
}

impl Council<'_> {
    /// One FunctionCall proposal to the signer, approved by 2 of 3.
    async fn call(&self, method: &str, args: Value) -> Result<ExecutionFinalResult> {
        let kind = json!({"FunctionCall": {"receiver_id": self.signer, "actions": [{"method_name": method, "args": B64.encode(args.to_string()), "deposit": "0", "gas": "100000000000000"}]}});
        let id: u64 = self.members[0]
            .call(self.dao.id(), "add_proposal")
            .args_json(json!({"proposal": {"description": method, "kind": kind}}))
            .deposit(self.bond)
            .gas(GAS)
            .transact()
            .await?
            .into_result()?
            .json()?;
        let vote = |m: &Account| m.call(self.dao.id(), "act_proposal").args_json(json!({"id": id, "action": "VoteApprove", "memo": null})).gas(GAS).transact();
        vote(&self.members[0]).await?.into_result()?;
        let outcome = vote(&self.members[1]).await?;
        let p: Value = self.dao.view("get_proposal").args_json(json!({"id": id})).await?.json()?;
        anyhow::ensure!(p["status"] == "Approved", "{method}: {} {:?}", p["status"], outcome.receipt_failures());
        Ok(outcome)
    }
}

async fn sub(root: &Account, name: &str, near: u128) -> Result<Account> {
    Ok(root.create_subaccount(name).initial_balance(NearToken::from_near(near)).transact().await?.into_result()?)
}

/// Every view the upgrade must keep, for the world's sessions and wallets.
async fn views(signer: &Contract, scope: &str, sessions: &[&TestSession], subs: &[&str]) -> Result<Value> {
    let v = |m: &'static str, a: Value| async move { Ok::<Value, anyhow::Error>(signer.view(m).args_json(a).await?.json()?) };
    let mut out = json!({
        "config": v("get_config", json!({})).await?,
        "governance": v("get_governance", json!({})).await?,
        "issuer": v("get_issuer", json!({"provider": PROVIDER})).await?,
        "key_changes": v("get_key_changes", json!({})).await?,
        "link_stats": v("get_link_stats", json!({})).await?,
        "scope": v("get_scope", json!({"scope_id": scope})).await?,
        "client": v("scope_for_client", json!({"provider": PROVIDER, "aud": APP_A})).await?,
    });
    for (i, s) in sessions.iter().enumerate() {
        out[format!("session{i}")] = v("get_session", json!({"session_public_key": s.public_key()})).await?;
        out[format!("in_use{i}")] = v("session_key_in_use", json!({"session_public_key": s.public_key()})).await?;
    }
    for sub in subs {
        out[format!("identity_{sub}")] = v("get_identity", json!({"scope_id": scope, "provider": PROVIDER, "sub": sub})).await?;
        out[format!("account_{sub}")] = v("get_account", json!({"scope_id": scope, "provider": PROVIDER, "sub": sub})).await?;
    }
    Ok(out)
}

/// The upgrade B's contract piece needs (spec "Contract changes", decision 10: its own governed upgrade): the v4 code
/// sandbox-dev runs (`V4_COMMIT`) with live state (scopes, Google wallets opened by combined logins, a session used
/// once with uses left, an unused session, a revoked one, an updater key's pending key proposal, a watchdog, a pending
/// shared client) and a 2-of-3 council as owner, upgraded through the council to today's build. Every storage entry but
/// the root struct is byte-identical afterwards, and the root struct only gains the map's prefix; every view is equal
/// but `state_version`; the session opened before derives again on its path and then writes its fingerprint; a fresh
/// login gets the same path. The v4 code can't come back (its `migrate` refuses the v5 layout).
#[tokio::test]
async fn the_v4_to_v5_upgrade_through_the_council_keeps_every_byte_and_path_then_an_old_session_writes() -> Result<()> {
    let (_, mpc_wasm) = wasms()?;
    let v4 = v4_wasm()?;
    let v5 = deploy_wasm()?;
    println!("CODE v4 (V4_COMMIT) {} ({} B); v5 today's build {} ({} B), +{} B", code_hash(&v4), v4.len(), code_hash(&v5), v5.len(), v5.len() as i64 - v4.len() as i64);
    let matches = if code_hash(&v4) == SANDBOX_DEV_V4_LIVE_CODE_HASH { "matches" } else { "differs from" };
    println!("CODE the v4 build here {matches} sandbox-dev's live code hash {SANDBOX_DEV_V4_LIVE_CODE_HASH}");
    let worker = near_workspaces::sandbox().await?;
    let root = worker.root_account()?;
    let admin = sub(&root, "admin", 20).await?;
    let relayer = sub(&root, "relayer", 20).await?;
    let watchdog = sub(&root, "watchdog", 20).await?;
    let outsider = sub(&root, "outsider", 20).await?;
    let members = [sub(&root, "council-a", 20).await?, sub(&root, "council-b", 20).await?, sub(&root, "council-c", 20).await?];
    let mpc = sub(&root, "mpc", 20).await?.deploy(&mpc_wasm).await?.into_result()?;
    mpc.call("new").transact().await?.into_result()?;
    let issuer = TestIssuer::generate()?;
    let signer = deploy_signer_code(&root, "signer", &v4, &admin, &watchdog, mpc.id(), &issuer, relayer.id()).await?;
    let id = signer.id().clone();
    assert_eq!(signer.view("get_governance").await?.json::<Value>()?["state_version"], json!(4));
    let scope: String = admin
        .call(&id, "admin_register_scope")
        .args_json(json!({"owners": [near_owner(admin.id())], "clients": [[PROVIDER, APP_A]], "scope_id": null, "allow_shared": false}))
        .gas(GAS)
        .transact()
        .await?
        .into_result()?
        .json()?;
    admin.call(&id, "set_shared_clients").args_json(json!({"clients": [[PROVIDER, SHARED]]})).gas(GAS).transact().await?.into_result()?;
    let expected_ckd = |path: String| {
        let mpc = mpc.clone();
        async move {
            let request = json!({"derivation_path": path, "app_public_key": {"AppPublicKeyPV": {"pk1": PK1, "pk2": PK2}}, "domain_id": CKD_DOMAIN_ID});
            Ok::<CkdResponse, anyhow::Error>(mpc.view("expected_response").args_json(json!({"request": request})).await?.json()?)
        }
    };
    let login = |sub: &'static str, ttl: u64, uses: u32| {
        let (relayer, issuer, worker, id, scope) = (relayer.clone(), &issuer, worker.clone(), id.clone(), scope.clone());
        async move {
            let now = now_ms(&worker).await?;
            let mut s = TestSession::new(&scope, now + ttl, 0, uses);
            let jwt = issuer.jwt(APP_A, sub, Some(&s.nonce(&id)), now);
            let ckd: CkdResponse = relayer.call(&id, "create_session_and_derive").args_json(s.login_args(&jwt, PK1, PK2)).gas(api_gas("create_session_and_derive")).transact().await?.into_result()?.json()?;
            Ok::<(TestSession, CkdResponse), anyhow::Error>((s, ckd))
        }
    };
    // Live sessions made by the v4 code: a wallet's session used once with uses left (opened before the upgrade, it
    // writes after it), a second wallet's, an unused one, a revoked one.
    let (mut old, old_ckd) = login(USER_SUB, 1_800_000, 5).await?;
    let path = format!("{scope}#{PROVIDER}#{USER_SUB}#0");
    assert_eq!(old_ckd, expected_ckd(path.clone()).await?);
    let (_bob, _) = login("bob-sub-2", 1_800_000, 3).await?;
    let now = now_ms(&worker).await?;
    let unused = TestSession::new(&scope, now + 1_800_000, 0, 3);
    let jwt = issuer.jwt(APP_A, "carol-sub-3", Some(&unused.nonce(&id)), now);
    relayer.call(&id, "create_session").args_json(unused.create_args(&id, &jwt)).gas(GAS).transact().await?.into_result()?;
    let (mut revoked, _) = login("dan-sub-4", 1_800_000, 3).await?;
    relayer.call(&id, "revoke_session").args_json(revoked.revoke_args()).gas(GAS).transact().await?.into_result()?;
    // An updater key and its pending proposal of Google's next key.
    let updater = add_updater_key(&worker, &admin, &id).await?;
    let next = TestIssuer::generate_with_kid("google-next")?;
    updater.call(&id, "set_issuer_key").args_json(json!({"provider": PROVIDER, "kid": next.kid, "n": next.n, "e": next.e})).gas(Gas::from_tgas(30)).transact().await?.into_result()?;
    // The v4 code has neither the write nor the new views.
    let text = expect_failure(tx(outsider.call(&id, "record_wallet_fingerprints").args_json(fp_args(&old, &id, &path, &three(1))).gas(WRITE_GAS).transact().await), "");
    assert!(text.contains("MethodNotFound"), "{text}");

    // The council becomes the owner, as on sandbox-dev.
    let sputnik = sputnik_wasm()?;
    let policy = sputnik_policy(&[members[0].id(), members[1].id(), members[2].id()])?;
    let dao = sub(&root, "council", 30).await?.deploy(&sputnik).await?.into_result()?;
    dao.call("new").args_json(json!({"config": {"name": "hana-council", "purpose": "hana-signer owner", "metadata": ""}, "policy": policy})).gas(GAS).transact().await?.into_result()?;
    let bond = NearToken::from_yoctonear(policy["proposal_bond"].as_str().context("bond")?.parse()?);
    admin.call(&id, "propose_owner").args_json(json!({"owner": dao.id()})).transact().await?.into_result()?;
    let acceptable = signer.view("get_governance").await?.json::<Value>()?["pending_owner"]["acceptable_at_ms"].as_u64().context("pending owner")?;
    advance_to(&worker, acceptable).await?;
    let council = Council { dao: &dao, bond, members: &members, signer: &id };
    council.call("accept_owner", json!({})).await?.into_result()?;

    let sessions = [&old, &_bob, &unused, &revoked];
    let subs = [USER_SUB, "bob-sub-2", "carol-sub-3", "dan-sub-4"];
    let before = views(&signer, &scope, &sessions, &subs).await?;
    let state_before = worker.view_state(&id).await?;
    let storage_before = signer.as_account().view_account().await?.storage_usage;

    // The upgrade: proposed by the council, executed by anyone once due with the exact wasm.
    council.call("propose_upgrade", json!({"code_hash": code_hash(&v5)})).await?.into_result()?;
    let due = signer.view("get_governance").await?.json::<Value>()?["pending_upgrade"]["executable_at_ms"].as_u64().context("pending upgrade")?;
    advance_to(&worker, due).await?;
    let outcome = outsider.call(&id, "execute_upgrade").args(v5.clone()).gas(Gas::from_tgas(300)).transact().await?;
    report_gas(&format!("execute_upgrade v4 → v5 ({} KB wasm, deploy + migrate)", v5.len() / 1024), &outcome, Gas::from_tgas(300));
    let events = hana_events(&outcome);
    outcome.into_result()?;
    assert_eq!(events_named(&events, "state_migrated"), vec![json!({"from_version": 4, "to_version": 7})]);
    assert_eq!(account_code_hash(&worker, &id).await?, code_hash(&v5));

    // Every storage entry but the root struct, byte for byte; the root struct gains exactly the map's prefix.
    let state_after = worker.view_state(&id).await?;
    assert_eq!(state_after.len(), state_before.len(), "no storage entry added or removed");
    for (k, v) in &state_before {
        if k.as_slice() != b"STATE" {
            assert_eq!(state_after.get(k), Some(v), "entry {}", hex(k));
        }
    }
    let (root_before, root_after) = (&state_before[b"STATE".as_slice()], &state_after[b"STATE".as_slice()]);
    // The v5 map's prefix, then the v6 fields (two empty lists, the three passkey maps' prefixes): today's build is
    // layout v6, and its migrate takes a v4 state through v5 (tests/passkeys.rs has the v5 → v6 upgrade).
    // Then the v7 fields (two map prefixes, the removal wait, no change of it).
    assert_eq!(root_after.len(), root_before.len() + 5 + 23 + 19);
    assert_eq!(&root_after[root_after.len() - 47..], [&[1, 0, 0, 0, 13][..], &V6_ROOT_TAIL[..], &V7_ROOT_TAIL[..]].concat().as_slice());
    let storage_after = signer.as_account().view_account().await?.storage_usage;
    println!("STORAGE root STATE v4 {} B → v5 {} B; account storage {storage_before} → {storage_after} B (includes the code's size change)", root_before.len(), root_after.len());
    // Every view equal but state_version.
    let mut after = views(&signer, &scope, &sessions, &subs).await?;
    assert_eq!(after["governance"]["state_version"], json!(7));
    after["governance"]["state_version"] = json!(4);
    take_v7_view_fields(&mut after);
    let before = views_rolled_to_hour_of(before, &after);
    assert_eq!(after, before);

    // The session opened before the upgrade: its opening time is visible, it derives on its path, then it writes.
    let opened: Option<u64> = signer.view("get_session_opened").args_json(json!({"session_public_key": old.public_key()})).await?.json()?;
    assert!(opened.is_some());
    let ckd: CkdResponse = relayer.call(&id, "derive_key").args_json(old.derive_args(PK1, PK2)).gas(api_gas("derive_key")).transact().await?.into_result()?.json()?;
    assert_eq!(ckd, old_ckd);
    let outcome = relayer.call(&id, "record_wallet_fingerprints").args_json(fp_args(&old, &id, &path, &three(1))).gas(WRITE_GAS).transact().await?;
    report_gas("record_wallet_fingerprints, three entries, a session opened before the upgrade", &outcome, WRITE_GAS);
    assert_eq!(outcome.into_result()?.json::<Vec<String>>()?, vec!["recorded"; 3]);
    assert_eq!(fingerprints(&signer, &path).await?, json!({"generation": 1, "entries": entries_json(&three(1))}));
    // The unused and the revoked sessions opened by v4 code can't.
    expect_failure(tx(relayer.call(&id, "record_wallet_fingerprints").args_json(fp_args(&unused, &id, &format!("{scope}#{PROVIDER}#carol-sub-3#0"), &three(1))).gas(WRITE_GAS).transact().await), "Session has not been used");
    expect_failure(tx(relayer.call(&id, "record_wallet_fingerprints").args_json(fp_args(&revoked, &id, &format!("{scope}#{PROVIDER}#dan-sub-4#0"), &three(1))).gas(WRITE_GAS).transact().await), "No such session");
    // A fresh login gets the same path and key; revoking still works.
    let (mut fresh, fresh_ckd) = login(USER_SUB, 600_000, 3).await?;
    assert_eq!(fresh_ckd, old_ckd);
    relayer.call(&id, "revoke_session").args_json(fresh.revoke_args()).gas(GAS).transact().await?.into_result()?;

    // The v4 code can't come back: its migrate reads the v4 layout, which the v5 state isn't.
    council.call("propose_upgrade", json!({"code_hash": code_hash(&v4)})).await?.into_result()?;
    let due = signer.view("get_governance").await?.json::<Value>()?["pending_upgrade"]["executable_at_ms"].as_u64().context("pending upgrade")?;
    advance_to(&worker, due).await?;
    expect_failure(tx(outsider.call(&id, "execute_upgrade").args(v4.clone()).gas(Gas::from_tgas(300)).transact().await), "Unexpected state version");
    assert_eq!(account_code_hash(&worker, &id).await?, code_hash(&v5));
    assert_eq!(signer.view("get_governance").await?.json::<Value>()?["state_version"], json!(7));
    assert_eq!(fingerprints(&signer, &path).await?["entries"].as_array().map(Vec::len), Some(3));
    Ok(())
}
