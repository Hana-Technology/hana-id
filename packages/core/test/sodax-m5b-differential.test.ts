// Piece M5b's proof of no behaviour change for every caller today: Sui became a Sodax spoke network (its row, its USDC
// vault member, its two hub assets, and readSodaxSuiDeposit, which nothing calls). The reader before M5b
// (sodax-before-m5b/, frozen copies of sodax-deposit.ts and sodax-networks.ts at the M5a head) and the reader after it
// agree on every EVM and Stellar request in every recorded fixture (the SDK's, Arbitrum's, piece F4's, stage A1's
// swaps and bridges to Solana and Sui, the bridges to Monad, and the sample partner's), with the demo's listing and the
// reviewed one, in every receivers mode (none, 'shown', the user's wallets without and with Solana and Sui addresses,
// someone else's Sui address), with and without partner fees, now and two hours later. A Sui payout is still read only
// where the receivers can receive on Sui, and readSodaxDeposit still reads nothing signed on Sui.
import { describe, expect, it } from 'vitest';
import { decodeApprovalRequest } from '../src/decode/request.ts';
import { MAINNET_DEMO } from '../src/mainnet-demo.ts';
import { type SodaxAssetListing, type SodaxReceivers, SODAX, readSodaxDeposit } from '../src/sodax-deposit.ts';
import { REVIEWED_SODAX_LISTING } from '../src/sodax-hub-assets.ts';
import { SODAX as SODAX_BEFORE, readSodaxDeposit as readBefore } from './sodax-before-m5b/sodax-deposit.ts';
import { type Captured, NOW, SAMPLE_FIXTURES, SDK_FIXTURES, WALLETS, subjectOf } from './sodax-subjects.ts';

const OTHER_SUI = `0x${'ab'.repeat(32)}`;
const RECEIVERS: readonly (SodaxReceivers | undefined)[] = [
  undefined,
  'shown',
  { wallets: WALLETS },
  { wallets: { ...WALLETS, solana: SDK_FIXTURES.solanaUser, sui: SDK_FIXTURES.suiUser } },
  { wallets: { ...WALLETS, sui: OTHER_SUI } },
];
const LISTINGS: readonly SodaxAssetListing[] = [MAINNET_DEMO, REVIEWED_SODAX_LISTING];
const LATER = NOW + 2 * 3_600_000;

const F = SDK_FIXTURES as unknown as Record<string, Captured[] | string>;
const ALL: readonly Captured[] = [
  ...(['swaps', 'bridges', 'arbitrumSwaps', 'arbitrumBridges', 'f4Swaps', 'f4Bridges', 'solsuiSwaps', 'solsuiBridges', 'otherChainBridges'] as const).flatMap((k) => F[k] as Captured[]),
  ...SAMPLE_FIXTURES.swaps,
  ...SAMPLE_FIXTURES.bridges,
];

describe('every recorded EVM and Stellar request reads the same before and after piece M5b', () => {
  it('has the fixtures it compares', () => {
    expect(ALL.length).toBeGreaterThan(300);
    expect((F.solsuiSwaps as Captured[]).some((c) => c.name.includes('Sui'))).toBe(true);
  });

  it.each(ALL.map((c, i) => [`${i} ${c.name}${c.fee ? ` (${c.fee})` : ''}`, c] as const))('%s', (_n, c) => {
    const s = subjectOf(c);
    const decoded = decodeApprovalRequest(s);
    for (const listing of LISTINGS) {
      for (const receivers of RECEIVERS) {
        for (const fees of [undefined, 'read'] as const) {
          for (const nowMs of [NOW, LATER]) {
            const o = { listing, nowMs, ...(receivers ? { receivers } : {}), ...(fees ? { fees } : {}) };
            expect(readSodaxDeposit(decoded, s.address, o)).toStrictEqual(readBefore(decoded, s.address, o));
          }
        }
      }
    }
  });

  it('moves Sui’s USDC member from the payout members to the spoke members, unchanged, and nothing else', () => {
    expect([...SODAX.bridge.usdc, ...SODAX.bridge.payoutUsdc]).toEqual(expect.arrayContaining([...SODAX_BEFORE.bridge.usdc, ...SODAX_BEFORE.bridge.payoutUsdc]));
    expect(SODAX.bridge.usdc.length + SODAX.bridge.payoutUsdc.length).toBe(SODAX_BEFORE.bridge.usdc.length + SODAX_BEFORE.bridge.payoutUsdc.length);
    expect(SODAX.bridge.usdc.slice(0, -1)).toEqual(SODAX_BEFORE.bridge.usdc);
    expect(SODAX.bridge.usdc.at(-1)).toEqual(SODAX_BEFORE.bridge.payoutUsdc.find((m) => m.chain === 'sui'));
    const { networks, bridge, ...rest } = SODAX;
    const { networks: networksBefore, bridge: bridgeBefore, ...restBefore } = SODAX_BEFORE;
    expect(rest).toEqual(restBefore);
    expect(networks.slice(0, -1)).toEqual(networksBefore);
    expect([bridge.vault, bridge.hubAssetManager]).toEqual([bridgeBefore.vault, bridgeBefore.hubAssetManager]);
  });
});
