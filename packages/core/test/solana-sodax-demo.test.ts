// The opt-in Sodax deposit on Solana mainnet (piece M6f): the transaction rule's third result, the decoder's variant,
// the signer's option, the whole-request reader, the reviewed reading's chain and own address, and the demo's branch
// with its signed-entry gate. Offline only: the review predicate gets test records, never an override on the signing
// API, and the signing primitive throws if reached.
import { keccak_256 } from '@noble/hashes/sha3';
import { base58 } from '@scure/base';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApprovalSubject } from '../src/approval.ts';
import { UnreadSolanaDeposit, decodeApprovalRequest } from '../src/decode/request.ts';
import { summarizeApproval } from '../src/decode/summary.ts';
import { DEMO_CANT_VALUE_WORDS, MAINNET_DEMO, assessMainnetDemo, assessMainnetDemoDecoded, assessSolana, fixedMainnetDemoPrices, parseMainnetDemoPrices } from '../src/mainnet-demo.ts';
import * as reviews from '../src/reviewed-programs.ts';
import { SOLANA_REFUSALS, type SolanaMessage, decodeSolanaTransaction } from '../src/solana/codec.ts';
import { signSolanaTransfer } from '../src/solana/sign.ts';
import { SOLANA_SODAX_NEEDS_DATA, solanaSodaxTransaction } from '../src/solana/sodax-transaction.ts';
import { solanaTransaction } from '../src/solana/token.ts';
import { SODAX_SOLANA, readSodaxDeposit, readSodaxSolanaDeposit } from '../src/sodax-deposit.ts';
import { PLAIN_LEGACY, PLAIN_V0, USER_ADDRESS, USER_SEED } from './solana-fixtures.ts';
import { BUILT_DEPOSITS, EMPTY_DETAILS, NOW_MS, REAL_MESSAGES, SOLANA_WALLETS, SOL_SWAP, USDC_BRIDGE, USDC_SWAP, changed, encodeMessage, remade, withPrice } from './solana-sodax-fixtures.ts';

vi.mock('@noble/curves/ed25519', async (importOriginal) => {
  const original = await importOriginal<typeof import('@noble/curves/ed25519')>();
  return { ...original, ed25519: { ...original.ed25519, sign: () => { throw new Error('reached signing primitive'); } } };
});

const receivers = { wallets: SOLANA_WALLETS };
const sodax = (data?: Uint8Array) => ({ listing: MAINNET_DEMO, receivers, nowMs: NOW_MS, ...(data !== undefined ? { data } : {}) });
const subject = (bytes: Uint8Array, network: 'mainnet' | 'devnet' = 'mainnet', address = USER_ADDRESS): ApprovalSubject => ({ kind: 'solana_tx', chain: 'solana', address, context: { solanaNetwork: network }, bytes });
const decode = (d: { bytes: Uint8Array; data: Uint8Array }) => decodeApprovalRequest(subject(d.bytes), { sodaxSolana: sodax(d.data) });
const fixed = fixedMainnetDemoPrices();
const assess = (bytes: Uint8Array, data?: Uint8Array, prices = fixed) => assessMainnetDemo(subject(bytes), NOW_MS, prices, receivers, undefined, data);
const refusedNoEntry = { ok: false, reason: 'mainnet_demo_unknown_call', detail: 'no live review for this Solana deposit' };
const OTHER_PROGRAM = { ok: false, reason: 'solana_other_program', message: SOLANA_REFUSALS.solana_other_program };
const TODAY = (solanaTransaction(SOL_SWAP.message, USER_ADDRESS, 'mainnet') as { message: string }).message;
const HUB_CALLS_WHY = 'Sodax hub calls that aren’t the ones this deposit signs';

const gate = reviews.liveReviewedCalls;
const date = '2026-12-18';
const noteSha256 = 'ab'.repeat(32);
const notes = Object.fromEntries(reviews.REVIEWED_PROGRAMS.map((e) => [reviews.reviewNotePath(e, date), noteSha256]));
function reviewed(ids: string[], waiting = false) {
  return reviews.REVIEWED_PROGRAMS.map((e) =>
    ids.includes(e.id)
      ? { ...e, waitsOn: waiting ? (['S1'] as const) : [], review: { signer: reviews.PROGRAM_SIGNER, date, note: reviews.reviewNotePath(e, date), noteSha256, decision: 'D1', entry: e.id, program: e.program, code: e.code } }
      : e,
  );
}
/**
 * Forces `ids` live in a test list. Every fixture pays out on Base, so each Solana entry's Base end of the same reading
 * is made live beside it (both ends of a route must be reviewed: sodax-entry.ts liveSolanaRoute), unless `ends` is
 * false (the destination-entry tests).
 */
function enable(ids: string[], waiting = false, ends = true) {
  const all = ends ? [...ids, ...ids.filter((id) => id.startsWith('sodax-solana-')).map((id) => id.replace('sodax-solana-', 'sodax-base-'))] : ids;
  const list = reviewed(all, waiting);
  vi.spyOn(reviews, 'liveReviewedCalls').mockImplementation((chain, program) => gate(chain, program, list, notes));
}
afterEach(() => vi.restoreAllMocks());

const strip = (r: unknown) => JSON.parse(JSON.stringify(r, (_k, v) => (typeof v === 'bigint' ? `${v}n` : v instanceof Uint8Array ? Array.from(v) : v)));
const PLAIN: readonly SolanaMessage[] = [decodeSolanaTransaction(PLAIN_LEGACY()).message, decodeSolanaTransaction(PLAIN_V0()).message];

describe('the transaction rule (solanaSodaxTransaction)', () => {
  it('without the option is solanaTransaction exactly, on both networks, for plain sends and every built and real deposit', () => {
    for (const m of [...PLAIN, ...BUILT_DEPOSITS.map((d) => d.message), ...REAL_MESSAGES]) {
      const me = base58.encode(m.accountKeys[0]!);
      for (const network of ['mainnet', 'devnet'] as const) expect(strip(solanaSodaxTransaction(m, me, network)), network).toEqual(strip(solanaTransaction(m, me, network)));
    }
    // A Sodax deposit without the option is today's refusal (its compute-budget instructions).
    expect(solanaSodaxTransaction(SOL_SWAP.message, USER_ADDRESS, 'mainnet')).toMatchObject({ ok: false, reason: 'solana_not_one_instruction' });
  });

  it('with the option on mainnet reads each built deposit as its swap or bridge, with what the test run must see', () => {
    for (const d of BUILT_DEPOSITS) {
      const r = solanaSodaxTransaction(d.message, USER_ADDRESS, 'mainnet', { sodax: sodax(d.data) });
      if (!r.ok || r.send !== 'sodax') throw new Error(`${d.name}: ${JSON.stringify(strip(r))}`);
      expect(r.deposit.kind, d.name).toBe(d.reading);
      expect(r.deposit.solana.signer).toBe(USER_ADDRESS);
    }
  });

  it('with the option, plain sends read as before; off mainnet the option changes nothing but refuses details', () => {
    for (const m of PLAIN) {
      const me = base58.encode(m.accountKeys[0]!);
      expect(strip(solanaSodaxTransaction(m, me, 'mainnet', { sodax: sodax() }))).toEqual(strip(solanaTransaction(m, me, 'mainnet')));
      expect(strip(solanaSodaxTransaction(m, me, 'devnet', { sodax: sodax() }))).toEqual(strip(solanaTransaction(m, me, 'devnet')));
      // Details beside a plain send are a field nothing reads: refused on either network.
      expect(solanaSodaxTransaction(m, me, 'mainnet', { sodax: sodax(SOL_SWAP.data) })).toEqual(OTHER_PROGRAM);
      expect(solanaSodaxTransaction(m, me, 'devnet', { sodax: sodax(SOL_SWAP.data) })).toEqual(OTHER_PROGRAM);
    }
    expect(solanaSodaxTransaction(SOL_SWAP.message, USER_ADDRESS, 'devnet', { sodax: sodax(SOL_SWAP.data) })).toEqual(OTHER_PROGRAM);
    expect(strip(solanaSodaxTransaction(SOL_SWAP.message, USER_ADDRESS, 'devnet', { sodax: sodax() }))).toEqual(strip(solanaTransaction(SOL_SWAP.message, USER_ADDRESS, 'devnet')));
  });

  it('no details: needs_data, refused with the Tech Lead’s line, never a reading', () => {
    for (const d of BUILT_DEPOSITS) expect(solanaSodaxTransaction(d.message, USER_ADDRESS, 'mainnet', { sodax: sodax() })).toEqual({ ok: false, reason: 'solana_sodax_needs_data', message: SOLANA_SODAX_NEEDS_DATA });
    expect(SOLANA_SODAX_NEEDS_DATA).toBe('This is missing its details.');
  });

  it('details one byte off, short, with a trailing byte, empty, or another deposit’s: refused with the reader’s reason', () => {
    const d = SOL_SWAP.data;
    const off = Uint8Array.from(d);
    off[off.length - 1] = off[off.length - 1]! ^ 1;
    for (const bad of [off, d.subarray(0, d.length - 1), Uint8Array.from([...d, 0]), new Uint8Array(0), USDC_SWAP.data]) {
      expect(solanaSodaxTransaction(SOL_SWAP.message, USER_ADDRESS, 'mainnet', { sodax: sodax(bad) })).toEqual({ ...OTHER_PROGRAM, unread: { kind: 'unread', reason: 'unknown_call', why: HUB_CALLS_WHY } });
    }
  });

  it('a deposit with empty details (no hub calls, a bare deposit) is never accepted', () => {
    expect(solanaSodaxTransaction(EMPTY_DETAILS.message, USER_ADDRESS, 'mainnet', { sodax: sodax(new Uint8Array(0)) })).toEqual(OTHER_PROGRAM);
  });

  it('another user’s deposit, or one the session can’t bind (no Solana wallet, display-only), is never a signable route', () => {
    const other = REAL_MESSAGES[0]!;
    expect(solanaSodaxTransaction(other, USER_ADDRESS, 'mainnet', { sodax: sodax(SOL_SWAP.data) }).ok).toBe(false);
    const { solana: _s, ...noSolana } = SOLANA_WALLETS;
    // A swap to Base binds the EVM receiver: still read; the binding to the user's own Solana signer is the bytes'.
    const remadeForOther = remade('sol', { signer: 'GQfGhEZAygXHyvqKG5D8nCyJAzEcSvxezp8w8zcdBHL2', amount: 20_000_000n, details: `0x${Buffer.from(SOL_SWAP.data).toString('hex')}` });
    expect(solanaSodaxTransaction(remadeForOther, USER_ADDRESS, 'mainnet', { sodax: sodax(SOL_SWAP.data) }).ok).toBe(false);
    expect(solanaSodaxTransaction(SOL_SWAP.message, USER_ADDRESS, 'mainnet', { sodax: { ...sodax(SOL_SWAP.data), receivers: { wallets: noSolana } } }).ok).toBe(true);
  });
});

describe('the decoder’s variant', () => {
  it('only with the option and the details: the deposit, its details (a copy) and the message', () => {
    for (const d of BUILT_DEPOSITS) {
      const decoded = decode(d);
      if (decoded.kind !== 'solana_tx' || decoded.send !== 'sodax') throw new Error(d.name);
      expect(decoded.network).toBe('mainnet');
      expect(decoded.deposit.kind).toBe(d.reading);
      expect(decoded.sodaxData).toEqual(d.data);
      expect(decoded.sodaxData).not.toBe(d.data);
    }
    expect(() => decodeApprovalRequest(subject(SOL_SWAP.bytes))).toThrow(TODAY);
  });

  it('no details: UnreadSolanaDeposit with no reading and the Tech Lead’s line; tampered details: the reader’s reason', () => {
    const missing = (() => {
      try {
        decodeApprovalRequest(subject(SOL_SWAP.bytes), { sodaxSolana: sodax() });
      } catch (e) {
        return e;
      }
    })();
    expect(missing).toBeInstanceOf(UnreadSolanaDeposit);
    expect((missing as UnreadSolanaDeposit).unread).toBeNull();
    expect((missing as Error).message).toBe(SOLANA_SODAX_NEEDS_DATA);
    try {
      decodeApprovalRequest(subject(SOL_SWAP.bytes), { sodaxSolana: sodax(USDC_SWAP.data) });
      throw new Error('decoded');
    } catch (e) {
      expect(e).toBeInstanceOf(UnreadSolanaDeposit);
      expect((e as UnreadSolanaDeposit).unread).toEqual({ kind: 'unread', reason: 'unknown_call', why: HUB_CALLS_WHY });
    }
  });

  it('the generic summary is today’s red for a call it can’t explain, with the fee up to maxFee', () => {
    const decoded = decode(SOL_SWAP);
    const s = summarizeApproval(decoded, { address: USER_ADDRESS, nowMs: NOW_MS });
    expect(s.explainable).toBe(false);
    expect(s.warnings.map((w) => w.code)).toContain('cannot_explain');
    expect(s.movements ?? null).toBeNull();
  });
});

describe('the whole-request reader (readSodaxDeposit)', () => {
  it('reads the variant again from its own details, never a caller’s', () => {
    const decoded = decode(SOL_SWAP);
    const r = readSodaxDeposit(decoded, USER_ADDRESS, { listing: MAINNET_DEMO, receivers, nowMs: NOW_MS, data: USDC_SWAP.data } as never);
    expect(r.kind).toBe('swap');
  });

  it('a variant carrying other details than its hash: unread, never needs_data or a reading', () => {
    const decoded = decode(SOL_SWAP);
    if (decoded.kind !== 'solana_tx' || decoded.send !== 'sodax') throw new Error('variant');
    expect(readSodaxDeposit({ ...decoded, sodaxData: USDC_SWAP.data }, USER_ADDRESS, { listing: MAINNET_DEMO, receivers, nowMs: NOW_MS })).toEqual({ kind: 'unread', reason: 'unknown_call', why: HUB_CALLS_WHY });
  });

  it('a plain or token send, and devnet, are still not_sodax', () => {
    for (const m of PLAIN) {
      const d = decodeApprovalRequest(subject(encodeMessage(m), 'devnet', base58.encode(m.accountKeys[0]!)));
      expect(readSodaxDeposit(d, base58.encode(m.accountKeys[0]!), { listing: MAINNET_DEMO, receivers, nowMs: NOW_MS })).toEqual({ kind: 'not_sodax' });
    }
  });
});

describe('the signer (signSolanaTransfer)', () => {
  const sign = (d: { bytes: Uint8Array; data: Uint8Array }, options?: Parameters<typeof signSolanaTransfer>[3]) => () => signSolanaTransfer(USER_SEED, d.bytes, 'mainnet', options);
  it('without the option refuses every built deposit the demo may accept, whatever is live', () => {
    enable(['sodax-solana-swap', 'sodax-solana-bridge']);
    for (const d of BUILT_DEPOSITS) expect(sign(d), d.name).toThrow(TODAY);
  });
  it('with the option: only the route’s own live entry, the session’s own receivers and the details reach the key', () => {
    for (const d of BUILT_DEPOSITS) expect(sign(d, { sodax: sodax(d.data) }), `${d.name} unsigned`).toThrow(SOLANA_REFUSALS.solana_other_program);
    enable(['sodax-solana-swap', 'sodax-solana-bridge'], true);
    for (const d of BUILT_DEPOSITS) expect(sign(d, { sodax: sodax(d.data) }), `${d.name} still waiting`).toThrow(SOLANA_REFUSALS.solana_other_program);
    enable(['sodax-solana-swap']);
    expect(sign(USDC_BRIDGE, { sodax: sodax(USDC_BRIDGE.data) }), 'a swap entry for a bridge').toThrow(SOLANA_REFUSALS.solana_other_program);
    expect(sign(SOL_SWAP, { sodax: sodax(SOL_SWAP.data) })).toThrow('reached signing primitive');
    expect(sign(SOL_SWAP, { sodax: { ...sodax(SOL_SWAP.data), receivers: 'shown' } }), 'display only').toThrow(SOLANA_REFUSALS.solana_other_program);
    expect(sign(SOL_SWAP, { sodax: sodax() }), 'no details').toThrow(SOLANA_SODAX_NEEDS_DATA);
    expect(sign(SOL_SWAP, { sodax: sodax(USDC_SWAP.data) }), 'other details').toThrow(SOLANA_REFUSALS.solana_other_program);
    enable(['sodax-solana-bridge']);
    expect(sign(SOL_SWAP, { sodax: sodax(SOL_SWAP.data) }), 'a bridge entry for a swap').toThrow(SOLANA_REFUSALS.solana_other_program);
    expect(sign(USDC_BRIDGE, { sodax: sodax(USDC_BRIDGE.data) })).toThrow('reached signing primitive');
  });
  it('another seed than the deposit’s signer never signs it', () => {
    enable(['sodax-solana-swap']);
    expect(() => signSolanaTransfer(new Uint8Array(32).fill(5), SOL_SWAP.bytes, 'mainnet', { sodax: sodax(SOL_SWAP.data) })).toThrow();
  });
});

describe('the reviewed reading (chain and own address)', () => {
  it('names Solana’s chain and the deposit’s own program only for the decoded Sodax variant on mainnet', () => {
    const decoded = decode(SOL_SWAP);
    expect(reviews.reviewedCallChainOf(decoded)).toEqual({ chain: { kind: 'solana', genesisHash: SODAX_SOLANA.genesisHash }, program: SODAX_SOLANA.assetManager.program });
    for (const m of PLAIN) {
      const me = base58.encode(m.accountKeys[0]!);
      for (const network of ['mainnet', 'devnet'] as const) expect(reviews.reviewedCallChainOf(decodeApprovalRequest(subject(encodeMessage(m), network, me))), network).toBeNull();
    }
  });

  it('a card on Solana needs the user’s own Solana address: never the Sui address, whatever it holds', () => {
    const decoded = decode(SOL_SWAP);
    const list = reviewed(['sodax-solana-swap', 'sodax-base-swap']);
    const card = (own: Record<string, string> | null) => reviews.sodaxReviewedReading(decoded, USER_ADDRESS, { own: own as never, nowMs: NOW_MS, list, notes });
    expect(card(SOLANA_WALLETS)).toMatchObject({ kind: 'card' });
    const { solana: _s, ...noSolana } = SOLANA_WALLETS;
    // The Sui slot holding the very string of the Solana signer must not stand for it.
    expect(card({ ...noSolana, sui: USER_ADDRESS })).toBeNull();
    expect(card({ ...SOLANA_WALLETS, solana: 'GQfGhEZAygXHyvqKG5D8nCyJAzEcSvxezp8w8zcdBHL2' })).toBeNull();
    // Unsigned, or the Base end not live: no card.
    expect(reviews.sodaxReviewedReading(decoded, USER_ADDRESS, { own: SOLANA_WALLETS, nowMs: NOW_MS, notes })).toBeNull();
    expect(reviews.sodaxReviewedReading(decoded, USER_ADDRESS, { own: SOLANA_WALLETS, nowMs: NOW_MS, list: reviewed(['sodax-solana-swap']), notes })).toBeNull();
  });
});

describe('the demo (assessMainnetDemo) and its signed-entry gate', () => {
  it('unsigned at merge: every built deposit is refused, before any value', () => {
    for (const d of BUILT_DEPOSITS) {
      const a = assess(d.bytes, d.data);
      expect(a, d.name).toMatchObject({ ok: false, reason: 'mainnet_demo_unknown_call' });
      expect(a).toMatchObject({ detail: 'no live review for this Solana deposit' });
      expect('usdMicros' in a).toBe(false);
    }
  });
  it('signed but still waiting, or the other reading’s entry: refused', () => {
    enable(['sodax-solana-swap', 'sodax-solana-bridge'], true);
    for (const d of BUILT_DEPOSITS) expect(assess(d.bytes, d.data).ok, d.name).toBe(false);
    enable(['sodax-solana-bridge']);
    expect(assess(SOL_SWAP.bytes, SOL_SWAP.data)).toMatchObject(refusedNoEntry);
    enable(['sodax-solana-swap']);
    expect(assess(USDC_BRIDGE.bytes, USDC_BRIDGE.data)).toMatchObject(refusedNoEntry);
  });
  it('live: the deposit and maxFee in SOL, valued and capped', () => {
    enable(['sodax-solana-swap', 'sodax-solana-bridge']);
    for (const d of BUILT_DEPOSITS) {
      const a = assess(d.bytes, d.data);
      if (!a.ok) throw new Error(`${d.name}: ${a.message}`);
      const r = solanaSodaxTransaction(d.message, USER_ADDRESS, 'mainnet', { sodax: sodax(d.data) });
      if (!r.ok || r.send !== 'sodax') throw new Error('reading');
      expect(a.movements.map((m) => [m.what, m.symbol, m.amount])).toEqual([
        ['fee', 'SOL', r.deposit.maxFee],
        ['deposit', d === SOL_SWAP ? 'SOL' : 'USDC', r.deposit.amount],
      ]);
    }
  });
  it('no details: refused with the Tech Lead’s line before any popup; details on a plain send: refused', () => {
    enable(['sodax-solana-swap', 'sodax-solana-bridge']);
    expect(assess(SOL_SWAP.bytes)).toEqual({ ok: false, reason: 'mainnet_demo_unknown_call', network: { chain: 'solana', network: 'mainnet' }, message: SOLANA_SODAX_NEEDS_DATA });
    expect(assess(encodeMessage(PLAIN[0]!), SOL_SWAP.data)).toMatchObject({ ok: false, reason: 'mainnet_demo_unknown_call' });
    expect(assess(SOL_SWAP.bytes, USDC_SWAP.data)).toMatchObject({ ok: false, reason: 'mainnet_demo_unknown_call' });
  });
  it('over the cap by the priority fee alone', () => {
    enable(['sodax-solana-swap']);
    const base = assess(SOL_SWAP.bytes, SOL_SWAP.data);
    if (!base.ok) throw new Error(base.message);
    // A priority fee worth more than what is left under the cap, the deposit unchanged.
    const pricey = withPrice(SOL_SWAP.message, 100_000_000n);
    const a = assess(encodeMessage(pricey), SOL_SWAP.data);
    expect(a).toMatchObject({ ok: false, reason: 'mainnet_demo_over_cap' });
    expect(base.movements.find((m) => m.what === 'deposit')!.usdMicros).toBeLessThan(MAINNET_DEMO.txCapUsdMicros);
  });
  it('a swap under the 80% floor with live prices on both sides', () => {
    enable(['sodax-solana-swap']);
    const book = parseMainnetDemoPrices({ atMs: NOW_MS, assets: { ...fixed.assets, SOL: { source: 'live', usdMicros: '200000000' }, USDC: { source: 'live', usdMicros: '1000000' } } }, NOW_MS);
    if (!book) throw new Error('book');
    // 0.02 SOL at $200 is $4; the minimum is 5 USDC: above the floor.
    expect(assess(SOL_SWAP.bytes, SOL_SWAP.data, book).ok).toBe(true);
    const cheap = parseMainnetDemoPrices({ atMs: NOW_MS, assets: { ...fixed.assets, SOL: { source: 'live', usdMicros: '300000000' }, USDC: { source: 'live', usdMicros: '950000' } } }, NOW_MS);
    if (!cheap) throw new Error('book');
    // $6 in, a minimum worth $4.75: under 80%.
    expect(assess(SOL_SWAP.bytes, SOL_SWAP.data, cheap)).toMatchObject({ ok: false, reason: 'mainnet_demo_low_minimum' });
  });
  it('assessSolana never values the variant on its own; a decoded variant is read again by the full assessment', () => {
    enable(['sodax-solana-swap']);
    const decoded = decode(SOL_SWAP);
    if (decoded.kind !== 'solana_tx' || decoded.send !== 'sodax') throw new Error('variant');
    expect(() => assessSolana(decoded, USER_ADDRESS, (() => 0n) as never)).toThrow();
    expect(assessMainnetDemoDecoded(decoded, USER_ADDRESS, NOW_MS, fixed, receivers).ok).toBe(true);
    // Tampered details in the variant: read again, refused.
    expect(assessMainnetDemoDecoded({ ...decoded, sodaxData: USDC_SWAP.data }, USER_ADDRESS, NOW_MS, fixed, receivers).ok).toBe(false);
    // Another session's signer: refused.
    expect(assessMainnetDemoDecoded(decoded, 'GQfGhEZAygXHyvqKG5D8nCyJAzEcSvxezp8w8zcdBHL2', NOW_MS, fixed, receivers).ok).toBe(false);
  });
  it('a variant whose cached reading isn’t its own is valued from its message and details, never the cache', () => {
    enable(['sodax-solana-swap', 'sodax-solana-bridge']);
    const bridge = decode(USDC_BRIDGE);
    const swap = decode(SOL_SWAP);
    if (bridge.kind !== 'solana_tx' || bridge.send !== 'sodax' || swap.kind !== 'solana_tx' || swap.send !== 'sodax') throw new Error('variants');
    const a = assessMainnetDemoDecoded({ ...bridge, deposit: swap.deposit }, USER_ADDRESS, NOW_MS, fixed, receivers);
    if (!a.ok) throw new Error(a.message);
    expect(a.movements.map((m) => [m.what, m.symbol, m.amount])).toEqual([
      ['fee', 'SOL', bridge.deposit.maxFee],
      ['deposit', 'USDC', 1_000_000n],
    ]);
    expect(a.bridge ?? null).not.toBeNull();
  });
  it('a forged variant of a bare deposit (empty details) is refused: the demo can’t value it', () => {
    enable(['sodax-solana-swap', 'sodax-solana-bridge']);
    const empty = new Uint8Array(0);
    const reading = readSodaxSolanaDeposit(EMPTY_DETAILS.message, SODAX_SOLANA.genesisHash, USER_ADDRESS, { listing: MAINNET_DEMO, receivers, nowMs: NOW_MS, data: empty });
    expect(reading.kind).toBe('deposit');
    const forged = { kind: 'solana_tx', send: 'sodax', network: 'mainnet', deposit: reading, sodaxData: empty, message: EMPTY_DETAILS.message } as never;
    expect(assessMainnetDemoDecoded(forged, USER_ADDRESS, NOW_MS, fixed, receivers)).toMatchObject({ ok: false, reason: 'mainnet_demo_unknown_call', message: DEMO_CANT_VALUE_WORDS, detail: 'no live review for this Solana deposit' });
  });
  it('a plain SOL send on mainnet reads exactly as without the details option', () => {
    const plain = encodeMessage(PLAIN[0]!);
    expect(strip(assess(plain))).toEqual(strip(assessMainnetDemo(subject(plain), NOW_MS, fixed)));
  });
  it('the details are hashed again: the hash the bytes sign is the details’ keccak256', () => {
    for (const d of BUILT_DEPOSITS) expect(Buffer.from(d.message.instructions[2]!.data.subarray(44, 76))).toEqual(Buffer.from(keccak_256(d.data)));
  });
  it('the decoded message is still one transaction: nothing else changed by the builder', () => {
    expect(changed(SOL_SWAP.message, () => {})).toEqual(SOL_SWAP.message);
  });
});
