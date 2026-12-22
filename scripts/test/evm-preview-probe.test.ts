// The EVM preview probe (scripts/evm-preview-probe.ts), against a LOCAL anvil only (Base Sepolia's chain id, the
// listed tokens' addresses given a token's code): what it sends, what it reports, its refusals, and --record.
// Nothing here talks to a public network.
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { keccak_256 } from '@noble/hashes/sha3';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { ARBITRUM_SEQUENCER, HARMLESS_NOTES, PERMIT2_PINS_AWAITING_TECH_LEAD, MAX_BLOCK_GAP, MAX_READER_GAS, MAX_TX_GAS, PERMIT2_ADDRESS, PREVIEW_CANDIDATE_CHAINS, PREVIEW_CHAINS, PREVIEW_MAINNET_DEMO_CHAINS, maxReaderGas } from '@hana-id/core/evm-preview';
import { ARBGASINFO_ADDRESS, BURN_ADDRESS, EVM_PREVIEW_PROBE_USAGE, SONIC_REPLAY_BLOCKS, atPlainTransferGas, replayBlocks, testsUnusedGasCharge, wantedReplay, describeLargestGasLimit, describeSimulatedTime, REPLAY_HEAD_EVERY, REPLAY_MAX_LAG, GAP_SAMPLES, L1_PRICE_SELECTOR, PROBE_DATA_BYTES, PROBE_DATA_GAS, describeDataRun, describeGap, describeCadence, CADENCE_BLOCKS, describeL1Price, describeMiner, probeData, GAS_BURN_ADDRESS, GAS_BURN_CODE, GAS_CAP_STEP, GAS_LEFT_ADDRESS, GAS_LEFT_CODE, GAS_LEFT_EXECUTION, PERMIT2_CODE_HASHES, REPLAY_BLOCKS, type ReplayTx, corsCheck, describeFeeRun, describeGasCap, describeGasCapInfo, describeGasPool, describeHarmlessNote, describePermit2, describeReplay, describeRun, evmPreviewProbe, evmPreviewProbeCli, gasCapCalls, gasCapParams, gasPoolCalls, probeTx, replayParams, PROBE_RECIPIENT, PROBE_SEND_WEI, SLOT_ADDRESS, SLOT_CODE, describeSendRun, describeSlotNumber, probeSendTx, slotParams } from '../lib/evm-preview-probe.ts';
import { CliError } from '../lib/cli.ts';
import { KNOWN_EVM_MAINNETS } from '@hana-id/core';
import { type Anvil, FOUNDRY_MISSING, startAnvil } from './anvil.ts';

const BASE_SEPOLIA = 84532;
const SEPOLIA = 11155111;
/** Phase 6's candidate: the probe may try it; the preview doesn't run there. */
const OP_SEPOLIA = 11155420;
const BASE_MAINNET = 8453;
/** The staff mainnet demo's Sonic mainnet: Sonic's family, as Sonic testnet. */
const SONIC_MAINNET = 146;
/** A candidate of the Sonic family: no `time` sent, a tenth of the unused gas charged; no Permit2 deployed there yet. */
const SONIC_TESTNET = 14601;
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
    await expect(evmPreviewProbeCli(['--chain', '1', '--rpc', 'https://a.example', '--rpc', 'https://b.example', '--origin', ORIGIN], log)).rejects.toThrow(CliError);
    await expect(evmPreviewProbeCli(['--chain', '84532', '--rpc', 'https://a.example'], log)).rejects.toThrow(/exactly two/u);
    await expect(evmPreviewProbeCli(['--chain', '84532', '--rpc', 'https://a.example/x', '--rpc', 'https://a.example/y', '--origin', ORIGIN], log)).rejects.toThrow(/different origins/u);
    await expect(evmPreviewProbeCli(['--chain', '84532', '--rpc', 'http://a.example', '--rpc', 'https://b.example', '--origin', ORIGIN], log)).rejects.toThrow(/https/u);
    await expect(evmPreviewProbeCli(['--chain', 'x', '--rpc', 'https://a.example', '--rpc', 'https://b.example', '--origin', ORIGIN], log)).rejects.toThrow(CliError);
    // The window's origin is required, and must be a bare origin.
    await expect(evmPreviewProbeCli(['--chain', '84532', '--rpc', 'https://a.example', '--rpc', 'https://b.example'], log)).rejects.toThrow(/origin/u);
    for (const bad of ['https://auth.example/', 'https://auth.example/x', 'http://auth.example', 'auth.example']) await expect(evmPreviewProbeCli(['--chain', '84532', '--rpc', 'https://a.example', '--rpc', 'https://b.example', '--origin', bad], log)).rejects.toThrow(/--origin/u);
  });

  it('a mainnet: only the staff mainnet demo’s (Base and Sonic mainnet) are taken; every other known mainnet is refused before any call', async () => {
    expect(Object.keys(PREVIEW_MAINNET_DEMO_CHAINS)).toEqual(['146', '8453']);
    expect(EVM_PREVIEW_PROBE_USAGE).toContain('8453 Base mainnet, 146 Sonic mainnet');
    const others = Object.keys(KNOWN_EVM_MAINNETS).filter((id) => !Object.hasOwn(PREVIEW_MAINNET_DEMO_CHAINS, id));
    expect(others).not.toContain('146');
    expect(others).toContain('1');
    expect(others).toContain('42161');
    const sent: string[] = [];
    const fetchImpl: typeof fetch = async (url) => {
      sent.push(String(url));
      throw new Error('no call expected');
    };
    for (const id of others) {
      await expect(evmPreviewProbe({ chainId: Number(id), rpcs: ['https://a.example', 'https://b.example'], origin: ORIGIN, fetchImpl, log: () => undefined }), id).rejects.toThrow(/is not a chain the preview covers or may try/u);
    }
    expect(sent).toEqual([]);
  });

  it('its transactions: zero value, the burn address to itself; no fee, the base fee and no tip, a tip, or data', () => {
    expect(probeTx(BASE_SEPOLIA)).toMatchObject({ to: BURN_ADDRESS, value: 0n, data: '0x', maxFeePerGas: 0n, maxPriorityFeePerGas: 0n, chainId: 84532n });
    expect(probeTx(BASE_SEPOLIA, 7n)).toMatchObject({ to: BURN_ADDRESS, value: 0n, data: '0x', maxFeePerGas: 7n, maxPriorityFeePerGas: 0n, maxFeeWei: 7n * 30_000n });
    expect(probeTx(BASE_SEPOLIA, 14n, 7n)).toMatchObject({ to: BURN_ADDRESS, value: 0n, data: '0x', maxFeePerGas: 14n, maxPriorityFeePerGas: 7n, gasLimit: 30_000n });
    const d = probeData();
    expect(probeTx(BASE_SEPOLIA, 7n, 0n, d)).toMatchObject({ to: BURN_ADDRESS, value: 0n, data: d, maxPriorityFeePerGas: 0n, gasLimit: PROBE_DATA_GAS, maxFeeWei: 7n * PROBE_DATA_GAS, selector: d.slice(0, 10) });
    // The data: PROBE_DATA_BYTES bytes, none zero, the same every run, and not one byte repeated (it doesn't compress
    // to nothing, so a fee by the transaction's compressed size grows with it).
    expect(d).toMatch(/^0x(?:[0-9a-f]{2})+$/u);
    expect((d.length - 2) / 2).toBe(PROBE_DATA_BYTES);
    expect(d.slice(2).match(/../gu)?.includes('00')).toBe(false);
    expect(new Set(d.slice(2).match(/../gu)).size).toBeGreaterThan(200);
    expect(probeData()).toBe(d);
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
    expect(describeFeeRun(coin(100n, 89n, 10n)).line).toMatch(/a charge it doesn't count/u);
    expect(describeFeeRun(coin(100n, 100n, 0n)).ok).toBe(false); // the base fee override not applied
    // Less than counted (a chain that stops collecting tips): a fail, said as such.
    expect(describeFeeRun(coin(100n, 91n, 10n))).toEqual({ ok: false, line: expect.stringMatching(/fell by 9 wei where the engine counts a fee of 10 \(less than counted: a tip the chain doesn't collect/u) });
  });

  it('the coin send: 1 wei from the burn address to another, with no fee; a pass only when exactly that left and nothing else changed or was named', () => {
    expect(probeSendTx(SEPOLIA)).toEqual({ ...probeTx(SEPOLIA), to: PROBE_RECIPIENT, value: 1n });
    const coin = (after: bigint) => ({ asset: { kind: 'native' as const }, before: 100n, after });
    const base = { kind: 'ok' as const, baseBlock: 1n, gasUsed: 21_000n, feePaidWei: 0n, deltas: [coin(99n)], permissions: [], items: [], counts: [] };
    expect(describeSendRun(base)).toEqual({ ok: true, line: 'ok: block 1, gas 21000, exactly 1 wei left the account, nothing else changed' });
    for (const after of [100n, 98n, 101n]) expect(describeSendRun({ ...base, deltas: [coin(after)] }).ok).toBe(false);
    const token = { asset: { kind: 'erc20' as const, token: LISTED[0] as string }, before: 5n, after: 5n };
    expect(describeSendRun({ ...base, deltas: [coin(99n), token] }).ok).toBe(true);
    expect(describeSendRun({ ...base, deltas: [coin(99n), { ...token, after: 4n }] }).ok).toBe(false);
    expect(describeSendRun({ ...base, deltas: [token] }).ok).toBe(false);
    // The chain's own log taken for a token's: no result, or partial.
    expect(describeSendRun({ kind: 'unavailable', why: 'unsupported', cause: 'transaction' })).toEqual({ ok: false, line: 'unavailable (unsupported)' });
    expect(describeSendRun({ ...base, kind: 'partial' }).ok).toBe(false);
  });

  it('the full read it burns on Sepolia counts the slot query the engine\'s reads there have; elsewhere not', async () => {
    for (const [chainId, slotNumber, read] of [[11155111, '0x7', 6_810_000n], [BASE_SEPOLIA, undefined, 6_700_000n]] as const) {
      const gases = new Set<string>();
      const block = { number: '0x10', hash: `0x${'ab'.repeat(32)}`, timestamp: '0x65000000', gasLimit: '0x3938700', miner: BURN_ADDRESS, baseFeePerGas: '0x0', transactions: [], slotNumber };
      const fetchImpl: typeof fetch = async (_url, init) => {
        const req = JSON.parse(String(init?.body ?? '{}')) as { id?: number; method?: string; params?: [{ blockStateCalls: { calls: { to: string; gas: string }[] }[] }] };
        if (req.method === 'eth_simulateV1') for (const c of req.params?.[0].blockStateCalls[0]?.calls ?? []) if (c.to === GAS_BURN_ADDRESS) gases.add(c.gas);
        const result = req.method === 'eth_chainId' ? `0x${chainId.toString(16)}` : req.method === 'eth_blockNumber' ? '0x10' : req.method === 'eth_getBlockByNumber' ? block : undefined;
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: req.id, ...(result === undefined ? { error: { code: -32601, message: 'no' } } : { result }) }), { headers: { 'content-type': 'application/json' } });
      };
      await evmPreviewProbe({ gapIntervalMs: 1, chainId, rpcs: ['https://a.example', 'https://b.example'], origin: ORIGIN, log: () => {}, fetchImpl });
      expect(gases).toEqual(new Set([`0x${read.toString(16)}`]));
    }
  });

  it('the slot number: SLOTNUM read in the engine’s block shape; the base block’s + 1 where the chain has it, no such opcode where it doesn’t; anything else fails', () => {
    const base = { number: 100n, timestamp: 1_000n, gasLimit: 60_000_000n, miner: `0x${'22'.repeat(20)}` };
    const [payload, at] = slotParams(base, 12) as [{ blockStateCalls: { blockOverrides: Record<string, string>; stateOverrides: Record<string, unknown>; calls: Record<string, string>[] }[] }, string];
    const block = payload.blockStateCalls[0]!;
    expect(at).toBe('0x64');
    expect(block.blockOverrides).toMatchObject({ number: '0x65', time: '0x3f4', feeRecipient: base.miner });
    // Nothing overrides the slot: the node's own is what is read.
    expect(Object.keys(block.blockOverrides)).not.toContain('slotNumber');
    expect(block.stateOverrides[SLOT_ADDRESS]).toEqual({ code: SLOT_CODE });
    expect(block.calls).toHaveLength(1);
    expect(block.calls[0]).toMatchObject({ from: BURN_ADDRESS.toLowerCase(), to: SLOT_ADDRESS, value: '0x0' });
    expect((slotParams(base, 12, 'sonic') as [typeof payload])[0].blockStateCalls[0]!.blockOverrides).not.toHaveProperty('time');

    const reads = (n: bigint) => ({ result: [{ calls: [{ status: '0x1', returnData: `0x${n.toString(16).padStart(64, '0')}` }] }] });
    const fails = { result: [{ calls: [{ status: '0x0', returnData: '0x', error: { code: -32015, message: 'invalid opcode: SLOTNUM' } }] }] };
    expect(describeSlotNumber('0xb4ca45', reads(0xb4ca46n))).toEqual({ ok: true, has: true, line: "slot number: ok, SLOTNUM reads 11848262 in a simulated block, the base block's + 1" });
    for (const none of [undefined, null]) expect(describeSlotNumber(none, fails)).toMatchObject({ ok: true, has: false, line: expect.stringContaining('ok, not on this chain') });
    // The unknown opcode's texts the public endpoints gave; any other reason (out of gas, none) shows nothing about the chain.
    const failed = (error?: object) => ({ result: [{ calls: [{ status: '0x0', returnData: '0x', ...(error ? { error } : {}) }] }] });
    for (const message of ['EVM error: NotActivated', 'EVM error: OpcodeNotFound', 'invalid opcode: opcode 0x4b not defined']) expect(describeSlotNumber(undefined, failed({ code: -32015, message }))).toMatchObject({ ok: true, has: false });
    for (const error of [{ code: -32015, message: 'out of gas' }, { code: -32015, message: 'out of gas: gas required exceeds: 21001' }, { code: 3, message: 'execution reverted' }, { code: -3200, message: 'execution failed' }, { code: 1 }, undefined]) {
      expect(describeSlotNumber(undefined, failed(error))).toMatchObject({ ok: false, has: null, line: expect.stringContaining('another reason than an unknown opcode') });
    }
    // anvil has one text for every failed call: taken for it only from a node on the loopback, and only that text.
    expect(describeSlotNumber(undefined, failed({ code: -3200, message: 'execution failed' }), { local: true })).toMatchObject({ ok: true, has: false });
    expect(describeSlotNumber(undefined, failed({ code: -32015, message: 'out of gas' }), { local: true }).ok).toBe(false);
    // Where the chain is known to have it (Sepolia), a block without one is never "not on this chain".
    for (const answer of [fails, reads(5n)]) for (const none of [undefined, null]) expect(describeSlotNumber(none, answer, { expected: true, local: true })).toMatchObject({ ok: false, line: expect.stringContaining("this chain's blocks do") });
    expect(describeSlotNumber('0xb4ca45', reads(0xb4ca46n), { expected: true }).ok).toBe(true);
    // Zero, the base block's own, or two on.
    for (const n of [0n, 0xb4ca45n, 0xb4ca47n]) expect(describeSlotNumber('0xb4ca45', reads(n))).toMatchObject({ ok: false, has: true, line: expect.stringContaining('a contract could tell this run from a real send') });
    // The chain has it and the simulation doesn't, or the other way round.
    expect(describeSlotNumber('0xb4ca45', fails)).toMatchObject({ ok: false, has: true, line: expect.stringContaining("doesn't simulate with the chain's current rules") });
    for (const n of [0n, 5n]) expect(describeSlotNumber(undefined, reads(n))).toMatchObject({ ok: false, has: true, line: expect.stringContaining('run the probe again later') });
    // A refusal or a broken answer is never "not on this chain".
    for (const bad of [{ error: { code: -32005, message: 'rate limit' } }, {}, { result: [] }, { result: [{ calls: [] }] }, { result: [{ calls: [{ status: '0x1', returnData: '0x' }] }] }]) {
      for (const slot of [undefined, '0xb4ca45']) expect(describeSlotNumber(slot, bad)).toMatchObject({ ok: false, has: null });
    }
    expect(describeSlotNumber(7, reads(8n))).toMatchObject({ ok: false, has: null });
  });

  it('the data run: the fee check, and on an Arbitrum chain the gas above 21,000 and 16 a byte, the L1 data fee charged as gas', () => {
    const run = (gasUsed: bigint, fell: bigint, fee: bigint) => ({ kind: 'ok' as const, permissions: [], items: [], counts: [], baseBlock: 1n, gasUsed, feePaidWei: fee, deltas: [{ asset: { kind: 'native' as const }, before: 1000n, after: 1000n - fell }] });
    const intrinsic = 21_000n + 16n * BigInt(PROBE_DATA_BYTES);
    expect(describeDataRun(run(intrinsic + 554n, 10n, 10n), 'arbitrum')).toEqual({ ok: true, line: expect.stringMatching(/exactly what left the account; L1 data gas in the run: 554 \(the gas above 21,000 and 16 a byte\)$/u) });
    expect(describeDataRun(run(intrinsic + 554n, 10n, 10n), 'ethereum').line).not.toMatch(/L1 data gas/u);
    expect(describeDataRun(run(intrinsic, 11n, 10n), 'arbitrum').ok).toBe(false);
    expect(describeDataRun({ kind: 'unavailable', why: 'malformed' }, 'arbitrum')).toEqual({ ok: false, line: 'unavailable (malformed)' });
  });

  it('the L1 data price line (Arbitrum): zero is "not exercised", said; a price is exercised; a broken or one-sided answer fails', () => {
    const word = (n: bigint) => `0x${n.toString(16).padStart(64, '0')}`;
    expect(describeL1Price([word(0n), word(0n)])).toEqual({ ok: true, exercised: false, line: 'L1 data fee: not exercised (the price is 0 today): the fee runs below could not show how a provider counts it' });
    expect(describeL1Price([word(600_588n), word(600_590n)])).toEqual({ ok: true, exercised: true, line: 'L1 data fee: price 600588 and 600590 wei a unit (ArbGasInfo.getL1BaseFeeEstimate()): the fee runs below include it, charged as gas' });
    expect(describeL1Price([word(0n), word(5n)]).ok).toBe(false);
    for (const bad of ['0x', '0x01', `${word(1n)}00`, 'nope']) expect(describeL1Price([bad, word(1n)])).toMatchObject({ ok: false, exercised: false });
    expect(ARBGASINFO_ADDRESS).toBe(`0x${'00'.repeat(19)}6c`);
    expect(L1_PRICE_SELECTOR).toBe(`0x${bytesToHex(keccak_256(new TextEncoder().encode('getL1BaseFeeEstimate()'))).slice(0, 8)}`);
  });

  it('the gap and sequencer lines, for information', () => {
    expect(describeGap([[10n, 12n], [15n, 14n]])).toBe(`block gap, for information: at most 2 block(s) between the two endpoints' latest in 2 reads (the engine allows ${MAX_BLOCK_GAP})`);
    expect(describeGap([[10n, 10n + MAX_BLOCK_GAP + 1n]])).toMatch(/: over it, runs on these two would often be stale \(no estimate\)$/u);
    expect(describeGap([])).toBe('block gap, for information: not read');
    // A chain with its own gap (Base mainnet's 25): judged against it.
    expect(describeGap([[10n, 30n]], 25n)).toBe(`block gap, for information: at most 20 block(s) between the two endpoints' latest in 1 reads (the engine allows 25)`);
    expect(describeGap([[10n, 36n]], 25n)).toMatch(/\(the engine allows 25\): over it/u);
    // The cadence line, for information.
    expect(CADENCE_BLOCKS).toBe(1_000n);
    expect(describeCadence(1_000n, 200n, 1)).toBe("block cadence, for information: 1000 blocks in 200 s (about 0.20 s a block); the engine's simulated block is the base block's + 1 s");
    expect(describeCadence(1_000n, 12_000n, 12)).toBe("block cadence, for information: 1000 blocks in 12000 s (about 12.00 s a block); the engine's simulated block is the base block's + 12 s");
    expect(describeCadence(0n, 0n, 2)).toBe('block cadence, for information: not read');
    expect(GAP_SAMPLES).toBe(5);
    expect(describeMiner(ARBITRUM_SEQUENCER.toUpperCase().replace('0X', '0x'))).toMatch(/is the sequencer/u);
    expect(describeMiner('0x5555555555555555555555555555555555555555')).toMatch(/not the sequencer .*a block made from a delayed message/u);
  });

  it('D1102’s gas-cap case: its request in the engine’s shape, with no fee; a pass only when the call at the limit got all its gas and started as a real send does', () => {
    const base = { number: 100n, timestamp: 1_000n, gasLimit: 60_000_000n, miner: '0x4200000000000000000000000000000000000011' };
    const max = MAX_TX_GAS[BASE_SEPOLIA] as bigint;
    const [payload, at] = gasCapParams(base, 2, gasCapCalls(max)) as [{ blockStateCalls: { blockOverrides: Record<string, string>; stateOverrides: Record<string, unknown>; calls: Record<string, string>[] }[]; validation: boolean }, string];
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
    // The pool request: a full read burnt, a call at the limit burnt, a read's gas returned.
    expect(gasPoolCalls(max)).toEqual([{ code: 'burn', gas: MAX_READER_GAS }, { code: 'burn', gas: max }, { code: 'left', gas: MAX_READER_GAS }]);
    // The helper's own cost from its first opcode on.
    expect(GAS_LEFT_EXECUTION).toBe(2n + 3n + 6n + 3n + 3n);
    const word = (n: bigint) => `0x${n.toString(16).padStart(64, '0')}`;
    /** A call that saw `seen` and used `intrinsic` + the helper's cost. */
    const ok = (seen: bigint, intrinsic: bigint) => ({ status: '0x1', returnData: word(seen), gasUsed: `0x${(intrinsic + GAS_LEFT_EXECUTION).toString(16)}` });
    const failed = { status: '0x0', returnData: '0x', gasUsed: '0x1' };
    const answer = (...calls: object[]) => ({ result: [{ calls: [failed, ...calls] }] });
    // Full gas, started as a real send: Base Sepolia's 21,000 and Sepolia's 15,000 (its intrinsic gas changed) alike.
    expect(describeGasCap(max, answer(ok(max - 21_002n, 21_000n), ok(max - GAS_CAP_STEP - 21_002n, 21_000n)))).toEqual({ ok: true, overhead: 21_002n, line: `gas cap: ok, a call asking for ${max} (the chain's limit) got all of it, and started as a real send does: overhead 21002 (21000 intrinsic gas, 2 for GAS)` });
    expect(describeGasCap(max, answer(ok(max - 15_002n, 15_000n), ok(max - GAS_CAP_STEP - 15_002n, 15_000n)))).toMatchObject({ ok: true, overhead: 15_002n });
    // Capped silently: the call asking for the limit got less (the pool's cap, minus the first read's gas).
    const capped = 50_000_000n - MAX_READER_GAS - 21_002n;
    expect(describeGasCap(60_000_000n, answer(ok(capped, 21_000n), ok(capped, 21_000n)))).toEqual({ ok: false, line: `gas cap: a call asking for 60000000 saw ${capped}: this provider lowers a call's gas without saying so` });
    expect(describeGasCap(max, answer(ok(max - 500_000n, 21_000n), ok(max - GAS_CAP_STEP - 21_002n, 21_000n))).ok).toBe(false);
    // All the gas, but not started as a real send: 6,000 gone that the provider didn't charge as intrinsic gas.
    expect(describeGasCap(max, answer(ok(max - 21_002n, 15_000n), ok(max - GAS_CAP_STEP - 21_002n, 15_000n)))).toEqual({ ok: false, line: `gas cap: a call asking for ${max} started with ${max - 21_000n}, not ${max - 15_000n} (the gas asked less the 15000 charged up front): a contract could tell this run from a real send` });
    // A failed call, a refusal or another shape: a fail, said.
    expect(describeGasCap(max, answer(failed, ok(1n, 21_000n)))).toEqual({ ok: false, line: 'gas cap: a call returning its gas failed' });
    expect(describeGasCap(max, { error: { code: -38015, message: 'block gas limit reached' } }).line).toMatch(/^gas cap: the simulation was refused \(\{"code":-38015/u);
    expect(describeGasCap(max, { result: [{ calls: [] }] })).toEqual({ ok: false, line: 'gas cap: the simulation answered in an unexpected shape' });
    expect(describeGasCap(max, answer({ status: '0x1', returnData: '0x12', gasUsed: '0x1' }, ok(1n, 1n))).ok).toBe(false);
    expect(describeGasCap(max, answer({ status: '0x1', returnData: word(max - 21_002n) }, ok(max - GAS_CAP_STEP - 21_002n, 21_000n))).ok).toBe(false);
    // The pool (the security review of PR 461): the read after a call at the limit must get all its gas.
    const pool = (seen: bigint) => ({ result: [{ calls: [failed, failed, ok(seen, 21_000n)] }] });
    expect(describeGasPool(max, 21_002n, pool(MAX_READER_GAS - 21_002n))).toEqual({ ok: true, line: `gas pool: ok, a read after a full read and a call at the chain's limit got all of its ${MAX_READER_GAS}` });
    const short = 25_000_000n - MAX_READER_GAS - max - 21_002n;
    expect(describeGasPool(max, 21_002n, pool(short))).toEqual({ ok: false, line: `gas pool: after a full read and a call asking for ${max}, a read asking for ${MAX_READER_GAS} saw ${short}, not ${MAX_READER_GAS - 21_002n}: this provider's gas for one request is too small for the engine's round` });
    expect(describeGasPool(max, 21_002n, { result: [{ calls: [failed, failed, failed] }] })).toEqual({ ok: false, line: 'gas pool: the last call failed' });
    expect(describeGasPool(max, 21_002n, { error: { code: -38015 } }).ok).toBe(false);
    // For information: the most one call gets, from the overhead the pass measured.
    const info = (got: object) => ({ result: [{ calls: [failed, got] }] });
    expect(describeGasCapInfo(113_300_000n, 21_002n, info(ok(113_300_000n - 21_002n, 21_000n)))).toBe("gas cap, for information: a call asking for 113300000 (the rest of the block's gas limit) got all of it");
    expect(describeGasCapInfo(113_300_000n, 21_002n, info(ok(43_300_000n - 21_002n, 21_000n)))).toBe("gas cap, for information: a call asking for 113300000 (the rest of the block's gas limit) got about 43300000: this endpoint caps a call there");
    expect(describeGasCapInfo(113_300_000n, 21_002n, info(failed))).toBe("gas cap, for information: a call asking for 113300000 (the rest of the block's gas limit) failed");
    expect(describeGasCapInfo(113_300_000n, 21_002n, { error: { code: 30, message: 'timeout' } })).toMatch(/the simulation was refused/u);
  });

  it('D1102’s replay: a real plain transfer on its parent block, its own block’s values; a pass only when each replay that ran charged the receipt’s gas', () => {
    const r: ReplayTx = {
      block: { number: '0x65', timestamp: '0x3ea', gasLimit: '0x3938700', miner: '0x4200000000000000000000000000000000000011', baseFeePerGas: '0x7' },
      parent: '0x64',
      tx: { hash: `0x${'aa'.repeat(32)}`, from: '0x1111111111111111111111111111111111111111', to: '0x2222222222222222222222222222222222222222', value: '0x1', gas: '0x5208', nonce: '0x9', maxFeePerGas: '0x10', maxPriorityFeePerGas: '0x1' },
      gasUsed: 21_000n,
    };
    expect(replayParams(r)).toEqual([
      {
        blockStateCalls: [{ blockOverrides: { number: '0x65', time: '0x3ea', gasLimit: '0x3938700', feeRecipient: r.block.miner, baseFeePerGas: '0x7' }, stateOverrides: { [r.tx.from]: { nonce: '0x9' } }, calls: [{ from: r.tx.from, to: r.tx.to, value: '0x1', input: '0x', gas: '0x5208', nonce: '0x9', maxFeePerGas: '0x10', maxPriorityFeePerGas: '0x1' }] }],
        validation: true,
        returnFullTransactions: false,
      },
      '0x64',
    ]);
    const used = (g: bigint) => ({ result: [{ calls: [{ status: '0x1', gasUsed: `0x${g.toString(16)}` }] }] });
    expect(describeReplay([{ r, answer: used(21_000n) }, { r: { ...r, gasUsed: 12_000n }, answer: used(12_000n) }])).toEqual({ ok: true, line: 'intrinsic gas: ok, 2 real transfer(s) replayed, each charged exactly as on the chain (21000, 12000)' });
    // A provider on other gas rules than the chain's (a fork it doesn't run yet): a fail, named.
    expect(describeReplay([{ r, answer: used(21_000n) }, { r: { ...r, gasUsed: 15_000n }, answer: used(21_000n) }])).toEqual({ ok: false, line: `intrinsic gas: ${r.tx.hash} (block 101): the chain charged 15000, this provider's simulation 21000: it doesn't run the chain's current gas rules` });
    // A refused replay is skipped, said; none that ran, or none to replay: a fail.
    const refused = { error: { code: -38026, message: 'Client adjustable limit reached' } };
    expect(describeReplay([{ r, answer: refused }, { r, answer: used(21_000n) }])).toEqual({ ok: true, line: 'intrinsic gas: ok, 1 real transfer(s) replayed, each charged exactly as on the chain (21000); 1 not replayed ({"code":-38026,"message":"Client adjustable limit reached"})' });
    // Every replay refused (a provider's own limit, such as PublicNode's -38026 on past blocks): not checked, a fail said so.
    expect(describeReplay([{ r, answer: refused }])).toEqual({ ok: false, line: 'intrinsic gas: not checked, this provider refused every replay; 1 not replayed ({"code":-38026,"message":"Client adjustable limit reached"}): it may not simulate on past blocks; run the probe again later' });
    expect(describeReplay([{ r, answer: { result: [{ calls: [{ status: '0x0', gasUsed: '0x5208' }] }] } }]).ok).toBe(false);
    expect(describeReplay([])).toEqual({ ok: false, line: `intrinsic gas: no plain transfer in the latest ${REPLAY_BLOCKS} blocks to replay: run the probe again later` });
    // A chain whose overhead isn't the old rules' 21,002 (Sepolia's 15,002): transfers that all cost 21,000 would pass a
    // provider still on the old rules too, so they prove nothing; one the new rules charge otherwise does.
    const all21k = [{ r, answer: used(21_000n) }, { r, answer: used(21_000n) }, { r, answer: used(21_000n) }];
    expect(describeReplay(all21k, 15_002n)).toEqual({ ok: false, line: 'intrinsic gas: not proven: every transfer replayed cost 21000, as under the old rules too, and this chain\'s overhead is 15002: run the probe again later' });
    expect(describeReplay([...all21k, { r: { ...r, gasUsed: 12_000n }, answer: used(12_000n) }], 15_002n).ok).toBe(true);
    // A refused non-21,000 replay doesn't count.
    expect(describeReplay([...all21k, { r: { ...r, gasUsed: 12_000n }, answer: refused }], 15_002n).ok).toBe(false);
    // On a chain on the old rules (21,002), 21,000 transfers are enough, as without an overhead.
    expect(describeReplay(all21k, 21_002n).ok).toBe(true);
    expect(describeReplay(all21k).ok).toBe(true);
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

  it('phase 6’s candidate (OP Sepolia): no Permit2 there fails (a chain without it is left out); its code fails until the Tech Lead pins its hash', () => {
    const code = '0x6080604052';
    const hash = `0x${bytesToHex(keccak_256(hexToBytes(code.slice(2))))}`;
    expect(PREVIEW_CANDIDATE_CHAINS).toHaveProperty(String(OP_SEPOLIA));
    expect(Object.hasOwn(PERMIT2_CODE_HASHES, OP_SEPOLIA)).toBe(false);
    expect(describePermit2(OP_SEPOLIA, ['0x', '0x'])).toEqual({ ok: false, line: `Permit2 missing: no code at its address on chain ${OP_SEPOLIA}: a chain without Permit2 is left out of the preview` });
    expect(describePermit2(OP_SEPOLIA, ['0x', '0x'], {})).toEqual(describePermit2(OP_SEPOLIA, ['0x', '0x']));
    const unpinned = describePermit2(OP_SEPOLIA, [code, code]);
    expect(unpinned.ok).toBe(false);
    expect(unpinned.line).toContain(`code hash ${hash} (both endpoints) is not pinned for chain ${OP_SEPOLIA} yet`);
    expect(describePermit2(OP_SEPOLIA, [code, code], { [OP_SEPOLIA]: hash })).toEqual({ ok: true, line: `Permit2: the known code (${hash})` });
  });

  it('Sonic testnet (a candidate): named in the usage; its deployed Permit2 is "the known code" (re-derived by the Tech Lead), and the probe alone switches nothing on; no code there fails', () => {
    expect(EVM_PREVIEW_PROBE_USAGE).toContain('14601 Sonic testnet');
    expect(PREVIEW_CANDIDATE_CHAINS[SONIC_TESTNET]).toEqual({ blockSeconds: 12, maxTxGas: 16_777_216n, family: 'sonic' });
    const code = PERMIT2_CODE[SONIC_TESTNET] as string;
    const pin = PERMIT2_CODE_HASHES[SONIC_TESTNET]!;
    expect(PERMIT2_PINS_AWAITING_TECH_LEAD).not.toContain(SONIC_TESTNET);
    expect(describePermit2(SONIC_TESTNET, [code, code])).toEqual({ ok: true, line: `Permit2: the known code (${pin})` });
    // Still a candidate: the engine doesn't cover it, so a pass is a step towards switching it on, not the switch.
    expect(Object.hasOwn(PREVIEW_CHAINS, SONIC_TESTNET)).toBe(false);
    expect(describePermit2(SONIC_TESTNET, [code, '0x']).ok).toBe(false);
    // Another chain's Permit2 is not Sonic testnet's.
    expect(describePermit2(SONIC_TESTNET, [PERMIT2_CODE[BASE_SEPOLIA]!, PERMIT2_CODE[BASE_SEPOLIA]!]).ok).toBe(false);
    // With the pin, no code there is a fail (these endpoints don't serve its real state); without one, "Permit2 missing".
    expect(describePermit2(SONIC_TESTNET, ['0x', '0x']).line).toBe(`Permit2: no code at its address, expected ${pin}: chain ${SONIC_TESTNET} has a pinned Permit2, so these endpoints don't serve its real state`);
    expect(describePermit2(SONIC_TESTNET, ['0x', '0x']).ok).toBe(false);
    // No "without Permit2" mode: an empty pin table or an awaiting list changes nothing.
    expect(describePermit2(SONIC_TESTNET, ['0x', '0x'], {})).toEqual({ ok: false, line: `Permit2 missing: no code at its address on chain ${SONIC_TESTNET}: a chain without Permit2 is left out of the preview` });
    expect(describePermit2(SONIC_TESTNET, ['0x', '0x'], {}, [SONIC_TESTNET]).ok).toBe(false);
  });

  it('Sonic’s gas-cap case: no `time` sent; a pass only when the call was charged its use plus a tenth of the gas left (the numbers measured on Sonic testnet)', () => {
    const base = { number: 100n, timestamp: 1_000n, gasLimit: 5_000_000_000n, miner: `0x${'00'.repeat(20)}` };
    const max = MAX_TX_GAS[SONIC_TESTNET] as bigint;
    const read = maxReaderGas('sonic');
    const [payload] = gasCapParams(base, 12, gasCapCalls(max, read), 'sonic') as [{ blockStateCalls: { blockOverrides: Record<string, string> }[] }];
    expect(payload.blockStateCalls[0]?.blockOverrides).toEqual({ number: '0x65', gasLimit: `0x${(5_000_000_000n).toString(16)}`, feeRecipient: base.miner, baseFeePerGas: '0x0' });
    // Every other family still sends it.
    const [eth] = gasCapParams(base, 12, gasCapCalls(max), 'ethereum') as [{ blockStateCalls: { blockOverrides: Record<string, string> }[] }];
    expect(eth.blockStateCalls[0]?.blockOverrides.time).toBe('0x3f4');
    const word = (n: bigint) => `0x${n.toString(16).padStart(64, '0')}`;
    const call = (seen: bigint, used: bigint) => ({ status: '0x1', returnData: word(seen), gasUsed: `0x${used.toString(16)}` });
    const failed = { status: '0x0', returnData: '0x', gasUsed: '0x1' };
    // Measured 2026-12-21 (both providers): asking for 16,777,216, the code saw 16,756,214 and was charged 1,696,636.
    const real = (limit: bigint) => 21_000n + GAS_LEFT_EXECUTION + (limit - 21_000n - GAS_LEFT_EXECUTION) / 10n;
    expect(real(max)).toBe(1_696_636n);
    const sonic = { result: [{ calls: [failed, call(max - 21_002n, 1_696_636n), call(max - GAS_CAP_STEP - 21_002n, real(max - GAS_CAP_STEP))] }] };
    expect(describeGasCap(max, sonic, 'sonic')).toEqual({ ok: true, overhead: 21_002n, line: `gas cap: ok, a call asking for ${max} (the chain's limit) got all of it, and started as a real send does: overhead 21002 (21000 intrinsic gas, 2 for GAS); charged 1696636, its use plus a tenth of the gas left` });
    // A provider without the charge (an Ethereum-style answer) fails on Sonic, and Sonic's answer fails elsewhere.
    const plain = { result: [{ calls: [failed, call(max - 21_002n, 21_000n + GAS_LEFT_EXECUTION), call(max - GAS_CAP_STEP - 21_002n, 21_000n + GAS_LEFT_EXECUTION)] }] };
    expect(describeGasCap(max, plain, 'sonic')).toEqual({ ok: false, line: `gas cap: a call asking for ${max} started with ${max - 21_000n} and was charged 21017, not 1696636 (its use plus a tenth of the gas left, Sonic's rule): a contract could tell this run from a real send` });
    expect(describeGasCap(max, plain).ok).toBe(true);
    expect(describeGasCap(max, sonic).ok).toBe(false);
    // One gas off either way, or a rounding up: a fail.
    for (const used of [1_696_635n, 1_696_637n]) expect(describeGasCap(max, { result: [{ calls: [failed, call(max - 21_002n, used), call(max - GAS_CAP_STEP - 21_002n, 0n)] }] }, 'sonic').ok, String(used)).toBe(false);
    // A silent cap is still caught first.
    expect(describeGasCap(max, { result: [{ calls: [failed, call(max - 500_000n, 1n), call(max - GAS_CAP_STEP - 21_002n, 1n)] }] }, 'sonic').line).toContain('lowers a call\'s gas without saying so');
  });

  it('Sonic’s replay: a plain transfer’s gas is 21,000 plus a tenth of the rest of its limit; the replay must charge the receipt’s gas, the unused-gas charge included', () => {
    const r: ReplayTx = {
      block: { number: '0x65', timestamp: '0x3ea', gasLimit: '0x12a05f200', miner: `0x${'00'.repeat(20)}`, baseFeePerGas: '0x3b9aca00' },
      parent: '0x64',
      tx: { hash: `0x${'aa'.repeat(32)}`, from: '0x1111111111111111111111111111111111111111', to: '0x2222222222222222222222222222222222222222', value: '0x1', gas: `0x${(30_000n).toString(16)}`, nonce: '0x9', maxFeePerGas: '0x10', maxPriorityFeePerGas: '0x1' },
      gasUsed: 21_900n,
    };
    const exact = { ...r, tx: { ...r.tx, gas: '0x5208' }, gasUsed: 21_000n };
    expect(atPlainTransferGas(r, 'sonic')).toBe(true);
    expect(atPlainTransferGas(r)).toBe(false);
    expect(atPlainTransferGas(exact, 'sonic')).toBe(true);
    expect(atPlainTransferGas(exact)).toBe(true);
    expect(atPlainTransferGas({ ...r, gasUsed: 21_899n }, 'sonic')).toBe(false);
    expect(atPlainTransferGas({ ...r, gasUsed: 21_000n }, 'sonic')).toBe(false);
    const used = (g: bigint) => ({ result: [{ calls: [{ status: '0x1', gasUsed: `0x${g.toString(16)}` }] }] });
    expect(describeReplay([{ r, answer: used(21_900n) }, { r: exact, answer: used(21_000n) }], 21_002n, 'sonic')).toEqual({ ok: true, line: 'intrinsic gas: ok, 2 real transfer(s) replayed, each charged exactly as on the chain (21900, 21000); 1 with gas left over (the unused-gas charge as on the chain)' });
    // A provider that doesn't charge the unused gas: the chain charged 21,900, the simulation 21,000.
    expect(describeReplay([{ r, answer: used(21_000n) }], 21_002n, 'sonic')).toEqual({ ok: false, line: `intrinsic gas: ${r.tx.hash} (block 101): the chain charged 21900, this provider's simulation 21000: it doesn't run the chain's current gas rules` });
    // "Not proven" counts a Sonic plain transfer as plain, whatever its limit.
    expect(describeReplay([{ r, answer: used(21_900n) }, { r: exact, answer: used(21_000n) }], 15_002n, 'sonic').line).toContain('not proven');
    expect(describeReplay([{ r, answer: used(21_900n) }], 15_002n).ok).toBe(true);
    // The charge must have been compared: replays that all used their whole limit (21,000 of 21,000) prove nothing
    // about it on Sonic, a fail; elsewhere they pass as before.
    const allExact = [{ r: exact, answer: used(21_000n) }, { r: exact, answer: used(21_000n) }, { r: exact, answer: used(21_000n) }];
    expect(describeReplay(allExact, 21_002n, 'sonic')).toEqual({ ok: false, line: 'intrinsic gas: not proven: no transfer replayed left gas unused, so Sonic\'s unused-gas charge was not compared with the chain\'s: run the probe again later' });
    expect(describeReplay(allExact, 21_002n).ok).toBe(true);
    // A transfer with gas left over that was refused (not replayed) doesn't count.
    const refusedOne = { error: { code: -32000, message: 'busy' } };
    const notCompared = describeReplay([...allExact, { r, answer: refusedOne }], 21_002n, 'sonic');
    expect(notCompared.ok).toBe(false);
    expect(notCompared.line).toContain('not proven: no transfer replayed left gas unused');
    expect(notCompared.line).toContain('1 not replayed');
    expect(describeReplay([...allExact, { r, answer: used(21_900n) }], 21_002n, 'sonic')).toEqual({ ok: true, line: 'intrinsic gas: ok, 4 real transfer(s) replayed, each charged exactly as on the chain (21000, 21000, 21000, 21900); 1 with gas left over (the unused-gas charge as on the chain)' });
    // A limit of 21,001 to 21,009 leaves gas unused but is charged 0 for it (a tenth, rounded down): no test of the
    // charge, so alone it is "not proven"; 21,010 is charged 1 and counts.
    const tiny = (limit: bigint) => ({ ...r, tx: { ...r.tx, gas: `0x${limit.toString(16)}` }, gasUsed: 21_000n + (limit - 21_000n) / 10n });
    expect(describeReplay([{ r: tiny(21_005n), answer: used(21_000n) }], 21_002n, 'sonic').line).toContain('not proven: no transfer replayed left gas unused');
    for (const limit of [21_001n, 21_005n, 21_009n]) {
      expect(testsUnusedGasCharge(tiny(limit)), String(limit)).toBe(false);
      expect(wantedReplay(tiny(limit), 'sonic'), String(limit)).toBe(false);
    }
    expect(testsUnusedGasCharge(tiny(21_010n))).toBe(true);
    expect(wantedReplay(tiny(21_010n), 'sonic')).toBe(true);
    expect(describeReplay([{ r: tiny(21_010n), answer: used(21_001n) }], 21_002n, 'sonic')).toMatchObject({ ok: true });
    // The search wants one with gas left over on Sonic (and reads further back for it); elsewhere one not at 21,000.
    expect(wantedReplay(r, 'sonic')).toBe(true);
    expect(wantedReplay(exact, 'sonic')).toBe(false);
    expect(wantedReplay({ ...exact, gasUsed: 12_000n })).toBe(true);
    expect(wantedReplay(exact)).toBe(false);
    expect(SONIC_REPLAY_BLOCKS).toBe(1_200);
    expect(replayBlocks('sonic')).toBe(1_200);
    expect(replayBlocks('ethereum')).toBe(REPLAY_BLOCKS);
    expect(replayBlocks('arbitrum')).toBe(REPLAY_BLOCKS);
    expect(describeReplay([], 21_002n, 'sonic').line).toContain('in the latest 1200 blocks');
  });

  it('the information lines: the simulated block’s time against its base block’s, the largest gas limit read', () => {
    expect(describeSimulatedTime(1_000n, { result: [{ timestamp: '0x3f4' }] }, 12)).toBe("simulated block time, for information: the base block's + 12 s (the engine requires + 12 s)");
    expect(describeSimulatedTime(1_000n, { result: [{ timestamp: '0x3e9' }] }, 12)).toBe("simulated block time, for information: the base block's + 1 s (the engine requires + 12 s: its runs will fail here)");
    expect(describeSimulatedTime(1_000n, { error: { code: 1 } }, 12)).toBe('simulated block time, for information: not in the answer');
    expect(describeLargestGasLimit(500_000_000n, 40, 16_777_216n)).toBe("gas limits, for information: the largest in the 40 latest block(s) read was 500000000 (the engine's limit here: 16777216; a transaction asking for more gets the amber line)");
    expect(describeLargestGasLimit(100_000n, 3, 16_777_216n)).toBe("gas limits, for information: the largest in the 3 latest block(s) read was 100000 (the engine's limit here: 16777216)");
    expect(describeLargestGasLimit(0n, 0, 16_777_216n)).toBe('gas limits, for information: no transaction read');
  });

  it('the Permit2 pins (2026-12-15; the candidates’ pins: Arbitrum Sepolia 2026-12-16, Sonic testnet 2026-12-21; the mainnet demo’s 2026-12-21, re-derived 2026-12-22): one per chain the preview covers, the candidates’ and the mainnet demo’s, each the keccak-256 of the code read from the network', () => {
    expect(PERMIT2_CODE_HASHES).toEqual({
      11155111: '0x96d9f5c3f0fb0423426b7f970186235b7347027f4e5c19c40c412b7d97fc3751',
      84532: '0xdcde65555316946c298e4c60c6213eb5c3aeab4354d1f3fac5427236bcbb9ebe',
      // The candidates' (probe only): Arbitrum Sepolia's awaiting the Tech Lead's re-derive (docs/operations.md),
      // Sonic testnet's re-derived by the Tech Lead on 2026-12-21.
      421614: '0x055d90ff6146107f315c7c306b841138ec59c541a8e4e04df787c38ce400a1e4',
      14601: '0x87480a3e373d1c2f4029c4a51f60206bd2113b2c18d437ce0a3047ca599cdfc7',
      // The staff mainnet demo's Base and Sonic mainnet, re-derived by the Tech Lead on 2026-12-22 (docs/operations.md).
      8453: '0xa67739abc3ede9dbdc0491636c67d6a14ac07fab9030c3f509b1eb7b11dff8ed',
      146: '0x74b76c112eda0d9e10fa57d9d57f0fc726fab1819c778f10bc2253ed69b89a0c',
    });
    expect(Object.isFrozen(PERMIT2_CODE_HASHES)).toBe(true);
    // Every chain the preview covers has one; any other pin is a candidate's or the mainnet demo's, and the mainnet
    // demo's are all re-derived (off the awaiting list).
    for (const id of Object.keys(PREVIEW_CHAINS)) expect(Object.hasOwn(PERMIT2_CODE_HASHES, id), id).toBe(true);
    for (const id of Object.keys(PERMIT2_CODE_HASHES)) expect(Object.hasOwn(PREVIEW_CHAINS, id) || Object.hasOwn(PREVIEW_CANDIDATE_CHAINS, id) || Object.hasOwn(PREVIEW_MAINNET_DEMO_CHAINS, id), id).toBe(true);
    for (const id of Object.keys(PREVIEW_MAINNET_DEMO_CHAINS)) expect(PERMIT2_PINS_AWAITING_TECH_LEAD, id).not.toContain(Number(id));
    for (const [chain, pin] of Object.entries(PERMIT2_CODE_HASHES)) {
      expect(pin).toMatch(/^0x[0-9a-f]{64}$/u);
      const code = PERMIT2_CODE[Number(chain)]!;
      expect(`0x${bytesToHex(keccak_256(hexToBytes(code.slice(2))))}`).toBe(pin);
      // The probe passes the read code with the default pins, and only on its own chain.
      expect(describePermit2(Number(chain), [code, code.toUpperCase().replace('0X', '0x')])).toEqual({ ok: true, line: PERMIT2_PINS_AWAITING_TECH_LEAD.includes(Number(chain)) ? `Permit2: the pinned code (${pin}), awaiting the Tech Lead's re-derive (docs/operations.md "Permit2 code hash pins"): the chain can't be switched on until then` : `Permit2: the known code (${pin})` });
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
    // Arbitrum Sepolia's (the candidate pin's code): the same Permit2, its own chain id and domain separator.
    expect(blanked(421614)).toBe(blanked(BASE_SEPOLIA));
    // The mainnet demo's Base and Sonic mainnet: the same again.
    expect(blanked(8453)).toBe(blanked(BASE_SEPOLIA));
    expect(blanked(146)).toBe(blanked(BASE_SEPOLIA));
    // Sonic testnet's (deployed 2026-12-21): the same again.
    expect(blanked(SONIC_TESTNET)).toBe(blanked(BASE_SEPOLIA));
  });

  it('a pin awaiting the Tech Lead’s re-derive (Arbitrum Sepolia’s): the code matching it passes, and the line says it awaits, never "the known code"', () => {
    const code = PERMIT2_CODE[421614]!;
    const pin = PERMIT2_CODE_HASHES[421614]!;
    const awaits = { ok: true, line: `Permit2: the pinned code (${pin}), awaiting the Tech Lead's re-derive (docs/operations.md "Permit2 code hash pins"): the chain can't be switched on until then` };
    expect(describePermit2(421614, [code, code])).toEqual(awaits);
    expect(describePermit2(421614, [code, code], PERMIT2_CODE_HASHES, [])).toEqual({ ok: true, line: `Permit2: the known code (${pin})` });
    // Other code still fails, and a chain off the list still reads "the known code".
    expect(describePermit2(421614, [PERMIT2_CODE[BASE_SEPOLIA]!, PERMIT2_CODE[BASE_SEPOLIA]!]).ok).toBe(false);
    expect(describePermit2(BASE_SEPOLIA, [PERMIT2_CODE[BASE_SEPOLIA]!, PERMIT2_CODE[BASE_SEPOLIA]!]).line).toMatch(/^Permit2: the known code/u);
  });
});

/** Base and OP Sepolia's blocks are larger than anvil's default 30,000,000: the gas pool request needs 30,200,000. */
const GAS_LIMIT = ['--gas-limit', '60000000'];
/** anvil's first two development accounts (public test keys, unlocked on anvil). */
const DEV = ['0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266', '0x70997970C51812dc3A010C7d01b50e0d17dc79C8'] as const;
/** Two plain transfers between anvil's development accounts, each mined (D1102's replay finds them). */
async function plainTransfers(node: Anvil): Promise<void> {
  for (const [from, to] of [DEV, [DEV[1], DEV[0]]] as const) {
    const hash = await node.rpc<string>('eth_sendTransaction', [{ from, to, value: '0x1', gas: '0x5208', type: '0x2' }]);
    for (let i = 0; i < 400 && (await node.rpc('eth_getTransactionReceipt', [hash])) === null; i++) await new Promise((r) => setTimeout(r, 25));
  }
}

describe.skipIf(FOUNDRY_MISSING !== null && process.env.HANA_ANVIL_REQUIRED !== '1')('evm-preview-probe on a local anvil', () => {
  let a: Anvil;
  let b: Anvil;
  const dir = mkdtempSync(join(tmpdir(), 'hana-evm-probe-'));
  beforeAll(async () => {
    [a, b] = await Promise.all([startAnvil({ chainId: BASE_SEPOLIA, args: GAS_LIMIT }), startAnvil({ chainId: BASE_SEPOLIA, args: GAS_LIMIT })]);
    // D1102's replay needs real plain transfers in the latest blocks: two, before b forks a (so both hold them).
    await plainTransfers(a);
    // Both nodes must hold the same chain for the pair to agree: b forks a.
    await b.stop();
    b = await startAnvil({ chainId: BASE_SEPOLIA, args: [...GAS_LIMIT, '--fork-url', a.url] });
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
    expect(await evmPreviewProbe({ gapIntervalMs: 10, chainId: BASE_SEPOLIA, rpcs: [a.url, b.url], origin: ORIGIN, log: (l) => pinnedEmpty.push(l) })).toBe(1);
    expect(pinnedEmpty.join('\n')).toContain(`Permit2: no code at its address, expected ${PERMIT2_CODE_HASHES[BASE_SEPOLIA]}`);
    // ... and without a pin for the chain it is harmless, said; the other checks run as they would.
    expect(await evmPreviewProbe({ gapIntervalMs: 10, chainId: BASE_SEPOLIA, rpcs: [a.url, b.url], origin: ORIGIN, log: (l) => unfunded.push(l), permit2Hashes: {} })).toBe(0);
    expect(unfunded.join('\n')).toContain('base fee: not tried (the burn address holds too little coin on this chain to pay it)');
    expect(unfunded.join('\n')).toContain('Permit2: no code at its address on this chain');
    expect(unfunded.join('\n')).toContain('a send of 1 wei: not tried (the burn address holds no coin on this chain)');
    // Funded (on these local nodes only), both checks run.
    for (const node of [a, b]) await node.rpc('anvil_setBalance', [BURN_ADDRESS, `0x${(10n ** 18n).toString(16)}`]);
    const code = await evmPreviewProbe({ gapIntervalMs: 10, chainId: BASE_SEPOLIA, rpcs: [a.url, b.url], origin: ORIGIN, record: dir, log: (l) => lines.push(l), fetchImpl, permit2Hashes: {} });
    expect(lines.join('\n')).toContain(`${new URL(a.url).origin}: CORS ok for ${ORIGIN}`);
    expect(lines.join('\n')).toContain('no fee, both together: ok');
    expect(lines.join('\n')).toMatch(/base fee [1-9][0-9]* wei, both together: ok: block [0-9]+, gas 21000, fee [1-9][0-9]* wei, exactly what left the account/u);
    // The tipped run: the coin falls by the base fee and the tip, as counted.
    expect(lines.join('\n')).toMatch(/base fee ([1-9][0-9]*) wei and a tip of \1 wei, both together: ok: block [0-9]+, gas 21000, fee [1-9][0-9]* wei, exactly what left the account/u);
    // The coin send: each alone and both together (anvil adds its synthetic log of the coin moving).
    expect(lines.filter((l) => /^a send of 1 wei, .+: ok: block [0-9]+, gas 21000, exactly 1 wei left the account, nothing else changed \([0-9]+ ms\)$/u.test(l))).toHaveLength(3);
    // The data run: the fee exactly what left (anvil charges Prague's calldata floor, 21,000 + 40 a byte here); no L1
    // line off Arbitrum.
    expect(lines.join('\n')).toMatch(new RegExp(`base fee [1-9][0-9]* wei and ${PROBE_DATA_BYTES} bytes of data, both together: ok: block [0-9]+, gas ${21_000 + 40 * PROBE_DATA_BYTES}, fee [1-9][0-9]* wei, exactly what left the account \\(`, 'u'));
    expect(lines.join('\n')).not.toMatch(/L1 data/u);
    expect(lines.join('\n')).toMatch(/^block gap, for information: at most [0-9]+ block\(s\) between the two endpoints' latest in 5 reads \(the engine allows 8\)$/mu);
    expect(lines.at(-1)).toBe('result: both endpoints support the preview on this chain');
    expect(code).toBe(0);
    // D1102's gas checks on each endpoint: anvil gives a call all the gas it asks for, starting as a real send (21,000
    // intrinsic gas), fits the whole round in one request, and charges the replayed transfers as it did for real.
    for (const node of [a, b]) {
      const at = new URL(node.url).origin;
      expect(lines).toContain(`${at}: gas cap: ok, a call asking for ${MAX_TX_GAS[BASE_SEPOLIA]} (the chain's limit) got all of it, and started as a real send does: overhead 21002 (21000 intrinsic gas, 2 for GAS)`);
      expect(lines).toContain(`${at}: gas pool: ok, a read after a full read and a call at the chain's limit got all of its ${MAX_READER_GAS}`);
      expect(lines.join('\n')).toContain(`${at}: gas cap, for information: a call asking for`);
      expect(lines).toContain(`${at}: intrinsic gas: ok, 2 real transfer(s) replayed, each charged exactly as on the chain (21000, 21000)`);
      // anvil has no slot numbers, as Base and Sonic have none.
      expect(lines).toContain(`${at}: slot number: ok, not on this chain (its blocks have none, and SLOTNUM fails in a simulated block)`);
    }
    // What went out: only these methods, and no address but the burn address, the listed tokens and the engine's own.
    expect(new Set(sent.map((s) => (JSON.parse(s) as { method: string }).method))).toEqual(new Set(['eth_chainId', 'eth_getCode', 'eth_getBlockByNumber', 'eth_getBalance', 'eth_simulateV1', 'eth_blockNumber', 'eth_getTransactionReceipt']));
    // eth_getCode asks for Permit2's code and the pinned harmless notes' (D1101) at the latest block, and (D1102's
    // replay) a real transfer's recipient at its parent block only.
    const codeOf = new Set([PERMIT2_ADDRESS, ...(HARMLESS_NOTES[BASE_SEPOLIA] ?? []).map((n) => n.address)]);
    const recipients = new Set(DEV.map((d) => d.toLowerCase()));
    for (const s of sent.map((x) => JSON.parse(x) as { method: string; params: unknown[] }).filter((x) => x.method === 'eth_getCode')) {
      if (s.params[1] === 'latest') expect(codeOf.has(s.params[0] as string)).toBe(true);
      else {
        expect(recipients.has(s.params[0] as string)).toBe(true);
        expect(s.params[1]).toMatch(/^0x[0-9a-f]+$/u);
      }
    }
    expect(lines.join('\n')).toContain(`harmless note WETH9 (0x4200000000000000000000000000000000000006): the known code (${HARMLESS_NOTES[BASE_SEPOLIA]?.[0]?.codeHash})`);
    const fees = new Set<string>();
    for (const s of sent) {
      const sim = JSON.parse(s) as { method: string; params: [{ blockStateCalls: { blockOverrides: { baseFeePerGas: string }; calls: { from: string; to: string; value: string; maxFeePerGas: string; maxPriorityFeePerGas: string; input: string }[] }[] }] };
      if (sim.method !== 'eth_simulateV1') continue;
      const block = sim.params[0].blockStateCalls[0];
      // D1102's gas-cap case: its own calls (checked in its own test).
      // D1102's gas requests and replays: their own calls (checked in their own tests).
      if (block?.calls.length !== 3 || block.calls[0]?.to === GAS_BURN_ADDRESS) continue;
      const user = block?.calls[1];
      // To itself with no value, or the coin send.
      const send = user?.to === PROBE_RECIPIENT;
      expect(user).toMatchObject({ from: BURN_ADDRESS.toLowerCase(), to: send ? PROBE_RECIPIENT : BURN_ADDRESS.toLowerCase(), value: send ? `0x${PROBE_SEND_WEI.toString(16)}` : '0x0' });
      // No data, or the data run's; no tip, or the tipped run's (half its fee cap).
      expect(['0x', probeData()]).toContain(user?.input);
      expect(user?.maxPriorityFeePerGas === '0x0' || BigInt(user?.maxPriorityFeePerGas ?? 0) * 2n === BigInt(user?.maxFeePerGas ?? 0)).toBe(true);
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
      expect(await evmPreviewProbe({ gapIntervalMs: 10, chainId: BASE_SEPOLIA, rpcs: [a.url, b.url], origin: ORIGIN, log: (l) => wrong.push(l) })).toBe(1);
      expect(wrong.join('\n')).toContain(`Permit2: code hash ${hash}, expected ${PERMIT2_CODE_HASHES[BASE_SEPOLIA]}: not the known Permit2`);
      const lines: string[] = [];
      expect(await evmPreviewProbe({ gapIntervalMs: 10, chainId: BASE_SEPOLIA, rpcs: [a.url, b.url], origin: ORIGIN, log: (l) => lines.push(l), permit2Hashes: {} })).toBe(1);
      expect(lines.join('\n')).toContain(`Permit2: code hash ${hash} (both endpoints) is not pinned for chain 84532 yet`);
      const pinned: string[] = [];
      expect(await evmPreviewProbe({ gapIntervalMs: 10, chainId: BASE_SEPOLIA, rpcs: [a.url, b.url], origin: ORIGIN, log: (l) => pinned.push(l), permit2Hashes: { [BASE_SEPOLIA]: hash } })).toBe(0);
      expect(pinned.join('\n')).toContain(`Permit2: the known code (${hash})`);
      await b.rpc('anvil_setCode', [PERMIT2_ADDRESS, '0x']);
      const one: string[] = [];
      expect(await evmPreviewProbe({ gapIntervalMs: 10, chainId: BASE_SEPOLIA, rpcs: [a.url, b.url], origin: ORIGIN, log: (l) => one.push(l), permit2Hashes: { [BASE_SEPOLIA]: hash } })).toBe(1);
      expect(one.join('\n')).toContain('Permit2: the two endpoints return different code at its address');
      // Base Sepolia's real Permit2 code (the fixture) on both nodes passes against the committed pin.
      for (const node of [a, b]) await node.rpc('anvil_setCode', [PERMIT2_ADDRESS, PERMIT2_CODE[BASE_SEPOLIA]]);
      const real: string[] = [];
      expect(await evmPreviewProbe({ gapIntervalMs: 10, chainId: BASE_SEPOLIA, rpcs: [a.url, b.url], origin: ORIGIN, log: (l) => real.push(l) })).toBe(0);
      expect(real.join('\n')).toContain(`Permit2: the known code (${PERMIT2_CODE_HASHES[BASE_SEPOLIA]})`);
    } finally {
      for (const node of [a, b]) await node.rpc('anvil_setCode', [PERMIT2_ADDRESS, '0x']);
    }
  });

  it('the transfer search follows the head: once the chain is more than REPLAY_MAX_LAG blocks past the block being read, it starts again from the head (blocks read once only), so a provider keeping only recent state can replay what it finds', async () => {
    const c = await startAnvil({ chainId: BASE_SEPOLIA, args: GAS_LIMIT });
    await plainTransfers(c);
    const d = await startAnvil({ chainId: BASE_SEPOLIA, args: [...GAS_LIMIT, '--fork-url', c.url] }).catch(async (e: unknown) => {
      await c.stop();
      throw e;
    });
    try {
      // Ten empty blocks above the transfers, then, at the search's first look at the head, 40 more on the first node
      // (the chain moving on while the search reads).
      await c.rpc('anvil_mine', ['0xa']);
      const start = BigInt(await c.rpc<string>('eth_blockNumber', []));
      const read: bigint[] = [];
      let heads = 0;
      const moving: typeof fetch = async (url, init) => {
        if (String(url).startsWith(c.url) && typeof init?.body === 'string') {
          const body = JSON.parse(init.body) as { method: string; params: unknown[] };
          if (body.method === 'eth_blockNumber' && ++heads === 2) await c.rpc('anvil_mine', ['0x28']);
          if (body.method === 'eth_getBlockByNumber' && body.params[1] === true) read.push(BigInt(body.params[0] as string));
        }
        return fetch(url, init);
      };
      const lines: string[] = [];
      await evmPreviewProbe({ gapIntervalMs: 10, chainId: BASE_SEPOLIA, rpcs: [c.url, d.url], origin: ORIGIN, log: (l) => lines.push(l), fetchImpl: moving, permit2Hashes: {} });
      // The first REPLAY_HEAD_EVERY blocks from the first head, then the new head and down, then below the first ones.
      const first = Array.from({ length: REPLAY_HEAD_EVERY }, (_, k) => start - BigInt(k));
      expect(read.slice(0, REPLAY_HEAD_EVERY)).toEqual(first);
      expect(read[REPLAY_HEAD_EVERY]).toBe(start + 40n);
      expect(new Set(read).size).toBe(read.length);
      expect(read).toContain(1n);
      expect(lines).toContain(`${new URL(c.url).origin}: intrinsic gas: ok, 2 real transfer(s) replayed, each charged exactly as on the chain (21000, 21000)`);
      expect(lines).toContain(`${new URL(d.url).origin}: intrinsic gas: ok, 2 real transfer(s) replayed, each charged exactly as on the chain (21000, 21000)`);
      expect(REPLAY_MAX_LAG).toBe(24n);
    } finally {
      await Promise.all([c.stop(), d.stop()]);
    }
  });

  it('the candidate (OP Sepolia) is probed like a covered chain: said to be a candidate; no Permit2 fails; with the code pinned, the checks pass', async () => {
    // Both nodes must hold the same chain for the pair to agree: d forks c.
    const c = await startAnvil({ chainId: OP_SEPOLIA, args: GAS_LIMIT });
    await plainTransfers(c);
    const d = await startAnvil({ chainId: OP_SEPOLIA, args: [...GAS_LIMIT, '--fork-url', c.url] }).catch(async (e: unknown) => {
      await c.stop();
      throw e;
    });
    try {
      // OP Sepolia's listed USDC (core known-tokens.ts), a token's code on both nodes.
      for (const node of [c, d]) await node.rpc('anvil_setCode', ['0x5fd84259d66Cd46123540766Be93DFE6D43130D7', TOKEN_CODE]);
      const none: string[] = [];
      expect(await evmPreviewProbe({ gapIntervalMs: 10, chainId: OP_SEPOLIA, rpcs: [c.url, d.url], origin: ORIGIN, log: (l) => none.push(l) })).toBe(1);
      expect(none.join('\n')).toContain(`chain ${OP_SEPOLIA} is a candidate: the preview doesn't run there yet`);
      expect(none.join('\n')).toContain('a chain without Permit2 is left out of the preview');
      // The simulation itself ran on the candidate.
      expect(none.join('\n')).toContain('no fee, both together: ok');
      const code = PERMIT2_CODE[BASE_SEPOLIA] as string;
      const hash = `0x${bytesToHex(keccak_256(hexToBytes(code.slice(2))))}`;
      for (const node of [c, d]) await node.rpc('anvil_setCode', [PERMIT2_ADDRESS, code]);
      const unpinned: string[] = [];
      expect(await evmPreviewProbe({ gapIntervalMs: 10, chainId: OP_SEPOLIA, rpcs: [c.url, d.url], origin: ORIGIN, log: (l) => unpinned.push(l) })).toBe(1);
      expect(unpinned.join('\n')).toContain(`code hash ${hash} (both endpoints) is not pinned for chain ${OP_SEPOLIA} yet`);
      // Pinned but the fee check not tried (the burn address can't pay): a candidate fails (security review of PR 455).
      const owed: string[] = [];
      expect(await evmPreviewProbe({ gapIntervalMs: 10, chainId: OP_SEPOLIA, rpcs: [c.url, d.url], origin: ORIGIN, log: (l) => owed.push(l), permit2Hashes: { [OP_SEPOLIA]: hash } })).toBe(1);
      expect(owed.join('\n')).toContain('base fee: not tried');
      expect(owed.join('\n')).toContain('base fee: required on a candidate chain');
      expect(owed.at(-1)).toBe('result: 1 check(s) failed: see above');
      // Funded (on these local nodes only), the fee check runs too. (On the real chain it shows a provider that charges
      // an L1 data fee in the simulation, which the engine doesn't count: a fail there keeps the chain out.)
      for (const node of [c, d]) await node.rpc('anvil_setBalance', [BURN_ADDRESS, `0x${(10n ** 18n).toString(16)}`]);
      const pinned: string[] = [];
      expect(await evmPreviewProbe({ gapIntervalMs: 10, chainId: OP_SEPOLIA, rpcs: [c.url, d.url], origin: ORIGIN, log: (l) => pinned.push(l), permit2Hashes: { [OP_SEPOLIA]: hash } })).toBe(0);
      expect(pinned.at(-1), pinned.join('\n')).toBe('result: both endpoints support the preview on this chain');
    } finally {
      await Promise.all([c.stop(), d.stop()]);
    }
  });

  it('the staff mainnet demo’s Base mainnet, on two local nodes as chain 8453 (nothing reaches a network): said to be a mainnet for the demo only; its pin (re-derived) is the known code; the fee checks are required; funded, it passes', async () => {
    const c = await startAnvil({ chainId: BASE_MAINNET, args: GAS_LIMIT });
    await plainTransfers(c);
    const d = await startAnvil({ chainId: BASE_MAINNET, args: [...GAS_LIMIT, '--fork-url', c.url] }).catch(async (e: unknown) => {
      await c.stop();
      throw e;
    });
    try {
      // Base mainnet's listed USDC, EURC and USDT (core known-tokens.ts) and its real Permit2 code (the fixture), on both.
      for (const node of [c, d]) {
        for (const t of ['0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', '0x60a3E35Cc302bFA44Cb288Bc5a4F316Fdb1adb42', '0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2']) await node.rpc('anvil_setCode', [t, TOKEN_CODE]);
        await node.rpc('anvil_setCode', [PERMIT2_ADDRESS, PERMIT2_CODE[BASE_MAINNET]]);
      }
      const pin = PERMIT2_CODE_HASHES[BASE_MAINNET]!;
      // Unfunded: the fee checks can't run, and a mainnet demo chain can't pass without them.
      const owed: string[] = [];
      expect(await evmPreviewProbe({ gapIntervalMs: 10, chainId: BASE_MAINNET, rpcs: [c.url, d.url], origin: ORIGIN, log: (l) => owed.push(l) })).toBe(1);
      const text = owed.join('\n');
      expect(text).toContain(`chain ${BASE_MAINNET} is a mainnet, for the staff mainnet demo only: the preview doesn't run there yet; read-only calls, nothing is signed or sent`);
      expect(text).toContain(`Permit2: the known code (${pin})`);
      expect(text).not.toContain('awaiting the Tech Lead');
      // The engine's own rounds ran on it (asked for as the mainnet demo's).
      expect(text).toContain('no fee, both together: ok');
      expect(text).toContain('base fee: required on a mainnet demo chain');
      // For information: the cadence beside the simulated block's + 1 s, and the gap against Base mainnet's 25.
      expect(text).toMatch(/block cadence, for information: \d+ blocks in \d+ s \(about [\d.]+ s a block\); the engine's simulated block is the base block's \+ 1 s/u);
      expect(text).toContain('(the engine allows 25)');
      expect(owed.at(-1)).toBe('result: 1 check(s) failed: see above');
      for (const node of [c, d]) await node.rpc('anvil_setBalance', [BURN_ADDRESS, `0x${(10n ** 18n).toString(16)}`]);
      const funded: string[] = [];
      expect(await evmPreviewProbe({ gapIntervalMs: 10, chainId: BASE_MAINNET, rpcs: [c.url, d.url], origin: ORIGIN, log: (l) => funded.push(l) })).toBe(0);
      expect(funded.at(-1), funded.join('\n')).toBe('result: both endpoints support the preview on this chain');
      // Other Permit2 code there fails: Base Sepolia's is not Base mainnet's.
      for (const node of [c, d]) await node.rpc('anvil_setCode', [PERMIT2_ADDRESS, PERMIT2_CODE[BASE_SEPOLIA]]);
      const wrong: string[] = [];
      expect(await evmPreviewProbe({ gapIntervalMs: 10, chainId: BASE_MAINNET, rpcs: [c.url, d.url], origin: ORIGIN, log: (l) => wrong.push(l) })).toBe(1);
      expect(wrong.join('\n')).toContain(`expected ${pin}: not the known Permit2`);
    } finally {
      await Promise.all([c.stop(), d.stop()]);
    }
  });

  it('the staff mainnet demo’s Sonic mainnet, on two local anvil nodes as chain 146 (which are not Sonic: no unused-gas charge; nothing reaches a network): said to be a mainnet for the demo only; its pin (re-derived) is the known code; Sonic’s gas-cap check fails there, so the probe fails', async () => {
    const c = await startAnvil({ chainId: SONIC_MAINNET, args: GAS_LIMIT });
    await plainTransfers(c);
    const d = await startAnvil({ chainId: SONIC_MAINNET, args: [...GAS_LIMIT, '--fork-url', c.url] }).catch(async (e: unknown) => {
      await c.stop();
      throw e;
    });
    try {
      for (const node of [c, d]) {
        await node.rpc('anvil_setCode', [PERMIT2_ADDRESS, PERMIT2_CODE[SONIC_MAINNET]!]);
        await node.rpc('anvil_setBalance', [BURN_ADDRESS, `0x${(10n ** 18n).toString(16)}`]);
      }
      const pin = PERMIT2_CODE_HASHES[SONIC_MAINNET]!;
      const lines: string[] = [];
      expect(await evmPreviewProbe({ gapIntervalMs: 10, chainId: SONIC_MAINNET, rpcs: [c.url, d.url], origin: ORIGIN, log: (l) => lines.push(l) })).toBe(1);
      const text = lines.join('\n');
      expect(text).toContain(`chain ${SONIC_MAINNET} is a mainnet, for the staff mainnet demo only: the preview doesn't run there yet; read-only calls, nothing is signed or sent`);
      expect(text).not.toContain('is a candidate');
      expect(text).toContain(`Permit2: the known code (${pin})`);
      expect(text).not.toContain('awaiting the Tech Lead');
      // Sonic's rule: the call at the chain's limit must be charged its use plus a tenth of the gas left; anvil isn't.
      expect(text).toMatch(/gas cap: a call asking for 16777216 started with \d+ and was charged \d+, not \d+ \(its use plus a tenth of the gas left, Sonic's rule\)/u);
      // The simulated block's + 12 s, Sonic's fixed step, and Sonic mainnet's own 3-block gap.
      expect(text).toMatch(/the engine's simulated block is the base block's \+ 12 s/u);
      expect(text).toContain('(the engine allows 3)');
      expect(text).not.toContain(`(the engine allows ${MAX_BLOCK_GAP})`);
      expect(lines.at(-1)).toMatch(/^result: \d+ check\(s\) failed: see above$/u);
      // Other Permit2 code there fails: Sonic testnet's is not Sonic mainnet's.
      for (const node of [c, d]) await node.rpc('anvil_setCode', [PERMIT2_ADDRESS, PERMIT2_CODE[SONIC_TESTNET]!]);
      const wrong: string[] = [];
      expect(await evmPreviewProbe({ gapIntervalMs: 10, chainId: SONIC_MAINNET, rpcs: [c.url, d.url], origin: ORIGIN, log: (l) => wrong.push(l) })).toBe(1);
      expect(wrong.join('\n')).toContain(`expected ${pin}: not the known Permit2`);
    } finally {
      await Promise.all([c.stop(), d.stop()]);
    }
  });

  it('the candidate Sonic testnet on anvil (which is not Sonic: it has no unused-gas charge, nor its Permit2): said to be a candidate, Permit2 missing against its pin (then, with its code set, the known code), the gas-cap check fails, the probe fails', async () => {
    const c = await startAnvil({ chainId: SONIC_TESTNET, args: GAS_LIMIT });
    await plainTransfers(c);
    const d = await startAnvil({ chainId: SONIC_TESTNET, args: [...GAS_LIMIT, '--fork-url', c.url] }).catch(async (e: unknown) => {
      await c.stop();
      throw e;
    });
    try {
      const lines: string[] = [];
      expect(await evmPreviewProbe({ gapIntervalMs: 10, chainId: SONIC_TESTNET, rpcs: [c.url, d.url], origin: ORIGIN, log: (l) => lines.push(l) })).toBe(1);
      const text = lines.join('\n');
      expect(text).toContain(`chain ${SONIC_TESTNET} is a candidate: the preview doesn't run there yet`);
      expect(lines).toContain(`Permit2: no code at its address, expected ${PERMIT2_CODE_HASHES[SONIC_TESTNET]}: chain ${SONIC_TESTNET} has a pinned Permit2, so these endpoints don't serve its real state`);
      expect(text).toMatch(/gas cap: a call asking for 16777216 started with \d+ and was charged \d+, not \d+ \(its use plus a tenth of the gas left, Sonic's rule\)/u);
      expect(text).toContain('simulated block time, for information:');
      expect(text).toMatch(/gas limits, for information: the largest in the \d+ latest block\(s\) read was \d+/u);
      expect(lines.at(-1)).toMatch(/^result: \d+ check\(s\) failed: see above$/u);
      // With Sonic testnet's real Permit2 code at its address: the known code, and the run still fails on the gas cap.
      for (const node of [c, d]) await node.rpc('anvil_setCode', [PERMIT2_ADDRESS, PERMIT2_CODE[SONIC_TESTNET]!]);
      const again: string[] = [];
      expect(await evmPreviewProbe({ gapIntervalMs: 10, chainId: SONIC_TESTNET, rpcs: [c.url, d.url], origin: ORIGIN, log: (l) => again.push(l) })).toBe(1);
      expect(again).toContain(`Permit2: the known code (${PERMIT2_CODE_HASHES[SONIC_TESTNET]})`);
      expect(again.join('\n')).not.toContain('awaiting');
      expect(again.at(-1)).toMatch(/^result: \d+ check\(s\) failed: see above$/u);
    } finally {
      await Promise.all([c.stop(), d.stop()]);
    }
  });

  it('the candidate Arbitrum Sepolia, on a Nitro stand-in over anvil: the Arbitrum reader runs, the L1 price line says whether the L1 data fee was exercised, and a zero price is carried into the result', async () => {
    const ARB = 421614;
    // The stand-in (anvil is not Nitro): ArbSys at 0x64 answering arbBlockNumber() with NUMBER and arbBlockHash(n)
    // with BLOCKHASH(n); ArbGasInfo at 0x6c answering getL1BaseFeeEstimate() with `price`; headers with an
    // l1BlockNumber (the number + 1, what NUMBER reads in the simulated block here); prevRandao 1 sent with each
    // simulation (Nitro reads 1 itself); receipts with gasUsedForL1 0.
    const ARBSYS_STANDIN = '0x60003560e01c8063a3b1b31d14601e57632b407a821460285760006000fd5b4360005260206000f35b6004354060005260206000f3';
    const gasInfo = (price: number) => `0x62${price.toString(16).padStart(6, '0')}60005260206000f3`;
    const nitro: typeof fetch = async (url, init) => {
      if (typeof init?.body !== 'string') return fetch(url, init);
      const req = JSON.parse(init.body) as { method: string; params: [{ blockStateCalls?: { blockOverrides: Record<string, string> }[] }] };
      if (req.method === 'eth_simulateV1') for (const b of req.params[0].blockStateCalls ?? []) b.blockOverrides.prevRandao = `0x${'0'.repeat(63)}1`;
      const res = await fetch(url, { ...init, body: JSON.stringify(req) });
      const answer = (await res.json()) as { result?: Record<string, unknown> | null };
      if (req.method === 'eth_getBlockByNumber' && answer.result) answer.result.l1BlockNumber = `0x${(BigInt(answer.result.number as string) + 1n).toString(16)}`;
      if (req.method === 'eth_getTransactionReceipt' && answer.result) answer.result.gasUsedForL1 = '0x0';
      return new Response(JSON.stringify(answer), { status: res.status, headers: res.headers });
    };
    const c = await startAnvil({ chainId: ARB, args: GAS_LIMIT });
    await plainTransfers(c);
    const d = await startAnvil({ chainId: ARB, args: [...GAS_LIMIT, '--fork-url', c.url] }).catch(async (e: unknown) => {
      await c.stop();
      throw e;
    });
    try {
      const code = PERMIT2_CODE[BASE_SEPOLIA] as string;
      const hash = `0x${bytesToHex(keccak_256(hexToBytes(code.slice(2))))}`;
      for (const node of [c, d]) {
        // Arbitrum Sepolia's listed USDC (core known-tokens.ts), Permit2's code, ArbSys, a funded burn address.
        await node.rpc('anvil_setCode', ['0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d', TOKEN_CODE]);
        await node.rpc('anvil_setCode', [PERMIT2_ADDRESS, code]);
        await node.rpc('anvil_setCode', ['0x0000000000000000000000000000000000000064', ARBSYS_STANDIN]);
        await node.rpc('anvil_setBalance', [BURN_ADDRESS, `0x${(10n ** 18n).toString(16)}`]);
      }
      const probe = async (price: number) => {
        for (const node of [c, d]) await node.rpc('anvil_setCode', [ARBGASINFO_ADDRESS, gasInfo(price)]);
        const lines: string[] = [];
        const exit = await evmPreviewProbe({ gapIntervalMs: 10, chainId: ARB, rpcs: [c.url, d.url], origin: ORIGIN, log: (l) => lines.push(l), fetchImpl: nitro, permit2Hashes: { [ARB]: hash } });
        return { exit, lines, text: lines.join('\n') };
      };
      const zero = await probe(0);
      expect(zero.exit, zero.text).toBe(0);
      // The pin is on the list awaiting the Tech Lead's re-derive: said so.
      expect(zero.lines).toContain(`Permit2: the pinned code (${hash}), awaiting the Tech Lead's re-derive (docs/operations.md "Permit2 code hash pins"): the chain can't be switched on until then`);
      expect(zero.text).toContain(`chain ${ARB} is a candidate: the preview doesn't run there yet`);
      expect(zero.lines).toContain('L1 data fee: not exercised (the price is 0 today): the fee runs below could not show how a provider counts it');
      expect(zero.lines.at(-1)).toBe('result: both endpoints support the preview on this chain (the L1 data fee was not exercised: its price was 0)');
      // The gas checks with the Arbitrum chain's limit and its larger reads.
      for (const node of [c, d]) {
        const at = new URL(node.url).origin;
        expect(zero.lines).toContain(`${at}: gas cap: ok, a call asking for 32000000 (the chain's limit) got all of it, and started as a real send does: overhead 21002 (21000 intrinsic gas, 2 for GAS)`);
        expect(zero.lines).toContain(`${at}: gas pool: ok, a read after a full read and a call at the chain's limit got all of its ${maxReaderGas('arbitrum')}`);
      }
      expect(zero.text).toContain('no fee, both together: ok');
      expect(zero.text).toMatch(/base fee ([1-9][0-9]*) wei and a tip of \1 wei, both together: ok/u);
      // The data run says the gas above 21,000 and 16 a byte: on anvil Prague's calldata floor (24,000 here; Nitro
      // charged none of it on 2026-12-16, 37,554 gas for these bytes, 554 of them L1 data gas).
      expect(zero.text).toMatch(new RegExp(`and ${PROBE_DATA_BYTES} bytes of data, both together: ok: .*exactly what left the account; L1 data gas in the run: 24000 \\(the gas above 21,000 and 16 a byte\\) \\(`, 'u'));
      // anvil's blocks have no sequencer: said, for information.
      expect(zero.text).toMatch(/^sequencer, for information: the latest block's miner is 0x[0-9a-f]{40}, not the sequencer/mu);
      const priced = await probe(7);
      expect(priced.exit, priced.text).toBe(0);
      expect(priced.lines).toContain('L1 data fee: price 7 and 7 wei a unit (ArbGasInfo.getL1BaseFeeEstimate()): the fee runs below include it, charged as gas');
      expect(priced.lines.at(-1)).toBe('result: both endpoints support the preview on this chain');
      // Without the stand-in's l1BlockNumber the engine refuses every run: the reader's checks are on.
      const plain: string[] = [];
      expect(await evmPreviewProbe({ gapIntervalMs: 10, chainId: ARB, rpcs: [c.url, d.url], origin: ORIGIN, log: (l) => plain.push(l), permit2Hashes: { [ARB]: hash } })).toBe(1);
      expect(plain.join('\n')).toContain('no fee, both together: unavailable (malformed)');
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
        if (calls?.[0]?.to === GAS_BURN_ADDRESS && calls[1]?.to === GAS_LEFT_ADDRESS && BigInt(calls[1].gas) === max) {
          calls[1].gas = `0x${(max - 400_000n).toString(16)}`;
          return fetch(url, { ...init, body: JSON.stringify(body) });
        }
      }
      return fetch(url, init);
    };
    const lines: string[] = [];
    expect(await evmPreviewProbe({ gapIntervalMs: 10, chainId: BASE_SEPOLIA, rpcs: [a.url, b.url], origin: ORIGIN, log: (l) => lines.push(l), fetchImpl: capping, permit2Hashes: {} })).toBe(1);
    expect(lines.join('\n')).toContain(`${new URL(a.url).origin}: gas cap: ok`);
    expect(lines.join('\n')).toContain(`${new URL(b.url).origin}: gas cap: a call asking for ${max} saw ${max - 400_000n - 21_002n}: this provider lowers a call's gas without saying so`);
    expect(lines.at(-1)).toBe('result: 1 check(s) failed: see above');
    // One whose pool for a request is too small for the engine's round (the review of PR 461: a cap between about
    // 23.5 and 30.2 million): a stand-in that gives the pool request's last call less.
    const smallPool: typeof fetch = async (url, init) => {
      if (String(url).startsWith(b.url) && typeof init?.body === 'string') {
        const body = JSON.parse(init.body) as { method: string; params: [{ blockStateCalls: { calls: { to: string; gas: string }[] }[] }] };
        const calls = body.method === 'eth_simulateV1' ? body.params[0].blockStateCalls[0]?.calls : undefined;
        if (calls?.[1]?.to === GAS_BURN_ADDRESS && calls[2]) {
          calls[2].gas = `0x${(MAX_READER_GAS - 1_000_000n).toString(16)}`;
          return fetch(url, { ...init, body: JSON.stringify(body) });
        }
      }
      return fetch(url, init);
    };
    const pool: string[] = [];
    expect(await evmPreviewProbe({ gapIntervalMs: 10, chainId: BASE_SEPOLIA, rpcs: [a.url, b.url], origin: ORIGIN, log: (l) => pool.push(l), fetchImpl: smallPool, permit2Hashes: {} })).toBe(1);
    expect(pool).toContain(`${new URL(a.url).origin}: gas pool: ok, a read after a full read and a call at the chain's limit got all of its ${MAX_READER_GAS}`);
    expect(pool).toContain(`${new URL(b.url).origin}: gas pool: after a full read and a call asking for ${max}, a read asking for ${MAX_READER_GAS} saw ${MAX_READER_GAS - 1_000_000n - 21_002n}, not ${MAX_READER_GAS - 21_002n}: this provider's gas for one request is too small for the engine's round`);
    expect(pool.at(-1)).toBe('result: 1 check(s) failed: see above');
    // A provider that refuses replays (PublicNode's -38026 on past blocks): each is sent again twice; refused every
    // time, it is "not checked", a fail said as such; refused once, the retry checks it.
    const refusing = (times: number): typeof fetch => {
      const seen = new Map<string, number>();
      return async (url, init) => {
        if (String(url).startsWith(b.url) && typeof init?.body === 'string') {
          const body = JSON.parse(init.body) as { method: string; params: [{ blockStateCalls: { calls: { from: string }[] }[] }] };
          const calls = body.method === 'eth_simulateV1' ? body.params[0].blockStateCalls[0]?.calls : undefined;
          if (calls?.length === 1 && calls[0]?.from !== BURN_ADDRESS.toLowerCase()) {
            const key = JSON.stringify(body.params);
            const n = (seen.get(key) ?? 0) + 1;
            seen.set(key, n);
            if (n <= times) return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: -38026, message: 'Client adjustable limit reached' } }), { headers: { 'content-type': 'application/json' } });
          }
        }
        return fetch(url, init);
      };
    };
    const always: string[] = [];
    expect(await evmPreviewProbe({ gapIntervalMs: 10, chainId: BASE_SEPOLIA, rpcs: [a.url, b.url], origin: ORIGIN, log: (l) => always.push(l), fetchImpl: refusing(99), permit2Hashes: {} })).toBe(1);
    expect(always.find((l) => l.startsWith(`${new URL(b.url).origin}: intrinsic gas:`))).toMatch(/^.*: intrinsic gas: not checked, this provider refused every replay; 2 not replayed \(.*-38026.*\): it may not simulate on past blocks; run the probe again later$/u);
    expect(always.at(-1)).toBe('result: 1 check(s) failed: see above');
    const once: string[] = [];
    expect(await evmPreviewProbe({ gapIntervalMs: 10, chainId: BASE_SEPOLIA, rpcs: [a.url, b.url], origin: ORIGIN, log: (l) => once.push(l), fetchImpl: refusing(1), permit2Hashes: {} })).toBe(0);
    expect(once).toContain(`${new URL(b.url).origin}: intrinsic gas: ok, 2 real transfer(s) replayed, each charged exactly as on the chain (21000, 21000)`);
  });

  it('the slot number check sends a refused answer again twice, an HTTP 429 or a failed request as an error answer; after a third it fails, named', async () => {
    const tried = async (refusals: number, refuse: () => Response) => {
      const lines: string[] = [];
      const left = new Map([a.url, b.url].map((u) => [new URL(u).origin, refusals]));
      const fetchImpl: typeof fetch = async (url, init) => {
        const at = new URL(String(url)).origin;
        if (typeof init?.body === 'string' && init.body.includes(SLOT_ADDRESS)) {
          const n = left.get(at) as number;
          left.set(at, n - 1);
          if (n > 0) return refuse();
        }
        return fetch(url, init);
      };
      const exit = await evmPreviewProbe({ gapIntervalMs: 10, chainId: BASE_SEPOLIA, rpcs: [a.url, b.url], origin: ORIGIN, log: (l) => lines.push(l), permit2Hashes: {}, fetchImpl });
      return { exit, lines: lines.filter((l) => l.includes('slot number:')) };
    };
    const kinds: (() => Response)[] = [
      () => new Response('{"jsonrpc":"2.0","id":1,"error":{"code":-32005,"message":"rate limit"}}'),
      () => new Response('too many requests', { status: 429 }),
      () => { throw new TypeError('fetch failed'); },
    ];
    for (const refuse of kinds) {
      const twice = await tried(2, refuse);
      expect(twice.exit, twice.lines.join('\n')).toBe(0);
      expect(twice.lines.filter((l) => l.includes('slot number: ok, not on this chain'))).toHaveLength(2);
      const thrice = await tried(3, refuse);
      expect(thrice.exit).toBe(1);
      expect(thrice.lines.filter((l) => l.includes('slot number: the simulation was refused ('))).toHaveLength(2);
    }
  });

  it('a slot number on one endpoint only, a wrong one, and a coin send that loses more: each fails the probe, named', async () => {
    // The coin send is only tried when the burn address holds coin (on these local nodes only).
    for (const node of [a, b]) await node.rpc('anvil_setBalance', [BURN_ADDRESS, `0x${(10n ** 18n).toString(16)}`]);
    const stand = async (change: (url: string, req: { method: string; params: [{ blockStateCalls?: { calls: { to: string; value: string }[] }[] }] }, answer: { result?: Record<string, unknown> & { calls?: unknown }[] }) => void) => {
      const lines: string[] = [];
      const fetchImpl: typeof fetch = async (url, init) => {
        const res = await fetch(url, init);
        if (typeof init?.body !== 'string') return res;
        const answer = (await res.json()) as never;
        change(String(url), JSON.parse(init.body) as never, answer);
        return new Response(JSON.stringify(answer), { status: res.status, headers: res.headers });
      };
      const exit = await evmPreviewProbe({ gapIntervalMs: 10, chainId: BASE_SEPOLIA, rpcs: [a.url, b.url], origin: ORIGIN, log: (l) => lines.push(l), permit2Hashes: {}, fetchImpl });
      return { exit, lines };
    };
    /** A node whose blocks say slot 7 and whose SLOTNUM reads `reads`. */
    const slot = (only: (url: string) => boolean, reads: number) => (url: string, req: { method: string; params: [{ blockStateCalls?: { calls: { to: string }[] }[] }] }, answer: { result?: Record<string, unknown> & { calls?: unknown }[] }) => {
      if (!only(url) || !answer.result) return;
      if (req.method === 'eth_getBlockByNumber') answer.result.slotNumber = '0x7';
      if (req.method === 'eth_simulateV1' && req.params[0].blockStateCalls?.[0]?.calls[0]?.to === SLOT_ADDRESS) answer.result[0]!.calls = [{ status: '0x1', returnData: `0x${reads.toString(16).padStart(64, '0')}`, gasUsed: '0x5208', logs: [] }];
    };
    const both = await stand(slot(() => true, 8));
    expect(both.exit, both.lines.join('\n')).toBe(0);
    expect(both.lines.filter((l) => l.endsWith("slot number: ok, SLOTNUM reads 8 in a simulated block, the base block's + 1"))).toHaveLength(2);
    const one = await stand(slot((u) => u.startsWith(b.url), 8));
    expect(one.exit).toBe(1);
    expect(one.lines).toContain('slot number: only one of the two endpoints has it: they run different rules');
    const stale = await stand(slot(() => true, 7));
    expect(stale.exit).toBe(1);
    expect(stale.lines.at(-1)).toBe('result: 2 check(s) failed: see above');
    // The coin send's own log from a token's address: the engine takes it for a token it can't read.
    const odd = await stand((_url, req, answer) => {
      const call = req.method === 'eth_simulateV1' ? req.params[0].blockStateCalls?.[0]?.calls[1] : undefined;
      if (call?.value !== '0x1' || call.to !== PROBE_RECIPIENT) return;
      const calls = answer.result?.[0]?.calls as { logs: { address: string }[] }[];
      for (const l of calls[1]?.logs ?? []) l.address = `0x${'f'.repeat(40)}`;
    });
    expect(odd.exit).toBe(1);
    expect(odd.lines.filter((l) => l.startsWith('a send of 1 wei, ') && l.includes(': unavailable (unsupported)'))).toHaveLength(3);
  });

  it('a node that isn\'t the chain asked for fails the probe', async () => {
    const other = await startAnvil({ chainId: 11155111 });
    try {
      const lines: string[] = [];
      expect(await evmPreviewProbe({ gapIntervalMs: 10, chainId: BASE_SEPOLIA, rpcs: [a.url, other.url], origin: ORIGIN, log: (l) => lines.push(l) })).toBe(1);
      expect(lines.join('\n')).toMatch(/chain id "0xaa36a7", expected 84532/u);
    } finally {
      await other.stop();
    }
  });
});
