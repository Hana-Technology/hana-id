// Sign-in first, email permission second (D1057): on a browser that has signed in here before, a Google sign-in asks
// Google for the openid-only ID token first and the email permission second, silently, while the wallet loads (the
// `second_request` order, D254, chosen per sign-in). A browser that hasn't keeps today's token_first order (D270).
//
// The marker ("this browser has signed in here before") is one entry per Google client id in the auth origin's
// `localStorage` (the sign-in window is top-level, so first-party): `{v: 1, at}` (the last time a silent Google request
// answered in this browser for this client) or `{v: 1, nb}` (not before: the swapped order's silent email request
// failed, so this browser stays on today's order until then). It holds no `sub`, no address, no token and no hash of
// either. It is set by a silent success (token_first's silent ID request without D273's retry, or the swapped order's
// silent email request), refreshed by each, ignored after MARKER_LIFE_MS, and turned into a "not before" when the
// swapped order's silent email request gives no email permission: for NOT_BEFORE_MS when Google needs the user or
// refuses (SILENT_ERRORS, Google's own `access_denied`), for PAUSE_MS on any other answer (a `server_error`, a
// `temporarily_unavailable`, an `invalid_request`, a malformed one), so a transient error costs a day and a lasting
// one can't repeat on every sign-in. Missing, unreadable, malformed, another version, a time in the future, storage
// that throws: no marker (today's order).
//
// SIGNIN_FIRST_FOR_RETURNING is the switch, a code constant (D1057 answer 2): with it off the pages neither read nor
// write the marker, so every sign-in is today's token_first. The pages take it as a dependency (`signinFirst`), so the
// tests run both; this constant is only the default. It is on since the go-live steps in docs/operations.md "Sign-in
// first, email permission second" (D1057 answer 4); switching it off again is the same one-line change.

/**
 * Whether a returning browser signs in first and asks for the email permission second (D1057). Changed only by a
 * reviewed one-line change, after the go-live steps (the spike's legs B, C and D re-run, a security review, the Tech
 * Lead's confirmation).
 */
export const SIGNIN_FIRST_FOR_RETURNING: boolean = true;

/** The marker's `localStorage` key, before the Google client id. */
export const MARKER_PREFIX = 'hana.signin-first.';
/** How long a silent success counts (Safari may drop the entry sooner after 7 idle days: harmless). */
export const MARKER_LIFE_MS = 30 * 24 * 60 * 60_000;
/** How long Google needing the user for the swapped order's silent email request keeps this browser on today's order. */
export const NOT_BEFORE_MS = 30 * 24 * 60 * 60_000;
/**
 * How long any other answer to that request that gives no email permission keeps this browser on today's order: an
 * error outside SILENT_ERRORS, but also a malformed answer or an ID token where an access token was asked. A day: a
 * transient Google error is over well before then, and today's order costs only its ~1.2 s on this browser's sign-ins
 * until then; a lasting one (an `invalid_request`) repeats at most once a day per browser, not on every sign-in, and
 * an identity with no wallet that met it signs in on its next try.
 */
export const PAUSE_MS = 24 * 60 * 60_000;
/** A marker time this far past the device's clock is malformed (a clock moved back by more is no marker). */
const FUTURE_SLACK_MS = 24 * 60 * 60_000;
/** A Google client id as the pages accept one in a key (`<digits>-<id>.apps.googleusercontent.com`, or a test id). */
const CLIENT_ID = /^[A-Za-z0-9._-]{1,256}$/u;

type Marker = { v: 1; at: number } | { v: 1; nb: number };

const keyFor = (clientId: string): string | null => (CLIENT_ID.test(clientId) ? MARKER_PREFIX + clientId : null);

function read(storage: Storage | null, clientId: string): Marker | null {
  const key = keyFor(clientId);
  if (!storage || !key) return null;
  try {
    const v: unknown = JSON.parse(storage.getItem(key) ?? 'null');
    if (typeof v !== 'object' || v === null || Array.isArray(v)) return null;
    const o = v as Record<string, unknown>;
    const keys = Object.keys(o).sort();
    if (o.v !== 1 || keys.length !== 2) return null;
    if (keys[0] === 'at' && Number.isSafeInteger(o.at) && (o.at as number) >= 0) return { v: 1, at: o.at as number };
    if (keys[0] === 'nb' && Number.isSafeInteger(o.nb) && (o.nb as number) >= 0) return { v: 1, nb: o.nb as number };
    return null;
  } catch {
    return null;
  }
}

function write(storage: Storage | null, clientId: string, marker: Marker): void {
  const key = keyFor(clientId);
  if (!storage || !key) return;
  try {
    storage.setItem(key, JSON.stringify(marker));
  } catch {
    // No marker: the next sign-in is today's order.
  }
}

/** Whether this browser has signed in here before for `clientId` (a fresh success, no "not before" in force). */
export function isReturning(storage: Storage | null, clientId: string, now: number): boolean {
  const m = read(storage, clientId);
  if (!m || !('at' in m)) return false;
  return m.at <= now + FUTURE_SLACK_MS && now - m.at <= MARKER_LIFE_MS;
}

/** A silent Google request answered for `clientId`: the marker is set or refreshed, unless a "not before" holds. */
export function markReturning(storage: Storage | null, clientId: string, now: number): void {
  const m = read(storage, clientId);
  if (m && 'nb' in m && now < m.nb && m.nb <= now + NOT_BEFORE_MS + FUTURE_SLACK_MS) return;
  write(storage, clientId, { v: 1, at: now });
}

/** Google needed the user for the swapped order's silent email request: back to today's order for NOT_BEFORE_MS. */
export function clearReturning(storage: Storage | null, clientId: string, now: number): void {
  write(storage, clientId, { v: 1, nb: now + NOT_BEFORE_MS });
}

/**
 * Any other failed answer to the swapped order's silent email request: back to today's order for PAUSE_MS. A longer
 * "not before" already in force (Google needed the user in another tab) is kept.
 */
export function pauseReturning(storage: Storage | null, clientId: string, now: number): void {
  const m = read(storage, clientId);
  // Not atomic across tabs: another tab's 30-day "not before" written between this read and the write below is
  // replaced by this day's. The cost is one extra silent attempt after a day (Google needing the user then writes the
  // 30 days again), never a wider rule.
  if (m && 'nb' in m && m.nb > now + PAUSE_MS && m.nb <= now + NOT_BEFORE_MS + FUTURE_SLACK_MS) return;
  write(storage, clientId, { v: 1, nb: now + PAUSE_MS });
}

/** The auth origin's `localStorage`, or null when the browser refuses it (then: no marker). */
export function markerStorage(win: unknown): Storage | null {
  try {
    return (win as { localStorage?: Storage }).localStorage ?? null;
  } catch {
    return null;
  }
}
