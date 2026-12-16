#!/usr/bin/env node
// Writes test/vectors/derivation-v1-solana.json: the golden vectors of Solana's derivation v1 tuple ("solana",
// "ed25519", 0), added 2026-12-16 (D1095). An independent implementation, as gen-derivation-near-vectors.mjs is: HKDF
// from node:crypto HMAC, the Ed25519 public key and a signature from node:crypto, base58 from @scure/base. The test
// checks every address, export string and signature again with @solana/web3.js (a dev dependency, never in the vault).
// The CKD secrets S are read from the frozen test/vectors/derivation-v1.json, so these vectors share its inputs.
//
// Only account 0 exists for Solana (SOLANA_ACCOUNT): no other account is written.
//
// It refuses to overwrite a file whose content would change (an address-changing edit) unless --force is passed,
// which must never happen once the rule has shipped to an env whose addresses are kept.
//
//   node packages/core/scripts/gen-derivation-solana-vectors.mjs           # write if absent, else verify
//   node packages/core/scripts/gen-derivation-solana-vectors.mjs --force   # rewrite (before the rule ships only)
//
// The output holds test-only private keys derived from public test inputs; none of them is ever used on a network.

import { base58 } from '@scure/base';
import { createHmac, createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'test', 'vectors');
const OUT = join(DIR, 'derivation-v1-solana.json');
const BASE = JSON.parse(readFileSync(join(DIR, 'derivation-v1.json'), 'utf8'));

const EXTRACT_SALT = 'hana-id/chain-keys/v1/extract';
const EXPAND_LABEL = 'hana-id/chain-keys/v1/expand';
const TUPLE = ['solana', 'ed25519', 32];
/** The fixed message every vector signs (the signer is pinned too). */
const MESSAGE = 'hana solana vector';

const hex = (b) => Buffer.from(b).toString('hex');
const u32 = (n) => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n);
  return b;
};
const str = (s) => {
  const bytes = Buffer.from(s, 'utf8');
  return Buffer.concat([u32(bytes.length), bytes]);
};
const hmac = (key, data) => createHmac('sha256', key).update(data).digest();
const hkdfExtract = (salt, ikm) => hmac(salt, ikm);
function hkdfExpand(prk, info, length) {
  const blocks = [];
  let t = Buffer.alloc(0);
  for (let i = 1; Buffer.concat(blocks).length < length; i++) {
    t = hmac(prk, Buffer.concat([t, info, Buffer.from([i])]));
    blocks.push(t);
  }
  return Buffer.concat(blocks).subarray(0, length);
}
const info = (ns, curve, account) => Buffer.concat([str(EXPAND_LABEL), str(ns), str(curve), u32(account)]);

const privateKeyOf = (seed) => createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed]), format: 'der', type: 'pkcs8' });
const ed25519PublicKey = (seed) => Buffer.from(createPublicKey(privateKeyOf(seed)).export({ format: 'jwk' }).x, 'base64url');

if (BASE.extractSalt !== EXTRACT_SALT || BASE.expandLabel !== EXPAND_LABEL) throw new Error('derivation-v1.json names other labels');

const vectors = BASE.vectors.map((v) => {
  const prk = hkdfExtract(Buffer.from(EXTRACT_SALT, 'utf8'), Buffer.from(v.sHex, 'hex'));
  if (hex(prk) !== v.prkHex) throw new Error(`PRK mismatch for ${v.label}`);
  const sInfo = info(TUPLE[0], TUPLE[1], 0);
  const seed = hkdfExpand(prk, sInfo, TUPLE[2]);
  const pub = ed25519PublicKey(seed);
  return {
    label: v.label,
    sHex: v.sHex,
    prkHex: v.prkHex,
    solana: {
      account: 0,
      infoHex: hex(sInfo),
      seedHex: hex(seed),
      publicKeyHex: hex(pub),
      address: base58.encode(pub),
      exportBase58: base58.encode(Buffer.concat([seed, pub])),
      signatureHex: hex(sign(null, Buffer.from(MESSAGE, 'utf8'), privateKeyOf(seed))),
    },
  };
});

const out = {
  _comment:
    'FINAL derivation v1 Solana vectors (packages/core/scripts/gen-derivation-solana-vectors.mjs; D1095). Test-only keys from the public test inputs of derivation-v1.json. Changing this file changes every Solana address: see test/derivation-solana.test.ts.',
  version: 1,
  extractSalt: EXTRACT_SALT,
  expandLabel: EXPAND_LABEL,
  tuple: TUPLE,
  message: MESSAGE,
  vectors,
};
const text = `${JSON.stringify(out, null, 2)}\n`;

if (existsSync(OUT) && !process.argv.includes('--force')) {
  if (readFileSync(OUT, 'utf8') !== text) {
    console.error(`${OUT} differs from what this generator computes: address-changing edit. Refusing to overwrite (use --force only before the rule ships).`);
    process.exit(1);
  }
  console.log(`${OUT} is up to date (${vectors.length} vectors)`);
} else {
  writeFileSync(OUT, text);
  console.log(`wrote ${vectors.length} vectors to ${OUT}`);
}
