// evm-preview-probe.ts's body: checks, once and by hand, whether two public endpoints of a test network answer the EVM
// preview's simulation the way the engine needs (D976: decisions 1 and 6; a free-tier account only if this shows a
// gap), or two endpoints of one of the staff mainnet demo's chains (core's PREVIEW_MAINNET_DEMO_CHAINS: read-only
// there too, the same requests; every other mainnet is refused). A person runs it; nothing schedules it.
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
// `eth_simulateV1` on its parent block on each endpoint as soon as it is found: the gas charged must be the receipt's. And
// the engine's own `eth_simulateV1` rounds for harmless transactions from the burn address 0x…dEaD to itself, with no
// value: one with no fee and no data; one paying exactly the latest block's base fee (no tip); one paying the base fee
// plus a tip of as much again (the chain must collect the tip, as the engine counts it); and one paying the base fee
// with PROBE_DATA_BYTES bytes of data (a fee that grows with the transaction's size, an L1 data fee, must still be
// what the engine counts). Then one with no fee sending PROBE_SEND_WEI from the burn address to PROBE_RECIPIENT, when the
// burn address holds that much: exactly that must leave, whatever logs the provider or the chain adds for it. And, per
// endpoint, one more `eth_simulateV1` in the gas checks' shape: SLOTNUM (EIP-7843), read by code placed by a state
// override, must be the base block's slot + 1 where the chain's blocks carry a slot number (core's
// `PreviewChain.slotNumbers`: they must on Sepolia), and must fail as an unknown opcode where they don't. On every chain: `eth_blockNumber` of both endpoints a few times (the gap between them, for
// information), and the first endpoint's latest block and the one CADENCE_BLOCKS before it (the block cadence, for
// information). On an Arbitrum chain also an `eth_call` of ArbGasInfo's `getL1BaseFeeEstimate()` (the L1 data price:
// zero means the fee runs could not exercise the L1 data fee, and the probe says so). On a Sonic chain (limits.ts
// `ChainFamily` 'sonic') the gas checks send no `time` (Sonic ignores it, as the engine's rounds do) and expect each
// call to be charged a tenth of the gas it left unused, the chain's rule (core's `chargedGas`); the replays then
// compare that charge with the receipt of a real transfer that left gas unused (searched further back; none: a fail). On every chain, for information: the simulated block's time against its
// base block's, and the largest gas limit among the transactions of the blocks read. No key, no project data, no
// user address, no app or session. `eth_simulateV1` sends nothing to the network: it runs on a copy. The answers are
// public chain data.
//
// For each transaction it runs the engine three times: each endpoint paired with itself (does this provider answer at
// all, and as the engine's strict reader expects?), then the two together (do they agree?).
//   - no fee: every balance must come back unchanged. A change means the provider charges something the engine
//     doesn't count (an L1 data fee charged apart from the gas, say), which the window must know before showing rows.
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
import { ARBITRUM_SEQUENCER, type ChainFamily, chargedGas, type HarmlessNote, MAX_BLOCK_GAP, MAX_READER_GAS, PERMIT2_ADDRESS, PERMIT2_CODE_HASHES, PERMIT2_PINS_AWAITING_TECH_LEAD, PREVIEW_CANDIDATE_CHAINS, harmlessNotesOn, PREVIEW_CHAINS, PREVIEW_MAINNET_DEMO_CHAINS, type PreviewChain, type PreviewRun, SLOT_READER_CODE, SONIC_SIMULATED_BLOCK_SECONDS, SONIC_UNUSED_GAS_DIVISOR, type PreviewTransport, fetchTransport, isEndpointUrl, isPreviewCandidateChain, isPreviewChain, isPreviewMainnetDemoChain, maxBlockGap, maxReaderGas, previewSource } from '@hana-id/core/evm-preview';
import { CliError, parseCli } from './cli.ts';

/**
 * The chains the probe takes: the preview's own, then the candidates, then the staff mainnet demo's (a person probes
 * one before it can be switched on).
 */
const PROBE_CHAINS = `${Object.keys(PREVIEW_CHAINS).join(', ')}; candidates ${Object.keys(PREVIEW_CANDIDATE_CHAINS).join(', ')}; mainnet demo ${Object.keys(PREVIEW_MAINNET_DEMO_CHAINS).join(', ')}`;

export const EVM_PREVIEW_PROBE_USAGE = `Usage: evm-preview-probe.ts --chain <id> --rpc <url> --rpc <url> --origin <authOrigin> [--record <dir>] [--timeout-ms <n>]
  Tries the EVM preview's simulation on two endpoints of a test network (11155111 Sepolia, 84532 Base Sepolia;
  candidates not switched on yet: 11155420 OP Sepolia, 421614 Arbitrum Sepolia, 14601 Sonic testnet), or of a staff
  mainnet demo chain (8453 Base mainnet, 146 Sonic mainnet; read-only, as everywhere): each alone, then both
  together. Any other mainnet is refused.
  Simulates only (nothing is signed or sent) zero-value calls from the burn address 0x…dEaD to itself (no fee, the base
  fee, a tip, some data), a send of 1 wei from it to 0x1111…1111, calls from it to test code placed in the simulation,
  and up to 4 recent real transfers again, each from its own sender at its own value.
  Checks that each endpoint answers CORS for --origin (the env's authOrigin: the approval window calls from there).
  Exits 1 when an endpoint or the pair can't give an estimate. --record writes every request and answer to <dir>.`;

/** The burn address: no one holds its key, and nothing is sent from it (a simulation only). */
export const BURN_ADDRESS = '0x000000000000000000000000000000000000dEaD';

/** The probe transactions' gas limit: the intrinsic 21,000 plus room. */
const PROBE_GAS = 30_000n;
/** The data run's bytes: none zero, and none repeating, so that a fee by the transaction's (compressed) size grows. */
export const PROBE_DATA_BYTES = 1_000;
/** The data run's gas limit: its intrinsic gas (21,000 + 16 a byte, or Sepolia's floor of 40 a byte) plus room for an L1 data fee charged as gas. */
export const PROBE_DATA_GAS = 500_000n;

/** PROBE_DATA_BYTES bytes of data, each non-zero, from a fixed keccak-256 chain (`0x` hex). */
export function probeData(): string {
  const out: string[] = [];
  let h = keccak_256(new TextEncoder().encode('hana-id/evm-preview-probe/data'));
  while (out.length < PROBE_DATA_BYTES) {
    for (const b of h) if (b !== 0 && out.length < PROBE_DATA_BYTES) out.push(b.toString(16).padStart(2, '0'));
    h = keccak_256(h);
  }
  return `0x${out.join('')}`;
}

/**
 * A probe transaction: to itself, no value, paying at most `maxFeePerGas` a gas with a tip of `tip` (0: no fee at all),
 * with `data` (none by default) and a gas limit of PROBE_GAS, or PROBE_DATA_GAS when it carries data.
 */
export function probeTx(chainId: number, maxFeePerGas = 0n, tip = 0n, data = '0x'): DecodedEip1559Tx {
  const gasLimit = data === '0x' ? PROBE_GAS : PROBE_DATA_GAS;
  return {
    type: 'eip1559',
    chainId: BigInt(chainId),
    nonce: 0n,
    gasLimit,
    to: BURN_ADDRESS,
    value: 0n,
    data,
    selector: data === '0x' ? null : data.slice(0, 10),
    call: null,
    maxFeeWei: gasLimit * maxFeePerGas,
    maxPriorityFeePerGas: tip,
    maxFeePerGas,
    accessList: [],
  };
}

/** What the coin send moves: the least that makes a chain with EIP-7708 write its log. */
export const PROBE_SEND_WEI = 1n;
/**
 * The coin send's recipient: no one's (no known key), no code, no precompile, no chain's fee recipient, and an account
 * that already exists on Ethereum Sepolia (creating one costs more gas there than PROBE_GAS). Read 2026-12-22.
 */
export const PROBE_RECIPIENT = '0x1111111111111111111111111111111111111111';
/** The coin send: PROBE_SEND_WEI from the burn address to PROBE_RECIPIENT, with no fee. */
export const probeSendTx = (chainId: number): DecodedEip1559Tx => ({ ...probeTx(chainId), to: PROBE_RECIPIENT, value: PROBE_SEND_WEI });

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
  /** Tests only: the pause between the gap line's reads (default 300 ms). */
  gapIntervalMs?: number;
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
  if (moved > run.feePaidWei) return { ok: false, line: `ok, but the coin fell by ${moved} wei where the engine counts a fee of ${run.feePaidWei} (a charge it doesn't count, e.g. an L1 data fee)` };
  if (moved !== run.feePaidWei) return { ok: false, line: `ok, but the coin fell by ${moved} wei where the engine counts a fee of ${run.feePaidWei} (less than counted: a tip the chain doesn't collect, say; every tipped send would then show coin coming in)` };
  return { ok: true, line: `ok: block ${run.baseBlock}, gas ${run.gasUsed}, fee ${run.feePaidWei} wei, exactly what left the account` };
}

/**
 * One line for a run of the coin send (no fee): complete, and exactly PROBE_SEND_WEI gone, nothing else changed or named.
 * A provider's or a chain's own log of the coin moving, taken for a token's, would show here as no result or partial.
 */
export function describeSendRun(run: PreviewRun): { ok: boolean; line: string } {
  if (run.kind !== 'ok') return describeRun(run);
  const coin = run.deltas.find((d) => d.asset.kind === 'native');
  const others = [...run.deltas.filter((d) => d.asset.kind !== 'native' && d.after !== d.before), ...run.permissions, ...run.items, ...run.counts];
  if (!coin || others.length > 0) return { ok: false, line: `ok, but a plain send changed or named something else: ${json(others)}` };
  const moved = coin.before - coin.after;
  if (moved !== PROBE_SEND_WEI) return { ok: false, line: `ok, but the coin fell by ${moved} wei for a send of ${PROBE_SEND_WEI} wei with no fee` };
  return { ok: true, line: `ok: block ${run.baseBlock}, gas ${run.gasUsed}, exactly ${moved} wei left the account, nothing else changed` };
}

/**
 * The data run: describeFeeRun's check, and on an Arbitrum chain the gas used above the intrinsic 21,000 and 16 a byte
 * (every byte of probeData is non-zero), which there is the L1 data fee charged as gas.
 */
export function describeDataRun(run: PreviewRun, family: ChainFamily): { ok: boolean; line: string } {
  const r = describeFeeRun(run);
  if (!r.ok || run.kind !== 'ok' || family !== 'arbitrum') return r;
  return { ok: true, line: `${r.line}; L1 data gas in the run: ${run.gasUsed - (21_000n + 16n * BigInt(PROBE_DATA_BYTES))} (the gas above 21,000 and 16 a byte)` };
}

/** ArbGasInfo, Nitro's gas precompile, and its `getL1BaseFeeEstimate()`: the L1 data price, in wei a unit. */
export const ARBGASINFO_ADDRESS = '0x000000000000000000000000000000000000006c';
export const L1_PRICE_SELECTOR = '0xf5d6ded7';

/**
 * An Arbitrum chain's L1 data price line, from both endpoints' answers to `getL1BaseFeeEstimate()` (`0x` + 64 hex
 * each). Zero: the fee runs could not exercise the L1 data fee, said each time (`exercised: false`); not zero: they
 * did. Answers that aren't one word, or differ by more than the price moving between two reads, fail.
 */
export function describeL1Price(answers: readonly [string, string]): { ok: boolean; line: string; exercised: boolean } {
  const words = answers.map((a) => (/^0x[0-9a-fA-F]{64}$/u.test(a) ? BigInt(a) : null));
  const [a, b] = words;
  if (a === null || b === null || a === undefined || b === undefined) return { ok: false, exercised: false, line: `L1 data fee: ArbGasInfo.getL1BaseFeeEstimate() answered ${JSON.stringify(answers)}, not one word: the probe can't say whether the L1 data fee was exercised` };
  if (a === 0n && b === 0n) return { ok: true, exercised: false, line: 'L1 data fee: not exercised (the price is 0 today): the fee runs below could not show how a provider counts it' };
  if (a === 0n || b === 0n) return { ok: false, exercised: false, line: `L1 data fee: the two endpoints report different L1 data prices (${a} and ${b} wei a unit): one of them may not serve the chain's real state` };
  return { ok: true, exercised: true, line: `L1 data fee: price ${a} and ${b} wei a unit (ArbGasInfo.getL1BaseFeeEstimate()): the fee runs below include it, charged as gas` };
}

/** How many times the gap line reads both endpoints' latest block. */
export const GAP_SAMPLES = 5;

/**
 * The gap between the two endpoints' latest blocks, sampled: the largest, against the chain's allowed gap (core's
 * `maxBlockGap`, default MAX_BLOCK_GAP), for information.
 */
export function describeGap(samples: readonly (readonly [bigint, bigint])[], allowed: bigint = MAX_BLOCK_GAP): string {
  if (samples.length === 0) return 'block gap, for information: not read';
  const gaps = samples.map(([x, y]) => (x > y ? x - y : y - x));
  const most = gaps.reduce((m, g) => (g > m ? g : m), 0n);
  const over = most > allowed ? `: over it, runs on these two would often be stale (no estimate)` : '';
  return `block gap, for information: at most ${most} block(s) between the two endpoints' latest in ${samples.length} reads (the engine allows ${allowed})${over}`;
}

/** How many blocks back the cadence line reads, from the first endpoint's latest. */
export const CADENCE_BLOCKS = 1_000n;

/**
 * The chain's block cadence, for information: `blocks` blocks took `seconds` (the timestamps of the latest block and
 * the one CADENCE_BLOCKS before it), beside the engine's simulated block time for the chain.
 */
export function describeCadence(blocks: bigint, seconds: bigint, blockSeconds: number): string {
  if (blocks <= 0n || seconds < 0n) return 'block cadence, for information: not read';
  const perBlock = Number(seconds) / Number(blocks);
  return `block cadence, for information: ${blocks} blocks in ${seconds} s (about ${perBlock.toFixed(2)} s a block); the engine's simulated block is the base block's + ${blockSeconds} s`;
}

/** An Arbitrum chain's latest block's fee recipient, for information: the sequencer, or not (a block made from a delayed message). */
export function describeMiner(miner: string): string {
  return miner.toLowerCase() === ARBITRUM_SEQUENCER
    ? `sequencer, for information: the latest block's miner is the sequencer (${ARBITRUM_SEQUENCER}), the fee recipient the engine sends`
    : `sequencer, for information: the latest block's miner is ${miner.toLowerCase()}, not the sequencer (${ARBITRUM_SEQUENCER}; a block made from a delayed message): the engine sends the sequencer as the fee recipient whatever the base block's`;
}

/** The gas-cap case's code: returns the gas left at its first opcode (GAS PUSH1 0 MSTORE PUSH1 32 PUSH1 0 RETURN). */
export const GAS_LEFT_CODE = '0x5a60005260206000f3';
/** GAS_LEFT_CODE's own cost from its first opcode on: GAS 2, PUSH1 3, MSTORE 3 and 3 for its memory, PUSH1 3, PUSH1 3, RETURN 0. */
export const GAS_LEFT_EXECUTION = 17n;
/** The gas-cap case's first call's code: INVALID, which uses up all the gas it was given (as a full read could). */
export const GAS_BURN_CODE = '0xfe';
/** The slot-number case's code, the engine's own: returns SLOTNUM (SLOTNUM PUSH1 0 MSTORE PUSH1 32 PUSH1 0 RETURN); fails where the opcode isn't. */
export const SLOT_CODE = SLOT_READER_CODE;
/** Where the gas-cap case places them (state overrides in the simulation only; nothing there on any real chain). */
export const GAS_LEFT_ADDRESS = '0x0000000000000000000000000000000006a5ca01';
export const GAS_BURN_ADDRESS = '0x0000000000000000000000000000000006a5ca02';
export const SLOT_ADDRESS = '0x0000000000000000000000000000000006a5ca03';
/** The gap between the gas-cap case's two calls. */
export const GAS_CAP_STEP = 1_000_000n;
/** The plain transfers the intrinsic-gas replay looks for: in this many latest blocks, at most REPLAY_MAX of them. */
export const REPLAY_BLOCKS = 300;
/**
 * On a Sonic chain, the transfer search reads up to this many blocks: it needs a transfer that left gas unused, to
 * compare Sonic's unused-gas charge with a real receipt, and few do (5 of 354 plain transfers in about 600 Sonic
 * testnet blocks, 2026-12-21; most wallets give a plain transfer exactly 21,000).
 */
export const SONIC_REPLAY_BLOCKS = 1_200;
/** The blocks the transfer search may read on a chain of `family`. */
export const replayBlocks = (family: ChainFamily): number => (family === 'sonic' ? SONIC_REPLAY_BLOCKS : REPLAY_BLOCKS);
/**
 * How far behind the head the search may fall before it starts again from the new head (every REPLAY_HEAD_EVERY blocks
 * read it asks): on a fast chain a search reading blocks one by one falls behind (on Arbitrum Sepolia, about 0.25 s a
 * block, it was some 150 blocks behind after reading 70 on 2026-12-16), past what a provider keeping only recent state
 * can still simulate on (PublicNode there: about 128 blocks).
 */
export const REPLAY_MAX_LAG = 24n;
export const REPLAY_HEAD_EVERY = 4;
export const REPLAY_MAX = 3;
/** A refused replay is sent again this many times. */
export const REPLAY_RETRIES = 2;
/** What a plain value transfer to an existing account costs under the old rules and Sepolia's new ones alike. */
export const PLAIN_TRANSFER_GAS = 21_000n;
/** A call's overhead before its first opcode under those old rules (21,000 intrinsic gas, 2 for GAS). */
export const CLASSIC_OVERHEAD = PLAIN_TRANSFER_GAS + 2n;
/** Whether a replay set already holds what describeReplay needs: REPLAY_MAX transfers, one of them not PLAIN_TRANSFER_GAS. */
/**
 * Whether a transfer's receipt gas is what a plain 21,000 transfer is charged on a chain of `family`: 21,000, and on
 * Sonic 21,000 plus a tenth of the rest of its gas limit (so a Sonic transfer with a 30,000 limit charged 21,900 is one).
 */
export const atPlainTransferGas = (r: Pick<ReplayTx, 'gasUsed' | 'tx'>, family: ChainFamily = 'ethereum'): boolean => {
  const limit = BigInt(r.tx.gas);
  return limit >= PLAIN_TRANSFER_GAS && r.gasUsed === chargedGas(family, PLAIN_TRANSFER_GAS, limit);
};
/**
 * On a Sonic chain, whether a plain transfer's replay tests the unused-gas charge: its limit leaves at least
 * SONIC_UNUSED_GAS_DIVISOR gas over the 21,000 it uses, so the charge (a tenth of that, rounded down) is at least 1.
 * A limit of 21,001 to 21,009 leaves gas unused but is charged nothing for it: no test of the charge.
 */
export const testsUnusedGasCharge = (r: Pick<ReplayTx, 'tx'>): boolean => BigInt(r.tx.gas) - PLAIN_TRANSFER_GAS >= SONIC_UNUSED_GAS_DIVISOR;
/**
 * The kind of transfer the search wants at least one of: on a Sonic chain one whose replay tests the unused-gas charge
 * (testsUnusedGasCharge), elsewhere one not at a plain transfer's gas.
 */
export const wantedReplay = (r: Pick<ReplayTx, 'gasUsed' | 'tx'>, family: ChainFamily = 'ethereum'): boolean => (family === 'sonic' ? testsUnusedGasCharge(r) : !atPlainTransferGas(r, family));
const replaysEnough = (rs: readonly ReplayTx[], family: ChainFamily): boolean => rs.length >= REPLAY_MAX && rs.some((r) => wantedReplay(r, family));
/** The most transfers collected: REPLAY_MAX of the wanted kind and REPLAY_MAX of the other. */
const keepReplay = (rs: readonly ReplayTx[], next: ReplayTx, family: ChainFamily): boolean => rs.filter((r) => wantedReplay(r, family) === wantedReplay(next, family)).length < REPLAY_MAX;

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
 * N's fee recipient and gas limit; on a Sonic chain no `time`, as the engine sends none there), with no fee: from the
 * burn address, `calls` in order (nonces 0, 1, 2…).
 */
export function gasCapParams(base: GasCapBase, blockSeconds: number, calls: readonly GasCapCall[], family: ChainFamily = 'ethereum'): unknown[] {
  const burn = BURN_ADDRESS.toLowerCase();
  const sent = calls.map((c, i) => ({ from: burn, to: c.code === 'burn' ? GAS_BURN_ADDRESS : GAS_LEFT_ADDRESS, gas: hexQ(c.gas), maxFeePerGas: '0x0', maxPriorityFeePerGas: '0x0', value: '0x0', nonce: hexQ(i), input: '0x' }));
  const time = family === 'sonic' ? {} : { time: hexQ(base.timestamp + BigInt(blockSeconds)) };
  const block = { number: hexQ(base.number + 1n), ...time, gasLimit: hexQ(base.gasLimit), feeRecipient: base.miner, baseFeePerGas: '0x0' };
  const overrides = { [GAS_BURN_ADDRESS]: { code: GAS_BURN_CODE }, [GAS_LEFT_ADDRESS]: { code: GAS_LEFT_CODE }, [burn]: { nonce: '0x0' } };
  return [{ blockStateCalls: [{ blockOverrides: block, stateOverrides: overrides, calls: sent }], traceTransfers: true, validation: true, returnFullTransactions: false }, hexQ(base.number)];
}

/**
 * A failed call's message that says the opcode isn't there: `invalid opcode: SLOTNUM` (Geth's, Sonic's, Nitro's) and
 * `EVM error: NotActivated` or `OpcodeNotFound` (reth's), as every public endpoint of docs/operations.md's pairs without
 * slot numbers that was read on 2026-12-22 gave, each with another text (`out of gas …`) for a call out of gas.
 */
const UNKNOWN_OPCODE = /\binvalid opcode\b|\bNotActivated\b|\bOpcodeNotFound\b/u;

/** The slot-number case's `eth_simulateV1` params on block `base`: the gas-cap case's block, one call, to SLOT_CODE. */
export function slotParams(base: GasCapBase, blockSeconds: number, family: ChainFamily = 'ethereum'): unknown[] {
  const [payload, block] = gasCapParams(base, blockSeconds, [{ code: 'left', gas: 100_000n }], family) as [{ blockStateCalls: [{ stateOverrides: object; calls: [object] }] }, string];
  const [only] = payload.blockStateCalls;
  const placed = { ...only, stateOverrides: { ...only.stateOverrides, [SLOT_ADDRESS]: { code: SLOT_CODE } }, calls: [{ ...only.calls[0], to: SLOT_ADDRESS }] };
  return [{ ...payload, blockStateCalls: [placed] }, block];
}

/**
 * The slot number a contract reads (SLOTNUM, EIP-7843) in one endpoint's simulated block, beside the base block's own
 * `slotNumber` (undefined where the chain's blocks have none). `has`: whether the chain has it, as this endpoint shows
 * it (null: the answer doesn't say). A pass: both have it and the opcode reads the base block's + 1 (the engine's step
 * is one slot, and a block's time is its slot's, missed slots or not); or neither has it (the block has no slot number
 * and the call fails because the opcode isn't there: UNKNOWN_OPCODE; running out of gas, say, shows nothing about it).
 * Everything else fails. `expected`: the chain is known to have it (`PreviewChain.slotNumbers`), so a block without one
 * fails. `local`: a node on the loopback, where anvil's one error for every failed call counts as an unknown opcode.
 */
export function describeSlotNumber(baseSlot: unknown, answer: Answer, { expected = false, local = false }: { expected?: boolean; local?: boolean } = {}): { ok: boolean; line: string; has: boolean | null } {
  const calls = (answer.result as { calls?: { status?: unknown; returnData?: unknown; error?: { code?: unknown; message?: unknown } | null }[] }[] | undefined)?.[0]?.calls;
  const c = Array.isArray(calls) && calls.length === 1 ? calls[0] : undefined;
  if (answer.error !== undefined) return { ok: false, has: null, line: `slot number: the simulation was refused (${JSON.stringify(answer.error).slice(0, 160)})` };
  const read = c?.status === '0x1' && typeof c.returnData === 'string' && /^0x[0-9a-fA-F]{64}$/u.test(c.returnData) ? BigInt(c.returnData) : null;
  if (read === null && c?.status !== '0x0') return { ok: false, has: null, line: 'slot number: the simulation answered in an unexpected shape' };
  if (baseSlot === undefined || baseSlot === null) {
    if (expected) return { ok: false, has: read !== null, line: "slot number: the latest block has none, but this chain's blocks do: this provider leaves it out, or doesn't run the chain's current rules" };
    const why = typeof c?.error?.message === 'string' ? c.error.message : '';
    const unknown = UNKNOWN_OPCODE.test(why) || (local && c?.error?.code === -3200 && why === 'execution failed');
    if (read === null && !unknown) return { ok: false, has: null, line: `slot number: the latest block has none, and SLOTNUM failed in a simulated block for another reason than an unknown opcode (${JSON.stringify(c?.error ?? null).slice(0, 160)}): this doesn't show that the chain has none` };
    if (read === null) return { ok: true, has: false, line: 'slot number: ok, not on this chain (its blocks have none, and SLOTNUM fails in a simulated block)' };
    return { ok: false, has: true, line: `slot number: SLOTNUM reads ${read} in a simulated block, but the latest block has no slot number to check it against: run the probe again later (the chain may be upgrading)` };
  }
  if (typeof baseSlot !== 'string' || !/^0x[0-9a-fA-F]{1,16}$/u.test(baseSlot)) return { ok: false, has: null, line: `slot number: the latest block's is not a number (${JSON.stringify(baseSlot).slice(0, 80)})` };
  const want = BigInt(baseSlot) + 1n;
  if (read === null) return { ok: false, has: true, line: "slot number: the chain's blocks have one, but SLOTNUM fails in a simulated block: this provider doesn't simulate with the chain's current rules" };
  if (read !== want) return { ok: false, has: true, line: `slot number: SLOTNUM reads ${read} in a simulated block, not ${want} (the base block's + 1): a contract could tell this run from a real send` };
  return { ok: true, has: true, line: `slot number: ok, SLOTNUM reads ${read} in a simulated block, the base block's + 1` };
}

/**
 * The probe's first gas-cap request: a full read's gas burnt (`readerGas`, the chain's: MAX_READER_GAS, or more on
 * Arbitrum), then the chain's limit, then 1,000,000 less.
 */
export const gasCapCalls = (maxTxGas: bigint, readerGas = MAX_READER_GAS): GasCapCall[] => [{ code: 'burn', gas: readerGas }, { code: 'left', gas: maxTxGas }, { code: 'left', gas: maxTxGas - GAS_CAP_STEP }];
/** The second: a full read burnt, a call at the chain's limit burnt, then a read's gas: the engine's whole round. */
export const gasPoolCalls = (maxTxGas: bigint, readerGas = MAX_READER_GAS): GasCapCall[] => [{ code: 'burn', gas: readerGas }, { code: 'burn', gas: maxTxGas }, { code: 'left', gas: readerGas }];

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
 *     intrinsic gas changed (a value-0 call is charged 15,000 there), 21,002 on Base and OP Sepolia. On a Sonic chain
 *     the gas used also holds a tenth of the gas the call left unused (core's `chargedGas`): the intrinsic gas is
 *     what that rule, run back from the gas seen, must give exactly.
 * Whether the provider's intrinsic gas is the chain's own is the replay's question (describeReplay).
 */
export function describeGasCap(maxTxGas: bigint, answer: Answer, family: ChainFamily = 'ethereum'): { ok: boolean; line: string; overhead?: bigint } {
  const seen = gasSeen(answer, 3);
  if (typeof seen === 'string') return { ok: false, line: `gas cap: ${seen}` };
  const [, atMax, below] = seen;
  if (!atMax || !below) return { ok: false, line: 'gas cap: a call returning its gas failed' };
  if (atMax.seen - below.seen !== GAS_CAP_STEP) return { ok: false, line: `gas cap: a call asking for ${maxTxGas} saw ${atMax.seen}: this provider lowers a call's gas without saying so` };
  const overhead = maxTxGas - atMax.seen;
  if (family === 'sonic') {
    // The call's real use, if it started as a real send: the intrinsic gas (the overhead less 2 for GAS) and the code's.
    const real = overhead - 2n + GAS_LEFT_EXECUTION;
    const want = real >= 0n && real <= maxTxGas ? chargedGas('sonic', real, maxTxGas) : -1n;
    if (atMax.used !== want) return { ok: false, line: `gas cap: a call asking for ${maxTxGas} started with ${atMax.seen + 2n} and was charged ${atMax.used}, not ${want} (its use plus a tenth of the gas left, Sonic's rule): a contract could tell this run from a real send` };
    return { ok: true, overhead, line: `gas cap: ok, a call asking for ${maxTxGas} (the chain's limit) got all of it, and started as a real send does: overhead ${overhead} (${overhead - 2n} intrinsic gas, 2 for GAS); charged ${atMax.used}, its use plus a tenth of the gas left` };
  }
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
export function describeGasPool(maxTxGas: bigint, overhead: bigint, answer: Answer, readerGas = MAX_READER_GAS): { ok: boolean; line: string } {
  const seen = gasSeen(answer, 3);
  if (typeof seen === 'string') return { ok: false, line: `gas pool: ${seen}` };
  const last = seen[2];
  if (!last) return { ok: false, line: 'gas pool: the last call failed' };
  const want = readerGas - overhead;
  if (last.seen === want) return { ok: true, line: `gas pool: ok, a read after a full read and a call at the chain's limit got all of its ${readerGas}` };
  return { ok: false, line: `gas pool: after a full read and a call asking for ${maxTxGas}, a read asking for ${readerGas} saw ${last.seen}, not ${want}: this provider's gas for one request is too small for the engine's round` };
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

/**
 * For information (never a fail): the simulated block's time in a gas-cap answer against the base block's, beside
 * the step the engine requires (`want`: the chain's block time; on Sonic the simulation's fixed 12 s), so a person
 * sees it if a provider's rule changes (the engine's rounds fail closed then).
 */
export function describeSimulatedTime(baseTimestamp: bigint, answer: Answer, want: number): string {
  const t = (answer.result as { timestamp?: unknown }[] | undefined)?.[0]?.timestamp;
  if (typeof t !== 'string' || !/^0x[0-9a-fA-F]{1,16}$/u.test(t)) return 'simulated block time, for information: not in the answer';
  const step = BigInt(t) - baseTimestamp;
  return `simulated block time, for information: the base block's + ${step} s (the engine requires + ${want} s${step === BigInt(want) ? '' : ': its runs will fail here'})`;
}

/** For information (never a fail): the largest gas limit among the transactions of the blocks read, beside MAX_TX_GAS. */
export function describeLargestGasLimit(largest: bigint, blocks: number, maxTxGas: bigint): string {
  if (blocks === 0 || largest === 0n) return 'gas limits, for information: no transaction read';
  return `gas limits, for information: the largest in the ${blocks} latest block(s) read was ${largest} (the engine's limit here: ${maxTxGas}${largest > maxTxGas ? '; a transaction asking for more gets the amber line' : ''})`;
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
 * value transfer costs that under both), else "not proven", a fail. On a Sonic chain a receipt's gas holds a tenth of
 * the gas the transfer left unused, and so must the replay's; "a plain transfer's gas" is then 21,000 plus that
 * (atPlainTransferGas). A pass there also needs a replay that ran of a transfer charged at least 1 gas for its unused
 * gas (testsUnusedGasCharge: its limit 10 or more over 21,000), the only kind whose receipt shows the charge: else
 * "not proven", a fail, as the charge was never compared with the chain's.
 */
export function describeReplay(replays: readonly { r: ReplayTx; answer: Answer }[], overhead?: bigint, family: ChainFamily = 'ethereum'): { ok: boolean; line: string } {
  if (replays.length === 0) return { ok: false, line: `intrinsic gas: no plain transfer in the latest ${replayBlocks(family)} blocks to replay: run the probe again later` };
  const charged: bigint[] = [];
  const skipped: string[] = [];
  let plain = 0;
  let withLeftover = 0;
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
    if (atPlainTransferGas(r, family)) plain++;
    if (testsUnusedGasCharge(r)) withLeftover++;
  }
  const also = skipped.length === 0 ? '' : `; ${skipped.length} not replayed (${skipped.join('; ')})`;
  // Every replay refused: the provider's own limit (PublicNode's Sepolia endpoint often answers -38026 "Client
  // adjustable limit reached" for a simulation on any block but its latest, measured 2026-12-16), so nothing was
  // checked: a fail, said as such.
  if (charged.length === 0) return { ok: false, line: `intrinsic gas: not checked, this provider refused every replay${also}: it may not simulate on past blocks; run the probe again later` };
  // On a chain whose rules changed (an overhead other than the old 21,002), a value transfer costs 21,000 under the
  // old rules and the new alike: only a transfer the new rules charge differently shows the provider runs them.
  if (overhead !== undefined && overhead !== CLASSIC_OVERHEAD && plain === charged.length) {
    return { ok: false, line: `intrinsic gas: not proven: every transfer replayed cost ${PLAIN_TRANSFER_GAS}, as under the old rules too, and this chain's overhead is ${overhead}: run the probe again later` };
  }
  // Sonic: only a transfer that left gas unused shows the unused-gas charge; with none replayed it wasn't compared.
  if (family === 'sonic' && withLeftover === 0) {
    return { ok: false, line: `intrinsic gas: not proven: no transfer replayed left gas unused, so Sonic's unused-gas charge was not compared with the chain's${also}: run the probe again later` };
  }
  const sonic = family === 'sonic' ? `; ${withLeftover} with gas left over (the unused-gas charge as on the chain)` : '';
  return { ok: true, line: `intrinsic gas: ok, ${charged.length} real transfer(s) replayed, each charged exactly as on the chain (${charged.join(', ')})${sonic}${also}` };
}

/** What an endpoint's CORS answers say: whether the window (on `origin`) may call it, and why not. */
/** The pinned Permit2 code hashes, per chain: @hana-id/core's (evm-preview/permit2-pins.ts), re-exported for the probe's callers. */
export { PERMIT2_CODE_HASHES };

/**
 * The probe's Permit2 line: its code from both endpoints (`0x…` each), against the pinned hash for the chain. On a
 * chain with a pin (every chain the preview covers, D1076's switch-on), only code whose hash is the pin passes: no code
 * there fails too (review of PR 423: Permit2 is deployed on both test chains, so an empty answer means a provider that
 * doesn't serve the chain's real state). No code passes only on a chain with no pin (a local node), where no Permit2
 * row can show. Code matching a pin still awaiting the Tech Lead's re-derive (`awaiting`, default core's
 * PERMIT2_PINS_AWAITING_TECH_LEAD) passes the probe's check but says so, never "the known code".
 */
export function describePermit2(chainId: number, codes: readonly [string, string], pinned: Readonly<Record<number, string>> = PERMIT2_CODE_HASHES, awaiting: readonly number[] = PERMIT2_PINS_AWAITING_TECH_LEAD): { ok: boolean; line: string } {
  const [a, b] = codes.map((c) => c.toLowerCase());
  if (a !== b) return { ok: false, line: 'Permit2: the two endpoints return different code at its address' };
  const want = Object.hasOwn(pinned, chainId) ? pinned[chainId] : undefined;
  if (a === '0x' || a === undefined) {
    if (want !== undefined) return { ok: false, line: `Permit2: no code at its address, expected ${want}: chain ${chainId} has a pinned Permit2, so these endpoints don't serve its real state` };
    // A candidate chain without Permit2 is left out of the preview: it stays out until Permit2 is deployed there and its
    // code hash pinned (no "without Permit2" mode).
    if (isPreviewCandidateChain(chainId)) return { ok: false, line: `Permit2 missing: no code at its address on chain ${chainId}: a chain without Permit2 is left out of the preview` };
    return { ok: true, line: 'Permit2: no code at its address on this chain (no Permit2 row can show: harmless)' };
  }
  if (!/^0x([0-9a-f]{2})+$/u.test(a)) return { ok: false, line: 'Permit2: the code returned is not hex' };
  const hash = `0x${bytesToHex(keccak_256(hexToBytes(a.slice(2))))}`;
  if (want === undefined) return { ok: false, line: `Permit2: code hash ${hash} (both endpoints) is not pinned for chain ${chainId} yet: check it against the verified Permit2 and pin it in PERMIT2_CODE_HASHES` };
  if (want.toLowerCase() !== hash) return { ok: false, line: `Permit2: code hash ${hash}, expected ${want}: not the known Permit2` };
  if (awaiting.includes(chainId)) return { ok: true, line: `Permit2: the pinned code (${hash}), awaiting the Tech Lead's re-derive (docs/operations.md "Permit2 code hash pins"): the chain can't be switched on until then` };
  return { ok: true, line: `Permit2: the known code (${hash})` };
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

const LOOPBACK = ['localhost', '127.0.0.1', '[::1]'];
/** `https://host[:port]` or `http://` on the loopback, nothing after it. */
function isBareOrigin(v: string): boolean {
  try {
    const u = new URL(v);
    return u.origin === v && (u.protocol === 'https:' || (u.protocol === 'http:' && LOOPBACK.includes(u.hostname)));
  } catch {
    return false;
  }
}

/** Runs the probe; returns the exit code. */
export async function evmPreviewProbe(o: ProbeOptions): Promise<number> {
  // A candidate (phase 6) is probed before it can be switched on: the engine runs on it for the probe only. A staff
  // mainnet demo chain likewise, and only those mainnets: the engine runs on one for the demo's window and the probe.
  const candidate = !isPreviewChain(o.chainId) && isPreviewCandidateChain(o.chainId);
  const mainnetDemo = !isPreviewChain(o.chainId) && !candidate && isPreviewMainnetDemoChain(o.chainId);
  if (!isPreviewChain(o.chainId) && !candidate && !mainnetDemo) throw new CliError(`--chain ${o.chainId} is not a chain the preview covers or may try (${PROBE_CHAINS})`);
  if (candidate) o.log(`chain ${o.chainId} is a candidate: the preview doesn't run there yet; a pass here is one of the steps to switch it on (docs/operations.md)`);
  if (mainnetDemo) o.log(`chain ${o.chainId} is a mainnet, for the staff mainnet demo only: the preview doesn't run there yet; read-only calls, nothing is signed or sent; a pass here is one of the steps to switch it on (docs/operations.md)`);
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
  const { maxTxGas, blockSeconds, family, slotNumbers } = (candidate ? PREVIEW_CANDIDATE_CHAINS : mainnetDemo ? PREVIEW_MAINNET_DEMO_CHAINS : PREVIEW_CHAINS)[o.chainId] as PreviewChain;
  const arbitrum = family === 'arbitrum';
  // A full read on this chain (more on Arbitrum: ArbSys and the L1 data fee; and where the slot number is read).
  const fullRead = maxReaderGas(family, slotNumbers);
  type RawBlock = ReplayTx['block'] & { transactions: { hash: string; type: string; from: string; to: string | null; input: string; value: string; gas: string; nonce: string; maxFeePerGas?: string; maxPriorityFeePerGas?: string; accessList?: unknown[]; authorizationList?: unknown[] }[] };
  const replays: ReplayTx[] = [];
  // For information: the largest gas limit among the transactions of the blocks read (beside the engine's limit).
  const gasLimits = { largest: 0n, blocks: 0 };
  // Each endpoint's replays, made as soon as each transfer is found (newest first): a provider that keeps only recent
  // state (PublicNode's Arbitrum Sepolia endpoint simulated on about the latest 128 blocks, 32 s there, on 2026-12-16)
  // can then still replay it. A refusal is retried twice: some providers balance requests over nodes that differ in
  // what they allow. A request that fails outright counts as a refusal (replayed nothing).
  const replayed = new Map<string, { r: ReplayTx; answer: Answer }[]>(o.rpcs.map((u) => [u, []]));
  const simulateRetried = async (url: string, params: unknown[]): Promise<Answer> => {
    const once = async (): Promise<Answer> => {
      try {
        return JSON.parse(await plain(url).send(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_simulateV1', params }), signal())) as Answer;
      } catch (e) {
        return { error: { message: (e as Error).message } };
      }
    };
    let answer = await once();
    for (let k = 0; k < REPLAY_RETRIES && answer.error !== undefined; k++) answer = await once();
    return answer;
  };
  try {
    // Found once, from the first endpoint (public chain data), and replayed on each at once.
    // Newest first; when the head has moved more than REPLAY_MAX_LAG past the block being read, back to the head
    // (the blocks already read skipped), so a transfer is found, and replayed, while it is still recent.
    let top = BigInt(await ask<string>(o.rpcs[0], 'eth_blockNumber', []));
    let n = top;
    const read = new Set<bigint>();
    for (let scanned = 0; scanned < replayBlocks(family) && !replaysEnough(replays, family); scanned++) {
      if (scanned > 0 && scanned % REPLAY_HEAD_EVERY === 0) {
        const head = BigInt(await ask<string>(o.rpcs[0], 'eth_blockNumber', []));
        if (head > top && head - n > REPLAY_MAX_LAG) [top, n] = [head, head];
      }
      while (read.has(n)) n--;
      if (n <= 0n) break;
      read.add(n);
      const at = n--;
      let b: RawBlock;
      try {
        b = await ask<RawBlock>(o.rpcs[0], 'eth_getBlockByNumber', [hexQ(at), true]);
      } catch {
        // A block too large for the reader's answer cap (or one not answered): skipped, the next one read.
        continue;
      }
      // A transfer whose sender or recipient an earlier transaction of the block touched is skipped: the parent's
      // state isn't the state it ran on.
      const touched = new Set<string>();
      gasLimits.blocks++;
      for (const t of b.transactions) {
        if (/^0x[0-9a-fA-F]{1,16}$/u.test(t.gas) && BigInt(t.gas) > gasLimits.largest) gasLimits.largest = BigInt(t.gas);
        const from = t.from.toLowerCase();
        const to = t.to?.toLowerCase() ?? null;
        const plainTx = t.type === '0x2' && to !== null && t.input === '0x' && (t.accessList ?? []).length === 0 && t.authorizationList === undefined && t.maxFeePerGas !== undefined && t.maxPriorityFeePerGas !== undefined;
        const clean = !touched.has(from) && (to === null || !touched.has(to));
        touched.add(from);
        if (to !== null) touched.add(to);
        if (!plainTx || !clean || replaysEnough(replays, family)) continue;
        // A recipient with code would run it: only the intrinsic gas is wanted.
        if ((await ask<string>(o.rpcs[0], 'eth_getCode', [to, hexQ(BigInt(b.number) - 1n)])) !== '0x') continue;
        const receipt = await ask<{ gasUsed: string; status: string; gasUsedForL1?: string }>(o.rpcs[0], 'eth_getTransactionReceipt', [t.hash]);
        // On Arbitrum the receipt's gas includes the L1 data fee as gas (`gasUsedForL1`), which a simulation estimates
        // from the unsigned call rather than the signed bytes: the L1 part is taken out of the receipt's gas, and the
        // replay runs at a zero base fee (Nitro then charges no L1 gas), so only the chain's own gas rules are compared.
        if (arbitrum && (typeof receipt.gasUsedForL1 !== 'string' || !/^0x[0-9a-fA-F]{1,16}$/u.test(receipt.gasUsedForL1))) continue;
        const l2Gas = BigInt(receipt.gasUsed) - (arbitrum ? BigInt(receipt.gasUsedForL1 as string) : 0n);
        const baseFee = arbitrum ? { baseFeePerGas: '0x0' } : b.baseFeePerGas === undefined ? {} : { baseFeePerGas: b.baseFeePerGas };
        const r: ReplayTx = { block: { number: b.number, timestamp: b.timestamp, gasLimit: b.gasLimit, miner: b.miner, ...baseFee }, parent: hexQ(BigInt(b.number) - 1n), tx: { hash: t.hash, from, to, value: t.value, gas: t.gas, nonce: t.nonce, maxFeePerGas: t.maxFeePerGas as string, maxPriorityFeePerGas: t.maxPriorityFeePerGas as string }, gasUsed: l2Gas };
        if (receipt.status !== '0x1' || !keepReplay(replays, r, family)) continue;
        replays.push(r);
        await Promise.all(o.rpcs.map(async (url) => replayed.get(url)?.push({ r, answer: await simulateRetried(url, replayParams(r)) })));
      }
    }
  } catch (e) {
    o.log(`intrinsic gas: reading recent transfers failed (${(e as Error).message})`);
    failures++;
  }
  o.log(describeLargestGasLimit(gasLimits.largest, gasLimits.blocks, maxTxGas));
  const overheads: bigint[] = [];
  const slots: (boolean | null)[] = [];
  for (const url of o.rpcs) {
    const origin = new URL(url).origin;
    const simulate = async (params: unknown[]) => JSON.parse(await plain(url).send(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_simulateV1', params }), signal())) as Answer;
    let base: GasCapBase | null = null;
    let overhead: bigint | undefined;
    let baseSlot: unknown;
    try {
      const h = await ask<{ number: string; timestamp: string; gasLimit: string; miner: string; slotNumber?: unknown }>(url, 'eth_getBlockByNumber', ['latest', false]);
      // The engine's fee recipient: the block's, on Arbitrum always the sequencer.
      base = { number: BigInt(h.number), timestamp: BigInt(h.timestamp), gasLimit: BigInt(h.gasLimit), miner: arbitrum ? ARBITRUM_SEQUENCER : h.miner.toLowerCase() };
      baseSlot = h.slotNumber;
      const capAnswer = await simulate(gasCapParams(base, blockSeconds, gasCapCalls(maxTxGas, fullRead), family));
      o.log(`${origin}: ${describeSimulatedTime(base.timestamp, capAnswer, family === 'sonic' ? SONIC_SIMULATED_BLOCK_SECONDS : blockSeconds)}`);
      const g = describeGasCap(maxTxGas, capAnswer, family);
      o.log(`${origin}: ${g.line}`);
      if (!g.ok) failures++;
      overhead = g.overhead;
      if (overhead !== undefined) {
        overheads.push(overhead);
        const p = describeGasPool(maxTxGas, overhead, await simulate(gasCapParams(base, blockSeconds, gasPoolCalls(maxTxGas, fullRead), family)), fullRead);
        o.log(`${origin}: ${p.line}`);
        if (!p.ok) failures++;
      }
    } catch (e) {
      o.log(`${origin}: gas cap: the check failed (${(e as Error).message})`);
      failures++;
    }
    // For information only: its failure fails nothing.
    if (base !== null && overhead !== undefined && base.gasLimit > maxTxGas) {
      const asked = base.gasLimit - fullRead;
      try {
        o.log(`${origin}: ${describeGasCapInfo(asked, overhead, await simulate(gasCapParams(base, blockSeconds, [{ code: 'burn', gas: fullRead }, { code: 'left', gas: asked }], family)))}`);
      } catch (e) {
        o.log(`${origin}: gas cap, for information: not read (${(e as Error).message})`);
      }
    }
    const d = describeReplay(replayed.get(url) ?? [], overhead, family);
    o.log(`${origin}: ${d.line}`);
    if (!d.ok) failures++;
    // The slot number a contract reads, sent again when refused, as a replay is. No base block read: said above, already
    // a failure.
    if (base !== null) {
      const s = describeSlotNumber(baseSlot, await simulateRetried(url, slotParams(base, blockSeconds, family)), { expected: slotNumbers === true, local: LOOPBACK.includes(new URL(url).hostname) });
      o.log(`${origin}: ${s.line}`);
      if (!s.ok) failures++;
      slots.push(s.has);
    }
  }
  if (slots.includes(true) && slots.includes(false)) {
    o.log('slot number: only one of the two endpoints has it: they run different rules');
    failures++;
  }
  if (overheads.length === 2 && overheads[0] !== overheads[1]) {
    o.log(`gas cap: the two endpoints start a call differently (overhead ${overheads[0]} and ${overheads[1]})`);
    failures++;
  }

  // For information: the chain's block cadence (from the first endpoint), beside the simulated block's time.
  try {
    const top = await ask<{ number: string; timestamp: string }>(o.rpcs[0], 'eth_getBlockByNumber', ['latest', false]);
    const back = BigInt(top.number) > CADENCE_BLOCKS ? CADENCE_BLOCKS : BigInt(top.number);
    const old = await ask<{ timestamp: string }>(o.rpcs[0], 'eth_getBlockByNumber', [hexQ(BigInt(top.number) - back), false]);
    o.log(describeCadence(back, BigInt(top.timestamp) - BigInt(old.timestamp), family === 'sonic' ? SONIC_SIMULATED_BLOCK_SECONDS : blockSeconds));
  } catch (e) {
    o.log(`block cadence, for information: not read (${(e as Error).message})`);
  }

  // For information: how far apart the two endpoints' latest blocks are (a fast chain leaves the gap less time).
  const gaps: [bigint, bigint][] = [];
  for (let i = 0; i < GAP_SAMPLES; i++) {
    if (i > 0) await new Promise((r) => setTimeout(r, o.gapIntervalMs ?? 300));
    try {
      const [x, y] = await Promise.all(o.rpcs.map((u) => ask<string>(u, 'eth_blockNumber', [])));
      gaps.push([BigInt(x as string), BigInt(y as string)]);
    } catch {
      // A sample not read is left out (for information only).
    }
  }
  o.log(describeGap(gaps, maxBlockGap(o.chainId)));

  // On an Arbitrum chain: the L1 data price, so that a pass never reads as "the L1 data fee was checked" when the
  // price is 0 and the fee runs could not show it.
  let l1NotExercised = false;
  if (arbitrum) {
    try {
      const answers = (await Promise.all(o.rpcs.map((u) => ask<string>(u, 'eth_call', [{ to: ARBGASINFO_ADDRESS, data: L1_PRICE_SELECTOR }, 'latest'])))) as [string, string];
      const l = describeL1Price(answers);
      o.log(l.line);
      if (!l.ok) failures++;
      l1NotExercised = !l.exercised;
    } catch (e) {
      o.log(`L1 data fee: reading the price failed (${(e as Error).message}): the probe can't say whether the L1 data fee was exercised`);
      failures++;
      l1NotExercised = true;
    }
  }

  // The fee transactions pay the latest block's base fee (one plain, one with a tip, one with data), if the burn
  // address can.
  let feeCap: bigint | null = null;
  let notTried = '';
  let balance = 0n;
  try {
    const block = await ask<{ baseFeePerGas?: string; miner?: string }>(o.rpcs[0], 'eth_getBlockByNumber', ['latest', false]);
    balance = BigInt(await ask<string>(o.rpcs[0], 'eth_getBalance', [BURN_ADDRESS, 'latest']));
    const base = block.baseFeePerGas === undefined ? 0n : BigInt(block.baseFeePerGas);
    if (arbitrum && typeof block.miner === 'string') o.log(describeMiner(block.miner));
    if (base === 0n) notTried = 'the latest block has no base fee';
    else if (balance < PROBE_GAS * base * 2n) notTried = 'the burn address holds too little coin on this chain to pay it';
    else feeCap = base;
  } catch (e) {
    o.log(`${new URL(o.rpcs[0]).origin}: reading the base fee failed (${(e as Error).message})`);
    return 1;
  }

  type Check = [string, DecodedEip1559Tx, (r: PreviewRun) => { ok: boolean; line: string }];
  const checks: Check[] = [['no fee', probeTx(o.chainId), describeRun]];
  const owed: string[] = [];
  if (feeCap !== null) {
    checks.push([`base fee ${feeCap} wei`, probeTx(o.chainId, feeCap), describeFeeRun]);
    // The tip and data runs, when the burn address can pay their most (twice, as for the base fee).
    const more: Check[] = [
      [`base fee ${feeCap} wei and a tip of ${feeCap} wei`, probeTx(o.chainId, 2n * feeCap, feeCap), describeFeeRun],
      [`base fee ${feeCap} wei and ${PROBE_DATA_BYTES} bytes of data`, probeTx(o.chainId, feeCap, 0n, probeData()), (r) => describeDataRun(r, family)],
    ];
    for (const c of more) {
      if (balance >= c[1].gasLimit * c[1].maxFeePerGas * 2n) checks.push(c);
      else owed.push(c[0]);
    }
  }
  // The coin send, last: the chain's own log of a coin move, if it writes one, in a run.
  if (balance >= PROBE_SEND_WEI) checks.push([`a send of ${PROBE_SEND_WEI} wei`, probeSendTx(o.chainId), describeSendRun]);
  for (const [what, tx, describe] of checks) {
    const runs: [string, [PreviewTransport, PreviewTransport]][] = [
      ...o.rpcs.map((url, i): [string, [PreviewTransport, PreviewTransport]] => [`${new URL(url).origin} alone`, [recorded(url, `${i}a`), recorded(url, `${i}b`)]]),
      ['both together', [recorded(o.rpcs[0], 'pair'), recorded(o.rpcs[1], 'pair')]],
    ];
    for (const [label, endpoints] of runs) {
      const started = Date.now();
      const run = await previewSource({ chainId: o.chainId, endpoints, ...(candidate ? { probeCandidate: true } : {}), ...(mainnetDemo ? { mainnetDemo: true } : {}) }).run({ chainId: o.chainId, from: BURN_ADDRESS, tx }, signal());
      const r = describe(run);
      o.log(`${what}, ${label}: ${r.line} (${Date.now() - started} ms)`);
      if (!r.ok) failures++;
    }
  }
  if (feeCap === null) o.log(`base fee: not tried (${notTried})`);
  if (balance < PROBE_SEND_WEI) o.log(`a send of ${PROBE_SEND_WEI} wei: not tried (the burn address holds no coin on this chain)`);
  for (const what of owed) o.log(`${what}: not tried (the burn address holds too little coin on this chain to pay it)`);
  // A candidate (phase 6), or a mainnet demo chain, can't pass with a fee check owed: they are the checks that would
  // show a provider charging a fee in the simulation that the engine doesn't count (an L1 data fee apart from the gas),
  // or not collecting a tip it counts (security review of PR 455).
  if ((feeCap === null || owed.length > 0) && (candidate || mainnetDemo)) {
    o.log(`base fee: required on a ${candidate ? 'candidate' : 'mainnet demo'} chain, with its tip and data runs (it stays out until they run and pass)`);
    failures++;
  }
  if (o.record) {
    // The bundle a person copies to packages/core/test/evm-preview/recordings-real.json (the parser's tests run over it).
    const bundle = { _about: `REAL answers recorded by scripts/evm-preview-probe.ts --record on ${new Date().toISOString().slice(0, 10)} (chain ${o.chainId}; only the burn address and public block data)`, real: true, chainId: o.chainId, origin: o.origin, cors, records: all };
    writeFileSync(join(o.record, 'recordings.json'), `${JSON.stringify(bundle, null, 2)}\n`);
  }
  const caveats = [...(feeCap === null || owed.length > 0 ? ['a fee check was not tried: see above'] : []), ...(arbitrum && l1NotExercised ? ['the L1 data fee was not exercised: its price was 0'] : [])];
  o.log(failures === 0 ? `result: both endpoints support the preview on this chain${caveats.length === 0 ? '' : ` (${caveats.join('; ')})`}` : `result: ${failures} check(s) failed: see above${arbitrum && l1NotExercised ? ' (the L1 data fee was not exercised: its price was 0)' : ''}`);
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
