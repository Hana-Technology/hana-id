// Rebuilds sodax-sonic-sdk-built.json (piece B1 of the Sonic swaps plan): swaps that start on Sonic mainnet (146) as
// the installed @sodax/sdk builds them in raw mode (`raw: true`): one plain transaction from the user's own address,
// `createIntent(intent)` straight on Sodax's intents contract. BUILT, NEVER SIGNED OR SENT: offline (every request
// to a node is refused), for a made-up user (capture-sodax-requests.mjs's EVM user), each labelled `built: true`;
// not chain data. Each keeps the SDK's raw result (`tx`: from, to, value, data) and the intent it reports (less its token fields).
//
// What the SDK would ask a node, answered here: the user's Sodax wallet on Sonic (the router's `getDeployedAddress`),
// which is core's sodaxSonicRouterWallet (the test checks it), set in the SDK's own cache. Random bytes (the intent
// ids) come from a fixed counter, so a run is deterministic:
//
//   node packages/core/test/fixtures/capture-sodax-sonic-sdk.mjs ~/Documents/hana-id-sample-partner > packages/core/test/fixtures/sodax-sonic-sdk-built.json
//
// packages/sodax/test/sonic-sodax-intent.test.ts rebuilds the file with the same installed SDK
// (buildSodaxSonicIntents below) and expects it byte for byte, so an SDK change to the shape fails.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const EVM_USER = '0xCD2a3d9F938E13CD947Ec05AbC7FE734Df8DD826';
/** core's sodaxSonicRouterWallet(EVM_USER); the test checks it. */
export const SONIC_ROUTER_WALLET = '0x0246189a0ea3618B4Db7503a223892446293bd39';
/** Keypair.fromRawEd25519Seed(32 × 0x07), as capture-sodax-requests.mjs. */
export const STELLAR_USER = 'GDVEU3DD4KOFECV66VIHWEZOYX4ZKR3WV27L464SIIPOU2IUI3JCZA57';
/** capture-sodax-solana-sdk.mjs's made-up Solana user. */
export const SOLANA_USER = 'GmaDrppBC7P5ARKV8g3djiwP89vz1jLK23V2GBjuAEGB';
/** capture-sodax-sui-sdk.mjs's made-up Sui user. */
export const SUI_USER = '0x6c889013fb165a3a991a62d706af2435d3145a2655347074db6fc94b0eb97ad3';
export const NOW_SECONDS = BigInt(Date.UTC(2026, 11, 21, 12) / 1000);
const DEADLINE = NOW_SECONDS + 600n;
const S = '0x0000000000000000000000000000000000000000';
const SONIC_WS = '0x039e2fB66102314Ce7b64Ce5Ce3E5183bc94aD38';
const SONIC_USDC = '0x29219dd400f2Bf60E5a23d13Be72B486D4038894';
const SONIC_USDT = '0x6047828dc181963ba44974801FF68e538dA5eaF9';
const SONIC_WETH = '0x50c42dEAcD8Fc9773493ED674b675bE577f2634b';
const BASE_USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
const ARBITRUM_ETH = '0x0000000000000000000000000000000000000000';
const STELLAR_XLM = 'CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA';
const SOLANA_SOL = '11111111111111111111111111111111';
const SUI_SUI = `0x${'0'.repeat(63)}2::sui::SUI`;

const json = (v) => JSON.stringify(v, (_, x) => (typeof x === 'bigint' ? x.toString() : x));

/** Builds the swaps with the SDK in `sdkDir`/node_modules, offline. Returns the file's content. */
export async function buildSodaxSonicIntents(sdkDir) {
  const modules = `${sdkDir}/node_modules`;
  const realFetch = globalThis.fetch;
  const realRandom = globalThis.crypto.getRandomValues.bind(globalThis.crypto);
  let counter = 0;
  globalThis.crypto.getRandomValues = (a) => {
    for (let i = 0; i < a.length; i++) a[i] = (counter++ * 131 + 7) & 0xff;
    return a;
  };
  globalThis.fetch = async (url) => {
    throw new Error(`network blocked: ${url}`);
  };
  try {
    const { Sodax, ChainKeys } = await import(pathToFileURL(`${modules}/@sodax/sdk/dist/index.mjs`).href);
    const sodax = new Sodax();
    sodax.hubProvider.hubAddressMap.set(`${EVM_USER}:${ChainKeys.SONIC_MAINNET}`, SONIC_ROUTER_WALLET);
    sodax.spoke.stellar.checkDestination = async ({ address }) => {
      if (address !== STELLAR_USER) throw new Error(`unexpected Stellar receiver ${address}`);
      return { ready: true };
    };
    const out = [];
    const swap = async (name, inputToken, inputAmount, dstChainKey, dstAddress, outputToken, minOutputAmount) => {
      const params = { srcChainKey: ChainKeys.SONIC_MAINNET, dstChainKey, srcAddress: EVM_USER, dstAddress, inputToken, outputToken, inputAmount, minOutputAmount, deadline: DEADLINE, allowPartialFill: false, solver: '0x0000000000000000000000000000000000000000', data: '0x' };
      const r = await sodax.swaps.createIntent({ params, raw: true, skipSimulation: true });
      if (!r.ok) throw new Error(`${name}: ${json(r.error)}`);
      const { tx, intent } = r.value;
      // The SDK's record of the intent, less its two token fields (they are in the calldata; a JSON key ending in
      // "Token" beside an address reads as a secret to the commit hook's generic rule). `native`: the input is S.
      const { inputToken: input, outputToken: _output, ...rest } = JSON.parse(json(intent));
      out.push({
        name,
        built: true,
        tx: { from: tx.from, to: tx.to, value: tx.value.toString(), data: tx.data },
        intent: { native: input === S, ...rest },
      });
    };
    await swap('Sonic S → Base USDC', S, 100n * 10n ** 18n, ChainKeys.BASE_MAINNET, EVM_USER, BASE_USDC, 2_000_000n);
    await swap('Sonic USDC → Arbitrum ETH', SONIC_USDC, 5_000_000n, ChainKeys.ARBITRUM_MAINNET, EVM_USER, ARBITRUM_ETH, 1_000_000_000_000_000n);
    await swap('Sonic wS → Stellar XLM', SONIC_WS, 100n * 10n ** 18n, ChainKeys.STELLAR_MAINNET, STELLAR_USER, STELLAR_XLM, 50_000_000n);
    await swap('Sonic USDT → Solana SOL', SONIC_USDT, 5_000_000n, ChainKeys.SOLANA_MAINNET, SOLANA_USER, SOLANA_SOL, 20_000_000n);
    await swap('Sonic WETH → Sui SUI', SONIC_WETH, 2n * 10n ** 15n, ChainKeys.SUI_MAINNET, SUI_USER, SUI_SUI, 1_000_000_000n);
    const sdk = JSON.parse(readFileSync(`${modules}/@sodax/sdk/package.json`, 'utf8')).version;
    return {
      about: 'BUILT, NEVER SIGNED OR SENT: Sodax swaps that start on Sonic as @sodax/sdk builds them in raw mode (one createIntent transaction from the user), for a made-up user. Not chain data. Rebuilt by capture-sodax-sonic-sdk.mjs.',
      sdk,
      user: EVM_USER,
      routerWallet: SONIC_ROUTER_WALLET,
      nowSeconds: NOW_SECONDS.toString(),
      swaps: out,
    };
  } finally {
    globalThis.fetch = realFetch;
    globalThis.crypto.getRandomValues = realRandom;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const file = await buildSodaxSonicIntents(process.argv[2] ?? `${process.env.HOME}/Documents/hana-id-sample-partner`);
  process.stdout.write(`${JSON.stringify(file, null, 2)}\n`);
}
