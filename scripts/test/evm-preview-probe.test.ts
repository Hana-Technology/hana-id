// The EVM preview probe (scripts/evm-preview-probe.ts), against a LOCAL anvil only (Base Sepolia's chain id, the
// listed tokens' addresses given a token's code): what it sends, what it reports, its refusals, and --record.
// Nothing here talks to a public network.
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { keccak_256 } from '@noble/hashes/sha3';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { HARMLESS_NOTES, MAX_READER_GAS, MAX_TX_GAS, PERMIT2_ADDRESS, PREVIEW_CANDIDATE_CHAINS, PREVIEW_CHAINS } from '@hana-id/core/evm-preview';
import { BURN_ADDRESS, GAS_BURN_ADDRESS, GAS_BURN_CODE, GAS_CAP_STEP, GAS_LEFT_ADDRESS, GAS_LEFT_CODE, PERMIT2_CODE_HASHES, corsCheck, describeFeeRun, describeGasCap, describeGasCapInfo, describeHarmlessNote, describePermit2, describeRun, evmPreviewProbe, evmPreviewProbeCli, gasCapParams, probeTx } from '../lib/evm-preview-probe.ts';
import { CliError } from '../lib/cli.ts';
import { type Anvil, FOUNDRY_MISSING, startAnvil } from './anvil.ts';

const BASE_SEPOLIA = 84532;
const SEPOLIA = 11155111;
/** Phase 6's candidate: the probe may try it; the preview doesn't run there. */
const OP_SEPOLIA = 11155420;
/** Permit2's runtime code as public endpoints returned it on 2026-12-15 (public chain data; docs/operations.md "Permit2 code hash pins"). */
/** WETH9's runtime code as public endpoints returned it on 2026-12-16 (public chain data; D1101's harmless notes). */
const WETH_CODE = (JSON.parse(readFileSync(new URL('./fixtures/harmless-notes-code.json', import.meta.url), 'utf8')) as { code: Record<number, string> }).code;
const PERMIT2_CODE = (JSON.parse(readFileSync(new URL('./fixtures/permit2-code.json', import.meta.url), 'utf8')) as { code: Record<number, string> }).code;
/** The auth pages' origin the window calls from (any bare origin: anvil allows every origin). */
const ORIGIN = 'https://auth.example';
const LISTED = ['0x036CbD53842c5426634e7929541eC2318f3dCF7e', '0x808456652fdb597867f38412077A9182bf77359F'];
const TOKEN_CODE = (JSON.parse(readFileSync(new URL('../../packages/core/test-anvil/evm-preview/fixtures/artifacts.json', import.meta.url), 'utf8')) as { contracts: { PlainToken: { runtime: string } } }).contracts.PlainToken.runtime;

describe('evm-preview-probe: arguments', () => {
  it('refuses a chain the preview doesn\'t cover, one endpoint, the same origin twice, plain http off the loopback', async () => {
    const log = () => undefined;
    await expect(evmPreviewProbeCli(['--chain', '8453', '--rpc', 'https://a.example', '--rpc', 'https://b.example', '--origin', ORIGIN], log)).rejects.toThrow(CliError);
    await expect(evmPreviewProbeCli(['--chain', '84532', '--rpc', 'https://a.example'], log)).rejects.toThrow(/exactly two/u);
    await expect(evmPreviewProbeCli(['--chain', '84532', '--rpc', 'https://a.example/x', '--rpc', 'https://a.example/y', '--origin', ORIGIN], log)).rejects.toThrow(/different origins/u);
    await expect(evmPreviewProbeCli(['--chain', '84532', '--rpc', 'http://a.example', '--rpc', 'https://b.example', '--origin', ORIGIN], log)).rejects.toThrow(/https/u);
    await expect(evmPreviewProbeCli(['--chain', 'x', '--rpc', 'https://a.example', '--rpc', 'https://b.example', '--origin', ORIGIN], log)).rejects.toThrow(CliError);
    // The window's origin is required, and must be a bare origin.
    await expect(evmPreviewProbeCli(['--chain', '84532', '--rpc', 'https://a.example', '--rpc', 'https://b.example'], log)).rejects.toThrow(/origin/u);
    for (const bad of ['https://auth.example/', 'https://auth.example/x', 'http://auth.example', 'auth.example']) await expect(evmPreviewProbeCli(['--chain', '84532', '--rpc', 'https://a.example', '--rpc', 'https://b.example', '--origin', bad], log)).rejects.toThrow(/--origin/u);
  });

  it('its transactions: zero value, no data, the burn address to itself; no fee, or the base fee and no tip', () => {
    expect(probeTx(BASE_SEPOLIA)).toMatchObject({ to: BURN_ADDRESS, value: 0n, data: '0x', maxFeePerGas: 0n, maxPriorityFeePerGas: 0n, chainId: 84532n });
    expect(probeTx(BASE_SEPOLIA, 7n)).toMatchObject({ to: BURN_ADDRESS, value: 0n, data: '0x', maxFeePerGas: 7n, maxPriorityFeePerGas: 0n, maxFeeWei: 7n * 30_000n });
  });

  it('CORS (review L4 of PR 265): the preflight and the POST must both allow the window’s origin', async () => {
    const answer = (pre: Record<string, string>, post: Record<string, string>, status = 200) => {
      const sent: { method: string; headers: Record<string, string> }[] = [];
      const f = (async (_url: string, init: RequestInit) => {
        sent.push({ method: String(init.method), headers: init.headers as Record<string, string> });
        return new Response(init.method === 'OPTIONS' ? null : '{"jsonrpc":"2.0","id":1,"result":"0x14a34"}', { status: init.method === 'OPTIONS' ? status : 200, headers: init.method === 'OPTIONS' ? pre : post });
      }) as unknown as typeof fetch;
      return { f, sent };
    };
    const good = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type', 'access-control-allow-methods': 'GET,POST' };
    const { f, sent } = answer(good, { 'access-control-allow-origin': '*' });
    const ok = await corsCheck('https://a.example', ORIGIN, f, AbortSignal.timeout(5000));
    expect(ok.ok).toBe(true);
    expect(sent).toEqual([
      { method: 'OPTIONS', headers: { origin: ORIGIN, 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type' } },
      { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' } },
    ]);
    // Exactly the origin, and no methods header (POST is a simple method), also pass.
    expect((await corsCheck('https://a.example', ORIGIN, answer({ 'access-control-allow-origin': ORIGIN, 'access-control-allow-headers': 'Content-Type' }, { 'access-control-allow-origin': ORIGIN }).f, AbortSignal.timeout(5000))).ok).toBe(true);
    const fails: [Record<string, string>, Record<string, string>, number, RegExp][] = [
      [{}, { 'access-control-allow-origin': '*' }, 200, /preflight doesn't allow https:\/\/auth\.example/u],
      [{ ...good, 'access-control-allow-origin': 'https://other.example' }, { 'access-control-allow-origin': '*' }, 200, /preflight doesn't allow/u],
      [{ ...good, 'access-control-allow-headers': 'x-api-key' }, { 'access-control-allow-origin': '*' }, 200, /content-type header/u],
      [{ ...good, 'access-control-allow-methods': 'GET' }, { 'access-control-allow-origin': '*' }, 200, /doesn't allow POST/u],
      [good, {}, 200, /POST's answer doesn't allow/u],
      [good, { 'access-control-allow-origin': '*' }, 405, /preflight answered 405/u],
    ];
    for (const [pre, post, status, why] of fails) {
      const r = await corsCheck('https://a.example', ORIGIN, answer(pre, post, status).f, AbortSignal.timeout(5000));
      expect(r.ok, String(why)).toBe(false);
      expect(r.line).toMatch(why);
    }
  });

  it('describes a changed balance or a charge as a gap', () => {
    expect(describeRun({ kind: 'ok', permissions: [], items: [], counts: [], baseBlock: 1n, gasUsed: 21000n, feePaidWei: 0n, deltas: [{ asset: { kind: 'native' }, before: 5n, after: 4n }] }).ok).toBe(false);
    expect(describeRun({ kind: 'reverted', baseBlock: 1n, why: 'insufficient_funds' }).ok).toBe(false);
    expect(describeRun({ kind: 'unavailable', why: 'unsupported' })).toEqual({ ok: false, line: 'unavailable (unsupported)' });
    // The fee run: the coin must fall by exactly the fee counted, and a fee must be counted.
    const coin = (before: bigint, after: bigint, fee: bigint) => ({ kind: 'ok' as const, permissions: [], items: [], counts: [], baseBlock: 1n, gasUsed: 21000n, feePaidWei: fee, deltas: [{ asset: { kind: 'native' as const }, before, after }] });
    expect(describeFeeRun(coin(100n, 90n, 10n)).ok).toBe(true);
    expect(describeFeeRun(coin(100n, 89n, 10n)).ok).toBe(false); // an L1 fee the engine doesn't count
    expect(describeFeeRun(coin(100n, 100n, 0n)).ok).toBe(false); // the base fee override not applied
  });

  it('D1102’s gas-cap case: its request in the engine’s shape, with no fee; a pass only when the two calls’ gas differs by exactly the step', () => {
    const base = { number: 100n, timestamp: 1_000n, gasLimit: 60_000_000n, miner: '0x4200000000000000000000000000000000000011' };
    const max = MAX_TX_GAS[BASE_SEPOLIA] as bigint;
    const [payload, at] = gasCapParams(base, 2, [MAX_READER_GAS, max, max - GAS_CAP_STEP]) as [{ blockStateCalls: { blockOverrides: Record<string, string>; stateOverrides: Record<string, unknown>; calls: Record<string, string>[] }[]; validation: boolean }, string];
    expect(at).toBe('0x64');
    expect(payload.validation).toBe(true);
    const block = payload.blockStateCalls[0]!;
    expect(block.blockOverrides).toEqual({ number: '0x65', time: '0x3ea', gasLimit: '0x3938700', feeRecipient: base.miner, baseFeePerGas: '0x0' });
    expect(block.stateOverrides).toEqual({ [GAS_BURN_ADDRESS]: { code: GAS_BURN_CODE }, [GAS_LEFT_ADDRESS]: { code: GAS_LEFT_CODE }, [BURN_ADDRESS.toLowerCase()]: { nonce: '0x0' } });
    expect(block.calls.map((c) => [c.to, BigInt(c.gas as string), c.nonce, c.maxFeePerGas, c.value, c.input, c.from])).toEqual([
      [GAS_BURN_ADDRESS, MAX_READER_GAS, '0x0', '0x0', '0x0', '0x', BURN_ADDRESS.toLowerCase()],
      [GAS_LEFT_ADDRESS, max, '0x1', '0x0', '0x0', '0x', BURN_ADDRESS.toLowerCase()],
      [GAS_LEFT_ADDRESS, max - GAS_CAP_STEP, '0x2', '0x0', '0x0', '0x', BURN_ADDRESS.toLowerCase()],
    ]);
    const word = (n: bigint) => `0x${n.toString(16).padStart(64, '0')}`;
    const answer = (...seen: (bigint | null)[]) => ({ result: [{ calls: [{ status: '0x0', returnData: '0x' }, ...seen.map((n) => (n === null ? { status: '0x0', returnData: '0x' } : { status: '0x1', returnData: word(n) }))] }] });
    // Full gas: the two differ by the step, whatever the chain's intrinsic cost.
    expect(describeGasCap(max, answer(max - 21_002n, max - GAS_CAP_STEP - 21_002n))).toEqual({ ok: true, line: `gas cap: ok, a call asking for ${max} (the chain's limit) got all of it (${max - 21_002n} left at its first opcode)` });
    expect(describeGasCap(max, answer(max - 15_002n, max - GAS_CAP_STEP - 15_002n)).ok).toBe(true);
    // Capped silently: the call asking for the limit got less (the pool's cap, minus the first read's gas).
    const capped = 50_000_000n - MAX_READER_GAS - 21_002n;
    expect(describeGasCap(60_000_000n, answer(capped, capped))).toEqual({ ok: false, line: `gas cap: a call asking for 60000000 saw ${capped}: this provider lowers a call's gas without saying so` });
    expect(describeGasCap(max, answer(max - 500_000n, max - GAS_CAP_STEP - 21_002n)).ok).toBe(false);
    expect(describeGasCap(max, answer(max - 21_002n, max - 21_002n)).ok).toBe(false);
    // A failed call, a refusal or another shape: a fail, said.
    expect(describeGasCap(max, answer(null, 1n))).toEqual({ ok: false, line: 'gas cap: a call returning its gas failed' });
    expect(describeGasCap(max, { error: { code: -38015, message: 'block gas limit reached' } }).line).toMatch(/^gas cap: the simulation was refused \(\{"code":-38015/u);
    expect(describeGasCap(max, { result: [{ calls: [] }] })).toEqual({ ok: false, line: 'gas cap: the simulation answered in an unexpected shape' });
    expect(describeGasCap(max, { result: [{ calls: [{}, { status: '0x1', returnData: '0x12' }, { status: '0x1', returnData: word(1n) }] }] }).ok).toBe(false);
    // For information: the most one call gets, from the overhead the pass measured.
    const info = (got: bigint | null) => ({ result: [{ calls: [{ status: '0x0', returnData: '0x' }, got === null ? { status: '0x0' } : { status: '0x1', returnData: word(got) }] }] });
    expect(describeGasCapInfo(113_300_000n, 21_002n, info(113_300_000n - 21_002n))).toBe("gas cap, for information: a call asking for 113300000 (the rest of the block's gas limit) got all of it");
    expect(describeGasCapInfo(113_300_000n, 21_002n, info(43_300_000n - 21_002n))).toBe("gas cap, for information: a call asking for 113300000 (the rest of the block's gas limit) got about 43300000: this endpoint caps a call there");
    expect(describeGasCapInfo(113_300_000n, 21_002n, info(null))).toBe("gas cap, for information: a call asking for 113300000 (the rest of the block's gas limit) failed");
    expect(describeGasCapInfo(113_300_000n, 21_002n, { error: { code: 30, message: 'timeout' } })).toMatch(/the simulation was refused/u);
  });

  it('Permit2 (review of PR 270): the same code from both endpoints, and the pinned hash for the chain; no code is harmless only on a chain without a pin', () => {
    const code = '0x6080604052';
    const hash = `0x${bytesToHex(keccak_256(hexToBytes(code.slice(2))))}`;
    // Review of PR 423: on a pinned chain (both test chains) no code fails, naming the pin.
    for (const chain of [BASE_SEPOLIA, SEPOLIA]) {
      expect(describePermit2(chain, ['0x', '0x']), String(chain)).toEqual({ ok: false, line: `Permit2: no code at its address, expected ${PERMIT2_CODE_HASHES[chain]}: chain ${chain} has a pinned Permit2, so these endpoints don't serve its real state` });
      expect(describePermit2(chain, ['0X', '0x']).ok, String(chain)).toBe(false);
    }
    expect(describePermit2(BASE_SEPOLIA, ['0x', '0x'], { [BASE_SEPOLIA]: hash }).ok).toBe(false);
    // Without a pin for the chain (a local node), no code is harmless; an inherited key is no pin.
    expect(describePermit2(BASE_SEPOLIA, ['0x', '0x'], {})).toEqual({ ok: true, line: 'Permit2: no code at its address on this chain (no Permit2 row can show: harmless)' });
    expect(describePermit2(BASE_SEPOLIA, ['0x', '0x'], Object.create({ [BASE_SEPOLIA]: hash }) as Record<number, string>).ok).toBe(true);
    expect(describePermit2(BASE_SEPOLIA, [code, code], Object.create({ [BASE_SEPOLIA]: hash }) as Record<number, string>).ok).toBe(false);
    expect(describePermit2(BASE_SEPOLIA, [code, '0x']).ok).toBe(false);
    expect(describePermit2(BASE_SEPOLIA, [code, '0x6080604053']).ok).toBe(false);
    // Other code at Permit2's address fails against the real pin, and says both hashes.
    expect(describePermit2(BASE_SEPOLIA, [code, code])).toEqual({ ok: false, line: `Permit2: code hash ${hash}, expected ${PERMIT2_CODE_HASHES[BASE_SEPOLIA]}: not the known Permit2` });
    const unpinned = describePermit2(BASE_SEPOLIA, [code, code.toUpperCase().replace('0X', '0x')], {});
    expect(unpinned.ok).toBe(false);
    expect(unpinned.line).toContain(`code hash ${hash} (both endpoints) is not pinned for chain 84532 yet`);
    expect(describePermit2(BASE_SEPOLIA, [code, code], { [BASE_SEPOLIA]: hash })).toEqual({ ok: true, line: `Permit2: the known code (${hash})` });
    expect(describePermit2(BASE_SEPOLIA, [code, code], { [BASE_SEPOLIA]: `0x${'0'.repeat(64)}` }).ok).toBe(false);
    expect(describePermit2(BASE_SEPOLIA, [code, code], { 11155111: hash }).ok).toBe(false);
  });

  it('D1101: the harmless notes’ pins are the committed WETH9 code’s keccak-256; the probe’s check: the same code from both endpoints, the pin exactly', () => {
    for (const [id, notes] of Object.entries(HARMLESS_NOTES)) {
      const code = WETH_CODE[Number(id)] as string;
      const hash = `0x${bytesToHex(keccak_256(hexToBytes(code.slice(2))))}`;
      for (const n of notes) {
        expect(n.codeHash, id).toBe(hash);
        expect(describeHarmlessNote(n, [code, code.toUpperCase().replace('0X', '0x')])).toEqual({ ok: true, line: `harmless note WETH9 (${n.address}): the known code (${hash})` });
        expect(describeHarmlessNote(n, ['0x', '0x']).ok).toBe(false);
        expect(describeHarmlessNote(n, [code, '0x']).ok).toBe(false);
        expect(describeHarmlessNote(n, ['0x6080604052', '0x6080604052']).line).toContain(`expected ${n.codeHash}`);
      }
    }
    // Each code writes WETH9's Deposit itself (its topic is in the code: no proxy).
    for (const code of Object.values(WETH_CODE)) expect(code).toContain('e1fffcc4923d04b559f4d29a8bfc6cda04eb5b0d3c460751c2402c5c5cc9109c');
  });

  it('phase 6’s candidate (OP Sepolia): no Permit2 there fails (a chain without it is left out); its code fails until two people pin its hash', () => {
    const code = '0x6080604052';
    const hash = `0x${bytesToHex(keccak_256(hexToBytes(code.slice(2))))}`;
    expect(PREVIEW_CANDIDATE_CHAINS).toHaveProperty(String(OP_SEPOLIA));
    expect(Object.hasOwn(PERMIT2_CODE_HASHES, OP_SEPOLIA)).toBe(false);
    expect(describePermit2(OP_SEPOLIA, ['0x', '0x'])).toEqual({ ok: false, line: `Permit2: no code at its address on chain ${OP_SEPOLIA}: a chain without Permit2 is left out of the preview` });
    expect(describePermit2(OP_SEPOLIA, ['0x', '0x'], {})).toEqual(describePermit2(OP_SEPOLIA, ['0x', '0x']));
    const unpinned = describePermit2(OP_SEPOLIA, [code, code]);
    expect(unpinned.ok).toBe(false);
    expect(unpinned.line).toContain(`code hash ${hash} (both endpoints) is not pinned for chain ${OP_SEPOLIA} yet`);
    expect(describePermit2(OP_SEPOLIA, [code, code], { [OP_SEPOLIA]: hash })).toEqual({ ok: true, line: `Permit2: the known code (${hash})` });
  });

  it('the Permit2 pins (2026-12-15): one per chain the preview covers, each the keccak-256 of the code read from the network', () => {
    expect(PERMIT2_CODE_HASHES).toEqual({
      11155111: '0x96d9f5c3f0fb0423426b7f970186235b7347027f4e5c19c40c412b7d97fc3751',
      84532: '0xdcde65555316946c298e4c60c6213eb5c3aeab4354d1f3fac5427236bcbb9ebe',
    });
    expect(Object.isFrozen(PERMIT2_CODE_HASHES)).toBe(true);
    expect(Object.keys(PERMIT2_CODE_HASHES).map(Number).sort()).toEqual(Object.keys(PREVIEW_CHAINS).map(Number).sort());
    for (const [chain, pin] of Object.entries(PERMIT2_CODE_HASHES)) {
      expect(pin).toMatch(/^0x[0-9a-f]{64}$/u);
      const code = PERMIT2_CODE[Number(chain)]!;
      expect(`0x${bytesToHex(keccak_256(hexToBytes(code.slice(2))))}`).toBe(pin);
      // The probe passes the read code with the default pins, and only on its own chain.
      expect(describePermit2(Number(chain), [code, code.toUpperCase().replace('0X', '0x')])).toEqual({ ok: true, line: `Permit2: the known code (${pin})` });
      const other = Number(chain) === BASE_SEPOLIA ? SEPOLIA : BASE_SEPOLIA;
      expect(describePermit2(other, [code, code]).ok).toBe(false);
    }
  });

  it('the pinned codes are one Permit2: they differ only in its built-in chain id and EIP-712 domain separator', () => {
    const word = (n: bigint) => n.toString(16).padStart(64, '0');
    const kec = (b: Uint8Array) => keccak_256(b);
    const utf8 = (s: string) => new TextEncoder().encode(s);
    // Permit2's EIP712.sol: keccak256(abi.encode(keccak256("EIP712Domain(string name,uint256 chainId,address verifyingContract)"), keccak256("Permit2"), chainId, address(this))).
    const domain = (chainId: number) =>
      bytesToHex(kec(hexToBytes(bytesToHex(kec(utf8('EIP712Domain(string name,uint256 chainId,address verifyingContract)'))) + bytesToHex(kec(utf8('Permit2'))) + word(BigInt(chainId)) + word(BigInt(PERMIT2_ADDRESS)))));
    const blanked = (chainId: number) => {
      const code = PERMIT2_CODE[chainId]!.slice(2);
      // PUSH32 <chain id> and PUSH32 <domain separator>, once each.
      const pushes = [`7f${word(BigInt(chainId))}`, `7f${domain(chainId)}`];
      for (const p of pushes) expect(code.split(p).length).toBe(2);
      return pushes.reduce((c, p) => c.replace(p, `7f${'0'.repeat(64)}`), code);
    };
    expect(PERMIT2_CODE[SEPOLIA]).not.toBe(PERMIT2_CODE[BASE_SEPOLIA]);
    expect(blanked(SEPOLIA)).toBe(blanked(BASE_SEPOLIA));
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
    // Base Sepolia's real WETH9 code (the fixture) at its pinned address (D1101: the probe checks it).
    for (const node of [a, b]) await node.rpc('anvil_setCode', [HARMLESS_NOTES[BASE_SEPOLIA]?.[0]?.address, WETH_CODE[BASE_SEPOLIA]]);
  });
  afterAll(async () => {
    await Promise.all([a?.stop(), b?.stop()]);
    rmSync(dir, { recursive: true, force: true });
  });

  it('each endpoint alone, then both: every balance unchanged; --record writes only the burn address and public data', async () => {
    const lines: string[] = [];
    const sent: string[] = [];
    const fetchImpl: typeof fetch = async (url, init) => {
      // The CORS check's preflight has no body.
      if (init?.body !== undefined) sent.push(String(init.body));
      return fetch(url, init);
    };
    // Both on the loopback: different ports are different origins.
    // Unfunded, the burn address can't pay the base fee: that check is said not to be tried.
    const unfunded: string[] = [];
    // A local node has no Permit2: against the real pins (84532 is pinned) that fails (review of PR 423) ...
    const pinnedEmpty: string[] = [];
    expect(await evmPreviewProbe({ chainId: BASE_SEPOLIA, rpcs: [a.url, b.url], origin: ORIGIN, log: (l) => pinnedEmpty.push(l) })).toBe(1);
    expect(pinnedEmpty.join('\n')).toContain(`Permit2: no code at its address, expected ${PERMIT2_CODE_HASHES[BASE_SEPOLIA]}`);
    // ... and without a pin for the chain it is harmless, said; the other checks run as they would.
    expect(await evmPreviewProbe({ chainId: BASE_SEPOLIA, rpcs: [a.url, b.url], origin: ORIGIN, log: (l) => unfunded.push(l), permit2Hashes: {} })).toBe(0);
    expect(unfunded.join('\n')).toContain('base fee: not tried (the burn address holds too little coin on this chain to pay it)');
    expect(unfunded.join('\n')).toContain('Permit2: no code at its address on this chain');
    // Funded (on these local nodes only), both checks run.
    for (const node of [a, b]) await node.rpc('anvil_setBalance', [BURN_ADDRESS, `0x${(10n ** 18n).toString(16)}`]);
    const code = await evmPreviewProbe({ chainId: BASE_SEPOLIA, rpcs: [a.url, b.url], origin: ORIGIN, record: dir, log: (l) => lines.push(l), fetchImpl, permit2Hashes: {} });
    expect(lines.join('\n')).toContain(`${new URL(a.url).origin}: CORS ok for ${ORIGIN}`);
    expect(lines.join('\n')).toContain('no fee, both together: ok');
    expect(lines.join('\n')).toMatch(/base fee [1-9][0-9]* wei, both together: ok: block [0-9]+, gas 21000, fee [1-9][0-9]* wei, exactly what left the account/u);
    expect(lines.at(-1)).toBe('result: both endpoints support the preview on this chain');
    expect(code).toBe(0);
    // D1102's gas-cap case on each endpoint: anvil gives a call all the gas it asks for.
    for (const node of [a, b]) {
      expect(lines.join('\n')).toContain(`${new URL(node.url).origin}: gas cap: ok, a call asking for ${MAX_TX_GAS[BASE_SEPOLIA]} (the chain's limit) got all of it`);
      expect(lines.join('\n')).toContain(`${new URL(node.url).origin}: gas cap, for information: a call asking for`);
    }
    // What went out: only these methods, and no address but the burn address, the listed tokens and the engine's own.
    expect(new Set(sent.map((s) => (JSON.parse(s) as { method: string }).method))).toEqual(new Set(['eth_chainId', 'eth_getCode', 'eth_getBlockByNumber', 'eth_getBalance', 'eth_simulateV1']));
    // eth_getCode asks for Permit2's code and the pinned harmless notes' (D1101) only.
    const codeOf = new Set([PERMIT2_ADDRESS, ...(HARMLESS_NOTES[BASE_SEPOLIA] ?? []).map((n) => n.address)]);
    for (const s of sent.map((x) => JSON.parse(x) as { method: string; params: unknown[] }).filter((x) => x.method === 'eth_getCode')) {
      expect(codeOf.has(s.params[0] as string)).toBe(true);
      expect(s.params[1]).toBe('latest');
    }
    expect(lines.join('\n')).toContain(`harmless note WETH9 (0x4200000000000000000000000000000000000006): the known code (${HARMLESS_NOTES[BASE_SEPOLIA]?.[0]?.codeHash})`);
    const fees = new Set<string>();
    for (const s of sent) {
      const sim = JSON.parse(s) as { method: string; params: [{ blockStateCalls: { blockOverrides: { baseFeePerGas: string }; calls: { from: string; to: string; value: string; maxFeePerGas: string }[] }[] }] };
      if (sim.method !== 'eth_simulateV1') continue;
      const block = sim.params[0].blockStateCalls[0];
      // D1102's gas-cap case: its own calls (checked in its own test).
      if (block?.calls[0]?.to === GAS_BURN_ADDRESS) continue;
      const user = block?.calls[1];
      expect(user).toMatchObject({ from: BURN_ADDRESS.toLowerCase(), to: BURN_ADDRESS.toLowerCase(), value: '0x0', input: '0x', maxPriorityFeePerGas: '0x0' });
      fees.add(`${user?.maxFeePerGas} ${block?.blockOverrides.baseFeePerGas}`);
    }
    // The no-fee run (base fee override 0) and the base-fee run (a non-zero override, equal to the transaction's cap
    // or N's own base fee below it).
    expect([...fees].some((f) => f === '0x0 0x0')).toBe(true);
    expect([...fees].some((f) => !f.startsWith('0x0 ') && !f.endsWith(' 0x0'))).toBe(true);
    const files = readdirSync(dir).filter((f) => f !== 'recordings.json');
    expect(files.length).toBeGreaterThanOrEqual(12);
    // The bundle a person copies to the parser's recorded fixtures: marked as recorded by the probe, every record in it.
    const bundle = JSON.parse(readFileSync(join(dir, 'recordings.json'), 'utf8')) as { real: boolean; _about: string; chainId: number; origin: string; records: unknown[]; cors: Record<string, unknown> };
    expect(bundle).toMatchObject({ real: true, chainId: BASE_SEPOLIA, origin: ORIGIN });
    expect(bundle._about).toMatch(/^REAL answers recorded by scripts\/evm-preview-probe\.ts --record on \d{4}-\d{2}-\d{2}/u);
    expect(bundle.records).toHaveLength(files.length);
    expect(Object.keys(bundle.cors).sort()).toEqual([new URL(a.url).origin, new URL(b.url).origin].sort());
    for (const f of files) {
      const rec = JSON.parse(readFileSync(join(dir, f), 'utf8')) as { request: { method: string }; answer: string };
      expect(['eth_getBlockByNumber', 'eth_simulateV1']).toContain(rec.request.method);
    }
  });

  it('Permit2\'s code on both nodes: other code fails the real pin; unpinned fails and says its hash; pinned passes; on one node only fails; the real code passes', async () => {
    const hash = `0x${bytesToHex(keccak_256(hexToBytes(TOKEN_CODE.slice(2))))}`;
    try {
      for (const node of [a, b]) await node.rpc('anvil_setCode', [PERMIT2_ADDRESS, TOKEN_CODE]);
      const wrong: string[] = [];
      expect(await evmPreviewProbe({ chainId: BASE_SEPOLIA, rpcs: [a.url, b.url], origin: ORIGIN, log: (l) => wrong.push(l) })).toBe(1);
      expect(wrong.join('\n')).toContain(`Permit2: code hash ${hash}, expected ${PERMIT2_CODE_HASHES[BASE_SEPOLIA]}: not the known Permit2`);
      const lines: string[] = [];
      expect(await evmPreviewProbe({ chainId: BASE_SEPOLIA, rpcs: [a.url, b.url], origin: ORIGIN, log: (l) => lines.push(l), permit2Hashes: {} })).toBe(1);
      expect(lines.join('\n')).toContain(`Permit2: code hash ${hash} (both endpoints) is not pinned for chain 84532 yet`);
      const pinned: string[] = [];
      expect(await evmPreviewProbe({ chainId: BASE_SEPOLIA, rpcs: [a.url, b.url], origin: ORIGIN, log: (l) => pinned.push(l), permit2Hashes: { [BASE_SEPOLIA]: hash } })).toBe(0);
      expect(pinned.join('\n')).toContain(`Permit2: the known code (${hash})`);
      await b.rpc('anvil_setCode', [PERMIT2_ADDRESS, '0x']);
      const one: string[] = [];
      expect(await evmPreviewProbe({ chainId: BASE_SEPOLIA, rpcs: [a.url, b.url], origin: ORIGIN, log: (l) => one.push(l), permit2Hashes: { [BASE_SEPOLIA]: hash } })).toBe(1);
      expect(one.join('\n')).toContain('Permit2: the two endpoints return different code at its address');
      // Base Sepolia's real Permit2 code (the fixture) on both nodes passes against the committed pin.
      for (const node of [a, b]) await node.rpc('anvil_setCode', [PERMIT2_ADDRESS, PERMIT2_CODE[BASE_SEPOLIA]]);
      const real: string[] = [];
      expect(await evmPreviewProbe({ chainId: BASE_SEPOLIA, rpcs: [a.url, b.url], origin: ORIGIN, log: (l) => real.push(l) })).toBe(0);
      expect(real.join('\n')).toContain(`Permit2: the known code (${PERMIT2_CODE_HASHES[BASE_SEPOLIA]})`);
    } finally {
      for (const node of [a, b]) await node.rpc('anvil_setCode', [PERMIT2_ADDRESS, '0x']);
    }
  });

  it('the candidate (OP Sepolia) is probed like a covered chain: said to be a candidate; no Permit2 fails; with the code pinned, the checks pass', async () => {
    // Both nodes must hold the same chain for the pair to agree: d forks c.
    const c = await startAnvil({ chainId: OP_SEPOLIA });
    const d = await startAnvil({ chainId: OP_SEPOLIA, args: ['--fork-url', c.url] }).catch(async (e: unknown) => {
      await c.stop();
      throw e;
    });
    try {
      // OP Sepolia's listed USDC (core known-tokens.ts), a token's code on both nodes.
      for (const node of [c, d]) await node.rpc('anvil_setCode', ['0x5fd84259d66Cd46123540766Be93DFE6D43130D7', TOKEN_CODE]);
      const none: string[] = [];
      expect(await evmPreviewProbe({ chainId: OP_SEPOLIA, rpcs: [c.url, d.url], origin: ORIGIN, log: (l) => none.push(l) })).toBe(1);
      expect(none.join('\n')).toContain(`chain ${OP_SEPOLIA} is a candidate: the preview doesn't run there yet`);
      expect(none.join('\n')).toContain('a chain without Permit2 is left out of the preview');
      // The simulation itself ran on the candidate.
      expect(none.join('\n')).toContain('no fee, both together: ok');
      const code = PERMIT2_CODE[BASE_SEPOLIA] as string;
      const hash = `0x${bytesToHex(keccak_256(hexToBytes(code.slice(2))))}`;
      for (const node of [c, d]) await node.rpc('anvil_setCode', [PERMIT2_ADDRESS, code]);
      const unpinned: string[] = [];
      expect(await evmPreviewProbe({ chainId: OP_SEPOLIA, rpcs: [c.url, d.url], origin: ORIGIN, log: (l) => unpinned.push(l) })).toBe(1);
      expect(unpinned.join('\n')).toContain(`code hash ${hash} (both endpoints) is not pinned for chain ${OP_SEPOLIA} yet`);
      // Pinned but the fee check not tried (the burn address can't pay): a candidate fails (security review of PR 455).
      const owed: string[] = [];
      expect(await evmPreviewProbe({ chainId: OP_SEPOLIA, rpcs: [c.url, d.url], origin: ORIGIN, log: (l) => owed.push(l), permit2Hashes: { [OP_SEPOLIA]: hash } })).toBe(1);
      expect(owed.join('\n')).toContain('base fee: not tried');
      expect(owed.join('\n')).toContain('base fee: required on a candidate chain');
      expect(owed.at(-1)).toBe('result: 1 check(s) failed: see above');
      // Funded (on these local nodes only), the fee check runs too. (On the real chain it shows a provider that charges
      // an L1 data fee in the simulation, which the engine doesn't count: a fail there keeps the chain out.)
      for (const node of [c, d]) await node.rpc('anvil_setBalance', [BURN_ADDRESS, `0x${(10n ** 18n).toString(16)}`]);
      const pinned: string[] = [];
      expect(await evmPreviewProbe({ chainId: OP_SEPOLIA, rpcs: [c.url, d.url], origin: ORIGIN, log: (l) => pinned.push(l), permit2Hashes: { [OP_SEPOLIA]: hash } })).toBe(0);
      expect(pinned.at(-1), pinned.join('\n')).toBe('result: both endpoints support the preview on this chain');
    } finally {
      await Promise.all([c.stop(), d.stop()]);
    }
  });

  it('D1102: an endpoint that silently lowers a call’s gas (here a stand-in that rewrites the gas-cap call’s gas before forwarding it) fails the probe, named', async () => {
    const max = MAX_TX_GAS[BASE_SEPOLIA] as bigint;
    const capping: typeof fetch = async (url, init) => {
      if (String(url).startsWith(b.url) && typeof init?.body === 'string') {
        const body = JSON.parse(init.body) as { method: string; params: [{ blockStateCalls: { calls: { to: string; gas: string }[] }[] }] };
        const calls = body.method === 'eth_simulateV1' ? body.params[0].blockStateCalls[0]?.calls : undefined;
        if (calls?.[0]?.to === GAS_BURN_ADDRESS && calls[1] && BigInt(calls[1].gas) === max) {
          calls[1].gas = `0x${(max - 400_000n).toString(16)}`;
          return fetch(url, { ...init, body: JSON.stringify(body) });
        }
      }
      return fetch(url, init);
    };
    const lines: string[] = [];
    expect(await evmPreviewProbe({ chainId: BASE_SEPOLIA, rpcs: [a.url, b.url], origin: ORIGIN, log: (l) => lines.push(l), fetchImpl: capping, permit2Hashes: {} })).toBe(1);
    expect(lines.join('\n')).toContain(`${new URL(a.url).origin}: gas cap: ok`);
    expect(lines.join('\n')).toContain(`${new URL(b.url).origin}: gas cap: a call asking for ${max} saw ${max - 400_000n - 21_002n}: this provider lowers a call's gas without saying so`);
    expect(lines.at(-1)).toBe('result: 1 check(s) failed: see above');
  });

  it('a node that isn\'t the chain asked for fails the probe', async () => {
    const other = await startAnvil({ chainId: 11155111 });
    try {
      const lines: string[] = [];
      expect(await evmPreviewProbe({ chainId: BASE_SEPOLIA, rpcs: [a.url, other.url], origin: ORIGIN, log: (l) => lines.push(l) })).toBe(1);
      expect(lines.join('\n')).toMatch(/chain id "0xaa36a7", expected 84532/u);
    } finally {
      await other.stop();
    }
  });
});
