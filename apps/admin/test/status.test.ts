// The System status page's backend (D425; apps/admin/README.md "System status"): `GET /api/status`. Every check's
// green / amber / red / unknown mapping, issues with what they affect and since when, unknown never green, the
// subrequest count of a cold and a warm load (Workers Free: 50), the 30-second isolate cache and its shared read, the
// Access check, and no secret in the answer. The sources are stubbed (the isolate's fetch, the three RPCs, the ledger);
// one test crosses the real API, console and email issuer Workers to prove the three health methods are wired.
import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CHECK_IDS, RUN_INTERVAL_MS } from '../../watchdog/src/checks.ts';
import worker from '../src/index.ts';
import { CRON_LAST_RUN } from '../src/cron.ts';
import { LEDGER_LAST_RUN } from '../src/ledger-cron.ts';
import { type LedgerStore, ledgerSource } from '../src/ledger.ts';
import { probeTiming } from '../src/status-probes.ts';
import { FRESH_MIN_MS, STALE_AFTER_MS, STATUS_CACHE_MS, type StatusAnswer, type Tile, buildStatus, resetStatusCache, statusRoute } from '../src/status.ts';
import { MAX_NEAR_BACKUPS, nearEndpoints } from '../src/status-probes.ts';
import { ADMIN, CERTS_URL, RPC, STAFF_EMAIL, STAFF_SUB, WATCHDOG, WATCHDOG_TOKEN, accessSigner, adminRequest, envWith, json, overrideBinding, staffJwt } from './helpers.ts';
import { resetAccessVerifier } from '../src/access.ts';

const BUILD = '0485faa1c2d3';
const OTHER = '9f8e7d6c5b4a';
const FALLBACK = 'https://rpc-fallback.test.invalid';
const BACKUP = 'https://rpc-backup.test.invalid';
const PK_S = 'ed25519:6E8sCci9badyRkXb3JoRpBj5p8C6Tw41ELDZoiihKEtp';
const PK_O = 'ed25519:3eNPkjVtn4cHy2BUUgnK3E2q4pCs3LMC5eEFrBsPpnnr';
const PK_H = 'ed25519:4kqyRk2KyNBUm2oWT7m8n3fESEFJr3vV3YdBSiHVpDWp';
const E24 = '000000000000000000000000';
const MIN = 60_000;
let NOW = Date.now();

const staff = { actor: { kind: 'hana' as const, id: STAFF_SUB, email: STAFF_EMAIL }, requestId: 'req_statustest01', clientIp: '198.51.100.9' };

// ---- a healthy env, piece by piece (each test changes what it needs) ----

interface World {
  watchdog: Record<string, unknown> | (() => Response | Promise<Response>);
  api: Record<string, unknown> | (() => unknown);
  console: Record<string, unknown> | (() => unknown);
  issuer: Record<string, unknown> | (() => unknown);
  /** D894: AdminRpc.labelControls's answer (partner-labels.test.ts tests the tile's states). */
  labels: Record<string, unknown> | (() => unknown);
  builds: Record<string, string | null>;
  /** Per URL: an answer instead of the healthy one. */
  http: Map<string, () => Response | Promise<Response>>;
  near: { primary: number | 'down'; fallback: number | 'down'; backup: number | 'down' };
  ledger: { ok: boolean; five: unknown; fifteen: unknown; partitions: number; settlement: { pending: number; oldestAt: number | null } } | 'down';
  over: Partial<typeof env>;
}

const relayerFunds = (over: Record<string, unknown> = {}) => ({
  account: 'relayer.test.near',
  exists: true,
  amount: `50${E24}`,
  locked: '0',
  storage_usage: 1000,
  available: `50${E24}`,
  keys: [
    { public_key: PK_S, pool: 'session', allowance: `2${E24}` },
    { public_key: PK_O, pool: 'owner', allowance: `5${E24.slice(1)}` },
    { public_key: PK_H, pool: 'home', allowance: `5${E24}` },
  ],
  other_keys: [],
  at: NOW - MIN,
  thresholds: { balance: { warn: `5${E24}`, critical: `1${E24}` }, session: { warn: `5${E24.slice(1)}`, critical: `1${E24.slice(1)}` }, owner: { warn: `1${E24.slice(1)}`, critical: `2${E24.slice(2)}` }, home: { warn: `1${E24}`, critical: `2${E24.slice(1)}` } },
  ...over,
});

const watchdogBody = (over: Record<string, unknown> = {}) => ({
  service: 'hana-id-watchdog',
  env: 'sandbox-test',
  build: BUILD,
  network: 'testnet',
  now: NOW,
  run_interval_ms: RUN_INTERVAL_MS,
  last_run: { id: 900, started_at: NOW - 70_000, finished_at: NOW - 60_000, outcome: 'ok', first_run: false, checks: CHECK_IDS.map((id) => ({ id, outcome: 'ok' })) },
  silent: false,
  heartbeat: { configured: true, last_ping_at: NOW - MIN, last_ok_at: NOW - MIN, ok: true, failures: 0 },
  channels: { pager: { provider: 'ntfy', configured: true }, slack: { configured: true }, email: { configured: true } },
  seen_kids: [],
  relayer_funds: relayerFunds(),
  actions: [],
  open_alerts: [],
  checks: {},
  alert_kinds: {},
  ...over,
});

const snapshot = (over: Record<string, unknown> = {}) => ({
  paused: false,
  keyChanges: [],
  watchdogs: [{ accountId: 'watchdog.test.near', confirmFromMs: 0, canConfirm: true }],
  updaterKeys: [],
  signerAccessKeys: [],
  pendingUpgrade: null,
  pendingOwner: null,
  pendingWithdrawal: null,
  pendingConsoleAudiences: [],
  delays: {},
  updater: { lastRuns: [], proposals: [] },
  issuers: [{ provider: 'google', activeKids: ['k1'], jwksKids: ['k1', 'k2'] }],
  ...over,
});

const PK_R1 = 'ed25519:5d8UM2sUCR6jH9GwPDKTBiRAEoK7z4Z1U7y4qqH4zZpV';
const PK_R2 = 'ed25519:8hR1jJ4tvsG5k3ZVxNw2yQe9eHPuQyD7Gq1b6T3m2dCx';
const nearRelay = (over: Record<string, unknown> = {}) => ({
  state: 'on',
  offReason: null,
  readAt: NOW - 1000,
  account: 'near-relay.test.near',
  lowBalanceYocto: `2${E24}`,
  dailyBudgetYocto: `5${E24}`,
  budgetAlertPct: 80,
  chain: { ok: true, exists: true, availableYocto: `12${E24}`, fullAccessKeys: 3 },
  keys: { configured: 2, missing: [] },
  spend: { ok: true, day: new Date(NOW).toISOString().slice(0, 10), spentYocto: `4${E24.slice(1)}` },
  ...over,
});

const apiAnswer = (over: Record<string, unknown> = {}) => ({
  ok: true,
  build: BUILD,
  hotDb: { ok: true, latencyMs: 3 },
  jwksSync: [{ job: 'jwks_sync:google', atMs: NOW - 5 * MIN, outcome: 'ok', detail: null }],
  notices: { pending: 0, oldestAt: null, truncated: false },
  relayerKeys: [
    { pool: 'session', publicKey: PK_S },
    { pool: 'owner', publicKey: PK_O },
    { pool: 'home', publicKey: PK_H },
  ],
  governance: { ok: true, snapshot: snapshot() },
  nearRelay: nearRelay(),
  evmRelay: { state: 'absent', chains: [] },
  usageRollup: { okAt: NOW - 20 * MIN, failingSince: null, lastCode: null, createdAt: NOW - 30 * 24 * 60 * MIN },
  ...over,
});

const consoleAnswer = (over: Record<string, unknown> = {}) => ({ ok: true, build: BUILD, db: { ok: true, latencyMs: 2 }, cron: { job: 'hourly', atMs: NOW - 20 * MIN, outcome: 'ok', detail: null }, notices: { pending: 0, oldestAt: null, truncated: false }, logos: 'ok', ...over });
const issuerAnswer = (over: Record<string, unknown> = {}) => ({ ok: true, build: BUILD, db: { ok: true, latencyMs: 2 }, ...over });
const fiveRun = (over: Record<string, unknown> = {}) => ({ at: NOW - 2 * MIN, notices: { acked: 0, failed: 0 }, feed: true, watcher: true, budgetLeft: 35, calls: { ops: 1, notices: 2, feed: 1, watcher: 1 }, ...over });
const fifteenRun = (over: Record<string, unknown> = {}) => ({ at: NOW - 7 * MIN, budgetLeft: 37, calls: { ledger: 1, relayer_keys: 1, settlement: 1 }, failed: [], ...over });

const BUILD_URLS: Record<string, string> = {
  api: 'https://api.test/v1/health',
  vault: 'https://vault.test/.well-known/hana-build',
  'vault-bundle': 'https://vault.test/vault.js',
  auth: 'https://auth.test/.well-known/hana-build',
  'auth-pages': 'https://auth.test/login',
  issuer: 'https://api.test/v1/email/health',
  console: 'https://console.test/.well-known/hana-build',
  'console-spa': 'https://console.test/',
  'console-auth': 'https://console-auth.test/.well-known/hana-build',
  files: 'https://files.test/.well-known/hana-build',
};

let world: World;
const counts = { fetch: 0, rpc: 0, hyperdrive: 0, r2: 0 };

function healthyWorld(): World {
  return {
    watchdog: watchdogBody(),
    api: apiAnswer(),
    console: consoleAnswer(),
    issuer: issuerAnswer(),
    labels: { ok: true, controls: { all: { labelsOff: false, reviewRequired: false, version: 0, updatedAt: null, updatedBy: null, note: null }, orgs: [], entries: [] } },
    builds: Object.fromEntries(Object.keys(BUILD_URLS).map((k) => [k, BUILD])),
    http: new Map(),
    near: { primary: NOW - 1000, fallback: NOW - 1000, backup: NOW - 1000 },
    ledger: { ok: true, five: fiveRun(), fifteen: fifteenRun(), partitions: 11, settlement: { pending: 0, oldestAt: null } },
    over: {},
  };
}

function buildResponse(id: string, build: string | null): Response {
  if (id === 'vault-bundle') return new Response(`${build ? `/* hana-build ${build} */` : '/* no banner */'}\n(()=>{})();\n`, { headers: { 'content-type': 'text/javascript' } });
  if (id === 'auth-pages' || id === 'console-spa') return new Response(`<!doctype html><html><head>${build ? `<meta name="hana-build" content="${build}">` : ''}<title>x</title></head><body></body></html>`, { headers: { 'content-type': 'text/html' } });
  return Response.json(id === 'api' ? { ok: true, env: 'sandbox-test', build } : id === 'issuer' ? { ok: true, env: 'sandbox-test', build } : { build });
}

const nearBlock = (atMs: number) => Response.json({ jsonrpc: '2.0', id: 'hana-status', result: { header: { height: 4242, timestamp_nanosec: String(BigInt(atMs) * 1_000_000n) }, chunks: [] } });

async function stubWorld(): Promise<void> {
  const s = await accessSigner();
  resetAccessVerifier();
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url === CERTS_URL) return Response.json({ keys: [s.jwk] }, { headers: { 'cache-control': 'max-age=300' } });
    counts.fetch += 1;
    const special = world.http.get(url);
    if (special) return special();
    if (url === `${WATCHDOG}/status`) {
      if (new Headers(init?.headers).get('authorization') !== `Bearer ${WATCHDOG_TOKEN}`) return new Response('no', { status: 401 });
      return typeof world.watchdog === 'function' ? world.watchdog() : Response.json(world.watchdog);
    }
    for (const [id, u] of Object.entries(BUILD_URLS)) if (url === u) return buildResponse(id, world.builds[id] ?? null);
    if (url === RPC || url === FALLBACK || url === BACKUP) {
      const at = url === RPC ? world.near.primary : url === FALLBACK ? world.near.fallback : world.near.backup;
      return at === 'down' ? new Response('bad gateway', { status: 502 }) : nearBlock(at);
    }
    throw new Error(`Unexpected fetch to ${url}`);
  });
  vi.spyOn(ledgerSource, 'open').mockImplementation(async () => {
    counts.hyperdrive += 1;
    const l = world.ledger;
    if (l === 'down') throw new Error('connect ECONNREFUSED');
    const state = new Map<string, { value: string; updatedAt: number }>();
    if (l.five) state.set(CRON_LAST_RUN, { value: JSON.stringify(l.five), updatedAt: NOW });
    if (l.fifteen) state.set(LEDGER_LAST_RUN, { value: JSON.stringify(l.fifteen), updatedAt: NOW });
    return { state: { getState: async () => state, setState: async () => {} }, partitionsAhead: async () => l.partitions, settlementBacklog: async () => l.settlement, close: async () => {} } as unknown as LedgerStore;
  });
}

const answerOf = async (v: Record<string, unknown> | (() => unknown)) => {
  counts.rpc += 1;
  return typeof v === 'function' ? v() : v;
};

const countedBucket = (b: R2Bucket | undefined): R2Bucket | undefined =>
  b && new Proxy(b, { get: (t, p) => (p === 'get' ? (...a: unknown[]) => ((counts.r2 += 1), (t.get as (...x: unknown[]) => unknown)(...a)) : (Reflect.get(t, p) as unknown)) });

function worldEnv(): typeof env {
  return envWith({
    HANA_BUILD: BUILD,
    NEAR_RPC_FALLBACK: FALLBACK,
    NEAR_RPC_FALLBACKS: JSON.stringify([FALLBACK, BACKUP]),
    USAGE_DB: { connectionString: 'postgresql://stub@127.0.0.1:9/stub' } as unknown as Hyperdrive,
    API: overrideBinding(env.API, { systemStatus: () => answerOf(world.api), labelControls: () => answerOf(world.labels) }),
    CONSOLE: overrideBinding(env.CONSOLE, { health: () => answerOf(world.console) }),
    ISSUER: overrideBinding(env.ISSUER!, { health: () => answerOf(world.issuer) }),
    STATEMENTS: countedBucket(env.STATEMENTS),
    EXPORTS: countedBucket(env.EXPORTS),
    ...world.over,
  });
}

const read = (): Promise<StatusAnswer> => buildStatus(worldEnv(), staff, 'jwt-not-checked-by-the-stub', NOW);
const tiles = (a: StatusAnswer): Tile[] => a.groups.flatMap((g) => g.tiles);
const tile = (a: StatusAnswer, id: string): Tile => {
  const t = tiles(a).find((x) => x.id === id);
  if (!t) throw new Error(`no tile ${id}`);
  return t;
};
const issuesOf = (a: StatusAnswer, component: string) => a.issues.filter((i) => i.component === component);

/** The invariant of every scenario: unknown is never green, and an unknown or bad tile never leaves the verdict green. */
function invariants(a: StatusAnswer): void {
  const bad = tiles(a).filter((t) => t.state === 'unknown' || t.state === 'warning' || t.state === 'critical');
  if (bad.length) expect(a.verdict.state, bad.map((t) => t.id).join(',')).not.toBe('ok');
  expect(a.verdict.title === 'All systems operational').toBe(a.issues.length === 0);
  for (const i of a.issues) expect(['critical', 'warning']).toContain(i.severity);
  // Critical first.
  const sev = a.issues.map((i) => i.severity);
  expect(sev).toEqual([...sev].sort((x, y) => (x === y ? 0 : x === 'critical' ? -1 : 1)));
}

beforeEach(async () => {
  NOW = Date.now();
  resetStatusCache();
  counts.fetch = counts.rpc = counts.hyperdrive = counts.r2 = 0;
  world = healthyWorld();
  await stubWorld();
});
afterEach(() => {
  vi.restoreAllMocks();
  probeTiming.timeoutMs = 5_000;
});

describe('all green', () => {
  it('says "All systems operational" with no issue when every check passes; every tile is ok or not measured', async () => {
    const a = await read();
    invariants(a);
    expect(a.issues).toEqual([]);
    expect(a.verdict).toEqual({ state: 'ok', title: 'All systems operational', critical: 0, warning: 0 });
    const notOk = tiles(a).filter((t) => t.state !== 'ok');
    // Gas sponsorship isn't set up in this env (no `evmRelay` in the API's answer): grey, never an issue (D843); nor is
    // a Neon plan with a monthly allowance (no NEON_PLAN, D872).
    expect(notOk.map((t) => [t.id, t.state])).toEqual([['evm-relay', 'not_measured'], ['neon-compute', 'not_measured'], ['usage-limits', 'not_measured']]);
    expect(tile(a, 'evm-relay')).toMatchObject({ name: 'Gas sponsorship', stateLabel: 'Not set up' });
    expect(a.builds).toMatchObject({ majority: BUILD, mixed: false });
    expect(tile(a, 'builds').detail).toContain(`All 12 stamped pieces on ${BUILD}`);
    expect(tile(a, 'cron-triggers').detail).toContain('5 of 5 (full');
    expect(a.notMeasured.length).toBeGreaterThan(0);
  });
});

describe('Workers', () => {
  it('a Worker answering 503 is red, with what it affects and the deploy advice', async () => {
    world.http.set(BUILD_URLS.console!, () => new Response('oops', { status: 503 }));
    const a = await read();
    invariants(a);
    expect(tile(a, 'console').state).toBe('critical');
    expect(issuesOf(a, 'console')).toEqual([expect.objectContaining({ severity: 'critical', title: 'Partner console Worker is down: it answered HTTP 503', affects: 'The partner console', sinceSource: 'first_seen', since: NOW })]);
    expect(a.verdict).toMatchObject({ state: 'critical', title: '1 issue (1 critical)' });
  });

  it('no answer within the deadline, an unreachable host and a redirect are red too', async () => {
    probeTiming.timeoutMs = 50;
    world.http.set(BUILD_URLS.files!, () => new Promise<Response>(() => {}));
    world.http.set(BUILD_URLS.auth!, () => Promise.reject(new TypeError('Network connection lost.')));
    world.http.set(BUILD_URLS['console-auth']!, () => new Response(null, { status: 302, headers: { location: 'https://elsewhere.example/' } }));
    const a = await read();
    expect(issuesOf(a, 'files')[0]?.title).toBe('Files (partner logos) is down: it didn’t answer within 5 s');
    expect(issuesOf(a, 'auth')[0]?.title).toBe('Auth Worker is down: it couldn’t be reached');
    expect(issuesOf(a, 'console-auth')[0]?.title).toContain('redirect');
    for (const id of ['files', 'auth', 'console-auth']) expect(tile(a, id).state).toBe('critical');
  });

  it('an unstamped piece is amber (deploy-check would fail it), and not counted in the build comparison', async () => {
    world.builds['vault-bundle'] = null;
    const a = await read();
    invariants(a);
    expect(tile(a, 'vault-bundle')).toMatchObject({ state: 'warning', build: null });
    expect(issuesOf(a, 'vault-bundle')[0]?.title).toBe('Vault bundle (vault.js) carries no build id');
    expect(tile(a, 'builds').state).toBe('ok');
  });

  it('mixed builds name the pieces off the majority’s build (a half-done deploy)', async () => {
    world.builds.vault = OTHER;
    world.builds['vault-bundle'] = OTHER;
    const a = await read();
    invariants(a);
    expect(tile(a, 'builds').state).toBe('warning');
    expect(a.builds).toMatchObject({ majority: BUILD, mixed: true });
    expect(issuesOf(a, 'builds')).toEqual([expect.objectContaining({ severity: 'warning', title: `Mixed builds: Vault Worker, Vault bundle (vault.js) on ${OTHER}; the rest on ${BUILD}` })]);
    // A dirty build of the same commit isn't mixed.
    world.builds.vault = `${BUILD}-dirty`;
    world.builds['vault-bundle'] = BUILD;
    expect(tile(await read(), 'builds').state).toBe('ok');
  });

  it('this Worker without its email or link keys is red: no blocking notice can go out (said once)', async () => {
    world.over = { EMAIL_API_KEY: undefined, CANCEL_LINK_KEY: 'too-short' };
    const a = await read();
    invariants(a);
    expect(tile(a, 'admin').state).toBe('critical');
    expect(issuesOf(a, 'admin')[0]?.title).toContain('missing EMAIL_API_KEY, CANCEL_LINK_KEY');
    expect(tile(a, 'email').state).toBe('critical');
    expect(issuesOf(a, 'email')).toEqual([]);
  });

  it('a watchdog before D425 (no build field) is amber; one that can’t be read is one red issue, its dependents unknown', async () => {
    const { build: _b, ...old } = watchdogBody();
    world.watchdog = old;
    let a = await read();
    expect(tile(a, 'watchdog-worker').state).toBe('warning');
    expect(issuesOf(a, 'watchdog-worker')[0]?.title).toContain('before D425');

    world.watchdog = () => new Response('down', { status: 500 });
    resetStatusCache();
    a = await read();
    invariants(a);
    expect(tile(a, 'watchdog-worker').state).toBe('critical');
    for (const id of ['watchdog', 'cron-watchdog', 'relayer-balance', 'session-pool', 'owner-pool', 'home-pool']) expect(tile(a, id).state, id).toBe('unknown');
    expect(a.issues.map((i) => i.component)).toEqual(['watchdog-worker']);
    expect(a.issues[0]).toMatchObject({ severity: 'critical', playbook: { id: 'watchdog-down' } });
  });
});

describe('Contract and watchdog', () => {
  it('a paused contract is red with its playbook; a pending upgrade is red since its proposal, linked to Pending upgrades', async () => {
    world.api = apiAnswer({ governance: { ok: true, snapshot: snapshot({ paused: true, pendingUpgrade: { codeHash: '8Tf3Bq1sUk5XTzW1LbbpVBfX4qYyTDZwM5FCFBrCovLp', proposedAtMs: NOW - 3_600_000, executableAtMs: NOW + 3_600_000, due: false } }) } });
    const a = await read();
    invariants(a);
    expect(tile(a, 'contract').state).toBe('critical');
    const [paused, upgrade] = [issuesOf(a, 'contract').find((i) => /paused/u.test(i.title)), issuesOf(a, 'contract').find((i) => /Upgrade proposed/u.test(i.title))];
    expect(paused).toMatchObject({ severity: 'critical', playbook: { id: 'contract-paused' }, link: { path: '/security/monitoring' } });
    expect(upgrade).toMatchObject({ severity: 'critical', since: NOW - 3_600_000, sinceSource: 'source', link: { path: '/security/upgrades' } });
    expect(tile(a, 'contract').detail).toContain('Paused');
  });

  it('a governance state the API can’t read is unknown, with an issue', async () => {
    world.api = apiAnswer({ governance: { ok: false, code: 'near_unavailable' } });
    const a = await read();
    invariants(a);
    expect(tile(a, 'contract').state).toBe('unknown');
    expect(tile(a, 'google-jwks').state).toBe('unknown');
    expect(issuesOf(a, 'contract')).toEqual([expect.objectContaining({ severity: 'warning', title: 'The contract’s governance state can’t be read (near_unavailable)' })]);
    expect(issuesOf(a, 'google-jwks')).toEqual([]);
  });

  it('an open, unacknowledged critical alert is red since it was raised; a warning alert amber; info alerts aren’t issues', async () => {
    const alert = (id: number, severity: string, over: Record<string, unknown> = {}) => ({ id, kind: 'governance_change', severity, title: `alert ${id}`, details: {}, created_at: NOW - 7_200_000, resolved_at: null, acked_at: null, resends_until_ack: severity === 'critical', channels: [], deliveries: [], ...over });
    world.watchdog = watchdogBody({ open_alerts: [alert(11, 'critical'), alert(12, 'warning'), alert(13, 'info')] });
    const a = await read();
    invariants(a);
    expect(tile(a, 'watchdog').state).toBe('critical');
    const is = issuesOf(a, 'watchdog');
    expect(is.map((i) => [i.severity, i.title])).toEqual([
      ['critical', 'Watchdog alert #11: alert 11 (not acknowledged: re-sent every 15 min)'],
      ['warning', 'Watchdog alert #12: alert 12'],
    ]);
    expect(is[0]).toMatchObject({ since: NOW - 7_200_000, sinceSource: 'source', playbook: { id: 'governance-change' } });
    // Acknowledged: still an open condition, without the re-send note.
    world.watchdog = watchdogBody({ open_alerts: [alert(11, 'critical', { acked_at: NOW - 60_000 })] });
    expect(issuesOf(await read(), 'watchdog')[0]?.title).toBe('Watchdog alert #11: alert 11');
  });

  it('a failing heartbeat, a channel off and a failed check are amber', async () => {
    world.watchdog = watchdogBody({
      heartbeat: { configured: true, last_ok_at: NOW - 3_600_000, ok: false, failures: 9 },
      channels: { pager: { configured: true }, slack: { configured: false }, email: { configured: true } },
      last_run: { id: 1, finished_at: NOW - 60_000, outcome: 'ok', checks: CHECK_IDS.map((id) => ({ id, outcome: id === 'chain_read' ? 'error' : 'ok', detail: id === 'chain_read' ? 'rpc down' : undefined })) },
    });
    const a = await read();
    invariants(a);
    expect(tile(a, 'watchdog').state).toBe('warning');
    expect(issuesOf(a, 'watchdog').map((i) => i.title)).toEqual(['The watchdog’s dead-man’s switch ping is failing', 'The watchdog’s slack alert channel is off', expect.stringContaining('failed: rpc down')]);
    expect(issuesOf(a, 'watchdog')[0]).toMatchObject({ since: NOW - 3_600_000, playbook: { id: 'watchdog-degraded' } });
  });

  it('a silent watchdog is red in Scheduled jobs', async () => {
    world.watchdog = watchdogBody({ silent: true, last_run: { id: 1, finished_at: NOW - 30 * MIN, outcome: 'ok', checks: [] } });
    const a = await read();
    expect(tile(a, 'cron-watchdog').state).toBe('critical');
    expect(issuesOf(a, 'cron-watchdog')[0]).toMatchObject({ title: 'The watchdog has been silent for 30 min (more than two 5 min intervals)', playbook: { id: 'watchdog-down' } });
  });
});

describe('Relayer funds', () => {
  it('below warn is amber, below critical red, a missing account red', async () => {
    world.watchdog = watchdogBody({ relayer_funds: relayerFunds({ available: `3${E24}` }) });
    expect(tile(await read(), 'relayer-balance').state).toBe('warning');
    world.watchdog = watchdogBody({ relayer_funds: relayerFunds({ available: `5${E24.slice(1)}` }) });
    const a = await read();
    expect(tile(a, 'relayer-balance').state).toBe('critical');
    expect(issuesOf(a, 'relayer-balance')[0]).toMatchObject({ title: 'The relayer’s balance is low: 0.5 NEAR available', playbook: { id: 'relayer-out-of-funds' } });
    world.watchdog = watchdogBody({ relayer_funds: relayerFunds({ exists: false }) });
    expect(tile(await read(), 'relayer-balance').state).toBe('critical');
  });

  it('a session key’s allowance below critical is red; an API pool key missing on chain is red (its relays fail)', async () => {
    world.watchdog = watchdogBody({ relayer_funds: relayerFunds({ keys: [{ public_key: PK_S, pool: 'session', allowance: `5${E24.slice(2)}` }, { public_key: PK_O, pool: 'owner', allowance: `5${E24.slice(1)}` }] }) });
    let a = await read();
    expect(tile(a, 'session-pool').state).toBe('critical');
    world.watchdog = watchdogBody({ relayer_funds: relayerFunds({ keys: [{ public_key: PK_O, pool: 'owner', allowance: `5${E24.slice(1)}` }] }) });
    a = await read();
    invariants(a);
    expect(tile(a, 'session-pool').state).toBe('critical');
    expect(issuesOf(a, 'session-pool').map((i) => i.title)).toEqual(['No session-pool key on the relayer account', '1 of the API’s session-pool keys isn’t on the relayer account: relays from it fail']);
  });

  it('the Home pool has its own tile (readiness 7.4a): its key and allowance, a low allowance, a key the chain lacks, and an env without Home', async () => {
    const SESSION = { public_key: PK_S, pool: 'session', allowance: `2${E24}` };
    const OWNER = { public_key: PK_O, pool: 'owner', allowance: `5${E24.slice(1)}` };
    let a = await read();
    expect(tile(a, 'home-pool')).toMatchObject({ state: 'ok', name: 'Home pool keys', detail: '1 key on chain · lowest allowance 5 NEAR · 1 in the API' });

    // Below the watchdog's warn (1 NEAR), then its critical (0.2 NEAR).
    world.watchdog = watchdogBody({ relayer_funds: relayerFunds({ keys: [SESSION, OWNER, { public_key: PK_H, pool: 'home', allowance: `5${E24.slice(1)}` }] }) });
    a = await read();
    expect(tile(a, 'home-pool').state).toBe('warning');
    expect(issuesOf(a, 'home-pool')[0]).toMatchObject({ title: expect.stringMatching(/^A Home-pool key’s allowance is low: 0\.5 NEAR left/u), playbook: { id: 'relayer-out-of-funds' } });
    world.watchdog = watchdogBody({ relayer_funds: relayerFunds({ keys: [SESSION, OWNER, { public_key: PK_H, pool: 'home', allowance: `1${E24.slice(1)}` }] }) });
    expect(tile(await read(), 'home-pool').state).toBe('critical');

    // The API holds a Home key the relayer account doesn't have: Home derives fail, logins don't (a warning, not red).
    world.watchdog = watchdogBody({ relayer_funds: relayerFunds({ keys: [SESSION, OWNER] }) });
    a = await read();
    invariants(a);
    expect(tile(a, 'home-pool').state).toBe('warning');
    expect(issuesOf(a, 'home-pool').map((i) => i.title)).toEqual(['No Home-pool key on the relayer account', '1 of the API’s Home-pool keys isn’t on the relayer account: relays from it fail']);
    expect(tile(a, 'session-pool').state).toBe('ok');

    // No Home key anywhere (the API has none, the chain has none): Home derives are off here, nothing to judge.
    world.api = apiAnswer({ relayerKeys: [{ pool: 'session', publicKey: PK_S }, { pool: 'owner', publicKey: PK_O }] });
    a = await read();
    invariants(a);
    expect(tile(a, 'home-pool')).toMatchObject({ state: 'not_measured', detail: 'No Home key in this env: Passport Home derives are off' });
    expect(a.issues.filter((i) => /Home/u.test(i.title))).toEqual([]);

    // A Home key on chain that the API doesn't hold is still shown and judged.
    world.watchdog = watchdogBody({ relayer_funds: relayerFunds() });
    a = await read();
    expect(tile(a, 'home-pool')).toMatchObject({ state: 'ok', detail: '1 key on chain · lowest allowance 5 NEAR · 0 in the API' });
  });

  describe('NEAR relay (D784–D786)', () => {
    const lines = (a: StatusAnswer) => tile(a, 'near-relay').lines!.map((l) => [l.label, l.state]);
    const withRelay = (over: Record<string, unknown>) => {
      world.api = apiAnswer({ nearRelay: nearRelay(over) });
    };

    it('healthy: OK, the balance, today’s spend and the keys, one line each; no issue', async () => {
      const a = await read();
      invariants(a);
      expect(tile(a, 'near-relay')).toMatchObject({ group: 'funds', name: 'NEAR relay', state: 'ok', affects: 'Users’ gasless NEAR calls (the relay pays their gas)', detail: 'On · 12 NEAR available · 0.4 NEAR of 5 NEAR spent today', link: { path: '/security' } });
      expect(tile(a, 'near-relay').lines).toEqual([
        { label: 'Balance', state: 'ok', detail: '12 NEAR available · amber below 2 NEAR, red below 0.4 NEAR' },
        { label: 'Today’s spend', state: 'ok', detail: `0.4 NEAR of 5 NEAR (8%) · UTC day ${new Date(NOW).toISOString().slice(0, 10)}` },
        { label: 'Keys', state: 'ok', detail: '2 of 2 on the account as full-access keys' },
      ]);
      expect(issuesOf(a, 'near-relay')).toEqual([]);
    });

    it('the balance: amber below lowBalanceNear, red below a fifth of it, red when the account is missing', async () => {
      withRelay({ chain: { ok: true, exists: true, availableYocto: `15${E24.slice(1)}`, fullAccessKeys: 3 } });
      let a = await read();
      invariants(a);
      expect(tile(a, 'near-relay').state).toBe('warning');
      expect(issuesOf(a, 'near-relay')).toEqual([expect.objectContaining({ severity: 'warning', title: 'The NEAR relay’s balance is low: 1.5 NEAR available', affects: 'Users’ gasless NEAR calls (the relay pays their gas)', playbook: expect.objectContaining({ id: 'near-relay-balance-low' }) })]);
      expect(lines(a)[0]).toEqual(['Balance', 'warning']);
      // Exactly at the line is not below it.
      withRelay({ chain: { ok: true, exists: true, availableYocto: `2${E24}`, fullAccessKeys: 3 } });
      expect(tile(await read(), 'near-relay').state).toBe('ok');
      withRelay({ chain: { ok: true, exists: true, availableYocto: `3${E24.slice(1)}`, fullAccessKeys: 3 } });
      a = await read();
      expect(tile(a, 'near-relay').state).toBe('critical');
      expect(issuesOf(a, 'near-relay')[0]).toMatchObject({ severity: 'critical', title: 'The NEAR relay’s balance is low: 0.3 NEAR available' });
      // A missing account: one red issue (the keys aren't said again).
      withRelay({ chain: { ok: true, exists: false, availableYocto: '0', fullAccessKeys: 0 }, keys: { configured: 2, missing: [PK_R1, PK_R2] } });
      a = await read();
      invariants(a);
      expect(tile(a, 'near-relay')).toMatchObject({ state: 'critical', detail: 'On · account missing · 0.4 NEAR of 5 NEAR spent today' });
      expect(issuesOf(a, 'near-relay').map((i) => i.title)).toEqual(['The NEAR relay account near-relay.test.near doesn’t exist on chain: every relay fails']);
      expect(lines(a)).toEqual([['Balance', 'critical'], ['Today’s spend', 'ok'], ['Keys', 'critical']]);
    });

    it('today’s spend: amber from the API’s alert share (80%), red when the budget is used up', async () => {
      withRelay({ spend: { ok: true, day: '2026-11-12', spentYocto: `41${E24.slice(1)}` } });
      let a = await read();
      invariants(a);
      expect(tile(a, 'near-relay').state).toBe('warning');
      expect(issuesOf(a, 'near-relay')).toEqual([expect.objectContaining({ severity: 'warning', title: 'The NEAR relay has spent 82% of today’s budget (4.1 NEAR of 5 NEAR)', playbook: expect.objectContaining({ id: 'near-relay-budget-high' }) })]);
      expect(lines(a)[1]).toEqual(['Today’s spend', 'warning']);
      withRelay({ spend: { ok: true, day: '2026-11-12', spentYocto: `39${E24.slice(1)}` } });
      expect(tile(await read(), 'near-relay').state).toBe('ok');
      withRelay({ spend: { ok: true, day: '2026-11-12', spentYocto: `5${E24}` } });
      a = await read();
      expect(tile(a, 'near-relay').state).toBe('critical');
      expect(issuesOf(a, 'near-relay')[0]?.title).toBe('The NEAR relay’s daily budget is used up (5 NEAR of 5 NEAR): relays answer 503 until 00:00 UTC');
    });

    it('an API relay key that isn’t a full-access key on the account is red, named by its public key’s start', async () => {
      withRelay({ keys: { configured: 2, missing: [PK_R2] } });
      const a = await read();
      invariants(a);
      expect(tile(a, 'near-relay').state).toBe('critical');
      expect(issuesOf(a, 'near-relay')).toEqual([expect.objectContaining({ severity: 'critical', title: `1 of the API’s 2 NEAR relay keys isn’t a full-access key on near-relay.test.near: relays through it fail (${PK_R2.slice(0, 16)}…)` })]);
      expect(lines(a)[2]).toEqual(['Keys', 'critical']);
      expect(tile(a, 'near-relay').lines![2]!.detail).toBe('1 of 2 on the account as full-access keys');
    });

    it('off (no near.relay, empty receivers, not testnet) is Not measured and never an issue', async () => {
      for (const [offReason, detail] of [
        ['none', 'Off: no `near.relay` in this env’s manifest'],
        ['no_receivers', 'Off: its `receivers` list is empty'],
        ['not_testnet', 'Off: the relay runs on testnet only'],
      ] as const) {
        world.api = apiAnswer({ nearRelay: { state: 'off', offReason, readAt: NOW, account: null, lowBalanceYocto: null, dailyBudgetYocto: null, budgetAlertPct: null, chain: null, keys: null, spend: null } });
        const a = await read();
        invariants(a);
        expect(tile(a, 'near-relay')).toMatchObject({ state: 'not_measured', detail });
        expect(issuesOf(a, 'near-relay')).toEqual([]);
        expect(a.verdict.state).toBe('ok');
      }
    });

    it('no keys (the off switch) is amber; unusable keys or a refused config red; the balance and spend still judged', async () => {
      withRelay({ state: 'no_keys', keys: null });
      let a = await read();
      invariants(a);
      expect(tile(a, 'near-relay')).toMatchObject({ state: 'warning', detail: 'Off: no keys · 12 NEAR available · 0.4 NEAR of 5 NEAR spent today' });
      expect(issuesOf(a, 'near-relay').map((i) => i.title)).toEqual(['The NEAR relay has no keys (NEAR_RELAY_KEYS isn’t set): every relay answers 503 relayer_unconfigured']);
      expect(lines(a)).toEqual([['Balance', 'ok'], ['Today’s spend', 'ok'], ['Keys', 'not_measured']]);
      withRelay({ state: 'no_keys', keys: null, chain: { ok: true, exists: true, availableYocto: `1${E24}`, fullAccessKeys: 1 } });
      expect(issuesOf(await read(), 'near-relay').map((i) => i.severity)).toEqual(['warning', 'warning']);
      withRelay({ state: 'bad_keys', keys: null });
      a = await read();
      expect(tile(a, 'near-relay').state).toBe('critical');
      expect(issuesOf(a, 'near-relay')[0]?.title).toMatch(/^NEAR_RELAY_KEYS is unreadable, repeats a key or shares one with a relayer pool/u);
      world.api = apiAnswer({ nearRelay: { state: 'bad_config', offReason: null, readAt: NOW, account: null, lowBalanceYocto: null, dailyBudgetYocto: null, budgetAlertPct: null, chain: null, keys: null, spend: null } });
      a = await read();
      expect(tile(a, 'near-relay')).toMatchObject({ state: 'critical', detail: 'Off: the API refuses its NEAR_RELAY config' });
    });

    it('unknown: the API unreadable (said once, by the API’s tiles), an API before this release, the account or spend unreadable', async () => {
      world.api = () => Promise.reject(new Error('Service unavailable'));
      let a = await read();
      invariants(a);
      expect(tile(a, 'near-relay')).toMatchObject({ state: 'unknown', detail: 'Unknown: the API didn’t answer' });
      expect(issuesOf(a, 'near-relay')).toEqual([]);

      const { nearRelay: _n, ...old } = apiAnswer();
      world.api = old;
      a = await read();
      invariants(a);
      expect(tile(a, 'near-relay').state).toBe('unknown');
      expect(issuesOf(a, 'near-relay')).toEqual([expect.objectContaining({ severity: 'warning', title: 'The API doesn’t report the NEAR relay (deployed before this release)' })]);

      withRelay({ chain: { ok: false, code: 'near_unavailable' }, keys: null });
      a = await read();
      invariants(a);
      expect(tile(a, 'near-relay').state).toBe('unknown');
      expect(lines(a)).toEqual([['Balance', 'unknown'], ['Today’s spend', 'ok'], ['Keys', 'unknown']]);
      expect(issuesOf(a, 'near-relay')).toEqual([expect.objectContaining({ title: 'The NEAR relay account can’t be read (near_unavailable)', playbook: expect.objectContaining({ id: 'near-rpc-outage' }) })]);
      // With every NEAR endpoint down the NEAR RPC tile says it once.
      world.near = { primary: 'down', fallback: 'down', backup: 'down' };
      a = await read();
      expect(tile(a, 'near-relay').state).toBe('unknown');
      expect(issuesOf(a, 'near-relay')).toEqual([]);
      world.near = healthyWorld().near;

      withRelay({ spend: { ok: false, code: 'rate_limiter_unavailable' } });
      a = await read();
      expect(tile(a, 'near-relay')).toMatchObject({ state: 'unknown', detail: 'On · 12 NEAR available · spend unknown' });
      expect(issuesOf(a, 'near-relay')[0]?.title).toBe('The NEAR relay’s spend today can’t be read (rate_limiter_unavailable)');
    });

    it('a missing key that isn’t a well-formed public key still counts: the Keys line red and the count right (review LOW-1)', async () => {
      withRelay({ keys: { configured: 2, missing: ['not-a-key<b>', PK_R2] } });
      let a = await read();
      invariants(a);
      expect(tile(a, 'near-relay').state).toBe('critical');
      expect(lines(a)[2]).toEqual(['Keys', 'critical']);
      expect(tile(a, 'near-relay').lines![2]!.detail).toBe('0 of 2 on the account as full-access keys');
      expect(issuesOf(a, 'near-relay')[0]?.title).toBe(`2 of the API’s 2 NEAR relay keys aren’t a full-access key on near-relay.test.near: relays through them fail (${PK_R2.slice(0, 16)}…, 1 more)`);
      withRelay({ keys: { configured: 2, missing: [42] } });
      a = await read();
      expect(lines(a)[2]).toEqual(['Keys', 'critical']);
      expect(issuesOf(a, 'near-relay')[0]?.title).toBe('1 of the API’s 2 NEAR relay keys isn’t a full-access key on near-relay.test.near: relays through it fail');
    });

    it('a balance or a line that doesn’t parse is Unknown with an issue, never OK (review LOW-2)', async () => {
      for (const over of [{ chain: { ok: true, exists: true, availableYocto: '12.5', fullAccessKeys: 3 } }, { chain: { ok: true, exists: true, fullAccessKeys: 3 } }, { lowBalanceYocto: null }, { lowBalanceYocto: 'two' }]) {
        withRelay(over);
        const a = await read();
        invariants(a);
        expect(tile(a, 'near-relay').state, JSON.stringify(over)).toBe('unknown');
        expect(lines(a)[0]).toEqual(['Balance', 'unknown']);
        expect(tile(a, 'near-relay').lines![0]!.detail).toBe('Unknown: the balance couldn’t be read');
        expect(issuesOf(a, 'near-relay').map((i) => i.title)).toEqual(['The NEAR relay’s balance or its lines can’t be read from the API’s answer']);
      }
      withRelay({ chain: { ok: true, exists: true, availableYocto: 'NaN', fullAccessKeys: 3 } });
      expect(tile(await read(), 'near-relay').detail).toBe('On · balance unknown · 0.4 NEAR of 5 NEAR spent today');
    });

    it('a reading older than 30 minutes is amber; hostile strings in the answer never reach the page', async () => {
      withRelay({ readAt: NOW - 45 * MIN });
      let a = await read();
      expect(tile(a, 'near-relay').state).toBe('warning');
      expect(issuesOf(a, 'near-relay')[0]?.title).toBe('The NEAR relay reading is 45 min old');
      withRelay({ account: '<img src=x onerror=alert(1)>', keys: { configured: 2, missing: ['<script>alert(1)</script>', PK_R1] }, chain: { ok: false, code: '<b>x</b>' }, spend: { ok: true, day: '<i>', spentYocto: 'NaN' } });
      a = await read();
      const text = JSON.stringify(tile(a, 'near-relay')) + JSON.stringify(issuesOf(a, 'near-relay'));
      for (const bad of ['<img', '<script', '<b>', '<i>', 'NaN']) expect(text).not.toContain(bad);
    });
  });

  it('the nonce check tile: not measured while the API’s usage capture is off, with no issue raised (D596)', async () => {
    world.api = apiAnswer({ usageCapture: false });
    let a = await read();
    invariants(a);
    expect(tile(a, 'nonce-check')).toMatchObject({ state: 'not_measured', detail: expect.stringMatching(/^Not measured: usage capture is off/u) });
    expect(a.issues.filter((i) => /nonce/iu.test(i.title))).toEqual([]);
    world.api = apiAnswer({ usageCapture: true });
    a = await read();
    expect(tile(a, 'nonce-check')).toMatchObject({ state: 'ok', detail: expect.stringMatching(/^Usage capture is on/u) });
    // An API older than the flag: shown as checked, with a nudge to deploy.
    world.api = apiAnswer();
    expect(tile(await read(), 'nonce-check').state).toBe('ok');
  });

  it('a reading older than 30 minutes is amber (said once); none yet is unknown with an issue', async () => {
    world.watchdog = watchdogBody({ relayer_funds: relayerFunds({ at: NOW - 45 * MIN }) });
    let a = await read();
    expect(['relayer-balance', 'session-pool', 'owner-pool', 'home-pool'].map((id) => tile(a, id).state)).toEqual(['warning', 'warning', 'warning', 'warning']);
    expect(a.issues.filter((i) => i.title.startsWith('The relayer reading'))).toHaveLength(1);
    world.watchdog = watchdogBody({ relayer_funds: null });
    a = await read();
    invariants(a);
    expect(tile(a, 'relayer-balance').state).toBe('unknown');
    expect(issuesOf(a, 'relayer-balance')).toHaveLength(1);
  });
});

describe('Data', () => {
  it('a D1 that fails its probe is red; a slow one amber', async () => {
    world.api = apiAnswer({ hotDb: { ok: false, latencyMs: 30 } });
    world.console = consoleAnswer({ db: { ok: true, latencyMs: 1500 } });
    const a = await read();
    invariants(a);
    expect(tile(a, 'hot-db').state).toBe('critical');
    expect(issuesOf(a, 'hot-db')[0]).toMatchObject({ affects: 'Every login and partner app', playbook: { id: 'd1-data-loss' } });
    expect(tile(a, 'console-db').state).toBe('warning');
  });

  it('a Worker that doesn’t answer its status call is one unknown issue; what it would have told is unknown, silently', async () => {
    world.console = () => Promise.reject(new Error('Service unavailable'));
    const a = await read();
    invariants(a);
    expect(tile(a, 'console-db').state).toBe('unknown');
    expect(tile(a, 'cron-console').state).toBe('unknown');
    expect(tile(a, 'r2-logos').state).toBe('unknown');
    expect(a.issues.map((i) => [i.component, i.severity])).toEqual([['console-db', 'warning']]);
    expect(a.issues[0]!.title).toBe('The console didn’t answer this page’s status call (upstream_unavailable)');
  });

  it('the usage ledger: unreachable red (its crons’ records unknown), unbound amber, partitions below 2 amber and 0 red', async () => {
    world.ledger = 'down';
    let a = await read();
    invariants(a);
    expect(tile(a, 'ledger').state).toBe('critical');
    expect(tile(a, 'cron-admin-5').state).toBe('unknown');
    expect(a.issues.map((i) => i.component)).toEqual(['ledger']);
    world.ledger = { ok: true, five: fiveRun(), fifteen: fifteenRun(), partitions: 1, settlement: { pending: 3, oldestAt: NOW - 3 * 3_600_000 } };
    a = await read();
    expect(tile(a, 'ledger').state).toBe('warning');
    expect(issuesOf(a, 'ledger').map((i) => i.title)).toEqual(['The usage ledger has 1 monthly partition ahead (fewer than 2)', 'Gas settlement is behind: the oldest unsettled event is 3 h old']);
    world.ledger = { ...world.ledger, partitions: 0 };
    expect(tile(await read(), 'ledger').state).toBe('critical');
    world.over = { USAGE_DB: undefined };
    a = await read();
    expect(tile(a, 'ledger').state).toBe('warning');
    expect(counts.hyperdrive).toBe(3);
  });

  it('an R2 bucket that throws is amber; one not bound is not measured (and not an issue)', async () => {
    world.over = { STATEMENTS: { get: () => Promise.reject(new Error('r2 down')) } as unknown as R2Bucket, EXPORTS: undefined };
    const a = await read();
    expect(tile(a, 'r2-statements').state).toBe('warning');
    expect(tile(a, 'r2-exports').state).toBe('not_measured');
    expect(issuesOf(a, 'r2-exports')).toEqual([]);
  });
});

describe('Scheduled jobs', () => {
  it('a cron is amber after 2 intervals + 5 min and red after 6, “since” one interval after its last run', async () => {
    world.api = apiAnswer({ jwksSync: [{ job: 'jwks_sync:google', atMs: NOW - 40 * MIN, outcome: 'ok', detail: null }] });
    world.ledger = { ok: true, five: fiveRun({ at: NOW - 31 * MIN }), fifteen: fifteenRun(), partitions: 11, settlement: { pending: 0, oldestAt: null } };
    world.console = consoleAnswer({ cron: { job: 'hourly', atMs: NOW - 7 * 3_600_000, outcome: 'ok', detail: null } });
    const a = await read();
    invariants(a);
    expect(tile(a, 'cron-api').state).toBe('warning');
    expect(issuesOf(a, 'cron-api')[0]).toMatchObject({ since: NOW - 25 * MIN, playbook: { id: 'key-sync-stalled' } });
    expect(tile(a, 'cron-admin-5').state).toBe('critical');
    expect(tile(a, 'cron-console').state).toBe('critical');
    expect(tile(a, 'cron-admin-15').state).toBe('ok');
  });

  it('a skipped or failed run is amber with its code or steps', async () => {
    world.api = apiAnswer({ jwksSync: [{ job: 'jwks_sync:google', atMs: NOW - 5 * MIN, outcome: 'skipped', detail: 'no_keys_updater_key' }] });
    world.ledger = { ok: true, five: fiveRun({ watcher: false }), fifteen: fifteenRun({ failed: ['settlement'] }), partitions: 11, settlement: { pending: 0, oldestAt: null } };
    world.console = consoleAnswer({ cron: { job: 'hourly', atMs: NOW - 10 * MIN, outcome: 'error', detail: 'logos' } });
    const a = await read();
    invariants(a);
    expect(issuesOf(a, 'cron-api')[0]?.title).toBe('The API’s Google key sync last ended skipped (no_keys_updater_key)');
    expect(issuesOf(a, 'cron-admin-5')[0]?.title).toContain('on-chain watcher');
    expect(issuesOf(a, 'cron-admin-15')[0]?.title).toBe('Steps of the admin’s 15-minute cron failed: settlement');
    expect(issuesOf(a, 'cron-console')[0]?.title).toBe('Steps of the console’s hourly cron failed: logos');
  });

  it('no run recorded is unknown with an issue; the console without migration 0003 is amber', async () => {
    world.ledger = { ok: true, five: fiveRun(), fifteen: null, partitions: 11, settlement: { pending: 0, oldestAt: null } };
    world.console = consoleAnswer({ cron: 'missing' });
    const a = await read();
    invariants(a);
    expect(tile(a, 'cron-admin-15').state).toBe('unknown');
    expect(issuesOf(a, 'cron-admin-15')).toHaveLength(1);
    expect(tile(a, 'cron-console').state).toBe('warning');
    expect(issuesOf(a, 'cron-console')[0]?.title).toContain('migration 0003');
  });
});

describe('the usage report copy (D1132)', () => {
  it('its last good run; failing since said in the detail; no good run for 6 hours amber with its playbook; usage capture off not measured; an older API unknown', async () => {
    expect(tile(await read(), 'usage-rollup')).toMatchObject({ state: 'ok', detail: 'Last good run 20 min ago' });
    world.api = apiAnswer({ usageRollup: { okAt: NOW - 2 * 60 * MIN, failingSince: NOW - 60 * MIN, lastCode: 'pg_57p01', createdAt: NOW - 30 * 24 * 60 * MIN } });
    let a = await read();
    expect(tile(a, 'usage-rollup')).toMatchObject({ state: 'ok', detail: 'Last good run 2 h ago · failing since 60 min ago (pg_57p01)' });
    world.api = apiAnswer({ usageRollup: { okAt: NOW - 7 * 60 * MIN, failingSince: NOW - 6 * 60 * MIN, lastCode: 'pg_57p01', createdAt: NOW - 30 * 24 * 60 * MIN } });
    a = await read();
    invariants(a);
    expect(tile(a, 'usage-rollup').state).toBe('warning');
    expect(issuesOf(a, 'usage-rollup')[0]).toMatchObject({ since: NOW - 60 * MIN, playbook: { id: 'usage-rollup-stale' } });
    world.api = apiAnswer({ usageRollup: { okAt: null, failingSince: null, lastCode: null, createdAt: NOW - 7 * 60 * MIN } });
    expect(tile(await read(), 'usage-rollup')).toMatchObject({ state: 'warning', detail: 'No good run yet' });
    world.api = apiAnswer({ usageRollup: { okAt: null, failingSince: null, lastCode: null, createdAt: NOW - 30 * MIN } });
    expect(tile(await read(), 'usage-rollup')).toMatchObject({ state: 'ok', detail: 'No good run yet' });
    world.api = apiAnswer({ usageCapture: false });
    expect(tile(await read(), 'usage-rollup').state).toBe('not_measured');
    world.api = apiAnswer({ usageRollup: null });
    expect(tile(await read(), 'usage-rollup').state).toBe('unknown');
    world.api = apiAnswer({ usageRollup: undefined });
    a = await read();
    expect(tile(a, 'usage-rollup').state).toBe('unknown');
    expect(issuesOf(a, 'usage-rollup')).toEqual([]);
  });
});

describe('External services', () => {
  it('Google’s JWKS unreadable by the API is red; by the watchdog amber', async () => {
    world.api = apiAnswer({ governance: { ok: true, snapshot: snapshot({ issuers: [{ provider: 'google', activeKids: ['k1'], jwksKids: null }] }) } });
    world.watchdog = watchdogBody({ last_run: { id: 1, finished_at: NOW - MIN, outcome: 'ok', checks: CHECK_IDS.map((id) => ({ id, outcome: id === 'jwks_fetch' ? 'error' : 'ok' })) } });
    const a = await read();
    invariants(a);
    expect(tile(a, 'google-jwks').state).toBe('critical');
    expect(issuesOf(a, 'google-jwks').map((i) => i.severity)).toEqual(['critical', 'warning']);
    expect(issuesOf(a, 'google-jwks')[0]).toMatchObject({ affects: 'Google login', playbook: { id: 'google-jwks-outage' } });
  });

  describe('NEAR RPC: every endpoint the API can use, one tile (D435)', () => {
    const lines = (a: StatusAnswer) => tile(a, 'near-rpc').lines!.map((l) => [l.label, l.state]);

    it('one line per endpoint, in the API’s order, all green; no URL in the answer', async () => {
      const a = await read();
      invariants(a);
      expect(tile(a, 'near-rpc')).toMatchObject({ name: 'NEAR RPC', state: 'ok', detail: '3 of 3 endpoints up' });
      expect(lines(a)).toEqual([['Primary', 'ok'], ['Backup 1', 'ok'], ['Backup 2', 'ok']]);
      const text = JSON.stringify(a);
      for (const url of [RPC, FALLBACK, BACKUP]) expect(text).not.toContain(url);
    });

    it('a backup down while the primary answers is a warning, not an outage', async () => {
      world.near = { ...world.near, backup: 'down' };
      const a = await read();
      invariants(a);
      expect(tile(a, 'near-rpc').state).toBe('warning');
      expect(lines(a)).toEqual([['Primary', 'ok'], ['Backup 1', 'ok'], ['Backup 2', 'warning']]);
      expect(issuesOf(a, 'near-rpc')).toEqual([expect.objectContaining({ severity: 'warning', title: 'NEAR RPC: Backup 2 is down: it answered an error', playbook: expect.objectContaining({ id: 'near-rpc-outage' }) })]);
      expect(a.verdict.state).toBe('warning');
    });

    it('the primary down while a backup serves is a warning that says who serves; the tile too', async () => {
      world.near = { ...world.near, primary: 'down' };
      const a = await read();
      invariants(a);
      expect(tile(a, 'near-rpc')).toMatchObject({ state: 'warning', detail: '2 of 3 endpoints up · the API is using Backup 1' });
      expect(issuesOf(a, 'near-rpc')).toEqual([expect.objectContaining({ severity: 'warning', title: 'NEAR RPC: Primary is down: it answered an error; the API is using Backup 1' })]);
      expect(a.verdict.state).toBe('warning');
    });

    it('every endpoint the API can use down is one critical issue, not one each', async () => {
      world.near = { primary: 'down', fallback: 'down', backup: 'down' };
      const a = await read();
      invariants(a);
      expect(tile(a, 'near-rpc')).toMatchObject({ state: 'critical', detail: 'None of the API’s 3 endpoints answers' });
      expect(lines(a)).toEqual([['Primary', 'critical'], ['Backup 1', 'critical'], ['Backup 2', 'critical']]);
      expect(issuesOf(a, 'near-rpc')).toEqual([expect.objectContaining({ severity: 'critical', title: 'NEAR RPC is down: none of the API’s 3 endpoints answers' })]);
      expect(a.verdict.state).toBe('critical');
    });

    it('the vault’s two endpoints down is an outage even with another of the API’s backups up (the vault and watchdog have only those two)', async () => {
      world.near = { ...world.near, primary: 'down', fallback: 'down' };
      const a = await read();
      invariants(a);
      expect(tile(a, 'near-rpc').state).toBe('critical');
      expect(issuesOf(a, 'near-rpc').map((i) => [i.severity, i.title])).toEqual([
        ['critical', 'NEAR RPC: Primary is down: it answered an error; the vault and the watchdog have no endpoint left'],
        ['warning', 'NEAR RPC: Backup 1 is down: it answered an error'],
      ]);
    });

    it('a stuck endpoint is red only when the API is on it: an answer isn’t failed over', async () => {
      world.near = { primary: NOW - 20 * MIN, fallback: NOW - 1000, backup: NOW - 1000 };
      let a = await read();
      expect(issuesOf(a, 'near-rpc')).toEqual([expect.objectContaining({ severity: 'critical', title: 'NEAR RPC: Primary is 20 min behind' })]);
      world.near = { primary: 'down', fallback: NOW - 20 * MIN, backup: NOW - 1000 };
      a = await read();
      expect(issuesOf(a, 'near-rpc').map((i) => [i.severity, i.title])).toEqual([
        ['critical', 'NEAR RPC: Backup 1 is 20 min behind'],
        ['warning', 'NEAR RPC: Primary is down: it answered an error; the API is using Backup 1'],
      ]);
      world.near = { primary: NOW - 1000, fallback: NOW - 20 * MIN, backup: NOW - 5 * MIN };
      a = await read();
      expect(tile(a, 'near-rpc').state).toBe('warning');
      expect(lines(a)).toEqual([['Primary', 'ok'], ['Backup 1', 'warning'], ['Backup 2', 'warning']]);
    });

    it('no backup in the manifest: the primary alone, its line and a Not measured line; down is an outage', async () => {
      world.over = { NEAR_RPC_FALLBACK: undefined, NEAR_RPC_FALLBACKS: undefined };
      let a = await read();
      expect(lines(a)).toEqual([['Primary', 'ok'], ['Backup', 'not_measured']]);
      expect(tile(a, 'near-rpc').state).toBe('ok');
      world.near = { ...world.near, primary: 'down' };
      a = await read();
      expect(tile(a, 'near-rpc').state).toBe('critical');
      expect(issuesOf(a, 'near-rpc')[0]).toMatchObject({ title: 'NEAR RPC is down: the API’s only endpoint doesn’t answer' });
    });

    it('rpcFallback outside the API’s list stays probed, as the vault’s; without the new var the API list is rpcFallback alone', async () => {
      world.over = { NEAR_RPC_FALLBACKS: JSON.stringify([BACKUP]) };
      let a = await read();
      expect(lines(a)).toEqual([['Primary', 'ok'], ['Backup 1', 'ok'], ['Vault’s fallback', 'ok']]);
      world.near = { ...world.near, fallback: 'down' };
      a = await read();
      expect(issuesOf(a, 'near-rpc')).toEqual([expect.objectContaining({ severity: 'warning', title: 'NEAR RPC: Vault’s fallback is down: it answered an error' })]);
      world.over = { NEAR_RPC_FALLBACKS: undefined };
      world.near = { ...world.near, fallback: NOW - 1000 };
      expect(lines(await read())).toEqual([['Primary', 'ok'], ['Backup 1', 'ok']]);
    });

    it('the endpoint list ignores junk, duplicates and the primary, and keeps at most the manifest’s number of backups', () => {
      const list = (fallbacks: string | undefined, fallback?: string) => nearEndpoints({ NEAR_RPC: RPC, ...(fallback ? { NEAR_RPC_FALLBACK: fallback } : {}), ...(fallbacks !== undefined ? { NEAR_RPC_FALLBACKS: fallbacks } : {}) }).map((e) => e.label);
      expect(list('not json', FALLBACK)).toEqual(['Primary', 'Backup 1']);
      expect(list(JSON.stringify([RPC, BACKUP, BACKUP, 42, 'ftp://x']))).toEqual(['Primary', 'Backup 1']);
      const many = ['https://a.invalid', 'https://b.invalid', 'https://c.invalid', 'https://d.invalid'];
      expect(list(JSON.stringify(many))).toEqual(['Primary', 'Backup 1', 'Backup 2', 'Backup 3']);
      expect(MAX_NEAR_BACKUPS).toBe(3);
    });
  });

  it('blocking notices waiting 20 min are amber, 2 h red since the oldest; a failed send amber', async () => {
    world.api = apiAnswer({ notices: { pending: 2, oldestAt: NOW - 20 * MIN, truncated: false } });
    let a = await read();
    expect(tile(a, 'email').state).toBe('warning');
    world.console = consoleAnswer({ notices: { pending: 1, oldestAt: NOW - 2 * 3_600_000, truncated: false } });
    a = await read();
    expect(tile(a, 'email').state).toBe('critical');
    expect(issuesOf(a, 'email')[0]).toMatchObject({ title: '3 blocking notices waiting, the oldest for 2 h', since: NOW - 2 * 3_600_000 });
    world.api = apiAnswer();
    world.console = consoleAnswer();
    world.ledger = { ok: true, five: fiveRun({ notices: { acked: 1, failed: 2 } }), fifteen: fifteenRun(), partitions: 11, settlement: { pending: 0, oldestAt: null } };
    expect(issuesOf(await read(), 'email')[0]?.title).toBe('2 email sends weren’t accepted by SendGrid in the last 5-minute run');
  });
});

describe('Free-tier headroom', () => {
  it('cron triggers: at 5 green with a note, over 5 red, uncounted unknown with an issue', async () => {
    world.over = { ACCOUNT_CRONS: JSON.stringify([{ worker: 'a', crons: 4 }, { worker: 'b', crons: 2 }]) };
    let a = await read();
    expect(tile(a, 'cron-triggers').state).toBe('critical');
    world.over = { ACCOUNT_CRONS: undefined };
    a = await read();
    invariants(a);
    expect(tile(a, 'cron-triggers').state).toBe('unknown');
    expect(a.verdict.state).toBe('warning');
  });

  it('a cron run using 38 of its 40 calls is amber', async () => {
    world.ledger = { ok: true, five: fiveRun({ calls: { ops: 1, notices: 37 } }), fifteen: fifteenRun(), partitions: 11, settlement: { pending: 0, oldestAt: null } };
    const a = await read();
    expect(tile(a, 'call-budget').state).toBe('warning');
  });
});

describe('since: first seen by this isolate when the source has no time', () => {
  it('keeps the first sighting across reads and forgets it once the issue is gone', async () => {
    world.http.set(BUILD_URLS.files!, () => new Response('x', { status: 500 }));
    const first = await buildStatus(worldEnv(), staff, 'jwt', NOW);
    const later = await buildStatus(worldEnv(), staff, 'jwt', NOW + 120_000);
    expect(issuesOf(later, 'files')[0]).toMatchObject({ since: NOW, sinceSource: 'first_seen' });
    expect(issuesOf(first, 'files')[0]?.since).toBe(NOW);
    world.http.clear();
    await buildStatus(worldEnv(), staff, 'jwt', NOW + 180_000);
    world.http.set(BUILD_URLS.files!, () => new Response('x', { status: 500 }));
    expect(issuesOf(await buildStatus(worldEnv(), staff, 'jwt', NOW + 240_000), 'files')[0]?.since).toBe(NOW + 240_000);
  });
});

describe('the subrequest budget and the cache (Workers Free: 50 a request)', () => {
  it('the most endpoints the manifest allows (the primary, 3 backups and a separate rpcFallback) stay under 50 with the certs fetch', async () => {
    world.over = { NEAR_RPC_FALLBACKS: JSON.stringify([BACKUP, 'https://b.test.invalid', 'https://c.test.invalid']) };
    for (const u of ['https://b.test.invalid', 'https://c.test.invalid']) world.http.set(u, () => nearBlock(NOW - 1000));
    const a = await read();
    expect(a.calls.byKind.fetch).toBe(10 + 5); // the build reads and the NEAR reads
    expect(a.calls.total).toBe(23);
    expect(a.calls.total + 1).toBeLessThanOrEqual(25);
  });

  it('a cold load makes 21 outbound calls (sandbox-dev’s three NEAR endpoints; the partner labels’ switches, D894), counted the same inside and out; a warm one none, for 30 s', async () => {
    const req = new Request(`${ADMIN}/api/status`, { headers: { 'cf-access-jwt-assertion': await staffJwt() } });
    const res = await statusRoute(worldEnv(), staff, req, NOW);
    const a = await json<StatusAnswer & { cached: boolean }>(res);
    const outside = counts.fetch + counts.rpc + counts.hyperdrive + counts.r2;
    expect({ ...counts }).toEqual({ fetch: 14, rpc: 4, hyperdrive: 1, r2: 2 });
    expect(a.calls).toEqual({ total: 21, byKind: { watchdog: 1, rpc: 4, fetch: 13, hyperdrive: 1, r2: 2 } });
    expect(outside).toBe(a.calls.total);
    // With the Access certs fetch of a cold isolate (before the route), far under 50; and 3 Worker invocations of 32.
    expect(a.calls.total + 1).toBeLessThanOrEqual(25);
    expect(a.cached).toBe(false);

    const warm = await json<{ cached: boolean; ageMs: number; checkedAt: number }>(await statusRoute(worldEnv(), staff, req, NOW + STATUS_CACHE_MS - 1));
    expect(warm).toMatchObject({ cached: true, ageMs: STATUS_CACHE_MS - 1, checkedAt: NOW });
    expect(counts.fetch + counts.rpc + counts.hyperdrive + counts.r2).toBe(outside);

    const again = await json<{ cached: boolean }>(await statusRoute(worldEnv(), staff, req, NOW + STATUS_CACHE_MS));
    expect(again.cached).toBe(false);
    expect(counts.fetch + counts.rpc + counts.hyperdrive + counts.r2).toBe(2 * outside);
  });

  it('D890: “Check again” on the Gas sponsorship tile (?fresh=1) reads everything again past the 30 s cache, at most once per 10 s', async () => {
    const plain = new Request(`${ADMIN}/api/status`);
    const fresh = new Request(`${ADMIN}/api/status?fresh=1`);
    const cold = await json<{ cached: boolean }>(await statusRoute(worldEnv(), staff, plain, NOW));
    expect(cold.cached).toBe(false);
    const one = counts.fetch + counts.rpc + counts.hyperdrive + counts.r2;
    // Within 10 s of the last read: that read answers, saying so, and when the next fresh one may be taken.
    const soon = await json<{ cached: boolean; fresh: { refused: boolean; retryInMs: number } }>(await statusRoute(worldEnv(), staff, fresh, NOW + FRESH_MIN_MS - 1));
    expect(soon).toMatchObject({ cached: true, fresh: { refused: true, retryInMs: 1 } });
    expect(counts.fetch + counts.rpc + counts.hyperdrive + counts.r2).toBe(one);
    // 10 s on (still inside the 30 s cache): a fresh read of every part.
    const got = await json<StatusAnswer & { cached: boolean; fresh: { refused: boolean } }>(await statusRoute(worldEnv(), staff, fresh, NOW + FRESH_MIN_MS));
    expect(got).toMatchObject({ cached: false, checkedAt: NOW + FRESH_MIN_MS, fresh: { refused: false }, freshMinMs: FRESH_MIN_MS, staleAfterMs: STALE_AFTER_MS });
    expect(counts.fetch + counts.rpc + counts.hyperdrive + counts.r2).toBe(2 * one);
    // It is the cached read from then on (an ordinary load costs nothing).
    expect((await json<{ cached: boolean; checkedAt: number }>(await statusRoute(worldEnv(), staff, plain, NOW + FRESH_MIN_MS + 1))).checkedAt).toBe(NOW + FRESH_MIN_MS);
    // Hammering it: one fresh read per 10 s, however many presses.
    for (let i = 1; i <= 9; i++) await statusRoute(worldEnv(), staff, fresh, NOW + FRESH_MIN_MS + i * 1_000);
    expect(counts.fetch + counts.rpc + counts.hyperdrive + counts.r2).toBe(2 * one);
  });

  it('concurrent cold requests share one read', async () => {
    const req = new Request(`${ADMIN}/api/status`);
    const [a, b, c] = await Promise.all([statusRoute(worldEnv(), staff, req, NOW), statusRoute(worldEnv(), staff, req, NOW), statusRoute(worldEnv(), staff, req, NOW)]);
    expect([a.status, b.status, c.status]).toEqual([200, 200, 200]);
    expect(counts.rpc).toBe(4);
    expect(counts.fetch).toBe(14);
  });
});

describe('the route', () => {
  it('is staff only behind Access, GET only, no-store, and answers no secret', async () => {
    expect((await adminRequest('/api/status', { jwt: null })).status).toBe(401);
    expect((await adminRequest('/api/status', { jwt: await staffJwt({ email: 'intruder@hana.example' }) })).status).toBe(403);
    const post = await adminRequest('/api/status', { method: 'POST', body: {} });
    expect(post.status).toBe(405);
    const res = await worker.fetch(new Request(`${ADMIN}/api/status`, { headers: { 'cf-access-jwt-assertion': await staffJwt() } }), worldEnv());
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toContain('no-store');
    const text = await res.text();
    for (const secret of [WATCHDOG_TOKEN, env.EMAIL_API_KEY, env.CANCEL_LINK_KEY, env.INVITE_LINK_KEY].filter((s): s is string => typeof s === 'string')) expect(text).not.toContain(secret);
    expect(text).not.toContain('cf-access-jwt-assertion');
  });

  it('crosses the real API, console and email issuer Workers: their health methods answer (the D1 tiles green)', async () => {
    vi.restoreAllMocks();
    await stubWorld();
    // The real Workers answer (their methods cross, their D1 queries run); only the time each measured for its query is
    // set, to 5 ms, before the page judges it: on a loaded machine a real query took over DB_SLOW_MS (1 s) and the tile
    // read "slow" (2026-12-07, D956's dated line). The slow rule has its own test with set times ("a D1 that fails its
    // probe is red; a slow one amber").
    type Db = { ok: boolean; latencyMs: number };
    const measured: number[] = [];
    const fast = (d: Db): Db => {
      measured.push(d.latencyMs);
      return { ...d, latencyMs: 5 };
    };
    const real = envWith({
      HANA_BUILD: BUILD,
      NEAR_RPC_FALLBACK: FALLBACK,
      USAGE_DB: { connectionString: 'postgresql://stub@127.0.0.1:9/stub' } as unknown as Hyperdrive,
      API: overrideBinding(env.API, {
        systemStatus: async (...a: unknown[]) => {
          const s = (await (env.API.systemStatus as (...x: unknown[]) => Promise<unknown>)(...a)) as { hotDb: Db };
          return { ...s, hotDb: fast(s.hotDb) };
        },
      }),
      CONSOLE: overrideBinding(env.CONSOLE, {
        health: async (...a: unknown[]) => {
          const s = (await (env.CONSOLE.health as (...x: unknown[]) => Promise<unknown>)(...a)) as { db: Db };
          return { ...s, db: fast(s.db) };
        },
      }),
      ISSUER: overrideBinding(env.ISSUER!, {
        health: async (...a: unknown[]) => {
          const s = (await (env.ISSUER!.health as (...x: unknown[]) => Promise<unknown>)(...a)) as { db: Db };
          return { ...s, db: fast(s.db) };
        },
      }),
    });
    const a = await buildStatus(real, staff, await staffJwt(), NOW);
    // Each Worker answered with a measured time of its own (a number, whatever the machine's load).
    expect(measured).toHaveLength(3);
    for (const ms of measured) expect(Number.isFinite(ms) && ms >= 0, String(ms)).toBe(true);
    expect(tile(a, 'hot-db').state).toBe('ok');
    expect(tile(a, 'console-db').state).toBe('ok');
    expect(tile(a, 'issuer-db').state).toBe('ok');
    // The test API's own NEAR RPC is an invalid host: its governance read fails, honestly unknown.
    expect(tile(a, 'contract').state).toBe('unknown');
    invariants(a);
  });
});

describe('Gas sponsorship (D843)', () => {
  const MILLI = 10n ** 15n;
  const HASH = `0x${'ab'.repeat(32)}`;
  const chain = (relayer: Record<string, unknown> = {}, over: Record<string, unknown> = {}) => ({
    chainId: 84532,
    readAt: NOW,
    relayerAddress: '0x7aD3c18E50fB2a6D9e4C31b0F5A7E8c2d1B9f640',
    key: 'ok',
    readEndpoint: 'keyed',
    lowBalanceWei: (50n * MILLI).toString(),
    dailyBudgetWei: (20n * MILLI).toString(),
    oneSendWorstWei: (6n * 10n ** 14n).toString(),
    relayer: { ok: true, started: true, signerAddress: '0x7aD3c18E50fB2a6D9e4C31b0F5A7E8c2d1B9f640', halted: null, waiting: 0, awaitingConfirmation: 0, oldestWaitingMs: null, oldestNotTakenMs: null, nextSlot: 12, spentTodayWei: '0', unconfirmedRefusals: null, lastStaffSeq: 0, staffLog: [], ...relayer },
    budget: { ok: true, spentWei: '0' },
    balance: { ok: true, wei: (112n * MILLI).toString() },
    helper: { address: '0xfC5e59d87a21045E5A480cFD75fcf1b010e8e4AA', pinnedCodeHash: HASH, ok: true, codeHash: HASH, matches: true },
    ...over,
  });

  it('working: one tile per sponsored chain after the NEAR relay tile, in plain words, no issue', async () => {
    world.api = apiAnswer({ evmRelay: { state: 'on', chains: [chain()] } });
    const a = await read();
    invariants(a);
    const funds = a.groups.find((g) => g.id === 'funds')!.tiles.map((t) => t.id);
    expect(funds.indexOf('evm-relay-84532')).toBe(funds.indexOf('near-relay') + 1);
    expect(tile(a, 'evm-relay-84532')).toMatchObject({ state: 'ok', name: 'Gas sponsorship (Base Sepolia)', stateLabel: 'Working', link: { path: '/gas-sponsorship/84532', label: 'Gas sponsorship' } });
    expect(issuesOf(a, 'evm-relay-84532')).toEqual([]);
  });

  it('paused: red, why in a sentence and numbered steps on the tile and its issue, the code for engineers apart, its playbook', async () => {
    world.api = apiAnswer({ evmRelay: { state: 'on', chains: [chain({ halted: { reason: 'relayer_cannot_send', since: NOW - 600_000, slot: 42, code: 'insufficient_funds' } }, { balance: { ok: true, wei: '1000' } })] } });
    const a = await read();
    invariants(a);
    const t = tile(a, 'evm-relay-84532');
    // An API older than D890 (no autoRestart in the view): a person presses Resume.
    const why = 'The relayer wallet is out of money, so gas sponsorship is paused for everyone. It can’t restart by itself this time: the API deployed here is older than this page and can’t do that.';
    expect(t).toMatchObject({ state: 'critical', stateLabel: 'Paused: needs a person', checkAgain: true, explain: { why, code: 'relayer_cannot_send · insufficient_funds · slot 42' } });
    expect(t.explain!.steps).toHaveLength(4);
    // First: look for money that went out without Journear (a thief), before sending more.
    expect(t.explain!.steps[0]).toMatch(/^Open the relayer wallet on Basescan .*If money went out in transfers nobody at Journear made, stop: tell an engineer now and don’t send money\.$/u);
    // D890: one issue (the money asked for once), not a second "running low" beside it.
    const issues = issuesOf(a, 'evm-relay-84532');
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ severity: 'critical', title: why, since: NOW - 600_000, sinceSource: 'source', code: 'relayer_cannot_send · insufficient_funds · slot 42', playbook: { id: 'evm-relay-paused' } });
    expect(issues[0]!.steps).toEqual(t.explain!.steps);
  });

  it('D890: paused for money, restarting by itself once refilled: amber “Restarting by itself”; restarted: Working with its line', async () => {
    const pause = { blocked: null, restartWei: (5021n * 10n ** 13n).toString(), resumeWei: '21000000000000', check: null };
    const halted = { halted: { reason: 'relayer_cannot_send', since: NOW - 600_000, slot: 42, code: 'insufficient_funds' }, autoRestart: { limit: 3, today: 0, recent: [], pause } };
    world.api = apiAnswer({ evmRelay: { state: 'on', chains: [chain(halted, { balance: { ok: true, wei: '1000' } })] } });
    let a = await read();
    invariants(a);
    expect(tile(a, 'evm-relay-84532')).toMatchObject({ state: 'critical', stateLabel: 'Paused: needs money', checkAgain: true });
    world.api = apiAnswer({ evmRelay: { state: 'on', chains: [chain(halted, { balance: { ok: true, wei: (10n ** 18n).toString() } })] } });
    a = await read();
    invariants(a);
    expect(tile(a, 'evm-relay-84532')).toMatchObject({ state: 'warning', stateLabel: 'Restarting by itself' });
    expect(issuesOf(a, 'evm-relay-84532')[0]).toMatchObject({ severity: 'warning', title: 'The relayer wallet has money again (1 test ETH). Gas sponsorship restarts by itself within 2 minutes.' });
    const entry = { seq: 1, at: NOW - 4_000, who: 'relayer (automatic)', tool: 'resume', slot: null, note: 'Restarted by itself after a refill (D890).', done: true, refused: null, auto: true };
    world.api = apiAnswer({ evmRelay: { state: 'on', chains: [chain({ staffLog: [entry], lastStaffSeq: 1, autoRestart: { limit: 3, today: 1, recent: [NOW - 4_000], pause: null } })] } });
    a = await read();
    const t = tile(a, 'evm-relay-84532');
    expect(t).toMatchObject({ state: 'ok', stateLabel: 'Working' });
    expect(t.lines).toContainEqual(expect.objectContaining({ label: 'Last restart', detail: 'Restarted by itself after a refill, 4 s ago (1 of 3 today)' }));
  });

  it('what it affects is scoped to its own network and to new actions, on the tile and on every issue (paused, low, budget; D879 review)', async () => {
    const local = (over: Record<string, unknown>, relayer: Record<string, unknown> = {}) => ({ ...chain(relayer, over), chainId: 31337 });
    const cases: [string, ReturnType<typeof chain>[]][] = [
      ['paused', [chain({ halted: { reason: 'relayer_cannot_send', since: NOW - 600_000, slot: 42, code: 'insufficient_funds' } }, { balance: { ok: true, wei: '1000' } })]],
      ['low', [chain({}, { balance: { ok: true, wei: (31n * MILLI).toString() } })]],
      ['budget', [chain({}, { budget: { ok: true, spentWei: (17n * MILLI).toString() } })]],
      ['two networks', [chain({}, { balance: { ok: true, wei: (31n * MILLI).toString() } }), local({ budget: { ok: true, spentWei: (20n * MILLI).toString() } })]],
    ];
    const want = (name: string) => `Users’ actions on ${name} whose gas Journear pays: while it is paused or switched off, no new action there gets its gas paid`;
    for (const [what, chains] of cases) {
      world.api = apiAnswer({ evmRelay: { state: 'on', chains } });
      const a = await read();
      for (const c of chains) {
        const id = `evm-relay-${c.chainId}`;
        const name = c.chainId === 84532 ? 'Base Sepolia' : 'the local test network';
        expect(tile(a, id).affects, what).toBe(want(name));
        const issues = issuesOf(a, id);
        expect(issues.length, what).toBeGreaterThan(0);
        for (const i of issues) expect(i.affects, `${what} ${i.title}`).toBe(want(name));
      }
    }
    // No network known (not set up anywhere): the general line.
    world.api = apiAnswer({ evmRelay: { state: 'bad_config', chains: [] } });
    const a = await read();
    expect(tile(a, 'evm-relay').affects).toBe('Users’ actions on EVM test networks whose gas Journear pays: while it is paused or switched off, no new action gets its gas paid');
  });

  it('low on money, the key used elsewhere, not set up, refused settings, an unreadable answer', async () => {
    world.api = apiAnswer({ evmRelay: { state: 'on', chains: [chain({}, { balance: { ok: true, wei: (31n * MILLI).toString() } })] } });
    let a = await read();
    expect(tile(a, 'evm-relay-84532')).toMatchObject({ state: 'warning', stateLabel: 'Low on money' });
    world.api = apiAnswer({ evmRelay: { state: 'on', chains: [chain({ halted: { reason: 'foreign_transactions', since: NOW - 60_000, slot: null, code: null } })] } });
    a = await read();
    expect(tile(a, 'evm-relay-84532')).toMatchObject({ state: 'critical', stateLabel: 'Paused: needs a person', explain: { code: 'foreign_transactions' } });
    world.api = apiAnswer({ evmRelay: { state: 'on', chains: [chain({}, { key: 'missing' })] } });
    a = await read();
    expect(tile(a, 'evm-relay-84532')).toMatchObject({ state: 'warning', stateLabel: 'Not set up' });
    world.api = apiAnswer({ evmRelay: { state: 'bad_config', chains: [] } });
    a = await read();
    expect(tile(a, 'evm-relay')).toMatchObject({ state: 'critical', stateLabel: 'Not set up' });
    world.api = apiAnswer({ evmRelay: { state: 'on', chains: [{ chainId: 84532 }] } });
    a = await read();
    invariants(a);
    expect(tile(a, 'evm-relay-84532').state).toBe('unknown');
    // An API older than this console sends no `evmRelay`: amber, "deploy the API first", never grey "Not set up".
    const { evmRelay: _e, ...old } = apiAnswer();
    world.api = old;
    a = await read();
    expect(tile(a, 'evm-relay')).toMatchObject({ state: 'warning', stateLabel: 'Needs a look', detail: 'This page is newer than the API: deploy the API first.' });
    world.api = apiAnswer({ evmRelay: { state: 'timeout', chains: [] } });
    a = await read();
    expect(tile(a, 'evm-relay')).toMatchObject({ state: 'unknown', stateLabel: 'Can’t check right now' });
    // The trusted read endpoint missing outside local* envs: sponsorship is off, its own Not set up case with the upload step.
    world.api = apiAnswer({ evmRelay: { state: 'on', chains: [chain({}, { readEndpoint: 'missing' })] } });
    a = await read();
    expect(tile(a, 'evm-relay-84532')).toMatchObject({ state: 'warning', stateLabel: 'Not set up', explain: { code: 'read_endpoint_missing' } });
    expect(tile(a, 'evm-relay-84532').explain!.steps[1]).toMatch(/EVM_SPONSOR_RPC_84532/u);
    // A worse second problem is said by the label too, not hidden behind "Working".
    world.api = apiAnswer({ evmRelay: { state: 'on', chains: [chain({}, { budget: { ok: true, spentWei: (20n * MILLI).toString() } })] } });
    a = await read();
    expect(tile(a, 'evm-relay-84532')).toMatchObject({ state: 'critical', stateLabel: 'Needs a person' });
  });
});

describe('Neon compute on the free plan (D872)', () => {
  const PLAN = '{"computeHoursPerMonth":100,"computeUnits":0.25}';
  const HOUR = 60 * MIN;
  const month = () => new Date(NOW).toISOString().slice(0, 7);
  /** The month's row with `awakeH` hours awake so far (closed), its open window just ended. */
  const neon = (awakeH: number | null, over: Record<string, unknown> = {}) => ({
    state: 'on',
    plan: { computeHoursPerMonth: 100, computeUnits: 0.25 },
    readAt: NOW,
    month: month(),
    row: awakeH === null ? null : { firstAt: Date.UTC(new Date(NOW).getUTCFullYear(), new Date(NOW).getUTCMonth(), 1, 0, 0, 2), closedMs: awakeH * HOUR, winStart: NOW - MIN, winEnd: NOW - MIN, windows: 340, alerted: 0, updatedAt: NOW - MIN },
    runs: {
      'cron.last_run': { value: JSON.stringify(fiveRun({ at: NOW - 4 * MIN })), updatedAt: NOW - 4 * MIN },
      'ledger_cron.last_run': { value: JSON.stringify(fifteenRun({ at: NOW - 4 * MIN })), updatedAt: NOW - 4 * MIN },
      'ledger.health': { value: JSON.stringify({ at: NOW - 4 * MIN, ok: true, partitionsAhead: 12, settlement: { pending: 2, oldestAt: NOW - 30 * MIN } }), updatedAt: NOW - 4 * MIN },
    },
    ...over,
  });
  const tracked = () => {
    world.over = { NEON_PLAN: PLAN, OPS_EVERY_MINUTES: '15' };
  };

  it('without NEON_PLAN: Neon’s hours are not measured, and the page reads the ledger itself, over one connection', async () => {
    const a = await read();
    expect(tile(a, 'neon-compute')).toMatchObject({ state: 'not_measured', detail: 'Not tracked here: this env’s Neon plan has no monthly allowance in its manifest (usage.neonPlan)' });
    expect(counts.hyperdrive).toBe(1);
    expect(tile(a, 'cron-admin-5').name).toBe('Admin every 5 min (notices, feed, watcher)');
  });

  it('with it the page never opens the ledger: its tiles come from the crons’ report to the API', async () => {
    tracked();
    world.api = apiAnswer({ neon: neon(40) });
    const a = await read();
    invariants(a);
    expect(counts.hyperdrive).toBe(0);
    expect(a.calls.byKind.hyperdrive ?? 0).toBe(0);
    expect(tile(a, 'ledger')).toMatchObject({ state: 'ok', detail: 'Reachable at the 15-minute run 4 min ago · 12 months ahead · 2 events to settle' });
    // The 5-minute tile: its name says the feed and the watcher run every 15 minutes, its lateness is judged on 15.
    expect(tile(a, 'cron-admin-5')).toMatchObject({ state: 'ok', name: 'Admin every 5 min (notices; feed and watcher every 15 min)' });
    expect(tile(a, 'cron-admin-15').state).toBe('ok');
    expect(tile(a, 'call-budget').detail).toBe('Last runs: 5-minute 5 and 15-minute 3 of 40 calls');
    // 32 minutes since the feed and watcher ran: within 2 × 15 + 5 at 15 (red at 5: past 6 × 5).
    const late = apiAnswer({ neon: neon(40, { runs: { ...neon(40).runs, 'cron.last_run': { value: JSON.stringify(fiveRun({ at: NOW - 32 * MIN })), updatedAt: NOW - 32 * MIN } } }) });
    world.api = late;
    expect(tile(await read(), 'cron-admin-5').state).toBe('ok');
    world.over = { NEON_PLAN: PLAN };
    expect(tile(await read(), 'cron-admin-5').state).toBe('critical');
  });

  it('the tile’s words: green below 70%, amber from 70%, red from 90%, each with the playbook', async () => {
    tracked();
    world.api = apiAnswer({ neon: neon(160) }); // 160 h awake × 0.25 CU = 40 compute-hours
    let a = await read();
    const t = tile(a, 'neon-compute');
    expect(t.state).toBe('ok');
    expect(t.name).toBe('Neon compute this month');
    expect(t.detail).toMatch(/^About 40 of 100 compute-hours used this month \(estimate\) · 340 wake-ups · on course for about \d+ · starts again on 1 [A-Z][a-z]{2}$/u);
    expect(t.affects).toBe('The usage database on Neon’s free plan: at 100% Neon pauses it until the 1st (usage records, the security feed and alerts stop; logins keep working)');
    expect(issuesOf(a, 'neon-compute')).toEqual([]);
    world.api = apiAnswer({ neon: neon(288) }); // 72 compute-hours
    a = await read();
    expect(tile(a, 'neon-compute').state).toBe('warning');
    expect(issuesOf(a, 'neon-compute').map((i) => [i.severity, i.title, i.action, i.playbook?.id])).toEqual([
      ['warning', 'The usage database has used about 72 of its 100 free compute-hours this month (estimate, 72%)', 'At 100% Neon pauses it until the 1st: logins keep working, but usage records, the security feed and the alerts stop. Check the real figure in Neon’s console, then follow the playbook.', 'neon-compute-high'],
    ]);
    world.api = apiAnswer({ neon: neon(364) }); // 91 compute-hours
    a = await read();
    expect(tile(a, 'neon-compute').state).toBe('critical');
    expect(issuesOf(a, 'neon-compute')[0]!.title).toBe('The usage database has used about 91 of its 100 free compute-hours this month (estimate, 91%)');
    // Small figures keep a decimal; no wake-up yet this month is 0.
    world.api = apiAnswer({ neon: neon(17) });
    expect(tile(await read(), 'neon-compute').detail).toMatch(/^About 4\.3 of 100 /u);
    world.api = apiAnswer({ neon: neon(null) });
    expect(tile(await read(), 'neon-compute').detail).toMatch(/^About 0 of 100 compute-hours used this month \(estimate\) · 0 wake-ups/u);
  });

  it('a month counted only from the deploy: amber, “Counted since”, no projection and no share of the allowance', async () => {
    tracked();
    // Counting began 49 hours into the month (past the 48 hours a whole month allows).
    const first = Date.UTC(new Date(NOW).getUTCFullYear(), new Date(NOW).getUTCMonth(), 3, 1, 0);
    const partial = neon(4, {});
    (partial as { row: Record<string, unknown> }).row.firstAt = first;
    world.api = apiAnswer({ neon: partial });
    const a = await read();
    invariants(a);
    const since = new Date(first);
    const day = `${since.getUTCDate()} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][since.getUTCMonth()]}`;
    const t = tile(a, 'neon-compute');
    expect(t).toMatchObject({ state: 'warning', detail: `Counted since ${day}: about 1 compute-hours since then. Neon’s own figure for the month is higher: check Neon’s console.` });
    expect(t.detail).not.toMatch(/of 100|on course/u);
    expect(issuesOf(a, 'neon-compute').map((i) => [i.severity, i.title, i.playbook?.id])).toEqual([['warning', `This month’s Neon estimate only counts from ${day}: check Neon’s console for the month’s figure`, 'neon-compute-high']]);
  });

  it('a start within 48 hours of the 1st: the month counts whole, the hours before assumed awake, and the tile says so', async () => {
    tracked();
    const first = Date.UTC(new Date(NOW).getUTCFullYear(), new Date(NOW).getUTCMonth(), 1, 8, 0);
    const n = neon(160); // 40 compute-hours counted
    (n as { row: Record<string, unknown> }).row.firstAt = first;
    world.api = apiAnswer({ neon: n });
    const a = await read();
    const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][new Date(first).getUTCMonth()];
    // + 8 h assumed awake × 0.25 CU = 2 more: about 42.
    expect(tile(a, 'neon-compute')).toMatchObject({ state: 'ok' });
    expect(tile(a, 'neon-compute').detail).toMatch(new RegExp(`^About 42 of 100 compute-hours used this month \\(estimate\\) \\(counting began on 1 ${mon}; the hours before are assumed awake\\) · 340 wake-ups · on course for about \\d+ · starts again on 1 [A-Z][a-z]{2}$`, 'u'));
    // Exactly 48 hours in: still whole; a start at 00:00 on the 1st says nothing about it.
    (n as { row: Record<string, unknown> }).row.firstAt = Date.UTC(new Date(NOW).getUTCFullYear(), new Date(NOW).getUTCMonth(), 3, 0, 0);
    expect(tile(await read(), 'neon-compute').detail).toContain('the hours before are assumed awake');
    expect(tile(await read(), 'neon-compute').detail).not.toMatch(/^Counted since/u);
    world.api = apiAnswer({ neon: neon(160) });
    expect(tile(await read(), 'neon-compute').detail).not.toContain('assumed awake');
  });

  it('Neon down: the 15-minute tile says the run happened but couldn’t reach the database', async () => {
    tracked();
    world.api = apiAnswer({ neon: neon(10, { runs: { ...neon(10).runs, 'ledger.health': { value: JSON.stringify({ at: NOW - 2 * MIN, ok: false }), updatedAt: NOW - 2 * MIN } } }) });
    const a = await read();
    invariants(a);
    expect(tile(a, 'cron-admin-15')).toMatchObject({ state: 'warning', detail: 'Last ran 2 min ago but couldn’t reach the usage database' });
    expect(issuesOf(a, 'cron-admin-15')).toEqual([]);
    expect(tile(a, 'ledger').state).toBe('critical');
  });

  it('unknown, never green: an older API, an API without the plan, a D1 failure, no report yet, a stale or failed report', async () => {
    tracked();
    // An API older than D872 sends no `neon` at all (apiAnswer() has none).
    world.api = apiAnswer();
    let a = await read();
    invariants(a);
    expect(tile(a, 'neon-compute')).toMatchObject({ state: 'unknown', detail: 'Unknown: the API doesn’t count it yet' });
    expect(tile(a, 'ledger')).toMatchObject({ state: 'unknown' });
    expect(counts.hyperdrive).toBe(0);
    world.api = apiAnswer({ neon: { state: 'off' } });
    expect(tile(await read(), 'neon-compute')).toMatchObject({ state: 'unknown', detail: 'Not tracked: the API has no Neon plan set (NEON_PLAN)' });
    world.api = apiAnswer({ neon: { state: 'error' } });
    expect(tile(await read(), 'neon-compute').state).toBe('unknown');
    world.api = apiAnswer({ neon: neon(10, { runs: {} }) });
    a = await read();
    expect(tile(a, 'ledger')).toMatchObject({ state: 'unknown', detail: 'Not read from here (opening it would wake the database): no report from the 15-minute run yet' });
    world.api = apiAnswer({ neon: neon(10, { runs: { 'ledger.health': { value: JSON.stringify({ at: NOW - 50 * MIN, ok: true, partitionsAhead: 12, settlement: null }), updatedAt: NOW - 50 * MIN } } }) });
    expect(tile(await read(), 'ledger')).toMatchObject({ state: 'unknown', detail: 'Last checked 50 min ago by the 15-minute run' });
    world.api = apiAnswer({ neon: neon(10, { runs: { 'ledger.health': { value: JSON.stringify({ at: NOW - 3 * MIN, ok: false }), updatedAt: NOW - 3 * MIN } } }) });
    a = await read();
    expect(tile(a, 'ledger')).toMatchObject({ state: 'critical', detail: 'Unreachable at the last 15-minute run' });
    expect(issuesOf(a, 'ledger')[0]!.playbook?.id).toBe('neon-compute-high');
  });
});
