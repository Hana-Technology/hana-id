// The Sonic swaps plan's USDT bridge piece: proof that the USDT bridge changes nothing it shouldn't. The readers before (the
// frozen copies in sodax-before-s6d5a/, at piece D1's head with D3) and the readers now give the same reading,
// refusals and words included, for every recorded EVM and Stellar request, every SDK-built payout and bridge on Sonic
// (D1's and D3's), every SDK-built USDT bridge and crossing (sodax-usdt-bridges.json), and every recorded and built Sui
// and Solana deposit: with the demo's listing, the reviewed one (the partner cards') and the reviewed one without
// Solana and Sui; each with no `hub` member, with the Sonic tokens but no USDT, and with Base's and Arbitrum's USDT
// listed too; in every receivers mode, with and without partner fees, now and two hours later.
//
// Only with a listing whose `hub` member lists Sonic's USDT may a reading differ, and then only in two ways, each
// listed below: a request that deposits or pulls USDT (the USDT bridges and the USDT-in crossings; the reader before
// refused each as a bridge of an asset other than USDC), and a bridge-shaped request of another asset, whose words
// now name both tokens ("a bridge of an asset other than USDC or USDT").
import { describe, expect, it } from 'vitest';
import { base64Decode } from '../src/bytes.ts';
import { type DecodedApproval, decodeApprovalRequest } from '../src/decode/request.ts';
import type { DecodedEvmTx } from '../src/decode/evm.ts';
import { MAINNET_DEMO } from '../src/mainnet-demo.ts';
import { SOLANA_MAINNET_GENESIS_HASH, decodeSolanaTransaction } from '../src/solana/codec.ts';
import { type SodaxAssetListing, type SodaxHubListing, type SodaxReceivers, readSodaxDeposit, readSodaxSolanaDeposit, readSodaxSuiDeposit } from '../src/sodax-deposit.ts';
import { REVIEWED_SODAX_LISTING } from '../src/sodax-hub-assets.ts';
import { SODAX_USDT_VAULT_HUB_MEMBER, SODAX_USDT_VAULT_MEMBERS } from '../src/sodax-networks.ts';
import { SODAX_SONIC_TOKENS } from '../src/sodax-sonic.ts';
import { readSodaxSonicBridge } from '../src/sodax-sonic-bridge.ts';
import { SUI_MAINNET_CHAIN_IDENTIFIER, decodeSuiTransactionData } from '../src/sui/codec.ts';
import BRIDGES from './fixtures/sodax-sonic-bridges.json' with { type: 'json' };
import SONIC_START from './fixtures/sodax-sonic-bridge-sdk-built.json' with { type: 'json' };
import PAYOUTS from './fixtures/sodax-sonic-payouts.json' with { type: 'json' };
import REAL_SOLANA from './fixtures/sodax-solana-deposits.json' with { type: 'json' };
import REAL_SUI from './fixtures/sodax-sui-deposits.json' with { type: 'json' };
import BUILT_SUI from './fixtures/sodax-sui-sdk-built.json' with { type: 'json' };
import USDT from './fixtures/sodax-usdt-bridges.json' with { type: 'json' };
import { readSodaxDeposit as readBefore, readSodaxSolanaDeposit as readSolanaBefore, readSodaxSuiDeposit as readSuiBefore } from './sodax-before-s6d5a/sodax-deposit.ts';
import { readSodaxSonicBridge as readSonicBefore } from './sodax-before-s6d5a/sodax-sonic-bridge.ts';
import { BUILT_DEPOSITS, EMPTY_DETAILS, NOW_MS as SOLANA_NOW, fromHex } from './solana-sodax-fixtures.ts';
import { type Captured, NOW, SAMPLE_FIXTURES, SDK_FIXTURES, WALLETS, subjectOf } from './sodax-subjects.ts';
import { serializeTransaction, type Hex } from 'viem';
import { base58 } from '@scure/base';

const OTHER_SOLANA = 'GQfGhEZAygXHyvqKG5D8nCyJAzEcSvxezp8w8zcdBHL2';
const RECEIVERS: readonly (SodaxReceivers | undefined)[] = [
  undefined,
  'shown',
  { wallets: WALLETS },
  { wallets: { ...WALLETS, solana: SDK_FIXTURES.solanaUser, sui: SDK_FIXTURES.suiUser } },
  { wallets: { ...WALLETS, solana: OTHER_SOLANA } },
];
const SONIC_USDT = SODAX_USDT_VAULT_HUB_MEMBER.hubAsset.toLowerCase();
const HUB_WITHOUT_USDT: SodaxHubListing = { ...SODAX_SONIC_TOKENS, tokens: Object.fromEntries(Object.entries(SODAX_SONIC_TOKENS.tokens).filter(([a]) => a.toLowerCase() !== SONIC_USDT)) };
/** `l` with Base's and Arbitrum's USDT listed by their hub assets. */
function withUsdt(l: SodaxAssetListing): SodaxAssetListing {
  const hub = (network: string) => SODAX_USDT_VAULT_MEMBERS.find((m) => m.network === network)!.hubAsset;
  const add = (chainId: 8453 | 42161, token: string, network: string) => ({ ...l.evm[chainId]!, tokens: { ...l.evm[chainId]!.tokens, [token]: { symbol: 'USDT', decimals: 6, sodaxHubAsset: hub(network) } } });
  return { ...l, evm: { ...l.evm, 8453: add(8453, '0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2', 'base'), 42161: add(42161, '0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9', 'arbitrum') } };
}
const { solana: _solana, sui: _sui, ...NO_SOLANA_OR_SUI } = REVIEWED_SODAX_LISTING;
const BASES: readonly SodaxAssetListing[] = [MAINNET_DEMO, REVIEWED_SODAX_LISTING, NO_SOLANA_OR_SUI];
/** Every listing, each with whether it reads the USDT vault (its own `hub` member lists Sonic's USDT). */
const ALL_LISTINGS: readonly (readonly [boolean, SodaxAssetListing])[] = BASES.flatMap((l) =>
  [l, withUsdt(l)].flatMap((x) => [[false, x], [false, { ...x, hub: HUB_WITHOUT_USDT }], [true, { ...x, hub: SODAX_SONIC_TOKENS }]] as const),
);
const LATER_MS = 2 * 3_600_000;

/** The requests that deposit or pull USDT: the built USDT bridges, and the crossings that start with USDT. */
const USDT_IN = new Set([...USDT.evm, ...USDT.sonic, ...USDT.crossings.filter((c) => c.name.split(' → ')[0]!.endsWith('USDT'))].map((p) => p.name));
const NOT_USDC = { kind: 'unread', reason: 'unknown_call', why: 'a bridge of an asset other than USDC' };
const NOT_EITHER = { kind: 'unread', reason: 'unknown_call', why: 'a bridge of an asset other than USDC or USDT' };
/**
 * The refusals a USDT bridge may now meet where the reader before named another asset: a crossing into the USDC vault,
 * a destination whose USDT the listing doesn't list, or a caller that gave no receivers.
 */
const USDT_REFUSALS = new Set(['unknown_call: a bridge call on another contract', 'unknown_call: a bridge withdrawal that differs from the deposit', 'unknown_call: a bridge whose recipient can’t be checked']);
const differed = new Set<string>();
const reworded = new Set<string>();
const text = (v: unknown): string => JSON.stringify(v, (_, x: unknown) => (typeof x === 'bigint' ? `${x}n` : x));

/**
 * The reading now equals the reading before, unless the listing reads USDT (`usdt`); then a request that deposits or
 * pulls USDT may read otherwise where the reader before refused it as NOT_USDC (recorded in `differed`), and any
 * other may name both tokens where the reader before named USDC (recorded in `reworded`).
 */
function same(name: string, usdt: boolean, now: unknown, before: unknown, what: string): void {
  if (usdt && text(now) !== text(before)) {
    expect(before, what).toStrictEqual(NOT_USDC);
    if (USDT_IN.has(name)) {
      // Read now as a USDT bridge, or refused by the USDT bridge's own checks (USDT_REFUSALS).
      const r = now as { kind: string; bridge?: { symbol: string }; reason?: string; why?: string };
      if (r.kind === 'bridge') expect(r.bridge?.symbol, what).toBe('USDT');
      else expect([USDT_REFUSALS.has(`${r.reason}: ${r.why}`), text(now)], what).toEqual([true, text(now)]);
      differed.add(name);
    } else {
      expect(now, what).toStrictEqual(NOT_EITHER);
      reworded.add(name);
    }
    return;
  }
  expect(now, what).toStrictEqual(before);
}

const F = SDK_FIXTURES as unknown as Record<string, Captured[] | string>;
const RECORDED: readonly Captured[] = [
  ...(['swaps', 'bridges', 'arbitrumSwaps', 'arbitrumBridges', 'f4Swaps', 'f4Bridges', 'solsuiSwaps', 'solsuiBridges', 'otherChainBridges'] as const).flatMap((k) => F[k] as Captured[]),
  ...SAMPLE_FIXTURES.swaps,
  ...SAMPLE_FIXTURES.bridges,
];
type UsdtBuilt = { name: string; built: boolean; chain?: string; amount?: string; tx?: { to: Hex; value: string; data: Hex } };
const usdtSpoke = [...USDT.evm, ...(USDT.crossings as UsdtBuilt[]).filter((c) => c.chain === 'base')].map((c) => ({ name: c.name, chain: c.chain as 'base', amount: c.amount!, tx: { to: c.tx!.to, value: c.tx!.value, data: c.tx!.data } }));
const BUILT_EVM = [...PAYOUTS.evm, ...PAYOUTS.stellar, ...BRIDGES.evm, ...BRIDGES.stellar, ...usdtSpoke] as unknown as readonly Captured[];

describe('every EVM and Stellar request reads as before, but USDT with a listing that reads it', () => {
  it('has the fixtures it compares', () => {
    expect(RECORDED.length).toBeGreaterThan(300);
    expect(BUILT_EVM.length).toBe(39 + 7 + 8 + 5);
  });

  it.each([...RECORDED, ...BUILT_EVM].map((c, i) => [`${i} ${c.name}${c.fee ? ` (${c.fee})` : ''}`, c] as const))('%s', (_n, c) => {
    const s = subjectOf(c);
    const decoded = decodeApprovalRequest(s);
    for (const [usdt, listing] of ALL_LISTINGS)
      for (const receivers of RECEIVERS)
        for (const fees of [undefined, 'read'] as const)
          for (const nowMs of [NOW, NOW + LATER_MS]) {
            const o = { listing, nowMs, ...(receivers ? { receivers } : {}), ...(fees ? { fees } : {}) };
            same(c.name, usdt, readSodaxDeposit(decoded, s.address, o), readBefore(decoded, s.address, o), `${usdt} ${JSON.stringify(receivers)} ${fees} ${nowMs}`);
          }
  });
});

describe('every route on Sonic reads as before, but USDT with a listing that reads it', () => {
  const routes = [...SONIC_START.bridges, ...USDT.sonic, ...(USDT.crossings as UsdtBuilt[]).filter((c) => c.chain === 'sonic')].map((b) => [b.name, b.tx!.data as Hex] as const);
  const decodedOf = (data: Hex): DecodedEvmTx => {
    const bytes = Buffer.from(serializeTransaction({ type: 'eip1559', chainId: 146, nonce: 1, maxFeePerGas: 1_000_000n, maxPriorityFeePerGas: 1n, gas: 600_000n, to: '0xC67C3e55c665E78b25dc9829B3Aa5af47d914733', value: 0n, data }).slice(2), 'hex');
    return (decodeApprovalRequest({ kind: 'evm_tx', chain: 'evm', address: SONIC_START.user, context: { chainId: 146 }, bytes }) as Extract<DecodedApproval, { kind: 'evm_tx' }>).tx;
  };
  it('has the routes it compares', () => expect(routes.length).toBe(5 + 4 + 2));
  it.each(routes)('%s', (name, data) => {
    const tx = decodedOf(data);
    for (const [usdt, listing] of ALL_LISTINGS)
      for (const receivers of RECEIVERS) {
        const o = { listing, ...(receivers ? { receivers } : {}) };
        same(name, usdt, readSodaxSonicBridge(tx, SONIC_START.user, o), readSonicBefore(tx, SONIC_START.user, o), `${usdt} ${JSON.stringify(receivers)}`);
      }
  });
});

describe('every Sui deposit reads as before, with every listing', () => {
  const ALL = [
    ...REAL_SUI.transactions.map((t) => [t.digest, t.transactionData] as const),
    ...BUILT_SUI.transactions.map((t) => [t.name, t.transactionData] as const),
    ...PAYOUTS.sui.map((t) => [t.name, t.transactionData] as const),
    ...BRIDGES.sui.map((t) => [t.name, t.transactionData] as const),
  ];
  const suiReceivers: readonly (SodaxReceivers | undefined)[] = [undefined, 'shown', { wallets: { evm: BUILT_SUI.evmUser, stellar: BUILT_SUI.stellarUser, sui: BUILT_SUI.user } }, { wallets: { evm: BUILT_SUI.evmUser, stellar: BUILT_SUI.stellarUser } }];
  const nowMs = (Number(BUILT_SUI.deadline) - 600) * 1000;

  it.each(ALL)('%s', (name, data) => {
    const tx = decodeSuiTransactionData(base64Decode(data));
    for (const [usdt, listing] of ALL_LISTINGS)
        for (const receivers of suiReceivers)
          for (const fees of [undefined, 'read'] as const)
            for (const now of [nowMs, nowMs + LATER_MS]) {
              const o = { listing, nowMs: now, ...(receivers ? { receivers } : {}), ...(fees ? { fees } : {}) };
              same(name, usdt, readSodaxSuiDeposit(tx, SUI_MAINNET_CHAIN_IDENTIFIER, tx.sender, o), readSuiBefore(tx, SUI_MAINNET_CHAIN_IDENTIFIER, tx.sender, o), `${usdt} ${JSON.stringify(receivers)} ${fees} ${now}`);
            }
  });
});

describe('every Solana deposit reads as before, with every listing', () => {
  type Real = (typeof REAL_SOLANA.transactions)[number] & { readonly details: string | null };
  const real = (REAL_SOLANA.transactions as readonly Real[]).map((t) => {
    const message = decodeSolanaTransaction(base64Decode(t.transaction)).message;
    return [t.signature, message, t.details === null ? undefined : fromHex(t.details), base58.encode(message.accountKeys[0]!)] as const;
  });
  const built = [...BUILT_DEPOSITS, EMPTY_DETAILS].map((d) => [d.name, d.message, d.data, base58.encode(d.message.accountKeys[0]!)] as const);
  const payouts = [...PAYOUTS.solana, ...BRIDGES.solana].map((d) => [d.name, decodeSolanaTransaction(base64Decode(d.tx.data)).message, fromHex(d.relayData.payload), d.tx.from] as const);

  it.each([...real, ...built, ...payouts])('%s', (name, message, data, signer) => {
    const solanaReceivers: readonly (SodaxReceivers | undefined)[] = [undefined, 'shown', { wallets: { ...WALLETS, solana: signer } }, { wallets: { ...WALLETS, solana: OTHER_SOLANA } }];
    for (const [usdt, listing] of ALL_LISTINGS)
        for (const receivers of solanaReceivers)
          for (const fees of [undefined, 'read'] as const)
            for (const withData of [data, undefined])
              for (const nowMs of [SOLANA_NOW, SOLANA_NOW + LATER_MS]) {
                const o = { listing, nowMs, ...(receivers ? { receivers } : {}), ...(fees ? { fees } : {}), ...(withData ? { data: withData } : {}) };
                same(name, usdt, readSodaxSolanaDeposit(message, SOLANA_MAINNET_GENESIS_HASH, signer, o), readSolanaBefore(message, SOLANA_MAINNET_GENESIS_HASH, signer, o), `${usdt} ${JSON.stringify(receivers)} ${fees} ${nowMs}`);
              }
  });
});

describe('the requests that read otherwise', () => {
  // Runs after the blocks above (vitest runs a file's tests in order).
  it('are exactly the requests that deposit or pull USDT', () => {
    expect([...differed].sort()).toEqual([...USDT_IN].sort());
  });
  it('and those whose words now name USDT too: bridge-shaped requests of another asset, none read either way', () => {
    // Whatever they are, they were refused before and are refused now, with the same reason.
    for (const name of reworded) expect(USDT_IN.has(name), name).toBe(false);
    // One: a real Solana deposit of SOL whose hub data is four calls (sodax-solana-deposits.json), refused either way.
    expect([...reworded].sort()).toEqual(['2GJgJEHJftHo6wtSMf3wgywCDA9rxX5Pqew6XDtEQBARYJTUdGvtDiarQf9CF2uisgsK82YFYWq2t6usUAeCogHf']);
  });
});
