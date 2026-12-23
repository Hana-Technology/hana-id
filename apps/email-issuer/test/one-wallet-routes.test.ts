// One wallet per person on the routes a page calls: google-seen, google-match in every state of the check and in an app
// without email login, a sign-up's backup address, a code request, and what every new route writes to the logs.
import { describe, expect, it } from 'vitest';
import type { IssuerRpcClient } from '@hana-id/console-core';
import { Google } from '../src/google.ts';
import { SEEN_LIMITS } from '../src/limits.ts';
import { type GoogleAccount, GOOGLE_CLIENT, type Harness, SHARED_CLIENT, type TestApp, VAULT, captureLogs, emailLogin, env, harness, nonceFor, seedApp, sessionCommitment, setOneWallet, uid } from './helpers.ts';
import { HOUR, MIN, api, ask, confirm, marksOf, newGoogle, newMarkId, newScope, putMark, request, subOf } from './one-wallet-helpers.ts';

const ON = { on: true, complete: true };
/** The switch's four states as the API tells them (only `on` is `on: true`), and an API from before the switch. */
const STATES = [
  ['before the switch', undefined],
  ['off', { on: false, complete: false }],
  ['report', { on: false, complete: true }],
  ['closing', { on: false, complete: true }],
  ['on', ON],
] as const;
const account = (email: string, over: Partial<GoogleAccount> = {}): GoogleAccount => ({ sub: newGoogle(), email, ...over });
/** An account whose token carries no address at all (its person took the email permission away). */
const withoutAddress = (): GoogleAccount => account(undefined as unknown as string);
const addresses = async (google: string) => (await env.DB.prepare('SELECT email_sub, hosted, seen_ms FROM google_addresses WHERE google_sub = ?1 ORDER BY seen_ms').bind(google).all()).results;
const everyAddress = async (): Promise<number> => (await env.DB.prepare('SELECT COUNT(*) AS n FROM google_addresses').first<number>('n')) ?? 0;

async function google(h: Harness, path: 'match' | 'record', app: TestApp, acc: GoogleAccount, extra: Record<string, unknown> = {}) {
  const c = sessionCommitment(app.scope, h.clock.now);
  const res = await h.call(`/v1/email/google-${path}`, {
    pk: app.pk,
    accessToken: h.google.accessToken(acc, GOOGLE_CLIENT),
    googleIdToken: await h.google.idToken(acc, GOOGLE_CLIENT, nonceFor(c)),
    commitment: c.json,
    ...(path === 'match' ? { link: true } : {}),
    ...extra,
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}
const match = (h: Harness, app: TestApp, acc: GoogleAccount, extra: Record<string, unknown> = {}) => google(h, 'match', app, acc, extra);

describe('google-seen', () => {
  const seen = (h: Harness, accessToken: unknown, over: Parameters<Harness['call']>[2] = {}) => h.call('/v1/email/google-seen', { accessToken }, over);

  it('a shared client, or one an app of ours set: the address is stored under the time the request came in, and nothing else is', async () => {
    const h = await harness();
    setOneWallet(h, undefined, ['partner.apps.googleusercontent.com']);
    const tables = ['email_hints', 'user_emails', 'user_email_apps', 'wallet_marks', 'email_issuance'];
    const count = async () => {
      const out: (number | null)[] = [];
      for (const t of tables) out.push(await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${t}`).first<number>('n'));
      return out.join();
    };
    const before = await count();
    for (const [aud, hosted] of [[SHARED_CLIENT, 1], ['partner.apps.googleusercontent.com', 0]] as const) {
      const acc = account(hosted ? `seen${uid()}@gmail.com` : `seen${uid()}@corp.example`);
      const res = await seen(h, h.google.accessToken(acc, aud));
      expect([res.status, await res.json()]).toEqual([202, { accepted: true }]);
      expect(await addresses(acc.sub), aud).toEqual([{ email_sub: await subOf(h, acc.email), hosted, seen_ms: h.clock.now }]);
    }
    expect(await count()).toBe(before);
    expect(h.google.revoked).toEqual([]);
  });

  it('every other token gets the same answer and writes nothing: a client nobody set, another account, an unverified or missing address, an unknown token, Google down', async () => {
    const h = await harness();
    setOneWallet(h, undefined, []);
    const mail = () => `no${uid()}@gmail.com`;
    const before = await everyAddress();
    const cases: [string, string][] = [
      ['unknown client', h.google.accessToken(account(mail()), 'someone-else.apps.googleusercontent.com')],
      ['another account', h.google.accessToken(account(mail(), { userinfoSub: '1777' }), SHARED_CLIENT)],
      ['unverified', h.google.accessToken(account(mail(), { emailVerified: false }), SHARED_CLIENT)],
      ['no address', h.google.accessToken(withoutAddress(), SHARED_CLIENT)],
      ['not an address', h.google.accessToken(account('nobody'), SHARED_CLIENT)],
      ['unknown token', 'ya29.made-up-token-of-nobody'],
      ['issued to one client, asked for by another', h.google.accessToken(account(mail(), { tokenAzp: 'someone-else.apps.googleusercontent.com' }), SHARED_CLIENT)],
      ['ended', h.google.accessToken(account(mail(), { tokenExpiresIn: '0' }), SHARED_CLIENT)],
      ['no end', h.google.accessToken(account(mail(), { tokenExpiresIn: 'soon' }), SHARED_CLIENT)],
    ];
    const { lines } = await captureLogs(async () => {
      for (const [name, token] of cases) {
        const res = await seen(h, token);
        expect([res.status, await res.json()], name).toEqual([202, { accepted: true }]);
      }
      h.google.userinfoStatus = 503;
      expect((await seen(h, h.google.accessToken(account(mail()), SHARED_CLIENT))).status).toBe(202);
      h.google.userinfoStatus = 200;
    });
    expect(await everyAddress()).toBe(before);
    const ends = lines.map((l) => JSON.parse(l) as Record<string, unknown>).filter((l) => l.event === 'google_seen');
    expect(ends.map((l) => l.decision)).toEqual(['client', 'account', 'not_verified', 'not_shared', 'not_verified', 'token', 'token', 'token', 'token', 'unavailable']);
  });

  it('the API or NEAR failing: the same answer; a shared client is still known without the API, a partner’s without NEAR', async () => {
    const h = await harness();
    const down = () => Promise.reject(new Error('down'));
    h.deps.env = { ...h.deps.env, API: { appByKey: down, appById: down, scopeHasEmailApp: down, isGoogleClient: down } as unknown as IssuerRpcClient };
    const [a, b] = [account(`a${uid()}@gmail.com`), account(`b${uid()}@gmail.com`)];
    expect((await seen(h, h.google.accessToken(a, SHARED_CLIENT))).status).toBe(202);
    expect((await seen(h, h.google.accessToken(b, 'own.apps.googleusercontent.com'))).status).toBe(202);
    expect([(await addresses(a.sub)).length, (await addresses(b.sub)).length]).toEqual([1, 0]);
    setOneWallet(h, undefined, ['own.apps.googleusercontent.com']);
    h.chain.sharedGoogleClients = down;
    await seen(h, h.google.accessToken(b, 'own.apps.googleusercontent.com'));
    expect(await addresses(b.sub)).toHaveLength(1);
  });

  it('answers before it asks Google; the sign-in window’s origin only; exact body; 31st in a minute from one IP is a 429', async () => {
    const h = await harness();
    const token = h.google.accessToken(account(`w${uid()}@gmail.com`), SHARED_CLIENT);
    expect((await seen(h, token, { origin: VAULT })).status).toBe(403);
    expect((await seen(h, token, { origin: null })).status).toBe(403);
    for (const bad of [{}, { accessToken: '' }, { accessToken: 7 }, { accessToken: token, pk: 'x' }]) expect((await h.call('/v1/email/google-seen', bad)).status).toBe(400);
    const { route } = await import('../src/handlers.ts');
    const asked = h.google.requests.length;
    const later: Promise<unknown>[] = [];
    let release = (): void => undefined;
    const held = new Promise<void>((r) => (release = r));
    h.chain.sharedGoogleClients = () => held.then(() => [SHARED_CLIENT]);
    const res = await route(
      new Request('https://api.test/v1/email/google-seen', { method: 'POST', headers: { 'content-type': 'application/json', 'cf-connecting-ip': '10.9.8.7', origin: 'https://auth.test' }, body: JSON.stringify({ accessToken: token }) }),
      { ...h.deps, waitUntil: (p) => void later.push(p) },
    );
    expect(res.status).toBe(202);
    release();
    await Promise.all(later);
    expect(h.google.requests.length).toBe(asked + 2);
    const ip = '10.44.55.66';
    const statuses: number[] = [];
    for (let i = 0; i < 31; i++) statuses.push((await seen(h, token, { ip })).status);
    expect(statuses).toEqual([...Array<number>(30).fill(202), 429]);
  });

  it('past what all IPs together may ask in a minute: the same answer, and Google isn’t asked; the next minute it is again. Nor is it asked when that can’t be counted', async () => {
    const h = await harness();
    const token = h.google.accessToken(account(`all${uid()}@gmail.com`), SHARED_CLIENT);
    const all = h.deps.env.RATE_LIMITER.get(h.deps.env.RATE_LIMITER.idFromName(`${h.deps.env.ENV_NAME}:google-seen`));
    expect(SEEN_LIMITS[0]!.max).toBe(600);
    for (let i = 0; i < 599; i++) await all.hit(SEEN_LIMITS, h.clock.now);
    const calls = async (): Promise<number> => {
      const before = h.google.requests.length;
      const res = await seen(h, token);
      expect([res.status, await res.json()]).toEqual([202, { accepted: true }]);
      return h.google.requests.length - before;
    };
    expect(await calls()).toBe(2);
    const { lines } = await captureLogs(async () => expect(await calls()).toBe(0));
    expect(lines.map((l) => JSON.parse(l) as Record<string, unknown>).filter((l) => l.event === 'google_seen')).toEqual([expect.objectContaining({ outcome: 'rejected', decision: 'limit' })]);
    h.clock.now += MIN;
    expect(await calls()).toBe(2);
    const real = h.deps.env.RATE_LIMITER;
    const down = { idFromName: (n: string) => n, get: (n: string) => (n.endsWith(':google-seen') ? { hit: () => Promise.reject(new Error('down')) } : real.get(real.idFromName(n))) } as unknown as typeof real;
    h.deps.env = { ...h.deps.env, RATE_LIMITER: down };
    expect(await calls()).toBe(0);
  });

  it('while others use all of it up: a sign-in still brings its address itself, but a Google account nobody has seen can’t be added to a wallet until it is over', async () => {
    const h = await harness();
    setOneWallet(h, ON);
    const app = await seedApp(h);
    const all = h.deps.env.RATE_LIMITER.get(h.deps.env.RATE_LIMITER.idFromName(`${h.deps.env.ENV_NAME}:google-seen`));
    for (let i = 0; i < 600; i++) await all.hit(SEEN_LIMITS, h.clock.now);
    const [signsIn, added] = [account(`in${uid()}@gmail.com`), account(`add${uid()}@gmail.com`)];
    for (const acc of [signsIn, added]) expect((await seen(h, h.google.accessToken(acc, SHARED_CLIENT))).status).toBe(202);
    expect([await addresses(signsIn.sub), await addresses(added.sub)]).toEqual([[], []]);
    expect((await match(h, app, signsIn)).status).toBe(200);
    expect(await ask(h, app.scope, ['google', signsIn.sub])).toMatchObject({ result: 'open' });
    const wallet = { provider: 'email', sub: await subOf(h, `wallet${uid()}@corp.example`) } as const;
    expect(await ask(h, app.scope, ['google', added.sub], { joins: wallet })).toEqual({ v: 1, result: 'refused', reason: 'no_address' });
    h.clock.now += MIN;
    expect((await seen(h, h.google.accessToken(added, SHARED_CLIENT))).status).toBe(202);
    expect(await ask(h, app.scope, ['google', added.sub], { joins: wallet })).toMatchObject({ result: 'open' });
  });

  it('the time stored is when the request came in, however long Google takes', async () => {
    const h = await harness();
    const came = h.clock.now;
    h.deps.google = new Google(
      (url, init) => {
        h.clock.now += 5000;
        return h.google.fetch(url, init);
      },
      () => h.clock.now,
    );
    const acc = account(`slow${uid()}@gmail.com`);
    await seen(h, h.google.accessToken(acc, SHARED_CLIENT));
    expect(h.clock.now).toBeGreaterThan(came);
    expect(await addresses(acc.sub)).toEqual([expect.objectContaining({ seen_ms: came })]);
  });

  it('an older request that ends after a newer one doesn’t make the old address the latest', async () => {
    const h = await harness();
    const acc = account(`old${uid()}@gmail.com`);
    const now = `new${uid()}@gmail.com`;
    await confirm(acc.sub, await subOf(h, now), h.clock.now + 1);
    await seen(h, h.google.accessToken(acc, SHARED_CLIENT));
    expect((await addresses(acc.sub)).map((r) => r.email_sub)).toEqual([await subOf(h, acc.email), await subOf(h, now)]);
    // The latest one decides which email sign-in stands against the account.
    const scope = newScope();
    await putMark(scope, `email:${await subOf(h, acc.email)}`, { at_ms: 1, token_end_ms: h.clock.now + HOUR });
    expect((await ask(h, scope, ['google', acc.sub])).result).toBe('open');
  });
});

describe('google-record stores the address', () => {
  it('verified: stored, hosted or not; unverified: not; the table failing never fails the call', async () => {
    const h = await harness();
    const app = await seedApp(h, { methods: 'google' });
    const [good, other, bad] = [account(`r${uid()}@gmail.com`), account(`o${uid()}@corp.example`, { hd: 'other.example' }), account(`u${uid()}@gmail.com`, { emailVerified: false })];
    for (const acc of [good, other, bad]) expect((await google(h, 'record', app, acc)).status).toBe(200);
    expect((await addresses(good.sub)).map((r) => r.hosted)).toEqual([1]);
    expect((await addresses(other.sub)).map((r) => r.hosted)).toEqual([0]);
    expect(await addresses(bad.sub)).toEqual([]);
    expect((await google(h, 'record', app, withoutAddress())).body.code).toBe('google_token_invalid');
  });
});

describe('google-match', () => {
  it('where every wallet has a mark and nothing is at the address: "none" at once, without reading NEAR; off or report, read as ever', async () => {
    for (const [state, reads] of [[ON, false], [{ on: true, complete: false }, true], [{ on: false, complete: true }, true], [undefined, true]] as const) {
      const h = await harness();
      const app = await seedApp(h);
      setOneWallet(h, state);
      const acc = account(`q${uid()}@gmail.com`);
      h.chain.calls.length = 0;
      const { body } = await match(h, app, acc);
      expect(body).toMatchObject({ decision: 'none', linkable: false, check: 'clear', address: 'known', sealedEmail: expect.any(String) });
      expect(h.chain.calls.includes('get_identity'), JSON.stringify(state)).toBe(reads);
      expect(await addresses(acc.sub)).toHaveLength(1);
    }
  });

  it('an email mark at the address, a link ticket, or the background call: NEAR is read', async () => {
    const h = await harness();
    const app = await seedApp(h);
    setOneWallet(h, ON);
    const acc = account(`e${uid()}@gmail.com`);
    const e = await subOf(h, acc.email);
    await putMark(app.scope, `email:${e}`, { at_ms: 1, token_end_ms: 1, has_wallet: 1 });
    h.chain.open(app.scope, 'email', e);
    expect((await match(h, app, acc)).body).toMatchObject({ decision: 'case_a', check: 'match', emailToken: expect.any(String) });
    for (const extra of [{ link: false }, { linkTicket: 'A'.repeat(43) }]) {
      h.chain.calls.length = 0;
      await match(h, app, account(`b${uid()}@gmail.com`), extra);
      expect(h.chain.calls, JSON.stringify(extra)).toContain('get_identity');
    }
  });

  it('the email method was just used and has no wallet yet: decision none, but not "clear"', async () => {
    const h = await harness();
    const app = await seedApp(h);
    setOneWallet(h, ON);
    const acc = account(`j${uid()}@gmail.com`);
    await putMark(app.scope, `email:${await subOf(h, acc.email)}`, { at_ms: h.clock.now, token_end_ms: h.clock.now + HOUR });
    const { body } = await match(h, app, acc);
    expect(body.decision).toBe('none');
    expect(body.check).not.toBe('clear');
  });

  it('an address Google doesn’t share: refused as today while the check is off or in report; told as such only while it is on', async () => {
    for (const state of [undefined, { on: false, complete: true }, ON]) {
      const h = await harness();
      const app = await seedApp(h);
      setOneWallet(h, state);
      const r = await match(h, app, withoutAddress());
      if (state?.on) expect(r).toEqual({ status: 200, body: { decision: 'none', googleHosted: false, linkable: false, check: 'unsure', address: 'not_shared' } });
      else expect([r.status, r.body.code]).toEqual([400, 'google_token_invalid']);
      expect(await everyAddress()).toBe(0);
    }
  });

  it('an app with Google only is refused as ever in every state but "on": 403, Google not asked, nothing written, mailed or minted', async () => {
    for (const [state, oneWallet] of STATES) {
      const h = await harness();
      const app = await seedApp(h, { methods: 'google', scope: { email: true } });
      setOneWallet(h, oneWallet);
      for (const extra of [{}, { link: false }, { confirmed: true }]) {
        const acc = account(`st${uid()}@gmail.com`);
        const e = await subOf(h, acc.email);
        h.chain.open(app.scope, 'email', e);
        await putMark(app.scope, `email:${e}`, { at_ms: 1, token_end_ms: 1, has_wallet: 1 });
        const asked = h.google.requests.length;
        const r = await match(h, app, acc, extra);
        const label = `${state} ${JSON.stringify(extra)}`;
        if (state === 'on') {
          expect(r, label).toMatchObject({ status: 200, body: { decision: 'case_a', check: 'match', address: 'known' } });
          expect(await addresses(acc.sub), label).toHaveLength(1);
          continue;
        }
        expect(r, label).toEqual({ status: 403, body: { error: 'Email login is not enabled for this app', code: 'email_not_enabled' } });
        expect(h.google.requests.length, label).toBe(asked);
        expect(await addresses(acc.sub), label).toEqual([]);
        expect(h.sender.sent, label).toEqual([]);
        expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM email_hints WHERE google_sub = ?1').bind(acc.sub).first('n'), label).toBe(0);
        expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM user_emails WHERE sub = ?1').bind(acc.sub).first('n'), label).toBe(0);
      }
    }
  });

  it('an app with email login gets the same decision, token and refusals in every state', async () => {
    for (const [state, oneWallet] of STATES) {
      const h = await harness();
      const app = await seedApp(h);
      setOneWallet(h, oneWallet);
      const acc = account(`em${uid()}@gmail.com`);
      const e = await subOf(h, acc.email);
      h.chain.open(app.scope, 'email', e);
      await putMark(app.scope, `email:${e}`, { at_ms: 1, token_end_ms: 1, has_wallet: 1 });
      expect((await match(h, app, acc)).body, state).toEqual({
        decision: 'case_a',
        googleHosted: true,
        linkable: true,
        check: 'match',
        address: 'known',
        sealedEmail: expect.any(String),
        emailToken: expect.any(String),
        linkImmediate: true,
      });
    }
  });

  it('a Google-only app’s link code stops working when the check goes off before it is used', async () => {
    for (const [state, oneWallet] of STATES) {
      const h = await harness();
      const app = await seedApp(h, { methods: 'google', scope: { email: true } });
      setOneWallet(h, ON);
      const acc = account(`gs${uid()}@corp.example`);
      const e = await subOf(h, acc.email);
      await putMark(app.scope, `email:${e}`, { at_ms: 1, token_end_ms: 1, has_wallet: 1 });
      h.chain.open(app.scope, 'email', e);
      const { challenge } = (await match(h, app, acc, { confirmed: true })).body as { challenge: { challengeId: string } };
      await h.call('/v1/email/resend', { challengeId: challenge.challengeId });
      setOneWallet(h, oneWallet);
      const v = await h.call('/v1/email/verify', { challengeId: challenge.challengeId, code: h.sender.codeFor(acc.email) });
      expect(v.status, state).toBe(state === 'on' ? 200 : 403);
    }
  });

  it('an app with Google only: a match is told, but no token, code or mail before `confirmed`; hosted, then a link token', async () => {
    const h = await harness();
    const app = await seedApp(h, { methods: 'google', scope: { email: true } });
    setOneWallet(h, ON);
    const acc = account(`gm${uid()}@gmail.com`);
    const e = await subOf(h, acc.email);
    await putMark(app.scope, `email:${e}`, { at_ms: 1, token_end_ms: 1, has_wallet: 1 });
    h.chain.open(app.scope, 'email', e);
    const first = await match(h, app, acc);
    expect(first.body).toEqual({ decision: 'case_a', googleHosted: true, linkable: true, check: 'match', address: 'known', sealedEmail: expect.any(String) });
    expect(h.sender.sent).toEqual([]);
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM email_issuance').first('n')).toBe(0);
    expect((await match(h, app, acc, { confirmed: false })).status).toBe(400);
    expect((await match(h, app, acc, { confirmed: true })).body).toMatchObject({ emailToken: expect.any(String), linkImmediate: true });
  });

  it('an app with Google only, an address Google doesn’t host: `confirmed` prepares a code, and that code gives the link’s token; email login itself stays refused', async () => {
    const h = await harness();
    const app = await seedApp(h, { methods: 'google', scope: { email: true } });
    setOneWallet(h, ON);
    const acc = account(`gc${uid()}@corp.example`);
    const e = await subOf(h, acc.email);
    await putMark(app.scope, `email:${e}`, { at_ms: 1, token_end_ms: 1, has_wallet: 1 });
    h.chain.open(app.scope, 'email', e);
    expect((await match(h, app, acc)).body.challenge).toBeUndefined();
    const { challenge } = (await match(h, app, acc, { confirmed: true })).body as { challenge: { challengeId: string } };
    expect((await h.call('/v1/email/resend', { challengeId: challenge.challengeId })).status).toBe(202);
    const v = await h.call('/v1/email/verify', { challengeId: challenge.challengeId, code: h.sender.codeFor(acc.email) });
    expect([v.status, typeof ((await v.json()) as { idToken?: string }).idToken]).toEqual([200, 'string']);
    const s = await h.call('/v1/email/start', { pk: app.pk, email: acc.email, purpose: 'session', commitment: sessionCommitment(app.scope, h.clock.now).json });
    expect([s.status, ((await s.json()) as { code: string }).code]).toEqual([403, 'email_not_enabled']);
  });

  it('a code of an app whose email login was switched off meanwhile is still refused: only a link a Google-only app started passes', async () => {
    const h = await harness();
    const app = await seedApp(h);
    const acc = account(`sw${uid()}@corp.example`);
    h.chain.open(app.scope, 'email', await subOf(h, acc.email));
    const { challenge } = (await match(h, app, acc)).body as { challenge: { challengeId: string } };
    await h.call('/v1/email/resend', { challengeId: challenge.challengeId });
    await env.API_TEST_DB.prepare("UPDATE apps SET login_methods = 'google' WHERE id = ?1").bind(app.id).run();
    const v = await h.call('/v1/email/verify', { challengeId: challenge.challengeId, code: h.sender.codeFor(acc.email) });
    expect(v.status).toBe(403);
  });

  it('an app with Google only whose scope has no email client on chain: the match is told and can’t be linked', async () => {
    const h = await harness();
    const app = await seedApp(h, { methods: 'google', scope: { email: false } });
    setOneWallet(h, ON);
    const acc = account(`nc${uid()}@gmail.com`);
    const e = await subOf(h, acc.email);
    h.chain.open(app.scope, 'email', e);
    await putMark(app.scope, `email:${e}`, { at_ms: 1, token_end_ms: 1, has_wallet: 1 });
    const { body } = await match(h, app, acc, { confirmed: true });
    expect(body).toMatchObject({ decision: 'case_a', linkable: false });
    expect(body.emailToken).toBeUndefined();
    expect(body.challenge).toBeUndefined();
  });
});

describe('a sign-up’s backup address that has a Google wallet', () => {
  const backup = async (h: Harness, app: TestApp, email: string) => {
    const commitment = { ...sessionCommitment(app.scope, h.clock.now).json, passkeyIk: 'cd'.repeat(32) };
    const s = await h.call('/v1/email/start', { pk: app.pk, email, purpose: 'signup_backup', commitment });
    const { challengeId } = (await s.json()) as { challengeId: string };
    const v = await h.call('/v1/email/verify', { challengeId, code: h.sender.codeFor(email) });
    return { status: v.status, body: (await v.json()) as Record<string, unknown> };
  };

  it('with the check on: no token, and the answer says why; with it off or in report, or no wallet there: a token', async () => {
    for (const [state, wallet, refused] of [[ON, 'own', true], [ON, 'pending', true], [ON, 'none', false], [undefined, 'own', false], [{ on: false, complete: true }, 'own', false]] as const) {
      const h = await harness();
      const app = await seedApp(h, { methods: 'google,email,passkey' });
      setOneWallet(h, state);
      const email = `bk${uid()}@example.com`;
      const g = newGoogle();
      await confirm(g, await subOf(h, email), 1);
      if (wallet === 'own') h.chain.open(app.scope, 'google', g);
      if (wallet === 'pending') h.chain.link(app.scope, ['passkey', 'ef'.repeat(32)], ['google', g], false);
      const { status, body } = await backup(h, app, email);
      expect(status).toBe(200);
      expect([body.googleWallet, body.idToken !== undefined], `${JSON.stringify(state)} ${wallet}`).toEqual([refused, !refused]);
      if (refused) expect(Object.keys(body).sort()).toEqual(['deviceTicket', 'googleWallet']);
    }
  });

  it('NEAR can’t be read: no token and no answer, never "no Google wallet"', async () => {
    const h = await harness();
    const app = await seedApp(h, { methods: 'google,email,passkey' });
    setOneWallet(h, ON);
    const email = `bk${uid()}@example.com`;
    const g = newGoogle();
    await confirm(g, await subOf(h, email), 1);
    h.chain.open(app.scope, 'google', g);
    h.chain.failViews = true;
    const { status, body } = await backup(h, app, email);
    expect(status).toBe(502);
    expect(body).toMatchObject({ code: 'near_unavailable' });
    for (const k of ['idToken', 'googleWallet']) expect(body).not.toHaveProperty(k);
  });
});

describe('a code at an address whose link still waits', () => {
  const PASSKEY: [string, string] = ['passkey', 'ef'.repeat(32)];
  const code = async (h: Harness, app: TestApp, email: string) => {
    const s = await h.call('/v1/email/start', { pk: app.pk, email, purpose: 'session', commitment: sessionCommitment(app.scope, h.clock.now).json });
    const v = await h.call('/v1/email/verify', { challengeId: ((await s.json()) as { challengeId: string }).challengeId, code: h.sender.codeFor(email) });
    return { status: v.status, body: (await v.json()) as Record<string, unknown> };
  };
  /** An address two Google accounts have shown, `first` before `latest`. */
  const at = async (state: { on: boolean; complete: boolean } | undefined) => {
    const h = await harness();
    const app = await seedApp(h, { methods: 'google,email' });
    setOneWallet(h, state);
    const email = `wait${uid()}@example.com`;
    const sub = await subOf(h, email);
    const [first, latest] = [newGoogle(), newGoogle()];
    for (const [i, g] of [first, latest].entries()) {
      await confirm(g, sub, h.clock.now + i);
      await env.DB.prepare('INSERT INTO email_hints (scope_id, email_sub, google_sub, hosted, updated_at_ms) VALUES (?1, ?2, ?3, 0, ?4)').bind(app.scope, sub, g, h.clock.now + i).run();
    }
    return { h, app, email, sub, first, latest };
  };

  it('its Google sign-in waits: 409 link_pending and no token, only while the check is on', async () => {
    for (const [name, state] of STATES) {
      const s = await at(state);
      s.h.chain.link(s.app.scope, PASSKEY, ['google', s.first], false);
      const { status, body } = await code(s.h, s.app, s.email);
      if (name === 'on') expect([status, body.code, 'idToken' in body]).toEqual([409, 'link_pending', false]);
      else expect([status, body.googleWallet, typeof body.idToken], name).toEqual([200, false, 'string']);
    }
  });

  it('the address has a wallet all the same, its own or another Google account’s: that one goes on', async () => {
    const own = await at(ON);
    own.h.chain.link(own.app.scope, PASSKEY, ['google', own.first], false);
    own.h.chain.open(own.app.scope, 'email', own.sub);
    expect(await code(own.h, own.app, own.email)).toMatchObject({ status: 200, body: { googleWallet: false, idToken: expect.any(String) as string } });
    const other = await at(ON);
    other.h.chain.link(other.app.scope, PASSKEY, ['google', other.first], false);
    other.h.chain.open(other.app.scope, 'google', other.latest);
    expect(await code(other.h, other.app, other.email)).toMatchObject({ status: 200, body: { googleWallet: true } });
  });

  it('its Google sign-in waits to join this very email sign-in’s account: a token, since that is the wallet it opens', async () => {
    const s = await at(ON);
    s.h.chain.link(s.app.scope, ['email', s.sub], ['google', s.first], false);
    expect(await code(s.h, s.app, s.email)).toMatchObject({ status: 200, body: { googleWallet: false, idToken: expect.any(String) as string } });
    // Another Google account at the address waits elsewhere: refused all the same.
    s.h.chain.link(s.app.scope, PASSKEY, ['google', s.latest], false);
    expect(await code(s.h, s.app, s.email)).toMatchObject({ status: 409, body: { code: 'link_pending' } });
  });

  it('google-match tells a Google account whose own added email waits to go on, and one whose email waits elsewhere not to', async () => {
    const h = await harness();
    const app = await seedApp(h, { methods: 'google,email' });
    setOneWallet(h, ON);
    for (const [root, says] of [['google', 'clear'], ['passkey', 'pending']] as const) {
      const acc = account(`own${uid()}@example.com`);
      const e = await subOf(h, acc.email);
      await putMark(app.scope, `email:${e}`, { at_ms: h.clock.now, token_end_ms: h.clock.now + HOUR });
      h.chain.link(app.scope, root === 'google' ? ['google', acc.sub] : PASSKEY, ['email', e], false);
      expect((await match(h, app, acc)).body).toMatchObject({ decision: 'pending', check: says });
    }
  });

  it('the email sign-in itself waits: its token as ever, which opens nothing and lets the window offer to cancel the link', async () => {
    const s = await at(ON);
    s.h.chain.link(s.app.scope, PASSKEY, ['email', s.sub], false);
    expect(await code(s.h, s.app, s.email)).toMatchObject({ status: 200, body: { googleWallet: false, idToken: expect.any(String) as string } });
  });
});

describe('asking for a code says nothing about the address', () => {
  it('an address with a wallet and one never seen: the same answer, and NEAR is asked about neither', async () => {
    const h = await harness();
    const app = await seedApp(h);
    setOneWallet(h, ON);
    const known = `kn${uid()}@example.com`;
    const e = await subOf(h, known);
    const g = newGoogle();
    await confirm(g, e, h.clock.now);
    h.chain.open(app.scope, 'google', g);
    await putMark(app.scope, `google:${g}`, { at_ms: 1, token_end_ms: 1, has_wallet: 1 });
    const answers = [];
    for (const email of [known, `un${uid()}@example.com`]) {
      h.chain.calls.length = 0;
      const s = await h.call('/v1/email/start', { pk: app.pk, email, purpose: 'session', commitment: sessionCommitment(app.scope, h.clock.now).json });
      const body = (await s.json()) as Record<string, unknown>;
      answers.push([s.status, Object.keys(body).sort(), h.chain.calls.filter((c) => c !== 'get_scope'), h.chain.standingReads.length]);
    }
    expect(answers[0]).toEqual(answers[1]);
    expect(answers[0]![2]).toEqual([]);
    expect(answers[0]![3]).toBe(0);
  });
});

describe('the logs', () => {
  it('no line of any new route holds an account, an address, a mark’s id, a judged set or a token, errors included', async () => {
    const h = await harness();
    const app = await seedApp(h);
    setOneWallet(h, ON);
    const local = `Log.Me${uid()}`;
    const acc = account(`${local}@corp.example`);
    const e = await subOf(h, acc.email);
    const secrets = [acc.sub, acc.email, acc.email.toLowerCase(), local, local.toLowerCase(), e, `${acc.sub}/`];
    const { lines } = await captureLogs(async () => {
      const token = h.google.accessToken(acc, SHARED_CLIENT);
      secrets.push(token);
      await h.call('/v1/email/google-seen', { accessToken: token });
      await match(h, app, acc);
      const first = request(h, app.scope, ['google', acc.sub]);
      await api(h, '/v1/email/wallet-check', first);
      await ask(h, app.scope, ['email', e]);
      await ask(h, app.scope, ['email', e], { mode: 'report' });
      await ask(h, app.scope, ['google', newGoogle()]);
      h.clock.now += 2 * HOUR;
      h.chain.finalMs = [h.clock.now, h.clock.now];
      await confirm(acc.sub, e, h.clock.now);
      await ask(h, app.scope, ['email', e]);
      h.chain.disagree = true;
      await ask(h, app.scope, ['email', e], { complete: false });
      h.chain.disagree = false;
      await api(h, '/v1/email/wallet-result', { v: 1, scopeId: app.scope, markId: first.markId, outcome: 'has_wallet' });
      await api(h, '/v1/email/wallet-import', { v: 1, signIns: [{ scopeId: app.scope, provider: 'google', sub: acc.sub }], countFromMs: 0, countToMs: 1 });
      await api(h, '/v1/email/wallet-check', { ...first, sub: acc.sub });
      // An attempt's id a second time: the database's own refusal, whose message must not reach a line.
      const twice = request(h, newScope(), ['google', acc.sub]);
      await api(h, '/v1/email/wallet-check', twice);
      await api(h, '/v1/email/wallet-check', twice);
      secrets.push(first.markId, twice.markId, ...(await marksOf(app.scope)).map((m) => m.mark_id));
      h.deps.env = { ...h.deps.env, DB: { prepare: env.DB.prepare.bind(env.DB), batch: () => Promise.reject(new Error(`d1: ${acc.sub} ${e} ${first.markId}`)) } as unknown as D1Database };
      for (const [path, body] of [
        ['wallet-check', request(h, app.scope, ['google', acc.sub])],
        ['wallet-result', { v: 1, scopeId: app.scope, markId: newMarkId(), outcome: 'not_sent' }],
        ['wallet-import', { v: 1, signIns: [{ scopeId: app.scope, provider: 'google', sub: acc.sub }], countFromMs: 0, countToMs: 1 }],
      ] as const) await api(h, `/v1/email/${path}`, body);
      const again = h.google.accessToken(acc, SHARED_CLIENT);
      secrets.push(again);
      await h.call('/v1/email/google-seen', { accessToken: again });
      // Google's own token is an hour long: back to its time.
      h.clock.now -= 2 * HOUR;
      expect((await google(h, 'record', app, acc)).status).toBe(200);
    });
    const all = lines.join('\n');
    for (const path of ['google-seen', 'wallet-check', 'wallet-result', 'wallet-import', 'google-record']) expect(all).toContain(`/v1/email/${path}`);
    expect(all).toContain('address_write_failed');
    for (const s of secrets) expect(all, s).not.toContain(s);
    for (const l of lines) expect(l.startsWith('{"level"')).toBe(true);
    // The check's line: which scope, and the answer's own words.
    const check = lines.map((l) => JSON.parse(l) as Record<string, unknown>).find((l) => l.event === 'request' && l.endpoint === '/v1/email/wallet-check' && l.decision === 'refused')!;
    expect(check).toMatchObject({ scopeId: app.scope, code: 'in_use', complete: true, google: false });
    // And which kind of check it was, in yes and no.
    const kinds = lines.map((l) => JSON.parse(l) as Record<string, unknown>).filter((l) => l.event === 'request' && l.endpoint === '/v1/email/wallet-check' && l.status === 200).map((l) => [l.complete, l.google]);
    expect(kinds).toContainEqual([true, true]);
    expect(kinds).toContainEqual([false, false]);
  });

  it('neither new table holds a readable address', async () => {
    const h = await harness();
    const app = await seedApp(h);
    const local = `plain${uid()}`;
    const acc = account(`${local}@gmail.com`);
    await match(h, app, acc);
    await emailLogin(h, app, acc.email);
    await ask(h, app.scope, ['google', acc.sub]);
    for (const t of ['google_addresses', 'wallet_marks']) {
      const rows = (await env.DB.prepare(`SELECT * FROM ${t}`).all()).results;
      expect(rows.length, t).toBeGreaterThan(0);
      expect(JSON.stringify(rows)).not.toContain(local);
    }
  });
});
