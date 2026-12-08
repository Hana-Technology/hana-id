// evm-preview-probe.ts's body: checks, once and by hand, whether two public test-network endpoints answer the EVM
// preview's simulation the way the engine needs (D976: decisions 1 and 6; a free-tier account only if this shows a
// gap). A person runs it; nothing schedules it.
//
// What it sends, and nothing else: `eth_chainId`, `eth_getBlockByNumber`, `eth_getBalance` of the burn address, and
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
// `--record <dir>` writes each request and raw answer there (for the parser's recorded fixtures); they hold only the
// burn address and public block data.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DecodedEip1559Tx } from '@hana-id/core/decode';
import { type PreviewRun, type PreviewTransport, fetchTransport, isEndpointUrl, isPreviewChain, previewSource } from '@hana-id/core/evm-preview';
import { CliError, parseCli } from './cli.ts';

export const EVM_PREVIEW_PROBE_USAGE = `Usage: evm-preview-probe.ts --chain <id> --rpc <url> --rpc <url> [--record <dir>] [--timeout-ms <n>]
  Tries the EVM preview's simulation on two endpoints of a test network (11155111 Sepolia, 84532 Base Sepolia):
  each alone, then both together. Sends only a zero-value, zero-fee call from the burn address 0x…dEaD to itself.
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
  record?: string;
  timeoutMs?: number;
  log: (line: string) => void;
  fetchImpl?: typeof fetch;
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

/** Runs the probe; returns the exit code. */
export async function evmPreviewProbe(o: ProbeOptions): Promise<number> {
  if (!isPreviewChain(o.chainId)) throw new CliError(`--chain ${o.chainId} is not a chain the preview covers (11155111, 84532)`);
  for (const u of o.rpcs) if (!isEndpointUrl(u)) throw new CliError(`--rpc ${u}: must be https with no credentials (http only on the loopback)`);
  if (new URL(o.rpcs[0]).origin === new URL(o.rpcs[1]).origin) throw new CliError('the two --rpc endpoints must be different origins');
  const timeoutMs = o.timeoutMs ?? 15_000;
  if (o.record) mkdirSync(o.record, { recursive: true });
  let n = 0;
  const recorded = (url: string, label: string): PreviewTransport => {
    const t = fetchTransport(url, o.fetchImpl);
    return {
      name: `${t.name}#${label}`,
      async send(body, signal) {
        const text = await t.send(body, signal);
        if (o.record) {
          const method = (JSON.parse(body) as { method: string }).method;
          writeFileSync(join(o.record, `${String(++n).padStart(2, '0')}-${new URL(url).hostname}-${method}.json`), `${JSON.stringify({ url: t.name, request: JSON.parse(body), answer: text }, null, 2)}\n`);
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
      const run = await previewSource({ chainId: o.chainId, endpoints }).run({ chainId: o.chainId, from: BURN_ADDRESS, tx }, signal());
      const r = describe(run);
      o.log(`${what}, ${label}: ${r.line} (${Date.now() - started} ms)`);
      if (!r.ok) failures++;
    }
  }
  if (feeCap === null) o.log(`base fee: not tried (${notTried})`);
  o.log(failures === 0 ? `result: both endpoints support the preview on this chain${feeCap === null ? ' (the fee check was not tried: see above)' : ''}` : `result: ${failures} check(s) failed: see above`);
  return failures === 0 ? 0 : 1;
}

/** The CLI: parses argv and runs the probe. */
export async function evmPreviewProbeCli(argv: readonly string[], log: (line: string) => void): Promise<number> {
  const args = parseCli(argv, { strings: ['chain', 'record', 'timeout-ms'], multiple: ['rpc'] });
  const chain = args.required('chain');
  if (!/^[0-9]+$/u.test(chain)) throw new CliError('--chain must be a number');
  const rpcs = args.list('rpc');
  if (rpcs.length !== 2) throw new CliError('give exactly two --rpc endpoints, from different companies');
  const record = args.str('record');
  return evmPreviewProbe({ chainId: Number(chain), rpcs: [rpcs[0] as string, rpcs[1] as string], ...(record ? { record } : {}), timeoutMs: args.int('timeout-ms', 15_000, { min: 1000, max: 120_000 }), log });
}
