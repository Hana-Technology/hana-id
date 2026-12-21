// D976 phase 5 (D1096): the test run double-checks windows whose exact card already says what moves. The card's
// promise in raw values (expect.ts), the verdict on a run's raw readings (more leaving, more allowed), the silent view
// otherwise, "would fail", "too many" and "didn't agree" as everywhere, the amber `not_tried` line when the transaction
// itself stopped the run (and only when both providers saw that), and the test-networks-only rule. Nothing here
// touches a network: scripted nodes (fake-node.ts) and the real decoder.
import { encodeFunctionData, hexToBytes, parseAbiItem, serializeTransaction } from 'viem';
import { describe, expect, it, vi } from 'vitest';
import { decodeEvmTransaction } from '../../src/decode/evm.ts';
import type { DecodedApproval } from '../../src/decode/request.ts';
import { type ApprovalSummary, type SummaryMovement, summarizeApproval } from '../../src/decode/summary.ts';
import { agreeRuns } from '../../src/evm-preview/agree.ts';
import { type CardPromise, cardMismatch, cardPromise, cardPromises } from '../../src/evm-preview/expect.ts';
import { MAX_ANSWER_BYTES, MAX_ITEMS, MAX_PERMISSIONS, MAX_TOKENS, MAX_TX_GAS, PREVIEW_CANDIDATE_CHAINS, PREVIEW_CHAINS, isPreviewCandidateChain, isPreviewChain, readerGas } from '../../src/evm-preview/limits.ts';
import { previewSource } from '../../src/evm-preview/source.ts';
import { DEPOSIT_TOPIC, HARMLESS_NOTES, harmlessNotesOn } from '../../src/evm-preview/harmless-notes.ts';
import type { ItemChange, PermissionChange, PreviewRun, PreviewTransport } from '../../src/evm-preview/types.ts';
import { NO_PREVIEW, previewKind, previewView, previewWanted } from '../../src/evm-preview/view.ts';
import { KNOWN_EVM_MAINNETS, TEST_EVM_CHAINS } from '../../src/networks.ts';
import { KNOWN_EVM } from '../known-for-tests.ts';
import { CHAIN, type FakeEndpoint, LISTED_USDC, USER, type World, fakeEndpoint, header, seededRandom, transferLog, txOf, word, world } from './fake-node.ts';

// D978: a collectible's card needs a contract whose code Journear knows; KNOWN_EVM is one (verified on CHAIN) here.
vi.mock('../../src/verified-contracts.ts', async (importOriginal) => (await import('../known-for-tests.ts')).withTestVerified(importOriginal));

const OTHER = '0x4444444444444444444444444444444444444444';
const SPENDER = '0x70997970c51812dc3a010c7d01b50e0d17dc79c8';
const SECOND = '0x9999999999999999999999999999999999999999';
const EURC = '0x808456652fdb597867f38412077a9182bf77359f';
const UNLISTED_TOKEN = '0x3333333333333333333333333333333333333333';
const MAX = (1n << 256n) - 1n;
const FEE = 30_000n;

/** The user's transaction to `to`, signed bytes decoded by the real decoder, as the window has it. */
function decodedOf(data: string, value = 0n, to: string = LISTED_USDC, chainId = CHAIN): DecodedApproval {
  const bytes = serializeTransaction({ type: 'eip1559', chainId, nonce: 7, gas: 200_000n, to: to as `0x${string}`, value, data: data as `0x${string}`, maxFeePerGas: 3_000_000n, maxPriorityFeePerGas: 100_000n });
  return { kind: 'evm_tx', chainId, tx: decodeEvmTransaction(hexToBytes(bytes)) };
}
const enc = (signature: string, args: readonly unknown[]): string => encodeFunctionData({ abi: [parseAbiItem(`function ${signature}`)], args } as unknown as Parameters<typeof encodeFunctionData>[0]);
const summaryOf = (d: DecodedApproval): ApprovalSummary => Object.freeze(summarizeApproval(d, { address: USER }));

/** Every exact card shape an ordinary EVM transaction can have today (decode/summary.ts). */
const CARDS: [string, DecodedApproval][] = [
  ['a coin send', decodedOf('0x', 10n ** 17n, OTHER)],
  ['a listed token’s transfer', decodedOf(enc('transfer(address,uint256)', [OTHER, 25_000_000n]))],
  ['a listed token’s transferFrom from the user', decodedOf(enc('transferFrom(address,address,uint256)', [USER, OTHER, 25_000_000n]))],
  ['a listed token’s approve', decodedOf(enc('approve(address,uint256)', [SPENDER, 100_000_000n]))],
  ['a listed token’s approve, no limit', decodedOf(enc('approve(address,uint256)', [SPENDER, MAX]))],
  ['a listed token’s increaseAllowance', decodedOf(enc('increaseAllowance(address,uint256)', [SPENDER, 5_000_000n]))],
  ['setApprovalForAll on a known contract', decodedOf(enc('setApprovalForAll(address,bool)', [SPENDER, true]), 0n, KNOWN_EVM)],
  ['an ERC-721 safeTransferFrom', decodedOf(enc('safeTransferFrom(address,address,uint256)', [USER, OTHER, 42n]), 0n, KNOWN_EVM)],
  ['an ERC-721 safeTransferFrom with data', decodedOf(enc('safeTransferFrom(address,address,uint256,bytes)', [USER, OTHER, 42n, '0x']), 0n, KNOWN_EVM)],
  ['an ERC-1155 safeTransferFrom', decodedOf(enc('safeTransferFrom(address,address,uint256,uint256,bytes)', [USER, OTHER, 7n, 3n, '0x']), 0n, KNOWN_EVM)],
  ['an ERC-1155 batch', decodedOf(enc('safeBatchTransferFrom(address,address,uint256[],uint256[],bytes)', [USER, OTHER, [7n, 8n], [3n, 1n], '0x']), 0n, KNOWN_EVM)],
  ['a known contract’s transfer (not a listed token: units)', decodedOf(enc('transfer(address,uint256)', [OTHER, 5n]), 0n, KNOWN_EVM)],
];

const at = (cards: typeof CARDS, name: string): DecodedApproval => (cards.find(([n]) => n === name) as [string, DecodedApproval])[1];

/** A successful run: the coin (its change apart from the fee), tokens, items and permissions. */
function runOf(o: { coin?: bigint; tokens?: [string, bigint][]; items?: ItemChange[]; permissions?: PermissionChange[]; kind?: 'ok' | 'partial' } = {}): Extract<PreviewRun, { kind: 'ok' | 'partial' }> {
  return {
    kind: o.kind ?? 'ok',
    baseBlock: 1n,
    gasUsed: 30_000n,
    feePaidWei: FEE,
    deltas: [{ asset: { kind: 'native' }, before: 10n ** 18n, after: 10n ** 18n - FEE + (o.coin ?? 0n) }, ...(o.tokens ?? []).map(([token, change]) => ({ asset: { kind: 'erc20' as const, token }, before: 10n ** 12n, after: 10n ** 12n + change }))],
    permissions: o.permissions ?? [],
    items: o.items ?? [],
    counts: [],
  };
}
const nftOut = (id: bigint, collection = KNOWN_EVM): ItemChange => ({ kind: 'erc721', collection, id, before: USER, after: OTHER, mineBefore: true, mineAfter: false });
const held = (id: bigint, before: bigint, after: bigint, collection = KNOWN_EVM): ItemChange => ({ kind: 'erc1155', collection, id, before, after });
const allowance = (spender: string, after: bigint, before = 0n, token = LISTED_USDC): PermissionChange => ({ kind: 'erc20_allowance', token, spender, before, after });

/** What each card's honest run looks like: exactly what it promises. */
const HONEST: Record<string, Extract<PreviewRun, { kind: 'ok' | 'partial' }>> = {
  'a coin send': runOf({ coin: -(10n ** 17n) }),
  'a listed token’s transfer': runOf({ tokens: [[LISTED_USDC, -25_000_000n]] }),
  'a listed token’s transferFrom from the user': runOf({ tokens: [[LISTED_USDC, -25_000_000n]], kind: 'partial' }),
  'a listed token’s approve': runOf({ permissions: [allowance(SPENDER, 100_000_000n)], kind: 'partial' }),
  'a listed token’s approve, no limit': runOf({ permissions: [allowance(SPENDER, MAX)], kind: 'partial' }),
  'a listed token’s increaseAllowance': runOf({ permissions: [allowance(SPENDER, 7_000_000n, 2_000_000n)], kind: 'partial' }),
  'setApprovalForAll on a known contract': runOf({ permissions: [{ kind: 'operator', collection: KNOWN_EVM, operator: SPENDER, before: false, after: true }], kind: 'partial' }),
  'an ERC-721 safeTransferFrom': runOf({ items: [nftOut(42n)] }),
  'an ERC-721 safeTransferFrom with data': runOf({ items: [nftOut(42n)] }),
  'an ERC-1155 safeTransferFrom': runOf({ items: [held(7n, 5n, 2n)] }),
  'an ERC-1155 batch': runOf({ items: [held(7n, 5n, 2n), held(8n, 1n, 0n)] }),
  'a known contract’s transfer (not a listed token: units)': runOf({ tokens: [[KNOWN_EVM, -5n]] }),
};

describe('the card’s promise in raw values', () => {
  it.each(CARDS)('every exact card has exactly one promise, its rows paired one to one with the card’s (direction, what, who): %s', (_name, d) => {
    const s = summaryOf(d);
    const rows = s.movements ?? [];
    expect(rows.length).toBeGreaterThan(0);
    const p = cardPromise(s, d) as readonly CardPromise[];
    expect(p).not.toBeNull();
    expect(p.length).toBe(rows.length);
    const view = (m: SummaryMovement) => [m.direction === 'allow' ? 'allow' : 'out', m.token.kind === 'native' ? 'native' : m.token.id.toLowerCase(), m.counterparty.toLowerCase()];
    const ofPromise = (x: CardPromise) =>
      x.kind === 'coin_out' ? ['out', 'native', x.to] : x.kind === 'token_out' ? ['out', x.token, x.to] : x.kind === 'item_out' ? ['out', x.collection, x.to] : x.kind === 'allowance' ? ['allow', x.token, x.spender] : ['allow', x.collection, x.operator];
    expect(p.map(ofPromise)).toEqual(rows.map(view));
    expect(previewKind(s, d, [CHAIN])).toBe('check');
  });

  it('the amounts are the transaction’s own, exact: the coin’s value, the token’s amount, each item’s count; the card’s “No limit” is kept', () => {
    expect(cardPromise(summaryOf(at(CARDS, 'a coin send')), at(CARDS, 'a coin send'))).toEqual([{ kind: 'coin_out', units: 10n ** 17n, to: OTHER }]);
    expect(cardPromise(summaryOf(at(CARDS, 'a listed token’s transfer')), at(CARDS, 'a listed token’s transfer'))).toEqual([{ kind: 'token_out', token: LISTED_USDC, units: 25_000_000n, to: OTHER }]);
    expect(cardPromise(summaryOf(at(CARDS, 'a listed token’s approve, no limit')), at(CARDS, 'a listed token’s approve, no limit'))).toEqual([{ kind: 'allowance', token: LISTED_USDC, spender: SPENDER, units: MAX, further: false, noLimit: true }]);
    expect(cardPromise(summaryOf(at(CARDS, 'a listed token’s increaseAllowance')), at(CARDS, 'a listed token’s increaseAllowance'))).toEqual([{ kind: 'allowance', token: LISTED_USDC, spender: SPENDER, units: 5_000_000n, further: true, noLimit: false }]);
    expect(cardPromise(summaryOf(at(CARDS, 'an ERC-1155 batch')), at(CARDS, 'an ERC-1155 batch'))).toEqual([
      { kind: 'item_out', collection: KNOWN_EVM, id: 7n, units: 3n, to: OTHER, standard: 'erc1155' },
      { kind: 'item_out', collection: KNOWN_EVM, id: 8n, units: 1n, to: OTHER, standard: 'erc1155' },
    ]);
    // The 3- and 4-argument safeTransferFrom are ERC-721's, the 5-argument one ERC-1155's.
    for (const [name, standard] of [['an ERC-721 safeTransferFrom', 'erc721'], ['an ERC-721 safeTransferFrom with data', 'erc721'], ['an ERC-1155 safeTransferFrom', 'erc1155']] as const) {
      expect(cardPromise(summaryOf(at(CARDS, name)), at(CARDS, name))?.map((p) => p.kind === 'item_out' && p.standard), name).toEqual([standard]);
    }
  });

  it('no card, an “and maybe more” card, a reviewed program’s card, or a card that doesn’t pair: no promise (no double-check), never a guess', () => {
    const unknown = decodedOf('0xdeadbeef', 0n, UNLISTED_TOKEN);
    expect(cardPromise(summaryOf(unknown), unknown)).toBeNull();
    const maybeMore = decodedOf('0xdeadbeef', 10n ** 15n, UNLISTED_TOKEN);
    expect(summaryOf(maybeMore).movements?.[0]?.maybeMore).toBe(true);
    expect(cardPromise(summaryOf(maybeMore), maybeMore)).toBeNull();
    const d = at(CARDS, 'a listed token’s transfer');
    const s = summaryOf(d);
    const only = s.movements?.[0] as SummaryMovement;
    const bent: [string, Partial<SummaryMovement> | ApprovalSummary][] = [
      ['another recipient', { counterparty: SECOND }],
      ['another token', { token: { kind: 'listed', symbol: 'EURC', id: EURC } }],
      ['arriving', { direction: 'in' }],
      ['a bound', { bound: 'at_most' }],
      ['maybe more', { maybeMore: true }],
      ['a program', { program: true }],
      ['another network', { network: 'Stellar' }],
      ['a name for the counterparty', { counterpartyName: 'Router' }],
      ['once', { once: true }],
    ];
    for (const [what, over] of bent) {
      const t = { ...s, movements: [{ ...only, ...over }] } as ApprovalSummary;
      expect(cardPromise(t, d), what).toBeNull();
      expect(previewKind(t, d, [CHAIN]), what).toBeNull();
      expect(previewView(t, d, runOf()), what).toBe(NO_PREVIEW);
    }
    // A row more or less than the transaction says; a reviewed program's card.
    expect(cardPromise({ ...s, movements: [only, only] }, d)).toBeNull();
    expect(cardPromise({ ...s, reviewed: true }, d)).toBeNull();
    // The decoder's card for a token it doesn't know, or a collectible on an unknown contract: none (D978), so the estimate.
    for (const x of [decodedOf(enc('transfer(address,uint256)', [OTHER, 5n]), 0n, UNLISTED_TOKEN), decodedOf(enc('safeTransferFrom(address,address,uint256)', [USER, OTHER, 1n]), 0n, UNLISTED_TOKEN)]) {
      expect(cardPromise(summaryOf(x), x)).toBeNull();
      expect(previewKind(summaryOf(x), x, [CHAIN])).toBe('estimate');
    }
  });

  it('cardPromises reads the transaction alone: coin with a call, a call it doesn’t model, zero amounts, a false flag: none', () => {
    expect(cardPromises(decodedOf('0x', 0n, OTHER))).toBeNull();
    expect(cardPromises(decodedOf(enc('transfer(address,uint256)', [OTHER, 5n]), 1n))).toBeNull();
    expect(cardPromises(decodedOf(enc('transfer(address,uint256)', [OTHER, 0n])))).toBeNull();
    expect(cardPromises(decodedOf(enc('approve(address,uint256)', [SPENDER, 0n])))).toBeNull();
    expect(cardPromises(decodedOf(enc('setApprovalForAll(address,bool)', [SPENDER, false]), 0n, KNOWN_EVM))).toBeNull();
    expect(cardPromises(decodedOf(enc('decreaseAllowance(address,uint256)', [SPENDER, 5n])))).toBeNull();
    expect(cardPromises(decodedOf('0xdeadbeef'))).toBeNull();
  });
});

describe('the verdict, on the run’s raw readings', () => {
  it.each(CARDS)('an honest run (exactly what the card says): nothing at all to show when complete; the amber line when partial (a change it couldn’t read): %s', (name, d) => {
    const s = summaryOf(d);
    const honest = HONEST[name] as Extract<PreviewRun, { kind: 'ok' | 'partial' }>;
    expect(cardMismatch(cardPromise(s, d) as readonly CardPromise[], honest)).toEqual({ moreLeaving: false, moreAllowed: false });
    expect(previewView(s, d, { ...honest, kind: 'ok' })).toEqual({ basis: 'estimate', complete: false, rows: [], permissions: [], lines: [] });
    // The security review of PR 455: a partial run can't vouch for the card (an item's owner unread, a log it can't
    // attribute): never silence.
    expect(previewView(s, d, { ...honest, kind: 'partial' })).toEqual({ basis: 'estimate', complete: false, rows: [], permissions: [], lines: [{ level: 'warning', code: 'not_tried' }] });
  });

  it('an ERC-721 send whose item couldn’t be read (left out, partial): its collection’s own count falling by that item is no false red; by one more is', () => {
    const d = at(CARDS, 'an ERC-721 safeTransferFrom');
    const s = summaryOf(d);
    const promise = cardPromise(s, d) as readonly CardPromise[];
    const item = promise.find((p) => p.kind === 'item_out') as Extract<CardPromise, { kind: 'item_out' }>;
    const count = (left: bigint) => runOf({ kind: 'partial', tokens: [[item.collection, -left]] });
    expect(cardMismatch(promise, count(1n))).toEqual({ moreLeaving: false, moreAllowed: false });
    expect(previewView(s, d, count(1n)).lines).toEqual([{ level: 'warning', code: 'not_tried' }]);
    expect(cardMismatch(promise, count(2n))).toEqual({ moreLeaving: true, moreAllowed: false });
    expect(previewView(s, d, count(2n)).lines[0]).toEqual({ level: 'danger', code: 'more_leaving' });
    // A complete run gets no credit (the count would have been accounted for by the item).
    expect(cardMismatch(promise, { ...count(1n), kind: 'ok' })).toEqual({ moreLeaving: true, moreAllowed: false });
  });

  it('re-review of PR 455: the item read as staying while its collection’s count falls: red (no credit for an item the run read)', () => {
    const d = at(CARDS, 'an ERC-721 safeTransferFrom');
    const s = summaryOf(d);
    const promise = cardPromise(s, d) as readonly CardPromise[];
    const stays: ItemChange = { kind: 'erc721', collection: KNOWN_EVM, id: 42n, before: USER, after: USER, mineBefore: true, mineAfter: true };
    const run = runOf({ kind: 'partial', tokens: [[KNOWN_EVM, -1n]], items: [stays] });
    expect(cardMismatch(promise, run)).toEqual({ moreLeaving: true, moreAllowed: false });
    expect(previewView(s, d, run).lines[0]).toEqual({ level: 'danger', code: 'more_leaving' });
  });

  it('re-review of PR 455: an ERC-1155 card beside a fungible fall in the contract’s own balanceOf(user): red (never credited)', () => {
    for (const name of ['an ERC-1155 safeTransferFrom', 'an ERC-1155 batch']) {
      const d = at(CARDS, name);
      const s = summaryOf(d);
      const promise = cardPromise(s, d) as readonly CardPromise[];
      const run = runOf({ kind: 'partial', tokens: [[KNOWN_EVM, -1n]] });
      expect(cardMismatch(promise, run), name).toEqual({ moreLeaving: true, moreAllowed: false });
      expect(previewView(s, d, run).lines[0], name).toEqual({ level: 'danger', code: 'more_leaving' });
    }
  });

  it.each(CARDS)('a drain beside the card (approved USDC pulled as well): the red “more leaving” line, the run’s rows under it: %s', (name, d) => {
    const s = summaryOf(d);
    const honest = HONEST[name] as Extract<PreviewRun, { kind: 'ok' | 'partial' }>;
    const pulled = 500_000_000n;
    const usdcOut = honest.deltas.find((x) => x.asset.kind === 'erc20' && x.asset.token.toLowerCase() === LISTED_USDC);
    const deltas = usdcOut ? honest.deltas.map((x) => (x === usdcOut ? { ...x, after: x.after - pulled } : x)) : [...honest.deltas, { asset: { kind: 'erc20' as const, token: LISTED_USDC }, before: pulled, after: 0n }];
    const v = previewView(s, d, { ...honest, deltas });
    expect(v.lines[0]).toEqual({ level: 'danger', code: 'more_leaving' });
    expect(v.rows.some((r) => r.direction === 'out' && r.token.kind === 'listed' && r.token.id.toLowerCase() === LISTED_USDC)).toBe(true);
    // A partial run (or a call whose selector makes it so: a permission's, a collectible's) keeps the amber "may not
    // show everything" under the red line, as beside a "maybe more" card.
    if (honest.kind === 'partial') expect(v.complete).toBe(false);
    expect(v.lines.map((l) => l.code)).toEqual(v.complete ? ['more_leaving'] : ['more_leaving', 'not_measured']);
  });

  it('more leaving, case by case: more coin than sent (the fee aside), more of the token, another token, another item, more of an item', () => {
    const send = at(CARDS, 'a coin send');
    const transfer = at(CARDS, 'a listed token’s transfer');
    const nft = at(CARDS, 'an ERC-721 safeTransferFrom');
    const multi = at(CARDS, 'an ERC-1155 safeTransferFrom');
    const verdict = (d: DecodedApproval, run: Extract<PreviewRun, { kind: 'ok' | 'partial' }>) => cardMismatch(cardPromise(summaryOf(d), d) as readonly CardPromise[], run);
    expect(verdict(send, runOf({ coin: -(10n ** 17n) - 1n }))).toEqual({ moreLeaving: true, moreAllowed: false });
    expect(verdict(send, runOf({ coin: -(10n ** 17n) + 1n }))).toEqual({ moreLeaving: false, moreAllowed: false });
    expect(verdict(transfer, runOf({ tokens: [[LISTED_USDC, -25_000_001n]] }))).toEqual({ moreLeaving: true, moreAllowed: false });
    expect(verdict(transfer, runOf({ tokens: [[LISTED_USDC, -25_000_000n]], coin: -1n }))).toEqual({ moreLeaving: true, moreAllowed: false });
    expect(verdict(transfer, runOf({ tokens: [[LISTED_USDC, -25_000_000n], [EURC, -1n]] }))).toEqual({ moreLeaving: true, moreAllowed: false });
    expect(verdict(nft, runOf({ items: [nftOut(42n), nftOut(43n)] }))).toEqual({ moreLeaving: true, moreAllowed: false });
    expect(verdict(nft, runOf({ items: [nftOut(42n, OTHER)] }))).toEqual({ moreLeaving: true, moreAllowed: false });
    expect(verdict(multi, runOf({ items: [held(7n, 5n, 1n)] }))).toEqual({ moreLeaving: true, moreAllowed: false });
    // Fewer outflows, more inflows: nothing.
    expect(verdict(transfer, runOf({ tokens: [[LISTED_USDC, -1n], [EURC, 9n]], coin: 5n, items: [{ kind: 'erc721', collection: KNOWN_EVM, id: 1n, before: OTHER, after: USER, mineBefore: false, mineAfter: true }] }))).toEqual({ moreLeaving: false, moreAllowed: false });
    expect(verdict(multi, runOf({ items: [held(7n, 5n, 4n)] }))).toEqual({ moreLeaving: false, moreAllowed: false });
  });

  it('more allowed, case by case: another spender, a larger amount, Permit2, another collection’s operator, a single item; no limit on the card takes any amount', () => {
    const approve = at(CARDS, 'a listed token’s approve');
    const unlimited = at(CARDS, 'a listed token’s approve, no limit');
    const increase = at(CARDS, 'a listed token’s increaseAllowance');
    const operator = at(CARDS, 'setApprovalForAll on a known contract');
    const send = at(CARDS, 'a coin send');
    const verdict = (d: DecodedApproval, permissions: PermissionChange[]) => cardMismatch(cardPromise(summaryOf(d), d) as readonly CardPromise[], runOf({ permissions }));
    expect(verdict(approve, [allowance(SPENDER, 100_000_001n)])).toEqual({ moreLeaving: false, moreAllowed: true });
    expect(verdict(approve, [allowance(SPENDER, 100_000_000n), allowance(SECOND, 1n)])).toEqual({ moreLeaving: false, moreAllowed: true });
    expect(verdict(approve, [allowance(SPENDER, 100_000_000n, 0n, EURC)])).toEqual({ moreLeaving: false, moreAllowed: true });
    expect(verdict(approve, [allowance(SPENDER, 50n)])).toEqual({ moreLeaving: false, moreAllowed: false });
    expect(verdict(unlimited, [allowance(SPENDER, MAX)])).toEqual({ moreLeaving: false, moreAllowed: false });
    expect(verdict(increase, [allowance(SPENDER, 7_000_000n, 2_000_000n)])).toEqual({ moreLeaving: false, moreAllowed: false });
    expect(verdict(increase, [allowance(SPENDER, 7_000_001n, 2_000_000n)])).toEqual({ moreLeaving: false, moreAllowed: true });
    // An allowance made smaller or left as it was gives nothing new.
    expect(verdict(send, [allowance(SPENDER, 5n, 9n), allowance(SECOND, 3n, 3n)])).toEqual({ moreLeaving: false, moreAllowed: false });
    const permit2: PermissionChange = { kind: 'permit2_allowance', token: LISTED_USDC, spender: SPENDER, before: { amount: 0n, expiration: 0n }, after: { amount: 1n, expiration: 2_000_000_000n } };
    expect(verdict(approve, [allowance(SPENDER, 100_000_000n), permit2])).toEqual({ moreLeaving: false, moreAllowed: true });
    expect(verdict(operator, [{ kind: 'operator', collection: OTHER, operator: SPENDER, before: false, after: true }])).toEqual({ moreLeaving: false, moreAllowed: true });
    expect(verdict(operator, [{ kind: 'operator', collection: KNOWN_EVM, operator: SECOND, before: false, after: true }])).toEqual({ moreLeaving: false, moreAllowed: true });
    expect(verdict(send, [{ kind: 'item_approval', collection: KNOWN_EVM, id: 1n, before: null, after: SPENDER }])).toEqual({ moreLeaving: false, moreAllowed: true });
    // In the view: the red "more allowed" line and the "You allow" rows under it.
    const v = previewView(summaryOf(send), send, runOf({ coin: -(10n ** 17n), permissions: [allowance(SPENDER, MAX)] }));
    expect(v.lines).toEqual([{ level: 'danger', code: 'more_allowed' }]);
    expect(v.permissions.map((p) => [p.via, p.spender.toLowerCase(), p.units])).toEqual([['token', SPENDER, null]]);
    expect(v.rows.map((r) => [r.direction, r.token.kind, r.units])).toEqual([['out', 'native', 10n ** 17n]]);
  });

  it('both at once: “more leaving” first, then “more allowed”', () => {
    const send = at(CARDS, 'a coin send');
    const v = previewView(summaryOf(send), send, runOf({ coin: -(10n ** 17n), tokens: [[LISTED_USDC, -5n]], permissions: [allowance(SPENDER, 9n)] }));
    expect(v.lines).toEqual([
      { level: 'danger', code: 'more_leaving' },
      { level: 'danger', code: 'more_allowed' },
    ]);
  });
});

describe('the other outcomes beside an exact card', () => {
  const d = at(CARDS, 'a coin send');
  const s = summaryOf(d);
  const v = (run: PreviewRun | 'loading') => previewView(s, d, run);
  const SILENT = { basis: 'estimate', complete: false, rows: [], permissions: [], lines: [] };

  it('the wait shows nothing (no “Checking…” line)', () => {
    expect(v('loading')).toEqual(SILENT);
  });

  it('“would fail if sent now” shows here too, the contract’s own words kept for the fold', () => {
    expect(v({ kind: 'reverted', baseBlock: 1n, why: 'revert', reason: 'paused' })).toEqual({ ...SILENT, lines: [{ level: 'warning', code: 'would_fail' }], reason: 'paused' });
    expect(v({ kind: 'reverted', baseBlock: 1n, why: 'insufficient_funds' }).lines).toEqual([{ level: 'warning', code: 'would_fail_funds' }]);
    expect(v({ kind: 'reverted', baseBlock: 1n, why: 'out_of_gas' }).lines).toEqual([{ level: 'warning', code: 'would_fail' }]);
  });

  it('too many and didn’t agree: their amber lines, as everywhere', () => {
    expect(v({ kind: 'too_many', baseBlock: 1n }).lines).toEqual([{ level: 'warning', code: 'too_many' }]);
    expect(v({ kind: 'disagree' }).lines).toEqual([{ level: 'warning', code: 'disagree' }]);
  });

  it('no result for a reason of the providers’ own: nothing; stopped by the transaction itself: the amber `not_tried` line', () => {
    for (const why of ['timeout', 'network', 'unsupported', 'refused', 'malformed', 'chain', 'stale'] as const) {
      expect(v({ kind: 'unavailable', why }), why).toEqual(SILENT);
      expect(v({ kind: 'unavailable', why, cause: 'transaction' }), why).toEqual({ ...SILENT, lines: [{ level: 'warning', code: 'not_tried' }] });
    }
  });

  it('the estimate’s windows are unchanged: the transaction stopping the run is the quiet line there (the window’s own red line stays)', () => {
    const unknown = decodedOf('0xdeadbeef', 0n, UNLISTED_TOKEN);
    expect(previewView(summaryOf(unknown), unknown, { kind: 'unavailable', why: 'unsupported', cause: 'transaction' }).lines).toEqual([{ level: 'muted', code: 'unavailable' }]);
    expect(previewView(summaryOf(unknown), unknown, 'loading').lines).toEqual([{ level: 'muted', code: 'loading' }]);
  });
});

// ---- the engine: "no result" the transaction forces, told apart from a provider's ----
const signal = () => new AbortController().signal;
function pair(a: Partial<World> = {}, b: Partial<World> = a, tamperA?: FakeEndpoint['tamper'], tamperB?: FakeEndpoint['tamper']): [FakeEndpoint, FakeEndpoint] {
  return [fakeEndpoint('https://a.example', world(a), tamperA), fakeEndpoint('https://b.example', world(b), tamperB)];
}
const run = (eps: [PreviewTransport, PreviewTransport], tx = txOf()): Promise<PreviewRun> => previewSource({ chainId: CHAIN, endpoints: eps, randomBytes: seededRandom() }).run({ chainId: CHAIN, from: USER, tx }, signal());
const isSimulation = (body: string) => body.includes('eth_simulateV1');
type Tamper = NonNullable<FakeEndpoint['tamper']>;
const huge: Tamper = (answer, body) => (isSimulation(body) ? `{"jsonrpc":"2.0","id":1,"result":"${'0'.repeat(MAX_ANSWER_BYTES)}"}` : answer);

describe('the transaction itself stopping the run (both providers must see it)', () => {
  it('a gas limit too close to the block’s to leave room for the reads: no call is tried, the cause is the transaction', async () => {
    const room = 2n * readerGas(MAX_TOKENS + MAX_PERMISSIONS + MAX_ITEMS);
    // A block of 20 million gas, so the limit that leaves no room is still under the chain's MAX_TX_GAS (gas-cap.test.ts
    // covers that refusal, made before any call).
    const limit = 20_000_000n;
    const small = (): Partial<World> => ({ headers: new Map(Array.from({ length: 20 }, (_, i) => [1000n - BigInt(i), { ...header(1000n - BigInt(i)), gasLimit: limit }])) });
    expect(limit - room + 1n).toBeLessThan(MAX_TX_GAS[CHAIN] as bigint);
    const eps = pair(small());
    expect(await run(eps, txOf({ gasLimit: limit - room + 1n }))).toEqual({ kind: 'unavailable', why: 'unsupported', cause: 'transaction' });
    // Only the two block reads were made: no simulation.
    expect(eps.flatMap((e) => e.bodies).some((b) => b.includes('eth_getBlockByNumber'))).toBe(true);
    expect(eps.flatMap((e) => e.bodies).some(isSimulation)).toBe(false);
    expect((await run(pair(small()), txOf({ gasLimit: limit - room }))).kind).toBe('ok');
  });

  it('a token the call’s logs say moved the user’s tokens whose balance can’t be read: the transaction, when both providers saw it; otherwise quiet', async () => {
    const T = '0x6666666666666666666666666666666666666666';
    const logs = { user: { kind: 'ok' as const, gasUsed: 50_000n, logs: [transferLog(T, USER, OTHER, 1n)] }, unreadable: new Set([T]) };
    expect(await run(pair(logs))).toEqual({ kind: 'unavailable', why: 'unsupported', cause: 'transaction' });
    // Provider B can read it: they differ, so nothing is said of the transaction.
    expect(await run(pair(logs, { ...logs, unreadable: new Set() }))).toEqual({ kind: 'unavailable', why: 'unsupported' });
    // Only B's logs name it: A reads it strictly too but saw no such log, so it isn't A's sign of the call.
    expect(await run(pair({ unreadable: new Set([T]) }, logs))).toEqual({ kind: 'unavailable', why: 'unsupported' });
  });

  it('Journear’s listed token that can’t be read even before the call: the chain’s or a provider’s doing, quiet (one the call leaves unreadable: engine-parts.test.ts)', async () => {
    expect(await run(pair({ unreadable: new Set([LISTED_USDC]) }))).toEqual({ kind: 'unavailable', why: 'unsupported' });
  });

  it('an answer too large to the user’s call, from either provider: the transaction (its logs or return data); padded to the byte, one over and one under: still the transaction', async () => {
    expect(await run(pair({}, {}, huge, huge))).toEqual({ kind: 'unavailable', why: 'malformed', cause: 'transaction' });
    // The security review of PR 455: the call can pad its logs so that one answer is just over the cap and the other
    // just under; one is enough (the worst a lone provider can do is a false amber line, never silence).
    expect(await run(pair({}, {}, undefined, huge))).toEqual({ kind: 'unavailable', why: 'malformed', cause: 'transaction' });
    expect(await run(pair({}, {}, huge, undefined))).toEqual({ kind: 'unavailable', why: 'malformed', cause: 'transaction' });
    const padded = (to: number): Tamper => (answer, body) => {
      if (!isSimulation(body)) return answer;
      const text = JSON.stringify(answer);
      return `${text.slice(0, -1)}${' '.repeat(to - new TextEncoder().encode(text).length)}}`;
    };
    // At the cap exactly: read as usual (the same run as without padding); one byte over beside one at the cap: the
    // transaction's.
    const plain = await run(pair());
    expect(await run(pair({}, {}, padded(MAX_ANSWER_BYTES), padded(MAX_ANSWER_BYTES)))).toEqual(plain);
    expect(await run(pair({}, {}, padded(MAX_ANSWER_BYTES + 1), padded(MAX_ANSWER_BYTES)))).toEqual({ kind: 'unavailable', why: 'malformed', cause: 'transaction' });
    // Too large to a block read (nothing of the transaction's): quiet.
    const hugeHeader: Tamper = (answer, body) => (body.includes('eth_getBlockByNumber') ? `{"jsonrpc":"2.0","id":1,"result":"${'0'.repeat(MAX_ANSWER_BYTES)}"}` : answer);
    expect(await run(pair({}, {}, hugeHeader, hugeHeader))).toEqual({ kind: 'unavailable', why: 'malformed' });
  });

  it('D1100: both providers failing the test run itself (block reads fine): the transaction’s doing; one of them failing: quiet', async () => {
    const refuse: Tamper = (answer, body) => (isSimulation(body) ? { jsonrpc: '2.0', id: (JSON.parse(body) as { id: number }).id, error: { code: -32005, message: 'rate limited' } } : answer);
    expect(await run(pair({}, {}, refuse, refuse))).toEqual({ kind: 'unavailable', why: 'refused', cause: 'transaction' });
    expect(await run(pair({}, {}, refuse, undefined))).toEqual({ kind: 'unavailable', why: 'refused' });
    expect(await run(pair({}, {}, undefined, refuse))).toEqual({ kind: 'unavailable', why: 'refused' });
    // An HTTP failure of the simulation only (the block reads answered), from both; one refusing and one failing.
    const httpOnSim = (ep: FakeEndpoint): PreviewTransport => ({ name: ep.name, send: (body, sig) => (isSimulation(body) ? Promise.reject(new Error('HTTP 503')) : ep.send(body, sig)) });
    const [a, b] = pair();
    expect(await run([httpOnSim(a), httpOnSim(b)])).toEqual({ kind: 'unavailable', why: 'network', cause: 'transaction' });
    const [a2, b2] = pair({}, {}, refuse);
    expect(await run([a2, httpOnSim(b2)])).toEqual({ kind: 'unavailable', why: 'refused', cause: 'transaction' });
    const [a3, b3] = pair();
    expect(await run([a3, httpOnSim(b3)])).toEqual({ kind: 'unavailable', why: 'network' });
    // Both still out on the test run when the run's limit came (a call heavy enough to time out): the transaction's;
    // one still out while the other answered: quiet.
    const hangOnSim = (ep: FakeEndpoint): PreviewTransport => ({ name: ep.name, send: (body, sig) => (isSimulation(body) ? new Promise<string>(() => undefined) : ep.send(body, sig)) });
    const timed = async (eps: [PreviewTransport, PreviewTransport]) => {
      const ctrl = new AbortController();
      const p = previewSource({ chainId: CHAIN, endpoints: eps, randomBytes: seededRandom() }).run({ chainId: CHAIN, from: USER, tx: txOf() }, ctrl.signal);
      await new Promise((r) => setTimeout(r, 20));
      ctrl.abort();
      return p;
    };
    const [a4, b4] = pair();
    expect(await timed([hangOnSim(a4), hangOnSim(b4)])).toEqual({ kind: 'unavailable', why: 'timeout', cause: 'transaction' });
    const [a5, b5] = pair();
    expect(await timed([a5, hangOnSim(b5)])).toEqual({ kind: 'unavailable', why: 'timeout' });
    // Stuck before the test run (the block reads): quiet.
    const hang = (name: string): PreviewTransport => ({ name, send: () => new Promise<string>(() => undefined) });
    expect(await timed([hang('https://hang-a.example'), hang('https://hang-b.example')])).toEqual({ kind: 'unavailable', why: 'timeout' });
  });

  it('a provider’s own faults never name the transaction: unsupported, a broken answer, one provider down, a timeout before the run', async () => {
    const unsupported: Tamper = (answer, body) => (isSimulation(body) ? { jsonrpc: '2.0', id: (JSON.parse(body) as { id: number }).id, error: { code: -32601, message: 'no such method' } } : answer);
    const broken: Tamper = (answer, body) => (isSimulation(body) ? '{"jsonrpc":"2.0","id":1,"result":[' : answer);
    for (const t of [unsupported, broken]) {
      const r = await run(pair({}, {}, t, t));
      expect(r.kind).toBe('unavailable');
      expect(r.kind === 'unavailable' && r.cause).toBeUndefined();
    }
    const down: PreviewTransport = { name: 'https://down.example', send: () => Promise.reject(new Error('HTTP 503')) };
    const [a] = pair();
    expect(await run([a, down])).toEqual({ kind: 'unavailable', why: 'network' });
    const ctrl = new AbortController();
    ctrl.abort();
    const timedOut = await previewSource({ chainId: CHAIN, endpoints: pair(), randomBytes: seededRandom() }).run({ chainId: CHAIN, from: USER, tx: txOf() }, ctrl.signal);
    expect(timedOut).toEqual({ kind: 'unavailable', why: 'timeout' });
  });

  it('agreeRuns: the transaction’s doing only when both runs say so', () => {
    const tx = { kind: 'unavailable', why: 'unsupported', cause: 'transaction' } as const;
    expect(agreeRuns(tx, tx)).toEqual(tx);
    expect(agreeRuns(tx, { kind: 'unavailable', why: 'unsupported' })).toEqual({ kind: 'unavailable', why: 'unsupported' });
    expect(agreeRuns({ kind: 'unavailable', why: 'network' }, tx)).toEqual({ kind: 'unavailable', why: 'network' });
    expect(agreeRuns(tx, runOf())).toEqual({ kind: 'unavailable', why: 'unsupported' });
    expect(agreeRuns(runOf(), tx)).toEqual({ kind: 'unavailable', why: 'unsupported' });
    expect(agreeRuns(tx, { kind: 'too_many', baseBlock: 1n })).toEqual({ kind: 'unavailable', why: 'unsupported' });
  });
});

describe('test networks only', () => {
  it('the engine’s chains are test networks Journear knows, none a mainnet', () => {
    const ids = Object.keys(PREVIEW_CHAINS).map(Number);
    expect(ids.length).toBeGreaterThan(0);
    for (const id of ids) {
      expect(Object.hasOwn(TEST_EVM_CHAINS, id), String(id)).toBe(true);
      expect(Object.hasOwn(KNOWN_EVM_MAINNETS, id), String(id)).toBe(false);
    }
  });

  it.each(Object.keys(KNOWN_EVM_MAINNETS).map(Number))('a plain coin send or a token transfer on mainnet chain %i: never tried, even if a switch’s list named it', (id) => {
    expect(isPreviewChain(id)).toBe(false);
    for (const d of [decodedOf('0x', 10n ** 17n, OTHER, id), decodedOf(enc('transfer(address,uint256)', [OTHER, 5n]), 0n, LISTED_USDC, id)]) {
      expect(previewKind(summaryOf(d), d, [id])).toBeNull();
      expect(previewWanted(summaryOf(d), d, [id])).toBe(false);
      expect(previewView(summaryOf(d), d, runOf())).toBe(NO_PREVIEW);
    }
    expect(() => previewSource({ chainId: id, endpoints: pair() })).toThrow('chain not covered');
  });

  it('on a covered test network, every ordinary transaction is tried, plain sends included; off the switch’s list, none', () => {
    for (const [, d] of CARDS) {
      expect(previewKind(summaryOf(d), d, [CHAIN])).toBe('check');
      expect(previewKind(summaryOf(d), d, [])).toBeNull();
      expect(previewKind(summaryOf(d), d, [11155111])).toBeNull();
    }
  });

  it('phase 6’s candidates (OP Sepolia, Arbitrum Sepolia, Sonic testnet): test networks, not mainnets, not chains the preview runs on; the engine runs there only for the probe, which asks for it by name', async () => {
    expect(Object.keys(PREVIEW_CANDIDATE_CHAINS).map(Number).sort((x, y) => x - y)).toEqual([14601, 421614, 11155420]);
    for (const id of Object.keys(PREVIEW_CANDIDATE_CHAINS).map(Number)) {
      expect(Object.hasOwn(TEST_EVM_CHAINS, id), String(id)).toBe(true);
      expect(Object.hasOwn(KNOWN_EVM_MAINNETS, id), String(id)).toBe(false);
      expect(Object.hasOwn(PREVIEW_CHAINS, id), String(id)).toBe(false);
      expect(isPreviewChain(id)).toBe(false);
      expect(isPreviewCandidateChain(id)).toBe(true);
      // The window: no preview even if a switch's list named it.
      const d = decodedOf('0x', 10n ** 17n, OTHER, id);
      expect(previewKind(summaryOf(d), d, [id])).toBeNull();
      expect(previewView(summaryOf(d), d, runOf())).toBe(NO_PREVIEW);
      expect(() => previewSource({ chainId: id, endpoints: pair() })).toThrow('chain not covered');
      expect(() => previewSource({ chainId: id, endpoints: pair(), probeCandidate: false })).toThrow('chain not covered');
      // The probe's source runs on it, for that chain only.
      const s = previewSource({ chainId: id, endpoints: pair(), probeCandidate: true });
      // ... and refuses a request for another chain, as every source does.
      const other = decodedOf('0x', 1n, OTHER, CHAIN) as Extract<DecodedApproval, { kind: 'evm_tx' }>;
      expect(await s.run({ chainId: CHAIN, from: USER, tx: other.tx }, new AbortController().signal)).toEqual({ kind: 'unavailable', why: 'chain' });
    }
    // No mainnet is a candidate.
    for (const id of Object.keys(KNOWN_EVM_MAINNETS).map(Number)) expect(() => previewSource({ chainId: id, endpoints: pair(), probeCandidate: true }), String(id)).toThrow('chain not covered');
  });
});

describe('D1101: harmless notes (a pinned contract’s exact note on an honest coin send)', () => {
  const WETH = '0x4200000000000000000000000000000000000006';
  const FAKE_WETH = '0x5555555555555555555555555555555555555555';
  const VALUE = 10n ** 17n;
  const depositLog = (from: string, to: string = USER, wad = VALUE) => ({ address: from, topics: [DEPOSIT_TOPIC, word(to)], data: `0x${wad.toString(16).padStart(64, '0')}` });
  const sendTo = (to: string) => decodedOf('0x', VALUE, to);
  const runFor = async (to: string, over: Partial<World>) => {
    const d = sendTo(to) as Extract<DecodedApproval, { kind: 'evm_tx' }>;
    const r = await previewSource({ chainId: CHAIN, endpoints: pair(over), randomBytes: seededRandom() }).run({ chainId: CHAIN, from: USER, tx: d.tx }, signal());
    return { d, r, v: previewView(summaryOf(d), d, r) };
  };

  it('the pins: WETH9 on Sepolia and Base Sepolia only, test networks, the Deposit topic, a code hash each', () => {
    expect(Object.keys(HARMLESS_NOTES).map(Number).sort((a, b) => a - b)).toEqual([84532, 11155111]);
    for (const [id, notes] of Object.entries(HARMLESS_NOTES)) {
      expect(Object.hasOwn(PREVIEW_CHAINS, Number(id))).toBe(true);
      for (const n of notes) {
        expect(n.address).toBe(n.address.toLowerCase());
        expect(n.codeHash).toMatch(/^0x[0-9a-f]{64}$/u);
        expect(n.topic).toBe(DEPOSIT_TOPIC);
      }
    }
    expect(harmlessNotesOn(CHAIN).map((n) => n.address)).toEqual([WETH]);
    expect(harmlessNotesOn(1)).toEqual([]);
  });

  it('an honest coin send to the pinned WETH9 (its Deposit, its balance up by exactly that): complete, so the double-check is silent', async () => {
    const { r, v } = await runFor(WETH, { change: { native: -VALUE, [WETH]: VALUE }, user: { kind: 'ok', gasUsed: 45_000n, logs: [depositLog(WETH)] } });
    expect(r.kind).toBe('ok');
    expect(v.lines).toEqual([]);
  });

  it('the same Deposit from any other contract: partial, the amber line', async () => {
    const { r, v } = await runFor(FAKE_WETH, { change: { native: -VALUE, [FAKE_WETH]: VALUE }, user: { kind: 'ok', gasUsed: 45_000n, logs: [depositLog(FAKE_WETH)] } });
    expect(r.kind).toBe('partial');
    expect(v.lines).toEqual([{ level: 'warning', code: 'not_tried' }]);
  });

  it('the pinned WETH9 whose note disagrees with its balance, or that logs something else naming the user: partial, amber', async () => {
    for (const over of [
      { change: { native: -VALUE, [WETH]: VALUE - 1n }, user: { kind: 'ok' as const, gasUsed: 45_000n, logs: [depositLog(WETH)] } },
      { change: { native: -VALUE, [WETH]: VALUE }, user: { kind: 'ok' as const, gasUsed: 45_000n, logs: [depositLog(WETH), { address: WETH, topics: [`0x${'ab'.repeat(32)}`, word(USER)], data: '0x' }] } },
      { change: { native: -VALUE, [WETH]: VALUE }, user: { kind: 'ok' as const, gasUsed: 45_000n, logs: [{ ...depositLog(WETH), topics: [`0x${'cd'.repeat(32)}`, word(USER)] }] } },
    ]) {
      const { r, v } = await runFor(WETH, over);
      expect(r.kind).toBe('partial');
      expect(v.lines).toEqual([{ level: 'warning', code: 'not_tried' }]);
    }
  });

  it('the pinned WETH9 that also moves something unexpected (USDC leaving): still red', async () => {
    const { v } = await runFor(WETH, { change: { native: -VALUE, [WETH]: VALUE, [LISTED_USDC]: -5_000_000n }, before: { native: 10n ** 18n, [LISTED_USDC]: 5_000_000n }, user: { kind: 'ok', gasUsed: 60_000n, logs: [depositLog(WETH), transferLog(LISTED_USDC, USER, OTHER, 5_000_000n)] } });
    expect(v.lines[0]).toEqual({ level: 'danger', code: 'more_leaving' });
  });

  it('on an estimate window too: a direct deposit() to the pinned WETH9 is a complete run (its rows, nothing else)', async () => {
    const d = decodedOf('0xd0e30db0', VALUE, WETH) as Extract<DecodedApproval, { kind: 'evm_tx' }>;
    const r = await previewSource({ chainId: CHAIN, endpoints: pair({ change: { native: -VALUE, [WETH]: VALUE }, user: { kind: 'ok', gasUsed: 45_000n, logs: [depositLog(WETH)] } }), randomBytes: seededRandom() }).run({ chainId: CHAIN, from: USER, tx: d.tx }, signal());
    expect(r.kind).toBe('ok');
    const v = previewView(summaryOf(d), d, r);
    expect(v.complete).toBe(true);
    expect(v.lines).toEqual([]);
    expect(v.rows.map((m) => [m.direction, m.token.kind, m.units, m.complete])).toEqual([
      ['out', 'native', VALUE, true],
      ['in', 'unlisted', VALUE, true],
    ]);
  });

  it('with no pins (another table), the honest send to WETH9 is partial again: the pin is what makes it quiet', async () => {
    const d = sendTo(WETH) as Extract<DecodedApproval, { kind: 'evm_tx' }>;
    const r = await previewSource({ chainId: CHAIN, endpoints: pair({ change: { native: -VALUE, [WETH]: VALUE }, user: { kind: 'ok', gasUsed: 45_000n, logs: [depositLog(WETH)] } }), randomBytes: seededRandom(), harmlessNotes: {} }).run({ chainId: CHAIN, from: USER, tx: d.tx }, signal());
    expect(r.kind).toBe('partial');
  });
});

