// evm-preview-probe.ts's body: checks, once and by hand, whether two public test-network endpoints answer the EVM
// preview's simulation the way the engine needs (D976: decisions 1 and 6; a free-tier account only if this shows a
// gap). A person runs it; nothing schedules it.
//
// What it sends, and nothing else: `eth_chainId`, `eth_getBlockByNumber`, `eth_getBalance` of the burn address,
// `eth_getCode` of Permit2's public address (D976 phase 3, review of PR 270: the preview trusts Permit2's own logs and
// reads, so its code there must be the known Permit2: the same from both endpoints and, on a chain with a pin, the
// pinned hash; no code at all fails on a pinned chain and is harmless only on one without a pin, where no Permit2 row
// can show), and
// D1102's gas checks, per endpoint: `eth_simulateV1` requests from the burn address with no fee, to code placed by a
// state override at two fixed addresses (one that uses up the gas it is given, one that returns it): does a call asking
// for the chain's MAX_TX_GAS get all of it and start as a real send would, and does the engine's whole round fit in
// one request (plus one call asking for the rest of the block's gas limit, for information only)? And a few real plain
// transfers from the latest blocks (`eth_blockNumber`, `eth_getBlockByNumber` with transactions, `eth_getCode` of the
// recipient, `eth_getTransactionReceipt`: public chain data, other people's public addresses), each replayed by
// `eth_simulateV1` on its parent block: the gas charged must be the receipt's. And
// the engine's own `eth_simulateV1` rounds for TWO harmless transactions from the burn address 0x…dEaD to itself, with
// no value and no data: one with no fee, and one paying exactly the latest block's base fee (no tip). No key, no
// project data, no user address, no app or session. `eth_simulateV1` sends nothing to the network: it runs on a copy.
// The answers are public chain data.
//
// For each transaction it runs the engine three times: each endpoint paired with itself (does this provider answer at
// all, and as the engine's strict reader expects?), then the two together (do they agree?).
//   - no fee: every balance must come back unchanged. A change means the provider charges something the engine
//     doesn't count (an OP Stack chain's L1 data fee, say), which phase 2 must know before showing rows.
//   - the base fee: the coin must fall by exactly the fee the engine counts (gas used × the base fee), a non-zero
//     `baseFeePerGas` override must be applied, and the reads (funded by the engine with headroom) must not fail.
//     Tried only when the burn address holds enough coin on the chain for the fee (the engine never overrides the
//     sender's balance); otherwise the probe says it wasn't tried.
// The approval window calls the providers from the browser, cross-origin from the auth pages' origin, so each endpoint
// must also answer CORS for that origin (review L4 of PR 265: a Node probe alone never tests it): `--origin
// <authOrigin>` (required) sends the browser's preflight (OPTIONS, `Origin`, `Access-Control-Request-Method: POST`,
// `Access-Control-Request-Headers: content-type`) and a POST with that `Origin`, and requires both answers to allow it.
// `--record <dir>` writes each request and raw answer there, and `recordings.json` with them all, marked as recorded by
// the probe (`"real": true`): copied to `packages/core/test/evm-preview/recordings-real.json`, the parser's tests run
// over it. They hold only the burn address and public block data.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { keccak_256 } from '@noble/hashes/sha3';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import type { DecodedEip1559Tx } from '@hana-id/core/decode';
import { type HarmlessNote, MAX_READER_GAS, PERMIT2_ADDRESS, PERMIT2_CODE_HASHES, PREVIEW_CANDIDATE_CHAINS, harmlessNotesOn, PREVIEW_CHAINS, type PreviewChain, type PreviewRun, type PreviewTransport, fetchTransport, isEndpointUrl, isPreviewCandidateChain, isPreviewChain, previewSource } from '@hana-id/core/evm-preview';
import { CliError, parseCli } from './cli.ts';

/** The chains the probe takes: the preview's own, then the candidates (a person probes one before it can be switched on). */
const PROBE_CHAINS = `${Object.keys(PREVIEW_CHAINS).join(', ')}; candidates ${Object.keys(PREVIEW_CANDIDATE_CHAINS).join(', ')}`;

export const EVM_PREVIEW_PROBE_USAGE = `Usage: evm-preview-probe.ts --chain <id> --rpc <url> --rpc <url> --origin <authOrigin> [--record <dir>] [--timeout-ms <n>]
  Tries the EVM preview's simulation on two endpoints of a test network (11155111 Sepolia, 84532 Base Sepolia; a
  candidate not switched on yet: 11155420 OP Sepolia): each alone, then both together. Sends only a zero-value, zero-fee call from the burn address 0x…dEaD to itself.
  Checks that each endpoint answers CORS for --origin (the env's authOrigin: the approval window calls from there).
  Exits 1 when an endpoint or the pair can't give an estimate. --record writes every request and answer to <dir>.`;

/** The burn address: no one holds its key, and nothing is sent from it (a simulation only). */
export const BURN_ADDRESS = '0x000000000000000000000000000000000000dEaD';

/** The probe transactions' gas limit: the intrinsic 21,000 plus room. */
const PROBE_GAS = 30_000n;

/**
 * A probe transaction: to itself, no value, no data, the intrinsic gas plus room, paying at most `maxFeePerGas` a gas
 * and no tip (0: no fee at all).
 */
export function probeTx(chainId: number, maxFeePerGas = 0n): DecodedEip1559Tx {
  return {
    type: 'eip1559',
    chainId: BigInt(chainId),
    nonce: 0n,
    gasLimit: PROBE_GAS,
    to: BURN_ADDRESS,
    value: 0n,
    data: '0x',
    selector: null,
    call: null,
    maxFeeWei: PROBE_GAS * maxFeePerGas,
    maxPriorityFeePerGas: 0n,
    maxFeePerGas,
    accessList: [],
  };
}

export interface ProbeOptions {
  chainId: number;
  rpcs: [string, string];
  /** The auth pages' origin the window calls from (the env's `authOrigin`): each endpoint must answer CORS for it. */
  origin: string;
  record?: string;
  timeoutMs?: number;
  log: (line: string) => void;
  fetchImpl?: typeof fetch;
  /** Tests only: the pinned Permit2 code hashes (default PERMIT2_CODE_HASHES). */
  permit2Hashes?: Readonly<Record<number, string>>;
  /** Tests only: the pinned harmless notes (default HARMLESS_NOTES). */
  harmlessNotes?: Readonly<Record<number, readonly HarmlessNote[]>>;
}

/**
 * D1101: a pinned harmless note's contract (core's harmless-notes.ts): the same code from both endpoints, whose
 * keccak-256 is the pin. No code, other code or two different answers fail: the double-check would then take that
 * address's Deposit as the pinned contract's.
 */
export function describeHarmlessNote(note: HarmlessNote, codes: readonly [string, string]): { ok: boolean; line: string } {
  const [a, b] = codes.map((c) => c.toLowerCase());
  const what = `harmless note ${note.name} (${note.address})`;
  if (a !== b) return { ok: false, line: `${what}: the two endpoints return different code` };
  if (a === undefined || a === '0x' || !/^0x([0-9a-f]{2})+$/u.test(a)) return { ok: false, line: `${what}: no code at its address, expected ${note.codeHash}` };
  const hash = `0x${bytesToHex(keccak_256(hexToBytes(a.slice(2))))}`;
  return hash === note.codeHash ? { ok: true, line: `${what}: the known code (${hash})` } : { ok: false, line: `${what}: code hash ${hash}, expected ${note.codeHash}` };
}

const json = (v: unknown) => JSON.stringify(v, (_, x) => (typeof x === 'bigint' ? x.toString() : x));

/** One line for a run of the no-fee transaction: its kind, and what it means for phase 2. */
export function describeRun(run: PreviewRun): { ok: boolean; line: string } {
  if (run.kind === 'ok') {
    const moved = run.deltas.filter((d) => d.after !== d.before);
    if (moved.length > 0) return { ok: false, line: `ok, but balances changed for a zero-value, zero-fee call (a charge the engine doesn't count): ${json(moved)}` };
    return { ok: true, line: `ok: block ${run.baseBlock}, gas ${run.gasUsed}, ${run.deltas.length} balances read, none changed` };
  }
  if (run.kind === 'reverted' && run.why === 'insufficient_funds') {
    return { ok: false, line: 'would fail, short of funds: the provider charges the burn address something (e.g. an L1 data fee) for a zero-fee call' };
  }
  return { ok: false, line: `${run.kind}${'why' in run ? ` (${run.why})` : ''}` };
}

/** One line for a run of the base-fee transaction: the coin must fall by exactly the fee counted, nothing else move. */
export function describeFeeRun(run: PreviewRun): { ok: boolean; line: string } {
  if (run.kind !== 'ok') return describeRun(run);
  const coin = run.deltas.find((d) => d.asset.kind === 'native');
  const others = run.deltas.filter((d) => d.asset.kind !== 'native' && d.after !== d.before);
  if (!coin || others.length > 0) return { ok: false, line: `ok, but tokens changed for a call that moves nothing: ${json(others)}` };
  if (run.feePaidWei === 0n) return { ok: false, line: 'ok, but no fee was counted: the base fee override was not applied' };
  const moved = coin.before - coin.after;
  if (moved !== run.feePaidWei) return { ok: false, line: `ok, but the coin fell by ${moved} wei where the engine counts a fee of ${run.feePaidWei} (a charge it doesn't count, e.g. an L1 data fee)` };
  return { ok: true, line: `ok: block ${run.baseBlock}, gas ${run.gasUsed}, fee ${run.feePaidWei} wei, exactly what left the account` };
}

/** The gas-cap case's code: returns the gas left at its first opcode (GAS PUSH1 0 MSTORE PUSH1 32 PUSH1 0 RETURN). */
export const GAS_LEFT_CODE = '0x5a60005260206000f3';
/** GAS_LEFT_CODE's own cost from its first opcode on: GAS 2, PUSH1 3, MSTORE 3 and 3 for its memory, PUSH1 3, PUSH1 3, RETURN 0. */
export const GAS_LEFT_EXECUTION = 17n;
/** The gas-cap case's first call's code: INVALID, which uses up all the gas it was given (as a full read could). */
export const GAS_BURN_CODE = '0xfe';
/** Where the gas-cap case places them (state overrides in the simulation only; nothing there on any real chain). */
export const GAS_LEFT_ADDRESS = '0x0000000000000000000000000000000006a5ca01';
export const GAS_BURN_ADDRESS = '0x0000000000000000000000000000000006a5ca02';
/** The gap between the gas-cap case's two calls. */
export const GAS_CAP_STEP = 1_000_000n;
/** The plain transfers the intrinsic-gas replay looks for: in this many latest blocks, at most REPLAY_MAX of them. */
export const REPLAY_BLOCKS = 300;
export const REPLAY_MAX = 3;
/** A refused replay is sent again this many times. */
export const REPLAY_RETRIES = 2;
/** What a plain value transfer to an existing account costs under the old rules and Sepolia's new ones alike. */
export const PLAIN_TRANSFER_GAS = 21_000n;
/** A call's overhead before its first opcode under those old rules (21,000 intrinsic gas, 2 for GAS). */
export const CLASSIC_OVERHEAD = PLAIN_TRANSFER_GAS + 2n;
/** Whether a replay set already holds what describeReplay needs: REPLAY_MAX transfers, one of them not PLAIN_TRANSFER_GAS. */
const replaysEnough = (rs: readonly ReplayTx[]): boolean => rs.length >= REPLAY_MAX && rs.some((r) => r.gasUsed !== PLAIN_TRANSFER_GAS);
/** The most transfers collected: REPLAY_MAX at 21,000 and REPLAY_MAX at anything else. */
const keepReplay = (rs: readonly ReplayTx[], gasUsed: bigint): boolean => rs.filter((r) => (r.gasUsed === PLAIN_TRANSFER_GAS) === (gasUsed === PLAIN_TRANSFER_GAS)).length < REPLAY_MAX;

const hexQ = (n: bigint | number): string => `0x${BigInt(n).toString(16)}`;

/** The latest block's fields the gas-cap case builds on. */
export interface GasCapBase {
  number: bigint;
  timestamp: bigint;
  gasLimit: bigint;
  miner: string;
}

/** One call of a gas-cap request: to the burner (uses up its gas) or to the code that returns the gas it was given. */
export interface GasCapCall {
  code: 'burn' | 'left';
  gas: bigint;
}

/**
 * A gas-cap request's `eth_simulateV1` params on block `base`, in the engine's shape (validation on, block N + 1 with
 * N's fee recipient and gas limit), with no fee: from the burn address, `calls` in order (nonces 0, 1, 2…).
 */
export function gasCapParams(base: GasCapBase, blockSeconds: number, calls: readonly GasCapCall[]): unknown[] {
  const burn = BURN_ADDRESS.toLowerCase();
  const sent = calls.map((c, i) => ({ from: burn, to: c.code === 'burn' ? GAS_BURN_ADDRESS : GAS_LEFT_ADDRESS, gas: hexQ(c.gas), maxFeePerGas: '0x0', maxPriorityFeePerGas: '0x0', value: '0x0', nonce: hexQ(i), input: '0x' }));
  const block = { number: hexQ(base.number + 1n), time: hexQ(base.timestamp + BigInt(blockSeconds)), gasLimit: hexQ(base.gasLimit), feeRecipient: base.miner, baseFeePerGas: '0x0' };
  const overrides = { [GAS_BURN_ADDRESS]: { code: GAS_BURN_CODE }, [GAS_LEFT_ADDRESS]: { code: GAS_LEFT_CODE }, [burn]: { nonce: '0x0' } };
  return [{ blockStateCalls: [{ blockOverrides: block, stateOverrides: overrides, calls: sent }], traceTransfers: true, validation: true, returnFullTransactions: false }, hexQ(base.number)];
}

/** The probe's first gas-cap request: a full read's gas burnt, then the chain's limit, then 1,000,000 less. */
export const gasCapCalls = (maxTxGas: bigint): GasCapCall[] => [{ code: 'burn', gas: MAX_READER_GAS }, { code: 'left', gas: maxTxGas }, { code: 'left', gas: maxTxGas - GAS_CAP_STEP }];
/** The second: a full read burnt, a call at the chain's limit burnt, then a read's gas: the engine's whole round. */
export const gasPoolCalls = (maxTxGas: bigint): GasCapCall[] => [{ code: 'burn', gas: MAX_READER_GAS }, { code: 'burn', gas: maxTxGas }, { code: 'left', gas: MAX_READER_GAS }];

type Answer = { result?: unknown; error?: unknown };
/** A call of a gas-cap answer: the gas it saw at its first opcode and the gas it used (null for one that failed or answered otherwise). */
type Seen = { seen: bigint; used: bigint } | null;

/** Each of a gas-cap answer's calls, or a reason. */
function gasSeen(answer: Answer, count: number): Seen[] | string {
  if (answer.error !== undefined) return `the simulation was refused (${JSON.stringify(answer.error).slice(0, 160)})`;
  const calls = (answer.result as { calls?: unknown }[] | undefined)?.[0]?.calls;
  if (!Array.isArray(calls) || calls.length !== count) return 'the simulation answered in an unexpected shape';
  return calls.map((c: { status?: unknown; returnData?: unknown; gasUsed?: unknown }) =>
    c.status === '0x1' && typeof c.returnData === 'string' && /^0x[0-9a-fA-F]{64}$/u.test(c.returnData) && typeof c.gasUsed === 'string' && /^0x[0-9a-fA-F]{1,16}$/u.test(c.gasUsed) ? { seen: BigInt(c.returnData), used: BigInt(c.gasUsed) } : null,
  );
}

/**
 * D1102's gas-cap case, from one endpoint's answer to `gasCapCalls(maxTxGas)`. A pass needs both:
 *   - the last two calls' gas differs by exactly GAS_CAP_STEP: the call asking for `maxTxGas` got all of it;
 *   - that call started with exactly `maxTxGas` less the intrinsic gas the provider charged it (its gas used less the
 *     code's own GAS_LEFT_EXECUTION), as a real send does: so a contract comparing `gasleft()` with what a real send
 *     would have sees the same number. `overhead` (`maxTxGas` − what it saw) is printed: on Sepolia 15,002 since its
 *     intrinsic gas changed (a value-0 call is charged 15,000 there), 21,002 on Base and OP Sepolia.
 * Whether the provider's intrinsic gas is the chain's own is the replay's question (describeReplay).
 */
export function describeGasCap(maxTxGas: bigint, answer: Answer): { ok: boolean; line: string; overhead?: bigint } {
  const seen = gasSeen(answer, 3);
  if (typeof seen === 'string') return { ok: false, line: `gas cap: ${seen}` };
  const [, atMax, below] = seen;
  if (!atMax || !below) return { ok: false, line: 'gas cap: a call returning its gas failed' };
  if (atMax.seen - below.seen !== GAS_CAP_STEP) return { ok: false, line: `gas cap: a call asking for ${maxTxGas} saw ${atMax.seen}: this provider lowers a call's gas without saying so` };
  const overhead = maxTxGas - atMax.seen;
  const intrinsic = atMax.used - GAS_LEFT_EXECUTION;
  if (overhead !== intrinsic + 2n) return { ok: false, line: `gas cap: a call asking for ${maxTxGas} started with ${atMax.seen + 2n}, not ${maxTxGas - intrinsic} (the gas asked less the ${intrinsic} charged up front): a contract could tell this run from a real send` };
  return { ok: true, overhead, line: `gas cap: ok, a call asking for ${maxTxGas} (the chain's limit) got all of it, and started as a real send does: overhead ${overhead} (${intrinsic} intrinsic gas, 2 for GAS)` };
}

/**
 * D1102 (the security review of PR 461): from one endpoint's answer to `gasPoolCalls(maxTxGas)`, the engine's whole
 * round in one request (a full read, the user's call at the chain's limit, a full read): the last call must get all
 * its gas (`overhead`, from describeGasCap). Less: the provider's gas pool for one request is too small for the round,
 * so the engine's after-read could run short there and not on the other provider.
 */
export function describeGasPool(maxTxGas: bigint, overhead: bigint, answer: Answer): { ok: boolean; line: string } {
  const seen = gasSeen(answer, 3);
  if (typeof seen === 'string') return { ok: false, line: `gas pool: ${seen}` };
  const last = seen[2];
  if (!last) return { ok: false, line: 'gas pool: the last call failed' };
  const want = MAX_READER_GAS - overhead;
  if (last.seen === want) return { ok: true, line: `gas pool: ok, a read after a full read and a call at the chain's limit got all of its ${MAX_READER_GAS}` };
  return { ok: false, line: `gas pool: after a full read and a call asking for ${maxTxGas}, a read asking for ${MAX_READER_GAS} saw ${last.seen}, not ${want}: this provider's gas for one request is too small for the engine's round` };
}

/**
 * For information (never a fail): from one endpoint's answer to `gasCapParams(…, [burn MAX_READER_GAS, left asked])`,
 * the most gas it gives one call, given `overhead` (the gas a call loses before its first opcode, from describeGasCap).
 */
export function describeGasCapInfo(asked: bigint, overhead: bigint, answer: Answer): string {
  const seen = gasSeen(answer, 2);
  if (typeof seen === 'string') return `gas cap, for information: a call asking for ${asked} (the rest of the block's gas limit): ${seen}`;
  const got = seen[1];
  if (!got) return `gas cap, for information: a call asking for ${asked} (the rest of the block's gas limit) failed`;
  const given = got.seen + overhead;
  return given >= asked ? `gas cap, for information: a call asking for ${asked} (the rest of the block's gas limit) got all of it` : `gas cap, for information: a call asking for ${asked} (the rest of the block's gas limit) got about ${given}: this endpoint caps a call there`;
}

/** A real plain transfer to replay: its block, its parent and the transaction, as the chain has them, and its receipt's gas. */
export interface ReplayTx {
  block: { number: string; timestamp: string; gasLimit: string; miner: string; baseFeePerGas?: string };
  parent: string;
  tx: { hash: string; from: string; to: string; value: string; gas: string; nonce: string; maxFeePerGas: string; maxPriorityFeePerGas: string };
  gasUsed: bigint;
}

/**
 * The replay's `eth_simulateV1` params: the real transfer as its own block's only call, on its parent block, with
 * the block's own number, time, gas limit, fee recipient and base fee, the sender's nonce set to the transaction's.
 */
export function replayParams(r: ReplayTx): unknown[] {
  const t = r.tx;
  const call = { from: t.from, to: t.to, value: t.value, input: '0x', gas: t.gas, nonce: t.nonce, maxFeePerGas: t.maxFeePerGas, maxPriorityFeePerGas: t.maxPriorityFeePerGas };
  const block = { number: r.block.number, time: r.block.timestamp, gasLimit: r.block.gasLimit, feeRecipient: r.block.miner, ...(r.block.baseFeePerGas === undefined ? {} : { baseFeePerGas: r.block.baseFeePerGas }) };
  return [{ blockStateCalls: [{ blockOverrides: block, stateOverrides: { [t.from]: { nonce: t.nonce } }, calls: [call] }], validation: true, returnFullTransactions: false }, r.parent];
}

/**
 * D1102 (the security review of PR 461): one endpoint's replays of real plain transfers, each its simulation's
 * answer beside the real receipt. A pass needs at least one replayed and each charged exactly the receipt's gas: the
 * provider runs the chain's current intrinsic gas rules (which on Sepolia now depend on the transfer: 12,000, 15,000,
 * 21,000 or 204,600 in the receipts read 2026-12-16), so describeGasCap's overhead is what a real send has. With
 * `overhead` other than the old rules' 21,002, at least one replay must have cost something other than 21,000 (a
 * value transfer costs that under both), else "not proven", a fail.
 */
export function describeReplay(replays: readonly { r: ReplayTx; answer: Answer }[], overhead?: bigint): { ok: boolean; line: string } {
  if (replays.length === 0) return { ok: false, line: `intrinsic gas: no plain transfer in the latest ${REPLAY_BLOCKS} blocks to replay: run the probe again later` };
  const charged: bigint[] = [];
  const skipped: string[] = [];
  for (const { r, answer } of replays) {
    const c = (answer.result as { calls?: { gasUsed?: unknown; status?: unknown }[] }[] | undefined)?.[0]?.calls?.[0];
    // An error answer (a rate limit, a refusal) replays nothing: skipped, said. A replay that ran must match.
    if (answer.error !== undefined || c?.status !== '0x1' || typeof c.gasUsed !== 'string' || !/^0x[0-9a-fA-F]{1,16}$/u.test(c.gasUsed)) {
      skipped.push(JSON.stringify(answer.error ?? c ?? null).slice(0, 120));
      continue;
    }
    const sim = BigInt(c.gasUsed);
    if (sim !== r.gasUsed) return { ok: false, line: `intrinsic gas: ${r.tx.hash} (block ${BigInt(r.block.number)}): the chain charged ${r.gasUsed}, this provider's simulation ${sim}: it doesn't run the chain's current gas rules` };
    charged.push(sim);
  }
  const also = skipped.length === 0 ? '' : `; ${skipped.length} not replayed (${skipped.join('; ')})`;
  // Every replay refused: the provider's own limit (PublicNode's Sepolia endpoint often answers -38026 "Client
  // adjustable limit reached" for a simulation on any block but its latest, measured 2026-12-16), so nothing was
  // checked: a fail, said as such.
  if (charged.length === 0) return { ok: false, line: `intrinsic gas: not checked, this provider refused every replay${also}: it may not simulate on past blocks; run the probe again later` };
  // On a chain whose rules changed (an overhead other than the old 21,002), a value transfer costs 21,000 under the
  // old rules and the new alike: only a transfer the new rules charge differently shows the provider runs them.
  if (overhead !== undefined && overhead !== CLASSIC_OVERHEAD && charged.every((g) => g === PLAIN_TRANSFER_GAS)) {
    return { ok: false, line: `intrinsic gas: not proven: every transfer replayed cost ${PLAIN_TRANSFER_GAS}, as under the old rules too, and this chain's overhead is ${overhead}: run the probe again later` };
  }
  return { ok: true, line: `intrinsic gas: ok, ${charged.length} real transfer(s) replayed, each charged exactly as on the chain (${charged.join(', ')})${also}` };
}

/** What an endpoint's CORS answers say: whether the window (on `origin`) may call it, and why not. */
/** The pinned Permit2 code hashes, per chain: @hana-id/core's (evm-preview/permit2-pins.ts), re-exported for the probe's callers. */
export { PERMIT2_CODE_HASHES };

/**
 * The probe's Permit2 line: its code from both endpoints (`0x…` each), against the pinned hash for the chain. On a
 * chain with a pin (every chain the preview covers, D1076's switch-on), only code whose hash is the pin passes: no code
 * there fails too (review of PR 423: Permit2 is deployed on both test chains, so an empty answer means a provider that
 * doesn't serve the chain's real state). No code passes only on a chain with no pin (a local node), where no Permit2
 * row can show.
 */
export function describePermit2(chainId: number, codes: readonly [string, string], pinned: Readonly<Record<number, string>> = PERMIT2_CODE_HASHES): { ok: boolean; line: string } {
  const [a, b] = codes.map((c) => c.toLowerCase());
  if (a !== b) return { ok: false, line: 'Permit2: the two endpoints return different code at its address' };
  const want = Object.hasOwn(pinned, chainId) ? pinned[chainId] : undefined;
  if (a === '0x' || a === undefined) {
    if (want !== undefined) return { ok: false, line: `Permit2: no code at its address, expected ${want}: chain ${chainId} has a pinned Permit2, so these endpoints don't serve its real state` };
    // D976 phase 6 (D1096 point 8): a candidate chain without Permit2 is left out of the preview.
    if (isPreviewCandidateChain(chainId)) return { ok: false, line: `Permit2: no code at its address on chain ${chainId}: a chain without Permit2 is left out of the preview` };
    return { ok: true, line: 'Permit2: no code at its address on this chain (no Permit2 row can show: harmless)' };
  }
  if (!/^0x([0-9a-f]{2})+$/u.test(a)) return { ok: false, line: 'Permit2: the code returned is not hex' };
  const hash = `0x${bytesToHex(keccak_256(hexToBytes(a.slice(2))))}`;
  if (want === undefined) return { ok: false, line: `Permit2: code hash ${hash} (both endpoints) is not pinned for chain ${chainId} yet: check it against the verified Permit2 and pin it in PERMIT2_CODE_HASHES` };
  return want.toLowerCase() === hash ? { ok: true, line: `Permit2: the known code (${hash})` } : { ok: false, line: `Permit2: code hash ${hash}, expected ${want}: not the known Permit2` };
}

export interface CorsResult {
  ok: boolean;
  line: string;
  /** The answers' CORS headers, for --record. */
  record: { preflight: { status: number; headers: Record<string, string> }; post: { status: number; headers: Record<string, string> } };
}

const corsHeaders = (h: Headers): Record<string, string> => {
  const out: Record<string, string> = {};
  h.forEach((v, k) => {
    if (k.startsWith('access-control-') || k === 'vary') out[k] = v;
  });
  return out;
};
const listHas = (v: string | null, item: string) => v !== null && v.split(',').map((x) => x.trim().toLowerCase()).some((x) => x === '*' || x === item);

/**
 * The browser's CORS checks for the window's calls, from Node: the preflight its `content-type: application/json`
 * POST needs (a 2xx; `Access-Control-Allow-Origin` `*` or exactly `origin`; `content-type` among the allowed headers;
 * POST allowed, or no methods header, POST being a simple method), then a POST of `eth_chainId` whose answer allows
 * the origin too. No credentials are sent (the window sends none), so `*` is enough. `body`: the POST's JSON-RPC call
 * (default `eth_chainId`; the Solana probe sends `getGenesisHash`).
 */
export async function corsCheck(url: string, origin: string, fetchImpl: typeof fetch, signal: AbortSignal, body: string = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] })): Promise<CorsResult> {
  const pre = await fetchImpl(url, { method: 'OPTIONS', headers: { origin, 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type' }, redirect: 'error', signal });
  const post = await fetchImpl(url, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body, redirect: 'error', signal });
  await pre.arrayBuffer().catch(() => undefined);
  await post.arrayBuffer().catch(() => undefined);
  const record = { preflight: { status: pre.status, headers: corsHeaders(pre.headers) }, post: { status: post.status, headers: corsHeaders(post.headers) } };
  const allows = (h: Headers) => {
    const v = h.get('access-control-allow-origin');
    return v === '*' || v === origin;
  };
  const problems: string[] = [];
  if (pre.status < 200 || pre.status > 299) problems.push(`the preflight answered ${pre.status}`);
  if (!allows(pre.headers)) problems.push(`the preflight doesn't allow ${origin} (access-control-allow-origin: ${JSON.stringify(pre.headers.get('access-control-allow-origin'))})`);
  if (!listHas(pre.headers.get('access-control-allow-headers'), 'content-type')) problems.push('the preflight doesn\'t allow the content-type header');
  const methods = pre.headers.get('access-control-allow-methods');
  if (methods !== null && !listHas(methods, 'post')) problems.push(`the preflight doesn't allow POST (access-control-allow-methods: ${JSON.stringify(methods)})`);
  if (!allows(post.headers)) problems.push(`the POST's answer doesn't allow ${origin} (access-control-allow-origin: ${JSON.stringify(post.headers.get('access-control-allow-origin'))})`);
  return problems.length === 0 ? { ok: true, line: `CORS ok for ${origin}`, record } : { ok: false, line: `CORS: ${problems.join('; ')}: the window can't call it`, record };
}

/** `https://host[:port]` or `http://` on the loopback, nothing after it. */
function isBareOrigin(v: string): boolean {
  try {
    const u = new URL(v);
    return u.origin === v && (u.protocol === 'https:' || (u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)));
  } catch {
    return false;
  }
}

/** Runs the probe; returns the exit code. */
export async function evmPreviewProbe(o: ProbeOptions): Promise<number> {
  // A candidate (phase 6) is probed before it can be switched on: the engine runs on it for the probe only.
  const candidate = !isPreviewChain(o.chainId) && isPreviewCandidateChain(o.chainId);
  if (!isPreviewChain(o.chainId) && !candidate) throw new CliError(`--chain ${o.chainId} is not a chain the preview covers or may try (${PROBE_CHAINS})`);
  if (candidate) o.log(`chain ${o.chainId} is a candidate: the preview doesn't run there yet; a pass here is one of the steps to switch it on (docs/operations.md)`);
  for (const u of o.rpcs) if (!isEndpointUrl(u)) throw new CliError(`--rpc ${u}: must be https with no credentials (http only on the loopback)`);
  if (new URL(o.rpcs[0]).origin === new URL(o.rpcs[1]).origin) throw new CliError('the two --rpc endpoints must be different origins');
  if (!isBareOrigin(o.origin)) throw new CliError(`--origin ${o.origin}: must be a bare origin (the env's authOrigin, such as https://auth.example)`);
  const timeoutMs = o.timeoutMs ?? 15_000;
  if (o.record) mkdirSync(o.record, { recursive: true });
  let n = 0;
  /** Everything recorded, for the bundled recordings.json. */
  const all: { url: string; request: unknown; answer: string }[] = [];
  const recorded = (url: string, label: string): PreviewTransport => {
    const t = fetchTransport(url, o.fetchImpl);
    return {
      name: `${t.name}#${label}`,
      async send(body, signal) {
        const text = await t.send(body, signal);
        if (o.record) {
          const method = (JSON.parse(body) as { method: string }).method;
          const entry = { url: t.name, request: JSON.parse(body) as unknown, answer: text };
          all.push(entry);
          writeFileSync(join(o.record, `${String(++n).padStart(2, '0')}-${new URL(url).hostname}-${method}.json`), `${JSON.stringify(entry, null, 2)}\n`);
        }
        return text;
      },
    };
  };
  const signal = () => AbortSignal.timeout(timeoutMs);
  let failures = 0;
  const plain = (url: string) => fetchTransport(url, o.fetchImpl);
  const ask = async <T>(url: string, method: string, params: unknown[]): Promise<T> => {
    const answer = JSON.parse(await plain(url).send(JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal())) as { result?: T };
    if (answer.result === undefined) throw new Error(`${method}: no result`);
    return answer.result;
  };

  for (const url of o.rpcs) {
    const origin = new URL(url).origin;
    // The chain id, plainly, first.
    try {
      const id = await ask<string>(url, 'eth_chainId', []);
      if (BigInt(id) !== BigInt(o.chainId)) {
        o.log(`${origin}: chain id ${JSON.stringify(id)}, expected ${o.chainId}`);
        failures++;
      }
    } catch (e) {
      o.log(`${origin}: eth_chainId failed (${(e as Error).message})`);
      failures++;
    }
  }
  if (failures > 0) {
    o.log(`result: ${failures} check(s) failed: see above`);
    return 1;
  }

  // CORS for the window's origin: the browser refuses an answer that doesn't allow it, whatever the answer says.
  const cors: Record<string, CorsResult['record']> = {};
  for (const url of o.rpcs) {
    const origin = new URL(url).origin;
    try {
      const c = await corsCheck(url, o.origin, o.fetchImpl ?? fetch, signal());
      cors[origin] = c.record;
      o.log(`${origin}: ${c.line}`);
      if (!c.ok) failures++;
    } catch (e) {
      o.log(`${origin}: CORS check failed (${(e as Error).message})`);
      failures++;
    }
  }

  // Permit2's code (phase 3): the preview takes Permit2's own logs and reads as Permit2's.
  try {
    const codes = (await Promise.all(o.rpcs.map((u) => ask<string>(u, 'eth_getCode', [PERMIT2_ADDRESS, 'latest'])))) as [string, string];
    const p = describePermit2(o.chainId, codes, o.permit2Hashes);
    o.log(p.line);
    if (!p.ok) failures++;
  } catch (e) {
    o.log(`Permit2: reading its code failed (${(e as Error).message})`);
    failures++;
  }

  // The harmless notes' contracts (D1101): the double-check takes their Deposit as theirs.
  for (const note of harmlessNotesOn(o.chainId, o.harmlessNotes)) {
    try {
      const codes = (await Promise.all(o.rpcs.map((u) => ask<string>(u, 'eth_getCode', [note.address, 'latest'])))) as [string, string];
      const h = describeHarmlessNote(note, codes);
      o.log(h.line);
      if (!h.ok) failures++;
    } catch (e) {
      o.log(`harmless note ${note.name}: reading its code failed (${(e as Error).message})`);
      failures++;
    }
  }

  // D1102's gas-cap case, per endpoint: a call asking for the chain's MAX_TX_GAS must get all of it and start as a real
  // send would (the engine refuses a transaction asking for more), and the engine's whole round must fit in one
  // request's gas. Then real plain transfers replayed: the provider's intrinsic gas must be the chain's.
  const { maxTxGas, blockSeconds } = (candidate ? PREVIEW_CANDIDATE_CHAINS : PREVIEW_CHAINS)[o.chainId] as PreviewChain;
  type RawBlock = ReplayTx['block'] & { transactions: { hash: string; type: string; from: string; to: string | null; input: string; value: string; gas: string; nonce: string; maxFeePerGas?: string; maxPriorityFeePerGas?: string; accessList?: unknown[]; authorizationList?: unknown[] }[] };
  const replays: ReplayTx[] = [];
  try {
    // Found once, from the first endpoint (public chain data), and replayed on each.
    const top = BigInt(await ask<string>(o.rpcs[0], 'eth_blockNumber', []));
    for (let i = 0n; i < BigInt(REPLAY_BLOCKS) && !replaysEnough(replays) && top - i > 0n; i++) {
      let b: RawBlock;
      try {
        b = await ask<RawBlock>(o.rpcs[0], 'eth_getBlockByNumber', [hexQ(top - i), true]);
      } catch {
        // A block too large for the reader's answer cap (or one not answered): skipped, the next one read.
        continue;
      }
      // A transfer whose sender or recipient an earlier transaction of the block touched is skipped: the parent's
      // state isn't the state it ran on.
      const touched = new Set<string>();
      for (const t of b.transactions) {
        const from = t.from.toLowerCase();
        const to = t.to?.toLowerCase() ?? null;
        const plainTx = t.type === '0x2' && to !== null && t.input === '0x' && (t.accessList ?? []).length === 0 && t.authorizationList === undefined && t.maxFeePerGas !== undefined && t.maxPriorityFeePerGas !== undefined;
        const clean = !touched.has(from) && (to === null || !touched.has(to));
        touched.add(from);
        if (to !== null) touched.add(to);
        if (!plainTx || !clean || replaysEnough(replays)) continue;
        // A recipient with code would run it: only the intrinsic gas is wanted.
        if ((await ask<string>(o.rpcs[0], 'eth_getCode', [to, hexQ(BigInt(b.number) - 1n)])) !== '0x') continue;
        const receipt = await ask<{ gasUsed: string; status: string }>(o.rpcs[0], 'eth_getTransactionReceipt', [t.hash]);
        if (receipt.status !== '0x1' || !keepReplay(replays, BigInt(receipt.gasUsed))) continue;
        replays.push({ block: { number: b.number, timestamp: b.timestamp, gasLimit: b.gasLimit, miner: b.miner, ...(b.baseFeePerGas === undefined ? {} : { baseFeePerGas: b.baseFeePerGas }) }, parent: hexQ(BigInt(b.number) - 1n), tx: { hash: t.hash, from, to, value: t.value, gas: t.gas, nonce: t.nonce, maxFeePerGas: t.maxFeePerGas as string, maxPriorityFeePerGas: t.maxPriorityFeePerGas as string }, gasUsed: BigInt(receipt.gasUsed) });
      }
    }
  } catch (e) {
    o.log(`intrinsic gas: reading recent transfers failed (${(e as Error).message})`);
    failures++;
  }
  const overheads: bigint[] = [];
  for (const url of o.rpcs) {
    const origin = new URL(url).origin;
    const simulate = async (params: unknown[]) => JSON.parse(await plain(url).send(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_simulateV1', params }), signal())) as Answer;
    let base: GasCapBase | null = null;
    let overhead: bigint | undefined;
    try {
      const h = await ask<{ number: string; timestamp: string; gasLimit: string; miner: string }>(url, 'eth_getBlockByNumber', ['latest', false]);
      base = { number: BigInt(h.number), timestamp: BigInt(h.timestamp), gasLimit: BigInt(h.gasLimit), miner: h.miner.toLowerCase() };
      const g = describeGasCap(maxTxGas, await simulate(gasCapParams(base, blockSeconds, gasCapCalls(maxTxGas))));
      o.log(`${origin}: ${g.line}`);
      if (!g.ok) failures++;
      overhead = g.overhead;
      if (overhead !== undefined) {
        overheads.push(overhead);
        const p = describeGasPool(maxTxGas, overhead, await simulate(gasCapParams(base, blockSeconds, gasPoolCalls(maxTxGas))));
        o.log(`${origin}: ${p.line}`);
        if (!p.ok) failures++;
      }
    } catch (e) {
      o.log(`${origin}: gas cap: the check failed (${(e as Error).message})`);
      failures++;
    }
    // For information only: its failure fails nothing.
    if (base !== null && overhead !== undefined && base.gasLimit > maxTxGas) {
      const asked = base.gasLimit - MAX_READER_GAS;
      try {
        o.log(`${origin}: ${describeGasCapInfo(asked, overhead, await simulate(gasCapParams(base, blockSeconds, [{ code: 'burn', gas: MAX_READER_GAS }, { code: 'left', gas: asked }])))}`);
      } catch (e) {
        o.log(`${origin}: gas cap, for information: not read (${(e as Error).message})`);
      }
    }
    try {
      const answers: { r: ReplayTx; answer: Answer }[] = [];
      for (const r of replays) {
        // A refusal is retried twice: some providers balance requests over nodes that differ in what they allow.
        let answer = await simulate(replayParams(r));
        for (let k = 0; k < REPLAY_RETRIES && answer.error !== undefined; k++) answer = await simulate(replayParams(r));
        answers.push({ r, answer });
      }
      const d = describeReplay(answers, overhead);
      o.log(`${origin}: ${d.line}`);
      if (!d.ok) failures++;
    } catch (e) {
      o.log(`${origin}: intrinsic gas: the replay failed (${(e as Error).message})`);
      failures++;
    }
  }
  if (overheads.length === 2 && overheads[0] !== overheads[1]) {
    o.log(`gas cap: the two endpoints start a call differently (overhead ${overheads[0]} and ${overheads[1]})`);
    failures++;
  }

  // The fee transaction pays exactly the latest block's base fee, if the burn address can.
  let feeCap: bigint | null = null;
  let notTried = '';
  try {
    const block = await ask<{ baseFeePerGas?: string }>(o.rpcs[0], 'eth_getBlockByNumber', ['latest', false]);
    const balance = BigInt(await ask<string>(o.rpcs[0], 'eth_getBalance', [BURN_ADDRESS, 'latest']));
    const base = block.baseFeePerGas === undefined ? 0n : BigInt(block.baseFeePerGas);
    if (base === 0n) notTried = 'the latest block has no base fee';
    else if (balance < PROBE_GAS * base * 2n) notTried = 'the burn address holds too little coin on this chain to pay it';
    else feeCap = base;
  } catch (e) {
    o.log(`${new URL(o.rpcs[0]).origin}: reading the base fee failed (${(e as Error).message})`);
    return 1;
  }

  const checks: [string, DecodedEip1559Tx, (r: PreviewRun) => { ok: boolean; line: string }][] = [['no fee', probeTx(o.chainId), describeRun]];
  if (feeCap !== null) checks.push([`base fee ${feeCap} wei`, probeTx(o.chainId, feeCap), describeFeeRun]);
  for (const [what, tx, describe] of checks) {
    const runs: [string, [PreviewTransport, PreviewTransport]][] = [
      ...o.rpcs.map((url, i): [string, [PreviewTransport, PreviewTransport]] => [`${new URL(url).origin} alone`, [recorded(url, `${i}a`), recorded(url, `${i}b`)]]),
      ['both together', [recorded(o.rpcs[0], 'pair'), recorded(o.rpcs[1], 'pair')]],
    ];
    for (const [label, endpoints] of runs) {
      const started = Date.now();
      const run = await previewSource({ chainId: o.chainId, endpoints, ...(candidate ? { probeCandidate: true } : {}) }).run({ chainId: o.chainId, from: BURN_ADDRESS, tx }, signal());
      const r = describe(run);
      o.log(`${what}, ${label}: ${r.line} (${Date.now() - started} ms)`);
      if (!r.ok) failures++;
    }
  }
  if (feeCap === null) o.log(`base fee: not tried (${notTried})`);
  // A candidate (phase 6) can't pass with its fee check owed: on an OP Stack chain it is the check that would show a
  // provider charging the L1 data fee in the simulation (security review of PR 455).
  if (feeCap === null && candidate) {
    o.log(`base fee: required on a candidate chain (it stays out until this check runs and passes)`);
    failures++;
  }
  if (o.record) {
    // The bundle a person copies to packages/core/test/evm-preview/recordings-real.json (the parser's tests run over it).
    const bundle = { _about: `REAL answers recorded by scripts/evm-preview-probe.ts --record on ${new Date().toISOString().slice(0, 10)} (chain ${o.chainId}; only the burn address and public block data)`, real: true, chainId: o.chainId, origin: o.origin, cors, records: all };
    writeFileSync(join(o.record, 'recordings.json'), `${JSON.stringify(bundle, null, 2)}\n`);
  }
  o.log(failures === 0 ? `result: both endpoints support the preview on this chain${feeCap === null ? ' (the fee check was not tried: see above)' : ''}` : `result: ${failures} check(s) failed: see above`);
  return failures === 0 ? 0 : 1;
}

/** The CLI: parses argv and runs the probe. */
export async function evmPreviewProbeCli(argv: readonly string[], log: (line: string) => void): Promise<number> {
  const args = parseCli(argv, { strings: ['chain', 'origin', 'record', 'timeout-ms'], multiple: ['rpc'] });
  const chain = args.required('chain');
  if (!/^[0-9]+$/u.test(chain)) throw new CliError('--chain must be a number');
  const rpcs = args.list('rpc');
  if (rpcs.length !== 2) throw new CliError('give exactly two --rpc endpoints, from different companies');
  const origin = args.required('origin');
  const record = args.str('record');
  return evmPreviewProbe({ chainId: Number(chain), rpcs: [rpcs[0] as string, rpcs[1] as string], origin, ...(record ? { record } : {}), timeoutMs: args.int('timeout-ms', 15_000, { min: 1000, max: 120_000 }), log });
}
