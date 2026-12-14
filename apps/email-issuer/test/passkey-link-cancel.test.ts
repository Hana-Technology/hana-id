// Passkey linking piece 2 (D1063): an email that waits to join a wallet made with a passkey cancels the link with one
// more code over the `link_change` "cancel" commitment, whose root is the passkey's identity key. The issuer takes it
// as it takes any other root: it never reads the root's kind for this action, mints the token over exactly the
// contract's nonce (`commitmentNonce`, whose `link_change` preimage layouts.test.ts pins to the shared vectors that
// the vault's code is pinned to as well), and sends the same mail.
import { emailSub } from '@hana-id/email';
import { describe, expect, it } from 'vitest';
import { toHex } from '../src/bytes.ts';
import { commitmentNonce } from '../src/commitment.ts';
import { PASSKEY_PROVIDER } from '../src/handlers.ts';
import { importKeys } from '../src/keys.ts';
import { identityKey } from '../src/layouts.ts';
import { decodeToken, env, harness, seedApp } from './helpers.ts';

const ROOT_SUB = 'ab'.repeat(32);
const GOOGLE_SUB = '1098765432';
const identityKeyHex = (scope: string, provider: string, sub: string): string => toHex(identityKey(scope, provider, sub));

async function cancelCode(rootProvider: string, rootSub: string, email: string) {
  const h = await harness();
  const app = await seedApp(h, { name: 'Wallet' });
  const sub = await emailSub((await importKeys(env)).sub, email);
  h.chain.open(app.scope, rootProvider, rootSub);
  // The email waits to join the account (a later backup, not active yet).
  h.chain.link(app.scope, [rootProvider, rootSub], ['email', sub], false);
  const commitment = { scopeId: app.scope, action: 'cancel', rootIk: identityKeyHex(app.scope, rootProvider, rootSub), memberIk: identityKeyHex(app.scope, 'email', sub), epoch: 1, salt: Array.from({ length: 32 }, (_, i) => i) };
  const start = await h.call('/v1/email/start', { pk: app.pk, email, purpose: 'link_change', commitment });
  expect(start.status).toBe(202);
  const { challengeId } = (await start.json()) as { challengeId: string };
  const mail = h.sender.to(email).filter((m) => m.kind === 'code').at(-1)!;
  const code = h.sender.codeFor(email);
  const verify = await h.call('/v1/email/verify', { challengeId, code });
  expect(verify.status).toBe(200);
  const body = (await verify.json()) as { idToken: string };
  return { app, sub, commitment, mail, code, token: await decodeToken(body.idToken) };
}

describe('a link_change cancel commitment whose root is a passkey', () => {
  it('is taken as any other: a token for this email over exactly the contract’s cancel nonce', async () => {
    const { app, sub, commitment, token } = await cancelCode(PASSKEY_PROVIDER, ROOT_SUB, 'waiting@example.com');
    const want = commitmentNonce(env.SIGNER_ACCOUNT, 'link_change', commitment, 0);
    expect(want.ok).toBe(true);
    expect(token.verified).toBe(true);
    expect(token.claims.nonce).toBe(want.ok && want.value.nonce);
    expect(token.claims.sub).toBe(sub);
    expect(token.claims.aud).toBe(`email:${app.scope}`);
  });

  it('the same mail as for a Google root, word for word (only the code differs)', async () => {
    const passkey = await cancelCode(PASSKEY_PROVIDER, ROOT_SUB, 'waiting-p@example.com');
    const google = await cancelCode('google', GOOGLE_SUB, 'waiting-g@example.com');
    const plain = (m: { text: string; subject: string }, code: string) => ({ subject: m.subject, text: m.text.replace(code, 'CODE') });
    expect(plain(passkey.mail, passkey.code)).toEqual(plain(google.mail, google.code));
    expect(passkey.mail.text.split('\n')[0]).toBe('Your code to remove or cancel a sign-in method of the wallet this email opens in “Wallet” with Journear:');
  });
});
