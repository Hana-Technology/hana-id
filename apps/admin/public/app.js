// The Journear Passport admin console SPA, the staff's (batch C8; reports, statements and rates in C12; retention in C13; Users in C8b; the Support ID lookup in C15): plain JavaScript, no build step and no dependency, under the admin CSP
// (script-src 'self', style-src 'self'). Every value from the API is put in the page as text (textContent), never as
// HTML. Writes send the admin's CSRF headers; Cloudflare Access adds the staff identity at the edge.
//
// UI rules (apps/admin/README.md "UI principles"): the nav is grouped by task; each page has one header with at most
// one primary action; an action that can't work isn't offered (it is hidden or disabled with one line saying why);
// every API error is said in plain words with what to do next, its code kept small for support; anything destructive
// or guarded is confirmed in the page (never a browser dialog); a support reference is explained where it is asked.
'use strict';

/**
 * The names staff read (D765): packages/brand's BRAND, mirrored here because this SPA has no build step
 * (test-spa/brand.test.ts holds the two equal). Code identifiers (the `hana` actor kind, `x-hana-admin`) keep "hana".
 */
const BRAND = Object.freeze({ company: 'Journear', product: 'Journear Passport', home: 'Passport Home' });

// ---- helpers ----

/**
 * An element with attributes and children (strings become text nodes). Children may be nested arrays to any depth: they
 * are flattened, never stringified (one level only once rendered the playbook page's alert kinds and the pending
 * upgrades' release commands as "[object HTMLElement]").
 */
function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, String(v));
  }
  for (const c of children.flat(Infinity)) if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}

/**
 * The design system's icons (Journear Passport v0.5: a 20 px grid, 1.75 px stroke, round caps and joins, drawn by the
 * stylesheet's `.ic`), built as SVG elements: no markup string, no sprite request. Each is [viewBox, shapes].
 */
const SVG_NS = 'http://www.w3.org/2000/svg';
const ICONS = {
  info: ['0 0 20 20', [['circle', { cx: 10, cy: 10, r: 8 }], ['path', { d: 'M10 9v5M10 6.5v.1' }]]],
  ok: ['0 0 20 20', [['circle', { cx: 10, cy: 10, r: 8 }], ['path', { d: 'M6.5 10.5l2.3 2.3L13.5 8' }]]],
  warn: ['0 0 20 20', [['path', { d: 'M10 3l8 14H2z' }], ['path', { d: 'M10 8v4M10 14.5v.1' }]]],
  danger: ['0 0 20 20', [['circle', { cx: 10, cy: 10, r: 8 }], ['path', { d: 'M7.5 7.5l5 5M12.5 7.5l-5 5' }]]],
  check: ['0 0 16 16', [['path', { d: 'M3 8.5l3 3 7-7' }]]],
  x: ['0 0 16 16', [['path', { d: 'M4 4l8 8M12 4l-8 8' }]]],
  chevR: ['0 0 16 16', [['path', { d: 'M6 4l4 4-4 4' }]]],
  chevL: ['0 0 16 16', [['path', { d: 'M10 4l-4 4 4 4' }]]],
  copy: ['0 0 16 16', [['rect', { x: 5.5, y: 5.5, width: 8, height: 8, rx: 1.5 }], ['path', { d: 'M10.5 5.5v-2a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2' }]]],
  search: ['0 0 16 16', [['circle', { cx: 7, cy: 7, r: 4.5 }], ['path', { d: 'M10.5 10.5L14 14' }]]],
  bolt: ['0 0 16 16', [['path', { d: 'M9 1.5L3.5 9H8l-1 5.5L12.5 7H8z' }]]],
  shield: ['0 0 16 16', [['path', { d: 'M8 1.5l5.5 2v4c0 3.5-2.5 5.8-5.5 7-3-1.2-5.5-3.5-5.5-7v-4z' }]]],
  clock: ['0 0 16 16', [['circle', { cx: 8, cy: 8, r: 6 }], ['path', { d: 'M8 4.5V8l2.5 1.5' }]]],
  plus: ['0 0 16 16', [['path', { d: 'M8 3v10M3 8h10' }]]],
  wallet: ['0 0 20 20', [['rect', { x: 2.5, y: 5, width: 15, height: 11, rx: 2 }], ['path', { d: 'M2.5 8h15M13 12h2' }]]],
  mail: ['0 0 20 20', [['rect', { x: 2.5, y: 4.5, width: 15, height: 11, rx: 2 }], ['path', { d: 'M3 6l7 5 7-5' }]]],
  key: ['0 0 20 20', [['circle', { cx: 7, cy: 12, r: 4 }], ['path', { d: 'M10 9l7-7M14 5l2 2M12 7l2 2' }]]],
  cal: ['0 0 20 20', [['rect', { x: 3, y: 4.5, width: 14, height: 12.5, rx: 2 }], ['path', { d: 'M3 8.5h14M7 2.5v4M13 2.5v4' }]]],
};
/** An icon (decorative: hidden from assistive technology; the text beside it says what it means). */
function icon(name, cls) {
  const [viewBox, shapes] = ICONS[name];
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', cls ? `ic ${cls}` : 'ic');
  svg.setAttribute('viewBox', viewBox);
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  for (const [tag, attrs] of shapes) {
    const shape = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) shape.setAttribute(k, String(v));
    svg.append(shape);
  }
  return svg;
}

/**
 * A button's classes in the design system: `kind` primary (one per view), secondary (the rest), ghost (inline), danger
 * (the confirmation of a destructive action only); `small` for the 32 px size; `dangerText` for the trigger of a
 * destructive action, which asks its confirmation first.
 */
const btn = (kind, opts = {}) => ['jp-btn', `jp-btn-${kind}`, opts.small ? 'jp-btn-sm' : '', opts.dangerText ? 'danger-text' : ''].filter(Boolean).join(' ');

/** A time as `2026-11-06 04:28 UTC` (staff work across time zones: always UTC, to the minute). */
const time = (ms) => (typeof ms === 'number' ? `${new Date(ms).toISOString().slice(0, 16).replace('T', ' ')} UTC` : '');
/** `14:05 UTC`: when something opens again, rounded up to the minute (never a minute too early). */
const clockAt = (ms) => time(Math.ceil(ms / 60_000) * 60_000).slice(11);
/** A short span: `4 min`, `3 h 5 min`, `2 d 4 h`. */
function span(ms) {
  // Rounded to the minute first, so 23 h 59 min 40 s reads "24 h 0 min", never "23 h 60 min".
  const total = Math.round(Math.abs(ms) / 60_000);
  const days = Math.floor(total / 1440);
  const hours = Math.floor((total % 1440) / 60);
  const mins = total % 60;
  return days ? `${days} d ${hours} h` : hours ? `${hours} h ${mins} min` : `${mins} min`;
}
/** `4 min ago` / `in 2 d 3 h`, from the reader's clock. */
const relative = (ms) => (typeof ms !== 'number' ? '' : ms <= Date.now() ? `${roughly(Date.now() - ms)} ago` : `in ${roughly(ms - Date.now())}`);
/** A span to its largest unit past a day (`20 d`), else as `span`. */
const roughly = (ms) => (ms >= 2 * 86_400_000 ? `${Math.floor(ms / 86_400_000)} d` : span(ms));
/** A time cell: the UTC time, with how long ago underneath. */
const when = (ms) => (typeof ms === 'number' ? h('span', {}, h('time', { datetime: new Date(ms).toISOString() }, time(ms)), h('span', { class: 'sub' }, relative(ms))) : '');
const link = (path, text) => h('a', { href: path, 'data-link': true }, text);
const mono = (s) => (s === null || s === undefined || s === '' ? '' : h('code', { class: String(s).length <= 30 ? 'nw' : undefined }, String(s)));
/** A name with its id underneath, small (ids stay visible for support, never the headline). */
const named = (name, id) => h('span', {}, name, id ? h('span', { class: 'sub' }, h('code', {}, id)) : '');

class ApiError extends Error {
  /**
   * `retryAt`: when a refused read fits again (ms; the user directory's read limits, D951), else null; `limitKind`:
   * which of them refused (`records`, `calls` or `wide`), else null.
   */
  constructor(status, code, message, retryAt = null, limitKind = null) {
    super(message);
    this.status = status;
    this.code = code;
    this.retryAt = typeof retryAt === 'number' && Number.isFinite(retryAt) ? retryAt : null;
    this.limitKind = limitKind === 'calls' || limitKind === 'records' || limitKind === 'wide' ? limitKind : null;
  }
}

/**
 * One `/api/*` request, as sent. `redirect: 'manual'`: when the Access session has ended, Cloudflare Access answers
 * with a redirect to its login page on another origin; followed, the browser blocks it (CORS) and the page would see
 * a network error. Not followed, it is an `opaqueredirect` (status 0), told apart from a real network failure (which
 * rejects). Returns the Response, or EXPIRED for that redirect or the Worker's own 401 (no valid Access token).
 */
const EXPIRED = Symbol('expired');
async function send(method, path, bodyText) {
  const init = { method, headers: { accept: 'application/json' }, credentials: 'same-origin', redirect: 'manual' };
  if (bodyText !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.headers['x-hana-admin'] = '1';
    init.body = bodyText;
  }
  let res;
  try {
    res = await fetch(path, init);
  } catch {
    throw new ApiError(0, 'network', 'The browser could not reach the admin console');
  }
  if (res.type === 'opaqueredirect' || res.status === 0 || (res.status >= 300 && res.status < 400) || res.status === 401) return EXPIRED;
  return res;
}

async function api(method, path, body) {
  // The body is serialised once: a retry after a new sign-in sends exactly these bytes again.
  const bodyText = method !== 'GET' ? JSON.stringify(body || {}) : undefined;
  for (;;) {
    const res = await send(method, path, bodyText);
    if (res === EXPIRED) {
      // Nothing was done: the request waits here (its page and the typed values untouched) until "Try again".
      await session.waitForSignIn();
      continue;
    }
    session.answered();
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new ApiError(res.status, data?.error?.code || 'error', data?.error?.message || `HTTP ${res.status}`, data?.error?.retryAt, data?.error?.limitKind);
    return data;
  }
}

// ---- the Access sign-in: its end, said before and when it happens ----

/** The warning shows this long before the Access token's `exp` (GET /api/me `accessExp`). */
const WARN_BEFORE_MS = 5 * 60_000;
/** How often the countdown is redrawn (and, past `exp`, the sign-in checked). */
const SESSION_TICK_MS = 15_000;
/** The page "Sign in again" and "Renew" open in a new tab: Access signs the staff member in there; it says what next. */
const SIGNED_IN_PATH = '/signed-in';

const session = {
  /** The Access token's expiry (ms), from GET /api/me; null when unknown. */
  expMs: null,
  /** GET /api/me's `renewUrl`: the Access team login for this app (a fresh token before the end); null: `/signed-in`. */
  renewUrl: null,
  /** The sign-in has ended: a request was redirected to Access or answered 401, or a check past `exp` found it so. */
  expired: false,
  /** A retry or a check still found no sign-in: the banner says so. */
  stillOut: false,
  /** A check found a new sign-in while requests still wait: the banner asks for Try again to send them. */
  back: false,
  /** Set by Renew: the next look at this tab re-reads `exp`, and the banner says what that found. */
  renewing: false,
  /** A Renew didn't move `exp` (Access renews a sign-in only once it has ended). */
  renewKept: false,
  /** "Try again" was pressed: a redirect that follows it means the sign-in still hasn't happened. */
  retried: false,
  /** Requests waiting for a new sign-in: {page, resume, drop}. */
  waiting: [],
  timer: null,
  checking: false,

  /** The sign-in has ended (again): `announce` when this is news (a new alert, read out once). */
  ended() {
    if (this.retried) this.stillOut = true;
    this.retried = false;
    const announce = !this.expired || this.back;
    this.expired = true;
    this.back = false;
    renderSession(announce);
  },

  /** A request found the sign-in ended: it waits until "Try again" (resolves) or a move to another page (rejects). */
  waitForSignIn() {
    return new Promise((resume, drop) => {
      this.waiting.push({ page: location.pathname, resume, drop });
      this.ended();
    });
  },

  /**
   * An answer that isn't a redirect: the sign-in works (again). The banner goes, unless requests still wait: then it
   * says so, and Try again sends them (nothing is sent without it).
   */
  answered() {
    if (!this.expired) return;
    this.stillOut = false;
    this.retried = false;
    if (this.waiting.length) {
      this.back = true;
      renderSession(true);
      return;
    }
    this.expired = false;
    this.back = false;
    renderSession();
    void refreshExp();
  },

  /** "Try again": every waiting request is sent again, exactly as it was; with none waiting, the sign-in is checked. */
  retry() {
    const waiting = this.waiting;
    this.waiting = [];
    this.retried = true;
    if (!waiting.length) return void refreshExp();
    for (const w of waiting) w.resume();
    return undefined;
  },

  /** A move to another page: what was waiting on the old one is never sent later (its form is gone). */
  dropOtherPages(page) {
    if (!this.waiting.some((w) => w.page !== page)) return;
    const keep = [];
    for (const w of this.waiting) {
      if (w.page === page) keep.push(w);
      else w.drop(new ApiError(0, 'session_expired', 'Not sent: the Access sign-in had ended'));
    }
    this.waiting = keep;
    if (this.back && !keep.length) {
      // Signed in again and nothing left to send: the banner goes.
      this.back = false;
      this.expired = false;
    }
    renderSession();
  },
};

/** GET /api/me's `accessExp` (seconds) into the session; returns the `exp` it had before. */
function noteExp(answer) {
  const exp = answer && typeof answer.accessExp === 'number' && Number.isFinite(answer.accessExp) ? answer.accessExp * 1000 : null;
  const before = session.expMs;
  session.expMs = exp;
  const renew = answer && typeof answer.renewUrl === 'string' && /^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com\/cdn-cgi\/access\/login\//u.test(answer.renewUrl) ? answer.renewUrl : null;
  if (renew) session.renewUrl = renew;
  if (!session.timer && exp !== null) session.timer = setInterval(tickSession, SESSION_TICK_MS);
  return before;
}

/** Re-reads `exp` (after a new sign-in, a Renew, or `exp` passing on this clock). Never waits for a sign-in. */
async function refreshExp() {
  if (session.checking) return;
  session.checking = true;
  try {
    const res = await send('GET', '/api/me');
    if (res === EXPIRED) {
      session.ended();
      return;
    }
    const before = noteExp(await res.json().catch(() => null));
    if (session.renewing) {
      session.renewing = false;
      session.renewKept = before !== null && session.expMs === before;
    }
    if (session.expired) session.answered();
    else renderSession();
  } catch {
    // Offline: the next tick, or the next look at this tab, checks again.
  } finally {
    session.checking = false;
  }
}

function tickSession() {
  if (session.expMs === null || session.expired) return;
  // At `exp` on this clock the Worker is asked (this clock may be off): Access redirects, or a new `exp` comes back.
  if (Date.now() >= session.expMs) void refreshExp();
  else renderSession();
}

/** Back on this tab (from the sign-in tab): find the new sign-in, or re-read `exp` near its end. */
function onTabBack() {
  if (document.visibilityState === 'hidden') return;
  if (session.expired || session.renewing || (session.expMs !== null && Date.now() >= session.expMs - WARN_BEFORE_MS)) void refreshExp();
}
window.addEventListener('focus', onTabBack);
document.addEventListener('visibilitychange', onTabBack);

/** "Sign in again" / "Renew": a link that opens this console in a new tab, where Access signs the staff member in. */
const signInLink = (label, onOpen, href = SIGNED_IN_PATH) => h('a', { href, target: '_blank', rel: 'noopener', class: btn('primary', { small: true }), onclick: onOpen }, label);

/** The banner's box: an inline alert of the design system (`tone` success, warning or danger), its words in `.body`. */
const sessionBox = (cls, tone, role, ...body) => h('div', { class: `session-banner ${cls} jp-alert jp-alert-${tone}`, role }, icon(tone === 'success' ? 'ok' : tone === 'warning' ? 'clock' : 'danger'), h('div', { class: 'body' }, ...body));

/** The banner above every page: the sign-in's end coming (a warning), or come (an alert). Empty otherwise. */
function renderSession(announce) {
  const host = document.getElementById('session');
  if (!host) return;
  const now = Date.now();
  if (session.back) {
    host.replaceChildren(
      sessionBox(
        'signed-in',
        'success',
        'status',
        h('b', {}, 'You’re signed in again'),
        h('p', {}, 'Press Try again to send what was waiting: nothing was sent while you were signed out.'),
        h('div', { class: 'form-actions' }, h('button', { type: 'button', class: btn('primary', { small: true }), onclick: () => session.retry() }, 'Try again')),
      ),
    );
    return;
  }
  if (session.expired) {
    const box = sessionBox(
      'expired',
      'danger',
      'alert',
      h('b', {}, 'Your sign-in has expired'),
      h(
        'p',
        {},
        session.waiting.length
          ? 'Nothing was sent, and everything you typed is still here. Sign in again in the new tab, come back to this tab, then press Try again to send it.'
          : 'Nothing on this page is lost. Sign in again in the new tab, then come back to this tab and press Try again.',
      ),
      session.stillOut ? h('p', { class: 'still' }, 'Still signed out: finish signing in in the other tab (Sign in again opens it), then press Try again.') : '',
      h('div', { class: 'form-actions' }, signInLink('Sign in again'), h('button', { type: 'button', class: btn('secondary', { small: true }), onclick: () => session.retry() }, 'Try again')),
    );
    // A new alert is announced; a changed one replaces its text in place (no second announcement for the same end).
    if (announce || !host.firstChild || !host.firstChild.classList.contains('expired')) host.replaceChildren(box);
    else if (host.firstChild.textContent !== box.textContent) host.firstChild.replaceChildren(...box.childNodes);
    return;
  }
  if (session.expMs !== null && session.expMs - now <= WARN_BEFORE_MS) {
    const mins = Math.max(1, Math.ceil((session.expMs - now) / 60_000));
    const box = sessionBox(
      'ending',
      'warning',
      'status',
      h('b', {}, `Your sign-in ends in ${mins} min`),
      h(
        'p',
        {},
        session.renewKept
          ? `Cloudflare Access kept your current sign-in: it still ends at ${time(session.expMs)}. Access renews a sign-in only once it has ended; when it does, sign in again from here, and nothing you typed is lost.`
          : `At ${time(session.expMs)}. Renew opens the console in a new tab to sign in again; this tab and what you typed stay as they are.`,
      ),
      h(
        'div',
        { class: 'form-actions' },
        signInLink(
          'Renew',
          () => {
            session.renewing = true;
            session.renewKept = false;
          },
          // The team login issues a fresh token now; a plain visit wouldn't (Access keeps an unexpired one).
          session.renewUrl ?? SIGNED_IN_PATH,
        ),
      ),
    );
    // Redrawn only when its words change (a live region reads out each change).
    if (!host.firstChild || !host.firstChild.classList.contains('ending')) host.replaceChildren(box);
    else if (host.firstChild.textContent !== box.textContent) host.firstChild.replaceChildren(...box.childNodes);
    return;
  }
  session.renewKept = false;
  host.replaceChildren();
}

// ---- errors in plain words ----

const LEGACY_ORG = 'org_legacy';
const LEGACY_HINT = 'Legacy apps holds the scopes from before organisations existed. To onboard a partner, invite their first owner to a new organisation (Organisations, "Invite a new partner"), then use “Move to an organisation” on their scope in Legacy apps.';

/** Every code the admin API answers (docs/api.md "Admin Worker"): what happened, and what to do next. */
const ERRORS = {
  network: ['Can’t reach the admin console', 'Check your connection and try again. If your Access session expired, reload the page to sign in again.'],
  session_expired: ['Not sent: your sign-in had expired', 'Nothing was changed. Sign in again (the banner at the top), then do it again.'],
  unauthenticated: ['Your sign-in has expired', 'Reload the page to sign in through Cloudflare Access again.'],
  not_staff: [`This account isn’t on the ${BRAND.company} staff list`, `Sign in with your ${BRAND.company} staff account. The Tech Lead adds staff to the environment’s staff list.`],
  csrf: ['The browser’s same-origin check failed', 'Reload the page and try again. If it keeps happening, turn off browser extensions that change requests.'],
  access_unavailable: ['Cloudflare Access can’t be checked right now', 'Try again in a minute.'],
  upstream_unavailable: [`A ${BRAND.company} service didn’t answer`, 'Nothing was changed. Try again in a minute; if it keeps failing, check the API and console Workers.'],
  ledger_unavailable: ['The usage ledger isn’t available', 'Reports, statements, rates and exports need the usage ledger. In an environment without usage capture this is expected.'],
  not_found: ['Not found', 'It may have been deleted, or the page is out of date. Go back and reload the list.'],
  bad_request: ['Check what you entered', 'The details say which field the server refused. Fix it and try again.'],
  forbidden: ['That isn’t allowed here', 'The details say why. Nothing was changed.'],
  not_owner: ['Only an owner can do that', 'Nothing was changed.'],
  version_conflict: ['Someone changed this first', 'Reload the page to see the latest version, then try again.'],
  already_applied: ['That’s already done', 'Reload the page to see the current state.'],
  token_used: ['That link was already used', 'Reload the page to see the current state.'],
  scope_conflict: ['The scope doesn’t fit this organisation', 'If the scope has Google-account owners on chain, each must be an owner of that organisation first (scopes owned only by a NEAR account move freely). The scope must also be registered on chain and not belong to another organisation. The details say which.'],
  not_pending: ['This is no longer pending', 'It was applied, cancelled or expired. Reload the page to see it.'],
  conflict: ['That clashes with the current state', 'The details say what clashes. Reload the page and try again if it still applies.'],
  key_limit: ['This app has as many keys as it can have', 'Revoke an old key first.'],
  // The server's message says the limit and what to do.
  owner_limit: ['No room for another owner', 'Nothing was changed.'],
  no_security_contact: ['This organisation has no security contact', 'Add at least one security contact on the organisation’s page first.'],
  env_mismatch: ['Test and live don’t match', 'The scope is registered for the other environment: choose that environment.'],
  origin_refused: ['That origin isn’t accepted', 'Use a full https:// origin with no path, for example https://app.partner.example.'],
  policy_invalid: ['The policy isn’t valid', 'The details name the field to fix.'],
  invalid_client_proof: ['The client proof isn’t valid', 'Check the value and try again.'],
  owner_nonce_mismatch: ['The on-chain state moved on', 'Reload the page and try again.'],
  // The gate of D242 (not member passkeys, which aren't built): one partner organisation until passkeys ship, off testnet (D698).
  passkeys_required: ['Only one partner organisation for now', 'Until partner passkeys ship, only one partner organisation can exist on this network (testnet has no such limit), and another partner organisation, or an open invite to create one, already exists. Revoke that invite under Pending invites if it was a mistake, or choose type Internal.'],
  org_frozen: ['This organisation is frozen', 'Unfreeze it first if the change should go ahead.'],
  mirror_failed: ['Platform keys weren’t updated', 'The organisation’s own change went through. Press the button again; the hourly check repeats it too.'],
  mirror_held: ['Platform keys stay stopped for now', 'They were stopped less than 10 minutes ago. The hourly check turns them back on; nothing else to do.'],
  console_freeze_failed: ['The organisation wasn’t frozen', 'Its platform keys were stopped anyway. Press Freeze again; if it stays unfrozen, the hourly check turns its platform keys back on.'],
  user_disabled: ['This user is disabled', 'Enable the user first if the change should go ahead.'],
  already_member: ['This person is already a member', 'Change their role in Members instead.'],
  invite_invalid: ['That invite can’t be used', 'It was revoked, accepted or has expired. Send a new invite.'],
  not_invited: ['This person has no invite', 'Send them an invite first.'],
  rate_limited: ['Too many requests', 'Wait a few minutes, then try again.'],
  near_unavailable: ['NEAR didn’t answer', 'Nothing was changed. Try again in a minute.'],
  method_not_allowed: ['The console sent a request the server doesn’t take', 'Reload the page: the console may be out of date.'],
  payload_too_large: ['That’s too large to send', 'Shorten it and try again.'],
  internal: ['Something went wrong on the server', 'Try again. If it keeps failing, pass the error code to whoever is on call.'],
  watchdog_unconfigured: ['The watchdog isn’t set up for this console', 'Its address and status token are missing from the admin Worker (docs/operations.md "Security & monitoring").'],
  watchdog_unavailable: ['The watchdog didn’t answer', 'Try again in a minute. The watchdog keeps alerting on its own.'],
  watchdog_timeout: ['The watchdog took too long to answer', 'Try again in a minute. The watchdog keeps alerting on its own.'],
  watchdog_too_large: ['The watchdog’s answer was too large', 'Tell an engineer: the admin Worker caps what it accepts.'],
  watchdog_bad_answer: ['The watchdog’s answer wasn’t understood', 'Tell an engineer: the watchdog and the admin Worker may be on different versions.'],
  watchdog_unauthorized: ['The watchdog refused this console', 'The two copies of the watchdog’s status token differ (docs/operations.md "Security & monitoring").'],
  already_acknowledged: ['Someone already acknowledged this alert', 'Reload the page to see who.'],
  directory_unavailable: ['The user directory isn’t available', 'The email issuer is missing in this environment or didn’t answer. Try again in a minute.'],
  directory_refused: ['The user directory refused your staff identity', 'Its admin Access settings differ from this console’s (docs/operations.md "Users screen").'],
  api_outdated: ['This page is newer than the API', 'Nothing was done. Deploy the API first, then this admin console, and try again.'],
  console_outdated: ['This page is newer than the partner console’s Worker', 'Nothing was done: that Worker keeps the audit log. Deploy it first, then try again.'],
  key_confirmation_required: ['Confirm what the engineer said first', 'Tick “An engineer has confirmed the key is safe or replaced” only when an engineer has told you so. Nothing was done.'],
};

/** The Users screen's refusal titles by the read limit that refused (D951). */
const READ_LIMIT_TITLES = {
  records: 'Too many user records read in a few minutes',
  calls: 'Too many user look-ups in a few minutes',
  wide: 'Too many broad searches in a few minutes',
};

/** An error as {title, detail, hint, code, status}: plain words first, the server's own text and the code underneath. */
function explain(err) {
  if (!(err instanceof ApiError)) return { title: 'Something went wrong in this page', detail: String(err && err.message ? err.message : err), hint: 'Reload the page and try again.' };
  const msg = err.message || '';
  const base = { detail: msg && msg !== err.code ? msg : '', code: err.code, status: err.status };
  if (/org_legacy has no members/u.test(msg)) return { ...base, title: 'Legacy apps has no members', hint: LEGACY_HINT };
  if (/org_legacy can['’]t be frozen/u.test(msg)) return { ...base, title: 'Legacy apps can’t be frozen', hint: 'To stop its apps, suspend them instead (the danger zone at the bottom of the page).' };
  if (/assigned to org_legacy/u.test(msg)) return { ...base, title: 'A scope can’t be moved into Legacy apps', hint: 'Choose the partner’s organisation instead.' };
  // The user directory's read limits (D951): the server's words say when to try again (the time once, there);
  // nothing else to do. Which limit it was is the title.
  // A limit this page doesn't know (a newer issuer's) gets a title that names none.
  if (err.code === 'rate_limited' && err.retryAt !== null) return { ...base, title: READ_LIMIT_TITLES[err.limitKind] || 'Reads are paused for a few minutes', hint: 'Your count is on Your account (the link under your name).' };
  const known = ERRORS[err.code];
  if (known) return { ...base, title: known[0], hint: known[1] };
  return { ...base, title: err.status ? `The server refused the request (HTTP ${err.status})` : 'The request failed', hint: 'Read the details, then reload the page and try again.' };
}

function errorBox(err) {
  const e = explain(err);
  return h(
    'div',
    { class: 'jp-alert jp-alert-danger', role: 'alert' },
    icon('danger'),
    h(
      'div',
      { class: 'body' },
      h('b', {}, e.title),
      e.detail ? h('p', { class: 'detail' }, e.detail) : '',
      e.hint ? h('p', {}, richText(e.hint)) : '',
      e.code ? h('p', { class: 'code' }, 'Error code ', h('code', {}, e.code), e.status ? ` (HTTP ${e.status})` : '') : '',
    ),
  );
}

/** The design system's tone and icon for each kind of message (info, ok, warn, error). */
const TONES = { info: ['info', 'info'], ok: ['success', 'ok'], warn: ['warning', 'warn'], error: ['danger', 'danger'] };

/** An inline alert: kind is info, ok, warn or error; `title` its bold first line, when given. Never floating. */
function note(kind, title, ...body) {
  const [tone, ic] = TONES[kind] || TONES.info;
  return h(
    'div',
    { class: `jp-alert jp-alert-${tone}`, role: kind === 'error' ? 'alert' : undefined },
    icon(ic),
    h('div', { class: 'body' }, title ? h('b', {}, title) : '', ...body.map((b) => (typeof b === 'string' ? h('p', {}, richText(b)) : b))),
  );
}

/** An empty state: what is missing and what to do, with its icon (a dashed box, the design system's). */
function emptyState(title, text, ic = 'info') {
  return h('div', { class: 'jp-empty' }, icon(ic), h('b', {}, title), text ? h('span', {}, richText(text)) : '');
}

/** A skeleton while a part of the page loads; its words are for screen readers (`role=status`). */
const loading = (text) => h('div', { class: 'skeleton', role: 'status' }, h('span', { class: 'visually-hidden' }, text || 'Loading…'), h('div', { class: 'jp-skel' }), h('div', { class: 'jp-skel' }), h('div', { class: 'jp-skel' }));

// ---- toasts: transient confirmations ----

/** How long a toast stays (the design system: 5 s; a danger toast stays until it is dismissed). */
const TOAST_MS = 5_000;
/** At most this many at once: a new one pushes the oldest out. */
const TOAST_MAX = 3;

/**
 * A toast in the stack (`#toasts`, bottom right; at the top on a phone): `tone` success, info, warning or danger. It
 * goes after TOAST_MS, the countdown paused while the pointer or the focus is on it; a danger toast stays until its
 * Dismiss. Only for what needs no action: anything staff must read or copy stays in the page.
 */
function toast(tone, title, text) {
  const host = document.getElementById('toasts');
  if (!host) return null;
  const ic = { success: 'ok', info: 'info', warning: 'warn', danger: 'danger' }[tone] || 'info';
  const stays = tone === 'danger';
  let timer = null;
  let left = TOAST_MS;
  let started = 0;
  const close = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    el.remove();
  };
  const run = () => {
    if (stays || timer !== null) return;
    started = Date.now();
    timer = setTimeout(close, left);
  };
  const pause = () => {
    if (timer === null) return;
    clearTimeout(timer);
    timer = null;
    left = Math.max(1_000, left - (Date.now() - started));
  };
  const el = h(
    'div',
    { class: `jp-toast jp-toast-${tone}`, role: stays ? 'alert' : 'status', onmouseenter: pause, onmouseleave: run, onfocusin: pause, onfocusout: run },
    icon(ic),
    h('div', { class: 'tx' }, h('b', {}, title), text ? [' ', h('span', {}, text)] : ''),
    h('button', { type: 'button', class: 'x', 'aria-label': 'Dismiss', onclick: close }, icon('x')),
    stays ? '' : h('span', { class: 'bar', 'aria-hidden': 'true' }),
  );
  host.append(el);
  while (host.children.length > TOAST_MAX) host.firstElementChild.remove();
  run();
  return el;
}

// ---- page structure ----

let uid = 0;
const nextId = (p) => `${p}-${(uid += 1)}`;

/**
 * The page's header: the crumbs to its parents (`opts.crumbs`, or `opts.back` for one), the title, a subtitle, small
 * facts, and at most one primary action.
 */
function pageHead(title, opts = {}) {
  const crumbs = opts.crumbs || (opts.back ? [opts.back] : []);
  return h(
    'div',
    { class: 'page-head' },
    h(
      'div',
      { class: 'titles' },
      crumbs.length
        ? h(
            'nav',
            { class: 'jp-crumbs', 'aria-label': 'Breadcrumb' },
            crumbs.flatMap((c, i) => [i ? icon('chevR') : '', h('a', { href: c.href, 'data-link': true }, c.text)]),
            typeof title === 'string' ? [icon('chevR'), h('b', { 'aria-current': 'page' }, title)] : '',
          )
        : '',
      h('h1', { tabindex: '-1' }, title),
      opts.subtitle ? h('p', { class: 'subtitle' }, richText(opts.subtitle)) : '',
      opts.meta && opts.meta.length ? h('div', { class: 'meta' }, opts.meta) : '',
    ),
    opts.actions && opts.actions.length ? h('div', { class: 'page-actions' }, opts.actions) : '',
  );
}

/** A section of a page: a titled card with an optional hint and actions in its header. */
function panel(title, opts, ...children) {
  const id = nextId('panel');
  return h(
    'section',
    { class: `panel jp-card${opts && opts.danger ? ' danger-zone' : ''}`, 'aria-labelledby': id, id: opts && opts.anchor },
    h('div', { class: 'panel-head' }, h('h2', { id }, title), opts && opts.actions ? h('div', { class: 'row' }, opts.actions) : ''),
    opts && opts.hint ? h('p', { class: 'hint' }, richText(opts.hint)) : '',
    ...children,
  );
}

/**
 * A button that shows or hides `content` below it (forms that are needed now and then, not on every visit). A primary
 * one steps down to secondary while open, so the form it opened holds the view's one primary action.
 */
function disclosure(label, content, opts = {}) {
  const box = h('div', { hidden: !opts.open }, content);
  const look = (open) => btn(opts.primary && !open ? 'primary' : 'secondary', { small: opts.small });
  const toggle = h(
    'button',
    {
      type: 'button',
      class: look(opts.open),
      'aria-expanded': opts.open ? 'true' : 'false',
      onclick: () => {
        const open = box.hidden;
        box.hidden = !open;
        toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
        toggle.className = look(open);
        if (open) {
          const first = box.querySelector('input, select, textarea, button');
          if (first) first.focus();
          if (opts.onOpen) opts.onOpen(box);
        }
      },
    },
    label,
  );
  return { button: toggle, box };
}

// ---- confirmations, in the page ----

/**
 * The confirmation: an inline alert saying what will happen, a button that does it and one that doesn't. Escape
 * cancels. A destructive action's button is the design system's danger button, shown only here.
 */
function confirmStrip(text, label, danger, onYes, onNo) {
  const yes = h('button', { type: 'button', class: btn(danger ? 'danger' : 'primary', { small: true }), onclick: onYes }, label);
  const no = h('button', { type: 'button', class: btn('secondary', { small: true }), onclick: onNo }, 'Cancel');
  const box = h(
    'div',
    {
      class: `confirm jp-alert ${danger ? 'jp-alert-danger danger' : 'jp-alert-warning'}`,
      role: 'group',
      'aria-label': `Confirm: ${label}`,
      onkeydown: (ev) => {
        if (ev.key === 'Escape') onNo();
      },
    },
    icon('warn'),
    h('div', { class: 'body' }, h('p', {}, richText(text)), h('div', { class: 'form-actions' }, yes, no)),
  );
  return { box, yes };
}

/** A message shown once after the next page render (an action re-renders it): a success toast. */
let flash = null;

/**
 * A button that runs `action()` (after an in-page confirmation when given) and re-renders the page. A destructive one
 * (`danger`) always asks first: without `confirmText` it isn't drawn (a page bug, said in the console).
 */
function actionButton(label, action, confirmText, danger, opts = {}) {
  const wrap = h('span', { class: 'inline-action' });
  if (danger && !confirmText) {
    console.error(`actionButton "${label}": a destructive action needs its confirmation`);
    return wrap;
  }
  const status = h('span');
  const button = h('button', { type: 'button', class: btn(opts.primary ? 'primary' : 'secondary', { small: !opts.large, dangerText: danger }) }, label);
  const run = async () => {
    status.replaceChildren();
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    try {
      await action();
      if (opts.done) flash = opts.done;
      await render();
    } catch (err) {
      button.disabled = false;
      button.removeAttribute('aria-busy');
      status.replaceChildren(errorBox(err));
    }
  };
  button.addEventListener('click', () => {
    if (!confirmText) return void run();
    if (wrap.querySelector('.confirm')) return undefined;
    const c = confirmStrip(
      confirmText,
      label,
      danger,
      () => {
        c.box.remove();
        button.hidden = false;
        void run();
      },
      () => {
        c.box.remove();
        button.hidden = false;
        button.focus();
      },
    );
    button.hidden = true;
    wrap.append(c.box);
    c.yes.focus();
    return undefined;
  });
  wrap.append(button, status);
  return wrap;
}

/** A disabled button with the reason next to it: an action that can't work, said plainly. */
const unavailable = (label, why) => h('span', { class: 'inline-action' }, h('button', { type: 'button', class: btn('secondary', { small: true }), disabled: true }, label), h('span', { class: 'hint' }, why));

// ---- fields: labels above, hints below, checked when the field is left (never on each keystroke) ----

/**
 * Why an input's value can't be sent, in words (the browser's own message is in its language and often vague), or ''
 * when it can. `f.invalid` overrides the words for a pattern.
 */
function fieldProblem(input, f = {}) {
  if (input.checkValidity()) return '';
  const v = input.validity;
  const name = (f.labelText || 'this field').replace(/^./u, (c) => c.toLowerCase());
  if (v.valueMissing) return input.tagName === 'SELECT' ? `Choose ${name}.` : `Enter ${name}.`;
  if (v.typeMismatch && input.type === 'email') return 'Enter a full email address, like name@partner.example.';
  if (v.typeMismatch) return `Check ${name}: it isn’t in the right form.`;
  if (v.patternMismatch) return f.invalid || `Check ${name}: it isn’t in the right form. The hint says what it takes.`;
  if (v.tooShort) return `At least ${input.getAttribute('minlength')} characters (now ${input.value.length}).`;
  if (v.tooLong) return `At most ${input.getAttribute('maxlength')} characters.`;
  if (v.rangeUnderflow) return `At least ${input.getAttribute('min')}.`;
  if (v.rangeOverflow) return `At most ${input.getAttribute('max')}.`;
  if (v.badInput || v.stepMismatch) return `Check ${name}: it isn’t a valid value.`;
  return `Check ${name}.`;
}

/** Marks one field valid or not (its error replaces its hint) and says whether it can be sent. */
function checkField(wrap, opts = {}) {
  const input = wrap.querySelector('input, select, textarea');
  if (!input || input.type === 'checkbox') return true;
  const problem = fieldProblem(input, wrap.fieldSpec);
  const error = wrap.querySelector('.jp-error');
  wrap.classList.toggle('is-invalid', !!problem);
  if (problem) input.setAttribute('aria-invalid', 'true');
  else input.removeAttribute('aria-invalid');
  if (error) error.replaceChildren(icon('warn'), problem);
  if (problem && opts.shake) {
    wrap.classList.remove('shake');
    void wrap.offsetWidth;
    wrap.classList.add('shake');
  }
  return !problem;
}

/**
 * Checks every field of a form (on submit): each problem is marked, the first one focused; true when all can be sent.
 * The page's own check, so the browser's bubbles never show (`novalidate`).
 */
function checkForm(el) {
  let first = null;
  for (const wrap of el.querySelectorAll('.jp-field')) if (!wrap.closest('[hidden]') && !checkField(wrap, { shake: true }) && !first) first = wrap;
  if (first) first.querySelector('input, select, textarea').focus();
  return !first;
}

/**
 * A labelled field around `input`: the label above (6 px), "optional" on the fields that are (required is the
 * default), the hint below, and its error in place of the hint once the field is left with a problem. `spec`:
 * {label, help, optional, optionalText, size, invalid}.
 */
function fieldBox(input, spec) {
  const id = input.getAttribute('id') || nextId(`f-${input.getAttribute('name') || 'field'}`);
  input.setAttribute('id', id);
  input.classList.add('jp-input');
  const helpId = `${id}-help`;
  const errId = `${id}-error`;
  input.setAttribute('aria-describedby', spec.help ? `${helpId} ${errId}` : errId);
  const wrap = h(
    'div',
    { class: `jp-field${spec.size ? ` ${spec.size}` : ''}` },
    h('label', { class: 'jp-label', for: id }, spec.label, spec.optional ? h('span', { class: 'opt' }, spec.optionalText || 'optional') : ''),
    input,
    spec.help ? h('span', { class: 'jp-hint', id: helpId }, richText(spec.help)) : '',
    h('span', { class: 'jp-error', id: errId, 'aria-live': 'polite' }),
  );
  wrap.fieldSpec = { invalid: spec.invalid, labelText: typeof spec.label === 'string' ? spec.label : '' };
  // Checked when it is left; a field already marked is cleared as soon as it is right, and never marked while typing.
  input.addEventListener('blur', () => checkField(wrap));
  input.addEventListener('input', () => {
    if (wrap.classList.contains('is-invalid') && !fieldProblem(input, wrap.fieldSpec)) checkField(wrap);
  });
  return wrap;
}

/** One field. A field: {name, label, type, options, placeholder, required, value, help, size, optional, invalid, …}. */
function field(f) {
  let input;
  const common = { name: f.name, required: f.required, placeholder: f.placeholder || undefined, pattern: f.pattern, minlength: f.minlength, maxlength: f.maxlength, min: f.min, max: f.max, autocomplete: f.autocomplete || 'off' };
  if (f.type === 'checkbox') return h('label', { class: 'jp-check' }, h('input', { name: f.name, type: 'checkbox', checked: !!f.value }), f.label);
  if (f.type === 'select') input = h('select', { name: f.name, required: f.required }, f.options.map((o) => h('option', { value: o.value ?? o, selected: (o.value ?? o) === f.value || undefined }, o.label ?? o)));
  else if (f.type === 'textarea') input = h('textarea', common, f.value ?? '');
  else input = h('input', { ...common, type: f.type || 'text', value: f.value ?? '' });
  // Required is the default: a field is marked optional unless it is required or says it isn't (`optional: false`).
  const optional = f.optional === undefined ? !f.required : f.optional;
  return fieldBox(input, { label: f.label, help: f.help, optional, optionalText: f.optionalText, size: f.size, invalid: f.invalid });
}

/**
 * A settings form's save bar (the design system's): it slides up at the first change, says how many fields changed,
 * and offers Discard (back to the values the page was read with) and Save (the form's submit).
 */
function saveBar(el, fieldsList, label) {
  const initial = new Map();
  const count = h('b', {}, '');
  const bar = h(
    'div',
    { class: 'jp-savebar fixed', role: 'region', 'aria-label': 'Unsaved changes', hidden: true },
    icon('bolt'),
    h('span', {}, count),
    h('button', { type: 'button', class: btn('ghost'), onclick: () => discard() }, 'Discard'),
    h('button', { type: 'button', class: btn('primary'), onclick: () => save() }, label),
  );
  const changed = () => fieldsList.filter((f) => (el.elements[f.name].type === 'checkbox' ? el.elements[f.name].checked : el.elements[f.name].value) !== initial.get(f.name));
  const update = () => {
    const n = changed().length;
    count.textContent = `${n} unsaved change${n === 1 ? '' : 's'}`;
    const show = n > 0 && !el.querySelector('.confirm');
    if (show && bar.hidden) bar.classList.add('on');
    bar.hidden = !show;
  };
  const discard = () => {
    for (const f of fieldsList) {
      const input = el.elements[f.name];
      if (input.type === 'checkbox') input.checked = initial.get(f.name);
      else input.value = initial.get(f.name);
      const wrap = input.closest('.jp-field');
      if (wrap) {
        wrap.classList.remove('is-invalid');
        input.removeAttribute('aria-invalid');
      }
    }
    update();
  };
  const save = () => {
    bar.hidden = true;
    el.dispatchEvent(new Event('submit', { cancelable: true }));
    // A problem in a field (or a cancelled confirmation) brings the bar back while the change is still unsaved.
    update();
  };
  for (const f of fieldsList) {
    const input = el.elements[f.name];
    initial.set(f.name, input.type === 'checkbox' ? input.checked : input.value);
    input.addEventListener('input', update);
    input.addEventListener('change', update);
  }
  return { bar, update };
}

/**
 * A form whose submit runs `action(values)` (after an in-page confirmation when `opts.confirm`), then re-renders.
 * Its submit is secondary unless `opts.primary` (the view's one primary action) or `opts.danger`. With
 * `opts.settings` it edits values that already exist: no submit button, the save bar instead.
 */
function form(fields, label, action, opts = {}) {
  const status = h('div');
  const submit = h('button', { type: 'submit', class: btn(opts.danger ? 'secondary' : opts.primary ? 'primary' : 'secondary', { dangerText: opts.danger }), hidden: !!opts.settings }, label);
  const actions = h('div', { class: 'form-actions' }, submit, opts.extra || '');
  let bar = null;
  const run = async (values) => {
    submit.disabled = true;
    submit.setAttribute('aria-busy', 'true');
    try {
      const out = await action(values);
      submit.disabled = false;
      submit.removeAttribute('aria-busy');
      if (opts.after) opts.after(out, status);
      else {
        if (opts.done) flash = typeof opts.done === 'function' ? opts.done(values, out) : opts.done;
        await render();
      }
    } catch (err) {
      submit.disabled = false;
      submit.removeAttribute('aria-busy');
      status.replaceChildren(errorBox(err));
      if (bar) bar.update();
    }
  };
  const el = h(
    'form',
    {
      class: `form${opts.vertical ? ' vertical' : ''}`,
      novalidate: true,
      onsubmit: (ev) => {
        ev.preventDefault();
        status.replaceChildren();
        if (!checkForm(el)) return undefined;
        const values = {};
        for (const f of fields) {
          const input = el.elements[f.name];
          values[f.name] = input.type === 'checkbox' ? input.checked : input.value;
        }
        if (!opts.confirm) return void run(values);
        if (actions.querySelector('.confirm')) return undefined;
        const text = typeof opts.confirm === 'function' ? opts.confirm(values) : opts.confirm;
        const close = () => {
          c.box.remove();
          submit.hidden = !!opts.settings;
          if (bar) bar.update();
        };
        const c = confirmStrip(
          text,
          opts.confirmLabel || label,
          opts.danger,
          () => {
            close();
            void run(values);
          },
          () => {
            close();
            (opts.settings ? el.querySelector('input, select, textarea') : submit).focus();
          },
        );
        submit.hidden = true;
        actions.append(c.box);
        c.yes.focus();
        return undefined;
      },
    },
    fields.map(field),
    actions,
  );
  if (opts.settings) {
    bar = saveBar(el, fields, label);
    el.append(bar.bar);
  }
  return h('div', {}, el, status);
}

/** A table. A header is a string or {text, num}; an empty table says `opts.empty` (what is missing, or what to do). */
/** USD micros as `$9.99` (rounded up to the cent, as the vault shows it). */
const usdMicros = (n) => `$${(Math.ceil(n / 10_000) / 100).toFixed(2)}`;

/** A mainnet demo signature's network, by its chain: an EVM chain ID, Stellar's `pubnet`, Solana's or Sui's `mainnet`. */
const demoNetworkLabel = (e) =>
  e.chain === 'solana' ? `Solana ${e.network}` : e.chain === 'sui' ? `Sui ${e.network}` : e.network === 'pubnet' ? 'Stellar public network' : `EVM chain ${e.network}`;

/**
 * The user's key exports and mainnet demo signatures (D428, D430; StaffUser.events), newest first; nothing when the
 * answer carries no `events` (a list row, or an older API).
 */
function userEventsBlock(u) {
  if (!Array.isArray(u.events)) return [];
  return [
    h('h3', {}, 'Key exports and mainnet demo signatures'),
    h('p', { class: 'hint' }, 'Kept 24 months, then deleted by the monthly retention job (and at once by an erasure request).'),
    table(
      ['When', 'What', 'App', 'Chain', 'Detail'],
      u.events.map((e) =>
        tr(
          time(e.at),
          e.kind === 'key_exported' ? badge('Key exported', 'warning') : badge('Mainnet demo signature (reported by the vault)', 'long'),
          e.appId === null ? h('span', { class: 'sub' }, BRAND.home) : h('code', {}, e.appId),
          e.chain ? chainLabel(e.chain) : e.appId === null ? `every chain (${BRAND.home})` : 'unknown (older export window)',
          e.kind === 'key_exported'
            ? e.appId === null
              ? `${BRAND.home} signed in again and derived the key (one sign-in opens every chain); the user may have shown or copied it.`
              : 'The export window signed in again and derived the key; the user may have shown or copied it.'
            : h('span', {}, `${demoNetworkLabel(e)}, about ${usdMicros(e.usdMicros || 0)} from `, h('code', {}, e.address), h('span', { class: 'sub' }, ' reported by the vault')),
        ),
      ),
      { empty: 'No key export and no mainnet demo signature in the last 24 months.' },
    ),
  ];
}

function table(headers, rows, opts = {}) {
  const hs = headers.map((x) => (typeof x === 'string' ? { text: x } : x));
  const body = rows.filter(Boolean);
  // A numeric column's cells are right-aligned like its header, whoever built the row.
  for (const row of body) {
    hs.forEach((x, i) => {
      const cell = row.children[i];
      if (x.num && cell) cell.classList.add('num');
    });
  }
  return h(
    'div',
    { class: `jp-table-wrap${opts.class ? ` ${opts.class}` : ''}` },
    h(
      'table',
      { class: `jp-table${hs.length <= 3 ? ' fit' : ''}` },
      h('thead', {}, h('tr', {}, hs.map((x) => h('th', { scope: 'col', class: [x.num ? 'num' : '', x.extra ? 'extra' : ''].filter(Boolean).join(' ') || undefined }, x.text)))),
      h('tbody', {}, body.length ? body : [h('tr', {}, h('td', { colspan: hs.length, class: 'empty' }, opts.empty || 'Nothing here yet.'))]),
    ),
  );
}

/** A row; a cell that is just a time (`time()`) doesn't wrap. */
const tr = (...cells) => h('tr', {}, cells.map((c) => h('td', {}, typeof c === 'string' && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC$/u.test(c) ? h('span', { class: 'nw' }, c) : c)));
/** Facts as the design system's key/value list: [label, value] rows; a value that isn't an id is set in body text. */
const facts = (rows) =>
  h(
    'dl',
    { class: 'jp-kv' },
    rows.filter(Boolean).flatMap(([k, v]) => [h('dt', {}, k), h('dd', { class: v instanceof Node && v.tagName === 'CODE' ? undefined : 'text' }, v)]),
  );
/** A setting as the design system's row: its title, one line of what it means, its control on the right. */
const settingRow = (title, text, control) => h('div', { class: 'jp-setting' }, h('span', {}, h('b', {}, title), h('small', {}, text)), control ? h('span', {}, control) : '');
/**
 * The design system's pager for the API's cursors: each item {href, text} a link (the page reads its query), or
 * {onclick, text} a button; `next` items get the chevron after their words, `first` before.
 */
function pager(items) {
  const list = items.filter(Boolean);
  if (!list.length) return '';
  return h(
    'nav',
    { class: 'jp-pager', 'aria-label': 'Pages' },
    list.map((it) => {
      const kids = [it.first ? icon('chevL') : '', it.text, it.first ? '' : icon('chevR')];
      return it.href ? h('a', { class: 'jp-page', href: it.href, 'data-link': true }, kids) : h('button', { type: 'button', class: 'jp-page', onclick: it.onclick }, kids);
    }),
  );
}
const lines = (s) => s.split(/[\s,]+/u).map((x) => x.trim()).filter(Boolean);

/** A record's details as `key: value` pairs (nested values as compact JSON), never one long JSON line. */
function detailPairs(v) {
  if (v === null || v === undefined) return '';
  if (typeof v !== 'object') return String(v);
  const entries = Object.entries(v);
  if (!entries.length) return '';
  return h('span', { class: 'kvs' }, entries.map(([k, x]) => h('span', {}, h('b', {}, `${k}: `), typeof x === 'object' && x !== null ? JSON.stringify(x) : String(x))));
}

/** An integer decimal string of 10^-decimals units, exactly (string arithmetic, never a float); '' when absent. */
function units(v, decimals) {
  if (v === undefined || v === null || v === '') return '';
  const s = String(v);
  if (!/^\d+$/u.test(s)) return s;
  const padded = s.padStart(decimals + 1, '0');
  const int = padded.slice(0, padded.length - decimals).replace(/^0+(?=\d)/u, '');
  const frac = padded.slice(padded.length - decimals).replace(/0+$/u, '');
  return frac ? `${int}.${frac}` : int;
}
const near = (yocto) => units(yocto, 24);
const usd = (micros) => (micros === undefined || micros === null ? '—' : units(micros, 6));
const enc = encodeURIComponent;
const thisMonth = () => new Date().toISOString().slice(0, 7);
const today = () => new Date().toISOString().slice(0, 10);

/** A filter form that writes its fields into the page's query string (GET), then re-renders. */
function queryForm(path, fields, label, opts = {}) {
  const params = new URLSearchParams(location.search);
  const el = h(
    'form',
    {
      class: 'form',
      novalidate: true,
      onsubmit: (ev) => {
        ev.preventDefault();
        if (!checkForm(el)) return;
        const q = new URLSearchParams();
        for (const f of fields) {
          const v = String(el.elements[f.name].value || '').trim();
          if (v) q.set(f.name, v);
        }
        history.pushState(null, '', `${path}?${q}`);
        render();
      },
    },
    fields.map((f) => field({ ...f, value: params.get(f.name) ?? f.value ?? '', optional: f.optional ?? false })),
    h('div', { class: 'form-actions' }, h('button', { type: 'submit', class: btn(opts.primary === false ? 'secondary' : 'primary') }, label)),
  );
  return el;
}

/** The organisations as select options, by name (the first page); `exclude` leaves some out. */
async function orgOptions(exclude = []) {
  const d = await api('GET', '/api/orgs');
  return d.orgs
    .filter((o) => !exclude.includes(o.id))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((o) => ({ value: o.id, label: `${o.id === LEGACY_ORG ? 'Legacy apps' : o.name} (${o.id})` }));
}

// ---- labels for the system's words ----

/** The system's words for a state's kind: ok, bad, critical (solid, with a dot), warning, info, who; none is neutral. */
const BADGE_TONE = { ok: 'success', bad: 'danger', critical: 'danger', warning: 'warning', info: 'info', who: 'primary' };
/** A state as the design system's badge; `kind` may add `long` (a phrase that wraps). */
function badge(text, kind) {
  const [k, ...more] = String(kind || '').split(/\s+/u).filter(Boolean);
  const tone = BADGE_TONE[k];
  const cls = ['jp-badge', tone ? `jp-badge-${tone}` : '', k === 'critical' ? 'solid' : '', ...more].filter(Boolean).join(' ');
  return h('span', { class: cls, 'data-kind': k || undefined }, k === 'critical' || k === 'ok' || k === 'warning' ? h('span', { class: 'dot', 'aria-hidden': 'true' }) : '', text);
}
const ORG_KIND = { partner: 'Partner', internal: 'Internal' };
const orgKind = (o) => (o.id === LEGACY_ORG ? 'Legacy' : ORG_KIND[o.kind] || o.kind);
const orgStatus = (s) => (s === 'frozen' ? badge('Frozen', 'bad') : badge('Active', 'ok'));
const envBadge = (e) => (e === 'live' ? badge('Live', 'info') : badge(e === 'test' ? 'Test' : e || 'unknown'));
/** Who suspended an app: the three switches of `suspendedBy`. */
const SUSPENDERS = [
  [1, BRAND.company],
  [2, 'the organisation-wide switch'],
  [4, 'the partner'],
];
const suspendedBy = (bits) => SUSPENDERS.filter(([b]) => bits & b).map(([, who]) => who);
function appState(a) {
  if (a.deleted) return badge('Deleted');
  if (a.suspendedBy) return h('span', {}, badge('Suspended', 'bad'), h('span', { class: 'sub' }, `by ${suspendedBy(a.suspendedBy).join(', ')}`));
  return badge('Active', 'ok');
}
// D916: `platform` is an org's platform key (its pkc_… id shown beside it); nothing writes it yet.
const ACTOR = { hana: `${BRAND.company} staff`, member: 'Member', system: 'System', link: 'Account link', platform: 'Platform key' };
const actor = (kind, id) => h('span', {}, ACTOR[kind] || kind, id ? h('span', { class: 'sub' }, id) : '');
const CHANGE_KIND = { origin_add: 'Add an origin', policy_set: 'Set an auto-approve policy', raw_sign_on: 'Turn raw signing on' };
const CHANGE_STATUS = { pending: ['Pending', 'warning'], active: ['In force', 'ok'], cancelled: ['Cancelled', ''], ended: ['Ended', ''] };
const changeStatus = (s) => badge(...(CHANGE_STATUS[s] || [s, '']));
/** The app-change log's kinds (`app_changes.kind`), in words: the same words as `@hana-id/console-core` `ACTION_TITLES` (this SPA has no build step; test-spa/log-kind.test.ts holds the two equal, D704). */
const LOG_KIND = {
  'app.created': 'App created',
  'app.deleted': 'App deleted',
  'app.suspended': 'App suspended',
  'app.resumed': 'Suspension lifted',
  'change.proposed': 'Change proposed',
  'change.announced': 'Change announced by email',
  'change.cancelled': 'Change cancelled',
  'change.expedited': 'Change put in force early',
  'key.created': 'Key created',
  'key.revoked': 'Key revoked',
  'key.rotated': 'Key rotated',
  'origin.proposed': 'Web address asked for',
  'origin.removed': 'Web address removed',
  'origin.frame_only': 'Web address set to work only inside your other pages',
  'org.security_contacts': 'Security contacts replaced',
  'scope.assigned': 'Wallet settings moved to this organisation',
  'scope.app_user_ids': 'Wallet settings marked as a shared wallet',
  'labels.proposed': 'Request labels proposed',
  'labels.removed': 'Request labels removed',
  'labels.activated': 'Request labels in force',
  'labels.blocked': 'Request labels blocked by Journear',
  'labels.allowed': 'Request labels allowed by Journear',
  'labels.switched_off': 'Request labels switched off by Journear',
  'labels.switched_on': 'Request labels switched back on by Journear',
  'labels.review_on': 'Journear review of request labels turned on',
  'labels.review_off': 'Journear review of request labels turned off',
};
/** D915: the words the API and the console use (`@hana-id/console-core` SHARED_WALLET_NO_AUTO_APPROVE; a test holds the copy). */
const SHARED_WALLET_NO_AUTO_APPROVE = 'Auto-approve is off for apps that share a wallet';

/**
 * D915: the app's scope marked as shared by several partners' apps (one way), or the app created by the platform; and,
 * for a test scope not marked yet, the one control that marks it, whose confirmation lists the scope's apps
 * (`scopeApps`: their names, or null when they couldn't be read). Live scopes can't be marked for now (after PR 145's
 * review; the API and the route refuse it too). Null for an API from before migration 0026.
 */
function sharedWalletRow(app, orgId, ro, scopeApps) {
  if (app.sharedScope === undefined) return null;
  const scope = app.scopeId;
  const listed = scopeApps === null ? ' (Its apps couldn’t be read: check them on the organisation’s page first.)' : ` Its apps: ${scopeApps.join(', ')}.`;
  const text = app.sharedScope
    ? 'On: several partners’ apps share this scope’s wallet. Auto-approve is off for every app on it. This can’t be undone.'
    : app.createdByKind === 'platform'
      ? 'This scope isn’t marked as shared, but the platform created this app, so auto-approve is off for it.'
      : app.environment === 'test'
        ? 'Off: this scope isn’t marked as shared by several partners’ apps.'
        : 'Off. Only a test scope can be marked as shared for now: a live shared scope needs its own security review first.';
  const control =
    ro || app.sharedScope || app.environment !== 'test'
      ? ''
      : actionButton(
          'Mark the scope as shared',
          () => api('POST', `/api/scopes/${encodeURIComponent(scope)}/app-user-ids`, { orgId }),
          `Mark scope ${scope} as shared by several partners’ apps? Auto-approve is then off for every app on it, for good: this can’t be undone. It is refused while any app on the scope has an auto-approve policy in force or waiting.${listed}`,
          true,
          { done: 'The scope is marked as shared. Auto-approve is off for every app on it.' },
        );
  return settingRow('Shared wallet', text, control);
}

/** The app's ways to sign in, in words. */
const SIGN_IN_WORDS = { google: 'Google', email: 'Email only', 'google,email': 'Google and email' };

/**
 * D919 (migration 0030): which User ID the app gives its users, fixed when it was created. 'app': its own, on a scope
 * marked as shared (the Support ID lookup finds those too since D925); 'scope': the person's one User ID for the scope's
 * apps, and on a marked scope the app was made before the mark. Null for an API from before 0030.
 */
function userIdsRow(app) {
  if (app.userIds !== 'app' && app.userIds !== 'scope') return null;
  const text =
    app.userIds === 'app'
      ? 'Its own: each person gets a User ID and Support ID on this app that no other app has. The Support ID lookup finds a person by either.'
      : app.sharedScope
        ? 'The scope’s: this app was made before the scope was marked as shared, so it keeps the User IDs it already had.'
        : 'The scope’s: each person has the same User ID and Support ID on every app of this scope.';
  return settingRow('User IDs', text, '');
}

const logKind = (k) => h('span', {}, LOG_KIND[k] || k, LOG_KIND[k] ? h('span', { class: 'sub' }, h('code', {}, k)) : '');

// ---- navigation ----

// The screens, grouped by the task staff come for; System status (D425) first, the landing page. Reports, statements and rates are C12's; Security & monitoring, the
// pending-upgrades page and the playbooks are C14's; retention is C13's; Users is C8b's (D275); the Support ID lookup is
// C15's (D394–D396, D399).
const NAV_GROUPS = [
  { title: 'Overview', items: [{ path: '/status', label: 'Status' }] },
  { title: 'Partners', items: [{ path: '/orgs', label: 'Organisations' }] },
  { title: 'Support', items: [{ path: '/users', label: 'Users' }, { path: '/support', label: 'Support ID lookup' }] },
  {
    title: 'Security',
    items: [
      { path: '/security/monitoring', label: 'Security & monitoring' },
      { path: '/security', label: 'Feed and notices' },
      { path: '/labels', label: 'Partner labels' },
      { path: '/platform-queue', label: 'Platform queue' },
      { path: '/security/upgrades', label: 'Pending upgrades' },
      { path: '/security/playbooks', label: 'Playbooks' },
      { path: '/audit', label: 'Audit log' },
    ],
  },
  { title: 'Email login', items: [{ path: '/email/issuer', label: 'Email issuer' }, { path: '/email/links', label: 'Account links' }] },
  { title: 'Money', items: [{ path: '/reports', label: 'Reports' }, { path: '/statements', label: 'Statements' }, { path: '/rates', label: 'Rates' }] },
  { title: 'System', items: [{ path: '/retention', label: 'Retention' }] },
];
const NAV = NAV_GROUPS.flatMap((g) => g.items);

/** The path of the signed-in staff member's own page (D951), linked under "Signed in as", not in the menu. */
const ACCOUNT_PATH = '/account';

/** "Signed in as" under the menu, with the low-key link to Your account (marked current on that page). */
function renderWho() {
  const who = document.getElementById('who');
  if (!who || !me) return;
  const here = location.pathname === ACCOUNT_PATH;
  who.replaceChildren(
    h('span', {}, `Signed in as ${me.email}`),
    h('a', { href: ACCOUNT_PATH, 'data-link': true, class: here ? 'active' : undefined, 'aria-current': here ? 'page' : undefined }, 'Your account'),
  );
}

function renderNav() {
  renderWho();
  const nav = document.getElementById('nav');
  // The longest nav path the current path is under is the active one (/security/playbooks/x → Playbooks).
  const under = (p) => location.pathname === p || location.pathname.startsWith(`${p}/`) || (p === '/status' && location.pathname === '/');
  const active = NAV.filter((n) => under(n.path)).sort((a, b) => b.path.length - a.path.length)[0];
  nav.replaceChildren(
    ...NAV_GROUPS.map((g) => {
      const id = `nav-${g.title.toLowerCase()}`;
      return h('div', { class: 'nav-group', role: 'group', 'aria-labelledby': id }, h('h2', { id }, g.title), g.items.map((n) => h('a', { href: n.path, 'data-link': true, class: n === active ? 'active' : undefined, 'aria-current': n === active ? 'page' : undefined }, n.label)));
    }),
  );
}

/** Set by a navigation: the next render moves focus to the page's heading (keyboard and screen-reader users). */
let focusHeading = false;

document.addEventListener('click', (ev) => {
  const a = ev.target.closest && ev.target.closest('a[data-link]');
  if (!a || ev.metaKey || ev.ctrlKey || ev.shiftKey) return;
  ev.preventDefault();
  history.pushState(null, '', a.getAttribute('href'));
  focusHeading = true;
  render();
});
window.addEventListener('popstate', () => {
  focusHeading = true;
  render();
});

// ---- organisations ----

/** Set by "Invite a new partner" on the Legacy apps page: the organisations page opens with its invite form open. */
let openInvite = false;

function newPartnerForm() {
  return form(
    [
      { name: 'newOrgName', label: 'Organisation name', placeholder: 'Lumen Pay', required: true, help: 'As the partner wants it shown in their console.' },
      { name: 'email', type: 'email', label: 'First owner’s email', placeholder: 'owner@partner.example', required: true, autocomplete: 'off', help: 'They get a link by email. It works once that email has gone out (within 5 minutes).' },
      {
        name: 'kind',
        type: 'select',
        label: 'Type',
        optional: false,
        options: [
          { value: 'partner', label: 'Partner' },
          { value: 'internal', label: `Internal (${BRAND.company}’s own apps)` },
        ],
      },
    ],
    'Send invite',
    (v) => api('POST', '/api/invites', { email: v.email, role: 'owner', newOrgName: v.newOrgName, kind: v.kind }),
    { primary: true, done: (v) => `Invite sent to ${v.email.trim()} for the new organisation “${v.newOrgName.trim()}”. The email goes out within 5 minutes; follow it under Pending invites. The organisation is listed here once they accept.` },
  );
}

/**
 * An invite to an organisation that doesn't exist yet (D696), in plain words: what happened last, and when it ended.
 * Ended ones are kept 30 days by the console's list.
 */
function newOrgInviteState(i, now) {
  if (i.acceptedAt) return { open: false, text: 'Accepted', kind: 'ok', at: i.acceptedAt };
  if (i.revokedAt) return { open: false, text: 'Revoked', kind: '', at: i.revokedAt };
  if (i.expiresAt <= now) return { open: false, text: 'Expired', kind: '', at: i.expiresAt };
  if (i.notifiedAt) return { open: true, text: 'Email sent, waiting for them to accept', kind: 'info' };
  return { open: true, text: 'Waiting for the email to go out', kind: 'warning' };
}

/** "Pending invites" on the Organisations page (D696): new organisations' first-owner invites, open and recently ended. */
function pendingInvitesPanel(read) {
  if (!read.ok) return panel('Pending invites', {}, errorBox(read.e));
  const invites = Array.isArray(read.v && read.v.invites) ? read.v.invites : [];
  if (!invites.length) return '';
  const now = Date.now();
  return panel(
    'Pending invites',
    { anchor: 'pending-invites', hint: 'Invites to organisations that don’t exist yet: each one is created when its first owner accepts. A link works only once its email has gone out (the job runs every 5 minutes), and expires 7 days after the invite was created here: the wait for the email counts against those 7 days. Ended invites stay here for 30 days.' },
    table(
      ['Organisation', 'Type', 'Invited', 'State', 'Sent', 'Expires', ''],
      invites.map((i) => {
        const st = newOrgInviteState(i, now);
        const name = i.newOrgName;
        return tr(
          named(name, i.id),
          ORG_KIND[i.newOrgKind] || i.newOrgKind || '',
          i.email,
          h('span', {}, badge(st.text, `${st.kind} long`), st.at ? h('span', { class: 'sub' }, time(st.at)) : ''),
          i.notifiedAt ? when(i.notifiedAt) : h('span', { class: 'muted' }, 'not yet'),
          // An accepted or revoked invite no longer expires; an open or expired one shows when.
          !i.acceptedAt && !i.revokedAt ? when(i.expiresAt) : '',
          st.open ? actionButton('Revoke', () => api('POST', `/api/invites/${encodeURIComponent(i.id)}/revoke`), `Revoke the invite for ${i.email} to the new organisation “${name}”? Its link stops working, and the organisation isn’t created.`, true, { done: `The invite for ${i.email} was revoked.` }) : '',
        );
      }),
    ),
    read.v.truncated ? h('p', { class: 'hint' }, 'Showing the first 100: open invites first, then the newest.') : '',
  );
}

async function orgsPage(main) {
  const cursor = new URLSearchParams(location.search).get('cursor');
  // The pending invites are read beside the list; their failure is said in their panel and doesn't fail the page.
  const [data, pending] = await Promise.all([
    api('GET', `/api/orgs${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`),
    api('GET', '/api/invites/new-orgs').then((v) => ({ ok: true, v }), (e) => ({ ok: false, e })),
  ]);
  const invite = disclosure('Invite a new partner', panel('Invite a new partner', { hint: 'Creates the organisation when its first owner accepts. Then create their apps, or move their existing scope from Legacy apps.' }, newPartnerForm()), { primary: true, open: openInvite });
  openInvite = false;
  // Legacy apps last: it is a holding place, not a partner.
  const list = [...data.orgs].sort((a, b) => (a.id === LEGACY_ORG) - (b.id === LEGACY_ORG));
  main.append(
    pageHead('Organisations', { subtitle: 'Partners and their apps. Start here to onboard a partner, change an app or freeze an organisation.', actions: [invite.button] }),
    invite.box,
    pendingInvitesPanel(pending),
    panel(
      `${data.orgs.length} organisation${data.orgs.length === 1 ? '' : 's'}`,
      {},
      table(
        ['Organisation', 'Type', 'Status', 'Created'],
        list.map((o) =>
          tr(
            o.id === LEGACY_ORG ? h('span', {}, link(`/orgs/${encodeURIComponent(o.id)}`, 'Legacy apps'), h('span', { class: 'sub' }, 'Scopes from before organisations, waiting to be moved to their partner')) : h('span', {}, link(`/orgs/${encodeURIComponent(o.id)}`, o.name), h('span', { class: 'sub' }, h('code', {}, o.id))),
            orgKind(o),
            orgStatus(o.status),
            when(o.createdAt),
          ),
        ),
        { empty: 'No organisation yet. Use “Invite a new partner” to create the first one.' },
      ),
      pager([cursor ? { href: '/orgs', text: 'First page', first: true } : null, data.next ? { href: `/orgs?cursor=${encodeURIComponent(data.next)}`, text: 'Next page' } : null]),
    ),
  );
}

function membersPanel(o, d) {
  const owners = d.members.filter((m) => m.role === 'owner' && !m.disabled);
  const inviteForm = form(
    [
      { name: 'email', type: 'email', label: 'Email', placeholder: 'person@partner.example', required: true },
      {
        name: 'role',
        type: 'select',
        label: 'Role',
        optional: false,
        options: [
          { value: 'viewer', label: 'Viewer (read only)' },
          { value: 'owner', label: 'Owner' },
        ],
        help: 'A new owner waits for the owner-grant period first; every owner and security contact is told.',
      },
    ],
    'Send invite',
    (v) => api('POST', '/api/invites', { email: v.email, role: v.role, orgId: o.id }),
    { done: (v) => `Invite sent to ${v.email.trim()}. The email goes out within 5 minutes; the link works from then.` },
  );
  return panel(
    'Members',
    { anchor: 'members', hint: owners.length ? '' : 'No active owner: invite one, so the organisation can manage its apps.' },
    table(
      ['Person', 'Role', 'Since', 'Status', ''],
      d.members.map((m) =>
        tr(
          named(m.email, m.userId),
          m.pendingOwnerFrom ? h('span', {}, 'Viewer', h('span', { class: 'sub' }, `owner from ${time(m.pendingOwnerFrom)}`)) : m.role === 'owner' ? 'Owner' : 'Viewer',
          when(m.roleSince),
          m.disabled ? badge('Disabled', 'bad') : badge('Active', 'ok'),
          h(
            'div',
            { class: 'cell-actions' },
            actionButton(m.role === 'owner' ? 'Make viewer' : 'Make owner', () => api('POST', `/api/orgs/${encodeURIComponent(o.id)}/members/${encodeURIComponent(m.userId)}`, { role: m.role === 'owner' ? 'viewer' : 'owner' }), m.role === 'owner' ? `Make ${m.email} a viewer? They keep read access only.` : `Make ${m.email} an owner? They wait for the owner-grant period first, and every owner and security contact is emailed.`, false, { done: `Role changed for ${m.email}.` }),
            actionButton('Remove', () => api('POST', `/api/orgs/${encodeURIComponent(o.id)}/members/${encodeURIComponent(m.userId)}`, { role: null }), `Remove ${m.email} from ${o.name}? They lose access to it at once.`, true, { done: `${m.email} was removed.` }),
            actionButton(m.disabled ? 'Enable user' : 'Disable user', () => api('POST', `/api/users/${encodeURIComponent(m.userId)}/disable`, { disabled: !m.disabled }), m.disabled ? null : `Disable ${m.email} everywhere, in every organisation? Their sessions end at once.`, !m.disabled, { done: m.disabled ? `${m.email} can sign in again.` : `${m.email} is disabled.` }),
          ),
        ),
      ),
      { empty: 'No member yet. Invite the first owner below.' },
    ),
    h('h3', {}, 'Invite someone'),
    inviteForm,
  );
}

function invitesPanel(d) {
  if (!d.invites.length) return '';
  const now = Date.now();
  const state = (i) => (i.acceptedAt ? badge('Accepted', 'ok') : i.revokedAt ? badge('Revoked') : i.expiresAt <= now ? badge('Expired') : i.notifiedAt ? badge('Open', 'info') : badge('Email not sent yet', 'warning'));
  return panel(
    'Invites',
    { hint: 'An invite works only once its email has gone out (the job runs every 5 minutes).' },
    table(
      ['Email', 'Role', 'Sent', 'Expires', 'State', ''],
      d.invites.map((i) =>
        tr(
          named(i.email, i.id),
          i.role === 'owner' ? 'Owner' : 'Viewer',
          i.notifiedAt ? when(i.notifiedAt) : h('span', { class: 'muted' }, 'not yet'),
          when(i.expiresAt),
          state(i),
          // Open invites only: an accepted, revoked or expired one can't be revoked (not_pending).
          !i.acceptedAt && !i.revokedAt && i.expiresAt > now ? actionButton('Revoke', () => api('POST', `/api/invites/${encodeURIComponent(i.id)}/revoke`), `Revoke the invite for ${i.email}? Its link stops working.`, true, { done: `The invite for ${i.email} was revoked.` }) : '',
        ),
      ),
    ),
  );
}

function grantsPanel(d) {
  if (!d.grants.length) return '';
  const byId = new Map(d.members.map((m) => [m.userId, m.email]));
  const invites = new Map(d.invites.map((i) => [i.id, i.email]));
  return panel(
    'Pending owner grants',
    { hint: 'A new owner waits this period so the other owners can react. Cancelling keeps the person as a viewer.' },
    table(
      ['Person', 'Granted by', 'Emailed', 'Owner from', ''],
      d.grants.map((g) =>
        tr(
          named(byId.get(g.userId) || invites.get(g.inviteId) || 'Unknown person', g.userId || g.inviteId || ''),
          actor(g.grantedByKind, g.grantedBy),
          g.notifiedAt ? when(g.notifiedAt) : h('span', { class: 'muted' }, 'not yet'),
          g.ownerFrom ? when(g.ownerFrom) : h('span', { class: 'muted' }, 'when the invite is accepted'),
          actionButton('Cancel grant', () => api('POST', `/api/owner-grants/${encodeURIComponent(g.id)}/cancel`), 'Cancel this owner grant? The person stays a viewer.', true, { done: 'The owner grant was cancelled.' }),
        ),
      ),
    ),
  );
}

function appsTable(o, apps) {
  return table(
    ['App', 'Environment', 'Scope', 'State', { text: 'Origins', num: true }, { text: 'Pending changes', num: true }],
    apps.map((a) => tr(h('span', {}, link(`/orgs/${encodeURIComponent(o.id)}/apps/${encodeURIComponent(a.id)}`, a.name), h('span', { class: 'sub' }, h('code', {}, a.id))), envBadge(a.environment), mono(a.scopeId), appState(a), String(a.activeOrigins), a.pendingChanges ? h('strong', {}, String(a.pendingChanges)) : '0')),
    { empty: 'No app yet.' },
  );
}

/** The legacy scopes as select options (read when staff open "Move a legacy scope here"). */
async function legacyScopeOptions() {
  const d = await api('GET', `/api/orgs/${LEGACY_ORG}`);
  const scopes = new Map();
  for (const a of d.apps) {
    if (!scopes.has(a.scopeId)) scopes.set(a.scopeId, []);
    if (!a.deleted) scopes.get(a.scopeId).push(`${a.name} (${a.environment})`);
  }
  return [...scopes].map(([scopeId, names]) => ({ value: scopeId, label: `${scopeId}: ${names.join(', ') || 'deleted apps only'}` }));
}

function appsPanel(o, d) {
  // createApp refuses an organisation without a security contact; moving a legacy scope here doesn't need one.
  const blocked = d.flags.noSecurityContacts ? 'Add a security contact before creating an app: an organisation without one can’t get new apps.' : '';
  // The table is refreshed in place after "Create app", so the confirmation (with the publishable key) stays on screen.
  const tableBox = h('div', {}, appsTable(o, d.apps));
  const refreshApps = async (status) => {
    try {
      const fresh = await api('GET', `/api/orgs/${encodeURIComponent(o.id)}`);
      tableBox.replaceChildren(appsTable(o, fresh.apps));
    } catch {
      status.append(h('p', { class: 'hint' }, 'The app list above couldn’t be refreshed: reload the page to see the new app in it.'));
    }
  };
  const create = disclosure(
    'Create an app',
    h(
      'div',
      {},
      h('h3', {}, 'Create an app'),
      form(
        [
          { name: 'scopeId', label: 'Scope id', placeholder: 's…', required: true, help: 'The id `scope:register` printed (“Register a scope for this organisation” above prepares that command). The scope must be registered on chain, and each of its Google-account owners on chain must be an owner of this organisation, or the app is refused (scope_conflict).' },
          { name: 'environment', type: 'select', label: 'Environment', optional: false, options: [{ value: 'test', label: 'Test' }, { value: 'live', label: 'Live' }] },
          { name: 'name', label: 'App name', placeholder: 'Lumen Pay checkout', required: true },
          { name: 'origins', label: 'Allowed origins', placeholder: 'https://app.partner.example', size: 'wide', help: 'Space or comma separated. The security contacts are emailed and they take effect after the waiting period.' },
        ],
        'Create app',
        (v) => api('POST', '/api/apps', { orgId: o.id, scopeId: v.scopeId, environment: v.environment, name: v.name, origins: lines(v.origins) }),
        {
          after: (out, status) => {
            status.replaceChildren(note('ok', `Created ${out.app.id}`, h('p', {}, 'Its publishable key (give it to the partner; it is also listed on the app’s page): ', h('code', {}, out.publishableKey)), h('p', {}, link(`/orgs/${encodeURIComponent(o.id)}/apps/${encodeURIComponent(out.app.id)}`, 'Open the app'))));
            return refreshApps(status);
          },
        },
      ),
    ),
  );
  const move = disclosure(
    'Move a legacy scope here',
    h('div', {}, h('h3', {}, 'Move a legacy scope here'), loading('Reading Legacy apps…')),
    {
      onOpen: async (box) => {
        if (box.dataset.loaded) return;
        box.dataset.loaded = '1';
        try {
          const options = await legacyScopeOptions();
          box.replaceChildren(
            h('h3', {}, 'Move a legacy scope here'),
            options.length
              ? form([{ name: 'scopeId', type: 'select', label: 'Legacy scope', optional: false, options, size: 'wide', help: 'Every app of the scope moves.' }], 'Move scope', (v) => api('POST', `/api/scopes/${encodeURIComponent(v.scopeId)}/assign`, { orgId: o.id }), { confirm: (v) => `Move scope ${v.scopeId} and every app in it into ${o.name}? If the scope has Google-account owners on chain, each must be an owner of that organisation first, or the move is refused (scope_conflict). This can’t be undone from the console.`, done: (v) => `Scope ${v.scopeId} now belongs to ${o.name}.` })
              : emptyState('Legacy apps is empty', 'Every legacy scope already belongs to an organisation.'),
          );
        } catch (err) {
          box.dataset.loaded = '';
          box.replaceChildren(errorBox(err));
        }
      },
    },
  );
  return panel(
    'Apps',
    { actions: blocked ? [move.button] : [create.button, move.button] },
    blocked ? note('warn', '', blocked) : '',
    tableBox,
    blocked ? '' : create.box,
    move.box,
  );
}

// ---- registering a scope (D651, D656–D658): the page prepares, one command runs it ----

/** A Google `sub`: digits (up to 255). Nothing else is offered as an owner or put in a command. */
const SUB_RE = /^[0-9]{1,255}$/u;
/** The contract's owner limit (`A scope needs 1 to 5 owners`). */
const MAX_SCOPE_OWNERS = 5;
const isDevEnvName = (name) => /^(local|sandbox)/u.test(name || '');

/**
 * Who can be an on-chain owner of a new scope for this organisation: its owners now (role owner, not disabled, with a
 * Google account recorded), since "Create an app" refuses a scope with any other Google-account owner. Everyone else
 * the partner might expect to see is listed with why not yet.
 */
function scopeOwnerCandidates(d) {
  const owners = [];
  const later = [];
  for (const m of d.members) {
    if (m.role === 'owner' && !m.disabled && typeof m.sub === 'string' && SUB_RE.test(m.sub)) owners.push(m);
    else if (m.role === 'owner' && m.disabled) later.push({ email: m.email, why: 'disabled: enable the user first' });
    else if (m.role === 'owner') later.push({ email: m.email, why: 'no Google account recorded for this member' });
    else if (m.pendingOwnerFrom) later.push({ email: m.email, why: `an owner only from ${time(m.pendingOwnerFrom)} (the owner-grant period): until then “Create an app” would refuse a scope they own` });
  }
  const now = Date.now();
  for (const i of d.invites) {
    if (i.role === 'owner' && !i.acceptedAt && !i.revokedAt && !(i.expiresAt < now)) later.push({ email: i.email, why: 'invited as an owner, hasn’t accepted yet: their Google account is known only once they accept' });
  }
  return { owners, later };
}

/**
 * The exact `admin <env> scope:register` commands for the choices (a dry run, then the one that sends), and what is
 * wrong with them. `cfg` is GET /api/me's `scopeRegistration` (the manifest's owner and council); the checks are the
 * contract's and createApp's. A new scope logs in through Hana's shared client (`--allow-shared`), or by email alone
 * (`choice.emailOnly`: `--email-only`, no Google client and no shared login). The partner's own client is added later
 * with its client proof (D656), never as an unproven `--client` here.
 */
function scopeRegisterPlan(cfg, env, d, choice) {
  const problems = [];
  const warnings = [];
  if (!cfg) problems.push('This admin console can’t prepare the command: its Worker has no SCOPE_REGISTRATION setting. Run its `gen` for this env and deploy it again.');
  if (!/^[a-z0-9-]{1,40}$/u.test(env || '')) problems.push('This admin console doesn’t know its env name.');
  if (choice.subs.length === 0) problems.push('Tick at least one owner: a scope needs one to five on-chain owners.');
  if (choice.subs.length > MAX_SCOPE_OWNERS) problems.push(`A scope has at most ${MAX_SCOPE_OWNERS} owners on chain: tick ${MAX_SCOPE_OWNERS} or fewer.`);
  if (choice.subs.some((s) => !SUB_RE.test(s))) problems.push('An owner’s Google account isn’t a Google account id (digits).');
  const councilProposes = cfg && cfg.ownerKind === 'sputnik' && !cfg.devCouncilKeys;
  if (councilProposes && !cfg.councilMembers.includes(choice.member)) problems.push('Choose the council member who runs it (your own council account).');
  const sharedReady = cfg && cfg.sharedClientIds.some((id) => !/UNSET/u.test(id));
  if (choice.emailOnly && cfg && !cfg.emailLogin) problems.push('This env has no email sign-in, so a scope here can’t be email only.');
  if (cfg && !choice.emailOnly && !sharedReady) warnings.push('This env has no shared Google client yet, so logins won’t work until one is set and deploy-contract has run set_shared_clients.');
  if (d.flags.noSecurityContacts) warnings.push('This organisation has no security contact: registering doesn’t need one, but “Create an app” does. Add one under Security contacts first.');
  if (problems.length) return { problems, warnings, dryRun: null, send: null };
  const parts = ['pnpm --filter @hana-id/scripts run admin', env, 'scope:register', choice.emailOnly ? '--email-only' : '--allow-shared'];
  for (const sub of choice.subs) parts.push('--owner-google', sub);
  let signs;
  let prints;
  if (cfg.ownerKind === 'sputnik' && cfg.devCouncilKeys) {
    parts.push('--member', cfg.councilMembers[0], '--approve-with', cfg.councilMembers[1]);
    signs = `Run them from the repo root on the machine that holds \`.secrets/${env}/council/\`. The second proposes \`admin_register_scope\` to the council DAO and casts both votes (${cfg.councilMembers[0]} and ${cfg.councilMembers[1]}), so the scope is registered when it ends.`;
    prints = '`Registered scope: s…` and the next step: copy that scope id.';
  } else if (councilProposes) {
    parts.push('--member', choice.member);
    signs = `Run them as ${choice.member}: the second proposes \`admin_register_scope\` to the council DAO and prints what each other member signs; the scope is registered when the second approval lands.`;
    prints = '`Proposed #…` and the vote each member signs. The vote that passes it shows the new scope id in its `scope_registered` event: ask that member for it.';
  } else {
    signs = `Run them from the repo root: ${cfg.owner}, the contract owner, signs \`admin_register_scope\` with its key from \`~/.near-credentials\`.`;
    prints = '`Registered scope: s…` and the next step: copy that scope id.';
  }
  if (choice.emailOnly) signs += ' The command works out the new scope’s id first: if another scope is registered before this one, nothing is registered, and it says to run it again.';
  const dryRun = parts.join(' ');
  return { problems, warnings, dryRun, send: `${dryRun} --yes`, signs, prints };
}

/**
 * Before a command is copied: the organisation's members read again, so an owner removed, demoted or disabled since
 * the page was read can't reach the chain. Null when every ticked account is still a usable owner, else why not.
 */
async function ownersStillCurrent(orgId, subs) {
  const fresh = await api('GET', `/api/orgs/${encodeURIComponent(orgId)}`);
  const now = new Set(scopeOwnerCandidates(fresh).owners.map((m) => m.sub));
  const gone = subs.filter((s) => !now.has(s));
  return gone.length ? `Not copied: ${gone.length === 1 ? 'an owner you ticked is' : `${gone.length} owners you ticked are`} no longer an owner of this organisation (removed, made a viewer or disabled since this page was read). Reload the page and choose again.` : null;
}

function scopePanel(o, d) {
  const cfg = me && me.scopeRegistration ? me.scopeRegistration : null;
  const env = me ? me.env : '';
  const { owners, later } = scopeOwnerCandidates(d);
  const readAt = Date.now();
  const hint = 'A scope holds this partner’s users’ wallets on chain; its owners are the Google accounts that may change it later (clients, owners, shared login). Registering one is a council action: this panel prepares the exact command and sends nothing.';
  const laterList = later.length
    ? h('div', {}, h('h3', {}, 'Not included'), h('ul', { class: 'not-included' }, later.map((x) => h('li', {}, x.email, h('span', { class: 'sub' }, x.why)))))
    : '';
  if (!owners.length) {
    return panel(
      'Register a scope for this organisation',
      { anchor: 'register-scope', hint },
      emptyState('Waiting for the partner', 'The command needs each owner’s Google account, which is known only once they accept their invite. Invite the partner’s first owner (Members), ask them to accept it, then come back here.'),
      laterList,
    );
  }
  const out = h('div', { class: 'scope-plan', 'aria-live': 'polite' });
  // Nobody is ticked by default: on-chain ownership outlives the organisation (D657), so each one is a choice.
  const ownerBoxes = owners.map((m) => ({ m, input: h('input', { type: 'checkbox', name: 'scopeOwner', value: m.userId }) }));
  const councilProposes = cfg && cfg.ownerKind === 'sputnik' && !cfg.devCouncilKeys;
  // Email only is offered where the env has email sign-in; the shared Google login stays the default.
  const signInRadios = cfg && cfg.emailLogin ? ['google', 'email'].map((v) => h('input', { type: 'radio', name: 'scopeSignIn', value: v, checked: v === 'google' })) : [];
  const memberRadios = councilProposes ? cfg.councilMembers.map((a) => h('input', { type: 'radio', name: 'scopeMember', value: a })) : [];
  const update = () => {
    const subs = ownerBoxes.filter((b) => b.input.checked).map((b) => b.m.sub);
    const member = (memberRadios.find((r) => r.checked) || { value: '' }).value;
    const emailOnly = signInRadios.some((r) => r.checked && r.value === 'email');
    const plan = scopeRegisterPlan(cfg, env, d, { subs, member, emailOnly });
    const parts = [];
    for (const w of plan.warnings) parts.push(note('warn', '', w));
    if (plan.problems.length) parts.push(note('warn', 'Not ready yet', ...plan.problems));
    else {
      const check = () => ownersStillCurrent(o.id, subs);
      parts.push(
        h('h3', {}, 'The commands'),
        h('p', { class: 'hint' }, richText(plan.signs)),
        h('p', { class: 'step-label' }, '1. Check what it will send (prints the call, sends nothing):'),
        commandBlock(plan.dryRun, { beforeCopy: check, label: 'Copy the dry run' }),
        h('p', { class: 'step-label' }, richText('2. Send it (the same command with `--yes`):')),
        commandBlock(plan.send, { beforeCopy: check, label: 'Copy the command that sends' }),
        h('p', { class: 'hint' }, richText(`Owners as read at ${time(readAt)}; each Copy reads them again. The second prints ${plan.prints}`)),
        h('h3', {}, 'Then'),
        h(
          'ol',
          { class: 'steps' },
          h('li', {}, `${d.flags.noSecurityContacts ? 'Add a security contact (below), then use' : 'Use'} “Create an app” under Apps with the scope id the command printed. Its first app makes the scope a test or a live scope for good, so a live app later gets a scope of its own.`),
          h('li', {}, emailOnly ? 'Give the partner the app id and the publishable key: its users sign in by email, and there is nothing to set up for Google. An on-chain owner adds their origins and signing policy in their console.' : 'Give the partner the app id and the publishable key. An on-chain owner adds their origins and signing policy in their console, and their own Google client from the scope’s wallet settings page in their console if they want one.'),
        ),
      );
    }
    out.replaceChildren(...parts);
  };
  for (const b of ownerBoxes) b.input.addEventListener('change', update);
  for (const r of [...memberRadios, ...signInRadios]) r.addEventListener('change', update);
  const form = h(
    'div',
    { class: 'scope-form' },
    h('p', { class: 'hint' }, 'Order matters: the partner accepts their invite first (so their Google account is known), then the command, then “Create an app”.'),
    h(
      'fieldset',
      { class: 'choices' },
      h('legend', {}, 'On-chain owners'),
      h('p', { class: 'hint' }, `This organisation’s owners who have accepted their invite. Each one ticked becomes an on-chain owner: they can add origins, set signing policies and change the scope from their console. At most ${MAX_SCOPE_OWNERS}.`),
      note('warn', '', 'An on-chain owner stays one after leaving this organisation or being disabled here: removing them takes an on-chain owner’s “set the on-chain owners” proposal and the scope’s timelock. Tick only people who should hold that.'),
      ownerBoxes.map((b) => h('label', { class: 'jp-check' }, b.input, h('span', {}, b.m.email, h('span', { class: 'sub' }, 'Google account ', h('code', {}, b.m.sub))))),
    ),
    laterList,
    h(
      'fieldset',
      { class: 'choices' },
      h('legend', {}, 'How users sign in'),
      signInRadios.length
        ? h(
            'div',
            { class: 'jp-cards' },
            h('label', { class: 'jp-choice' }, signInRadios[0], h('span', { class: 't' }, 'Google'), h('span', { class: 'd' }, 'Email can be added later.')),
            h('label', { class: 'jp-choice' }, signInRadios[1], h('span', { class: 't' }, 'Email only'), h('span', { class: 'd' }, 'No Google at all. Works at once, with nothing for the partner to set up.')),
          )
        : '',
      h('p', {}, `Google: through ${BRAND.company}’s shared Google login (`, h('code', {}, '--allow-shared'), '): it works at once, and Google’s consent screen shows our name, not the partner’s.'),
      h('p', { class: 'hint' }, 'A partner who wants their own Google client adds it from the scope’s wallet settings page in their console once the scope exists: that takes a sign-in with their client, which proves they control it, and the contract’s timelock. They can then turn shared login off there. Journear never registers a client id a partner sends, since nothing would prove it is theirs.'),
    ),
    councilProposes
      ? h(
          'fieldset',
          { class: 'choices' },
          h('legend', {}, 'Who runs it'),
          h('p', { class: 'hint' }, 'The council member whose key signs the proposal (yours). The others approve with their own keys.'),
          h('div', { class: 'jp-cards' }, memberRadios.map((r) => h('label', { class: 'jp-choice' }, r, h('span', { class: 't' }, h('code', {}, r.value)), h('span', { class: 'd' }, 'Signs the proposal; the others approve it.')))),
        )
      : '',
    out,
  );
  update();
  const content = h('div', {}, form);
  if (d.apps.some((a) => !a.deleted)) {
    // An organisation that already has its apps rarely needs another scope: keep the form one click away.
    const more = disclosure('Prepare a scope:register command', content);
    return panel('Register a scope for this organisation', { anchor: 'register-scope', hint, actions: [more.button] }, more.box);
  }
  return panel('Register a scope for this organisation', { anchor: 'register-scope', hint }, content);
}

function contactsPanel(o, d) {
  return panel(
    'Security contacts',
    { anchor: 'contacts', hint: 'They are emailed about every app change and security event of this organisation.' },
    d.securityContacts.length ? '' : emptyState('No security contact yet', 'Add at least one: the organisation can’t get apps until it has one.', 'mail'),
    // A settings form: the current list in its field, the save bar at the first change, then the confirmation.
    form(
      [{ name: 'emails', label: 'Contacts', placeholder: 'a@partner.example, b@partner.example', value: d.securityContacts.join(', '), required: true, size: 'wide', help: 'Comma or space separated. Saving replaces the whole list; the old and the new contacts are emailed.' }],
      'Save contacts',
      (v) => api('PUT', `/api/orgs/${encodeURIComponent(o.id)}/security-contacts`, { emails: lines(v.emails) }),
      { settings: true, confirmLabel: 'Replace contacts', confirm: (v) => `Replace the security contacts with ${lines(v.emails).join(', ')}? The old and the new contacts are emailed.`, done: 'Security contacts replaced.' },
    ),
  );
}

// ---- platform keys (D918): a network's backend's keys, staff's register, approve, stop and cancel, and the switch ----

const KEY_STATE = { awaiting_acceptance: ['Awaiting acceptance', 'warning'], waiting: ['Waiting', 'warning'], in_force: ['Working', 'ok'], cancelled: ['Cancelled', 'unknown'], revoked: ['Stopped', 'critical'], expired: ['Expired', 'unknown'] };

/** The org's platform keys and the switch: GET /api/orgs/:org/platform. Turning the switch on names every key still working or waiting (the review, L5). */
async function platformPanel(main, o) {
  const id = encodeURIComponent(o.id);
  const box = h('div', {}, loading());
  main.append(panel('Platform keys', { anchor: 'platform', hint: 'Keys the organisation’s backend signs its platform requests with: it creates and manages test apps on its shared wallets with them. A staff-registered key works only once an owner of each scope accepts it, or a second staff member approves it.' }, box));
  let d;
  try {
    d = await api('GET', `/api/orgs/${id}/platform`);
  } catch (err) {
    box.replaceChildren(errorBox(err));
    return;
  }
  const live = d.keys.filter((k) => k.state === 'awaiting_acceptance' || k.state === 'waiting' || k.state === 'in_force');
  const rows = d.keys.map((k) => {
    const [label, tone] = KEY_STATE[k.state] || [k.state, 'neutral'];
    const by = k.proposedByKind === 'hana' ? `Journear staff (${k.proposedByEmail || k.proposedBy})` : `member ${k.proposedBy}`;
    const actions = [];
    if (k.state === 'awaiting_acceptance' || k.state === 'waiting') actions.push(actionButton('Cancel', () => api('POST', `/api/orgs/${id}/platform-keys/${encodeURIComponent(k.id)}/cancel`, {}), `Cancel the key “${k.label}”? It never starts working.`, true, { done: 'Key cancelled.' }));
    if (k.state === 'awaiting_acceptance' || k.state === 'waiting' || k.state === 'in_force') actions.push(actionButton('Stop', () => api('POST', `/api/orgs/${id}/platform-keys/${encodeURIComponent(k.id)}/revoke`, { reason: 'Stopped by Journear staff from the admin portal' }), `Stop the key “${k.label}” now? It stops at once for good, and web addresses it asked for that still wait are cancelled.`, true, { done: 'Key stopped.' }));
    return tr(
      h('span', {}, k.label, h('span', { class: 'sub' }, mono(k.id))),
      h(
        'span',
        {},
        badge(label, tone),
        k.heldUntil
          ? h('span', { class: 'sub' }, `held until ${time(k.heldUntil)}: the security contacts changed recently`)
          : k.activeFrom && (k.state === 'waiting' || k.state === 'in_force')
            ? h('span', { class: 'sub' }, `${k.state === 'waiting' ? 'from' : 'since'} ${time(k.activeFrom)}`)
            : '',
        k.state === 'in_force' || k.lastUsedAt ? h('span', { class: 'sub' }, k.lastUsedAt ? `last used ${time(k.lastUsedAt)}` : 'not used yet') : '',
      ),
      mono(k.thumbprint),
      k.scopes.map((s) => mono(s)),
      h('span', {}, by, h('span', { class: 'sub' }, time(k.proposedAt))),
      h('div', { class: 'row' }, actions),
    );
  });
  const switchBox = d.platform.enabled
    ? actionButton('Switch platform keys off', () => api('POST', `/api/orgs/${id}/platform-switch`, { enabled: false, reason: 'Switched off by Journear staff from the admin portal' }), `Switch platform keys off for ${o.name}? Every key stops working at once, and its waiting keys and waiting web addresses are cancelled.`, true, { done: 'Platform keys are off for this organisation.' })
    : d.platform.frozen
      ? unavailable('Switch platform keys on', 'The organisation is frozen')
      : actionButton(
          'Switch platform keys on',
          () => api('POST', `/api/orgs/${id}/platform-switch`, { enabled: true, reason: 'Switched on by Journear staff after reviewing every key', reviewedKeys: live.map((k) => k.id) }),
          live.length ? `Turning them on, you confirm you reviewed every key still working or waiting: ${live.map((k) => `${k.label} (${k.id})`).join(', ')}. Stop any you don’t recognise first.` : `Switch platform keys on for ${o.name}? It has no key yet.`,
          false,
          { done: 'Platform keys are on for this organisation.' },
        );
  // A staff key waiting for its acceptance: a second staff member approves it here, with how they checked it.
  const approvals = d.keys
    .filter((k) => k.state === 'awaiting_acceptance')
    .map((k) =>
      h(
        'div',
        {},
        h('h3', {}, `Approve “${k.label}”`),
        me && me.email && k.proposedByEmail && me.email.toLowerCase() === k.proposedByEmail.toLowerCase()
          ? unavailable('Approve', 'You registered it: a second staff member approves it')
          : form(
              [{ name: 'reason', label: 'How you checked it with the network', required: true, size: 'wide', help: 'At least 20 characters. You can’t approve a key you registered.' }],
              'Approve',
              (v) => api('POST', `/api/orgs/${id}/platform-keys/${encodeURIComponent(k.id)}/approve`, { reason: v.reason }),
              { done: 'Key approved: it is announced, then waits 24 hours unless an owner confirms it.' },
            ),
      ),
    );
  box.replaceChildren(
    h('p', {}, d.platform.enabled ? 'Platform keys are on for this organisation.' : 'Platform keys are off for this organisation: no key works.', d.platform.frozen ? ' The organisation is frozen: its keys don’t work until it is unfrozen.' : ''),
    h('div', { class: 'row' }, switchBox),
    // D930: the org's quotas (`platform_orgs`; raised by a reviewed D1 write, docs/operations.md "Platform API").
    h('p', { class: 'hint' }, `Limits: at most ${d.platform.maxApps} apps made by its keys, ${d.platform.creationsPerDay} new apps a day, ${d.platform.proposalsPerDay} web addresses asked for a day. Raised by a reviewed database change (operations.md, “Platform API”).`),
    table(['Key', 'State', 'Fingerprint', 'Scopes', 'Registered by', ''], rows, { empty: 'No platform key yet.' }),
    ...approvals,
    h('h3', {}, 'Register a key'),
    form(
      [
        { name: 'label', label: 'Label', placeholder: 'Production backend', required: true },
        { name: 'scopeIds', label: 'Scopes (one or two)', placeholder: 's1, s2', required: true },
        { name: 'publicKey', label: 'Public key (PEM or JWK)', type: 'textarea', required: true, size: 'wide', help: 'The network’s ECDSA P-256 public key. Never a private key.' },
        { name: 'reason', label: 'How you checked it with the network', required: true, size: 'wide', help: 'At least 20 characters: who read the fingerprint back to you, and how.' },
      ],
      'Register the key',
      (v) => api('POST', `/api/orgs/${id}/platform-keys`, { label: v.label, scopeIds: lines(v.scopeIds), publicKey: v.publicKey, reason: v.reason }),
      { done: 'Key registered: it waits for an owner of each scope to accept it, or a second staff member to approve it.' },
    ),
  );
  if (d.keys.length) box.append(await platformActivity(o.id));
}

/** A platform call's outcome in words (D930). */
const callOutcome = (c) => (c.status < 300 ? badge('Worked', 'ok') : c.status === 429 ? badge('Limit reached', 'warning') : badge('Refused', 'critical'));

/**
 * D930: the org's platform calls, newest first (GET /api/orgs/:org/platform-calls), 50 a page with Older: what the
 * backend did with its keys, which key, the app, the outcome, the request id and the caller's network.
 */
async function platformActivity(orgId, before) {
  const box = h('div', { class: 'platform-activity' }, h('h3', {}, 'Activity'));
  let d;
  try {
    d = await api('GET', `/api/orgs/${encodeURIComponent(orgId)}/platform-calls${before ? `?before=${before}` : ''}`);
  } catch (err) {
    box.append(errorBox(err));
    return box;
  }
  const rows = d.calls.map((c) =>
    tr(
      time(c.at),
      h('span', {}, ROUTE_WORDS[`${c.method} ${c.route}`] || `${c.method} ${c.route}`, h('span', { class: 'sub' }, mono(`${c.method} ${c.route}`))),
      c.appId ? link(`/orgs/${encodeURIComponent(orgId)}/apps/${encodeURIComponent(c.appId)}`, c.appId) : '',
      mono(c.keyId),
      h('span', {}, callOutcome(c), c.code ? h('span', { class: 'sub' }, mono(c.code)) : ''),
      mono(c.ipPrefix || ''),
      mono(c.requestId),
    ),
  );
  box.append(table(['When', 'What', 'App', 'Key', 'Result', 'From', 'Request ID'], rows, { empty: 'No platform request yet.' }));
  if (d.next) {
    const more = h('button', { type: 'button', class: btn('secondary', { small: true }) }, 'Older');
    more.addEventListener('click', async () => box.replaceWith(await platformActivity(orgId, d.next)));
    box.append(h('div', { class: 'row' }, more));
  }
  return box;
}

/** The platform API's routes in words (console-core platform-words.ts keeps the same; test-spa holds them equal). */
const ROUTE_WORDS = {
  'GET /v1/platform/credential': 'Read its own key',
  'POST /v1/platform/credential/revoke': 'Stop its own key',
  'POST /v1/platform/apps': 'Create an app',
  'GET /v1/platform/apps': 'List apps',
  'GET /v1/platform/apps/:appId': 'Read an app',
  'POST /v1/platform/apps/:appId/origins': 'Ask for web addresses',
  'POST /v1/platform/apps/:appId/origins/remove': 'Remove web addresses',
  'POST /v1/platform/changes/:changeId/cancel': 'Cancel a waiting web address',
  'POST /v1/platform/apps/:appId/suspend': 'Suspend or resume an app',
  'POST /v1/platform/apps/:appId/keys': 'Create a publishable key',
  'POST /v1/platform/apps/:appId/keys/:keyId/revoke': 'Revoke a publishable key',
  'GET /v1/platform/usage': 'Read the usage report',
  'GET /v1/platform/apps/:appId/usage': 'Read an app’s usage',
};

/**
 * D930 (docs/partner-platform-spec.md A11): the platform queue. Every web address a platform key asked for that isn't
 * working yet, and every platform key still waiting, across organisations, soonest first, so staff see each before it
 * works. Cancelling a web address is on its app's page; a key's Stop and Cancel are on its organisation's page. D931
 * (piece P10): the web addresses staff added to a platform-created app or a shared wallet that wait for a second person
 * (another staff member confirms them here, with a reason; never the one who added them), and every web address a
 * second person confirmed in the last 7 days, for review after the fact (suspend the app or remove it on its page).
 */
async function platformQueuePage(main) {
  main.append(pageHead('Platform queue', { subtitle: 'What networks’ platform keys asked for that isn’t working yet: each web address waits at least 24 hours after its email, or less if an owner confirms it, and each key waits for its acceptance or its time. Below them, staff web addresses waiting for a second person, and what a second person confirmed in the last 7 days. Check each one; cancel or remove a web address on its app’s page, a key on its organisation’s page.' }));
  const q = await api('GET', '/api/platform-queue');
  const left = (at) => (typeof at === 'number' ? (at > Date.now() ? `in ${Math.max(1, Math.round((at - Date.now()) / 3_600_000))} h` : 'due now') : '');
  const origins = q.origins.map((o) =>
    tr(
      h('span', {}, o.idn ? h('span', {}, o.display, ' ', badge('IDN', 'warning')) : o.display, o.idn ? h('span', { class: 'sub' }, mono(o.origin)) : '', frameOnlyMark(o)),
      h('span', {}, link(`/orgs/${encodeURIComponent(o.orgId)}/apps/${encodeURIComponent(o.appId)}`, o.appName), h('span', { class: 'sub' }, mono(o.appId)), h('span', { class: 'sub' }, link(`/orgs/${encodeURIComponent(o.orgId)}#platform`, o.orgId))),
      h('span', {}, o.keyLabel || '', h('span', { class: 'sub' }, mono(o.keyId))),
      h('span', {}, o.notifiedAt ? h('span', {}, time(o.activeFrom), h('span', { class: 'sub' }, left(o.activeFrom))) : badge('Email not sent yet', 'warning'), h('span', { class: 'sub' }, `asked for ${time(o.proposedAt)}`)),
    ),
  );
  main.append(
    panel(
      'Web addresses waiting',
      { hint: 'Asked for by a platform key, not working yet. A web address comes into force by itself when its time comes, unless someone cancels it.' },
      table(['Web address', 'App and organisation', 'Platform key', 'Works from'], origins, { empty: 'No web address waiting.' }),
    ),
  );
  const keys = q.keys.map((k) => {
    const [label, tone] = KEY_STATE[k.state] || [k.state, 'neutral'];
    return tr(
      h('span', {}, k.label, h('span', { class: 'sub' }, mono(k.id))),
      link(`/orgs/${encodeURIComponent(k.orgId)}#platform`, k.orgId),
      h('span', {}, badge(label, tone), k.heldUntil ? h('span', { class: 'sub' }, `held until ${time(k.heldUntil)}`) : k.activeFrom ? h('span', { class: 'sub' }, `from ${time(k.activeFrom)} (${left(k.activeFrom)})`) : ''),
      k.proposedByKind === 'hana' ? `Journear staff (${k.proposedByEmail || k.proposedBy})` : `member ${k.proposedBy}`,
      time(k.proposedAt),
    );
  });
  main.append(panel('Platform keys waiting', { hint: 'Registered, not working yet: awaiting an owner’s acceptance, or announced and waiting for an owner’s confirmation or their time.' }, table(['Key', 'Organisation', 'State', 'Registered by', 'Registered'], keys, { empty: 'No platform key waiting.' })));
  main.append(secondPersonPanel(q.secondPerson || [], left));
  main.append(confirmedPanel(q.confirmed || []));
}

/**
 * D934: a web address the app may use only inside its other web addresses (a network's widget), as a badge under the
 * address; nothing for any other (a row the API sends without the field reads as usable anywhere).
 */
const FRAME_ONLY_WORDS = 'Only inside the app’s other web addresses';
const frameOnlyMark = (o) => (o && o.frameOnly === true ? h('span', { class: 'sub' }, badge(FRAME_ONLY_WORDS, 'info long')) : '');

/** A web address with its decoded form and the lookalike flag (the queue's way), and its frame-only mark (D934). */
const queueOrigin = (o) => h('span', {}, o.idn ? h('span', {}, o.display, ' ', badge('IDN', 'warning')) : o.display, o.idn ? h('span', { class: 'sub' }, mono(o.origin)) : '', frameOnlyMark(o));
const queueApp = (o) => h('span', {}, link(`/orgs/${encodeURIComponent(o.orgId)}/apps/${encodeURIComponent(o.appId)}`, o.appName), h('span', { class: 'sub' }, mono(o.appId)), h('span', { class: 'sub' }, link(`/orgs/${encodeURIComponent(o.orgId)}`, o.orgId)));
/** A staff member by their Access identity, "(you)" when it is the one signed in. */
const staffWho = (sub) => h('span', {}, `${BRAND.company} staff`, h('span', { class: 'sub' }, mono(sub)), me && me.sub === sub ? h('span', { class: 'sub' }, '(you)') : '');

/** D931: the second staff member's reason, at least 20 characters (console-core STAFF_CONFIRM_REASON_MIN). */
const STAFF_CONFIRM_REASON_MIN = 20;

/** The Confirm action of one staff request on one app: a reason, then AdminRpc.confirmStaffOrigins over its web addresses. */
function staffConfirmControl(group) {
  const ready = group.filter((o) => typeof o.notifiedAt === 'number');
  if (!ready.length) return h('span', { class: 'muted' }, 'Its email hasn’t gone out yet, so it can’t be confirmed yet.');
  const first = ready[0];
  const many = ready.length > 1;
  const d = disclosure(
    'Confirm…',
    form(
      [{ name: 'reason', type: 'textarea', label: 'Why you confirm it, and how you checked', placeholder: 'Checked with Aisyah (owner) on a call to her listed number that these are their sites', required: true, minlength: STAFF_CONFIRM_REASON_MIN, maxlength: 1000, size: 'wide', help: 'At least 20 characters. Kept in the audit log, with your name. The organisation’s members can read it in their activity log, so write nothing private.' }],
      'Confirm',
      (v) => api('POST', '/api/platform/confirm-staff-origins', { orgId: first.orgId, appId: first.appId, changeIds: ready.map((o) => o.changeId), reason: v.reason }),
      {
        confirm: `Confirm ${many ? `these ${ready.length} web addresses` : first.origin} for ${first.appName}? ${many ? 'They start' : 'It starts'} working at once. The organisation’s security contacts and owners are emailed, with a link to remove ${many ? 'each one' : 'it'}.`,
        done: many ? 'Confirmed. The web addresses work now.' : 'Confirmed. The web address works now.',
        vertical: true,
      },
    ),
  );
  d.button.classList.add('jp-btn-sm');
  return h('div', { class: 'inline-action' }, d.button, d.box);
}

/** D931: staff web addresses on a platform-created app or a shared wallet waiting for a second person, one row per request and app. */
function secondPersonPanel(rows, left) {
  const groups = [];
  for (const o of rows) {
    const g = groups.find((x) => x[0].requestId === o.requestId && x[0].appId === o.appId);
    if (g) g.push(o);
    else groups.push([o]);
  }
  const trs = groups.map((g) => {
    const o = g[0];
    const sent = g.map((x) => x.notifiedAt).filter((x) => typeof x === 'number');
    const from = g.map((x) => x.activeFrom).filter((x) => typeof x === 'number');
    // Three columns, so the table fits its panel at desktop width: the Confirm… control under the web addresses, who
    // added them under the app, and the two times together.
    return tr(
      h('div', { class: 'stack' }, ...g.map(queueOrigin), staffConfirmControl(g)),
      h('div', { class: 'stack' }, queueApp(o), h('span', {}, 'Added by ', staffWho(o.proposedBy), h('span', { class: 'sub' }, time(o.proposedAt)))),
      h(
        'div',
        { class: 'stack' },
        sent.length ? h('span', {}, 'Email sent ', time(Math.min(...sent))) : badge('Email not sent yet', 'warning'),
        from.length ? h('span', {}, 'Starts working if nobody confirms: ', time(Math.max(...from)), h('span', { class: 'sub' }, left(Math.max(...from)))) : '',
      ),
    );
  });
  return panel(
    'Waiting for a second person',
    { hint: 'Web addresses Journear staff added to a platform-created app or an app on a shared wallet. Each starts working 24 hours after its email unless a second person confirms it sooner: another staff member here, or an owner in the partner portal. The staff member who added it can’t confirm it.' },
    table(['Web address', 'App, organisation and who added it', 'When'], trs, { empty: 'Nothing is waiting for a second person.' }),
  );
}

/** After PR 159's second review: whether the organisation was told of a confirmation (its email, with the removal link). */
function noticeState(o) {
  if (o.notice === 'sent') return h('span', { class: 'sub' }, 'Organisation told');
  if (o.notice === 'not_sent') return h('span', { class: 'sub' }, badge('Not told', 'bad'), ` the email failed ${o.noticeFailures} times`);
  if (o.notice === 'retrying') return h('span', { class: 'sub' }, badge('Email retrying', 'warning'), ` failed ${o.noticeFailures} ${o.noticeFailures === 1 ? 'time' : 'times'} so far`);
  return h('span', { class: 'sub' }, 'Email not sent yet');
}

/** D931: every web address a second person confirmed in the last 7 days, newest first: in force before staff see it here. */
function confirmedPanel(rows) {
  const asked = (o) => (o.proposedByKind === 'platform' ? actor('platform', o.proposedBy) : staffWho(o.proposedBy));
  const by = (o) => (o.confirmedByKind === 'hana' ? staffWho(o.confirmedBy) : h('span', {}, 'An owner', h('span', { class: 'sub' }, mono(o.confirmedBy))));
  const trs = rows.map((o) =>
    tr(
      queueOrigin(o),
      queueApp(o),
      asked(o),
      h('span', {}, by(o), h('span', { class: 'sub' }, time(o.confirmedAt))),
      h('span', {}, o.removed ? badge('Removed since', '') : badge('Working', 'ok'), noticeState(o)),
    ),
  );
  return panel(
    'Confirmed in the last 7 days',
    { hint: 'They started working when they were confirmed. Review each one: if one looks wrong, open its app to suspend the app or remove the web address. “Email retrying” is tried again, at most an hour apart, for 7 days after the confirmation; “Not told” means the email to the organisation kept failing for 7 days: tell its owners yourself (docs/operations.md, notice_stuck).' },
    table(['Web address', 'App and organisation', 'Asked for by', 'Confirmed by', 'Now'], trs, { empty: 'Nothing was confirmed in the last 7 days.' }),
  );
}

function dangerPanel(o, legacy) {
  const id = encodeURIComponent(o.id);
  return panel(
    'Danger zone',
    { danger: true },
    h(
      'div',
      { class: 'stack' },
      legacy
        ? ''
        : h(
            'div',
            {},
            h('h3', {}, o.status === 'frozen' ? 'Unfreeze' : 'Freeze the organisation'),
            h('p', { class: 'hint' }, 'Frozen: its members are signed out, and every console write except cancels and kill switches is refused. Apps keep working.'),
            actionButton(o.status === 'frozen' ? 'Unfreeze' : 'Freeze', () => api('POST', `/api/orgs/${id}/freeze`, { frozen: o.status !== 'frozen' }), o.status === 'frozen' ? null : `Freeze ${o.name}? Its members are signed out and every console write but cancels and kill switches is refused.`, o.status !== 'frozen', { done: o.status === 'frozen' ? `${o.name} is unfrozen.` : `${o.name} is frozen.` }),
          ),
      h(
        'div',
        {},
        h('h3', {}, 'Suspend every app'),
        h('p', { class: 'hint' }, 'The organisation-wide switch: logins to every app stop at once. Lifting it doesn’t lift a suspension set by Journear on one app or by the partner.'),
        h(
          'div',
          { class: 'row' },
          actionButton('Suspend every app', () => api('POST', `/api/orgs/${id}/suspend`, { suspended: true }), `Suspend every app of ${legacy ? 'Legacy apps' : o.name}? Logins stop at once.`, true, { done: 'Every app is suspended.' }),
          actionButton('Lift the organisation-wide suspension', () => api('POST', `/api/orgs/${id}/suspend`, { suspended: false }), null, false, { done: 'The organisation-wide suspension is lifted.' }),
        ),
      ),
    ),
  );
}

async function changesPanel(main, orgId) {
  const box = h('div', {}, loading());
  main.append(panel('Recent app changes', { hint: 'Every change to this organisation’s apps, newest first.' }, box));
  try {
    const changes = await api('GET', `/api/orgs/${encodeURIComponent(orgId)}/changes`);
    box.replaceChildren(changesTable(changes.changes));
  } catch (err) {
    box.replaceChildren(errorBox(err));
  }
}

/** Legacy apps (org_legacy): no members, no invites, no freeze; its scopes wait to be moved to their partner. */
async function legacyPage(main, d) {
  const o = d.org;
  const scopes = new Map();
  for (const a of d.apps) {
    if (!scopes.has(a.scopeId)) scopes.set(a.scopeId, []);
    scopes.get(a.scopeId).push(a);
  }
  let targets = null;
  const moveCell = (scopeId, apps) => {
    const live = apps.filter((a) => !a.deleted);
    const box = h('div', { hidden: true });
    const moveBtn = h(
      'button',
      {
        type: 'button',
        class: btn('secondary', { small: true }),
        'aria-expanded': 'false',
        onclick: async () => {
          const open = box.hidden;
          box.hidden = !open;
          moveBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
          if (!open || box.dataset.loaded) return;
          box.dataset.loaded = '1';
          box.replaceChildren(loading('Reading organisations…'));
          try {
            targets = targets || (await orgOptions([LEGACY_ORG]));
            box.replaceChildren(
              targets.length
                ? form(
                    [{ name: 'orgId', type: 'select', label: 'Move to', optional: false, options: targets, help: 'Every app of the scope moves.' }],
                    'Move scope',
                    (v) => api('POST', `/api/scopes/${encodeURIComponent(scopeId)}/assign`, { orgId: v.orgId }),
                    {
                      confirm: (v) => `Move scope ${scopeId} (${live.length} app${live.length === 1 ? '' : 's'}) to ${(targets.find((t) => t.value === v.orgId) || { label: v.orgId }).label}? If the scope has Google-account owners on chain, each must be an owner of that organisation first, or the move is refused (scope_conflict). This can’t be undone from the console.`,
                      done: (v) => `Scope ${scopeId} now belongs to ${(targets.find((t) => t.value === v.orgId) || { label: v.orgId }).label}. Its apps are on that organisation’s page.`,
                    },
                  )
                : emptyState('No organisation to move it to', 'Invite the partner’s first owner to a new organisation first.'),
            );
            const first = box.querySelector('select');
            if (first) first.focus();
          } catch (err) {
            box.dataset.loaded = '';
            box.replaceChildren(errorBox(err));
          }
        },
      },
      'Move to an organisation',
    );
    return h('div', { class: 'inline-action' }, moveBtn, box);
  };
  main.append(
    pageHead('Legacy apps', {
      back: { href: '/orgs', text: 'Organisations' },
      subtitle: 'The scopes from before organisations existed. Each waits to be moved to its partner’s organisation.',
      meta: [orgStatus(o.status), badge('No members'), mono(o.id)],
      actions: [h('button', { type: 'button', class: btn('primary'), onclick: () => ((openInvite = true), (focusHeading = true), go('/orgs')) }, 'Invite a new partner')],
    }),
    note('info', 'Nobody can be invited to Legacy apps, and it can’t be frozen', 'To onboard a partner whose app is here: invite their first owner to a new organisation, then use “Move to an organisation” on the scope. If the scope has Google-account owners on chain, each must be an owner of that organisation first, or the move is refused (scope_conflict).'),
    panel(
      'Scopes waiting for an organisation',
      { hint: 'Moving a scope moves every app in it.' },
      table(
        ['Scope', 'Apps', ''],
        [...scopes].map(([scopeId, apps]) =>
          tr(
            mono(scopeId),
            h('div', {}, apps.map((a) => h('div', {}, link(`/orgs/${LEGACY_ORG}/apps/${encodeURIComponent(a.id)}`, a.name), ' ', envBadge(a.environment), a.deleted ? [' ', badge('Deleted')] : a.suspendedBy ? [' ', badge('Suspended', 'bad')] : ''))),
            moveCell(scopeId, apps),
          ),
        ),
        { empty: 'Every legacy scope already belongs to an organisation.' },
      ),
    ),
    contactsPanel({ ...o, name: 'Legacy apps' }, d),
  );
  await changesPanel(main, o.id);
  main.append(dangerPanel(o, true));
}

async function orgPage(main, orgId) {
  const d = await api('GET', `/api/orgs/${encodeURIComponent(orgId)}`);
  const o = d.org;
  if (o.id === LEGACY_ORG) return legacyPage(main, d);
  main.append(
    pageHead(o.name, {
      back: { href: '/orgs', text: 'Organisations' },
      meta: [orgStatus(o.status), ORG_KIND[o.kind] || o.kind, mono(o.id), `created ${time(o.createdAt)}`],
      actions: [h('button', { type: 'button', class: btn('primary'), onclick: () => main.querySelector('#members input[name=email]').focus() }, 'Invite someone')],
    }),
  );
  if (o.status === 'frozen') main.append(note('error', 'This organisation is frozen', 'Its members are signed out and console writes are refused, except cancels and kill switches. Unfreeze it in the danger zone at the bottom of the page.'));
  if (d.flags.noSecurityContacts) main.append(note('warn', 'No security contact', 'This organisation can’t get apps until it has one, and its notices go to the Journear security alias only. Add one under Security contacts.'));
  if (d.flags.ownersNotContacts.length) main.append(note('warn', 'Owners who aren’t security contacts', `${d.flags.ownersNotContacts.join(', ')}: add them under Security contacts so they hear about changes to their apps.`));
  main.append(membersPanel(o, d), invitesPanel(d), grantsPanel(d), scopePanel(o, d), appsPanel(o, d), contactsPanel(o, d));
  await platformPanel(main, o);
  await changesPanel(main, o.id);
  main.append(dangerPanel(o, false));
  return undefined;
}

function changesTable(changes) {
  return table(
    ['When', 'What', 'App', 'By', 'Details'],
    changes.map((c) => tr(h('span', {}, time(c.at), h('span', { class: 'sub' }, `#${c.seq}`)), logKind(c.kind), mono(c.appId || ''), actor(c.actorKind, c.actorId), detailPairs(c.detail))),
    { empty: 'No app change yet.' },
  );
}

// ---- one app ----

/**
 * The staff "Propose origins" help: the origin rules the API applies (console-core originProblem) and what differs for a
 * staff proposal (the full waiting period always, never the loopback waiver; refused for one waiting period after the
 * scope moved to this organisation).
 */
function originsHelp(app) {
  const loopback = app.environment === 'test' && isDevEnvName(me && me.env);
  return [
    'Space or comma separated, each an origin only (scheme, host, port; no path): https with a real host name',
    loopback ? ', or on this test app in a dev env `http://localhost:<port>` and `http://localhost:*`.' : '.',
    ' A staff proposal always waits the full period after its email',
    loopback ? ' (only the partner’s own proposal of a localhost origin takes effect at once)' : '',
    ', and is refused for one waiting period after the scope moved to this organisation.',
    fourEyes(app) ? ` ${FOUR_EYES_WAIT}` : '',
  ].join('');
}

/**
 * D931 (four eyes): staff web addresses on an app the platform created, or on a shared wallet, wait for a second person:
 * they start working 24 hours after their email unless another staff member (Platform queue) or an owner (partner
 * portal) confirms them sooner.
 */
const fourEyes = (app) => app.createdByKind === 'platform' || app.sharedScope === true;
const FOUR_EYES_WAIT = 'On this app a web address you add waits 24 hours after its email unless a second person confirms it: another staff member in the Platform queue, or an owner in the partner portal. You can’t confirm your own.';

/**
 * H3 (docs/partner-platform-spec.md A11; D930): the mainnet demo on an app that shares one wallet with other apps (its
 * scope marked as shared, or the platform created it) asks staff to confirm this as well.
 */
const SHARED_WALLET_MAINNET_WARNING = 'This app shares one wallet with every app on its scope. Real money signed here comes from the same wallet as on the network’s other sites.';

async function appPage(main, orgId, appId) {
  const { app } = await api('GET', `/api/apps/${encodeURIComponent(appId)}?org=${encodeURIComponent(orgId)}`);
  const base = `/api/apps/${encodeURIComponent(app.id)}`;
  const legacy = orgId === LEGACY_ORG;
  main.append(
    pageHead(app.name, {
      crumbs: [{ href: '/orgs', text: 'Organisations' }, { href: `/orgs/${encodeURIComponent(orgId)}`, text: legacy ? 'Legacy apps' : orgId }],
      meta: [envBadge(app.environment), appState(app), app.createdByKind === 'platform' ? badge('Made by the platform', 'long') : '', mono(app.id), h('span', {}, 'scope ', mono(app.scopeId))],
    }),
  );
  if (app.deleted) main.append(note('warn', 'This app is deleted', 'Its keys are revoked. Nothing here can be changed.'));
  // D930: an app a network's backend created with its platform key (docs/partner-platform-spec.md A11).
  if (app.createdByKind === 'platform')
    main.append(
      note(
        'info',
        'Created by the platform',
        `The organisation’s backend created this app with its platform key ${app.createdByKey || ''} and manages it: its web addresses (each waits at least 24 hours after its email), its suspension and its publishable keys. Journear’s suspension and deleting the app stay staff’s.`,
      ),
    );

  // Suspensions: one switch each for Hana, the organisation and the partner.
  const bits = [1, 2, 4].filter((b) => app.suspendedBy & b);
  main.append(
    panel(
      'Suspension',
      { hint: 'An app is suspended while any of its three switches is on: Journear’s, the organisation-wide one, or the partner’s own. Logins stop at once.' },
      bits.length
        ? table(
            ['Suspended by', ''],
            bits.map((b) => tr(h('span', {}, SUSPENDERS.find(([x]) => x === b)[1].replace(/^the /u, '').replace(/^./u, (c) => c.toUpperCase()), b === 4 && app.partnerBitBy ? h('span', { class: 'sub' }, app.partnerBitBy === 'platform' ? 'held by the organisation’s backend (its platform key), which may lift it' : 'held by an owner in the partner portal: the backend can’t lift it') : ''), actionButton(b === 4 ? 'Lift the partner’s suspension' : b === 2 ? 'Lift the organisation-wide suspension' : 'Lift Journear’s suspension', () => api('POST', `${base}/resume`, { bit: b }), b === 4 ? 'Lift the partner’s own suspension? Only do this when the partner asked for it.' : null, false, { done: 'Suspension lifted.' }))),
          )
        : h('p', {}, badge('Not suspended', 'ok'), ' Logins work.'),
    ),
  );

  main.append(
    panel(
      'Allowed origins',
      { hint: 'The web pages that may use this app. A new origin is emailed to the security contacts and takes effect after the waiting period; removing one takes effect at once.' },
      table(
        ['Origin', 'Shown to users as', 'State', ''],
        app.origins.map((x) =>
          tr(
            h('span', {}, mono(x.origin), frameOnlyMark(x)),
            h('span', {}, x.display, x.idn ? [' ', badge('Lookalike check: international characters', 'warning')] : ''),
            x.activeFrom === null ? badge('Pending', 'warning') : h('span', {}, 'Active', h('span', { class: 'sub' }, `since ${time(x.activeFrom)}`)),
            app.deleted
              ? ''
              : h(
                  'div',
                  { class: 'cell-actions' },
                  actionButton('Remove', () => api('POST', `${base}/origins/remove`, { orgId, remove: [x.origin], expectedVersion: app.originsVersion }), `Remove ${x.origin}? It stops working at once.`, true, { done: `${x.origin} was removed.` }),
                  // D934: a tightening, at once; never the other way here (remove it and add it again, which waits).
                  x.frameOnly === true || x.origin === 'http://localhost:*'
                    ? ''
                    : actionButton(
                        'Make it frame-only',
                        () => api('POST', `${base}/origins/frame-only`, { orgId, origins: [x.origin], expectedVersion: app.originsVersion }),
                        `Make ${x.origin} work only inside this app’s other web addresses? It takes effect at once: a page that opens it on its own can’t use the wallet any more. To undo it, remove it and add it again, which waits as any new web address does.`,
                        true,
                        { done: `${x.origin} now works only inside this app’s other web addresses.` },
                      ),
                ),
          ),
        ),
        { empty: 'No origin yet: the app can’t be used from any page until one is added.' },
      ),
      app.deleted
        ? ''
        : h(
            'div',
            {},
            h('h3', {}, 'Propose origins'),
            form(
              [
                { name: 'add', label: 'Origins to add', placeholder: 'https://new.partner.example', required: true, size: 'wide', help: originsHelp(app) },
                // D934: for a network's widget: the vault then takes these only inside another of the app's web addresses.
                { name: 'frameOnly', type: 'checkbox', label: 'Only inside the app’s other web addresses (a widget)' },
              ],
              'Propose',
              (v) => api('POST', `${base}/origins`, { orgId, add: lines(v.add), ...(v.frameOnly ? { frameOnly: lines(v.add) } : {}), expectedVersion: app.originsVersion }),
              fourEyes(app)
                ? { confirm: `Propose these origins? The security contacts and owners are emailed. ${FOUR_EYES_WAIT}`, done: 'Origins proposed. They wait for a second person, or 24 hours after their email.' }
                : { confirm: 'Propose these origins? The security contacts are emailed and they take effect after the delay.', done: 'Origins proposed. They take effect after the waiting period, once the email has gone out.' },
            ),
          ),
    ),
  );

  main.append(
    panel(
      'Guarded changes',
      { hint: 'Changes that wait a period after their email so the security contacts can react. Cancel one that nobody asked for.' },
      table(
        ['Change', 'State', 'Proposed', 'Emailed', 'In force from', ''],
        app.changes.map((c) =>
          tr(
            h('span', {}, CHANGE_KIND[c.kind] || c.kind, c.origin || c.policyId ? h('span', { class: 'sub' }, c.origin || c.policyId) : '', frameOnlyMark(c), h('span', { class: 'sub' }, h('code', {}, c.id))),
            changeStatus(c.status),
            h('span', {}, time(c.proposedAt), h('span', { class: 'sub' }, `by ${ACTOR[c.proposedByKind] || c.proposedByKind} ${c.proposedBy}`)),
            c.notifiedAt ? when(c.notifiedAt) : h('span', { class: 'muted' }, 'not yet'),
            c.activeFrom ? when(c.activeFrom) : '',
            c.status === 'pending'
              ? h(
                  'div',
                  { class: 'cell-actions' },
                  actionButton('Cancel change', () => api('POST', `/api/changes/${encodeURIComponent(c.id)}/cancel`, { orgId }), 'Cancel this change? It won’t take effect.', true, { done: 'Change cancelled.' }),
                  c.proposedByKind === 'member' && c.notifiedAt ? expediteControl(c) : '',
                )
              : '',
          ),
        ),
        { empty: 'No guarded change.' },
      ),
    ),
  );

  const policy = app.settings && app.settings.policy;
  // D915: the names of the scope's apps, for the mark's confirmation (read only when the mark is offered).
  let scopeApps = null;
  if (app.sharedScope === false && app.environment === 'test' && !app.deleted) {
    try {
      const d = await api('GET', `/api/orgs/${encodeURIComponent(orgId)}`);
      scopeApps = (d.apps || []).filter((a) => a.scopeId === app.scopeId && !a.deleted).map((a) => `${a.name} (${a.id})`);
    } catch {
      scopeApps = null;
    }
  }
  // D915: an app on a shared scope, or one the platform created, never gets an auto-approve policy: no proposal form.
  const sharedWallet = app.sharedWallet === true;
  const proposePolicy = disclosure(
    'Propose an auto-approve policy',
    h(
      'div',
      {},
      h('h3', {}, 'Propose an auto-approve policy'),
      form(
        [{ name: 'policy', type: 'textarea', label: 'Policy (JSON)', placeholder: '{"v": 1, "label": "…", "maxConsentMs": …, "limits": {"perDayCount": …}, "stellar": {…}}', required: true, size: 'wide', help: 'The format is in docs/api.md. Each user consents to it before it signs anything for them.' }],
        'Propose policy',
        (v) => {
          let p;
          try {
            p = JSON.parse(v.policy);
          } catch {
            throw new Error('The policy is not valid JSON');
          }
          return api('POST', `${base}/changes`, { orgId, kind: 'policy_set', policy: p, expectedVersion: app.settingsVersion });
        },
        { confirm: 'Propose this policy? The contacts are emailed; it takes effect after the delay and each user consents to it.', done: 'Policy proposed. It takes effect after the waiting period.' },
      ),
    ),
    { small: true },
  );
  // Settings are rows: what it is and its state, one line of what it means, its control on the right. Each change is
  // its own guarded action (a confirmation, then a proposal or an immediate off), so there is no save bar here.
  const ro = app.deleted;
  const rows = [
    app.settings.loginMethods === undefined ? null : settingRow('How users sign in', SIGN_IN_WORDS[app.settings.loginMethods] || app.settings.loginMethods, ''),
    settingRow(
      'Raw signing',
      app.settings.rawSign === 'off' ? 'Off: the app can sign only the transactions the vault can read.' : `On (${app.settings.rawSign}): the app can ask for a signature over bytes the vault can’t read.`,
      ro
        ? ''
        : app.settings.rawSign !== 'off'
          ? actionButton('Turn raw signing off', () => api('POST', `${base}/off`, { orgId, what: 'raw_sign', expectedVersion: app.settingsVersion }), 'Turn raw signing off? It stops at once.', true, { done: 'Raw signing is off.' })
          : app.environment === 'live'
            ? actionButton('Propose raw signing on', () => api('POST', `${base}/changes`, { orgId, kind: 'raw_sign_on', expectedVersion: app.settingsVersion }), 'Propose raw signing (with approval)? The contacts are emailed; it takes effect after the delay.', false, { done: 'Raw signing proposed. It takes effect after the waiting period.' })
            : '',
    ),
    // D428: only in an env where it can be set (a dev env on testnet): the API leaves it out elsewhere.
    app.settings.mainnetDemo === undefined
      ? null
      : settingRow(
          'Mainnet demo',
          app.settings.mainnetDemo
            ? `On: signs on Base, Arbitrum, Sonic (where it’s switched on) and Stellar’s public network, up to $9.99 per transaction, every request through the approval popup.${app.sharedWallet ? ` ${SHARED_WALLET_MAINNET_WARNING}` : ''}`
            : `Off: mainnets refused (D39).${app.sharedWallet ? ' This app shares one wallet with other apps: turning it on asks you to confirm that too.' : ''}`,
          !ro && app.environment === 'test'
            ? actionButton(
                app.settings.mainnetDemo ? 'Turn the mainnet demo off' : 'Turn the mainnet demo on',
                () => api('POST', `${base}/mainnet-demo`, { orgId, on: !app.settings.mainnetDemo, expectedVersion: app.settingsVersion }),
                app.settings.mainnetDemo
                  ? 'Turn the mainnet demo off? Open wallets stop signing on mainnets within 10 s.'
                  : `Turn the mainnet demo on? This test app’s users can then sign real-funds transactions on Base, Arbitrum, Sonic (where it’s switched on) and Stellar (up to $9.99 each) with testnet-MPC keys, which can be lost. It takes effect at once.${app.sharedWallet ? ` ${SHARED_WALLET_MAINNET_WARNING}` : ''}`,
                !app.settings.mainnetDemo,
                { done: app.settings.mainnetDemo ? 'The mainnet demo is off.' : 'The mainnet demo is on.' },
              )
            : '',
        ),
    settingRow(
      'Auto-approve policy',
      policy
        ? h('span', {}, `${policy.label || 'Unnamed policy'}: signs within its limits without asking, once each user consents.`, h('details', { class: 'raw' }, h('summary', {}, 'Show the policy'), h('pre', {}, JSON.stringify(policy, null, 2))))
        : sharedWallet
          ? `${SHARED_WALLET_NO_AUTO_APPROVE}: every signature asks the user.`
          : 'None: every signature asks the user.',
      ro ? '' : h('div', { class: 'row' }, policy ? actionButton('Remove the policy', () => api('POST', `${base}/off`, { orgId, what: 'policy', expectedVersion: app.settingsVersion }), 'Remove the auto-approve policy? Auto-signing stops within 10 s.', true, { done: 'Policy removed.' }) : '', sharedWallet ? '' : proposePolicy.button),
    ),
    sharedWalletRow(app, orgId, ro, scopeApps),
    userIdsRow(app),
    settingRow('Other settings', h('details', { class: 'raw' }, h('summary', {}, 'Show all settings'), h('pre', {}, JSON.stringify(app.settings, null, 2))), ''),
  ];
  main.append(panel('Signing settings', {}, h('div', { class: 'settings' }, rows.filter(Boolean)), ro || sharedWallet ? '' : proposePolicy.box));

  const now = Date.now();
  main.append(
    panel(
      'Publishable keys',
      { hint: 'The keys the partner’s pages use. Revoking one stops every page that uses it.' },
      table(
        ['Key', 'Created', 'State', ''],
        app.keys.map((k) => {
          const gone = k.revokedAt && k.revokedAt <= now;
          return tr(mono(k.key), h('span', {}, time(k.createdAt), h('span', { class: 'sub' }, `by ${k.createdBy}`)), gone ? h('span', {}, badge('Revoked'), h('span', { class: 'sub' }, time(k.revokedAt))) : k.revokedAt ? h('span', {}, badge('Retiring', 'warning'), h('span', { class: 'sub' }, `stops ${time(k.revokedAt)}`)) : badge('Active', 'ok'), gone ? '' : actionButton('Revoke now', () => api('POST', `${base}/keys/${encodeURIComponent(k.id)}/revoke`, { orgId }), 'Revoke this key now? Every page using it stops working.', true, { done: 'Key revoked.' }));
        }),
        { empty: 'No key.' },
      ),
    ),
  );

  if (!app.deleted) {
    main.append(
      panel(
        'Danger zone',
        { danger: true },
        h(
          'div',
          { class: 'stack' },
          app.suspendedBy & 1 ? '' : h('div', {}, h('p', { class: 'hint' }, 'Journear’s own switch for this app: logins stop at once, until it is lifted above.'), actionButton('Suspend this app', () => api('POST', `${base}/suspend`, { bit: 1 }), 'Suspend this app? Logins stop at once.', true, { done: 'The app is suspended by Journear.' })),
          h('div', {}, h('p', { class: 'hint' }, 'Deleting revokes every key. It can’t be undone.'), actionButton('Delete app', () => api('POST', `${base}/delete`), `Delete ${app.name}? Every key is revoked; this cannot be undone.`, true, { done: `${app.name} was deleted.` })),
        ),
      ),
    );
  }
}

/** "Put in force now": a member's change whose email went out, with who confirmed it and how (at least 20 characters). */
function expediteControl(c) {
  const d = disclosure(
    'Put in force now…',
    form(
      [{ name: 'reason', type: 'textarea', label: 'Who confirmed it, and how', placeholder: 'Aisyah (owner) confirmed on a call to her listed number, 2026-11-06 10:15 UTC', required: true, minlength: 20, size: 'wide', help: 'At least 20 characters. Kept in the audit log.' }],
      'Put in force now',
      (v) => api('POST', `/api/changes/${encodeURIComponent(c.id)}/expedite`, { reason: v.reason }),
      { confirm: 'Put this change in force now, without the rest of the waiting period?', done: 'The change is in force.', vertical: true },
    ),
  );
  d.button.classList.add('jp-btn-sm');
  return h('div', { class: 'inline-action' }, d.button, d.box);
}

// ---- audit ----

/**
 * D925 after PR 153's review: a person's audit reference (`lr1_…`, from the Support ID lookup) filters the audit to the
 * network owners' look-ups of them. It is held here, in memory only, and sent in a POST body: never in the address bar,
 * the history, a link or the CSV's URL (as the Users screen's queries, D410).
 */
const auditState = { target: '' };

/** The CSV of the filtered audit with the person's reference, fetched by POST and saved from memory. */
async function downloadAuditCsv(query, target) {
  for (;;) {
    const res = await send('POST', `/api/audit.csv?${query}`, JSON.stringify({ target }));
    if (res === EXPIRED) {
      await session.waitForSignIn();
      continue;
    }
    session.answered();
    if (!res.ok) {
      const data = await res.json().catch(() => null);
      throw new ApiError(res.status, data?.error?.code || 'error', data?.error?.message || `HTTP ${res.status}`);
    }
    const url = URL.createObjectURL(await res.blob());
    const a = h('a', { href: url, download: 'audit.csv' });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    return;
  }
}

async function auditPage(main) {
  const params = new URLSearchParams(location.search);
  // Never a person's reference from the URL (an old link's `target` is dropped).
  params.delete('target');
  const keys = ['orgId', 'appId', 'actorKind', 'actorId', 'action'];
  const labels = { orgId: 'Organisation id', appId: 'App id', actorKind: 'Done by', actorId: 'Actor id or email', action: 'Action' };
  const filterForm = h(
    'form',
    {
      class: 'form',
      onsubmit: (ev) => {
        ev.preventDefault();
        const q = new URLSearchParams();
        for (const k of keys) {
          const v = filterForm.elements[k].value.trim();
          if (v) q.set(k, v);
        }
        for (const k of ['from', 'to']) {
          const v = filterForm.elements[k].value;
          if (v) q.set(k, String(Date.parse(`${v}T00:00:00Z`)));
        }
        auditState.target = filterForm.elements.target.value.trim();
        history.pushState(null, '', `/audit?${q}`);
        render();
      },
    },
    keys.map((k) =>
      k === 'actorKind'
        ? field({ name: k, type: 'select', label: labels[k], optional: false, value: params.get(k) || '', options: [{ value: '', label: 'Anyone' }, { value: 'hana', label: `${BRAND.company} staff` }, { value: 'member', label: 'Members' }, { value: 'system', label: 'System' }, { value: 'link', label: 'Account link' }, { value: 'platform', label: ACTOR.platform }] })
        : field({ name: k, label: labels[k], optional: false, value: params.get(k) || '', placeholder: k === 'action' ? 'e.g. invite.issue' : k === 'orgId' ? 'org_…' : '' }),
    ),
    field({ name: 'target', label: 'Person’s audit reference', optional: false, value: auditState.target, placeholder: 'lr1_…', help: 'From a Support ID lookup: the network owners’ look-ups of that person. Kept on this page only, never in the address.' }),
    field({ name: 'from', type: 'date', label: 'From', optional: false, size: 'narrow', value: params.get('from') ? new Date(Number(params.get('from'))).toISOString().slice(0, 10) : '' }),
    field({ name: 'to', type: 'date', label: 'To', optional: false, size: 'narrow', value: params.get('to') ? new Date(Number(params.get('to'))).toISOString().slice(0, 10) : '' }),
    h(
      'div',
      { class: 'form-actions' },
      h('button', { type: 'submit', class: btn('primary') }, 'Filter'),
      [...params.keys()].length || auditState.target
        ? h('a', { href: '/audit', 'data-link': true, class: btn('ghost'), onclick: () => (auditState.target = '') }, 'Clear filters')
        : '',
    ),
  );
  const csv = new URLSearchParams(params);
  csv.delete('cursor');
  main.append(
    pageHead('Audit log', {
      subtitle: 'Who did what in the partner console and here, and every staff read of the user directory.',
      actions: [
        auditState.target
          ? h('button', { type: 'button', class: btn('secondary'), onclick: () => downloadAuditCsv(csv, auditState.target).catch((err) => main.prepend(errorBox(err))) }, 'Download CSV')
          : h('a', { href: `/api/audit.csv?${csv}`, download: true, class: btn('secondary') }, 'Download CSV'),
      ],
    }),
    panel('Filter', { hint: 'The CSV has the console rows below and, with an organisation filter, its app changes too.' }, filterForm),
  );
  const data = auditState.target ? await api('POST', `/api/audit?${params}`, { target: auditState.target }) : await api('GET', `/api/audit?${params}`);
  main.append(
    panel(
      'Console audit',
      {},
      table(
        ['When', 'Action', 'Done by', 'Organisation', 'Target', 'Outcome', 'Details'],
        data.rows.map((r) => tr(h('span', {}, time(r.at), h('span', { class: 'sub' }, `#${r.seq}`)), mono(r.action), actor(r.actorKind, r.actorEmail || r.actorId), h('span', {}, mono(r.orgId || ''), r.appId ? h('span', { class: 'sub' }, r.appId) : ''), mono(r.target || ''), r.outcome === 'ok' ? badge('ok', 'ok') : badge(r.outcome, 'bad'), h('span', {}, detailPairs(r.details), h('span', { class: 'sub' }, r.requestId)))),
        { empty: 'No row matches these filters.' },
      ),
      pager([
        params.get('cursor') ? { href: `/audit?${new URLSearchParams([...params].filter(([k]) => k !== 'cursor'))}`, text: 'Newest rows', first: true } : null,
        data.next ? { href: `/audit?${new URLSearchParams([...[...params].filter(([k]) => k !== 'cursor'), ['cursor', data.next]])}`, text: 'Older rows' } : null,
      ]),
    ),
    panel('App changes', {}, data.changes ? changesTable(data.changes) : emptyState('Filter by an organisation', 'Its app changes are listed here.')),
  );
  const dirForm = h(
    'form',
    {
      class: 'form',
      onsubmit: (ev) => {
        ev.preventDefault();
        const q = new URLSearchParams(params);
        q.delete('dirBefore');
        for (const k of ['dirStaff', 'dirAction']) {
          const v = dirForm.elements[k].value.trim();
          if (v) q.set(k, v);
          else q.delete(k);
        }
        history.pushState(null, '', `/audit?${q}`);
        render();
      },
    },
    field({ name: 'dirStaff', label: 'Staff email', optional: false, value: params.get('dirStaff') || '' }),
    field({ name: 'dirAction', type: 'select', label: 'Action', optional: false, value: params.get('dirAction') || '', options: ['', 'user_search', 'user_view', 'support_lookup', 'client_proof', 'unlock', 'unsuppress', 'revoke_tickets'].map((a) => ({ value: a, label: a ? DIR_ACTION[a] : 'Any action' })) }),
    h('div', { class: 'form-actions' }, h('button', { type: 'submit', class: btn('secondary') }, 'Filter directory reads')),
  );
  const dir = h('section', { class: 'panel' });
  directoryAuditBlock(dir, params, data.directory);
  dir.append(dirForm);
  main.append(dir);
}

const DIR_ACTION = { user_search: 'User search', user_view: 'User opened', support_lookup: 'Support ID lookup', client_proof: 'Client proof', unlock: 'Unlock', unsuppress: 'Unsuppress', revoke_tickets: 'Revoke tickets' };

// ---- feed and notices ----

const FEED_SOURCE = { app_changes: 'App changes', security_events: 'Security events', console_audit: 'Console audit', member_notices: 'Member notices' };

async function securityPage(main) {
  const d = await api('GET', '/api/security');
  main.append(pageHead('Feed and notices', { subtitle: 'What the 5-minute job still has to email, and how far each feed has got. Normally the lists are empty and every feed is caught up.' }));
  if (d.opsError) main.append(note('warn', 'The admin’s own state couldn’t be read', d.opsError));
  const waiting = (d.notices.changes || []).length + (d.notices.members || []).length;
  main.append(
    panel(
      'Waiting to be emailed',
      { hint: 'An app change, invite or owner grant starts only once its email is accepted. The job retries every 5 minutes; something listed for longer than that means emails are failing.' },
      d.notices.changes === null
        ? note('error', 'The API didn’t answer', 'App-change notices can’t be listed. Try again in a minute.')
        : table(
            ['Change', 'App', 'Organisation', 'Proposed', { text: 'Contacts', num: true }],
            d.notices.changes.map((n) => tr(h('span', {}, CHANGE_KIND[n.kind] || n.kind, h('span', { class: 'sub' }, h('code', {}, n.changeId))), mono(n.appId), mono(n.orgId), when(n.proposedAt), String(n.contacts))),
            { empty: 'No app-change email waiting.' },
          ),
      d.notices.members === null
        ? note('error', 'The console didn’t answer', 'Invite and owner-grant notices can’t be listed. Try again in a minute.')
        : table(
            ['Notice', 'Id', 'Organisation', 'Created'],
            d.notices.members.map((n) => tr(n.kind === 'invite' ? 'Invite' : n.kind === 'grant' ? 'Owner grant' : n.kind, mono(n.id || ''), n.orgId ? mono(n.orgId) : 'New organisation', when(n.createdAt))),
            { empty: 'No invite or owner-grant email waiting.' },
          ),
      waiting ? '' : h('p', { class: 'hint' }, 'Everything has been emailed.'),
    ),
    labelsWaitingPanel(d.labels),
    panel(
      'Security events not yet emailed',
      {},
      d.unnotifiedEvents === null
        ? note('error', 'The API didn’t answer', 'Try again in a minute.')
        : table(
            ['Detected', 'What happened', 'Organisation', 'App', 'Scope', 'Details'],
            d.unnotifiedEvents.map((e) => tr(when(e.detectedAt), h('span', {}, e.title || e.kind, h('span', { class: 'sub' }, h('code', {}, e.kind), ` · ${e.id}`), e.playbook ? h('span', { class: 'sub' }, 'What to do: ', playbookLink(e.playbook)) : ''), mono(e.orgId || ''), mono(e.appId || ''), mono(e.scopeId || ''), detailPairs(e.detail))),
            { empty: 'None: every security event has been emailed.' },
          ),
    ),
    panel(
      'Feeds',
      { hint: 'Each feed emails new rows of its source to the security contacts. “Behind by” is how old its oldest unsent row is.' },
      d.feed ? table(['Source', 'Position', 'Last moved', 'Behind by'], Object.entries(d.feed).map(([k, v]) => tr(FEED_SOURCE[k] || k, mono(String(v.cursor)), v.updatedAt ? when(v.updatedAt) : 'never', v.lagMs === null ? 'unknown' : v.lagMs === 0 ? badge('Caught up', 'ok') : badge(`${Math.round(v.lagMs / 60000)} min`, 'warning')))) : note('warn', 'The feeds can’t be read right now', ''),
      h('h3', {}, 'On-chain watcher'),
      h('p', {}, d.watcher ? ['Reads each scope on chain and emails a proposal nobody announced. Next scope after ', mono(d.watcher.cursor || '(the start)'), `; last moved ${d.watcher.updatedAt ? `${time(d.watcher.updatedAt)} (${relative(d.watcher.updatedAt)})` : 'never'}.`] : 'Unavailable.'),
      h('h3', {}, 'Last run of the job'),
      d.lastRun ? h('details', { class: 'raw' }, h('summary', {}, `Finished ${d.lastRun.at ? relative(d.lastRun.at) : ''}: show what it did`), h('pre', {}, JSON.stringify(d.lastRun, null, 2))) : h('p', { class: 'muted' }, 'No run recorded yet.'),
    ),
  );
  ledgerSecurity(main, d.ledger);
}

// ---- Security & monitoring, pending upgrades, playbooks (C14) ----
//
// Every value below comes from the admin Worker, which reduced the watchdog's answers to bounded plain data; it is
// written as text like everything else. Links are only those the Worker built (playbook pages, the repo's docs,
// explorer links of validated transaction hashes), and an external one is set only when it is https.

/** "in 2 h 5 min" / "due 3 min ago" from a time in ms (the reader's clock, as the API's countdowns intend). */
function countdown(atMs) {
  if (typeof atMs !== 'number') return '';
  const d = atMs - Date.now();
  return d > 0 ? `in ${span(d)} (${time(atMs)})` : `due ${span(d)} ago (${time(atMs)})`;
}

const SEVERITY = { critical: 'Critical', warning: 'Warning', info: 'Info' };
const sev = (s) => badge(SEVERITY[s] || s, s);
const external = (href, text) => (typeof href === 'string' && href.startsWith('https://') ? h('a', { href, target: '_blank', rel: 'noopener noreferrer' }, text) : text);
const playbookLink = (p) => (p ? link(`/security/playbooks/${encodeURIComponent(p.id)}`, p.title) : h('span', { class: 'error' }, 'no playbook'));
const plainJson = (v) => h('pre', {}, v === null || v === undefined ? 'None' : JSON.stringify(v, null, 2));

/** Text with `backtick` spans shown as code (each span is text in a <code>, never markup). */
function richText(s) {
  return String(s)
    .split('`')
    .map((part, i) => (i % 2 ? h('code', {}, part) : part));
}

/**
 * A command in a copyable block, verbatim (placeholders such as <env> stay as they are). `opts.beforeCopy`: an async
 * check run at each Copy; a message from it is shown and nothing is copied. `opts.label`: the button's accessible name.
 */
function commandBlock(cmd, opts = {}) {
  const status = h('span', { class: 'muted', role: 'status' });
  return h(
    'div',
    { class: 'command' },
    h('pre', {}, h('code', {}, cmd)),
    h(
      'button',
      {
        type: 'button',
        class: btn('secondary', { small: true }),
        'aria-label': opts.label,
        onclick: async () => {
          status.textContent = '';
          try {
            const refused = opts.beforeCopy ? await opts.beforeCopy() : null;
            if (refused) {
              status.textContent = refused;
              return;
            }
          } catch {
            status.textContent = 'Not copied: the members couldn’t be read again. Try again.';
            return;
          }
          try {
            await navigator.clipboard.writeText(cmd);
            toast('success', 'Copied', 'The command is on the clipboard.');
          } catch {
            status.textContent = 'Copy failed: select the text instead';
          }
        },
      },
      icon('copy'),
      'Copy',
    ),
    status,
  );
}

function sourceError(what, part) {
  const e = explain(new ApiError(0, part.code, ''));
  return note('error', `${what} is unavailable`, e.title === 'The request failed' ? '' : `${e.title}. ${e.hint}`, h('p', { class: 'code' }, 'Error code ', h('code', {}, part.code)));
}

function alertsTable(alerts, opts = {}) {
  return table(
    ['Alert', 'Severity', 'Raised', 'State', 'Re-sends', 'Acknowledged', 'Playbook', ''],
    alerts.map((a) =>
      tr(
        h('span', {}, h('strong', {}, `#${a.id} `), a.title, h('span', { class: 'sub' }, h('code', {}, a.kind))),
        sev(a.severity),
        when(a.createdAt),
        a.open ? badge('Open', 'bad') : h('span', {}, 'Resolved', h('span', { class: 'sub' }, time(a.resolvedAt))),
        a.resendsUntilAck ? h('span', {}, `${a.sendCount ?? 0} sent`, h('span', { class: 'sub' }, `last ${time(a.lastSentAt)}`)) : h('span', { class: 'muted' }, 'none (not critical)'),
        a.ackedAt ? h('span', {}, time(a.ackedAt), h('span', { class: 'sub' }, `by ${a.ackedBy || '?'} via ${a.ackedVia || '?'}`)) : 'No',
        playbookLink(a.playbook),
        h(
          'div',
          { class: 'cell-actions' },
          a.canAck
            ? actionButton(
                'Acknowledge',
                () => api('POST', `/api/monitoring/alerts/${encodeURIComponent(a.id)}/ack`),
                `Acknowledge alert #${a.id} (${a.kind})? This only stops its 15-minute re-sends. It does not clear the condition, and the watchdog keeps checking. Your Access identity is recorded.`,
                false,
                { done: `Alert #${a.id} acknowledged: its re-sends stop. The condition is still checked.` },
              )
            : '',
          opts.details ? h('details', { class: 'raw' }, h('summary', {}, 'Details and deliveries'), plainJson(a.details), h('p', { class: 'muted' }, 'Latest result per channel'), plainJson(a.deliveriesLatest ?? []), h('p', { class: 'muted' }, `Deliveries: the last ${a.deliveries.length} of ${a.deliveriesTotal}`), plainJson(a.deliveries)) : '',
        ),
      ),
    ),
    { empty: opts.empty || 'No alert.' },
  );
}

function actionsTable(actions) {
  return table(
    ['When', 'What', 'Why', 'Result', 'Transaction', 'Arguments'],
    actions.map((x) => tr(h('span', {}, time(x.at), h('span', { class: 'sub' }, `#${x.id}`)), mono(x.method), x.reason || '', x.ok ? badge('ok', 'ok') : h('span', {}, badge('Failed', 'bad'), x.error ? h('span', { class: 'sub' }, x.error) : ''), x.txHash ? external(x.txUrl, x.txHash) : '', detailPairs(x.args))),
    { empty: 'The watchdog hasn’t acted on chain.' },
  );
}

async function monitoringPage(main) {
  const params = new URLSearchParams(location.search);
  const alertsQuery = new URLSearchParams();
  for (const k of ['cursor', 'severity']) if (params.get(k)) alertsQuery.set(k, params.get(k));
  const settle = (p) => p.then((v) => ({ ok: true, v }), (e) => ({ ok: false, e }));
  const [d, alertPage, actions] = await Promise.all([api('GET', '/api/monitoring'), settle(api('GET', `/api/monitoring/alerts?${alertsQuery}`)), settle(api('GET', `/api/monitoring/actions${params.get('actionsCursor') ? `?cursor=${encodeURIComponent(params.get('actionsCursor'))}` : ''}`))]);
  const w = d.watchdog;
  const g = d.governance;
  main.append(pageHead('Security & monitoring', { subtitle: `The watchdog and the contract for ${d.env}, read ${time(d.now)}. The watchdog sends its own alerts; nothing on this page alerts or acts on chain.` }));
  if (w.ok && w.silent) main.append(note('error', w.sinceLastRunMs === null ? 'The watchdog has never finished a run' : `The watchdog has been silent for ${Math.round(w.sinceLastRunMs / 60000)} min`, h('p', {}, w.sinceLastRunMs === null ? '' : `More than two ${Math.round(w.runIntervalMs / 60000)}-minute intervals. `, link('/security/playbooks/watchdog-down', 'Playbook: watchdog down'))));

  main.append(
    panel(
      'Needs attention',
      {},
      d.findings.length ? h('ul', { class: 'findings' }, d.findings.map((f) => h('li', {}, sev(f.severity), h('span', {}, f.text, h('span', { class: 'muted' }, ` (${f.source})`)), f.playbook ? playbookLink(f.playbook) : ''))) : emptyState('Nothing needs attention', 'The watchdog and the contract look as expected.', 'ok'),
    ),
  );

  if (!w.ok) main.append(panel('Watchdog', {}, sourceError('The watchdog status', w)));
  else {
    const hb = w.heartbeat || {};
    main.append(
      panel(
        'Open alerts',
        { hint: 'Critical alerts are re-sent every 15 minutes until someone acknowledges them.' },
        alertsTable(w.openAlerts, { empty: 'No open alert.' }),
      ),
      panel(
        'Watchdog',
        {},
        stats(
          stat('Last run', w.lastRun ? `${relative(w.lastRun.finishedAt)} (#${w.lastRun.id}, ${w.lastRun.outcome || 'no outcome'})` : 'never'),
          stat('Heartbeat', hb.configured === false ? 'not configured' : hb.ok ? `ok, ${relative(hb.last_ok_at)}` : `failing since ${time(hb.last_ok_at)}`),
          stat(
            'Alert channels',
            Object.entries(w.channels || {})
              .map(([k, v]) => `${k} ${v && v.configured ? 'on' : 'off'}`)
              .join(', '),
          ),
          stat('Account', h('code', {}, w.watchdogAccount || '')),
          stat('Network', w.network || ''),
        ),
        h('h3', {}, 'Checks of the last run'),
        table(['Check', 'Outcome', 'Detail', 'Shown in'], w.checks.map((c) => tr(c.known ? h('span', {}, c.title, h('span', { class: 'sub' }, h('code', {}, c.id))) : h('span', { class: 'error' }, `${c.id} (no portal rendering)`), c.outcome === 'ok' ? badge('ok', 'ok') : c.outcome ? badge(c.outcome, 'bad') : h('span', { class: 'muted' }, 'not reported'), c.detail || '', c.shownIn || ''))),
      ),
    );
  }

  if (!g.ok) main.append(panel('Contract governance', {}, sourceError('The governance state', g)));
  else {
    const pendingRows = [
      g.pendingUpgrade ? tr('Contract upgrade', mono(g.pendingUpgrade.codeHash), countdown(g.pendingUpgrade.executableAtMs)) : null,
      g.pendingOwner ? tr('Owner transfer', mono(g.pendingOwner.owner), countdown(g.pendingOwner.acceptableAtMs)) : null,
      g.pendingWithdrawal ? tr('Withdrawal', `${near(g.pendingWithdrawal.amountYocto)} NEAR to ${g.pendingWithdrawal.receiver}`, countdown(g.pendingWithdrawal.executableAtMs)) : null,
      ...['pendingIssuerKeyDelay', 'pendingGovernanceDelay', 'pendingChangeDelay'].filter((k) => g.delays && g.delays[k]).map((k) => tr('Shorter delay', `${k}: ${span(g.delays[k].valueMs)}`, countdown(g.delays[k].effectiveAtMs))),
      ...(g.pendingConsoleAudiences || []).map((a) => tr('Console audience', `${a.provider} ${a.aud}`, countdown(a.effectiveAtMs))),
    ];
    main.append(
      panel(
        'Contract governance',
        { hint: `Read ${time(g.readAtMs)}, state version ${g.stateVersion}.` },
        stats(
          stat('Contract', g.pause.paused ? badge('Paused', 'critical') : badge('Not paused', 'ok')),
          g.pause.unpausedAtMs ? stat('Last unpaused', time(g.pause.unpausedAtMs)) : '',
          g.pause.lastWatchdogPause ? stat('Last watchdog pause', `${time(g.pause.lastWatchdogPause.at)} (${g.pause.lastWatchdogPause.reason || 'no reason given'})`) : '',
        ),
        h('h3', {}, 'Queued owner actions'),
        table(['What', 'Detail', 'When'], pendingRows, { empty: 'Nothing queued.' }),
        h('p', { class: 'hint' }, link('/security/upgrades', 'Pending upgrades'), ': what partners see, with how to check a release.'),
        h('h3', {}, 'Pending Google key changes'),
        table(['Change', 'Key id', 'Proposed by', 'Executable', 'Google publishes it', 'Watchdog saw it'], (g.keyChanges || []).map((c) => tr(`#${c.id} ${c.op} (${c.provider})`, mono(c.kid), mono(c.by), countdown(c.executableAtMs), c.jwks, c.watchdogSeen ? `since ${time(c.watchdogSeen.firstSeenAt)}` : h('span', { class: 'error' }, 'never'))), { empty: 'No key change pending.' }),
        h('h3', {}, 'Updater keys on the signer account'),
        table(['Updater key', 'On the signer account', 'Permission'], (g.updaterKeyCheck || []).map((k) => tr(mono(k.publicKey), k.onAccount === null ? 'unknown' : k.onAccount ? badge('yes', 'ok') : badge('missing', 'bad'), k.permissionOk === null ? '' : k.permissionOk ? badge('ok', 'ok') : badge('wrong', 'bad')))),
        table(['Other signer key', 'Kind', 'Receiver', 'Methods'], (g.otherSignerKeys || []).map((k) => tr(mono(k.publicKey), k.kind, k.receiverId || '', (k.methodNames || []).join(', '))), { empty: 'No other key.' }),
        h('h3', {}, 'Watchdogs on chain'),
        table(['Account', 'May confirm from', 'Can confirm'], (g.watchdogs || []).map((x) => tr(mono(x.accountId), time(x.confirmFromMs), x.canConfirm ? 'yes' : 'not yet'))),
        h('details', { class: 'raw' }, h('summary', {}, 'The API’s Google-key job'), plainJson(g.updater)),
      ),
    );
  }

  const sevForm = h(
    'form',
    {
      class: 'form',
      onsubmit: (ev) => {
        ev.preventDefault();
        const q = new URLSearchParams();
        if (sevForm.elements.severity.value) q.set('severity', sevForm.elements.severity.value);
        window.history.pushState(null, '', `/security/monitoring?${q}`);
        render();
      },
    },
    field({ name: 'severity', type: 'select', label: 'Severity', optional: false, size: 'narrow', value: params.get('severity') || '', options: [{ value: '', label: 'All' }, { value: 'critical', label: 'Critical' }, { value: 'warning', label: 'Warning' }, { value: 'info', label: 'Info' }] }),
    h('div', { class: 'form-actions' }, h('button', { type: 'submit', class: btn('secondary') }, 'Filter')),
  );
  const history_ = panel('Alert history', {}, sevForm);
  if (!alertPage.ok) history_.append(errorBox(alertPage.e));
  else {
    history_.append(alertsTable(alertPage.v.alerts, { details: true, empty: 'No alert of this severity.' }));
    if (alertPage.v.nextCursor) {
      const next = new URLSearchParams(params);
      next.set('cursor', String(alertPage.v.nextCursor));
      history_.append(pager([{ href: `/security/monitoring?${next}`, text: 'Older alerts' }]));
    }
  }
  const acts = panel('What the watchdog did on chain', {});
  if (!actions.ok) acts.append(errorBox(actions.e));
  else {
    acts.append(actionsTable(actions.v.actions));
    if (actions.v.nextCursor) {
      const next = new URLSearchParams(params);
      next.set('actionsCursor', String(actions.v.nextCursor));
      acts.append(pager([{ href: `/security/monitoring?${next}`, text: 'Older actions' }]));
    }
  }
  main.append(history_, acts);

  if (w.ok) {
    main.append(
      panel(
        'More from the watchdog',
        {},
        h('h3', {}, 'Google signing keys seen'),
        table(['Provider', 'Key id', 'Source', 'First seen', 'Last seen'], w.seenKids.map((k) => tr(k.provider || '', mono(k.kid || ''), k.source || '', time(k.firstSeenAt), time(k.lastSeenAt)))),
        h('details', { class: 'raw' }, h('summary', {}, 'Relayer funds'), plainJson(w.relayerFunds)),
        h('details', { class: 'raw' }, h('summary', {}, 'Email issuer keys and the chain'), plainJson(w.email)),
        h('details', { class: 'raw' }, h('summary', {}, 'Identity token keys'), plainJson(w.identity)),
        h('details', { class: 'raw' }, h('summary', {}, 'Account link stats'), plainJson(w.linkStats)),
        h('h3', {}, 'Alert kinds and their playbooks'),
        table(['Kind', 'Severity', 'Check', 'What it means', 'Playbook'], w.alertKinds.map((k) => tr(mono(k.kind), sev(k.severity), mono(k.check || ''), k.description || '', playbookLink(k.playbook)))),
      ),
    );
  }
  // Each event in words with its playbook (the Worker's withWords), as Feed and notices shows them; the code small under it.
  main.append(panel('Security events', {}, d.events.ok ? table(['Detected', 'What happened', 'Organisation', 'App', 'Scope', 'Emailed', 'Details'], d.events.events.map((e) => tr(when(e.detectedAt), h('span', {}, e.title || e.kind, h('span', { class: 'sub' }, h('code', {}, e.kind), ` · ${e.id}`), h('span', { class: 'sub' }, 'What to do: ', playbookLink(e.playbook))), mono(e.orgId || ''), mono(e.appId || ''), mono(e.scopeId || ''), e.notifiedAt ? time(e.notifiedAt) : badge('not yet', 'warning'), detailPairs(e.detail))), { empty: 'No security event.' }) : sourceError('The security events', d.events)));
}

/**
 * One cell of the design system's stats strip (`stats(...)`): its caps label, then the value; a value that is a
 * sentence rather than a number or a short word is set at body size.
 */
const stat = (label, value) => {
  const short = typeof value === 'string' ? value.length <= 14 : typeof value === 'number';
  return h('div', { class: 'jp-statcell' }, h('div', { class: 'jp-stat' }, h('span', { class: 'k' }, label), h('span', { class: short ? 'v' : 'v text' }, typeof value === 'number' ? value.toLocaleString('en-GB') : value)));
};
/** The stats strip: cells divided by hairlines. */
const stats = (...cells) => {
  const list = cells.filter(Boolean);
  // One size per strip: when any value is a phrase, every value is set at body size.
  if (list.some((c) => c.querySelector('.v.text'))) for (const c of list) c.querySelector('.v').classList.add('text');
  return h('div', { class: 'jp-stats' }, list);
};

// ---- System status (D425): the landing page, a bird's-eye view of the whole env ----
//
// One verdict ("All systems operational" only when every check answered and passed), the issues critical first with
// what each affects, since when, what to do and where, then one tile per component. Read-only: its one button reads
// again. Unknown is grey and never green; "Not measured" is listed as a follow-up, not as an issue.

const TILE_STATE = {
  ok: { label: 'OK', cls: 'ok' },
  warning: { label: 'Warning', cls: 'warning' },
  critical: { label: 'Critical', cls: 'critical' },
  unknown: { label: 'Unknown', cls: 'unknown' },
  not_measured: { label: 'Not measured', cls: 'off' },
};
const tileState = (s) => TILE_STATE[s] || TILE_STATE.unknown;
/** A tile's or a line's state as the design system's badge (`state-chip` names it for the page's own rules). */
const CHIP_TONE = { ok: 'jp-badge-success', warning: 'jp-badge-warning', critical: 'jp-badge-danger solid', unknown: '', off: '' };
const stateChip = (st) => h('span', { class: `state-chip ${st.cls} jp-badge ${CHIP_TONE[st.cls] || ''}`.trim() }, st.cls === 'off' || st.cls === 'unknown' ? '' : h('span', { class: 'dot', 'aria-hidden': 'true' }), st.label);

/** "12 s ago" from the reader's clock; refreshed in place every few seconds while the page is open. */
const agoText = (ms) => {
  const d = Math.max(0, Date.now() - ms);
  return d < 90_000 ? `${Math.round(d / 1000)} s ago` : `${roughly(d)} ago`;
};
const liveAgo = (ms, prefix) => h('span', { class: 'ago', 'data-at': String(ms), 'data-prefix': prefix || '' }, `${prefix || ''}${agoText(ms)}`);
let statusTicker = null;
function stopStatusTicker() {
  if (statusTicker !== null) clearInterval(statusTicker);
  statusTicker = null;
}
function startStatusTicker() {
  stopStatusTicker();
  statusTicker = setInterval(() => {
    const spans = document.querySelectorAll('#app .ago[data-at]');
    if (!spans.length) return stopStatusTicker();
    for (const el of spans) el.textContent = `${el.getAttribute('data-prefix') || ''}${agoText(Number(el.getAttribute('data-at')))}`;
    // D890: a Gas sponsorship tile's "this reading is old" note shows once its reading passes the page's limit.
    for (const el of document.querySelectorAll('#app [data-stale-at]')) el.hidden = Date.now() < Number(el.getAttribute('data-stale-at'));
  }, 5_000);
}

/** D890: the next System status read skips the page's 30 s cache (the Gas sponsorship tile's "Check again"). */
let statusFresh = false;

/** Only the console's own paths are links (the answer is ours, but a path is checked before it becomes an href). */
const pathLink = (l) => (l && typeof l.path === 'string' && /^\/[a-z0-9/_-]*$/u.test(l.path) ? link(l.path, l.label) : '');

function verdictBanner(d) {
  const v = d.verdict;
  const tiles = d.groups.flatMap((g) => g.tiles);
  const passed = tiles.filter((t) => t.state === 'ok').length;
  const off = tiles.filter((t) => t.state === 'not_measured').length;
  const unknown = tiles.filter((t) => t.state === 'unknown').length;
  const parts = [`${passed} of ${tiles.length - off} checks passed`];
  if (unknown) parts.push(`${unknown} unknown`);
  if (off) parts.push(`${off} not measured or not part of this env`);
  const counts = v.state === 'ok' ? '' : [v.critical ? `${v.critical} critical` : '', v.warning ? `${v.warning} warning${v.warning === 1 ? '' : 's'}` : ''].filter(Boolean).join(', ');
  return h(
    'section',
    { class: `verdict ${v.state}`, role: 'status', 'aria-live': 'polite', 'aria-labelledby': 'verdict-title' },
    h('span', { class: 'verdict-mark', 'aria-hidden': 'true' }, icon(v.state === 'ok' ? 'check' : v.state === 'critical' ? 'danger' : 'warn')),
    h(
      'div',
      { class: 'verdict-text' },
      h('h2', { id: 'verdict-title' }, v.state === 'ok' ? 'All systems operational' : `${d.issues.length} issue${d.issues.length === 1 ? '' : 's'}`),
      h('p', {}, v.state === 'ok' ? 'Every check answered and passed.' : `${counts}. ${v.critical ? 'Critical first below' : 'Listed below'}, each with what to do.`),
      h('p', { class: 'verdict-meta' }, `Checked ${time(d.checkedAt)} · `, liveAgo(d.checkedAt), ` · ${parts.join(' · ')}`),
    ),
  );
}

function issueItem(i) {
  return h(
    'li',
    { class: `issue ${i.severity}` },
    h('div', { class: 'issue-head' }, sev(i.severity), h('strong', {}, i.title)),
    h(
      'dl',
      { class: 'issue-facts' },
      h('div', {}, h('dt', {}, 'Affects'), h('dd', {}, i.affects)),
      h('div', {}, h('dt', {}, i.sinceSource === 'source' ? 'Since' : 'First seen'), h('dd', {}, h('time', { datetime: new Date(i.since).toISOString() }, time(i.since)), ' ', h('span', { class: 'muted' }, `(${relative(i.since)}${i.sinceSource === 'source' ? '' : ', by this console'})`))),
      h('div', {}, h('dt', {}, 'Where'), h('dd', {}, i.componentName)),
    ),
    i.action ? h('p', { class: 'issue-action' }, richText(i.action)) : '',
    Array.isArray(i.steps) && i.steps.length ? h('ol', { class: 'issue-steps' }, i.steps.map((x) => h('li', {}, richText(x)))) : '',
    typeof i.code === 'string' && i.code ? engineerCode(i.code) : '',
    i.link || i.playbook ? h('p', { class: 'issue-links' }, pathLink(i.link), i.link && i.playbook ? ' · ' : '', i.playbook ? h('span', {}, 'Playbook: ', playbookLink(i.playbook)) : '') : '',
  );
}

/** "Code for engineers: …": a technical code kept small, under the plain words (D853). */
const engineerCode = (c) => h('p', { class: 'engineer-code' }, 'Code for engineers: ', h('code', {}, c));

/** What is wrong in a sentence and what to do as numbered steps (Gas sponsorship, D843). */
function explainBlock(e) {
  if (!e || typeof e.why !== 'string') return '';
  return h('div', { class: 'explain' }, h('p', { class: 'explain-why' }, e.why), Array.isArray(e.steps) && e.steps.length ? h('ol', { class: 'explain-steps' }, e.steps.map((x) => h('li', {}, richText(x)))) : '', typeof e.code === 'string' && e.code ? engineerCode(e.code) : '');
}

function tileItem(t, checkedAt, staleAfterMs = 15_000) {
  const s = tileState(t.state);
  // A tile may name its state in its own plain words ("Paused: needs a person"); its colour is still the state's.
  const chip = typeof t.stateLabel === 'string' && t.stateLabel ? { ...s, label: t.stateLabel } : s;
  return h(
    'li',
    { class: `tile ${s.cls}${t.explain ? ' wide' : ''}` },
    h('div', { class: 'tile-head' }, stateChip(chip), h('h3', {}, t.name)),
    h('p', { class: 'tile-detail' }, t.detail),
    explainBlock(t.explain),
    Array.isArray(t.lines) && t.lines.length
      ? h('ul', { class: 'tile-lines' }, t.lines.map((l) => {
          const ls = tileState(l.state);
          return h('li', {}, stateChip(typeof l.stateLabel === 'string' && l.stateLabel ? { ...ls, label: l.stateLabel } : ls), h('span', { class: 'tile-line-label' }, l.label), h('span', {}, l.detail));
        }))
      : '',
    // D890: the Gas sponsorship tile's own fresh read, and a note once its reading is old enough that money sent since may not show.
    t.checkAgain ? h('p', { class: 'hint tile-stale', 'data-stale-at': String(checkedAt + staleAfterMs), hidden: Date.now() < checkedAt + staleAfterMs }, liveAgo(checkedAt, 'This reading is from '), '. Money sent since then shows after Check again.') : '',
    h(
      'p',
      { class: 'tile-meta' },
      liveAgo(checkedAt, 'checked '),
      t.link ? h('span', {}, ' · ', pathLink(t.link)) : '',
      t.checkAgain ? h('span', {}, ' · ', h('button', { type: 'button', class: `${btn('secondary')} tile-check`, onclick: () => {
            statusFresh = true;
            render();
          },
        }, 'Check again')) : '',
    ),
  );
}

/** The stats strip under the verdict: the checks by state, so the counts read at a glance. */
function statusStats(d) {
  const tiles = d.groups.flatMap((g) => g.tiles);
  const n = (state) => tiles.filter((t) => t.state === state).length;
  const measured = tiles.length - n('not_measured');
  return stats(stat('Checks passed', `${n('ok')} of ${measured}`), stat('Critical', n('critical')), stat('Warnings', n('warning')), stat('Unknown', n('unknown')), stat('Not measured', n('not_measured')));
}

async function statusPage(main) {
  const fresh = statusFresh;
  statusFresh = false;
  const d = await api('GET', fresh ? '/api/status?fresh=1' : '/api/status');
  main.append(
    pageHead('System status', {
      subtitle: `Every part of ${d.env}: its Workers, the contract and the watchdog, funds, data, scheduled jobs and outside services. Read only; nothing here changes anything.`,
      actions: [h('button', { type: 'button', class: btn('primary'), onclick: () => render() }, 'Check again')],
    }),
    verdictBanner(d),
    statusStats(d),
  );
  if (d.fresh && d.fresh.refused) main.append(h('p', { class: 'hint', role: 'status' }, `A fresh reading was taken ${agoText(d.checkedAt)}, so this is that one. The next fresh reading can be taken in ${Math.max(1, Math.ceil(d.fresh.retryInMs / 1000))} s.`));
  else if (d.fresh) main.append(h('p', { class: 'hint', role: 'status' }, 'A fresh reading: every part was read again just now.'));
  else if (d.cached) main.append(h('p', { class: 'hint' }, `This is the read from ${agoText(d.checkedAt)}: the console reads every part at most every ${Math.round(d.cacheMs / 1000)} s, so a refresh costs nothing. Check again after that for a fresh read, or press Check again on the Gas sponsorship tile for one now.`));
  if (d.issues.length) {
    main.append(panel('Issues', { hint: 'Critical first. Each says what it affects, since when, and what to do.' }, h('ol', { class: 'issues' }, d.issues.map(issueItem))));
  }
  for (const g of d.groups) {
    if (!g.tiles.length) continue;
    const bad = g.tiles.filter((t) => t.state === 'critical' || t.state === 'warning' || t.state === 'unknown').length;
    main.append(panel(g.title, { hint: bad ? `${bad} of ${g.tiles.length} need${bad === 1 ? 's' : ''} a look.` : undefined }, h('ul', { class: 'tiles' }, g.tiles.map((t) => tileItem(t, d.checkedAt, d.staleAfterMs)))));
  }
  if (d.notMeasured && d.notMeasured.length) {
    main.append(panel('Not measured yet', { hint: 'Nothing on this page measures these yet; they aren’t counted as issues. Each says why and how to check it meanwhile.' }, h('ul', { class: 'not-measured' }, d.notMeasured.map((n) => h('li', {}, h('strong', {}, n.what), h('span', {}, richText(n.why)))))));
  }
  startStatusTicker();
}

// ---- Gas sponsorship (D843; staff's name for it since D879): the EVM relayer, and the staff tools ----
//
// Everything on this page comes from the admin Worker in plain words (src/evm-relay.ts): the state, why and what to
// do, the waiting transactions (block-explorer links built by the Worker for well-formed hashes only) and which tools
// may apply now (a tool the relayer would certainly refuse isn't offered; it still checks every one). Each tool says
// what it does and when to use it, takes a note, confirms with its consequence, and shows the relayer's answer. The
// Worker records each use in the audit log before and after. Never a key, a raw transaction or a user's account.

/** The last tool's answer, shown once at the top of the page after it re-reads. */
let evmRelayLast = null;

const NOTE_HELP = '10 to 300 characters, one line. Kept in the audit log and the relayer’s own log, with your name.';
const noteField = (placeholder) => ({ name: 'note', label: 'Note: why you are doing this', placeholder, required: true, minlength: 10, maxlength: 300, size: 'wide', help: NOTE_HELP, invalid: 'Write at least 10 characters, on one line.' });
const slotField = (opts) => ({ name: 'slot', type: 'number', label: opts.label || 'Slot number', required: true, min: opts.min ?? 0, max: opts.max, value: opts.value ?? '', size: 'narrow', help: opts.help });

/** One tool's form: its fields, a confirmation naming the consequence, and the answer shown at the top after a re-read. */
function evmToolForm(d, tool, label, fields, confirmText, opts = {}) {
  return form(
    fields,
    label,
    async (v) => {
      const slot = opts.slot !== undefined ? opts.slot : v.slot !== undefined ? Number(v.slot) : undefined;
      if (opts.keyConfirmation && v.keyConfirmed !== true) throw new ApiError(0, 'key_confirmation_required', '');
      // The page's one-time token: the audit's key for this one use, so sending the same form twice does nothing twice.
      const body = { token: d.token, tool, note: v.note, seen: d.seen, ...(slot !== undefined ? { slot } : {}), ...(opts.keyConfirmation ? { keyConfirmed: true } : {}) };
      try {
        return await api('POST', `/api/evm-relay/${d.chainId}/act`, body);
      } catch (err) {
        // The server answered (a stale page, a used token, an outage): this page's view and its one-time token may
        // be out of date, so it is read again (a fresh view and token) before anything else is sent, with the answer
        // shown at its top. Only a check in this page itself (nothing sent) stays on the form.
        if (!(err instanceof ApiError) || err.status === 0) throw err;
        const e = explain(err);
        return { words: { tone: err.code === 'version_conflict' || err.code === 'already_applied' ? 'warn' : 'error', title: `${label}: ${e.title}`, text: `${e.hint || ''} The page has been read again.`.trim(), steps: [], code: err.code } };
      }
    },
    {
      confirm: typeof confirmText === 'function' ? (v) => confirmText(opts.slot !== undefined ? opts.slot : Number(v.slot)) : confirmText,
      confirmLabel: label,
      danger: !!opts.danger,
      primary: !!opts.primary,
      vertical: true,
      after: async (out) => {
        evmRelayLast = { chainId: d.chainId, words: out.words };
        await render();
      },
    },
  );
}

/** A part's chip, when it isn't fine. */
const LINE_WORDS = { warning: 'Needs a look', critical: 'Problem', unknown: 'Can’t check' };
const RECORD_TONE = { on_chain: 'ok', cancelling: 'warning', refused: 'bad', sent: 'info', not_taken: 'warning', used_elsewhere: 'bad' };

function evmRecordsTable(d) {
  const now = Date.now();
  return table(
    ['Slot', 'App', 'Waiting for', 'Where it stands', 'Transactions on the block explorer', ''],
    d.records.map((r) => {
      let cancel = r.noCancelBecause ? h('span', { class: 'hint' }, r.noCancelBecause) : '';
      if (r.canCancel) {
        const c = disclosure(
          'Cancel…',
          evmToolForm(d, 'cancel', `Cancel slot ${r.slot}`, [noteField('The user’s time limit passed long ago and it blocks the others')], (n) => `Cancel slot ${n}? The user’s action in this slot won’t happen, and that can’t be undone. The relayer sends a harmless empty transfer with a higher fee in its place; whichever copy the network takes first ends the slot.`, { slot: r.slot, danger: true }),
          { small: true },
        );
        cancel = h('div', { class: 'inline-action' }, c.button, c.box);
      }
      return tr(
        h('span', { class: 'nw' }, String(r.slot)),
        r.app,
        h('span', {}, roughly(Math.max(0, now - r.sentAt)), h('span', { class: 'sub' }, r.kind === 'action' ? `time limit ${time(r.deadlineAt)}` : '')),
        h('span', {}, badge(r.stateText, RECORD_TONE[r.state] || ''), r.refusedCode ? h('span', { class: 'sub' }, 'Code for engineers: ', h('code', {}, r.refusedCode)) : ''),
        h('ul', { class: 'copies' }, r.copies.map((c, i) => h('li', {}, c.url ? external(c.url, `${c.hash.slice(0, 10)}…${c.hash.slice(-6)}`) : mono(c.hash), h('span', { class: 'sub' }, c.kind === 'cancel' ? 'cancel' : i === 0 ? 'the user’s action' : `copy ${i + 1}, higher fee`)))),
        cancel,
      );
    }),
    { empty: 'Nothing is waiting: every transaction is on the network.' },
  );
}

function evmToolsPanel(d) {
  const t = d.tools;
  if (t.noneBecause) return panel('Staff tools', {}, note('info', 'No tool is offered now', t.noneBecause));
  const sections = [];
  sections.push(
    h(
      'div',
      { class: 'tool' },
      h('h3', {}, 'Resume'),
      h('p', {}, 'Starts gas sponsorship again. Use it once you have done what the box above says. The relayer checks the network first and says no if the numbers still disagree. It can’t tell whether its key is safe: if the box above says the key may be used by someone else, wait for the engineer.'),
      t.restartsByItself
        ? h('p', { class: 'hint' }, `You don’t need Resume for this pause: it restarts by itself within 2 minutes of the money arriving. ${t.resumeNeeds && t.resumeNeeds.met ? 'The wallet already has enough for Resume, if you want it to restart now.' : `Resume needs at least ${t.resumeNeeds ? t.resumeNeeds.amount : 'more money'} in the wallet first: before that it says no.`}`)
        : '',
      !t.resume
        ? h('p', { class: 'hint' }, 'Not needed now: gas sponsorship isn’t paused.')
        : t.resumeNeedsKeyConfirmation
          ? [
              note('error', 'Only after the engineer says so', 'The box above says the relayer’s key may be used by someone else. Resume only once an engineer has made the key safe or replaced it. Your confirmation is kept in the audit log.'),
              evmToolForm(d, 'resume', 'Resume', [{ name: 'keyConfirmed', type: 'checkbox', label: 'An engineer has confirmed the key is safe or replaced' }, noteField('Ana (engineer) replaced the key at 14:20 UTC and moved the money out')], 'Resume gas sponsorship on the engineer’s word that the key is safe or replaced? The relayer checks the network first, but it can’t tell whether its key is safe.', { danger: true, keyConfirmation: true }),
            ]
          : evmToolForm(d, 'resume', 'Resume', [noteField(`Sent 0.1 ${d.coin || 'test ETH'} from the faucet; balance now 0.12`)], 'Resume gas sponsorship? The relayer checks the network first, and says no if the problem is still there.', { primary: true }),
    ),
    h('div', { class: 'tool' }, h('h3', {}, 'Cancel a slot'), h('p', {}, 'Sends a harmless empty transfer in a slot’s place, so a stuck transaction stops holding up the ones behind it. The user’s action in that slot then doesn’t happen. It is offered only once a slot’s time limit has passed (or while the relayer is paused for a slot stuck past it). Press “Cancel…” on its row above.')),
  );
  const closable = d.records.filter((r) => r.canClose);
  const advanced = h(
    'details',
    { class: 'advanced' },
    h('summary', {}, 'Advanced: rarely needed'),
    note('error', 'Only when someone else has used the relayer’s key', 'These three tools fix the relayer’s slot numbers after a transaction it didn’t send. Use them only when the box above tells you to, ideally with an engineer. The relayer still checks each one and says no if it isn’t safe.'),
    h(
      'div',
      { class: 'tool' },
      h('h3', {}, 'Fill a gap'),
      h('p', {}, `Puts a harmless empty transfer into an empty slot so the slots after it can go through. It costs a little ${d.coinShort || 'ETH'} for gas, from the relayer wallet. Use it only when the relayer is paused because a slot is empty.`),
      t.fill
        ? evmToolForm(d, 'fill', 'Fill the gap', [slotField({ max: t.fill.max, value: t.fill.suggested ?? '', help: t.fill.suggested !== null ? `The empty slot the relayer found: ${t.fill.suggested}.` : 'The empty slot, from the box above.' }), noteField('Slot 41 is empty after a transaction we did not send')], (n) => `Fill slot ${n} with a harmless empty transfer? It costs a little ${d.coinShort || 'ETH'} for gas, from the relayer wallet.`, { danger: true })
        : h('p', { class: 'hint' }, 'Not possible now: the relayer has no earlier slot, or its key isn’t loaded.'),
    ),
    h(
      'div',
      { class: 'tool' },
      h('h3', {}, 'Close as “used by something else”'),
      h('p', {}, 'Writes off a slot that the network shows was used by a transaction Journear didn’t send. Use it only when the relayer is paused for that reason, after the engineer has handled the key.'),
      h('p', {}, d.closeBilling),
      closable.length
        ? evmToolForm(d, 'close', 'Close the slot', [{ name: 'slot', type: 'select', label: 'Slot number', required: true, size: 'narrow', value: String(d.plain.explained && d.plain.code && /slot (\d+)/u.exec(d.plain.code) ? /slot (\d+)/u.exec(d.plain.code)[1] : closable[0].slot), options: closable.map((r) => ({ value: String(r.slot), label: `Slot ${r.slot}` })) }, noteField('The explorer shows slot 41 used by a transfer we did not send')], (n) => `Close slot ${n} as used by something else? ${d.closeBilling} This can’t be undone.`, { danger: true })
        : h('p', { class: 'hint' }, 'Not possible now: no transaction is waiting.'),
    ),
    h(
      'div',
      { class: 'tool' },
      h('h3', {}, 'Set the next slot number'),
      h('p', {}, 'Moves the relayer’s next slot number up to the network’s own count for its wallet, after someone else used the key. It can only go up. Use it only when the relayer is paused because of transactions it didn’t send, after the engineer has handled the key.'),
      t.adopt
        ? [
            h('p', {}, `The network says the next slot number is ${t.adopt.suggested}.`),
            evmToolForm(d, 'adopt_nonce', 'Set the number', [slotField({ label: 'Next slot number', min: t.adopt.min, value: t.adopt.suggested ?? '', help: `The network’s own count for the relayer wallet (at least ${t.adopt.min}). The relayer checks it again and says no if it differs.` }), noteField('Engineer replaced the key; the network says the next slot is 45')], (n) => `Set the relayer’s next slot number to ${n}? It can never go back down.`, { danger: true }),
          ]
        : h('p', { class: 'hint' }, t.adoptBecause || 'Not possible now.'),
    ),
  );
  return panel('Staff tools', { hint: 'Safest first. Each asks for a note and says what it will do before it does it.' }, h('div', { class: 'stack' }, sections, advanced));
}

async function evmRelayPage(main, chainId) {
  const d = await api('GET', `/api/evm-relay/${chainId}`);
  const p = d.plain;
  const tone = p.severity === 'ok' ? 'ok' : p.severity === 'critical' ? 'critical' : p.severity === 'warning' ? 'warning' : 'unknown';
  main.append(
    pageHead(d.title, {
      crumbs: [{ href: '/status', text: 'System status' }],
      subtitle: `Journear pays users’ gas on ${d.chainName} through its relayer. This page shows what the relayer is doing, and the tools staff use when it needs a person.`,
      actions: [h('button', { type: 'button', class: btn('secondary'), onclick: () => render() }, 'Check again')],
    }),
  );
  if (evmRelayLast && evmRelayLast.chainId === chainId) {
    const w = evmRelayLast.words;
    evmRelayLast = null;
    const steps = Array.isArray(w.steps) && w.steps.length ? [h('ol', { class: 'explain-steps' }, w.steps.map((x) => h('li', {}, richText(x))))] : [];
    main.append(h('div', { class: 'act-result' }, note(w.tone, w.title, w.text, ...steps, ...(w.code ? [engineerCode(w.code)] : []))));
  }
  main.append(
    panel(
      'Now',
      {},
      h('div', { class: `evm-state ${tone}` }, stateChip({ ...tileState(tone), label: p.label }), h('p', { class: 'tile-detail' }, p.detail)),
      explainBlock(p.explained ? { ...p.explained, code: p.code } : null),
      facts(p.lines.map((l) => [l.label, l.label === 'Relayer wallet' ? h('span', {}, mono(l.detail), p.walletUrl ? [' ', external(p.walletUrl, 'Open on the block explorer')] : '') : h('span', {}, LINE_WORDS[l.state] ? [stateChip({ ...tileState(l.state), label: LINE_WORDS[l.state] }), ' '] : '', l.detail)])),
      h('p', { class: 'hint' }, `Read ${time(d.readAt)}.`),
    ),
    panel('Waiting transactions', { hint: d.apps === 'recorded' ? 'Oldest slot first. A slot is the relayer’s transaction number: each one ends on the network, by the user’s action or by its cancel.' : 'Oldest slot first. Which app each one belongs to shows once the sponsorship’s send records exist in this environment.' }, evmRecordsTable(d)),
    evmToolsPanel(d),
    panel(
      'Recent staff actions',
      { hint: 'The relayer’s own log: who, when, what, the note and its answer. The audit log has each one too.' },
      table(
        ['When', 'Who', 'Tool', 'Slot', 'Note', 'Answer'],
        d.staffLog.map((e) => tr(time(e.at), e.who, e.tool, e.slot === null ? '' : String(e.slot), e.note, e.done ? badge('Done', 'ok') : h('span', {}, badge('Refused', 'warning'), e.refused ? h('span', { class: 'sub' }, h('code', {}, e.refused)) : ''))),
        { empty: 'No staff action yet.' },
      ),
    ),
  );
}

// ---- Partner labels (D894; partners read "request labels"): the staff feed of label changes, Block and Allow, the switches ----
//
// Partners write the words the approval window shows for their apps' requests ("{App} says: …"). Every change appears
// here for its whole wait: the organisation, the apps, what users would see (example values), what changes against what
// users see now, and when it goes live. Nothing is needed for a change to go live; "Block this change" stops one, and
// while staff review is switched on a change waits for "Allow". The partner's words are always written as text, never
// as markup. Each tool sends the page's one-time token and what the page saw; the Worker records it in the audit log
// before and after, and a change that moved since the page was read is refused (nothing done).

/** The last tool's answer, shown once at the top of the page after it re-reads. */
let labelsLast = null;

const LABEL_WAITING = new Set(['proposed', 'announced', 'waiting_review']);
const LABEL_STATE = {
  proposed: ['Waiting for the notice email', 'warning'],
  announced: ['Goes live at its time', 'info'],
  waiting_review: ['Waiting for a staff Allow', 'warning'],
  in_force: ['Live', 'ok'],
  blocked: ['Blocked by staff', 'bad'],
  cancelled: ['Cancelled by the partner', ''],
  lapsed: ['Lapsed', ''],
  replaced: ['Replaced by a newer change', ''],
  removed: ['Removed by the partner', ''],
};
/** "in 3 h 5 min" from the reader's clock; "any moment now" once the time has passed. */
const labelCountdown = (at) => (at - Date.now() > 0 ? `in ${roughly(at - Date.now())}` : 'any moment now');
/** A change's state in words: the state, with its time where it has one. */
function labelStateText(ch) {
  if (ch.state === 'announced' && typeof ch.activeFrom === 'number') return `Goes live ${time(ch.activeFrom)} (${labelCountdown(ch.activeFrom)})${ch.reviewRequired && !ch.allowedAt ? ', once staff press Allow' : ''}`;
  if (ch.state === 'waiting_review') return `Waiting for a staff Allow${typeof ch.lapsesAt === 'number' ? ` (lapses ${time(ch.lapsesAt)})` : ''}`;
  if (ch.state === 'proposed') return `Waiting for the notice email${typeof ch.lapsesAt === 'number' ? ` (lapses ${time(ch.lapsesAt)} if it can’t be sent)` : ''}`;
  // D894 after review: an older version that ended because its live successor was blocked (users then see the plain window).
  if (ch.state === 'replaced' && ch.endReason === 'blocked_successor') return 'Ended when the newer version was blocked: neither shows';
  if (ch.state === 'lapsed') return ch.endReason === 'not_reviewed' ? 'Lapsed: nobody allowed it in time' : ch.endReason === 'not_announced' ? 'Lapsed: the notice email couldn’t be sent in time' : 'Lapsed';
  return (LABEL_STATE[ch.state] || [ch.state])[0];
}
const labelBadge = (ch) => badge(labelStateText(ch), (LABEL_STATE[ch.state] || [, ''])[1]);
const OFF_WORDS = { entry: 'These labels are switched off', org: 'Switched off for this organisation', all: 'Every partner label is switched off' };
const labelApps = (ch) => (ch.apps || []).map((a) => named(a.name || a.id, a.id));
const orgOf = (orgNames, id) => named((orgNames && orgNames[id]) || id, orgNames && orgNames[id] ? id : null);

/** What users would see (example values): each line, and its rows. The partner's words as text only. */
function labelPreviewBlock(preview) {
  if (!preview) return note('warn', 'The preview can’t be shown', 'The stored labels can’t be read as they are now. Ask an engineer to look.');
  return h(
    'div',
    { class: 'label-preview' },
    h('p', { class: 'hint' }, `${preview.context ? `${preview.context}. ` : ''}The values are made-up examples.`),
    h(
      'ul',
      { class: 'label-lines' },
      (preview.formats || []).map((f) => h('li', {}, h('p', { class: 'label-line' }, f.line), f.fields && f.fields.length ? h('dl', { class: 'label-rows' }, f.fields.flatMap((x) => [h('dt', {}, x.label), h('dd', {}, x.value)])) : '')),
    ),
    // Every listed account's name and account whole: the lines show one example account only.
    Array.isArray(preview.accounts) && preview.accounts.length ? [h('p', { class: 'hint' }, 'The accounts and the names users can be shown for them:'), h('ul', { class: 'label-accounts' }, preview.accounts.map((a) => h('li', {}, a)))] : '',
  );
}

const DIFF_WORDS = { added: ['New', 'info'], changed: ['Changed', 'warning'], removed: ['Removed', 'bad'], same: ['Unchanged', ''] };
/** Compared with what users see now: each line added, changed (before and after), removed or unchanged. */
function labelDiffBlock(diff) {
  if (!Array.isArray(diff) || !diff.length) return h('p', { class: 'hint' }, 'Nothing to compare.');
  return h(
    'ul',
    { class: 'label-diff' },
    diff.map((d) =>
      h(
        'li',
        { class: `diff-${d.change}` },
        badge(...(DIFF_WORDS[d.change] || [d.change, ''])),
        ' ',
        d.change === 'changed' ? h('span', {}, h('span', { class: 'sub' }, 'Before: ', h('span', { class: 'diff-before' }, d.before || '')), h('span', { class: 'sub' }, 'Now: ', h('span', { class: 'diff-after' }, d.after || ''))) : h('span', {}, d.change === 'removed' ? d.before || '' : d.after || ''),
      ),
    ),
  );
}

/** One change in the feed: its state, organisation and apps, the preview, the diff, and the link to its page. */
function labelFeedItem(item, orgNames) {
  const ch = item.change;
  return h(
    'li',
    { class: 'label-item', 'data-change': ch.id },
    h('div', { class: 'label-item-head' }, labelBadge(ch), ch.off ? badge(OFF_WORDS[ch.off] || 'Switched off', 'warning') : '', h('strong', {}, link(`/labels/${encodeURIComponent(ch.id)}`, `Open ${ch.id}`))),
    facts([
      ['Organisation', orgOf(orgNames, ch.orgId)],
      ['Apps', h('span', {}, labelApps(ch))],
      ['Proposed', when(ch.proposedAt)],
      ch.reviewRequired ? ['Staff review', ch.allowedAt ? `Allowed ${time(ch.allowedAt)}` : 'Required: it waits for Allow'] : null,
    ]),
    h('h3', {}, 'What users would see (example values)'),
    labelPreviewBlock(item.preview),
    h('h3', {}, 'Compared with what users see now'),
    labelDiffBlock(item.diff),
  );
}

const LABEL_NOTE_INVALID = 'Write at least 10 characters, on one line.';
/** The note of a tool: 10 to 300 characters, one line; `label` says who reads it. */
const labelNoteField = (label, placeholder) => ({ name: 'note', label, placeholder, required: true, minlength: 10, maxlength: 300, size: 'wide', help: '10 to 300 characters, one line. Kept in the audit log, with your name.', invalid: LABEL_NOTE_INVALID });
const PARTNER_NOTE = 'Why (the partner’s security contacts see this note; it is kept in the audit log)';
const STAFF_NOTE = 'Why (kept in the audit log)';

/** The answer of a tool the server refused: in words, with the server's own sentence, and the page read again. */
function refusedWords(label, err) {
  const e = explain(err);
  return { tone: err.code === 'version_conflict' || err.code === 'already_applied' ? 'warn' : 'error', title: `${label}: ${e.title}`, text: `${err.message && err.message !== err.code ? err.message : e.hint || ''} The page has been read again.`.trim(), code: err.code };
}

/** One tool's form: it posts `body(values)` to `path`, then the page reads again with the answer at its top. */
function labelToolForm(where, label, fields, path, body, confirmText, opts = {}) {
  return form(
    fields,
    label,
    async (v) => {
      try {
        return await api('POST', path, body(v));
      } catch (err) {
        // The server answered (a page that moved, a form already sent, an outage): this page and its one-time token
        // may be out of date, so it is read again first. Only a check in this page itself (nothing sent) stays here.
        if (!(err instanceof ApiError) || err.status === 0) throw err;
        return { words: refusedWords(label, err) };
      }
    },
    {
      confirm: confirmText,
      confirmLabel: label,
      danger: !!opts.danger,
      primary: !!opts.primary,
      vertical: true,
      after: async (out) => {
        labelsLast = { where, words: out.words };
        await render();
      },
    },
  );
}

/** The last tool's answer, once, at the top of the page it was sent from. */
function labelsLastNote(main, where) {
  if (!labelsLast || labelsLast.where !== where) return;
  const w = labelsLast.words || { tone: 'info', title: 'Done', text: '' };
  labelsLast = null;
  main.append(h('div', { class: 'act-result' }, note(w.tone, w.title, w.text, ...(w.code ? [engineerCode(w.code)] : []))));
}

/** A switch's form: what it does, the note, and its confirmation. */
function switchForm(d, where, target, what, seenVersion, label, confirmText, noteLabel, opts = {}) {
  return labelToolForm(where, label, [labelNoteField(noteLabel, opts.placeholder || 'Why, in one line')], '/api/labels/controls', (v) => ({ token: d.token, target, what, note: v.note, seenVersion }), confirmText, opts);
}

const byWhen = (who, at) => h('span', {}, typeof at === 'number' ? when(at) : '', who ? h('span', { class: 'sub' }, `by ${who}`) : '');

/** The switches: every partner label (off / back on), review for everyone, the organisations with a switch, the sets switched off, and one organisation's. */
function labelSwitchesPanel(d) {
  const c = d.controls;
  const all = c.all;
  const where = '/labels';
  const everyone = h(
    'div',
    { class: 'tool' },
    h('h3', {}, 'Every partner label'),
    h('p', {}, all.labelsOff ? h('span', {}, badge('Off', 'warning'), ' Users of every partner’s apps see the plain approval window, without the partner’s words.') : h('span', {}, badge('On', 'ok'), ' Partners’ words show in the approval window once each change passes its wait.')),
    all.labelsOff && (all.updatedBy || all.updatedAt) ? h('p', { class: 'hint' }, 'Switched off ', byWhen(all.updatedBy, all.updatedAt), all.note ? [' · ', h('span', {}, `“${all.note}”`)] : '') : '',
    all.labelsOff
      ? switchForm(d, where, { kind: 'all' }, 'on', all.version, 'Turn every partner label back on', 'Turn every partner label back on? Versions that passed their wait show again, including any whose time came while switched off; a change still waiting keeps waiting.', STAFF_NOTE)
      : switchForm(d, where, { kind: 'all' }, 'off', all.version, 'Switch every partner label off', 'Switch every partner label off? Users of every partner’s apps see the plain approval window, without the partner’s words, until staff turn them back on.', STAFF_NOTE, { danger: true }),
  );
  const review = h(
    'div',
    { class: 'tool' },
    h('h3', {}, 'Staff review for everyone'),
    h('p', {}, all.reviewRequired ? h('span', {}, badge('On', 'warning'), ' No change goes live until staff press Allow; one nobody allows lapses 7 days after its time.') : h('span', {}, badge('Off', ''), ' Changes go live at their time unless staff block them.')),
    all.reviewRequired
      ? switchForm(d, where, { kind: 'all' }, 'review_off', all.version, 'Turn review off for everyone', 'Turn staff review off for everyone? Changes waiting for an Allow go live at their time (or at once if it has passed), unless an organisation’s own review is on.', STAFF_NOTE)
      : switchForm(d, where, { kind: 'all' }, 'review_on', all.version, 'Require review for everyone', 'Require staff review for every change? None goes live until staff press Allow, and one nobody allows lapses 7 days after its time.', STAFF_NOTE),
  );
  // Every org with a switch row comes back (its version is what the next switch needs); the table shows those with one on.
  const orgRows = c.orgs.filter((o) => o.labelsOff || o.reviewRequired).map((o) => {
    const actions = [];
    if (o.labelsOff) {
      const f = disclosure('Turn back on…', switchForm(d, where, { kind: 'org', orgId: o.orgId }, 'on', o.version, 'Turn back on', 'Turn this organisation’s partner labels back on? Versions that passed their wait show again, including any whose time came while switched off; a change still waiting keeps waiting.', PARTNER_NOTE), { small: true });
      actions.push(h('div', { class: 'inline-action' }, f.button, f.box));
    }
    if (o.reviewRequired) {
      const f = disclosure('Review off…', switchForm(d, where, { kind: 'org', orgId: o.orgId }, 'review_off', o.version, 'Turn review off', 'Turn staff review off for this organisation? Its changes waiting for an Allow go live at their time (or at once if it has passed).', PARTNER_NOTE), { small: true });
      actions.push(h('div', { class: 'inline-action' }, f.button, f.box));
    }
    return tr(orgOf(d.orgNames, o.orgId), o.labelsOff ? badge('Off', 'warning') : badge('On', 'ok'), o.reviewRequired ? badge('Required', 'warning') : 'Not required', byWhen(o.updatedBy, o.updatedAt), o.note || '', h('div', { class: 'stack' }, actions));
  });
  const entryRows = c.entries.map((e) => {
    const f = disclosure('Turn back on…', switchForm(d, where, { kind: 'entry', labelId: e.labelId }, 'on', e.version, 'Turn back on', 'Turn these labels back on? A version that passed its wait shows again, including one whose time came while switched off; a change still waiting keeps waiting.', PARTNER_NOTE), { small: true });
    return tr(mono(e.labelId), orgOf(d.orgNames, e.orgId), byWhen(e.offBy, e.offAt), e.note || '', h('div', { class: 'inline-action' }, f.button, f.box));
  });
  const orgForm = (() => {
    // One organisation's switch, by its id; the version is the one this page read for it (0 for one without a switch).
    const fields = [
      { name: 'orgId', label: 'Organisation id', required: true, placeholder: 'org_…', pattern: '^org_[A-Za-z0-9]{1,64}$', help: 'As on its Organisations page.', invalid: 'An organisation id starts with org_.' },
      { name: 'what', type: 'select', label: 'Switch', required: true, options: [{ value: 'off', label: 'Switch its partner labels off' }, { value: 'on', label: 'Turn its partner labels back on' }, { value: 'review_on', label: 'Require staff review for its changes' }, { value: 'review_off', label: 'Stop requiring staff review' }], value: 'off' },
      labelNoteField(PARTNER_NOTE, 'Why, in one line'),
    ];
    const CONFIRM = {
      off: 'Switch this organisation’s partner labels off? Users of its apps see the plain approval window, without its words, until staff turn them back on.',
      on: 'Turn this organisation’s partner labels back on? Versions that passed their wait show again, including any whose time came while switched off; a change still waiting keeps waiting.',
      review_on: 'Require staff review for this organisation? None of its changes goes live until staff press Allow; one nobody allows lapses 7 days after its time.',
      review_off: 'Stop requiring staff review for this organisation? Its changes waiting for an Allow go live at their time (or at once if it has passed).',
    };
    return h(
      'div',
      {},
      form(
        fields,
        'Apply to this organisation',
        async (v) => {
          const known = c.orgs.find((o) => o.orgId === v.orgId);
          try {
            return await api('POST', '/api/labels/controls', { token: d.token, target: { kind: 'org', orgId: v.orgId }, what: v.what, note: v.note, seenVersion: known ? known.version : 0 });
          } catch (err) {
            if (!(err instanceof ApiError) || err.status === 0) throw err;
            return { words: refusedWords('Apply to this organisation', err) };
          }
        },
        { confirm: (v) => CONFIRM[v.what] || 'Apply this switch?', confirmLabel: 'Apply to this organisation', vertical: true, after: async (out) => ((labelsLast = { where, words: out.words }), render()) },
      ),
    );
  })();
  return panel(
    'Switches',
    { hint: 'Each switch acts at once and is recorded in the audit log with your note. Turning one back on never makes a waiting change go live sooner.' },
    h('div', { class: 'stack' }, everyone, review),
    h('h3', {}, 'Organisations with a switch'),
    table(['Organisation', 'Partner labels', 'Staff review', 'Set', 'Note', ''], orgRows, { empty: 'No organisation has a switch set.' }),
    h('h3', {}, 'Sets of labels switched off'),
    table(['Labels', 'Organisation', 'Switched off', 'Note', ''], entryRows, { empty: 'None: no set of labels is switched off on its own.' }),
    h('h3', {}, 'One organisation'),
    orgForm,
  );
}

/** "Partner label changes waiting" on Feed and notices: how many, and where they are. */
function labelsWaitingPanel(l) {
  if (l === undefined) return '';
  return panel(
    'Partner label changes waiting',
    { hint: 'Partner labels are the words partners write for the approval window (partners call them request labels). Every change shows on Partner labels for its whole wait. Nothing is needed for one to go live; staff can block one.' },
    l === null
      ? note('warn', 'The API didn’t answer', 'The partner label changes can’t be counted right now. Open Partner labels to try again.')
      : h('p', {}, l.waiting === 0 ? 'None waiting.' : `${l.waiting} waiting${l.awaitingAllow ? `, ${l.awaitingAllow} of them for a staff Allow` : ''}${l.notAnnounced ? `, ${l.notAnnounced} not yet emailed to the partner` : ''}.`, ' ', link('/labels', 'Open Partner labels')),
  );
}

async function labelsPage(main) {
  const d = await api('GET', '/api/labels');
  main.append(
    pageHead('Partner labels', {
      subtitle: 'The words partners write for the approval window, shown to their users as “{App} says: …” (partners call them request labels). Every change waits its time after the partner’s security contacts are emailed. Nothing is needed for it to go live; block one that would mislead users.',
      actions: [h('button', { type: 'button', class: btn('secondary'), onclick: () => render() }, 'Check again')],
    }),
  );
  labelsLastNote(main, '/labels');
  const waiting = d.items.filter((i) => LABEL_WAITING.has(i.change.state));
  const decided = d.items.filter((i) => !LABEL_WAITING.has(i.change.state));
  main.append(
    panel('Waiting', { hint: 'Soonest live first. Open one to block it, or to allow it while staff review is on.' }, waiting.length ? h('ol', { class: 'label-feed' }, waiting.map((i) => labelFeedItem(i, d.orgNames))) : emptyState('No change is waiting', 'When a partner proposes request labels, the change shows here for its whole wait.')),
    panel('Decided in the last 14 days', {}, decided.length ? h('ol', { class: 'label-feed' }, decided.map((i) => labelFeedItem(i, d.orgNames))) : emptyState('Nothing decided lately', '')),
    labelSwitchesPanel(d),
  );
}

async function labelPage(main, changeId) {
  const d = await api('GET', `/api/labels/${encodeURIComponent(changeId)}`);
  const item = d.item;
  const ch = item.change;
  const where = `/labels/${ch.id}`;
  const seen = { labelsVersion: item.labelsVersion, state: ch.state };
  main.append(
    pageHead('Partner label change', {
      crumbs: [{ href: '/labels', text: 'Partner labels' }],
      subtitle: `${(ch.apps || []).map((a) => a.name || a.id).join(', ')} · ${d.orgName || ch.orgId}`,
      actions: [h('button', { type: 'button', class: btn('secondary'), onclick: () => render() }, 'Check again')],
    }),
  );
  labelsLastNote(main, where);
  main.append(
    panel(
      'Now',
      {},
      h('p', {}, labelBadge(ch), ch.off ? [' ', badge(OFF_WORDS[ch.off] || 'Switched off', 'warning')] : ''),
      facts([
        ['Organisation', named(d.orgName || ch.orgId, d.orgName ? ch.orgId : null)],
        ['Apps', h('span', {}, labelApps(ch))],
        ['Environment', envBadge(ch.environment)],
        ['Shown to users now', ch.served ? 'Yes' : 'No'],
        ['Proposed', when(ch.proposedAt)],
        ['Notice emailed', ch.notifiedAt ? when(ch.notifiedAt) : 'Not yet'],
        typeof ch.activeFrom === 'number' ? [ch.activeFrom <= Date.now() ? 'Its time' : 'Goes live', when(ch.activeFrom)] : null,
        typeof ch.lapsesAt === 'number' && LABEL_WAITING.has(ch.state) ? ['Lapses', when(ch.lapsesAt)] : null,
        ['Staff review', ch.reviewRequired ? (ch.allowedAt ? `Allowed ${time(ch.allowedAt)}` : 'Required: it waits for Allow') : 'Not required'],
        ch.blockedAt ? ['Blocked', h('span', {}, when(ch.blockedAt), ch.blockNote ? h('span', { class: 'sub' }, `“${ch.blockNote}”`) : '')] : null,
        ['Change', mono(ch.id)],
        ['Labels', mono(ch.labelId)],
        ch.previousId ? ['Replaces', link(`/labels/${encodeURIComponent(ch.previousId)}`, ch.previousId)] : null,
      ]),
    ),
    panel('What users would see (example values)', {}, labelPreviewBlock(item.preview)),
    panel('Compared with what users see now', {}, labelDiffBlock(item.diff)),
    labelToolsPanel(d, where, seen),
  );
}

const BLOCKABLE = new Set(['proposed', 'announced', 'waiting_review', 'in_force']);
function labelToolsPanel(d, where, seen) {
  const ch = d.item.change;
  const path = `/api/labels/${encodeURIComponent(ch.id)}/act`;
  const tools = [];
  const allowable = ch.reviewRequired && !ch.allowedAt && LABEL_WAITING.has(ch.state);
  if (allowable)
    tools.push(
      h(
        'div',
        { class: 'tool' },
        h('h3', {}, 'Allow'),
        h('p', {}, 'Staff review is on for this organisation, so this change waits for an Allow. Allow it only when the words are honest about what the request does. Its own wait still applies.'),
        labelToolForm(where, 'Allow', [labelNoteField(PARTNER_NOTE, 'Read the lines: they say what the call does')], path, (v) => ({ token: d.token, tool: 'allow', note: v.note, seen }), 'Allow this change? It goes live at its time, or at once if its time has passed.', { primary: true }),
      ),
    );
  if (BLOCKABLE.has(ch.state))
    tools.push(
      h(
        'div',
        { class: 'tool' },
        h('h3', {}, 'Block this change'),
        h('p', {}, ch.state === 'in_force' ? 'Users see these words now. Blocking stops them at once, and the partner is told, with your note: their security contacts by email, and everyone in their organisation on the console’s Request labels tab for 14 days.' : 'Stops this change: users never see it, and the partner is told, with your note: their security contacts by email, and everyone in their organisation on the console’s Request labels tab for 14 days. Use it when the words would mislead users.'),
        labelToolForm(
          where,
          'Block this change',
          [labelNoteField('Why (everyone in the partner’s organisation can read this note; it is kept in the audit log)', 'The words say “collect a stamp” but the call moves money')],
          path,
          (v) => ({ token: d.token, tool: 'block', note: v.note, seen }),
          ch.state === 'in_force' ? 'Block this change? Users stop seeing it at once, and the partner is told Journear blocked it.' : 'Block this change? Users will never see it, and the partner is told Journear blocked it.',
          { danger: true },
        ),
      ),
    );
  // One set of labels' own kill switch (the entry, every version of it), with the entry's switch version this page read.
  if (BLOCKABLE.has(ch.state) || ch.off === 'entry') {
    const entryVersion = typeof d.item.entryVersion === 'number' ? d.item.entryVersion : 0;
    tools.push(
      ch.off === 'entry'
        ? h(
            'div',
            { class: 'tool' },
            h('h3', {}, 'Turn these labels back on'),
            h('p', {}, 'Staff switched this set of labels off. Turning it back on shows the newest version that passed its wait, including one whose time came while it was off; a waiting change still waits.'),
            switchForm(d, where, { kind: 'entry', labelId: ch.labelId }, 'on', entryVersion, 'Turn these labels back on', 'Turn these labels back on? A version that passed its wait shows again, including one whose time came while switched off; a change still waiting keeps waiting.', PARTNER_NOTE),
          )
        : h(
            'div',
            { class: 'tool' },
            h('h3', {}, 'Switch these labels off'),
            h('p', {}, 'Every version of this set of labels stops showing at once, now and later, until staff turn it back on. Use it to stop one partner’s words quickly without blocking a change.'),
            switchForm(d, where, { kind: 'entry', labelId: ch.labelId }, 'off', entryVersion, 'Switch these labels off', 'Switch these labels off? Users of these apps see the plain approval window, without the partner’s words, until staff turn them back on.', PARTNER_NOTE, { danger: true }),
          ),
    );
  }
  if (!tools.length) tools.push(h('p', { class: 'hint' }, `Nothing to do: this change is ${labelStateText(ch).toLowerCase()}.`));
  return panel('Staff tools', { hint: 'Each asks for a note and says what it will do before it does it. It is recorded in the audit log with your name.' }, h('div', { class: 'stack' }, tools));
}

async function upgradesPage(main) {
  const { pendingUpgrades: p } = await api('GET', '/api/governance/pending-upgrades');
  main.append(pageHead('Pending upgrades', { subtitle: `What the contract owner has queued for ${p.signer} (${p.env}), read ${time(p.readAtMs)}. Partners see the same page. Each waits the governance delay (${span(p.governanceDelayMs)}) so partners and users can react, for example by exporting keys.` }));
  if (p.paused) main.append(note('error', 'The contract is paused', ''));
  if (!p.anyPending) main.append(panel('Nothing is pending', {}, emptyState('Nothing is pending', 'No upgrade, owner transfer, withdrawal or delay change is queued.', 'ok')));
  if (p.upgrade) {
    const u = p.upgrade;
    main.append(
      panel(
        'Contract upgrade',
        {},
        facts([
          ['Code hash', mono(u.codeHash)],
          ['Proposed', time(u.proposedAtMs)],
          ['Can be executed', countdown(u.executableAtMs)],
        ]),
        u.release
          ? [
              h('p', {}, `Release ${u.release.version}, source commit `, mono(u.release.commit), '. Rebuild it and compare the hash:'),
              commandBlock(u.release.buildCommand),
              ...(u.release.diffCommand ? [h('p', {}, 'What changed since the last release:'), commandBlock(u.release.diffCommand)] : [h('p', { class: 'muted' }, 'The first published release: no earlier release to compare with.')]),
            ]
          : note('warn', 'Not a published release', 'No source commit or reproducible-build command is on record for this code hash. Treat it as unexplained until it is published.'),
      ),
    );
  }
  if (p.ownerTransfer) main.append(panel('Owner transfer', {}, table(['New owner', 'Can be accepted'], [tr(mono(p.ownerTransfer.owner), countdown(p.ownerTransfer.acceptableAtMs))])));
  if (p.withdrawal) main.append(panel('Withdrawal', {}, table(['Receiver', 'Amount (NEAR)', 'Can be executed'], [tr(mono(p.withdrawal.receiver), near(p.withdrawal.amountYocto), countdown(p.withdrawal.executableAtMs))])));
  if (p.delayDecreases.length) main.append(panel('Shorter delays', {}, table(['Delay', 'Now', 'Becomes', 'Effective'], p.delayDecreases.map((x) => tr(x.delay, span(x.currentMs), span(x.valueMs), countdown(x.effectiveAtMs))))));
  if (p.consoleAudienceAdditions.length) main.append(panel('New console sign-in clients', {}, table(['Provider', 'Audience', 'Effective'], p.consoleAudienceAdditions.map((x) => tr(x.provider, mono(x.aud), countdown(x.effectiveAtMs))))));
}

async function playbooksPage(main) {
  const params = new URLSearchParams(location.search);
  const d = await api('GET', `/api/playbooks?${params}`);
  const filter = h(
    'form',
    {
      class: 'form',
      role: 'search',
      onsubmit: (ev) => {
        ev.preventDefault();
        const q = new URLSearchParams();
        for (const k of ['q', 'kind', 'severity']) if (filter.elements[k].value.trim()) q.set(k, filter.elements[k].value.trim());
        history.pushState(null, '', `/security/playbooks?${q}`);
        render();
      },
    },
    field({ name: 'q', type: 'search', label: 'Search', optional: false, value: params.get('q') || '', placeholder: 'e.g. relayer, paused, key' }),
    field({ name: 'kind', type: 'select', label: 'Type', optional: false, size: 'narrow', value: params.get('kind') || '', options: [{ value: '', label: 'All' }, { value: 'alert', label: 'Alerts' }, { value: 'incident', label: 'Incidents' }] }),
    field({ name: 'severity', type: 'select', label: 'Severity', optional: false, size: 'narrow', value: params.get('severity') || '', options: [{ value: '', label: 'All' }, { value: 'critical', label: 'Critical' }, { value: 'warning', label: 'Warning' }, { value: 'info', label: 'Info' }] }),
    h('div', { class: 'form-actions' }, h('button', { type: 'submit', class: btn('primary') }, icon('search'), 'Search')),
  );
  main.append(
    pageHead('Playbooks', { subtitle: `What to do when an alert fires or an incident happens (last verified ${d.lastVerified}). Read-only: owner calls stay in scripts/ and the council’s own signing.` }),
    panel('Find a playbook', {}, filter),
    panel(
      `${d.playbooks.length} playbook${d.playbooks.length === 1 ? '' : 's'}`,
      {},
      table(
        ['Playbook', 'Severity', 'What it covers', 'Alert kinds'],
        d.playbooks.map((p) => tr(h('span', {}, link(`/security/playbooks/${encodeURIComponent(p.id)}`, p.title), h('span', { class: 'sub' }, p.kind === 'incident' ? 'Incident' : 'Alert', p.status === 'planned' ? [' ', badge('planned: not built yet', 'warning')] : '')), sev(p.severity), p.summary, h('span', {}, codeList(p.alertKinds)))),
        { empty: 'No playbook matches. Try fewer words.' },
      ),
    ),
  );
}

/** Codes as text, each in a `code` element, separated by ", " (one flat list of children for h()). */
const codeList = (codes) => codes.flatMap((k, i) => [i ? ', ' : '', h('code', {}, k)]);

async function playbookPage(main, id) {
  const { notes, playbook: p } = await api('GET', `/api/playbooks/${encodeURIComponent(id)}`);
  const list = (items) => (items.length ? h('ul', {}, items.map((x) => h('li', {}, richText(x)))) : h('p', { class: 'muted' }, 'None'));
  main.append(
    pageHead(p.title, { back: { href: '/security/playbooks', text: 'Playbooks' }, subtitle: p.summary, meta: [sev(p.severity), badge(p.kind === 'incident' ? 'Incident' : 'Alert'), p.status === 'planned' ? badge('planned: not built yet', 'warning') : '', p.alertKinds.length ? h('span', { class: 'alert-kinds' }, 'Alert kinds: ', codeList(p.alertKinds)) : ''] }),
    note('info', 'Before you start', h('ul', {}, notes.map((n) => h('li', {}, richText(n))))),
    h('div', { class: 'cols' }, panel('Signals', {}, list(p.signals)), panel('Impact', {}, list(p.impact))),
    panel('Steps', {}, h('ol', { class: 'steps' }, p.steps.map((s) => h('li', {}, h('p', {}, badge(s.who, 'who'), ' ', h('strong', {}, s.title)), h('p', {}, richText(s.detail)), s.commands.map(commandBlock))))),
    h('div', { class: 'cols' }, panel('Verify', {}, list(p.verify)), panel('Follow-ups', {}, list(p.followUps))),
    h('div', { class: 'cols' }, panel('References', {}, h('ul', {}, p.refs.map((r) => h('li', {}, external(r.href, r.ref))))), panel('Related playbooks', {}, p.related.length ? h('ul', {}, p.related.map((r) => h('li', {}, link(`/security/playbooks/${encodeURIComponent(r.id)}`, r.title)))) : h('p', { class: 'muted' }, 'None'))),
  );
}

/** The usage ledger's part of the security screen (C12): nonce checks, rejection and settlement alerts, partitions. */
function ledgerSecurity(main, l) {
  if (!l || l.error) {
    main.append(panel('Usage ledger', {}, note('warn', 'The usage ledger can’t be read', l && l.error ? l.error : 'In an environment without usage capture this is expected.')));
    return;
  }
  main.append(
    panel(
      'Usage ledger',
      { hint: 'Billing checks: every relayed transaction is settled and explained.' },
      l.relayerAccountSet ? '' : note('warn', 'Settlement isn’t running', 'RELAYER_ACCOUNT is not set: settlement and the nonce check do not run.'),
      l.partitionsLow ? note('warn', `Only ${l.partitionsAhead} future monthly partition(s) of usage events`, 'An event outside every partition is lost. Check the API’s and the admin’s partition jobs.') : '',
      stats(
        stat('Future monthly partitions', String(l.partitionsAhead)),
        stat('Waiting for settlement', `${l.settlementBacklog.pending} relayed event(s)${l.settlementBacklog.oldestAt ? `, oldest ${relative(l.settlementBacklog.oldestAt)}` : ''}`),
      ),
      h('h3', {}, 'Nonce check (latest per relayer key)'),
      h('p', { class: 'hint' }, 'Each relayer key’s newest on-chain transaction must be in the ledger. An unexplained one may mean a leaked relayer key.'),
      table(
        ['Relayer key', 'Checked', 'Nonce on chain', 'Result', { text: 'Ledger rows since last', num: true }, 'Alerted'],
        l.nonceChecks.map((n) => tr(mono(n.relayerPk), time(n.checkedAt), mono(n.chainNonce), n.explained ? badge('Explained', 'ok') : h('strong', { class: 'error' }, 'UNEXPLAINED'), String(n.ledgerRelayedSinceLast), n.alertedAt ? time(n.alertedAt) : n.explained ? '' : 'not yet')),
        { empty: 'No check has run yet.' },
      ),
      h('h3', {}, 'High rejection rates'),
      table(
        ['Organisation', 'Day', { text: 'Relayed', num: true }, { text: 'Rejected after relay', num: true }, 'Alerted'],
        l.rejectionAlerts.map((a) => tr(mono(a.orgId), a.day, String(a.relayed), `${a.rejected} (${((a.rejected * 100) / Math.max(1, a.relayed)).toFixed(1)}%)`, a.alertedAt ? time(a.alertedAt) : 'not yet')),
        { empty: 'None.' },
      ),
      h('h3', {}, 'Settlement refusals (not billed)'),
      h('p', { class: 'hint' }, 'A relayed event is billed only when its transaction is its own: no other event carries it, and it is signed by the event’s pool key at its nonce.'),
      table(
        ['Detected', 'Reason', 'Organisation', 'Request', 'Event time', 'Transaction', 'Details', 'Alerted'],
        l.settlementAlerts.map((a) => tr(time(a.detectedAt), a.reason, mono(a.orgId), mono(a.requestId), time(a.at), mono(a.nearTx), detailPairs(a.detail), a.alertedAt ? time(a.alertedAt) : 'not yet')),
        { empty: 'None.' },
      ),
    ),
  );
}

// ---- reports, statements, rates (C12) ----

async function reportsPage(main) {
  const params = new URLSearchParams(location.search);
  const first = `${thisMonth()}-01`;
  const options = await orgOptions();
  main.append(
    pageHead('Usage reports', { subtitle: 'Logins, derives and gas per app and day or month, for one organisation.' }),
    panel(
      'Choose',
      { hint: 'At most 400 days and 100 apps. Gas is settled gas at FINAL; unsettled events are never billed. Events received after the month’s statement are flagged as late.' },
      queryForm(
        '/reports',
        [
          { name: 'org', label: 'Organisation', type: 'select', options: [{ value: '', label: 'Choose an organisation' }, ...options] },
          { name: 'from', label: 'From', type: 'date', value: first, size: 'narrow' },
          { name: 'to', label: 'To', type: 'date', value: today(), size: 'narrow' },
          { name: 'by', label: 'Per', type: 'select', options: [{ value: 'day', label: 'Day' }, { value: 'month', label: 'Month' }], size: 'narrow' },
          { name: 'apps', label: 'Only these apps', placeholder: 'app ids, comma separated', optional: true },
        ],
        'Show report',
      ),
    ),
  );
  const org = params.get('org');
  if (!org) {
    main.append(emptyState('Choose an organisation', 'Its usage for the dates you pick is shown here.', 'search'));
    return;
  }
  const q = new URLSearchParams({ org, from: params.get('from') || first, to: params.get('to') || today(), by: params.get('by') || 'day' });
  if (params.get('apps')) q.set('apps', lines(params.get('apps')).join(','));
  const d = await api('GET', `/api/reports?${q}`);
  const x = (text) => ({ text, extra: true, num: true });
  const n = (text) => ({ text, num: true });
  const wrap = table(
    ['Period', 'App or scope', n('Logins'), n('Derives'), x('Owner actions'), x('Link actions'), x('Identity tokens'), x('Home logins'), n('Active users'), n('New users'), n('Tgas'), x('Rejected Tgas'), x('Error Tgas'), n('NEAR'), n('USD'), n('Login p50 ms'), n('Login p95 ms'), 'Failures', n('Unsettled'), n('After statement')],
    d.rows.map((r) => {
      const cells = [
        h('span', { class: 'nw' }, r.period),
        r.appId ? mono(r.appId) : h('span', {}, r.kind === 'home' ? `${BRAND.home} logins` : 'Owner actions', h('span', { class: 'sub' }, h('code', {}, r.scopeId))),
        String(r.logins),
        String(r.derives),
        String(r.ownerActions),
        String(r.linkActions ?? 0),
        String(r.identityTokens ?? 0),
        String(r.homeLogins ?? 0),
        String(r.activeUsers ?? ''),
        String(r.newUsers),
        r.tgas,
        r.relayedRejectedTgas,
        r.errorTgas,
        near(r.burntYocto),
        usd(r.usdMicros),
        r.p50.login === undefined ? '' : String(r.p50.login),
        r.p95.login === undefined ? '' : String(r.p95.login),
        detailPairs(r.failuresByCode),
        r.unsettled ? h('strong', {}, String(r.unsettled)) : '0',
        r.afterStatement ? h('strong', { class: 'warn' }, `${r.afterStatement} late`) : '0',
      ];
      // The same columns as the header's: extra (hidden until "Show every column") and numeric (right-aligned).
      const extra = new Set([4, 5, 6, 7, 11, 12]);
      const numeric = new Set([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 18, 19]);
      return h('tr', {}, cells.map((c, i) => h('td', { class: [extra.has(i) ? 'extra' : '', numeric.has(i) ? 'num' : ''].filter(Boolean).join(' ') || undefined }, c)));
    }),
    { class: 'compact', empty: 'No usage in this period.' },
  );
  const toggle = h('label', { class: 'jp-toggle' }, h('input', { type: 'checkbox', onchange: (ev) => wrap.classList.toggle('compact', !ev.target.checked) }), h('span', { class: 't', 'aria-hidden': 'true' }), 'Show every column');
  main.append(panel(`Usage of ${(options.find((o) => o.value === org) || { label: org }).label}`, { actions: [toggle] }, wrap));
}

/** The on-screen statement (D92): the same labels and values as its PDF. */
function statementBlock(st, view) {
  return panel(
    view.title,
    {},
    note('info', 'Statement hash (SHA-256 of the CSV)', h('p', {}, h('code', {}, st.csvSha256))),
    facts(view.header),
    table(['App or scope', ...view.tableColumns.map((c) => ({ text: c, num: true }))], view.table.map((r) => h('tr', {}, h('td', {}, r.label), r.cells.map((c) => h('td', { class: 'num' }, c))))),
    facts(view.summary.map(([k, v]) => [k, k.startsWith('Billed') ? h('strong', {}, v) : v])),
    view.notes.map((n) => h('p', { class: 'hint' }, n)),
    h('p', { class: 'hint' }, `Issued ${time(st.issuedAt)} by ${st.issuedBy}`, st.pdfSha256 ? ['. PDF SHA-256 ', h('code', {}, st.pdfSha256)] : ''),
  );
}

async function statementsPage(main) {
  const params = new URLSearchParams(location.search);
  const now = new Date();
  const prev = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)).toISOString().slice(0, 7);
  main.append(
    pageHead('Monthly statements', { subtitle: 'Issue, read and download an organisation’s frozen monthly statement, and export its ledger.' }),
    panel(
      'Choose',
      {},
      queryForm(
        '/statements',
        [
          { name: 'org', label: 'Organisation', type: 'select', options: [{ value: '', label: 'Choose an organisation' }, ...(await orgOptions())] },
          { name: 'month', label: 'Month', type: 'month', value: prev, size: 'narrow' },
        ],
        'Show',
        { primary: false },
      ),
    ),
  );
  const org = params.get('org');
  if (!org) {
    main.append(emptyState('Choose an organisation and a month', 'From the 3rd of each month, last month’s statement can be issued.', 'cal'));
    return;
  }
  const month = params.get('month') || prev;
  const base = `/api/statements/${enc(org)}/${enc(month)}`;
  const d = await api('GET', base);
  if (d.statement) {
    main.append(
      statementBlock(d.statement, d.view),
      h('p', { class: 'row' }, h('a', { href: `${base}.csv`, download: true, class: btn('secondary') }, 'Download CSV'), h('a', { href: `${base}.pdf`, download: true, class: btn('secondary') }, 'Download PDF')),
    );
  } else {
    const b = d.blockers;
    const early = Date.now() < d.issuableFrom;
    const ready = !early && !b.pending && !b.missingRateDays.length;
    main.append(
      panel(
        `${month}: not issued yet`,
        { hint: 'A statement is frozen once issued: no change and no second statement.' },
        table(
          ['Before issuing', 'State'],
          [
            tr('The month is over (from the 3rd of the next month)', early ? h('span', {}, badge('Not yet', 'warning'), h('span', { class: 'sub' }, `from ${time(d.issuableFrom)}`)) : badge('Done', 'ok')),
            tr('Every relayed event is settled', b.pending ? h('span', {}, badge('Waiting', 'warning'), h('span', { class: 'sub' }, `${b.pending} event(s) left; settlement runs every 15 minutes`)) : badge('Done', 'ok')),
            tr('Every day has a NEAR/USD rate', b.missingRateDays.length ? h('span', {}, badge('Missing', 'bad'), h('span', { class: 'sub' }, b.missingRateDays.join(', ')), link(`/rates?month=${enc(month)}`, 'Set them on the Rates screen')) : badge('Done', 'ok')),
          ],
        ),
        ready ? actionButton('Issue statement', () => api('POST', `${base}/issue`, {}), `Issue the ${month} statement for ${org}? It is frozen once issued: no change, no second statement.`, false, { primary: true, large: true, done: `The ${month} statement is issued.` }) : unavailable('Issue statement', 'Available once every item above is done.'),
      ),
    );
  }
  const exportOut = h('div', { role: 'status' });
  const exportBtn = h(
    'button',
    {
      type: 'button',
      class: btn('secondary'),
      onclick: async () => {
        exportBtn.disabled = true;
        exportOut.replaceChildren(loading('Exporting…'));
        try {
          const out = await api('POST', `/api/exports/${enc(org)}/${enc(month)}`, d.statement ? { asOf: d.statement.asOf } : {});
          exportOut.replaceChildren(
            note('ok', `${out.rows} rows as of ${time(out.asOf)}`, h('p', {}, `Final gas ${units(out.finalGas, 12)} Tgas, ${near(out.finalTokens)} NEAR. SHA-256 `, h('code', {}, out.sha256)), h('p', {}, h('a', { href: `/api/exports/${enc(org)}/${enc(month)}/${enc(out.file)}`, download: true }, 'Download the export'), h('span', { class: 'muted' }, ' (kept 30 days)'))),
          );
        } catch (err) {
          exportOut.replaceChildren(errorBox(err));
        }
        exportBtn.disabled = false;
      },
    },
    'Export ledger CSV',
  );
  main.append(panel('Ledger export', { hint: d.statement ? 'As of the statement’s time, so its final gas sums to the statement’s Tgas and NEAR.' : 'As of now.' }, exportBtn, exportOut));
  const list = await api('GET', `/api/statements?org=${enc(org)}`);
  main.append(
    panel(
      'Statements of this organisation',
      {},
      table(
        ['Month', 'As of', 'CSV SHA-256', 'Issued', 'By'],
        list.statements.map((s) => tr(link(`/statements?org=${enc(org)}&month=${enc(s.month)}`, s.month), time(s.asOf), mono(s.csvSha256), time(s.issuedAt), s.issuedBy)),
        { empty: 'No statement issued yet.' },
      ),
    ),
  );
}

async function ratesPage(main) {
  const params = new URLSearchParams(location.search);
  const month = params.get('month') || thisMonth();
  main.append(pageHead('NEAR/USD rates', { subtitle: 'Fetched daily from CoinGecko (the price at 00:00 UTC). A month with a statement is frozen. Testnet usage is valued at the mainnet price.' }), panel('Month', {}, queryForm('/rates', [{ name: 'month', label: 'Month', type: 'month', value: month, size: 'narrow' }], 'Show')));
  const d = await api('GET', `/api/rates?month=${enc(month)}`);
  main.append(
    panel(
      `Rates for ${month}`,
      {},
      d.missing.length ? note('warn', 'Days without a rate', `${d.missing.join(', ')}. A statement can’t be issued until each has one: set it below.`) : h('p', {}, badge('Complete', 'ok'), ' Every past day of the month has a rate.'),
      table(['Day', { text: 'USD per NEAR', num: true }, 'Source', 'Entered by', 'Set at'], d.rates.map((r) => h('tr', {}, h('td', {}, r.day), h('td', { class: 'num' }, usd(r.usdMicros)), h('td', {}, r.source === 'override' ? badge('Set by hand', 'warning') : r.source), h('td', {}, r.enteredBy || h('span', { class: 'muted' }, 'fetched')), h('td', {}, time(r.fetchedAt)))), { empty: 'No rate yet this month.' }),
    ),
    panel(
      'Set a rate by hand',
      { hint: 'Audited: the old and new rate, who and why are kept with it. Refused once the month has a statement.' },
      form(
        [
          { name: 'day', type: 'date', label: 'Day', required: true, size: 'narrow' },
          { name: 'usd', label: 'USD per NEAR', placeholder: '2.345678', required: true, pattern: '\\d+(\\.\\d{1,6})?', size: 'narrow', help: 'Up to 6 decimal places.' },
          { name: 'reason', label: 'Why', placeholder: 'CoinGecko returned a stale price for this day', required: true, minlength: 10, maxlength: 500, help: '10 to 500 characters, kept with the rate.' },
        ],
        'Set rate',
        (v) => api('PUT', `/api/rates/${enc(v.day)}`, { usd: v.usd.trim(), reason: v.reason.trim() }),
        { confirm: (v) => `Set ${v.day} to ${v.usd.trim()} USD per NEAR? It replaces the fetched rate for that day.`, done: (v) => `The rate for ${v.day} is set.` },
      ),
    ),
    panel('Rates set by hand', {}, table(['At', 'Day', { text: 'USD', num: true }, 'Was', 'By', 'Why'], d.overrides.map((o) => tr(time(o.at), o.day, usd(o.usdMicros), o.previousUsdMicros ? `${usd(o.previousUsdMicros)} (${o.previousSource})` : '(none)', o.enteredBy, o.reason)), { empty: 'No rate of this month was set by hand.' })),
  );
}

// The monthly retention job (C13, D90): its runs with the rows per table, a warning until a run succeeds, the next
// run, what waits for a person, the manual issuer step and the recent erasures.
const RETENTION_LABELS = {
  uidsStripped: 'uids removed (events past 24 months)',
  appUsersExpired: 'app_users last seen 24 months ago',
  partitionsDropped: 'monthly partitions dropped (past 7 years)',
  settlementsDeleted: 'settlements (past 7 years)',
  identityTokensDeleted: 'identity token days (past 7 years)',
  emailCountsDeleted: 'email count days (past 7 years)',
  settlementAlertsDeleted: 'settlement alerts (past 7 years)',
  settlementTriesDeleted: 'settlement tries (past 7 years)',
  nonceChecksDeleted: 'nonce checks (400 days)',
  rejectionAlertsDeleted: 'rejection alerts (400 days)',
  scopeWatchDeleted: 'watcher rows (400 days)',
  retentionRunsDeleted: 'retention runs (60 months)',
  erasuresDeleted: 'erasure records (60 months)',
  deletedAppsPurged: 'deleted apps purged',
  appUsersPurged: 'app_users of deleted apps',
  directoryScopes: 'scopes left without apps',
  directoryUsers: 'wallet directory users',
  directoryWallets: 'wallet directory wallets',
  directoryIdentities: 'wallet directory identities',
  emailConsentsPurged: 'email consents of deleted apps',
  nameSharesPurged: 'name shares of deleted apps',
  userAppsPurged: 'shared-wallet app sign-ins of deleted apps',
  userEventsExpired: 'key exports and mainnet demo signatures (24 months)',
  userEventsDeadScopes: 'key exports and mainnet demo signatures of scopes left without apps',
  usageDaysExpired: 'usage report copy (25 months)',
  usageDaysDeletedApps: 'usage report copy of deleted apps',
  activityDaysExpired: 'browser-counted approvals (25 months)',
  activityDaysDeletedApps: 'browser-counted approvals of deleted apps',
  appChangesDeleted: 'app_changes (60 months)',
  guardedChangesDeleted: 'guarded_changes (60 months)',
  auditLogDeleted: 'console audit_log (60 months)',
  ownerGrantsDeleted: 'owner grants (60 months)',
};

function retentionRows(rows) {
  const items = Object.entries(rows || {})
    .filter(([k, v]) => k !== 'due' && k !== 'calls' && typeof v === 'number' && v > 0)
    .map(([k, v]) => h('li', {}, `${RETENTION_LABELS[k] || k}: ${v}`));
  return items.length ? h('ul', {}, items) : h('span', { class: 'muted' }, 'nothing due');
}

const RETENTION_STATE = {
  due: 'due now (the next 15-minute run starts it)',
  continuing: 'continuing (the last run ran out of its calls)',
  done: 'done for this month',
  not_yet: 'not due yet',
  running: 'a run is in progress',
  retry_later: 'the last run failed; it is retried an hour after the failure',
};
const RUN_STATUS = { ok: ['Complete', 'ok'], partial: ['Partial: continued', 'warning'], failed: ['Failed', 'bad'], running: ['Running', 'info'] };

async function retentionPage(main) {
  const d = await api('GET', '/api/retention');
  main.append(pageHead('Retention', { subtitle: 'The monthly job that deletes what is past its keep period: raw usage 24 months (then the uid is removed and the rows kept), key exports and mainnet demo signatures 24 months, settlement records 7 years, audit logs 5 years, the admin’s own state 400 days. It runs from the 1st at 01:00 UTC until one run of the month completes.' }));
  if (d.warning) main.append(note('warn', 'Check the job', d.warning));
  main.append(
    panel(
      `This month (${d.month})`,
      {},
      facts([
        ['State', h('span', {}, d.state === 'done' ? badge('Done', 'ok') : d.state === 'retry_later' ? badge('Failed', 'bad') : badge(d.state === 'not_yet' ? 'Not due' : 'In progress', d.state === 'not_yet' ? '' : 'warning'), ' ', RETENTION_STATE[d.state] || d.state)],
        ['Due at', time(d.dueAt)],
        ['Next run', `${time(d.nextRunAt)} (${relative(d.nextRunAt)})`],
      ]),
    ),
    panel(
      'Waiting for a person',
      {},
      d.due && (d.due.statements || d.due.rates || d.due.rateOverrides)
        ? note('warn', 'Past 7 years: review and delete by hand', `${d.due.statements} statement(s)${d.due.oldestStatement ? ` (oldest ${d.due.oldestStatement})` : ''}, ${d.due.rates} rate(s), ${d.due.rateOverrides} rate override(s). Statements, rates and their files are deleted by hand after review (docs/operations.md "Retention").`)
        : emptyState('Nothing waits for review', 'No statement or rate is past 7 years.', 'ok'),
      h('h3', {}, 'Every month, after the job'),
      h('p', { class: 'hint' }, 'This job doesn’t clean the email issuer’s user directory (rows of apps deleted 30 days ago) or its staff audit (60 months): this console only reads the issuer. Run this after each month’s run (docs/operations.md "Retention"):'),
      commandBlock('admin <env> retention:issuer --remote'),
    ),
    panel(
      'Runs',
      {},
      table(
        ['Run', 'Month', 'Started', 'Finished', 'Result', { text: 'Calls', num: true }, 'Rows deleted', 'Error'],
        d.runs.map((r) => tr(`#${r.id}`, r.month, time(r.startedAt), time(r.finishedAt), badge(...(RUN_STATUS[r.status] || [r.status, ''])), String((r.rows && r.rows.calls) || 0), retentionRows(r.rows), r.error ? h('code', {}, r.error) : '')),
        { empty: 'The job hasn’t run yet.' },
      ),
    ),
    panel(
      'Erasures',
      { hint: 'Each `uid-erase` run: who ran it, under which ticket, in which scope, and how many rows each store lost. Never whom.' },
      table(['At', 'Ticket', 'Operator', 'Scope', 'Rows'], d.erasures.map((e) => tr(time(e.at), mono(e.ticket), e.operator, mono(e.scopeId), detailPairs(e.rows))), { empty: 'No erasure yet.' }),
    ),
  );
}

// ---- email login (build plan batch 9, D446, D448) ----

const STATS_DAYS = [7, 14, 31];

/** A row whose cells from `numFrom` on are numbers (right-aligned, as the column's header). */
const numTr = (numFrom, ...cells) => h('tr', {}, cells.map((c, i) => h('td', i >= numFrom ? { class: 'num' } : {}, c)));

/** The window of the email pages (`?days=`): the design system's segmented control; the page reads the query. */
function daysLinks(base, days) {
  return h(
    'div',
    { class: 'jp-seg', role: 'group', 'aria-label': 'Window' },
    STATS_DAYS.map((d) => h('button', { type: 'button', 'aria-pressed': d === days ? 'true' : 'false', onclick: () => (d === days ? undefined : (history.pushState(null, '', `${base}?days=${d}`), render())) }, `Last ${d} days`)),
  );
}

const statsDays = () => {
  const n = Number(new URLSearchParams(location.search).get('days'));
  return STATS_DAYS.includes(n) ? n : 14;
};

/** Numbers of one day and app, by metric, from the issuer's counters. */
function pivotMetrics(metrics) {
  const rows = new Map();
  for (const m of metrics) {
    const key = `${m.day}\n${m.appId ?? ''}`;
    if (!rows.has(key)) rows.set(key, { day: m.day, appId: m.appId, sent: 0, bounced: 0, complained: 0, refused: 0, alerts: 0 });
    const r = rows.get(key);
    if (m.metric === 'sent' || m.metric === 'bounced' || m.metric === 'complained') r[m.metric] += m.count;
    else if (m.metric.startsWith('refused:')) r.refused += m.count;
    else if (m.metric.startsWith('alert:')) r.alerts += m.count;
  }
  return [...rows.values()].sort((a, b) => (a.day === b.day ? String(a.appId).localeCompare(String(b.appId)) : a.day < b.day ? 1 : -1));
}

const appCell = (d, appId) => (appId === null || appId === undefined ? h('span', { class: 'muted' }, 'No app') : h('span', { title: appId }, d.appNames[appId] || mono(appId)));
const ratePct = (a, b) => (b > 0 ? `${((a / b) * 100).toFixed(1)}%` : '—');

const ALERT_EVENTS = {
  send_budget_exhausted: 'Send budget used up',
  email_budget: 'Send budget 50% or 80%',
  email_owner_pool: 'Owner pool 50% or 80%',
  email_domain_cap: 'Recipient domain cap',
  mailbox_guess_limit: 'Codes being guessed',
  // D951: a staff member read over 2 000 user records in a UTC day; the issuer emails security itself.
  directory_daily: 'A staff member read over 2 000 user records today',
};
/** Whole metrics with words of their own: the failure staff must act on is said plainly, not as a code. */
const ALERT_METRICS = {
  'alert:directory_daily:not_sent': 'NOT SENT: the email about a staff member reading over 2 000 user records today kept failing for a day. Security wasn’t told: see docs/operations.md, directory_alert_not_sent',
  // After PR 183's review: shown within about half an hour of the first failed try (at once when the sender can't
  // work at all), and taken off once it is sent.
  'alert:directory_daily:retrying': 'NOT SENT YET, STILL TRYING: the email about a staff member reading over 2 000 user records today keeps failing. Security hasn’t been told yet: see docs/operations.md, directory_alert_stuck',
};
const alertLabel = (metric) => {
  if (ALERT_METRICS[metric]) return ALERT_METRICS[metric];
  const [, event, ...code] = metric.split(':');
  return `${ALERT_EVENTS[event] ?? event}${code.length ? ` (${code.join(':')})` : ''}`;
};

async function emailIssuerPage(main) {
  const days = statsDays();
  const d = await api('GET', `/api/email/issuer?days=${days}`);
  main.append(pageHead('Email issuer', { subtitle: 'Tokens, mail and refusals from Journear’s email issuer, per app and UTC day. Counts only: no address or sub is ever shown here.' }));
  main.append(daysLinks('/email/issuer', d.days));
  if (d.stats.unavailable) main.append(note('warn', 'Counters unavailable', d.stats.unavailable));
  else {
    if (d.stats.truncated) main.append(note('warn', 'The list was cut', 'More rows than one page can read: narrow the window.'));
    const days_ = pivotMetrics(d.stats.metrics);
    const alerts = d.stats.metrics.filter((m) => m.metric.startsWith('alert:'));
    const sum = (rows, k) => rows.reduce((a, r) => a + (Number(r[k]) || 0), 0);
    const sent = sum(days_, 'sent');
    main.append(
      // The window at a glance: totals of the tables below.
      stats(
        stat('Tokens issued', sum(d.stats.issuance, 'count')),
        stat('Mail sent', sent),
        stat('Bounce rate', ratePct(sum(days_, 'bounced'), sent)),
        stat('Complaint rate', ratePct(sum(days_, 'complained'), sent)),
        stat('Refusals', sum(days_, 'refused')),
        stat('Alerts', sum(alerts, 'count')),
      ),
      panel(
        'Alerts',
        { hint: 'Each kind emails the security alias at most once a UTC day. These count every occurrence.' },
        table(
          ['Day (UTC)', 'What', 'App', { text: 'Count', num: true }],
          alerts.map((m) => numTr(3, mono(m.day), alertLabel(m.metric), appCell(d, m.appId), String(m.count))),
          { empty: 'No alerts in this window.' },
        ),
      ),
      panel(
        'Tokens issued',
        { hint: 'Per day, app and purpose: session logins, link flows and client proofs.' },
        table(['Day (UTC)', 'App', 'Purpose', { text: 'Tokens', num: true }], d.stats.issuance.map((r) => numTr(3, mono(r.day), appCell(d, r.appId), r.purpose, String(r.count))), { empty: 'No tokens issued in this window.' }),
      ),
      panel(
        'Mail per app and day',
        { hint: 'Accepted by the mail provider, and bounces and spam complaints it reports back. Rates over the same row’s sent mail.' },
        table(
          ['Day (UTC)', 'App', { text: 'Sent', num: true }, { text: 'Bounced', num: true }, { text: 'Complaints', num: true }, { text: 'Bounce', num: true }, { text: 'Complaint', num: true }],
          days_.filter((r) => r.sent || r.bounced || r.complained).map((r) => numTr(2, mono(r.day), appCell(d, r.appId), String(r.sent), String(r.bounced), String(r.complained), ratePct(r.bounced, r.sent), ratePct(r.complained, r.sent))),
          { empty: 'No mail in this window.' },
        ),
      ),
      panel(
        'Refusals by limit',
        { hint: 'start and verify refusals, by the limit that refused (ip:start:10m, mailbox:…, app:start:1d). Each counted up to 1,000 a day per app.' },
        table(
          ['Day (UTC)', 'App', 'Limit', { text: 'Refused', num: true }],
          d.stats.metrics.filter((m) => m.metric.startsWith('refused:')).map((m) => numTr(3, mono(m.day), appCell(d, m.appId), mono(m.metric.slice('refused:'.length)), String(m.count))),
          { empty: 'No refusals in this window.' },
        ),
      ),
    );
  }
  main.append(
    d.policy.unavailable
      ? panel('Signer policy', {}, note('warn', 'Not available', d.policy.unavailable))
      : panel(
          'Signer policy',
          { hint: 'The email issuer’s signers and keys on chain against the watchdog’s pins. The key id is the JWK thumbprint.' },
          facts([
            ['Signatures required', String(d.policy.required)],
            ['Signers', d.policy.signers.join(', ') || '—'],
            ['iss', d.policy.iss.length ? d.policy.iss.map((i) => mono(i)) : '—'],
            ['Against the pins', d.policy.pinsConfigured ? (d.policy.matchesPins ? badge('Matches', 'ok') : badge('Differs: check the watchdog', 'bad')) : badge('No pins configured', 'warning')],
          ]),
          table(['Key (thumbprint)', 'Signer', 'On chain', 'Pinned'], d.policy.keys.map((k) => tr(mono(k.kid), k.signer, k.onChain ? badge('Active', 'ok') : badge('Not on chain', 'warning'), k.pinned ? badge('Pinned', 'ok') : badge('Not pinned', 'bad'))), { empty: 'No keys.' }),
        ),
    panel('AWS KMS', {}, h('p', { class: 'hint' }, d.kms.signerKind === 'aws-kms' ? 'This env signs with AWS KMS.' : `This env signs with a Worker secret (${d.kms.signerKind}). ${d.kms.note}`)),
  );
}

async function emailLinksPage(main) {
  const days = statsDays();
  const d = await api('GET', `/api/email/links?days=${days}`);
  main.append(pageHead('Account links', { subtitle: 'Sign-in-method links per app and UTC day: proposed (pending), linked at once, activated, cancelled and unlinked, and how many of the links were automatic or explicit. Counts only.' }));
  main.append(daysLinks('/email/links', d.days));
  const jumped = d.jumps.filter((j) => j.jumped);
  const total = (k) => d.rows.reduce((a, r) => a + (Number(r[k]) || 0), 0);
  main.append(
    stats(
      stat('Links today', d.jumps.reduce((a, j) => a + (Number(j.today) || 0), 0)),
      stat('Apps that jumped', jumped.length),
      stat('Proposed', total('proposed')),
      stat('Linked at once', total('linked')),
      stat('Activated', total('activated')),
      stat('Unlinked', total('unlinked')),
    ),
  );
  if (jumped.length) main.append(note('warn', 'Link rate jump', ...jumped.flatMap((j) => [`${j.appName}: ${j.today} links today, ${j.median} on a usual day (the 7-day median). `])));
  main.append(
    panel(
      'Today',
      { hint: 'Apps with links today, against their 7-day median. Staff can’t create or cancel a link: both need the user’s own proof.' },
      table(['App', { text: 'Links today', num: true }, { text: '7-day median', num: true }, { text: 'Rate', num: true }], d.jumps.map((j) => numTr(1, j.appName, String(j.today), String(j.median), j.jumped ? badge('Jumped', 'bad') : badge('Normal', 'ok'))), { empty: 'No links today.' }),
    ),
    panel(
      `The last ${d.days} days`,
      {},
      table(
        ['Day (UTC)', 'App', 'Organisation', { text: 'Proposed', num: true }, { text: 'Linked at once', num: true }, { text: 'Activated', num: true }, { text: 'Cancelled', num: true }, { text: 'Unlinked', num: true }, { text: 'Automatic', num: true }, { text: 'Explicit', num: true }],
        d.rows.map((r) => numTr(3, mono(r.day), h('span', { title: r.appId }, r.appName), mono(r.orgId), String(r.proposed), String(r.linked), String(r.activated), String(r.cancelled), String(r.unlinked), String(r.auto), String(r.explicit))),
        { empty: 'No links in this window.' },
      ),
    ),
  );
}

// ---- users (C8b, D275): the issuer's directory, the wallet directory, the chain ----

// The search and the last support reference live in memory only: never in the URL, history or storage (no address,
// sub or code in a URL; the server's routes are POST). An opened user is too (D410): its page is the fixed path
// USER_OPEN_PATH, and the history entry holds only an opaque number into `opened` (this page's memory), so back and
// forward move between the users opened in this tab, and a reload or a copied link opens nobody.
/**
 * The Users screen's memory in this tab: the form, the answer shown, and the directory pages read so far for it
 * (`pages`, `page`: Previous and Next show a page already read without reading it again, so it doesn't count twice
 * against the staff member's read limit, D951). `result` null: nothing read yet, so opening the screen lists everyone
 * (D947).
 */
const usersState = { form: {}, result: null, kind: null, ticket: '', opened: new Map(), seq: 0, query: null, browsing: false, pages: [], page: 0 };
/** A directory page's rows (D947): the newest people a screen opening reads, and every search's page. */
const USERS_PAGE = 25;
const USER_OPEN_PATH = '/users/open';
/** Users kept for back and forward in this tab (the oldest forgotten past it). */
const OPENED_MAX = 50;
/** Labels shared with the partner console's Users screen (apps/console/web/src/pages/Users.tsx). */
const KIND = { google: 'Google', email: 'Email', apple: 'Apple' };
const kindLabel = (k) => KIND[k] || k;
const chainLabel = (c) => (c === 'stellar' ? 'Stellar' : c === 'evm' ? 'EVM' : c === 'near' ? 'NEAR' : c === 'solana' ? 'Solana' : c === 'sui' ? 'Sui' : c);
/** The help text of every support-reference field (the same rule for the console's and the issuer's audits). */
const TICKET_HELP = 'Your ticket or case number, e.g. ZD-4127: letters, digits and . _ # : - only. It is recorded in the audit with your name.';
/** What a support reference that breaks its rule is told (on leaving the field, and on submit). */
const TICKET_INVALID = 'Use letters, digits and . _ # : - only (at most 64), e.g. ZD-4127.';
/** Opens one identity's page from memory: the fixed path, the identity never in the URL or history state. */
function openUser(provider, sub) {
  usersState.seq += 1;
  usersState.opened.set(usersState.seq, { provider, sub });
  for (const k of usersState.opened.keys()) if (usersState.opened.size > OPENED_MAX) usersState.opened.delete(k);
  go(USER_OPEN_PATH, { user: usersState.seq });
}
/** A link to one identity's page: its href is the fixed path; a click opens it from memory (`openUser`). */
const userLink = (provider, sub, text) =>
  h(
    'a',
    {
      href: USER_OPEN_PATH,
      onclick: (ev) => {
        ev.preventDefault();
        openUser(provider, sub);
      },
    },
    text,
  );
/** A Support ID as the search box takes it (`HANA-XXXX-XXXX`, any case): it goes to the Support ID lookup (D399). */
const supportIdQuery = (q) => /^hana[\s-]?[0-9a-z]{4}-?[0-9a-z]{4}$/iu.test(q.trim());
/** A full address (console-core isFullAddress): an exact search, which names one identity and so needs the ticket (D410). */
const fullAddress = (q) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(q.trim());
/** What the search box names that the wallet directory answers (AdminRpc.findUsers) instead of the issuer's directory. */
function walletQuery(q) {
  const s = q.trim();
  // A NEAR implicit account id (D755): 64 hex characters, any case (the API lowercases it).
  return /^G[A-Z2-7]{55}$/u.test(s) || /^0x[0-9a-fA-F]{40}$/u.test(s) || /^[0-9a-fA-F]{64}$/u.test(s) || /^u1_[A-Za-z0-9_-]{22}$/u.test(s) || /^hu_[0-9a-z]{26}$/iu.test(s) || supportIdQuery(s);
}

const unverifiedBadge = () => badge('UNVERIFIED claim', 'warning');

/**
 * A Passport Home name (D714) as text: the first name, then the last; a one-part name says which part it is. Staff see it
 * whatever the user shared. `null`: the identity set none; `undefined`: not read (the answer says why, or an older API).
 */
function nameView(n) {
  if (n === undefined) return h('span', { class: 'muted' }, 'unknown');
  if (n === null) return h('span', { class: 'muted' }, 'not set');
  const given = typeof n.givenName === 'string' && n.givenName !== '' ? n.givenName : null;
  const family = typeof n.familyName === 'string' && n.familyName !== '' ? n.familyName : null;
  if (given === null && family === null) return h('span', { class: 'muted' }, 'not set');
  const hint = family === null ? 'first name only' : given === null ? 'last name only' : '';
  return h('span', {}, [given, family].filter((p) => p !== null).join(' '), hint ? h('span', { class: 'sub' }, hint) : '');
}
/** The note a page shows when its names couldn't be read (`namesError` / `nameError`); the rest of it stands. */
const namesUnavailable = (code, plural) => note('warn', plural ? 'Names unavailable' : 'Name unavailable', `The Passport Home ${plural ? 'names' : 'name'} couldn’t be read (${code}); everything else here is complete. ${plural ? 'Search' : 'Open the person'} again to retry.`);

function directoryRows(users, warning, namesError) {
  const claims = users.filter((u) => u.unverifiedClaim).length;
  return [
    claims ? note('warn', '', `${warning} (${claims} row${claims === 1 ? '' : 's'} below, listed last).`) : '',
    namesError ? namesUnavailable(namesError, true) : '',
    table(
      ['Email', 'Name', 'Account', 'Verified', 'Google-hosted', { text: 'Apps', num: true }, 'Last seen', ''],
      users.map((u) =>
        tr(
          u.unverifiedClaim ? h('span', {}, u.email, ' ', unverifiedBadge()) : u.email,
          nameView(u.name),
          kindLabel(u.provider),
          u.emailVerified ? 'yes' : h('strong', { class: 'warn' }, 'no'),
          u.hosted === null ? '' : u.hosted ? 'yes' : 'no',
          String(u.appCount),
          when(u.lastSeenMs),
          userLink(u.provider, u.sub, 'Open'),
        ),
      ),
      { empty: 'Nobody matches. Try fewer characters, or another account kind.' },
    ),
  ];
}

function walletUserBlock(u) {
  return h(
    'div',
    { class: 'match' },
    facts([
      ['User ID', mono(u.userId)],
      ['Support ID', mono(u.supportId)],
      // The account's name: its root's, else the first identity's that has one (each identity's is in the table below).
      ['Name', nameView(u.name)],
      ['Internal id', mono(u.internalId)],
      ['Scope', mono(u.scopeId)],
      ['Organisation', mono(u.orgId || '')],
      ['Created', time(u.createdAt)],
      ['Last seen', when(u.lastSeenAt)],
    ]),
    // The Support ID and its activity: the lookup by User ID, the ticket carried over (in memory); staff press "Look up".
    h('p', {}, h('button', { type: 'button', class: btn('secondary', { small: true }), onclick: () => openLookup(u.userId, usersState.ticket, false) }, 'Support ID lookup: activity, sessions, emails')),
    h('h3', {}, 'Sign-in identities'),
    table(
      ['Account', 'Sub', 'Name', 'Role', 'Status', 'Effective', 'Observed'],
      u.identities.map((i) => tr(kindLabel(i.provider), i.sub ? userLink(i.provider, i.sub, i.sub) : h('span', { class: 'muted' }, 'seen on chain only'), nameView(i.name), i.role, i.status, i.effectiveAt ? time(i.effectiveAt) : '', time(i.observedAt))),
    ),
    h('h3', {}, 'Wallets'),
    table(
      ['Chain', 'Address', { text: 'Key index', num: true }, 'First seen', 'Last used'],
      u.wallets.map((w) => tr(chainLabel(w.chain), h('span', {}, h('code', {}, w.address), w.sharedWith ? h('span', { class: 'sub' }, badge(`also listed by ${w.sharedWith} other user(s): not proof of ownership`, 'warning long')) : ''), String(w.keyIndex), time(w.firstSeenAt), time(w.lastUsedAt))),
      { empty: 'No wallet yet.' },
    ),
    // D755: NEAR is recorded only from a session of an SDK of 0.4.0 or later; say so rather than leave a gap.
    u.wallets.length && !u.wallets.some((w) => w.chain === 'near') ? h('p', { class: 'hint' }, 'No NEAR account yet: it is recorded at the user’s next sign-in through an app on SDK 0.4.0 or later.') : '',
    ...userEventsBlock(u),
  );
}

async function usersPage(main) {
  const f = usersState.form;
  const results = h('div', { 'aria-live': 'polite' });
  const showResults = () => {
    const r = usersState.result;
    if (!r) return results.replaceChildren();
    if (usersState.kind === 'wallet') {
      results.replaceChildren(panel('Wallet directory', {}, r.users.length ? h('div', {}, r.users.map(walletUserBlock)) : emptyState('Nobody has this id or wallet', 'A Support ID resolves only for users who logged in since the wallet directory’s deploy.')));
      return undefined;
    }
    const page = usersState.page;
    const title = usersState.browsing ? 'Everyone, most recently seen first' : `Directory: ${r.users.length}${r.next ? '+' : ''} ${r.users.length === 1 ? 'person' : 'people'}`;
    results.replaceChildren(
      panel(
        page > 0 ? `${title} (page ${page + 1})` : title,
        {},
        ...directoryRows(r.users, r.unverifiedWarning, r.namesError),
        pager([page > 0 ? { text: 'Previous page', first: true, onclick: () => showPage(page - 1) } : null, r.next ? { text: 'Next page', onclick: () => (usersState.pages[page + 1] ? showPage(page + 1) : listDirectory(null, r.next)) } : null]),
      ),
    );
    return undefined;
  };
  /** A directory page already read, from memory. */
  const showPage = (i) => {
    usersState.page = i;
    usersState.result = usersState.pages[i];
    showResults();
  };
  /**
   * One directory page: `cursor` null starts a list (its filters kept for its next pages), else the page after the one
   * shown. Each page read is kept, so Previous and Next show it again without reading it again.
   */
  const listDirectory = async (filters, cursor) => {
    results.replaceChildren(loading(cursor ? 'Loading the next page…' : 'Searching…'));
    try {
      const query = cursor ? usersState.query : { limit: USERS_PAGE, ...filters };
      const r = await api('POST', '/api/users/search', cursor ? { ...query, cursor } : query);
      usersState.kind = 'directory';
      if (cursor) usersState.page += 1;
      else {
        usersState.page = 0;
        usersState.query = query;
        usersState.browsing = Object.keys(query).length === 1;
      }
      usersState.pages = [...usersState.pages.slice(0, usersState.page), r];
      usersState.result = r;
      showResults();
    } catch (err) {
      results.replaceChildren(errorBox(err));
    }
  };
  const runSearch = async () => {
    const q = (f.q || '').trim();
    // A Support ID goes to the lookup (activity, shares, emails; D399), run at once when a support reference is given.
    // The wallet directory alone stays a click away there ("Wallet directory only", `/api/users/find`).
    if (q && supportIdQuery(q)) {
      openLookup(q, (f.ticket || '').trim(), true);
      return;
    }
    const ticket = (f.ticket || '').trim();
    // The reference typed here is the one an opened user or the lookup is offered next (memory only).
    if (ticket) usersState.ticket = ticket;
    // A search that names one user (an id, a wallet, a sub or a full address) needs the support reference (D410).
    if (!ticket && ((q && (walletQuery(q) || fullAddress(q))) || (f.sub || '').trim())) {
      results.replaceChildren(note('warn', 'Add a support reference', 'A support reference is required to search by User ID, internal id, wallet, sub or a full address: it is recorded in the audit. Browsing (a part of an address, the account kind, an app, unverified claims) needs none.'));
      el.elements.ticket.focus();
      return;
    }
    if (q && walletQuery(q)) {
      results.replaceChildren(loading('Searching…'));
      try {
        usersState.kind = 'wallet';
        usersState.result = await api('POST', '/api/users/find', { query: q, ticket });
        showResults();
      } catch (err) {
        results.replaceChildren(errorBox(err));
      }
      return;
    }
    const filters = {};
    if (q) filters.q = q;
    for (const k of ['provider', 'appId', 'sub', 'ticket']) if (f[k] && f[k].trim()) filters[k] = f[k].trim();
    if (f.unverifiedOnly) filters.unverifiedOnly = true;
    await listDirectory(filters, null);
  };
  const filtersOpen = !!(f.provider || f.appId || f.sub || f.unverifiedOnly);
  const el = h(
    'form',
    {
      class: 'form',
      role: 'search',
      novalidate: true,
      onsubmit: async (ev) => {
        ev.preventDefault();
        if (!checkForm(el)) return;
        for (const k of ['q', 'provider', 'appId', 'sub', 'ticket']) f[k] = el.elements[k].value;
        f.unverifiedOnly = el.elements.unverifiedOnly.checked;
        await runSearch();
      },
    },
    field({ name: 'q', type: 'search', label: 'Email, User ID, Support ID or wallet', optionalText: 'empty lists everyone', value: f.q || '', placeholder: 'farah@ or HANA-2750-G5HM', help: 'Part of an email (3+ characters) browses. A full email, User ID (u1_…), internal id (hu_…) or wallet (G…, 0x… or a 64-hex NEAR account) finds one person. A Support ID opens the Support ID lookup. Searching by part of an email, or by a filter alone, is a broad search: only a few are allowed every few minutes, and each Next page counts as one more. A full email isn’t limited this way.' }),
    field({ name: 'ticket', label: 'Support reference', optionalText: 'needed to find one person', value: f.ticket || '', placeholder: 'ZD-4127', help: TICKET_HELP }),
    h(
      'details',
      { class: 'more', open: filtersOpen },
      h('summary', {}, 'More filters'),
      h(
        'div',
        { class: 'form' },
        field({ name: 'provider', type: 'select', label: 'Account kind', optional: false, value: f.provider || '', options: ['', 'email', 'google'].map((p) => ({ value: p, label: p ? kindLabel(p) : 'Any account' })), size: 'narrow' }),
        field({ name: 'appId', label: 'App id', value: f.appId || '', placeholder: 'app_…' }),
        field({ name: 'sub', label: 'Sub (exact)', value: f.sub || '', help: 'Needs a support reference.' }),
        field({ name: 'unverifiedOnly', type: 'checkbox', label: 'Unverified Google claims only', value: !!f.unverifiedOnly }),
      ),
    ),
    h('div', { class: 'form-actions' }, h('button', { type: 'submit', class: btn('primary') }, icon('search'), 'Search')),
  );
  main.append(
    pageHead('Users', { subtitle: 'Everyone the user directory has seen sign in, most recently seen first. Find a person by email, id or wallet, then open them to see their apps, wallets and on-chain accounts. Journear staff only: partners never see addresses.' }),
    panel('Search', { hint: 'Every search and every opened user is audited by the email issuer under your Access identity. There is no export: bulk reads stay with `admin <env> user:list --json`.' }, el),
    results,
  );
  // Nothing read yet in this tab: the newest people, as an empty search (D947). Coming back shows what was read.
  if (usersState.result === null) await listDirectory({}, null);
  else showResults();
}

function standingBlock(s) {
  if (!s.ok) return h('div', { class: 'match' }, h('h3', {}, 'Scope ', mono(s.scopeId)), note('warn', '', s.reason === 'not_read' ? 'Not read: this page reads a limited number of scopes per opening.' : 'The chain didn’t answer: try opening the user again.'));
  const rows = [
    ['Status', s.status === 'pending' ? `pending: takes effect ${time(s.effectiveAtMs)}` : s.status],
    ['Path', h('code', {}, s.path)],
    ['Opened (has a wallet)', s.opened ? 'yes' : 'no'],
    ['Identity key', h('code', {}, s.identityKey)],
    ['Read at block', s.blockHeight === null ? 'unknown' : String(s.blockHeight)],
  ];
  if (s.root) rows.splice(2, 0, ['Account root', userLink(s.root.provider, s.root.sub, `${kindLabel(s.root.provider)} ${s.root.sub}`)]);
  const parts = [h('h3', {}, 'Scope ', mono(s.scopeId)), facts(rows)];
  if (s.account) {
    parts.push(
      h('p', {}, 'Account root: ', userLink(s.account.root.provider, s.account.root.sub, `${kindLabel(s.account.root.provider)} ${s.account.root.sub}`), ` (epoch ${s.account.epoch})`),
      table(['Member', 'Sub', 'Key', 'Active', 'Effective'], s.account.members.map((m) => tr(kindLabel(m.provider), m.sub ? userLink(m.provider, m.sub, m.sub) : h('span', { class: 'muted' }, 'unknown to the wallet directory'), h('code', {}, m.key), m.active ? 'yes' : 'no', m.effectiveAtMs ? time(m.effectiveAtMs) : ''))),
    );
  } else if (s.accountUnread) parts.push(note('warn', '', `In an account; its members: ${s.accountUnread === 'not_read' ? 'not read (this page’s call budget)' : 'chain unavailable'}`));
  return h('div', { class: 'match' }, parts);
}

function userDetail(main, d) {
  const u = d.user;
  if (d.warning) main.append(note('warn', '', d.warning));
  if (d.nameError) main.append(namesUnavailable(d.nameError, false));
  // The identity's Passport Home name (D714) is the API's, not the directory's: shown with or without a directory row.
  const name = d.nameError ? undefined : d.name;
  main.append(
    panel(
      'Directory',
      {},
      !u
        ? [emptyState('No directory row', 'The issuer hasn’t seen this identity log in since the directory’s deploy, its app is on no issuer env, or a best-effort write was lost.'), name ? facts([['Name', nameView(name)]]) : '']
        : [
            facts([
              ['Email', u.unverifiedClaim ? h('span', {}, u.email, ' ', unverifiedBadge()) : u.email],
              ['Name', nameView(name)],
              ['Account', kindLabel(u.provider)],
              ['Sub', h('code', {}, u.sub)],
              ['Verified', u.provider === 'email' ? 'yes (a sign-in code)' : u.emailVerified ? 'yes (Google)' : h('strong', { class: 'warn' }, 'NO: Google hasn’t verified this address; the account only claims it')],
              ['Google-hosted', u.hosted === null ? '' : u.hosted ? 'yes' : 'no'],
              ['First seen', time(u.firstSeenMs)],
              ['Last seen', when(u.lastSeenMs)],
            ]),
            h('p', { class: 'hint' }, 'Seen times are when the issuer saw the identity log in; writes are best effort, so a lost one leaves a gap.'),
          ],
    ),
    panel(
      'Apps',
      {},
      d.appNamesError ? note('warn', '', `App names unavailable: ${d.appNamesError}`) : '',
      table(['App', 'Organisation', 'Environment', 'Scope', 'First seen', 'Last seen'], d.apps.map((a) => tr(a.name ? named(`${a.name}${a.deletedAt ? ' (deleted)' : ''}`, a.appId) : named(h('span', { class: 'muted' }, 'unknown'), a.appId), mono(a.orgId || ''), a.environment ? envBadge(a.environment) : '', mono(a.scopeId), time(a.firstSeenMs), time(a.lastSeenMs))), { empty: 'No app has seen this identity.' }),
      d.appsTruncated ? h('p', { class: 'hint' }, 'Only the 200 most recent apps are listed.') : '',
    ),
  );
  const wallets = panel('Wallets and ids', {});
  if (d.walletUsers === null) wallets.append(note('error', 'Wallet directory unavailable', d.walletError || 'error'));
  else if (d.walletUsers.length === 0) wallets.append(emptyState('No wallet-directory user yet', 'A user appears at their next login.', 'wallet'));
  else wallets.append(...d.walletUsers.map(walletUserBlock));
  main.append(wallets, panel('On chain, per scope (read live)', {}, d.chain.length ? h('div', {}, d.chain.map(standingBlock)) : emptyState('No scope to read', '')));
}

async function userPage(main) {
  const st = history.state;
  const who = st && typeof st.user === 'number' ? usersState.opened.get(st.user) : undefined;
  if (!who) {
    // A reload, a copied link or a user forgotten past OPENED_MAX: the identity was never in the URL, so open it again.
    main.append(pageHead('No user open', { back: { href: '/users', text: 'Users' }, subtitle: 'An opened user lives in this tab’s memory only, never in the URL, so a reload or a copied link opens nobody. Search Users and open them again.' }), h('p', {}, link('/users', 'Search Users')));
    return;
  }
  const { provider, sub } = who;
  main.append(pageHead([`${kindLabel(provider)} `, h('code', {}, sub)], { back: { href: '/users', text: 'Users' }, subtitle: 'Nothing about this person is read until you give a support reference.' }));
  const out = h('div', { 'aria-live': 'polite' });
  const el = h(
    'form',
    {
      class: 'form',
      novalidate: true,
      onsubmit: async (ev) => {
        ev.preventDefault();
        if (!checkForm(el)) return;
        const ticket = el.elements.ticket.value.trim();
        usersState.ticket = ticket;
        out.replaceChildren(loading('Reading…'));
        try {
          const d = await api('POST', '/api/users/get', { provider, sub, ticket });
          out.replaceChildren();
          userDetail(out, d);
        } catch (err) {
          out.replaceChildren(errorBox(err));
        }
      },
    },
    fieldBox(h('input', { name: 'ticket', required: true, maxlength: 64, pattern: '[A-Za-z0-9._#:\\-]{1,64}', value: usersState.ticket, id: 'user-ticket', placeholder: 'ZD-4127', autocomplete: 'off' }), { label: 'Support reference', help: `Required to open a person. ${TICKET_HELP}`, invalid: TICKET_INVALID }),
    h('div', { class: 'form-actions' }, h('button', { type: 'submit', class: btn('primary') }, 'Open')),
  );
  main.append(panel('Open this person', {}, el), out);
}

function directoryAuditBlock(main, params, dir) {
  main.append(h('div', { class: 'panel-head' }, h('h2', {}, 'User directory reads and issuer staff actions')));
  if (dir === null || dir === undefined) {
    main.append(emptyState('No email issuer in this environment', ''));
    return;
  }
  if (dir.error) {
    main.append(sourceError('The issuer’s audit', { code: dir.error }));
    return;
  }
  main.append(table(['When', 'Staff', 'Action', 'Ticket', 'Scope', 'Subject', 'Details'], dir.rows.map((r) => tr(h('span', {}, time(r.atMs), h('span', { class: 'sub' }, `#${r.id}`)), r.staff, DIR_ACTION[r.action] || r.action, mono(r.ticket || ''), mono(r.scopeId || ''), r.subject || '', r.detail === null ? '' : detailPairs(r.detail))), { empty: 'No read matches.' }));
  if (dir.next) {
    const next = new URLSearchParams(params);
    next.set('dirBefore', String(dir.next));
    main.append(pager([{ href: `/audit?${next}`, text: 'Older issuer rows' }]));
  }
}

// ---- Support ID lookup (C15; D394–D396, D399) ----

// The query, the ticket, the request IDs and the last answer live in memory only: never in the URL, history state or
// storage (POST /api/support/lookup; no code, id or address in a URL). Reached from the nav, from the Users search (a
// Support ID) and from a wallet-directory user's block (by User ID). Nothing is read until staff press "Look up" (or
// search Users for a Support ID with a support reference): every lookup is audited first in the console's audit
// (`support.lookup`), and each address it shows is read from the issuer's directory, audited there (`support_lookup`).
const supportState = { form: { query: '', ticket: '', requestIds: '', days: '30' }, result: null, askedIds: 0, wallet: null, run: false };
/** The support reference's rule (console-core SUPPORT_TICKET_RE), the same for the console's and the issuer's audits. */
const SUPPORT_TICKET_PATTERN = '[A-Za-z0-9._#:\\-]{1,64}';

/** Opens the lookup screen for `query` (the ticket carried over when known); runs it when `run` and there is a ticket. */
function openLookup(query, ticket, run) {
  supportState.form = { query: query || '', ticket: ticket || '', requestIds: '', days: '30' };
  supportState.result = null;
  supportState.wallet = null;
  supportState.run = !!(run && ticket);
  focusHeading = true;
  go('/support');
}

/** Why an identity's address isn't shown (apps/admin/src/support.ts SupportEmailMissing). */
const EMAIL_MISSING = {
  not_found: 'not in the directory (no login seen since its deploy, or an app on no issuer env)',
  not_read: 'not read (this lookup’s limit of identities)',
  no_directory: 'no directory for this account kind',
  directory_unavailable: 'directory unavailable',
  directory_refused: 'the directory refused your staff identity (config drift: see the log)',
  rate_limited: 'not read: too many user records read in a few minutes (the note above says when to try again)',
  failed: 'the directory read failed',
};
const emailKey = (provider, sub) => `${provider}\n${sub}`;

/** The identity's address cell: `key` its directoryKey (null without a sub), `e` the email join's row for it. */
function emailCell(key, e) {
  if (!key) return h('span', { class: 'muted' }, 'no sub: seen on chain only');
  if (!e) return h('span', { class: 'muted' }, 'not read');
  if (!e.found) return h('span', { class: 'muted' }, EMAIL_MISSING[e.reason] || e.reason);
  return e.unverifiedClaim ? h('span', {}, e.email, ' ', unverifiedBadge()) : e.email;
}

const outcomeBadge = (o) => (o === 'ok' ? badge('ok', 'info') : o === 'rejected' ? badge('rejected', 'warning') : badge(o, 'critical'));

/**
 * D925: which of the person's codes the lookup matched, in words: the scope's (every app of before, and every app on a
 * scope not marked as shared), or one app's own (an app made after its scope was marked). Null for an internal id.
 */
function matchedByText(by, appLabel) {
  if (!by) return null;
  if (by.of === 'app') return h('span', {}, 'This app’s own code: ', appLabel(by.appId));
  return 'The scope’s code (the person’s one ID for every app made before the scope was marked)';
}

function supportMatchBlock(m, k, n, activity, ledger, emails, days) {
  const u = m.user;
  const appName = new Map(m.apps.map((a) => [a.appId, a.name]));
  const appLabel = (id) => (id ? named(appName.get(id) || 'unknown app', id) : '');
  const by = matchedByText(m.matchedBy, appLabel);
  const userApps = m.userApps || [];
  const parts = [
    facts([
      ...(by ? [['Matched', by]] : []),
      // D925 after PR 153's review: the network owners' look-ups of this person are the audit rows with this target. Not a
      // link: nothing that names a person goes into a URL (D410); staff type it into the Audit log's filter.
      ...(m.linkAuditRef ? [['Audit reference', h('span', {}, mono(m.linkAuditRef), h('span', { class: 'sub' }, 'The network owners’ look-ups of this person: filter the Audit log by it.'))]] : []),
      ['User ID', mono(u.userId)],
      ['Support ID', mono(u.supportId)],
      // The account's name: its root's, else the first identity's that has one (each identity's is in the table below).
      ['Name', nameView(u.name)],
      ['Internal id', mono(u.internalId)],
      ['Scope', mono(u.scopeId)],
      ['Organisation', mono(u.orgId || '')],
      ['Created', time(u.createdAt)],
      ['Last seen', when(u.lastSeenAt)],
    ]),
    h('h3', {}, 'Sign-in identities'),
    table(
      ['Account', 'Email (the issuer’s directory)', 'Sub', 'Name', 'Role', 'Status', 'Effective', 'Observed'],
      u.identities.map((i) =>
        tr(
          kindLabel(i.provider),
          emailCell(i.directoryKey, i.directoryKey ? emails.get(emailKey(i.directoryKey.provider, i.directoryKey.sub)) : undefined),
          i.sub ? userLink(i.provider, i.sub, i.sub) : h('span', { class: 'muted' }, 'seen on chain only'),
          nameView(i.name),
          i.role,
          i.status,
          i.effectiveAt ? time(i.effectiveAt) : '',
          time(i.observedAt),
        ),
      ),
    ),
    h('h3', {}, 'Wallets'),
    table(
      ['Chain', 'Address', { text: 'Key index', num: true }, 'First seen', 'Last used'],
      u.wallets.map((w) => tr(chainLabel(w.chain), h('span', {}, h('code', {}, w.address), w.sharedWith ? h('span', { class: 'sub' }, badge(`also listed by ${w.sharedWith} other user(s): not proof of ownership`, 'warning long')) : ''), String(w.keyIndex), time(w.firstSeenAt), time(w.lastUsedAt))),
      { empty: 'No wallet yet.' },
    ),
    // D755: NEAR is recorded only from a session of an SDK of 0.4.0 or later; say so rather than leave a gap.
    u.wallets.length && !u.wallets.some((w) => w.chain === 'near') ? h('p', { class: 'hint' }, 'No NEAR account yet: it is recorded at the user’s next sign-in through an app on SDK 0.4.0 or later.') : '',
    ...userEventsBlock(u),
    // D925: on a scope marked as shared, the apps the person signed in on, each with the User ID and Support ID it gives them.
    ...(userApps.length
      ? [
          h('h3', {}, 'This person on each app'),
          h('p', { class: 'hint' }, 'The User ID and Support ID each app of this shared scope gives the person. Never give one partner another partner’s ID for the same person.'),
          table(['App', 'User ID', 'Support ID', 'First sign-in', 'Last sign-in'], userApps.map((a) => tr(appLabel(a.appId), mono(a.userId), mono(a.supportId), time(a.firstSeenAt), time(a.lastSeenAt)))),
        ]
      : []),
    h('h3', {}, 'Apps of the scope'),
    table(['App', 'Organisation', 'Environment', 'Persistence', 'Deleted'], m.apps.map((a) => tr(named(a.name, a.appId), mono(a.orgId), a.environment ? envBadge(a.environment) : 'unknown', a.persistence, a.deletedAt ? time(a.deletedAt) : ''))),
    h('h3', {}, 'Vault shares that haven’t expired'),
    h('p', { class: 'hint' }, 'A share keeps the wallet across reloads (persistence "session"). Live: not revoked, and before its idle and absolute limits.'),
    table(['App', { text: 'Key index', num: true }, 'Created', 'Idle until', 'Expires', 'Revoked', 'Live'], m.shares.map((x) => tr(appLabel(x.appId), String(x.keyIndex), time(x.createdAt), time(x.idleUntil), time(x.absExpiresAt), x.revokedAt ? time(x.revokedAt) : '', x.live ? badge('live', 'info') : 'no')), { empty: 'No live share.' }),
    h('h3', {}, `App changes (last ${days} days, at most 50)`),
    changesTable(m.changes),
    h('h3', {}, `Ledger events (ok logins, sessions and derives; last ${days} days, at most 400)`),
  ];
  if (!ledger.available || activity === null) parts.push(note('warn', '', `Not shown: ${ledger.available ? 'ledger unavailable' : ledger.reason}`));
  else {
    parts.push(
      table(
        ['At', 'Request ID', 'App', 'Endpoint', { text: 'Status', num: true }, { text: 'Latency ms', num: true }, 'Relayed', 'NEAR tx'],
        activity.map((a) => tr(time(a.at), h('code', {}, a.requestId), appLabel(a.appId), a.endpoint, String(a.status), String(a.latencyMs), a.relayed ? 'yes' : 'no', a.nearTx ? h('code', {}, a.nearTx) : '')),
        { empty: 'No ledger event in this window.' },
      ),
      h('p', { class: 'hint' }, 'Failures carry no user id in the ledger, by design: look them up by the request IDs the partner gives.'),
    );
  }
  return panel(n > 1 ? [`Match ${k + 1} of ${n}: `, h('code', {}, u.supportId), ' ', h('code', {}, u.userId)] : ['User ', h('code', {}, u.supportId), ' ', h('code', {}, u.userId)], {}, parts);
}

function supportResult(out, v, askedIds) {
  const emails = new Map((v.emails || []).map((e) => [emailKey(e.provider, e.sub), e]));
  const by = v.query.kind === 'supportId' ? 'Support ID' : v.query.kind === 'userId' ? 'User ID' : 'internal id';
  out.append(h('p', { class: 'hint' }, `Looked up by ${by}, since ${time(v.since)} (${v.days} days). Recorded in the audit under your Access identity.`));
  if (!v.ledger.available) out.append(note('warn', '', `Ledger unavailable: ${v.ledger.reason}. Ledger events and request-ID events are not shown; the directory part below is complete.`));
  if (v.emailsNote) out.append(note('warn', '', v.emailsNote));
  if (v.unverifiedWarning) out.append(note('warn', '', v.unverifiedWarning));
  if (v.truncated) out.append(note('warn', '', `Truncated: more users share this Support ID than are listed; only the ${v.matches.length} most recently seen are shown. Ask the partner for the User ID.`));
  if (v.matches.length === 0) out.append(emptyState('No user has this id', 'A Support ID resolves only for users who logged in since the wallet directory’s deploy, and an erased user is gone. Check the code with the partner.'));
  else if (v.matches.length > 1 || v.truncated) {
    out.append(
      panel(
        'Matches',
        {},
        note('info', '', `${v.matches.length}${v.truncated ? '+' : ''} users share this Support ID (40 bits collide rarely). Tell them apart by the app and the time the partner names.`),
        table(
          ['#', 'User ID', 'Scope', 'Organisation', 'Matched', 'Apps', 'Last seen'],
          v.matches.map((m, k) =>
            tr(
              String(k + 1),
              h('code', {}, m.user.userId),
              mono(m.user.scopeId),
              mono(m.user.orgId || ''),
              // D925: whose code it is (the scope's, or one app's own).
              m.matchedBy && m.matchedBy.of === 'app' ? (m.apps.find((a) => a.appId === m.matchedBy.appId) || { name: m.matchedBy.appId }).name : 'the scope',
              m.apps.map((a) => a.name).join(', '),
              time(m.user.lastSeenAt),
            ),
          ),
        ),
      ),
    );
  }
  v.matches.forEach((m, k) => out.append(supportMatchBlock(m, k, v.matches.length, v.activity[k], v.ledger, emails, v.days)));
  if (!askedIds) return;
  const reqs = panel('Request IDs', { hint: 'The events of the request IDs the partner gave, with their errors.' });
  out.append(reqs);
  if (v.requests === null) {
    reqs.append(note('warn', '', `Not shown: ${v.ledger.available ? 'ledger unavailable' : v.ledger.reason}`));
    return;
  }
  reqs.append(
    table(
      ['At', 'Request ID', 'Outcome', 'Code', { text: 'Status', num: true }, 'Endpoint', 'Organisation', 'App', 'Scope', { text: 'Latency ms', num: true }, 'Relayed', 'NEAR tx', 'This user'],
      v.requests.map((r) =>
        tr(
          time(r.at),
          h('code', {}, r.requestId),
          outcomeBadge(r.outcome),
          r.code ? h('code', {}, r.code) : '',
          String(r.status),
          r.endpoint,
          mono(r.orgId),
          mono(r.appId || ''),
          mono(r.scopeId),
          String(r.latencyMs),
          r.relayed ? 'yes' : 'no',
          r.nearTx ? h('code', {}, r.nearTx) : '',
          r.byMatch ? 'yes' : h('span', { class: 'muted' }, 'no user id on the event'),
        ),
      ),
      { empty: 'None of these request IDs has a ledger event.' },
    ),
  );
  if (v.requestsNotFound.length) reqs.append(note('warn', '', h('p', {}, 'No ledger event for: ', v.requestsNotFound.flatMap((id, k) => [k ? ', ' : '', h('code', {}, id)]), ' (an unknown id, a rejection before the gate recorded it, or usage capture off then).')));
}

async function supportPage(main) {
  const f = supportState.form;
  const out = h('div', { 'aria-live': 'polite' });
  const show = () => {
    out.replaceChildren();
    if (supportState.wallet) out.append(panel('Wallet directory only', {}, supportState.wallet.users.length ? h('div', {}, supportState.wallet.users.map(walletUserBlock)) : emptyState('No user has this id or wallet', '')));
    else if (supportState.result) supportResult(out, supportState.result, supportState.askedIds);
  };
  let el;
  const read = () => {
    for (const k of ['query', 'ticket', 'requestIds', 'days']) f[k] = el.elements[k].value;
  };
  const run = async () => {
    supportState.wallet = null;
    supportState.result = null;
    out.replaceChildren(loading('Looking up…'));
    try {
      const body = { query: f.query.trim(), ticket: f.ticket.trim() };
      const ids = lines(f.requestIds);
      if (ids.length) body.requestIds = ids;
      if (String(f.days).trim() && Number(f.days) !== 30) body.days = Number(f.days);
      supportState.askedIds = ids.length;
      supportState.result = await api('POST', '/api/support/lookup', body);
      show();
    } catch (err) {
      out.replaceChildren(errorBox(err));
    }
  };
  const walletOnly = async () => {
    read();
    supportState.result = null;
    out.replaceChildren(loading('Searching…'));
    try {
      supportState.wallet = await api('POST', '/api/users/find', { query: f.query.trim(), ticket: f.ticket.trim() });
      show();
    } catch (err) {
      out.replaceChildren(errorBox(err));
    }
  };
  const label = (text, input, help, opts = {}) => {
    input.setAttribute('id', `support-${input.getAttribute('name')}`);
    return fieldBox(input, { label: text, help, size: opts.size, optional: opts.optional, invalid: opts.invalid });
  };
  el = h(
    'form',
    {
      class: 'form',
      novalidate: true,
      onsubmit: async (ev) => {
        ev.preventDefault();
        if (!checkForm(el)) return;
        read();
        await run();
      },
    },
    label('Support ID, User ID or internal id', h('input', { name: 'query', required: true, maxlength: 64, placeholder: 'HANA-XXXX-XXXX, u1_… or hu_…', value: f.query, autocomplete: 'off' }), 'From the partner’s escalation or the user: the scope’s code or one app’s own (each app of a shared scope has its own). For a wallet address or a sub, search Users first.'),
    label('Support reference', h('input', { name: 'ticket', required: true, maxlength: 64, pattern: SUPPORT_TICKET_PATTERN, value: f.ticket, placeholder: 'ZD-4127', autocomplete: 'off' }), `${TICKET_HELP} The lookup is recorded before anything is read.`, { invalid: TICKET_INVALID }),
    label('Days back', h('input', { name: 'days', type: 'number', min: 1, max: 731, value: f.days }), '1 to 731.', { size: 'narrow' }),
    label('Request IDs from the escalation', h('textarea', { name: 'requestIds', placeholder: 'req_… one per line' }, f.requestIds), 'Up to 20, one per line. They come from the SDK’s errors and the demo’s diagnostics.', { size: 'wide', optional: true }),
    h('div', { class: 'form-actions' }, h('button', { type: 'submit', class: btn('primary') }, icon('search'), 'Look up'), h('button', { type: 'button', class: btn('secondary'), onclick: walletOnly }, 'Wallet directory only'), h('span', { class: 'hint' }, 'Wallet directory only: ids and wallets, no activity. The reference is still recorded.')),
  );
  main.append(
    pageHead('Support ID lookup', { subtitle: 'What happened to one user: their ids, sign-ins with the directory’s emails, wallets, live sessions, the scope’s app changes, their ledger events, and the events of the request IDs a partner escalates (errors included).' }),
    panel('Look up a user', { hint: 'Journear staff only. Every lookup is audited before anything is read; each email is read from the issuer’s directory under your Access identity and counts towards your read limit. There is no export: the operator’s path is the CLI’s `admin <env> support:lookup`.' }, el),
    out,
  );
  show();
  if (supportState.run) {
    supportState.run = false;
    await run();
  }
}

// ---- router ----

let me = null;

/** Moves to `path` (no data in it) and renders it; `state` is at most an opaque number (openUser), never data. */
function go(path, state = null) {
  history.pushState(state, '', path);
  render();
}

/** The tab "Sign in again" and "Renew" open: Access signed the staff member in to reach it; the work is in the other tab. */
async function signedInPage(main) {
  main.append(
    pageHead('You’re signed in', { subtitle: 'Go back to the tab you were working in and press Try again there: what you typed is still in that tab, and nothing was sent while you were signed out. You can close this tab.' }),
    h('p', {}, link('/orgs', 'Organisations')),
  );
}

/** Thousands grouped with a space, as the console writes them (2 000). */
const grouped = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/gu, ' ');

/**
 * Your account (D951): the signed-in staff member's own page, reached from "Signed in as" under the menu. It shows
 * their own user-directory reads only (GET /api/me/directory-reads: counts, never anyone else's, not counted itself):
 * the last 5 minutes' look-ups and records against the two limits that pause reads, and today against the daily
 * alert, which never does. An issuer from before the look-up limit sends no `calls`: only records are shown.
 */
async function accountPage(main) {
  main.append(pageHead('Your account', { subtitle: `Signed in as ${me.email}. Only you see the numbers on this page, and opening it doesn’t count as reading anything.` }));
  let r;
  try {
    r = await api('GET', '/api/me/directory-reads');
  } catch (err) {
    main.append(panel('User records you’ve read', {}, errorBox(err)));
    return;
  }
  const { recent, today } = r;
  const calls = r.calls || null;
  const wide = r.wide || null;
  const mins = Math.round(recent.windowMs / 60_000);
  // Paused by records or look-ups: every read waits, until the later of the two. Paused by broad searches only: those
  // wait, and a full email or an opened user still work (D951 option a).
  const pauses = [
    typeof recent.retryAt === 'number' ? { at: recent.retryAt, title: 'Reads are paused', text: `You’ve read ${grouped(recent.limit)} records in the last ${mins} minutes, the most allowed. They start again by themselves; nothing else is needed.` } : null,
    calls && typeof calls.retryAt === 'number' ? { at: calls.retryAt, title: 'Look-ups are paused', text: `You’ve made ${grouped(calls.limit)} look-ups in the last ${mins} minutes, the most allowed. They start again by themselves; nothing else is needed.` } : null,
  ].filter(Boolean);
  const widePause = wide && typeof wide.retryAt === 'number'
    ? { at: wide.retryAt, title: 'Broad searches are paused', text: `You’ve made ${grouped(wide.limit)} broad searches in the last ${mins} minutes, the most allowed. You can still search by a full email address (with a support reference) and open a user. Broad searches start again by themselves.` }
    : null;
  const allPaused = pauses.sort((a, b) => b.at - a.at)[0];
  // Every read paused, and broad searches paused for longer: both end times, so the later one isn't a surprise.
  const pause = allPaused && widePause && widePause.at > allPaused.at
    ? { ...allPaused, text: `${allPaused.text} Broad searches stay paused until ${clockAt(widePause.at)}.` }
    : allPaused || widePause;
  // "Near": the last fifth before a pause (240 of 300 records, 24 of 30 look-ups, 4 of 5 broad searches).
  const nearRecords = recent.count >= Math.ceil(recent.limit * 0.8);
  const nearCalls = !!calls && calls.count >= Math.ceil(calls.limit * 0.8);
  const nearWide = !!wide && wide.count >= Math.ceil(wide.limit * 0.8);
  const nearText = nearCalls && !nearRecords
    ? `At ${grouped(calls.limit)} look-ups in ${mins} minutes, reads pause for a few minutes and then start again by themselves.`
    : nearRecords
      ? `At ${grouped(recent.limit)} records${calls ? ` or ${grouped(calls.limit)} look-ups` : ''} in ${mins} minutes, reads pause for a few minutes and then start again by themselves.`
      : nearWide
        ? `At ${grouped(wide.limit)} broad searches in ${mins} minutes, broad searches pause for a few minutes; you can still search by a full email address (with a support reference).`
        : '';
  main.append(
    panel(
      'User records you’ve read',
      {
        hint: 'A look-up is each list, search or person you open on the Users screen or in the Support ID lookup, even one that finds nobody. A record counts each time you’re shown a person’s email: every row of a list, every person you open. Pages you go back to don’t count again.',
        actions: [h('button', { type: 'button', class: btn('secondary', { small: true }), onclick: () => render() }, 'Check again')],
      },
      pause ? note('warn', `${pause.title} until ${clockAt(pause.at)}`, pause.text) : nearText ? note('info', 'Close to the limit', nearText) : '',
      facts([
        ...(calls ? [[`Look-ups in the last ${mins} minutes`, h('span', {}, `${grouped(calls.count)} of ${grouped(calls.limit)}`, h('span', { class: 'sub' }, `Look-ups pause at ${grouped(calls.limit)} and start again by themselves within ${mins} minutes.`))]] : []),
        ...(wide ? [[`Broad searches in the last ${mins} minutes`, h('span', {}, `${grouped(wide.count)} of ${grouped(wide.limit)}`, h('span', { class: 'sub' }, 'A search by part of an email, or by a filter alone; each Next page counts as one more. A full email doesn’t count.'))]] : []),
        [`Records in the last ${mins} minutes`, h('span', {}, `${grouped(recent.count)} of ${grouped(recent.limit)}`, h('span', { class: 'sub' }, `Reads pause at ${grouped(recent.limit)} and start again by themselves within ${mins} minutes.`))],
        ['Records today', h('span', {}, grouped(today.count), h('span', { class: 'sub' }, `Since midnight UTC (${today.day}).`))],
        [
          'Daily alert',
          h('span', {}, `After ${grouped(today.alertAfter)} in a day`, h('span', { class: 'sub' }, `Past this, ${BRAND.company} security gets an email, once a day. Your reads keep working.`)),
        ],
      ]),
      today.alerted ? note('info', '', `${BRAND.company} security was emailed about today’s count.`) : '',
    ),
  );
}

async function notFoundPage(main) {
  main.append(pageHead('Page not found', { subtitle: 'This address isn’t a page of the admin console. Use the menu, or go to the organisations.' }), h('p', {}, link('/orgs', 'Organisations')));
}

/** Each render gets a number: an older render that finishes late doesn't replace a newer page. */
let renderSeq = 0;

async function render() {
  const seq = (renderSeq += 1);
  // The status page's "checked N s ago" ticker belongs to that page only.
  stopStatusTicker();
  renderNav();
  const root = document.getElementById('app');
  // The page is built off-screen in `main`, then swapped in whole (no half-drawn page, no flicker of an old one).
  const main = h('div', { class: 'view' });
  const shown = setTimeout(() => {
    if (seq === renderSeq && !root.contains(main)) root.replaceChildren(loading());
  }, 150);
  const path = location.pathname;
  session.dropOtherPages(path);
  try {
    if (!me) {
      me = await api('GET', '/api/me');
      noteExp(me);
      renderSession();
      renderWho();
      document.getElementById('env').textContent = me.env;
      document.title = `${BRAND.product} admin (${me.env})`;
    }
    let m;
    if (path === '/' || path === '/status') await statusPage(main);
    else if (path === '/orgs') await orgsPage(main);
    else if ((m = /^\/orgs\/([^/]+)\/apps\/([^/]+)$/u.exec(path))) await appPage(main, decodeURIComponent(m[1]), decodeURIComponent(m[2]));
    else if ((m = /^\/orgs\/([^/]+)$/u.exec(path))) await orgPage(main, decodeURIComponent(m[1]));
    else if (path === '/audit') await auditPage(main);
    else if (path === '/security') await securityPage(main);
    else if (path === '/security/monitoring') await monitoringPage(main);
    else if (path === '/security/upgrades') await upgradesPage(main);
    else if (path === '/security/playbooks') await playbooksPage(main);
    else if ((m = /^\/security\/playbooks\/([a-z0-9-]{1,64})$/u.exec(path))) await playbookPage(main, m[1]);
    else if ((m = /^\/gas-sponsorship\/([1-9][0-9]{0,15})$/u.exec(path))) await evmRelayPage(main, Number(m[1]));
    else if (path === '/labels') await labelsPage(main);
    else if (path === '/platform-queue') await platformQueuePage(main);
    else if ((m = /^\/labels\/(lc_[A-Za-z0-9]{1,64})$/u.exec(path))) await labelPage(main, m[1]);
    else if (path === '/reports') await reportsPage(main);
    else if (path === '/statements') await statementsPage(main);
    else if (path === '/rates') await ratesPage(main);
    else if (path === '/retention') await retentionPage(main);
    else if (path === '/email/issuer') await emailIssuerPage(main);
    else if (path === '/email/links') await emailLinksPage(main);
    else if (path === '/users') await usersPage(main);
    else if (path === '/support') await supportPage(main);
    else if (path === USER_OPEN_PATH) await userPage(main);
    else if (path === SIGNED_IN_PATH) await signedInPage(main);
    else if (path === ACCOUNT_PATH) await accountPage(main);
    else if (/^\/users\/(email|google)\//u.test(path)) {
      // The old detail path held the sub (before D410): this entry is rewritten to the search, and nothing is read.
      history.replaceState(null, '', '/users');
      renderNav();
      await usersPage(main);
    }
    else await notFoundPage(main);
  } catch (err) {
    main.append(errorBox(err));
  }
  clearTimeout(shown);
  if (seq !== renderSeq) return;
  const message = flash;
  flash = null;
  root.replaceChildren(main);
  if (message) {
    // What the action did, as a toast: its first sentence the title, the rest under it.
    const [first, ...rest] = String(message).split(/(?<=[.?!])\s+/u);
    toast('success', first, rest.join(' '));
  }
  if (focusHeading) {
    focusHeading = false;
    try {
      window.scrollTo(0, 0);
    } catch {
      // Not every browser (or test window) scrolls.
    }
    const heading = root.querySelector('h1');
    if (heading) heading.focus();
  }
}

render();
