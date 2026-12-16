// registerStandardWallet against the real Wallet Standard app registry (`@wallet-standard/app`, which Sodax's kit
// reaches through @solana/wallet-adapter-react and @mysten/dapp-kit-react). Each test gets its own page (an EventTarget
// as `window`) and its own copies of `@wallet-standard/app` (each copy keeps its own list, as two copies on one page
// do: a copy is the package's own ESM file under a fresh URL, so Node loads it again), so the tests don't share
// registrations.
import type { Wallet, WalletAccount } from '@wallet-standard/base';
import { HANA_ID_ICON, HANA_ID_NAME } from '@hana-id/web';
import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { MAX_STANDARD_APPS, STANDARD_WALLET_ICON, type StandardWallet, type StandardWalletAccount, type StandardWalletWindow, registerStandardWallet } from '../src/wallet-standard.ts';

type Apps = Awaited<typeof import('@wallet-standard/app')>;

const APP_URL = import.meta.resolve('@wallet-standard/app');
let copies = 0;

/** A new page: `window` is a fresh EventTarget for this test. */
function page(): EventTarget {
  const win = new EventTarget();
  vi.stubGlobal('window', win);
  return win;
}

/** A new copy of `@wallet-standard/app` (its own list); `getWallets()` starts it, dispatching app-ready. */
async function appCopy(): Promise<Apps> {
  copies += 1;
  return (await import(/* @vite-ignore */ `${new URL('./wallets.js', APP_URL).href}?copy=${copies}`)) as Apps;
}

function wallet(name = HANA_ID_NAME): StandardWallet {
  const w: StandardWallet = { version: '1.0.0', name, icon: STANDARD_WALLET_ICON, chains: ['solana:devnet'], features: Object.freeze({}), accounts: [] };
  return Object.freeze(w);
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('registerStandardWallet', () => {
  it('lists the wallet with an app that started before it', async () => {
    const win = page();
    const app = (await appCopy()).getWallets();
    const registered = vi.fn();
    app.on('register', registered);
    const w = wallet();
    registerStandardWallet(w, win);
    expect(app.get()).toEqual([w]);
    expect(registered).toHaveBeenCalledWith(w);
  });

  it('lists the wallet with an app that starts after it', async () => {
    const win = page();
    const w = wallet();
    registerStandardWallet(w, win);
    const app = (await appCopy()).getWallets();
    expect(app.get()).toEqual([w]);
  });

  it('joins every copy of the registry on the page, and unregister leaves each', async () => {
    const win = page();
    const before = (await appCopy()).getWallets();
    const w = wallet();
    const unregister = registerStandardWallet(w, win);
    const after = (await appCopy()).getWallets();
    expect(before.get()).toEqual([w]);
    expect(after.get()).toEqual([w]);
    const left = vi.fn();
    before.on('unregister', left);
    after.on('unregister', left);
    unregister();
    expect(before.get()).toEqual([]);
    expect(after.get()).toEqual([]);
    expect(left).toHaveBeenCalledTimes(2);
  });

  it('after unregister, joins no new app, and a second call does nothing', async () => {
    const win = page();
    const first = (await appCopy()).getWallets();
    const w = wallet();
    const unregister = registerStandardWallet(w, win);
    const left = vi.fn();
    first.on('unregister', left);
    unregister();
    unregister();
    expect(left).toHaveBeenCalledTimes(1);
    const later = (await appCopy()).getWallets();
    expect(later.get()).toEqual([]);
  });

  it('a register callback kept by a listener does nothing after unregister', () => {
    const win = page();
    let kept: ((api: unknown) => void) | undefined;
    win.addEventListener('wallet-standard:register-wallet', (e) => {
      kept = (e as unknown as { detail: (api: unknown) => void }).detail;
    });
    const unregister = registerStandardWallet(wallet(), win);
    unregister();
    const register = vi.fn(() => () => {});
    kept?.({ register });
    expect(kept).toBeTypeOf('function');
    expect(register).not.toHaveBeenCalled();
  });

  it('dispatches the standard register event, which a listener cannot stop or cancel', async () => {
    const win = page();
    const seen: Event[] = [];
    win.addEventListener('wallet-standard:register-wallet', (e) => {
      seen.push(e);
      e.stopImmediatePropagation();
      e.stopPropagation();
      e.preventDefault();
    });
    const app = (await appCopy()).getWallets(); // its listener comes after the stopping one
    const w = wallet();
    registerStandardWallet(w, win);
    expect(app.get()).toEqual([w]);
    const [event] = seen;
    expect(event?.type).toBe('wallet-standard:register-wallet');
    expect([event?.bubbles, event?.cancelable, event?.composed, event?.defaultPrevented]).toEqual([false, false, false, false]);
    expect((event as unknown as { detail: unknown }).detail).toBeTypeOf('function');
  });

  it('ignores an app-ready event without a register API', () => {
    const win = page();
    const w = wallet();
    registerStandardWallet(w, win);
    for (const detail of [undefined, null, 1, {}, { register: 'x' }]) {
      const e = Object.assign(new Event('wallet-standard:app-ready'), { detail });
      expect(() => win.dispatchEvent(e)).not.toThrow();
    }
    const register = vi.fn(() => undefined);
    win.dispatchEvent(Object.assign(new Event('wallet-standard:app-ready'), { detail: { register } }));
    expect(register).toHaveBeenCalledWith(w);
  });

  it('an app whose unregister throws doesn’t keep the wallet in the others or break the caller; its error is reported after', async () => {
    const win = page();
    const timers = vi.spyOn(globalThis, 'setTimeout').mockImplementation((() => 0) as never);
    const boom = new Error('app unregister failed');
    win.dispatchEvent(Object.assign(new Event('wallet-standard:app-ready'), { detail: {} })); // nothing registered yet
    const w = wallet();
    const unregister = registerStandardWallet(w, win);
    win.dispatchEvent(
      Object.assign(new Event('wallet-standard:app-ready'), {
        detail: {
          register: () => () => {
            throw boom;
          },
        },
      }),
    );
    const app = (await appCopy()).getWallets();
    expect(app.get()).toEqual([w]);
    expect(() => unregister()).not.toThrow();
    expect(app.get()).toEqual([]);
    expect(timers).toHaveBeenCalledTimes(1);
    expect(timers.mock.calls[0]?.[0] as () => void).toThrow(boom);
  });

  it('a re-sent app-ready from the same app, or the kept callback called again with it, registers once', async () => {
    const win = page();
    let kept: ((api: unknown) => void) | undefined;
    win.addEventListener('wallet-standard:register-wallet', (e) => {
      kept = (e as unknown as { detail: (api: unknown) => void }).detail;
    });
    const w = wallet();
    const unregister = registerStandardWallet(w, win);
    const left = vi.fn();
    const api = { register: vi.fn(() => left) };
    for (let i = 0; i < 5; i++) win.dispatchEvent(Object.assign(new Event('wallet-standard:app-ready'), { detail: api }));
    kept?.(api);
    expect(api.register).toHaveBeenCalledTimes(1);
    const app = (await appCopy()).getWallets(); // a real app, once
    win.dispatchEvent(Object.assign(new Event('wallet-standard:app-ready'), { detail: Object.freeze({ register: app.register }) }));
    expect(app.get()).toEqual([w]);
    unregister();
    expect(left).toHaveBeenCalledTimes(1);
    expect(app.get()).toEqual([]);
  });

  it(`joins at most ${MAX_STANDARD_APPS} apps, so fake app-ready events can't grow it without end`, () => {
    const win = page();
    const unregister = registerStandardWallet(wallet(), win);
    const apis = Array.from({ length: MAX_STANDARD_APPS + 10 }, () => ({ register: vi.fn(() => vi.fn()) }));
    for (const api of apis) win.dispatchEvent(Object.assign(new Event('wallet-standard:app-ready'), { detail: api }));
    expect(apis.filter((a) => a.register.mock.calls.length === 1)).toHaveLength(MAX_STANDARD_APPS);
    expect(apis.slice(MAX_STANDARD_APPS).every((a) => a.register.mock.calls.length === 0)).toBe(true);
    unregister();
    const lefts = apis.slice(0, MAX_STANDARD_APPS).map((a) => a.register.mock.results[0]?.value as ReturnType<typeof vi.fn>);
    expect(lefts.every((l) => l.mock.calls.length === 1)).toBe(true);
  });

  it('keeps two wallets apart', async () => {
    const win = page();
    const app = (await appCopy()).getWallets();
    const a = wallet('A');
    const b = wallet('B');
    const unA = registerStandardWallet(a, win);
    registerStandardWallet(b, win);
    expect(app.get()).toEqual([a, b]);
    unA();
    expect(app.get()).toEqual([b]);
  });
});

describe('the Wallet Standard types', () => {
  it('fit @wallet-standard/base 1.1 (compile-time)', () => {
    expectTypeOf<StandardWallet>().toExtend<Wallet>();
    expectTypeOf<StandardWalletAccount>().toExtend<WalletAccount>();
    expectTypeOf<Window>().toExtend<StandardWalletWindow>();
    expectTypeOf<Wallet['version']>().toEqualTypeOf<StandardWallet['version']>();
    expectTypeOf<Wallet['icon']>().toEqualTypeOf<StandardWallet['icon']>();
  });
});

describe('STANDARD_WALLET_ICON', () => {
  it('is HANA_ID_ICON’s SVG as a base64 data URI', () => {
    const prefix = 'data:image/svg+xml;base64,';
    expect(STANDARD_WALLET_ICON.startsWith(prefix)).toBe(true);
    expect(HANA_ID_ICON.startsWith('data:image/svg+xml,')).toBe(true);
    const svg = atob(STANDARD_WALLET_ICON.slice(prefix.length));
    expect(svg).toBe(decodeURIComponent(HANA_ID_ICON.slice('data:image/svg+xml,'.length)));
    expect(svg.startsWith('<svg ')).toBe(true);
    expect(/^[A-Za-z0-9+/]+={0,2}$/u.test(STANDARD_WALLET_ICON.slice(prefix.length))).toBe(true);
  });
});
