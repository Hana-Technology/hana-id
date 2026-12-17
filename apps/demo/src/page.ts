// The demo page: a partner app on @hana-id/web, written the way docs/integration.md tells partners to integrate.
// createHana once per page, login() synchronously in the click handler, signing through hana.ethereum (EIP-1193),
// hana.stellar and hana.near (the NEAR card, near-card.ts), export and logout through the client. The page holds nothing secret. It sees addresses, status, expiry,
// persistence, the signatures the user approves and, for pk_test_ apps, the login's per-stage timings.
//
// The client is injected (startDemo), so the tests drive the page against a fake one.
import { evmChainInfo } from '@hana-id/core';
import type { HanaAddresses, HanaClient, HanaConfig, HanaStatus } from '@hana-id/web';
import type { DemoConfig } from './config.ts';
import { type ErrorRecord, type LoginTiming, diagnosticsJson } from './diagnostics.ts';
import { type DemoAction, SignedOutMeanwhile, errorInfo, isSignedOut, plainMessage, sdkUserMessage } from './errors.ts';
import { type GasFreeCard, refusalTransaction, startGasFreeCard } from './gas-free-card.ts';
import { type NearCard, startNearCard } from './near-card.ts';
import type { FetchLike } from './near.ts';
import { TEST_MESSAGE, shorten, testEvmTransaction, utf8Hex } from './requests.ts';
import { type ResultFact, resultItem } from './result.ts';
import { type Timers, type ToastTone, createToaster } from './toast.ts';

/** The part of the partner client the page uses. */
export type DemoClient = Pick<
  HanaClient,
  | 'ready'
  | 'status'
  | 'addresses'
  | 'expiresAtMs'
  | 'supportId'
  | 'persistence'
  | 'warning'
  | 'lastLogin'
  | 'unconfirmedAddresses'
  | 'walletLoading'
  | 'walletReady'
  | 'vaultOrigin'
  | 'login'
  | 'cancelLogin'
  | 'logout'
  | 'exportKey'
  | 'revokeOtherDevices'
  | 'getIdentityToken'
  | 'requestEmailSharing'
  | 'on'
  | 'stellar'
  | 'ethereum'
  | 'near'
  | 'evm'
  | 'prepareApproval'
>;

export interface DemoDeps {
  config: DemoConfig;
  /** createHana. */
  createClient(config: HanaConfig): DemoClient;
  sdkVersion: string;
  /** Monotonic ms (performance.now). */
  now?: () => number;
  /** Wall-clock ms (Date.now). */
  clock?: () => number;
  copy?: (text: string) => Promise<void>;
  /** The page's own fetch, for the NEAR card's reads from the env's NEAR RPC. */
  fetch?: FetchLike;
  random?: (n: number) => Uint8Array;
  sleep?: (ms: number) => Promise<void>;
  /** The toasts' timers (setTimeout and performance.now by default). */
  timers?: Timers;
  /**
   * Whether the page's app offers passkey sign-in (`appOffersPasskey` against the env's API by default). Asked only
   * with the env's passkey block.
   */
  offersPasskey?: () => Promise<boolean>;
}

/**
 * Whether the app behind `publishableKey` offers passkey sign-in (D1068 point 1): `GET /v1/app`'s `loginMethods`, which
 * names `passkey` only where the API's `PASSKEYS` is on, the app's `login_methods` has it and its scope's passkey
 * client is in force. The env's passkey block alone shows nothing: the public demo's app stays Google and email. Any
 * failure reads as no.
 */
export async function appOffersPasskey(apiUrl: string, publishableKey: string, fetchFn: FetchLike): Promise<boolean> {
  try {
    const res = await fetchFn(new URL('/v1/app', apiUrl).href, {
      method: 'GET',
      headers: { 'x-hana-key': publishableKey },
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
    });
    if (!res.ok) return false;
    const body: unknown = await res.json();
    const methods = typeof body === 'object' && body !== null ? (body as { loginMethods?: unknown }).loginMethods : undefined;
    return Array.isArray(methods) && methods.includes('passkey');
  } catch {
    return false;
  }
}

/**
 * The Login timings table's columns: the vault's login stages, in order (@hana-id/core timings.ts), with the sign-in
 * step as one column (`signIn`). Others the vault adds are listed after them.
 */
export const STAGES = ['app', 'popup', 'signIn', 'verify', 'chain', 'decrypt'] as const;
/** An email login's own stages (timings.ts): the user's and the issuer's part, summed in the sign-in column. */
export const EMAIL_SIGN_IN_STAGES = ['emailEntry', 'emailStart', 'emailCode', 'emailVerify'] as const;
/** The chains' names in the unconfirmed list: the sign-in window's own (one name for each chain in what users see). */
const UNCONFIRMED_CHAIN = { stellar: 'Stellar', evm: 'Ethereum-style', near: 'NEAR' } as const;
const EMAIL_LABELS: Record<(typeof EMAIL_SIGN_IN_STAGES)[number], string> = { emailEntry: 'address', emailStart: 'code request', emailCode: 'code wait', emailVerify: 'verify' };

/** Which method a login's stages came from: an email login has the email step's stages, a Google one `google`. */
export function loginMethodOf(stages: Readonly<Record<string, number>>): 'google' | 'email' {
  return EMAIL_SIGN_IN_STAGES.some((k) => k in stages) || 'emailRelay' in stages ? 'email' : 'google';
}

/** The sign-in column: Google's pages (`google`), or the email step's address, code request, code wait and verify. */
export function signInMs(stages: Readonly<Record<string, number>>): number | undefined {
  if (loginMethodOf(stages) === 'google') return stages.google;
  return EMAIL_SIGN_IN_STAGES.reduce((sum, k) => sum + (stages[k] ?? 0), 0);
}

/**
 * The one line the page says about a wallet that is still loading: in the addresses list, and on a button whose
 * action waits for the wallet. Journear's own words for it (the card and the approval window say the same).
 */
export const ALMOST_READY = 'Almost ready…';
/** D1148: the pill's mark on an early (not yet confirmed) address: `0x3Ab7…a5fd · loading`. */
export const EARLY_MARK = ' · loading';
/** A sign-in that failed after its window closed: Journear's card's own words. */
export const SIGNIN_FAILED = 'Sign-in didn’t finish.';

/** The wallet a waiting action was waiting for never came (the sign-in ended): the sign-in's own message says why. */
export class WalletGone extends Error {
  constructor(readonly why: unknown) {
    super('The sign-in ended before the wallet was ready');
  }
}

/** The vault's (`unknown_outcome`) and the API's (`outcome_unknown`, the relayer may have broadcast) "can't tell". */
const OUTCOME_UNKNOWN: ReadonlySet<unknown> = new Set(['unknown_outcome', 'outcome_unknown']);

/**
 * A failure that says the request may have reached the chain (D1029): an action Journear sent (`data.transactionHash`)
 * or whose outcome it couldn't tell (`unknown_outcome`, `outcome_unknown`). Shown even after the page's own sign-out,
 * in the SDK's words.
 */
export function mayHaveGoneThrough(e: unknown): boolean {
  const { code, reason } = errorInfo(e);
  return refusalTransaction(e) !== null || OUTCOME_UNKNOWN.has(reason) || OUTCOME_UNKNOWN.has(code);
}

/**
 * How long *Sign out* waits for what a request still does after its window answered (a NEAR send) before it is
 * clickable anyway (D1029). A send that is still running then may go through: the card says so after the sign-out.
 */
export const SEND_WAIT_MS = 30_000;

/** How a request takes part in the one-request-at-a-time rule. */
export interface RunOptions {
  /**
   * It asks the person in a Journear window (an approval, the export window, the email sheet): *Sign out* stays
   * clickable until the window has answered (D1029; `answered()`).
   */
  window?: boolean;
}

/** D889: Stellar's test network on a label, as the approval window names it ("Stellar (test network)" there). */
export const STELLAR_NETWORK_LABEL = 'Stellar test network';

const PROGRESS: Record<string, string> = {
  popup_connected: 'The Journear sign-in window is open.',
  google: 'Choose your Google account in the sign-in window…',
  // A passkey (SDK 0.8.0): the sign-in window's own words while the device asks (D1027, W2).
  passkey: 'Use your passkey.',
  token: 'Google sign-in done. Checking it…',
  chain: 'Creating your wallet key on NEAR’s test network (a few seconds)…',
  // Instant sign-in (D982): the sign-in window's own words for the same wait.
  wallet_found: 'Loading your wallet…',
  wallet_new: 'Creating your wallet…',
  key_pending: 'Google just rotated its signing key; Journear Passport is activating it. Retrying in up to 30 seconds…',
  done: 'Done.',
};

function el<T extends HTMLElement = HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing #${id}`);
  return node as T;
}

function h(tag: string, attrs: Record<string, string> = {}, ...children: (Node | string)[]): HTMLElement {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  node.append(...children);
  return node;
}

const show = (id: string, visible: boolean): void => {
  el(id).hidden = !visible;
};

const disable = (id: string, disabled: boolean): void => {
  el<HTMLButtonElement>(id).disabled = disabled;
};

/** A JWT's header and claims, decoded for display only (the page never trusts them: the partner backend verifies). */
export function decodeToken(token: string): { header: Record<string, unknown>; claims: Record<string, unknown> } | null {
  const part = (s: string): Record<string, unknown> => JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(s.replace(/-/gu, '+').replace(/_/gu, '/') + '='.repeat((4 - (s.length % 4)) % 4)), (ch) => ch.charCodeAt(0)))) as Record<string, unknown>;
  const [h, c] = token.split('.');
  try {
    return h && c ? { header: part(h), claims: part(c) } : null;
  } catch {
    return null;
  }
}

/** The verify-it-yourself snippet for a token's issuer and audience (docs/integration.md "Identity token"). */
export function verifySnippet(iss: string, aud: string): string {
  return [
    "import { createRemoteJWKSet, jwtVerify } from 'jose';",
    '',
    `const keys = createRemoteJWKSet(new URL('${iss}/jwks.json'));`,
    'const { payload } = await jwtVerify(token, keys, {',
    `  issuer: '${iss}',`,
    `  audience: '${aud}',`,
    "  algorithms: ['ES256'],",
    "  typ: 'hana-identity+jwt',",
    '});',
    '// payload.sub: the user in this app; payload.sid: this session; payload.wallets: their addresses.',
  ].join('\n');
}

/** A duration for the stats strip: "7.0" "s" from 1 s, "180" "ms" under it. */
export function durationParts(ms: number): { value: string; unit: string } {
  return ms >= 1000 ? { value: (ms / 1000).toFixed(1), unit: 's' } : { value: String(Math.round(ms)), unit: 'ms' };
}

export interface StatCell {
  label: string;
  value: string;
  unit: string;
  note: string;
}

/**
 * The stats strip's cells (the design system's divided strip): the latest login's total, its sign-in step and its
 * wallet-key stage (the vault's `chain` stage, pk_test_ apps only), and the session restore of this page load.
 */
export function loginStats(last: LoginTiming | null, unlockMs: number | null): StatCell[] {
  const cells: StatCell[] = [];
  if (last) {
    // A passkey sign-in's note waits for its chosen words (none yet): the cell shows the time alone.
    cells.push({ label: 'Last login', ...durationParts(last.totalMs), note: last.method === 'passkey' ? '' : `${last.method === 'email' ? 'Email' : 'Google'}, from the click` });
    const signIn = last.stages ? signInMs(last.stages) : undefined;
    if (signIn !== undefined) cells.push({ label: 'Sign-in step', ...durationParts(signIn), note: 'Your part, typing included' });
    const chain = last.stages?.chain;
    if (chain !== undefined) cells.push({ label: 'Wallet key', ...durationParts(chain), note: 'Released on NEAR testnet' });
  }
  if (unlockMs !== null) cells.push({ label: 'Session restore', ...durationParts(unlockMs), note: 'This page load' });
  return cells;
}

/** "in 11 h 58 min" / "in 4 min" / "now". */
export function untilText(ms: number): string {
  if (ms <= 30_000) return 'now';
  const min = Math.round(ms / 60_000);
  if (min < 60) return `in ${Math.max(min, 1)} min`;
  return `in ${Math.floor(min / 60)} h ${min % 60} min`;
}

const PERSISTENCE: Record<string, string> = {
  session: 'stays signed in across reloads and new tabs',
  none: 'every page load signs in again',
};

/** The one-line status under the explainer. */
export function statusText(c: (Pick<DemoClient, 'status' | 'expiresAtMs' | 'persistence' | 'warning'> & { walletLoading?: boolean }) | null, nowMs: number): string {
  if (!c) return 'The Journear client could not start.';
  const s: HanaStatus = c.status;
  // The sign-in window has closed and the wallet is on its way: the page is as good as signed in.
  if (s === 'logging_in' && c.walletLoading) return 'Signed in.';
  switch (s) {
    case 'unlocking':
      return 'Connecting to the Journear vault…';
    case 'logging_in':
      return 'Signing in…';
    case 'logged_out':
      return 'Signed out.';
    case 'error':
      return 'The Journear vault reported an error. Reload the page.';
    case 'logged_in': {
      const parts = ['Signed in'];
      if (c.expiresAtMs !== null) {
        const t = new Date(c.expiresAtMs);
        parts.push(`session ends by ${t.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} (${untilText(c.expiresAtMs - nowMs)}), or sooner if idle`);
      }
      if (c.persistence) {
        const why = c.warning === 'storage_unavailable' ? ' (your browser blocks storage here)' : '';
        parts.push(`persistence: ${c.persistence}, ${PERSISTENCE[c.persistence] ?? ''}${why}`);
      }
      return `${parts.join(' · ')}.`;
    }
  }
}

export function startDemo(deps: DemoDeps): { client: DemoClient | null } {
  const { config } = deps;
  const now = deps.now ?? (() => performance.now());
  const clock = deps.clock ?? (() => Date.now());
  const copy = deps.copy ?? ((text: string) => navigator.clipboard.writeText(text));

  let client: DemoClient | null = null;
  let nearCard: NearCard | null = null;
  let gasFreeCard: GasFreeCard | null = null;
  let progress = '';
  /** A request runs (`run`): one at a time, so the other actions are disabled meanwhile. */
  let pending = false;
  /**
   * The running request asks the person in a Journear window, or waits for the wallet to do so (D1025): *Sign out*
   * stays clickable until that window has answered (D1029).
   */
  let windowOpen = false;
  /** The page's own sign-out runs. */
  let signingOut = false;
  /** How many sign-outs the page has started: an action that waited across one never goes on (D1025). */
  let signOuts = 0;
  /** `signOuts` when the running request started: a sign-out since then ends it with no words (D1029). */
  let runOuts = 0;
  let unlockMs: number | null = null;
  /** The app offers passkey sign-in (`offersPasskey`); false until it says so. */
  let passkeyOffered = false;
  const logins: LoginTiming[] = [];
  /** D1148: the running sign-in's click (monotonic ms), and when after it this page first got early addresses. */
  let loginStart: number | null = null;
  let earlyShownMs: number | null = null;
  const errors: ErrorRecord[] = [];

  // ---- messages: inline alerts (errors, and notices that last while their state does), toasts (transient results) ----

  const timers: Timers = deps.timers ?? { setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (id) => clearTimeout(id as ReturnType<typeof setTimeout>), now: () => performance.now() };
  const toaster = createToaster(el('toasts'), timers);
  /** Toasts asked for while the page's own sign-out runs: shown after its "Signed out" (D1029). */
  const afterSignOut: [ToastTone, string, string | undefined][] = [];
  function toast(tone: ToastTone, title: string, body?: string): void {
    if (signingOut) afterSignOut.push([tone, title, body]);
    else toaster.show(tone, title, body);
  }

  /** An inline alert's text (its `.body`, `<id>-text`), shown, or hidden with null. */
  function alertText(id: string, text: string | null): void {
    el(`${id}-text`).textContent = text ?? '';
    el(id).hidden = text === null;
  }

  /** `box`: where the message goes (the page's error alert, or the NEAR card's own). */
  function showError(action: DemoAction, e: unknown, box = 'error'): void {
    record(action, e);
    // Signed out by Journear (D695): a notice, not an error. The `disconnect` and the request it refused say the same
    // thing, so whichever comes second leaves the one notice in place.
    if (isSignedOut(e)) {
      clearError();
      notice(plainMessage(e, action));
      return;
    }
    alertText(box, plainMessage(e, action));
  }

  /** Keeps `e` for *Copy diagnostics*, with no words on the page. */
  function record(action: DemoAction, e: unknown): void {
    const info = errorInfo(e);
    errors.push({ at: new Date(clock()).toISOString(), action, code: info.code, reason: info.reason, message: info.message, requestId: info.requestId });
  }

  function clearError(): void {
    // The gas-free card's box exists only once the card has been shown.
    for (const id of ['error', 'near-error', 'gas-free-error']) if (document.getElementById(id)) alertText(id, null);
  }

  /** The page's info alert: what lasts while its state does (the launcher's hint, a session that ended). */
  function notice(text: string | null): void {
    alertText('notice', text);
  }

  // ---- rendering ----

  /** `usable`: signed in, or the wallet is loading (the page looks and works signed in; `a` is null until it is there). */
  function renderAddresses(a: HanaAddresses | null, usable: boolean): void {
    show('wallet', a !== null);
    show('signing', usable);
    show('export', a !== null);
    show('export-near', a?.near !== undefined);
    el('stellar-address').textContent = a?.stellar ?? '';
    el('evm-address').textContent = a?.evm ?? '';
    const stellarLink = el<HTMLAnchorElement>('stellar-link');
    const evmLink = el<HTMLAnchorElement>('evm-link');
    stellarLink.hidden = !a || config.stellar.explorer === null;
    evmLink.hidden = !a || config.evm.explorer === null;
    if (a && config.stellar.explorer) stellarLink.href = `${config.stellar.explorer}/account/${encodeURIComponent(a.stellar)}`;
    if (a && config.evm.explorer) evmLink.href = `${config.evm.explorer}/address/${encodeURIComponent(a.evm)}`;
    // The wallet pill in the top bar: signed in at once, with the EVM address short once it is there. D1148: while the
    // wallet loads, a returning wallet's early EVM address (only its shortened form, `display`) shows at once, marked
    // `· loading`; the confirmed address replaces it (and wins if they differ). A click opens the addresses list.
    show('wallet-pill', usable);
    const pillAddress = pillText(a, usable);
    el('wallet-pill-address').textContent = pillAddress ?? '';
    el('wallet-pill').classList.toggle('no-address', pillAddress === null);
    el('wallet-pill').classList.toggle('early', a === null && pillAddress !== null);
    el('wallet-pill').setAttribute('aria-label', pillAddress !== null ? `Signed in as ${pillAddress}: show your addresses` : 'Signed in: show your addresses');
    if (!usable) openMenu(false);
    show('wallet-menu-loading', usable && a === null);
    const rows: [string, string][] = a ? [[STELLAR_NETWORK_LABEL, shorten(a.stellar, 6, 4)], [evmNetworkLabel, shorten(a.evm, 6, 4)], ...(a.near ? [['NEAR test network', shorten(a.near, 6, 4)] as [string, string]] : [])] : [];
    el('wallet-menu-list').replaceChildren(...rows.map(([chain, address]) => h('li', {}, h('span', {}, chain), h('code', {}, address))));
    show('wallet-menu-list', rows.length > 0);
  }

  /**
   * The pill's short address: the confirmed EVM address, or (D1148) while the wallet loads the early one's shortened
   * form with ` · loading` (EARLY_MARK), or null. The early address is never shown whole.
   */
  function pillText(a: HanaAddresses | null, usable: boolean): string | null {
    if (a) return shorten(a.evm, 6, 4);
    const early = usable ? (client?.unconfirmedAddresses?.evm ?? null) : null;
    return early ? `${early.display}${EARLY_MARK}` : null;
  }

  /** Opens or closes the addresses list under the pill. */
  function openMenu(open: boolean): void {
    el('wallet-menu').hidden = !open;
    el('wallet-pill').setAttribute('aria-expanded', String(open));
  }

  function render(): void {
    const c = client;
    const status = c?.status ?? 'error';
    const loggedIn = c !== null && c.addresses !== null && status === 'logged_in';
    el('status').textContent = statusText(c, clock());
    el('status').dataset.state = status;
    // The best case for a partner app (quiet sign-in, D1009): from the moment the sign-in window closes
    // (`hana.walletLoading`) the page looks and works signed in. Nothing says "loading" and nothing is disabled; an
    // action that needs the wallet waits for it by itself (`act`).
    const loading = c !== null && status === 'logging_in' && c.walletLoading;
    const usable = loggedIn || loading;
    if (loading) el('status').dataset.state = 'logged_in';
    show('login', !usable);
    // Quiet sign-in piece 1 (D1009): both stay enabled while the sign-in window is open. A second click on the same
    // button joins the running sign-in (its window comes to the front); the other button asks for another method.
    // Not while the page's own sign-out runs (D1025): its end would undo a sign-in started meanwhile.
    disable('login', c === null || status === 'unlocking' || status === 'error' || signingOut);
    show('login-email', !usable);
    disable('login-email', c === null || status === 'unlocking' || status === 'error' || signingOut);
    // Only where the env's pages have passkeys (its manifest's `passkey` block) and the app offers them (`GET /v1/app`,
    // D1068 point 1); like the other two otherwise.
    show('login-passkey', !usable && config.passkey === true && passkeyOffered);
    // D1068 point 4 (the Tech Lead's words, 2026-12-15): with the button only, so only an app that offers passkeys
    // (the staff test app) shows it, never the public demo. Its passkeys stop working when testnet moves domain.
    show('passkey-hint', !usable && config.passkey === true && passkeyOffered);
    disable('login-passkey', c === null || status === 'unlocking' || status === 'error' || signingOut);
    show('cancel-login', status === 'logging_in' && !loading);
    show('logout', usable);
    show('revoke', loggedIn);
    show('revoke-hint', loggedIn);
    const p = el('progress');
    p.textContent = status === 'logging_in' && !loading ? progress : '';
    p.hidden = !p.textContent;
    renderAddresses(loggedIn ? c.addresses : null, usable);
    show('identity', loggedIn);
    if (!loggedIn) renderIdentity(null);
    const busy = pending || signingOut;
    for (const id of ['revoke', 'export-stellar', 'export-evm', 'export-near', 'identity-token', 'email-share']) disable(id, busy || !loggedIn);
    for (const id of ['sign-personal', 'sign-stellar', 'sign-evm-tx']) disable(id, busy || !usable);
    // D1025, D1029: a person can sign out while an action waits for the wallet or for them in Journear's window.
    disable('logout', signingOut || (pending && !windowOpen) || !usable);
    nearCard?.render(loggedIn ? 'in' : loading ? 'loading' : 'out', busy);
    gasFreeCard?.render(loggedIn, busy);
  }

  /** The decoded token (display only) and the verify snippet, or nothing. */
  function renderIdentity(token: string | null): void {
    const decoded = token === null ? null : decodeToken(token);
    show('identity-result', decoded !== null);
    if (!decoded) {
      el('identity-claims').textContent = '';
      el('identity-snippet').textContent = '';
      el('identity-expiry').textContent = '';
      return;
    }
    el('identity-claims').textContent = JSON.stringify(decoded, null, 2);
    const exp = typeof decoded.claims.exp === 'number' ? decoded.claims.exp * 1000 : null;
    el('identity-expiry').textContent = exp === null ? '' : `Expires ${untilText(exp - clock())}. Send it to your backend as Authorization: Bearer <token>.`;
    el('identity-snippet').textContent = verifySnippet(String(decoded.claims.iss ?? ''), String(decoded.claims.aud ?? ''));
  }

  function renderTimings(): void {
    const body = el('timings');
    if (logins.length === 0) return;
    const shown: readonly string[] = [...STAGES, 'google', ...EMAIL_SIGN_IN_STAGES];
    const extra = [...new Set(logins.flatMap((l) => Object.keys(l.stages ?? {})))].filter((k) => !shown.includes(k));
    const cell = (ms: number | undefined) => h('td', { class: 'num' }, ms === undefined ? '—' : String(Math.round(ms)));
    body.replaceChildren(
      ...logins.map((l) =>
        h(
          'tr',
          {},
          h('td', {}, new Date(l.at).toLocaleTimeString()),
          h('td', {}, l.method),
          ...STAGES.map((s) => cell(!l.stages ? undefined : s === 'signIn' ? signInMs(l.stages) : l.stages[s])),
          h('td', { class: 'num' }, String(Math.round(l.totalMs))),
        ),
      ),
    );
    const email = logins.filter((l) => l.stages && loginMethodOf(l.stages) === 'email');
    if (email.length) {
      const parts = email.map((l) => EMAIL_SIGN_IN_STAGES.map((k) => `${EMAIL_LABELS[k]} ${Math.round(l.stages?.[k] ?? 0)}`).join(', '));
      body.append(h('tr', {}, h('td', { colspan: '9', class: 'muted' }, `Email sign-in: ${parts.join(' | ')}`)));
    }
    if (extra.length) body.append(h('tr', {}, h('td', { colspan: '9', class: 'muted' }, `Other stages: ${logins.map((l) => extra.map((k) => `${k} ${l.stages?.[k] ?? '—'}`).join(', ')).join(' | ')}`)));
    if (logins.some((l) => l.stages === null)) body.append(h('tr', {}, h('td', { colspan: '9', class: 'muted' }, 'No per-stage times: the vault returns them for test apps (pk_test_) only.')));
    renderStats();
  }

  function renderUnlock(): void {
    el('unlock').textContent = unlockMs === null ? '' : `This page load restored your session in ${Math.round(unlockMs)} ms (vault frame, page and one API call).`;
    renderStats();
  }

  /** The stats strip over the timings: the latest login's total, sign-in and key stages, and this load's restore. */
  function renderStats(): void {
    const last = logins.at(-1);
    const cells = loginStats(last ?? null, unlockMs);
    const strip = el('login-stats');
    strip.hidden = cells.length === 0;
    strip.replaceChildren(
      ...cells.map((s) => {
        const v = h('span', { class: 'v' }, s.value, h('small', {}, s.unit));
        return h('div', { class: 'jp-statcell' }, h('div', { class: 'jp-stat' }, h('span', { class: 'k' }, s.label), v), h('span', { class: 'muted' }, s.note));
      }),
    );
  }

  // ---- client ----

  // D889: networks named as the approval window names them ("Base Sepolia (test network)"); an EVM chain Journear
  // doesn't know keeps the manifest's name.
  const evmNetworkLabel = evmChainInfo(config.evm.id)?.label ?? config.evm.name;
  el('env-badge').textContent = `${config.environment} · test network`;
  el('footer-env').textContent = `Environment ${config.environment} · app ${config.publishableKey.slice(0, 12)}… · @hana-id/web ${deps.sdkVersion} · EVM: ${config.evm.name} (${config.evm.id}) · NEAR: testnet${config.near.guestbook ? `, guestbook ${config.near.guestbook}` : ''}`;
  el('evm-label').textContent = `EVM · ${evmNetworkLabel}`;
  el('sign-evm-tx').textContent = `Sign a test transaction (${config.evm.name})`;
  const evmLink = el('evm-link');
  if (config.evm.explorer) evmLink.textContent = `View on ${new URL(config.evm.explorer).hostname} ↗`;

  const t0 = now();
  try {
    client = deps.createClient({
      publishableKey: config.publishableKey,
      environment: config.environment,
      evm: { chains: [{ id: config.evm.id, rpcUrl: config.evm.rpcUrl }], defaultChainId: config.evm.id },
      stellar: { networkPassphrase: config.stellar.networkPassphrase },
      // The demo asks for a returning wallet's addresses while its sign-in finishes; Journear sends them only when the
      // app is switched on for it. Shown shortened and marked, never copied or used until confirmed.
      unconfirmedAddresses: 'read-only',
      // The page says its own state in `#status` ("Signed in." from the moment the sign-in window closes), so the SDK's
      // screen-reader status is off: two status regions would say different things at the same moment.
      announce: false,
    });
  } catch (e) {
    showError('load', e);
    render();
    return { client: null };
  }
  const c = client;
  if (c.vaultOrigin !== config.vaultOrigin) {
    // The page's CSP frame-src is the configured vault: another one would be blocked (vault_unavailable).
    showError('load', Object.assign(new Error(`This build's vault origin ${config.vaultOrigin} is not the SDK's ${c.vaultOrigin}`), { code: 'config_mismatch' }));
  }

  c.on('statusChanged', (s) => {
    if (s !== 'logging_in') progress = '';
    render();
  });
  c.on('walletLoadingChanged', () => render());
  c.on('accountsChanged', () => render());
  // Not yet confirmed: only the shortened form (`String(a)` is `display`), never the full address, no copy.
  const renderUnconfirmed = (): void => {
    const list = el('unconfirmed');
    const u = c.unconfirmedAddresses ?? null;
    const lines = u ? (['stellar', 'evm', 'near'] as const).flatMap((chain) => (u[chain] ? [u[chain]] : [])) : [];
    list.replaceChildren(...lines.map((a) => h('li', {}, `${UNCONFIRMED_CHAIN[a.chain]} `, h('span', { class: 'mono' }, String(a)), ' ', h('span', { class: 'mark' }, '(still loading)'))));
    list.hidden = lines.length === 0;
    // D1148: when, after the click, this page first got them (the diagnostics' `earlyShownMs`).
    if (u && loginStart !== null && earlyShownMs === null) earlyShownMs = now() - loginStart;
    // The pill shows the early EVM address at once, and drops it at their end.
    render();
  };
  c.on('unconfirmedAddresses', renderUnconfirmed);
  c.on('unconfirmedAddressesEnd', renderUnconfirmed);
  c.on('loginProgress', ({ stage }) => {
    progress = PROGRESS[stage] ?? '';
    render();
  });
  let launcherNotice: string | null = null;
  c.on('launcher', ({ visible, label, clickable }) => {
    // A notice ("Signed by Journear under …") needs no click: only a button is pointed at.
    if (visible && clickable) {
      launcherNotice = `Click “${label}” on the Journear button at the bottom right of the page to continue.`;
      notice(launcherNotice);
    } else {
      // Only the launcher's own hint goes away with it (a notice shown meanwhile stays).
      if (launcherNotice !== null && el('notice-text').textContent === launcherNotice) notice(null);
      launcherNotice = null;
    }
  });
  c.on('sessionExpired', () => {
    notice('Your session ended. Sign in again.');
    render();
  });
  c.on('disconnect', ({ code, reason }) => {
    // `reason: 'signed_out'`: Journear signed this device out (Passport Home, another tab or another device); without it,
    // the demo keeps its lost-vault text.
    showError('load', reason === undefined ? { code } : { code, data: { reason } });
    render();
  });

  c.ready.then(
    () => {
      if (c.status === 'logged_in') {
        unlockMs = now() - t0;
        renderUnlock();
      }
      render();
    },
    (e: unknown) => {
      showError('load', e);
      render();
    },
  );

  // ---- actions ----

  /**
   * Synchronous up to client.login(), so the click's user activation still opens the popup. Each button names its
   * method, so the popup skips its chooser: "Log in with email" works once the demo app's `login_methods` include
   * email (docs/operations.md "Email login demo on sandbox-dev"); until then it fails with login_method_unavailable.
   */
  /** The sign-in result already in the timings table: a click that joined a running sign-in adds no second row. */
  let timed: unknown = null;
  /** Whether the running sign-in got as far as loading the wallet (its window had closed). */
  let loaded = false;
  c.on('walletLoadingChanged', (on) => {
    if (on) loaded = true;
  });
  function login(method: 'google' | 'email' | 'passkey'): void {
    loaded = false;
    const before = c.lastLogin;
    const start = now();
    // A click that joins a running sign-in keeps that sign-in's early time.
    if (c.status !== 'logging_in' || loginStart === null) {
      loginStart = start;
      earlyShownMs = null;
    }
    const p = c.login({ method });
    clearError();
    notice(null);
    render();
    p.then(
      () => {
        const result = c.lastLogin;
        if (result && result !== before && result !== timed) {
          timed = result;
          logins.push({ at: new Date(clock()).toISOString(), method, totalMs: now() - start, earlyShownMs, stages: result.timings ? { ...result.timings } : null });
          renderTimings();
        }
        notice(null);
        render();
      },
      (e: unknown) => {
        notice(null);
        const { code, reason } = errorInfo(e);
        // D1026: the page's own sign-out (here or in another tab) ended the sign-in: no words; Sign out says its own.
        if (code === 'login_cancelled' && reason === 'logout') return render();
        // The demo's own sentence for this code is about email: a passkey click gets the SDK's own words instead.
        if (method === 'passkey' && code === 'login_method_unavailable') {
          record('login', e);
          alertText('error', sdkUserMessage(e));
        } else showError('login', e);
        // The page already looked signed in: back to the signed-out look, with Journear's card's own words. (A
        // sign-out or cancel of the page's own, a sign-in stopped for safety and "signed out elsewhere" keep theirs.)
        if (loaded && code !== 'login_cancelled' && code !== 'wallet_check_failed' && !isSignedOut(e)) alertText('error', SIGNIN_FAILED);
        render();
      },
    );
  }

  /**
   * Runs one request at a time; its failure goes to the error box `box`. The task is called synchronously, so a signing
   * call it makes before its first await is still inside the click (the popup rule, docs/integration.md section 8).
   */
  function run(action: DemoAction, task: () => Promise<void>, box = 'error', options: RunOptions = {}): void {
    if (pending || signingOut) return;
    pending = true;
    windowOpen = options.window === true;
    runOuts = signOuts;
    const outs = signOuts;
    clearError();
    notice(null);
    render();
    task()
      .catch((e: unknown) => {
        // D1029: the page's own sign-out ended it (Journear closed its window, the vault refused what was left): no
        // words, only diagnostics. Unless Journear may have sent it: then the SDK's sentence says so, in the page's box
        // (a card's is gone with the sign-out). A card that said so itself throws `SignedOutMeanwhile(shown)`.
        if (signOuts !== outs) {
          if (e instanceof SignedOutMeanwhile && e.shown) return;
          if (mayHaveGoneThrough(e)) showError(action, e);
          else record(action, e);
          return;
        }
        // The wallet this action waited for never came: the sign-in's own failure is on the page already.
        if (e instanceof WalletGone || e instanceof SignedOutMeanwhile) return;
        showError(action, e, box);
      })
      .finally(() => {
        pending = false;
        windowOpen = false;
        stopSendWait();
        render();
      });
  }

  /** Whether the page's own sign-out started while the running request ran (D1029). */
  function endedBySignOut(): boolean {
    return pending && signOuts !== runOuts;
  }

  /**
   * The running request's Journear window has answered (a signature came back, the export window or the email sheet
   * is done). After a sign-out of the page's own that started meanwhile nothing of it may land: this throws
   * `SignedOutMeanwhile` (the request ends with no words, nothing is sent or shown). Otherwise what the request still
   * does with the answer (a NEAR send, the identity token) runs with *Sign out* waiting its turn (D1029).
   */
  function answered(): void {
    if (endedBySignOut()) throw new SignedOutMeanwhile();
    windowOpen = false;
    stopSendWait();
    // Never for long: after SEND_WAIT_MS *Sign out* is clickable again, whatever still runs.
    sendWait = timers.setTimeout(() => {
      sendWait = null;
      if (pending) allowSignOut();
    }, SEND_WAIT_MS);
    render();
  }

  /** The timer of `answered()`'s wait. */
  let sendWait: unknown = null;
  function stopSendWait(): void {
    if (sendWait === null) return;
    timers.clearTimeout(sendWait);
    sendWait = null;
  }

  function allowSignOut(): void {
    stopSendWait();
    windowOpen = true;
    render();
  }

  /** The running request asks again in Journear's window (a NEAR write's second approval): *Sign out* is clickable. */
  function asking(): void {
    allowSignOut();
  }

  /** The running request's send has returned (only reads are left): *Sign out* is clickable again (D1029). */
  function sent(): void {
    allowSignOut();
  }

  type SignChain = 'stellar' | 'evm';
  const CHAIN_NAME: Record<SignChain, string> = { stellar: STELLAR_NETWORK_LABEL, evm: evmNetworkLabel };

  /** A signing result, newest first: what was signed and the signature, or why not (result.ts). */
  function result(chain: SignChain, label: string, fact: ResultFact | null, failure: string | null): void {
    el('results').prepend(resultItem({ title: label, ok: failure === null, chain: { kind: chain, name: CHAIN_NAME[chain] }, facts: fact ? [fact] : [], note: failure }));
  }

  /**
   * The wallet's addresses for an action started while the wallet loads: `hana.walletReady()`, with "Almost ready…" on
   * the action's own button meanwhile (the only place besides the addresses list that says so). *Sign out* stays
   * clickable meanwhile (D1025). Rejects `WalletGone` when that sign-in ends without a wallet, or when the page's own
   * sign-out started meanwhile, even one that failed (the action ends with no message).
   */
  function whenWallet(buttonId: string): Promise<HanaAddresses> {
    const button = el(buttonId);
    const kept = [...button.childNodes];
    button.replaceChildren(ALMOST_READY);
    button.setAttribute('aria-busy', 'true');
    const outs = signOuts;
    return c
      .walletReady()
      .then(
        (a) => {
          if (signOuts !== outs) throw new WalletGone(null);
          return a;
        },
        (e: unknown) => {
          throw new WalletGone(e);
        },
      )
      .finally(() => {
        button.replaceChildren(...kept);
        button.removeAttribute('aria-busy');
        render();
      });
  }

  /** A request that asks the person in a Journear window (`RunOptions.window`). */
  const WINDOW: RunOptions = Object.freeze({ window: true });

  /**
   * Runs `task` with the wallet's addresses. Signed in: at once, synchronously in the click. While the wallet loads:
   * the click opens Journear's approval window at once (`prepareApproval()`: it says "Almost ready…" until the wallet
   * is there, then shows the request), the page waits for `walletReady()`, and the task goes on. Signed out: nothing.
   */
  function act(action: DemoAction, buttonId: string, task: (a: HanaAddresses) => Promise<void>): void {
    const a = c.status === 'logged_in' ? c.addresses : null;
    if (a) return run(action, () => task(a), 'error', WINDOW);
    if (!c.walletLoading) return;
    run(
      action,
      async () => {
        const held = c.prepareApproval();
        try {
          await task(await whenWallet(buttonId));
        } catch (e) {
          // Closes the window if no request used it (nothing once one did).
          held.cancel();
          throw e;
        }
      },
      'error',
      WINDOW,
    );
  }

  function sign(buttonId: string, chain: SignChain, label: string, valueLabel: string, send: (a: HanaAddresses) => Promise<string>): void {
    act('sign', buttonId, async (a) => {
      try {
        const value = await send(a);
        answered();
        result(chain, `${label}: signed`, { label: valueLabel, value }, null);
      } catch (e) {
        // D1029: ended by the page's own sign-out: no "not signed" entry (a signature that came back is dropped).
        if (!endedBySignOut()) result(chain, `${label}: not signed`, null, plainMessage(e, 'sign'));
        throw e;
      }
    });
  }

  el('login').addEventListener('click', () => login('google'));
  el('login-email').addEventListener('click', () => login('email'));
  el('login-passkey').addEventListener('click', () => login('passkey'));
  el('cancel-login').addEventListener('click', () => c.cancelLogin());
  // Not through `run`: it also works while an action waits for the wallet (D1025) or for the person in Journear's
  // window (D1029). `hana.logout()` ends that wait (the SDK closes the waiting window) and, since D1026, the loading
  // sign-in at once (`login_cancelled`, `data.reason: 'logout'`, which `walletReady()` follows); a request on show in
  // Journear's window is ended by the vault (its session ends: the window closes, the request is refused). The action
  // ends with no message (`run`, `answered`) and the page is signed out.
  el('logout').addEventListener('click', () => {
    if (signingOut || (pending && !windowOpen)) return;
    signingOut = true;
    signOuts += 1;
    clearError();
    notice(null);
    render();
    c.logout()
      .then(
        () => {
          el('results').replaceChildren();
          toaster.show('success', 'Signed out', 'On this device, in every tab of this site.');
        },
        (e: unknown) => showError('logout', e),
      )
      .finally(() => {
        signingOut = false;
        // D1029: what a request that ran across the sign-out had to say (a check-in that went through) comes after.
        for (const [tone, title, body] of afterSignOut.splice(0)) toaster.show(tone, title, body);
        render();
        // Signed out: focus goes to Sign in, not to the page's body (the Sign out button is gone).
        if (!el('login').hidden) el('login').focus();
      });
  });
  el('revoke').addEventListener('click', () =>
    run('revoke', async () => {
      const { revoked } = await c.revokeOtherDevices();
      if (revoked === 0) toast('info', 'No other device was signed in');
      else toast('success', `Signed out ${revoked} other device${revoked === 1 ? '' : 's'}`, 'This app, everywhere else. This device stays signed in.');
    }),
  );
  el('identity-token').addEventListener('click', () =>
    run('identity', async () => {
      renderIdentity(await c.getIdentityToken());
    }),
  );
  // D411: Journear's email sharing sheet (the app's `identity_email` must be on_request or at_login); synchronous in the
  // click, as login: `run` calls the task at once, and requestEmailSharing opens its popup before any await.
  el('email-share').addEventListener('click', () =>
    run(
      'identity',
      async () => {
        const state = await c.requestEmailSharing();
        answered();
        if (state === 'granted') toast('success', 'Email shared', 'The next identity token carries it.');
        else if (state === 'declined') toast('info', 'Email not shared');
        else toast('info', 'Nothing changed', 'The sheet was closed.');
        const token = await c.getIdentityToken();
        // D1029: Sign out may be pressed while the token is fetched (after SEND_WAIT_MS): nothing of it lands then.
        if (endedBySignOut()) throw new SignedOutMeanwhile();
        renderIdentity(token);
      },
      'error',
      WINDOW,
    ),
  );
  el('sign-personal').addEventListener('click', () =>
    sign('sign-personal', 'evm', 'EVM personal_sign', 'Signature', async (a) => String(await c.ethereum.request({ method: 'personal_sign', params: [utf8Hex(TEST_MESSAGE), a.evm] }))),
  );
  el('sign-stellar').addEventListener('click', () => sign('sign-stellar', 'stellar', 'Stellar message', 'Signature', async (a) => (await c.stellar.signMessage(TEST_MESSAGE, { address: a.stellar })).signedMessage));
  el('sign-evm-tx').addEventListener('click', () =>
    sign('sign-evm-tx', 'evm', `${config.evm.name} transaction (0 to yourself, not broadcast)`, 'Signed transaction', async (a) =>
      String(await c.ethereum.request({ method: 'eth_signTransaction', params: [testEvmTransaction(a.evm, config.evm.id)] })),
    ),
  );
  // The addresses list under the pill: a click opens or closes it; Escape or a click elsewhere closes it.
  el('wallet-pill').addEventListener('click', () => openMenu(el('wallet-menu').hidden));
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !el('wallet-menu').hidden) {
      openMenu(false);
      el('wallet-pill').focus();
    }
  });
  document.addEventListener('click', (e) => {
    const nav = el('wallet-pill').parentElement;
    if (!el('wallet-menu').hidden && e.target instanceof Node && nav && !nav.contains(e.target)) openMenu(false);
  });
  for (const chain of ['stellar', 'evm', 'near'] as const) {
    el(`export-${chain}`).addEventListener('click', () =>
      run(
        'export',
        async () => {
          await c.exportKey(chain);
          answered();
          toast('info', 'Export window open', 'Your key is shown only in the Journear window, never on this page.');
        },
        'error',
        WINDOW,
      ),
    );
  }
  for (const chain of ['stellar', 'evm'] as const) {
    el(`copy-${chain}`).addEventListener('click', () => {
      const a = c.addresses;
      if (!a) return;
      copy(a[chain]).then(
        () => toast('success', `${chain === 'stellar' ? 'Stellar' : 'EVM'} address copied`),
        (e: unknown) => showError('copy', e),
      );
    });
  }
  el('copy-diagnostics').addEventListener('click', () => {
    const text = diagnosticsJson(
      {
        environment: config.environment,
        publishableKey: config.publishableKey,
        pageOrigin: location.origin,
        vaultOrigin: config.vaultOrigin,
        sdkVersion: deps.sdkVersion,
        evmChainId: config.evm.id,
        status: c.status,
        persistence: c.persistence,
        warning: c.warning,
        expiresAtMs: c.expiresAtMs,
        addresses: c.addresses,
        supportId: c.supportId,
        unlockMs,
        logins,
        errors,
        userAgent: navigator.userAgent,
      },
      clock(),
    );
    el('diagnostics').textContent = text;
    el<HTMLDetailsElement>('diagnostics-panel').open = true;
    copy(text).then(
      () => toast('success', 'Diagnostics copied', 'Paste them into your bug report.'),
      (e: unknown) => showError('copy', e),
    );
  });

  nearCard = startNearCard({
    config,
    client: c,
    fetch: deps.fetch ?? ((url, init) => fetch(url, init)),
    clock,
    copy,
    random: deps.random ?? ((n) => crypto.getRandomValues(new Uint8Array(n))),
    recipient: location.host,
    sleep: deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))),
    run,
    whenWallet: (buttonId) => whenWallet(buttonId).then(() => undefined),
    answered,
    asking,
    sent,
    endedBySignOut,
    loading: () => c.status === 'logging_in' && c.walletLoading,
    toast,
    showError,
    plainMessage,
  });

  // D867: only for an env whose manifest has an `evm.sponsor` block; otherwise null and nothing is added to the page.
  gasFreeCard = startGasFreeCard({ config, client: c, after: el('wallet'), run, clock, endedBySignOut, toast });

  if (config.passkey === true) {
    const offers = deps.offersPasskey ?? (() => appOffersPasskey(config.apiUrl, config.publishableKey, (url, init) => fetch(url, init)));
    void offers().then(
      (on) => {
        passkeyOffered = on;
        render();
      },
      () => {},
    );
  }

  // The status line's "in N min" stays current.
  setInterval(render, 30_000);
  render();
  return { client: c };
}
