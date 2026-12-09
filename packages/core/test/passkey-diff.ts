// The generator of the passkey differential corpus (docs/passkey-spec.md "Tests": "one generator feeds the same inputs
// to the contract's parsing code (built natively) and to the TypeScript verifier, and any disagreement on accept or
// refuse fails").
//
// It writes INPUTS: passkey proofs, most of them wrong in one known way, some in two, some in ways nobody chose (bytes
// and JSON text changed at random), and a good share right. Each is signed AFTER its statements are written, so
// whether a proof with an odd `clientDataJSON` or odd flags is accepted is decided by the rule being exercised and not
// by a signature that no longer matches. Next to each input it records the TypeScript verifier's verdict
// (`verifyPasskeyProof`). The contract's tests (contracts/hana-signer/src/tests/webauthn/differential.rs) give the same
// inputs to `webauthn.rs` and compare.
//
// The inputs are built with code of this file only (its own encoder, challenge and JSON writer; @noble/curves and
// node:crypto for the keys and signatures): nothing of src/passkey writes them, so a fault shared by the builder and
// the verifier under test cannot hide.
//
// TEST-ONLY KEYS, never to be used for anything real: each P-256 key is SHA-256 of a text in this file and each RSA
// key's primes are the first primes of a SHA-256 stream over a text in this file, so a run always writes the same
// corpus and anyone can make the keys again. No private key is written to the corpus.
import { p256 } from '@noble/curves/nist';
import { checkPrimeSync, createPrivateKey, sign as nodeSign } from 'node:crypto';
import { type Bytes, base64UrlEncode, concatBytes, sha256, toHex, utf8 } from '../src/bytes.ts';
import type { PasskeyAlg, PasskeyKey } from '../src/passkey/key.ts';
import { verifyPasskeyProof } from '../src/passkey/verify.ts';

export const DIFF_NOW_MS = 1_800_000_000_000;
/** The pairs in force. The third gives one web address two passkey domains (a page may use its parent domain). */
export const DIFF_ORIGINS = [
  { rp_id: 'auth.example', origin: 'https://auth.example' },
  { rp_id: 'localhost', origin: 'http://localhost:8788' },
  { rp_id: 'example', origin: 'https://auth.example' },
] as const;
/** The fixed corpus (test/vectors/passkey-diff-v1.json). The seed means nothing: when the generator changes, the
 *  corpus changes with it, and the seed moves to the next one whose corpus passes passkey-diff.test.ts "is worth
 *  comparing" (0x0d1ff until the off-curve record and two surrogate cases were added, 2026-12-09). When only the
 *  verifier changes, the inputs stay as they are and the seed with them: the file is written again and only the
 *  verdicts that changed differ (2026-12-09: the text limit counted in bytes, 4 verdicts, the seed kept). */
export const DIFF_SEED = 0x0d200;
export const DIFF_CASES = 1200;

const HOUR_MS = 3_600_000;
const P = 0xffffffff00000001000000000000000000000000ffffffffffffffffffffffffn;
const B = 0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604bn;
const N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
const KNOWN = ['type', 'challenge', 'origin', 'crossOrigin', 'topOrigin'] as const;

// ---------------------------------------------------------------------------------------------------------------
// Numbers and bytes

/** mulberry32: small, fast, and the same numbers on every machine. */
function generator(seed: number) {
  let a = seed >>> 0;
  const next = (): number => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (min: number, max: number): number => min + Math.floor(next() * (max - min + 1));
  const bytes = (length: number): Bytes => Uint8Array.from({ length }, () => int(0, 255));
  const pick = <T>(list: readonly T[]): T => list[int(0, list.length - 1)]!;
  const chance = (percent: number): boolean => next() * 100 < percent;
  return { next, int, bytes, pick, chance };
}
type Rng = ReturnType<typeof generator>;

const u32 = (n: number): Bytes => {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n >>> 0, true);
  return b;
};
const u64 = (n: bigint): Bytes => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, n, true);
  return b;
};
const big = (b: Uint8Array): bigint => (b.length === 0 ? 0n : BigInt(`0x${toHex(b)}`));
const be = (n: bigint, length: number): Bytes => Uint8Array.from({ length }, (_, i) => Number((n >> BigInt(8 * (length - 1 - i))) & 0xffn));
const mod = (a: bigint, m: bigint): bigint => ((a % m) + m) % m;
function pow(base: bigint, exponent: bigint, m: bigint): bigint {
  let result = 1n;
  let b = mod(base, m);
  for (let e = exponent; e > 0n; e >>= 1n) {
    if (e & 1n) result = (result * b) % m;
    b = (b * b) % m;
  }
  return result;
}
function inverse(a: bigint, m: bigint): bigint {
  let [r0, r1, s0, s1] = [mod(a, m), m, 1n, 0n];
  while (r1 !== 0n) {
    const q = r0 / r1;
    [r0, r1, s0, s1] = [r1, r0 - q * r1, s1, s0 - q * s1];
  }
  return mod(s0, m);
}
/** Whether some point of P-256 has this X (Euler's criterion on x³ − 3x + b). */
const onCurve = (x: bigint): boolean => {
  const rhs = mod(x * x * x - 3n * x + B, P);
  return rhs === 0n || pow(rhs, (P - 1n) / 2n, P) === 1n;
};

// ---------------------------------------------------------------------------------------------------------------
// Test keys

interface TestKey {
  name: string;
  alg: PasskeyAlg;
  /** The identity rule's form. */
  key: Bytes;
  keyId: Bytes;
  /** SHA-256 of the credential ids this key has a record under. */
  creds: Bytes[];
  sign: (message: Uint8Array) => Bytes;
}

const keyIdOf = (alg: number, key: Uint8Array): Bytes => sha256(concatBytes(utf8('hana-id/passkey-sub/v1'), Uint8Array.of(alg), key));
const credsOf = (name: string): Bytes[] => [0, 1].map((i) => sha256(sha256(utf8(`hana-id passkey diff credential id ${name} ${i}`)).subarray(0, 20)));

function esKey(name: string): TestKey {
  const secret = sha256(utf8(`hana-id passkey diff ${name}`));
  const key = Uint8Array.from(p256.getPublicKey(secret, true));
  return {
    name,
    alg: 1,
    key,
    keyId: keyIdOf(1, key),
    creds: credsOf(name),
    // r ‖ s with s in the lower half, deterministic (RFC 6979).
    sign: (message) => Uint8Array.from(p256.sign(sha256(message), secret, { lowS: true }).toCompactRawBytes()),
  };
}

function rsKey(name: string): TestKey {
  const prime = (label: string): bigint => {
    for (let i = 0; ; ) {
      const parts: Bytes[] = [];
      for (let have = 0; have < 128; have += 32) parts.push(sha256(utf8(`hana-id passkey diff ${name}/${label}/${i++}`)));
      const candidate = concatBytes(...parts);
      candidate[0]! |= 0xc0;
      candidate[127]! |= 1;
      const value = big(candidate);
      if (value % 65537n !== 1n && checkPrimeSync(value, { checks: 40 })) return value;
    }
  };
  const [p, q] = [prime('p'), prime('q')];
  const n = be(p * q, 256);
  if (n[0]! < 0x80) throw new Error('passkey-diff: not a 2048-bit modulus');
  const d = inverse(65537n, (p - 1n) * (q - 1n));
  const b64 = (v: bigint, length: number): string => base64UrlEncode(be(v, length));
  const jwk = { kty: 'RSA', n: b64(p * q, 256), e: 'AQAB', d: b64(d, 256), p: b64(p, 128), q: b64(q, 128), dp: b64(d % (p - 1n), 128), dq: b64(d % (q - 1n), 128), qi: b64(inverse(q, p), 128) };
  const privateKey = createPrivateKey({ key: jwk, format: 'jwk' });
  const key = concatBytes(u32(256), n, u32(3), Uint8Array.of(1, 0, 1));
  // RSASSA-PKCS1-v1_5 with SHA-256: deterministic.
  return { name, alg: 2, key, keyId: keyIdOf(2, key), creds: credsOf(name), sign: (message) => Uint8Array.from(nodeSign('sha256', message, privateKey)) };
}

// ---------------------------------------------------------------------------------------------------------------
// JSON, written in any of its spellings

type J = { t: 'null' } | { t: 'bool'; v: boolean } | { t: 'num'; v: string } | { t: 'str'; v: string } | { t: 'arr'; v: J[] } | { t: 'obj'; v: [string, J][] };
const str = (v: string): J => ({ t: 'str', v });

function randomText(rng: Rng): string {
  let out = '';
  for (let i = rng.int(0, 6); i > 0; i--) {
    const kind = rng.int(0, 9);
    const cp =
      kind === 0 ? rng.int(0, 0x1f) : kind === 1 ? rng.pick([0x22, 0x5c, 0x2f, 0x7f]) : kind === 2 ? rng.int(0x80, 0x7ff) : kind === 3 ? rng.pick([rng.int(0x800, 0xd7ff), rng.int(0xe000, 0xffff)]) : kind === 4 ? rng.int(0x10000, 0x10ffff) : rng.int(0x20, 0x7e);
    out += String.fromCodePoint(cp);
  }
  return out;
}
function unknownKey(rng: Rng): string {
  for (;;) {
    const key = randomText(rng);
    if (!(KNOWN as readonly string[]).includes(key)) return key;
  }
}
function randomNumber(rng: Rng): string {
  let out = rng.chance(30) ? '-' : '';
  if (rng.chance(25)) out += '0';
  else {
    out += String(rng.int(1, 9));
    for (let i = rng.int(0, rng.chance(10) ? 40 : 4); i > 0; i--) out += String(rng.int(0, 9));
  }
  if (rng.chance(30)) {
    out += '.';
    for (let i = rng.int(1, 4); i > 0; i--) out += String(rng.int(0, 9));
  }
  // Any exponent: the grammar has no range, and neither reader converts a number.
  if (rng.chance(30)) out += rng.pick(['e', 'E']) + rng.pick(['', '+', '-']) + String(rng.pick([rng.int(0, 30), 400, 99999]));
  return out;
}
function randomValue(rng: Rng, levels: number): J {
  const kind = rng.int(0, levels === 0 ? 3 : 6);
  if (kind === 0) return { t: 'null' };
  if (kind === 1) return { t: 'bool', v: rng.chance(50) };
  if (kind === 2) return { t: 'num', v: randomNumber(rng) };
  if (kind === 3) return str(rng.chance(20) ? rng.pick(['webauthn.get', 'webauthn.create', 'https://auth.example', 'false']) : randomText(rng));
  if (kind === 4) return { t: 'arr', v: Array.from({ length: rng.int(0, 3) }, () => randomValue(rng, levels - 1)) };
  return { t: 'obj', v: Array.from({ length: rng.int(0, 3) }, () => [rng.chance(30) ? rng.pick(KNOWN) : randomText(rng), randomValue(rng, levels - 1)] as [string, J]) };
}
/** `levels` arrays and objects, one inside the other, a scalar in the innermost. */
function chain(rng: Rng, levels: number): J {
  let value = randomValue(rng, 0);
  for (let i = 0; i < levels; i++) value = rng.chance(50) ? { t: 'arr', v: [value] } : { t: 'obj', v: [[randomText(rng), value]] };
  return value;
}

/** How a document is spelled: `plain` is what a browser writes (no spaces, only the escapes it must use). */
interface Spelling {
  plain: boolean;
}
function writeString(rng: Rng, text: string, spelling: Spelling): string {
  const SHORT: Record<string, string> = { '"': '\\"', '\\': '\\\\', '/': '\\/', '\b': '\\b', '\f': '\\f', '\n': '\\n', '\r': '\\r', '\t': '\\t' };
  let out = '"';
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    const mustEscape = cp < 0x20 || ch === '"' || ch === '\\';
    const short = SHORT[ch];
    const choice = spelling.plain ? 7 : rng.int(0, 9);
    if (short !== undefined && (choice < 5 || (mustEscape && choice < 8))) out += short;
    else if (mustEscape || choice >= 8) {
      // \u escapes, a pair above U+FFFF, in either case of the hexadecimal digits.
      for (let i = 0; i < ch.length; i++) {
        const unit = ch.charCodeAt(i).toString(16).padStart(4, '0');
        out += `\\u${rng.chance(50) ? unit : unit.toUpperCase()}`;
      }
    } else out += ch;
  }
  return `${out}"`;
}
const space = (rng: Rng, spelling: Spelling): string => (spelling.plain || !rng.chance(15) ? '' : Array.from({ length: rng.int(1, 3) }, () => rng.pick([' ', '\t', '\n', '\r'])).join(''));
function write(rng: Rng, j: J, spelling: Spelling): string {
  if (j.t === 'null') return 'null';
  if (j.t === 'bool') return j.v ? 'true' : 'false';
  if (j.t === 'num') return j.v;
  if (j.t === 'str') return writeString(rng, j.v, spelling);
  const sp = (): string => space(rng, spelling);
  if (j.t === 'arr') return `[${sp()}${j.v.map((item) => write(rng, item, spelling) + sp()).join(`,${sp()}`)}]`;
  return `{${sp()}${j.v.map(([key, value]) => `${writeString(rng, key, spelling)}${sp()}:${sp()}${write(rng, value, spelling)}${sp()}`).join(`,${sp()}`)}}`;
}

/** The members of a statement that passes. */
function statement(rng: Rng, challenge: string, origin: string): [string, J][] {
  const members: [string, J][] = [
    ['type', str('webauthn.get')],
    ['challenge', str(challenge)],
    ['origin', str(origin)],
  ];
  if (rng.chance(70)) members.push(['crossOrigin', { t: 'bool', v: false }]);
  return members;
}
/** Changes that keep a statement one that passes: another order, unknown fields of any kind up to the depth limit. */
function harmless(rng: Rng, members: [string, J][]): void {
  if (rng.chance(30)) {
    // Fisher–Yates: the same order on every machine.
    for (let i = members.length - 1; i > 0; i--) {
      const j = rng.int(0, i);
      [members[i], members[j]] = [members[j]!, members[i]!];
    }
  }
  for (let i = rng.int(0, 2); i > 0; i--) {
    const value = rng.chance(20) ? chain(rng, rng.pick([5, 6, 7])) : randomValue(rng, rng.pick([0, 1, 2, 3]));
    members.splice(rng.int(0, members.length), 0, [unknownKey(rng), value]);
  }
}
/** Changes nobody chose a verdict for: the rules decide. */
function perturb(rng: Rng, members: [string, J][]): void {
  for (let i = rng.int(1, 3); i > 0; i--) {
    const at = rng.int(0, members.length);
    const kind = rng.int(0, 6);
    if (kind === 0) members.splice(at, 0, [randomText(rng), randomValue(rng, rng.pick([0, 1, 2, 7, 8]))]);
    else if (kind === 1) members.splice(at, 0, [randomText(rng), chain(rng, rng.pick([6, 7, 7, 8, 8]))]);
    else if (kind === 2) members.splice(at, 0, [rng.pick(KNOWN), randomValue(rng, 1)]);
    else if (kind === 3 && members.length > 0) members[rng.int(0, members.length - 1)]![1] = randomValue(rng, 1);
    else if (kind === 4 && members.length > 0) members.splice(rng.int(0, members.length - 1), 1);
    else if (kind === 5) members.splice(at, 0, ['topOrigin', randomValue(rng, 0)]);
    else members.splice(at, 0, ['crossOrigin', rng.pick<J>([{ t: 'bool', v: false }, { t: 'bool', v: true }, { t: 'null' }, str('false')])]);
  }
}

const TOKENS: Uint8Array[] = [
  '{', '}', '[', ']', ',', ':', '"', '\\', '\\u', '\\uD800', '\\uDC00', '0', '1', '-', '+', '.', 'e', 'E', ' ', '\t', '\n', '\f', '\0', 'null', 'true', 'false', 'nul', '/', '//', '/*', "'", 'type', '"type":', '"topOrigin":1,', '01', '1.', '\x7f',
  '\u2028', '\ufeff', '\u00a0', '"crossOrigin":true,',
]
  .map((t) => utf8(t))
  .concat([Uint8Array.of(0xc3), Uint8Array.of(0xa9), Uint8Array.of(0xed, 0xa0, 0x80), Uint8Array.of(0xff), Uint8Array.of(0xc0, 0xaf)]);

/** A few bytes of a text changed, dropped or added. */
function mutate(rng: Rng, input: Uint8Array, tokens: readonly Uint8Array[], changes: number): Bytes {
  let bytes = Array.from(input);
  for (let i = changes; i > 0; i--) {
    const at = rng.int(0, bytes.length);
    const kind = rng.int(0, 3);
    if (kind === 0 && at < bytes.length) bytes.splice(at, 1);
    else if (kind === 1 && at < bytes.length) bytes[at] = rng.int(0, 255);
    else if (kind === 2 && at < bytes.length) bytes[at] = bytes[at]! ^ (1 << rng.int(0, 7));
    else bytes = [...bytes.slice(0, at), ...rng.pick(tokens), ...bytes.slice(at)];
  }
  return Uint8Array.from(bytes);
}

// ---------------------------------------------------------------------------------------------------------------
// A proof being written

interface Draft {
  what: string[];
  signer: TestKey;
  version: number;
  formByte: number;
  registering: boolean;
  /** Which form's challenge the statement carries. */
  challengeRegistering: boolean;
  alg: number;
  key: Bytes;
  cred: Bytes;
  keyId: Bytes;
  reserved: Bytes;
  aud: Bytes;
  expires: bigint;
  nonce: Bytes;
  rpId: string;
  origin: string;
  flags: number;
  authTail: Bytes;
  /** The members of the statement, from the challenge's text. */
  client: (challenge: string) => [string, J][];
  spelling: Spelling;
  /** Changes to a part after it is built and before the signature is made over it. */
  challengeText: (text: string) => string;
  clientBytes: (bytes: Bytes) => Bytes;
  authBytes: (bytes: Bytes) => Bytes;
  /** What the signature is made over, when it is not the two statements. */
  signed: (message: Bytes) => Bytes;
  sig: (sig: Bytes) => Bytes;
  /** Length prefixes that lie. */
  audLength?: number;
  authLength?: number;
  clientLength?: number;
  sigLength?: number;
  /** Changes to the whole, after the signature. */
  bytes: (bytes: Bytes) => Bytes;
  text: (text: string) => string;
  nowMs: number;
}

const same = <T>(x: T): T => x;

function draft(rng: Rng, keys: readonly TestKey[]): Draft {
  // Mostly ES256 (the common kind, and the shorter proofs).
  const signer = rng.chance(85) ? rng.pick(keys.filter((k) => k.alg === 1)) : rng.pick(keys.filter((k) => k.alg === 2));
  const registering = rng.chance(40);
  const pair = rng.pick(DIFF_ORIGINS);
  const aud = rng.pick(['passkey:s1', 'passkey:s1', 'hana-home', 'passkey:scope-2', '\ufeffpasskey:s1', 'passkey:é漢😀', 'a', 'x'.repeat(128)]);
  const flags = 0x05 | rng.pick([0, 0, 0x08, 0x18, 0x18, 0x02, 0x20, 0x40, 0x80, 0xe2, 0x58]);
  const tail = rng.pick([0, 0, 0, rng.int(1, 60), 475]);
  const d: Draft = {
    what: [],
    signer,
    version: 1,
    formByte: registering ? 0 : 1,
    registering,
    challengeRegistering: registering,
    alg: signer.alg,
    key: signer.key,
    // A registering proof may name any credential id: its record does not exist yet.
    cred: registering && rng.chance(50) ? rng.bytes(32) : rng.pick(signer.creds),
    keyId: signer.keyId,
    reserved: new Uint8Array(32),
    aud: utf8(aud),
    expires: BigInt(DIFF_NOW_MS + rng.pick([1, 600_000, 600_000, HOUR_MS, rng.int(1, HOUR_MS)])),
    nonce: rng.bytes(32),
    rpId: pair.rp_id,
    origin: pair.origin,
    flags,
    authTail: rng.bytes(tail),
    client: () => [],
    spelling: { plain: rng.chance(60) },
    challengeText: same,
    clientBytes: same,
    authBytes: same,
    signed: same,
    sig: same,
    bytes: same,
    text: same,
    nowMs: DIFF_NOW_MS,
  };
  d.client = (challenge) => statement(rng, challenge, d.origin);
  return d;
}

/** The challenge, from the bytes the proof will carry. */
function challengeOf(d: Draft): Bytes {
  const claims = concatBytes(u32(d.aud.length), d.aud, u64(d.expires), d.nonce, d.reserved);
  return sha256(d.challengeRegistering ? concatBytes(utf8('hana-id/passkey-register/v1'), claims, d.cred, Uint8Array.of(d.alg), d.key) : concatBytes(utf8('hana-id/passkey/v1'), claims));
}

function finish(rng: Rng, d: Draft): string {
  const client = d.clientBytes(utf8(write(rng, { t: 'obj', v: d.client(d.challengeText(base64UrlEncode(challengeOf(d)))) }, d.spelling)));
  const auth = d.authBytes(concatBytes(sha256(utf8(d.rpId)), Uint8Array.of(d.flags), rng.chance(70) ? new Uint8Array(4) : rng.bytes(4), d.authTail));
  const sig = d.sig(d.signer.sign(d.signed(concatBytes(auth, sha256(client)))));
  const bytes = concatBytes(
    Uint8Array.of(d.version, d.formByte),
    d.registering ? concatBytes(Uint8Array.of(d.alg), d.key) : new Uint8Array(0),
    d.cred,
    d.registering ? new Uint8Array(0) : d.keyId,
    d.reserved,
    u32(d.audLength ?? d.aud.length),
    d.aud,
    u64(d.expires),
    d.nonce,
    u32(d.authLength ?? auth.length),
    auth,
    u32(d.clientLength ?? client.length),
    client,
    u32(d.sigLength ?? sig.length),
    sig,
  );
  return d.text(`passkey:${base64UrlEncode(d.bytes(bytes))}`);
}

// ---------------------------------------------------------------------------------------------------------------
// One thing wrong at a time (most of them; a few change nothing the rules care about, and say so)

type Fault = [name: string, apply: (d: Draft, rng: Rng, keys: readonly TestKey[]) => void];

const member = (members: [string, J][], name: string, value: J | null): [string, J][] => members.flatMap((m): [string, J][] => (m[0] !== name ? [m] : value === null ? [] : [[name, value]]));
const withClient = (d: Draft, change: (members: [string, J][], rng: Rng) => [string, J][], rng: Rng): void => {
  const before = d.client;
  d.client = (challenge) => change(before(challenge), rng);
};
/** The statement's text, written by hand. */
const rawClient = (d: Draft, text: (challenge: string, origin: string) => string | Uint8Array): void => {
  const origin = d.origin;
  let challenge = '';
  d.client = (c) => {
    challenge = c;
    return [];
  };
  d.clientBytes = () => {
    const out = text(challenge, origin);
    return typeof out === 'string' ? utf8(out) : Uint8Array.from(out);
  };
};
const std = (challenge: string, origin: string, more = ''): string => `{"type":"webauthn.get","challenge":"${challenge}","origin":"${origin}","crossOrigin":false${more}}`;
const otherKey = (d: Draft, rng: Rng, keys: readonly TestKey[], alg: number): TestKey => rng.pick(keys.filter((k) => k.alg === alg && k !== d.signer));
const rsaForm = (n: Uint8Array, e: Uint8Array): Bytes => concatBytes(u32(n.length), n, u32(e.length), e);
const rs = (r: bigint, s: bigint): Bytes => concatBytes(be(r, 32), be(s, 32));

/** Makes the draft a registering proof of a key of `alg`, or an ordinary one: the faults that need one say so. */
const asRegistering = (d: Draft, rng: Rng, keys: readonly TestKey[], alg: number): void => {
  if (d.signer.alg !== alg) d.signer = rng.pick(keys.filter((k) => k.alg === alg));
  Object.assign(d, { registering: true, challengeRegistering: true, formByte: 0, alg, key: d.signer.key, keyId: d.signer.keyId, cred: rng.pick(d.signer.creds) });
};
/** Gives the draft a signer of `alg`, keeping its form. */
const useKind = (d: Draft, rng: Rng, keys: readonly TestKey[], alg: number): void => {
  if (d.signer.alg === alg) return;
  d.signer = rng.pick(keys.filter((k) => k.alg === alg));
  Object.assign(d, { alg, key: d.signer.key, keyId: d.signer.keyId, cred: rng.pick(d.signer.creds) });
};
const asOrdinary = (d: Draft, rng: Rng): void => void Object.assign(d, { registering: false, challengeRegistering: false, formByte: 1, alg: d.signer.alg, key: d.signer.key, keyId: d.signer.keyId, cred: rng.pick(d.signer.creds) });

/** Judges the proof at its end time plus `offset` (when that is a time both sides can be given). */
const judgedAt = (d: Draft, offset: number): void => {
  if (d.expires <= BigInt(Number.MAX_SAFE_INTEGER) && Number(d.expires) + offset >= 0) d.nowMs = Number(d.expires) + offset;
};

/** A text over the limit in UTF-8 bytes and under it in UTF-16 units: too long on both sides, which count bytes. */
export const OVER_IN_BYTES_FAULT = 'text: over 4,096 bytes but not characters';
export const OFF_CURVE_RECORD_FAULT = 'a record whose key is on no point of the curve';
/**
 * A record nobody can sign for: an ES256 key in the identity rule's byte form (33 bytes, 0x02, X below p) whose X is
 * on no point of the curve. A record is only ever written from a registering proof's key, which is checked to be on
 * the curve, so the contract's own storage cannot hold one; a reader that hands one in is refused by both sides, each
 * naming another fault: the TypeScript verifier checks the record against the whole key rule (`record_mismatch`), the
 * contract checks its bytes, leaves "on the curve" to the signature check, which no signature passes
 * (`signature_invalid`). differential.rs lets exactly this pass, as the fourth known difference.
 */
export const DIFF_OFF_CURVE_RECORD = ((): { alg: PasskeyAlg; key: Bytes; keyId: Bytes; creds: Bytes[] } => {
  let x = 1n;
  while (onCurve(x)) x += 1n;
  const key = concatBytes(Uint8Array.of(2), be(x, 32));
  return { alg: 1, key, keyId: keyIdOf(1, key), creds: credsOf('es256 record off the curve') };
})();

const FAULTS: Fault[] = [
  // ---- claims ----
  ['ends now', (d) => void (d.expires = BigInt(DIFF_NOW_MS))],
  ['ended', (d, rng) => void (d.expires = BigInt(DIFF_NOW_MS - rng.pick([1, 1000, DIFF_NOW_MS])))],
  ['ends 1 ms more than an hour ahead', (d) => void (d.expires = BigInt(DIFF_NOW_MS + HOUR_MS + 1))],
  ['ends far ahead', (d, rng) => void (d.expires = rng.pick([BigInt(DIFF_NOW_MS) * 2n, 2n ** 53n - 1n, 2n ** 53n, 2n ** 63n, 2n ** 64n - 1n]))],
  ['judged at its end time', (d) => judgedAt(d, 0)],
  ['judged 1 ms before its end (in time)', (d) => judgedAt(d, -1)],
  ['judged exactly an hour before its end (in time)', (d) => judgedAt(d, -HOUR_MS)],
  ['judged 1 ms more than an hour before its end', (d) => judgedAt(d, -HOUR_MS - 1)],
  ['reserved not zero', (d, rng) => void (d.reserved = rng.chance(50) ? Uint8Array.from({ length: 32 }, (_, i) => (i === rng.int(0, 31) ? 1 << rng.int(0, 7) : 0)) : rng.bytes(32))],
  ['aud empty', (d) => void (d.aud = new Uint8Array(0))],
  ['aud 129 bytes', (d) => void (d.aud = utf8('a'.repeat(129)))],
  ['aud not UTF-8', (d, rng) => void (d.aud = concatBytes(utf8('passkey:'), rng.pick([Uint8Array.of(0xff), Uint8Array.of(0xc3), Uint8Array.of(0xed, 0xa0, 0x80), Uint8Array.of(0xc0, 0xaf), Uint8Array.of(0xf4, 0x90, 0x80, 0x80), Uint8Array.of(0x80)])))],
  ['aud with a zero byte (text all the same)', (d) => void (d.aud = utf8('passkey:\0s1'))],
  ['aud length off by one', (d, rng) => void (d.audLength = d.aud.length + rng.pick([-1, 1]))],
  // ---- the challenge ----
  ['the other form\'s challenge', (d) => void (d.challengeRegistering = !d.challengeRegistering)],
  ['a challenge for another nonce', (d, rng) => void (d.challengeText = () => base64UrlEncode(rng.bytes(32)))],
  ['the challenge padded', (d) => void (d.challengeText = (c) => `${c}=`)],
  ['the challenge in the other base64 alphabet', (d) => void (d.challengeText = (c) => c.replaceAll('-', '+').replaceAll('_', '/'))],
  ['the challenge cut short', (d) => void (d.challengeText = (c) => c.slice(0, -1))],
  ['the challenge in hexadecimal', (d) => void (d.challengeText = () => toHex(challengeOf(d)))],
  // ---- the browser's statement ----
  ['type webauthn.create', (d, rng) => withClient(d, (m) => member(m, 'type', str('webauthn.create')), rng)],
  ['type of another kind', (d, rng) => withClient(d, (m) => member(m, 'type', rng.pick<J>([{ t: 'null' }, { t: 'num', v: '1' }, { t: 'arr', v: [str('webauthn.get')] }, str('webauthn.get '), str('')])), rng)],
  ['no type', (d, rng) => withClient(d, (m) => member(m, 'type', null), rng)],
  ['no challenge', (d, rng) => withClient(d, (m) => member(m, 'challenge', null), rng)],
  ['challenge of another kind', (d, rng) => withClient(d, (m) => member(m, 'challenge', rng.pick<J>([{ t: 'null' }, { t: 'num', v: '0' }, { t: 'arr', v: [] }])), rng)],
  ['no origin', (d, rng) => withClient(d, (m) => member(m, 'origin', null), rng)],
  ['an origin that is not allowed', (d, rng) => withClient(d, (m) => member(m, 'origin', str(rng.pick(['https://evil.example', 'https://auth.example/', 'https://auth.example:443', 'https://AUTH.example', 'http://auth.example', 'https://auth.example.evil.example', 'auth.example', 'null', '', 'https://auth.example ', `android:apk-key-hash:${'A'.repeat(43)}`]))), rng)],
  ['origin of another kind', (d, rng) => withClient(d, (m) => member(m, 'origin', rng.pick<J>([{ t: 'null' }, { t: 'arr', v: [str('https://auth.example')] }, { t: 'bool', v: true }])), rng)],
  ['an allowed origin with another pair\'s passkey domain', (d) => void (d.rpId = d.origin === 'http://localhost:8788' ? 'auth.example' : 'localhost')],
  ['the other allowed origin and its own passkey domain (a pair as good as the first)', (d) => {
    const other = d.origin === 'http://localhost:8788' ? DIFF_ORIGINS[0] : DIFF_ORIGINS[1];
    d.origin = other.origin;
    d.rpId = other.rp_id;
  }],
  ['crossOrigin not false', (d, rng) => withClient(d, (m) => [...member(m, 'crossOrigin', null), ['crossOrigin', rng.pick<J>([{ t: 'bool', v: true }, { t: 'null' }, str('false'), { t: 'num', v: '0' }, { t: 'arr', v: [] }, { t: 'obj', v: [] }, str('')])]], rng)],
  ['topOrigin present', (d, rng) => withClient(d, (m) => [...m, ['topOrigin', rng.pick<J>([str('https://auth.example'), str('https://evil.example'), { t: 'null' }, { t: 'bool', v: false }, str('')])]], rng)],
  ['a known field twice', (d, rng) => withClient(d, (m) => {
    const known = m.filter(([k]) => (KNOWN as readonly string[]).includes(k));
    // (A statement written by hand, by another fault of the same input, has no members here.)
    if (known.length === 0) return m;
    const again = rng.pick(known);
    const copy: [string, J] = [again[0], rng.chance(50) ? again[1] : randomValue(rng, 1)];
    return rng.chance(50) ? [...m, copy] : [copy, ...m];
  }, rng)],
  ['a known name twice inside a nested object (nothing wrong)', (d, rng) => withClient(d, (m) => [...m, ['x', { t: 'obj', v: [['type', str('webauthn.create')], ['type', { t: 'num', v: '1' }], ['topOrigin', str('x')], ['crossOrigin', { t: 'bool', v: true }]] }]], rng)],
  ['known names in another case (unknown fields, nothing wrong)', (d, rng) => withClient(d, (m) => [...m, ['Type', str('webauthn.create')], ['toporigin', str('x')], ['crossorigin', { t: 'bool', v: true }], ['origin ', str('https://evil.example')]], rng)],
  ['an unknown field nested 8 levels with the outer object (the deepest allowed)', (d, rng) => withClient(d, (m) => [...m, ['deep', chain(rng, 7)]], rng)],
  ['an unknown field nested 9 levels with the outer object', (d, rng) => withClient(d, (m) => [...m, ['deep', chain(rng, 8)]], rng)],
  ['a byte-order mark first', (d) => void (d.clientBytes = (b) => concatBytes(Uint8Array.of(0xef, 0xbb, 0xbf), b))],
  ['not UTF-8 inside an unknown string', (d, rng) => rawClient(d, (c, o) => concatBytes(utf8(std(c, o).slice(0, -1)), utf8(',"x":"'), rng.pick([Uint8Array.of(0x80), Uint8Array.of(0xc3), Uint8Array.of(0xed, 0xa0, 0x80), Uint8Array.of(0xc0, 0xaf), Uint8Array.of(0xf8, 0x88, 0x80, 0x80, 0x80), Uint8Array.of(0xff)]), utf8('"}')))],
  ['a surrogate escape alone or in the wrong order', (d, rng) => rawClient(d, (c, o) => std(c, o, `,"x":"${rng.pick(['\\uD800', '\\uDBFF', '\\uDC00', '\\uDFFF', '\\uD800\\uD800', '\\uD800\\u0041', '\\uD800x\\uDC00', '\\uDC00\\uD800', '\\ud83d \\ude00', '\\uD83D😀', '😀\\uDE00'])}"`))],
  ['a surrogate pair written as two escapes (nothing wrong)', (d, rng) => rawClient(d, (c, o) => std(c, o, `,"x":"${rng.pick(['\\uD83D\\uDE00', '\\ud83d\\ude00', '\\uD800\\uDC00', '\\uDBFF\\uDFFF'])}"`))],
  ['a surrogate escape in a key', (d, rng) => rawClient(d, (c, o) => std(c, o, `,"${rng.pick(['\\uD800', '\\uDC00', '\\uD83D😀', '😀\\uDE00'])}":1`))],
  ['a raw control character in a string', (d, rng) => rawClient(d, (c, o) => std(c, o, `,"x":"${rng.pick(['\n', '\t', '\0', '\x1f', '\r'])}"`))],
  ['an escape JSON does not have', (d, rng) => rawClient(d, (c, o) => std(c, o, `,"x":"${rng.pick(['\\x41', '\\a', "\\'", '\\0', '\\u', '\\u12', '\\u123g', '\\U0041', '\\u{41}', '\\'])}"`))],
  ['a number JSON does not have', (d, rng) => rawClient(d, (c, o) => std(c, o, `,"x":${rng.pick(['01', '-01', '00', '+1', '-', '.5', '1.', '1.e5', '1e', '1e+', '0x10', '1_000', '--1', 'NaN', 'Infinity', '-Infinity', '1e1.5'])}`))],
  ['a number of any size (nothing wrong)', (d, rng) => rawClient(d, (c, o) => std(c, o, `,"x":${rng.pick(['1e999', '-1E-999', '123456789012345678901234567890123456789012345678901234567890', '0.000000000000000000000000000000000000000001', '-0', '0e0', '1E+2', '1.5e-3'])}`))],
  ['whitespace that is not JSON\'s', (d, rng) => rawClient(d, (c, o) => rng.pick([`${std(c, o)}\f`, `\v${std(c, o)}`, `${std(c, o)}\u00a0`, `${std(c, o)}\u2028`, std(c, o).replace(',', ',\f'), `${std(c, o)}\ufeff`, `${std(c, o)}\0`]))],
  ['JSON\'s own whitespace around every token (nothing wrong)', (d, rng) => rawClient(d, (c, o) => ` \t\r\n{ "type" :\t"webauthn.get"\n,\r"challenge"${rng.pick([' ', '\n'])}: "${c}" , "origin" : "${o}" } \r\n`)],
  ['a literal JSON does not have', (d, rng) => rawClient(d, (c, o) => std(c, o, `,"x":${rng.pick(['nul', 'Null', 'TRUE', 'truee', 'fals', 'undefined', 'None'])}`))],
  ['a trailing or a missing comma', (d, rng) => rawClient(d, (c, o) => rng.pick([std(c, o, ','), std(c, o).replace('{', '{,'), std(c, o, ',,"x":1'), std(c, o, ' "x":1'), std(c, o, ',"x":[1,]'), std(c, o, ',"x":[,1]'), std(c, o, ',"x":[1 2]')]))],
  ['a comment', (d, rng) => rawClient(d, (c, o) => rng.pick([std(c, o, '/*x*/'), `${std(c, o)}//x`, `${std(c, o).slice(0, -1)}\n#x\n}`]))],
  ['not an object, or more than one value', (d, rng) => rawClient(d, (c, o) => rng.pick([`[${std(c, o)}]`, `"${c}"`, 'null', '1', '', ' ', `${std(c, o)}${std(c, o)}`, `${std(c, o)} {}`, `${std(c, o)},`, std(c, o).slice(0, -1), `${std(c, o)}}`, `{${std(c, o)}`]))],
  ['single quotes or bare keys', (d, rng) => rawClient(d, (c, o) => rng.pick([std(c, o).replaceAll('"', "'"), std(c, o).replace('"type"', 'type'), std(c, o, ',x:1'), std(c, o, ",'x':1")]))],
  ['known keys and values written with escapes (nothing wrong)', (d) => rawClient(d, (c, o) => `{"\\u0074ype":"\\u0077ebauthn.get","challeng\\u0065":"${c}","\\u006Frigin":"${o.replaceAll('/', '\\/')}","cross\\u004frigin":false}`)],
  ['a known field again, its name written with an escape', (d, rng) => rawClient(d, (c, o) => std(c, o, rng.pick([',"\\u0074ype":"webauthn.get"', ',"ty\\u0070e":"webauthn.create"', ',"\\u006frigin":"https://evil.example"', ',"crossOrigi\\u006e":false', ',"challeng\\u0065":"x"'])))],
  ['topOrigin, its name written with an escape', (d) => rawClient(d, (c, o) => std(c, o, ',"top\\u004frigin":"https://evil.example"'))],
  ['the statement exactly 1,024 bytes (the most allowed)', (d) => rawClient(d, (c, o) => std(c, o, `,"x":"${'a'.repeat(1024 - utf8(std(c, o, ',"x":""')).length)}"`))],
  ['the statement 1,025 bytes', (d) => rawClient(d, (c, o) => std(c, o, `,"x":"${'a'.repeat(1025 - utf8(std(c, o, ',"x":""')).length)}"`))],
  // ---- the authenticator's statement ----
  ['the hash of a passkey domain that is not allowed', (d, rng) => void (d.rpId = rng.pick(['evil.example', 'Auth.example', 'auth.example.', 'https://auth.example', '']))],
  ['one bit of the domain hash changed', (d, rng) => void (d.authBytes = (b) => Uint8Array.from(b, (x, i) => (i === rng.int(0, 31) ? x ^ (1 << rng.int(0, 7)) : x)))],
  ['user not present', (d) => void (d.flags &= ~0x01)],
  ['user not verified', (d) => void (d.flags &= ~0x04)],
  ['no flags at all', (d) => void (d.flags = 0)],
  ['backed up without being able to be', (d) => void (d.flags = (d.flags | 0x10) & ~0x08)],
  ['any flags byte', (d, rng) => void (d.flags = rng.int(0, 255))],
  ['authenticator data 36 bytes', (d) => void (d.authBytes = (b) => b.slice(0, 36))],
  ['authenticator data 513 bytes', (d) => void (d.authBytes = (b) => concatBytes(b.slice(0, 37), new Uint8Array(513 - 37)))],
  ['authenticator data 37 bytes, or 512 (the limits)', (d, rng) => void (d.authBytes = (b) => (rng.chance(50) ? b.slice(0, 37) : concatBytes(b.slice(0, 37), rng.bytes(512 - 37))))],
  ['authenticator data length off by one', (d, rng) => void (d.authLength = 37 + d.authTail.length + rng.pick([-1, 1]))],
  // ---- the key of a registering proof ----
  ['key: another compressed prefix', (d, rng, keys) => {
    asRegistering(d, rng, keys, 1);
    d.key = concatBytes(Uint8Array.of(rng.pick([0, 1, 4, 5, 6, 7, 0xff])), d.key.slice(1));
  }],
  ['key: the other parity of Y (another key)', (d, rng, keys) => {
    asRegistering(d, rng, keys, 1);
    d.key = concatBytes(Uint8Array.of(d.key[0]! ^ 1), d.key.slice(1));
  }],
  ['key: X at or above the field prime', (d, rng, keys) => {
    asRegistering(d, rng, keys, 1);
    d.key = concatBytes(Uint8Array.of(2), be(rng.pick([P, P + 5n, 2n ** 256n - 1n]), 32));
  }],
  ['key: an X with no point on the curve', (d, rng, keys) => {
    asRegistering(d, rng, keys, 1);
    let x = big(rng.bytes(31));
    while (onCurve(x)) x += 1n;
    d.key = concatBytes(Uint8Array.of(rng.pick([2, 3])), be(x, 32));
  }],
  ['key: an X with a point on the curve that nobody signed with', (d, rng, keys) => {
    asRegistering(d, rng, keys, 1);
    let x = big(rng.bytes(31));
    while (!onCurve(x)) x += 1n;
    d.key = concatBytes(Uint8Array.of(rng.pick([2, 3])), be(x, 32));
  }],
  ['key: another key of the same kind', (d, rng, keys) => {
    asRegistering(d, rng, keys, d.signer.alg);
    d.key = otherKey(d, rng, keys, d.alg).key;
  }],
  ['key: an RSA modulus that is even, or short by a bit', (d, rng, keys) => {
    asRegistering(d, rng, keys, 2);
    const n = d.key.slice(4, 260);
    if (rng.chance(50)) n[255]! &= 0xfe;
    else n[0]! &= 0x7f;
    d.key = rsaForm(n, Uint8Array.of(1, 0, 1));
  }],
  ['key: an RSA modulus of another length', (d, rng, keys) => {
    asRegistering(d, rng, keys, 2);
    const n = d.key.slice(4, 260);
    d.key = rsaForm(rng.pick([concatBytes(Uint8Array.of(0), n), n.slice(1), concatBytes(Uint8Array.of(1), n)]), Uint8Array.of(1, 0, 1));
  }],
  ['key: an RSA exponent in another form', (d, rng, keys) => {
    asRegistering(d, rng, keys, 2);
    d.key = rsaForm(d.key.slice(4, 260), rng.pick([Uint8Array.of(3), Uint8Array.of(0, 1, 0, 1), Uint8Array.of(1, 0, 3), Uint8Array.of(1, 0, 0), Uint8Array.of(1, 0), Uint8Array.of(0, 0, 3)]));
  }],
  ['an algorithm byte that is not one', (d, rng, keys) => {
    asRegistering(d, rng, keys, d.signer.alg);
    d.alg = rng.pick([0, 3, 4, 7, 0xff]);
  }],
  ['the other algorithm\'s byte over this key', (d, rng, keys) => {
    asRegistering(d, rng, keys, d.signer.alg);
    d.alg = d.alg === 1 ? 2 : 1;
  }],
  // ---- the signature ----
  ['signature: the upper twin', (d, rng, keys) => {
    useKind(d, rng, keys, 1);
    d.sig = (s) => rs(big(s.slice(0, 32)), N - big(s.slice(32)));
  }],
  ['signature: r or s zero, or at the order', (d, rng, keys) => {
    useKind(d, rng, keys, 1);
    d.sig = (s) => rng.pick([rs(0n, big(s.slice(32))), rs(big(s.slice(0, 32)), 0n), rs(N, big(s.slice(32))), rs(big(s.slice(0, 32)), N), rs(2n ** 256n - 1n, 1n)]);
  }],
  ['signature: r just below the order (in range, not a signature)', (d, rng, keys) => {
    useKind(d, rng, keys, 1);
    d.sig = (s) => rs(N - 1n, big(s.slice(32)));
  }],
  ['signature: one bit changed', (d, rng) => void (d.sig = (s) => Uint8Array.from(s, (x, i) => (i === rng.int(0, s.length - 1) ? x ^ (1 << rng.int(0, 7)) : x)))],
  ['signature: another key\'s', (d, rng, keys) => void (d.signer = otherKey(d, rng, keys, d.signer.alg))],
  ['signature: over another message', (d, rng) => void (d.signed = (m) => rng.pick([concatBytes(m, Uint8Array.of(0)), sha256(m), m.slice(1), Uint8Array.from(m, (x, i) => (i === 32 ? x ^ 0x08 : x))]))],
  ['signature: of another size', (d, rng) => void (d.sig = (s) => rng.pick([s.slice(1), concatBytes(s, Uint8Array.of(1)), new Uint8Array(0), rng.bytes(255), rng.bytes(257), s.slice(0, 32), rng.bytes(128)]))],
  ['signature: the other algorithm\'s size', (d, rng) => void (d.sig = (s) => (s.length === 64 ? rng.bytes(256) : concatBytes(rng.bytes(64).map((x, i) => (i % 32 === 0 ? x & 0x3f : x | 1)))))],
  ['signature: RSA value plus the modulus (the same number, another form), or a value above the modulus', (d, rng, keys) => {
    useKind(d, rng, keys, 2);
    d.sig = (s) => {
      const twin = big(s) + big(d.signer.key.slice(4, 260));
      return twin < 2n ** 2048n ? be(twin, 256) : Uint8Array.from(s, (x, i) => (i === 0 ? 0xff : x));
    };
  }],
  ['signature length off by one', (d, rng) => void (d.sigLength = (d.signer.alg === 1 ? 64 : 256) + rng.pick([-1, 1]))],
  // ---- the record of an ordinary proof ----
  ['a credential id with no record', (d, rng) => {
    asOrdinary(d, rng);
    d.cred = rng.bytes(32);
  }],
  ['a key fingerprint with no record', (d, rng) => {
    asOrdinary(d, rng);
    d.keyId = rng.bytes(32);
  }],
  ['another passkey\'s place in the records', (d, rng, keys) => {
    asOrdinary(d, rng);
    const other = otherKey(d, rng, keys, d.signer.alg);
    d.cred = rng.pick(other.creds);
    d.keyId = other.keyId;
  }],
  ['this key\'s fingerprint under another passkey\'s credential id', (d, rng, keys) => {
    asOrdinary(d, rng);
    d.cred = rng.pick(otherKey(d, rng, keys, d.signer.alg).creds);
  }],
  ['a record of the other algorithm', (d, rng, keys) => {
    asOrdinary(d, rng);
    const other = rng.pick(keys.filter((k) => k.alg !== d.signer.alg));
    d.cred = rng.pick(other.creds);
    d.keyId = other.keyId;
  }],
  [OFF_CURVE_RECORD_FAULT, (d, rng, keys) => {
    // Signed by a real ES256 key, so the signature has the record's size and a right form.
    useKind(d, rng, keys, 1);
    asOrdinary(d, rng);
    d.cred = rng.pick(DIFF_OFF_CURVE_RECORD.creds);
    d.keyId = DIFF_OFF_CURVE_RECORD.keyId;
  }],
  // ---- the structure ----
  ['another version', (d, rng) => void (d.version = rng.pick([0, 2, 3, 0xff]))],
  ['a form byte that is not one', (d, rng) => void (d.formByte = rng.pick([2, 3, 0x80, 0xff]))],
  ['the other form\'s byte over this layout', (d) => void (d.formByte ^= 1)],
  ['cut short', (d, rng) => void (d.bytes = (b) => b.slice(0, rng.int(0, b.length - 1)))],
  ['bytes after the end', (d, rng) => void (d.bytes = (b) => concatBytes(b, rng.bytes(rng.pick([1, 1, 2, 4, 32]))))],
  ['client data length off by one', (d, rng) => void (d.clientLength = rng.pick([-1, 1]))],
  ['a length of 4,294,967,295', (d, rng) => void (rng.chance(34) ? (d.audLength = 0xffffffff) : rng.chance(50) ? (d.authLength = 0xffffffff) : (d.sigLength = 0xffffffff))],
  // ---- the text ----
  ['text: no prefix, or another', (d, rng) => void (d.text = (t) => rng.pick([t.slice(8), `Passkey:${t.slice(8)}`, ` ${t}`, `passkey;${t.slice(8)}`, `passkey${t.slice(8)}`, '']))],
  ['text: padding', (d, rng) => void (d.text = (t) => `${t}${rng.pick(['=', '==', '%3D'])}`)],
  ['text: a character outside the alphabet', (d, rng) => void (d.text = (t) => {
    const at = rng.int(8, t.length - 1);
    return `${t.slice(0, at)}${rng.pick(['+', '/', ' ', '.', '\n', 'é', '=', '\0', '😀'])}${t.slice(at + 1)}`;
  })],
  ['text: a character dropped or added', (d, rng) => void (d.text = (t) => {
    const at = rng.int(8, t.length - 1);
    return rng.chance(50) ? `${t.slice(0, at)}${t.slice(at + 1)}` : `${t.slice(0, at)}${rng.pick(['A', 'Q', '-', '_', '9'])}${t.slice(at)}`;
  })],
  ['text: the prefix twice', (d) => void (d.text = (t) => `passkey:${t}`)],
  ['text: longer than 4,096 characters', (d, rng) => void (d.text = (t) => t + 'A'.repeat(4097 - t.length + rng.pick([0, 1, 3, 4, 400])))],
  ['text: exactly 4,096 characters (read, and wrong for what it holds)', (d) => void (d.text = (t) => t + 'A'.repeat(4096 - t.length))],
  [OVER_IN_BYTES_FAULT, (d) => void (d.text = (t) => t + 'é'.repeat(Math.ceil((4097 - t.length) / 2)))],
];
// `clientLength` above is relative; `finish` needs the real number.
const CLIENT_LENGTH_FAULT = 'client data length off by one';

// ---------------------------------------------------------------------------------------------------------------
// The corpus

export interface DiffCase {
  /** How the input was made. */
  what: string;
  proof: string;
  /** The time it is judged at, when not the context's. */
  now_ms?: number;
  /** `expires_at_ms` is beyond 2^53 − 1, which the TypeScript verifier refuses as it reads the proof (a number cannot
   *  hold it) and the contract at check 3: see differential.rs on the order of the checks. */
  far?: true;
  /** `ok` or the TypeScript verifier's refusal code. */
  verdict: string;
  registering?: boolean;
  sub?: string;
  aud?: string;
  nonce?: string;
  cred?: string;
  rp_id?: string;
  origin?: string;
  backup_eligible?: boolean;
  backed_up?: boolean;
}
export interface DiffCorpus {
  _comment: string;
  version: 1;
  seed: number;
  context: { now_ms: number; origins: { rp_id: string; origin: string }[] };
  records: { cred: string; key_id: string; alg: number; public_key: string }[];
  cases: DiffCase[];
}

let cachedKeys: TestKey[] | null = null;
const testKeys = (): TestKey[] => (cachedKeys ??= [esKey('es256 key 1'), esKey('es256 key 2'), esKey('es256 key 3'), rsKey('rs256 key 1'), rsKey('rs256 key 2')]);

/** One input and how it was made. */
function input(rng: Rng, keys: readonly TestKey[]): { what: string; proof: string; nowMs: number } {
  const d = draft(rng, keys);
  const kind = rng.int(0, 99);
  const fault = (): void => {
    const [name, apply] = rng.pick(FAULTS);
    apply(d, rng, keys);
    if (name === CLIENT_LENGTH_FAULT) {
      const off = d.clientLength!;
      delete d.clientLength;
      const before = d.clientBytes;
      // The length is known only once the statement is written: lie about it there.
      d.clientBytes = (b) => {
        const out = before(b);
        d.clientLength = out.length + off;
        return out;
      };
    }
    d.what.push(name);
  };
  if (kind < 18) {
    // Right, in any of the spellings and shapes that are right.
    withClient(d, (m) => (harmless(rng, m), m), rng);
    d.what.push('right');
  } else if (kind < 64) {
    fault();
  } else if (kind < 71) {
    fault();
    fault();
  } else if (kind < 85) {
    // A statement nobody chose a verdict for, signed.
    withClient(d, (m) => (perturb(rng, m), m), rng);
    d.spelling = { plain: false };
    d.what.push('a generated statement');
  } else if (kind < 94) {
    // A right statement with a few bytes of its text changed, then signed.
    withClient(d, (m) => (harmless(rng, m), m), rng);
    const before = d.clientBytes;
    d.clientBytes = (b) => mutate(rng, before(b), TOKENS, rng.int(1, 2));
    d.what.push('a statement with bytes changed, signed');
  } else {
    // A right proof with a few of its bytes changed after the signature.
    const before = d.bytes;
    d.bytes = (b) => mutate(rng, before(b), [Uint8Array.of(0), Uint8Array.of(0xff), Uint8Array.of(1, 0, 0, 0), Uint8Array.of(0xff, 0xff, 0xff, 0xff)], rng.int(1, 3));
    d.what.push('bytes changed after the signature');
  }
  const proof = finish(rng, d);
  return { what: d.what.join(' + '), proof, nowMs: d.nowMs };
}

/** `count` inputs from `seed`, each with the TypeScript verifier's verdict. */
export async function generateDiffCorpus(seed: number, count: number): Promise<DiffCorpus> {
  const rng = generator(seed);
  const keys = testKeys();
  const records = new Map<string, PasskeyKey>();
  for (const k of [...keys, DIFF_OFF_CURVE_RECORD]) for (const cred of k.creds) records.set(`${toHex(cred)}/${toHex(k.keyId)}`, { alg: k.alg, key: k.key });
  const origins = DIFF_ORIGINS.map((o) => ({ rpId: o.rp_id, origin: o.origin }));
  const cases: DiffCase[] = [];
  while (cases.length < count) {
    const made = input(rng, keys);
    const record = (cred: Uint8Array, keyId: Uint8Array): PasskeyKey | null => records.get(`${toHex(cred)}/${toHex(keyId)}`) ?? null;
    const result = await verifyPasskeyProof(made.proof, { nowMs: made.nowMs, origins, record });
    // The order of the fields is the order they are written in, so the pieces are spread in the file's order.
    const at: Pick<DiffCase, 'now_ms'> = made.nowMs !== DIFF_NOW_MS ? { now_ms: made.nowMs } : {};
    // An end time beyond 2^53 − 1, which this verifier refuses as it reads the proof: "too far ahead" at any time,
    // even the latest a number can hold (any other end time has passed by then).
    let far: Pick<DiffCase, 'far'> = {};
    if (!result.ok && result.code === 'expires_too_far') {
      const atTheEndOfTime = await verifyPasskeyProof(made.proof, { nowMs: Number.MAX_SAFE_INTEGER, origins, record });
      if (!atTheEndOfTime.ok && atTheEndOfTime.code === 'expires_too_far') far = { far: true };
    }
    const p = result.ok ? result.proof : null;
    const verdict: Omit<DiffCase, 'what' | 'proof' | 'now_ms' | 'far'> = p
      ? { verdict: 'ok', registering: p.form === 'registering', sub: p.sub, aud: p.aud, nonce: p.nonce, cred: toHex(p.cred), rp_id: p.rpId, origin: p.origin, backup_eligible: p.backupEligible, backed_up: p.backedUp }
      : { verdict: result.ok ? 'ok' : result.code };
    cases.push({ what: made.what, proof: made.proof, ...at, ...far, ...verdict });
  }
  return {
    _comment:
      'Generated by packages/core/test/passkey-diff.ts and held current by test/passkey-diff.test.ts: inputs for the passkey verifier, each with the TypeScript verifier\'s verdict (`verdict`: ok or a refusal code of src/passkey/errors.ts). The contract\'s tests give the same inputs to webauthn.rs and compare (contracts/hana-signer/src/tests/webauthn/differential.rs). Test-only keys that anyone can make again from the generator: never use one for anything real; no private key is in this file. Not an address input.',
    version: 1,
    seed,
    context: { now_ms: DIFF_NOW_MS, origins: DIFF_ORIGINS.map((o) => ({ ...o })) },
    records: [...records.entries()].map(([place, k]) => ({ cred: place.slice(0, 64), key_id: place.slice(65), alg: k.alg, public_key: toHex(k.key) })),
    cases,
  };
}

/** The corpus as it is written: one case a line, so a change to it reads as a change to those cases. */
export function diffCorpusText(c: DiffCorpus): string {
  const head = JSON.stringify({ _comment: c._comment, version: c.version, seed: c.seed, context: c.context, records: c.records }, null, 2);
  return `${head.slice(0, -2)},\n  "cases": [\n${c.cases.map((x) => `    ${JSON.stringify(x)}`).join(',\n')}\n  ]\n}\n`;
}
