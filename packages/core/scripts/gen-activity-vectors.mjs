#!/usr/bin/env node
// Writes test/vectors/activity-v1.json: the bytes the vault frame's session key signs over its approval counts (the
// per-app usage report's browser-counted approvals, POST /v1/vault/activity), and an Ed25519 signature over each, made
// with a public test key.
//
//   "hana-id/activity/v1" ‖ 0x00 ‖ borsh(signer) ‖ borsh(app_id) ‖ session_pk(32) ‖ u64le(issued_at_ms) ‖ nonce(16)
//   ‖ u32le(count) ‖ count × (borsh(chain) ‖ borsh(kind) ‖ borsh(outcome) ‖ u32le(n))
//
// It is an independent implementation: node:crypto for Ed25519 and SHA-256, hand-written encoders. It imports nothing
// from src/. `packages/core/src/activity.ts` and the API's verifier must agree with it byte for byte. Not an address
// input: no path or key is derived from any of these bytes.
//
//   node packages/core/scripts/gen-activity-vectors.mjs           write the file
//   node packages/core/scripts/gen-activity-vectors.mjs --check   exit 1 unless the file on disk is what it writes

import { createHash, createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'test', 'vectors', 'activity-v1.json');

const hex = (b) => Buffer.from(b).toString('hex');
const ascii = (s) => Buffer.from(s, 'utf8');
const sha256 = (b) => createHash('sha256').update(b).digest();
const u32le = (n) => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n);
  return b;
};
const u64le = (n) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(n));
  return b;
};
const borsh = (s) => Buffer.concat([u32le(ascii(s).length), ascii(s)]);

// ---------------------------------------------------------------------------------------------------------------
// Inputs: a public test key (its seed is 32 bytes of 0x07; it guards nothing).

const SEED = Buffer.alloc(32, 7);
// PKCS#8 for an Ed25519 seed: the fixed 16-byte prefix of RFC 8410, then the 32-byte seed.
const privateKey = createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), SEED]), format: 'der', type: 'pkcs8' });
// The raw public key: the last 32 bytes of its SPKI encoding.
const SESSION_PK = createPublicKey(privateKey).export({ format: 'der', type: 'spki' }).subarray(-32);

const SIGNER = 'signer.test';
const APP_ID = 'app_4fJ9kQ2mZx7Lp0Rs';
const ISSUED_AT_MS = 1797500000000;
const NONCE = Buffer.from('00112233445566778899aabbccddeeff', 'hex');

// ---------------------------------------------------------------------------------------------------------------
// The rule, written out again here

const message = (i) =>
  Buffer.concat([
    ascii('hana-id/activity/v1'),
    Buffer.from([0]),
    borsh(i.signer),
    borsh(i.app_id),
    SESSION_PK,
    u64le(i.issued_at_ms),
    i.nonce,
    u32le(i.entries.length),
    ...i.entries.flatMap((e) => [borsh(e.chain), borsh(e.kind), borsh(e.outcome), u32le(e.n)]),
  ]);

function vector(name, i) {
  const m = message(i);
  return {
    name,
    signer: i.signer,
    app_id: i.app_id,
    issued_at_ms: i.issued_at_ms,
    nonce_hex: hex(i.nonce),
    entries: i.entries,
    message_hex: hex(m),
    message_bytes: m.length,
    message_sha256_hex: hex(sha256(m)),
    signature_hex: hex(sign(null, m, privateKey)),
  };
}

const base = { signer: SIGNER, app_id: APP_ID, issued_at_ms: ISSUED_AT_MS, nonce: NONCE };
const one = [{ chain: 'evm', kind: 'evm_tx', outcome: 'shown', n: 1 }];
const mixed = [
  { chain: 'evm', kind: 'evm_tx', outcome: 'shown', n: 12 },
  { chain: 'evm', kind: 'evm_tx', outcome: 'approved', n: 10 },
  { chain: 'evm', kind: 'evm_tx', outcome: 'rejected', n: 2 },
  { chain: 'stellar', kind: 'stellar_tx', outcome: 'auto', n: 200 },
  { chain: 'stellar', kind: 'raw', outcome: 'shown', n: 3 },
  { chain: 'near', kind: 'near_delegate', outcome: 'approved', n: 1 },
  { chain: 'solana', kind: 'solana_message', outcome: 'rejected', n: 4 },
  { chain: 'sui', kind: 'sui_tx', outcome: 'shown', n: 7 },
];
// Forty distinct keys: the four kinds a policy may cover with every outcome, then the others without `auto`.
const autoKinds = [['stellar', 'stellar_tx'], ['stellar', 'stellar_auth_entry'], ['evm', 'evm_tx'], ['evm', 'eip712']];
const otherKinds = [['stellar', 'raw'], ['evm', 'raw'], ['evm', 'personal_sign'], ['stellar', 'stellar_message'], ['near', 'near_tx'], ['near', 'near_message'], ['near', 'near_delegate'], ['evm', 'evm_sponsored'], ['solana', 'solana_tx'], ['solana', 'solana_message'], ['sui', 'sui_tx'], ['sui', 'sui_message']];
const forty = [
  ...autoKinds.flatMap(([chain, kind]) => ['shown', 'approved', 'rejected', 'auto'].map((outcome) => ({ chain, kind, outcome }))),
  ...otherKinds.flatMap(([chain, kind]) => ['shown', 'approved', 'rejected'].map((outcome) => ({ chain, kind, outcome }))),
]
  .slice(0, 40)
  .map((e, k) => ({ ...e, n: k + 1 }));

const file = {
  _comment:
    'Generated by packages/core/scripts/gen-activity-vectors.mjs (independent of src; node:crypto and hand-written encoders). ' +
    'The bytes the vault frame signs over its approval counts for POST /v1/vault/activity, and an Ed25519 signature by a public test key. ' +
    'Public test values only. Not an address input.',
  version: 1,
  inputs: { seed_hex: hex(SEED), session_public_key_hex: hex(SESSION_PK) },
  layout:
    '"hana-id/activity/v1" ‖ 0x00 ‖ borsh(signer) ‖ borsh(app_id) ‖ session_pk 32 ‖ issued_at_ms u64le ‖ nonce 16 ‖ count u32le ‖ count × (borsh(chain) ‖ borsh(kind) ‖ borsh(outcome) ‖ n u32le)',
  vectors: [
    vector('one entry', { ...base, entries: one }),
    vector('every chain and outcome, a raw request on Stellar, n at its limit', { ...base, entries: mixed }),
    vector('another app, another signer, another time and nonce', { signer: 'hana-signer.testnet', app_id: 'app_Z', issued_at_ms: 1, nonce: Buffer.alloc(16, 0xff), entries: one }),
    vector('the most entries one report may carry', { ...base, entries: forty }),
  ],
};

const text = `${JSON.stringify(file, null, 2)}\n`;
if (process.argv.includes('--check')) {
  if (readFileSync(OUT, 'utf8') !== text) {
    console.error(`${OUT} is not what this script writes`);
    process.exit(1);
  }
  console.log('activity-v1.json is up to date');
} else {
  writeFileSync(OUT, text);
  console.log(`wrote ${OUT}`);
}
