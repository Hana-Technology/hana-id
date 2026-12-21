// Piece D1 of the Sonic swaps plan: proof that the USDC bridge to Sonic itself changes nothing else. The reader before
// (the frozen copy in sodax-before-s6d1/, piece B2's head) and the reader now give the same reading, refusals and words
// included, for every recorded EVM and Stellar request, every SDK-built payout on Sonic, every SDK-built bridge to
// Sonic (sodax-sonic-bridges.json), and every recorded and built Sui and Solana deposit: with the demo's listing, the
// reviewed one (the partner cards') and the reviewed one without Solana and Sui, in every receivers mode, with and
// without partner fees, now and two hours later.
//
// With the Sonic tokens as each listing's `hub` member, the same holds for every request but a bridge to Sonic: the
// reader before refused its withdrawal of Sonic's USDC as a withdrawal of no member, and the reader now reads it on
// Sonic (as a bridge, or with another refusal). Those are exactly the built bridges to Sonic.
import { describe, expect, it } from 'vitest';
import { base64Decode } from '../src/bytes.ts';
import { decodeApprovalRequest } from '../src/decode/request.ts';
import { MAINNET_DEMO } from '../src/mainnet-demo.ts';
import { SOLANA_MAINNET_GENESIS_HASH, decodeSolanaTransaction } from '../src/solana/codec.ts';
import { type SodaxAssetListing, type SodaxReceivers, readSodaxDeposit, readSodaxSolanaDeposit, readSodaxSuiDeposit } from '../src/sodax-deposit.ts';
import { REVIEWED_SODAX_LISTING } from '../src/sodax-hub-assets.ts';
import { SODAX_SONIC_TOKENS } from '../src/sodax-sonic.ts';
import { SUI_MAINNET_CHAIN_IDENTIFIER, decodeSuiTransactionData } from '../src/sui/codec.ts';
import BRIDGES from './fixtures/sodax-sonic-bridges.json' with { type: 'json' };
import PAYOUTS from './fixtures/sodax-sonic-payouts.json' with { type: 'json' };
import REAL_SOLANA from './fixtures/sodax-solana-deposits.json' with { type: 'json' };
import REAL_SUI from './fixtures/sodax-sui-deposits.json' with { type: 'json' };
import BUILT_SUI from './fixtures/sodax-sui-sdk-built.json' with { type: 'json' };
import { readSodaxDeposit as readBefore, readSodaxSolanaDeposit as readSolanaBefore, readSodaxSuiDeposit as readSuiBefore } from './sodax-before-s6d1/sodax-deposit.ts';
import { BUILT_DEPOSITS, EMPTY_DETAILS, NOW_MS as SOLANA_NOW, fromHex } from './solana-sodax-fixtures.ts';
import { type Captured, NOW, SAMPLE_FIXTURES, SDK_FIXTURES, WALLETS, subjectOf } from './sodax-subjects.ts';
import { base58 } from '@scure/base';

const OTHER_SOLANA = 'GQfGhEZAygXHyvqKG5D8nCyJAzEcSvxezp8w8zcdBHL2';
const RECEIVERS: readonly (SodaxReceivers | undefined)[] = [
  undefined,
  'shown',
  { wallets: WALLETS },
  { wallets: { ...WALLETS, solana: SDK_FIXTURES.solanaUser, sui: SDK_FIXTURES.suiUser } },
  { wallets: { ...WALLETS, solana: OTHER_SOLANA } },
];
const { solana: _solana, sui: _sui, ...NO_SOLANA_OR_SUI } = REVIEWED_SODAX_LISTING;
const LISTINGS: readonly SodaxAssetListing[] = [MAINNET_DEMO, REVIEWED_SODAX_LISTING, NO_SOLANA_OR_SUI];
const WITH_HUB: readonly SodaxAssetListing[] = LISTINGS.map((l) => ({ ...l, hub: SODAX_SONIC_TOKENS }));
const LATER_MS = 2 * 3_600_000;
/** What the reader before says of a bridge to Sonic: its withdrawal of Sonic's USDC matched no member. */
const NO_MEMBER = { kind: 'unread', reason: 'unknown_call', why: 'a bridge withdrawal that differs from the deposit' };

/** The requests that bridge to Sonic: the built ones. */
const BRIDGES_TO_SONIC = new Set([...BRIDGES.evm, ...BRIDGES.stellar, ...BRIDGES.sui, ...BRIDGES.solana].map((p) => p.name));
const NOT_USDC = { kind: 'unread', reason: 'unknown_call', why: 'a bridge of an asset other than USDC' };
const NOT_EITHER = { kind: 'unread', reason: 'unknown_call', why: 'a bridge of an asset other than USDC or USDT' };
const differed = new Set<string>();
const text = (v: unknown): string => JSON.stringify(v, (_, x: unknown) => (typeof x === 'bigint' ? `${x}n` : x));

/**
 * The reading now equals the reading before with no `hub` member; with one, too, unless `name` bridges to Sonic: then
 * the reader before refused it as NO_MEMBER and the reader now may read it otherwise (recorded in `differed`).
 */
function same(name: string, hub: boolean, now: unknown, before: unknown, what: string): void {
  if (hub && BRIDGES_TO_SONIC.has(name) && text(now) !== text(before)) {
    expect(before, what).toStrictEqual(NO_MEMBER);
    differed.add(name);
    return;
  }
  // Since the USDT bridge piece a `hub` member that lists Sonic's USDT (the Sonic tokens do) also reads the USDT bridge, so a
  // bridge-shaped deposit of neither token is refused with words naming both (sodax-s6d5a-differential.test.ts).
  if (hub && text(before) === text(NOT_USDC) && text(now) === text(NOT_EITHER)) return;
  expect(now, what).toStrictEqual(before);
}

const F = SDK_FIXTURES as unknown as Record<string, Captured[] | string>;
const RECORDED: readonly Captured[] = [
  ...(['swaps', 'bridges', 'arbitrumSwaps', 'arbitrumBridges', 'f4Swaps', 'f4Bridges', 'solsuiSwaps', 'solsuiBridges', 'otherChainBridges'] as const).flatMap((k) => F[k] as Captured[]),
  ...SAMPLE_FIXTURES.swaps,
  ...SAMPLE_FIXTURES.bridges,
];
const BUILT_EVM = [...PAYOUTS.evm, ...PAYOUTS.stellar, ...BRIDGES.evm, ...BRIDGES.stellar] as unknown as readonly Captured[];

describe('every EVM and Stellar request reads as before, but a bridge to Sonic with a hub member', () => {
  it('has the fixtures it compares', () => {
    expect(RECORDED.length).toBeGreaterThan(300);
    expect(BUILT_EVM.length).toBe(39 + 7);
  });

  it.each([...RECORDED, ...BUILT_EVM].map((c, i) => [`${i} ${c.name}${c.fee ? ` (${c.fee})` : ''}`, c] as const))('%s', (_n, c) => {
    const s = subjectOf(c);
    const decoded = decodeApprovalRequest(s);
    for (const [hub, listings] of [[false, LISTINGS], [true, WITH_HUB]] as const)
      for (const listing of listings)
        for (const receivers of RECEIVERS)
          for (const fees of [undefined, 'read'] as const)
            for (const nowMs of [NOW, NOW + LATER_MS]) {
              const o = { listing, nowMs, ...(receivers ? { receivers } : {}), ...(fees ? { fees } : {}) };
              same(c.name, hub, readSodaxDeposit(decoded, s.address, o), readBefore(decoded, s.address, o), `${hub ? 'hub' : 'no hub'} ${JSON.stringify(receivers)} ${fees} ${nowMs}`);
            }
  });
});

describe('every Sui deposit reads as before, but a bridge to Sonic with a hub member', () => {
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
    for (const [hub, listings] of [[false, LISTINGS], [true, WITH_HUB]] as const)
      for (const listing of listings)
        for (const receivers of suiReceivers)
          for (const fees of [undefined, 'read'] as const)
            for (const now of [nowMs, nowMs + LATER_MS]) {
              const o = { listing, nowMs: now, ...(receivers ? { receivers } : {}), ...(fees ? { fees } : {}) };
              same(name, hub, readSodaxSuiDeposit(tx, SUI_MAINNET_CHAIN_IDENTIFIER, tx.sender, o), readSuiBefore(tx, SUI_MAINNET_CHAIN_IDENTIFIER, tx.sender, o), `${hub} ${JSON.stringify(receivers)} ${fees} ${now}`);
            }
  });
});

describe('every Solana deposit reads as before, but a bridge to Sonic with a hub member', () => {
  type Real = (typeof REAL_SOLANA.transactions)[number] & { readonly details: string | null };
  const real = (REAL_SOLANA.transactions as readonly Real[]).map((t) => {
    const message = decodeSolanaTransaction(base64Decode(t.transaction)).message;
    return [t.signature, message, t.details === null ? undefined : fromHex(t.details), base58.encode(message.accountKeys[0]!)] as const;
  });
  const built = [...BUILT_DEPOSITS, EMPTY_DETAILS].map((d) => [d.name, d.message, d.data, base58.encode(d.message.accountKeys[0]!)] as const);
  const payouts = [...PAYOUTS.solana, ...BRIDGES.solana].map((d) => [d.name, decodeSolanaTransaction(base64Decode(d.tx.data)).message, fromHex(d.relayData.payload), d.tx.from] as const);

  it.each([...real, ...built, ...payouts])('%s', (name, message, data, signer) => {
    const solanaReceivers: readonly (SodaxReceivers | undefined)[] = [undefined, 'shown', { wallets: { ...WALLETS, solana: signer } }, { wallets: { ...WALLETS, solana: OTHER_SOLANA } }];
    for (const [hub, listings] of [[false, LISTINGS], [true, WITH_HUB]] as const)
      for (const listing of listings)
        for (const receivers of solanaReceivers)
          for (const fees of [undefined, 'read'] as const)
            for (const withData of [data, undefined])
              for (const nowMs of [SOLANA_NOW, SOLANA_NOW + LATER_MS]) {
                const o = { listing, nowMs, ...(receivers ? { receivers } : {}), ...(fees ? { fees } : {}), ...(withData ? { data: withData } : {}) };
                same(name, hub, readSodaxSolanaDeposit(message, SOLANA_MAINNET_GENESIS_HASH, signer, o), readSolanaBefore(message, SOLANA_MAINNET_GENESIS_HASH, signer, o), `${hub} ${JSON.stringify(receivers)} ${fees} ${nowMs}`);
              }
  });
});

describe('the requests that read otherwise', () => {
  // Runs after the three blocks above (vitest runs a file's tests in order): every one that bridges to Sonic, and no
  // other, read otherwise with a hub member.
  it('are exactly the bridges to Sonic', () => {
    expect([...differed].sort()).toEqual([...BRIDGES_TO_SONIC].sort());
  });
});
