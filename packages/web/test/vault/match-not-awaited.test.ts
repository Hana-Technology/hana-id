// D995, sign-in step 4: a Google sign-in of an app with email login goes ahead without waiting for the email issuer's
// google-match ONLY when both NEAR providers, each asked alone, say this Google identity has its own opened wallet and
// the device's pin names no other root. The match still runs, in the background, with `link: false`. Each rule:
// - who goes ahead, and that everyone else waits for the match exactly as before (`link: true`, nothing sent to the
//   API before its answer);
// - what the late answer can do (bring the sealed address) and can never do (attach a link, show a screen, take a
//   notice slot, wait on the window, fail a sign-in that has its key);
// - the background match ends with the sign-in (a cancel, a newer sign-in, a failure, the deadline) and after 30 s;
// - the wallet's banners for the `leave` notice are read from the moment the token arrives;
// - the fallback flow (`second_request`): slot 1 written late, and `storage_unavailable` in it;
// - the staff switch (`lateMatch: false` on GET /v1/app): off is exactly as before, and it reaches an open page.
// The rule itself (every field) is in standing.test.ts.
import {
  type FollowNotice,
  LOGIN_TIMING_DETAILS,
  LOGIN_TIMING_STAGES,
  type RelayPayload,
  autoLinkNonce,
  base64Decode,
  ckdAppId,
  decryptCkd,
  decryptRelayValue,
  encryptRelayPayload,
  followSlot,
  fromUtf8,
  identityKey,
  isFollowNotice,
  newAppKey,
  sessionHashOf,
  stageSum,
} from '@hana-id/core';
import { deriveWalletAddresses, extractPrk } from '@hana-id/core/derivation';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { HanaEnv } from '../../src/hana-env.ts';
import { lateMatchOn } from '../../src/vault/early-wire.ts';
import { ADDRESS_HOLD_MS, LATE_MATCH_MARKS, LATE_MATCH_WHY_MARKS, LOGIN_PENDING_MS, POPUP_WATCH, type PopupWatch, RECORD_TIMEOUT_MS, STANDING_GRACE_MS } from '../../src/vault/login.ts';
import { memberLinkKey, openRecordStore } from '../../src/vault/record.ts';
import { parseMemberWord } from '../../src/vault/standing.ts';
import { POLICY_FRESH_MS } from '../../src/vault/vault.ts';
import {
  APP_ID,
  Browser,
  EMAIL_ENV,
  EMAIL_SUB,
  ENV,
  type EmailIssuer,
  type Google,
  type LoginRun,
  RPC_FALLBACK,
  SCOPE,
  START_MS,
  SUB,
  TEST_ADDRESS_HOLD_MS,
  TEST_STANDING_GRACE_MS,
  type Tab,
  type TabOptions,
  apiError,
  emailClaims,
  emailIssuer,
  enableEmail,
  google,
  mpcAnswer,
  persisted,
  popupHello,
  readyTab,
  sleepReal,
  tokenClaims,
} from './harness.ts';

let g: Google;
let issuer: EmailIssuer;
const tabs: Tab[] = [];
beforeAll(async () => {
  [g, issuer] = await Promise.all([google(), emailIssuer()]);
});
afterEach(() => {
  for (const t of tabs.splice(0)) {
    t.close();
    t.browser.timers.dispose();
  }
});

const G = { provider: 'google', sub: SUB };
const E = { provider: 'email', sub: EMAIL_SUB };
const ik = (r: { provider: string; sub: string }) => identityKey(SCOPE, r.provider, r.sub);
const hex = (r: { provider: string; sub: string }) => Buffer.from(ik(r)).toString('hex');
const pathOf = (r: { provider: string; sub: string }) => `${SCOPE}#${r.provider}#${r.sub}#0`;
/** The env with email login and two NEAR providers (the only env in which a sign-in can go ahead). */
const ENV2: HanaEnv = Object.freeze({ ...EMAIL_ENV, rpcFallback: RPC_FALLBACK });
const SEALED = `se1.${'A'.repeat(60)}`;
const SEALED_OLD = `se1.${'B'.repeat(60)}`;
const ACCESS = 'ya29.test';

function addressesOf(path: string) {
  const key = newAppKey();
  return deriveWalletAddresses(extractPrk(decryptCkd(mpcAnswer(key.publicKey.AppPublicKeyPV.pk1, path), key.a, ckdAppId(ENV.signer, path), ENV.ckdNetworkKey)));
}

/** A browser with email login on; a returning Google wallet (opened on the chain) unless `fresh`. */
function browser(o: { fresh?: boolean; app?: Record<string, unknown>; sealed?: string | null } = {}): Browser {
  const b = new Browser();
  enableEmail(b.backend, issuer);
  if (!o.fresh) b.backend.opened.add(hex(G));
  if (o.app) b.backend.app = { ...b.backend.app, ...o.app };
  // A returning Google user whose address has no email wallet: `case_b` without a ticket (nothing to link).
  b.backend.googleMatch = () => ({ decision: o.fresh ? 'none' : 'case_b', googleHosted: true, linkable: true, ...(o.sealed === null ? {} : { sealedEmail: o.sealed ?? SEALED }) });
  return b;
}

async function tab(b: Browser, o: { env?: HanaEnv; watch?: Partial<PopupWatch>; marks?: string[]; options?: TabOptions['options'] } = {}): Promise<Tab> {
  const t = await readyTab(b, {
    googleJwk: g.jwk,
    env: o.env ?? ENV2,
    sdk: '0.6.0',
    options: { ...o.options, popupWatch: { pollMs: 5, graceMs: 20, ...o.watch }, earlyMark: (n) => void o.marks?.push(n) },
  });
  tabs.push(t);
  return t;
}

/** google-match held until `release()`; `seen` settles when the first request arrives. */
function holdMatch(b: Browser) {
  const answer = b.backend.googleMatch!;
  let open!: () => void;
  const gate = new Promise<void>((r) => (open = r));
  let seen!: () => void;
  const was = new Promise<void>((r) => (seen = r));
  b.backend.googleMatch = async (body) => {
    seen();
    await gate;
    return answer(body);
  };
  return { release: () => open(), seen: was };
}

/** Holds POST /v1/login until `release(answer)`: undefined lets the fake API answer it as usual. */
function holdLogin(b: Browser): { release(answer?: Response): void; seen: Promise<void> } {
  let open!: (r: Response | undefined) => void;
  const gate = new Promise<Response | undefined>((r) => (open = r));
  let seen!: () => void;
  const was = new Promise<void>((r) => (seen = r));
  b.backend.overrides.set('/v1/login', () => {
    seen();
    return gate;
  });
  return { release: (answer) => open(answer), seen: was };
}

/**
 * A Google sign-in of an app with email login, the access token beside the ID token (D273's format). `leaveFirst`:
 * POST /v1/login answers only once the vault has written its first notice (slot 2), as a real derivation's seconds
 * would let it: without it the fake key arrives before the banners read, and a sign-in that has its key sends no
 * `leave` (window-leaves.test.ts). Only for a sign-in that writes a notice before its key.
 */
async function start(t: Tab, payload: Record<string, unknown> = {}, o: { leaveFirst?: boolean } = {}): Promise<{ run: LoginRun; pending: ReturnType<Tab['request']>; token: string }> {
  const pending = t.request('hana_login', { method: 'google' });
  pending.catch(() => undefined);
  const run = await popupHello(t);
  if (o.leaveFirst) {
    t.browser.backend.overrides.set('/v1/login', async () => {
      await until(() => written(t, run, 2), 'slot 2');
      return undefined;
    });
  }
  const token = await g.token(tokenClaims(run.params, {}, t.browser.timers.now));
  await t.browser.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { idToken: token, accessToken: ACCESS, ...payload } as never);
  return { run, pending, token };
}

/** The popups' own format: the ID token with `access: 'follow'`; slot 1 (the access token) is written with `slot1()`. */
async function startFollow(t: Tab, o: { first?: RelayPayload | null; leaveFirst?: boolean } = {}): Promise<{ run: LoginRun; pending: ReturnType<Tab['request']>; slot1(value?: RelayPayload): Promise<void> }> {
  const pending = t.request('hana_login', { method: 'google' });
  pending.catch(() => undefined);
  const run = await popupHello(t);
  if (o.leaveFirst) {
    t.browser.backend.overrides.set('/v1/login', async () => {
      await until(() => written(t, run, 2), 'slot 2');
      return undefined;
    });
  }
  const relayKey = run.params.relayKey as Uint8Array;
  const one = followSlot(run.params.followKey as Uint8Array, 1).id;
  const slot1 = async (value: RelayPayload = { accessToken: ACCESS } as RelayPayload) => t.browser.backend.writeRelayRaw(one, await encryptRelayPayload(relayKey, one, value));
  // token_first: slot 1 is written before the ID token; `first: null` leaves it for the test (second_request's order).
  if (o.first !== null) await slot1(o.first);
  const token = await g.token(tokenClaims(run.params, {}, t.browser.timers.now));
  await t.browser.backend.writeRelay(run.params.relayId as string, relayKey, { idToken: token, access: 'follow' } as never);
  return { run, pending, slot1 };
}

async function notice(t: Tab, run: LoginRun, n: number): Promise<FollowNotice> {
  const { id } = followSlot(run.params.followKey as Uint8Array, n);
  return decryptRelayValue(run.params.relayKey as Uint8Array, id, await t.browser.backend.takeRelay(id), isFollowNotice);
}
/** Whether a notice was ever written in slot `n` (without taking it). */
const written = (t: Tab, run: LoginRun, n: number): boolean => t.browser.backend.relay.has(followSlot(run.params.followKey as Uint8Array, n).id);
/**
 * The kinds of every notice of a sign-in that ended with its last word, in slot order (taken): waits for the last word
 * (it is written after the sign-in is reported), then a moment more for anything that should not follow it.
 */
async function notices(t: Tab, run: LoginRun): Promise<string[]> {
  const out: string[] = [];
  for (let n = 2; n <= 12; n += 2) {
    if (!written(t, run, n)) {
      if (out.at(-1) === 'done' || out.at(-1) === 'stop') break;
      await until(() => written(t, run, n), `slot ${n}`);
    }
    out.push((await notice(t, run, n)).t);
  }
  await sleepReal(20);
  for (let n = 2 + 2 * out.length; n <= 12; n += 2) expect(written(t, run, n), `slot ${n}`).toBe(false);
  return out;
}

/** Waits (real time, bounded) until `ok`: the order a test pins, never a guess at the machine's speed. */
const until = async (ok: () => boolean, what: string): Promise<void> => {
  const end = Date.now() + 4_000;
  while (!ok()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleepReal(2);
  }
};

/** `until` for a check that reads the store. */
const untilAsync = async (ok: () => Promise<boolean>, what: string): Promise<void> => {
  const end = Date.now() + 4_000;
  while (!(await ok())) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleepReal(2);
  }
};
const WORD_KEY = memberLinkKey(ENV.signer, APP_ID, SCOPE, hex(G));

type Session = { sealedEmail: string | null; emailArriving?: Promise<void> | null; path: string };
const session = (t: Tab) => (t.vault as unknown as { session: Session | null }).session;
const loginBody = (t: Tab) => t.browser.backend.calls.filter((c) => c.path === '/v1/login').at(-1)?.body as Record<string, unknown> | undefined;
const result = (reply: { result?: unknown }) => reply.result as { addresses: unknown; timings: Record<string, number> };
/** `get_identity` reads of `who` so far, on one endpoint or all. */
const identityReads = (b: Browser, who: { provider: string; sub: string }, endpoint?: string) =>
  b.backend.rpcCalls.filter((c) => {
    if (c.params.method_name !== 'get_identity' || (endpoint && c.endpoint !== endpoint)) return false;
    const args = JSON.parse(fromUtf8(base64Decode(c.params.args_base64 as string))) as { provider: string; sub: string };
    return args.provider === who.provider && args.sub === who.sub;
  }).length;
const accountReads = (b: Browser) => b.backend.rpcCalls.filter((c) => c.params.method_name === 'get_account').length;
const isIdentityRead = (body: { params: Record<string, unknown> }, who: { provider: string; sub: string }) => {
  if (body.params.method_name !== 'get_identity') return false;
  const args = JSON.parse(fromUtf8(base64Decode(body.params.args_base64 as string))) as { provider: string; sub: string };
  return args.provider === who.provider && args.sub === who.sub;
};

describe('who goes ahead', () => {
  it('a returning Google user whose own opened wallet both providers confirm: /v1/login is sent, the window is let go and the sign-in finishes, all with google-match still unanswered', { retry: 0 }, async () => {
    const b = browser();
    const match = holdMatch(b);
    const marks: string[] = [];
    const t = await tab(b, { marks });
    const { run, pending, token } = await start(t, {}, { leaveFirst: true });
    const reply = await pending;
    expect(reply.error).toBeUndefined();
    // The Google identity's own wallet, with no link attached.
    expect(result(reply).addresses).toEqual(addressesOf(pathOf(G)));
    expect(session(t)?.path).toBe(pathOf(G));
    expect(loginBody(t)).not.toHaveProperty('linkJwt');
    // The match was asked for, once, in the background: the same request as the awaited one except `link: false`.
    expect(b.backend.matchCalls).toHaveLength(1);
    const sent = b.backend.matchCalls[0]!;
    expect(Object.keys(sent).sort()).toEqual(['accessToken', 'commitment', 'googleIdToken', 'link', 'pk']);
    expect(sent).toMatchObject({ link: false, accessToken: ACCESS, googleIdToken: token });
    // The window: `leave` at the chain step, then the last word; nothing else, ever.
    expect(await notices(t, run)).toEqual(['leave', 'done']);
    expect(marks).toEqual(expect.arrayContaining([LATE_MATCH_MARKS.asked, LATE_MATCH_MARKS.ahead]));
    expect(marks).not.toContain(LATE_MATCH_MARKS.waited);
    expect(marks).not.toContain(LATE_MATCH_MARKS.late);
    // D1010: a sign-in that goes ahead has no reason to mark.
    expect(marks.filter((m) => m.startsWith('hana-match:why-'))).toEqual([]);
    // Still unanswered: the session has no address yet, and its readers know one is on its way.
    expect(session(t)?.sealedEmail).toBeNull();
    expect(session(t)?.emailArriving).toBeInstanceOf(Promise);
    match.release();
    await until(() => session(t)?.sealedEmail === SEALED, 'the late sealed address');
    await until(() => !session(t)?.emailArriving, 'the wait to clear');
    expect(marks).toContain(LATE_MATCH_MARKS.late);
    expect(marks).not.toContain(LATE_MATCH_MARKS.disagreed);
    // The late answer wrote no notice.
    await sleepReal(20);
    expect(written(t, run, 6)).toBe(false);
  });

  it('the `leave` notice is written while both google-match and /v1/login are unanswered', { retry: 0 }, async () => {
    const b = browser();
    const match = holdMatch(b);
    const hold = holdLogin(b);
    const t = await tab(b);
    const { run, pending } = await start(t);
    await hold.seen;
    expect(await notice(t, run, 2)).toEqual({ t: 'leave', banners: [] });
    hold.release();
    expect((await pending).error).toBeUndefined();
    match.release();
  });

  it('the popups’ own format (slot 1 written first, `access: "follow"`): the same, with slot 1’s access token', { retry: 0 }, async () => {
    const b = browser();
    const match = holdMatch(b);
    const t = await tab(b);
    const { pending } = await startFollow(t);
    expect((await pending).error).toBeUndefined();
    await match.seen;
    expect(b.backend.matchCalls.map((c) => [c.link, c.accessToken])).toEqual([[false, ACCESS]]);
    match.release();
    await until(() => session(t)?.sealedEmail === SEALED, 'the late sealed address');
  });

  it('timings: `standing` is the wait for the two providers, inside `verify`; `matchLate` the background match when it answered first; the stages still add up', { retry: 0 }, async () => {
    const b = browser();
    const marks: string[] = [];
    const hold = holdLogin(b);
    const t = await tab(b, { marks });
    const { pending } = await start(t);
    await hold.seen;
    await until(() => marks.includes(LATE_MATCH_MARKS.late), 'the late match');
    hold.release();
    const reply = await pending;
    const timings = result(reply).timings;
    expect(timings.standing).toBeGreaterThanOrEqual(0);
    expect(timings.matchLate).toBeGreaterThanOrEqual(0);
    expect(timings.standing!).toBeLessThanOrEqual(timings.verify!);
    for (const k of Object.keys(timings)) expect([...LOGIN_TIMING_STAGES, ...LOGIN_TIMING_DETAILS]).toContain(k);
    const client = new Set(['open', 'wait', 'port']);
    expect(Math.abs(stageSum(timings, LOGIN_TIMING_STAGES.filter((s) => !client.has(s))) - timings.vault!)).toBeLessThan(0.001);
    // The address arrived before the key: the session has it at once, with nothing left to wait for.
    expect(session(t)?.sealedEmail).toBe(SEALED);
    expect(session(t)?.emailArriving ?? null).toBeNull();
  });

  it('the reads it makes: with instant sign-in off, one `get_identity` more on each provider and nothing else; nothing at all with the switch off', async () => {
    const count = async (app: Record<string, unknown>) => {
      const b = browser({ app });
      const t = await tab(b);
      const { pending } = await start(t);
      expect((await pending).error).toBeUndefined();
      await persisted(t);
      await until(() => session(t)?.sealedEmail === SEALED, 'the sealed address');
      return { primary: identityReads(b, G, ENV.rpc), second: identityReads(b, G, RPC_FALLBACK), all: b.backend.rpcCalls.filter((c) => c.params.method_name === 'get_identity').length };
    };
    const off = await count({ lateMatch: false });
    const on = await count({});
    expect(off.second).toBe(0);
    expect(on).toEqual({ primary: off.primary + 1, second: 1, all: off.all + 2 });
  });
});

/** D1010: the reasons marked for a wait, in order (each sign-in that waits has exactly one; one that goes ahead none). */
const whyOf = (marks: string[]): string[] => marks.filter((m) => m.startsWith('hana-match:why-'));
const WHY = LATE_MATCH_WHY_MARKS;

describe('the reasons a wait is marked with (D1010)', () => {
  it('are fixed names beside hana-match:*, one per reason, and say nothing else', () => {
    expect(Object.isFrozen(LATE_MATCH_WHY_MARKS)).toBe(true);
    const names = Object.values(LATE_MATCH_WHY_MARKS);
    expect(new Set(names).size).toBe(names.length);
    for (const name of names) expect(name).toMatch(/^hana-match:why-[a-z]+(-[a-z]+)*$/u);
    expect(Object.keys(LATE_MATCH_WHY_MARKS).sort()).toEqual(
      [
        ...['aborted', 'disagree', 'malformed', 'notOpened', 'notOwn', 'notPlain', 'oneProvider', 'otherIdentity', 'pinOtherRoot', 'pinUnknown', 'slow', 'switchedOff', 'unreadPrimary', 'unreadSecond'],
        // D1043 (member-ahead.test.ts).
        ...['accountDisagree', 'accountMalformed', 'accountMismatch', 'accountUnread', 'memberNotice', 'memberRetiring', 'memberRoot', 'memberWord', 'wordUnwritten'],
      ].sort(),
    );
  });
});

describe('everyone else waits for google-match exactly as before', () => {
  /** The sign-in up to its awaited match (held): nothing was sent to the API, and the request says `link: true`. */
  async function waits(b: Browser, o: { payload?: Record<string, unknown>; env?: HanaEnv; marks?: string[]; watch?: Partial<PopupWatch> } = {}) {
    const match = holdMatch(b);
    const marks = o.marks ?? [];
    const t = await tab(b, { marks, ...(o.env ? { env: o.env } : {}), ...(o.watch ? { watch: o.watch } : {}) });
    const { run, pending } = await start(t, o.payload ?? {});
    await match.seen;
    expect(b.backend.matchCalls).toHaveLength(1);
    expect(b.backend.matchCalls[0]!.link).toBe(true);
    expect(b.backend.count('/v1/login')).toBe(0);
    expect(written(t, run, 2)).toBe(false);
    expect(marks).not.toContain(LATE_MATCH_MARKS.ahead);
    return { t, run, pending, match, marks };
  }
  /** After the release: the sign-in ends as it did before D995, and the match was never asked a second time. */
  async function finishes(b: Browser, w: Awaited<ReturnType<typeof waits>>, path: string) {
    w.match.release();
    const reply = await w.pending;
    expect(reply.error).toBeUndefined();
    expect(result(reply).addresses).toEqual(addressesOf(path));
    expect(b.backend.matchCalls.map((c) => c.link)).toEqual([true]);
    // The awaited match brought the address before the session existed: nothing is "on its way".
    expect(session(w.t)?.sealedEmail).toBe(SEALED);
    expect(session(w.t)?.emailArriving ?? null).toBeNull();
  }
  const liar = (b: Browser, endpoint: string, over: Record<string, unknown> | ((honest: Record<string, unknown>) => unknown)) =>
    b.backend.viewLies.set(endpoint, (method, args) => {
      if (method !== 'get_identity' || args.provider !== G.provider || args.sub !== G.sub) return undefined;
      const honest = b.backend.identityView(G.provider, G.sub);
      return typeof over === 'function' ? over(honest) : { ...honest, ...over };
    });

  it('a first-ever user (no wallet yet: `opened: false` on both)', { retry: 0 }, async () => {
    const b = browser({ fresh: true });
    const w = await waits(b);
    expect(w.marks).toEqual(expect.arrayContaining([LATE_MATCH_MARKS.asked, LATE_MATCH_MARKS.waited]));
    expect(whyOf(w.marks)).toEqual([WHY.notOpened]);
    await finishes(b, w, pathOf(G));
  });

  for (const [name, endpoint] of [['the first', ENV.rpc], ['the second', RPC_FALLBACK]] as const) {
    it(`an opened wallet that ${name} provider says is not opened`, { retry: 0 }, async () => {
      const b = browser();
      liar(b, endpoint, { opened: false });
      const w = await waits(b);
      expect(whyOf(w.marks)).toEqual([WHY.notOpened]);
      await finishes(b, w, pathOf(G));
    });

    it(`a wallet that only ${name} provider says is opened (one lying or stale provider is never enough)`, { retry: 0 }, async () => {
      const b = browser({ fresh: true });
      liar(b, endpoint, { opened: true });
      const w = await waits(b);
      expect(whyOf(w.marks)).toEqual([WHY.notOpened]);
      await finishes(b, w, pathOf(G));
    });

    it(`${name} provider answering with another account epoch (the two disagree)`, { retry: 0 }, async () => {
      const b = browser();
      liar(b, endpoint, { account_epoch: 7 });
      const w = await waits(b);
      expect(whyOf(w.marks)).toEqual([WHY.disagree]);
      await finishes(b, w, pathOf(G));
    });
  }

  // One answer per test: four sign-ins in one test ran past vitest's 5 s on a loaded machine.
  for (const malformed of [{ opened: true }, null, { key: hex(G), status: 'own', opened: 'yes', account_epoch: 0 }, { key: hex(G), status: 'own', opened: true, account_epoch: 0, root: E }]) {
    it(`the second provider answering something that is not a get_identity answer: ${JSON.stringify(malformed)}`, { retry: 0 }, async () => {
      const b = browser();
      liar(b, RPC_FALLBACK, () => malformed);
      const w = await waits(b);
      expect(whyOf(w.marks)).toEqual([WHY.malformed]);
      await finishes(b, w, pathOf(G));
    });
  }

  it('the second provider answering for another identity', { retry: 0 }, async () => {
    const b = browser();
    liar(b, RPC_FALLBACK, { key: hex(E) });
    const w = await waits(b);
      expect(whyOf(w.marks)).toEqual([WHY.otherIdentity]);
      await finishes(b, w, pathOf(G));
  });

  it('the second provider down', { retry: 0 }, async () => {
    const b = browser();
    b.backend.rpcDown.add(RPC_FALLBACK);
    const w = await waits(b);
      expect(whyOf(w.marks)).toEqual([WHY.unreadSecond]);
      await finishes(b, w, pathOf(G));
  });

  it('the first provider failing the standing read (D1010 names the provider that could not be read)', { retry: 0 }, async () => {
    const b = browser();
    // Down for this identity's read until the match is asked (a retry of the read fails too); up again for the path's own read.
    let down = true;
    let failed = 0;
    b.backend.rpcGate = (body, endpoint) => (down && endpoint !== RPC_FALLBACK && isIdentityRead(body, G) ? (failed++, Promise.reject(new TypeError('Failed to fetch'))) : undefined);
    const w = await waits(b);
    down = false;
    expect(failed).toBeGreaterThan(0);
    expect(whyOf(w.marks)).toEqual([WHY.unreadPrimary]);
    await finishes(b, w, pathOf(G));
  });

  it('a sign-in cancelled while the providers are asked: marked `aborted`, it ends cancelled as before, and google-match is never reached (the fake issuer ignores the abort signal, so a request would be seen)', { retry: 0 }, async () => {
    const b = browser();
    const gate = new Promise<void>(() => undefined);
    b.backend.rpcGate = (body) => (isIdentityRead(body, G) ? gate : undefined);
    const marks: string[] = [];
    const t = await tab(b, { marks, watch: { standingGraceMs: 60_000 } });
    const { pending } = await start(t);
    await until(() => marks.includes(LATE_MATCH_MARKS.asked), 'the standing read');
    expect((await t.request('hana_cancelLogin')).error).toBeUndefined();
    expect((await pending).error).toMatchObject({ code: 'login_cancelled' });
    expect(whyOf(marks)).toEqual([WHY.aborted]);
    await sleepReal(30);
    // Not left to `fetch` honouring an aborted signal: the request is not made at all.
    expect(b.backend.matchCalls).toEqual([]);
    expect(marks).not.toContain(LATE_MATCH_MARKS.waited);
    expect(b.backend.count('/v1/login')).toBe(0);
  });

  it('the second provider not answering: the wait ends 300 ms past slot 1’s read, never later', { retry: 0 }, async () => {
    expect(STANDING_GRACE_MS).toBe(300);
    expect(POPUP_WATCH.standingGraceMs).toBe(STANDING_GRACE_MS);
    const b = browser();
    b.backend.rpcHang.add(RPC_FALLBACK);
    const match = holdMatch(b);
    const marks: string[] = [];
    const t = await tab(b, { marks });
    const { pending } = await start(t);
    // No slot 1 to read (the access token came beside the ID token): the grace runs from the token's check.
    await until(() => b.timers.dueAt().includes(b.timers.now + TEST_STANDING_GRACE_MS), 'the grace timer');
    expect(b.backend.matchCalls).toEqual([]);
    expect(b.backend.count('/v1/login')).toBe(0);
    b.timers.advance(TEST_STANDING_GRACE_MS);
    await match.seen;
    expect(b.backend.matchCalls.map((c) => c.link)).toEqual([true]);
    expect(b.backend.count('/v1/login')).toBe(0);
    expect(marks).toContain(LATE_MATCH_MARKS.waited);
    expect(whyOf(marks)).toEqual([WHY.slow]);
    match.release();
    expect((await pending).error).toBeUndefined();
    expect(session(t)?.sealedEmail).toBe(SEALED);
  });

  it('an active member of another wallet (its notice words itself from the match’s answer)', { retry: 0 }, async () => {
    const b = browser();
    b.backend.opened.delete(hex(G));
    b.backend.opened.add(hex(E));
    b.backend.link(E, G, { auto: true });
    b.backend.googleMatch = () => ({ decision: 'linked', googleHosted: true, linkable: false, sealedEmail: SEALED });
    const w = await waits(b);
    expect(whyOf(w.marks)).toEqual([WHY.notOwn]);
    await finishes(b, w, pathOf(E));
  });

  it('a pending member (the waiting-link screens)', { retry: 0 }, async () => {
    const b = browser();
    b.backend.opened.delete(hex(G));
    b.backend.opened.add(hex(E));
    b.backend.link(E, G, { active: false, effectiveAtMs: START_MS + 24 * 3_600_000 });
    b.backend.googleMatch = () => ({ decision: 'pending', googleHosted: true, linkable: false });
    const w = await waits(b);
    expect(whyOf(w.marks)).toEqual([WHY.notOwn]);
    w.match.release();
    expect((await w.pending).error).toMatchObject({ code: 'link_pending' });
    expect(b.backend.matchCalls.map((c) => c.link)).toEqual([true]);
    expect(b.backend.count('/v1/login')).toBe(0);
  });

  it('a `caseB` proof (the sign-in asks to add an email to the wallet): the match is awaited with `link: true` and its ticket', { retry: 0 }, async () => {
    const b = browser();
    const ticket = 'T'.repeat(43);
    const w = await waits(b, { payload: { caseB: { linkTicket: ticket, emailSub: EMAIL_SUB } } });
    expect(b.backend.matchCalls[0]).toMatchObject({ link: true, linkTicket: ticket });
    // Nothing was even asked of the providers for it.
    expect(w.marks).not.toContain(LATE_MATCH_MARKS.asked);
    expect(whyOf(w.marks)).toEqual([WHY.notPlain]);
    expect(identityReads(b, G, RPC_FALLBACK)).toBe(0);
    w.match.release();
    expect((await w.pending).error).toBeUndefined();
  });

  it('an env with one NEAR provider: nothing is asked, and the match is awaited', { retry: 0 }, async () => {
    const b = browser();
    const w = await waits(b, { env: EMAIL_ENV });
    expect(w.marks).not.toContain(LATE_MATCH_MARKS.asked);
    expect(whyOf(w.marks)).toEqual([WHY.oneProvider]);
    expect(identityReads(b, G, RPC_FALLBACK)).toBe(0);
    await finishes(b, w, pathOf(G));
  });

  it('an email sign-in: no google-match at all, and nothing asked', async () => {
    const b = browser();
    b.backend.opened.add(hex(E));
    const marks: string[] = [];
    const t = await tab(b, { marks });
    const pending = t.request('hana_login');
    const run = await popupHello(t);
    await b.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { idToken: await issuer.token(emailClaims(run.params, {}, b.timers.now)) });
    const reply = await pending;
    expect(reply.error).toBeUndefined();
    expect(result(reply).addresses).toEqual(addressesOf(pathOf(E)));
    expect(b.backend.matchCalls).toEqual([]);
    expect(marks.filter((m) => m.startsWith('hana-match:'))).toEqual([]);
  });

  /** A record store whose pin reads fail or hang (the device's pin can't be read). */
  function stuckPins(b: Browser, how: 'hang' | 'fail') {
    b.openStore = async () => {
      const store = await openRecordStore(b.idb);
      return { ...store, get: (key: string) => (!key.startsWith('pin|') ? store.get(key) : how === 'hang' ? new Promise<never>(() => undefined) : Promise.reject(new Error('blocked'))) };
    };
  }
  for (const how of ['fail', 'hang'] as const) {
    // Its own limit: the hung read is waited out in real time (the pin read limit, 2 s), so a slow machine has little of
    // vitest’s default 5 s left for the sign-in around it. The wait is what is tested.
    it(`a device pin that can’t be read (${how}): it can’t be told whether it names another root`, { retry: 0, timeout: 15_000 }, async () => {
      const b = browser();
      stuckPins(b, how);
      const w = await waits(b);
      expect(whyOf(w.marks)).toEqual([WHY.pinUnknown]);
      await finishes(b, w, pathOf(G));
    });
  }

  it('a device pin that names another root (this identity opened a shared wallet here before; the chain now says own): D263’s question, as before', { retry: 0 }, async () => {
    const b = browser();
    // First, G as an active member of E's wallet: the sign-in pins E's root for G on this device.
    b.backend.opened.delete(hex(G));
    b.backend.opened.add(hex(E));
    b.backend.link(E, G, { auto: true });
    b.backend.googleMatch = () => ({ decision: 'linked', googleHosted: true, linkable: false, sealedEmail: SEALED });
    const marks: string[] = [];
    const t = await tab(b, { marks });
    const first = await start(t);
    expect(result(await first.pending).addresses).toEqual(addressesOf(pathOf(E)));
    await persisted(t);
    // Then the chain says G is on its own, with an opened wallet (both providers agree).
    b.backend.accounts.clear();
    b.backend.opened.add(hex(G));
    const match = holdMatch(b);
    const second = await start(t);
    await match.seen;
    expect(b.backend.matchCalls.at(-1)!.link).toBe(true);
    expect(b.backend.count('/v1/login')).toBe(1);
    // The first sign-in waited as a member (`notOwn`); this one because of the pin, though both providers now say own and opened.
    expect(whyOf(marks)).toEqual([WHY.notOwn, WHY.pinOtherRoot]);
    const fallbackBefore = identityReads(b, G, RPC_FALLBACK);
    match.release();
    // D263's own rule then decides, as before D995: the changed path is confirmed on each provider alone before it
    // is opened (`checkPin`), and no early banners read was begun for it (the pin named another root).
    const reply = await second.pending;
    expect(reply.error).toBeUndefined();
    expect(result(reply).addresses).toEqual(addressesOf(pathOf(G)));
    expect(identityReads(b, G, RPC_FALLBACK)).toBeGreaterThan(fallbackBefore);
    expect(b.backend.matchCalls.at(-1)!.link).toBe(true);
  });

  // One case per test: four sign-ins each (eight in one test ran past vitest's 5 s on a loaded machine).
  const pinReads = async (app: Record<string, unknown>, hosted: boolean) => {
    const b = browser({ app });
    b.backend.opened.delete(hex(G));
    b.backend.opened.add(hex(E));
    b.backend.link(E, G, { auto: true });
    b.backend.googleMatch = () => ({ decision: 'linked', googleHosted: hosted, linkable: false, sealedEmail: SEALED });
    const t = await tab(b);
    const first = await start(t);
    if (!hosted) {
      // The member's notice (`chosen`, worded by the match): "keep".
      await until(() => written(t, first.run, 2), 'slot 2');
      const a = followSlot(first.run.params.followKey as Uint8Array, 3);
      b.backend.writeRelayValue(a.id, await encryptRelayPayload(first.run.params.relayKey as Uint8Array, a.id, { choice: 'keep' } as RelayPayload));
    }
    expect(result(await first.pending).addresses).toEqual(addressesOf(pathOf(E)));
    await persisted(t);
    // The word's own write (in the background, after the pin's): a Google-hosted automatic link is remembered
    // (`silent`), which the next sign-in reads; any other remembers nothing, so there is no write to wait for.
    if (hosted) await untilAsync(async () => parseMemberWord(await (await openRecordStore(b.idb)).get(WORD_KEY)) !== null, 'the remembered word');
    b.backend.accounts.clear();
    b.backend.opened.add(hex(G));
    const match = holdMatch(b);
    const before = accountReads(b);
    const second = await start(t);
    await match.seen;
    await sleepReal(30);
    const begun = accountReads(b) - before;
    match.release();
    expect((await second.pending).error).toBeUndefined();
    return begun;
  };

  it('a device pin that names another root, a word remembered for it: no banners read is begun for the own path (exactly one `get_account` more than with the switch off: the member rule’s)', { retry: 0 }, async () => {
    // D1043: the first sign-in remembered a word for that root, so the second asks each provider alone for the account
    // (the member rule): exactly one `get_account` more than with the switch off (the second provider's; the first
    // provider's is the one the sign-in made before). None is a banners read for the own path.
    expect(await pinReads({}, true)).toBe((await pinReads({ lateMatch: false }, true)) + 1);
  });

  it('a device pin that names another root, nothing remembered: no banners read is begun for the own path (not one `get_account` more than with the switch off)', { retry: 0 }, async () => {
    // With nothing remembered (the match judged the automatic link not silent): not one more, as before D1043.
    expect(await pinReads({}, false)).toBe(await pinReads({ lateMatch: false }, false));
  });

  it('every read counted, with instant sign-in off: a sign-in that went ahead makes the two `get_identity` more and nothing else; so does one that asked and then waited (cut A: the banners read begun at the token is the one it uses after the wait, not one more)', { retry: 0 }, async () => {
    const count = async (fresh: boolean, app: Record<string, unknown>) => {
      // `fresh`: a first-time Google user: both providers say no wallet, so the sign-in waits for the match as before.
      const b = browser({ fresh, app });
      const marks: string[] = [];
      const t = await tab(b, { marks });
      const { pending } = await start(t);
      expect((await pending).error).toBeUndefined();
      await persisted(t);
      await until(() => session(t)?.sealedEmail === SEALED, 'the sealed address');
      await sleepReal(30);
      expect(marks.includes(LATE_MATCH_MARKS.ahead)).toBe(!fresh && app.lateMatch !== false);
      expect(b.backend.matchCalls.map((c) => c.link)).toEqual([app.lateMatch === false || fresh]);
      return { account: accountReads(b), identity: identityReads(b, G), total: b.backend.rpcCalls.length };
    };
    for (const fresh of [false, true]) {
      const off = await count(fresh, { lateMatch: false });
      const on = await count(fresh, {});
      expect({ account: on.account - off.account, identity: on.identity - off.identity, total: on.total - off.total }, fresh ? 'waited' : 'ahead').toEqual({ account: 0, identity: 2, total: 2 });
    }
  });

  it('D994’s `accessRead` and `matchRtt` are the awaited match’s: a sign-in that waited reports both; one that went ahead reports neither (its match is `matchLate`)', { retry: 0 }, async () => {
    for (const fresh of [false, true]) {
      const b = browser({ fresh });
      const t = await tab(b);
      const { pending } = await startFollow(t);
      const reply = await pending;
      expect(reply.error, String(fresh)).toBeUndefined();
      const { timings } = result(reply);
      expect(['accessRead' in timings, 'matchRtt' in timings, 'standing' in timings], fresh ? 'waited' : 'ahead').toEqual([fresh, fresh, true]);
    }
  });

  it('N3: a provider that answers after the wait ended changes nothing for that sign-in (never switched mid-flight)', { retry: 0 }, async () => {
    const b = browser();
    // The second provider's read of the identity is held; the grace (kept on the test's clock) then runs out.
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    let asked = false;
    b.backend.rpcGate = (body, endpoint) => {
      if (endpoint !== RPC_FALLBACK || !isIdentityRead(body, G)) return undefined;
      asked = true;
      return gate;
    };
    const match = holdMatch(b);
    const marks: string[] = [];
    const t = await tab(b, { marks, watch: { standingGraceMs: 60_000 } });
    const { pending } = await start(t);
    await until(() => asked && b.timers.dueAt().includes(b.timers.now + 60_000), 'the grace timer');
    // Still waiting for the providers: nothing was sent to the issuer or the API.
    expect(b.backend.matchCalls).toEqual([]);
    expect(b.backend.count('/v1/login')).toBe(0);
    b.timers.advance(60_000);
    await match.seen;
    expect(b.backend.matchCalls.map((c) => c.link)).toEqual([true]);
    // Now the provider answers "own, opened": too late.
    open();
    await sleepReal(30);
    expect(b.backend.count('/v1/login')).toBe(0);
    expect(marks).not.toContain(LATE_MATCH_MARKS.ahead);
    expect(whyOf(marks)).toEqual([WHY.slow]);
    match.release();
    expect((await pending).error).toBeUndefined();
    expect(b.backend.matchCalls.map((c) => c.link)).toEqual([true]);
  });

  it('the grace starts only once slot 1 was read, and the awaited match starts no later than slot 1’s read plus the grace (a first-time user whose providers never answer)', { retry: 0 }, async () => {
    const b = browser({ fresh: true });
    // Neither provider answers the standing's reads (nor the path's own read, which the match comes before anyway).
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    b.backend.rpcGate = (body) => (isIdentityRead(body, G) ? gate : undefined);
    const match = holdMatch(b);
    const marks: string[] = [];
    const t = await tab(b, { marks });
    const before = new Set(b.timers.dueAt());
    const { pending, slot1 } = await startFollow(t, { first: null });
    // The ID token is in, slot 1 is not: no grace timer yet, and nothing sent.
    await until(() => marks.includes(LATE_MATCH_MARKS.asked), 'the standing read');
    await sleepReal(20);
    expect(b.timers.dueAt().filter((at) => !before.has(at))).not.toContain(b.timers.now + TEST_STANDING_GRACE_MS);
    expect(b.backend.matchCalls).toEqual([]);
    await slot1();
    await until(() => b.timers.dueAt().includes(b.timers.now + TEST_STANDING_GRACE_MS), 'the grace timer');
    expect(b.backend.matchCalls).toEqual([]);
    // One tick short of the grace: still waiting. At the grace: the awaited match, with slot 1's access token.
    b.timers.advance(TEST_STANDING_GRACE_MS - 1);
    await sleepReal(20);
    expect(b.backend.matchCalls).toEqual([]);
    b.timers.advance(1);
    await match.seen;
    expect(b.backend.matchCalls.map((c) => [c.link, c.accessToken])).toEqual([[true, ACCESS]]);
    expect(marks).toContain(LATE_MATCH_MARKS.waited);
    open();
    match.release();
    expect((await pending).error).toBeUndefined();
    expect(b.backend.matchCalls).toHaveLength(1);
  });

  it('a first-time user whose providers answer at once never waits for the grace: the awaited match starts on their answer', { retry: 0 }, async () => {
    const b = browser({ fresh: true });
    const match = holdMatch(b);
    // A grace on the test's clock that is never advanced: only the providers' answer can end the wait.
    const t = await tab(b, { watch: { standingGraceMs: 60_000 } });
    const { pending } = await start(t);
    await match.seen;
    expect(b.backend.matchCalls.map((c) => c.link)).toEqual([true]);
    match.release();
    expect((await pending).error).toBeUndefined();
  });
});

describe('the late answer', () => {
  /** A returning user's sign-in that went ahead, with google-match answering `answer` once released. */
  async function ahead(answer: () => Record<string, unknown> | Response | Promise<Record<string, unknown> | Response>, o: { hold?: boolean; marks?: string[]; app?: Record<string, unknown> } = {}) {
    const b = browser(o.app ? { app: o.app } : {});
    b.backend.googleMatch = answer;
    const match = o.hold ? holdMatch(b) : null;
    const marks = o.marks ?? [];
    const t = await tab(b, { marks });
    const s = await start(t, {}, { leaveFirst: true });
    return { b, t, ...s, match, marks };
  }
  const mintBodies = (b: Browser) => b.backend.calls.filter((c) => c.path === '/v1/identity/token').map((c) => c.body as Record<string, unknown>);

  for (const decision of ['none', 'linked', 'pending', 'unlinked', 'both_wallets', 'case_b'] as const) {
    it(`\`${decision}\`: nothing to say; the sealed address is attached; no notice, no link`, { retry: 0 }, async () => {
      const marks: string[] = [];
      const { b, t, run, pending } = await ahead(() => ({ decision, googleHosted: true, linkable: false, sealedEmail: SEALED }), { marks });
      const reply = await pending;
      expect(reply.error).toBeUndefined();
      expect(result(reply).addresses).toEqual(addressesOf(pathOf(G)));
      await until(() => session(t)?.sealedEmail === SEALED, 'the sealed address');
      expect(loginBody(t)).not.toHaveProperty('linkJwt');
      expect(b.backend.matchCalls.map((c) => c.link)).toEqual([false]);
      expect(await notices(t, run)).toEqual(['leave', 'done']);
      expect(marks).toContain(LATE_MATCH_MARKS.late);
      expect(marks).not.toContain(LATE_MATCH_MARKS.disagreed);
    });
  }

  it('a token in the late answer is never used: `case_a` with a valid link token signs in to the Google identity’s own wallet, shows nothing, links nothing', { retry: 0 }, async () => {
    const b = browser();
    b.backend.opened.add(hex(E));
    const marks: string[] = [];
    const t = await tab(b, { marks });
    const hold = holdLogin(b);
    const pending = t.request('hana_login', { method: 'google' });
    const run = await popupHello(t);
    // A link token as the issuer would mint for case A, valid for this very session: used, it would join G to E.
    const sessionOf = { signer: ENV.signer, scopeId: SCOPE, sessionPublicKey: run.params.sessionPublicKey as Uint8Array, expiresAtMs: run.params.expiresAtMs as number, keyIndex: run.params.keyIndex as number, maxUses: run.params.maxUses as number, salt: run.params.salt as Uint8Array };
    const nonce = autoLinkNonce({ signer: ENV.signer, scopeId: SCOPE, sessionHash: sessionHashOf(sessionOf), sessionIk: ik(G), join: 1, joinerIk: ik(G), targetRootIk: ik(E), targetEpoch: 0, immediate: true });
    const emailToken = await issuer.token(emailClaims(run.params, { nonce }, b.timers.now));
    b.backend.googleMatch = () => ({ decision: 'case_a', googleHosted: true, linkable: true, emailToken, linkImmediate: true, sealedEmail: SEALED });
    await b.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { idToken: await g.token(tokenClaims(run.params, {}, b.timers.now)), accessToken: ACCESS } as never);
    await hold.seen;
    // The answer is in before the key: it still changes nothing.
    await until(() => marks.includes(LATE_MATCH_MARKS.late), 'the late answer');
    expect(marks).toContain(LATE_MATCH_MARKS.disagreed);
    hold.release();
    const reply = await pending;
    expect(reply.error).toBeUndefined();
    expect(result(reply).addresses).toEqual(addressesOf(pathOf(G)));
    expect(session(t)?.path).toBe(pathOf(G));
    for (const c of b.backend.calls.filter((x) => x.path === '/v1/login')) expect(c.body).not.toHaveProperty('linkJwt');
    expect(JSON.stringify(b.backend.calls.map((c) => c.body ?? null))).not.toContain(emailToken.slice(0, 40));
    expect(b.backend.accountOf(hex(G))).toBeNull();
    expect(await notices(t, run)).toEqual(['leave', 'done']);
    // The address still came with it.
    expect(session(t)?.sealedEmail).toBe(SEALED);
  });

  it('`case_a` with a code challenge (not Google-hosted): no code screen, no notice; the sign-in carries on', { retry: 0 }, async () => {
    const marks: string[] = [];
    const { t, run, pending } = await ahead(() => ({ decision: 'case_a', googleHosted: false, linkable: true, challenge: { challengeId: 'c'.repeat(43), expiresAtMs: START_MS + 600_000, to: 'w…@corp.example' } }), { marks });
    const reply = await pending;
    expect(reply.error).toBeUndefined();
    expect(result(reply).addresses).toEqual(addressesOf(pathOf(G)));
    await until(() => marks.includes(LATE_MATCH_MARKS.disagreed), 'the disagreement mark');
    expect(await notices(t, run)).toEqual(['leave', 'done']);
  });

  it('an answer after the sign-in was reported: the identity token waits for the address on its way, then carries it; the saved record gets it too', { retry: 0 }, async () => {
    const { b, t, pending, match } = await ahead(() => ({ decision: 'case_b', googleHosted: true, linkable: true, sealedEmail: SEALED }), { hold: true });
    expect((await pending).error).toBeUndefined();
    await persisted(t);
    const minted = t.request('hana_identityToken');
    let settled = false;
    void minted.then(() => (settled = true));
    await sleepReal(40);
    expect(settled).toBe(false);
    expect(mintBodies(b)).toEqual([]);
    match!.release();
    expect((await minted).error).toBeUndefined();
    expect(mintBodies(b).map((m) => m.sealedEmail)).toEqual([SEALED]);
    // A reload unlocks the same session from the record, with the address.
    await until(() => !session(t)?.emailArriving, 'the attach');
    await sleepReal(20);
    const u = await tab(b);
    await until(() => session(u) !== null, 'the unlock');
    expect(session(u)?.sealedEmail).toBe(SEALED);
  });

  it('the on-request sharing sheet waits for it likewise', { retry: 0 }, async () => {
    const { b, t, pending, match } = await ahead(() => ({ decision: 'case_b', googleHosted: true, linkable: true, sealedEmail: SEALED }), { hold: true });
    const STATE = '/v1/identity/email-consent/state';
    b.backend.overrides.set(STATE, () => new Response(JSON.stringify({ setting: 'off', state: 'not_asked', requestId: 'rq' }), { status: 200, headers: { 'content-type': 'application/json' } }));
    expect((await pending).error).toBeUndefined();
    await persisted(t);
    const asked = t.request('hana_requestEmailSharing');
    await sleepReal(40);
    expect(b.backend.count(STATE)).toBe(0);
    match!.release();
    expect((await asked).error).toMatchObject({ code: 'email_sharing_unavailable', data: { reason: 'off' } });
    expect(b.backend.calls.filter((c) => c.path === STATE).map((c) => (c.body as { sealedEmail?: string }).sealedEmail)).toEqual([SEALED]);
  });

  // The match answering after the sign-in is over and its session gone or replaced (PR 279's review): the late address
  // belongs to the session it was sealed for and to nothing else.
  const recordOf = async (b: Browser, t: Tab) => (await (await openRecordStore(b.idb)).get((t.vault as unknown as { recordId: string }).recordId)) as { sessionPk: Uint8Array; sealedEmail?: string } | undefined;

  it('answered after a sign-out: nothing is attached (not to the ended session either), and no record is written', { retry: 0 }, async () => {
    const { b, t, pending, match } = await ahead(() => ({ decision: 'case_b', googleHosted: true, linkable: true, sealedEmail: SEALED }), { hold: true });
    expect((await pending).error).toBeUndefined();
    await persisted(t);
    const ended = session(t)!;
    expect(ended.sealedEmail).toBeFalsy();
    expect(await recordOf(b, t)).toBeDefined();
    expect((await t.request('hana_logout')).error).toBeUndefined();
    expect(session(t)).toBeNull();
    expect(await recordOf(b, t)).toBeUndefined();
    match!.release();
    await until(() => b.backend.matchCalls.length === 1, 'the match');
    await sleepReal(60);
    expect(session(t)).toBeNull();
    expect(ended.sealedEmail).toBeFalsy();
    expect(await recordOf(b, t)).toBeUndefined();
    // A reload finds nothing to unlock.
    const u = await tab(b);
    await sleepReal(30);
    expect(session(u)).toBeNull();
  });

  it('answered after another identity signed in: the new session keeps its own address, in memory and in its record; the replaced session gets nothing', { retry: 0 }, async () => {
    const G2 = { provider: 'google', sub: '220248495921238986421' };
    const OTHER = `se1.${'C'.repeat(60)}`;
    const { b, t, pending, match } = await ahead(() => ({ decision: 'case_b', googleHosted: true, linkable: true, sealedEmail: SEALED }), { hold: true });
    expect((await pending).error).toBeUndefined();
    await persisted(t);
    const replaced = session(t)!;
    // Another Google account signs in in the same tab; its own match answers at once with its own address.
    b.backend.opened.add(hex(G2));
    b.backend.googleMatch = () => ({ decision: 'case_b', googleHosted: true, linkable: true, sealedEmail: OTHER });
    const second = t.request('hana_login', { method: 'google' });
    const run2 = await popupHello(t);
    await b.backend.writeRelay(run2.params.relayId as string, run2.params.relayKey as Uint8Array, { idToken: await g.token(tokenClaims(run2.params, { sub: G2.sub }, b.timers.now)), accessToken: ACCESS } as never);
    expect((await second).error).toBeUndefined();
    await until(() => session(t)?.sealedEmail === OTHER, 'the new session’s own address');
    expect(session(t)?.path).toBe(pathOf(G2));
    await persisted(t);
    await until(() => !session(t)?.emailArriving, 'the new session’s attach');
    // Now the first sign-in's match answers, with the first account's address.
    match!.release();
    await sleepReal(60);
    expect(session(t)?.sealedEmail).toBe(OTHER);
    expect(replaced.sealedEmail).toBeFalsy();
    expect((await recordOf(b, t))?.sealedEmail).toBe(OTHER);
    // A reload unlocks the new session from its record, with its own address.
    const u = await tab(b);
    await until(() => session(u) !== null, 'the unlock');
    expect(session(u)?.path).toBe(pathOf(G2));
    expect(session(u)?.sealedEmail).toBe(OTHER);
  });

  it('the saved record is another session’s by then (another tab’s newer sign-in this tab has not taken up yet): the late address is kept in memory only, never written into that record', { retry: 0 }, async () => {
    const { b, t, pending, match } = await ahead(() => ({ decision: 'case_b', googleHosted: true, linkable: true, sealedEmail: SEALED }), { hold: true });
    expect((await pending).error).toBeUndefined();
    await persisted(t);
    const store = await openRecordStore(b.idb);
    const id = (t.vault as unknown as { recordId: string }).recordId;
    const mine = (await store.get(id)) as { sessionPk: Uint8Array; sealedEmail?: string };
    expect(mine.sealedEmail).toBeUndefined();
    // Another session's record in its place (the same shape, another session key).
    await store.put(id, { ...mine, sessionPk: mine.sessionPk.map((x) => x ^ 0xff) } as never);
    match!.release();
    await until(() => session(t)?.sealedEmail === SEALED, 'the address in memory');
    await until(() => !session(t)?.emailArriving, 'the attach');
    await sleepReal(60);
    expect(((await store.get(id)) as { sealedEmail?: string }).sealedEmail).toBeUndefined();
  });

  // Another tab of the app that takes the session up from its record before the address is saved (PR 279's review).
  type Held = { identity: { token: string } | null; store: { get(key: string): Promise<unknown> }; takeRecordedEmail(held: { sealedEmail: string | null }, sessionPk: Uint8Array): Promise<void>; session: (Session & { sessionPk: Uint8Array }) | null };
  const inner = (t: Tab) => t.vault as unknown as Held;

  it('another tab unlocked before the address was saved: the tab that signed in never takes that tab’s token while its own address is on its way; its first token waits and carries it', { retry: 0 }, async () => {
    const { b, t, pending, match } = await ahead(() => ({ decision: 'case_b', googleHosted: true, linkable: true, sealedEmail: SEALED }), { hold: true });
    expect((await pending).error).toBeUndefined();
    await persisted(t);
    const u = await tab(b);
    await until(() => session(u) !== null, 'the unlock');
    expect(session(u)?.sealedEmail).toBeFalsy();
    // The second tab mints at once: its session has no address and knows of none on its way.
    const other = await u.request('hana_identityToken');
    expect(other.error).toBeUndefined();
    expect(mintBodies(b).map((m) => m.sealedEmail ?? null)).toEqual([null]);
    await sleepReal(30);
    // Its token was broadcast; the tab whose address is arriving did not cache it.
    expect(inner(t).identity).toBeNull();
    const minted = t.request('hana_identityToken');
    let settled = false;
    void minted.then(() => (settled = true));
    await sleepReal(40);
    expect(settled).toBe(false);
    match!.release();
    expect((await minted).error).toBeUndefined();
    expect(mintBodies(b).map((m) => m.sealedEmail ?? null)).toEqual([null, SEALED]);
  });

  it('another tab unlocked before the address was saved: it takes the address from the session’s record at its next token (and for the sharing sheet), without a reload', { retry: 0 }, async () => {
    const { b, t, pending, match } = await ahead(() => ({ decision: 'case_b', googleHosted: true, linkable: true, sealedEmail: SEALED }), { hold: true });
    expect((await pending).error).toBeUndefined();
    await persisted(t);
    const u = await tab(b);
    await until(() => session(u) !== null, 'the unlock');
    const v = await tab(b);
    await until(() => session(v) !== null, 'the third tab’s unlock');
    expect(session(u)?.sealedEmail).toBeFalsy();
    match!.release();
    await until(() => session(t)?.sealedEmail === SEALED, 'the address');
    await until(() => !session(t)?.emailArriving, 'the attach');
    await sleepReal(40);
    expect((await recordOf(b, t))?.sealedEmail).toBe(SEALED);
    expect(session(u)?.sealedEmail).toBeFalsy();
    expect((await u.request('hana_identityToken')).error).toBeUndefined();
    expect(mintBodies(b).map((m) => m.sealedEmail ?? null)).toEqual([SEALED]);
    expect(session(u)?.sealedEmail).toBe(SEALED);
    // The sharing sheet in a third tab reads it likewise.
    const STATE = '/v1/identity/email-consent/state';
    b.backend.overrides.set(STATE, () => new Response(JSON.stringify({ setting: 'off', state: 'not_asked', requestId: 'rq' }), { status: 200, headers: { 'content-type': 'application/json' } }));
    expect((await v.request('hana_requestEmailSharing')).error).toMatchObject({ code: 'email_sharing_unavailable', data: { reason: 'off' } });
    expect(b.backend.calls.filter((c) => c.path === STATE).map((c) => (c.body as { sealedEmail?: string }).sealedEmail)).toEqual([SEALED]);
  });

  it('the record’s address is taken only by its own session, and only when the session has none; a failed read changes nothing', { retry: 0 }, async () => {
    const OTHER = `se1.${'C'.repeat(60)}`;
    const b = browser({ sealed: null });
    const t = await tab(b);
    expect((await (await start(t)).pending).error).toBeUndefined();
    await persisted(t);
    const store = await openRecordStore(b.idb);
    const id = (t.vault as unknown as { recordId: string }).recordId;
    const mine = (await store.get(id)) as { sessionPk: Uint8Array; sealedEmail?: string };
    const s = inner(t).session!;
    expect(s.sealedEmail).toBeFalsy();
    // A read that fails: nothing taken, nothing thrown.
    await store.put(id, { ...mine, sealedEmail: OTHER } as never);
    const own = inner(t).store;
    const get = own.get;
    own.get = () => Promise.reject(new Error('the read failed'));
    await inner(t).takeRecordedEmail(s, s.sessionPk);
    own.get = get;
    expect(s.sealedEmail).toBeFalsy();
    // Another session's record, with an address: never taken.
    await store.put(id, { ...mine, sessionPk: mine.sessionPk.map((x) => x ^ 0xff), sealedEmail: OTHER } as never);
    await inner(t).takeRecordedEmail(s, s.sessionPk);
    expect(s.sealedEmail).toBeFalsy();
    // Not for a session object that is no longer this tab's.
    await store.put(id, { ...mine, sealedEmail: OTHER } as never);
    const gone = { sealedEmail: null as string | null };
    await inner(t).takeRecordedEmail(gone, s.sessionPk);
    expect(gone.sealedEmail).toBeNull();
    // Its own record's: taken; one it already has is kept.
    await inner(t).takeRecordedEmail(s, s.sessionPk);
    expect(s.sealedEmail).toBe(OTHER);
    await store.put(id, { ...mine, sealedEmail: SEALED } as never);
    await inner(t).takeRecordedEmail(s, s.sessionPk);
    expect(s.sealedEmail).toBe(OTHER);
  });

  it('a failed match (the issuer unreachable): the sign-in is untouched; the identity token is minted without an address and never hangs', { retry: 0 }, async () => {
    const { b, t, run, pending } = await ahead(() => {
      throw new TypeError('Failed to fetch');
    });
    const reply = await pending;
    expect(reply.error).toBeUndefined();
    expect(result(reply).addresses).toEqual(addressesOf(pathOf(G)));
    await persisted(t);
    expect((await t.request('hana_identityToken')).error).toBeUndefined();
    expect(mintBodies(b)).toHaveLength(1);
    expect(mintBodies(b)[0]).not.toHaveProperty('sealedEmail');
    expect(session(t)?.sealedEmail).toBeNull();
    expect(b.backend.matchCalls).toHaveLength(1);
    expect(await notices(t, run)).toEqual(['leave', 'done']);
  });

  for (const [name, answer] of [
    ['google_account_mismatch', () => apiError(400, 'google_account_mismatch')],
    ['a refusal', () => apiError(400, 'bad_request')],
    ['a malformed answer', () => ({ decision: 'who knows' })],
  ] as const) {
    it(`${name}: nothing (no consent screen, no retry); the sign-in is untouched`, { retry: 0 }, async () => {
      const { b, t, run, pending } = await ahead(answer as never);
      expect((await pending).error).toBeUndefined();
      await until(() => !session(t)?.emailArriving, 'the late match to end');
      expect(b.backend.matchCalls).toHaveLength(1);
      expect(session(t)?.sealedEmail).toBeNull();
      expect(await notices(t, run)).toEqual(['leave', 'done']);
    });
  }

  it('a busy issuer (429, then 503) is retried in the background, with `link: false` each time, then answers', { retry: 0 }, async () => {
    const busy = (status: number, retryAfter?: string) =>
      new Response(JSON.stringify({ error: 'busy', code: 'rate_limited', requestId: 'rq' }), { status, headers: { 'content-type': 'application/json', ...(retryAfter ? { 'retry-after': retryAfter } : {}), 'access-control-expose-headers': 'retry-after' } });
    let n = 0;
    const { b, t, pending } = await ahead(() => (++n === 1 ? busy(429, '1') : n === 2 ? busy(503) : { decision: 'case_b', googleHosted: true, linkable: true, sealedEmail: SEALED }));
    // The sign-in never waited for any of it.
    expect((await pending).error).toBeUndefined();
    await until(() => session(t)?.sealedEmail === SEALED, 'the sealed address');
    expect(b.backend.matchCalls.map((c) => c.link)).toEqual([false, false, false]);
  });

  it('a retry-after longer than the match may wait: given up, nothing retried', { retry: 0 }, async () => {
    const { b, t, pending } = await ahead(() => new Response('{}', { status: 429, headers: { 'content-type': 'application/json', 'retry-after': '600', 'access-control-expose-headers': 'retry-after' } }));
    expect((await pending).error).toBeUndefined();
    await until(() => !session(t)?.emailArriving, 'the late match to end');
    expect(b.backend.matchCalls).toHaveLength(1);
  });

  it(`the bound: ${RECORD_TIMEOUT_MS / 1000} s after it began the match is given up; an answer after that attaches nothing`, { retry: 0 }, async () => {
    expect(RECORD_TIMEOUT_MS).toBe(30_000);
    expect(RECORD_TIMEOUT_MS).toBeLessThan(LOGIN_PENDING_MS);
    let aborted = false;
    const b = browser();
    const realFetch = b.backend.fetch;
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    b.backend.googleMatch = async () => {
      await gate;
      return { decision: 'case_b', googleHosted: true, linkable: true, sealedEmail: SEALED };
    };
    b.backend.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/v1/email/google-match')) init?.signal?.addEventListener('abort', () => (aborted = true));
      return realFetch(input, init);
    }) as typeof fetch;
    const t = await tab(b);
    const { pending } = await start(t);
    expect((await pending).error).toBeUndefined();
    await persisted(t);
    const minted = t.request('hana_identityToken');
    await sleepReal(30);
    expect(mintBodies(b)).toEqual([]);
    b.timers.advance(RECORD_TIMEOUT_MS);
    expect((await minted).error).toBeUndefined();
    expect(aborted).toBe(true);
    expect(mintBodies(b)[0]).not.toHaveProperty('sealedEmail');
    open();
    await sleepReal(30);
    expect(session(t)?.sealedEmail).toBeNull();
  });

  it('the window closing while the match is in flight is never a cancel (the match waits on no window)', { retry: 0 }, async () => {
    const b = browser();
    const match = holdMatch(b);
    const hold = holdLogin(b);
    const t = await tab(b);
    const { run, pending } = await start(t);
    await hold.seen;
    expect((await notice(t, run, 2)).t).toBe('leave');
    run.popup.closed = true;
    await sleepReal(40);
    hold.release();
    expect((await pending).error).toBeUndefined();
    match.release();
    await until(() => session(t)?.sealedEmail === SEALED, 'the sealed address');
  });
});

describe('the background match ends with the sign-in (N2, N6)', () => {
  /** A sign-in that went ahead, with google-match and /v1/login both held. */
  async function inFlight() {
    const b = browser({ sealed: SEALED_OLD });
    const match = holdMatch(b);
    const hold = holdLogin(b);
    const t = await tab(b);
    const s = await start(t);
    await hold.seen;
    await match.seen;
    return { b, t, ...s, match, hold };
  }
  /** A fresh sign-in on the same tab whose match answers SEALED at once. */
  async function again(b: Browser, t: Tab) {
    b.backend.overrides.delete('/v1/login');
    b.backend.googleMatch = () => ({ decision: 'case_b', googleHosted: true, linkable: true, sealedEmail: SEALED });
    const s = await start(t);
    expect((await s.pending).error).toBeUndefined();
    await until(() => session(t)?.sealedEmail !== null && !session(t)?.emailArriving, 'the new session’s address');
  }

  it('hana_cancelLogin: the sign-in ends cancelled; the old match’s answer is dropped and never reaches a later session', { retry: 0 }, async () => {
    const { b, t, pending, match, hold } = await inFlight();
    expect((await t.request('hana_cancelLogin')).error).toBeUndefined();
    // (The fake API's held answer does not end with the request's abort as a browser's would: it is let go.)
    hold.release();
    expect((await pending).error).toMatchObject({ code: 'login_cancelled' });
    expect(session(t)).toBeNull();
    await again(b, t);
    match.release();
    await sleepReal(30);
    expect(session(t)?.sealedEmail).toBe(SEALED);
  });

  it('a newer sign-in: the older one’s match is stopped; its answer never reaches the newer session', { retry: 0 }, async () => {
    const { b, t, pending, match, hold } = await inFlight();
    b.backend.overrides.delete('/v1/login');
    b.backend.googleMatch = () => ({ decision: 'case_b', googleHosted: true, linkable: true, sealedEmail: SEALED });
    const next = await start(t);
    hold.release();
    expect((await pending).error).toMatchObject({ code: 'login_cancelled' });
    expect((await next.pending).error).toBeUndefined();
    await until(() => session(t)?.sealedEmail === SEALED, 'the newer session’s address');
    match.release();
    await sleepReal(30);
    expect(session(t)?.sealedEmail).toBe(SEALED);
  });

  it('/v1/login refused (a rate limit): the sign-in fails as before, and a busy issuer is not asked again', { retry: 0 }, async () => {
    const b = browser();
    // Busy with no retry-after: the background match would back off and ask again for up to 30 s.
    b.backend.googleMatch = () => new Response('{}', { status: 503, headers: { 'content-type': 'application/json' } });
    const hold = holdLogin(b);
    const t = await tab(b);
    const { pending } = await start(t);
    await hold.seen;
    await until(() => b.backend.matchCalls.length >= 1, 'the first try');
    hold.release(apiError(429, 'rate_limited'));
    expect((await pending).error).toMatchObject({ code: 'rate_limited' });
    const tries = b.backend.matchCalls.length;
    await sleepReal(40);
    expect(b.backend.matchCalls.length).toBe(tries);
    expect(session(t)).toBeNull();
  });

  it('the sign-in’s own deadline is its own: it ends the match with it, and the match never extends it', { retry: 0 }, async () => {
    const { b, t, pending, match, hold } = await inFlight();
    // The match's 30 s bound alone ends nothing of the sign-in.
    b.timers.advance(RECORD_TIMEOUT_MS);
    await sleepReal(20);
    let ended = false;
    void pending.then(() => (ended = true));
    await sleepReal(20);
    expect(ended).toBe(false);
    b.timers.advance(LOGIN_PENDING_MS);
    hold.release();
    expect((await pending).error).toMatchObject({ code: 'login_timeout' });
    match.release();
    await sleepReal(20);
    expect(session(t)).toBeNull();
    expect(b.backend.matchCalls).toHaveLength(1);
  });
});

describe('the wallet’s banners for the `leave` notice are read from the moment the token arrives (R2)', () => {
  const P = { provider: 'email', sub: `e1.${'P'.repeat(43)}` };
  /**
   * Holds every `get_account` read until `release`; `failFirst` fails the first `n` reads instead (a read is the
   * vault's RPC asking the first provider, then the second when the first fails: both calls fail).
   */
  function holdBanners(b: Browser, o: { failFirst?: number } = {}) {
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    let calls = 0;
    let reads = 0;
    b.backend.rpcGate = (body, endpoint) => {
      if (body.params.method_name !== 'get_account') return undefined;
      calls += 1;
      if (endpoint === ENV.rpc) reads += 1;
      if (o.failFirst !== undefined) return reads <= o.failFirst ? Promise.reject(new TypeError('Failed to fetch')) : undefined;
      return gate;
    };
    return { release: () => open(), reads: () => reads, calls: () => calls };
  }

  it('answered before the chain step: `leave` carries them from that one read (no second read for it), while google-match is unanswered', { retry: 0 }, async () => {
    const b = browser();
    b.backend.link(G, P, { active: false, effectiveAtMs: START_MS + 24 * 3_600_000 });
    const match = holdMatch(b);
    const hold = holdLogin(b);
    const t = await tab(b);
    const { run, pending } = await start(t);
    await hold.seen;
    expect(await notice(t, run, 2)).toEqual({ t: 'leave', banners: [{ provider: 'email', status: 'pending', effectiveAtMs: expect.any(Number), fresh: false }] });
    expect(accountReads(b)).toBe(1);
    hold.release();
    expect((await pending).error).toBeUndefined();
    const done = (await notice(t, run, 4)) as Extract<FollowNotice, { t: 'done' }>;
    expect(done.banners[0]?.action?.kind).toBe('cancel');
    match.release();
  });

  it('slower than the 1.5 s wait: `early_discard`, the window stays and gets the last word', { retry: 0 }, async () => {
    const b = browser();
    const banners = holdBanners(b);
    const t = await tab(b, { watch: { leaveBannersWaitMs: 10_000 } });
    b.backend.overrides.set('/v1/login', async () => {
      b.timers.advance(10_000);
      await until(() => b.backend.relayWrites.length >= 1, 'slot 2');
      banners.release();
      return undefined;
    });
    const { run, pending } = await start(t);
    expect((await pending).error).toBeUndefined();
    expect(await notice(t, run, 2)).toEqual({ t: 'early_discard' });
    await until(() => written(t, run, 4), 'slot 4');
    expect((await notice(t, run, 4)).t).toBe('done');
  });

  it('the early read failed: it is read once more at the chain step, as before D995; `leave` only ever carries an answered read', { retry: 0 }, async () => {
    const b = browser();
    b.backend.link(G, P, { active: false, effectiveAtMs: START_MS + 24 * 3_600_000 });
    const banners = holdBanners(b, { failFirst: 1 });
    const hold = holdLogin(b);
    const t = await tab(b);
    const { run, pending } = await start(t);
    await hold.seen;
    expect(await notice(t, run, 2)).toMatchObject({ t: 'leave', banners: [{ provider: 'email', status: 'pending' }] });
    expect(banners.reads()).toBe(2);
    hold.release();
    expect((await pending).error).toBeUndefined();
  });

  it('both reads failed: `early_discard`; the window is never let go on a failed read', { retry: 0 }, async () => {
    const b = browser();
    b.backend.link(G, P, { active: false, effectiveAtMs: START_MS + 24 * 3_600_000 });
    holdBanners(b, { failFirst: 2 });
    const t = await tab(b, { watch: { leaveBannersWaitMs: 60_000 } });
    // The API answers once slot 2 is settled: the reads' failure, not the key, settled it.
    const { run, pending } = await start(t, {}, { leaveFirst: true });
    expect((await pending).error).toBeUndefined();
    expect(await notice(t, run, 2)).toEqual({ t: 'early_discard' });
    await until(() => written(t, run, 4), 'slot 4');
    const done = (await notice(t, run, 4)) as Extract<FollowNotice, { t: 'done' }>;
    expect(done.banners.map((x) => [x.provider, x.status])).toEqual([['email', 'pending']]);
  });

  it('the path turns out different (the vault’s own read says member after both providers said own): the early banners are dropped, the path is confirmed on both providers and the member is asked, as before', { retry: 0 }, async () => {
    const b = browser();
    b.backend.opened.add(hex(E));
    // The vault's own path read (the first `get_identity` of G sent to the first provider) is held until the two
    // providers' standing answer let the sign-in go ahead; then the chain changes (G joins E's wallet) and it answers.
    // (The path read is sent first, the standing's read of the first provider second: if that order ever changes,
    // the wait for "going ahead" below fails, loudly.)
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    let seen = 0;
    b.backend.rpcGate = (body, endpoint) => (endpoint === ENV.rpc && isIdentityRead(body, G) && ++seen === 1 ? gate : undefined);
    const marks: string[] = [];
    const t = await tab(b, { marks });
    const { run, pending } = await start(t);
    await until(() => marks.includes(LATE_MATCH_MARKS.ahead), 'the sign-in going ahead');
    const early = accountReads(b);
    b.backend.opened.delete(hex(G));
    b.backend.link(E, G, { auto: true });
    // E's wallet has a link waiting (a banner); G's own path, read early, had none.
    b.backend.link(E, P, { active: false, effectiveAtMs: START_MS + 24 * 3_600_000 });
    open();
    // The member's notice (the wallet this sign-in opens is E's): never a `leave` built from G's own banners.
    const asked = await notice(t, run, 2);
    expect(asked.t).not.toBe('leave');
    expect(asked.t).not.toBe('done');
    expect(b.backend.count('/v1/login')).toBe(0);
    // The path was confirmed again on each provider alone, after the change.
    expect(identityReads(b, E, RPC_FALLBACK)).toBeGreaterThan(0);
    expect(accountReads(b)).toBeGreaterThanOrEqual(early);
    // "Keep": the sign-in goes on to E's wallet. The API answers once the next notice is written, so it is the
    // banners read, not the key, that settles it: `leave` carries E's wallet's banners (read now, for E's path),
    // never the ones read early for G's own path (which had none).
    b.backend.overrides.set('/v1/login', async () => {
      await until(() => written(t, run, 4), 'slot 4');
      return undefined;
    });
    const a = followSlot(run.params.followKey as Uint8Array, 3);
    b.backend.writeRelayValue(a.id, await encryptRelayPayload(run.params.relayKey as Uint8Array, a.id, { choice: 'keep' } as RelayPayload));
    const reply = await pending;
    expect(reply.error).toBeUndefined();
    expect(result(reply).addresses).toEqual(addressesOf(pathOf(E)));
    expect(await notice(t, run, 4)).toMatchObject({ t: 'leave', banners: [{ provider: 'email', status: 'pending' }] });
  });
});

describe('the fallback flow (`second_request`): slot 1 is written after the ID token (V4, R5, N1)', () => {
  it('`leave` is written and the sign-in finishes while the window is still at Google; the match runs when slot 1 arrives, on its own copies of the keys', { retry: 0 }, async () => {
    const b = browser();
    const t = await tab(b, { options: { googleEmailFlow: 'second_request' } });
    const { run, pending, slot1 } = await startFollow(t, { first: null, leaveFirst: true });
    const reply = await pending;
    expect(reply.error).toBeUndefined();
    expect(result(reply).addresses).toEqual(addressesOf(pathOf(G)));
    expect(await notices(t, run)).toEqual(['leave', 'done']);
    expect(b.backend.matchCalls).toEqual([]);
    expect(session(t)?.emailArriving).toBeInstanceOf(Promise);
    // The window lands back from Google and writes slot 1: the follow-up channel has long had its last word.
    await slot1();
    await until(() => session(t)?.sealedEmail === SEALED, 'the late sealed address');
    expect(b.backend.matchCalls.map((c) => [c.link, c.accessToken])).toEqual([[false, ACCESS]]);
    await sleepReal(20);
    expect(written(t, run, 6)).toBe(false);
  });

  it('`storage_unavailable` in slot 1 before the key: the sign-in ends with that error, as it did when the match was awaited', { retry: 0 }, async () => {
    const b = browser();
    const hold = holdLogin(b);
    const t = await tab(b, { options: { googleEmailFlow: 'second_request' } });
    const { pending, slot1 } = await startFollow(t, { first: null });
    await hold.seen;
    await slot1({ error: 'storage_unavailable' } as RelayPayload);
    // D1026: the page's sign-in is answered at the abort, so the vault lets go of it at once.
    await until(() => {
      const p = (t.vault as unknown as { pending: { aborted: boolean } | null }).pending;
      return p === null || p.aborted;
    }, 'the sign-in to be ended');
    // The key arriving after that changes nothing: the sign-in has ended.
    hold.release();
    expect((await pending).error).toMatchObject({ code: 'storage_unavailable' });
    await sleepReal(20);
    expect(session(t)).toBeNull();
    expect(b.backend.matchCalls).toEqual([]);
  });

  it('`storage_unavailable` in slot 1 after the key: ignored; the session stays', { retry: 0 }, async () => {
    const b = browser();
    const t = await tab(b, { options: { googleEmailFlow: 'second_request' } });
    const { pending, slot1 } = await startFollow(t, { first: null });
    const signin = (t.vault as unknown as { pending: { aborted: boolean } | null }).pending;
    expect(signin).not.toBeNull();
    expect((await pending).error).toBeUndefined();
    await slot1({ error: 'storage_unavailable' } as RelayPayload);
    await until(() => !session(t)?.emailArriving, 'the late match to end');
    expect(session(t)?.path).toBe(pathOf(G));
    // The finished sign-in was never marked ended: its own signal (the record write's, the early check's) is untouched.
    expect(signin!.aborted).toBe(false);
    expect(b.backend.matchCalls).toEqual([]);
    expect((await t.request('hana_status')).error).toBeUndefined();
  });

  it('the email permission declined at Google (`access_denied` in slot 1): nothing, as before for a known identity', { retry: 0 }, async () => {
    const b = browser();
    const t = await tab(b);
    const { run, pending } = await startFollow(t, { first: { error: 'access_denied' } as RelayPayload, leaveFirst: true });
    expect((await pending).error).toBeUndefined();
    await until(() => !session(t)?.emailArriving, 'the late match to end');
    expect(b.backend.matchCalls).toEqual([]);
    expect(await notices(t, run)).toEqual(['leave', 'done']);
  });

  it('slot 1 never written: the read is given up at the bound; the sign-in was long done', { retry: 0 }, async () => {
    const b = browser();
    const t = await tab(b, { options: { googleEmailFlow: 'second_request' } });
    const { run, pending } = await startFollow(t, { first: null });
    expect((await pending).error).toBeUndefined();
    const one = followSlot(run.params.followKey as Uint8Array, 1).id;
    const readsOfOne = () => b.backend.calls.filter((c) => c.method === 'GET' && c.headers['x-hana-relay-id'] === one).length + b.backend.abortedRelayReads;
    b.timers.advance(RECORD_TIMEOUT_MS);
    await until(() => !session(t)?.emailArriving, 'the late match to end');
    const n = readsOfOne();
    await sleepReal(60);
    expect(readsOfOne()).toBe(n);
    expect(b.backend.abortedRelayReads).toBe(0);
  });
});

describe('an `at_login` email-sharing app: the wallet is ready sooner, the window stays for the sheet', () => {
  const STATE = '/v1/identity/email-consent/state';
  const json = (body: Record<string, unknown>) => new Response(JSON.stringify({ ...body, requestId: 'rq' }), { status: 200, headers: { 'content-type': 'application/json' } });
  const say = (t: Tab, run: LoginRun, data: Record<string, unknown>) => t.dispatch({ data: { v: 1, ...data }, origin: ENV.authOrigin, source: run.popup });
  async function sheet(t: Tab, run: LoginRun): Promise<Record<string, unknown>> {
    const end = Date.now() + 4_000;
    const got = () => run.popup.posted.find((p) => p.message.t === 'hana:email-share-request' || p.message.t === 'hana:email-share-close');
    while (!got()) {
      if (Date.now() > end) throw new Error('no sheet message');
      say(t, run, { t: 'hana:email-share-hello' });
      await sleepReal(10);
    }
    return got()!.message;
  }
  function atLogin() {
    const b = browser({ app: { identityEmail: 'at_login' } });
    b.backend.overrides.set(STATE, () => json({ setting: 'at_login', state: 'not_asked' }));
    b.backend.overrides.set('/v1/identity/email-consent', (c) => json({ state: (c.body as { decision: string }).decision }));
    return b;
  }

  it('/v1/login is answered with the match unanswered; no `leave`; the sheet waits for the late address and shows it (the vault’s own wait: the sign-in’s result is not held)', { retry: 0 }, async () => {
    const b = atLogin();
    const match = holdMatch(b);
    const marks: string[] = [];
    const t = await tab(b, { marks });
    const { run, pending } = await start(t);
    expect(run.params.emailShare).toBe(true);
    await until(() => b.backend.count('/v1/login') === 1 && b.backend.calls.some((c) => c.path === '/v1/vault/shares'), 'the key and its share');
    // The key is in, the match is not: the sheet has nothing to show yet, and the window was never told to leave.
    say(t, run, { t: 'hana:email-share-hello' });
    await sleepReal(40);
    expect(run.popup.posted.some((p) => String(p.message.t).startsWith('hana:email-share-'))).toBe(false);
    expect(b.backend.count(STATE)).toBe(0);
    match.release();
    expect(await sheet(t, run)).toMatchObject({ t: 'hana:email-share-request', state: 'not_asked', sealedEmail: SEALED });
    say(t, run, { t: 'hana:email-share-answer', answer: 'granted' });
    expect((await pending).error).toBeUndefined();
    expect((await notice(t, run, 2)).t).toBe('done');
    expect(b.backend.matchCalls.map((c) => c.link)).toEqual([false]);
    expect(marks).not.toContain(LATE_MATCH_MARKS.held);
  });

  it('the match failed: no sheet (asked again next time); the sign-in finishes', { retry: 0 }, async () => {
    const b = atLogin();
    b.backend.googleMatch = () => apiError(503, 'unavailable');
    const t = await tab(b);
    // 503 with no retry-after backs off; the bound ends it.
    const { run, pending } = await start(t);
    await until(() => b.backend.matchCalls.length >= 1 && b.backend.count('/v1/login') === 1, 'the key');
    b.timers.advance(RECORD_TIMEOUT_MS);
    expect(await sheet(t, run)).toMatchObject({ t: 'hana:email-share-close' });
    expect((await pending).error).toBeUndefined();
    expect(b.backend.count(STATE)).toBe(0);
  });
});

describe('the bounded hold: a finished sign-in waits a moment for a match still unanswered (an app that asks for the email on request)', () => {
  const ON = { identityEmail: 'on_request' };
  /** A returning Google user's sign-in whose match is held; `settled` says whether `hana_login` was answered. */
  async function held(o: { app?: Record<string, unknown>; watch?: Partial<PopupWatch> } = {}) {
    const b = browser({ app: { ...ON, ...o.app } });
    const match = holdMatch(b);
    const marks: string[] = [];
    const t = await tab(b, { marks, ...(o.watch ? { watch: o.watch } : {}) });
    const s = await start(t, {}, { leaveFirst: true });
    let settled = false;
    void s.pending.then(() => (settled = true));
    return { b, t, match, marks, ...s, settled: () => settled };
  }
  const holding = (h: { marks: string[] }) => until(() => h.marks.includes(LATE_MATCH_MARKS.held), 'the hold');
  const stored = async (b: Browser, t: Tab) => (await (await openRecordStore(b.idb)).get((t.vault as unknown as { recordId: string }).recordId)) as { sealedEmail?: string } | undefined;

  it('production’s bound is 2.5 s', () => {
    expect([ADDRESS_HOLD_MS, POPUP_WATCH.addressHoldMs]).toEqual([2_500, 2_500]);
  });

  it('the match unanswered when the wallet is ready: `hana_login` is not answered yet; the match answers; the sign-in resolves with the address already in the session and its record (a reload has it)', { retry: 0 }, async () => {
    const h = await held();
    await holding(h);
    await sleepReal(40);
    expect(h.settled()).toBe(false);
    expect(session(h.t)).toBeNull();
    h.match.release();
    const reply = await h.pending;
    expect(reply.error).toBeUndefined();
    expect(session(h.t)?.sealedEmail).toBe(SEALED);
    expect(session(h.t)?.emailArriving ?? null).toBeNull();
    // Measurable: the hold's two marks, in order, once each; and the match's own time is in the timings.
    expect(h.marks.filter((m) => m === LATE_MATCH_MARKS.held || m === LATE_MATCH_MARKS.released)).toEqual([LATE_MATCH_MARKS.held, LATE_MATCH_MARKS.released]);
    expect(h.marks.indexOf(LATE_MATCH_MARKS.late)).toBeLessThan(h.marks.indexOf(LATE_MATCH_MARKS.released));
    expect(typeof result(reply).timings.matchLate).toBe('number');
    await persisted(h.t);
    expect((await stored(h.b, h.t))?.sealedEmail).toBe(SEALED);
    const u = await tab(h.b);
    await until(() => session(u) !== null, 'the unlock');
    expect(session(u)?.sealedEmail).toBe(SEALED);
    expect(h.b.backend.matchCalls.map((c) => c.link)).toEqual([false]);
  });

  it('the bound: not a millisecond less, then the sign-in resolves without the address; the match still runs and its answer is attached when it comes, as before the hold', { retry: 0 }, async () => {
    const h = await held();
    await holding(h);
    await until(() => h.b.timers.dueAt().includes(h.b.timers.now + TEST_ADDRESS_HOLD_MS), 'the hold’s timer');
    h.b.timers.advance(TEST_ADDRESS_HOLD_MS - 1);
    await sleepReal(40);
    expect(h.settled()).toBe(false);
    h.b.timers.advance(1);
    const reply = await h.pending;
    expect(reply.error).toBeUndefined();
    expect(session(h.t)?.sealedEmail).toBeFalsy();
    expect(session(h.t)?.emailArriving).toBeTruthy();
    expect(h.marks.filter((m) => m === LATE_MATCH_MARKS.held || m === LATE_MATCH_MARKS.released)).toEqual([LATE_MATCH_MARKS.held, LATE_MATCH_MARKS.released]);
    expect(h.marks).not.toContain(LATE_MATCH_MARKS.late);
    expect('matchLate' in result(reply).timings).toBe(false);
    h.match.release();
    await until(() => session(h.t)?.sealedEmail === SEALED, 'the late address');
  });

  it('the usual sign-in (the match answered before the key): nothing is held, no mark, no timer', { retry: 0 }, async () => {
    const b = browser({ app: ON });
    const marks: string[] = [];
    const t = await tab(b, { marks });
    const { pending } = await start(t, {}, { leaveFirst: true });
    const reply = await pending;
    expect(reply.error).toBeUndefined();
    expect(session(t)?.sealedEmail).toBe(SEALED);
    expect(marks).toContain(LATE_MATCH_MARKS.ahead);
    expect(marks).not.toContain(LATE_MATCH_MARKS.held);
    expect(marks).not.toContain(LATE_MATCH_MARKS.released);
    expect(b.timers.dueAt()).not.toContain(b.timers.now + TEST_ADDRESS_HOLD_MS);
  });

  for (const [name, app] of [['off', { identityEmail: 'off' }], ['absent (an older API)', { identityEmail: undefined }]] as const) {
    it(`the app’s email setting ${name}: nothing is held; the sign-in resolves with the match unanswered, as before`, { retry: 0 }, async () => {
      const h = await held({ app });
      const reply = await h.pending;
      expect(reply.error).toBeUndefined();
      expect(h.marks).not.toContain(LATE_MATCH_MARKS.held);
      expect(session(h.t)?.emailArriving).toBeTruthy();
      h.match.release();
      await until(() => session(h.t)?.sealedEmail === SEALED, 'the late address');
    });
  }

  it('the window is not kept by the hold: `leave` went out at the chain step and the last word is written while the result is still held (the same notices as without a hold)', { retry: 0 }, async () => {
    const h = await held();
    await holding(h);
    await until(() => written(h.t, h.run, 4), 'the last word');
    expect(h.settled()).toBe(false);
    h.match.release();
    expect((await h.pending).error).toBeUndefined();
    expect(await notices(h.t, h.run)).toEqual(['leave', 'done']);
  });

  it('hana_cancelLogin during the hold: cancelled at once, no session, no record; the match is stopped and its answer dropped', { retry: 0 }, async () => {
    const h = await held();
    await holding(h);
    expect((await h.t.request('hana_cancelLogin')).error).toBeUndefined();
    expect((await h.pending).error).toMatchObject({ code: 'login_cancelled' });
    expect(session(h.t)).toBeNull();
    h.match.release();
    await sleepReal(40);
    expect(session(h.t)).toBeNull();
    expect(await stored(h.b, h.t)).toBeUndefined();
  });

  it('a sign-out during the hold: the sign-in ends cancelled and nothing is attached or saved', { retry: 0 }, async () => {
    const h = await held();
    await holding(h);
    expect((await h.t.request('hana_logout')).error).toBeUndefined();
    expect((await h.pending).error).toMatchObject({ code: 'login_cancelled' });
    h.match.release();
    await sleepReal(40);
    expect(session(h.t)).toBeNull();
    expect(await stored(h.b, h.t)).toBeUndefined();
  });

  it('a newer sign-in during the hold: the held one ends cancelled; its match’s answer never reaches the newer session', { retry: 0 }, async () => {
    const OTHER = `se1.${'C'.repeat(60)}`;
    const h = await held();
    await holding(h);
    h.b.backend.googleMatch = () => ({ decision: 'case_b', googleHosted: true, linkable: true, sealedEmail: OTHER });
    const next = await start(h.t);
    expect((await h.pending).error).toMatchObject({ code: 'login_cancelled' });
    expect((await next.pending).error).toBeUndefined();
    expect(session(h.t)?.sealedEmail).toBe(OTHER);
    h.match.release();
    await sleepReal(40);
    expect(session(h.t)?.sealedEmail).toBe(OTHER);
  });

  it('N6: the hold ends with the sign-in’s own deadline and never extends it (`login_timeout`)', { retry: 0 }, async () => {
    // A hold far longer than the sign-in may last, and a match that never ends on its own: only the deadline is left.
    const h = await held({ watch: { addressHoldMs: 10 * LOGIN_PENDING_MS } });
    await holding(h);
    h.b.timers.advance(LOGIN_PENDING_MS);
    expect((await h.pending).error).toMatchObject({ code: 'login_timeout' });
    expect(session(h.t)).toBeNull();
    h.match.release();
  });

  it('the match ending on its own (its 30 s bound, or a failure) ends the hold: the sign-in resolves without the address', { retry: 0 }, async () => {
    const h = await held({ watch: { addressHoldMs: 10 * LOGIN_PENDING_MS } });
    await holding(h);
    h.b.timers.advance(RECORD_TIMEOUT_MS);
    const reply = await h.pending;
    expect(reply.error).toBeUndefined();
    expect(session(h.t)?.sealedEmail).toBeFalsy();
    h.match.release();
    await sleepReal(40);
    expect(session(h.t)?.sealedEmail).toBeFalsy();
  });

  it('staff’s switch off: the match is awaited as before D995 and nothing is held', { retry: 0 }, async () => {
    const b = browser({ app: { ...ON, lateMatch: false } });
    const marks: string[] = [];
    const t = await tab(b, { marks });
    const reply = await (await start(t)).pending;
    expect(reply.error).toBeUndefined();
    expect(b.backend.matchCalls.map((c) => c.link)).toEqual([true]);
    expect(marks).not.toContain(LATE_MATCH_MARKS.held);
    expect(session(t)?.sealedEmail).toBe(SEALED);
  });
});

describe('the staff switch (GET /v1/app `lateMatch: false`)', () => {
  it('only an exact `false` is off: a missing field (an API before the switch) and anything else is on', () => {
    for (const app of [{}, { lateMatch: true }, { lateMatch: null }, { lateMatch: 0 }, { lateMatch: 'false' }, { lateMatch: undefined }, null, undefined, 'x', []]) expect(lateMatchOn(app)).toBe(true);
    expect(lateMatchOn({ lateMatch: false })).toBe(false);
    expect(lateMatchOn({ lateMatch: false, earlyClose: true })).toBe(false);
  });

  it('off: exactly as before D995: the match is awaited with `link: true`, the providers are not asked, no mark is set', { retry: 0 }, async () => {
    const b = browser({ app: { lateMatch: false } });
    const match = holdMatch(b);
    const marks: string[] = [];
    const t = await tab(b, { marks });
    const { run, pending } = await start(t, {}, { leaveFirst: true });
    await match.seen;
    expect(b.backend.count('/v1/login')).toBe(0);
    expect(written(t, run, 2)).toBe(false);
    expect(identityReads(b, G, RPC_FALLBACK)).toBe(0);
    match.release();
    const reply = await pending;
    expect(reply.error).toBeUndefined();
    expect(b.backend.matchCalls.map((c) => c.link)).toEqual([true]);
    expect(marks.filter((m) => m.startsWith('hana-match:'))).toEqual([]);
    expect(result(reply).timings).not.toHaveProperty('standing');
    expect(result(reply).timings).not.toHaveProperty('matchLate');
    expect(session(t)?.sealedEmail).toBe(SEALED);
    // D990's early close is its own switch: the window still leaves at the chain step.
    expect(await notices(t, run)).toEqual(['leave', 'done']);
  });

  const appReads = (b: Browser) => b.backend.calls.filter((c) => c.method === 'GET' && c.path === '/v1/app').length;
  /** The vault's newest answer for the switch (what a sign-in reads), seen from outside. */
  const newestOn = (t: Tab) => (t.vault as unknown as { lateMatchRead: { on: boolean } | null }).lateMatchRead?.on;
  /** A sign-in whose token is written only once `ready()`. */
  const startAfter = async (t: Tab, ready: () => Promise<void>) => {
    const pending = t.request('hana_login', { method: 'google' });
    pending.catch(() => undefined);
    const run = await popupHello(t);
    await ready();
    const token = await g.token(tokenClaims(run.params, {}, t.browser.timers.now));
    await t.browser.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { idToken: token, accessToken: ACCESS } as never);
    return { run, pending };
  };

  it('on → off between page load and sign-in (an answer 10 s old): one re-read, and the sign-in waits for the match', { retry: 0 }, async () => {
    const b = browser();
    const t = await tab(b);
    expect(appReads(b)).toBe(1);
    b.backend.app = { ...b.backend.app, lateMatch: false };
    b.timers.now += POLICY_FRESH_MS;
    const match = holdMatch(b);
    const { pending } = await startAfter(t, () => until(() => newestOn(t) === false, 'the re-read'));
    await match.seen;
    expect(b.backend.count('/v1/login')).toBe(0);
    match.release();
    expect((await pending).error).toBeUndefined();
    expect(b.backend.matchCalls.map((c) => c.link)).toEqual([true]);
    expect(appReads(b)).toBe(2);
  });

  it('off → on between page load and sign-in: the sign-in goes ahead', { retry: 0 }, async () => {
    const b = browser({ app: { lateMatch: false } });
    const t = await tab(b);
    const { lateMatch: _off, ...on } = b.backend.app;
    b.backend.app = on;
    b.timers.now += POLICY_FRESH_MS;
    const match = holdMatch(b);
    const { pending } = await startAfter(t, () => until(() => newestOn(t) === true, 'the re-read'));
    expect((await pending).error).toBeUndefined();
    expect(b.backend.matchCalls.map((c) => c.link)).toEqual([false]);
    expect(appReads(b)).toBe(2);
    match.release();
  });

  it('an answer under 10 s old: no re-read (the page-load answer decides)', { retry: 0 }, async () => {
    const b = browser();
    const t = await tab(b);
    b.backend.app = { ...b.backend.app, lateMatch: false };
    b.timers.now += POLICY_FRESH_MS - 1_000;
    const match = holdMatch(b);
    const { pending } = await start(t);
    expect((await pending).error).toBeUndefined();
    expect(b.backend.matchCalls.map((c) => c.link)).toEqual([false]);
    expect(appReads(b)).toBe(1);
    match.release();
  });

  it('the re-read never answering: the saved answer decides, and the sign-in never waits for it; a failed re-read changes nothing', { retry: 0 }, async () => {
    for (const how of ['hang', 'fail'] as const) {
      const b = browser();
      const t = await tab(b);
      b.backend.overrides.set('/v1/app', () => (how === 'hang' ? new Promise<Response>(() => undefined) : apiError(503, 'unavailable')));
      b.backend.app = { ...b.backend.app, lateMatch: false };
      b.timers.now += POLICY_FRESH_MS;
      const match = holdMatch(b);
      const { pending } = await startAfter(t, () => until(() => appReads(b) === 2, 'the re-read sent'));
      expect((await pending).error, how).toBeUndefined();
      expect(b.backend.matchCalls.map((c) => c.link), how).toEqual([false]);
      expect(newestOn(t), how).toBe(true);
      match.release();
    }
  });

  it('staff’s off landing while the providers are still answering counts: the newest answer is read again at the decision', { retry: 0 }, async () => {
    const b = browser();
    // The grace stays on the test's clock (never advanced): only the provider's answer ends the wait.
    const marks: string[] = [];
    const t = await tab(b, { marks, watch: { standingGraceMs: 60_000 } });
    // The re-read is held; the second provider's standing read is held too.
    let answerApp!: () => void;
    const appGate = new Promise<undefined>((r) => (answerApp = () => r(undefined)));
    b.backend.overrides.set('/v1/app', () => appGate);
    let openRead!: () => void;
    const readGate = new Promise<void>((r) => (openRead = r));
    let asked = false;
    b.backend.rpcGate = (body, endpoint) => {
      if (endpoint !== RPC_FALLBACK || !isIdentityRead(body, G)) return undefined;
      asked = true;
      return readGate;
    };
    b.backend.app = { ...b.backend.app, lateMatch: false };
    b.timers.now += POLICY_FRESH_MS;
    const match = holdMatch(b);
    const { pending } = await startAfter(t, () => until(() => appReads(b) >= 2, 'the re-read sent'));
    // The switch was on when the token arrived: the providers are asked.
    await until(() => asked, 'the standing read');
    answerApp();
    await until(() => newestOn(t) === false, 'the off to land');
    openRead();
    await match.seen;
    expect(b.backend.matchCalls.map((c) => c.link)).toEqual([true]);
    expect(b.backend.count('/v1/login')).toBe(0);
    // D1010: the rule said go ahead; the switch stopped it.
    expect(marks.filter((m) => m.startsWith('hana-match:why-'))).toEqual([LATE_MATCH_WHY_MARKS.switchedOff]);
    match.release();
    expect((await pending).error).toBeUndefined();
  });
});

describe('with instant sign-in on (N4): the reads are shared, never the judgement', () => {
  const BOTH = { instantSignin: true, earlyAddresses: true };

  it('not one request more than the early check already makes', async () => {
    const count = async (app: Record<string, unknown>) => {
      const b = browser({ app: { ...BOTH, ...app } });
      const t = await tab(b);
      const { pending } = await start(t);
      expect((await pending).error).toBeUndefined();
      await persisted(t);
      await until(() => session(t)?.sealedEmail === SEALED, 'the sealed address');
      await sleepReal(30);
      return { primary: identityReads(b, G, ENV.rpc), second: identityReads(b, G, RPC_FALLBACK) };
    };
    const off = await count({ lateMatch: false });
    const on = await count({});
    expect(off.second).toBeGreaterThan(0);
    expect(on).toEqual(off);
  });

  it('every read counted: a sign-in that went ahead makes none more; nor does one that asked and then waited (cut A: the banners read begun at the token is the one it uses after the wait)', { retry: 0 }, async () => {
    const count = async (fresh: boolean, app: Record<string, unknown>) => {
      const b = browser({ fresh, app: { ...BOTH, ...app } });
      const t = await tab(b);
      const { pending } = await start(t);
      expect((await pending).error).toBeUndefined();
      await persisted(t);
      await until(() => session(t)?.sealedEmail === SEALED, 'the sealed address');
      await sleepReal(30);
      expect(b.backend.matchCalls.map((c) => c.link)).toEqual([app.lateMatch === false || fresh]);
      return { account: accountReads(b), identity: identityReads(b, G), total: b.backend.rpcCalls.length };
    };
    for (const fresh of [false, true]) {
      const off = await count(fresh, { lateMatch: false });
      const on = await count(fresh, {});
      expect({ account: on.account - off.account, identity: on.identity - off.identity, total: on.total - off.total }, fresh ? 'waited' : 'ahead').toEqual({ account: 0, identity: 0, total: 0 });
    }
  });

  it('an early check that ends early (its lookup refused) takes nothing from the sign-in: it still goes ahead', { retry: 0 }, async () => {
    const b = browser({ app: BOTH });
    b.backend.overrides.set('/v1/wallets/lookup', () => apiError(503, 'unavailable'));
    const match = holdMatch(b);
    const t = await tab(b);
    const { pending } = await start(t);
    expect((await pending).error).toBeUndefined();
    expect(b.backend.matchCalls.map((c) => c.link)).toEqual([false]);
    match.release();
    await until(() => session(t)?.sealedEmail === SEALED, 'the sealed address');
  });
});
