// D982 piece 4a: instant sign-in's early check (vault/early-check.ts) and its wire shapes (vault/early-wire.ts), on
// their own: two fake providers and a fake lookup. Every refusal ends in "no result"; only both providers agreeing
// with the recomputed entry lets an address through. Fail-closed checks: never retried. Step 0 (2026-12-09): no display
// deadline, a lookup the check never aborts, and one more try of a provider read that failed.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { FINGERPRINT_CHAINS } from '@hana-id/core/wallet-fingerprint';
import type { ViewRead } from '../../src/path-check.ts';
import { EARLY_CHECK_TIMEOUT_MS, EARLY_LOOKUP_TIMEOUT_MS, type EarlyCheckInput, retryOnce, runEarlyCheck, sharedViews } from '../../src/vault/early-check.ts';
import { EARLY_CHECK_FIELD, type EarlyLookupAnswer, earlySwitches, fingerprintsViewArgs, parseConfirmAnswer, parseFingerprintsView, parseLookupAnswer } from '../../src/vault/early-wire.ts';
import { loginPath } from '../../src/vault/login.ts';
import type { Timers } from '../../src/vault/runtime.ts';
import { ADDR, ME, OTHER, ROOT, SCOPE, SIGNER, World, hexOf, keyOf, lookupAnswer, pathOf, provider, saltOf } from './early-fixtures.ts';

function setup(o: { answer?: EarlyLookupAnswer | null | (() => Promise<EarlyLookupAnswer | null>); pin?: string | null | 'unknown'; world?: World } = {}) {
  const world = o.world ?? new World();
  const p = provider(world);
  const s = provider(world);
  let lookups = 0;
  const answer = o.answer === undefined ? lookupAnswer(pathOf(ME)) : o.answer;
  const input: EarlyCheckInput = {
    scopeId: SCOPE,
    signer: SIGNER,
    self: ME,
    views: { primary: p.read, second: s.read },
    lookup: async () => {
      lookups += 1;
      return typeof answer === 'function' ? answer() : answer;
    },
    pinnedRoot: async () => o.pin ?? null,
  };
  return { world, p, s, input, lookups: () => lookups };
}

describe('the early check', { retry: 0 }, () => {
  it('own path: both providers hold each recomputed entry: every chain passes, with its record state', async () => {
    const { world, p, s, input } = setup({ answer: lookupAnswer(pathOf(ME), { state: 'on_chain' }) });
    world.record(pathOf(ME));
    const r = await runEarlyCheck(input);
    expect(r).toEqual({ kind: 'found', path: pathOf(ME), generation: 1, member: false, pinNamesRoot: true, memberPinRule: false, chains: FINGERPRINT_CHAINS.map((chain) => ({ chain, address: ADDR[chain], state: 'on_chain' })) });
    // One read per provider, method and argument: confirmPath's reads are the check's own (shared), never a second request.
    for (const v of [p, s]) expect(v.calls.sort()).toEqual([`get_identity:${ME.provider}|${ME.sub}`, `get_wallet_fingerprints:${pathOf(ME)}`]);
  });

  it('the path it names is the sign-in path for key index 0', () => {
    expect(pathOf(ME)).toBe(loginPath(SCOPE, 'google', ME.sub, 0));
  });

  it('no second provider: no result and no request', async () => {
    const { input, lookups } = setup();
    expect(await runEarlyCheck({ ...input, views: null })).toEqual({ kind: 'none', why: 'no_second_provider' });
    expect(lookups()).toBe(0);
  });

  it('one provider unreachable, malformed or answering another identity: no result (never one provider alone)', async () => {
    for (const spoil of [
      (v: ReturnType<typeof provider>) => (v.down = true),
      (v: ReturnType<typeof provider>) => (v.lie = (m) => (m === 'get_identity' ? { nonsense: 1 } : undefined)),
      (v: ReturnType<typeof provider>) => (v.lie = (m) => (m === 'get_identity' ? { key: keyOf(ROOT), status: 'own', opened: true, account_epoch: 0 } : undefined)),
    ]) {
      for (const which of ['p', 's'] as const) {
        const t = setup();
        t.world.record(pathOf(ME));
        spoil(t[which]);
        const r = await runEarlyCheck(t.input);
        expect(r.kind).toBe('none');
      }
    }
  });

  it('the providers disagree about the identity (member on one, own on the other): no result', async () => {
    const t = setup();
    t.world.record(pathOf(ME));
    t.s.lie = (m) => (m === 'get_identity' ? { key: keyOf(ME), status: 'member', opened: true, root: ROOT, effective_at_ms: 5, account_epoch: 1 } : undefined);
    expect(await runEarlyCheck(t.input)).toEqual({ kind: 'none', why: 'path_unconfirmed' });
  });

  it('a pending member: no result', async () => {
    const t = setup();
    t.world.member(ME, ROOT, 'pending');
    expect(await runEarlyCheck(t.input)).toEqual({ kind: 'none', why: 'pending_member' });
  });

  it('first-ever sign-in: an own path both providers say was never opened is "new" (no address)', async () => {
    const t = setup();
    t.world.own(ME, false);
    expect(await runEarlyCheck(t.input)).toEqual({ kind: 'new', path: pathOf(ME) });
  });

  it('"opened" on only one provider: not "new" (the record decides, and there is none here)', async () => {
    const t = setup({ answer: { known: false } });
    t.world.own(ME, false);
    t.s.lie = (m) => (m === 'get_identity' ? { key: keyOf(ME), status: 'own', opened: true, account_epoch: 0 } : undefined);
    expect((await runEarlyCheck(t.input)).kind).toBe('none');
  });

  it('the lookup failing, unknown, or naming another path or generation: no result', async () => {
    for (const [answer, why] of [
      [null, 'lookup_failed'],
      [{ known: false }, 'lookup_unknown'],
      [lookupAnswer(pathOf(ROOT)), 'path_differs'],
      [lookupAnswer(pathOf(ME), { generation: 2 }), 'generation_differs'],
    ] as const) {
      const t = setup({ answer: answer as EarlyLookupAnswer | null });
      t.world.record(pathOf(ME));
      expect(await runEarlyCheck(t.input)).toEqual({ kind: 'none', why });
    }
  });

  it('a lookup that throws: no result, never a rejection', async () => {
    const t = setup({ answer: () => Promise.reject(new Error('network')) });
    t.world.record(pathOf(ME));
    expect(await runEarlyCheck(t.input)).toEqual({ kind: 'none', why: 'lookup_failed' });
  });

  it('a lookup address that does not hash to the chain entry (another address, another salt): that chain is left out', async () => {
    const t = setup({ answer: lookupAnswer(pathOf(ME), { addresses: { ...ADDR, evm: OTHER.evm } }) });
    t.world.record(pathOf(ME));
    const r = await runEarlyCheck(t.input);
    expect(r.kind === 'found' && r.chains.map((c) => c.chain)).toEqual(['stellar', 'near']);
    const salted = lookupAnswer(pathOf(ME));
    salted.entries[0]!.salt = new Uint8Array(32).fill(0xee);
    const t2 = setup({ answer: salted });
    t2.world.record(pathOf(ME));
    const r2 = await runEarlyCheck(t2.input);
    expect(r2.kind === 'found' && r2.chains.map((c) => c.chain)).toEqual(['evm', 'near']);
  });

  it('one provider with another entry for a chain (or none): that chain is left out; none left: no result', async () => {
    const t = setup();
    t.world.record(pathOf(ME));
    const honest = t.world.prints.get(pathOf(ME))!;
    t.s.lie = (m) => (m === 'get_wallet_fingerprints' ? { generation: 1, entries: honest.entries.map((e) => (e.chain === 'near' ? { chain: 'near', entry: new Array(32).fill(1) } : e)) } : undefined);
    const r = await runEarlyCheck(t.input);
    expect(r.kind === 'found' && r.chains.map((c) => c.chain)).toEqual(['stellar', 'evm']);
    const t2 = setup();
    t2.world.record(pathOf(ME));
    t2.p.lie = (m) => (m === 'get_wallet_fingerprints' ? { generation: 1, entries: [] } : undefined);
    expect(await runEarlyCheck(t2.input)).toEqual({ kind: 'none', why: 'no_chain_passed' });
  });

  it('a fingerprint view that is malformed or of another generation on either provider: no result', async () => {
    for (const bad of [{ generation: 1, entries: [{ chain: 'evm', entry: [1, 2] }] }, { generation: 0, entries: [] }, 'x', { generation: 2, entries: [] }]) {
      const t = setup();
      t.world.record(pathOf(ME));
      t.p.lie = (m) => (m === 'get_wallet_fingerprints' ? bad : undefined);
      expect((await runEarlyCheck(t.input)).kind).toBe('none');
    }
  });

  it('a fingerprint read that fails on one provider, every time: no result (one more try, then none)', async () => {
    const t = setup();
    t.world.record(pathOf(ME));
    t.s.lie = (m) => {
      if (m === 'get_wallet_fingerprints') throw new Error('down');
      return undefined;
    };
    expect(await runEarlyCheck(t.input)).toEqual({ kind: 'none', why: 'view_unread' });
    // Tried twice on that provider, never on the other in its place.
    expect(t.s.calls.filter((c) => c.startsWith('get_wallet_fingerprints')).length).toBe(2);
    expect(t.p.calls.filter((c) => c.startsWith('get_wallet_fingerprints')).length).toBe(1);
  });

  it('step 0: a provider read that fails once (the identity or the entries, either provider) is made once more, and the check passes', async () => {
    for (const method of ['get_identity', 'get_wallet_fingerprints']) {
      for (const which of ['p', 's'] as const) {
        const t = setup({ answer: lookupAnswer(pathOf(ME), { state: 'on_chain' }) });
        t.world.record(pathOf(ME));
        let failed = 0;
        t[which].lie = (m) => {
          if (m === method && failed === 0) {
            failed += 1;
            throw new Error('a 503 from the provider');
          }
          return undefined;
        };
        const r = await runEarlyCheck(t.input);
        expect(r.kind === 'found' && r.chains.map((c) => c.chain)).toEqual([...FINGERPRINT_CHAINS]);
        expect(t[which].calls.filter((c) => c.startsWith(method)).length).toBe(2);
      }
    }
  });

  it('step 0: a malformed answer is not a failed read: not retried, no result', async () => {
    const t = setup();
    t.world.record(pathOf(ME));
    t.s.lie = (m) => (m === 'get_identity' ? { nonsense: 1 } : undefined);
    expect((await runEarlyCheck(t.input)).kind).toBe('none');
    expect(t.s.calls.filter((c) => c.startsWith('get_identity')).length).toBe(1);
  });

  it('a member: the root path, confirmed on both providers; the pin decides `pinNamesRoot`', async () => {
    for (const [pin, names] of [
      [keyOf(ROOT), true],
      [null, false],
      ['unknown', false],
      [keyOf(ME), false],
    ] as const) {
      const t = setup({ answer: lookupAnswer(pathOf(ROOT), { memberPinRule: true }), pin });
      t.world.member(ME, ROOT);
      t.world.record(pathOf(ROOT));
      const r = await runEarlyCheck(t.input);
      expect(r).toMatchObject({ kind: 'found', path: pathOf(ROOT), member: true, pinNamesRoot: names, memberPinRule: true });
      expect(t.s.calls).toContain(`get_identity:${ROOT.provider}|${ROOT.sub}`);
      expect(t.s.calls).toContain(`get_wallet_fingerprints:${pathOf(ROOT)}`);
    }
  });

  it('a member whose root is not an account root on one provider: no result', async () => {
    const t = setup({ answer: lookupAnswer(pathOf(ROOT)) });
    t.world.member(ME, ROOT);
    t.world.record(pathOf(ROOT));
    t.s.lie = (m, a) => (m === 'get_identity' && a.sub === ROOT.sub ? { key: keyOf(ROOT), status: 'member', opened: true, root: ME, effective_at_ms: 1, account_epoch: 1 } : undefined);
    expect(await runEarlyCheck(t.input)).toEqual({ kind: 'none', why: 'path_unconfirmed' });
  });

  it('a member: a lookup naming the member’s own path (not the root’s) is refused', async () => {
    const t = setup({ answer: lookupAnswer(pathOf(ME)) });
    t.world.member(ME, ROOT);
    t.world.record(pathOf(ME));
    expect(await runEarlyCheck(t.input)).toEqual({ kind: 'none', why: 'path_differs' });
  });

  it('zeroes every salt the lookup gave, used or not', async () => {
    const used = lookupAnswer(pathOf(ME));
    const t = setup({ answer: used });
    t.world.record(pathOf(ME));
    await runEarlyCheck(t.input);
    for (const e of used.known ? used.entries : []) expect(e.salt.every((b) => b === 0)).toBe(true);
    const unused = lookupAnswer(pathOf(ME));
    const t2 = setup({ answer: unused });
    t2.p.down = true;
    await runEarlyCheck(t2.input);
    await new Promise((r) => setTimeout(r, 5));
    for (const e of unused.known ? unused.entries : []) expect(e.salt.every((b) => b === 0)).toBe(true);
  });
});

/** Timers a test fires by hand. */
function handTimers() {
  const pending = new Map<number, { ms: number; fn: () => void }>();
  let seq = 0;
  const timers: Timers = {
    setTimeout: (fn, ms) => {
      pending.set(++seq, { ms, fn });
      return seq;
    },
    clearTimeout: (h) => void pending.delete(h as number),
  };
  const fire = (ms: number) => {
    for (const [id, t] of [...pending]) {
      if (t.ms === ms) {
        pending.delete(id);
        t.fn();
      }
    }
  };
  return { timers, fire, pending };
}

describe('the early check’s time limits', { retry: 0 }, () => {
  it('step 0: the limits are no display deadline: 15 s each (they were 1 s and 2.5 s)', () => {
    expect(EARLY_LOOKUP_TIMEOUT_MS).toBe(15_000);
    expect(EARLY_CHECK_TIMEOUT_MS).toBe(15_000);
  });

  it('step 0: a lookup slower than the old 1 s limit is waited for and used (no timer fired)', async () => {
    const h = handTimers();
    let answer!: (a: EarlyLookupAnswer) => void;
    const t = setup();
    t.world.record(pathOf(ME));
    let done = false;
    const run = runEarlyCheck({ ...t.input, timers: h.timers, lookup: () => new Promise((r) => (answer = r)) });
    void run.then(() => (done = true));
    // Long past any old limit in real time; only the 15 s timers are pending, and none fires.
    await new Promise((r) => setTimeout(r, 1_200));
    expect(done).toBe(false);
    expect([...h.pending.values()].every((p) => p.ms === EARLY_CHECK_TIMEOUT_MS || p.ms === EARLY_LOOKUP_TIMEOUT_MS)).toBe(true);
    answer(lookupAnswer(pathOf(ME)));
    expect((await run).kind).toBe('found');
  });

  it('a lookup that never answers: no result at EARLY_LOOKUP_TIMEOUT_MS; a late answer is dropped and zeroed', async () => {
    const h = handTimers();
    let answer!: (a: EarlyLookupAnswer) => void;
    const late = lookupAnswer(pathOf(ME));
    const t = setup();
    t.world.record(pathOf(ME));
    const run = runEarlyCheck({ ...t.input, timers: h.timers, lookup: () => new Promise((r) => (answer = r)) });
    await new Promise((r) => setTimeout(r, 5));
    h.fire(EARLY_LOOKUP_TIMEOUT_MS);
    // The check's outer bound is the same 15 s: either ends it, with no result.
    expect((await run).kind).toBe('none');
    answer(late);
    await new Promise((r) => setTimeout(r, 5));
    for (const e of late.known ? late.entries : []) expect(e.salt.every((b) => b === 0)).toBe(true);
  });

  it('a provider that never answers: no result at EARLY_CHECK_TIMEOUT_MS', async () => {
    const h = handTimers();
    const t = setup();
    t.s.hang = true;
    const run = runEarlyCheck({ ...t.input, timers: h.timers });
    await new Promise((r) => setTimeout(r, 5));
    h.fire(EARLY_CHECK_TIMEOUT_MS);
    expect(await run).toEqual({ kind: 'none', why: 'timeout' });
    expect(h.pending.size).toBe(0);
  });

  it('the sign-in ending stops the check at once', async () => {
    const h = handTimers();
    const t = setup();
    t.s.hang = true;
    const ctl = new AbortController();
    const run = runEarlyCheck({ ...t.input, timers: h.timers, signal: ctl.signal });
    ctl.abort();
    expect(await run).toEqual({ kind: 'none', why: 'timeout' });
  });
});

describe('the "unverified record" report (the alerts piece)', { retry: 0 }, () => {
  /** The check with a recorder for `unverified`. */
  function reporting(o: Parameters<typeof setup>[0] = {}) {
    const t = setup(o);
    const told: string[][] = [];
    t.input.unverified = (chains) => void told.push([...chains]);
    return { ...t, told };
  }

  it('a served record (another address or another salt) both providers contradict, alike: those chains, in the fixed order, told once; the others still pass', async () => {
    const answer = lookupAnswer(pathOf(ME), { addresses: { ...ADDR, near: OTHER.near } });
    answer.entries[0]!.salt = new Uint8Array(32).fill(0xee);
    const t = reporting({ answer });
    t.world.record(pathOf(ME));
    const r = await runEarlyCheck(t.input);
    expect(r.kind === 'found' && r.chains.map((c) => c.chain)).toEqual(['evm']);
    expect(t.told).toEqual([['stellar', 'near']]);
  });

  it('told even when no chain is left (the check has no result)', async () => {
    const t = reporting({ answer: lookupAnswer(pathOf(ME), { addresses: OTHER }) });
    t.world.record(pathOf(ME));
    expect(await runEarlyCheck(t.input)).toEqual({ kind: 'none', why: 'no_chain_passed' });
    expect(t.told).toEqual([[...FINGERPRINT_CHAINS]]);
  });

  it('never when every record passes, when the providers disagree, or when one has no entry for the chain (not the API’s copy at fault)', async () => {
    const ok = reporting();
    ok.world.record(pathOf(ME));
    await runEarlyCheck(ok.input);
    expect(ok.told).toEqual([]);
    // The second provider has another entry for EVM, and none for NEAR; the served EVM and NEAR records are wrong too.
    const t = reporting({ answer: lookupAnswer(pathOf(ME), { addresses: { ...ADDR, evm: OTHER.evm, near: OTHER.near } }) });
    t.world.record(pathOf(ME));
    const honest = t.world.prints.get(pathOf(ME))!;
    t.s.lie = (m) => (m === 'get_wallet_fingerprints' ? { generation: 1, entries: honest.entries.filter((e) => e.chain !== 'near').map((e) => (e.chain === 'evm' ? { chain: 'evm', entry: new Array(32).fill(1) } : e)) } : undefined);
    const r = await runEarlyCheck(t.input);
    expect(r.kind === 'found' && r.chains.map((c) => c.chain)).toEqual(['stellar']);
    expect(t.told).toEqual([]);
  });

  it('never for a check that stopped before its answers came (its salts are zeroed then): a late provider answer tells nothing', async () => {
    const h = handTimers();
    const t = reporting();
    t.world.record(pathOf(ME));
    let release!: (v: unknown) => void;
    const held = new Promise((r) => (release = r));
    const honest = () => t.world.prints.get(pathOf(ME))!;
    t.s.lie = (m) => (m === 'get_wallet_fingerprints' ? held : undefined);
    const run = runEarlyCheck({ ...t.input, timers: h.timers });
    await new Promise((r) => setTimeout(r, 5));
    h.fire(EARLY_CHECK_TIMEOUT_MS);
    expect(await run).toEqual({ kind: 'none', why: 'timeout' });
    release(honest());
    await new Promise((r) => setTimeout(r, 5));
    expect(t.told).toEqual([]);
  });

  it('never when the lookup names another path or generation, even with both providers agreeing and its records wrong', async () => {
    for (const [answer, why] of [
      [lookupAnswer(pathOf(ROOT), { addresses: OTHER }), 'path_differs'],
      [lookupAnswer(pathOf(ME), { generation: 2, addresses: OTHER }), 'generation_differs'],
    ] as const) {
      const t = reporting({ answer });
      t.world.record(pathOf(ME));
      expect(await runEarlyCheck(t.input)).toEqual({ kind: 'none', why });
      expect(t.told).toEqual([]);
    }
  });

  it('a member: a bad served record of the root’s wallet, which both providers contradict, is told', async () => {
    const t = reporting({ answer: lookupAnswer(pathOf(ROOT), { addresses: { ...ADDR, stellar: OTHER.stellar } }), pin: keyOf(ROOT) });
    t.world.member(ME, ROOT);
    t.world.record(pathOf(ROOT));
    const r = await runEarlyCheck(t.input);
    expect(r).toMatchObject({ kind: 'found', path: pathOf(ROOT), member: true });
    expect(r.kind === 'found' && r.chains.map((c) => c.chain)).toEqual(['evm', 'near']);
    expect(t.told).toEqual([['stellar']]);
  });

  it('a report that throws never touches the check', async () => {
    const t = setup({ answer: lookupAnswer(pathOf(ME), { addresses: { ...ADDR, evm: OTHER.evm } }) });
    t.world.record(pathOf(ME));
    t.input.unverified = () => {
      throw new Error('boom');
    };
    const r = await runEarlyCheck(t.input);
    expect(r.kind === 'found' && r.chains.map((c) => c.chain)).toEqual(['stellar', 'near']);
  });
});

describe('sharedViews', { retry: 0 }, () => {
  it('step 0: a failure is forgotten once settled (a later ask reads again); `retryOnce` makes one more request, no more', async () => {
    let n = 0;
    let fail = 1;
    const read: ViewRead = async () => {
      n += 1;
      if (fail-- > 0) throw new Error('x');
      return n;
    };
    const v = sharedViews({ primary: read, second: read });
    await expect(v.primary('get_identity', { a: 1 })).rejects.toThrow('x');
    expect(await v.primary('get_identity', { a: 1 })).toBe(2);
    expect(await v.primary('get_identity', { a: 1 })).toBe(2);
    let m = 0;
    const flaky: ViewRead = async () => {
      m += 1;
      throw new Error('down');
    };
    const r = retryOnce(sharedViews({ primary: flaky, second: flaky }));
    await expect(r.primary('get_identity', {})).rejects.toThrow('down');
    expect(m).toBe(2);
  });

  it('one request per provider, method and arguments; a failure is shared, never unhandled', async () => {
    let n = 0;
    const read: ViewRead = async (m) => {
      n += 1;
      if (m === 'bad') throw new Error('x');
      return n;
    };
    const v = sharedViews({ primary: read, second: read });
    const first = v.primary('get_identity', { a: 1 });
    const second = v.primary('get_identity', { a: 1 });
    expect(await first).toBe(await second);
    await v.second('get_identity', { a: 1 });
    await v.primary('get_identity', { a: 2 });
    expect(n).toBe(3);
    v.primary('bad', {});
    await expect(v.primary('bad', {})).rejects.toThrow('x');
  });
});

describe('the wire shapes', () => {
  it('the switches: `instantSignin` runs the check; the page needs `earlyAddresses` too; only `true` counts', () => {
    expect(EARLY_CHECK_FIELD).toBe('instantSignin');
    const on = (v: unknown) => earlySwitches(v);
    // The API's two answers (apps/api/src/handlers.ts): the env's switch alone; the env's and the app's.
    expect(on({ instantSignin: true })).toEqual({ check: true, page: false });
    expect(on({ instantSignin: true, earlyAddresses: true })).toEqual({ check: true, page: true });
    // `earlyAddresses` without the env's switch: an answer the API never sends: off.
    for (const env of [undefined, false, 'true', 1, null]) expect(on({ instantSignin: env, earlyAddresses: true })).toEqual({ check: false, page: false });
    for (const v of [{}, { earlyAddresses: true }, { earlyCheck: true }, { instantSignin: 'true' }, { instantSignin: 1 }, null, undefined, []]) {
      expect(on(v)).toEqual({ check: false, page: false });
    }
    expect(on({ instantSignin: true, earlyAddresses: 'true' })).toEqual({ check: true, page: false });
  });

  it('the field is the one the API sends on GET /v1/app', () => {
    const handlers = readFileSync(new URL('../../../../apps/api/src/handlers.ts', import.meta.url), 'utf8');
    expect(handlers).toContain(`...(${EARLY_CHECK_FIELD} ? { ${EARLY_CHECK_FIELD} } : {})`);
    expect(handlers).toContain('...(earlyAddresses ? { earlyAddresses } : {})');
  });

  it('the lookup answer: both forms; anything else refused whole', () => {
    expect(parseLookupAnswer({ known: false, requestId: 'r' })).toEqual({ known: false });
    const good = { known: true, path: pathOf(ME), generation: 1, memberPinRule: false, entries: FINGERPRINT_CHAINS.map((chain) => ({ chain, address: ADDR[chain], salt: hexOf(saltOf(chain)), state: 'confirmed' })) };
    const parsed = parseLookupAnswer(good);
    expect(parsed?.known && parsed.entries.map((e) => [e.chain, e.address, hexOf(e.salt), e.state])).toEqual(good.entries.map((e) => [e.chain, e.address, e.salt, e.state]));
    const bad: unknown[] = [
      null,
      { known: 'yes' },
      { ...good, path: '' },
      { ...good, generation: 0 },
      { ...good, generation: 1.5 },
      { ...good, memberPinRule: 'no' },
      { ...good, entries: 'x' },
      { ...good, entries: [...good.entries, good.entries[0]] },
      { ...good, entries: [good.entries[1], good.entries[0]] },
      { ...good, entries: [{ ...good.entries[0], chain: 'btc' }] },
      { ...good, entries: [{ ...good.entries[1], address: ADDR.evm.toLowerCase() }] },
      { ...good, entries: [{ ...good.entries[0], salt: 'AB'.repeat(32) }] },
      { ...good, entries: [{ ...good.entries[0], salt: 'ab'.repeat(31) }] },
      { ...good, entries: [{ ...good.entries[0], state: 'written' }] },
    ];
    for (const b of bad) expect(parseLookupAnswer(b)).toBeNull();
  });

  it('the fingerprint view: 32-byte entries, each chain once; an unknown chain skipped', () => {
    const e = new Array(32).fill(3);
    expect(parseFingerprintsView({ generation: 2, entries: [{ chain: 'evm', entry: e }, { chain: 'btc', entry: e }] })?.entries).toEqual(new Map([['evm', Uint8Array.from(e)]]));
    for (const b of [{ generation: 1, entries: [{ chain: 'evm', entry: e }, { chain: 'evm', entry: e }] }, { generation: 1, entries: [{ chain: 'evm', entry: [...e, 1] }] }, { generation: 1, entries: [{ chain: 'evm', entry: [...e.slice(1), 256] }] }, { generation: -1, entries: [] }, { entries: [] }]) {
      expect(parseFingerprintsView(b)).toBeNull();
    }
    expect(fingerprintsViewArgs('p')).toEqual({ path: 'p', derivation_version: 1 });
  });

  it('the confirm answer: a list of chains', () => {
    expect(parseConfirmAnswer({ confirmed: ['evm'] })).toEqual(['evm']);
    expect(parseConfirmAnswer({ confirmed: ['btc'] })).toBeNull();
    expect(parseConfirmAnswer({})).toBeNull();
  });
});
