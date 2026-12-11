// @vitest-environment happy-dom
// The login popup opener (docs/batch-b-spec.md "Login" step 1, "Partner requirements"; Tests → Web unit → Login, "the
// SDK: popup closed before connect gives coop_blocks_popup; no hello within 15 s gives login_timeout; popup_blocked
// shows the launcher").
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HanaError } from '../../src/client/errors.ts';
import { LOGIN_POPUP_FEATURES, POPUP_CONNECT_TIMEOUT_MS } from '../../src/client/login.ts';
import { ANSWER_TIMEOUT_MS } from '../../src/client/vault-connection.ts';
import { EVM, EVM_2, LOGGED_IN, LOGGED_OUT, ORIGINS, STELLAR, STELLAR_2, type Setup, flush, setup } from './harness.ts';

let s: Setup;
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  s?.client.destroy();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

const LOGIN_RESULT = { addresses: { stellar: STELLAR, evm: EVM }, expiresAtMs: 1_900_000_000_000, persistence: 'session' as const };

/** The rejection of `p` as a HanaError. Attaches its handler at once, so call it before advancing timers. */
async function rejection(p: Promise<unknown>): Promise<HanaError> {
  const e = await p.then(
    () => null,
    (err: unknown) => err,
  );
  expect(e).toBeInstanceOf(HanaError);
  return e as HanaError;
}

describe('opening the popup', () => {
  it('calls window.open synchronously, before login() returns, with the vault frame name, a random window name and popup features', async () => {
    s = setup();
    await s.vault.connect();
    const p = s.client.login();
    p.catch(() => {});
    expect(s.open).toHaveBeenCalledTimes(1); // no await between the call and window.open
    const [url, name, features] = s.open.mock.calls[0] as [string, string, string];
    expect(url).toBe(`${ORIGINS.authOrigin}/login?v=${s.frame.name}`);
    expect(name).toMatch(/^hana-login-[0-9a-f]{32}$/u);
    expect(features).toBe(LOGIN_POPUP_FEATURES);
    expect(features).not.toContain('noopener');
    expect(s.client.status).toBe('logging_in');
    p.catch(() => {});
  });

  it('sends hana_login with no params and resolves with the addresses from the vault', async () => {
    s = setup();
    await s.vault.connect();
    s.vault.handle('hana_login', () => 'manual');
    const p = s.client.login();
    await flush();
    const req = s.vault.last('hana_login');
    expect(req.raw).toEqual({ v: 1, id: req.id, method: 'hana_login' });
    s.vault.emit('loginProgress', { stage: 'popup_connected' });
    s.vault.reply(req.id, { ...LOGIN_RESULT, timings: { chain: 6500 } });
    await expect(p).resolves.toEqual({ stellar: STELLAR, evm: EVM });
    expect(s.client.status).toBe('logged_in');
    expect(s.client.addresses).toEqual({ stellar: STELLAR, evm: EVM });
    expect(s.client.expiresAtMs).toBe(LOGIN_RESULT.expiresAtMs);
    // The client adds its own stages around the vault's (pk_test_ only): window.open, the wait, the port round trip.
    expect(s.client.lastLogin?.timings).toEqual({ chain: 6500, open: expect.any(Number), wait: expect.any(Number), port: expect.any(Number) });
    expect(s.client.error).toBeNull();
  });

  it('login({method, emailHint}) sends them with hana_login, after opening the popup in the click (batch 8a)', async () => {
    s = setup();
    await s.vault.connect();
    s.vault.handle('hana_login', () => 'manual');
    const p = s.client.login({ method: 'email', emailHint: 'ada@example.com' });
    expect(s.open).toHaveBeenCalledTimes(1);
    await flush();
    const req = s.vault.last('hana_login');
    expect(req.raw).toEqual({ v: 1, id: req.id, method: 'hana_login', params: { method: 'email', emailHint: 'ada@example.com' } });
    s.vault.reply(req.id, LOGIN_RESULT);
    await expect(p).resolves.toEqual({ stellar: STELLAR, evm: EVM });
  });

  it('refuses bad login options before opening anything (-32602)', async () => {
    s = setup();
    await s.vault.connect();
    // A passkey with an email hint too (piece 6-3: a passkey by name takes no hint).
    for (const bad of [{ method: 'apple' }, { method: 'Passkey' }, { method: 'passkey', emailHint: 'ada@example.com' }, { method: 'google', emailHint: 'ada@example.com' }, { emailHint: 'nope' }, { other: 1 }, 'email']) {
      const e = await rejection(s.client.login(bad as never));
      expect(e.code).toBe(-32602);
    }
    expect(s.open).not.toHaveBeenCalled();
  });

  it('login({method: "passkey"}) (SDK 0.8.0) sends it with hana_login, after opening the popup in the click', async () => {
    s = setup();
    await s.vault.connect();
    s.vault.handle('hana_login', () => 'manual');
    const p = s.client.login({ method: 'passkey' });
    expect(s.open).toHaveBeenCalledTimes(1);
    await flush();
    const req = s.vault.last('hana_login');
    expect(req.raw).toEqual({ v: 1, id: req.id, method: 'hana_login', params: { method: 'passkey' } });
    s.vault.reply(req.id, LOGIN_RESULT);
    await expect(p).resolves.toEqual({ stellar: STELLAR, evm: EVM });
  });

  it('login({method: "passkey"}) where the app offers none: the vault’s login_method_unavailable, as for email', async () => {
    s = setup();
    await s.vault.connect();
    s.vault.handle('hana_login', () => ({ error: { code: 'login_method_unavailable', message: 'Passkey sign-in is not available for this app' } }));
    const e = await rejection(s.client.login({ method: 'passkey' }));
    expect(e.code).toBe('login_method_unavailable');
  });

  it('opens the popup even before the handshake finishes, then sends hana_login once ready', async () => {
    s = setup();
    s.vault.handle('hana_login', () => ({ result: LOGIN_RESULT }));
    const p = s.client.login();
    expect(s.open).toHaveBeenCalledTimes(1);
    await flush();
    expect(s.vault.requests).toHaveLength(0);
    await s.vault.connect(LOGGED_OUT);
    await expect(p).resolves.toEqual({ stellar: STELLAR, evm: EVM });
  });

  it('when the vault turns out already unlocked, closes the popup and resolves without hana_login', async () => {
    s = setup();
    const p = s.client.login();
    await s.vault.connect(LOGGED_IN);
    await expect(p).resolves.toEqual({ stellar: STELLAR, evm: EVM });
    expect(s.popups[0]?.close).toHaveBeenCalled();
    expect(s.vault.seen('hana_login')).toHaveLength(0);
    expect(s.client.status).toBe('logged_in');
  });

  it('already logged in: resolves at once, with no popup', async () => {
    s = setup();
    await s.vault.connect(LOGGED_IN);
    await expect(s.client.login()).resolves.toEqual({ stellar: STELLAR, evm: EVM });
    expect(s.open).not.toHaveBeenCalled();
  });

  it('after vault_unavailable, rejects at once without opening a popup', async () => {
    s = setup();
    await vi.advanceTimersByTimeAsync(2 * (ANSWER_TIMEOUT_MS + 1)); // a frame that never loads: its deadline, then its one extension
    const e = await rejection(s.client.login());
    expect(e.code).toBe('vault_unavailable');
    expect(s.open).not.toHaveBeenCalled();
  });

  it('a login started before the handshake fails with vault_unavailable and closes its popup', async () => {
    s = setup();
    const p = s.client.login();
    p.catch(() => {});
    await vi.advanceTimersByTimeAsync(2 * (ANSWER_TIMEOUT_MS + 1)); // a frame that never loads: its deadline, then its one extension
    expect((await rejection(p)).code).toBe('vault_unavailable');
    expect(s.popups[0]?.close).toHaveBeenCalled();
    expect(s.client.status).toBe('error');
  });
});

describe('watching the popup until popup_connected', () => {
  it('popup closed before connect → coop_blocks_popup, and the vault is told to cancel', async () => {
    s = setup();
    await s.vault.connect();
    s.vault.handle('hana_login', () => 'manual');
    s.vault.handle('hana_cancelLogin', () => ({ result: null }));
    const p = s.client.login();
    p.catch(() => {});
    await flush();
    s.popups[0]!.closed = true;
    await vi.advanceTimersByTimeAsync(100);
    const e = await rejection(p);
    expect(e.code).toBe('coop_blocks_popup');
    expect(s.vault.seen('hana_cancelLogin')).toHaveLength(1);
    expect(s.client.status).toBe('logged_out');
    expect(s.client.error?.code).toBe('coop_blocks_popup');
    // The vault's own login_cancelled reply to the old hana_login changes nothing.
    s.vault.replyError(s.vault.last('hana_login').id, 'login_cancelled');
    await flush();
    expect(s.client.status).toBe('logged_out');
  });

  it('a popup that reports closed at once (opener COOP same-origin) → coop_blocks_popup', async () => {
    s = setup();
    await s.vault.connect();
    s.vault.handle('hana_login', () => 'manual');
    s.vault.handle('hana_cancelLogin', () => ({ result: null }));
    s.open.mockImplementationOnce(() => Object.assign(new (class {})(), { closed: true, close: vi.fn() }));
    const p = s.client.login();
    p.catch(() => {});
    await vi.advanceTimersByTimeAsync(100);
    expect((await rejection(p)).code).toBe('coop_blocks_popup');
  });

  it('no popup_connected within 15 s of opening → hana_cancelLogin, popup closed, login_timeout {stage: connect}', async () => {
    s = setup();
    await s.vault.connect();
    s.vault.handle('hana_login', () => 'manual');
    s.vault.handle('hana_cancelLogin', () => ({ result: null }));
    const p = s.client.login();
    p.catch(() => {});
    await vi.advanceTimersByTimeAsync(POPUP_CONNECT_TIMEOUT_MS - 1);
    expect(s.vault.seen('hana_cancelLogin')).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    const e = await rejection(p);
    expect(e.code).toBe('login_timeout');
    expect(e.data).toEqual({ stage: 'connect' });
    expect(s.popups[0]?.close).toHaveBeenCalled();
    expect(s.vault.seen('hana_cancelLogin')).toHaveLength(1);
  });

  it('after popup_connected, stops looking at popup.closed and has no 15 s limit (Google COOP may sever the handle)', async () => {
    s = setup();
    await s.vault.connect();
    s.vault.handle('hana_login', () => 'manual');
    const progress: unknown[] = [];
    s.client.on('loginProgress', (d) => progress.push(d));
    const p = s.client.login();
    await flush();
    s.vault.emit('loginProgress', { stage: 'popup_connected' });
    await flush();
    s.popups[0]!.closed = true;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(s.vault.seen('hana_cancelLogin')).toHaveLength(0);
    expect(s.popups[0]?.close).not.toHaveBeenCalled();
    s.vault.emit('loginProgress', { stage: 'chain' });
    s.vault.reply(s.vault.last('hana_login').id, LOGIN_RESULT);
    await expect(p).resolves.toEqual({ stellar: STELLAR, evm: EVM });
    expect(progress).toEqual([{ stage: 'popup_connected' }, { stage: 'chain' }]);
  });

  it("passes on the vault's errors (google_error with Google's code, the 5 min login_timeout)", async () => {
    s = setup();
    await s.vault.connect();
    s.vault.handle('hana_login', () => ({ error: { code: 'google_error', message: 'Google refused', data: { error: 'access_denied' } } }));
    const e = await rejection(s.client.login());
    expect(e.code).toBe('google_error');
    expect(e.data).toEqual({ error: 'access_denied' });
    expect(s.client.status).toBe('logged_out');
    s.vault.handle('hana_login', () => ({ error: { code: 'login_timeout', message: 'timed out', data: { stage: 'pending' } } }));
    const e2 = await rejection(s.client.login());
    expect(e2.data).toEqual({ stage: 'pending' });
  });
});

describe('blocked popups (Safari after an await, popup blockers)', () => {
  it('sends hana_login {popupBlocked: true}, shows the launcher on the vault ui event, and resolves after the launcher login', async () => {
    s = setup({ popup: 'blocked' });
    await s.vault.connect();
    s.vault.handle('hana_login', () => 'manual');
    const p = s.client.login();
    await flush();
    expect(s.vault.last('hana_login').params).toEqual({ popupBlocked: true });
    s.vault.emit('ui', { launcher: 'show', label: 'Sign in with Hana' });
    await flush();
    expect(s.frame.hidden).toBe(false);
    // No popup to watch: no 15 s limit on the SDK side (the vault's 5 min pending limit applies).
    await vi.advanceTimersByTimeAsync(60_000);
    s.vault.emit('ui', { launcher: 'hide', label: '' });
    s.vault.reply(s.vault.last('hana_login').id, LOGIN_RESULT);
    await expect(p).resolves.toEqual({ stellar: STELLAR, evm: EVM });
    expect(s.frame.hidden).toBe(true);
  });

  it('a window.open that throws counts as blocked', async () => {
    s = setup();
    await s.vault.connect();
    s.open.mockImplementationOnce(() => {
      throw new Error('blocked');
    });
    s.vault.handle('hana_login', () => 'manual');
    const p = s.client.login();
    await flush();
    expect(s.vault.last('hana_login').params).toEqual({ popupBlocked: true });
    p.catch(() => {});
  });

  it('cancelLogin while waiting on the launcher → popup_blocked, and the vault is told', async () => {
    s = setup({ popup: 'blocked' });
    await s.vault.connect();
    s.vault.handle('hana_login', () => 'manual');
    s.vault.handle('hana_cancelLogin', () => ({ result: null }));
    const p = s.client.login();
    await flush();
    s.client.cancelLogin();
    expect((await rejection(p)).code).toBe('popup_blocked');
    await flush();
    expect(s.vault.seen('hana_cancelLogin')).toHaveLength(1);
    expect(s.client.status).toBe('logged_out');
  });
});

// D959: only the user's click may open the sign-in window. A call the browser says isn't in one (a page load's silent
// reconnect asking for an address: Sodax's kit after a reload, or a site's own restore on load) is treated as a blocked
// window even where the site allows popups: no window.open, the vault's launcher, one more click.
describe('a sign-in outside a click (D959)', () => {
  const activation = (isActive: boolean | undefined) =>
    Object.defineProperty(window.navigator, 'userActivation', {
      configurable: true,
      get: () => (isActive === undefined ? undefined : { isActive, hasBeenActive: isActive }),
    });
  afterEach(() => {
    Reflect.deleteProperty(window.navigator, 'userActivation');
  });

  it('login() with no user activation opens no window: hana_login {popupBlocked: true}, then the launcher', async () => {
    activation(false);
    s = setup();
    await s.vault.connect();
    s.vault.handle('hana_login', () => 'manual');
    const p = s.client.login();
    expect(s.open).not.toHaveBeenCalled();
    await flush();
    expect(s.vault.last('hana_login').params).toEqual({ popupBlocked: true });
    s.vault.emit('ui', { launcher: 'show', label: 'Sign in with Journear Passport' });
    await flush();
    expect(s.frame.hidden).toBe(false);
    s.vault.reply(s.vault.last('hana_login').id, LOGIN_RESULT);
    await expect(p).resolves.toEqual({ stellar: STELLAR, evm: EVM });
  });

  it('hana.stellar.getAddress() and eth_requestAccounts while signed out, outside a click: no window', async () => {
    activation(false);
    s = setup({ config: { evm: { chains: [{ id: 84532, rpcUrl: 'https://rpc.example' }], defaultChainId: 84532 } } });
    await s.vault.connect();
    s.vault.handle('hana_login', () => 'manual');
    s.client.stellar.getAddress().catch(() => {});
    await flush();
    s.client.ethereum.request({ method: 'eth_requestAccounts' }).catch(() => {}); // supersedes the first
    await flush();
    expect(s.open).not.toHaveBeenCalled();
    expect(s.vault.seen('hana_login').map((r) => r.params)).toEqual([{ popupBlocked: true }, { popupBlocked: true }]);
  });

  it('linkAccount() outside a click: no window; hana_linkAccount with popupBlocked (the vault\'s launcher)', async () => {
    activation(false);
    s = setup();
    await s.vault.connect(LOGGED_IN);
    s.vault.handle('hana_linkAccount', () => 'manual');
    s.client.linkAccount({ method: 'email' }).catch(() => {});
    expect(s.open).not.toHaveBeenCalled();
    await flush();
    expect(s.vault.last('hana_linkAccount').params).toEqual({ method: 'email', popupBlocked: true });
  });

  it('linkAccount() refuses a passkey before anything opens (-32602): a passkey can never be linked as a new side (passkey-spec.md piece 6)', async () => {
    activation(true);
    s = setup();
    await s.vault.connect(LOGGED_IN);
    const e = await rejection(s.client.linkAccount({ method: 'passkey' } as never));
    expect(e.code).toBe(-32602);
    expect(s.open).not.toHaveBeenCalled();
    await flush();
    expect(s.vault.seen('hana_linkAccount')).toHaveLength(0);
  });

  it('in a click (user activation), the window opens as before', async () => {
    activation(true);
    s = setup();
    await s.vault.connect();
    s.vault.handle('hana_login', () => 'manual');
    s.client.login().catch(() => {});
    expect(s.open).toHaveBeenCalledTimes(1);
    await flush();
    expect(s.vault.last('hana_login').params).toBeUndefined();
  });

  it('a browser without navigator.userActivation: the window opens as before (the browser decides)', async () => {
    activation(undefined);
    s = setup();
    await s.vault.connect();
    s.client.login().catch(() => {});
    expect(s.open).toHaveBeenCalledTimes(1);
  });
});

describe('cancel and supersede', () => {
  it('cancelLogin with a popup → login_cancelled, popup closed', async () => {
    s = setup();
    await s.vault.connect();
    s.vault.handle('hana_login', () => 'manual');
    s.vault.handle('hana_cancelLogin', () => ({ result: null }));
    const p = s.client.login();
    await flush();
    s.client.cancelLogin();
    expect((await rejection(p)).code).toBe('login_cancelled');
    expect(s.popups[0]?.close).toHaveBeenCalled();
    await flush();
    expect(s.vault.seen('hana_cancelLogin')).toHaveLength(1);
  });

  it('a login() that replaces the first (another method): the first rejects login_cancelled, the second completes', async () => {
    s = setup();
    await s.vault.connect();
    s.vault.handle('hana_login', () => 'manual');
    const first = s.client.login();
    await flush();
    const second = s.client.login({ method: 'email' });
    expect((await rejection(first)).code).toBe('login_cancelled');
    expect(s.popups[0]?.close).toHaveBeenCalled();
    expect(s.open).toHaveBeenCalledTimes(2);
    expect(s.client.status).toBe('logging_in');
    await flush();
    const [r1, r2] = s.vault.seen('hana_login');
    // The vault answers the superseded request with login_cancelled; the second gets the result.
    s.vault.replyError(r1!.id, 'login_cancelled');
    await flush();
    expect(s.client.status).toBe('logging_in');
    s.vault.reply(r2!.id, { ...LOGIN_RESULT, addresses: { stellar: STELLAR_2, evm: EVM_2 } });
    await expect(second).resolves.toEqual({ stellar: STELLAR_2, evm: EVM_2 });
    expect(s.client.status).toBe('logged_in');
  });

  it('a login replaced before the handshake never sends its hana_login', async () => {
    s = setup();
    s.vault.handle('hana_login', () => 'manual');
    const first = s.client.login();
    const second = s.client.login({ method: 'google' });
    expect((await rejection(first)).code).toBe('login_cancelled');
    await s.vault.connect();
    expect(s.vault.seen('hana_login')).toHaveLength(1);
    second.catch(() => {});
  });

  it('the old popup_connected never stops the new attempt from watching its popup before its own hana_login', async () => {
    s = setup();
    s.vault.handle('hana_login', () => 'manual');
    s.vault.handle('hana_cancelLogin', () => ({ result: null }));
    const p = s.client.login();
    p.catch(() => {});
    // Not ready yet: a stray popup_connected before this attempt's hana_login is ignored.
    s.vault.load();
    await flush();
    s.vault.emit('loginProgress', { stage: 'popup_connected' });
    await flush();
    s.vault.emit('ready', LOGGED_OUT);
    await flush();
    s.popups[0]!.closed = true;
    await vi.advanceTimersByTimeAsync(100);
    expect((await rejection(p)).code).toBe('coop_blocks_popup');
  });
});

describe('a logout answered late', () => {
  it('does not sign out a login that finished while the logout was still being answered', async () => {
    s = setup();
    await s.vault.connect(LOGGED_IN);
    s.vault.handle('hana_logout', () => 'manual');
    s.vault.handle('hana_login', () => 'manual');
    const out = s.client.logout();
    await flush();
    const logoutReq = s.vault.last('hana_logout');
    // The vault signs out at once (its event comes before its answer)...
    s.vault.emit('accountsChanged', { addresses: null });
    await flush();
    expect(s.client.addresses).toBeNull();
    expect(s.client.status).toBe('logged_out');
    // ...but its answer is slow (it couldn't delete the saved sign-in, and waits on the servers). Meanwhile a login.
    const login = s.client.login();
    await flush();
    s.vault.emit('loginProgress', { stage: 'popup_connected' });
    s.vault.emit('accountsChanged', { addresses: { stellar: STELLAR_2, evm: EVM_2 } });
    s.vault.reply(s.vault.last('hana_login').id, { ...LOGIN_RESULT, addresses: { stellar: STELLAR_2, evm: EVM_2 } });
    await expect(login).resolves.toEqual({ stellar: STELLAR_2, evm: EVM_2 });
    s.vault.reply(logoutReq.id, null);
    await expect(out).resolves.toBeUndefined();
    await flush();
    expect(s.client.status).toBe('logged_in');
    expect(s.client.addresses).toEqual({ stellar: STELLAR_2, evm: EVM_2 });
  });

  it('a logout answered with no sign-in in between still clears everything', async () => {
    s = setup();
    await s.vault.connect(LOGGED_IN);
    s.vault.handle('hana_logout', () => 'manual');
    const seen: unknown[] = [];
    s.client.on('accountsChanged', (a) => seen.push(a));
    const out = s.client.logout();
    await flush();
    s.vault.reply(s.vault.last('hana_logout').id, null);
    await out;
    expect(s.client.status).toBe('logged_out');
    expect(s.client.addresses).toBeNull();
    expect(seen).toEqual([null]);
  });
});

// Quiet sign-in piece 1 (D1009, docs/quiet-signin-spec.md section 3): a repeat login() while a sign-in runs joins it.
// The rule, in order: (1) another method or email hint replaces; (2) an attempt still waiting on a blocked window is
// replaced; (3) loading (`chain` seen at least once) joins and nudges the vault; (4) its window open joins and is
// brought to the front; (5) its window closed and no `chain`: the vault is asked, and only its "past the window"
// joins.
// Never retried (D985): each test is about calls that overlap; one that passes on a second try has lost the race once.
describe('a repeat login() joins the running sign-in (quiet sign-in piece 1, D1009)', { retry: 0 }, () => {
  const OTHER = { ...LOGIN_RESULT, addresses: { stellar: STELLAR_2, evm: EVM_2 } };

  /** A sign-in sent to the vault (unanswered), its window connected. */
  async function running(o: Parameters<typeof setup>[0] = {}, options?: Parameters<Setup['client']['login']>[0]) {
    s = setup(o);
    await s.vault.connect();
    s.vault.handle('hana_login', () => 'manual');
    s.vault.handle('hana_cancelLogin', () => ({ result: null }));
    const first = s.client.login(options);
    first.catch(() => {});
    await flush();
    s.vault.emit('loginProgress', { stage: 'popup_connected' });
    await flush();
    // In an object: an async function that returned the promise itself would wait for it.
    return { p: first };
  }
  /** The window closed itself and the wallet is loading. */
  async function loading() {
    const r = await running();
    s.vault.emit('loginProgress', { stage: 'chain' });
    await flush();
    s.popups[0]!.closed = true;
    return r;
  }

  describe('rule 4: the sign-in window is open', () => {
    it('joins: no second window, no second hana_login, no nudge; the window is brought to the front; both calls get the same addresses', async () => {
      const first = (await running()).p;
      const focus = vi.spyOn(s.popups[0]!, 'focus');
      const statuses: string[] = [];
      s.client.on('statusChanged', (st) => statuses.push(st));
      const second = s.client.login();
      expect(second).not.toBe(first); // its own promise (and its own copy of the addresses), the same sign-in
      expect(focus).toHaveBeenCalledTimes(1);
      expect(s.open).toHaveBeenCalledTimes(1);
      await flush();
      expect(s.vault.seen('hana_login')).toHaveLength(1);
      expect(s.vault.seen('hana_signinNudge')).toHaveLength(0);
      expect(s.vault.seen('hana_cancelLogin')).toHaveLength(0);
      expect(s.popups[0]!.close).not.toHaveBeenCalled();
      expect(statuses).toEqual([]);
      s.vault.reply(s.vault.last('hana_login').id, LOGIN_RESULT);
      await expect(first).resolves.toEqual({ stellar: STELLAR, evm: EVM });
      await expect(second).resolves.toEqual({ stellar: STELLAR, evm: EVM });
      expect(s.client.status).toBe('logged_in');
    });

    it('joins before the handshake and before popup_connected too (the window is opening)', async () => {
      s = setup();
      s.vault.handle('hana_login', () => 'manual');
      const first = s.client.login();
      const second = s.client.login();
      expect(second).not.toBe(first); // its own promise (and its own copy of the addresses), the same sign-in
      expect(s.open).toHaveBeenCalledTimes(1);
      await s.vault.connect();
      expect(s.vault.seen('hana_login')).toHaveLength(1);
      const third = s.client.login();
      expect(third).not.toBe(first); // its own promise (and its own copy of the addresses), the same sign-in
      expect(s.open).toHaveBeenCalledTimes(1);
      s.vault.reply(s.vault.last('hana_login').id, LOGIN_RESULT);
      await expect(third).resolves.toEqual({ stellar: STELLAR, evm: EVM });
    });

    it('a focus() that throws (a severed handle) still joins', async () => {
      const first = (await running()).p;
      vi.spyOn(s.popups[0]!, 'focus').mockImplementation(() => {
        throw new Error('cross-origin');
      });
      s.client.login().catch(() => {});
      expect(s.open).toHaveBeenCalledTimes(1);
      await flush();
      expect(s.vault.seen('hana_login')).toHaveLength(1);
      void first;
    });
  });

  describe('rule 3: the wallet is loading (`chain` seen)', () => {
    it('joins at once and nudges the vault once per call; one window, one hana_login; the same addresses', async () => {
      const first = (await loading()).p;
      s.vault.handle('hana_signinNudge', () => ({ result: { loading: true } }));
      const second = s.client.login();
      expect(second).not.toBe(first); // its own promise (and its own copy of the addresses), the same sign-in
      expect(s.open).toHaveBeenCalledTimes(1);
      await flush();
      expect(s.vault.seen('hana_signinNudge')).toHaveLength(1);
      expect(s.vault.last('hana_signinNudge').raw).toEqual({ v: 1, id: s.vault.last('hana_signinNudge').id, method: 'hana_signinNudge' });
      expect(s.vault.seen('hana_login')).toHaveLength(1);
      expect(s.vault.seen('hana_cancelLogin')).toHaveLength(0);
      expect(s.client.status).toBe('logging_in');
      s.vault.reply(s.vault.last('hana_login').id, LOGIN_RESULT);
      await expect(second).resolves.toEqual({ stellar: STELLAR, evm: EVM });
      expect(s.vault.invalid).toEqual([]);
    });

    it('joins whatever the vault answers to the nudge: {loading: false}, an error (an older vault: 4200), or nothing at all', async () => {
      for (const answer of ['false', 'error', 'silent'] as const) {
        const first = (await loading()).p;
        if (answer === 'false') s.vault.handle('hana_signinNudge', () => ({ result: { loading: false } }));
        if (answer === 'error') s.vault.handle('hana_signinNudge', () => ({ error: { code: 4200, message: 'Unsupported method' } }));
        if (answer === 'silent') s.vault.handle('hana_signinNudge', () => 'manual');
        const second = s.client.login();
        expect(second).not.toBe(first); // its own promise (and its own copy of the addresses), the same sign-in
        await flush();
        expect(s.open).toHaveBeenCalledTimes(1);
        expect(s.vault.seen('hana_login')).toHaveLength(1);
        s.vault.reply(s.vault.last('hana_login').id, LOGIN_RESULT);
        await expect(second).resolves.toEqual({ stellar: STELLAR, evm: EVM });
        s.client.destroy();
        document.body.replaceChildren();
      }
    });

    it('each joined call gets its own copy of the addresses: changing one changes no other, nor hana.addresses', async () => {
      const first = (await loading()).p;
      const second = s.client.login();
      const third = s.client.login();
      await flush();
      s.vault.reply(s.vault.last('hana_login').id, LOGIN_RESULT);
      const [a, b, c] = await Promise.all([first, second, third]);
      expect(b).toEqual(a);
      expect(c).toEqual(a);
      expect(b).not.toBe(a);
      expect(c).not.toBe(b);
      (b as { evm: string }).evm = 'changed';
      expect(a.evm).toBe(EVM);
      expect(c.evm).toBe(EVM);
      expect(s.client.addresses).toEqual({ stellar: STELLAR, evm: EVM });
    });

    it('loading with its window still open (a link to show, the email-sharing sheet, a slow read): joined, nudged AND the window brought to the front', async () => {
      const first = (await running()).p;
      s.vault.emit('loginProgress', { stage: 'chain' });
      await flush();
      const focus = vi.spyOn(s.popups[0]!, 'focus');
      const second = s.client.login();
      expect(focus).toHaveBeenCalledTimes(1);
      expect(s.open).toHaveBeenCalledTimes(1);
      await flush();
      expect(s.vault.seen('hana_signinNudge')).toHaveLength(1);
      expect(s.vault.seen('hana_login')).toHaveLength(1);
      s.vault.reply(s.vault.last('hana_login').id, LOGIN_RESULT);
      await expect(second).resolves.toEqual(await first);
      // Once the window has closed itself there is nothing to focus: joined and nudged only.
      focus.mockClear();
    });

    it('loading, the window closed: nothing is focused', async () => {
      await loading();
      const focus = vi.spyOn(s.popups[0]!, 'focus');
      s.client.login().catch(() => {});
      expect(focus).not.toHaveBeenCalled();
    });

    it('loading is sticky: `chain`, `key_pending`, `chain` (and `chain`, `key_pending` alone) still join without asking first', async () => {
      for (const after of [['key_pending'], ['key_pending', 'chain'], ['wallet_found', 'key_pending']] as const) {
        const first = (await running()).p;
        s.vault.emit('loginProgress', { stage: 'chain' });
        for (const stage of after) s.vault.emit('loginProgress', { stage });
        await flush();
        s.popups[0]!.closed = true;
        // Answered "not past the window": a call that waited for the answer (rule 5) would replace the sign-in.
        s.vault.handle('hana_signinNudge', () => ({ result: { loading: false } }));
        const second = s.client.login();
        second.catch(() => {});
        void first;
        await flush();
        expect(s.vault.seen('hana_signinNudge')).toHaveLength(1);
        expect(s.open).toHaveBeenCalledTimes(1);
        expect(s.vault.seen('hana_login')).toHaveLength(1);
        expect(s.vault.seen('hana_cancelLogin')).toHaveLength(0);
        s.client.destroy();
        document.body.replaceChildren();
      }
    });

    it('the sign-in fails: every joined call rejects with the first’s error', async () => {
      const first = (await loading()).p;
      const second = s.client.login();
      const third = s.client.login();
      await flush();
      s.vault.replyError(s.vault.last('hana_login').id, 'wallet_check_failed', 'Sign-in stopped');
      const [e1, e2, e3] = await Promise.all([rejection(first), rejection(second), rejection(third)]);
      expect(e1.code).toBe('wallet_check_failed');
      expect(e2).toBe(e1);
      expect(e3).toBe(e1);
      expect(s.client.status).toBe('logged_out');
    });

    it('cancelLogin() still cancels: every joined call rejects login_cancelled and the vault is told once', async () => {
      const first = (await loading()).p;
      const second = s.client.login();
      s.client.cancelLogin();
      expect((await rejection(first)).code).toBe('login_cancelled');
      expect((await rejection(second)).code).toBe('login_cancelled');
      await flush();
      expect(s.vault.seen('hana_cancelLogin')).toHaveLength(1);
      expect(s.client.status).toBe('logged_out');
    });

    it('after it ended, the next login() is a new sign-in (its own window, its own hana_login)', async () => {
      const first = (await loading()).p;
      s.vault.replyError(s.vault.last('hana_login').id, 'api_unavailable');
      await rejection(first);
      const next = s.client.login();
      next.catch(() => {});
      expect(next).not.toBe(first);
      expect(s.open).toHaveBeenCalledTimes(2);
      await flush();
      expect(s.vault.seen('hana_login')).toHaveLength(2);
    });

    it('a replaced sign-in’s late `chain` (before this attempt’s own popup_connected) does not make this attempt loading', async () => {
      await running();
      // Replaced by another method; the vault's `chain` for the OLD sign-in arrives after the new hana_login was sent.
      const second = s.client.login({ method: 'email' });
      second.catch(() => {});
      await flush();
      s.vault.emit('loginProgress', { stage: 'chain' });
      await flush();
      s.vault.emit('loginProgress', { stage: 'popup_connected' });
      await flush();
      s.popups[1]!.closed = true;
      s.vault.handle('hana_signinNudge', () => ({ result: { loading: false } }));
      const third = s.client.login();
      third.catch(() => {});
      // Not joined at once (rule 3 would join whatever the answer): the vault is asked first, and its "not past the
      // window" replaces (rule 5).
      expect(s.open).toHaveBeenCalledTimes(2);
      await flush();
      expect(s.vault.seen('hana_signinNudge')).toHaveLength(1);
      expect((await rejection(second)).code).toBe('login_cancelled');
      expect(s.open).toHaveBeenCalledTimes(3);
    });
  });

  describe('rule 1: another method or email hint replaces', () => {
    it.each([
      ['no method, then email', undefined, { method: 'email' }],
      ['google, then email', { method: 'google' }, { method: 'email' }],
      ['email, then google', { method: 'email' }, { method: 'google' }],
      ['email, then email with a hint', { method: 'email' }, { method: 'email', emailHint: 'ada@example.com' }],
      ['email with a hint, then another hint', { method: 'email', emailHint: 'ada@example.com' }, { method: 'email', emailHint: 'bob@example.com' }],
      ['no method, then a hint alone', undefined, { emailHint: 'ada@example.com' }],
      ['google, then a passkey', { method: 'google' }, { method: 'passkey' }],
      ['a passkey, then email', { method: 'passkey' }, { method: 'email' }],
      ['no method, then a passkey', undefined, { method: 'passkey' }],
    ] as const)('%s: the first rejects login_cancelled; a new window and a new hana_login, even while loading', async (_name, a, b) => {
      const first = (await running({}, a)).p;
      s.vault.emit('loginProgress', { stage: 'chain' });
      await flush();
      const second = s.client.login(b);
      second.catch(() => {});
      expect((await rejection(first)).message).toBe('A newer sign-in replaced this one');
      expect(s.open).toHaveBeenCalledTimes(2);
      await flush();
      expect(s.vault.seen('hana_login')).toHaveLength(2);
      expect(s.vault.last('hana_login').params).toEqual(b);
      expect(s.vault.seen('hana_signinNudge')).toHaveLength(0);
    });

    it.each([
      ['the same method', { method: 'google' }, { method: 'google' }],
      ['a passkey twice', { method: 'passkey' }, { method: 'passkey' }],
      ['the same method and hint', { method: 'email', emailHint: 'ada@example.com' }, { method: 'email', emailHint: 'ada@example.com' }],
      ['no options after a method', { method: 'email' }, undefined],
      ['no options after no options', undefined, undefined],
    ] as const)('%s joins', async (_name, a, b) => {
      const first = (await running({}, a)).p;
      const second = s.client.login(b);
      expect(s.open).toHaveBeenCalledTimes(1);
      await flush();
      expect(s.vault.seen('hana_login')).toHaveLength(1);
      s.vault.reply(s.vault.last('hana_login').id, LOGIN_RESULT);
      await expect(second).resolves.toEqual(await first);
    });

    it('bad options are refused before anything is joined or replaced', async () => {
      const first = (await running()).p;
      expect((await rejection(s.client.login({ method: 'apple' } as never))).code).toBe(-32602);
      expect(s.open).toHaveBeenCalledTimes(1);
      s.client.login().catch(() => {});
      await flush();
      expect(s.open).toHaveBeenCalledTimes(1);
      expect(s.vault.seen('hana_login')).toHaveLength(1);
      void first;
    });
  });

  describe('rule 2: the running attempt waits on a blocked window', () => {
    function activation(isActive: boolean | undefined): void {
      Object.defineProperty(window.navigator, 'userActivation', { configurable: true, value: isActive === undefined ? undefined : { isActive } });
    }
    afterEach(() => activation(undefined));

    it('a repeat login() in a click replaces it and opens the window the first could not', async () => {
      activation(false);
      s = setup();
      await s.vault.connect();
      s.vault.handle('hana_login', () => 'manual');
      const first = s.client.login();
      await flush();
      expect(s.open).not.toHaveBeenCalled();
      expect(s.vault.last('hana_login').params).toEqual({ popupBlocked: true });
      activation(true);
      const second = s.client.login();
      second.catch(() => {});
      expect(second).not.toBe(first);
      expect(s.open).toHaveBeenCalledTimes(1);
      expect((await rejection(first)).code).toBe('login_cancelled');
      await flush();
      expect(s.vault.seen('hana_login')).toHaveLength(2);
      expect(s.vault.last('hana_login').params).toBeUndefined();
      expect(s.vault.seen('hana_signinNudge')).toHaveLength(0);
    });

    it('once that sign-in is loading (its window was opened from the card), a repeat login() joins it', async () => {
      activation(false);
      s = setup();
      await s.vault.connect();
      s.vault.handle('hana_login', () => 'manual');
      const first = s.client.login();
      first.catch(() => {});
      await flush();
      s.vault.emit('loginProgress', { stage: 'popup_connected' });
      s.vault.emit('loginProgress', { stage: 'chain' });
      await flush();
      activation(true);
      s.client.login().catch(() => {});
      expect(s.open).not.toHaveBeenCalled();
      await flush();
      expect(s.vault.seen('hana_login')).toHaveLength(1);
      expect(s.vault.seen('hana_signinNudge')).toHaveLength(1);
    });
  });

  describe('rule 5: the window is closed and no `chain` was seen: the vault is asked before anything is replaced', () => {
    async function closedNoChain() {
      const r = await running();
      s.popups[0]!.closed = true;
      return r;
    }

    it('the vault says it is past the window: joined; no second window, no second hana_login', async () => {
      const first = (await closedNoChain()).p;
      s.vault.handle('hana_signinNudge', () => ({ result: { loading: true } }));
      const second = s.client.login();
      // Nothing is opened or cancelled while the answer is awaited.
      expect(s.open).toHaveBeenCalledTimes(1);
      await flush();
      expect(s.vault.seen('hana_signinNudge')).toHaveLength(1);
      expect(s.open).toHaveBeenCalledTimes(1);
      expect(s.vault.seen('hana_login')).toHaveLength(1);
      expect(s.vault.seen('hana_cancelLogin')).toHaveLength(0);
      // The `chain` step then reaches the page; the wallet arrives.
      s.vault.emit('loginProgress', { stage: 'chain' });
      s.vault.reply(s.vault.last('hana_login').id, LOGIN_RESULT);
      await expect(first).resolves.toEqual({ stellar: STELLAR, evm: EVM });
      await expect(second).resolves.toEqual({ stellar: STELLAR, evm: EVM });
    });

    it('the vault says it is not (the user closed the window): replaced, as before; the first rejects login_cancelled', async () => {
      const first = (await closedNoChain()).p;
      s.vault.handle('hana_signinNudge', () => ({ result: { loading: false } }));
      const second = s.client.login();
      await flush();
      expect((await rejection(first)).message).toBe('A newer sign-in replaced this one');
      expect(s.open).toHaveBeenCalledTimes(2);
      await flush();
      expect(s.vault.seen('hana_login')).toHaveLength(2);
      s.vault.reply(s.vault.last('hana_login').id, OTHER);
      await expect(second).resolves.toEqual({ stellar: STELLAR_2, evm: EVM_2 });
    });

    it('the nudge is refused (an older vault answers 4200): replaced', async () => {
      const first = (await closedNoChain()).p;
      s.vault.handle('hana_signinNudge', () => ({ error: { code: 4200, message: 'Unsupported method' } }));
      const second = s.client.login();
      second.catch(() => {});
      await flush();
      expect((await rejection(first)).code).toBe('login_cancelled');
      expect(s.open).toHaveBeenCalledTimes(2);
    });

    it('the running sign-in ends first (the vault’s cancel for the closed window arrives before its answer): a new sign-in starts', async () => {
      const first = (await closedNoChain()).p;
      s.vault.handle('hana_signinNudge', () => 'manual');
      const second = s.client.login();
      await flush();
      expect(s.open).toHaveBeenCalledTimes(1);
      s.vault.replyError(s.vault.last('hana_login').id, 'login_cancelled', 'The sign-in window was closed', { reason: 'popup_closed' });
      expect((await rejection(first)).data).toEqual({ reason: 'popup_closed' });
      await flush();
      expect(s.open).toHaveBeenCalledTimes(2);
      expect(s.vault.seen('hana_login')).toHaveLength(2);
      s.vault.reply(s.vault.last('hana_login').id, OTHER);
      await expect(second).resolves.toEqual({ stellar: STELLAR_2, evm: EVM_2 });
      // The late answer to the nudge changes nothing.
      s.vault.reply(s.vault.last('hana_signinNudge').id, { loading: true });
      await flush();
      expect(s.open).toHaveBeenCalledTimes(2);
    });

    it('the running sign-in succeeds first: the repeat call gets its addresses and opens nothing', async () => {
      const first = (await closedNoChain()).p;
      s.vault.handle('hana_signinNudge', () => 'manual');
      const second = s.client.login();
      await flush();
      s.vault.reply(s.vault.last('hana_login').id, LOGIN_RESULT);
      await expect(first).resolves.toEqual({ stellar: STELLAR, evm: EVM });
      await expect(second).resolves.toEqual({ stellar: STELLAR, evm: EVM });
      expect(s.open).toHaveBeenCalledTimes(1);
    });

    it('two repeat calls, both answered "not past the window": ONE replacement; the second joins it', async () => {
      const first = (await closedNoChain()).p;
      s.vault.handle('hana_signinNudge', () => ({ result: { loading: false } }));
      const second = s.client.login();
      const third = s.client.login();
      await flush();
      expect((await rejection(first)).code).toBe('login_cancelled');
      await flush();
      expect(s.open).toHaveBeenCalledTimes(2);
      expect(s.vault.seen('hana_login')).toHaveLength(2);
      s.vault.reply(s.vault.last('hana_login').id, OTHER);
      await expect(second).resolves.toEqual({ stellar: STELLAR_2, evm: EVM_2 });
      await expect(third).resolves.toEqual({ stellar: STELLAR_2, evm: EVM_2 });
    });

    it('the client is destroyed while the vault is asked: the repeat call rejects 4900 and opens nothing', async () => {
      await closedNoChain();
      s.vault.handle('hana_signinNudge', () => 'manual');
      const second = s.client.login();
      await flush();
      s.client.destroy();
      expect((await rejection(second)).code).toBe(4900);
      expect(s.open).toHaveBeenCalledTimes(1);
    });
  });

  describe('the adapters go through the same login()', () => {
    const EVM_CONFIG = { config: { evm: { chains: [{ id: 84532, rpcUrl: 'https://rpc.example' }], defaultChainId: 84532 } } };

    it('eth_requestAccounts and hana.stellar.getAddress() during a sign-in join it: one window, one hana_login, each its own shape', async () => {
      const first = (await running(EVM_CONFIG)).p;
      const accounts = s.client.ethereum.request({ method: 'eth_requestAccounts' });
      const address = s.client.stellar.getAddress();
      const again = s.client.ethereum.request({ method: 'eth_requestAccounts' });
      await flush();
      expect(s.open).toHaveBeenCalledTimes(1);
      expect(s.vault.seen('hana_login')).toHaveLength(1);
      s.vault.reply(s.vault.last('hana_login').id, LOGIN_RESULT);
      await expect(first).resolves.toEqual({ stellar: STELLAR, evm: EVM });
      await expect(accounts).resolves.toEqual([EVM]);
      await expect(again).resolves.toEqual([EVM]);
      await expect(address).resolves.toEqual({ address: STELLAR });
    });

    it('while the wallet loads: they join and nudge; a failure reaches each in its own error shape', async () => {
      const again = (await running(EVM_CONFIG)).p;
      s.vault.emit('loginProgress', { stage: 'chain' });
      await flush();
      s.popups[0]!.closed = true;
      const accounts = s.client.ethereum.request({ method: 'eth_requestAccounts' });
      const address = s.client.stellar.getAddress();
      await flush();
      expect(s.open).toHaveBeenCalledTimes(1);
      expect(s.vault.seen('hana_signinNudge')).toHaveLength(2);
      s.vault.replyError(s.vault.last('hana_login').id, 'api_unavailable');
      expect((await rejection(again)).code).toBe('api_unavailable');
      await expect(accounts).rejects.toMatchObject({ data: { code: 'api_unavailable' } });
      await expect(address).rejects.toMatchObject({ code: 'api_unavailable' });
    });
  });
});
