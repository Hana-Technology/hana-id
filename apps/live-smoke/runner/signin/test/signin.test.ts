import { describe, expect, it } from 'vitest';
import { MAX_INBOX_READS, signInCore } from '../signin.ts';
import type { CoreContext } from '../types.ts';
import { AUTH, DEFAULT_SECRETS as S, T0, codeMail, secretFile, world } from './fakes.ts';

const MESSAGES_URL = `https://api.agentmail.to/v0/inboxes/${encodeURIComponent(S.inbox)}/messages?`;

describe('signInCore: the happy path', () => {
  it('types the inbox address and the code from the new mail, and reports only "signed in after N s"', async () => {
    const w = await world();
    const r = await signInCore(w.page, w.ctx);
    expect(r).toEqual({ ok: true, seconds: 9, alreadySignedIn: false, inboxReads: 4, line: 'signed in after 9 s' });
    expect(w.page.clicks).toEqual(['[data-action="login"]']);
    expect(w.popup.fills).toEqual({ '#email-address': S.inbox, '#email-code': S.code });
    expect(w.popup.clicks).toEqual(['#email-send', '#email-verify']);
    expect(w.page.state).toBe('signed-in');
  });

  it('calls only the messages endpoint, with the key as a bearer token, no redirect followed, nothing else in the query', async () => {
    const w = await world();
    await signInCore(w.page, w.ctx);
    expect(w.calls.length).toBeGreaterThan(0);
    for (const c of w.calls) {
      expect(c.url.startsWith(MESSAGES_URL)).toBe(true);
      expect(c.auth).toBe(`Bearer ${S.apiKey}`);
      expect(c.redirect).toBe('error');
      const q = new URL(c.url).searchParams;
      expect([...q.keys()].every((k) => k === 'limit' || k === 'after')).toBe(true);
    }
  });

  it('opens the email step from the chooser when the window shows one', async () => {
    const w = await world();
    w.popup.chooser = true;
    const r = await signInCore(w.page, w.ctx);
    expect(r.ok).toBe(true);
    expect(w.popup.clicks[0]).toBe('#continue-email');
  });

  it('a kept session: already signed in, no inbox read and no window', async () => {
    const w = await world();
    w.page.state = 'signed-in';
    const r = await signInCore(w.page, w.ctx);
    expect(r).toMatchObject({ ok: true, alreadySignedIn: true, inboxReads: 0, line: 'already signed in' });
    expect(w.calls).toHaveLength(0);
    expect(w.page.clicks).toHaveLength(0);
  });

  it('a trace in progress is discarded before the address and again before the code', async () => {
    const w = await world();
    w.page.tracing = true;
    w.onSend = (ww) => {
      ww.inbox.push(codeMail(S, ww.t + 3_000));
      ww.page.tracing = true;
    };
    expect((await signInCore(w.page, w.ctx)).ok).toBe(true);
    expect(w.page.traceStops).toBe(2);
    expect(w.page.tracing).toBe(false);
  });
});

describe('signInCore: only this attempt’s mail from the issuer', () => {
  it('ignores a code mail already in the inbox, and one stamped before the attempt that is listed late', async () => {
    const w = await world();
    w.inbox.push(codeMail(S, T0 - 120_000, { code: '111111' }));
    // Stamped 30 s before the attempt but only listed after it began (not in the first read).
    w.inbox.push({ ...codeMail(S, T0 - 30_000, { code: '222222' }), visibleAt: T0 + 3_000 });
    const r = await signInCore(w.page, w.ctx);
    expect(r.ok).toBe(true);
    expect(w.popup.fills['#email-code']).toBe(S.code);
  });

  it('ignores a mail that was in the first read even when its stamp is after the code was asked for', async () => {
    const w = await world(S, { delayMs: null });
    // Listed before the first read, stamped in the future (a clock ahead): only the seen check refuses it.
    w.inbox.push({ ...codeMail(S, T0 + 2_000, { code: '333333' }), visibleAt: T0 });
    expect(await signInCore(w.page, w.ctx)).toMatchObject({ failure: 'mail-late' });
    expect(w.popup.fills['#email-code']).toBeUndefined();
  });

  it.each([
    ['another sender', { from: 'Journear Passport (testnet) <team@hanawallet.io.evil.example>' }],
    ['the sender’s name only', { from: 'team@hanawallet.io <attacker@example.com>' }],
    ['another purpose', { subject: 'Your code to allow another sign-in method in Live smoke' }],
    ['no subject', { subject: undefined }],
    ['another recipient', { to: ['someone-else@agentmail.to'] }],
    ['spam', { labels: ['received', 'spam'] }],
  ])('ignores a mail with %s', async (_name, over) => {
    const w = await world(S, { delayMs: null });
    w.onSend = (ww) => ww.inbox.push(codeMail(S, ww.t + 6_000, { ...over, code: '777777' }));
    const r = await signInCore(w.page, w.ctx);
    expect(r).toMatchObject({ ok: false, verdict: 'provider', failure: 'mail-late' });
    expect(w.popup.fills['#email-code']).toBeUndefined();
  });

  it('takes the newest of two new code mails', async () => {
    const w = await world(S, { delayMs: null });
    w.onSend = (ww) => {
      ww.inbox.push(codeMail(S, ww.t + 4_000, { code: '333333' }));
      ww.inbox.push(codeMail(S, ww.t + 5_000));
    };
    expect((await signInCore(w.page, w.ctx)).ok).toBe(true);
    expect(w.popup.fills['#email-code']).toBe(S.code);
  });

  it('a matching mail without a single code in its preview fails as "no code"', async () => {
    const w = await world(S, { delayMs: null });
    w.onSend = (ww) => ww.inbox.push(codeMail(S, ww.t + 3_000, { preview: 'Your sign-in code. It expires in 10 minutes.' }));
    expect(await signInCore(w.page, w.ctx)).toMatchObject({ ok: false, failure: 'no-code' });
    expect(w.popup.fills['#email-code']).toBeUndefined();
  });
});

describe('signInCore: timeouts, limits and the inbox key', () => {
  it('no mail: "provider: mail" after 90 s, one read per poll, no resend', async () => {
    const w = await world(S, { delayMs: null });
    const r = await signInCore(w.page, w.ctx);
    expect(r).toMatchObject({ ok: false, verdict: 'provider', failure: 'mail-late', line: 'sign-in failed: provider: mail (no sign-in mail arrived in time)' });
    expect(w.popup.clicks).toEqual(['#email-send']);
    expect(w.calls).toHaveLength(MAX_INBOX_READS);
    expect(MAX_INBOX_READS).toBe(31);
    expect(w.t - T0).toBeGreaterThanOrEqual(90_000);
  });

  it('the read cap holds even when the clock does not move', async () => {
    const w = await world(S, { delayMs: null });
    w.ctx.sleep = async () => undefined;
    expect(await signInCore(w.page, w.ctx)).toMatchObject({ failure: 'budget' });
    expect(w.calls).toHaveLength(MAX_INBOX_READS);
  });

  it.each([401, 403])('a %i on the first read fails as the inbox key before any code is asked for', async (status) => {
    const w = await world();
    w.statuses.set(0, status);
    const r = await signInCore(w.page, w.ctx);
    expect(r).toMatchObject({ ok: false, verdict: 'ours', failure: 'inbox-key', inboxReads: 1 });
    expect(r.line).toBe(`sign-in failed: the inbox key was refused (check the inbox key in the secret file): ${status}`);
    expect(w.page.clicks).toHaveLength(0);
  });

  it('a 403 while waiting stops at once, never retried', async () => {
    const w = await world(S, { delayMs: null });
    w.statuses.set(2, 403);
    expect(await signInCore(w.page, w.ctx)).toMatchObject({ failure: 'inbox-key' });
    expect(w.calls).toHaveLength(3);
  });

  it('a 429 is "provider: quota", never retried', async () => {
    const w = await world(S, { delayMs: null });
    w.statuses.set(1, 429);
    expect(await signInCore(w.page, w.ctx)).toMatchObject({ verdict: 'provider', failure: 'inbox-quota' });
    expect(w.calls).toHaveLength(2);
  });

  it('two failed reads in a row are retried; three are "provider: mail"', async () => {
    const ok = await world();
    ok.statuses.set(1, 502);
    ok.fetchThrows.set(2, new TypeError('fetch failed'));
    expect((await signInCore(ok.page, ok.ctx)).ok).toBe(true);
    const down = await world();
    for (const n of [1, 2, 3]) down.statuses.set(n, 503);
    expect(await signInCore(down.page, down.ctx)).toMatchObject({ verdict: 'provider', failure: 'inbox-down' });
  });

  it('stops at the runner’s budget', async () => {
    const w = await world(S, { delayMs: null });
    let left = 3;
    const hosts: string[] = [];
    w.ctx.budget = { take: (h) => (hosts.push(h), left-- > 0) };
    expect(await signInCore(w.page, w.ctx)).toMatchObject({ failure: 'budget' });
    expect(w.calls).toHaveLength(3);
    expect(new Set(hosts)).toEqual(new Set(['api.agentmail.to']));
  });

  it('no budget from the runner: "budget", nothing read or clicked', async () => {
    const w = await world();
    const ctx = { ...w.ctx, budget: undefined } as unknown as CoreContext;
    expect(await signInCore(w.page, ctx)).toMatchObject({ ok: false, failure: 'budget' });
    expect(w.calls).toHaveLength(0);
    expect(w.page.clicks).toHaveLength(0);
  });

  it('a page that never reaches signed-in fails as ours', async () => {
    const w = await world();
    w.popup.expected = '000000';
    expect(await signInCore(w.page, w.ctx)).toMatchObject({ ok: false, verdict: 'ours', failure: 'not-signed-in' });
  });

  it('a failed Sign in click leaves no unhandled rejection from the popup wait', async () => {
    const w = await world();
    w.page.throwOn.set('[data-action="login"]', new Error('click failed'));
    w.page.popupFails = true;
    expect(await signInCore(w.page, w.ctx)).toMatchObject({ failure: 'page' });
    // Vitest fails the file on an unhandled rejection; give one a turn to surface.
    await new Promise((r) => setTimeout(r, 10));
  });
});

describe('signInCore: origins', () => {
  it('refuses a page that is not the test calls page, before any read or click', async () => {
    const w = await world();
    w.page.href = 'https://evil.example/';
    expect(await signInCore(w.page, w.ctx)).toMatchObject({ failure: 'wrong-origin' });
    expect(w.calls).toHaveLength(0);
    expect(w.page.clicks).toHaveLength(0);
  });

  it.each([
    ['a non-loopback page origin', { pageOrigin: 'https://localhost.evil.example' }],
    ['an http auth origin', { authOrigin: 'http://auth.test.example' }],
    ['an auth origin with a path', { authOrigin: `${AUTH}/login` }],
  ])('refuses %s from the runner', async (_name, over) => {
    const w = await world();
    expect(await signInCore(w.page, { ...w.ctx, ...over })).toMatchObject({ failure: 'wrong-origin' });
    expect(w.page.clicks).toHaveLength(0);
  });

  it('a sign-in window on another origin gets no address', async () => {
    const w = await world();
    w.popup.href = 'https://auth.test.example.evil.example/login/email';
    expect(await signInCore(w.page, w.ctx)).toMatchObject({ failure: 'wrong-origin' });
    expect(w.popup.fills).toEqual({});
  });

  it('a sign-in window that navigates away after the address gets no code', async () => {
    const w = await world(S, { delayMs: null });
    w.onSend = (ww) => {
      ww.inbox.push(codeMail(S, ww.t + 3_000));
      ww.popup.href = 'https://phish.example/login/email';
    };
    expect(await signInCore(w.page, w.ctx)).toMatchObject({ failure: 'wrong-origin' });
    expect(w.popup.fills['#email-address']).toBe(S.inbox);
    expect(w.popup.fills['#email-code']).toBeUndefined();
  });
});

describe('signInCore: the secret file and recorders', () => {
  it.each([0o644, 0o640, 0o400, 0o700, 0o666])('refuses mode %o before any read or click', async (mode) => {
    const w = await world(S, { path: await secretFile(S, mode) });
    const r = await signInCore(w.page, w.ctx);
    expect(r).toMatchObject({ ok: false, verdict: 'ours', failure: 'secret-file' });
    expect(r.line).toContain('must be mode 0600');
    expect(w.calls).toHaveLength(0);
    expect(w.page.clicks).toHaveLength(0);
  });

  it.each([
    ['recordVideo', { recordVideo: { dir: '/tmp/v' } }],
    ['recordHar', { recordHar: { path: '/tmp/h.har' } }],
  ])('refuses a context created with %s, before the secret is read', async (_name, contextOptions) => {
    const w = await world(S, { path: '/nonexistent/mailbox.json' });
    const r = await signInCore(w.page, { ...w.ctx, contextOptions });
    expect(r).toMatchObject({ failure: 'recording-on' });
    expect(w.calls).toHaveLength(0);
  });

  it('refuses when the runner gives no context options', async () => {
    const w = await world();
    expect(await signInCore(w.page, { ...w.ctx, contextOptions: undefined } as unknown as CoreContext)).toMatchObject({ failure: 'recording-on' });
  });

  it.each([
    ['DEBUG=pw:api', { DEBUG: 'pw:api' }],
    ['DEBUG=*', { DEBUG: '*' }],
    ['DEBUG=pw*', { DEBUG: 'pw*' }],
    ['DEBUG=anything', { DEBUG: 'express' }],
    ['PWDEBUG=1', { PWDEBUG: '1' }],
    ['PWDEBUG empty', { PWDEBUG: '' }],
    ['DEBUG_FILE', { DEBUG_FILE: '/tmp/pw.log' }],
    ['NODE_DEBUG=http', { NODE_DEBUG: 'http' }],
    ['NODE_DEBUG empty', { NODE_DEBUG: '' }],
  ])('refuses with %s', async (_name, env) => {
    const w = await world();
    expect(await signInCore(w.page, { ...w.ctx, env })).toMatchObject({ failure: 'recording-on' });
    expect(w.calls).toHaveLength(0);
  });

  it('an empty DEBUG is no switch', async () => {
    const w = await world();
    expect((await signInCore(w.page, { ...w.ctx, env: { DEBUG: '' } })).ok).toBe(true);
  });

  it('refuses when the page records video', async () => {
    const w = await world();
    w.page.videoOn = true;
    expect(await signInCore(w.page, w.ctx)).toMatchObject({ failure: 'recording-on' });
    expect(w.calls).toHaveLength(0);
  });

  it('refuses when the popup records video', async () => {
    const w = await world();
    w.popup.videoOn = true;
    expect(await signInCore(w.page, w.ctx)).toMatchObject({ failure: 'recording-on' });
    expect(w.popup.fills).toEqual({});
  });
});
