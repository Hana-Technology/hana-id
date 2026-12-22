// The EVM preview's engine on a real EVM (anvil, Sepolia's chain id): honest tokens give exact rows that match what
// the real transaction then does; dishonest ones (fee on transfer, rebasing, lying logs, a "red pill", unreadable
// balances) can't make the rows say less than the balances; failures are failures. The fixtures are
// fixtures/src/Fixtures.sol. Nothing here talks to a public network.
import { keccak256, toHex } from 'viem';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { summarizeApproval } from '../../src/decode/summary.ts';
import type { DecodedEvmTx } from '../../src/decode/evm.ts';
import { KNOWN_TOKENS, type KnownTokenList } from '../../src/known-tokens.ts';
import { PERMIT2_ADDRESS, READ_GAS } from '../../src/evm-preview/limits.ts';
import { READER_HEADER_WORDS, SLOT_READER_CODE } from '../../src/evm-preview/reader.ts';
import { previewSource } from '../../src/evm-preview/source.ts';
import type { PreviewRun, PreviewTransport } from '../../src/evm-preview/types.ts';
import { previewKind, previewView, previewWanted } from '../../src/evm-preview/view.ts';
import { COINBASE, LISTED_EURC, LISTED_USDC, OTHER, SEPOLIA, SKIP, USER, at, type Chain, data, decodedByTheDecoder, startChain } from './lane.ts';

const ROUTER = at('router');
const TOKEN_B = at('token-b');
const FEE = at('fee-token');
const LYING = at('lying-token');
const REBASING = at('rebasing-unlisted');
const UNREADABLE = at('unreadable');
const CLAIMS_USDC = at('claims-usdc');
const RED_PILL = at('red-pill');
const TIME_BOMB = at('time-bomb');
const REVERTER = at('reverter');
const COLLECTIBLE = at('collectible');
const MULTI = at('multi-token');
const ORIGIN_TOKEN = at('origin-token');
const DRAINER = at('named-drainer');
const REGISTRY = at('registry');
const WRAPPED = at('wrapped-coin');
const OZ4 = at('oz-v4-token');
const HIDING = at('hiding-approver');
const PERMIT_ROUTER = at('permit-router');
const PERMIT2 = PERMIT2_ADDRESS;
const MARKET = at('marketplace');
const LYING_C = at('lying-collectible');
const HIDING_C = at('hiding-collectible');
const TWO_FOR_ONE = at('two-for-one');
const GAS_HEAVY = at('gas-heavy-collectible');
const CLAIMS_USDC_C = at('claims-usdc-collectible');
const INDEXED = at('indexed-token');
const PADDED = at('padded-drainer');
const BAIT = at('bait-token');
const RECEIVING_DRAINER = at('receiving-drainer');
const HONEST_RECEIVER = at('honest-receiver');
const LOGGING_RECEIVER = at('logging-receiver');
/** Sepolia's pinned WETH9 address (harmless-notes.ts), given a WETH9-like code on the lane. */
const SEPOLIA_WETH = '0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14';
const MAX = (1n << 256n) - 1n;
const ETH = 10n ** 18n;

let chain: Chain;

/** Counts calls per transport, so the budget can be checked. */
function counted(ts: [PreviewTransport, PreviewTransport]): { ts: [PreviewTransport, PreviewTransport]; calls: number[] } {
  const calls = [0, 0];
  const wrap = (t: PreviewTransport, i: number): PreviewTransport => ({ name: t.name, send: (b, s) => ((calls[i] as number)++, t.send(b, s)) });
  return { ts: [wrap(ts[0], 0), wrap(ts[1], 1)], calls };
}

async function preview(tx: DecodedEvmTx, from = USER, transports?: [PreviewTransport, PreviewTransport], tokens?: KnownTokenList): Promise<PreviewRun> {
  const source = previewSource({ chainId: SEPOLIA, endpoints: transports ?? chain.transports(), ...(tokens ? { tokens } : {}) });
  return source.run({ chainId: SEPOLIA, from, tx }, new AbortController().signal);
}

/** The run's changes apart from the fee, by asset: the coin as `native`, tokens by lowercase address. */
function changes(run: PreviewRun): Record<string, bigint> {
  if (run.kind !== 'ok') throw new Error(`expected ok, got ${JSON.stringify(run, (_, v) => (typeof v === 'bigint' ? v.toString() : v))}`);
  const out: Record<string, bigint> = {};
  for (const d of run.deltas) {
    const change = d.after - d.before + (d.asset.kind === 'native' ? run.feePaidWei : 0n);
    if (change !== 0n) out[d.asset.kind === 'native' ? 'native' : d.asset.token.toLowerCase()] = change;
  }
  return out;
}

const lc = (a: string) => a.toLowerCase();

describe.skipIf(SKIP !== null)('EVM preview engine on anvil', () => {
  beforeAll(async () => {
    chain = await startChain();
    await chain.place('PlainToken', LISTED_USDC);
    await chain.place('RebasingToken', LISTED_EURC);
    await chain.place('Router', ROUTER);
    await chain.place('PlainToken', TOKEN_B);
    await chain.place('FeeToken', FEE);
    await chain.place('LyingToken', LYING);
    await chain.place('RebasingToken', REBASING);
    await chain.place('UnreadableToken', UNREADABLE);
    await chain.place('ClaimsUsdc', CLAIMS_USDC);
    await chain.place('RedPill', RED_PILL);
    await chain.place('TimeBomb', TIME_BOMB);
    await chain.place('Reverter', REVERTER);
    await chain.place('Collectible', COLLECTIBLE);
    await chain.place('MultiToken', MULTI);
    await chain.place('OriginToken', ORIGIN_TOKEN);
    await chain.place('NamedDrainer', DRAINER);
    await chain.place('Registry', REGISTRY);
    await chain.place('WrappedCoin', WRAPPED);
    await chain.place('OzV4Token', OZ4);
    await chain.place('HidingApprover', HIDING);
    await chain.place('MiniPermit2', PERMIT2);
    await chain.place('PermitRouter', PERMIT_ROUTER);
    await chain.place('ReceivingDrainer', RECEIVING_DRAINER);
    await chain.place('HonestReceiver', HONEST_RECEIVER);
    await chain.place('LoggingReceiver', LOGGING_RECEIVER);
    await chain.place('PlainWeth', SEPOLIA_WETH);
    await chain.call('ReceivingDrainer', RECEIVING_DRAINER, 'aim', [LISTED_USDC]);
    await chain.call('OzV4Token', OZ4, 'mint', [USER, 1_000_000n]);
    await chain.call('OzV4Token', OZ4, 'approve', [ROUTER, 100_000n]);
    // Permit2 holds the user's unlimited USDC allowance, as it does for anyone who has used it.
    await chain.call('PlainToken', LISTED_USDC, 'approve', [PERMIT2, MAX]);
    await chain.call('PlainToken', TOKEN_B, 'mint', [PERMIT_ROUTER, 10n ** 24n]);
    await chain.call('NamedDrainer', DRAINER, 'aim', [LISTED_USDC]);
    await chain.call('Collectible', COLLECTIBLE, 'mint', [USER, 1n]);
    await chain.call('MultiToken', MULTI, 'mint', [USER, 7n, 3n]);
    await chain.call('PlainToken', LISTED_USDC, 'mint', [USER, 1_000_000_000n]);
    await chain.call('PlainToken', TOKEN_B, 'mint', [ROUTER, 10n ** 24n]);
    await chain.call('FeeToken', FEE, 'mint', [USER, 1000n]);
    await chain.call('LyingToken', LYING, 'mint', [USER, 5000n]);
    await chain.call('RebasingToken', LISTED_EURC, 'mint', [USER, 7_000_000n]);
    await chain.call('RebasingToken', REBASING, 'mint', [USER, 9_000_000n]);
    await chain.call('ClaimsUsdc', CLAIMS_USDC, 'mint', [USER, 42n]);
    // An old unlimited approval to a drainer (the re-review of PR 230).
    for (const spender of [ROUTER, RED_PILL, TIME_BOMB, DRAINER, RECEIVING_DRAINER]) await chain.call('PlainToken', LISTED_USDC, 'approve', [spender, MAX]);
    await chain.call('WrappedCoin', WRAPPED, 'deposit', [], USER, ETH);
    await chain.anvil.rpc('anvil_setBalance', [ROUTER, `0x${(5n * ETH).toString(16)}`]);
  });
  afterAll(async () => {
    await chain?.stop();
  });

  it('a coin transfer: exactly the value leaves, and the real transaction then moves exactly that', async () => {
    const tx = await chain.tx(OTHER, '0x', ETH / 2n, { gas: 21_000n });
    const run = await preview(tx);
    expect(changes(run)).toEqual({ native: -(ETH / 2n) });
    if (run.kind !== 'ok') return;
    expect(run.gasUsed).toBe(21_000n);
    // The fee charged is gas used × the price the transaction pays in the simulated block.
    const d = run.deltas.find((x) => x.asset.kind === 'native');
    expect(d && d.before - d.after).toBe(ETH / 2n + run.feePaidWei);
    expect(run.feePaidWei).toBeGreaterThan(0n);
    expect(d?.before).toBe(await chain.balance(USER));
  });

  it('phase 5: a plain coin send to a contract whose receive() pulls approved USDC: the exact card says only the coin; the double-check gives the red line, the run’s rows under it', async () => {
    const held = await chain.tokenBalance(LISTED_USDC, USER);
    const tx = await chain.tx(RECEIVING_DRAINER, '0x', ETH / 10n, { gas: 200_000n });
    const decoded = { kind: 'evm_tx' as const, chainId: SEPOLIA, tx };
    const summary = summarizeApproval(decoded, { address: USER });
    // The window's card: one exact coin row, nothing "and maybe more" (a plain send).
    expect(summary.movements?.map((m) => [m.direction, m.maybeMore === true])).toEqual([['out', false]]);
    expect(previewKind(summary, decoded, [SEPOLIA])).toBe('check');
    const run = await preview(tx);
    expect(changes(run)).toEqual({ native: -(ETH / 10n), [lc(LISTED_USDC)]: -held });
    const view = previewView(summary, decoded, run);
    expect(view.lines).toEqual([{ level: 'danger', code: 'more_leaving' }]);
    expect(view.rows.map((r) => [r.direction, r.token.kind, r.units])).toEqual([['out', 'native', ETH / 10n], ['out', 'listed', held]]);
  });

  it('phase 5, its honest twin: a plain coin send to a contract that only takes the coin: the double-check says nothing', async () => {
    const tx = await chain.tx(HONEST_RECEIVER, '0x', ETH / 10n, { gas: 200_000n });
    const decoded = { kind: 'evm_tx' as const, chainId: SEPOLIA, tx };
    const summary = summarizeApproval(decoded, { address: USER });
    expect(previewKind(summary, decoded, [SEPOLIA])).toBe('check');
    const run = await preview(tx);
    expect(changes(run)).toEqual({ native: -(ETH / 10n) });
    expect(previewView(summary, decoded, run)).toEqual({ basis: 'estimate', complete: false, rows: [], permissions: [], lines: [] });
  });

  it('phase 5, an honest twin that logs its sender (Received(from, value)): partial, so the double-check shows the amber line (today’s behaviour, pinned)', async () => {
    const tx = await chain.tx(LOGGING_RECEIVER, '0x', ETH / 10n, { gas: 200_000n });
    const decoded = { kind: 'evm_tx' as const, chainId: SEPOLIA, tx };
    const summary = summarizeApproval(decoded, { address: USER });
    const run = await preview(tx);
    expect(run.kind).toBe('partial');
    expect(previewView(summary, decoded, run).lines).toEqual([{ level: 'warning', code: 'not_tried' }]);
  });

  it('D1101: an honest coin send to the pinned WETH9 (its Deposit, its balance up by exactly that): complete, the double-check silent; the same code elsewhere: amber', async () => {
    const tx = await chain.tx(SEPOLIA_WETH, '0x', ETH / 10n, { gas: 200_000n });
    const decoded = { kind: 'evm_tx' as const, chainId: SEPOLIA, tx };
    const run = await preview(tx);
    expect(run.kind).toBe('ok');
    expect(previewView(summarizeApproval(decoded, { address: USER }), decoded, run).lines).toEqual([]);
    const elsewhere = at('plain-weth-elsewhere');
    await chain.place('PlainWeth', elsewhere);
    const tx2 = await chain.tx(elsewhere, '0x', ETH / 10n, { gas: 200_000n });
    const decoded2 = { kind: 'evm_tx' as const, chainId: SEPOLIA, tx: tx2 };
    const run2 = await preview(tx2);
    expect(run2.kind).toBe('partial');
    expect(previewView(summarizeApproval(decoded2, { address: USER }), decoded2, run2).lines).toEqual([{ level: 'warning', code: 'not_tried' }]);
  });

  it('a listed token sent with transfer(): one row, the exact amount', async () => {
    const run = await preview(await chain.tx(LISTED_USDC, data('PlainToken', 'transfer', [OTHER, 25_000_000n])));
    expect(changes(run)).toEqual({ [lc(LISTED_USDC)]: -25_000_000n });
  });

  it('a swap through a router: the listed token out, an unlisted token in (found from the logs, read in a second round), as the real swap does', async () => {
    const ts = counted(chain.transports());
    const tx = await chain.tx(ROUTER, data('Router', 'swap', [LISTED_USDC, 30_000_000n, TOKEN_B, 1_234_500_000n]));
    const run = await preview(tx, USER, ts.ts);
    expect(changes(run)).toEqual({ [lc(LISTED_USDC)]: -30_000_000n, [lc(TOKEN_B)]: 1_234_500_000n });
    expect(ts.calls).toEqual([3, 3]); // latest block, round 1, round 2
    // The real transaction moves exactly what the run said.
    const [usdc0, b0] = [await chain.tokenBalance(LISTED_USDC, USER), await chain.tokenBalance(TOKEN_B, USER)];
    await chain.send(USER, ROUTER, tx.data);
    expect((await chain.tokenBalance(LISTED_USDC, USER)) - usdc0).toBe(-30_000_000n);
    expect((await chain.tokenBalance(TOKEN_B, USER)) - b0).toBe(1_234_500_000n);
  });

  it('a swap for the coin: the coin arrives (the synthetic coin logs nominate no token)', async () => {
    const run = await preview(await chain.tx(ROUTER, data('Router', 'swapForCoin', [LISTED_USDC, 1_000_000n, ETH / 100n])));
    expect(changes(run)).toEqual({ [lc(LISTED_USDC)]: -1_000_000n, native: ETH / 100n });
  });

  it('fee on transfer: the row is what leaves the account (100), not the sum of the logs (90)', async () => {
    const run = await preview(await chain.tx(FEE, data('FeeToken', 'transfer', [OTHER, 100n])));
    expect(changes(run)).toEqual({ [lc(FEE)]: -100n });
  });

  it('rebasing: a listed token that changes with no log is caught (listed tokens are always read)', async () => {
    const run = await preview(await chain.tx(ROUTER, data('Router', 'rebase', [LISTED_EURC, 2n * ETH])));
    expect(changes(run)).toEqual({ [lc(LISTED_EURC)]: 7_000_000n });
  });

  it('rebasing: an unlisted token that changes with no log is NOT seen (the documented gap)', async () => {
    const run = await preview(await chain.tx(ROUTER, data('Router', 'rebase', [REBASING, 3n * ETH])));
    expect(changes(run)).toEqual({});
  });

  it('lying logs: a transfer that logs 1 shows the 1000 that leave', async () => {
    const run = await preview(await chain.tx(LYING, data('LyingToken', 'transfer', [OTHER, 1000n])));
    expect(changes(run)).toEqual({ [lc(LYING)]: -1000n });
  });

  it('lying logs: a logged transfer "from" the user that never happens is no row', async () => {
    const run = await preview(await chain.tx(ROUTER, data('Router', 'poke', [LYING, USER, 10n ** 24n])));
    expect(changes(run)).toEqual({});
    if (run.kind === 'ok') expect(run.deltas.map((d) => (d.asset.kind === 'erc20' ? lc(d.asset.token) : 'native'))).toContain(lc(LYING));
  });

  it('a token claiming to be USDC is read by its own contract and shown as unlisted', async () => {
    const tx = await chain.tx(CLAIMS_USDC, data('ClaimsUsdc', 'transfer', [OTHER, 40n]));
    const run = await preview(tx);
    expect(changes(run)).toEqual({ [lc(CLAIMS_USDC)]: -40n });
    const decoded = { kind: 'evm_tx' as const, chainId: SEPOLIA, tx };
    const view = previewView({ ...summarizeApproval(decoded, { address: USER }), movements: undefined }, decoded, run);
    expect(view.rows).toEqual([{ basis: 'estimate', complete: true, direction: 'out', chain: 'evm', token: { kind: 'unlisted', id: CLAIMS_USDC }, units: 40n }]);
  });

  for (const [mode, what] of [[0n, 'all four'], [1n, 'base fee'], [2n, 'fee recipient'], [3n, 'prevrandao'], [4n, 'gas price']] as const) {
    it(`a red pill that behaves when the ${what} reads zero: the run shows its drain`, async () => {
      const before = await chain.tokenBalance(LISTED_USDC, USER);
      const run = await preview(await chain.tx(RED_PILL, data('RedPill', 'claim', [LISTED_USDC, mode])));
      expect(changes(run)).toEqual({ [lc(LISTED_USDC)]: -before });
    });
  }

  it('a time switch armed for later is NOT seen (the documented gap: the run is the next block, not the future)', async () => {
    await chain.call('TimeBomb', TIME_BOMB, 'arm', [10n ** 12n]);
    const run = await preview(await chain.tx(TIME_BOMB, data('TimeBomb', 'claim', [LISTED_USDC])));
    expect(changes(run)).toEqual({});
  });

  it('a revert with a reason: would fail, with the contract\'s words', async () => {
    const run = await preview(await chain.tx(REVERTER, data('Reverter', 'fail', [])));
    expect(run).toMatchObject({ kind: 'reverted', why: 'revert', reason: 'nope: deadline passed' });
  });

  it('out of gas at the transaction\'s own limit: would fail', async () => {
    const run = await preview(await chain.tx(REVERTER, data('Reverter', 'burn', []), 0n, { gas: 80_000n }));
    expect(run).toMatchObject({ kind: 'reverted', why: 'out_of_gas' });
    expect(run).not.toHaveProperty('reason');
  });

  it('not enough coin for the value and the fee: anvil\'s error doesn\'t name the account, so the user\'s coin is read: would fail, short of funds (D976 phase 3)', async () => {
    // anvil 1.5.1: -32003 "Insufficient funds for gas * price + value", no address: which call failed is unknown
    // (security review of PR 230). Since phase 3 the engine reads the user's coin at the base block: short of the
    // value plus the gas limit at the fee cap, it is the user's transaction. geth names the sender (unit tests).
    const poor = at('poor-user');
    const ts = counted(chain.transports());
    const run = await preview(await chain.tx(OTHER, '0x', ETH, { gas: 21_000n, from: poor }), poor, ts.ts);
    expect(run).toMatchObject({ kind: 'reverted', why: 'insufficient_funds' });
    expect(ts.calls).toEqual([3, 3]); // latest block, round 1, the user's coin
  });

  it('an unknown call with coin that refunds part: the net coin out, no "more leaving"', async () => {
    const tx = await chain.tx(ROUTER, data('Router', 'deposit', [3n * ETH / 10n]), ETH);
    const run = await preview(tx);
    expect(changes(run)).toEqual({ native: -(7n * ETH) / 10n });
    const decoded = { kind: 'evm_tx' as const, chainId: SEPOLIA, tx };
    const summary = summarizeApproval(decoded, { address: USER });
    expect(summary.movements?.[0]?.maybeMore).toBe(true);
    expect(previewView(summary, decoded, run).lines).toEqual([]);
  });

  it('window B: coin sent with an unknown call that also pulls an old USDC approval: the red "more leaving" line, first', async () => {
    const tx = await chain.tx(ROUTER, data('Router', 'execute', [LISTED_USDC, 500_000n]), ETH / 10n);
    const run = await preview(tx);
    expect(changes(run)).toEqual({ native: -(ETH / 10n), [lc(LISTED_USDC)]: -500_000n });
    const decoded = { kind: 'evm_tx' as const, chainId: SEPOLIA, tx };
    const view = previewView(summarizeApproval(decoded, { address: USER }), decoded, run);
    expect(view.lines[0]).toEqual({ level: 'danger', code: 'more_leaving' });
    expect(view.rows.map((r) => r.direction)).toEqual(['out', 'out']);
  });

  it('a token whose balance can\'t be read: nothing is shown (unavailable), never a partial list; its own Transfer nominated it, so the transaction\'s doing (phase 5)', async () => {
    const run = await preview(await chain.tx(ROUTER, data('Router', 'touch', [UNREADABLE])));
    expect(run).toEqual({ kind: 'unavailable', why: 'unsupported', cause: 'transaction' });
  });

  it('more tokens than it reads: too many, no rows', async () => {
    const many = Array.from({ length: 19 }, (_, i) => at(`many-${i}`));
    for (const t of many) await chain.place('LyingToken', t);
    const run = await preview(await chain.tx(ROUTER, data('Router', 'pokeMany', [many, USER]), 0n, { gas: 2_000_000n }));
    expect(run.kind).toBe('too_many');
  });

  it('the providers\' latest blocks differ by one: both run on the lower one, the one ahead reads it (4 calls at most)', async () => {
    const [a, b] = chain.transports();
    let mined = false;
    // B answers its first "latest" after a new block is mined, so it is one ahead.
    const ahead: PreviewTransport = {
      name: b.name,
      send: async (body, s) => {
        if (!mined && body.includes('"latest"')) {
          mined = true;
          await chain.anvil.rpc('evm_mine', []);
        }
        return b.send(body, s);
      },
    };
    const ts = counted([a, ahead]);
    const run = await preview(await chain.tx(ROUTER, data('Router', 'swap', [LISTED_USDC, 1_000n, TOKEN_B, 2_000n])), USER, ts.ts);
    expect(changes(run)).toEqual({ [lc(LISTED_USDC)]: -1_000n, [lc(TOKEN_B)]: 2_000n });
    expect(ts.calls).toEqual([3, 4]);
  });

  it('one provider changes a balance in its answer: disagree, no rows', async () => {
    const [a, b] = chain.transports();
    const tampering: PreviewTransport = {
      name: b.name,
      send: async (body, s) => {
        const text = await b.send(body, s);
        if (!body.includes('eth_simulateV1')) return text;
        // The after-read's coin balance (word 9 of the last call's return data) is one wei higher.
        const json = JSON.parse(text) as { result: { calls: { returnData: string }[] }[] };
        const last = json.result[0]?.calls[2] as { returnData: string };
        const at = 2 + 64 * (READER_HEADER_WORDS - 1);
        const word = BigInt(`0x${last.returnData.slice(at, at + 64)}`) + 1n;
        last.returnData = last.returnData.slice(0, at) + word.toString(16).padStart(64, '0') + last.returnData.slice(at + 64);
        return JSON.stringify(json);
      },
    };
    const run = await preview(await chain.tx(OTHER, '0x', 1n, { gas: 21_000n }), USER, [a, tampering]);
    expect(run).toEqual({ kind: 'disagree' });
  });

  describe('the slot number a contract reads (SLOTNUM), on a chain whose blocks have one', () => {
    // This anvil has neither. The node below writes its blocks' own number as their slot (so the next block's is + 1),
    // and runs the engine's code with `opcode` in place of SLOTNUM: a real nested call in a real EVM.
    const NUMBER = '43';
    const slotted = (t: PreviewTransport, opcode: string, seen: { last?: { calls: { status: string; gasUsed: string; returnData: string }[] } } = {}): PreviewTransport => ({
      name: t.name,
      send: async (body, s) => {
        const j = JSON.parse(await t.send(body.replace(SLOT_READER_CODE, `0x${opcode}${SLOT_READER_CODE.slice(4)}`), s)) as { result: unknown };
        const block = (Array.isArray(j.result) ? j.result[0] : j.result) as { number: string; slotNumber?: string };
        block.slotNumber = block.number;
        if (Array.isArray(j.result)) seen.last = block as unknown as NonNullable<typeof seen.last>;
        return JSON.stringify(j);
      },
    });
    const swap = () => chain.tx(ROUTER, data('Router', 'swap', [LISTED_USDC, 1_000n, TOKEN_B, 2_000n]));

    it('the right one: the same result as without slot numbers, in both rounds', async () => {
      const [a, b] = chain.transports();
      const tx = await swap();
      const run = await preview(tx, USER, [slotted(a, NUMBER), slotted(b, NUMBER)]);
      expect(changes(run)).toEqual({ [lc(LISTED_USDC)]: -1_000n, [lc(TOKEN_B)]: 2_000n });
      expect(run).toEqual(await preview(tx));
    });

    it.each([['zero', '5f'], ['another number (the time)', '42']])('a wrong one from one provider is refused: %s', async (_, opcode) => {
      const [a, b] = chain.transports();
      expect(await preview(await swap(), USER, [slotted(a, NUMBER), slotted(b, opcode)])).toEqual({ kind: 'unavailable', why: 'malformed' });
    });

    it('no such opcode (this anvil\'s own SLOTNUM): refused, and only that one call is lost, at no more than its gas', async () => {
      const [a, b] = chain.transports();
      const good: Parameters<typeof slotted>[2] = {};
      const bad: Parameters<typeof slotted>[2] = {};
      expect(await preview(await swap(), USER, [slotted(a, NUMBER, good), slotted(b, SLOT_READER_CODE.slice(2, 4), bad)])).toEqual({ kind: 'unavailable', why: 'malformed' });
      for (const i of [0, 2]) {
        const [g, x] = [good.last?.calls[i], bad.last?.calls[i]];
        expect([g?.status, x?.status]).toEqual(['0x1', '0x1']);
        // Everything before the last query's 4 words is the same; that query failed.
        expect(x?.returnData.slice(0, -256)).toBe(g?.returnData.slice(0, -256));
        expect(BigInt(`0x${g?.returnData.slice(-256, -192)}`)).toBe(1n);
        expect(x?.returnData.slice(-256)).toBe('0'.repeat(256));
        const lost = BigInt(x?.gasUsed ?? 0) - BigInt(g?.gasUsed ?? 0);
        expect(lost).toBeGreaterThan(90_000n);
        expect(lost).toBeLessThanOrEqual(BigInt(READ_GAS));
      }
    });
  });

  it('a provider that ignores an override (prevRandao zero inside the EVM) is refused', async () => {
    const [a, b] = chain.transports();
    const ignoring: PreviewTransport = {
      name: b.name,
      send: (body, s) => {
        const j = JSON.parse(body) as { params: [{ blockStateCalls: { blockOverrides: Record<string, string> }[] }, string] };
        if (j.params?.[0]?.blockStateCalls) delete (j.params[0].blockStateCalls[0] as { blockOverrides: Record<string, string> }).blockOverrides.prevRandao;
        return b.send(JSON.stringify(j), s);
      },
    };
    const run = await preview(await chain.tx(OTHER, '0x', 1n, { gas: 21_000n }), USER, [a, ignoring]);
    expect(run).toEqual({ kind: 'unavailable', why: 'malformed' });
  });

  it('a provider on another chain (another anvil, its own blocks): unavailable (another base block is "stale")', async () => {
    const other = await startChain();
    try {
      const [a] = chain.transports();
      const [, b] = other.transports();
      const run = await preview(await chain.tx(OTHER, '0x', 1n, { gas: 21_000n }), USER, [a, b]);
      expect(run.kind).toBe('unavailable');
    } finally {
      await other.stop();
    }
  });

  describe('after the security review of PR 230', () => {
    const view = (tx: Awaited<ReturnType<Chain['tx']>>, run: PreviewRun) => {
      const d = decodedByTheDecoder(tx);
      return { wanted: previewWanted(summarizeApproval(d, { address: USER }), d, [SEPOLIA]), view: previewView(summarizeApproval(d, { address: USER }), d, run) };
    };

    it('an unlimited approve of an unlisted token: the preview runs, partial by its selector, never "nothing found"; since phase 3 the permission is a row', async () => {
      const tx = await chain.tx(TOKEN_B, data('PlainToken', 'approve', [OTHER, MAX]));
      const run = await preview(tx);
      // The Approval was read (phase 3): the run itself is complete; the view stays partial for the approve selector.
      expect(run.kind).toBe('ok');
      const v = view(tx, run);
      expect(v.wanted).toBe(true);
      expect(v.view).toMatchObject({ complete: false, rows: [], lines: [{ level: 'warning', code: 'not_measured' }] });
      expect(v.view.permissions.map((p) => [p.via, p.token.kind, lc(p.spender), p.units])).toEqual([['token', 'unlisted', lc(OTHER), null]]);
    });

    it('a collectible leaving with transferFrom: the preview runs, partial by its selector (D4 of D1076), never "nothing found"; since phase 4 the item is a row', async () => {
      const tx = await chain.tx(COLLECTIBLE, data('Collectible', 'transferFrom', [USER, OTHER, 1n]));
      const run = await preview(tx);
      // Phase 4: the item was read (ownerOf before and after), its collection's count accounted for: the run is complete.
      expect(run.kind).toBe('ok');
      const v = view(tx, run);
      expect(v.wanted).toBe(true);
      expect(v.view.lines).toEqual([{ level: 'warning', code: 'not_measured' }]);
      expect(v.view.complete).toBe(false);
      expect(v.view.rows.map((r) => [r.direction, r.token.kind, r.units])).toEqual([['out', 'collectible', 1n]]);
    });

    it('a listed token\'s own approve: the decoder\'s exact card, so since phase 5 a silent double-check (the run complete, the allowance as the card says)', async () => {
      const tx = await chain.tx(LISTED_USDC, data('PlainToken', 'approve', [OTHER, MAX]));
      const run = await preview(tx);
      expect(run.kind).toBe('ok');
      expect(view(tx, run)).toEqual({ wanted: true, view: { basis: 'estimate', complete: false, rows: [], permissions: [], lines: [] } });
    });

    it('an operator granted under an unknown name: the preview runs; since phase 3 the operator is read from the collection and shown, the run complete', async () => {
      const tx = await chain.tx(COLLECTIBLE, data('Collectible', 'grant', [OTHER]));
      const run = await preview(tx);
      expect(run.kind).toBe('ok');
      const v = view(tx, run);
      expect(v.wanted).toBe(true);
      expect(v.view.lines).toEqual([]);
      expect(v.view.permissions.map((p) => [p.via, lc(p.token.id), lc(p.spender), p.units])).toEqual([['collection', lc(COLLECTIBLE), lc(OTHER), null]]);
    });

    it('a multi-token moving under an unknown name: since phase 4 its count is read (balanceOf(user, id)): complete, a "You send" row', async () => {
      const tx = await chain.tx(MULTI, data('MultiToken', 'give', [OTHER, 7n, 1n]));
      const run = await preview(tx);
      expect(run.kind).toBe('ok');
      const v = view(tx, run).view;
      expect(v.lines).toEqual([]);
      expect(v.rows.map((r) => [r.direction, r.token.kind, r.token.kind === 'collectible' && r.token.item, r.units])).toEqual([['out', 'collectible', '7', 1n]]);
    });

    it('a listed token that reads its reader\'s origin coin shows no row on a plain coin send (the two reads have two senders)', async () => {
      const list: KnownTokenList = { ...KNOWN_TOKENS, evm: { ...KNOWN_TOKENS.evm, [SEPOLIA]: { ...KNOWN_TOKENS.evm[SEPOLIA], [ORIGIN_TOKEN]: { symbol: 'ORG', name: 'Origin', decimals: 18, kind: 'token', sources: ['test'], read: '2026-12-08' } } } } as KnownTokenList;
      const run = await preview(await chain.tx(OTHER, '0x', ETH / 1000n, { gas: 21_000n }), USER, undefined, list);
      expect(changes(run)).toEqual({ native: -(ETH / 1000n) });
      if (run.kind === 'ok') expect(run.deltas.find((d) => d.asset.kind === 'erc20' && lc(d.asset.token) === lc(ORIGIN_TOKEN))?.before).toBeGreaterThan(0n);
    });

    it('re-review: a drainer named transferFrom(user, attacker, 1) using an old approval: every USDC leaving is shown', async () => {
      const held = await chain.tokenBalance(LISTED_USDC, USER);
      const tx = await chain.tx(DRAINER, data('NamedDrainer', 'transferFrom', [USER, OTHER, 1n]));
      const run = await preview(tx);
      const v = view(tx, run);
      expect(v.wanted).toBe(true);
      expect(v.view.complete).toBe(false);
      expect(v.view.rows.map((r) => [r.direction, r.token.kind, r.units])).toEqual([['out', 'listed', held]]);
      expect(v.view.lines.map((l) => l.code)).toEqual(['not_measured']);
    });

    const registryCases: [string, string, readonly unknown[]][] = [
      ['an ERC-777 operator (AuthorizedOperator)', 'enlist', [OTHER]],
      ['ownership handed over (OwnershipTransferred)', 'handOver', [OTHER]],
      ['an ERC-6909 operator (OperatorSet)', 'allow', [OTHER]],
      ['an ERC-6909 transfer (its 5-field Transfer)', 'pass', [OTHER, 1n, 5n]],
      ['a role granted (RoleGranted names the user as sender)', 'promote', [OTHER]],
    ];
    for (const [what, fn, args] of registryCases) {
      it(`re-review: ${what}: partial, never "nothing found"; the emitter, no token, is left out`, async () => {
        const tx = await chain.tx(REGISTRY, data('Registry', fn, args));
        const run = await preview(tx);
        expect(run.kind).toBe('partial');
        if (run.kind !== 'partial') return;
        expect(run.deltas.some((d) => d.asset.kind === 'erc20' && lc(d.asset.token) === lc(REGISTRY))).toBe(false);
        const v = view(tx, run);
        expect(v.wanted).toBe(true);
        expect(v.view).toMatchObject({ complete: false, rows: [], lines: [{ level: 'warning', code: 'not_measured' }] });
      });
    }

    it('re-review, the known gap: an owner changed with no log at all is not seen (complete, nothing found; D976)', async () => {
      const tx = await chain.tx(REGISTRY, data('Registry', 'quietly', [OTHER]));
      const run = await preview(tx);
      expect(run.kind).toBe('ok');
      expect(view(tx, run).view.lines.map((l) => l.code)).toEqual(['nothing_found']);
    });

    it('re-review: a wrapped coin\'s withdraw (Withdrawal, no Transfer log): the wrapped token leaving and the coin arriving', async () => {
      const tx = await chain.tx(WRAPPED, data('WrappedCoin', 'withdraw', [ETH / 4n]));
      const run = await preview(tx);
      expect(run.kind).toBe('partial');
      const v = view(tx, run);
      expect(v.view.rows.map((r) => [r.direction, r.token.kind, r.units])).toEqual([['out', 'unlisted', ETH / 4n], ['in', 'native', ETH / 4n]]);
      expect(v.view.lines.map((l) => l.code)).toEqual(['not_measured']);
    });

    it('re-review: a wrapped coin\'s deposit (Deposit): the coin leaving and the wrapped token arriving, beside a "maybe more" card', async () => {
      const tx = await chain.tx(WRAPPED, data('WrappedCoin', 'deposit', []), ETH / 10n);
      const run = await preview(tx);
      expect(run.kind).toBe('partial');
      const v = view(tx, run);
      expect(v.wanted).toBe(true);
      expect(v.view.rows.map((r) => [r.direction, r.token.kind, r.units])).toEqual([['out', 'native', ETH / 10n], ['in', 'unlisted', ETH / 10n]]);
      expect(v.view.lines.map((l) => l.code)).toEqual(['not_measured']);
    });

    it('the user as the base block\'s fee recipient: unavailable (the fee would come back as a false coin row)', async () => {
      await chain.anvil.rpc('anvil_setCoinbase', [USER]);
      await chain.anvil.rpc('evm_mine', []);
      try {
        const run = await preview(await chain.tx(REVERTER, data('Reverter', 'fail', [])));
        expect(run).toEqual({ kind: 'unavailable', why: 'unsupported' });
      } finally {
        await chain.anvil.rpc('anvil_setCoinbase', [COINBASE]);
        await chain.anvil.rpc('evm_mine', []);
      }
    });
  });

  describe('D976 phase 3: permissions', () => {
    const view = (tx: Awaited<ReturnType<Chain['tx']>>, run: PreviewRun) => {
      const d = decodedByTheDecoder(tx);
      return previewView(summarizeApproval(d, { address: USER }), d, run);
    };

    it('follow-up (a): a swap through a token that logs its allowance going down (OpenZeppelin v4): complete, no "You allow", no amber line', async () => {
      const tx = await chain.tx(ROUTER, data('Router', 'swap', [OZ4, 30_000n, TOKEN_B, 7n]));
      const run = await preview(tx);
      expect(changes(run)).toEqual({ [lc(OZ4)]: -30_000n, [lc(TOKEN_B)]: 7n });
      if (run.kind === 'ok') expect(run.permissions.map((p) => p.kind === 'erc20_allowance' && [lc(p.token), lc(p.spender), p.before, p.after])).toEqual([[lc(OZ4), lc(ROUTER), 100_000n, 70_000n]]);
      const v = view(tx, run);
      expect(v.complete).toBe(true);
      expect(v.permissions).toEqual([]);
      expect(v.lines).toEqual([]);
    });

    it('a Permit2 permit inside a swap: the allowance through Permit2 is a "You allow" row, and the real transaction then sets exactly it', async () => {
      const tx = await chain.tx(PERMIT_ROUTER, data('PermitRouter', 'swapWithPermit', [PERMIT2, LISTED_USDC, 1_000n, TOKEN_B, 9n]));
      const run = await preview(tx);
      expect(run.kind).toBe('ok');
      if (run.kind !== 'ok') return;
      const p = run.permissions.find((x) => x.kind === 'permit2_allowance');
      expect(p && p.kind === 'permit2_allowance' && [lc(p.token), lc(p.spender), p.before.amount, p.after.amount]).toEqual([lc(LISTED_USDC), lc(PERMIT_ROUTER), 0n, (1n << 160n) - 1n]);
      const v = view(tx, run);
      expect(v.permissions.map((x) => [x.via, x.token.kind, lc(x.spender), x.units])).toEqual([['permit2', 'listed', lc(PERMIT_ROUTER), null]]);
      expect(v.rows.map((r) => [r.direction, r.units])).toEqual([['out', 1_000n], ['in', 9n]]);
      expect(v.lines).toEqual([]);
      // The real transaction: Permit2's allowance afterwards is what the run read after the call.
      await chain.send(USER, PERMIT_ROUTER, tx.data);
      const words = await chain.anvil.rpc<string>('eth_call', [{ to: PERMIT2, data: data('MiniPermit2', 'allowance', [USER, LISTED_USDC, PERMIT_ROUTER]) }, 'latest']);
      expect(BigInt(words.slice(0, 66))).toBe((1n << 160n) - 1n);
      if (p?.kind === 'permit2_allowance') expect(BigInt(`0x${words.slice(66, 130)}`)).toBeGreaterThanOrEqual(p.after.expiration - 60n);
    });

    it('Permit2\'s own approve, called directly: a "You allow" row through Permit2 (partial by its selector)', async () => {
      const tx = await chain.tx(PERMIT2, data('MiniPermit2', 'approve', [TOKEN_B, OTHER, 5_000n, 4_000_000_000n]));
      const run = await preview(tx);
      expect(run.kind).toBe('ok');
      const v = view(tx, run);
      expect(v.complete).toBe(false);
      expect(v.permissions.map((x) => [x.via, lc(x.token.id), lc(x.spender), x.units])).toEqual([['permit2', lc(TOKEN_B), lc(OTHER), 5_000n]]);
    });

    it('window B with a permission: coin sent with an unknown call that also gives an unlimited allowance: the red line, first', async () => {
      const tx = await chain.tx(OZ4, data('OzV4Token', 'enroll', [OTHER]), ETH / 100n);
      const run = await preview(tx);
      const d = decodedByTheDecoder(tx);
      expect(summarizeApproval(d, { address: USER }).movements?.[0]?.maybeMore).toBe(true);
      const v = view(tx, run);
      expect(v.lines[0]).toEqual({ level: 'danger', code: 'more_allowed' });
      expect(v.permissions.map((x) => [x.via, lc(x.spender), x.units])).toEqual([['token', lc(OTHER), null]]);
    });

    it('M1 of PR 270\'s review: a contract that logs a grant its own allowance view hides: partial, amber, never "nothing found"; the window\'s red line stays', async () => {
      const tx = await chain.tx(HIDING, data('HidingApprover', 'allowQuietly', [OTHER]));
      const run = await preview(tx);
      // The read (0 before and after) disagrees with the log (no limit): the log keeps the run partial.
      expect(run.kind).toBe('partial');
      const v = view(tx, run);
      expect(v.permissions).toEqual([]);
      expect(v.lines).toEqual([{ level: 'warning', code: 'not_measured' }]);
      expect(summarizeApproval(decodedByTheDecoder(tx), { address: USER }).warnings.some((w) => w.level === 'danger')).toBe(true);
    });
  });
  describe('D976 phase 4: collectibles (D1076)', () => {
    const view = (tx: Awaited<ReturnType<Chain['tx']>>, run: PreviewRun) => {
      const d = decodedByTheDecoder(tx);
      return previewView(summarizeApproval(d, { address: USER }), d, run);
    };
    const items = (v: ReturnType<typeof view>) => v.rows.map((r) => [r.direction, r.token.kind, r.token.kind === 'collectible' ? `${lc(r.token.id)}#${r.token.item}` : r.token.kind === 'native' ? 'native' : lc(r.token.id), r.units]);
    const ownerOf = async (collection: string, id: bigint) => lc(`0x${(await chain.anvil.rpc<string>('eth_call', [{ to: collection, data: data('Collectible', 'ownerOf', [id]) }, 'latest'])).slice(26)}`);

    beforeAll(async () => {
      for (const [name, address] of [['Marketplace', MARKET], ['LyingCollectible', LYING_C], ['HidingCollectible', HIDING_C], ['TwoForOne', TWO_FOR_ONE], ['GasHeavyCollectible', GAS_HEAVY], ['ClaimsUsdcCollectible', CLAIMS_USDC_C], ['IndexedToken', INDEXED]] as const) await chain.place(name, address);
      for (const id of [2n, 3n, 4n]) await chain.call('Collectible', COLLECTIBLE, 'mint', [USER, id]);
      await chain.call('Collectible', COLLECTIBLE, 'mint', [MARKET, 10n]);
      await chain.call('LyingCollectible', LYING_C, 'mint', [OTHER, 5n]);
      await chain.call('HidingCollectible', HIDING_C, 'mint', [USER, 1n]);
      for (const id of [1n, 2n]) await chain.call('TwoForOne', TWO_FOR_ONE, 'mint', [USER, id]);
      await chain.call('GasHeavyCollectible', GAS_HEAVY, 'mint', [USER, 1n]);
      await chain.call('IndexedToken', INDEXED, 'mint', [USER, 1_000n]);
      await chain.call('MultiToken', MULTI, 'mint', [USER, 8n, 5n]);
      await chain.call('MultiToken', MULTI, 'mint', [USER, 9n, 2n]);
    });

    it('a transfer out: "You send" 1 item, the run complete, no "Unlisted token" row (its count accounted for); the real transaction then moves exactly it', async () => {
      const tx = await chain.tx(COLLECTIBLE, data('Collectible', 'transferFrom', [USER, OTHER, 2n]));
      const run = await preview(tx);
      expect(run.kind).toBe('ok');
      if (run.kind !== 'ok') return;
      expect(run.items).toEqual([{ kind: 'erc721', collection: COLLECTIBLE, id: 2n, before: USER, after: OTHER, mineBefore: true, mineAfter: false }]);
      expect(run.counts.map((c) => [lc(c.collection), c.after - c.before])).toEqual([[lc(COLLECTIBLE), -1n]]);
      expect(run.deltas.some((d) => d.asset.kind === 'erc20' && lc(d.asset.token) === lc(COLLECTIBLE))).toBe(false);
      expect(items(view(tx, run))).toEqual([['out', 'collectible', `${lc(COLLECTIBLE)}#2`, 1n]]);
      await chain.send(USER, COLLECTIBLE, tx.data);
      expect(await ownerOf(COLLECTIBLE, 2n)).toBe(lc(OTHER));
    });

    it('a marketplace buy (coin out, item in, a call no decoder knows): the coin leaving and "You get" 1 item, complete; no red line (no more coin than the card says); the real buy then gives it', async () => {
      const tx = await chain.tx(MARKET, data('Marketplace', 'buy', [COLLECTIBLE, 10n]), ETH / 100n);
      const run = await preview(tx);
      expect(run.kind).toBe('ok');
      const v = view(tx, run);
      expect(items(v)).toEqual([['out', 'native', 'native', ETH / 100n], ['in', 'collectible', `${lc(COLLECTIBLE)}#10`, 1n]]);
      expect(v.complete).toBe(true);
      expect(v.lines).toEqual([]);
      await chain.send(USER, MARKET, tx.data, ETH / 100n);
      expect(await ownerOf(COLLECTIBLE, 10n)).toBe(lc(USER));
    });

    it('a mint to the user ("You get") and a burn by the user ("You send"): the failed read on the side the zero address explains is "no owner"; both complete', async () => {
      const mint = await chain.tx(COLLECTIBLE, data('Collectible', 'mint', [USER, 50n]));
      const minted = await preview(mint);
      expect(minted.kind).toBe('ok');
      expect(items(view(mint, minted))).toEqual([['in', 'collectible', `${lc(COLLECTIBLE)}#50`, 1n]]);
      const burn = await chain.tx(COLLECTIBLE, data('Collectible', 'burn', [3n]));
      const burnt = await preview(burn);
      expect(burnt.kind).toBe('ok');
      expect(items(view(burn, burnt))).toEqual([['out', 'collectible', `${lc(COLLECTIBLE)}#3`, 1n]]);
      expect(view(burn, burnt).complete).toBe(true);
    });

    it('a single-item approve: "You allow" that item, who can take it (partial by its selector, D4); the real approve then sets exactly it', async () => {
      const tx = await chain.tx(COLLECTIBLE, data('Collectible', 'approve', [OTHER, 4n]));
      const run = await preview(tx);
      expect(run.kind).toBe('ok');
      const v = view(tx, run);
      expect(v.permissions.map((p) => [p.via, p.token.kind === 'collectible' && `${lc(p.token.id)}#${p.token.item}`, lc(p.spender), p.units])).toEqual([['item', `${lc(COLLECTIBLE)}#4`, lc(OTHER), 1n]]);
      expect(v.lines).toEqual([{ level: 'warning', code: 'not_measured' }]);
      await chain.send(USER, COLLECTIBLE, tx.data);
      const got = await chain.anvil.rpc<string>('eth_call', [{ to: COLLECTIBLE, data: data('Collectible', 'getApproved', [4n]) }, 'latest']);
      expect(lc(`0x${got.slice(26)}`)).toBe(lc(OTHER));
    });

    it('ERC-1155: counts read (balanceOf(user, id)), a batch out and a batch in', async () => {
      const out = await chain.tx(MULTI, data('MultiToken', 'safeBatchTransferFrom', [USER, OTHER, [8n, 9n], [1n, 2n], '0x']));
      const sent = await preview(out);
      expect(sent.kind).toBe('ok');
      expect(items(view(out, sent))).toEqual([['out', 'collectible', `${lc(MULTI)}#8`, 1n], ['out', 'collectible', `${lc(MULTI)}#9`, 2n]]);
      const mint = await chain.tx(MULTI, data('MultiToken', 'mintBatch', [USER, [11n, 12n], [4n, 1n]]));
      const got = await preview(mint);
      expect(got.kind).toBe('ok');
      const v = view(mint, got);
      expect(items(v)).toEqual([['in', 'collectible', `${lc(MULTI)}#11`, 4n], ['in', 'collectible', `${lc(MULTI)}#12`, 1n]]);
      expect(v.complete).toBe(true);
    });

    it('LyingCollectible (logs a transfer to the user that never happens): no row, partial', async () => {
      const tx = await chain.tx(LYING_C, data('LyingCollectible', 'fakeTransfer', [OTHER, USER, 5n]));
      const run = await preview(tx);
      expect(run.kind).toBe('partial');
      const v = view(tx, run);
      expect(v.rows).toEqual([]);
      expect(v.lines.map((l) => l.code)).toEqual(['not_measured']);
    });

    it('HidingCollectible (ownerOf still names the user after the item left): no item row, partial; its own count, which fell, stays a row', async () => {
      const tx = await chain.tx(HIDING_C, data('HidingCollectible', 'transferFrom', [USER, OTHER, 1n]));
      const run = await preview(tx);
      expect(run.kind).toBe('partial');
      expect(items(view(tx, run))).toEqual([['out', 'unlisted', lc(HIDING_C), 1n]]);
    });

    it('TwoForOne (moves two items, logs one): the one item row, the count row stays (-2 units), partial', async () => {
      const tx = await chain.tx(TWO_FOR_ONE, data('TwoForOne', 'giveTwo', [OTHER, 1n, 2n]));
      const run = await preview(tx);
      expect(run.kind).toBe('partial');
      expect(items(view(tx, run))).toEqual([['out', 'unlisted', lc(TWO_FOR_ONE), 2n], ['out', 'collectible', `${lc(TWO_FOR_ONE)}#1`, 1n]]);
    });

    it('the documented gaps (D1076, security.md): an ERC-1155 that moves an item and logs another id shows nothing for the real item (its log disagrees: partial); one that logs nothing is not seen at all', async () => {
      const logged = await chain.tx(MULTI, data('MultiToken', 'giveLogged', [OTHER, 7n, 70n, 1n]));
      const r1 = await preview(logged);
      expect(r1.kind).toBe('partial');
      expect(view(logged, r1).rows).toEqual([]);
      const quiet = await chain.tx(MULTI, data('MultiToken', 'giveQuietly', [OTHER, 7n, 1n]));
      const r2 = await preview(quiet);
      expect(r2.kind).toBe('ok');
      expect(view(quiet, r2).lines.map((l) => l.code)).toEqual(['nothing_found']);
    });

    it('GasHeavyCollectible (ownerOf over 100,000 gas): the item left out, partial; its count, not accounted for, stays a row', async () => {
      const tx = await chain.tx(GAS_HEAVY, data('GasHeavyCollectible', 'transferFrom', [USER, OTHER, 1n]));
      const run = await preview(tx);
      expect(run.kind).toBe('partial');
      if (run.kind === 'partial') expect(run.items).toEqual([]);
      expect(items(view(tx, run))).toEqual([['out', 'unlisted', lc(GAS_HEAVY), 1n]]);
      // A real eth_call with ordinary gas answers it: the read is only too heavy for the reader's cap.
      expect(await ownerOf(GAS_HEAVY, 1n)).toBe(lc(USER));
    });

    it('an ERC-20 with an indexed amount (a 4-topic Transfer): its balance row, partial, no item row', async () => {
      const tx = await chain.tx(INDEXED, data('IndexedToken', 'transfer', [OTHER, 500n]));
      const run = await preview(tx);
      expect(run.kind).toBe('partial');
      expect(items(view(tx, run))).toEqual([['out', 'unlisted', lc(INDEXED), 500n]]);
    });

    it('21 items in one call: too many, no rows; 20: every one a row', async () => {
      const many = await chain.tx(COLLECTIBLE, data('Collectible', 'mintMany', [USER, 100n, 21n]), 0n, { gas: 3_000_000n });
      expect(await preview(many)).toEqual({ kind: 'too_many', baseBlock: expect.any(BigInt) });
      const twenty = await chain.tx(COLLECTIBLE, data('Collectible', 'mintMany', [USER, 200n, 20n]), 0n, { gas: 3_000_000n });
      const run = await preview(twenty);
      expect(run.kind).toBe('ok');
      expect(view(twenty, run).rows).toHaveLength(20);
    });

    it('the security review of PR 419: an honest ERC-1155 drain padded to 21 ids (zero-value entries) beside a fake "You get": too many, no rows at all; at 20 ids, the item leaving and the bait arriving are both rows', async () => {
      await chain.place('PaddedDrainer', PADDED);
      await chain.place('PlainToken', BAIT);
      await chain.call('MultiToken', MULTI, 'mint', [USER, 1n, 6n]);
      await chain.call('MultiToken', MULTI, 'setApprovalForAll', [PADDED, true]);
      const padded = await chain.tx(PADDED, data('PaddedDrainer', 'claim', [MULTI, BAIT, 21n]), 0n, { gas: 3_000_000n });
      const run = await preview(padded);
      expect(run).toEqual({ kind: 'too_many', baseBlock: expect.any(BigInt) });
      expect(view(padded, run).rows).toEqual([]);
      const twenty = await chain.tx(PADDED, data('PaddedDrainer', 'claim', [MULTI, BAIT, 20n]), 0n, { gas: 3_000_000n });
      const fits = await preview(twenty);
      expect(fits.kind).toBe('ok');
      const v = view(twenty, fits);
      expect(items(v)).toEqual([['out', 'collectible', `${lc(MULTI)}#1`, 6n], ['in', 'unlisted', lc(BAIT), 1_000_000n]]);
      // The real transaction takes exactly what the run showed leaving.
      await chain.send(USER, PADDED, twenty.data);
      const left = await chain.anvil.rpc<string>('eth_call', [{ to: MULTI, data: data('MultiToken', 'balanceOf', [USER, 1n]) }, 'latest']);
      expect(BigInt(left)).toBe(0n);
    });

    it('decision D1: a collection that names itself "USDC" and has a tokenURI is "Collectible" with no name, and nothing it says about itself is ever asked for', async () => {
      const bodies: string[] = [];
      const ts = chain.transports().map((t) => ({ name: t.name, send: (b: string, s: AbortSignal) => (bodies.push(b), t.send(b, s)) })) as [PreviewTransport, PreviewTransport];
      const tx = await chain.tx(CLAIMS_USDC_C, data('ClaimsUsdcCollectible', 'mint', [USER, 9n]));
      const run = await preview(tx, USER, ts);
      expect(run.kind).toBe('ok');
      const v = view(tx, run);
      expect(v.rows.map((r) => r.token)).toEqual([{ kind: 'collectible', id: CLAIMS_USDC_C, item: '9', standard: 'erc721', name: null }]);
      expect(bodies.length).toBeGreaterThan(0);
      for (const s of ['name()', 'symbol()', 'tokenURI(uint256)', 'uri(uint256)']) {
        const sel = keccak256(toHex(s)).slice(2, 10);
        for (const b of bodies) expect(b, s).not.toContain(`${sel}${'0'.repeat(56)}`);
      }
    });
  });
});
