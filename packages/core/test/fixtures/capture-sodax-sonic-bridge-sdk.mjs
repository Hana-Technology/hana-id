// Rebuilds sodax-sonic-bridge-sdk-built.json (piece D3 of the Sonic swaps plan): USDC bridges that start on Sonic
// mainnet (146) as the installed @sodax/sdk builds them in raw mode (`raw: true`): one `route(calls)` transaction on
// Sodax's wallet router, its five calls run from the user's own Sodax wallet on Sonic. BUILT, NEVER SIGNED OR SENT:
// offline (every request to a node is refused), for a made-up user (capture-sodax-requests.mjs's EVM user), each
// labelled `built: true`; not chain data. Each keeps the SDK's raw result (`tx`: from, to, value, data).
//
// What the SDK would ask a node, answered here: the user's Sodax wallet on Sonic (the router's `getDeployedAddress`),
// which is core's sodaxSonicRouterWallet (the test checks it), set in the SDK's own cache; and whether the Stellar
// account can receive (a trustline), answered yes. Deterministic: nothing random goes into a bridge.
//
//   node packages/core/test/fixtures/capture-sodax-sonic-bridge-sdk.mjs ~/Documents/hana-id-sample-partner > packages/core/test/fixtures/sodax-sonic-bridge-sdk-built.json
//
// packages/sodax/test/sonic-sodax-bridge.test.ts rebuilds the file with the same installed SDK
// (buildSodaxSonicBridges below) and expects it byte for byte, so an SDK change to the shape fails.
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
const SONIC_USDC = '0x29219dd400f2Bf60E5a23d13Be72B486D4038894';
const BASE_USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
const ARBITRUM_USDC = '0xaf88d065e77c8cC2239327C5EDb3A432268e5831';
const STELLAR_USDC = 'CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75';
const SOLANA_USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const SUI_USDC = '0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC';

const json = (v) => JSON.stringify(v, (_, x) => (typeof x === 'bigint' ? x.toString() : x));

/** Builds the bridges with the SDK in `sdkDir`/node_modules, offline. Returns the file's content. */
export async function buildSodaxSonicBridges(sdkDir) {
  const modules = `${sdkDir}/node_modules`;
  const realFetch = globalThis.fetch;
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
    const bridge = async (name, amount, dstChainKey, dstToken, recipient) => {
      const params = { srcChainKey: ChainKeys.SONIC_MAINNET, dstChainKey, srcAddress: EVM_USER, srcToken: SONIC_USDC, amount, dstToken, recipient };
      const r = await sodax.bridge.createBridgeIntent({ params, raw: true, skipSimulation: true });
      if (!r.ok) throw new Error(`${name}: ${json(r.error)}`);
      const tx = r.value.tx;
      out.push({ name, built: true, amount: amount.toString(), recipient, tx: { from: tx.from, to: tx.to, value: tx.value.toString(), data: tx.data } });
    };
    await bridge('Sonic USDC → Base USDC', 5_000_000n, ChainKeys.BASE_MAINNET, BASE_USDC, EVM_USER);
    await bridge('Sonic USDC → Arbitrum USDC', 1_250_000n, ChainKeys.ARBITRUM_MAINNET, ARBITRUM_USDC, EVM_USER);
    await bridge('Sonic USDC → Stellar USDC', 2_000_001n, ChainKeys.STELLAR_MAINNET, STELLAR_USDC, STELLAR_USER);
    await bridge('Sonic USDC → Solana USDC', 3_000_000n, ChainKeys.SOLANA_MAINNET, SOLANA_USDC, SOLANA_USER);
    await bridge('Sonic USDC → Sui USDC', 4_000_000n, ChainKeys.SUI_MAINNET, SUI_USDC, SUI_USER);
    const sdk = JSON.parse(readFileSync(`${modules}/@sodax/sdk/package.json`, 'utf8')).version;
    return {
      about: 'BUILT, NEVER SIGNED OR SENT: Sodax USDC bridges that start on Sonic as @sodax/sdk builds them in raw mode (one route transaction on the wallet router), for a made-up user. Not chain data. Rebuilt by capture-sodax-sonic-bridge-sdk.mjs.',
      sdk,
      user: EVM_USER,
      routerWallet: SONIC_ROUTER_WALLET,
      bridges: out,
    };
  } finally {
    globalThis.fetch = realFetch;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const file = await buildSodaxSonicBridges(process.argv[2] ?? `${process.env.HOME}/Documents/hana-id-sample-partner`);
  process.stdout.write(`${JSON.stringify(file, null, 2)}\n`);
}
