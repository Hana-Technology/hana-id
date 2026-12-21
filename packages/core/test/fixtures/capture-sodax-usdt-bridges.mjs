// Rebuilds sodax-usdt-bridges.json (the Sonic swaps plan's USDT bridge piece): USDT bridges through Sodax's sodaUSDT vault, as
// the installed @sodax/sdk (2.4.0) builds them in raw mode (`bridge.createBridgeIntent`, no partner fee): from Base and
// Arbitrum into Sonic's USDT, directly between Base and Arbitrum, and from Sonic (one `route(calls)` transaction on the
// wallet router) to Base and Arbitrum. BUILT, NEVER SIGNED OR SENT: offline (every request to a node is refused), for
// the made-up EVM user of the other capture scripts, with the same hub wallets and router wallet, each labelled
// `built: true`; not chain data. Deterministic: nothing random goes into a bridge. Run by hand from the repository:
//
//   node packages/core/test/fixtures/capture-sodax-usdt-bridges.mjs ~/Documents/hana-id-sample-partner > packages/core/test/fixtures/sodax-usdt-bridges.json
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const SAMPLE = `${process.argv[2] ?? `${process.env.HOME}/Documents/hana-id-sample-partner`}/node_modules`;
const json = (v) => JSON.stringify(v, (_, x) => (typeof x === 'bigint' ? x.toString() : x));
globalThis.fetch = async (url) => {
  throw new Error(`network blocked: ${url}`);
};
const { Sodax, ChainKeys } = await import(pathToFileURL(`${SAMPLE}/@sodax/sdk/dist/index.mjs`).href);

const EVM_USER = '0xCD2a3d9F938E13CD947Ec05AbC7FE734Df8DD826';
const HUB_WALLETS = { base: '0xF05e4fB1A3917A7Fd722749047c2f6795Fa1368B', arbitrum: '0xB55cc9d26eDB051F7182A6C4cd7e9E88f5a29dF3' };
/** core's sodaxSonicRouterWallet(EVM_USER), as capture-sodax-sonic-bridge-sdk.mjs has it. */
const SONIC_ROUTER_WALLET = '0x0246189a0ea3618B4Db7503a223892446293bd39';
const TOKENS = {
  base: { key: ChainKeys.BASE_MAINNET, usdt: '0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2' },
  arbitrum: { key: ChainKeys.ARBITRUM_MAINNET, usdt: '0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9' },
  sonic: { key: ChainKeys.SONIC_MAINNET, usdt: '0x6047828dc181963ba44974801FF68e538dA5eaF9' },
};
const NAME = { base: 'Base', arbitrum: 'Arbitrum', sonic: 'Sonic' };

const sodax = new Sodax();
sodax.hubProvider.hubAddressMap.set(`${EVM_USER}:${ChainKeys.BASE_MAINNET}`, HUB_WALLETS.base);
sodax.hubProvider.hubAddressMap.set(`${EVM_USER}:${ChainKeys.ARBITRUM_MAINNET}`, HUB_WALLETS.arbitrum);
sodax.hubProvider.hubAddressMap.set(`${EVM_USER}:${ChainKeys.SONIC_MAINNET}`, SONIC_ROUTER_WALLET);
// Stellar's account check (a Horizon read) says ready, so the SDK's answer below is about the tokens, not the account.
sodax.spoke.stellar.checkDestination = async () => ({ ready: true });

const out = { evm: [], sonic: [] };
const bridge = async (from, to, amount) => {
  const params = { srcChainKey: TOKENS[from].key, dstChainKey: TOKENS[to].key, srcAddress: EVM_USER, srcToken: TOKENS[from].usdt, amount, dstToken: TOKENS[to].usdt, recipient: EVM_USER };
  const name = `${NAME[from]} USDT → ${NAME[to]} USDT (${amount})`;
  const r = await sodax.bridge.createBridgeIntent({ params, raw: true, skipSimulation: true });
  if (!r.ok) throw new Error(`${name}: ${json(r.error)}`);
  const tx = r.value.tx;
  const entry = { name, built: true, chain: from, to, amount: amount.toString(), tx: { from: tx.from, to: tx.to, value: tx.value.toString(), data: tx.data } };
  (from === 'sonic' ? out.sonic : out.evm).push(entry);
};
for (const [from, to] of [
  ['base', 'sonic'],
  ['arbitrum', 'sonic'],
  ['base', 'arbitrum'],
  ['arbitrum', 'base'],
  ['sonic', 'base'],
  ['sonic', 'arbitrum'],
]) {
  for (const amount of [1_000_000n, 250_001n]) await bridge(from, to, amount);
}

// Crossings: a source token of one vault and a destination token of the other (or of a network the USDT vault has
// no member on, Stellar). The SDK's raw build doesn't check that both are one vault's members, so each is kept with
// what it built (or its refusal); the reader must refuse every one that is built.
const STELLAR = { key: ChainKeys.STELLAR_MAINNET, usdc: 'CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75', user: 'GDVEU3DD4KOFECV66VIHWEZOYX4ZKR3WV27L464SIIPOU2IUI3JCZA57' };
const USDC = { base: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', arbitrum: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831', sonic: '0x29219dd400f2Bf60E5a23d13Be72B486D4038894' };
out.crossings = [];
const crossing = async (name, src, srcToken, dstKey, dstToken, recipient) => {
  const params = { srcChainKey: TOKENS[src].key, dstChainKey: dstKey, srcAddress: EVM_USER, srcToken, amount: 1_000_000n, dstToken, recipient };
  const r = await sodax.bridge.createBridgeIntent({ params, raw: true, skipSimulation: true }).catch((e) => ({ ok: false, error: { code: 'threw', message: String(e?.message ?? e) } }));
  if (!r.ok) return out.crossings.push({ name, built: false, refused: r.error.code ?? 'refused' });
  const tx = r.value.tx;
  out.crossings.push({ name, built: true, chain: src, amount: '1000000', tx: { from: tx.from, to: tx.to, value: tx.value.toString(), data: tx.data } });
};
await crossing('Base USDT → Stellar USDC', 'base', TOKENS.base.usdt, STELLAR.key, STELLAR.usdc, STELLAR.user);
await crossing('Base USDT → Sonic USDC', 'base', TOKENS.base.usdt, ChainKeys.SONIC_MAINNET, USDC.sonic, EVM_USER);
await crossing('Base USDT → Arbitrum USDC', 'base', TOKENS.base.usdt, ChainKeys.ARBITRUM_MAINNET, USDC.arbitrum, EVM_USER);
await crossing('Base USDC → Arbitrum USDT', 'base', USDC.base, ChainKeys.ARBITRUM_MAINNET, TOKENS.arbitrum.usdt, EVM_USER);
await crossing('Base USDC → Sonic USDT', 'base', USDC.base, ChainKeys.SONIC_MAINNET, TOKENS.sonic.usdt, EVM_USER);
await crossing('Sonic USDT → Base USDC', 'sonic', TOKENS.sonic.usdt, ChainKeys.BASE_MAINNET, USDC.base, EVM_USER);
await crossing('Sonic USDC → Base USDT', 'sonic', USDC.sonic, ChainKeys.BASE_MAINNET, TOKENS.base.usdt, EVM_USER);

const sdk = JSON.parse(readFileSync(`${SAMPLE}/@sodax/sdk/package.json`, 'utf8')).version;
process.stdout.write(
  `${JSON.stringify(
    {
      about: 'BUILT, NEVER SIGNED OR SENT: Sodax USDT bridges through the sodaUSDT vault, as @sodax/sdk builds them offline in raw mode, for a made-up user. Not chain data. Rebuilt by capture-sodax-usdt-bridges.mjs.',
      sdk,
      user: EVM_USER,
      hubWallets: HUB_WALLETS,
      routerWallet: SONIC_ROUTER_WALLET,
      ...out,
    },
    null,
    1,
  )}\n`,
);
