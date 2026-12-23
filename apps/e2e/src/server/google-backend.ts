// Google's server-side endpoints for the stack's own Workers (build plan batch 8b): the email issuer's google-match
// (apps/email-issuer src/google.ts) reads Google's JWKS, `tokeninfo` and `userinfo` (and never revokes the access token,
// D265: the revoke endpoint is still answered, so a regression would show in `revoked`), and apps/api reads the JWKS
// too. Both Workers run in this Node process, so `install()` answers those URLs here, in the
// stack process only (every other fetch goes out unchanged).
//
// One RSA key per stack signs every ID token: the tests' Google stub (src/google-stub.ts, in the test process, one per
// browser context) fetches it from the API's control endpoint `GET /__e2e/google-key` (no CORS, refused with an
// Origin, so no page can read it), so the issuer's JWKS cache (an hour) always knows the kid.
//
// Access tokens are the stub's own self-describing test values (`ya29.e2e.<b64url JSON>`: the client, the account's
// sub, its email, email_verified and hd): `tokeninfo` and `userinfo` read them back. Never a real Google token.
import { base64UrlDecode, base64UrlEncode, fromUtf8, utf8 } from '@hana-id/core';
import { MAINNET_DEMO_ASSETS, MAINNET_DEMO_PRICE_BOUNDS, type MainnetDemoAsset, mainnetDemoPriceFromLive } from '@hana-id/core/mainnet-demo-prices';
import { pinnedClockOffset } from './stack-clock.ts';

export const GOOGLE_CERTS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
export const GOOGLE_TOKENINFO_URL = 'https://oauth2.googleapis.com/tokeninfo';
export const GOOGLE_USERINFO_URL = 'https://openidconnect.googleapis.com/v1/userinfo';
export const GOOGLE_REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
export const ACCESS_TOKEN_PREFIX = 'ya29.e2e.';

/** What a stub access token says (the account Google would answer for). */
export interface AccessGrant {
  aud: string;
  sub: string;
  email: string | null;
  emailVerified: boolean;
  hd: string | null;
  expMs: number;
}

export const accessTokenFor = (g: AccessGrant): string => `${ACCESS_TOKEN_PREFIX}${base64UrlEncode(utf8(JSON.stringify(g)))}`;

export function readAccessToken(token: string): AccessGrant | null {
  if (!token.startsWith(ACCESS_TOKEN_PREFIX)) return null;
  try {
    const g = JSON.parse(fromUtf8(base64UrlDecode(token.slice(ACCESS_TOKEN_PREFIX.length)))) as AccessGrant;
    return typeof g.aud === 'string' && typeof g.sub === 'string' && typeof g.expMs === 'number' ? g : null;
  } catch {
    return null;
  }
}

const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/**
 * tokeninfo's answer for a stub access token, as Google gives it (the client as `aud` and `azp`, the `sub`, the scope,
 * the address, `email_verified` and `expires_in` as strings): the stack's Workers get it here, the browser through the stub's route (google-stub.ts).
 * 400 `invalid_token` for an unknown, revoked or expired token (at `nowMs`: the test process passes its clock, src/clock-offset.ts).
 */
export function tokeninfoAnswer(token: string, revoked: ReadonlySet<string> = new Set(), nowMs: number = Date.now()): { status: number; body: Record<string, unknown> } {
  const g = readAccessToken(token);
  if (!g || revoked.has(token) || g.expMs <= nowMs) return { status: 400, body: { error: 'invalid_token' } };
  return { status: 200, body: { aud: g.aud, azp: g.aud, sub: g.sub, scope: 'https://www.googleapis.com/auth/userinfo.email openid', ...(g.email ? { email: g.email, email_verified: String(g.emailVerified) } : {}), expires_in: String(Math.floor((g.expMs - nowMs) / 1000)) } };
}

/** The next float below a positive `x`. */
function nextDown(x: number): number {
  const v = new DataView(new ArrayBuffer(8));
  v.setFloat64(0, x);
  v.setBigUint64(0, v.getBigUint64(0) - 1n);
  return v.getFloat64(0);
}

/** CoinGecko's id for each demo asset (apps/api mainnet-demo-prices.ts asks for these eight). */
const COINGECKO_IDS: Readonly<Record<MainnetDemoAsset, string>> = Object.freeze({ ETH: 'ethereum', XLM: 'stellar', USDC: 'usd-coin', EURC: 'euro-coin', SOL: 'solana', SUI: 'sui', S: 'sonic-3', USDT: 'tether' });

/**
 * The market price, per CoinGecko id, whose × 1.05 is exactly the fixed table's price (core mainnet-demo-prices.ts
 * MAINNET_DEMO_PRICE_BOUNDS' ceilings, read from the table itself), so a request is valued as before, to the cent,
 * whatever the table says: table ÷ 1.05, stepped down a float at a time while it would round above the table.
 */
export const COINGECKO_STUB_USD: Readonly<Record<string, number>> = Object.freeze(
  Object.fromEntries(
    MAINNET_DEMO_ASSETS.map((asset) => {
      let usd = Number(MAINNET_DEMO_PRICE_BOUNDS[asset].ceilingUsdMicros) / 1e6 / 1.05;
      while (mainnetDemoPriceFromLive(asset, usd)?.clamped === 'ceiling') usd = nextDown(usd);
      return [COINGECKO_IDS[asset], usd];
    }),
  ),
);

/**
 * What the stack's CoinGecko answers: those prices, updated just now, so the demo values with live prices whatever
 * today's date (the fixed table expires: core mainnet-demo.ts `validUntilMs`). For a pinned test's request
 * (stack-clock.ts) it is down, 503, as a CoinGecko outage: the API falls back to the fixed table, and the pinned test's
 * own time never reaches the price book every other test shares.
 */
export function coingeckoAnswer(): Response {
  if (pinnedClockOffset() !== undefined) return json(503, { error: 'down_for_a_pinned_clock' });
  const at = Math.floor(Date.now() / 1000);
  return json(200, Object.fromEntries(Object.entries(COINGECKO_STUB_USD).map(([id, usd]) => [id, { usd, last_updated_at: at }])));
}

export class GoogleBackend {
  readonly kid = `e2e-stack-${base64UrlEncode(crypto.getRandomValues(new Uint8Array(6)))}`;
  readonly revoked = new Set<string>();
  private constructor(private readonly pair: CryptoKeyPair) {}

  static async create(): Promise<GoogleBackend> {
    const pair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
    return new GoogleBackend(pair);
  }

  /** The private JWK with its kid (the tests' stub signs with it). */
  async privateJwk(): Promise<JsonWebKey & { kid: string }> {
    return { ...(await crypto.subtle.exportKey('jwk', this.pair.privateKey)), kid: this.kid };
  }

  async jwks(): Promise<{ keys: Record<string, string>[] }> {
    const jwk = await crypto.subtle.exportKey('jwk', this.pair.publicKey);
    return { keys: [{ kty: 'RSA', alg: 'RS256', use: 'sig', kid: this.kid, n: jwk.n as string, e: jwk.e as string }] };
  }

  /**
   * An RS256 ID token over `claims`, signed with this key (as the tests' stub signs, google-stub.ts): an admin lane's
   * console step-up (admin-lane-worker.ts, D894), in the lane's thread only. Never logged or answered.
   */
  async sign(claims: Record<string, unknown>): Promise<string> {
    const enc = (o: unknown) => base64UrlEncode(utf8(JSON.stringify(o)));
    const input = `${enc({ alg: 'RS256', kid: this.kid, typ: 'JWT' })}.${enc(claims)}`;
    const sig = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', this.pair.privateKey, utf8(input)));
    return `${input}.${base64UrlEncode(sig)}`;
  }

  /** Google's answer for `url`, or null when it isn't one of Google's endpoints. */
  async answer(url: string, init: RequestInit | undefined): Promise<Response | null> {
    const bare = url.split('?')[0];
    if (bare === GOOGLE_CERTS_URL) return json(200, await this.jwks());
    if (bare === GOOGLE_TOKENINFO_URL) {
      const token = new URLSearchParams(typeof init?.body === 'string' ? init.body : '').get('access_token') ?? new URL(url).searchParams.get('access_token') ?? '';
      const a = tokeninfoAnswer(token, this.revoked);
      return json(a.status, a.body);
    }
    if (bare === GOOGLE_USERINFO_URL) {
      const auth = new Headers(init?.headers).get('authorization') ?? '';
      const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
      const g = readAccessToken(token);
      if (!g || this.revoked.has(token)) return json(401, { error: 'invalid_token' });
      return json(200, { sub: g.sub, ...(g.email ? { email: g.email, email_verified: g.emailVerified } : {}), ...(g.hd ? { hd: g.hd } : {}) });
    }
    if (bare === GOOGLE_REVOKE_URL) {
      const token = new URLSearchParams(typeof init?.body === 'string' ? init.body : '').get('token') ?? '';
      this.revoked.add(token);
      return json(200, {});
    }
    return null;
  }

  /** Answers Google's endpoints in this process (the Workers' `fetch`); everything else goes out as before. */
  install(): void {
    const real = globalThis.fetch.bind(globalThis);
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.startsWith('https://www.googleapis.com/') || url.startsWith('https://oauth2.googleapis.com/') || url.startsWith('https://openidconnect.googleapis.com/')) {
        let body = init;
        if (typeof input !== 'string' && !(input instanceof URL)) {
          body = { method: input.method, headers: input.headers, body: init?.body ?? (input.method === 'GET' ? undefined : await input.text()) };
        }
        const r = await this.answer(url, body);
        if (r) return r;
        return json(404, { error: 'not_found' });
      }
      // The mainnet demo's live prices: never the real CoinGecko from a test (coingeckoAnswer).
      if (url.startsWith('https://pro-api.coingecko.com/') || url.startsWith('https://api.coingecko.com/')) return coingeckoAnswer();
      return real(input, init);
    }) as typeof fetch;
  }
}
