// @vitest-environment happy-dom
// D1118: each page's entry starts its page only when `startPage` says the watcher saw every file load. With a
// recorded failure (the stylesheet failed, the module loaded), the entry starts nothing: no page code reads storage,
// says hello, posts or fetches; the watcher's reload or line is on its way. With the stylesheet not loaded yet (its
// error comes after the module ran), it starts only on the stylesheet's load. The page modules are stand-ins here.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LOAD_RETRY_KEY, LOAD_WATCH_ATTR } from '../../src/auth/load-watch.ts';
import { ENV } from './helpers.ts';

const started = vi.hoisted(() => [] as string[]);
const mark = (name: string) => () => {
  started.push(name);
};

vi.mock('../../src/auth/approve-page.ts', () => ({ startApprovePage: vi.fn(mark('approve')) }));
vi.mock('../../src/auth/callback-page.ts', () => ({ runCallbackPage: vi.fn(mark('callback')) }));
vi.mock('../../src/auth/support-page.ts', () => ({ startSupportPage: vi.fn(mark('support')), supportApi: vi.fn() }));
vi.mock('../../src/auth/email-page.ts', () => ({ startEmailPage: vi.fn(mark('email')) }));
vi.mock('../../src/auth/export-page.ts', () => ({ startExportPage: vi.fn(mark('export')) }));
vi.mock('../../src/auth/home-callback-page.ts', () => ({ runHomeCallbackPage: vi.fn(mark('home-callback')) }));
vi.mock('../../src/auth/home-page.ts', () => ({ startHomePage: vi.fn(mark('home')) }));
vi.mock('../../src/auth/login-page.ts', () => ({ startLoginPage: vi.fn(mark('login')) }));
vi.mock('../../src/auth/share-page.ts', () => ({ startSharePage: vi.fn(mark('share')) }));
vi.mock('../../src/auth/api.ts', () => ({ authApi: vi.fn() }));
vi.mock('../../src/auth/email-api.ts', () => ({ emailApi: vi.fn() }));
vi.mock('../../src/auth/home-api.ts', () => ({ homeApi: vi.fn() }));
vi.mock('../../src/auth/home-email.ts', () => ({ homeEmailApi: vi.fn() }));
vi.mock('../../src/auth/near-rpc.ts', () => ({ nearReader: vi.fn() }));

const ENTRIES = {
  approve: 'approve',
  callback: 'callback',
  confirm: 'support',
  email: 'email',
  export: 'export',
  'home-callback': 'home-callback',
  home: 'home',
  login: 'login',
  share: 'share',
  unlock: 'support',
} as const;

const load = (entry: keyof typeof ENTRIES) => import(`../../src/auth/entries/${entry}.ts`);

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal('__HANA_ENV__', { ...ENV, emailIssuerUrl: 'https://issuer.hana.test' });
  started.length = 0;
  window.sessionStorage.clear();
});
afterEach(() => {
  vi.unstubAllGlobals();
  document.head.querySelectorAll('link').forEach((l) => l.remove());
  delete (window as unknown as { __hanaLoad?: unknown }).__hanaLoad;
});

describe('D1118: the entries and the load watcher', () => {
  it.each(Object.keys(ENTRIES) as (keyof typeof ENTRIES)[])('%s: a recorded failure starts nothing and keeps the mark', async (entry) => {
    (window as unknown as { __hanaLoad: unknown }).__hanaLoad = { failed: true, started: false };
    window.sessionStorage.setItem(LOAD_RETRY_KEY, location.pathname);
    await load(entry);
    expect(started).toEqual([]);
    expect(window.sessionStorage.getItem(LOAD_RETRY_KEY)).toBe(location.pathname);
  });

  it.each(Object.keys(ENTRIES) as (keyof typeof ENTRIES)[])('%s: all files loaded: it starts once, tells the watcher and clears the mark', async (entry) => {
    const state = { failed: false, started: false };
    (window as unknown as { __hanaLoad: unknown }).__hanaLoad = state;
    window.sessionStorage.setItem(LOAD_RETRY_KEY, location.pathname);
    await load(entry);
    expect(started).toEqual([ENTRIES[entry]]);
    expect(state.started).toBe(true);
    expect(window.sessionStorage.getItem(LOAD_RETRY_KEY)).toBeNull();
  });

  it.each(Object.keys(ENTRIES) as (keyof typeof ENTRIES)[])('%s: the stylesheet not loaded yet: it starts on the stylesheet’s load, not before', async (entry) => {
    const state = { failed: false, started: false };
    (window as unknown as { __hanaLoad: unknown }).__hanaLoad = state;
    // The build's tag (no href here: nothing to fetch), its sheet as WebKit leaves it until the load settles.
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.setAttribute(LOAD_WATCH_ATTR, '');
    let sheet: unknown = null;
    Object.defineProperty(link, 'sheet', { get: () => sheet });
    document.head.appendChild(link);
    await load(entry);
    expect(started).toEqual([]);
    expect(state.started).toBe(false);
    sheet = { cssRules: { length: 3 } };
    link.dispatchEvent(new Event('load'));
    expect(started).toEqual([ENTRIES[entry]]);
    expect(state.started).toBe(true);
  });
});
