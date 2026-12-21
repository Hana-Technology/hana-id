// Solana and Sui mainnet sends in the staff demo, piece M3c (the M3 plan's sections 1.5 and 2; D1172): the four sends
// valued under the $9.99 cap with the largest fee each can pay, the offline network refusal both ways, the signers
// that take a required network and are still no network gate, and the hostile shapes each refused with its own reason.
//
// Written before the port took Solana or Sui mainnet (M3d, M3e), so a mainnet request is decoded here with the same
// rules the decoder runs, on mainnet's token list, and valued with assessMainnetDemoDecoded, the same checks
// assessMainnetDemo runs after its decode. The vault's end-to-end path is in packages/web's *-mainnet-demo tests.
import { bcs } from '@mysten/sui/bcs';
import { ComputeBudgetProgram, PublicKey } from '@solana/web3.js';
import { describe, expect, it } from 'vitest';
import type { ApprovalSubject } from '../src/approval.ts';
import { decodeApprovalRequest } from '../src/decode/request.ts';
import { KNOWN_TOKENS, type KnownTokenList } from '../src/known-tokens.ts';
import {
  type DemoAssessment,
  type DemoSolanaTx,
  type DemoSuiTx,
  MAINNET_DEMO,
  type MainnetDemoPriceBook,
  assessMainnetDemo,
  assessMainnetDemoDecoded,
  assessSolana,
  assessSui,
  DEMO_CANT_VALUE_WORDS,
  DEMO_OTHER_WALLET_WORDS,
  DEMO_NO_PRICE_WORDS,
  demoNetworkOf,
  usdOf,
  fixedMainnetDemoPrices,
} from '../src/mainnet-demo.ts';
import { decodeSolanaMessage } from '../src/solana/codec.ts';
import { signSolanaTransfer } from '../src/solana/sign.ts';
import { SOLANA_TOKEN_SETUP_MAX_LAMPORTS, solanaTokenSend, solanaTransaction } from '../src/solana/token.ts';
import { SUI_MAINNET_CHAIN_IDENTIFIER, SUI_REFUSALS, SUI_TESTNET_CHAIN_IDENTIFIER, decodeSuiTransactionData, suiTransactionDigest } from '../src/sui/codec.ts';
import { signSuiTransfer } from '../src/sui/sign.ts';
import { suiTokenSend, suiTransaction } from '../src/sui/token.ts';
import { OTHER, PublicKey as SolanaKey, RECIPIENT as SOLANA_RECIPIENT, USER_ADDRESS as SOLANA_USER, USER_SEED as SOLANA_SEED, advanceNonce, legacyWire, lookupTable, messageOf, transfer, v0Wire } from './solana-fixtures.ts';
import { NATIVE_MINT, TOKEN_2022_PROGRAM_ID, TOKEN_SEND_LEGACY, USDC as DEVNET_USDC, UNLISTED as UNLISTED_MINT, tokenSendIxs } from './solana-token-fixtures.ts';
import { GAS_COIN, OTHER_ADDRESS, RECIPIENT as SUI_RECIPIENT, USER_ADDRESS as SUI_USER, USER_SEED as SUI_SEED, plainData, serialize } from './sui-fixtures.ts';
import { COIN_A, TESTNET_USDC, UNLISTED as UNLISTED_TYPE, edited } from './sui-token-fixtures.ts';

const { createCoinReservationRef } = (await import(new URL('../node_modules/@mysten/sui/dist/utils/coin-reservation.mjs', import.meta.url).href)) as {
  createCoinReservationRef: (reserved: bigint, owner: string, chainIdentifier: string, epoch: string | number) => { objectId: string; version: string; digest: string };
};

const NOW = Date.UTC(2026, 11, 17, 12);
const AFTER_TABLE = MAINNET_DEMO.validUntilMs + 86_400_000;
const CAP = 9_990_000n;
const SOL_USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const SUI_USDC = '0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC';
const FIXED = fixedMainnetDemoPrices();
/** The 2026-12-16 market × 1.05 for every asset (as mainnet-demo-prices.test.ts's LIVE). */
const LIVE: MainnetDemoPriceBook = {
  atMs: NOW,
  assets: {
    ETH: { usdMicros: '2251798500', source: 'live' },
    XLM: { usdMicros: '155400', source: 'live' },
    USDC: { usdMicros: '1048950', source: 'live' },
    EURC: { usdMicros: '1165500', source: 'live' },
    SOL: { usdMicros: '56112000', source: 'live' },
    SUI: { usdMicros: '1617000', source: 'live' },
    S: { usdMicros: '25935', source: 'live' },
    USDT: { usdMicros: '1049790', source: 'live' },
  },
};
const withLive = (live: readonly string[]): MainnetDemoPriceBook => ({
  atMs: NOW,
  assets: Object.fromEntries(Object.entries(LIVE.assets).map(([k, v]) => [k, live.includes(k) ? v : FIXED.assets[k as keyof typeof FIXED.assets]])) as MainnetDemoPriceBook['assets'],
});

// ---- decoding a mainnet request with the decoder's own rules, on mainnet's list ----

type Read<T> = { ok: true; decoded: T } | { ok: false; reason: string; message: string };

/** A Solana message as the decoder reads it for `network` (decode/request.ts: solanaTransaction on that network). */
function solana(message: Uint8Array, network: 'devnet' | 'mainnet' = 'mainnet', me = SOLANA_USER): Read<DemoSolanaTx> {
  const m = decodeSolanaMessage(message);
  const r = solanaTransaction(m, me, network);
  if (!r.ok) return r;
  return { ok: true, decoded: r.send === 'sol' ? { kind: 'solana_tx', send: 'sol', network, transfer: r.transfer, message: m } : { kind: 'solana_tx', send: 'token', network, tokenSend: r.tokenSend, message: m } };
}
/** A Sui transaction as the decoder reads it for `network`. */
function sui(bytes: Uint8Array, network: 'testnet' | 'mainnet' = 'mainnet', me = SUI_USER): Read<DemoSuiTx> {
  const tx = decodeSuiTransactionData(bytes);
  const r = suiTransaction(tx, me, network);
  if (!r.ok) return r;
  const digest = suiTransactionDigest(bytes);
  return { ok: true, decoded: r.send === 'sui' ? { kind: 'sui_tx', send: 'sui', network, transfer: r.transfer, tx, digest } : { kind: 'sui_tx', send: 'token', network, tokenSend: r.tokenSend, tx, digest } };
}
function decoded<T>(r: Read<T>): T {
  if (!r.ok) throw new Error(`fixture refused: ${r.reason}`);
  return r.decoded;
}
const reasonOf = (r: Read<unknown>): string => (r.ok ? 'ok' : r.reason);
/** What an assessor throws (its internal refusal), as plain data. */
function thrown(f: () => unknown): unknown {
  try {
    f();
    return 'no error';
  } catch (e) {
    const r = e as { reason?: string; message: string; extra?: unknown };
    return { reason: r.reason, message: r.message, extra: r.extra };
  }
}

const assessSol = (message: Uint8Array, prices: MainnetDemoPriceBook = FIXED, nowMs = NOW): DemoAssessment => assessMainnetDemoDecoded(decoded(solana(message)), SOLANA_USER, nowMs, prices);
const assessSuiTx = (bytes: Uint8Array, prices: MainnetDemoPriceBook = FIXED, nowMs = NOW): DemoAssessment => assessMainnetDemoDecoded(decoded(sui(bytes)), SUI_USER, nowMs, prices);

// ---- the sends ----

const solSend = (lamports: bigint): Uint8Array => messageOf(legacyWire([transfer(lamports)]));
const solUsdc = (amount: bigint, o: Parameters<typeof TOKEN_SEND_LEGACY>[0] = {}): Uint8Array => messageOf(TOKEN_SEND_LEGACY({ mint: new PublicKey(SOL_USDC), amount, ...o }));
const suiSend = (mist: bigint, budget?: string): Uint8Array => {
  const d = plainData(mist);
  return serialize(budget === undefined ? d : { V1: { ...d.V1, gasData: { ...d.V1.gasData, budget } } });
};
const suiUsdc = (amount: bigint, coinType = SUI_USDC): Uint8Array => edited(() => undefined, { amount, coinType });

describe('the mainnet token list (M3c)', () => {
  it('Solana and Sui mainnet USDC are on the list exactly as MAINNET_DEMO lists them, 6 decimals', () => {
    expect(Object.keys(KNOWN_TOKENS.solana.mainnet)).toEqual(Object.keys(MAINNET_DEMO.solana.tokens));
    expect(Object.keys(KNOWN_TOKENS.sui.mainnet)).toEqual(Object.keys(MAINNET_DEMO.sui.tokens));
    for (const [id, t] of Object.entries(MAINNET_DEMO.solana.tokens)) expect(KNOWN_TOKENS.solana.mainnet[id]).toMatchObject({ symbol: t.symbol, decimals: t.decimals, kind: 'token' });
    for (const [id, t] of Object.entries(MAINNET_DEMO.sui.tokens)) expect(KNOWN_TOKENS.sui.mainnet[id]).toMatchObject({ symbol: t.symbol, decimals: t.decimals, kind: 'token' });
  });
});

describe('the four sends, valued (the M3 plan’s section 2)', () => {
  it('a plain SOL send: the fee (5,000 lamports, one signature) and the SOL, at the fixed table and at a live book', () => {
    const fixed = assessSol(solSend(10_000_000n));
    expect(fixed).toEqual({
      ok: true,
      network: { chain: 'solana', network: 'mainnet' },
      usdMicros: 3_001_500n,
      capUsdMicros: CAP,
      movements: [
        { what: 'fee', symbol: 'SOL', amount: 5_000n, usdMicros: 1_500n },
        { what: 'send', symbol: 'SOL', amount: 10_000_000n, usdMicros: 3_000_000n },
      ],
    });
    expect(assessSol(solSend(10_000_000n), LIVE)).toMatchObject({ ok: true, usdMicros: 561_401n, movements: [{ usdMicros: 281n }, { usdMicros: 561_120n }] });
  });

  it('USDC on Solana: the fee, the USDC and the setup fee counted at 2,039,280 lamports always (create or idempotent)', () => {
    const expected = {
      ok: true,
      network: { chain: 'solana', network: 'mainnet' },
      usdMicros: 5_863_284n,
      capUsdMicros: CAP,
      movements: [
        { what: 'fee', symbol: 'SOL', amount: 5_000n, usdMicros: 1_500n },
        { what: 'token', symbol: 'USDC', amount: 5_000_000n, usdMicros: 5_250_000n },
        { what: 'setup', symbol: 'SOL', amount: 2_039_280n, usdMicros: 611_784n },
      ],
    };
    expect(SOLANA_TOKEN_SETUP_MAX_LAMPORTS).toBe(2_039_280n);
    expect(assessSol(solUsdc(5_000_000n))).toEqual(expected);
    expect(assessSol(solUsdc(5_000_000n, { open: 'create' }))).toEqual(expected);
    expect(assessSol(solUsdc(5_000_000n), LIVE)).toMatchObject({ ok: true, usdMicros: 5_359_460n, movements: [{ usdMicros: 281n }, { usdMicros: 5_244_750n }, { usdMicros: 114_429n }] });
  });

  it('a plain SUI send: the gas budget as the fee (rebates ignored) and the SUI', () => {
    expect(assessSuiTx(suiSend(1_500_000_000n))).toEqual({
      ok: true,
      network: { chain: 'sui', network: 'mainnet' },
      usdMicros: 4_515_000n,
      capUsdMicros: CAP,
      movements: [
        { what: 'fee', symbol: 'SUI', amount: 5_000_000n, usdMicros: 15_000n },
        { what: 'send', symbol: 'SUI', amount: 1_500_000_000n, usdMicros: 4_500_000n },
      ],
    });
    expect(assessSuiTx(suiSend(1_500_000_000n), LIVE)).toMatchObject({ ok: true, usdMicros: 2_433_585n, movements: [{ usdMicros: 8_085n }, { usdMicros: 2_425_500n }] });
  });

  it('USDC on Sui: the gas budget and the USDC (its whole type from the signed bytes)', () => {
    expect(assessSuiTx(suiUsdc(5_000_000n))).toEqual({
      ok: true,
      network: { chain: 'sui', network: 'mainnet' },
      usdMicros: 5_265_000n,
      capUsdMicros: CAP,
      movements: [
        { what: 'fee', symbol: 'SUI', amount: 5_000_000n, usdMicros: 15_000n },
        { what: 'token', symbol: 'USDC', amount: 5_000_000n, usdMicros: 5_250_000n },
      ],
    });
    expect(assessSuiTx(suiUsdc(5_000_000n), LIVE)).toMatchObject({ ok: true, usdMicros: 5_252_835n });
  });
});

describe('the cap’s edge, each send: one base unit under signs, one over is mainnet_demo_over_cap with the value', () => {
  const edges: [string, (n: bigint) => DemoAssessment, bigint][] = [
    ['a plain SOL send', (n) => assessSol(solSend(n)), 33_295_000n],
    ['USDC on Solana', (n) => assessSol(solUsdc(n)), 8_930_205n],
    ['a plain SUI send', (n) => assessSuiTx(suiSend(n)), 3_325_000_000n],
    ['USDC on Sui', (n) => assessSuiTx(suiUsdc(n)), 9_500_000n],
  ];
  it.each(edges)('%s', (_name, assess, most) => {
    expect(assess(most)).toMatchObject({ ok: true });
    expect((assess(most) as { usdMicros: bigint }).usdMicros <= CAP).toBe(true);
    const over = assess(most + 1n);
    expect(over).toMatchObject({ ok: false, reason: 'mainnet_demo_over_cap' });
    expect((over as { usdMicros: bigint }).usdMicros).toBeGreaterThan(CAP);
    expect(over.ok === false && over.message).toMatch(/at most \$9\.99 per transaction; this one can move about \$10\.00/u);
  });
});

describe('the offline network refusal (solana_other_network, sui_other_network)', () => {
  it('Solana: a devnet send naming mainnet USDC, and a mainnet send naming devnet USDC, are refused before any provider', () => {
    const mainnetUsdc = messageOf(TOKEN_SEND_LEGACY({ mint: new PublicKey(SOL_USDC) }));
    const devnetUsdc = messageOf(TOKEN_SEND_LEGACY({ mint: DEVNET_USDC }));
    expect(solana(mainnetUsdc, 'devnet')).toEqual({ ok: false, reason: 'solana_other_network', message: 'This token is on another Solana network' });
    expect(solana(devnetUsdc, 'mainnet')).toEqual({ ok: false, reason: 'solana_other_network', message: 'This token is on another Solana network' });
    expect(reasonOf(solana(mainnetUsdc, 'mainnet'))).toBe('ok');
    expect(reasonOf(solana(devnetUsdc, 'devnet'))).toBe('ok');
  });

  it('Solana: a mint both networks list (EURC’s case) passes on each; an unlisted mint is unaffected (and unpriced on mainnet)', () => {
    const both = DEVNET_USDC.toBase58();
    const entry = KNOWN_TOKENS.solana.devnet[both]!;
    const list: KnownTokenList = { ...KNOWN_TOKENS, solana: { devnet: { [both]: entry }, mainnet: { [both]: entry } } };
    const m = decodeSolanaMessage(messageOf(TOKEN_SEND_LEGACY({ mint: DEVNET_USDC })));
    expect(solanaTokenSend(m, SOLANA_USER, 'devnet', list).ok).toBe(true);
    expect(solanaTokenSend(m, SOLANA_USER, 'mainnet', list).ok).toBe(true);
    const unlisted = messageOf(TOKEN_SEND_LEGACY({ mint: UNLISTED_MINT, decimals: 9 }));
    expect(reasonOf(solana(unlisted, 'devnet'))).toBe('ok');
    expect(reasonOf(solana(unlisted, 'mainnet'))).toBe('ok');
    expect(assessSol(unlisted)).toMatchObject({ ok: false, reason: 'mainnet_demo_unpriced', message: DEMO_NO_PRICE_WORDS, token: UNLISTED_MINT.toBase58(), detail: 'a token the demo has no price for' });
  });

  it('Sui: a testnet send naming mainnet USDC, and the reverse, are sui_other_network in the request’s network’s words', () => {
    expect(sui(suiUsdc(1n), 'testnet')).toEqual({ ok: false, reason: 'sui_other_network', message: 'This Sui transaction is for another network than Sui testnet' });
    expect(sui(suiUsdc(1n, TESTNET_USDC), 'mainnet')).toEqual({ ok: false, reason: 'sui_other_network', message: 'This is for another Sui network' });
    expect(reasonOf(sui(suiUsdc(1n), 'mainnet'))).toBe('ok');
    expect(reasonOf(sui(suiUsdc(1n, TESTNET_USDC), 'testnet'))).toBe('ok');
  });

  it('Sui: a type both list passes on each; an unlisted type is unaffected (and unpriced on mainnet)', () => {
    const entry = KNOWN_TOKENS.sui.testnet[TESTNET_USDC]!;
    const list: KnownTokenList = { ...KNOWN_TOKENS, sui: { testnet: { [TESTNET_USDC]: entry }, mainnet: { [TESTNET_USDC]: entry } } };
    const tx = decodeSuiTransactionData(suiUsdc(1n, TESTNET_USDC));
    expect(suiTokenSend(tx, SUI_USER, 'testnet', list).ok).toBe(true);
    expect(suiTokenSend(tx, SUI_USER, 'mainnet', list).ok).toBe(true);
    expect(reasonOf(sui(suiUsdc(1n, UNLISTED_TYPE), 'testnet'))).toBe('ok');
    expect(reasonOf(sui(suiUsdc(1n, UNLISTED_TYPE), 'mainnet'))).toBe('ok');
    expect(assessSuiTx(suiUsdc(1n, UNLISTED_TYPE))).toMatchObject({ ok: false, reason: 'mainnet_demo_unpriced', message: DEMO_NO_PRICE_WORDS, token: UNLISTED_TYPE, detail: 'a token the demo has no price for' });
  });
});

describe('the signer is not a network gate (pinned so nobody mistakes the argument for a binding)', () => {
  it('the same plain SOL bytes sign under devnet and mainnet, to the same signature', () => {
    const bytes = solSend(1_000_000n);
    expect(signSolanaTransfer(SOLANA_SEED, bytes, 'mainnet')).toEqual(signSolanaTransfer(SOLANA_SEED, bytes, 'devnet'));
  });

  it('no network is a type error and throws at run time', () => {
    // @ts-expect-error the network is required
    expect(() => signSolanaTransfer(SOLANA_SEED, solSend(1_000_000n))).toThrow(TypeError);
    // @ts-expect-error the network is required
    expect(() => solanaTransaction(decodeSolanaMessage(solSend(1n)), SOLANA_USER)).toThrow(TypeError);
    // @ts-expect-error the network is required
    expect(() => suiTransaction(decodeSuiTransactionData(suiSend(1n)), SUI_USER)).toThrow(TypeError);
  });

  it('a mainnet-USDC send signs only under mainnet; a devnet-USDC one only under devnet', () => {
    const main = solUsdc(1n);
    const dev = messageOf(TOKEN_SEND_LEGACY({ mint: DEVNET_USDC, amount: 1n }));
    expect(() => signSolanaTransfer(SOLANA_SEED, main, 'mainnet')).not.toThrow();
    expect(() => signSolanaTransfer(SOLANA_SEED, main, 'devnet')).toThrow('This token is on another Solana network');
    expect(() => signSolanaTransfer(SOLANA_SEED, dev, 'devnet')).not.toThrow();
    expect(() => signSolanaTransfer(SOLANA_SEED, dev, 'mainnet')).toThrow('This token is on another Solana network');
  });
});

describe('hostile Solana requests: each refused by the rule with its own reason, none valued', () => {
  const someone = new SolanaKey(new Uint8Array(32).fill(21));
  const cases: [string, () => Uint8Array, string][] = [
    ['a compute-budget instruction (a priority fee)', () => messageOf(legacyWire([ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1 }), transfer(1n)])), 'solana_not_one_instruction'],
    ['a compute-budget instruction beside a token send', () => messageOf(legacyWire([ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1 }), ...tokenSendIxs({ mint: new PublicKey(SOL_USDC) })])), 'solana_other_program'],
    ['two signatures', () => messageOf(legacyWire([transfer(1n), transfer(1n, someone, OTHER.publicKey)])), 'solana_not_one_instruction'],
    ['another fee payer', () => messageOf(legacyWire([transfer(1n)], OTHER.publicKey)), 'solana_other_fee_payer'],
    ['a durable nonce', () => messageOf(legacyWire([advanceNonce(OTHER.publicKey), transfer(1n)])), 'solana_not_one_instruction'],
    ['a lookup table', () => messageOf(v0Wire([transfer(1n)], [lookupTable([SOLANA_RECIPIENT])])), 'solana_lookup_tables'],
    ['a Token-2022 mint', () => messageOf(TOKEN_SEND_LEGACY({ mint: new PublicKey(SOL_USDC), program: TOKEN_2022_PROGRAM_ID })), 'solana_token_2022'],
    ['USDC’s mint with 9 decimals', () => solUsdc(1n, { decimals: 9 }), 'solana_token_wrong_decimals'],
    ['a bare TransferChecked', () => messageOf(legacyWire([tokenSendIxs({ mint: new PublicKey(SOL_USDC) })[1]!])), 'solana_token_no_recipient'],
    ['wrapped SOL', () => messageOf(TOKEN_SEND_LEGACY({ mint: NATIVE_MINT, decimals: 9 })), 'solana_token_wrapped_sol'],
  ];
  it.each(cases)('%s', (_name, bytes, reason) => {
    expect(reasonOf(solana(bytes(), 'mainnet'))).toBe(reason);
  });
  it('the reasons are pinned one per shape: what a two-signer plain send is refused for is the rule’s own, not a valuation', () => {
    // A second signer on its own (no second instruction): the signers' rule, not the shape's.
    const twoSigners = messageOf(legacyWire([transfer(1n, someone, OTHER.publicKey)]));
    expect(reasonOf(solana(twoSigners, 'mainnet'))).toBe('solana_other_signers');
  });
});

describe('hostile Sui requests', () => {
  const gas = (owner: string) => {
    const d = plainData(1n);
    return serialize({ V1: { ...d.V1, gasData: { ...d.V1.gasData, owner } } });
  };
  const reserved = (chain: string) => {
    const d = plainData(1n);
    return serialize({ V1: { ...d.V1, gasData: { ...d.V1.gasData, payment: [createCoinReservationRef(10_000_000n, SUI_USER, chain, 10), GAS_COIN] } } });
  };
  const expiring = (chain: string) => {
    const d = plainData(1n);
    return serialize({ V1: { ...d.V1, expiration: { ValidDuring: { minEpoch: '10', maxEpoch: '11', minTimestamp: null, maxTimestamp: null, chain, nonce: 7 } } } });
  };
  /** The library's default shape: SplitCoins of a coin object, then TransferObjects (names no type). */
  const libraryShape = () =>
    edited((d) => {
      const p = d.V1.kind.ProgrammableTransaction as { inputs: unknown[]; commands: unknown[] };
      p.inputs = [{ Object: { ImmOrOwnedObject: COIN_A } }, { Pure: { bytes: bcs.u64().serialize(1n).toBytes() } }, { Pure: { bytes: bcs.Address.serialize(SUI_RECIPIENT).toBytes() } }];
      p.commands = [{ SplitCoins: { coin: { Input: 0 }, amounts: [{ Input: 1 }] } }, { TransferObjects: { objects: [{ NestedResult: [0, 0] }], address: { Input: 2 } } }];
    });

  it('a gas budget of 2^64 − 1 is valued exactly (no overflow) and refused over the cap', () => {
    const max = (1n << 64n) - 1n;
    const a = assessSuiTx(suiSend(1n, max.toString()));
    expect(a).toMatchObject({ ok: false, reason: 'mainnet_demo_over_cap' });
    expect((a as { usdMicros: bigint }).usdMicros).toBe((max * 3_000_000n + 999_999_999n) / 1_000_000_000n + 1n);
  });

  it('a sponsored transaction, another sender: refused by the rule', () => {
    expect(reasonOf(sui(gas(OTHER_ADDRESS)))).toBe('sui_sponsored');
    const d = plainData(1n);
    expect(reasonOf(sui(serialize({ V1: { ...d.V1, sender: OTHER_ADDRESS, gasData: { ...d.V1.gasData, owner: OTHER_ADDRESS } } })))).toBe('sui_other_sender');
  });

  it('a reservation of the user’s testnet balance in a mainnet request, and the reverse: sui_other_network; each on its own network passes', () => {
    expect(sui(reserved(SUI_TESTNET_CHAIN_IDENTIFIER), 'mainnet')).toMatchObject({ ok: false, reason: 'sui_other_network', message: 'This is for another Sui network' });
    expect(sui(reserved(SUI_MAINNET_CHAIN_IDENTIFIER), 'testnet')).toMatchObject({ ok: false, reason: 'sui_other_network', message: 'This Sui transaction is for another network than Sui testnet' });
    expect(reasonOf(sui(reserved(SUI_MAINNET_CHAIN_IDENTIFIER), 'mainnet'))).toBe('ok');
    expect(reasonOf(sui(reserved(SUI_TESTNET_CHAIN_IDENTIFIER), 'testnet'))).toBe('ok');
  });

  // M3e (PR 565 review): a payment of the reservation alone spends no owned object, so on mainnet it needs the empty
  // payment's bounded, chain-naming expiration; testnet's rule is unchanged.
  describe('a reservation-only payment on mainnet needs a bounded expiration naming mainnet (replay)', () => {
    const only = (chain: string, expiration: unknown = { None: true }) => {
      const d = plainData(1n);
      return serialize({ V1: { ...d.V1, gasData: { ...d.V1.gasData, payment: [createCoinReservationRef(10_000_000n, SUI_USER, chain, 10)] }, expiration } as never });
    };
    const during = (minEpoch: string | null, maxEpoch: string | null, chain = SUI_MAINNET_CHAIN_IDENTIFIER) => ({ ValidDuring: { minEpoch, maxEpoch, minTimestamp: null, maxTimestamp: null, chain, nonce: 7 } });

    it('no expiration: refused on mainnet (sui_no_gas_payment), still signed on testnet', () => {
      expect(sui(only(SUI_MAINNET_CHAIN_IDENTIFIER), 'mainnet')).toMatchObject({ ok: false, reason: 'sui_no_gas_payment' });
      expect(reasonOf(sui(only(SUI_TESTNET_CHAIN_IDENTIFIER), 'testnet'))).toBe('ok');
      expect(() => signSuiTransfer(SUI_SEED, only(SUI_MAINNET_CHAIN_IDENTIFIER), 'mainnet')).toThrow(SUI_REFUSALS.sui_no_gas_payment);
    });

    it('ValidDuring naming mainnet, this epoch and the next (or the one): passes and signs', () => {
      expect(reasonOf(sui(only(SUI_MAINNET_CHAIN_IDENTIFIER, during('10', '11')), 'mainnet'))).toBe('ok');
      expect(reasonOf(sui(only(SUI_MAINNET_CHAIN_IDENTIFIER, during('10', '10')), 'mainnet'))).toBe('ok');
      expect(() => signSuiTransfer(SUI_SEED, only(SUI_MAINNET_CHAIN_IDENTIFIER, during('10', '11')), 'mainnet')).not.toThrow();
    });

    it.each([
      ['an open end', during('10', null)],
      ['an open start', during(null, '11')],
      ['epochs out of order', during('11', '10')],
      ['a window of three epochs', during('10', '12')],
    ])('H %s: refused (sui_no_gas_payment)', (_name, expiration) => {
      expect(reasonOf(sui(only(SUI_MAINNET_CHAIN_IDENTIFIER, expiration), 'mainnet'))).toBe('sui_no_gas_payment');
    });

    it('H a bounded expiration naming testnet in a mainnet request: sui_other_network', () => {
      expect(reasonOf(sui(only(SUI_MAINNET_CHAIN_IDENTIFIER, during('10', '11', SUI_TESTNET_CHAIN_IDENTIFIER)), 'mainnet'))).toBe('sui_other_network');
    });

    it('a coin object beside the reservation spends an owned object: no expiration needed, as before', () => {
      expect(reasonOf(sui(reserved(SUI_MAINNET_CHAIN_IDENTIFIER), 'mainnet'))).toBe('ok');
    });
  });

  it('an expiration naming the other chain: sui_other_network both ways', () => {
    expect(reasonOf(sui(expiring(SUI_TESTNET_CHAIN_IDENTIFIER), 'mainnet'))).toBe('sui_other_network');
    expect(reasonOf(sui(expiring(SUI_MAINNET_CHAIN_IDENTIFIER), 'testnet'))).toBe('sui_other_network');
    expect(reasonOf(sui(expiring(SUI_MAINNET_CHAIN_IDENTIFIER), 'mainnet'))).toBe('ok');
  });

  it('a coin type one character off USDC’s is unpriced; SUI as the token is the rule’s; the library shape names no type', () => {
    const off = `${SUI_USDC.slice(0, 65)}f${SUI_USDC.slice(66)}`;
    expect(off).not.toBe(SUI_USDC);
    expect(assessSuiTx(suiUsdc(1n, off))).toMatchObject({ ok: false, reason: 'mainnet_demo_unpriced', message: DEMO_NO_PRICE_WORDS, token: off });
    expect(assessSuiTx(suiUsdc(1n, SUI_USDC.replace('::USDC', '::USDc')))).toMatchObject({ ok: false, reason: 'mainnet_demo_unpriced' });
    expect(reasonOf(sui(suiUsdc(1n, `0x${'0'.repeat(63)}2::sui::SUI`)))).toBe('sui_token_is_sui');
    expect(reasonOf(sui(libraryShape()))).toBe('sui_token_no_type');
  });
});

describe('only the signer’s own send is valued (a direct caller can’t value someone else’s)', () => {
  const value = (amount: bigint, asset: Parameters<typeof usdOf>[1]) => usdOf(amount, asset);
  const OTHER_SOLANA = OTHER.publicKey.toBase58();
  it('Solana and Sui: another signer is mainnet_demo_unknown_call, in assessMainnetDemoDecoded and in each assessor', () => {
    const sol = decoded(solana(solSend(1n)));
    const tok = decoded(solana(solUsdc(1n)));
    const s = decoded(sui(suiSend(1n)));
    const st = decoded(sui(suiUsdc(1n)));
    for (const d of [sol, tok]) {
      expect(assessMainnetDemoDecoded(d, OTHER_SOLANA, NOW)).toMatchObject({ ok: false, reason: 'mainnet_demo_unknown_call', message: DEMO_OTHER_WALLET_WORDS, detail: 'a send from another address', network: { chain: 'solana', network: 'mainnet' } });
      expect(thrown(() => assessSolana(d, OTHER_SOLANA, value))).toEqual({ reason: 'mainnet_demo_unknown_call', message: DEMO_OTHER_WALLET_WORDS, extra: { detail: 'a send from another address' } });
      expect(() => assessSolana(d, SOLANA_USER, value)).not.toThrow();
    }
    for (const d of [s, st]) {
      expect(assessMainnetDemoDecoded(d, OTHER_ADDRESS, NOW)).toMatchObject({ ok: false, reason: 'mainnet_demo_unknown_call', message: DEMO_OTHER_WALLET_WORDS, detail: 'a send from another address', network: { chain: 'sui', network: 'mainnet' } });
      expect(thrown(() => assessSui(d, OTHER_ADDRESS, value))).toEqual({ reason: 'mainnet_demo_unknown_call', message: DEMO_OTHER_WALLET_WORDS, extra: { detail: 'a send from another address' } });
      expect(() => assessSui(d, SUI_USER, value)).not.toThrow();
    }
  });

  it('the approved short lines; each case stays in `detail` (and the token in `token`) for developers', () => {
    expect(DEMO_CANT_VALUE_WORDS).toBe('The demo can’t value this, so it won’t sign it');
    // The Tech Lead's 2026-12-18 wording for a send from another wallet; its case stays in `detail`.
    expect(DEMO_OTHER_WALLET_WORDS).toBe('This send is from another wallet, so the demo won’t sign it.');
    expect(DEMO_NO_PRICE_WORDS).toBe('No price for this token, so the demo won’t sign it');
    // Another network, reached only by a direct caller (the entry point refuses a test network first).
    const devnet = decoded(solana(solSend(1n), 'devnet'));
    const testnet = decoded(sui(suiSend(1n), 'testnet'));
    expect(thrown(() => assessSolana(devnet, SOLANA_USER, value))).toEqual({ reason: 'mainnet_demo_unknown_call', message: DEMO_CANT_VALUE_WORDS, extra: { detail: 'a Solana request for another network' } });
    expect(thrown(() => assessSui(testnet, SUI_USER, value))).toEqual({ reason: 'mainnet_demo_unknown_call', message: DEMO_CANT_VALUE_WORDS, extra: { detail: 'a Sui request for another network' } });
    // Other decimals than the table's (the rule refuses them first on mainnet's list; a direct caller may not have).
    const tok = decoded(solana(solUsdc(1n)));
    if (tok.send !== 'token') throw new Error('fixture');
    const nine = { ...tok, tokenSend: { ...tok.tokenSend, decimals: 9 } };
    expect(thrown(() => assessSolana(nine, SOLANA_USER, value))).toEqual({ reason: 'mainnet_demo_unknown_call', message: DEMO_CANT_VALUE_WORDS, extra: { detail: 'a token send that states other decimals' } });
    expect(assessMainnetDemoDecoded(nine, SOLANA_USER, NOW)).toMatchObject({ ok: false, reason: 'mainnet_demo_unknown_call', message: DEMO_CANT_VALUE_WORDS, detail: 'a token send that states other decimals' });
  });
});

describe('only a request that claims mainnet is valued', () => {
  it('a devnet or testnet request is never a demo network, decoded or not, and is valued by nothing', () => {
    const devnet = decoded(solana(solSend(1n), 'devnet'));
    const testnet = decoded(sui(suiSend(1n), 'testnet'));
    expect(demoNetworkOf(devnet)).toBeNull();
    expect(demoNetworkOf(testnet)).toBeNull();
    expect(assessMainnetDemoDecoded(devnet, SOLANA_USER, NOW, LIVE)).toMatchObject({ ok: false, reason: 'mainnet_not_allowed', network: null });
    expect(assessMainnetDemoDecoded(testnet, SUI_USER, NOW, LIVE)).toMatchObject({ ok: false, reason: 'mainnet_not_allowed', network: null });
    // Through the real decoder and assessMainnetDemo, as the vault calls it today.
    const subject: ApprovalSubject = { kind: 'solana_tx', chain: 'solana', address: SOLANA_USER, context: { solanaNetwork: 'devnet' }, bytes: solSend(1n) };
    expect(demoNetworkOf(decodeApprovalRequest(subject))).toBeNull();
    expect(assessMainnetDemo(subject, NOW, LIVE)).toMatchObject({ ok: false, reason: 'mainnet_not_allowed' });
  });

  it('a mainnet request is the demo’s network; a Solana or Sui message never is', () => {
    expect(demoNetworkOf(decoded(solana(solSend(1n))))).toEqual({ chain: 'solana', network: 'mainnet' });
    expect(demoNetworkOf(decoded(sui(suiSend(1n))))).toEqual({ chain: 'sui', network: 'mainnet' });
    const msg = decodeApprovalRequest({ kind: 'solana_message', chain: 'solana', address: SOLANA_USER, context: {}, bytes: new TextEncoder().encode('hello') });
    expect(demoNetworkOf(msg)).toBeNull();
  });
});

describe('after the table’s validUntilMs', () => {
  it('a SOL send on a fixed SOL price is stale; on a live SOL price it signs', () => {
    expect(assessSol(solSend(1_000_000n), FIXED, AFTER_TABLE)).toMatchObject({ ok: false, reason: 'mainnet_demo_prices_stale' });
    expect(assessSol(solSend(1_000_000n), withLive(['SOL']), AFTER_TABLE)).toMatchObject({ ok: true });
  });

  it('a USDC send on Solana with live USDC and fixed SOL is stale (the fee and the setup fee are in SOL); both live signs', () => {
    expect(assessSol(solUsdc(1_000_000n), withLive(['USDC']), AFTER_TABLE)).toMatchObject({ ok: false, reason: 'mainnet_demo_prices_stale' });
    expect(assessSol(solUsdc(1_000_000n), withLive(['USDC', 'SOL']), AFTER_TABLE)).toMatchObject({ ok: true });
  });

  it('Sui the same: a USDC send with fixed SUI is stale; with SUI and USDC live it signs', () => {
    expect(assessSuiTx(suiUsdc(1_000_000n), withLive(['USDC']), AFTER_TABLE)).toMatchObject({ ok: false, reason: 'mainnet_demo_prices_stale' });
    expect(assessSuiTx(suiUsdc(1_000_000n), withLive(['USDC', 'SUI']), AFTER_TABLE)).toMatchObject({ ok: true });
  });
});
