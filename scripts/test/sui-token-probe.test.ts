// The provider probe's token run (Sui phase 3b): the bytes it builds are the one shape 3a's rule accepts (with a merge,
// and with the fee from the address balance), and the run reports the list's decimals, the coins, the good send through
// the window's engine, the chain's refusals, the object recipient and the runs in a row, failing where the chain
// doesn't behave as the design assumed. A scripted testnet only: nothing here talks to a network.
import { describe, expect, it } from 'vitest';
import { SUI_TESTNET_CHAIN_IDENTIFIER, decodeSuiTransactionData, suiTransaction, suiTransactionDigest } from '@hana-id/core';
import { GRPC, GrpcStatusError, type SuiGrpcTransport, lenField, one, readMessage, varintField } from '@hana-id/core/sui-preview';
import { CliError } from '../lib/cli.ts';
import { base58Encode } from '../lib/sui-bcs.ts';
import { suiProviderProbeCli } from '../lib/sui-provider-probe.ts';
import { PROBE_MISSING_TYPE, PROBE_TOKEN_BUDGET, TESTNET_USDC_TYPE, checkedTokenSend, suiTokenProbe, tokenSendBytes } from '../lib/sui-token-probe.ts';

const FROM = `0x${'05'.repeat(32)}`;
const FRESH = `0x${'5f'.repeat(32)}`;
const GAS = { objectId: `0x${'11'.repeat(32)}`, version: 41n, digest: base58Encode(new Uint8Array(32).fill(9)), balance: 3_000_000_000n };
const COIN_1 = { objectId: `0x${'21'.repeat(32)}`, version: 12n, digest: base58Encode(new Uint8Array(32).fill(1)), balance: 5_000_000n };
const COIN_2 = { objectId: `0x${'22'.repeat(32)}`, version: 13n, digest: base58Encode(new Uint8Array(32).fill(2)), balance: 2_000_000n };
const FRAMEWORK = `0x${'0'.repeat(63)}2`;
const cat = (...p: Uint8Array[]) => Uint8Array.from(p.flatMap((x) => [...x]));
const owner = (a: string) => cat(varintField(1, 1), lenField(2, a));

interface Testnet {
  /** Answer a plain address's GetObject with an object (a node unlike the design's). */
  objectEverywhere?: boolean;
  /** A send naming another type than the coin's succeeds (a chain unlike the design's). */
  wrongTypeSucceeds?: boolean;
  /** --token-from holds no USDC. */
  noUsdc?: boolean;
  /** SUI in the address balance (else the address-balance fee fails). */
  suiAddressBalance?: boolean;
}

/** One scripted Sui testnet node, answering by decoding each request. */
function testnet(name: string, o: Testnet = {}): SuiGrpcTransport & { methods: string[] } {
  const methods: string[] = [];
  const coins = o.noUsdc ? [] : [COIN_1, COIN_2];
  const simulate = (tx: Uint8Array): Uint8Array => {
    const r = suiTransaction(decodeSuiTransactionData(tx), FROM, 'testnet');
    // SUI as the type (our rule refuses it; the probe sends it raw): the argument isn't a Coin<SUI>.
    const raw = decodeSuiTransactionData(tx);
    const call = raw.commands.at(-1);
    const t = call?.kind === 'MoveCall' ? call.typeArguments[0] : undefined;
    const typeText = t?.kind === 'struct' ? `${t.address}::${t.module}::${t.name}` : '';
    const fail = (kind: number) => cat(lenField(1, cat(lenField(4, cat(lenField(4, cat(varintField(1, false), lenField(2, cat(varintField(2, 1), varintField(3, kind))))), varintField(5, 900n))))));
    if (typeText !== TESTNET_USDC_TYPE && !o.wrongTypeSucceeds) return fail(29);
    if (!r.ok || r.send !== 'token') {
      if (!o.wrongTypeSucceeds) throw new GrpcStatusError(GRPC.INVALID_ARGUMENT, 'not a token send');
      // A chain that runs it anyway: a bare success.
      const effects = cat(lenField(4, varintField(1, true)), varintField(5, 900n), lenField(6, cat(varintField(1, 1n), varintField(2, 1n), varintField(3, 0n))), lenField(12, cat(lenField(1, GAS.objectId), varintField(6, 2))));
      return lenField(1, cat(lenField(1, suiTransactionDigest(tx)), lenField(4, effects), lenField(8, cat(lenField(1, FROM), lenField(2, '0x2::sui::SUI'), lenField(3, '-2')))));
    }
    const s = r.tokenSend;
    for (const c of s.coins) {
      const known = coins.find((k) => k.objectId === c.objectId);
      if (!known || known.digest !== c.digest) throw new GrpcStatusError(GRPC.INVALID_ARGUMENT, `Transaction needs to be rebuilt because object ${c.objectId} version ${c.version} (${c.digest}) is unavailable for consumption, current version: 99`);
    }
    if (s.amount > s.coins.reduce((n, c) => n + (coins.find((k) => k.objectId === c.objectId)?.balance ?? 0n), 0n)) return fail(10);
    if (s.feeFromBalance && !o.suiAddressBalance) return fail(41);
    const fee = 2_000_000n;
    // The fee's draw from the SUI address balance: an accumulator write (address, type, SPLIT, INTEGER, the fee).
    const feeDraw = cat(lenField(1, FROM), lenField(2, '0x2::balance::Balance<0x2::sui::SUI>'), varintField(3, 2), varintField(4, 1), varintField(5, fee));
    const coinT = `${FRAMEWORK}::coin::Coin<${TESTNET_USDC_TYPE}>`;
    const changed = [
      ...(s.gasCoins.length > 0 ? [cat(lenField(1, GAS.objectId), varintField(2, 2), lenField(5, owner(FROM)), varintField(6, 2), lenField(9, owner(FROM)), varintField(10, 1), lenField(11, `${FRAMEWORK}::coin::Coin<${FRAMEWORK}::sui::SUI>`))] : [cat(lenField(1, `0x${'ac'.repeat(32)}`), varintField(2, 1), varintField(6, 4), varintField(10, 1), lenField(12, feeDraw))]),
      cat(lenField(1, s.coins[0]!.objectId), varintField(2, 2), lenField(5, owner(FROM)), varintField(6, 2), lenField(9, owner(FROM)), varintField(10, 1), lenField(11, coinT)),
      ...s.coins.slice(1).map((c) => cat(lenField(1, c.objectId), varintField(2, 2), lenField(5, owner(FROM)), varintField(6, 1), varintField(10, 3), lenField(11, coinT))),
      cat(lenField(1, `0x${'ce'.repeat(32)}`), varintField(2, 1), varintField(6, 2), lenField(9, owner(s.to)), varintField(10, 2), lenField(11, coinT)),
    ];
    const status = varintField(1, true);
    const gas = cat(varintField(1, 1_000_000n), varintField(2, 2_500_000n), varintField(3, 1_500_000n), varintField(4, 15_000n));
    const effects = cat(lenField(4, status), varintField(5, 900n), lenField(6, gas), ...changed.map((c) => lenField(12, c)));
    const bc = (a: string, t: string, n: bigint) => lenField(8, cat(lenField(1, a), lenField(2, t), lenField(3, String(n))));
    return lenField(1, cat(lenField(1, suiTransactionDigest(tx)), lenField(4, effects), bc(FROM, TESTNET_USDC_TYPE, -s.amount), bc(s.to, TESTNET_USDC_TYPE, s.amount), bc(FROM, '0x2::sui::SUI', -fee)));
  };
  return {
    name,
    methods,
    async unary(method, body) {
      const m = method.split('/')[1] as string;
      methods.push(m);
      switch (m) {
        case 'GetServiceInfo':
          return cat(lenField(1, SUI_TESTNET_CHAIN_IDENTIFIER), varintField(3, 900n), varintField(4, 300_000_000n));
        case 'GetCoinInfo':
          return lenField(2, cat(varintField(2, 6), lenField(4, 'USDC')));
        case 'ListOwnedObjects':
          return cat(...coins.map((c) => lenField(1, cat(lenField(2, c.objectId), varintField(3, c.version), lenField(4, c.digest), varintField(101, c.balance)))));
        case 'GetBalance':
          return lenField(1, cat(varintField(3, 7_000_000n), varintField(4, 0n), varintField(5, 7_000_000n)));
        case 'GetObject': {
          const id = one<string>(readMessage(body, { 1: { kind: 'string' } }), 1) as string;
          if (o.objectEverywhere || coins.some((c) => c.objectId === id)) return lenField(1, lenField(2, id));
          throw new GrpcStatusError(GRPC.NOT_FOUND, `Object ${id} not found`);
        }
        case 'SimulateTransaction': {
          const tx = one<Uint8Array>(readMessage(one<Uint8Array>(readMessage(one<Uint8Array>(readMessage(body, { 1: { kind: 'message' } }), 1) as Uint8Array, { 1: { kind: 'message' } }), 1) as Uint8Array, { 2: { kind: 'bytes' } }), 2) as Uint8Array;
          return simulate(tx);
        }
        default:
          throw new Error(`no answer for ${method}`);
      }
    },
  };
}

async function probe(a: Testnet = {}, b: Testnet = a, runs = 3) {
  const lines: string[] = [];
  const fails: string[] = [];
  const ta = testnet('https://fullnode.testnet.sui.example', a);
  const tb = testnet('https://testnet.sui.rpcpool.example', b);
  let t = 0;
  await suiTokenProbe({
    transports: [ta, tb],
    log: (l) => lines.push(l),
    fail: (l) => {
      lines.push(l);
      fails.push(l);
    },
    signal: () => new AbortController().signal,
    now: () => (t += 100),
    sleep: async () => undefined,
    gasCoin: GAS,
    price: 750n,
    epoch: 900n,
    from: FROM,
    runs,
    fresh: FRESH,
    nonce: 7,
  });
  return { lines, fails, ta, tb };
}

describe('the bytes it builds: the one shape 3a’s rule accepts', () => {
  const base = { from: FROM, to: FRESH, coinType: TESTNET_USDC_TYPE, amount: 1n, gas: [GAS], price: 750n, budget: PROBE_TOKEN_BUDGET };

  it('from one coin', () => {
    const s = checkedTokenSend(tokenSendBytes({ ...base, coins: [COIN_1] }), FROM);
    expect(s).toMatchObject({ from: FROM, to: FRESH, coinType: TESTNET_USDC_TYPE, amount: 1n, gasBudget: PROBE_TOKEN_BUDGET, gasPrice: 750n, feeFromBalance: false });
    expect(s.coins.map((c) => c.objectId)).toEqual([COIN_1.objectId]);
  });

  it('with a merge', () => {
    expect(checkedTokenSend(tokenSendBytes({ ...base, coins: [COIN_1, COIN_2] }), FROM).coins.map((c) => [c.objectId, c.version, c.digest])).toEqual([
      [COIN_1.objectId, COIN_1.version, COIN_1.digest],
      [COIN_2.objectId, COIN_2.version, COIN_2.digest],
    ]);
  });

  it('the fee from the address balance: no gas coin, a ValidDuring naming testnet', () => {
    const bytes = tokenSendBytes({ ...base, coins: [COIN_1], gas: [], validDuring: { epoch: 900n, nonce: 7 } });
    expect(checkedTokenSend(bytes, FROM).feeFromBalance).toBe(true);
    // Both epochs, in order, one apart: the bound 3a's rule sets on an empty payment's expiration.
    expect(decodeSuiTransactionData(bytes).expiration).toEqual({ kind: 'ValidDuring', minEpoch: 900n, maxEpoch: 901n, chain: SUI_TESTNET_CHAIN_IDENTIFIER });
    // With no expiration the rule refuses it (phase 1's sui_no_gas_payment).
    expect(() => checkedTokenSend(tokenSendBytes({ ...base, coins: [COIN_1], gas: [] }), FROM)).toThrow(/sui_no_gas_payment/u);
  });

  it('SUI as the type is refused by the rule (the probe sends that one raw)', () => {
    expect(() => checkedTokenSend(tokenSendBytes({ ...base, coins: [COIN_1], coinType: `${FRAMEWORK}::sui::SUI` }), FROM)).toThrow(/sui_token_is_sui/u);
    expect(checkedTokenSend(tokenSendBytes({ ...base, coins: [COIN_1], coinType: PROBE_MISSING_TYPE }), FROM).coinType).toBe(PROBE_MISSING_TYPE);
  });
});

describe('the run', () => {
  it('a testnet that behaves as designed: no failure, each item reported', async () => {
    const { lines, fails, ta } = await probe({ suiAddressBalance: true });
    expect(fails).toEqual([]);
    const text = lines.join('\n');
    expect(text).toContain('USDC\'s metadata: 6 decimals, symbol "USDC"');
    expect(text).toContain('holds 2 USDC coin object(s), 7000000 units in all');
    expect(text).toContain('token check, from one coin: exact');
    expect(text).toContain('Approve’s re-check (the whole check again): exact again');
    expect(text).toContain('token check, with a merge of 2 coins: exact');
    expect(text).toContain('object_type on 4 of 4 changed objects');
    expect(text).toMatch(/the same send naming SUI as its type \(raw\): it fails in execution \(effects:29:1\)/u);
    expect(text).toContain(`token check, naming a type that doesn't exist (${PROBE_MISSING_TYPE}): would fail`);
    expect(text).toContain('token check, the fee from the SUI address balance (no gas coin, ValidDuring): exact');
    expect(text).toContain('token check, too little (5000001 units from a coin of 5000000): would fail');
    expect(text).toContain('token check, a stale coin: would fail (rejected)');
    expect(text).toContain('GetObject of the fresh address: gRPC status 5');
    expect(text).toContain(`token check, to an object id (another of --token-from's USDC coins, ${COIN_2.objectId}): lost`);
    expect(text).toMatch(/token check 3 times in a row: 3 exact; \d+ ms fastest/u);
    // Only public reads and simulations: nothing executed.
    expect(new Set(ta.methods)).toEqual(new Set(['GetCoinInfo', 'ListOwnedObjects', 'GetBalance', 'GetServiceInfo', 'SimulateTransaction', 'GetObject']));
  });

  it('no SUI in the address balance: the address-balance fee is said to be unproven, not a failure', async () => {
    const { lines, fails } = await probe();
    expect(fails).toEqual([]);
    expect(lines.join('\n')).toContain('the fee from the address balance is not proven');
  });

  it('a node that finds an object at a plain address: failures (the check would read every send as lost)', async () => {
    const { fails } = await probe({ objectEverywhere: true }, {});
    expect(fails.some((l) => l.includes('GetObject of the fresh address found an object'))).toBe(true);
    expect(fails.some((l) => l.includes('token check, from one coin: disagree'))).toBe(true);
  });

  it('a chain that lets another type through: failures (the claim the plan rests on)', async () => {
    const { fails } = await probe({ wrongTypeSucceeds: true });
    expect(fails.some((l) => l.includes('naming SUI as its type (raw): it succeeds'))).toBe(true);
  });

  it('no USDC: one failure saying where to get some, and nothing more is tried', async () => {
    const { fails, ta } = await probe({ noUsdc: true });
    expect(fails).toEqual(['--token-from holds no USDC coin: get some from Circle’s faucet (Sui Testnet) and run again']);
    expect(ta.methods).not.toContain('SimulateTransaction');
  });
});

describe('the CLI', () => {
  it.each([
    [['--token-runs', '5'], /--token-runs needs --token-from/u],
    [['--token-from', 'nope'], /not a canonical Sui address/u],
    [['--token-from', FROM, '--token-runs', '51'], /token-runs/u],
  ])('%j is refused', async (extra, message) => {
    await expect(suiProviderProbeCli(['--grpc', 'https://a.example', '--grpc', 'https://b.example', '--origin', 'https://auth.example', ...extra], () => undefined)).rejects.toThrow(CliError);
    await expect(suiProviderProbeCli(['--grpc', 'https://a.example', '--grpc', 'https://b.example', '--origin', 'https://auth.example', ...extra], () => undefined)).rejects.toThrow(message);
  });
});
