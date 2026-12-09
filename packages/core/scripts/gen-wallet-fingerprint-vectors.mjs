#!/usr/bin/env node
// Writes test/vectors/wallet-fingerprint-v1.json: worked examples of instant sign-in's wallet fingerprint
// (docs/instant-signin-spec.md "The fingerprint" and "What authorises a write"; D982 piece 1): each chain's entry, the
// write payload, the counter-0 session message and a signature over it, the inputs that must give other entries, the
// inputs and writes that must be refused, and signatures that must not verify (refused_signatures, for the contract). An independent implementation (node:crypto and Buffer only, its own StrKey encoder;
// the EVM addresses are EIP-55's own examples, so no keccak is needed here) that src/wallet-fingerprint must agree with
// byte for byte (test/wallet-fingerprint.test.ts), and that the contract's tests are to read unchanged (piece 2).
// Test-only keys; the file's SHA-256 is pinned in the test.
//
//   node packages/core/scripts/gen-wallet-fingerprint-vectors.mjs

import { createHash, createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'test', 'vectors', 'wallet-fingerprint-v1.json');

const hex = (b) => Buffer.from(b).toString('hex');
const sha256 = (b) => createHash('sha256').update(b).digest();
const ascii = (s) => Buffer.from(s, 'utf8');
const u32 = (n) => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n);
  return b;
};
const u64 = (n) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(n));
  return b;
};
const str = (s) => Buffer.concat([u32(Buffer.byteLength(s, 'utf8')), ascii(s)]);
const concat = (parts) => Buffer.concat(parts.map(([, b]) => b));
const seedKey = (seed) => createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed]), format: 'der', type: 'pkcs8' });
const pubOf = (seed) => Buffer.from(createPublicKey(seedKey(seed)).export({ format: 'jwk' }).x, 'base64url');

// SEP-23 StrKey: base32(version ‖ payload ‖ crc16-xmodem LE), RFC 4648 alphabet, no padding.
function crc16(bytes) {
  let crc = 0;
  for (const byte of bytes) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc;
}
function base32(bytes) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += alphabet[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += alphabet[(value << (5 - bits)) & 31];
  return out;
}
function strkey(version, payload) {
  const raw = Buffer.concat([Buffer.from([version]), payload]);
  const crc = crc16(raw);
  return base32(Buffer.concat([raw, Buffer.from([crc & 0xff, crc >> 8])]));
}

// ---- fixed inputs ----
const DOMAIN = 'hana-id/wallet-fingerprint/v1';
const WRITE_PREFIX = 'hana-id-wallet-fp-v1:';
const SESSION_DOMAIN = 'hana-id-session-v1:';
const SIGNER = 'hana-signer.testnet';
const PATH = 'scope_demo#google#109876543210987654321#0';
const SALT = Buffer.from(Array.from({ length: 32 }, (_, i) => 0x40 + i));
const GENERATION = 1;
const DERIVATION_VERSION = 1;
const SESSION_SEED = Buffer.alloc(32, 9);
const SESSION_PK = pubOf(SESSION_SEED);
const STELLAR_PK = pubOf(Buffer.alloc(32, 1));
const ADDRESSES = {
  stellar: strkey(6 << 3, STELLAR_PK),
  // EIP-55's own test vectors (https://eips.ethereum.org/EIPS/eip-55).
  evm: '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed',
  near: hex(pubOf(Buffer.alloc(32, 3))),
};
const OTHER_EVM = '0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359';

const base = (chain) => ({ signer: SIGNER, path: PATH, generation: GENERATION, derivation_version: DERIVATION_VERSION, chain, address: ADDRESSES[chain], salt_hex: hex(SALT) });

const entryParts = (i) => [
  [`"${DOMAIN}" (29 bytes, no length)`, ascii(DOMAIN)],
  ['0x00 (ends the text)', Buffer.from([0])],
  ['salt (32)', Buffer.from(i.salt_hex, 'hex')],
  [`borsh(signer "${i.signer}")`, str(i.signer)],
  [`borsh(path "${i.path}")`, str(i.path)],
  [`generation ${i.generation} (u32 LE)`, u32(i.generation)],
  [`derivation_version ${i.derivation_version} (u32 LE)`, u32(i.derivation_version)],
  [`borsh(chain "${i.chain}")`, str(i.chain)],
  [`borsh(address "${i.address}")`, str(i.address)],
];
const entryOf = (i) => sha256(concat(entryParts(i)));
const entryExample = (title, i) => {
  const parts = entryParts(i);
  return { title, input: i, parts: parts.map(([label, b]) => [label, hex(b)]), preimage_hex: hex(concat(parts)), entry_hex: hex(sha256(concat(parts))) };
};

// ---- entries ----
const entries = {
  stellar: entryExample('Stellar entry: G… StrKey of the Ed25519 key of seed [1; 32]', base('stellar')),
  evm: entryExample('EVM entry: EIP-55 (EIP-55\'s first example)', base('evm')),
  near: entryExample('NEAR entry: the implicit account id of the Ed25519 key of seed [3; 32]', base('near')),
};

// ---- inputs that must give another entry (each one change from the EVM entry) ----
const saltFlipped = Buffer.from(SALT);
saltFlipped[31] ^= 1;
const variations = [
  ['the salt\'s last byte flipped', { salt_hex: hex(saltFlipped) }],
  ['another signer account', { signer: 'hana-signer-other.testnet' }],
  ['another sub in the path', { path: 'scope_demo#google#109876543210987654322#0' }],
  ['another scope in the path', { path: 'scope_other#google#109876543210987654321#0' }],
  ['key_index 1 in the path', { path: 'scope_demo#google#109876543210987654321#1' }],
  ['generation 2', { generation: 2 }],
  ['derivation_version 2', { derivation_version: 2 }],
  ['another EVM address (EIP-55\'s second example)', { address: OTHER_EVM }],
  // Multi-byte UTF-8 in the sub (2, 3 and 4 bytes a character): borsh counts bytes, not characters.
  ['a short scope and a multi-byte sub ("é漢😀", 9 UTF-8 bytes)', { path: 's#google#é漢😀#0' }],
  ['key_index 2^31 − 1, the largest', { path: 'scope_demo#google#109876543210987654321#2147483647' }],
  // The signer and the path's text joined are the same as the base's ("hana-signer.testne" + "tscope_demo#…" is
  // "hana-signer.testnet" + "scope_demo#…"): only the length prefixes tell them apart.
  ['one character moved from the signer to the path (same text joined)', { signer: 'hana-signer.testne', path: `t${PATH}` }],
].map(([what, change]) => entryExample(`EVM entry with ${what}`, { ...base('evm'), ...change }));

// ---- inputs that must be refused, never hashed ----
const STELLAR = ADDRESSES.stellar;
const flipLast = (s) => s.slice(0, -1) + (s.endsWith('A') ? 'B' : 'A');
const refusedAddresses = [
  ['evm', ADDRESSES.evm.toLowerCase(), 'EVM in lowercase: not EIP-55'],
  ['evm', `0x${ADDRESSES.evm.slice(2).toUpperCase()}`, 'EVM in uppercase: not EIP-55'],
  ['evm', '0x5AAeb6053F3E94C9b9A09f33669435E7Ef1BeAed', 'EVM with one letter\'s case changed: a bad EIP-55 checksum'],
  ['evm', ADDRESSES.evm.slice(2), 'EVM without 0x'],
  ['evm', `0X${ADDRESSES.evm.slice(2)}`, 'EVM with 0X'],
  ['evm', `${ADDRESSES.evm}00`, 'EVM, 21 bytes'],
  ['evm', ` ${ADDRESSES.evm}`, 'EVM with a leading space'],
  ['stellar', STELLAR.toLowerCase(), 'Stellar in lowercase'],
  ['stellar', flipLast(STELLAR), 'Stellar with a bad checksum'],
  ['stellar', strkey(18 << 3, STELLAR_PK), 'Stellar: an S… secret-seed StrKey'],
  ['stellar', strkey(2 << 3, STELLAR_PK), 'Stellar: a C… contract StrKey'],
  ['stellar', STELLAR.slice(0, -1), 'Stellar, 55 characters'],
  ['stellar', `${STELLAR}\n`, 'Stellar with a trailing newline'],
  ['near', ADDRESSES.near.toUpperCase(), 'NEAR implicit id in uppercase'],
  ['near', `0x${ADDRESSES.near}`, 'NEAR implicit id with 0x'],
  ['near', `ed25519:${ADDRESSES.near}`, 'NEAR with a key prefix'],
  ['near', ADDRESSES.near.slice(0, 62), 'NEAR implicit id, 31 bytes'],
  ['near', 'alice.testnet', 'NEAR named account: not an implicit id'],
  ['near', `0x${'ab'.repeat(20)}`, 'NEAR ETH-implicit account: not an Ed25519 implicit id'],
  ['evm', STELLAR, 'a Stellar address under the chain name "evm"'],
  ['stellar', ADDRESSES.evm, 'an EVM address under the chain name "stellar"'],
  ['near', ADDRESSES.evm, 'an EVM address under the chain name "near"'],
].map(([chain, address, title]) => ({ title, input: { ...base(chain), address } }));
const refusedChains = ['Stellar', 'EVM', 'eth', 'eip155', 'solana', 'near ', '', 'stellar\u0000'].map((chain) => ({
  title: `chain name ${JSON.stringify(chain)}: not in the fixed list`,
  input: { ...base('evm'), chain },
}));
const refusedOther = [
  ['salt of 31 bytes', { salt_hex: hex(SALT.subarray(0, 31)) }],
  ['salt of 33 bytes', { salt_hex: hex(Buffer.concat([SALT, Buffer.from([0])])) }],
  ['empty salt', { salt_hex: '' }],
  ['signer not a NEAR account id', { signer: 'Hana-Signer.testnet' }],
  ['empty signer', { signer: '' }],
  ['path with three parts', { path: 'scope_demo#google#109876543210987654321' }],
  ['path with an empty sub', { path: 'scope_demo#google##0' }],
  ['path with key_index 01', { path: 'scope_demo#google#109876543210987654321#01' }],
  ['path with key_index 2^31', { path: 'scope_demo#google#109876543210987654321#2147483648' }],
  ['generation 2^32', { generation: 4294967296 }],
  ['generation -1', { generation: -1 }],
  ['derivation_version 1.5', { derivation_version: 1.5 }],
].map(([what, change]) => ({ title: what, input: { ...base('evm'), ...change } }));

// ---- the write ----
const writeParts = (list) => [
  [`"${WRITE_PREFIX}"`, ascii(WRITE_PREFIX)],
  [`borsh(signer "${SIGNER}")`, str(SIGNER)],
  [`borsh(path "${PATH}")`, str(PATH)],
  [`generation ${GENERATION} (u32 LE)`, u32(GENERATION)],
  [`derivation_version ${DERIVATION_VERSION} (u32 LE)`, u32(DERIVATION_VERSION)],
  [`count ${list.length} (u32 LE)`, u32(list.length)],
  ...list.flatMap((chain) => [
    [`borsh(chain "${chain}")`, str(chain)],
    [`entry (${chain}, 32)`, Buffer.from(entries[chain].entry_hex, 'hex')],
  ]),
];
const writeExample = (title, list) => {
  const parts = writeParts(list);
  const payload = concat(parts);
  const messageParts = [
    [`"${SESSION_DOMAIN}"`, ascii(SESSION_DOMAIN)],
    ['counter 0 (u64 LE)', u64(0)],
    ['sha256(payload)', sha256(payload)],
  ];
  const message = concat(messageParts);
  return {
    title,
    input: { signer: SIGNER, path: PATH, generation: GENERATION, derivation_version: DERIVATION_VERSION, entries: list.map((chain) => ({ chain, entry_hex: entries[chain].entry_hex })) },
    payload_parts: parts.map(([label, b]) => [label, hex(b)]),
    payload_hex: hex(payload),
    message_parts: messageParts.map(([label, b]) => [label, hex(b)]),
    message_hex: hex(message),
    signature_hex: hex(sign(null, message, seedKey(SESSION_SEED))),
  };
};
const anEntry = entries.evm.entry_hex;
const ent = (chain) => [chain, entries[chain].entry_hex];
const refusedWrites = [
  ['the three entries out of order (near, evm, stellar)', [ent('near'), ent('evm'), ent('stellar')]],
  ['near before evm', [ent('near'), ent('evm')]],
  ['evm before stellar', [ent('evm'), ent('stellar')]],
  ['no entries', []],
  ['four entries', [['stellar', anEntry], ['evm', anEntry], ['near', anEntry], ['stellar', anEntry]]],
  ['a chain twice', [['evm', anEntry], ['evm', anEntry]]],
  ['a chain name outside the list', [['solana', anEntry]]],
  ['an entry of 31 bytes', [['evm', anEntry.slice(0, 62)]]],
  ['an entry of 33 bytes', [['evm', `${anEntry}00`]]],
  // The contract refuses these with "An entry can't be all zeros" (PR 244).
  ['an all-zero entry', [['evm', '00'.repeat(32)]]],
  ['a valid stellar entry and an all-zero evm entry', [ent('stellar'), ['evm', '00'.repeat(32)]]],
].map(([title, list]) => ({
  title,
  input: { signer: SIGNER, path: PATH, generation: GENERATION, derivation_version: DERIVATION_VERSION, entries: list.map(([chain, entry_hex]) => ({ chain, entry_hex })) },
}));

// ---- signatures that must not verify as the "three" write, under the key named ----
const L = (1n << 252n) + 27742317777372353535851937790883648493n;
const leToBig = (b) => BigInt(`0x${hex(Buffer.from(b).reverse()) || '0'}`);
const bigToLe32 = (n) => Buffer.from(n.toString(16).padStart(64, '0'), 'hex').reverse();
const threeParts = writeParts(['stellar', 'evm', 'near']);
const threePayload = concat(threeParts);
const sessionMsg = (counter, payload) => Buffer.concat([ascii(SESSION_DOMAIN), u64(counter), sha256(payload)]);
const threeMessage = sessionMsg(0, threePayload);
const goodSig = sign(null, threeMessage, seedKey(SESSION_SEED));
// A bare create_session's proof (layouts.ts createProofPayload, independently): "hana-id-create-v1:" ‖ sha256(session
// nonce preimage), the preimage "hana-id/session/v1" ‖ borsh(signer) ‖ borsh(scope) ‖ pk ‖ expires u64 ‖ key_index u32 ‖
// max_uses u32 ‖ salt.
const noncePreimage = Buffer.concat([ascii('hana-id/session/v1'), str(SIGNER), str('scope_demo'), SESSION_PK, u64(1_800_000_000_000), u32(0), u32(1), Buffer.alloc(32, 5)]);
const createPayload = Buffer.concat([ascii('hana-id-create-v1:'), sha256(noncePreimage)]);
const sPlusL = Buffer.concat([goodSig.subarray(0, 32), bigToLe32(leToBig(goodSig.subarray(32)) + L)]);
const identityPoint = Buffer.concat([Buffer.from([1]), Buffer.alloc(31)]);
// D987: the other Ed25519 keys the contract refuses as session keys, each with the trivial signature R = identity,
// S = 0 (NEAR's env::ed25519_verify accepts that signature for the identity point and any message): the other seven
// small-order points in their canonical encodings, the two x = 0 points with the sign bit set, and encodings with
// y >= p = 2^255 - 19 (non-canonical).
const le = (h) => Buffer.from(h, 'hex');
const ff = (first, last) => Buffer.concat([Buffer.from([first]), Buffer.alloc(30, 0xff), Buffer.from([last])]);
const weakKeys = [
  ['a small-order public key of order 2 (y = p - 1)', ff(0xec, 0x7f)],
  ['a small-order public key of order 4 (y = 0)', Buffer.alloc(32)],
  ['a small-order public key of order 4 (y = 0, x negative)', Buffer.concat([Buffer.alloc(31), Buffer.from([0x80])])],
  ['a small-order public key of order 8 (26e8...05)', le('26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05')],
  ['a small-order public key of order 8 (26e8...85)', le('26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc85')],
  ['a small-order public key of order 8 (c717...7a)', le('c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a')],
  ['a small-order public key of order 8 (c717...fa)', le('c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac03fa')],
  ['a non-canonical key: the identity point with the sign bit set', Buffer.concat([Buffer.from([1]), Buffer.alloc(30), Buffer.from([0x80])])],
  ['a non-canonical key: the order-2 point with the sign bit set', ff(0xec, 0xff)],
  ['a non-canonical key: y = p (the order-4 point y = 0)', ff(0xed, 0x7f)],
  ['a non-canonical key: y = p + 1 (the identity point)', ff(0xee, 0x7f)],
];
// Re-review of PR 248, B3: the good signature moved to R' = R + T, T = (0, -1) of order 2, with S recomputed so the
// cofactored equation still holds: (x, y) + (0, -1) = (-x, -y), so R' is R's encoding with y -> p - y and the sign
// bit flipped; with r = S - k·a, S' = S + (k' - k)·a mod L (k, k' the challenges over R and R'; a the clamped scalar
// of the seed). A cofactored verifier (@noble/curves) accepts it; NEAR's env::ed25519_verify (cofactorless) refuses it.
const P25519 = (1n << 255n) - 19n;
const torsionSig = (() => {
  const R = goodSig.subarray(0, 32);
  const y = leToBig(Buffer.concat([R.subarray(0, 31), Buffer.from([R[31] & 0x7f])]));
  const sign = R[31] & 0x80;
  const r2 = bigToLe32((P25519 - y) % P25519);
  r2[31] = (r2[31] & 0x7f) | (sign ^ 0x80);
  const h = createHash('sha512').update(seedKey(SESSION_SEED).export({ format: 'der', type: 'pkcs8' }).subarray(16)).digest();
  const a32 = Buffer.from(h.subarray(0, 32));
  a32[0] &= 248;
  a32[31] &= 127;
  a32[31] |= 64;
  const a = leToBig(a32);
  const challenge = (rBytes) => leToBig(createHash('sha512').update(rBytes).update(SESSION_PK).update(threeMessage).digest()) % L;
  const s2 = (((leToBig(goodSig.subarray(32)) + (challenge(r2) - challenge(R)) * a) % L) + L) % L;
  return Buffer.concat([r2, bigToLe32(s2)]);
})();
const refusedSignatures = [
  ['the same payload signed at counter 1 (what derive_key would take)', SESSION_PK, sign(null, sessionMsg(1, threePayload), seedKey(SESSION_SEED)), 'refused', 'refused'],
  [
    'a create proof\'s signature at counter 0 (signer, scope_demo, this session key, expires 1800000000000, key_index 0, max_uses 1, salt [5; 32])',
    SESSION_PK,
    sign(null, sessionMsg(0, createPayload), seedKey(SESSION_SEED)),
    'refused',
    'refused',
  ],
  ['the right message signed by another key (seed [10; 32])', SESSION_PK, sign(null, threeMessage, seedKey(Buffer.alloc(32, 10))), 'refused', 'refused'],
  ['the valid signature with S + L (a non-canonical S)', SESSION_PK, sPlusL, 'refused', 'refused'],
  ["the valid key with R moved by a point of order 2 (R + T; S recomputed): the cofactored check accepts it, the contract's cofactorless one refuses it", SESSION_PK, torsionSig, 'refused', 'refused'],
  ['a small-order public key (the identity point) with the trivial signature R = identity, S = 0', identityPoint, Buffer.concat([identityPoint, Buffer.alloc(32)]), 'refused', 'refused'],
  ...weakKeys.map(([title, key]) => [`${title}, with the trivial signature`, key, Buffer.concat([identityPoint, Buffer.alloc(32)]), 'refused', 'refused']),
].map(([title, pk, signature, typescript, contract]) => ({
  title,
  write: 'three',
  public_key_hex: hex(pk),
  message_hex: hex(threeMessage),
  signature_hex: hex(signature),
  typescript,
  contract,
}));

const fixture = {
  _comment:
    'Generated by packages/core/scripts/gen-wallet-fingerprint-vectors.mjs (independent of src/wallet-fingerprint). Test-only values. docs/instant-signin-spec.md "The fingerprint" and "What authorises a write".',
  domain: DOMAIN,
  write_prefix: WRITE_PREFIX,
  session_domain: SESSION_DOMAIN,
  write_counter: 0,
  chains: ['stellar', 'evm', 'near'],
  generation: GENERATION,
  derivation_versions: [DERIVATION_VERSION],
  session_seed_hex: hex(SESSION_SEED),
  session_pk_hex: hex(SESSION_PK),
  addresses: ADDRESSES,
  entries,
  must_differ: variations,
  refused_entries: [...refusedAddresses, ...refusedChains, ...refusedOther],
  writes: {
    three: writeExample('Write of all three entries in the fixed order stellar, evm, near', ['stellar', 'evm', 'near']),
    one: writeExample('Write of the EVM entry alone', ['evm']),
    stellar_near: writeExample('Write of a subset, in order: stellar, near', ['stellar', 'near']),
    evm_near: writeExample('Write of a subset, in order: evm, near', ['evm', 'near']),
  },
  refused_writes: refusedWrites,
  refused_signatures: refusedSignatures,
};
writeFileSync(OUT, `${JSON.stringify(fixture, null, 2)}\n`);
console.log(`wrote ${OUT}`);
