// The one shape a NEAR provider's origin may take in a page's CSP (no imports: the CSP builders load it at build time).

/**
 * A plain origin as a CSP source may name it: http(s), lowercase DNS labels or a bracketed IPv6 address, an optional
 * port (the API's SAFE_ORIGIN_RE). A spare whose origin isn't one (a `*`, a `;`) is never asked nor listed.
 */
export const SAFE_NEAR_ORIGIN_RE = /^https?:\/\/(\[[0-9a-f:.]+\]|[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*)(:\d{1,5})?$/u;
