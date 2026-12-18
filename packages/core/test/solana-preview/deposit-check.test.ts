// The deposit check's rule for Sodax deposits on Solana (the second gate; solana-preview/deposit-check.ts and the
// source's depositCheck; no caller yet). Its base: what PublicNode and the Solana Foundation really answered for three
// recorded deposits re-made with an amount of 1 (sodax-solana-gate-runs.json: recorded read-only through this code,
// unsigned, nothing sent), replayed here by scripted transports. Then the M6 plan's hostile cases for gate 2, each a
// mutation of a real answer with its exact verdict. Nothing here touches a network.
import { sha256 } from '@noble/hashes/sha2';
import { base58 } from '@scure/base';
import { describe, expect, it } from 'vitest';
import { base64Decode, toHex } from '../../src/bytes.ts';
import { decodeSolanaMessage, decodeSolanaTransaction } from '../../src/solana/codec.ts';
import { sodaxSolanaHubMessage, sodaxSolanaNativeToken } from '../../src/solana/sodax.ts';
import { type SodaxSolanaExpected, readSodaxSolanaDeposit, sodaxNetworkById } from '../../src/sodax-deposit.ts';
import { REVIEWED_SODAX_LISTING } from '../../src/sodax-hub-assets.ts';
import type { SodaxSolanaNetwork } from '../../src/sodax-networks.ts';
import { SOLANA_MAINNET_GENESIS_HASH } from '../../src/solana/codec.ts';
import {
  SODAX_SOLANA_SEND_MESSAGE_DISCRIMINATOR_HEX,
  type SolanaDepositCheck,
  type SolanaDepositCheckRequest,
  type SolanaDepositProviderRead,
  agreeDepositReads,
  depositVerdict,
  parseDepositSimulation,
  parseInnerInstruction,
  sameDepositCheck,
  sodaxSolanaSendMessageData,
  solanaDepositCheckHolds,
  solanaDepositKeys,
  solanaDepositWatched,
} from '../../src/solana-preview/deposit-check.ts';
import { parseAccounts } from '../../src/solana-preview/parse.ts';
import { solanaTestRunSource } from '../../src/solana-preview/source.ts';
import REAL from '../fixtures/sodax-solana-deposits.json' with { type: 'json' };
import RUNS from '../fixtures/sodax-solana-gate-runs.json' with { type: 'json' };
import { type Answer, scripted } from './fixtures.ts';

const SOLANA = sodaxNetworkById('solana') as SodaxSolanaNetwork;
const MAINNET = SOLANA_MAINNET_GENESIS_HASH;
const OTHER = 'GQfGhEZAygXHyvqKG5D8nCyJAzEcSvxezp8w8zcdBHL2';
const PUBLICNODE = 'https://solana-rpc.publicnode.com';
const FOUNDATION = 'https://api.mainnet-beta.solana.com';
const CUSTOM_1 = { InstructionError: [2, { Custom: 1 }] };

/**
 * What the run must show for a recorded message, built from its own bytes as the reader builds it (its seats, the
 * signed `to` and hash, the row's hub): the same as readSodaxSolanaDeposit's `solana` for that message.
 */
function expectedOf(message: string): SodaxSolanaExpected {
  const m = decodeSolanaMessage(base64Decode(message));
  const keys = m.accountKeys.map((k) => base58.encode(k));
  const seat = m.instructions[2]!.accounts.map((i) => keys[i]!);
  const d = Buffer.from(m.instructions[2]!.data);
  const native = seat[3] !== SOLANA.assetManager.program;
  return {
    signer: keys[0]!,
    vault: native ? seat[3]! : seat[4]!,
    tokenAccount: native ? null : seat[5]!,
    mint: native ? null : seat[7]!,
    connection: SOLANA.connection.program,
    hubChainId: 146,
    hubAssetManager: SOLANA.hub.assetManager,
    hubMessage: `0x${toHex(sodaxSolanaHubMessage({ token: native ? sodaxSolanaNativeToken() : base58.decode(seat[7]!), from: m.accountKeys[0]!, to: Uint8Array.from(d.subarray(20, 40)), amount: d.readBigUInt64LE(8), hash: Uint8Array.from(d.subarray(44, 76)) }))}`,
  };
}
type Case = (typeof RUNS.deposits)[number] & { readonly expected: SodaxSolanaExpected };
const withExpected = (c: (typeof RUNS.deposits)[number]): Case => ({ ...c, expected: expectedOf(c.message) });
const DEPOSITS: readonly Case[] = RUNS.deposits.map(withExpected);
const CASE = { sol: DEPOSITS[0]!, sol2: DEPOSITS[1]!, usdc: DEPOSITS[2]! };
const requestOf = (c: Case, o: Partial<SolanaDepositCheckRequest> = {}): SolanaDepositCheckRequest => ({
  expected: c.expected,
  amount: BigInt(c.amount),
  maxFee: BigInt(c.maxFee),
  messageBytes: base64Decode(c.message),
  ...o,
});
const keysOf = (c: Case): string[] => decodeSolanaMessage(base64Decode(c.message)).accountKeys.map((k) => base58.encode(k));
/** A provider's recorded `result` for a method. */
const recorded = (c: Case, provider: string, method: string): any => structuredClone(JSON.parse(c.twoProviders.find((e) => e.provider === provider && (e.request as { method: string }).method === method)!.answer).result);
/** A provider's answers for the source, from the recording, with its simulateTransaction result changed by `f`. */
function answers(c: Case, provider: string, f: (v: any) => void = () => undefined): Record<string, Answer[]> {
  const sim = recorded(c, provider, 'simulateTransaction');
  f(sim.value);
  return { getGenesisHash: [{ result: recorded(c, provider, 'getGenesisHash') }], getMultipleAccounts: [{ result: recorded(c, provider, 'getMultipleAccounts') }], simulateTransaction: [{ result: sim }] };
}
/** One provider's reading, parsed from the recording as the source parses it, its run changed by `f`. */
function reading(c: Case, provider: string, f: (v: any) => void = () => undefined): SolanaDepositProviderRead {
  const watched = solanaDepositWatched(requestOf(c).expected).length;
  const before = parseAccounts(recorded(c, provider, 'getMultipleAccounts'), watched);
  const raw = recorded(c, provider, 'simulateTransaction');
  f(raw.value);
  try {
    const sim = parseDepositSimulation(raw, watched, keysOf(c), 3);
    return { kind: 'read', beforeSlot: before.slot, slot: sim.slot, before: before.accounts, simulation: sim.simulation };
  } catch (e) {
    return { kind: 'unavailable', why: (e as { why: 'malformed' }).why };
  }
}
/** The verdict of one provider's (PublicNode's) reading of `c`, its run changed by `f`. */
const verdict = (c: Case, f: (v: any) => void = () => undefined) => {
  const r = reading(c, PUBLICNODE, f);
  return r.kind === 'read' ? depositVerdict(requestOf(c), keysOf(c), r) : r;
};
/** Both providers' readings, each changed by its own `f`, agreed (as on the retry: any difference is "disagree"). */
const agreed = (c: Case, fa: (v: any) => void = () => undefined, fb: (v: any) => void = () => undefined, retried = false) => agreeDepositReads(requestOf(c), keysOf(c), reading(c, PUBLICNODE, fa), reading(c, FOUNDATION, fb), retried);

function setup(a: Record<string, Answer[]>, b: Record<string, Answer[]> = a, network: 'mainnet' | 'devnet' = 'mainnet') {
  let t = 0;
  const now = () => t;
  const ta = scripted(PUBLICNODE, a, now);
  const tb = scripted(FOUNDATION, b, now);
  const sleep = async (ms: number, signal: AbortSignal) => {
    if (signal.aborted) throw new Error('aborted');
    t += ms;
  };
  return { ta, tb, source: solanaTestRunSource({ endpoints: [ta, tb], now, sleep, network }) };
}
function setupOne(a: Record<string, Answer[]>) {
  let t = 0;
  const ta = scripted(PUBLICNODE, a, () => t);
  return { ta, source: solanaTestRunSource({ endpoints: [ta], oneProvider: true, network: 'mainnet', now: () => t, sleep: async (ms) => void (t += ms) }) };
}
const live = () => new AbortController().signal;

// ---- mutations of a run's `value` (the wire form a provider sends) ----

const accountData = (a: { data: [string, string] }): Buffer => Buffer.from(a.data[0], 'base64');
const setData = (a: { data: [string, string]; space?: number }, d: Buffer) => {
  a.data = [d.toString('base64'), 'base64'];
  a.space = d.length;
};
const inner = (v: any): any[] => v.innerInstructions[0].instructions;
const sendOf = (v: any): any => inner(v)[1];
/** `send_message`'s data for `c` with the hub message's fields (or the frame's hub) changed. */
function frame(c: Case, o: Partial<{ hubChainId: number; hubAssetManager: string; token: Uint8Array; from: Uint8Array; to: Uint8Array; amount: bigint; hash: Uint8Array }> = {}): string {
  const m = decodeSolanaMessage(base64Decode(c.message));
  const d = Buffer.from(m.instructions[2]!.data);
  const e = c.expected;
  const msg = sodaxSolanaHubMessage({
    token: o.token ?? (e.mint === null ? sodaxSolanaNativeToken() : base58.decode(e.mint)),
    from: o.from ?? base58.decode(e.signer),
    to: o.to ?? Uint8Array.from(d.subarray(20, 40)),
    amount: o.amount ?? BigInt(c.amount),
    hash: o.hash ?? Uint8Array.from(d.subarray(44, 76)),
  });
  return base58.encode(sodaxSolanaSendMessageData(o.hubChainId ?? 146, o.hubAssetManager ?? e.hubAssetManager, msg));
}

const EXACT = (fee: bigint): SolanaDepositCheck => ({ kind: 'exact', fee });
const NOT = { kind: 'not_exact' };

describe('the providers answer with inner instructions (the probe, replayed)', () => {
  it('both providers gave inner instructions for each run: the transfer parsed, `send_message` as its accounts and data', () => {
    for (const c of DEPOSITS) {
      for (const p of [PUBLICNODE, FOUNDATION]) {
        const v = recorded(c, p, 'simulateTransaction').value;
        expect(v.err, `${c.signature} ${p}`).toBeNull();
        expect(v.innerInstructions).toHaveLength(1);
        expect(v.innerInstructions[0].index).toBe(2);
        expect(inner(v)).toHaveLength(2);
        expect(Object.keys(inner(v)[0]).sort()).toEqual(['parsed', 'program', 'programId', 'stackHeight']);
        expect(Object.keys(inner(v)[1]).sort()).toEqual(['accounts', 'data', 'programId', 'stackHeight']);
        expect(sendOf(v).data).toBe(frame(c));
      }
    }
  });

  it('two providers: exact, with the fee the run charged (the priority fee included)', async () => {
    expect(await setup(answers(CASE.sol, PUBLICNODE), answers(CASE.sol, FOUNDATION)).source.depositCheck(requestOf(CASE.sol), live())).toEqual(EXACT(5_000n));
    expect(await setup(answers(CASE.sol2, PUBLICNODE), answers(CASE.sol2, FOUNDATION)).source.depositCheck(requestOf(CASE.sol2), live())).toEqual(EXACT(5_000n));
    expect(await setup(answers(CASE.usdc, PUBLICNODE), answers(CASE.usdc, FOUNDATION)).source.depositCheck(requestOf(CASE.usdc), live())).toEqual(EXACT(145_000n));
    expect(CASE.usdc.maxFee).toBe('145000');
  });

  it('one provider under the staff demo’s switch: its reading stands on both sides', async () => {
    for (const c of DEPOSITS) expect(await setupOne(answers(c, PUBLICNODE)).source.depositCheck(requestOf(c), live()), c.signature).toEqual(EXACT(BigInt(c.maxFee)));
  });

  it('what each provider is asked: genesis, the watched accounts, then the unsigned run with the same accounts back and its inner instructions', async () => {
    const { ta, tb, source } = setup(answers(CASE.usdc, PUBLICNODE), answers(CASE.usdc, FOUNDATION));
    await source.depositCheck(requestOf(CASE.usdc), live());
    const e = CASE.usdc.expected;
    for (const t of [ta, tb]) {
      expect(t.calls.map((x) => x.method)).toEqual(['getGenesisHash', 'getMultipleAccounts', 'simulateTransaction']);
      expect(t.calls[1]?.params).toEqual([[e.signer, e.vault, e.tokenAccount], { commitment: 'confirmed', encoding: 'base64' }]);
      const [wire, opts] = t.calls[2]?.params as [string, Record<string, unknown>];
      expect(Buffer.from(wire, 'base64')).toEqual(Buffer.from([1, ...new Uint8Array(64), ...base64Decode(CASE.usdc.message)]));
      expect(opts).toMatchObject({ encoding: 'base64', innerInstructions: true, sigVerify: false, replaceRecentBlockhash: false, commitment: 'confirmed', accounts: { encoding: 'base64', addresses: [e.signer, e.vault, e.tokenAccount] } });
    }
    // The recording asked the same.
    const rec = CASE.usdc.twoProviders.find((x) => (x.request as { method: string }).method === 'simulateTransaction')!.request as unknown as { params: [string, Record<string, unknown>] };
    expect(rec.params[1]).toMatchObject({ innerInstructions: true, sigVerify: false, replaceRecentBlockhash: false });
    expect(solanaDepositWatched(requestOf(CASE.sol).expected)).toEqual([CASE.sol.expected.signer, CASE.sol.expected.vault]);
  });
});

describe('the frame', () => {
  it('`send_message`’s discriminator is Anchor’s for it, and every recorded deposit’s inner call is exactly the frame of its hub message', () => {
    expect(toHex(sha256(new TextEncoder().encode('global:send_message')).subarray(0, 8))).toBe(SODAX_SOLANA_SEND_MESSAGE_DISCRIMINATOR_HEX);
    let n = 0;
    for (const t of REAL.transactions) {
      // The one non-SDK deposit (no hash) has no hub record to pair with.
      if (t.hub === null || t.hub === undefined) {
        expect(t.signature.startsWith('4km3KgyB'), t.signature).toBe(true);
        continue;
      }
      const send = t.innerInstructions[0]!.instructions[1]!;
      expect(send.program).toBe(SOLANA.connection.program);
      expect(send.accounts.slice(1)).toEqual([SOLANA.authority, '11111111111111111111111111111111', SOLANA.connection.config]);
      expect(toHex(sodaxSolanaSendMessageData(146, SOLANA.hub.assetManager, Buffer.from(t.hub!.message, 'hex'))), t.signature).toBe(send.data);
      n++;
    }
    expect(n).toBe(REAL.transactions.length - 1);
  });
});

describe('the request is read again from the bytes', () => {
  const SOL_REAL = REAL.transactions.find((t) => t.signature.startsWith('fFCGe4g5'))!;
  const solReading = () => {
    const m = decodeSolanaTransaction(base64Decode(SOL_REAL.transaction)).message;
    const signer = base58.encode(m.accountKeys[0]!);
    return { m, r: readSodaxSolanaDeposit(m, MAINNET, signer, { listing: REVIEWED_SODAX_LISTING, receivers: 'shown', fees: 'read', nowMs: Date.parse(SOL_REAL.time), data: Buffer.from(SOL_REAL.details!, 'hex') }) };
  };

  it('the reviewed reading’s facts are the request: its `solana`, amount and `maxFee` over its own bytes', () => {
    const { m, r } = solReading();
    if (r.kind !== 'swap') throw new Error(r.kind);
    const bytes = base64Decode(SOL_REAL.transaction).subarray(65);
    expect(solanaDepositKeys({ expected: r.solana, amount: r.amount, maxFee: r.maxFee, messageBytes: bytes }, m)).toEqual(m.accountKeys.map((k) => base58.encode(k)));
    // The test's own builder of what a run must show is the reader's, for this real deposit.
    expect(expectedOf(Buffer.from(bytes).toString('base64'))).toEqual(r.solana);
  });

  it('a signer other than key 0, even with a hub message built for it: null', () => {
    const c = CASE.sol;
    const e = c.expected;
    const m = decodeSolanaMessage(base64Decode(c.message));
    const d = Buffer.from(m.instructions[2]!.data);
    const hubMessage = `0x${toHex(sodaxSolanaHubMessage({ token: sodaxSolanaNativeToken(), from: base58.decode(OTHER), to: Uint8Array.from(d.subarray(20, 40)), amount: 1n, hash: Uint8Array.from(d.subarray(44, 76)) }))}`;
    expect(solanaDepositKeys(requestOf(c), m)).toEqual(keysOf(c));
    expect(solanaDepositKeys(requestOf(c, { expected: { ...e, signer: OTHER, hubMessage } }), m)).toBeNull();
  });

  it('a lookup table, or the signer read-only: null, and nothing asked', async () => {
    for (const c of [CASE.sol, CASE.usdc]) {
      const bytes = base64Decode(c.message);
      // The v0 message's last byte is its count of lookup tables (0): one table with no indexes instead.
      expect(bytes[bytes.length - 1]).toBe(0);
      const withTable = Uint8Array.from([...bytes.subarray(0, bytes.length - 1), 1, ...base58.decode(OTHER), 0, 0]);
      expect(decodeSolanaMessage(withTable).lookupTables, c.signature).toBe(1);
      expect(solanaDepositKeys(requestOf(c, { messageBytes: withTable }), decodeSolanaMessage(withTable)), c.signature).toBeNull();
      // The header's read-only signed count (byte 2 after the v0 prefix) set to 1: the decoder refuses a read-only fee
      // payer already, and the rule refuses such a message too (given one decoded some other way).
      expect(bytes[0]).toBe(0x80);
      const readonlySigner = Uint8Array.from(bytes);
      readonlySigner[2] = 1;
      expect(() => decodeSolanaMessage(readonlySigner)).toThrow(/fee payer must be writable/u);
      const m = structuredClone(decodeSolanaMessage(bytes)) as { header: { numReadonlySigned: number } };
      m.header.numReadonlySigned = 1;
      expect(solanaDepositKeys(requestOf(c), m as never), c.signature).toBeNull();
      const { ta, source } = setup(answers(c, PUBLICNODE));
      for (const messageBytes of [withTable, readonlySigner]) expect(await source.depositCheck(requestOf(c, { messageBytes }), live())).toEqual({ kind: 'unavailable', why: 'unsupported' });
      expect(ta.calls).toEqual([]);
    }
  });

  it('a vault other than the row’s, or a token account other than the signer’s own, even one of the message’s keys: null', () => {
    const m = (c: Case) => decodeSolanaMessage(base64Decode(c.message));
    // The config is one of every deposit's keys: "among the keys" alone would take it.
    expect(keysOf(CASE.sol)).toContain(SOLANA.config);
    expect(keysOf(CASE.usdc)).toContain(SOLANA.config);
    expect(solanaDepositKeys(requestOf(CASE.sol, { expected: { ...CASE.sol.expected, vault: SOLANA.config } }), m(CASE.sol))).toBeNull();
    expect(solanaDepositKeys(requestOf(CASE.usdc, { expected: { ...CASE.usdc.expected, vault: SOLANA.config } }), m(CASE.usdc))).toBeNull();
    // The SOL vault for a token deposit, the USDC vault for a SOL one.
    expect(solanaDepositKeys(requestOf(CASE.usdc, { expected: { ...CASE.usdc.expected, vault: SOLANA.nativeVault } }), m(CASE.usdc))).toBeNull();
    expect(solanaDepositKeys(requestOf(CASE.sol, { expected: { ...CASE.sol.expected, vault: CASE.usdc.expected.vault } }), m(CASE.sol))).toBeNull();
    expect(solanaDepositKeys(requestOf(CASE.usdc, { expected: { ...CASE.usdc.expected, tokenAccount: SOLANA.config } }), m(CASE.usdc))).toBeNull();
    expect(solanaDepositKeys(requestOf(CASE.usdc, { expected: { ...CASE.usdc.expected, tokenAccount: CASE.usdc.expected.vault } }), m(CASE.usdc))).toBeNull();
    expect(solanaDepositKeys(requestOf(CASE.usdc), m(CASE.usdc))).toEqual(keysOf(CASE.usdc));
  });

  it('facts other than the bytes’: nothing asked, unavailable', async () => {
    const c = CASE.usdc;
    const e = c.expected;
    const { ta, source } = setup(answers(c, PUBLICNODE));
    const bad: [string, SolanaDepositCheckRequest][] = [
      ['amount', requestOf(c, { amount: 2n })],
      ['maxFee', requestOf(c, { maxFee: BigInt(c.maxFee) + 1n })],
      ['signer', requestOf(c, { expected: { ...e, signer: OTHER } as never })],
      ['vault', requestOf(c, { expected: { ...e, vault: OTHER } as never })],
      ['token account', requestOf(c, { expected: { ...e, tokenAccount: OTHER } as never })],
      ['no token account', requestOf(c, { expected: { ...e, tokenAccount: null } as never })],
      ['hub message', requestOf(c, { expected: { ...e, hubMessage: `0x${toHex(sodaxSolanaHubMessage({ token: base58.decode(e.mint!), from: base58.decode(e.signer), to: new Uint8Array(20), amount: 1n, hash: new Uint8Array(32) }))}` } as never })],
      ['connection', requestOf(c, { expected: { ...e, connection: OTHER } as never })],
      ['hub chain', requestOf(c, { expected: { ...e, hubChainId: 147 } as never })],
      ['hub asset manager', requestOf(c, { expected: { ...e, hubAssetManager: '0x0000000000000000000000000000000000000001' } as never })],
      ['bytes', requestOf(c, { messageBytes: new Uint8Array([1, 2, 3]) })],
      ['another deposit’s bytes', requestOf(c, { messageBytes: base64Decode(CASE.sol.message) })],
    ];
    for (const [name, req] of bad) expect(await source.depositCheck(req, live()), name).toEqual({ kind: 'unavailable', why: 'unsupported' });
    expect(ta.calls).toEqual([]);
  });
});

describe('gate 2: what leaves', () => {
  it('one lamport more leaving the signer; one less', () => {
    for (const c of DEPOSITS) {
      expect(verdict(c, (v) => (v.accounts[0].lamports -= 1)), c.signature).toEqual(NOT);
      expect(verdict(c, (v) => (v.accounts[0].lamports += 1)), c.signature).toEqual(NOT);
    }
  });

  it('the fee above `maxFee` (the signer paying it); the fee given at `maxFee` and below are measured as given', () => {
    for (const c of DEPOSITS) {
      expect(verdict(c, (v) => {
        v.fee += 1;
        v.accounts[0].lamports -= 1;
      }), c.signature).toEqual(NOT);
      // A lower fee charged, and the signer paying exactly it: still exactly the deposit.
      expect(verdict(c, (v) => {
        v.fee -= 1;
        v.accounts[0].lamports += 1;
      }), c.signature).toEqual({ kind: 'exact', fee: BigInt(c.maxFee) - 1n });
      // No fee given: the signer must pay exactly `maxFee`.
      expect(verdict(c, (v) => delete v.fee), c.signature).toEqual({ kind: 'exact', fee: BigInt(c.maxFee) });
    }
  });

  it('the vault up by one more or one less than the amount', () => {
    expect(verdict(CASE.sol, (v) => (v.accounts[1].lamports += 1))).toEqual(NOT);
    expect(verdict(CASE.sol, (v) => (v.accounts[1].lamports -= 1))).toEqual(NOT);
    const vaultAmount = (d: number) => (v: any) => {
      const b = accountData(v.accounts[1]);
      b.writeBigUInt64LE(b.readBigUInt64LE(64) + BigInt(d), 64);
      setData(v.accounts[1], b);
    };
    expect(verdict(CASE.usdc, vaultAmount(1))).toEqual(NOT);
    expect(verdict(CASE.usdc, vaultAmount(-1))).toEqual(NOT);
    expect(verdict(CASE.usdc, (v) => (v.accounts[1].lamports += 1))).toEqual(NOT);
    expect(verdict(CASE.usdc, (v) => (v.accounts[1] = null))).toEqual(NOT);
    expect(verdict(CASE.sol, (v) => (v.accounts[1].owner = OTHER))).toEqual(NOT);
  });

  it('the SOL vault’s bytes, owner or flag not as before', () => {
    expect(verdict(CASE.sol, (v) => setData(v.accounts[1], Buffer.alloc(9, 7)))).toEqual(NOT);
    expect(verdict(CASE.sol, (v) => setData(v.accounts[1], Buffer.alloc(10)))).toEqual(NOT);
    expect(verdict(CASE.sol, (v) => (v.accounts[1].executable = true))).toEqual(NOT);
    // The read before differing from the run's after (the bytes, the flag), the run itself unchanged.
    const r = reading(CASE.sol, PUBLICNODE) as Extract<SolanaDepositProviderRead, { kind: 'read' }>;
    const vaultBefore = (f: (x: NonNullable<(typeof r.before)[number]>) => object) => ({ ...r, before: r.before.map((x, i) => (i === 1 && x ? { ...x, ...f(x) } : x)) });
    expect(depositVerdict(requestOf(CASE.sol), keysOf(CASE.sol), vaultBefore(() => ({ data: Buffer.alloc(9, 7).toString('base64') })))).toEqual(NOT);
    expect(depositVerdict(requestOf(CASE.sol), keysOf(CASE.sol), vaultBefore(() => ({ owner: OTHER })))).toEqual(NOT);
    expect(depositVerdict(requestOf(CASE.sol), keysOf(CASE.sol), vaultBefore(() => ({ executable: true })))).toEqual(NOT);
    expect(depositVerdict(requestOf(CASE.sol), keysOf(CASE.sol), vaultBefore((x) => ({ lamports: x.lamports + 1n })))).toEqual(EXACT(5_000n));
  });

  it('the signer’s account assigned to a program, or given data', () => {
    for (const c of DEPOSITS) {
      expect(verdict(c, (v) => (v.accounts[0].owner = SOLANA.assetManager.program)), c.signature).toEqual(NOT);
      expect(verdict(c, (v) => setData(v.accounts[0], Buffer.from([1]))), c.signature).toEqual(NOT);
      expect(verdict(c, (v) => (v.accounts[0].executable = true)), c.signature).toEqual(NOT);
      expect(verdict(c, (v) => (v.accounts[0] = null)), c.signature).toEqual(NOT);
    }
  });

  it('the token account’s delegate set, its owner changed, its close authority set, frozen, closed, its amount one off', () => {
    const at = (offset: number, bytes: Uint8Array) => (v: any) => {
      const b = accountData(v.accounts[2]);
      b.set(bytes, offset);
      setData(v.accounts[2], b);
    };
    const some = (key: string) => Uint8Array.from([1, 0, 0, 0, ...base58.decode(key)]);
    expect(verdict(CASE.usdc, at(72, some(OTHER)))).toEqual(NOT);
    expect(verdict(CASE.usdc, at(121, Uint8Array.of(1)))).toEqual(NOT);
    expect(verdict(CASE.usdc, at(32, base58.decode(OTHER)))).toEqual(NOT);
    expect(verdict(CASE.usdc, at(129, some(OTHER)))).toEqual(NOT);
    expect(verdict(CASE.usdc, at(108, Uint8Array.of(2)))).toEqual(NOT);
    expect(verdict(CASE.usdc, (v) => (v.accounts[2] = null))).toEqual(NOT);
    expect(verdict(CASE.usdc, (v) => (v.accounts[2].lamports -= 1))).toEqual(NOT);
    expect(verdict(CASE.usdc, (v) => (v.accounts[2].owner = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'))).toEqual(NOT);
    const amount = (d: number) => (v: any) => {
      const b = accountData(v.accounts[2]);
      b.writeBigUInt64LE(b.readBigUInt64LE(64) + BigInt(d), 64);
      setData(v.accounts[2], b);
    };
    expect(verdict(CASE.usdc, amount(1))).toEqual(NOT);
    expect(verdict(CASE.usdc, amount(-1))).toEqual(NOT);
  });
});

describe('gate 2: what the program calls', () => {
  it('a third inner instruction (before, between or after); the two in the other order; `send_message` missing; the transfer missing; none', () => {
    for (const c of DEPOSITS) {
      const extra = (where: number) => (v: any) => inner(v).splice(where, 0, structuredClone(inner(v)[0]));
      for (const w of [0, 1, 2]) expect(verdict(c, extra(w)), `${c.signature} ${w}`).toEqual(NOT);
      expect(verdict(c, (v) => inner(v).reverse()), c.signature).toEqual(NOT);
      expect(verdict(c, (v) => inner(v).splice(1, 1)), c.signature).toEqual(NOT);
      expect(verdict(c, (v) => inner(v).splice(0, 1)), c.signature).toEqual(NOT);
      expect(verdict(c, (v) => (v.innerInstructions = [])), c.signature).toEqual(NOT);
      // A second group (under another instruction), or the one group under another instruction.
      expect(verdict(c, (v) => v.innerInstructions.push({ index: 0, instructions: [] })), c.signature).toEqual(NOT);
      expect(verdict(c, (v) => (v.innerInstructions[0].index = 1)), c.signature).toEqual(NOT);
    }
  });

  it('the transfer to another account, from another, of another amount; a Token-2022 or multisig transfer; another instruction', () => {
    expect(verdict(CASE.sol, (v) => (inner(v)[0].parsed.info.destination = OTHER))).toEqual(NOT);
    expect(verdict(CASE.sol, (v) => (inner(v)[0].parsed.info.source = OTHER))).toEqual(NOT);
    expect(verdict(CASE.sol, (v) => (inner(v)[0].parsed.info.lamports = 2))).toEqual(NOT);
    expect(verdict(CASE.sol, (v) => (inner(v)[0].parsed.type = 'transferWithSeed'))).toEqual(NOT);
    expect(verdict(CASE.sol, (v) => (inner(v)[0].stackHeight = 3))).toEqual(NOT);
    expect(verdict(CASE.usdc, (v) => (inner(v)[0].parsed.info.destination = OTHER))).toEqual(NOT);
    expect(verdict(CASE.usdc, (v) => (inner(v)[0].parsed.info.source = OTHER))).toEqual(NOT);
    expect(verdict(CASE.usdc, (v) => (inner(v)[0].parsed.info.authority = OTHER))).toEqual(NOT);
    expect(verdict(CASE.usdc, (v) => (inner(v)[0].parsed.info.mint = OTHER))).toEqual(NOT);
    expect(verdict(CASE.usdc, (v) => (inner(v)[0].parsed.info.tokenAmount.amount = '2'))).toEqual(NOT);
    expect(verdict(CASE.usdc, (v) => (inner(v)[0].parsed.type = 'approve'))).toEqual(NOT);
    expect(verdict(CASE.usdc, (v) => (inner(v)[0].programId = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'))).toEqual(NOT);
    expect(verdict(CASE.usdc, (v) => {
      const i = inner(v)[0].parsed.info;
      i.multisigAuthority = i.authority;
      i.signers = [i.authority];
      delete i.authority;
    })).toEqual(NOT);
    // The SOL deposit's transfer as a Token transfer, and the other way round.
    expect(verdict(CASE.sol, (v) => (inner(v)[0] = structuredClone(inner(recorded(CASE.usdc, PUBLICNODE, 'simulateTransaction').value)[0])))).toEqual(NOT);
    expect(verdict(CASE.usdc, (v) => (inner(v)[0] = structuredClone(inner(recorded(CASE.sol, PUBLICNODE, 'simulateTransaction').value)[0])))).toEqual(NOT);
  });

  it('`send_message` with another hub chain, hub asset manager, `to`, amount, hash, `from` or token', () => {
    for (const c of DEPOSITS) {
      const cases: [string, string][] = [
        ['hub chain', frame(c, { hubChainId: 147 })],
        ['hub asset manager', frame(c, { hubAssetManager: '0x0000000000000000000000000000000000000001' })],
        ['to', frame(c, { to: new Uint8Array(20).fill(7) })],
        ['amount', frame(c, { amount: 2n })],
        ['hash', frame(c, { hash: new Uint8Array(32).fill(9) })],
        ['from', frame(c, { from: base58.decode(OTHER) })],
        ['token', frame(c, { token: c.expected.mint === null ? base58.decode(OTHER) : sodaxSolanaNativeToken() })],
      ];
      for (const [name, data] of cases) expect(verdict(c, (v) => (sendOf(v).data = data)), `${c.signature} ${name}`).toEqual(NOT);
    }
  });

  it('the whole frame: a byte off anywhere in it, a byte more or less, the discriminator of another call', () => {
    const c = CASE.sol;
    const good = base58.decode(frame(c));
    for (let at = 0; at < good.length; at++) {
      const d = Uint8Array.from(good);
      d[at] = d[at]! ^ 1;
      expect(verdict(c, (v) => (sendOf(v).data = base58.encode(d))), String(at)).toEqual(NOT);
    }
    expect(verdict(c, (v) => (sendOf(v).data = base58.encode(Uint8Array.from([...good, 0]))))).toEqual(NOT);
    expect(verdict(c, (v) => (sendOf(v).data = base58.encode(good.subarray(0, good.length - 1))))).toEqual(NOT);
    expect(verdict(c, (v) => (sendOf(v).data = base58.encode(Uint8Array.from([...good.subarray(0, 24), 0, 0, 0, 0, ...good.subarray(24)]))))).toEqual(NOT);
  });

  it('`send_message` on another program, with other accounts, or deeper in the call stack', () => {
    for (const c of DEPOSITS) {
      expect(verdict(c, (v) => (sendOf(v).programId = OTHER)), c.signature).toEqual(NOT);
      expect(verdict(c, (v) => (sendOf(v).programId = SOLANA.assetManager.program)), c.signature).toEqual(NOT);
      expect(verdict(c, (v) => (sendOf(v).accounts[0] = OTHER)), c.signature).toEqual(NOT);
      expect(verdict(c, (v) => (sendOf(v).accounts[3] = OTHER)), c.signature).toEqual(NOT);
      expect(verdict(c, (v) => sendOf(v).accounts.push(OTHER)), c.signature).toEqual(NOT);
      expect(verdict(c, (v) => sendOf(v).accounts.pop()), c.signature).toEqual(NOT);
      expect(verdict(c, (v) => (sendOf(v).stackHeight = 3)), c.signature).toEqual(NOT);
    }
  });

  it('a compiled inner instruction (by key index) is read the same: the real frame exact, another not', () => {
    const c = CASE.sol;
    const keys = keysOf(c);
    const compiled = (v: any) => {
      const s = sendOf(v);
      inner(v)[1] = { programIdIndex: keys.indexOf(s.programId), accounts: s.accounts.map((a: string) => keys.indexOf(a)), data: s.data, stackHeight: 2 };
    };
    expect(verdict(c, compiled)).toEqual(EXACT(5_000n));
    expect(verdict(c, (v) => {
      compiled(v);
      sendOf(v).programIdIndex = keys.indexOf(SOLANA.assetManager.program);
    })).toEqual(NOT);
    expect(() => parseInnerInstruction({ programIdIndex: 0, accounts: [99], data: '' }, keys)).toThrow();
  });
});

describe('gate 2: can’t check, would fail, and two providers', () => {
  it('no inner instructions in the answer: couldn’t check (never exact)', async () => {
    for (const drop of [(v: any) => delete v.innerInstructions, (v: any) => (v.innerInstructions = null)]) {
      expect(reading(CASE.sol, PUBLICNODE, drop)).toEqual({ kind: 'unavailable', why: 'unsupported' });
      const { source } = setup(answers(CASE.sol, PUBLICNODE, drop), answers(CASE.sol, FOUNDATION));
      expect(await source.depositCheck(requestOf(CASE.sol), live())).toEqual({ kind: 'unavailable', why: 'unsupported' });
    }
  });

  it('no start state (preBalances, preTokenBalances), or inner instructions out of shape: couldn’t check', () => {
    const cases: [string, (v: any) => void, string][] = [
      ['no preBalances', (v) => delete v.preBalances, 'unsupported'],
      ['no preTokenBalances', (v) => (v.preTokenBalances = null), 'unsupported'],
      ['a group with a field more', (v) => (v.innerInstructions[0].extra = 1), 'malformed'],
      ['a group under no instruction', (v) => (v.innerInstructions[0].index = 3), 'malformed'],
      ['a parsed instruction with a field more', (v) => (inner(v)[0].extra = 1), 'malformed'],
      ['a call with a field more', (v) => (sendOf(v).extra = 1), 'malformed'],
      ['data not base58', (v) => (sendOf(v).data = '0OIl'), 'malformed'],
      ['an account not an address', (v) => (sendOf(v).accounts[1] = 'x'), 'malformed'],
      ['lamports not exact', (v) => (inner(v)[0].parsed.info.lamports = 2 ** 53), 'malformed'],
      ['a stack height of 0', (v) => (inner(v)[0].stackHeight = 0), 'malformed'],
      ['not a list', (v) => (v.innerInstructions = {}), 'malformed'],
    ];
    for (const [name, f, why] of cases) expect(reading(CASE.sol, PUBLICNODE, f), name).toEqual({ kind: 'unavailable', why });
    // The token balances: another entry, or one naming another mint or owner.
    expect(verdict(CASE.usdc, (v) => (v.preTokenBalances[0].owner = OTHER))).toEqual({ kind: 'cannot', why: 'malformed' });
    expect(verdict(CASE.usdc, (v) => v.preTokenBalances.pop())).toEqual({ kind: 'cannot', why: 'malformed' });
    expect(verdict(CASE.sol, (v) => v.preTokenBalances.push({ accountIndex: 2, mint: OTHER, owner: OTHER, uiTokenAmount: { amount: '1' } }))).toEqual({ kind: 'cannot', why: 'malformed' });
  });

  it('would fail: `would_fail` with the error, whatever inner instructions came before the failure', async () => {
    const fail = (v: any) => {
      v.err = CUSTOM_1;
      v.accounts = null;
      inner(v).splice(1, 1);
    };
    expect(verdict(CASE.usdc, fail)).toEqual({ kind: 'would_fail', err: '{"InstructionError":[2,{"Custom":1}]}' });
    const { source } = setup(answers(CASE.usdc, PUBLICNODE, fail), answers(CASE.usdc, FOUNDATION, fail));
    expect(await source.depositCheck(requestOf(CASE.usdc), live())).toEqual({ kind: 'would_fail', err: '{"InstructionError":[2,{"Custom":1}]}' });
  });

  it('two providers that disagree (a non-demo build): asked once more, then `disagree`', async () => {
    const off = (v: any) => (v.accounts[0].lamports -= 1);
    expect(agreed(CASE.sol, undefined, off)).toMatchObject({ kind: 'retry' });
    expect(agreed(CASE.sol, undefined, off, true)).toEqual({ kind: 'disagree' });
    const { ta, source } = setup(answers(CASE.sol, PUBLICNODE), answers(CASE.sol, FOUNDATION, off));
    expect(await source.depositCheck(requestOf(CASE.sol), live())).toEqual({ kind: 'disagree' });
    expect(ta.calls.filter((c) => c.method === 'simulateTransaction')).toHaveLength(2);
    // One fails, the other doesn't; both fail with different errors (would fail, no error kept).
    expect(agreed(CASE.sol, (v) => ((v.err = CUSTOM_1), (v.accounts = null)), undefined, true)).toEqual({ kind: 'disagree' });
    expect(agreed(CASE.sol, (v) => ((v.err = CUSTOM_1), (v.accounts = null)), (v) => ((v.err = 'AccountNotFound'), (v.accounts = null)), true)).toEqual({ kind: 'would_fail' });
    // Both exact, at different fees.
    expect(agreed(CASE.sol, (v) => ((v.fee -= 1), (v.accounts[0].lamports += 1)), undefined, true)).toEqual({ kind: 'disagree' });
  });

  it('two providers each exact on its own at different fees, reading the signer’s accounts the same: asked once more, then `disagree`', () => {
    for (const c of [CASE.sol, CASE.usdc]) {
      const req = requestOf(c);
      const keys = keysOf(c);
      const a = reading(c, PUBLICNODE);
      // The second ran from a start one lamport lower and charged one lamport less: the signer ends the same.
      const cheaper = reading(c, FOUNDATION, (v) => ((v.preBalances[0] -= 1), (v.fee -= 1)));
      expect(cheaper.kind === 'read' && depositVerdict(req, keys, cheaper), c.signature).toEqual(EXACT(BigInt(c.maxFee) - 1n));
      expect(agreeDepositReads(req, keys, a, cheaper, false), c.signature).toMatchObject({ kind: 'retry' });
      expect(agreeDepositReads(req, keys, a, cheaper, true), c.signature).toEqual({ kind: 'disagree' });
    }
  });

  it('two providers each exact on its own, reading the signer’s own accounts differently (before, or after): asked once more, then `disagree`', () => {
    for (const c of [CASE.sol, CASE.usdc]) {
      const req = requestOf(c);
      const keys = keysOf(c);
      const a = reading(c, PUBLICNODE);
      // After: the second ran from a start 10 lamports higher (still exactly the deposit, measured from its own start).
      const later = reading(c, FOUNDATION, (v) => ((v.preBalances[0] += 10), (v.accounts[0].lamports += 10)));
      expect(later.kind === 'read' && depositVerdict(req, keys, later), c.signature).toEqual(EXACT(BigInt(c.maxFee)));
      expect(agreeDepositReads(req, keys, a, later, false), c.signature).toMatchObject({ kind: 'retry' });
      expect(agreeDepositReads(req, keys, a, later, true), c.signature).toEqual({ kind: 'disagree' });
      // Before: the second read the signer with 10 lamports more.
      const b = reading(c, FOUNDATION) as Extract<SolanaDepositProviderRead, { kind: 'read' }>;
      const moved = { ...b, before: b.before.map((x, i) => (i === 0 && x ? { ...x, lamports: x.lamports + 10n } : x)) };
      expect(depositVerdict(req, keys, moved), c.signature).toEqual(EXACT(BigInt(c.maxFee)));
      expect(agreeDepositReads(req, keys, a, moved, true), c.signature).toEqual({ kind: 'disagree' });
      expect(agreeDepositReads(req, keys, a, b, true), c.signature).toEqual(EXACT(BigInt(c.maxFee)));
    }
  });

  it('one provider unavailable: unavailable, never the other’s answer alone', async () => {
    const cases: [Record<string, Answer[]>, string][] = [
      [{ ...answers(CASE.sol, FOUNDATION), getGenesisHash: [{ result: 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG' }] }, 'chain'],
      [{ ...answers(CASE.sol, FOUNDATION), simulateTransaction: [{ http: 429 }] }, 'refused'],
      [{ ...answers(CASE.sol, FOUNDATION), simulateTransaction: [{ tooLarge: true }] }, 'too_large'],
      [{ ...answers(CASE.sol, FOUNDATION), simulateTransaction: [{ text: 'not json' }] }, 'malformed'],
      [{ ...answers(CASE.sol, FOUNDATION), getMultipleAccounts: [{ error: { code: -32016, message: 'min slot' } }] }, 'stale'],
    ];
    for (const [b, why] of cases) {
      const { source } = setup(answers(CASE.sol, PUBLICNODE), b);
      expect(await source.depositCheck(requestOf(CASE.sol), live()), why).toEqual({ kind: 'unavailable', why });
    }
    expect(agreeDepositReads(requestOf(CASE.sol), keysOf(CASE.sol), reading(CASE.sol, PUBLICNODE), { kind: 'unavailable', why: 'timeout' }, false)).toEqual({ kind: 'unavailable', why: 'timeout' });
    expect(agreeDepositReads(requestOf(CASE.sol), keysOf(CASE.sol), { kind: 'unavailable', why: 'network' }, reading(CASE.sol, PUBLICNODE), false)).toEqual({ kind: 'unavailable', why: 'network' });
  });

  it('an abort: unavailable (timeout)', async () => {
    const { source } = setup({ ...answers(CASE.sol, PUBLICNODE), simulateTransaction: [{ never: true }] });
    const ctrl = new AbortController();
    const p = source.depositCheck(requestOf(CASE.sol), ctrl.signal);
    await new Promise((r) => setTimeout(r, 0));
    ctrl.abort();
    expect(await p).toEqual({ kind: 'unavailable', why: 'timeout' });
  });

  it('one provider outside the demo switch: no source at all; a source for devnet has no deposit to check', async () => {
    const t = scripted(PUBLICNODE, answers(CASE.sol, PUBLICNODE));
    expect(() => solanaTestRunSource({ endpoints: [t], network: 'mainnet' })).toThrow(/one endpoint only/u);
    expect(() => solanaTestRunSource({ endpoints: [t], oneProvider: true, network: 'devnet' })).toThrow(/one endpoint only/u);
    const { ta, source } = setup(answers(CASE.sol, PUBLICNODE), answers(CASE.sol, FOUNDATION), 'devnet');
    expect(await source.depositCheck(requestOf(CASE.sol), live())).toEqual({ kind: 'unavailable', why: 'unsupported' });
    expect(ta.calls).toEqual([]);
  });

  it('slots too far apart: unavailable (stale)', () => {
    const a = reading(CASE.sol, PUBLICNODE) as Extract<SolanaDepositProviderRead, { kind: 'read' }>;
    expect(agreeDepositReads(requestOf(CASE.sol), keysOf(CASE.sol), a, { ...a, slot: a.slot + 33, beforeSlot: a.beforeSlot + 33 }, false)).toEqual({ kind: 'unavailable', why: 'stale' });
  });
});

describe('the re-check at Approve, and what Approve may do', () => {
  it('a stale result re-run: the press goes through only when the re-run says the same', () => {
    const same: [SolanaDepositCheck, SolanaDepositCheck][] = [
      [EXACT(5_000n), EXACT(5_000n)],
      [{ kind: 'not_exact' }, { kind: 'not_exact' }],
      [{ kind: 'would_fail', err: 'a' }, { kind: 'would_fail', err: 'b' }],
      [{ kind: 'disagree' }, { kind: 'disagree' }],
    ];
    for (const [a, b] of same) expect(sameDepositCheck(a, b), JSON.stringify([a, b], (_, v) => (typeof v === 'bigint' ? String(v) : v))).toBe(true);
    const differ: [SolanaDepositCheck, SolanaDepositCheck][] = [
      [EXACT(5_000n), EXACT(5_001n)],
      [EXACT(5_000n), { kind: 'not_exact' }],
      [EXACT(5_000n), { kind: 'would_fail' }],
      [EXACT(5_000n), { kind: 'disagree' }],
      [EXACT(5_000n), { kind: 'unavailable', why: 'network' }],
      [{ kind: 'would_fail' }, { kind: 'not_exact' }],
    ];
    for (const [a, b] of differ) {
      expect(sameDepositCheck(a, b)).toBe(false);
      expect(sameDepositCheck(b, a)).toBe(false);
    }
  });

  it('Approve is on only when exact: off while there is no result, and for would fail (unlike a token send), not exact, disagree and unavailable', () => {
    expect(solanaDepositCheckHolds(null)).toBe(true);
    expect(solanaDepositCheckHolds(EXACT(5_000n))).toBe(false);
    for (const k of [{ kind: 'would_fail' }, { kind: 'would_fail', err: '{"InstructionError":[2,{"Custom":1}]}' }, { kind: 'not_exact' }, { kind: 'disagree' }, { kind: 'unavailable', why: 'network' }] as SolanaDepositCheck[]) {
      expect(solanaDepositCheckHolds(k), k.kind).toBe(true);
    }
  });

  it('a deposit short of funds, read by both providers, holds Approve (the person tops up and asks again)', async () => {
    const fail = (v: any) => {
      v.err = CUSTOM_1;
      v.accounts = null;
    };
    const { source } = setup(answers(CASE.sol, PUBLICNODE, fail), answers(CASE.sol, FOUNDATION, fail));
    const check = await source.depositCheck(requestOf(CASE.sol), live());
    expect(check.kind).toBe('would_fail');
    expect(solanaDepositCheckHolds(check)).toBe(true);
  });
});
