// deploy-check (D384): which pieces of an env it reads, how it reads each build id (JSON `build`, the vault bundle's
// banner, the auth page's meta), what fails and what warns, the read-only D1 migrations check, and the exit code.
// Stubbed fetch and wrangler: no network.
import { type Manifest, loadEnv } from '@hana-id/env';
import { buildMeta, vaultBanner } from '@hana-id/env/build-id';
import type { LocalBuild } from '@hana-id/env/local-build';
import { describe, expect, it } from 'vitest';
import { CliError } from '../lib/cli.ts';
import {
  BANNER_LIMIT,
  apiSecretNames,
  checkUsageBinding,
  hyperdriveGetArgv,
  hyperdriveNameOf,
  GROUPS,
  checkTargets,
  d1Targets,
  deployCheck,
  deployedVersions,
  deploymentStatusArgv,
  isProductionNetwork,
  judge,
  judgeUsageCapture,
  orgKindArgv,
  orgKindOf,
  readUsageCapture,
  migrationsListArgv,
  observe,
  observeWrangler,
  parseGroups,
  pendingMigrations,
  selectGroups,
  versionBuild,
  versionViewArgv,
  type Observed,
  type WranglerResult,
  type WranglerRun,
} from '../lib/deploy-check.ts';
import { loadDelegateArtifact } from '../lib/evm-delegate-artifacts.ts';
import { sponsorFixture } from '../../packages/env/src/evm-sponsor.fixture.ts';

const HEAD = '0485faa1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7';
const ID = '0485faa1c2d3';
const OLD = '6426908aaaaa';
const head = (dirty = false): LocalBuild => ({ id: dirty ? `${ID}-dirty` : ID, commit: ID, dirty, head: HEAD });

// sandbox-dev without its dashboard blocks (it has them since M4, D414): these tests are about an env without a dashboard.
const { console: _console, files: _files, admin: _admin, usage: _usage, email: _email, ownerGrantDelayMs: _ownerGrant, ...sandboxBare } = loadEnv('sandbox-dev');
const m: Manifest = {
  ...(sandboxBare as Manifest),
  apiUrl: 'https://api.example.test',
  vaultOrigin: 'https://vault.example.test',
  authOrigin: 'https://auth.example.test',
};
const withIssuer: Manifest = { ...m, emailIssuer: { ...m.emailIssuer!, url: 'https://issuer.example.test' } };
const noIssuer: Manifest = { ...m, emailIssuer: undefined };

const URLS = {
  api: 'https://api.example.test/v1/health',
  vaultWorker: 'https://vault.example.test/.well-known/hana-build',
  vaultJs: 'https://vault.example.test/vault.js',
  authWorker: 'https://auth.example.test/.well-known/hana-build',
  authLogin: 'https://auth.example.test/login',
  issuer: 'https://issuer.example.test/v1/email/health',
};

type Answer = Response | (() => Response) | Error;
/** An env whose every piece runs `id` unless `over` says otherwise. */
function server(id: string, over: Partial<Record<keyof typeof URLS, Answer>> = {}) {
  const seen: { url: string; init: RequestInit }[] = [];
  const defaults: Record<keyof typeof URLS, () => Response> = {
    api: () => Response.json({ ok: true, env: 'sandbox-dev', hotDb: 9, build: id }),
    vaultWorker: () => Response.json({ build: id }),
    vaultJs: () => new Response(`${vaultBanner(id)}\nvar a=1;${'x'.repeat(100_000)}`),
    authWorker: () => Response.json({ build: id }),
    authLogin: () => new Response(`<!doctype html><head>${buildMeta(id)}<title>Hana</title></head>`),
    issuer: () => Response.json({ ok: true, env: 'sandbox-dev', build: id }),
  };
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    seen.push({ url, init: init ?? {} });
    const key = (Object.keys(URLS) as (keyof typeof URLS)[]).find((k) => URLS[k] === url);
    if (!key) return new Response('not found', { status: 404 });
    const a = over[key];
    if (a instanceof Error) throw a;
    if (a instanceof Response) return a;
    return (a ?? defaults[key])();
  }) as typeof fetch;
  return { fetchFn, seen };
}

/** The integrity reads (D994: the auth pages', the vault's) have their own tests (deploy-check-integrity.test.ts): here they find nothing, unless a test passes its own. */
const noIntegrityRead = async () => ({ lines: [], failures: [], notes: [] });

const run = async (argv: string[], fetchFn: typeof fetch, extra: Parameters<typeof deployCheck>[1] = {}) => {
  const lines: string[] = [];
  const code = await deployCheck(argv, { fetch: fetchFn, localBuild: () => head(), loadManifest: () => withIssuer, log: (l) => lines.push(l), env: {}, pageIntegrity: noIntegrityRead, vaultIntegrity: noIntegrityRead, ...extra });
  return { code, out: lines.join('\n') };
};

describe('checkTargets', () => {
  it('reads the API, both page Workers, both bundles and the issuer, at the paths each serves its build id', () => {
    expect(checkTargets(withIssuer).map((t) => [t.name, t.url, t.kind])).toEqual([
      ['api', URLS.api, 'json'],
      ['vault worker', URLS.vaultWorker, 'json'],
      ['vault bundle', URLS.vaultJs, 'vault-js'],
      ['auth worker', URLS.authWorker, 'json'],
      ['auth pages', URLS.authLogin, 'html-meta'],
      ['email issuer', URLS.issuer, 'json'],
      // sandbox-dev has a watchdog block: a piece, read only with --only watchdog (selectGroups).
      ['watchdog worker', `wrangler: ${m.watchdog!.cloudflare.workerName}`, 'wrangler'],
    ]);
  });

  it('leaves out what the manifest doesn’t have; the issuer defaults to the API’s URL', () => {
    expect(checkTargets(noIssuer).map((t) => t.name)).not.toContain('email issuer');
    const { vaultOrigin: _v, authOrigin: _a, watchdog: _w, ...apiOnly } = noIssuer;
    expect(checkTargets(apiOnly as Manifest).map((t) => t.name)).toEqual(['api']);
    const shared = { ...m, apiUrl: 'https://api.example.test/', emailIssuer: { ...m.emailIssuer!, url: undefined } } as Manifest;
    expect(checkTargets(shared).find((t) => t.name === 'email issuer')?.url).toBe('https://api.example.test/v1/email/health');
    expect(checkTargets(shared)[0]!.url).toBe(URLS.api);
  });

  it('sandbox-dev’s own manifest (its dashboard blocks since D414): the console, console-auth, files and admin pieces too', () => {
    const real = loadEnv('sandbox-dev');
    expect(checkTargets(real).map((t) => t.name)).toEqual([
      'api', 'vault worker', 'vault bundle', 'auth worker', 'auth pages', 'email issuer',
      'console worker', 'console spa', 'console-auth worker', 'files worker', 'admin worker', 'watchdog worker',
    ]);
    expect(checkTargets(real).find((t) => t.name === 'console spa')?.url).toBe(`${real.console!.origin}/`);
    expect(checkTargets(real).find((t) => t.name === 'files worker')?.url).toBe(`${real.files!.origin}/.well-known/hana-build`);
  });
});

describe('observe', () => {
  const t = (name: keyof typeof URLS) => checkTargets(withIssuer).find((x) => x.url === URLS[name])!;

  it('reads `build` from a JSON answer, the vault bundle’s first line and the auth page’s meta', async () => {
    const { fetchFn } = server(`${ID}-dirty`);
    for (const k of ['api', 'vaultWorker', 'vaultJs', 'authWorker', 'authLogin', 'issuer'] as const) {
      const o = await observe(t(k), fetchFn);
      expect(o.problem, k).toBeNull();
      expect(o.build, k).toEqual({ id: `${ID}-dirty`, commit: ID, dirty: true });
    }
  });

  it('never follows a redirect, asks past caches, and gives up after a timeout', async () => {
    const { fetchFn, seen } = server(ID);
    await observe(t('api'), fetchFn);
    expect(seen[0]!.init.redirect).toBe('manual');
    expect((seen[0]!.init.headers as Record<string, string>)['cache-control']).toBe('no-cache');
    expect(seen[0]!.init.signal).toBeInstanceOf(AbortSignal);
    const moved = server(ID, { api: new Response(null, { status: 302, headers: { location: 'https://elsewhere.example' } }) });
    expect((await observe(t('api'), moved.fetchFn)).problem).toBe('redirected (HTTP 302)');
  });

  it('reads only the start of the vault bundle', async () => {
    let pulled = 0;
    const big = new ReadableStream<Uint8Array>({
      pull(c) {
        pulled += 1;
        c.enqueue(new TextEncoder().encode(pulled === 1 ? `${vaultBanner(ID)}\n` : 'x'.repeat(65_536)));
        if (pulled > 1000) c.close();
      },
    });
    const o = await observe(t('vaultJs'), server(ID, { vaultJs: new Response(big) }).fetchFn);
    expect(o.build?.id).toBe(ID);
    expect(pulled).toBeLessThan(5);
    expect(BANNER_LIMIT).toBeLessThanOrEqual(1024);
  });

  it('names what is wrong, never echoing the answer', async () => {
    const cases: [keyof typeof URLS, Answer, RegExp][] = [
      ['api', Response.json({ ok: true, hotDb: 9 }), /deployed before D384/u],
      ['api', Response.json({ ok: true, build: null }), /not stamped/u],
      ['api', Response.json({ build: 'evil\u001b[31m' }), /^malformed build id$/u],
      ['api', new Response('<html>'), /not JSON/u],
      ['api', Response.json({ build: ID, pad: 'x'.repeat(20_000) }), /too large/u],
      ['api', new Response('down', { status: 503 }), /^HTTP 503$/u],
      ['api', new Error('ECONNREFUSED'), /^unreachable$/u],
      ['vaultWorker', new Response('Not found', { status: 404 }), /^HTTP 404$/u],
      ['vaultJs', new Response('var a=1;/* hana-build 0485faa1c2d3 */'), /no build id in the bundle/u],
      ['authLogin', new Response('<!doctype html><title>old</title>'), /no build id in the page/u],
    ];
    for (const [k, answer, want] of cases) {
      const o = await observe(t(k), server(ID, { [k]: answer }).fetchFn);
      expect(o.build, `${k} ${want}`).toBeNull();
      expect(o.problem, `${k}`).toMatch(want);
      expect(o.problem).not.toContain('evil');
    }
  });
});

describe('judge', () => {
  const obs = (name: string, id: string | null, problem: string | null = null): Observed => ({
    name,
    url: `https://${name}.example`,
    build: id ? { id, commit: id.slice(0, 12), dirty: id.endsWith('-dirty') } : null,
    problem,
  });

  it('passes when every piece runs HEAD', () => {
    expect(judge([obs('api', ID), obs('vault bundle', ID)], head())).toEqual({ failures: [], warnings: [] });
  });

  it('fails a piece on another commit than HEAD: the 2026-11-05 stale vault bundle', () => {
    const { failures } = judge([obs('api', ID), obs('vault worker', ID), obs('vault bundle', OLD)], head());
    expect(failures).toEqual([`vault bundle runs ${OLD}, not this checkout's ${ID} (HEAD)`]);
  });

  it('fails an unreadable or unstamped piece', () => {
    expect(judge([obs('api', ID), obs('auth worker', null, 'not stamped')], head()).failures).toEqual(['auth worker: not stamped (https://auth worker.example)']);
  });

  it('--skip-head compares the pieces with each other only', () => {
    expect(judge([obs('api', OLD), obs('vault bundle', OLD)], null).failures).toEqual([]);
    expect(judge([obs('api', OLD), obs('vault bundle', ID)], null).failures).toEqual([`the pieces run different commits: api ${OLD}, vault bundle ${ID}`]);
  });

  it('warns on a piece deployed from a dirty tree (--strict: fails), and on a dirty checkout', () => {
    const dirty = [obs('api', `${ID}-dirty`), obs('vault bundle', ID)];
    const loose = judge(dirty, head());
    expect(loose.failures).toEqual([]);
    expect(loose.warnings).toEqual([`api was deployed from a tree with uncommitted changes (${ID}-dirty): its code is not exactly any commit`]);
    expect(judge(dirty, head(), { strict: true }).failures).toHaveLength(1);
    expect(judge([obs('api', ID)], head(true)).warnings[0]).toMatch(/this checkout has uncommitted changes/u);
  });
});

describe('D1 migrations (--d1)', () => {
  it('lists each database with wrangler’s read-only `migrations list --remote`, from the app that binds it', () => {
    expect(migrationsListArgv('hana-id-sandbox-dev')).toEqual(['exec', 'wrangler', 'd1', 'migrations', 'list', 'hana-id-sandbox-dev', '--remote']);
    expect(migrationsListArgv('x')).not.toContain('apply');
    const t = d1Targets(withIssuer);
    expect(t.map((x) => [x.name, x.db, x.dir.split('/').slice(-2).join('/')])).toEqual([
      ['api D1', withIssuer.cloudflare.d1Name, 'apps/api'],
      ['issuer D1', withIssuer.emailIssuer!.cloudflare.d1Name, 'apps/email-issuer'],
    ]);
    expect(d1Targets(noIssuer).map((x) => x.name)).toEqual(['api D1']);
  });

  it('reads wrangler’s answer: none pending, the pending names, or something else', () => {
    expect(pendingMigrations('✅ No migrations to apply!\n')).toEqual([]);
    const table = 'Migrations to be applied:\n┌──────────────────────────┐\n│ Name                     │\n├──────────────────────────┤\n│ 0011_wallet_directory.sql │\n│ 0012_next.sql │\n└──────────────────────────┘\n';
    expect(pendingMigrations(table)).toEqual(['0011_wallet_directory.sql', '0012_next.sql']);
    expect(pendingMigrations('✘ [ERROR] Not logged in')).toBeNull();
  });
});

describe('deployCheck', () => {
  it('exit 0 when every piece runs HEAD, printing each piece', async () => {
    const { fetchFn, seen } = server(ID);
    const { code, out } = await run(['sandbox-dev'], fetchFn);
    expect(code).toBe(0);
    // The API's health answer is read twice: for its build id, and for whether usage capture is on.
    expect([...new Set(seen.map((s) => s.url))].sort()).toEqual(Object.values(URLS).sort());
    expect(seen.filter((s) => s.url === URLS.api)).toHaveLength(2);
    for (const name of ['api', 'vault worker', 'vault bundle', 'auth worker', 'auth pages', 'email issuer']) expect(out).toMatch(new RegExp(`${name}\\s+${ID}`, 'u'));
    expect(out).toContain(`OK: every piece of sandbox-dev runs ${ID}`);
  });

  it('exit 1 on a stale bundle, an unstamped Worker or an unreachable issuer', async () => {
    for (const over of [
      { vaultJs: new Response(`${vaultBanner(OLD)}\n`) },
      { authWorker: Response.json({ build: null }) },
      { issuer: new Error('down') },
    ]) {
      const { code, out } = await run(['sandbox-dev'], server(ID, over).fetchFn);
      expect(code, JSON.stringify(Object.keys(over))).toBe(1);
      expect(out).toMatch(/FAIL: /u);
    }
  });

  it('--skip-head passes an env that agrees on another commit; --strict fails a dirty deploy', async () => {
    expect((await run(['sandbox-dev'], server(OLD).fetchFn)).code).toBe(1);
    expect((await run(['sandbox-dev', '--skip-head'], server(OLD).fetchFn)).code).toBe(0);
    expect((await run(['sandbox-dev'], server(`${ID}-dirty`).fetchFn)).code).toBe(0);
    expect((await run(['sandbox-dev', '--strict'], server(`${ID}-dirty`).fetchFn)).code).toBe(1);
  });

  it('--d1 fails on a pending migration, a failed or unrecognised wrangler run, or a missing config', async () => {
    const calls: { dir: string; argv: string[] }[] = [];
    const answer = (output: string, status = 0) => (dir: string, argv: string[]) => {
      calls.push({ dir, argv });
      return { status, output };
    };
    const ok = await run(['sandbox-dev', '--d1'], server(ID).fetchFn, { pnpm: answer('✅ No migrations to apply!'), hasWranglerConfig: () => true });
    expect(ok.code).toBe(0);
    expect(calls.map((c) => c.argv[5])).toEqual([withIssuer.cloudflare.d1Name, withIssuer.emailIssuer!.cloudflare.d1Name]);
    expect(ok.out).toMatch(/every migration of this checkout is applied/u);

    const pending = await run(['sandbox-dev', '--d1'], server(ID).fetchFn, { pnpm: answer('Migrations to be applied:\n│ 0011_wallet_directory.sql │'), hasWranglerConfig: () => true });
    expect(pending.code).toBe(1);
    expect(pending.out).toMatch(/lacks 1 migration\(s\) of this checkout: 0011_wallet_directory\.sql/u);

    for (const pnpm of [answer('✘ [ERROR] Couldn’t find a D1 DB', 1), answer('something new')]) {
      const r = await run(['sandbox-dev', '--d1'], server(ID).fetchFn, { pnpm, hasWranglerConfig: () => true });
      expect(r.code).toBe(1);
      expect(r.out).toMatch(/wrangler d1 migrations list .* --remote (failed|printed something unexpected)/u);
    }
    const unconfigured = await run(['sandbox-dev', '--d1'], server(ID).fetchFn, { pnpm: answer('✅ No migrations to apply!'), hasWranglerConfig: () => false });
    expect(unconfigured.code).toBe(1);
    expect(unconfigured.out).toMatch(/no wrangler config in apps\/api; generate it for sandbox-dev first: corepack pnpm --filter @hana-id\/api gen sandbox-dev/u);
  });

  it('without --d1 runs no wrangler', async () => {
    let ran = false;
    await run(['sandbox-dev'], server(ID).fetchFn, {
      pnpm: () => {
        ran = true;
        return { status: 0, output: '' };
      },
    });
    expect(ran).toBe(false);
  });

  it('takes exactly one env, never a local* one, and no unknown flag', async () => {
    const { fetchFn } = server(ID);
    await expect(run([], fetchFn)).rejects.toBeInstanceOf(CliError);
    await expect(run(['a', 'b'], fetchFn)).rejects.toBeInstanceOf(CliError);
    await expect(run(['local-dev'], fetchFn)).rejects.toThrow(/local\* envs/u);
    await expect(run(['sandbox-dev', '--fix'], fetchFn)).rejects.toBeInstanceOf(CliError);
  });
});

// ---- D406: the console, console-auth, files, admin and watchdog Workers ----

/** sandbox-dev with every dashboard block (as a production env has them), on test origins. */
const full = {
  ...withIssuer,
  console: { workerName: 'hana-id-console-x', d1Name: 'hana-id-console-x', origin: 'https://console.example.test', authWorkerName: 'hana-id-console-auth-x', authOrigin: 'https://console-auth.example.test' },
  files: { workerName: 'hana-id-files-x', origin: 'https://files.example.test', logosBucket: 'hana-id-logos-x', statementsBucket: 'hana-id-statements-x', exportsBucket: 'hana-id-exports-x' },
  admin: { workerName: 'hana-id-admin-x', origin: 'https://admin.example.test', accessTeamDomain: 'team.cloudflareaccess.com', accessAud: 'UNSET', staffEmails: ['staff@example.com'] },
} as Manifest;
const WATCHDOG = full.watchdog!.cloudflare;
/** sandbox-dev's main Cloudflare account (cloudflare.accountId, 2026-12-09). */
const ACCOUNT = 'f0b1e2c42c3e5bd63992958a19d4abca';
/** `full` as a manifest that names no main account: every read as before. */
const fullNoAccount = (() => {
  const { accountId: _a, ...cloudflare } = full.cloudflare;
  return { ...full, cloudflare } as Manifest;
})();

const DASH_URLS = {
  consoleWorker: 'https://console.example.test/.well-known/hana-build',
  consoleSpa: 'https://console.example.test/',
  consoleAuth: 'https://console-auth.example.test/.well-known/hana-build',
  files: 'https://files.example.test/.well-known/hana-build',
};

/** Every HTTP piece of `full` runs `id` unless `over` says otherwise. */
function fullServer(id: string, over: Partial<Record<keyof typeof DASH_URLS, Answer>> = {}) {
  const base = server(id);
  const seen: string[] = [];
  const defaults: Record<keyof typeof DASH_URLS, () => Response> = {
    consoleWorker: () => Response.json({ build: id }),
    consoleSpa: () => new Response(`<!doctype html><html><head><title>Hana ID console</title>${buildMeta(id)}\n  </head><body><div id="root"></div></body></html>`),
    consoleAuth: () => Response.json({ build: id }),
    files: () => Response.json({ build: id }),
  };
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    seen.push(url);
    const key = (Object.keys(DASH_URLS) as (keyof typeof DASH_URLS)[]).find((k) => DASH_URLS[k] === url);
    if (!key) return base.fetchFn(input, init);
    const a = over[key];
    if (a instanceof Error) throw a;
    if (a instanceof Response) return a;
    return (a ?? defaults[key])();
  }) as typeof fetch;
  return { fetchFn, seen };
}

const VID = '11111111-2222-4333-8444-555555555555';
const VID2 = '66666666-7777-4888-9999-aaaaaaaaaaaa';
/** What wrangler prints besides HANA_BUILD: never shown. */
const PRIVATE = ['owner@example.com', 'staff-only-value'];

/** A wrangler whose every Worker's deployed version carries `id` (null: no HANA_BUILD var), unless `over` says otherwise. */
function fakeWrangler(id: string | null, over: { status?: WranglerResult; view?: WranglerResult } = {}) {
  const calls: { app: string; argv: string[]; env: Record<string, string> }[] = [];
  const run: WranglerRun = (app, argv, env) => {
    calls.push({ app, argv, env });
    if (argv[0] === 'deployments') return over.status ?? { status: 0, stdout: JSON.stringify({ id: 'dep', author_email: PRIVATE[0], versions: [{ version_id: VID, percentage: 100 }] }), stderr: '' };
    const bindings = [
      { type: 'plain_text', name: 'STAFF_EMAILS', text: PRIVATE[1] },
      { type: 'secret_text', name: 'EMAIL_API_KEY' },
      ...(id === null ? [] : [{ type: 'plain_text', name: 'HANA_BUILD', text: id }]),
    ];
    return over.view ?? { status: 0, stdout: JSON.stringify({ id: VID, metadata: { author_email: PRIVATE[0] }, resources: { bindings } }), stderr: '' };
  };
  return { run, calls };
}

const runFull = async (argv: string[], fetchFn: typeof fetch, extra: Parameters<typeof deployCheck>[1] = {}) => {
  const lines: string[] = [];
  const code = await deployCheck(argv, { fetch: fetchFn, localBuild: () => head(), loadManifest: () => full, log: (l) => lines.push(l), wrangler: fakeWrangler(ID).run, env: {}, pageIntegrity: noIntegrityRead, vaultIntegrity: noIntegrityRead, ...extra });
  return { code, out: lines.join('\n') };
};

describe('checkTargets: the dashboard Workers and the watchdog (D406)', () => {
  it('reads each one the manifest has, where it serves its id; the admin and the watchdog through wrangler', () => {
    const t = checkTargets(full);
    expect(t.map((x) => [x.group, x.name, x.url, x.kind])).toEqual([
      ['api', 'api', URLS.api, 'json'],
      ['pages', 'vault worker', URLS.vaultWorker, 'json'],
      ['pages', 'vault bundle', URLS.vaultJs, 'vault-js'],
      ['pages', 'auth worker', URLS.authWorker, 'json'],
      ['pages', 'auth pages', URLS.authLogin, 'html-meta'],
      ['issuer', 'email issuer', URLS.issuer, 'json'],
      ['console', 'console worker', DASH_URLS.consoleWorker, 'json'],
      ['console', 'console spa', DASH_URLS.consoleSpa, 'html-meta'],
      ['console-auth', 'console-auth worker', DASH_URLS.consoleAuth, 'json'],
      ['files', 'files worker', DASH_URLS.files, 'json'],
      ['admin', 'admin worker', 'wrangler: hana-id-admin-x', 'wrangler'],
      ['watchdog', 'watchdog worker', `wrangler: ${WATCHDOG.workerName}`, 'wrangler'],
    ]);
    // The admin on the API's account, named by the manifest (2026-12-09); the watchdog on its own.
    expect(t.find((x) => x.group === 'admin')!.wrangler).toMatchObject({ worker: 'hana-id-admin-x', app: 'admin', accountId: ACCOUNT });
    expect(t.find((x) => x.group === 'watchdog')!.wrangler).toMatchObject({ worker: WATCHDOG.workerName, app: 'watchdog', accountId: WATCHDOG.accountId });
    // Nothing on the admin's origin is fetched: it is behind Cloudflare Access.
    expect(t.some((x) => x.url.startsWith('https://admin.example.test'))).toBe(false);
  });
});

describe('selectGroups, --only and --skip', () => {
  const all = checkTargets(full);

  it('by default reads every group the manifest has but the watchdog, and says how to check that', () => {
    const s = selectGroups(full, all, [], []);
    expect(s.groups).toEqual(['api', 'pages', 'issuer', 'console', 'console-auth', 'files', 'admin']);
    // D885: sandbox-dev's reviewed NEAR contracts are read only with --only near-reviewed.
    // Piece E: Sodax's programs (mainnet chain reads, every env) only with --only reviewed-programs.
    expect(s.notRead).toEqual(['watchdog', 'near-reviewed', 'reviewed-programs']);
    expect(s.notes.join('\n')).toMatch(new RegExp(`watchdog \\(${WATCHDOG.workerName}\\) is on its own Cloudflare account .*deploy-check sandbox-dev --only watchdog`, 'u'));
    expect(s.notes.join('\n')).toContain('deploy-check sandbox-dev --only near-reviewed');
    expect(s.notes.join('\n')).toContain('deploy-check sandbox-dev --only reviewed-programs');
  });

  it('--only reads just those (the watchdog too); --skip all but those', () => {
    expect(selectGroups(full, all, ['watchdog'], []).groups).toEqual(['watchdog']);
    const some = selectGroups(full, all, ['files', 'admin'], []);
    expect(some.groups).toEqual(['files', 'admin']);
    expect(some.notes).toEqual(['not read (--only): api, pages, issuer, console, console-auth, watchdog, near-reviewed, reviewed-programs']);
    const skipped = selectGroups(full, all, [], ['admin', 'watchdog', 'near-reviewed', 'reviewed-programs']);
    expect(skipped.groups).toEqual(['api', 'pages', 'issuer', 'console', 'console-auth', 'files']);
    expect(skipped.notes).toEqual(['not read (--skip): admin, watchdog, near-reviewed, reviewed-programs']);
  });

  it('refuses both flags, an --only group the manifest lacks, skipping everything, and an unknown name', () => {
    expect(() => selectGroups(full, all, ['api'], ['files'])).toThrow(CliError);
    expect(() => selectGroups(withIssuer, checkTargets(withIssuer), ['admin'], [])).toThrow(/envs\/sandbox-dev\.json has no admin/u);
    expect(() => selectGroups(full, all, [], [...GROUPS])).toThrow(/Nothing to check/u);
    expect(parseGroups(['console,files', 'files', ' admin'], 'only')).toEqual(['console', 'files', 'admin']);
    expect(() => parseGroups(['consoles'], 'only')).toThrow(/unknown group "consoles"/u);
  });
});

describe('observe: the console, console-auth and files Workers, the console SPA', () => {
  const t = (url: string) => checkTargets(full).find((x) => x.url === url)!;

  it('reads `build` from each Worker’s build path and the SPA’s meta', async () => {
    const { fetchFn } = fullServer(`${ID}-dirty`);
    for (const url of Object.values(DASH_URLS)) {
      const o = await observe(t(url), fetchFn);
      expect(o.problem, url).toBeNull();
      expect(o.build?.id, url).toBe(`${ID}-dirty`);
    }
  });

  it('names a stale or unstamped SPA, and an unstamped or pre-D406 Worker', async () => {
    const cases: [keyof typeof DASH_URLS, Answer, RegExp][] = [
      ['consoleSpa', new Response('<!doctype html><head><title>Hana ID console</title></head>'), /no build id in the page/u],
      ['consoleWorker', Response.json({ build: null }), /not stamped/u],
      ['consoleAuth', new Response('Not found', { status: 404 }), /^HTTP 404$/u],
      ['files', Response.json({}), /deployed before D384 \(D406 for the console, console-auth and files Workers\)/u],
    ];
    for (const [k, answer, want] of cases) {
      const o = await observe(t(DASH_URLS[k]), fullServer(ID, { [k]: answer }).fetchFn);
      expect(o.build, k).toBeNull();
      expect(o.problem, k).toMatch(want);
    }
  });
});

describe('observeWrangler: the admin’s and the watchdog’s deployed version', () => {
  const admin = checkTargets(full).find((x) => x.group === 'admin')!;
  const watchdog = checkTargets(full).find((x) => x.group === 'watchdog')!;

  it('reads HANA_BUILD from the one version deployed, with read-only commands, outside any wrangler config', () => {
    expect(deploymentStatusArgv('w')).toEqual(['deployments', 'status', '--name', 'w', '--json']);
    expect(versionViewArgv(VID, 'w')).toEqual(['versions', 'view', VID, '--name', 'w', '--json']);
    const { run, calls } = fakeWrangler(`${ID}-dirty`);
    const o = observeWrangler(admin, run);
    expect(o).toEqual({ name: 'admin worker', url: 'wrangler: hana-id-admin-x', build: { id: `${ID}-dirty`, commit: ID, dirty: true }, problem: null });
    expect(calls).toEqual([
      { app: 'admin', argv: deploymentStatusArgv('hana-id-admin-x'), env: { CLOUDFLARE_ACCOUNT_ID: ACCOUNT } },
      { app: 'admin', argv: versionViewArgv(VID, 'hana-id-admin-x'), env: { CLOUDFLARE_ACCOUNT_ID: ACCOUNT } },
    ]);
    for (const c of calls) expect(c.argv.join(' ')).not.toMatch(/deploy\b(?!ments)|rollback|secret|delete|put/u);
  });

  it('asks the watchdog’s own account for the watchdog', () => {
    const { run, calls } = fakeWrangler(ID);
    expect(observeWrangler(watchdog, run).build?.id).toBe(ID);
    expect(calls).toEqual([
      { app: 'watchdog', argv: deploymentStatusArgv(WATCHDOG.workerName), env: { CLOUDFLARE_ACCOUNT_ID: WATCHDOG.accountId } },
      { app: 'watchdog', argv: versionViewArgv(VID, WATCHDOG.workerName), env: { CLOUDFLARE_ACCOUNT_ID: WATCHDOG.accountId } },
    ]);
    const unset = { ...watchdog, wrangler: { ...watchdog.wrangler!, accountId: 'UNSET' } };
    const none = fakeWrangler(ID);
    expect(observeWrangler(unset, none.run).problem).toMatch(/accountId is UNSET/u);
    expect(none.calls).toEqual([]);
  });

  it('names an unstamped, secret or malformed var, a gradual deployment, a failed or unrecognised run, never printing what else wrangler said', () => {
    const json = (v: unknown): WranglerResult => ({ status: 0, stdout: JSON.stringify(v), stderr: '' });
    const cases: [ReturnType<typeof fakeWrangler>, RegExp][] = [
      [fakeWrangler(null), /^not stamped: .*or before D406$/u],
      [fakeWrangler(ID, { view: json({ resources: { bindings: [{ type: 'secret_text', name: 'HANA_BUILD' }] } }) }), /not a plain-text var/u],
      [fakeWrangler('latest\u001b[31m'), /^malformed build id$/u],
      [fakeWrangler(ID, { status: json({ versions: [{ version_id: VID, percentage: 90 }, { version_id: VID2, percentage: 10 }] }) }), /gradual deployment is in progress \(90% \/ 10%\)/u],
      [fakeWrangler(ID, { status: json({ versions: [{ version_id: VID, percentage: 50 }] }) }), /gradual deployment/u],
      [fakeWrangler(ID, { status: json({ versions: [{ version_id: '--config=evil', percentage: 100 }] }) }), /deployments status printed something unexpected/u],
      [fakeWrangler(ID, { status: { status: 0, stdout: 'Not JSON', stderr: '' } }), /deployments status printed something unexpected/u],
      [fakeWrangler(ID, { view: { status: 0, stdout: '{"oops":', stderr: '' } }), /versions view printed something unexpected/u],
      [fakeWrangler(ID, { status: { status: 1, stdout: `{"author_email":"${PRIVATE[0]}"}`, stderr: '\u001b[31m✘ [ERROR]\u001b[0m Not logged in.\n\n' } }), /deployments status failed \(exit 1\): logged in to the API's Cloudflare account\?:\n {4}✘ \[ERROR\] Not logged in\.$/u],
      [fakeWrangler(ID, { view: { status: 2, stdout: '', stderr: 'Authentication error [code: 10000]' } }), /versions view failed \(exit 2\)/u],
    ];
    for (const [w, want] of cases) {
      const o = observeWrangler(admin, w.run);
      expect(o.build, String(want)).toBeNull();
      expect(o.problem, String(want)).toMatch(want);
      for (const p of PRIVATE) expect(o.problem).not.toContain(p);
      expect(o.problem).not.toContain('\u001b');
    }
    // A version id that isn't one is never passed to wrangler.
    const odd = fakeWrangler(ID, { status: json({ versions: [{ version_id: '--config=evil', percentage: 100 }] }) });
    observeWrangler(admin, odd.run);
    expect(odd.calls).toHaveLength(1);
  });

  it('parses only what it uses', () => {
    expect(deployedVersions({ versions: [{ version_id: VID, percentage: 100 }] })).toEqual([{ id: VID, percentage: 100 }]);
    for (const v of [null, {}, { versions: [] }, { versions: [{ version_id: VID }] }]) expect(deployedVersions(v)).toBeNull();
    expect(versionBuild({ resources: { bindings: [{ type: 'plain_text', name: 'HANA_BUILD', text: ID }] } }).build?.id).toBe(ID);
    expect(versionBuild({ resources: {} }).problem).toMatch(/unexpected/u);
  });
});

describe('deployCheck with the dashboard Workers', () => {
  it('exit 0 when every piece runs HEAD; the watchdog is not read, and the run says so', async () => {
    const { fetchFn, seen } = fullServer(ID);
    const w = fakeWrangler(ID);
    const { code, out } = await runFull(['sandbox-dev'], fetchFn, { wrangler: w.run });
    expect(code).toBe(0);
    for (const url of Object.values(DASH_URLS)) expect(seen).toContain(url);
    expect(seen.some((u) => u.includes('admin.example.test'))).toBe(false);
    expect(w.calls.map((c) => c.app)).toEqual(['admin', 'admin']);
    for (const name of ['console worker', 'console spa', 'console-auth worker', 'files worker', 'admin worker']) expect(out).toMatch(new RegExp(`${name}\\s+${ID}`, 'u'));
    expect(out).not.toMatch(/watchdog worker\s/u);
    expect(out).toMatch(/note: the watchdog .* --only watchdog/u);
    expect(out).toContain(`OK: every piece of sandbox-dev runs ${ID} (this checkout); not read: watchdog`);
    for (const p of PRIVATE) expect(out).not.toContain(p);
  });

  it('exit 1 on a stale console SPA, an unstamped files Worker or an admin on another commit', async () => {
    for (const [over, wranglerId, want] of [
      [{ consoleSpa: new Response(`<head>${buildMeta(OLD)}</head>`) }, ID, `console spa runs ${OLD}`],
      [{ files: Response.json({ build: null }) }, ID, 'files worker: not stamped'],
      [{}, OLD, `admin worker runs ${OLD}`],
    ] as const) {
      const { code, out } = await runFull(['sandbox-dev'], fullServer(ID, over).fetchFn, { wrangler: fakeWrangler(wranglerId).run });
      expect(code, want).toBe(1);
      expect(out).toContain(`FAIL: ${want}`);
    }
  });

  it('--only watchdog reads only the watchdog, on its account, and fetches nothing', async () => {
    const { fetchFn, seen } = fullServer(ID);
    const w = fakeWrangler(ID);
    const { code, out } = await runFull(['sandbox-dev', '--only', 'watchdog'], fetchFn, { wrangler: w.run });
    expect(code).toBe(0);
    expect(seen).toEqual([]);
    expect(w.calls.every((c) => c.app === 'watchdog' && c.env.CLOUDFLARE_ACCOUNT_ID === WATCHDOG.accountId)).toBe(true);
    expect(out).toMatch(new RegExp(`watchdog worker\\s+${ID}\\s+wrangler: ${WATCHDOG.workerName}`, 'u'));
    expect(out).toContain('note: not read (--only): api, pages, issuer, console, console-auth, files, admin');
  });

  it('--skip leaves groups out; --only/--skip of an unknown group is refused', async () => {
    const { fetchFn, seen } = fullServer(ID);
    const w = fakeWrangler(ID);
    expect((await runFull(['sandbox-dev', '--skip', 'admin,console'], fetchFn, { wrangler: w.run })).code).toBe(0);
    expect(w.calls).toEqual([]);
    expect(seen).not.toContain(DASH_URLS.consoleWorker);
    expect(seen).toContain(DASH_URLS.files);
    await expect(runFull(['sandbox-dev', '--only', 'dashboard'], fetchFn)).rejects.toThrow(/unknown group/u);
    await expect(runFull(['sandbox-dev', '--only', 'api', '--skip', 'files'], fetchFn)).rejects.toThrow(/not both/u);
  });

  it('--d1 adds the console’s D1 by default and the watchdog’s with --only watchdog', async () => {
    expect(d1Targets(full).map((x) => [x.name, x.db, x.dir.split('/').slice(-2).join('/')])).toEqual([
      ['api D1', full.cloudflare.d1Name, 'apps/api'],
      ['issuer D1', full.emailIssuer!.cloudflare.d1Name, 'apps/email-issuer'],
      ['console D1', 'hana-id-console-x', 'apps/console'],
    ]);
    expect(d1Targets(full, ['watchdog']).map((x) => [x.name, x.db, x.dir.split('/').slice(-2).join('/')])).toEqual([['watchdog D1', WATCHDOG.d1Name, 'apps/watchdog']]);
    const dirs: string[] = [];
    const pnpm = (dir: string) => {
      dirs.push(dir.split('/').slice(-2).join('/'));
      return { status: 0, output: '✅ No migrations to apply!' };
    };
    expect((await runFull(['sandbox-dev', '--d1'], fullServer(ID).fetchFn, { pnpm, hasWranglerConfig: () => true })).code).toBe(0);
    expect(dirs).toEqual(['apps/api', 'apps/email-issuer', 'apps/console']);
    dirs.length = 0;
    expect((await runFull(['sandbox-dev', '--only', 'watchdog', '--d1'], fullServer(ID).fetchFn, { pnpm, hasWranglerConfig: () => true })).code).toBe(0);
    expect(dirs).toEqual(['apps/watchdog']);
    const missing = await runFull(['sandbox-dev', '--only', 'console', '--d1'], fullServer(ID).fetchFn, { pnpm, hasWranglerConfig: () => false });
    expect(missing.out).toMatch(/console D1: no wrangler config in apps\/console; generate it for sandbox-dev first: corepack pnpm --filter @hana-id\/console gen sandbox-dev --d1-id <its id>/u);
  });
});

describe('usage capture and Hana’s own org (Hana Home’s billing, D596, D597)', () => {
  const HANA_ORG = 'org_2Yh8sJq4LmHana';
  const production = { ...full, network: 'mainnet' } as unknown as Manifest;
  /** D903: who runs each NEAR provider, as a production manifest must say; D904: and each host the CKD key was read from (synthetic names). */
  const CKD_OPERATORS = { 'test.rpc.fastnear.com': 'FastNear', 'rpc.testnet.near.org': 'Lava', 'near-testnet.drpc.org': 'dRPC' };
  // apiRpcFallbacks[0] is rpcFallback's host (near-testnet.drpc.org since D977): one host, one operator (D904 after PR
  // 133's review); then ZAN and Intear (D1082).
  const OPERATORS = { rpcOperator: 'FastNear', rpcFallbackOperator: 'dRPC', rpcFallbackSpareOperators: ['ZAN'], apiRpcFallbackOperators: ['dRPC', 'ZAN', 'Intear'], ckdSourceOperators: CKD_OPERATORS };
  const api = (usageCapture?: boolean) => fullServer(ID).fetchFn && ((async (input: string | URL | Request, init?: RequestInit) => (String(input) === URLS.api ? Response.json({ ok: true, build: ID, ...(usageCapture === undefined ? {} : { usageCapture }) }) : fullServer(ID).fetchFn(input, init))) as typeof fetch);

  it('reads usageCapture from the API’s health answer; anything else is "doesn’t say"', async () => {
    expect(await readUsageCapture(full, api(true))).toBe(true);
    expect(await readUsageCapture(full, api(false))).toBe(false);
    expect(await readUsageCapture(full, api())).toBeNull();
    expect(await readUsageCapture(full, (async () => new Response('down', { status: 503 })) as typeof fetch)).toBeNull();
    expect(await readUsageCapture(full, (async () => { throw new Error('network'); }) as typeof fetch)).toBeNull();
  });

  it('on a production network capture off, or an API that doesn’t say, fails; on testnet it is a note', async () => {
    expect(isProductionNetwork(full)).toBe(false);
    expect(isProductionNetwork(production)).toBe(true);
    expect(judgeUsageCapture(production, true)).toEqual({});
    expect(judgeUsageCapture(production, false).failure).toMatch(/usage capture is off .* production network/u);
    expect(judgeUsageCapture(production, null).failure).toMatch(/does not say whether usage capture is on/u);
    expect(judgeUsageCapture(full, false)).toEqual({ note: expect.stringMatching(/usage capture is off in the API/u) });
    expect(judgeUsageCapture(full, null)).toEqual({});

    const off = await runFull(['sandbox-dev'], api(false));
    expect(off.code).toBe(0);
    expect(off.out).toMatch(/note: usage capture is off in the API/u);
    const prodOff = await runFull(['prod'], api(false), { loadManifest: () => ({ ...production, ...OPERATORS, hanaOrgId: HANA_ORG }) as Manifest });
    expect(prodOff.code).toBe(1);
    expect(prodOff.out).toMatch(/FAIL: api: usage capture is off/u);
    const prodOn = await runFull(['prod'], api(true), { loadManifest: () => ({ ...production, ...OPERATORS, hanaOrgId: HANA_ORG }) as Manifest });
    expect(prodOn.code).toBe(0);
    // A production env must name Hana's own org.
    const noOrg = await runFull(['prod'], api(true), { loadManifest: () => ({ ...production, ...OPERATORS }) as Manifest });
    expect(noOrg.code).toBe(1);
    expect(noOrg.out).toMatch(/FAIL: manifest: no hanaOrgId on a production network/u);
  });

  it('D903: a production env names two different operators for its NEAR providers; testnet needs none', async () => {
    const prod = (extra: Record<string, unknown>) => ({ ...production, hanaOrgId: HANA_ORG, ...extra }) as unknown as Manifest;
    const none = await runFull(['prod'], api(true), { loadManifest: () => prod({}) });
    expect(none.code).toBe(1);
    expect(none.out).toMatch(/FAIL: manifest: rpcOperator: rpcOperator is required on a production network \(mainnet\)/u);
    expect(none.out).toMatch(/FAIL: manifest: rpcFallbackOperator: rpcFallbackOperator is required/u);
    const same = await runFull(['prod'], api(true), { loadManifest: () => prod({ ...OPERATORS, rpcFallbackOperator: 'fast near' }) });
    expect(same.code).toBe(1);
    expect(same.out).toMatch(/FAIL: manifest: rpcFallbackOperator: rpc and rpcFallback must be run by different operators on a production network \(mainnet\) \(both are FastNear\)/u);
    // A spare (rpcFallbackSpares) stands in for rpcFallback: unnamed, or rpc's operator, fails the same way.
    const spareNone = await runFull(['prod'], api(true), { loadManifest: () => prod({ ...OPERATORS, rpcFallbackSpareOperators: undefined }) });
    expect(spareNone.out).toMatch(/FAIL: manifest: rpcFallbackSpareOperators: rpcFallbackSpareOperators is required on a production network/u);
    const spareSame = await runFull(['prod'], api(true), { loadManifest: () => prod({ ...OPERATORS, rpcFallbackSpareOperators: ['Fast-Near'] }) });
    expect(spareSame.code).toBe(1);
    expect(spareSame.out).toMatch(/FAIL: manifest: rpcFallbackSpareOperators\.0: rpc and rpcFallbackSpares\[0\] must be run by different operators/u);
    // Read whatever the groups: it is the manifest's.
    const onlyApi = await runFull(['prod', '--only', 'api'], api(true), { loadManifest: () => prod({ ...OPERATORS, rpcFallbackOperator: 'FastNear' }) });
    expect(onlyApi.out).toMatch(/must be run by different operators/u);
    expect((await runFull(['prod'], api(true), { loadManifest: () => prod(OPERATORS) })).code).toBe(0);
    // sandbox-dev (testnet, FastNear behind both, no operators named) is fine.
    const testnet = await runFull(['sandbox-dev'], api(true));
    expect(testnet.code).toBe(0);
    expect(testnet.out).not.toMatch(/operator/u);
  });

  it('D904: a production env names who runs each host its CKD key was read from, three different operators; testnet needs none', async () => {
    const prod = (extra: Record<string, unknown>) => ({ ...production, hanaOrgId: HANA_ORG, ...OPERATORS, ...extra }) as unknown as Manifest;
    expect(full.ckdNetworkKeySource?.rpcs).toEqual(Object.keys(CKD_OPERATORS));
    const none = await runFull(['prod'], api(true), { loadManifest: () => prod({ ckdSourceOperators: undefined }) });
    expect(none.code).toBe(1);
    expect(none.out).toMatch(/FAIL: manifest: ckdSourceOperators: ckdSourceOperators must name who runs every ckdNetworkKeySource host on a production network \(mainnet\); none for test\.rpc\.fastnear\.com, rpc\.testnet\.near\.org, near-testnet\.drpc\.org/u);
    // sandbox-dev's real operators: FastNear runs two of its three hosts (test.rpc.fastnear.com, rpc.testnet.near.org).
    const two = await runFull(['prod'], api(true), { loadManifest: () => prod({ ckdSourceOperators: { ...CKD_OPERATORS, 'rpc.testnet.near.org': 'Fast Near' } }) });
    expect(two.code).toBe(1);
    expect(two.out).toMatch(/FAIL: manifest: ckdSourceOperators: the pinned CKD key's sources must be run by at least 3 different operators on a production network \(mainnet\), got 2 \(FastNear, dRPC\)/u);
    expect(two.out).not.toMatch(/one host has one operator/u);
    // Read whatever the groups: it is the manifest's.
    const onlyApi = await runFull(['prod', '--only', 'api'], api(true), { loadManifest: () => prod({ ckdSourceOperators: { ...CKD_OPERATORS, 'rpc.testnet.near.org': 'dRPC' } }) });
    expect(onlyApi.out).toMatch(/at least 3 different operators/u);
    // One host, one operator, on every network (D904 after PR 133's review): the review's case.
    const conflict = await runFull(['prod'], api(true), { loadManifest: () => prod({ apiRpcFallbackOperators: ['FastNear', 'ZAN', 'Intear'], ckdSourceOperators: { ...CKD_OPERATORS, 'near-testnet.drpc.org': 'Pagoda' } }) });
    expect(conflict.code).toBe(1);
    expect(conflict.out).toMatch(/FAIL: manifest: apiRpcFallbackOperators\.0: near-testnet\.drpc\.org is run by dRPC in rpcFallbackOperator but by FastNear in apiRpcFallbackOperators\.0/u);
    expect(conflict.out).toMatch(/FAIL: manifest: ckdSourceOperators\.near-testnet\.drpc\.org: near-testnet\.drpc\.org is run by dRPC in rpcFallbackOperator but by Pagoda/u);
    const testnetConflict = await runFull(['sandbox-dev'], api(true), { loadManifest: () => ({ ...full, rpcFallbackOperator: 'Lava', apiRpcFallbackOperators: ['FastNear', 'ZAN', 'Intear'] }) as Manifest });
    expect(testnetConflict.code).toBe(1);
    expect(testnetConflict.out).toMatch(/one host has one operator/u);
    // A pinned key with no recorded source.
    const unrecorded = await runFull(['prod'], api(true), { loadManifest: () => prod({ ckdNetworkKeySource: undefined }) });
    expect(unrecorded.out).toMatch(/FAIL: manifest: ckdNetworkKeySource: ckdNetworkKeySource is required with a pinned ckdNetworkKey/u);
    expect((await runFull(['prod'], api(true), { loadManifest: () => prod({}) })).code).toBe(0);
    // sandbox-dev (testnet, two operators behind three hosts, none named) is fine.
    const testnet = await runFull(['sandbox-dev'], api(true));
    expect(testnet.code).toBe(0);
    expect(testnet.out).not.toMatch(/ckdSourceOperators|operators/u);
  });

  it('--d1 checks that hanaOrgId is an org that exists and is internal, reading only its kind from the console’s D1', async () => {
    const named = { ...full, hanaOrgId: HANA_ORG } as Manifest;
    expect(orgKindArgv('hana-id-console-x', HANA_ORG)).toEqual(['exec', 'wrangler', 'd1', 'execute', 'hana-id-console-x', '--remote', '--json', '--command', `SELECT kind FROM orgs WHERE id = '${HANA_ORG}'`]);
    expect(orgKindOf(JSON.stringify([{ results: [{ kind: 'internal' }], success: true }]))).toBe('internal');
    expect(orgKindOf(`some banner\n${JSON.stringify([{ results: [{ kind: 'partner' }] }])}`)).toBe('partner');
    expect(orgKindOf(JSON.stringify([{ results: [] }]))).toBeNull();
    expect(orgKindOf('✘ [ERROR] not logged in')).toBeUndefined();
    expect(orgKindOf(JSON.stringify([{ results: [{ kind: 5 }] }]))).toBeUndefined();

    const withKind = (answer: { status: number; output: string }) => {
      const asked: string[][] = [];
      const pnpm = (_dir: string, argv: string[]) => {
        if (argv.includes('execute')) {
          asked.push(argv);
          return answer;
        }
        return { status: 0, output: '✅ No migrations to apply!' };
      };
      return { asked, run: () => runFull(['sandbox-dev', '--d1'], api(true), { loadManifest: () => named, pnpm, hasWranglerConfig: () => true }) };
    };
    const ok = withKind({ status: 0, output: JSON.stringify([{ results: [{ kind: 'internal' }] }]) });
    const good = await ok.run();
    expect(good.code).toBe(0);
    expect(good.out).toContain(`${HANA_ORG} exists and is internal`);
    expect(ok.asked).toEqual([orgKindArgv('hana-id-console-x', HANA_ORG)]);
    for (const [answer, want] of [
      [{ status: 0, output: JSON.stringify([{ results: [{ kind: 'partner' }] }]) }, /FAIL: hanaOrgId: org .* is of kind partner, not internal/u],
      [{ status: 0, output: JSON.stringify([{ results: [] }]) }, /FAIL: hanaOrgId: no org /u],
      [{ status: 1, output: 'not logged in' }, /FAIL: hanaOrgId: could not read org /u],
      [{ status: 0, output: 'garbage' }, /FAIL: hanaOrgId: could not read org /u],
    ] as const) {
      const r = await withKind(answer).run();
      expect(r.code).toBe(1);
      expect(r.out).toMatch(want);
    }
    // Without --d1 nothing is read from D1; an env that names no org asks nothing.
    const none = withKind({ status: 0, output: '[]' });
    expect((await runFull(['sandbox-dev', '--d1'], api(true), { pnpm: (_d, argv) => (argv.includes('execute') ? (none.asked.push(argv), { status: 1, output: '' }) : { status: 0, output: '✅ No migrations to apply!' }), hasWranglerConfig: () => true })).code).toBe(0);
    expect(none.asked).toEqual([]);
  });
});

// ---- D849: the `evm` group, only for a manifest with evm.sponsor ----

describe('deployCheck and EVM sponsorship', () => {
  // This file's runs, word for word, as they printed before the `evm` group existed (captured from the code of `next`
  // @ d14607a6): an env without evm.sponsor prints exactly the same and sends no JSON-RPC.
  const BEFORE_BARE = `sandbox-dev: this checkout is ${ID} (HEAD ${HEAD})\n  api           ${ID}        https://api.example.test/v1/health\n  vault worker  ${ID}        https://vault.example.test/.well-known/hana-build\n  vault bundle  ${ID}        https://vault.example.test/vault.js\n  auth worker   ${ID}        https://auth.example.test/.well-known/hana-build\n  auth pages    ${ID}        https://auth.example.test/login\n  email issuer  ${ID}        https://issuer.example.test/v1/email/health\nnote: the watchdog (hana-id-watchdog-sandbox-dev) is on its own Cloudflare account (D86) and not read by default: check it with \`deploy-check sandbox-dev --only watchdog\`, logged in to that account\nnote: sandbox-dev's reviewed NEAR contracts (D885) are not read by default: check them with \`deploy-check sandbox-dev --only near-reviewed\` (or \`check-reviewed-near sandbox-dev\`)\nnote: Sodax's programs (mainnet) are not read by default: check them with \`deploy-check sandbox-dev --only reviewed-programs\` (or \`check-reviewed-programs sandbox-dev\`)\nOK: every piece of sandbox-dev runs ${ID} (this checkout); not read: watchdog, near-reviewed, reviewed-programs`;
  const BEFORE_FULL = `sandbox-dev: this checkout is ${ID} (HEAD ${HEAD})\n  api                  ${ID}        https://api.example.test/v1/health\n  vault worker         ${ID}        https://vault.example.test/.well-known/hana-build\n  vault bundle         ${ID}        https://vault.example.test/vault.js\n  auth worker          ${ID}        https://auth.example.test/.well-known/hana-build\n  auth pages           ${ID}        https://auth.example.test/login\n  email issuer         ${ID}        https://issuer.example.test/v1/email/health\n  console worker       ${ID}        https://console.example.test/.well-known/hana-build\n  console spa          ${ID}        https://console.example.test/\n  console-auth worker  ${ID}        https://console-auth.example.test/.well-known/hana-build\n  files worker         ${ID}        https://files.example.test/.well-known/hana-build\n  admin worker         ${ID}        wrangler: hana-id-admin-x\nnote: the watchdog (hana-id-watchdog-sandbox-dev) is on its own Cloudflare account (D86) and not read by default: check it with \`deploy-check sandbox-dev --only watchdog\`, logged in to that account\nnote: sandbox-dev's reviewed NEAR contracts (D885) are not read by default: check them with \`deploy-check sandbox-dev --only near-reviewed\` (or \`check-reviewed-near sandbox-dev\`)\nnote: Sodax's programs (mainnet) are not read by default: check them with \`deploy-check sandbox-dev --only reviewed-programs\` (or \`check-reviewed-programs sandbox-dev\`)\nOK: every piece of sandbox-dev runs ${ID} (this checkout); not read: watchdog, near-reviewed, reviewed-programs`;

  it('an env without evm.sponsor: the output is unchanged and no RPC is asked', async () => {
    const bare = server(ID);
    const a = await run(['sandbox-dev'], bare.fetchFn);
    expect(a).toEqual({ code: 0, out: BEFORE_BARE });
    expect(bare.seen.some((s) => s.init.method === 'POST')).toBe(false);
    const w = fakeWrangler(ID);
    const b = await runFull(['sandbox-dev'], fullServer(ID).fetchFn, { wrangler: w.run });
    expect(b).toEqual({ code: 0, out: BEFORE_FULL });
    await expect(run(['sandbox-dev', '--only', 'evm'], bare.fetchFn)).rejects.toThrow(/has no evm: nothing of it is deployed to check/u);
  });

  const delegate = loadDelegateArtifact('HanaDelegateExecutor');
  const RPC = 'https://rpc.example.test/';
  const sponsor = { ...sponsorFixture(), chains: { '84532': { ...sponsorFixture().chains['84532']!, rpc: RPC, rpcFallback: undefined, delegate: delegate.address } } };
  const withEvm = { ...withIssuer, evm: { sponsor } } as Manifest;
  const pinned = { 84532: { address: delegate.address, runtimeCodeHash: delegate.runtimeCodeHash, placeholder: false } };
  /** server(ID) plus a JSON-RPC stub at RPC: chain 84532, the code at each address, every balance 1 ETH. */
  const withRpc = (code: Record<string, string>) => {
    const s = server(ID);
    const rpcCalls: string[] = [];
    const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input) !== RPC) return s.fetchFn(input, init);
      const { id, method, params } = JSON.parse(String(init?.body)) as { id: number; method: string; params: string[] };
      rpcCalls.push(method);
      const result = method === 'eth_chainId' ? '0x14a34' : method === 'eth_getBalance' ? '0xde0b6b3a7640000' : (code[params[0]!.toLowerCase()] ?? '0x');
      return Response.json({ jsonrpc: '2.0', id, result });
    }) as typeof fetch;
    return { fetchFn, rpcCalls };
  };

  /** The API Worker's secret names as `wrangler secret list --format json` prints them (names only; no value exists there). */
  const secretList = (names: string[], status = 0, output?: string) => {
    const calls: { dir: string; argv: string[] }[] = [];
    const pnpm = (dir: string, argv: string[]) => {
      calls.push({ dir, argv });
      return { status, output: output ?? JSON.stringify(names.map((name) => ({ name, type: 'secret_text' })), null, '  ') };
    };
    return { pnpm, calls, hasWranglerConfig: () => true };
  };
  const withSecret = () => secretList(['EVM_RELAY_KEYS', 'EVM_SPONSOR_RPC_84532', 'VAULT_KEK']);

  it('reads the evm group by default when the manifest has the block, and --skip evm leaves it out', async () => {
    // Code whose hash isn't the artifact's: the check fails and says so.
    const { fetchFn, rpcCalls } = withRpc({ [delegate.address.toLowerCase()]: '0x00' });
    const r = await run(['sandbox-dev'], fetchFn, { loadManifest: () => withEvm, pinnedDelegates: pinned, ...withSecret() });
    expect(r.code).toBe(1);
    expect(r.out).toContain('evm 84532  RPC https://rpc.example.test answers chain 84532');
    expect(r.out).toMatch(/FAIL: evm 84532: MISMATCH: the delegate 0x\w+ has runtime code hash/u);
    expect(r.out).toMatch(/FAIL: evm 84532: app_SponsorFixture1's target 0x\w+ \(Journear demo check-in\) has no code/u);
    expect(rpcCalls[0]).toBe('eth_chainId');
    const skipped = withRpc({});
    const listed = secretList([]);
    const s = await run(['sandbox-dev', '--skip', 'evm'], skipped.fetchFn, { loadManifest: () => withEvm, pinnedDelegates: pinned, pnpm: listed.pnpm, hasWranglerConfig: listed.hasWranglerConfig });
    expect(listed.calls).toEqual([]);
    expect(s.code).toBe(0);
    expect(skipped.rpcCalls).toEqual([]);
    expect(s.out).toContain('not read (--skip): evm');
    expect(s.out).toContain(`OK: every piece of sandbox-dev runs ${ID} (this checkout); not read: watchdog, evm`);
  });

  it("an RPC on the wrong chain, or no answer, is a failure that names the RPC's host only", async () => {
    const keyed = { ...withEvm, evm: { sponsor: { ...sponsor, chains: { '84532': { ...sponsor.chains['84532'], rpc: 'https://rpc.example.test/v2/secret-part' } } } } } as Manifest;
    const r = await run(['sandbox-dev', '--only', 'evm'], server(ID).fetchFn, { loadManifest: () => keyed, pinnedDelegates: pinned, ...withSecret() });
    expect(r.code).toBe(1);
    expect(r.out).toContain('FAIL: evm 84532: RPC https://rpc.example.test/… answered HTTP 404 to eth_chainId');
    expect(r.out).not.toContain('secret-part');
  });

  // D851 as amended: a deployed env's relayer reads the chain only through its keyed endpoint, so deploy-check fails
  // without the secret. It asks wrangler for the API Worker's secret NAMES (Cloudflare never returns a value).
  it('fails when the API Worker lacks EVM_SPONSOR_RPC_<chainId>, naming what to upload and the checklist step', async () => {
    const good = withRpc({ [delegate.address.toLowerCase()]: '0x00' });
    const present = withSecret();
    const ok = await run(['sandbox-dev', '--only', 'evm'], good.fetchFn, { loadManifest: () => withEvm, pinnedDelegates: pinned, ...present });
    expect(present.calls).toEqual([{ dir: expect.stringMatching(/apps\/api$/u) as unknown as string, argv: ['exec', 'wrangler', 'secret', 'list', '--name', withEvm.cloudflare.workerName, '--format', 'json'] }]);
    expect(ok.out).toContain(`evm 84532  secret EVM_SPONSOR_RPC_84532 is set on ${withEvm.cloudflare.workerName} (its name only: the value is never read)`);
    expect(ok.out).not.toMatch(/FAIL: evm 84532: the API Worker has no secret/u);

    const missing = await run(['sandbox-dev', '--only', 'evm'], good.fetchFn, { loadManifest: () => withEvm, pinnedDelegates: pinned, ...secretList(['EVM_RELAY_KEYS']) });
    expect(missing.code).toBe(1);
    expect(missing.out).toContain(
      `FAIL: evm 84532: the API Worker ${withEvm.cloudflare.workerName} has no secret EVM_SPONSOR_RPC_84532, the relayer's trusted read endpoint (required outside local* envs; without it sponsorship stays off): upload it with \`corepack pnpm --dir apps/api exec wrangler secret put EVM_SPONSOR_RPC_84532\` (docs/go-live-after-freeze.md step 4.12)`,
    );

    const noConfig = await run(['sandbox-dev', '--only', 'evm'], good.fetchFn, { loadManifest: () => withEvm, pinnedDelegates: pinned, pnpm: present.pnpm, hasWranglerConfig: () => false });
    expect(noConfig.out).toContain(`FAIL: evm: no wrangler config in apps/api to list the API Worker's secret names with; run \`corepack pnpm --filter @hana-id/api gen sandbox-dev\` first`);
    for (const [status, output] of [[1, 'Authentication error'], [0, 'not json at all']] as const) {
      const r = await run(['sandbox-dev', '--only', 'evm'], good.fetchFn, { loadManifest: () => withEvm, pinnedDelegates: pinned, ...secretList([], status, output) });
      expect(r.code).toBe(1);
      expect(r.out).toContain(`FAIL: evm: could not list the API Worker's secret names (${withEvm.cloudflare.workerName})`);
    }
  });

  it('an env without evm.sponsor lists no secrets', async () => {
    const listed = secretList([]);
    expect((await run(['sandbox-dev', '--d1'], server(ID).fetchFn, { pnpm: (d, a) => (a.includes('secret') ? listed.pnpm(d, a) : { status: 0, output: 'No migrations to apply!' }), hasWranglerConfig: () => true })).code).toBe(0);
    expect(listed.calls).toEqual([]);
  });
});

// After PR 151's review (L11, D924): `--usage-binding` holds the API config's USAGE_DB to the manifest's writer config.
// Against fixtures only: `wrangler hyperdrive get` has not been run against Cloudflare by these tests.
describe('deploy-check --usage-binding (D924)', () => {
  const m = loadEnv('sandbox-dev');
  const WRITER = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  const config = (o: { name?: string; id?: string | null } = {}) =>
    `// Generated by apps/api/scripts/gen-wrangler.ts from envs/sandbox-dev.json: edit the manifest, not this file.\n${JSON.stringify({ name: o.name ?? m.cloudflare.workerName, ...(o.id === null ? {} : { hyperdrive: [{ binding: 'USAGE_DB', id: o.id ?? WRITER, localConnectionString: 'postgres://x@x.invalid/x' }] }) })}`;
  const got = (name: string) => () => ({ status: 0, output: `⛅️ wrangler 4\n${JSON.stringify({ id: WRITER, name, origin: { host: 'h.example', port: 5432, database: 'd', user: 'u' }, caching: { disabled: true } }, null, 2)}\n` });
  it('the writer config passes; the admin config, another name, no binding, an unreadable answer, another Worker fail', () => {
    expect(hyperdriveGetArgv(WRITER)).toEqual(['exec', 'wrangler', 'hyperdrive', 'get', WRITER]);
    expect(checkUsageBinding(m, config(), got(m.usage!.writerHyperdrive))).toEqual({ lines: [`  usage  USAGE_DB → Hyperdrive ${WRITER} (${m.usage!.writerHyperdrive})`], failures: [] });
    expect(checkUsageBinding(m, config(), got(m.usage!.adminHyperdrive)).failures[0]).toMatch(/bound to the admin's Hyperdrive config hana-id-usage-admin-sandbox-dev \(role usage_admin\)/u);
    expect(checkUsageBinding(m, config(), got('something-else')).failures[0]).toMatch(/bound to Hyperdrive config something-else, not hana-id-usage-writer-sandbox-dev/u);
    expect(checkUsageBinding(m, config({ id: null }), got('x')).failures[0]).toMatch(/no USAGE_DB binding/u);
    expect(checkUsageBinding(m, config(), () => ({ status: 1, output: 'not found' })).failures[0]).toMatch(/could not read Hyperdrive config/u);
    expect(checkUsageBinding(m, config(), () => ({ status: 0, output: 'no json here' })).failures[0]).toMatch(/could not read Hyperdrive config/u);
    expect(checkUsageBinding(m, config({ name: 'hana-id-api-other' }), got('x')).failures[0]).toMatch(/is for hana-id-api-other/u);
    expect(checkUsageBinding(m, null, got('x')).failures[0]).toMatch(/no apps\/api\/wrangler.jsonc/u);
    expect(hyperdriveNameOf('{"name": 1}')).toBeNull();
  });
  it('the CLI flag runs only this check, through wrangler in apps/api, and exits 1 on a failure', async () => {
    const lines: string[] = [];
    const calls: string[][] = [];
    const base = { loadManifest: () => m, log: (l: string) => void lines.push(l), readText: () => config(), fetch: (() => Promise.reject(new Error('no HTTP'))) as typeof fetch };
    expect(await deployCheck(['sandbox-dev', '--usage-binding'], { ...base, pnpm: (_d, argv) => (calls.push(argv), got(m.usage!.writerHyperdrive)()) })).toBe(0);
    expect(calls).toEqual([hyperdriveGetArgv(WRITER)]);
    expect(lines.at(-1)).toBe(`OK: sandbox-dev's API config binds USAGE_DB to ${m.usage!.writerHyperdrive}`);
    expect(await deployCheck(['sandbox-dev', '--usage-binding'], { ...base, pnpm: () => got(m.usage!.adminHyperdrive)() })).toBe(1);
    expect(lines.at(-1)).toMatch(/^FAIL: USAGE_DB is bound to the admin's/u);
  });

  it("reads the Hyperdrive config on the manifest's account (2026-12-09); a shell naming another is refused first", async () => {
    const account = 'f0b1e2c42c3e5bd63992958a19d4abca';
    const withAccount = { ...m, cloudflare: { ...m.cloudflare, accountId: account } } as Manifest;
    const envs: (Readonly<Record<string, string>> | undefined)[] = [];
    const base = { loadManifest: () => withAccount, log: () => undefined, readText: () => config(), fetch: (() => Promise.reject(new Error('no HTTP'))) as typeof fetch };
    expect(await deployCheck(['sandbox-dev', '--usage-binding'], { ...base, env: {}, pnpm: (_d, _a, env) => (envs.push(env), got(m.usage!.writerHyperdrive)()) })).toBe(0);
    expect(envs).toEqual([{ CLOUDFLARE_ACCOUNT_ID: account }]);
    await expect(deployCheck(['sandbox-dev', '--usage-binding'], { ...base, env: { CLOUDFLARE_ACCOUNT_ID: 'ffffffffffffffffffffffffffffffff' }, pnpm: (_d, _a, env) => (envs.push(env), got(m.usage!.writerHyperdrive)()) })).rejects.toThrow(/names another Cloudflare account/u);
    expect(envs).toHaveLength(1);
  });
});

describe("the manifest's Cloudflare account on every wrangler read of the API's account (2026-12-09)", () => {
  const OTHER = 'ffffffffffffffffffffffffffffffff';
  const pnpmCalls = () => {
    const calls: { dir: string; argv: string[]; env: Readonly<Record<string, string>> | undefined }[] = [];
    const pnpm = (dir: string, argv: string[], env?: Readonly<Record<string, string>>) => {
      calls.push({ dir, argv, env });
      return { status: 0, output: '✅ No migrations to apply!' };
    };
    return { calls, pnpm };
  };

  it('the admin read (which failed on 2026-12-09: "Available accounts are…") names the account; without one in the manifest, as before', () => {
    expect(checkTargets(full).find((x) => x.group === 'admin')!.wrangler!.accountId).toBe(ACCOUNT);
    const named = fakeWrangler(ID);
    observeWrangler(checkTargets(full).find((x) => x.group === 'admin')!, named.run);
    expect(named.calls.map((c) => c.env)).toEqual([{ CLOUDFLARE_ACCOUNT_ID: ACCOUNT }, { CLOUDFLARE_ACCOUNT_ID: ACCOUNT }]);
    const admin = checkTargets(fullNoAccount).find((x) => x.group === 'admin')!;
    expect(admin.wrangler!.accountId).toBeNull();
    const before = fakeWrangler(ID);
    observeWrangler(admin, before.run);
    expect(before.calls.map((c) => c.env)).toEqual([{}, {}]);
    // The watchdog keeps its own account either way (on sandbox-dev the same one, D125).
    expect(checkTargets(fullNoAccount).find((x) => x.group === 'watchdog')!.wrangler!.accountId).toBe(WATCHDOG.accountId);
  });

  it("--d1 lists the API's, the issuer's and the console's D1 on the manifest's account; the watchdog's on its own (PR 273's review)", async () => {
    const main = pnpmCalls();
    expect((await runFull(['sandbox-dev', '--d1'], fullServer(ID).fetchFn, { pnpm: main.pnpm, hasWranglerConfig: () => true })).code).toBe(0);
    const lists = main.calls.filter((c) => c.argv.includes('migrations'));
    expect(lists.map((c) => c.argv[5])).toEqual([full.cloudflare.d1Name, full.emailIssuer!.cloudflare.d1Name, full.console!.d1Name]);
    for (const c of lists) expect(c.env).toEqual({ CLOUDFLARE_ACCOUNT_ID: ACCOUNT });
    const wd = pnpmCalls();
    expect((await runFull(['sandbox-dev', '--only', 'watchdog', '--d1'], fullServer(ID).fetchFn, { pnpm: wd.pnpm, hasWranglerConfig: () => true })).code).toBe(0);
    // wrangler's `d1 migrations list --remote` asks the login before it reads the config's account_id: named here.
    expect(wd.calls.map((c) => [c.argv[5], c.env])).toEqual([[WATCHDOG.d1Name, { CLOUDFLARE_ACCOUNT_ID: WATCHDOG.accountId }]]);
    // No account in the manifest: nothing added, as before.
    const before = pnpmCalls();
    expect((await runFull(['sandbox-dev', '--d1'], fullServer(ID).fetchFn, { loadManifest: () => fullNoAccount, pnpm: before.pnpm, hasWranglerConfig: () => true })).code).toBe(0);
    for (const c of before.calls) expect(c.env).toEqual({});
  });

  it("refuses a shell CLOUDFLARE_ACCOUNT_ID naming another account before reading anything on the API's account", async () => {
    const seen: string[] = [];
    const fetchFn = (async (u: string | URL | Request) => (seen.push(String(u)), fullServer(ID).fetchFn(u))) as typeof fetch;
    const wr = fakeWrangler(ID);
    await expect(runFull(['sandbox-dev'], fetchFn, { env: { CLOUDFLARE_ACCOUNT_ID: OTHER }, wrangler: wr.run })).rejects.toThrow(
      `CLOUDFLARE_ACCOUNT_ID in your shell names another Cloudflare account than envs/sandbox-dev.json cloudflare.accountId (${ACCOUNT})`,
    );
    expect(seen).toEqual([]);
    expect(wr.calls).toEqual([]);
    // The manifest's own account in the shell is fine; so is any shell value when the manifest names none (as before).
    expect((await runFull(['sandbox-dev'], fullServer(ID).fetchFn, { env: { CLOUDFLARE_ACCOUNT_ID: ACCOUNT } })).code).toBe(0);
    expect((await runFull(['sandbox-dev'], fullServer(ID).fetchFn, { env: { CLOUDFLARE_ACCOUNT_ID: OTHER }, loadManifest: () => fullNoAccount })).code).toBe(0);
    // A watchdog-only run is checked against the watchdog's own account only: its account in the shell is fine,
    // another refused (as the API's are), before anything is read.
    const wd = fakeWrangler(ID);
    expect((await runFull(['sandbox-dev', '--only', 'watchdog'], fullServer(ID).fetchFn, { env: { CLOUDFLARE_ACCOUNT_ID: WATCHDOG.accountId }, wrangler: wd.run })).code).toBe(0);
    expect(wd.calls.map((c) => c.env)).toEqual([{ CLOUDFLARE_ACCOUNT_ID: WATCHDOG.accountId }, { CLOUDFLARE_ACCOUNT_ID: WATCHDOG.accountId }]);
    const refused = fakeWrangler(ID);
    await expect(runFull(['sandbox-dev', '--only', 'watchdog'], fullServer(ID).fetchFn, { env: { CLOUDFLARE_ACCOUNT_ID: OTHER }, wrangler: refused.run })).rejects.toThrow(
      `CLOUDFLARE_ACCOUNT_ID in your shell names another Cloudflare account than envs/sandbox-dev.json watchdog.cloudflare.accountId (${WATCHDOG.accountId})`,
    );
    expect(refused.calls).toEqual([]);
  });

  it("the API's secret names (the evm check, the admin CLI's instant sign-in status) name the account too", () => {
    const withAccount = { ...m, cloudflare: { ...m.cloudflare, accountId: ACCOUNT } } as Manifest;
    const names = pnpmCalls();
    const run = (dir: string, argv: string[], env?: Readonly<Record<string, string>>) => (names.pnpm(dir, argv, env), { status: 0, output: '[{"name":"FINGERPRINT_SALT_KEY","type":"secret_text"}]' });
    expect(apiSecretNames(withAccount, run, {}, () => true)).toEqual(['FINGERPRINT_SALT_KEY']);
    const { accountId: _a, ...noAccount } = withAccount.cloudflare;
    expect(apiSecretNames({ ...withAccount, cloudflare: noAccount }, run, {}, () => true)).toEqual(['FINGERPRINT_SALT_KEY']);
    expect(names.calls.map((c) => c.env)).toEqual([{ CLOUDFLARE_ACCOUNT_ID: ACCOUNT }, {}]);
    expect(() => apiSecretNames(withAccount, run, { CLOUDFLARE_ACCOUNT_ID: OTHER }, () => true)).toThrow(/names another Cloudflare account/u);
    expect(names.calls).toHaveLength(2);
  });
});
