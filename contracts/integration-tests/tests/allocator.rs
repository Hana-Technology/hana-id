//! Sandbox tests of the allocator change (D1150): hana-signer's v7 source at `V7_COMMIT`, built on near-sdk's default
//! allocator (wee_alloc, unmaintained: RUSTSEC-2022-0054), against today's build on Rust's standard allocator
//! (`default-features = false` on near-sdk). Only the allocator differs, so nothing a user or the owner sees may change.
//!
//!   cd contracts/integration-tests && cargo test --test allocator -- --nocapture
//!
//! - gas: the same calls on two deployments that differ only in code (a Google, an email and a passkey sign-in, first
//!   and later; a bare session and its derive; a revoke; owner changes; an upgrade), printed as `GAS` lines, today's
//!   build at most 5% over the old one in each;
//! - size: today's wasm fits one `execute_upgrade` transaction (`scripts/lib/contract-upgrade.ts` `sizeProblem`) and
//!   NEAR's 4 MiB contract limit, printed as a `SIZE` line;
//! - the upgrade: the old build → today's through the timelock, as on sandbox-dev, with every storage byte, view,
//!   session and path unchanged; then the rollback, again with no byte changed.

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
const PK1: &str = REAL_PK1;
const PK2: &str = REAL_PK2;
/// NEAR's largest transaction and the room the rest of `execute_upgrade` needs (scripts/lib/contract-upgrade.ts).
const MAX_TRANSACTION_BYTES: usize = 1_572_864;
const TRANSACTION_OVERHEAD_BYTES: usize = 10_000;
/// NEAR's largest contract (max_contract_size).
const MAX_CONTRACT_BYTES: usize = 4 * 1024 * 1024;
/// The most today's build may burn against the old build's in any one call (the Tech Lead's bound for D1150).
const GAS_RISE_LIMIT: f64 = 1.05;

/// `wasm` plus a custom section (ignored by the runtime): the same contract under another code hash.
fn with_custom_section(wasm: &[u8], name: &str, data: &[u8]) -> Vec<u8> {
    fn leb128(mut n: usize, out: &mut Vec<u8>) {
        loop {
            let byte = (n & 0x7f) as u8;
            n >>= 7;
            if n == 0 {
                out.push(byte);
                break;
            }
            out.push(byte | 0x80);
        }
    }
    let mut payload = Vec::new();
    leb128(name.len(), &mut payload);
    payload.extend_from_slice(name.as_bytes());
    payload.extend_from_slice(data);
    let mut out = wasm.to_vec();
    out.push(0);
    leb128(payload.len(), &mut out);
    out.extend(payload);
    out
}

fn events_named(events: &[Value], name: &str) -> Vec<Value> {
    events.iter().filter(|e| e["event"] == name).map(|e| e["data"][0].clone()).collect()
}

async fn sub(root: &Account, name: &str, near: u128) -> Result<Account> {
    Ok(root.create_subaccount(name).initial_balance(NearToken::from_near(near)).transact().await?.into_result()?)
}

/// One sandbox with the accounts, the mock MPC and the token issuers that every deployment below shares.
struct World {
    worker: Worker<Sandbox>,
    root: Account,
    admin: Account,
    relayer: Account,
    watchdog: Account,
    outsider: Account,
    mpc: Contract,
    google: TestIssuer,
    email: TestIssuer,
}

/// A hana-signer deployment as an env runs one: Google, email (self-issued) and passkeys in force, one scope `s1`
/// with a client of each. The owner is the world's `admin`.
struct Deployment {
    signer: Contract,
    scope: String,
}

impl World {
    async fn new() -> Result<World> {
        let (_, mpc_wasm) = wasms()?;
        let worker = near_workspaces::sandbox().await?;
        let root = worker.root_account()?;
        let admin = sub(&root, "admin", 50).await?;
        let relayer = sub(&root, "relayer", 30).await?;
        let watchdog = sub(&root, "watchdog", 20).await?;
        let outsider = sub(&root, "outsider", 30).await?;
        let mpc = sub(&root, "mpc", 20).await?.deploy(&mpc_wasm).await?.into_result()?;
        mpc.call("new").transact().await?.into_result()?;
        let google = TestIssuer::generate()?;
        let email = TestIssuer::generate_with_kid(EMAIL_KID)?;
        Ok(World { worker, root, admin, relayer, watchdog, outsider, mpc, google, email })
    }

    /// Deploys `code` as `name` and switches everything on: the email issuer's key and the passkey domain each wait
    /// the governance delay, the passkey client the change delay. Returns the owner calls' outcomes by name too.
    async fn deploy(&self, name: &str, code: &[u8]) -> Result<(Deployment, Vec<(String, ExecutionFinalResult)>)> {
        let signer = deploy_signer_code(&self.root, name, code, &self.admin, &self.watchdog, self.mpc.id(), &self.google, self.relayer.id()).await?;
        let id = signer.id().clone();
        let mut owner_calls = vec![];
        self.admin.call(&id, "set_issuer").args_json(json!({"provider": EMAIL, "iss_values": [EMAIL_ISS]})).gas(GAS).transact().await?.into_result()?;
        self.admin.call(&id, "mark_self_issued").args_json(json!({"provider": EMAIL})).gas(GAS).transact().await?.into_result()?;
        let key_change = post_email_key(&self.admin, &id, &self.email).await?;
        let outcome = self.admin.call(&id, "set_passkey_origins").args_json(json!({"pairs": [[RP, ORIGIN]], "expected": []})).gas(GAS).transact().await?;
        owner_calls.push(("set_passkey_origins (one pair)".to_string(), outcome.clone()));
        outcome.into_result()?;
        let key_due = signer.view("get_key_changes").await?.json::<Value>()?.as_array().context("key changes")?.iter().find(|c| c["id"] == json!(key_change)).context("the email key change")?["executable_at_ms"]
            .as_u64()
            .context("executable_at_ms")?;
        let origins_due = signer.view("get_passkey_config").await?.json::<Value>()?["pending_origins"][0]["effective_at_ms"].as_u64().context("a waiting pair")?;
        advance_to(&self.worker, key_due.max(origins_due)).await?;
        let outcome = self.outsider.call(&id, "execute_issuer_key_change").args_json(json!({"id": key_change})).gas(Gas::from_tgas(30)).transact().await?;
        owner_calls.push(("execute_issuer_key_change (email)".to_string(), outcome.clone()));
        outcome.into_result()?;

        let scope: String = self
            .admin
            .call(&id, "admin_register_scope")
            .args_json(json!({"owners": [near_owner(self.admin.id())], "clients": [[PROVIDER, APP_A], [EMAIL, email_aud("s1")]], "scope_id": null, "allow_shared": false}))
            .gas(GAS)
            .transact()
            .await?
            .into_result()?
            .json()?;
        assert_eq!(scope, "s1");
        let add = json!({"AddClient": {"provider": PASSKEY, "aud": passkey_aud(&scope)}});
        let outcome = self
            .admin
            .call(&id, "propose_change")
            .args_json(json!({"scope_id": scope, "auth": "Near", "change": add, "client_proof": null}))
            .deposit(NearToken::from_millinear(100))
            .gas(GAS)
            .transact()
            .await?;
        owner_calls.push(("propose_change (a NEAR owner adds a client)".to_string(), outcome.clone()));
        let change: u64 = outcome.into_result()?.json()?;
        let unlock = signer.view("get_scope").args_json(json!({"scope_id": scope})).await?.json::<Value>()?["pending"][0]["unlock_at_ms"].as_u64().context("the pending change")?;
        advance_to(&self.worker, unlock).await?;
        let outcome = self.outsider.call(&id, "execute_change").args_json(json!({"scope_id": scope, "change_id": change})).gas(GAS).transact().await?;
        owner_calls.push(("execute_change (the client added)".to_string(), outcome.clone()));
        outcome.into_result()?;
        Ok((Deployment { signer, scope }, owner_calls))
    }

    async fn expected_ckd(&self, path: &str) -> Result<CkdResponse> {
        let request = json!({"derivation_path": path, "app_public_key": {"AppPublicKeyPV": {"pk1": PK1, "pk2": PK2}}, "domain_id": CKD_DOMAIN_ID});
        Ok(self.mpc.view("expected_response").args_json(json!({"request": request})).await?.json()?)
    }

    async fn call(&self, d: &Deployment, method: &str, args: Value) -> Result<ExecutionFinalResult> {
        Ok(self.relayer.call(d.signer.id(), method).args_json(args).gas(api_gas(method)).transact().await?)
    }

    /// A combined Google login for `sub` with a new session of `uses` uses.
    async fn google_login(&self, d: &Deployment, sub: &str, uses: u32) -> Result<(TestSession, ExecutionFinalResult)> {
        let now = now_ms(&self.worker).await?;
        let mut s = TestSession::new(&d.scope, now + 1_800_000, 0, uses);
        let jwt = self.google.jwt(APP_A, sub, Some(&s.nonce(d.signer.id())), now);
        let outcome = self.call(d, "create_session_and_derive", s.login_args(&jwt, PK1, PK2)).await?;
        Ok((s, outcome))
    }

    /// A bare Google `create_session` for `sub` (no derive).
    async fn google_session(&self, d: &Deployment, sub: &str, uses: u32) -> Result<(TestSession, ExecutionFinalResult)> {
        let now = now_ms(&self.worker).await?;
        let s = TestSession::new(&d.scope, now + 1_800_000, 0, uses);
        let jwt = self.google.jwt(APP_A, sub, Some(&s.nonce(d.signer.id())), now);
        let outcome = self.call(d, "create_session", s.create_args(d.signer.id(), &jwt)).await?;
        Ok((s, outcome))
    }

    /// A combined email login for the address `name`.
    async fn email_login(&self, d: &Deployment, name: &str) -> Result<(TestSession, ExecutionFinalResult)> {
        let now = now_ms(&self.worker).await?;
        let mut s = TestSession::new(&d.scope, now + 1_800_000, 0, 5);
        let jws = self.email.email_jws(&email_aud(&d.scope), &email_sub(name), &s.nonce(d.signer.id()), now);
        let outcome = self.call(d, "create_session_and_derive", s.login_args(&jws, PK1, PK2)).await?;
        Ok((s, outcome))
    }

    /// A combined passkey login: a registering proof (the sign-up) or an ordinary one (a later sign-in).
    async fn passkey_login(&self, d: &Deployment, passkey: &TestPasskey, registering: bool) -> Result<(TestSession, ExecutionFinalResult)> {
        let now = now_ms(&self.worker).await?;
        let mut s = TestSession::new(&d.scope, now + 1_800_000, 0, 5);
        let claims = Claims {
            registering,
            aud: passkey_aud(&d.scope),
            expires_at_ms: now + 600_000,
            nonce: s.nonce_bytes(d.signer.id()),
            rp_id: RP.into(),
            origin: ORIGIN.into(),
            auth_data_extra: 0,
            client_data_bytes: 0,
        };
        let outcome = self.call(d, "create_session_and_derive", s.passkey_login_args(&passkey.proof(&claims), PK1, PK2)).await?;
        Ok((s, outcome))
    }

    /// The owner proposes `code`, the wait passes, an outsider sends it.
    async fn upgrade(&self, d: &Deployment, code: &[u8]) -> Result<ExecutionFinalResult> {
        let id = d.signer.id();
        self.admin.call(id, "propose_upgrade").args_json(json!({"code_hash": code_hash(code)})).gas(GAS).transact().await?.into_result()?;
        let due = d.signer.view("get_governance").await?.json::<Value>()?["pending_upgrade"]["executable_at_ms"].as_u64().context("pending upgrade")?;
        advance_to(&self.worker, due).await?;
        Ok(self.outsider.call(id, "execute_upgrade").args(code.to_vec()).gas(Gas::from_tgas(300)).transact().await?)
    }
}

fn passkey_aud(scope: &str) -> String {
    format!("passkey:{scope}")
}

fn path(scope: &str, provider: &str, sub: &str) -> String {
    format!("{scope}#{provider}#{sub}#0")
}

/// Every view a user's or the owner's tools read, for the session keys `sessions` and the identities `(provider, sub)`.
async fn views(d: &Deployment, sessions: &[Vec<u8>], identities: &[(&str, String)], passkey: &TestPasskey) -> Result<Value> {
    let signer = &d.signer;
    let v = |m: &'static str, a: Value| async move { Ok::<Value, anyhow::Error>(signer.view(m).args_json(a).await?.json()?) };
    let mut out = json!({
        "config": v("get_config", json!({})).await?,
        "governance": v("get_governance", json!({})).await?,
        "issuer google": v("get_issuer", json!({"provider": PROVIDER})).await?,
        "issuer email": v("get_issuer", json!({"provider": EMAIL})).await?,
        "key_changes": v("get_key_changes", json!({})).await?,
        "link_stats": v("get_link_stats", json!({})).await?,
        "passkey_config": v("get_passkey_config", json!({})).await?,
        "passkey": v("get_passkey", json!({"cred": passkey.cred_hex(), "key_id": passkey.sub()})).await?,
        "scope": v("get_scope", json!({"scope_id": d.scope})).await?,
        "client": v("scope_for_client", json!({"provider": PROVIDER, "aud": APP_A})).await?,
    });
    for (i, key) in sessions.iter().enumerate() {
        out[format!("session{i}")] = v("get_session", json!({"session_public_key": key})).await?;
        out[format!("opened{i}")] = v("get_session_opened", json!({"session_public_key": key})).await?;
        out[format!("in_use{i}")] = v("session_key_in_use", json!({"session_public_key": key})).await?;
    }
    for (provider, sub) in identities {
        out[format!("identity {provider} {sub}")] = v("get_identity", json!({"scope_id": d.scope, "provider": provider, "sub": sub})).await?;
        out[format!("account {provider} {sub}")] = v("get_account", json!({"scope_id": d.scope, "provider": provider, "sub": sub})).await?;
        out[format!("fingerprints {provider} {sub}")] = v("get_wallet_fingerprints", json!({"path": path(&d.scope, provider, sub), "derivation_version": 1})).await?;
    }
    Ok(out)
}

/// Gas of one call: (label, burnt in all, burnt in the signer's own receipts).
type Measured = (String, u64, u64);

fn measure(label: &str, outcome: &ExecutionFinalResult, signer: &AccountId) -> Measured {
    (label.to_string(), outcome.total_gas_burnt.as_gas(), signer_receipts_gas(outcome, signer).as_gas())
}

/// The calls whose gas is compared, on one deployment, in a fixed order.
async fn run_calls(w: &World, d: &Deployment, owner_calls: Vec<(String, ExecutionFinalResult)>, upgrade_to: &[u8]) -> Result<Vec<Measured>> {
    let id = d.signer.id().clone();
    let mut out: Vec<Measured> = owner_calls.iter().map(|(l, o)| measure(l, o, &id)).collect();
    let mut keep = |label: &str, outcome: ExecutionFinalResult| -> Result<ExecutionFinalResult> {
        out.push(measure(label, &outcome, &id));
        Ok(outcome)
    };

    let (_, o) = w.google_login(d, USER_SUB, 3).await?;
    keep("create_session_and_derive (Google, first login)", o)?.into_result()?;
    let (_, o) = w.google_login(d, USER_SUB, 3).await?;
    keep("create_session_and_derive (Google, later login)", o)?.into_result()?;
    let (mut bare, o) = w.google_session(d, OWNER_SUB, 3).await?;
    keep("create_session (Google)", o)?.into_result()?;
    let o = w.call(d, "derive_key", bare.derive_args(PK1, PK2)).await?;
    keep("derive_key (a session's signed request)", o)?.into_result()?;
    let o = w.call(d, "revoke_session", bare.revoke_args()).await?;
    keep("revoke_session", o)?.into_result()?;
    let (_, o) = w.email_login(d, "al@example.com").await?;
    keep("create_session_and_derive (email, first login)", o)?.into_result()?;
    let (_, o) = w.email_login(d, "al@example.com").await?;
    keep("create_session_and_derive (email, later login)", o)?.into_result()?;
    let passkey = TestPasskey::es256();
    let (_, o) = w.passkey_login(d, &passkey, true).await?;
    keep("create_session_and_derive (passkey ES256, sign-up)", o)?.into_result()?;
    let (mut pk_session, o) = w.passkey_login(d, &passkey, false).await?;
    keep("create_session_and_derive (passkey ES256, sign-in)", o)?.into_result()?;
    let o = w.call(d, "derive_key", pk_session.derive_args(PK1, PK2)).await?;
    keep("derive_key (a passkey session)", o)?.into_result()?;
    let rs = TestPasskey::rs256()?;
    let (_, o) = w.passkey_login(d, &rs, true).await?;
    keep("create_session_and_derive (passkey RS256, sign-up)", o)?.into_result()?;
    let (_, o) = w.passkey_login(d, &rs, false).await?;
    keep("create_session_and_derive (passkey RS256, sign-in)", o)?.into_result()?;

    // The heaviest owner call: the upgrade itself (deploy + migrate), here to the deployment's own code again.
    let o = w.upgrade(d, upgrade_to).await?;
    keep("execute_upgrade (to its own code again, deploy + migrate)", o)?.into_result()?;
    Ok(out)
}

#[tokio::test]
async fn the_standard_allocator_burns_at_most_five_percent_more_gas_and_fits_every_size_limit() -> Result<()> {
    let old = v7_wasm()?;
    let new = deploy_wasm()?;
    assert_ne!(code_hash(&old), code_hash(&new));
    println!("CODE v7 on wee_alloc (V7_COMMIT) {} ({} B); today's build {} ({} B), {:+} B", code_hash(&old), old.len(), code_hash(&new), new.len(), new.len() as i64 - old.len() as i64);
    let matches = if code_hash(&old) == SANDBOX_DEV_V7_LIVE_CODE_HASH { "matches" } else { "differs from" };
    println!("CODE the old build here {matches} sandbox-dev's live code hash {SANDBOX_DEV_V7_LIVE_CODE_HASH}");
    println!(
        "SIZE today's wasm (--no-abi): {} B; one execute_upgrade transaction allows {} B ({:.1}% used), the contract limit {} B ({:.1}%)",
        new.len(),
        MAX_TRANSACTION_BYTES - TRANSACTION_OVERHEAD_BYTES,
        100.0 * new.len() as f64 / (MAX_TRANSACTION_BYTES - TRANSACTION_OVERHEAD_BYTES) as f64,
        MAX_CONTRACT_BYTES,
        100.0 * new.len() as f64 / MAX_CONTRACT_BYTES as f64
    );
    assert!(new.len() + TRANSACTION_OVERHEAD_BYTES <= MAX_TRANSACTION_BYTES, "{} B does not fit one execute_upgrade transaction", new.len());
    assert!(new.len() <= MAX_CONTRACT_BYTES);

    let w = World::new().await?;
    // Same-length account names, so nonces and storage keys have the same size.
    let (d_old, calls_old) = w.deploy("signer1", &old).await?;
    let (d_new, calls_new) = w.deploy("signer2", &new).await?;
    let old_gas = run_calls(&w, &d_old, calls_old, &with_custom_section(&old, "hana-test-upgrade", b"again")).await?;
    let new_gas = run_calls(&w, &d_new, calls_new, &with_custom_section(&new, "hana-test-upgrade", b"again")).await?;

    let t = |g: u64| g as f64 / 1e12;
    let mut over = vec![];
    for ((label, old_all, old_own), (label_new, new_all, new_own)) in old_gas.iter().zip(&new_gas) {
        assert_eq!(label, label_new);
        println!(
            "GAS {label}, wee_alloc → standard allocator: {:.3} → {:.3} Tgas in all ({:+.2}%), {:.3} → {:.3} Tgas in the signer's receipts ({:+.2}%)",
            t(*old_all),
            t(*new_all),
            100.0 * (*new_all as f64 / *old_all as f64 - 1.0),
            t(*old_own),
            t(*new_own),
            100.0 * (*new_own as f64 / *old_own as f64 - 1.0)
        );
        if *new_all as f64 > *old_all as f64 * GAS_RISE_LIMIT || *new_own as f64 > *old_own as f64 * GAS_RISE_LIMIT {
            over.push(label.clone());
        }
    }
    assert!(over.is_empty(), "today's build burns more than 5% over the old build in: {over:?}");
    Ok(())
}

#[tokio::test]
async fn the_allocator_upgrade_keeps_every_byte_session_and_path_and_rolls_back() -> Result<()> {
    let old = v7_wasm()?;
    let new = deploy_wasm()?;
    let w = World::new().await?;
    let (d, _) = w.deploy("signer", &old).await?;
    let id = d.signer.id().clone();
    assert_eq!(account_code_hash(&w.worker, &id).await?, code_hash(&old));

    // Live state made by the old build: a Google wallet whose session has uses left, an email wallet, a passkey
    // wallet, an unused session, a revoked one, and an owner change still waiting.
    let (mut google, o) = w.google_login(&d, USER_SUB, 5).await?;
    let google_ckd: CkdResponse = o.into_result()?.json()?;
    assert_eq!(google_ckd, w.expected_ckd(&path(&d.scope, PROVIDER, USER_SUB)).await?);
    let (mut email, o) = w.email_login(&d, "al@example.com").await?;
    let email_ckd: CkdResponse = o.into_result()?.json()?;
    assert_eq!(email_ckd, w.expected_ckd(&path(&d.scope, EMAIL, &email_sub("al@example.com"))).await?);
    let passkey = TestPasskey::es256();
    let (mut pk, o) = w.passkey_login(&d, &passkey, true).await?;
    let passkey_ckd: CkdResponse = o.into_result()?.json()?;
    assert_eq!(passkey_ckd, w.expected_ckd(&path(&d.scope, PASSKEY, &passkey.sub())).await?);
    let (mut unused, o) = w.google_session(&d, "carol-sub-3", 3).await?;
    o.into_result()?;
    let (mut revoked, o) = w.google_login(&d, "dan-sub-4", 3).await?;
    o.into_result()?;
    w.call(&d, "revoke_session", revoked.revoke_args()).await?.into_result()?;
    let add = json!({"SetAllowShared": {"allow": true}});
    w.admin
        .call(&id, "propose_change")
        .args_json(json!({"scope_id": d.scope, "auth": "Near", "change": add, "client_proof": null}))
        .deposit(NearToken::from_millinear(100))
        .gas(GAS)
        .transact()
        .await?
        .into_result()?;

    let sessions: Vec<Vec<u8>> = [&google, &email, &pk, &unused, &revoked].iter().map(|s| s.public_key()).collect();
    let identities = [(PROVIDER, USER_SUB.to_string()), (EMAIL, email_sub("al@example.com")), (PASSKEY, passkey.sub()), (PROVIDER, "carol-sub-3".to_string()), (PROVIDER, "dan-sub-4".to_string())];
    let before = views(&d, &sessions, &identities, &passkey).await?;
    assert_eq!(before["scope"]["pending"].as_array().map(Vec::len), Some(1), "a change still waiting");
    assert_ne!(before["passkey"], Value::Null);
    let state_before = w.worker.view_state(&id).await?;

    // ---- old → new through the timelock ----
    let outcome = w.upgrade(&d, &new).await?;
    report_gas(&format!("execute_upgrade v7 on wee_alloc → v7 on the standard allocator ({} KiB wasm, deploy + migrate)", new.len() / 1024), &outcome, Gas::from_tgas(300));
    let events = hana_events(&outcome);
    outcome.into_result()?;
    assert_eq!(events_named(&events, "state_migrated"), vec![json!({"from_version": 7, "to_version": 7})]);
    assert_eq!(account_code_hash(&w.worker, &id).await?, code_hash(&new));
    // Every storage entry byte for byte, the root struct included (the proposal the upgrade used up was made after
    // the snapshot).
    let state_after = w.worker.view_state(&id).await?;
    assert_eq!(state_after.len(), state_before.len(), "no storage entry added or removed");
    for (k, v) in &state_before {
        assert_eq!(state_after.get(k), Some(v), "entry {}", hex(k));
    }
    let after = views(&d, &sessions, &identities, &passkey).await?;
    let before = views_rolled_to_hour_of(before, &after);
    for (key, value) in before.as_object().context("views")? {
        assert_eq!(&after[key], value, "the view {key}");
    }
    assert_eq!(after, before);

    // ---- the sessions the old build opened derive on their paths; fresh logins get the same wallets ----
    let ckd: CkdResponse = w.call(&d, "derive_key", google.derive_args(PK1, PK2)).await?.into_result()?.json()?;
    assert_eq!(ckd, google_ckd);
    let ckd: CkdResponse = w.call(&d, "derive_key", email.derive_args(PK1, PK2)).await?.into_result()?.json()?;
    assert_eq!(ckd, email_ckd);
    let ckd: CkdResponse = w.call(&d, "derive_key", pk.derive_args(PK1, PK2)).await?.into_result()?.json()?;
    assert_eq!(ckd, passkey_ckd);
    let ckd: CkdResponse = w.call(&d, "derive_key", unused.derive_args(PK1, PK2)).await?.into_result()?.json()?;
    assert_eq!(ckd, w.expected_ckd(&path(&d.scope, PROVIDER, "carol-sub-3")).await?);
    expect_failure(w.call(&d, "derive_key", revoked.derive_args(PK1, PK2)).await, "No such session");
    let (mut fresh, o) = w.google_login(&d, USER_SUB, 3).await?;
    assert_eq!(o.into_result()?.json::<CkdResponse>()?, google_ckd);
    let (_, o) = w.email_login(&d, "al@example.com").await?;
    assert_eq!(o.into_result()?.json::<CkdResponse>()?, email_ckd);
    let (_, o) = w.passkey_login(&d, &passkey, false).await?;
    assert_eq!(o.into_result()?.json::<CkdResponse>()?, passkey_ckd);

    // ---- the rollback: the old build back over state the new build wrote, again with no byte changed ----
    let state_new = w.worker.view_state(&id).await?;
    let views_new = views(&d, &sessions, &identities, &passkey).await?;
    let outcome = w.upgrade(&d, &old).await?;
    let events = hana_events(&outcome);
    outcome.into_result()?;
    assert_eq!(events_named(&events, "state_migrated"), vec![json!({"from_version": 7, "to_version": 7})]);
    assert_eq!(account_code_hash(&w.worker, &id).await?, code_hash(&old));
    assert_eq!(w.worker.view_state(&id).await?, state_new, "the rollback changed state");
    assert_eq!(views(&d, &sessions, &identities, &passkey).await?, views_new, "a view changed in the rollback");
    // The old build serves a session the new build opened.
    let ckd: CkdResponse = w.call(&d, "derive_key", fresh.derive_args(PK1, PK2)).await?.into_result()?.json()?;
    assert_eq!(ckd, google_ckd, "a session the new build opened, after the rollback");
    Ok(())
}
