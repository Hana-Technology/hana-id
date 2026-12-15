// Journear's reviewed program calls (src/reviewed-programs.ts; simpler approvals piece 6, piece C; D1078) and the
// summary's reading of them (src/decode/summary.ts, behind the window's switch `reviewedPrograms`):
// - the four entries as pinned, all unsigned and the swaps waiting on S1, so every one is absent: nothing changes;
// - the review gate (two different people of the two, a note and its hash, a decision; no open question);
// - with the entries signed (a test list only), the SDK's own requests for all 18 pairs and both bridges read as the
//   card, and every other shape (a fee, a wrong network, someone else's money) reads red;
// - P6's wrong-network test: the four payloads on test networks, OP, BNB, Polygon, Arbitrum, Ethereum and an unnamed
//   chain, all red in today's words;
// - one-byte mutation of a Base and a Stellar swap: every change reads as the same card, red, or today's reading.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { xdr } from '@stellar/stellar-base';
import type { Hex } from 'viem';
import { describe, expect, it } from 'vitest';
import { decodeApprovalRequest } from '../src/decode/request.ts';
import { type ApprovalSummary, PAYS_SOMEONE_ELSE_TEXT, RECEIVER_UNCHECKED_TEXT, type SummaryContext, summarizeApproval, summaryString, summaryTitle } from '../src/decode/summary.ts';
import type { ApprovalSubject } from '../src/approval.ts';
import { KNOWN_TOKENS, knownToken } from '../src/known-tokens.ts';
import { MAINNET_DEMO } from '../src/mainnet-demo.ts';
import { STELLAR_MAINNET_PASSPHRASE } from '../src/networks.ts';
import { PROGRAM_REVIEWERS, type ProgramReview, REVIEWED_PROGRAMS, type ReviewedProgramCall, isLiveReviewedCall, isSignedReview, liveReviewedCalls, sodaxReviewedReading } from '../src/reviewed-programs.ts';
import { REVIEWED_SODAX_LISTING, SODAX_HUB_ASSETS, SODAX_HUB_ASSET_NETWORKS } from '../src/sodax-hub-assets.ts';
import { STELLAR_TESTNET_PASSPHRASE, verifiedContract } from '../src/verified-contracts.ts';
import {
  AM_STELLAR,
  type Captured,
  EVM_USER,
  type EvmTx,
  FEE_SWAPS,
  NOW,
  NO_FEE_SWAPS,
  OTHER_EVM,
  SDK_FIXTURES,
  type StellarCall,
  WALLETS,
  baseDepositTo,
  baseSwapWith,
  bridgeFixture,
  depositOp,
  evmSubject,
  scArgs,
  stellarSubject,
  subjectOf,
  swapFixture,
} from './sodax-subjects.ts';
import { OTHER, USER } from './stellar-fixtures.ts';

const REPO = new URL('../../../', import.meta.url);
/** A review record of the right shape, for tests only: no entry of the build carries it. */
const TEST_REVIEW: ProgramReview = Object.freeze({ reviewer: 'Ting Tze Chuen', second: 'Mark Jones', date: '2026-12-15', note: 'docs/program-reviews/sodax/2026-12-15-test-only.md', noteSha256: '0'.repeat(64), decision: 'D1' });
const signed = (e: ReviewedProgramCall): ReviewedProgramCall => ({ ...e, review: TEST_REVIEW, waitsOn: [] });
/** Every entry signed and waiting on nothing: what the build would be once both people have signed and S1 is answered. */
const SIGNED: readonly ReviewedProgramCall[] = REVIEWED_PROGRAMS.map(signed);

const decode = (s: ApprovalSubject) => decodeApprovalRequest(s);
const reading = (s: ApprovalSubject, own: typeof WALLETS | { evm: string; stellar: string } | null = WALLETS, list: readonly ReviewedProgramCall[] = SIGNED) => sodaxReviewedReading(decode(s), s.address, { own, nowMs: NOW, list });
const ctx = (s: ApprovalSubject, extra: Partial<SummaryContext> = {}): SummaryContext => ({ address: s.address, nowMs: NOW, ...extra });
const summary = (s: ApprovalSubject, own: { evm: string; stellar: string } | null = WALLETS, list: readonly ReviewedProgramCall[] = SIGNED): ApprovalSummary => summarizeApproval(decode(s), ctx(s, { reviewedPrograms: { own, list } }));
const today = (s: ApprovalSubject): ApprovalSummary => summarizeApproval(decode(s), ctx(s));
const title = (s: ApprovalSummary) => summaryString(summaryTitle(s.headline), 'App');
const TOKENS: Record<string, { symbol: string; decimals: number }> = {
  'Base ETH': { symbol: 'ETH', decimals: 18 },
  'Base USDC': { symbol: 'USDC', decimals: 6 },
  'Base EURC': { symbol: 'EURC', decimals: 6 },
  'Stellar XLM': { symbol: 'XLM', decimals: 7 },
  'Stellar USDC': { symbol: 'USDC', decimals: 7 },
  'Stellar EURC': { symbol: 'EURC', decimals: 7 },
};
const BASE_SWAP = swapFixture('Base USDC → Stellar XLM');
const STELLAR_SWAP = swapFixture('Stellar XLM → Base USDC');
const BASE_BRIDGE = bridgeFixture('Base USDC → Stellar USDC');
const STELLAR_BRIDGE = bridgeFixture('Stellar USDC → Base USDC');
const FOUR: readonly (readonly [string, Captured])[] = [
  ['the Base swap', BASE_SWAP],
  ['the Base bridge', BASE_BRIDGE],
  ['the Stellar swap', STELLAR_SWAP],
  ['the Stellar bridge', STELLAR_BRIDGE],
];

describe('the entries as the build pins them', () => {
  it('holds exactly the four reviewed calls of the Sodax approvals plan (Base and Stellar; swap and bridge)', () => {
    expect(REVIEWED_PROGRAMS.map((e) => [e.id, e.reading, e.deliversOn, e.title])).toEqual([
      ['sodax-base-swap', 'swap', 'Stellar', 'Swap on Sodax'],
      ['sodax-base-bridge', 'bridge', 'Stellar', 'Move USDC to Stellar'],
      ['sodax-stellar-swap', 'swap', 'Base', 'Swap on Sodax'],
      ['sodax-stellar-bridge', 'bridge', 'Base', 'Move USDC to Base'],
    ]);
    expect(Object.isFrozen(REVIEWED_PROGRAMS) && REVIEWED_PROGRAMS.every((e) => Object.isFrozen(e) && Object.isFrozen(e.sources) && Object.isFrozen(e.code) && Object.isFrozen(e.waitsOn))).toBe(true);
  });

  it('is unsigned: no entry has its two-person review yet, so every one is absent', () => {
    for (const e of REVIEWED_PROGRAMS) {
      expect(e.review, e.id).toBeNull();
      expect(isLiveReviewedCall(e), e.id).toBe(false);
    }
    expect(liveReviewedCalls({ kind: 'evm', chainId: 8453 }, REVIEWED_PROGRAMS[0]!.program)).toEqual([]);
    expect(liveReviewedCalls({ kind: 'stellar', networkPassphrase: STELLAR_MAINNET_PASSPHRASE }, AM_STELLAR)).toEqual([]);
  });

  it('keeps both swap entries waiting on S1 (what happens to a swap that expires unfilled), the bridges on nothing', () => {
    expect(Object.fromEntries(REVIEWED_PROGRAMS.map((e) => [e.id, e.waitsOn]))).toEqual({ 'sodax-base-swap': ['S1'], 'sodax-base-bridge': [], 'sodax-stellar-swap': ['S1'], 'sodax-stellar-bridge': [] });
    // Signed but still waiting: still absent.
    for (const e of REVIEWED_PROGRAMS.filter((x) => x.reading === 'swap')) expect(isLiveReviewedCall({ ...e, review: TEST_REVIEW })).toBe(false);
  });

  it('names a program on Journear’s verified list for that exact network, with https sources at the pinned SDK version', () => {
    for (const e of REVIEWED_PROGRAMS) {
      expect(verifiedContract(e.chain, e.program)?.name, e.id).toBe('Sodax Asset Manager');
      expect(e.sources.length).toBeGreaterThanOrEqual(2);
      for (const s of e.sources) expect(s, e.id).toMatch(/^https:\/\//u);
      expect(e.sources.some((s) => s.includes('@sodax/types@2.2.0/'))).toBe(true);
    }
  });

  it('points at the upgrade watch’s records of every program its reading names (scripts/lib/reviewed-programs-record.ts)', () => {
    const record = readFileSync(new URL('scripts/lib/reviewed-programs-record.ts', REPO), 'utf8');
    for (const e of REVIEWED_PROGRAMS) for (const id of e.code) expect(record, `${e.id}: ${id}`).toContain(`id: '${id}'`);
  });

  it('a signed entry’s note exists and its sha256 matches (none signed yet: then nothing to check)', () => {
    for (const e of REVIEWED_PROGRAMS.filter((x) => x.review !== null)) {
      const path = new URL(e.review!.note, REPO);
      expect(existsSync(path), e.id).toBe(true);
      expect(createHash('sha256').update(readFileSync(path)).digest('hex'), e.id).toBe(e.review!.noteSha256);
      expect(existsSync(new URL(`docs/decisions/`, REPO))).toBe(true);
    }
  });
});

describe('the review gate', () => {
  it('takes only a whole four-eyes record', () => {
    expect(PROGRAM_REVIEWERS).toEqual(['Ting Tze Chuen', 'Mark Jones']);
    expect(isSignedReview(TEST_REVIEW)).toBe(true);
    expect(isSignedReview({ ...TEST_REVIEW, reviewer: 'Mark Jones', second: 'Ting Tze Chuen' })).toBe(true);
    const broken: readonly Partial<Record<keyof ProgramReview, unknown>>[] = [
      { second: 'Ting Tze Chuen' }, // the same person twice
      { reviewer: 'An agent' },
      { second: 'Someone else' },
      { date: '15 Dec 2026' },
      { note: 'notes/review.md' },
      { note: 'docs/program-reviews/sodax/review.md' },
      { noteSha256: 'ABC' },
      { noteSha256: '0'.repeat(63) },
      { decision: 'none' },
    ];
    for (const b of broken) expect(isSignedReview({ ...TEST_REVIEW, ...b } as ProgramReview), JSON.stringify(b)).toBe(false);
    expect(isSignedReview(null)).toBe(false);
    expect(isSignedReview(undefined)).toBe(false);
  });

  it('an entry missing either person, or waiting on anything, matches nothing', () => {
    const half = REVIEWED_PROGRAMS.map((e) => ({ ...e, waitsOn: [], review: { ...TEST_REVIEW, second: TEST_REVIEW.reviewer } }));
    const waiting = REVIEWED_PROGRAMS.map((e) => ({ ...e, review: TEST_REVIEW, waitsOn: ['S1' as const] }));
    for (const [, c] of FOUR) {
      expect(reading(subjectOf(c), WALLETS, half)).toBeNull();
      expect(reading(subjectOf(c), WALLETS, waiting)).toBeNull();
    }
  });
});

describe('as built: every entry unsigned, so the window reads exactly as today', () => {
  it.each([...SDK_FIXTURES.swaps, ...SDK_FIXTURES.bridges].map((c) => [`${c.name} (${c.fee ?? 'bridge'})`, c] as const))('%s', (_n, c) => {
    const s = subjectOf(c);
    expect(reading(s, WALLETS, REVIEWED_PROGRAMS)).toBeNull();
    // The switch on, with the build's own list (the default), and off: the same summary.
    expect(summarizeApproval(decode(s), ctx(s, { reviewedPrograms: { own: WALLETS } }))).toEqual(today(s));
    expect(today(s).warnings[0]?.code).toBe('cannot_explain');
    expect(today(s).warnings[0]?.level).toBe('danger');
  });
});

describe('with the entries signed (a test list): the SDK’s own requests', () => {
  it.each(NO_FEE_SWAPS.map((c) => [c.name, c] as const))('%s reads as the card', (name, c) => {
    const [fromName, toName] = name.split(' → ') as [string, string];
    const from = TOKENS[fromName]!;
    const to = TOKENS[toName]!;
    const s = subjectOf(c);
    const r = reading(s);
    expect(r).toMatchObject({ kind: 'card', entry: { reading: 'swap' }, send: { symbol: from.symbol, decimals: from.decimals, amount: BigInt(c.amount) }, get: { symbol: to.symbol, decimals: to.decimals, amount: 900_000n, atLeast: true }, receiver: c.chain === 'base' ? USER : EVM_USER });
    const sum = summary(s);
    expect(title(sum)).toBe('Swap on Sodax');
    expect(sum.warnings).toEqual([]);
    expect(sum.explainable).toBe(true);
    expect(sum.reviewed).toBe(true);
    expect(sum.lines).toEqual([]);
    expect(sum.programRow).toBeUndefined();
    expect(sum.movements).toHaveLength(2);
    const [send, get] = sum.movements!;
    expect(send).toMatchObject({ direction: 'out', unit: from.symbol, counterparty: c.chain === 'base' ? c.tx.to : AM_STELLAR, program: true, counterpartyName: 'Sodax Asset Manager', basis: 'exact' });
    expect(get).toMatchObject({ direction: 'in', bound: 'at_least', unit: to.symbol, counterparty: c.chain === 'base' ? USER : EVM_USER, network: c.chain === 'base' ? 'Stellar' : 'Base', basis: 'exact' });
    // The network, the fee and the account stay the generic reading's.
    expect(sum.network).toEqual(today(s).network);
    expect(sum.fee).toEqual(today(s).fee);
  });

  it('shows "−10 USDC" and "+ at least 9.87 XLM" for the plan’s example amounts (the rows’ own numbers)', () => {
    const c = swapFixture('Base USDC → Stellar XLM');
    const tx = baseSwapWith(c, (i) => ({ ...i, minOutputAmount: 98_700_000n }));
    const sum = summary(evmSubject(tx));
    expect(sum.movements!.map((m) => [m.amount, m.unit, m.bound])).toEqual([
      ['1', 'USDC', undefined],
      ['9.87', 'XLM', 'at_least'],
    ]);
  });

  it.each([
    ['Base USDC → Stellar USDC', 'Move USDC to Stellar', '1', 'Stellar', USER],
    ['Stellar USDC → Base USDC', 'Move USDC to Base', '1', 'Base', EVM_USER],
  ] as const)('the bridge %s reads as the card: exactly the deposit arrives', (name, t, amount, network, receiver) => {
    const s = subjectOf(bridgeFixture(name));
    const sum = summary(s);
    expect(title(sum)).toBe(t);
    expect(sum.warnings).toEqual([]);
    expect(sum.movements!.map((m) => [m.direction, m.amount, m.unit, m.bound, m.network, m.counterparty])).toEqual([
      ['out', amount, 'USDC', undefined, undefined, name.startsWith('Base') ? bridgeFixture(name).tx.to : AM_STELLAR],
      ['in', amount, 'USDC', undefined, network, receiver],
    ]);
  });

  it.each(FEE_SWAPS.map((c) => [`${c.name} (${c.fee} fee)`, c] as const))('%s: a partner fee is not read before piece D, so today’s red', (_n, c) => {
    const s = subjectOf(c);
    expect(reading(s)).toBeNull();
    expect(summary(s)).toEqual(today(s));
  });

  it('without the vault’s ownAddresses: no card (today’s reading)', () => {
    for (const [, c] of FOUR) {
      const s = subjectOf(c);
      expect(reading(s, null)).toBeNull();
      expect(summary(s, null)).toEqual(today(s));
    }
  });

  it('ownAddresses whose signing chain’s address isn’t the request’s are not taken: no card', () => {
    expect(reading(subjectOf(BASE_SWAP), { evm: OTHER_EVM, stellar: USER })).toBeNull();
    expect(reading(subjectOf(STELLAR_SWAP), { evm: EVM_USER, stellar: OTHER })).toBeNull();
  });
});

describe('with the entries signed: someone else’s money is red', () => {
  it('W8, the receiver isn’t the user’s: "This pays someone else, not you." with the receiver whole', () => {
    const s = subjectOf(BASE_SWAP);
    const r = reading(s, { evm: EVM_USER, stellar: OTHER });
    expect(r).toMatchObject({ kind: 'red', line: 'someone_else', address: USER });
    const sum = summary(s, { evm: EVM_USER, stellar: OTHER });
    expect(sum.warnings[0]).toMatchObject({ level: 'danger', code: 'pays_someone_else', short: [PAYS_SOMEONE_ELSE_TEXT] });
    expect(summaryString(sum.warnings[0]!.text, 'App')).toBe(`${PAYS_SOMEONE_ELSE_TEXT} It goes to ${USER}.`);
    expect(sum.warnings.some((w) => w.code === 'cannot_explain')).toBe(false);
    expect(sum.explainable).toBe(false);
    expect(sum.movements).toBeUndefined();
    expect(sum.headline).toEqual(today(s).headline);
    // The bridge the same way.
    expect(reading(subjectOf(STELLAR_BRIDGE), { evm: OTHER_EVM, stellar: USER })).toMatchObject({ kind: 'red', line: 'someone_else', address: EVM_USER });
    expect(reading(subjectOf(BASE_BRIDGE), { evm: EVM_USER, stellar: OTHER })).toMatchObject({ kind: 'red', line: 'someone_else', address: USER });
  });

  it('W8, the deposit goes to another hub wallet: red, with or without ownAddresses', () => {
    const s = evmSubject(baseDepositTo(BASE_SWAP, '0xe72338645575223efA8c6063246e07D952F2514C'));
    for (const own of [WALLETS, null]) {
      expect(reading(s, own)).toEqual({ kind: 'red', entry: SIGNED[0], line: 'someone_else' });
      expect(summary(s, own).warnings[0]).toMatchObject({ code: 'pays_someone_else', text: [PAYS_SOMEONE_ELSE_TEXT] });
    }
  });

  it('W8, the intent’s creator or source isn’t the user’s', () => {
    for (const change of [(i: Parameters<Parameters<typeof baseSwapWith>[1]>[0]) => ({ ...i, creator: '0xe72338645575223efA8c6063246e07D952F2514C' as Hex }), (i: Parameters<Parameters<typeof baseSwapWith>[1]>[0]) => ({ ...i, srcAddress: OTHER_EVM.toLowerCase() as Hex }), (i: Parameters<Parameters<typeof baseSwapWith>[1]>[0]) => ({ ...i, srcChain: 23n })]) {
      expect(reading(evmSubject(baseSwapWith(BASE_SWAP, change)))).toMatchObject({ kind: 'red', line: 'someone_else' });
    }
  });

  it('W7, it pays out on a chain Journear has no reading for: "Journear can’t check who gets paid."', () => {
    const s = evmSubject(baseSwapWith(BASE_SWAP, (i) => ({ ...i, dstChain: 23n, dstAddress: EVM_USER.toLowerCase() as Hex })));
    expect(reading(s)).toMatchObject({ kind: 'red', line: 'unchecked_chain' });
    expect(summary(s).warnings[0]).toMatchObject({ level: 'danger', code: 'receiver_unchecked', text: [RECEIVER_UNCHECKED_TEXT] });
  });

  it('a swap back to the chain it came from is not an entry’s direction: today’s reading', () => {
    const s = evmSubject(baseSwapWith(BASE_SWAP, (i) => ({ ...i, dstChain: 30n, dstAddress: EVM_USER.toLowerCase() as Hex, outputToken: SODAX_HUB_ASSETS[0]!.hubAsset as Hex })));
    expect(reading(s)).toBeNull();
  });

  it.each([
    ['a named solver', (i: Parameters<Parameters<typeof baseSwapWith>[1]>[0]) => ({ ...i, solver: OTHER_EVM as Hex })],
    ['a partly fillable intent', (i: Parameters<Parameters<typeof baseSwapWith>[1]>[0]) => ({ ...i, allowPartialFill: true })],
    ['no deadline', (i: Parameters<Parameters<typeof baseSwapWith>[1]>[0]) => ({ ...i, deadline: 0n })],
    ['a deadline more than an hour away', (i: Parameters<Parameters<typeof baseSwapWith>[1]>[0]) => ({ ...i, deadline: BigInt(NOW / 1000 + 3601) })],
    ['an unlisted output', (i: Parameters<Parameters<typeof baseSwapWith>[1]>[0]) => ({ ...i, outputToken: OTHER_EVM as Hex })],
    ['intent data (a hook)', (i: Parameters<Parameters<typeof baseSwapWith>[1]>[0]) => ({ ...i, data: '0x02' as Hex })],
    ['an intent spending less than the deposit', (i: Parameters<Parameters<typeof baseSwapWith>[1]>[0]) => ({ ...i, inputAmount: i.inputAmount - 1n })],
  ] as const)('anything else is today’s red: %s', (_n, change) => {
    const s = evmSubject(baseSwapWith(BASE_SWAP, change));
    expect(reading(s)).toBeNull();
    expect(summary(s)).toEqual(today(s));
  });

  it('a Stellar deposit in a fee bump, or beside another operation, is today’s reading', () => {
    const op = depositOp(scArgs(STELLAR_SWAP.tx as StellarCall));
    expect(reading(stellarSubject([op], { feeBump: true }))).toBeNull();
    expect(reading(stellarSubject([op, op]))).toBeNull();
  });
});

describe('P6’s wrong-network test: a listed program on another network is not trusted', () => {
  const evmPayloads = FOUR.filter(([, c]) => c.chain === 'base');
  const stellarPayloads = FOUR.filter(([, c]) => c.chain === 'stellar');
  const ETH_AM = '0x39E77f86C1B1f3fbAb362A82b49D2E86C09659B4' as Hex;
  const cases: readonly (readonly [string, number, Hex | undefined])[] = [
    ['Base Sepolia (a test network)', 84532, undefined],
    ['OP (the same address is Sodax’s asset manager there)', 10, undefined],
    ['BNB Chain (the same)', 56, undefined],
    ['Polygon (the same)', 137, undefined],
    ['Arbitrum (the same)', 42161, undefined],
    ['Ethereum, to its own asset manager', 1, ETH_AM],
    ['Polygon, to Ethereum’s asset manager address (bnUSD there)', 137, ETH_AM],
    ['an unnamed chain', 987_654_321, undefined],
  ];
  for (const [name, c] of evmPayloads) {
    it.each(cases)(`${name} on %s: red, in today’s words`, (_n, chainId, to) => {
      const s = subjectOf(c, { chainId, ...(to ? { to } : {}) });
      expect(reading(s)).toBeNull();
      const sum = summary(s);
      expect(sum).toEqual(today(s));
      expect(sum.warnings.some((w) => w.level === 'danger')).toBe(true);
      expect(sum.reviewed).toBeUndefined();
    });
  }
  for (const [name, c] of stellarPayloads) {
    it(`${name} on Stellar’s test network: red, in today’s words`, () => {
      const s = subjectOf(c, { passphrase: STELLAR_TESTNET_PASSPHRASE });
      expect(reading(s)).toBeNull();
      const sum = summary(s);
      expect(sum).toEqual(today(s));
      expect(sum.warnings.some((w) => w.level === 'danger')).toBe(true);
    });
  }
});

describe('one-byte mutation: every change reads as a card with the same receiver and amounts sent, red, or today’s reading', () => {
  // A card after a change may differ only where the bytes changed what it shows: the minimum (the intent's own
  // number, shown as it is), never the receiver, what is sent, or the token and chain of what comes out.
  type Card = Extract<NonNullable<ReturnType<typeof reading>>, { kind: 'card' }>;
  const steady = (r: Card, good: Card) => r.entry.id === good.entry.id && r.receiver === good.receiver && r.program === good.program && r.send.amount === good.send.amount && r.send.symbol === good.send.symbol && r.get.symbol === good.get.symbol && r.get.chain === good.get.chain && r.hubWallet === good.hubWallet;

  it('the Base swap’s calldata', () => {
    const tx = BASE_SWAP.tx as EvmTx;
    const good = reading(subjectOf(BASE_SWAP)) as Card;
    expect(good.kind).toBe('card');
    const bytes = Buffer.from(tx.data.slice(2), 'hex');
    for (let i = 0; i < bytes.length; i++) {
      const b = Buffer.from(bytes);
      b[i] = b[i]! ^ 0x01;
      const r = reading(evmSubject({ ...tx, data: `0x${b.toString('hex')}` }));
      if (r?.kind === 'card') expect(steady(r, good), `byte ${i}`).toBe(true);
    }
  });

  it('the Stellar swap’s hub calls', () => {
    const args = scArgs(STELLAR_SWAP.tx as StellarCall);
    const good = reading(subjectOf(STELLAR_SWAP)) as Card;
    expect(good.kind).toBe('card');
    const data = Buffer.from(args[4]!.bytes());
    for (let i = 0; i < data.length; i++) {
      const b = Buffer.from(data);
      b[i] = b[i]! ^ 0x01;
      const r = reading(stellarSubject([depositOp([...args.slice(0, 4), xdr.ScVal.scvBytes(b)])]));
      if (r?.kind === 'card') expect(steady(r, good), `byte ${i}`).toBe(true);
    }
  });
});

describe('the hub-asset table', () => {
  it('has the six assets the mainnet demo pins, each with its hub asset (from @sodax/sdk 2.2.0’s packaged config)', () => {
    const demo = [
      ['Base', 'native', MAINNET_DEMO.evm[8453]!.native.sodaxHubAsset],
      ...Object.entries(MAINNET_DEMO.evm[8453]!.tokens).map(([t, a]) => ['Base', t, a.sodaxHubAsset]),
      ['Stellar', 'native', MAINNET_DEMO.stellar.native.sodaxHubAsset],
      ...Object.entries(MAINNET_DEMO.stellar.assets).map(([t, a]) => ['Stellar', t, a.sodaxHubAsset]),
    ].map(([c, t, h]) => [c, t, (h as string).toLowerCase()]);
    expect(SODAX_HUB_ASSETS.map((h) => [h.chain, h.spoke, h.hubAsset.toLowerCase()])).toEqual(demo);
  });

  it('takes every symbol and decimals from Journear’s token list (or the chain’s coin), never its own', () => {
    for (const h of SODAX_HUB_ASSETS) {
      const net = SODAX_HUB_ASSET_NETWORKS[h.chain];
      if (h.spoke === 'native') {
        expect([h.symbol, h.decimals]).toEqual(h.chain === 'Base' ? ['ETH', 18] : ['XLM', 7]);
        if (h.assetContract) expect(knownToken(net, h.assetContract, KNOWN_TOKENS)?.symbol).toBe('XLM');
        continue;
      }
      const listed = knownToken(net, h.spoke, KNOWN_TOKENS);
      expect(listed, h.spoke).not.toBeNull();
      expect([listed!.symbol, listed!.decimals]).toEqual([h.symbol, h.decimals]);
      if (h.assetContract) expect(knownToken(net, h.assetContract, KNOWN_TOKENS)?.symbol).toBe(h.symbol);
    }
  });

  it('is the reviewed reading’s listing, Base 8453 and Stellar’s public network only', () => {
    expect(Object.keys(REVIEWED_SODAX_LISTING.evm)).toEqual(['8453']);
    expect(REVIEWED_SODAX_LISTING.stellar.native.assetContract).toBe('CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA');
    expect(Object.keys(REVIEWED_SODAX_LISTING.stellar.assets).sort()).toEqual(Object.keys(MAINNET_DEMO.stellar.assets).sort());
  });
});
