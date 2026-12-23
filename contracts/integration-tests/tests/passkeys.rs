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
//! - the v5 → v7 upgrade of a deployment in use (sandbox-dev's case), with live sessions; the refusal when the name
//!   `passkey` is taken;
//! - removing a passkey (layout v7, D1013): a passkey wallet gets a backup through `link_identity` with the
//!   passkey's own ordinary proof, the passkey or the backup asks for the removal, either cancels, it takes force,
//!   the backup keeps the wallet on the same path, and sessions opened before it are refused; an unlink ends the
//!   sessions opened before it; the v5 → v6 → v7 upgrades in two steps (the code of `V6_COMMIT` in between);
//! - the backup chosen at sign-up (`signup_link`, D1030): active at once, opening the passkey's wallet, only in the
//!   sign-up itself (a token for another nonce or passkey, an unsigned backup, a replay and a second sign-up refused);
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
        assert!(events.iter().all(|e| e["version"] == "1.6.0"));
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

    // ---- a passkey proof where no proof is accepted, and a session's proof where an account's own proof is ----
    // From layout v7 (D1013) the acting sign-in of the three link methods may prove itself with an ordinary passkey
    // proof. This one was made for a session: its nonce is no link nonce, so it acts on nothing. As the NEW identity
    // of a link a passkey proof is refused as before.
    let (_, claims) = w.session(&env.scope_a, 3_600_000, 3, false).await?;
    let proof = passkey.proof(&claims);
    let (google, jwt) = env.new_session(APP_A, USER_SUB, &env.scope_a, 0, 3_600_000).await?;
    let salt: Vec<u8> = vec![7; 16];
    for (account_jwt, new_jwt, refusal) in [(&proof, &jwt, "Link nonce doesn't match"), (&jwt, &proof, "A passkey proof is not accepted here")] {
        let args = json!({"scope_id": env.scope_a, "account_jwt": account_jwt, "new_jwt": new_jwt, "epoch": 0, "salt": salt});
        expect_failure(tx(env.relayer.call(id, "link_identity").args_json(args).gas(GAS).transact().await), refusal);
    }
    // The passkey is in no account: there is no member for its session's proof to cancel or unlink.
    let member = hex(&identity_key(&env.scope_a, PASSKEY, &passkey.sub()));
    for method in ["cancel_link", "unlink_identity"] {
        let args = json!({"scope_id": env.scope_a, "jwt": proof, "member_key": member, "epoch": 0, "salt": salt});
        expect_failure(tx(env.relayer.call(id, method).args_json(args).gas(GAS).transact().await), "No such member");
    }
    assert_eq!(env.get_account(&env.scope_a, PASSKEY, &passkey.sub()).await?, Value::Null);
    let mut google = google;
    let mut args = google.linked_login_args(&jwt, PK1, PK2, &proof, Some(true));
    expect_failure(env.login(&env.relayer_fc, &args).await, "A passkey proof is not accepted here");
    // A passkey login carries a link only as the backup chosen at sign-up, and this passkey has its wallet already.
    let (mut session, claims) = w.session(&env.scope_a, 3_600_000, 3, false).await?;
    args = session.passkey_login_args(&passkey.proof(&claims), PK1, PK2);
    args["link_jwt"] = json!(jwt);
    expect_failure(env.login(&env.relayer_fc, &args).await, "A sign-up backup needs a new wallet");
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
async fn the_v5_to_v7_upgrade_keeps_every_byte_session_and_path_and_then_passkeys_can_be_switched_on() -> Result<()> {
    // Straight from v5 to today's build (layout v7), which is sandbox-dev's case: its v6 upgrade was never run. The
    // variable keeps its name from when today's build was v6. The v5 → v6 → v7 path in two upgrades is the next test.
    let v5 = v5_wasm()?;
    let v6 = deploy_wasm()?;
    println!("CODE v5 (V5_COMMIT) {} ({} B); v7 today's build {} ({} B), +{} B", code_hash(&v5), v5.len(), code_hash(&v6), v6.len(), v6.len() as i64 - v5.len() as i64);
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
    report_gas(&format!("execute_upgrade v5 → v7 ({} KB wasm, deploy + migrate)", v6.len() / 1024), &outcome, Gas::from_tgas(300));
    let events = hana_events(&outcome);
    outcome.into_result()?;
    assert_eq!(events_named(&events, "state_migrated"), vec![json!({"from_version": 5, "to_version": 7})]);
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
    // Then the v6 fields (23 bytes) and the v7 fields (19 bytes: two map prefixes, the removal wait, no change of it).
    assert_eq!(root_after.len(), root_before.len() - 48 + 23 + 19);
    assert_eq!(&root_after[root_after.len() - 42..], [&V6_ROOT_TAIL[..], &V7_ROOT_TAIL[..]].concat().as_slice());
    println!("STORAGE root STATE v5 {} B (with the proposal) → v7 {} B", root_before.len(), root_after.len());
    // Every view equal but state_version and the proposal the upgrade used up.
    let mut after = views(&w.signer, &w.scope, &sessions, &subs).await?;
    assert_eq!(after["governance"]["state_version"], json!(7));
    after["governance"]["state_version"] = json!(5);
    // And but the fields v7 added to the views: no removal anywhere, the removal wait at 7 days.
    take_v7_view_fields(&mut after);
    assert_ne!(before["governance"]["pending_upgrade"], Value::Null);
    before["governance"]["pending_upgrade"] = Value::Null;
    let before = views_rolled_to_hour_of(before, &after);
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
    assert_eq!(events_named(&events, "state_migrated"), vec![json!({"from_version": 7, "to_version": 7})]);
    assert_eq!(w.worker.view_state(id).await?, state_v6);

    // ---- the v5 code can't come back: its migrate reads the v5 layout, which the v6 state isn't ----
    expect_failure(w.upgrade(&v5).await, "Unexpected state version");
    assert_eq!(account_code_hash(&w.worker, id).await?, code_hash(&v6));
    assert_eq!(w.signer.view("get_governance").await?.json::<Value>()?["state_version"], json!(7));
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

// ===================================================================================================================
// Removing a passkey from its wallet (layout v7, D1013; docs/passkey-spec.md "Removing a passkey: the design of its
// own piece"), and giving a passkey wallet its backup (the link methods take the account's ordinary passkey proof)
// ===================================================================================================================

const REMOVED: &str = "This sign-in was removed from its wallet";
const SESSION_CUT: &str = "This session was opened before a sign-in was removed, sign in again";
const KEEP_ONE: &str = "A wallet must keep one sign-in";
const SALT: [u8; 16] = [9; 16];
/// Budgets for the signer's receipts of `retire_root` and `cancel_retire_root`, about a quarter above what was
/// measured on 2026-12-10 (near-sandbox 2.13.4): an ES256 passkey's proof 4.4 Tgas, a 2048-bit Google token 20.0 Tgas
/// (the same cost as a `cancel_link` with the same kind of proof: one proof checked, one small entry written).
const REMOVAL_PASSKEY_BUDGET: Gas = Gas::from_tgas(6);
const REMOVAL_TOKEN_BUDGET: Gas = Gas::from_tgas(25);

/// A refusal whose text is exactly `text`: the whole panic message (a refusal of the passkey verifier, made with
/// `panic_str`), or the whole message after the place in the source that an `assert!` of the contract puts first
/// (`panicked at src/links.rs:1:2:\n<text>`, as every link refusal reads).
fn refused(res: Result<ExecutionFinalResult>, text: &str) {
    let failure = expect_failure(res, text);
    let exact = failure.contains(&format!("Smart contract panicked: {text}\"")) || failure.contains(&format!(":\\n{text}\""));
    assert!(exact, "not exactly {text:?}: {failure}");
}

/// What the removal tests need of a deployment: the signer, a passkey client's scope, its clock, and the accounts
/// that call it (the relayer is a sponsor; `owner` owns the contract).
struct Removal<'a> {
    worker: &'a Worker<Sandbox>,
    signer: &'a Contract,
    mpc: &'a Contract,
    relayer: &'a Account,
    owner: &'a Account,
    issuer: &'a TestIssuer,
    scope: String,
}

impl<'a> Removal<'a> {
    fn of(w: &'a World) -> Removal<'a> {
        Removal { worker: &w.env.worker, signer: &w.env.signer, mpc: &w.env.mpc, relayer: &w.env.relayer, owner: &w.env.admin, issuer: &w.env.issuer, scope: w.env.scope_a.clone() }
    }

    fn id(&self) -> &AccountId {
        self.signer.id()
    }

    async fn now(&self) -> Result<u64> {
        now_ms(self.worker).await
    }

    fn root_ik(&self, passkey: &TestPasskey) -> [u8; 32] {
        identity_key(&self.scope, PASSKEY, &passkey.sub())
    }

    fn path(&self, passkey: &TestPasskey) -> String {
        format!("{}#{PASSKEY}#{}#0", self.scope, passkey.sub())
    }

    /// A proof of `passkey` for `aud` with these 32 nonce bytes, ending in ten minutes.
    async fn proof_with(&self, passkey: &TestPasskey, aud: &str, nonce: [u8; 32], registering: bool) -> Result<String> {
        Ok(passkey.proof(&Claims { registering, aud: aud.into(), expires_at_ms: self.now().await? + 600_000, nonce, rp_id: RP.into(), origin: ORIGIN.into(), auth_data_extra: 0, client_data_bytes: 0 }))
    }

    /// A proof of `passkey` for `aud` whose nonce is the hash of `preimage`.
    async fn proof_for(&self, passkey: &TestPasskey, aud: &str, preimage: &[u8], registering: bool) -> Result<String> {
        self.proof_with(passkey, aud, sha256(preimage).try_into().expect("32 bytes"), registering).await
    }

    /// An ordinary proof for this scope's passkey client.
    async fn proof(&self, passkey: &TestPasskey, preimage: &[u8]) -> Result<String> {
        self.proof_for(passkey, &passkey_aud(&self.scope), preimage, false).await
    }

    /// A Google token of `sub` in the scope's client whose nonce is the hash of `preimage`.
    async fn token(&self, sub: &str, preimage: &[u8]) -> Result<String> {
        Ok(self.issuer.jwt(APP_A, sub, Some(&nonce_of(preimage)), self.now().await?))
    }

    fn change(&self, action: &str, root: &[u8; 32], member: &[u8; 32], epoch: u64) -> Vec<u8> {
        link_change_preimage(self.id().as_str(), &self.scope, action, root, member, epoch, &SALT)
    }

    async fn call(&self, method: &str, args: Value) -> Result<ExecutionFinalResult> {
        tx(self.relayer.call(self.id(), method).args_json(args).gas(GAS).transact().await)
    }

    /// `retire_root` or `cancel_retire_root` with `jwt`.
    async fn removal(&self, method: &str, jwt: &str, epoch: u64) -> Result<ExecutionFinalResult> {
        self.call(method, json!({"scope_id": self.scope, "jwt": jwt, "epoch": epoch, "salt": SALT})).await
    }

    /// The root passkey's own proof of a removal action.
    async fn by_passkey(&self, passkey: &TestPasskey, action: &str, epoch: u64) -> Result<String> {
        let root = self.root_ik(passkey);
        self.proof(passkey, &self.change(action, &root, &root, epoch)).await
    }

    /// The Google backup's token for a removal action: the member field names the actor.
    async fn by_backup(&self, passkey: &TestPasskey, sub: &str, action: &str, epoch: u64) -> Result<String> {
        self.token(sub, &self.change(action, &self.root_ik(passkey), &identity_key(&self.scope, PROVIDER, sub), epoch)).await
    }

    async fn account(&self, passkey: &TestPasskey) -> Result<Value> {
        Ok(self.signer.view("get_account").args_json(json!({"scope_id": self.scope, "provider": PASSKEY, "sub": passkey.sub()})).await?.json()?)
    }

    async fn epoch(&self, passkey: &TestPasskey) -> Result<u64> {
        let view: Value = self.signer.view("get_identity").args_json(json!({"scope_id": self.scope, "provider": PASSKEY, "sub": passkey.sub()})).await?.json()?;
        view["account_epoch"].as_u64().context("account_epoch")
    }

    /// The owner sets the removal wait to the link wait, as on sandbox-dev (a decrease: it waits the governance delay).
    async fn short_removal_wait(&self) -> Result<()> {
        let outcome = self.owner.call(self.id(), "set_retire_delay_ms").args_json(json!({"retire_delay_ms": CHANGE_DELAY_MS})).gas(GAS).transact().await?;
        let events = hana_events(&outcome);
        outcome.into_result()?;
        let config: Value = self.signer.view("get_config").await?.json()?;
        let due = config["pending_retire_delay"]["effective_at_ms"].as_u64().context("a scheduled decrease")?;
        assert_eq!(events_named(&events, "delay_changed"), vec![json!({"which": "retire", "value_ms": CHANGE_DELAY_MS, "effective_at_ms": due})]);
        assert_eq!(config["retire_delay_ms"], json!(7 * DAY_MS));
        advance_to(self.worker, due).await?;
        let config: Value = self.signer.view("get_config").await?.json()?;
        assert_eq!((config["retire_delay_ms"].clone(), config["pending_retire_delay"].clone()), (json!(CHANGE_DELAY_MS), Value::Null));
        Ok(())
    }

    /// The passkey signs in (an ordinary proof, or a registering one the first time) and derives. Three uses: what a
    /// session through Passport Home may have at most.
    async fn passkey_login(&self, passkey: &TestPasskey, aud: &str, registering: bool, ttl_ms: u64) -> Result<(TestSession, ExecutionFinalResult)> {
        let mut session = TestSession::new(&self.scope, self.now().await? + ttl_ms, 0, 3);
        let proof = self.proof_with(passkey, aud, session.nonce_bytes(self.id()), registering).await?;
        let outcome = tx(self.relayer.call(self.id(), "create_session_and_derive").args_json(session.passkey_login_args(&proof, PK1, PK2)).gas(api_gas("create_session_and_derive")).transact().await)?;
        Ok((session, outcome))
    }

    /// The Google identity `sub` signs in and derives.
    async fn google_login(&self, sub: &str) -> Result<(TestSession, ExecutionFinalResult)> {
        let now = self.now().await?;
        let mut session = TestSession::new(&self.scope, now + 3_600_000, 0, 5);
        let jwt = self.issuer.jwt(APP_A, sub, Some(&session.nonce(self.id())), now);
        let outcome = tx(self.relayer.call(self.id(), "create_session_and_derive").args_json(session.login_args(&jwt, PK1, PK2)).gas(api_gas("create_session_and_derive")).transact().await)?;
        Ok((session, outcome))
    }

    async fn derive(&self, session: &mut TestSession) -> Result<ExecutionFinalResult> {
        tx(self.relayer.call(self.id(), "derive_key").args_json(session.derive_args(PK1, PK2)).gas(api_gas("derive_key")).transact().await)
    }

    async fn expected_ckd(&self, path: &str) -> Result<CkdResponse> {
        let request = json!({"derivation_path": path, "app_public_key": {"AppPublicKeyPV": {"pk1": PK1, "pk2": PK2}}, "domain_id": CKD_DOMAIN_ID});
        Ok(self.mpc.view("expected_response").args_json(json!({"request": request})).await?.json()?)
    }

    /// The root passkey adds the Google identity `sub` as a backup (`link_identity`: the account's proof is the
    /// passkey's ordinary proof, the new identity's a token). Returns when the backup becomes active.
    async fn add_backup(&self, passkey: &TestPasskey, sub: &str, epoch: u64) -> Result<u64> {
        let (root, new) = (self.root_ik(passkey), identity_key(&self.scope, PROVIDER, sub));
        let account = self.proof(passkey, &link_account_preimage(self.id().as_str(), &self.scope, &root, &new, epoch, &SALT)).await?;
        let new_jwt = self.token(sub, &link_new_preimage(self.id().as_str(), &self.scope, &root, PROVIDER, epoch, &SALT)).await?;
        let outcome = self.call("link_identity", json!({"scope_id": self.scope, "account_jwt": account, "new_jwt": new_jwt, "epoch": epoch, "salt": SALT})).await?;
        report_gas("link_identity, the account's proof an ES256 passkey's, the new identity a Google token", &outcome, GAS);
        Ok(outcome.into_result()?.json()?)
    }
}

#[tokio::test]
async fn a_passkey_wallet_gets_a_backup_the_passkey_is_removed_and_the_backup_keeps_the_wallet() -> Result<()> {
    let w = World::setup().await?;
    let r = Removal::of(&w);
    let id = r.id();
    r.short_removal_wait().await?;
    let passkey = TestPasskey::es256();
    let (root, backup_sub) = (r.root_ik(&passkey), "backup-sub-1");
    let backup = identity_key(&r.scope, PROVIDER, backup_sub);
    let path = r.path(&passkey);
    let expected = r.expected_ckd(&path).await?;

    // The passkey opens its wallet. With no backup it can't be removed: it is the wallet's only sign-in.
    let (mut first, outcome) = r.passkey_login(&passkey, &w.aud, true, 3_600_000).await?;
    assert_eq!(outcome.into_result()?.json::<CkdResponse>()?, expected);
    refused(r.removal("retire_root", &r.by_passkey(&passkey, "retire-root", 0).await?, 0).await, KEEP_ONE);

    // It adds a Google backup. A registering proof and a proof made for Passport Home are refused as the account's
    // proof; so is a passkey as the new identity.
    let account_preimage = link_account_preimage(id.as_str(), &r.scope, &root, &backup, 0, &SALT);
    let new_jwt = r.token(backup_sub, &link_new_preimage(id.as_str(), &r.scope, &root, PROVIDER, 0, &SALT)).await?;
    let link = |account: String, new: String| r.call("link_identity", json!({"scope_id": r.scope, "account_jwt": account, "new_jwt": new, "epoch": 0, "salt": SALT}));
    refused(link(r.proof_for(&passkey, &w.aud, &account_preimage, true).await?, new_jwt.clone()).await, "A registering proof is not accepted here");
    refused(link(r.proof_for(&passkey, HOME, &account_preimage, false).await?, new_jwt.clone()).await, "Token is for an unregistered app");
    refused(link(r.proof(&passkey, &account_preimage).await?, r.proof(&passkey, &account_preimage).await?).await, "A passkey proof is not accepted here");
    assert_eq!(r.account(&passkey).await?, Value::Null, "the refused calls left nothing");
    let active_at = r.add_backup(&passkey, backup_sub, 0).await?;
    let account = r.account(&passkey).await?;
    assert_eq!((account["root"].clone(), account["epoch"].clone(), account["retirement"].clone()), (json!({"provider": PASSKEY, "sub": passkey.sub()}), json!(1), Value::Null));
    assert_eq!(account["members"][0]["key"], json!(hex(&backup)));
    // Still waiting: the backup opens nothing, and does not count as a backup yet.
    refused(r.google_login(backup_sub).await.map(|(_, o)| o), "Sign-in method link is pending");
    refused(r.removal("retire_root", &r.by_passkey(&passkey, "retire-root", 1).await?, 1).await, KEEP_ONE);
    advance_to(r.worker, active_at).await?;
    let (mut backup_session, outcome) = r.google_login(backup_sub).await?;
    assert_eq!(outcome.into_result()?.json::<CkdResponse>()?, expected, "the backup opens the passkey's wallet");
    assert_eq!(w.env.mpc_calls().await?.last().context("an MPC call")?.derivation_path, path);

    // ---- the passkey asks for its own removal ----
    // Refused: a registering proof, a proof for Home, the cancel action's bytes, a stale epoch.
    let own = r.change("retire-root", &root, &root, 1);
    refused(r.removal("retire_root", &r.proof_for(&passkey, &w.aud, &own, true).await?, 1).await, "A registering proof is not accepted here");
    refused(r.removal("retire_root", &r.proof_for(&passkey, HOME, &own, false).await?, 1).await, "Token is for an unregistered app");
    refused(r.removal("retire_root", &r.by_passkey(&passkey, "cancel-retire-root", 1).await?, 1).await, "Link nonce doesn't match");
    refused(r.removal("retire_root", &r.by_passkey(&passkey, "retire-root", 0).await?, 0).await, "Wrong epoch");
    refused(r.removal("cancel_retire_root", &r.by_passkey(&passkey, "cancel-retire-root", 1).await?, 1).await, "No removal is waiting");
    let (entries_before, usage_before) = (r.worker.view_state(id).await?.len(), r.signer.as_account().view_account().await?.storage_usage);
    let outcome = r.removal("retire_root", &r.by_passkey(&passkey, "retire-root", 1).await?, 1).await?;
    report_gas("retire_root, an ES256 passkey's own proof", &outcome, GAS);
    let used = signer_receipts_gas(&outcome, id);
    println!("GAS   of which the signer's receipts: {:.2} Tgas", used.as_gas() as f64 / 1e12);
    assert!(used <= REMOVAL_PASSKEY_BUDGET, "retire_root by a passkey used {used:?}");
    let events = hana_events(&outcome);
    let due: u64 = outcome.into_result()?.json()?;
    assert_eq!(events_named(&events, "root_retiring"), vec![json!({"scope_id": r.scope, "root": hex(&root), "by": hex(&root), "effective_at_ms": due})]);
    assert!(events.iter().all(|e| e["version"] == "1.6.0"));
    let (entries_after, usage_after) = (r.worker.view_state(id).await?.len(), r.signer.as_account().view_account().await?.storage_usage);
    assert_eq!(entries_after, entries_before + 1);
    println!("STORAGE a removal: one entry, {} B of account storage", usage_after - usage_before);
    assert_eq!(usage_after - usage_before, 40 + 33 + 56);
    let retirement = r.account(&passkey).await?["retirement"].clone();
    assert_eq!(retirement["requested_by"], json!(hex(&root)));
    assert_eq!((retirement["effective_at_ms"].clone(), retirement["in_force"].clone(), retirement["in_force_at_ms"].clone(), retirement["recorded"].clone()), (json!(due), json!(false), Value::Null, json!(false)));
    assert_eq!(due - retirement["requested_at_ms"].as_u64().context("requested_at_ms")?, CHANGE_DELAY_MS);
    assert_eq!(r.epoch(&passkey).await?, 2);
    // The proof worked once; a second ask is refused; while it waits the passkey still signs in.
    refused(r.removal("retire_root", &r.by_passkey(&passkey, "retire-root", 2).await?, 2).await, "A removal is already waiting");
    let (mut waiting_session, outcome) = r.passkey_login(&passkey, &w.aud, false, 3_600_000).await?;
    assert_eq!(outcome.into_result()?.json::<CkdResponse>()?, expected);

    // ---- it takes force ----
    advance_to(r.worker, due).await?;
    let retirement = r.account(&passkey).await?["retirement"].clone();
    assert_eq!((retirement["in_force"].clone(), retirement["in_force_at_ms"].clone(), retirement["recorded"].clone()), (json!(true), json!(due), json!(false)));
    // The passkey opens nothing: through the app, through Passport Home. A refused call records nothing.
    refused(r.passkey_login(&passkey, &w.aud, false, 3_600_000).await.map(|(_, o)| o), REMOVED);
    refused(r.passkey_login(&passkey, HOME, false, 600_000).await.map(|(_, o)| o), REMOVED);
    assert_eq!(r.account(&passkey).await?["retirement"]["recorded"], json!(false));
    // Sessions opened before it took force are refused, the passkey's and the backup's alike.
    refused(r.derive(&mut first).await, SESSION_CUT);
    refused(r.derive(&mut waiting_session).await, SESSION_CUT);
    refused(r.derive(&mut backup_session).await, SESSION_CUT);
    // It can be neither cancelled nor asked again, by either sign-in.
    refused(r.removal("cancel_retire_root", &r.by_passkey(&passkey, "cancel-retire-root", 2).await?, 2).await, REMOVED);
    refused(r.removal("cancel_retire_root", &r.by_backup(&passkey, backup_sub, "cancel-retire-root", 2).await?, 2).await, REMOVED);
    // The backup signs in again: the same wallet, the same key from the MPC, and its call records the removal.
    let calls_before = w.env.mpc_calls().await?.len();
    let (mut fresh, outcome) = r.google_login(backup_sub).await?;
    let events = hana_events(&outcome);
    assert_eq!(outcome.into_result()?.json::<CkdResponse>()?, expected);
    assert_eq!(events_named(&events, "root_retired"), vec![json!({"scope_id": r.scope, "root": hex(&root), "in_force_at_ms": due})]);
    let calls = w.env.mpc_calls().await?;
    assert_eq!((calls.len(), calls.last().context("an MPC call")?.derivation_path.clone()), (calls_before + 1, path.clone()));
    let retirement = r.account(&passkey).await?["retirement"].clone();
    assert_eq!((retirement["in_force"].clone(), retirement["in_force_at_ms"].clone(), retirement["recorded"].clone()), (json!(true), json!(due), json!(true)));
    assert_eq!(r.derive(&mut fresh).await?.into_result()?.json::<CkdResponse>()?, expected);
    // The last sign-in can't leave; the removed passkey acts on nothing; its record is still there.
    let unlink = |jwt: String| r.call("unlink_identity", json!({"scope_id": r.scope, "jwt": jwt, "member_key": hex(&backup), "epoch": 2, "salt": SALT}));
    refused(unlink(r.token(backup_sub, &r.change("unlink", &root, &backup, 2)).await?).await, KEEP_ONE);
    refused(unlink(r.proof(&passkey, &r.change("unlink", &root, &backup, 2)).await?).await, REMOVED);
    assert_ne!(w.record(&passkey).await?, Value::Null);
    assert_eq!(r.epoch(&passkey).await?, 2, "taking force moved no epoch");
    Ok(())
}

#[tokio::test]
async fn a_backup_asks_the_passkey_cancels_and_an_unlink_ends_the_sessions_opened_before_it() -> Result<()> {
    let w = World::setup().await?;
    let r = Removal::of(&w);
    let id = r.id();
    r.short_removal_wait().await?;
    let passkey = TestPasskey::es256();
    let (root, backup_sub) = (r.root_ik(&passkey), "backup-sub-2");
    let backup = identity_key(&r.scope, PROVIDER, backup_sub);
    let expected = r.expected_ckd(&r.path(&passkey)).await?;
    r.passkey_login(&passkey, &w.aud, true, 3_600_000).await?.1.into_result()?;
    let active_at = r.add_backup(&passkey, backup_sub, 0).await?;
    advance_to(r.worker, active_at).await?;

    // The backup asks (a token: the member field names the backup). The passkey's bytes under the backup's name, and
    // a token of somebody outside the account, are refused.
    refused(r.removal("retire_root", &r.token(backup_sub, &r.change("retire-root", &root, &root, 1)).await?, 1).await, "Link nonce doesn't match");
    refused(r.removal("retire_root", &r.by_backup(&passkey, "a-stranger", "retire-root", 1).await?, 1).await, "Link nonce doesn't match");
    let outcome = r.removal("retire_root", &r.by_backup(&passkey, backup_sub, "retire-root", 1).await?, 1).await?;
    report_gas("retire_root, a backup's Google token (2048 bits)", &outcome, GAS);
    let used = signer_receipts_gas(&outcome, id);
    println!("GAS   of which the signer's receipts: {:.2} Tgas", used.as_gas() as f64 / 1e12);
    assert!(used <= REMOVAL_TOKEN_BUDGET, "retire_root by a token used {used:?}");
    let events = hana_events(&outcome);
    let due: u64 = outcome.into_result()?.json()?;
    assert_eq!(events_named(&events, "root_retiring"), vec![json!({"scope_id": r.scope, "root": hex(&root), "by": hex(&backup), "effective_at_ms": due})]);
    // Paused: nobody cancels. Unpaused: the removal waits at least one link wait more (the unlock floor).
    w.env.admin.call(id, "pause").gas(GAS).transact().await?.into_result()?;
    refused(r.removal("cancel_retire_root", &r.by_passkey(&passkey, "cancel-retire-root", 2).await?, 2).await, "Paused");
    w.env.admin.call(id, "unpause").gas(GAS).transact().await?.into_result()?;
    let floor = w.env.get_config().await?["changes_unlock_floor_ms"].as_u64().context("the floor")?;
    assert!(floor > due);
    assert_eq!(r.account(&passkey).await?["retirement"]["effective_at_ms"], json!(floor));
    // The passkey cancels (its own ordinary proof).
    let outcome = r.removal("cancel_retire_root", &r.by_passkey(&passkey, "cancel-retire-root", 2).await?, 2).await?;
    report_gas("cancel_retire_root, an ES256 passkey's own proof", &outcome, GAS);
    assert!(signer_receipts_gas(&outcome, id) <= REMOVAL_PASSKEY_BUDGET);
    let events = hana_events(&outcome);
    outcome.into_result()?;
    assert_eq!(events_named(&events, "root_retire_cancelled"), vec![json!({"scope_id": r.scope, "root": hex(&root), "by": hex(&root)})]);
    assert_eq!((r.account(&passkey).await?["retirement"].clone(), r.epoch(&passkey).await?), (Value::Null, 3));
    // Nothing took force: after the time the cancelled removal named, the passkey signs in.
    advance_to(r.worker, floor).await?;
    let (mut before_unlink, outcome) = r.passkey_login(&passkey, &w.aud, false, 3_600_000).await?;
    assert_eq!(outcome.into_result()?.json::<CkdResponse>()?, expected);
    let (mut backup_session, outcome) = r.google_login(backup_sub).await?;
    assert_eq!(outcome.into_result()?.json::<CkdResponse>()?, expected);

    // The passkey unlinks the backup (its ordinary proof as the actor's). Every session on the wallet's path opened
    // before that is refused, the passkey's own too; a new one works; the backup is on its own path again.
    let unlink = r.proof(&passkey, &r.change("unlink", &root, &backup, 3)).await?;
    let outcome = r.call("unlink_identity", json!({"scope_id": r.scope, "jwt": unlink, "member_key": hex(&backup), "epoch": 3, "salt": SALT})).await?;
    report_gas("unlink_identity, the root an ES256 passkey", &outcome, GAS);
    outcome.into_result()?;
    refused(r.derive(&mut backup_session).await, SESSION_CUT);
    refused(r.derive(&mut before_unlink).await, SESSION_CUT);
    let (mut after_unlink, outcome) = r.passkey_login(&passkey, &w.aud, false, 3_600_000).await?;
    assert_eq!(outcome.into_result()?.json::<CkdResponse>()?, expected);
    assert_eq!(r.derive(&mut after_unlink).await?.into_result()?.json::<CkdResponse>()?, expected);
    let (_, outcome) = r.google_login(backup_sub).await?;
    assert_eq!(outcome.into_result()?.json::<CkdResponse>()?, r.expected_ckd(&format!("{}#{PROVIDER}#{backup_sub}#0", r.scope)).await?);
    Ok(())
}

#[tokio::test]
async fn the_v5_to_v6_to_v7_upgrades_keep_every_byte_session_and_path_and_then_a_passkey_can_be_removed() -> Result<()> {
    let (v5, v6, v7) = (v5_wasm()?, v6_wasm()?, deploy_wasm()?);
    println!("CODE v6 (V6_COMMIT) {} ({} B); v7 today's build {} ({} B), +{} B", code_hash(&v6), v6.len(), code_hash(&v7), v7.len(), v7.len() as i64 - v6.len() as i64);
    println!("SIZE hana-signer wasm v7 (as deployed, --no-abi): {} B = {:.1} KB, {:.1}% of the 4 MiB limit", v7.len(), v7.len() as f64 / 1024.0, 100.0 * v7.len() as f64 / MAX_CONTRACT_BYTES as f64);
    assert!(v7.len() <= SIZE_BUDGET_BYTES);
    let w = V5World::setup(&v5).await?;
    let id = w.id();
    // A wallet opened by v5 code.
    let (mut oldest, old_ckd) = w.login(USER_SUB, 23 * 3_600_000, 5).await?;

    // ---- v5 → v6, by the code of V6_COMMIT; then passkeys are switched on and used, on v6 code ----
    let outcome = w.upgrade(&v6).await?;
    let events = hana_events(&outcome);
    outcome.into_result()?;
    assert_eq!(events_named(&events, "state_migrated"), vec![json!({"from_version": 5, "to_version": 6})]);
    w.admin.call(id, "set_passkey_origins").args_json(json!({"pairs": [[RP, ORIGIN]], "expected": []})).gas(GAS).transact().await?.into_result()?;
    let due = w.signer.view("get_passkey_config").await?.json::<Value>()?["pending_origins"][0]["effective_at_ms"].as_u64().context("waiting")?;
    advance_to(&w.worker, due).await?;
    let aud = passkey_aud(&w.scope);
    let add = json!({"AddClient": {"provider": PASSKEY, "aud": aud}});
    let change: u64 = w.admin.call(id, "propose_change").args_json(json!({"scope_id": w.scope, "auth": "Near", "change": add, "client_proof": null})).deposit(NearToken::from_millinear(100)).gas(GAS).transact().await?.into_result()?.json()?;
    w.admin.call(id, "set_exit_clients").args_json(json!({"clients": [[PASSKEY, HOME]]})).gas(GAS).transact().await?.into_result()?;
    let exit_due = w.signer.view("get_config").await?.json::<Value>()?["pending_exit_clients"][0]["effective_at_ms"].as_u64().context("a waiting exit client")?;
    advance_to(&w.worker, exit_due).await?;
    w.outsider.call(id, "execute_change").args_json(json!({"scope_id": w.scope, "change_id": change})).gas(GAS).transact().await?.into_result()?;
    let r = Removal { worker: &w.worker, signer: &w.signer, mpc: &w.mpc, relayer: &w.relayer, owner: &w.admin, issuer: &w.issuer, scope: w.scope.clone() };
    let passkey = TestPasskey::es256();
    let (root, path) = (r.root_ik(&passkey), r.path(&passkey));
    let expected = r.expected_ckd(&path).await?;
    let (mut passkey_session, outcome) = r.passkey_login(&passkey, &aud, true, 3_600_000).await?;
    assert_eq!(outcome.into_result()?.json::<CkdResponse>()?, expected);
    // The v6 code has no removal: the methods are not there, and a passkey proof is refused by every link method.
    let text = expect_failure(r.removal("retire_root", &r.by_passkey(&passkey, "retire-root", 0).await?, 0).await, "");
    assert!(text.contains("MethodNotFound"), "{text}");
    let backup_sub = "backup-sub-3";
    let backup = identity_key(&r.scope, PROVIDER, backup_sub);
    let account = r.proof(&passkey, &link_account_preimage(id.as_str(), &r.scope, &root, &backup, 0, &SALT)).await?;
    let new_jwt = r.token(backup_sub, &link_new_preimage(id.as_str(), &r.scope, &root, PROVIDER, 0, &SALT)).await?;
    refused(r.call("link_identity", json!({"scope_id": r.scope, "account_jwt": account, "new_jwt": new_jwt, "epoch": 0, "salt": SALT})).await, "A passkey proof is not accepted here");

    // ---- v6 → v7 ----
    w.propose(&v7).await?;
    let sessions = [&oldest, &passkey_session];
    let subs = [USER_SUB, backup_sub];
    let mut before = views(&w.signer, &w.scope, &sessions, &subs).await?;
    let passkey_views = |signer: &Contract| {
        let (signer, scope, sub, cred) = (signer.clone(), w.scope.clone(), passkey.sub(), passkey.cred_hex());
        async move {
            Ok::<Value, anyhow::Error>(json!({
                "passkey_config": signer.view("get_passkey_config").await?.json::<Value>()?,
                "record": signer.view("get_passkey").args_json(json!({"cred": cred, "key_id": sub})).await?.json::<Value>()?,
                "identity": signer.view("get_identity").args_json(json!({"scope_id": scope, "provider": PASSKEY, "sub": sub})).await?.json::<Value>()?,
            }))
        }
    };
    let passkey_before = passkey_views(&w.signer).await?;
    let state_before = w.worker.view_state(id).await?;
    let outcome = w.execute(&v7).await?;
    report_gas(&format!("execute_upgrade v6 → v7 ({} KB wasm, deploy + migrate)", v7.len() / 1024), &outcome, Gas::from_tgas(300));
    let events = hana_events(&outcome);
    outcome.into_result()?;
    assert_eq!(events_named(&events, "state_migrated"), vec![json!({"from_version": 6, "to_version": 7})]);
    assert_eq!(account_code_hash(&w.worker, id).await?, code_hash(&v7));
    // Every storage entry but the root struct, byte for byte; the root struct gains the v7 fields (19 bytes) and its
    // version, and loses the executed proposal (48 bytes).
    let state_after = w.worker.view_state(id).await?;
    assert_eq!(state_after.len(), state_before.len(), "no storage entry added or removed");
    for (k, v) in &state_before {
        if k.as_slice() != b"STATE" {
            assert_eq!(state_after.get(k), Some(v), "entry {}", hex(k));
        }
    }
    let (root_before, root_after) = (&state_before[b"STATE".as_slice()], &state_after[b"STATE".as_slice()]);
    assert_eq!(root_after.len(), root_before.len() - 48 + 19);
    assert_eq!(&root_after[root_after.len() - 19..], &V7_ROOT_TAIL);
    println!("STORAGE root STATE v6 {} B (with the proposal) → v7 {} B", root_before.len(), root_after.len());
    // Every view equal but state_version, the used-up proposal and the fields v7 added (no removal, 7 days).
    let mut after = views(&w.signer, &w.scope, &sessions, &subs).await?;
    assert_eq!(after["governance"]["state_version"], json!(7));
    after["governance"]["state_version"] = json!(6);
    take_v7_view_fields(&mut after);
    before["governance"]["pending_upgrade"] = Value::Null;
    let before = views_rolled_to_hour_of(before, &after);
    assert_eq!(after, before);
    let mut passkey_after = passkey_views(&w.signer).await?;
    take_v7_view_fields(&mut passkey_after);
    assert_eq!(passkey_after, passkey_before);

    // ---- the sessions opened before both upgrades and between them derive on their paths ----
    assert_eq!(r.derive(&mut oldest).await?.into_result()?.json::<CkdResponse>()?, old_ckd);
    assert_eq!(r.derive(&mut passkey_session).await?.into_result()?.json::<CkdResponse>()?, expected);
    let (_, again) = w.login(USER_SUB, 600_000, 3).await?;
    assert_eq!(again, old_ckd);

    // ---- on the upgraded deployment: a backup, a removal, and the wallet stays where it was ----
    r.short_removal_wait().await?;
    let active_at = r.add_backup(&passkey, backup_sub, 0).await?;
    advance_to(&w.worker, active_at).await?;
    let outcome = r.removal("retire_root", &r.by_passkey(&passkey, "retire-root", 1).await?, 1).await?;
    let due: u64 = outcome.into_result()?.json()?;
    advance_to(&w.worker, due).await?;
    refused(r.passkey_login(&passkey, &aud, false, 3_600_000).await.map(|(_, o)| o), REMOVED);
    refused(r.derive(&mut passkey_session).await, SESSION_CUT);
    let (_, outcome) = r.google_login(backup_sub).await?;
    assert_eq!(outcome.into_result()?.json::<CkdResponse>()?, expected, "the backup opens the passkey's wallet: the same path, the same key");
    // The Google wallet opened by v5 code is where it was, and its old session still derives: no removal touched it.
    assert_eq!(r.derive(&mut oldest).await?.into_result()?.json::<CkdResponse>()?, old_ckd);

    // ---- the v6 code can't come back: its migrate reads the v6 layout, which the v7 state isn't ----
    expect_failure(w.upgrade(&v6).await, "Unexpected state version");
    assert_eq!(account_code_hash(&w.worker, id).await?, code_hash(&v7));
    assert_eq!(w.signer.view("get_governance").await?.json::<Value>()?["state_version"], json!(7));
    Ok(())
}

// ===================================================================================================================
// The backup chosen at sign-up (`signup_link`; docs/passkey-spec.md "A backup chosen at sign-up", D966 decision 6)
// ===================================================================================================================

/// Budgets for a passkey sign-up that carries a Google backup (2048-bit test issuer key): the signer's own receipts,
/// about a quarter above what was measured on 2026-12-11 (near-sandbox 2.13.4).
const SIGNUP_BACKUP_ES256_BUDGET: Gas = Gas::from_tgas(34);
const SIGNUP_BACKUP_RS256_BUDGET: Gas = Gas::from_tgas(50);

#[tokio::test]
async fn a_backup_chosen_at_sign_up_works_at_once_and_only_in_the_sign_up() -> Result<()> {
    let w = World::setup().await?;
    let r = Removal::of(&w);
    let id = r.id();
    let attached = api_gas("create_session_and_derive");
    let signup = |args: Value| async move { tx(r.relayer.call(id, "create_session_and_derive").args_json(args).gas(attached).transact().await) };
    for (name, passkey, budget) in [("ES256", TestPasskey::es256(), SIGNUP_BACKUP_ES256_BUDGET), ("RS256", TestPasskey::rs256()?, SIGNUP_BACKUP_RS256_BUDGET)] {
        let backup_sub = format!("signup-backup-{name}");
        let (root, backup) = (r.root_ik(&passkey), identity_key(&r.scope, PROVIDER, &backup_sub));
        let path = r.path(&passkey);
        let expected = r.expected_ckd(&path).await?;
        let mut session = TestSession::new(&r.scope, r.now().await? + 3_600_000, 0, 5);
        let proof = r.proof_with(&passkey, &w.aud, session.nonce_bytes(id), true).await?;
        let backup_preimage = signup_backup_preimage(id.as_str(), &r.scope, &session.preimage_hash(id), &root);

        // A token for this session's sign-in nonce is not a backup token; a backup token named for another passkey
        // neither. The refused calls leave nothing: no record, no account.
        let sign_in_token = r.issuer.jwt(APP_A, &backup_sub, Some(&session.nonce(id)), r.now().await?);
        refused(signup(session.passkey_signup_args(&proof, &sign_in_token, PK1, PK2)).await, "Link token nonce doesn't match");
        let elsewhere = r.token(&backup_sub, &signup_backup_preimage(id.as_str(), &r.scope, &session.preimage_hash(id), &[7; 32])).await?;
        refused(signup(session.passkey_signup_args(&proof, &elsewhere, PK1, PK2)).await, "Link token nonce doesn't match");
        assert_eq!((w.record(&passkey).await?, r.account(&passkey).await?), (Value::Null, Value::Null));
        // The backup's token, without it in the session key's signature: refused.
        let link = r.token(&backup_sub, &backup_preimage).await?;
        let mut unsigned = session.passkey_login_args(&proof, PK1, PK2);
        unsigned["link_jwt"] = json!(link);
        refused(signup(unsigned).await, "Invalid session signature");

        // The sign-up with its backup, as the API relays it.
        let outcome = signup(session.passkey_signup_args(&proof, &link, PK1, PK2)).await?;
        report_gas(&format!("create_session_and_derive, a passkey sign-up ({name}, registering) with a Google backup"), &outcome, attached);
        let burnt = signer_receipts_gas(&outcome, id);
        println!("GAS   of which the signer's receipts: {:.2} Tgas", burnt.as_gas() as f64 / 1e12);
        assert!(burnt <= budget, "{name} sign-up with a backup: the signer burnt {} Tgas", burnt.as_tgas());
        let events = hana_events(&outcome);
        assert_eq!(outcome.into_result()?.json::<CkdResponse>()?, expected, "the passkey's own wallet");
        let linked = events_named(&events, "identity_linked");
        assert_eq!(linked.len(), 1);
        assert_eq!((linked[0]["root"].clone(), linked[0]["member"].clone(), linked[0]["provider"].clone(), linked[0]["auto"].clone()), (json!(hex(&root)), json!(hex(&backup)), json!(PROVIDER), json!(false)));
        assert!(events.iter().all(|e| e["version"] == "1.6.0"));
        let account = r.account(&passkey).await?;
        assert_eq!((account["root"].clone(), account["epoch"].clone()), (json!({"provider": PASSKEY, "sub": passkey.sub()}), json!(1)));
        assert_eq!((account["members"][0]["key"].clone(), account["members"][0]["active"].clone(), account["members"][0]["auto"].clone()), (json!(hex(&backup)), json!(true), json!(false)));
        assert_ne!(w.record(&passkey).await?, Value::Null);

        // The backup opens the same wallet at once: no wait.
        let (_, outcome) = r.google_login(&backup_sub).await?;
        assert_eq!(outcome.into_result()?.json::<CkdResponse>()?, expected, "the backup opens the passkey's wallet");
        assert_eq!(w.env.mpc_calls().await?.last().context("an MPC call")?.derivation_path, path);

        // The same sign-up again; a fresh sign-up of this passkey with another backup: its wallet exists now, so a
        // second backup can only come through link_identity, with the link wait.
        refused(signup(session.passkey_signup_args(&proof, &link, PK1, PK2)).await, "Session key already in use");
        let mut again = TestSession::new(&r.scope, r.now().await? + 3_600_000, 0, 5);
        let proof = r.proof_with(&passkey, &w.aud, again.nonce_bytes(id), false).await?;
        let other = r.token(&format!("other-{name}"), &signup_backup_preimage(id.as_str(), &r.scope, &again.preimage_hash(id), &root)).await?;
        refused(signup(again.passkey_signup_args(&proof, &other, PK1, PK2)).await, "A sign-up backup needs a new wallet");
        assert_eq!(r.account(&passkey).await?["members"].as_array().map(Vec::len), Some(1));
    }
    Ok(())
}
