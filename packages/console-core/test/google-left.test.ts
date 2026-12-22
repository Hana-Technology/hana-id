// Whether an at-once wallet settings change leaves a Google sign-in: what the partner console warns from.
import { describe, expect, it } from 'vitest';
import { googleLeft } from '../src/index.ts';

const A = { provider: 'google', aud: 'a.apps.googleusercontent.com' };
const B = { provider: 'google', aud: 'b.apps.googleusercontent.com' };
const EMAIL = { provider: 'email', aud: 'email:s1' };
const PASSKEY = { provider: 'passkey', aud: 'passkey:s1' };
const remove = (c: { provider: string; aud: string }) => ({ method: 'remove_client' as const, ...c });
const off = { method: 'disable_shared_login' as const };

describe('googleLeft', () => {
  it('turning shared login off: only a Google client of the scope’s own keeps Google', () => {
    expect(googleLeft({ allowShared: true, clients: [A, EMAIL] }, off)).toBe(true);
    expect(googleLeft({ allowShared: true, clients: [EMAIL] }, off)).toBe(false);
    expect(googleLeft({ allowShared: true, clients: [EMAIL, PASSKEY] }, off)).toBe(false);
  });

  it('removing a Google client: another one or shared login keeps Google; email and passkey don’t', () => {
    expect(googleLeft({ allowShared: false, clients: [A, B, EMAIL] }, remove(A))).toBe(true);
    expect(googleLeft({ allowShared: true, clients: [A, EMAIL] }, remove(A))).toBe(true);
    expect(googleLeft({ allowShared: false, clients: [A, EMAIL, PASSKEY] }, remove(A))).toBe(false);
  });

  it('removing the email client leaves Google as it was', () => {
    expect(googleLeft({ allowShared: false, clients: [A, EMAIL] }, remove(EMAIL))).toBe(true);
    // Only the same provider's client goes.
    expect(googleLeft({ allowShared: false, clients: [A, { provider: 'email', aud: A.aud }] }, remove({ provider: 'email', aud: A.aud }))).toBe(true);
  });
});
