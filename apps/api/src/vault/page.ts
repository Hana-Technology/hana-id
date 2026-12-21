// The vault page, `GET {VAULT_ORIGIN}/vault?pk=<publishable key>` (docs/batch-b-spec.md "Origins and pages"): the
// hidden iframe that holds the keys. The HTML is rendered per request so it can inline the app's D1 config (no chain
// RPC, so a reload unlocks with one API call) and set `frame-ancestors` to the app's origins (frame-only ones included:
// they are ancestors by definition; the vault itself refuses one at the top, D934). Its script is a static
// asset from @hana-id/web, loaded with `'self'`. This Worker does not hold the build's files, so it names the script
// by its fixed address (VAULT_SCRIPT_TAG); the vault origin's Worker, which does, replaces that tag with the build's
// content-hashed module and its integrity value before the page leaves (src/pages/host.ts `vaultPage`, D994's vault
// change, 2026-12-09), or refuses the page when it can't.
import { type App, PUBLISHABLE_KEY_RE, appRowByKey, appSuspended, appWithOrigins } from '../apps.ts';
import { settle } from '../settle.ts';
import type { Env } from '../env.ts';
import { log } from '../log.ts';
import { MAX_APP_ORIGINS, SAFE_ORIGIN_RE, servedFrameOnly, servedOrigins } from './origins.ts';
import { mainnetDemoOn } from '../mainnet-demo-setting.ts';
import { type AppSettings, effectiveSettings, getSettingsRow, sessionTtlMaxMs } from './settings.ts';

export const VAULT_PAGE_PATH = '/vault';
/**
 * The vault script's fixed address. Since D994's vault change the file there is the build's pointer to its
 * content-hashed module (@hana-id/env/build-id `vaultPointer`: comments only, it runs nothing); no served page loads it.
 */
export const VAULT_SCRIPT_PATH = '/vault.js';
/**
 * The script tag as this Worker renders it. The vault origin's Worker replaces exactly this text, once, with the
 * tag of the build's module (src/pages/host.ts): the two Workers are deployed apart, so the text is a contract
 * between them and must not change without both (a page without it is refused there, 503).
 */
export const VAULT_SCRIPT_TAG = `<script type="module" src="${VAULT_SCRIPT_PATH}"></script>`;
export const GOOGLE_CERTS_ORIGIN = 'https://www.googleapis.com';

/** Every Hana page's base policy. */
export const BASE_CSP = ["default-src 'none'", "script-src 'self'", "style-src 'self'", "img-src 'self' data:", "font-src 'self'", "base-uri 'none'", "form-action 'none'"];

/** The non-executable config the vault script reads from `<script type="application/json" id="hana-config">`. */
export interface VaultConfig {
  v: 1;
  appId: string;
  appName: string;
  scopeId: string;
  origins: string[];
  /**
   * D934: those of `origins` the app may use only inside a frame; present only when there is one, so every other app's
   * page inlines exactly the config older vault bundles take (a bundle refuses an unknown key).
   */
  frameOnly?: string[];
  /** `mainnetDemo: true` only for an app with the demo on, in a dev testnet env (D428); absent otherwise. */
  settings: AppSettings & { mainnetDemo?: true };
  publishableKey: string;
  serverTimeMs: number;
}

/** Whether a request is for the vault page: the path on the vault origin itself (never on the API's own host). */
export function isVaultPageRequest(request: Request, env: Pick<Env, 'VAULT_ORIGIN'>): boolean {
  if (!env.VAULT_ORIGIN) return false;
  const url = new URL(request.url);
  return url.origin === env.VAULT_ORIGIN && url.pathname === VAULT_PAGE_PATH;
}

/**
 * JSON that can't end its `<script>` element or open another: `<`, `>`, `&`, U+2028 and U+2029 become `\u` escapes,
 * which JSON.parse reads back unchanged. Partner-controlled strings (app name, origins) stay inside the JSON.
 */
export function jsonForHtml(value: unknown): string {
  return JSON.stringify(value).replace(/[<>&\u2028\u2029]/gu, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

export function originOf(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const { origin } = new URL(url);
    return origin === 'null' ? null : origin;
  } catch {
    return null;
  }
}

/** The most NEAR_RPC_FALLBACK_SPARES entries a page lists (the manifest's MAX_RPC_FALLBACK_SPARES). */
export const MAX_NEAR_SPARES = 2;

/**
 * NEAR_RPC_FALLBACK_SPARES (manifest `rpcFallbackSpares`: a JSON array of URLs, the second NEAR providers the pages
 * ask after NEAR_RPC_FALLBACK when it fails a two-provider read): their origins, in order; empty when unset; null when
 * set but not 1..MAX_NEAR_SPARES URLs whose origins are plain (SAFE_ORIGIN_RE: no wildcard, `;` or space that would
 * widen or split `connect-src`), a misconfiguration that refuses the page, as a bad NEAR_RPC_FALLBACK does.
 */
export function nearSpareOrigins(raw: string | undefined): string[] | null {
  if (raw === undefined) return [];
  let list: unknown;
  try {
    list = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!Array.isArray(list) || list.length < 1 || list.length > MAX_NEAR_SPARES) return null;
  const out: string[] = [];
  for (const url of list) {
    const o = typeof url === 'string' ? originOf(url) : null;
    if (o === null || !SAFE_ORIGIN_RE.test(o)) return null;
    out.push(o);
  }
  return out;
}

/**
 * Passkey piece 6-1: no page may ask the browser for a passkey (WebAuthn `get` or `create`), itself or in a frame,
 * unless its own route lifts it (PASSKEY_PAGE_POLICY): the vault's frame never does. A browser that doesn't know
 * the header ignores it; the vault's code never calls WebAuthn either way.
 */
export const NO_PASSKEY_POLICY = 'publickey-credentials-get=(), publickey-credentials-create=()';
/** The pages that may ask for a passkey in their own top-level document, never in a frame: the sign-in window, Home, export. */
export const PASSKEY_PAGE_POLICY = 'publickey-credentials-get=(self), publickey-credentials-create=(self)';
/**
 * Piece 6-4: the email step's page (`/login/email`), whose follow-up mode asks the passkey for a later backup's
 * `link_account` proof (a `get()` only). It never makes a passkey, so `create` stays off.
 */
export const PASSKEY_GET_POLICY = 'publickey-credentials-get=(self), publickey-credentials-create=()';

/**
 * The headers every Hana page carries, with this page's extra directives. `imgOrigins` (an auth page that shows the
 * app's logo, batch C11) extends the base `img-src` in place: a browser ignores a repeated directive. `scriptHashes`
 * (the auth pages' one inline script, D1118: pages/host.ts AUTH_SCRIPT_HASH) extends `script-src` in place the same
 * way; the vault page passes none. `extra` may lift the passkey policy (`permissions-policy`) for its own page.
 */
export function pageHeaders(directives: string[], extra: Record<string, string> = {}, imgOrigins: string[] = [], scriptHashes: string[] = []): Record<string, string> {
  const base = BASE_CSP.map((d) =>
    d.startsWith('img-src ') && imgOrigins.length > 0 ? `${d} ${imgOrigins.join(' ')}` : d.startsWith('script-src ') && scriptHashes.length > 0 ? `${d} ${scriptHashes.join(' ')}` : d,
  );
  return {
    'content-type': 'text/html; charset=utf-8',
    'content-security-policy': [...base, ...directives].join('; '),
    'cache-control': 'no-store',
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
    'permissions-policy': NO_PASSKEY_POLICY,
    ...extra,
  };
}

const ERROR_HTML = '<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><title>Journear Passport</title></head><body></body></html>\n';

/** 403 or 503 with no config script: the vault script then does nothing and the SDK raises `vault_unavailable`. */
function errorPage(status: number, requestId: string, appId: string | undefined, code: string, head: boolean): Response {
  log({ event: 'vault_page', requestId, appId, outcome: status >= 500 ? 'error' : 'rejected', status, code }, status >= 500 ? 'error' : 'info');
  return new Response(head ? null : ERROR_HTML, { status, headers: pageHeaders(["frame-ancestors 'none'"], { 'x-request-id': requestId }) });
}

export function renderVaultHtml(config: VaultConfig): string {
  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<title>Journear Passport</title>',
    `<script type="application/json" id="hana-config">${jsonForHtml(config)}</script>`,
    VAULT_SCRIPT_TAG,
    '</head>',
    '<body></body>',
    '</html>',
    '',
  ].join('\n');
}

/**
 * The sponsored chains' public RPC origins (EVM_SPONSOR's `chains.*.rpc` and `rpcFallback`, the manifest's no-key
 * URLs; D855): the vault reads the account's code and transaction count from them itself before it signs an EIP-7702
 * authorization. Read leniently and only for this: a malformed var adds nothing (sponsorship then can't read the chain
 * and refuses; logins are unaffected). Only http(s) origins; at most 8.
 */
export function sponsorRpcOrigins(raw: string | undefined): string[] {
  if (!raw) return [];
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return [];
  }
  const chains = typeof v === 'object' && v !== null ? (v as { chains?: unknown }).chains : undefined;
  if (typeof chains !== 'object' || chains === null || Array.isArray(chains)) return [];
  const out: string[] = [];
  for (const c of Object.values(chains as Record<string, unknown>)) {
    if (typeof c !== 'object' || c === null) continue;
    for (const url of [(c as { rpc?: unknown }).rpc, (c as { rpcFallback?: unknown }).rpcFallback]) {
      if (typeof url !== 'string' || /\s/u.test(url)) continue;
      const o = originOf(url);
      if (o && /^https?:\/\/[^\s;,']+$/u.test(o) && !out.includes(o)) out.push(o);
    }
  }
  return out.slice(0, 8);
}

/**
 * The Solana providers' origins (SOLANA_RPC_ORIGINS, from the manifest's `solana` block): the vault asks them whether
 * a transaction's blockhash is devnet's (and, with `solana.mainnet`, M2b, mainnet's) before it signs. Read leniently
 * and only for this: a malformed var adds nothing. Only https origins (http for a loopback host, local envs); at most
 * 4, which is the most the schema allows (two devnet, two mainnet on other origins).
 */
export function solanaRpcOrigins(raw: string | undefined): string[] {
  if (!raw) return [];
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  for (const url of v) {
    if (typeof url !== 'string' || /\s/u.test(url)) continue;
    const o = originOf(url);
    if (o && o === url && /^https?:\/\/[^\s;,']+$/u.test(o) && !out.includes(o)) out.push(o);
  }
  // gen-wrangler refuses more (MAX_VAULT_CHAIN_ORIGINS); a hand-set var past it is cut, and the cut is logged.
  if (out.length > 4) log({ event: 'vault_page', outcome: 'error', code: 'chain_origins_truncated', removed: out.length - 4 }, 'error');
  return out.slice(0, 4);
}

/**
 * The Sui providers' origins (SUI_GRAPHQL_ORIGINS, from the manifest's `sui` block: the testnet GraphQL ones and, with
 * `sui.mainnet`, M2b, the mainnet gRPC-web pair's): the vault asks them whether a transaction's gas coins are on the
 * network before it signs. Read as SOLANA_RPC_ORIGINS is (the same rules).
 */
export const suiGraphqlOrigins = (raw: string | undefined): string[] => solanaRpcOrigins(raw);

export async function handleVaultPage(request: Request, env: Env, requestId: string): Promise<Response> {
  const started = Date.now();
  const head = request.method === 'HEAD';
  const key = new URL(request.url).searchParams.get('pk');
  if (!key || !PUBLISHABLE_KEY_RE.test(key)) return errorPage(403, requestId, undefined, 'unknown_app', head);
  const apiOrigin = originOf(env.API_URL);
  const rpcOrigin = originOf(env.NEAR_RPC);
  // The vault falls back to rpcFallback when the primary fails (Q9): a set but unusable value is a misconfiguration.
  const fallbackOrigin = env.NEAR_RPC_FALLBACK ? originOf(env.NEAR_RPC_FALLBACK) : null;
  // The second providers after rpcFallback, asked when it fails a two-provider read: listed only beside it.
  const spareOrigins = nearSpareOrigins(env.NEAR_RPC_FALLBACK_SPARES);
  // Email login (build plan batch 8b): the vault calls the issuer's google-match (D199: CORS for vaultOrigin only).
  const issuerOrigin = env.EMAIL_ISSUER_URL ? originOf(env.EMAIL_ISSUER_URL) : null;
  if (!apiOrigin || !rpcOrigin || (env.NEAR_RPC_FALLBACK && !fallbackOrigin) || spareOrigins === null || (env.EMAIL_ISSUER_URL && !issuerOrigin)) return errorPage(503, requestId, undefined, 'misconfigured', head);
  const nearOrigins = [...new Set([rpcOrigin, ...(fallbackOrigin ? [fallbackOrigin, ...spareOrigins] : [])])];
  const rpcOrigins = nearOrigins.join(' ');
  const sponsorOrigins = sponsorRpcOrigins(env.EVM_SPONSOR).filter((o) => o !== apiOrigin && !nearOrigins.includes(o) && o !== issuerOrigin);
  const solanaOrigins = solanaRpcOrigins(env.SOLANA_RPC_ORIGINS).filter((o) => o !== apiOrigin && !nearOrigins.includes(o) && o !== issuerOrigin && !sponsorOrigins.includes(o));
  const suiOrigins = suiGraphqlOrigins(env.SUI_GRAPHQL_ORIGINS).filter((o) => o !== apiOrigin && !nearOrigins.includes(o) && o !== issuerOrigin && !sponsorOrigins.includes(o) && !solanaOrigins.includes(o));
  const extraOrigins = `${issuerOrigin && issuerOrigin !== apiOrigin ? ` ${issuerOrigin}` : ''}${sponsorOrigins.map((o) => ` ${o}`).join('')}${solanaOrigins.map((o) => ` ${o}`).join('')}${suiOrigins.map((o) => ` ${o}`).join('')}`;

  // The app is read from D1 on every page load, never from the vault endpoints' cache (a suspended app gets no page).
  // Its reads (2026-12-09, D78's dated line): the app's row first; then, for an app that isn't suspended, its
  // origins, its settings row and (dev envs) its mainnet-demo switch side by side: each takes only the row's id, so
  // none waits for another. Before, they ran one after another (the row and origins as `getAppByKey`, then the
  // settings, then the switch). They are judged in that same order, so every answer is as before; an unknown key
  // reads the row alone and a suspended app the row and its origins, exactly as before. The one read the old code
  // skipped: the switch (dev envs, test apps) for an app with no settings row, answered 403 as before.
  let app: App;
  let settings: AppSettings;
  let mainnetDemo = false;
  try {
    const now = Date.now();
    const appRow = await appRowByKey(env.DB, key, now);
    if (!appRow) return errorPage(403, requestId, undefined, 'unknown_app', head);
    if (appSuspended(appRow)) {
      // As before: the origins are still read (a failure there is the 503 below), then the refusal.
      await appWithOrigins(env.DB, appRow, now);
      return errorPage(403, requestId, appRow.id, 'app_suspended', head);
    }
    // The mainnet demo (D428): the vault tells the SDK early; only when on (a vault bundle older than the field
    // would refuse an unknown key, and only demo apps in dev envs ever get it). Off on any read failure (never rejects).
    const [origins, settingsRow, demo] = await Promise.all([settle(appWithOrigins(env.DB, appRow, now)), settle(getSettingsRow(env.DB, appRow.id)), mainnetDemoOn(env, appRow)]);
    if (!origins.ok) throw origins.error;
    app = origins.value;
    if (!settingsRow.ok) throw settingsRow.error;
    const row = settingsRow.value;
    if (!row) return errorPage(403, requestId, app.id, 'unknown_app', head);
    settings = await effectiveSettings(row, app.id, Date.now(), sessionTtlMaxMs(env));
    mainnetDemo = demo;
  } catch {
    return errorPage(503, requestId, undefined, 'config_unavailable', head);
  }
  // getAppByKey: a key whose prefix names the other environment than its scope (test and live apps never share
  // addresses; the 0006 triggers refuse such a row, this is a second check).
  if (app.scope_conflict) return errorPage(403, requestId, app.id, 'scope_conflict', head);

  const origins = servedOrigins(env.ENV_NAME, app);
  // The admin CLI refuses more; an app over the cap is refused rather than served a partial list.
  if (origins.length > MAX_APP_ORIGINS) return errorPage(403, requestId, app.id, 'too_many_origins', head);
  const frameOnly = servedFrameOnly(env.ENV_NAME, app);
  const config: VaultConfig = {
    v: 1,
    appId: app.id,
    appName: app.name,
    scopeId: app.scope_id,
    origins,
    ...(frameOnly.length > 0 ? { frameOnly } : {}),
    settings: mainnetDemo ? { ...settings, mainnetDemo: true } : settings,
    publishableKey: app.publishable_key,
    serverTimeMs: Date.now(),
  };
  const frameAncestors = origins.length > 0 ? origins.join(' ') : "'none'";
  // latencyMs: the D1 reads (app, origins, settings) that every page load waits for before the vault can unlock.
  log({ event: 'vault_page', requestId, appId: app.id, outcome: 'ok', status: 200, latencyMs: Date.now() - started });
  return new Response(head ? null : renderVaultHtml(config), {
    status: 200,
    headers: pageHeaders([`frame-ancestors ${frameAncestors}`, `connect-src ${apiOrigin} ${rpcOrigins} ${GOOGLE_CERTS_ORIGIN}${extraOrigins}`], {
      'cross-origin-resource-policy': 'cross-origin',
      'x-request-id': requestId,
    }),
  });
}
