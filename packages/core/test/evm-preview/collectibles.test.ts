// D976 phase 4 (D1076), collectibles: the run reads the items its logs move from or to the user (an ERC-721 item's
// `ownerOf(id)`, the user's ERC-1155 `balanceOf(user, id)`) and a single item's approval (`getApproved(id)`) from the
// collections' own state, before and after the user's call, as it reads balances; a log only says WHICH item to read.
// Each behaviour as a test over the scripted node (fake-node.ts); the anvil lane runs the same on a real EVM
// (test-anvil/evm-preview/engine.test.ts, "D976 phase 4: collectibles").
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { keccak256, toHex } from 'viem';
import { describe, expect, it } from 'vitest';
import { summarizeApproval } from '../../src/decode/summary.ts';
import type { DecodedApproval } from '../../src/decode/request.ts';
import { checksumAddress, parseHex0x } from '../../src/decode/hex.ts';
import { agreeRuns, sameCounts, sameItems } from '../../src/evm-preview/agree.ts';
import { TRANSFER_BATCH_TOPIC, TRANSFER_SINGLE_TOPIC, TRANSFER_TOPIC, batchOf, itemMoves, nominateItems, nominatePermissions, unmeasuredChange, unreadableItems } from '../../src/evm-preview/discover.ts';
import { MAX_CALLS_PER_ENDPOINT, MAX_ITEMS, MAX_PERMISSIONS, MAX_TOKENS, readerGas } from '../../src/evm-preview/limits.ts';
import { READER_CODE, READ_SELECTORS, readerInput } from '../../src/evm-preview/reader.ts';
import { previewSource } from '../../src/evm-preview/source.ts';
import type { ItemChange, PermissionChange, PreviewRun, PreviewTransport } from '../../src/evm-preview/types.ts';
import { previewView } from '../../src/evm-preview/view.ts';
import type { KnownTokenList } from '../../src/known-tokens.ts';
import { KNOWN_TOKENS } from '../../src/known-tokens.ts';
import {
  CHAIN,
  type FakeEndpoint,
  LISTED_USDC,
  type Log,
  USER,
  type World,
  ZERO,
  addressAnswer,
  batchData,
  fakeEndpoint,
  header,
  itemReadKey,
  nftApprovalLog,
  nftTransferLog,
  seededRandom,
  transferBatchLog,
  transferLog,
  transferSingleLog,
  txOf,
  word,
  world,
} from './fake-node.ts';

const signal = () => new AbortController().signal;
const cs = (a: string) => checksumAddress(parseHex0x(a, 20));
const COL = '0x6666666666666666666666666666666666666666';
const MULTI = '0x7777777777777777777777777777777777777777';
const OTHER = '0x4444444444444444444444444444444444444444';
const SPENDER = '0x70997970c51812dc3a010c7d01b50e0d17dc79c8';
const sig = (s: string) => keccak256(toHex(s));
const w = (n: bigint) => n.toString(16).padStart(64, '0');

function pair(a: Partial<World> = {}, b: Partial<World> = a, tamperB?: FakeEndpoint['tamper']): [FakeEndpoint, FakeEndpoint] {
  return [fakeEndpoint('https://a.example', world(a)), fakeEndpoint('https://b.example', world(b), tamperB)];
}
const run = (eps: [PreviewTransport, PreviewTransport], tx = txOf()): Promise<PreviewRun> =>
  previewSource({ chainId: CHAIN, endpoints: eps, randomBytes: seededRandom() }).run({ chainId: CHAIN, from: USER, tx }, signal());
type Reads = [string, bigint[] | null, bigint[] | null][];
/** A world whose user's call logs `logs`; `reads`: the item and approval reads (null: that side fails). */
const okWith = (logs: Log[], reads: Reads = [], over: Partial<World> = {}): Partial<World> => ({
  user: { kind: 'ok', gasUsed: 80_000n, logs },
  perms: new Map(reads.map(([k, before, after]) => [k, { before, after }])),
  // A collection's own count (balanceOf(user)) can't be read unless a test says so (ERC-1155 has none).
  unreadable: new Set([COL, MULTI]),
  ...over,
});
const owner = (id: bigint, before: string | null, after: string | null): Reads[number] => [itemReadKey('owner', COL, id), before === null ? null : [addressAnswer(before)], after === null ? null : [addressAnswer(after)]];
const held = (id: bigint, before: bigint | null, after: bigint | null, at = MULTI): Reads[number] => [itemReadKey('held', at, id), before === null ? null : [before], after === null ? null : [after]];
const approved = (id: bigint, before: string | null, after: string | null): Reads[number] => [itemReadKey('approved', COL, id), before === null ? null : [addressAnswer(before)], after === null ? null : [addressAnswer(after)]];

/** A decoded request to an unknown program (no exact card), and one sending coin with it (the "maybe more" card). */
const decodedOf = (value = 0n, data = '0xdeadbeef'): DecodedApproval => ({ kind: 'evm_tx', chainId: CHAIN, tx: txOf({ value, data }) });
const viewOf = (r: PreviewRun | 'loading', value = 0n, list: KnownTokenList = KNOWN_TOKENS, data = '0xdeadbeef') => {
  const d = decodedOf(value, data);
  return previewView(summarizeApproval(d, { address: USER }), d, r, list);
};
const rowsOf = (r: PreviewRun, value = 0n) => viewOf(r, value).rows.map((m) => [m.direction, m.token.kind, m.token.kind === 'collectible' ? `${m.token.id.toLowerCase()}#${m.token.item}` : m.token.kind === 'native' ? 'native' : m.token.id.toLowerCase(), m.units]);

describe('the events and the reads are the standards\' own', () => {
  it('topics and selectors are keccak256 of their signatures', () => {
    expect(TRANSFER_TOPIC).toBe(sig('Transfer(address,address,uint256)'));
    expect(TRANSFER_SINGLE_TOPIC).toBe(sig('TransferSingle(address,address,address,uint256,uint256)'));
    expect(TRANSFER_BATCH_TOPIC).toBe(sig('TransferBatch(address,address,address,uint256[],uint256[])'));
    expect(READ_SELECTORS.owner).toBe(sig('ownerOf(uint256)').slice(0, 10));
    expect(READ_SELECTORS.held).toBe(sig('balanceOf(address,uint256)').slice(0, 10));
    expect(READ_SELECTORS.item_approval).toBe(sig('getApproved(uint256)').slice(0, 10));
  });

  it('decision D1 of D1076: nothing a collection says about itself is read: no tokenURI, uri, name or symbol selector anywhere in the engine', () => {
    const banned = ['tokenURI(uint256)', 'uri(uint256)', 'name()', 'symbol()', 'contractURI()', 'baseURI()'].map((s) => sig(s).slice(2, 10));
    for (const s of Object.values(READ_SELECTORS)) expect(banned).not.toContain(s.slice(2));
    const dir = join(dirname(fileURLToPath(import.meta.url)), '../../src/evm-preview');
    for (const f of readdirSync(dir)) {
      const text = readFileSync(join(dir, f), 'utf8').toLowerCase();
      for (const b of banned) expect(text, `${f} names ${b}`).not.toContain(b);
    }
  });
});

describe('the reader\'s new queries (its code unchanged)', () => {
  const W = (a: string) => w(BigInt(a));
  const sel = (h: string) => h.padEnd(64, '0');

  it('the code is phase 3\'s, byte for byte', () => {
    expect(keccak256(READER_CODE as `0x${string}`)).toBe(keccak256(('0x46608052600143034060a0524360c0524260e05248610100524161012052446101405245610160524a61018052600035316101a052' +
      '6101c060205b80361115608b57806020013560005280608001356004528060a001356024528060c00135604452606082602001826040' +
      '013560008435620186a0fa81606001353d14168252906080019060e001603a565b50608090036080f3') as `0x${string}`));
  });

  it('ownerOf(id) and getApproved(id) send no user argument (36 bytes); balanceOf(user, id) sends both (68); each answers one word', () => {
    expect(readerInput(USER, [{ kind: 'owner', collection: COL, id: 42n }])).toBe(`0x${W(USER)}${W(COL)}${sel('6352211e')}${w(0x24n)}${w(0x20n)}${w(42n)}${w(0n)}${w(0n)}`);
    expect(readerInput(USER, [{ kind: 'item_approval', collection: COL, id: 42n }])).toBe(`0x${W(USER)}${W(COL)}${sel('081812fc')}${w(0x24n)}${w(0x20n)}${w(42n)}${w(0n)}${w(0n)}`);
    expect(readerInput(USER, [{ kind: 'held', collection: MULTI, id: 7n }])).toBe(`0x${W(USER)}${W(MULTI)}${sel('00fdd58e')}${w(0x44n)}${w(0x20n)}${W(USER)}${w(7n)}${w(0n)}`);
  });

  it('an id is a whole 256-bit word; one outside it is refused, never cut', () => {
    const top = (1n << 256n) - 1n;
    expect(readerInput(USER, [{ kind: 'owner', collection: COL, id: top }])).toBe(`0x${W(USER)}${W(COL)}${sel('6352211e')}${w(0x24n)}${w(0x20n)}${'f'.repeat(64)}${w(0n)}${w(0n)}`);
    expect(() => readerInput(USER, [{ kind: 'owner', collection: COL, id: 1n << 256n }])).toThrow(RangeError);
    expect(() => readerInput(USER, [{ kind: 'held', collection: COL, id: -1n }])).toThrow(RangeError);
  });

  it('the up-front gas check keeps room for every cap: 2 × the reader at 60 queries is 13.4 million gas', () => {
    expect(MAX_ITEMS).toBe(20);
    expect(2n * readerGas(MAX_TOKENS + MAX_PERMISSIONS + MAX_ITEMS)).toBe(13_400_000n);
  });
});

describe('discovery: which item a log names', () => {
  it('each shape nominates exactly its read: ERC-721 Transfer from or to the user (ownerOf), TransferSingle and TransferBatch from or to the user (balanceOf(user, id)), ERC-721 Approval by the user (getApproved)', () => {
    const logs = [
      nftTransferLog(COL, USER, OTHER, 1n),
      nftTransferLog(COL, OTHER, USER, 2n),
      nftTransferLog(COL, OTHER, SPENDER, 3n), // not the user's
      transferSingleLog(MULTI, OTHER, USER, OTHER, 7n, 1n),
      transferBatchLog(MULTI, USER, OTHER, USER, [8n, 9n], [1n, 2n]),
      nftTransferLog(COL, USER, OTHER, 1n), // again: once
    ];
    expect(nominateItems(logs, USER)).toEqual([
      { kind: 'owner', collection: COL, id: 1n },
      { kind: 'owner', collection: COL, id: 2n },
      { kind: 'held', collection: MULTI, id: 7n },
      { kind: 'held', collection: MULTI, id: 8n },
      { kind: 'held', collection: MULTI, id: 9n },
    ]);
    expect(nominatePermissions([nftApprovalLog(COL, USER, SPENDER, 5n), nftApprovalLog(COL, OTHER, SPENDER, 6n)], USER)).toEqual([{ kind: 'item_approval', collection: COL, id: 5n }]);
  });

  it('the user only as an ERC-1155 operator nominates nothing, and the log keeps the run partial', () => {
    const l = transferSingleLog(MULTI, USER, OTHER, SPENDER, 7n, 1n);
    expect(nominateItems([l], USER)).toEqual([]);
    expect(unmeasuredChange([l], USER)).toBe(true);
  });

  it('TransferBatch: only the canonical encoding of two equal arrays of at most MAX_ITEMS is attributable', () => {
    expect(batchOf(batchData([1n, 2n], [3n, 4n]))).toEqual([{ id: 1n, value: 3n }, { id: 2n, value: 4n }]);
    expect(batchOf(batchData([], []))).toEqual([]);
    const good = batchData([1n, 2n], [3n, 4n]);
    const words = good.slice(2).match(/.{64}/gu) as string[];
    const join = (ws: string[]) => `0x${ws.join('')}`;
    const bad: [string, string][] = [
      ['a first offset that isn\'t 0x40', join([w(0x20n), ...words.slice(1)])],
      ['a second offset that isn\'t 0x60 + 32n', join([words[0] as string, w(0xc0n), ...words.slice(2)])],
      ['unequal lengths', join([...words.slice(0, 5), w(3n), ...words.slice(6)])],
      ['trailing bytes', `${good}${w(0n)}`],
      ['a word cut short', good.slice(0, -2)],
    ];
    for (const [what, data] of bad) {
      expect(batchOf(data), what).toBeNull();
      const l = transferBatchLog(MULTI, USER, USER, OTHER, [], [], data);
      expect(itemMoves(l), what).toBe('bad');
      expect(nominateItems([l], USER), what).toEqual([]);
      expect(unmeasuredChange([l], USER), what).toBe(true);
    }
    // A TransferSingle whose data isn't exactly 2 words: the same.
    const single = { ...transferSingleLog(MULTI, USER, USER, OTHER, 7n, 1n), data: `0x${w(7n)}` };
    expect(itemMoves(single)).toBe('bad');
    expect(unmeasuredChange([single], USER)).toBe(true);
    // The security review of PR 419: one from or to the user can't be read item by item, so the run shows nothing.
    expect(unreadableItems([single], USER)).toBe('malformed');
    expect(unreadableItems([transferBatchLog(MULTI, USER, USER, OTHER, [], [], bad[0]?.[1])], USER)).toBe('malformed');
    expect(unreadableItems([{ ...single, topics: single.topics.slice(0, 3) }], USER)).toBe('malformed');
    // The user only as the operator: none of their items moved; partial, as before.
    expect(unreadableItems([transferBatchLog(MULTI, USER, OTHER, SPENDER, [], [], bad[0]?.[1])], USER)).toBeNull();
  });

  it('the security review of PR 419: a TransferBatch of more than MAX_ITEMS ids (zero values counted too) is "over", never dropped', () => {
    const ids = Array.from({ length: MAX_ITEMS + 1 }, (_, i) => BigInt(i));
    const over: [string, string][] = [
      ['21 ids', batchData(ids, ids.map(() => 1n))],
      ['1 real, 20 zero-value', batchData(ids, ids.map((_, i) => (i === 0 ? 1n : 0n)))],
      ['a declared length past the data', `0x${w(0x40n)}${w(0x60n)}${w(1n << 200n)}${w(0n)}`],
      ['more data than 20 pairs fill', `0x${'0'.repeat(64 * (5 + 2 * MAX_ITEMS))}`],
    ];
    for (const [what, data] of over) {
      expect(batchOf(data), what).toBe('over');
      const out = transferBatchLog(MULTI, USER, USER, OTHER, [], [], data);
      expect(itemMoves(out), what).toBe('over');
      expect(unreadableItems([out], USER), what).toBe('too_many');
      expect(unreadableItems([transferBatchLog(MULTI, OTHER, OTHER, USER, [], [], data)], USER), what).toBe('too_many');
      expect(unreadableItems([transferBatchLog(MULTI, USER, OTHER, SPENDER, [], [], data)], USER), what).toBeNull();
      expect(unmeasuredChange([out], USER), what).toBe(true);
    }
    expect(batchOf(batchData(ids.slice(1), ids.slice(1)))).toHaveLength(MAX_ITEMS);
  });

  it('bounded: a batch over the cap is refused by its length before anything is parsed', () => {
    const huge = `0x${'0'.repeat(64 * 10_000)}`;
    const t0 = performance.now();
    for (let i = 0; i < 1_000; i++) expect(batchOf(huge)).toBe('over');
    expect(performance.now() - t0).toBeLessThan(500);
  });
});

describe('the run reads the items its logs name', () => {
  it('an ERC-721 item leaving: read from state (owned before, not after), the collection\'s count accounted for: complete, one "You send" row, no "Unlisted token" row', async () => {
    const w0 = okWith([nftTransferLog(COL, USER, OTHER, 42n)], [owner(42n, USER, OTHER)], { unreadable: new Set([MULTI]), before: { native: 10n ** 18n, [COL]: 3n }, change: { [COL]: -1n } });
    const eps = pair(w0);
    const r = await run(eps);
    expect(r.kind).toBe('ok');
    if (r.kind !== 'ok') return;
    expect(r.items).toEqual([{ kind: 'erc721', collection: cs(COL), id: 42n, before: cs(USER), after: cs(OTHER), mineBefore: true, mineAfter: false }]);
    expect(r.counts).toEqual([{ collection: cs(COL), before: 3n, after: 2n }]);
    expect(r.deltas.some((d) => d.asset.kind === 'erc20' && d.asset.token.toLowerCase() === COL)).toBe(false);
    expect(eps.map((e) => e.bodies.length)).toEqual([3, 3]);
    const v = viewOf(r);
    expect(v.complete).toBe(true);
    expect(v.rows).toEqual([{ basis: 'estimate', complete: true, direction: 'out', chain: 'evm', token: { kind: 'collectible', id: cs(COL), item: '42', standard: 'erc721', name: null }, units: 1n }]);
    expect(v.lines).toEqual([]);
  });

  it('D2 of D1076: the count its items don\'t account for (a collection that moved two and logged one) stays a token row, and the run is partial', async () => {
    const r = await run(pair(okWith([nftTransferLog(COL, USER, OTHER, 42n)], [owner(42n, USER, OTHER)], { unreadable: new Set([MULTI]), before: { native: 10n ** 18n, [COL]: 3n }, change: { [COL]: -2n } })));
    expect(r.kind).toBe('partial');
    expect(rowsOf(r)).toEqual([['out', 'unlisted', COL, 2n], ['out', 'collectible', `${COL}#42`, 1n]]);
    if (r.kind === 'partial') expect(r.counts).toEqual([]);
  });

  it('a mint to the user: the read before fails and the first log is a mint, so "no owner" before: "You get", complete', async () => {
    const r = await run(pair(okWith([nftTransferLog(COL, ZERO, USER, 7n)], [owner(7n, null, USER)])));
    expect(r.kind).toBe('ok');
    if (r.kind === 'ok') expect(r.items).toEqual([{ kind: 'erc721', collection: cs(COL), id: 7n, before: null, after: cs(USER), mineBefore: false, mineAfter: true }]);
    expect(rowsOf(r)).toEqual([['in', 'collectible', `${COL}#7`, 1n]]);
  });

  it('a burn by the user: the read after fails and the last log is a burn: "You send", complete', async () => {
    const r = await run(pair(okWith([nftTransferLog(COL, USER, ZERO, 7n)], [owner(7n, USER, null)])));
    expect(r.kind).toBe('ok');
    expect(rowsOf(r)).toEqual([['out', 'collectible', `${COL}#7`, 1n]]);
  });

  it('review item 3: a failed read counts as "no owner" only on the side the log\'s zero address explains; anywhere else the item is left out and the run partial', async () => {
    const cases: [string, Log[], Reads[number]][] = [
      // A contract failing ownerOf before an ordinary transfer in, to fake a "You get" for an item the user had.
      ['before, on a transfer in', [nftTransferLog(COL, OTHER, USER, 7n)], owner(7n, null, USER)],
      ['after, on a transfer out', [nftTransferLog(COL, USER, OTHER, 7n)], owner(7n, USER, null)],
      ['before, on a burn', [nftTransferLog(COL, USER, ZERO, 7n)], owner(7n, null, null)],
      ['after, on a mint', [nftTransferLog(COL, ZERO, USER, 7n)], owner(7n, null, null)],
      // A mint then a transfer on: the last log is no burn.
      ['after, on a mint passed on', [nftTransferLog(COL, ZERO, USER, 7n), nftTransferLog(COL, USER, OTHER, 7n)], owner(7n, null, null)],
    ];
    for (const [what, logs, read] of cases) {
      const r = await run(pair(okWith(logs, [read])));
      expect(r.kind, what).toBe('partial');
      if (r.kind === 'partial') expect(r.items, what).toEqual([]);
      expect(viewOf(r).rows, what).toEqual([]);
      expect(viewOf(r).lines.map((l) => l.code), what).toEqual(['not_measured']);
    }
  });

  it('an owner word that isn\'t an address (bits above 160): the read failed, the item left out, partial', async () => {
    const r = await run(pair(okWith([nftTransferLog(COL, USER, OTHER, 7n)], [[itemReadKey('owner', COL, 7n), [BigInt(USER)], [(1n << 200n) | BigInt(OTHER)]]])));
    expect(r.kind).toBe('partial');
    if (r.kind === 'partial') expect(r.items).toEqual([]);
  });

  it('the shown owner is the read, never the log: a log moving the item while ownerOf still says the user (HidingCollectible): no row, partial', async () => {
    const r = await run(pair(okWith([nftTransferLog(COL, USER, OTHER, 7n)], [owner(7n, USER, USER)])));
    expect(r.kind).toBe('partial');
    expect(viewOf(r).rows).toEqual([]);
    // A log of a transfer that never happened (LyingCollectible): the same.
    const lying = await run(pair(okWith([nftTransferLog(COL, OTHER, USER, 8n)], [owner(8n, OTHER, OTHER)])));
    expect(lying.kind).toBe('partial');
    expect(viewOf(lying).rows).toEqual([]);
  });

  it('mutation: changing a log\'s value never moves a row (the rows are the reads)', async () => {
    const reads = [owner(42n, USER, OTHER), held(7n, 5n, 3n)];
    const honest = await run(pair(okWith([nftTransferLog(COL, USER, OTHER, 42n), transferSingleLog(MULTI, USER, USER, OTHER, 7n, 2n)], reads)));
    expect(honest.kind).toBe('ok');
    for (const logs of [
      [nftTransferLog(COL, USER, SPENDER, 42n), transferSingleLog(MULTI, USER, USER, OTHER, 7n, 2n)],
      [nftTransferLog(COL, USER, OTHER, 42n), transferSingleLog(MULTI, USER, USER, OTHER, 7n, 1_000n)],
    ]) {
      const r = await run(pair(okWith(logs, reads)));
      expect(r.kind).toBe('partial');
      expect(rowsOf(r)).toEqual(rowsOf(honest));
    }
  });

  it('ERC-1155: the user\'s count before and after (TransferSingle): the count that moved is the difference; a log that disagrees keeps it partial, and the row shows the read', async () => {
    const r = await run(pair(okWith([transferSingleLog(MULTI, USER, USER, OTHER, 7n, 2n)], [held(7n, 5n, 3n)])));
    expect(r.kind).toBe('ok');
    if (r.kind === 'ok') expect(r.items).toEqual([{ kind: 'erc1155', collection: cs(MULTI), id: 7n, before: 5n, after: 3n }]);
    expect(rowsOf(r)).toEqual([['out', 'collectible', `${MULTI}#7`, 2n]]);
    const off = await run(pair(okWith([transferSingleLog(MULTI, USER, USER, OTHER, 7n, 2n)], [held(7n, 5n, 2n)])));
    expect(off.kind).toBe('partial');
    expect(rowsOf(off)).toEqual([['out', 'collectible', `${MULTI}#7`, 3n]]);
  });

  it('ERC-1155 TransferBatch in and out, and the logs summed per item (in minus out)', async () => {
    const logs = [transferBatchLog(MULTI, OTHER, OTHER, USER, [1n, 2n], [1n, 4n]), transferSingleLog(MULTI, USER, USER, OTHER, 2n, 1n)];
    const r = await run(pair(okWith(logs, [held(1n, 0n, 1n), held(2n, 10n, 13n)])));
    expect(r.kind).toBe('ok');
    expect(rowsOf(r)).toEqual([['in', 'collectible', `${MULTI}#1`, 1n], ['in', 'collectible', `${MULTI}#2`, 3n]]);
  });

  it('an ERC-1155 read that fails, before or after: left out, partial', async () => {
    for (const read of [held(7n, null, 3n), held(7n, 5n, null)]) {
      const r = await run(pair(okWith([transferSingleLog(MULTI, USER, USER, OTHER, 7n, 2n)], [read])));
      expect(r.kind).toBe('partial');
      expect(viewOf(r).rows).toEqual([]);
    }
  });

  it('a single-item approval: getApproved before and after; a "You allow" row naming who can take it; complete', async () => {
    const r = await run(pair(okWith([nftApprovalLog(COL, USER, SPENDER, 42n)], [approved(42n, ZERO, SPENDER)])));
    expect(r.kind).toBe('ok');
    if (r.kind !== 'ok') return;
    expect(r.permissions).toEqual([{ kind: 'item_approval', collection: cs(COL), id: 42n, before: null, after: cs(SPENDER) }]);
    expect(viewOf(r).permissions).toEqual([{ basis: 'estimate', complete: true, direction: 'allow', chain: 'evm', via: 'item', token: { kind: 'collectible', id: cs(COL), item: '42' }, spender: cs(SPENDER), units: 1n, expiration: null, emptyBalance: false }]);
  });

  it('a single-item approval cleared, or the same as before: no row; one whose view disagrees with its log: partial', async () => {
    const cleared = await run(pair(okWith([nftApprovalLog(COL, USER, ZERO, 42n)], [approved(42n, SPENDER, ZERO)])));
    expect(cleared.kind).toBe('ok');
    expect(viewOf(cleared).permissions).toEqual([]);
    const same = await run(pair(okWith([nftApprovalLog(COL, USER, SPENDER, 42n)], [approved(42n, SPENDER, SPENDER)])));
    expect(same.kind).toBe('ok');
    expect(viewOf(same).permissions).toEqual([]);
    const hiding = await run(pair(okWith([nftApprovalLog(COL, USER, SPENDER, 42n)], [approved(42n, ZERO, OTHER)])));
    expect(hiding.kind).toBe('partial');
    expect(viewOf(hiding).permissions.map((p) => p.spender.toLowerCase())).toEqual([OTHER]);
    const unread = await run(pair(okWith([nftApprovalLog(COL, USER, SPENDER, 42n)])));
    expect(unread.kind).toBe('partial');
    if (unread.kind === 'partial') expect(unread.permissions).toEqual([]);
  });

  it('a transfer that clears the item\'s approval (OpenZeppelin v4\'s Approval to nobody before its Transfer): complete; and after a burn its failed getApproved is "nobody"', async () => {
    const out = await run(pair(okWith([nftApprovalLog(COL, USER, ZERO, 42n), nftTransferLog(COL, USER, OTHER, 42n)], [approved(42n, SPENDER, ZERO), owner(42n, USER, OTHER)])));
    expect(out.kind).toBe('ok');
    const burnt = await run(pair(okWith([nftApprovalLog(COL, USER, ZERO, 42n), nftTransferLog(COL, USER, ZERO, 42n)], [approved(42n, SPENDER, null), owner(42n, USER, null)])));
    expect(burnt.kind).toBe('ok');
    expect(viewOf(burnt).permissions).toEqual([]);
    // Without the burn, a failed getApproved after is not "nobody": left out, partial.
    const unexplained = await run(pair(okWith([nftApprovalLog(COL, USER, ZERO, 42n), nftTransferLog(COL, USER, OTHER, 42n)], [approved(42n, SPENDER, null), owner(42n, USER, OTHER)])));
    expect(unexplained.kind).toBe('partial');
  });

  it('an ERC-20 with an indexed amount (a 4-topic Transfer): ownerOf fails, no item row; its balance row shows, partial', async () => {
    const TOKEN = '0x8888888888888888888888888888888888888888';
    const r = await run(pair(okWith([nftTransferLog(TOKEN, USER, OTHER, 500n)], [], { before: { native: 10n ** 18n, [TOKEN]: 1_000n }, change: { [TOKEN]: -500n } })));
    expect(r.kind).toBe('partial');
    expect(rowsOf(r)).toEqual([['out', 'unlisted', TOKEN, 500n]]);
  });

  it('a run with an item row is never "nothing found"; a collectible leaving beside a "maybe more" card is the red "more leaving" line', async () => {
    const r = await run(pair(okWith([nftTransferLog(COL, USER, OTHER, 42n)], [owner(42n, USER, OTHER)])));
    expect(viewOf(r).lines).toEqual([]);
    expect(viewOf(r, 10n ** 15n).lines).toEqual([{ level: 'danger', code: 'more_leaving' }]);
    const gift = await run(pair(okWith([nftTransferLog(COL, OTHER, USER, 43n)], [owner(43n, OTHER, USER)])));
    expect(viewOf(gift).lines).toEqual([]);
    expect(viewOf(gift, 10n ** 15n).lines).toEqual([]);
  });

  it('D4 of D1076: a collectible call by its selector (transferFrom, safeTransferFrom, approve) keeps the amber line even when every item was read', async () => {
    const r = await run(pair(okWith([nftTransferLog(COL, USER, OTHER, 42n)], [owner(42n, USER, OTHER)])));
    expect(r.kind).toBe('ok');
    for (const s of ['transferFrom(address,address,uint256)', 'safeTransferFrom(address,address,uint256)', 'approve(address,uint256)']) {
      const v = viewOf(r, 0n, KNOWN_TOKENS, sig(s).slice(0, 10));
      expect(v.complete, s).toBe(false);
      expect(v.lines.map((l) => l.code), s).toEqual(['not_measured']);
      expect(v.rows.map((m) => m.token.kind), s).toEqual(['collectible']);
    }
  });

  it('a collection on Journear\'s list (a test list: none is listed today) gives its name from the list; the collection\'s own name never', async () => {
    const list = { ...KNOWN_TOKENS, evm: { ...KNOWN_TOKENS.evm, [CHAIN]: { ...KNOWN_TOKENS.evm[CHAIN], [cs(COL)]: { symbol: 'TEST', name: 'Test Collection', decimals: 0, kind: 'collectible', sources: ['test'], read: '2026-12-15' } } } } as KnownTokenList;
    const r = await run(pair(okWith([nftTransferLog(COL, OTHER, USER, 43n)], [owner(43n, OTHER, USER)])));
    expect(viewOf(r, 0n, list).rows.map((m) => (m.token.kind === 'collectible' ? m.token.name : 'x'))).toEqual(['Test Collection']);
    expect(viewOf(r).rows.map((m) => (m.token.kind === 'collectible' ? m.token.name : 'x'))).toEqual([null]);
    // No EVM collection is on the real list (adding one is a reviewed change).
    for (const table of Object.values(KNOWN_TOKENS.evm)) expect(Object.values(table).some((e) => e.kind === 'collectible')).toBe(false);
  });

  it('the order: outflows (coin, listed, unlisted, collectibles by collection then id), inflows the same', async () => {
    const logs = [nftTransferLog(COL, USER, OTHER, 10n), nftTransferLog(COL, USER, OTHER, 9n), transferSingleLog(MULTI, USER, OTHER, USER, 2n, 1n), transferLog(LISTED_USDC, USER, OTHER, 5n)];
    const r = await run(pair(okWith(logs, [owner(10n, USER, OTHER), owner(9n, USER, OTHER), held(2n, 0n, 1n)], { change: { [LISTED_USDC]: -5n } })));
    expect(rowsOf(r)).toEqual([
      ['out', 'listed', LISTED_USDC, 5n],
      ['out', 'collectible', `${COL}#9`, 1n],
      ['out', 'collectible', `${COL}#10`, 1n],
      ['in', 'collectible', `${MULTI}#2`, 1n],
    ]);
  });
});

describe('two providers over items', () => {
  const out = okWith([nftTransferLog(COL, USER, OTHER, 42n)], [owner(42n, USER, OTHER)]);

  it('one provider inventing an item log (or dropping one): its read is made on both, then compared: disagree', async () => {
    const quiet = okWith([], [owner(42n, USER, USER)]);
    for (const [a, b] of [[quiet, out], [out, quiet]] as const) {
      const eps = pair(a, b);
      expect(await run(eps)).toEqual({ kind: 'disagree' });
      for (const e of eps) expect(e.bodies.length).toBeLessThanOrEqual(MAX_CALLS_PER_ENDPOINT);
    }
  });

  it('different owners after: disagree; the same: the run', async () => {
    expect(await run(pair(out, okWith([nftTransferLog(COL, USER, OTHER, 42n)], [owner(42n, USER, SPENDER)])))).toEqual({ kind: 'disagree' });
    expect((await run(pair(out, out))).kind).toBe('ok');
  });

  it('caps per provider: more than MAX_ITEMS items on each is "too many"; on one only, nothing (one provider can\'t force the amber line)', async () => {
    const many = okWith(Array.from({ length: MAX_ITEMS + 1 }, (_, i) => nftTransferLog(COL, OTHER, USER, BigInt(i + 1))));
    expect(await run(pair(many))).toEqual({ kind: 'too_many', baseBlock: 1000n });
    expect(await run(pair(many, okWith([])))).toEqual({ kind: 'unavailable', why: 'malformed' });
    // At the cap: read (2 rounds), no "too many".
    const twenty = okWith(Array.from({ length: MAX_ITEMS }, (_, i) => nftTransferLog(COL, OTHER, USER, BigInt(i + 1))), Array.from({ length: MAX_ITEMS }, (_, i) => owner(BigInt(i + 1), OTHER, USER)));
    const r = await run(pair(twenty));
    expect(r.kind).toBe('ok');
    expect(viewOf(r).rows).toHaveLength(MAX_ITEMS);
    // Single-item approvals count under the permissions' cap.
    const approvals = okWith(Array.from({ length: MAX_PERMISSIONS + 1 }, (_, i) => nftApprovalLog(COL, USER, SPENDER, BigInt(i + 1))));
    expect(await run(pair(approvals))).toEqual({ kind: 'too_many', baseBlock: 1000n });
  });

  it('the security review of PR 419: an honest ERC-1155 drain padded to 21 ids (zero-value entries) beside a fake "You get": too many, no rows; 20 ids: every row', async () => {
    const TOKEN_IN = '0x8888888888888888888888888888888888888888';
    const ids = Array.from({ length: MAX_ITEMS + 1 }, (_, i) => BigInt(i + 1));
    const values = ids.map((_, i) => (i === 0 ? 5n : 0n));
    const padded = okWith([transferBatchLog(MULTI, SPENDER, USER, SPENDER, ids, values), transferLog(TOKEN_IN, OTHER, USER, 1_000n)], [held(1n, 5n, 0n)], { change: { [TOKEN_IN]: 1_000n } });
    const eps = pair(padded);
    expect(await run(eps)).toEqual({ kind: 'too_many', baseBlock: 1000n });
    expect(eps.map((e) => e.bodies.length)).toEqual([2, 2]);
    // On one provider only: unavailable (one provider can't force the amber line).
    expect(await run(pair(padded, okWith([transferLog(TOKEN_IN, OTHER, USER, 1_000n)], [], { change: { [TOKEN_IN]: 1_000n } })))).toEqual({ kind: 'unavailable', why: 'malformed' });
    // Exactly 20 ids: read, every one that changed a row.
    const twenty = ids.slice(0, MAX_ITEMS);
    const fits = okWith([transferBatchLog(MULTI, SPENDER, USER, SPENDER, twenty, twenty.map((_, i) => (i === 0 ? 5n : 0n))), transferLog(TOKEN_IN, OTHER, USER, 1_000n)], twenty.map((id) => held(id, id === 1n ? 5n : 0n, 0n)), { change: { [TOKEN_IN]: 1_000n } });
    const r = await run(pair(fits));
    expect(r.kind).toBe('ok');
    expect(rowsOf(r)).toEqual([['out', 'collectible', `${MULTI}#1`, 5n], ['in', 'unlisted', TOKEN_IN, 1_000n]]);
  });

  it('the security review of PR 419: a malformed ERC-1155 log from the user beside a fake "You get": unavailable, no rows', async () => {
    const TOKEN_IN = '0x8888888888888888888888888888888888888888';
    const bent = { ...transferSingleLog(MULTI, USER, USER, SPENDER, 7n, 5n), data: `0x${w(7n)}` };
    expect(await run(pair(okWith([bent, transferLog(TOKEN_IN, OTHER, USER, 1_000n)], [], { change: { [TOKEN_IN]: 1_000n } })))).toEqual({ kind: 'unavailable', why: 'malformed', cause: 'transaction' });
  });

  it('round 2 naming an item round 1 didn\'t (the same call on the same state): unavailable', async () => {
    let n = 0;
    const eps = pair(out, out, (ans, body) => {
      if (!body.includes('eth_simulateV1') || n++ === 0) return ans;
      const text = JSON.stringify(ans);
      const extra = nftTransferLog(COL, USER, OTHER, 99n);
      return text.replace('"logs":[{', `"logs":[${JSON.stringify({ ...extra, blockNumber: '0x3e9', logIndex: '0x9', transactionIndex: '0x1', removed: false })},{`);
    });
    expect(await run(eps)).toEqual({ kind: 'unavailable', why: 'malformed' });
  });

  it('a run with items stays within the budget: 3 calls per provider (latest block, round 1, round 2)', async () => {
    const eps = pair(out);
    await run(eps);
    expect(eps.map((e) => e.bodies.length)).toEqual([3, 3]);
    // Round 2's request reads exactly the nominated item, from both.
    for (const e of eps) expect(e.bodies[2]).toContain(`6352211e${'0'.repeat(56)}${w(0x24n)}${w(0x20n)}${w(42n)}`);
  });

  it('a seeded fuzz of broken answers over a run with items: the honest rows, or unavailable or disagree; never other rows', async () => {
    let seed = 11;
    const rnd = (n: number) => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed % n;
    };
    const mutate = (text: string): string => {
      switch (rnd(6)) {
        case 0:
          return text.slice(0, rnd(text.length));
        case 1: {
          const i = rnd(text.length);
          return text.slice(0, i) + String.fromCharCode(32 + rnd(90)) + text.slice(i + 1);
        }
        case 2:
          return text.replace(/"0x[0-9a-f]+"/u, '"0x00"');
        case 3:
          return text.replace(/"topics":\["0x[0-9a-f]{64}"/u, `"topics":["0x${'1'.repeat(64)}"`);
        case 4:
          return text.replace(/"returnData":"0x([0-9a-f]{100})/u, (_m, h: string) => `"returnData":"0x${h.slice(0, 99)}f`);
        default:
          return `${text}${text}`;
      }
    };
    const both = okWith([nftTransferLog(COL, USER, OTHER, 42n), transferSingleLog(MULTI, USER, USER, OTHER, 7n, 2n)], [owner(42n, USER, OTHER), held(7n, 5n, 3n)]);
    const honest = rowsOf(await run(pair(both)));
    expect(honest).toHaveLength(2);
    for (let i = 0; i < 300; i++) {
      let calls = 0;
      const target = rnd(3);
      const [a, b] = pair(both);
      b.tamper = (ans) => (calls++ === target ? mutate(JSON.stringify(ans)) : ans);
      const r = await run([a, b]);
      if (r.kind === 'ok' || r.kind === 'partial') expect(rowsOf(r)).toEqual(honest);
      else expect(['unavailable', 'disagree']).toContain(r.kind);
    }
  });
});

/** A seeded generator (mulberry32). */
function prng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (n: number) => Math.floor(next() * n);
  return { int, pick: <T,>(xs: readonly T[]): T => xs[int(xs.length)] as T };
}
type Rng = ReturnType<typeof prng>;
const COLS = [cs(COL), cs(MULTI), cs('0x9999999999999999999999999999999999999999')];
const WHO = [cs(USER), cs(OTHER), cs(SPENDER), null];

function randomItems(r: Rng): ItemChange[] {
  const out = new Map<string, ItemChange>();
  for (let i = r.int(5); i > 0; i--) {
    const collection = r.pick(COLS);
    const id = r.pick([0n, 1n, 42n, (1n << 256n) - 1n]);
    if (r.int(2)) {
      const before = r.pick(WHO);
      const after = r.pick(WHO);
      out.set(`721:${collection}:${id}`, { kind: 'erc721', collection, id, before, after, mineBefore: before === cs(USER), mineAfter: after === cs(USER) });
    } else out.set(`1155:${collection}:${id}`, { kind: 'erc1155', collection, id, before: BigInt(r.int(4)), after: BigInt(r.int(4)) });
  }
  return [...out.values()];
}
const randomApprovals = (r: Rng): PermissionChange[] =>
  [...new Map(Array.from({ length: r.int(3) }, () => {
    const id = r.pick([1n, 2n, 3n]);
    return [String(id), { kind: 'item_approval' as const, collection: cs(COL), id, before: r.pick(WHO), after: r.pick(WHO) }];
  })).values()];
const okRun = (r: Rng): Extract<PreviewRun, { kind: 'ok' }> => ({
  kind: 'ok',
  baseBlock: 1n,
  gasUsed: 1n,
  feePaidWei: 0n,
  deltas: [{ asset: { kind: 'native' }, before: 1n, after: 1n }],
  permissions: randomApprovals(r),
  items: randomItems(r),
  counts: r.int(2) ? [{ collection: cs(COL), before: BigInt(r.int(3)), after: BigInt(r.int(3)) }] : [],
});

describe('agreement and the view over items (seeded properties)', () => {
  it('any difference in an item, an id, an owner, a count or an item approval gives disagree; the same (order aside) gives the run', () => {
    const r = prng(76);
    for (let i = 0; i < 500; i++) {
      const a = okRun(r);
      expect(agreeRuns(a, { ...a, items: [...a.items].reverse(), counts: [...a.counts] })).toBe(a);
      const changes: (() => PreviewRun)[] = [
        () => ({ ...a, items: [...a.items, { kind: 'erc1155', collection: cs(SPENDER), id: 5n, before: 0n, after: 0n }] }),
        () => ({ ...a, counts: [...a.counts, { collection: cs(MULTI), before: 0n, after: 0n }] }),
        () => ({ ...a, permissions: [...a.permissions, { kind: 'item_approval', collection: cs(MULTI), id: 9n, before: null, after: null }] }),
      ];
      if (a.items.length > 0) {
        const j = r.int(a.items.length);
        const it = a.items[j] as ItemChange;
        changes.push(() => ({ ...a, items: a.items.map((x, k) => (k === j ? { ...x, id: x.id + 1n } : x)) }));
        changes.push(() => ({ ...a, items: a.items.filter((_, k) => k !== j) }));
        if (it.kind === 'erc1155') changes.push(() => ({ ...a, items: a.items.map((x, k) => (k === j ? { ...it, after: it.after + 1n } : x)) }));
        else changes.push(() => ({ ...a, items: a.items.map((x, k) => (k === j ? { ...it, after: it.after === cs(OTHER) ? cs(SPENDER) : cs(OTHER) } : x)) }));
      }
      if (a.counts.length > 0) changes.push(() => ({ ...a, counts: a.counts.map((c) => ({ ...c, after: c.after + 1n })) }));
      if (a.permissions.length > 0) changes.push(() => ({ ...a, permissions: a.permissions.map((p, k) => (k === 0 && p.kind === 'item_approval' ? { ...p, after: p.after === cs(OTHER) ? cs(SPENDER) : cs(OTHER) } : p)) }));
      const b = r.pick(changes)();
      expect(agreeRuns(a, b)).toEqual({ kind: 'disagree' });
      expect(agreeRuns(b, a)).toEqual({ kind: 'disagree' });
      // Complete against partial: disagree.
      expect(agreeRuns(a, { ...a, kind: 'partial' })).toEqual({ kind: 'disagree' });
    }
    expect(sameItems([], [])).toBe(true);
    expect(sameCounts([{ collection: cs(COL), before: 1n, after: 1n }], [{ collection: cs(COL).toLowerCase(), before: 1n, after: 1n }])).toBe(true);
  });

  it('every item read that changed is a row and nothing else is; "nothing found" never beside an item row; no row without a successful run', () => {
    const r = prng(77);
    for (let i = 0; i < 500; i++) {
      const run = okRun(r);
      const v = viewOf(run);
      const expected = run.items
        .map((it) => [it, it.kind === 'erc1155' ? it.after - it.before : it.mineBefore === it.mineAfter ? 0n : it.mineAfter ? 1n : -1n] as const)
        .filter(([, n]) => n !== 0n)
        .map(([it, n]) => `${n < 0n ? 'out' : 'in'}:${it.collection}#${it.id}:${n < 0n ? -n : n}`)
        .sort();
      const shown = v.rows.map((m) => (m.token.kind === 'collectible' ? `${m.direction}:${m.token.id}#${m.token.item}:${m.units}` : 'other')).sort();
      expect(shown).toEqual(expected);
      for (const m of v.rows) if (m.token.kind === 'collectible') expect(m.token.item).toMatch(/^\d+$/u);
      if (v.rows.length > 0) expect(v.lines.map((l) => l.code)).not.toContain('nothing_found');
      const allowed = run.permissions.filter((p) => p.kind === 'item_approval' && p.after !== null && p.after !== p.before).length;
      expect(v.permissions).toHaveLength(allowed);
      // The same items in a run that didn't succeed: no rows at all.
      for (const other of [{ kind: 'disagree' } as const, { kind: 'too_many', baseBlock: 1n } as const, { kind: 'unavailable', why: 'malformed' } as const, 'loading' as const]) {
        const o = viewOf(other);
        expect(o.rows).toEqual([]);
        expect(o.permissions).toEqual([]);
      }
    }
  });

  it('a partial run\'s item rows are partial too, and keep the amber line', () => {
    const r = prng(78);
    const run = { ...okRun(r), kind: 'partial' as const, items: [{ kind: 'erc721' as const, collection: cs(COL), id: 1n, before: cs(USER), after: cs(OTHER), mineBefore: true, mineAfter: false }] };
    const v = viewOf(run);
    expect(v.complete).toBe(false);
    expect(v.rows.every((m) => m.complete === false)).toBe(true);
    expect(v.lines.map((l) => l.code)).toContain('not_measured');
  });

  it('the scripted node\'s round 1 reads no item (the items are only nominated there)', async () => {
    const eps = pair(okWith([nftTransferLog(COL, USER, OTHER, 42n)], [owner(42n, USER, OTHER)]));
    await run(eps);
    expect(eps[0].bodies[1]).not.toContain('6352211e');
    expect(header(1n).number).toBe(1n);
    expect(word(USER)).toHaveLength(66);
  });
});
