// The EVM preview probe (scripts/evm-preview-probe.ts), against a LOCAL anvil only (Base Sepolia's chain id, the
// listed tokens' addresses given a token's code): what it sends, what it reports, its refusals, and --record.
// Nothing here talks to a public network.
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BURN_ADDRESS, describeFeeRun, describeRun, evmPreviewProbe, evmPreviewProbeCli, probeTx } from '../lib/evm-preview-probe.ts';
import { CliError } from '../lib/cli.ts';
import { type Anvil, FOUNDRY_MISSING, startAnvil } from './anvil.ts';

const BASE_SEPOLIA = 84532;
const LISTED = ['0x036CbD53842c5426634e7929541eC2318f3dCF7e', '0x808456652fdb597867f38412077A9182bf77359F'];
const TOKEN_CODE = (JSON.parse(readFileSync(new URL('../../packages/core/test-anvil/evm-preview/fixtures/artifacts.json', import.meta.url), 'utf8')) as { contracts: { PlainToken: { runtime: string } } }).contracts.PlainToken.runtime;

describe('evm-preview-probe: arguments', () => {
  it('refuses a chain the preview doesn\'t cover, one endpoint, the same origin twice, plain http off the loopback', async () => {
    const log = () => undefined;
    await expect(evmPreviewProbeCli(['--chain', '8453', '--rpc', 'https://a.example', '--rpc', 'https://b.example'], log)).rejects.toThrow(CliError);
    await expect(evmPreviewProbeCli(['--chain', '84532', '--rpc', 'https://a.example'], log)).rejects.toThrow(/exactly two/u);
    await expect(evmPreviewProbeCli(['--chain', '84532', '--rpc', 'https://a.example/x', '--rpc', 'https://a.example/y'], log)).rejects.toThrow(/different origins/u);
    await expect(evmPreviewProbeCli(['--chain', '84532', '--rpc', 'http://a.example', '--rpc', 'https://b.example'], log)).rejects.toThrow(/https/u);
    await expect(evmPreviewProbeCli(['--chain', 'x', '--rpc', 'https://a.example', '--rpc', 'https://b.example'], log)).rejects.toThrow(CliError);
  });

  it('its transactions: zero value, no data, the burn address to itself; no fee, or the base fee and no tip', () => {
    expect(probeTx(BASE_SEPOLIA)).toMatchObject({ to: BURN_ADDRESS, value: 0n, data: '0x', maxFeePerGas: 0n, maxPriorityFeePerGas: 0n, chainId: 84532n });
    expect(probeTx(BASE_SEPOLIA, 7n)).toMatchObject({ to: BURN_ADDRESS, value: 0n, data: '0x', maxFeePerGas: 7n, maxPriorityFeePerGas: 0n, maxFeeWei: 7n * 30_000n });
  });

  it('describes a changed balance or a charge as a gap', () => {
    expect(describeRun({ kind: 'ok', baseBlock: 1n, gasUsed: 21000n, feePaidWei: 0n, deltas: [{ asset: { kind: 'native' }, before: 5n, after: 4n }] }).ok).toBe(false);
    expect(describeRun({ kind: 'reverted', baseBlock: 1n, why: 'insufficient_funds' }).ok).toBe(false);
    expect(describeRun({ kind: 'unavailable', why: 'unsupported' })).toEqual({ ok: false, line: 'unavailable (unsupported)' });
    // The fee run: the coin must fall by exactly the fee counted, and a fee must be counted.
    const coin = (before: bigint, after: bigint, fee: bigint) => ({ kind: 'ok' as const, baseBlock: 1n, gasUsed: 21000n, feePaidWei: fee, deltas: [{ asset: { kind: 'native' as const }, before, after }] });
    expect(describeFeeRun(coin(100n, 90n, 10n)).ok).toBe(true);
    expect(describeFeeRun(coin(100n, 89n, 10n)).ok).toBe(false); // an L1 fee the engine doesn't count
    expect(describeFeeRun(coin(100n, 100n, 0n)).ok).toBe(false); // the base fee override not applied
  });
});

describe.skipIf(FOUNDRY_MISSING !== null && process.env.HANA_ANVIL_REQUIRED !== '1')('evm-preview-probe on a local anvil', () => {
  let a: Anvil;
  let b: Anvil;
  const dir = mkdtempSync(join(tmpdir(), 'hana-evm-probe-'));
  beforeAll(async () => {
    [a, b] = await Promise.all([startAnvil({ chainId: BASE_SEPOLIA }), startAnvil({ chainId: BASE_SEPOLIA })]);
    // Both nodes must hold the same chain for the pair to agree: b forks a.
    await b.stop();
    b = await startAnvil({ chainId: BASE_SEPOLIA, args: ['--fork-url', a.url] });
    for (const node of [a, b]) for (const t of LISTED) await node.rpc('anvil_setCode', [t, TOKEN_CODE]);
  });
  afterAll(async () => {
    await Promise.all([a?.stop(), b?.stop()]);
    rmSync(dir, { recursive: true, force: true });
  });

  it('each endpoint alone, then both: every balance unchanged; --record writes only the burn address and public data', async () => {
    const lines: string[] = [];
    const sent: string[] = [];
    const fetchImpl: typeof fetch = async (url, init) => {
      sent.push(String(init?.body));
      return fetch(url, init);
    };
    // Both on the loopback: different ports are different origins.
    // Unfunded, the burn address can't pay the base fee: that check is said not to be tried.
    const unfunded: string[] = [];
    expect(await evmPreviewProbe({ chainId: BASE_SEPOLIA, rpcs: [a.url, b.url], log: (l) => unfunded.push(l) })).toBe(0);
    expect(unfunded.join('\n')).toContain('base fee: not tried (the burn address holds too little coin on this chain to pay it)');
    // Funded (on these local nodes only), both checks run.
    for (const node of [a, b]) await node.rpc('anvil_setBalance', [BURN_ADDRESS, `0x${(10n ** 18n).toString(16)}`]);
    const code = await evmPreviewProbe({ chainId: BASE_SEPOLIA, rpcs: [a.url, b.url], record: dir, log: (l) => lines.push(l), fetchImpl });
    expect(lines.join('\n')).toContain('no fee, both together: ok');
    expect(lines.join('\n')).toMatch(/base fee [1-9][0-9]* wei, both together: ok: block [0-9]+, gas 21000, fee [1-9][0-9]* wei, exactly what left the account/u);
    expect(lines.at(-1)).toBe('result: both endpoints support the preview on this chain');
    expect(code).toBe(0);
    // What went out: only these methods, and no address but the burn address, the listed tokens and the engine's own.
    expect(new Set(sent.map((s) => (JSON.parse(s) as { method: string }).method))).toEqual(new Set(['eth_chainId', 'eth_getBlockByNumber', 'eth_getBalance', 'eth_simulateV1']));
    const fees = new Set<string>();
    for (const s of sent) {
      const sim = JSON.parse(s) as { method: string; params: [{ blockStateCalls: { blockOverrides: { baseFeePerGas: string }; calls: { from: string; to: string; value: string; maxFeePerGas: string }[] }[] }] };
      if (sim.method !== 'eth_simulateV1') continue;
      const block = sim.params[0].blockStateCalls[0];
      const user = block?.calls[1];
      expect(user).toMatchObject({ from: BURN_ADDRESS.toLowerCase(), to: BURN_ADDRESS.toLowerCase(), value: '0x0', input: '0x', maxPriorityFeePerGas: '0x0' });
      fees.add(`${user?.maxFeePerGas} ${block?.blockOverrides.baseFeePerGas}`);
    }
    // The no-fee run (base fee override 0) and the base-fee run (a non-zero override, equal to the transaction's cap
    // or N's own base fee below it).
    expect([...fees].some((f) => f === '0x0 0x0')).toBe(true);
    expect([...fees].some((f) => !f.startsWith('0x0 ') && !f.endsWith(' 0x0'))).toBe(true);
    const files = readdirSync(dir);
    expect(files.length).toBeGreaterThanOrEqual(12);
    for (const f of files) {
      const rec = JSON.parse(readFileSync(join(dir, f), 'utf8')) as { request: { method: string }; answer: string };
      expect(['eth_getBlockByNumber', 'eth_simulateV1']).toContain(rec.request.method);
    }
  });

  it('a node that isn\'t the chain asked for fails the probe', async () => {
    const other = await startAnvil({ chainId: 11155111 });
    try {
      const lines: string[] = [];
      expect(await evmPreviewProbe({ chainId: BASE_SEPOLIA, rpcs: [a.url, other.url], log: (l) => lines.push(l) })).toBe(1);
      expect(lines.join('\n')).toMatch(/chain id "0xaa36a7", expected 84532/u);
    } finally {
      await other.stop();
    }
  });
});
