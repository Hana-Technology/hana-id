// evm-preview-probe.ts's body: checks, once and by hand, whether two public test-network endpoints answer the EVM
// preview's simulation the way the engine needs (D976: decisions 1 and 6; a free-tier account only if this shows a
// gap). A person runs it; nothing schedules it.
//
// What it sends, and nothing else: `eth_chainId`, `eth_getBlockByNumber`, and the engine's own `eth_simulateV1` rounds
// for ONE harmless transaction: a zero-value, zero-fee call from the burn address 0x…dEaD to itself, with no data. No
// key, no project data, no user address, no app or session. `eth_simulateV1` sends nothing to the network: it runs
// on a copy. The answers are public chain data.
//
// It runs the engine three times: each endpoint paired with itself (does this provider answer at all, and as the
// engine's strict reader expects?), then the two together (do they agree?). For the zero-value, zero-fee call every
// balance must come back unchanged: a change means the provider charges something the engine doesn't count (an OP
// Stack chain's L1 data fee, say), which phase 2 must know before showing rows. `--record <dir>` writes each request
// and raw answer there (for the parser's recorded fixtures); they hold only the burn address and public block data.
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

/** The probe's one transaction: to itself, no value, no data, no fee, the intrinsic gas plus room. */
export function probeTx(chainId: number): DecodedEip1559Tx {
  return {
    type: 'eip1559',
    chainId: BigInt(chainId),
    nonce: 0n,
    gasLimit: 30_000n,
    to: BURN_ADDRESS,
    value: 0n,
    data: '0x',
    selector: null,
    call: null,
    maxFeeWei: 0n,
    maxPriorityFeePerGas: 0n,
    maxFeePerGas: 0n,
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

/** One line for a run: its kind, and what it means for phase 2. */
export function describeRun(run: PreviewRun): { ok: boolean; line: string } {
  const json = (v: unknown) => JSON.stringify(v, (_, x) => (typeof x === 'bigint' ? x.toString() : x));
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

  for (const url of o.rpcs) {
    const origin = new URL(url).origin;
    // The chain id, plainly, first.
    try {
      const t = fetchTransport(url, o.fetchImpl);
      const answer = JSON.parse(await t.send(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] }), signal())) as { result?: string };
      if (answer.result === undefined || BigInt(answer.result) !== BigInt(o.chainId)) {
        o.log(`${origin}: chain id ${JSON.stringify(answer.result ?? null)}, expected ${o.chainId}`);
        failures++;
        continue;
      }
    } catch (e) {
      o.log(`${origin}: eth_chainId failed (${(e as Error).message})`);
      failures++;
      continue;
    }
    const started = Date.now();
    const run = await previewSource({ chainId: o.chainId, endpoints: [recorded(url, 'a'), recorded(url, 'b')] }).run({ chainId: o.chainId, from: BURN_ADDRESS, tx: probeTx(o.chainId) }, signal());
    const r = describeRun(run);
    o.log(`${origin} alone: ${r.line} (${Date.now() - started} ms)`);
    if (!r.ok) failures++;
  }

  const started = Date.now();
  const pair = await previewSource({ chainId: o.chainId, endpoints: [recorded(o.rpcs[0], 'pair'), recorded(o.rpcs[1], 'pair')] }).run({ chainId: o.chainId, from: BURN_ADDRESS, tx: probeTx(o.chainId) }, signal());
  const r = describeRun(pair);
  o.log(`both together: ${r.line} (${Date.now() - started} ms)`);
  if (!r.ok) failures++;
  o.log(failures === 0 ? 'result: both endpoints support the preview on this chain' : `result: ${failures} check(s) failed: see above`);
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
