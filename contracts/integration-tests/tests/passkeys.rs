//! Sandbox tests of passkeys in hana-signer (docs/passkey-spec.md, piece 3 of its build plan; layout v6, D998), on a
//! real node: the host's `p256_verify`, real receipts (a refused call leaves nothing), real storage and gas.
//!
//!   cd contracts/integration-tests && cargo test --test passkeys -- --nocapture
//!
//! - a passkey signs up and signs in (ES256 and RS256), through the relayer's function-call key as the API relays;
//! - a proof used twice, a wrong web address, a wrong passkey domain, an expired proof, one that ends too far ahead,
//!   a pause: each refused with the contract's own text, and nothing stored;
//! - the record is written once and never changes;
//! - Passport Home (the exit client) opens only a scope where the passkey has a wallet;
//! - a direct caller pays for what a proof stores, the relayer (a sponsor) does not;
//! - the 7-day session cap;
//! - the v5 → v6 upgrade of a deployment in use, with live sessions; the refusal when the name `passkey` is taken;
//! - gas of whole calls, storage per record and the wasm's size, printed (`grep -E '^(GAS|STORAGE|SIZE)'`) and held
//!   under budgets.
//!
//! The proofs are made by tests/common/passkey.rs, written from the spec and not from the contract's code.

mod common;

use anyhow::{Context, Result};
use common::passkey::{Claims, TestPasskey, PASSKEY};
use common::*;
use near_workspaces::network::Sandbox;
use near_workspaces::result::ExecutionFinalResult;
use near_workspaces::types::{Gas, NearToken};
use near_workspaces::{Account, AccountId, Contract, Worker};
use serde_json::{json, Value};

const RP: &str = "auth.example";
const ORIGIN: &str = "https://auth.example";
const HOME: &str = "hana-home";
const PK1: &str = REAL_PK1;
const PK2: &str = REAL_PK2;
const DAY_MS: u64 = 24 * 60 * 60 * 1000;
/// What a transaction burnt in all: its own conversion and every receipt's execution. With whatever deposit the
/// called contract kept, it is exactly what the caller's balance loses once the refunds have landed.
fn tokens_burnt(outcome: &near_workspaces::result::ExecutionFinalResult) -> u128 {
    outcome.outcomes().iter().map(|o| o.tokens_burnt.as_yoctonear()).sum()
}

/// The account's balance once the refunds of its earlier calls have landed: read after a few more blocks, and
/// again until two readings agree (a refund receipt runs a block or two after the receipt that made it).
async fn settled_balance(worker: &Worker<Sandbox>, account: &Account) -> anyhow::Result<u128> {
    let mut last = None;
    for _ in 0..20 {
        worker.fast_forward(3).await?;
        let now = account.view_account().await?.balance.as_yoctonear();
        if last == Some(now) {
            return Ok(now);
        }
        last = Some(now);
    }
    anyhow::bail!("the balance of {} never settled", account.id())
}

/// The storage-key prefixes of the three passkey maps (`StorageKey::Passkeys`, `RsaPasskeyCounts`, `RsaPasskeyList`).
const PASSKEY_PREFIXES: [u8; 3] = [14, 15, 16];
/// Budgets, about a quarter above what was measured on 2026-12-09 (near-sandbox 2.13.4): the signer's own receipts
/// of one whole login. Measured: ES256 8.7 Tgas registering, 5.2 ordinary; RS256 21.3 and 20.6; the largest RS256
/// registering proof 21.7 (a Google token login on the same contract: 20.4).
const ES256_LOGIN_BUDGET: Gas = Gas::from_tgas(11);
const RS256_LOGIN_BUDGET: Gas = Gas::from_tgas(27);
const WORST_LOGIN_BUDGET: Gas = Gas::from_tgas(28);
/// The network's limit on a contract's size (`max_contract_size`), and the room the build keeps under it.
const MAX_CONTRACT_BYTES: usize = 4 * 1024 * 1024;
const SIZE_BUDGET_BYTES: usize = 800 * 1024;

fn passkey_aud(scope: &str) -> String {
    format!("passkey:{scope}")
}

fn events_named(events: &[Value], name: &str) -> Vec<Value> {
    events.iter().filter(|e| e["event"] == name).map(|e| e["data"][0].clone()).collect()
}

/// The storage entries of the passkey maps, and their size as the chain counts it (40 bytes a record, its key and
/// its value).
async fn passkey_entries(worker: &Worker<Sandbox>, signer: &AccountId) -> Result<(Vec<(Vec<u8>, Vec<u8>)>, u64)> {
    let state = worker.view_state(signer).await?;
    let mut entries: Vec<(Vec<u8>, Vec<u8>)> = state.into_iter().filter(|(k, _)| PASSKEY_PREFIXES.contains(&k[0])).collect();
    entries.sort();
    let bytes = entries.iter().map(|(k, v)| 40 + k.len() as u64 + v.len() as u64).sum();
    Ok((entries, bytes))
}

/// The contract's refusal, exactly: a passkey refusal is raised with the text and nothing else, so the receipt's
/// failure is `Smart contract panicked: <text>` with no source location after it.
fn expect_exact_refusal(res: Result<ExecutionFinalResult>, text: &str) {
    let failure = expect_failure(res, text);
    assert!(failure.contains(&format!("Smart contract panicked: {text}\"")), "not exactly {text:?}: {failure}");
}

struct World {
    env: Env,
    /// Scope A's passkey client is `passkey:<scope_a>`; scope B has none.
    aud: String,
}

impl World {
    /// `Env::setup()` with passkeys switched on as on a deployment: the owner sets the address (it waits the
    /// governance delay), then Home's passkey exit client (the governance delay again) and scope A's owner adds
    /// `passkey:<scope>` with no client proof (the change delay).
    async fn setup() -> Result<World> {
        let env = Env::setup().await?;
        let id = env.signer.id();
        // Nothing passkey works before the address is in force.
        let add = json!({"AddClient": {"provider": PASSKEY, "aud": passkey_aud(&env.scope_a)}});
        let propose = json!({"scope_id": env.scope_a, "auth": "Near", "change": add, "client_proof": null});
        expect_failure(tx(env.alice.call(id, "propose_change").args_json(propose.clone()).deposit(NearToken::from_millinear(100)).gas(GAS).transact().await), "No passkey domain is in force");
        expect_failure(tx(env.admin.call(id, "set_exit_clients").args_json(json!({"clients": [[PASSKEY, HOME]]})).gas(GAS).transact().await), "Unknown issuer");

        let outcome = env.admin.call(id, "set_passkey_origins").args_json(json!({"pairs": [[RP, ORIGIN]], "expected": []})).gas(GAS).transact().await?;
        report_gas("set_passkey_origins (one pair)", &outcome, GAS);
        let events = hana_events(&outcome);
        outcome.into_result()?;
        let config: Value = env.signer.view("get_passkey_config").await?.json()?;
        assert_eq!(config["origins"], json!([]));
        let due = config["pending_origins"][0]["effective_at_ms"].as_u64().context("a waiting pair")?;
        assert_eq!(config["pending_origins"], json!([{"rp_id": RP, "origin": ORIGIN, "effective_at_ms": due}]));
        assert_eq!(events_named(&events, "passkey_origins_set"), vec![json!({"origins": [], "pending_origins": config["pending_origins"]})]);
        assert!(events.iter().all(|e| e["version"] == "1.5.0"));
        // Still waiting: the client can't be proposed.
        expect_failure(tx(env.alice.call(id, "propose_change").args_json(propose.clone()).deposit(NearToken::from_millinear(100)).gas(GAS).transact().await), "No passkey domain is in force");
        env.advance_to(due).await?;
        assert_eq!(env.signer.view("get_passkey_config").await?.json::<Value>()?, json!({"origins": [[RP, ORIGIN]], "pending_origins": []}));

        env.admin.call(id, "set_exit_clients").args_json(json!({"clients": [[PASSKEY, HOME]]})).gas(GAS).transact().await?.into_result()?;
        let change: u64 = env.alice.call(id, "propose_change").args_json(propose).deposit(NearToken::from_millinear(100)).gas(GAS).transact().await?.into_result()?.json()?;
        let exit_due = env.get_config().await?["pending_exit_clients"][0]["effective_at_ms"].as_u64().context("a waiting exit client")?;
        env.advance_to(exit_due).await?;
        env.relayer.call(id, "execute_change").args_json(json!({"scope_id": env.scope_a, "change_id": change})).gas(GAS).transact().await?.into_result()?;
        let client: Option<String> = env.signer.view("scope_for_client").args_json(json!({"provider": PASSKEY, "aud": passkey_aud(&env.scope_a)})).await?.json()?;
        assert_eq!(client.as_deref(), Some(env.scope_a.as_str()));
        let aud = passkey_aud(&env.scope_a);
        Ok(World { env, aud })
    }

    fn id(&self) -> &AccountId {
        self.env.signer.id()
    }

    /// A session in `scope` for `ttl_ms` and claims of a proof for it in scope A's passkey client, ending in ten
    /// minutes.
    async fn session(&self, scope: &str, ttl_ms: u64, max_uses: u32, registering: bool) -> Result<(TestSession, Claims)> {
        let now = self.env.now_ms().await?;
        let session = TestSession::new(scope, now + ttl_ms, 0, max_uses);
        let claims = Claims {
            registering,
            aud: self.aud.clone(),
            expires_at_ms: now + 600_000,
            nonce: session.nonce_bytes(self.id()),
            rp_id: RP.into(),
            origin: ORIGIN.into(),
            auth_data_extra: 0,
            client_data_bytes: 0,
        };
        Ok((session, claims))
    }

    /// A combined login as the API relays it: the session pool's function-call key, the API's gas, no deposit.
    async fn login(&self, session: &mut TestSession, proof: &str) -> Result<ExecutionFinalResult> {
        self.env.login(&self.env.relayer_fc, &session.passkey_login_args(proof, PK1, PK2)).await
    }

    /// Signs `passkey` up in scope A (a registering proof, a combined login). Returns its session and the outcome.
    async fn sign_up(&self, passkey: &TestPasskey) -> Result<(TestSession, ExecutionFinalResult)> {
        let (mut session, claims) = self.session(&self.env.scope_a, 3_600_000, 5, true).await?;
        let outcome = self.login(&mut session, &passkey.proof(&claims)).await?;
        Ok((session, outcome))
    }

    async fn record(&self, passkey: &TestPasskey) -> Result<Value> {
        Ok(self.env.signer.view("get_passkey").args_json(json!({"cred": passkey.cred_hex(), "key_id": passkey.sub()})).await?.json()?)
    }

    fn path(&self, passkey: &TestPasskey) -> String {
        format!("{}#{PASSKEY}#{}#0", self.env.scope_a, passkey.sub())
    }
}

fn hex_of(bytes: &[u8]) -> String {
    hex(bytes)
}

// ===================================================================================================================
// Sign-up, sign-in, replay, the record
// ===================================================================================================================

#[tokio::test]
async fn a_passkey_signs_up_and_signs_in_and_no_proof_works_twice() -> Result<()> {
    let w = World::setup().await?;
    let (env, id) = (&w.env, w.id());
    let attached = api_gas("create_session_and_derive");
    let wasm = deploy_wasm()?;
    println!("SIZE hana-signer wasm (as deployed, --no-abi): {} B = {:.1} KB, {:.1}% of the 4 MiB limit", wasm.len(), wasm.len() as f64 / 1024.0, 100.0 * wasm.len() as f64 / MAX_CONTRACT_BYTES as f64);
    assert!(wasm.len() <= SIZE_BUDGET_BYTES, "the wasm is {} B, over the {} B budget", wasm.len(), SIZE_BUDGET_BYTES);

    // A Google login on the same contract, for comparison.
    let (mut google, jwt) = env.new_session(APP_A, USER_SUB, &env.scope_a, 0, 3_600_000).await?;
    let outcome = env.login(&env.relayer_fc, &google.login_args(&jwt, PK1, PK2)).await?;
    report_gas("create_session_and_derive, a Google token (for comparison)", &outcome, attached);
    println!("GAS   of which the signer's receipts: {:.2} Tgas", signer_receipts_gas(&outcome, id).as_gas() as f64 / 1e12);
    outcome.into_result()?;

    for (name, passkey, budget, record_bytes) in [
        ("ES256", TestPasskey::es256(), ES256_LOGIN_BUDGET, 40 + 65 + 38),
        ("RS256", TestPasskey::rs256()?, RS256_LOGIN_BUDGET, (40 + 65 + 272) + (40 + 37 + 32) + (40 + 33 + 4)),
    ] {
        let path = w.path(&passkey);
        let expected = env.expected_ckd(&path, PK1, PK2).await?;
        assert_eq!(w.record(&passkey).await?, Value::Null);
        let (entries_before, bytes_before) = passkey_entries(&env.worker, id).await?;
        let usage_before = env.signer.as_account().view_account().await?.storage_usage;

        // ---- the sign-up: a registering proof ----
        let (mut first, outcome) = w.sign_up(&passkey).await?;
        report_gas(&format!("create_session_and_derive, a passkey sign-up, {name} (registering proof)"), &outcome, attached);
        let burnt = signer_receipts_gas(&outcome, id);
        println!("GAS   of which the signer's receipts: {:.2} Tgas", burnt.as_gas() as f64 / 1e12);
        assert!(burnt <= budget, "{name} sign-up: the signer burnt {} Tgas", burnt.as_tgas());
        let events = hana_events(&outcome);
        let ckd: CkdResponse = outcome.into_result()?.json()?;
        assert_eq!(ckd, expected, "the MPC was asked for {path}");
        assert_eq!(events_named(&events, "passkey_recorded"), vec![json!({"cred": passkey.cred_hex(), "alg": passkey.alg})]);
        assert!(!format!("{events:?}").contains(&passkey.sub()), "no event carries the sub");
        assert_eq!(env.get_session(&first).await?.map(|s| (s.path, s.used)), Some((path.clone(), 1)));
        assert_eq!(w.record(&passkey).await?, json!({"alg": passkey.alg, "key": hex_of(&passkey.key)}));
        let (entries, bytes) = passkey_entries(&env.worker, id).await?;
        let usage = env.signer.as_account().view_account().await?.storage_usage;
        println!("STORAGE a passkey record, {name}: {} B ({} entries); the whole sign-up added {} B (the record, the session, its queue entry, the wallet mark)", bytes - bytes_before, entries.len() - entries_before.len(), usage - usage_before);
        assert_eq!(bytes - bytes_before, record_bytes);
        let rsa_list: Vec<String> = env.signer.view("get_rsa_passkeys").args_json(json!({"cred": passkey.cred_hex(), "from": 0, "limit": 10})).await?.json()?;
        assert_eq!(rsa_list, if passkey.alg == 2 { vec![passkey.sub()] } else { Vec::<String>::new() });

        // ---- a later sign-in: an ordinary proof ----
        let (mut second, claims) = w.session(&env.scope_a, 3_600_000, 5, false).await?;
        let ordinary = passkey.proof(&claims);
        let args = second.passkey_login_args(&ordinary, PK1, PK2);
        let outcome = env.login(&env.relayer_fc, &args).await?;
        report_gas(&format!("create_session_and_derive, a passkey sign-in, {name} (ordinary proof)"), &outcome, attached);
        let burnt = signer_receipts_gas(&outcome, id);
        println!("GAS   of which the signer's receipts: {:.2} Tgas", burnt.as_gas() as f64 / 1e12);
        assert!(burnt <= budget, "{name} sign-in: the signer burnt {} Tgas", burnt.as_tgas());
        let events = hana_events(&outcome);
        assert_eq!(outcome.into_result()?.json::<CkdResponse>()?, expected, "the same wallet");
        assert_eq!(events_named(&events, "passkey_recorded"), Vec::<Value>::new());
        // It wrote nothing to the passkey maps.
        assert_eq!(passkey_entries(&env.worker, id).await?.0, entries);

        // ---- the same call again: refused, the session key is in use ----
        expect_failure(env.login(&env.relayer_fc, &args).await, "Session key already in use");
        // The same proof for another session key: its nonce names the first.
        let (mut other, _) = w.session(&env.scope_a, 3_600_000, 5, false).await?;
        expect_failure(w.login(&mut other, &ordinary).await, "Token nonce doesn't commit to this session");
        // The same proof with the session key's signature over another proof's text (one byte of the claims apart).
        let (mut third, claims) = w.session(&env.scope_a, 3_600_000, 5, false).await?;
        let (proof_a, proof_b) = (passkey.proof(&claims), passkey.proof(&Claims { expires_at_ms: claims.expires_at_ms + 1, ..claims.clone() }));
        let mut args = third.passkey_login_args(&proof_b, PK1, PK2);
        args["jwt"] = json!(proof_a);
        expect_failure(env.login(&env.relayer_fc, &args).await, "Invalid session signature");
        // A token login's signature (the plain CKD payload) with a passkey proof.
        let mut args = third.login_args(&proof_a, PK1, PK2);
        expect_failure(env.login(&env.relayer_fc, &args).await, "Invalid session signature");
        args = third.passkey_login_args(&proof_a, PK1, PK2);
        env.login(&env.relayer_fc, &args).await?.into_result()?;

        // ---- a retried sign-up: a second registering proof signs in and the record is what it was ----
        let (mut retry, claims) = w.session(&env.scope_a, 3_600_000, 5, true).await?;
        let outcome = w.login(&mut retry, &passkey.proof(&claims)).await?;
        let events = hana_events(&outcome);
        assert_eq!(outcome.into_result()?.json::<CkdResponse>()?, expected);
        assert_eq!(events_named(&events, "passkey_recorded"), Vec::<Value>::new());
        assert_eq!(passkey_entries(&env.worker, id).await?.0, entries, "the record and the RSA list are unchanged");

        // ---- a bare session, then derive_key and revoke_session with the ordinary session payloads ----
        let (mut bare, claims) = w.session(&env.scope_a, 3_600_000, 5, false).await?;
        let proof = passkey.proof(&claims);
        // A token session's proof of possession is not a passkey session's.
        expect_failure(tx(env.relayer_fc.call(id, "create_session").args_json(bare.create_args(id, &proof)).gas(GAS).transact().await), "Invalid session signature");
        let outcome = env.relayer_fc.call(id, "create_session").args_json(bare.passkey_create_args(id, &proof)).gas(api_gas("create_session")).transact().await?;
        report_gas(&format!("create_session, a passkey sign-in, {name} (ordinary proof)"), &outcome, api_gas("create_session"));
        outcome.into_result()?;
        let ckd: CkdResponse = env.relayer_fc.call(id, "derive_key").args_json(bare.derive_args(PK1, PK2)).gas(api_gas("derive_key")).transact().await?.into_result()?.json()?;
        assert_eq!(ckd, expected);
        env.relayer_fc.call(id, "revoke_session").args_json(bare.revoke_args()).gas(GAS).transact().await?.into_result()?;
        expect_failure(tx(env.relayer_fc.call(id, "derive_key").args_json(bare.derive_args(PK1, PK2)).gas(api_gas("derive_key")).transact().await), "No such session");
        // The first session still derives.
        let ckd: CkdResponse = env.relayer_fc.call(id, "derive_key").args_json(first.derive_args(PK1, PK2)).gas(api_gas("derive_key")).transact().await?.into_result()?.json()?;
        assert_eq!(ckd, expected);
    }

    // The same key under another cred is the same identity; another key naming the first one's cred is another
    // identity with a record of its own, and the first record stays as it is.
    let (a, b) = (TestPasskey::es256(), TestPasskey::es256());
    w.sign_up(&a).await?.1.into_result()?;
    let record_a = w.record(&a).await?;
    let mut squatter = b;
    squatter.cred = a.cred;
    let (_, outcome) = w.sign_up(&squatter).await?;
    let ckd: CkdResponse = outcome.into_result()?.json()?;
    assert_eq!(ckd, env.expected_ckd(&w.path(&squatter), PK1, PK2).await?);
    assert_ne!(w.path(&squatter), w.path(&a));
    assert_eq!(w.record(&a).await?, record_a);
    assert_eq!(w.record(&squatter).await?["key"], json!(hex_of(&squatter.key)));
    Ok(())
}

// ===================================================================================================================
// Refusals, each with the contract's own text and nothing stored
// ===================================================================================================================

#[tokio::test]
async fn a_proof_for_another_address_time_or_place_is_refused_and_leaves_nothing() -> Result<()> {
    let w = World::setup().await?;
    let (env, id) = (&w.env, w.id());
    let passkey = TestPasskey::es256();
    let state_before = env.worker.view_state(id).await?;

    // ---- a web address that is not allowed; one on the passkey domain that is not listed; another passkey domain ----
    for (rp_id, origin, text) in [
        (RP, "https://evil.example", "The client data names a web address that is not allowed"),
        (RP, "https://login.auth.example", "The client data names a web address that is not allowed"),
        (RP, "http://auth.example", "The client data names a web address that is not allowed"),
        ("evil.example", ORIGIN, "The authenticator data names another passkey domain"),
    ] {
        let (mut session, claims) = w.session(&env.scope_a, 3_600_000, 3, true).await?;
        let proof = passkey.proof(&Claims { rp_id: rp_id.into(), origin: origin.into(), ..claims });
        expect_exact_refusal(w.login(&mut session, &proof).await, text);
    }
    // ---- a proof that ends more than an hour ahead ----
    let (mut session, claims) = w.session(&env.scope_a, 3 * 3_600_000, 3, true).await?;
    let proof = passkey.proof(&Claims { expires_at_ms: claims.expires_at_ms + 3_600_000, ..claims });
    expect_exact_refusal(w.login(&mut session, &proof).await, "The passkey proof expires too far ahead");
    // ---- an expired proof: it ends in 20 seconds and the chain's clock moves past that ----
    let (mut session, claims) = w.session(&env.scope_a, 3_600_000, 3, true).await?;
    let ends = env.now_ms().await? + 20_000;
    let proof = passkey.proof(&Claims { expires_at_ms: ends, ..claims });
    env.advance_to(ends).await?;
    let outcome = w.login(&mut session, &proof).await?;
    report_gas("create_session_and_derive, an expired passkey proof (refused)", &outcome, api_gas("create_session_and_derive"));
    expect_exact_refusal(Ok(outcome), "The passkey proof has expired");
    // ---- an ordinary proof of a passkey with no record ----
    let (mut session, claims) = w.session(&env.scope_a, 3_600_000, 3, false).await?;
    expect_exact_refusal(w.login(&mut session, &passkey.proof(&claims)).await, "No such passkey");
    // ---- a signature by another key ----
    let (mut session, claims) = w.session(&env.scope_a, 3_600_000, 3, true).await?;
    let mut forger = TestPasskey::es256();
    forger.key = passkey.key.clone();
    expect_exact_refusal(w.login(&mut session, &forger.proof(&claims)).await, "Invalid passkey signature");
    // ---- the scope's own client only: scope B has no passkey client, and scope A's proof opens nothing in B ----
    let (mut session, claims) = w.session(&env.scope_b, 3_600_000, 3, true).await?;
    expect_failure(w.login(&mut session, &passkey.proof(&claims)).await, "Token is for another app");
    let proof = passkey.proof(&Claims { aud: passkey_aud(&env.scope_b), ..claims });
    expect_failure(w.login(&mut session, &proof).await, "Token is for an unregistered app");
    // ---- a registering proof for a session the contract refuses writes no record ----
    assert_eq!(w.record(&passkey).await?, Value::Null);
    // ---- paused ----
    let (mut session, claims) = w.session(&env.scope_a, 3_600_000, 3, true).await?;
    let proof = passkey.proof(&claims);
    env.admin.call(id, "pause").gas(GAS).transact().await?.into_result()?;
    expect_failure(w.login(&mut session, &proof).await, "Paused");
    // Dropping the address is allowed while paused (it is the passkeys' own emergency stop); adding it back waits.
    env.admin.call(id, "unpause").gas(GAS).transact().await?.into_result()?;

    // Nothing any of that did is left: every storage entry is what it was (a pause and an unpause leave their marks
    // in the root struct only).
    let state_after = env.worker.view_state(id).await?;
    assert_eq!(state_after.len(), state_before.len());
    for (k, v) in &state_before {
        if k.as_slice() != b"STATE" {
            assert_eq!(state_after.get(k), Some(v), "entry {}", hex(k));
        }
    }
    // The same proof, now that nothing stands in its way.
    let ckd: CkdResponse = w.login(&mut session, &proof).await?.into_result()?.json()?;
    assert_eq!(ckd, env.expected_ckd(&w.path(&passkey), PK1, PK2).await?);

    // ---- a passkey proof where no proof is accepted ----
    let (_, claims) = w.session(&env.scope_a, 3_600_000, 3, false).await?;
    let proof = passkey.proof(&claims);
    let (google, jwt) = env.new_session(APP_A, USER_SUB, &env.scope_a, 0, 3_600_000).await?;
    let salt: Vec<u8> = vec![7; 16];
    for (account_jwt, new_jwt) in [(&proof, &jwt), (&jwt, &proof)] {
        let args = json!({"scope_id": env.scope_a, "account_jwt": account_jwt, "new_jwt": new_jwt, "epoch": 0, "salt": salt});
        expect_failure(tx(env.relayer.call(id, "link_identity").args_json(args).gas(GAS).transact().await), "A passkey proof is not accepted here");
    }
    let member = hex(&identity_key(&env.scope_a, PASSKEY, &passkey.sub()));
    for method in ["cancel_link", "unlink_identity"] {
        let args = json!({"scope_id": env.scope_a, "jwt": proof, "member_key": member, "epoch": 0, "salt": salt});
        expect_failure(tx(env.relayer.call(id, method).args_json(args).gas(GAS).transact().await), "A passkey proof is not accepted here");
    }
    let mut google = google;
    let mut args = google.linked_login_args(&jwt, PK1, PK2, &proof, Some(true));
    expect_failure(env.login(&env.relayer_fc, &args).await, "A passkey proof is not accepted here");
    // A passkey login can't carry a link.
    let (mut session, claims) = w.session(&env.scope_a, 3_600_000, 3, false).await?;
    args = session.passkey_login_args(&passkey.proof(&claims), PK1, PK2);
    args["link_jwt"] = json!(jwt);
    expect_failure(env.login(&env.relayer_fc, &args).await, "A passkey login can't carry a link");
    // An owner's proof of an action.
    let change = json!({"scope_id": env.scope_a, "auth": {"Oidc": {"jwt": proof}}, "change": {"SetAllowShared": {"allow": true}}, "client_proof": null});
    expect_failure(tx(env.relayer.call(id, "propose_change").args_json(change).gas(GAS).transact().await), "A passkey proof is not accepted here");

    // ---- the name is reserved ----
    expect_failure(tx(env.admin.call(id, "set_issuer").args_json(json!({"provider": PASSKEY, "iss_values": ["https://passkey.example"]})).gas(GAS).transact().await), "The provider name passkey is reserved");
    for (method, key) in [("set_shared_clients", "clients"), ("set_console_audiences", "audiences")] {
        let text = if method == "set_shared_clients" { "A passkey client can't be a shared client" } else { "A passkey client can't be a console audience" };
        expect_failure(tx(env.admin.call(id, method).args_json(json!({key: [[PASSKEY, w.aud]]})).gas(GAS).transact().await), text);
    }
    expect_failure(tx(env.admin.call(id, "set_exit_clients").args_json(json!({"clients": [[PASSKEY, w.aud]]})).gas(GAS).transact().await), "A passkey exit client must be hana-home");
    // ---- the address list's shape, on the node ----
    for (pair, text) in [
        (json!([RP, "https://auth.example/"]), "A passkey address must be https, or http://localhost, with no path"),
        (json!([RP, "http://auth.example"]), "A passkey address must be https, or http://localhost, with no path"),
        (json!([RP, "https://other.example"]), "A passkey address must be on its passkey domain or a name under it"),
        (json!(["Auth.example", ORIGIN]), "Invalid passkey domain"),
    ] {
        expect_failure(tx(env.admin.call(id, "set_passkey_origins").args_json(json!({"pairs": [[RP, ORIGIN], pair], "expected": [[RP, ORIGIN]]})).gas(GAS).transact().await), text);
    }
    expect_failure(tx(env.alice.call(id, "set_passkey_origins").args_json(json!({"pairs": [], "expected": [[RP, ORIGIN]]})).gas(GAS).transact().await), "Only the owner can do this");

    // ---- the address dropped: the passkey that just signed in can't, at once; added back, it waits again ----
    env.admin.call(id, "set_passkey_origins").args_json(json!({"pairs": [], "expected": [[RP, ORIGIN]]})).gas(GAS).transact().await?.into_result()?;
    let (mut session, claims) = w.session(&env.scope_a, 3_600_000, 3, false).await?;
    expect_exact_refusal(w.login(&mut session, &passkey.proof(&claims)).await, "The client data names a web address that is not allowed");
    env.admin.call(id, "set_passkey_origins").args_json(json!({"pairs": [[RP, ORIGIN]], "expected": []})).gas(GAS).transact().await?.into_result()?;
    let (mut session, claims) = w.session(&env.scope_a, 3_600_000, 3, false).await?;
    expect_exact_refusal(w.login(&mut session, &passkey.proof(&claims)).await, "The client data names a web address that is not allowed");
    let due = env.signer.view("get_passkey_config").await?.json::<Value>()?["pending_origins"][0]["effective_at_ms"].as_u64().context("waiting again")?;
    env.advance_to(due).await?;
    // Its record and its wallet were never touched.
    let (mut session, claims) = w.session(&env.scope_a, 3_600_000, 3, false).await?;
    let ckd: CkdResponse = w.login(&mut session, &passkey.proof(&claims)).await?.into_result()?.json()?;
    assert_eq!(ckd, env.expected_ckd(&w.path(&passkey), PK1, PK2).await?);

    // ---- two owner calls written from one reading of the list (two council proposals): the one that runs second
    // would drop what the first added, which nobody named. It is refused and leaves every byte as it was ----
    const CHANGED: &str = "The passkey addresses changed since they were read";
    let (a1, a2) = (json!([RP, "https://a1.auth.example"]), json!([RP, "https://a2.auth.example"]));
    let read = json!([[RP, ORIGIN]]);
    let first = env.admin.call(id, "set_passkey_origins").args_json(json!({"pairs": [[RP, ORIGIN], a1], "expected": read})).gas(GAS).transact().await?;
    report_gas("set_passkey_origins (two pairs, one of them new)", &first, GAS);
    first.into_result()?;
    let config = env.signer.view("get_passkey_config").await?.json::<Value>()?;
    assert_eq!(config["origins"], json!([[RP, ORIGIN]]));
    assert_eq!(config["pending_origins"][0]["origin"], a1[1]);
    let state = env.worker.view_state(id).await?;
    expect_failure(tx(env.admin.call(id, "set_passkey_origins").args_json(json!({"pairs": [[RP, ORIGIN], a2], "expected": read})).gas(GAS).transact().await), CHANGED);
    // An unsorted or partial reading is refused the same way.
    for wrong in [json!([[RP, ORIGIN], a1]), json!([a1]), json!([])] {
        expect_failure(tx(env.admin.call(id, "set_passkey_origins").args_json(json!({"pairs": [], "expected": wrong})).gas(GAS).transact().await), CHANGED);
    }
    assert_eq!(env.worker.view_state(id).await?, state);
    assert_eq!(env.signer.view("get_passkey_config").await?.json::<Value>()?, config);
    // Written again from a fresh reading (sorted by passkey domain, then address), it goes through and keeps a1's wait.
    env.admin.call(id, "set_passkey_origins").args_json(json!({"pairs": [[RP, ORIGIN], a1, a2], "expected": [a1, [RP, ORIGIN]]})).gas(GAS).transact().await?.into_result()?;
    let after = env.signer.view("get_passkey_config").await?.json::<Value>()?;
    assert_eq!(after["pending_origins"][0], config["pending_origins"][0]);
    assert_eq!(after["pending_origins"][1]["origin"], a2[1]);
    Ok(())
}

// ===================================================================================================================
// Passport Home, who pays, the largest proof, the 7-day cap
// ===================================================================================================================

#[tokio::test]
async fn home_reaches_only_existing_wallets_a_direct_caller_pays_and_a_session_may_last_seven_days() -> Result<()> {
    let w = World::setup().await?;
    let (env, id) = (&w.env, w.id());
    let passkey = TestPasskey::es256();
    let home = |claims: Claims| Claims { aud: HOME.into(), ..claims };

    // ---- Home: nothing to open before the passkey has a wallet, in any scope ----
    for scope in [&env.scope_a, &env.scope_b] {
        let (mut session, claims) = w.session(scope, 1_500_000, 3, true).await?;
        expect_failure(w.login(&mut session, &passkey.proof(&home(claims))).await, "Nothing to open here");
    }
    assert_eq!(w.record(&passkey).await?, Value::Null, "the refused registering proof left no record");
    let (_, outcome) = w.sign_up(&passkey).await?;
    let wallet: CkdResponse = outcome.into_result()?.json()?;
    // Now Home opens scope A, on the same path; scope B still has nothing; the exit limits hold.
    let (mut session, claims) = w.session(&env.scope_a, 1_500_000, 3, false).await?;
    let outcome = w.login(&mut session, &passkey.proof(&home(claims))).await?;
    let events = hana_events(&outcome);
    assert_eq!(outcome.into_result()?.json::<CkdResponse>()?, wallet);
    assert_eq!(events_named(&events, "exit_session_opened").len(), 1);
    let (mut session, claims) = w.session(&env.scope_b, 1_500_000, 3, false).await?;
    expect_failure(w.login(&mut session, &passkey.proof(&home(claims))).await, "Nothing to open here");
    let (mut session, claims) = w.session(&env.scope_a, 3_600_000, 3, false).await?;
    expect_failure(w.login(&mut session, &passkey.proof(&home(claims))).await, "Exit session expiry must be within 30 minutes");

    // ---- who pays: a direct caller (not a sponsor) attaches the storage a proof adds ----
    let direct = TestPasskey::rs256()?;
    let (mut session, claims) = w.session(&env.scope_a, 3_600_000, 3, true).await?;
    let proof = direct.proof(&claims);
    let args = session.passkey_login_args(&proof, PK1, PK2);
    let record_bytes: u128 = (40 + 65 + 272) + (40 + 37 + 32) + (40 + 33 + 4);
    // The session itself is charged too: its record and queue entry, 278 bytes and the scope's id twice (in the
    // path and beside it).
    let session_bytes: u128 = 278 + 2 * env.scope_a.len() as u128;
    let cost = (record_bytes + 73 + session_bytes) * 10u128.pow(19);
    let text = expect_failure(tx(env.carol.call(id, "create_session_and_derive").args_json(args.clone()).gas(GAS).transact().await), "Attached deposit doesn't cover storage");
    assert!(text.contains(&format!("need {cost} yoctoNEAR")), "{text}");
    expect_failure(
        tx(env.carol.call(id, "create_session_and_derive").args_json(args.clone()).deposit(NearToken::from_yoctonear(cost - 1)).gas(GAS).transact().await),
        "Attached deposit doesn't cover storage",
    );
    assert_eq!(w.record(&direct).await?, Value::Null);
    // Exact, from the caller's own balance: what a call costs its caller is the tokens its transaction and receipts
    // burnt (gas) and whatever deposit the contract kept. The unused gas and the deposit's refund come back in later
    // blocks, so the balance is read only once those have landed, before the call and after it (`settled`).
    let call_gas = Gas::from_tgas(100);
    let balance_before = settled_balance(&env.worker, &env.carol).await?;
    let outcome = env.carol.call(id, "create_session_and_derive").args_json(args).deposit(NearToken::from_near(1)).gas(call_gas).transact().await?;
    let burnt = tokens_burnt(&outcome);
    outcome.into_result()?;
    assert_eq!(w.record(&direct).await?["alg"], json!(2));
    // 1 NEAR was attached; the contract kept the storage cost to the yoctoNEAR and the rest came back.
    let spent = balance_before - settled_balance(&env.worker, &env.carol).await?;
    assert_eq!(spent - burnt, cost, "carol paid {spent} yoctoNEAR, {burnt} of it gas; the storage cost is {cost}");
    // Each later session of a direct caller is charged its own bytes (the record and the mark are there now).
    let (mut session, claims) = w.session(&env.scope_a, 3_600_000, 3, false).await?;
    let again = session.passkey_login_args(&direct.proof(&claims), PK1, PK2);
    let later = session_bytes * 10u128.pow(19);
    let text = expect_failure(tx(env.carol.call(id, "create_session_and_derive").args_json(again.clone()).gas(GAS).transact().await), "Attached deposit doesn't cover storage");
    assert!(text.contains(&format!("need {later} yoctoNEAR")), "{text}");
    let balance_before = settled_balance(&env.worker, &env.carol).await?;
    let outcome = env.carol.call(id, "create_session_and_derive").args_json(again).deposit(NearToken::from_near(1)).gas(call_gas).transact().await?;
    let burnt = tokens_burnt(&outcome);
    outcome.into_result()?;
    let spent = balance_before - settled_balance(&env.worker, &env.carol).await?;
    assert_eq!(spent - burnt, later, "carol paid {spent} yoctoNEAR for a later session, {burnt} of it gas");
    // A token sign-in by a direct caller: charged nothing. The whole deposit comes back: the caller is out the gas
    // and not one yoctoNEAR more (a wrong charge of a single byte would show).
    let (mut google, jwt) = env.new_session(APP_A, "direct-sub", &env.scope_a, 0, 3_600_000).await?;
    let balance_before = settled_balance(&env.worker, &env.carol).await?;
    let outcome = env.carol.call(id, "create_session_and_derive").args_json(google.login_args(&jwt, PK1, PK2)).deposit(NearToken::from_near(1)).gas(call_gas).transact().await?;
    let burnt = tokens_burnt(&outcome);
    outcome.into_result()?;
    let spent = balance_before - settled_balance(&env.worker, &env.carol).await?;
    assert_eq!(spent, burnt, "carol paid {spent} yoctoNEAR on a token sign-in, {burnt} of it gas: the contract kept the rest");

    // ---- the largest proof a caller can make the contract accept: RS256 registering, 512 bytes of authenticator
    // data, 1,024 bytes of the browser's statement ----
    let big = TestPasskey::rs256()?;
    let (mut session, claims) = w.session(&env.scope_a, 3_600_000, 3, true).await?;
    let proof = big.proof(&Claims { auth_data_extra: 512 - 37, client_data_bytes: 1024, ..claims });
    let attached = api_gas("create_session_and_derive");
    let outcome = w.login(&mut session, &proof).await?;
    report_gas(&format!("create_session_and_derive, the largest passkey sign-up (RS256 registering, {} characters of proof)", proof.len()), &outcome, attached);
    let burnt = signer_receipts_gas(&outcome, id);
    println!("GAS   of which the signer's receipts: {:.2} Tgas", burnt.as_gas() as f64 / 1e12);
    assert!(burnt <= WORST_LOGIN_BUDGET, "the largest sign-up: the signer burnt {} Tgas", burnt.as_tgas());
    assert!(outcome.total_gas_burnt <= attached);
    outcome.into_result()?;
    // The same, refused at its last check (a signature by another key): what a caller can make the relayer burn.
    let mut forger = TestPasskey::rs256()?;
    (forger.key, forger.cred) = (big.key.clone(), big.cred);
    let (mut session, claims) = w.session(&env.scope_a, 3_600_000, 3, true).await?;
    let outcome = w.login(&mut session, &forger.proof(&Claims { auth_data_extra: 512 - 37, client_data_bytes: 1024, ..claims })).await?;
    report_gas("create_session_and_derive, the largest passkey proof refused at the signature (RS256)", &outcome, attached);
    assert!(signer_receipts_gas(&outcome, id) <= WORST_LOGIN_BUDGET);
    expect_exact_refusal(Ok(outcome), "Invalid passkey signature");

    // ---- the 7-day cap (D999), for a passkey and for a token. The block time of the call is a few seconds after
    // the test reads the clock, so the edges are tried two minutes inside and outside; the unit tests try the exact
    // millisecond. ----
    let cap = 7 * DAY_MS;
    for (ttl, accepted) in [(DAY_MS + 60_000, true), (cap - 120_000, true), (cap + 120_000, false)] {
        let (mut session, claims) = w.session(&env.scope_a, ttl, 3, false).await?;
        let by_passkey = w.login(&mut session, &passkey.proof(&claims)).await;
        let (mut google, jwt) = env.new_session(APP_A, USER_SUB, &env.scope_a, 0, ttl).await?;
        let by_token = env.login(&env.relayer_fc, &google.login_args(&jwt, PK1, PK2)).await;
        if accepted {
            by_passkey?.into_result()?;
            by_token?.into_result()?;
            assert_eq!(env.get_session(&session).await?.map(|s| s.expires_at_ms), Some(session.expires_at_ms));
        } else {
            expect_failure(by_passkey, "Session expiry must be within 7 days");
            expect_failure(by_token, "Session expiry must be within 7 days");
        }
    }
    Ok(())
}

// ===================================================================================================================
// The upgrade: v5 → v6
// ===================================================================================================================

async fn sub(root: &Account, name: &str, near: u128) -> Result<Account> {
    Ok(root.create_subaccount(name).initial_balance(NearToken::from_near(near)).transact().await?.into_result()?)
}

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
        out[format!("opened{i}")] = v("get_session_opened", json!({"session_public_key": s.public_key()})).await?;
        out[format!("in_use{i}")] = v("session_key_in_use", json!({"session_public_key": s.public_key()})).await?;
    }
    for sub in subs {
        out[format!("identity {sub}")] = v("get_identity", json!({"scope_id": scope, "provider": PROVIDER, "sub": sub})).await?;
        out[format!("fingerprints {sub}")] = v("get_wallet_fingerprints", json!({"path": format!("{scope}#{PROVIDER}#{sub}#0"), "derivation_version": 1})).await?;
    }
    Ok(out)
}

/// A v5 deployment in use (the code of `V5_COMMIT`): a scope, a wallet whose session was used once and has uses
/// left, an unused session, a revoked one. The owner is `admin`.
struct V5World {
    worker: Worker<Sandbox>,
    admin: Account,
    relayer: Account,
    outsider: Account,
    mpc: Contract,
    issuer: TestIssuer,
    signer: Contract,
    scope: String,
}

impl V5World {
    async fn setup(v5: &[u8]) -> Result<V5World> {
        let (_, mpc_wasm) = wasms()?;
        let worker = near_workspaces::sandbox().await?;
        let root = worker.root_account()?;
        let admin = sub(&root, "admin", 30).await?;
        let relayer = sub(&root, "relayer", 20).await?;
        let watchdog = sub(&root, "watchdog", 20).await?;
        let outsider = sub(&root, "outsider", 20).await?;
        let mpc = sub(&root, "mpc", 20).await?.deploy(&mpc_wasm).await?.into_result()?;
        mpc.call("new").transact().await?.into_result()?;
        let issuer = TestIssuer::generate()?;
        let signer = deploy_signer_code(&root, "signer", v5, &admin, &watchdog, mpc.id(), &issuer, relayer.id()).await?;
        assert_eq!(signer.view("get_governance").await?.json::<Value>()?["state_version"], json!(5));
        let scope: String = admin
            .call(signer.id(), "admin_register_scope")
            .args_json(json!({"owners": [near_owner(admin.id())], "clients": [[PROVIDER, APP_A]], "scope_id": null, "allow_shared": false}))
            .gas(GAS)
            .transact()
            .await?
            .into_result()?
            .json()?;
        Ok(V5World { worker, admin, relayer, outsider, mpc, issuer, signer, scope })
    }

    fn id(&self) -> &AccountId {
        self.signer.id()
    }

    async fn expected_ckd(&self, path: &str) -> Result<CkdResponse> {
        let request = json!({"derivation_path": path, "app_public_key": {"AppPublicKeyPV": {"pk1": PK1, "pk2": PK2}}, "domain_id": CKD_DOMAIN_ID});
        Ok(self.mpc.view("expected_response").args_json(json!({"request": request})).await?.json()?)
    }

    async fn login(&self, sub: &str, ttl: u64, uses: u32) -> Result<(TestSession, CkdResponse)> {
        let now = now_ms(&self.worker).await?;
        let mut s = TestSession::new(&self.scope, now + ttl, 0, uses);
        let jwt = self.issuer.jwt(APP_A, sub, Some(&s.nonce(self.id())), now);
        let ckd = self.relayer.call(self.id(), "create_session_and_derive").args_json(s.login_args(&jwt, PK1, PK2)).gas(api_gas("create_session_and_derive")).transact().await?.into_result()?.json()?;
        Ok((s, ckd))
    }

    /// The owner proposes `code`; returns once the proposal is due.
    async fn propose(&self, code: &[u8]) -> Result<()> {
        self.admin.call(self.id(), "propose_upgrade").args_json(json!({"code_hash": code_hash(code)})).gas(GAS).transact().await?.into_result()?;
        let due = self.signer.view("get_governance").await?.json::<Value>()?["pending_upgrade"]["executable_at_ms"].as_u64().context("pending upgrade")?;
        advance_to(&self.worker, due).await
    }

    /// An outsider executes the due proposal with the exact wasm.
    async fn execute(&self, code: &[u8]) -> Result<ExecutionFinalResult> {
        Ok(self.outsider.call(self.id(), "execute_upgrade").args(code.to_vec()).gas(Gas::from_tgas(300)).transact().await?)
    }

    async fn upgrade(&self, code: &[u8]) -> Result<ExecutionFinalResult> {
        self.propose(code).await?;
        self.execute(code).await
    }
}

#[tokio::test]
async fn the_v5_to_v6_upgrade_keeps_every_byte_session_and_path_and_then_passkeys_can_be_switched_on() -> Result<()> {
    let v5 = v5_wasm()?;
    let v6 = deploy_wasm()?;
    println!("CODE v5 (V5_COMMIT) {} ({} B); v6 today's build {} ({} B), +{} B", code_hash(&v5), v5.len(), code_hash(&v6), v6.len(), v6.len() as i64 - v5.len() as i64);
    let matches = if code_hash(&v5) == SANDBOX_DEV_V5_LIVE_CODE_HASH { "matches" } else { "differs from" };
    println!("CODE the v5 build here {matches} sandbox-dev's live code hash {SANDBOX_DEV_V5_LIVE_CODE_HASH}");
    let w = V5World::setup(&v5).await?;
    let id = w.id();

    // Live state made by the v5 code: a wallet's session used once with uses left, a 23-hour session (the longest
    // the v5 code gives, near enough), an unused session, a revoked one.
    let (mut old, old_ckd) = w.login(USER_SUB, 1_800_000, 5).await?;
    let path = format!("{}#{PROVIDER}#{USER_SUB}#0", w.scope);
    assert_eq!(old_ckd, w.expected_ckd(&path).await?);
    let (mut long, long_ckd) = w.login("bob-sub-2", 23 * 3_600_000, 5).await?;
    let now = now_ms(&w.worker).await?;
    let mut unused = TestSession::new(&w.scope, now + 1_800_000, 0, 3);
    let jwt = w.issuer.jwt(APP_A, "carol-sub-3", Some(&unused.nonce(id)), now);
    w.relayer.call(id, "create_session").args_json(unused.create_args(id, &jwt)).gas(GAS).transact().await?.into_result()?;
    let (mut revoked, _) = w.login("dan-sub-4", 1_800_000, 3).await?;
    w.relayer.call(id, "revoke_session").args_json(revoked.revoke_args()).gas(GAS).transact().await?.into_result()?;
    // The v5 code: a 25-hour session is refused, and it has no passkey method or view.
    let now = now_ms(&w.worker).await?;
    let mut day = TestSession::new(&w.scope, now + 25 * 3_600_000, 0, 3);
    let jwt = w.issuer.jwt(APP_A, USER_SUB, Some(&day.nonce(id)), now);
    expect_failure(tx(w.relayer.call(id, "create_session_and_derive").args_json(day.login_args(&jwt, PK1, PK2)).gas(GAS).transact().await), "Session expiry must be within 24 hours");
    let text = expect_failure(tx(w.admin.call(id, "set_passkey_origins").args_json(json!({"pairs": [[RP, ORIGIN]], "expected": []})).gas(GAS).transact().await), "");
    assert!(text.contains("MethodNotFound"), "{text}");
    assert!(w.signer.view("get_passkey_config").await.is_err());

    // ---- the upgrade: proposed and due, then a shared client is set, so a change is still waiting when the code
    // is replaced ----
    w.admin.call(id, "propose_upgrade").args_json(json!({"code_hash": code_hash(&v6)})).gas(GAS).transact().await?.into_result()?;
    let due = w.signer.view("get_governance").await?.json::<Value>()?["pending_upgrade"]["executable_at_ms"].as_u64().context("pending upgrade")?;
    advance_to(&w.worker, due).await?;
    w.admin.call(id, "set_shared_clients").args_json(json!({"clients": [[PROVIDER, SHARED]]})).gas(GAS).transact().await?.into_result()?;
    let sessions = [&old, &long, &unused, &revoked];
    let subs = [USER_SUB, "bob-sub-2", "carol-sub-3", "dan-sub-4"];
    let mut before = views(&w.signer, &w.scope, &sessions, &subs).await?;
    assert_eq!(before["config"]["pending_shared_clients"].as_array().map(Vec::len), Some(1), "a change still waiting");
    let state_before = w.worker.view_state(id).await?;
    let outcome = w.execute(&v6).await?;
    report_gas(&format!("execute_upgrade v5 → v6 ({} KB wasm, deploy + migrate)", v6.len() / 1024), &outcome, Gas::from_tgas(300));
    let events = hana_events(&outcome);
    outcome.into_result()?;
    assert_eq!(events_named(&events, "state_migrated"), vec![json!({"from_version": 5, "to_version": 6})]);
    assert_eq!(account_code_hash(&w.worker, id).await?, code_hash(&v6));

    // Every storage entry but the root struct, byte for byte; the root struct gains two empty lists and the three
    // maps' prefixes, and its version.
    let state_after = w.worker.view_state(id).await?;
    assert_eq!(state_after.len(), state_before.len(), "no storage entry added or removed");
    for (k, v) in &state_before {
        if k.as_slice() != b"STATE" {
            assert_eq!(state_after.get(k), Some(v), "entry {}", hex(k));
        }
    }
    let (root_before, root_after) = (&state_before[b"STATE".as_slice()], &state_after[b"STATE".as_slice()]);
    // (The root also lost the executed proposal: 48 bytes, the hash and the two times behind the Option's flag. The
    // unit tests hold the migration's bytes exactly, with no proposal in the way.)
    assert_eq!(root_after.len(), root_before.len() - 48 + 23);
    assert_eq!(&root_after[root_after.len() - 23..], &[0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 14, 1, 0, 0, 0, 15, 1, 0, 0, 0, 16]);
    println!("STORAGE root STATE v5 {} B (with the proposal) → v6 {} B", root_before.len(), root_after.len());
    // Every view equal but state_version and the proposal the upgrade used up.
    let mut after = views(&w.signer, &w.scope, &sessions, &subs).await?;
    assert_eq!(after["governance"]["state_version"], json!(6));
    after["governance"]["state_version"] = json!(5);
    assert_ne!(before["governance"]["pending_upgrade"], Value::Null);
    before["governance"]["pending_upgrade"] = Value::Null;
    for (key, value) in before.as_object().context("views")? {
        assert_eq!(&after[key], value, "the view {key}");
    }
    assert_eq!(after, before);
    assert_eq!(w.signer.view("get_passkey_config").await?.json::<Value>()?, json!({"origins": [], "pending_origins": []}));

    // ---- the sessions opened before the upgrade ----
    let ckd: CkdResponse = w.relayer.call(id, "derive_key").args_json(old.derive_args(PK1, PK2)).gas(api_gas("derive_key")).transact().await?.into_result()?.json()?;
    assert_eq!(ckd, old_ckd);
    let ckd: CkdResponse = w.relayer.call(id, "derive_key").args_json(long.derive_args(PK1, PK2)).gas(api_gas("derive_key")).transact().await?.into_result()?.json()?;
    assert_eq!(ckd, long_ckd);
    let ckd: CkdResponse = w.relayer.call(id, "derive_key").args_json(unused.derive_args(PK1, PK2)).gas(api_gas("derive_key")).transact().await?.into_result()?.json()?;
    assert_eq!(ckd, w.expected_ckd(&format!("{}#{PROVIDER}#carol-sub-3#0", w.scope)).await?);
    expect_failure(tx(w.relayer.call(id, "derive_key").args_json(revoked.derive_args(PK1, PK2)).gas(api_gas("derive_key")).transact().await), "No such session");
    // A fresh login gets the same path and key, and may now last past a day.
    let (_, fresh_ckd) = w.login(USER_SUB, 25 * 3_600_000, 3).await?;
    assert_eq!(fresh_ckd, old_ckd);

    // ---- the upgrade alone lets no passkey in; the owner's steps do ----
    let passkey = TestPasskey::es256();
    let aud = passkey_aud(&w.scope);
    let claims_for = |session: &TestSession, now: u64, registering: bool| Claims {
        registering,
        aud: aud.clone(),
        expires_at_ms: now + 600_000,
        nonce: session.nonce_bytes(id),
        rp_id: RP.into(),
        origin: ORIGIN.into(),
        auth_data_extra: 0,
        client_data_bytes: 0,
    };
    let now = now_ms(&w.worker).await?;
    let mut session = TestSession::new(&w.scope, now + 3_600_000, 0, 3);
    let proof = passkey.proof(&claims_for(&session, now, true));
    expect_exact_refusal(
        tx(w.relayer.call(id, "create_session_and_derive").args_json(session.passkey_login_args(&proof, PK1, PK2)).gas(GAS).transact().await),
        "The client data names a web address that is not allowed",
    );
    w.admin.call(id, "set_passkey_origins").args_json(json!({"pairs": [[RP, ORIGIN]], "expected": []})).gas(GAS).transact().await?.into_result()?;
    let due = w.signer.view("get_passkey_config").await?.json::<Value>()?["pending_origins"][0]["effective_at_ms"].as_u64().context("waiting")?;
    advance_to(&w.worker, due).await?;
    let add = json!({"AddClient": {"provider": PASSKEY, "aud": aud}});
    let change: u64 = w
        .admin
        .call(id, "propose_change")
        .args_json(json!({"scope_id": w.scope, "auth": "Near", "change": add, "client_proof": null}))
        .deposit(NearToken::from_millinear(100))
        .gas(GAS)
        .transact()
        .await?
        .into_result()?
        .json()?;
    let unlock = w.signer.view("get_scope").args_json(json!({"scope_id": w.scope})).await?.json::<Value>()?["pending"][0]["unlock_at_ms"].as_u64().context("the pending change")?;
    advance_to(&w.worker, unlock).await?;
    w.outsider.call(id, "execute_change").args_json(json!({"scope_id": w.scope, "change_id": change})).gas(GAS).transact().await?.into_result()?;
    let now = now_ms(&w.worker).await?;
    let mut session = TestSession::new(&w.scope, now + 3_600_000, 0, 3);
    let proof = passkey.proof(&claims_for(&session, now, true));
    let ckd: CkdResponse = w.relayer.call(id, "create_session_and_derive").args_json(session.passkey_login_args(&proof, PK1, PK2)).gas(api_gas("create_session_and_derive")).transact().await?.into_result()?.json()?;
    assert_eq!(ckd, w.expected_ckd(&format!("{}#{PASSKEY}#{}#0", w.scope, passkey.sub())).await?);
    // The Google wallet is where it was.
    let (_, again) = w.login(USER_SUB, 600_000, 3).await?;
    assert_eq!(again, old_ckd);

    // ---- migrate again ----
    // Only the contract itself may call it; called by itself on the v6 state (as a later v6 → v6 upgrade would), it
    // keeps every byte, the passkey's record included.
    let text = expect_failure(tx(w.admin.call(id, "migrate").gas(GAS).transact().await), "");
    assert!(text.contains("Method migrate is private"), "{text}");
    let state_v6 = w.worker.view_state(id).await?;
    let outcome = w.signer.call("migrate").gas(GAS).transact().await?;
    let events = hana_events(&outcome);
    outcome.into_result()?;
    assert_eq!(events_named(&events, "state_migrated"), vec![json!({"from_version": 6, "to_version": 6})]);
    assert_eq!(w.worker.view_state(id).await?, state_v6);

    // ---- the v5 code can't come back: its migrate reads the v5 layout, which the v6 state isn't ----
    expect_failure(w.upgrade(&v5).await, "Unexpected state version");
    assert_eq!(account_code_hash(&w.worker, id).await?, code_hash(&v6));
    assert_eq!(w.signer.view("get_governance").await?.json::<Value>()?["state_version"], json!(6));
    Ok(())
}

#[tokio::test]
async fn the_upgrade_is_refused_and_reverted_while_the_name_passkey_is_taken() -> Result<()> {
    let (v5, v6) = (v5_wasm()?, deploy_wasm()?);
    let w = V5World::setup(&v5).await?;
    let id = w.id();
    let (mut old, old_ckd) = w.login(USER_SUB, 1_800_000, 5).await?;
    // The v5 code lets the owner name an issuer `passkey` (nothing reserved the name before v6).
    w.admin.call(id, "set_issuer").args_json(json!({"provider": PASSKEY, "iss_values": ["https://passkey.example"]})).gas(GAS).transact().await?.into_result()?;
    w.propose(&v6).await?;
    let state_before = w.worker.view_state(id).await?;
    expect_failure(w.execute(&v6).await, "The provider name passkey is taken");
    // The deploy was reverted with the migration, in one receipt: the v5 code and its state are still in use. Every
    // storage entry is what it was; the root struct lost only the upgrade proposal, which the failed execution used
    // up (as for any upgrade whose migration fails: the owner proposes again).
    assert_eq!(account_code_hash(&w.worker, id).await?, code_hash(&v5));
    let state_after = w.worker.view_state(id).await?;
    assert_eq!(state_after.len(), state_before.len());
    for (k, v) in &state_before {
        if k.as_slice() != b"STATE" {
            assert_eq!(state_after.get(k), Some(v), "entry {}", hex(k));
        }
    }
    let governance: Value = w.signer.view("get_governance").await?.json()?;
    assert_eq!((governance["state_version"].clone(), governance["pending_upgrade"].clone()), (json!(5), Value::Null));
    let ckd: CkdResponse = w.relayer.call(id, "derive_key").args_json(old.derive_args(PK1, PK2)).gas(api_gas("derive_key")).transact().await?.into_result()?.json()?;
    assert_eq!(ckd, old_ckd);
    let (_, fresh) = w.login(USER_SUB, 600_000, 3).await?;
    assert_eq!(fresh, old_ckd);
    expect_failure(w.execute(&v6).await, "No pending upgrade");
    // Proposed and run again as it stands: refused again, the same way, and nothing has moved (the refusal is safe
    // to repeat).
    let state_before = w.worker.view_state(id).await?;
    expect_failure(w.upgrade(&v6).await, "The provider name passkey is taken");
    assert_eq!(account_code_hash(&w.worker, id).await?, code_hash(&v5));
    assert_eq!(w.worker.view_state(id).await?, state_before);
    Ok(())
}
