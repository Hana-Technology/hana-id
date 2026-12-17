// The approval counter (src/vault/activity.ts, D1144): what the vault frame counts for the partner usage report
// (approval windows shown, approved, rejected, and requests auto-approved, by chain and kind), how it reports them
// (signed by the session key, at most every 5 minutes on the timer and 20 times an hour, at once when the page goes
// away, never retried), and what it never does
// (delay a request or a signature, send anything about a person, grow without bound).
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ACTIVITY_LIMITS, type ActivityBody, activityMessage } from '@hana-id/core';
import { functionSelector } from '@hana-id/core/decode';
import {
  ACTIVITY_FLUSH_MS,
  ACTIVITY_MAX_COUNT,
  ACTIVITY_SENDS_PER_HOUR,
  ACTIVITY_SEND_TIMEOUT_MS,
  ActivityReporter,
  type ActivityReporterDeps,
  type ActivitySession,
} from '../../src/vault/activity.ts';
import { POPUP_REUSE_MS } from '../../src/vault/approvals.ts';
import { SHARE_FRESH_MS } from '../../src/vault/vault.ts';
import type { Timers } from '../../src/vault/runtime.ts';
import { APP_ID, type ApiCall, Browser, ENV, type Google, HOUR, PARTNER, type Tab, answer, answerConsent, apiError, google, login, makeConfig, openApproval, readyTab, sleepReal, waitLauncher } from './harness.ts';
import { CHAIN, EVM_VAULT, PASSPHRASE, POOL, addr, evmTx, evmTxSigner, invoke, stellarTx, stellarTxSignedBy } from './chains.ts';

// ---- the reporter alone, on a hand-run clock ----

class Clock implements Timers {
  now = 1_800_000_000_000;
  private seq = 0;
  private readonly due = new Map<number, { at: number; fn: () => void }>();
  setTimeout(fn: () => void, ms: number): unknown {
    const id = ++this.seq;
    this.due.set(id, { at: this.now + ms, fn });
    return id;
  }
  clearTimeout(h: unknown): void {
    this.due.delete(h as number);
  }
  advance(ms: number): void {
    const end = this.now + ms;
    for (;;) {
      const next = [...this.due.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      this.due.delete(next[0]);
      this.now = Math.max(this.now, next[1].at);
      next[1].fn();
    }
    this.now = end;
  }
  armed(): number {
    return this.due.size;
  }
}

// Waits for the report in flight, if any, to settle (signed, sent, its counts taken, the next timer armed): the signing
// is real, so a fixed wait isn't enough under load.
const settled = (x: Rig) => x.r.settled();

async function sessionKey(): Promise<ActivitySession & { publicKey: CryptoKey }> {
  const kp = (await crypto.subtle.generateKey({ name: 'Ed25519' }, false, ['sign', 'verify'])) as CryptoKeyPair;
  const raw = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey));
  return { privateKey: kp.privateKey, sessionPublicKey: raw, publicKey: kp.publicKey };
}

interface Rig {
  clock: Clock;
  r: ActivityReporter;
  sent: { body: ActivityBody; keepalive: boolean; signal: AbortSignal }[];
  key: Awaited<ReturnType<typeof sessionKey>>;
  setSession(s: ActivitySession | null): void;
}

async function rig(send?: ActivityReporterDeps['send']): Promise<Rig> {
  const clock = new Clock();
  const key = await sessionKey();
  let session: ActivitySession | null = key;
  const sent: Rig['sent'] = [];
  const r = new ActivityReporter({
    signer: 'signer.test',
    appId: 'app_1',
    timers: clock,
    now: () => clock.now,
    session: () => session,
    send: async (body, o) => {
      sent.push({ body, ...o });
      if (send) await send(body, o);
    },
  });
  return { clock, r, sent, key, setSession: (s) => (session = s) };
}

const EVM_TX = { chain: 'evm', kind: 'evm_tx' } as const;
const STELLAR_TX = { chain: 'stellar', kind: 'stellar_tx' } as const;

describe('the reporter', () => {
  it('counts wait 5 minutes after the first (D1151), then go in one report signed by the session key over the activity layout', async () => {
    expect([ACTIVITY_FLUSH_MS, ACTIVITY_SENDS_PER_HOUR]).toEqual([5 * 60_000, 20]);
    const x = await rig();
    x.r.count(EVM_TX, 'shown');
    x.r.count(EVM_TX, 'approved');
    x.r.count(EVM_TX, 'shown');
    x.r.count(STELLAR_TX, 'auto');
    x.clock.advance(ACTIVITY_FLUSH_MS - 1);
    await settled(x);
    expect(x.sent).toHaveLength(0);
    x.clock.advance(1);
    await settled(x);
    expect(x.sent).toHaveLength(1);
    const { body, keepalive } = x.sent[0]!;
    expect(keepalive).toBe(false);
    expect(Object.keys(body).sort()).toEqual(['entries', 'issuedAtMs', 'nonce', 'sessionPublicKey', 'signature']);
    expect(body.entries).toEqual([
      { chain: 'evm', kind: 'evm_tx', outcome: 'shown', n: 2 },
      { chain: 'evm', kind: 'evm_tx', outcome: 'approved', n: 1 },
      { chain: 'stellar', kind: 'stellar_tx', outcome: 'auto', n: 1 },
    ]);
    expect(body.issuedAtMs).toBe(x.clock.now);
    expect(body.nonce).toHaveLength(ACTIVITY_LIMITS.nonceBytes);
    expect(body.sessionPublicKey).toEqual([...x.key.sessionPublicKey]);
    const message = activityMessage({ signer: 'signer.test', appId: 'app_1', sessionPublicKey: x.key.sessionPublicKey, issuedAtMs: body.issuedAtMs, nonce: Uint8Array.from(body.nonce), entries: body.entries });
    expect(await crypto.subtle.verify({ name: 'Ed25519' }, x.key.publicKey, Uint8Array.from(body.signature), message)).toBe(true);
    expect(x.r.pending()).toBe(0);
    // Nothing more to send: no timer left.
    expect(x.clock.armed()).toBe(0);
  });

  it('counts only keys the API takes: a kind of another chain, an unknown kind or chain, `auto` for a kind no policy may sign', async () => {
    const x = await rig();
    for (const [subject, outcome] of [
      [{ chain: 'stellar', kind: 'evm_tx' }, 'shown'],
      [{ chain: 'evm', kind: 'bitcoin_tx' }, 'shown'],
      [{ chain: 'btc', kind: 'raw' }, 'shown'],
      [{ chain: 'near', kind: 'raw' }, 'shown'],
      [{ chain: 'evm', kind: 'evm_sponsored' }, 'auto'],
      [{ chain: 'evm', kind: 'evm_tx' }, 'cancelled'],
      [{ chain: 'evm', kind: 'evm_tx', address: '0xabc' }, 'nope'],
    ] as const) {
      x.r.count(subject as never, outcome as never);
    }
    expect(x.r.pending()).toBe(0);
    expect(x.clock.armed()).toBe(0);
  });

  it('bounded: one key holds at most its cap; a report carries at most 40 entries of at most 50, the rest kept for the next', async () => {
    const x = await rig();
    for (let i = 0; i < ACTIVITY_MAX_COUNT + 50; i++) x.r.count(EVM_TX, 'shown');
    expect(x.r.pending()).toBe(ACTIVITY_MAX_COUNT);
    x.clock.advance(ACTIVITY_FLUSH_MS);
    await settled(x);
    expect(x.sent[0]!.body.entries).toEqual([{ chain: 'evm', kind: 'evm_tx', outcome: 'shown', n: ACTIVITY_LIMITS.maxN }]);
    expect(x.r.pending()).toBe(ACTIVITY_MAX_COUNT - ACTIVITY_LIMITS.maxN);
    // 45 keys: 40, then 5 one interval later.
    const y = await rig();
    const kinds = ['stellar_tx', 'stellar_auth_entry', 'stellar_message', 'raw'] as const;
    const keys: [string, string][] = [];
    for (const k of kinds) keys.push(['stellar', k]);
    for (const k of ['evm_tx', 'personal_sign', 'eip712', 'raw', 'evm_sponsored'] as const) keys.push(['evm', k]);
    for (const k of ['near_tx', 'near_message', 'near_delegate'] as const) keys.push(['near', k]);
    for (const k of ['solana_tx', 'solana_message'] as const) keys.push(['solana', k]);
    for (const k of ['sui_tx', 'sui_message'] as const) keys.push(['sui', k]);
    let made = 0;
    for (const [chain, kind] of keys) {
      for (const outcome of ['shown', 'approved', 'rejected'] as const) {
        if (made === 45) break;
        y.r.count({ chain, kind }, outcome);
        made++;
      }
    }
    expect(made).toBe(45);
    y.clock.advance(ACTIVITY_FLUSH_MS);
    await settled(y);
    expect(y.sent[0]!.body.entries).toHaveLength(ACTIVITY_LIMITS.maxEntries);
    y.clock.advance(ACTIVITY_FLUSH_MS);
    await settled(y);
    expect(y.sent[1]!.body.entries).toHaveLength(5);
    expect(y.r.pending()).toBe(0);
  });

  it('at most 20 reports an hour: past that the counts wait for the oldest report to leave the hour', async () => {
    const x = await rig();
    for (let i = 0; i < ACTIVITY_SENDS_PER_HOUR; i++) {
      x.r.count(EVM_TX, 'shown');
      // A tab hidden and shown again every 2 minutes: each hide reports at once.
      x.clock.advance(2 * 60_000);
      x.r.pageHidden();
      // Each report signed and sent (the signing is real, so its time varies), then settled.
      await settled(x);
      expect(x.sent).toHaveLength(i + 1);
    }
    expect(x.sent).toHaveLength(ACTIVITY_SENDS_PER_HOUR);
    const firstAt = x.sent[0]!.body.issuedAtMs;
    x.r.count(EVM_TX, 'approved');
    x.r.pageHidden();
    x.clock.advance(ACTIVITY_FLUSH_MS);
    await settled(x);
    expect(x.sent).toHaveLength(ACTIVITY_SENDS_PER_HOUR);
    expect(x.r.pending()).toBe(1);
    x.clock.advance(firstAt + HOUR - x.clock.now);
    await settled(x);
    expect(x.sent).toHaveLength(ACTIVITY_SENDS_PER_HOUR + 1);
    expect(x.sent.at(-1)!.body.entries).toEqual([{ chain: 'evm', kind: 'evm_tx', outcome: 'approved', n: 1 }]);
  });

  it.each([
    ['refused (429)', () => Promise.reject(new Error('429'))],
    ['a network failure', () => Promise.reject(new TypeError('Failed to fetch'))],
    [
      'a throw before any promise',
      () => {
        throw new Error('sync');
      },
    ],
  ] as const)('%s: the report’s counts are gone, never sent again', async (_, fail) => {
    const x = await rig(fail as ActivityReporterDeps['send']);
    x.r.count(EVM_TX, 'shown');
    x.clock.advance(ACTIVITY_FLUSH_MS);
    await settled(x);
    expect(x.sent).toHaveLength(1);
    expect(x.r.pending()).toBe(0);
    x.clock.advance(HOUR);
    await settled(x);
    expect(x.sent).toHaveLength(1);
    // The next count is reported as usual.
    x.r.count(EVM_TX, 'approved');
    x.clock.advance(ACTIVITY_FLUSH_MS);
    await settled(x);
    expect(x.sent).toHaveLength(2);
  });

  it('a report never issued (its signing fails) keeps its counts for the next; they leave the tab only as the request goes', async () => {
    const x = await rig();
    // A key that can't sign: crypto.subtle.sign rejects before any request.
    x.setSession({ privateKey: x.key.publicKey, sessionPublicKey: x.key.sessionPublicKey });
    x.r.count(EVM_TX, 'shown');
    x.r.count(EVM_TX, 'shown');
    x.clock.advance(ACTIVITY_FLUSH_MS);
    await settled(x);
    expect(x.sent).toHaveLength(0);
    expect(x.r.pending()).toBe(2);
    // The next report carries them (the timer is armed again), and one counted while it is signed stays for the one after.
    x.setSession(x.key);
    x.clock.advance(ACTIVITY_FLUSH_MS);
    x.r.count(EVM_TX, 'approved');
    await settled(x);
    expect(x.sent).toHaveLength(1);
    expect(x.sent[0]!.body.entries).toEqual([{ chain: 'evm', kind: 'evm_tx', outcome: 'shown', n: 2 }]);
    expect(x.r.pending()).toBe(1);
  });

  it('a send that never answers is given up after its timeout (its signal aborted) and holds nothing up', async () => {
    const x = await rig(() => new Promise<void>(() => undefined));
    x.r.count(EVM_TX, 'shown');
    x.clock.advance(ACTIVITY_FLUSH_MS);
    await vi.waitFor(() => expect(x.sent).toHaveLength(1));
    expect(x.sent[0]!.signal.aborted).toBe(false);
    x.r.count(EVM_TX, 'approved');
    // While it is in flight, nothing else goes (one at a time).
    x.r.pageHidden();
    expect(x.sent).toHaveLength(1);
    x.clock.advance(ACTIVITY_SEND_TIMEOUT_MS);
    await settled(x);
    expect(x.sent[0]!.signal.aborted).toBe(true);
    x.r.pageHidden();
    await vi.waitFor(() => expect(x.sent).toHaveLength(2));
  });

  it('the page going away reports at once (keepalive), long before the 5 minutes', async () => {
    const x = await rig();
    x.r.count(EVM_TX, 'shown');
    x.clock.advance(1000);
    x.r.pageHidden();
    await settled(x);
    expect(x.sent).toHaveLength(1);
    expect(x.sent[0]!.keepalive).toBe(true);
    expect(x.sent[0]!.body.entries).toEqual([{ chain: 'evm', kind: 'evm_tx', outcome: 'shown', n: 1 }]);
    expect(x.r.pending()).toBe(0);
  });

  it('no session: the counts wait for one; the page going away reports at once, keepalive', async () => {
    const x = await rig();
    x.setSession(null);
    x.r.count(EVM_TX, 'shown');
    x.clock.advance(ACTIVITY_FLUSH_MS);
    await settled(x);
    expect(x.sent).toHaveLength(0);
    expect(x.r.pending()).toBe(1);
    x.setSession(x.key);
    x.r.pageHidden();
    await settled(x);
    expect(x.sent).toHaveLength(1);
    expect(x.sent[0]!.keepalive).toBe(true);
    // Nothing waiting: the page going away sends nothing.
    x.r.pageHidden();
    await settled(x);
    expect(x.sent).toHaveLength(1);
  });

  it('never throws: a subject whose fields throw, a clock that throws, a session read that throws', async () => {
    const x = await rig();
    const bad = {
      get chain(): string {
        throw new Error('boom');
      },
      kind: 'evm_tx',
    };
    expect(() => x.r.count(bad, 'shown')).not.toThrow();
    const r = new ActivityReporter({
      signer: 's',
      appId: 'app_1',
      timers: x.clock,
      now: () => {
        throw new Error('clock');
      },
      session: () => {
        throw new Error('session');
      },
      send: () => Promise.resolve(),
    });
    r.count(EVM_TX, 'shown');
    expect(() => r.pageHidden()).not.toThrow();
    expect(() => x.clock.advance(ACTIVITY_FLUSH_MS)).not.toThrow();
  });
});

// ---- in the vault ----

let g: Google;
const tabs: Tab[] = [];
beforeAll(async () => {
  g = await google();
});
afterEach(() => {
  vi.restoreAllMocks();
  for (const t of tabs.splice(0)) {
    t.close();
    t.browser.timers.dispose();
  }
});

const entry = (signature: string) => ({ selector: functionSelector(signature), signature });
const POLICY = {
  v: 1,
  label: 'Swaps on Example',
  maxConsentMs: 6 * HOUR,
  limits: { perDayCount: 3 },
  stellar: { networkPassphrases: [PASSPHRASE], maxFeeStroops: '100000', contracts: [{ id: POOL, name: 'Example pool', functions: [{ name: 'swap' }] }] },
  evm: { chains: [{ chainId: CHAIN, maxValueWei: '101000', maxValueWeiPerDay: '301500', maxFeeWei: '100000', contracts: [{ address: EVM_VAULT, name: 'Example vault', selectors: [entry('deposit(uint256)')] }] }] },
};

async function session(policy: Record<string, unknown> | null = null) {
  const browser = new Browser();
  browser.backend.serverNow = () => browser.timers.now;
  const t = await readyTab(browser, { googleJwk: g.jwk, config: makeConfig({ settings: { autoApprovePolicy: policy } }) });
  tabs.push(t);
  const { reply } = await login(t, g);
  if (!reply.result) throw new Error(`login failed: ${JSON.stringify(reply.error)}`);
  const a = (reply.result as { addresses: { stellar: string; evm: string } }).addresses;
  return { t, ...a };
}

const reports = (t: Tab): ApiCall[] => t.browser.backend.calls.filter((c) => c.path === '/v1/vault/activity');
const entriesOf = (c: ApiCall) => (c.body as ActivityBody).entries;

/** One request through a fresh approval window (past the last one's reuse time, so the launcher shows again). */
async function approveOnce(t: Tab, approved: boolean, tx = evmTx()) {
  t.browser.timers.advance(POPUP_REUSE_MS + 1000);
  const reply = t.request('eth_signTransaction', { tx });
  await waitLauncher(t, 'Review in Journear Passport');
  const popup = openApproval(t);
  const m = await popup.next('hana:approve-request');
  answer(t, popup, m, approved);
  return { reply: await reply, tx };
}

describe('the counter in the vault', () => {
  it('a window shown then approved: counted once each by its chain and kind, reported 5 minutes later, signed by the session, nothing about the person', async () => {
    const s = await session();
    const { reply, tx } = await approveOnce(s.t, true);
    expect(evmTxSigner(reply.result as string, tx)).toBe(s.evm);
    await sleepReal(10);
    // Nothing goes with the request itself.
    expect(reports(s.t)).toHaveLength(0);
    s.t.browser.timers.advance(ACTIVITY_FLUSH_MS);
    await s.t.waitUntil(() => reports(s.t).length > 0, 'the activity report');
    const [c] = reports(s.t);
    expect(entriesOf(c!)).toEqual([
      { chain: 'evm', kind: 'evm_tx', outcome: 'shown', n: 1 },
      { chain: 'evm', kind: 'evm_tx', outcome: 'approved', n: 1 },
    ]);
    expect(c!.headers['x-hana-key']).toBeDefined();
    expect(c!.headers['x-hana-parent-origin']).toBe(PARTNER);
    const b = c!.body as ActivityBody;
    const message = activityMessage({ signer: ENV.signer, appId: APP_ID, sessionPublicKey: Uint8Array.from(b.sessionPublicKey), issuedAtMs: b.issuedAtMs, nonce: Uint8Array.from(b.nonce), entries: b.entries });
    const key = await crypto.subtle.importKey('raw', Uint8Array.from(b.sessionPublicKey), { name: 'Ed25519' }, false, ['verify']);
    expect(await crypto.subtle.verify({ name: 'Ed25519' }, key, Uint8Array.from(b.signature), message)).toBe(true);
    const text = JSON.stringify(c!.body).toLowerCase();
    for (const bad of [s.evm.toLowerCase().slice(2), s.stellar.toLowerCase(), EVM_VAULT.toLowerCase().slice(2), (reply.result as string).toLowerCase().slice(2, 66), 'value', 'origin', 'address', 'partner']) expect(text).not.toContain(bad);
  });

  it('a window approved after the session ended (the device signed out while it was up): shown only, never `approved`', async () => {
    const s = await session();
    s.t.browser.timers.advance(POPUP_REUSE_MS + 1000);
    const reply = s.t.request('eth_signTransaction', { tx: evmTx() });
    await waitLauncher(s.t, 'Review in Journear Passport');
    const popup = openApproval(s.t);
    const m = await popup.next('hana:approve-request');
    // "Sign out this device" on Home while the window is up, and the window up past the share's freshness: the check
    // after the click finds the share ended, so nothing is signed.
    [...s.t.browser.backend.shares.values()].at(-1)!.revoked = true;
    s.t.browser.timers.now += SHARE_FRESH_MS + 1000;
    answer(s.t, popup, m, true);
    const r = await reply;
    expect(r.result).toBeUndefined();
    expect(r.error?.code).toBeDefined();
    const counted = (s.t.vault as unknown as { activity: { pending(): number; settled(): Promise<void> } | null }).activity;
    // The ended session sends nothing; what was counted is the window shown.
    expect(counted?.pending()).toBe(1);
    s.t.browser.timers.advance(ACTIVITY_FLUSH_MS);
    await counted?.settled();
    for (const c of reports(s.t)) expect(entriesOf(c).map((e) => e.outcome)).not.toContain('approved');
  });

  it('a window rejected: shown and rejected; a closed window counts as rejected too', async () => {
    const s = await session();
    expect((await approveOnce(s.t, false)).reply.error).toMatchObject({ code: 4001 });
    s.t.browser.timers.advance(POPUP_REUSE_MS + 1000);
    const reply = s.t.request('eth_signTransaction', { tx: evmTx() });
    await waitLauncher(s.t, 'Review in Journear Passport');
    const popup = openApproval(s.t);
    await popup.next('hana:approve-request');
    popup.closed = true;
    expect((await reply).error).toMatchObject({ code: 4001 });
    s.t.pageHide();
    await s.t.waitUntil(() => reports(s.t).length > 0, 'the activity report');
    const [c] = reports(s.t);
    expect(c!.keepalive).toBe(true);
    expect(entriesOf(c!)).toEqual([
      { chain: 'evm', kind: 'evm_tx', outcome: 'shown', n: 2 },
      { chain: 'evm', kind: 'evm_tx', outcome: 'rejected', n: 2 },
    ]);
  });

  it('auto-approved under an accepted policy: counted `auto`, no window shown or counted', async () => {
    const s = await session(POLICY);
    const grant = s.t.request('hana_requestAutoApprove');
    await waitLauncher(s.t, 'Review in Journear Passport');
    const consentPopup = openApproval(s.t);
    answerConsent(s.t, consentPopup, await consentPopup.next('hana:consent-request'), true);
    expect((await grant).result).toMatchObject({ granted: true });
    const xdr = stellarTx(s.stellar, [invoke(POOL, 'swap', [addr(s.stellar)])]);
    const r = (await s.t.request('stellar_signTransaction', { xdr, networkPassphrase: PASSPHRASE })).result as { signedTxXdr: string };
    expect(stellarTxSignedBy(r.signedTxXdr, s.stellar)).toBe(true);
    s.t.setVisibility('hidden');
    await s.t.waitUntil(() => reports(s.t).length > 0, 'the activity report');
    expect(entriesOf(reports(s.t)[0]!)).toEqual([{ chain: 'stellar', kind: 'stellar_tx', outcome: 'auto', n: 1 }]);
  });

  it.each([
    ['refused (429)', () => apiError(429, 'rate_limited')],
    ['down (503)', () => apiError(503, 'activity_unavailable')],
    [
      'a network failure',
      () => {
        throw new TypeError('Failed to fetch');
      },
    ],
  ] as const)('a report %s: signatures go on as always, and its counts are dropped, never retried', async (_, fail) => {
    const s = await session();
    s.t.browser.backend.overrides.set('/v1/vault/activity', fail as never);
    await approveOnce(s.t, true);
    s.t.browser.timers.advance(ACTIVITY_FLUSH_MS);
    await s.t.waitUntil(() => reports(s.t).length === 1, 'the activity report');
    const second = await approveOnce(s.t, true);
    expect(evmTxSigner(second.reply.result as string, second.tx)).toBe(s.evm);
    s.t.browser.timers.advance(ACTIVITY_FLUSH_MS);
    await s.t.waitUntil(() => reports(s.t).length === 2, 'the second report');
    // The second carries only the second request's counts.
    expect(entriesOf(reports(s.t)[1]!)).toEqual([
      { chain: 'evm', kind: 'evm_tx', outcome: 'shown', n: 1 },
      { chain: 'evm', kind: 'evm_tx', outcome: 'approved', n: 1 },
    ]);
    s.t.browser.timers.advance(HOUR);
    await sleepReal(20);
    expect(reports(s.t)).toHaveLength(2);
  });

  it('a report that never answers never delays an approval window or a signature', async () => {
    const s = await session();
    s.t.browser.backend.overrides.set('/v1/vault/activity', () => new Promise<Response>(() => undefined));
    await approveOnce(s.t, true);
    s.t.browser.timers.advance(ACTIVITY_FLUSH_MS);
    await s.t.waitUntil(() => reports(s.t).length === 1, 'the activity report');
    for (let i = 0; i < 3; i++) {
      const { reply, tx } = await approveOnce(s.t, true);
      expect(evmTxSigner(reply.result as string, tx)).toBe(s.evm);
    }
  });

  it('a counter that throws never costs the request (the window still shows it, the signature still comes)', async () => {
    const s = await session();
    vi.spyOn(ActivityReporter.prototype, 'count').mockImplementation(() => {
      throw new Error('counter broke');
    });
    const { reply, tx } = await approveOnce(s.t, true);
    expect(evmTxSigner(reply.result as string, tx)).toBe(s.evm);
    expect((await approveOnce(s.t, false)).reply.error).toMatchObject({ code: 4001 });
  });
});
