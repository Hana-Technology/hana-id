// Rebuilds sodax-sdk-requests.json: the installed @sodax/sdk's own unsigned requests (2.4.0 today), built the way the
// sample partner builds them (its src/sodax/swap.ts `intentParams` and src/sodax/bridge.ts), for its six tokens.
// Offline: every fetch is refused, the hub-wallet read is answered from the factory's recorded answers (D476, read on
// Sonic 2026-11-09), Sonic's deposit simulation is skipped (it checks, it builds nothing), a Stellar deposit is
// captured as the SDK's own `buildDepositCall` arguments (its simulation and the auth entry it returns need the
// network; the test adds the source-account authorization the simulation gives), and the Stellar receiver check
// (since 2.4.0, before every swap and bridge: the account exists and holds the token's trustline, a Horizon read) is
// answered "ready" for the capture's own Stellar user. Reads the sample's installed SDK and changes nothing there.
// Arbitrum (Sodax piece F2): every swap from or to Arbitrum's ETH and USDC, with and without a fee, and the bridge
// between Arbitrum's USDC and Base's and Stellar's, as `arbitrumSwaps` and `arbitrumBridges`; the Arbitrum hub wallet
// is the factory's own answer for relay 23 (read on both Sonic providers 2026-12-16 UTC). A swap's intent id is random
// (the SDK's), so a run rebuilds other ids: the checked-in file is the 2.4.0 capture with the Arbitrum part appended
// from a run of 2026-12-16 UTC.
//
//   node packages/core/test/fixtures/capture-sodax-requests.mjs ~/Documents/hana-id-sample-partner > packages/core/test/fixtures/sodax-sdk-requests.json
const SAMPLE = `${process.argv[2] ?? `${process.env.HOME}/Documents/hana-id-sample-partner`}/node_modules`;
globalThis.fetch = async (u) => { throw new Error(`network blocked: ${u}`); };
const { Sodax, ChainKeys } = await import(`${SAMPLE}/@sodax/sdk/dist/index.mjs`);
const { Keypair } = await import(`${SAMPLE}/@stellar/stellar-base/lib/index.js`).then((m) => m.default ?? m).catch(async () => import(`${SAMPLE}/@stellar/stellar-sdk/lib/index.js`).then((m) => m.default ?? m));

const EVM_USER = '0xCD2a3d9F938E13CD947Ec05AbC7FE734Df8DD826';
const USER = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 7)).publicKey();
const BASE_HUB_WALLET = '0xF05e4fB1A3917A7Fd722749047c2f6795Fa1368B';
const STELLAR_HUB_WALLET = '0x00504aAc4AfF32F24E4dD77b6b81d6aF2d936B6E';
const ARBITRUM_HUB_WALLET = '0xB55cc9d26eDB051F7182A6C4cd7e9E88f5a29dF3';
const FEE_RECEIVER = '0x3333333333333333333333333333333333333333';
const NOW_SECONDS = BigInt(Date.UTC(2026, 10, 6, 12) / 1000);
const DEADLINE = NOW_SECONDS + 600n; // the sample's DEADLINE_SECONDS

const sodax = new Sodax();
sodax.hubProvider.hubAddressMap.set(`${EVM_USER}:${ChainKeys.BASE_MAINNET}`, BASE_HUB_WALLET);
sodax.hubProvider.hubAddressMap.set(`${USER}:${ChainKeys.STELLAR_MAINNET}`, STELLAR_HUB_WALLET);
sodax.hubProvider.hubAddressMap.set(`${EVM_USER}:${ChainKeys.ARBITRUM_MAINNET}`, ARBITRUM_HUB_WALLET);
// Stellar: the deposit call exactly as the SDK builds it (buildDepositCall); the simulation (network) is skipped.
sodax.spoke.stellar.deposit = async (p) => {
  const op = sodax.spoke.stellar.buildDepositCall(p);
  const args = op.body().invokeHostFunctionOp().hostFunction().invokeContract().args().map((a) => a.toXDR('base64'));
  return { from: p.srcAddress, to: sodax.config.getChainConfig(p.srcChainKey).addresses.assetManager, value: BigInt(p.amount), data: args };
};
// Stellar: the receiver check (account and trustline, a Horizon read) says ready for the capture's user; it builds nothing.
sodax.spoke.stellar.checkDestination = async ({ address }) => {
  if (address !== USER) throw new Error(`unexpected Stellar receiver ${address}`);
  return { ready: true };
};

const TOKENS = {
  'Base ETH': { chain: 'base', addr: '0x0000000000000000000000000000000000000000', amount: 10n ** 15n },
  'Base USDC': { chain: 'base', addr: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', amount: 1_000_000n },
  'Base EURC': { chain: 'base', addr: '0x60a3E35Cc302bFA44Cb288Bc5a4F316Fdb1adb42', amount: 1_000_000n },
  'Stellar XLM': { chain: 'stellar', addr: 'CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA', amount: 10_000_000n },
  'Stellar USDC': { chain: 'stellar', addr: 'CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75', amount: 10_000_000n },
  'Stellar EURC': { chain: 'stellar', addr: 'CDTKPWPLOURQA2SGTKTUQOWRCBZEORB4BWBOMJ3D3ZTQQSGE5F6JBQLV', amount: 10_000_000n },
};
const ARBITRUM_TOKENS = {
  'Arbitrum ETH': { chain: 'arbitrum', addr: '0x0000000000000000000000000000000000000000', amount: 10n ** 15n },
  'Arbitrum USDC': { chain: 'arbitrum', addr: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831', amount: 1_000_000n },
};
const key = (c) => (c === 'base' ? ChainKeys.BASE_MAINNET : c === 'arbitrum' ? ChainKeys.ARBITRUM_MAINNET : ChainKeys.STELLAR_MAINNET);
const own = (c) => (c === 'stellar' ? USER : EVM_USER);
const out = { swaps: [], bridges: [] };
const hexTx = (tx) => ({ to: tx.to, value: tx.value.toString(), data: tx.data });

const FEES = [undefined, { address: FEE_RECEIVER, percentage: 100 }, { address: FEE_RECEIVER, amount: 1000n }];
async function swap(fromName, from, toName, to, fee) {
  const params = {
    srcChainKey: key(from.chain), dstChainKey: key(to.chain), srcAddress: own(from.chain), dstAddress: own(to.chain),
    inputToken: from.addr, outputToken: to.addr, inputAmount: from.amount, minOutputAmount: 900_000n, deadline: DEADLINE,
    allowPartialFill: false, solver: '0x0000000000000000000000000000000000000000', data: '0x',
  };
  const r = await sodax.swaps.createIntent({ params, raw: true, skipSimulation: true, extras: fee ? { partnerFee: fee } : undefined });
  if (!r.ok) throw new Error(`${fromName} → ${toName}: ${JSON.stringify(r.error, (k, v) => (typeof v === 'bigint' ? v.toString() : v))}`);
  const fe = fee ? ('percentage' in fee ? 'percentage' : 'amount') : 'none';
  return { name: `${fromName} → ${toName}`, fee: fe, chain: from.chain, amount: from.amount.toString(), tx: from.chain === 'stellar' ? { to: r.value.tx.to, args: r.value.tx.data } : hexTx(r.value.tx), feeAmount: r.value.intent.feeAmount.toString() };
}
async function bridge(fromName, from, toName, to) {
  const params = { srcChainKey: key(from.chain), dstChainKey: key(to.chain), srcAddress: own(from.chain), srcToken: from.addr, amount: from.amount, dstToken: to.addr, recipient: own(to.chain) };
  const r = await sodax.bridge.createBridgeIntent({ params, raw: true, skipSimulation: true });
  if (!r.ok) throw new Error(`bridge ${fromName}: ${JSON.stringify(r.error, (k, v) => (typeof v === 'bigint' ? v.toString() : v))}`);
  const tx = r.value.tx ?? r.value;
  return { name: `${fromName} → ${toName}`, chain: from.chain, amount: from.amount.toString(), tx: from.chain === 'stellar' ? { to: tx.to, args: tx.data } : hexTx(tx) };
}

for (const fee of FEES) {
  for (const [fromName, from] of Object.entries(TOKENS)) {
    for (const [toName, to] of Object.entries(TOKENS)) {
      if (from.chain === to.chain) continue;
      const params = {
        srcChainKey: key(from.chain), dstChainKey: key(to.chain), srcAddress: own(from.chain), dstAddress: own(to.chain),
        inputToken: from.addr, outputToken: to.addr, inputAmount: from.amount, minOutputAmount: 900_000n, deadline: DEADLINE,
        allowPartialFill: false, solver: '0x0000000000000000000000000000000000000000', data: '0x',
      };
      const r = await sodax.swaps.createIntent({ params, raw: true, skipSimulation: true, extras: fee ? { partnerFee: fee } : undefined });
      if (!r.ok) throw new Error(`${fromName} → ${toName}: ${JSON.stringify(r.error, (k, v) => (typeof v === 'bigint' ? v.toString() : v))}`);
      const fe = fee ? ('percentage' in fee ? 'percentage' : 'amount') : 'none';
      out.swaps.push({ name: `${fromName} → ${toName}`, fee: fe, chain: from.chain, amount: from.amount.toString(), tx: from.chain === 'base' ? hexTx(r.value.tx) : { to: r.value.tx.to, args: r.value.tx.data }, feeAmount: r.value.intent.feeAmount.toString() });
    }
  }
}
for (const [fromName, toName] of [['Base USDC', 'Stellar USDC'], ['Stellar USDC', 'Base USDC']]) {
  const from = TOKENS[fromName], to = TOKENS[toName];
  const params = { srcChainKey: key(from.chain), dstChainKey: key(to.chain), srcAddress: own(from.chain), srcToken: from.addr, amount: from.amount, dstToken: to.addr, recipient: own(to.chain) };
  const r = await sodax.bridge.createBridgeIntent({ params, raw: true, skipSimulation: true });
  if (!r.ok) throw new Error(`bridge ${fromName}: ${JSON.stringify(r.error, (k, v) => (typeof v === 'bigint' ? v.toString() : v))}`);
  out.bridges.push({ name: `${fromName} → ${toName}`, chain: from.chain, amount: from.amount.toString(), tx: from.chain === 'base' ? hexTx(r.value.tx ?? r.value) : { to: (r.value.tx ?? r.value).to, args: (r.value.tx ?? r.value).data } });
}
// The USDC bridge to Monad (new in 2.4.0, not supported by Journear), from each of the sample's chains: the reader
// must refuse it as it refuses any bridge it doesn't take (sodax-deposit.test.ts).
out.otherChainBridges = [];
const MONAD_USDC = '0x754704Bc059F8C67012fEd69BC8A327a5aafb603';
for (const fromName of ['Base USDC', 'Stellar USDC']) {
  const from = TOKENS[fromName];
  const params = { srcChainKey: key(from.chain), dstChainKey: ChainKeys.MONAD_MAINNET, srcAddress: own(from.chain), srcToken: from.addr, amount: from.amount, dstToken: MONAD_USDC, recipient: EVM_USER };
  const r = await sodax.bridge.createBridgeIntent({ params, raw: true, skipSimulation: true });
  if (!r.ok) throw new Error(`bridge ${fromName} → Monad: ${JSON.stringify(r.error, (k, v) => (typeof v === 'bigint' ? v.toString() : v))}`);
  const tx = r.value.tx ?? r.value;
  out.otherChainBridges.push({ name: `${fromName} → Monad USDC`, chain: from.chain, amount: from.amount.toString(), tx: from.chain === 'base' ? hexTx(tx) : { to: tx.to, args: tx.data } });
}
// Arbitrum: every swap with Arbitrum on one side (not Arbitrum to Arbitrum), then the three-member bridge's four
// directions that touch Arbitrum.
out.arbitrumSwaps = [];
const ALL = { ...TOKENS, ...ARBITRUM_TOKENS };
for (const fee of FEES) {
  for (const [fromName, from] of Object.entries(ALL)) {
    for (const [toName, to] of Object.entries(ALL)) {
      if (from.chain === to.chain || (from.chain !== 'arbitrum' && to.chain !== 'arbitrum')) continue;
      out.arbitrumSwaps.push(await swap(fromName, from, toName, to, fee));
    }
  }
}
out.arbitrumBridges = [];
for (const [fromName, toName] of [['Arbitrum USDC', 'Base USDC'], ['Arbitrum USDC', 'Stellar USDC'], ['Base USDC', 'Arbitrum USDC'], ['Stellar USDC', 'Arbitrum USDC']]) {
  out.arbitrumBridges.push(await bridge(fromName, ALL[fromName], toName, ALL[toName]));
}
const sdk = JSON.parse((await import('node:fs')).readFileSync(`${SAMPLE}/@sodax/sdk/package.json`, 'utf8')).version;
console.log(JSON.stringify({ source: `@sodax/sdk ${sdk}, offline (capture-sodax-requests.mjs)`, user: USER, evmUser: EVM_USER, deadline: DEADLINE.toString(), ...out }, null, 1));
