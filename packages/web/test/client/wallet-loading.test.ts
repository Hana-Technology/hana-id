// @vitest-environment happy-dom
// Quiet sign-in piece 4 (D1009, docs/quiet-signin-spec.md section 6): `hana.walletLoading` and its event,
// `hana.walletReady()`, and the visually hidden status element the SDK adds to the partner's page ("Signing in…",
// then "Signed in."; `announce: false` turns it off).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ANNOUNCE_CLEAR_MS, ANNOUNCE_TEXT } from '../../src/client/client.ts';
import type { HanaError } from '../../src/client/errors.ts';
import { HanaIdModule } from '../../src/stellar-wallets-kit.ts';
import { EVM, EVM_2, LOGGED_IN, STELLAR, STELLAR_2, type Setup, type SetupOptions, flush, setup } from './harness.ts';

const LOGIN_RESULT = { addresses: { stellar: STELLAR, evm: EVM }, expiresAtMs: 1_900_000_000_000, persistence: 'session' as const };

let s: Setup;
let changes: boolean[];
/** The client's timers, run by hand (the status element's clearing). */
let timers: Map<number, { fn: () => void; ms: number }>;
let nextTimer = 0;
/** Runs the pending clear of the status element, as its time passing does; false: none was pending. */
function clearTimePasses(): boolean {
  const due = [...timers.entries()].filter(([, t]) => t.ms === ANNOUNCE_CLEAR_MS);
  for (const [id, t] of due) {
    timers.delete(id);
    t.fn();
  }
  return due.length > 0;
}
afterEach(() => {
  s?.client.destroy();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

const statusElements = () => [...document.querySelectorAll<HTMLElement>('[data-hana-status]')];
const said = () => statusElements()[0]?.textContent ?? null;

async function rejection(p: Promise<unknown>): Promise<HanaError> {
  const e = await p.then(
    () => null,
    (x: unknown) => x,
  );
  if (e === null) throw new Error('expected a rejection');
  return e as HanaError;
}

async function make(o: SetupOptions = {}, status: Parameters<Setup['vault']['connect']>[0] = undefined as never): Promise<void> {
  timers = new Map();
  s = setup({
    timers: {
      setTimeout: (fn: () => void, ms: number) => {
        timers.set(++nextTimer, { fn, ms });
        return nextTimer;
      },
      clearTimeout: (h: unknown) => void timers.delete(h as number),
    },
    ...o,
  });
  changes = [];
  s.client.on('walletLoadingChanged', (v) => changes.push(v));
  s.vault.handle('hana_login', () => 'manual');
  s.vault.handle('hana_cancelLogin', () => ({ result: null }));
  s.vault.handle('hana_logout', () => ({ result: null }));
  s.vault.handle('hana_signinNudge', () => ({ result: { loading: true } }));
  await (status ? s.vault.connect(status) : s.vault.connect());
}

/** A sign-in whose window is connected (the person is in it). */
/** In an object: an async function that returned the promise itself would wait for it. */
async function inWindow(o: SetupOptions = {}): Promise<{ login: Promise<unknown> }> {
  await make(o);
  const login = s.client.login();
  login.catch(() => {});
  await flush();
  s.vault.emit('loginProgress', { stage: 'popup_connected' });
  await flush();
  return { login };
}
async function chain(): Promise<void> {
  s.vault.emit('loginProgress', { stage: 'chain' });
  await flush();
}
async function succeed(addresses = LOGIN_RESULT.addresses): Promise<void> {
  s.vault.emit('loginProgress', { stage: 'done' });
  s.vault.emit('accountsChanged', { addresses });
  s.vault.reply(s.vault.last('hana_login').id, { ...LOGIN_RESULT, addresses });
  await flush();
}

describe('hana.walletLoading (quiet sign-in piece 4, D1009)', { retry: 0 }, () => {
  it('is false at the start, while signed out, and while the person is still in the sign-in window', async () => {
    await make();
    expect(s.client.walletLoading).toBe(false);
    const login = s.client.login();
    login.catch(() => {});
    await flush();
    expect(s.client.walletLoading).toBe(false);
    s.vault.emit('loginProgress', { stage: 'popup_connected' });
    s.vault.emit('loginProgress', { stage: 'google' });
    s.vault.emit('loginProgress', { stage: 'token' });
    await flush();
    expect(s.client.walletLoading).toBe(false);
    expect(changes).toEqual([]);
    expect(s.client.status).toBe('logging_in');
  });

  it('success: true from `chain` (once, whatever stages follow), false when the sign-in ends, and by then the wallet is there', async () => {
    const { login } = await inWindow();
    const seen: unknown[] = [];
    s.client.on('walletLoadingChanged', (v) => seen.push([v, s.client.status, s.client.addresses?.evm ?? null]));
    await chain();
    expect(s.client.walletLoading).toBe(true);
    expect(s.client.status).toBe('logging_in');
    s.vault.emit('loginProgress', { stage: 'key_pending' });
    s.vault.emit('loginProgress', { stage: 'chain' });
    s.vault.emit('loginProgress', { stage: 'wallet_found' });
    await flush();
    expect(changes).toEqual([true]);
    await succeed();
    await login;
    expect(s.client.walletLoading).toBe(false);
    expect(changes).toEqual([true, false]);
    expect(seen).toEqual([
      [true, 'logging_in', null],
      [false, 'logged_in', EVM],
    ]);
  });

  it('failure: false again, once', async () => {
    const { login } = await inWindow();
    await chain();
    s.vault.replyError(s.vault.last('hana_login').id, 'api_unavailable' as never);
    await rejection(login);
    expect(s.client.walletLoading).toBe(false);
    expect(changes).toEqual([true, false]);
    expect(s.client.status).toBe('logged_out');
  });

  it('cancelLogin(): false again', async () => {
    const { login } = await inWindow();
    await chain();
    s.client.cancelLogin();
    await rejection(login);
    expect(changes).toEqual([true, false]);
  });

  it('a sign-out during the load: false when the sign-in it ended is answered', async () => {
    const { login } = await inWindow();
    await chain();
    const out = s.client.logout();
    s.vault.replyError(s.vault.last('hana_login').id, 'login_cancelled' as never);
    await rejection(login);
    await out;
    expect(changes).toEqual([true, false]);
    expect(s.client.walletLoading).toBe(false);
  });

  // D1026: the vault answers the sign-in a sign-out ended (`login_cancelled`) at the sign-out, before the sign-out's own
  // answer, whatever the sign-in's last request is doing. With this SDK (0.7.0 and later), each of the three ways a page
  // signs out then looks signed out by the time the sign-out resolves, with no failure words, and a click on Sign in
  // straight after it starts a fresh sign-in instead of joining the one that ended.
  for (const [name, signOut] of [
    ['hana.logout()', () => s.client.logout()],
    ['wagmi’s disconnect (wallet_revokePermissions)', () => s.client.ethereum.request({ method: 'wallet_revokePermissions', params: [{ eth_accounts: {} }] })],
    ['the Stellar kit’s disconnect', () => new HanaIdModule(s.client).disconnect()],
  ] as const) {
    it(`a sign-out during the load (${name}), answered in the vault’s order (D1026): signed out when it resolves, no failure words, the next login() fresh`, async () => {
      const { login } = await inWindow();
      s.vault.handle('hana_logout', () => 'manual');
      await chain();
      expect([s.client.status, s.client.walletLoading]).toEqual(['logging_in', true]);
      const out = signOut();
      await flush();
      s.vault.replyError(s.vault.last('hana_login').id, 'login_cancelled', 'Logged out', { reason: 'logout' });
      s.vault.reply(s.vault.last('hana_logout').id, null);
      await out;
      expect(s.client.status).toBe('logged_out');
      expect(s.client.walletLoading).toBe(false);
      expect(s.client.addresses).toBeNull();
      expect(changes).toEqual([true, false]);
      expect(await rejection(login)).toMatchObject({ code: 'login_cancelled', data: { reason: 'logout' } });
      expect(said()).not.toBe(ANNOUNCE_TEXT.failed);
      const logins = () => s.vault.requests.filter((r) => r.method === 'hana_login').length;
      const again = s.client.login();
      again.catch(() => {});
      await flush();
      expect(logins()).toBe(2);
    });
  }

  it('replaced by another sign-in: false at once (the new one is back in its window), true again at the new one’s own `chain`', async () => {
    const { login: first } = await inWindow();
    await chain();
    const second = s.client.login({ method: 'email' });
    second.catch(() => {});
    expect(s.client.walletLoading).toBe(false);
    await rejection(first);
    await flush();
    // The old sign-in's late `chain` does not count for the new one (its window has not connected).
    await chain();
    expect(changes).toEqual([true, false]);
    s.vault.emit('loginProgress', { stage: 'popup_connected' });
    await chain();
    expect(changes).toEqual([true, false, true]);
    await succeed({ stellar: STELLAR_2, evm: EVM_2 });
    await second;
    expect(changes).toEqual([true, false, true, false]);
  });

  it('a repeat login() that joins changes nothing', async () => {
    const { login } = await inWindow();
    await chain();
    const joined = s.client.login();
    await flush();
    expect(changes).toEqual([true]);
    await succeed();
    await Promise.all([login, joined]);
    expect(changes).toEqual([true, false]);
  });

  it('destroy(): false, said before the listeners go', async () => {
    const { login } = await inWindow();
    await chain();
    s.client.destroy();
    await rejection(login);
    expect(s.client.walletLoading).toBe(false);
    expect(changes).toEqual([true, false]);
  });

  it('a reload that restores the session never loads', async () => {
    await make({}, LOGGED_IN);
    expect(s.client.status).toBe('logged_in');
    expect(changes).toEqual([]);
  });
});

describe('hana.walletReady() (quiet sign-in piece 4, D1009)', { retry: 0 }, () => {
  it('signed in: resolves at once with a copy of the addresses; opens no window, sends nothing', async () => {
    await make({}, LOGGED_IN);
    const before = s.vault.requests.length;
    const a = await s.client.walletReady();
    const b = await s.client.walletReady();
    expect(a).toEqual({ stellar: STELLAR, evm: EVM });
    expect(a).not.toBe(b);
    expect(s.open).not.toHaveBeenCalled();
    expect(s.vault.requests).toHaveLength(before);
  });

  it('signed out with no sign-in running: rejects 4100, opens no window, starts no sign-in', async () => {
    await make();
    expect((await rejection(s.client.walletReady())).code).toBe(4100);
    expect(s.open).not.toHaveBeenCalled();
    expect(s.vault.seen('hana_login')).toHaveLength(0);
    expect(s.client.status).toBe('logged_out');
  });

  it('while a sign-in runs (in its window, or loading): resolves with that sign-in’s addresses, each caller its own copy', async () => {
    const { login } = await inWindow();
    const early = s.client.walletReady();
    await chain();
    const late = s.client.walletReady();
    expect(s.open).toHaveBeenCalledTimes(1);
    expect(s.vault.seen('hana_login')).toHaveLength(1);
    expect(s.vault.seen('hana_signinNudge')).toHaveLength(0);
    await succeed();
    const [a, b, c] = await Promise.all([early, late, login]);
    expect(a).toEqual(LOGIN_RESULT.addresses);
    expect(b).toEqual(LOGIN_RESULT.addresses);
    expect(a).not.toBe(b);
    expect(a).not.toBe(c);
  });

  it('while a sign-in runs and it fails: rejects with the sign-in’s own error', async () => {
    const { login } = await inWindow();
    await chain();
    const ready = rejection(s.client.walletReady());
    s.vault.replyError(s.vault.last('hana_login').id, 'api_unavailable' as never);
    expect((await ready).code).toBe('api_unavailable');
    await rejection(login);
    // Afterwards it is a signed-out page again.
    expect((await rejection(s.client.walletReady())).code).toBe(4100);
  });

  it('before the vault has answered (unlocking): waits for it, then answers for what it found', async () => {
    s = setup();
    const ready = s.client.walletReady();
    await s.vault.connect(LOGGED_IN);
    expect(await ready).toEqual({ stellar: STELLAR, evm: EVM });

    s.client.destroy();
    document.body.replaceChildren();
    s = setup();
    const none = rejection(s.client.walletReady());
    await s.vault.connect();
    expect((await none).code).toBe(4100);
  });

  it('after destroy(): rejects 4900', async () => {
    await make({}, LOGGED_IN);
    s.client.destroy();
    expect((await rejection(s.client.walletReady())).code).toBe(4900);
  });
});

describe('the status element in the partner’s page (quiet sign-in piece 4, decision 5)', { retry: 0 }, () => {
  it('is one visually hidden role="status" element beside the vault frame, empty until there is something to say; styles through the CSSOM, no style attribute text from the page', async () => {
    await make();
    const [el, ...more] = statusElements();
    expect(more).toHaveLength(0);
    expect(el!.getAttribute('role')).toBe('status');
    expect(el!.getAttribute('aria-live')).toBe('polite');
    expect(el!.textContent).toBe('');
    expect(el!.parentElement).toBe(s.frame.parentElement);
    expect(el!.style.getPropertyValue('position')).toBe('absolute');
    expect(el!.style.getPropertyValue('width')).toBe('1px');
    expect(el!.style.getPropertyValue('overflow')).toBe('hidden');
    expect(el!.children).toHaveLength(0);
  });

  it('says "Signing in…" when the wallet starts loading and "Signed in." when it is ready: exactly the two approved strings', async () => {
    const { login } = await inWindow();
    expect(said()).toBe('');
    await chain();
    expect(said()).toBe('Signing in…');
    expect(said()).toBe(ANNOUNCE_TEXT.signingIn);
    await succeed();
    await login;
    expect(said()).toBe('Signed in.');
    expect(said()).toBe(ANNOUNCE_TEXT.signedIn);
    // Nothing of the user's is ever in it.
    expect(statusElements()[0]!.innerHTML).toBe('Signed in.');
  });

  it('"Signed in." is said once: emptied a few seconds later, and nothing is pending after that', async () => {
    const { login } = await inWindow();
    await chain();
    // "Signing in…" stays for as long as it is true: nothing is set to clear it.
    expect(clearTimePasses()).toBe(false);
    expect(said()).toBe('Signing in…');
    await succeed();
    await login;
    expect(said()).toBe('Signed in.');
    expect(ANNOUNCE_CLEAR_MS).toBe(5_000);
    expect(clearTimePasses()).toBe(true);
    expect(said()).toBe('');
    expect(clearTimePasses()).toBe(false);
  });

  it.each([
    ['a sign-out', async () => void (await s.client.logout())],
    ['the session expiring', async () => void s.vault.emit('sessionExpired', null)],
    ['the vault going down', async () => void s.vault.load()],
  ])('"Signed in." is emptied at once when the status leaves logged_in: %s', async (_name, end) => {
    const { login } = await inWindow();
    await chain();
    await succeed();
    await login;
    expect(said()).toBe('Signed in.');
    await end();
    await flush();
    expect(s.client.status).not.toBe('logged_in');
    expect(said()).toBe('');
    // The clear that was pending is gone with it: it cannot empty something said later.
    expect(clearTimePasses()).toBe(false);
  });

  it('a loading sign-in that fails with no card on show says the card’s own words, "Sign-in didn’t finish.", then is emptied like "Signed in."', async () => {
    const { login } = await inWindow();
    await chain();
    s.vault.replyError(s.vault.last('hana_login').id, 'api_unavailable' as never);
    await rejection(login);
    expect(said()).toBe('Sign-in didn’t finish.');
    expect(said()).toBe(ANNOUNCE_TEXT.failed);
    expect(clearTimePasses()).toBe(true);
    expect(said()).toBe('');
  });

  it('a failure while the card is on show says nothing (the card says it); nor does the card coming up just after the failure leave the words there', async () => {
    const { login } = await inWindow();
    await chain();
    s.vault.emit('ui', { launcher: 'show', label: 'Loading your wallet…' });
    await flush();
    s.vault.replyError(s.vault.last('hana_login').id, 'api_unavailable' as never);
    await rejection(login);
    expect(said()).toBe('');
    expect(clearTimePasses()).toBe(false);
    s.client.destroy();

    // The other order: the failure first, the card a moment later.
    const { login: second } = await inWindow();
    await chain();
    s.vault.replyError(s.vault.last('hana_login').id, 'api_unavailable' as never);
    await rejection(second);
    expect(said()).toBe('Sign-in didn’t finish.');
    s.vault.emit('ui', { launcher: 'show', label: 'Try signing in again' });
    await flush();
    expect(said()).toBe('');
  });

  it('the vault going down mid-load says "Sign-in didn’t finish." (its card went with it)', async () => {
    const { login } = await inWindow();
    await chain();
    s.vault.emit('ui', { launcher: 'show', label: 'Loading your wallet…' });
    await flush();
    s.vault.load(); // the vault's document was replaced: the connection is gone
    await rejection(login);
    await flush();
    expect(s.client.walletLoading).toBe(false);
    expect(said()).toBe('Sign-in didn’t finish.');
  });

  it.each([
    ['cancelLogin()', () => void s.client.cancelLogin()],
    ['logout()', () => void s.client.logout().catch(() => {})],
    ['another method replacing it', () => void s.client.login({ method: 'email' }).catch(() => {})],
  ])('the page’s own %s during the load says nothing: no failure words for what the page did itself', async (_name, act) => {
    const { login } = await inWindow();
    await chain();
    act();
    await flush();
    // The vault's answer to the sign-in the page ended (a cancel has already rejected it in the page: then this is ignored).
    s.vault.replyError(s.vault.seen('hana_login')[0]!.id, 'login_cancelled' as never);
    await rejection(login);
    await flush();
    expect(said()).toBe('');
  });

  it('a sign-in that fails while the person is still in its window says nothing: the window says it', async () => {
    const { login } = await inWindow();
    s.vault.replyError(s.vault.last('hana_login').id, 'api_unavailable' as never);
    await rejection(login);
    expect(said()).toBe('');
  });

  it('stays silent while Journear’s card is on show (its own frame speaks): cleared when the card shows, and "Signed in." is not said over it', async () => {
    const { login } = await inWindow();
    await chain();
    expect(said()).toBe('Signing in…');
    s.vault.emit('ui', { launcher: 'show', label: 'Almost ready…' });
    await flush();
    expect(said()).toBe('');
    await succeed();
    await login;
    expect(said()).toBe('');
  });

  it('the card showing before the load starts keeps "Signing in…" unsaid; once the card hides, the end is said', async () => {
    const { login } = await inWindow();
    s.vault.emit('ui', { launcher: 'show', label: 'Sign in with Journear Passport' });
    await chain();
    expect(said()).toBe('');
    s.vault.emit('ui', { launcher: 'hide', label: '' });
    await succeed();
    await login;
    expect(said()).toBe('Signed in.');
  });

  it('goes into `container` when the app gave one', async () => {
    const box = document.createElement('div');
    document.body.append(box);
    await make({ config: { container: box } });
    expect(statusElements()[0]!.parentElement).toBe(box);
  });

  it('announce: false: no element, ever; the flag and the event still work', async () => {
    const { login } = await inWindow({ config: { announce: false } });
    await chain();
    expect(statusElements()).toHaveLength(0);
    expect(s.client.walletLoading).toBe(true);
    await succeed();
    await login;
    expect(statusElements()).toHaveLength(0);
    expect(changes).toEqual([true, false]);
  });

  it('announce: true is the default spelled out; anything but a boolean is refused', async () => {
    await make({ config: { announce: true } });
    expect(statusElements()).toHaveLength(1);
    expect(() => setup({ config: { announce: 'no' as never } })).toThrow(TypeError);
  });

  it('destroy() removes the element', async () => {
    const { login } = await inWindow();
    await chain();
    s.client.destroy();
    await rejection(login);
    expect(statusElements()).toHaveLength(0);
  });
});
