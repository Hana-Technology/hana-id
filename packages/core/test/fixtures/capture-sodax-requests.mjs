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
// Piece F4 (Optimism, Polygon, BNB Chain, Avalanche, Ethereum), as `f4Swaps` and `f4Bridges`: from each of their tokens
// to Base USDC, Stellar XLM and Arbitrum ETH and from Base ETH, Stellar USDC and Arbitrum USDC to each, with no fee;
// from each network's first token to every other F4 network's first token; each network's first token to Base USDC and
// back with each kind of fee; and every bridge direction between a F4 vault member and any other member. Hub wallets
// are the factory's own answers for relays 24, 5, 4, 6 and 2 (both Sonic providers, 2026-12-16 about 20:40 UTC). The
// F4 part was appended to the checked-in file from a run of 2026-12-16 UTC (the rest left as it was: intent ids are
// random).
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
/** Piece F4: EVM_USER's hub wallet under each network's relay id (the factory's answers). */
const F4 = {
  optimism: { key: ChainKeys.OPTIMISM_MAINNET, hubWallet: '0x625Ca368c3792c9d88Ef3A0bC23322144AE6Ff6e', name: 'Optimism', tokens: [['ETH', '0x0000000000000000000000000000000000000000', 10n ** 15n], ['USDC', '0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85', 1_000_000n]] },
  polygon: { key: ChainKeys.POLYGON_MAINNET, hubWallet: '0x23cfE65BbF42aeCc63495Cb17210Ba3274F6d8F4', name: 'Polygon', tokens: [['POL', '0x0000000000000000000000000000000000000000', 10n ** 18n], ['USDC', '0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359', 1_000_000n]] },
  bnb: { key: ChainKeys.BSC_MAINNET, hubWallet: '0xbC95838C1c828858B82be7C7266bc728aa4f85ad', name: 'BNB Chain', tokens: [['BNB', '0x0000000000000000000000000000000000000000', 10n ** 15n]] },
  avalanche: { key: ChainKeys.AVALANCHE_MAINNET, hubWallet: '0xFACad9370C4e65b19033230785C89E000fAa818A', name: 'Avalanche', tokens: [['AVAX', '0x0000000000000000000000000000000000000000', 10n ** 16n], ['USDC', '0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E', 1_000_000n]] },
  ethereum: { key: ChainKeys.ETHEREUM_MAINNET, hubWallet: '0x2DdcA6D59DFdC52b8b6A38E6988950c1259E4484', name: 'Ethereum', tokens: [['ETH', '0x0000000000000000000000000000000000000000', 10n ** 15n], ['USDC', '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', 1_000_000n]] },
};
const FEE_RECEIVER = '0x3333333333333333333333333333333333333333';
const NOW_SECONDS = BigInt(Date.UTC(2026, 10, 6, 12) / 1000);
const DEADLINE = NOW_SECONDS + 600n; // the sample's DEADLINE_SECONDS

const sodax = new Sodax();
sodax.hubProvider.hubAddressMap.set(`${EVM_USER}:${ChainKeys.BASE_MAINNET}`, BASE_HUB_WALLET);
sodax.hubProvider.hubAddressMap.set(`${USER}:${ChainKeys.STELLAR_MAINNET}`, STELLAR_HUB_WALLET);
sodax.hubProvider.hubAddressMap.set(`${EVM_USER}:${ChainKeys.ARBITRUM_MAINNET}`, ARBITRUM_HUB_WALLET);
for (const n of Object.values(F4)) sodax.hubProvider.hubAddressMap.set(`${EVM_USER}:${n.key}`, n.hubWallet);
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
/**
 * Stage A1 of Solana and Sui mainnet: the receivers on Solana and Sui, the Ed25519 public key of the seed 32 × 0x09 as
 * its Solana address, and BLAKE2b-256(0x00 ‖ that key) as its Sui address (core's solanaAddress and suiAddress).
 */
const SOLANA_USER = 'J2xccRtuG43drESLYznHhLhQkLTdfepcKYbiQ9BsJVaf';
const SUI_USER = '0x6c889013fb165a3a991a62d706af2435d3145a2655347074db6fc94b0eb97ad3';
const PAYOUT = { solana: { key: ChainKeys.SOLANA_MAINNET, user: SOLANA_USER }, sui: { key: ChainKeys.SUI_MAINNET, user: SUI_USER } };
const key = (c) => (c === 'base' ? ChainKeys.BASE_MAINNET : c === 'arbitrum' ? ChainKeys.ARBITRUM_MAINNET : c === 'stellar' ? ChainKeys.STELLAR_MAINNET : c in PAYOUT ? PAYOUT[c].key : F4[c].key);
const own = (c) => (c === 'stellar' ? USER : c in PAYOUT ? PAYOUT[c].user : EVM_USER);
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
// Piece F4.
const F4_TOKENS = Object.fromEntries(Object.entries(F4).flatMap(([c, n]) => n.tokens.map(([sym, addr, amount]) => [`${n.name} ${sym}`, { chain: c, addr, amount }])));
const EVERY = { ...ALL, ...F4_TOKENS };
const first = (c) => Object.keys(F4_TOKENS).find((k) => F4_TOKENS[k].chain === c);
out.f4Swaps = [];
for (const c of Object.keys(F4)) {
  const mine = Object.keys(F4_TOKENS).filter((k) => F4_TOKENS[k].chain === c);
  for (const from of mine) for (const to of ['Base USDC', 'Stellar XLM', 'Arbitrum ETH']) out.f4Swaps.push(await swap(from, EVERY[from], to, EVERY[to]));
  for (const from of ['Base ETH', 'Stellar USDC', 'Arbitrum USDC']) for (const to of mine) out.f4Swaps.push(await swap(from, EVERY[from], to, EVERY[to]));
  for (const d of Object.keys(F4)) if (d !== c) out.f4Swaps.push(await swap(first(c), EVERY[first(c)], first(d), EVERY[first(d)]));
}
for (const fee of FEES.slice(1)) {
  for (const c of Object.keys(F4)) {
    out.f4Swaps.push(await swap(first(c), EVERY[first(c)], 'Base USDC', EVERY['Base USDC'], fee));
    out.f4Swaps.push(await swap('Base USDC', EVERY['Base USDC'], first(c), EVERY[first(c)], fee));
  }
}
out.f4Bridges = [];
const MEMBERS = ['Base USDC', 'Stellar USDC', 'Arbitrum USDC', 'Optimism USDC', 'Polygon USDC', 'Avalanche USDC', 'Ethereum USDC'];
for (const from of MEMBERS) for (const to of MEMBERS) if (from !== to && (EVERY[from].chain in F4 || EVERY[to].chain in F4)) out.f4Bridges.push(await bridge(from, EVERY[from], to, EVERY[to]));
// Stage A1 of Solana and Sui mainnet, as `solsuiSwaps` and `solsuiBridges`: from Base's, Arbitrum's and Stellar's coin
// and USDC to Solana's SOL and USDC and Sui's SUI and USDC (each with no fee; from Base USDC also with each kind of
// fee), and the USDC bridge from Base, Arbitrum and Stellar to Solana and to Sui. Nothing from Solana or Sui (stages A2
// and A3). Appended to the checked-in file from a run of 2026-12-17 UTC (the rest left as it was: intent ids are random).
const PAYOUT_TOKENS = {
  'Solana SOL': { chain: 'solana', addr: '11111111111111111111111111111111', amount: 10n ** 7n },
  'Solana USDC': { chain: 'solana', addr: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', amount: 1_000_000n },
  'Sui SUI': { chain: 'sui', addr: '0x0000000000000000000000000000000000000000000000000000000000000002::sui::SUI', amount: 10n ** 9n },
  'Sui USDC': { chain: 'sui', addr: '0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC', amount: 1_000_000n },
};
const SOURCES = ['Base ETH', 'Base USDC', 'Arbitrum ETH', 'Arbitrum USDC', 'Stellar XLM', 'Stellar USDC'];
out.solsuiSwaps = [];
for (const from of SOURCES) for (const [to, t] of Object.entries(PAYOUT_TOKENS)) out.solsuiSwaps.push(await swap(from, ALL[from], to, t));
for (const fee of FEES.slice(1)) for (const to of ['Solana USDC', 'Sui USDC']) out.solsuiSwaps.push(await swap('Base USDC', ALL['Base USDC'], to, PAYOUT_TOKENS[to], fee));
out.solsuiBridges = [];
for (const from of ['Base USDC', 'Arbitrum USDC', 'Stellar USDC']) for (const to of ['Solana USDC', 'Sui USDC']) out.solsuiBridges.push(await bridge(from, ALL[from], to, PAYOUT_TOKENS[to]));
const sdk = JSON.parse((await import('node:fs')).readFileSync(`${SAMPLE}/@sodax/sdk/package.json`, 'utf8')).version;
console.log(JSON.stringify({ source: `@sodax/sdk ${sdk}, offline (capture-sodax-requests.mjs)`, user: USER, evmUser: EVM_USER, solanaUser: SOLANA_USER, suiUser: SUI_USER, deadline: DEADLINE.toString(), ...out }, null, 1));
