// The backup chosen at a passkey's sign-up (D1034; the contract's `signup_link`, D1030): the `signup_backup` code
// purpose, its nonce (computed here from the sign-up's session and the passkey's identity key, so the token serves
// that one sign-up's `linkJwt` and nothing else), its code mail and the notice mail sent at minting, in the Tech
// Lead's words of 2026-12-11.
import { describe, expect, it } from 'vitest';
import vectors from '../../../packages/core/test/vectors/passkey-signup-backup-v1.json';
import { fromHex, sha256, toHex } from '../src/bytes.ts';
import { START_PURPOSES, commitmentNonce } from '../src/commitment.ts';
import { CODE_HEADINGS, SIGNUP_BACKUP_IGNORE, codeMail, linkNoticeMail } from '../src/mail.ts';
import { autoLinkPreimage, linkAccountPreimage, linkChangePreimage, linkNewPreimage, nonceOf, sessionPreimage, signupBackupPreimage } from '../src/layouts.ts';
import type { IssuerRpcClient } from '@hana-id/console-core';
import { decodeToken, env, harness, seedApp, sessionCommitment } from './helpers.ts';

type H = Awaited<ReturnType<typeof harness>>;
/** An app that takes a passkey sign-up's backup: it names `passkey` (the test API runs with `PASSKEYS` on). */
const PASSKEY_APP = { methods: 'google,email,passkey' };
const start = (h: H, body: Record<string, unknown>) => h.call('/v1/email/start', body);
const HOST = new URL(env.AUTH_ORIGIN).host;
const randomIk = (): string => toHex(crypto.getRandomValues(new Uint8Array(32)));

/** A `signup_backup` commitment: a sign-up's session commitment plus the passkey's identity key. */
function backupCommitment(scope: string, now: number, passkeyIk = randomIk()) {
  const c = sessionCommitment(scope, now);
  return { session: c, passkeyIk, json: { ...c.json, passkeyIk } };
}
const expectedNonce = (session: ReturnType<typeof sessionCommitment>, passkeyIk: string): string =>
  nonceOf(signupBackupPreimage(env.SIGNER_ACCOUNT, session.scopeId, sha256(sessionPreimage(env.SIGNER_ACCOUNT, session)), fromHex(passkeyIk)));

/** start, the code from the mail, verify: the verify response and the token's claims. */
async function backup(h: H, app: { pk: string; scope: string }, email: string, commitment = backupCommitment(app.scope, h.clock.now)) {
  const s = await start(h, { pk: app.pk, email, purpose: 'signup_backup', commitment: commitment.json });
  expect(s.status).toBe(202);
  const { challengeId } = (await s.json()) as { challengeId: string };
  const v = await h.call('/v1/email/verify', { challengeId, code: h.sender.codeFor(email) });
  return { v, commitment, challengeId };
}

describe('the signup_backup purpose (D1034)', () => {
  it('start takes it; verify mints a token whose nonce is the signup_backup nonce of this session and passkey, recorded with its purpose', async () => {
    const h = await harness();
    const app = await seedApp(h, PASSKEY_APP);
    expect(START_PURPOSES).toContain('signup_backup');
    const { v, commitment } = await backup(h, app, 'bea@example.com');
    expect(v.status).toBe(200);
    const body = (await v.json()) as { idToken: string; googleWallet: boolean; deviceTicket: string };
    expect(body.googleWallet).toBe(false);
    const t = await decodeToken(body.idToken);
    expect(t.claims.nonce).toBe(expectedNonce(commitment.session, commitment.passkeyIk));
    expect(t.claims.aud).toBe(`email:${app.scope}`);
    const row = await env.DB.prepare('SELECT purpose FROM email_issuance WHERE jti = ?1').bind(t.claims.jti).first<{ purpose: string }>();
    expect(row?.purpose).toBe('signup_backup');
  });

  it('the nonce matches the shared vectors byte for byte (the contract’s and core’s)', () => {
    const v = vectors as unknown as {
      inputs: { signer: string; scope_id: string; session: { hash_hex: string }; passkey: { ik_hex: string } };
      vectors: { name: string; signer?: string; scope_id?: string; session_hash_hex?: string; root_ik_hex?: string; preimage_hex: string; nonce_claim: string }[];
    };
    for (const t of v.vectors) {
      const pre = signupBackupPreimage(t.signer ?? v.inputs.signer, t.scope_id ?? v.inputs.scope_id, fromHex(t.session_hash_hex ?? v.inputs.session.hash_hex), fromHex(t.root_ik_hex ?? v.inputs.passkey.ik_hex));
      expect(toHex(pre), t.name).toBe(t.preimage_hex);
      expect(nonceOf(pre), t.name).toBe(t.nonce_claim);
    }
  });

  it('the token serves that one sign-up’s backup only: its nonce is no session nonce and no other link nonce over the same inputs, and changes with the session or the passkey', () => {
    const now = Date.now();
    const { session, passkeyIk, json } = backupCommitment('s1', now);
    const mine = commitmentNonce(env.SIGNER_ACCOUNT, 'signup_backup', json, now);
    if (!mine.ok) throw new Error(mine.message);
    expect(mine.value.nonce).toBe(expectedNonce(session, passkeyIk));
    // No sealed address: the token opens no session (the seal is a session's only).
    expect(mine.value.session).toBeNull();
    const ik = fromHex(passkeyIk);
    const others = [
      nonceOf(sessionPreimage(env.SIGNER_ACCOUNT, session)),
      nonceOf(linkNewPreimage(env.SIGNER_ACCOUNT, 's1', ik, 'email', 0, session.salt)),
      nonceOf(linkAccountPreimage(env.SIGNER_ACCOUNT, 's1', ik, ik, 0, session.salt)),
      ...(['cancel', 'unlink', 'retire-root', 'cancel-retire-root'] as const).map((a) => nonceOf(linkChangePreimage(env.SIGNER_ACCOUNT, 's1', a, ik, ik, 0, session.salt))),
      ...([1, 2] as const).flatMap((join) =>
        [true, false].map((imm) => nonceOf(autoLinkPreimage(env.SIGNER_ACCOUNT, 's1', sha256(sessionPreimage(env.SIGNER_ACCOUNT, session)), ik, { join, joinerIk: ik, targetRootIk: ik, targetEpoch: 0, mode: imm ? 1 : 0 }))),
      ),
    ];
    for (const n of others) expect(n).not.toBe(mine.value.nonce);
    // Another passkey, another session, another deployment: another nonce.
    const otherPasskey = commitmentNonce(env.SIGNER_ACCOUNT, 'signup_backup', { ...json, passkeyIk: randomIk() }, now);
    const otherSession = commitmentNonce(env.SIGNER_ACCOUNT, 'signup_backup', { ...json, expiresAtMs: session.expiresAtMs + 1 }, now);
    const otherSigner = commitmentNonce('other.testnet', 'signup_backup', json, now);
    for (const r of [otherPasskey, otherSession, otherSigner]) {
      if (!r.ok) throw new Error(r.message);
      expect(r.value.nonce).not.toBe(mine.value.nonce);
    }
  });

  it('refuses a commitment not in its exact shape, a session no API would open, or another app’s scope: 400, nothing mailed', async () => {
    const h = await harness();
    const app = await seedApp(h, PASSKEY_APP);
    const other = await seedApp(h, PASSKEY_APP);
    const good = backupCommitment(app.scope, h.clock.now).json;
    const { passkeyIk: _drop, ...noIk } = good;
    const bad: [Record<string, unknown>, string][] = [
      [noIk, 'commitment must be {scopeId, sessionPublicKey, expiresAtMs, keyIndex, maxUses, salt, passkeyIk}'],
      [{ ...good, nonce: 'abc' }, 'commitment must be {scopeId, sessionPublicKey, expiresAtMs, keyIndex, maxUses, salt, passkeyIk}'],
      [{ ...good, passkeyIk: (good.passkeyIk as string).toUpperCase() }, 'commitment.passkeyIk must be 64 lowercase hex characters'],
      [{ ...good, passkeyIk: 'ab' }, 'commitment.passkeyIk must be 64 lowercase hex characters'],
      [{ ...good, passkeyIk: 7 }, 'commitment.passkeyIk must be 64 lowercase hex characters'],
      [{ ...good, expiresAtMs: h.clock.now - 1 }, 'commitment.expiresAtMs must be in the next 24 hours'],
      [{ ...good, sessionPublicKey: [1, 2, 3] }, 'commitment.sessionPublicKey must be 32 bytes'],
      ['x' as never, 'commitment must be {scopeId, sessionPublicKey, expiresAtMs, keyIndex, maxUses, salt, passkeyIk}'],
    ];
    for (const [commitment, error] of bad) {
      const r = await start(h, { pk: app.pk, email: 'cal@example.com', purpose: 'signup_backup', commitment });
      expect([r.status, ((await r.json()) as { error: string }).error]).toEqual([400, error]);
    }
    const scope = await start(h, { pk: app.pk, email: 'cal@example.com', purpose: 'signup_backup', commitment: backupCommitment(other.scope, h.clock.now).json });
    expect([scope.status, ((await scope.json()) as { code: string }).code]).toEqual([400, 'scope_mismatch']);
    expect(h.sender.sent).toEqual([]);
  });

  it('links not open on chain (wallets before v3 not recorded): verify refuses 409, no token, no notice', async () => {
    const h = await harness();
    const app = await seedApp(h, PASSKEY_APP);
    h.chain.unrecorded = true;
    const { v } = await backup(h, app, 'dee@example.com');
    expect([v.status, ((await v.json()) as { code: string }).code]).toEqual([409, 'links_unavailable']);
    expect(h.sender.sent.filter((m) => m.kind !== 'code')).toEqual([]);
  });
});

describe('the sign-up backup’s mails (the Tech Lead’s words, 2026-12-11)', () => {
  it('the code mail: subject, first line, code, last line; no "with Journear"; the same at a resend', async () => {
    const h = await harness();
    const app = await seedApp(h, { ...PASSKEY_APP, name: 'Sodax' });
    const email = 'eve@example.com';
    const s = await start(h, { pk: app.pk, email, purpose: 'signup_backup', commitment: backupCommitment(app.scope, h.clock.now).json });
    const { challengeId } = (await s.json()) as { challengeId: string };
    h.clock.now += 31_000;
    expect((await h.call('/v1/email/resend', { challengeId })).status).toBe(202);
    const mails = h.sender.to(email);
    expect(mails.map((m) => m.kind)).toEqual(['code', 'code']);
    for (const m of mails) {
      const code = /\n(\d{6})\n/u.exec(m.text)![1]!;
      expect(m.subject).toBe('Your code to add this email as a backup in Sodax');
      expect(m.text).toBe(
        [
          'Your code to add this email as a backup in “Sodax”:',
          '',
          code,
          '',
          'It expires in 10 minutes.',
          '',
          `Type this code only in the Journear window you opened (${HOST}). Journear never asks for it by phone, chat or on another site.`,
          '',
          'Didn’t just sign up with a passkey? Ignore this email.',
          '',
        ].join('\n'),
      );
      expect(m.subject).not.toContain(code);
      expect(m.html).toContain('Your code to add this email as a backup');
      expect(m.html).toContain('Didn’t just sign up with a passkey? Ignore this email.');
      expect(m.html).not.toContain('with Journear');
    }
  });

  it('the code mail for an app whose name can’t be shown: "an app" in the text, no name in the subject; the heading never holds a name', () => {
    const m = codeMail({ to: 'a@example.com', code: '123456', appName: 'Visit evil.com now', authOrigin: 'https://auth.test', purpose: 'signup_backup' });
    expect(m.subject).toBe('Your code to add this email as a backup');
    expect(m.text.split('\n')[0]).toBe('Your code to add this email as a backup in an app:');
    expect(CODE_HEADINGS.signup_backup).toBe('Your code to add this email as a backup');
    expect(m.text.split('\n').at(-2)).toBe(SIGNUP_BACKUP_IGNORE);
  });

  it('the notice: one mail, at minting, to the address being added and nobody else, in the chosen words', async () => {
    const h = await harness();
    const app = await seedApp(h, { ...PASSKEY_APP, name: 'Sodax' });
    const email = 'fox@example.com';
    const before = h.sender.sent.length;
    const { v } = await backup(h, app, email);
    expect(v.status).toBe(200);
    const after = h.sender.sent.slice(before);
    // The code mail and the notice, both to this address only.
    expect(after.map((m) => [m.to, m.kind])).toEqual([
      [email, 'code'],
      [email, 'link_notice'],
    ]);
    const n = after[1]!;
    expect(n.subject).toBe('A sign-in method was added in Sodax');
    expect(n.text).toBe(
      [
        'This email and a passkey now both open your Journear wallet in “Sodax”.',
        '',
        'Not you? Someone made a wallet with your email as its backup. Change your email password, then sign in to “Sodax” with this email to remove it. Don’t add money to that wallet.',
        '',
      ].join('\n'),
    );
    expect(n.html).toContain('A sign-in method was added');
    expect(n.html).toContain('a passkey now both open your Journear wallet in');
    expect(n.html).toContain('Someone made a wallet with your email as its backup.');
    // Never the Google wording.
    expect(n.text).not.toContain('Google');
  });

  it('a session code or a link code sends no passkey notice; the Google link notice keeps its words', async () => {
    const h = await harness();
    const app = await seedApp(h);
    const s = await start(h, { pk: app.pk, email: 'gus@example.com', purpose: 'session', commitment: sessionCommitment(app.scope, h.clock.now).json });
    const { challengeId } = (await s.json()) as { challengeId: string };
    expect((await h.call('/v1/email/verify', { challengeId, code: h.sender.codeFor('gus@example.com') })).status).toBe(200);
    expect(h.sender.sent.filter((m) => m.kind === 'link_notice')).toEqual([]);
    const google = linkNoticeMail({ to: 'a@example.com', appName: 'Wallet', pending: false });
    expect(google.text).toContain('This email and a Google account now both open the same Journear wallet in “Wallet”.');
    expect(linkNoticeMail({ to: 'a@example.com', appName: 'Wallet', pending: false, other: 'google' }).text).toBe(google.text);
  });
});

describe('the gate: only where the API takes a passkey sign-up’s backup (D1034)', () => {
  const refused = async (r: Response) => [r.status, ((await r.json()) as { code: string }).code];

  it('on (PASSKEYS on, the app names passkey): taken; off (the app doesn’t name passkey): 403 at start, nothing counted or mailed', async () => {
    const h = await harness();
    const on = await seedApp(h, PASSKEY_APP);
    expect((await backup(h, on, 'on@example.com')).v.status).toBe(200);
    const off = await seedApp(h, { methods: 'google,email' });
    const r = await start(h, { pk: off.pk, email: 'off@example.com', purpose: 'signup_backup', commitment: backupCommitment(off.scope, h.clock.now).json });
    expect(await refused(r)).toEqual([403, 'signup_backup_disabled']);
    expect(h.sender.to('off@example.com')).toEqual([]);
    // Every other purpose of such an app is as before.
    expect((await start(h, { pk: off.pk, email: 'off@example.com', purpose: 'session', commitment: sessionCommitment(off.scope, h.clock.now).json })).status).toBe(202);
  });

  it('a field missing from the API’s answer (an older API) is off; a field of the wrong type is a malformed answer', async () => {
    const strip = (mode: 'missing' | 'wrong'): IssuerRpcClient => {
      const real = env.API as unknown as IssuerRpcClient;
      const edit = async (p: Promise<unknown>): Promise<never> => {
        const r = (await p) as { app?: unknown };
        if (!r.app || typeof r.app !== 'object') return r as never;
        const { signupBackupOn: _gone, ...app } = r.app as Record<string, unknown>;
        return { ...r, app: mode === 'missing' ? app : { ...app, signupBackupOn: 'yes' } } as never;
      };
      return { appByKey: (c) => edit(real.appByKey(c)), appById: (c) => edit(real.appById(c)), scopeHasEmailApp: (c) => real.scopeHasEmailApp(c), isGoogleClient: (c) => real.isGoogleClient(c) } as IssuerRpcClient;
    };
    for (const mode of ['missing', 'wrong'] as const) {
      const h = await harness();
      h.deps.env = { ...h.deps.env, API: strip(mode) as never };
      const app = await seedApp(h, PASSKEY_APP);
      const r = await start(h, { pk: app.pk, email: 'old@example.com', purpose: 'signup_backup', commitment: backupCommitment(app.scope, h.clock.now).json });
      if (mode === 'missing') expect(await refused(r)).toEqual([403, 'signup_backup_disabled']);
      else expect(r.status).toBeGreaterThanOrEqual(500);
      expect(h.sender.sent).toEqual([]);
    }
  });

  it('turned off between start and verify: verify refuses 403, mints no token and mails no notice', async () => {
    const h = await harness();
    const app = await seedApp(h, PASSKEY_APP);
    const email = 'flip@example.com';
    const s = await start(h, { pk: app.pk, email, purpose: 'signup_backup', commitment: backupCommitment(app.scope, h.clock.now).json });
    expect(s.status).toBe(202);
    const { challengeId } = (await s.json()) as { challengeId: string };
    await env.API_TEST_DB.prepare("UPDATE apps SET login_methods = 'google,email' WHERE id = ?1").bind(app.id).run();
    const v = await h.call('/v1/email/verify', { challengeId, code: h.sender.codeFor(email) });
    expect(await refused(v)).toEqual([403, 'signup_backup_disabled']);
    expect(h.sender.to(email).map((m) => m.kind)).toEqual(['code']);
    const minted = await env.DB.prepare("SELECT COUNT(*) AS n FROM email_issuance WHERE app_id = ?1 AND purpose = 'signup_backup'").bind(app.id).first<{ n: number }>();
    expect(minted?.n).toBe(0);
  });
});
