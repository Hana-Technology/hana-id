// The preview checks end to end on the local e2e stack, with the preview switched on: E2E_ENV's auth origin is routed
// to the preview build (LIVE_SMOKE_PREVIEW_UPSTREAM), and the chains' providers (`.test` names) are answered in the
// browser context by core's scripted node. Nothing leaves the machine. Four runs: a pass on both chains, a provider's
// 429, a policy that leaves a provider out, and a card that isn't the one expected.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type BrowserContext, type Route } from '@playwright/test';
import { type World, answer, world } from '../../../../packages/core/test/evm-preview/fake-node.ts';
import { routeLiveSmokePreview } from '../../../e2e/src/browser-routes.ts';
import { E2E_ENV, LIVE_SMOKE_PREVIEW_UPSTREAM, PREVIEW_RPCS } from '../../../e2e/src/stack.ts';
import { PLAIN_SEND_TO, WETH9, WETH9_DEPOSIT_SELECTOR } from '../../src/calls.ts';
import { Budget, capsFor, readBudgetFile } from '../budget.ts';
import { defaultChecks } from '../checks/index.ts';
import type { PageServer } from '../page-server.ts';
import { profileDir } from '../profiles.ts';
import { defaultLaunch, runSmoke, type Launch } from '../run.ts';
import type { Verdict } from '../verdicts.ts';
import { emailSignIn, e2eOrigins, startTestPage } from './helpers.ts';

test.describe.configure({ retries: 0 });

const origins = e2eOrigins(true);
const AUTH = new URL(E2E_ENV.authOrigin).origin;
const chainOf = (origin: string): number | null => {
  for (const [id, c] of Object.entries(PREVIEW_RPCS)) if (c.rpc === origin || c.rpcFallback === origin) return Number(id);
  return null;
};
const word = (v: bigint | string) => (typeof v === 'string' ? v.slice(2).toLowerCase().padStart(64, '0') : v.toString(16).padStart(64, '0'));

/** How the stand-ins answer: per chain, the WETH deposit and the plain send; or a status for one provider. */
interface Scenario {
  /** The deposit's world for the wallet `me`; default: 1 wei leaves, 1 WETH9 unit arrives, WETH9 logs its Deposit. */
  deposit?: (chainId: number, me: string) => World;
  /** A provider (origin) that answers this status to every POST. */
  refuse?: { origin: string; status: number };
  /** A provider (host) left out of `/approve`'s connect-src. */
  cspDrop?: string;
}

const depositWorld = (chainId: number, me: string): World => {
  const weth = (WETH9[chainId] as string).toLowerCase();
  return world({ chainId, before: { native: 10n ** 18n }, change: { native: -1n, [weth]: 1n }, user: { kind: 'ok', gasUsed: 45_000n, logs: [{ address: weth, topics: [DEPOSIT_TOPIC, `0x${word(me)}`], data: `0x${word(1n)}` }] } });
};
/** The plain send: 1 wei leaves for the burn address, as its exact card says. */
/** The send to yourself: nothing moves but the fee. */
const selfWorld = (chainId: number): World => world({ chainId, before: { native: 10n ** 18n }, user: { kind: 'ok', gasUsed: 21_000n, logs: [] } });
const plainWorld = (chainId: number): World => world({ chainId, before: { native: 10n ** 18n }, change: { native: -1n }, user: { kind: 'ok', gasUsed: 21_000n, logs: [] } });

/** keccak-256 of `Deposit(address,uint256)`, WETH9's event (copied: only the approval window may import the preview module). */
const DEPOSIT_TOPIC = '0xe1fffcc4923d04b559f4d29a8bfc6cda04eb5b0d3c460751c2402c5c5cc9109c';

let scenario: Scenario = {};

/** The persistent context, with the preview build behind the auth origin and the providers scripted. */
const launch: Launch = async (engine, dir, options) => {
  const context: BrowserContext = await defaultLaunch(engine, dir, options);
  await routeLiveSmokePreview(context);
  // Registered after, so tried first: `/approve` with one provider taken out of its policy, when the scenario asks.
  await context.route(
    (url) => url.origin === AUTH && url.pathname === '/approve' && scenario.cspDrop !== undefined,
    async (route: Route) => {
      const u = new URL(route.request().url());
      const res = await route.fetch({ url: `${LIVE_SMOKE_PREVIEW_UPSTREAM}${u.pathname}${u.search}`, maxRedirects: 0, timeout: 0 });
      const headers = res.headers();
      const drop = scenario.cspDrop as string;
      if (headers['content-security-policy']) headers['content-security-policy'] = headers['content-security-policy'].split(' ').filter((t) => !t.includes(drop)).join(' ');
      await route.fulfill({ response: res, headers }).catch(() => undefined);
    },
  );
  await context.route(
    (url) => chainOf(url.origin) !== null,
    async (route: Route) => {
      const r = route.request();
      const origin = new URL(r.url()).origin;
      const cors = { 'access-control-allow-origin': AUTH, 'access-control-allow-methods': 'POST', 'access-control-allow-headers': 'content-type' };
      if (r.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
      if (scenario.refuse?.origin === origin) return route.fulfill({ status: scenario.refuse.status, headers: { ...cors, 'content-type': 'application/json' }, body: '{"error":"too many requests"}' });
      const body = r.postData() ?? '';
      const chainId = chainOf(origin) as number;
      if (!wallet) throw new Error('the scripted providers need the signed-in wallet');
      const me = wallet;
      const w = body.includes(WETH9_DEPOSIT_SELECTOR.slice(2)) ? (scenario.deposit ?? depositWorld)(chainId, me) : body.toLowerCase().includes(PLAIN_SEND_TO.slice(2).toLowerCase()) ? plainWorld(chainId) : selfWorld(chainId);
      await route.fulfill({ status: 200, headers: { ...cors, 'content-type': 'application/json' }, body: JSON.stringify(answer(w, body)) }).catch(() => undefined);
    },
  );
  return context;
};

let server: PageServer;
const profiles = mkdtempSync(join(tmpdir(), 'lsr-preview-profiles-'));
const signIns = { n: 0 };
/** The signed-in wallet: the scripted answers' logs name it, as a real node's would. */
let wallet: string | null = null;
const email = `live-smoke-preview-${Date.now()}@example.com`;
test.beforeAll(async () => {
  server = await startTestPage();
});
test.afterAll(() => server?.close());

async function run(ids: string[], s: Scenario): Promise<{ verdicts: Record<string, Verdict>; budget: Budget; log: string[] }> {
  scenario = s;
  const budget = new Budget(capsFor(origins, readBudgetFile()));
  const log: string[] = [];
  const out = await runSmoke({
    origins,
    engines: ['chromium'],
    checks: defaultChecks().select(ids),
    signIn: async (...a) => {
      const r = await emailSignIn(email, signIns)(...a);
      if (r.ok) wallet = r.address;
      return r;
    },
    pageUrl: `${server.origin}/`,
    profileDirOf: (engine) => profileDir(profiles, engine),
    budget,
    launch,
    headless: true,
    staggerMs: 0,
    signInTimeoutMs: 60_000,
    log: (l) => log.push(l),
  });
  log.push(JSON.stringify(out.ledger.hosts().filter((h) => /e2e-preview/u.test(h.host))));
  return { verdicts: Object.fromEntries(out.results.map((r) => [r.check, r.verdict])), budget, log };
}

const [BASE_RPC, BASE_FALLBACK] = [new URL(PREVIEW_RPCS[84532].rpc), new URL(PREVIEW_RPCS[84532].rpcFallback)];
const SEPOLIA_FALLBACK = new URL(PREVIEW_RPCS[11155111].rpcFallback);

test('a pass on both chains: the deposit’s card (the coin leaving, an unlisted token arriving), signed; the plain send (1 wei to the burn address) silent; the send to yourself’s “nothing moved” card; both providers asked', async () => {
  const ids = ['login-policy', 'unknown-call-84532', 'plain-send-84532', 'self-send-84532', 'unknown-call-11155111', 'plain-send-11155111', 'self-send-11155111'];
  const { verdicts, budget, log } = await run(ids, {});
  test.info().annotations.push({ type: 'window', description: log.filter((l) => / slot /u.test(l)).join('\n') });
  expect(verdicts, log.join('\n')).toEqual(Object.fromEntries(ids.map((id) => [id, { kind: 'passed' }])));
  expect(budget.overCap()).toEqual([]);
  for (const h of origins.previewHosts['84532'] ?? []) expect(budget.spentOf(h)).toBeGreaterThan(0);
});

test('a provider’s 429: the window’s verdict names it, nothing more goes to it, and its chain’s next check is not run', async () => {
  const { verdicts, budget, log } = await run(['unknown-call-84532', 'plain-send-84532'], { refuse: { origin: BASE_RPC.origin, status: 429 } });
  expect(verdicts['unknown-call-84532'], log.join('\n')).toMatchObject({ kind: 'provider', host: BASE_RPC.host, cause: 'quota' });
  expect(verdicts['plain-send-84532']).toMatchObject({ kind: 'not-run-budget', host: BASE_RPC.host });
  expect(budget.refusedOf(BASE_RPC.host)).toBe('HTTP 429');
  expect(budget.refusedOf(BASE_FALLBACK.host)).toBeNull();
});

test('a policy that leaves a provider out: ours, the CSP named', async () => {
  const { verdicts, log } = await run(['unknown-call-11155111'], { cspDrop: SEPOLIA_FALLBACK.host });
  const v = verdicts['unknown-call-11155111'];
  expect(v, log.join('\n')).toMatchObject({ kind: 'ours' });
  expect((v as { reason: string }).reason).toContain(`Content Security Policy refused ${SEPOLIA_FALLBACK.host}`);
});

test('a card that isn’t the expected one (WETH9 logs its Deposit but its balance doesn’t rise): ours, both providers answered', async () => {
  const notRisen = (chainId: number, me: string): World => ({ ...depositWorld(chainId, me), change: { native: -1n } });
  const { verdicts, log } = await run(['unknown-call-84532'], { deposit: notRisen });
  const v = verdicts['unknown-call-84532'];
  expect(v, log.join('\n')).toMatchObject({ kind: 'ours' });
  expect((v as { reason: string }).reason).toMatch(/^expected .*providers: base\.e2e-preview\.test \d+× \[200\]/u);
  expect(signIns.n).toBe(1);
});
