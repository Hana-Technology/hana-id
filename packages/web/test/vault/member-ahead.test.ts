// D1043 (the linked-account skip; docs/linked-match-skip-spec.md): a Google sign-in of an ACTIVE MEMBER of another
// identity's wallet goes ahead without waiting for the email issuer's google-match only when both NEAR providers, each
// asked alone, agree on the identity and on its account, the device's pin names that very root, and this browser
// remembers the word this very link's notice has. Built stricter than the design: only a browser that remembers a word
// for the pinned root asks the providers anything more; everyone else waits at once, exactly as before.
// - who goes ahead (a link made by choice: the notice is shown; an automatic link last judged `silent`: none);
// - what is remembered, when, and in what shape; what forgets it;
// - everyone else waits, with the reason as a mark; one provider's word is never enough;
// - the one accepted difference (the design's 5.7): one sign-in without a notice after the Google address changed.
// The rule itself (every field) is in standing.test.ts; D995's own rule is in match-not-awaited.test.ts.
import { type FollowNotice, type RelayPayload, base64Decode, ckdAppId, decryptCkd, decryptRelayValue, encryptRelayPayload, followSlot, fromUtf8, identityKey, isFollowNotice, newAppKey } from '@hana-id/core';
import { deriveWalletAddresses, extractPrk } from '@hana-id/core/derivation';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { HanaEnv } from '../../src/hana-env.ts';
import { LATE_MATCH_MARKS, LATE_MATCH_WHY_MARKS } from '../../src/vault/login.ts';
import { memberLinkKey, openRecordStore } from '../../src/vault/record.ts';
import { memberLinkId, parseMemberWord } from '../../src/vault/standing.ts';
import { APP_ID, Browser, EMAIL_ENV, EMAIL_SUB, ENV, type EmailIssuer, type Google, type LoginRun, RPC_FALLBACK, SCOPE, SUB, type Tab, TEST_STANDING_GRACE_MS, apiError, emailIssuer, enableEmail, google, mpcAnswer, persisted, popupHello, readyTab, sleepReal, tokenClaims } from './harness.ts';

let g: Google;
let issuer: EmailIssuer;
const tabs: Tab[] = [];
beforeAll(async () => {
  [g, issuer] = await Promise.all([google(), emailIssuer()]);
  // The wallet every test opens, derived once here (`addressesOf`), not inside the first test's 5 s.
  addressesOf(pathOf(E));
});
afterEach(() => {
  for (const t of tabs.splice(0)) {
    t.close();
    t.browser.timers.dispose();
  }
});

const G = { provider: 'google', sub: SUB };
const E = { provider: 'email', sub: EMAIL_SUB };
const hex = (r: { provider: string; sub: string }) => Buffer.from(identityKey(SCOPE, r.provider, r.sub)).toString('hex');
const pathOf = (r: { provider: string; sub: string }) => `${SCOPE}#${r.provider}#${r.sub}#0`;
const ENV2: HanaEnv = Object.freeze({ ...EMAIL_ENV, rpcFallback: RPC_FALLBACK });
const SEALED = `se1.${'A'.repeat(60)}`;
const ACCESS = 'ya29.test';
const WHY = LATE_MATCH_WHY_MARKS;
const WORD_KEY = memberLinkKey(ENV.signer, APP_ID, SCOPE, hex(G));

/**
 * The wallet's addresses for a path, derived once per path: a pure function of it, and each derivation is a CKD answer
 * and its pairing check. Derived afresh at every check, it was a third of this file's CPU, on top of the sign-ins'
 * own BLS work, and a loaded machine ran the two- and three-sign-in tests past vitest's 5 s.
 */
const derived = new Map<string, ReturnType<typeof deriveWalletAddresses>>();
function addressesOf(path: string) {
  let a = derived.get(path);
  if (!a) {
    const key = newAppKey();
    a = deriveWalletAddresses(extractPrk(decryptCkd(mpcAnswer(key.publicKey.AppPublicKeyPV.pk1, path), key.a, ckdAppId(ENV.signer, path), ENV.ckdNetworkKey)));
    derived.set(path, a);
  }
  return structuredClone(a);
}

type Match = { decision: string; googleHosted: boolean; linkable: boolean; sealedEmail?: string; emailToken?: string; linkImmediate?: boolean; challenge?: { challengeId: string; expiresAtMs: number; to: string } };
const LINKED: Match = { decision: 'linked', googleHosted: true, linkable: false, sealedEmail: SEALED };

/** G as an active member of E's wallet (E's is opened, G has none), with email login on. `auto`: how the link was made. */
function memberBrowser(o: { auto: boolean; match?: Match; app?: Record<string, unknown> }): Browser {
  const b = new Browser();
  enableEmail(b.backend, issuer);
  b.backend.opened.add(hex(E));
  b.backend.link(E, G, { auto: o.auto });
  if (o.app) b.backend.app = { ...b.backend.app, ...o.app };
  b.backend.googleMatch = () => o.match ?? LINKED;
  return b;
}

async function tab(b: Browser, marks: string[] = [], env: HanaEnv = ENV2): Promise<Tab> {
  const t = await readyTab(b, { googleJwk: g.jwk, env, sdk: '0.6.0', options: { popupWatch: { pollMs: 5, graceMs: 20 }, earlyMark: (n) => void marks.push(n) } });
  tabs.push(t);
  return t;
}

/** google-match held until `release()`; `seen` settles when a request arrives. */
function holdMatch(b: Browser) {
  const answer = b.backend.googleMatch!;
  let open!: () => void;
  const gate = new Promise<void>((r) => (open = r));
  let seen!: () => void;
  const was = new Promise<void>((r) => (seen = r));
  let arrived = false;
  b.backend.googleMatch = async (body) => {
    arrived = true;
    seen();
    await gate;
    return answer(body);
  };
  return { release: () => open(), seen: was, arrived: () => arrived };
}

const until = async (ok: () => boolean | Promise<boolean>, what: string): Promise<void> => {
  const end = Date.now() + 4_000;
  while (!(await ok())) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleepReal(2);
  }
};

async function start(t: Tab): Promise<{ run: LoginRun; pending: ReturnType<Tab['request']> }> {
  const pending = t.request('hana_login', { method: 'google' });
  pending.catch(() => undefined);
  const run = await popupHello(t);
  const token = await g.token(tokenClaims(run.params, {}, t.browser.timers.now));
  await t.browser.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { idToken: token, accessToken: ACCESS } as never);
  return { run, pending };
}

const written = (t: Tab, run: LoginRun, n: number): boolean => t.browser.backend.relay.has(followSlot(run.params.followKey as Uint8Array, n).id);
async function notice(t: Tab, run: LoginRun, n: number): Promise<FollowNotice> {
  const { id } = followSlot(run.params.followKey as Uint8Array, n);
  return decryptRelayValue(run.params.relayKey as Uint8Array, id, await t.browser.backend.takeRelay(id), isFollowNotice);
}
async function answer(t: Tab, run: LoginRun, slot: number, value: Record<string, unknown>): Promise<void> {
  const a = followSlot(run.params.followKey as Uint8Array, slot + 1);
  t.browser.backend.writeRelayValue(a.id, await encryptRelayPayload(run.params.relayKey as Uint8Array, a.id, value as RelayPayload));
}

/**
 * A sign-in to its end, the member's notice answered "keep" when one is shown. `notices`: every notice written, in
 * order, up to the last word. `member`: the member's notice, if one was shown.
 */
async function finish(t: Tab, s: { run: LoginRun; pending: ReturnType<Tab['request']> }, choice: 'keep' | 'remove' = 'keep') {
  const seen: FollowNotice[] = [];
  let ended = false;
  const reply = s.pending.finally(() => (ended = true));
  for (let n = 2; n <= 12; n += 2) {
    await until(() => written(t, s.run, n) || (ended && seen.length > 0 && !written(t, s.run, n)), `slot ${n}`).catch(() => undefined);
    if (!written(t, s.run, n)) {
      // The last word is written after the sign-in is reported.
      await sleepReal(30);
      if (!written(t, s.run, n)) break;
    }
    const got = await notice(t, s.run, n);
    seen.push(got);
    if (got.t === 'member_link') await answer(t, s.run, n, { choice });
    if (got.t === 'done' || got.t === 'stop') break;
    if (got.t === 'member_link' && choice === 'remove') break;
  }
  return { reply: await reply, notices: seen.map((x) => x.t), member: seen.find((x) => x.t === 'member_link') as Extract<FollowNotice, { t: 'member_link' }> | undefined };
}

const result = (reply: { result?: unknown }) => reply.result as { addresses: unknown };
const whyOf = (marks: string[]): string[] => marks.filter((m) => m.startsWith('hana-match:why-'));
const store = async (b: Browser) => openRecordStore(b.idb);
const stored = async (b: Browser): Promise<unknown> => (await store(b)).get(WORD_KEY);
/** The word once the sign-in's background write has settled as `want` (a word, or none). */
async function remembered(b: Browser, want: 'chosen' | 'silent' | null): Promise<unknown> {
  await until(async () => {
    const v = (await stored(b)) as { how?: string } | undefined;
    return want === null ? parseMemberWord(v) === null : v?.how === want;
  }, `the word ${String(want)}`);
  return stored(b);
}
const accountReads = (b: Browser, endpoint?: string) => b.backend.rpcCalls.filter((c) => c.params.method_name === 'get_account' && (!endpoint || c.endpoint === endpoint)).length;
const isView = (body: { params: Record<string, unknown> }, method: string) => body.params.method_name === method;
const argsOf = (body: { params: Record<string, unknown> }) => JSON.parse(fromUtf8(base64Decode(body.params.args_base64 as string))) as { provider: string; sub: string };

/** The first sign-in of a browser: it waits for the match (no pin yet), opens E's wallet and pins E's root. */
async function firstSignIn(b: Browser, marks: string[] = []) {
  const t = await tab(b, marks);
  const out = await finish(t, await start(t));
  expect(out.reply.error).toBeUndefined();
  expect(result(out.reply).addresses).toEqual(addressesOf(pathOf(E)));
  expect(b.backend.matchCalls.map((c) => c.link)).toEqual([true]);
  await persisted(t);
  return { t, ...out };
}

describe('a link made by choice: the member goes ahead from the second sign-in on a browser', () => {
  it('the first sign-in waits as before (no pin), shows the notice, and remembers `chosen` for this link beside the pin: hashes only', { retry: 0 }, async () => {
    const b = memberBrowser({ auto: false });
    const marks: string[] = [];
    const first = await firstSignIn(b, marks);
    expect(first.member).toMatchObject({ t: 'member_link', how: 'chosen', rootProvider: 'email' });
    expect(whyOf(marks)).toEqual([WHY.notOwn]);
    expect(marks).not.toContain(LATE_MATCH_MARKS.ahead);
    const word = await remembered(b, 'chosen');
    const since = b.backend.accounts.get(hex(E))!.members[0]!.effective_at_ms;
    expect(word).toEqual({ v: 1, t: 'member-link', root: hex(E), linkId: memberLinkId(hex(E), hex(G), since), how: 'chosen' });
    // The id is the one the notice carries; nothing of a person is in the entry or its key.
    expect((word as { linkId: string }).linkId).toBe(first.member!.linkId);
    expect(JSON.stringify(word) + WORD_KEY).not.toContain(SUB);
    expect(JSON.stringify(word) + WORD_KEY).not.toContain(EMAIL_SUB);
  });

  for (const fresh of [false, true]) {
    it(`the next sign-in (${fresh ? 'a new page: the word read from the store' : 'the same page'}) goes ahead: the notice is shown and /v1/login sent with google-match still unanswered; the match runs with \`link: false\``, { retry: 0 }, async () => {
      const b = memberBrowser({ auto: false });
      const first = await firstSignIn(b);
      await remembered(b, 'chosen');
      const marks: string[] = [];
      const t = fresh ? await tab(b, marks) : first.t;
      if (!fresh) (t as unknown as { vault: { o: { earlyMark: (n: string) => void } } }).vault.o.earlyMark = (n) => void marks.push(n);
      const match = holdMatch(b);
      const before = { primary: accountReads(b, ENV.rpc), second: accountReads(b, RPC_FALLBACK) };
      const s = await start(t);
      // The member's notice, with the match unanswered: nothing was sent to the API before the user's "keep".
      await until(() => written(t, s.run, 2), 'the notice');
      expect(b.backend.count('/v1/login')).toBe(1);
      const out = await finish(t, s);
      expect(out.reply.error).toBeUndefined();
      expect(out.member).toMatchObject({ how: 'chosen', linkId: first.member!.linkId });
      expect(result(out.reply).addresses).toEqual(addressesOf(pathOf(E)));
      expect(b.backend.count('/v1/login')).toBe(2);
      // The background match: the same request with `link: false`, still held.
      await match.seen;
      expect(b.backend.matchCalls.map((c) => c.link)).toEqual([true, false]);
      expect(marks).toEqual(expect.arrayContaining([LATE_MATCH_MARKS.asked, LATE_MATCH_MARKS.ahead, LATE_MATCH_MARKS.aheadMember]));
      expect(marks).not.toContain(LATE_MATCH_MARKS.waited);
      expect(whyOf(marks)).toEqual([]);
      // One `get_account` more than a member's sign-in made before: the second provider's (the first provider's is
      // the one the notice reads).
      expect(accountReads(b, RPC_FALLBACK) - before.second).toBe(1);
      match.release();
      // The late answer changes nothing.
      await sleepReal(30);
      expect(marks).not.toContain(LATE_MATCH_MARKS.disagreed);
      expect(await remembered(b, 'chosen')).toMatchObject({ how: 'chosen' });
    });
  }

  it('"Remove" on the notice of a sign-in that went ahead ends it as before, and forgets the pin and the word', { retry: 0 }, async () => {
    const b = memberBrowser({ auto: false });
    const first = await firstSignIn(b);
    await remembered(b, 'chosen');
    holdMatch(b);
    const out = await finish(first.t, await start(first.t), 'remove');
    expect(out.reply.error).toMatchObject({ code: 'login_cancelled', data: { reason: 'link_remove' } });
    expect(b.backend.count('/v1/login')).toBe(1);
    await remembered(b, null);
  });
});

describe('an automatic link: only on a remembered `silent`', () => {
  it('the awaited match said "the same person’s own Google-hosted address": no notice, `silent` remembered; the next sign-in goes ahead with no notice either', { retry: 0 }, async () => {
    const b = memberBrowser({ auto: true });
    const first = await firstSignIn(b);
    expect(first.member).toBeUndefined();
    expect(await remembered(b, 'silent')).toMatchObject({ t: 'member-link', root: hex(E), how: 'silent' });
    const marks: string[] = [];
    const t = await tab(b, marks);
    const match = holdMatch(b);
    const out = await finish(t, await start(t));
    expect(out.reply.error).toBeUndefined();
    expect(result(out.reply).addresses).toEqual(addressesOf(pathOf(E)));
    expect(out.member).toBeUndefined();
    expect(out.notices).not.toContain('member_link');
    expect(marks).toEqual(expect.arrayContaining([LATE_MATCH_MARKS.ahead, LATE_MATCH_MARKS.aheadMember]));
    expect(b.backend.matchCalls.map((c) => c.link)).toEqual([true, false]);
    // Confirm or forget: the word was used for this one sign-in and is forgotten until its own match answers.
    await remembered(b, null);
    // The late answer agrees (`linked`, hosted): only now is it remembered again, for the same link.
    const since = b.backend.accounts.get(hex(E))!.members[0]!.effective_at_ms;
    match.release();
    expect(await remembered(b, 'silent')).toEqual({ v: 1, t: 'member-link', root: hex(E), linkId: memberLinkId(hex(E), hex(G), since), how: 'silent' });
    expect(marks).not.toContain(LATE_MATCH_MARKS.disagreed);
    // And the sign-in after that goes ahead again.
    const marks3: string[] = [];
    const t3 = await tab(b, marks3);
    const third = await finish(t3, await start(t3));
    expect(third.reply.error).toBeUndefined();
    expect(marks3).toContain(LATE_MATCH_MARKS.aheadMember);
    expect(third.notices).not.toContain('member_link');
  });

  for (const [name, match] of [
    ['not Google-hosted (the notice says "by choice", worded by the match)', { ...LINKED, googleHosted: false }],
    ['another answer (the notice can’t be worded: `automatic`)', { decision: 'case_b', googleHosted: true, linkable: true, sealedEmail: SEALED }],
  ] as [string, Match][]) {
    it(`the awaited match said ${name}: nothing is remembered, and the next sign-in waits at once as before (\`pinOtherRoot\`), asking the providers nothing more`, { retry: 0 }, async () => {
      const b = memberBrowser({ auto: true, match });
      const first = await firstSignIn(b);
      expect(first.member).toBeDefined();
      await sleepReal(40);
      expect(parseMemberWord(await stored(b))).toBeNull();
      const marks: string[] = [];
      const t = await tab(b, marks);
      const before = accountReads(b, RPC_FALLBACK);
      const out = await finish(t, await start(t));
      expect(out.reply.error).toBeUndefined();
      expect(whyOf(marks)).toEqual([WHY.pinOtherRoot]);
      expect(marks).not.toContain(LATE_MATCH_MARKS.ahead);
      expect(b.backend.matchCalls.map((c) => c.link)).toEqual([true, true]);
      // Not one read more than before D1043: the second provider is never asked for the account.
      expect(accountReads(b, RPC_FALLBACK) - before).toBe(0);
    });
  }

  it('the Google account’s address changed since (design 5.7, accepted by the Tech Lead): ONE sign-in goes ahead without the notice; its background match forgets the word; the next one waits and shows the notice', { retry: 0 }, async () => {
    const b = memberBrowser({ auto: true });
    await firstSignIn(b);
    await remembered(b, 'silent');
    // Today's match would no longer say `linked`.
    b.backend.googleMatch = () => ({ decision: 'case_b', googleHosted: true, linkable: true, sealedEmail: SEALED });
    const marks: string[] = [];
    const t = await tab(b, marks);
    const second = await finish(t, await start(t));
    expect(second.reply.error).toBeUndefined();
    expect(result(second.reply).addresses).toEqual(addressesOf(pathOf(E)));
    // If the fast answer came before the notice was worded, the notice is shown (`automatic`); else not, this once.
    if (second.member) expect(second.member.how).toBe('automatic');
    await remembered(b, null);
    expect(marks).toContain(LATE_MATCH_MARKS.disagreed);
    // The next sign-in: waits for the match, and the notice is shown, worded by it.
    const marks3: string[] = [];
    const t3 = await tab(b, marks3);
    const third = await finish(t3, await start(t3));
    expect(third.reply.error).toBeUndefined();
    expect(third.member).toMatchObject({ how: 'automatic' });
    expect(whyOf(marks3)).toEqual([WHY.pinOtherRoot]);
    expect(b.backend.matchCalls.at(-1)!.link).toBe(true);
  });

  it('that one sign-in, with the match held until it has finished: no notice at all, the same wallet, then the word is forgotten', { retry: 0 }, async () => {
    const b = memberBrowser({ auto: true });
    await firstSignIn(b);
    await remembered(b, 'silent');
    b.backend.googleMatch = () => ({ decision: 'none', googleHosted: false, linkable: true });
    const marks: string[] = [];
    const t = await tab(b, marks);
    const match = holdMatch(b);
    const out = await finish(t, await start(t));
    expect(out.reply.error).toBeUndefined();
    expect(out.notices).not.toContain('member_link');
    expect(result(out.reply).addresses).toEqual(addressesOf(pathOf(E)));
    // Forgotten from the go-ahead on, whatever the match will say.
    await remembered(b, null);
    match.release();
    await until(() => marks.includes(LATE_MATCH_MARKS.disagreed), 'the late answer');
    await sleepReal(40);
    expect(parseMemberWord(await stored(b))).toBeNull();
  });

  /** A browser that remembers `silent`, and the next sign-in's page. */
  async function silentReady() {
    const b = memberBrowser({ auto: true });
    await firstSignIn(b);
    await remembered(b, 'silent');
    const marks: string[] = [];
    const t = await tab(b, marks);
    return { b, t, marks };
  }
  /** The next sign-in on a new page waits at once (nothing remembered) and, the issuer honest again, shows no notice. */
  async function nextWaits(b: Browser) {
    b.backend.googleMatch = () => LINKED;
    const marks: string[] = [];
    const t = await tab(b, marks);
    const match = holdMatch(b);
    const logins = b.backend.count('/v1/login');
    const s = await start(t);
    await match.seen;
    expect(b.backend.matchCalls.at(-1)!.link).toBe(true);
    expect(b.backend.count('/v1/login')).toBe(logins);
    expect(whyOf(marks)).toEqual([WHY.pinOtherRoot]);
    expect(marks).not.toContain(LATE_MATCH_MARKS.ahead);
    match.release();
    const out = await finish(t, s);
    expect(out.reply.error).toBeUndefined();
    expect(result(out.reply).addresses).toEqual(addressesOf(pathOf(E)));
  }

  for (const [name, down] of [
    ['fails (the issuer is down)', () => { throw new Error('issuer down'); }],
    ['is refused: the access token is another Google account’s', () => apiError(400, 'google_account_mismatch')],
    ['is refused as busy, with a retry too far off', () => apiError(503, 'unavailable', { 'retry-after': '3600' })],
  ] as [string, () => never][]) {
    it(`confirm or forget: a background match that ${name} leaves the word forgotten: the notice is skipped for ONE sign-in only; the next waits`, { retry: 0 }, async () => {
      const { b, t, marks } = await silentReady();
      b.backend.googleMatch = down;
      const out = await finish(t, await start(t));
      expect(out.reply.error).toBeUndefined();
      expect(out.notices).not.toContain('member_link');
      expect(marks).toContain(LATE_MATCH_MARKS.aheadMember);
      await sleepReal(80);
      expect(parseMemberWord(await stored(b))).toBeNull();
      await nextWaits(b);
    });
  }

  it('confirm or forget: a background match that never answers leaves the word forgotten', { retry: 0 }, async () => {
    const { b, t } = await silentReady();
    holdMatch(b);
    const out = await finish(t, await start(t));
    expect(out.reply.error).toBeUndefined();
    await remembered(b, null);
    await sleepReal(60);
    expect(parseMemberWord(await stored(b))).toBeNull();
  });

  it('a cancel during a member’s background match: the match is stopped, its answer dropped, and the word stays forgotten', { retry: 0 }, async () => {
    const { b, t } = await silentReady();
    const match = holdMatch(b);
    // The sign-in is held at /v1/login, so the cancel finds it still running.
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    b.backend.overrides.set('/v1/login', async () => {
      await gate;
      return undefined;
    });
    const s = await start(t);
    await match.seen;
    await until(() => b.backend.count('/v1/login') === 2, 'POST /v1/login');
    expect((await t.request('hana_cancelLogin')).error).toBeUndefined();
    expect((await s.pending).error).toMatchObject({ code: 'login_cancelled' });
    match.release();
    open();
    await sleepReal(60);
    expect(parseMemberWord(await stored(b))).toBeNull();
    b.backend.overrides.delete('/v1/login');
    await nextWaits(b);
  });

  it('a sign-out during a member’s background match: the word stays forgotten while the match is unanswered (a sign-out does not stop the match, as before); only its confirming answer remembers it again', { retry: 0 }, async () => {
    const { b, t } = await silentReady();
    const match = holdMatch(b);
    const out = await finish(t, await start(t));
    expect(out.reply.error).toBeUndefined();
    await match.seen;
    expect((await t.request('hana_logout')).error).toBeUndefined();
    await sleepReal(60);
    expect(parseMemberWord(await stored(b))).toBeNull();
    // The answer still says `linked`, Google-hosted: that is the confirmation.
    match.release();
    await remembered(b, 'silent');
  });

  it('a sign-out during a member’s background match that then answers something else: forgotten for good', { retry: 0 }, async () => {
    const { b, t } = await silentReady();
    b.backend.googleMatch = () => ({ decision: 'case_b', googleHosted: true, linkable: true, sealedEmail: SEALED });
    const match = holdMatch(b);
    const out = await finish(t, await start(t));
    expect(out.reply.error).toBeUndefined();
    await match.seen;
    expect((await t.request('hana_logout')).error).toBeUndefined();
    match.release();
    await sleepReal(80);
    expect(parseMemberWord(await stored(b))).toBeNull();
    await nextWaits(b);
  });

  it('a newer sign-in during a member’s background match: the older match is stopped and the word stays forgotten; the newer sign-in waits', { retry: 0 }, async () => {
    const { b, t, marks } = await silentReady();
    const match = holdMatch(b);
    const out = await finish(t, await start(t));
    expect(out.reply.error).toBeUndefined();
    await match.seen;
    expect(whyOf(marks)).toEqual([]);
    const calls = b.backend.matchCalls.length;
    const s2 = await start(t);
    await until(() => b.backend.matchCalls.length === calls + 1, 'the newer sign-in’s match');
    // Nothing remembered: it waits for the match (`link: true`), as before D1043.
    expect(b.backend.matchCalls.at(-1)!.link).toBe(true);
    expect(whyOf(marks)).toEqual([WHY.pinOtherRoot]);
    match.release();
    const second = await finish(t, s2);
    expect(second.reply.error).toBeUndefined();
    expect(result(second.reply).addresses).toEqual(addressesOf(pathOf(E)));
    // The newer sign-in waited and the match said `linked`, hosted: it is that sign-in that remembers the word again.
    await remembered(b, 'silent');
  });

  it('confirm or forget: no access token for the background match (Google refused the email permission in slot 1): it never asks the issuer, and the word stays forgotten', { retry: 0 }, async () => {
    const { b, t, marks } = await silentReady();
    const calls = b.backend.matchCalls.length;
    const pending = t.request('hana_login', { method: 'google' });
    pending.catch(() => undefined);
    const run = await popupHello(t);
    const relayKey = run.params.relayKey as Uint8Array;
    // The windows' own format: slot 1 first (here Google's refusal instead of an access token), then the ID token.
    const one = followSlot(run.params.followKey as Uint8Array, 1).id;
    b.backend.writeRelayRaw(one, await encryptRelayPayload(relayKey, one, { error: 'access_denied' } as RelayPayload));
    const token = await g.token(tokenClaims(run.params, {}, b.timers.now));
    await b.backend.writeRelay(run.params.relayId as string, relayKey, { idToken: token, access: 'follow' } as never);
    const out = await finish(t, { run, pending });
    expect(out.reply.error).toBeUndefined();
    expect(result(out.reply).addresses).toEqual(addressesOf(pathOf(E)));
    expect(marks).toContain(LATE_MATCH_MARKS.aheadMember);
    expect(out.notices).not.toContain('member_link');
    await sleepReal(80);
    expect(b.backend.matchCalls.length).toBe(calls);
    expect(parseMemberWord(await stored(b))).toBeNull();
    await nextWaits(b);
  });

  it('while a sign-in that went ahead waits for its confirmation, the store holds only that sign-in’s marker: a random value, nothing of a person, "nothing remembered" to every reader', { retry: 0 }, async () => {
    const { b, t } = await silentReady();
    holdMatch(b);
    expect((await finish(t, await start(t))).reply.error).toBeUndefined();
    const v = (await stored(b)) as Record<string, unknown>;
    expect(Object.keys(v).sort()).toEqual(['nonce', 't', 'v']);
    expect(v).toMatchObject({ v: 1, t: 'member-link-used', nonce: expect.stringMatching(/^[0-9a-f]{32}$/u) });
    expect(parseMemberWord(v)).toBeNull();
  });

  for (const [name, newer] of [
    ['another tab forgot the word (deleted)', async (b: Browser) => (await store(b)).delete(WORD_KEY)],
    ['a newer sign-in went ahead on it (its own marker is there now)', async (b: Browser) => (await store(b)).put(WORD_KEY, { v: 1, t: 'member-link-used', nonce: 'ab'.repeat(16) })],
    ['a newer sign-in remembered a word for a link made again', async (b: Browser) => (await store(b)).put(WORD_KEY, { v: 1, t: 'member-link', root: hex(E), linkId: 'cd'.repeat(32), how: 'chosen' })],
  ] as [string, (b: Browser) => Promise<void>][]) {
    it(`a confirmation that comes late never undoes what happened since: ${name}`, { retry: 0 }, async () => {
      const { b, t } = await silentReady();
      const match = holdMatch(b);
      expect((await finish(t, await start(t))).reply.error).toBeUndefined();
      await match.seen;
      await newer(b);
      const after = await stored(b);
      // The older sign-in's match now answers `linked`, Google-hosted: it writes nothing.
      match.release();
      await sleepReal(80);
      expect(await stored(b)).toEqual(after);
    });
  }

  it('two tabs: the second tab’s sign-in waits and forgets (the match no longer says "linked"); the first tab’s late confirmation does not bring the word back', { retry: 0 }, async () => {
    const { b, t } = await silentReady();
    // The first tab's background match (`link: false`) is held and would confirm; every awaited match says otherwise.
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    let lateSeen = false;
    b.backend.googleMatch = async (body) => {
      if ((body as { link?: unknown }).link !== false) return { decision: 'case_b', googleHosted: true, linkable: true, sealedEmail: SEALED };
      lateSeen = true;
      await gate;
      return LINKED;
    };
    expect((await finish(t, await start(t))).reply.error).toBeUndefined();
    await until(() => lateSeen, 'the first tab’s background match');
    const marks2: string[] = [];
    const t2 = await tab(b, marks2);
    const second = await finish(t2, await start(t2));
    expect(second.reply.error).toBeUndefined();
    expect(whyOf(marks2)).toEqual([WHY.pinOtherRoot]);
    expect(second.member).toMatchObject({ how: 'automatic' });
    await persisted(t2);
    await until(async () => (await stored(b)) === undefined, 'the second tab’s forgetting');
    open();
    await sleepReal(80);
    expect(await stored(b)).toBeUndefined();
  });

  /** The next page's store with its marker write (`putIf` of a `member-link-used` entry) replaced; counts the tries. */
  function markerWrite(b: Browser, write: (real: Awaited<ReturnType<typeof openRecordStore>>, key: string, match: (v: unknown) => boolean, record: never) => Promise<boolean>) {
    const seen = { tries: 0 };
    b.openStore = async () => {
      const real = await openRecordStore(b.idb);
      return {
        ...real,
        putIf: ((key: string, match: (v: unknown) => boolean, record: { t?: string }) => {
          if (key !== WORD_KEY || record.t !== 'member-link-used') return real.putIf(key, match, record as never);
          seen.tries += 1;
          return write(real, key, match, record as never);
        }) as typeof real.putIf,
      };
    };
    return seen;
  }
  /** The sign-in on a new page does not go ahead: it waits for the match with `wordUnwritten`, then ends well. */
  async function waitsUnwritten(b: Browser) {
    const marks: string[] = [];
    const t = await tab(b, marks);
    const match = holdMatch(b);
    const logins = b.backend.count('/v1/login');
    const s = await start(t);
    await match.seen;
    expect(b.backend.matchCalls.at(-1)!.link).toBe(true);
    expect(b.backend.count('/v1/login')).toBe(logins);
    expect(whyOf(marks)).toEqual([WHY.wordUnwritten]);
    expect(marks).not.toContain(LATE_MATCH_MARKS.ahead);
    expect(marks).toContain(LATE_MATCH_MARKS.waited);
    const held = await stored(b);
    match.release();
    const out = await finish(t, s);
    expect(out.reply.error).toBeUndefined();
    expect(result(out.reply).addresses).toEqual(addressesOf(pathOf(E)));
    return { out, held };
  }

  for (const how of ['fail', 'hang'] as const) {
    it(`the store refuses the marker write (${how}; every other write works): the sign-in does not go ahead; it waits for the match (\`wordUnwritten\`), and nothing was written`, { retry: 0, timeout: 15_000 }, async () => {
      const b = memberBrowser({ auto: true });
      await firstSignIn(b);
      await remembered(b, 'silent');
      const before = await stored(b);
      const seen = markerWrite(b, () => (how === 'hang' ? new Promise<never>(() => undefined) : Promise.reject(new Error('blocked'))));
      const { out, held } = await waitsUnwritten(b);
      expect(seen.tries).toBe(1);
      // Refused, not written: while the sign-in waited the store still held the word, never a marker.
      expect(held).toEqual(before);
      // Worded by the awaited match (`linked`, hosted): no notice, as before D1043; the word is as it was.
      expect(out.notices).not.toContain('member_link');
      expect(await remembered(b, 'silent')).toEqual(before);
    });
  }

  it('the marker write answers only after the bound (1 s): the sign-in already waits for the match and holds no marker of its own; the late answer changes nothing for it', { retry: 0, timeout: 15_000 }, async () => {
    const b = memberBrowser({ auto: true });
    await firstSignIn(b);
    await remembered(b, 'silent');
    let landed = false;
    const seen = markerWrite(b, async (real, key, match, record) => {
      await sleepReal(1_300);
      const ok = await real.putIf(key, match, record);
      landed = true;
      return ok;
    });
    const marks: string[] = [];
    const t = await tab(b, marks);
    const match = holdMatch(b);
    const s = await start(t);
    await match.seen;
    expect(landed).toBe(false);
    expect(b.backend.matchCalls.at(-1)!.link).toBe(true);
    expect(whyOf(marks)).toEqual([WHY.wordUnwritten]);
    await until(() => landed, 'the late write');
    // The store now holds a marker nobody will confirm over: forgotten. This sign-in is a waited one, as before.
    expect(parseMemberWord(await stored(b))).toBeNull();
    const running = (t.vault as unknown as { pending: { wordNonce: string | null } | null }).pending;
    expect(running).toBeTruthy();
    expect(running!.wordNonce).toBeNull();
    match.release();
    const out = await finish(t, s);
    expect(out.reply.error).toBeUndefined();
    expect(marks).not.toContain(LATE_MATCH_MARKS.ahead);
    expect(seen.tries).toBe(1);
    // Its own end (the awaited match said `linked`, hosted) remembers the word again.
    await remembered(b, 'silent');
  });

  for (const [name, other] of [
    ['forgot the word', async (b: Browser) => (await store(b)).delete(WORD_KEY)],
    ['went ahead on it (its marker is there)', async (b: Browser) => (await store(b)).put(WORD_KEY, { v: 1, t: 'member-link-used', nonce: 'ab'.repeat(16) })],
    ['remembered another link’s word', async (b: Browser) => (await store(b)).put(WORD_KEY, { v: 1, t: 'member-link', root: hex(E), linkId: 'cd'.repeat(32), how: 'silent' })],
  ] as [string, (b: Browser) => Promise<void>][]) {
    it(`two tabs: the other tab ${name} between this tab’s read of the word and its marker write: the write does not happen (the word is compared and replaced in one step) and the sign-in waits`, { retry: 0 }, async () => {
      const b = memberBrowser({ auto: true });
      await firstSignIn(b);
      await remembered(b, 'silent');
      let after: unknown;
      const seen = markerWrite(b, async (real, key, match, record) => {
        // The other tab's change lands now: after this tab read the word and was judged on it, before its write.
        await other(b);
        after = await stored(b);
        return real.putIf(key, match, record);
      });
      const { held } = await waitsUnwritten(b);
      expect(seen.tries).toBe(1);
      // What the other tab left is untouched: no marker of this sign-in over it.
      expect(held).toEqual(after);
    });
  }

  it('another tab forgot the word (the store has none): this page’s own copy is not used; the sign-in waits', { retry: 0 }, async () => {
    const b = memberBrowser({ auto: true });
    const first = await firstSignIn(b);
    await remembered(b, 'silent');
    await (await store(b)).delete(WORD_KEY);
    const marks: string[] = [];
    (first.t as unknown as { vault: { o: { earlyMark: (n: string) => void } } }).vault.o.earlyMark = (n) => void marks.push(n);
    const match = holdMatch(b);
    const s = await start(first.t);
    await match.seen;
    expect(b.backend.matchCalls.at(-1)!.link).toBe(true);
    expect(whyOf(marks)).toEqual([WHY.pinOtherRoot]);
    match.release();
    expect((await finish(first.t, s)).reply.error).toBeUndefined();
  });
});

describe('a background answer that contradicts both providers forgets the word, whatever else it says', () => {
  const CHALLENGE = { challengeId: 'c'.repeat(43), expiresAtMs: 9_999_999_999_999, to: 'a…@example.com' };
  const kinds: [string, Record<string, unknown>][] = [
    ['`case_a`', { decision: 'case_a', googleHosted: true, linkable: true, sealedEmail: SEALED }],
    ['a link token beside `linked`, Google-hosted', { ...LINKED, emailToken: '{"payload":"x","signatures":[]}', linkImmediate: true }],
    ['a code challenge beside `linked`, Google-hosted', { ...LINKED, challenge: CHALLENGE }],
  ];
  for (const auto of [true, false]) {
    for (const [name, late] of kinds) {
      it(`${auto ? 'a remembered `silent`' : 'a remembered `chosen`'}, the late answer carries ${name}: the word is forgotten, \`disagreed\` is marked, and the next sign-in waits for the match`, { retry: 0 }, async () => {
        const b = memberBrowser({ auto });
        await firstSignIn(b);
        await remembered(b, auto ? 'silent' : 'chosen');
        b.backend.googleMatch = () => late as Match;
        const marks: string[] = [];
        const t = await tab(b, marks);
        const match = holdMatch(b);
        const second = await finish(t, await start(t));
        expect(second.reply.error).toBeUndefined();
        expect(result(second.reply).addresses).toEqual(addressesOf(pathOf(E)));
        expect(marks).toContain(LATE_MATCH_MARKS.aheadMember);
        expect(b.backend.matchCalls.at(-1)!.link).toBe(false);
        match.release();
        await remembered(b, null);
        expect(marks).toContain(LATE_MATCH_MARKS.disagreed);
        // And it stays forgotten: the sign-in's own end (its word is written in the background) never brings it back.
        await sleepReal(60);
        expect(parseMemberWord(await stored(b))).toBeNull();
        // The next sign-in, with an honest issuer again: nothing remembered, so it waits at once, as before D1043.
        b.backend.googleMatch = () => LINKED;
        const marks3: string[] = [];
        const t3 = await tab(b, marks3);
        const held = holdMatch(b);
        const logins = b.backend.count('/v1/login');
        const s3 = await start(t3);
        await held.seen;
        expect(b.backend.matchCalls.at(-1)!.link).toBe(true);
        expect(b.backend.count('/v1/login')).toBe(logins);
        expect(whyOf(marks3)).toEqual([WHY.pinOtherRoot]);
        expect(marks3).not.toContain(LATE_MATCH_MARKS.ahead);
        held.release();
        const third = await finish(t3, s3);
        expect(third.reply.error).toBeUndefined();
        expect(result(third.reply).addresses).toEqual(addressesOf(pathOf(E)));
      });
    }
  }

  it('a remembered `chosen` whose late answer contradicts before the sign-in has ended: its own end does not remember the word again', { retry: 0 }, async () => {
    const b = memberBrowser({ auto: false });
    await firstSignIn(b);
    await remembered(b, 'chosen');
    b.backend.googleMatch = () => ({ decision: 'case_a', googleHosted: true, linkable: true, sealedEmail: SEALED }) as Match;
    const marks: string[] = [];
    const t = await tab(b, marks);
    const s = await start(t);
    // The notice waits for "keep": the late answer arrives first.
    await until(() => marks.includes(LATE_MATCH_MARKS.disagreed), 'the late answer');
    const out = await finish(t, s);
    expect(out.reply.error).toBeUndefined();
    expect(out.member).toMatchObject({ how: 'chosen' });
    await persisted(t);
    await sleepReal(60);
    expect(parseMemberWord(await stored(b))).toBeNull();
  });

  it('a remembered `silent` whose late answer contradicts BEFORE the notice is worded: the notice is shown in that very sign-in', { retry: 0 }, async () => {
    const b = memberBrowser({ auto: true });
    await firstSignIn(b);
    await remembered(b, 'silent');
    b.backend.googleMatch = () => ({ decision: 'case_a', googleHosted: true, linkable: true, sealedEmail: SEALED }) as Match;
    // The path's confirmation is held until the background match has answered.
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    b.backend.rpcGate = (body, endpoint) => (endpoint === RPC_FALLBACK && isView(body, 'get_identity') && argsOf(body).sub === E.sub ? gate : undefined);
    const marks: string[] = [];
    const t = await tab(b, marks);
    const s = await start(t);
    await until(() => marks.includes(LATE_MATCH_MARKS.disagreed), 'the late answer');
    open();
    b.backend.rpcGate = null;
    const out = await finish(t, s);
    expect(out.reply.error).toBeUndefined();
    expect(out.member).toMatchObject({ how: 'automatic' });
    await remembered(b, null);
  });
});

describe('everyone else waits for google-match exactly as before', () => {
  /** A browser that remembers `chosen` for G's link to E, and the next sign-in's page. */
  async function ready(auto = false) {
    const b = memberBrowser({ auto });
    await firstSignIn(b);
    await remembered(b, auto ? 'silent' : 'chosen');
    const marks: string[] = [];
    const t = await tab(b, marks);
    return { b, t, marks };
  }
  /** The sign-in waits (the match is awaited with `link: true`, nothing sent to the API before it), then ends well. */
  async function waits(r: Awaited<ReturnType<typeof ready>>, why: string, path: string | null = pathOf(E)) {
    const { b, t, marks } = r;
    const match = holdMatch(b);
    const logins = b.backend.count('/v1/login');
    const s = await start(t);
    await match.seen;
    expect(b.backend.matchCalls.at(-1)!.link).toBe(true);
    expect(b.backend.count('/v1/login')).toBe(logins);
    expect(written(t, s.run, 2)).toBe(false);
    expect(marks).not.toContain(LATE_MATCH_MARKS.ahead);
    expect(whyOf(marks)).toEqual([why]);
    match.release();
    const out = await finish(t, s);
    // `path` null: a lie about the identity itself. What happens after the wait is D263's own business, as before
    // (the path a member opens must be confirmed by both providers): it never opens another wallet.
    if (path === null) {
      if (!out.reply.error) expect(result(out.reply).addresses).toEqual(addressesOf(pathOf(E)));
      else expect(out.reply.error).toMatchObject({ code: 'api_unavailable' });
      return out;
    }
    expect(out.reply.error).toBeUndefined();
    expect(result(out.reply).addresses).toEqual(addressesOf(path));
    return out;
  }
  const lie = (b: Browser, endpoint: string, method: 'get_identity' | 'get_account', over: (honest: Record<string, unknown>) => unknown) =>
    b.backend.viewLies.set(endpoint, (m, args) => {
      if (m !== method || args.provider !== G.provider || args.sub !== G.sub) return undefined;
      return over((method === 'get_identity' ? b.backend.identityView(G.provider, G.sub) : b.backend.accountView(G.provider, G.sub)) as Record<string, unknown>);
    });
  const mine = (a: Record<string, unknown>, over: Record<string, unknown>) => ({ ...a, members: (a.members as Record<string, unknown>[]).map((m) => (m.key === hex(G) ? { ...m, ...over } : m)) });
  const RETIRING = { requested_by: hex(E), requested_at_ms: 1, effective_at_ms: 2, in_force: false, in_force_at_ms: null, recorded: false };

  it('unlinked on chain while BOTH providers still say member (both stale or lying): the sign-in goes ahead, and the contract and the pairing check decide as before: the shared wallet never opens', { retry: 0 }, async () => {
    const r = await ready();
    const { b, t, marks } = r;
    const was = { id: b.backend.identityView(G.provider, G.sub), account: b.backend.accountView(G.provider, G.sub) };
    // The chain's truth: G is on its own (the API and the contract answer from it). Both providers answer as before.
    b.backend.accounts.clear();
    b.backend.opened.add(hex(G));
    for (const endpoint of [ENV.rpc, RPC_FALLBACK]) {
      b.backend.viewLies.set(endpoint, (m, args) => (args.provider !== G.provider || args.sub !== G.sub ? undefined : m === 'get_identity' ? was.id : m === 'get_account' ? was.account : undefined));
    }
    const out = await finish(t, await start(t));
    expect(marks).toContain(LATE_MATCH_MARKS.aheadMember);
    // The contract opened the session on G's own path (its state is the truth); the key it brings is not the one for
    // E's path, and the pairing check refuses it. E's wallet never opens.
    expect(out.reply.error).toMatchObject({ code: 'pairing_failed' });
    expect(out.reply.result).toBeUndefined();
  });

  it('a new browser (no pin): as before, `notOwn`, and nothing more is asked', { retry: 0 }, async () => {
    const b = memberBrowser({ auto: false });
    const marks: string[] = [];
    const t = await tab(b, marks);
    const out = await finish(t, await start(t));
    expect(out.reply.error).toBeUndefined();
    expect(whyOf(marks)).toEqual([WHY.notOwn]);
    expect(accountReads(b, RPC_FALLBACK)).toBe(0);
  });

  it('staff’s switch off (`lateMatch: false`): nothing is asked and nothing marked, word or not', { retry: 0 }, async () => {
    const r = await ready();
    r.b.backend.app = { ...r.b.backend.app, lateMatch: false };
    const t = await tab(r.b, r.marks);
    const before = accountReads(r.b, RPC_FALLBACK);
    const out = await finish(t, await start(t));
    expect(out.reply.error).toBeUndefined();
    expect(r.marks.filter((m) => m.startsWith('hana-match:'))).toEqual([]);
    expect(r.b.backend.matchCalls.at(-1)!.link).toBe(true);
    expect(accountReads(r.b, RPC_FALLBACK) - before).toBe(0);
  });

  it('one provider says the identity is on its own (the other still says member): waits; that answer alone already rules it out (`pinOtherRoot`), and the sign-in is then refused as before (the providers dispute the path)', { retry: 0 }, async () => {
    const r = await ready();
    lie(r.b, RPC_FALLBACK, 'get_identity', (h) => ({ key: h.key, status: 'own', opened: false, account_epoch: h.account_epoch }));
    await waits(r, WHY.pinOtherRoot, null);
  });

  it('the providers differ on the account’s epoch: `disagree`', { retry: 0 }, async () => {
    const r = await ready();
    lie(r.b, RPC_FALLBACK, 'get_identity', (h) => ({ ...h, account_epoch: (h.account_epoch as number) + 1 }));
    await waits(r, WHY.disagree, null);
  });

  it('unlinked since the pin was written (both providers say own): `pinOtherRoot`, and D263 confirms the changed path as before', { retry: 0 }, async () => {
    const r = await ready();
    r.b.backend.accounts.clear();
    r.b.backend.opened.add(hex(G));
    r.b.backend.googleMatch = () => ({ decision: 'case_b', googleHosted: true, linkable: true, sealedEmail: SEALED });
    await waits(r, WHY.pinOtherRoot, pathOf(G));
    // The pin now names the identity itself: the word for the old root went with it.
    await remembered(r.b, null);
  });

  it('a link still waiting (`pending` on both): `pinOtherRoot`, and the sign-in ends in the waiting-link error as before', { retry: 0 }, async () => {
    const r = await ready();
    r.b.backend.accounts.get(hex(E))!.members[0]!.active = false;
    r.b.backend.googleMatch = () => ({ decision: 'pending', googleHosted: true, linkable: false });
    const match = holdMatch(r.b);
    const s = await start(r.t);
    await match.seen;
    expect(r.b.backend.matchCalls.at(-1)!.link).toBe(true);
    expect(whyOf(r.marks)).toEqual([WHY.pinOtherRoot]);
    match.release();
    expect((await s.pending).error).toMatchObject({ code: 'link_pending' });
  });

  it('the link was made again (another time: another link): `memberWord`; the waited sign-in then remembers the new link', { retry: 0 }, async () => {
    const r = await ready();
    const m = r.b.backend.accounts.get(hex(E))!.members[0]!;
    const old = ((await stored(r.b)) as { linkId: string }).linkId;
    m.effective_at_ms -= 1_000;
    await waits(r, WHY.memberWord);
    await until(async () => ((await stored(r.b)) as { linkId: string } | undefined)?.linkId === memberLinkId(hex(E), hex(G), m.effective_at_ms), 'the new link remembered');
    expect(((await stored(r.b)) as { linkId: string }).linkId).not.toBe(old);
  });

  it('a link remembered as `chosen` that both providers now call automatic: `memberNotice` (only the match can word it)', { retry: 0 }, async () => {
    const r = await ready();
    r.b.backend.accounts.get(hex(E))!.members[0]!.auto = true;
    const out = await waits(r, WHY.memberNotice);
    // Worded by the match (`linked`, hosted): silent, and that is what is remembered now.
    expect(out.member).toBeUndefined();
    await remembered(r.b, 'silent');
  });

  for (const [name, endpoint, method, over, why] of [
    ['the second provider says `auto` for a link the first calls by choice', RPC_FALLBACK, 'get_account', (a: Record<string, unknown>) => mine(a, { auto: true }), WHY.accountDisagree],
    ['the first provider’s account lists the member as not active', ENV.rpc, 'get_account', (a: Record<string, unknown>) => mine(a, { active: false }), WHY.accountMismatch],
    ['the second provider’s account lists the identity as unlinked', RPC_FALLBACK, 'get_account', (a: Record<string, unknown>) => ({ ...a, unlinked: [hex(G)] }), WHY.accountMismatch],
    ['the second provider’s account answer is malformed', RPC_FALLBACK, 'get_account', () => ({ root: 'x' }), WHY.accountMalformed],
    ['the second provider says "no account"', RPC_FALLBACK, 'get_account', () => null, WHY.accountMismatch],
    ['the second provider’s account shows a removal of the root', RPC_FALLBACK, 'get_account', (a: Record<string, unknown>) => ({ ...a, retirement: RETIRING }), WHY.memberRetiring],
    ['the first provider’s identity answer shows a removal of the root', ENV.rpc, 'get_identity', (v: Record<string, unknown>) => ({ ...v, retirement: RETIRING }), WHY.memberRetiring],
    ['the second provider’s identity answer has a link time in the future', RPC_FALLBACK, 'get_identity', (v: Record<string, unknown>) => ({ ...v, effective_at_ms: 9_999_999_999_999 }), WHY.memberRoot],
  ] as [string, string, 'get_identity' | 'get_account', (h: Record<string, unknown>) => unknown, string][]) {
    it(`${name}: waits (${why.slice('hana-match:why-'.length)})`, { retry: 0 }, async () => {
      const r = await ready();
      lie(r.b, endpoint, method, over);
      await waits(r, why, method === 'get_identity' ? null : pathOf(E));
    });
  }

  it('the second provider does not answer `get_account`: waits (`accountUnread`)', { retry: 0 }, async () => {
    const r = await ready();
    r.b.backend.rpcGate = (body, endpoint) => (endpoint === RPC_FALLBACK && isView(body, 'get_account') && argsOf(body).sub === G.sub ? Promise.reject(new Error('down')) : undefined);
    await waits(r, WHY.accountUnread);
  });

  it('the second provider’s `get_account` is slow: no answer by the grace, the match is awaited (`slow`)', { retry: 0 }, async () => {
    const r = await ready();
    r.b.backend.rpcGate = (body, endpoint) => (endpoint === RPC_FALLBACK && isView(body, 'get_account') ? new Promise(() => undefined) : undefined);
    const match = holdMatch(r.b);
    const s = await start(r.t);
    await until(() => r.b.timers.dueAt().includes(r.b.timers.now + TEST_STANDING_GRACE_MS), 'the grace timer');
    expect(match.arrived()).toBe(false);
    r.b.timers.advance(TEST_STANDING_GRACE_MS);
    await match.seen;
    expect(r.b.backend.matchCalls.at(-1)!.link).toBe(true);
    expect(whyOf(r.marks)).toEqual([WHY.slow]);
    r.b.backend.rpcGate = null;
    match.release();
    expect((await finish(r.t, s)).reply.error).toBeUndefined();
  });

  // One stored word per test: three browsers of two sign-ins each in one test ran past vitest's 5 s on a loaded machine.
  for (const [name, bad] of [
    ['a link id of another shape', { v: 1, t: 'member-link', root: hex(E), linkId: 'x', how: 'chosen' }],
    ['another root', { v: 1, t: 'member-link', root: hex(G), linkId: 'ab'.repeat(32), how: 'chosen' }],
    ['a bare string', 'chosen'],
  ] as const) {
    it(`a stored word of another shape, or for another root (${name}), is "nothing remembered": \`pinOtherRoot\` at once`, { retry: 0 }, async () => {
      const r = await ready();
      await (await store(r.b)).put(WORD_KEY, bad as never);
      const before = accountReads(r.b, RPC_FALLBACK);
      const match = holdMatch(r.b);
      const s = await start(r.t);
      await match.seen;
      expect(whyOf(r.marks)).toEqual([WHY.pinOtherRoot]);
      expect(accountReads(r.b, RPC_FALLBACK) - before).toBe(0);
      match.release();
      expect((await finish(r.t, s)).reply.error).toBeUndefined();
    });
  }
});
