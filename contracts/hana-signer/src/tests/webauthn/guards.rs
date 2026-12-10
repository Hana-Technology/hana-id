//! What must stay true around the module: its refusal texts are the TypeScript side's and no other text of the
//! contract, and (until piece 3 of docs/passkey-spec.md's build plan) nothing in the contract reaches it.

use std::collections::BTreeMap;

use super::support::*;
use crate::webauthn::*;

/// `code: 'message',` lines of the `MESSAGES` table in `packages/core/src/passkey/errors.ts`.
fn ts_messages() -> BTreeMap<String, String> {
    let text = ts_errors_text();
    let start = text.find("const MESSAGES").expect("the MESSAGES table");
    let table = &text[start..start + text[start..].find("\n};").expect("the table's end")];
    let mut out = BTreeMap::new();
    for line in table.lines().skip(1) {
        let line = line.trim();
        let (code, rest) = line.split_once(": '").unwrap_or_else(|| panic!("an unexpected line in MESSAGES: {line}"));
        let message = rest.strip_suffix("',").unwrap_or_else(|| panic!("an unexpected line in MESSAGES: {line}"));
        assert!(!message.contains('\\') && !message.contains('\''), "an escape in {line}");
        assert!(out.insert(code.to_string(), message.to_string()).is_none(), "{code} twice");
    }
    out
}

#[test]
fn every_refusal_has_the_typescript_sides_code_and_message() {
    let ts = ts_messages();
    assert_eq!(Refusal::ALL.len(), 38);
    let mut codes = std::collections::BTreeSet::new();
    for refusal in Refusal::ALL {
        assert!(codes.insert(refusal.code()), "{} twice", refusal.code());
        assert_eq!(ts.get(refusal.code()).map(String::as_str), Some(refusal.message()), "{}", refusal.code());
        assert!(refusal.code().bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_'));
    }
    // The codes only the TypeScript side has: the page's DER conversion, the caller's own expectations (the
    // contract's existing checks of `aud` and `nonce` after the funnel), and its builders' inputs.
    let only_ts: Vec<&str> = ts.keys().map(String::as_str).filter(|c| !codes.contains(c)).collect();
    assert_eq!(only_ts, ["aud_mismatch", "input_invalid", "nonce_mismatch", "sig_der"]);
}

#[test]
fn the_refusal_texts_are_fixed_plain_and_carry_no_value() {
    let mut by_message: BTreeMap<&str, Vec<&str>> = BTreeMap::new();
    for refusal in Refusal::ALL {
        let message = refusal.message();
        assert!(message.len() >= 10 && message.len() <= 70, "{message}");
        assert!(message.is_ascii() && !message.contains(['{', '}', '%', '"', '\n']), "{message}");
        by_message.entry(message).or_default().push(refusal.code());
    }
    // One text for one cause, but the two ways of saying "inside a frame".
    let shared: Vec<&Vec<&str>> = by_message.values().filter(|codes| codes.len() > 1).collect();
    assert_eq!(shared, [&vec!["client_data_cross_origin", "client_data_top_origin"]]);
}

/// Every string literal of a Rust source: a rough reader (it also takes a quoted run inside a comment), which only
/// makes the check below stricter.
fn string_literals(source: &str) -> Vec<String> {
    let bytes = source.as_bytes();
    let mut out = Vec::new();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'"' {
            let mut j = i + 1;
            let mut text = Vec::new();
            while j < bytes.len() && bytes[j] != b'"' && bytes[j] != b'\n' {
                if bytes[j] == b'\\' && j + 1 < bytes.len() {
                    j += 1;
                }
                text.push(bytes[j]);
                j += 1;
            }
            if j < bytes.len() && bytes[j] == b'"' {
                out.push(String::from_utf8_lossy(&text).into_owned());
            }
            i = j + 1;
        } else {
            i += 1;
        }
    }
    out
}

/// The contract's other sources (everything but this module and the tests).
fn other_sources() -> Vec<(String, String)> {
    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let mut out = Vec::new();
    for entry in std::fs::read_dir(&dir).expect("src/") {
        let name = entry.expect("an entry").file_name().into_string().expect("a file name");
        if name.ends_with(".rs") && !matches!(name.as_str(), "webauthn.rs" | "tests.rs" | "test_rsa.rs") {
            out.push((name.clone(), source_text(&name)));
        }
    }
    assert!(out.len() >= 12, "{} sources", out.len());
    out
}

#[test]
fn no_passkey_refusal_text_is_or_contains_or_is_inside_another_text_of_the_contract() {
    // The API counts a contract refusal as a passkey verifier refusal by its text (docs/passkey-spec.md "To confirm"
    // 26, apps/api/src/passkey/signer-panics.ts): a passkey text that repeated an existing panic, or held one, or sat
    // inside one, would be counted wrongly one way or the other.
    let sources = other_sources();
    let mut literals = 0;
    let mut clashes = std::collections::BTreeSet::new();
    for (name, source) in &sources {
        for literal in string_literals(source) {
            // Texts a person would read. (Shorter literals are keys, prefixes and field names.)
            if literal.len() < 6 {
                continue;
            }
            literals += 1;
            for refusal in Refusal::ALL {
                let message = refusal.message();
                if literal.contains(message) {
                    clashes.insert(format!("{name}: {literal:?} holds the passkey text {message:?}"));
                }
                if literal.len() >= 10 && literal.contains(' ') && message.contains(literal.as_str()) {
                    clashes.insert(format!("{name}: the passkey text {message:?} holds {literal:?}"));
                }
            }
        }
    }
    assert!(clashes.is_empty(), "{}", clashes.into_iter().collect::<Vec<_>>().join("\n"));
    assert!(literals > 300, "{literals} literals read");
    // The one short text the API also treats as the contract's own (`SHORT_KNOWN_PANICS`).
    for refusal in Refusal::ALL {
        assert!(!refusal.message().contains("Paused"), "{}", refusal.message());
    }
    // The reader does find the contract's panics.
    let all: Vec<String> = sources.iter().flat_map(|(_, source)| string_literals(source)).collect();
    for known in ["Paused", "Invalid token signature", "Invalid aud", "Session expiry must be within 7 days"] {
        assert!(all.iter().any(|l| l == known), "{known}");
    }
}

#[test]
fn the_module_writes_its_refusals_as_values_not_as_panics() {
    // `Refusal::message` is the only place a refusal text is written, and it is a plain `match`: the API's list of
    // the contract's panic texts (apps/api/scripts/signer-panics.ts reads `panic!("…")`, `expect("…")`, `Err("…")`,
    // `assert!(…, "…")` and the like) must not pick any up before piece 3 decides which panic with which text.
    let source = source_text("webauthn.rs");
    assert!(!source.contains("#[cfg(test)]"), "the module holds no tests: they are in src/tests/webauthn/");
    for forbidden in ["panic!(", "panic_str(", ".expect(", ".unwrap()", "unreachable!(", "assert!(", "assert_eq!(", "require!(", "todo!(", "unimplemented!(", "Err(\"", "ok_or(\"", "map_err(|_| \""] {
        assert!(!source.contains(forbidden), "webauthn.rs has {forbidden}");
    }
    // No indexing that could go out of range is left to chance either: the fuzz properties run every path, and
    // here, at least, no `unsafe`.
    assert!(!source.contains("unsafe"));
}

#[test]
fn one_funnel_reaches_the_verifier_and_the_module_holds_no_state() {
    // Piece 3 wired the module in. What must stay true: one place calls the verifier (`passkeys.rs`
    // `verify_passkey`), two places call that (`verify_session_proof`, which only the session opener calls, and since
    // layout v7 `verify_account_proof`, which refuses a registering proof and which `retire.rs` calls once, for
    // `retire_root` and `cancel_retire_root`, and `links.rs` three times: for the account's proof of `link_identity`
    // (never the new identity's, which stays a token) and for the actor of `cancel_link` and `unlink_identity`). So a
    // passkey proof can be accepted nowhere else, whatever is added later, without this test being changed.
    let code_of = |source: &str| source.lines().filter(|line| !line.trim_start().starts_with("//")).collect::<Vec<_>>().join("\n");
    for (name, source) in other_sources() {
        let code = code_of(&source);
        let expect = |needle: &str, count: usize| assert_eq!(code.matches(needle).count(), count, "{name}: {needle}");
        expect("webauthn::verify(", usize::from(name == "passkeys.rs"));
        // Its definition and its two calls, all in passkeys.rs.
        expect("verify_passkey(", if name == "passkeys.rs" { 3 } else { 0 });
        expect("verify_account_proof(", match name.as_str() {
            "passkeys.rs" => 1, // the definition
            "retire.rs" => 1,   // removal_actor, shared by retire_root and cancel_retire_root
            "links.rs" => 3,    // link_identity (the account's proof only), cancel_link, unlink_identity (D1013, option A)
            _ => 0,
        });
        expect("verify_session_proof(", match name.as_str() {
            "passkeys.rs" => 1, // the definition
            "sessions.rs" => 1, // open_session
            _ => 0,
        });
        // The record is written in one place and deleted nowhere.
        expect("passkeys.insert(", usize::from(name == "passkeys.rs"));
        for forbidden in ["passkeys.remove(", "passkeys.set(", "passkeys.get_mut(", "passkeys.entry(", "rsa_passkey_list.remove(", "rsa_passkey_counts.remove("] {
            expect(forbidden, 0);
        }
        expect("record_passkey(", match name.as_str() {
            "passkeys.rs" => 1,
            "sessions.rs" => 1,
            _ => 0,
        });
    }
    let source = source_text("webauthn.rs");
    for forbidden in ["#[near", "near_bindgen", "storage_", "env::state", "LookupMap", "IterableMap", "Promise", "env::log", "env::block", "env::predecessor", "env::signer", "env::current_account"] {
        assert!(!source.contains(forbidden), "webauthn.rs has {forbidden}: it must hold no state and export no method");
    }
    // The only host functions it calls.
    let calls: std::collections::BTreeSet<&str> = source.match_indices("env::").map(|(i, _)| source[i + 5..].split('(').next().unwrap()).filter(|name| !name.contains(';')).collect();
    assert_eq!(calls.into_iter().collect::<Vec<_>>(), ["p256_verify", "sha256_array"]);
}
