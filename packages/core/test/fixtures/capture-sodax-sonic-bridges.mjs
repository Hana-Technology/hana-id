// Rebuilds sodax-sonic-bridges.json (piece D1 of the Sonic swaps plan): the USDC bridge to Sonic itself, as the
// installed @sodax/sdk (2.4.0) builds it in raw mode (`bridge.createBridgeIntent`, no partner fee), from every network
// the demo signs a deposit on (Base, Arbitrum, Stellar, Sui, Solana) into Sonic's USDC. BUILT, NEVER SIGNED OR SENT: for
// the same made-up users as the other capture scripts, each labelled `built: true`; not chain data.
//
// The same offline setup as capture-sodax-sonic-payouts.mjs (copied from it: every fetch refused but Solana's recorded
// account reads, the same hub wallets, Stellar's deposit call and receiver check, Sui's resolution, a fixed random
// counter), so a run is deterministic. Each source bridges 1 USDC and 0.25 USDC; Stellar also bridges an amount with
// dust (7 decimals to Sonic's 6), which the SDK rounds down and the reader refuses. Run by hand from the repository:
//
//   node packages/core/test/fixtures/capture-sodax-sonic-bridges.mjs ~/Documents/hana-id-sample-partner > packages/core/test/fixtures/sodax-sonic-bridges.json
import { readFileSync } from 'node:fs';
import { bcs } from '@mysten/sui/bcs';
import { Transaction } from '@mysten/sui/transactions';

const SAMPLE = `${process.argv[2] ?? `${process.env.HOME}/Documents/hana-id-sample-partner`}/node_modules`;
const SOLANA_ANSWERS = JSON.parse(readFileSync(new URL('./sodax-solana-sdk-built.json', import.meta.url), 'utf8')).nodeAnswers;
const json = (v) => JSON.stringify(v, (_, x) => (typeof x === 'bigint' ? x.toString() : x));
globalThis.fetch = async (url, init) => {
  const body = init?.body ? JSON.parse(String(init.body)) : null;
  const one = ({ method, params, id }) => {
    if (method === 'getLatestBlockhash') return { jsonrpc: '2.0', id, result: { context: { slot: 1 }, value: { blockhash: 'LbUiWL3xVV8hTFYBVdbTNrpDo41NKS6o3LHHuDzjfcY', lastValidBlockHeight: 2 } } };
    const k = `${method} ${json(params)}`;
    if (method === 'getAccountInfo' && Object.hasOwn(SOLANA_ANSWERS, k)) return { jsonrpc: '2.0', id, result: SOLANA_ANSWERS[k] };
    throw new Error(`network blocked: ${url} ${method ?? ''}`);
  };
  if (body === null) throw new Error(`network blocked: ${url}`);
  return new Response(JSON.stringify(Array.isArray(body) ? body.map(one) : one(body)), { status: 200, headers: { 'content-type': 'application/json' } });
};
let counter = 0;
globalThis.crypto.getRandomValues = (a) => {
  for (let i = 0; i < a.length; i++) a[i] = (counter++ * 131 + 7) & 0xff;
  return a;
};
const { Sodax, ChainKeys } = await import(`${SAMPLE}/@sodax/sdk/dist/index.mjs`);
const { Keypair } = await import(`${SAMPLE}/@stellar/stellar-base/lib/index.js`).then((m) => m.default ?? m).catch(async () => import(`${SAMPLE}/@stellar/stellar-sdk/lib/index.js`).then((m) => m.default ?? m));

const EVM_USER = '0xCD2a3d9F938E13CD947Ec05AbC7FE734Df8DD826';
const STELLAR_USER = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 7)).publicKey();
const SUI_USER = '0x6c889013fb165a3a991a62d706af2435d3145a2655347074db6fc94b0eb97ad3';
const SOLANA_USER = 'GmaDrppBC7P5ARKV8g3djiwP89vz1jLK23V2GBjuAEGB';
const HUB_WALLETS = {
  base: '0xF05e4fB1A3917A7Fd722749047c2f6795Fa1368B',
  arbitrum: '0xB55cc9d26eDB051F7182A6C4cd7e9E88f5a29dF3',
  stellar: '0x00504aAc4AfF32F24E4dD77b6b81d6aF2d936B6E',
  sui: '0x2Cd01Dc440A287dbC4Cc29F2BF9D11ed7F520Feb',
  solana: '0xe809f7047EB45BAA9A1c89091B3884E0a5ab4Ad0',
};
/** Each source's clock, as its other capture script has it (the tests read each part at its own time). */
const NOW_SECONDS = { evm: BigInt(Date.UTC(2026, 10, 6, 12) / 1000), sui: BigInt(Date.UTC(2026, 11, 17, 12) / 1000), solana: BigInt(Date.UTC(2026, 11, 18, 12) / 1000) };

const sodax = new Sodax();
sodax.hubProvider.hubAddressMap.set(`${EVM_USER}:${ChainKeys.BASE_MAINNET}`, HUB_WALLETS.base);
sodax.hubProvider.hubAddressMap.set(`${EVM_USER}:${ChainKeys.ARBITRUM_MAINNET}`, HUB_WALLETS.arbitrum);
sodax.hubProvider.hubAddressMap.set(`${STELLAR_USER}:${ChainKeys.STELLAR_MAINNET}`, HUB_WALLETS.stellar);
sodax.hubProvider.hubAddressMap.set(`${SUI_USER}:${ChainKeys.SUI_MAINNET}`, HUB_WALLETS.sui);
sodax.hubProvider.hubAddressMap.set(`${SOLANA_USER}:${ChainKeys.SOLANA_MAINNET}`, HUB_WALLETS.solana);
sodax.spoke.stellar.deposit = async (p) => {
  const op = sodax.spoke.stellar.buildDepositCall(p);
  const args = op.body().invokeHostFunctionOp().hostFunction().invokeContract().args().map((a) => a.toXDR('base64'));
  return { from: p.srcAddress, to: sodax.config.getChainConfig(p.srcChainKey).addresses.assetManager, value: BigInt(p.amount), data: args };
};
// Stellar's account and trustline check (a Horizon read) says ready for the made-up Stellar user; it builds nothing.
sodax.spoke.stellar.checkDestination = async ({ address }) => {
  if (address !== STELLAR_USER) throw new Error(`unexpected Stellar account ${address}`);
  return { ready: true };
};

// Sui: the reviewed package, the user's made-up USDC coins, and the shared objects at their initial versions.
const SUI_PACKAGE = '0xc43afa921150b1bf1ac1d1b545b0a7ffaacc5b293398becbb4c821e430c11a72';
const SUI_CONFIG = { objectId: '0xcb7346339340b7f8dea40fcafb70721dc2fcfa7e8626a89fd954d46c1f928b61', initialSharedVersion: '515353333' };
const SUI_STATE = { objectId: '0x3ee76d13909ac58ae13baab4c9be5a5142818d9a387aed641825e5d4356969bf', initialSharedVersion: '515353329' };
const SUI_USDC = '0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC';
const bs58 = (bytes) => {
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
};
const suiObject = (n) => `0x${n.toString(16).padStart(2, '0').repeat(32)}`;
const SUI_COINS = [{ coinObjectId: suiObject(0x11), balance: '3000000', version: '1017', digest: bs58(Buffer.alloc(32, 0x11)) }];
const SUI_GAS = { objectId: suiObject(0x99), version: '4242', digest: bs58(Buffer.alloc(32, 0x99)) };
sodax.spoke.sui.resolveAssetManager = async () => ({ packageId: SUI_PACKAGE, moduleId: 'asset_manager', stateId: SUI_CONFIG.objectId });
sodax.spoke.sui.getCoins = async (address, type) => {
  if (address !== SUI_USER || type !== SUI_USDC) throw new Error(`unexpected getCoins ${address} ${type}`);
  return { data: SUI_COINS, hasNextPage: false };
};
const plain = (v) => (Array.isArray(v) ? v.map(plain) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([k]) => k !== '$kind' && k !== 'type').map(([k, x]) => [k, plain(x)])) : v);
function resolveSui(serialized) {
  const data = Transaction.from(serialized).getData();
  const owned = new Map(SUI_COINS.map((c) => [c.coinObjectId, c]));
  const inputs = data.inputs.map((i) => {
    if (i.Pure) return { Pure: { bytes: i.Pure.bytes } };
    const id = i.UnresolvedObject?.objectId;
    if (id === SUI_CONFIG.objectId) return { Object: { SharedObject: { ...SUI_CONFIG, mutable: true } } };
    if (id === SUI_STATE.objectId) return { Object: { SharedObject: { ...SUI_STATE, mutable: true } } };
    const c = owned.get(id);
    if (c) return { Object: { ImmOrOwnedObject: { objectId: c.coinObjectId, version: c.version, digest: c.digest } } };
    throw new Error(`an input the capture can't resolve: ${JSON.stringify(i)}`);
  });
  const tx = { V1: { kind: { ProgrammableTransaction: { inputs, commands: plain(data.commands) } }, sender: SUI_USER, gasData: { payment: [SUI_GAS], owner: SUI_USER, price: '1000', budget: '50000000' }, expiration: { None: true } } };
  return Buffer.from(bcs.TransactionData.serialize(tx).toBytes()).toString('base64');
}

const SONIC_USDC = '0x29219dd400f2Bf60E5a23d13Be72B486D4038894';
const SOURCES = {
  'Base USDC': { chain: 'base', key: ChainKeys.BASE_MAINNET, user: EVM_USER, addr: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', amounts: [1_000_000n, 250_000n] },
  'Arbitrum USDC': { chain: 'arbitrum', key: ChainKeys.ARBITRUM_MAINNET, user: EVM_USER, addr: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831', amounts: [1_000_000n, 250_000n] },
  'Stellar USDC': { chain: 'stellar', key: ChainKeys.STELLAR_MAINNET, user: STELLAR_USER, addr: 'CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75', amounts: [10_000_000n, 2_500_000n, 10_000_001n] },
  'Sui USDC': { chain: 'sui', key: ChainKeys.SUI_MAINNET, user: SUI_USER, addr: SUI_USDC, amounts: [1_000_000n, 250_000n] },
  'Solana USDC': { chain: 'solana', key: ChainKeys.SOLANA_MAINNET, user: SOLANA_USER, addr: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', amounts: [1_000_000n, 250_000n] },
};

const out = { evm: [], stellar: [], sui: [], solana: [] };
for (const [fromName, from] of Object.entries(SOURCES)) {
  for (const amount of from.amounts) {
    const params = { srcChainKey: from.key, dstChainKey: ChainKeys.SONIC_MAINNET, srcAddress: from.user, srcToken: from.addr, amount, dstToken: SONIC_USDC, recipient: EVM_USER };
    const r = await sodax.bridge.createBridgeIntent({ params, raw: true, skipSimulation: true });
    if (!r.ok) throw new Error(`${fromName} ${amount}: ${json(r.error)}`);
    const name = `${fromName} → Sonic USDC (${amount})`;
    const tx = r.value.tx;
    if (from.chain === 'base' || from.chain === 'arbitrum') out.evm.push({ name, built: true, chain: from.chain, amount: amount.toString(), tx: { to: tx.to, value: tx.value.toString(), data: tx.data } });
    else if (from.chain === 'stellar') out.stellar.push({ name, built: true, chain: 'stellar', amount: amount.toString(), tx: { to: tx.to, args: tx.data } });
    else if (from.chain === 'sui') out.sui.push({ name, built: true, reading: 'bridge', amount: amount.toString(), transactionData: resolveSui(tx.data) });
    else out.solana.push({ name, built: true, reading: 'bridge', amount: amount.toString(), tx: { from: tx.from, to: tx.to, value: tx.value.toString(), data: tx.data }, relayData: { address: r.value.relayData.address, payload: r.value.relayData.payload } });
  }
}

const sdk = JSON.parse(readFileSync(`${SAMPLE}/@sodax/sdk/package.json`, 'utf8')).version;
process.stdout.write(
  `${JSON.stringify(
    {
      about: 'BUILT, NEVER SIGNED OR SENT: USDC bridges to Sonic, as @sodax/sdk builds them offline in raw mode, for made-up users. Not chain data. Rebuilt by capture-sodax-sonic-bridges.mjs.',
      sdk,
      evmUser: EVM_USER,
      stellarUser: STELLAR_USER,
      suiUser: SUI_USER,
      solanaUser: SOLANA_USER,
      hubWallets: HUB_WALLETS,
      nowSeconds: Object.fromEntries(Object.entries(NOW_SECONDS).map(([k, v]) => [k, v.toString()])),
      ...out,
    },
    null,
    1,
  )}\n`,
);
