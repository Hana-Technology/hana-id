import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { addressOf, codeIn, isSignInSubject, readInbox } from '../agentmail.ts';
import { describeError, redactor } from '../redact.ts';

const ROOT = fileURLToPath(new URL('../../../../../', import.meta.url));

describe('the issuer’s code mail, as the helper reads it', () => {
  // The words come from the issuer's own source: a change there fails here, not on a live run.
  const mail = readFileSync(`${ROOT}apps/email-issuer/src/mail.ts`, 'utf8');

  it('the session subject is still "Your sign-in code for <app>" (or without the app)', () => {
    expect(mail).toContain("case 'session':\n      return { subject: `Your sign-in code for ${appText}`");
    expect(mail).toContain('const NO_APP_TAIL = / (?:for|in) \\u0000$/u;');
    expect(isSignInSubject('Your sign-in code for Live smoke')).toBe(true);
    expect(isSignInSubject('Your sign-in code')).toBe(true);
    for (const s of ['Your code to add this email to your wallet in Live smoke', 'Your sign-in code for Passport Home x', 'Re: Your sign-in code', 'your sign-in code', undefined]) {
      expect(isSignInSubject(s)).toBe(s === 'Your sign-in code for Passport Home x');
    }
  });

  it('the text part opens with one sentence, a blank line and the code alone on its line', () => {
    expect(mail).toContain("const text = [intro, '', input.code, '', 'It expires in 10 minutes.'");
    expect(codeIn('Your code to sign in to “Live smoke” with Journear:\n\n048213\n\nIt expires in 10 minutes.')).toBe('048213');
    expect(codeIn('Your code to sign in to “Live smoke” with Journear: 048213 It expires')).toBe('048213');
  });

  it('no code, or more than one, is none', () => {
    expect(codeIn(undefined)).toBeNull();
    expect(codeIn('Your sign-in code. It expires in 10 minutes.')).toBeNull();
    expect(codeIn('123456 and 654321')).toBeNull();
    expect(codeIn('1234567')).toBeNull();
  });

  it('the sender is the manifest’s address, from either form', () => {
    expect(addressOf('Journear Passport (testnet) <Team@HanaWallet.io>')).toBe('team@hanawallet.io');
    expect(addressOf('team@hanawallet.io')).toBe('team@hanawallet.io');
    expect(addressOf('team@hanawallet.io <x@evil.example>')).toBe('x@evil.example');
    expect(addressOf('no address')).toBeNull();
    const manifest = JSON.parse(readFileSync(`${ROOT}envs/sandbox-dev.json`, 'utf8')) as { emailIssuer: { from: string } };
    expect(addressOf(manifest.emailIssuer.from)).toMatch(/^[^@]+@[^@]+$/u);
  });
});

describe('readInbox', () => {
  const answer = (status: number, body: unknown) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

  it('reads the recorded list shape and drops items without the fields it needs', async () => {
    const r = await readInbox(
      answer(200, { count: 2, limit: 50, messages: [{ inbox_id: 'i', thread_id: 't', message_id: 'm1', labels: [], timestamp: '2026-12-21T10:00:00Z', from: 'a@b.c', to: ['x@y.z'], size: 1, updated_at: '', created_at: '' }, { message_id: 'm2' }] }),
      'x@y.z',
      'key',
      { limit: 50 },
    );
    expect(r).toMatchObject({ ok: true, messages: [{ message_id: 'm1' }] });
  });

  it.each([
    [401, 'key'],
    [403, 'key'],
    [429, 'quota'],
    [500, 'down'],
    [404, 'down'],
  ])('%i is "%s"', async (status, kind) => {
    expect(await readInbox(answer(status, {}), 'x@y.z', 'key', { limit: 1 })).toMatchObject({ ok: false, kind, status });
  });

  it('follows no redirect: it asks fetch to refuse one, and a 3xx is "down"', async () => {
    let seen: RequestInit | undefined;
    const f = (async (_u: string, init?: RequestInit) => ((seen = init), new Response(null, { status: 302, headers: { location: 'https://elsewhere.example/' } }))) as unknown as typeof fetch;
    expect(await readInbox(f, 'x@y.z', 'key', { limit: 1 })).toMatchObject({ ok: false, kind: 'down', status: 302 });
    expect(seen?.redirect).toBe('error');
  });

  it('a body that is not the list is "down"', async () => {
    expect(await readInbox(answer(200, { nope: 1 }), 'x@y.z', 'key', { limit: 1 })).toMatchObject({ ok: false, kind: 'down' });
  });
});

describe('redaction', () => {
  const key = 'am_not-real_key_123';
  const r = redactor([key, 'Box+tag@agentmail.to', 'Box+tag', '482913', 'ab', null, undefined]);

  it('replaces each secret in its plain, encoded, escaped and other-case forms, and any bearer token', () => {
    expect(r(`key ${key} and AM_NOT-REAL_KEY_123`)).toBe('key [redacted] and [redacted]');
    expect(r('to box+TAG@agentmail.to, Box%2Btag%40agentmail.to')).toBe('to [redacted], [redacted]');
    expect(r('code 482913!')).toBe('code [redacted]!');
    expect(r('Authorization: Bearer whatever-it-is')).toBe('Authorization: Bearer [redacted]');
    expect(r('ab stays: too short to mean anything')).toBe('ab stays: too short to mean anything');
  });

  it('a key split across a line break, or an escaped one', () => {
    expect(r(`k=${key.slice(0, 7)}\n${key.slice(7)};`)).toBe('k=[redacted];');
    expect(r(`k=${key.slice(0, 7)}\\n  ${key.slice(7)};`)).toBe('k=[redacted];');
  });

  it('the address’s local part alone', () => {
    expect(r('user box+tag typed')).toBe('user [redacted] typed');
  });

  it('every character percent-encoded, and HTML character references', () => {
    const pct = [...key].map((c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`).join('');
    expect(r(`?k=${pct}`)).toBe('?k=[redacted]');
    expect(r('value="Box&#43;tag&#x40;agentmail.to"')).toBe('value="[redacted]"');
  });

  it('describeError keeps one line and cuts any 6-digit run, and leaves the rest to the caller', () => {
    expect(describeError(new Error('bad\n token'))).toBe('Error: bad token');
    expect(describeError(new Error('timeout 30000ms; code 123456 typed'))).toBe('Error: timeout 30000ms; code [redacted] typed');
    expect(describeError('plain')).toBe('plain');
  });
});
