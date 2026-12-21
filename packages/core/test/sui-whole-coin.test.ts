// M5g (the M5 plan's question 1, answer A): a Sodax deposit from Sui that hands over whole coins has no amount in its
// bytes. Core's part: a coin's balance read from its own BCS, trusted only when the bytes hash to the digest the
// transaction names; the reader's amount bound to exactly the deposit's coins (id, version and digest); the demo's
// value and cap with that amount; and the window message's field. Offline only.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApprovalSubject } from '../src/approval.ts';
import { base64Decode } from '../src/bytes.ts';
import { decodeApprovalRequest } from '../src/decode/request.ts';
import { MAINNET_DEMO, assessMainnetDemo, fixedMainnetDemoPrices } from '../src/mainnet-demo.ts';
import { isSuiWholeCoinField, parseWindowMessage, suiWholeCoinField, suiWholeCoinOf } from '../src/protocol.ts';
import * as reviews from '../src/reviewed-programs.ts';
import { readSodaxSuiDeposit } from '../src/sodax-deposit.ts';
import { SUI_MAINNET_CHAIN_IDENTIFIER, type SuiObjectRef, decodeSuiTransactionData, suiCoinObjectBalance } from '../src/sui/codec.ts';
import { SUI_COIN_BCS_READ_MASK, SUI_COIN_REF_READ_MASK, batchGetObjectsRequest, parseBatchGetObjects } from '../src/sui-preview/messages.ts';
import { lenField, varintField } from '../src/sui-preview/protobuf.ts';
import { suiTransaction } from '../src/sui/token.ts';
import BUILT from './fixtures/sodax-sui-sdk-built.json' with { type: 'json' };
import { REAL_USDC_COIN, SUI_USDC_TYPE, bridgeOf, coin, coinObjectBcs } from './sui-coin-object.ts';

const nowMs = (Number(BUILT.deadline) - 600) * 1000;
const receivers = { wallets: { sui: BUILT.user, evm: BUILT.evmUser, stellar: BUILT.stellarUser } };
const sodax = { listing: MAINNET_DEMO, chainIdentifier: SUI_MAINNET_CHAIN_IDENTIFIER, receivers, nowMs };
const bytesOf = (name: string) => base64Decode(BUILT.transactions.find((t) => t.name === name)!.transactionData);
const WHOLE = bytesOf('Sui USDC → Base USDC (whole coin)');
const MERGED = bytesOf('Sui USDC → Base USDC (merge, whole coin)');
const SPLIT = bytesOf('Sui USDC → Base USDC (split)');
const coinsOf = (bytes: Uint8Array): SuiObjectRef[] => decodeSuiTransactionData(bytes).inputs.flatMap((i) => (i.kind === 'ImmOrOwnedObject' ? [i.ref] : []));
const read = (bytes: Uint8Array, wholeCoin?: { coins: readonly SuiObjectRef[]; amount: bigint }) =>
  readSodaxSuiDeposit(decodeSuiTransactionData(bytes), SUI_MAINNET_CHAIN_IDENTIFIER, BUILT.user, { listing: MAINNET_DEMO, receivers, nowMs, ...(wholeCoin ? { wholeCoin } : {}) });
const subject = (bytes: Uint8Array): ApprovalSubject => ({ kind: 'sui_tx', chain: 'sui', address: BUILT.user, context: { suiNetwork: 'mainnet' }, bytes });
const amountNotOne = { kind: 'unread', reason: 'unknown_call', why: 'a Sodax deposit whose amount isn’t one number' };

const gate = reviews.liveReviewedCalls;
function enable(ids: string[]): void {
  const date = '2026-12-18';
  const sha = 'ab'.repeat(32);
  const list = reviews.REVIEWED_PROGRAMS.map((e) =>
    ids.includes(e.id) ? { ...e, waitsOn: [], review: { signer: reviews.PROGRAM_SIGNER, date, note: reviews.reviewNotePath(e, date), noteSha256: sha, decision: 'D1', entry: e.id, program: e.program, code: e.code } } : e,
  );
  const notes = Object.fromEntries(list.map((e) => [reviews.reviewNotePath(e, date), sha]));
  vi.spyOn(reviews, 'liveReviewedCalls').mockImplementation((chain, program) => gate(chain, program, list, notes));
}
afterEach(() => vi.restoreAllMocks());

describe('suiCoinObjectBalance: a balance only from bytes that hash to the named digest', () => {
  const { ref, owner, balance, bcs } = REAL_USDC_COIN;
  it('the real coin (Sui mainnet, read-only): its balance', () => {
    expect(suiCoinObjectBalance(bcs, ref, SUI_USDC_TYPE, owner)).toBe(balance);
  });
  it('a test coin built here hashes to its own digest', () => {
    const c = coin({ objectId: ref.objectId, version: 9n, owner, balance: 5n });
    expect(suiCoinObjectBalance(c.bcs, c.ref, SUI_USDC_TYPE, owner)).toBe(5n);
  });
  it.each([
    ['another digest', { ...ref, digest: '11111111111111111111111111111111' }, SUI_USDC_TYPE, owner],
    ['another version (the digest the same)', { ...ref, version: ref.version + 1n }, SUI_USDC_TYPE, owner],
    ['another id', { ...ref, objectId: `0x${'ab'.repeat(32)}` }, SUI_USDC_TYPE, owner],
    ['another coin type', ref, `${SUI_USDC_TYPE}X`, owner],
    ['another owner', ref, SUI_USDC_TYPE, `0x${'cd'.repeat(32)}`],
  ])('null for %s', (_, r, type, who) => {
    expect(suiCoinObjectBalance(bcs, r, type, who)).toBeNull();
  });
  it('null for bytes changed by one bit anywhere (the digest no longer matches)', () => {
    for (let i = 0; i < bcs.length; i++) {
      const b = Uint8Array.from(bcs);
      b[i]! ^= 1;
      expect(suiCoinObjectBalance(b, ref, SUI_USDC_TYPE, owner), `byte ${i}`).toBeNull();
    }
  });
  it.each([
    ['the gas coin form', { variant: 1 }],
    ['an Other struct form', { variant: 0 }],
    ['bytes after the end', { trailing: Uint8Array.of(0) }],
  ])('null for %s, even with its own digest', (_, o) => {
    const c = coin({ objectId: ref.objectId, version: 9n, owner, balance: 5n, ...o });
    expect(suiCoinObjectBalance(c.bcs, c.ref, SUI_USDC_TYPE, owner)).toBeNull();
  });
  it('null for anything that is not bytes or is cut short, never a throw', () => {
    const c = coin({ objectId: ref.objectId, version: 9n, owner, balance: 5n });
    expect(suiCoinObjectBalance('x' as unknown as Uint8Array, c.ref, SUI_USDC_TYPE, owner)).toBeNull();
    const cut = c.bcs.subarray(0, 60);
    expect(suiCoinObjectBalance(cut, coin({ objectId: ref.objectId, version: 9n, owner, balance: 5n, trailing: new Uint8Array(0) }).ref, SUI_USDC_TYPE, owner)).toBeNull();
  });
});

describe('BatchGetObjects with the object’s BCS', () => {
  const refs = [{ objectId: REAL_USDC_COIN.ref.objectId, version: REAL_USDC_COIN.ref.version }];
  const object = (withBcs: boolean) =>
    lenField(
      1,
      lenField(
        1,
        new Uint8Array([
          ...(withBcs ? lenField(1, new Uint8Array([...lenField(1, 'Object'), ...lenField(2, REAL_USDC_COIN.bcs)])) : []),
          ...lenField(2, REAL_USDC_COIN.ref.objectId),
          ...varintField(3, REAL_USDC_COIN.ref.version),
          ...lenField(4, REAL_USDC_COIN.ref.digest),
          ...lenField(5, new Uint8Array([...varintField(1, 1n), ...lenField(2, REAL_USDC_COIN.owner)])),
        ]),
      ),
    );
  it('asks for `bcs` only when told to', () => {
    const text = (b: Uint8Array) => new TextDecoder().decode(b);
    expect(SUI_COIN_BCS_READ_MASK).toEqual([...SUI_COIN_REF_READ_MASK, 'bcs']);
    expect(text(batchGetObjectsRequest(refs, true))).toContain('bcs');
    expect(text(batchGetObjectsRequest(refs))).not.toContain('bcs');
  });
  it('gives the bytes when asked, and refuses an answer without them', () => {
    expect(parseBatchGetObjects(object(true), refs, true)[0]).toMatchObject({ there: true, bcs: REAL_USDC_COIN.bcs });
    expect(() => parseBatchGetObjects(object(false), refs, true)).toThrow('without its BCS');
    expect(parseBatchGetObjects(object(true), refs)[0]).not.toHaveProperty('bcs');
  });
});

describe('the reader: a whole coin’s amount bound to exactly its coins', () => {
  it.each([['one coin', WHOLE], ['a merge', MERGED]])('%s: read with the coins’ own refs and amount, a bridge of that amount', (_, bytes) => {
    const r = read(bytes);
    expect(r.kind).toBe('whole_coin');
    expect(read(bytes, { coins: coinsOf(bytes), amount: 1_000_000n })).toMatchObject({ kind: 'bridge', amount: 1_000_000n, chain: 'sui' });
  });
  const other = (c: SuiObjectRef, k: 'objectId' | 'version' | 'digest'): SuiObjectRef =>
    ({ ...c, [k]: k === 'version' ? c.version + 1n : k === 'objectId' ? `0x${'ee'.repeat(32)}` : '11111111111111111111111111111111' }) as SuiObjectRef;
  it.each(['objectId', 'version', 'digest'] as const)('refused: a coin whose %s differs from the transaction’s', (k) => {
    for (const bytes of [WHOLE, MERGED]) {
      const coins = coinsOf(bytes);
      for (let i = 0; i < coins.length; i++) {
        const changed = coins.map((c, j) => (j === i ? other(c, k) : c));
        expect(read(bytes, { coins: changed, amount: 1_000_000n })).toEqual(amountNotOne);
      }
    }
  });
  it('refused: an amount for other coins (fewer, more, another order, another deposit’s, none)', () => {
    const merged = coinsOf(MERGED);
    const whole = coinsOf(WHOLE);
    for (const coins of [merged.slice(1), [...merged, whole[0]!], [...merged].reverse(), whole, []]) {
      expect(read(MERGED, { coins, amount: 1_000_000n })).toEqual(amountNotOne);
    }
    expect(read(WHOLE, { coins: merged, amount: 1_000_000n })).toEqual(amountNotOne);
    expect(read(WHOLE, { coins: 'x' as unknown as SuiObjectRef[], amount: 1_000_000n })).toEqual(amountNotOne);
  });
  it('refused: an amount that is no u64 above 0; another amount than the hub calls’ is not a bridge', () => {
    const coins = coinsOf(WHOLE);
    for (const amount of [0n, -1n, 1n << 64n, 1_000_000 as unknown as bigint]) expect(read(WHOLE, { coins, amount })).toEqual(amountNotOne);
    expect(read(WHOLE, { coins, amount: 2_000_000n }).kind).toBe('unread');
  });
  it('a split’s own amount stands: a whole-coin option beside it is ignored', () => {
    expect(read(SPLIT, { coins: coinsOf(SPLIT), amount: 7n })).toMatchObject({ kind: 'bridge', amount: 1_000_000n });
  });
  it('suiTransaction names the whole coin’s reading on its refusal, and signs nothing without the bound amount', () => {
    const tx = decodeSuiTransactionData(WHOLE);
    expect(suiTransaction(tx, BUILT.user, 'mainnet', { sodax })).toMatchObject({ ok: false, reason: 'sui_move_call', wholeCoin: { kind: 'whole_coin', coins: coinsOf(WHOLE) } });
    expect(suiTransaction(tx, BUILT.user, 'mainnet', { sodax: { ...sodax, wholeCoin: { coins: coinsOf(WHOLE), amount: 1_000_000n } } })).toMatchObject({ ok: true, send: 'sodax', deposit: { kind: 'bridge', amount: 1_000_000n } });
  });
});

describe('the demo: the amount valued, capped and shown', () => {
  const fixed = fixedMainnetDemoPrices();
  const big = bridgeOf(WHOLE, 20_000_000n);
  it('valued with the bound amount with both ends of its route live; refused without it or for other coins', () => {
    enable(['sodax-sui-bridge', 'sodax-base-bridge']);
    const wholeCoin = { coins: coinsOf(WHOLE), amount: 1_000_000n };
    expect(assessMainnetDemo(subject(WHOLE), nowMs, fixed, receivers, wholeCoin)).toMatchObject({
      ok: true,
      movements: [{ what: 'fee', symbol: 'SUI' }, { what: 'deposit', symbol: 'USDC', amount: 1_000_000n, usdMicros: 1_050_000n }],
      bridge: { toChain: 'Base' },
    });
    expect(assessMainnetDemo(subject(WHOLE), nowMs, fixed, 'shown', wholeCoin)).toMatchObject({ ok: true });
    expect(assessMainnetDemo(subject(WHOLE), nowMs, fixed, receivers)).toMatchObject({ ok: false, reason: 'mainnet_demo_unknown_call' });
    expect(assessMainnetDemo(subject(WHOLE), nowMs, fixed, receivers, { coins: coinsOf(MERGED), amount: 1_000_000n })).toMatchObject({ ok: false, reason: 'mainnet_demo_unknown_call' });
  });
  it('a balance above the cap is refused as over the cap', () => {
    enable(['sodax-sui-bridge', 'sodax-base-bridge']);
    expect(read(big, { coins: coinsOf(big), amount: 20_000_000n })).toMatchObject({ kind: 'bridge', amount: 20_000_000n });
    expect(assessMainnetDemo(subject(big), nowMs, fixed, receivers, { coins: coinsOf(big), amount: 20_000_000n })).toMatchObject({ ok: false, reason: 'mainnet_demo_over_cap' });
  });
  it('the decoder takes the option, and the decoded amount is never reused without it', () => {
    enable(['sodax-sui-bridge', 'sodax-base-bridge']);
    const d = decodeApprovalRequest(subject(WHOLE), { sodaxSui: { ...sodax, wholeCoin: { coins: coinsOf(WHOLE), amount: 1_000_000n } } });
    expect(d).toMatchObject({ send: 'sodax', deposit: { kind: 'bridge', amount: 1_000_000n } });
  });
});

describe('the window message’s suiWholeCoin', () => {
  const field = suiWholeCoinField({ coins: [REAL_USDC_COIN.ref], amount: REAL_USDC_COIN.balance });
  const own = { evm: '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed', stellar: 'GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ', sui: BUILT.user };
  const message = (extra: Record<string, unknown>) => ({
    v: 1, t: 'hana:approve-request', id: 'a'.repeat(32), appName: 'App', parentOrigin: 'https://app.example', kind: 'sui_tx', chain: 'sui', address: BUILT.user,
    bytes: WHOLE, context: { suiNetwork: 'mainnet' }, position: 1, queued: 1, ownAddresses: own, ...extra,
  });
  it('decimal strings on the wire, bigints back in the window', () => {
    expect(field).toEqual({ coins: [{ objectId: REAL_USDC_COIN.ref.objectId, version: '1144922990', digest: REAL_USDC_COIN.ref.digest }], amount: '2888766767' });
    expect(isSuiWholeCoinField(field)).toBe(true);
    expect(suiWholeCoinOf({ kind: 'sui_tx', chain: 'sui', suiWholeCoin: field })).toEqual({ coins: [REAL_USDC_COIN.ref], amount: REAL_USDC_COIN.balance });
    expect(suiWholeCoinOf({ kind: 'evm_tx', chain: 'evm', suiWholeCoin: field })).toBeNull();
  });
  it.each([
    ['an amount of 0', { ...field, amount: '0' }],
    ['an amount past a u64', { ...field, amount: (1n << 64n).toString() }],
    ['an amount with a leading zero', { ...field, amount: '01' }],
    ['no coins', { ...field, coins: [] }],
    ['a coin twice', { ...field, coins: [field.coins[0], field.coins[0]] }],
    ['a short digest', { ...field, coins: [{ ...field.coins[0], digest: '1111' }] }],
    ['an id that is not canonical', { ...field, coins: [{ ...field.coins[0], objectId: '0x2' }] }],
    ['a number version', { ...field, coins: [{ ...field.coins[0], version: 1 }] }],
    ['another key', { ...field, extra: 1 }],
  ])('refused: %s', (_, v) => {
    expect(isSuiWholeCoinField(v)).toBe(false);
  });
  it('the request carries it only on a Sui transaction beside ownAddresses', () => {
    expect(parseWindowMessage(message({ suiWholeCoin: field }), ['hana:approve-request'])).not.toBeNull();
    expect(parseWindowMessage(message({ suiWholeCoin: { ...field, amount: '0' } }), ['hana:approve-request'])).toBeNull();
    const { ownAddresses: _, ...bare } = message({ suiWholeCoin: field });
    expect(parseWindowMessage(bare, ['hana:approve-request'])).toBeNull();
  });
  it('a coin object built with another owner is not this owner’s', () => {
    const bcs = coinObjectBcs({ objectId: REAL_USDC_COIN.ref.objectId, version: 1n, owner: `0x${'aa'.repeat(32)}`, balance: 1n });
    expect(suiCoinObjectBalance(bcs, coin({ objectId: REAL_USDC_COIN.ref.objectId, version: 1n, owner: `0x${'aa'.repeat(32)}`, balance: 1n }).ref, SUI_USDC_TYPE, BUILT.user)).toBeNull();
  });
});
