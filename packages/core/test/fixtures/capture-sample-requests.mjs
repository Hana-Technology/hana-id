// Rebuilds sodax-sample-requests.json: the sample partner's own unsigned requests. These are its real `buildSwap` and
// `buildBridge` (src/sodax/swap.ts, src/sodax/bridge.ts) with its own token list (src/tokens.ts DEMO_TOKENS), its 1%
// slippage and its 10-minute deadline, bundled from the sample's source with esbuild and run offline. Unlike
// capture-sodax-requests.mjs (the SDK called directly), nothing of the sample's params is copied here: its code builds
// them.
//
// What is replaced, all of it outside the request's bytes:
// - The sample's `./sodax` module (getSodax). It gets an offline Sodax instance instead. Fetch is refused. The hub-wallet
//   read is answered from the factory's recorded answers (D476, read on Sonic 2026-11-09). Sonic's simulation is skipped
//   (`skipSimulation`: it checks and builds nothing). A Stellar deposit is captured as the SDK's own `buildDepositCall`
//   arguments, as in capture-sodax-requests.mjs. The bridge limit read is answered "no limit". The Stellar receiver
//   check (since @sodax/sdk 2.4.0: the account exists and holds the token's trustline, a Horizon read) is answered
//   "ready" for the capture's own Stellar user.
// - `Date.now`, fixed at NOW (2026-11-06 12:00 UTC), so the deadline is NOW + 600 s.
//
// Reads the sample's source and installed SDK and changes nothing there (the bundle is written to a temporary folder).
//
//   node packages/core/test/fixtures/capture-sample-requests.mjs ~/Documents/hana-id-sample-partner > packages/core/test/fixtures/sodax-sample-requests.json
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const SAMPLE = process.argv[2] ?? `${process.env.HOME}/Documents/hana-id-sample-partner`;
const esbuild = createRequire(new URL('../../../../apps/e2e/package.json', import.meta.url))('esbuild');
const NOW_MS = Date.UTC(2026, 10, 6, 12);
globalThis.fetch = async (u) => {
  throw new Error(`network blocked: ${u}`);
};
Date.now = () => NOW_MS;

const EVM_USER = '0xCD2a3d9F938E13CD947Ec05AbC7FE734Df8DD826';
const BASE_HUB_WALLET = '0xF05e4fB1A3917A7Fd722749047c2f6795Fa1368B';
const STELLAR_HUB_WALLET = '0x00504aAc4AfF32F24E4dD77b6b81d6aF2d936B6E';

// The offline Sodax, in place of the sample's src/sodax/sodax.ts. It is built with the sample's own @sodax/sdk.
const STUB = `
import './polyfills';
import { ChainKeys, Sodax } from '@sodax/sdk';
let instance = null;
export function getSodax() {
  if (instance) return instance;
  const sodax = new Sodax();
  const { USER } = globalThis.__CAPTURE__;
  sodax.hubProvider.hubAddressMap.set('${EVM_USER}:' + ChainKeys.BASE_MAINNET, '${BASE_HUB_WALLET}');
  sodax.hubProvider.hubAddressMap.set(USER + ':' + ChainKeys.STELLAR_MAINNET, '${STELLAR_HUB_WALLET}');
  sodax.spoke.stellar.deposit = async (p) => {
    const op = sodax.spoke.stellar.buildDepositCall(p);
    const args = op.body().invokeHostFunctionOp().hostFunction().invokeContract().args().map((a) => a.toXDR('base64'));
    return { from: p.srcAddress, to: sodax.config.getChainConfig(p.srcChainKey).addresses.assetManager, value: BigInt(p.amount), data: args };
  };
  sodax.spoke.stellar.checkDestination = async ({ address }) => {
    if (address !== USER) throw new Error('unexpected Stellar receiver ' + address);
    return { ready: true };
  };
  const createIntent = sodax.swaps.createIntent.bind(sodax.swaps);
  sodax.swaps.createIntent = (o) => createIntent({ ...o, skipSimulation: true });
  const createBridgeIntent = sodax.bridge.createBridgeIntent.bind(sodax.bridge);
  sodax.bridge.createBridgeIntent = (o) => createBridgeIntent({ ...o, skipSimulation: true });
  sodax.bridge.getBridgeableAmount = async () => ({ ok: true, value: { amount: 10n ** 30n, decimals: 18 } });
  instance = Promise.resolve(sodax);
  return instance;
}
`;
const ENTRY = `
export { buildSwap } from './swap';
export { buildBridge } from './bridge';
export { DEMO_TOKENS } from '../tokens';
`;
const dir = mkdtempSync(join(tmpdir(), 'sample-capture-'));
try {
  await esbuild.build({
    stdin: { contents: ENTRY, resolveDir: `${SAMPLE}/src/sodax`, loader: 'ts' },
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile: join(dir, 'sample.mjs'),
    logLevel: 'error',
    nodePaths: [`${SAMPLE}/node_modules`],
    banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
    plugins: [
      {
        name: 'offline-sodax',
        setup(b) {
          b.onResolve({ filter: /^\.\/sodax$/ }, (a) => (a.importer.startsWith(`${SAMPLE}/src/sodax/`) ? { path: 'offline-sodax', namespace: 'stub', pluginData: a.resolveDir } : undefined));
          b.onLoad({ filter: /.*/, namespace: 'stub' }, (a) => ({ contents: STUB, loader: 'js', resolveDir: a.pluginData }));
        },
      },
    ],
  });
  const { Keypair } = await import(`${SAMPLE}/node_modules/@stellar/stellar-base/lib/index.js`).then((m) => m.default ?? m);
  const USER = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 7)).publicKey();
  globalThis.__CAPTURE__ = { USER };
  const sample = await import(pathToFileURL(join(dir, 'sample.mjs')).href);
  const own = (c) => (c === 'base' ? EVM_USER : USER);
  const hexTx = (tx) => ({ to: tx.to, value: tx.value.toString(), data: tx.data });
  const txOf = (chain, tx) => (chain === 'base' ? hexTx(tx) : { to: tx.to, args: tx.data });
  const label = (t) => `${t.chain === 'base' ? 'Base' : 'Stellar'} ${t.symbol}`;
  const out = { swaps: [], bridges: [] };
  // Ten of the input (the plan's "−10 USDC"), quoted at about 0.997 of an output unit per input unit, then the
  // sample's own 1% slippage.
  for (const from of sample.DEMO_TOKENS) {
    for (const to of sample.DEMO_TOKENS) {
      if (from.chain === to.chain) continue;
      const amountIn = 10n * 10n ** BigInt(from.decimals);
      const quoted = (9_970n * 10n ** BigInt(to.decimals)) / 1000n;
      const r = await sample.buildSwap({ pair: { from, to }, srcAddress: own(from.chain), dstAddress: own(to.chain), amountIn, quoted });
      if (!r.ok) throw new Error(`${label(from)} → ${label(to)}: ${r.code} ${r.message}`);
      out.swaps.push({ name: `${label(from)} → ${label(to)}`, fee: 'none', chain: from.chain, amount: amountIn.toString(), minOutput: r.swap.minOutputAmount.toString(), tx: txOf(from.chain, r.swap.tx) });
    }
  }
  for (const [f, t] of [
    ['base', 'stellar'],
    ['stellar', 'base'],
  ]) {
    const from = sample.DEMO_TOKENS.find((x) => x.chain === f && x.symbol === 'USDC');
    const to = sample.DEMO_TOKENS.find((x) => x.chain === t && x.symbol === 'USDC');
    const amountIn = 10n * 10n ** BigInt(from.decimals);
    const r = await sample.buildBridge({ pair: { from, to }, srcAddress: own(f), dstAddress: own(t), amountIn });
    if (!r.ok) throw new Error(`bridge ${label(from)}: ${r.code} ${r.message}`);
    out.bridges.push({ name: `${label(from)} → ${label(to)}`, chain: f, amount: amountIn.toString(), delivered: r.bridge.delivered.toString(), tx: txOf(f, r.bridge.tx) });
  }
  const sdk = JSON.parse(readFileSync(`${SAMPLE}/node_modules/@sodax/sdk/package.json`, 'utf8')).version;
  const commit = execFileSync('git', ['-C', SAMPLE, 'rev-parse', '--short=8', 'HEAD'], { encoding: 'utf8' }).trim();
  const deadline = BigInt(Math.floor(NOW_MS / 1000) + 600);
  console.log(JSON.stringify({ source: `the sample partner @ ${commit} (its buildSwap and buildBridge), @sodax/sdk ${sdk}, offline (capture-sample-requests.mjs)`, user: USER, evmUser: EVM_USER, deadline: deadline.toString(), ...out }, null, 1));
} finally {
  rmSync(dir, { recursive: true, force: true });
}
