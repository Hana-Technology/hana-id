// Piece M6b's proof of no behaviour change for every caller today: Solana became a Sodax spoke network (its row and
// pins, its USDC vault member, its two hub assets, and readSodaxSolanaDeposit, which nothing calls). The reader before
// M6b (sodax-before-m6b/, frozen copies of sodax-deposit.ts and sodax-networks.ts) and the reader after it agree on
// every EVM and Stellar request in every recorded fixture (the SDK's, Arbitrum's, piece F4's, stage A1's swaps and
// bridges to Solana and Sui, the bridges to Monad, and the sample partner's), with the demo's listing, the reviewed
// one and the reviewed one without Solana and Sui (the same listing given to both readers: the reviewed listing's own
// change is the listing equality test's, reviewed-programs-sui.test.ts), in every receivers mode (none, 'shown', the user's wallets without and with Solana and Sui addresses, someone
// else's Solana address), with and without partner fees, now and two hours later; and on every Sui deposit, real and
// SDK-built. A Solana payout is still read only where the receivers can receive on Solana, and readSodaxDeposit still
// reads nothing signed on Solana.
import { describe, expect, it } from 'vitest';
import { base64Decode } from '../src/bytes.ts';
import { decodeApprovalRequest } from '../src/decode/request.ts';
import { MAINNET_DEMO } from '../src/mainnet-demo.ts';
import { type SodaxAssetListing, type SodaxReceivers, SODAX, readSodaxDeposit, readSodaxSuiDeposit } from '../src/sodax-deposit.ts';
import { REVIEWED_SODAX_LISTING } from '../src/sodax-hub-assets.ts';
import { SUI_MAINNET_CHAIN_IDENTIFIER, decodeSuiTransactionData } from '../src/sui/codec.ts';
import REAL_SUI from './fixtures/sodax-sui-deposits.json' with { type: 'json' };
import BUILT_SUI from './fixtures/sodax-sui-sdk-built.json' with { type: 'json' };
import { SODAX as SODAX_BEFORE, readSodaxDeposit as readBefore, readSodaxSuiDeposit as readSuiBefore } from './sodax-before-m6b/sodax-deposit.ts';
import { expiredSwap, flooredReading } from './deadline-floor.ts';
import { type Captured, NOW, SAMPLE_FIXTURES, SDK_FIXTURES, WALLETS, subjectOf } from './sodax-subjects.ts';

const OTHER_SOLANA = 'GQfGhEZAygXHyvqKG5D8nCyJAzEcSvxezp8w8zcdBHL2';
const RECEIVERS: readonly (SodaxReceivers | undefined)[] = [
  undefined,
  'shown',
  { wallets: WALLETS },
  { wallets: { ...WALLETS, solana: SDK_FIXTURES.solanaUser, sui: SDK_FIXTURES.suiUser } },
  { wallets: { ...WALLETS, solana: OTHER_SOLANA } },
];
const { solana: _solana, sui: _sui, ...NO_SOLANA_OR_SUI } = REVIEWED_SODAX_LISTING;
/** The demo's listing, the reviewed one, and the reviewed one without Solana and Sui (no payout there, whatever the receivers). */
const LISTINGS: readonly SodaxAssetListing[] = [MAINNET_DEMO, REVIEWED_SODAX_LISTING, NO_SOLANA_OR_SUI];
const LATER = NOW + 2 * 3_600_000;

const F = SDK_FIXTURES as unknown as Record<string, Captured[] | string>;
const ALL: readonly Captured[] = [
  ...(['swaps', 'bridges', 'arbitrumSwaps', 'arbitrumBridges', 'f4Swaps', 'f4Bridges', 'solsuiSwaps', 'solsuiBridges', 'otherChainBridges'] as const).flatMap((k) => F[k] as Captured[]),
  ...SAMPLE_FIXTURES.swaps,
  ...SAMPLE_FIXTURES.bridges,
];

describe('every recorded EVM and Stellar request reads the same before and after piece M6b', () => {
  it('has the fixtures it compares, Solana payouts among them', () => {
    expect(ALL.length).toBeGreaterThan(300);
    expect((F.solsuiSwaps as Captured[]).some((c) => c.name.includes('Solana'))).toBe(true);
    expect((F.solsuiBridges as Captured[]).some((c) => c.name.includes('Solana'))).toBe(true);
  });

  it.each(ALL.map((c, i) => [`${i} ${c.name}${c.fee ? ` (${c.fee})` : ''}`, c] as const))('%s', (_n, c) => {
    const s = subjectOf(c);
    const decoded = decodeApprovalRequest(s);
    for (const listing of LISTINGS) {
      for (const receivers of RECEIVERS) {
        for (const fees of [undefined, 'read'] as const) {
          for (const nowMs of [NOW, LATER]) {
            const o = { listing, nowMs, ...(receivers ? { receivers } : {}), ...(fees ? { fees } : {}) };
            // Two hours later every recorded swap's deadline has passed: today's reader refuses it where the frozen one read it.
            expect(readSodaxDeposit(decoded, s.address, o)).toStrictEqual(flooredReading(readBefore(decoded, s.address, o), expiredSwap(decoded, s.address, nowMs), receivers));
          }
        }
      }
    }
  });

  it('moves Solana’s USDC member from the payout members to the spoke members, unchanged, and adds Solana’s row last', () => {
    expect(SODAX.bridge.usdc.slice(0, -1)).toEqual(SODAX_BEFORE.bridge.usdc);
    expect(SODAX.bridge.usdc.at(-1)).toEqual(SODAX_BEFORE.bridge.payoutUsdc.find((m) => m.chain === 'solana'));
    expect(SODAX_BEFORE.bridge.payoutUsdc).toHaveLength(1);
    expect(Object.hasOwn(SODAX.bridge, 'payoutUsdc')).toBe(false);
    const { networks, bridge, ...rest } = SODAX;
    const { networks: networksBefore, bridge: bridgeBefore, ...restBefore } = SODAX_BEFORE;
    expect(rest).toEqual(restBefore);
    expect(networks.slice(0, -1)).toEqual(networksBefore);
    expect(networks.at(-1)).toMatchObject({ id: 'solana', kind: 'solana', relayChainId: 1 });
    expect([bridge.vault, bridge.hubAssetManager]).toEqual([bridgeBefore.vault, bridgeBefore.hubAssetManager]);
  });

  it('a swap or bridge to Solana reads only with a listing that has Solana, even when the receivers name a Solana wallet', () => {
    const toSolana = [...(F.solsuiBridges as Captured[]), ...(F.solsuiSwaps as Captured[])].filter((c) => c.name.includes('Solana'));
    expect(toSolana.length).toBeGreaterThan(0);
    const receivers = { wallets: { ...WALLETS, solana: SDK_FIXTURES.solanaUser } };
    for (const c of toSolana) {
      const s = subjectOf(c);
      const decoded = decodeApprovalRequest(s);
      const read = (listing: SodaxAssetListing) => readSodaxDeposit(decoded, s.address, { listing, nowMs: NOW, receivers, fees: 'read' });
      expect(read(REVIEWED_SODAX_LISTING).kind, c.name).toBe(c.name.toLowerCase().includes('bridge') || (F.solsuiBridges as Captured[]).includes(c) ? 'bridge' : 'swap');
      const without = read(NO_SOLANA_OR_SUI);
      expect(without.kind, c.name).toBe('unread');
      expect(without, c.name).toStrictEqual(readBefore(decoded, s.address, { listing: NO_SOLANA_OR_SUI, nowMs: NOW, receivers, fees: 'read' }));
    }
  });

  it('still reads nothing signed on Solana or Sui as a whole request', () => {
    // readSodaxDeposit has no Solana or Sui branch: a request of any other kind is `not_sodax`, before and after.
    for (const listing of LISTINGS) {
      const o = { listing, nowMs: NOW, receivers: 'shown' as const };
      for (const kind of ['solana_tx', 'sui_tx', 'solana_message'] as const) {
        const decoded = { kind } as never;
        expect(readSodaxDeposit(decoded, WALLETS.evm, o)).toEqual({ kind: 'not_sodax' });
        expect(readBefore(decoded, WALLETS.evm, o)).toEqual({ kind: 'not_sodax' });
      }
    }
  });
});

describe('every recorded Sui deposit reads the same before and after piece M6b', () => {
  const SUI_ALL = [...REAL_SUI.transactions.map((t) => [t.digest, t.transactionData] as const), ...BUILT_SUI.transactions.map((t) => [t.name, t.transactionData] as const)];
  const suiReceivers: readonly (SodaxReceivers | undefined)[] = [undefined, 'shown', { wallets: { evm: BUILT_SUI.evmUser, stellar: BUILT_SUI.stellarUser, sui: BUILT_SUI.user } }, { wallets: { evm: BUILT_SUI.evmUser, stellar: BUILT_SUI.stellarUser, sui: BUILT_SUI.user, solana: OTHER_SOLANA } }];
  const nowMs = (Number(BUILT_SUI.deadline) - 600) * 1000;

  it.each(SUI_ALL)('%s', (_n, data) => {
    const tx = decodeSuiTransactionData(base64Decode(data));
    const signers = [BUILT_SUI.user, tx.sender];
    for (const listing of LISTINGS) {
      for (const receivers of suiReceivers) {
        for (const fees of [undefined, 'read'] as const) {
          for (const signer of signers) {
            const o = { listing, nowMs, ...(receivers ? { receivers } : {}), ...(fees ? { fees } : {}) };
            expect(readSodaxSuiDeposit(tx, SUI_MAINNET_CHAIN_IDENTIFIER, signer, o)).toStrictEqual(readSuiBefore(tx, SUI_MAINNET_CHAIN_IDENTIFIER, signer, o));
          }
        }
      }
    }
  });
});
