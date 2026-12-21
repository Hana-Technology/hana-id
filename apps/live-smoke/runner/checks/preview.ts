// Check 1 of the plan, the EVM preview, per chain (Base Sepolia, Sepolia): the unknown call (1 wei into the chain's
// pinned WETH9), the plain send (1 wei to the burn address) and the send to yourself (0), each in the real approval
// window. The unknown call shows the "Test run" card with the coin leaving and is approved (it must come back signed);
// the plain send shows no preview at all (no line, no card) and the send to yourself the "nothing moved" card, while
// both providers are asked, and both are rejected. Every window also has its `/approve` policy read: `connect-src` must list the
// chain's providers. The window's requests are the pages' own: no retry here, and the budget is asked before each
// window starts (each check plans its calls per provider, `uses`).
import type { BrowserContext, ConsoleMessage, Page, Request } from '@playwright/test';
import type { CheckContext, SmokeCheck } from '../checks.ts';
import { hostOf } from '../ledger.ts';
import type { Verdict } from '../verdicts.ts';
import { approveWindow, callResult, openCallWindow } from './window.ts';
import { expectPlainSend, expectSelfSend, expectUnknownCall, loginPolicyVerdict, previewVerdict, refuseOnCors, type Expectation, type ProviderAnswers, type WindowSnapshot } from './preview-evidence.ts';

export const PREVIEW_CHAINS = [84532, 11155111] as const;

/**
 * Calls one window plans per provider: a block read and the eth_simulateV1 rounds (at most 4 per endpoint, core's
 * MAX_CALLS_PER_ENDPOINT), plus, for the approved one, Approve's re-check. The budget's cap per provider covers both
 * windows of its chain.
 */
export const PLANNED_CALLS = Object.freeze({ 'unknown-call': 6, 'plain-send': 4, 'self-send': 4 });

type Kind = 'unknown-call' | 'plain-send' | 'self-send';

/** Per kind: the button pressed, the result the page must then show, and what the window must show. */
export interface KindPlan {
  decision: 'Approve' | 'Reject';
  want: 'signed' | 'rejected';
  expect(s: WindowSnapshot, simulatePosts: Readonly<Record<string, number>>, providers: readonly string[]): Expectation;
}

/** Only the unknown call is signed (one signature per chain proves it comes back); both sends are rejected. */
export const KIND_PLANS: Readonly<Record<Kind, KindPlan>> = Object.freeze({
  'unknown-call': Object.freeze<KindPlan>({ decision: 'Approve', want: 'signed', expect: (s) => expectUnknownCall(s) }),
  'plain-send': Object.freeze<KindPlan>({ decision: 'Reject', want: 'rejected', expect: expectPlainSend }),
  'self-send': Object.freeze<KindPlan>({ decision: 'Reject', want: 'rejected', expect: expectSelfSend }),
});

/** How long the window's test run may take before the check judges what it shows (the window's own limit is 8 s). */
const RUN_WAIT_MS = 15_000;

// ---- the probe inside the approval window ----

interface ProbeState {
  states: string[];
  blocked: string[];
}

/**
 * Runs in every page of the context, acts only in the approval window (`authOrigin`): it records the preview slot's
 * `data-state` changes and each `securitypolicyviolation`'s blocked URL. It reads the page; it changes nothing.
 */
function probe(authOrigin: string): void {
  if (location.origin !== authOrigin) return;
  const w = window as unknown as { __lsPreview?: ProbeState };
  if (w.__lsPreview) return;
  const state: ProbeState = { states: [], blocked: [] };
  w.__lsPreview = state;
  addEventListener('securitypolicyviolation', (e) => {
    if (e.effectiveDirective === 'connect-src') state.blocked.push(e.blockedURI);
  });
  const seen = () => {
    const slot = document.querySelector('.preview-slot');
    const s = slot?.getAttribute('data-state');
    if (s && state.states.at(-1) !== s) state.states.push(s);
  };
  new MutationObserver(seen).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-state'] });
}

const probed = new WeakSet<BrowserContext>();

async function installProbe(context: BrowserContext, authOrigin: string): Promise<void> {
  if (probed.has(context)) return;
  probed.add(context);
  await context.addInitScript(probe, authOrigin);
}

async function snapshot(popup: Page): Promise<{ snap: WindowSnapshot; blocked: string[] }> {
  return popup.evaluate(() => {
    const st = (window as unknown as { __lsPreview?: ProbeState }).__lsPreview ?? { states: [], blocked: [] };
    const slot = document.querySelector('.preview-slot');
    const card = slot?.querySelector('section.preview-card') ?? null;
    const rows = [...(card?.querySelectorAll('.preview-row') ?? [])].map((r) => ({
      dir: r.classList.contains('in') ? ('in' as const) : ('out' as const),
      kind: [...(r.querySelector('.tok')?.classList ?? [])].find((c) => c !== 'tok') ?? '',
      label: r.getAttribute('aria-label') ?? '',
    }));
    const alerts = [...(slot?.querySelectorAll('.jp-alert-danger, .jp-alert-warning') ?? [])].map((a) => ({
      level: a.classList.contains('jp-alert-danger') ? ('danger' as const) : ('warning' as const),
      code: [...a.classList].find((c) => c !== 'preview-line' && !c.startsWith('jp-')) ?? 'line',
    }));
    return { snap: { states: [...st.states], card: card !== null, complete: card?.getAttribute('data-complete') === 'true', rows, alerts, text: (slot?.textContent ?? '').replace(/\s+/gu, ' ') }, blocked: [...st.blocked] };
  });
}

// ---- what the window asked the providers ----

interface Watch {
  csp(): string | null;
  consoleLines(): string[];
  simulatePosts(): Record<string, number>;
  answers(): Promise<ProviderAnswers[]>;
  stop(): void;
}

/** Listens on the context for one window: its `/approve` policy, its console's CSP lines and its provider calls. */
function watch(context: BrowserContext, authOrigin: string, providers: readonly string[]): Watch {
  let csp: string | null = null;
  const lines: string[] = [];
  const posts: Record<string, number> = {};
  const answered: Promise<{ host: string; status: number; bytes: number; ms: number; cors: boolean } | null>[] = [];
  const onRequest = (r: Request) => {
    const host = hostOf(r.url());
    if (!host || !providers.includes(host) || r.method() !== 'POST') return;
    // The method name only: the body is tested here and dropped.
    if (/"eth_simulateV1"/u.test(r.postData() ?? '')) posts[host] = (posts[host] ?? 0) + 1;
    const t0 = Date.now();
    answered.push(
      r.response().then(
        async (res) => {
          if (!res) return null;
          // CORS: the answer must allow the window's origin, else the browser hands the page nothing.
          const allow = res.headers()['access-control-allow-origin'];
          return { host, status: res.status(), bytes: (await res.body().catch(() => Buffer.alloc(0))).length, ms: Date.now() - t0, cors: allow === '*' || allow === authOrigin };
        },
        () => null,
      ),
    );
  };
  const onResponse = (res: { url(): string; request(): Request; headers(): Record<string, string> }) => {
    const u = new URL(res.url());
    if (u.origin === authOrigin && u.pathname === '/approve' && res.request().resourceType() === 'document') csp = res.headers()['content-security-policy'] ?? null;
  };
  const onConsole = (m: ConsoleMessage) => {
    const url = m.page()?.url() ?? '';
    // The window's CSP and CORS refusals: Chromium names the blocked URL in both.
    if (url.startsWith(authOrigin) && /Content Security Policy|CORS policy|Access-Control-Allow-Origin/iu.test(m.text())) lines.push(m.text().slice(0, 400));
  };
  context.on('request', onRequest);
  context.on('response', onResponse);
  context.on('console', onConsole);
  return {
    csp: () => csp,
    consoleLines: () => [...lines],
    simulatePosts: () => ({ ...posts }),
    async answers() {
      const got = (await Promise.all(answered)).filter((a): a is NonNullable<typeof a> => a !== null);
      return providers.map((host) => {
        const mine = got.filter((a) => a.host === host);
        return { host, answered: mine.length, statuses: mine.map((a) => a.status), bytes: mine.reduce((n, a) => n + a.bytes, 0), maxMs: Math.max(0, ...mine.map((a) => a.ms)), corsRefused: mine.some((a) => !a.cors) };
      });
    },
    stop() {
      context.off('request', onRequest);
      context.off('response', onResponse);
      context.off('console', onConsole);
    },
  };
}

// ---- the checks ----


/**
 * Waits until the window's test run has said what it says, or RUN_WAIT_MS: the slot past loading; or, for the silent
 * check (the slot stays empty), both providers asked and their answers in, then a moment for the slot to show anything.
 */
async function settled(popup: Page, w: Watch, providers: readonly string[]): Promise<void> {
  const deadline = Date.now() + RUN_WAIT_MS;
  for (;;) {
    if (Date.now() > deadline) return;
    const states = await popup.evaluate(() => (window as unknown as { __lsPreview?: ProbeState }).__lsPreview?.states ?? []).catch(() => [] as string[]);
    const last = states.at(-1);
    if (last && last !== 'loading' && last !== 'rechecking' && last !== 'none') return;
    if ((!last || last === 'none') && providers.every((h) => (w.simulatePosts()[h] ?? 0) > 0) && (await w.answers()).every((a) => a.answered > 0)) {
      await popup.waitForTimeout(1_500);
      return;
    }
    await popup.waitForTimeout(200);
  }
}

function previewCheck(kind: Kind, chainId: number): SmokeCheck {
  const id = `${kind}-${chainId}`;
  const providersOf = (ctx: Pick<CheckContext, 'origins'>) => ctx.origins.previewHosts[String(chainId)] ?? [];
  return {
    id,
    title:
      kind === 'unknown-call'
        ? `the preview's "Test run" card for 1 wei into WETH9 on ${chainId}, approved, comes back signed`
        : kind === 'plain-send'
          ? `a plain send on ${chainId}: no preview line or card, both providers asked`
          : `0 to yourself on ${chainId}: the "nothing moved" card, no red or amber line, both providers asked`,
    uses: (origins) => Object.fromEntries((origins.previewHosts[String(chainId)] ?? []).map((h) => [h, PLANNED_CALLS[kind]])),
    async run(ctx): Promise<Verdict> {
      const { page, origins, ledger } = ctx;
      const providers = providersOf(ctx);
      if (providers.length !== 2) return { kind: 'harness', reason: `envs/${origins.env}.json has no two preview providers for chain ${chainId}` };
      const context = page.context();
      await installProbe(context, origins.authOrigin);
      const seen = ledger.mark();
      const w = watch(context, origins.authOrigin, providers);
      try {
        const popup = await openCallWindow(page, id);
        let expectation: Expectation;

        let blocked: string[] = [];
        if (!popup) expectation = { met: false, expectation: `an approval window for ${id}` };
        else {
          await popup.getByRole('button', { name: 'Approve', exact: true }).waitFor({ state: 'visible', timeout: 20_000 });
          await settled(popup, w, providers);
          const got = await snapshot(popup);
          blocked = got.blocked;
          ctx.log(`${ctx.engine} ${id}: slot ${got.snap.states.join(' → ') || 'never shown'}; card rows ${got.snap.rows.map((r) => r.label).join(' | ') || 'none'}; lines ${got.snap.alerts.map((a) => a.code).join(', ') || 'none'}`);
          const plan = KIND_PLANS[kind];
          expectation = plan.expect(got.snap, w.simulatePosts(), providers);
          await approveWindow(popup, plan.decision);
          const { result, code } = await callResult(page, id);
          // The window stays open a moment for the next request; closed here, so the next check opens its own.
          await popup.waitForEvent('close', { timeout: 5_000 }).catch(() => popup.close().catch(() => {}));
          const { want } = plan;
          if (expectation.met && result !== want) expectation = { met: false, expectation: `data-result "${want}", got "${result}"${code ? ` (code ${code})` : ''}` };
        }
        const verdict = previewVerdict({
          csp: popup ? w.csp() : undefined,
          providers,
          consoleLines: w.consoleLines(),
          blockedUris: blocked,
          base: { responses: seen.responses(), failures: seen.failures(), ourHosts: origins.ourHosts, providerHosts: origins.providerHosts },
          expectation,
          answers: await w.answers(),
        });
        refuseOnCors(verdict, ctx.budget);
        return verdict;
      } finally {
        w.stop();
      }
    },
  };
}

/** The six preview checks, in the order they run: per chain the unknown call, the plain send, then the send to yourself. */
export const previewChecks: readonly SmokeCheck[] = Object.freeze(PREVIEW_CHAINS.flatMap((c) => [previewCheck('unknown-call', c), previewCheck('plain-send', c), previewCheck('self-send', c)]));

/**
 * Once per run (one engine), no window: `GET {authOrigin}/login`, whose policy must name none of the preview's
 * providers. A request of the browser context to our own auth origin; no provider is called.
 */
export const loginPolicyCheck: SmokeCheck = {
  id: 'login-policy',
  title: "/login's Content Security Policy names no preview provider",
  engines: ['chromium'],
  async run({ page, origins }) {
    const res = await page.context().request.get(`${origins.authOrigin}/login`, { maxRedirects: 0 });
    const csp = res.headers()['content-security-policy'] ?? null;
    await res.dispose();
    return loginPolicyVerdict(csp, res.status(), Object.values(origins.previewHosts).flat());
  },
};
