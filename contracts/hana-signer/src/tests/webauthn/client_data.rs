//! The browser's statement, clientDataJSON (check 5): the exact grammar, by cases, by a generator of JSON documents
//! whose verdict is known by construction, and against `serde_json` (nothing it refuses is accepted).

use near_sdk::serde_json::{self, Value};

use super::support::*;
use crate::webauthn::*;

const CHALLENGE: &str = "niTIPIdGIXpqZQGBEF6rg34yomDjtmY_aWPAU4axcVQ";
const ORIGIN: &str = "https://auth.example";

fn origins() -> Vec<(String, String)> {
    vec![("auth.example".into(), ORIGIN.into()), ("localhost".into(), "http://localhost:8788".into())]
}

/// The verdict on a statement: the address it names, or the refusal's code.
fn check(text: &[u8]) -> Result<String, &'static str> {
    check_client_data(text, CHALLENGE, &origins()).map_err(Refusal::code)
}

fn parse(text: &str) -> Result<ClientData, &'static str> {
    parse_client_data(text.as_bytes()).map_err(Refusal::code)
}

fn standard(more: &str) -> String {
    format!(r#"{{"type":"webauthn.get","challenge":"{CHALLENGE}","origin":"{ORIGIN}","crossOrigin":false{more}}}"#)
}

fn string(text: &str) -> StringField {
    StringField::Str(text.to_string())
}

#[test]
fn a_browsers_statement_is_accepted_and_its_address_returned() {
    assert_eq!(check(standard("").as_bytes()), Ok(ORIGIN.to_string()));
    assert_eq!(
        parse(&standard("")),
        Ok(ClientData { type_: string("webauthn.get"), challenge: string(CHALLENGE), origin: string(ORIGIN), cross_origin: CrossOrigin::False, top_origin_present: false })
    );
    // As Chromium writes it, with its note to verifiers; as Safari writes it, without crossOrigin.
    assert_eq!(check(standard(r#","other_keys_can_be_added_here":"do not compare clientDataJSON against a template. See https://goo.gl/yabPex""#).as_bytes()), Ok(ORIGIN.to_string()));
    assert_eq!(check(format!(r#"{{"type":"webauthn.get","challenge":"{CHALLENGE}","origin":"{ORIGIN}"}}"#).as_bytes()), Ok(ORIGIN.to_string()));
    // The second pair's address.
    assert_eq!(check(format!(r#"{{"type":"webauthn.get","challenge":"{CHALLENGE}","origin":"http://localhost:8788"}}"#).as_bytes()), Ok("http://localhost:8788".to_string()));
}

#[test]
fn the_grammar_accepts_exactly_json_objects_in_utf8() {
    let accepted = [
        "{}",
        " \t\r\n{ \t\r\n} \t\r\n",
        r#"{"a":null,"b":true,"c":false,"d":0,"e":-0,"f":1.5,"g":-1.5e+10,"h":1E-2,"i":"","j":[],"k":{}}"#,
        r#"{"a":[1,[2,[3,[4,[5,[6,[7]]]]]]]}"#,
        r#"{"a":{"a":{"a":{"a":{"a":{"a":{"a":{}}}}}}}}"#,
        r#"{"":""}"#,
        r#"{"a":"\"\\\/\b\f\n\r\t\u0000\u001fé😀😀￿"}"#,
        r#"{"a":123456789012345678901234567890123456789012345678901234567890.5e99999}"#,
        r#"{"a":1,"a":2,"a":[]}"#,
        "{\"a\":\"é漢😀\u{7f}\u{80}\u{2028}\"}",
        r#"{"x":{"type":1,"type":2,"origin":3,"origin":4}}"#,
    ];
    for text in accepted {
        assert!(parse(text).is_ok(), "{text}");
        assert!(serde_json::from_str::<Value>(text).is_ok() || text.contains("e99999"), "{text}");
    }

    let refused = [
        // Not an object, or not one value.
        "",
        " ",
        "null",
        "true",
        "1",
        "\"a\"",
        "[]",
        "[{}]",
        "{}{}",
        "{} {}",
        "{},",
        "{}x",
        "{}\0",
        "{",
        "}",
        "{]",
        // Whitespace that is not JSON's.
        "{}\u{c}",
        "\u{b}{}",
        "{}\u{a0}",
        "{}\u{feff}",
        "{\u{feff}}",
        "{}\u{2028}",
        "{\u{c}}",
        // Members.
        r#"{"a"}"#,
        r#"{"a":}"#,
        r#"{"a" 1}"#,
        r#"{:1}"#,
        r#"{a:1}"#,
        r#"{'a':1}"#,
        r#"{1:1}"#,
        r#"{"a":1,}"#,
        r#"{,"a":1}"#,
        r#"{"a":1,,"b":2}"#,
        r#"{"a":1 "b":2}"#,
        r#"{"a":1;"b":2}"#,
        r#"{"a":1"#,
        r#"{"a":[1,]}"#,
        r#"{"a":[,1]}"#,
        r#"{"a":[1 2]}"#,
        r#"{"a":[1}"#,
        r#"{"a":{"b":1]}"#,
        r#"{"a":{1}}"#,
        // A key that is not a string, at any depth.
        r#"{"a":{1:1}}"#,
        r#"{"a":{null:1}}"#,
        r#"{"a":{true:1}}"#,
        r#"{"a":{[]:1}}"#,
        r#"{"a":{{}:1}}"#,
        r#"{"a":{b:1}}"#,
        r#"{"a":{'b':1}}"#,
        r#"{"a":[{1:1}]}"#,
        r#"{"a":{"b":{"c":{2:3}}}}"#,
        r#"{null:1}"#,
        r#"{[]:1}"#,
        r#"{{}:1}"#,
        // Literals.
        r#"{"a":nul}"#,
        r#"{"a":Null}"#,
        r#"{"a":TRUE}"#,
        r#"{"a":truee}"#,
        r#"{"a":fals}"#,
        r#"{"a":undefined}"#,
        r#"{"a":NaN}"#,
        r#"{"a":Infinity}"#,
        r#"{"a":-Infinity}"#,
        // Numbers.
        r#"{"a":01}"#,
        r#"{"a":-01}"#,
        r#"{"a":00}"#,
        r#"{"a":+1}"#,
        r#"{"a":-}"#,
        r#"{"a":.5}"#,
        r#"{"a":1.}"#,
        r#"{"a":1.e5}"#,
        r#"{"a":1e}"#,
        r#"{"a":1e+}"#,
        r#"{"a":1e-}"#,
        r#"{"a":1e1.5}"#,
        r#"{"a":0x10}"#,
        r#"{"a":1_000}"#,
        r#"{"a":1 2}"#,
        r#"{"a":--1}"#,
        r#"{"a":1e++1}"#,
        // Strings.
        r#"{"a":"}"#,
        r#"{"a":"\"}"#,
        r#"{"a":"\x41"}"#,
        r#"{"a":"\a"}"#,
        r#"{"a":"\'"}"#,
        r#"{"a":"\0"}"#,
        r#"{"a":"\u"}"#,
        r#"{"a":"\u12"}"#,
        r#"{"a":"\u123g"}"#,
        r#"{"a":"\U0041"}"#,
        r#"{"a":"\u{41}"}"#,
        r#"{"a":"\uD800"}"#,
        r#"{"a":"\uDBFF"}"#,
        r#"{"a":"\uDC00"}"#,
        r#"{"a":"\uDFFF"}"#,
        r#"{"a":"\uD800\uD800"}"#,
        r#"{"a":"\uD800A"}"#,
        r#"{"a":"\uD800x\uDC00"}"#,
        r#"{"a":"\uD800 \uDC00"}"#,
        r#"{"a":"\uDC00\uD800"}"#,
        r#"{"a":"\uD83D\n\uDE00"}"#,
        // A surrogate escape next to the raw character whose half it would be: an escape pairs only with an escape.
        r#"{"a":"\uD83D😀"}"#,
        r#"{"a":"😀\uDE00"}"#,
        r#"{"\uD83D😀":1}"#,
        r#"{"😀\uDE00":1}"#,
        r#"{"\uD800":1}"#,
        r#"{"\uDC00":1}"#,
        "{\"a\":\"\n\"}",
        "{\"a\":\"\t\"}",
        "{\"a\":\"\0\"}",
        "{\"a\":\"\u{1f}\"}",
        "{\"a\n\":1}",
        // Comments and other extensions.
        r#"{"a":1/*x*/}"#,
        r#"{"a":1}//x"#,
        r#"{"a":1,#x
        "b":2}"#,
        // Depth: nine levels, the outer object included.
        r#"{"a":[1,[2,[3,[4,[5,[6,[7,[8]]]]]]]]}"#,
        r#"{"a":{"a":{"a":{"a":{"a":{"a":{"a":{"a":{}}}}}}}}}"#,
        r#"{"a":[[[[[[[{}]]]]]]]}"#,
    ];
    for text in refused {
        assert_eq!(parse(text), Err("client_data_json"), "{text:?}");
    }
    assert_eq!(CLIENT_DATA_MAX_DEPTH, 8);
}

#[test]
fn the_bytes_are_utf8_without_a_byte_order_mark_and_at_most_1024() {
    let good = standard("");
    assert_eq!(check(&[&[0xef, 0xbb, 0xbf][..], good.as_bytes()].concat()), Err("client_data_utf8"));
    // Not UTF-8, inside a string that is never read: a stray continuation byte, a cut character, an overlong slash,
    // a surrogate written as UTF-8 (CESU-8), a code point beyond U+10FFFF, UTF-16.
    for bad in [&[0x80u8][..], &[0xc3], &[0xe2, 0x82], &[0xc0, 0xaf], &[0xed, 0xa0, 0x80], &[0xed, 0xb0, 0x80], &[0xf4, 0x90, 0x80, 0x80], &[0xf8, 0x88, 0x80, 0x80, 0x80], &[0xff], &[0xfe]] {
        let good = standard("");
        let text = [&good.as_bytes()[..good.len() - 1], b",\"x\":\"", bad, b"\"}"].concat();
        assert_eq!(check(&text), Err("client_data_utf8"), "{bad:02x?}");
    }
    // UTF-16: with its byte-order mark it is not UTF-8; without, its zero bytes are not JSON.
    let utf16: Vec<u8> = standard("").encode_utf16().flat_map(u16::to_le_bytes).collect();
    assert_eq!(check(&utf16), Err("client_data_json"));
    assert_eq!(check(&[&[0xff, 0xfe][..], &utf16].concat()), Err("client_data_utf8"));

    // The size, before anything is read.
    let padded = |len: usize| {
        let base = standard(",\"x\":\"\"");
        standard(&format!(",\"x\":\"{}\"", "a".repeat(len - base.len())))
    };
    assert_eq!(padded(1024).len(), 1024);
    assert_eq!(check(padded(1024).as_bytes()), Ok(ORIGIN.to_string()));
    assert_eq!(check(padded(1025).as_bytes()), Err("client_data_size"));
    assert_eq!(check(&vec![b'{'; 1025]), Err("client_data_size"));
    assert_eq!(check(&vec![0xff; 1025]), Err("client_data_size"));
    assert_eq!(check(&[]), Err("client_data_json"));
    assert_eq!(CLIENT_DATA_MAX_BYTES, 1024);
}

#[test]
fn the_five_known_fields_are_checked_in_order_and_by_value() {
    let with = |ty: &str, challenge: &str, origin: &str, more: &str| format!(r#"{{"type":{ty},"challenge":{challenge},"origin":{origin}{more}}}"#);
    let q = |text: &str| format!("\"{text}\"");
    let (ty, ch, or) = (q("webauthn.get"), q(CHALLENGE), q(ORIGIN));
    assert_eq!(check(with(&ty, &ch, &or, "").as_bytes()), Ok(ORIGIN.to_string()));

    // type: the string "webauthn.get", nothing else. A registration statement is not a sign-in.
    for bad in [r#""webauthn.create""#, r#""webauthn.get ""#, r#""Webauthn.get""#, r#""""#, "null", "1", "true", r#"["webauthn.get"]"#, r#"{"type":"webauthn.get"}"#] {
        assert_eq!(check(with(bad, &ch, &or, "").as_bytes()), Err("client_data_type"), "type {bad}");
    }
    assert_eq!(check(format!(r#"{{"challenge":{ch},"origin":{or}}}"#).as_bytes()), Err("client_data_type"));

    // challenge: the expected text, exactly.
    let padded = q(&format!("{CHALLENGE}="));
    let upper = q(&CHALLENGE.to_uppercase());
    let std_alphabet = q(&CHALLENGE.replace('_', "/"));
    let listed = format!("[{ch}]");
    for bad in [padded.as_str(), upper.as_str(), std_alphabet.as_str(), r#""""#, "null", "0", listed.as_str()] {
        assert_eq!(check(with(&ty, bad, &or, "").as_bytes()), Err("client_data_challenge"), "challenge {bad}");
    }
    assert_eq!(check(format!(r#"{{"type":{ty},"origin":{or}}}"#).as_bytes()), Err("client_data_challenge"));

    // origin: a string on the list, byte for byte.
    for bad in [
        r#""https://auth.example/""#,
        r#""https://auth.example:443""#,
        r#""https://AUTH.example""#,
        r#""http://auth.example""#,
        r#""https://auth.example.evil.example""#,
        r#""https://evil.example""#,
        r#""https://auth.example ""#,
        r#""auth.example""#,
        r#""null""#,
        r#""""#,
        "null",
        r#"["https://auth.example"]"#,
        r#""android:apk-key-hash:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA""#,
    ] {
        assert_eq!(check(with(&ty, &ch, bad, "").as_bytes()), Err("client_data_origin"), "origin {bad}");
    }
    assert_eq!(check(format!(r#"{{"type":{ty},"challenge":{ch}}}"#).as_bytes()), Err("client_data_origin"));
    // The passkey domain is not an address: the list's second column only.
    assert_eq!(check_client_data(with(&ty, &ch, "\"auth.example\"", "").as_bytes(), CHALLENGE, &origins()).map_err(Refusal::code), Err("client_data_origin"));
    assert_eq!(check_client_data(with(&ty, &ch, &or, "").as_bytes(), CHALLENGE, &[]).map_err(Refusal::code), Err("client_data_origin"));

    // crossOrigin: absent or the literal false.
    assert_eq!(check(with(&ty, &ch, &or, r#","crossOrigin":false"#).as_bytes()), Ok(ORIGIN.to_string()));
    assert_eq!(check(with(&ty, &ch, &or, r#","crossOrigin" : false "#).as_bytes()), Ok(ORIGIN.to_string()));
    for bad in ["true", "null", "0", r#""false""#, r#""""#, "[]", "[false]", "{}"] {
        assert_eq!(check(with(&ty, &ch, &or, &format!(r#","crossOrigin":{bad}"#)).as_bytes()), Err("client_data_cross_origin"), "crossOrigin {bad}");
    }

    // topOrigin: absent. Any value means the passkey was used inside a frame.
    for bad in [r#""https://auth.example""#, "null", "false", r#""""#, "0", "[]"] {
        assert_eq!(check(with(&ty, &ch, &or, &format!(r#","topOrigin":{bad}"#)).as_bytes()), Err("client_data_top_origin"), "topOrigin {bad}");
    }

    // The order of the checks: type, challenge, origin, crossOrigin, topOrigin.
    let all_wrong = r#"{"type":"webauthn.create","challenge":"x","origin":"https://evil.example","crossOrigin":true,"topOrigin":"x"}"#;
    assert_eq!(check(all_wrong.as_bytes()), Err("client_data_type"));
    assert_eq!(check(all_wrong.replace("webauthn.create", "webauthn.get").as_bytes()), Err("client_data_challenge"));
    assert_eq!(check(all_wrong.replace("webauthn.create", "webauthn.get").replace("\"x\",\"origin", &format!("\"{CHALLENGE}\",\"origin")).as_bytes()), Err("client_data_origin"));
    let cross = standard(r#","topOrigin":"x""#).replace("false", "true");
    assert_eq!(check(cross.as_bytes()), Err("client_data_cross_origin"));
    assert_eq!(check(standard(r#","topOrigin":"x""#).as_bytes()), Err("client_data_top_origin"));
    // The grammar comes before all of them: a fault after the last known field refuses the whole.
    assert_eq!(check(format!("{all_wrong},").as_bytes()), Err("client_data_json"));
}

#[test]
fn keys_and_values_are_compared_after_their_escapes_are_decoded() {
    // A known key written with escapes is that key.
    let escaped = format!(r#"{{"type":"webauthn.get","challenge":"{CHALLENGE}","origin":"https:\/\/auth.example","crossOrigin":false}}"#);
    assert_eq!(check(escaped.as_bytes()), Ok(ORIGIN.to_string()));
    // So it counts as a repeat of it, and a `topOrigin` hidden behind an escape is found.
    for (repeat, value) in [("\\u0074ype", "\"webauthn.get\""), ("ty\\u0070e", "\"webauthn.create\""), ("challeng\\u0065", "\"x\""), ("\\u006Frigin", "\"https://evil.example\""), ("crossOrigi\\u006e", "false")] {
        assert_eq!(check(standard(&format!(",\"{repeat}\":{value}")).as_bytes()), Err("client_data_json"), "{repeat}");
    }
    assert_eq!(check(standard(r#","topOrigin":"https://evil.example""#).as_bytes()), Err("client_data_top_origin"));
    // A value written with escapes is its value: "webauthn.get" in any spelling, and nothing that only looks like it.
    let spelled = standard("").replace("webauthn.get", "\\u0077ebauthn\\u002eget");
    assert_eq!(check(spelled.as_bytes()), Ok(ORIGIN.to_string()));
    let not_it = standard("").replace("webauthn.get", "webauthn\\u002Fget");
    assert_eq!(check(not_it.as_bytes()), Err("client_data_type"));
    // Keys that differ in case, or by a space, a zero byte or a zero-width space, are unknown keys: any number, any
    // value.
    let unknown = standard(&format!(
        r#","Type":"webauthn.create","TYPE":1,"origin ":"https://evil.example","toporigin":"x","crossorigin":true,"type\u0000":"x","challenge{}":"x""#,
        '\u{200b}'
    ));
    assert_eq!(check(unknown.as_bytes()), Ok(ORIGIN.to_string()));
}

#[test]
fn a_known_field_appears_at_most_once_in_the_outer_object() {
    let challenge = format!("\"{CHALLENGE}\"");
    let fields = [("type", "\"webauthn.get\""), ("challenge", challenge.as_str()), ("origin", "\"https://auth.example\""), ("crossOrigin", "false")];
    // The same value twice, another value first, another value last, a value of another kind: all refused, since
    // which of two a reader takes is that reader's habit.
    for (name, value) in fields {
        for other in [value, "\"x\"", "null", "{}", "[]"] {
            assert_eq!(check(standard(&format!(",\"{name}\":{other}")).as_bytes()), Err("client_data_json"), "{name} again as {other}");
            let first = standard("").replacen('{', &format!("{{\"{name}\":{other},"), 1);
            assert_eq!(check(first.as_bytes()), Err("client_data_json"), "{name} first as {other}");
        }
    }
    assert_eq!(check(standard(r#","topOrigin":"a","topOrigin":"b""#).as_bytes()), Err("client_data_json"));
    // Inside a nested object the same names mean nothing, any number of times.
    assert_eq!(check(standard(r#","x":{"type":"webauthn.create","type":1,"origin":"https://evil.example","topOrigin":"x","crossOrigin":true}"#).as_bytes()), Ok(ORIGIN.to_string()));
    assert_eq!(check(standard(r#","x":[{"challenge":"x","challenge":"y"}]"#).as_bytes()), Ok(ORIGIN.to_string()));
}

// ===================================================================================================================
// A generator of JSON documents whose verdict is known by construction
// ===================================================================================================================

#[derive(Clone, Debug)]
enum J {
    Null,
    Bool(bool),
    /// A number, already as its text.
    Num(String),
    Str(String),
    Arr(Vec<J>),
    Obj(Vec<(String, J)>),
}

const KNOWN: [&str; 5] = ["type", "challenge", "origin", "crossOrigin", "topOrigin"];

/// How many levels of arrays and objects a value has (a scalar has none).
fn depth(j: &J) -> usize {
    match j {
        J::Arr(items) => 1 + items.iter().map(depth).max().unwrap_or(0),
        J::Obj(members) => 1 + members.iter().map(|(_, v)| depth(v)).max().unwrap_or(0),
        _ => 0,
    }
}

fn random_text(rng: &mut Rng) -> String {
    let len = rng.int(0, 6);
    (0..len)
        .map(|_| match rng.int(0, 9) {
            0 => char::from_u32(rng.int(0, 0x1f) as u32).unwrap(),
            1 => *rng.pick(&['"', '\\', '/', '\u{7f}']),
            2 => char::from_u32(rng.int(0x80, 0x7ff) as u32).unwrap(),
            3 => {
                let (low, high) = (rng.int(0x800, 0xd7ff), rng.int(0xe000, 0xffff));
                char::from_u32(if rng.chance(50) { low } else { high } as u32).unwrap()
            }
            4 => char::from_u32(rng.int(0x10000, 0x10ffff) as u32).unwrap(),
            _ => char::from(rng.int(0x20, 0x7e) as u8),
        })
        .collect()
}

fn random_number(rng: &mut Rng) -> String {
    let mut out = String::new();
    if rng.chance(30) {
        out.push('-');
    }
    if rng.chance(25) {
        out.push('0');
    } else {
        out.push(char::from(b'1' + rng.int(0, 8) as u8));
        let most = if rng.chance(10) { 40 } else { 4 };
        for _ in 0..rng.int(0, most) {
            out.push(char::from(b'0' + rng.int(0, 9) as u8));
        }
    }
    if rng.chance(30) {
        out.push('.');
        for _ in 0..rng.int(1, 4) {
            out.push(char::from(b'0' + rng.int(0, 9) as u8));
        }
    }
    if rng.chance(30) {
        out.push(*rng.pick(&['e', 'E']));
        out.push_str(rng.pick::<&str>(&["", "+", "-"]));
        // Small exponents: `serde_json` (the reference of the next test) refuses a number beyond a double's range.
        out.push_str(&rng.int(0, 30).to_string());
    }
    out
}

fn random_value(rng: &mut Rng, levels: usize) -> J {
    let kind = if levels == 0 { rng.int(0, 3) } else { rng.int(0, 6) };
    match kind {
        0 => J::Null,
        1 => J::Bool(rng.chance(50)),
        2 => J::Num(random_number(rng)),
        3 => J::Str(if rng.chance(20) { rng.pick(&["webauthn.get", CHALLENGE, ORIGIN, "false"]).to_string() } else { random_text(rng) }),
        4 => J::Arr((0..rng.int(0, 3)).map(|_| random_value(rng, levels - 1)).collect()),
        _ => J::Obj((0..rng.int(0, 3)).map(|_| (if rng.chance(30) { rng.pick(&KNOWN).to_string() } else { random_text(rng) }, random_value(rng, levels - 1))).collect()),
    }
}

/// `levels` arrays and objects, one inside the other, a scalar in the innermost.
fn chain(rng: &mut Rng, levels: usize) -> J {
    let mut value = random_value(rng, 0);
    for _ in 0..levels {
        value = if rng.chance(50) { J::Arr(vec![value]) } else { J::Obj(vec![(random_text(rng), value)]) };
    }
    value
}

/// An outer object: mostly a statement that passes, with known fields dropped, changed, repeated or deepened.
fn random_document(rng: &mut Rng) -> J {
    let mut members: Vec<(String, J)> = vec![
        ("type".into(), J::Str("webauthn.get".into())),
        ("challenge".into(), J::Str(CHALLENGE.into())),
        ("origin".into(), J::Str(ORIGIN.into())),
    ];
    if rng.chance(60) {
        members.push(("crossOrigin".into(), J::Bool(false)));
    }
    for _ in 0..rng.int(0, 3) {
        let at = rng.int(0, members.len());
        match rng.int(0, 5) {
            // An unknown field.
            0 => {
                let levels = *rng.pick(&[0, 1, 2, 7, 8]);
                members.insert(at, (random_text(rng), random_value(rng, levels)))
            }
            // An unknown field nested exactly to the limit (8 levels with the outer object) or one past it.
            1 => {
                let levels = *rng.pick(&[6, 7, 7, 8, 8]);
                members.insert(at, (random_text(rng), chain(rng, levels)))
            }
            // A known field again (a repeat, unless the first was dropped below).
            2 => members.insert(at, (rng.pick(&KNOWN).to_string(), random_value(rng, 1))),
            // A known field with another value.
            3 => {
                let i = rng.int(0, members.len() - 1);
                members[i].1 = random_value(rng, 1);
            }
            // A known field dropped.
            4 => {
                let i = rng.int(0, members.len() - 1);
                members.remove(i);
            }
            _ => members.insert(at, ("topOrigin".into(), random_value(rng, 0))),
        }
    }
    J::Obj(members)
}

fn write_string(rng: &mut Rng, text: &str, out: &mut String) {
    out.push('"');
    for ch in text.chars() {
        let code = ch as u32;
        let short = match ch {
            '"' => Some("\\\""),
            '\\' => Some("\\\\"),
            '/' => Some("\\/"),
            '\u{8}' => Some("\\b"),
            '\u{c}' => Some("\\f"),
            '\n' => Some("\\n"),
            '\r' => Some("\\r"),
            '\t' => Some("\\t"),
            _ => None,
        };
        let must_escape = code < 0x20 || ch == '"' || ch == '\\';
        // One of the character's spellings: itself, its short escape, or \u escapes (a pair above U+FFFF), in either
        // case of the hexadecimal digits.
        let choice = rng.int(0, 9);
        if let (Some(short), true) = (short, choice < 5 || (must_escape && choice < 7)) {
            out.push_str(short);
        } else if must_escape || choice >= 8 {
            let mut units = [0u16; 2];
            for unit in ch.encode_utf16(&mut units) {
                out.push_str(&if rng.chance(50) { format!("\\u{unit:04x}") } else { format!("\\u{unit:04X}") });
            }
        } else {
            out.push(ch);
        }
    }
    out.push('"');
}

fn space(rng: &mut Rng, out: &mut String) {
    if rng.chance(15) {
        for _ in 0..rng.int(1, 3) {
            out.push(*rng.pick(&[' ', '\t', '\n', '\r']));
        }
    }
}

fn write(rng: &mut Rng, j: &J, out: &mut String) {
    match j {
        J::Null => out.push_str("null"),
        J::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
        J::Num(n) => out.push_str(n),
        J::Str(text) => write_string(rng, text, out),
        J::Arr(items) => {
            out.push('[');
            space(rng, out);
            for (i, item) in items.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                    space(rng, out);
                }
                write(rng, item, out);
                space(rng, out);
            }
            out.push(']');
        }
        J::Obj(members) => {
            out.push('{');
            space(rng, out);
            for (i, (key, value)) in members.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                    space(rng, out);
                }
                write_string(rng, key, out);
                space(rng, out);
                out.push(':');
                space(rng, out);
                write(rng, value, out);
                space(rng, out);
            }
            out.push('}');
        }
    }
}

/// What the rules say of a document, from its tree alone.
fn expected(doc: &J) -> Result<String, &'static str> {
    let J::Obj(members) = doc else { return Err("client_data_json") };
    if depth(doc) > CLIENT_DATA_MAX_DEPTH {
        return Err("client_data_json");
    }
    for name in KNOWN {
        if members.iter().filter(|(k, _)| k == name).count() > 1 {
            return Err("client_data_json");
        }
    }
    let get = |name: &str| members.iter().find(|(k, _)| k == name).map(|(_, v)| v);
    if !matches!(get("type"), Some(J::Str(t)) if t == "webauthn.get") {
        return Err("client_data_type");
    }
    if !matches!(get("challenge"), Some(J::Str(c)) if c == CHALLENGE) {
        return Err("client_data_challenge");
    }
    let origin = match get("origin") {
        Some(J::Str(o)) if o == ORIGIN || o == "http://localhost:8788" => o.clone(),
        _ => return Err("client_data_origin"),
    };
    if !matches!(get("crossOrigin"), None | Some(J::Bool(false))) {
        return Err("client_data_cross_origin");
    }
    if get("topOrigin").is_some() {
        return Err("client_data_top_origin");
    }
    Ok(origin)
}

#[test]
fn generated_documents_get_the_verdict_their_structure_says() {
    let mut rng = Rng(0xc11e);
    let mut seen = std::collections::HashMap::new();
    for round in 0..6000 * rounds() {
        let doc = random_document(&mut rng);
        let mut text = String::new();
        space(&mut rng, &mut text);
        write(&mut rng, &doc, &mut text);
        space(&mut rng, &mut text);
        if text.len() > CLIENT_DATA_MAX_BYTES {
            continue;
        }
        let want = expected(&doc);
        assert_eq!(check(text.as_bytes()), want, "round {round}: {text}");
        *seen.entry(want.map(|_| "ok").unwrap_or_else(|code| code)).or_insert(0usize) += 1;
    }
    // The generator reaches every verdict.
    for code in ["ok", "client_data_json", "client_data_type", "client_data_challenge", "client_data_origin", "client_data_cross_origin", "client_data_top_origin"] {
        assert!(seen.get(code).copied().unwrap_or(0) >= 20, "{code}: {seen:?}");
    }
}

/// The known fields as `serde_json` reads them (it keeps the last of repeated keys, which is why a statement with a
/// repeated known key must never get this far).
fn reference(value: &Value) -> Option<ClientData> {
    let object = value.as_object()?;
    let string_field = |name: &str| match object.get(name) {
        None => StringField::Absent,
        Some(Value::String(text)) => StringField::Str(text.clone()),
        Some(_) => StringField::Other,
    };
    Some(ClientData {
        type_: string_field("type"),
        challenge: string_field("challenge"),
        origin: string_field("origin"),
        cross_origin: match object.get("crossOrigin") {
            None => CrossOrigin::Absent,
            Some(Value::Bool(false)) => CrossOrigin::False,
            Some(_) => CrossOrigin::Other,
        },
        top_origin_present: object.contains_key("topOrigin"),
    })
}

#[test]
fn the_scanner_accepts_nothing_serde_json_refuses_and_reads_the_known_fields_as_it_does() {
    // Valid documents with a few bytes changed, dropped or added: most are no longer JSON. Whatever the scanner
    // still accepts must be JSON to an independent reader, and an object, with the same known fields.
    let tokens: &[&[u8]] = &[
        b"{", b"}", b"[", b"]", b",", b":", b"\"", b"\\", b"\\u", b"\\uD800", b"\\uDC00", b"0", b"1", b"-", b"+", b".", b"e", b"E", b" ", b"\t", b"\n", b"\x0c", b"\0", b"null", b"true", b"false", b"nul",
        b"\xef\xbb\xbf", b"\xc3", b"\xa9", b"\xed\xa0\x80", b"/", b"//", b"/*", b"'", b"type", b"\"type\":", b"\"topOrigin\":1,", b"01", b"1.", b"\x7f", b"\xe2\x80\xa8",
    ];
    let mut rng = Rng(0x5e7de);
    let (mut accepted, mut refused) = (0usize, 0usize);
    for round in 0..8000 * rounds() {
        let doc = random_document(&mut rng);
        let mut text = String::new();
        write(&mut rng, &doc, &mut text);
        let mut bytes = text.into_bytes();
        for _ in 0..rng.int(0, 3) {
            let at = rng.int(0, bytes.len());
            match rng.int(0, 3) {
                0 if at < bytes.len() => {
                    bytes.remove(at);
                }
                1 if at < bytes.len() => bytes[at] = rng.int(0, 255) as u8,
                2 if at < bytes.len() => bytes.truncate(at),
                _ => {
                    let token = *rng.pick(tokens);
                    bytes.splice(at..at, token.iter().copied());
                }
            }
        }
        if bytes.len() > CLIENT_DATA_MAX_BYTES {
            continue;
        }
        match parse_client_data(&bytes) {
            Ok(data) => {
                accepted += 1;
                let value: Value = match serde_json::from_slice(&bytes) {
                    Ok(value) => value,
                    // The one thing the grammar allows that this reader does not: a number beyond a double's range
                    // (the scanner converts no number, so it has no range).
                    Err(e) if e.to_string().contains("number out of range") => continue,
                    Err(e) => panic!("round {round}: accepted what serde_json refuses ({e}): {:?}", String::from_utf8_lossy(&bytes)),
                };
                assert_eq!(Some(data), reference(&value), "round {round}: {:?}", String::from_utf8_lossy(&bytes));
            }
            Err(refusal) => {
                refused += 1;
                assert!(matches!(refusal, Refusal::ClientDataJson | Refusal::ClientDataUtf8), "round {round}: {}", refusal.code());
            }
        }
    }
    assert!(accepted > 500 && refused > 500, "{accepted} accepted, {refused} refused");
}

#[test]
fn no_bytes_make_the_scanner_panic_or_run_deep() {
    let mut rng = Rng(0xdeed);
    let alphabet: &[u8] = b"{}[]\",:\\u0123456789abcdefABCDEF.-+eE \t\n\rtruefalsnul\x00\x1f\x7f\x80\xc3\xa9\xed\xa0\xef\xbb\xbf\xf0\x9f\x98\x80";
    for _ in 0..4000 * rounds() {
        let len = rng.int(0, 200);
        let bytes: Vec<u8> = (0..len).map(|_| if rng.chance(90) { *rng.pick(alphabet) } else { rng.int(0, 255) as u8 }).collect();
        let _ = parse_client_data(&bytes);
        let _ = check(&bytes);
    }
    // The deepest inputs that fit: 1,024 opening brackets, in each shape. Refused at the ninth level, no deeper.
    for open in ["[", "{\"a\":", "{\"a\":["] {
        let text = format!("{{\"a\":{}", open.repeat((1024 - 5) / open.len()));
        assert!(text.len() <= 1024);
        assert_eq!(parse(&text), Err("client_data_json"));
    }
    // Long runs of every token that a scanner might loop on.
    for token in ["\\", "\"", "\\u", "\\uD800", "-", "0", "1e", " ", ",", ":", "tru", "{}"] {
        let _ = parse(&format!("{{\"a\":\"{}", token.repeat(1000 / token.len())));
        let _ = parse(&format!("{{\"a\":{}", token.repeat(1000 / token.len())));
        let _ = parse(&token.repeat(1024 / token.len()));
    }
}
