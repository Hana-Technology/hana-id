// Passkey linking piece 2 (D1063): an email that waits to join a wallet made with a passkey hears `link_waiting` with
// `provider: 'passkey'`. Its proof is still this email's code over the `link_change` commitment: a passkey form of the
// proof is never taken there, and no other new provider name is.
import { describe, expect, it } from 'vitest';
import { isFollowNotice } from '../src/relay.ts';

const emailProve = { method: 'email', purpose: 'link_change', commitment: { scopeId: 's1' } };
const waiting = (provider: unknown, prove: unknown = emailProve) => ({ t: 'link_waiting', provider, effectiveAtMs: 9, prove });

describe('link_waiting for a passkey wallet', () => {
  it('names the root `passkey`, `google` or `email`, with an email proof', () => {
    for (const p of ['passkey', 'google', 'email']) expect(isFollowNotice(waiting(p)), p).toBe(true);
  });

  it('no other name, and never a passkey proof (the waiting email proves itself)', () => {
    for (const p of ['Passkey', 'passkey ', 'apple', '', null, undefined]) expect(isFollowNotice(waiting(p)), String(p)).toBe(false);
    const passkeyProve = { method: 'passkey', purpose: 'link_change', commitment: { rootIk: 'a'.repeat(64), memberIk: 'b'.repeat(64), epoch: 1, salt: Array(32).fill(0) }, expiresAtMs: 1, credentialId: 'AbC' };
    expect(isFollowNotice(waiting('passkey', passkeyProve))).toBe(false);
  });
});
