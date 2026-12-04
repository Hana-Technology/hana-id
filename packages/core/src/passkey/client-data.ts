// The browser's signed statement, `clientDataJSON` (docs/passkey-spec.md "What the contract verifies" check 5). The
// contract (Rust) and this file read it separately, so every rule is spelled out here for the other side to match
// byte for byte; test/vectors/passkey-proof-v1.json holds a case for each.
//
// The grammar that is accepted:
//
// - The bytes are valid UTF-8 and do not start with a byte-order mark (EF BB BF).
// - They are one RFC 8259 JSON value, an object, with only JSON's own whitespace (space, tab, LF, CR) around tokens
//   and nothing after it.
// - Numbers follow the JSON grammar exactly; their size is not limited (none is read).
// - Every string, a key or a value at any depth, has only the JSON escapes and decodes to well-formed Unicode: a
//   `\uD800`–`\uDBFF` escape must be followed by a `\uDC00`–`\uDFFF` escape, and the second never stands alone.
// - Arrays and objects nest at most CLIENT_DATA_MAX_DEPTH levels, the outer object counted as the first.
// - Keys are compared after their escapes are decoded. Of the five known keys of the outer object (`type`,
//   `challenge`, `origin`, `crossOrigin`, `topOrigin`) each appears at most once. Any other key, in any order and any
//   number of times, is accepted and its value only checked against the grammar.
//
// Then, in this order: `type` is the string "webauthn.get"; `challenge` is the expected string; `origin` is a string
// on the allowed list; `crossOrigin` is absent or the literal `false`; `topOrigin` is absent. Strings are compared by
// value (after escapes), not by their spelling in the JSON.
import type { PasskeyRefusal } from './errors.ts';

/** The most levels of arrays and objects, the outer object counted as the first. */
export const CLIENT_DATA_MAX_DEPTH = 8;
export const CLIENT_DATA_MAX_BYTES = 1024;
export const CLIENT_DATA_TYPE_GET = 'webauthn.get';

/** A known field: absent, a string (its value), or present with a value that is not a string. */
type StringField = { state: 'absent' } | { state: 'string'; value: string } | { state: 'other' };

export interface ParsedClientData {
  type: StringField;
  challenge: StringField;
  origin: StringField;
  /** `absent`, the literal `false`, or anything else. */
  crossOrigin: 'absent' | 'false' | 'other';
  topOriginPresent: boolean;
}

class Malformed extends Error {}
function bad(): never {
  throw new Malformed();
}

const utf8Strict = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
// Without the `u` flag a regex sees UTF-16 code units, so this finds a surrogate that is not half of a pair.
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const NUMBER = /-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/y;
const HEX4 = /^[0-9a-fA-F]{4}$/;
const KNOWN = new Set(['type', 'challenge', 'origin', 'crossOrigin', 'topOrigin']);

function parse(text: string): ParsedClientData {
  let at = 0;

  const ws = (): void => {
    for (;;) {
      const c = text.charCodeAt(at);
      if (c !== 0x20 && c !== 0x09 && c !== 0x0a && c !== 0x0d) return;
      at++;
    }
  };

  /** A string at `at` (its opening quote): the decoded value. */
  const string = (): string => {
    at++;
    let out = '';
    for (;;) {
      if (at >= text.length) bad();
      const c = text.charCodeAt(at);
      if (c === 0x22) {
        at++;
        break;
      }
      if (c < 0x20) bad();
      if (c !== 0x5c) {
        out += text[at];
        at++;
        continue;
      }
      const e = text[at + 1];
      at += 2;
      if (e === '"' || e === '\\' || e === '/') out += e;
      else if (e === 'b') out += '\b';
      else if (e === 'f') out += '\f';
      else if (e === 'n') out += '\n';
      else if (e === 'r') out += '\r';
      else if (e === 't') out += '\t';
      else if (e === 'u') {
        const hex = text.slice(at, at + 4);
        if (!HEX4.test(hex)) bad();
        at += 4;
        out += String.fromCharCode(Number.parseInt(hex, 16));
      } else bad();
    }
    // The text itself came from strict UTF-8, so a lone surrogate here can only have been written as an escape.
    if (LONE_SURROGATE.test(out)) bad();
    return out;
  };

  const literal = (word: string): void => {
    if (!text.startsWith(word, at)) bad();
    at += word.length;
  };

  /** Any JSON value at `at`, checked against the grammar and not kept. `depth`: the level a container here would be. */
  const skip = (depth: number): void => {
    const c = text[at];
    if (c === '"') {
      string();
    } else if (c === '{' || c === '[') {
      if (depth > CLIENT_DATA_MAX_DEPTH) bad();
      const close = c === '{' ? '}' : ']';
      at++;
      ws();
      if (text[at] === close) {
        at++;
        return;
      }
      for (;;) {
        if (c === '{') {
          if (text[at] !== '"') bad();
          string();
          ws();
          if (text[at] !== ':') bad();
          at++;
          ws();
        }
        skip(depth + 1);
        ws();
        if (text[at] === ',') {
          at++;
          ws();
          continue;
        }
        if (text[at] === close) {
          at++;
          return;
        }
        bad();
      }
    } else if (c === 't') literal('true');
    else if (c === 'f') literal('false');
    else if (c === 'n') literal('null');
    else {
      NUMBER.lastIndex = at;
      const m = NUMBER.exec(text);
      if (!m || m[0].length === 0) bad();
      at += m[0].length;
    }
  };

  const out: ParsedClientData = { type: { state: 'absent' }, challenge: { state: 'absent' }, origin: { state: 'absent' }, crossOrigin: 'absent', topOriginPresent: false };
  const seen = new Set<string>();

  ws();
  if (text[at] !== '{') bad();
  at++;
  ws();
  if (text[at] === '}') {
    at++;
  } else {
    for (;;) {
      if (text[at] !== '"') bad();
      const key = string();
      if (KNOWN.has(key)) {
        if (seen.has(key)) bad();
        seen.add(key);
      }
      ws();
      if (text[at] !== ':') bad();
      at++;
      ws();
      const start = at;
      const isString = text[at] === '"';
      if (key === 'type' || key === 'challenge' || key === 'origin') {
        if (isString) out[key] = { state: 'string', value: string() };
        else {
          skip(2);
          out[key] = { state: 'other' };
        }
      } else {
        skip(2);
        if (key === 'crossOrigin') out.crossOrigin = text.slice(start, at) === 'false' ? 'false' : 'other';
        else if (key === 'topOrigin') out.topOriginPresent = true;
      }
      ws();
      if (text[at] === ',') {
        at++;
        ws();
        continue;
      }
      if (text[at] === '}') {
        at++;
        break;
      }
      bad();
    }
  }
  ws();
  if (at !== text.length) bad();
  return out;
}

export type ClientDataParse = { ok: true; data: ParsedClientData } | { ok: false; code: PasskeyRefusal };

/** Reads `clientDataJSON` by the grammar above. Never throws. */
export function parseClientData(bytes: Uint8Array): ClientDataParse {
  if (bytes.length > CLIENT_DATA_MAX_BYTES) return { ok: false, code: 'client_data_size' };
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return { ok: false, code: 'client_data_utf8' };
  let text: string;
  try {
    text = utf8Strict.decode(bytes);
  } catch {
    return { ok: false, code: 'client_data_utf8' };
  }
  try {
    return { ok: true, data: parse(text) };
  } catch (e) {
    if (e instanceof Malformed) return { ok: false, code: 'client_data_json' };
    throw e;
  }
}

export type ClientDataCheck = { ok: true; origin: string } | { ok: false; code: PasskeyRefusal };

/**
 * Check 5: the browser's statement is a sign-in (`webauthn.get`) for `challenge` (base64url without padding), from one
 * of `origins`, made in a top-level window. Answers the origin it names. Never throws.
 */
export function checkClientData(bytes: Uint8Array, challenge: string, origins: readonly string[]): ClientDataCheck {
  const parsed = parseClientData(bytes);
  if (!parsed.ok) return parsed;
  const d = parsed.data;
  if (d.type.state !== 'string' || d.type.value !== CLIENT_DATA_TYPE_GET) return { ok: false, code: 'client_data_type' };
  if (d.challenge.state !== 'string' || d.challenge.value !== challenge) return { ok: false, code: 'client_data_challenge' };
  if (d.origin.state !== 'string' || !origins.includes(d.origin.value)) return { ok: false, code: 'client_data_origin' };
  if (d.crossOrigin === 'other') return { ok: false, code: 'client_data_cross_origin' };
  if (d.topOriginPresent) return { ok: false, code: 'client_data_top_origin' };
  return { ok: true, origin: d.origin.value };
}
