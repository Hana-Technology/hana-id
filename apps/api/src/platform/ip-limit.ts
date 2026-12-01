// The platform API's per-IP flood brake (D943): every request under /v1/platform, counted on a Workers Rate Limiting
// binding (`ratelimits`) before anything else is done for it (no body read, no D1 read, no Durable Object, no signature
// work), so a flood from one address costs one Worker invocation and one binding call a request. It stands in for the
// Cloudflare zone rule (`starts_with(http.request.uri.path, "/v1/platform")`, by IP, 100 per 10 s, Block 10 s) while
// the API is served from `workers.dev`, which has no zone and so no WAF rules; the zone rule is added on a custom
// domain, before mainnet.
//
// Cloudflare's own words (developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/, read 2026-12-01): "The
// Rate Limiting API provides an approximate limit. Counts are eventually consistent: each check uses a local count, and
// updates reach other running instances in the background. Requests can exceed your configured limit before those
// updates arrive." And: limits "are local to the Cloudflare location that your Worker runs in … These counts do not
// combine into one worldwide limit." So the effective limit across locations is higher and a burst can briefly
// overshoot. A flood brake, not a quota: the exact quotas stay the per-key windows and buckets on the RateLimiter
// object after it. (Cloudflare also advises against IP keys, which "can be shared by many users": the shared-egress
// caution in docs/api.md.) Kept free of Workers imports: scripts/gen-wrangler.ts writes these bindings into every env's
// wrangler config.

/** Requests per IP subject per period, every platform route together (the zone rule's numbers). */
export const PLATFORM_IP_REQUESTS = 100;
/**
 * The self-revoke's own allowance per IP subject per period, asked only once the brake above has refused a
 * `POST /v1/platform/credential/revoke`: a neighbour on a shared egress address (or the network's own runaway loop of
 * ordinary calls) can't hold its stop back. Anyone sending self-revokes from that address can fill it too.
 */
export const PLATFORM_IP_REVOKES = 20;
/** The bindings' period, in seconds (Cloudflare allows 10 or 60); also the `retry-after` of their refusals. */
export const PLATFORM_IP_PERIOD_S = 10;

export type PlatformLimitBinding = 'PLATFORM_IP_LIMIT' | 'PLATFORM_REVOKE_IP_LIMIT';

/**
 * The `ratelimits` entries. A `namespace_id` is account-wide (vault/limits.ts uses 95001, 95002, 95005 and 95006;
 * identity/limits.ts 95003 and 95004; the console Worker 95101), so these ids are reserved for this API, and every key
 * starts with the env name.
 */
export const PLATFORM_RATE_LIMITS: readonly { name: PlatformLimitBinding; namespace_id: string; simple: { limit: number; period: 10 | 60 } }[] = [
  { name: 'PLATFORM_IP_LIMIT', namespace_id: '95007', simple: { limit: PLATFORM_IP_REQUESTS, period: PLATFORM_IP_PERIOD_S } },
  { name: 'PLATFORM_REVOKE_IP_LIMIT', namespace_id: '95008', simple: { limit: PLATFORM_IP_REVOKES, period: PLATFORM_IP_PERIOD_S } },
];

/**
 * The brake's subject: the platform's IP subject, except that every `other:*` one (a missing or malformed
 * `cf-connecting-ip`) is the one shared `other`, so a distinct garbage value can't open a fresh window each time.
 * (Check 1's failure window keeps `other:<value>`; Cloudflare sets the header, D943.)
 */
export const brakeSubject = (subject: string): string => (subject.startsWith('other:') ? 'other' : subject);

/**
 * Keys of the two windows: env and the platform's IP subject (request.ts `platformIpSubject`: IPv4 by address, IPv6 by
 * /48, as the platform's per-IP failure window counts it). Never a key id: nothing a caller chooses opens a new window.
 */
export const platformIpKey = (envName: string, subject: string): string => `${envName}:platform-ip:${subject}`;
export const platformRevokeIpKey = (envName: string, subject: string): string => `${envName}:platform-revoke-ip:${subject}`;
