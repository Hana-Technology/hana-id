// Removing a passkey from its wallet, and the link methods a passkey root may call (contract layout v7; D1005,
// D1013): the nonces, against test/vectors/passkey-removal-v1.json (scripts/gen-passkey-removal-vectors.mjs, an
// independent implementation; the contract's unit tests read the same file). Not an address input.
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { base64UrlDecode, fromHex, toHex } from '../src/bytes.ts';
import { CANCEL_RETIRE_ROOT_ACTION, RETIRE_ROOT_ACTION, type LinkChangeAction, identityKeyHex, linkAccountNonce, linkChangeNonce, linkNewNonce, parseAccountView, parseIdentityView } from '../src/links.ts';
import { ordinaryChallenge } from '../src/passkey/challenge.ts';
import { passkeySub } from '../src/passkey/key.ts';
import vectors from './vectors/passkey-removal-v1.json';

const i = vectors.inputs;
const salt = fromHex(i.salt_hex);
const rootIk = fromHex(i.root.ik_hex);
const backupIk = fromHex(i.backup.ik_hex);

interface Vector {
  name: string;
  by: string;
  nonce_hex: string;
  nonce_claim?: string;
  challenge_hex?: string;
}

/** What a vector must say for the nonce the builder returned (the base64url claim). */
function check(v: Vector, claim: string): void {
  const nonce = base64UrlDecode(claim);
  expect(toHex(nonce), v.name).toBe(v.nonce_hex);
  if (v.by === 'token') {
    expect(claim, v.name).toBe(v.nonce_claim);
  } else {
    // A passkey carries the 32 bytes in an ordinary proof for this scope's passkey client, and signs this challenge.
    expect(toHex(ordinaryChallenge({ aud: i.aud, expiresAtMs: i.expires_at_ms, nonce })), v.name).toBe(v.challenge_hex);
  }
}

describe('passkey removal vectors', () => {
  it('the file is what its generator writes', () => {
    const script = join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'gen-passkey-removal-vectors.mjs');
    expect(execFileSync(process.execPath, [script, '--check'], { encoding: 'utf8' })).toContain('up to date');
  });

  it('the identities: the passkey is its key, the keys are the identity rule', () => {
    expect(passkeySub(i.root.alg, fromHex(i.root.public_key))).toBe(i.root.sub);
    expect(identityKeyHex(i.scope_id, i.root.provider, i.root.sub)).toBe(i.root.ik_hex);
    expect(identityKeyHex(i.scope_id, i.backup.provider, i.backup.sub)).toBe(i.backup.ik_hex);
    expect(i.aud).toBe(`passkey:${i.scope_id}`);
  });

  it('the two removal actions: the member field names the actor', () => {
    expect([RETIRE_ROOT_ACTION, CANCEL_RETIRE_ROOT_ACTION]).toEqual(['retire-root', 'cancel-retire-root']);
    expect(vectors.removal.map((v) => [v.action, v.by, v.preimage_bytes])).toEqual([
      ['retire-root', 'token', 146],
      ['retire-root', 'passkey', 146],
      ['cancel-retire-root', 'passkey', 153],
      ['cancel-retire-root', 'token', 153],
    ]);
    for (const v of vectors.removal) {
      const actor = v.by === 'passkey' ? rootIk : backupIk;
      expect(v.actor_ik_hex).toBe(toHex(actor));
      check(v, linkChangeNonce(i.signer, i.scope_id, v.action as LinkChangeAction, rootIk, actor, i.epoch, salt));
    }
    // The four are four different messages, and none is a link action's.
    const all = new Set([...vectors.removal, ...vectors.links].map((v) => v.nonce_hex));
    expect(all.size).toBe(vectors.removal.length + vectors.links.length);
  });

  it('what a passkey root signs to add, cancel and unlink a backup', () => {
    const [account, fresh, cancel, unlink] = vectors.links;
    check(account!, linkAccountNonce(i.signer, i.scope_id, rootIk, backupIk, i.epoch, salt));
    check(fresh!, linkNewNonce(i.signer, i.scope_id, rootIk, i.backup.provider, i.epoch, salt));
    check(cancel!, linkChangeNonce(i.signer, i.scope_id, 'cancel', rootIk, backupIk, i.epoch, salt));
    check(unlink!, linkChangeNonce(i.signer, i.scope_id, 'unlink', rootIk, backupIk, i.epoch, salt));
    expect([account!.by, fresh!.by, cancel!.by, unlink!.by]).toEqual(['passkey', 'token', 'passkey', 'passkey']);
  });

  it('the views of a v7 contract parse: both keep `retirement` (piece 6-1: the vault reads the identity’s before `leave`)', () => {
    const retirement = { requested_by: i.backup.ik_hex, requested_at_ms: 1, effective_at_ms: 2, in_force: false, in_force_at_ms: null, recorded: false };
    const parsed = { requestedBy: i.backup.ik_hex, requestedAtMs: 1, effectiveAtMs: 2, inForce: false, inForceAtMs: null, recorded: false };
    for (const r of [null, retirement]) {
      const identity = parseIdentityView({ key: i.root.ik_hex, status: 'own', opened: true, root: null, effective_at_ms: null, account_epoch: 3, retirement: r });
      expect(identity).toEqual({
        key: i.root.ik_hex,
        status: 'own',
        opened: true,
        root: null,
        effectiveAtMs: null,
        accountEpoch: 3,
        ...(r ? { retirement: parsed } : {}),
      });
      expect(identity && 'retirement' in identity).toBe(r !== null);
      const account = parseAccountView({ root: { provider: 'passkey', sub: i.root.sub }, members: [], epoch: 3, unlinked: [], retirement: r });
      // The account view keeps the removal (Passport Home's table reads it); none, or a contract before v7, has no field.
      expect(account).toEqual({
        root: { provider: 'passkey', sub: i.root.sub },
        members: [],
        epoch: 3,
        unlinked: [],
        ...(r ? { retirement: { requestedBy: i.backup.ik_hex, requestedAtMs: 1, effectiveAtMs: 2, inForce: false, inForceAtMs: null, recorded: false } } : {}),
      });
      expect(account && 'retirement' in account).toBe(r !== null);
    }
  });

  it('a malformed `retirement` in the identity view is refused, as in the account view', () => {
    const base = { key: i.root.ik_hex, status: 'own', opened: true, root: null, effective_at_ms: null, account_epoch: 3 };
    const good = { requested_by: i.backup.ik_hex, requested_at_ms: 1, effective_at_ms: 2, in_force: true, in_force_at_ms: 2, recorded: false };
    expect(parseIdentityView({ ...base, retirement: good })?.retirement).toEqual({ requestedBy: i.backup.ik_hex, requestedAtMs: 1, effectiveAtMs: 2, inForce: true, inForceAtMs: 2, recorded: false });
    for (const bad of [{ ...good, in_force_at_ms: null }, { ...good, requested_by: 'x' }, { ...good, in_force: false, recorded: true, in_force_at_ms: null }, 'x', 1]) {
      expect(() => parseIdentityView({ ...base, retirement: bad }), JSON.stringify(bad)).toThrow('get_identity retirement');
    }
  });
});
