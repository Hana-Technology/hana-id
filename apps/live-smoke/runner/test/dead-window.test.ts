// The real runSmoke and the real checks in headless Chromium, on pages answered inside the browser (no network): an
// approval window that never works, then a check whose window does. The first is judged on what was seen (never "the
// check threw"), and leaves nothing behind that fails the second. Skipped when Playwright's Chromium isn't installed.
import { existsSync } from 'node:fs';
import { type Browser, chromium } from '@playwright/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Budget } from '../budget.ts';
import { defaultChecks } from '../checks/index.ts';
import type { SmokeOrigins } from '../origins.ts';
import { runSmoke } from '../run.ts';
import type { Verdict } from '../verdicts.ts';

const AUTH = 'https://auth.test.example';
const PROVIDERS = ['a.test.example', 'b.test.example'];
const CSP = `connect-src ${PROVIDERS.map((h) => `https://${h}`).join(' ')}`;
const IDS = ['personal-sign', 'unknown-call-84532', 'plain-send-84532'];

const origins: SmokeOrigins = {
  env: 'sandbox-x',
  authOrigin: AUTH,
  vaultOrigin: AUTH,
  apiUrl: AUTH,
  emailIssuerUrl: null,
  ourHosts: new Set(['auth.test.example']),
  previewHosts: { '84532': PROVIDERS },
  nearHosts: [],
  providerHosts: new Set(PROVIDERS),
};

/** As the real page and vault: one named window, reused while open; closed without an answer, the call gets its 4001. */
const PAGE = `<!doctype html><body data-state="signed-in"><span data-address>0x1</span>${IDS.map((id) => `<button data-call="${id}" data-result="idle">${id}</button>`).join('')}<script>
let win = null, running = null;
const end = (result, code) => { if (!running) return; running.dataset.result = result; if (code) running.dataset.errorCode = code; running = null; };
document.querySelectorAll('button').forEach((b) => { b.onclick = () => { if (running) return; running = b; delete b.dataset.errorCode; b.dataset.result = 'running'; win = window.open('${AUTH}/approve', 'w'); }; });
addEventListener('message', (e) => end(e.data, e.data === 'rejected' ? '4001' : null));
setInterval(() => { if (running && win?.closed) end('rejected', '4001'); }, 200);
</script></body>`;

/** A quiet window (the plain send's), with both providers asked. `reload`: it reloads itself once while it is read. */
const quietWindow = (o: { reload?: boolean; answers?: boolean } = {}) => `<!doctype html><body><div class="preview-slot"></div><button>Approve</button><button>Reject</button><script>
document.querySelector('.preview-slot').dataset.state = 'none';
document.querySelectorAll('button').forEach((b) => { b.onclick = () => { ${o.answers === false ? '' : "opener.postMessage(b.textContent === 'Approve' ? 'signed' : 'rejected', '*'); window.close();"} }; });
if (${o.reload === true} && !sessionStorage.again) { sessionStorage.again = '1'; setTimeout(() => location.reload(), 700); }
else for (const h of ${JSON.stringify(PROVIDERS)}) fetch('https://' + h + '/', { method: 'POST', body: '{"method":"eth_simulateV1"}' });
</script></body>`;

interface Answer {
  status?: number;
  body: string;
}

describe.skipIf(!existsSync(chromium.executablePath()))('a window that never works, then one that does', () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch({ headless: true });
  }, 60_000);
  afterAll(() => browser?.close(), 60_000);

  /** The checks `ids`, each opening the next of `windows` (the last one again after that). */
  async function run(ids: string[], windows: Answer[]): Promise<Record<string, Verdict>> {
    let opened = 0;
    const out = await runSmoke({
      origins,
      engines: ['chromium'],
      checks: defaultChecks().select(ids),
      signIn: () => Promise.reject(new Error('already signed in')),
      pageUrl: 'http://localhost:5176/',
      profileDirOf: () => '',
      budget: new Budget(new Map(PROVIDERS.map((h) => [h, 99]))),
      settleMs: 0,
      launch: async () => {
        const context = await browser.newContext();
        await context.route('**/*', (route) => {
          const u = new URL(route.request().url());
          if (PROVIDERS.includes(u.host)) return route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*' }, contentType: 'application/json', body: '{}' });
          if (u.origin !== AUTH) return route.fulfill({ contentType: 'text/html', body: PAGE });
          const w = windows[Math.min(opened, windows.length - 1)]!;
          opened += 1;
          return route.fulfill({ status: w.status ?? 200, headers: w.status ? {} : { 'content-security-policy': CSP }, contentType: 'text/html', body: w.body });
        });
        return context;
      },
    });
    return Object.fromEntries(out.results.map((r) => [r.check, r.verdict]));
  }

  const healthy: Answer = { body: quietWindow() };

  it.concurrent.each<[string, string, Answer, RegExp]>([
    ['the preview check, /approve answers 500', 'unknown-call-84532', { status: 500, body: 'error' }, /^auth\.test\.example answered HTTP 500$/u],
    ['the preview check, a blank window', 'unknown-call-84532', { body: '<!doctype html><p>nothing</p>' }, /^expected the approval window showing the request with its Approve button/u],
    ['personal_sign, /approve answers 500', 'personal-sign', { status: 500, body: 'error' }, /^auth\.test\.example answered HTTP 500$/u],
    ['personal_sign, a blank window', 'personal-sign', { body: '<!doctype html><p>nothing</p>' }, /^expected the approval window showing personal_sign/u],
    ['personal_sign, Approve pressed and no result', 'personal-sign', { body: quietWindow({ answers: false }) }, /^expected data-result "signed", got "no result"/u],
  ])('%s: ours, by what was seen, and the next check passes', async (_name, id, dead, reason) => {
    const verdicts = await run([id, 'plain-send-84532'], [dead, healthy]);
    expect(verdicts[id]).toMatchObject({ kind: 'ours', reason: expect.stringMatching(reason) });
    expect(verdicts['plain-send-84532']).toEqual({ kind: 'passed' });
  }, 120_000);

  it.concurrent('Reject pressed and no result: ours, and the window is closed for the next check', async () => {
    const verdicts = await run(['plain-send-84532', 'personal-sign'], [{ body: quietWindow() }]);
    expect(verdicts).toEqual({ 'personal-sign': { kind: 'passed' }, 'plain-send-84532': { kind: 'passed' } });
    const stuck = await run(['plain-send-84532'], [{ body: quietWindow({ answers: false }) }]);
    expect(stuck['plain-send-84532']).toMatchObject({ kind: 'ours', reason: expect.stringContaining('data-result "rejected" after Reject, got "no result"') });
  }, 120_000);

  it.concurrent('a window that reloads itself while the check reads it is read again, not a check that threw', async () => {
    expect(await run(['plain-send-84532'], [{ body: quietWindow({ reload: true }) }])).toEqual({ 'plain-send-84532': { kind: 'passed' } });
  }, 120_000);
});
