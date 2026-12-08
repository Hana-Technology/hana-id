// A scripted JSON-RPC node for the preview's unit tests: it answers `eth_getBlockByNumber` and `eth_simulateV1` in the
// shapes the execution-apis spec gives (and the dialects seen: geth's call-level error codes, anvil's -32003 and
// -3200), computing the reader's words from the request it gets and from a scripted "world". Tests then change one
// thing at a time (a field, a word, an error) to check each refusal. Nothing here touches a network.
import type { DecodedEip1559Tx, DecodedLegacyTx } from '../../src/decode/evm.ts';
import type { PreviewTransport } from '../../src/evm-preview/types.ts';

export const CHAIN = 84532;
export const USER = '0x1111111111111111111111111111111111111111';
export const TO = '0x2222222222222222222222222222222222222222';
export const LISTED_USDC = '0x036cbd53842c5426634e7929541ec2318f3dcf7e';
export const LISTED_EURC = '0x808456652fdb597867f38412077a9182bf77359f';
export const UNLISTED = '0x3333333333333333333333333333333333333333';
export const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';

const q = (n: bigint | number) => `0x${BigInt(n).toString(16)}`;
const w = (n: bigint) => n.toString(16).padStart(64, '0');
export const word = (a: string) => `0x${a.slice(2).toLowerCase().padStart(64, '0')}`;

export interface Header {
  number: bigint;
  hash: string;
  timestamp: bigint;
  gasLimit: bigint;
  miner: string;
  baseFee: bigint;
}

export const header = (n: bigint, salt = 'a'): Header => ({
  number: n,
  hash: `0x${(salt.repeat(2) + n.toString(16)).padStart(64, '0').slice(-64)}`,
  timestamp: 1_700_000_000n + n * 2n,
  gasLimit: 60_000_000n,
  miner: '0x4200000000000000000000000000000000000011',
  baseFee: 1_000_000n,
});

export interface Log {
  address: string;
  topics: string[];
  data: string;
}

export interface World {
  chainId: number;
  latest: bigint;
  headers: Map<bigint, Header>;
  /** Balances before the user's call: `native` and lowercase token addresses (missing: 0). */
  before: Record<string, bigint>;
  /** The user's call's change to each balance, apart from the fee (missing: 0). */
  change: Record<string, bigint>;
  /** Tokens whose balanceOf fails. */
  unreadable: Set<string>;
  user:
    | { kind: 'ok'; gasUsed: bigint; logs: Log[] }
    | { kind: 'revert'; gasUsed: bigint; returnData: string; message: string }
    | { kind: 'error'; code: number; message: string };
  dialect: 'geth' | 'anvil';
  /** BLOBBASEFEE inside the simulated block (the node's own; not overridden). */
  blobBaseFee: bigint;
}

export function world(over: Partial<World> = {}): World {
  const latest = over.latest ?? 1000n;
  const headers = over.headers ?? new Map(Array.from({ length: 20 }, (_, i) => [latest - BigInt(i), header(latest - BigInt(i))]));
  return {
    chainId: CHAIN,
    latest,
    headers,
    before: { native: 10n ** 18n, [LISTED_USDC]: 50_000_000n },
    change: {},
    unreadable: new Set(),
    user: { kind: 'ok', gasUsed: 50_000n, logs: [] },
    dialect: 'geth',
    blobBaseFee: 1n,
    ...over,
  };
}

export const transferLog = (token: string, from: string, to: string, value: bigint): Log => ({ address: token, topics: [TRANSFER, word(from), word(to)], data: `0x${w(value)}` });

type Json = Record<string, unknown>;

function headerJson(h: Header): Json {
  return {
    number: q(h.number),
    hash: h.hash,
    parentHash: `0x${'00'.repeat(32)}`,
    timestamp: q(h.timestamp),
    gasLimit: q(h.gasLimit),
    gasUsed: '0x0',
    miner: h.miner,
    baseFeePerGas: q(h.baseFee),
    mixHash: `0x${'11'.repeat(32)}`,
    extraData: '0x',
    transactions: [],
    uncles: [],
  };
}

/** The node's answer object for one request body (before it is turned into text). */
export function answer(world: World, body: string): Json {
  const req = JSON.parse(body) as { id: number; method: string; params: unknown[] };
  const reply = (result: unknown): Json => ({ jsonrpc: '2.0', id: req.id, result });
  const error = (code: number, message: string): Json => ({ jsonrpc: '2.0', id: req.id, error: { code, message } });
  if (req.method === 'eth_getBlockByNumber') {
    const tag = req.params[0] as string;
    const h = world.headers.get(tag === 'latest' ? world.latest : BigInt(tag));
    return reply(h ? headerJson(h) : null);
  }
  if (req.method !== 'eth_simulateV1') return error(-32601, 'Method not found');
  if (world.user.kind === 'error') return error(world.user.code, world.user.message);
  const [payload, baseTag] = req.params as [{ blockStateCalls: { blockOverrides: Record<string, string>; calls: Record<string, string>[] }[] }, string];
  const base = world.headers.get(BigInt(baseTag));
  if (!base) return error(-32000, 'header not found');
  const block = payload.blockStateCalls[0] as { blockOverrides: Record<string, string>; calls: Record<string, string>[] };
  const o = block.blockOverrides;
  const baseFee = BigInt(o.baseFeePerGas as string);
  const [r0, user, r2] = block.calls as [Record<string, string>, Record<string, string>, Record<string, string>];
  const tokens = (r0.input as string).slice(2 + 64).match(/.{64}/gu)?.map((t) => `0x${t.slice(24)}`) ?? [];
  const price = user.gasPrice !== undefined ? BigInt(user.gasPrice) : (() => {
    const tip = baseFee + BigInt(user.maxPriorityFeePerGas as string);
    const cap = BigInt(user.maxFeePerGas as string);
    return tip < cap ? tip : cap;
  })();
  const ok = world.user.kind === 'ok';
  const fee = world.user.gasUsed * price;
  const bal = (k: string, after: boolean) => (world.before[k] ?? 0n) + (after && ok ? (world.change[k] ?? 0n) : 0n) - (after && k === 'native' ? fee : 0n);
  const reading = (after: boolean) =>
    '0x' +
    [
      w(BigInt(world.chainId)),
      base.hash.slice(2),
      w(BigInt(o.number as string)),
      w(BigInt(o.time as string)),
      w(baseFee),
      word(o.feeRecipient as string).slice(2),
      (o.prevRandao as string).slice(2),
      w(BigInt(o.gasLimit as string)),
      w(world.blobBaseFee),
      w(bal('native', after)),
      ...tokens.flatMap((t) => (world.unreadable.has(t) ? [w(0n), w(0n)] : [w(1n), w(bal(t, after))])),
    ].join('');
  const readCall = (after: boolean) => ({ returnData: reading(after), logs: [], gasUsed: '0x7530', status: '0x1', ...(world.dialect === 'geth' ? { maxUsedGas: '0x7530' } : {}) });
  let userResult: Json;
  if (world.user.kind === 'ok') {
    userResult = {
      returnData: '0x',
      logs: world.user.logs.map((l, i) => ({ ...l, blockNumber: o.number, logIndex: q(i), transactionIndex: '0x1', removed: false })),
      gasUsed: q(world.user.gasUsed),
      status: '0x1',
    };
  } else {
    const code = world.dialect === 'geth' ? (/out of gas/u.test(world.user.message) ? -32015 : 3) : -3200;
    userResult = { returnData: world.user.returnData, logs: [], gasUsed: q(world.user.gasUsed), status: '0x0', error: { code, message: world.user.message } };
  }
  void r2;
  return reply([
    {
      ...headerJson({ number: BigInt(o.number as string), hash: `0x${'ab'.repeat(32)}`, timestamp: BigInt(o.time as string), gasLimit: BigInt(o.gasLimit as string), miner: o.feeRecipient as string, baseFee }),
      calls: [readCall(false), userResult, readCall(true)],
    },
  ]);
}

export interface FakeEndpoint extends PreviewTransport {
  world: World;
  bodies: string[];
  /** Changes the answer object before it is sent (one test, one change). */
  tamper?: (answer: Json, body: string) => Json | string;
}

/** A transport answered by `world`. */
export function fakeEndpoint(name: string, w: World, tamper?: FakeEndpoint['tamper']): FakeEndpoint {
  const ep: FakeEndpoint = {
    name,
    world: w,
    bodies: [],
    ...(tamper ? { tamper } : {}),
    async send(body, signal) {
      if (signal.aborted) throw new Error('aborted');
      ep.bodies.push(body);
      const a = answer(ep.world, body);
      const out = ep.tamper ? ep.tamper(a, body) : a;
      return typeof out === 'string' ? out : JSON.stringify(out);
    },
  };
  return ep;
}


/** The user's unsigned transaction as the decoder gives it (EIP-1559 unless `legacy`). */
export function txOf(over: Partial<DecodedEip1559Tx> = {}): DecodedEip1559Tx {
  const gasLimit = over.gasLimit ?? 200_000n;
  const maxFeePerGas = over.maxFeePerGas ?? 3_000_000n;
  return {
    type: 'eip1559',
    chainId: BigInt(CHAIN),
    nonce: 7n,
    gasLimit,
    to: '0x2222222222222222222222222222222222222222',
    value: 0n,
    data: '0xdeadbeef',
    selector: '0xdeadbeef',
    call: null,
    maxFeeWei: gasLimit * maxFeePerGas,
    maxPriorityFeePerGas: 100_000n,
    maxFeePerGas,
    accessList: [],
    ...over,
  };
}

export function legacyTxOf(over: Partial<DecodedLegacyTx> = {}): DecodedLegacyTx {
  const gasLimit = over.gasLimit ?? 200_000n;
  const gasPrice = over.gasPrice ?? 2_000_000n;
  return { type: 'legacy', chainId: BigInt(CHAIN), nonce: 7n, gasLimit, to: TO, value: 0n, data: '0x', selector: null, call: null, maxFeeWei: gasLimit * gasPrice, gasPrice, ...over };
}

/** A deterministic stand-in for crypto.getRandomValues (a counter): the same bytes every run. */
export function seededRandom(seed = 1): (n: number) => Uint8Array {
  let s = seed;
  return (n) => Uint8Array.from({ length: n }, () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    return (s >> 16) & 0xff;
  });
}
