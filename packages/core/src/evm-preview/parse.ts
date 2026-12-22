// Strict reading of provider answers. Anything that isn't exactly the expected shape is refused (`Malformed`), never
// repaired or guessed at. Values are read only from the fields named here; other fields (clients add their own) are
// ignored. JSON is read by the decoders' strict parser (duplicate keys refused, numbers kept exact).
import { JsonNumber, isJsonObject, parseStrictJson, type StrictJson, type StrictJsonObject } from '../decode/json.ts';
import { type ChainFamily, MAX_ANSWER_BYTES } from './limits.ts';

/** A provider answer that breaks the rules. Internal: the engine turns it into an `unavailable` run. */
export class Malformed extends Error {
  constructor(what: string) {
    super(`malformed provider answer: ${what}`);
  }
}

const bad = (what: string): never => {
  throw new Malformed(what);
};

/**
 * An answer over MAX_ANSWER_BYTES (the transport's cap, or this parser's). Kept apart from other malformed answers
 * because the user's call can cause it (logs or return data large enough): when both providers' answers to a round are
 * too large, the transaction itself stopped the run (source.ts).
 */
export class AnswerTooLarge extends Malformed {
  constructor() {
    super('answer too large');
  }
}

const QUANTITY = /^0x(?:0|[1-9a-fA-F][0-9a-fA-F]{0,63})$/u;
const DATA = /^0x(?:[0-9a-fA-F]{2})*$/u;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/u;
const HASH = /^0x[0-9a-fA-F]{64}$/u;

/** A JSON-RPC quantity: `0x`, no leading zeros, at most 256 bits. */
export function quantity(v: StrictJson | undefined, what: string): bigint {
  return typeof v === 'string' && QUANTITY.test(v) ? BigInt(v) : bad(what);
}

/** Bytes as `0x` + even-length hex (lowercased). */
export function data(v: StrictJson | undefined, what: string): string {
  return typeof v === 'string' && DATA.test(v) ? v.toLowerCase() : bad(what);
}

/** A 20-byte address (lowercased). */
export function address(v: StrictJson | undefined, what: string): string {
  return typeof v === 'string' && ADDRESS.test(v) ? v.toLowerCase() : bad(what);
}

/** A 32-byte hash or word (lowercased). */
export function hash32(v: StrictJson | undefined, what: string): string {
  return typeof v === 'string' && HASH.test(v) ? v.toLowerCase() : bad(what);
}

const object = (v: StrictJson | undefined, what: string): StrictJsonObject => (isJsonObject(v) ? v : bad(what));
const array = (v: StrictJson | undefined, what: string): StrictJson[] => (Array.isArray(v) ? v : bad(what));

/** UTF-8 byte length of a string, without allocating it. */
export function utf8Bytes(text: string): number {
  let n = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < text.length) {
      n += 4;
      i++;
    } else n += 3;
  }
  return n;
}

/** A JSON-RPC error answer: the provider's code (its message is kept for classification only, never shown). */
export interface RpcError {
  readonly code: number;
  readonly message: string;
}

/**
 * Reads one JSON-RPC 2.0 answer to the request with id `id`: exactly `jsonrpc`, `id` and one of `result` or `error`.
 * Throws Malformed for anything else, including an answer over MAX_ANSWER_BYTES.
 */
export function parseEnvelope(text: string, id: number): { readonly result: StrictJson } | { readonly error: RpcError } {
  if (typeof text !== 'string') return bad('size');
  if (utf8Bytes(text) > MAX_ANSWER_BYTES) throw new AnswerTooLarge();
  let json: StrictJson;
  try {
    json = parseStrictJson(text);
  } catch {
    return bad('json');
  }
  const o = object(json, 'envelope');
  const keys = Object.keys(o);
  if (keys.some((k) => !['jsonrpc', 'id', 'result', 'error'].includes(k)) || o.jsonrpc !== '2.0') return bad('envelope');
  if (!(o.id instanceof JsonNumber) || o.id.raw !== String(id)) return bad('id');
  const hasResult = Object.hasOwn(o, 'result');
  const hasError = Object.hasOwn(o, 'error');
  if (hasResult === hasError) return bad('result or error');
  if (hasResult) return { result: o.result as StrictJson };
  const e = object(o.error, 'error');
  if (!(e.code instanceof JsonNumber) || !/^-?[0-9]{1,6}$/u.test(e.code.raw) || typeof e.message !== 'string') return bad('error');
  return { error: { code: Number(e.code.raw), message: e.message.slice(0, 500) } };
}

/** The base block's fields the run uses. */
export interface BlockHeader {
  readonly number: bigint;
  readonly hash: string;
  readonly timestamp: bigint;
  readonly gasLimit: bigint;
  /** The fee recipient, lowercase. */
  readonly miner: string;
  readonly baseFee: bigint;
  /**
   * On an Arbitrum chain only: the L1 block number the block was made at (Nitro's `l1BlockNumber`), what NUMBER reads
   * inside the EVM there. Absent on every other chain (the field isn't read).
   */
  readonly l1BlockNumber?: bigint;
  /** The block's slot number (EIP-7843), where the chain has it and the provider reports it (`slotNumber`). */
  readonly slotNumber?: bigint;
}

/** A block's `slotNumber`, or nothing when it is absent or null: the blocks of most chains have none. Anything else unreadable is refused. */
const slotOf = (v: StrictJson | undefined, what: string): { readonly slotNumber?: bigint } => (v === undefined || v === null ? {} : { slotNumber: quantity(v, what) });

/**
 * Reads an `eth_getBlockByNumber` result. A missing block (null) or a block with no base fee is refused, and on an
 * Arbitrum chain one without `l1BlockNumber`.
 */
export function parseHeader(result: StrictJson, family: ChainFamily = 'ethereum'): BlockHeader {
  const o = object(result, 'block');
  return {
    number: quantity(o.number, 'block number'),
    hash: hash32(o.hash, 'block hash'),
    timestamp: quantity(o.timestamp, 'block timestamp'),
    gasLimit: quantity(o.gasLimit, 'block gas limit'),
    miner: address(o.miner, 'block miner'),
    baseFee: quantity(o.baseFeePerGas, 'block base fee'),
    ...(family === 'arbitrum' ? { l1BlockNumber: quantity(o.l1BlockNumber, 'block l1BlockNumber') } : {}),
    ...slotOf(o.slotNumber, 'block slot number'),
  };
}

/** One log of a simulated call. */
export interface SimLog {
  /** Lowercase. */
  readonly address: string;
  /** Lowercase `0x` + 64 hex each, at most 4. */
  readonly topics: readonly string[];
  readonly data: string;
}

/** One simulated call's result. */
export interface SimCall {
  readonly ok: boolean;
  readonly returnData: string;
  readonly gasUsed: bigint;
  readonly logs: readonly SimLog[];
  /** The provider's error message for a failed call (classification only, never shown). */
  readonly errorMessage: string | null;
}

/** The simulated block's fields the engine checks against what it asked for. */
export interface SimBlock {
  readonly number: bigint;
  readonly timestamp: bigint;
  readonly gasLimit: bigint;
  readonly baseFee: bigint;
  readonly miner: string;
  /** As BlockHeader's: absent on a chain without it. */
  readonly slotNumber?: bigint;
  readonly calls: readonly SimCall[];
}

function parseLog(v: StrictJson): SimLog {
  const o = object(v, 'log');
  const topics = array(o.topics, 'log topics');
  if (topics.length > 4) return bad('log topics');
  return { address: address(o.address, 'log address'), topics: topics.map((t) => hash32(t, 'log topic')), data: data(o.data, 'log data') };
}

function parseCall(v: StrictJson, gasLimit: bigint): SimCall {
  const o = object(v, 'call');
  const status = o.status;
  if (status !== '0x1' && status !== '0x0') return bad('call status');
  const gasUsed = quantity(o.gasUsed, 'call gas used');
  if (gasUsed > gasLimit) return bad('call gas used');
  const logs = array(o.logs, 'call logs').map(parseLog);
  const returnData = data(o.returnData, 'call return data');
  let errorMessage: string | null = null;
  if (status === '0x1') {
    if (Object.hasOwn(o, 'error') && o.error !== null) return bad('error on a successful call');
  } else {
    // A failed call's logs are reverted: none may be reported.
    if (logs.length > 0) return bad('logs on a failed call');
    if (Object.hasOwn(o, 'error') && o.error !== null) {
      const e = object(o.error, 'call error');
      errorMessage = typeof e.message === 'string' ? e.message.slice(0, 500) : bad('call error message');
    }
  }
  return { ok: status === '0x1', returnData, gasUsed, logs, errorMessage };
}

/**
 * Reads an `eth_simulateV1` result for one simulated block whose calls had the gas limits `gasLimits`, in order:
 * exactly one block with exactly that many calls.
 */
export function parseSimulation(result: StrictJson, gasLimits: readonly bigint[]): SimBlock {
  const blocks = array(result, 'blocks');
  if (blocks.length !== 1) return bad('block count');
  const b = object(blocks[0], 'block');
  const calls = array(b.calls, 'calls');
  if (calls.length !== gasLimits.length) return bad('call count');
  return {
    number: quantity(b.number, 'simulated number'),
    timestamp: quantity(b.timestamp, 'simulated timestamp'),
    gasLimit: quantity(b.gasLimit, 'simulated gas limit'),
    baseFee: quantity(b.baseFeePerGas, 'simulated base fee'),
    miner: address(b.miner, 'simulated miner'),
    ...slotOf(b.slotNumber, 'simulated slot number'),
    calls: calls.map((c, i) => parseCall(c, gasLimits[i] as bigint)),
  };
}
