// Removing a passkey, the issuer's part (docs/passkey-spec.md "Removing a passkey: the design of its own piece",
// section 6): the two removal actions of a `link_change` code (their nonces against the shared vectors, the mail's
// first line picked from the declared action), the notice mail, who is told and who is not, one notice per request,
// the read from two providers, and that a contract before layout v7 behaves exactly as before.
import { emailSub } from '@hana-id/email';
import { describe, expect, it } from 'vitest';
import vectors from '../../../packages/core/test/vectors/passkey-removal-v1.json';
import { base64UrlDecode, fromHex, toHex } from '../src/bytes.ts';
import { ChainDisagreement, ChainUnavailable, NearChain, parseAccount } from '../src/chain.ts';
import { MALFORMED_LINK_CHANGE, commitmentNonce } from '../src/commitment.ts';
import { PASSKEY_PROVIDER, REMOVAL_NOTICE_LIMITS, removalNoticeTiming } from '../src/handlers.ts';
import { importKeys, suppressionKey } from '../src/keys.ts';
import { CANCEL_RETIRE_ROOT_ACTION, LINK_CHANGE_ACTIONS, RETIRE_ROOT_ACTION, identityKey } from '../src/layouts.ts';
import { REMOVAL_CODE_FIRST_LINE, REMOVAL_MOVE_MONEY_LINE, REMOVAL_NOTICE_BUTTON, REMOVAL_NOTICE_TITLE, codeMail, removalNoticeFirstLine, removalNoticeMail } from '../src/mail.ts';
import * as shared from '@hana-id/core/removal-text';
import { removalDateText, removalWaitText } from '../src/removal-text.ts';
import { type Harness, type TestApp, captureLogs, decodeToken, env, harness, seedApp } from './helpers.ts';

const DAY = 86_400_000;
const WEEK = 7 * DAY;
/** 17 December 2026, 14:05:09 UTC. */
const DUE = Date.UTC(2026, 11, 17, 14, 5, 9);
const ROOT_SUB = vectors.inputs.root.sub;
const GOOGLE_SUB = '1098765432';

const rpcAnswer = (value: unknown): Response => new Response(JSON.stringify({ jsonrpc: '2.0', id: 'x', result: { result: [...new TextEncoder().encode(JSON.stringify(value))] } }), { status: 200 });

async function subOf(email: string): Promise<string> {
  return emailSub((await importKeys(env)).sub, email);
}

/** Starts and verifies a `link_change` code for `email`; returns the mail and the verify answer. */
async function linkChangeCode(h: Harness, app: TestApp, email: string, commitment: Record<string, unknown>) {
  const s = await h.call('/v1/email/start', { pk: app.pk, email, purpose: 'link_change', commitment });
  if (s.status !== 202) return { start: s };
  const { challengeId } = (await s.json()) as { challengeId: string };
  const mail = h.sender.to(email).filter((m) => m.kind === 'code').at(-1)!;
  const verify = await h.call('/v1/email/verify', { challengeId, code: h.sender.codeFor(email) });
  return { start: s, mail, verify };
}

/** A passkey wallet in `app`'s scope with a Google backup and an email backup that signed in once (so its address is known). */
async function wallet(h: Harness, app: TestApp, email = 'backup@example.com', opts: { emailActive?: boolean } = {}) {
  h.chain.retireDelay = WEEK;
  const sub = await subOf(email);
  h.chain.open(app.scope, PASSKEY_PROVIDER, ROOT_SUB);
  h.chain.link(app.scope, [PASSKEY_PROVIDER, ROOT_SUB], ['google', GOOGLE_SUB]);
  h.chain.link(app.scope, [PASSKEY_PROVIDER, ROOT_SUB], ['email', sub], opts.emailActive ?? true);
  // The address verified a code for this scope once: its directory row and its identity key are on record.
  const login = await linkChangeCode(h, app, email, { scopeId: app.scope, action: 'cancel', rootIk: '11'.repeat(32), memberIk: '22'.repeat(32), epoch: 0, salt: Array(16).fill(1) });
  expect(login.verify?.status).toBe(200);
  h.sender.sent.length = 0;
  const key = (provider: string, s: string): string => toHex(identityKey(app.scope, provider, s));
  return { email, sub, rootKey: key(PASSKEY_PROVIDER, ROOT_SUB), googleKey: key('google', GOOGLE_SUB), emailKey: key('email', sub) };
}

const notice = (h: Harness, app: TestApp, opts: Parameters<Harness['call']>[2] = {}) => h.call('/v1/email/removal-notice', { scopeId: app.scope, rootSub: ROOT_SUB }, { ip: null, origin: null, ...opts });
const notices = (h: Harness) => h.sender.sent.filter((m) => m.kind === 'removal_notice');

describe('the two removal actions of a link_change code', () => {
  it('the nonce of each is the shared vector’s, byte for byte', () => {
    const i = vectors.inputs;
    for (const v of vectors.removal) {
      const c = commitmentNonce(i.signer, 'link_change', { scopeId: i.scope_id, action: v.action, rootIk: i.root.ik_hex, memberIk: v.actor_ik_hex, epoch: i.epoch, salt: [...fromHex(i.salt_hex)] }, 0);
      expect(c.ok && toHex(base64UrlDecode(c.value.nonce))).toBe(v.nonce_hex);
      if (v.by === 'token') expect(c.ok && c.value.nonce).toBe(v.nonce_claim);
      expect(c.ok && c.value.action).toBe(v.action);
      expect(c.ok && c.value.removal).toEqual({ rootIk: i.root.ik_hex, actorIk: v.actor_ik_hex, epoch: i.epoch });
    }
    expect(LINK_CHANGE_ACTIONS).toEqual(['cancel', 'unlink', 'retire-root', 'cancel-retire-root']);
  });

  it('an action that is not exactly one of the four is refused; cancel and unlink carry no removal', () => {
    const base = { scopeId: 's5', rootIk: '00'.repeat(32), memberIk: '11'.repeat(32), epoch: 3, salt: Array(16).fill(9) };
    for (const action of ['Retire-root', 'retire_root', 'retire-root ', ' retire-root', 'cancel-retire', 'retire', '', null, 7]) {
      const c = commitmentNonce('signer.test', 'link_change', { ...base, action }, 0);
      expect(c).toEqual({ ok: false, message: MALFORMED_LINK_CHANGE });
    }
    for (const action of ['cancel', 'unlink']) {
      const c = commitmentNonce('signer.test', 'link_change', { ...base, action }, 0);
      expect(c.ok && c.value.removal).toBeUndefined();
      expect(c.ok && c.value.action).toBe(action);
    }
  });

  it('a page that declares one action gets a token for that action only: the nonces of the four differ', () => {
    const base = { scopeId: 's5', rootIk: '00'.repeat(32), memberIk: '11'.repeat(32), epoch: 3, salt: Array(16).fill(9) };
    const nonces = LINK_CHANGE_ACTIONS.map((action) => {
      const c = commitmentNonce('signer.test', 'link_change', { ...base, action }, 0);
      return c.ok ? c.value.nonce : '';
    });
    expect(new Set(nonces).size).toBe(4);
  });
});

describe('a contract before layout v7: exactly as before', () => {
  it('start refuses both removal actions with the answer an unknown action has always had; nothing is mailed', async () => {
    const h = await harness();
    const app = await seedApp(h);
    expect(h.chain.retireDelay).toBeNull();
    const base = { scopeId: app.scope, rootIk: '00'.repeat(32), memberIk: '11'.repeat(32), epoch: 0, salt: Array(16).fill(9) };
    const unknown = await h.call('/v1/email/start', { pk: app.pk, email: 'a@example.com', purpose: 'link_change', commitment: { ...base, action: 'merge' } });
    const before = { status: unknown.status, body: await unknown.json() };
    expect(before).toEqual({ status: 400, body: { error: MALFORMED_LINK_CHANGE, code: 'bad_request' } });
    for (const action of [RETIRE_ROOT_ACTION, CANCEL_RETIRE_ROOT_ACTION]) {
      const r = await h.call('/v1/email/start', { pk: app.pk, email: 'a@example.com', purpose: 'link_change', commitment: { ...base, action } });
      expect({ status: r.status, body: await r.json() }).toEqual(before);
    }
    expect(h.sender.sent).toHaveLength(0);
    // cancel and unlink are untouched.
    const ok = await h.call('/v1/email/start', { pk: app.pk, email: 'a@example.com', purpose: 'link_change', commitment: { ...base, action: 'unlink' } });
    expect(ok.status).toBe(202);
    expect(h.sender.to('a@example.com')[0]!.text).toContain('remove or cancel a sign-in method');
  });

  it('the notice route is an unknown path: the same answer, nothing read from the chain, nothing sent', async () => {
    const h = await harness();
    const app = await seedApp(h);
    const unknown = await h.call('/v1/email/nothing-here', {}, { ip: null, origin: null });
    const r = await notice(h, app);
    expect(r.status).toBe(404);
    expect(await r.json()).toEqual(await unknown.json());
    expect(h.chain.bothReads).toBe(0);
    expect(h.sender.sent).toHaveLength(0);
  });

  it('a chain that can’t be read refuses a removal code (never mails one on a guess)', async () => {
    const h = await harness();
    const app = await seedApp(h);
    h.chain.failConfig = true;
    const r = await h.call('/v1/email/start', { pk: app.pk, email: 'a@example.com', purpose: 'link_change', commitment: { scopeId: app.scope, action: RETIRE_ROOT_ACTION, rootIk: '00'.repeat(32), memberIk: '11'.repeat(32), epoch: 0, salt: Array(16).fill(9) } });
    expect(r.status).toBe(502);
    expect(h.sender.sent).toHaveLength(0);
  });
});

describe('the code mail says what the code is for', () => {
  it('retire-root: the chosen first line, then the code, never a sign-in line; the token’s nonce is that action’s', async () => {
    const h = await harness();
    const app = await seedApp(h, { name: 'Wallet' });
    h.chain.retireDelay = WEEK;
    const commitment = { scopeId: app.scope, action: RETIRE_ROOT_ACTION, rootIk: 'ab'.repeat(32), memberIk: 'cd'.repeat(32), epoch: 2, salt: Array(16).fill(5) };
    const { mail, verify } = await linkChangeCode(h, app, 'asker@example.com', commitment);
    const code = h.sender.codeFor('asker@example.com');
    expect(mail!.text).toBe(
      [
        'This code removes a passkey from your wallet. Not you? Don’t use it.',
        '',
        code,
        '',
        'It expires in 10 minutes.',
        '',
        'Type this code only in the Journear window you opened (auth.test). Journear never asks for it by phone, chat or on another site.',
        '',
        'Removing this passkey won’t make this wallet safe. If someone else may have it, move your money to a new wallet.',
        '',
      ].join('\n'),
    );
    expect(mail!.text.split('\n')[0]).toBe(REMOVAL_CODE_FIRST_LINE);
    expect(mail!.text).toContain(REMOVAL_MOVE_MONEY_LINE);
    expect(mail!.text).not.toMatch(/sign in to|Your code to/u);
    expect(mail!.subject).toBe('Your code to remove a sign-in method in Wallet');
    expect(mail!.subject).not.toContain(code);
    expect(mail!.html).toContain('This code removes a passkey from your wallet. Not you? Don’t use it.');
    expect(mail!.html).not.toMatch(/href=/u);
    const want = commitmentNonce(env.SIGNER_ACCOUNT, 'link_change', commitment, 0);
    const t = await decodeToken(((await verify!.json()) as { idToken: string }).idToken);
    expect(want.ok && t.claims.nonce).toBe(want.ok && want.value.nonce);
  });

  it('cancel-retire-root, cancel and unlink keep the link_change wording (no first line was chosen for them)', async () => {
    const h = await harness();
    const app = await seedApp(h, { name: 'Wallet' });
    h.chain.retireDelay = WEEK;
    for (const action of [CANCEL_RETIRE_ROOT_ACTION, 'cancel', 'unlink']) {
      const email = `${action}@example.com`;
      const { mail, verify } = await linkChangeCode(h, app, email, { scopeId: app.scope, action, rootIk: 'ab'.repeat(32), memberIk: 'cd'.repeat(32), epoch: 2, salt: Array(16).fill(5) });
      expect(verify!.status).toBe(200);
      expect(mail!.text.split('\n')[0]).toBe('Your code to remove or cancel a sign-in method of the wallet this email opens in “Wallet” with Journear:');
      expect(mail!.text).not.toContain(REMOVAL_CODE_FIRST_LINE);
      expect(mail!.text).not.toContain(REMOVAL_MOVE_MONEY_LINE);
    }
  });

  it('the first line follows the declared action, never the purpose alone: a code declared as a cancel can’t read as a removal, and the reverse', () => {
    const base = { to: 'a@example.com', code: '550046', appName: 'Wallet', authOrigin: 'https://auth.test', purpose: 'link_change' as const };
    expect(codeMail({ ...base, action: RETIRE_ROOT_ACTION }).text.startsWith(REMOVAL_CODE_FIRST_LINE)).toBe(true);
    for (const action of [undefined, 'cancel', 'unlink', CANCEL_RETIRE_ROOT_ACTION] as const) expect(codeMail({ ...base, action }).text).toBe(codeMail(base).text);
    // The action means nothing outside link_change.
    expect(codeMail({ ...base, purpose: 'session', action: RETIRE_ROOT_ACTION }).text).toBe(codeMail({ ...base, purpose: 'session' }).text);
  });
});

describe('the date and the wait follow the contract', () => {
  it('the wait in its largest whole unit', () => {
    expect(removalWaitText(WEEK)).toBe('7 days');
    expect(removalWaitText(DAY)).toBe('1 day');
    expect(removalWaitText(2 * 3_600_000)).toBe('2 hours');
    expect(removalWaitText(3_600_000)).toBe('1 hour');
    expect(removalWaitText(600_000)).toBe('10 minutes');
    expect(removalWaitText(60_000)).toBe('1 minute');
    expect(removalWaitText(36 * 3_600_000)).toBe('36 hours');
    expect(removalWaitText(90 * 60_000)).toBe('90 minutes');
    expect(removalWaitText(61_000)).toBe('2 minutes');
    expect(removalWaitText(1)).toBe('1 minute');
    expect(() => removalWaitText(-1)).toThrow();
    expect(() => removalWaitText(1.5)).toThrow();
  });

  it('the date alone for a wait of a day or more; with the time (UTC) under a day', () => {
    expect(removalDateText(DUE, WEEK)).toBe('17 December');
    expect(removalDateText(DUE, DAY)).toBe('17 December');
    expect(removalDateText(DUE, DAY - 1)).toBe('17 December, 14:05 UTC');
    expect(removalDateText(DUE, 600_000)).toBe('17 December, 14:05 UTC');
    expect(removalDateText(Date.UTC(2027, 0, 1, 0, 3), 600_000)).toBe('1 January, 00:03 UTC');
    expect(removalDateText(Date.UTC(2027, 0, 1) - 1, WEEK)).toBe('31 December');
    expect(() => removalDateText(Number.NaN, WEEK)).toThrow();
  });

  it('is the one rule Passport Home uses too (@hana-id/core/removal-text, D1023): UTC, whatever the reader’s zone', () => {
    expect(removalDateText).toBe(shared.removalDateText);
    expect(removalWaitText).toBe(shared.removalWaitText);
    // 20:00 UTC on 17 December is already the 18th eight hours ahead: the line still says the 17th. (The Worker's
    // clock is always UTC; Home's test, packages/web home-sign-ins.test.ts, runs the same rule on a UTC+8 clock.)
    const at = Date.UTC(2026, 11, 17, 20, 0);
    expect(removalDateText(at, WEEK)).toBe('17 December');
    expect(removalDateText(at, 600_000)).toBe('17 December, 20:00 UTC');
  });
});

describe('the notice mail', () => {
  it('is the chosen first line, then the button, and nothing about who asked or who else signs in', () => {
    const m = removalNoticeMail({ to: 'backup@example.com', effectiveAtMs: DUE, retireDelayMs: WEEK, authOrigin: 'https://auth.test/' });
    expect(m.text).toBe(['A passkey is being removed from your wallet on 17 December. Not you? Stop it:', '', 'https://auth.test/home', ''].join('\n'));
    // The words the Tech Lead approved on 2026-12-10 (D1021), letter for letter.
    expect(REMOVAL_NOTICE_TITLE).toBe('A passkey is being removed from your wallet');
    expect(REMOVAL_NOTICE_BUTTON).toBe('Keep this passkey');
    expect(m.subject).toBe('A passkey is being removed from your wallet');
    expect(m.html).toContain('>A passkey is being removed from your wallet<');
    expect(m.html).toMatch(/<a [^>]*href="https:\/\/auth\.test\/home"[^>]*>\s*Keep this passkey\s*<\/a>/u);
    expect(m.kind).toBe('removal_notice');
    expect(removalNoticeFirstLine(DUE, 600_000)).toBe('A passkey is being removed from your wallet on 17 December, 14:05 UTC. Not you? Stop it:');
    // One link, the button's, to Passport Home on the auth origin.
    const hrefs = [...m.html.matchAll(/href="([^"]+)"/gu)].map((x) => x[1]);
    expect(new Set(hrefs)).toEqual(new Set(['https://auth.test/home']));
    expect(m.html).toContain(REMOVAL_NOTICE_BUTTON);
    expect(m.html).toContain('A passkey is being removed from your wallet on 17 December. Not you? Stop it:');
    // No `sub`, no identity key, no word about another sign-in.
    for (const part of [m.text, m.subject]) expect(part).not.toMatch(/e1\.|[0-9a-f]{32}|google|email/iu);
  });
});

describe('who is told', () => {
  it('a Google backup asked: the email backup gets one mail; no address, sub or key of anyone in it or in a log', async () => {
    const h = await harness();
    const app = await seedApp(h);
    const w = await wallet(h, app);
    h.chain.retire(app.scope, [PASSKEY_PROVIDER, ROOT_SUB], w.googleKey, { requestedAtMs: DUE - WEEK, effectiveAtMs: DUE });
    const { result: r, lines } = await captureLogs(() => notice(h, app));
    expect(r.status).toBe(202);
    expect(await r.json()).toEqual({ sent: 1 });
    expect(notices(h)).toHaveLength(1);
    const m = notices(h)[0]!;
    expect(m.to).toBe(w.email);
    expect(m.text.split('\n')[0]).toBe('A passkey is being removed from your wallet on 17 December. Not you? Stop it:');
    const secrets = [w.sub, w.rootKey, w.googleKey, w.emailKey, ROOT_SUB, GOOGLE_SUB];
    for (const s of secrets) for (const part of [m.text, m.html, m.subject]) expect(part).not.toContain(s);
    const logs = lines.join('\n');
    for (const s of [...secrets, w.email]) expect(logs).not.toContain(s);
    expect(logs).toContain('"event":"removal_notice"');
  });

  it('the passkey itself asked: the email backup is told', async () => {
    const h = await harness();
    const app = await seedApp(h);
    const w = await wallet(h, app);
    h.chain.retire(app.scope, [PASSKEY_PROVIDER, ROOT_SUB], w.rootKey, { requestedAtMs: DUE - WEEK, effectiveAtMs: DUE });
    expect(await (await notice(h, app)).json()).toEqual({ sent: 1 });
    expect(notices(h).map((m) => m.to)).toEqual([w.email]);
  });

  it('the email backup asked: no notice to the asker alone', async () => {
    const h = await harness();
    const app = await seedApp(h);
    const w = await wallet(h, app);
    h.chain.retire(app.scope, [PASSKEY_PROVIDER, ROOT_SUB], w.emailKey, { requestedAtMs: DUE - WEEK, effectiveAtMs: DUE });
    expect(await (await notice(h, app)).json()).toEqual({ sent: 0 });
    expect(notices(h)).toHaveLength(0);
  });

  it('nobody is told when there is nothing to stop: no removal, one in force, a backup still waiting, an unknown wallet', async () => {
    const h = await harness();
    const app = await seedApp(h);
    removalNoticeTiming.retryWaitMs = 0;
    const w = await wallet(h, app);
    expect(await (await notice(h, app)).json()).toEqual({ sent: 0 });
    h.chain.retire(app.scope, [PASSKEY_PROVIDER, ROOT_SUB], w.googleKey, { requestedAtMs: DUE - WEEK, effectiveAtMs: DUE, inForce: true });
    expect(await (await notice(h, app)).json()).toEqual({ sent: 0 });
    const other = await seedApp(h);
    await wallet(h, other, 'waiting@example.com', { emailActive: false });
    h.chain.retire(other.scope, [PASSKEY_PROVIDER, ROOT_SUB], toHex(identityKey(other.scope, 'google', GOOGLE_SUB)), { requestedAtMs: DUE - WEEK, effectiveAtMs: DUE });
    expect(await (await notice(h, other)).json()).toEqual({ sent: 0 });
    const none = await h.call('/v1/email/removal-notice', { scopeId: app.scope, rootSub: 'ff'.repeat(32) }, { ip: null, origin: null });
    expect(await none.json()).toEqual({ sent: 0 });
    expect(notices(h)).toHaveLength(0);
    removalNoticeTiming.retryWaitMs = 1_500;
  });

  it('one notice per request: a second call sends nothing; a new request after a cancel sends one more', async () => {
    const h = await harness();
    const app = await seedApp(h);
    const w = await wallet(h, app);
    h.chain.retire(app.scope, [PASSKEY_PROVIDER, ROOT_SUB], w.googleKey, { requestedAtMs: DUE - WEEK, effectiveAtMs: DUE });
    expect(await (await notice(h, app)).json()).toEqual({ sent: 1 });
    expect(await (await notice(h, app)).json()).toEqual({ sent: 0 });
    // Another change of the account moves the epoch: still the same request, still no second mail.
    h.chain.bumpEpoch(app.scope, [PASSKEY_PROVIDER, ROOT_SUB]);
    expect(await (await notice(h, app)).json()).toEqual({ sent: 0 });
    expect(notices(h)).toHaveLength(1);
    // Cancelled, then asked again: a new request, a new notice.
    h.chain.retire(app.scope, [PASSKEY_PROVIDER, ROOT_SUB], w.googleKey, { requestedAtMs: DUE, effectiveAtMs: DUE + WEEK });
    expect(await (await notice(h, app)).json()).toEqual({ sent: 1 });
    expect(notices(h)).toHaveLength(2);
    expect(notices(h)[1]!.text).toContain('on 24 December.');
  });

  it('a wait under a day: the line gives the time', async () => {
    const h = await harness();
    const app = await seedApp(h);
    const w = await wallet(h, app);
    h.chain.retireDelay = 600_000;
    h.chain.retire(app.scope, [PASSKEY_PROVIDER, ROOT_SUB], w.googleKey, { requestedAtMs: DUE - 600_000, effectiveAtMs: DUE });
    await notice(h, app);
    expect(notices(h)[0]!.text.split('\n')[0]).toBe('A passkey is being removed from your wallet on 17 December, 14:05 UTC. Not you? Stop it:');
  });

  it('the two providers must agree: a disagreement that clears is read again; one that stays sends nothing', async () => {
    const h = await harness();
    const app = await seedApp(h);
    removalNoticeTiming.retryWaitMs = 0;
    try {
      const w = await wallet(h, app);
      h.chain.retire(app.scope, [PASSKEY_PROVIDER, ROOT_SUB], w.googleKey, { requestedAtMs: DUE - WEEK, effectiveAtMs: DUE });
      h.chain.disagree = true;
      const r = await notice(h, app);
      expect(r.status).toBe(502);
      expect(h.chain.bothReads).toBe(removalNoticeTiming.attempts);
      expect(notices(h)).toHaveLength(0);
      h.chain.disagree = 2;
      expect(await (await notice(h, app)).json()).toEqual({ sent: 1 });
    } finally {
      removalNoticeTiming.retryWaitMs = 1_500;
    }
  });

  it('a request not final yet is read again until it shows', async () => {
    const h = await harness();
    const app = await seedApp(h);
    removalNoticeTiming.retryWaitMs = 0;
    try {
      const w = await wallet(h, app);
      const real = h.chain.accountOnBoth.bind(h.chain);
      let reads = 0;
      h.chain.accountOnBoth = async (...a) => {
        if (++reads === 2) h.chain.retire(app.scope, [PASSKEY_PROVIDER, ROOT_SUB], w.googleKey, { requestedAtMs: DUE - WEEK, effectiveAtMs: DUE });
        return real(...a);
      };
      expect(await (await notice(h, app)).json()).toEqual({ sent: 1 });
      expect(reads).toBe(2);
    } finally {
      removalNoticeTiming.retryWaitMs = 1_500;
    }
  });

  it('a refused send is taken back, so the next call sends; a suppressed address and an unknown one get nothing', async () => {
    const h = await harness();
    const app = await seedApp(h);
    const w = await wallet(h, app);
    h.chain.retire(app.scope, [PASSKEY_PROVIDER, ROOT_SUB], w.googleKey, { requestedAtMs: DUE - WEEK, effectiveAtMs: DUE });
    h.sender.next = { ok: false, reason: 'unavailable' };
    expect(await (await notice(h, app)).json()).toEqual({ sent: 0 });
    expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM removal_notices').first<{ n: number }>())!.n).toBe(0);
    h.sender.next = { ok: true };
    expect(await (await notice(h, app)).json()).toEqual({ sent: 1 });
    const row = await env.DB.prepare('SELECT scope_id, root_key, member_key, requested_at_ms FROM removal_notices').first();
    expect(row).toEqual({ scope_id: app.scope, root_key: w.rootKey, member_key: w.emailKey, requested_at_ms: DUE - WEEK });

    // An address whose key was never recorded (it never verified a code for this scope): nothing, and it is logged.
    const other = await seedApp(h);
    h.chain.open(other.scope, PASSKEY_PROVIDER, ROOT_SUB);
    h.chain.link(other.scope, [PASSKEY_PROVIDER, ROOT_SUB], ['email', await subOf('never@example.com')]);
    h.chain.link(other.scope, [PASSKEY_PROVIDER, ROOT_SUB], ['google', GOOGLE_SUB]);
    h.chain.retire(other.scope, [PASSKEY_PROVIDER, ROOT_SUB], toHex(identityKey(other.scope, 'google', GOOGLE_SUB)), { requestedAtMs: 5, effectiveAtMs: DUE });
    const { result, lines } = await captureLogs(() => notice(h, other));
    expect(await result.json()).toEqual({ sent: 0 });
    expect(lines.join('\n')).toContain('"code":"unknown_address"');
  });

  it('a suppressed address (a bounce, a spam report) is sent nothing', async () => {
    const h = await harness();
    const app = await seedApp(h);
    const w = await wallet(h, app);
    await env.DB.prepare("INSERT INTO email_suppressions (email_key, reason, at_ms) VALUES (?1, 'complaint', ?2)").bind(await suppressionKey(await importKeys(env), w.email), h.clock.now).run();
    h.chain.retire(app.scope, [PASSKEY_PROVIDER, ROOT_SUB], w.googleKey, { requestedAtMs: DUE - WEEK, effectiveAtMs: DUE });
    expect(await (await notice(h, app)).json()).toEqual({ sent: 0 });
    expect(notices(h)).toHaveLength(0);
  });

  it('an index row whose sub is not that key’s is not believed', async () => {
    const h = await harness();
    const app = await seedApp(h);
    const w = await wallet(h, app);
    await env.DB.prepare('UPDATE email_identity_keys SET sub = ?1 WHERE scope_id = ?2').bind(await subOf('someone-else@example.com'), app.scope).run();
    h.chain.retire(app.scope, [PASSKEY_PROVIDER, ROOT_SUB], w.googleKey, { requestedAtMs: DUE - WEEK, effectiveAtMs: DUE });
    expect(await (await notice(h, app)).json()).toEqual({ sent: 0 });
    expect(notices(h)).toHaveLength(0);
  });
});

describe('the notice route', () => {
  it('is reached only without a client address or an Origin: from outside it is an unknown path', async () => {
    const h = await harness();
    const app = await seedApp(h);
    const w = await wallet(h, app);
    h.chain.retire(app.scope, [PASSKEY_PROVIDER, ROOT_SUB], w.googleKey, { requestedAtMs: DUE - WEEK, effectiveAtMs: DUE });
    expect((await notice(h, app, { ip: '203.0.113.9' })).status).toBe(404);
    expect((await notice(h, app, { origin: 'https://auth.test' })).status).toBe(404);
    expect(h.chain.bothReads).toBe(0);
    expect(notices(h)).toHaveLength(0);
  });

  it('takes exactly {scopeId, rootSub}, a passkey sub; and is limited', async () => {
    const h = await harness();
    const app = await seedApp(h);
    h.chain.retireDelay = WEEK;
    for (const body of [{}, { scopeId: app.scope }, { scopeId: app.scope, rootSub: 'e1.abc' }, { scopeId: 'S!', rootSub: ROOT_SUB }, { scopeId: app.scope, rootSub: ROOT_SUB, epoch: 1 }]) {
      const r = await h.call('/v1/email/removal-notice', body, { ip: null, origin: null });
      expect(r.status).toBe(400);
    }
    expect((await h.call('/v1/email/removal-notice', undefined, { ip: null, origin: null, method: 'GET' })).status).toBe(405);
    const max = REMOVAL_NOTICE_LIMITS[0]!.max;
    removalNoticeTiming.attempts = 1;
    try {
      for (let i = 0; i < max; i++) expect((await notice(h, app)).status).toBe(202);
      expect((await notice(h, app)).status).toBe(429);
    } finally {
      removalNoticeTiming.attempts = 4;
    }
  });
});

describe('notices when a retire-root token is issued', () => {
  it('every other active email sign-in is told before the token leaves; the asker is not; the real request is told again, once (a notice at issue never silences it)', async () => {
    const h = await harness();
    const app = await seedApp(h);
    h.chain.retireDelay = WEEK;
    const asker = 'asker@example.com';
    const other = 'other@example.com';
    const [askerSub, otherSub] = [await subOf(asker), await subOf(other)];
    // The contract allows one sign-in of a kind today, so no wallet has two email sign-ins: the rule is tested on an
    // account that has them, so it holds if that ever changes.
    h.chain.open(app.scope, PASSKEY_PROVIDER, ROOT_SUB);
    h.chain.link(app.scope, [PASSKEY_PROVIDER, ROOT_SUB], ['email', askerSub]);
    h.chain.link(app.scope, [PASSKEY_PROVIDER, ROOT_SUB], ['email', otherSub]);
    const key = (s: string): string => toHex(identityKey(app.scope, 'email', s));
    const rootKey = toHex(identityKey(app.scope, PASSKEY_PROVIDER, ROOT_SUB));
    // `other` verified a code for this scope once.
    await linkChangeCode(h, app, other, { scopeId: app.scope, action: 'cancel', rootIk: rootKey, memberIk: key(otherSub), epoch: 2, salt: Array(16).fill(1) });
    h.sender.sent.length = 0;
    const { verify } = await linkChangeCode(h, app, asker, { scopeId: app.scope, action: RETIRE_ROOT_ACTION, rootIk: rootKey, memberIk: key(askerSub), epoch: 2, salt: Array(16).fill(1) });
    expect(verify!.status).toBe(200);
    expect(notices(h).map((m) => m.to)).toEqual([other]);
    // The date is now + the wait: nothing is on chain yet.
    expect(notices(h)[0]!.text).toContain(`on ${removalDateText(h.clock.now + WEEK, WEEK)}.`);
    // The request reaches the chain at that same epoch (now, or days later with the others having found nothing to
    // stop in between): the request itself is told, whatever was mailed at issue. Asking for a code and waiting must
    // never make the real removal silent (security review of PR 332, finding 2).
    h.chain.retire(app.scope, [PASSKEY_PROVIDER, ROOT_SUB], key(askerSub), { requestedAtMs: h.clock.now, effectiveAtMs: h.clock.now + WEEK });
    expect(await (await notice(h, app)).json()).toEqual({ sent: 1 });
    expect(notices(h).map((m) => m.to)).toEqual([other, other]);
    // The same removal reported twice: one notice.
    expect(await (await notice(h, app)).json()).toEqual({ sent: 0 });
    expect(notices(h)).toHaveLength(2);
    const rows = await env.DB.prepare('SELECT epoch, requested_at_ms FROM removal_notices ORDER BY requested_at_ms').all<{ epoch: number; requested_at_ms: number }>();
    expect(rows.results).toEqual([{ epoch: 2, requested_at_ms: 0 }, { epoch: 2, requested_at_ms: h.clock.now }]);
  });

  it('nobody is told for a token the contract will refuse (another root, a stale epoch), or by a cancel', async () => {
    const h = await harness();
    const app = await seedApp(h);
    h.chain.retireDelay = WEEK;
    const [askerSub, otherSub] = [await subOf('asker@example.com'), await subOf('other@example.com')];
    h.chain.open(app.scope, PASSKEY_PROVIDER, ROOT_SUB);
    h.chain.link(app.scope, [PASSKEY_PROVIDER, ROOT_SUB], ['email', askerSub]);
    h.chain.link(app.scope, [PASSKEY_PROVIDER, ROOT_SUB], ['email', otherSub]);
    const key = (s: string): string => toHex(identityKey(app.scope, 'email', s));
    const rootKey = toHex(identityKey(app.scope, PASSKEY_PROVIDER, ROOT_SUB));
    await linkChangeCode(h, app, 'other@example.com', { scopeId: app.scope, action: 'cancel', rootIk: rootKey, memberIk: key(otherSub), epoch: 2, salt: Array(16).fill(1) });
    h.sender.sent.length = 0;
    const base = { scopeId: app.scope, memberIk: key(askerSub), salt: Array(16).fill(1) };
    for (const c of [
      { ...base, action: RETIRE_ROOT_ACTION, rootIk: 'ee'.repeat(32), epoch: 2 },
      { ...base, action: RETIRE_ROOT_ACTION, rootIk: rootKey, epoch: 1 },
      { ...base, action: CANCEL_RETIRE_ROOT_ACTION, rootIk: rootKey, epoch: 2 },
    ]) {
      const { verify } = await linkChangeCode(h, app, 'asker@example.com', c);
      expect(verify!.status).toBe(200);
    }
    expect(notices(h)).toHaveLength(0);
  });

  it('a verified code records which identity key the address is in the scope, and no address', async () => {
    const h = await harness();
    const app = await seedApp(h);
    const sub = await subOf('known@example.com');
    await linkChangeCode(h, app, 'known@example.com', { scopeId: app.scope, action: 'cancel', rootIk: '11'.repeat(32), memberIk: '22'.repeat(32), epoch: 0, salt: Array(16).fill(1) });
    const rows = await env.DB.prepare('SELECT scope_id, identity_key, sub FROM email_identity_keys').all();
    expect(rows.results).toEqual([{ scope_id: app.scope, identity_key: toHex(identityKey(app.scope, 'email', sub)), sub }]);
  });
});

describe('the chain reads', () => {
  const account = (retirement?: unknown) => ({ root: { provider: 'passkey', sub: ROOT_SUB }, members: [{ key: 'a'.repeat(64), provider: 'email', effective_at_ms: 1, active: true, auto: false }], epoch: 4, unlinked: [], ...(retirement === undefined ? {} : { retirement }) });
  const retirement = { requested_by: 'b'.repeat(64), requested_at_ms: 10, effective_at_ms: 20, in_force: false, in_force_at_ms: null, recorded: false };

  it('retirement: absent or null is none (a contract before v7); the v7 shape is read; anything else is refused', () => {
    expect(parseAccount(account())!.retirement).toBeUndefined();
    expect(parseAccount(account(null))!.retirement).toBeUndefined();
    expect(parseAccount(account(retirement))!.retirement).toEqual({ requestedBy: 'b'.repeat(64), requestedAtMs: 10, effectiveAtMs: 20, inForce: false });
    for (const bad of [{}, { ...retirement, requested_by: 'zz' }, { ...retirement, in_force: 'no' }, 'x', 7]) expect(() => parseAccount(account(bad))).toThrow(ChainUnavailable);
  });

  it('retire_delay_ms: the wait on a v7 contract, null on an older one', async () => {
    const chainOf = (config: unknown) => new NearChain(['https://x.test'], 's', (async () => rpcAnswer(config)) as unknown as typeof fetch);
    expect(await chainOf({ shared_clients: [], retire_delay_ms: 604_800_000 }).retireDelayMs()).toBe(604_800_000);
    for (const config of [{ shared_clients: [] }, { retire_delay_ms: null }, { retire_delay_ms: '604800000' }, { retire_delay_ms: 0 }, { retire_delay_ms: -5 }]) expect(await chainOf(config).retireDelayMs()).toBeNull();
  });

  it('accountOnBoth asks each of the first two providers on its own and refuses when they differ', async () => {
    const asked: string[] = [];
    const answers: Record<string, unknown> = { 'https://one.test': account(retirement), 'https://two.test': account(retirement) };
    const fetcher = (async (url: string) => {
      asked.push(url);
      const a = answers[url];
      return a === 'down' ? new Response('down', { status: 503 }) : rpcAnswer(a);
    }) as unknown as typeof fetch;
    const chain = new NearChain(['https://one.test', 'https://two.test', 'https://three.test'], 's', fetcher);
    expect((await chain.accountOnBoth('s1', 'passkey', ROOT_SUB))!.retirement!.effectiveAtMs).toBe(20);
    expect(asked.sort()).toEqual(['https://one.test', 'https://two.test']);
    // One shows the removal, the other not yet: neither is believed.
    answers['https://two.test'] = account();
    await expect(chain.accountOnBoth('s1', 'passkey', ROOT_SUB)).rejects.toThrow(ChainDisagreement);
    // A provider that is down is not replaced by the other's word (no failover inside the read).
    answers['https://two.test'] = 'down';
    await expect(chain.accountOnBoth('s1', 'passkey', ROOT_SUB)).rejects.toThrow(ChainUnavailable);
    // One provider configured: that one is asked.
    expect((await new NearChain(['https://one.test'], 's', fetcher).accountOnBoth('s1', 'passkey', ROOT_SUB))!.epoch).toBe(4);
  });
});
