// Two sign-in speed cuts of 2026-12-09 (dated lines under D995 and D994). Neither changes what is checked, only when
// work that was already done is begun.
// Cut A (D995): the wallet's banners for the `leave` notice are read before the sign-in's path read answers, for every
//   sign-in: the read begun when the token arrived is used after an awaited google-match too, and a sign-in without one
//   begins its own beside the path read. Used only under D995's conditions, exactly: the device's pin names no other
//   root, the same path, the same identity, no link, and at most EARLY_PATH_MAX_AGE_MS old.
//   A failed read is made once more, for every sign-in (D995 item 17).
// Cut B (D994 item 11): the left-hand side of the key's pairing check is computed during the NEAR wait; a path that
//   moved gets its own (packages/core/test/ckd.test.ts has decryptCkd's own rules). The app key and the derive
//   signature stay at the chain step (making them earlier was built, reviewed and removed).
// Every order below is pinned by a gate the test opens (a held read, a held request) or by the test's clock
// (`fakePerf`, `timers.advance`), never by the machine's speed; none of these tests is retried.
import { bls12_381 as bls } from '@noble/curves/bls12-381';
import {
  type FollowNotice,
  type RelayPayload,
  autoLinkNonce,
  base64Decode,
  ckdAppId,
  ckdPayload,
  decryptCkd,
  decryptRelayValue,
  encryptRelayPayload,
  followSlot,
  fromUtf8,
  identityKey,
  isFollowNotice,
  linkedCkdPayload,
  newAppKey,
  sessionHashOf,
  sessionMessage,
  verifyEd25519,
} from '@hana-id/core';
import { deriveWalletAddresses, extractPrk } from '@hana-id/core/derivation';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { HanaEnv } from '../../src/hana-env.ts';
import { VaultError } from '../../src/vault/errors.ts';
import { CHECK_AHEAD_AFTER_MS, EARLY_PATH_MAX_AGE_MS, LATE_MATCH_MARKS, LEAVE_BANNERS_WAIT_MS, LOGIN_PENDING_MS, type PopupWatch } from '../../src/vault/login.ts';
import { openRecordStore } from '../../src/vault/record.ts';
import {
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
  TEST_CHECK_AHEAD_AFTER_MS,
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
  vi.restoreAllMocks();
  for (const t of tabs.splice(0)) {
    t.close();
    t.browser.timers.dispose();
  }
});

type Ref = { provider: string; sub: string };
const G: Ref = { provider: 'google', sub: SUB };
const E: Ref = { provider: 'email', sub: EMAIL_SUB };
/** A third identity, only ever a pending member (a banner). */
const P: Ref = { provider: 'email', sub: `e1.${'P'.repeat(43)}` };
const ik = (r: Ref) => identityKey(SCOPE, r.provider, r.sub);
const hex = (r: Ref) => Buffer.from(ik(r)).toString('hex');
const pathOf = (r: Ref) => `${SCOPE}#${r.provider}#${r.sub}#0`;
/** Email login and two NEAR providers: the env in which a Google sign-in asks the providers (D995). */
const ENV2: HanaEnv = Object.freeze({ ...EMAIL_ENV, rpcFallback: RPC_FALLBACK });
const ACCESS = 'ya29.test';
const SEALED = `se1.${'A'.repeat(60)}`;
const PENDING_BANNER = { provider: 'email', status: 'pending', effectiveAtMs: expect.any(Number), fresh: false };

function addressesOf(path: string) {
  const key = newAppKey();
  return deriveWalletAddresses(extractPrk(decryptCkd(mpcAnswer(key.publicKey.AppPublicKeyPV.pk1, path), key.a, ckdAppId(ENV.signer, path), ENV.ckdNetworkKey)));
}

/** A browser; `email`: the app offers email login (else it is a Google-only app that records the address, D269). */
function browser(o: { email?: boolean; opened?: Ref[]; app?: Record<string, unknown> } = {}): Browser {
  const b = new Browser();
  if (o.email) {
    enableEmail(b.backend, issuer);
    b.backend.googleMatch = () => ({ decision: 'none', googleHosted: true, linkable: true, sealedEmail: SEALED });
  }
  for (const r of o.opened ?? []) b.backend.opened.add(hex(r));
  if (o.app) b.backend.app = { ...b.backend.app, ...o.app };
  return b;
}

async function tab(b: Browser, o: { env?: HanaEnv; watch?: Partial<PopupWatch>; marks?: string[]; fakePerf?: boolean; loginFlow?: TabOptions['loginFlow'] } = {}): Promise<Tab> {
  const t = await readyTab(b, {
    googleJwk: g.jwk,
    env: o.env ?? EMAIL_ENV,
    sdk: '0.6.0',
    ...(o.fakePerf ? { fakePerf: true } : {}),
    ...(o.loginFlow ? { loginFlow: o.loginFlow } : {}),
    options: { googleEmailFlow: 'token_first', popupWatch: { pollMs: 5, graceMs: 20, ...o.watch }, earlyMark: (n) => void o.marks?.push(n) },
  });
  tabs.push(t);
  return t;
}

/** Waits (real time, bounded) until `ok`: the order a test pins, never a guess at the machine's speed. */
const until = async (ok: () => boolean, what: string): Promise<void> => {
  const end = Date.now() + 4_000;
  while (!ok()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleepReal(2);
  }
};

function gateOf() {
  let open!: () => void;
  const gate = new Promise<void>((r) => (open = r));
  return { gate, open: () => open() };
}

const argsOf = (params: Record<string, unknown>) => JSON.parse(fromUtf8(base64Decode(params.args_base64 as string))) as Ref;
const isRead = (body: { params: Record<string, unknown> }, method: string, who?: Ref) => {
  if (body.params.method_name !== method) return false;
  if (!who) return true;
  const a = argsOf(body.params);
  return a.provider === who.provider && a.sub === who.sub;
};
/** `get_account` reads sent so far, of `who`'s account or of any. */
const accountReads = (b: Browser, who?: Ref) => b.backend.rpcCalls.filter((c) => isRead(c, 'get_account', who)).length;

/** Holds the vault's own path read (`get_identity` of `who` on the first provider) from its `nth` on, until `open()`. */
function holdPathRead(b: Browser, who: Ref, nth = 1) {
  const { gate, open } = gateOf();
  let seen = 0;
  let reached!: () => void;
  const held = new Promise<void>((r) => (reached = r));
  const before = b.backend.rpcGate;
  b.backend.rpcGate = (body, endpoint) => {
    if (endpoint === ENV.rpc && isRead(body, 'get_identity', who) && ++seen >= nth) {
      reached();
      return gate;
    }
    return before?.(body, endpoint);
  };
  return { open, held };
}

/** google-match held until `release()`; `seen` settles when the request arrives. */
function holdMatch(b: Browser) {
  const answer = b.backend.googleMatch!;
  const { gate, open } = gateOf();
  let seen!: () => void;
  const was = new Promise<void>((r) => (seen = r));
  b.backend.googleMatch = async (body) => {
    seen();
    await gate;
    return answer(body);
  };
  return { release: open, seen: was };
}

/** Holds POST /v1/login (or `path`) until `release(answer)`: undefined lets the fake API answer it as usual. */
function holdLogin(b: Browser, path = '/v1/login'): { release(answer?: Response): void; seen: Promise<void> } {
  let open!: (r: Response | undefined) => void;
  const gate = new Promise<Response | undefined>((r) => (open = r));
  let seen!: () => void;
  const was = new Promise<void>((r) => (seen = r));
  b.backend.overrides.set(path, () => {
    seen();
    return gate;
  });
  return { release: (answer) => open(answer), seen: was };
}

type Started = { run: LoginRun; pending: ReturnType<Tab['request']>; token: string };

/** The window's hello for a sign-in just asked for. */
async function hello(t: Tab, method?: 'google' | 'email'): Promise<{ run: LoginRun; pending: ReturnType<Tab['request']> }> {
  const pending = t.request('hana_login', method ? { method } : undefined);
  pending.catch(() => undefined);
  return { run: await popupHello(t), pending };
}

/** Google's answer under token_first: the access token in slot 1 first, then the ID token with `access: 'follow'`. */
async function googleAnswer(t: Tab, run: LoginRun): Promise<string> {
  const relayKey = run.params.relayKey as Uint8Array;
  const { id } = followSlot(run.params.followKey as Uint8Array, 1);
  t.browser.backend.writeRelayRaw(id, await encryptRelayPayload(relayKey, id, { accessToken: ACCESS } as RelayPayload));
  const token = await g.token(tokenClaims(run.params, {}, t.browser.timers.now));
  await t.browser.backend.writeRelay(run.params.relayId as string, relayKey, { idToken: token, access: 'follow' } as RelayPayload);
  return token;
}

async function startGoogle(t: Tab, method?: 'google'): Promise<Started> {
  const { run, pending } = await hello(t, method);
  return { run, pending, token: await googleAnswer(t, run) };
}

async function startEmail(t: Tab): Promise<Started> {
  const { run, pending } = await hello(t, 'email');
  const token = await issuer.token(emailClaims(run.params, {}, t.browser.timers.now));
  await t.browser.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { idToken: token });
  return { run, pending, token };
}

async function notice(t: Tab, run: LoginRun, n: number): Promise<FollowNotice> {
  const { id } = followSlot(run.params.followKey as Uint8Array, n);
  return decryptRelayValue(run.params.relayKey as Uint8Array, id, await t.browser.backend.takeRelay(id), isFollowNotice);
}
const written = (t: Tab, run: LoginRun, n: number): boolean => t.browser.backend.relay.has(followSlot(run.params.followKey as Uint8Array, n).id);
const loginBody = (t: Tab) => t.browser.backend.calls.filter((c) => c.path === '/v1/login').at(-1)?.body as Record<string, unknown> | undefined;
const result = (reply: { result?: unknown }) => reply.result as { addresses: unknown; timings: Record<string, number> };

/** A record store whose pin reads fail (the device's pin can't be read). */
function failingPins(b: Browser) {
  b.openStore = async () => {
    const store = await openRecordStore(b.idb);
    return { ...store, get: (key: string) => (key.startsWith('pin|') ? Promise.reject(new Error('blocked')) : store.get(key)) };
  };
}

describe('cut A: the banners read for `leave` begins before the path read answers', { retry: 0 }, () => {
  describe('a sign-in with no read from the token’s arrival begins one beside its path read', () => {
    const kinds: [string, () => Browser, (t: Tab) => Promise<Started>, Ref][] = [
      ['an app without email login', () => browser(), (t) => startGoogle(t), G],
      ['an email-code sign-in', () => browser({ email: true }), (t) => startEmail(t), E],
    ];
    for (const [name, make, start, who] of kinds) {
      it(`${name}: the read is sent while the path read is unanswered; \`leave\` carries it; not one read more than before`, async () => {
        const b = make();
        b.backend.opened.add(hex(who));
        b.backend.link(who, P, { active: false, effectiveAtMs: START_MS + 24 * 3_600_000 });
        const path = holdPathRead(b, who);
        const hold = holdLogin(b);
        const t = await tab(b);
        const { run, pending } = await start(t);
        await path.held;
        // The path read has not answered, and the wallet's banners are already being read (once, for its own path).
        await until(() => accountReads(b, who) === 1, 'the banners read beside the path read');
        expect(b.backend.count('/v1/login')).toBe(0);
        expect(written(t, run, 2)).toBe(false);
        path.open();
        await hold.seen;
        expect(await notice(t, run, 2)).toEqual({ t: 'leave', banners: [PENDING_BANNER] });
        // That one read served the notice: none was made again at the chain step.
        expect(accountReads(b)).toBe(1);
        hold.release();
        const reply = await pending;
        expect(reply.error).toBeUndefined();
        expect(result(reply).addresses).toEqual(addressesOf(pathOf(who)));
      });
    }

    it('it is what `leave` carries even when the account changes before the path read answers (a banner at most as old as the read, as D995 accepts)', async () => {
      const b = browser({ opened: [G] });
      b.backend.link(G, P, { active: false, effectiveAtMs: START_MS + 24 * 3_600_000 });
      const path = holdPathRead(b, G);
      const hold = holdLogin(b);
      const t = await tab(b);
      const { run, pending } = await startGoogle(t);
      await path.held;
      await until(() => accountReads(b, G) === 1, 'the banners read');
      await sleepReal(10);
      b.backend.accounts.clear();
      path.open();
      await hold.seen;
      expect(await notice(t, run, 2)).toEqual({ t: 'leave', banners: [PENDING_BANNER] });
      hold.release();
      expect((await pending).error).toBeUndefined();
      // The last word reads the account itself, as before: it has no banner left.
      expect(await notice(t, run, 4)).toEqual({ t: 'done', banners: [] });
    });
  });

  describe('its age: used only at most EARLY_PATH_MAX_AGE_MS after it began', () => {
    it('production’s bound is D980’s 5 s', () => {
      expect(EARLY_PATH_MAX_AGE_MS).toBe(5_000);
    });

    for (const [over, name] of [
      [0, 'exactly the bound old when the path read answers: used (one read)'],
      [1, 'one millisecond over: dropped, and the banners are read again now (two reads); `leave` carries the newer answer'],
    ] as const) {
      it(`a read begun beside the path read, ${name}`, async () => {
        const b = browser({ opened: [G] });
        b.backend.link(G, P, { active: false, effectiveAtMs: START_MS + 24 * 3_600_000 });
        const path = holdPathRead(b, G);
        const hold = holdLogin(b);
        const t = await tab(b, { fakePerf: true });
        const { run, pending } = await startGoogle(t);
        await path.held;
        await until(() => accountReads(b, G) === 1, 'the banners read');
        await sleepReal(10);
        // The account changes and the test's clock moves while the path read is held.
        b.backend.accounts.clear();
        b.timers.perf += EARLY_PATH_MAX_AGE_MS + over;
        path.open();
        await hold.seen;
        expect(await notice(t, run, 2)).toEqual({ t: 'leave', banners: over ? [] : [PENDING_BANNER] });
        expect(accountReads(b)).toBe(over ? 2 : 1);
        hold.release();
        expect((await pending).error).toBeUndefined();
      });
    }
  });

  describe('after an awaited google-match, the read the token’s arrival began is the one used', () => {
    /** A first-time Google user (both providers: no wallet yet): the sign-in asks, then waits for the match. */
    async function waited(o: { fakePerf?: boolean } = {}) {
      const b = browser({ email: true });
      b.backend.link(G, P, { active: false, effectiveAtMs: START_MS + 24 * 3_600_000 });
      const match = holdMatch(b);
      const hold = holdLogin(b);
      const marks: string[] = [];
      const t = await tab(b, { env: ENV2, marks, ...o });
      const started = await startGoogle(t, 'google');
      await match.seen;
      expect(marks).toContain(LATE_MATCH_MARKS.waited);
      await until(() => accountReads(b, G) === 1, 'the banners read begun at the token');
      await sleepReal(10);
      return { b, t, match, hold, marks, ...started };
    }

    it('the same identity, the same path, no link, under the bound: `leave` carries that read, and no other is made (it used to be read again)', async () => {
      const { b, t, match, hold, run, pending } = await waited();
      // What the account says now is not what `leave` carries: the read is the token's.
      b.backend.accounts.clear();
      match.release();
      await hold.seen;
      expect(b.backend.matchCalls.map((c) => c.link)).toEqual([true]);
      expect(await notice(t, run, 2)).toEqual({ t: 'leave', banners: [PENDING_BANNER] });
      expect(accountReads(b)).toBe(1);
      hold.release();
      const reply = await pending;
      expect(reply.error).toBeUndefined();
      expect(result(reply).addresses).toEqual(addressesOf(pathOf(G)));
    });

    it('exactly the bound old when the match answers: still used', async () => {
      const { b, t, match, hold, run, pending } = await waited({ fakePerf: true });
      b.backend.accounts.clear();
      b.timers.perf += EARLY_PATH_MAX_AGE_MS;
      match.release();
      await hold.seen;
      expect(await notice(t, run, 2)).toEqual({ t: 'leave', banners: [PENDING_BANNER] });
      expect(accountReads(b)).toBe(1);
      hold.release();
      expect((await pending).error).toBeUndefined();
    });

    it('one millisecond over: dropped; a new read is begun beside the path read (sent while that read is unanswered), and `leave` carries the new answer', async () => {
      const { b, t, match, hold, run, pending } = await waited({ fakePerf: true });
      b.backend.accounts.clear();
      b.timers.perf += EARLY_PATH_MAX_AGE_MS + 1;
      // D980's early path read is as old, so the path is read again: that read is held.
      const path = holdPathRead(b, G);
      match.release();
      await path.held;
      await until(() => accountReads(b, G) === 2, 'the new banners read, beside the path read');
      expect(b.backend.count('/v1/login')).toBe(0);
      path.open();
      await hold.seen;
      expect(await notice(t, run, 2)).toEqual({ t: 'leave', banners: [] });
      expect(accountReads(b)).toBe(2);
      hold.release();
      expect((await pending).error).toBeUndefined();
    });

    it('a link (the match attached one): no `leave` at all, and the read is used for nothing', async () => {
      const b = browser({ email: true, opened: [E] });
      const hold = holdLogin(b);
      const t = await tab(b, { env: ENV2 });
      const { run, pending } = await hello(t, 'google');
      const session = { signer: ENV.signer, scopeId: SCOPE, sessionPublicKey: run.params.sessionPublicKey as Uint8Array, expiresAtMs: run.params.expiresAtMs as number, keyIndex: run.params.keyIndex as number, maxUses: run.params.maxUses as number, salt: run.params.salt as Uint8Array };
      const nonce = autoLinkNonce({ signer: ENV.signer, scopeId: SCOPE, sessionHash: sessionHashOf(session), sessionIk: ik(G), join: 1, joinerIk: ik(G), targetRootIk: ik(E), targetEpoch: 0, immediate: true });
      const emailToken = await issuer.token(emailClaims(run.params, { nonce }, b.timers.now));
      b.backend.googleMatch = () => ({ decision: 'case_a', googleHosted: true, linkable: true, emailToken, linkImmediate: true });
      await googleAnswer(t, run);
      await hold.seen;
      // The read begun at the token (for G's own path) was made; the linked sign-in opens E's wallet and lets no window go.
      expect(accountReads(b, G)).toBeGreaterThanOrEqual(1);
      const body = loginBody(t)!;
      expect(body.linkJwt).toBe(emailToken);
      await sleepReal(20);
      expect(written(t, run, 2)).toBe(false);
      hold.release();
      const reply = await pending;
      expect(reply.error).toBeUndefined();
      expect(result(reply).addresses).toEqual(addressesOf(pathOf(E)));
      expect((await notice(t, run, 2)).t).toBe('done');
    });

    it('the user switches to an email that is an active member of the Google identity’s wallet: the same path, another identity; the Google identity’s read (its view of the members) is not used', async () => {
      // G's wallet, not yet recorded as opened (so the Google sign-in waits for the match); E is its member since a moment ago.
      const b = browser({ email: true });
      b.backend.link(G, E, { active: true, auto: false });
      b.backend.googleMatch = () => ({ decision: 'case_a', googleHosted: false, linkable: true, challenge: { challengeId: 'C'.repeat(43), expiresAtMs: 1, to: 'a…@example.com' } });
      const hold = holdLogin(b);
      const t = await tab(b, { env: ENV2 });
      const { run, pending } = await startGoogle(t, 'google');
      expect((await notice(t, run, 2)).t).toBe('link_code');
      await until(() => accountReads(b, G) >= 1, 'the Google identity’s read');
      const { id } = followSlot(run.params.followKey as Uint8Array, 3);
      b.backend.writeRelayValue(id, await encryptRelayPayload(run.params.relayKey as Uint8Array, id, { idToken: await issuer.token(emailClaims(run.params, {}, b.timers.now)), as: 'session' } as RelayPayload));
      // D865: the member's own notice first; it keeps the link.
      expect((await notice(t, run, 4)).t).toBe('member_link');
      const slot5 = followSlot(run.params.followKey as Uint8Array, 5);
      b.backend.writeRelayValue(slot5.id, await encryptRelayPayload(run.params.relayKey as Uint8Array, slot5.id, { choice: 'keep' } as unknown as RelayPayload));
      await hold.seen;
      // As the member sees the wallet: its own link is no banner. (As the root, G, sees it: one, with Remove.)
      expect(await notice(t, run, 6)).toEqual({ t: 'leave', banners: [] });
      hold.release();
      const reply = await pending;
      expect(reply.error).toBeUndefined();
      expect(result(reply).addresses).toEqual(addressesOf(pathOf(G)));
    });

    it('another identity (the user signs in with email instead): the Google identity’s read is not used; the email wallet’s banners are read beside its own path read', async () => {
      const b = browser({ email: true, opened: [E] });
      // G's own account has a banner; E's wallet has none. `leave` must speak of E's wallet.
      b.backend.link(G, P, { active: false, effectiveAtMs: START_MS + 24 * 3_600_000 });
      b.backend.googleMatch = () => ({ decision: 'case_a', googleHosted: false, linkable: true, challenge: { challengeId: 'C'.repeat(43), expiresAtMs: 1, to: 'a…@example.com' } });
      const path = holdPathRead(b, E);
      const hold = holdLogin(b);
      const t = await tab(b, { env: ENV2 });
      const { run, pending } = await startGoogle(t, 'google');
      expect((await notice(t, run, 2)).t).toBe('link_code');
      await until(() => accountReads(b, G) >= 1, 'the Google identity’s read');
      const { id } = followSlot(run.params.followKey as Uint8Array, 3);
      b.backend.writeRelayValue(id, await encryptRelayPayload(run.params.relayKey as Uint8Array, id, { idToken: await issuer.token(emailClaims(run.params, {}, b.timers.now)), as: 'session' } as RelayPayload));
      await path.held;
      await until(() => accountReads(b, E) === 1, 'the email wallet’s banners read, beside its path read');
      path.open();
      await hold.seen;
      expect(await notice(t, run, 4)).toEqual({ t: 'leave', banners: [] });
      expect(accountReads(b, E)).toBe(1);
      hold.release();
      const reply = await pending;
      expect(reply.error).toBeUndefined();
      expect(result(reply).addresses).toEqual(addressesOf(pathOf(E)));
    });
  });

  describe('never begun where D995’s read is not: the pin, the window, the switch', () => {
    it('the device’s pin names another root (a member last time): no read of the identity’s own account is begun for banners; `leave` carries the shared wallet’s, read once the path is known', async () => {
      // `lateMatch: false`: nothing is begun at the token (`startAhead`), so the read beside the path read is the one under test.
      const b = browser({ email: true, opened: [E], app: { lateMatch: false } });
      b.backend.link(E, G, { auto: true });
      b.backend.link(E, P, { active: false, effectiveAtMs: START_MS + 24 * 3_600_000 });
      b.backend.googleMatch = () => ({ decision: 'linked', googleHosted: true, linkable: false, sealedEmail: SEALED });
      const t = await tab(b, { env: ENV2 });
      const first = await startGoogle(t, 'google');
      expect(result(await first.pending).addresses).toEqual(addressesOf(pathOf(E)));
      await persisted(t);
      const before = { own: accountReads(b, G), root: accountReads(b, E) };
      const hold = holdLogin(b);
      const second = await startGoogle(t, 'google');
      await hold.seen;
      expect(await notice(t, second.run, 2)).toEqual({ t: 'leave', banners: [PENDING_BANNER] });
      // Of G's own account: D980's member-link reading only (one), never a banners read. Of the wallet's: the one for `leave`.
      expect({ own: accountReads(b, G) - before.own, root: accountReads(b, E) - before.root }).toEqual({ own: 1, root: 1 });
      hold.release();
      expect(result(await second.pending).addresses).toEqual(addressesOf(pathOf(E)));
    });

    it('a pin that can’t be read is not "none": nothing is begun beside the path read; the banners are read once the path is known, as before', async () => {
      const b = browser({ opened: [G] });
      failingPins(b);
      const path = holdPathRead(b, G);
      const hold = holdLogin(b);
      const t = await tab(b);
      const { run, pending } = await startGoogle(t);
      await path.held;
      await sleepReal(30);
      expect(accountReads(b)).toBe(0);
      path.open();
      await hold.seen;
      expect(await notice(t, run, 2)).toEqual({ t: 'leave', banners: [] });
      expect(accountReads(b)).toBe(1);
      hold.release();
      expect((await pending).error).toBeUndefined();
    });

    for (const [name, app] of [
      ['the early close switched off (`earlyClose: false`)', { earlyClose: false }],
      ['an `at_login` email-sharing app (its window stays for the sheet)', { identityEmail: 'at_login' }],
    ] as const) {
      it(`${name}: no banners read is begun, and no \`leave\` is written`, async () => {
        const b = browser({ opened: [G], app });
        const path = holdPathRead(b, G);
        const hold = holdLogin(b);
        const t = await tab(b);
        const { run } = await startGoogle(t);
        await path.held;
        await sleepReal(30);
        expect(accountReads(b)).toBe(0);
        path.open();
        await hold.seen;
        await sleepReal(20);
        expect(accountReads(b)).toBe(0);
        expect(written(t, run, 2)).toBe(false);
        // Left held: the tab's close ends the sign-in (an `at_login` app would go on to its sheet).
      });
    }

    it('a sign-in without the follow-up channel (an env without an email issuer): no banners read at all', async () => {
      const b = browser({ opened: [G] });
      const path = holdPathRead(b, G);
      const hold = holdLogin(b);
      const t = await tab(b, { env: ENV });
      const { run, pending } = await hello(t);
      expect(run.params.followKey).toBeUndefined();
      await b.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { idToken: await g.token(tokenClaims(run.params, {}, b.timers.now)) });
      await path.held;
      await sleepReal(30);
      expect(accountReads(b)).toBe(0);
      path.open();
      await hold.seen;
      await sleepReal(20);
      expect(accountReads(b)).toBe(0);
      hold.release();
      expect((await pending).error).toBeUndefined();
    });

  });

  describe('D995 item 17: a failed banners read is made once more, for every sign-in', () => {
    /** Fails the first `n` `get_account` reads on the primary provider; counts every one asked of it. */
    function failing(b: Browser, n: number): () => number {
      let reads = 0;
      b.backend.rpcGate = (body, endpoint) => {
        if (!isRead(body, 'get_account')) return undefined;
        if (endpoint === ENV.rpc) reads += 1;
        return reads <= n ? Promise.reject(new TypeError('Failed to fetch')) : undefined;
      };
      return () => reads;
    }
    /** A Google sign-in of an app without email login, held at POST /v1/login; the banners wait is on the test's clock. */
    async function atLogin(b: Browser) {
      const hold = holdLogin(b);
      const t = await tab(b, { watch: { leaveBannersWaitMs: 60_000 } });
      const { run, pending } = await hello(t);
      await googleAnswer(t, run);
      await hold.seen;
      return { t, run, pending, hold };
    }
    const withBanner = () => {
      const b = browser({ opened: [G] });
      b.backend.link(G, P, { active: false, effectiveAtMs: START_MS + 24 * 3_600_000 });
      return b;
    };

    it('the read begun beside the path read fails once (a sign-in that asked nothing of the providers): read once more, and `leave` carries the answer', async () => {
      const b = withBanner();
      const reads = failing(b, 1);
      const { t, run, pending, hold } = await atLogin(b);
      expect(await notice(t, run, 2)).toEqual({ t: 'leave', banners: [PENDING_BANNER] });
      expect(reads()).toBe(2);
      hold.release();
      expect((await pending).error).toBeUndefined();
    });

    it('it fails twice: no third read; early_discard, the window stays and its banners come with the last word', async () => {
      const b = withBanner();
      const reads = failing(b, 2);
      const { t, run, pending, hold } = await atLogin(b);
      // The banners wait is 60 s on the test's clock and never advanced: the two failures settled slot 2, not the bound.
      expect(await notice(t, run, 2)).toEqual({ t: 'early_discard' });
      expect(reads()).toBe(2);
      hold.release();
      expect((await pending).error).toBeUndefined();
      const done = (await notice(t, run, 4)) as Extract<FollowNotice, { t: 'done' }>;
      expect(done.banners.map((x) => [x.provider, x.status])).toEqual([['email', 'pending']]);
    });

    it('a read first made at the chain step (the pin could not be read, so none was begun) fails once: read once more there too', async () => {
      const b = withBanner();
      failingPins(b);
      const reads = failing(b, 1);
      const { t, run, pending, hold } = await atLogin(b);
      expect(await notice(t, run, 2)).toEqual({ t: 'leave', banners: [PENDING_BANNER] });
      expect(reads()).toBe(2);
      hold.release();
      expect((await pending).error).toBeUndefined();
    });

    it('that read fails twice: no third read; early_discard', async () => {
      const b = withBanner();
      failingPins(b);
      const reads = failing(b, 2);
      const { t, run, pending, hold } = await atLogin(b);
      expect(await notice(t, run, 2)).toEqual({ t: 'early_discard' });
      expect(reads()).toBe(2);
      hold.release();
      expect((await pending).error).toBeUndefined();
    });

    it('the retry is inside the existing wait: a second read still unanswered when the wait ends leaves the window where it is', async () => {
      const b = withBanner();
      let reads = 0;
      const second = gateOf();
      b.backend.rpcGate = (body, endpoint) => {
        if (!isRead(body, 'get_account') || endpoint !== ENV.rpc) return undefined;
        reads += 1;
        if (reads === 1) return Promise.reject(new TypeError('Failed to fetch'));
        return reads === 2 ? second.gate : undefined;
      };
      const { t, run, pending, hold } = await atLogin(b);
      await until(() => reads === 2, 'the second read');
      expect(written(t, run, 2)).toBe(false);
      b.timers.advance(60_000);
      expect(await notice(t, run, 2)).toEqual({ t: 'early_discard' });
      second.open();
      hold.release();
      expect((await pending).error).toBeUndefined();
    });

    describe('no second read once its answer could not be used: the first read fails late', () => {
      /** The first `get_account` on the primary provider is held until `fail()`; every one asked of it is counted. */
      function heldFirst(b: Browser) {
        let reads = 0;
        let fail!: () => void;
        const first = new Promise<void>((_, reject) => (fail = () => reject(new TypeError('Failed to fetch'))));
        first.catch(() => undefined);
        b.backend.rpcGate = (body, endpoint) => {
          if (!isRead(body, 'get_account') || endpoint !== ENV.rpc) return undefined;
          reads += 1;
          return reads === 1 ? first : undefined;
        };
        return { fail, reads: () => reads };
      }

      it('held, then failed while the sign-in is still waiting: the second read is made (the hold itself changes nothing)', async () => {
        const b = withBanner();
        const first = heldFirst(b);
        const { t, run, pending, hold } = await atLogin(b);
        expect(first.reads()).toBe(1);
        first.fail();
        expect(await notice(t, run, 2)).toEqual({ t: 'leave', banners: [PENDING_BANNER] });
        expect(first.reads()).toBe(2);
        hold.release();
        expect((await pending).error).toBeUndefined();
      });

      it('after a cancel', async () => {
        const b = withBanner();
        const first = heldFirst(b);
        const { t, pending, hold } = await atLogin(b);
        expect((await t.request('hana_cancelLogin')).error).toBeUndefined();
        hold.release();
        expect((await pending).error?.code).toBe('login_cancelled');
        first.fail();
        await sleepReal(30);
        expect(first.reads()).toBe(1);
      });

      it('after a cancel that came before the chain step (no `leave` slot was ever reserved)', async () => {
        const b = withBanner();
        const first = heldFirst(b);
        const path = holdPathRead(b, G);
        const t = await tab(b, { watch: { leaveBannersWaitMs: 60_000 } });
        const { run, pending } = await hello(t);
        await googleAnswer(t, run);
        await path.held;
        await until(() => first.reads() === 1, 'the banners read beside the path read');
        expect((await t.request('hana_cancelLogin')).error).toBeUndefined();
        path.open();
        expect((await pending).error?.code).toBe('login_cancelled');
        first.fail();
        await sleepReal(30);
        expect(first.reads()).toBe(1);
      });

      it('after the wait for `leave` ended (the slot is settled: early_discard)', async () => {
        const b = withBanner();
        const first = heldFirst(b);
        const { t, run, pending, hold } = await atLogin(b);
        b.timers.advance(60_000);
        expect(await notice(t, run, 2)).toEqual({ t: 'early_discard' });
        first.fail();
        await sleepReal(30);
        expect(first.reads()).toBe(1);
        hold.release();
        expect((await pending).error).toBeUndefined();
      });

      it('after the key arrived (the wallet is ready; the window stays for the last word)', async () => {
        const b = withBanner();
        const first = heldFirst(b);
        const { t, run, pending, hold } = await atLogin(b);
        hold.release();
        expect((await pending).error).toBeUndefined();
        // The last word's own read of the account (the afterword's, as before) is done before the first read fails.
        expect((await notice(t, run, 4)).t).toBe('done');
        const before = first.reads();
        first.fail();
        await sleepReal(30);
        expect(first.reads()).toBe(before);
      });
    });
  });
});

// ---- cut B ----

// The real functions, taken once: a counter never wraps another counter (two in one test would call each other).
const REAL = { draw: bls.utils.randomPrivateKey, pairing: bls.pairing, sign: crypto.subtle.sign.bind(crypto.subtle) };

/** Counts the app keys drawn (`newAppKey`'s random bytes) from now on. */
function countAppKeys(): () => number {
  let n = 0;
  vi.spyOn(bls.utils, 'randomPrivateKey').mockImplementation(() => {
    n += 1;
    return REAL.draw();
  });
  return () => n;
}

/** Counts the pairings computed (`bls.pairing`) from now on, in every tab of the test. */
function countPairings(): () => number {
  let n = 0;
  vi.spyOn(bls, 'pairing').mockImplementation((...args: Parameters<typeof REAL.pairing>) => {
    n += 1;
    return REAL.pairing(...args);
  });
  return () => n;
}

describe('the app key and the derive signature stay at the chain step (the early key of D994 item 11 was built, reviewed and removed)', { retry: 0 }, () => {
  it('no app key is drawn before the token arrives: the ephemeral secret exists only from the chain step on', async () => {
    const b = browser({ opened: [G] });
    const hold = holdLogin(b);
    const t = await tab(b, { env: ENV });
    const keys = countAppKeys();
    const { run, pending } = await hello(t);
    await sleepReal(20);
    expect(keys()).toBe(0);
    await b.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { idToken: await g.token(tokenClaims(run.params, {}, b.timers.now)) });
    await hold.seen;
    expect(keys()).toBe(1);
    hold.release();
    expect((await pending).error).toBeUndefined();
  });
});

describe('cut B: the pairing check’s left-hand side is computed during the NEAR wait', { retry: 0 }, () => {
  /** A Google sign-in held at POST /v1/login, counting pairings from the hello on. */
  async function atChain(o: { watch?: Partial<PopupWatch> } = {}) {
    const b = browser({ opened: [G] });
    const hold = holdLogin(b);
    const t = await tab(b, { env: ENV, ...o });
    const { run, pending } = await hello(t);
    const pairings = countPairings();
    await b.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { idToken: await g.token(tokenClaims(run.params, {}, b.timers.now)) });
    await hold.seen;
    return { b, t, hold, pending, pairings };
  }

  it('production computes it 2 s into the chain step, past the longest wait for the banners (1.5 s), so its block can’t land inside that wait; the test tabs keep it on the test’s clock', () => {
    expect(CHECK_AHEAD_AFTER_MS).toBe(2_000);
    expect(CHECK_AHEAD_AFTER_MS).toBeGreaterThan(LEAVE_BANNERS_WAIT_MS);
    expect(TEST_CHECK_AHEAD_AFTER_MS).toBeGreaterThan(5_000);
  });

  it('not a millisecond before its time; then one pairing while /v1/login is unanswered; the key’s check then computes only the other one', async () => {
    const { b, hold, pending, pairings } = await atChain();
    expect(pairings()).toBe(0);
    b.timers.advance(TEST_CHECK_AHEAD_AFTER_MS - 1);
    expect(pairings()).toBe(0);
    b.timers.advance(1);
    expect(pairings()).toBe(1);
    expect(b.backend.count('/v1/login')).toBe(1);
    hold.release();
    const reply = await pending;
    expect(reply.error).toBeUndefined();
    // One more, not two: the left-hand side made ahead was the one compared.
    expect(pairings()).toBe(2);
    expect(result(reply).addresses).toEqual(addressesOf(pathOf(G)));
  });

  it('the same wallet either way: with it and without it the sign-in ends with the same addresses', async () => {
    const want = addressesOf(pathOf(G));
    const withIt = await atChain();
    withIt.b.timers.advance(TEST_CHECK_AHEAD_AFTER_MS);
    withIt.hold.release();
    const without = await atChain();
    without.hold.release();
    expect(result(await withIt.pending).addresses).toEqual(want);
    expect(result(await without.pending).addresses).toEqual(want);
  });

  it('the key arrives first: both pairings are computed at the check, as before, and nothing is computed afterwards', async () => {
    const { b, t, hold, pending, pairings } = await atChain();
    hold.release();
    expect((await pending).error).toBeUndefined();
    await persisted(t);
    expect(pairings()).toBe(2);
    b.timers.advance(TEST_CHECK_AHEAD_AFTER_MS);
    expect(pairings()).toBe(2);
  });

  it('a cancel during the wait: nothing is computed for an ended sign-in', async () => {
    const { b, t, hold, pending, pairings } = await atChain();
    expect((await t.request('hana_cancelLogin')).error).toBeUndefined();
    // /v1/login is still unanswered (the fake's held answer does not end with the abort): the timer is still armed.
    b.timers.advance(TEST_CHECK_AHEAD_AFTER_MS);
    expect(pairings()).toBe(0);
    hold.release();
    expect((await pending).error?.code).toBe('login_cancelled');
    expect(pairings()).toBe(0);
  });

  it('a chain step that failed: its timer is cleared, nothing is computed afterwards', async () => {
    const { b, hold, pending, pairings } = await atChain();
    hold.release(apiError(422, 'contract_rejected', { reason: 'refused' }));
    expect((await pending).error).toBeDefined();
    b.timers.advance(TEST_CHECK_AHEAD_AFTER_MS);
    expect(pairings()).toBe(0);
  });

  it('a result for another path still fails the check when the left-hand side was made ahead (a compromised API’s answer for an attacker’s path)', async () => {
    const { b, hold, pending, pairings } = await atChain();
    b.timers.advance(TEST_CHECK_AHEAD_AFTER_MS);
    expect(pairings()).toBe(1);
    const body = b.backend.calls.find((c) => c.path === '/v1/login')!.body as Record<string, unknown>;
    const attacker = `${SCOPE}#google#attacker#0`;
    hold.release(new Response(JSON.stringify({ result: mpcAnswer(body.pk1 as string, attacker), session: { scope_id: SCOPE, expires_at_ms: body.expiresAtMs, max_uses: 1, used: 1, path: attacker }, nearTx: 'tx', requestId: 'rq' }), { status: 200 }));
    expect((await pending).error?.code).toBe('pairing_failed');
  });

  it('a path that moved during the sign-in (D962: back to the identity’s own): the side made ahead for the first path is not used for it; its own is computed and the sign-in opens the own wallet', async () => {
    // G is an active member of E's wallet when the vault reads it, so the vault plans E's path and computes the
    // left-hand side for it during the wait. The link is removed before the chain derives: the key is G's own path's.
    const b = browser({ opened: [E] });
    b.backend.link(E, G, { active: true, effectiveAtMs: START_MS - 1_000 });
    const pairings = countPairings();
    let ahead = -1;
    b.backend.overrides.set('/v1/login', () => {
      const before = pairings();
      b.timers.advance(TEST_CHECK_AHEAD_AFTER_MS);
      ahead = pairings() - before;
      const a = b.backend.accounts.get(hex(E))!;
      a.members.splice(0);
      a.epoch += 1;
      a.unlinked.push(hex(G));
      return undefined;
    });
    // A Google-only app in an env without an email issuer: no follow-up channel, so no member's notice to answer.
    const t = await tab(b, { env: Object.freeze({ ...ENV, rpcFallback: RPC_FALLBACK }) });
    const { run, pending } = await hello(t);
    await b.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { idToken: await g.token(tokenClaims(run.params, {}, b.timers.now)) });
    const reply = await pending;
    expect(ahead).toBe(1);
    expect(reply.error).toBeUndefined();
    expect([...b.backend.sessions.values()][0]!.path).toBe(pathOf(G));
    expect(b.backend.rpcCalls.map((c) => c.params.method_name)).toContain('get_session');
    const want = addressesOf(pathOf(G));
    expect(result(reply).addresses).toEqual(want);
  });
});
