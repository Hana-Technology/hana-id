// service-check.ts's body: does what partners use answer, seen from outside? Run hourly by GitHub Actions
// (`.github/workflows/service-check.yml`), so it works while every laptop is off. Read-only: GET requests and one NEAR
// view per paying account; it signs in nobody, sends no email and changes nothing.
//
// It reads: the API's health, the two published key documents a sign-in needs, the sign-in, email, approval and
// Passport Home pages, the paying accounts' balances, and the SDK packages on npm. A partner's app and any extra page
// come from SERVICE_CHECK_TARGETS (a repository secret, because the repository and its logs are public): no value from
// it is ever printed, only its place in the list ("app 1, address 2"). A missing or malformed value is a finding,
// never a silent skip.
//
// Each check is tried ATTEMPTS times before it counts, so one dropped request doesn't send an email.
import { type Manifest, loadEnv } from '@hana-id/env';
import { CliError, parseCli } from './cli.ts';
import { safeLine } from './identity-probe.ts';

export const TARGETS_ENV = 'SERVICE_CHECK_TARGETS';
export const ATTEMPTS = 3;
export const RETRY_MS = 10_000;
export const TIMEOUT_MS = 15_000;
/** Below this many NEAR a paying account is reported: early enough to top it up before sign-ins fail. */
export const MIN_NEAR = 5;
export const SDK_PACKAGES = ['@hana-id/core', '@hana-id/web', '@hana-id/react', '@hana-id/sodax'] as const;

export const SERVICE_CHECK_USAGE = `Usage: service-check.ts <env>
  Checks from here that <env>'s sign-in services, pages, paying accounts and the SDK on npm answer. Read-only.
  ${TARGETS_ENV} (JSON, required): {"apps":[{"key":"pk_…","origins":["https://…"]}],"pages":["https://…"]}
  Exits 1 on any problem. Never prints a value from ${TARGETS_ENV}.`;

export interface Targets {
  apps: { key: string; origins: string[] }[];
  pages: string[];
}

export interface Check {
  name: string;
  /** Resolves when all is well; throws a Problem (safe to print) or anything else (only its kind is printed). */
  run: (fetchFn: typeof fetch) => Promise<void>;
}

/** A finding whose message is written here, so it holds nothing from an answer or from the targets. */
class Problem extends Error {}

const isWebUrl = (v: unknown, http: boolean): v is string => {
  if (typeof v !== 'string') return false;
  const u = URL.canParse(v) ? new URL(v) : null;
  return u !== null && (u.protocol === 'https:' || (http && u.protocol === 'http:'));
};

/** The targets, or a CliError that says what is wrong without showing the value. */
export function parseTargets(raw: string | undefined): Targets {
  if (!raw?.trim()) throw new CliError(`${TARGETS_ENV} is not set`);
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    throw new CliError(`${TARGETS_ENV} is not JSON`);
  }
  const { apps, pages } = (v ?? {}) as Partial<Targets>;
  const ok =
    Array.isArray(apps) && apps.length > 0 &&
    apps.every((a) => typeof a?.key === 'string' && a.key.startsWith('pk_') && Array.isArray(a.origins) && a.origins.length > 0 && a.origins.every((o) => isWebUrl(o, true))) &&
    Array.isArray(pages) && pages.every((p) => isWebUrl(p, false));
  if (!ok) throw new CliError(`${TARGETS_ENV} has the wrong shape (see --help)`);
  return { apps, pages };
}

async function get(fetchFn: typeof fetch, url: string, headers: Record<string, string> = {}): Promise<Response> {
  const res = await fetchFn(url, { headers, redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (res.status !== 200) {
    // Not awaited: letting go of the body must not hold up the check.
    void res.body?.cancel().catch(() => undefined);
    throw new Problem(`HTTP ${res.status}`);
  }
  return res;
}

async function getJson(fetchFn: typeof fetch, url: string, headers?: Record<string, string>): Promise<Record<string, unknown>> {
  const v: unknown = await (await get(fetchFn, url, headers)).json().catch((err: unknown) => {
    // A stalled answer is reported as that, not as bad JSON.
    if (err instanceof Error && err.name === 'TimeoutError') throw err;
    return null;
  });
  if (typeof v !== 'object' || v === null) throw new Problem('the answer is not JSON');
  return v as Record<string, unknown>;
}

const page = (name: string, url: string): Check => ({
  name,
  run: async (f) => {
    if (!(await (await get(f, url)).text()).trim()) throw new Problem('the page is empty');
  },
});

const keys = (name: string, iss: string): Check => ({
  name,
  run: async (f) => {
    const { keys: k } = await getJson(f, `${iss}/jwks.json`);
    if (!Array.isArray(k) || k.length === 0) throw new Problem('no keys are published');
  },
});

/** A NEAR account's whole-NEAR balance, from the first RPC that answers. */
async function nearBalance(fetchFn: typeof fetch, rpcs: readonly string[], account: string): Promise<number> {
  for (const rpc of rpcs) {
    try {
      const res = await fetchFn(rpc, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'query', params: { request_type: 'view_account', finality: 'final', account_id: account } }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      const amount = ((await res.json()) as { result?: { amount?: unknown } }).result?.amount;
      if (typeof amount === 'string' && /^\d+$/u.test(amount)) return Number(BigInt(amount) / 10n ** 22n) / 100;
    } catch {
      // The next RPC.
    }
  }
  throw new Problem('no RPC answered');
}

export function serviceChecks(m: Manifest, t: Targets): Check[] {
  if (!m.apiUrl || !m.authOrigin || !m.vaultOrigin) throw new CliError(`${m.name} has no public services`);
  const { apiUrl, authOrigin, vaultOrigin } = m;
  const rpcs = [m.rpc, m.rpcFallback].filter((r): r is string => typeof r === 'string');
  const paying = [m.relayer, m.near?.relay?.account].filter((a): a is string => typeof a === 'string');
  return [
    {
      name: 'API',
      run: async (f) => {
        const h = await getJson(f, `${apiUrl}/v1/health`);
        if (h.ok !== true || h.env !== m.name) throw new Problem('health is not ok');
      },
    },
    ...(m.identityToken ? [keys('identity token keys', m.identityToken.iss)] : []),
    ...(m.emailIssuer ? [keys('email sign-in keys', m.emailIssuer.iss)] : []),
    page('sign-in page', `${authOrigin}/login`),
    page('email sign-in page', `${authOrigin}/login/email`),
    page('approval page', `${authOrigin}/approve`),
    page('Passport Home', `${authOrigin}/home`),
    ...t.apps.flatMap((a, i): Check[] => [
      page(`app ${i + 1}, wallet frame`, `${vaultOrigin}/vault?pk=${encodeURIComponent(a.key)}`),
      ...a.origins.map((origin, j): Check => ({
        name: `app ${i + 1}, address ${j + 1}`,
        run: async (f) => {
          const { loginMethods } = await getJson(f, `${apiUrl}/v1/app`, { 'x-hana-key': a.key, origin });
          if (!Array.isArray(loginMethods) || loginMethods.length === 0) throw new Problem('no sign-in method is on');
        },
      })),
    ]),
    ...t.pages.map((url, i) => page(`page ${i + 1}`, url)),
    ...paying.map((account): Check => ({
      name: `balance of ${account}`,
      run: async (f) => {
        const near = await nearBalance(f, rpcs, account);
        if (near < MIN_NEAR) throw new Problem(`${near} NEAR left, want ${MIN_NEAR} or more`);
      },
    })),
    ...SDK_PACKAGES.map((name): Check => ({
      name: `${name} on npm`,
      run: async (f) => {
        const { version, deprecated } = await getJson(f, `https://registry.npmjs.org/${name}/latest`);
        if (typeof version !== 'string') throw new Problem('no latest version');
        if (deprecated) throw new Problem('the latest version is marked deprecated');
      },
    })),
  ];
}

export interface ServiceCheckDeps {
  log: (line: string) => void;
  env: Record<string, string | undefined>;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  loadManifest?: (name: string) => Manifest;
}

/** What went wrong, without an answer's or a target's text: undici puts the address in its messages. */
const reason = (err: unknown): string => {
  if (err instanceof Problem) return err.message;
  return err instanceof Error && err.name === 'TimeoutError' ? `no answer in ${TIMEOUT_MS / 1000} s` : 'could not connect';
};

/** Runs every check side by side; returns the exit code (1 on any problem). */
export async function serviceCheck(argv: readonly string[], deps: ServiceCheckDeps): Promise<number> {
  const args = parseCli(argv, { booleans: ['help'], strings: [] });
  if (args.flag('help')) {
    deps.log(SERVICE_CHECK_USAGE);
    return 0;
  }
  const [name, ...rest] = args.positionals;
  if (!name || rest.length) throw new CliError('Name one env');
  const checks = serviceChecks((deps.loadManifest ?? loadEnv)(name), parseTargets(deps.env[TARGETS_ENV]));
  const fetchFn = deps.fetch ?? fetch;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const problems = await Promise.all(
    checks.map(async (c) => {
      for (let attempt = 1; ; attempt++) {
        try {
          await c.run(fetchFn);
          return null;
        } catch (err) {
          if (attempt >= ATTEMPTS) return reason(err);
          await sleep(RETRY_MS);
        }
      }
    }),
  );
  checks.forEach((c, i) => deps.log(safeLine(problems[i] === null ? `ok       ${c.name}` : `PROBLEM  ${c.name}: ${problems[i]}`)));
  const bad = problems.filter((p) => p !== null).length;
  deps.log(bad ? `${bad} of ${checks.length} checks found a problem on ${name}` : `All ${checks.length} checks passed on ${name}`);
  return bad ? 1 : 0;
}
