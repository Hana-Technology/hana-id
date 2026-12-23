// @vitest-environment happy-dom
// /share-email (D411, D438–D442; auth/share-page.ts) and the login popup's hand-off to it (auth/share-handoff.ts), and
// the approval popup's "Stop sharing" (D442): the sender checks, the address read from the API with the vault's proof,
// the guarded "Share email", "Not now", the already-shared sheet, the D42 caveat, and closing on the vault's word.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { evmTxSigningPayload, newRequestId, parseEvmTxRequest, parseWindowMessage } from '@hana-id/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GUARD_DELAY_MS } from '../../src/auth/approve-guard.ts';
import { EMAIL_SHARED_TEXT, startApprovePage } from '../../src/auth/approve-page.ts';
import { ownPage } from '../../src/auth/page-window.ts';
import { SHARE_MARK_PREFIX, closeOrShare, markEmailShare, takeEmailShare } from '../../src/auth/share-handoff.ts';
import { DONE_CLOSE_MS, HELLO_EVERY_MS, LOGIN_WAIT_MS, OPENED_WAIT_MS, SHARE_TEXT, shareOpenerMode, startSharePage } from '../../src/auth/share-page.ts';
import { barePaths } from './bare-paths.ts';
import { ENV, EVIL, FakeWindow, PARTNER, PK, type RemoteWindow, asWindow, flush, pageText, remoteWindow, resetDom } from './helpers.ts';

const SEALED = `se1.${'A'.repeat(60)}`;
const FRAME = `hana-vault-${'a'.repeat(32)}`;
const RELAY = 'A'.repeat(43);

let win: FakeWindow;
let vault: RemoteWindow;
let partner: RemoteWindow;
let preview: ReturnType<typeof vi.fn<(pk: string, parentOrigin: string, body: unknown) => Promise<string>>>;

const request = (over: Record<string, unknown> = {}) => ({
  v: 1,
  t: 'hana:email-share-request',
  pk: PK,
  appName: 'Partner App',
  parentOrigin: PARTNER,
  ownGoogleClient: false,
  state: 'not_asked',
  sealedEmail: SEALED,
  proof: { sessionPublicKey: new Uint8Array(32).fill(1), issuedAtMs: 1_800_000_000_000, nonce: new Uint8Array(16).fill(2), signature: new Uint8Array(64).fill(3) },
  ...over,
});
const sent = () => vault.received.map((m) => m as Record<string, unknown>).filter((m) => m.t !== 'hana:email-share-hello');
const click = (sel: string) => {
  win.dispatch('pointerdown', { pointerType: 'mouse' });
  document.querySelector(sel)?.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
};
const arm = () => {
  vi.advanceTimersByTime(GUARD_DELAY_MS);
  win.dispatch('pointermove', { pointerType: 'mouse', movementX: 3, movementY: 1 });
};

function start(search: string): void {
  win = new FakeWindow('/share-email', search);
  vault = remoteWindow();
  partner = remoteWindow({ frames: { [FRAME]: null } });
  if (search.includes('from=partner')) {
    vault.parent = partner;
    partner.frames[FRAME] = vault;
    win.opener = asWindow(partner);
  } else {
    win.opener = asWindow(vault);
  }
  preview = vi.fn<(pk: string, parentOrigin: string, body: unknown) => Promise<string>>(async () => 'ada@example.com');
  startSharePage({ win, env: ENV, api: { emailPreview: preview }, isGesture: () => true, now: () => Date.now() });
  win.dispatch('focus');
}

beforeEach(() => {
  vi.useFakeTimers();
  resetDom();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('opener modes', () => {
  it('exactly from=login, from=vault, or from=partner&v=<vault frame>', () => {
    expect(shareOpenerMode('?from=login')).toEqual({ mode: 'login' });
    expect(shareOpenerMode('?from=vault')).toEqual({ mode: 'vault' });
    expect(shareOpenerMode(`?from=partner&v=${FRAME}`)).toEqual({ mode: 'partner', vaultFrame: FRAME });
    for (const bad of ['', '?from=partner', '?from=partner&v=x', '?from=login&x=1', '?from=other', `?from=login&from=vault`]) expect(shareOpenerMode(bad), bad).toBeNull();
  });

  it('refuses a window Hana didn’t open', () => {
    win = new FakeWindow('/share-email', '?from=login');
    startSharePage({ win, env: ENV, api: { emailPreview: vi.fn(async () => 'x@y.z') }, isGesture: () => true });
    expect(pageText()).toContain('wasn’t opened by Journear Passport');
  });
});

describe('the sheet', () => {
  it('P11 (D934): a framed page asking: "From {App}" and its address as before, the neutral note under them', async () => {
    start('?from=vault');
    win.message(request({ frame: { top: 'https://coffeeclub.example' } }), ENV.vaultOrigin, vault);
    await flush();
    expect([...document.querySelector('header.app')!.children].map((c) => c.textContent)).toEqual(['From Partner App', PARTNER, 'Shown inside a page at https://coffeeclub.example.']);
    expect(parseWindowMessage(request({ frame: { top: PARTNER } }), ['hana:email-share-request'])).toBeNull();
  });

  it('D967 (2026-12-04): an app name shaped like a wallet address reads “Unnamed app” beside the website; the answer goes back as before', async () => {
    start('?from=vault');
    win.message(request({ appName: '9f1e 4b7a 0c3d 5e6f 8a1b 2c3d 4e5f 6a7b 8c9d 0e1f' }), ENV.vaultOrigin, vault);
    await flush();
    expect([...document.querySelector('header.app')!.children].map((c) => c.textContent)).toEqual(['From Unnamed app', PARTNER]);
    expect(document.querySelector('h1')?.textContent).toBe('Share your email with Unnamed app?');
    // D970 (2026-12-07): a sentence says "This app" or "this app".
    expect(pageText()).toContain('This app would like your email address:');
    expect(pageText()).toContain('This app can then email you and recognise your account. You can stop sharing later; this app may keep the address it already received.');
    expect(document.title).not.toContain('9f1e');
    expect(document.body.innerHTML).not.toContain('9f1e');
    expect(preview).toHaveBeenCalledTimes(1);
    arm();
    click('button.primary');
    expect(sent().at(-1)).toMatchObject({ t: 'hana:email-share-answer', answer: 'granted' });
  });

  it('says hello until the vault answers, reads the address with the vault’s proof, and records "Share email" behind the guard', async () => {
    start('?from=vault');
    expect(pageText()).toContain('Loading');
    vi.advanceTimersByTime(HELLO_EVERY_MS * 3);
    expect(vault.received.filter((m) => (m as { t: string }).t === 'hana:email-share-hello').length).toBeGreaterThanOrEqual(3);
    expect(vault.postMessage.mock.calls[0]![1]).toBe(ENV.vaultOrigin);
    win.message(request(), ENV.vaultOrigin, vault);
    await flush();
    expect(preview).toHaveBeenCalledWith(PK, PARTNER, {
      sessionPublicKey: Array(32).fill(1),
      issuedAtMs: 1_800_000_000_000,
      nonce: Array(16).fill(2),
      signature: Array(64).fill(3),
      sealedEmail: SEALED,
    });
    expect(pageText()).toContain(SHARE_TEXT.ask('Partner App'));
    expect(document.getElementById('share-address')?.textContent).toBe('ada@example.com');
    expect(pageText()).toContain('may keep the address it already received');
    expect(pageText()).not.toContain('own Google client');
    // Not armed yet: a click does nothing.
    const yes = document.querySelector<HTMLButtonElement>('#share-email')!;
    expect(yes.disabled).toBe(true);
    click('#share-email');
    expect(sent()).toEqual([]);
    arm();
    expect(yes.disabled).toBe(false);
    click('#share-email');
    expect(sent()).toEqual([{ v: 1, t: 'hana:email-share-answer', answer: 'granted' }]);
    expect(pageText()).toContain('Saving');
    win.message({ v: 1, t: 'hana:email-share-done', state: 'granted' }, ENV.vaultOrigin, vault);
    expect(pageText()).toContain(SHARE_TEXT.savedShared('Partner App'));
    expect(pageText()).not.toContain('ada@example.com');
    vi.advanceTimersByTime(DONE_CLOSE_MS);
    expect(win.closed).toBe(true);
  });

  it('D878: while the guard holds “Share email”, the line under it says what turns it on; gone once it is on', async () => {
    start('?from=vault');
    win.message(request(), ENV.vaultOrigin, vault);
    await flush();
    const yes = document.querySelector<HTMLButtonElement>('#share-email')!;
    const hint = document.querySelector('p.guard-hint')!;
    expect(hint.closest('.guard-hint-box')?.previousElementSibling?.contains(yes)).toBe(true);
    expect(yes.getAttribute('aria-describedby')).toBe(hint.id);
    expect(hint.textContent).toBe('One moment…');
    vi.advanceTimersByTime(GUARD_DELAY_MS);
    expect(hint.textContent).toBe('Share email turns on when you move your mouse.');
    win.dispatch('keydown', { key: 'Enter' });
    expect(hint.textContent).toBe('Share email turns on when you press Tab. Wait a moment on it before pressing Enter.');
    win.dispatch('pointermove', { pointerType: 'mouse', movementX: 3, movementY: 1 });
    expect(yes.disabled).toBe(false);
    expect(hint.textContent).toBe('');
  });

  it('"Not now" needs no guard and records declined; the own-Google-client caveat is shown (D42)', async () => {
    start('?from=vault');
    win.message(request({ ownGoogleClient: true }), ENV.vaultOrigin, vault);
    await flush();
    expect(pageText()).toContain(SHARE_TEXT.ownGoogle('Partner App'));
    click('#share-not-now');
    expect(sent()).toEqual([{ v: 1, t: 'hana:email-share-answer', answer: 'declined' }]);
  });

  it('an address already shared: Stop sharing (revoke) or Done (keep)', async () => {
    start('?from=vault');
    win.message(request({ state: 'granted' }), ENV.vaultOrigin, vault);
    await flush();
    expect(pageText()).toContain(SHARE_TEXT.shared('Partner App'));
    expect(pageText()).toContain(SHARE_TEXT.stopNote('Partner App'));
    click('#share-stop');
    expect(sent()).toEqual([{ v: 1, t: 'hana:email-share-answer', answer: 'revoke' }]);
  });

  it('takes messages only from the authenticated vault; the partner page can’t drive it', async () => {
    start(`?from=partner&v=${FRAME}`);
    win.message(request(), EVIL, vault);
    win.message(request(), ENV.vaultOrigin, partner);
    await flush();
    expect(preview).not.toHaveBeenCalled();
    win.message(request(), ENV.vaultOrigin, vault);
    await flush();
    expect(preview).toHaveBeenCalledOnce();
    // A "done" or "close" from anyone else changes nothing.
    win.message({ v: 1, t: 'hana:email-share-close' }, ENV.vaultOrigin, partner);
    expect(win.closed).toBe(false);
  });

  it('the vault’s close closes the window; a preview that fails shows why and lets the user close', async () => {
    start('?from=login');
    expect(pageText()).toContain('Finishing sign-in');
    win.message({ v: 1, t: 'hana:email-share-close' }, ENV.vaultOrigin, vault);
    expect(win.closed).toBe(true);

    start('?from=vault');
    preview.mockRejectedValueOnce(new Error('400'));
    win.message(request(), ENV.vaultOrigin, vault);
    await flush();
    expect(pageText()).toContain('Couldn’t load your email address');
    expect(sent()).toEqual([]);
    document.querySelector<HTMLButtonElement>('#share-close')!.click();
    expect(win.closed).toBe(true);
  });

  it('a "failed" from the vault says so; no request in time closes the window', async () => {
    start('?from=vault');
    win.message(request(), ENV.vaultOrigin, vault);
    await flush();
    click('#share-not-now');
    win.message({ v: 1, t: 'hana:email-share-done', state: 'failed' }, ENV.vaultOrigin, vault);
    expect(pageText()).toContain('Couldn’t save your choice');
    start('?from=vault');
    vi.advanceTimersByTime(OPENED_WAIT_MS);
    expect(win.closed).toBe(true);
    start('?from=login');
    vi.advanceTimersByTime(OPENED_WAIT_MS);
    expect(win.closed).toBe(false);
    vi.advanceTimersByTime(LOGIN_WAIT_MS);
    expect(win.closed).toBe(true);
  });
});

describe('the login popup’s hand-off (share-handoff.ts)', () => {
  // WebKit can resolve a bare path against the vault's page (page-window.ts `ownPage`): seen as "Not found" at the end of a
  // sign-in. FakeWindow refuses one, so every test of a page that moves on covers this too.
  it('moves on by the full address of its own origin, never by a bare path', () => {
    expect(ownPage({ location: { origin: 'https://auth.example' } }, '/login/email#x')).toBe('https://auth.example/login/email#x');
    expect(() => new FakeWindow('/login').location.assign('/share-email?from=login')).toThrow(/bare path/u);
    const dir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'src', 'auth');
    expect(barePaths(dir)).toEqual([]);
  });

  it('the check for bare paths finds each way to write one, and nothing else', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hana-bare-paths-'));
    const bad = [
      "win.location.assign('/login');",
      'win.location.replace(`/login#${id}`);',
      'win.location.assign(`${EMAIL_PATH}#${id}`);',
      'win.location.assign(CHILD);',
      'win.location.assign(`${NEXT_PAGE}#${id}`);',
      'win.location.assign(PAGES.login);',
      "win.location.href = '/login';",
      'win.location = CHILD;',
      'location.href = id ? env.authOrigin : CHILD;',
      "win['location'].assign('/' + id);",
      "win.location.assign('login');",
      'const place = win.location; place.assign(CHILD);',
      'let to = `${env.authOrigin}/login`; if (id) to = CHILD; win.location.assign(to);',
      "win.open('/login?mode=home', 'child', 'popup');",
      'win.open(CHILD, id, FEATURES);',
      "win?.open?.('?mode=home', id);",
      "const script = `w.location.href='/login'`;",
    ];
    const good = [
      'win.location.assign(ownPage(win, `${CHILD}#${id}`));',
      'win.location.assign(`${win.location.origin}${CHILD}`);',
      "win.location.assign('https://accounts.example/o/oauth2');",
      'win.open(`${env.authOrigin}${CHILD}`, CHILD, FEATURES);',
      "win.open('', id);",
      "id.replace('/login', CHILD);",
      'win.history.replaceState(null, id, CHILD);',
      'const same = win.location.pathname === CHILD;',
      "link.href = '/login';",
      'const go = (CHILD: string) => win.location.assign(CHILD);',
      '// not code: win.location.assign(CHILD)',
    ];
    try {
      mkdirSync(join(dir, 'deep', 'er'), { recursive: true });
      writeFileSync(join(dir, 'paths.ts'), "export const CHILD = '/login?mode=home';\nexport const FIRST = '/login/email';\n");
      const head = "import { CHILD, FIRST as NEXT_PAGE } from '../../paths.ts'; const EMAIL_PATH = '/login/email'; const PAGES = { login: '/login' } as const;\n";
      const check = (line: string) => {
        writeFileSync(join(dir, 'deep', 'er', 'page.ts'), `${head}function page(win, env, id, link) {\n${line}\n}\n`);
        return barePaths(dir).map((b) => b.split(': ')[0]);
      };
      for (const line of bad) expect(check(line), line).toEqual([join('deep', 'er', 'page.ts:3')]);
      for (const line of good) expect(check(line), line).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a marked login goes to /share-email?from=login instead of closing, once; others close', () => {
    const now = 1_800_000_000_000;
    markEmailShare(window.sessionStorage, RELAY, now);
    expect(window.sessionStorage.getItem(`${SHARE_MARK_PREFIX}${RELAY}`)).toBe(String(now));
    const w = new FakeWindow('/login/callback');
    closeOrShare(w, RELAY, now + 1000);
    expect(w.location.assigned).toEqual([`${ENV.authOrigin}/share-email?from=login`]);
    expect(w.closed).toBe(false);
    const again = new FakeWindow('/login/callback');
    closeOrShare(again, RELAY, now + 2000);
    expect(again.closed).toBe(true);
    // Too old, or not a relay id: no hand-off.
    markEmailShare(window.sessionStorage, RELAY, now);
    expect(takeEmailShare(window.sessionStorage, RELAY, now + 11 * 60_000)).toBe(false);
    markEmailShare(window.sessionStorage, 'bad id', now);
    expect(window.sessionStorage.length).toBe(0);
  });
});

describe('the approval popup’s account line (D442)', () => {
  it('shows "Stop sharing" only with emailShared, posts hana:email-revoke, and says what happened', async () => {
    resetDom();
    const w = new FakeWindow('/approve');
    const v = remoteWindow();
    w.opener = asWindow(v);
    startApprovePage({ win: w, env: ENV, isGesture: () => true });
    const req = {
      v: 1,
      t: 'hana:approve-request',
      id: newRequestId(),
      appName: 'Partner App',
      parentOrigin: PARTNER,
      kind: 'evm_tx',
      chain: 'evm',
      address: '0x2c7536E3605D9C16a7a3D7b1898e529396a65c23',
      bytes: evmTxSigningPayload(
        parseEvmTxRequest({ chainId: '0xaa36a7', nonce: '0x1', gas: '0x5208', maxFeePerGas: '0x2', maxPriorityFeePerGas: '0x1', to: '0x2c7536E3605D9C16a7a3D7b1898e529396a65c23', value: '0x1', data: '0x' }),
      ),
      context: { chainId: 11155111 },
      position: 1,
      queued: 1,
    };
    w.message(req, ENV.vaultOrigin, v);
    expect(document.getElementById('email-shared')).toBeNull();
    w.message({ ...req, id: newRequestId(), emailShared: true }, ENV.vaultOrigin, v);
    expect(pageText()).toContain(EMAIL_SHARED_TEXT.line('Partner App'));
    document.getElementById('email-stop')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(v.received.some((m) => (m as { t: string }).t === 'hana:email-revoke')).toBe(true);
    w.message({ v: 1, t: 'hana:email-revoked', ok: false }, ENV.vaultOrigin, v);
    expect(pageText()).toContain(EMAIL_SHARED_TEXT.failed);
    w.message({ v: 1, t: 'hana:email-revoked', ok: true }, ENV.vaultOrigin, v);
    expect(pageText()).toContain(EMAIL_SHARED_TEXT.stopped('Partner App'));
    // From anyone else: ignored.
    w.message({ v: 1, t: 'hana:email-revoked', ok: true }, EVIL, v);
  });
});
