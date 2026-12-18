// Rebuilds sodax-solana-sdk-built.json (Solana mainnet piece M6i): Sodax deposits from Solana as the installed
// @sodax/sdk builds them in raw mode (`raw: true`), for readings no real transaction has yet (a SOL or USDC swap, a
// USDC bridge to Base, Arbitrum, Stellar or Sui, each with no fee). BUILT, NEVER SIGNED OR SENT: for a made-up user
// (the Ed25519 key of the seed 32 × 0x07, packages/sodax's test key), each labelled `built: true`; not chain data.
// Each keeps the SDK's raw result: `tx` (from, to, value, the unsigned v0 transaction as base64) and `relayData`
// (the hub wallet and the details, whose keccak256 the deposit carries).
//
// What the SDK reads from a node: the two programs' IDLs and the USDC mint's owner (`getAccountInfo`), and a
// blockhash. A capture run asks a public Solana mainnet node for the account reads (read-only) and records the
// answers in the file; the blockhash is a fixed made-up one (32 × 0x05). Every other request is refused. The hub
// wallet of the user for relay id 1 is core's sodaxHubWallet (the test checks it), so Sonic is never asked. Random
// bytes (the swaps' intent ids) come from a fixed counter, so a run is deterministic:
//
//   node packages/core/test/fixtures/capture-sodax-solana-sdk.mjs ~/Documents/hana-id-sample-partner > packages/core/test/fixtures/sodax-solana-sdk-built.json
//
// packages/sodax/test/solana-sodax-deposit.test.ts rebuilds the file offline from the recorded answers with the same
// installed SDK (buildSodaxSolanaDeposits below) and expects it byte for byte, so an SDK change to the shape fails.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** The made-up user: the Ed25519 public key of the seed 32 × 0x07 (packages/sodax/test/solana-helpers.ts's KEY). */
export const SOLANA_USER = 'GmaDrppBC7P5ARKV8g3djiwP89vz1jLK23V2GBjuAEGB';
/** core's sodaxHubWallet(1, SOLANA_USER's 32 bytes); the test checks it. */
export const SOLANA_HUB_WALLET = '0xe809f7047EB45BAA9A1c89091B3884E0a5ab4Ad0';
export const EVM_USER = '0xCD2a3d9F938E13CD947Ec05AbC7FE734Df8DD826';
/** Keypair.fromRawEd25519Seed(32 × 0x07), as capture-sodax-requests.mjs. */
export const STELLAR_USER = 'GDVEU3DD4KOFECV66VIHWEZOYX4ZKR3WV27L464SIIPOU2IUI3JCZA57';
/** capture-sodax-sui-sdk.mjs's made-up Sui user. */
export const SUI_USER = '0x6c889013fb165a3a991a62d706af2435d3145a2655347074db6fc94b0eb97ad3';
/** The made-up blockhash every built transaction carries (32 × 0x05 in base58). */
export const BLOCKHASH = 'LbUiWL3xVV8hTFYBVdbTNrpDo41NKS6o3LHHuDzjfcY';
export const NOW_SECONDS = BigInt(Date.UTC(2026, 11, 18, 12) / 1000);
const DEADLINE = NOW_SECONDS + 600n;
const SOL = '11111111111111111111111111111111';
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const BASE_USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
const BASE_ETH = '0x0000000000000000000000000000000000000000';
const ARBITRUM_USDC = '0xaf88d065e77c8cC2239327C5EDb3A432268e5831';
const STELLAR_USDC = 'CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75';
const SUI_USDC = '0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC';
/** The node a capture run asks (read-only account reads only). */
const NODE = 'https://solana-rpc.publicnode.com';

const json = (v) => JSON.stringify(v, (_, x) => (typeof x === 'bigint' ? x.toString() : x));
const key = (method, params) => `${method} ${json(params)}`;

/**
 * Builds the deposits with the SDK in `sdkDir`/node_modules. `read(method, params)` answers the node's account reads
 * (a capture run asks NODE; the test replays the recorded answers). Returns the file's content and the answers used.
 */
export async function buildSodaxSolanaDeposits(sdkDir, read) {
  const modules = `${sdkDir}/node_modules`;
  const answers = {};
  const realFetch = globalThis.fetch;
  const realRandom = globalThis.crypto.getRandomValues.bind(globalThis.crypto);
  let counter = 0;
  globalThis.crypto.getRandomValues = (a) => {
    for (let i = 0; i < a.length; i++) a[i] = (counter++ * 131 + 7) & 0xff;
    return a;
  };
  globalThis.fetch = async (url, init) => {
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    const one = async (req) => {
      const { method, params, id } = req;
      if (method === 'getLatestBlockhash') return { jsonrpc: '2.0', id, result: { context: { slot: 1 }, value: { blockhash: BLOCKHASH, lastValidBlockHeight: 2 } } };
      if (method === 'getAccountInfo') {
        const k = key(method, params);
        answers[k] ??= await read(method, params);
        return { jsonrpc: '2.0', id, result: answers[k] };
      }
      throw new Error(`network blocked: ${url} ${method ?? ''}`);
    };
    if (body === null) throw new Error(`network blocked: ${url}`);
    const result = Array.isArray(body) ? await Promise.all(body.map(one)) : await one(body);
    return new Response(JSON.stringify(result), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    const { Sodax, ChainKeys } = await import(pathToFileURL(`${modules}/@sodax/sdk/dist/index.mjs`).href);
    const sodax = new Sodax();
    sodax.hubProvider.hubAddressMap.set(`${SOLANA_USER}:${ChainKeys.SOLANA_MAINNET}`, SOLANA_HUB_WALLET);
    sodax.spoke.stellar.checkDestination = async ({ address }) => {
      if (address !== STELLAR_USER) throw new Error(`unexpected Stellar receiver ${address}`);
      return { ready: true };
    };
    const out = [];
    const fail = (name, r) => new Error(`${name}: ${json(r.error)}`);
    const keep = (name, reading, amount, value) => {
      const { tx, relayData } = value;
      out.push({ name, built: true, reading, amount: amount.toString(), tx: { from: tx.from, to: tx.to, value: tx.value.toString(), data: tx.data }, relayData: { address: relayData.address, payload: relayData.payload } });
    };
    const swap = async (name, inputToken, inputAmount, dstChainKey, dstAddress, outputToken) => {
      const params = { srcChainKey: ChainKeys.SOLANA_MAINNET, dstChainKey, srcAddress: SOLANA_USER, dstAddress, inputToken, outputToken, inputAmount, minOutputAmount: 900_000n, deadline: DEADLINE, allowPartialFill: false, solver: '0x0000000000000000000000000000000000000000', data: '0x' };
      const r = await sodax.swaps.createIntent({ params, raw: true, skipSimulation: true });
      if (!r.ok) throw fail(name, r);
      keep(name, 'swap', inputAmount, r.value);
    };
    const bridge = async (name, amount, dstChainKey, dstToken, recipient) => {
      const params = { srcChainKey: ChainKeys.SOLANA_MAINNET, dstChainKey, srcAddress: SOLANA_USER, srcToken: USDC, amount, dstToken, recipient };
      const r = await sodax.bridge.createBridgeIntent({ params, raw: true, skipSimulation: true });
      if (!r.ok) throw fail(name, r);
      keep(name, 'bridge', amount, r.value);
    };
    await swap('Solana SOL → Base USDC', SOL, 10_000_000n, ChainKeys.BASE_MAINNET, EVM_USER, BASE_USDC);
    await swap('Solana USDC → Base ETH', USDC, 1_000_000n, ChainKeys.BASE_MAINNET, EVM_USER, BASE_ETH);
    await bridge('Solana USDC → Base USDC', 1_000_000n, ChainKeys.BASE_MAINNET, BASE_USDC, EVM_USER);
    await bridge('Solana USDC → Arbitrum USDC', 1_000_000n, ChainKeys.ARBITRUM_MAINNET, ARBITRUM_USDC, EVM_USER);
    await bridge('Solana USDC → Stellar USDC', 1_000_000n, ChainKeys.STELLAR_MAINNET, STELLAR_USDC, STELLAR_USER);
    await bridge('Solana USDC → Sui USDC', 1_000_000n, ChainKeys.SUI_MAINNET, SUI_USDC, SUI_USER);
    const sdk = JSON.parse(readFileSync(`${modules}/@sodax/sdk/package.json`, 'utf8')).version;
    const file = {
      about: 'BUILT, NEVER SIGNED OR SENT: Sodax deposits from Solana as @sodax/sdk builds them in raw mode (tx and relayData), for a made-up user, with a made-up blockhash. Not chain data. Rebuilt by capture-sodax-solana-sdk.mjs.',
      sdk,
      user: SOLANA_USER,
      hubWallet: SOLANA_HUB_WALLET,
      blockhash: BLOCKHASH,
      deposits: out,
      nodeAnswers: answers,
    };
    return file;
  } finally {
    globalThis.fetch = realFetch;
    globalThis.crypto.getRandomValues = realRandom;
  }
}

/** Asks NODE once per read (read-only). */
async function ask(fetchImpl, method, params) {
  const r = await fetchImpl(NODE, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  const j = await r.json();
  if (j.error || !('result' in j)) throw new Error(`${NODE} ${method}: ${JSON.stringify(j.error ?? j)}`);
  return j.result;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const realFetch = globalThis.fetch;
  const file = await buildSodaxSolanaDeposits(process.argv[2] ?? `${process.env.HOME}/Documents/hana-id-sample-partner`, (method, params) => ask(realFetch, method, params));
  process.stdout.write(`${JSON.stringify(file, null, 2)}\n`);
}
