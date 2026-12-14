// The backup chosen at sign-up (contract `signup_link`; docs/passkey-spec.md "A backup chosen at sign-up", D966
// decision 6): its nonce and the login payload that carries it, against test/vectors/passkey-signup-backup-v1.json
// (scripts/gen-passkey-signup-backup-vectors.mjs, an independent implementation; the contract's unit tests read the
// same file). Not an address input.
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { base64UrlDecode, fromHex, toHex } from '../src/bytes.ts';
import { SIGNUP_BACKUP_DOMAIN, identityKey, identityKeyHex, sessionHashOf, signupBackupNonce, signupBackupNonceFor } from '../src/links.ts';
import { sessionNoncePreimage } from '../src/layouts.ts';
import { passkeyCkdPayload } from '../src/passkey/challenge.ts';
import { passkeySub } from '../src/passkey/key.ts';
import vectors from './vectors/passkey-signup-backup-v1.json';

const i = vectors.inputs;
const session = {
  signer: i.signer,
  scopeId: i.scope_id,
  sessionPublicKey: fromHex(i.session.session_public_key_hex),
  expiresAtMs: i.session.expires_at_ms,
  keyIndex: i.session.key_index,
  maxUses: i.session.max_uses,
  salt: fromHex(i.session.salt_hex),
};

describe('sign-up backup vectors', () => {
  it('the file is what its generator writes', () => {
    const script = join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'gen-passkey-signup-backup-vectors.mjs');
    expect(execFileSync(process.execPath, [script, '--check'], { encoding: 'utf8' })).toContain('up to date');
  });

  it('the inputs: the session hash and the passkey identity are the existing rules', () => {
    expect(toHex(sessionNoncePreimage(session))).toBe(i.session.preimage_hex);
    expect(toHex(sessionHashOf(session))).toBe(i.session.hash_hex);
    expect(passkeySub(i.passkey.alg as 1, fromHex(i.passkey.public_key))).toBe(i.passkey.sub);
    expect(identityKeyHex(i.scope_id, 'passkey', i.passkey.sub)).toBe(i.passkey.ik_hex);
    expect(SIGNUP_BACKUP_DOMAIN).toBe('hana-id/signup-backup/v1');
  });

  it('every vector: the nonce claim, byte for byte', () => {
    for (const v of vectors.vectors) {
      const signer = (v as { signer?: string }).signer ?? i.signer;
      const scope = (v as { scope_id?: string }).scope_id ?? i.scope_id;
      const hash = fromHex((v as { session_hash_hex?: string }).session_hash_hex ?? i.session.hash_hex);
      const ik = fromHex((v as { root_ik_hex?: string }).root_ik_hex ?? i.passkey.ik_hex);
      const claim = signupBackupNonce(signer, scope, hash, ik);
      expect(claim, v.name).toBe(v.nonce_claim);
      expect(toHex(base64UrlDecode(claim)), v.name).toBe(v.nonce_hex);
    }
    // Each input changed is another nonce.
    expect(new Set(vectors.vectors.map((v) => v.nonce_hex)).size).toBe(vectors.vectors.length);
  });

  it('the convenience form names the session and the passkey the same way', () => {
    expect(signupBackupNonceFor(session, i.passkey.sub)).toBe(vectors.vectors[0]!.nonce_claim);
    expect(toHex(identityKey(i.scope_id, 'passkey', i.passkey.sub))).toBe(i.passkey.ik_hex);
  });

  it('refuses inputs of the wrong length', () => {
    const ik = fromHex(i.passkey.ik_hex);
    expect(() => signupBackupNonce(i.signer, i.scope_id, new Uint8Array(31), ik)).toThrow();
    expect(() => signupBackupNonce(i.signer, i.scope_id, fromHex(i.session.hash_hex), new Uint8Array(33))).toThrow();
  });

  it('the login payload that carries the backup: link byte 1 and the token hash', () => {
    const p = vectors.payload;
    expect(toHex(passkeyCkdPayload(p.proof_text, p.pk1, p.pk2, p.link_jwt))).toBe(p.payload_hex);
  });
});
