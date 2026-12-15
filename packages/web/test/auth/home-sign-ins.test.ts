// @vitest-environment happy-dom
// Passport Home's "Ways to sign in" (home-sign-ins.ts, D874): the list read from the chain only when asked, kept for
// the sign-in, every state (one sign-in, several, waiting and started links, how each was added, a failed or slow
// read, an answer about someone else), the contract's own rules for who may cancel or remove whom (derived from
// contracts/hana-signer/src/tests/email.rs "Cancel and unlink"), the last sign-in's guard, and the words.
import { RECENT_LINK_MS, ViewShapeError, identityKeyHex, parseAccountView, parseIdentityView } from '@hana-id/core';
import { removalDateText } from '@hana-id/core/removal-text';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { jargonIn } from '@hana-id/brand/plain-words';
import { dom } from '../../src/auth/dom.ts';
import type { HomeScope } from '../../src/auth/home-api.ts';
import {
  HOME_SIGN_INS_TITLE,
  type HomeSignIns,
  type HomeSignInsKeepDeps,
  type HomeSignInsWho,
  SIGN_INS_READ_LIMIT_MS,
  SIGN_IN_MAX_MS,
  SIGN_IN_TEXT,
  removalDate,
  type SignInModel,
  type SignInRow,
  type SignInViewer,
  mayCancel,
  mayRemove,
  pointerFor,
  pointerSignsIn,
  pointerText,
  rowFacts,
  rowName,
  signInDate,
  signInModel,
  cancelTarget,
  isPlainHttpsOrigin,
  signInSummary,
  startHomeSignIns,
} from '../../src/auth/home-sign-ins.ts';
import type { NearReader } from '../../src/auth/near-rpc.ts';
import { ENV, FakeWindow, pageText, resetDom } from './helpers.ts';

const T0 = 1_800_000_000_000;
const DAY = 24 * 3_600_000;
const S = 'scope1';
const G = { provider: 'google', sub: '104857600000000000001' };
const G2 = { provider: 'google', sub: '104857600000000000002' };
const E = { provider: 'email', sub: `e1.${'A'.repeat(43)}` };
const E2 = { provider: 'email', sub: `e1.${'B'.repeat(43)}` };
/** A third kind (the contract takes any provider an issuer is set up for; Apple is on the roadmap, D124). */
const P = { provider: 'apple', sub: 'p1' };
const ADDRESS = 'pat@mail.example';
const key = (i: { provider: string; sub: string }): string => identityKeyHex(S, i.provider, i.sub);

interface Member {
  who: { provider: string; sub: string };
  effectiveAtMs: number;
  active: boolean;
  auto: boolean;
}
interface Chain {
  opened: Set<string>;
  /** `retirement`: as get_account sends it from layout v7 (absent: a contract before v7; null: no removal). */
  accounts: { root: { provider: string; sub: string }; members: Member[]; epoch: number; retirement?: unknown }[];
}

/** `get_identity` and `get_account` as links.rs answers them (views count a member past its time as active). */
function views(chain: Chain, scopeId: string, who: { provider: string; sub: string }): { identity: unknown; account: unknown } {
  const k = identityKeyHex(scopeId, who.provider, who.sub);
  const a = chain.accounts.find((x) => key(x.root) === k || x.members.some((m) => key(m.who) === k));
  const m = a?.members.find((x) => key(x.who) === k);
  const identity = m
    ? { key: k, status: m.active ? 'member' : 'pending', opened: chain.opened.has(k), root: a!.root, effective_at_ms: m.effectiveAtMs, account_epoch: a!.epoch }
    : { key: k, status: 'own', opened: chain.opened.has(k), root: null, effective_at_ms: null, account_epoch: a?.epoch ?? 0 };
  const account = a ? { root: a.root, members: a.members.map((x) => ({ key: key(x.who), provider: x.who.provider, effective_at_ms: x.effectiveAtMs, active: x.active, auto: x.auto })), epoch: a.epoch, unlinked: [], ...('retirement' in a ? { retirement: a.retirement } : {}) } : null;
  return { identity, account };
}

const homeScope = (scopeId = S): HomeScope => ({ scopeId, mine: true, coverage: 'shared', googleClientId: null, supportId: null, addresses: [], sharedScope: false, apps: [{ appId: 'app_sodax1', name: 'Sodax', status: 'active', environment: 'live', origins: [], logoUrl: null }], appsTotal: 1, appsOpen: 1 });

type Which = 'primary' | 'second';
interface Harness {
  section: HomeSignIns;
  chain: Chain;
  /** What the second provider sees, when it differs (a lying or stale one). */
  chain2: Chain | null;
  /** The env has no second provider. */
  noSecond: boolean;
  who: HomeSignInsWho | null;
  ended: boolean;
  now: number;
  calls: { which: Which; method: string; args: unknown }[];
  /** Replaces a provider's answer (a failing or slow provider). */
  view: ((method: string, args: Record<string, string>, which: Which) => Promise<unknown>) | null;
  /** Ends the read's time limit. */
  late: () => void;
  click(id: string): void;
  idle(): Promise<void>;
  mount(scopeId?: string): void;
}

function start(chain: Chain, who: HomeSignInsWho | null, o: { gesture?: boolean; keep?: HomeSignInsKeepDeps } = {}): Harness {
  const running = new Set<Promise<unknown>>();
  let lateResolve: (() => void)[] = [];
  const h = { chain, chain2: null, noSecond: false, who, ended: false, now: T0, calls: [], view: null } as unknown as Harness;
  const at =
    (which: Which) =>
    async (method: string, args: unknown): Promise<unknown> => {
      h.calls.push({ which, method, args });
      const a = args as Record<string, string>;
      if (h.view) return h.view(method, a, which);
      const v = views(which === 'second' && h.chain2 ? h.chain2 : h.chain, a.scope_id as string, { provider: a.provider as string, sub: a.sub as string });
      return method === 'get_identity' ? v.identity : v.account;
    };
  const near: NearReader = {
    getSession: () => Promise.reject(new Error('not used')),
    txOutcome: () => Promise.reject(new Error('not used')),
    // One provider's word (with its fallback) is never enough for this list (D874 as amended): only `independent`.
    view: () => Promise.reject(new Error('the list must be read on both providers alone')),
    independent: (signer) => {
      expect(signer).toBe(ENV.signer);
      return h.noSecond ? null : { primary: at('primary'), second: at('second') };
    },
  };
  h.section = startHomeSignIns({
    win: new FakeWindow('/home', ''),
    d: dom(document),
    near,
    signer: ENV.signer,
    isGesture: () => o.gesture !== false,
    session: () => h.who,
    ended: () => h.ended,
    track: (p) => {
      running.add(p);
      void p.finally(() => running.delete(p));
    },
    now: () => h.now,
    ...(o.keep ? { keep: o.keep } : {}),
    sleep: () =>
      new Promise<void>((r) => {
        lateResolve.push(r);
      }),
  });
  h.late = () => {
    for (const r of lateResolve) r();
    lateResolve = [];
  };
  h.click = (id) => {
    const el = document.getElementById(id);
    if (!el) throw new Error(`No #${id} on the page: ${pageText()}`);
    (el as HTMLElement).click();
  };
  // Time-bound, not a count of turns (as home-profile.test.ts, D924): on a loaded machine a few hundred turns of the
  // event loop can pass before a signed request's WebCrypto settles on the thread pool (D942: failed so under verify).
  h.idle = async () => {
    const until = Date.now() + 10_000;
    while (Date.now() < until) {
      await new Promise((r) => setImmediate(r));
      if (running.size === 0) return;
    }
    throw new Error('still running');
  };
  h.mount = (scopeId = S) => document.getElementById('app')!.replaceChildren(h.section.appView(homeScope(scopeId)));
  return h;
}

async function shown(h: Harness): Promise<void> {
  h.mount();
  h.click('home-sign-ins-show');
  await h.idle();
}

const rows = (): { kind: string; role: string; you: boolean; text: string }[] =>
  [...document.querySelectorAll('#home-sign-ins-list > li')].map((li) => ({ kind: li.getAttribute('data-kind') ?? '', role: li.getAttribute('data-role') ?? '', you: li.getAttribute('data-you') === 'true', text: li.textContent ?? '' }));
const buttons = (): string[] => [...document.querySelectorAll('#home-sign-ins button')].map((b) => b.textContent ?? '');

const emailOnly = (): Chain => ({ opened: new Set([key(E)]), accounts: [] });
/** A Google wallet with an email that joined it at a sign-in (active since `since`), or is waiting until `since`. */
const googleWithEmail = (since: number, active: boolean, auto = true): Chain => ({ opened: new Set([key(G)]), accounts: [{ root: G, members: [{ who: E, effectiveAtMs: since, active, auto }], epoch: 1 }] });
const asEmail: HomeSignInsWho = { provider: 'email', sub: E.sub, address: ADDRESS };
const asGoogle: HomeSignInsWho = { provider: 'google', sub: G.sub, address: null };

beforeEach(() => resetDom());
afterEach(() => vi.restoreAllMocks());

describe('reading', () => {
  it('reads nothing until the user asks, then get_identity and get_account of this sign-in in this app, side by side', async () => {
    const h = start(emailOnly(), asEmail);
    h.mount();
    await h.idle();
    expect(h.calls).toEqual([]);
    expect(h.section.state).toBe('closed');
    expect(buttons()).toEqual([SIGN_IN_TEXT.show]);
    h.click('home-sign-ins-show');
    expect(document.getElementById('home-sign-ins')?.textContent).toContain(SIGN_IN_TEXT.loading);
    await h.idle();
    const args = { scope_id: S, provider: 'email', sub: E.sub };
    expect(h.calls).toEqual([
      { which: 'primary', method: 'get_identity', args },
      { which: 'primary', method: 'get_account', args },
      { which: 'second', method: 'get_identity', args },
      { which: 'second', method: 'get_account', args },
    ]);
    expect(h.section.state).toBe('ready');
    expect(h.section.reads).toBe(1);
  });

  it('keeps the answer for this sign-in: back on the app later, no read; Show again reads once more; another account starts over', async () => {
    const h = start(emailOnly(), asEmail);
    await shown(h);
    h.section.leaveApp();
    h.mount('other');
    expect(h.section.state).toBe('closed');
    h.section.leaveApp();
    h.mount();
    expect(h.section.state).toBe('ready');
    expect(h.calls).toHaveLength(4);
    h.click('home-sign-ins-again');
    await h.idle();
    expect(h.calls).toHaveLength(8);
    h.section.reset();
    h.mount();
    expect(h.section.state).toBe('closed');
  });

  it('acts only on a real click', async () => {
    const h = start(emailOnly(), asEmail, { gesture: false });
    h.mount();
    h.click('home-sign-ins-show');
    await h.idle();
    expect(h.calls).toEqual([]);
  });

  it('reads nothing once the Home sign-in has ended, and says to sign in again', async () => {
    const h = start(emailOnly(), null);
    h.mount();
    h.click('home-sign-ins-show');
    await h.idle();
    expect(h.calls).toEqual([]);
    expect(h.section.errorCode).toBe('home_signed_out');
    expect(document.getElementById('home-sign-ins-problem')?.textContent).toContain('Sign in to Passport Home again');
  });

  it('a failing read says so plainly, with Try again, and nothing else; Try again reads again', async () => {
    const h = start(emailOnly(), asEmail);
    h.view = () => Promise.reject(new Error('NEAR RPC: get_identity failed'));
    await shown(h);
    expect(h.section.state).toBe('failed');
    expect(h.section.errorCode).toBe('sign_ins_unreadable');
    const problem = document.getElementById('home-sign-ins-problem');
    expect(problem?.getAttribute('role')).toBe('alert');
    expect(problem?.textContent).toContain(SIGN_IN_TEXT.failed);
    expect(problem?.textContent).toContain('Error code (for support): sign_ins_unreadable');
    expect(problem?.textContent).not.toMatch(/NEAR|RPC|get_identity/u);
    expect(rows()).toEqual([]);
    expect(buttons()).toEqual([SIGN_IN_TEXT.retry]);
    h.view = null;
    h.click('home-sign-ins-retry');
    await h.idle();
    expect(h.section.state).toBe('ready');
    expect(rows()).toHaveLength(1);
  });

  it('a read that takes longer than its limit reads as failed (and a late answer changes nothing)', async () => {
    const h = start(emailOnly(), asEmail);
    let answer: ((v: unknown) => void) | null = null;
    h.view = () => new Promise((r) => (answer = r));
    h.mount();
    h.click('home-sign-ins-show');
    await new Promise((r) => setImmediate(r));
    expect(h.section.state).toBe('loading');
    h.late();
    await h.idle();
    expect(h.section.state).toBe('failed');
    (answer as unknown as (v: unknown) => void)?.({});
    await h.idle();
    expect(h.section.state).toBe('failed');
    expect(SIGN_INS_READ_LIMIT_MS).toBe(20_000);
  });

  it('an answer about another identity, or an account without this sign-in in it, reads as failed, never as a list', async () => {
    for (const bad of [
      (m: string, a: Record<string, string>) => (m === 'get_identity' ? views(emailOnly(), S, E2).identity : null),
      (m: string) => (m === 'get_identity' ? views(googleWithEmail(T0, true), S, E).identity : views(googleWithEmail(T0, true), S, G2).account),
      // The identity says it waits; the account says it already opens the wallet.
      (m: string) => (m === 'get_identity' ? views(googleWithEmail(T0, false), S, E).identity : views(googleWithEmail(T0, true), S, E).account),
      // Own, but the account's root is someone else.
      (m: string) => (m === 'get_identity' ? views(emailOnly(), S, E).identity : views(googleWithEmail(T0, true), S, G).account),
      (m: string) => (m === 'get_identity' ? { key: 'nope' } : null),
    ]) {
      resetDom();
      const h = start(emailOnly(), asEmail);
      h.view = async (m, a) => bad(m, a);
      await shown(h);
      expect(h.section.errorCode).toBe('sign_ins_disputed');
      expect(rows()).toEqual([]);
      // Only the second provider's answer is wrong: still no list.
      h.view = async (m, a, w) => (w === 'second' ? bad(m, a) : views(emailOnly(), S, E)[m === 'get_identity' ? 'identity' : 'account']);
      h.click('home-sign-ins-retry');
      await h.idle();
      expect(h.section.state).toBe('failed');
      expect(h.section.errorCode).toBe('sign_ins_disputed');
      expect(rows()).toEqual([]);
    }
  });
});

describe('what it shows', () => {
  it('an email-only wallet: one sign-in, the address in full, signed in now, can’t be removed, nothing to press but Show again', async () => {
    const h = start(emailOnly(), asEmail);
    await shown(h);
    expect(rows()).toEqual([{ kind: 'email', role: 'first', you: true, text: expect.stringContaining(ADDRESS) as unknown as string }]);
    const text = rows()[0]!.text;
    expect(text).toContain(SIGN_IN_TEXT.youBadge);
    expect(text).toContain(SIGN_IN_TEXT.first);
    expect(buttons()).toEqual([SIGN_IN_TEXT.again]);
    expect(document.getElementById('home-sign-ins-shared')).toBeNull();
    expect(document.getElementById('home-sign-ins-read-only')?.textContent).toBe(`${SIGN_IN_TEXT.readOnly} `);
  });

  it('no wallet yet in this app: says so, lists nothing', async () => {
    const h = start({ opened: new Set(), accounts: [] }, asEmail);
    await shown(h);
    expect(document.getElementById('home-sign-ins-none')?.textContent).toBe(SIGN_IN_TEXT.noWallet);
    expect(rows()).toEqual([]);
  });

  it('several: the Google wallet’s own sign-in and an email added to it; the other is named by its kind only, with its date', async () => {
    const since = T0 - 2 * DAY;
    const h = start(googleWithEmail(since, true), asGoogle);
    await shown(h);
    expect(rows().map((r) => [r.kind, r.role, r.you])).toEqual([
      ['google', 'first', true],
      ['email', 'member', false],
    ]);
    expect(rows()[0]!.text).toContain(SIGN_IN_TEXT.yourGoogle);
    expect(rows()[1]!.text).toContain(SIGN_IN_TEXT.otherEmail);
    expect(rows()[1]!.text).toContain('Opens this wallet since');
    expect(rows()[1]!.text).toContain(SIGN_IN_TEXT.autoEmail);
    expect(document.getElementById('home-sign-ins-shared')?.textContent).toBe(SIGN_IN_TEXT.shared);
    expect(document.getElementById('home-sign-ins-read-only')?.textContent).toContain(SIGN_IN_TEXT.privacy);
    // Never a sub, a key or an address of another sign-in.
    const all = document.getElementById('home-sign-ins')?.textContent ?? '';
    for (const secret of [E.sub, G.sub, key(E), key(G)]) expect(all).not.toContain(secret);
  });

  it('a waiting link: the badge, when it starts, and where to cancel it (an amber box), to the wallet’s own sign-in', async () => {
    const h = start(googleWithEmail(T0 + DAY, false), asGoogle);
    await shown(h);
    const waiting = document.querySelector('#home-sign-ins-list > li[data-role="waiting"]');
    expect(waiting?.textContent).toContain(SIGN_IN_TEXT.waitingBadge);
    expect(waiting?.textContent).toContain('Starts opening this wallet on');
    expect(waiting?.querySelector('.home-sign-in-risk.jp-alert-warning')?.textContent).toContain(SIGN_IN_TEXT.cancelAtSignIn);
    expect(buttons()).toEqual([SIGN_IN_TEXT.again]);
    // D897: the section's line, once read, says how many open the wallet and how many wait.
    const line = document.getElementById('home-sign-ins-summary');
    expect(line?.textContent).toBe('1 sign-in opens this wallet. 1 more starts opening it soon. Check it below.');
    // The waiting part in the warning style of its card.
    expect(line?.querySelector('.home-set-attn .ic')).not.toBeNull();
    expect(line?.querySelector('.home-set-attn')?.textContent).toBe('1 more starts opening it soon. Check it below.');
    expect(line?.hasAttribute('data-read')).toBe(true);
  });

  it('the waiting email itself, signed in: its own address, and where it can cancel the link (D864)', async () => {
    const h = start(googleWithEmail(T0 + DAY, false), asEmail);
    await shown(h);
    expect(rows().map((r) => [r.kind, r.role, r.you])).toEqual([
      ['email', 'waiting', true],
      ['google', 'first', false],
    ]);
    expect(rows()[0]!.text).toContain(ADDRESS);
    expect(rows()[0]!.text).toContain(SIGN_IN_TEXT.cancelOwnEmail);
    expect(rows()[1]!.text).toContain(SIGN_IN_TEXT.otherGoogle);
  });

  it('an added email, signed in: where it can remove itself (D865), what happens then, and the money advice', async () => {
    const h = start(googleWithEmail(T0 - 30 * DAY, true), asEmail);
    await shown(h);
    const me = rows()[0]!;
    expect([me.kind, me.role, me.you]).toEqual(['email', 'member', true]);
    expect(me.text).toContain('Didn’t link it yourself, or want it gone? Sign in to this app with it, choose “Remove this link”, then “Yes, remove it”. After that, it no longer opens this wallet, and signing in with it opens a new, empty wallet.');
    expect(me.text).toContain(SIGN_IN_TEXT.removeOwnMoney);
    expect(me.text).toContain(SIGN_IN_TEXT.removeOwnNotAsked);
  });

  it('the automatic Gmail link: a Google account added automatically to an email wallet says how it usually happens', async () => {
    const chain: Chain = { opened: new Set([key(E)]), accounts: [{ root: E, members: [{ who: G, effectiveAtMs: T0 - DAY, active: true, auto: true }], epoch: 1 }] };
    const h = start(chain, asEmail);
    await shown(h);
    expect(rows()[1]!.text).toContain(SIGN_IN_TEXT.autoGoogle);
    // The email wallet's own sign-in may remove it: in the banner's 7 days, with no deadline named (D875).
    expect(rows()[1]!.text).toContain('Don’t recognise it? Sign in to this app the way you signed in here, and choose “Remove it”. If you’re not sure, remove it.');
    expect(rows()[1]!.text).not.toContain('before');
  });

  it('a link made by hand says so', () => {
    expect(rowFacts({ key: 'k', kind: 'email', role: 'member', you: false, sinceMs: T0, auto: false, keep: false })).toContain(SIGN_IN_TEXT.byHand);
  });

  it('D875: after the banner’s 7 days the wallet’s own sign-in is told where Remove still is (plain, no amber), and what to do if it isn’t offered', async () => {
    for (const age of [8 * DAY, 365 * DAY]) {
      resetDom();
      const h = start(googleWithEmail(T0 - age, true), asGoogle);
      await shown(h);
      const other = document.querySelector('#home-sign-ins-list > li[data-role="member"]')!;
      expect(other.querySelector('.home-sign-in-risk'), `${age}`).toBeNull();
      const how = [...other.querySelectorAll('.home-sign-in-how p')].map((p) => p.textContent);
      expect(how, `${age}`).toEqual([
        'Don’t recognise it? Sign in to this app the way you signed in here, and choose “Remove it”. If you’re not sure, remove it.',
        'Once you press “Done” in the sign-in window, that browser stops offering to remove it. Not offered? Try signing in in a private window.',
      ]);
      expect(other.textContent).not.toContain('Nothing can remove it');
      expect(other.textContent).not.toContain('before');
      // It sends the user to sign in, so the section says once to sign out of the app first.
      expect(document.getElementById('home-sign-ins-sign-out-first')?.textContent).toBe(SIGN_IN_TEXT.signOutFirst);
    }
  });

  it('D875: an older automatic same-address Google link doesn’t push its removal (D865’s softer words); a hand-made one does', async () => {
    const auto: Chain = { opened: new Set([key(E)]), accounts: [{ root: E, members: [{ who: G, effectiveAtMs: T0 - 30 * DAY, active: true, auto: true }], epoch: 1 }] };
    const h = start(auto, asEmail);
    await shown(h);
    const how = () => [...document.querySelectorAll('#home-sign-ins-list > li[data-role="member"] .home-sign-in-how p')].map((p) => p.textContent);
    expect(how()).toEqual([
      'Don’t recognise this Google account? Sign in to this app the way you signed in here, and choose “Remove it”.',
      'Once you press “Done” in the sign-in window, that browser stops offering to remove it. Not offered? Try signing in in a private window.',
    ]);
    expect(how().join(' ')).not.toContain('If you’re not sure, remove it.');
    resetDom();
    const byHand: Chain = { opened: new Set([key(E)]), accounts: [{ root: E, members: [{ who: G, effectiveAtMs: T0 - 30 * DAY, active: true, auto: false }], epoch: 1 }] };
    await shown(start(byHand, asEmail));
    expect(how()[0]).toBe(SIGN_IN_TEXT.removeAtSignIn);
    // An email added at a sign-in (always a code and "Link and continue": chosen, D865) keeps the firmer words.
    resetDom();
    await shown(start(googleWithEmail(T0 - 30 * DAY, true), asGoogle));
    expect(how()[0]).toBe(SIGN_IN_TEXT.removeAtSignIn);
  });

  it('the notice mail names this section as Home shows it (apps/email-issuer mail.ts)', () => {
    const mail = readFileSync(resolve(process.cwd(), '../../apps/email-issuer/src/mail.ts'), 'utf8');
    expect(mail).toContain(`“${HOME_SIGN_INS_TITLE}” in \${BRAND.home}`);
  });

  it('the signed-in address is text only, and masked once the sign-in ends', async () => {
    const odd = '<img src=x onerror="__pwned=1">@mail.example';
    const h = start(emailOnly(), { ...asEmail, address: odd });
    await shown(h);
    expect(document.querySelector('#home-sign-ins img')).toBeNull();
    expect(rows()[0]!.text).toContain(odd);
    h.ended = true;
    h.section.sessionEnded();
    expect(rows()[0]!.text).not.toContain(odd);
    expect(rows()[0]!.text).toContain('<•••@mail.example');
  });
});

// ---- the contract's rules ----

const viewer = (role: SignInViewer['role'], k = 'v', kind: SignInViewer['kind'] = 'google', o: Partial<SignInViewer> = {}): SignInViewer => ({ key: k, role, kind, rootPower: role === 'first', rootKind: 'google', rootRemoved: false, ...o });
const row = (role: SignInRow['role'], k: string, o: Partial<SignInRow> = {}): SignInRow => ({ key: k, kind: 'email', role, you: false, sinceMs: T0, auto: true, keep: false, ...o });

describe('who may cancel or remove whom (links.rs; tests/email.rs “Cancel and unlink”)', () => {
  it('cancel_link: the root and the waiting identity itself; an active member too; never an outsider or another waiting one; never once started', () => {
    // cancel_link_by_the_root_or_the_pending_identity
    expect(mayCancel(viewer('first', 'g'), row('waiting', 'e'))).toBe(true);
    expect(mayCancel(viewer('waiting', 'e'), row('waiting', 'e'))).toBe(true);
    // links.rs assert_active_in: any active identity of the account
    expect(mayCancel(viewer('member', 'p'), row('waiting', 'e'))).toBe(true);
    // cancel_link_refusals: another pending member can't cancel; once active it is an unlink, not a cancel
    expect(mayCancel(viewer('waiting', 'p'), row('waiting', 'e'))).toBe(false);
    expect(mayCancel(viewer('first', 'g'), row('member', 'e'))).toBe(false);
    expect(mayCancel(viewer('first', 'g'), row('first', 'g'))).toBe(false);
  });

  it('unlink_identity: the root and the member itself; never another member (even waiting), never the root, never a waiting one', () => {
    // unlink_by_the_root_or_the_member_and_never_automatic_again
    expect(mayRemove(viewer('first', 'g'), row('member', 'e'))).toBe(true);
    expect(mayRemove(viewer('member', 'e'), row('member', 'e'))).toBe(true);
    // unlink_refusals
    expect(mayRemove(viewer('waiting', 'p'), row('member', 'e'))).toBe(false);
    expect(mayRemove(viewer('member', 'p'), row('member', 'e'))).toBe(false);
    expect(mayRemove(viewer('first', 'g'), row('first', 'g'))).toBe(false);
    expect(mayRemove(viewer('first', 'g'), row('waiting', 'p'))).toBe(false);
  });

  it('a line never points to a change the contract would refuse, and the wallet’s own sign-in never gets one (the last way in stays)', () => {
    const roles: SignInRow['role'][] = ['first', 'member', 'waiting'];
    for (const vr of roles) {
      for (const rr of roles) {
        for (const same of [true, false]) {
          if (same && vr !== rr) continue;
          for (const kind of ['email', 'google'] as const) {
            for (const sinceMs of [T0 - 8 * DAY, T0 - DAY, T0 + DAY]) {
              const v = viewer(vr, 'v', kind);
              const r = row(rr, same ? 'v' : 'r', { kind, you: same, sinceMs });
              const p = pointerFor(v, r, T0);
              const acts = p !== null && p.kind !== 'not_yours';
              if (rr === 'first') expect(p).toBeNull();
              if (acts) expect(p!.kind.startsWith('cancel') ? mayCancel(v, r) : mayRemove(v, r)).toBe(true);
              if (rr === 'waiting' && mayCancel(v, r)) expect(p?.kind.startsWith('cancel')).toBe(true);
              if (rr === 'member' && mayRemove(v, r)) expect(['remove_own', 'remove_at_sign_in', 'remove_at_sign_in_once']).toContain(p?.kind);
            }
          }
        }
      }
    }
  });

  it('where each allowed change can be made today', () => {
    expect(pointerFor(viewer('waiting', 'e', 'email'), row('waiting', 'e', { kind: 'email', you: true }), T0)).toEqual({ kind: 'cancel_own_email' });
    expect(pointerFor(viewer('waiting', 'g', 'google'), row('waiting', 'g', { kind: 'google', you: true }), T0)).toEqual({ kind: 'cancel_own_none' });
    expect(pointerFor(viewer('first', 'g'), row('waiting', 'e'), T0)).toEqual({ kind: 'cancel_at_sign_in' });
    expect(pointerFor(viewer('member', 'e', 'email'), row('member', 'e', { you: true }), T0)).toEqual({ kind: 'remove_own' });
    expect(pointerFor(viewer('first', 'g'), row('member', 'e', { sinceMs: T0 - DAY }), T0)).toEqual({ kind: 'remove_at_sign_in' });
    // D875: past the 7 days (the sign-in window's own boundary, core relay.ts), still a place to remove it, at any age.
    expect(pointerFor(viewer('first', 'g'), row('member', 'e', { sinceMs: T0 - RECENT_LINK_MS + 1 }), T0)).toMatchObject({ kind: 'remove_at_sign_in' });
    for (const age of [RECENT_LINK_MS, 8 * DAY, 365 * DAY, T0]) expect(pointerFor(viewer('first', 'g'), row('member', 'e', { sinceMs: T0 - age }), T0), `${age}`).toEqual({ kind: 'remove_at_sign_in_once' });
    // Nobody else gains anything from the age: another added sign-in still can't remove it.
    expect(pointerFor(viewer('member', 'p'), row('member', 'e', { sinceMs: T0 - 365 * DAY }), T0)).toEqual({ kind: 'not_yours' });
    expect(pointerFor(viewer('member', 'p'), row('member', 'e'), T0)).toEqual({ kind: 'not_yours' });
    expect(pointerFor(viewer('waiting', 'p'), row('member', 'e'), T0)).toBeNull();
    expect(pointerFor(viewer('waiting', 'p'), row('waiting', 'e'), T0)).toBeNull();
  });

  it('the 7 days are the sign-in window’s own: Home reads the vault’s RECENT_LINK_MS (core relay.ts), not a copy', async () => {
    const vault = await import('../../src/vault/login.ts');
    expect(vault.RECENT_LINK_MS).toBe(RECENT_LINK_MS);
    expect(readFileSync(resolve(process.cwd(), 'src/auth/home-sign-ins.ts'), 'utf8')).not.toMatch(/7 \* 24 \* 3_600_000/u);
  });

  it('three kinds: an added sign-in viewing another added one is told only who can remove it', async () => {
    const chain: Chain = {
      opened: new Set([key(G)]),
      accounts: [
        {
          root: G,
          members: [
            { who: E, effectiveAtMs: T0 - DAY, active: true, auto: true },
            { who: P, effectiveAtMs: T0 - DAY, active: true, auto: false },
          ],
          epoch: 2,
        },
      ],
    };
    const h = start(chain, asEmail);
    await shown(h);
    expect(rows().map((r) => [r.kind, r.role, r.you])).toEqual([
      ['email', 'member', true],
      ['google', 'first', false],
      ['other', 'member', false],
    ]);
    expect(rows()[2]!.text).toContain(SIGN_IN_TEXT.otherKind);
    expect(rows()[2]!.text).toContain(SIGN_IN_TEXT.notYours);
  });
});

describe('both providers (D874 as amended, D263’s independent reads)', () => {
  it('both agree: the list', async () => {
    const h = start(googleWithEmail(T0 - DAY, true), asGoogle);
    h.chain2 = googleWithEmail(T0 - DAY, true);
    await shown(h);
    expect(rows()).toHaveLength(2);
  });

  it('they disagree (the second hides the added email): no list, a failed read that says it couldn’t be confirmed', async () => {
    const h = start(googleWithEmail(T0 - DAY, true), asGoogle);
    h.chain2 = { opened: new Set([key(G)]), accounts: [] };
    await shown(h);
    expect(h.section.state).toBe('failed');
    expect(h.section.errorCode).toBe('sign_ins_disputed');
    expect(rows()).toEqual([]);
    expect(document.getElementById('home-sign-ins-problem')?.textContent).toContain('couldn’t confirm the ways to sign in, so it shows none');
  });

  it('they disagree only on a date or how it was added: still no list', async () => {
    for (const other of [googleWithEmail(T0 - 2 * DAY, true), googleWithEmail(T0 - DAY, true, false), googleWithEmail(T0 - DAY, false)]) {
      resetDom();
      const h = start(googleWithEmail(T0 - DAY, true), asGoogle);
      h.chain2 = other;
      await shown(h);
      expect(h.section.errorCode).toBe('sign_ins_disputed');
    }
  });

  it('one provider down, or no second provider: no list (never one provider’s word)', async () => {
    for (const down of ['primary', 'second'] as const) {
      resetDom();
      const h = start(googleWithEmail(T0 - DAY, true), asGoogle);
      h.view = async (m, a, w) => {
        if (w === down) throw new Error('down');
        return views(h.chain, S, { provider: a.provider as string, sub: a.sub as string })[m === 'get_identity' ? 'identity' : 'account'];
      };
      await shown(h);
      expect(h.section.errorCode).toBe('sign_ins_unreadable');
      expect(rows()).toEqual([]);
    }
    resetDom();
    const h = start(emailOnly(), asEmail);
    h.noSecond = true;
    await shown(h);
    expect(h.section.errorCode).toBe('sign_ins_unreadable');
    expect(h.calls).toEqual([]);
  });

  it('a date the page can’t write (past the year 9999, up to the u64 views’ 8.64e15 and beyond) is a failed read, not kept: Try again reads afresh', async () => {
    for (const bad of [SIGN_IN_MAX_MS + 1, 8.64e15 + 1, Number.MAX_SAFE_INTEGER]) {
      resetDom();
      const h = start(googleWithEmail(bad, true), asGoogle);
      await shown(h);
      expect(h.section.state).toBe('failed');
      expect(h.section.errorCode).toBe('sign_ins_disputed');
      h.chain = googleWithEmail(T0 - DAY, true);
      h.click('home-sign-ins-retry');
      await h.idle();
      expect(h.section.state).toBe('ready');
      expect(rows()).toHaveLength(2);
    }
    expect(SIGN_IN_MAX_MS).toBe(Date.UTC(9999, 11, 31, 23, 59, 59, 999));
    expect(() => signInDate(8.64e15 + 1)).not.toThrow();
  });
});

describe('the contract’s own rules, copied from links.rs (not from the page’s encoding)', () => {
  // links.rs, verbatim lines this table is copied from. If any changes, this test fails: re-derive the table.
  // (Read from the package's directory: vitest runs here, and happy-dom's import.meta.url isn't a file URL.)
  const LINKS_RS = readFileSync(resolve(process.cwd(), '../../contracts/hana-signer/src/links.rs'), 'utf8');
  const LINES = [
    // cancel_link
    'if j != member {\n            self.assert_active_in(&scope_id, &j, &root, now);\n        }',
    'assert!(matches!(self.standing(&member, now), Standing::Pending { .. }), "No such member");',
    // assert_active_in: the root (Own and j == root), an active member of the same root; a pending one refused
    'Standing::Own => assert!(j == root, "Sign-in method is not in this account"),',
    'env::panic_str("Sign-in method link is pending");',
    // unlink_identity (layout v7: the root's power is `acting_root`'s, the root itself unless its removal is in force)
    'let holder = self.acting_root(&root, now);\n        if j != holder && j != member {',
    'env::panic_str("Only the root or the member itself can unlink");',
    'assert!(member != root, "Cannot unlink the root");',
    'assert!(matches!(self.standing(&member, now), Standing::Member { .. }), "No such member");',
  ];
  it('the lines the table is copied from are still in links.rs', () => {
    for (const l of LINES) expect(LINKS_RS, l).toContain(l);
  });

  // retire.rs (layout v7, D1013), verbatim: who holds the root's power, and the last sign-in that must stay.
  const RETIRE_RS = readFileSync(resolve(process.cwd(), '../../contracts/hana-signer/src/retire.rs'), 'utf8');
  const RETIRE_LINES = [
    // acting_root
    'if !self.removal_in_force(root, now) {\n            return *root;\n        }',
    '.and_then(|a| a.members.iter().filter(|m| self.member_active(m, now)).min_by_key(|m| (m.effective_at_ms, m.key)).map(|m| m.key))',
    // assert_not_removed (cancel_link and unlink_identity call it for `j`)
    'if self.removal_in_force(key, now) {\n            refuse_removed();\n        }',
    // after_member_left (both call it once the member is gone)
    'if self.has_active_backup(root, now) {',
    'if stored.in_force_at_ms != 0 || now >= stored.effective_at_ms.max(self.changes_unlock_floor_ms) {\n            refuse_last_sign_in();\n        }',
    // Only a passkey is ever removed.
    '"Only a passkey can be removed from its wallet"',
  ];
  it('the lines the v7 rules are copied from are still in retire.rs, and links.rs still calls them', () => {
    for (const l of RETIRE_LINES) expect(RETIRE_RS, l).toContain(l);
    for (const method of ['cancel_link', 'unlink_identity']) {
      const body = LINKS_RS.slice(LINKS_RS.indexOf(`pub fn ${method}(`)).split('\n    }\n')[0]!;
      expect(body, method).toContain('self.assert_not_removed(&j, now);');
      expect(body, method).toContain('self.after_member_left(&scope_id, &root, &j, now);');
    }
  });

  type Standing = 'root' | 'active' | 'pending';
  /** cancel_link(j, member): line 1 (j == member skips the check), assert_active_in (root or active member), line 2. */
  const contractCancel = (j: { key: string; standing: Standing }, member: { key: string; standing: Standing }): boolean => {
    if (member.standing !== 'pending') return false; // "No such member" (Standing::Pending only)
    if (j.key === member.key) return true; // `if j != member` skips assert_active_in
    return j.standing === 'root' || j.standing === 'active'; // assert_active_in: Own && j == root, or Member of root; Pending panics
  };
  /** unlink_identity(j, member): `if j != root && j != member` panics; root refused; only Standing::Member. */
  const contractUnlink = (j: { key: string; standing: Standing }, member: { key: string; standing: Standing }): boolean => {
    if (j.standing !== 'root' && j.key !== member.key) return false; // "Only the root or the member itself can unlink"
    if (member.standing === 'root') return false; // "Cannot unlink the root"
    return member.standing === 'active'; // "No such member" unless Standing::Member
  };
  const role = (st: Standing): SignInRow['role'] => (st === 'root' ? 'first' : st === 'active' ? 'member' : 'waiting');

  it('mayCancel and mayRemove agree with the copied rules for every viewer and line', () => {
    const all: Standing[] = ['root', 'active', 'pending'];
    for (const vs of all) {
      for (const ts of all) {
        for (const same of [true, false]) {
          if (same && vs !== ts) continue;
          if (!same && vs === 'root' && ts === 'root') continue; // one root per account
          const j = { key: 'j', standing: vs };
          const m = { key: same ? 'j' : 'm', standing: ts };
          const v: SignInViewer = { key: 'j', role: role(vs), kind: 'email', rootPower: vs === 'root', rootKind: 'email', rootRemoved: false };
          const r = row(role(ts), m.key, { you: same });
          expect(mayCancel(v, r), `cancel ${vs}→${ts} same=${same}`).toBe(contractCancel(j, m));
          expect(mayRemove(v, r), `remove ${vs}→${ts} same=${same}`).toBe(contractUnlink(j, m));
        }
      }
    }
  });
});

describe('a wallet made with a passkey (layout v7, D1013): the table follows retire.rs', () => {
  const K = { provider: 'passkey', sub: 'k1' };
  const waiting = { requested_by: key(E), requested_at_ms: T0 - DAY, effective_at_ms: T0 + DAY, in_force: false, in_force_at_ms: null, recorded: false };
  const inForce = (recorded: boolean): unknown => ({ requested_by: key(E), requested_at_ms: T0 - 3 * DAY, effective_at_ms: T0 - DAY, in_force: true, in_force_at_ms: T0 - DAY, recorded });
  const who = (i: { provider: string; sub: string }): HomeSignInsWho => ({ provider: i.provider as 'google' | 'email', sub: i.sub, address: null });
  const model = (chain: Chain, me: { provider: string; sub: string }): Extract<SignInModel, { state: 'list' }> => {
    const v = views(chain, S, me);
    const m = signInModel(S, me, parseIdentityView(v.identity), parseAccountView(v.account));
    if (m.state !== 'list') throw new Error('no list');
    return m;
  };
  const passkeyWallet = (members: Member[], retirement?: unknown): Chain => ({ opened: new Set([key(K)]), accounts: [{ root: K, members, epoch: 4, ...(retirement === undefined ? {} : { retirement }) }] });

  /** The contract's own answer for one account, written from the pinned lines (not from the page's model). */
  const contract = (chain: Chain) => {
    const a = chain.accounts[0]!;
    const removed = (a.retirement as { in_force?: boolean } | null | undefined)?.in_force === true;
    const active = a.members.filter((m) => m.active);
    // acting_root: the root, or the oldest active member once the removal is in force (the lower key breaks a tie).
    const holder = !removed ? key(a.root) : [...active].sort((x, y) => x.effectiveAtMs - y.effectiveAtMs || (key(x.who) < key(y.who) ? -1 : 1))[0]!.who;
    const holderKey = typeof holder === 'string' ? holder : key(holder);
    const standing = (k: string): 'root' | 'active' | 'pending' => (k === key(a.root) ? 'root' : a.members.find((m) => key(m.who) === k)!.active ? 'active' : 'pending');
    return {
      cancel: (j: string, member: string): boolean => {
        if (removed && j === key(a.root)) return false; // assert_not_removed
        if (standing(member) !== 'pending') return false;
        return j === member || standing(j) !== 'pending';
      },
      unlink: (j: string, member: string): boolean => {
        if (removed && j === key(a.root)) return false; // assert_not_removed
        if (j !== holderKey && j !== member) return false;
        if (standing(member) !== 'active') return false;
        // after_member_left: under a removal in force, an active backup must be left.
        return !(removed && active.length === 1);
      },
    };
  };

  const two: Member[] = [
    { who: E, effectiveAtMs: T0 - 5 * DAY, active: true, auto: false },
    { who: G, effectiveAtMs: T0 - 4 * DAY, active: true, auto: false },
  ];
  const tie: Member[] = [
    { who: E, effectiveAtMs: T0 - 5 * DAY, active: true, auto: false },
    { who: G, effectiveAtMs: T0 - 5 * DAY, active: true, auto: false },
  ];
  const oneAndWaiting: Member[] = [
    { who: E, effectiveAtMs: T0 - 5 * DAY, active: true, auto: false },
    { who: G, effectiveAtMs: T0 + DAY, active: false, auto: false },
  ];
  const one: Member[] = [{ who: E, effectiveAtMs: T0 - 5 * DAY, active: true, auto: false }];
  /** Nothing but the passkey opens the wallet: the waiting Google account alone, or with a waiting email. */
  const waitingAlone: Member[] = [{ who: G, effectiveAtMs: T0 + DAY, active: false, auto: false }];
  const bothWaiting: Member[] = [
    { who: E, effectiveAtMs: T0 + DAY, active: false, auto: false },
    { who: G, effectiveAtMs: T0 + 2 * DAY, active: false, auto: false },
  ];

  it('mayCancel and mayRemove agree with the contract for every viewer and row: no removal (and a contract before v7), one waiting, one in force (recorded or not)', () => {
    let checked = 0;
    for (const members of [two, [...two].reverse(), tie, [...tie].reverse(), oneAndWaiting, one, waitingAlone, bothWaiting]) {
      for (const retirement of [undefined, null, waiting, inForce(false), inForce(true)]) {
        // A removal is in force only with a sign-in left that opens the wallet (the model refuses anything else).
        if (!members.some((x) => x.active) && retirement !== undefined && retirement !== null && retirement !== waiting) continue;
        const chain = passkeyWallet(members, retirement);
        const rules = contract(chain);
        for (const me of members.map((m) => m.who)) {
          const m = model(chain, me);
          const removed = retirement !== undefined && retirement !== null && retirement !== waiting;
          expect(m.rootKey).toBe(key(K));
          expect(m.viewer.rootRemoved).toBe(removed);
          expect(m.rows.some((r) => r.key === key(K))).toBe(!removed);
          for (const r of m.rows) {
            expect(mayCancel(m.viewer, r), `cancel ${me.provider}→${r.kind}`).toBe(rules.cancel(key(me), r.key));
            expect(mayRemove(m.viewer, r), `remove ${me.provider}→${r.kind}`).toBe(rules.unlink(key(me), r.key));
            const p = pointerFor(m.viewer, r, T0);
            // A line never points to a change the contract would refuse.
            if (p && p.kind.startsWith('cancel')) expect(rules.cancel(key(me), r.key)).toBe(true);
            if (p && p.kind.startsWith('remove')) expect(rules.unlink(key(me), r.key)).toBe(true);
            // No sentence names "the sign-in this wallet was made with" once it was removed, or "the email" it wasn't made with.
            if (removed) expect(p?.kind).not.toBe('not_yours');
            expect(p?.kind).not.toBe('cancel_own_none');
            // "Only the passkey this wallet was made with can cancel this." (a waiting Google account's own row; an email's
            // offers its own cancel, D864) only where, besides itself, the passkey alone may.
            const cancellers = [key(K), ...members.map((x) => key(x.who))].filter((j) => j !== r.key && rules.cancel(j, r.key));
            if (r.role === 'waiting' && r.key === key(me) && r.kind === 'google') expect(p?.kind === 'cancel_own_passkey', `${me.provider} own`).toBe(cancellers.length === 1 && cancellers[0] === key(K));
            // The banner's "Remove it" is offered to the wallet's own sign-in only, which Home never is here.
            expect(['remove_at_sign_in', 'remove_at_sign_in_once']).not.toContain(p?.kind);
            checked += 1;
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(100);
  });

  it('the oldest added sign-in holds the root’s power once the passkey is removed; a tie goes to the lower key', () => {
    for (const members of [two, [...two].reverse()]) {
      expect(model(passkeyWallet(members, inForce(true)), E).viewer.rootPower).toBe(true);
      expect(model(passkeyWallet(members, inForce(true)), G).viewer.rootPower).toBe(false);
      // Before it is in force the power is the passkey's.
      for (const r of [undefined, null, waiting]) for (const me of [E, G]) expect(model(passkeyWallet(members, r), me).viewer.rootPower).toBe(false);
    }
    const low = key(E) < key(G) ? E : G;
    for (const members of [tie, [...tie].reverse()]) for (const me of [E, G]) expect(model(passkeyWallet(members, inForce(false)), me).viewer.rootPower).toBe(me === low);
    // A waiting one never holds it, however early its date.
    const early: Member[] = [{ who: G, effectiveAtMs: T0 - 9 * DAY, active: false, auto: false }, ...one];
    expect(model(passkeyWallet(early, inForce(true)), E).viewer.rootPower).toBe(true);
  });

  it('the last sign-in of a wallet whose passkey was removed can’t be removed, not even by itself, and gets no line saying it can', () => {
    for (const members of [one, oneAndWaiting]) {
      const m = model(passkeyWallet(members, inForce(true)), E);
      const mine = m.rows[0]!;
      expect([mine.you, mine.role, mine.keep]).toEqual([true, 'member', true]);
      expect(mayRemove(m.viewer, mine)).toBe(false);
      // D1017's chosen line, and nothing that says it can be removed.
      const p = pointerFor(m.viewer, mine, T0);
      expect(p).toEqual({ kind: 'keep_one' });
      expect(pointerText(p!, mine)).toEqual({ lines: ['A wallet must keep one sign-in.'], risk: false });
      expect(pointerSignsIn(p)).toBe(false);
    }
    // While the removal only waits it may still leave (the contract then voids the removal): the usual line.
    const before = model(passkeyWallet(one, waiting), E);
    expect(before.rows[0]!.keep).toBe(false);
    expect(pointerFor(before.viewer, before.rows[0]!, T0)).toEqual({ kind: 'remove_own' });
    // With two left, each may still remove itself.
    const both = model(passkeyWallet(two, inForce(true)), G);
    expect(both.rows.map((r) => r.keep)).toEqual([false, false]);
    expect(pointerFor(both.viewer, both.rows[0]!, T0)).toEqual({ kind: 'remove_own' });
    // The other one's row: the non-holder may not remove it, and is told who can (D1017's chosen line); the holder
    // may, but no window offers that, so it gets no line.
    const notMine = pointerFor(both.viewer, both.rows[1]!, T0);
    expect(notMine).toEqual({ kind: 'not_yours_oldest' });
    expect(pointerText(notMine!, both.rows[1]!)).toEqual({ lines: ['Only your oldest sign-in, or this sign-in itself, can remove it.'], risk: false });
    const holder = model(passkeyWallet(two, inForce(true)), E);
    expect(mayRemove(holder.viewer, holder.rows[1]!)).toBe(true);
    expect(pointerFor(holder.viewer, holder.rows[1]!, T0)).toBeNull();
  });

  it('a waiting sign-in is still cancelled by any sign-in that opens the wallet, removed passkey or not', () => {
    for (const r of [undefined, null, waiting, inForce(false), inForce(true)]) {
      const m = model(passkeyWallet(oneAndWaiting, r), E);
      const row = m.rows.find((x) => x.role === 'waiting')!;
      expect(pointerFor(m.viewer, row, T0)).toEqual({ kind: 'cancel_at_sign_in' });
      // The waiting Google account itself: the contract lets it cancel, no window offers it. An added sign-in already
      // opens the wallet and can cancel it too (`cancel_link`), so "Only the passkey … can cancel this." would be
      // untrue: the warning alone, as a risk line (the review of 2026-12-11).
      const own = model(passkeyWallet(oneAndWaiting, r), G);
      expect(mayCancel(own.viewer, own.rows[0]!)).toBe(true);
      const p = pointerFor(own.viewer, own.rows[0]!, T0);
      expect(p).toEqual({ kind: 'cancel_own_warn' });
      expect(pointerText(p!, own.rows[0]!)).toEqual({ lines: ['If you didn’t set this up, don’t add money to that wallet.'], risk: true });
      expect(pointerSignsIn(p)).toBe(false);
    }
    expect(SIGN_IN_TEXT.cancelOwnNone.endsWith(` ${SIGN_IN_TEXT.cancelOwnNoneMoney}`)).toBe(true);
    // A wallet made with some other kind of sign-in that is not a passkey: the warning alone, as before.
    const other = viewer('waiting', 'g', 'google', { rootKind: 'other' });
    expect(pointerFor(other, row('waiting', 'g', { kind: 'google', you: true }), T0)).toEqual({ kind: 'cancel_own_warn' });
    // Unchanged in a wallet made with Google or an email: the whole sentence.
    for (const rootKind of ['google', 'email'] as const) {
      const v = viewer('waiting', 'g', 'google', { rootKind });
      const r = row('waiting', 'g', { kind: 'google', you: true });
      expect(pointerFor(v, r, T0)).toEqual({ kind: 'cancel_own_none' });
      expect(pointerText({ kind: 'cancel_own_none' }, r)).toEqual({ lines: [SIGN_IN_TEXT.cancelOwnNone], risk: true });
    }
  });

  it('“Only the passkey this wallet was made with can cancel this.” is said only where it is true: nothing else that opens the wallet, the passkey not removed', () => {
    // True: only the passkey opens the wallet (another waiting sign-in can't cancel, `assert_active_in`), its removal
    // not in force (none, or one that waits).
    for (const members of [waitingAlone, bothWaiting]) {
      for (const r of [undefined, null, waiting]) {
        const own = model(passkeyWallet(members, r), G);
        const mine = own.rows[0]!;
        expect([mine.you, mine.role]).toEqual([true, 'waiting']);
        const p = pointerFor(own.viewer, mine, T0);
        expect(p).toEqual({ kind: 'cancel_own_passkey' });
        expect(pointerText(p!, mine)).toEqual({ lines: ['Only the passkey this wallet was made with can cancel this.', 'If you didn’t set this up, don’t add money to that wallet.'], risk: true });
        // The contract's own answer: besides itself, only the passkey may cancel it.
        const rules = contract(passkeyWallet(members, r));
        const keys = [key(K), ...members.map((x) => key(x.who))];
        expect(keys.filter((j) => j !== key(G) && rules.cancel(j, key(G)))).toEqual([key(K)]);
      }
    }
    // (a) Once the passkey's removal is in force, `cancel_link` refuses it (`assert_not_removed`): the warning alone.
    const removedOnly = viewer('waiting', 'g', 'google', { rootKind: 'other', rootPasskey: true, rootRemoved: true });
    expect(pointerFor(removedOnly, row('waiting', 'g', { kind: 'google', you: true }), T0)).toEqual({ kind: 'cancel_own_warn' });
    // (b) Another sign-in that opens the wallet can cancel it too: the warning alone, removal or not.
    const memberToo = viewer('waiting', 'g', 'google', { rootKind: 'other', rootPasskey: true, memberOpens: true });
    expect(pointerFor(memberToo, row('waiting', 'g', { kind: 'google', you: true }), T0)).toEqual({ kind: 'cancel_own_warn' });
    for (const r of [undefined, null, waiting, inForce(false), inForce(true)]) {
      const own = model(passkeyWallet(oneAndWaiting, r), G);
      expect(own.viewer.memberOpens).toBe(true);
      const rules = contract(passkeyWallet(oneAndWaiting, r));
      expect(rules.cancel(key(E), key(G))).toBe(true);
      expect(pointerFor(own.viewer, own.rows[0]!, T0)?.kind).toBe('cancel_own_warn');
    }
    // Nothing opens the wallet but the passkey: the model says so.
    expect(model(passkeyWallet(waitingAlone), G).viewer.memberOpens).toBeUndefined();
  });

  it('on the page: a waiting Google account in a wallet only the passkey opens sees the chosen line, then the warning, in the amber box; with another sign-in that opens it, the warning alone', async () => {
    const h = start(passkeyWallet(waitingAlone), who(G));
    await shown(h);
    const box = (): Element => document.querySelector('#home-sign-ins-list > li[data-you="true"] .home-sign-in-risk')!;
    expect([...box().querySelectorAll('p')].map((x) => x.textContent)).toEqual(['Only the passkey this wallet was made with can cancel this.', 'If you didn’t set this up, don’t add money to that wallet.']);
    expect(pageText()).not.toContain('Only the email this wallet was made with');
    resetDom();
    const member = start(passkeyWallet(oneAndWaiting), who(G));
    await shown(member);
    expect([...box().querySelectorAll('p')].map((x) => x.textContent)).toEqual(['If you didn’t set this up, don’t add money to that wallet.']);
    expect(pageText()).not.toContain(SIGN_IN_TEXT.cancelOwnPasskey);
  });

  it('no dropped line was a warning: every risk line a viewer had before is still a risk line in a wallet made with a passkey', () => {
    for (const r of [undefined, null, waiting, inForce(false), inForce(true)]) {
      for (const members of [two, tie, oneAndWaiting, one]) {
        for (const me of members.map((m) => m.who)) {
          const m = model(passkeyWallet(members, r), me);
          for (const x of m.rows) {
            // What the same viewer and row got before v7's rules (a wallet made with an email, nothing removed).
            const old = pointerFor({ ...m.viewer, rootKind: 'email', rootRemoved: false, rootPower: false }, { ...x, keep: false }, T0);
            if (old && pointerText(old, x).risk) {
              const now = pointerFor(m.viewer, x, T0);
              expect(now && pointerText(now, x).risk, `${me.provider}→${x.kind}`).toBe(true);
            }
          }
        }
      }
    }
  });

  // ---- D1017, part 2: the Tech Lead's six chosen lines, letter for letter ----

  const passkeyRow = (): Element => document.querySelector('#home-sign-ins-list > li[data-kind="other"][data-role="first"]')!;
  const factsOf = (li: Element): string[] => [...li.querySelectorAll('.home-sign-in-fact')].map((x) => x.textContent ?? '');
  /** 17 December 2026 at noon, UTC (removal dates are written in UTC: the Tech Lead, 2026-12-11, D1023). */
  const DEC17 = Date.UTC(2026, 11, 17, 12, 0);

  it('the six chosen lines are exactly the Tech Lead’s (D1017)', () => {
    expect(SIGN_IN_TEXT.passkeyFirst).toBe('This wallet was made with this passkey.');
    expect(`${SIGN_IN_TEXT.passkeyStopsStart}${removalDate(DEC17, 7 * DAY)}${SIGN_IN_TEXT.passkeyStopsEnd}`).toBe('This passkey stops working on 17 December.');
    expect(`${SIGN_IN_TEXT.passkeyRemovedStart}${removalDate(DEC17, DAY)}`).toBe('Passkey removed on 17 December');
    expect(SIGN_IN_TEXT.keepOne).toBe('A wallet must keep one sign-in.');
    expect(SIGN_IN_TEXT.notYoursOldest).toBe('Only your oldest sign-in, or this sign-in itself, can remove it.');
    expect(SIGN_IN_TEXT.cancelOwnPasskey).toBe('Only the passkey this wallet was made with can cancel this.');
  });

  it('a removal’s date is the day and the month, in UTC; where the wait was under a day, with the time and “UTC” (D1017, D1021 point 12, D1023)', () => {
    const at = Date.UTC(2026, 11, 17, 14, 5);
    for (const wait of [7 * DAY, DAY]) expect(removalDate(at, wait)).toBe('17 December');
    for (const wait of [DAY - 1, 600_000, 0]) expect(removalDate(at, wait)).toBe('17 December, 14:05 UTC');
    expect(removalDate(Number.NaN, DAY)).toBe('a date Passport Home can’t show');
    expect(removalDate(at, -1)).toBe('a date Passport Home can’t show');
    // One rule with the notice mail (`@hana-id/core/removal-text`, which the email issuer re-exports).
    for (const [ms, wait] of [[at, 7 * DAY], [at, 600_000], [Date.UTC(2027, 0, 1, 0, 3), 600_000], [Date.UTC(2027, 0, 1) - 1, DAY]] as const) expect(removalDate(ms, wait)).toBe(removalDateText(ms, wait));
  });

  it('a removal at 20:00 UTC on 17 December reads “17 December” on a device eight hours ahead of UTC, as in the mail', () => {
    const zone = process.env.TZ;
    process.env.TZ = 'Asia/Kuala_Lumpur';
    try {
      const at = Date.UTC(2026, 11, 17, 20, 0);
      // The device's own clock is already on the 18th.
      expect(new Date(at).getDate()).toBe(18);
      expect(new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long' }).format(at)).toBe('18 December');
      expect(removalDate(at, 7 * DAY)).toBe('17 December');
      expect(removalDate(at, 600_000)).toBe('17 December, 20:00 UTC');
      expect(removalDate(at, 7 * DAY)).toBe(removalDateText(at, 7 * DAY));
    } finally {
      if (zone === undefined) delete process.env.TZ;
      else process.env.TZ = zone;
    }
  });

  it('the passkey’s row is titled “A passkey” (the Tech Lead, 2026-12-11, D1023); every other row keeps its name', () => {
    expect(SIGN_IN_TEXT.passkeyName).toBe('A passkey');
    const m = model(passkeyWallet(two), E);
    const pk = m.rows.find((r) => r.passkey)!;
    expect(rowName(pk, null)).toBe('A passkey');
    const { passkey: _passkey, ...plain } = pk;
    expect(rowName(plain, null)).toBe(SIGN_IN_TEXT.otherKind);
    expect(rowName(row('member', 'x', { kind: 'other' }), null)).toBe('Another way to sign in');
  });

  it('on the page: the passkey’s own row says the wallet was made with it; with a removal waiting, when it stops working; nothing else changes', async () => {
    const h = start(passkeyWallet(two), who(E));
    await shown(h);
    expect(factsOf(passkeyRow())).toEqual(['This wallet was made with this passkey.']);
    const stops = { ...waiting, requested_at_ms: DEC17 - 7 * DAY, effective_at_ms: DEC17 };
    const w = start(passkeyWallet(two, stops), who(G));
    await shown(w);
    expect(factsOf(passkeyRow())).toEqual(['This wallet was made with this passkey.', 'This passkey stops working on 17 December.']);
    // While it waits the passkey still has its row and is counted, and no button is offered (Home can't stop it yet).
    expect(rows().map((r) => r.kind)).toEqual(['google', 'other', 'email']);
    expect(passkeyRow().querySelector('button, a')).toBeNull();
    expect(document.getElementById('home-sign-ins-passkey-removed')).toBeNull();
  });

  it('on the page: a removed passkey is one line with its day, then the “move your money” warning, once the removal is in force (recorded or not); the last sign-in and the others get their chosen lines', async () => {
    const removedLine = (): string | null | undefined => document.getElementById('home-sign-ins-passkey-removed')?.textContent;
    const moneyLine = (): Element | null => document.getElementById('home-sign-ins-passkey-removed-money');
    const final = { ...(inForce(true) as object), requested_at_ms: DEC17 - 7 * DAY, effective_at_ms: DEC17, in_force_at_ms: DEC17 };
    const h = start(passkeyWallet(two, final), who(G));
    await shown(h);
    expect(removedLine()).toBe('Passkey removed on 17 December');
    // The decided "move your money" line, letter for letter, right under it, as a warning (the Tech Lead, 2026-12-11, D1023).
    expect(SIGN_IN_TEXT.passkeyRemovedMoney).toBe('Removing this passkey won’t make this wallet safe. If someone else may have it, move your money to a new wallet.');
    expect(moneyLine()?.textContent).toBe(SIGN_IN_TEXT.passkeyRemovedMoney);
    expect(moneyLine()?.classList.contains('jp-alert-warning')).toBe(true);
    expect(document.getElementById('home-sign-ins-passkey-removed')?.nextElementSibling).toBe(moneyLine());
    expect(document.querySelector('#home-sign-ins-list > li[data-kind="other"]')).toBeNull();
    // The other sign-in's row, seen by the one that isn't the oldest.
    const otherRow = document.querySelector('#home-sign-ins-list > li[data-you="false"] .home-sign-in-how');
    expect(otherRow?.textContent).toBe('Only your oldest sign-in, or this sign-in itself, can remove it.');
    // In force but not recorded yet: the same line, with the day it took force (the Tech Lead, 2026-12-11, D1023).
    resetDom();
    const notYet = start(passkeyWallet(two, { ...(inForce(false) as object), requested_at_ms: DEC17 - 7 * DAY, effective_at_ms: DEC17, in_force_at_ms: DEC17 }), who(G));
    await shown(notYet);
    expect(removedLine()).toBe('Passkey removed on 17 December');
    expect(moneyLine()?.textContent).toBe(SIGN_IN_TEXT.passkeyRemovedMoney);
    // A wait under a day (sandbox-dev's 10 minutes): the time too, in UTC, from the real wait, not a fixed day.
    resetDom();
    const short = start(passkeyWallet(two, { ...(inForce(true) as object), requested_at_ms: DEC17 - 600_000, effective_at_ms: DEC17, in_force_at_ms: DEC17 }), who(G));
    await shown(short);
    expect(removedLine()).toBe('Passkey removed on 17 December, 12:00 UTC');
    // While it only waits: neither line.
    resetDom();
    const waits = start(passkeyWallet(two, waiting), who(G));
    await shown(waits);
    expect(document.getElementById('home-sign-ins-passkey-removed')).toBeNull();
    expect(moneyLine()).toBeNull();
    resetDom();
    const last = start(passkeyWallet(one, final), who(E));
    await shown(last);
    expect(document.querySelector('#home-sign-ins-list > li[data-you="true"] .home-sign-in-how')?.textContent).toBe('A wallet must keep one sign-in.');
    expect(pageText()).not.toContain('can’t be removed');
  });

  it('the model: a removal in force carries when it took force and how long it waited, recorded or not; none while it waits', () => {
    const at = { ...(inForce(false) as object), requested_at_ms: DEC17 - 600_000, effective_at_ms: DEC17, in_force_at_ms: DEC17 };
    expect(model(passkeyWallet(two, at), G).passkeyRemoved).toEqual({ atMs: DEC17, waitMs: 600_000 });
    expect(model(passkeyWallet(two, { ...at, recorded: true }), G).passkeyRemoved).toEqual({ atMs: DEC17, waitMs: 600_000 });
    expect(model(passkeyWallet(two, waiting), G).passkeyRemoved).toBeUndefined();
    expect(model(passkeyWallet(two), G).passkeyRemoved).toBeUndefined();
  });

  it('nothing of this shows without a passkey wallet: a wallet made with Google or an email, on a contract before v7, reads exactly as before', async () => {
    const h = start({ opened: new Set([key(E)]), accounts: [{ root: E, members: [{ who: G, effectiveAtMs: T0 - 4 * DAY, active: true, auto: false }], epoch: 2 }] }, who(G));
    await shown(h);
    const text = pageText();
    for (const t of [SIGN_IN_TEXT.passkeyFirst, SIGN_IN_TEXT.passkeyStopsStart, SIGN_IN_TEXT.passkeyRemovedStart, SIGN_IN_TEXT.passkeyRemovedMoney, SIGN_IN_TEXT.passkeyName, SIGN_IN_TEXT.keepOne, SIGN_IN_TEXT.notYoursOldest, SIGN_IN_TEXT.cancelOwnPasskey]) expect(text).not.toContain(t);
    const m = model({ opened: new Set([key(E)]), accounts: [{ root: E, members: one.map((x) => ({ ...x, who: G })), epoch: 2 }] }, G);
    expect(JSON.stringify(m)).not.toMatch(/passkey|stops/u);
  });

  it('a waiting removal that doesn’t hold together is a failed read: of a sign-in that isn’t a passkey, or with a date the page can’t write', () => {
    const v = views({ opened: new Set([key(G)]), accounts: [{ root: G, members: one, epoch: 2, retirement: waiting }] }, S, E);
    expect(() => signInModel(S, E, parseIdentityView(v.identity), parseAccountView(v.account))).toThrow(ViewShapeError);
    const far = views(passkeyWallet(one, { ...waiting, effective_at_ms: 253_402_300_800_000 }), S, E);
    expect(() => signInModel(S, E, parseIdentityView(far.identity), parseAccountView(far.account))).toThrow(ViewShapeError);
  });

  it('answers that don’t hold together are a failed read: a removal in force of a sign-in that isn’t a passkey, or with nothing left that opens the wallet; a malformed removal', () => {
    const v = views({ opened: new Set([key(G)]), accounts: [{ root: G, members: one, epoch: 2, retirement: inForce(true) }] }, S, E);
    expect(() => signInModel(S, E, parseIdentityView(v.identity), parseAccountView(v.account))).toThrow(ViewShapeError);
    const none = views(passkeyWallet([{ who: E, effectiveAtMs: T0 + DAY, active: false, auto: false }], inForce(true)), S, E);
    expect(() => signInModel(S, E, parseIdentityView(none.identity), parseAccountView(none.account))).toThrow(ViewShapeError);
    for (const bad of [{}, 'x', 1, { ...(inForce(true) as object), in_force_at_ms: null }, { ...waiting, in_force_at_ms: 5 }, { ...waiting, recorded: true }, { ...waiting, requested_by: 'x' }, { ...waiting, effective_at_ms: -1 }]) {
      expect(() => parseAccountView(views(passkeyWallet(one, bad), S, E).account), JSON.stringify(bad)).toThrow(ViewShapeError);
    }
  });

  it('on the page: the passkey has a row with no “can’t be removed” sentence; once removed it has none and isn’t counted; a provider hiding the removal is a disputed read', async () => {
    const h = start(passkeyWallet(two), who(E));
    await shown(h);
    expect(rows().map((r) => [r.kind, r.role, r.you])).toEqual([
      ['email', 'member', true],
      ['other', 'first', false],
      ['google', 'member', false],
    ]);
    // Its title is "A passkey" (the Tech Lead, 2026-12-11, D1023), not "Another way to sign in".
    expect(rows()[1]!.text).toContain('A passkey');
    expect(rows()[1]!.text).not.toContain(SIGN_IN_TEXT.otherKind);
    expect(rows()[1]!.text).not.toContain(SIGN_IN_TEXT.first);
    expect(rows()[2]!.text).toContain(SIGN_IN_TEXT.notYours);
    resetDom();
    const gone = start(passkeyWallet(two, inForce(true)), who(E));
    await shown(gone);
    expect(rows().map((r) => [r.kind, r.role, r.you])).toEqual([
      ['email', 'member', true],
      ['google', 'member', false],
    ]);
    expect(pageText()).not.toContain(SIGN_IN_TEXT.first);
    expect(pageText()).not.toContain(SIGN_IN_TEXT.notYours);
    expect(pageText()).not.toContain(SIGN_IN_TEXT.otherKind);
    expect(pageText()).not.toContain(SIGN_IN_TEXT.passkeyName);
    resetDom();
    const lied = start(passkeyWallet(two, inForce(true)), who(E));
    lied.chain2 = passkeyWallet(two, null);
    await shown(lied);
    expect(lied.section.state).toBe('failed');
    expect(lied.section.errorCode).toBe('sign_ins_disputed');
    resetDom();
    // A contract before v7 (no `retirement` at all) and v7 with none (`null`) read as the same list.
    const mixed = start(passkeyWallet(two), who(E));
    mixed.chain2 = passkeyWallet(two, null);
    await shown(mixed);
    expect(mixed.section.state).toBe('ready');
    expect(rows()).toHaveLength(3);
  });
});

describe('the lines that send the user to sign in (D874 as amended)', () => {
  it('an added sign-in’s own removal: two sentences naming the notice’s answer (D961), the money advice, and what to do when it isn’t asked (an automatic same-address link, or “That was me” before)', () => {
    for (const [kind, auto, label] of [
      ['email', false, '“Remove this link”'],
      ['email', true, '“Remove this link”'],
      ['google', false, '“Remove this link”'],
      ['google', true, '“Remove this link” or “I don’t recognise it”'],
    ] as const) {
      const lines = pointerText({ kind: 'remove_own' }, row('member', 'e', { kind, you: true, auto })).lines;
      expect(lines[0]).toBe(`Didn’t link it yourself, or want it gone? Sign in to this app with it, choose ${label}, then “Yes, remove it”. After that, it no longer opens this wallet, and signing in with it opens a new, empty wallet.`);
      for (const sentence of lines[0]!.split(/(?<=[.?]) /u)) expect(sentence.split(' ').length, sentence).toBeLessThanOrEqual(22);
      expect(lines).toContain(SIGN_IN_TEXT.removeOwnMoney);
      expect(lines).toContain('Not asked? You may have answered “That was me” in that browser before. Try signing in in a private window. If this was added automatically because both use the same address, you won’t be asked.');
    }
  });

  it('the automatic Google member (the silent case) gets the same not-asked line', async () => {
    const chain: Chain = { opened: new Set([key(E)]), accounts: [{ root: E, members: [{ who: G, effectiveAtMs: T0 - DAY, active: true, auto: true }], epoch: 1 }] };
    const h = start(chain, asGoogle);
    await shown(h);
    expect(rows()[0]!.text).toContain(SIGN_IN_TEXT.autoGoogle);
    expect(rows()[0]!.text).toContain(SIGN_IN_TEXT.removeOwnNotAsked);
  });

  it('says once to sign out of the app first, only where a line sends the user to sign in', async () => {
    const one = start(emailOnly(), asEmail);
    await shown(one);
    expect(document.getElementById('home-sign-ins-sign-out-first')).toBeNull();
    resetDom();
    const several = start(googleWithEmail(T0 + DAY, false), asGoogle);
    await shown(several);
    expect(document.querySelectorAll('#home-sign-ins-sign-out-first')).toHaveLength(1);
    expect(document.getElementById('home-sign-ins-sign-out-first')?.textContent).toBe(SIGN_IN_TEXT.signOutFirst);
    resetDom();
    const none = start(googleWithEmail(T0 - 8 * DAY, true), asEmail);
    await shown(none);
    // The added email viewing itself: removed from its own sign-in (D865), which also sends the user to sign in.
    expect(document.querySelectorAll('#home-sign-ins-sign-out-first')).toHaveLength(1);
    expect(pointerSignsIn({ kind: 'remove_at_sign_in_once' })).toBe(true);
    expect(pointerSignsIn({ kind: 'not_yours' })).toBe(false);
    expect(pointerSignsIn({ kind: 'cancel_own_email' })).toBe(true);
  });
});

describe('the model', () => {
  it('a wallet whose added sign-ins are all gone is one sign-in again', () => {
    const v = views({ opened: new Set([key(G)]), accounts: [{ root: G, members: [], epoch: 2 }] }, S, G);
    const m = signInModel(S, G, { key: key(G), status: 'own', opened: true, root: null, effectiveAtMs: null, accountEpoch: 2 }, { root: G, members: [], epoch: 2, unlinked: [] });
    expect(v.account).not.toBeNull();
    expect(m.state === 'list' && m.rows.map((r) => [r.role, r.you])).toEqual([['first', true]]);
  });
});

describe('words (D853)', () => {
  it('no banned word in any sentence the section can show', () => {
    const samples: string[] = [...Object.values(SIGN_IN_TEXT)];
    for (const p of [{ kind: 'remove_own' }, { kind: 'remove_at_sign_in' }, { kind: 'remove_at_sign_in_once' }] as const) for (const kind of ['email', 'google'] as const) for (const auto of [true, false]) samples.push(...pointerText(p, row('member', 'e', { kind, auto })).lines);
    samples.push(...rowFacts(row('member', 'e')), ...rowFacts(row('waiting', 'e')));
    for (const s of samples) expect(jargonIn(s), s).toEqual([]);
  });
});

describe('D897: the line of “Ways to sign in”', () => {
  it('says how many open the wallet and how many wait, once read', () => {
    expect(signInSummary(1, 0)).toEqual({ line: '1 sign-in opens this wallet.', waiting: null });
    expect(signInSummary(2, 0)).toEqual({ line: '2 sign-ins open this wallet.', waiting: null });
    expect(signInSummary(1, 1)).toEqual({ line: '1 sign-in opens this wallet.', waiting: '1 more starts opening it soon. Check it below.' });
    expect(signInSummary(3, 2)).toEqual({ line: '3 sign-ins open this wallet.', waiting: '2 more start opening it soon. Check them below.' });
  });
});

describe('D898 option A: “Open {App} to cancel it” on a waiting sign-in', () => {
  type App = HomeScope['apps'][number];
  const app = (name: string, origins: string[], status: App['status'] = 'active'): App => ({ appId: `app_${name.toLowerCase().replace(/[^a-z]/gu, '')}1`, name, status, environment: 'live', origins, logoUrl: null });
  const scopeWith = (apps: App[]): HomeScope => ({ scopeId: S, mine: true, coverage: 'shared', googleClientId: null, supportId: null, addresses: [], sharedScope: false, apps, appsTotal: apps.length, appsOpen: apps.filter((a) => a.status === 'active').length });
  async function showWith(apps: App[]) {
    const h = start(googleWithEmail(T0 + DAY, false), asGoogle);
    document.getElementById('app')!.replaceChildren(h.section.appView(scopeWith(apps)));
    h.click('home-sign-ins-show');
    await h.idle();
    return document.querySelector('#home-sign-ins-list > li[data-role="waiting"] .home-sign-in-risk') as HTMLElement;
  }

  it('opens the first active app’s web address in a new tab, with no opener and no referrer, and says where and what to do', async () => {
    const box = await showWith([app('Sodax', ['https://sodax.example', 'https://www.sodax.example'])]);
    const a = box.querySelector('a.home-sign-in-open') as HTMLAnchorElement;
    expect(a.getAttribute('href')).toBe('https://sodax.example');
    expect(a.getAttribute('target')).toBe('_blank');
    expect(a.getAttribute('rel')).toBe('noopener noreferrer');
    expect(a.textContent).toBe('Open Sodax to cancel it (opens in a new tab)');
    expect(a.querySelector('.sr-only')?.textContent).toBe(' (opens in a new tab)');
    const where = document.getElementById(a.getAttribute('aria-describedby')!);
    expect(where?.textContent).toBe('Opens https://sodax.example in a new tab.');
    expect([...box.querySelectorAll('p')].map((p) => p.textContent)).toEqual([
      'Don’t recognise it? If you’re not sure, cancel it.',
      'Open Sodax to cancel it (opens in a new tab)',
      'Opens https://sodax.example in a new tab.',
      'There, sign in the way you signed in here, and choose “Cancel this link”.',
    ]);
    // Still the amber box, and the section's "sign out first" line.
    expect(box.classList.contains('jp-alert-warning')).toBe(true);
    expect(document.getElementById('home-sign-ins-sign-out-first')).not.toBeNull();
  });

  it('a wallet of several apps: the first active one with an address, and the sentence that it stops it for every app', async () => {
    const box = await showWith([app('Sodax', ['https://sodax.example'], 'suspended'), app('Sodax Earn', []), app('Lumen', ['https://lumen.example'])]);
    const a = box.querySelector('a.home-sign-in-open') as HTMLAnchorElement;
    expect(a.getAttribute('href')).toBe('https://lumen.example');
    expect(a.textContent).toContain('Open Lumen to cancel it');
    expect(box.textContent).toContain('Cancelling it there stops it for every app that uses this wallet.');
  });

  it('no button where no app is active with a plain https address: today’s sentence', async () => {
    for (const apps of [[app('Sodax', [])], [app('Sodax', ['https://sodax.example'], 'deleted')], [app('Sodax', ['https://sodax.example'], 'suspended')], [app('Sodax', ['http://sodax.example'])], []]) {
      resetDom();
      const box = await showWith(apps);
      expect(box.querySelector('a')).toBeNull();
      expect(box.textContent).toBe(SIGN_IN_TEXT.cancelAtSignIn);
    }
  });

  it('only a plain https origin from Journear’s record: hostile records give no button', () => {
    for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'https://a@b.example', 'https://a:b@b.example', 'https://b.example/', 'https://b.example/path', 'https://b.example?x=1', 'https://b.example#x', 'http://b.example', 'HTTPS://B.EXAMPLE', ' https://b.example', 'https://b.example ', '', 'https://' + 'a'.repeat(600) + '.example', 42, null]) {
      expect(isPlainHttpsOrigin(bad), String(bad)).toBe(false);
      expect(cancelTarget(scopeWith([app('X', [bad as string])]))).toBeNull();
    }
    for (const good of ['https://b.example', 'https://b.example:8443', 'https://xn--bcher-kva.example', `https://${'a'.repeat(60)}.${'b'.repeat(60)}.example`]) expect(isPlainHttpsOrigin(good), good).toBe(true);
  });

  it('a very long address wraps at its own break points (the origin’s text, never markup)', async () => {
    const long = `https://${'a'.repeat(60)}.${'b'.repeat(60)}.example`;
    const box = await showWith([app('Sodax', [long])]);
    const where = box.querySelector('.home-sign-in-open-where .origin');
    expect(where?.textContent).toBe(long);
    expect(where?.querySelectorAll('wbr').length).toBeGreaterThan(0);
  });

  it('the active member’s and the root’s other lines are unchanged', async () => {
    const box = await showWith([app('Sodax', ['https://sodax.example'])]);
    expect(box).not.toBeNull();
    // Only the waiting row's amber box has the link.
    expect(document.querySelectorAll('a.home-sign-in-open')).toHaveLength(1);
  });
});

describe('Home signed in with a passkey (piece 6-6)', () => {
  const K = { provider: 'passkey', sub: 'a'.repeat(64) };
  const asPasskey: HomeSignInsWho = { provider: 'passkey', sub: K.sub, address: null };
  const DEC17 = Date.UTC(2026, 11, 17, 12);
  const one: Member[] = [{ who: E, effectiveAtMs: T0 - 5 * DAY, active: true, auto: false }];
  const waiting = { requested_by: key(E), requested_at_ms: DEC17 - 7 * DAY, effective_at_ms: DEC17, in_force: false, in_force_at_ms: null, recorded: false };
  const inForce = { requested_by: key(E), requested_at_ms: DEC17 - 7 * DAY, effective_at_ms: DEC17, in_force: true, in_force_at_ms: DEC17, recorded: true };
  const wallet = (retirement?: unknown, members = one): Chain => ({ opened: new Set([key(K)]), accounts: [{ root: K, members, epoch: 4, ...(retirement === undefined ? {} : { retirement }) }] });
  const keepDeps = (): HomeSignInsKeepDeps =>
    ({ api: { retireCancel: vi.fn() }, clock: { now: () => T0 }, passkey: { env: ENV, near: { independent: () => null } }, session: () => null, onSignedOut: () => {} }) as unknown as HomeSignInsKeepDeps;
  const v = (chain: Chain) => views(chain, S, K);

  it('the model: the passkey’s own row first, “A passkey”, the wallet’s own; alone, its own wallet', () => {
    const alone = signInModel(S, K, parseIdentityView(v({ opened: new Set([key(K)]), accounts: [] }).identity), null);
    expect(alone.state === 'list' && alone.rows.map((r) => [r.kind, r.role, r.you])).toEqual([['other', 'first', true]]);
    const m = signInModel(S, K, parseIdentityView(v(wallet(waiting)).identity), parseAccountView(v(wallet(waiting)).account));
    if (m.state !== 'list') throw new Error('no list');
    expect(rowName(m.rows[0]!, null)).toBe(SIGN_IN_TEXT.passkeyName);
    expect(m.rows[0]!.you && m.rows[0]!.stops).toEqual({ atMs: DEC17, waitMs: 7 * DAY, requestedAtMs: DEC17 - 7 * DAY });
    expect(m.viewer.rootPower).toBe(true);
    expect(m.epoch).toBe(4);
  });

  it('the model: the passkey’s removal in force is its own state (none of the wallet’s sign-ins), with the day it took force; recorded or not', () => {
    for (const r of [inForce, { ...inForce, recorded: false }]) {
      const c = wallet(r);
      expect(signInModel(S, K, parseIdentityView(v(c).identity), parseAccountView(v(c).account))).toEqual({ state: 'removed', atMs: DEC17, waitMs: 7 * DAY });
    }
  });

  it('on the page: “Keep this passkey” on its own row while the removal waits, never otherwise', async () => {
    const h = start(wallet(waiting), asPasskey, { keep: keepDeps() });
    await shown(h);
    const own = document.querySelector('#home-sign-ins-list > li[data-you="true"]');
    expect(own?.textContent).toContain('This passkey stops working on 17 December.');
    expect(own?.querySelector('#home-passkey-keep-0')?.textContent).toBe('Keep this passkey');
    expect(document.querySelectorAll('[id^="home-passkey-keep-"]')).toHaveLength(1);
    resetDom();
    const none = start(wallet(null), asPasskey, { keep: keepDeps() });
    await shown(none);
    expect(document.querySelector('[id^="home-passkey-keep"]')).toBeNull();
    // Another sign-in of the wallet sees the waiting line but no button (the stop is the passkey's own).
    resetDom();
    const other = start(wallet(waiting), { provider: 'email', sub: E.sub, address: ADDRESS }, { keep: keepDeps() });
    await shown(other);
    expect(document.querySelector('[id^="home-passkey-keep"]')).toBeNull();
    // Without the keep's needs (an env without passkeys), no row offers it.
    resetDom();
    const off = start(wallet(waiting), asPasskey);
    await shown(off);
    expect(document.querySelector('[id^="home-passkey-keep"]')).toBeNull();
  });

  it('D1059: the passkey as the viewer is sent to the sign-in window to remove or cancel, as the wallet’s Google or email sign-in is (the window now offers a passkey sign-in both, vault/login.ts accountBanners), with “sign out first”', async () => {
    const recent: Member[] = [{ who: E, effectiveAtMs: T0 - DAY, active: true, auto: false }];
    const waitingG: Member[] = [...one, { who: G, effectiveAtMs: T0 + DAY, active: false, auto: false }];
    const expected: [Member[], string[]][] = [
      [one, [SIGN_IN_TEXT.removeAtSignIn]],
      [recent, [SIGN_IN_TEXT.removeAtSignIn]],
      [waitingG, [SIGN_IN_TEXT.removeAtSignIn, SIGN_IN_TEXT.cancelAtSignIn]],
    ];
    for (const [members, lines] of expected) {
      resetDom();
      const h = start(wallet(undefined, members), asPasskey, { keep: keepDeps() });
      await shown(h);
      const text = pageText();
      for (const t of [...lines, SIGN_IN_TEXT.signOutFirst]) expect(text).toContain(t);
      expect(document.getElementById('home-sign-ins-sign-out-first')).not.toBeNull();
    }
    // The model's pointers, directly: the same as for a Google or email wallet's own sign-in.
    const c = wallet(undefined, waitingG);
    const m = signInModel(S, K, parseIdentityView(v(c).identity), parseAccountView(v(c).account));
    if (m.state !== 'list') throw new Error('no list');
    const rowOf = (who: { provider: string; sub: string }) => m.rows.find((r) => r.key === key(who))!;
    expect(pointerFor(m.viewer, rowOf(G), T0)).toEqual({ kind: 'cancel_at_sign_in' });
    expect(pointerFor(m.viewer, rowOf(E), T0)).toEqual({ kind: 'remove_at_sign_in' });
    expect(pointerFor(m.viewer, rowOf(E), T0 + 8 * DAY)).toEqual({ kind: 'remove_at_sign_in_once' });
    // The same wallet seen by its email sign-in is unchanged.
    const byEmail = signInModel(S, E, parseIdentityView(views(c, S, E).identity), parseAccountView(views(c, S, E).account));
    if (byEmail.state !== 'list') throw new Error('no list');
    expect(pointerFor(byEmail.viewer, byEmail.rows.find((r) => r.key === key(G))!, T0)).toEqual({ kind: 'cancel_at_sign_in' });
    // A passkey whose removal is in force sees no list at all (below); one whose removal waits still has the root's power.
    const w = signInModel(S, K, parseIdentityView(v(wallet(waiting, waitingG)).identity), parseAccountView(v(wallet(waiting, waitingG)).account));
    if (w.state !== 'list') throw new Error('no list');
    expect(pointerFor(w.viewer, w.rows.find((r) => r.key === key(G))!, T0)).toEqual({ kind: 'cancel_at_sign_in' });
  });

  it('on the page: a removed passkey sees “Passkey removed on …” and the “move your money” warning, and no sign-in', async () => {
    const h = start(wallet(inForce), asPasskey, { keep: keepDeps() });
    await shown(h);
    expect(document.getElementById('home-sign-ins-passkey-removed')?.textContent).toBe('Passkey removed on 17 December');
    expect(document.getElementById('home-sign-ins-passkey-removed-money')?.textContent).toBe(SIGN_IN_TEXT.passkeyRemovedMoney);
    expect(document.getElementById('home-sign-ins-list')).toBeNull();
    expect(document.getElementById('home-sign-ins-summary')?.hasAttribute('data-read')).toBe(false);
  });
});
