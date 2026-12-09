//! Sandbox tests of the passkey verifier, `contracts/hana-signer/src/webauthn.rs` (docs/passkey-spec.md "What the
//! contract verifies", piece 2 of its build plan), on a real node's host functions.
//!
//!   cd contracts/integration-tests && cargo test --test webauthn -- --nocapture
//!
//! hana-signer does not call the verifier yet (piece 3 wires it into the funnel), so these tests reach it through
//! the test-only `contracts/webauthn-probe`, which compiles the same source file behind plain methods. What they
//! show that the unit tests cannot:
//!
//!   - the host's `p256_verify` exists on the node and behaves as the verifier assumes (docs/passkey-spec.md "To
//!     confirm" 1): what it accepts, what it answers `false` to and what stops the call;
//!   - the verifier compiled to wasm gives the unit tests' verdicts: Project Wycheproof's P-256 and RSA cases, every
//!     accepted and refused proof of the shared vectors, and a sample of the differential corpus;
//!   - what a verification costs in gas, printed (`grep '^GAS'`) and held under a budget.

mod common;

use std::path::{Path, PathBuf};

use anyhow::{bail, Context, Result};
use common::webauthn_probe_wasm;
use near_workspaces::network::Sandbox;
use near_workspaces::operations::Function;
use near_workspaces::types::{Gas, NearToken};
use near_workspaces::{Account, Contract, Worker};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

const TGAS: f64 = 1e12;
const MAX: Gas = Gas::from_tgas(300);

// ---- the shared files (each a Rust input outside contracts/: `RUST_EXTERNAL_INPUTS`, scripts/ci-changes.mjs) ----

fn contracts_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).parent().expect("contracts dir").to_path_buf()
}

fn read_json(path: PathBuf) -> Result<Value> {
    let text = std::fs::read_to_string(&path).with_context(|| format!("reading {}", path.display()))?;
    serde_json::from_str(&text).with_context(|| format!("parsing {}", path.display()))
}

fn identity_vectors() -> Result<Value> {
    read_json(contracts_dir().parent().expect("repo root").join("packages").join("core").join("test").join("vectors").join("passkey-v1.json"))
}

fn proof_vectors() -> Result<Value> {
    read_json(contracts_dir().parent().expect("repo root").join("packages").join("core").join("test").join("vectors").join("passkey-proof-v1.json"))
}

fn diff_corpus() -> Result<Value> {
    read_json(contracts_dir().parent().expect("repo root").join("packages").join("core").join("test").join("vectors").join("passkey-diff-v1.json"))
}

fn wycheproof_p1363() -> Result<Value> {
    read_json(contracts_dir().parent().expect("repo root").join("packages").join("core").join("test").join("vectors").join("wycheproof").join("ecdsa-p256-sha256-p1363.json"))
}

fn wycheproof_der() -> Result<Value> {
    read_json(contracts_dir().parent().expect("repo root").join("packages").join("core").join("test").join("vectors").join("wycheproof").join("ecdsa-p256-sha256-der.json"))
}

fn wycheproof_rsa() -> Result<Value> {
    read_json(contracts_dir().parent().expect("repo root").join("packages").join("core").join("test").join("vectors").join("wycheproof").join("rsa-2048-sha256-pkcs1v15.json"))
}

// ---- helpers ----

fn s<'a>(v: &'a Value, field: &str) -> &'a str {
    v[field].as_str().unwrap_or_else(|| panic!("{field} is not a string in {v}"))
}

fn list<'a>(v: &'a Value, field: &str) -> &'a Vec<Value> {
    v[field].as_array().unwrap_or_else(|| panic!("{field} is not a list"))
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn unhex(text: &str) -> Vec<u8> {
    (0..text.len()).step_by(2).map(|i| u8::from_str_radix(&text[i..i + 2], 16).expect("hex")).collect()
}

fn sha256_hex(bytes: &[u8]) -> String {
    hex(&Sha256::digest(bytes))
}

struct Probe {
    #[allow(dead_code)]
    worker: Worker<Sandbox>,
    caller: Account,
    contract: Contract,
}

async fn setup() -> Result<Probe> {
    let wasm = webauthn_probe_wasm()?;
    let worker = near_workspaces::sandbox().await?;
    let root = worker.root_account()?;
    let account = root.create_subaccount("probe").initial_balance(NearToken::from_near(20)).transact().await?.into_result()?;
    account.batch(account.id()).deploy(&wasm).call(Function::new("new").args_json(json!({})).gas(Gas::from_tgas(30))).transact().await?.into_result()?;
    let contract = Contract::from_secret_key(account.id().clone(), account.secret_key().clone(), &worker);
    let caller = root.create_subaccount("caller").initial_balance(NearToken::from_near(50)).transact().await?.into_result()?;
    Ok(Probe { worker, caller, contract })
}

impl Probe {
    /// A call as a transaction with the most gas one call may attach: its JSON result, and the gas burnt in the
    /// contract's receipt (Tgas).
    async fn call(&self, method: &str, args: &Value) -> Result<(Value, f64)> {
        let outcome = self.caller.call(self.contract.id(), method).args_json(args).gas(MAX).transact().await?;
        let gas = outcome.receipt_outcomes().first().map_or(0, |r| r.gas_burnt.as_gas()) as f64 / TGAS;
        let value: Value = outcome.into_result().with_context(|| format!("{method} failed"))?.json()?;
        Ok((value, gas))
    }

    /// The same call, whatever it does: `Ok(answer)`, or `Err(the failure's text)` when the call stopped.
    async fn attempt(&self, method: &str, args: &Value) -> Result<std::result::Result<Value, String>> {
        let outcome = self.caller.call(self.contract.id(), method).args_json(args).gas(MAX).transact().await?;
        Ok(match outcome.into_result() {
            Ok(result) => Ok(result.json()?),
            Err(e) => {
                // The host's own words, out of the node's long report of the failed call.
                let text = format!("{e:?}");
                Err(text.split("ExecutionError(\"").nth(1).and_then(|rest| rest.split('"').next()).map_or(text.clone(), str::to_string))
            }
        })
    }

    /// A view call (no transaction, no block to wait for; the node's view gas limit applies).
    async fn view(&self, method: &str, args: &Value) -> Result<Value> {
        Ok(self.contract.view(method).args_json(args).await.with_context(|| format!("view {method}"))?.json()?)
    }

    /// `method` over `cases` in batches of `size` (a batch must fit one call's gas), the answers in order.
    async fn many(&self, method: &str, field: &str, cases: &[Value], size: usize) -> Result<Vec<Value>> {
        let mut out = Vec::new();
        for batch in cases.chunks(size) {
            let value = self.view(method, &json!({ field: batch })).await?;
            out.extend(value.as_array().context("a list")?.iter().cloned());
        }
        if out.len() != cases.len() {
            bail!("{method}: {} answers for {} cases", out.len(), cases.len());
        }
        Ok(out)
    }

    async fn bools(&self, method: &str, cases: &[Value], size: usize) -> Result<Vec<bool>> {
        Ok(self.many(method, "cases", cases, size).await?.iter().map(|b| b.as_bool().expect("a bool")).collect())
    }
}

fn records_of(file: &Value) -> Vec<Value> {
    list(file, "records").clone()
}

fn origins_of(file: &Value) -> Vec<Value> {
    list(&file["context"], "origins").iter().map(|o| json!([s(o, "rp_id"), s(o, "origin")])).collect()
}

fn wycheproof_cases(file: &Value) -> Vec<(&Value, &Value)> {
    list(file, "groups").iter().flat_map(|g| list(g, "tests").iter().map(move |t| (g, t))).collect()
}

/// (n − s) for an ES256 signature: its other twin.
fn twin(sig: &[u8]) -> Vec<u8> {
    let n = unhex("ffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551");
    let mut out = sig[..32].to_vec();
    let mut borrow = 0i16;
    let mut s = [0u8; 32];
    for i in (0..32).rev() {
        let d = i16::from(n[i]) - i16::from(sig[32 + i]) - borrow;
        s[i] = d.rem_euclid(256) as u8;
        borrow = i16::from(d < 0);
    }
    out.extend_from_slice(&s);
    out
}

const N: &str = "ffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551";

#[tokio::test]
async fn webauthn_the_host_function_behaves_as_the_verifier_assumes() -> Result<()> {
    let p = setup().await?;
    let vectors = proof_vectors()?;
    let recovery = &list(&vectors, "recovery")[0];
    let (message, sig, key) = (unhex(s(recovery, "message")), s(recovery, "sig").to_string(), s(recovery, "signer").to_string());
    let digest = sha256_hex(&message);
    let raw = |sig: &str, prehash: &str, key: &str| json!({ "sig": sig, "prehash": prehash, "key": key });

    // A valid signature verifies. So does its upper twin (r, n − s): the host function accepts both, which is why the
    // lower-half rule is the contract's own check (`es256_sig_problem`) and not left to the host.
    assert_eq!(p.attempt("p256_raw", &raw(&sig, &digest, &key)).await?, Ok(json!(true)));
    assert_eq!(p.attempt("p256_raw", &raw(&hex(&twin(&unhex(&sig))), &digest, &key)).await?, Ok(json!(true)));

    // What must never verify. Each is answered `false` or stops the call; either refuses. Which one is printed
    // (`grep '^HOST'`): docs/passkey-spec.md "To confirm" 1 records what was seen.
    let p_plus_5 = "02ffffffff00000001000000000000000000000001000000000000000000000004";
    for (what, sig, prehash, key) in [
        ("another digest", sig.clone(), sha256_hex(b"another"), key.clone()),
        ("the message's first 32 bytes in place of its digest", sig.clone(), hex(&message[..32]), key.clone()),
        ("the key with the other parity of Y", sig.clone(), digest.clone(), format!("{}{}", if key.starts_with("02") { "03" } else { "02" }, &key[2..])),
        ("r = 0", format!("{}{}", "00".repeat(32), &sig[64..]), digest.clone(), key.clone()),
        ("s = 0", format!("{}{}", &sig[..64], "00".repeat(32)), digest.clone(), key.clone()),
        ("r = n", format!("{N}{}", &sig[64..]), digest.clone(), key.clone()),
        ("s = n", format!("{}{N}", &sig[..64]), digest.clone(), key.clone()),
        ("r and s all ff", "ff".repeat(64), digest.clone(), key.clone()),
        ("a key with no point on the curve (X = 1)", sig.clone(), digest.clone(), format!("02{}01", "00".repeat(31))),
        ("a key with X = the field prime", sig.clone(), digest.clone(), "02ffffffff00000001000000000000000000000000ffffffffffffffffffffffff".to_string()),
        ("a key with X = the field prime + 5 (X = 5 has a point)", sig.clone(), digest.clone(), p_plus_5.to_string()),
        ("a 33-byte key starting 0x04", sig.clone(), digest.clone(), format!("04{}", &key[2..])),
        ("a 33-byte key starting 0x00", sig.clone(), digest.clone(), format!("00{}", &key[2..])),
        ("33 zero bytes as a key", sig.clone(), digest.clone(), "00".repeat(33)),
        // Wrong lengths, which the SDK's typed wrapper (`&[u8; 64]`, `&[u8; 32]`, `&[u8; 33]`) never lets the
        // contract pass.
        ("a 63-byte signature", sig[..126].to_string(), digest.clone(), key.clone()),
        ("a 65-byte signature", format!("{sig}00"), digest.clone(), key.clone()),
        ("an empty signature", String::new(), digest.clone(), key.clone()),
        ("a 32-byte key", sig.clone(), digest.clone(), key[..64].to_string()),
        ("a 34-byte key", sig.clone(), digest.clone(), format!("{key}00")),
        ("a 65-byte uncompressed key", sig.clone(), digest.clone(), format!("04{}{}", &key[2..], "00".repeat(32))),
        ("an empty key", sig.clone(), digest.clone(), String::new()),
        ("a 31-byte digest", sig.clone(), digest[..62].to_string(), key.clone()),
        ("an empty digest", sig.clone(), String::new(), key.clone()),
        ("the whole message, not hashed", sig.clone(), hex(&message), key.clone()),
    ] {
        let got = p.attempt("p256_raw", &raw(&sig, &prehash, &key)).await?;
        match &got {
            Ok(answer) => println!("HOST {what}: answers {answer}"),
            Err(failure) => println!("HOST {what}: stops the call: {failure}"),
        }
        assert_ne!(got, Ok(json!(true)), "{what} verified");
    }
    // Seen, not relied on: a digest longer than 32 bytes is not an error for the host. Printed only; the contract
    // cannot pass one, and nothing here depends on the answer.
    let long = p.attempt("p256_raw", &raw(&sig, &format!("{digest}00"), &key)).await?;
    println!("HOST the digest followed by one more byte (33 bytes): {long:?}");

    // The contract's own check in front of the host call refuses every one of those keys before the host sees it.
    let keys = json!({ "keys": [[1, "02ffffffff00000001000000000000000000000000ffffffffffffffffffffffff"], [1, p_plus_5], [1, format!("02{}01", "00".repeat(31))], [1, format!("04{}", &key[2..])], [1, &key[..64]], [1, key]] });
    assert_eq!(p.view("key_problems", &keys).await?, json!(["key_range", "key_range", "key_not_on_curve", "key_prefix", "key_length", "ok"]));
    Ok(())
}

#[tokio::test]
async fn webauthn_wycheproof_and_the_key_rule_on_the_real_host_function() -> Result<()> {
    let p = setup().await?;

    // ---- ES256, signatures as r ‖ s ----
    let file = wycheproof_p1363()?;
    let all = wycheproof_cases(&file);
    assert_eq!(all.len(), 262);
    let cases: Vec<Value> = all.iter().map(|(g, t)| json!({ "key": s(g, "public_key"), "msg": s(t, "msg"), "sig": s(t, "sig") })).collect();
    let got = p.bools("es256_many", &cases, 80).await?;
    let wrong: Vec<String> = all.iter().zip(&got).filter(|((_, t), got)| **got != (s(t, "expect") == "accept")).map(|((_, t), got)| format!("#{} {}: {got}", t["tc_id"], s(t, "comment"))).collect();
    assert!(wrong.is_empty(), "ES256 P1363:\n{}", wrong.join("\n"));
    assert_eq!(got.iter().filter(|g| **g).count(), 103);
    // The host function alone, on every case it can be given (64 bytes): it accepts exactly what upstream calls
    // valid, the upper-half signatures included, which the verifier refuses for their form.
    let sized: Vec<&(&Value, &Value)> = all.iter().filter(|(_, t)| s(t, "sig").len() == 128).collect();
    let host = p.bools("p256_host_many", &sized.iter().map(|(g, t)| json!({ "key": s(g, "public_key"), "msg": s(t, "msg"), "sig": s(t, "sig") })).collect::<Vec<_>>(), 80).await?;
    let (mut host_accepts, mut twins) = (0, 0);
    for ((_, t), host) in sized.iter().zip(&host) {
        assert_eq!(*host, s(t, "result") == "valid", "the host alone on #{} {}", t["tc_id"], s(t, "comment"));
        host_accepts += usize::from(*host);
        if t.get("narrowed").and_then(Value::as_str) == Some("high_s") {
            assert!(*host && s(t, "expect") == "refuse", "#{}", t["tc_id"]);
            twins += 1;
        }
    }
    assert_eq!((host_accepts, twins), (103 + 70, 70));

    // ---- ES256, DER signatures converted as the page converts them ----
    let file = wycheproof_der()?;
    let all: Vec<(&Value, &Value)> = wycheproof_cases(&file).into_iter().filter(|(_, t)| t.get("raw").and_then(Value::as_str).is_some()).collect();
    assert_eq!(all.len(), 174 + 23);
    let cases: Vec<Value> = all.iter().map(|(g, t)| json!({ "key": s(g, "public_key"), "msg": s(t, "msg"), "sig": s(t, "raw") })).collect();
    let got = p.bools("es256_many", &cases, 80).await?;
    for ((_, t), got) in all.iter().zip(&got) {
        assert_eq!(*got, s(t, "expect") == "accept", "ES256 DER #{} {}", t["tc_id"], s(t, "comment"));
    }
    assert_eq!(got.iter().filter(|g| **g).count(), 174);

    // ---- RS256 ----
    let file = wycheproof_rsa()?;
    let all = wycheproof_cases(&file);
    assert_eq!(all.len(), 259);
    let form = |g: &Value| {
        let (n, e) = (unhex(s(g, "n")), unhex(s(g, "e")));
        hex(&[&(n.len() as u32).to_le_bytes()[..], &n, &(e.len() as u32).to_le_bytes()[..], &e].concat())
    };
    let cases: Vec<Value> = all.iter().map(|(g, t)| json!({ "key": form(g), "msg": s(t, "msg"), "sig": s(t, "sig") })).collect();
    let got = p.bools("rs256_many", &cases, 10).await?;
    let wrong: Vec<String> = all.iter().zip(&got).filter(|((_, t), got)| **got != (s(t, "expect") == "accept")).map(|((_, t), got)| format!("#{} {}: {got}", t["tc_id"], s(t, "comment"))).collect();
    assert!(wrong.is_empty(), "RS256:\n{}", wrong.join("\n"));
    assert_eq!(got.iter().filter(|g| **g).count(), 7);

    // ---- The identity rule's key forms: the curve check is big-number arithmetic compiled to wasm ----
    let file = identity_vectors()?;
    let keys: Vec<Value> = list(&file, "keys").iter().map(|k| json!([k["alg"], s(k, "public_key")])).collect();
    assert_eq!(keys.len(), 10);
    for answer in p.many("key_problems", "keys", &keys, 10).await? {
        assert_eq!(answer, json!("ok"));
    }
    let refused = list(&file, "refused_keys");
    assert_eq!(refused.len(), 35);
    let keys: Vec<Value> = refused.iter().map(|k| json!([k["alg"], s(k, "public_key")])).collect();
    for (k, answer) in refused.iter().zip(p.many("key_problems", "keys", &keys, 10).await?) {
        assert_eq!(answer.as_str(), Some(s(k, "refusal")), "{}", s(k, "label"));
    }
    // Every Wycheproof key is a key of the rule (on the curve), judged in wasm as natively.
    let file = wycheproof_p1363()?;
    let keys: Vec<Value> = list(&file, "groups").iter().map(|g| json!([1, s(g, "public_key")])).collect();
    for answer in p.many("key_problems", "keys", &keys, 10).await? {
        assert_eq!(answer, json!("ok"));
    }
    Ok(())
}

#[tokio::test]
async fn webauthn_every_shared_proof_gets_its_verdict_on_the_real_host_functions() -> Result<()> {
    let p = setup().await?;

    // ---- passkey-proof-v1.json: every accepted proof and every refused one, with its exact refusal ----
    let file = proof_vectors()?;
    let now = file["context"]["now_ms"].as_u64().context("now_ms")?;
    let (origins, records) = (origins_of(&file), records_of(&file));
    let accepted = list(&file, "accepted");
    let refused = list(&file, "refused");
    assert_eq!((accepted.len(), refused.len()), (38, 225));
    let proofs: Vec<Value> = accepted.iter().chain(refused).map(|v| json!([s(v, "proof"), v.get("now_ms").and_then(Value::as_u64).unwrap_or(now).to_string()])).collect();
    let mut got = Vec::new();
    for batch in proofs.chunks(PROOFS_A_VIEW) {
        let value = p.view("verify_many", &json!({ "proofs": batch, "origins": origins, "records": records })).await?;
        got.extend(value.as_array().context("a list")?.iter().map(|v| v.as_str().expect("a string").to_string()));
    }
    assert_eq!(got.len(), 263);
    for (v, got) in accepted.iter().zip(&got) {
        assert!(got.starts_with("ok "), "{}: {got}", s(v, "label"));
    }
    for (v, got) in refused.iter().zip(&got[accepted.len()..]) {
        assert_eq!(got, s(v, "refusal"), "{}", s(v, "label"));
    }
    // One accepted proof in full: every field the verifier hands on.
    let first = &accepted[0];
    let outcome = p.view("verify", &json!({ "proof": s(first, "proof"), "now_ms": now.to_string(), "origins": origins, "records": records })).await?;
    let fields = &first["fields"];
    assert_eq!(outcome["code"], "ok");
    assert_eq!(outcome["registering"], json!(s(first, "form") == "registering"));
    assert_eq!(outcome["aud"], fields["aud"]);
    assert_eq!(outcome["cred"], fields["cred"]);
    assert_eq!(outcome["public_key"], fields["public_key"]);
    assert_eq!(outcome["alg"], first["alg"]);
    assert_eq!(outcome["rp_id"], "auth.example");
    assert_eq!(outcome["origin"], "https://auth.example");
    let identity = identity_vectors()?;
    let key = list(&identity, "keys").iter().find(|k| k["public_key"] == fields["public_key"]).context("the key in passkey-v1.json")?;
    assert_eq!(outcome["sub"], key["sub"]);
    assert_eq!(outcome["key_id"], key["key_id"]);
    assert!(got[0] == format!("ok {}", s(key, "sub")));

    // ---- The differential corpus: the TypeScript verifier's accept or refuse for each of its inputs, and the
    // identity of each accepted one. (The refusal named is compared natively, where the known differences in the
    // order of checks are listed: src/tests/webauthn/differential.rs.) ----
    let file = diff_corpus()?;
    let now = file["context"]["now_ms"].as_u64().context("now_ms")?;
    let (origins, records) = (origins_of(&file), records_of(&file));
    let cases = list(&file, "cases");
    assert!(cases.len() >= 1000);
    let mut accepted = 0;
    for batch in cases.chunks(PROOFS_A_VIEW) {
        let proofs: Vec<Value> = batch.iter().map(|c| json!([s(c, "proof"), c.get("now_ms").and_then(Value::as_u64).unwrap_or(now).to_string()])).collect();
        let value = p.view("verify_many", &json!({ "proofs": proofs, "origins": origins, "records": records })).await?;
        for (c, got) in batch.iter().zip(value.as_array().context("a list")?) {
            let got = got.as_str().expect("a string");
            if s(c, "verdict") == "ok" {
                assert_eq!(got, format!("ok {}", s(c, "sub")), "{}", s(c, "what"));
                accepted += 1;
            } else {
                assert!(!got.starts_with("ok"), "{}: accepted on chain, refused by the TypeScript verifier as {}", s(c, "what"), s(c, "verdict"));
            }
        }
    }
    assert!(accepted >= 250, "{accepted} accepted");
    Ok(())
}

/// How many proofs one view call verifies: the costliest proof there is (the largest RS256 one, `GAS` below) times
/// this stays well under the node's limit for a view.
const PROOFS_A_VIEW: usize = 8;

/// The most a verification may cost, by kind (Tgas, the verification alone: the receipt less the same call doing
/// nothing). Each is the measured figure (2026-12-09, in the comment) plus about a quarter; a change that costs more
/// fails here and is looked at. docs/contract-interface.md "Gas of a passkey verification" holds the figures.
const BUDGET_ES256_ORDINARY_TGAS: f64 = 2.2; // 1.62; 1.71 with 512 bytes of authenticator data
const BUDGET_ES256_REGISTERING_TGAS: f64 = 6.0; // 4.77, of which 3.20 is the check that the key is on the curve
const BUDGET_RS256_TGAS: f64 = 21.5; // 17.10 registering, 17.11 ordinary
const BUDGET_LARGEST_TGAS: f64 = 22.0; // 17.51 accepted, 17.32 refused at the signature
const BUDGET_EARLY_REFUSAL_TGAS: f64 = 0.6; // 0.40

#[tokio::test]
async fn webauthn_gas_of_a_verification_with_a_budget() -> Result<()> {
    use base64::engine::general_purpose::URL_SAFE_NO_PAD;
    use base64::Engine;

    let p = setup().await?;
    let file = proof_vectors()?;
    let now = file["context"]["now_ms"].as_u64().context("now_ms")?;
    let (origins, records) = (origins_of(&file), records_of(&file));
    let accepted = list(&file, "accepted");
    let first = |form: &str, alg: u64| accepted.iter().find(|a| s(a, "form") == form && a["alg"].as_u64() == Some(alg)).map(|a| s(a, "proof").to_string()).expect("an accepted proof of that kind");
    let labelled = |start: &str| accepted.iter().find(|a| s(a, "label").starts_with(start)).map(|a| s(a, "proof").to_string()).unwrap_or_else(|| panic!("no accepted proof labelled {start}"));
    let largest = labelled("the largest proof: RS256 registering");
    // The largest proof with its signature's last bit changed: every check passes but the last, so a refused proof
    // costs what an accepted one does. Nothing a caller sends costs more than this (the RSA check is the cost).
    let mut bytes = URL_SAFE_NO_PAD.decode(&largest["passkey:".len()..])?;
    *bytes.last_mut().expect("bytes") ^= 1;
    let largest_bad_sig = format!("passkey:{}", URL_SAFE_NO_PAD.encode(&bytes));

    let mut measured = Vec::new();
    for (label, proof, at, want, budget) in [
        ("ES256 registering (a sign-up)", first("registering", 1), now, "ok", BUDGET_ES256_REGISTERING_TGAS),
        ("ES256 ordinary (a later sign-in)", first("ordinary", 1), now, "ok", BUDGET_ES256_ORDINARY_TGAS),
        ("ES256 ordinary, authenticator data of 512 bytes", labelled("authenticator data: 512 bytes"), now, "ok", BUDGET_ES256_ORDINARY_TGAS),
        ("RS256 registering", first("registering", 2), now, "ok", BUDGET_RS256_TGAS),
        ("RS256 ordinary", first("ordinary", 2), now, "ok", BUDGET_RS256_TGAS),
        ("the largest proof (RS256 registering, every field at its limit)", largest.clone(), now, "ok", BUDGET_LARGEST_TGAS),
        ("the largest proof with a wrong signature (refused at the last check)", largest_bad_sig, now, "signature_invalid", BUDGET_LARGEST_TGAS),
        ("the largest proof, expired (refused before any hash or signature check)", largest, now + 3_600_001, "expired", BUDGET_EARLY_REFUSAL_TGAS),
    ] {
        let args = json!({ "proof": proof, "now_ms": at.to_string(), "origins": origins, "records": records });
        let (_, base) = p.call("nothing", &args).await?;
        let (outcome, gas) = p.call("verify", &args).await?;
        assert_eq!(outcome["code"], want, "{label}");
        let net = gas - base;
        println!("GAS webauthn verify, {label}: {net:.2} Tgas for the verification ({gas:.2} in the receipt, {base:.2} of it a call that does nothing with the same arguments); proof text {} bytes", proof.len());
        measured.push((label, net, budget));
    }
    // The parts alone, each less the same call with an empty list.
    let es = &list(&file, "recovery")[0];
    let rsa = wycheproof_rsa()?;
    let (g, t) = wycheproof_cases(&rsa).into_iter().find(|(_, t)| s(t, "expect") == "accept").context("an accepted RSA case")?;
    let rsa_key = hex(&[&256u32.to_le_bytes()[..], &unhex(s(g, "n")), &3u32.to_le_bytes()[..], &unhex(s(g, "e"))].concat());
    for (label, method, field, one) in [
        ("the ES256 key check alone (X in range and on the curve)", "key_problems", "keys", json!([1, s(es, "signer")])),
        ("one ES256 signature check (form, SHA-256, the host's p256_verify)", "es256_many", "cases", json!({ "key": s(es, "signer"), "msg": s(es, "message"), "sig": s(es, "sig") })),
        ("the host's p256_verify alone (with SHA-256)", "p256_host_many", "cases", json!({ "key": s(es, "signer"), "msg": s(es, "message"), "sig": s(es, "sig") })),
        ("one RS256 signature check (2048 bits)", "rs256_many", "cases", json!({ "key": rsa_key, "msg": s(t, "msg"), "sig": s(t, "sig") })),
    ] {
        let (_, base) = p.call(method, &json!({ field: [] })).await?;
        let (answer, gas) = p.call(method, &json!({ field: [one] })).await?;
        assert!(answer == json!([true]) || answer == json!(["ok"]), "{label}: {answer}");
        println!("GAS webauthn part, {label}: {:.2} Tgas ({gas:.2} in the receipt, {base:.2} with an empty list)", gas - base);
    }
    for (label, net, budget) in measured {
        assert!(net <= budget, "{label}: {net:.2} Tgas is over its budget of {budget} Tgas");
    }
    Ok(())
}
