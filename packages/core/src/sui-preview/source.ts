// The Sui test run on two providers (D1112 points 6 to 8): the two side by side, each provider's calls one after
// another (never overlapping; no spacing is needed: no limit was seen on Mysten's or Triton One's keyless endpoints,
// probed 2026-12-16). Per provider, per run:
//
//   1. GetServiceInfo: its chain identifier must be the asked network's (`network`, testnet by default:
//      SUI_CHAIN_IDENTIFIER_OF), else that provider is
//      unavailable (`chain`); its latest checkpoint is kept for the agreement rule;
//   2. SimulateTransaction of the unsigned bytes, checks enabled, `do_gas_selection` false (the node must not choose
//      other coins), asking only for what the run compares (SUI_SIMULATE_READ_MASK). A digest the provider gives must
//      be the bytes' own, else that answer is out of shape (it simulated something else).
//
// The two readings go through agreeSuiRuns; on "retry" both simulate once more, SUI_RETRY_DELAY_MS later. So each
// provider gets 2 calls per approval, at most 3. Approve's re-check is one simulation per provider. A transaction the
// node refuses before running it because an object it names is stale or missing (gRPC INVALID_ARGUMENT with one of
// Sui's own texts for that, SUI_OBJECT_REFUSALS) is that provider saying it fails; any other refusal, INVALID_ARGUMENT
// included (an empty or misshapen request gets it too), is that provider unavailable, so a node update that changes
// its refusals can only make the run silent, never turn every send amber. Nothing here is sent to the network, signed or kept; the only data leaving
// the browser is the unsigned transaction (which names the address; D1112 point 6).
//
// A token send's check (Sui phase 3b, tokenCheck): per provider, GetServiceInfo, the simulation, then GetObject of the
// recipient's address (NOT_FOUND: no object there, a wallet address; an object: tokens sent there are lost), so three
// calls; the agreement's one retry asks the simulation and the recipient again (five at most). The readings go through
// token-check.ts agreeSuiTokenReads. Approve's re-check is the whole check again. Only the unsigned bytes and the
// recipient's address leave the browser.
import { AnswerTooLarge } from '../evm-preview/parse.ts';
import { SUI_CHAIN_IDENTIFIER_OF, type SuiCheckNetwork, decodeSuiTransactionData, isSuiCheckNetwork, suiPlainSend, suiTransactionDigest } from '../sui/codec.ts';
import { type SuiTokenSend, suiTransaction } from '../sui/token.ts';
import { agreeSuiRuns } from './agree.ts';
import { GRPC, GrpcStatusError, GrpcWebError, type SuiGrpcTransport } from './grpc-web.ts';
import {
  SUI_GET_OBJECT_METHOD,
  SUI_SERVICE_INFO_METHOD,
  SUI_SIMULATE_METHOD,
  SuiAnswerError,
  type SuiSimulation,
  getObjectRequest,
  parseGetObject,
  parseServiceInfo,
  parseSimulation,
  serviceInfoRequest,
  simulateRequest,
} from './messages.ts';
import { ProtobufError } from './protobuf.ts';
import { agreeSuiTokenReads } from './token-check.ts';
import type { SuiProviderRead, SuiRecheck, SuiRecipientRead, SuiTestRun, SuiTestRunRequest, SuiTokenCheck, SuiTokenCheckRequest, SuiTokenProviderRead, SuiUnavailableWhy } from './types.ts';

/**
 * The refusals that mean an object the transaction names is stale or missing (a coin spent elsewhere, the wrong
 * network's coin): Sui's own UserInputError texts (sui-types error.rs: ObjectNotFound,
 * ObjectVersionUnavailableForConsumption, InvalidObjectDigest, ObjectDeleted), found anywhere in `grpc-message` (a
 * node may wrap them), each naming an object id. Only these count as the provider saying the send fails.
 */
export const SUI_OBJECT_REFUSALS: readonly RegExp[] = Object.freeze([
  /Could not find the referenced object 0x[0-9a-fA-F]{1,64} at version /u,
  /Transaction needs to be rebuilt because object 0x[0-9a-fA-F]{1,64} version [0-9]+ \([^)]*\) is unavailable for consumption, current version/u,
  /Invalid Object digest for object 0x[0-9a-fA-F]{1,64}\. Expected digest : /u,
  /Object deleted at reference \(0x[0-9a-fA-F]{1,64}, /u,
]);

/** Whether a simulation's error is the node refusing the transaction for a stale or missing object (and so "fails"). */
export const suiObjectRefusal = (e: unknown): boolean => e instanceof GrpcStatusError && e.code === GRPC.INVALID_ARGUMENT && SUI_OBJECT_REFUSALS.some((r) => r.test(e.detail));

/** How long the agreement's one retry waits first: a lagging node's moment to catch up. */
export const SUI_RETRY_DELAY_MS = 1_000;

export interface SuiTestRunSourceOptions {
  /** The two providers (two companies outside `local*` envs: the manifest's rule). */
  readonly endpoints: readonly [SuiGrpcTransport, SuiGrpcTransport];
  /**
   * The network both providers must prove they are on (their chain identifier, SUI_CHAIN_IDENTIFIER_OF); default
   * `testnet`. Anything else throws at once. A check only: what may be signed is the port's and the signer's rule
   * (suiTransaction still refuses a mainnet reservation or expiry), not this.
   */
  readonly network?: SuiCheckNetwork;
  /** Default SUI_RETRY_DELAY_MS. */
  readonly retryDelayMs?: number;
  /** Waits `ms`, or rejects when `signal` aborts (tests inject one). */
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

/** The test run's source: the initial run and Approve's re-check. Neither ever rejects. */
export interface SuiTestRunSource {
  /** For tests and diagnostics only, never shown. */
  readonly name: string;
  run(req: SuiTestRunRequest, signal: AbortSignal): Promise<SuiTestRun>;
  recheck(req: SuiTestRunRequest, signal: AbortSignal): Promise<SuiRecheck>;
  /** A token send's check (Sui phase 3b): the window's hold reads it; Approve's re-check runs it again. */
  tokenCheck(req: SuiTokenCheckRequest, signal: AbortSignal): Promise<SuiTokenCheck>;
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

/** Why a failed call is unavailable. */
export function suiWhyOf(e: unknown, signal: AbortSignal): SuiUnavailableWhy {
  if (signal.aborted) return 'timeout';
  if (e instanceof AnswerTooLarge) return 'too_large';
  if (e instanceof SuiAnswerError || e instanceof ProtobufError || e instanceof GrpcWebError) return 'malformed';
  if (e instanceof GrpcStatusError) return e.code === GRPC.UNIMPLEMENTED ? 'unsupported' : 'refused';
  const m = e instanceof Error ? e.message : '';
  if (m === 'HTTP 429') return 'refused';
  return 'network';
}

/** Thrown inside a read: the provider is not on the asked network. */
class OtherNetwork extends Error {}

interface Endpoint {
  readonly t: SuiGrpcTransport;
  /** Its chain identifier was the asked network's (asked on every run; the re-check needs one run first). */
  proved: boolean;
  /** The previous call's end: calls to one provider never overlap. */
  tail: Promise<void>;
}

/** Whether `req`'s bytes are the plain send it says (re-decoded here: the source never trusts its caller's reading). */
function checked(req: SuiTestRunRequest, network: SuiCheckNetwork): string | null {
  try {
    const r = suiPlainSend(decodeSuiTransactionData(req.txBytes), req.send.from, network);
    if (!r.ok || r.send.to !== req.send.to || r.send.mist !== req.send.mist || r.send.gasBudget !== req.send.gasBudget) return null;
    return suiTransactionDigest(req.txBytes);
  } catch {
    return null;
  }
}

/** A token send as comparable text (every field, bigints marked). */
const sendText = (s: SuiTokenSend): string => JSON.stringify(s, (_k, x: unknown) => (typeof x === 'bigint' ? `${x}n` : x));

/**
 * Whether `req`'s bytes are exactly the token send it says (core's own rule, sui/token.ts, read again here: the
 * request is never trusted); its digest, or null.
 */
function tokenChecked(req: SuiTokenCheckRequest, network: SuiCheckNetwork): string | null {
  try {
    const r = suiTransaction(decodeSuiTransactionData(req.txBytes), req.send.from, network);
    if (!r.ok || r.send !== 'token' || sendText(r.tokenSend) !== sendText(req.send)) return null;
    return suiTransactionDigest(req.txBytes);
  } catch {
    return null;
  }
}

/** The test run on two providers. */
export function suiTestRunSource(o: SuiTestRunSourceOptions): SuiTestRunSource {
  const [ta, tb] = o.endpoints;
  if (ta.name === tb.name) throw new TypeError('sui-preview: the two endpoints must be different');
  const network = o.network === undefined ? 'testnet' : o.network;
  if (!isSuiCheckNetwork(network)) throw new TypeError('sui-preview: network must be testnet or mainnet');
  const chainId = SUI_CHAIN_IDENTIFIER_OF[network];
  const delay = o.retryDelayMs ?? SUI_RETRY_DELAY_MS;
  const sleep = o.sleep ?? defaultSleep;
  const endpoints: Endpoint[] = o.endpoints.map((t) => ({ t, proved: false, tail: Promise.resolve() }));

  /** One call, after the provider's previous one has ended. */
  async function call(ep: Endpoint, method: string, body: Uint8Array, signal: AbortSignal): Promise<Uint8Array> {
    const prev = ep.tail;
    let release = () => undefined as void;
    ep.tail = new Promise<void>((r) => {
      release = r;
    });
    try {
      await prev;
      if (signal.aborted) throw new Error('aborted');
      return await ep.t.unary(method, body, signal);
    } finally {
      release();
    }
  }

  /** One simulation: the provider's answer, or its refusal of the transaction itself as a failure. */
  async function simulate(ep: Endpoint, tx: Uint8Array, digest: string, signal: AbortSignal): Promise<SuiSimulation> {
    let answer: Uint8Array;
    try {
      answer = await call(ep, SUI_SIMULATE_METHOD, simulateRequest(tx), signal);
    } catch (e) {
      if (!signal.aborted && suiObjectRefusal(e)) return { ok: false, err: 'rejected' };
      throw e;
    }
    const sim = parseSimulation(answer);
    if (sim.ok && sim.digest !== null && sim.digest !== digest) throw new SuiAnswerError('the simulation is of another transaction');
    return sim;
  }

  async function read(ep: Endpoint, tx: Uint8Array, digest: string, signal: AbortSignal): Promise<SuiProviderRead> {
    try {
      const info = parseServiceInfo(await call(ep, SUI_SERVICE_INFO_METHOD, serviceInfoRequest(), signal));
      if (info.chainId !== chainId) {
        ep.proved = false;
        throw new OtherNetwork();
      }
      ep.proved = true;
      return { kind: 'read', checkpoint: info.checkpoint, simulation: await simulate(ep, tx, digest, signal) };
    } catch (e) {
      return { kind: 'unavailable', why: e instanceof OtherNetwork ? 'chain' : suiWhyOf(e, signal) };
    }
  }

  async function again(ep: Endpoint, prior: SuiProviderRead, tx: Uint8Array, digest: string, signal: AbortSignal): Promise<SuiProviderRead> {
    if (prior.kind !== 'read') return prior;
    try {
      return { kind: 'read', checkpoint: prior.checkpoint, simulation: await simulate(ep, tx, digest, signal) };
    } catch (e) {
      return { kind: 'unavailable', why: suiWhyOf(e, signal) };
    }
  }

  /** What is at `address`: no object (NOT_FOUND), or an object. Any other answer throws (that provider is unavailable). */
  async function recipient(ep: Endpoint, address: string, signal: AbortSignal): Promise<SuiRecipientRead> {
    let answer: Uint8Array;
    try {
      answer = await call(ep, SUI_GET_OBJECT_METHOD, getObjectRequest(address), signal);
    } catch (e) {
      if (!signal.aborted && e instanceof GrpcStatusError && e.code === GRPC.NOT_FOUND) return 'none';
      throw e;
    }
    parseGetObject(answer, address);
    return 'object';
  }

  /** One provider's reading of a token send: its chain every time, the run, then the recipient's address. */
  async function tokenRead(ep: Endpoint, req: SuiTokenCheckRequest, digest: string, signal: AbortSignal): Promise<SuiTokenProviderRead> {
    try {
      const info = parseServiceInfo(await call(ep, SUI_SERVICE_INFO_METHOD, serviceInfoRequest(), signal));
      if (info.chainId !== chainId) {
        ep.proved = false;
        return { kind: 'unavailable', why: 'chain' };
      }
      ep.proved = true;
      const simulation = await simulate(ep, req.txBytes, digest, signal);
      return { kind: 'read', checkpoint: info.checkpoint, simulation, recipient: await recipient(ep, req.send.to, signal) };
    } catch (e) {
      return { kind: 'unavailable', why: suiWhyOf(e, signal) };
    }
  }

  /** The agreement's one retry: the run and the recipient again, at the first reading's checkpoint. */
  async function tokenAgain(ep: Endpoint, prior: SuiTokenProviderRead, req: SuiTokenCheckRequest, digest: string, signal: AbortSignal): Promise<SuiTokenProviderRead> {
    if (prior.kind !== 'read') return prior;
    try {
      const simulation = await simulate(ep, req.txBytes, digest, signal);
      return { kind: 'read', checkpoint: prior.checkpoint, simulation, recipient: await recipient(ep, req.send.to, signal) };
    } catch (e) {
      return { kind: 'unavailable', why: suiWhyOf(e, signal) };
    }
  }

  return {
    name: `agree(${ta.name}, ${tb.name})`,
    async tokenCheck(req, signal) {
      const digest = tokenChecked(req, network);
      if (digest === null) return { kind: 'unavailable', why: 'unsupported' };
      try {
        const [a, b] = (await Promise.all(endpoints.map((ep) => tokenRead(ep, req, digest, signal)))) as [SuiTokenProviderRead, SuiTokenProviderRead];
        const first = agreeSuiTokenReads(req.send, a, b, false);
        if (first.kind !== 'retry') return first;
        await sleep(delay, signal);
        const [c, d] = (await Promise.all([tokenAgain(endpoints[0] as Endpoint, a, req, digest, signal), tokenAgain(endpoints[1] as Endpoint, b, req, digest, signal)])) as [SuiTokenProviderRead, SuiTokenProviderRead];
        const second = agreeSuiTokenReads(req.send, c, d, true);
        return second.kind === 'retry' ? { kind: 'disagree' } : second;
      } catch {
        return { kind: 'unavailable', why: signal.aborted ? 'timeout' : 'network' };
      }
    },
    async run(req, signal) {
      const digest = checked(req, network);
      if (digest === null) return { kind: 'unavailable', why: 'unsupported' };
      try {
        const [a, b] = (await Promise.all(endpoints.map((ep) => read(ep, req.txBytes, digest, signal)))) as [SuiProviderRead, SuiProviderRead];
        const first = agreeSuiRuns(a, b, false);
        if (first.kind !== 'retry') return first;
        await sleep(delay, signal);
        const [c, d] = (await Promise.all([again(endpoints[0] as Endpoint, a, req.txBytes, digest, signal), again(endpoints[1] as Endpoint, b, req.txBytes, digest, signal)])) as [SuiProviderRead, SuiProviderRead];
        const second = agreeSuiRuns(c, d, true);
        return second.kind === 'retry' ? { kind: 'disagree' } : second;
      } catch {
        return { kind: 'unavailable', why: signal.aborted ? 'timeout' : 'network' };
      }
    },
    async recheck(req, signal) {
      const digest = checked(req, network);
      if (digest === null) return 'cannot';
      try {
        const sims = await Promise.all(
          endpoints.map(async (ep) => {
            if (!ep.proved) return null;
            try {
              return await simulate(ep, req.txBytes, digest, signal);
            } catch {
              return null;
            }
          }),
        );
        const [a, b] = sims;
        if (!a || !b) return 'cannot';
        return !a.ok && !b.ok ? 'fails' : 'ok';
      } catch {
        return 'cannot';
      }
    },
  };
}
