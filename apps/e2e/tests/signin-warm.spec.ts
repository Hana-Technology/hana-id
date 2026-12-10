// D994 (cut 9) in real browsers, under the vault page's real Content-Security-Policy: while the user is at Google the
// vault frame reads `get_config` once on the env's second NEAR provider and sends google-match's own preflight (a bare
// OPTIONS) to the email issuer. Both are answered (so the policy as written lets them through), both leave before the
// token exists, and neither carries anything of the user. No request is held or reordered.
import type { BrowserContext, Page, Request } from '@playwright/test';
import { GOOGLE_AUTH_URL } from '../src/google-stub.ts';
import { ISSUER_URL, NEAR_RPC_FALLBACK, VAULT_ORIGIN } from '../src/stack.ts';
import { clickAction, clickMayClose, closeOf, expect, newApp, okValue, openPartner, test } from './fixtures.ts';

const MATCH = `${ISSUER_URL}/v1/email/google-match`;
const newSub = (): string => `1${Array.from(crypto.getRandomValues(new Uint8Array(20)), (b) => String(b % 10)).join('')}`;
const rand = (): string => crypto.randomUUID().replace(/-/gu, '').slice(0, 10);

interface Seen {
  kind: 'second' | 'issuer';
  method: string;
  url: string;
  body: string | null;
  headers: Record<string, string>;
  frameOrigin: string;
  status: number | null;
  /** The Google page had not been opened yet when this left. */
  beforeGoogle: boolean;
}

/** Every request the context's pages sent the second provider and the issuer's google-match, in order. */
function watch(context: BrowserContext): { seen: Seen[]; failed: string[]; atGoogle: () => void } {
  const seen: Seen[] = [];
  const failed: string[] = [];
  const of = new Map<Request, Seen>();
  let google = false;
  context.on('request', (r) => {
    const url = r.url();
    const kind = url.startsWith(NEAR_RPC_FALLBACK) ? 'second' : url === MATCH ? 'issuer' : null;
    if (!kind) return;
    const entry: Seen = { kind, method: r.method(), url, body: r.postData(), headers: r.headers(), frameOrigin: new URL(r.frame().url()).origin, status: null, beforeGoogle: !google };
    of.set(r, entry);
    seen.push(entry);
  });
  context.on('response', (res) => {
    const entry = of.get(res.request());
    if (entry) entry.status = res.status();
  });
  context.on('requestfailed', (r) => {
    if (of.has(r)) failed.push(`${r.method()} ${r.url()}: ${r.failure()?.errorText ?? ''}`);
  });
  return {
    seen,
    failed,
    atGoogle: () => {
      google = true;
    },
  };
}

/** Starts recording every CSP violation in the vault frame (the warm-up must fit the policy as written). */
async function vaultViolations(page: Page): Promise<void> {
  const frame = page.frames().find((f) => f.url().startsWith(VAULT_ORIGIN));
  if (!frame) throw new Error('no vault frame');
  await frame.evaluate(() => {
    const w = window as unknown as { __csp?: string[] };
    w.__csp = [];
    document.addEventListener('securitypolicyviolation', (e) => w.__csp!.push(`${e.effectiveDirective} ${e.blockedURI}`));
  });
}
const readViolations = (page: Page): Promise<string[]> => page.frames().find((f) => f.url().startsWith(VAULT_ORIGIN))!.evaluate(() => (window as unknown as { __csp: string[] }).__csp);

test('an app with email login: the second provider and the issuer are warmed from the vault frame before the token exists', async ({ page, google }) => {
  const sub = newSub();
  google.accounts = [{ sub, label: 'Warm', email: `e2e-warm-${rand()}@mail-e2e.example.com`, emailVerified: true }];
  const w = watch(page.context());
  const app = await newApp({ loginMethods: 'google,email' });
  await openPartner(page, app);
  await vaultViolations(page);

  const popupP = page.waitForEvent('popup');
  await clickAction(page, 'login', 'login');
  const popup = await popupP;
  await popup.waitForSelector('#continue-google');
  // The method screen is up and the user has not chosen: nothing is warmed for an address sign-in.
  expect(w.seen).toEqual([]);
  await popup.click('#continue-google');
  await popup.waitForURL(`${GOOGLE_AUTH_URL}**`);
  // The user is at Google, and stays there until the click below: both requests leave and are answered meanwhile.
  await expect.poll(() => w.seen.filter((s) => s.status !== null).map((s) => `${s.kind} ${s.method}`).sort(), { timeout: 10_000 }).toEqual(['issuer OPTIONS', 'second POST']);
  w.atGoogle();
  const [issuer] = w.seen.filter((s) => s.kind === 'issuer');
  const [second] = w.seen.filter((s) => s.kind === 'second');
  for (const s of [issuer!, second!]) {
    expect(s.frameOrigin).toBe(VAULT_ORIGIN);
    expect(s.beforeGoogle).toBe(true);
    expect(s.headers.authorization).toBeUndefined();
    expect(s.headers.cookie).toBeUndefined();
    expect(JSON.stringify([s.url, s.body, s.headers])).not.toContain(app.pk);
  }
  expect(issuer!.status).toBe(204);
  expect(issuer!.body).toBeNull();
  expect(second!.status).toBe(200);
  const rpc = JSON.parse(second!.body!) as { method: string; params: Record<string, unknown> };
  expect(rpc.method).toBe('query');
  expect(rpc.params).toMatchObject({ request_type: 'call_function', method_name: 'get_config', args_base64: Buffer.from('{}').toString('base64') });

  await clickMayClose(popup, '#account-0');
  await closeOf(popup);
  expect((await okValue<{ evm: string }>(page, 'login')).evm).toMatch(/^0x/u);
  // The sign-in itself: one google-match POST, after the warm-up; the warm-up was sent once.
  const match = w.seen.filter((s) => s.kind === 'issuer' && s.method !== 'OPTIONS');
  expect(match.map((s) => [s.method, s.status, s.beforeGoogle])).toEqual([['POST', 200, false]]);
  expect(w.seen.filter((s) => s.kind === 'issuer' && s.method === 'OPTIONS' && s.beforeGoogle)).toHaveLength(1);
  expect(w.seen.filter((s) => s.kind === 'second' && (JSON.parse(s.body!) as { params: { method_name?: string } }).params.method_name === 'get_config' && s.beforeGoogle)).toHaveLength(1);
  expect(w.failed).toEqual([]);
  expect(await readViolations(page)).toEqual([]);
});

test('a Google-only app: the second provider and google-record’s address are warmed (D1006); google-match hears nothing, and the record leaves only after the sign-in', async ({ page, google }) => {
  google.accounts = [{ sub: newSub(), label: 'WarmG', email: `e2e-warm-g-${rand()}@gmail.com`, emailVerified: true }];
  const w = watch(page.context());
  // Every request to google-record's address, in order, with what it carried and whether Google's page was still open.
  const record: { method: string; body: string | null; key: string | undefined; auth: string | undefined; frameOrigin: string; atGoogle: boolean }[] = [];
  let atGoogle = true;
  page.context().on('request', (r) => {
    if (r.url() !== MATCH.replace('google-match', 'google-record')) return;
    record.push({ method: r.method(), body: r.postData(), key: r.headers()['x-hana-key'], auth: r.headers().authorization, frameOrigin: new URL(r.frame().url()).origin, atGoogle });
  });
  const app = await newApp({ loginMethods: 'google' });
  await openPartner(page, app);
  await vaultViolations(page);
  const popupP = page.waitForEvent('popup');
  await clickAction(page, 'login', 'login');
  const popup = await popupP;
  await popup.waitForURL(`${GOOGLE_AUTH_URL}**`);
  await expect.poll(() => w.seen.filter((s) => s.status !== null).map((s) => `${s.kind} ${s.method} ${s.status}`), { timeout: 10_000 }).toContain('second POST 200');
  // The user is still at Google: the empty request to google-record's address has left the vault frame (the browser
  // may add its own preflight, a second OPTIONS), and nothing else has.
  await expect.poll(() => record.length, { timeout: 10_000 }).toBeGreaterThan(0);
  for (const r of record) expect(r).toEqual({ method: 'OPTIONS', body: null, key: undefined, auth: undefined, frameOrigin: VAULT_ORIGIN, atGoogle: true });
  atGoogle = false;
  await clickMayClose(popup, '#account-0');
  await closeOf(popup);
  expect((await okValue<{ evm: string }>(page, 'login')).evm).toMatch(/^0x/u);
  // The record itself: one POST, after the sign-in, and no warm-up after the user left Google.
  await expect.poll(() => record.filter((r) => r.method === 'POST').length, { timeout: 10_000 }).toBe(1);
  expect(record.filter((r) => !r.atGoogle).map((r) => r.method).filter((m) => m !== 'POST').length).toBeLessThanOrEqual(1);
  expect(w.seen.filter((s) => s.kind === 'issuer')).toEqual([]);
  expect(w.failed).toEqual([]);
  expect(await readViolations(page)).toEqual([]);
});
