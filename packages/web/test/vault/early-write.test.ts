// D982 piece 4c: the vault's record write (early-write.ts), its wire shapes (early-wire.ts) and the write plan the early
// part gives it (early-signin.ts `writePlan`). The whole sign-in is in early-login.test.ts.
import { ed25519 } from '@noble/curves/ed25519';
import { describe, expect, it } from 'vitest';
import { FINGERPRINT_CHAINS, type FingerprintChain, verifyWalletFingerprintWrite, verifyWalletWithdraw, walletFingerprint } from '@hana-id/core/wallet-fingerprint';
import { type EarlyWriteSession, EarlyWriter, planEntries } from '../../src/vault/early-write.ts';
import { FINGERPRINT_WRITE_ENDPOINT, parseRecordFingerprints } from '../../src/vault/early-wire.ts';
import { ADDR, ME, OTHER, SCOPE, SIGNER, hexOf, pathOf, saltOf } from './early-fixtures.ts';

const PATH = pathOf(ME);
const SEED = new Uint8Array(32).fill(5);
const PK = ed25519.getPublicKey(SEED);

const pendingRow = (chain: FingerprintChain, address = ADDR[chain]) => ({ chain, address, state: 'pending', salt: hexOf(saltOf(chain)) });
const answerOf = (fingerprints: Record<string, unknown>[]) => ({ recorded: true, fingerprints, requestId: 'rq' });
const allPending = () => answerOf(FINGERPRINT_CHAINS.map((c) => pendingRow(c)));

function session(o: Partial<EarlyWriteSession> = {}): EarlyWriteSession {
  return {
    envName: 'env-test',
    signer: SIGNER,
    appId: 'app_1',
    scopeId: SCOPE,
    path: PATH,
    sessionPublicKey: PK,
    addresses: ADDR,
    sign: async (m) => ed25519.sign(m, SEED),
    now: () => 1_000_000,
    ...o,
  };
}

function writer(o: { plan?: { path: string; skip: readonly FingerprintChain[] }; s?: Partial<EarlyWriteSession>; live?: () => boolean; write?: (b: Record<string, unknown>) => Promise<Record<string, unknown>>; withdraw?: (b: Record<string, unknown>) => Promise<Record<string, unknown>>; writing?: (chains: readonly FingerprintChain[]) => void } = {}) {
  const calls: { route: string; body: Record<string, unknown> }[] = [];
  const works: Promise<unknown>[] = [];
  const w = new EarlyWriter(o.plan ?? { path: PATH, skip: [] }, session(o.s), {
    api: {
      earlyWrite: async (body) => {
        calls.push({ route: 'write', body: body as unknown as Record<string, unknown> });
        return o.write ? o.write(body as unknown as Record<string, unknown>) : { fingerprints: [] };
      },
      earlyWithdraw: async (body) => {
        calls.push({ route: 'withdraw', body: body as unknown as Record<string, unknown> });
        return o.withdraw ? o.withdraw(body as unknown as Record<string, unknown>) : { reported: true };
      },
    },
    live: o.live ?? (() => true),
    track: (p) => void works.push(p),
    ...(o.writing ? { writing: o.writing } : {}),
  });
  const idle = async () => {
    for (;;) {
      const n = works.length;
      await Promise.allSettled(works);
      await new Promise((r) => setTimeout(r, 0));
      if (works.length === n) return;
    }
  };
  return { w, calls, idle, works };
}

const writeInput = (entries: { chain: FingerprintChain; entry: number[] }[]) => ({ signer: SIGNER, path: PATH, generation: 1, derivationVersion: 1, entries: entries.map((e) => ({ chain: e.chain, entry: Uint8Array.from(e.entry) })) });

describe('the record answer’s `fingerprints` (early-wire.ts)', { retry: 0 }, () => {
  it('reads every row in the fixed order, the salt only on `pending` rows', () => {
    const rows = parseRecordFingerprints(answerOf([pendingRow('stellar'), { chain: 'evm', address: ADDR.evm, state: 'on_chain' }, pendingRow('near')]))!;
    expect(rows.map((r) => [r.chain, r.state, r.salt !== null])).toEqual([
      ['stellar', 'pending', true],
      ['evm', 'on_chain', false],
      ['near', 'pending', true],
    ]);
    expect(Array.from(rows[0]!.salt!)).toEqual(Array.from(saltOf('stellar')));
  });

  it('absent (the API says it doesn’t apply: switch off, key index, salt key, a v4 contract) or any part malformed: null', () => {
    expect(parseRecordFingerprints({ recorded: true })).toBeNull();
    expect(parseRecordFingerprints(null)).toBeNull();
    for (const bad of [
      [pendingRow('evm'), pendingRow('stellar')], // out of order
      [pendingRow('evm'), pendingRow('evm')], // twice
      [{ ...pendingRow('evm'), salt: undefined }], // pending without a salt
      [{ ...pendingRow('evm'), salt: 'AB'.repeat(32) }], // not lowercase hex
      [{ ...pendingRow('evm'), salt: 'ab'.repeat(31) }], // short
      [{ chain: 'evm', address: ADDR.evm, state: 'on_chain', salt: 'ab'.repeat(32) }], // a salt on another row
      [{ ...pendingRow('evm'), state: 'mystery' }],
      [{ ...pendingRow('evm'), chain: 'btc' }],
      [{ ...pendingRow('evm'), address: 7 }],
    ]) {
      expect(parseRecordFingerprints(answerOf(bad as Record<string, unknown>[]))).toBeNull();
    }
  });
});

describe('what a write covers (planEntries)', { retry: 0 }, () => {
  it('only `pending` rows whose address is exactly the key’s; entries in the fixed order; the salts zeroed', () => {
    const rows = parseRecordFingerprints(answerOf([pendingRow('stellar'), pendingRow('evm', OTHER.evm), pendingRow('near')]))!;
    const salts = rows.map((r) => r.salt!);
    const work = planEntries(rows, { path: PATH, skip: [] }, session());
    expect(work.entries.map((e) => e.chain)).toEqual(['stellar', 'near']);
    expect(Array.from(work.entries[0]!.entry)).toEqual(Array.from(walletFingerprint({ signer: SIGNER, path: PATH, generation: 1, derivationVersion: 1, chain: 'stellar', address: ADDR.stellar, salt: saltOf('stellar') })));
    // A pending row with another address (another device's record in flight): nothing signed, nothing reported.
    expect(work.withdraw).toEqual([]);
    for (const s of salts) expect(s.every((b) => b === 0)).toBe(true);
  });

  it('a chain the check found on chain with the key’s address is skipped', () => {
    const work = planEntries(parseRecordFingerprints(allPending())!, { path: PATH, skip: ['evm'] }, session());
    expect(work.entries.map((e) => e.chain)).toEqual(['stellar', 'near']);
  });

  it('a non-canonical derived address is never written or reported', () => {
    const work = planEntries(parseRecordFingerprints(answerOf([pendingRow('evm', ADDR.evm.toLowerCase()), { chain: 'near', address: OTHER.near, state: 'confirmed' }]))!, { path: PATH, skip: [] }, session({ addresses: { ...ADDR, evm: ADDR.evm.toLowerCase(), near: ADDR.near.toUpperCase() } }));
    expect(work).toEqual({ entries: [], withdraw: [] });
  });

  it('an established row with another address: nothing signed for it, the chain reported', () => {
    const work = planEntries(parseRecordFingerprints(answerOf([pendingRow('stellar'), { chain: 'evm', address: OTHER.evm, state: 'on_chain' }, { chain: 'near', address: OTHER.near, state: 'confirmed' }]))!, { path: PATH, skip: [] }, session());
    expect(work.entries.map((e) => e.chain)).toEqual(['stellar']);
    expect(work.withdraw).toEqual(['evm', 'near']);
  });

  it('a hostile answer: a `pending` row whose address differs from the key’s only in letter case is never written or reported', () => {
    const flip = (a: string) => [...a].map((c) => (c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase())).join('');
    const near = ADDR.near.replace(/[a-z]/u, (c) => c.toUpperCase());
    const rows = parseRecordFingerprints(answerOf([pendingRow('stellar', ADDR.stellar.toLowerCase()), pendingRow('evm', ADDR.evm.toLowerCase()), pendingRow('near', near)]))!;
    expect(planEntries(rows, { path: PATH, skip: [] }, session())).toEqual({ entries: [], withdraw: [] });
    // The 0x prefix and the checksum letters flipped, likewise.
    const evm = `0x${flip(ADDR.evm.slice(2))}`;
    expect(evm.toLowerCase()).toBe(ADDR.evm.toLowerCase());
    expect(planEntries(parseRecordFingerprints(answerOf([pendingRow('evm', evm)]))!, { path: PATH, skip: [] }, session())).toEqual({ entries: [], withdraw: [] });
    // An established row differing only in case: reported (the API compares the key's address with its row).
    expect(planEntries(parseRecordFingerprints(answerOf([{ chain: 'evm', address: ADDR.evm.toLowerCase(), state: 'on_chain' }]))!, { path: PATH, skip: [] }, session()).withdraw).toEqual(['evm']);
  });

  it('each chain’s entry is made with its own row’s salt, whatever the salts are (another chain’s, all zeros, all ones); the key’s address always', () => {
    const odd: Record<FingerprintChain, Uint8Array> = { stellar: saltOf('near'), evm: new Uint8Array(32), near: new Uint8Array(32).fill(0xff) };
    const rows = parseRecordFingerprints(answerOf(FINGERPRINT_CHAINS.map((c) => ({ ...pendingRow(c), salt: hexOf(odd[c]) }))))!;
    const work = planEntries(rows, { path: PATH, skip: [] }, session());
    expect(work.entries.map((e) => e.chain)).toEqual(['stellar', 'evm', 'near']);
    for (const e of work.entries) {
      expect(Array.from(e.entry)).toEqual(Array.from(walletFingerprint({ signer: SIGNER, path: PATH, generation: 1, derivationVersion: 1, chain: e.chain, address: ADDR[e.chain], salt: odd[e.chain] })));
      expect(e.entry.some((b) => b !== 0)).toBe(true);
    }
    // A salt that isn't exactly 64 lowercase hex anywhere in the answer: nothing at all (the parser refuses the answer).
    for (const salt of ['ab'.repeat(33), `${'ab'.repeat(31)}a`, `${'ab'.repeat(31)}zz`, ' '.repeat(64), '']) {
      expect(parseRecordFingerprints(answerOf([pendingRow('stellar'), { ...pendingRow('evm'), salt }, pendingRow('near')]))).toBeNull();
    }
  });

  it('rows already on chain (or refused, withdrawn, disputed) with the key’s address: nothing', () => {
    const work = planEntries(
      parseRecordFingerprints(answerOf([{ chain: 'stellar', address: ADDR.stellar, state: 'on_chain' }, { chain: 'evm', address: ADDR.evm, state: 'refused' }, { chain: 'near', address: OTHER.near, state: 'withdrawn' }]))!,
      { path: PATH, skip: [] },
      session(),
    );
    expect(work).toEqual({ entries: [], withdraw: [] });
  });
});

describe('one sign-in’s write (EarlyWriter)', { retry: 0 }, () => {
  it('a hostile answer (one odd salt, or only case-different addresses): no request at all', async () => {
    for (const answer of [answerOf([pendingRow('stellar'), { ...pendingRow('evm'), salt: 'ab'.repeat(33) }, pendingRow('near')]), answerOf(FINGERPRINT_CHAINS.map((c) => pendingRow(c, c === 'near' ? ADDR.near.toUpperCase() : ADDR[c].toLowerCase())))]) {
      const t = writer();
      t.w.recordAnswered(answer);
      t.w.signedIn();
      await t.idle();
      expect(t.calls).toEqual([]);
    }
    expect(ADDR.near.toUpperCase()).not.toBe(ADDR.near);
    expect(ADDR.stellar.toLowerCase()).not.toBe(ADDR.stellar);
  });

  it('starts only once the record answered and the sign-in is done, in either order; one request, signed as the contract checks it', async () => {
    for (const order of ['record first', 'done first'] as const) {
      const t = writer();
      if (order === 'record first') t.w.recordAnswered(allPending());
      else t.w.signedIn();
      await t.idle();
      expect(t.calls).toEqual([]);
      if (order === 'record first') t.w.signedIn();
      else t.w.recordAnswered(allPending());
      await t.idle();
      expect(t.calls.map((c) => c.route)).toEqual(['write']);
      const body = t.calls[0]!.body as { sessionPublicKey: number[]; entries: { chain: FingerprintChain; entry: number[] }[]; signature: number[] };
      expect(Object.keys(body).sort()).toEqual(['entries', 'sessionPublicKey', 'signature']);
      expect(body.entries.map((e) => e.chain)).toEqual(['stellar', 'evm', 'near']);
      for (const e of body.entries) {
        expect(e.entry).toHaveLength(32);
        expect(e.entry.every((b) => b === 0)).toBe(false);
      }
      expect(body.sessionPublicKey).toEqual(Array.from(PK));
      // The contract's message: counter 0, this signer, this session's path.
      expect(verifyWalletFingerprintWrite(PK, writeInput(body.entries), Uint8Array.from(body.signature))).toBe(true);
      expect(verifyWalletFingerprintWrite(PK, { ...writeInput(body.entries), path: pathOf({ provider: 'google', sub: 'other' }) }, Uint8Array.from(body.signature))).toBe(false);
      // No address, no salt in the body.
      const text = JSON.stringify(body);
      for (const a of Object.values(ADDR)) expect(text).not.toContain(a);
      expect(FINGERPRINT_WRITE_ENDPOINT).toBe('/v1/wallets/fingerprints');
    }
  });

  it('at most one attempt per sign-in: a second answer or done changes nothing; a failure is not retried', async () => {
    const t = writer({ write: () => Promise.reject(new Error('down')) });
    t.w.recordAnswered(allPending());
    t.w.signedIn();
    t.w.recordAnswered(allPending());
    t.w.signedIn();
    await t.idle();
    expect(t.calls.map((c) => c.route)).toEqual(['write']);
  });

  it('nothing sent: no `fingerprints` (switch off, v4 contract), a failed record (null), no pending row, another path, or the session no longer live', async () => {
    const cases: { answer: unknown; o?: Parameters<typeof writer>[0] }[] = [
      { answer: { recorded: true } },
      { answer: null },
      { answer: answerOf([{ chain: 'evm', address: ADDR.evm, state: 'confirmed' }]) },
      { answer: allPending(), o: { plan: { path: pathOf({ provider: 'email', sub: 'root' }), skip: [] } } },
      { answer: allPending(), o: { live: () => false } },
    ];
    for (const c of cases) {
      const t = writer(c.o);
      t.w.recordAnswered(c.answer);
      t.w.signedIn();
      await t.idle();
      expect(t.calls).toEqual([]);
    }
  });

  it('a session that ends while the signature is made sends nothing', async () => {
    let live = true;
    const t = writer({
      live: () => live,
      s: {
        sign: async (m) => {
          live = false;
          return ed25519.sign(m, SEED);
        },
      },
    });
    t.w.recordAnswered(allPending());
    t.w.signedIn();
    await t.idle();
    expect(t.calls).toEqual([]);
  });

  it('an established row with another address: a withdrawal naming the key’s own address, signed; never a write for it', async () => {
    const t = writer();
    t.w.recordAnswered(answerOf([{ chain: 'stellar', address: ADDR.stellar, state: 'on_chain' }, { chain: 'evm', address: OTHER.evm, state: 'confirmed' }]));
    t.w.signedIn();
    await t.idle();
    expect(t.calls.map((c) => c.route)).toEqual(['withdraw']);
    const b = t.calls[0]!.body as { issuedAtMs: number; chain: FingerprintChain; address: string; sentToPage: boolean; shownInWindow: boolean; signature: number[] };
    expect(b).toMatchObject({ chain: 'evm', address: ADDR.evm, sentToPage: false, shownInWindow: false });
    const ctx = { env: 'env-test', signer: SIGNER, appId: 'app_1', scopeId: SCOPE, sessionPublicKey: PK, issuedAtMs: b.issuedAtMs };
    expect(verifyWalletWithdraw(ctx, { chain: 'evm', address: ADDR.evm, sentToPage: false, shownInWindow: false }, Uint8Array.from(b.signature))).toBe(true);
  });

  it('every failure is swallowed: a signer that throws, an API that rejects', async () => {
    const throwing = writer({ s: { sign: () => Promise.reject(new Error('no key')) } });
    throwing.w.recordAnswered(allPending());
    throwing.w.signedIn();
    await throwing.idle();
    expect(throwing.calls).toEqual([]);
    const rejecting = writer({ write: () => Promise.reject(new Error('503')) });
    rejecting.w.recordAnswered(allPending());
    rejecting.w.signedIn();
    await rejecting.idle();
    expect(rejecting.calls).toHaveLength(1);
  });

  it('step 0: tells its sign-in which chains it writes before sending (so that sign-in never confirms them); a hook that throws changes nothing', async () => {
    const told: { chains: FingerprintChain[]; sentBefore: number }[] = [];
    const t = writer({ plan: { path: PATH, skip: ['stellar'] }, writing: (chains) => void told.push({ chains: [...chains], sentBefore: t.calls.length }) });
    t.w.recordAnswered(allPending());
    t.w.signedIn();
    await t.idle();
    expect(told).toEqual([{ chains: ['evm', 'near'], sentBefore: 0 }]);
    expect(t.calls.map((c) => c.route)).toEqual(['write']);
    // Nothing to write (only a withdrawal): nothing told.
    const quiet: FingerprintChain[][] = [];
    const q = writer({ writing: (c) => void quiet.push([...c]) });
    q.w.recordAnswered(answerOf([{ chain: 'evm', address: OTHER.evm, state: 'on_chain' }]));
    q.w.signedIn();
    await q.idle();
    expect(quiet).toEqual([]);
    const throwing = writer({
      writing: () => {
        throw new Error('hook');
      },
    });
    throwing.w.recordAnswered(allPending());
    throwing.w.signedIn();
    await throwing.idle();
    expect(throwing.calls.map((c) => c.route)).toEqual(['write']);
  });

  it('never a confirm: the writer has no such call', () => {
    const t = writer();
    expect(Object.keys((t.w as unknown as { deps: { api: object } }).deps.api).sort()).toEqual(['earlyWithdraw', 'earlyWrite']);
  });
});
