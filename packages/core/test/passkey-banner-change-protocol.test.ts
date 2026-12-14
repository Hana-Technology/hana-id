// Passkey linking piece 1 (D1059): a banner's Cancel or Remove proved by the wallet's own passkey. What the vault and
// the sign-in window say to each other: the passkey form of a banner's action, and nowhere else.
import { describe, expect, it } from 'vitest';
import { isFollowNotice, isPasskeyChangeProve } from '../src/relay.ts';

const hex = (c: string) => c.repeat(64);
const salt = Array.from({ length: 32 }, (_, i) => i);
const change = { method: 'passkey', purpose: 'link_change', commitment: { rootIk: hex('a'), memberIk: hex('b'), epoch: 3, salt }, expiresAtMs: 1_000, credentialId: 'AbC-_9' };
const banner = (kind: 'cancel' | 'unlink', prove: unknown, status: 'pending' | 'active' = kind === 'cancel' ? 'pending' : 'active') => ({ provider: 'google', status, effectiveAtMs: 1, fresh: false, action: { kind, prove } });

describe('the passkey form of a banner’s action', () => {
  it('a banner’s Cancel or Remove may carry it, in `done` and in a `stop`’s banners', () => {
    expect(isPasskeyChangeProve(change)).toBe(true);
    expect(isFollowNotice({ t: 'done', banners: [banner('cancel', change)] })).toBe(true);
    expect(isFollowNotice({ t: 'done', banners: [banner('unlink', change)] })).toBe(true);
    expect(isFollowNotice({ t: 'stop', code: 'link_pending', banners: [banner('cancel', change)] })).toBe(true);
  });

  it('the commitment names no action (the window’s button does), and nothing else is taken', () => {
    const bad: unknown[] = [
      { ...change, purpose: 'link_account' },
      { ...change, method: 'google' },
      { ...change, commitment: { ...change.commitment, action: 'cancel' } },
      { ...change, commitment: { ...change.commitment, memberIk: hex('a') } },
      { ...change, commitment: { ...change.commitment, rootIk: 'A'.repeat(64) } },
      { ...change, commitment: { ...change.commitment, salt: [1, 2] } },
      { ...change, commitment: { ...change.commitment, epoch: -1 } },
      { ...change, commitment: { ...change.commitment, newIk: hex('c') } },
      { ...change, expiresAtMs: 1.5 },
      { ...change, credentialId: 'a+b' },
      { ...change, credentialId: '' },
      { ...change, nonce: 'A'.repeat(43) },
      { method: 'passkey', purpose: 'link_change', commitment: change.commitment, expiresAtMs: 1 },
    ];
    for (const p of bad) {
      expect(isPasskeyChangeProve(p)).toBe(false);
      expect(isFollowNotice({ t: 'done', banners: [banner('cancel', p)] })).toBe(false);
    }
  });

  it('is never a waiting link’s cancel, a member’s removal, a link’s `prove` or a backup proof', () => {
    expect(isFollowNotice({ t: 'link_waiting', provider: 'email', effectiveAtMs: 1, prove: change })).toBe(false);
    expect(isFollowNotice({ t: 'member_remove', prove: change })).toBe(false);
    expect(isFollowNotice({ t: 'prove', why: 'link_account', prove: change, provider: 'passkey' })).toBe(false);
    expect(isFollowNotice({ t: 'removal_waiting', effectiveAtMs: 1, waitMs: 1, prove: change })).toBe(false);
    expect(isFollowNotice({ t: 'done', banners: [], backup: { deviceBound: true, google: change } })).toBe(false);
  });

  it('the token forms are taken as before', () => {
    expect(isFollowNotice({ t: 'done', banners: [banner('cancel', { method: 'google', nonce: 'A'.repeat(43), loginHint: 'sub' })] })).toBe(true);
    expect(isFollowNotice({ t: 'done', banners: [banner('unlink', { method: 'email', purpose: 'link_change', commitment: { scopeId: 's1' } })] })).toBe(true);
  });
});
