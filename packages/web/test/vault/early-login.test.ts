// D982 piece 4a through the whole vault: instant sign-in's early check beside a real (fake-backed) sign-in. Off unless
// GET /v1/app says `earlyAddresses: true`: then not one extra request. On: the lookup, the two providers' fingerprint
// reads, and after the key the confirm or the withdrawal, all in the background; the sign-in itself never waits for any
// of it, never fails because of it, and answers exactly what it answers today. Fail-closed checks: never retried.
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { base64Decode, ckdAppId, decryptCkd, deriveWalletAddresses, encryptRelayPayload, extractPrk, followSlot, fromUtf8, identityKey, newAppKey } from '@hana-id/core';
import type { RelayPayload } from '@hana-id/core';
import { FINGERPRINT_CHAINS, type FingerprintChain, verifyWalletConfirm, verifyWalletFingerprintWrite, verifyWalletLookup, verifyWalletWithdraw, walletFingerprint } from '@hana-id/core/wallet-fingerprint';
import type { HanaEnv } from '../../src/hana-env.ts';
import { EARLY_MARKS, EARLY_REPORT_WAIT_MS, type EarlyOutcome, type EarlyResult, sendableAddresses, windowAddresses } from '../../src/vault/early-signin.ts';
import { VaultError } from '../../src/vault/errors.ts';
import { EARLY_REVOKE_RETRY_MS, LOGIN_PENDING_MS } from '../../src/vault/login.ts';
import {
  APP_ID,
  Browser,
  EMAIL_ENV,
  FakeWindow,
  type TabOptions,
  EMAIL_SUB,
  ENV,
  type EmailIssuer,
  type Google,
  RPC_FALLBACK,
  SCOPE,
  SUB,
  type Tab,
  apiError,
  deliverToken,
  emailIssuer,
  enableEmail,
  google,
  login,
  mpcAnswer,
  persisted,
  popupHello,
  readyTab,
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

const ENV2: HanaEnv = Object.freeze({ ...ENV, rpcFallback: RPC_FALLBACK });
const G = { provider: 'google', sub: SUB };
const PATH = `${SCOPE}#google#${SUB}#0`;
const hex = (r: { provider: string; sub: string }) => Buffer.from(identityKey(SCOPE, r.provider, r.sub)).toString('hex');
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const salt = (c: FingerprintChain) => new Uint8Array(32).fill(FINGERPRINT_CHAINS.indexOf(c) + 11);
const saltHex = (c: FingerprintChain) => Buffer.from(salt(c)).toString('hex');
const EARLY_ROUTES = ['/v1/wallets/lookup', '/v1/wallets/fingerprints/confirm', '/v1/wallets/fingerprints/withdraw', '/v1/wallets/early-addresses/discarded', '/v1/wallets/fingerprints', '/v1/wallets/fingerprints/unverified'];

/** The addresses the key for `path` derives (the fake MPC's answer). */
function walletOf(path: string) {
  const key = newAppKey();
  return deriveWalletAddresses(extractPrk(decryptCkd(mpcAnswer(key.publicKey.AppPublicKeyPV.pk1, path), key.a, ckdAppId(ENV.signer, path), ENV.ckdNetworkKey)));
}
const KEY = walletOf(PATH);
const WRONG = walletOf(`${SCOPE}#google#someone-else#0`);

const entries = (addresses: Record<FingerprintChain, string>) =>
  FINGERPRINT_CHAINS.map((chain) => ({ chain, entry: Array.from(walletFingerprint({ signer: ENV.signer, path: PATH, generation: 1, derivationVersion: 1, chain, address: addresses[chain], salt: salt(chain) })) }));

/**
 * A returning user whose wallet has fingerprint records: on both providers (`chain`) and in the API (`lookup`), with
 * `state`. Reports what the early routes were sent; `early` switches instant sign-in on as the API's answer does with
 * the env's switch and the app's setting both on (`{instantSignin: true, earlyAddresses: true}`).
 */
function returning(o: { app?: Record<string, unknown>; early?: true; state?: 'on_chain' | 'confirmed'; recorded?: Record<FingerprintChain, string>; served?: Record<FingerprintChain, string>; lookupStatus?: number } = {}) {
  const b = new Browser();
  b.backend.opened.add(hex(G));
  if (o.early) b.backend.app = { ...b.backend.app, ...BOTH };
  if (o.app) b.backend.app = { ...b.backend.app, ...o.app };
  const recorded = o.recorded ?? KEY;
  const view = { generation: 1, entries: entries(recorded) };
  for (const endpoint of [ENV.rpc, RPC_FALLBACK]) b.backend.viewLies.set(endpoint, (method) => (method === 'get_wallet_fingerprints' ? view : undefined));
  const sent: { path: string; body: Record<string, unknown> }[] = [];
  b.backend.overrides.set('/v1/wallets/lookup', (call) => {
    sent.push({ path: call.path, body: call.body as Record<string, unknown> });
    if (o.lookupStatus) return Promise.resolve(apiError(o.lookupStatus, 'unavailable'));
    return Promise.resolve(json(200, { known: true, path: PATH, generation: 1, memberPinRule: false, entries: FINGERPRINT_CHAINS.map((chain) => ({ chain, address: (o.served ?? recorded)[chain], salt: saltHex(chain), state: o.state ?? 'confirmed' })), requestId: 'rq' }));
  });
  for (const route of EARLY_ROUTES.slice(1)) {
    b.backend.overrides.set(route, (call) => {
      sent.push({ path: call.path, body: call.body as Record<string, unknown> });
      const body = call.body as Record<string, unknown>;
      return Promise.resolve(json(200, route.endsWith('confirm') ? { confirmed: Object.keys(body.addresses as object) } : { reported: true }));
    });
  }
  return { b, sent };
}

/**
 * The fake sign-in is faster than any real one (no MPC, no chain): /v1/login is held until the early check has ended
 * (its `checked` mark), as a real derivation's seconds would. Off, or with no second provider, nothing is held.
 */
async function tab(
  b: Browser,
  o: {
    results?: EarlyResult[];
    outcomes?: EarlyOutcome[];
    marks?: string[];
    send?: boolean;
    works?: Promise<unknown>[];
    onMark?: (name: string) => void;
    env?: HanaEnv;
    options?: TabOptions['options'];
    /**
     * POST /v1/login waits for the early result's release (`released`), not only the check (`checked`): between the
     * two the release still reads the page's marks (`marked`, a store read), so a test that needs the result released
     * before the key (an outcome is told only for a released result) pins that order here, not by the machine's speed.
     */
    untilReleased?: true;
  } = {},
): Promise<Tab> {
  let checked!: () => void;
  const done = new Promise<void>((r) => (checked = r));
  let releasedNow!: () => void;
  const released = new Promise<void>((r) => (releasedNow = r));
  let started = false;
  const tracked: Promise<unknown>[] = [];
  b.backend.overrides.set('/v1/login', async () => {
    if (started) {
      await (o.untilReleased ? released : done);
      // And what the early part had begun by then has settled: the release among it, which reads the page's marks
      // (a store read) before it hands the result over. Without this the key could come first on a loaded machine.
      await Promise.allSettled(tracked.slice());
    }
    await new Promise((r) => setTimeout(r, 5));
    return undefined;
  });
  const t = await readyTab(b, {
    googleJwk: g.jwk,
    env: o.env ?? ENV2,
    options: {
      ...o.options,
      earlyObserver: {
        onResult: (r, c) => {
          o.results?.push(r);
          // As piece 4b would: send what may go to the page, and show the window's lines.
          if (o.send) {
            c.sentToPage(sendableAddresses(r).map((a) => a.chain));
            if (windowAddresses(r).length) c.shownInWindow();
          }
        },
        onOutcome: (x) => o.outcomes?.push(x),
      },
      earlyMark: (n) => {
        // The hold's own bookkeeping first: a test's mark hook that throws (the vault swallows it) still holds the key.
        if (n === EARLY_MARKS.start) started = true;
        if (n === EARLY_MARKS.checked) checked();
        if (n === EARLY_MARKS.released) releasedNow();
        o.marks?.push(n);
        o.onMark?.(n);
      },
      earlyTrack: (w) => {
        tracked.push(w);
        o.works?.push(w);
      },
    },
  });
  tabs.push(t);
  return t;
}

/** GET /v1/app's answer with the env's switch and the app's setting on; the env's switch alone (apps/api handlers.ts). */
const BOTH = Object.freeze({ instantSignin: true, earlyAddresses: true });
const ENV_ONLY = Object.freeze({ instantSignin: true });

/**
 * Waits until every piece of the early part's background work handed to `works` has settled and no more starts: an
 * idle barrier, so a "nothing more was sent" check doesn't rest on a fixed wait.
 */
async function idle(works: Promise<unknown>[]): Promise<void> {
  for (;;) {
    const n = works.length;
    await Promise.allSettled(works);
    await new Promise((r) => setTimeout(r, 0));
    if (works.length === n) return;
  }
}

const until = async (t: Tab, check: () => boolean, what: string) => t.waitUntil(check, what);
const fingerprintReads = (b: Browser) => b.backend.rpcCalls.filter((c) => c.params.method_name === 'get_wallet_fingerprints');
const earlyCalls = (b: Browser) => b.backend.calls.filter((c) => EARLY_ROUTES.includes(c.path));
const addressesOf = (reply: { result?: unknown }) => (reply.result as { addresses: Record<string, string> }).addresses;

describe('instant sign-in off (no `instantSignin: true`)', { retry: 0 }, () => {
  /** One off-form sign-in: its requests (sorted: background requests may finish in either order) and its wallet. */
  const offRun = async (app: Record<string, unknown>) => {
    const { b } = returning({ app });
    // Pinned: the relay's long-poll outlasts the window's answer, so the one read of the answer is never preceded by
    // an empty one (under load the fake's 30 ms could end first and add a GET, making the count the machine's).
    b.backend.relayPollMs = 5_000;
    const results: EarlyResult[] = [];
    const outcomes: EarlyOutcome[] = [];
    const marks: string[] = [];
    const t = await tab(b, { results, outcomes, marks });
    const { reply } = await login(t, g);
    expect(reply.error).toBeUndefined();
    // The sign-in's own background requests, done.
    await until(t, () => b.backend.count('/v1/wallets/record') === 1 && b.backend.count('/v1/vault/shares') === 1, 'the record and the share');
    // Off, the early part never starts (no `start` mark), so nothing of it can come later.
    expect(earlyCalls(b)).toEqual([]);
    expect(fingerprintReads(b)).toEqual([]);
    expect([results, outcomes, marks]).toEqual([[], [], []]);
    return { api: b.backend.calls.map((c) => `${c.method} ${c.path}`).sort(), rpc: b.backend.rpcCalls.map((c) => `${c.endpoint} ${(c.params.method_name as string | undefined) ?? c.method}`).sort(), addresses: addressesOf(reply) };
  };

  it('not one extra request, no hook called, no mark; the sign-in answers as today', async () => {
    const run = await offRun({});
    expect(run.addresses).toMatchObject({ stellar: KEY.stellar, evm: KEY.evm });
  });

  // One off form per test, each against a plain app's sign-in (two sign-ins a test: seven in one ran past vitest's 5 s
  // on a loaded machine). Every off form makes exactly the same requests and gives the same wallet.
  for (const app of [
    { earlyAddresses: true },
    { instantSignin: false, earlyAddresses: true },
    { instantSignin: 'true', earlyAddresses: true },
    { instantSignin: 1 },
    { instantSignin: null },
    // The name before the API settled on `instantSignin`: not a switch.
    { earlyCheck: true, earlyAddresses: true },
  ]) {
    it(`off as ${JSON.stringify(app)}: exactly the requests and the wallet of an app without the switch`, async () => {
      expect(await offRun(app)).toEqual(await offRun({}));
    });
  }

  it('on, the switch adds only the early requests', async () => {
    const settled = async (b: Browser) => {
      // Pinned: one relay read per sign-in, whatever the machine's speed (see the test above).
      b.backend.relayPollMs = 5_000;
      const works: Promise<unknown>[] = [];
      const t = await tab(b, { works });
      await login(t, g);
      await until(t, () => b.backend.count('/v1/wallets/record') === 1 && b.backend.count('/v1/vault/shares') === 1, 'the record and the share');
      await idle(works);
    };
    const off = returning();
    await settled(off.b);
    const on = returning({ early: true });
    await settled(on.b);
    const extra = (x: string[], y: string[]) => {
      const left = [...y];
      for (const v of x) left.splice(left.indexOf(v), left.includes(v) ? 1 : 0);
      return left.sort();
    };
    const api = (b: Browser) => b.backend.calls.map((c) => c.path);
    const rpc = (b: Browser) => b.backend.rpcCalls.map((c) => `${c.endpoint} ${(c.params.method_name as string | undefined) ?? c.method}`);
    expect(extra(api(off.b), api(on.b))).toEqual(['/v1/wallets/lookup']);
    // The identity and the fingerprints on each provider alone (the identity read of today's sign-in stays).
    expect(extra(rpc(off.b), rpc(on.b))).toEqual([`${ENV.rpc} get_identity`, `${ENV.rpc} get_wallet_fingerprints`, `${RPC_FALLBACK} get_identity`, `${RPC_FALLBACK} get_wallet_fingerprints`].sort());
  });
});

describe('instant sign-in on', { retry: 0 }, () => {
  it('a returning wallet: the lookup signed by this sign-in’s session key; the result handed over at `chain`; `confirmed` after the key; the sign-in unchanged', async () => {
    const results: EarlyResult[] = [];
    const outcomes: EarlyOutcome[] = [];
    const marks: string[] = [];
    const { b, sent } = returning({ early: true });
    const t = await tab(b, { results, outcomes, marks });
    const { reply, token } = await login(t, g);
    expect(addressesOf(reply)).toMatchObject({ stellar: KEY.stellar, evm: KEY.evm });
    await until(t, () => outcomes.length === 1, 'the outcome');
    const lookup = sent.find((s) => s.path === '/v1/wallets/lookup')!.body;
    const loginBody = b.backend.calls.find((c) => c.path === '/v1/login')!.body as Record<string, unknown>;
    // The same session the sign-in opens: its key, expiry, salt and uses; the token exactly as sent to /v1/login.
    for (const k of ['sessionPublicKey', 'expiresAtMs', 'salt', 'maxUses', 'keyIndex', 'jwt'] as const) expect(lookup[k]).toEqual(loginBody[k]);
    expect(lookup.jwt).toBe(token);
    const ctx = { env: ENV.name, signer: ENV.signer, appId: APP_ID, scopeId: SCOPE, sessionPublicKey: Uint8Array.from(lookup.sessionPublicKey as number[]), issuedAtMs: lookup.issuedAtMs as number };
    expect(verifyWalletLookup(ctx, token, Uint8Array.from(lookup.signature as number[]))).toBe(true);
    expect(results).toHaveLength(1);
    const r = results[0]!;
    expect(r.kind === 'found' && r.addresses.map((a) => [a.chain, a.unverifiedAddress, a.recordState, a.displayable])).toEqual(FINGERPRINT_CHAINS.map((c) => [c, KEY[c], 'confirmed', true]));
    expect(outcomes[0]).toMatchObject({ kind: 'confirmed', chains: [...FINGERPRINT_CHAINS] });
    expect(fingerprintReads(b).map((c) => c.endpoint).sort()).toEqual([ENV.rpc, RPC_FALLBACK].sort());
    expect(marks).toEqual([EARLY_MARKS.start, EARLY_MARKS.lookedUp, EARLY_MARKS.checked, EARLY_MARKS.released, EARLY_MARKS.settled]);
    // Records already confirmed: no confirm.
    expect(sent.map((s) => s.path)).toEqual(['/v1/wallets/lookup']);
  });

  it('records only `on_chain`: the confirm follows the sign-in, in the background, signed', async () => {
    const outcomes: EarlyOutcome[] = [];
    const { b, sent } = returning({ early: true, state: 'on_chain' });
    const t = await tab(b, { outcomes });
    await login(t, g);
    await until(t, () => sent.some((s) => s.path === '/v1/wallets/fingerprints/confirm'), 'the confirm');
    const c = sent.find((s) => s.path === '/v1/wallets/fingerprints/confirm')!.body;
    expect(c.addresses).toEqual({ stellar: KEY.stellar, evm: KEY.evm, near: KEY.near });
    const loginBody = b.backend.calls.find((x) => x.path === '/v1/login')!.body as Record<string, unknown>;
    expect(c.sessionPublicKey).toEqual(loginBody.sessionPublicKey);
  });

  it('a mismatch with nothing shown: the sign-in finishes with the key’s addresses; the withdrawal names the key’s address; the next sign-in on this page makes no lookup', async () => {
    const outcomes: EarlyOutcome[] = [];
    const { b, sent } = returning({ early: true, recorded: { ...KEY, evm: WRONG.evm } });
    // Pinned: the result released before the key (only a released result's outcome is told).
    const t = await tab(b, { outcomes, untilReleased: true });
    const { reply } = await login(t, g);
    expect(addressesOf(reply)).toMatchObject({ stellar: KEY.stellar, evm: KEY.evm });
    await until(t, () => sent.some((s) => s.path === '/v1/wallets/fingerprints/withdraw'), 'the withdrawal');
    expect(outcomes).toMatchObject([{ kind: 'mismatch', chains: ['evm'], refuse: false }]);
    const w = sent.find((s) => s.path === '/v1/wallets/fingerprints/withdraw')!.body;
    expect(w).toMatchObject({ chain: 'evm', address: KEY.evm, sentToPage: false, shownInWindow: false });
    const lookup = sent[0]!.body;
    const ctx = { env: ENV.name, signer: ENV.signer, appId: APP_ID, scopeId: SCOPE, sessionPublicKey: Uint8Array.from(w.sessionPublicKey as number[]), issuedAtMs: w.issuedAtMs as number };
    expect(verifyWalletWithdraw(ctx, { chain: 'evm', address: KEY.evm, sentToPage: false, shownInWindow: false }, Uint8Array.from(w.signature as number[]))).toBe(true);
    expect(w.sessionPublicKey).toEqual(lookup.sessionPublicKey);
    expect(sent.some((s) => s.path === '/v1/wallets/early-addresses/discarded')).toBe(false);
    const before = earlyCalls(b).length;
    const fpBefore = fingerprintReads(b).length;
    await t.request('hana_logout');
    await login(t, g);
    expect(earlyCalls(b).length).toBe(before);
    expect(fingerprintReads(b).length).toBe(fpBefore);
  });

  it('the API serves a record both providers contradict (the alerts piece): one keepalive "unverified" report with the chain only; the sign-in as today', async () => {
    const results: EarlyResult[] = [];
    const { b, sent } = returning({ early: true, served: { ...KEY, evm: WRONG.evm } });
    const t = await tab(b, { results });
    const { reply } = await login(t, g);
    expect(addressesOf(reply)).toMatchObject({ stellar: KEY.stellar, evm: KEY.evm });
    await until(t, () => sent.some((s) => s.path === '/v1/wallets/fingerprints/unverified'), 'the report');
    expect(results.map((r) => r.kind === 'found' && r.addresses.map((a) => a.chain))).toEqual([['stellar', 'near']]);
    const reports = b.backend.calls.filter((c) => c.path === '/v1/wallets/fingerprints/unverified');
    expect(reports).toHaveLength(1);
    expect(reports[0]!.keepalive).toBe(true);
    const body = reports[0]!.body as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(['chains', 'issuedAtMs', 'sessionPublicKey', 'signature']);
    expect(body.chains).toEqual(['evm']);
    for (const secret of [KEY.evm, WRONG.evm, saltHex('evm'), PATH]) expect(JSON.stringify(body)).not.toContain(secret);
  });

  it('the providers disagree about an entry: nothing handed over; the sign-in as today', async () => {
    const results: EarlyResult[] = [];
    const { b } = returning({ early: true });
    b.backend.viewLies.set(RPC_FALLBACK, (m) => (m === 'get_wallet_fingerprints' ? { generation: 1, entries: entries({ ...KEY, near: WRONG.near }) } : undefined));
    const t = await tab(b, { results });
    const { reply } = await login(t, g);
    expect(addressesOf(reply)).toMatchObject({ evm: KEY.evm });
    // Two chains still agree on both providers: only those are handed over.
    expect(results.map((r) => r.kind === 'found' && r.addresses.map((a) => a.chain))).toEqual([['stellar', 'evm']]);
  });

  it('the second provider down: nothing handed over (never one provider alone); the sign-in as today', async () => {
    const results: EarlyResult[] = [];
    const outcomes: EarlyOutcome[] = [];
    const { b } = returning({ early: true });
    b.backend.rpcDown.add(RPC_FALLBACK);
    const t = await tab(b, { results, outcomes });
    const { reply } = await login(t, g);
    expect(reply.error).toBeUndefined();
    expect(addressesOf(reply)).toMatchObject({ evm: KEY.evm });
    expect([results, outcomes]).toEqual([[], []]);
  });

  it('the lookup refused or failing: nothing handed over; the sign-in as today', async () => {
    for (const status of [500, 503, 429, 400]) {
      const results: EarlyResult[] = [];
      const { b } = returning({ early: true, lookupStatus: status });
      const t = await tab(b, { results });
      const { reply } = await login(t, g);
      expect(reply.error).toBeUndefined();
      expect(results).toEqual([]);
    }
  });

  it('a lookup that never answers: the sign-in doesn’t wait for it', async () => {
    const results: EarlyResult[] = [];
    const { b } = returning({ early: true });
    b.backend.overrides.set('/v1/wallets/lookup', (call) => new Promise<Response>((_, reject) => call.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))));
    const t = await tab(b, { results });
    // Step 0: the check now waits for the lookup up to its 15 s, so `tab`'s hold of /v1/login (until the check ends)
    // is lifted here: the sign-in itself must not wait.
    b.backend.overrides.set('/v1/login', async () => undefined);
    const { reply } = await login(t, g);
    expect(reply.error).toBeUndefined();
    expect(results).toEqual([]);
  });

  it('hooks that throw (every mark, the result and outcome hooks) never fail the sign-in', async () => {
    const outcomes: EarlyOutcome[] = [];
    const { b, sent } = returning({ early: true, recorded: { ...KEY, evm: WRONG.evm } });
    const t = await tab(b, {
      outcomes,
      onMark: () => {
        throw new Error('a broken mark');
      },
    });
    const { reply } = await login(t, g);
    expect(reply.error).toBeUndefined();
    expect(addressesOf(reply)).toMatchObject({ stellar: KEY.stellar, evm: KEY.evm });
    // Nothing reached the page (no `send`): the mismatch only withdraws, in the background.
    await until(t, () => sent.some((s) => s.path === '/v1/wallets/fingerprints/withdraw'), 'the withdrawal');
    expect(outcomes).toMatchObject([{ kind: 'mismatch', refuse: false }]);

    const { b: b2 } = returning({ early: true });
    const broken = await readyTab(b2, {
      googleJwk: g.jwk,
      env: ENV2,
      options: {
        earlyObserver: {
          onResult: () => {
            throw new Error('a broken display');
          },
          onOutcome: () => {
            throw new Error('a broken display');
          },
        },
      },
    });
    tabs.push(broken);
    const second = await login(broken, g);
    expect(second.reply.error).toBeUndefined();
    expect(addressesOf(second.reply)).toMatchObject({ evm: KEY.evm });
  });

  it('an unlock (a stored session opened again, no sign-in) makes no early request', async () => {
    const { b } = returning({ early: true });
    const marks: string[] = [];
    const t = await tab(b, { marks });
    await login(t, g);
    await until(t, () => b.backend.count('/v1/vault/shares') === 1, 'the share');
    const before = { api: earlyCalls(b).length, rpc: fingerprintReads(b).length, marks: marks.length };
    // A new page of the same vault: it opens the stored session (the share), with no sign-in.
    const again = await readyTab(b, { googleJwk: g.jwk, env: ENV2, options: { earlyMark: (n) => marks.push(n) } });
    tabs.push(again);
    expect((await again.ready()).status).toBe('logged_in');
    expect(b.backend.count('/v1/vault/unlock')).toBe(1);
    expect({ api: earlyCalls(b).length, rpc: fingerprintReads(b).length, marks: marks.length }).toEqual(before);
  });

  it('no second provider in the env: no early request at all, and no record write even with `pending` rows', async () => {
    const { b } = returning({ early: true });
    b.backend.walletRecord = () => ({ recorded: true, fingerprints: FINGERPRINT_CHAINS.map((chain) => ({ chain, address: KEY[chain], state: 'pending', salt: saltHex(chain) })) });
    const works: Promise<unknown>[] = [];
    const t = await readyTab(b, { googleJwk: g.jwk, env: ENV, options: { earlyTrack: (w) => void works.push(w) } });
    tabs.push(t);
    await login(t, g);
    await until(t, () => b.backend.count('/v1/wallets/record') === 1, 'the record');
    await idle(works);
    await new Promise((r) => setTimeout(r, 50));
    expect(earlyCalls(b)).toEqual([]);
    expect(b.backend.count('/v1/wallets/fingerprints')).toBe(0);
    expect(fingerprintReads(b)).toEqual([]);
  });
});

describe('instant sign-in on, a member (D980’s reads shared)', { retry: 0 }, () => {
  const E = { provider: 'email', sub: EMAIL_SUB };
  const ROOT_PATH = `${SCOPE}#email#${EMAIL_SUB}#0`;
  const ROOT_KEY = walletOf(ROOT_PATH);
  const reads = (b: Browser, method: string, who: { provider: string; sub: string }) =>
    b.backend.rpcCalls.filter((c) => {
      if (c.params.method_name !== method) return false;
      const args = JSON.parse(fromUtf8(base64Decode(c.params.args_base64 as string))) as { provider: string; sub: string };
      return args.provider === who.provider && args.sub === who.sub;
    }).length;

  async function memberSignIn(t: Tab): Promise<Record<string, string>> {
    const pending = t.request('hana_login', { method: 'google' });
    const run = await popupHello(t);
    const token = await g.token(tokenClaims(run.params, {}, t.browser.timers.now));
    await t.browser.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { idToken: token, accessToken: 'ya29.test' } as RelayPayload);
    const reply = await pending;
    await persisted(t);
    return addressesOf(reply);
  }

  it('a member signing in with no link attached at this sign-in writes the root’s records under the root’s path', async () => {
    const b = new Browser();
    enableEmail(b.backend, issuer);
    b.backend.opened.add(hex(E));
    b.backend.link(E, G, { auto: true });
    b.backend.googleMatch = () => ({ decision: 'linked', googleHosted: true, linkable: false });
    b.backend.app = { ...b.backend.app, ...BOTH };
    for (const endpoint of [ENV.rpc, RPC_FALLBACK]) b.backend.viewLies.set(endpoint, (m) => (m === 'get_wallet_fingerprints' ? { generation: 1, entries: [] } : undefined));
    b.backend.overrides.set('/v1/wallets/lookup', () => Promise.resolve(json(200, { known: false, requestId: 'rq' })));
    b.backend.walletRecord = () => ({ recorded: true, fingerprints: FINGERPRINT_CHAINS.map((chain) => ({ chain, address: ROOT_KEY[chain], state: 'pending', salt: saltHex(chain) })) });
    const writes: Record<string, unknown>[] = [];
    b.backend.overrides.set('/v1/wallets/fingerprints', (call) => {
      writes.push(call.body as Record<string, unknown>);
      return Promise.resolve(json(200, { fingerprints: [], requestId: 'rq' }));
    });
    const works: Promise<unknown>[] = [];
    const t = await readyTab(b, { googleJwk: g.jwk, env: Object.freeze({ ...EMAIL_ENV, rpcFallback: RPC_FALLBACK }), options: { earlyTrack: (w) => void works.push(w) } });
    tabs.push(t);
    expect(await memberSignIn(t)).toMatchObject({ evm: ROOT_KEY.evm });
    await t.waitUntil(() => writes.length === 1, 'the write');
    await idle(works);
    expect(writes).toHaveLength(1);
    const entries = (writes[0]!.entries as { chain: FingerprintChain; entry: number[] }[]).map((e) => ({ chain: e.chain, entry: Uint8Array.from(e.entry) }));
    expect(entries.map((e) => e.chain)).toEqual([...FINGERPRINT_CHAINS]);
    for (const e of entries) expect(Array.from(e.entry)).toEqual(Array.from(walletFingerprint({ signer: ENV.signer, path: ROOT_PATH, generation: 1, derivationVersion: 1, chain: e.chain, address: ROOT_KEY[e.chain], salt: salt(e.chain) })));
    const pk = Uint8Array.from(writes[0]!.sessionPublicKey as number[]);
    expect(verifyWalletFingerprintWrite(pk, { signer: ENV.signer, path: ROOT_PATH, generation: 1, derivationVersion: 1, entries }, Uint8Array.from(writes[0]!.signature as number[]))).toBe(true);
    expect(verifyWalletFingerprintWrite(pk, { signer: ENV.signer, path: `${SCOPE}#google#${SUB}#0`, generation: 1, derivationVersion: 1, entries }, Uint8Array.from(writes[0]!.signature as number[]))).toBe(false);
  });

  it('the root’s wallet, checked on both providers; no get_identity beyond D980’s; displayable with the pin naming the root', async () => {
    const b = new Browser();
    enableEmail(b.backend, issuer);
    b.backend.opened.add(hex(E));
    b.backend.link(E, G, { auto: true });
    b.backend.googleMatch = () => ({ decision: 'linked', googleHosted: true, linkable: false });
    b.backend.app = { ...b.backend.app, ...BOTH };
    const view = { generation: 1, entries: FINGERPRINT_CHAINS.map((chain) => ({ chain, entry: Array.from(walletFingerprint({ signer: ENV.signer, path: ROOT_PATH, generation: 1, derivationVersion: 1, chain, address: ROOT_KEY[chain], salt: salt(chain) })) })) };
    for (const endpoint of [ENV.rpc, RPC_FALLBACK]) b.backend.viewLies.set(endpoint, (m, a) => (m === 'get_wallet_fingerprints' ? (a.path === ROOT_PATH ? view : { generation: 1, entries: [] }) : undefined));
    b.backend.overrides.set('/v1/wallets/lookup', () =>
      Promise.resolve(json(200, { known: true, path: ROOT_PATH, generation: 1, memberPinRule: true, entries: FINGERPRINT_CHAINS.map((chain) => ({ chain, address: ROOT_KEY[chain], salt: saltHex(chain), state: 'confirmed' })) })),
    );
    const results: EarlyResult[] = [];
    const outcomes: EarlyOutcome[] = [];
    /** Called at the early check's result (the second sign-in waits for it, without a deadline loop). */
    let resulted: (() => void) | null = null;
    const t = await readyTab(b, {
      googleJwk: g.jwk,
      env: Object.freeze({ ...EMAIL_ENV, rpcFallback: RPC_FALLBACK }),
      options: {
        earlyObserver: {
          onResult: (r) => {
            results.push(r);
            resulted?.();
          },
          onOutcome: (x) => outcomes.push(x),
        },
      },
    });
    tabs.push(t);
    // The first sign-in pins the root on this device; the second is the one with the pin.
    expect(await memberSignIn(t)).toMatchObject({ evm: ROOT_KEY.evm });
    await t.request('hana_logout');
    const before = { g: reads(b, 'get_identity', G), e: reads(b, 'get_identity', E) };
    results.length = 0;
    outcomes.length = 0;
    // Held as in the other tests, so the check ends before the key arrives: until the check's result, however long a
    // loaded machine takes (no deadline that would let the key in first; the test's own timeout bounds it).
    const checked = new Promise<void>((r) => (resulted = r));
    b.backend.overrides.set('/v1/login', async () => {
      await checked;
      return undefined;
    });
    expect(await memberSignIn(t)).toMatchObject({ evm: ROOT_KEY.evm });
    // D980's reads with a pin: G on the vault's RPC and on each provider alone; E on each provider. The early check
    // reads the same, shared: not one more.
    expect(reads(b, 'get_identity', G) - before.g).toBe(3);
    expect(reads(b, 'get_identity', E) - before.e).toBe(2);
    expect(results).toHaveLength(1);
    const r = results[0]!;
    expect(r.kind === 'found' && r.addresses.map((a) => [a.chain, a.unverifiedAddress, a.displayable])).toEqual(FINGERPRINT_CHAINS.map((c) => [c, ROOT_KEY[c], true]));
    await t.waitUntil(() => outcomes.length === 1, 'the outcome');
    expect(outcomes[0]).toMatchObject({ kind: 'confirmed' });
  });
});

describe('the env switch and the app setting (D988 point 1); a mismatch with and without the page (decision 15)', { retry: 0 }, () => {
  it('the env switch only (`{instantSignin: true}`): the check runs for the window only; a mismatch finishes the sign-in, withdraws in the background, told at done', async () => {
    const results: EarlyResult[] = [];
    const outcomes: EarlyOutcome[] = [];
    const works: Promise<unknown>[] = [];
    const { b, sent } = returning({ app: ENV_ONLY, recorded: { ...KEY, evm: WRONG.evm } });
    const t = await tab(b, { results, outcomes, send: true, works });
    const { reply } = await login(t, g);
    expect(reply.error).toBeUndefined();
    expect(addressesOf(reply)).toMatchObject({ evm: KEY.evm });
    expect(results.map((r) => r.page)).toEqual([false]);
    expect(sendableAddresses(results[0]!).length).toBe(0);
    expect(windowAddresses(results[0]!).length).toBe(3);
    await idle(works);
    expect(outcomes).toMatchObject([{ kind: 'mismatch', chains: ['evm'], refuse: false, pageEnd: null }]);
    expect(sent.filter((s) => s.path === '/v1/wallets/fingerprints/withdraw').map((s) => s.body)).toMatchObject([{ chain: 'evm', address: KEY.evm, sentToPage: false, shownInWindow: true }]);
    expect(sent.some((s) => s.path === '/v1/wallets/early-addresses/discarded')).toBe(false);
    expect(b.backend.count('/v1/sessions/revoke')).toBe(0);
  });

  it('the env switch and the app setting (`{instantSignin: true, earlyAddresses: true}`): a mismatch on a sent chain stops the sign-in (`wallet_check_failed`), after the reports; the session revoked; no address answered', async () => {
    const results: EarlyResult[] = [];
    const outcomes: EarlyOutcome[] = [];
    const works: Promise<unknown>[] = [];
    const { b, sent } = returning({ app: BOTH, recorded: { ...KEY, evm: WRONG.evm } });
    const t = await tab(b, { results, outcomes, send: true, works });
    const pending = t.request('hana_login');
    const run = await popupHello(t);
    await deliverToken(t, g, run);
    const reply = await pending;
    expect(reply.error?.code).toBe('wallet_check_failed');
    expect(reply.result).toBeUndefined();
    expect(results.map((r) => r.page)).toEqual([true]);
    expect(sendableAddresses(results[0]!).length).toBe(3);
    // Told at once (before the rejection), the page's end `discard`; the reports were sent before the sign-in failed.
    expect(outcomes).toMatchObject([{ kind: 'mismatch', chains: ['evm'], refuse: true, pageEnd: 'discard' }]);
    expect(sent.filter((s) => s.path === '/v1/wallets/fingerprints/withdraw').map((s) => s.body)).toMatchObject([{ chain: 'evm', address: KEY.evm, sentToPage: true, shownInWindow: true }]);
    expect(sent.filter((s) => s.path === '/v1/wallets/early-addresses/discarded').map((s) => s.body.reason)).toEqual(['mismatch']);
    expect(b.backend.count('/v1/sessions/revoke')).toBe(1);
    await idle(works);
    expect(outcomes).toHaveLength(1);
    expect(sent.filter((s) => s.path === '/v1/wallets/early-addresses/discarded')).toHaveLength(1);
    // Nothing persisted, nothing answered: the next request finds no session.
    expect(b.backend.count('/v1/vault/shares')).toBe(0);
    expect((await t.request('eth_accounts')).result).toEqual([]);
  });

  // The wait is in real time (the early part's limits don't follow the vault's test clock): about 3 s.
  // Its own limit: it waits out the real report wait (3 s), so most of vitest’s default 5 s is gone before a slow
  // machine has done any of the work around it. The wait is what is tested; there is nothing to split.
  it('the refusal waits at most EARLY_REPORT_WAIT_MS for reports the API never answers', { timeout: 15_000 }, async () => {
    const outcomes: EarlyOutcome[] = [];
    const { b } = returning({ app: BOTH, recorded: { ...KEY, evm: WRONG.evm } });
    for (const route of ['/v1/wallets/fingerprints/withdraw', '/v1/wallets/early-addresses/discarded']) b.backend.overrides.set(route, () => new Promise<Response>(() => undefined));
    const t = await tab(b, { outcomes, send: true });
    const pending = t.request('hana_login');
    const run = await popupHello(t);
    await deliverToken(t, g, run);
    await until(t, () => outcomes.length === 1, 'the refusing outcome');
    const from = Date.now();
    expect((await pending).error?.code).toBe('wallet_check_failed');
    const waited = Date.now() - from;
    expect(waited).toBeGreaterThan(EARLY_REPORT_WAIT_MS - 500);
    expect(waited).toBeLessThan(EARLY_REPORT_WAIT_MS + 2000);
  }, 15_000);

  it('a revocation that fails is tried once more in the background; the sign-in still ends `wallet_check_failed`', async () => {
    for (const failures of [1, 5]) {
      const { b } = returning({ app: BOTH, recorded: { ...KEY, evm: WRONG.evm } });
      let tries = 0;
      b.backend.overrides.set('/v1/sessions/revoke', () => (++tries <= failures ? Promise.resolve(apiError(503, 'unavailable')) : Promise.resolve(undefined)));
      const t = await tab(b, { send: true });
      const pending = t.request('hana_login');
      const run = await popupHello(t);
      await deliverToken(t, g, run);
      expect((await pending).error?.code).toBe('wallet_check_failed');
      expect(tries).toBe(1);
      // The retry (EARLY_REVOKE_RETRY_MS; the test clock runs short timers at once): one more, never a third.
      await until(t, () => tries === 2, 'the second try');
      await new Promise((r) => setTimeout(r, 0));
      expect(tries).toBe(2);
      expect(EARLY_REVOKE_RETRY_MS).toBeGreaterThan(0);
    }
  });

  it('a cancel while the refusal waits for its reports: still `wallet_check_failed`, the session still revoked', async () => {
    const outcomes: EarlyOutcome[] = [];
    const { b, sent } = returning({ app: BOTH, recorded: { ...KEY, evm: WRONG.evm } });
    let answerReports!: () => void;
    const reportsHeld = new Promise<void>((r) => (answerReports = r));
    for (const route of ['/v1/wallets/fingerprints/withdraw', '/v1/wallets/early-addresses/discarded']) {
      b.backend.overrides.set(route, async (call) => {
        sent.push({ path: call.path, body: call.body as Record<string, unknown> });
        await reportsHeld;
        return json(200, { reported: true });
      });
    }
    const t = await tab(b, { outcomes, send: true });
    const pending = t.request('hana_login');
    const run = await popupHello(t);
    await deliverToken(t, g, run);
    await until(t, () => outcomes.length === 1 && sent.filter((s) => s.path !== '/v1/wallets/lookup').length === 2, 'the refusal, its reports held');
    await t.request('hana_cancelLogin');
    answerReports();
    expect((await pending).error?.code).toBe('wallet_check_failed');
    expect(b.backend.count('/v1/sessions/revoke')).toBe(1);
    expect(outcomes).toMatchObject([{ kind: 'mismatch', refuse: true, pageEnd: 'discard' }]);
    // The cancel reported nothing more (the early part had already ended).
    expect(sent.filter((s) => s.path === '/v1/wallets/early-addresses/discarded').map((s) => s.body.reason)).toEqual(['mismatch']);
  });

  it('a failure after the key arrived (before the sign-in is done): the page ends `discard` (void), never `confirmed`; the report', async () => {
    const outcomes: EarlyOutcome[] = [];
    const works: Promise<unknown>[] = [];
    const { b, sent } = returning({ app: BOTH });
    // Pinned: the result released before the key (only a released result's `void` is told).
    const t = await tab(b, { outcomes, send: true, works, untilReleased: true, onMark: (n) => {
      // Right after the comparison, before the sign-in is done: its time limit ends it (as any late failure would).
      if (n === EARLY_MARKS.settled) queueMicrotask(() => (t.vault as unknown as { pending: { abort(e: VaultError): void } | null }).pending?.abort(new VaultError('login_timeout', 'late')));
    } });
    const pending = t.request('hana_login');
    const run = await popupHello(t);
    await deliverToken(t, g, run);
    expect((await pending).error).toBeDefined();
    await idle(works);
    expect(outcomes).toMatchObject([{ kind: 'void', pageEnd: 'discard' }]);
    expect(sent.filter((s) => s.path === '/v1/wallets/early-addresses/discarded').map((s) => s.body.reason)).toEqual(['timeout']);
  });
});

describe('the record write after a first sign-in (D982 piece 4c)', { retry: 0 }, () => {
  const WRITE = '/v1/wallets/fingerprints';
  /** A wallet with no record on chain yet: the lookup knows nothing, both providers answer no entries. */
  function unrecorded(o: { app?: Record<string, unknown>; rows?: Record<string, unknown>[] | null } = {}) {
    const { b, sent } = returning({ app: o.app ?? BOTH });
    for (const endpoint of [ENV.rpc, RPC_FALLBACK]) b.backend.viewLies.set(endpoint, (method) => (method === 'get_wallet_fingerprints' ? { generation: 1, entries: [] } : undefined));
    b.backend.overrides.set('/v1/wallets/lookup', (call) => {
      sent.push({ path: call.path, body: call.body as Record<string, unknown> });
      return Promise.resolve(json(200, { known: false, requestId: 'rq' }));
    });
    const rows = o.rows === undefined ? FINGERPRINT_CHAINS.map((chain) => ({ chain, address: KEY[chain], state: 'pending', salt: saltHex(chain) })) : o.rows;
    b.backend.walletRecord = () => (rows === null ? { recorded: true } : { recorded: true, fingerprints: rows });
    const writes: { body: Record<string, unknown>; stages: string[] }[] = [];
    let t: Tab | null = null;
    b.backend.overrides.set(WRITE, (call) => {
      // The sign-in's stages the page had been told when the write arrived.
      const stages = (t?.events ?? []).filter((e) => e.event === 'loginProgress').map((e) => (e.data as { stage: string }).stage);
      writes.push({ body: call.body as Record<string, unknown>, stages });
      return Promise.resolve(json(200, { fingerprints: [], requestId: 'rq' }));
    });
    return { b, sent, writes, watch: (tab_: Tab) => (t = tab_) };
  }

  it('one write, once the sign-in is done and the record answered: the key’s own entries in the fixed order, signed by the session key for its path; no confirm', async () => {
    const works: Promise<unknown>[] = [];
    const u = unrecorded();
    const t = await tab(u.b, { works });
    u.watch(t);
    const { reply } = await login(t, g);
    expect(reply.error).toBeUndefined();
    await until(t, () => u.writes.length === 1, 'the write');
    await idle(works);
    expect(u.writes).toHaveLength(1);
    const w = u.writes[0]!;
    expect(w.stages).toContain('done');
    const paths = u.b.backend.calls.map((c) => c.path);
    expect(paths.indexOf('/v1/wallets/record')).toBeLessThan(paths.indexOf(WRITE));
    expect(Object.keys(w.body).sort()).toEqual(['entries', 'sessionPublicKey', 'signature']);
    const entries = (w.body.entries as { chain: FingerprintChain; entry: number[] }[]).map((e) => ({ chain: e.chain, entry: Uint8Array.from(e.entry) }));
    expect(entries.map((e) => e.chain)).toEqual(['stellar', 'evm', 'near']);
    for (const e of entries) expect(Array.from(e.entry)).toEqual(Array.from(walletFingerprint({ signer: ENV.signer, path: PATH, generation: 1, derivationVersion: 1, chain: e.chain, address: KEY[e.chain], salt: salt(e.chain) })));
    const loginBody = u.b.backend.calls.find((c) => c.path === '/v1/login')!.body as Record<string, unknown>;
    expect(w.body.sessionPublicKey).toEqual(loginBody.sessionPublicKey);
    expect(verifyWalletFingerprintWrite(Uint8Array.from(w.body.sessionPublicKey as number[]), { signer: ENV.signer, path: PATH, generation: 1, derivationVersion: 1, entries }, Uint8Array.from(w.body.signature as number[]))).toBe(true);
    // The writing sign-in confirms nothing (only a different, later one may).
    expect(u.sent.some((x) => x.path === '/v1/wallets/fingerprints/confirm')).toBe(false);
    // Nothing logged with an address or a salt: the vault logs nothing here (the console is quiet).
  });

  it('step 0: a lookup that answers only after this sign-in wrote, naming its own records `on_chain`: never confirmed by the writer', async () => {
    const works: Promise<unknown>[] = [];
    const u = unrecorded();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    u.b.backend.overrides.set('/v1/wallets/lookup', async (call) => {
      u.sent.push({ path: call.path, body: call.body as Record<string, unknown> });
      await gate;
      return json(200, { known: true, path: PATH, generation: 1, memberPinRule: false, entries: FINGERPRINT_CHAINS.map((chain) => ({ chain, address: KEY[chain], salt: saltHex(chain), state: 'on_chain' })), requestId: 'rq' });
    });
    const t = await tab(u.b, { works });
    u.b.backend.overrides.set('/v1/login', async () => undefined);
    u.watch(t);
    const { reply } = await login(t, g);
    expect(reply.error).toBeUndefined();
    await until(t, () => u.writes.length === 1, 'the write');
    release();
    await idle(works);
    expect(u.sent.some((x) => x.path === '/v1/wallets/fingerprints/confirm')).toBe(false);
  });

  it('only rows whose address is the key’s own; a row with another address recorded before is reported, never written', async () => {
    const works: Promise<unknown>[] = [];
    const u = unrecorded({
      rows: [
        { chain: 'stellar', address: KEY.stellar, state: 'pending', salt: saltHex('stellar') },
        { chain: 'evm', address: WRONG.evm, state: 'on_chain' },
        { chain: 'near', address: WRONG.near, state: 'pending', salt: saltHex('near') },
      ],
    });
    const t = await tab(u.b, { works });
    await login(t, g);
    await until(t, () => u.writes.length === 1, 'the write');
    await idle(works);
    expect((u.writes[0]!.body.entries as { chain: string }[]).map((e) => e.chain)).toEqual(['stellar']);
    expect(u.sent.filter((x) => x.path === '/v1/wallets/fingerprints/withdraw').map((x) => x.body)).toMatchObject([{ chain: 'evm', address: KEY.evm, sentToPage: false, shownInWindow: false }]);
  });

  it('nothing sent: the env’s switch off in this sign-in’s GET /v1/app answer, or a record answer without `fingerprints` (a v4 contract, the API’s switch)', async () => {
    for (const o of [{ app: { earlyAddresses: true } }, { rows: null }] as const) {
      const works: Promise<unknown>[] = [];
      const u = unrecorded(o);
      const t = await tab(u.b, { works });
      const { reply } = await login(t, g);
      expect(reply.error).toBeUndefined();
      await until(t, () => u.b.backend.count('/v1/wallets/record') === 1, 'the record');
      await idle(works);
      expect(u.writes).toEqual([]);
    }
  });

  it('a write that fails changes nothing for the sign-in and is not tried again; an unlock never writes', async () => {
    const works: Promise<unknown>[] = [];
    const u = unrecorded();
    u.b.backend.overrides.set(WRITE, (call) => {
      u.writes.push({ body: call.body as Record<string, unknown>, stages: [] });
      return Promise.resolve(apiError(503, 'fingerprints_unavailable'));
    });
    const t = await tab(u.b, { works });
    const { reply } = await login(t, g);
    expect(addressesOf(reply)).toMatchObject({ stellar: KEY.stellar, evm: KEY.evm });
    await until(t, () => u.writes.length === 1, 'the write');
    await idle(works);
    expect(u.writes).toHaveLength(1);
    // A new page of the same vault opens the stored session: no sign-in, no write (whatever the record answers).
    const again = await readyTab(u.b, { googleJwk: g.jwk, env: ENV2, options: { earlyTrack: (w) => void works.push(w) } });
    tabs.push(again);
    expect((await again.ready()).status).toBe('logged_in');
    await idle(works);
    expect(u.writes).toHaveLength(1);
  });

  it('a refused sign-in (a mismatch on a chain sent to the page) writes nothing', async () => {
    const works: Promise<unknown>[] = [];
    const { b } = returning({ app: BOTH, recorded: { ...KEY, evm: WRONG.evm } });
    const writes: unknown[] = [];
    b.backend.walletRecord = () => ({ recorded: true, fingerprints: FINGERPRINT_CHAINS.map((chain) => ({ chain, address: KEY[chain], state: 'pending', salt: saltHex(chain) })) });
    b.backend.overrides.set(WRITE, (call) => {
      writes.push(call.body);
      return Promise.resolve(json(200, { fingerprints: [] }));
    });
    const t = await tab(b, { send: true, works });
    const pending = t.request('hana_login');
    const run = await popupHello(t);
    await deliverToken(t, g, run);
    expect((await pending).error?.code).toBe('wallet_check_failed');
    await idle(works);
    expect(writes).toEqual([]);
    expect(b.backend.count('/v1/wallets/record')).toBe(0);
  });
});

describe('the email-sharing step after the key (D411 `at_login`): the sign-in waits on the user', { retry: 0 }, () => {
  const SEALED = `se1.${'A'.repeat(60)}`;
  const STATE = '/v1/identity/email-consent/state';
  const DECIDE = '/v1/identity/email-consent';
  const say = (t: Tab, w: FakeWindow, data: Record<string, unknown>) => t.dispatch({ data: { v: 1, ...data }, origin: ENV.authOrigin, source: w });
  async function sheetRequest(t: Tab, w: FakeWindow): Promise<void> {
    await t.waitUntil(() => {
      if (w.posted.some((p) => p.message.t === 'hana:email-share-request')) return true;
      say(t, w, { t: 'hana:email-share-hello' });
      return false;
    }, 'the sharing sheet');
  }

  it('`confirmed` is held while the sheet waits for the user, then told before the reply', async () => {
    const outcomes: EarlyOutcome[] = [];
    const order: string[] = [];
    const { b } = returning({ app: { ...BOTH, identityEmail: 'at_login' } });
    b.backend.googleRecord = () => ({ accepted: true, sealedEmail: SEALED });
    b.backend.overrides.set(STATE, () => Promise.resolve(json(200, { setting: 'at_login', state: 'not_asked', requestId: 'rq' })));
    b.backend.overrides.set(DECIDE, (c) => Promise.resolve(json(200, { state: (c.body as { decision: string }).decision, requestId: 'rq' })));
    const t = await tab(b, { outcomes, send: true, env: Object.freeze({ ...EMAIL_ENV, rpcFallback: RPC_FALLBACK }), options: { googleEmailFlow: 'token_first' }, onMark: (n) => n === EARLY_MARKS.settled && order.push('settled') });
    const pending = t.request('hana_login');
    const run = await popupHello(t);
    const relayKey = run.params.relayKey as Uint8Array;
    const { id } = followSlot(run.params.followKey as Uint8Array, 1);
    b.backend.writeRelayRaw(id, await encryptRelayPayload(relayKey, id, { accessToken: 'ya29.share-test' }));
    const token = await g.token(tokenClaims(run.params, {}, b.timers.now));
    await b.backend.writeRelay(run.params.relayId as string, relayKey, { idToken: token, access: 'follow' } as RelayPayload);
    await sheetRequest(t, run.popup);
    // The key arrived and was compared; the sign-in waits on the user's answer: `confirmed` not yet told.
    expect(order).toEqual(['settled']);
    expect(outcomes).toEqual([]);
    void pending.then(() => order.push(outcomes.length === 1 ? 'reply, after the outcome' : 'reply'));
    say(t, run.popup, { t: 'hana:email-share-answer', answer: 'granted' });
    expect((await pending).error).toBeUndefined();
    expect(outcomes).toMatchObject([{ kind: 'confirmed', pageEnd: 'confirmed' }]);
    expect(order).toEqual(['settled', 'reply, after the outcome']);
  });
});

describe('every exit after addresses reached the page ends the early part once', { retry: 0 }, () => {
  /**
   * A sign-in past the point the page got addresses, its /v1/login held (the vault's request doesn't take the sign-in's
   * abort). `ignoresAbort`: never answered, so the sign-in's own code never reaches its catch and the reply never comes:
   * only the abort hook can end the early part. Otherwise `release()` lets it answer, and the sign-in then fails on its
   * abort through its own catch, a second, later path to the same end.
   */
  async function stuckAfterSend(ignoresAbort: boolean, app: Record<string, unknown> = BOTH) {
    const results: EarlyResult[] = [];
    const outcomes: EarlyOutcome[] = [];
    const works: Promise<unknown>[] = [];
    const { b, sent } = returning({ app });
    const t = await tab(b, { results, outcomes, send: true, works });
    const pending = t.request('hana_login');
    // The tab closes at the test's end with the reply still owed when the request ignores the abort.
    pending.catch(() => undefined);
    const run = await popupHello(t);
    let release!: () => void;
    const held = new Promise<undefined>((r) => (release = () => r(undefined)));
    b.backend.overrides.set('/v1/login', () => (ignoresAbort ? new Promise<Response>(() => undefined) : held));
    await deliverToken(t, g, run);
    await until(t, () => results.length === 1 && b.backend.count('/v1/login') === 1, 'the result, the login held');
    const discards = () => sent.filter((s) => s.path === '/v1/wallets/early-addresses/discarded').map((s) => s.body.reason);
    return { b, t, pending, results, outcomes, sent, discards, release, settleDown: () => idle(works) };
  }
  type Stuck = Awaited<ReturnType<typeof stuckAfterSend>>;

  for (const ignoresAbort of [false, true]) {
    // The user's own actions (a cancel, a newer sign-in, a logout) raise no staff alert (the spec's "The event");
    // the time limit does. The page is told (void) in every case.
    // Each `end` gives back the request it started (or nothing): the test settles it before it ends. A sign-out
    // answers only after its storage work, which a loaded machine can leave unfinished at the test's last line; the
    // harness then fails the run with "The tab closed (its test ended) still waiting for reply to hana_logout".
    for (const [name, end, reason, code] of [
      ['the user cancels', (s: Stuck): Promise<unknown> | void => s.t.request('hana_cancelLogin'), null, 'login_cancelled'],
      ['a newer sign-in replaces it', (s: Stuck): Promise<unknown> | void => void s.t.request('hana_login').catch(() => undefined), null, 'login_cancelled'],
      ['a logout', (s: Stuck): Promise<unknown> | void => s.t.request('hana_logout'), null, 'login_cancelled'],
      ['the time limit', (s: Stuck): Promise<unknown> | void => s.b.timers.advance(LOGIN_PENDING_MS), 'timeout', 'login_timeout'],
    ] as const) {
      it(`${name}${ignoresAbort ? ', the request ignoring the abort' : ''}: the page told once (void), ${reason ? `the API one report (${reason})` : 'no report to the API'}`, async () => {
        const s = await stuckAfterSend(ignoresAbort);
        expect(sendableAddresses(s.results[0]!).length).toBe(3);
        const started = end(s);
        await until(s.t, () => s.outcomes.length > 0, 'the outcome');
        s.release();
        if (!ignoresAbort) expect((await s.pending).error?.code).toBe(code);
        if (reason) await until(s.t, () => s.discards().length > 0, 'the discard report');
        await s.settleDown();
        expect(s.outcomes.map((o) => o.kind)).toEqual(['void']);
        expect(s.discards()).toEqual(reason ? [reason] : []);
        // Nothing more after it, whatever else ends.
        s.t.pageHide();
        await s.t.request('hana_cancelLogin');
        // The request that ended it has its answer before the test ends (see above).
        await started;
        await s.settleDown();
        expect(s.discards()).toEqual(reason ? [reason] : []);
        expect(s.outcomes).toHaveLength(1);
      });
    }
  }

  it('the vault’s page going into the back/forward cache (`persisted`): nothing ends, nothing is reported', async () => {
    const s = await stuckAfterSend(false);
    s.t.pageHide(true);
    await s.settleDown();
    expect([s.outcomes, s.discards()]).toEqual([[], []]);
    await s.t.request('hana_cancelLogin');
    s.release();
    expect((await s.pending).error?.code).toBe('login_cancelled');
    await s.settleDown();
    expect(s.outcomes.map((o) => o.kind)).toEqual(['void']);
    expect(s.discards()).toEqual([]);
  });

  it('the vault’s page really going away: one report (`page_closed`, keepalive), the page told (void); the sign-in is not ended by it', async () => {
    const s = await stuckAfterSend(false);
    s.t.pageHide();
    await until(s.t, () => s.discards().length > 0, 'the discard report');
    const call = s.b.backend.calls.find((c) => c.path === '/v1/wallets/early-addresses/discarded')!;
    expect(call.keepalive).toBe(true);
    expect(s.outcomes.map((o) => o.kind)).toEqual(['void']);
    let replied = false;
    void s.pending.then(() => (replied = true));
    await s.settleDown();
    expect(replied).toBe(false);
    s.t.pageHide();
    await s.t.request('hana_cancelLogin');
    s.release();
    expect((await s.pending).error?.code).toBe('login_cancelled');
    await s.settleDown();
    expect(s.discards()).toEqual(['page_closed']);
    expect(s.outcomes).toHaveLength(1);
  });

  it('a cancel with only the window’s lines shown (the env switch alone): the page told nothing new, the API nothing', async () => {
    const s = await stuckAfterSend(false, ENV_ONLY);
    expect(s.results[0]!.page).toBe(false);
    await s.t.request('hana_cancelLogin');
    s.release();
    expect((await s.pending).error?.code).toBe('login_cancelled');
    await s.settleDown();
    expect(s.outcomes.map((o) => o.kind)).toEqual(['void']);
    expect(s.sent.map((x) => x.path)).toEqual(['/v1/wallets/lookup']);
  });
});

describe('step 0: the confirm on a real network’s order (2026-12-09; /v1/login never held)', { retry: 0 }, () => {
  /** `tab`, with /v1/login answered at once: nothing waits for the early check, as on a real network. */
  async function unheld(b: Browser, o: Parameters<typeof tab>[1] = {}): Promise<Tab> {
    const t = await tab(b, o);
    b.backend.overrides.set('/v1/login', async () => undefined);
    return t;
  }

  it('the lookup answers only after the sign-in is done: nothing shown, and the confirm still follows, from this session', async () => {
    const results: EarlyResult[] = [];
    const outcomes: EarlyOutcome[] = [];
    const { b, sent } = returning({ early: true, state: 'on_chain' });
    const answered = b.backend.overrides.get('/v1/wallets/lookup')!;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    b.backend.overrides.set('/v1/wallets/lookup', async (call) => {
      await gate;
      return answered(call);
    });
    const t = await unheld(b, { results, outcomes });
    const { reply } = await login(t, g);
    expect(reply.error).toBeUndefined();
    expect(sent.some((s) => s.path === '/v1/wallets/fingerprints/confirm')).toBe(false);
    release();
    await until(t, () => sent.some((s) => s.path === '/v1/wallets/fingerprints/confirm'), 'the confirm');
    const c = sent.find((s) => s.path === '/v1/wallets/fingerprints/confirm')!.body;
    expect(c.addresses).toEqual({ stellar: KEY.stellar, evm: KEY.evm, near: KEY.near });
    const loginBody = b.backend.calls.find((x) => x.path === '/v1/login')!.body as Record<string, unknown>;
    expect(c.sessionPublicKey).toEqual(loginBody.sessionPublicKey);
    const ctx = { env: ENV.name, signer: ENV.signer, appId: APP_ID, scopeId: SCOPE, sessionPublicKey: Uint8Array.from(c.sessionPublicKey as number[]), issuedAtMs: c.issuedAtMs as number };
    expect(verifyWalletConfirm(ctx, FINGERPRINT_CHAINS.map((chain) => ({ chain, address: KEY[chain] })), Uint8Array.from(c.signature as number[]))).toBe(true);
    expect([results, outcomes]).toEqual([[], []]);
  });

  it('a provider read that fails once: made once more on that provider, the check passes, the confirm follows', async () => {
    const results: EarlyResult[] = [];
    const { b, sent } = returning({ early: true, state: 'on_chain' });
    const honest = b.backend.viewLies.get(RPC_FALLBACK)!;
    let failed = 0;
    b.backend.viewLies.set(RPC_FALLBACK, (method, args) => {
      if (method === 'get_wallet_fingerprints' && failed === 0) {
        failed += 1;
        throw new Error('a 503 from the provider');
      }
      return honest(method, args);
    });
    // Held as `tab` holds it (until the check ends): this test is about the retry, not the order.
    const t = await tab(b, { results });
    const { reply } = await login(t, g);
    expect(reply.error).toBeUndefined();
    expect(fingerprintReads(b).filter((c) => c.endpoint === RPC_FALLBACK)).toHaveLength(2);
    expect(results.map((r) => r.kind)).toEqual(['found']);
    await until(t, () => sent.some((s) => s.path === '/v1/wallets/fingerprints/confirm'), 'the confirm');
  });

  it('a provider down for the whole sign-in: nothing shown, the confirm still follows (from the lookup)', async () => {
    const results: EarlyResult[] = [];
    const { b, sent } = returning({ early: true, state: 'on_chain' });
    b.backend.viewLies.set(RPC_FALLBACK, (method) => {
      if (method === 'get_wallet_fingerprints') throw new Error('down');
      return undefined;
    });
    const t = await unheld(b, { results });
    const { reply } = await login(t, g);
    expect(reply.error).toBeUndefined();
    await until(t, () => sent.some((s) => s.path === '/v1/wallets/fingerprints/confirm'), 'the confirm');
    expect(results).toEqual([]);
  });

  it('a record that differs from the key, found only after the sign-in is done: withdrawn (the key’s address), nothing confirmed, the next sign-in on this page makes no lookup', async () => {
    const outcomes: EarlyOutcome[] = [];
    const { b, sent } = returning({ early: true, state: 'on_chain', recorded: { ...KEY, evm: WRONG.evm } });
    const answered = b.backend.overrides.get('/v1/wallets/lookup')!;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    b.backend.overrides.set('/v1/wallets/lookup', async (call) => {
      await gate;
      return answered(call);
    });
    const t = await unheld(b, { outcomes });
    const { reply } = await login(t, g);
    expect(addressesOf(reply)).toMatchObject({ stellar: KEY.stellar, evm: KEY.evm });
    release();
    await until(t, () => sent.some((s) => s.path === '/v1/wallets/fingerprints/withdraw'), 'the withdrawal');
    expect(sent.filter((s) => s.path === '/v1/wallets/fingerprints/withdraw').map((s) => s.body)).toMatchObject([{ chain: 'evm', address: KEY.evm, sentToPage: false, shownInWindow: false }]);
    expect(sent.some((s) => s.path === '/v1/wallets/fingerprints/confirm')).toBe(false);
    expect(outcomes).toEqual([]);
    const before = earlyCalls(b).length;
    await t.request('hana_logout');
    await login(t, g);
    expect(earlyCalls(b).length).toBe(before);
  });
});
