// A scripted JSON-RPC node for the preview's unit tests: it answers `eth_getBlockByNumber`, `eth_getBalance` and
// `eth_simulateV1` in the shapes the execution-apis spec gives (and the dialects seen: geth's call-level error codes, anvil's -32003 and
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
/** EIP-7708's log address (Ethereum's system address): no contract is there, so a `balanceOf` of it answers nothing. */
export const SYSTEM = '0xfffffffffffffffffffffffffffffffffffffffe';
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
  /** Arbitrum (Nitro) headers only: the L1 block number (`l1BlockNumber`). */
  l1BlockNumber?: bigint;
  /** The block's slot number (EIP-7843). Missing: on Sepolia `sepoliaSlot`'s, elsewhere none. */
  slotNumber?: bigint;
}

const SEPOLIA_CHAIN = 11155111;
/** The slot of the scripted Sepolia's block `n`: its blocks have slot numbers, as the real one's, and no slot is missed. */
export const sepoliaSlot = (n: bigint): bigint => 11_847_260n + n;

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
  /**
   * Permissions the reader may read (D976 phase 3), by `permKey` (lowercase addresses), and since phase 4 collectible
   * items, by `itemReadKey`: their answer words before and after the user's call (1 word, or Permit2's 3); null on a
   * side: that read fails there (an item not minted yet, or burnt). Any other permission's or item's read fails.
   */
  perms: Map<string, { before: bigint[] | null; after: bigint[] | null }>;
  user:
    | { kind: 'ok'; gasUsed: bigint; logs: Log[] }
    | { kind: 'revert'; gasUsed: bigint; returnData: string; message: string }
    | { kind: 'error'; code: number; message: string };
  dialect: 'geth' | 'anvil';
  /** BLOBBASEFEE inside the simulated block (the node's own; not overridden). */
  blobBaseFee: bigint;
  /**
   * 'arbitrum': the node answers as Nitro does (limits.ts `ChainFamily`): the reader's words 1, 2 and 8 are
   * ArbSys.arbBlockHash(arbBlockNumber() - 1) (the base block's hash), NUMBER (the base block's `l1BlockNumber`) and
   * ArbSys.arbBlockNumber() (the simulated block's number); PREVRANDAO is 1 whatever was sent.
   */
  family: 'ethereum' | 'arbitrum' | 'sonic';
  /**
   * 'sonic' only: the node honours a `time` override (Sonic doesn't: its simulated block is always the base block's
   * time + 12, whatever is sent). For the test of a provider that starts honouring it.
   */
  honoursTime?: boolean;
  /**
   * What SLOTNUM (EIP-7843) reads in a contract the simulated block runs, before and after the user's call. Missing: on
   * Sepolia the simulated block's own slot, elsewhere no such opcode. Null on a side: no such opcode there. The call that
   * uses a missing one fails (and only that call).
   */
  slotnum?: { before: bigint | null; after: bigint | null };
  /** Changes a reading's 10 header words (64 hex each, no `0x`) before they are sent: one test, one lie. */
  readingWords?: (words: string[], after: boolean) => void;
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
    perms: new Map(),
    user: { kind: 'ok', gasUsed: 50_000n, logs: [] },
    dialect: 'geth',
    blobBaseFee: 1n,
    family: 'ethereum',
    ...over,
  };
}

/** Arbitrum Sepolia's chain id, and its sequencer (Nitro's batch poster: every sequencer block's `miner`). */
export const ARBITRUM_CHAIN = 421614;
export const SEQUENCER = '0xa4b000000000000000000073657175656e636572';

/** An Arbitrum header: 2^50 gas limit, the sequencer as miner, an L1 block number. */
export const arbHeader = (n: bigint, salt = 'a'): Header => ({ ...header(n, salt), gasLimit: 1n << 50n, miner: SEQUENCER, baseFee: 20_000_000n, l1BlockNumber: 9_000_000n + n / 40n });

/** A Nitro node's world: Arbitrum Sepolia, Arbitrum headers, Nitro's answers to the reader. */
export function arbWorld(over: Partial<World> = {}): World {
  const latest = over.latest ?? 1000n;
  const headers = over.headers ?? new Map(Array.from({ length: 20 }, (_, i) => [latest - BigInt(i), arbHeader(latest - BigInt(i))]));
  return world({ chainId: ARBITRUM_CHAIN, family: 'arbitrum', latest, headers, before: { native: 10n ** 18n }, ...over });
}

/** Sonic testnet's chain id, and the simulated block's fixed step there (s). */
export const SONIC_CHAIN = 14601;
export const SONIC_STEP = 12n;

/** A Sonic header: 5,000,000,000 gas limit, the zero address as miner, about 1 gwei base fee, blocks about 6 s apart. */
export const sonicHeader = (n: bigint, salt = 'a'): Header => ({ ...header(n, salt), timestamp: 1_700_000_000n + n * 6n, gasLimit: 5_000_000_000n, miner: `0x${'00'.repeat(20)}`, baseFee: 1_000_000_000n });

/**
 * A Sonic node's world: Sonic testnet, Sonic headers, Sonic's answers: the simulated block's time is the base block's
 * + 12 whatever is sent, and each call is charged its real use plus a tenth of the gas it left unused (rounded down).
 * `user.gasUsed` is the user's call's real use.
 */
export function sonicWorld(over: Partial<World> = {}): World {
  const latest = over.latest ?? 1000n;
  const headers = over.headers ?? new Map(Array.from({ length: 20 }, (_, i) => [latest - BigInt(i), sonicHeader(latest - BigInt(i))]));
  return world({ chainId: SONIC_CHAIN, family: 'sonic', latest, headers, before: { native: 10n ** 18n }, ...over });
}

export const transferLog = (token: string, from: string, to: string, value: bigint): Log => ({ address: token, topics: [TRANSFER, word(from), word(to)], data: `0x${w(value)}` });

export const APPROVAL = '0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925';
export const APPROVAL_FOR_ALL = '0x17307eab39ab6107e8899845ad3d59bd9653f200f220920489ca2b5937696c31';
export const PERMIT2_APPROVAL = '0xda9fa7c1b00402c17d0161b249b1ab8bbec047c5a52207b9c112deffd817036b';
export const PERMIT2_PERMIT = '0xc6a377bfc4eb120024a8ac08eef205be16b817020812c73223e81d1bdb9708ec';
export const PERMIT2 = '0x000000000022d473030f116ddee9f6b43ac78ba3';

/** An ERC-20 Approval(owner, spender, value) log. */
export const approvalLog = (token: string, owner: string, spender: string, value: bigint): Log => ({ address: token, topics: [APPROVAL, word(owner), word(spender)], data: `0x${w(value)}` });
/** ApprovalForAll(owner, operator, approved). */
export const operatorLog = (collection: string, owner: string, operator: string, approved = true): Log => ({ address: collection, topics: [APPROVAL_FOR_ALL, word(owner), word(operator)], data: `0x${w(approved ? 1n : 0n)}` });
/** Permit2's Approval(owner, token, spender, amount, expiration) (or `Permit`, with a nonce), from `at` (Permit2 by default). */
export const permit2Log = (owner: string, token: string, spender: string, amount: bigint, expiration: bigint, kind: 'approval' | 'permit' = 'approval', at = PERMIT2): Log => ({
  address: at,
  topics: [kind === 'approval' ? PERMIT2_APPROVAL : PERMIT2_PERMIT, word(owner), word(token), word(spender)],
  data: `0x${w(amount)}${w(expiration)}${kind === 'permit' ? w(0n) : ''}`,
});

/** The world's key for a permission (lowercase addresses). */
export const permKey = (kind: 'allowance' | 'operator' | 'permit2', contract: string, who: string): string => `${kind}:${contract.toLowerCase()}:${who.toLowerCase()}`;

// ---- D976 phase 4: collectibles ----
export const TRANSFER_SINGLE = '0xc3d58168c5ae7397731d063d5bbf3d657854427343f4c083240f7aacaa2d0f62';
export const TRANSFER_BATCH = '0x4a39dc06d4c0dbc64b70af90fd698a233a518aa5d07e595d983b8c0526c8f7fb';
export const ZERO = '0x0000000000000000000000000000000000000000';

/**
 * The world's key for an item read: an ERC-721 item's `ownerOf(id)` ('owner'), the user's ERC-1155 `balanceOf(user, id)`
 * ('held'), an ERC-721 item's `getApproved(id)` ('approved').
 */
export const itemReadKey = (kind: 'owner' | 'held' | 'approved', collection: string, id: bigint): string => `${kind}:${collection.toLowerCase()}:${id}`;
/** An address as an answer word. */
export const addressAnswer = (a: string): bigint => BigInt(a);

/** ERC-721's Transfer(from, to, id): 4 topics, no data. */
export const nftTransferLog = (collection: string, from: string, to: string, id: bigint): Log => ({ address: collection, topics: [TRANSFER, word(from), word(to), `0x${w(id)}`], data: '0x' });
/** ERC-721's Approval(owner, approved, id): 4 topics, no data. */
export const nftApprovalLog = (collection: string, owner: string, approved: string, id: bigint): Log => ({ address: collection, topics: [APPROVAL, word(owner), word(approved), `0x${w(id)}`], data: '0x' });
/** ERC-1155's TransferSingle(operator, from, to, id, value). */
export const transferSingleLog = (collection: string, operator: string, from: string, to: string, id: bigint, value: bigint): Log => ({
  address: collection,
  topics: [TRANSFER_SINGLE, word(operator), word(from), word(to)],
  data: `0x${w(id)}${w(value)}`,
});
/** ERC-1155's TransferBatch(operator, from, to, ids, values), canonically encoded (or `data` as given). */
export const transferBatchLog = (collection: string, operator: string, from: string, to: string, ids: readonly bigint[], values: readonly bigint[], data?: string): Log => ({
  address: collection,
  topics: [TRANSFER_BATCH, word(operator), word(from), word(to)],
  data: data ?? batchData(ids, values),
});
/** abi.encode(uint256[] ids, uint256[] values). */
export const batchData = (ids: readonly bigint[], values: readonly bigint[]): string =>
  `0x${w(0x40n)}${w(BigInt(0x60 + 32 * ids.length))}${w(BigInt(ids.length))}${ids.map(w).join('')}${w(BigInt(values.length))}${values.map(w).join('')}`;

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
    ...(h.l1BlockNumber === undefined ? {} : { l1BlockNumber: q(h.l1BlockNumber) }),
    ...(h.slotNumber === undefined ? {} : { slotNumber: q(h.slotNumber) }),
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
  // Sepolia's blocks have slot numbers.
  const slotted = (h: Header): Header => (world.chainId === SEPOLIA_CHAIN && h.slotNumber === undefined ? { ...h, slotNumber: sepoliaSlot(h.number) } : h);
  if (req.method === 'eth_getBlockByNumber') {
    const tag = req.params[0] as string;
    const h = world.headers.get(tag === 'latest' ? world.latest : BigInt(tag));
    return reply(h ? headerJson(slotted(h)) : null);
  }
  if (req.method === 'eth_getBalance') return reply(q(world.before.native ?? 0n));
  if (req.method !== 'eth_simulateV1') return error(-32601, 'Method not found');
  if (world.user.kind === 'error') return error(world.user.code, world.user.message);
  const [payload, baseTag] = req.params as [{ blockStateCalls: { blockOverrides: Record<string, string>; calls: Record<string, string>[] }[] }, string];
  const base = world.headers.get(BigInt(baseTag));
  if (!base) return error(-32000, 'header not found');
  const nextSlot = world.chainId === SEPOLIA_CHAIN ? (slotted(base).slotNumber as bigint) + 1n : undefined;
  const block = payload.blockStateCalls[0] as { blockOverrides: Record<string, string>; stateOverrides: Record<string, { code?: string }>; calls: Record<string, string>[] };
  const o = block.blockOverrides;
  const baseFee = BigInt(o.baseFeePerGas as string);
  const [r0, user, r2] = block.calls as [Record<string, string>, Record<string, string>, Record<string, string>];
  // The reader's queries: 7 words each after the user's (reader.ts): contract, selector, sizes, 3 argument words.
  const words = (r0.input as string).slice(2 + 64).match(/.{64}/gu) ?? [];
  const addr = (x: string | undefined) => `0x${(x ?? '').slice(24)}`;
  const queries = Array.from({ length: words.length / 7 }, (_, k) => {
    const [contract, selector, , , a1, a2, a3] = words.slice(7 * k, 7 * k + 7);
    const sel = (selector ?? '').slice(0, 8);
    // The engine's own contract, placed by this request: SLOTNUM PUSH1 0 MSTORE PUSH1 32 PUSH1 0 RETURN.
    if (block.stateOverrides[addr(contract)]?.code === '0x4b60005260206000f3') return { kind: 'slot' as const };
    if (sel === '70a08231') return { kind: 'balance' as const, token: addr(contract) };
    // Phase 4: ownerOf(id), balanceOf(user, id), getApproved(id).
    if (sel === '6352211e') return { kind: 'perm' as const, key: itemReadKey('owner', addr(contract), BigInt(`0x${a1}`)), n: 1 };
    if (sel === '00fdd58e') return { kind: 'perm' as const, key: itemReadKey('held', addr(contract), BigInt(`0x${a2}`)), n: 1 };
    if (sel === '081812fc') return { kind: 'perm' as const, key: itemReadKey('approved', addr(contract), BigInt(`0x${a1}`)), n: 1 };
    if (sel === 'dd62ed3e') return { kind: 'perm' as const, key: permKey('allowance', addr(contract), addr(a2)), n: 1 };
    if (sel === 'e985e9c5') return { kind: 'perm' as const, key: permKey('operator', addr(contract), addr(a2)), n: 1 };
    if (sel === '927da105') return { kind: 'perm' as const, key: permKey('permit2', addr(a2), addr(a3)), n: 3 };
    throw new Error(`fake node: unknown read ${sel}`);
  });
  const price = user.gasPrice !== undefined ? BigInt(user.gasPrice) : (() => {
    const tip = baseFee + BigInt(user.maxPriorityFeePerGas as string);
    const cap = BigInt(user.maxFeePerGas as string);
    return tip < cap ? tip : cap;
  })();
  const ok = world.user.kind === 'ok';
  const sonic = world.family === 'sonic';
  // Sonic: a call is charged its real use plus a tenth of what it left unused; elsewhere its real use.
  const charged = (used: bigint, limit: bigint): bigint => (sonic ? used + (limit - used) / 10n : used);
  const userGas = charged(world.user.gasUsed, BigInt(user.gas as string));
  const fee = userGas * price;
  // Sonic ignores the `time` override (unless the test says this node honours it): always the base block's + 12.
  const time = sonic && !(world.honoursTime === true && o.time !== undefined) ? base.timestamp + 12n : BigInt(o.time as string);
  const bal = (k: string, after: boolean) => (world.before[k] ?? 0n) + (after && ok ? (world.change[k] ?? 0n) : 0n) - (after && k === 'native' ? fee : 0n);
  const arbitrum = world.family === 'arbitrum';
  const headerWords = (after: boolean): string[] => {
    const words = [
      w(BigInt(world.chainId)),
      base.hash.slice(2),
      // Nitro: NUMBER is the L1 block number, which the simulated block keeps from the base block.
      arbitrum ? w(base.l1BlockNumber ?? 0n) : w(BigInt(o.number as string)),
      w(time),
      w(baseFee),
      word(o.feeRecipient as string).slice(2),
      // Nitro ignores a prevRandao override: PREVRANDAO is 1.
      arbitrum ? w(1n) : (o.prevRandao as string).slice(2),
      w(BigInt(o.gasLimit as string)),
      // Nitro: word 8 is ArbSys.arbBlockNumber(), the simulated block's number.
      arbitrum ? w(BigInt(o.number as string)) : w(world.blobBaseFee),
      w(bal('native', after)),
    ];
    world.readingWords?.(words, after);
    return words;
  };
  const reading = (after: boolean) =>
    '0x' +
    [
      ...headerWords(after),
      ...queries.flatMap((qy) => {
        if (qy.kind === 'slot') {
          const v = (world.slotnum === undefined ? nextSlot : after ? world.slotnum.after : world.slotnum.before) ?? null;
          return v === null ? [w(0n), w(0n), w(0n), w(0n)] : [w(1n), w(v), w(0n), w(0n)];
        }
        if (qy.kind === 'balance') return qy.token === SYSTEM || world.unreadable.has(qy.token) ? [w(0n), w(0n), w(0n), w(0n)] : [w(1n), w(bal(qy.token, after)), w(0n), w(0n)];
        const p = world.perms.get(qy.key);
        if (!p) return [w(0n), w(0n), w(0n), w(0n)];
        const v = after && ok ? p.after : p.before;
        if (v === null) return [w(0n), w(0n), w(0n), w(0n)];
        return [w(1n), ...[0, 1, 2].map((i) => w(i < qy.n ? (v[i] ?? 0n) : 0n))];
      }),
    ].join('');
  const readGas = q(charged(30_000n, BigInt(r0.gas as string)));
  const readCall = (after: boolean) => ({ returnData: reading(after), logs: [], gasUsed: readGas, status: '0x1', ...(world.dialect === 'geth' ? { maxUsedGas: '0x7530' } : {}) });
  let userResult: Json;
  if (world.user.kind === 'ok') {
    userResult = {
      returnData: '0x',
      logs: world.user.logs.map((l, i) => ({ ...l, blockNumber: o.number, logIndex: q(i), transactionIndex: '0x1', removed: false })),
      gasUsed: q(userGas),
      status: '0x1',
    };
  } else {
    const code = world.dialect === 'geth' ? (/out of gas/u.test(world.user.message) ? -32015 : 3) : -3200;
    userResult = { returnData: world.user.returnData, logs: [], gasUsed: q(userGas), status: '0x0', error: { code, message: world.user.message } };
  }
  void r2;
  return reply([
    {
      ...headerJson({ number: BigInt(o.number as string), hash: `0x${'ab'.repeat(32)}`, timestamp: time, gasLimit: BigInt(o.gasLimit as string), miner: o.feeRecipient as string, baseFee, ...(nextSlot === undefined ? {} : { slotNumber: nextSlot }) }),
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
