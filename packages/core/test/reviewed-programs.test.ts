// Journear's reviewed program calls (src/reviewed-programs.ts; simpler approvals piece 6, piece C; D1078) and the
// summary's reading of them (src/decode/summary.ts, behind the window's switch `reviewedPrograms`):
// - the four entries as pinned, all unsigned and the swaps waiting on S1, so every one is absent: nothing changes;
// - the review gate (two different people of the two, the entry's own identity, its note in the checked-in table with
//   a non-zero hash, a decision; no open question);
// - with the entries signed (a test list only), the SDK's own requests for all 18 pairs and both bridges read as the
//   card, and every other shape (a fee, a wrong network, someone else's money) reads red;
// - P6's wrong-network test: the four payloads on test networks, OP, BNB, Polygon, Arbitrum, Ethereum and an unnamed
//   chain, all red in today's words;
// - one-byte mutation of a Base and a Stellar swap: every change reads as the same card, red, or today's reading.
// - the review records against the real files (the notes table is exactly docs/program-reviews/; each signed entry's
//   note, decision and reviewers);
// - what the vault sends decides what can show: no ownAddresses for someone else's receiver (so today's red there),
//   W8 for another hub wallet and W7 from the bytes alone, and the hour that counts is the vault's;
// - the sample partner's own unsigned requests (its buildSwap and buildBridge), and the bridge one field at a time.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { StrKey, xdr } from '@stellar/stellar-base';
import { type Hex, decodeFunctionData, encodeFunctionData } from 'viem';
import { describe, expect, it } from 'vitest';
import { decodeApprovalRequest } from '../src/decode/request.ts';
import { type ApprovalSummary, PAYS_SOMEONE_ELSE_TEXT, RECEIVER_UNCHECKED_TEXT, type SummaryContext, summarizeApproval, summaryString, summaryTitle } from '../src/decode/summary.ts';
import type { ApprovalSubject } from '../src/approval.ts';
import { KNOWN_TOKENS, knownToken } from '../src/known-tokens.ts';
import { MAINNET_DEMO, sodaxOwnAddresses } from '../src/mainnet-demo.ts';
import { STELLAR_MAINNET_PASSPHRASE } from '../src/networks.ts';
import { PROGRAM_REVIEWERS, PROGRAM_REVIEW_NOTES, type ProgramReview, REVIEWED_PROGRAMS, type ReviewedProgramCall, isLiveReviewedCall, isSignedReview, liveReviewedCalls, reviewNotePath, sodaxReviewedReading } from '../src/reviewed-programs.ts';
import { REVIEWED_SODAX_LISTING, SODAX_HUB_ASSETS, SODAX_HUB_ASSET_NETWORKS } from '../src/sodax-hub-assets.ts';
import { STELLAR_TESTNET_PASSPHRASE, verifiedContract } from '../src/verified-contracts.ts';
import {
  AM_STELLAR,
  type Captured,
  type HubCall,
  HUB_APPROVE_ABI,
  HUB_TRANSFER_ABI,
  HUB_VAULT_ABI,
  SAMPLE_FIXTURES,
  baseCallsWith,
  baseOuterWith,
  stellarCallsWith,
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
const TEST_DATE = '2026-12-15';
/** A test-only note hash (the hash of no note) and the test notes table that holds it for each entry's path. */
const TEST_HASH = 'ab'.repeat(32);
const reviewOf = (e: ReviewedProgramCall): ProgramReview => Object.freeze({ reviewer: 'Ting Tze Chuen', second: 'Mark Jones', date: TEST_DATE, note: reviewNotePath(e, TEST_DATE), noteSha256: TEST_HASH, decision: 'D1', entry: e.id, program: e.program, code: e.code });
const TEST_NOTES: Readonly<Record<string, string>> = Object.freeze(Object.fromEntries(REVIEWED_PROGRAMS.map((e) => [reviewNotePath(e, TEST_DATE), TEST_HASH])));
const signed = (e: ReviewedProgramCall): ReviewedProgramCall => ({ ...e, review: reviewOf(e), waitsOn: [] });
/** Every entry signed and waiting on nothing: what the build would be once both people have signed and S1 is answered. */
const SIGNED: readonly ReviewedProgramCall[] = REVIEWED_PROGRAMS.map(signed);
const E0 = REVIEWED_PROGRAMS[0]!;
const TEST_REVIEW = reviewOf(E0);

const decode = (s: ApprovalSubject) => decodeApprovalRequest(s);
const reading = (s: ApprovalSubject, own: typeof WALLETS | { evm: string; stellar: string } | null = WALLETS, list: readonly ReviewedProgramCall[] = SIGNED) => sodaxReviewedReading(decode(s), s.address, { own, nowMs: NOW, list, notes: TEST_NOTES });
const ctx = (s: ApprovalSubject, extra: Partial<SummaryContext> = {}): SummaryContext => ({ address: s.address, nowMs: NOW, ...extra });
const summary = (s: ApprovalSubject, own: { evm: string; stellar: string } | null = WALLETS, list: readonly ReviewedProgramCall[] = SIGNED): ApprovalSummary => summarizeApproval(decode(s), ctx(s, { reviewedPrograms: { own, list, notes: TEST_NOTES } }));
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
    for (const e of REVIEWED_PROGRAMS.filter((x) => x.reading === 'swap')) expect(isLiveReviewedCall({ ...e, review: reviewOf(e) }, TEST_NOTES)).toBe(false);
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

});

// The real files: the notes table is exactly the notes on disk, and every signed entry's record matches its note, its
// decision and the procedure's two named reviewers. None is signed yet, so the per-entry part checks nothing today;
// `reviewFileProblems` is shown working on a note written to a temporary folder below.
const PROCEDURE = readFileSync(new URL('docs/program-review.md', REPO), 'utf8');
const sha256 = (b: Uint8Array | string) => createHash('sha256').update(b).digest('hex');
function notesOnDisk(root: URL): Record<string, string> {
  const dir = new URL('docs/program-reviews/', root);
  if (!existsSync(dir)) return {};
  const out: Record<string, string> = {};
  for (const partner of readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory())) {
    for (const f of readdirSync(new URL(`${partner.name}/`, dir)).filter((x) => x.endsWith('.md'))) out[`docs/program-reviews/${partner.name}/${f}`] = sha256(readFileSync(new URL(`${partner.name}/${f}`, dir)));
  }
  return out;
}
/** Why `e`'s review doesn't hold against the files under `root`: [] when it does. */
function reviewFileProblems(e: ReviewedProgramCall, root: URL, notes: Readonly<Record<string, string>>): string[] {
  const r = e.review;
  if (r === null) return ['unsigned'];
  const problems: string[] = [];
  if (!isSignedReview(r, e, notes)) problems.push('the record fails the gate');
  const note = new URL(r.note, root);
  if (!existsSync(note)) problems.push(`no note at ${r.note}`);
  else if (sha256(readFileSync(note)) !== r.noteSha256) problems.push('the note’s sha256 differs');
  const decisions = readdirSync(new URL('docs/decisions/', root));
  if (!decisions.some((f) => f.startsWith(`${r.decision}-`))) problems.push(`no decision file ${r.decision}`);
  for (const who of [r.reviewer, r.second]) if (!PROCEDURE.includes(who)) problems.push(`${who} isn’t named in the procedure`);
  return problems;
}

describe('the review records against the real files', () => {
  it('the build’s notes table is exactly the notes under docs/program-reviews/, by sha256 (none yet)', () => {
    expect(PROGRAM_REVIEW_NOTES).toEqual(notesOnDisk(REPO));
    for (const h of Object.values(PROGRAM_REVIEW_NOTES)) expect(h).not.toBe('0'.repeat(64));
  });

  it('the procedure names the two reviewers', () => {
    for (const who of PROGRAM_REVIEWERS) expect(PROCEDURE, who).toContain(who);
  });

  it('every signed entry’s record holds against its note, its decision and the procedure (none signed yet)', () => {
    for (const e of REVIEWED_PROGRAMS.filter((x) => x.review !== null)) expect(reviewFileProblems(e, REPO, PROGRAM_REVIEW_NOTES), e.id).toEqual([]);
  });

  it('the check works: a note written to a folder, then changed, missing, or with a decision that doesn’t exist', () => {
    const root = pathToFileURL(`${mkdtempSync(join(tmpdir(), 'program-review-'))}/`);
    try {
      mkdirSync(new URL('docs/decisions/', root), { recursive: true });
      writeFileSync(new URL('docs/decisions/D7-test.md', root), 'x');
      const note = reviewNotePath(E0, TEST_DATE);
      mkdirSync(new URL('docs/program-reviews/sodax/', root), { recursive: true });
      writeFileSync(new URL(note, root), '# A test note\n');
      const review = { ...reviewOf(E0), noteSha256: sha256('# A test note\n'), decision: 'D7' };
      const e = { ...E0, review };
      const notes = notesOnDisk(root);
      expect(notes).toEqual({ [note]: review.noteSha256 });
      expect(reviewFileProblems(e, root, notes)).toEqual([]);
      expect(reviewFileProblems({ ...e, review: { ...review, decision: 'D8' } }, root, notes)).toEqual(['no decision file D8']);
      writeFileSync(new URL(note, root), '# A changed note\n');
      expect(reviewFileProblems(e, root, notesOnDisk(root))).toEqual(['the record fails the gate', 'the note’s sha256 differs']);
      rmSync(new URL(note, root));
      expect(reviewFileProblems(e, root, notesOnDisk(root))).toEqual(['the record fails the gate', `no note at ${note}`]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('the review gate', () => {
  it('takes only a whole four-eyes record of the entry itself, with its note in the checked-in table', () => {
    expect(PROGRAM_REVIEWERS).toEqual(['Ting Tze Chuen', 'Mark Jones']);
    expect(isSignedReview(TEST_REVIEW, E0, TEST_NOTES)).toBe(true);
    expect(isSignedReview({ ...TEST_REVIEW, reviewer: 'Mark Jones', second: 'Ting Tze Chuen' }, E0, TEST_NOTES)).toBe(true);
    const broken: readonly Partial<Record<keyof ProgramReview, unknown>>[] = [
      { second: 'Ting Tze Chuen' }, // the same person twice
      { reviewer: 'An agent' },
      { second: 'Someone else' },
      { date: '15 Dec 2026' },
      { date: '2026-12-16' }, // the note's path names another date
      { note: 'notes/review.md' },
      { note: 'docs/program-reviews/sodax/review.md' },
      { note: reviewNotePath(REVIEWED_PROGRAMS[1]!, TEST_DATE) }, // another entry's note
      { noteSha256: 'ABC' },
      { noteSha256: '0'.repeat(63) },
      { noteSha256: '0'.repeat(64) }, // the zero hash
      { noteSha256: 'cd'.repeat(32) }, // not the table's hash for that note
      { decision: 'none' },
      { entry: 'sodax-base-bridge' }, // another entry's record
      { program: AM_STELLAR },
      { code: [] },
      { code: [...E0.code].reverse() },
    ];
    for (const b of broken) expect(isSignedReview({ ...TEST_REVIEW, ...b } as ProgramReview, E0, TEST_NOTES), JSON.stringify(b)).toBe(false);
    expect(isSignedReview(null, E0)).toBe(false);
    expect(isSignedReview(undefined, E0)).toBe(false);
  });

  it('a record whose note isn’t in the build’s table (empty today) is no review, whatever it says', () => {
    expect(isSignedReview(TEST_REVIEW, E0)).toBe(false);
    expect(isSignedReview(TEST_REVIEW, E0, PROGRAM_REVIEW_NOTES)).toBe(false);
    expect(isLiveReviewedCall({ ...E0, review: TEST_REVIEW, waitsOn: [] })).toBe(false);
    for (const [, c] of FOUR) expect(sodaxReviewedReading(decode(subjectOf(c)), subjectOf(c).address, { own: WALLETS, nowMs: NOW, list: SIGNED })).toBeNull();
  });

  it('an entry missing either person, or waiting on anything, matches nothing', () => {
    const half = REVIEWED_PROGRAMS.map((e) => ({ ...e, waitsOn: [], review: { ...reviewOf(e), second: reviewOf(e).reviewer } }));
    const waiting = REVIEWED_PROGRAMS.map((e) => ({ ...e, review: reviewOf(e), waitsOn: ['S1' as const] }));
    // One entry's record on another entry: none counts.
    const swapped = REVIEWED_PROGRAMS.map((e, i) => ({ ...e, waitsOn: [], review: reviewOf(REVIEWED_PROGRAMS[(i + 1) % 4]!) }));
    for (const [, c] of FOUR) {
      expect(reading(subjectOf(c), WALLETS, half)).toBeNull();
      expect(reading(subjectOf(c), WALLETS, waiting)).toBeNull();
      expect(reading(subjectOf(c), WALLETS, swapped)).toBeNull();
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

describe('what the vault sends decides what can show (the vault’s sodaxOwnAddresses, then the window)', () => {
  const vaultSends = (s: ApprovalSubject, wallets: { evm: string; stellar: string }, nowMs = NOW) => sodaxOwnAddresses(s, wallets, { listing: MAINNET_DEMO, nowMs });

  it('a swap paying another account: the vault sends no ownAddresses, so the window shows today’s red, not W8', () => {
    // The session's wallets are EVM_USER and OTHER; the swap pays USER, someone else's account for this session.
    const s = subjectOf(BASE_SWAP);
    const session = { evm: EVM_USER, stellar: OTHER };
    expect(vaultSends(s, session)).toBeNull();
    expect(reading(s, vaultSends(s, session))).toBeNull();
    expect(summary(s, vaultSends(s, session))).toEqual(today(s));
    // W8 for a receiver shows only if ownAddresses came with it, which the vault never sends for such a swap.
    expect(reading(s, session)).toMatchObject({ kind: 'red', line: 'someone_else' });
  });

  it('W8 for another hub wallet and W7 come from the bytes alone: they show although the vault sends nothing', () => {
    const hub = evmSubject(baseDepositTo(BASE_SWAP, '0xe72338645575223efA8c6063246e07D952F2514C'));
    expect(vaultSends(hub, WALLETS)).toBeNull();
    expect(reading(hub, vaultSends(hub, WALLETS))).toMatchObject({ kind: 'red', line: 'someone_else' });
    const w7 = evmSubject(baseSwapWith(BASE_SWAP, (i) => ({ ...i, dstChain: 23n, dstAddress: EVM_USER.toLowerCase() as Hex })));
    expect(vaultSends(w7, WALLETS)).toBeNull();
    expect(reading(w7, vaultSends(w7, WALLETS))).toMatchObject({ kind: 'red', line: 'unchecked_chain' });
  });

  it('the hour that counts is the vault’s: a deadline over an hour away by its clock gets no ownAddresses, so no card, whatever the device’s clock says', () => {
    const s = evmSubject(baseSwapWith(BASE_SWAP, (i) => ({ ...i, deadline: BigInt(NOW / 1000 + 3601) })));
    expect(vaultSends(s, WALLETS)).toBeNull();
    const deviceFast = NOW + 3_600_000;
    const r = sodaxReviewedReading(decode(s), s.address, { own: vaultSends(s, WALLETS), nowMs: deviceFast, list: SIGNED, notes: TEST_NOTES });
    expect(r).toBeNull();
    // Had ownAddresses come with it, a device clock an hour fast would pass the window's own check: the vault's is
    // the one that holds.
    expect(sodaxReviewedReading(decode(s), s.address, { own: WALLETS, nowMs: deviceFast, list: SIGNED, notes: TEST_NOTES })?.kind).toBe('card');
    // Within the hour, the vault sends them and the card shows.
    const ok = subjectOf(BASE_SWAP);
    expect(vaultSends(ok, WALLETS)).toEqual(WALLETS);
    expect(reading(ok, vaultSends(ok, WALLETS))?.kind).toBe('card');
  });
});

describe('the sample partner’s own unsigned requests (its buildSwap and buildBridge, fixtures/sodax-sample-requests.json)', () => {
  const all = [...SAMPLE_FIXTURES.swaps, ...SAMPLE_FIXTURES.bridges];

  it('holds all 18 swaps and both bridges, built by the sample at the pinned SDK', () => {
    expect(SAMPLE_FIXTURES.swaps).toHaveLength(18);
    expect(SAMPLE_FIXTURES.bridges.map((b) => b.name)).toEqual(['Base USDC → Stellar USDC', 'Stellar USDC → Base USDC']);
    expect(SAMPLE_FIXTURES.source).toMatch(/^the sample partner @ [0-9a-f]{8} \(its buildSwap and buildBridge\), @sodax\/sdk 2\.2\.0/u);
    expect([SAMPLE_FIXTURES.user, SAMPLE_FIXTURES.evmUser]).toEqual([USER, EVM_USER]);
  });

  it.each(all.map((c) => [c.name, c] as const))('%s: the vault sends ownAddresses; unsigned, today’s window; signed, the card', (name, c) => {
    const s = subjectOf(c);
    expect(sodaxOwnAddresses(s, WALLETS, { listing: MAINNET_DEMO, nowMs: NOW })).toEqual(WALLETS);
    expect(reading(s, WALLETS, REVIEWED_PROGRAMS)).toBeNull();
    expect(summarizeApproval(decode(s), ctx(s, { reviewedPrograms: { own: WALLETS } }))).toEqual(today(s));
    const r = reading(s);
    expect(r?.kind, name).toBe('card');
    if (r?.kind !== 'card') return;
    const [fromName, toName] = name.split(' → ') as [string, string];
    expect([r.send.symbol, r.send.amount]).toEqual([TOKENS[fromName]!.symbol, BigInt(c.amount)]);
    expect(r.get.symbol).toBe(TOKENS[toName]!.symbol);
    expect(r.receiver).toBe(c.chain === 'base' ? USER : EVM_USER);
    if ('minOutput' in c) expect([r.get.amount, r.get.atLeast]).toEqual([BigInt(c.minOutput as string), true]);
    if ('delivered' in c) expect([r.get.amount, r.get.atLeast]).toEqual([BigInt(c.delivered as string), false]);
  });

  it('the plan’s example: 10 USDC from Base to XLM reads "−10 USDC" and "at least 9.8703 XLM"', () => {
    const c = SAMPLE_FIXTURES.swaps.find((x) => x.name === 'Base USDC → Stellar XLM')!;
    const r = reading(subjectOf(c));
    expect(r).toMatchObject({ kind: 'card', send: { symbol: 'USDC', amount: 10_000_000n }, get: { symbol: 'XLM', amount: 98_703_000n, atLeast: true, chain: 'Stellar' } });
  });
});

describe('the bridge, one field at a time: each change reads red or today’s, never a card', () => {
  type Out = 'today' | 'someone_else';
  const decodeAny = decodeFunctionData as unknown as (o: { abi: readonly unknown[]; data: Hex }) => { args: readonly unknown[] };
  const encodeAny = encodeFunctionData as unknown as (o: { abi: readonly unknown[]; functionName: string; args: readonly unknown[] }) => Hex;
  const recode = (call: HubCall, abi: readonly unknown[], name: string, f: (args: unknown[]) => unknown[]): HubCall => [call[0], call[1], encodeAny({ abi, functionName: name, args: f([...decodeAny({ abi, data: call[2] }).args]) })];
  const at = (i: number, f: (c: HubCall) => HubCall) => (calls: HubCall[]) => calls.map((c, j) => (j === i ? f(c) : c));
  const plusOne = (k: number) => (a: unknown[]) => a.map((v, i) => (i === k ? (v as bigint) + 1n : v));
  const set = (k: number, x: unknown) => (a: unknown[]) => a.map((v, i) => (i === k ? x : v));
  const EURC_HUB = SODAX_HUB_ASSETS.find((h) => h.chain === 'Base' && h.symbol === 'EURC')!.hubAsset as Hex;
  /** Another account in the recipient's own form: for Stellar, the same prefix and OTHER's key; for Base, OTHER_EVM. */
  const anotherAccount = (v: unknown): Hex => {
    const hex = (v as Hex).toLowerCase();
    return (hex.length === 2 + 40 ? OTHER_EVM.toLowerCase() : `${hex.slice(0, hex.length - 64)}${Buffer.from(StrKey.decodeEd25519PublicKey(OTHER)).toString('hex')}`) as Hex;
  };
  const withRecipient = (f: (v: unknown) => unknown) => at(3, (c) => recode(c, HUB_TRANSFER_ABI, 'transfer', (a) => a.map((v, i) => (i === 1 ? f(v) : v))));
  const callCases: readonly (readonly [string, (calls: HubCall[]) => HubCall[], Out])[] = [
    ['the approval’s amount', at(0, (c) => recode(c, HUB_APPROVE_ABI, 'approve', plusOne(1))), 'today'],
    ['the approval’s spender', at(0, (c) => recode(c, HUB_APPROVE_ABI, 'approve', set(0, OTHER_EVM))), 'today'],
    ['the vault deposit’s amount', at(1, (c) => recode(c, HUB_VAULT_ABI, 'deposit', plusOne(1))), 'today'],
    ['the withdrawal’s amount', at(2, (c) => recode(c, HUB_VAULT_ABI, 'withdraw', plusOne(1))), 'today'],
    ['the withdrawal’s asset', at(2, (c) => recode(c, HUB_VAULT_ABI, 'withdraw', set(0, EURC_HUB))), 'today'],
    ['the delivered asset', at(3, (c) => recode(c, HUB_TRANSFER_ABI, 'transfer', set(0, EURC_HUB))), 'today'],
    ['the delivered amount', at(3, (c) => recode(c, HUB_TRANSFER_ABI, 'transfer', plusOne(2))), 'today'],
    ['the recipient, another account', withRecipient(anotherAccount), 'someone_else'],
    ['the recipient, in another form', withRecipient((v) => (v as Hex).slice(0, -2) as Hex), 'someone_else'],
    ['a call with value', at(1, (c) => [c[0], 1n, c[2]]), 'today'],
    ['a call on another contract', at(1, (c) => [OTHER_EVM as Hex, c[1], c[2]]), 'today'],
    ['a fifth call', (calls) => [...calls, calls[3]!], 'today'],
    ['a call missing', (calls) => calls.slice(0, 3), 'today'],
  ];
  const cases: readonly (readonly [string, () => ApprovalSubject, Out])[] = [
    ...callCases.map(([n, f, out]) => [`Base: ${n}`, () => evmSubject(baseCallsWith(BASE_BRIDGE, f)), out] as const),
    ...callCases.map(([n, f, out]) => [`Stellar: ${n}`, () => stellarSubject([depositOp(stellarCallsWith(STELLAR_BRIDGE, f))]), out] as const),
    ['Base: the deposit’s amount', () => evmSubject(baseOuterWith(BASE_BRIDGE, (o) => ({ ...o, amount: o.amount + 1n }))), 'today'],
    ['Base: the deposit’s token (EURC)', () => evmSubject(baseOuterWith(BASE_BRIDGE, (o) => ({ ...o, token: SODAX_HUB_ASSETS.find((h) => h.chain === 'Base' && h.symbol === 'EURC')!.spoke as Hex }))), 'today'],
    ['Base: another hub wallet', () => evmSubject(baseDepositTo(BASE_BRIDGE, '0xe72338645575223efA8c6063246e07D952F2514C')), 'someone_else'],
    ['Base: native value beside it', () => evmSubject({ ...(BASE_BRIDGE.tx as EvmTx), value: '1' }), 'today'],
    ['Base: another program', () => subjectOf(BASE_BRIDGE, { to: OTHER_EVM as Hex }), 'today'],
    ['Base: Base Sepolia', () => subjectOf(BASE_BRIDGE, { chainId: 84532 }), 'today'],
    ['Stellar: the testnet', () => subjectOf(STELLAR_BRIDGE, { passphrase: STELLAR_TESTNET_PASSPHRASE }), 'today'],
  ];

  it.each(cases)('%s', (_n, make, out) => {
    const s = make();
    const r = reading(s);
    if (out === 'today') {
      expect(r).toBeNull();
      expect(summary(s)).toEqual(today(s));
    } else {
      expect(r).toMatchObject({ kind: 'red', line: 'someone_else' });
      // The vault sends no ownAddresses for these. The hub wallet's W8 comes from the bytes alone, so it still shows;
      // the recipient's needs them, so in the real flow that one is today's red.
      const sent = sodaxOwnAddresses(s, WALLETS, { listing: MAINNET_DEMO, nowMs: NOW });
      expect(sent).toBeNull();
      expect(reading(s, sent)?.kind ?? 'today').toBe(_n.includes('another account') ? 'today' : 'red');
    }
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
