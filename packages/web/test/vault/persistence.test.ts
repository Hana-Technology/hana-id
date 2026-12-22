// Key persistence (docs/batch-b-spec.md "Key persistence": record, share creation, unlock, logout, lost device,
// tabs; Tests → Web unit → Persistence).
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { bls12_381 as bls } from '@noble/curves/bls12-381';
import { base58 } from '@scure/base';
import { toHex } from '@hana-id/core';
import { type RecordV1, openRecordStore, recordKey, sameStoredSession } from '../../src/vault/record.ts';
import { bytesEqual } from '@hana-id/core';
import type { Channel, Locks } from '../../src/vault/runtime.ts';
import { LOGOUT_REVOKE_TIMEOUT_MS, MEMORY_IDLE_MAX_MS, SHARE_NO_ANSWER_REUSE_MS, SIGNED_OUT_KEY_PREFIX, TOUCH_EVERY_MS, UNLOCK_TIMEOUT_MS } from '../../src/vault/vault.ts';
import { OTHER as OTHER_STELLAR, PASSPHRASE } from './chains.ts';
import {
  APP_ID,
  Browser,
  ENV,
  type Google,
  HOUR,
  PARTNER,
  SCOPE,
  START_MS,
  type Tab,
  answer,
  apiError,
  disconnectedWith,
  google,
  deliverToken,
  login,
  makeConfig,
  openApproval,
  openTab,
  persisted,
  popupHello,
  readyTab,
  sleepReal,
  type ApiCall,
} from './harness.ts';

let g: Google;
const tabs: Tab[] = [];
beforeAll(async () => {
  g = await google();
});
afterEach(() => {
  for (const t of tabs.splice(0)) {
    t.close();
    t.browser.timers.dispose();
  }
});

async function tab(browser: Browser, o: Parameters<typeof readyTab>[1] = {}): Promise<Tab> {
  const t = await readyTab(browser, { googleJwk: g.jwk, ...o });
  tabs.push(t);
  return t;
}

const KEY = recordKey(ENV.signer, APP_ID, SCOPE, 0);

async function stored(browser: Browser, key = KEY): Promise<Record<string, unknown> | undefined> {
  return (await (await openRecordStore(browser.idb)).get(key)) as Record<string, unknown> | undefined;
}

async function put(browser: Browser, record: Record<string, unknown>, key = KEY): Promise<void> {
  await (await openRecordStore(browser.idb)).put(key, record as never);
}

/** A browser whose first tab logged in ('session' mode); returns the addresses. */
const loggedIn = loggedInAt;
async function loggedInAt(browser = new Browser(), o: Parameters<typeof readyTab>[1] = {}): Promise<{ browser: Browser; first: Tab; addresses: { stellar: string; evm: string } }> {
  const first = await tab(browser, o);
  const { reply } = await login(first, g);
  return { browser, first, addresses: (reply.result as { addresses: { stellar: string; evm: string } }).addresses };
}

/**
 * The touch after an approval has been answered. A test that moves the clock by hours while one is still on its way
 * would run it into its 15-second limit (TOUCH_TIMEOUT_MS): the vault then counts it as unanswered though the API
 * took it, and the next share call needs the API's `expected` counter (one more request than the test counts).
 */
const touchLanded = (t: Tab): Promise<void> => until(() => !(t.vault as unknown as { session: { touching?: unknown } | null }).session?.touching, 'the touch to be answered');
const prkOf = (t: Tab): Uint8Array | undefined => (t.vault as unknown as { session: { prk: Uint8Array } | null }).session?.prk;
const shareIdOf = (t: Tab): Uint8Array | undefined => (t.vault as unknown as { session: { share: { shareId: Uint8Array } | null } | null }).session?.share?.shareId;
const statusOf = async (t: Tab): Promise<string> => ((await t.request('hana_status')).result as { status: string }).status;
const liveShares = (b: Browser) => [...b.backend.shares.values()].filter((s) => !s.revoked);

async function until(cond: () => boolean | Promise<boolean>, what: string): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (await cond()) return;
    await sleepReal(5);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

/** A tab that posts on the app's channel but never hears it (a tab that missed every broadcast). */
const deaf = (browser: Browser) => ({
  channel: (name: string): Channel => {
    const c = browser.bus.channel(name);
    return { postMessage: (m) => c.postMessage(m), onMessage: () => undefined, close: () => c.close() };
  },
});

/** An approved stellar_signMessage in `t` (the launcher opens the popup). */
async function approvedSign(t: Tab): Promise<void> {
  const reply = t.request('stellar_signMessage', { message: 'hello' });
  await until(() => t.launcher.label === 'Review in Journear Passport', 'the launcher');
  const popup = openApproval(t);
  answer(t, popup, await popup.next('hana:approve-request'), true);
  expect((await reply).error).toBeUndefined();
}

describe('the record', () => {
  it('is written after login under <signer>|<appId>|<scopeId>|<keyIndex>, holding PRK only under K_s', async () => {
    const { browser, first, addresses } = await loggedIn();
    const r = (await stored(browser))!;
    // Format 2: with the identity token's wallet proofs of the same addresses (not secret).
    expect(r).toMatchObject({ v: 2, walletProofs: { stellar: { address: addresses.stellar }, evm: { address: addresses.evm } }, signer: ENV.signer, appId: APP_ID, scopeId: SCOPE, keyIndex: 0, derivationVersion: 1, parentOrigin: PARTNER, counter: 0, addresses, expiresAtMs: START_MS + 12 * HOUR });
    expect(r.path).toMatch(new RegExp(`^${SCOPE}#google#\\d+#0$`, 'u'));
    expect((r.ct as Uint8Array).length).toBe(32 + 16);
    expect((r.sessionKeyPair as CryptoKeyPair).privateKey.extractable).toBe(false);
    // PRK itself is not in the record.
    const prk = prkOf(first)!;
    const values = Object.values(r).filter((v): v is Uint8Array => v instanceof Uint8Array);
    expect(values.some((v) => toHex(v).includes(toHex(prk)))).toBe(false);
    // The share was created with the create-share message, and the API saw the session used up.
    expect(browser.backend.count('/v1/vault/shares')).toBe(1);
  });

  it('the share names the device by its coarse label when the vault has one (Hana Home, D98 item 10), and sends none otherwise', async () => {
    const labelled = await loggedIn(new Browser(), { options: { deviceLabel: 'Firefox on Linux' } });
    const share = labelled.browser.backend.calls.find((c) => c.path === '/v1/vault/shares')!;
    expect(share.body).toMatchObject({ deviceLabel: 'Firefox on Linux' });
    expect(Object.keys(share.body as object).sort()).toEqual(['deviceLabel', 'sessionPublicKey', 'signature']);
    const plain = await loggedIn();
    expect(Object.keys(plain.browser.backend.calls.find((c) => c.path === '/v1/vault/shares')!.body as object).sort()).toEqual(['sessionPublicKey', 'signature']);
  });

  it('a reload (new tab) unlocks with one API call: zero /v1/derive, no /v1/login, no chain RPC', async () => {
    const { browser, addresses } = await loggedIn();
    const rpcBefore = browser.backend.rpcCalls.length;
    const loginsBefore = browser.backend.count('/v1/login');
    const second = await tab(browser);
    expect(await second.ready()).toEqual({ status: 'logged_in', addresses, expiresAtMs: START_MS + 12 * HOUR, persistence: 'session', timings: expect.any(Object) });
    expect(browser.backend.count('/v1/vault/unlock')).toBe(1);
    expect(browser.backend.count('/v1/derive')).toBe(0);
    expect(browser.backend.count('/v1/login')).toBe(loginsBefore);
    expect(browser.backend.rpcCalls.length).toBe(rpcBefore);
    // The unlock is signed over counter n + 1 = 1, and the counter is written back before the lock is released.
    expect((browser.backend.calls.find((c) => c.path === '/v1/vault/unlock')!.body as { counter: number }).counter).toBe(1);
    expect((await stored(browser))!.counter).toBe(1);
    // It broadcast the new counter (no key material).
    expect(browser.bus.sent.find((m) => (m.data as { t: string }).t === 'counter')).toBeDefined();
  });

  it('a reload in "none" mode is a full login (nothing persisted)', async () => {
    const browser = new Browser();
    await loggedIn(browser, { config: makeConfig({ settings: { persistence: 'none' } }) });
    expect(await stored(browser)).toBeUndefined();
    const second = await tab(browser, { config: makeConfig({ settings: { persistence: 'none' } }) });
    expect((await second.ready()).status).toBe('logged_out');
  });

  it('is not used from another parent origin (and not deleted)', async () => {
    const { browser } = await loggedIn(new Browser(), { config: makeConfig({ origins: [PARTNER, 'https://other.test'] }) });
    const t = openTab(browser, { googleJwk: g.jwk, config: makeConfig({ origins: [PARTNER, 'https://other.test'] }) });
    tabs.push(t);
    t.hello({ origin: 'https://other.test' });
    expect((await t.ready()).status).toBe('logged_out');
    expect(await stored(browser)).toBeDefined();
    expect(browser.backend.count('/v1/vault/unlock')).toBe(0);
  });

  describe('tamper', () => {
    const fields: [string, (r: Record<string, unknown>) => void][] = [
      ['appId', (r) => (r.appId = 'app_2')],
      ['path', (r) => (r.path = `${SCOPE}#google#999#0`)],
      ['sessionPk', (r) => ((r.sessionPk as Uint8Array)[0]! ^= 1)],
      ['expiresAtMs', (r) => (r.expiresAtMs = (r.expiresAtMs as number) + HOUR)],
      ['ct', (r) => ((r.ct as Uint8Array)[0]! ^= 1)],
      ['iv', (r) => ((r.iv as Uint8Array)[0]! ^= 1)],
      ['signer', (r) => (r.signer = 'evil-signer.testnet')],
      ['derivationVersion', (r) => (r.derivationVersion = 2)],
      ['ckdKeyHash', (r) => ((r.ckdKeyHash as Uint8Array)[0]! ^= 1)],
      ['scopeId', (r) => (r.scopeId = 'other')],
      ['an expired record', (r) => (r.expiresAtMs = START_MS - 1)],
      ['addresses (not in the AAD: the recomputed addresses differ)', (r) => (r.addresses = { stellar: 'G'.padEnd(56, 'A'), evm: '0x0000000000000000000000000000000000000001' })],
      ['a malformed shape', (r) => (r.counter = 'x')],
    ];
    it.each(fields)('%s: refused and the record deleted, logged out', async (_, change) => {
      const { browser } = await loggedIn();
      const r = (await stored(browser))!;
      change(r);
      await put(browser, r);
      const t = await tab(browser);
      expect((await t.ready()).status).toBe('logged_out');
      expect(await stored(browser)).toBeUndefined();
      expect(browser.backend.count('/v1/derive')).toBe(0);
    });

    it('parentOrigin: a record edited to another allowed origin fails its AAD there and is deleted', async () => {
      const config = makeConfig({ origins: [PARTNER, 'https://other.test'] });
      const { browser } = await loggedIn(new Browser(), { config });
      const r = (await stored(browser))!;
      r.parentOrigin = 'https://other.test';
      await put(browser, r);
      const t = openTab(browser, { googleJwk: g.jwk, config });
      tabs.push(t);
      t.hello({ origin: 'https://other.test' });
      expect((await t.ready()).status).toBe('logged_out');
      expect(await stored(browser)).toBeUndefined();
    });

    it('a bundle with another pinned CKD key (or derivation version) drops the record', async () => {
      const { browser } = await loggedIn();
      const otherKey = `bls12381g2:${base58.encode(bls.G2.ProjectivePoint.BASE.multiply(7n).toRawBytes(true))}`;
      const t = await tab(browser, { env: { ...ENV, ckdNetworkKey: otherKey } });
      expect((await t.ready()).status).toBe('logged_out');
      expect(await stored(browser)).toBeUndefined();
      expect(browser.backend.count('/v1/vault/unlock')).toBe(0);
    });
  });

  describe('unlock errors', () => {
    it('404 unknown_share deletes the record (logged out)', async () => {
      const { browser } = await loggedIn();
      browser.backend.shares.clear();
      const t = await tab(browser);
      expect((await t.ready()).status).toBe('logged_out');
      expect(await stored(browser)).toBeUndefined();
    });

    it('410 deletes the record and broadcasts revoked; the next login is a full login, never a derive', async () => {
      const { browser, first } = await loggedIn();
      for (const s of browser.backend.shares.values()) s.revoked = true;
      const t = await tab(browser);
      expect((await t.ready()).status).toBe('logged_out');
      expect(await stored(browser)).toBeUndefined();
      expect(browser.bus.sent.some((m) => (m.data as { t: string }).t === 'revoked')).toBe(true);
      // The first tab zeroes PRK and disconnects.
      expect(await first.waitEvent('disconnect')).toEqual({ code: 4900 });
      expect(prkOf(first)).toBeUndefined();
      const derives = browser.backend.count('/v1/derive');
      const { reply } = await login(t, g);
      expect(reply.result).toHaveProperty('addresses');
      expect(browser.backend.count('/v1/derive')).toBe(derives);
    });

    it('409 bad_counter retries once with expected, then succeeds', async () => {
      const { browser, addresses } = await loggedIn();
      // Another device advanced the share's counter (or a lost write): the API wants 3.
      for (const s of browser.backend.shares.values()) s.counter = 2;
      const t = await tab(browser);
      expect(await t.ready()).toMatchObject({ status: 'logged_in', addresses });
      expect(browser.backend.calls.filter((c) => c.path === '/v1/vault/unlock').map((c) => (c.body as { counter: number }).counter)).toEqual([1, 3]);
      expect((await stored(browser))!.counter).toBe(3);
    });

    it('a second 409 deletes the record', async () => {
      const { browser } = await loggedIn();
      browser.backend.overrides.set('/v1/vault/unlock', () => apiError(409, 'bad_counter', { expected: 7 }));
      const t = await tab(browser);
      expect((await t.ready()).status).toBe('logged_out');
      expect(await stored(browser)).toBeUndefined();
    });

    it('a network failure keeps the record (a later reload can still unlock)', async () => {
      const { browser } = await loggedIn();
      browser.backend.overrides.set('/v1/vault/unlock', () => {
        throw new TypeError('Failed to fetch');
      });
      const t = await tab(browser);
      expect((await t.ready()).status).toBe('logged_out');
      expect(await stored(browser)).toBeDefined();
    });
  });

  it('storage throwing falls back to "none": login uses max_uses 2, reports storage_unavailable', async () => {
    const browser = new Browser();
    browser.storeFails = true;
    const t = await tab(browser);
    const { reply, run } = await login(t, g);
    expect(run.params.maxUses).toBe(2);
    expect(reply.result).toMatchObject({ persistence: 'none', warning: 'storage_unavailable' });
    expect(browser.backend.count('/v1/vault/shares')).toBe(0);
  });

  it('share creation failing twice: the login still succeeds, then persistence turns "none"', async () => {
    const browser = new Browser();
    browser.backend.overrides.set('/v1/vault/shares', () => apiError(409, 'session_not_spent'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const t = await tab(browser);
      const { reply } = await login(t, g);
      // Reported before the share was tried: the mode the app asked for, no warning.
      expect(reply.result).toMatchObject({ persistence: 'session' });
      expect(reply.result).not.toHaveProperty('warning');
      expect(await stored(browser)).toBeUndefined();
      // Tried once more, then given up: status says the next reload needs a full login.
      expect(browser.backend.count('/v1/vault/shares')).toBe(2);
      expect((await t.request('hana_status')).result).toMatchObject({ status: 'logged_in', persistence: 'none' });
      // The partner client is told too (hana.persistence, 'persistenceChanged').
      expect(await t.waitEvent('persistenceChanged')).toEqual({ persistence: 'none' });
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]![0])).toContain('share:session_not_spent');
    } finally {
      warn.mockRestore();
    }
  });
});

describe('the share and record after the login is reported (D79)', () => {
  /** A gate for POST /v1/vault/shares: calls wait until `open()` (then reach the fake API as usual). */
  function gateShares(browser: Browser, only?: (n: number) => boolean) {
    let open!: () => void;
    const opened = new Promise<void>((resolve) => (open = resolve));
    let n = 0;
    browser.backend.overrides.set('/v1/vault/shares', async () => {
      n += 1;
      if (!only || only(n)) await opened;
      return undefined;
    });
    return { open, calls: () => n };
  }

  /** hana_login through the token, without waiting for the persist. */
  async function loginReply(t: Tab, over: Record<string, unknown> = {}) {
    const pending = t.request('hana_login');
    const run = await popupHello(t);
    await deliverToken(t, g, run, over);
    return pending;
  }

  const persistOf = (t: Tab) => (t.vault as unknown as { session: { persist: { done: Promise<void> } | null } | null }).session?.persist ?? null;

  it('replies before POST /v1/vault/shares answers; the record and share follow', async () => {
    const browser = new Browser();
    const gate = gateShares(browser);
    const t = await tab(browser);
    const reply = await loginReply(t);
    expect(reply.result).toMatchObject({ persistence: 'session' });
    await until(() => gate.calls() === 1, 'the share request');
    // The partner already has its addresses and the session works in memory; nothing is on disk yet.
    expect((await t.request('hana_status')).result).toMatchObject({ status: 'logged_in', persistence: 'session' });
    expect(await stored(browser)).toBeUndefined();
    expect(shareIdOf(t)).toBeUndefined();
    gate.open();
    await persisted(t);
    expect(persistOf(t)).toBeNull();
    expect(bytesEqual(shareIdOf(t)!, (await stored(browser))!.shareId as Uint8Array)).toBe(true);
    // A reload now unlocks.
    expect((await (await tab(browser)).ready()).status).toBe('logged_in');
  });

  it('a failed share request is tried once more, and the login persists', async () => {
    const browser = new Browser();
    let n = 0;
    browser.backend.overrides.set('/v1/vault/shares', () => {
      n += 1;
      if (n === 1) throw new TypeError('Failed to fetch');
      return undefined;
    });
    const t = await tab(browser);
    await login(t, g);
    expect(n).toBe(2);
    expect(await stored(browser)).toBeDefined();
    expect((await t.request('hana_status')).result).toMatchObject({ persistence: 'session' });
  });

  it('giving up clears the older session’s record (and revokes its share), so the next reload is a full login', async () => {
    const browser = new Browser();
    const { first } = await loggedIn(browser);
    const olderShare = [...browser.backend.shares.values()][0]!;
    // A second tab that could not unlock (network), so the record is still the first tab's session.
    browser.backend.overrides.set('/v1/vault/unlock', () => {
      throw new TypeError('Failed to fetch');
    });
    const second = await tab(browser);
    expect((await second.ready()).status).toBe('logged_out');
    browser.backend.overrides.delete('/v1/vault/unlock');
    browser.backend.overrides.set('/v1/vault/shares', () => apiError(503, 'config_unavailable'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      await login(second, g, { sub: '220000000000000000001' });
      expect(await stored(browser)).toBeUndefined();
      await until(() => olderShare.revoked, 'the older share revoked');
      expect(await first.waitEvent('disconnect')).toEqual({ code: 4900 });
      browser.backend.overrides.delete('/v1/vault/shares');
      expect((await (await tab(browser)).ready()).status).toBe('logged_out');
      // Its in-memory session goes on.
      expect((await second.request('hana_status')).result).toMatchObject({ status: 'logged_in', persistence: 'none' });
      // The log names a reason code only.
      const text = warn.mock.calls.map((c) => String(c[0])).join('\n');
      expect(text).toContain('share:config_unavailable');
      expect(text).not.toMatch(/[0-9a-f]{32}/u);
    } finally {
      warn.mockRestore();
    }
  });

  it("no false end during this tab's own sign-in: a key request while its share and record are being made, and right after", async () => {
    const browser = new Browser();
    const gate = gateShares(browser);
    const t = await tab(browser);
    await loginReply(t);
    await until(() => gate.calls() === 1, 'the share request');
    // The record isn't written yet: the check is skipped, and the request goes on to approval as usual (shown once
    // the share is made: a share-bound step waits for it).
    const reply = t.request('stellar_signMessage', { message: 'during' });
    await sleepReal(20);
    expect(await statusOf(t)).toBe('logged_in');
    gate.open();
    await t.waitUntil(() => t.launcher.label === 'Review in Journear Passport', 'the launcher');
    const popup = openApproval(t);
    answer(t, popup, await popup.next('hana:approve-request'), true);
    expect((await reply).error).toBeUndefined();
    await until(async () => (await stored(browser)) !== undefined, 'the record');
    // Right after, with its record written: still signed in, and it signs (in the same approval window).
    const second = t.request('stellar_signMessage', { message: 'after' });
    answer(t, popup, await popup.next('hana:approve-request', 1), true);
    expect((await second).error).toBeUndefined();
    expect(await statusOf(t)).toBe('logged_in');
    expect(t.events.some((e) => e.event === 'disconnect')).toBe(false);
    expect(liveShares(browser)).toHaveLength(1);
  });

  it('a logout while the share request is in flight: the share is revoked once made, and no record is written', async () => {
    const browser = new Browser();
    const gate = gateShares(browser);
    const t = await tab(browser);
    await loginReply(t);
    await until(() => gate.calls() === 1, 'the share request');
    // Logout doesn't wait for the share.
    expect((await t.request('hana_logout')).result).toBeNull();
    expect((await t.request('hana_status')).result).toMatchObject({ status: 'logged_out' });
    gate.open();
    await until(() => browser.backend.shares.size === 1 && liveShares(browser).length === 0, 'the new share revoked');
    expect(await stored(browser)).toBeUndefined();
    // A cancelled persist is not a failure: no persistenceChanged.
    expect(t.events.some((e) => e.event === 'persistenceChanged')).toBe(false);
    // Nothing comes back on a reload.
    expect((await (await tab(browser)).ready()).status).toBe('logged_out');
  });

  it('a logout while the record is being written takes the record back and revokes the share', async () => {
    const browser = new Browser();
    // This tab's store holds its first record write until the logout has started.
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let writes = 0;
    browser.openStore = async () => {
      const store = await openRecordStore(browser.idb);
      return {
        ...store,
        put: async (key, record) => {
          // The record's writes only (a login also stores its root pin, D263, under its own key).
          if (key.startsWith('pin|')) return store.put(key, record);
          writes += 1;
          if (writes === 1) await held;
          await store.put(key, record);
        },
      };
    };
    const t = await tab(browser);
    await loginReply(t);
    await until(() => writes === 1, 'the record write');
    const logout = t.request('hana_logout');
    await sleepReal(10);
    release();
    expect((await logout).result).toBeNull();
    await until(() => browser.backend.shares.size === 1 && liveShares(browser).length === 0, 'the new share revoked');
    expect(await stored(browser)).toBeUndefined();
  });

  it('a newer login in the same tab while the first one’s share is in flight: only the newer one persists', async () => {
    const browser = new Browser();
    const gate = gateShares(browser, (n) => n === 1);
    const t = await tab(browser);
    await loginReply(t);
    await until(() => gate.calls() === 1, 'the first share request');
    await login(t, g, { sub: '220000000000000000001' });
    expect((await stored(browser))!.path).toBe(`${SCOPE}#google#220000000000000000001#0`);
    gate.open();
    await until(() => browser.backend.shares.size === 2 && liveShares(browser).length === 1, 'the first share revoked');
    // The record is still the newer login's, and its share the live one.
    const r = (await stored(browser))!;
    expect(r.path).toBe(`${SCOPE}#google#220000000000000000001#0`);
    expect(bytesEqual(liveShares(browser)[0]!.shareId, r.shareId as Uint8Array)).toBe(true);
  });

  it('revoke-other-devices right after a login waits for the share instead of refusing', async () => {
    const browser = new Browser();
    const old = await loggedIn(browser);
    await old.first.request('hana_logout');
    // The logout's server revoke follows its reply (D949): let it land before the share is made live again.
    await until(() => liveShares(browser).length === 0, 'the old share revoked');
    for (const s of browser.backend.shares.values()) s.revoked = false;
    const gate = gateShares(browser);
    const t = await tab(browser);
    await loginReply(t);
    const revoke = t.request('hana_revokeOtherDevices');
    await until(() => gate.calls() === 1, 'the share request');
    await sleepReal(20);
    expect(browser.backend.count('/v1/vault/revoke-all')).toBe(0);
    gate.open();
    expect((await revoke).result).toEqual({ revoked: 1 });
  });

  it('revoke-other-devices after the share failed: refused as persistence_off', async () => {
    const browser = new Browser();
    browser.backend.overrides.set('/v1/vault/shares', () => apiError(409, 'session_not_spent'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const t = await tab(browser);
      await loginReply(t);
      expect((await t.request('hana_revokeOtherDevices')).error).toMatchObject({ code: 4100, data: { reason: 'persistence_off' } });
    } finally {
      warn.mockRestore();
    }
  });
});

describe('a second login in the same tab', () => {
  it('replaces the session and record, and revokes the old share', async () => {
    const { browser, first } = await loggedIn();
    const oldPrk = prkOf(first)!;
    const oldShare = [...browser.backend.shares.values()][0]!;
    const { reply } = await login(first, g, { sub: '220000000000000000001' });
    expect(reply.result).toHaveProperty('addresses');
    expect(oldPrk.every((b) => b === 0)).toBe(true);
    for (let i = 0; i < 50 && !oldShare.revoked; i++) await sleepReal(5);
    expect(oldShare.revoked).toBe(true);
    const r = (await stored(browser))!;
    expect(r.path).toBe(`${SCOPE}#google#220000000000000000001#0`);
    expect(browser.backend.shares.size).toBe(2);
  });
});

describe('two apps on one scope and one site', () => {
  it('see only their own record, lock and channel; a logout in one does not touch the other', async () => {
    const browser = new Browser();
    const configB = makeConfig({ appId: 'app_2', publishableKey: 'pk_test_2222222222222222222222' });
    const a = await tab(browser);
    await login(a, g);
    // App B's fake share endpoints sign for app_1 only; give app B a "none" persistence so its login needs no share.
    const b = await tab(browser, { config: { ...configB, settings: { ...configB.settings, persistence: 'none' } } });
    expect((await b.ready()).status).toBe('logged_out');
    expect(await stored(browser, recordKey(ENV.signer, 'app_2', SCOPE, 0))).toBeUndefined();
    await login(b, g);
    // A logout in app B broadcasts on hana-vault:app_2 only.
    await b.request('hana_logout');
    expect(browser.bus.sent.filter((m) => (m.data as { t: string }).t === 'logout').map((m) => m.name)).toEqual(['hana-vault:app_2']);
    await sleepReal(20);
    expect((await a.request('hana_status')).result).toMatchObject({ status: 'logged_in' });
    expect(await stored(browser)).toBeDefined();
  });
});

describe('tabs', () => {
  it('a second tab unlocks itself; each unlock advances the counter under the per-app lock', async () => {
    const { browser } = await loggedIn();
    const t2 = await tab(browser);
    const t3 = await tab(browser);
    expect((await t2.ready()).status).toBe('logged_in');
    expect((await t3.ready()).status).toBe('logged_in');
    expect(browser.backend.calls.filter((c) => c.path === '/v1/vault/unlock').map((c) => (c.body as { counter: number }).counter)).toEqual([1, 2]);
  });

  it('concurrent unlocks are serialised by the lock (no counter collision)', { retry: 0 }, async () => {
    const { browser } = await loggedIn();
    const a = openTab(browser, { googleJwk: g.jwk });
    const b = openTab(browser, { googleJwk: g.jwk });
    tabs.push(a, b);
    a.hello();
    b.hello();
    expect((await a.ready()).status).toBe('logged_in');
    expect((await b.ready()).status).toBe('logged_in');
    expect(browser.backend.calls.filter((c) => c.path === '/v1/vault/unlock').map((c) => (c.body as { counter: number }).counter).sort()).toEqual([1, 2]);
  });

  it('logout revokes the share, wipes the record, zeroes PRK and broadcasts so other tabs disconnect', async () => {
    const { browser, first } = await loggedIn();
    const second = await tab(browser);
    const prk1 = prkOf(first)!;
    const prk2 = prkOf(second)!;
    expect((await first.request('hana_logout')).result).toBeNull();
    expect(prk1.every((b) => b === 0)).toBe(true);
    expect(await stored(browser)).toBeUndefined();
    // The server revoke follows the reply (D949).
    await until(() => [...browser.backend.shares.values()][0]!.revoked, 'the share revoked');
    const revoke = browser.backend.calls.find((c) => c.path === '/v1/vault/revoke')!;
    expect((revoke.body as { counter: number }).counter).toBe(2);
    expect(await first.waitEvent('accountsChanged', 1)).toEqual({ addresses: null });
    expect(await second.waitEvent('disconnect')).toEqual({ code: 4900 });
    expect(prk2.every((b) => b === 0)).toBe(true);
    expect((await second.request('hana_status')).result).toMatchObject({ status: 'logged_out' });
    // No chain transaction for a logout.
    expect(browser.backend.calls.filter((c) => c.path === '/v1/sessions/revoke')).toHaveLength(0);
  });

  it('a login in one tab replaces the session on this device: tabs on the old share drop it', async () => {
    const { browser, first } = await loggedIn();
    const second = await tab(browser);
    const oldShare = shareIdOf(first)!;
    const oldPrk = prkOf(first)!;
    await login(second, g, { sub: '220000000000000000001' });
    expect(bytesEqual(shareIdOf(second)!, oldShare)).toBe(false);
    // The old share's tab hears a revocation naming that share, zeroes PRK and disconnects.
    const revoked = browser.bus.sent.find((m) => (m.data as { t: string }).t === 'revoked')!.data as { shareId: Uint8Array };
    expect(bytesEqual(revoked.shareId, oldShare)).toBe(true);
    expect(await first.waitEvent('disconnect')).toEqual({ code: 4900 });
    expect(oldPrk.every((b) => b === 0)).toBe(true);
    expect(await statusOf(first)).toBe('logged_out');
    expect(await statusOf(second)).toBe('logged_in');
    await until(() => liveShares(browser).length === 1, 'the old share revoked');
  });

  it("a login in a tab with no session, over another tab's record, revokes that record's share", async () => {
    const { browser, first: a } = await loggedIn();
    const shareA = shareIdOf(a)!;
    // B's unlock fails (network): B is logged out and the record (A's) stays.
    browser.backend.overrides.set('/v1/vault/unlock', () => {
      throw new TypeError('Failed to fetch');
    });
    const b = await tab(browser);
    expect((await b.ready()).status).toBe('logged_out');
    browser.backend.overrides.delete('/v1/vault/unlock');
    await login(b, g, { sub: '220000000000000000001' });
    await until(() => browser.backend.shares.get(toHex(shareA))!.revoked, "the replaced record's share revoked");
    expect(await a.waitEvent('disconnect')).toEqual({ code: 4900 });
    expect(liveShares(browser)).toHaveLength(1);
    expect(bytesEqual((await stored(browser))!.shareId as Uint8Array, shareIdOf(b)!)).toBe(true);
  });

  it('A and B unlocked, B logs in again, A logs out: no record and no live share remain, both tabs logged out', async () => {
    const { browser, first: a } = await loggedIn();
    const b = await tab(browser);
    expect(await statusOf(b)).toBe('logged_in');
    await login(b, g, { sub: '220000000000000000001' });
    await until(async () => (await statusOf(a)) === 'logged_out', 'A to drop the replaced share');
    // A logs out with no session of its own: still app-wide on this device.
    expect((await a.request('hana_logout')).result).toBeNull();
    expect(await stored(browser)).toBeUndefined();
    await until(() => liveShares(browser).length === 0, 'every share revoked');
    expect(await b.waitEvent('disconnect')).toEqual({ code: 4900 });
    expect(await statusOf(b)).toBe('logged_out');
    // A reload stays logged out.
    const c = await tab(browser);
    expect((await c.ready()).status).toBe('logged_out');
  });

  it('a logout from a tab that missed the revocation still revokes the newer session and its record', async () => {
    const browser = new Browser();
    const a = await tab(browser, { options: deaf(browser) });
    await login(a, g);
    const b = await tab(browser);
    await login(b, g, { sub: '220000000000000000001' });
    // A never heard that its share was replaced: it is still logged in on it.
    expect(await statusOf(a)).toBe('logged_in');
    await a.request('hana_logout');
    expect(await stored(browser)).toBeUndefined();
    await until(() => liveShares(browser).length === 0, 'every share revoked');
    expect(await b.waitEvent('disconnect')).toEqual({ code: 4900 });
    expect(await statusOf(a)).toBe('logged_out');
    expect(await statusOf(b)).toBe('logged_out');
  });

  it("a stale tab whose record a newer sign-in replaced ends before it signs, signed out, never another tab's newer session (D949)", async () => {
    const browser = new Browser();
    const a = await tab(browser, { options: deaf(browser) });
    await login(a, g);
    const staleShare = shareIdOf(a)!;
    const b = await tab(browser);
    await login(b, g, { sub: '220000000000000000001' });
    await until(() => browser.backend.shares.get(toHex(staleShare))!.revoked, 'the stale share revoked');
    expect(await statusOf(a)).toBe('logged_in');
    // Its sign request is refused before any window: the record is another session's (the share check of D695 would
    // have learned the same at the touch after the signature; D949 ends it first).
    const r = await a.request('stellar_signMessage', { message: 'hello' });
    expect(r.error).toMatchObject({ code: 4900, data: { reason: 'signed_out' } });
    expect(a.launcher.label).toBeNull();
    expect(await a.waitEvent('disconnect')).toEqual({ code: 4900 });
    expect(disconnectedWith(a)).toEqual(['signed_out']);
    await sleepReal(30);
    expect(await statusOf(b)).toBe('logged_in');
    expect(b.events.some((e) => e.event === 'disconnect')).toBe(false);
    expect(await stored(browser)).toBeDefined();
  });

  it('logout still ends the session locally when the API is down', async () => {
    const { browser, first } = await loggedIn();
    browser.backend.overrides.set('/v1/vault/revoke', () => apiError(503, 'config_unavailable'));
    await first.request('hana_logout');
    expect(await stored(browser)).toBeUndefined();
    expect((await first.request('hana_status')).result).toMatchObject({ status: 'logged_out' });
  });
});

/** Holds every POST /v1/vault/revoke until `release()`; each one ends early, as a network error, if its signal aborts. */
function holdRevokes(browser: Browser): { release: () => void; calls: () => ApiCall[] } {
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  const calls: ApiCall[] = [];
  browser.backend.overrides.set('/v1/vault/revoke', async (call) => {
    calls.push(call);
    await new Promise<void>((resolve, reject) => {
      void released.then(resolve);
      call.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    });
    return undefined;
  });
  return { release, calls: () => calls };
}

/** Every console method, spied and silenced: a logout's revoke must log nothing at all. */
function spyConsole(): { said: () => unknown[][]; restore: () => void } {
  const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => undefined));
  return { said: () => spies.flatMap((sp) => sp.mock.calls), restore: () => spies.forEach((sp) => sp.mockRestore()) };
}

describe('logout is local first: the device is signed out before the API answers (D949)', () => {
  it('replies before the server revoke answers: record deleted, PRK zeroed, other tabs ended; the revoke lands after', async () => {
    const { browser, first } = await loggedIn();
    const second = await tab(browser);
    const prk1 = prkOf(first)!;
    const prk2 = prkOf(second)!;
    const held = holdRevokes(browser);
    expect((await first.request('hana_logout')).result).toBeNull();
    // Signed out on this device while the API has not answered.
    expect(prk1.every((b) => b === 0)).toBe(true);
    expect(await stored(browser)).toBeUndefined();
    expect(await statusOf(first)).toBe('logged_out');
    expect(await second.waitEvent('disconnect')).toEqual({ code: 4900 });
    expect(prk2.every((b) => b === 0)).toBe(true);
    await until(() => held.calls().length === 1, 'the revoke sent');
    expect(liveShares(browser)).toHaveLength(1);
    // Sent with keepalive (it may outlive the frame) and a deadline.
    expect(held.calls()[0]!.keepalive).toBe(true);
    expect(held.calls()[0]!.signal).toBeDefined();
    // A reload in the meantime finds nothing.
    expect((await (await tab(browser)).ready()).status).toBe('logged_out');
    held.release();
    await until(() => liveShares(browser).length === 0, 'the share revoked');
  });

  it('an approval window open in another tab ends before the server answers', async () => {
    const { browser, first } = await loggedIn();
    const second = await tab(browser);
    const reply = second.request('stellar_signMessage', { message: 'hello' });
    await until(() => second.launcher.label === 'Review in Journear Passport', 'the launcher');
    const popup = openApproval(second);
    await popup.next('hana:approve-request');
    const held = holdRevokes(browser);
    await first.request('hana_logout');
    expect((await reply).error?.code).toBe(4900);
    expect(popup.closed).toBe(true);
    // Nothing was signed, and the API still hasn't answered.
    expect(liveShares(browser)).toHaveLength(1);
    held.release();
    await until(() => liveShares(browser).length === 0, 'the share revoked');
  });

  it('the per-app lock is not held across the revoke: a sign-in in another tab is stored while it is in flight', async () => {
    const { browser, first } = await loggedIn();
    const held = holdRevokes(browser);
    await first.request('hana_logout');
    await until(() => held.calls().length === 1, 'the revoke sent');
    const b = await tab(browser);
    await login(b, g, { sub: '220000000000000000001' });
    // persistLogin writes the record under the same lock.
    await until(async () => (await stored(browser))?.path === `${SCOPE}#google#220000000000000000001#0`, 'the new record');
    browser.backend.overrides.delete('/v1/vault/revoke');
    held.release();
    await until(() => liveShares(browser).length === 1, 'the old share revoked');
    expect(await statusOf(b)).toBe('logged_in');
    expect(bytesEqual(liveShares(browser)[0]!.shareId, shareIdOf(b)!)).toBe(true);
  });

  it('a revoke that fails leaves the device signed out and logs nothing', async () => {
    const { browser, first } = await loggedIn();
    const quiet = spyConsole();
    try {
      browser.backend.overrides.set('/v1/vault/revoke', () => {
        throw new TypeError('Failed to fetch');
      });
      expect((await first.request('hana_logout')).result).toBeNull();
      await until(() => browser.backend.count('/v1/vault/revoke') === 1, 'the revoke tried');
      await sleepReal(20);
      expect(await stored(browser)).toBeUndefined();
      expect(await statusOf(first)).toBe('logged_out');
      expect((await (await tab(browser)).ready()).status).toBe('logged_out');
      expect(quiet.said()).toEqual([]);
    } finally {
      quiet.restore();
    }
  });

  it('a revoke that never answers is given up at its deadline; the device stays signed out and nothing is logged', async () => {
    const { browser, first } = await loggedIn();
    const quiet = spyConsole();
    try {
      const held = holdRevokes(browser);
      expect((await first.request('hana_logout')).result).toBeNull();
      await until(() => held.calls().length === 1, 'the revoke sent');
      const signal = held.calls()[0]!.signal!;
      browser.timers.advance(LOGOUT_REVOKE_TIMEOUT_MS - 1);
      expect(signal.aborted).toBe(false);
      browser.timers.advance(1);
      expect(signal.aborted).toBe(true);
      await sleepReal(20);
      // No second attempt after the deadline; the share is left to its idle limit.
      expect(held.calls()).toHaveLength(1);
      expect(liveShares(browser)).toHaveLength(1);
      expect(await stored(browser)).toBeUndefined();
      expect(await statusOf(first)).toBe('logged_out');
      expect(quiet.said()).toEqual([]);
    } finally {
      quiet.restore();
    }
  });

  it('two logouts at once, in two tabs and twice in one tab: all answer, nothing stays stored or live', { retry: 0 }, async () => {
    const { browser, first } = await loggedIn();
    const second = await tab(browser);
    const held = holdRevokes(browser);
    const replies = await Promise.all([first.request('hana_logout'), second.request('hana_logout'), first.request('hana_logout')]);
    expect(replies.map((r) => r.result)).toEqual([null, null, null]);
    expect(await stored(browser)).toBeUndefined();
    expect(await statusOf(first)).toBe('logged_out');
    expect(await statusOf(second)).toBe('logged_out');
    browser.backend.overrides.delete('/v1/vault/revoke');
    held.release();
    await until(() => liveShares(browser).length === 0, 'the share revoked');
  });

  it('a sign-in pending in this tab is cancelled and cannot complete after the logout', async () => {
    const browser = new Browser();
    const t = await tab(browser);
    const pending = t.request('hana_login');
    const run = await popupHello(t);
    expect((await t.request('hana_logout')).result).toBeNull();
    expect((await pending).error?.code).toBe('login_cancelled');
    // The sign-in window finishing afterwards changes nothing.
    await deliverToken(t, g, run);
    await sleepReal(60);
    expect(browser.backend.count('/v1/login')).toBe(0);
    expect(await statusOf(t)).toBe('logged_out');
    expect(await stored(browser)).toBeUndefined();
  });
});

/** Holds every POST /v1/vault/unlock until `release()`. */
function holdUnlocks(browser: Browser): { release: () => void; calls: () => number } {
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  let n = 0;
  browser.backend.overrides.set('/v1/vault/unlock', async () => {
    n += 1;
    await released;
    return undefined;
  });
  return {
    release: () => {
      browser.backend.overrides.delete('/v1/vault/unlock');
      release();
    },
    calls: () => n,
  };
}

/** Locks that work until `fail` is set, then reject every request (a broken or missing Web Locks implementation). */
function breakableLocks(browser: Browser): { locks: Locks; fail: () => void } {
  let failing = false;
  return {
    locks: {
      request: (name, cb) => (failing ? Promise.reject(new Error('locks broken')) : browser.locks.request(name, cb)),
      requestIfAvailable: (name, cb) => (failing ? Promise.reject(new Error('locks broken')) : browser.locks.requestIfAvailable(name, cb)),
    },
    fail: () => {
      failing = true;
    },
  };
}

/**
 * A store whose deletes (and read-and-delete) fail once `fail` is set: the saved sign-in can't be removed. With
 * `onlyTake`, only the read-and-delete fails (a plain read and a plain delete work).
 */
function stuckStore(browser: Browser, o: { onlyTake?: boolean } = {}): { fail: () => void } {
  let failing = false;
  browser.openStore = async () => {
    const store = await openRecordStore(browser.idb);
    return {
      ...store,
      delete: (key) => (failing && !o.onlyTake && !key.startsWith('pin|') ? Promise.reject(new Error('delete refused')) : store.delete(key)),
      take: (key) => (failing ? Promise.reject(new Error('delete refused')) : store.take(key)),
      deleteIf: (key, match) => (failing && !o.onlyTake ? Promise.reject(new Error('delete refused')) : store.deleteIf(key, match)),
    };
  };
  return {
    fail: () => {
      failing = true;
    },
  };
}

describe('the record store: updates never bring back a deleted record (D949)', () => {
  it('update writes only over the same session, take reads and deletes in one step', async () => {
    const { browser } = await loggedIn();
    const store = await openRecordStore(browser.idb);
    const r = (await store.get(KEY)) as RecordV1;
    // Same session: written.
    expect(await store.update(KEY, { ...r, counter: r.counter + 5 })).toBe(true);
    expect(((await store.get(KEY)) as RecordV1).counter).toBe(r.counter + 5);
    // Another session's record (another share id): left alone.
    expect(await store.update(KEY, { ...r, shareId: new Uint8Array(16).fill(7), counter: 99 })).toBe(false);
    expect(((await store.get(KEY)) as RecordV1).counter).toBe(r.counter + 5);
    // take: the value it held, and nothing left.
    expect(((await store.take(KEY)) as RecordV1).counter).toBe(r.counter + 5);
    expect(await store.get(KEY)).toBeUndefined();
    expect(await store.take(KEY)).toBeUndefined();
    // After a delete an update writes nothing.
    expect(await store.update(KEY, r)).toBe(false);
    expect(await store.get(KEY)).toBeUndefined();
  });
});

describe("an unlock's deletes never remove a newer sign-in's record (D949)", () => {
  it('deleteIf deletes only what its check accepts, in one step', async () => {
    const { browser } = await loggedIn();
    const store = await openRecordStore(browser.idb);
    const r = (await store.get(KEY)) as RecordV1;
    expect(await store.deleteIf(KEY, (v) => sameStoredSession(v, { ...r, shareId: new Uint8Array(16).fill(7) }))).toBe(false);
    expect(await store.get(KEY)).toBeDefined();
    expect(await store.deleteIf(KEY, (v) => sameStoredSession(v, r))).toBe(true);
    expect(await store.get(KEY)).toBeUndefined();
    expect(await store.deleteIf(KEY, () => true)).toBe(false);
  });

  /** A store for the next tab that, right before each conditional delete, has another tab write `newer` (the race). */
  function racingStore(browser: Browser, newer: RecordV1): { raced: () => number } {
    let n = 0;
    browser.openStore = async () => {
      const store = await openRecordStore(browser.idb);
      return {
        ...store,
        deleteIf: async (key, match) => {
          n += 1;
          await store.put(key, newer);
          return store.deleteIf(key, match);
        },
      };
    };
    return { raced: () => n };
  }

  const cases: [string, (r: RecordV1) => unknown][] = [
    ['an unreadable record', () => ({ v: 1, junk: true })],
    ['a record for another contract', (r) => ({ ...r, signer: 'other-signer.testnet' })],
    ['a record whose key fails to open', (r) => ({ ...r, ct: Uint8Array.from(r.ct, (b, i) => (i === 0 ? b ^ 1 : b)) })],
    ['a record whose addresses or approval fail to check', (r) => ({ ...r, addresses: { ...r.addresses, stellar: 'G'.padEnd(56, 'A') } })],
  ];
  for (const [what, spoil] of cases) {
    it(`${what}: deleted only while it is still there, never a newer sign-in written meanwhile`, async () => {
      const browser = new Browser();
      // The newer sign-in's record (any valid record of another session).
      const a = await tab(browser);
      await login(a, g, { sub: '220000000000000000001' });
      await until(async () => (await stored(browser)) !== undefined, 'the first record');
      const newer = (await stored(browser)) as unknown as RecordV1;
      const b = await tab(browser);
      await login(b, g);
      await until(async () => {
        const r = await stored(browser);
        return r !== undefined && !bytesEqual(r.shareId as Uint8Array, newer.shareId);
      }, "B's record");
      const store = await openRecordStore(browser.idb);
      await store.put(KEY, spoil((await store.get(KEY)) as RecordV1) as RecordV1);
      const race = racingStore(browser, newer);
      expect((await (await tab(browser)).ready()).status).toBe('logged_out');
      expect(race.raced()).toBe(1);
      const kept = await stored(browser);
      expect(kept && bytesEqual(kept.shareId as Uint8Array, newer.shareId)).toBe(true);
    });
  }
});

describe('logout overtakes unlocks, and fails only when nothing ended the session (D949)', () => {
  it('a dormant session waking for a request when the logout comes: never adopted, the request ends 4900, no window, the share revoked', async () => {
    const { browser, first } = await loggedIn();
    browser.timers.advance(2 * HOUR);
    expect(liveShares(browser)).toHaveLength(1);
    const held = holdUnlocks(browser);
    const sign = first.request('stellar_signMessage', { message: 'after logout' });
    await until(() => held.calls() === 1, 'the wake unlock sent');
    expect((await first.request('hana_logout')).result).toBeNull();
    expect(await stored(browser)).toBeUndefined();
    held.release();
    expect((await sign).error?.code).toBe(4900);
    expect(prkOf(first)).toBeUndefined();
    expect(await statusOf(first)).toBe('logged_out');
    expect(first.launcher.label).toBeNull();
    expect(first.opened).toHaveLength(0);
    expect((await first.request('eth_accounts')).result).toEqual([]);
    await until(() => liveShares(browser).length === 0, 'the unlocked share revoked');
  });

  it("another tab's unlock on load holds the lock: the logout still replies with the record gone, and that tab ends logged out", async () => {
    const { browser, first } = await loggedIn();
    const held = holdUnlocks(browser);
    const b = openTab(browser, { googleJwk: g.jwk });
    tabs.push(b);
    b.hello();
    await until(() => held.calls() === 1, "the other tab's unlock sent");
    expect((await first.request('hana_logout')).result).toBeNull();
    expect(await stored(browser)).toBeUndefined();
    // A reload now finds nothing (its own unlock never starts: no record).
    expect((await (await tab(browser)).ready()).status).toBe('logged_out');
    held.release();
    expect((await b.ready()).status).toBe('logged_out');
    expect(await statusOf(b)).toBe('logged_out');
    expect(prkOf(b)).toBeUndefined();
    expect(await stored(browser)).toBeUndefined();
    await until(() => liveShares(browser).length === 0, 'the share revoked');
  });

  it('a tab that missed the broadcast, unlocking when the logout comes, writes nothing back and is not signed in', async () => {
    const { browser, first } = await loggedIn();
    const held = holdUnlocks(browser);
    const b = openTab(browser, { googleJwk: g.jwk, options: deaf(browser) });
    tabs.push(b);
    b.hello();
    await until(() => held.calls() === 1, "the other tab's unlock sent");
    // The logout's revoke is held back, so the API still answers the unlock: only the same-session write guard
    // (RecordStore.update) keeps the record from coming back.
    const revokes = holdRevokes(browser);
    expect((await first.request('hana_logout')).result).toBeNull();
    held.release();
    expect((await b.ready()).status).toBe('logged_out');
    // Its counter write found the record gone: nothing came back, and it wasn't adopted.
    expect(await stored(browser)).toBeUndefined();
    expect(prkOf(b)).toBeUndefined();
    expect((await (await tab(browser)).ready()).status).toBe('logged_out');
    browser.backend.overrides.delete('/v1/vault/revoke');
    revokes.release();
    await until(() => liveShares(browser).length === 0, 'the share revoked');
  });

  it('a sign-in running in another tab ends when this tab logs out', async () => {
    const { browser, first } = await loggedIn();
    const b = await tab(browser);
    const pending = b.request('hana_login');
    await popupHello(b);
    await first.request('hana_logout');
    expect((await pending).error?.code).toBe('login_cancelled');
    expect(await statusOf(b)).toBe('logged_out');
  });

  it('the revoke is already sent when the reply comes', async () => {
    const { browser, first } = await loggedIn();
    const held = holdRevokes(browser);
    await first.request('hana_logout');
    expect(held.calls()).toHaveLength(1);
    held.release();
  });

  it('with the Web Locks broken, the logout still deletes the record and replies', async () => {
    const browser = new Browser();
    const broken = breakableLocks(browser);
    const first = await tab(browser, { options: { locks: broken.locks } });
    await login(first, g);
    await until(async () => (await stored(browser)) !== undefined, 'the record');
    broken.fail();
    expect((await first.request('hana_logout')).result).toBeNull();
    expect(await stored(browser)).toBeUndefined();
    await until(() => liveShares(browser).length === 0, 'the share revoked');
  });

  it('a record the browser will not delete: the reply waits for the revoke, which makes the record useless', async () => {
    const browser = new Browser();
    const stuck = stuckStore(browser);
    const { first } = await loggedIn(browser);
    stuck.fail();
    expect((await first.request('hana_logout')).result).toBeNull();
    // Revoked before the reply.
    expect(liveShares(browser)).toHaveLength(0);
    expect(await stored(browser)).toBeDefined();
    // The next load's unlock is refused (410) and drops it.
    expect((await (await tab(browser)).ready()).status).toBe('logged_out');
  });

  it("the one-step read-and-delete fails, the plain delete works: another session's record is still read, and its share revoked", async () => {
    const browser = new Browser();
    const stuck = stuckStore(browser, { onlyTake: true });
    // A missed B's sign-in: B's record replaced A's (A's share revoked by B), and A still thinks it is signed in.
    const a = await tab(browser, { options: deaf(browser) });
    await login(a, g);
    const b = await tab(browser);
    await login(b, g, { sub: '220000000000000000001' });
    await until(async () => (await stored(browser))?.path === `${SCOPE}#google#220000000000000000001#0`, "B's record");
    const bShare = shareIdOf(b)!;
    stuck.fail();
    expect((await a.request('hana_logout')).result).toBeNull();
    expect(await stored(browser)).toBeUndefined();
    await until(() => browser.backend.shares.get(toHex(bShare))!.revoked, "B's share revoked");
    expect(liveShares(browser)).toHaveLength(0);
  });

  it('a record the browser will not delete and an API that fails: the logout fails, plainly, and logs nothing', async () => {
    const browser = new Browser();
    const stuck = stuckStore(browser);
    const { first } = await loggedIn(browser);
    const quiet = spyConsole();
    try {
      stuck.fail();
      browser.backend.overrides.set('/v1/vault/revoke', () => apiError(503, 'config_unavailable'));
      const r = await first.request('hana_logout');
      expect(r.error).toMatchObject({ code: 'storage_unavailable', data: { reason: 'logout_incomplete' } });
      // This tab is still signed out.
      expect(await statusOf(first)).toBe('logged_out');
      expect(quiet.said()).toEqual([]);
    } finally {
      quiet.restore();
    }
  });

  it('a tab that missed both a logout and the sign-in after it, with the logout revoke lost, ends signed out when it comes back; its old share is revoked, the new session untouched', async () => {
    const browser = new Browser();
    const c = await tab(browser);
    await login(c, g);
    await until(async () => (await stored(browser)) !== undefined, 'the record');
    const a = await tab(browser, { options: deaf(browser) });
    expect(await statusOf(a)).toBe('logged_in');
    const oldShare = shareIdOf(a)!;
    // C's logout revoke is lost.
    browser.backend.overrides.set('/v1/vault/revoke', () => {
      throw new TypeError('Failed to fetch');
    });
    await c.request('hana_logout');
    await sleepReal(20);
    browser.backend.overrides.delete('/v1/vault/revoke');
    expect(browser.backend.shares.get(toHex(oldShare))!.revoked).toBe(false);
    // C signs in again: a new record, nothing replaced, so no `revoked` broadcast.
    await login(c, g, { sub: '220000000000000000001' });
    await until(async () => (await stored(browser))?.path === `${SCOPE}#google#220000000000000000001#0`, "C's new record");
    const newShare = shareIdOf(c)!;
    // A comes back.
    a.setVisibility('hidden');
    a.setVisibility('visible');
    await until(async () => (await statusOf(a)) === 'logged_out', 'A to end');
    expect(disconnectedWith(a)).toEqual(['signed_out']);
    expect((await a.request('stellar_signMessage', { message: 'stale' })).error?.code).toBe(4100);
    expect(a.launcher.label).toBeNull();
    await until(() => browser.backend.shares.get(toHex(oldShare))!.revoked, 'the old share revoked');
    expect(browser.backend.shares.get(toHex(newShare))!.revoked).toBe(false);
    expect(await statusOf(c)).toBe('logged_in');
    expect(c.events.some((e) => e.event === 'disconnect')).toBe(false);
    expect((await stored(browser))?.path).toBe(`${SCOPE}#google#220000000000000000001#0`);
  });

  it('the same for a dormant tab: a key request ends it signed out without waking it, and its old share is revoked', async () => {
    const browser = new Browser();
    const c = await tab(browser);
    await login(c, g);
    await until(async () => (await stored(browser)) !== undefined, 'the record');
    const a = await tab(browser, { options: deaf(browser) });
    const oldShare = shareIdOf(a)!;
    browser.backend.overrides.set('/v1/vault/revoke', () => {
      throw new TypeError('Failed to fetch');
    });
    await c.request('hana_logout');
    await sleepReal(20);
    browser.backend.overrides.delete('/v1/vault/revoke');
    await login(c, g, { sub: '220000000000000000001' });
    await until(async () => (await stored(browser))?.path === `${SCOPE}#google#220000000000000000001#0`, "C's new record");
    // A goes dormant (its in-memory idle limit), then is asked to sign.
    browser.timers.advance(2 * HOUR);
    const unlocks = browser.backend.count('/v1/vault/unlock');
    const r = await a.request('stellar_signMessage', { message: 'stale' });
    expect(r.error).toMatchObject({ code: 4900, data: { reason: 'signed_out' } });
    expect(browser.backend.count('/v1/vault/unlock')).toBe(unlocks);
    expect(await statusOf(a)).toBe('logged_out');
    await until(() => browser.backend.shares.get(toHex(oldShare))!.revoked, 'the old share revoked');
    expect(await statusOf(c)).toBe('logged_in');
  });

  it('a tab that missed the broadcast ends before signing, and when it is shown again or restored', async () => {
    const browser = new Browser();
    const a = await tab(browser);
    await login(a, g);
    await until(async () => (await stored(browser)) !== undefined, 'the record');
    const b = await tab(browser, { options: deaf(browser) });
    const c = await tab(browser, { options: deaf(browser) });
    const d = await tab(browser, { options: deaf(browser) });
    const e = await tab(browser, { options: deaf(browser) });
    expect(await statusOf(b)).toBe('logged_in');
    await a.request('hana_logout');
    // e: no identity token on it either; it answers as logged out.
    expect((await e.request('hana_identityToken')).result).toMatchObject({ identityToken: null });
    expect(await statusOf(e)).toBe('logged_out');
    // b: a sign request is refused before any window, with no key used.
    const r = await b.request('stellar_signMessage', { message: 'stale' });
    expect(r.error?.code).toBe(4900);
    expect(b.launcher.label).toBeNull();
    expect(await statusOf(b)).toBe('logged_out');
    expect(prkOf(b)).toBeUndefined();
    // c: shown again; d: restored from the back/forward cache.
    c.setVisibility('hidden');
    c.setVisibility('visible');
    d.pageRestore();
    await until(async () => (await statusOf(c)) === 'logged_out' && (await statusOf(d)) === 'logged_out', 'c and d to end');
    expect(await c.waitEvent('disconnect')).toEqual({ code: 4900 });
  });
});

/** The vault origin's localStorage, shared by the browser's tabs. `refuse()`: every call throws from then on. */
class Marks {
  readonly map = new Map<string, string>();
  refusing = false;
  private check(): void {
    if (this.refusing) throw new Error('localStorage refused');
  }
  getItem(k: string): string | null {
    this.check();
    return this.map.get(k) ?? null;
  }
  setItem(k: string, v: string): void {
    this.check();
    this.map.set(k, v);
  }
  removeItem(k: string): void {
    this.check();
    this.map.delete(k);
  }
}
const MARK = SIGNED_OUT_KEY_PREFIX + KEY;

/**
 * The browser's storage is busy: from `stall()` a read-and-delete (`take`) is asked for and never runs, as a delete
 * queued behind another transaction when its page goes away.
 */
function busyStore(browser: Browser): { stall: () => void; asked: () => number } {
  let stalled = false;
  let asked = 0;
  const open = browser.openStore;
  browser.openStore = async () => {
    const store = await open();
    return {
      ...store,
      take: (key) => {
        if (!stalled) return store.take(key);
        asked += 1;
        return new Promise<unknown>(() => undefined);
      },
    };
  };
  return {
    stall: () => {
      stalled = true;
    },
    asked: () => asked,
  };
}

/** `t` is asked to sign out and its page goes away before the browser ran the delete: no reply is ever read. */
async function signOutThenGone(t: Tab, busy: { stall: () => void; asked: () => number }): Promise<void> {
  busy.stall();
  t.port.postMessage({ v: 1, id: 'gone-1', method: 'hana_logout' });
  await until(() => busy.asked() === 1, 'the delete asked for');
  t.close();
}

describe('a sign-out the page did not live to finish is finished by the next load (D1019)', () => {
  it("the page goes away while the stored session's delete waits on storage: the next load is signed out, the record deleted, the share revoked, the other tabs told", { retry: 0 }, async () => {
    const browser = new Browser();
    const marks = new Marks();
    const busy = busyStore(browser);
    const { first } = await loggedInAt(browser, { options: { keptStore: marks } });
    // Another tab of the app, signed in from the record: the unfinished sign-out never told it.
    const other = await tab(browser, { options: { keptStore: marks } });
    expect(await statusOf(other)).toBe('logged_in');
    expect(marks.map.has(MARK)).toBe(false);
    await signOutThenGone(first, busy);
    // What the page left behind: the saved sign-in, its share live, and the mark.
    expect(await stored(browser)).toBeDefined();
    expect(liveShares(browser)).toHaveLength(1);
    expect(marks.map.get(MARK)).toBe('1');
    const unlocksBefore = browser.backend.calls.filter((c) => c.path === '/v1/vault/unlock').length;

    browser.openStore = () => openRecordStore(browser.idb);
    const next = await tab(browser, { options: { keptStore: marks } });
    expect((await next.ready()).status).toBe('logged_out');
    expect(await statusOf(next)).toBe('logged_out');
    expect(prkOf(next)).toBeUndefined();
    expect(await stored(browser)).toBeUndefined();
    await until(() => liveShares(browser).length === 0, 'the share revoked');
    // Nothing was unlocked on the way, and the mark is gone with the record.
    expect(browser.backend.calls.filter((c) => c.path === '/v1/vault/unlock')).toHaveLength(unlocksBefore);
    expect(marks.map.has(MARK)).toBe(false);
    await until(async () => (await statusOf(other)) === 'logged_out', 'the other tab told');
    expect(prkOf(other)).toBeUndefined();
    // And the load after that is an ordinary signed-out load.
    expect((await (await tab(browser, { options: { keptStore: marks } })).ready()).status).toBe('logged_out');
  });

  it('a sign-out that finished leaves no mark, and the mark says nothing', async () => {
    const browser = new Browser();
    const marks = new Marks();
    const seen: string[] = [];
    const set = marks.setItem.bind(marks);
    marks.setItem = (k, v) => {
      seen.push(`${k}=${v}`);
      set(k, v);
    };
    const { first } = await loggedInAt(browser, { options: { keptStore: marks } });
    expect((await first.request('hana_logout')).result).toBeNull();
    // Set during the sign-out (before the delete), gone by the reply: only the fixed key and "1".
    // (Twice: when the request arrived, and at the logout itself.)
    expect(seen.filter((x) => x.startsWith(SIGNED_OUT_KEY_PREFIX))).toEqual([`${MARK}=1`, `${MARK}=1`]);
    expect(marks.map.has(MARK)).toBe(false);
    expect(await stored(browser)).toBeUndefined();
  });

  it('a newer sign-in stored after the unfinished sign-out takes the mark away: the next load keeps it', async () => {
    const browser = new Browser();
    const marks = new Marks();
    const busy = busyStore(browser);
    const { first } = await loggedInAt(browser, { options: { keptStore: marks } });
    // A tab of the app that is open and signed out (it missed the first tab's sign-in).
    const open = await tab(browser, { options: { ...deaf(browser), keptStore: marks } });
    await signOutThenGone(first, busy);
    expect(marks.map.get(MARK)).toBe('1');
    browser.openStore = () => openRecordStore(browser.idb);
    const { reply } = await login(open, g, { sub: '220000000000000000002' });
    const addresses = (reply.result as { addresses: { evm: string } }).addresses;
    expect(marks.map.has(MARK)).toBe(false);
    const next = await tab(browser, { options: { keptStore: marks } });
    expect(await next.ready()).toMatchObject({ status: 'logged_in', addresses });
  });

  it('a record the browser will not delete and an API that fails, at the next load: nothing is unlocked while the mark stands; once the API answers, the load after finishes it', async () => {
    const browser = new Browser();
    const marks = new Marks();
    const busy = busyStore(browser);
    const { first } = await loggedInAt(browser, { options: { keptStore: marks } });
    await signOutThenGone(first, busy);
    const stuck = stuckStore(browser);
    stuck.fail();
    browser.backend.overrides.set('/v1/vault/revoke', () => apiError(503, 'config_unavailable'));
    const unlocksBefore = browser.backend.calls.filter((c) => c.path === '/v1/vault/unlock').length;
    const quiet = spyConsole();
    try {
      const next = await tab(browser, { options: { keptStore: marks } });
      expect((await next.ready()).status).toBe('logged_out');
      expect(await stored(browser)).toBeDefined();
      expect(marks.map.get(MARK)).toBe('1');
      expect(browser.backend.calls.filter((c) => c.path === '/v1/vault/unlock')).toHaveLength(unlocksBefore);
      expect(quiet.said()).toEqual([]);
    } finally {
      quiet.restore();
    }
    // The API is back (the browser still refuses the delete): the share is revoked, which makes the record useless.
    browser.backend.overrides.delete('/v1/vault/revoke');
    const later = await tab(browser, { options: { keptStore: marks } });
    expect((await later.ready()).status).toBe('logged_out');
    expect(liveShares(browser)).toHaveLength(0);
  });

  it('a sign-out asked for while the vault is still starting (its unlock waits on the API), then the page goes away: the next load is signed out, the record deleted, the share revoked', { retry: 0 }, async () => {
    const browser = new Browser();
    const marks = new Marks();
    await loggedInAt(browser, { options: { keptStore: marks } });
    const held = holdUnlocks(browser);
    const b = openTab(browser, { googleJwk: g.jwk, options: { keptStore: marks } });
    tabs.push(b);
    b.hello();
    await until(() => held.calls() === 1, 'the start-up unlock sent');
    b.port.postMessage({ v: 1, id: 'early-1', method: 'hana_logout' });
    await until(() => marks.map.has(MARK), 'the mark');
    // Marked in the task the request arrived in, with the start still waiting; then the page goes.
    expect(marks.map.get(MARK)).toBe('1');
    expect(await stored(browser)).toBeDefined();
    b.close();
    held.release();
    const next = await tab(browser, { options: { keptStore: marks } });
    expect((await next.ready()).status).toBe('logged_out');
    expect(prkOf(next)).toBeUndefined();
    expect(await stored(browser)).toBeUndefined();
    await until(() => liveShares(browser).length === 0, 'the share revoked');
    // The mark goes once the finished sign-out is recorded, a step after the revoke (it raced the check on GitHub CI).
    await until(() => !marks.map.has(MARK), 'the mark cleared');
  });

  it('a sign-out asked for while the vault is still starting, and the page stays: the unlock in flight finishes, then the logout ends it; nothing stays stored, live or marked', { retry: 0 }, async () => {
    const browser = new Browser();
    const marks = new Marks();
    await loggedInAt(browser, { options: { keptStore: marks } });
    const held = holdUnlocks(browser);
    const b = openTab(browser, { googleJwk: g.jwk, options: { keptStore: marks } });
    tabs.push(b);
    b.hello();
    await until(() => held.calls() === 1, 'the start-up unlock sent');
    const reply = b.request('hana_logout');
    await until(() => marks.map.has(MARK), 'the mark');
    held.release();
    expect((await reply).result).toBeNull();
    expect(await statusOf(b)).toBe('logged_out');
    expect(prkOf(b)).toBeUndefined();
    expect(await stored(browser)).toBeUndefined();
    await until(() => liveShares(browser).length === 0, 'the share revoked');
    expect(marks.map.has(MARK)).toBe(false);
    expect((await (await tab(browser, { options: { keptStore: marks } })).ready()).status).toBe('logged_out');
  });

  it('a sign-out asked for while a vault with nothing stored is starting leaves no mark, and a later sign-in is kept', async () => {
    const browser = new Browser();
    const marks = new Marks();
    const t = openTab(browser, { googleJwk: g.jwk, options: { keptStore: marks } });
    tabs.push(t);
    t.hello();
    expect((await t.request('hana_logout')).result).toBeNull();
    expect(marks.map.has(MARK)).toBe(false);
    const { reply } = await login(t, g);
    const addresses = (reply.result as { addresses: { evm: string } }).addresses;
    expect(await (await tab(browser, { options: { keptStore: marks } })).ready()).toMatchObject({ status: 'logged_in', addresses });
  });

  it('a browser that refuses localStorage: sign-out and the next load work as before', async () => {
    const browser = new Browser();
    const marks = new Marks();
    marks.refusing = true;
    const { first } = await loggedInAt(browser, { options: { keptStore: marks } });
    expect((await (await tab(browser, { options: { keptStore: marks } })).ready()).status).toBe('logged_in');
    expect((await first.request('hana_logout')).result).toBeNull();
    expect(await stored(browser)).toBeUndefined();
    expect((await (await tab(browser, { options: { keptStore: marks } })).ready()).status).toBe('logged_out');
  });

  it("'none' mode stores nothing, so it marks nothing", async () => {
    const browser = new Browser();
    const marks = new Marks();
    const config = makeConfig({ settings: { persistence: 'none' } });
    const t = await tab(browser, { config, options: { keptStore: marks } });
    await login(t, g);
    expect((await t.request('hana_logout')).result).toBeNull();
    expect([...marks.map.keys()].filter((k) => k.startsWith(SIGNED_OUT_KEY_PREFIX))).toEqual([]);
  });
});

describe('expiry', () => {
  it('past expiresAtMs with the expiry timer not yet run (a throttled tab or a sleeping device): refused and PRK zeroed', async () => {
    const { browser, first } = await loggedIn();
    const prk = prkOf(first)!;
    // The clock passes the session end; no timer runs.
    browser.timers.now += 12 * HOUR;
    expect((await first.request('stellar_signMessage', { message: 'late' })).error?.code).toBe(4100);
    expect(prk.every((b) => b === 0)).toBe(true);
    expect(first.launcher.label).toBeNull();
    expect(await first.waitEvent('sessionExpired')).toBeNull();
    expect(await statusOf(first)).toBe('logged_out');
    expect((await first.request('hana_export', { chain: 'evm' })).error?.code).toBe(4100);
    expect((await first.request('eth_accounts')).result).toEqual([]);
    await until(async () => (await stored(browser)) === undefined, 'the record deleted');
  });

  it('a request approved after expiresAtMs is not signed (4900)', async () => {
    const { browser, first } = await loggedIn();
    const prk = prkOf(first)!;
    browser.timers.now += 12 * HOUR - 60_000;
    const reply = first.request('stellar_signMessage', { message: 'almost' });
    await until(() => first.launcher.label === 'Review in Journear Passport', 'the launcher');
    const popup = openApproval(first);
    const m = await popup.next('hana:approve-request');
    browser.timers.now += 2 * 60_000;
    answer(first, popup, m, true);
    // An expiry is no sign-out (D695): no reason.
    expect((await reply).error).toEqual({ code: 4900, message: 'The vault is disconnected' });
    expect(prk.every((b) => b === 0)).toBe(true);
  });

  it('zeroes PRK at expiresAtMs, deletes the record and emits sessionExpired', async () => {
    const { browser, first } = await loggedIn();
    const prk = prkOf(first)!;
    browser.timers.advance(12 * HOUR);
    expect(await first.waitEvent('sessionExpired')).toBeNull();
    expect(prk.every((b) => b === 0)).toBe(true);
    // The delete runs under the lock, after the event: wait for it, not for a guessed time.
    await until(async () => (await stored(browser)) === undefined, 'the record deleted');
    expect(await stored(browser)).toBeUndefined();
  });
});

describe('in-memory idle limit (Q28)', () => {
  const IDLE = 2 * HOUR;
  /**
   * The API's clock moves with the test's (each GET /v1/app re-anchors the vault's clock on it). The app's idle limit
   * is its session's 12 h unless a test sets another: the key leaves memory after MEMORY_IDLE_MAX_MS (2 h, D967) and
   * the server share is still there to unlock it. (With an idle limit of 2 h or less the share's idle limit passes
   * with the key's, as the API judges it, and the next use is a new sign-in: the late-timer test below.)
   */
  async function loggedIn(browser = new Browser(), o: Parameters<typeof readyTab>[1] = {}): ReturnType<typeof loggedInAt> {
    browser.backend.serverNow = () => browser.timers.now;
    return loggedInAt(browser, { config: makeConfig({ settings: { idleTtlMs: 12 * HOUR } }), ...o });
  }
  const unlocks = (b: Browser) => b.backend.count('/v1/vault/unlock');

  async function signMessage(t: Tab, message: string): Promise<string> {
    const reply = t.request('stellar_signMessage', { message });
    await until(() => t.launcher.label === 'Review in Journear Passport', 'the launcher');
    const popup = openApproval(t);
    answer(t, popup, await popup.next('hana:approve-request'), true);
    const r = await reply;
    popup.closed = true;
    return (r.result as { signerAddress: string }).signerAddress;
  }

  it("zeroes PRK after the in-memory idle limit (2 h) with no request; the session stays (dormant) and the next request unlocks it again", async () => {
    const { browser, first, addresses } = await loggedIn();
    const prk = prkOf(first)!;
    browser.timers.advance(IDLE);
    expect(prk.every((b) => b === 0)).toBe(true);
    expect(prkOf(first)).toBeUndefined();
    // No event: for the page the wallet is still there, and the record is kept.
    await sleepReal(20);
    expect(first.events.filter((e) => e.event === 'sessionExpired' || e.event === 'disconnect')).toHaveLength(0);
    expect(await stored(browser)).toBeDefined();
    // Status and addresses answer without the key (and without an unlock).
    const before = unlocks(browser);
    expect((await first.request('hana_status')).result).toMatchObject({ status: 'logged_in', addresses });
    expect((await first.request('eth_accounts')).result).toEqual([addresses.evm]);
    expect(unlocks(browser)).toBe(before);
    // A request that needs the key unlocks the record first (one API call, as a reload).
    expect(await signMessage(first, 'after a break')).toBe(addresses.stellar);
    expect(unlocks(browser)).toBe(before + 1);
    expect(prkOf(first)!.some((b) => b !== 0)).toBe(true);
  });

  it('a request that uses the key (a signature) restarts the idle limit', async () => {
    const { browser, first, addresses } = await loggedIn();
    browser.timers.advance(IDLE - 60_000);
    expect(await signMessage(first, 'still here')).toBe(addresses.stellar);
    browser.timers.advance(IDLE - 60_000);
    expect(prkOf(first)?.some((b) => b !== 0)).toBe(true);
    browser.timers.advance(60_000);
    expect(prkOf(first)).toBeUndefined();
  });

  it('reads (status, addresses, auto-approve status) never keep PRK in memory, and answer while dormant without an unlock', async () => {
    const { browser, first, addresses } = await loggedIn();
    const reads = async () => {
      expect((await first.request('hana_status')).result).toMatchObject({ status: 'logged_in', addresses });
      expect((await first.request('eth_accounts')).result).toEqual([addresses.evm]);
      expect((await first.request('stellar_getAddress')).result).toEqual({ address: addresses.stellar });
      expect((await first.request('hana_autoApproveStatus')).result).toBeNull();
    };
    browser.timers.advance(IDLE - 60_000);
    await reads();
    // Polled just before the limit, yet the limit still counts from the login.
    browser.timers.advance(60_000);
    expect(prkOf(first)).toBeUndefined();
    const before = unlocks(browser);
    for (let i = 0; i < 3; i++) {
      await reads();
      browser.timers.advance(10 * 60_000);
    }
    expect(unlocks(browser)).toBe(before);
    expect(prkOf(first)).toBeUndefined();
  });

  it('key requests refused without the key never restart the idle limit, nor unlock a dormant session (VAUL-1, D112)', async () => {
    const { browser, first, addresses } = await loggedIn();
    const OTHER_EVM = '0x000000000000000000000000000000000000dEaD';
    const refusals = async () => {
      // Another address, a malformed request, revoke-other-devices long after the login, a second export.
      expect((await first.request('personal_sign', ['0x6869', OTHER_EVM])).error?.code).toBe(4100);
      expect((await first.request('stellar_signMessage', { message: 'x', address: OTHER_STELLAR })).error?.code).toBe(4100);
      expect((await first.request('stellar_signTransaction', { xdr: 'AAAA', networkPassphrase: PASSPHRASE })).error?.data).toMatchObject({ reason: 'invalid_request' });
      expect((await first.request('hana_revokeOtherDevices')).error?.data).toMatchObject({ reason: 'share_not_fresh' });
    };
    // An export left waiting (it counts, at the login's time) makes a second one busy, which doesn't count.
    const exporting = first.request('hana_export', { chain: 'evm' });
    await until(() => first.launcher.label === 'Export key in Journear Passport', 'the export launcher');
    browser.timers.advance(4 * 60_000);
    expect((await first.request('hana_export', { chain: 'stellar' })).error?.code).toBe('busy');
    browser.timers.advance(IDLE - 4 * 60_000 - 60_000);
    expect((await exporting).error?.code).toBe(4001);
    await refusals();
    expect(prkOf(first)?.some((b) => b !== 0)).toBe(true);
    // The limit still counts from the login.
    browser.timers.advance(60_000);
    expect(prkOf(first)).toBeUndefined();
    // Dormant: the same refusals answer without an unlock.
    const before = unlocks(browser);
    await refusals();
    expect(unlocks(browser)).toBe(before);
    expect(prkOf(first)).toBeUndefined();
    // A request that passes the cheap checks still unlocks, as before.
    expect(await signMessage(first, 'mine')).toBe(addresses.stellar);
    expect(unlocks(browser)).toBe(before + 1);
  });

  it('a late timer (a throttled tab) still zeroes PRK on the next use, which unlocks the record again', async () => {
    const { browser, first } = await loggedIn();
    const prk = prkOf(first)!;
    // The clock passes the in-memory limit without any timer running.
    browser.timers.now += IDLE;
    const before = unlocks(browser);
    const reply = first.request('stellar_signMessage', { message: 'late' });
    await until(() => first.launcher.label === 'Review in Journear Passport', 'the launcher');
    expect(prk.every((b) => b === 0)).toBe(true);
    expect(unlocks(browser)).toBe(before + 1);
    const popup = openApproval(first);
    answer(first, popup, await popup.next('hana:approve-request'), true);
    expect((await reply).error).toBeUndefined();
  });

  it('follows the app’s idle setting when it is under 2 h; the server share’s idle limit passes with it, so the next use is asked of the API once, refused, and ends the session', async () => {
    const { browser, first } = await loggedIn(new Browser(), { config: makeConfig({ settings: { idleTtlMs: 15 * 60_000 } }) });
    const prk = prkOf(first)!;
    browser.timers.now += 15 * 60_000 - 1;
    expect(await statusOf(first)).toBe('logged_in');
    expect(prk.some((b) => b !== 0)).toBe(true);
    // The clock passes the idle limit without any timer running.
    browser.timers.now += 1;
    const before = unlocks(browser);
    expect((await first.request('stellar_signMessage', { message: 'late' })).error?.code).toBe(4100);
    expect(prk.every((b) => b === 0)).toBe(true);
    // One unlock, which the API refuses as it does past `idle_until` (410 share_expired): no key came back.
    expect(unlocks(browser)).toBe(before + 1);
    expect(await first.waitEvent('sessionExpired')).toBeNull();
    expect(await statusOf(first)).toBe('logged_out');
    await until(async () => (await stored(browser)) === undefined, 'the record deleted');
  });

  it('a dormant session whose server share is gone ends at the next request that needs the key', async () => {
    const { browser, first } = await loggedIn();
    browser.timers.advance(IDLE);
    for (const share of browser.backend.shares.values()) share.revoked = true;
    expect((await first.request('stellar_signMessage', { message: 'x' })).error?.code).toBe(4100);
    expect(await first.waitEvent('sessionExpired')).toBeNull();
    expect(first.events.filter((e) => e.event === 'accountsChanged').at(-1)!.data).toEqual({ addresses: null });
    expect(await statusOf(first)).toBe('logged_out');
    await until(async () => (await stored(browser)) === undefined, 'the record deleted');
  });

  it('a dormant session ends at expiresAtMs (record deleted, sessionExpired), and on a logout or revocation', async () => {
    const { browser, first } = await loggedIn();
    browser.timers.advance(IDLE);
    browser.timers.advance(12 * HOUR - IDLE);
    expect(await first.waitEvent('sessionExpired')).toBeNull();
    expect(await statusOf(first)).toBe('logged_out');
    await until(async () => (await stored(browser)) === undefined, 'the record deleted');

    // Logout while dormant revokes the share and wipes the record.
    const second = await loggedIn();
    second.browser.timers.advance(IDLE);
    expect(liveShares(second.browser)).toHaveLength(1);
    await second.first.request('hana_logout');
    await until(() => liveShares(second.browser).length === 0, 'the share revoked');
    expect(await stored(second.browser)).toBeUndefined();
    expect(await statusOf(second.first)).toBe('logged_out');
  });

  it('"none" mode: the idle limit ends the session (nothing to unlock)', async () => {
    const { browser, first } = await loggedIn(new Browser(), { config: makeConfig({ settings: { persistence: 'none' } }) });
    const prk = prkOf(first)!;
    browser.timers.advance(IDLE);
    expect(prk.every((b) => b === 0)).toBe(true);
    expect(await first.waitEvent('sessionExpired')).toBeNull();
    expect(await statusOf(first)).toBe('logged_out');
    expect((await first.request('stellar_signMessage', { message: 'x' })).error?.code).toBe(4100);
  });
});

describe('D967: the default limits, 23 h 50 min after the sign-in at most and as long without use; the key leaves an unused tab’s memory after 2 h', () => {
  /** What a new app gets (console-core DEFAULT_SESSION_TTL_MS and DEFAULT_IDLE_TTL_MS; the API serves them inlined). */
  const DAY = 23 * HOUR + 50 * 60_000;
  const MEM = MEMORY_IDLE_MAX_MS;
  /** The page's config as the API serves it at `nowMs` (the vault sets its clock by the time inlined in it). */
  const day = (nowMs = START_MS, settings: NonNullable<Parameters<typeof makeConfig>[0]>['settings'] = {}) =>
    makeConfig({ serverTimeMs: nowMs, settings: { sessionTtlMs: DAY, idleTtlMs: DAY, ...settings } });
  /** The API's clock is the test's, also when a test sets it without running timers (a device that slept). */
  async function loggedIn(browser = new Browser(), config = day(), o: Parameters<typeof readyTab>[1] = {}): ReturnType<typeof loggedInAt> {
    browser.backend.serverNow = () => browser.timers.now;
    return loggedInAt(browser, { config, ...o });
  }
  const unlocks = (b: Browser) => b.backend.count('/v1/vault/unlock');
  const dormantOf = (t: Tab) => (t.vault as unknown as { dormant: unknown }).dormant;
  const ends = (t: Tab) => t.events.filter((e) => e.event === 'sessionExpired' || e.event === 'disconnect' || e.event === 'disconnectReason' || e.event === 'accountsChanged');
  const shareOf = (b: Browser) => [...b.backend.shares.values()].at(-1)!;
  async function signMessage(t: Tab, message: string): Promise<string> {
    const reply = t.request('stellar_signMessage', { message });
    await until(() => t.launcher.label === 'Review in Journear Passport', 'the launcher');
    const popup = openApproval(t);
    answer(t, popup, await popup.next('hana:approve-request'), true);
    const r = await reply;
    popup.closed = true;
    return (r.result as { signerAddress: string }).signerAddress;
  }

  it('the sign-in asks for a session of 23 h 50 min and says so; the record ends then, and the API’s share has its idle limit at its end', async () => {
    const browser = new Browser();
    const first = await tab(browser, { config: day() });
    const { reply } = await login(first, g);
    expect((reply.result as { expiresAtMs: number }).expiresAtMs).toBe(START_MS + DAY);
    // Under the contract's 24 h, by the 10 min of margin.
    expect(START_MS + DAY).toBe(START_MS + 24 * HOUR - 10 * 60_000);
    await persisted(first);
    expect((await stored(browser))!.expiresAtMs).toBe(START_MS + DAY);
    expect(shareOf(browser)).toMatchObject({ absExpiresAtMs: START_MS + DAY, idleUntilMs: START_MS + DAY });
  });

  it('the one constant is 2 hours; a tab unused for 2 h drops the key (every byte zero) at that millisecond and not one before, and the page still sees the user signed in: no event, the same addresses and end, no API call', async () => {
    expect(MEM).toBe(2 * HOUR);
    const { browser, first, addresses } = await loggedIn();
    const prk = prkOf(first)!;
    const seen = ends(first).length;
    browser.timers.advance(MEM - 1);
    expect(prk.some((b) => b !== 0)).toBe(true);
    expect(dormantOf(first)).toBeNull();
    browser.timers.advance(1);
    expect(prk.every((b) => b === 0)).toBe(true);
    expect(prkOf(first)).toBeUndefined();
    expect(dormantOf(first)).not.toBeNull();
    await sleepReal(20);
    // Nothing told the page: no sessionExpired, disconnect or accountsChanged.
    expect(ends(first)).toHaveLength(seen);
    const calls = browser.backend.calls.length;
    expect((await first.request('hana_status')).result).toMatchObject({ status: 'logged_in', addresses, expiresAtMs: START_MS + DAY, persistence: 'session' });
    expect((await first.request('eth_accounts')).result).toEqual([addresses.evm]);
    expect((await first.request('stellar_getAddress')).result).toEqual({ address: addresses.stellar });
    expect(browser.backend.calls.length).toBe(calls);
    expect(await stored(browser)).toBeDefined();
    // The server share is untouched and alive for the rest of the day.
    expect(shareOf(browser)).toMatchObject({ revoked: false, idleUntilMs: START_MS + DAY });
  });

  it('the same with its timer not yet run (a throttled tab): the first request that uses the key after 2 h finds the key zeroed and unlocks first', async () => {
    const { browser, first, addresses } = await loggedIn();
    const prk = prkOf(first)!;
    browser.timers.now += MEM;
    const before = unlocks(browser);
    expect(await signMessage(first, 'late timer')).toBe(addresses.stellar);
    expect(prk.every((b) => b === 0)).toBe(true);
    expect(unlocks(browser)).toBe(before + 1);
  });

  it('a signature at 3 h and at 23 h first makes one quiet unlock from the server share (no sign-in, no Google, no window but the approval), then the normal approval; each use restarts the 2 h, and the end never moves', async () => {
    const { browser, first, addresses } = await loggedIn();
    const logins = browser.backend.count('/v1/login');
    const derives = browser.backend.count('/v1/derive');
    const seen = ends(first).length;
    browser.timers.advance(3 * HOUR);
    expect(prkOf(first)).toBeUndefined();
    const windows = first.opened.length;
    expect(await signMessage(first, 'after three hours')).toBe(addresses.stellar);
    await touchLanded(first);
    expect(unlocks(browser)).toBe(1);
    // The only window is the approval the user answered.
    expect(first.opened.length).toBe(windows + 1);
    const prk = prkOf(first)!;
    expect(prk.some((b) => b !== 0)).toBe(true);
    // The counter the API holds is the record's.
    expect((await stored(browser))!.counter).toBe(shareOf(browser).counter);
    // That use restarts the 2 h: the key is there just before 5 h and gone at 5 h.
    browser.timers.advance(MEM - 1);
    expect(prk.some((b) => b !== 0)).toBe(true);
    browser.timers.advance(1);
    expect(prk.every((b) => b === 0)).toBe(true);
    // At 23 h, the same again.
    browser.timers.advance(23 * HOUR - 5 * HOUR);
    expect(await signMessage(first, 'after twenty-three hours')).toBe(addresses.stellar);
    expect(unlocks(browser)).toBe(2);
    expect(browser.backend.count('/v1/login')).toBe(logins);
    expect(browser.backend.count('/v1/derive')).toBe(derives);
    expect(((await first.request('hana_status')).result as { expiresAtMs: number }).expiresAtMs).toBe(START_MS + DAY);
    expect(shareOf(browser)).toMatchObject({ absExpiresAtMs: START_MS + DAY, idleUntilMs: START_MS + DAY });
    expect(ends(first)).toHaveLength(seen);
  });

  it('at 23 h 50 min it is over, key in memory or not: a dormant tab is told (sessionExpired), its record is deleted, and a request is refused without asking the API', async () => {
    const { browser, first } = await loggedIn();
    // A minute before the end. Not the last millisecond here: the dormant session's end timer is armed during this
    // advance, and one of 5 s or less runs on the harness's next real tick. The reload test below has the exact one.
    browser.timers.advance(DAY - 60_000);
    expect(dormantOf(first)).not.toBeNull();
    expect(await statusOf(first)).toBe('logged_in');
    browser.timers.advance(60_000);
    expect(await first.waitEvent('sessionExpired')).toBeNull();
    expect(await statusOf(first)).toBe('logged_out');
    await until(async () => (await stored(browser)) === undefined, 'the record deleted');
    const before = unlocks(browser);
    expect((await first.request('stellar_signMessage', { message: 'late' })).error?.code).toBe(4100);
    expect(unlocks(browser)).toBe(before);

    // A tab used a minute before the end holds the key until the end, and loses it then.
    const used = await loggedIn();
    used.browser.timers.advance(DAY - 60_000);
    expect(await signMessage(used.first, 'almost')).toBe(used.addresses.stellar);
    const prk = prkOf(used.first)!;
    expect(prk.some((b) => b !== 0)).toBe(true);
    used.browser.timers.advance(60_000);
    expect(await used.first.waitEvent('sessionExpired')).toBeNull();
    expect(prk.every((b) => b === 0)).toBe(true);
    expect(await statusOf(used.first)).toBe('logged_out');
  });

  it('the end with no timer run (a sleeping device): a dormant tab’s request a minute before 23 h 50 min still unlocks, and at 23 h 50 min is refused with no unlock asked (the exact millisecond: the reload test below)', async () => {
    const { browser, first, addresses } = await loggedIn();
    browser.timers.advance(MEM);
    browser.timers.now += DAY - MEM - 60_000;
    expect(await signMessage(first, 'the last minute')).toBe(addresses.stellar);
    expect(unlocks(browser)).toBe(1);

    const late = await loggedIn();
    late.browser.timers.advance(MEM);
    late.browser.timers.now += DAY - MEM;
    expect((await late.first.request('stellar_signMessage', { message: 'late' })).error?.code).toBe(4100);
    expect(unlocks(late.browser)).toBe(0);
    expect(await late.first.waitEvent('sessionExpired')).toBeNull();
    expect(await statusOf(late.first)).toBe('logged_out');
    await until(async () => (await stored(late.browser)) === undefined, 'the record deleted');
  });

  it('coming back to the site 23 h after the sign-in opens the wallet with one unlock and no sign-in; after 23 h 50 min the stored record opens nothing and is deleted without asking the API', async () => {
    const { browser, first, addresses } = await loggedIn();
    await persisted(first);
    first.close();
    browser.timers.now += 23 * HOUR;
    const logins = browser.backend.count('/v1/login');
    const second = await tab(browser, { config: day(browser.timers.now) });
    expect(await second.ready()).toMatchObject({ status: 'logged_in', addresses, expiresAtMs: START_MS + DAY, persistence: 'session' });
    expect(unlocks(browser)).toBe(1);
    expect(browser.backend.count('/v1/login')).toBe(logins);
    second.close();
    // One millisecond before the end it still opens; at the end it doesn't.
    browser.timers.now += 50 * 60_000 - 1;
    const justBefore = await tab(browser, { config: day(browser.timers.now) });
    expect(await justBefore.ready()).toMatchObject({ status: 'logged_in', addresses });
    expect(unlocks(browser)).toBe(2);
    justBefore.close();
    browser.timers.now += 1;
    const third = await tab(browser, { config: day(browser.timers.now) });
    expect(await third.ready()).toMatchObject({ status: 'logged_out' });
    expect(unlocks(browser)).toBe(2);
    await until(async () => (await stored(browser)) === undefined, 'the record deleted');
  });

  // One outage per test: seven sign-ins in one test ran past vitest's 5 s on a loaded machine, and the tab's close at
  // its end then failed the request still waiting ("The tab closed (its test ended) still waiting for reply to …").
  for (const outage of ['offline', 503, 429, 'html 200', 'html 401', 'html 404', 'html 410'] as const) {
    it(`a wake the API doesn’t answer (${String(outage)}) never signs the user out: the request is refused (api_unavailable, share_unconfirmed), the session stays dormant with its record, requests in a row make one call, and the next try after the outage unlocks`, async () => {
      const { browser, first, addresses } = await loggedIn(new Browser(), day(), { fakePerf: true });
      browser.timers.advance(3 * HOUR);
      const seen = ends(first).length;
      browser.backend.overrides.set('/v1/vault/unlock', () => {
        if (outage === 'offline') throw new TypeError('Failed to fetch');
        if (typeof outage === 'string') return new Response('<html><body>Sign in to this network</body></html>', { status: Number(outage.slice(5)), headers: { 'content-type': 'text/html' } });
        return apiError(outage, outage === 429 ? 'rate_limited' : 'vault_key_unavailable');
      });
      const refused = await first.request('stellar_signMessage', { message: 'during the outage' });
      expect(refused.error, String(outage)).toMatchObject({ code: 'api_unavailable', data: { reason: 'share_unconfirmed' } });
      expect(unlocks(browser)).toBe(1);
      // A second request at once asks the API nothing more.
      expect((await first.request('stellar_signMessage', { message: 'again' })).error).toMatchObject({ code: 'api_unavailable', data: { reason: 'share_unconfirmed' } });
      expect(unlocks(browser)).toBe(1);
      await sleepReal(20);
      expect(ends(first)).toHaveLength(seen);
      expect(dormantOf(first)).not.toBeNull();
      expect(prkOf(first)).toBeUndefined();
      expect((await first.request('hana_status')).result).toMatchObject({ status: 'logged_in', addresses, expiresAtMs: START_MS + DAY });
      expect(await stored(browser)).toBeDefined();
      expect(shareOf(browser).revoked).toBe(false);
      // The API is back: the next request, after the short wait, unlocks and signs.
      browser.backend.overrides.delete('/v1/vault/unlock');
      browser.timers.advance(SHARE_NO_ANSWER_REUSE_MS);
      expect(await signMessage(first, 'after the outage')).toBe(addresses.stellar);
      expect(unlocks(browser)).toBe(2);
      expect(ends(first)).toHaveLength(seen);
    });
  }

  it('D1077: a 503 sessions_floor_unavailable (the API could not check the owner’s "end every session" time) is no answer: a wake stays dormant and is refused api_unavailable, a page load starts signed out keeping the record, and each works once the API answers; a 410 share_revoked for that cause ends the session as any revoked share’s does (no vault change)', async () => {
    // A wake.
    const { browser, first, addresses } = await loggedIn(new Browser(), day(), { fakePerf: true });
    await persisted(first);
    browser.timers.advance(3 * HOUR);
    const seen = ends(first).length;
    browser.backend.overrides.set('/v1/vault/unlock', () => apiError(503, 'sessions_floor_unavailable'));
    expect((await first.request('stellar_signMessage', { message: 'during the outage' })).error).toMatchObject({ code: 'api_unavailable', data: { reason: 'share_unconfirmed' } });
    await sleepReal(20);
    expect(ends(first)).toHaveLength(seen);
    expect(dormantOf(first)).not.toBeNull();
    expect(await stored(browser)).toBeDefined();
    expect(shareOf(browser).revoked).toBe(false);
    // A page load meanwhile: signed out in that tab only, the record kept.
    const loaded = await tab(browser, { config: day(browser.timers.now) });
    expect(await loaded.ready()).toMatchObject({ status: 'logged_out' });
    await sleepReal(20);
    expect(await stored(browser)).toBeDefined();
    loaded.close();
    // The API can check again: the wake and the next page load open the wallet, no sign-in.
    browser.backend.overrides.delete('/v1/vault/unlock');
    browser.timers.advance(SHARE_NO_ANSWER_REUSE_MS);
    expect(await signMessage(first, 'after the outage')).toBe(addresses.stellar);
    const again = await tab(browser, { config: day(browser.timers.now) });
    expect(await again.ready()).toMatchObject({ status: 'logged_in', addresses });
    again.close();

    // The owner's floor cuts the share off: the API's 410 share_revoked, the same answer as any sign-out.
    const cut = await loggedIn(new Browser(), day(), { fakePerf: true });
    await persisted(cut.first);
    cut.browser.timers.advance(3 * HOUR);
    cut.browser.backend.overrides.set('/v1/vault/unlock', () => apiError(410, 'share_revoked'));
    expect((await cut.first.request('stellar_signMessage', { message: 'after the owner acted' })).error).toMatchObject({ code: 4100 });
    expect(await cut.first.waitEvent('sessionExpired')).toBeNull();
    expect(await statusOf(cut.first)).toBe('logged_out');
    await until(async () => (await stored(cut.browser)) === undefined, 'the record deleted');
  });

  /** Every K_s the API's JSON gave and every copy the vault made of it (as the zeroization test tracks them). */
  function trackKs(): { all: Set<unknown>; zeroed: () => boolean } {
    const all = new Set<unknown>();
    const parse = JSON.parse;
    const from = Uint8Array.from;
    vi.spyOn(JSON, 'parse').mockImplementation((text: string, reviver?: Parameters<typeof JSON.parse>[1]) => {
      const v: unknown = parse(text, reviver);
      if (typeof v === 'object' && v !== null && Array.isArray((v as { ks?: unknown }).ks)) all.add((v as { ks: unknown }).ks);
      return v;
    });
    vi.spyOn(Uint8Array, 'from').mockImplementation(function (this: unknown, src: never, ...rest: never[]) {
      const out = (from as (...a: unknown[]) => Uint8Array).call(Uint8Array, src, ...rest);
      if (all.has(src)) all.add(out);
      return out;
    } as never);
    return { all, zeroed: () => [...all].every((k) => Array.from(k as ArrayLike<number>).every((b) => b === 0)) };
  }
  /** An unlock call that never settles by itself: it rejects when its signal is aborted, as a browser's fetch does. */
  const stalled = (call: ApiCall) => new Promise<Response>((_, reject) => call.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));

  it('a wake whose counter can’t be written (the storage fails after the API answered) is not "no answer": the session ends, the key the API sent is zeroed, storage is marked broken, and nothing is called again', async () => {
    const browser = new Browser();
    let failing = false;
    browser.openStore = async () => {
      const store = await openRecordStore(browser.idb);
      return {
        ...store,
        update: async (key, record) => {
          if (failing) throw new DOMException('The transaction was aborted', 'AbortError');
          return store.update(key, record);
        },
      };
    };
    const { first } = await loggedIn(browser, day(), { fakePerf: true });
    browser.timers.advance(3 * HOUR);
    expect(dormantOf(first)).not.toBeNull();
    failing = true;
    const ks = trackKs();
    try {
      const refused = await first.request('stellar_signMessage', { message: 'x' });
      // The session ended (as before D967), not the "couldn't reach Journear" refusal.
      expect(refused.error?.code).toBe(4100);
      expect(refused.error?.data).toBeUndefined();
      expect(await first.waitEvent('sessionExpired')).toBeNull();
      expect(await statusOf(first)).toBe('logged_out');
      expect(dormantOf(first)).toBeNull();
      expect(prkOf(first)).toBeUndefined();
      expect((first.vault as unknown as { storageBroken: boolean }).storageBroken).toBe(true);
      // One unlock: the API answered it. Its K_s (the JSON's numbers and the vault's copy) is all zeroes.
      expect(unlocks(browser)).toBe(1);
      expect(ks.all.size).toBeGreaterThanOrEqual(2);
      expect(ks.zeroed()).toBe(true);
      // No loop: later requests, also after the short wait a wake without an answer has, call nothing.
      for (let i = 0; i < 3; i++) {
        browser.timers.advance(SHARE_NO_ANSWER_REUSE_MS);
        expect((await first.request('stellar_signMessage', { message: 'again' })).error?.code).toBe(4100);
      }
      await sleepReal(20);
      expect(unlocks(browser)).toBe(1);
    } finally {
      vi.restoreAllMocks();
    }
    // The record stayed, one counter behind the API's: with the storage working again, the next page load unlocks it
    // (the API's 409 names the counter it expects; one retry).
    failing = false;
    const second = await tab(browser, { config: day(browser.timers.now) });
    expect((await second.ready()).status).toBe('logged_in');
    expect(unlocks(browser)).toBe(3);
  });

  it('several requests that join one wake the API doesn’t answer are all refused the same way by one call; the session stays, and one later try wakes it', { retry: 0 }, async () => {
    const { browser, first, addresses } = await loggedIn(new Browser(), day(), { fakePerf: true });
    browser.timers.advance(3 * HOUR);
    const seen = ends(first).length;
    let fail!: () => void;
    const held = new Promise<never>((_, reject) => (fail = () => reject(new TypeError('Failed to fetch'))));
    browser.backend.overrides.set('/v1/vault/unlock', () => held);
    const asked = [
      first.request('stellar_signMessage', { message: 'one' }),
      first.request('stellar_signMessage', { message: 'two' }),
      first.request('stellar_signMessage', { message: 'three' }),
    ];
    await until(() => unlocks(browser) === 1, 'the unlock');
    await sleepReal(20);
    expect(unlocks(browser)).toBe(1);
    fail();
    for (const r of await Promise.all(asked)) expect(r.error).toMatchObject({ code: 'api_unavailable', data: { reason: 'share_unconfirmed' } });
    expect(unlocks(browser)).toBe(1);
    expect(ends(first)).toHaveLength(seen);
    expect(dormantOf(first)).not.toBeNull();
    browser.backend.overrides.delete('/v1/vault/unlock');
    browser.timers.advance(SHARE_NO_ANSWER_REUSE_MS);
    expect(await signMessage(first, 'after')).toBe(addresses.stellar);
    expect(unlocks(browser)).toBe(2);
  });

  it('the unlock call is given up after 15 s (a stalled connection): the wake is refused as without an answer and not one millisecond sooner, the call is aborted, the per-app lock is free again, and an answer that arrives after that is zeroed and never adopted', async () => {
    expect(UNLOCK_TIMEOUT_MS).toBe(15_000);
    // The connection stalls and the fetch rejects on abort (a browser's), or never settles at all.
    for (const kind of ['aborts', 'never settles'] as const) {
      const { browser, first, addresses } = await loggedIn(new Browser(), day(), { fakePerf: true });
      browser.timers.advance(3 * HOUR);
      const seen = ends(first).length;
      let signal: AbortSignal | undefined;
      browser.backend.overrides.set('/v1/vault/unlock', (call) => {
        signal = call.signal;
        return kind === 'aborts' ? stalled(call) : new Promise<Response>(() => undefined);
      });
      let settled = false;
      const asked = first.request('stellar_signMessage', { message: 'stalled' }).then((r) => {
        settled = true;
        return r;
      });
      await until(() => unlocks(browser) === 1, 'the unlock');
      browser.timers.advance(UNLOCK_TIMEOUT_MS - 1);
      await sleepReal(20);
      expect(settled, kind).toBe(false);
      expect(signal?.aborted).toBe(false);
      browser.timers.advance(1);
      expect((await asked).error, kind).toMatchObject({ code: 'api_unavailable', data: { reason: 'share_unconfirmed' } });
      expect(signal?.aborted).toBe(true);
      expect(ends(first)).toHaveLength(seen);
      expect(dormantOf(first)).not.toBeNull();
      expect(await stored(browser)).toBeDefined();
      // The lock is free: with the API back, the next try (after the short wait) unlocks and signs.
      browser.backend.overrides.delete('/v1/vault/unlock');
      browser.timers.advance(SHARE_NO_ANSWER_REUSE_MS);
      expect(await signMessage(first, 'after')).toBe(addresses.stellar);
      expect(unlocks(browser)).toBe(2);
      expect(ends(first)).toHaveLength(seen);
    }
    // The API took the call but its answer arrives after the 15 s: zeroed, not adopted; the next wake finds the API's
    // counter one ahead and its one retry puts it right.
    const { browser, first, addresses } = await loggedIn(new Browser(), day(), { fakePerf: true });
    browser.timers.advance(3 * HOUR);
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let n = 0;
    browser.backend.overrides.set('/v1/vault/unlock', async () => {
      n += 1;
      if (n === 1) await held;
      return undefined;
    });
    const ks = trackKs();
    try {
      const asked = first.request('stellar_signMessage', { message: 'late' });
      await until(() => unlocks(browser) === 1, 'the unlock');
      browser.timers.advance(UNLOCK_TIMEOUT_MS);
      expect((await asked).error).toMatchObject({ code: 'api_unavailable', data: { reason: 'share_unconfirmed' } });
      release();
      await until(() => ks.all.size >= 1, 'the late answer');
      await sleepReal(20);
      expect(ks.zeroed()).toBe(true);
      expect(prkOf(first)).toBeUndefined();
      expect(dormantOf(first)).not.toBeNull();
    } finally {
      vi.restoreAllMocks();
    }
    browser.timers.advance(SHARE_NO_ANSWER_REUSE_MS);
    expect(await signMessage(first, 'after')).toBe(addresses.stellar);
    // The late one, then a 409 and its retry.
    expect(unlocks(browser)).toBe(3);
  });

  it('a page load’s unlock is given up after the same 15 s: the tab starts signed out, the record stays, an answer that arrives after that is zeroed and never adopted, and the next load opens the wallet', async () => {
    const { browser, first, addresses } = await loggedIn();
    await persisted(first);
    first.close();
    browser.timers.now += HOUR;
    browser.backend.overrides.set('/v1/vault/unlock', stalled);
    const second = openTab(browser, { googleJwk: g.jwk, config: day(browser.timers.now) });
    tabs.push(second);
    second.hello();
    await until(() => unlocks(browser) === 1, 'the unlock');
    browser.timers.advance(UNLOCK_TIMEOUT_MS - 1);
    await sleepReal(20);
    expect(second.events.some((e) => e.event === 'ready')).toBe(false);
    browser.timers.advance(1);
    expect(await second.ready()).toMatchObject({ status: 'logged_out' });
    expect(await stored(browser)).toBeDefined();
    expect(shareOf(browser).revoked).toBe(false);
    second.close();
    browser.backend.overrides.delete('/v1/vault/unlock');
    const third = await tab(browser, { config: day(browser.timers.now) });
    expect(await third.ready()).toMatchObject({ status: 'logged_in', addresses });
    expect(unlocks(browser)).toBe(2);
    third.close();

    // The API took the call, but its answer comes after the 15 s: the tab has started signed out and stays so, the
    // K_s in the late answer is zeroed, and the next load finds the API's counter one ahead (a 409, then its retry).
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let n = 0;
    browser.backend.overrides.set('/v1/vault/unlock', async () => {
      n += 1;
      if (n === 1) await held;
      return undefined;
    });
    const ks = trackKs();
    try {
      const late = openTab(browser, { googleJwk: g.jwk, config: day(browser.timers.now) });
      tabs.push(late);
      late.hello();
      await until(() => unlocks(browser) === 3, 'the unlock');
      browser.timers.advance(UNLOCK_TIMEOUT_MS);
      expect(await late.ready()).toMatchObject({ status: 'logged_out' });
      release();
      await until(() => ks.all.size >= 1, 'the late answer');
      await sleepReal(20);
      expect(ks.zeroed()).toBe(true);
      expect(prkOf(late)).toBeUndefined();
      expect(await statusOf(late)).toBe('logged_out');
      expect(late.events.filter((e) => e.event === 'accountsChanged')).toHaveLength(0);
      late.close();
    } finally {
      vi.restoreAllMocks();
    }
    const after = await tab(browser, { config: day(browser.timers.now) });
    expect(await after.ready()).toMatchObject({ status: 'logged_in', addresses });
    expect(unlocks(browser)).toBe(5);
  });

  // One status per test (six sign-ins in one test ran past vitest's 5 s on a loaded machine).
  for (const status of [200, 401, 404, 410, 502]) {
    it(`a page load answered with a page that isn’t the API’s JSON (a captive portal or a proxy), status ${status}, starts signed out and deletes nothing: the next load with the API back opens the wallet`, async () => {
      const { browser, first, addresses } = await loggedIn();
      await persisted(first);
      first.close();
      browser.timers.now += HOUR;
      browser.backend.overrides.set('/v1/vault/unlock', () => new Response('<html><body>Sign in to this network</body></html>', { status, headers: { 'content-type': 'text/html' } }));
      const second = await tab(browser, { config: day(browser.timers.now) });
      expect(await second.ready(), String(status)).toMatchObject({ status: 'logged_out' });
      expect(unlocks(browser)).toBe(1);
      await sleepReal(20);
      expect(await stored(browser), String(status)).toBeDefined();
      expect(shareOf(browser).revoked).toBe(false);
      second.close();
      browser.backend.overrides.delete('/v1/vault/unlock');
      const third = await tab(browser, { config: day(browser.timers.now) });
      expect(await third.ready(), String(status)).toMatchObject({ status: 'logged_in', addresses });
    });
  }

  it('a page load answered with the API’s own JSON 410 still deletes the record, as before', async () => {
    const { browser, first } = await loggedIn();
    await persisted(first);
    first.close();
    browser.timers.now += HOUR;
    browser.backend.overrides.set('/v1/vault/unlock', () => apiError(410, 'share_expired'));
    const second = await tab(browser, { config: day(browser.timers.now) });
    expect(await second.ready()).toMatchObject({ status: 'logged_out' });
    await until(async () => (await stored(browser)) === undefined, 'the record deleted');
  });

  it('a page load whose counter can’t be written (the storage fails after the API answered) starts signed out with the storage warning, the key the API sent zeroed and one call made; a sign-in in that tab is then kept in this tab only ("none")', async () => {
    const browser = new Browser();
    let failing = false;
    browser.openStore = async () => {
      const store = await openRecordStore(browser.idb);
      return {
        ...store,
        update: async (key, record) => {
          if (failing) throw new DOMException('The transaction was aborted', 'AbortError');
          return store.update(key, record);
        },
      };
    };
    const { first } = await loggedIn(browser);
    await persisted(first);
    first.close();
    browser.timers.now += HOUR;
    failing = true;
    const ks = trackKs();
    let second: Tab;
    try {
      second = await tab(browser, { config: day(browser.timers.now) });
      expect(await second.ready()).toMatchObject({ status: 'logged_out', warning: 'storage_unavailable' });
      expect(unlocks(browser)).toBe(1);
      expect(ks.all.size).toBeGreaterThanOrEqual(2);
      expect(ks.zeroed()).toBe(true);
      expect(prkOf(second)).toBeUndefined();
    } finally {
      vi.restoreAllMocks();
    }
    // A sign-in in that tab works, without a record: this tab only.
    const { reply } = await login(second, g);
    expect(reply.result).toMatchObject({ persistence: 'none', warning: 'storage_unavailable' });
    expect(unlocks(browser)).toBe(1);
  });

  it('an outage that runs past the end: every request in it is refused without an answer, the session ends at 23 h 50 min by this device’s clock (sessionExpired, the record deleted), and nothing is unlocked or adopted when the API is back', async () => {
    const { browser, first } = await loggedIn(new Browser(), day(), { fakePerf: true });
    browser.timers.advance(23 * HOUR);
    const seen = ends(first).length;
    browser.backend.overrides.set('/v1/vault/unlock', () => {
      throw new TypeError('Failed to fetch');
    });
    for (let i = 1; i <= 4; i++) {
      expect((await first.request('stellar_signMessage', { message: `outage ${i}` })).error).toMatchObject({ code: 'api_unavailable', data: { reason: 'share_unconfirmed' } });
      expect(unlocks(browser)).toBe(i);
      browser.timers.advance(10 * 60_000);
    }
    expect(ends(first)).toHaveLength(seen);
    expect(dormantOf(first)).not.toBeNull();
    // 23 h 40 min have passed; the last 10 minutes run out with the API still away.
    browser.timers.advance(10 * 60_000);
    expect(await first.waitEvent('sessionExpired')).toBeNull();
    expect(dormantOf(first)).toBeNull();
    await until(async () => (await stored(browser)) === undefined, 'the record deleted');
    browser.backend.overrides.delete('/v1/vault/unlock');
    expect((await first.request('stellar_signMessage', { message: 'after the end' })).error?.code).toBe(4100);
    expect(await statusOf(first)).toBe('logged_out');
    expect(unlocks(browser)).toBe(4);
    expect(prkOf(first)).toBeUndefined();
  });

  it('an answer that the share is gone still ends a dormant session at its next use: revoked (signed out from Passport Home) or unknown', async () => {
    for (const gone of ['revoked', 'unknown'] as const) {
      const { browser, first } = await loggedIn();
      browser.timers.advance(3 * HOUR);
      if (gone === 'revoked') shareOf(browser).revoked = true;
      else browser.backend.shares.clear();
      expect((await first.request('stellar_signMessage', { message: 'x' })).error?.code, gone).toBe(4100);
      expect(await first.waitEvent('sessionExpired')).toBeNull();
      expect(await statusOf(first)).toBe('logged_out');
      await until(async () => (await stored(browser)) === undefined, 'the record deleted');
    }
  });

  it('two tabs: each drops the key at its own 2 h and wakes by its own unlock, one after the other or at once; the counter stays in step with the API’s, and neither is signed out', async () => {
    const { browser, first, addresses } = await loggedIn();
    await persisted(first);
    const second = await tab(browser, { config: day() });
    expect(await second.ready()).toMatchObject({ status: 'logged_in', addresses });
    expect(unlocks(browser)).toBe(1);
    browser.timers.advance(3 * HOUR);
    expect([prkOf(first), prkOf(second)]).toEqual([undefined, undefined]);
    expect(await signMessage(first, 'first tab')).toBe(addresses.stellar);
    expect(unlocks(browser)).toBe(2);
    // The other tab stays dormant until its own request.
    expect(prkOf(second)).toBeUndefined();
    expect(await signMessage(second, 'second tab')).toBe(addresses.stellar);
    expect(unlocks(browser)).toBe(3);
    await touchLanded(first);
    await touchLanded(second);
    expect((await stored(browser))!.counter).toBe(shareOf(browser).counter);
    // Both dormant again, both asked at once: the per-app lock orders the two unlocks.
    browser.timers.advance(3 * HOUR);
    const [a, b] = [first.request('stellar_signMessage', { message: 'at once, 1' }), second.request('stellar_signMessage', { message: 'at once, 2' })];
    await until(() => prkOf(first) !== undefined && prkOf(second) !== undefined, 'both tabs unlocked');
    expect(unlocks(browser)).toBe(5);
    expect((await stored(browser))!.counter).toBe(shareOf(browser).counter);
    for (const t of [first, second]) {
      await until(() => t.launcher.label === 'Review in Journear Passport', 'the launcher');
      const popup = openApproval(t);
      answer(t, popup, await popup.next('hana:approve-request'), true);
      popup.closed = true;
    }
    expect((await a).error).toBeUndefined();
    expect((await b).error).toBeUndefined();
    expect([...ends(first), ...ends(second)].filter((e) => e.event !== 'accountsChanged' || (e.data as { addresses: unknown }).addresses === null).filter((e) => e.event !== 'accountsChanged')).toHaveLength(0);
  });

  it('a sign-out ends it at once, with most of its day left, key in memory or not: the record deleted, the share revoked, the other tab ended', async () => {
    // One hour in: both tabs hold the key.
    const { browser, first } = await loggedIn();
    await persisted(first);
    const second = await tab(browser, { config: day() });
    await second.ready();
    browser.timers.advance(HOUR);
    const prk1 = prkOf(first)!;
    const prk2 = prkOf(second)!;
    expect((await first.request('hana_logout')).result).toBeNull();
    expect(prk1.every((b) => b === 0)).toBe(true);
    expect(await stored(browser)).toBeUndefined();
    await until(() => liveShares(browser).length === 0, 'the share revoked');
    expect(await second.waitEvent('disconnect')).toEqual({ code: 4900 });
    expect(prk2.every((b) => b === 0)).toBe(true);
    expect(await statusOf(second)).toBe('logged_out');

    // Three hours in: both tabs are dormant, and a sign-out ends them the same way.
    const later = await loggedIn();
    await persisted(later.first);
    const other = await tab(later.browser, { config: day() });
    await other.ready();
    later.browser.timers.advance(3 * HOUR);
    expect((await later.first.request('hana_logout')).result).toBeNull();
    expect(await stored(later.browser)).toBeUndefined();
    await until(() => liveShares(later.browser).length === 0, 'the share revoked');
    expect(await other.waitEvent('disconnect')).toEqual({ code: 4900 });
    expect(await statusOf(other)).toBe('logged_out');
    expect(await statusOf(later.first)).toBe('logged_out');
    expect(unlocks(later.browser)).toBe(1);
  });

  it('an app with an idle limit under 2 h keeps its own value: the key leaves at its 30 min, not before, and the API’s share is idle then too, so the next use is a new sign-in', async () => {
    const { browser, first } = await loggedIn(new Browser(), day(START_MS, { idleTtlMs: 30 * 60_000 }));
    const prk = prkOf(first)!;
    expect(shareOf(browser).idleUntilMs).toBe(START_MS + 30 * 60_000);
    browser.timers.advance(30 * 60_000 - 1);
    expect(prk.some((b) => b !== 0)).toBe(true);
    browser.timers.advance(1);
    expect(prk.every((b) => b === 0)).toBe(true);
    expect(await statusOf(first)).toBe('logged_in');
    expect((await first.request('stellar_signMessage', { message: 'after a break' })).error?.code).toBe(4100);
    expect(unlocks(browser)).toBe(1);
    expect(await first.waitEvent('sessionExpired')).toBeNull();
    expect(await statusOf(first)).toBe('logged_out');
  });

  it('an app with an idle limit between 2 h and its session (4 h): the key leaves at 2 h; an approval at 3 h wakes the tab and its touch slides the share’s 4 h (D971: the wake itself slides nothing); 4 h with no use ends it at the next request', async () => {
    const { browser, first, addresses } = await loggedIn(new Browser(), day(START_MS, { idleTtlMs: 4 * HOUR }));
    browser.timers.advance(MEM);
    expect(prkOf(first)).toBeUndefined();
    browser.timers.advance(HOUR);
    expect(await signMessage(first, 'at three hours')).toBe(addresses.stellar);
    expect(unlocks(browser)).toBe(1);
    // The approval's touch, sent at once after an unlock (an unlock proves no person, so it doesn't count as a touch).
    await until(() => browser.backend.count('/v1/vault/touch') === 1, 'the touch');
    // (The call is counted when it arrives; the fake API writes once it has checked the signature.)
    await until(() => shareOf(browser).lastApprovedAtMs !== START_MS, 'the touch to be written');
    expect(shareOf(browser).idleUntilMs).toBe(START_MS + 3 * HOUR + 4 * HOUR);
    expect(shareOf(browser).lastApprovedAtMs).toBe(START_MS + 3 * HOUR);
    // 4 h after that approval with no use: the API refuses the wake (its idle limit), and the session ends.
    browser.timers.advance(4 * HOUR);
    expect(await statusOf(first)).toBe('logged_in');
    expect((await first.request('stellar_signMessage', { message: 'too late' })).error?.code).toBe(4100);
    expect(unlocks(browser)).toBe(2);
    expect(await first.waitEvent('sessionExpired')).toBeNull();
  });

  describe('D971: a quiet tab’s wake is nobody’s use', () => {
    const unlockBodies = (b: Browser) => b.backend.calls.filter((c) => c.path === '/v1/vault/unlock').map((c) => c.body as Record<string, unknown>);
    /** A request that wakes the tab and is then turned down in the approval window (or by nobody being there). */
    async function askAndReject(t: Tab, message: string): Promise<number | string | undefined> {
      const reply = t.request('stellar_signMessage', { message });
      await until(() => t.launcher.label === 'Review in Journear Passport', 'the launcher');
      const popup = openApproval(t);
      answer(t, popup, await popup.next('hana:approve-request'), false);
      const r = await reply;
      popup.closed = true;
      return r.error?.code;
    }

    it('a wake says so, signed as `wake`: the body carries `wake: true`; a page load’s unlock carries no such field', async () => {
      const { browser, first, addresses } = await loggedIn();
      browser.timers.advance(MEM);
      expect(await signMessage(first, 'wake')).toBe(addresses.stellar);
      expect(unlockBodies(browser).map((b) => Object.keys(b).sort())).toEqual([['counter', 'shareId', 'signature', 'wake']]);
      expect(unlockBodies(browser)[0]!.wake).toBe(true);
      expect(shareOf(browser).wakes).toBe(1);
      // A reload in the same browser: a page load's unlock, the plain body.
      const second = await tab(browser, { config: day(browser.timers.now) });
      expect(((await second.ready()) as { status: string }).status).toBe('logged_in');
      expect(Object.keys(unlockBodies(browser)[1]!).sort()).toEqual(['counter', 'shareId', 'signature']);
      expect(shareOf(browser).wakes).toBe(1);
    });

    it('a wake writes no last-use time and slides no idle limit; the page load does (opened), and the approval’s touch does (approved)', async () => {
      const { browser, first } = await loggedIn(new Browser(), day(START_MS, { idleTtlMs: 6 * HOUR }));
      expect(shareOf(browser)).toMatchObject({ lastOpenedAtMs: START_MS, lastApprovedAtMs: START_MS, idleUntilMs: START_MS + 6 * HOUR });
      browser.timers.advance(3 * HOUR);
      // Woken by a request nobody approves: the key is back, and the share is exactly as it was.
      expect(await askAndReject(first, 'nobody approves')).toBe(4001);
      expect(unlocks(browser)).toBe(1);
      expect(prkOf(first)).toBeDefined();
      expect(shareOf(browser)).toMatchObject({ lastOpenedAtMs: START_MS, lastApprovedAtMs: START_MS, idleUntilMs: START_MS + 6 * HOUR, wakes: 1 });
      expect(browser.backend.count('/v1/vault/touch')).toBe(0);
      // A page load in the same browser an hour later: the app was opened, and the idle limit slides (D55).
      browser.timers.advance(HOUR);
      const second = await tab(browser, { config: day(browser.timers.now, { idleTtlMs: 6 * HOUR }) });
      expect(((await second.ready()) as { status: string }).status).toBe('logged_in');
      expect(shareOf(browser)).toMatchObject({ lastOpenedAtMs: START_MS + 4 * HOUR, lastApprovedAtMs: START_MS, idleUntilMs: START_MS + 10 * HOUR });
      // An approval there: its touch goes at once (the unlock was no touch) and writes the person's time.
      await signMessage(second, 'approved');
      await until(() => browser.backend.count('/v1/vault/touch') === 1, 'the touch');
      await until(() => shareOf(browser).lastApprovedAtMs !== START_MS, 'the touch to be written');
      expect(shareOf(browser)).toMatchObject({ lastOpenedAtMs: START_MS + 4 * HOUR, lastApprovedAtMs: START_MS + 4 * HOUR });
    });

    it('a page that keeps waking a tab keeps nothing alive: with a 4 h idle limit, wakes at 2 h and at 3 h 59 min work, and the one after 4 h is refused and ends the session with a new sign-in', async () => {
      const { browser, first } = await loggedIn(new Browser(), day(START_MS, { idleTtlMs: 4 * HOUR }));
      browser.timers.advance(MEM);
      expect(await askAndReject(first, 'first wake')).toBe(4001);
      expect(shareOf(browser).idleUntilMs).toBe(START_MS + 4 * HOUR);
      // The request restarted the tab's own 2 h, so the key is still there a minute before the share's idle limit.
      browser.timers.advance(2 * HOUR - 60_000);
      expect(await askAndReject(first, 'still inside')).toBe(4001);
      expect(unlocks(browser)).toBe(1);
      // 2 h later the key has left again and the share's idle limit, counted from the sign-in, is long past.
      browser.timers.advance(MEM);
      expect(prkOf(first)).toBeUndefined();
      expect(await statusOf(first)).toBe('logged_in');
      expect((await first.request('stellar_signMessage', { message: 'too late' })).error?.code).toBe(4100);
      expect(unlocks(browser)).toBe(2);
      expect(await first.waitEvent('sessionExpired')).toBeNull();
      expect(await stored(browser)).toBeUndefined();
      expect(await statusOf(first)).toBe('logged_out');
    });

    it('an API from before the wake (it refuses the unknown field, 400): the tab’s session ends, the record stays, and a reload signs in again with a plain unlock', async () => {
      const { browser, first } = await loggedIn();
      browser.backend.overrides.set('/v1/vault/unlock', (call) => ('wake' in (call.body as object) ? apiError(400, 'bad_request') : undefined));
      browser.timers.advance(MEM);
      expect((await first.request('stellar_signMessage', { message: 'old API' })).error?.code).toBe(4100);
      expect(await first.waitEvent('sessionExpired')).toBeNull();
      expect(await stored(browser)).toBeDefined();
      const second = await tab(browser, { config: day(browser.timers.now) });
      expect(((await second.ready()) as { status: string }).status).toBe('logged_in');
    });
  });

  it('"none" mode ends after 2 hours unused, as before D967 (nothing is stored, so nothing can unlock it); a use restarts the 2 hours, and 23 h 50 min is the end whatever the use', async () => {
    const none = () => day(START_MS, { persistence: 'none' });
    const { browser, first } = await loggedIn(new Browser(), none());
    const prk = prkOf(first)!;
    expect(await stored(browser)).toBeUndefined();
    browser.timers.advance(MEM - 1);
    expect(prk.some((b) => b !== 0)).toBe(true);
    expect(await statusOf(first)).toBe('logged_in');
    browser.timers.advance(1);
    expect(await first.waitEvent('sessionExpired')).toBeNull();
    expect(prk.every((b) => b === 0)).toBe(true);
    expect(await statusOf(first)).toBe('logged_out');
    expect(unlocks(browser)).toBe(0);

    const used = await loggedIn(new Browser(), none());
    const key = prkOf(used.first)!;
    used.browser.timers.advance(HOUR);
    expect(await signMessage(used.first, 'one hour in')).toBe(used.addresses.stellar);
    used.browser.timers.advance(MEM - 1);
    expect(key.some((b) => b !== 0)).toBe(true);
    used.browser.timers.advance(1);
    expect(await used.first.waitEvent('sessionExpired')).toBeNull();
    expect(key.every((b) => b === 0)).toBe(true);
  });
});

describe('zeroization', () => {
  it('K_s (share creation and unlock), and the login relayKey and salt, are zeroed once used, every copy', async () => {
    // Taint tracking: K_s as the API's JSON gives it, the vault's random relayKey and salt, and every Uint8Array.from
    // copy made of them (the copies importKey gets included).
    const ks = new Set<unknown>();
    const random = new Map<unknown, Uint8Array>();
    const parse = JSON.parse;
    const from = Uint8Array.from;
    const getRandomValues = crypto.getRandomValues.bind(crypto);
    vi.spyOn(JSON, 'parse').mockImplementation((text: string, reviver?: Parameters<typeof JSON.parse>[1]) => {
      const v: unknown = parse(text, reviver);
      if (typeof v === 'object' && v !== null && Array.isArray((v as { ks?: unknown }).ks)) ks.add((v as { ks: unknown }).ks);
      return v;
    });
    vi.spyOn(Uint8Array, 'from').mockImplementation(function (this: unknown, src: never, ...rest: never[]) {
      const out = (from as (...a: unknown[]) => Uint8Array).call(Uint8Array, src, ...rest);
      if (ks.has(src)) ks.add(out);
      const root = random.get(src);
      if (root) random.set(out, root);
      return out;
    } as never);
    vi.spyOn(crypto, 'getRandomValues').mockImplementation(<T extends ArrayBufferView | null>(a: T): T => {
      const out = getRandomValues(a as never) as unknown as T;
      if (out instanceof Uint8Array && out.length === 32) random.set(out, out.slice());
      return out;
    });
    try {
      const browser = new Browser();
      const first = await tab(browser);
      const { run } = await login(first, g);
      const second = await tab(browser);
      expect((await second.ready()).status).toBe('logged_in');
      // Two K_s (share creation and the unlock), each as JSON numbers, the vault's copy and importKey's copy.
      expect(ks.size).toBeGreaterThanOrEqual(6);
      for (const k of ks) expect(Array.from(k as ArrayLike<number>).every((b) => b === 0)).toBe(true);
      // The relayKey and salt the popup got: the vault's original and each copy it made (the popup's own
      // structured-clone copy is the popup's to zero).
      for (const name of ['relayKey', 'salt'] as const) {
        const family = [...random.entries()].filter(([, root]) => bytesEqual(root, run.params[name] as Uint8Array)).map(([a]) => a as Uint8Array);
        expect(family.length).toBeGreaterThanOrEqual(3);
        for (const a of family) expect(a.every((b) => b === 0)).toBe(true);
      }
    } finally {
      vi.restoreAllMocks();
    }
  });
});

describe('lost device', () => {
  it('revoke-other-devices works within 5 min of a fresh login and revokes the other shares', async () => {
    const browser = new Browser();
    // An older device's share.
    const old = await loggedIn(browser);
    await old.first.request('hana_logout');
    await until(() => liveShares(browser).length === 0, 'the old share revoked');
    for (const s of browser.backend.shares.values()) s.revoked = false;
    const t = await tab(browser);
    await login(t, g);
    expect((await t.request('hana_revokeOtherDevices')).result).toEqual({ revoked: 1 });
  });

  it('is refused after 5 min, and after a reload unlock (not a fresh login)', async () => {
    const { browser, first } = await loggedIn();
    const reloaded = await tab(browser);
    expect((await reloaded.request('hana_revokeOtherDevices')).error).toMatchObject({ code: 4100, data: { reason: 'share_not_fresh' } });
    browser.timers.advance(5 * 60_000);
    expect((await first.request('hana_revokeOtherDevices')).error).toMatchObject({ code: 4100, data: { reason: 'share_not_fresh' } });
    expect(browser.backend.count('/v1/vault/revoke-all')).toBe(0);
  });

  it('is refused in "none" mode', async () => {
    const t = await tab(new Browser(), { config: makeConfig({ settings: { persistence: 'none' } }) });
    await login(t, g);
    expect((await t.request('hana_revokeOtherDevices')).error).toMatchObject({ code: 4100, data: { reason: 'persistence_off' } });
  });
});
