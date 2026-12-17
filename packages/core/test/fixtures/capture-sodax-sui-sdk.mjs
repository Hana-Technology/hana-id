// Rebuilds sodax-sui-sdk-built.json (Sui mainnet piece M5b): Sodax deposits from Sui as the installed @sodax/sdk builds
// them, for readings no real transaction has yet (a swap or bridge to a network Journear lists, with no fee). BUILT,
// NEVER SIGNED OR SENT: offline (every fetch is refused), for a made-up user, from made-up coins. Each is labelled
// `built: true` in the file; they are not chain data. Run by hand:
//
//   node packages/core/test/fixtures/capture-sodax-sui-sdk.mjs ~/Documents/hana-id-sample-partner > packages/core/test/fixtures/sodax-sui-sdk-built.json
//
// What a node would answer, answered here: the user's coins (`getCoins`: one or two made-up USDC coins), the Config's
// `latest_package_id` (the reviewed package, version 11: sodax-networks.ts), and the hub wallet of the user for relay
// id 21 (core's sodaxHubWallet, the formula the real deposit 5AUmRHrQ…moAc matches). The SDK leaves its objects
// unresolved (`tx.object(id)`), as a wallet resolves them: the Config and the connection State become the shared objects
// at their initial shared versions, passed mutable (the function takes both `&mut`; the real deposits pass them so),
// and the coins owned objects at made-up versions and digests. Gas: one made-up SUI coin, price 1,000, budget 0.05 SUI.
// A swap's or bridge's intent id is random (the SDK's), so a run rebuilds other ids: the checked-in file is one run's.
import { bcs } from '@mysten/sui/bcs';
import { Transaction } from '@mysten/sui/transactions';

const SAMPLE = `${process.argv[2] ?? `${process.env.HOME}/Documents/hana-id-sample-partner`}/node_modules`;
globalThis.fetch = async (u) => {
  throw new Error(`network blocked: ${u}`);
};
const { Sodax, ChainKeys } = await import(`${SAMPLE}/@sodax/sdk/dist/index.mjs`);

/** BLAKE2b-256(0x00 ‖ the Ed25519 public key of the seed 32 × 0x09): the same made-up user as capture-sodax-requests.mjs. */
const SUI_USER = '0x6c889013fb165a3a991a62d706af2435d3145a2655347074db6fc94b0eb97ad3';
/** sodaxHubWalletOf('sui', SUI_USER) (relay id 21); the test checks it. */
const SUI_HUB_WALLET = '0x2Cd01Dc440A287dbC4Cc29F2BF9D11ed7F520Feb';
const EVM_USER = '0xCD2a3d9F938E13CD947Ec05AbC7FE734Df8DD826';
/** Keypair.fromRawEd25519Seed(32 × 0x07), as capture-sodax-requests.mjs. */
const STELLAR_USER = 'GDVEU3DD4KOFECV66VIHWEZOYX4ZKR3WV27L464SIIPOU2IUI3JCZA57';
const PACKAGE = '0xc43afa921150b1bf1ac1d1b545b0a7ffaacc5b293398becbb4c821e430c11a72';
const CONFIG = { objectId: '0xcb7346339340b7f8dea40fcafb70721dc2fcfa7e8626a89fd954d46c1f928b61', initialSharedVersion: '515353333' };
const STATE = { objectId: '0x3ee76d13909ac58ae13baab4c9be5a5142818d9a387aed641825e5d4356969bf', initialSharedVersion: '515353329' };
const SUI = `0x${'0'.repeat(63)}2::sui::SUI`;
const USDC = '0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC';
const NOW_SECONDS = BigInt(Date.UTC(2026, 11, 17, 12) / 1000);
const DEADLINE = NOW_SECONDS + 600n;
/** Base58 (Sui's spelling of an object digest). */
function bs58(bytes) {
  const A = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  let n = BigInt(`0x${Buffer.from(bytes).toString('hex')}`);
  let s = '';
  while (n > 0n) {
    s = A[Number(n % 58n)] + s;
    n /= 58n;
  }
  for (const b of bytes) {
    if (b !== 0) break;
    s = `1${s}`;
  }
  return s;
}
const objectId = (n) => `0x${n.toString(16).padStart(2, '0').repeat(32)}`;
const coin = (n, balance) => ({ coinObjectId: objectId(n), balance: String(balance), version: String(1000 + n), digest: bs58(Buffer.alloc(32, n)) });
const GAS = { objectId: objectId(0x99), version: '4242', digest: bs58(Buffer.alloc(32, 0x99)) };

const sodax = new Sodax();
sodax.hubProvider.hubAddressMap.set(`${SUI_USER}:${ChainKeys.SUI_MAINNET}`, SUI_HUB_WALLET);
sodax.hubProvider.hubAddressMap.set(`${EVM_USER}:${ChainKeys.BASE_MAINNET}`, '0xF05e4fB1A3917A7Fd722749047c2f6795Fa1368B');
// What a node would answer: the reviewed package as the Config's latest, and the user's coins of each run.
sodax.spoke.sui.resolveAssetManager = async () => ({ packageId: PACKAGE, moduleId: 'asset_manager', stateId: CONFIG.objectId });
let coins = [];
sodax.spoke.sui.getCoins = async (address, type) => {
  if (address !== SUI_USER || type !== USDC) throw new Error(`unexpected getCoins ${address} ${type}`);
  return { data: coins, hasNextPage: false };
};
// Stellar's receiver check (a Horizon read) says ready for the made-up Stellar user; it builds nothing.
sodax.spoke.stellar.checkDestination = async ({ address }) => {
  if (address !== STELLAR_USER) throw new Error(`unexpected Stellar receiver ${address}`);
  return { ready: true };
};

/** Drops the JSON form's own keys (`$kind`, an argument's `type`) so the BCS writer takes it. */
const plain = (v) => (Array.isArray(v) ? v.map(plain) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([k]) => k !== '$kind' && k !== 'type').map(([k, x]) => [k, plain(x)])) : v);

/** The SDK's unresolved transaction resolved as a wallet would (above), as BCS `TransactionData`. */
function resolve(serialized) {
  // The SDK writes the older JSON form (version 1); @mysten/sui reads it into today's.
  const json = Transaction.from(serialized).getData();
  const owned = new Map(coins.map((c) => [c.coinObjectId, c]));
  const inputs = json.inputs.map((i) => {
    if (i.Pure) return { Pure: { bytes: i.Pure.bytes } };
    const id = i.UnresolvedObject?.objectId;
    if (id === CONFIG.objectId) return { Object: { SharedObject: { ...CONFIG, mutable: true } } };
    if (id === STATE.objectId) return { Object: { SharedObject: { ...STATE, mutable: true } } };
    const c = owned.get(id);
    if (c) return { Object: { ImmOrOwnedObject: { objectId: c.coinObjectId, version: c.version, digest: c.digest } } };
    throw new Error(`an input the capture can't resolve: ${JSON.stringify(i)}`);
  });
  const data = { V1: { kind: { ProgrammableTransaction: { inputs, commands: plain(json.commands) } }, sender: SUI_USER, gasData: { payment: [GAS], owner: SUI_USER, price: '1000', budget: '50000000' }, expiration: { None: true } } };
  return Buffer.from(bcs.TransactionData.serialize(data).toBytes()).toString('base64');
}

const out = [];
async function swap(name, inputToken, inputAmount, dstChainKey, dstAddress, outputToken, coinSet = []) {
  coins = coinSet;
  const params = { srcChainKey: ChainKeys.SUI_MAINNET, dstChainKey, srcAddress: SUI_USER, dstAddress, inputToken, outputToken, inputAmount, minOutputAmount: 900_000n, deadline: DEADLINE, allowPartialFill: false, solver: '0x0000000000000000000000000000000000000000', data: '0x' };
  const r = await sodax.swaps.createIntent({ params, raw: true, skipSimulation: true });
  if (!r.ok) throw new Error(`${name}: ${JSON.stringify(r.error, (k, v) => (typeof v === 'bigint' ? v.toString() : v))}`);
  if (r.value.tx.to !== `${PACKAGE}::asset_manager::transfer`) throw new Error(`${name}: to ${r.value.tx.to}`);
  out.push({ name, built: true, reading: 'swap', amount: inputAmount.toString(), transactionData: resolve(r.value.tx.data) });
}
async function bridge(name, amount, dstChainKey, dstToken, recipient, coinSet) {
  coins = coinSet;
  const params = { srcChainKey: ChainKeys.SUI_MAINNET, dstChainKey, srcAddress: SUI_USER, srcToken: USDC, amount, dstToken, recipient };
  const r = await sodax.bridge.createBridgeIntent({ params, raw: true, skipSimulation: true });
  if (!r.ok) throw new Error(`${name}: ${JSON.stringify(r.error, (k, v) => (typeof v === 'bigint' ? v.toString() : v))}`);
  const tx = r.value.tx ?? r.value;
  out.push({ name, built: true, reading: 'bridge', amount: amount.toString(), transactionData: resolve(tx.data) });
}

const ONE_USDC = 1_000_000n;
const BASE_USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
const BASE_ETH = '0x0000000000000000000000000000000000000000';
const ARBITRUM_USDC = '0xaf88d065e77c8cC2239327C5EDb3A432268e5831';
const STELLAR_USDC = 'CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75';
await swap('Sui SUI → Base USDC', SUI, 1_000_000_000n, ChainKeys.BASE_MAINNET, EVM_USER, BASE_USDC);
await swap('Sui USDC → Base ETH (split)', USDC, ONE_USDC, ChainKeys.BASE_MAINNET, EVM_USER, BASE_ETH, [coin(0x11, 3_000_000n)]);
await bridge('Sui USDC → Base USDC (split)', ONE_USDC, ChainKeys.BASE_MAINNET, BASE_USDC, EVM_USER, [coin(0x11, 3_000_000n)]);
await bridge('Sui USDC → Arbitrum USDC (merge, split)', ONE_USDC, ChainKeys.ARBITRUM_MAINNET, ARBITRUM_USDC, EVM_USER, [coin(0x11, 600_000n), coin(0x12, 700_000n)]);
await bridge('Sui USDC → Stellar USDC (split)', ONE_USDC, ChainKeys.STELLAR_MAINNET, STELLAR_USDC, STELLAR_USER, [coin(0x11, 3_000_000n)]);
await bridge('Sui USDC → Base USDC (whole coin)', ONE_USDC, ChainKeys.BASE_MAINNET, BASE_USDC, EVM_USER, [coin(0x11, ONE_USDC)]);
await bridge('Sui USDC → Base USDC (merge, whole coin)', ONE_USDC, ChainKeys.BASE_MAINNET, BASE_USDC, EVM_USER, [coin(0x11, 400_000n), coin(0x12, 600_000n)]);

process.stdout.write(
  `${JSON.stringify(
    {
      about: 'BUILT, NEVER SIGNED OR SENT: Sodax deposits from Sui as @sodax/sdk builds them offline, for a made-up user and made-up coins, resolved as a wallet would. Not chain data. Rebuilt by capture-sodax-sui-sdk.mjs.',
      sdk: (await import(`${SAMPLE}/@sodax/sdk/package.json`, { with: { type: 'json' } })).default.version,
      user: SUI_USER,
      hubWallet: SUI_HUB_WALLET,
      evmUser: EVM_USER,
      stellarUser: STELLAR_USER,
      deadline: DEADLINE.toString(),
      transactions: out,
    },
    null,
    2,
  )}\n`,
);
