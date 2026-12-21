// Swaps that start on Sonic (piece B1 of the Sonic swaps plan), as @sodax/sdk 2.4.0 builds them in raw mode: one
// `createIntent` from the user's own address on Sodax's intents contract (core's sodax-sonic-sdk-built.json, rebuilt
// here from the installed SDK when it is there, byte for byte). Core's reader reads each as the swap it is. Nothing
// here signs or sends: the provider has no Sonic path yet.
//
// The rebuild test needs @sodax/sdk installed: SODAX_SDK_DIR, else ~/Documents/hana-id-sample-partner. Where it isn't,
// that one test is skipped, unless REQUIRE_SODAX_SDK=1 is set, which makes it fail instead:
//
//   REQUIRE_SODAX_SDK=1 pnpm --filter @hana-id/sodax exec vitest run test/sonic-sodax-intent.test.ts
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { MAINNET_DEMO } from '../../core/src/mainnet-demo.ts';
import { SODAX_SONIC, SODAX_SONIC_TOKENS, sodaxSonicRouterWallet } from '../../core/src/sodax-sonic.ts';
import { readSodaxSonicIntent } from '../../core/src/sodax-sonic-intent.ts';
import type { DecodedEvmTx } from '../../core/src/decode/evm.ts';

const FIXTURES = fileURLToPath(new URL('../../core/test/fixtures/', import.meta.url));
interface BuiltSwap {
  name: string;
  built: true;
  tx: { from: string; to: string; value: string; data: string };
  intent: Record<string, unknown>;
}
interface BuiltFile {
  sdk: string;
  user: string;
  routerWallet: string;
  nowSeconds: string;
  swaps: BuiltSwap[];
}
const BUILT = JSON.parse(readFileSync(`${FIXTURES}sodax-sonic-sdk-built.json`, 'utf8')) as BuiltFile;
const WALLETS = {
  evm: '0xCD2a3d9F938E13CD947Ec05AbC7FE734Df8DD826',
  stellar: 'GDVEU3DD4KOFECV66VIHWEZOYX4ZKR3WV27L464SIIPOU2IUI3JCZA57',
  solana: 'GmaDrppBC7P5ARKV8g3djiwP89vz1jLK23V2GBjuAEGB',
  sui: '0x6c889013fb165a3a991a62d706af2435d3145a2655347074db6fc94b0eb97ad3',
} as const;

/** The SDK's installed copy: SODAX_SDK_DIR, else the sample partner's checkout beside this one. */
const SDK_DIR = process.env.SODAX_SDK_DIR ?? `${homedir()}/Documents/hana-id-sample-partner`;
const SDK_FOUND = existsSync(`${SDK_DIR}/node_modules/@sodax/sdk/dist/index.mjs`);
/** REQUIRE_SODAX_SDK=1: the rebuild must run (it fails, rather than skips, when the SDK isn't there). */
const SDK_REQUIRED = process.env.REQUIRE_SODAX_SDK === '1';

/** The SDK's raw transaction as the decoder gives it (EIP-1559 on 146; gas made up). */
const decoded = (tx: BuiltSwap['tx']): DecodedEvmTx => ({
  type: 'eip1559',
  chainId: 146n,
  nonce: 0n,
  gasLimit: 300_000n,
  maxPriorityFeePerGas: 1n,
  maxFeePerGas: 1_000_000n,
  accessList: [],
  to: tx.to,
  value: BigInt(tx.value),
  data: tx.data,
  selector: tx.data.slice(0, 10),
  call: null,
  maxFeeWei: 300_000n * 1_000_000n,
});

describe('the SDK-built Sonic swaps (sodax-sonic-sdk-built.json)', () => {
  it('are @sodax/sdk 2.4.0’s: one transaction from the user to the intents contract, S as the value only for S', () => {
    expect(BUILT.sdk).toBe('2.4.0');
    expect(BUILT.routerWallet).toBe(sodaxSonicRouterWallet(BUILT.user));
    expect(BUILT.swaps.map((s) => s.name)).toEqual(['Sonic S → Base USDC', 'Sonic USDC → Arbitrum ETH', 'Sonic wS → Stellar XLM', 'Sonic USDT → Solana SOL', 'Sonic WETH → Sui SUI']);
    for (const s of BUILT.swaps) {
      expect([s.tx.from, s.tx.to], s.name).toEqual([BUILT.user, SODAX_SONIC.intents]);
      expect(s.tx.value, s.name).toBe(s.intent.native ? s.intent.inputAmount : '0');
    }
  });

  it('core’s reader reads each as a swap of its whole input, created by the user’s own Sodax wallet on Sonic', () => {
    for (const s of BUILT.swaps) {
      const r = readSodaxSonicIntent(decoded(s.tx), BUILT.user, { listing: { ...MAINNET_DEMO, hub: SODAX_SONIC_TOKENS }, receivers: { wallets: WALLETS }, nowMs: Number(BUILT.nowSeconds) * 1000 });
      expect(r.kind === 'swap' ? [r.creator, r.amount.toString(), r.swap.inputAmount.toString()] : r, s.name).toEqual([BUILT.routerWallet, s.intent.inputAmount, s.intent.inputAmount]);
    }
  });

  it.skipIf(!SDK_FOUND && !SDK_REQUIRED)('the installed SDK builds them again, byte for byte (offline)', async () => {
    expect(SDK_FOUND, `REQUIRE_SODAX_SDK=1 but no @sodax/sdk in ${SDK_DIR}/node_modules (set SODAX_SDK_DIR)`).toBe(true);
    const capture = (await import(`${FIXTURES}capture-sodax-sonic-sdk.mjs`)) as { buildSodaxSonicIntents: (dir: string) => Promise<BuiltFile & { about: string }> };
    const again = await capture.buildSodaxSonicIntents(SDK_DIR);
    expect(again).toEqual({ about: (BUILT as BuiltFile & { about: string }).about, ...BUILT });
  });
});
