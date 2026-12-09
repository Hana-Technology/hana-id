//! The differential test (docs/passkey-spec.md "Tests": "one generator feeds the same inputs to the contract's
//! parsing code (built natively) and to the TypeScript verifier, and any disagreement on accept or refuse fails").
//!
//! The generator is `packages/core/test/passkey-diff.ts`: it writes inputs, and next to each the TypeScript
//! verifier's verdict. The fixed corpus is `packages/core/test/vectors/passkey-diff-v1.json` (the TypeScript tests
//! hold it current with the generator and the verifier). This test gives every input to the contract's code and
//! compares. For a longer run, write a larger corpus and point this test at it:
//!
//! ```text
//! PASSKEY_DIFF_OUT=/tmp/diff.json PASSKEY_DIFF_CASES=200000 PASSKEY_DIFF_SEED=7 pnpm --filter @hana-id/core test passkey-diff
//! PASSKEY_DIFF_CORPUS=/tmp/diff.json cargo test webauthn::differential
//! ```
//!
//! `pnpm verify --full` does that with 40,000 cases (its step `passkey-diff`; `PASSKEY_DIFF` in scripts/verify.mjs
//! names this file's test in full, and scripts/test/verify.test.ts fails if the name here changes).

use std::collections::{BTreeMap, HashMap};

use near_sdk::serde_json::{self, Value};

use super::support::*;
use crate::webauthn::*;

// Both sides refuse an input with two faults, but each may name another of the two: a refusal code is normative
// only for an input with ONE fault (docs/passkey-spec.md "What the contract verifies"). The known ways, and the only
// ones this test lets pass (three of them are a matter of order; the fourth is one fault named differently, for an
// input the contract's own storage cannot produce):

/// 1. Refusals of the contract's check 2 for an ordinary proof (the record, and the signature's size for the
///    record's algorithm). The TypeScript verifier reads the record after checks 3 to 6 (its caller fetches it from
///    the chain), so with one of these faults AND a fault of checks 3 to 6 the two sides name different ones.
const CHECK_2: [&str; 3] = ["no_record", "record_mismatch", "sig_size"];
/// 2. An `expires_at_ms` beyond 2^53 − 1 (the corpus marks it `far`). The TypeScript verifier cannot hold it in a
///    number and refuses it as it reads the field ("too far ahead"); the contract reads all 8 bytes and refuses it at
///    check 3, after everything the proof's later bytes and check 2 can be refused for.
const AFTER_THE_END_TIME: [&str; 9] =
    ["auth_data_size", "client_data_size", "sig_size", "sig_range", "sig_high_s", "proof_truncated", "proof_trailing", "no_record", "record_mismatch"];
// 3. A text that is not ASCII and is over 4,096 BYTES but not over 4,096 characters: the contract counts bytes ("too
//    long"), the TypeScript verifier UTF-16 units, so it goes on and refuses the character ("not base64url").
const CHECKS_3_TO_6: [&str; 14] = [
    "expired",
    "expires_too_far",
    "reserved_not_zero",
    "client_data_utf8",
    "client_data_json",
    "client_data_type",
    "client_data_challenge",
    "client_data_origin",
    "client_data_cross_origin",
    "client_data_top_origin",
    "rp_id_hash",
    "user_not_present",
    "user_not_verified",
    "backup_flags",
];

/// 4. An ordinary proof whose record is an ES256 key with every byte of the rule right and an X on no point of the
///    curve. A record is written only from a registering proof's key, which is checked to be on the curve, so only
///    a reader other than the contract's storage can hand one in (the corpus holds one such record). The TypeScript
///    verifier checks a record against the whole key rule and answers `record_mismatch`. The contract checks the
///    record's bytes and leaves "on the curve" to the signature check (`record_key_in_form`: the curve check costs
///    twice a verification, on every sign-in), which no signature passes: it answers `signature_invalid`, or the
///    signature's own fault of form when it has one. Both refuse; nothing is verified under such a key.
const AFTER_AN_OFF_CURVE_RECORD: [&str; 4] = ["signature_invalid", "sig_size", "sig_range", "sig_high_s"];

/// Whether `text` is an ordinary proof whose record is such a key, filed under its own fingerprint.
fn names_an_off_curve_record(text: &str, records: &HashMap<([u8; 32], [u8; 32]), PasskeyKey>) -> bool {
    let Ok(Proof { form: Form::Ordinary { cred, key_id }, .. }) = decode(text) else {
        return false;
    };
    records.get(&(cred, key_id)).is_some_and(|key| key.alg == ALG_ES256 && key.id() == key_id && key_problem(key.alg, &key.key) == Some(Refusal::KeyNotOnCurve))
}

#[test]
fn the_contract_and_the_typescript_verifier_agree_on_every_input_of_the_corpus() {
    let fixed = std::env::var("PASSKEY_DIFF_CORPUS").is_err();
    let path = std::env::var("PASSKEY_DIFF_CORPUS").map(std::path::PathBuf::from).unwrap_or_else(|_| diff_corpus_path());
    let text = std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
    let file: Value = serde_json::from_str(&text).expect("the corpus");
    assert_eq!(file["version"].as_u64(), Some(1));
    let now_ms = file["context"]["now_ms"].as_u64().expect("now_ms");
    let origins = origins_of(&file["context"]);
    let records = records_of(&file);
    let cases = list(&file, "cases");

    let mut wrong = Vec::new();
    let mut verdicts: BTreeMap<String, usize> = BTreeMap::new();
    let (mut accepted, mut order, mut off_curve) = (0usize, 0usize, 0usize);
    for (i, case) in cases.iter().enumerate() {
        let now = case.get("now_ms").and_then(Value::as_u64).unwrap_or(now_ms);
        fresh();
        let got = verify(s(case, "proof"), now, &origins, |cred, key_id| records.get(&(*cred, *key_id)).cloned());
        let ts = s(case, "verdict");
        *verdicts.entry(ts.to_string()).or_default() += 1;
        match (&got, ts) {
            (Ok(v), "ok") => {
                accepted += 1;
                let same = v.sub == s(case, "sub")
                    && v.aud == s(case, "aud")
                    && v.nonce_text() == s(case, "nonce")
                    && v.rp_id == s(case, "rp_id")
                    && v.origin == s(case, "origin")
                    && hex(&v.cred) == s(case, "cred")
                    && Some(v.registering) == case["registering"].as_bool()
                    && Some(v.backup_eligible) == case["backup_eligible"].as_bool()
                    && Some(v.backed_up) == case["backed_up"].as_bool();
                if !same {
                    wrong.push(format!("#{i} ({}): both accept, as different things: {v:?}", s(case, "what")));
                }
            }
            (Err(refusal), code) if refusal.code() == code => {}
            // Both refuse, each naming another fault of an input with two: only in the three known ways. Then the
            // fourth: the record that is on no point of the curve.
            (Err(refusal), code) if CHECK_2.contains(&refusal.code()) && CHECKS_3_TO_6.contains(&code) => order += 1,
            (Err(refusal), "expires_too_far") if case["far"].as_bool() == Some(true) && AFTER_THE_END_TIME.contains(&refusal.code()) => order += 1,
            (Err(Refusal::TextTooLong), "text_base64") if !s(case, "proof").is_ascii() && s(case, "proof").chars().count() <= MAX_PROOF_BYTES => order += 1,
            (Err(refusal), "record_mismatch") if AFTER_AN_OFF_CURVE_RECORD.contains(&refusal.code()) && names_an_off_curve_record(s(case, "proof"), &records) => off_curve += 1,
            (got, ts) => wrong.push(format!("#{i} ({}): the contract says {}, the TypeScript verifier {ts}: {}", s(case, "what"), code_of(got), s(case, "proof"))),
        }
    }
    assert!(wrong.is_empty(), "{} of {} disagree:\n{}", wrong.len(), cases.len(), wrong.iter().take(20).cloned().collect::<Vec<_>>().join("\n"));
    println!("differential corpus {}: {} cases, {accepted} accepted by both, {order} named differently for the order of checks, {off_curve} for a record on no point of the curve; verdicts {verdicts:?}", path.display(), cases.len());

    if fixed {
        // The fixed corpus is worth its name: more than a thousand inputs, hundreds of them accepted, every refusal
        // a single proof can meet reached.
        assert!(cases.len() >= 1000, "{} cases", cases.len());
        assert!(accepted >= 250, "{accepted} accepted");
        assert!(order * 20 <= cases.len(), "{order} of {} named differently", cases.len());
        // (All but one: a key of the wrong length, since a proof's key is read at its one length. `record_mismatch`
        // is reached on the TypeScript side only, by the fourth difference above, which the corpus must hold.)
        let missing: Vec<&str> = Refusal::ALL.iter().map(|r| r.code()).filter(|c| !verdicts.contains_key(*c) && *c != "key_length").collect();
        assert!(missing.is_empty(), "the corpus never reaches {missing:?}");
        assert!(off_curve >= 1, "the corpus has no proof under the record that is on no point of the curve");
    }
}
