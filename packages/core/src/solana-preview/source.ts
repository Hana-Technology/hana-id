// The test run on two providers (D1104): per provider, one call after another and SOLANA_PROVIDER_SPACING_MS apart,
// start to start (OnFinality's keyless endpoint allows one request in each clock second, the browser's CORS preflight
// included, and answers a second one with 429), the two providers side by side. A call that fails on the way (an HTTP
// error such as 429, a refusal, a fetch the browser blocked, as when a preflight took the second's one request) is
// tried once more after the spacing; a malformed or unsupported answer is not. Per provider:
//
//   1. getGenesisHash, on every run (not again on the agreement's retry within it): it must be the asked network's
//      (`network`, required: SOLANA_GENESIS_HASH_OF), else that provider is unavailable (`chain`) and
//      Approve's re-check won't run on it until a run proves it again;
//   2. getMultipleAccounts of the watched accounts (the user, the recipient) at `confirmed`, base64;
//   3. simulateTransaction of the unsigned send (an all-zero signature): sigVerify false, replaceRecentBlockhash false
//      (so a blockhash the cluster doesn't know fails the run: a second check of the network, for free), `confirmed`,
//      the same watched accounts back, and the minimum slot of step 2's answer.
//
// The two readings go through agreeSolanaReads; on "retry" both providers read steps 2 and 3 once more at the later
// slot. Approve's re-check is one simulateTransaction per provider. Nothing here is sent to the network, signed or kept;
// the only data leaving the browser is the two addresses and the unsigned transaction (D1095 point 5).
//
// A Sodax deposit's check (deposit-check.ts; the approval window's) runs the same way: genesis every time, the watched accounts,
// then the unsigned run with its inner instructions asked for (`innerInstructions: true`), on mainnet only.
//
// D1173: the staff mainnet demo's test run may rest on one provider (PublicNode). Only with `oneProvider: true` and
// `network: 'mainnet'` (the window passes it only in a demo build): its one reading stands for both sides of the same
// agreement (agreeSolanaReads(a, a), agreeTokenReads(…, a, a, …)), so every shape, slot and exact-change rule still
// applies, but nothing compares it with a second company. The accepted risk is D1173 point 2's.
import { base64Encode } from '../bytes.ts';
import { AnswerTooLarge } from '../evm-preview/parse.ts';
import type { PreviewTransport } from '../evm-preview/types.ts';
import { SOLANA_GENESIS_HASH_OF, type SolanaCheckNetwork, decodeSolanaMessage, isSolanaCheckNetwork, encodeSolanaTransaction, solanaPlainTransfer } from '../solana/codec.ts';
import { base58 } from '@scure/base';
import { agreeSolanaReads } from './agree.ts';
import { type SolanaDepositCheck, type SolanaDepositCheckRequest, type SolanaDepositProviderRead, agreeDepositReads, parseDepositSimulation, solanaDepositKeys, solanaDepositWatched } from './deposit-check.ts';
import { SolanaReadError, parseAccounts, parseSimulation, rpcResult } from './parse.ts';
import { agreeTokenReads, tokenKeyIndex, tokenWatched } from './token-check.ts';
import { SOLANA_RENT_SYSVAR, parseTokenSimulation } from './token-parse.ts';
import { type SolanaTokenSend, readTokenSend } from './token-seam.ts';
import type { SolanaProviderRead, SolanaRecheck, SolanaSimulation, SolanaTestRun, SolanaTestRunRequest, SolanaTokenCheck, SolanaTokenCheckRequest, SolanaTokenProviderRead, SolanaUnavailableWhy } from './types.ts';

/**
 * The least time between the starts of two calls to one provider: over a second, so two calls can't land in the same
 * clock second at a provider that counts per second even when the first one's trip is slow and the second's fast.
 */
export const SOLANA_PROVIDER_SPACING_MS = 1_200;
/** The commitment every read and run is at. */
export const SOLANA_TEST_RUN_COMMITMENT = 'confirmed';

export interface SolanaTestRunSourceOptions {
  /**
   * The two providers (two companies outside `local*` envs: the manifest's rule), or one with `oneProvider` (D1173).
   */
  readonly endpoints: readonly [PreviewTransport, PreviewTransport] | readonly [PreviewTransport];
  /**
   * D1173: the staff mainnet demo's one provider. Exactly `true`, with `network: 'mainnet'` and one endpoint; anything
   * else with one endpoint throws, and with two it must be absent (two always agree as two).
   */
  readonly oneProvider?: boolean;
  /**
   * The network both providers must prove they are on (their genesis hash, SOLANA_GENESIS_HASH_OF); required, no default (M3c).
   * Anything else throws at once. A check only: what may be signed is the port's and the signer's rule, not this.
   */
  readonly network: SolanaCheckNetwork;
  /** Default SOLANA_PROVIDER_SPACING_MS. */
  readonly spacingMs?: number;
  /** The clock (tests inject one). */
  readonly now?: () => number;
  /** Waits `ms`, or rejects when `signal` aborts (tests inject one). */
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

/**
 * The test run's source: the plain send's run and Approve's re-check, and (phase 3b) the token send's check, which
 * Approve waits for and which its re-check runs again whole. None ever rejects. One source per window, so each
 * provider's calls stay spaced across everything the window asks.
 */
export interface SolanaTestRunSource {
  /** For tests and diagnostics only, never shown. */
  readonly name: string;
  run(req: SolanaTestRunRequest, signal: AbortSignal): Promise<SolanaTestRun>;
  recheck(req: SolanaTestRunRequest, signal: AbortSignal): Promise<SolanaRecheck>;
  /**
   * Phase 3b (D1113): the token send's check on both providers. Per provider: getGenesisHash every time (D1109 point
   * 3: a check that gates signing asks it every run), getMultipleAccounts of the six watched accounts (the user, both
   * token accounts, the recipient, the mint, the Rent sysvar), then simulateTransaction of the unsigned send with the
   * first five back; then agreeTokenReads, with its one retry at the later slot.
   */
  tokenCheck(req: SolanaTokenCheckRequest, signal: AbortSignal): Promise<SolanaTokenCheck>;
}

/**
 * The Sodax deposit's check (deposit-check.ts), on the same providers and spacing. Per provider: getGenesisHash every
 * time, getMultipleAccounts of the watched accounts (the signer, the vault, the signer's token account for a token),
 * then simulateTransaction of the unsigned deposit with the same accounts back and its inner instructions; then
 * agreeDepositReads, with its one retry at the later slot. Approve's re-check runs it again whole (sameDepositCheck).
 * Never rejects. The approval window's held check of a Sodax deposit (preview/solana-deposit-check.ts) asks it.
 */
export interface SolanaDepositCheckSource {
  depositCheck(req: SolanaDepositCheckRequest, signal: AbortSignal): Promise<SolanaDepositCheck>;
}

const defaultSleep = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new Error('aborted'));
    const t = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(new Error('aborted'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });

interface Endpoint {
  readonly t: PreviewTransport;
  /** When the last call to it started (null: none yet). */
  lastStart: number | null;
  /** Its genesis hash was the asked network's on the latest run (cleared while asking and on any mismatch). */
  proved: boolean;
  /** The previous call's end: calls to one provider never overlap. */
  tail: Promise<void>;
}

/**
 * Why a failed call is unavailable: the caller's abort, an answer over the transport's cap, a rate limit, an answer
 * refused, or anything else on the way.
 */
function whyOf(e: unknown, signal: AbortSignal): SolanaUnavailableWhy {
  if (signal.aborted) return 'timeout';
  if (e instanceof SolanaReadError) return e.why;
  if (e instanceof AnswerTooLarge) return 'too_large';
  const m = e instanceof Error ? e.message : '';
  if (m === 'HTTP 429') return 'refused';
  return 'network';
}

/**
 * Whether a failed call is worth one more try: a refusal (a rate limit: HTTP 429, JSON-RPC -32029) or a failure on the
 * way (an HTTP error, a fetch the browser blocked); never an answer out of shape, an unsupported call, a lagging node
 * or one too large.
 */
function retriable(e: unknown): boolean {
  if (e instanceof SolanaReadError) return e.why === 'refused';
  return !(e instanceof AnswerTooLarge);
}

/** A plain send's account keys (the user, the recipient, the System Program): one pre-balance each. */
const SOLANA_PLAIN_SEND_KEYS = 3;

/** The unsigned wire transaction (one all-zero signature slot) for `req`, base64; null when it isn't the plain send it says. */
function wireOf(req: SolanaTestRunRequest): string | null {
  try {
    const checked = solanaPlainTransfer(decodeSolanaMessage(req.messageBytes), req.transfer.from);
    if (!checked.ok || checked.transfer.to !== req.transfer.to || checked.transfer.lamports !== req.transfer.lamports || checked.transfer.recentBlockhash !== req.transfer.recentBlockhash) return null;
    return base64Encode(encodeSolanaTransaction([new Uint8Array(64)], req.messageBytes));
  } catch {
    return null;
  }
}

/** A token send's watched accounts after the run: the first five (the Rent sysvar is read before only). */
const TOKEN_WATCHED_AFTER = 5;

/**
 * The unsigned wire transaction and the message's keys for a token check, or null when the bytes aren't exactly the
 * token send the request names (core's own rule, solana/token.ts, read again here: the request is never trusted).
 */
function tokenWireOf(req: SolanaTokenCheckRequest, network: SolanaCheckNetwork): { wire: string; keys: string[] } | null {
  try {
    const message = decodeSolanaMessage(req.messageBytes);
    const send = readTokenSend(message, req.send.from, network);
    if (send === null || !sameSend(send, req.send)) return null;
    const keys = message.accountKeys.map((k) => base58.encode(k));
    if (tokenKeyIndex(send, keys) === null) return null;
    return { wire: base64Encode(encodeSolanaTransaction([new Uint8Array(64)], req.messageBytes)), keys };
  } catch {
    return null;
  }
}

/** Every field of two token sends the same. */
const sameSend = (a: SolanaTokenSend, b: SolanaTokenSend): boolean => (Object.keys(a) as (keyof SolanaTokenSend)[]).every((k) => a[k] === b[k]) && Object.keys(a).length === Object.keys(b).length;

/** The test run on two providers (on one in the staff mainnet demo only, D1173). */
export function solanaTestRunSource(o: SolanaTestRunSourceOptions): SolanaTestRunSource & SolanaDepositCheckSource {
  const network = o.network;
  if (!isSolanaCheckNetwork(network)) throw new TypeError('solana-preview: network must be devnet or mainnet');
  const count: number = o.endpoints.length;
  const single = count === 1;
  if (single) {
    if (o.oneProvider !== true || network !== 'mainnet') throw new TypeError('solana-preview: one endpoint only for the staff mainnet demo (oneProvider, mainnet; D1173)');
  } else if (count !== 2) {
    throw new TypeError('solana-preview: two endpoints');
  } else if (o.oneProvider !== undefined) {
    throw new TypeError('solana-preview: oneProvider is for one endpoint only');
  }
  const ta = o.endpoints[0];
  const tb = single ? ta : (o.endpoints[1] as PreviewTransport);
  if (!single && ta.name === tb.name) throw new TypeError('solana-preview: the two endpoints must be different');
  const genesisHash = SOLANA_GENESIS_HASH_OF[network];
  const spacing = o.spacingMs ?? SOLANA_PROVIDER_SPACING_MS;
  const now = o.now ?? (() => Date.now());
  const sleep = o.sleep ?? defaultSleep;
  const endpoints: Endpoint[] = o.endpoints.map((t) => ({ t, lastStart: null, proved: false, tail: Promise.resolve() }));
  let nextId = 1;

  /**
   * One call: after the provider's previous one has ended and at least `spacing` after it started. A failure on the way
   * (retriable) is tried once more, spaced the same; the second failure is the answer.
   */
  async function call(ep: Endpoint, method: string, params: unknown[], signal: AbortSignal): Promise<unknown> {
    const prev = ep.tail;
    let release = () => undefined as void;
    ep.tail = new Promise<void>((r) => {
      release = r;
    });
    try {
      await prev;
      for (let attempt = 0; ; attempt++) {
        if (signal.aborted) throw new Error('aborted');
        if (ep.lastStart !== null) {
          const wait = ep.lastStart + spacing - now();
          if (wait > 0) await sleep(wait, signal);
        }
        ep.lastStart = now();
        const id = nextId++;
        try {
          return rpcResult(await ep.t.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }), signal), id);
        } catch (e) {
          if (signal.aborted || attempt > 0 || !retriable(e)) throw e;
        }
      }
    } finally {
      release();
    }
  }

  const simulateParams = (wire: string, watched: readonly string[], minContextSlot: number | null, innerInstructions = false) => [
    wire,
    {
      encoding: 'base64',
      ...(innerInstructions ? { innerInstructions: true } : {}),
      sigVerify: false,
      replaceRecentBlockhash: false,
      commitment: SOLANA_TEST_RUN_COMMITMENT,
      ...(minContextSlot === null ? {} : { minContextSlot }),
      accounts: { encoding: 'base64', addresses: watched },
    },
  ];

  async function read(ep: Endpoint, wire: string, watched: readonly string[], minContextSlot: number | null, prove: boolean, signal: AbortSignal): Promise<SolanaProviderRead> {
    try {
      if (prove) {
        ep.proved = false;
        const genesis = await call(ep, 'getGenesisHash', [], signal);
        if (genesis !== genesisHash) return { kind: 'unavailable', why: 'chain' };
        ep.proved = true;
      }
      const before = parseAccounts(await call(ep, 'getMultipleAccounts', [watched, { commitment: SOLANA_TEST_RUN_COMMITMENT, encoding: 'base64', ...(minContextSlot === null ? {} : { minContextSlot }) }], signal), watched.length);
      const sim = parseSimulation(await call(ep, 'simulateTransaction', simulateParams(wire, watched, Math.max(before.slot, minContextSlot ?? 0)), signal), watched.length, SOLANA_PLAIN_SEND_KEYS);
      if (sim.slot < before.slot) return { kind: 'unavailable', why: 'malformed' };
      return { kind: 'read', beforeSlot: before.slot, slot: sim.slot, before: before.accounts, simulation: sim.simulation };
    } catch (e) {
      return { kind: 'unavailable', why: whyOf(e, signal) };
    }
  }

  /** One provider's reading of a token send: genesis every time, the six accounts, then the run. */
  async function tokenRead(ep: Endpoint, wire: string, keys: number, watched: readonly string[], minContextSlot: number | null, signal: AbortSignal): Promise<SolanaTokenProviderRead> {
    try {
      const genesis = await call(ep, 'getGenesisHash', [], signal);
      if (genesis !== genesisHash) {
        ep.proved = false;
        return { kind: 'unavailable', why: 'chain' };
      }
      const before = parseAccounts(await call(ep, 'getMultipleAccounts', [watched, { commitment: SOLANA_TEST_RUN_COMMITMENT, encoding: 'base64', ...(minContextSlot === null ? {} : { minContextSlot }) }], signal), watched.length);
      const back = watched.slice(0, TOKEN_WATCHED_AFTER);
      const sim = parseTokenSimulation(await call(ep, 'simulateTransaction', simulateParams(wire, back, Math.max(before.slot, minContextSlot ?? 0)), signal), back.length, keys);
      if (sim.slot < before.slot) return { kind: 'unavailable', why: 'malformed' };
      return { kind: 'read', beforeSlot: before.slot, slot: sim.slot, before: before.accounts, simulation: sim.simulation };
    } catch (e) {
      return { kind: 'unavailable', why: whyOf(e, signal) };
    }
  }

  /** One provider's reading of a deposit: genesis every time, the watched accounts, then the run with its inner instructions. */
  async function depositRead(ep: Endpoint, wire: string, keys: readonly string[], outer: number, watched: readonly string[], minContextSlot: number | null, signal: AbortSignal): Promise<SolanaDepositProviderRead> {
    try {
      const genesis = await call(ep, 'getGenesisHash', [], signal);
      if (genesis !== genesisHash) {
        ep.proved = false;
        return { kind: 'unavailable', why: 'chain' };
      }
      const before = parseAccounts(await call(ep, 'getMultipleAccounts', [watched, { commitment: SOLANA_TEST_RUN_COMMITMENT, encoding: 'base64', ...(minContextSlot === null ? {} : { minContextSlot }) }], signal), watched.length);
      const sim = parseDepositSimulation(await call(ep, 'simulateTransaction', simulateParams(wire, watched, Math.max(before.slot, minContextSlot ?? 0), true), signal), watched.length, keys, outer);
      if (sim.slot < before.slot) return { kind: 'unavailable', why: 'malformed' };
      return { kind: 'read', beforeSlot: before.slot, slot: sim.slot, before: before.accounts, simulation: sim.simulation };
    } catch (e) {
      return { kind: 'unavailable', why: whyOf(e, signal) };
    }
  }

  async function simulateOnly(ep: Endpoint, wire: string, watched: readonly string[], signal: AbortSignal): Promise<SolanaSimulation | null> {
    try {
      if (!ep.proved) return null;
      return parseSimulation(await call(ep, 'simulateTransaction', simulateParams(wire, watched, null), signal), watched.length, SOLANA_PLAIN_SEND_KEYS).simulation;
    } catch {
      return null;
    }
  }

  return {
    name: single ? `one(${ta.name})` : `agree(${ta.name}, ${tb.name})`,
    async run(req, signal) {
      const wire = wireOf(req);
      if (wire === null) return { kind: 'unavailable', why: 'unsupported' };
      const watched = [req.transfer.from, req.transfer.to];
      // One provider (D1173): its reading stands on both sides.
      const both = async (min: number | null, prove: boolean) => {
        const reads = await Promise.all(endpoints.map((ep) => read(ep, wire, watched, min, prove, signal)));
        return single ? [reads[0], reads[0]] : reads;
      };
      try {
        const [a, b] = (await both(null, true)) as [SolanaProviderRead, SolanaProviderRead];
        const first = agreeSolanaReads(a, b, false);
        if (first.kind !== 'retry') return first;
        const [c, d] = (await both(first.minContextSlot, false)) as [SolanaProviderRead, SolanaProviderRead];
        const second = agreeSolanaReads(c, d, true);
        return second.kind === 'retry' ? { kind: 'disagree' } : second;
      } catch {
        return { kind: 'unavailable', why: 'network' };
      }
    },
    async tokenCheck(req, signal) {
      const w = tokenWireOf(req, network);
      if (w === null) return { kind: 'unavailable', why: 'unsupported' };
      const watched = tokenWatched(req.send, SOLANA_RENT_SYSVAR);
      const both = async (min: number | null) => {
        const reads = await Promise.all(endpoints.map((ep) => tokenRead(ep, w.wire, w.keys.length, watched, min, signal)));
        return single ? [reads[0], reads[0]] : reads;
      };
      try {
        const [a, b] = (await both(null)) as [SolanaTokenProviderRead, SolanaTokenProviderRead];
        const first = agreeTokenReads(req.send, w.keys, a, b, false);
        if (first.kind !== 'retry') return first;
        const [c, d] = (await both(first.minContextSlot)) as [SolanaTokenProviderRead, SolanaTokenProviderRead];
        const second = agreeTokenReads(req.send, w.keys, c, d, true);
        return second.kind === 'retry' ? { kind: 'disagree' } : second;
      } catch {
        return { kind: 'unavailable', why: 'network' };
      }
    },
    async depositCheck(req, signal) {
      // Sodax deposits are on mainnet only: a source for another network has none to check.
      if (network !== 'mainnet') return { kind: 'unavailable', why: 'unsupported' };
      let wire: string;
      let keys: string[] | null;
      let outer: number;
      try {
        const message = decodeSolanaMessage(req.messageBytes);
        keys = solanaDepositKeys(req, message);
        outer = message.instructions.length;
        wire = base64Encode(encodeSolanaTransaction([new Uint8Array(64)], req.messageBytes));
      } catch {
        keys = null;
        outer = 0;
        wire = '';
      }
      if (keys === null) return { kind: 'unavailable', why: 'unsupported' };
      const k = keys;
      const watched = solanaDepositWatched(req.expected);
      const both = async (min: number | null) => {
        const reads = await Promise.all(endpoints.map((ep) => depositRead(ep, wire, k, outer, watched, min, signal)));
        return single ? [reads[0], reads[0]] : reads;
      };
      try {
        const [a, b] = (await both(null)) as [SolanaDepositProviderRead, SolanaDepositProviderRead];
        const first = agreeDepositReads(req, k, a, b, false);
        if (first.kind !== 'retry') return first;
        const [c, d] = (await both(first.minContextSlot)) as [SolanaDepositProviderRead, SolanaDepositProviderRead];
        const second = agreeDepositReads(req, k, c, d, true);
        return second.kind === 'retry' ? { kind: 'disagree' } : second;
      } catch {
        return { kind: 'unavailable', why: 'network' };
      }
    },
    async recheck(req, signal) {
      const wire = wireOf(req);
      if (wire === null) return 'cannot';
      const watched = [req.transfer.from, req.transfer.to];
      try {
        const sims = await Promise.all(endpoints.map((ep) => simulateOnly(ep, wire, watched, signal)));
        const a = sims[0];
        const b = single ? a : sims[1];
        if (!a || !b) return 'cannot';
        if (!a.ok && !b.ok) return 'fails';
        return 'ok';
      } catch {
        return 'cannot';
      }
    },
  };
}
