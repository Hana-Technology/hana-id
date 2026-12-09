// Instant sign-in step 2 (D992), the store on its own (src/vault/saved-lines.ts, record.ts `list` / `deleteAll`): what
// an entry holds (short forms and hashes, never an address, a path or a `sub`), what opens it (only the same identity,
// app, scope, site, signer and derivation), what drops it (age, shape, size, a date ahead), the exact comparison behind
// a short form, and the housekeeping (90 days, 5 identities, a sign-out's forgetting). Fail-closed checks: never retried.
import { describe, expect, it } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { checksumEvmAddress, deriveWalletAddresses, identityKeyHex, parseEvmAddress, shortWalletAddress, toHex, utf8 } from '@hana-id/core';
import { type RecordStore, type SavedLinesRecord, openRecordStore, rootPinKey, savedLinesKey, savedLinesPrefix } from '../../src/vault/record.ts';
import {
  SAVED_COPY_CHAINS,
  SAVED_COPY_CLOCK_LEEWAY_MS,
  SAVED_COPY_FORGET_ON_SIGN_OUT,
  SAVED_COPY_MAX_AGE_MS,
  SAVED_COPY_MAX_IDENTITIES,
  type SavedCopyBinding,
  type SavedCopyHost,
  SavedCopies,
  openSavedCopy,
  parseSavedLines,
  savedCopyFresh,
  sealSavedCopy,
} from '../../src/vault/saved-lines.ts';

const NOW = 1_800_000_000_000;
const DAY = 24 * 3_600_000;
const SIGNER = 'signer.test';
const APP = 'app_1';
const SCOPE = 's1';
const SITE = 'https://partner.test';
const SUB = '110248495921238986420';
const ME = { provider: 'google', sub: SUB };
const PATH = `${SCOPE}#google#${SUB}#0`;
const KEY_HASH = new Uint8Array(32).fill(3);
const WALLET = deriveWalletAddresses(new Uint8Array(32).fill(7));
const OTHER = deriveWalletAddresses(new Uint8Array(32).fill(9));
const ADDR = { stellar: WALLET.stellar, evm: WALLET.evm, near: WALLET.near };

const binding = (over: Partial<SavedCopyBinding> = {}): SavedCopyBinding => ({ signer: SIGNER, appId: APP, scopeId: SCOPE, identityKey: identityKeyHex(SCOPE, 'google', SUB), parentOrigin: SITE, derivationVersion: 1, ckdKeyHash: KEY_HASH, ...over });
const seal = async (o: { sub?: string; binding?: SavedCopyBinding; path?: string; addresses?: Partial<Record<'stellar' | 'evm' | 'near', string>>; at?: number } = {}): Promise<SavedLinesRecord> =>
  (await sealSavedCopy(o.sub ?? SUB, o.binding ?? binding(), { path: o.path ?? PATH, addresses: o.addresses ?? ADDR }, o.at ?? NOW))!;

/** The sealed part, opened the way the module does (the test's own HKDF and AES-GCM), as text. */
async function plainOf(r: SavedLinesRecord, sub = SUB, b = binding()): Promise<string> {
  const base = await crypto.subtle.importKey('raw', utf8(sub), 'HKDF', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: Uint8Array.from(r.salt), info: utf8('hana-id/vault/saved-lines/v1') }, base, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
  const aad = utf8(JSON.stringify(['hana-id/vault/saved-lines', 1, b.signer, b.appId, b.scopeId, b.identityKey, b.parentOrigin, b.derivationVersion, toHex(b.ckdKeyHash), r.savedAtMs]));
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: Uint8Array.from(r.iv), additionalData: aad }, key, Uint8Array.from(r.ct)));
}

describe('the built choices are one constant each (D992, confirmed by the Tech Lead)', { retry: 0 }, () => {
  it('90 days, 5 identities, forgotten at a sign-out, every chain', () => {
    expect(SAVED_COPY_MAX_AGE_MS).toBe(90 * DAY);
    expect(SAVED_COPY_MAX_IDENTITIES).toBe(5);
    expect(SAVED_COPY_FORGET_ON_SIGN_OUT).toBe(true);
    expect([...SAVED_COPY_CHAINS]).toEqual(['stellar', 'evm', 'near']);
  });
});

describe('what an entry holds', { retry: 0 }, () => {
  it('the short forms and nothing longer: no address, no path, no sub, in the clear or under the seal', async () => {
    const r = await seal();
    expect(Object.keys(r).sort()).toEqual(['ct', 'iv', 'salt', 'savedAtMs', 't', 'v']);
    expect(r).toMatchObject({ v: 1, t: 'saved-lines', savedAtMs: NOW });
    const plain = await plainOf(r);
    const body = JSON.parse(plain) as { pathPrint: string; printSalt: string; lines: { chain: string; short: string; print: string }[] };
    expect(Object.keys(body).sort()).toEqual(['lines', 'pathPrint', 'printSalt']);
    expect(body.lines.map((l) => [l.chain, l.short])).toEqual([
      ['stellar', shortWalletAddress('stellar', ADDR.stellar)],
      ['evm', shortWalletAddress('evm', ADDR.evm)],
      ['near', shortWalletAddress('near', ADDR.near)],
    ]);
    for (const l of body.lines) expect(l.print).toMatch(/^[0-9a-f]{64}$/u);
    // Nothing that names the wallet in full or the person: in the sealed text, and in the stored bytes as text.
    const clear = `${plain}\n${new TextDecoder('latin1').decode(r.ct)}\n${toHex(r.ct)}`;
    for (const secret of [ADDR.stellar, ADDR.evm, ADDR.evm.toLowerCase(), ADDR.evm.slice(2).toLowerCase(), ADDR.near, PATH, SUB]) expect(clear).not.toContain(secret);
  });

  it('two entries of the same wallet share nothing (fresh salts, a fresh nonce): the hashes can’t be matched across entries', async () => {
    const [a, b] = [await seal(), await seal()];
    expect(toHex(a.salt)).not.toBe(toHex(b.salt));
    expect(toHex(a.iv)).not.toBe(toHex(b.iv));
    const [pa, pb] = [JSON.parse(await plainOf(a)), JSON.parse(await plainOf(b))] as { pathPrint: string; printSalt: string; lines: { print: string }[] }[];
    expect(pa!.printSalt).not.toBe(pb!.printSalt);
    expect(pa!.pathPrint).not.toBe(pb!.pathPrint);
    expect(pa!.lines.map((l) => l.print)).not.toEqual(pb!.lines.map((l) => l.print));
  });

  it('only canonical addresses become lines; none at all writes nothing', async () => {
    const some = await sealSavedCopy(SUB, binding(), { path: PATH, addresses: { stellar: ADDR.stellar, evm: ADDR.evm.toLowerCase(), near: 'not-an-account' } }, NOW);
    expect((await openSavedCopy(SUB, binding(), some, NOW))!.lines).toEqual([{ chain: 'stellar', short: shortWalletAddress('stellar', ADDR.stellar) }]);
    expect(await sealSavedCopy(SUB, binding(), { path: PATH, addresses: { evm: '0x1234' } }, NOW)).toBeNull();
    expect(await sealSavedCopy(SUB, binding(), { path: PATH, addresses: {} }, NOW)).toBeNull();
  });
});

describe('what opens an entry', { retry: 0 }, () => {
  it('the same identity, app, scope, site, signer and derivation: the lines, the path and exact comparisons', async () => {
    const copy = (await openSavedCopy(SUB, binding(), await seal(), NOW))!;
    expect(copy.lines).toEqual([
      { chain: 'stellar', short: shortWalletAddress('stellar', ADDR.stellar) },
      { chain: 'evm', short: shortWalletAddress('evm', ADDR.evm) },
      { chain: 'near', short: shortWalletAddress('near', ADDR.near) },
    ]);
    expect(Object.isFrozen(copy) && Object.isFrozen(copy.lines) && Object.isFrozen(copy.lines[0])).toBe(true);
    // Nothing but lines and two questions: no field an address, a path or a sub could be read from.
    expect(Object.keys(copy).sort()).toEqual(['forPath', 'lines', 'matches']);
    expect(JSON.stringify(copy)).not.toContain(ADDR.near);
    expect(copy.forPath(PATH)).toBe(true);
    expect(copy.forPath(`${SCOPE}#google#someone-else#0`)).toBe(false);
    for (const chain of ['stellar', 'evm', 'near'] as const) {
      expect(copy.matches(chain, ADDR[chain])).toBe(true);
      expect(copy.matches(chain, OTHER[chain])).toBe(false);
    }
    expect(copy.matches('evm', ADDR.evm.toLowerCase())).toBe(false);
    expect(copy.matches('evm', ADDR.near)).toBe(false);
  });

  it.each([
    ['another person (sub)', { sub: '999' }],
    ['another identity key', { binding: binding({ identityKey: identityKeyHex(SCOPE, 'google', '999') }) }],
    ['another app', { binding: binding({ appId: 'app_2' }) }],
    ['another scope', { binding: binding({ scopeId: 's2' }) }],
    ['another partner site', { binding: binding({ parentOrigin: 'https://other.test' }) }],
    ['another signer', { binding: binding({ signer: 'signer-2.test' }) }],
    ['another derivation version', { binding: binding({ derivationVersion: 2 }) }],
    ['another pinned network key', { binding: binding({ ckdKeyHash: new Uint8Array(32).fill(4) }) }],
  ] as [string, { sub?: string; binding?: SavedCopyBinding }][])('%s: it does not open', async (_what, o) => {
    const r = await seal();
    expect(await openSavedCopy(o.sub ?? SUB, o.binding ?? binding(), r, NOW)).toBeNull();
  });

  it('its date is part of the seal: a changed date does not open (an old entry can’t be made young)', async () => {
    const r = await seal({ at: NOW - 100 * DAY });
    expect(await openSavedCopy(SUB, binding(), r, NOW)).toBeNull();
    expect(await openSavedCopy(SUB, binding(), { ...r, savedAtMs: NOW }, NOW)).toBeNull();
  });

  it('a look-alike address (the same short form) is not the same address', async () => {
    const copy = (await openSavedCopy(SUB, binding(), await seal(), NOW))!;
    // NEAR: 64 hex, only the first and last 4 show.
    const nearAlike = `${ADDR.near.slice(0, 30)}${ADDR.near[30] === '0' ? '1' : '0'}${ADDR.near.slice(31)}`;
    expect(shortWalletAddress('near', nearAlike)).toBe(shortWalletAddress('near', ADDR.near));
    expect(copy.matches('near', nearAlike)).toBe(false);
    // EVM: the same ends, letter case included (EIP-55 depends on the whole address, so a few tries are needed).
    const bytes = parseEvmAddress(ADDR.evm);
    let evmAlike: string | null = null;
    for (let i = 0; i < 4096 && !evmAlike; i++) {
      const b = Uint8Array.from(bytes);
      b[8] = i & 0xff;
      b[9] = i >> 8;
      const a = checksumEvmAddress(b);
      if (a !== ADDR.evm && shortWalletAddress('evm', a) === shortWalletAddress('evm', ADDR.evm)) evmAlike = a;
    }
    expect(evmAlike).not.toBeNull();
    expect(copy.matches('evm', evmAlike!)).toBe(false);
  });
});

describe('what is dropped unread', { retry: 0 }, () => {
  it('older than 90 days, or dated ahead of the clock: not even unsealed', async () => {
    expect(savedCopyFresh(NOW - SAVED_COPY_MAX_AGE_MS, NOW)).toBe(true);
    expect(savedCopyFresh(NOW - SAVED_COPY_MAX_AGE_MS - 1, NOW)).toBe(false);
    expect(savedCopyFresh(NOW + SAVED_COPY_CLOCK_LEEWAY_MS, NOW)).toBe(true);
    expect(savedCopyFresh(NOW + SAVED_COPY_CLOCK_LEEWAY_MS + 1, NOW)).toBe(false);
    const r = await seal();
    expect(await openSavedCopy(SUB, binding(), r, NOW + SAVED_COPY_MAX_AGE_MS)).not.toBeNull();
    expect(await openSavedCopy(SUB, binding(), r, NOW + SAVED_COPY_MAX_AGE_MS + 1)).toBeNull();
    expect(await openSavedCopy(SUB, binding(), r, NOW - SAVED_COPY_CLOCK_LEEWAY_MS - 1)).toBeNull();
  });

  it('a shape that is not an entry’s, an oversized one, another version', async () => {
    const r = await seal();
    for (const bad of [
      undefined,
      null,
      'text',
      [],
      {},
      { ...r, v: 2 },
      { ...r, t: 'root-pin' },
      { ...r, savedAtMs: -1 },
      { ...r, savedAtMs: 1.5 },
      { ...r, savedAtMs: '1' },
      { ...r, salt: new Uint8Array(8) },
      { ...r, salt: Array.from(r.salt) },
      { ...r, iv: new Uint8Array(16) },
      { ...r, ct: new Uint8Array(0) },
      { ...r, ct: new Uint8Array(2_049) },
      { ...r, ct: toHex(r.ct) },
      // PR 277's review: exactly the six fields, so nothing else can ride along in an entry.
      { ...r, extra: 1 },
      { ...r, note: 'x'.repeat(100_000) },
      { ...r, blob: new Uint8Array(1_000_000) },
      { ...r, sub: SUB },
      (({ iv: _iv, ...rest }) => rest)(r),
      // Re-check of PR 277: each byte field is its whole buffer (no small view carrying a large buffer into the store).
      { ...r, ct: new Uint8Array(new ArrayBuffer(1_000_000), 0, r.ct.length) },
      { ...r, ct: new Uint8Array(Uint8Array.from([0, ...r.ct]).buffer, 1) },
      { ...r, salt: new Uint8Array(new ArrayBuffer(64), 0, r.salt.length) },
      { ...r, iv: new Uint8Array(Uint8Array.from([...r.iv, 0]).buffer, 0, r.iv.length) },
      { ...r, iv: new Uint8Array(Uint8Array.from([0, ...r.iv]).buffer, 1) },
      (({ ct: _ct, ...rest }) => ({ ...rest, extra: new Uint8Array(4) }))(r),
    ]) {
      expect(parseSavedLines(bad), JSON.stringify(bad)?.slice(0, 60)).toBeNull();
      expect(await openSavedCopy(SUB, binding(), bad, NOW)).toBeNull();
    }
  });

  it('garbled bytes: a flipped bit anywhere fails the seal; never a throw', async () => {
    const r = await seal();
    for (const field of ['ct', 'iv', 'salt'] as const) {
      const bytes = Uint8Array.from(r[field]);
      bytes[0] = bytes[0]! ^ 1;
      expect(await openSavedCopy(SUB, binding(), { ...r, [field]: bytes }, NOW)).toBeNull();
    }
    expect(await openSavedCopy('', binding(), r, NOW)).toBeNull();
  });

  /** An entry sealed correctly (the right key and binding) around `body`: what someone with the profile could plant. */
  async function planted(body: unknown): Promise<SavedLinesRecord> {
    const r = await seal();
    const b = binding();
    const base = await crypto.subtle.importKey('raw', utf8(SUB), 'HKDF', false, ['deriveKey']);
    const key = await crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: Uint8Array.from(r.salt), info: utf8('hana-id/vault/saved-lines/v1') }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
    const aad = utf8(JSON.stringify(['hana-id/vault/saved-lines', 1, b.signer, b.appId, b.scopeId, b.identityKey, b.parentOrigin, b.derivationVersion, toHex(b.ckdKeyHash), r.savedAtMs]));
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: Uint8Array.from(r.iv), additionalData: aad }, key, utf8(typeof body === 'string' ? body : JSON.stringify(body))));
    return { ...r, ct };
  }

  it('a planted entry that opens must still be exactly lines and hashes: a full address, a long line, extra fields, a chain twice or out of order are refused', async () => {
    const good = JSON.parse(await plainOf(await seal())) as { pathPrint: string; printSalt: string; lines: { chain: string; short: string; print: string }[] };
    expect(await openSavedCopy(SUB, binding(), await planted(good), NOW)).not.toBeNull();
    const line = (over: Record<string, unknown>, at = 1) => ({ ...good, lines: good.lines.map((l, k) => (k === at ? { ...l, ...over } : l)) });
    for (const bad of [
      'not json',
      [],
      { ...good, extra: 1 },
      { pathPrint: good.pathPrint, printSalt: good.printSalt },
      { ...good, pathPrint: 'x' },
      { ...good, printSalt: good.printSalt.toUpperCase() },
      { ...good, lines: [] },
      { ...good, lines: 'x' },
      // A whole address where a short form belongs: never drawn.
      line({ short: ADDR.evm }),
      line({ short: `${ADDR.evm.slice(0, 8)}…${ADDR.evm.slice(-4)}` }),
      line({ short: '<b>0x3623…fE72</b>' }),
      line({ chain: 'btc' }),
      line({ print: 'zz' }),
      line({ address: ADDR.evm }),
      { ...good, lines: [good.lines[1], good.lines[0], good.lines[2]] },
      { ...good, lines: [good.lines[0], good.lines[0]] },
      { ...good, lines: [...good.lines, good.lines[2]] },
    ]) {
      expect(await openSavedCopy(SUB, binding(), await planted(bad), NOW), JSON.stringify(bad).slice(0, 80)).toBeNull();
    }
  });

  it('a planted entry with a true hash but another short form never matches the true address (both are compared)', async () => {
    const good = JSON.parse(await plainOf(await seal())) as { pathPrint: string; printSalt: string; lines: { chain: string; short: string; print: string }[] };
    const wrongShort = { ...good, lines: good.lines.map((l) => (l.chain === 'evm' ? { ...l, short: shortWalletAddress('evm', OTHER.evm) } : l)) };
    const copy = (await openSavedCopy(SUB, binding(), await planted(wrongShort), NOW))!;
    expect(copy.lines[1]).toEqual({ chain: 'evm', short: shortWalletAddress('evm', OTHER.evm) });
    expect(copy.matches('evm', ADDR.evm)).toBe(false);
    expect(copy.matches('evm', OTHER.evm)).toBe(false);
    expect(copy.matches('stellar', ADDR.stellar)).toBe(true);
  });
});

describe('the store: read, write, the housekeeping, forgetting', { retry: 0 }, () => {
  function world(o: { enabled?: boolean; origin?: string | null; appId?: string } = {}) {
    const idb = new IDBFactory();
    const state = { now: NOW, enabled: o.enabled ?? true, origin: o.origin === undefined ? SITE : o.origin, store: null as RecordStore | null };
    const host = (appId: string): SavedCopyHost => ({
      store: () => state.store,
      enabled: () => state.enabled,
      signer: SIGNER,
      appId,
      scopeId: SCOPE,
      parentOrigin: () => state.origin,
      derivationVersion: 1,
      ckdKeyHash: () => KEY_HASH,
      now: () => state.now,
    });
    const open = async () => {
      state.store = await openRecordStore(idb);
      return state.store;
    };
    return { state, open, copies: new SavedCopies(host(o.appId ?? APP)), other: new SavedCopies(host('app_2')) };
  }
  const who = (n: number) => ({ provider: 'google', sub: `sub-${n}` });
  const keyOf = (r: { provider: string; sub: string }, app = APP) => savedLinesKey(SIGNER, app, SCOPE, identityKeyHex(SCOPE, r.provider, r.sub));
  const keys = async (store: RecordStore) => (await store.list('')).map((e) => e.key).sort();

  it('list and deleteAll take a prefix, in one step each, and leave every other key', async () => {
    const w = world();
    const store = await w.open();
    await store.put('pin|a', { v: 1, t: 'root-pin', root: 'a'.repeat(64) });
    await store.put('own|x|1', await seal());
    await store.put('own|x|2', await seal());
    await store.put('own|y|1', await seal());
    expect((await store.list('own|x|')).map((e) => e.key)).toEqual(['own|x|1', 'own|x|2']);
    expect((await store.list('own|x|'))[0]!.value).toMatchObject({ t: 'saved-lines' });
    expect(await store.list('nothing|')).toEqual([]);
    await store.deleteAll('own|x|');
    expect(await keys(store)).toEqual(['own|y|1', 'pin|a']);
    await store.deleteAll('nothing|');
    expect(await keys(store)).toEqual(['own|y|1', 'pin|a']);
  });

  it('write then read: the same identity gets its lines; another identity nothing of them', async () => {
    const w = world();
    const store = await w.open();
    expect(await w.copies.read(ME)).toBeNull();
    expect(await w.copies.write(ME, PATH, ADDR)).toBe(true);
    expect(await keys(store)).toEqual([keyOf(ME)]);
    // The key names the identity only by its scope-bound hash: no sub, no path.
    expect(keyOf(ME)).not.toContain(SUB);
    const copy = (await w.copies.read(ME))!;
    expect(copy.lines.map((l) => l.chain)).toEqual(['stellar', 'evm', 'near']);
    expect(copy.forPath(PATH)).toBe(true);
    expect(await w.copies.read(who(2))).toBeNull();
    // Reading another identity never touches the first one's entry.
    expect(await keys(store)).toEqual([keyOf(ME)]);
  });

  it('a second write replaces the first (a fresh date)', async () => {
    const w = world();
    const store = await w.open();
    await w.copies.write(ME, PATH, ADDR);
    w.state.now = NOW + DAY;
    await w.copies.write(ME, PATH, { ...ADDR, evm: OTHER.evm });
    expect(await keys(store)).toEqual([keyOf(ME)]);
    expect(((await store.get(keyOf(ME))) as SavedLinesRecord).savedAtMs).toBe(NOW + DAY);
    expect((await w.copies.read(ME))!.matches('evm', OTHER.evm)).toBe(true);
  });

  it('an entry that does not open for this identity is deleted at its read (moved from another identity, garbled, expired)', async () => {
    const w = world();
    const store = await w.open();
    // Another identity's entry planted under this identity's key.
    await w.copies.write(who(2), PATH, ADDR);
    await store.put(keyOf(ME), (await store.get(keyOf(who(2)))) as SavedLinesRecord);
    expect(await w.copies.read(ME)).toBeNull();
    expect(await keys(store)).toEqual([keyOf(who(2))]);
    // Garbage under the key.
    await store.put(keyOf(ME), { v: 1, t: 'saved-lines', junk: true } as never);
    expect(await w.copies.read(ME)).toBeNull();
    expect(await keys(store)).toEqual([keyOf(who(2))]);
    // Too old.
    await w.copies.write(ME, PATH, ADDR);
    w.state.now = NOW + SAVED_COPY_MAX_AGE_MS + 1;
    expect(await w.copies.read(ME)).toBeNull();
    expect((await keys(store)).includes(keyOf(ME))).toBe(false);
  });

  it('an entry written from another partner site (or under another signer key) does not open here', async () => {
    const w = world();
    await w.open();
    await w.copies.write(ME, PATH, ADDR);
    w.state.origin = 'https://other.test';
    expect(await w.copies.read(ME)).toBeNull();
  });

  it('at most 5 identities per app: the sixth pushes out the oldest; another app’s entries don’t count and stay', async () => {
    const w = world();
    const store = await w.open();
    await w.other.write(who(1), PATH, ADDR);
    for (let n = 1; n <= SAVED_COPY_MAX_IDENTITIES; n++) {
      w.state.now = NOW + n * 1_000;
      await w.copies.write(who(n), PATH, ADDR);
    }
    expect((await store.list(savedLinesPrefix(SIGNER, APP, SCOPE))).length).toBe(5);
    // The first signs in again: now the newest.
    w.state.now = NOW + 10_000;
    await w.copies.write(who(1), PATH, ADDR);
    w.state.now = NOW + 11_000;
    await w.copies.write(who(6), PATH, ADDR);
    expect(await keys(store)).toEqual([keyOf(who(1)), keyOf(who(1), 'app_2'), keyOf(who(3)), keyOf(who(4)), keyOf(who(5)), keyOf(who(6))].sort());
    expect(await w.copies.read(who(2))).toBeNull();
    expect(await w.copies.read(who(6))).not.toBeNull();
  });

  it('a write sweeps expired entries of any app and malformed ones of this app; nothing else in the store is touched', async () => {
    const w = world();
    const store = await w.open();
    const pin = rootPinKey(SIGNER, APP, SCOPE, 'a'.repeat(64));
    await store.put(pin, { v: 1, t: 'root-pin', root: 'b'.repeat(64) });
    await w.copies.write(who(1), PATH, ADDR);
    await w.other.write(who(2), PATH, ADDR);
    await store.put(`${savedLinesPrefix(SIGNER, APP, SCOPE)}junk`, { v: 1, t: 'saved-lines' } as never);
    await store.put(`${savedLinesPrefix(SIGNER, 'app_2', SCOPE)}junk`, { v: 1, t: 'saved-lines' } as never);
    w.state.now = NOW + SAVED_COPY_MAX_AGE_MS + 1;
    await w.copies.write(who(3), PATH, ADDR);
    expect(await keys(store)).toEqual([keyOf(who(3)), `${savedLinesPrefix(SIGNER, 'app_2', SCOPE)}junk`, pin].sort());
  });

  it('forgetAll: every identity of this app, and only this app’s; drop: one identity', async () => {
    const w = world();
    const store = await w.open();
    const pin = rootPinKey(SIGNER, APP, SCOPE, 'a'.repeat(64));
    await store.put(pin, { v: 1, t: 'root-pin', root: 'b'.repeat(64) });
    await w.copies.write(who(1), PATH, ADDR);
    await w.copies.write(who(2), PATH, ADDR);
    await w.other.write(who(1), PATH, ADDR);
    await w.copies.drop(who(2));
    expect(await keys(store)).toEqual([keyOf(who(1)), keyOf(who(1), 'app_2'), pin].sort());
    await w.copies.forgetAll();
    expect(await keys(store)).toEqual([keyOf(who(1), 'app_2'), pin].sort());
  });

  it('forgetUpTo (D996): this app’s copies saved up to the moment, and what is not an entry; one saved after it, another app’s and everything else stay', async () => {
    const w = world();
    const store = await w.open();
    const pin = rootPinKey(SIGNER, APP, SCOPE, 'a'.repeat(64));
    await store.put(pin, { v: 1, t: 'root-pin', root: 'b'.repeat(64) });
    await w.copies.write(who(1), PATH, ADDR);
    await w.other.write(who(1), PATH, ADDR);
    w.state.now = NOW + 1000;
    await w.copies.write(who(2), PATH, ADDR);
    w.state.now = NOW + 1001;
    await w.copies.write(who(3), PATH, ADDR);
    w.state.now = NOW + 5000;
    await w.copies.write(who(4), PATH, ADDR);
    await store.put(`${keyOf(who(5))}`, { v: 1, t: 'saved-lines', nonsense: true } as never);
    await w.copies.forgetUpTo(NOW + 1000);
    expect(await keys(store)).toEqual([keyOf(who(1), 'app_2'), keyOf(who(3)), keyOf(who(4)), pin].sort());
    // Nothing that old: nothing goes. Everything that old: all of this app's.
    await w.copies.forgetUpTo(NOW);
    expect(await keys(store)).toEqual([keyOf(who(1), 'app_2'), keyOf(who(3)), keyOf(who(4)), pin].sort());
    await w.copies.forgetUpTo(NOW + 5000);
    expect(await keys(store)).toEqual([keyOf(who(1), 'app_2'), pin].sort());
    // No store: nothing, never a throw.
    await world().copies.forgetUpTo(NOW);
  });

  it('forgetUpTo deletes only the entry it read: one a sign-in wrote in its place meanwhile stays', async () => {
    const w = world();
    const real = await w.open();
    await w.copies.write(who(1), PATH, ADDR);
    // Between the listing and the delete another tab's sign-in writes a new copy under the same key.
    const newer = await seal({ at: NOW + 9000 });
    w.state.store = {
      ...real,
      deleteIf: async (key, match) => {
        await real.put(key, newer as never);
        return real.deleteIf(key, match);
      },
    };
    await w.copies.forgetUpTo(NOW + 1000);
    expect(await keys(real)).toEqual([keyOf(who(1))]);
    expect(((await real.get(keyOf(who(1)))) as { savedAtMs: number }).savedAtMs).toBe(NOW + 9000);
  });

  it('an app that keeps nothing on the device, storage that is not there, or a vault not yet connected: nothing read, nothing written, never a throw', async () => {
    const off = world({ enabled: false });
    const store = await off.open();
    expect(await off.copies.write(ME, PATH, ADDR)).toBe(false);
    expect(await off.copies.read(ME)).toBeNull();
    expect(await keys(store)).toEqual([]);
    const none = world();
    expect(await none.copies.write(ME, PATH, ADDR)).toBe(false);
    expect(await none.copies.read(ME)).toBeNull();
    await none.copies.drop(ME);
    await none.copies.forgetAll();
    const early = world({ origin: null });
    await early.open();
    expect(await early.copies.write(ME, PATH, ADDR)).toBe(false);
    expect(await early.copies.read(ME)).toBeNull();
  });

  // PR 277's review (2026-12-09): the 90 days are a deletion limit, kept by a sweep whenever the vault opens its store.
  it('sweep: expired or future-dated entries of any app and malformed ones of this app go; fresh ones all stay (no cap here); nothing else is touched', async () => {
    const w = world();
    const store = await w.open();
    const pin = rootPinKey(SIGNER, APP, SCOPE, 'a'.repeat(64));
    await store.put(pin, { v: 1, t: 'root-pin', root: 'b'.repeat(64) });
    await store.put('early|x', { v: 1, t: 'mark' } as never);
    const put = async (app: string, n: number, at: number) => store.put(keyOf(who(n), app), await seal({ sub: who(n).sub, at }));
    // Old ones of this app and of another, one dated ahead; more fresh ones than a write would keep.
    await put(APP, 1, NOW - SAVED_COPY_MAX_AGE_MS - 1);
    await put('app_2', 2, NOW - SAVED_COPY_MAX_AGE_MS - 1);
    await put('app_2', 3, NOW + SAVED_COPY_CLOCK_LEEWAY_MS + 1);
    for (let n = 10; n < 17; n++) await put(APP, n, NOW - n * 1_000);
    await put(APP, 20, NOW - SAVED_COPY_MAX_AGE_MS);
    await put('app_2', 21, NOW - DAY);
    await store.put(`${savedLinesPrefix(SIGNER, APP, SCOPE)}junk`, { v: 1, t: 'saved-lines' } as never);
    await store.put(`${savedLinesPrefix(SIGNER, 'app_2', SCOPE)}junk`, { v: 1, t: 'saved-lines' } as never);
    expect(await w.copies.any()).toBe(true);
    await w.copies.sweep();
    expect(await keys(store)).toEqual(
      [...[10, 11, 12, 13, 14, 15, 16, 20].map((n) => keyOf(who(n))), keyOf(who(21), 'app_2'), `${savedLinesPrefix(SIGNER, 'app_2', SCOPE)}junk`, pin, 'early|x'].sort(),
    );
    // Twice is the same; and the count is still a write's business.
    await w.copies.sweep();
    expect((await store.list(savedLinesPrefix(SIGNER, APP, SCOPE))).length).toBe(8);
  });

  it('sweep: also when the app’s instant sign-in is off; without a store nothing happens; one entry’s failure never rejects', async () => {
    const w = world({ enabled: false });
    await expect(w.copies.sweep()).resolves.toBeUndefined();
    expect(await w.copies.any()).toBe(false);
    const store = await w.open();
    await store.put(keyOf(who(1)), await seal({ sub: who(1).sub, at: NOW - SAVED_COPY_MAX_AGE_MS - 1 }));
    await store.put(keyOf(who(2)), await seal({ sub: who(2).sub, at: NOW - SAVED_COPY_MAX_AGE_MS - 1 }));
    w.state.store = { ...store, deleteIf: (key, same) => (key === keyOf(who(1)) ? Promise.reject(new Error('blocked')) : store.deleteIf(key, same)) };
    await expect(w.copies.sweep()).resolves.toBeUndefined();
    expect(await keys(store)).toEqual([keyOf(who(1))]);
    w.state.store = store;
    await w.copies.sweep();
    expect(await keys(store)).toEqual([]);
    expect(await w.copies.any()).toBe(false);
  });

  it('entries planted with a date ahead (inside the clock leeway) can’t push out the entry just written: it always stays', async () => {
    const w = world();
    const store = await w.open();
    // Someone with the profile plants more entries than the cap, each dated as far ahead as an entry may be.
    for (let n = 1; n <= SAVED_COPY_MAX_IDENTITIES + 2; n++) await store.put(keyOf(who(n)), await seal({ sub: who(n).sub, at: NOW + SAVED_COPY_CLOCK_LEEWAY_MS - n }));
    expect(await w.copies.write(who(50), PATH, ADDR)).toBe(true);
    const mine = (await store.list(savedLinesPrefix(SIGNER, APP, SCOPE))).map((e) => e.key);
    expect(mine).toContain(keyOf(who(50)));
    expect(mine.length).toBe(SAVED_COPY_MAX_IDENTITIES);
    expect((await w.copies.read(who(50)))?.lines.length).toBe(3);
    // And a second real sign-in keeps both real entries' owner able to read the newest one.
    w.state.now = NOW + 1_000;
    expect(await w.copies.write(who(51), PATH, ADDR)).toBe(true);
    expect((await w.copies.read(who(51)))?.lines.length).toBe(3);
    // Once the clock passes them they count as ordinary entries; ones dated beyond the leeway are swept.
    await store.put(keyOf(who(60)), await seal({ sub: who(60).sub, at: w.state.now + SAVED_COPY_CLOCK_LEEWAY_MS + 1 }));
    await w.copies.sweep();
    expect((await store.list(savedLinesPrefix(SIGNER, APP, SCOPE))).map((e) => e.key)).not.toContain(keyOf(who(60)));
  });

  it('two tabs, the same identity: one tab’s drop landing after the other’s write removes the entry (the safe side: no line next time), and the next write restores it', async () => {
    const w = world();
    const store = await w.open();
    // The second tab: its own object over the same browser store.
    const tabB = world();
    tabB.state.store = store;
    await w.other.write(who(1), PATH, ADDR);
    await w.copies.write(ME, PATH, ADDR);
    // Tab A read that entry for its sign-in and found it wrong; tab B finishes a sign-in first and writes a fresh one.
    expect(await w.copies.read(ME)).not.toBeNull();
    tabB.state.now = NOW + 5_000;
    expect(await tabB.copies.write(ME, PATH, ADDR)).toBe(true);
    await w.copies.drop(ME);
    // Gone for both tabs: nothing is shown early at the next sign-in. Nothing else is touched.
    expect(await tabB.copies.read(ME)).toBeNull();
    expect(await keys(store)).toEqual([keyOf(who(1), 'app_2')]);
    // The next full sign-in, in either tab, writes it again.
    tabB.state.now = NOW + 10_000;
    expect(await tabB.copies.write(ME, PATH, ADDR)).toBe(true);
    expect((await w.copies.read(ME))?.lines.length).toBe(3);
  });

  it('a write is not made once its sign-in is no longer the live one (asked just before the write)', async () => {
    const w = world();
    const store = await w.open();
    expect(await w.copies.write(ME, PATH, ADDR, () => false)).toBe(false);
    expect(await keys(store)).toEqual([]);
  });

  it('a store that fails: the read and the write reject (their callers treat that as no copy); a failing tidy never fails the write', async () => {
    const w = world();
    const real = await w.open();
    w.state.store = { ...real, get: () => Promise.reject(new Error('blocked')), put: () => Promise.reject(new Error('quota')) };
    await expect(w.copies.read(ME)).rejects.toThrow('blocked');
    await expect(w.copies.write(ME, PATH, ADDR)).rejects.toThrow('quota');
    w.state.store = { ...real, list: () => Promise.reject(new Error('blocked')) };
    expect(await w.copies.write(ME, PATH, ADDR)).toBe(true);
  });
});
