// A sign-out while the wallet loads (quiet sign-in, D1009; D1026): the page's `logout()` (wagmi's disconnect, the
// Stellar kit's disconnect) arrives as `hana_logout` while the sign-in's POST /v1/login is still out, a request that
// doesn't take the sign-in's abort. Pinned here, with the real vault and the fake API:
// - the sign-out sticks: when /v1/login answers afterwards, with the key, nothing of that sign-in is kept: no session,
//   no share on the server, no record, no addresses to the page, in this tab, a reload or another tab;
// - the sign-in's own answer (`hana_login`) is `login_cancelled` at the sign-out, not when /v1/login answers: the
//   page's sign-in ends at once (its loading look with it), with any SDK, before the sign-out's own answer;
// - the same for the page's cancel (`hana_cancelLogin`), the 5-minute limit and a newer sign-in;
// - a load nobody ends still signs in (the control).
import { identityKey } from '@hana-id/core';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { LOGIN_PENDING_MS } from '../../src/vault/login.ts';
import { Browser, EMAIL_ENV, type EmailIssuer, type Google, type LoginRun, type Reply, SCOPE, SUB, type Tab, emailIssuer, enableEmail, google, persisted, popupHello, readyTab, tokenClaims } from './harness.ts';

let g: Google;
let issuer: EmailIssuer;
const tabs: Tab[] = [];
beforeAll(async () => {
  [g, issuer] = await Promise.all([google(), emailIssuer()]);
});
afterEach(() => {
  for (const t of tabs.splice(0)) {
    t.close();
    t.browser.timers.dispose();
  }
});

/** A browser whose Google user already has a wallet (the usual returning sign-in). */
function browser(): Browser {
  const b = new Browser();
  enableEmail(b.backend, issuer);
  b.backend.opened.add(Buffer.from(identityKey(SCOPE, 'google', SUB)).toString('hex'));
  return b;
}

async function tab(b: Browser): Promise<Tab> {
  const t = await readyTab(b, { googleJwk: g.jwk, env: EMAIL_ENV, sdk: '0.7.0', options: { popupWatch: { pollMs: 5, graceMs: 20 } } });
  tabs.push(t);
  return t;
}

/** Holds POST /v1/login until `release()`; the fake API then answers it as usual (the key comes back). */
function holdLogin(b: Browser): { release(): void; seen: Promise<void> } {
  let open!: () => void;
  const gate = new Promise<undefined>((r) => (open = () => r(undefined)));
  let seen!: () => void;
  const was = new Promise<void>((r) => (seen = r));
  b.backend.overrides.set('/v1/login', () => {
    seen();
    return gate;
  });
  return { release: () => open(), seen: was };
}

/** A sign-in in `t` whose wallet is loading: the token is in, POST /v1/login is held. */
/** The vault's own sign-in (its `done` settles only once its last request, POST /v1/login, has come back). */
type Signin = { done: Promise<unknown> };

async function loading(b: Browser, t: Tab): Promise<{ run: LoginRun; pending: Promise<Reply>; hold: ReturnType<typeof holdLogin>; signin: Signin }> {
  const hold = holdLogin(b);
  const pending = t.request('hana_login', { method: 'google' });
  pending.catch(() => undefined);
  const run = await popupHello(t);
  const token = await g.token(tokenClaims(run.params, {}, b.timers.now));
  await b.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { idToken: token, accessToken: 'ya29.test' } as never);
  await hold.seen;
  const signin = (t.vault as unknown as { pending: Signin | null }).pending;
  if (!signin) throw new Error('no sign-in running');
  return { run, pending, hold, signin };
}

/** Waits until the sign-in has handled the held request's late answer (its `done` settled, either way). */
const ended = (signin: Signin) => signin.done.then(
  () => undefined,
  () => undefined,
);
const addressEvents = (t: Tab) => t.events.filter((e) => e.event === 'accountsChanged' && (e.data as { addresses: unknown }).addresses !== null);
const status = async (t: Tab) => ((await t.request('hana_status')).result as { status: string }).status;

/**
 * Awaits the sign-in's answer while POST /v1/login is still held, and returns whether the sign-in's own `done` had
 * settled by then. `done` settles only once /v1/login has come back, which it can't before `hold.release()`: `false`
 * proves the page was answered at the abort, not when the request came back. No wall-clock window (a fixed real-time
 * sleep failed under load): a vault that waited for /v1/login would never answer here and fail on the test's timeout.
 */
async function answeredWhileHeld(pending: Promise<Reply>, signin: Signin): Promise<{ reply: Reply; doneSettled: boolean }> {
  let doneSettled = false;
  void signin.done.then(
    () => (doneSettled = true),
    () => (doneSettled = true),
  );
  const reply = await pending;
  return { reply, doneSettled };
}

describe('a sign-out while the wallet loads (D1026)', { retry: 0 }, () => {
  it('control: the same load, ended by nobody, signs in (a session, a share, a record a reload opens)', async () => {
    const b = browser();
    const t = await tab(b);
    const { pending, hold } = await loading(b, t);
    hold.release();
    expect((await pending).error).toBeUndefined();
    await persisted(t);
    expect(addressEvents(t)).toHaveLength(1);
    expect(b.backend.count('/v1/vault/shares')).toBe(1);
    const reload = await tab(b);
    expect(await status(reload)).toBe('logged_in');
  });

  it('sticks: /v1/login answering with the key afterwards opens nothing, here, after a reload or in another tab', async () => {
    const b = browser();
    const other = await tab(b);
    const t = await tab(b);
    const { pending, hold, signin } = await loading(b, t);
    expect((await t.request('hana_logout')).error).toBeUndefined();
    // The fake API answers the held request with the key, as the real one would.
    hold.release();
    // `data.reason: 'logout'`: the page's own sign-out, nothing to show as a failure.
    expect((await pending).error).toMatchObject({ code: 'login_cancelled', data: { reason: 'logout' } });
    await ended(signin);
    expect(b.backend.count('/v1/login')).toBe(1);
    // No session in the vault, nothing said to either page, no share on the server.
    expect(await status(t)).toBe('logged_out');
    expect(await status(other)).toBe('logged_out');
    expect(addressEvents(t)).toEqual([]);
    expect(addressEvents(other)).toEqual([]);
    expect(b.backend.count('/v1/vault/shares')).toBe(0);
    expect(b.backend.shares.size).toBe(0);
    // A reload (a new tab on the same storage): no record, signed out.
    const reload = await tab(b);
    expect(await status(reload)).toBe('logged_out');
    expect(addressEvents(reload)).toEqual([]);
  });

  it('the sign-in is answered `login_cancelled` at the sign-out, before /v1/login answers and before the sign-out’s own answer', async () => {
    const b = browser();
    const t = await tab(b);
    const { pending, hold, signin } = await loading(b, t);
    const out = t.request('hana_logout');
    const { reply, doneSettled } = await answeredWhileHeld(pending, signin);
    expect(doneSettled).toBe(false);
    expect(reply.error?.code).toBe('login_cancelled');
    // On the port, the sign-in's answer comes first: a page sees its sign-in end before `logout()` resolves. The order
    // is read once both replies are in (the sign-out's may come well after the sign-in's on a loaded machine).
    const outReply = await out;
    const order = t.replies.map((r) => r.id);
    expect(order.indexOf(outReply.id)).toBeGreaterThanOrEqual(0);
    expect(order.indexOf(reply.id)).toBeLessThan(order.indexOf(outReply.id));
    hold.release();
    await ended(signin);
    expect(addressEvents(t)).toEqual([]);
    expect(await status(t)).toBe('logged_out');
  });

  for (const [name, end, code] of [
    ['the page’s cancel', (t: Tab) => void t.request('hana_cancelLogin'), 'login_cancelled'],
    ['the 5-minute limit', (t: Tab) => t.browser.timers.advance(LOGIN_PENDING_MS), 'login_timeout'],
    ['a newer sign-in', (t: Tab) => void t.request('hana_login', { method: 'google' }).catch(() => undefined), 'login_cancelled'],
  ] as const) {
    it(`${name}: the sign-in is answered at once (${code}), and the key that comes afterwards opens nothing`, async () => {
      const b = browser();
      const t = await tab(b);
      const { pending, hold, signin } = await loading(b, t);
      end(t);
      const { reply, doneSettled } = await answeredWhileHeld(pending, signin);
      expect(doneSettled).toBe(false);
      expect(reply.error?.code).toBe(code);
      hold.release();
      await ended(signin);
      expect(addressEvents(t)).toEqual([]);
      expect(b.backend.count('/v1/vault/shares')).toBe(0);
    });
  }
});
