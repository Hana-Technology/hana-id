// The engine's parts: the reader's code and output, the exact requests, discovery from logs, revert reasons, and the
// checks on one provider's round.
import { describe, expect, it } from 'vitest';
import { NATIVE_LOG_ADDRESS, TRANSFER_TOPIC, nominateTokens, revertReason } from '../../src/evm-preview/discover.ts';
import { READER_FUNDING_HEADROOM, readerGas } from '../../src/evm-preview/limits.ts';
import { classifyError, readRound } from '../../src/evm-preview/measure.ts';
import { Malformed, type SimBlock } from '../../src/evm-preview/parse.ts';
import { READER_CODE, READER_HEADER_WORDS, type ReadQuery, assemble, parseReading, readerInput } from '../../src/evm-preview/reader.ts';
import { blockBody, effectiveGasPrice, type RoundPlan, roundBody, simulatedBaseFee, simulatedBlock } from '../../src/evm-preview/request.ts';
import { LISTED_USDC, TO, UNLISTED, USER, header, legacyTxOf, transferLog, txOf, word } from './fake-node.ts';

/** Base Sepolia's listed USDC, EIP-55 checksummed, as the engine reports token addresses. */
const USDC_CHECKSUMMED = '0x036CbD53842c5426634e7929541eC2318f3dCF7e';

const w = (n: bigint) => n.toString(16).padStart(64, '0');

describe('the reader', () => {
  it('is the reviewed code (a change to it must be deliberate: the anvil lane runs it)', () => {
    // `cast disassemble` of it is the listing in reader.ts, byte for byte (checked 2026-12-09, D976 phase 3: one loop of
    // queries, each a contract, a selector, its sizes and up to 3 argument words; before it, 2026-12-08, after the
    // review of PR 230 added BLOBBASEFEE as word 8).
    expect(READER_CODE).toBe(
      '0x46608052600143034060a0524360c0524260e05248610100524161012052446101405245610160524a61018052600035316101a052' +
        '6101c060205b80361115608b57806020013560005280608001356004528060a001356024528060c00135604452606082602001826040' +
        '013560008435620186a0fa81606001353d14168252906080019060e001603a565b50608090036080f3',
    );
  });
  it('jumps only to JUMPDESTs (the assembler checks labels)', () => {
    const code = READER_CODE.slice(2);
    const bytes = code.match(/../gu)?.map((h) => Number.parseInt(h, 16)) ?? [];
    // Every PUSH1 followed by JUMP or JUMPI targets a JUMPDEST.
    for (let i = 0; i < bytes.length; i++) {
      const op = bytes[i] as number;
      if (op === 0x60 && (bytes[i + 2] === 0x56 || bytes[i + 2] === 0x57)) expect(bytes[bytes[i + 1] as number]).toBe(0x5b);
      if (op >= 0x60 && op <= 0x7f) i += op - 0x5f;
    }
    expect(() => assemble([{ to: 'nowhere' }])).toThrow();
    expect(() => assemble(['NOPE'])).toThrow();
    expect(() => assemble([{ label: 'x' }, 'STOP' as never])).toThrow();
  });
  it('takes the user, then 7 words per query: contract, selector, argument and answer sizes, 3 argument words', () => {
    const SPENDER = '0x4444444444444444444444444444444444444444';
    const sel = (h: string) => h.padEnd(64, '0');
    const W = (a: string) => w(BigInt(a));
    expect(readerInput(USER, [{ kind: 'balance', token: LISTED_USDC }])).toBe(`0x${W(USER)}${W(LISTED_USDC)}${sel('70a08231')}${w(0x24n)}${w(0x20n)}${W(USER)}${w(0n)}${w(0n)}`);
    expect(readerInput(USER, [{ kind: 'allowance', token: UNLISTED, spender: SPENDER }])).toBe(`0x${W(USER)}${W(UNLISTED)}${sel('dd62ed3e')}${w(0x44n)}${w(0x20n)}${W(USER)}${W(SPENDER)}${w(0n)}`);
    expect(readerInput(USER, [{ kind: 'operator', collection: UNLISTED, operator: SPENDER }])).toBe(`0x${W(USER)}${W(UNLISTED)}${sel('e985e9c5')}${w(0x44n)}${w(0x20n)}${W(USER)}${W(SPENDER)}${w(0n)}`);
    // Permit2's allowance(user, token, spender), on Permit2 itself, answering 3 words.
    expect(readerInput(USER, [{ kind: 'permit2', token: UNLISTED, spender: SPENDER }])).toBe(`0x${W(USER)}${W('0x000000000022D473030F116dDEE9F6B43aC78BA3')}${sel('927da105')}${w(0x64n)}${w(0x60n)}${W(USER)}${W(UNLISTED)}${W(SPENDER)}`);
  });
  it('output: exactly 10 + 4n words, flags 0 or 1, nothing past a read\'s answer, a clean fee recipient word', () => {
    const qs: ReadQuery[] = [{ kind: 'balance', token: LISTED_USDC }, { kind: 'balance', token: UNLISTED }, { kind: 'permit2', token: UNLISTED, spender: TO }];
    const head = [84532n, 0xabn, 2n, 3n, 4n, BigInt(TO), 6n, 7n, 5n, 8n];
    // The second read failed and left its revert bytes behind: ignored.
    const words = [...head, 1n, 9n, 0n, 0n, 0n, 77n, 78n, 0n, 1n, 10n, 11n, 12n];
    const hex = `0x${words.map(w).join('')}`;
    expect(parseReading(hex, qs)).toEqual({ chainId: 84532n, parentHash: `0x${w(0xabn)}`, number: 2n, timestamp: 3n, baseFee: 4n, coinbase: TO, prevRandao: `0x${w(6n)}`, gasLimit: 7n, blobBaseFee: 5n, arbBlockNumber: null, native: 8n, answers: [[9n], null, [10n, 11n, 12n]] });
    expect(parseReading(hex, qs.slice(0, 2))).toBeNull(); // another length
    expect(parseReading(`${hex}00`, qs)).toBeNull();
    expect(parseReading(`0x${[...head, 2n, 9n, 0n, 0n, ...words.slice(14)].map(w).join('')}`, qs)).toBeNull(); // flag 2
    // A 32-byte read that succeeded wrote one word: a second one is not the reader's output.
    expect(parseReading(`0x${[...head, 1n, 9n, 1n, 0n, ...words.slice(14)].map(w).join('')}`, qs)).toBeNull();
    expect(parseReading(`0x${[...head.slice(0, 5), (1n << 200n) | BigInt(TO), ...words.slice(6)].map(w).join('')}`, qs)).toBeNull();
    expect(READER_HEADER_WORDS).toBe(10);
  });
  it('calls the selectors of the signatures it names', async () => {
    const { keccak256, toHex } = await import('viem');
    const { READ_SELECTORS } = await import('../../src/evm-preview/reader.ts');
    const sig = (s: string) => keccak256(toHex(s)).slice(0, 10);
    expect(READ_SELECTORS).toEqual({
      balance: sig('balanceOf(address)'),
      allowance: sig('allowance(address,address)'),
      operator: sig('isApprovedForAll(address,address)'),
      permit2: sig('allowance(address,address,address)'),
      // D976 phase 4.
      owner: sig('ownerOf(uint256)'),
      held: sig('balanceOf(address,uint256)'),
      item_approval: sig('getApproved(uint256)'),
    });
  });
});

const plan = (over: Partial<RoundPlan> = {}): RoundPlan => ({
  chainId: 84532,
  family: 'ethereum',
  user: USER,
  tx: { ...txOf(), to: TO },
  base: header(1000n),
  blockSeconds: 2,
  prevRandao: `0x${'5e'.repeat(32)}`,
  readers: [`0x${'a1'.repeat(20)}`, `0x${'c3'.repeat(20)}`],
  helper: `0x${'b2'.repeat(20)}`,
  ...over,
});

describe('the requests', () => {
  it('a round, exactly: one block on N, the overrides from N, the user\'s nonce only, each read from its own sender funded alike', () => {
    const p = plan();
    const body = JSON.parse(roundBody(5, p, [{ kind: 'balance', token: LISTED_USDC }]));
    const gas = readerGas(1);
    const read = (from: string) => ({ from, to: p.helper, gas: `0x${gas.toString(16)}`, maxFeePerGas: '0xf4240', maxPriorityFeePerGas: '0x0', nonce: '0x0', value: '0x0', input: readerInput(USER, [{ kind: 'balance', token: LISTED_USDC }]) });
    // Each sender: its own call's gas at the base fee plus the same headroom, so BALANCE(ORIGIN) reads the same in both.
    const funding = `0x${(gas * 1_000_000n + READER_FUNDING_HEADROOM).toString(16)}`;
    expect(body).toEqual({
      jsonrpc: '2.0',
      id: 5,
      method: 'eth_simulateV1',
      params: [
        {
          blockStateCalls: [
            {
              blockOverrides: { number: '0x3e9', time: `0x${(1_700_000_000n + 2000n + 2n).toString(16)}`, gasLimit: '0x3938700', feeRecipient: '0x4200000000000000000000000000000000000011', prevRandao: p.prevRandao, baseFeePerGas: '0xf4240' },
              stateOverrides: { [USER]: { nonce: '0x7' }, [p.readers[0]]: { balance: funding }, [p.readers[1]]: { balance: funding }, [p.helper]: { code: READER_CODE } },
              calls: [
                read(p.readers[0]),
                { from: USER, to: TO, value: '0x0', input: '0xdeadbeef', gas: '0x30d40', nonce: '0x7', chainId: '0x14a34', maxFeePerGas: '0x2dc6c0', maxPriorityFeePerGas: '0x186a0', accessList: [] },
                read(p.readers[1]),
              ],
            },
          ],
          traceTransfers: true,
          validation: true,
          returnFullTransactions: false,
        },
        '0x3e8',
      ],
    });
  });
  it('block reads', () => {
    expect(JSON.parse(blockBody(1, 'latest'))).toEqual({ jsonrpc: '2.0', id: 1, method: 'eth_getBlockByNumber', params: ['latest', false] });
    expect(JSON.parse(blockBody(2, 255n)).params).toEqual(['0xff', false]);
  });
  it('the base fee is N\'s, capped at what the transaction may pay; the price paid follows it', () => {
    const h = header(1n);
    expect(simulatedBaseFee(txOf({ maxFeePerGas: 5_000_000n }), h)).toBe(1_000_000n);
    expect(simulatedBaseFee(txOf({ maxFeePerGas: 400_000n }), h)).toBe(400_000n);
    expect(simulatedBaseFee(legacyTxOf({ gasPrice: 7n }), h)).toBe(7n);
    expect(effectiveGasPrice(txOf({ maxFeePerGas: 5_000_000n, maxPriorityFeePerGas: 100n }), 1_000n)).toBe(1_100n);
    expect(effectiveGasPrice(txOf({ maxFeePerGas: 1_050n, maxPriorityFeePerGas: 100n }), 1_000n)).toBe(1_050n);
    expect(effectiveGasPrice(legacyTxOf({ gasPrice: 9n }), 1n)).toBe(9n);
  });
  it('a legacy transaction is sent with its gas price, no EIP-1559 fields', () => {
    const body = JSON.parse(roundBody(1, plan({ tx: { ...legacyTxOf(), to: TO } }), []));
    const user = body.params[0].blockStateCalls[0].calls[1];
    expect(user.gasPrice).toBe('0x1e8480');
    expect(user).not.toHaveProperty('maxFeePerGas');
    expect(user).not.toHaveProperty('accessList');
  });
});

describe('discovery', () => {
  it('nominates ERC-20 tokens whose Transfer names the user, once each, in order; not the coin\'s synthetic logs, not ERC-721, not others\' transfers', () => {
    const other = '0x4444444444444444444444444444444444444444';
    const logs = [
      transferLog(LISTED_USDC, USER, other, 5n),
      transferLog(UNLISTED, other, USER, 5n),
      transferLog(LISTED_USDC, other, USER, 1n),
      transferLog(NATIVE_LOG_ADDRESS, USER, other, 5n),
      { address: other, topics: [TRANSFER_TOPIC, word(USER), word(other), `0x${w(1n)}`], data: '0x' }, // ERC-721
      transferLog('0x5555555555555555555555555555555555555555', other, other, 5n),
      { address: '0x6666666666666666666666666666666666666666', topics: [`0x${'12'.repeat(32)}`, word(USER), word(other)], data: '0x' },
    ];
    expect(nominateTokens(logs, USER)).toEqual([LISTED_USDC, UNLISTED]);
  });
  it('a revert reason: only an exact Error(string) of plain text, cut to 120 characters', () => {
    const enc = (s: string, extra = '') => {
      const hex = Buffer.from(s, 'utf8').toString('hex');
      return `0x08c379a0${w(32n)}${w(BigInt(Buffer.byteLength(s)))}${hex.padEnd(Math.ceil(hex.length / 64) * 64, '0')}${extra}`;
    };
    expect(revertReason(enc('nope'))).toBe('nope');
    expect(revertReason(enc('x'.repeat(200)))).toBe(`${'x'.repeat(120)}…`);
    expect(revertReason(enc(''))).toBeUndefined();
    expect(revertReason(enc('a‮b'))).toBeUndefined(); // bidi override
    expect(revertReason(enc('a\nb'))).toBeUndefined();
    expect(revertReason(enc('nope', w(0n)))).toBeUndefined(); // trailing word
    expect(revertReason(enc('nope').replace(w(32n), w(64n)))).toBeUndefined(); // offset
    expect(revertReason(`0x08c379a0${w(32n)}${w(2n)}${'ff'.repeat(2).padEnd(64, '0')}`)).toBeUndefined(); // bad UTF-8
    expect(revertReason(`${enc('nope').slice(0, -2)}01`)).toBeUndefined(); // dirty padding
    expect(revertReason('0x')).toBeUndefined();
    expect(revertReason(`0x4e487b71${w(0x11n)}`)).toBeUndefined(); // Panic(uint256)
  });
});

describe('one provider\'s round', () => {
  const p = plan();
  const b = simulatedBlock(p);
  const reading = (native: bigint, tokens: (bigint | null)[], over: Partial<Record<number, bigint>> = {}) => {
    const words = [84532n, BigInt(p.base.hash), b.number, b.timestamp, b.baseFee, BigInt(b.feeRecipient), BigInt(b.prevRandao), b.gasLimit, 1n, native, ...tokens.flatMap((t) => (t === null ? [0n, 0n, 0n, 0n] : [1n, t, 0n, 0n]))];
    for (const [i, v] of Object.entries(over)) words[Number(i)] = v as bigint;
    return `0x${words.map(w).join('')}`;
  };
  const sim = (calls: SimBlock['calls'], over: Partial<SimBlock> = {}): SimBlock => ({ number: b.number, timestamp: b.timestamp, gasLimit: b.gasLimit, baseFee: b.baseFee, miner: b.feeRecipient, calls, ...over });
  const read = (r: string) => ({ ok: true, returnData: r, gasUsed: 1n, logs: [], errorMessage: null });
  const user = (over: Partial<SimBlock['calls'][number]> = {}) => ({ ok: true, returnData: '0x', gasUsed: 21_000n, logs: [], errorMessage: null, ...over });

  it('an exact difference: before and after from the same block; the fee at the price paid', () => {
    const fee = 21_000n * effectiveGasPrice(p.tx, b.baseFee);
    const E = 10n ** 18n;
    const out = readRound(sim([read(reading(E, [7n])), user(), read(reading(E - 3n - fee, [2n]))]), p, [LISTED_USDC]);
    expect(out).toEqual({
      kind: 'ok',
      gasUsed: 21_000n,
      feePaidWei: fee,
      nominated: [],
      emitters: [],
      named: [],
      namedItems: [],
      itemsOver: false,
      logsOther: false,
      unmeasured: false,
      deltas: [
        { asset: { kind: 'native' }, before: E, after: E - 3n - fee },
        { asset: { kind: 'erc20', token: USDC_CHECKSUMMED }, before: 7n, after: 2n },
      ],
      permissions: [],
      items: [],
      counts: [],
    });
  });

  it('an emitter (soft) that can\'t be read, before or after, is left out; the others stay (the re-review of PR 230)', () => {
    const EMITTER = '0x5555555555555555555555555555555555555555';
    for (const [before, after] of [[null, 5n], [5n, null], [null, null]] as const) {
      const out = readRound(sim([read(reading(1n, [7n, before])), user(), read(reading(1n, [2n, after]))]), p, [LISTED_USDC, EMITTER], new Set([EMITTER]));
      expect(out.kind).toBe('ok');
      if (out.kind === 'ok') expect(out.deltas.map((d) => (d.asset.kind === 'native' ? 'native' : d.asset.token.toLowerCase()))).toEqual(['native', LISTED_USDC.toLowerCase()]);
    }
    // Readable: it is a row like any other.
    const read2 = readRound(sim([read(reading(1n, [7n, 9n])), user(), read(reading(1n, [2n, 4n]))]), p, [LISTED_USDC, EMITTER], new Set([EMITTER]));
    expect(read2.kind === 'ok' && read2.deltas.length).toBe(3);
  });

  it('refuses a block or a reading that isn\'t exactly what was asked for; another chain is "chain"', () => {
    const ok = reading(1n, []);
    const good = [read(ok), user(), read(ok)];
    for (const k of ['number', 'timestamp', 'gasLimit', 'baseFee'] as const) expect(() => readRound(sim(good, { [k]: b[k === 'baseFee' ? 'baseFee' : k] + 1n }), p, []), k).toThrow(Malformed);
    expect(() => readRound(sim(good, { miner: TO }), p, [])).toThrow(Malformed);
    // Words 1 to 7 against the overrides; word 8 (BLOBBASEFEE): another value in one read than in the other.
    for (const i of [1, 2, 3, 4, 5, 6, 7, 8]) {
      const bad = reading(1n, [], { [i]: 12345n });
      expect(() => readRound(sim([read(bad), user(), read(ok)]), p, []), `word ${i} before`).toThrow(Malformed);
      expect(() => readRound(sim([read(ok), user(), read(bad)]), p, []), `word ${i} after`).toThrow(Malformed);
    }
    expect(readRound(sim([read(reading(1n, [], { 0: 1n })), user(), read(ok)]), p, [])).toEqual({ kind: 'unavailable', why: 'chain' });
    // BLOBBASEFEE zero in both reads (a simulator that leaves it unset).
    const zeroBlob = reading(1n, [], { 8: 0n });
    expect(() => readRound(sim([read(zeroBlob), user(), read(zeroBlob)]), p, [])).toThrow(Malformed);
    expect(() => readRound(sim([{ ...read(ok), ok: false }, user(), read(ok)]), p, [])).toThrow(Malformed);
    expect(() => readRound(sim([read(ok), user(), { ...read(ok), logs: [transferLog(LISTED_USDC, USER, TO, 1n)] }]), p, [])).toThrow(Malformed);
    expect(() => readRound(sim([read(ok), user(), read(`${ok}00`)]), p, [])).toThrow(Malformed);
  });

  it('a token that couldn\'t be read: unavailable; a failed user call: would fail, whatever the tokens', () => {
    expect(readRound(sim([read(reading(1n, [null])), user(), read(reading(1n, [5n]))]), p, [LISTED_USDC])).toEqual({ kind: 'unavailable', why: 'unsupported' });
    // Phase 5: the user's call's doing when it left the token unreadable, or when this provider's own logs nominated it.
    expect(readRound(sim([read(reading(1n, [5n])), user(), read(reading(1n, [null]))]), p, [LISTED_USDC])).toEqual({ kind: 'unavailable', why: 'unsupported', cause: 'transaction' });
    expect(readRound(sim([read(reading(1n, [null])), user(), read(reading(1n, [null]))]), p, [LISTED_USDC], new Set(), [], [], new Set())).toEqual({ kind: 'unavailable', why: 'unsupported', cause: 'transaction' });
    expect(readRound(sim([read(reading(1n, [null])), user(), read(reading(1n, [null]))]), p, [LISTED_USDC], new Set(), [], [], new Set([LISTED_USDC]))).toEqual({ kind: 'unavailable', why: 'unsupported' });
    expect(readRound(sim([read(reading(1n, [null])), user({ ok: false, errorMessage: 'execution reverted' }), read(reading(1n, [null]))]), p, [LISTED_USDC])).toEqual({ kind: 'failed', why: 'revert' });
    expect(readRound(sim([read(reading(1n, [])), user({ ok: false, errorMessage: 'out of gas' }), read(reading(1n, []))]), p, [])).toEqual({ kind: 'failed', why: 'out_of_gas' });
    expect(readRound(sim([read(reading(1n, [])), user({ ok: false, gasUsed: p.tx.gasLimit, errorMessage: 'execution failed' }), read(reading(1n, []))]), p, [])).toEqual({ kind: 'failed', why: 'out_of_gas' });
  });

  it('classifies top-level errors: only the user\'s own validation failures mean "would fail"', () => {
    const named = `insufficient funds for gas * price + value: address ${USER} have 0 want 1`;
    expect(classifyError({ code: -38014, message: named }, USER)).toEqual({ kind: 'failed', why: 'insufficient_funds' });
    expect(classifyError({ code: -32003, message: named }, USER)).toEqual({ kind: 'failed', why: 'insufficient_funds' });
    expect(classifyError({ code: -32000, message: named }, USER)).toEqual({ kind: 'failed', why: 'insufficient_funds' });
    // Short of funds without naming the user (the spec's and anvil's texts): which call failed is unknown, so the
    // user's own coin decides (phase 3; source.ts).
    expect(classifyError({ code: -38014, message: '' }, USER)).toEqual({ kind: 'maybe_short' });
    expect(classifyError({ code: -32003, message: 'Insufficient funds for gas * price + value' }, USER)).toEqual({ kind: 'maybe_short' });
    expect(classifyError({ code: -38013, message: '' }, USER)).toEqual({ kind: 'failed', why: 'out_of_gas' });
    expect(classifyError({ code: -32000, message: 'intrinsic gas too low' }, USER)).toEqual({ kind: 'failed', why: 'out_of_gas' });
    expect(classifyError({ code: -32601, message: '' }, USER)).toEqual({ kind: 'unavailable', why: 'unsupported' });
    expect(classifyError({ code: -32602, message: '' }, USER)).toEqual({ kind: 'unavailable', why: 'unsupported' });
    // Not attributable to the user's transaction, or not a failure of it: nothing can be said.
    for (const code of [-38010, -38011, -38012, -38015, -38026, -32005, -32000, -32603, 3]) expect(classifyError({ code, message: 'x' }, USER).kind, String(code)).toBe('unavailable');
    expect(classifyError({ code: -32005, message: named }, USER).kind).toBe('unavailable');
  });
});
