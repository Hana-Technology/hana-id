// passkey-spec.md piece 6, PR 6-4: what the vault and the sign-in window say to each other about a passkey wallet's
// backup added later (6.3 E) and the member's notice naming a passkey (6.4 "The notices").
import { describe, expect, it } from 'vitest';
import { isFollowNotice, isPasskeyProve } from '../src/relay.ts';

const hex = (c: string) => c.repeat(64);
const salt = Array.from({ length: 32 }, (_, i) => i);
const nonce = 'A'.repeat(43);
const googleProve = { method: 'google', nonce, loginHint: null };
const emailProve = { method: 'email', purpose: 'link_new', commitment: { scopeId: 's1', rootIk: hex('a'), epoch: 0, salt } };
const passkeyProve = { method: 'passkey', purpose: 'link_account', commitment: { rootIk: hex('a'), newIk: hex('b'), epoch: 0, salt }, expiresAtMs: 1_000, credentialId: 'AbC-_9' };

describe('the backup offer in `leave`', () => {
  it('rides beside the banners and says only whether the passkey stays on its device', () => {
    expect(isFollowNotice({ t: 'leave', banners: [], backup: { deviceBound: false } })).toBe(true);
    expect(isFollowNotice({ t: 'leave', banners: [], backup: { deviceBound: true } })).toBe(true);
    expect(isFollowNotice({ t: 'leave', banners: [] })).toBe(true);
  });

  it('refuses anything more: a proof, another key, a missing flag', () => {
    for (const backup of [{}, { deviceBound: 'no' }, { deviceBound: true, google: googleProve }, { google: googleProve }, true, null]) {
      expect(isFollowNotice({ t: 'leave', banners: [], backup })).toBe(false);
    }
    expect(isFollowNotice({ t: 'leave', backup: { deviceBound: true } })).toBe(false);
  });
});

describe('the backup proofs in `done`', () => {
  it('Google’s, and email’s `link_new` when email is offered', () => {
    expect(isFollowNotice({ t: 'done', banners: [], backup: { deviceBound: false, google: googleProve } })).toBe(true);
    expect(isFollowNotice({ t: 'done', banners: [], backup: { deviceBound: true, google: googleProve, email: emailProve } })).toBe(true);
    // `deviceBound` is required: a window that stayed without `leave` offers the backup from here.
    expect(isFollowNotice({ t: 'done', banners: [], backup: { google: googleProve } })).toBe(false);
  });

  it('never a passkey proof, another email purpose, email alone or an unknown key', () => {
    for (const backup of [
      { email: emailProve },
      { google: emailProve },
      { google: googleProve, email: googleProve },
      { google: googleProve, email: { ...emailProve, purpose: 'link_account' } },
      { google: googleProve, email: { ...emailProve, purpose: 'session' } },
      { google: passkeyProve },
      { google: googleProve, passkey: passkeyProve },
      {},
    ]) {
      expect(isFollowNotice({ t: 'done', banners: [], backup: { deviceBound: false, ...backup } })).toBe(false);
    }
  });
});

describe('`noBackup` in a plain `done` (D1090)', () => {
  it('`true` alone: the offer’s wait ended with nothing added and the wallet may still have no backup', () => {
    expect(isFollowNotice({ t: 'done', banners: [], noBackup: true })).toBe(true);
    expect(isFollowNotice({ t: 'done', banners: [] })).toBe(true);
  });

  it('never another value, beside the offer’s proofs, or beside a banner', () => {
    for (const noBackup of [false, 1, 'true', null, {}]) expect(isFollowNotice({ t: 'done', banners: [], noBackup })).toBe(false);
    expect(isFollowNotice({ t: 'done', banners: [], backup: { deviceBound: true, google: googleProve }, noBackup: true })).toBe(false);
    const banner = { provider: 'google', status: 'pending', effectiveAtMs: 1_000, fresh: false };
    expect(isFollowNotice({ t: 'done', banners: [banner] })).toBe(true);
    expect(isFollowNotice({ t: 'done', banners: [banner], noBackup: true })).toBe(false);
    expect(isFollowNotice({ t: 'stop', code: 'x', noBackup: true })).toBe(false);
  });
});

describe('the passkey’s `prove` for a backup’s link_account', () => {
  it('only as the root’s `link_account` proof, provider `passkey`', () => {
    expect(isPasskeyProve(passkeyProve)).toBe(true);
    expect(isFollowNotice({ t: 'prove', why: 'link_account', prove: passkeyProve, provider: 'passkey' })).toBe(true);
    expect(isFollowNotice({ t: 'prove', why: 'link_new', prove: passkeyProve, provider: 'passkey' })).toBe(false);
    expect(isFollowNotice({ t: 'prove', why: 'link_account', prove: passkeyProve, provider: 'google' })).toBe(false);
    expect(isFollowNotice({ t: 'prove', why: 'link_account', prove: googleProve, provider: 'passkey' })).toBe(false);
    // The other proofs keep their own form and providers.
    expect(isFollowNotice({ t: 'prove', why: 'link_account', prove: googleProve, provider: 'google' })).toBe(true);
  });

  it('a passkey proof is never a banner’s action, a waiting link’s cancel or a member’s removal', () => {
    expect(isFollowNotice({ t: 'member_remove', prove: passkeyProve })).toBe(false);
    expect(isFollowNotice({ t: 'link_waiting', provider: 'email', effectiveAtMs: 1, prove: passkeyProve })).toBe(false);
    expect(isFollowNotice({ t: 'done', banners: [{ provider: 'google', status: 'pending', effectiveAtMs: 1, fresh: false, action: { kind: 'cancel', prove: passkeyProve } }] })).toBe(false);
  });

  it('refuses a commitment out of shape, the same key twice, a bad end time or credential id, or an extra key', () => {
    const bad: unknown[] = [
      { ...passkeyProve, purpose: 'link_new' },
      { ...passkeyProve, commitment: { ...passkeyProve.commitment, newIk: hex('a') } },
      { ...passkeyProve, commitment: { ...passkeyProve.commitment, rootIk: 'A'.repeat(64) } },
      { ...passkeyProve, commitment: { ...passkeyProve.commitment, salt: [1, 2] } },
      { ...passkeyProve, commitment: { ...passkeyProve.commitment, salt: [...salt.slice(1), 256] } },
      { ...passkeyProve, commitment: { ...passkeyProve.commitment, epoch: -1 } },
      { ...passkeyProve, commitment: { ...passkeyProve.commitment, scopeId: 's1' } },
      { ...passkeyProve, expiresAtMs: 1.5 },
      { ...passkeyProve, credentialId: 'a+b' },
      { ...passkeyProve, credentialId: '' },
      { ...passkeyProve, nonce },
    ];
    for (const p of bad) expect(isPasskeyProve(p)).toBe(false);
  });

  it('may leave out the credential id (the sheet then lists the site’s passkeys), never send it empty or as anything else', () => {
    const { credentialId: _c, ...noId } = passkeyProve;
    expect(isPasskeyProve(noId)).toBe(true);
    expect(isFollowNotice({ t: 'prove', why: 'link_account', prove: noId, provider: 'passkey' })).toBe(true);
    for (const credentialId of [undefined, null, 1, '', 'a b']) expect(isPasskeyProve({ ...noId, credentialId })).toBe(false);
    // Four fields only without it: no other key takes its place.
    expect(isPasskeyProve({ ...noId, nonce })).toBe(false);
  });
});

describe('the member’s notice', () => {
  const n = { t: 'member_link', method: 'email', rootProvider: 'passkey', sinceMs: 1, linkId: hex('c'), how: 'chosen' };
  it('may name a passkey as the wallet’s first sign-in, never as the member', () => {
    expect(isFollowNotice(n)).toBe(true);
    expect(isFollowNotice({ ...n, method: 'google' })).toBe(true);
    expect(isFollowNotice({ ...n, method: 'passkey', rootProvider: 'email' })).toBe(false);
    expect(isFollowNotice({ ...n, rootProvider: 'apple' })).toBe(false);
  });
});
