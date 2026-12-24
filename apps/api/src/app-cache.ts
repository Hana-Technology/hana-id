// An in-isolate cache of `getAppByKey` for the vault endpoints (`/v1/vault/*`, vault/endpoints.ts), so a reload's
// unlock doesn't pay two D1 queries before its rate limits (docs/decisions.md D78).
//
// Staleness bound: an entry is used for at most APP_CACHE_TTL_MS after the D1 read that filled it, per isolate. The
// writers of `apps`, `app_keys` and `app_origins` (the admin CLI straight in D1, and from batch C5 the ConsoleRpc and
// AdminRpc entrypoints, often in another isolate) don't invalidate it, so an app suspended or deleted, a key revoked,
// an origin removed, a scope conflict or a plan change reaches the vault endpoints within APP_CACHE_TTL_MS. An origin
// added works at once: a refusal the cache would give reads D1 again first (`getAppForPage`). Unknown keys are never cached (a new app works
// at once, and made-up keys can't fill the cache). The relay endpoints, GET /v1/app and the vault page don't use it:
// they read D1 on every request, so a suspension stops logins (gas) and new vault loads at once.
//
// Keyed by the publishable key itself: it is a public identifier (shipped in partner pages), not a secret.
import { type App, getAppByKey } from './apps.ts';

/** How long one D1 read of an app serves the vault endpoints in this isolate. */
export const APP_CACHE_TTL_MS = 30_000;
/** At most this many apps per isolate; the oldest entry goes first. */
export const APP_CACHE_MAX = 256;

/**
 * A refusal of a web address the cached app doesn't list first reads D1 again (`getAppForPage`), so one just added works at
 * once: at most RECHECK_MAX reads per app in RECHECK_WINDOW_MS per isolate, however many requests a site sends.
 */
export const RECHECK_WINDOW_MS = 3000;
export const RECHECK_MAX = 3;

interface Entry {
  app: App;
  at: number;
  /** The rechecks of the window that started at `from`. */
  recheck?: { from: number; n: number };
}

const entries = new Map<string, Entry>();

/**
 * The app behind `publishableKey`, from this isolate's cache when the entry is younger than APP_CACHE_TTL_MS (and not
 * from the future: a clock that went back refetches), else from D1; and which of the two. Throws what getAppByKey throws
 * (nothing cached).
 */
async function lookUpApp(db: D1Database, publishableKey: string, now: () => number): Promise<{ app: App | null; cached: boolean }> {
  const hit = entries.get(publishableKey);
  const t = now();
  if (hit && t >= hit.at && t - hit.at < APP_CACHE_TTL_MS) return { app: hit.app, cached: true };
  entries.delete(publishableKey);
  return { app: await readApp(db, publishableKey, t), cached: false };
}

/**
 * The app for a request from a page `allowed` judges (null: no page to judge). An app from the cache that doesn't allow
 * it is read from D1 once more before the caller refuses, within the limit above; past the limit, or if that read
 * fails, the cached answer (and so the refusal) stands. What it reads replaces the cached entry, so a removal is never
 * seen later than it was.
 */
export async function getAppForPage(db: D1Database, publishableKey: string, allowed: ((app: App) => boolean) | null, now: () => number = Date.now): Promise<App | null> {
  const { app, cached } = await lookUpApp(db, publishableKey, now);
  if (!app || !cached || !allowed || allowed(app)) return app;
  const hit = entries.get(publishableKey);
  const t = now();
  if (!hit) return app;
  const r = hit.recheck && t >= hit.recheck.from && t - hit.recheck.from < RECHECK_WINDOW_MS ? hit.recheck : { from: t, n: 0 };
  if (r.n >= RECHECK_MAX) return app;
  hit.recheck = { from: r.from, n: r.n + 1 };
  try {
    return await readApp(db, publishableKey, t);
  } catch {
    return app;
  }
}

/** One D1 read, kept in the cache unless a newer read is there already. Unknown keys are not kept. */
async function readApp(db: D1Database, publishableKey: string, t: number): Promise<App | null> {
  const app = await getAppByKey(db, publishableKey);
  const there = entries.get(publishableKey);
  const newer = there !== undefined && there.at > t;
  if (!app) {
    if (!newer) entries.delete(publishableKey);
    return null;
  }
  const frozen: App = Object.freeze({ ...app, origins: Object.freeze([...app.origins]) as string[], frameOnlyOrigins: Object.freeze([...app.frameOnlyOrigins]) as string[] });
  if (newer) return frozen;
  entries.delete(publishableKey);
  if (entries.size >= APP_CACHE_MAX) entries.delete(entries.keys().next().value as string);
  // Stamped with the time the read started: the entry never outlives TTL from what D1 could have answered.
  entries.set(publishableKey, { app: frozen, at: t, ...(there?.recheck ? { recheck: there.recheck } : {}) });
  return frozen;
}

/** Drops every cached app (tests that change an app in D1 mid-test). */
export function forgetCachedApps(): void {
  entries.clear();
}

/** How many apps are cached (tests). */
export const cachedAppCount = (): number => entries.size;
