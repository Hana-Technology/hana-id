// The simplified, fail-stop EVM relayer (evm-relayer.ts, D851) against a fake chain (test/evm-mock.ts) in the Workers
// test pool. One test per rule of the header: every record transition, every halt reason (reaching it, staying safe
// while halted, the staff tool that resolves it, staffResume), every staff tool's refusals, the in-object check, crashes
// at each step, concurrency, the caps, the daily backstop, RPC failures on the read endpoint and on the fallback, and
// no key, raw transaction or URL in a log or an error. Each object gets its own config (EVM_SPONSOR for the local chain
// 31337 in a `local*` env, a test relayer key) by replacing its instance's env, as test/near-relay.test.ts does; after
// a crash the new instance gets it again. The test clock starts a year ahead of the real one, so no alarm fires on its
// own: tests run them.
import { type ExecuteInput, SPONSOR_DELEGATES, type SignedAuthorization, encodeExecuteCalldata, executeDigest, signAuthorization, signExecute, signSponsorTx } from '@hana-id/core/evm-sponsor';
import { secp256k1 } from '@noble/curves/secp256k1';
import { sha256 } from '@noble/hashes/sha256';
import { runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../src/env.ts';
import {
  EVM_RELAYER_ALARM_MAX_MS,
  EVM_RELAYER_ALARM_MS,
  EVM_RELAYER_AUTO_MIN_PAUSE_MS,
  EVM_RELAYER_AUTO_RAN_OUT_AGAIN_MS,
  EVM_RELAYER_AUTO_WHO,
  EVM_RELAYER_MONEY_CHECK_MS,
  EVM_RELAYER_MONEY_FAST_MS,
  EVM_RELAYER_BASE_FEE_TTL_MS,
  EVM_RELAYER_BUMP_AFTER_MS,
  EVM_RELAYER_IDLE_CHECK_MS,
  EVM_RELAYER_STAFF_GUARD,
  EVM_RELAYER_MAX_QUEUE,
  EVM_RELAYER_MAX_RECORDS,
  EVM_RELAYER_MAX_UNMINED,
  EVM_RELAYER_MAX_VERSIONS,
  EVM_RELAYER_REMEMBER_MS,
  EVM_RELAYER_STUCK_AFTER_DEADLINE_MS,
  type EvmRelayer,
  type EvmRelayerSendAnswer,
  type EvmRelayerSendRequest,
  bumpedFees,
  cancelFees,
  evmRelayKeyAddress,
  evmRelayerError,
  evmRelayerName,
  hasFeeHeadroom,
  maxStartingFees,
  REJECTION_CAUSE,
  relayerPins,
  verifySend,
} from '../src/evm-relayer.ts';
import { evmRelayerStaffAdoptNonce, evmRelayerStaffCancel, evmRelayerStaffClose, evmRelayerStaffFill, evmRelayerStaffResume, evmRelayerStaffStatus } from '../src/evm-relayer-staff.ts';
import { EVM_REJECTIONS, classifyRejection, forgetVerifiedChains } from '../src/evm/sponsor-chain.ts';
import { checksumEvmAddress, evmSponsorVar, parseEvmSponsorConfig, sponsorChain } from '../src/evm/sponsor-config.ts';
import { uid } from './helpers.ts';
import { EvmMock, FALLBACK_RPC, type Hex, PRIMARY_RPC, addressOf, decodeRawTx } from './evm-mock.ts';

const CHAIN = 31337;
const DELEGATE = SPONSOR_DELEGATES[CHAIN]!.address as Hex;
const CHECK_IN = '0xa84BBd91a395ae028eE2890DcA0e20570C1Aa39e' as Hex;
const GWEI = 10n ** 9n;
const ETH = 10n ** 18n;
const KEYED_RPC = 'https://evm-keyed.test.invalid/v2/SECRET-PROVIDER-KEY';

/** Test-only keys, derived at run time (never literals). */
const testKey = (label: string): Uint8Array => sha256(new TextEncoder().encode(`hana-id evm-relayer test key: ${label}`));
const keyHex = (d: Uint8Array): string => `0x${Array.from(d, (b) => b.toString(16).padStart(2, '0')).join('')}`;
const addressFor = (d: Uint8Array): Hex => checksumEvmAddress(addressOf(secp256k1.getPublicKey(d, false))) as Hex;
const toHex = (b: Uint8Array): Hex => `0x${Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')}`;
const RELAYER_KEY = testKey('relayer');
const RELAYER = addressFor(RELAYER_KEY);
const OTHER_KEY = testKey('another relayer');
const OTHER = addressFor(OTHER_KEY);
const USER_KEY = testKey('user');
const USER = addressFor(USER_KEY);

const chainSettings = (over: Record<string, unknown> = {}) => ({
  rpc: PRIMARY_RPC,
  rpcFallback: FALLBACK_RPC,
  delegate: DELEGATE,
  opStack: false,
  maxGasPerTx: 300_000,
  maxFeePerGasGwei: 1,
  maxPriorityFeePerGasGwei: 0.01,
  maxCallsPerBatch: 4,
  deadlineMaxS: 300,
  minGas: 100_000,
  dailyBudgetEth: 0.02,
  appDailyBudgetEth: 0.01,
  lowBalanceEth: 0.05,
  perUserPerDay: 30,
  perAppPerDay: 2000,
  sendsPerDay: 5000,
  sendsPerMinute: 60,
  // D890: the automatic restart switched on here (its tests); default off.
  autoRestart: true,
  ...over,
});
const sponsorVar = (over: Record<string, unknown> = {}, relayerAddress: string = RELAYER): string => evmSponsorVar({ relayerAddress, chains: { [CHAIN]: chainSettings(over) as never }, apps: {} });
const overlay = (over: Partial<Record<string, string | undefined>> = {}): Partial<Env> => ({ ENV_NAME: 'local-evm-test', NETWORK: 'testnet', EVM_SPONSOR: sponsorVar(), EVM_RELAY_KEYS: JSON.stringify([keyHex(RELAYER_KEY)]), ...over });

/**
 * The tests read `send`'s answer as the success branch (a refusal, `{ ok: false, refused, reason }`, is read through
 * codeOf); listed first, this signature wins overload resolution, and the stub is still a DurableObjectStub.
 */
type Stub = { send(req: EvmRelayerSendRequest): Promise<Extract<EvmRelayerSendAnswer, { ok: true }>> } & DurableObjectStub<EvmRelayer>;
async function configure(stub: Stub, over: Partial<Env> = overlay()): Promise<void> {
  await runInDurableObject(stub, (instance: EvmRelayer) => {
    const self = instance as unknown as { env: Env };
    self.env = { ...self.env, ...over } as Env;
  });
}
async function fresh(over: Partial<Env> = overlay()): Promise<Stub> {
  const ns = env.EVM_RELAYER!;
  const stub = ns.get(ns.idFromName(`${evmRelayerName(CHAIN)}-test-${uid()}`)) as Stub;
  await configure(stub, over);
  return stub;
}
/** Crashes the object (memory lost, storage kept) and returns a stub to the next instance, configured. */
async function crash(stub: Stub, over: Partial<Env> = overlay()): Promise<Stub> {
  await runInDurableObject(stub, (_i, state) => state.abort('test crash')).catch(() => undefined);
  const next = env.EVM_RELAYER!.get(stub.id) as Stub;
  await configure(next, over);
  return next;
}

let now = 0;
/**
 * The test clock's start: 08:00 UTC a year ahead of the real clock, never a fixed date. The objects' alarms are set from
 * it, and the runtime rings at once an alarm the real clock has passed: from a fixed 2027-01-15 08:00 they would have
 * rung by themselves from that time, under the tests' feet.
 */
const T0 = Math.floor(Date.now() / 86_400_000) * 86_400_000 + 365 * 86_400_000 + 8 * 3_600_000;
const nowS = (): bigint => BigInt(Math.floor(now / 1000));
const advance = (ms: number): void => void (now += ms);
let executeNonce = 0n;

/** An Execute signature by `key` with no signer-side checks (so the object's own checks are what refuses). */
function signRaw(e: ExecuteInput, key: Uint8Array): Hex {
  let digest: Uint8Array;
  try {
    digest = executeDigest(e);
  } catch {
    return `0x${'11'.repeat(64)}1b`;
  }
  const sig = secp256k1.sign(digest, key);
  return `0x${sig.r.toString(16).padStart(64, '0')}${sig.s.toString(16).padStart(64, '0')}${(27 + sig.recovery).toString(16)}` as Hex;
}
let userSeq = 0;
/**
 * A request signed by `key` for its own account; without a key, by a fresh test user's (one unmined batch per account,
 * D851), or by USER_KEY when the test names the account itself.
 */
function request(over: Partial<Omit<EvmRelayerSendRequest, 'execute'>> & { execute?: Partial<ExecuteInput> } = {}, given?: Uint8Array): EvmRelayerSendRequest {
  const key = given ?? (over.execute?.account ? USER_KEY : testKey(`user ${userSeq++}`));
  const gas = over.gas ?? 200_000n;
  const maxFeePerGas = over.maxFeePerGas ?? GWEI / 10n;
  const execute: ExecuteInput = { chainId: CHAIN, account: addressFor(key), implementation: DELEGATE, calls: [{ to: CHECK_IN, value: 0n, data: '0x183ff085' }], nonce: executeNonce++, deadline: nowS() + 300n, relayer: RELAYER, minGas: 100_000n, ...over.execute };
  const { execute: _e, ...rest } = over;
  return { chainId: CHAIN, execute, signature: signRaw(execute, key), gas, maxFeePerGas, maxPriorityFeePerGas: GWEI / 1000n, reservedWei: gas * maxFeePerGas + 10n ** 12n, ...rest };
}
const digestOf = (req: EvmRelayerSendRequest): Hex => toHex(executeDigest(req.execute));
const authorization = (over: { nonce?: bigint } = {}, key = USER_KEY): SignedAuthorization => signAuthorization(key, { chainId: CHAIN, address: DELEGATE, nonce: over.nonce ?? 0n }, { enabledChains: [CHAIN] });
/** A transaction from the relayer's own key that this object did not send (the key used elsewhere). */
function foreign(nonce: number, maxFeePerGas = GWEI): ReturnType<typeof decodeRawTx> {
  return decodeRawTx(signSponsorTx(RELAYER_KEY, { type: 'eip1559', chainId: BigInt(CHAIN), nonce: BigInt(nonce), maxFeePerGas, maxPriorityFeePerGas: GWEI / 100n, gas: 21_000n, to: new Uint8Array(20).fill(0xee), value: 0n, data: new Uint8Array(), accessList: [] }));
}

async function codeOf(p: Promise<unknown>): Promise<string> {
  try {
    const r = (await p) as { ok?: boolean; refused?: string; reason?: string | null } | undefined;
    // send answers a coded refusal as a value ({ ok: false, refused, reason }), not by throwing.
    if (r && r.ok === false) return r.reason ? `${r.refused}:${r.reason}` : r.refused!;
    return 'no error';
  } catch (e) {
    const c = evmRelayerError(e);
    return c ? (c.reason ? `${c.code}:${c.reason}` : c.code) : `uncoded: ${(e as Error).message}`;
  }
}

interface StoredRec {
  nonce: number;
  digest: string | null;
  versions: { hash: string; kind: string; raw: string; maxFeePerGas: string; maxPriorityFeePerGas: string }[];
  accepted: boolean;
  rejected: string | null;
  seen: { hash: string; block: number } | null;
}
async function stored(stub: Stub) {
  return runInDurableObject(stub, async (_i, state) => {
    const kv = state.storage.kv;
    return {
      meta: kv.get<{ nextNonce: number | null; dayWei: string; alarmMs: number; remembered: number; address: string; gapSeen: number | null }>('meta'),
      recs: Array.from(kv.list<StoredRec>({ prefix: 'rec:' }), ([, v]) => v),
      digs: Array.from(kv.list({ prefix: 'dig:' }), ([k]) => k),
      alarm: await state.storage.getAlarm(),
    };
  });
}
async function until(cond: () => boolean): Promise<void> {
  for (let i = 0; !cond(); i++) {
    if (i > 2000) throw new Error('Timed out waiting for a condition');
    await new Promise((r) => setTimeout(r, 5));
  }
}
const halted = async (stub: Stub) => (await stub.status()).halted;
const WHO = 'staff@example.test';

let chain: EvmMock;
beforeEach(() => {
  forgetVerifiedChains();
  now = T0;
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  chain = new EvmMock({ chainId: CHAIN }).install();
});
afterEach(() => vi.restoreAllMocks());

describe('verifySend: the in-object check', () => {
  const setting = parseEvmSponsorConfig(sponsorVar(), { network: 'testnet', envName: 'local-evm-test', pinnedDelegates: SPONSOR_DELEGATES });
  const chainCfg = sponsorChain((setting as { config: Parameters<typeof sponsorChain>[0] }).config, CHAIN)!;
  const ctx = (over: Partial<Parameters<typeof verifySend>[1]> = {}) => ({ chain: chainCfg, relayer: RELAYER, pinned: SPONSOR_DELEGATES, nowMs: now, ...over });
  const code = (req: EvmRelayerSendRequest, c = ctx()): string => {
    try {
      verifySend(req, c);
      return 'ok';
    } catch (e) {
      return evmRelayerError(e)?.code ?? 'uncoded';
    }
  };

  it('builds execute(...) to the account with value 0 from the Execute and its signature; the digest is its own', () => {
    const req = request({ authorization: authorization() }, USER_KEY);
    const v = verifySend(req, ctx());
    expect(v).toMatchObject({ digest: digestOf(req), to: USER.toLowerCase(), gas: req.gas, fees: { maxFeePerGas: req.maxFeePerGas, maxPriorityFeePerGas: req.maxPriorityFeePerGas }, deadline: Number(req.execute.deadline) });
    expect(v.data).toBe(encodeExecuteCalldata(req.execute, req.signature).toLowerCase());
    expect(v.authorization).toMatchObject({ chainId: CHAIN, address: DELEGATE, nonce: '0' });
  });

  it('refuses each unsafe field with its code', () => {
    const other = testKey('someone else');
    const cases: [EvmRelayerSendRequest, string][] = [
      [request({ execute: { account: USER } }, other), 'invalid_request'],
      [request({ execute: { relayer: OTHER } }), 'invalid_request'],
      [request({ execute: { implementation: CHECK_IN } }), 'invalid_request'],
      [request({ execute: { chainId: 84532 } }), 'invalid_request'],
      [{ ...request(), chainId: 84532 }, 'invalid_request'],
      [request({ execute: { calls: [{ to: CHECK_IN, value: 1n, data: '0x183ff085' }] } }), 'invalid_request'],
      [request({ execute: { calls: [{ to: USER, value: 0n, data: '0x' }] } }, USER_KEY), 'invalid_request'],
      [request({ execute: { calls: [{ to: DELEGATE, value: 0n, data: '0x' }] } }), 'invalid_request'],
      [request({ execute: { calls: [{ to: RELAYER, value: 0n, data: '0x' }] } }), 'invalid_request'],
      [request({ execute: { calls: [{ to: `0x${'0'.repeat(40)}`, value: 0n, data: '0x' }] } }), 'invalid_request'],
      [request({ execute: { calls: [] } }), 'invalid_request'],
      [request({ execute: { calls: Array.from({ length: 5 }, () => ({ to: CHECK_IN, value: 0n, data: '0x183ff085' as Hex })) } }), 'invalid_request'],
      [request({ execute: { minGas: 99_999n } }), 'invalid_request'],
      [request({ execute: { minGas: 200_001n } }), 'invalid_request'],
      [request({ execute: { account: RELAYER } }, RELAYER_KEY), 'invalid_request'],
      [request({ gas: 300_001n }), 'invalid_request'],
      [request({ gas: 20_999n, execute: { minGas: 100_000n } }), 'invalid_request'],
      [request({ maxFeePerGas: GWEI + 1n }), 'invalid_request'],
      [request({ maxFeePerGas: 0n }), 'invalid_request'],
      [request({ maxFeePerGas: 1000n, maxPriorityFeePerGas: 1001n, reservedWei: ETH }), 'invalid_request'],
      [request({ maxPriorityFeePerGas: GWEI / 100n }), 'fees_too_high'],
      [request({ reservedWei: 200_000n * (GWEI / 10n) - 1n }), 'invalid_request'],
      [request({ execute: { deadline: nowS() + 5n } }), 'deadline_passed'],
      [request({ execute: { deadline: nowS() + 361n } }), 'invalid_request'],
      [{ ...request(), signature: '0x1234' as Hex }, 'invalid_request'],
      [request({ authorization: { ...authorization(), chainId: 84532 } }, USER_KEY), 'invalid_request'],
      [request({ authorization: authorization({}, other) }, USER_KEY), 'invalid_request'],
      [request({ authorization: { ...authorization(), address: CHECK_IN } }, USER_KEY), 'invalid_request'],
      [request({ authorization: { ...authorization(), s: `0x${'f'.repeat(64)}` as Hex } }, USER_KEY), 'invalid_request'],
    ];
    for (const [req, want] of cases) expect([req.execute, code(req)]).toEqual([req.execute, want]);
    expect(code(request())).toBe('ok');
  });

  it('only a deployed (non-placeholder) pinned delegate that the config names: else relayer_unconfigured', () => {
    expect(code(request(), ctx({ pinned: { [CHAIN]: { address: DELEGATE, placeholder: true } } }))).toBe('relayer_unconfigured');
    expect(code(request(), ctx({ pinned: { [CHAIN]: { address: CHECK_IN, placeholder: false } } }))).toBe('relayer_unconfigured');
    expect(code(request(), ctx({ pinned: {} }))).toBe('relayer_unconfigured');
  });

  it('fee headroom: two bumps must fit under the caps; maxStartingFees is the edge; bumps are × 1.125 and at least +10%', () => {
    const caps = { maxFeePerGasWei: GWEI, maxPriorityFeePerGasWei: GWEI / 100n };
    const edge = maxStartingFees(caps);
    expect(hasFeeHeadroom(edge, caps)).toBe(true);
    expect(hasFeeHeadroom({ ...edge, maxFeePerGas: edge.maxFeePerGas + 1n }, caps)).toBe(false);
    expect(hasFeeHeadroom({ ...edge, maxPriorityFeePerGas: edge.maxPriorityFeePerGas + 1n }, caps)).toBe(false);
    expect(bumpedFees({ maxFeePerGas: 800n, maxPriorityFeePerGas: 8n }, caps)).toEqual({ maxFeePerGas: 900n, maxPriorityFeePerGas: 9n });
    expect(bumpedFees({ maxFeePerGas: GWEI, maxPriorityFeePerGas: GWEI / 100n }, caps)).toBeNull();
    expect(bumpedFees({ maxFeePerGas: (GWEI * 95n) / 100n, maxPriorityFeePerGas: 1n }, caps)).toBeNull();
  });
});

describe('send: new records', () => {
  it('a fresh object reads the pending count ONCE, signs type 2 at it, persists (alarm set) before the broadcast; the same Execute is a replay', async () => {
    chain.setMined(RELAYER, 7);
    const stub = await fresh();
    const req = request({}, USER_KEY);
    const sent = await stub.send(req);
    expect(sent).toMatchObject({ digest: digestOf(req), relayerNonce: 7, replay: false });
    const tx = chain.pooled(RELAYER, 7)!;
    expect(tx).toMatchObject({ type: 2, from: RELAYER.toLowerCase(), to: USER.toLowerCase(), nonce: 7, value: 0n, gas: req.gas, maxFeePerGas: req.maxFeePerGas });
    expect([sent.transactionHash, sent.raw]).toEqual([tx.hash, tx.raw]);
    expect((await stored(stub)).alarm).toBe(now + EVM_RELAYER_ALARM_MS);
    // Later sends never read the count again.
    const reads = () => chain.calls.filter((c) => c.method === 'eth_getTransactionCount').length;
    expect(reads()).toBe(1);
    expect((await stub.send(request())).relayerNonce).toBe(8);
    expect(reads()).toBe(1);
    // The same Execute from a real signer: the same digest, a replay, nothing new sent.
    expect(await stub.send({ ...req, signature: signExecute(USER_KEY, req.execute, { enabledChains: [CHAIN] }) })).toMatchObject({ transactionHash: sent.transactionHash, raw: sent.raw, replay: true });
    expect(chain.broadcasts).toHaveLength(2);
    expect(await stub.lookup(digestOf(req))).toMatchObject({ state: 'pending', relayerNonce: 7, transactionHash: tx.hash, hashes: [tx.hash], minedHash: null, outcome: null, costWei: null, reservedWei: req.reservedWei });
  });

  it('type 4 with the user’s authorization', async () => {
    const stub = await fresh();
    const sent = await stub.send(request({ authorization: authorization() }, USER_KEY));
    expect(chain.pooled(RELAYER, sent.relayerNonce)).toMatchObject({ type: 4, authorizations: 1, to: USER.toLowerCase() });
  });

  it('refuses before reading or signing anything: a bad request, wrong chain, unconfigured chain, missing or wrong key', async () => {
    const stub = await fresh();
    expect(await codeOf(stub.send(request({ execute: { calls: [] } })))).toBe('invalid_request');
    expect(await codeOf(stub.send({ ...request(), chainId: 84532 }))).toBe('relayer_unconfigured');
    for (const keys of [undefined, 'not json', JSON.stringify([keyHex(OTHER_KEY)]), JSON.stringify([keyHex(RELAYER_KEY), keyHex(OTHER_KEY)])]) {
      await configure(stub, overlay({ EVM_RELAY_KEYS: keys }));
      expect(await codeOf(stub.send(request()))).toBe('relayer_misconfigured');
    }
    await configure(stub, overlay({ EVM_SPONSOR: undefined }));
    expect(await codeOf(stub.send(request()))).toBe('relayer_unconfigured');
    expect(chain.calls).toEqual([]);
    await configure(stub);
    await stub.send(request());
    expect(await codeOf(stub.send({ ...request(), chainId: 84532 }))).toBe('wrong_chain');
  });

  it('a fresh object whose read endpoint is down: rpc_unavailable, nothing stored, the fallback never read', async () => {
    chain.modes[0] = 'down';
    const stub = await fresh();
    expect(await codeOf(stub.send(request()))).toBe('rpc_unavailable');
    expect((await stored(stub)).meta).toBeUndefined();
    expect(chain.calls.filter((c) => c.endpoint === 1)).toEqual([]);
  });

  it(`caps: ${EVM_RELAYER_MAX_UNMINED} unmined (records seen mined don’t count), ${EVM_RELAYER_MAX_RECORDS} records in all, ${EVM_RELAYER_MAX_QUEUE} waiting`, { retry: 0 }, async () => {
    const stub = await fresh();
    chain.safeDepth = 1000;
    for (let round = 0; round < EVM_RELAYER_MAX_RECORDS / EVM_RELAYER_MAX_UNMINED; round++) {
      for (let i = 0; i < EVM_RELAYER_MAX_UNMINED; i++) await stub.send(request());
      expect(await codeOf(stub.send(request()))).toBe('relayer_busy');
      chain.mine(RELAYER, Number.POSITIVE_INFINITY, { after: 0 });
      await runDurableObjectAlarm(stub);
    }
    expect(await stub.status()).toMatchObject({ unmined: 0, awaitingConfirmation: EVM_RELAYER_MAX_RECORDS });
    expect(await codeOf(stub.send(request()))).toBe('relayer_busy');
    chain.safeDepth = 2;
    await runDurableObjectAlarm(stub);
    expect(await stub.status()).toMatchObject({ unmined: 0, awaitingConfirmation: EVM_RELAYER_MAX_RECORDS - 20 });
    // The queue: a send held mid-broadcast, then more than 16 waiting.
    let gate = true;
    let entered = false;
    chain.onSend = async () => {
      entered = true;
      while (gate) await new Promise((r) => setTimeout(r, 5));
      return undefined;
    };
    const slow = stub.send(request());
    await until(() => entered);
    const queued = Array.from({ length: 20 }, () => codeOf(stub.send(request())));
    await new Promise((r) => setTimeout(r, 100));
    gate = false;
    await slow;
    const out = await Promise.all(queued);
    expect(out.filter((x) => x === 'relayer_busy').length).toBeGreaterThanOrEqual(20 - EVM_RELAYER_MAX_QUEUE);
  });

  it('the daily backstop: worst cases (gas at the fee cap) past 2 × dailyBudgetEth a UTC day are refused, a mined one settles to its cost, the next day starts at 0', async () => {
    const stub = await fresh();
    const big = (): EvmRelayerSendRequest => request({ reservedWei: (15n * ETH) / 1000n });
    const worst = (15n * ETH) / 1000n + 200_000n * (GWEI - GWEI / 10n);
    await stub.send(big());
    await stub.send(big());
    expect(await codeOf(stub.send(big()))).toBe('daily_cap');
    expect((await stored(stub)).meta?.dayWei).toBe((2n * worst).toString());
    chain.mine(RELAYER, 1);
    await runDurableObjectAlarm(stub);
    // The fake chain's receipt says 1 gwei a gas, above the version's own max fee (0.1 gwei): the cost is bounded by it (D868).
    expect((await stored(stub)).meta?.dayWei).toBe((worst + 21_000n * (GWEI / 10n)).toString());
    await stub.send(big());
    advance(24 * 60 * 60_000);
    expect(await codeOf(stub.send(big()))).toBe('no error');
  });
});

describe('idempotency and the queue', () => {
  it('N concurrent sends get N consecutive nonces, each broadcast once, in nonce order', { retry: 0 }, async () => {
    chain.setMined(RELAYER, 40);
    chain.onSend = () => new Promise((r) => setTimeout(() => r(undefined), Math.random() * 20));
    const stub = await fresh();
    const results = await Promise.all(Array.from({ length: 8 }, () => stub.send(request())));
    expect(results.map((r) => r.relayerNonce).sort((a, b) => a - b)).toEqual([40, 41, 42, 43, 44, 45, 46, 47]);
    expect(chain.broadcasts.map((b) => b.tx.nonce)).toEqual([40, 41, 42, 43, 44, 45, 46, 47]);
  });

  it('concurrent identical requests make one transaction; after it is mined the digest still answers (replay, lookup mined)', { retry: 0 }, async () => {
    const stub = await fresh();
    const req = request();
    const results = await Promise.all(Array.from({ length: 10 }, () => stub.send(req)));
    expect(new Set(results.map((r) => r.transactionHash)).size).toBe(1);
    expect(results.filter((r) => !r.replay)).toHaveLength(1);
    expect(chain.broadcasts).toHaveLength(1);
    chain.mine(RELAYER);
    await runDurableObjectAlarm(stub);
    expect((await stored(stub)).recs).toEqual([]);
    expect(await stub.send({ ...req, gas: 250_000n })).toMatchObject({ transactionHash: results[0]!.transactionHash, raw: null, replay: true, broadcast: 'accepted' });
    expect(chain.broadcasts).toHaveLength(1);
  });

  it('the alarm waits for a send in flight (no interleave across its RPC awaits)', { retry: 0 }, async () => {
    const stub = await fresh();
    await stub.send(request());
    let gate = true;
    let entered = false;
    chain.onSend = async () => {
      entered = true;
      while (gate) await new Promise((r) => setTimeout(r, 5));
      return undefined;
    };
    const p = stub.send(request());
    await until(() => entered);
    const before = chain.calls.length;
    const alarm = runDurableObjectAlarm(stub);
    await new Promise((r) => setTimeout(r, 100));
    expect(chain.calls.length - before).toBe(0);
    gate = false;
    await p;
    await alarm;
  });
});

describe('crashes at each step never reuse a nonce or lose a transaction', () => {
  it('a failed write before persisting sends nothing; the next send uses that nonce', async () => {
    chain.setMined(RELAYER, 3);
    let stub = await fresh();
    await stub.send(request());
    await runInDurableObject(stub, (_i, state) => {
      vi.spyOn(state.storage, 'transactionSync').mockImplementationOnce(() => {
        throw new Error('storage write failed');
      });
    });
    const req = request();
    expect(await codeOf(stub.send(req))).toMatch(/^uncoded/u);
    expect(chain.broadcasts).toHaveLength(1);
    stub = await crash(stub);
    expect(await stub.send(req)).toMatchObject({ relayerNonce: 4, replay: false });
  });

  it('a crash during the fresh object’s one count read leaves nothing stored', async () => {
    let stub = await fresh();
    let release: (() => void) | undefined;
    chain.onRead = (method) => (method === 'eth_getTransactionCount' && !release ? new Promise<void>((r) => (release = r)) : undefined);
    const pending = stub.send(request()).then(
      () => 'sent',
      () => 'failed',
    );
    await until(() => release !== undefined);
    stub = await crash(stub);
    expect(await pending).toBe('failed');
    chain.onRead = undefined;
    expect((await stored(stub)).meta).toBeUndefined();
    expect((await stub.send(request())).relayerNonce).toBe(0);
  });

  it('a crash after persisting, before the broadcast reached a node: the alarm broadcasts the same raw; a resend is a replay', async () => {
    chain.setMined(RELAYER, 10);
    let stub = await fresh();
    chain.onSend = () => 'hang';
    const req = request();
    const first = stub.send(req).catch(() => 'failed');
    await until(() => chain.broadcasts.length === 1);
    stub = await crash(stub);
    expect(await first).toBe('failed');
    chain.onSend = undefined;
    const rec = (await stored(stub)).recs[0]!;
    expect(rec.nonce).toBe(10);
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(chain.pooled(RELAYER, 10)?.hash).toBe(rec.versions[0]!.hash);
    expect(await stub.send(req)).toMatchObject({ transactionHash: rec.versions[0]!.hash, relayerNonce: 10, replay: true });
    expect((await stub.send(request())).relayerNonce).toBe(11);
  });

  it('a crash after the broadcast was accepted: nothing is sent twice, the next nonce follows', async () => {
    let stub = await fresh();
    chain.onSend = () => 'accept_then_hang';
    const req = request();
    const first = stub.send(req).catch(() => 'failed');
    await until(() => chain.broadcasts.length === 1);
    stub = await crash(stub);
    await first;
    chain.onSend = undefined;
    const hash = chain.pooled(RELAYER, 0)!.hash;
    expect(await stub.send(req)).toMatchObject({ transactionHash: hash, relayerNonce: 0, replay: true });
    expect((await stub.send(request())).relayerNonce).toBe(1);
    await runDurableObjectAlarm(stub);
    expect(new Set(chain.broadcasts.filter((b) => b.tx.nonce === 0).map((b) => b.tx.hash)).size).toBe(1);
    expect((await stored(stub)).recs[0]!.accepted).toBe(true);
  });

  it('a crash after signing a fee bump, before its broadcast: the next run broadcasts the stored bump', async () => {
    let stub = await fresh();
    await stub.send(request());
    advance(EVM_RELAYER_BUMP_AFTER_MS);
    chain.onSend = () => 'hang';
    const alarm = runDurableObjectAlarm(stub).catch(() => 'failed');
    await until(() => chain.broadcasts.length === 2);
    stub = await crash(stub);
    await alarm;
    chain.onSend = undefined;
    const rec = (await stored(stub)).recs[0]!;
    expect(rec.versions).toHaveLength(2);
    await runDurableObjectAlarm(stub);
    expect(chain.pooled(RELAYER, 0)?.hash).toBe(rec.versions[1]!.hash);
  });
});

describe('record transitions', () => {
  it('unmined → seen (receipt above confirmed depth) → mined at `safe`; off the OP Stack a receipt’s L1 and operator fees are no cost; lookup and status follow', async () => {
    const stub = await fresh();
    const req = request();
    const sent = await stub.send(req);
    chain.receiptExtras = { l1Fee: '0x3e8', operatorFeeScalar: '0x0', operatorFeeConstant: '0x7' };
    chain.mine(RELAYER, Number.POSITIVE_INFINITY, { after: 0 });
    await runDurableObjectAlarm(stub);
    expect((await stored(stub)).recs[0]!.seen).toEqual({ hash: sent.transactionHash, block: chain.receiptBlock(sent.transactionHash) });
    expect(await stub.status()).toMatchObject({ unmined: 0, awaitingConfirmation: 1 });
    expect(await stub.lookup(digestOf(req))).toMatchObject({ state: 'pending', transactionHash: sent.transactionHash, minedHash: null });
    // No read is needed while the seen block is above `safe`.
    const reads = chain.calls.filter((c) => c.method === 'eth_getTransactionReceipt').length;
    await runDurableObjectAlarm(stub);
    expect(chain.calls.filter((c) => c.method === 'eth_getTransactionReceipt').length).toBe(reads);
    chain.addBlocks(chain.safeDepth);
    await runDurableObjectAlarm(stub);
    // The receipt's 1 gwei a gas is above the version's max fee (0.1 gwei): the cost uses the max fee. Chain 31337
    // is not OP Stack, so the receipt's l1Fee and operator fee fields add nothing (receiptCostWei).
    expect(await stub.lookup(digestOf(req))).toEqual({ digest: digestOf(req), relayerNonce: 0, transactionHash: sent.transactionHash, hashes: [sent.transactionHash], state: 'mined', minedHash: sent.transactionHash, outcome: 'execute', costWei: 21_000n * req.maxFeePerGas, reservedWei: req.reservedWei, versionFees: [{ hash: sent.transactionHash, maxFeePerGas: req.maxFeePerGas }] });
    expect(await stub.status()).toMatchObject({ unmined: 0, awaitingConfirmation: 0, oldestUnminedMs: null, nextNonce: 1, halted: null });
  });

  it('on an OP Stack chain (fixture: 84532 with a test pin) the cost includes the receipt’s L1 fee and operator fee', async () => {
    const OP = 84532;
    relayerPins.table = { ...SPONSOR_DELEGATES, [OP]: { address: DELEGATE, placeholder: false } };
    try {
      chain = new EvmMock({ chainId: OP }).install();
      const opVar = evmSponsorVar({ relayerAddress: RELAYER, chains: { [OP]: chainSettings({ opStack: true }) as never }, apps: {} });
      const ns = env.EVM_RELAYER!;
      const stub = ns.get(ns.idFromName(`${evmRelayerName(OP)}-test-${uid()}`)) as Stub;
      await configure(stub, overlay({ EVM_SPONSOR: opVar }));
      const req = request({ chainId: OP, execute: { chainId: OP, account: USER } });
      const sent = await stub.send(req);
      chain.receiptExtras = { l1Fee: '0x3e8', operatorFeeScalar: '0x0', operatorFeeConstant: '0x7' };
      chain.mine(RELAYER, Number.POSITIVE_INFINITY, { after: 0 });
      await runDurableObjectAlarm(stub);
      chain.addBlocks(chain.safeDepth);
      await runDurableObjectAlarm(stub);
      expect(await stub.lookup(digestOf(req))).toMatchObject({ state: 'mined', minedHash: sent.transactionHash, outcome: 'execute', costWei: 21_000n * req.maxFeePerGas + 1000n + 7n });
    } finally {
      relayerPins.table = SPONSOR_DELEGATES;
    }
  });

  it('without a `safe` tag, confirmed depth is head − 12', async () => {
    chain.supportsSafe = false;
    const stub = await fresh();
    await stub.send(request());
    chain.mine(RELAYER, Number.POSITIVE_INFINITY, { after: 11 });
    await runDurableObjectAlarm(stub);
    expect((await stored(stub)).recs).toHaveLength(1);
    chain.addBlocks(1);
    await runDurableObjectAlarm(stub);
    expect((await stored(stub)).recs).toHaveLength(0);
  });

  it('a reorg before confirmed depth: seen → unmined, the same raw broadcast again, then mined', async () => {
    const stub = await fresh();
    const req = request();
    const sent = await stub.send(req);
    chain.mine(RELAYER, Number.POSITIVE_INFINITY, { after: 0 });
    await runDurableObjectAlarm(stub);
    expect((await stored(stub)).recs[0]!.seen).not.toBeNull();
    chain.unmine(RELAYER, 1, { drop: true });
    expect(chain.pooled(RELAYER, 0)).toBeUndefined();
    await runDurableObjectAlarm(stub);
    expect((await stored(stub)).recs[0]!.seen).toBeNull();
    expect(chain.pooled(RELAYER, 0)?.hash).toBe(sent.transactionHash);
    chain.mine(RELAYER);
    await runDurableObjectAlarm(stub);
    expect(await stub.lookup(digestOf(req))).toMatchObject({ state: 'mined', minedHash: sent.transactionHash });
    expect(await halted(stub)).toBeNull();
  });

  it('a dropped transaction is broadcast again, the same raw, to the fallback when the read endpoint refuses broadcasts', async () => {
    const stub = await fresh();
    const sent = await stub.send(request());
    chain.drop(RELAYER, 0);
    chain.onSend = (_tx, endpoint) => (endpoint === 0 ? 'network' : undefined);
    await runDurableObjectAlarm(stub);
    expect(chain.broadcasts.slice(-2).map((b) => [b.endpoint, b.tx.hash])).toEqual([
      [0, sent.transactionHash],
      [1, sent.transactionHash],
    ]);
    expect(chain.pooled(RELAYER, 0)?.hash).toBe(sent.transactionHash);
  });

  it(`fee bump: after 60 s the same nonce with both fees × 1.125, every version kept; at most ${EVM_RELAYER_MAX_VERSIONS - 1} for the batch`, async () => {
    const stub = await fresh();
    // The longest deadline (deadlineMaxS 300 + 60 s slack) leaves room for exactly the 6 bumps before the cancel.
    const req = request({ execute: { deadline: nowS() + 360n } });
    await stub.send(req);
    await runDurableObjectAlarm(stub);
    expect((await stored(stub)).recs[0]!.versions).toHaveLength(1);
    for (let i = 0; i < 6; i++) {
      advance(EVM_RELAYER_BUMP_AFTER_MS);
      await runDurableObjectAlarm(stub);
    }
    let rec = (await stored(stub)).recs[0]!;
    expect(rec.versions.map((v) => v.kind)).toEqual(Array(EVM_RELAYER_MAX_VERSIONS - 1).fill('execute'));
    for (let i = 0; i < 2; i++) {
      advance(EVM_RELAYER_BUMP_AFTER_MS);
      await runDurableObjectAlarm(stub);
    }
    rec = (await stored(stub)).recs[0]!;
    expect(rec.versions.map((v) => v.kind)).toEqual([...Array(EVM_RELAYER_MAX_VERSIONS - 1).fill('execute'), 'cancel']);
    expect(BigInt(rec.versions[1]!.maxFeePerGas)).toBe((req.maxFeePerGas * 9n + 7n) / 8n);
    expect(chain.pooled(RELAYER, 0)?.hash).toBe(rec.versions.at(-1)!.hash);
    expect((await stub.lookup(digestOf(req)))!.hashes).toEqual(rec.versions.map((v) => v.hash));
  });

  it('the ORIGINAL mines instead of its replacement: minedHash is the original, outcome execute', async () => {
    const stub = await fresh();
    const req = request();
    const sent = await stub.send(req);
    advance(EVM_RELAYER_BUMP_AFTER_MS);
    await runDurableObjectAlarm(stub);
    const rec = (await stored(stub)).recs[0]!;
    expect(rec.versions).toHaveLength(2);
    chain.admit(decodeRawTx(sent.raw!));
    chain.mine(RELAYER);
    await runDurableObjectAlarm(stub);
    expect(await stub.lookup(digestOf(req))).toMatchObject({ state: 'mined', transactionHash: sent.transactionHash, minedHash: sent.transactionHash, outcome: 'execute', hashes: rec.versions.map((v) => v.hash) });
    expect(await stub.send(req)).toMatchObject({ transactionHash: sent.transactionHash, raw: null, replay: true });
  });

  it('past the deadline: a 0-value self-transfer at the same nonce (cancelling); when it mines, outcome cancel', async () => {
    const stub = await fresh();
    const req = request({ execute: { deadline: nowS() + 60n } });
    await stub.send(req);
    advance(61_000);
    await runDurableObjectAlarm(stub);
    const rec = (await stored(stub)).recs[0]!;
    expect(rec.versions.map((v) => v.kind)).toEqual(['execute', 'cancel']);
    expect(chain.pooled(RELAYER, 0)).toMatchObject({ to: RELAYER.toLowerCase(), value: 0n, data: '0x', gas: 21_000n });
    expect(await stub.lookup(digestOf(req))).toMatchObject({ state: 'cancelling', transactionHash: rec.versions[1]!.hash });
    chain.mine(RELAYER);
    await runDurableObjectAlarm(stub);
    expect(await stub.lookup(digestOf(req))).toMatchObject({ state: 'mined', minedHash: rec.versions[1]!.hash, outcome: 'cancel' });
  });

  it('the batch mines after its cancel was signed: outcome execute', async () => {
    const stub = await fresh();
    const req = request({ execute: { deadline: nowS() + 60n } });
    const sent = await stub.send(req);
    advance(61_000);
    await runDurableObjectAlarm(stub);
    chain.admit(decodeRawTx(sent.raw!));
    chain.mine(RELAYER);
    await runDurableObjectAlarm(stub);
    expect(await stub.lookup(digestOf(req))).toMatchObject({ state: 'mined', minedHash: sent.transactionHash, outcome: 'execute' });
  });

  it('the alarm backs off (15 s doubling to 5 minutes) while nothing changes; after the last record, hourly chain checks; batches forgotten after 7 days', async () => {
    const stub = await fresh();
    const req = request();
    await stub.send(req);
    const gaps: number[] = [];
    for (let i = 0; i < 6; i++) {
      await runDurableObjectAlarm(stub);
      gaps.push((await stored(stub)).alarm! - now);
    }
    expect(gaps).toEqual([30_000, 60_000, 120_000, 240_000, EVM_RELAYER_ALARM_MAX_MS, EVM_RELAYER_ALARM_MAX_MS]);
    chain.mine(RELAYER);
    await runDurableObjectAlarm(stub);
    // With no records: hourly chain checks (sooner than the 7-day forget time).
    expect((await stored(stub)).alarm).toBe(now + EVM_RELAYER_IDLE_CHECK_MS);
    advance(EVM_RELAYER_REMEMBER_MS - 1000);
    expect(await stub.lookup(digestOf(req))).not.toBeNull();
    advance(2000);
    await runDurableObjectAlarm(stub);
    expect(await stub.lookup(digestOf(req))).toBeNull();
    expect(await stored(stub)).toMatchObject({ digs: [], alarm: now + EVM_RELAYER_IDLE_CHECK_MS });
  });
});

describe('halt: nonce_consumed_elsewhere', () => {
  it('reached, safe while halted (later records still bumped; new sends refused; replays answer), staffClose(consumed_elsewhere), staffResume', async () => {
    const stub = await fresh();
    const a = request();
    await stub.send(a);
    await stub.send(request());
    chain.admit(foreign(0));
    chain.mine(RELAYER, 1);
    await runDurableObjectAlarm(stub);
    expect(await halted(stub)).toEqual({ reason: 'nonce_consumed_elsewhere', since: now, nonce: 0, leakSeen: true });
    expect(await codeOf(stub.send(request()))).toBe('relayer_halted');
    expect(await stub.send(a)).toMatchObject({ relayerNonce: 0, replay: true });
    advance(EVM_RELAYER_BUMP_AFTER_MS);
    await runDurableObjectAlarm(stub);
    expect((await stored(stub)).recs.find((r) => r.nonce === 1)!.versions).toHaveLength(2);
    expect(await evmRelayerStaffResume(stub, WHO, 'try')).toMatchObject({ done: false, refused: 'key_confirmation_required' });
    expect(await evmRelayerStaffResume(stub, WHO, 'try', undefined, true)).toMatchObject({ done: false, refused: 'nonce_consumed_elsewhere' });
    const before = (await stored(stub)).meta!.dayWei;
    expect(await evmRelayerStaffClose(stub, WHO, 0, 'consumed_elsewhere', 'a foreign transaction took nonce 0')).toMatchObject({ done: true, refused: null });
    expect(await stub.lookup(digestOf(a))).toMatchObject({ state: 'closed', outcome: 'consumed_elsewhere', minedHash: null, costWei: null });
    expect((await stored(stub)).meta!.dayWei).toBe(before);
    const resumed = await evmRelayerStaffResume(stub, WHO, 'cause gone', undefined, true);
    expect(resumed).toMatchObject({ done: true, status: { halted: null } });
    expect(resumed.status.staffLog.map((e) => [e.action, e.done, e.refused, e.who])).toEqual([
      ['resume', true, null, WHO],
      ['close', true, null, WHO],
      ['resume', false, 'nonce_consumed_elsewhere', WHO],
      ['resume', false, 'key_confirmation_required', WHO],
    ]);
    expect((await stub.send(request())).relayerNonce).toBe(2);
  });

  it('staffClose(consumed_elsewhere) refuses: no record, nonce not consumed at confirmed depth, a receipt of its own, an incomplete check', async () => {
    const stub = await fresh();
    await stub.send(request());
    expect(await evmRelayerStaffClose(stub, WHO, 5, 'consumed_elsewhere', 'n')).toMatchObject({ refused: 'no_record' });
    expect(await evmRelayerStaffClose(stub, WHO, 0, 'consumed_elsewhere', 'n')).toMatchObject({ refused: 'nonce_not_consumed_at_confirmed_depth' });
    chain.mine(RELAYER);
    chain.receiptFailures = 1;
    expect(await evmRelayerStaffClose(stub, WHO, 0, 'consumed_elsewhere', 'n')).toMatchObject({ refused: 'incomplete_check' });
    expect(await evmRelayerStaffClose(stub, WHO, 0, 'consumed_elsewhere', 'n')).toMatchObject({ refused: 'receipt_found' });
  });
});

describe('halt: nonce_gap', () => {
  it('a nonce nobody holds, seen on two runs in a row; safe while halted; staffFill fills it; staffResume', async () => {
    chain.admit(foreign(0));
    const stub = await fresh();
    const req = request();
    expect((await stub.send(req)).relayerNonce).toBe(1);
    chain.drop(RELAYER, 0);
    await runDurableObjectAlarm(stub);
    expect(await halted(stub)).toBeNull();
    expect((await stored(stub)).meta!.gapSeen).toBe(0);
    await runDurableObjectAlarm(stub);
    expect(await halted(stub)).toMatchObject({ reason: 'nonce_gap', nonce: 0 });
    advance(EVM_RELAYER_BUMP_AFTER_MS);
    await runDurableObjectAlarm(stub);
    expect((await stored(stub)).recs[0]!.versions).toHaveLength(2);
    expect(await evmRelayerStaffResume(stub, WHO, 'n', undefined, true)).toMatchObject({ refused: 'nonce_gap' });
    expect(await evmRelayerStaffFill(stub, WHO, 1, 'n')).toMatchObject({ refused: 'record_exists' });
    expect(await evmRelayerStaffFill(stub, WHO, 2, 'n')).toMatchObject({ refused: 'not_below_next_nonce' });
    expect(await evmRelayerStaffFill(stub, WHO, 0, 'fill the gap')).toMatchObject({ done: true });
    expect(chain.pooled(RELAYER, 0)).toMatchObject({ to: RELAYER.toLowerCase(), value: 0n, gas: 21_000n });
    expect(await evmRelayerStaffResume(stub, WHO, 'filled', undefined, true)).toMatchObject({ done: true });
    chain.mine(RELAYER);
    await runDurableObjectAlarm(stub);
    expect((await stored(stub)).recs).toEqual([]);
    expect(await stub.lookup(digestOf(req))).toMatchObject({ state: 'mined', outcome: 'execute' });
  });

  it('one run that sees it and one that doesn’t: no halt', async () => {
    chain.admit(foreign(0));
    const stub = await fresh();
    await stub.send(request());
    const tx = chain.pooled(RELAYER, 0)!;
    chain.drop(RELAYER, 0);
    await runDurableObjectAlarm(stub);
    chain.admit(tx);
    await runDurableObjectAlarm(stub);
    chain.drop(RELAYER, 0);
    await runDurableObjectAlarm(stub);
    expect(await halted(stub)).toBeNull();
  });

  it('staffFill refuses: a key that can’t sign, a nonce that is not the chain’s next one', async () => {
    chain.admit(foreign(0));
    chain.admit(foreign(1));
    const stub = await fresh();
    await stub.send(request());
    chain.drop(RELAYER, 0);
    chain.drop(RELAYER, 1);
    expect(await evmRelayerStaffFill(stub, WHO, 1, 'n')).toMatchObject({ refused: 'not_the_chains_next_nonce' });
    await configure(stub, overlay({ EVM_RELAY_KEYS: undefined }));
    expect(await evmRelayerStaffFill(stub, WHO, 0, 'n')).toMatchObject({ refused: 'key_mismatch' });
  });
});

describe('halt: foreign_transactions', () => {
  it('the key used elsewhere (counts above nextNonce); safe while halted; staffAdoptNonce after the records are final; staffResume', async () => {
    const stub = await fresh();
    await stub.send(request());
    await stub.send(request());
    chain.admit(foreign(2));
    await runDurableObjectAlarm(stub);
    expect(await halted(stub)).toMatchObject({ reason: 'foreign_transactions', nonce: 2 });
    expect(await codeOf(stub.send(request()))).toBe('relayer_halted');
    expect(await evmRelayerStaffAdoptNonce(stub, WHO, 3, 'n')).toMatchObject({ refused: 'unmined_records' });
    chain.mine(RELAYER, Number.POSITIVE_INFINITY, { after: 0 });
    await runDurableObjectAlarm(stub);
    expect(await evmRelayerStaffAdoptNonce(stub, WHO, 1, 'n')).toMatchObject({ refused: 'below_next_nonce' });
    chain.addBlocks(5);
    await runDurableObjectAlarm(stub);
    expect((await stored(stub)).recs).toEqual([]);
    expect(await evmRelayerStaffResume(stub, WHO, 'n', undefined, true)).toMatchObject({ refused: 'foreign_transactions' });
    expect(await evmRelayerStaffAdoptNonce(stub, WHO, 2, 'n')).toMatchObject({ refused: 'chain_count_differs' });
    chain.admit(foreign(3));
    expect(await evmRelayerStaffAdoptNonce(stub, WHO, 3, 'n')).toMatchObject({ refused: 'chain_count_differs' });
    chain.mine(RELAYER);
    expect(await evmRelayerStaffAdoptNonce(stub, WHO, 4, 'the chain’s count')).toMatchObject({ done: true, status: { nextNonce: 4 } });
    expect(await evmRelayerStaffResume(stub, WHO, 'n', undefined, true)).toMatchObject({ done: true });
    expect((await stub.send(request())).relayerNonce).toBe(4);
  });
});

describe('halt: relayer_cannot_send', () => {
  it('at send: answered (not coded: the record may still land), halted; rebroadcasts go on; once accepted, staffResume', async () => {
    const stub = await fresh();
    chain.onSend = () => ({ error: 'insufficient funds for gas * price + value' });
    const sent = await stub.send(request());
    expect(sent.replay).toBe(false);
    expect(await halted(stub)).toMatchObject({ reason: 'relayer_cannot_send', nonce: 0, code: 'insufficient_funds' });
    expect(await codeOf(stub.send(request()))).toBe('relayer_halted');
    await runDurableObjectAlarm(stub);
    // Still halted, the record taken by no endpoint: the next run 15 s on (D882; several runs: the D882 tests below).
    expect((await stored(stub)).alarm).toBe(now + EVM_RELAYER_ALARM_MS);
    expect(await evmRelayerStaffResume(stub, WHO, 'n')).toMatchObject({ refused: 'relayer_cannot_send' });
    expect(sent.broadcast).toBe('rejected');
    chain.onSend = undefined;
    await runDurableObjectAlarm(stub);
    const rec = (await stored(stub)).recs[0]!;
    expect(rec.versions.map((v) => v.kind)).toEqual(['execute', 'cancel']);
    expect(chain.pooled(RELAYER, 0)?.hash).toBe(rec.versions[1]!.hash);
    expect(await evmRelayerStaffResume(stub, WHO, 'funded')).toMatchObject({ done: true });
  });

  it('later: the batch refused (a first broadcast with no answer) is cancelled; only our cancel refused too halts', async () => {
    const stub = await fresh();
    chain.onSend = () => 'network';
    await stub.send(request());
    expect(await halted(stub)).toBeNull();
    chain.onSend = () => ({ error: 'insufficient funds for gas * price + value' });
    await runDurableObjectAlarm(stub);
    expect(await halted(stub)).toMatchObject({ reason: 'relayer_cannot_send', nonce: 0, code: 'insufficient_funds' });
    expect((await stored(stub)).alarm).toBe(now + EVM_RELAYER_ALARM_MS);
    await runDurableObjectAlarm(stub);
    expect((await stored(stub)).recs[0]!.versions.map((v) => v.kind)).toEqual(['execute', 'cancel']);
    expect((await stored(stub)).alarm).toBe(now + EVM_RELAYER_ALARM_MS);
  });

  it('later, `nonce too low` for a record never accepted halts nothing by itself: receipts at confirmed depth decide', async () => {
    const stub = await fresh();
    chain.onSend = () => 'network';
    await stub.send(request());
    chain.onSend = () => ({ error: 'nonce too low' });
    await runDurableObjectAlarm(stub);
    expect(await halted(stub)).toBeNull();
    expect((await stored(stub)).recs[0]).toMatchObject({ accepted: false, batchRejected: null, cannotSend: null });
  });

  it('a cancel that never goes out: staffCancel bumps it (the nonce is never freed); once one is taken and mined, staffResume', async () => {
    const stub = await fresh();
    chain.onSend = () => ({ error: 'insufficient funds' });
    const req = request();
    await stub.send(req);
    expect(await halted(stub)).toMatchObject({ reason: 'relayer_cannot_send' });
    chain.onSend = undefined;
    expect(await evmRelayerStaffCancel(stub, WHO, 0, 'funded, send the cancel again')).toMatchObject({ done: true });
    expect((await stored(stub)).recs[0]!.versions.map((v) => v.kind)).toEqual(['execute', 'cancel', 'cancel']);
    expect((await stored(stub)).meta!.nextNonce).toBe(1);
    chain.mine(RELAYER);
    await runDurableObjectAlarm(stub);
    expect(await stub.lookup(digestOf(req))).toMatchObject({ state: 'mined', outcome: 'cancel' });
    expect(await evmRelayerStaffResume(stub, WHO, 'n')).toMatchObject({ done: true });
    expect((await stub.send(request())).relayerNonce).toBe(1);
  });
});

describe('halt: stuck_past_deadline', () => {
  it('unmined 30 minutes past the deadline (its cancel signed and sent all along); once the cancel mines, staffResume', async () => {
    const stub = await fresh();
    chain.onSend = () => 'network';
    const req = request({ execute: { deadline: nowS() + 60n } });
    await stub.send(req);
    advance(61_000);
    await runDurableObjectAlarm(stub);
    advance(EVM_RELAYER_STUCK_AFTER_DEADLINE_MS);
    await runDurableObjectAlarm(stub);
    expect(await halted(stub)).toMatchObject({ reason: 'stuck_past_deadline', nonce: 0 });
    expect(await evmRelayerStaffResume(stub, WHO, 'n')).toMatchObject({ refused: 'stuck_past_deadline' });
    chain.onSend = undefined;
    await runDurableObjectAlarm(stub);
    chain.mine(RELAYER);
    await runDurableObjectAlarm(stub);
    expect(await stub.lookup(digestOf(req))).toMatchObject({ state: 'mined', outcome: 'cancel' });
    expect(await evmRelayerStaffResume(stub, WHO, 'n')).toMatchObject({ done: true });
  });
});

describe('halt: key_mismatch', () => {
  it('a new key with records in flight: halted, nothing signed (no bump), rebroadcasts and receipts go on; the old key back, staffResume', async () => {
    const stub = await fresh();
    const a = request();
    await stub.send(a);
    await stub.send(request());
    const other = overlay({ EVM_RELAY_KEYS: JSON.stringify([keyHex(OTHER_KEY)]), EVM_SPONSOR: sponsorVar({}, OTHER) });
    await configure(stub, other);
    await runDurableObjectAlarm(stub);
    expect(await halted(stub)).toMatchObject({ reason: 'key_mismatch' });
    expect(await codeOf(stub.send(request({ execute: { relayer: OTHER } })))).toBe('relayer_halted');
    advance(EVM_RELAYER_BUMP_AFTER_MS);
    chain.drop(RELAYER, 1);
    await runDurableObjectAlarm(stub);
    expect((await stored(stub)).recs.map((r) => r.versions.length)).toEqual([1, 1]);
    expect(chain.pooled(RELAYER, 1)).toBeDefined();
    chain.mine(RELAYER, 1);
    await runDurableObjectAlarm(stub);
    expect(await stub.lookup(digestOf(a))).toMatchObject({ state: 'mined' });
    expect(await evmRelayerStaffResume(stub, WHO, 'n')).toMatchObject({ refused: 'key_mismatch' });
    await configure(stub);
    expect(await evmRelayerStaffResume(stub, WHO, 'the old key is back')).toMatchObject({ done: true });
  });

  it('a key whose address is not relayerAddress, with records: halted; a missing key halts nothing but signs nothing', async () => {
    const stub = await fresh();
    await stub.send(request());
    await configure(stub, overlay({ EVM_RELAY_KEYS: undefined }));
    advance(EVM_RELAYER_BUMP_AFTER_MS);
    await runDurableObjectAlarm(stub);
    expect(await halted(stub)).toBeNull();
    expect((await stored(stub)).recs[0]!.versions).toHaveLength(1);
    await configure(stub, overlay({ EVM_RELAY_KEYS: JSON.stringify([keyHex(OTHER_KEY)]) }));
    await runDurableObjectAlarm(stub);
    expect(await halted(stub)).toMatchObject({ reason: 'key_mismatch' });
  });

  it('a new key with nothing in flight starts a new nonce life (its own pending count)', async () => {
    const stub = await fresh();
    await stub.send(request());
    chain.mine(RELAYER);
    await runDurableObjectAlarm(stub);
    chain.setMined(OTHER, 9);
    await configure(stub, overlay({ EVM_RELAY_KEYS: JSON.stringify([keyHex(OTHER_KEY)]), EVM_SPONSOR: sponsorVar({}, OTHER) }));
    expect((await stub.send(request({ execute: { relayer: OTHER } }))).relayerNonce).toBe(9);
    expect(await stub.status()).toMatchObject({ address: OTHER, nextNonce: 10, halted: null });
  });
});

describe('halt: storage_inconsistent', () => {
  it('a record whose batch entry is gone: sends refused and halted; staffResume refuses while it persists', async () => {
    const stub = await fresh();
    const a = request();
    await stub.send(a);
    await runInDurableObject(stub, (_i, state) => void state.storage.kv.delete(`dig:${digestOf(a)}`));
    expect(await codeOf(stub.send(request()))).toBe('relayer_halted');
    expect(await halted(stub)).toMatchObject({ reason: 'storage_inconsistent' });
    expect(await evmRelayerStaffResume(stub, WHO, 'n')).toMatchObject({ refused: 'storage_inconsistent' });
  });
});

describe('while halted, the alarm comes back on its own cadence: never at or before now (D882)', () => {
  /**
   * `runs` halted runs, each when its alarm is due (time moves to the stored alarm first, as the runtime fires it):
   * the next alarm's distance from that run's `now`, and the halt after each run.
   */
  async function haltedRuns(stub: Stub, runs = 5): Promise<{ gaps: number[]; reasons: (string | null)[] }> {
    const gaps: number[] = [];
    const reasons: (string | null)[] = [];
    for (let i = 0; i < runs; i++) {
      const at = (await stored(stub)).alarm;
      expect(at).not.toBeNull();
      if (at! > now) now = at!;
      await runDurableObjectAlarm(stub);
      const next = (await stored(stub)).alarm;
      expect(next).not.toBeNull();
      // Never at or before now: an alarm due already would run again at once, again and again.
      expect(next!).toBeGreaterThan(now);
      gaps.push(next! - now);
      reasons.push((await halted(stub))?.reason ?? null);
    }
    return { gaps, reasons };
  }

  const insufficientFunds = () => ({ error: 'insufficient funds for gas * price + value' });
  const everyRun = Array.from({ length: 5 }, () => EVM_RELAYER_ALARM_MS);

  it('relayer_cannot_send (insufficient_funds) at send: every halted run sets the next alarm at now + 15 s, no backoff', async () => {
    const stub = await fresh();
    chain.onSend = insufficientFunds;
    await stub.send(request());
    expect(await halted(stub)).toMatchObject({ reason: 'relayer_cannot_send', code: 'insufficient_funds' });
    // The send's own alarm: 15 s on.
    expect((await stored(stub)).alarm).toBe(now + EVM_RELAYER_ALARM_MS);
    // The record no endpoint took holds the cadence at 15 s (#schedule's `urgent`): no backoff while halted.
    expect(await haltedRuns(stub)).toEqual({ gaps: everyRun, reasons: Array(5).fill('relayer_cannot_send') });
  });

  it('relayer_cannot_send (insufficient_funds) found by a later run: the same, every 15 s', async () => {
    const stub = await fresh();
    chain.onSend = () => 'network';
    await stub.send(request());
    chain.onSend = insufficientFunds;
    await runDurableObjectAlarm(stub);
    expect(await halted(stub)).toMatchObject({ reason: 'relayer_cannot_send', code: 'insufficient_funds' });
    expect(await haltedRuns(stub)).toEqual({ gaps: everyRun, reasons: Array(5).fill('relayer_cannot_send') });
  });

  it('stuck_past_deadline (its cancel never taken): every 15 s', async () => {
    const stub = await fresh();
    chain.onSend = () => 'network';
    await stub.send(request({ execute: { deadline: nowS() + 60n } }));
    advance(61_000);
    await runDurableObjectAlarm(stub);
    advance(EVM_RELAYER_STUCK_AFTER_DEADLINE_MS);
    await runDurableObjectAlarm(stub);
    expect(await halted(stub)).toMatchObject({ reason: 'stuck_past_deadline' });
    expect(await haltedRuns(stub)).toEqual({ gaps: everyRun, reasons: Array(5).fill('stuck_past_deadline') });
  });

  /** Halts whose records a node took (accepted): the usual cadence, 15 s after a change (a bump) else doubling. */
  const accepted: [string, string, () => Promise<Stub>][] = [
    ['nonce_consumed_elsewhere (the key used elsewhere)', 'nonce_consumed_elsewhere', async () => {
      const stub = await fresh();
      await stub.send(request());
      await stub.send(request());
      chain.admit(foreign(0));
      chain.mine(RELAYER, 1);
      await runDurableObjectAlarm(stub);
      return stub;
    }],
    ['nonce_gap', 'nonce_gap', async () => {
      chain.admit(foreign(0));
      const stub = await fresh();
      await stub.send(request());
      chain.drop(RELAYER, 0);
      await runDurableObjectAlarm(stub);
      await runDurableObjectAlarm(stub);
      return stub;
    }],
    ['foreign_transactions', 'foreign_transactions', async () => {
      const stub = await fresh();
      await stub.send(request());
      await stub.send(request());
      chain.admit(foreign(2));
      await runDurableObjectAlarm(stub);
      return stub;
    }],
    ['key_mismatch (nothing can be signed, so nothing changes: up to 5 minutes)', 'key_mismatch', async () => {
      const stub = await fresh();
      await stub.send(request());
      await stub.send(request());
      await configure(stub, overlay({ EVM_RELAY_KEYS: JSON.stringify([keyHex(OTHER_KEY)]), EVM_SPONSOR: sponsorVar({}, OTHER) }));
      await runDurableObjectAlarm(stub);
      return stub;
    }],
  ];
  for (const [name, reason, setup] of accepted) {
    it(`${name}: each halted run's next alarm is 15 s to 5 minutes on, never at or before now`, async () => {
      const stub = await setup();
      expect(await halted(stub)).toMatchObject({ reason });
      const { gaps, reasons } = await haltedRuns(stub, 8);
      expect(reasons).toEqual(Array(8).fill(reason));
      for (const g of gaps) {
        expect(g).toBeGreaterThanOrEqual(EVM_RELAYER_ALARM_MS);
        expect(g).toBeLessThanOrEqual(EVM_RELAYER_ALARM_MAX_MS);
      }
    });
  }
});

describe('staff tools: input and records', () => {
  it('refuse a wrong guard, a missing or oversized who or note; nothing clears a halt but staffResume; resume refuses when not halted', async () => {
    const stub = await fresh();
    await stub.send(request());
    expect(await codeOf(stub.staffResume('nope', WHO, 'n'))).toBe('invalid_request');
    expect(await codeOf(stub.staffStatus('nope'))).toBe('invalid_request');
    expect(await codeOf(evmRelayerStaffResume(stub, '', 'n'))).toBe('invalid_request');
    expect(await codeOf(evmRelayerStaffResume(stub, WHO, 'x'.repeat(501)))).toBe('invalid_request');
    expect(await codeOf(evmRelayerStaffResume(stub, WHO, 'line\nbreak'))).toBe('invalid_request');
    expect(await codeOf(evmRelayerStaffFill(stub, WHO, -1, 'n'))).toBe('invalid_request');
    expect(await codeOf(stub.staffClose('hana-id/evm-relayer/staff/v1', WHO, 0, 'taken' as never, 'n'))).toBe('invalid_request');
    expect(await evmRelayerStaffResume(stub, WHO, 'n')).toMatchObject({ done: false, refused: 'not_halted' });
    const s = await evmRelayerStaffStatus(stub);
    expect(s).toMatchObject({ chainId: CHAIN, address: RELAYER, nextNonce: 1, halted: null, gapSeen: null });
    expect(s.records[0]).toMatchObject({ nonce: 0, accepted: true, batchRejected: null, cannotSend: null, seen: null });
    expect(JSON.stringify(s, (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v))).not.toMatch(/"raw"|"data"/u);
    expect(s.staffLog[0]).toMatchObject({ seq: 1, at: now, who: WHO, action: 'resume', note: 'n', done: false, refused: 'not_halted' });
  });
});

describe('RPC failures', () => {
  it('the read endpoint down: the alarm changes nothing and backs off; a send is refused before anything is stored', async () => {
    const stub = await fresh();
    await stub.send(request());
    chain.modes[0] = 'down';
    forgetVerifiedChains();
    advance(EVM_RELAYER_BUMP_AFTER_MS);
    await runDurableObjectAlarm(stub);
    expect((await stored(stub)).recs[0]!.versions).toHaveLength(1);
    expect(await halted(stub)).toBeNull();
    // A send needs the base fee from the read endpoint: refused, nothing stored, the fallback never read.
    expect(await codeOf(stub.send(request()))).toBe('rpc_unavailable');
    expect((await stored(stub)).recs).toHaveLength(1);
    expect(chain.calls.filter((c) => c.endpoint === 1)).toEqual([]);
  });

  it('read endpoint and fallback both fail the broadcast: the record is kept and answered, broadcast by the next run', async () => {
    const stub = await fresh();
    chain.onSend = () => 'network';
    const sent = await stub.send(request());
    expect(chain.pooled(RELAYER, 0)).toBeUndefined();
    chain.onSend = undefined;
    await runDurableObjectAlarm(stub);
    expect(chain.pooled(RELAYER, 0)?.hash).toBe(sent.transactionHash);
  });

  it('with the keyed secret set, every read goes to it alone; broadcasts go to it, then the others', async () => {
    chain = new EvmMock({ chainId: CHAIN, urls: [KEYED_RPC, PRIMARY_RPC, FALLBACK_RPC] }).install();
    const stub = await fresh(overlay({ EVM_SPONSOR_RPC_31337: KEYED_RPC }));
    await stub.send(request());
    chain.onSend = (_tx, endpoint) => (endpoint === 0 ? 'network' : undefined);
    await stub.send(request());
    await runDurableObjectAlarm(stub);
    expect(chain.calls.filter((c) => c.endpoint > 0 && c.method !== 'eth_sendRawTransaction' && c.method !== 'eth_chainId')).toEqual([]);
    // Urls here: 0 the keyed one, 1 `rpc`, 2 `rpcFallback`. Broadcast order: the read endpoint, the fallback, then `rpc`.
    expect(chain.broadcasts.filter((b) => b.tx.nonce === 1).map((b) => b.endpoint)).toEqual([0, 2, 0]);
    chain.onSend = (_tx, endpoint) => (endpoint !== 1 ? 'network' : undefined);
    await stub.send(request());
    expect(chain.broadcasts.filter((b) => b.tx.nonce === 2).map((b) => b.endpoint)).toEqual([0, 2, 1]);
  });

  it('an endpoint on another chain is never read from or sent to', async () => {
    chain.modes[1] = 'wrong_chain';
    const stub = await fresh();
    chain.onSend = (_tx, endpoint) => (endpoint === 0 ? 'network' : undefined);
    await stub.send(request());
    expect(chain.calls.filter((c) => c.endpoint === 1).map((c) => c.method)).toEqual(['eth_chainId']);
  });
});

describe('secrets stay out of logs and errors', () => {
  it('never logs the key, a raw transaction, calldata, a signature, an authorization or an RPC URL', async () => {
    const lines: string[] = [];
    for (const m of ['log', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void lines.push(a.map(String).join(' ')));
    chain = new EvmMock({ chainId: CHAIN, urls: [KEYED_RPC, PRIMARY_RPC, FALLBACK_RPC] }).install();
    const stub = await fresh(overlay({ EVM_SPONSOR_RPC_31337: KEYED_RPC }));
    const req = request({ authorization: authorization() }, USER_KEY);
    const sent = await stub.send(req);
    chain.onSend = () => ({ error: 'insufficient funds' });
    advance(EVM_RELAYER_BUMP_AFTER_MS);
    await runDurableObjectAlarm(stub);
    chain.modes[0] = 'down';
    forgetVerifiedChains();
    const err = await codeOf(stub.send(request()));
    await evmRelayerStaffResume(stub, WHO, 'n');
    const text = `${lines.join('\n')} ${err}`;
    const auth = req.authorization!;
    for (const secret of [keyHex(RELAYER_KEY).slice(2), sent.raw!.slice(2), req.signature.slice(2), encodeExecuteCalldata(req.execute, req.signature).slice(2), auth.r.slice(2), auth.s.slice(2), 'test.invalid', 'SECRET-PROVIDER-KEY']) {
      expect(text.toLowerCase()).not.toContain(secret.toLowerCase());
    }
    expect(lines.length).toBeGreaterThan(3);
    expect(evmRelayKeyAddress(JSON.stringify([keyHex(RELAYER_KEY)]))).toBe(RELAYER);
  });

  it('evmRelayerError reads only the object’s own codes', () => {
    expect(evmRelayerError(new Error('evm_relayer:relayer_halted'))).toEqual({ code: 'relayer_halted', reason: null });
    expect(evmRelayerError(new Error('evm_relayer:rejected:insufficient_funds'))).toEqual({ code: 'rejected', reason: 'insufficient_funds' });
    expect(evmRelayerError(new Error('evm_relayer:made_up'))).toBeNull();
    expect(evmRelayerError(new Error('Network connection lost.'))).toBeNull();
  });
});

// ---- The independent review of PR 75 (2026-11-18): each finding and probe as a test (probe-pr75 L1–L6). ----

const userKeyFor = (label: string) => {
  const key = testKey(label);
  return { key, addr: addressFor(key) };
};
/** A request from another user's account (their own key signs it). */
function reqFor(label: string, over: Parameters<typeof request>[0] = {}): EvmRelayerSendRequest {
  const u = userKeyFor(label);
  return request({ ...over, execute: { account: u.addr, ...(over.execute ?? {}) } }, u.key);
}
/** Rejects every transaction that is not the relayer's own self-transfer (the user-shaped batch), with `message`. */
const rejectBatches = (message: string) => (tx: { to: string }) => (tx.to === RELAYER.toLowerCase() ? undefined : { error: message });
/** Wraps the mock's fetch on the read endpoint: `edit` may return a replacement JSON-RPC result. */
function intercept(edit: (method: string, params: unknown[]) => unknown) {
  const f = globalThis.fetch as unknown as { getMockImplementation(): (i: RequestInfo | URL, init?: RequestInit) => Promise<Response> };
  const inner = f.getMockImplementation();
  vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
    const body = JSON.parse(String(init?.body)) as { id: number; method: string; params: unknown[] };
    const url = input instanceof Request ? input.url : String(input);
    if (url.startsWith(PRIMARY_RPC)) {
      const r = edit(body.method, body.params);
      if (r !== undefined) return Response.json({ jsonrpc: '2.0', id: body.id, result: r });
    }
    return inner(input, init);
  });
}

describe('review H1: no user can halt sponsorship', () => {
  it('(a) the object computes the intrinsic gas (calldata at the EIP-7623 floor, 25 000 per authorization) and refuses a gas below it plus minGas', async () => {
    const stub = await fresh();
    const big = `0x183ff085${'ff'.repeat(8000)}` as Hex;
    expect(await codeOf(stub.send(reqFor('attacker', { execute: { calls: [{ to: CHECK_IN, value: 0n, data: big }] } })))).toBe('invalid_request');
    // Plain calldata: 200 000 gas is enough for the execute's own calldata, but not with minGas 190 000 on top.
    expect(await codeOf(stub.send(reqFor('attacker', { execute: { minGas: 190_000n } })))).toBe('invalid_request');
    expect(chain.broadcasts).toEqual([]);
  });

  it('(b) probe L4: a definite rejection of the batch at send: its own cancel at the same nonce at once, broadcast "rejected", no halt; the next user is served', async () => {
    const stub = await fresh();
    chain.onSend = rejectBatches('intrinsic gas too low');
    const req = reqFor('attacker', { execute: { calls: [{ to: CHECK_IN, value: 0n, data: `0x183ff085${'ff'.repeat(400)}` as Hex }] } });
    const sent = await stub.send(req);
    expect(sent).toMatchObject({ relayerNonce: 0, replay: false, broadcast: 'rejected' });
    const rec = (await stored(stub)).recs[0]!;
    expect(rec.versions.map((v) => v.kind)).toEqual(['execute', 'cancel']);
    expect(chain.pooled(RELAYER, 0)).toMatchObject({ to: RELAYER.toLowerCase(), value: 0n });
    expect(await halted(stub)).toBeNull();
    chain.onSend = undefined;
    expect(await stub.send(reqFor('victim'))).toMatchObject({ relayerNonce: 1, broadcast: 'accepted' });
    expect(await stub.send(req)).toMatchObject({ replay: true, broadcast: 'rejected' });
    chain.mine(RELAYER);
    await runDurableObjectAlarm(stub);
    expect(await stub.lookup(sent.digest)).toMatchObject({ state: 'mined', outcome: 'cancel' });
  });

  it('(b) our own cancel refused (for a request-caused batch refusal) halts too: relayer_cannot_send with the cancel\'s code', async () => {
    const stub = await fresh();
    chain.onSend = (tx) => (tx.to === RELAYER.toLowerCase() ? { error: 'insufficient funds for gas * price + value' } : { error: 'intrinsic gas too low' });
    expect(await stub.send(request())).toMatchObject({ broadcast: 'rejected', rejection: { cause: 'request', code: 'gas_limit' } });
    expect(await halted(stub)).toMatchObject({ reason: 'relayer_cannot_send', nonce: 0, code: 'insufficient_funds' });
  });

  it('no request-shaped input causes a halt: a refusal caused by the batch itself (or an unclassified error) only cancels it, at send or later', async () => {
    const messages = ['intrinsic gas too low', 'transaction too large', 'oversized data', 'authority already reserved', 'something unknown'];
    for (const [i, message] of messages.entries()) {
      const stub = await fresh();
      chain.onSend = rejectBatches(message);
      const sent = await stub.send(reqFor(`shaper ${i}`, { authorization: i % 2 ? authorization({}, userKeyFor(`shaper ${i}`).key) : undefined }));
      if (i < 3) expect(sent).toMatchObject({ broadcast: 'rejected', rejection: { cause: 'request' } });
      chain.onSend = (tx) => (i % 2 && tx.to !== RELAYER.toLowerCase() ? 'network' : rejectBatches(message)(tx));
      advance(EVM_RELAYER_BUMP_AFTER_MS);
      await runDurableObjectAlarm(stub);
      expect([message, await halted(stub)]).toEqual([message, null]);
      chain.onSend = undefined;
    }
    // Later: a first broadcast with no answer, then a refusal caused by the batch: the next version is its cancel.
    const stub = await fresh();
    chain.onSend = () => 'network';
    await stub.send(request());
    chain.onSend = rejectBatches('intrinsic gas too low');
    await runDurableObjectAlarm(stub);
    await runDurableObjectAlarm(stub);
    expect((await stored(stub)).recs[0]!.versions.map((v) => v.kind)).toEqual(['execute', 'cancel']);
    expect(await halted(stub)).toBeNull();
  });

  it('a refusal only our side can cause (funds, our nonce, our signature) cancels the batch AND halts: relayer_cannot_send with its code', async () => {
    const ours: [string, string][] = [
      ['insufficient funds for gas * price + value', 'insufficient_funds'],
      ['nonce too low', 'nonce_too_low'],
      ['nonce too high', 'nonce_too_high'],
      ['invalid sender', 'invalid_transaction'],
    ];
    for (const [i, [message, code]] of ours.entries()) {
      chain = new EvmMock({ chainId: CHAIN }).install();
      const stub = await fresh();
      chain.onSend = rejectBatches(message);
      const sent = await stub.send(reqFor(`ours ${i}`));
      expect([code, sent.broadcast, sent.rejection]).toEqual([code, 'rejected', { cause: 'relayer', code }]);
      const leak = ['replacement_underpriced', 'sender_restricted', 'nonce_too_low', 'nonce_too_high'].includes(code);
      expect([code, await halted(stub)]).toEqual([code, { reason: 'relayer_cannot_send', since: now, nonce: 0, code, ...(leak ? { leakSeen: true } : {}) }]);
      expect((await stored(stub)).recs[0]!.versions.map((v) => v.kind)).toEqual(['execute', 'cancel']);
      chain.onSend = undefined;
    }
  });

  it('every classified refusal code has an explicit cause (adding a code forces a decision)', () => {
    const samples: Record<string, string> = {
      nonce_too_low: 'nonce too low',
      nonce_too_high: 'nonce too high',
      replacement_underpriced: 'replacement transaction underpriced',
      underpriced: 'transaction underpriced',
      insufficient_funds: 'insufficient funds for gas * price + value',
      fee_below_base_fee: 'max fee per gas less than block base fee',
      gas_limit: 'intrinsic gas too low',
      oversized: 'transaction too large',
      invalid_transaction: 'invalid sender',
      authority_reserved: 'authority already reserved',
      sender_restricted: 'in-flight transaction limit reached for delegated accounts',
    };
    expect([...EVM_REJECTIONS].sort()).toEqual(Object.keys(samples).sort());
    for (const code of EVM_REJECTIONS) expect(classifyRejection(samples[code]!)).toBe(code);
    // The cause of a refusal of a BATCH version (our own cancel or filler refused for any reason halts).
    expect(REJECTION_CAUSE).toEqual({ gas_limit: 'request', oversized: 'request', authority_reserved: 'request', underpriced: 'pricing', fee_below_base_fee: 'pricing', replacement_underpriced: 'pricing', nonce_too_low: 'relayer', nonce_too_high: 'relayer', insufficient_funds: 'relayer', invalid_transaction: 'relayer', sender_restricted: 'relayer' });
    expect(new Set(Object.values(REJECTION_CAUSE))).toEqual(new Set(['request', 'pricing', 'relayer']));
  });

  it('probe N1: the relayer short of funds for batches but not for cancels halts at the first send, the user is not blamed', async () => {
    const stub = await fresh();
    chain.onSend = (tx) => (tx.gas > 21_000n ? { error: 'insufficient funds for gas * price + value' } : undefined);
    expect(await stub.send(reqFor('first'))).toMatchObject({ broadcast: 'rejected', rejection: { cause: 'relayer', code: 'insufficient_funds' } });
    expect(await halted(stub)).toMatchObject({ reason: 'relayer_cannot_send', code: 'insufficient_funds' });
    expect(await codeOf(stub.send(reqFor('second')))).toBe('relayer_halted');
  });

  it('a batch the pool turns away over its fees (the handler priced it early, the base fee jumped): cancelled at once, cause pricing, no halt', async () => {
    for (const [message, code] of [
      ['transaction underpriced', 'underpriced'],
      ['max fee per gas less than block base fee', 'fee_below_base_fee'],
    ] as const) {
      chain = new EvmMock({ chainId: CHAIN }).install();
      const stub = await fresh();
      chain.onSend = rejectBatches(message);
      const sent = await stub.send(reqFor(`priced ${code}`));
      expect([code, sent.broadcast, sent.rejection]).toEqual([code, 'rejected', { cause: 'pricing', code }]);
      expect((await stored(stub)).recs[0]!.versions.map((v) => v.kind)).toEqual(['execute', 'cancel']);
      expect([code, await halted(stub)]).toEqual([code, null]);
      // Later too: a batch never accepted, then refused over its fees, gets its cancel; nothing halts.
      chain.onSend = () => 'network';
      await stub.send(reqFor(`later ${code}`));
      chain.onSend = rejectBatches(message);
      await runDurableObjectAlarm(stub);
      await runDurableObjectAlarm(stub);
      expect([code, await halted(stub)]).toEqual([code, null]);
      chain.onSend = undefined;
    }
  });

  it('our own cancel refused over its price retries with a fresh price on the next run: no halt', async () => {
    const stub = await fresh();
    let refuseCancels = true;
    chain.onSend = (tx) => (tx.to === RELAYER.toLowerCase() ? (refuseCancels ? { error: 'transaction underpriced' } : undefined) : { error: 'intrinsic gas too low' });
    await stub.send(request());
    expect(await halted(stub)).toBeNull();
    refuseCancels = false;
    await runDurableObjectAlarm(stub);
    const rec = (await stored(stub)).recs[0]!;
    expect(rec.versions.map((v) => v.kind)).toEqual(['execute', 'cancel', 'cancel']);
    expect(chain.pooled(RELAYER, 0)?.hash).toBe(rec.versions[2]!.hash);
    expect(await halted(stub)).toBeNull();
  });

  it('a base-fee jump of more than 12.5%: the cancel is priced from a FRESH base fee (2 × base + tip), not from the refused batch; if that too is overtaken, the next run reprices; no halt', async () => {
    const stub = await fresh();
    await stub.send(request());
    // The pool refuses anything below the current base fee; each refusal of ours is followed by a jump.
    // The base fee jumps as each new transaction reaches the read endpoint (to 0.25 gwei for the batch, 0.6 for its
    // first cancel, priced at 2 × 0.25 + tip).
    let jumps = [GWEI / 4n, (GWEI * 6n) / 10n];
    chain.onSend = (tx, endpoint) => {
      const next = endpoint === 0 ? jumps.shift() : undefined;
      if (next !== undefined) chain.baseFee = next;
      return tx.maxFeePerGas < chain.baseFee ? { error: 'max fee per gas less than block base fee' } : undefined;
    };
    chain.baseFee = GWEI / 8n;
    const sent = await stub.send(reqFor('jumped', { maxFeePerGas: GWEI / 10n }));
    expect(sent).toMatchObject({ broadcast: 'rejected', rejection: { cause: 'pricing', code: 'fee_below_base_fee' } });
    expect(await halted(stub)).toBeNull();
    expect((await stored(stub)).recs.find((r) => r.nonce === 1)!.versions.map((v) => v.kind)).toEqual(['execute', 'cancel']);
    expect(chain.pooled(RELAYER, 1)).toBeUndefined();
    jumps = [];
    await runDurableObjectAlarm(stub);
    const rec = (await stored(stub)).recs.find((r) => r.nonce === 1)!;
    expect(rec.versions.map((v) => v.kind)).toEqual(['execute', 'cancel', 'cancel']);
    const last = rec.versions.at(-1)!;
    expect(last.kind).toBe('cancel');
    // 2 × 0.6 gwei + tip, capped at the chain's 1 gwei: still above the base fee × 1.125.
    expect(BigInt(last.maxFeePerGas)).toBe(GWEI);
    expect(chain.pooled(RELAYER, 1)?.hash).toBe(last.hash);
    expect(await halted(stub)).toBeNull();
  });

  it('a stale base-fee cache (the base fee rose within 5 s): the send passes our floor, the pool turns it away over its price, its cancel is priced fresh; no halt', async () => {
    const stub = await fresh();
    chain.onSend = (tx) => (tx.maxFeePerGas < chain.baseFee ? { error: 'max fee per gas less than block base fee' } : undefined);
    await stub.send(request());
    chain.baseFee = GWEI / 5n;
    advance(EVM_RELAYER_BASE_FEE_TTL_MS - 1);
    const sent = await stub.send(request());
    expect(sent).toMatchObject({ broadcast: 'rejected', rejection: { cause: 'pricing', code: 'fee_below_base_fee' } });
    expect(chain.pooled(RELAYER, 1)).toMatchObject({ to: RELAYER.toLowerCase() });
    expect(await halted(stub)).toBeNull();
  });

  it('fee caps too low for any valid cancel (the base fee above the cap): halt, relayer_cannot_send with code fee_cap_too_low', async () => {
    const stub = await fresh();
    chain.onSend = (tx) => (tx.maxFeePerGas < chain.baseFee ? { error: 'max fee per gas less than block base fee' } : undefined);
    await stub.send(request());
    chain.baseFee = 2n * GWEI;
    await stub.send(request());
    expect(await halted(stub)).toMatchObject({ reason: 'relayer_cannot_send', nonce: 1, code: 'fee_cap_too_low' });
  });

  it('replacement_underpriced on a batch\'s FIRST version is no pricing problem: a foreign transaction from our key holds the nonce: halt', async () => {
    const stub = await fresh();
    await stub.send(request());
    // Someone else, with the relayer's key, has a transaction waiting at our next nonce (fees just under our cancel's).
    chain.admit(foreign(1, GWEI / 9n));
    const sent = await stub.send(request());
    expect(sent).toMatchObject({ broadcast: 'rejected', rejection: { cause: 'relayer', code: 'replacement_underpriced' } });
    expect(await halted(stub)).toMatchObject({ reason: 'relayer_cannot_send', nonce: 1, code: 'replacement_underpriced' });
  });

  it('a first version\'s replacement refusal the trusted endpoint does not confirm (its pending count == the nonce) is pricing: cancel priced fresh, no halt, noted for staff', async () => {
    const stub = await fresh();
    chain.onSend = rejectBatches('replacement transaction underpriced');
    const sent = await stub.send(request());
    expect(sent).toMatchObject({ broadcast: 'rejected', rejection: { cause: 'pricing', code: 'replacement_underpriced' } });
    expect(await halted(stub)).toBeNull();
    expect(chain.pooled(RELAYER, 0)).toMatchObject({ to: RELAYER.toLowerCase() });
    expect((await evmRelayerStaffStatus(stub)).unconfirmedRefusal).toEqual({ count: 1, lastAt: now, nonce: 0, code: 'replacement_underpriced' });
  });

  it('a first version\'s replacement refusal from the fallback alone (the read endpoint not reached) is pricing: no halt', async () => {
    const stub = await fresh();
    await stub.send(request());
    chain.admit(foreign(1, GWEI / 9n));
    forgetVerifiedChains();
    chain.modes[0] = 'down';
    const sent = await stub.send(request());
    expect(sent.rejection).toEqual({ cause: 'pricing', code: 'replacement_underpriced' });
    expect(await halted(stub)).toBeNull();
  });

  it('a refusal only we can cause, heard from the fallback alone (the read endpoint not reached), halts nothing: noted for staff', async () => {
    const stub = await fresh();
    await stub.send(request());
    forgetVerifiedChains();
    chain.modes[0] = 'down';
    chain.onSend = rejectBatches('insufficient funds for gas * price + value');
    const sent = await stub.send(request());
    expect(sent).toMatchObject({ broadcast: 'rejected', rejection: { cause: 'relayer', code: 'insufficient_funds' } });
    expect(await halted(stub)).toBeNull();
    expect((await evmRelayerStaffStatus(stub)).unconfirmedRefusal).toMatchObject({ count: 1, nonce: 1, code: 'insufficient_funds' });
  });

  it('a first version\'s replacement refusal whose confirming read fails is pricing: no halt', async () => {
    const stub = await fresh();
    await stub.send(request());
    chain.admit(foreign(1, GWEI / 9n));
    chain.onRead = (method) => (method === 'eth_getTransactionCount' ? Promise.reject(new TypeError('Network connection lost.')) : undefined);
    const sent = await stub.send(request());
    chain.onRead = undefined;
    expect(sent.rejection).toEqual({ cause: 'pricing', code: 'replacement_underpriced' });
    expect(await halted(stub)).toBeNull();
  });

  it('a routine bump that the caps can\'t price higher (an accepted cancel at the cap past the bump interval): the latest is broadcast again, no halt', async () => {
    const stub = await fresh();
    const caps = { maxFeePerGasWei: GWEI, maxPriorityFeePerGasWei: GWEI / 100n };
    await stub.send(request({ ...maxStartingFees(caps), reservedWei: ETH / 100n, execute: { deadline: nowS() + 60n } }));
    advance(61_000);
    await runDurableObjectAlarm(stub);
    for (let i = 0; i < 3; i++) {
      advance(EVM_RELAYER_BUMP_AFTER_MS);
      await runDurableObjectAlarm(stub);
    }
    const rec = (await stored(stub)).recs[0]!;
    expect(rec.accepted).toBe(true);
    const last = rec.versions.at(-1)!;
    // No higher valid cancel exists under the caps: the routine bump stops, the latest goes out again.
    expect(cancelFees({ maxFeePerGas: BigInt(last.maxFeePerGas), maxPriorityFeePerGas: BigInt(last.maxPriorityFeePerGas) }, chain.baseFee, caps)).toBeNull();
    expect(chain.broadcasts.at(-1)!.tx.hash).toBe(last.hash);
    expect(await halted(stub)).toBeNull();
  });

  it('a REQUIRED reprice (our cancel refused over its price) that the caps make impossible halts: fee_cap_too_low', async () => {
    const stub = await fresh();
    chain.onSend = (tx) => (tx.to === RELAYER.toLowerCase() ? { error: 'transaction underpriced' } : { error: 'intrinsic gas too low' });
    await stub.send(request());
    expect(await halted(stub)).toBeNull();
    chain.baseFee = 2n * GWEI;
    await runDurableObjectAlarm(stub);
    expect(await halted(stub)).toMatchObject({ reason: 'relayer_cannot_send', nonce: 0, code: 'fee_cap_too_low' });
  });

  it('replacement_underpriced of a batch\'s own later bump is pricing: no halt', async () => {
    const stub = await fresh();
    chain.onSend = () => 'network';
    await stub.send(request());
    advance(EVM_RELAYER_BUMP_AFTER_MS);
    chain.onSend = (tx) => (tx.to === RELAYER.toLowerCase() ? undefined : { error: 'replacement transaction underpriced' });
    await runDurableObjectAlarm(stub);
    expect(await halted(stub)).toBeNull();
    await runDurableObjectAlarm(stub);
    expect((await stored(stub)).recs[0]!.versions.map((v) => v.kind)).toEqual(['execute', 'execute', 'cancel']);
    expect(await halted(stub)).toBeNull();
  });

  it('fees_too_low before anything is stored: a max fee below the latest base fee × 1.125, or no tip at all', async () => {
    const stub = await fresh();
    chain.baseFee = GWEI / 10n;
    const base = chain.baseFee;
    expect(await codeOf(stub.send(request({ maxFeePerGas: (base * 9n) / 8n - 1n, reservedWei: ETH / 100n })))).toBe('fees_too_low');
    expect(await codeOf(stub.send(request({ maxPriorityFeePerGas: 0n })))).toBe('fees_too_low');
    expect(chain.broadcasts).toEqual([]);
    expect((await stored(stub)).recs).toEqual([]);
    expect(await stub.send(request({ maxFeePerGas: (base * 9n) / 8n, reservedWei: ETH / 100n }))).toMatchObject({ broadcast: 'accepted' });
    // The base fee is read at most once every few seconds.
    const priced = () => request({ maxFeePerGas: (base * 9n) / 8n, reservedWei: ETH / 100n });
    await stub.send(priced());
    expect(chain.calls.filter((c) => c.method === 'eth_getBlockByNumber').length).toBe(1);
    advance(EVM_RELAYER_BASE_FEE_TTL_MS);
    await stub.send(priced());
    expect(chain.calls.filter((c) => c.method === 'eth_getBlockByNumber').length).toBe(2);
    expect(evmRelayerError(new Error('evm_relayer:fees_too_low'))).toEqual({ code: 'fees_too_low', reason: null });
  });

  it('probe: refused at send over its fees, then the original lands anyway: outcome execute with its own hash', async () => {
    const stub = await fresh();
    chain.onSend = rejectBatches('transaction underpriced');
    const a = await stub.send(request());
    chain.onSend = undefined;
    chain.drop(RELAYER, 0);
    chain.admit(decodeRawTx(a.raw!));
    chain.mine(RELAYER);
    await runDurableObjectAlarm(stub);
    expect(await stub.lookup(a.digest)).toMatchObject({ state: 'mined', outcome: 'execute', minedHash: a.transactionHash });
    expect(await halted(stub)).toBeNull();
  });

  it('probe L3: accounts whose type-4 batches no pool takes fill the unmined cap only until their deadline; nothing halts', async () => {
    const stub = await fresh();
    chain.onSend = (tx) => (tx.type === 4 ? { error: 'authority already reserved' } : undefined);
    for (let i = 0; i < EVM_RELAYER_MAX_UNMINED; i++) {
      const u = userKeyFor(`attacker ${i}`);
      await stub.send(request({ authorization: authorization({}, u.key), execute: { account: u.addr, deadline: nowS() + 120n } }, u.key));
    }
    expect(await codeOf(stub.send(reqFor('victim')))).toBe('relayer_busy');
    advance(121_000);
    for (let i = 0; i < 3; i++) await runDurableObjectAlarm(stub);
    chain.mine(RELAYER);
    await runDurableObjectAlarm(stub);
    expect(await stub.send(reqFor('victim'))).toMatchObject({ broadcast: 'accepted' });
    expect(await halted(stub)).toBeNull();
  });
});

describe('review M1: one unmined batch per account', () => {
  it('a second batch from an account with one unmined is relayer_busy:account; other accounts go on; once mined the account may send again', async () => {
    const stub = await fresh();
    await stub.send(request({}, USER_KEY));
    expect(await codeOf(stub.send(request({}, USER_KEY)))).toBe('relayer_busy:account');
    expect((await stub.send(reqFor('someone else'))).relayerNonce).toBe(1);
    chain.mine(RELAYER, Number.POSITIVE_INFINITY, { after: 0 });
    await runDurableObjectAlarm(stub);
    expect((await stub.send(request({}, USER_KEY))).relayerNonce).toBe(2);
  });

  it('the second action right after the first mined (no run since): one on-demand check sees it, marks it seen, lets the second through', async () => {
    const stub = await fresh();
    const first = await stub.send(request({}, USER_KEY));
    chain.mine(RELAYER, Number.POSITIVE_INFINITY, { after: 0 });
    const reads = chain.calls.length;
    expect(await stub.send(request({}, USER_KEY))).toMatchObject({ relayerNonce: 1, broadcast: 'accepted' });
    expect((await stored(stub)).recs.find((r) => r.nonce === 0)!.seen).toEqual({ hash: first.transactionHash, block: chain.receiptBlock(first.transactionHash) });
    // Bounded: the latest count and at most one receipt per version, on top of the send's own reads.
    expect(chain.calls.slice(reads).filter((c) => c.method === 'eth_getTransactionReceipt').length).toBe(1);
  });

  it('the first still pending: refused relayer_busy:account (the check finds no receipt)', async () => {
    const stub = await fresh();
    await stub.send(request({}, USER_KEY));
    expect(await codeOf(stub.send(request({}, USER_KEY)))).toBe('relayer_busy:account');
    expect((await stored(stub)).recs).toHaveLength(1);
  });

  it('a receipt that exists while the latest count is not past the nonce is not enough: refused', async () => {
    const stub = await fresh();
    const first = await stub.send(request({}, USER_KEY));
    chain.mine(RELAYER, Number.POSITIVE_INFINITY, { after: 0 });
    intercept((m, p) => (m === 'eth_getTransactionCount' && p[1] === 'latest' ? '0x0' : undefined));
    expect(await codeOf(stub.send(request({}, USER_KEY)))).toBe('relayer_busy:account');
    expect((await stored(stub)).recs.find((r) => r.nonce === 0)!.seen).toBeNull();
    void first;
  });

  it('the check\'s receipt read fails: refused relayer_busy:account, nothing happens to the first batch', async () => {
    const stub = await fresh();
    const first = await stub.send(request({}, USER_KEY));
    chain.mine(RELAYER, Number.POSITIVE_INFINITY, { after: 0 });
    chain.receiptFailures = 1;
    expect(await codeOf(stub.send(request({}, USER_KEY)))).toBe('relayer_busy:account');
    chain.addBlocks(5);
    await runDurableObjectAlarm(stub);
    expect(await stub.lookup(first.digest)).toMatchObject({ state: 'mined', outcome: 'execute' });
    expect(await halted(stub)).toBeNull();
  });

  it('a reorg after the second was let through: the first goes back to unmined and out again; relayer nonce order keeps the account\'s two batches in order; both mine', async () => {
    const stub = await fresh();
    const first = await stub.send(request({}, USER_KEY));
    chain.mine(RELAYER, Number.POSITIVE_INFINITY, { after: 0 });
    const second = await stub.send(request({}, USER_KEY));
    expect(second.relayerNonce).toBe(1);
    chain.unmine(RELAYER, 1, { drop: true });
    await runDurableObjectAlarm(stub);
    expect((await stored(stub)).recs.find((r) => r.nonce === 0)!.seen).toBeNull();
    expect(chain.pooledAll(RELAYER).map((t) => t.hash)).toEqual([first.transactionHash, second.transactionHash]);
    chain.mine(RELAYER);
    await runDurableObjectAlarm(stub);
    expect(await stub.lookup(first.digest)).toMatchObject({ state: 'mined', minedHash: first.transactionHash });
    expect(await stub.lookup(second.digest)).toMatchObject({ state: 'mined', minedHash: second.transactionHash });
    expect(await halted(stub)).toBeNull();
  });
});

describe('review M2/M3: a nonce is never freed', () => {
  it('probe L5: staffClose(never_sent) is gone; staffCancel signs a cancel at the SAME nonce, keeps the old versions; if the old raw lands, it resolves as execute', async () => {
    const stub = await fresh();
    chain.onSend = () => 'network';
    const a = await stub.send(request({ execute: { deadline: nowS() + 300n } }));
    expect(await codeOf(stub.staffClose(EVM_RELAYER_STAFF_GUARD, WHO, 0, 'never_sent' as never, 'n'))).toBe('invalid_request');
    expect(await evmRelayerStaffCancel(stub, WHO, 0, 'free it')).toMatchObject({ done: true });
    expect((await stored(stub)).recs[0]!.versions.map((v) => v.kind)).toEqual(['execute', 'cancel']);
    expect((await stored(stub)).meta!.nextNonce).toBe(1);
    chain.onSend = undefined;
    const b = await stub.send(reqFor('second user'));
    expect(b.relayerNonce).toBe(1);
    chain.drop(RELAYER, 0);
    chain.admit(decodeRawTx(a.raw!));
    chain.mine(RELAYER);
    await runDurableObjectAlarm(stub);
    expect(await stub.lookup(a.digest)).toMatchObject({ state: 'mined', outcome: 'execute', minedHash: a.transactionHash });
    expect(await stub.lookup(b.digest)).toMatchObject({ state: 'mined', outcome: 'execute' });
    expect(await halted(stub)).toBeNull();
  });

  it('D843 review M1: what the staffer saw is checked inside the queue: two simultaneous Cancels on the same view, one runs, one is version_conflict', { retry: 0 }, async () => {
    const stub = await fresh();
    chain.onSend = () => 'network';
    await stub.send(request({ execute: { deadline: nowS() + 300n } }));
    const seen = { haltSince: null, lastStaffSeq: 0 };
    const [x, y] = await Promise.all([evmRelayerStaffCancel(stub, WHO, 0, 'first staffer', seen), evmRelayerStaffCancel(stub, WHO, 0, 'second staffer', seen)]);
    expect([x.done, y.done].sort()).toEqual([false, true]);
    expect([x.refused, y.refused].filter(Boolean)).toEqual(['version_conflict']);
    // One cancel version, not two; both calls are in the staff log (the refused one with its reason).
    expect((await stored(stub)).recs[0]!.versions.map((v) => v.kind)).toEqual(['execute', 'cancel']);
    const log = (await evmRelayerStaffStatus(stub)).staffLog;
    expect(log.map((e) => [e.seq, e.done, e.refused])).toEqual([
      [2, false, 'version_conflict'],
      [1, true, null],
    ]);
    // A view that holds acts; a malformed one is refused before the queue.
    expect(await evmRelayerStaffCancel(stub, WHO, 0, 'third, on the current view', { haltSince: null, lastStaffSeq: 2 })).toMatchObject({ done: true });
    expect(await codeOf(evmRelayerStaffCancel(stub, WHO, 0, 'n', { haltSince: null } as never))).toBe('invalid_request');
    expect(await codeOf(evmRelayerStaffCancel(stub, WHO, 0, 'n', { haltSince: -1, lastStaffSeq: 0 }))).toBe('invalid_request');
    // A halt that started after the page was read: version_conflict for Resume too.
    expect(await evmRelayerStaffResume(stub, WHO, 'resume', { haltSince: 123, lastStaffSeq: 3 })).toMatchObject({ done: false, refused: 'version_conflict' });
    chain.onSend = undefined;
  });

  it('staffCancel refuses: no record, a key that can’t sign, a nonce mined at head, a receipt of its own, no valid replacement left', async () => {
    const stub = await fresh();
    expect(await evmRelayerStaffCancel(stub, WHO, 0, 'n')).toMatchObject({ refused: 'no_state' });
    await stub.send(request());
    expect(await evmRelayerStaffCancel(stub, WHO, 5, 'n')).toMatchObject({ refused: 'no_record' });
    await configure(stub, overlay({ EVM_RELAY_KEYS: undefined }));
    expect(await evmRelayerStaffCancel(stub, WHO, 0, 'n')).toMatchObject({ refused: 'key_mismatch' });
    await configure(stub);
    chain.mine(RELAYER, Number.POSITIVE_INFINITY, { after: 0 });
    expect(await evmRelayerStaffCancel(stub, WHO, 0, 'n')).toMatchObject({ refused: 'nonce_mined' });
    // Started at the fee caps' edge: a few cancels later the caps leave no valid one.
    await stub.send(reqFor('b', { maxFeePerGas: maxStartingFees({ maxFeePerGasWei: GWEI, maxPriorityFeePerGasWei: GWEI / 100n }).maxFeePerGas, reservedWei: ETH / 100n }));
    for (let i = 0; i < 3; i++) await evmRelayerStaffCancel(stub, WHO, 1, 'again');
    expect(await evmRelayerStaffCancel(stub, WHO, 1, 'n')).toMatchObject({ refused: 'fee_cap_too_low' });
    // Started low: 8 versions come first.
    await stub.send(reqFor('c', { maxFeePerGas: 1_000_000n, maxPriorityFeePerGas: 1_000n }));
    for (let i = 0; i < 7; i++) await evmRelayerStaffCancel(stub, WHO, 2, 'again');
    expect((await stored(stub)).recs.find((r) => r.nonce === 2)!.versions).toHaveLength(EVM_RELAYER_MAX_VERSIONS);
    expect(await evmRelayerStaffCancel(stub, WHO, 2, 'n')).toMatchObject({ refused: 'no_valid_replacement' });
  });

  it('staffCancel on a staff filler: a bumped self-transfer at the same nonce, earlier versions kept', async () => {
    chain.admit(foreign(0));
    const stub = await fresh();
    await stub.send(request());
    chain.drop(RELAYER, 0);
    expect(await evmRelayerStaffFill(stub, WHO, 0, 'fill')).toMatchObject({ done: true });
    const before = (await stored(stub)).recs.find((r) => r.nonce === 0)!;
    expect(await evmRelayerStaffCancel(stub, WHO, 0, 'bump the filler')).toMatchObject({ done: true });
    const after = (await stored(stub)).recs.find((r) => r.nonce === 0)!;
    expect(after.digest).toBeNull();
    expect(after.versions.map((v) => v.kind)).toEqual(['cancel', 'cancel']);
    expect(after.versions[0]!.hash).toBe(before.versions[0]!.hash);
    expect(BigInt(after.versions[1]!.maxFeePerGas)).toBeGreaterThan(BigInt(before.versions[0]!.maxFeePerGas));
    expect(chain.pooled(RELAYER, 0)?.hash).toBe(after.versions[1]!.hash);
  });

  it('probe L6: staffAdoptNonce never lowers nextNonce', async () => {
    const stub = await fresh();
    await stub.send(request());
    chain.mine(RELAYER);
    await runDurableObjectAlarm(stub);
    intercept((m) => (m === 'eth_getTransactionCount' ? '0x0' : undefined));
    expect(await evmRelayerStaffAdoptNonce(stub, WHO, 0, 'n')).toMatchObject({ refused: 'below_next_nonce' });
    expect((await stored(stub)).meta!.nextNonce).toBe(1);
  });
});

describe('review L1, L3 and storage', () => {
  it('probe L1: a receipt alone (the confirmed count not yet past the nonce) never finalizes', async () => {
    const stub = await fresh();
    const a = await stub.send(request());
    chain.mine(RELAYER, Number.POSITIVE_INFINITY, { after: 0 });
    intercept((m, p) => (m === 'eth_getTransactionReceipt' && (p[0] as string) === a.transactionHash ? { transactionHash: a.transactionHash, status: '0x1', blockNumber: '0x1', gasUsed: '0x5208', effectiveGasPrice: '0x1', logs: [] } : undefined));
    await runDurableObjectAlarm(stub);
    expect(await stub.lookup(a.digest)).toMatchObject({ state: 'pending' });
    chain.addBlocks(chain.safeDepth);
    await runDurableObjectAlarm(stub);
    expect(await stub.lookup(a.digest)).toMatchObject({ state: 'mined' });
  });

  it('probe L1b (documented limit): a read endpoint lying about both the receipt and the counts finalizes a transaction that never landed; the honest counts later halt it (nonce_gap)', async () => {
    const stub = await fresh();
    const a = await stub.send(request());
    chain.drop(RELAYER, 0);
    let lie = true;
    intercept((m, p) => (!lie ? undefined : m === 'eth_getTransactionReceipt' ? { transactionHash: p[0], status: '0x1', blockNumber: '0x1', gasUsed: '0x5208', effectiveGasPrice: '0x1', logs: [] } : m === 'eth_getTransactionCount' ? '0x1' : undefined));
    await runDurableObjectAlarm(stub);
    expect(await stub.lookup(a.digest)).toMatchObject({ state: 'mined' });
    lie = false;
    await stub.send(reqFor('next'));
    await runDurableObjectAlarm(stub);
    await runDurableObjectAlarm(stub);
    expect(await halted(stub)).toMatchObject({ reason: 'nonce_gap', nonce: 0 });
  });

  it('with no records the alarm still checks the chain hourly: foreign transactions halt before the next send', async () => {
    const stub = await fresh();
    await stub.send(request());
    chain.mine(RELAYER);
    await runDurableObjectAlarm(stub);
    expect((await stored(stub)).recs).toEqual([]);
    expect((await stored(stub)).alarm).toBe(now + EVM_RELAYER_IDLE_CHECK_MS);
    chain.admit(foreign(1));
    chain.mine(RELAYER);
    await runDurableObjectAlarm(stub);
    expect(await halted(stub)).toMatchObject({ reason: 'foreign_transactions', nonce: 1 });
  });

  it('with no records, a nonce_gap seen on two hourly runs in a row halts', async () => {
    const stub = await fresh();
    await stub.send(request());
    chain.mine(RELAYER);
    await runDurableObjectAlarm(stub);
    expect((await stored(stub)).recs).toEqual([]);
    intercept((m, p) => (m === 'eth_getTransactionCount' && p[1] === 'pending' ? '0x0' : undefined));
    advance(EVM_RELAYER_IDLE_CHECK_MS);
    await runDurableObjectAlarm(stub);
    expect(await halted(stub)).toBeNull();
    expect((await stored(stub)).meta!.gapSeen).toBe(0);
    advance(EVM_RELAYER_IDLE_CHECK_MS);
    await runDurableObjectAlarm(stub);
    expect(await halted(stub)).toMatchObject({ reason: 'nonce_gap', nonce: 0 });
  });

  it('a final batch keeps only hashes, no raw transaction; its replay answers raw null', async () => {
    const stub = await fresh();
    const req = request();
    await stub.send(req);
    chain.mine(RELAYER);
    await runDurableObjectAlarm(stub);
    const dig = await runInDurableObject(stub, (_i, state) => state.storage.kv.get<Record<string, unknown>>(`dig:${digestOf(req)}`));
    expect(dig).not.toHaveProperty('raw');
    expect(await stub.send(req)).toMatchObject({ replay: true, raw: null, broadcast: 'accepted' });
  });
});

describe('review M4: CPU-relevant counts', () => {
  it('derives the relayer address once per isolate; each send and run logs its signatures, recoveries, fetches and key derivations', async () => {
    const lines: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => void lines.push(a.map(String).join(' ')));
    const stub = await fresh();
    await stub.send(request());
    await stub.send(reqFor('other', { authorization: authorization({}, userKeyFor('other').key) }));
    await runDurableObjectAlarm(stub);
    const ops = lines.filter((l) => l.includes('"evmOps"')).map((l) => (JSON.parse(l) as { event: string; evmOps: Record<string, number> }));
    expect(ops.map((o) => o.event)).toEqual(['evm_relay_sent', 'evm_relay_sent', 'evm_relayer_run']);
    expect(ops[1]!.evmOps).toMatchObject({ signatures: 1, recoveries: 2, keyDerivations: 0 });
    expect(ops[1]!.evmOps.fetches).toBeGreaterThan(0);
  });
});

describe('review H1 (API + relayer): one user can\'t stall the relayer with an unaccepted first transaction', () => {
  const attacker = () => userKeyFor('stalling attacker');
  const attackerRequest = () => {
    const a = attacker();
    return request({ authorization: authorization({}, a.key), execute: { account: a.addr } }, a.key);
  };

  it('a type-4 refused with a text nobody classified (unknown), victims behind it: the second run in a row that finds its nonce in no pool cancels it; the victims mine; no halt, no backoff', async () => {
    const stub = await fresh();
    chain.onSend = (tx) => (tx.type === 4 ? { error: 'some pool rule nobody has written down yet' } : undefined);
    const a = await stub.send(attackerRequest());
    expect(a).toMatchObject({ relayerNonce: 0, broadcast: 'unknown', rejection: null });
    const victims = [await stub.send(reqFor('victim 1')), await stub.send(reqFor('victim 2'))];
    expect(victims.map((v) => v.relayerNonce)).toEqual([1, 2]);
    expect(chain.pendingCount(RELAYER)).toBe(0);
    advance(5_000);
    expect((await stub.status()).oldestUnacceptedMs).toBe(5_000);
    expect((await stored(stub)).alarm).toBeLessThanOrEqual(now - 5_000 + EVM_RELAYER_ALARM_MS);
    await runDurableObjectAlarm(stub);
    // Once is not enough (a pool-less endpoint's pending count may never move): the same on the next run.
    expect((await stored(stub)).recs.find((r) => r.nonce === 0)!.versions.map((v) => v.kind)).toEqual(['execute']);
    expect((await stored(stub)).alarm).toBe(now + EVM_RELAYER_ALARM_MS);
    advance(EVM_RELAYER_ALARM_MS);
    await runDurableObjectAlarm(stub);
    expect((await stored(stub)).recs.find((r) => r.nonce === 0)!.versions.map((v) => v.kind)).toEqual(['execute', 'cancel']);
    expect(chain.pendingCount(RELAYER)).toBe(3);
    expect((await stored(stub)).alarm).toBe(now + EVM_RELAYER_ALARM_MS);
    chain.mine(RELAYER);
    await runDurableObjectAlarm(stub);
    expect(await stub.lookup(a.digest)).toMatchObject({ state: 'mined', outcome: 'cancel' });
    for (const v of victims) expect(await stub.lookup(v.digest)).toMatchObject({ state: 'mined', outcome: 'execute' });
    expect(await halted(stub)).toBeNull();
    expect((await stub.status()).oldestUnacceptedMs).toBeNull();
  });

  it('a pool-less endpoint (pending never moves) where broadcasts time out twice: with nothing behind it the batch is NOT cancelled early and mines; with a victim behind it, the second run cancels it and the victim mines', async () => {
    for (const behind of [false, true]) {
      chain = new EvmMock({ chainId: CHAIN }).install();
      const stub = await fresh();
      let aHash = '';
      chain.onSend = (tx) => (aHash === '' || tx.hash === aHash ? 'network' : undefined);
      const a = await stub.send(request());
      aHash = a.transactionHash;
      // The sequencer has it all along; the trusted endpoint keeps no pool, so its pending count is the mined count,
      // and every re-send of A's raw times out (a forwarding endpoint, no "already known").
      chain.admit(decodeRawTx(a.raw!));
      intercept((m, p) => (m === 'eth_getTransactionCount' && p[1] === 'pending' ? `0x${chain.mined(RELAYER).toString(16)}` : undefined));
      const inner = vi.mocked(globalThis.fetch).getMockImplementation()!;
      vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
        const body = JSON.parse(String(init?.body)) as { method: string; params: unknown[] };
        if (body.method === 'eth_sendRawTransaction' && String(body.params[0]).toLowerCase() === a.raw!.toLowerCase()) throw new TypeError('The operation timed out.');
        return inner(input, init);
      });
      const victim = behind ? await stub.send(reqFor('behind')) : null;
      for (let i = 0; i < 2; i++) {
        advance(EVM_RELAYER_ALARM_MS);
        await runDurableObjectAlarm(stub);
      }
      const kinds = (await stored(stub)).recs.find((r) => r.nonce === 0)!.versions.map((v) => v.kind);
      expect([behind, kinds]).toEqual([behind, behind ? ['execute', 'cancel'] : ['execute']]);
      chain.mine(RELAYER);
      await runDurableObjectAlarm(stub);
      expect(await stub.lookup(a.digest)).toMatchObject({ state: 'mined', outcome: behind ? 'cancel' : 'execute' });
      if (victim) expect(await stub.lookup(victim.digest)).toMatchObject({ state: 'mined', outcome: 'execute' });
      expect(await halted(stub)).toBeNull();
    }
  });

  it('the pool\'s own 7702 refusal texts are definite: "authority already reserved" cancels at once (cause request, no halt)', async () => {
    const stub = await fresh();
    chain.onSend = (tx) => (tx.type === 4 ? { error: 'authority already reserved' } : undefined);
    const a = await stub.send(attackerRequest());
    expect(a).toMatchObject({ broadcast: 'rejected', rejection: { cause: 'request', code: 'authority_reserved' } });
    expect(chain.pooled(RELAYER, 0)).toMatchObject({ to: RELAYER.toLowerCase() });
    expect(await halted(stub)).toBeNull();
  });

  it('while a record is unmined and unaccepted the alarm never backs off', async () => {
    const stub = await fresh();
    chain.onSend = () => 'network';
    await stub.send(request());
    const gaps: number[] = [];
    for (let i = 0; i < 4; i++) {
      await runDurableObjectAlarm(stub);
      gaps.push((await stored(stub)).alarm! - now);
    }
    expect(gaps).toEqual(Array(4).fill(EVM_RELAYER_ALARM_MS));
  });

  it('a record whose nonce the trusted pool holds (pending past it) is left alone even unaccepted: no early cancel', async () => {
    const stub = await fresh();
    chain.onSend = () => 'network';
    const sent = await stub.send(request());
    expect(sent.broadcast).toBe('unknown');
    // A node took it after all (the broadcast's answer was lost): the trusted pool holds the nonce.
    chain.admit(decodeRawTx(sent.raw!));
    await runDurableObjectAlarm(stub);
    expect((await stored(stub)).recs[0]!.versions.map((v) => v.kind)).toEqual(['execute']);
  });

  it('send answers a coded refusal as a value, not a thrown error (no unhandled-rejection noise in workerd)', async () => {
    const stub = await fresh();
    expect(await stub.send(request({ execute: { calls: [] } }))).toEqual({ ok: false, refused: 'invalid_request', reason: null });
    await stub.send(request({}, USER_KEY));
    expect(await stub.send(request({}, USER_KEY))).toEqual({ ok: false, refused: 'relayer_busy', reason: 'account' });
    expect(await stub.send(request())).toMatchObject({ ok: true, relayerNonce: 1 });
  });
});

describe('D843 re-check M: a sign of a leaked key seen during any pause makes Resume need the key confirmed', () => {
  const resume = (stub: Stub, note: string, keyConfirmed?: boolean) => evmRelayerStaffResume(stub, WHO, note, undefined, keyConfirmed);

  it('the thief: paused for money, then the key used elsewhere (slots taken past ours): marked; Resume refused until the key is confirmed', async () => {
    const stub = await fresh();
    chain.onSend = () => ({ error: 'insufficient funds for gas * price + value' });
    await stub.send(request());
    expect(await halted(stub)).toMatchObject({ reason: 'relayer_cannot_send', code: 'insufficient_funds' });
    expect((await halted(stub))!.leakSeen).toBeUndefined();
    // Someone with the key empties the wallet: two transfers of their own (slots 0 and 1, past our next slot 1).
    chain.onSend = undefined;
    chain.drop(RELAYER, 0);
    chain.admit(foreign(0));
    chain.admit(foreign(1));
    chain.mine(RELAYER);
    await runDurableObjectAlarm(stub);
    // The pause keeps its first reason (what the page leads with); the mark says what was seen since.
    expect(await halted(stub)).toMatchObject({ reason: 'relayer_cannot_send', code: 'insufficient_funds', leakSeen: true });
    expect(await resume(stub, 'topped up')).toMatchObject({ done: false, refused: 'key_confirmation_required' });
    expect((await evmRelayerStaffStatus(stub)).staffLog[0]).toMatchObject({ action: 'resume', done: false, refused: 'key_confirmation_required' });
    // Confirmed: the relayer's own checks still decide (the foreign slots are still there).
    expect(await resume(stub, 'key replaced', true)).toMatchObject({ done: false, refused: 'foreign_transactions' });
    expect(await halted(stub)).toMatchObject({ leakSeen: true });
  });

  it('a staff Close, Fill or Set the next slot number done during a pause marks it too; a refused one doesn’t', async () => {
    const stub = await fresh();
    chain.onSend = () => ({ error: 'insufficient funds' });
    await stub.send(request());
    chain.onSend = undefined;
    await runDurableObjectAlarm(stub);
    chain.mine(RELAYER);
    chain.addBlocks(20);
    await runDurableObjectAlarm(stub);
    expect((await stored(stub)).recs).toEqual([]);
    expect(await evmRelayerStaffAdoptNonce(stub, WHO, 5, 'refused: the chain says 1')).toMatchObject({ refused: 'chain_count_differs' });
    expect((await halted(stub))!.leakSeen).toBeUndefined();
    expect(await evmRelayerStaffAdoptNonce(stub, WHO, 1, 'the chain’s count')).toMatchObject({ done: true });
    expect(await halted(stub)).toMatchObject({ reason: 'relayer_cannot_send', leakSeen: true });
    expect(await resume(stub, 'funded')).toMatchObject({ refused: 'key_confirmation_required' });
    expect(await resume(stub, 'funded; the key checked', true)).toMatchObject({ done: true });
    // The mark goes with the pause: the next pause starts clear.
    chain.onSend = () => ({ error: 'insufficient funds' });
    await stub.send(request());
    expect((await halted(stub))!.leakSeen).toBeUndefined();
  });

  it('a pause whose own reason is a leak is marked from its start; one with nothing seen resumes without a confirmation', async () => {
    const stub = await fresh();
    await stub.send(request());
    await stub.send(request());
    chain.admit(foreign(2));
    await runDurableObjectAlarm(stub);
    expect(await halted(stub)).toMatchObject({ reason: 'foreign_transactions', leakSeen: true });
    expect(await resume(stub, 'n')).toMatchObject({ refused: 'key_confirmation_required' });
    const other = await fresh();
    chain.onSend = () => ({ error: 'insufficient funds' });
    await other.send(request());
    chain.onSend = undefined;
    await runDurableObjectAlarm(other);
    chain.mine(RELAYER);
    await runDurableObjectAlarm(other);
    expect(await resume(other, 'funded')).toMatchObject({ done: true });
  });

  it('keyConfirmed is a boolean or absent', async () => {
    const stub = await fresh();
    expect(await codeOf(evmRelayerStaffResume(stub, WHO, 'n', undefined, 'yes' as never))).toBe('invalid_request');
  });
});

describe('D890: a pause for money restarts by itself after a refill, only on its own evidence', () => {
  const R = RELAYER.toLowerCase();
  /** lowBalanceEth 0.05, plus the one waiting cancel's gas (21 000) at the gas price limit (1 gwei), plus one more action's worst cost (300 000 gas at 1 gwei). */
  const LOW = 5n * 10n ** 16n;
  const ONE_SEND = 300_000n * GWEI;
  const NEED = LOW + 21_000n * GWEI + ONE_SEND;
  const broke = () => ({ error: 'insufficient funds for gas * price + value' });
  const run = (stub: Stub) => runDurableObjectAlarm(stub);
  async function moneyPause(over?: Partial<Env>): Promise<{ stub: Stub; req: EvmRelayerSendRequest; since: number }> {
    const stub = await fresh(over);
    chain.codes.set(R, '0x');
    chain.balances.set(R, 1_000n);
    chain.onSend = broke;
    const req = request();
    await stub.send(req);
    const h = await halted(stub);
    expect(h).toMatchObject({ reason: 'relayer_cannot_send', code: 'insufficient_funds' });
    return { stub, req, since: h!.since };
  }
  /** Out of money again: the next send is refused for funds (a new pause). */
  async function broken(stub: Stub): Promise<void> {
    chain.balances.set(R, 1_000n);
    chain.onSend = broke;
    await stub.send(request());
    expect(await halted(stub)).toMatchObject({ reason: 'relayer_cannot_send', code: 'insufficient_funds' });
  }
  const refill = (wei: bigint = ETH): void => {
    chain.balances.set(R, wei);
    chain.onSend = undefined;
  };
  const autoOf = async (stub: Stub) => (await evmRelayerStaffStatus(stub)).autoRestart;
  const blockedOf = async (stub: Stub) => (await autoOf(stub)).pause?.check?.blocked ?? null;
  const autoEntries = async (stub: Stub) => (await evmRelayerStaffStatus(stub)).staffLog.filter((e) => e.auto);

  it('refilled: the first run once the pause is 60 s old restarts it, recorded as a staff action with what it saw; the next send goes out', async () => {
    const { stub, req } = await moneyPause();
    await run(stub);
    expect(await blockedOf(stub)).toBe('pause_too_new');
    advance(EVM_RELAYER_AUTO_MIN_PAUSE_MS);
    await run(stub);
    // Still broke: the run's own verdict, as staffResume would give it.
    expect(await blockedOf(stub)).toBe('relayer_cannot_send');
    expect((await autoOf(stub)).pause).toMatchObject({ blocked: null, restartWei: NEED.toString() });
    refill();
    await run(stub);
    expect(await halted(stub)).toBeNull();
    const s = await evmRelayerStaffStatus(stub);
    expect(s.staffLog[0]).toMatchObject({ seq: 1, who: EVM_RELAYER_AUTO_WHO, action: 'resume', nonce: null, verdict: null, done: true, refused: null, auto: true });
    expect(s.staffLog[0]!.note).toContain(`Trusted endpoint: balance ${ETH} wei (at least ${NEED} needed), count 0 (pending 1, next slot 1) after block 100, no code at the wallet.`);
    expect(s.staffLog[0]!.note).toContain(`Second endpoint: count 0 (pending 1), balance ${ETH} wei, no code.`);
    expect(s.staffLog[0]!.note.length).toBeLessThanOrEqual(500);
    expect(s.autoRestart).toMatchObject({ limit: 3, today: 1, recent: [now], pause: null });
    expect((await stub.status()).autoRestartedAt).toEqual([now]);
    // Restarted: the alarm comes 15 s on (a change), and its cancel lands as usual; the next send gets slot 1.
    expect((await stored(stub)).alarm).toBe(now + EVM_RELAYER_ALARM_MS);
    chain.mine(RELAYER);
    await run(stub);
    expect(await stub.lookup(digestOf(req))).toMatchObject({ state: 'mined', outcome: 'cancel' });
    expect((await stub.send(request())).relayerNonce).toBe(1);
  });

  for (const [name, wei, restarts] of [
    ['below', NEED - 1n, false],
    ['exactly at', NEED, true],
    ['above', NEED + 1n, true],
  ] as const) {
    it(`a balance ${name} the low-balance mark plus what is waiting at the gas price limit: ${restarts ? 'restarts' : 'waits (balance_short)'}`, async () => {
      const { stub } = await moneyPause();
      advance(EVM_RELAYER_AUTO_MIN_PAUSE_MS);
      refill(wei);
      await run(stub);
      if (restarts) expect(await halted(stub)).toBeNull();
      else {
        expect(await halted(stub)).toMatchObject({ reason: 'relayer_cannot_send' });
        expect((await autoOf(stub)).pause).toMatchObject({ blocked: null, restartWei: NEED.toString(), check: { blocked: 'balance_short', balanceWei: wei.toString() } });
        expect(await autoEntries(stub)).toEqual([]);
      }
    });
  }

  /** Each case alone holds the restart back: what the pause's latest check (or the storage gate) says, and whether it marked a leak. */
  const cases: [string, (stub: Stub) => Promise<void> | void, string, { leak?: boolean; staffResume?: boolean }][] = [
    ['a leak sign seen during the pause (leakSeen)', async (stub) => {
      await runInDurableObject(stub, (_i, state) => {
        const m = state.storage.kv.get<{ halted: Record<string, unknown> }>('meta')!;
        state.storage.kv.put('meta', { ...m, halted: { ...m.halted, leakSeen: true } });
      });
    }, 'leak_seen', { leak: true }],
    ['a slot the network counts as used without its own receipt yet (the latest count unexplained)', async (stub) => {
      // Our own cancel mined, but the endpoint doesn't show its receipt (not indexed yet), short of confirmed depth.
      chain.admit(decodeRawTx((await stored(stub)).recs[0]!.versions.at(-1)!.raw as Hex));
      chain.mine(RELAYER, Number.POSITIVE_INFINITY, { after: 0 });
      chain.hideReceipts = true;
    }, 'unexplained_slot', { staffResume: true }],
    ['something else holds the waiting slot in the pool (the pending count not ours): the run’s own verdict', () => {
      chain.admit(foreign(0));
    }, 'relayer_cannot_send', { staffResume: false }],
    ['code at the relayer’s own address (an EIP-7702 delegation signed with its key): the run’s own read marks it', () => {
      chain.codes.set(R, `0xef0100${'ab'.repeat(20)}`);
    }, 'leak_seen', { leak: true }],
    ['the trusted endpoint’s own fresh count moved past the next slot since the run read it', () => {
      // (The run reads its counts at a block number; the restart's fresh read asks for `latest`.)
      chain.answerAt = (e, m, p) => (e === 0 && m === 'eth_getTransactionCount' && p[1] === 'latest' ? { result: '0x2' } : undefined);
    }, 'unexplained_slot', { staffResume: true }],
    ['the second endpoint counts a transaction past the next slot (latest)', () => {
      chain.answerAt = (e, m, p) => (e === 1 && m === 'eth_getTransactionCount' && p[1] === 'latest' ? { result: '0x2' } : undefined);
    }, 'second_endpoint_disagrees', { staffResume: true }],
    ['the second endpoint one block ahead over our own waiting slot (our record landing between the two reads): counts_moving, a run later', () => {
      chain.answerAt = (e, m, p) => (e === 1 && m === 'eth_getTransactionCount' && p[1] === 'latest' ? { result: '0x1' } : undefined);
    }, 'counts_moving', { staffResume: true }],
    ['the second endpoint’s pending count is past the relayer’s next slot', () => {
      chain.answerAt = (e, m, p) => (e === 1 && m === 'eth_getTransactionCount' && p[1] === 'pending' ? { result: '0x2' } : undefined);
    }, 'second_endpoint_disagrees', { staffResume: true }],
    ['the second endpoint’s balance is short', () => {
      chain.answerAt = (e, m) => (e === 1 && m === 'eth_getBalance' ? { result: `0x${(NEED - 1n).toString(16)}` } : undefined);
    }, 'second_endpoint_disagrees', { staffResume: true }],
    ['the second endpoint shows code at the relayer (no mark: it is never evidence)', () => {
      chain.answerAt = (e, m) => (e === 1 && m === 'eth_getCode' ? { result: `0xef0100${'ab'.repeat(20)}` } : undefined);
    }, 'second_endpoint_disagrees', { staffResume: true }],
    ['the second endpoint is down', () => {
      chain.modes[1] = 'down';
    }, 'second_endpoint_unavailable', { staffResume: true }],
    ['the key isn’t loaded', async (stub) => {
      await configure(stub, overlay({ EVM_RELAY_KEYS: undefined }));
    }, 'no_key', {}],
  ];
  for (const [name, setup, blocked, o] of cases) {
    it(`held back by ${name}: ${blocked}${o.leak ? ', the pause marked leakSeen' : ''}`, async () => {
      const { stub } = await moneyPause();
      advance(EVM_RELAYER_AUTO_MIN_PAUSE_MS);
      refill();
      await setup(stub);
      await run(stub);
      expect(await halted(stub)).toMatchObject({ reason: 'relayer_cannot_send', code: 'insufficient_funds', ...(o.leak ? { leakSeen: true } : {}) });
      if (!o.leak) expect((await halted(stub))!.leakSeen).toBeUndefined();
      const a = await autoOf(stub);
      expect(a.pause!.blocked === blocked || a.pause!.check?.blocked === blocked).toBe(true);
      expect(await autoEntries(stub)).toEqual([]);
      // Another run decides the same (nothing it saw goes away by itself).
      await run(stub);
      expect(await halted(stub)).not.toBeNull();
      // The staff Resume keeps today's rule (one endpoint; the key gate where marked).
      if (o.staffResume === true) expect(await evmRelayerStaffResume(stub, WHO, 'checked on the explorer')).toMatchObject({ done: true });
      if (o.staffResume === false) expect((await evmRelayerStaffResume(stub, WHO, 'checked on the explorer')).done).toBe(false);
      if (o.leak) expect(await evmRelayerStaffResume(stub, WHO, 'topped up')).toMatchObject({ refused: 'key_confirmation_required' });
    });
  }

  it('another reason than money never restarts by itself, however much money there is (stuck_past_deadline: not_money)', async () => {
    const stub = await fresh();
    chain.codes.set(R, '0x');
    chain.onSend = () => 'network';
    await stub.send(request({ execute: { deadline: nowS() + 60n } }));
    advance(61_000);
    await run(stub);
    advance(EVM_RELAYER_STUCK_AFTER_DEADLINE_MS);
    await run(stub);
    expect(await halted(stub)).toMatchObject({ reason: 'stuck_past_deadline' });
    chain.onSend = undefined;
    advance(EVM_RELAYER_AUTO_MIN_PAUSE_MS);
    await run(stub);
    chain.mine(RELAYER);
    await run(stub);
    expect(await halted(stub)).toMatchObject({ reason: 'stuck_past_deadline' });
    expect((await autoOf(stub)).pause).toMatchObject({ blocked: 'not_money' });
    expect(await evmRelayerStaffResume(stub, WHO, 'n')).toMatchObject({ done: true });
  });

  it('a local env with no second endpoint never restarts by itself (no_second_endpoint); staff Resume does', async () => {
    const { rpcFallback: _f, ...noFallback } = chainSettings();
    const { stub } = await moneyPause(overlay({ EVM_SPONSOR: evmSponsorVar({ relayerAddress: RELAYER, chains: { [CHAIN]: noFallback as never }, apps: {} }) }));
    advance(EVM_RELAYER_AUTO_MIN_PAUSE_MS);
    refill();
    await run(stub);
    expect(await halted(stub)).not.toBeNull();
    expect((await autoOf(stub)).pause).toMatchObject({ blocked: 'no_second_endpoint' });
    expect(await evmRelayerStaffResume(stub, WHO, 'funded')).toMatchObject({ done: true });
  });

  it('it ran out again within 30 minutes of restarting by itself: that pause waits for a person (ran_out_again), however long it lasts', async () => {
    const { stub } = await moneyPause();
    advance(EVM_RELAYER_AUTO_MIN_PAUSE_MS);
    refill();
    await run(stub);
    expect(await halted(stub)).toBeNull();
    chain.mine(RELAYER);
    await run(stub);
    // The very next action finds the wallet empty again.
    advance(5 * 60_000);
    await broken(stub);
    advance(EVM_RELAYER_AUTO_MIN_PAUSE_MS);
    refill();
    await run(stub);
    expect((await autoOf(stub)).pause).toMatchObject({ blocked: 'ran_out_again' });
    chain.mine(RELAYER);
    await run(stub);
    advance(EVM_RELAYER_AUTO_RAN_OUT_AGAIN_MS);
    await run(stub);
    expect(await halted(stub)).not.toBeNull();
    expect((await autoOf(stub)).pause).toMatchObject({ blocked: 'ran_out_again' });
    expect(await evmRelayerStaffResume(stub, WHO, 'funded, looked at the wallet')).toMatchObject({ done: true });
    expect((await autoOf(stub)).today).toBe(1);
  });

  it('at most 3 a UTC day; the 4th waits for a person (daily_limit); the next UTC day it may again', async () => {
    const { stub } = await moneyPause();
    for (let i = 1; i <= 3; i++) {
      advance(EVM_RELAYER_AUTO_MIN_PAUSE_MS);
      refill();
      await run(stub);
      expect([i, await halted(stub)]).toEqual([i, null]);
      expect((await autoOf(stub)).today).toBe(i);
      chain.mine(RELAYER);
      await run(stub);
      advance(EVM_RELAYER_AUTO_RAN_OUT_AGAIN_MS + 60_000);
      await broken(stub);
    }
    advance(EVM_RELAYER_AUTO_MIN_PAUSE_MS);
    refill();
    await run(stub);
    expect(await halted(stub)).not.toBeNull();
    expect((await autoOf(stub)).pause).toMatchObject({ blocked: 'daily_limit' });
    expect((await autoEntries(stub)).length).toBe(3);
    expect((await stub.status()).autoRestartedAt).toHaveLength(3);
    // A person still can.
    expect(await evmRelayerStaffResume(stub, WHO, 'funded again')).toMatchObject({ done: true });
    // The next UTC day: allowed again.
    now = (Math.floor(now / 86_400_000) + 1) * 86_400_000 + 60_000;
    chain.mine(RELAYER);
    await run(stub);
    await broken(stub);
    advance(EVM_RELAYER_AUTO_MIN_PAUSE_MS);
    refill();
    await run(stub);
    expect(await halted(stub)).toBeNull();
    expect((await autoOf(stub)).today).toBe(1);
  });

  it('no request restarts it: a send, a replay, status, lookup and staffStatus while it could change nothing; only the alarm run does', async () => {
    const { stub, req } = await moneyPause();
    advance(EVM_RELAYER_AUTO_MIN_PAUSE_MS);
    refill();
    const alarm = (await stored(stub)).alarm;
    expect(await codeOf(stub.send(request()))).toBe('relayer_halted');
    expect((await stub.send(req)).replay).toBe(true);
    await stub.status();
    await stub.lookup(digestOf(req));
    await evmRelayerStaffStatus(stub);
    expect(await halted(stub)).toMatchObject({ reason: 'relayer_cannot_send' });
    expect((await stored(stub)).alarm).toBe(alarm);
    expect(await autoEntries(stub)).toEqual([]);
    await run(stub);
    expect(await halted(stub)).toBeNull();
  });

  it('a staff page read before it restarted by itself acts on nothing (version_conflict: the halt and the staff log moved)', async () => {
    const { stub, since } = await moneyPause();
    advance(EVM_RELAYER_AUTO_MIN_PAUSE_MS);
    refill();
    await run(stub);
    expect(await evmRelayerStaffResume(stub, WHO, 'funded', { haltSince: since, lastStaffSeq: 0 })).toMatchObject({ done: false, refused: 'version_conflict' });
  });

  /** The next alarms' distances while paused for money, each run when its alarm is due; stops once the pause is `until` old. */
  async function gapsWhilePaused(stub: Stub, since: number, until: number): Promise<number[]> {
    const gaps: number[] = [];
    while (now - since < until) {
      const at = (await stored(stub)).alarm!;
      if (at > now) now = at;
      await run(stub);
      gaps.push((await stored(stub)).alarm! - now);
    }
    return gaps;
  }

  it('D882’s question answered: paused for money, every 15 s for the pause’s first 10 minutes, then every 60 s (a record waiting)', async () => {
    const { stub, since } = await moneyPause();
    const fast = await gapsWhilePaused(stub, since, EVM_RELAYER_MONEY_FAST_MS - EVM_RELAYER_ALARM_MS);
    expect(fast.length).toBeGreaterThan(30);
    expect(new Set(fast)).toEqual(new Set([EVM_RELAYER_ALARM_MS]));
    const slow = (await gapsWhilePaused(stub, since, EVM_RELAYER_MONEY_FAST_MS + 6 * EVM_RELAYER_MONEY_CHECK_MS)).slice(1);
    expect(slow.length).toBeGreaterThanOrEqual(5);
    expect(new Set(slow)).toEqual(new Set([EVM_RELAYER_MONEY_CHECK_MS]));
    expect(await halted(stub)).toMatchObject({ reason: 'relayer_cannot_send' });
    // A refill is still noticed on the next run (a minute at most).
    refill();
    now = (await stored(stub)).alarm!;
    await run(stub);
    expect(await halted(stub)).toBeNull();
  });

  it('the same with nothing waiting (its cancel landed, the wallet still short): every 60 s after 10 minutes, never hourly', async () => {
    const stub = await fresh();
    chain.codes.set(R, '0x');
    chain.balances.set(R, 1_000n);
    // The batch is refused for funds, its cheap cancel is taken: paused, the cancel lands.
    chain.onSend = (tx) => (tx.gas > 21_000n ? broke() : undefined);
    await stub.send(request());
    const since = (await halted(stub))!.since;
    // (Its cancel went out at send.)
    chain.mine(RELAYER);
    await run(stub);
    expect((await stored(stub)).recs).toEqual([]);
    expect((await autoOf(stub)).pause).toMatchObject({ restartWei: (LOW + ONE_SEND).toString(), resumeWei: '0' });
    const gaps = await gapsWhilePaused(stub, since, EVM_RELAYER_MONEY_FAST_MS + 3 * EVM_RELAYER_MONEY_CHECK_MS);
    expect(gaps.slice(-3)).toEqual([EVM_RELAYER_MONEY_CHECK_MS, EVM_RELAYER_MONEY_CHECK_MS, EVM_RELAYER_MONEY_CHECK_MS]);
    expect(await blockedOf(stub)).toBe('balance_short');
    chain.balances.set(R, LOW + ONE_SEND);
    now = (await stored(stub)).alarm!;
    await run(stub);
    expect(await halted(stub)).toBeNull();
  });

  it('staffStatus: what a restart by itself and a Resume each need with what is waiting (the latter at the record’s own fee)', async () => {
    const { stub } = await moneyPause();
    const s = await evmRelayerStaffStatus(stub);
    const latest = s.records[0]!.versions.at(-1)!;
    expect(s.autoRestart.pause).toMatchObject({ blocked: null, restartWei: NEED.toString(), resumeWei: (21_000n * BigInt(latest.maxFeePerGas)).toString(), check: null });
  });
});

describe('D890 after its security review: code at the relayer, other conditions, the trusted pool, the second provider, the watch after a restart', () => {
  const R = RELAYER.toLowerCase();
  const DELEGATION = `0xef0100${'ab'.repeat(20)}`;
  const NEED = 5n * 10n ** 16n + 21_000n * GWEI + 300_000n * GWEI;
  const broke = () => ({ error: 'insufficient funds for gas * price + value' });
  const run = (stub: Stub) => runDurableObjectAlarm(stub);
  const autoOf = async (stub: Stub) => (await evmRelayerStaffStatus(stub)).autoRestart;
  async function moneyPause(over?: Partial<Env>): Promise<Stub> {
    const stub = await fresh(over);
    chain.balances.set(R, 1_000n);
    chain.onSend = broke;
    await stub.send(request());
    expect(await halted(stub)).toMatchObject({ reason: 'relayer_cannot_send', code: 'insufficient_funds' });
    return stub;
  }
  const refill = (wei: bigint = ETH): void => {
    chain.balances.set(R, wei);
    chain.onSend = undefined;
  };

  it('code at the relayer before its first send: nothing is stored or sent; halted relayer_has_code, a leak (Resume needs the engineer)', async () => {
    const stub = await fresh();
    chain.codes.set(R, DELEGATION);
    expect(await codeOf(stub.send(request()))).toBe('relayer_halted');
    expect(chain.broadcasts).toEqual([]);
    expect((await stored(stub)).recs).toEqual([]);
    expect(await halted(stub)).toMatchObject({ reason: 'relayer_has_code', leakSeen: true });
    expect((await stored(stub)).meta!.nextNonce).toBeNull();
    expect(await evmRelayerStaffResume(stub, WHO, 'n')).toMatchObject({ refused: 'key_confirmation_required' });
    expect(await evmRelayerStaffResume(stub, WHO, 'engineer says replaced', undefined, true)).toMatchObject({ refused: 'relayer_has_code' });
    // Cleared (a delegation to the zero address): the mark stays; with the engineer's word, Resume.
    chain.codes.set(R, '0x');
    expect(await evmRelayerStaffResume(stub, WHO, 'n')).toMatchObject({ refused: 'key_confirmation_required' });
    expect(await evmRelayerStaffResume(stub, WHO, 'engineer moved the money and replaced the key', undefined, true)).toMatchObject({ done: true });
  });

  it('code appearing while it works: the next run halts relayer_has_code (a leak); one extra read a run', async () => {
    const stub = await fresh();
    await stub.send(request());
    chain.mine(RELAYER);
    await run(stub);
    expect(await halted(stub)).toBeNull();
    const before = chain.calls.filter((c) => c.method === 'eth_getCode').length;
    chain.codes.set(R, DELEGATION);
    await run(stub);
    expect(chain.calls.filter((c) => c.method === 'eth_getCode').length).toBe(before + 1);
    expect(await halted(stub)).toMatchObject({ reason: 'relayer_has_code', leakSeen: true });
    expect(await codeOf(stub.send(request()))).toBe('relayer_halted');
  });

  it('code unreadable on a run: incomplete (no halt), so Resume and the restart wait', async () => {
    const stub = await moneyPause();
    advance(EVM_RELAYER_AUTO_MIN_PAUSE_MS);
    refill();
    chain.answer = (m) => (m === 'eth_getCode' ? { error: { code: -32000, message: 'missing trie node' } } : undefined);
    await run(stub);
    expect(await halted(stub)).toMatchObject({ reason: 'relayer_cannot_send' });
    expect((await autoOf(stub)).pause!.check).toMatchObject({ blocked: 'incomplete_check' });
    expect(await evmRelayerStaffResume(stub, WHO, 'n')).toMatchObject({ refused: 'incomplete_check' });
    chain.answer = undefined;
    await run(stub);
    expect(await halted(stub)).toBeNull();
  });

  it('Set the next slot number never re-baselines over code at the relayer: refused relayer_has_code, the pause marked', async () => {
    const stub = await moneyPause();
    chain.onSend = undefined;
    await run(stub);
    chain.mine(RELAYER);
    chain.addBlocks(20);
    await run(stub);
    expect((await stored(stub)).recs).toEqual([]);
    chain.codes.set(R, DELEGATION);
    expect(await evmRelayerStaffAdoptNonce(stub, WHO, 1, 'the network’s count')).toMatchObject({ done: false, refused: 'relayer_has_code' });
    expect(await halted(stub)).toMatchObject({ reason: 'relayer_cannot_send', leakSeen: true });
    expect((await stored(stub)).meta!.nextNonce).toBe(1);
  });

  it('code planted during a pause for money, then cleared: the mark stays, it never restarts by itself', async () => {
    const stub = await moneyPause();
    chain.codes.set(R, DELEGATION);
    await run(stub);
    expect(await halted(stub)).toMatchObject({ leakSeen: true });
    chain.codes.set(R, '0x');
    advance(EVM_RELAYER_AUTO_MIN_PAUSE_MS);
    refill();
    await run(stub);
    await run(stub);
    expect(await halted(stub)).toMatchObject({ reason: 'relayer_cannot_send', leakSeen: true });
    expect((await autoOf(stub)).pause).toMatchObject({ blocked: 'leak_seen' });
  });

  it('another condition seen during the pause (a wrong key loaded, then restored): marked otherSeen, no restart by itself; Resume works', async () => {
    const stub = await moneyPause();
    await configure(stub, overlay({ EVM_RELAY_KEYS: JSON.stringify([keyHex(OTHER_KEY)]) }));
    await run(stub);
    expect(await halted(stub)).toMatchObject({ reason: 'relayer_cannot_send', otherSeen: 'key_mismatch' });
    await configure(stub);
    advance(EVM_RELAYER_AUTO_MIN_PAUSE_MS);
    refill();
    await run(stub);
    await run(stub);
    expect(await halted(stub)).toMatchObject({ reason: 'relayer_cannot_send' });
    expect((await autoOf(stub)).pause).toMatchObject({ blocked: 'other_seen', otherSeen: 'key_mismatch' });
    expect(await evmRelayerStaffResume(stub, WHO, 'the key file was fixed; the wallet checked')).toMatchObject({ done: true });
  });

  it('another condition during the pause (its waiting slot stuck 30 minutes past its time limit) is marked; money and nothing else is not', async () => {
    const stub = await moneyPause();
    await run(stub);
    expect((await halted(stub))!.otherSeen).toBeUndefined();
    advance(5 * 60_000 + EVM_RELAYER_STUCK_AFTER_DEADLINE_MS + 1_000);
    await run(stub);
    expect(await halted(stub)).toMatchObject({ reason: 'relayer_cannot_send', otherSeen: 'stuck_past_deadline' });
  });

  it('the trusted endpoint refuses our waiting transaction (something holds its slot there) while the other endpoint takes it: waiting_not_taken', async () => {
    const stub = await moneyPause();
    advance(EVM_RELAYER_AUTO_MIN_PAUSE_MS);
    refill();
    chain.onSend = (_tx, endpoint) => (endpoint === 0 ? { error: 'replacement transaction underpriced' } : undefined);
    await run(stub);
    expect(await halted(stub)).toMatchObject({ reason: 'relayer_cannot_send' });
    expect((await autoOf(stub)).pause!.check).toMatchObject({ blocked: 'waiting_not_taken' });
    chain.onSend = undefined;
    await run(stub);
    expect(await halted(stub)).toBeNull();
  });

  it('a fresh balance read that fails: balance_unreadable; then it restarts', async () => {
    const stub = await moneyPause();
    advance(EVM_RELAYER_AUTO_MIN_PAUSE_MS);
    refill();
    chain.answer = (m) => (m === 'eth_getBalance' ? { error: { code: -32000, message: 'header not found' } } : undefined);
    await run(stub);
    expect((await autoOf(stub)).pause!.check).toMatchObject({ blocked: 'balance_unreadable' });
    chain.answer = undefined;
    await run(stub);
    expect(await halted(stub)).toBeNull();
  });

  it('a transaction from the key at the next slot after the refill: foreign_transactions seen, a leak; no restart by itself', async () => {
    const stub = await moneyPause();
    advance(EVM_RELAYER_AUTO_MIN_PAUSE_MS);
    refill();
    chain.admit(foreign(1));
    await run(stub);
    // This run's counts came before its broadcast filled slot 0: the fresh read sees past the next slot and waits.
    expect(await halted(stub)).toMatchObject({ reason: 'relayer_cannot_send' });
    expect((await autoOf(stub)).pause!.check).toMatchObject({ blocked: 'unexplained_slot' });
    await run(stub);
    expect(await halted(stub)).toMatchObject({ reason: 'relayer_cannot_send', leakSeen: true });
    expect((await autoOf(stub)).pause).toMatchObject({ blocked: 'leak_seen' });
  });

  it('the settings unreadable: unconfigured; the restart switched off in the settings: switched_off (the default)', async () => {
    const stub = await moneyPause();
    await configure(stub, overlay({ EVM_SPONSOR: sponsorVar({ autoRestart: false }) }));
    expect((await autoOf(stub)).pause).toMatchObject({ blocked: 'switched_off' });
    const { autoRestart: _a, ...defaults } = chainSettings();
    await configure(stub, overlay({ EVM_SPONSOR: evmSponsorVar({ relayerAddress: RELAYER, chains: { [CHAIN]: defaults as never }, apps: {} }) }));
    expect((await autoOf(stub)).pause).toMatchObject({ blocked: 'switched_off' });
    advance(EVM_RELAYER_AUTO_MIN_PAUSE_MS);
    refill();
    await run(stub);
    expect(await halted(stub)).not.toBeNull();
    await configure(stub, overlay({ EVM_SPONSOR: '{"broken":' }));
    expect((await autoOf(stub)).pause).toMatchObject({ blocked: 'unconfigured' });
  });

  it('evicted between checks (memory lost): the next instance’s run decides from storage and the chain alone, and restarts', async () => {
    let stub = await moneyPause();
    advance(EVM_RELAYER_AUTO_MIN_PAUSE_MS);
    refill();
    chain.answerAt = (e, m, p) => (e === 1 && m === 'eth_getTransactionCount' && p[1] === 'latest' ? { result: '0x1' } : undefined);
    await run(stub);
    expect((await autoOf(stub)).pause!.check).toMatchObject({ blocked: 'counts_moving', streak: 1 });
    stub = await crash(stub);
    chain.answerAt = undefined;
    await run(stub);
    expect(await halted(stub)).toBeNull();
    expect((await evmRelayerStaffStatus(stub)).staffLog.filter((e) => e.auto)).toHaveLength(1);
  });

  it('a blocker seen on two runs in a row says so (streak 2); a changed one starts again at 1', async () => {
    const stub = await moneyPause();
    advance(EVM_RELAYER_AUTO_MIN_PAUSE_MS);
    refill();
    chain.modes[1] = 'down';
    await run(stub);
    expect((await autoOf(stub)).pause!.check).toMatchObject({ blocked: 'second_endpoint_unavailable', streak: 1 });
    await run(stub);
    expect((await autoOf(stub)).pause!.check).toMatchObject({ blocked: 'second_endpoint_unavailable', streak: 2 });
    chain.modes[1] = 'up';
    chain.answerAt = (e, m) => (e === 1 && m === 'eth_getBalance' ? { result: '0x1' } : undefined);
    await run(stub);
    expect((await autoOf(stub)).pause!.check).toMatchObject({ blocked: 'second_endpoint_disagrees', streak: 1 });
  });

  it('for 10 minutes after a restart by itself it runs every 15–60 s, records or not; then as before (hourly with nothing)', async () => {
    const stub = await moneyPause();
    advance(EVM_RELAYER_AUTO_MIN_PAUSE_MS);
    refill();
    await run(stub);
    expect(await halted(stub)).toBeNull();
    const at = now;
    chain.mine(RELAYER);
    while (now - at < EVM_RELAYER_MONEY_FAST_MS - 60_000) {
      now = (await stored(stub)).alarm!;
      await run(stub);
      const gap = (await stored(stub)).alarm! - now;
      expect(gap).toBeGreaterThanOrEqual(EVM_RELAYER_ALARM_MS);
      expect(gap).toBeLessThanOrEqual(EVM_RELAYER_MONEY_CHECK_MS);
    }
    expect((await stored(stub)).recs).toEqual([]);
    now = at + EVM_RELAYER_MONEY_FAST_MS + 1_000;
    await run(stub);
    expect((await stored(stub)).alarm! - now).toBe(EVM_RELAYER_IDLE_CHECK_MS);
  });

  it('at send, a relayer-side refusal of the batch still sends its cancel at once (D851 item 2)', async () => {
    const stub = await fresh();
    chain.onSend = (tx) => (tx.gas > 21_000n ? broke() : undefined);
    await stub.send(request());
    expect(chain.broadcasts.filter((b) => b.tx.gas === 21_000n && b.outcome === 'accepted')).toHaveLength(1);
    expect(chain.pooled(RELAYER, 0)?.gas).toBe(21_000n);
  });
});

describe('D890 review: the second endpoint is another provider outside local* envs', () => {
  const base = { chainId: 84532, rpc: 'https://sepolia.base.org', rpcFallback: 'https://base-sepolia-rpc.publicnode.com' };
  it('the keyed read endpoint, then rpcFallback of another provider, else rpc; one of the same provider is skipped; local* envs take the first other', async () => {
    const { sponsorSecondEndpoint, sponsorProviderOf } = await import('../src/evm/sponsor-chain.ts');
    const keyed = { ENV_NAME: 'sandbox-dev', EVM_SPONSOR_RPC_84532: 'https://base-sepolia.g.alchemy.com/v2/k' };
    expect(sponsorSecondEndpoint(keyed, base)).toBe('https://base-sepolia-rpc.publicnode.com');
    expect(sponsorSecondEndpoint(keyed, { ...base, rpcFallback: 'https://eth-sepolia.g.alchemy.com' })).toBe('https://sepolia.base.org');
    expect(sponsorSecondEndpoint(keyed, { ...base, rpc: 'https://x.alchemy.com', rpcFallback: 'https://y.alchemy.com' })).toBeNull();
    expect(sponsorSecondEndpoint({ ENV_NAME: 'sandbox-dev' }, { ...base, rpcFallback: 'https://rpc2.base.org' })).toBeNull();
    expect(sponsorSecondEndpoint({ ENV_NAME: 'local-dev' }, { chainId: 31337, rpc: 'http://127.0.0.1:8545', rpcFallback: 'http://localhost:8545' })).toBe('http://localhost:8545');
    expect(sponsorProviderOf('https://base-sepolia.g.alchemy.com/v2/k')).toBe('alchemy.com');
  });
});
