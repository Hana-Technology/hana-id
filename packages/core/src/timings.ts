// Per-stage timings for pk_test_ apps (apps/smoke, docs/operations.md "Logs and latency"). Durations in ms, never
// timestamps: each one is measured within one page's clock (performance.now) or by the API, then passed on as a
// duration, so no two clocks are ever compared. They carry no secrets: names and numbers only.
//
// A login's or an unlock's timings are one flat record. The STAGES of each list follow one another and add up to the
// partner page's total once the page adds `other` (its total minus their sum: the page's own event handling, and any
// gap the stages don't cover). The DETAILS are not added: they break a stage down (the API's own phases of a request
// inside the request's round trip) or overlap others (`scopeCheck` runs while the user is at Google).
//
// pk_live_ apps never get any of it: the vault, the login popup, the partner client and the API each add timings only
// for a pk_test_ key.

/** Login stages in order (the partner client's, the vault's, the login popup's), summing with `other` to the total. */
export const LOGIN_TIMING_STAGES = [
  // Partner client: window.open of the login popup, and waiting for the vault's handshake before hana_login is sent.
  'open',
  'wait',
  // Vault: GET /v1/app (normally already answered: the vault asks right after `ready`), the session key and nonce, the
  // popup's hello.
  'app',
  'keygen',
  'popup',
  // Login popup (/login): its checks of the vault's message (the pinned signer, the nonce) and storing the relay key,
  // until it shows the method chooser or navigates on. No API call (D77).
  'authCheck',
  // Login popup (/login), only when it shows the method chooser (an app with email): the user choosing, chooser shown
  // → click. A Google-only app's login never has it.
  'choose',
  // Passkey sign-in only (piece 6), the sign-in window (/login): the device's passkey sheets, each from the click that
  // opened one to the device's answer (the person at Face ID, Touch ID, Windows Hello or a PIN), added up over the
  // sign-in's prompts (a sign-up's two, a try again). A Google or email sign-in never has it, even after a passkey
  // prompt the person closed (the window reports it only beside a passkey's answer).
  'passkeyPrompt',
  // Email login only, the email step (/login/email), each a sum on that page's clock: `emailLoad` its navigation (the
  // chooser's click → the address screen), `emailEntry` the user typing the address, `emailStart` the issuer's `start`
  // (and any `resend`) round trips, `emailCode` the wait for the code (the mail's delivery and the user typing it),
  // `emailVerify` the `verify` round trips and encrypting the token, up to the relay POST. `emailRelay` is the
  // residual of the vault's hello → token once those and the relay's own part are taken out: the relay's network
  // legs (the page's POST upstream, the vault's read downstream) and any gap between the measured parts. An email
  // login has no `google` stage.
  'emailLoad',
  'emailEntry',
  'emailStart',
  'emailCode',
  'emailVerify',
  'emailRelay',
  // The residual of the vault's hello → token time once the popup's and the relay's own parts are taken out: the
  // user at Google and Google's pages, plus the relay's network legs, which no single clock sees (the callback's
  // CORS preflight and POST upstream, the vault's read response downstream: about 1.5 API round trips).
  'google',
  // Passkey sign-in only (piece 6): the same residual for a passkey's answer, in place of `google` (the two never meet
  // in one record): the person at the chooser and on the window's passkey screens, and the relay's network legs, once
  // the window's own parts (`authCheck`, `choose`, `passkeyPrompt`) and the relay's (`relayHeld`) are taken out. The
  // vault's check of the answer (both NEAR providers, the proof) falls in `verify`, with any screen it led to.
  'passkey',
  // Callback page (/login/callback), the load that brought Google's first answer when the sign-in asks Google twice
  // (token_first, D270: the access token first, then the ID token), on that load's own clock and carried to the next
  // load in the sign-in's stored entry (D994): `firstLoad` from the navigation's start to the page's script running
  // (Google's redirect hops, the auth page Worker's response, the script's load); `firstPrep` from there until the next
  // request's entry is stored (Google's tokeninfo and the write to follow-up slot 1). A sign-in with one Google answer
  // has neither. The marks in that page (`hana-signin:*`, auth/callback-page.ts) split `firstPrep` further.
  'firstLoad',
  'firstPrep',
  // Callback page (/login/callback), from its own navigation timing: Google's redirect hops before the callback is
  // fetched, the auth page Worker's response (DNS, TLS, the Worker, the HTML), parsing and loading the callback
  // script, then taking the relay key and encrypting Google's answer, up to the relay POST.
  'callbackRedirect',
  'callbackFetch',
  'callbackBoot',
  'callbackPrep',
  // API: the time the token sat in the relay slot before the vault's read answered (about 0 while the vault
  // long-polls; more when its poll was between requests).
  'relayHeld',
  // Vault: `verify` the token check (with Google's JWKS fetch when it isn't cached: since D979 that fetch starts while
  // the user is at Google, so only what is left of it when the token arrives falls here) and, for a Google sign-in in
  // an app with email login, google-match at the email issuer and any screen it leads to (not for a sign-in that goes
  // ahead without waiting for it, D995: a returning Google user whose own opened wallet both NEAR providers confirm:
  // then only the wait for the two providers' answer falls here, `standing`) (slot 1's read of the access
  // token runs beside the token check, inside this stage, D979; and the path reads below start beside google-match,
  // D980: the part of them done by then is hidden in this stage, only what is left falls in `chain`; laps between
  // marks, so nothing is counted twice or negative);
  // `scopeWait` the wait for the registry scope check; `chain` everything from there to the CKD answer: the reads that
  // choose the path (`get_identity`, and for a member, a changed pin or a link made now, the same path confirmed on
  // both NEAR providers side by side, D263, so the slower provider sets the pace), a member's notice and its answer,
  // the pin read, the app key and signature (`chainPrep`), then POST /v1/login with any recovery (`loginRtt` is that
  // call alone, so `chain − loginRtt` is the part before it); `decrypt` CKD decryption and derivation; `finish`
  // switching to the new session. The share and record (POST /v1/vault/shares, IndexedDB) are made after the reply
  // (D79), so no stage covers them: their server time is in the API's request log.
  'verify',
  'scopeWait',
  'chain',
  'decrypt',
  'finish',
  // Partner client: the port round trip around the vault's own time (postMessage both ways, event-loop queueing).
  'port',
] as const;

/** Login details: parts of a stage, or overlapped with the stages. Not added to the total. */
export const LOGIN_TIMING_DETAILS = [
  /**
   * Inside `app`: the GET /v1/app request the login waited for, on the vault's clock (it may have started before the
   * login, so it can be longer than `app`), and the API's own total and phases: `Gate` (the app row and the IP
   * limiter), `Settings` (the settings and login-methods rows), `Chain` (the registry views, `get_scope` and
   * `get_config` side by side since D979 for an app without a web client of its own, `get_config` used and waited
   * on only for a shared client; read side by side with the settings).
   */
  'appRtt',
  'appServer',
  'appServerGate',
  'appServerSettings',
  'appServerChain',
  /** The registry view of the app's scope (overlapped: started at `app`, waited for at `scopeWait`). */
  'scopeCheck',
  /**
   * Inside `verify`, a Google sign-in in an app with email login (D994): `accessRead` what was left of follow-up slot
   * 1's read (the access token) once the ID token was checked; `matchRtt` the email issuer's google-match as the
   * browser sees it (every attempt's round trip added up, without the waits between retries). For a new wallet while one
   * wallet per person is on, the match runs beside `chain` instead, and is reported when it had answered by its end.
   */
  'accessRead',
  'matchRtt',
  /**
   * D995 (sign-in step 4), a Google sign-in of an app with email login only. `standing`: inside `verify`, from asking
   * both NEAR providers where the identity stands to the decision (go ahead without waiting for google-match, or wait
   * for it as before). `matchLate`: the background google-match of a sign-in that went ahead, from its start to its
   * answer (overlapped with the stages after `verify`; absent when it hadn't answered when the sign-in was reported,
   * or failed).
   */
  'standing',
  'matchLate',
  /** Inside `chain`: the BLS app key and the counter-1 signature. */
  'chainPrep',
  /** Inside `chain`: POST /v1/login on the vault's clock (the successful attempt), and the API's own total and phases. */
  'loginRtt',
  'loginServer',
  'loginServerGate',
  'loginServerChecks',
  'loginServerRelay',
  'loginServerBroadcast',
  'loginServerWait',
  /**
   * Quiet sign-in (D1009, decision 6): from the sign-in window leaving to the vault's reply, on the vault's clock: how
   * long the person waited with no window in front of them (what the card's slow notice is set from). Overlapped with
   * the stages from `chain` on; absent when the window stayed until the end. The port's record was full before it
   * (TIMINGS_MAX_KEYS), so it is one of LOGIN_TIMING_IF_ROOM: added with `timingIfRoom`, never past the limit.
   */
  'loading',
  /**
   * Instant sign-in (D1088): from the sign-in's answer reaching the vault (the start of `verify`: a token, or a
   * passkey's answer) to the early check's result for a returning wallet let through at the chain step (the moment an
   * opted-in page may get `unconfirmedAddresses`: only its confirmed chains, and only with the app's setting on), on
   * the vault's clock. Overlapped with `verify`, `scopeWait` and `chain`; absent when nothing was let through before
   * the key (instant sign-in off, a first sign-in, no record, a check that failed or came too late). One of
   * LOGIN_TIMING_IF_ROOM: never past the port's limit.
   */
  'early',
  /**
   * D1152, a passkey sign-in only: how long before the end of the vault's own passkey check (`verify`) its early lookup
   * was sent (it leaves with the answer and is held until the check passes), on the vault's clock: the lookup's overlap
   * with the check. Present only when the early part took that held lookup (not for a retried answer, an RS256 passkey,
   * a removal waiting, or instant sign-in off). One of LOGIN_TIMING_IF_ROOM: never past the port's limit.
   */
  'earlyLead',
  /** The vault's own time, hana_login received → reply sent (the partner client takes it from its round trip). */
  'vault',
] as const;

/** Unlock stages in order (a page load restoring the wallet), summing with `other` to createHana → ready. */
export const UNLOCK_TIMING_STAGES = [
  // Partner client: createHana until the iframe is in the document (waits for <body> when run in <head>).
  'mount',
  // Partner client, only when the first frame didn't answer in time and the SDK put in a new one (one retry): the
  // first frame's insertion → the second's. The stages after it are the second frame's.
  'retry',
  // The vault iframe's navigation start, as far as the partner sees it: frame load minus the vault's own parts below.
  'frameStart',
  // Vault document, from its navigation timing: request to the vault page Worker (DNS, TLS, D1 reads, the HTML),
  // parsing and loading vault.js, reading the inlined config and constructing the vault, then the rest of the load.
  'vaultFetch',
  'vaultScript',
  'vaultConfig',
  'vaultLoad',
  // Vault, after the hello: open IndexedDB, read the record (and its lock), sign and POST /v1/vault/unlock, write the
  // new counter, unwrap K_s and decrypt PRK, derive and check the addresses (and the consent), then reply `ready`.
  'store',
  'record',
  'unlock',
  'counter',
  'unwrap',
  'addresses',
  // Partner client: the hello → ready round trip around the vault's own time.
  'port',
] as const;

export const UNLOCK_TIMING_DETAILS = [
  /**
   * Inside `unlock`: POST /v1/vault/unlock on the vault's clock, and the API's own total and phases: `Gate` (the app,
   * cached per isolate, and the IP, app and share limiters), `Share` (the KEK, the share and settings rows),
   * `Advance` (the counter update).
   */
  'unlockRtt',
  'unlockServer',
  'unlockServerGate',
  'unlockServerShare',
  'unlockServerAdvance',
  /** The vault's own time, hello received → ready sent. */
  'vault',
] as const;

/**
 * The login stages only a passkey sign-in has. A passkey sign-in never has any of LOGIN_TIMING_NOT_PASSKEY,
 * and no other sign-in has these, so each kind of record fits the port's limit (test/timings.test.ts) though all the
 * names together would not.
 */
export const LOGIN_TIMING_PASSKEY_ONLY: readonly (typeof LOGIN_TIMING_STAGES)[number][] = Object.freeze(['passkeyPrompt', 'passkey']);
/** The login stages and details a passkey sign-in never has: Google's and the callback page's, and the email step's. */
export const LOGIN_TIMING_NOT_PASSKEY: readonly string[] = Object.freeze([
  'emailLoad',
  'emailEntry',
  'emailStart',
  'emailCode',
  'emailVerify',
  'emailRelay',
  'google',
  'firstLoad',
  'firstPrep',
  'callbackRedirect',
  'callbackFetch',
  'callbackBoot',
  'callbackPrep',
  'accessRead',
  'matchRtt',
  'standing',
  'matchLate',
]);

/** At most this many entries in one timings record (the port's limit). */
export const TIMINGS_MAX_KEYS = 48;
/**
 * The login details that are added only while the record has room. Every other stage and detail fits one port record
 * together (test/timings.test.ts); these come on top, so they are left out of a record that is already full rather
 * than make it one a released SDK refuses (its `isTimings` has the same limit, and a refused record fails the reply).
 */
export const LOGIN_TIMING_IF_ROOM: readonly (typeof LOGIN_TIMING_DETAILS)[number][] = ['loading', 'early', 'earlyLead'];
/**
 * Instant sign-in's lookup (POST /v1/wallets/lookup), a pk_test_ app's sign-in only, when the early check's lookup
 * answered with a wallet: `lookupRtt` its round trip on the vault's clock (the request alone, not its signing), and the
 * API's own total and phases: `Gate` (the app and its origins), `Limits` (the per-IP limit), `Token` (the token's or
 * the passkey proof's check), `Budgets` (5b's chain reads and the lookup's budgets), `Chain` (NEAR `get_identity`),
 * `Reads` (D1's wallet rows), `Insert` (the `wallet_lookups` row). Overlapped with `verify` and `chain` (the lookup runs
 * beside the sign-in), so never added to the total; absent for a lookup that answered `{known: false}`. The port's
 * record had no room left for them (TIMINGS_MAX_KEYS): the entries supplied are added as one group, all of them or
 * none, only while the record has room for every one (`timingGroupIfRoom`).
 */
export const LOGIN_TIMING_LOOKUP = [
  'lookupRtt',
  'lookupServer',
  'lookupServerGate',
  'lookupServerLimits',
  'lookupServerToken',
  'lookupServerBudgets',
  'lookupServerChain',
  'lookupServerReads',
  'lookupServerInsert',
] as const;
export type LookupTimingName = (typeof LOGIN_TIMING_LOOKUP)[number];

/**
 * `record` with every entry of `group` (of the entries supplied) added if the record has room for all of the new ones
 * (entries it has already are replaced, not counted twice); else `record` as it is. The entries supplied are never
 * added in part: a part would be misread.
 */
export function timingGroupIfRoom(record: Record<string, number>, group: Partial<Record<LookupTimingName, number>>): Record<string, number> {
  const entries = Object.entries(group).filter(([k, ms]) => (LOGIN_TIMING_LOOKUP as readonly string[]).includes(k) && typeof ms === 'number' && Number.isFinite(ms) && ms >= 0);
  if (entries.length === 0) return record;
  const added = entries.filter(([k]) => !(k in record)).length;
  if (Object.keys(record).length + added > TIMINGS_MAX_KEYS) return record;
  return { ...record, ...Object.fromEntries(entries) };
}

/** `record` with `name: ms` added if it has room for one more entry (or has the entry already); else `record` as it is. */
export function timingIfRoom(record: Record<string, number>, name: (typeof LOGIN_TIMING_IF_ROOM)[number], ms: number): Record<string, number> {
  if (!(name in record) && Object.keys(record).length >= TIMINGS_MAX_KEYS) return record;
  return { ...record, [name]: ms };
}
const KEY = /^[a-zA-Z]{1,32}$/u;

/** A timings record: at most TIMINGS_MAX_KEYS entries of a letters-only name and a finite ms ≥ 0. */
export function isTimings(v: unknown): v is Record<string, number> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const entries = Object.entries(v as Record<string, unknown>);
  return entries.length <= TIMINGS_MAX_KEYS && entries.every(([k, ms]) => KEY.test(k) && typeof ms === 'number' && Number.isFinite(ms) && ms >= 0);
}

/** The sum of the `stages` present in `timings`. */
export function stageSum(timings: Readonly<Record<string, number>>, stages: readonly string[]): number {
  let sum = 0;
  for (const s of stages) {
    const ms = timings[s];
    if (typeof ms === 'number' && Number.isFinite(ms)) sum += ms;
  }
  return sum;
}

/**
 * `timings` plus `other`: `totalMs` minus the stages' sum. When the stages overshoot the total (rounding, or a stage
 * measured on a slower clock), `other` is 0 and the overshoot is reported as `overrun`, so the stages and `other` still
 * describe the run honestly.
 */
export function withOther(timings: Readonly<Record<string, number>>, stages: readonly string[], totalMs: number): Record<string, number> {
  const rest = totalMs - stageSum(timings, stages);
  const out: Record<string, number> = { ...timings, other: Math.max(0, rest) };
  if (rest < 0) out.overrun = -rest;
  return out;
}

/** The API's `timings` on a pk_test_ app's response: its own total and per-phase ms. */
export interface ServerTimings {
  totalMs: number;
  phases: Record<string, number>;
}

export const isServerTimings = (v: unknown): v is ServerTimings =>
  typeof v === 'object' &&
  v !== null &&
  !Array.isArray(v) &&
  Object.keys(v).length === 2 &&
  typeof (v as ServerTimings).totalMs === 'number' &&
  Number.isFinite((v as ServerTimings).totalMs) &&
  (v as ServerTimings).totalMs >= 0 &&
  isTimings((v as ServerTimings).phases);
