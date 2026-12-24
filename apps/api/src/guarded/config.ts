// Batch C's vars (docs/batch-c-spec.md "Bindings"): the guarded-change delay, the network, and the Hana origins no app
// may list. Read by the guarded-change writers (AdminRpc and ConsoleRpc from batch C5); a missing or out-of-range delay
// refuses every guarded change with `internal` rather than guess a delay (spec "Topology and config" tests). Takes
// only the three vars (no Worker types), so the manifest-package check in scripts/test can import it.
const DAY_MS = 24 * 60 * 60 * 1000;
/** packages/env/src/dashboard.ts MIN/MAX/PRODUCTION_APP_CHANGE_DELAY_MS (the Worker doesn't import the manifest package; a test keeps them equal). */
export const MIN_APP_CHANGE_DELAY_MS = 60_000;
export const MAX_APP_CHANGE_DELAY_MS = 7 * DAY_MS;
export const PRODUCTION_APP_CHANGE_DELAY_MS = DAY_MS;
/** The NEAR network whose origin rules are production's (https only, no loopback, no wildcard). */
export const PRODUCTION_NETWORK = 'mainnet';
/** packages/console-core PLATFORM_MIN_DELAY_MS (D914): what a platform key (and, from P4, a platform proposal) waits at least when nobody confirms it. */
export const PLATFORM_MIN_DELAY_MS = DAY_MS;

/**
 * A real-money setup (D914): four eyes on every platform key. Fails closed, as the manifest schema reads production
 * (`packages/env/src/schema.ts`: anything but testnet): every network but `testnet`, a missing one included.
 */
export const fourEyesNetwork = (network: string | undefined): boolean => network !== 'testnet';

/**
 * D931 (the `local*` guard, A15): an API URL a `local*` env may have: http on a loopback host (localhost, 127.x, ::1).
 * The manifest schema requires it of every `local*` env (packages/env schema.ts), so a deployed host is never `local*`.
 */
export function isLoopbackHttpUrl(url: string | undefined): boolean {
  if (typeof url !== 'string') return false;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== 'http:' || u.username || u.password) return false;
  const h = u.hostname.toLowerCase();
  return h === 'localhost' || h === '[::1]' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/u.test(h);
}

/**
 * A `local*` test env: the one predicate for the platform's exceptions (the 24 h minimum's, a known test key's). It
 * fails closed: it holds only when **all three** hold, its name `local…`, its network `testnet` and its API URL a
 * loopback http URL (D931, the `local*` guard of A15; before it, the name and network alone, D918). A deploy of an env
 * named `local…` to a real host therefore still waits 24 h, and the stamped deploy wrapper refuses one anyway
 * (packages/env local-build.ts).
 */
export function isLocalTestEnv(env: { ENV_NAME?: string; NETWORK?: string; API_URL?: string }): boolean {
  return typeof env.ENV_NAME === 'string' && /^local/u.test(env.ENV_NAME) && env.NETWORK === 'testnet' && isLoopbackHttpUrl(env.API_URL);
}

/**
 * The platform minimum for this env (D914, D918, D931): 24 h everywhere except a `local*` test env (isLocalTestEnv),
 * which keeps its own short delay (0 here: the guarded-change delay then applies alone). Any other name, a missing
 * name, another network (mainnet above all) or a non-loopback API URL gets the 24 h.
 */
export function platformMinDelayMs(env: { ENV_NAME?: string; NETWORK?: string; API_URL?: string }): number {
  return isLocalTestEnv(env) ? 0 : PLATFORM_MIN_DELAY_MS;
}

/** How a web address an owner adds comes into force: after the env's delay, or once its notice was accepted. */
export type OwnerOriginAdds = 'wait' | 'instant';

/** The network owner adds can be instant on, and whose owner-add notice reaches every owner with a 7-day remove link. */
export const ownerAddNetwork = (network: string | undefined): boolean => network === 'testnet';

/**
 * The env's rule for a web address an owner adds. Fails closed to `wait`: a missing or unknown value, and `instant` on
 * any network but testnet (the manifest refuses that too, packages/env `ownerOriginAddsProblem`).
 */
export function ownerOriginAdds(env: { OWNER_ORIGIN_ADDS?: string; NETWORK?: string }): OwnerOriginAdds {
  return env.OWNER_ORIGIN_ADDS === 'instant' && ownerAddNetwork(env.NETWORK) ? 'instant' : 'wait';
}

export interface ChangeConfig {
  delayMs: number;
  network: string;
  refusedOrigins: readonly string[];
}

export type ChangeConfigResult = { ok: true; config: ChangeConfig } | { ok: false; code: 'internal'; problem: string };

/**
 * The guarded-change configuration, or why there is none: APP_CHANGE_DELAY_MS an integer in [60 s, 7 d] (at least 24 h
 * on mainnet), NETWORK set, REFUSED_ORIGINS a JSON array of strings.
 */
export function changeConfig(env: { APP_CHANGE_DELAY_MS?: string; NETWORK?: string; REFUSED_ORIGINS?: string }): ChangeConfigResult {
  const fail = (problem: string): ChangeConfigResult => ({ ok: false, code: 'internal', problem });
  const raw = env.APP_CHANGE_DELAY_MS;
  if (raw === undefined || !/^\d{1,12}$/u.test(raw)) return fail('APP_CHANGE_DELAY_MS is missing or not an integer');
  const delayMs = Number(raw);
  if (delayMs < MIN_APP_CHANGE_DELAY_MS || delayMs > MAX_APP_CHANGE_DELAY_MS) return fail('APP_CHANGE_DELAY_MS is out of range');
  const network = env.NETWORK;
  if (!network) return fail('NETWORK is missing');
  if (network === PRODUCTION_NETWORK && delayMs < PRODUCTION_APP_CHANGE_DELAY_MS) return fail('APP_CHANGE_DELAY_MS is under 24 h on mainnet');
  let refused: unknown;
  try {
    refused = JSON.parse(env.REFUSED_ORIGINS ?? '');
  } catch {
    return fail('REFUSED_ORIGINS is missing or not JSON');
  }
  if (!Array.isArray(refused) || !refused.every((o) => typeof o === 'string' && o.length > 0)) return fail('REFUSED_ORIGINS is not an array of origins');
  return { ok: true, config: { delayMs, network, refusedOrigins: Object.freeze([...(refused as string[])]) } };
}

/** How long after its notice email a web address an owner adds works (0: at once), for the portal's words; null when the env's delay isn't configured. */
export function ownerAddWaitMs(env: { APP_CHANGE_DELAY_MS?: string; NETWORK?: string; REFUSED_ORIGINS?: string; OWNER_ORIGIN_ADDS?: string }): number | null {
  const c = changeConfig(env);
  if (!c.ok) return null;
  return ownerOriginAdds(env) === 'instant' ? 0 : c.config.delayMs;
}
