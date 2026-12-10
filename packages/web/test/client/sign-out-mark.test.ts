// @vitest-environment happy-dom
// The page-side sign-out mark (D1020): written synchronously at logout, replayed to the vault by the next client of
// the same app on this origin before anything else, and never the end of a sign-in newer than it.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SIGN_OUT_MARK_PREFIX } from '../../src/client/sign-out-mark.ts';
import { ANSWER_TIMEOUT_MS } from '../../src/client/vault-connection.ts';
import { EVM, EVM_2, FakeVault, LOGGED_IN, LOGGED_OUT, ORIGINS, PK, STELLAR, STELLAR_2, type Setup, flush, setup } from './harness.ts';

const KEY = `${SIGN_OUT_MARK_PREFIX}${ORIGINS.vaultOrigin}|${PK}`;
const OTHER_PK = 'pk_test_1111111111111111111111';
const LOGIN_RESULT = { addresses: { stellar: STELLAR_2, evm: EVM_2 }, expiresAtMs: 1_900_000_000_000, persistence: 'session' as const };
const SEPOLIA = { chains: [{ id: 11155111, rpcUrl: 'https://rpc.test/sepolia' }], defaultChainId: 11155111 };

const open: Setup[] = [];
/** A client and its scripted vault; an earlier client still alive on the page keeps its own. */
function client(o: Parameters<typeof setup>[0] = {}): Setup {
  const first = document.querySelector('iframe[name^="hana-vault-"]');
  const desc = first ? Object.getOwnPropertyDescriptor(first, 'contentWindow') : undefined;
  const made = setup(o);
  // setup() scripts the page's first frame: put back the vault already scripted there, and script this client's own.
  if (first && desc) Object.defineProperty(first, 'contentWindow', desc);
  const frame = [...document.querySelectorAll<HTMLIFrameElement>('iframe[name^="hana-vault-"]')].pop()!;
  const s = frame === made.frame ? made : { ...made, frame, vault: new FakeVault(frame) };
  open.push(s);
  return s;
}
afterEach(() => {
  for (const s of open.splice(0)) s.client.destroy();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

const mark = (): string | null => localStorage.getItem(KEY);
const marks = (): string[] => Object.keys(localStorage).filter((k) => k.startsWith(SIGN_OUT_MARK_PREFIX));

/** A page that asked for a sign-out and went away before the vault answered (or ran) it: its mark is left. */
async function pageGoneMidSignOut(): Promise<string> {
  const s = client();
  await s.vault.connect(LOGGED_IN);
  s.vault.handle('hana_logout', () => 'manual');
  void s.client.logout().catch(() => undefined);
  await flush();
  s.client.destroy();
  const left = mark();
  expect(left).not.toBeNull();
  return left!;
}

describe('logout marks the sign-out in the page, synchronously', () => {
  it('the mark is there when logout() returns, before anything reached the vault; it names the vault origin and the app key, holds a random token, and goes when the vault answers', async () => {
    const s = client();
    await s.vault.connect(LOGGED_IN);
    s.vault.handle('hana_logout', () => 'manual');
    const out = s.client.logout();
    // Synchronously: nothing awaited, nothing sent yet.
    expect(marks()).toEqual([`hana.signed-out.https://vault.hana.test|${PK}`]);
    expect(mark()).toMatch(/^[0-9a-f]{32}$/u);
    expect(s.vault.seen('hana_logout')).toHaveLength(0);
    await flush();
    expect(s.vault.seen('hana_logout')).toHaveLength(1);
    expect(mark()).not.toBeNull();
    s.vault.emit('accountsChanged', { addresses: null });
    s.vault.reply(s.vault.last('hana_logout').id, null);
    await out;
    expect(marks()).toEqual([]);
    expect(s.client.status).toBe('logged_out');
  });

  it("wagmi's disconnect (wallet_revokePermissions) and a second token: each sign-out writes its own", async () => {
    const s = client({ config: { evm: SEPOLIA } });
    await s.vault.connect(LOGGED_IN);
    s.vault.handle('hana_logout', () => 'manual');
    const off = s.client.ethereum.request({ method: 'wallet_revokePermissions', params: [{ eth_accounts: {} }] });
    const first = mark();
    expect(first).toMatch(/^[0-9a-f]{32}$/u);
    await flush();
    s.vault.reply(s.vault.last('hana_logout').id, null);
    await expect(off).resolves.toBeNull();
    expect(mark()).toBeNull();
    s.vault.handle('hana_logout', () => ({ result: null }));
    const again = s.client.logout();
    expect(mark()).not.toBe(first);
    await again;
    expect(mark()).toBeNull();
  });

  it("the vault's answer to an older sign-out leaves a newer sign-out's mark", async () => {
    const s = client();
    await s.vault.connect(LOGGED_IN);
    s.vault.handle('hana_logout', () => 'manual');
    const out = s.client.logout();
    await flush();
    // Another tab of the app signed out after this one and went away.
    localStorage.setItem(KEY, 'f'.repeat(32));
    s.vault.reply(s.vault.last('hana_logout').id, null);
    await out;
    expect(mark()).toBe('f'.repeat(32));
  });

  it('a vault that answers the sign-out with an error leaves the mark for the next client', async () => {
    const s = client();
    await s.vault.connect(LOGGED_IN);
    s.vault.handle('hana_logout', () => ({ error: { code: 'storage_unavailable', message: 'kept', data: { reason: 'logout_incomplete' } } }));
    await expect(s.client.logout()).rejects.toMatchObject({ code: 'storage_unavailable' });
    expect(mark()).not.toBeNull();
  });

  it('a destroyed client marks nothing (it sends nothing)', async () => {
    const s = client();
    await s.vault.connect(LOGGED_IN);
    s.client.destroy();
    await expect(s.client.logout()).rejects.toMatchObject({ code: 4900 });
    expect(marks()).toEqual([]);
  });
});

describe('the next client finishes a sign-out the page did not see finished', () => {
  it('the sign-out is the first thing the vault hears, at `connected` and before `ready`; the sign-in the vault restores is never shown; the mark goes with the answer', { retry: 0 }, async () => {
    await pageGoneMidSignOut();
    const s = client({ config: { evm: SEPOLIA } });
    const seen: unknown[] = [];
    const statuses: string[] = [];
    s.client.on('accountsChanged', (a) => seen.push(a));
    s.client.on('statusChanged', (x) => statuses.push(x));
    const provider: unknown[] = [];
    s.client.ethereum.on('accountsChanged', (a) => provider.push(a));
    // A request the page makes at once (wagmi's reconnect) goes after the sign-out.
    s.vault.handle('eth_accounts', () => ({ result: [] }));
    const accounts = s.client.ethereum.request({ method: 'eth_accounts' });
    s.vault.load();
    await flush();
    expect(s.vault.requests).toHaveLength(0);
    s.vault.emit('connected');
    await flush();
    // Sent while the vault is still starting.
    expect(s.vault.requests.map((r) => r.method)).toEqual(['hana_logout']);
    expect(s.client.status).toBe('unlocking');
    // The vault's start-up unlock restored the session: it says so, then runs the sign-out.
    s.vault.emit('ready', LOGGED_IN);
    await flush();
    expect(s.client.status).toBe('logged_out');
    expect(s.client.addresses).toBeNull();
    expect(mark()).not.toBeNull();
    s.vault.emit('accountsChanged', { addresses: null });
    s.vault.reply(s.vault.last('hana_logout').id, null);
    await flush();
    await expect(accounts).resolves.toEqual([]);
    expect(s.client.status).toBe('logged_out');
    expect(s.client.addresses).toBeNull();
    expect(s.client.expiresAtMs).toBeNull();
    // No address was ever shown, to the page or to a wallet library.
    expect(seen).toEqual([]);
    expect(provider).toEqual([]);
    expect(statuses).toEqual(['logged_out']);
    expect(s.vault.requests[0]!.method).toBe('hana_logout');
    expect(s.vault.seen('hana_logout')).toHaveLength(1);
    expect(marks()).toEqual([]);
    // And the client after that starts as any other.
    const next = client();
    await next.vault.connect(LOGGED_OUT);
    expect(next.vault.seen('hana_logout')).toHaveLength(0);
  });

  it('a vault that never says `connected` (an older one) hears it right after `ready`, still first', async () => {
    await pageGoneMidSignOut();
    const s = client();
    s.vault.handle('hana_logout', () => ({ result: null }));
    // A request the page made at once is behind it.
    s.vault.handle('hana_account', () => ({ error: { code: 4100, message: 'Not logged in' } }));
    const account = s.client.account().catch(() => undefined);
    await s.vault.connect(LOGGED_IN);
    await flush();
    await account;
    expect(s.vault.requests.map((r) => r.method)).toEqual(['hana_logout', 'hana_account']);
    expect(s.vault.requests[0]!.method).toBe('hana_logout');
    expect(s.client.status).toBe('logged_out');
    expect(s.client.addresses).toBeNull();
    expect(marks()).toEqual([]);
  });

  it('no loop: one sign-out per client; while the vault refuses, the mark stays and each new client asks once; once answered, never again', async () => {
    await pageGoneMidSignOut();
    for (let i = 0; i < 2; i++) {
      const s = client();
      s.vault.handle('hana_logout', () => ({ error: { code: 'storage_unavailable', message: 'kept', data: { reason: 'logout_incomplete' } } }));
      await s.vault.connect(LOGGED_IN);
      await flush();
      expect(s.vault.seen('hana_logout')).toHaveLength(1);
      expect(s.client.status).toBe('logged_out');
      expect(mark()).not.toBeNull();
      await flush();
      expect(s.vault.seen('hana_logout')).toHaveLength(1);
      s.client.destroy();
    }
    const ok = client();
    ok.vault.handle('hana_logout', () => ({ result: null }));
    await ok.vault.connect(LOGGED_OUT);
    await flush();
    expect(ok.vault.seen('hana_logout')).toHaveLength(1);
    expect(marks()).toEqual([]);
    ok.client.destroy();
    const after = client();
    await after.vault.connect(LOGGED_IN);
    await flush();
    expect(after.vault.seen('hana_logout')).toHaveLength(0);
    expect(after.client.status).toBe('logged_in');
  });

  it('a vault that never answers the hello: the sign-out ends with the handshake, quietly, and the mark stays', async () => {
    await pageGoneMidSignOut();
    vi.useFakeTimers();
    const s = client();
    const ready = s.client.ready.catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(ANSWER_TIMEOUT_MS * 4);
    expect(await ready).toMatchObject({ code: 'vault_unavailable' });
    expect(s.client.status).toBe('error');
    expect(mark()).not.toBeNull();
  });

  it('two clients on the page (two createHana calls): both ask once, and both end signed out', async () => {
    await pageGoneMidSignOut();
    const a = client();
    const b = client();
    a.vault.handle('hana_logout', () => ({ result: null }));
    b.vault.handle('hana_logout', () => ({ result: null }));
    await a.vault.connect(LOGGED_IN);
    await b.vault.connect(LOGGED_IN);
    await flush();
    expect(a.vault.seen('hana_logout')).toHaveLength(1);
    expect(b.vault.seen('hana_logout')).toHaveLength(1);
    expect([a.client.status, b.client.status]).toEqual(['logged_out', 'logged_out']);
    expect(marks()).toEqual([]);
  });
});

describe('a sign-out asked for while the vault is starting', () => {
  it('logout() before `ready`: marked at once, sent at `connected`, and the sign-in the vault then restores is not shown', { retry: 0 }, async () => {
    const s = client();
    const seen: unknown[] = [];
    s.client.on('accountsChanged', (a) => seen.push(a));
    s.vault.load();
    await flush();
    s.vault.emit('connected');
    await flush();
    expect(s.client.status).toBe('unlocking');
    s.vault.handle('hana_logout', () => 'manual');
    const out = s.client.logout();
    expect(mark()).toMatch(/^[0-9a-f]{32}$/u);
    await flush();
    // Before `ready`: the vault, still starting, has it (and marks it on its own side, D1019).
    expect(s.vault.requests.map((r) => r.method)).toEqual(['hana_logout']);
    s.vault.emit('ready', LOGGED_IN);
    await flush();
    expect(s.client.status).toBe('logged_out');
    expect(s.client.addresses).toBeNull();
    s.vault.emit('accountsChanged', { addresses: null });
    s.vault.reply(s.vault.last('hana_logout').id, null);
    await expect(out).resolves.toBeUndefined();
    expect(seen).toEqual([]);
    expect(marks()).toEqual([]);
  });

  it('logout() before the frame has even loaded waits for `connected`, with the mark already standing', async () => {
    const s = client();
    s.vault.handle('hana_logout', () => ({ result: null }));
    const out = s.client.logout();
    expect(mark()).not.toBeNull();
    await flush();
    expect(s.vault.requests).toHaveLength(0);
    s.vault.load();
    await flush();
    s.vault.emit('connected');
    await flush();
    expect(s.vault.seen('hana_logout')).toHaveLength(1);
    s.vault.emit('ready', LOGGED_IN);
    await out;
    expect(s.client.status).toBe('logged_out');
    expect(marks()).toEqual([]);
  });
});

describe('a mark never ends a sign-in newer than it', () => {
  it('sign out, then sign in again at once: the sign-in stays, here and for the next client', async () => {
    const s = client();
    await s.vault.connect(LOGGED_IN);
    s.vault.handle('hana_logout', () => 'manual');
    s.vault.handle('hana_login', () => 'manual');
    const out = s.client.logout();
    await flush();
    s.vault.emit('accountsChanged', { addresses: null });
    await flush();
    const login = s.client.login();
    await flush();
    s.vault.emit('loginProgress', { stage: 'popup_connected' });
    s.vault.emit('accountsChanged', { addresses: LOGIN_RESULT.addresses });
    s.vault.reply(s.vault.last('hana_login').id, LOGIN_RESULT);
    await login;
    // The sign-in finished with the sign-out still unanswered: its mark is gone already.
    expect(marks()).toEqual([]);
    s.vault.reply(s.vault.last('hana_logout').id, null);
    await out;
    expect(s.client.status).toBe('logged_in');
    expect(marks()).toEqual([]);
    const next = client();
    await next.vault.connect({ ...LOGGED_IN, addresses: LOGIN_RESULT.addresses });
    await flush();
    expect(next.vault.seen('hana_logout')).toHaveLength(0);
    expect(next.client.status).toBe('logged_in');
  });

  it('two tabs: one signed out and went away; a sign-in finished in the other (its own login(), or one the vault reports) removes the mark', async () => {
    for (const how of ['login', 'reported'] as const) {
      localStorage.clear();
      const other = client();
      await other.vault.connect(LOGGED_IN);
      // The first tab's page, gone mid sign-out (the other tab's vault heard the broadcast).
      localStorage.setItem(KEY, 'a'.repeat(32));
      other.vault.emit('accountsChanged', { addresses: null });
      await flush();
      expect(mark()).not.toBeNull();
      if (how === 'login') {
        other.vault.handle('hana_login', () => 'manual');
        const login = other.client.login();
        await flush();
        other.vault.emit('loginProgress', { stage: 'popup_connected' });
        other.vault.emit('accountsChanged', { addresses: LOGIN_RESULT.addresses });
        other.vault.reply(other.vault.last('hana_login').id, LOGIN_RESULT);
        await login;
      } else {
        other.vault.emit('accountsChanged', { addresses: LOGIN_RESULT.addresses });
        await flush();
      }
      expect(marks()).toEqual([]);
      const next = client();
      await next.vault.connect({ ...LOGGED_IN, addresses: LOGIN_RESULT.addresses });
      await flush();
      expect(next.vault.seen('hana_logout')).toHaveLength(0);
      expect(next.client.status).toBe('logged_in');
      expect(next.client.addresses).toEqual(LOGIN_RESULT.addresses);
      other.client.destroy();
      next.client.destroy();
    }
  });

  it("another tab's unfinished sign-out is not forgotten when this tab's vault reports the session it already shows; it is when the addresses are new", async () => {
    const s = client();
    await s.vault.connect(LOGGED_IN);
    // Another tab of the app signed out and went away before its vault frame ran it: this tab is still on the session.
    localStorage.setItem(KEY, 'c'.repeat(32));
    s.vault.emit('accountsChanged', { addresses: LOGGED_IN.addresses });
    await flush();
    expect(mark()).toBe('c'.repeat(32));
    // The next load of the app still finishes that sign-out.
    const next = client();
    next.vault.handle('hana_logout', () => ({ result: null }));
    await next.vault.connect(LOGGED_IN);
    await flush();
    expect(next.vault.seen('hana_logout')).toHaveLength(1);
    expect(next.client.status).toBe('logged_out');
    expect(marks()).toEqual([]);
    // Another wallet's addresses are a sign-in made since: newer than a mark.
    localStorage.setItem(KEY, 'd'.repeat(32));
    s.vault.emit('accountsChanged', { addresses: LOGIN_RESULT.addresses });
    await flush();
    expect(marks()).toEqual([]);
  });

  it("another app on this origin (another app key), and another vault origin, are not signed out by this app's mark", async () => {
    await pageGoneMidSignOut();
    const otherApp = client({ config: { publishableKey: OTHER_PK } });
    await otherApp.vault.connect(LOGGED_IN);
    await flush();
    expect(otherApp.vault.seen('hana_logout')).toHaveLength(0);
    expect(otherApp.client.status).toBe('logged_in');
    // Its own sign-out is its own mark, and leaves the first app's.
    otherApp.vault.handle('hana_logout', () => ({ result: null }));
    await otherApp.client.logout();
    expect(marks()).toEqual([KEY]);
    localStorage.clear();
    localStorage.setItem(`${SIGN_OUT_MARK_PREFIX}https://vault.other.test|${PK}`, 'b'.repeat(32));
    const s = client();
    await s.vault.connect(LOGGED_IN);
    await flush();
    expect(s.vault.seen('hana_logout')).toHaveLength(0);
    expect(s.client.status).toBe('logged_in');
  });

  it('a mark another person left on a shared browser ends only what was stored then: the next person signs in after it, and stays', async () => {
    await pageGoneMidSignOut();
    const s = client();
    s.vault.handle('hana_logout', () => 'manual');
    s.vault.handle('hana_login', () => 'manual');
    s.vault.load();
    await flush();
    s.vault.emit('connected');
    await flush();
    s.vault.emit('ready', LOGGED_OUT);
    await flush();
    // They press "Sign in" before the vault has answered the replayed sign-out: it is behind it on the port.
    const login = s.client.login();
    await flush();
    expect(s.vault.requests.map((r) => r.method)).toEqual(['hana_logout', 'hana_login']);
    s.vault.reply(s.vault.last('hana_logout').id, null);
    await flush();
    s.vault.emit('loginProgress', { stage: 'popup_connected' });
    s.vault.emit('accountsChanged', { addresses: LOGIN_RESULT.addresses });
    s.vault.reply(s.vault.last('hana_login').id, LOGIN_RESULT);
    await expect(login).resolves.toEqual(LOGIN_RESULT.addresses);
    expect(s.client.status).toBe('logged_in');
    expect(marks()).toEqual([]);
  });
});

describe('a browser that refuses localStorage (a private mode, a sandboxed page)', () => {
  it.each(['throws on access', 'throws on every call', 'is missing'] as const)('localStorage %s: start, sign-out and the next start work as before, with no mark and no error', async (how) => {
    const real = Object.getOwnPropertyDescriptor(window, 'localStorage');
    const refuse = (): never => {
      throw new DOMException('refused', 'SecurityError');
    };
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      get: how === 'throws on access' ? refuse : () => (how === 'is missing' ? undefined : { getItem: refuse, setItem: refuse, removeItem: refuse }),
    });
    try {
      const s = client();
      await s.vault.connect(LOGGED_IN);
      expect(s.client.status).toBe('logged_in');
      s.vault.handle('hana_logout', () => ({ result: null }));
      await expect(s.client.logout()).resolves.toBeUndefined();
      expect(s.vault.seen('hana_logout')).toHaveLength(1);
      expect(s.client.status).toBe('logged_out');
      s.client.destroy();
      const next = client();
      await next.vault.connect(LOGGED_IN);
      await flush();
      expect(next.vault.seen('hana_logout')).toHaveLength(0);
      expect(next.client.status).toBe('logged_in');
    } finally {
      if (real) Object.defineProperty(window, 'localStorage', real);
      else delete (window as unknown as { localStorage?: unknown }).localStorage;
    }
  });
});

describe('what a script can do with the mark', () => {
  it('a mark planted by a script on the page (any value) only signs the user out, once: it carries nothing to the vault', async () => {
    localStorage.setItem(KEY, '<img src=x onerror=alert(1)>{"addresses":{"evm":"0x00"}}');
    const s = client();
    s.vault.handle('hana_logout', () => ({ result: null }));
    await s.vault.connect(LOGGED_IN);
    await flush();
    expect(s.vault.requests.map((r) => r.raw)).toEqual([{ v: 1, id: '1', method: 'hana_logout' }]);
    expect(s.client.status).toBe('logged_out');
    expect(s.client.addresses).toBeNull();
    expect(marks()).toEqual([]);
    expect(STELLAR).not.toBe(STELLAR_2);
    expect(EVM).not.toBe(EVM_2);
  });
});
