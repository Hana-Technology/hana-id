// The helper against real Playwright (local headless Chromium), so the fakes can't drift from it again. No network:
// the test page and the sign-in window are answered by `context.route` inside the browser, and the inbox is a fake
// fetch. Playwright comes from apps/e2e's own dependency (no new package here); skipped only when that Chromium is not
// installed (`pnpm --filter @hana-id/e2e e2e:install`).
import { existsSync } from 'node:fs';
import { mkdtemp, readdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { signIn } from '../signin.ts';
import type { SignInContext, SignInPage } from '../types.ts';
import { DEFAULT_SECRETS as S, SENDER, codeMail, secretFile } from './fakes.ts';

type PW = typeof import('../../../../../node_modules/.pnpm/playwright-core@1.64.1/node_modules/playwright-core/types/types');
type Browser = import('../../../../../node_modules/.pnpm/playwright-core@1.64.1/node_modules/playwright-core/types/types').Browser;
type BrowserContext = import('../../../../../node_modules/.pnpm/playwright-core@1.64.1/node_modules/playwright-core/types/types').BrowserContext;

const E2E = fileURLToPath(new URL('../../../../e2e/package.json', import.meta.url));
const pw = createRequire(E2E)('@playwright/test') as { chromium: PW['chromium'] };
const installed = existsSync(pw.chromium.executablePath());

const AUTH = 'https://auth.test.example';
const PAGE = 'http://localhost:5176';

// The test calls page: Sign in opens the sign-in window; the window's Continue tells it, and it says signed in.
const PAGE_HTML = `<!doctype html><body data-state="signed-out"><button data-action="login" onclick="window.open('${AUTH}/login/email#r', 'hana-login')">Sign in</button>
<script>addEventListener('message', (e) => { if (e.origin === '${AUTH}' && e.data === 'ok') document.body.dataset.state = 'signed-in'; });</script></body>`;
const POPUP_HTML = `<!doctype html><body><form id="f"><input id="email-address" type="email"><button id="email-send" type="button">Send code</button></form>
<script>
document.getElementById('email-send').onclick = () => {
  document.getElementById('f').innerHTML = '<input id="email-code"><button id="email-verify" type="button">Continue</button>';
  document.getElementById('email-verify').onclick = () => { if (document.getElementById('email-code').value === '${S.code}') { opener.postMessage('ok', '*'); window.close(); } };
};
</script></body>`;

async function newContext(browser: Browser, options: Parameters<Browser['newContext']>[0] = {}): Promise<BrowserContext> {
  const context = await browser.newContext(options);
  await context.route('**/*', (route) => {
    const u = new URL(route.request().url());
    if (u.origin === PAGE) return route.fulfill({ contentType: 'text/html', body: PAGE_HTML });
    if (u.origin === AUTH) return route.fulfill({ contentType: 'text/html', body: POPUP_HTML });
    return route.abort();
  });
  return context;
}

async function ctxFor(contextOptions: SignInContext['contextOptions']): Promise<SignInContext> {
  let sent = false;
  return {
    mailboxPath: await secretFile(S),
    expectedFrom: SENDER,
    authOrigin: AUTH,
    pageOrigin: PAGE,
    contextOptions,
    budget: { take: () => true },
    env: {},
    // Real time, short waits: the mail is there from the second read on.
    sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 20))),
    fetch: (async () => {
      const messages = sent ? [codeMail(S, Date.now())] : [];
      sent = true;
      return new Response(JSON.stringify({ count: messages.length, messages }), { status: 200 });
    }) as unknown as typeof fetch,
  };
}

describe.skipIf(!installed)('signIn against real Playwright (headless Chromium, no network)', () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await pw.chromium.launch({ headless: true });
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  });

  it('a real Page is a SignInPage, and tracing.stop() with no path never throws, on or off', async () => {
    const context = await newContext(browser);
    const page = await context.newPage();
    const asSeam: SignInPage = page;
    expect(asSeam.url()).toBe('about:blank');
    await expect(context.tracing.stop()).resolves.toBeUndefined();
    await context.tracing.start({ screenshots: true, snapshots: true });
    await expect(context.tracing.stop()).resolves.toBeUndefined();
    await context.close();
  }, 30_000);

  it('signs in through a real popup; a trace the runner started is discarded before typing', async () => {
    const context = await newContext(browser);
    const page = await context.newPage();
    await page.goto(`${PAGE}/`);
    await context.tracing.start({ screenshots: true, snapshots: true });
    const r = await signIn(page, await ctxFor({}));
    expect(r).toMatchObject({ ok: true, alreadySignedIn: false });
    // Discarded, not saved: a stop with a path now writes no trace file.
    const dir = await mkdtemp(join(tmpdir(), 'lss-trace-'));
    await context.tracing.stop({ path: join(dir, 'trace.zip') }).catch(() => undefined);
    expect(await readdir(dir)).toEqual([]);
    await context.close();
  }, 30_000);

  it('a context really recording video is refused, both from its options and from page.video()', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'lss-video-'));
    const context = await newContext(browser, { recordVideo: { dir } });
    const page = await context.newPage();
    await page.goto(`${PAGE}/`);
    expect(await signIn(page, await ctxFor({ recordVideo: { dir } }))).toMatchObject({ ok: false, failure: 'recording-on' });
    // A runner that passed the wrong options: the page's own video still refuses it.
    const r = await signIn(page, await ctxFor({}));
    expect(r).toMatchObject({ ok: false, failure: 'recording-on' });
    expect(r.line).toContain('the page records video');
    await context.close();
  }, 30_000);

  it('a real page on another origin is refused before Sign in is clicked', async () => {
    const context = await newContext(browser);
    const page = await context.newPage();
    expect(await signIn(page, await ctxFor({}))).toMatchObject({ ok: false, failure: 'wrong-origin' });
    await context.close();
  }, 30_000);
});
