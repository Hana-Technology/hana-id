#!/usr/bin/env node
// Writes test/vectors/passkey-removal-v1.json: the nonces of removing a passkey from its wallet and of the link
// methods a passkey root may call (docs/passkey-spec.md "Removing a passkey: the design of its own piece", its
// "Worked vectors" table; D1005, D1013).
//
//   removal  the four `link_change` nonces with the actions `retire-root` and `cancel-retire-root`, by the root
//            passkey and by a backup. The field the link actions call `member` holds THE ACTOR's identity key.
//   links    what a passkey root signs to give its wallet a backup and to take one away (contract layout v7): the
//            `link_account` nonce, the `link_new` nonce of the backup's own token, and the `link_change` nonces
//            `cancel` and `unlink` (there the field names the member acted on).
//
// For a token the nonce is the `nonce` claim (base64url, no padding). For a passkey it is the 32-byte `nonce` field
// of an ORDINARY proof whose `aud` is `passkey:<scope_id>`; `challenge` is what the passkey then signs.
//
// It is an independent implementation: node:crypto for SHA-256 and hand-written encoders. It imports nothing from
// src/. `packages/core/src/links.ts` and the contract (`links.rs`, `retire.rs`) must agree with it byte for byte.
// Not an address input: no path or key is derived from any of these bytes.
//
//   node packages/core/scripts/gen-passkey-removal-vectors.mjs           write the file
//   node packages/core/scripts/gen-passkey-removal-vectors.mjs --check   exit 1 unless the file on disk is what it writes

import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'test', 'vectors', 'passkey-removal-v1.json');

const hex = (b) => Buffer.from(b).toString('hex');
const ascii = (s) => Buffer.from(s, 'utf8');
const sha256 = (b) => createHash('sha256').update(b).digest();
const b64u = (b) => Buffer.from(b).toString('base64url');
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
// Inputs (the design's)

const SIGNER = 'signer.test';
const SCOPE = 's5';
const EPOCH = 3;
const SALT = Buffer.alloc(16, 9);
const AUD = `passkey:${SCOPE}`;
const EXPIRES_AT_MS = 1767225600000;
// An ES256 passkey whose public key is the P-256 base point, compressed. Nobody holds a private key worth anything
// for it (it is the scalar 1): a public test value.
const ROOT_KEY = Buffer.from('026b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296', 'hex');
const ALG_ES256 = 1;
const BACKUP = { provider: 'google', sub: '1098765432' };

// ---------------------------------------------------------------------------------------------------------------
// The rules, written out again here

const rootSub = hex(sha256(Buffer.concat([ascii('hana-id/passkey-sub/v1'), Buffer.from([ALG_ES256]), ROOT_KEY])));
const identityKey = (scope, provider, sub) => sha256(Buffer.concat([ascii('hana-id/identity/v1'), borsh(scope), borsh(provider), borsh(sub)]));
const rootIk = identityKey(SCOPE, 'passkey', rootSub);
const backupIk = identityKey(SCOPE, BACKUP.provider, BACKUP.sub);

const linkChange = (action, root, member) => Buffer.concat([ascii('hana-id/link-change/v1'), borsh(SIGNER), borsh(SCOPE), borsh(action), root, member, u64le(EPOCH), SALT]);
const linkAccount = (root, newIk) => Buffer.concat([ascii('hana-id/link-account/v1'), borsh(SIGNER), borsh(SCOPE), root, newIk, u64le(EPOCH), SALT]);
const linkNew = (root, provider) => Buffer.concat([ascii('hana-id/link-new/v1'), borsh(SIGNER), borsh(SCOPE), root, borsh(provider), u64le(EPOCH), SALT]);
// An ordinary proof's challenge: "hana-id/passkey/v1" ‖ borsh(aud) ‖ expires_at_ms u64le ‖ nonce ‖ reserved (32 zero bytes).
const challenge = (nonce) => sha256(Buffer.concat([ascii('hana-id/passkey/v1'), borsh(AUD), u64le(EXPIRES_AT_MS), nonce, Buffer.alloc(32)]));

/** One vector. `by` is `passkey` (the root signs: the nonce is its proof's field) or `token` (the claim). */
function vector(name, by, fields, preimage) {
  const nonce = sha256(preimage);
  const out = { name, by, ...fields, preimage_hex: hex(preimage), preimage_bytes: preimage.length, nonce_hex: hex(nonce) };
  if (by === 'passkey') out.challenge_hex = hex(challenge(nonce));
  else out.nonce_claim = b64u(nonce);
  return out;
}

const removalVector = (n, action, by) => {
  const actor = by === 'passkey' ? rootIk : backupIk;
  return vector(`${n} ${action} by the ${by === 'passkey' ? 'root' : 'backup'}`, by, { action, actor_ik_hex: hex(actor) }, linkChange(action, rootIk, actor));
};

const file = {
  _comment:
    'Generated by packages/core/scripts/gen-passkey-removal-vectors.mjs (independent of src; node:crypto and hand-written encoders). ' +
    'The nonces of removing a passkey from its wallet (docs/passkey-spec.md "Removing a passkey: the design of its own piece") and of the link methods a passkey root may call (D1013). ' +
    'Public test values only. Not an address input.',
  version: 1,
  inputs: {
    signer: SIGNER,
    scope_id: SCOPE,
    epoch: EPOCH,
    salt_hex: hex(SALT),
    aud: AUD,
    expires_at_ms: EXPIRES_AT_MS,
    root: { provider: 'passkey', alg: ALG_ES256, public_key: hex(ROOT_KEY), sub: rootSub, ik_hex: hex(rootIk) },
    backup: { ...BACKUP, ik_hex: hex(backupIk) },
  },
  layout: {
    link_change: '"hana-id/link-change/v1" ‖ borsh(signer) ‖ borsh(scope_id) ‖ borsh(action) ‖ root_ik 32 ‖ member_ik 32 ‖ epoch u64le ‖ salt',
    link_account: '"hana-id/link-account/v1" ‖ borsh(signer) ‖ borsh(scope_id) ‖ root_ik 32 ‖ new_ik 32 ‖ epoch u64le ‖ salt',
    link_new: '"hana-id/link-new/v1" ‖ borsh(signer) ‖ borsh(scope_id) ‖ root_ik 32 ‖ borsh(new provider) ‖ epoch u64le ‖ salt',
    nonce: 'SHA-256(preimage): a token carries it as its nonce claim (base64url, no padding); an ordinary passkey proof as its 32-byte nonce field',
    challenge: 'SHA-256("hana-id/passkey/v1" ‖ borsh(aud) ‖ expires_at_ms u64le ‖ nonce ‖ 32 zero bytes)',
    removal_member_field: 'for retire-root and cancel-retire-root the member_ik field holds the ACTOR (the root itself, or the backup that asks)',
  },
  removal: [removalVector(1, 'retire-root', 'token'), removalVector(2, 'retire-root', 'passkey'), removalVector(3, 'cancel-retire-root', 'passkey'), removalVector(4, 'cancel-retire-root', 'token')],
  links: [
    vector('link_account: the root adds the backup', 'passkey', { new_ik_hex: hex(backupIk) }, linkAccount(rootIk, backupIk)),
    vector("link_new: the backup's own token for that link", 'token', { new_provider: BACKUP.provider }, linkNew(rootIk, BACKUP.provider)),
    vector('cancel: the root drops the waiting backup', 'passkey', { action: 'cancel', member_ik_hex: hex(backupIk) }, linkChange('cancel', rootIk, backupIk)),
    vector('unlink: the root removes the active backup', 'passkey', { action: 'unlink', member_ik_hex: hex(backupIk) }, linkChange('unlink', rootIk, backupIk)),
  ],
};

const text = `${JSON.stringify(file, null, 2)}\n`;
if (process.argv.includes('--check')) {
  if (readFileSync(OUT, 'utf8') !== text) {
    console.error(`${OUT} is not what this script writes`);
    process.exit(1);
  }
  console.log('passkey-removal-v1.json is up to date');
} else {
  writeFileSync(OUT, text);
  console.log(`wrote ${OUT}`);
}
