// The shared Sodax deposit reader (src/sodax-deposit.ts; D476, D492): every request @sodax/sdk 2.4.0 builds for the
// sample partner's six tokens (fixtures/sodax-sdk-requests.json: all 18 cross-chain swaps with no fee, with a
// percentage fee and with a fixed fee, and the USDC bridge both ways), what the reader makes of each, what it doesn't
// read, and that it never throws. Then the move's proof: the mainnet demo after the move (src/mainnet-demo.ts) and
// its logic before it (mainnet-demo-before-reader.ts) agree on every fixture, every crafted case and every one-byte
// mutation, in the vault's mode, the popup's mode and with no wallets given.
import { readFileSync } from 'node:fs';
import { Address, Asset, Operation, xdr } from '@stellar/stellar-base';
import { type Hex, decodeAbiParameters, decodeFunctionData, encodeAbiParameters, encodeFunctionData, parseAbi, parseAbiParameters, serializeTransaction } from 'viem';
import { describe, expect, it } from 'vitest';
import type { ApprovalSubject } from '../src/approval.ts';
import { decodeApprovalRequest } from '../src/decode/request.ts';
import type { DecodedApproval } from '../src/decode/request.ts';
import { MAINNET_DEMO, type DemoAssessment, type DemoBridgeRecipients, assessMainnetDemo, fixedMainnetDemoPrices } from '../src/mainnet-demo.ts';
import { assessFullReading } from './full-reading.ts';
import { BASE_AND_STELLAR_DEMO } from './demo-base-stellar.ts';
import { STELLAR_MAINNET_PASSPHRASE } from '../src/networks.ts';
import { SODAX, type SodaxDepositReading, type SodaxReadOptions, readSodaxDeposit, readSodaxEvmDeposit, readSodaxStellarDeposit, sodaxHubWallet, sodaxHubWalletOf } from '../src/sodax-deposit.ts';
import { DEADLINE_WHY, expiredRequest, flooredAssessment } from './deadline-floor.ts';
import { assessMainnetDemoBefore } from './mainnet-demo-before-reader.ts';
import { FIXTURE_FEE_RECEIVER, baseSwapWith, feeEntry, stellarSwapWith, stellarSubject as stellarSubjectOf } from './sodax-subjects.ts';
import { OTHER, USER, addressAuth, feeBumpBytes, i128, invocation, paymentOp, sorobanData, sourceAuth, txBytes } from './stellar-fixtures.ts';

interface EvmTx {
  readonly to: Hex;
  readonly value: string;
  readonly data: Hex;
}
interface StellarCall {
  readonly to: string;
  /** The deposit call's five arguments, as the SDK's buildDepositCall gives them (base64 ScVal XDR). */
  readonly args: readonly string[];
}
interface Captured {
  readonly name: string;
  readonly chain: 'base' | 'stellar';
  readonly amount: string;
  readonly tx: EvmTx | StellarCall;
  readonly fee?: 'none' | 'percentage' | 'amount';
  readonly feeAmount?: string;
}
const FIXTURES = JSON.parse(readFileSync(new URL('./fixtures/sodax-sdk-requests.json', import.meta.url), 'utf8')) as {
  source: string;
  user: string;
  evmUser: string;
  deadline: string;
  swaps: Captured[];
  bridges: Captured[];
};

// The fixtures' clock: the deadline the SDK was given is NOW + 10 minutes (the sample's DEADLINE_SECONDS).
const NOW = Date.UTC(2026, 10, 6, 12);
const EVM_USER = '0xCD2a3d9F938E13CD947Ec05AbC7FE734Df8DD826';
const OTHER_EVM = '0xbBbBBBBbbBBBbbbBbbBbbbbBBbBbbbbBbBbbBBbB';
const WALLETS = { evm: EVM_USER, stellar: USER };
// The factory's own answers (rpc.soniclabs.com, `getDeployedAddress`, 2026-11-09; D476), as the capture was given them.
const BASE_HUB_WALLET = '0xF05e4fB1A3917A7Fd722749047c2f6795Fa1368B';
const STELLAR_HUB_WALLET = '0x00504aAc4AfF32F24E4dD77b6b81d6aF2d936B6E';
const AM_STELLAR = SODAX.assetManagers.stellar;
const AM_BASE = SODAX.assetManagers.evm[8453] as Hex;
const PRICES = fixedMainnetDemoPrices();
const MODES: ReadonlyArray<DemoBridgeRecipients | undefined> = [{ wallets: WALLETS }, 'shown', undefined];

const evmSubject = (tx: EvmTx, chainId = 8453, address = EVM_USER): ApprovalSubject => ({
  kind: 'evm_tx',
  chain: 'evm',
  address,
  context: { chainId },
  bytes: Buffer.from(serializeTransaction({ type: 'eip1559', chainId, nonce: 1, maxFeePerGas: 0n, maxPriorityFeePerGas: 0n, gas: 21_000n, to: tx.to, value: BigInt(tx.value), data: tx.data }).slice(2), 'hex'),
});

const scArgs = (call: StellarCall) => call.args.map((a) => xdr.ScVal.fromXDR(a, 'base64'));
const amountOf = (v: xdr.ScVal) => BigInt(v.u128().lo().toString()) + (BigInt(v.u128().hi().toString()) << 64n);
/** The deposit operation, with the source-account authorization a simulation gives it (the token's transfer under it). */
function depositOp(args: xdr.ScVal[], auth?: xdr.SorobanAuthorizationEntry[]): xdr.Operation {
  const token = Address.fromScVal(args[1]!).toString();
  const root = invocation(AM_STELLAR, 'transfer', args, [invocation(token, 'transfer', [args[0]!, new Address(AM_STELLAR).toScVal(), i128(amountOf(args[2]!))])]);
  return Operation.invokeContractFunction({ contract: AM_STELLAR, function: 'transfer', args, auth: auth ?? [sourceAuth(root)] });
}
const stellarSubject = (ops: xdr.Operation[], o: { passphrase?: string; feeBump?: boolean; address?: string } = {}): ApprovalSubject => {
  // A fee bump must bid at least the inner fee per operation (feeBumpBytes bids 1000).
  const bytes = txBytes(ops, { soroban: sorobanData(), fee: o.feeBump ? '1000' : '100000' });
  return { kind: 'stellar_tx', chain: 'stellar', address: o.address ?? USER, context: { networkPassphrase: o.passphrase ?? STELLAR_MAINNET_PASSPHRASE }, bytes: o.feeBump ? feeBumpBytes(bytes) : bytes };
};
const subjectOf = (c: Captured, o: { chainId?: number; address?: string; passphrase?: string } = {}): ApprovalSubject =>
  c.chain === 'base' ? evmSubject(c.tx as EvmTx, o.chainId, o.address) : stellarSubject([depositOp(scArgs(c.tx as StellarCall))], o);

// The demo's listing with no review signed: Base and Stellar (Arbitrum's own cases are in mainnet-demo.test.ts).
const OPTIONS: SodaxReadOptions = { listing: BASE_AND_STELLAR_DEMO, receivers: { wallets: WALLETS }, nowMs: NOW };
const read = (s: ApprovalSubject, options: Partial<SodaxReadOptions> = {}): SodaxDepositReading => readSodaxDeposit(decodeApprovalRequest(s), s.address, { ...OPTIONS, ...options });

const NO_FEE = FIXTURES.swaps.filter((s) => s.fee === 'none');
const WITH_FEE = FIXTURES.swaps.filter((s) => s.fee !== 'none');
const ALL = [...FIXTURES.swaps, ...FIXTURES.bridges];
const fixture = (name: string, fee = 'none') => FIXTURES.swaps.find((s) => s.name === name && s.fee === fee)!;
const bridge = (name: string) => FIXTURES.bridges.find((s) => s.name === name)!;

// What each of the sample's six tokens is in the demo's listing (pinned by mainnet-demo.test.ts).
const TOKENS: Record<string, { symbol: string; decimals: number; native: boolean }> = {
  'Base ETH': { symbol: 'ETH', decimals: 18, native: true },
  'Base USDC': { symbol: 'USDC', decimals: 6, native: false },
  'Base EURC': { symbol: 'EURC', decimals: 6, native: false },
  'Stellar XLM': { symbol: 'XLM', decimals: 7, native: true },
  'Stellar USDC': { symbol: 'USDC', decimals: 7, native: false },
  'Stellar EURC': { symbol: 'EURC', decimals: 7, native: false },
};
const pairOf = (name: string) => name.split(' → ') as [string, string];
/** 900,000 units of the output (what the capture asked for), in its decimals. */
const MIN_SHOWN: Record<number, string> = { 18: '0.0000000000009', 7: '0.09', 6: '0.9' };

describe('the fixtures are the SDK’s own requests', () => {
  it('has all 18 cross-chain pairs of the six tokens, each with no fee, a percentage fee and a fixed fee, and both bridges', () => {
    expect(FIXTURES.source).toMatch(/^@sodax\/sdk 2\.4\.0, offline/u);
    expect(FIXTURES.user).toBe(USER);
    expect(FIXTURES.evmUser).toBe(EVM_USER);
    expect(FIXTURES.deadline).toBe(String(NOW / 1000 + 600));
    for (const fee of ['none', 'percentage', 'amount']) {
      const names = FIXTURES.swaps.filter((s) => s.fee === fee).map((s) => s.name);
      expect(new Set(names).size).toBe(18);
      for (const name of names) expect(TOKENS[pairOf(name)[0]]!.symbol && TOKENS[pairOf(name)[1]]).toBeTruthy();
    }
    expect(FIXTURES.bridges.map((b) => b.name)).toEqual(['Base USDC → Stellar USDC', 'Stellar USDC → Base USDC']);
  });

  it('sends every request to the asset manager the reader pins (the SDK’s packaged config)', () => {
    for (const c of ALL) expect(c.tx.to, c.name).toBe(c.chain === 'base' ? AM_BASE : AM_STELLAR);
    expect(MAINNET_DEMO.evm[8453]!.sodaxAssetManager).toBe(AM_BASE);
    expect(MAINNET_DEMO.stellar.sodaxAssetManager).toBe(AM_STELLAR);
    expect(MAINNET_DEMO.sodaxIntents).toBe(SODAX.intents);
    // The demo's bridge is the reader's, Sui's member a source and Solana's still delivery-only for the demo (it reads
    // nothing signed on Solana yet).
    expect(MAINNET_DEMO.sodaxBridge).toEqual({ ...SODAX.bridge, usdc: SODAX.bridge.usdc.filter((m) => m.chain !== 'solana'), payoutUsdc: SODAX.bridge.usdc.filter((m) => m.chain === 'solana'), hubWalletFactory: SODAX.hubWalletFactory });
  });

  it('carries a partner fee as Sodax does: the approval is the whole deposit, the intent’s input is the deposit less the fee', () => {
    const intentsAbi = parseAbi([
      'function createIntent((uint256 intentId, address creator, address inputToken, address outputToken, uint256 inputAmount, uint256 minOutputAmount, uint256 deadline, bool allowPartialFill, uint256 srcChain, uint256 dstChain, bytes srcAddress, bytes dstAddress, address solver, bytes data) intent)',
    ]);
    const spokeAbi = parseAbi(['function transfer(address token, bytes to, uint256 amount, bytes data) payable']);
    for (const c of FIXTURES.swaps) {
      const hubData = c.chain === 'base' ? (decodeFunctionData({ abi: spokeAbi, data: (c.tx as EvmTx).data }).args[3] as Hex) : (`0x${scArgs(c.tx as StellarCall)[4]!.bytes().toString('hex')}` as Hex);
      const [calls] = decodeAbiParameters(parseAbiParameters('(address,uint256,bytes)[]'), hubData) as unknown as [[Hex, bigint, Hex][]];
      const gross = decodeFunctionData({ abi: parseAbi(['function approve(address,uint256)']), data: calls[0]![2] }).args[1];
      const intent = decodeFunctionData({ abi: intentsAbi, data: calls[1]![2] }).args[0];
      expect(gross, c.name).toBe(BigInt(c.amount));
      expect(intent.inputAmount + BigInt(c.feeAmount!), c.name).toBe(gross);
      expect(intent.data === '0x', c.name).toBe(c.fee === 'none');
    }
  });
});

describe('the shared module’s own pins', () => {
  it('pins Sodax’s programs as @sodax/sdk 2.2.0 and 2.4.0 package them', () => {
    expect(SODAX).toEqual({
      networks: [
        { id: 'base', name: 'Base', kind: 'evm', chainId: 8453, relayChainId: 30, assetManager: '0x348BE44F63A458be9C1b13D6fD8e99048F297Bc3' },
        { id: 'stellar', name: 'Stellar', kind: 'stellar', networkPassphrase: 'Public Global Stellar Network ; September 2015', relayChainId: 27, assetManager: 'CCGF33A4CO6D3BXFEKPXVCFCZBK76I3AQOZK6KIKRPAWAZR3632WHCJ3' },
        { id: 'arbitrum', name: 'Arbitrum', kind: 'evm', chainId: 42161, relayChainId: 23, assetManager: '0x348BE44F63A458be9C1b13D6fD8e99048F297Bc3' },
        { id: 'optimism', name: 'Optimism', kind: 'evm', chainId: 10, relayChainId: 24, assetManager: '0x348BE44F63A458be9C1b13D6fD8e99048F297Bc3' },
        { id: 'polygon', name: 'Polygon', kind: 'evm', chainId: 137, relayChainId: 5, assetManager: '0x348BE44F63A458be9C1b13D6fD8e99048F297Bc3' },
        { id: 'bnb', name: 'BNB Chain', kind: 'evm', chainId: 56, relayChainId: 4, assetManager: '0x348BE44F63A458be9C1b13D6fD8e99048F297Bc3' },
        { id: 'avalanche', name: 'Avalanche', kind: 'evm', chainId: 43114, relayChainId: 6, assetManager: '0x5bDD1E1C5173F4c912cC919742FB94A55ECfaf86' },
        { id: 'ethereum', name: 'Ethereum', kind: 'evm', chainId: 1, relayChainId: 2, assetManager: '0x39E77f86C1B1f3fbAb362A82b49D2E86C09659B4' },
        // Piece M5b: Sui mainnet, read from two providers (its reader has no caller yet).
        { id: 'sui', name: 'Sui', kind: 'sui', chainIdentifier: '4btiuiMPvEENsttpZC7CZ53DruC3MAgfznDbASZ7DR6S', relayChainId: 21, assetManager: { package: '0xc43afa921150b1bf1ac1d1b545b0a7ffaacc5b293398becbb4c821e430c11a72', module: 'asset_manager', function: 'transfer' }, config: { objectId: '0xcb7346339340b7f8dea40fcafb70721dc2fcfa7e8626a89fd954d46c1f928b61', initialSharedVersion: 515_353_333n }, connection: { objectId: '0x3ee76d13909ac58ae13baab4c9be5a5142818d9a387aed641825e5d4356969bf', initialSharedVersion: 515_353_329n } },
        // Piece M6b: Solana mainnet, read from two providers (its reader has no caller yet; test/sodax-solana-deposit.test.ts
        // derives every account again).
        {
          id: 'solana',
          name: 'Solana',
          kind: 'solana',
          genesisHash: '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d',
          relayChainId: 1,
          assetManager: { program: 'AnCCJjheynmGqPp6Vgat9DTirGKD4CtQzP8cwTYV8qKH', programData: 'xQdZRWaGxWURHguoFfGUUUkssR2Zf1noEi5Z1Na6sWz' },
          connection: { program: 'GxS8i6D9qQjbSeniD487CnomUxU2pXt6V8P96T6MkUXB', programData: 'FoiTEQ29B13yZSrBQoBW7V75dSWUbmL6kjnsTi6BGNUL', config: '4sjRmizKHuBhaYihu4Lsn9ia7JQ9BBw1VcBDLA1vVYms' },
          config: '5FnNTHFrcZGmbNtzVCBexxY5LEFYJY93C2xrLRsRyBkL',
          nativeVault: 'FRNR8SpqXU3YL7FAeVqBf9vqU2An4SxS2pGYxXCrV4aY',
          authority: 'B4wh2vvHgECtjH2spudaAomrykzJejZNkW922ctB1Uch',
          tokenVaults: { EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: '28MrCrLHN8aoQd4KLX6dsqYxNZ6XxbZTeGb4a6bqBvhg' },
          hub: { chainId: 146, assetManager: '0x60c5681bD1DB4e50735c4cA3386005A4BA4937C0' },
        },
      ],
      assetManagers: {
        evm: {
          8453: '0x348BE44F63A458be9C1b13D6fD8e99048F297Bc3',
          42161: '0x348BE44F63A458be9C1b13D6fD8e99048F297Bc3',
          10: '0x348BE44F63A458be9C1b13D6fD8e99048F297Bc3',
          137: '0x348BE44F63A458be9C1b13D6fD8e99048F297Bc3',
          56: '0x348BE44F63A458be9C1b13D6fD8e99048F297Bc3',
          43114: '0x5bDD1E1C5173F4c912cC919742FB94A55ECfaf86',
          1: '0x39E77f86C1B1f3fbAb362A82b49D2E86C09659B4',
        },
        stellar: 'CCGF33A4CO6D3BXFEKPXVCFCZBK76I3AQOZK6KIKRPAWAZR3632WHCJ3' },
      stellarNetworkPassphrase: 'Public Global Stellar Network ; September 2015',
      intents: '0x6382D6ccD780758C5e8A6123c33ee8F4472F96ef',
      hubWalletFactory: '0xA0ed3047D358648F2C0583B415CffCA571FDB544',
      bridge: {
        vault: '0xAbbb91c0617090F0028BDC27597Cd0D038F3A833',
        hubAssetManager: '0x60c5681bD1DB4e50735c4cA3386005A4BA4937C0',
        usdc: [
          { hubAsset: '0x72E852545B024ddCbc5b70C1bCBDAA025164259C', decimals: 6, chain: 'evm', chainName: 'Base', relayChainId: 30 },
          { hubAsset: '0x348007B53F25A9A857aB8eA81ec9E3CCBCf440f2', decimals: 7, chain: 'stellar', chainName: 'Stellar', relayChainId: 27 },
          { hubAsset: '0xdB7BdA65c3a1C51D64dC4444e418684677334109', decimals: 6, chain: 'evm', chainName: 'Arbitrum', relayChainId: 23 },
          { hubAsset: '0xb7C213CbD24967dE9838fa014668FDDB338f724B', decimals: 6, chain: 'evm', chainName: 'Optimism', relayChainId: 24 },
          { hubAsset: '0xa36893ba308b332FDEbfa95916D1dF3a2e3CF8B3', decimals: 6, chain: 'evm', chainName: 'Polygon', relayChainId: 5 },
          { hubAsset: '0x41abF4B1559FF709Ef8150079BcB26DB1Fffd117', decimals: 6, chain: 'evm', chainName: 'Avalanche', relayChainId: 6 },
          { hubAsset: '0x46BD0cE9b2b455ac4377cD142eCB8B719715197D', decimals: 6, chain: 'evm', chainName: 'Ethereum', relayChainId: 2 },
          // Piece M5b: Sui's member, a spoke member since Sui became a source network.
          { hubAsset: '0x5635369c8a29A081d26C2e9e28012FCa548BA0Cb', decimals: 6, chain: 'sui', chainName: 'Sui', relayChainId: 21 },
          // Piece M6b: Solana's member (stage A1's payout member), a spoke member since Solana became a source network.
          { hubAsset: '0xC3f020057510ffE10Ceb882e1B48238b43d78a5e', decimals: 6, chain: 'solana', chainName: 'Solana', relayChainId: 1 },
        ],
      },
    });
    expect(Object.isFrozen(SODAX) && Object.isFrozen(SODAX.assetManagers) && Object.isFrozen(SODAX.assetManagers.evm) && Object.isFrozen(SODAX.bridge) && Object.isFrozen(SODAX.bridge.usdc)).toBe(true);
    expect(SODAX.bridge.usdc.every((side) => Object.isFrozen(side))).toBe(true);
    expect(Object.isFrozen(SODAX.networks) && SODAX.networks.every((n) => Object.isFrozen(n))).toBe(true);
    // A row's nested records are frozen too: no caller can re-point a pinned account.
    const solana = SODAX.networks.find((n) => n.kind === 'solana');
    expect(solana && [solana.assetManager, solana.connection, solana.tokenVaults, solana.hub].every((o) => Object.isFrozen(o))).toBe(true);
  });

  // The factory's own answers through rpc.soniclabs.com (read-only `getDeployedAddress`, 2026-11-09).
  it.each([
    ['a Base address', 30, EVM_USER, '0xF05e4fB1A3917A7Fd722749047c2f6795Fa1368B'],
    ['another Base address', 30, OTHER_EVM, '0xe72338645575223efA8c6063246e07D952F2514C'],
    ['an EVM address under Stellar’s relay id', 27, EVM_USER, '0xD146a78303b3Dc78a1061c4DcCB3f3B0e6F8d391'],
  ] as const)('derives the hub wallet offline exactly as the factory answers: %s', (_name, relay, user, wallet) => {
    expect(sodaxHubWallet(relay, Uint8Array.from(Buffer.from(user.slice(2), 'hex')))).toBe(wallet);
  });

  it('derives each network’s hub wallet from its relay id and the address as Sodax encodes it', () => {
    expect(sodaxHubWalletOf('base', EVM_USER)).toBe(BASE_HUB_WALLET);
    expect(sodaxHubWalletOf('stellar', USER)).toBe(STELLAR_HUB_WALLET);
    expect(sodaxHubWalletOf('stellar', OTHER)).toBe('0xB19704b8F84Ba567d36A643BD61fa0ed8A624417');
    expect(sodaxHubWallet(27, Uint8Array.from(Buffer.from(new Address(USER).toScVal().toXDR('hex'), 'hex')))).toBe(STELLAR_HUB_WALLET);
  });
});

describe('readSodaxDeposit: what it reads', () => {
  it.each(NO_FEE.map((c) => [c.name, c] as const))('reads %s as a swap to the user’s own wallet, in the vault’s mode and the popup’s', (name, c) => {
    const [from, to] = pairOf(name);
    const src = TOKENS[from]!;
    const dst = TOKENS[to]!;
    const evm = c.chain === 'base';
    for (const receivers of [{ wallets: WALLETS }, 'shown'] as const) {
      const r = read(subjectOf(c), { receivers });
      expect(r).toMatchObject({
        kind: 'swap',
        chain: evm ? 'evm' : 'stellar',
        asset: { symbol: src.symbol, decimals: src.decimals },
        native: src.native,
        amount: BigInt(c.amount),
        hubWallet: evm ? BASE_HUB_WALLET : STELLAR_HUB_WALLET,
        swap: {
          toChain: evm ? 'Stellar' : 'Base',
          recipient: evm ? USER : EVM_USER,
          minimumOutput: MIN_SHOWN[dst.decimals],
          outputSymbol: dst.symbol,
          approved: BigInt(c.amount),
          inputAmount: BigInt(c.amount),
          minOutputAmount: 900_000n,
          deadline: BigInt(FIXTURES.deadline),
        },
      });
    }
  });

  it('reads the USDC bridge both ways, exactly 1:1, to the user’s own wallet', () => {
    expect(read(subjectOf(bridge('Base USDC → Stellar USDC')))).toMatchObject({
      kind: 'bridge',
      chain: 'evm',
      asset: { symbol: 'USDC', decimals: 6 },
      amount: 1_000_000n,
      hubWallet: BASE_HUB_WALLET,
      bridge: { symbol: 'USDC', amount: '1', fromChain: 'Base', toChain: 'Stellar', recipient: USER },
    });
    expect(read(subjectOf(bridge('Stellar USDC → Base USDC')))).toMatchObject({
      kind: 'bridge',
      chain: 'stellar',
      asset: { symbol: 'USDC', decimals: 7 },
      amount: 10_000_000n,
      hubWallet: STELLAR_HUB_WALLET,
      bridge: { symbol: 'USDC', amount: '1', fromChain: 'Stellar', toChain: 'Base', recipient: EVM_USER },
    });
  });

  it('returns the native value sent beside a token deposit and the transaction’s maximum fee', () => {
    const fees = (tx: EvmTx, value: bigint) => ({
      kind: 'evm_tx' as const,
      chain: 'evm' as const,
      address: EVM_USER,
      context: { chainId: 8453 },
      bytes: Buffer.from(serializeTransaction({ type: 'eip1559', chainId: 8453, nonce: 1, maxFeePerGas: 2_000_000_000n, maxPriorityFeePerGas: 1n, gas: 300_000n, to: tx.to, value, data: tx.data }).slice(2), 'hex'),
    });
    const token = fixture('Base USDC → Stellar XLM').tx as EvmTx;
    expect(read(fees(token, 0n))).toMatchObject({ kind: 'swap', native: false, extraNativeValue: 0n, maxFee: 600_000_000_000_000n });
    expect(read(fees(token, 7n))).toMatchObject({ kind: 'swap', native: false, extraNativeValue: 7n, maxFee: 600_000_000_000_000n });
    const eth = fixture('Base ETH → Stellar XLM').tx as EvmTx;
    expect(read(fees(eth, 10n ** 15n))).toMatchObject({ kind: 'swap', native: true, amount: 10n ** 15n, extraNativeValue: 0n });
    expect(read(subjectOf(fixture('Stellar USDC → Base ETH')))).toMatchObject({ kind: 'swap', extraNativeValue: 0n, maxFee: 105_000n }); // the envelope's fee: 100,000 bid plus the 5,000 resource fee
  });

  it('reads a deposit with no hub calls as a plain deposit, which needs no wallets', () => {
    const spokeAbi = parseAbi(['function transfer(address token, bytes to, uint256 amount, bytes data) payable']);
    const usdc = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
    const base = evmSubject({ to: AM_BASE, value: '0', data: encodeFunctionData({ abi: spokeAbi, functionName: 'transfer', args: [usdc, BASE_HUB_WALLET, 1_000_000n, '0x'] }) });
    expect(read(base, { receivers: undefined })).toMatchObject({ kind: 'deposit', chain: 'evm', asset: { symbol: 'USDC' }, amount: 1_000_000n, native: false, hubWallet: BASE_HUB_WALLET });
    const args = scArgs(fixture('Stellar XLM → Base USDC').tx as StellarCall);
    args[4] = xdr.ScVal.scvBytes(Buffer.alloc(0));
    expect(read(stellarSubject([depositOp(args)]), { receivers: undefined })).toMatchObject({ kind: 'deposit', chain: 'stellar', asset: { symbol: 'XLM' }, native: true, hubWallet: STELLAR_HUB_WALLET });
  });
});

describe('readSodaxDeposit: what it doesn’t read', () => {
  const unread = (reason: string, why: string | null) => ({ kind: 'unread', reason, why });

  it.each(WITH_FEE.map((c) => [`${c.name} (${c.fee} fee)`, c] as const))('does not read %s without `fees: ‘read’`', (_name, c) => {
    for (const receivers of [{ wallets: WALLETS }, 'shown'] as const) expect(read(subjectOf(c), { receivers })).toEqual(unread('unknown_call', 'a swap carrying a fee or delivery data'));
  });

  it('does not read a swap or a bridge with no wallets and no ‘shown’', () => {
    for (const c of NO_FEE) expect(read(subjectOf(c), { receivers: undefined }), c.name).toEqual(unread('unknown_call', 'a swap whose recipient can’t be checked'));
    for (const c of FIXTURES.bridges) expect(read(subjectOf(c), { receivers: undefined }), c.name).toEqual(unread('unknown_call', 'a bridge whose recipient can’t be checked'));
  });

  it('does not read a swap whose output goes to another wallet of the user’s in the vault’s mode, and names it in the popup’s', () => {
    const c = fixture('Base USDC → Stellar XLM');
    expect(read(subjectOf(c), { receivers: { wallets: { evm: EVM_USER, stellar: OTHER } } })).toEqual(unread('wrong_destination', 'a recipient that isn’t yours'));
    expect(read(subjectOf(c), { receivers: 'shown' })).toMatchObject({ kind: 'swap', swap: { recipient: USER } });
  });

  it('does not read a deposit signed by someone whose hub wallet it doesn’t go to', () => {
    expect(read(subjectOf(fixture('Base USDC → Stellar XLM'), { address: OTHER_EVM }))).toEqual(unread('wrong_destination', 'a Sodax deposit to a hub wallet that isn’t yours'));
    // On Stellar the deposit names its `from`, which must be the signer: not read there, before the hub wallet.
    expect(read(subjectOf(fixture('Stellar USDC → Base ETH'), { address: OTHER }))).toEqual(unread('unknown_call', 'a Sodax deposit from another account'));
  });

  // The six chains new in @sodax/types 2.4.0, none supported: Sodax's relay id for each, and a hub asset of one of its
  // tokens (USDC where Sodax lists it). The reader takes only Base (30) and Stellar (27).
  const NEW_IN_2_4_0: readonly (readonly [name: string, relay: bigint, hubAsset: Hex])[] = [
    ['Monad', 48n, '0xc2C1a0D7814194545020cfef6cE6BE1Eb741ee38'],
    ['Tron', 728_126_428n, '0x61cd7FFcf33E3F5EB8280b94bc5180bc617b1da9'],
    ['XRP Ledger', 66n, '0x0895948Cda333E33e5aF401c595a477b3769005c'],
    ['TON', 607n, '0x40ccbaf7FeE4Af5d15E2356c9Cc8fE0d93b3D76e'],
    ['Zcash', 133n, '0x24312b2Cc7A56ADdD3a849Db5e9B81704D6B20af'],
    ['Cardano', 1_815n, '0xB1eE2A6920E335F5544Ec6a8070a1D92dcF25fa6'],
  ];

  it('takes no relay id but its networks’ (Base, Stellar, Arbitrum, Optimism, Polygon, Avalanche, Ethereum in the bridge): none of the six chains new in @sodax/types 2.4.0', () => {
    // Sui's member (relay 21) joined the spoke members in piece M5b, Solana's (relay 1) in piece M6b.
    expect(SODAX.bridge.usdc.map((side) => side.relayChainId)).toEqual([30, 27, 23, 24, 5, 6, 2, 21, 1]);
    for (const [name, relay] of NEW_IN_2_4_0) expect(SODAX.networks.some((n) => BigInt(n.relayChainId) === relay), name).toBe(false);
    for (const [name, relay] of NEW_IN_2_4_0) expect(SODAX.bridge.usdc.some((side) => BigInt(side.relayChainId) === relay), name).toBe(false);
  });

  it.each(NEW_IN_2_4_0)('does not read a swap paying out on %s (new in @sodax/types 2.4.0), exactly as on any chain it doesn’t list', (_name, relay, hubAsset) => {
    const to = (dstChain: bigint) => (i: Parameters<Parameters<typeof baseSwapWith>[1]>[0]) => ({ ...i, dstChain, dstAddress: EVM_USER.toLowerCase() as Hex, outputToken: hubAsset });
    const refused = unread('wrong_destination', 'a swap to a chain the demo doesn’t list');
    for (const name of ['Base USDC → Stellar XLM', 'Base ETH → Stellar USDC']) {
      const c = fixture(name);
      for (const receivers of [{ wallets: WALLETS }, 'shown'] as const) {
        const got = read(evmSubject(baseSwapWith(c, to(relay))), { receivers });
        expect(got, name).toEqual(refused);
        // As on Arbitrum (23, a Sodax chain the reader doesn't take) and on a relay id nobody lists.
        expect(read(evmSubject(baseSwapWith(c, to(23n))), { receivers })).toEqual(got);
        expect(read(evmSubject(baseSwapWith(c, to(987_654_321n))), { receivers })).toEqual(got);
      }
    }
    const c = fixture('Stellar XLM → Base USDC');
    const got = read(stellarSubject([stellarSwapWith(c, to(relay))]));
    expect(got).toEqual(refused);
    expect(read(stellarSubject([stellarSwapWith(c, to(23n))]))).toEqual(got);
  });

  it('does not read @sodax/sdk 2.4.0’s own USDC bridge to Monad (fixtures `otherChainBridges`): its withdrawal is to a hub asset the pair doesn’t have', () => {
    const bridges = (FIXTURES as unknown as { otherChainBridges: Captured[] }).otherChainBridges;
    expect(bridges.map((b) => b.name)).toEqual(['Base USDC → Monad USDC', 'Stellar USDC → Monad USDC']);
    for (const b of bridges) {
      for (const receivers of [{ wallets: WALLETS }, 'shown', undefined] as const) {
        const why = receivers === undefined ? 'a bridge whose recipient can’t be checked' : 'a bridge withdrawal that differs from the deposit';
        expect(read(subjectOf(b), { receivers }), `${b.name} ${String(receivers)}`).toEqual(unread('unknown_call', why));
      }
    }
  });

  // The deadline must be after the vault's clock and at most an hour after it, on every source network (the rule is the
  // shared hub-call reading's); 'shown' applies neither limit (the popup's clock is the device's).
  describe.each([
    ['Base', 'Base USDC → Stellar XLM', 8453],
    ['Arbitrum', 'Arbitrum ETH → Base USDC', 42161],
    ['Stellar', 'Stellar USDC → Base ETH', 0],
  ] as const)('a swap’s deadline, from %s', (_network, name, chainId) => {
    const nowS = BigInt(NOW / 1000);
    const at = (deadline: bigint): ApprovalSubject => {
      const c = [...FIXTURES.swaps, ...(FIXTURES as unknown as { arbitrumSwaps: Captured[] }).arbitrumSwaps].find((f) => f.name === name && (f.fee ?? 'none') === 'none')!;
      const change = (i: Parameters<Parameters<typeof baseSwapWith>[1]>[0]) => ({ ...i, deadline });
      return c.chain === 'stellar' ? stellarSubjectOf([stellarSwapWith(c, change)]) : evmSubject(baseSwapWith(c, change), chainId);
    };
    const refused = unread('unknown_call', 'a swap with no deadline, a past one, or one more than an hour away');
    it.each([
      ['a minute past', nowS - 60n, false],
      ['exactly now', nowS, false],
      ['one second after now', nowS + 1n, true],
      ['exactly an hour away', nowS + 3_600n, true],
      ['one second over the hour', nowS + 3_601n, false],
    ] as const)('%s', (_n, deadline, reads) => {
      const s = at(deadline);
      if (reads) expect(read(s, { listing: MAINNET_DEMO })).toMatchObject({ kind: 'swap', swap: { deadline } });
      else expect(read(s, { listing: MAINNET_DEMO })).toEqual(refused);
      expect(read(s, { listing: MAINNET_DEMO, receivers: 'shown' })).toMatchObject({ kind: 'swap', swap: { deadline } });
    });

    it('within a second, the clock counts in whole seconds (rounded down): 999 ms past a second is still that second', () => {
      const late = NOW + 999;
      expect(read(at(nowS), { listing: MAINNET_DEMO, nowMs: late })).toEqual(refused);
      expect(read(at(nowS + 1n), { listing: MAINNET_DEMO, nowMs: late })).toMatchObject({ kind: 'swap', swap: { deadline: nowS + 1n } });
      expect(read(at(nowS + 3_600n), { listing: MAINNET_DEMO, nowMs: late })).toMatchObject({ kind: 'swap', swap: { deadline: nowS + 3_600n } });
      expect(read(at(nowS + 3_601n), { listing: MAINNET_DEMO, nowMs: late })).toEqual(refused);
    });
  });

  it('does not read a swap whose deadline is more than an hour away for the vault’s clock (the popup doesn’t apply it)', () => {
    const c = fixture('Stellar EURC → Base EURC');
    const later = NOW - 3_600_000;
    expect(read(subjectOf(c), { nowMs: later })).toEqual(unread('unknown_call', 'a swap with no deadline, a past one, or one more than an hour away'));
    expect(read(subjectOf(c), { nowMs: later, receivers: 'shown' })).toMatchObject({ kind: 'swap' });
  });

  it('does not read a deposit of an asset the listing doesn’t have, and says which', () => {
    const empty = { evm: { 8453: { native: MAINNET_DEMO.evm[8453]!.native, tokens: {} } }, stellar: { native: MAINNET_DEMO.stellar.native, assets: {} } };
    expect(read(subjectOf(fixture('Base USDC → Stellar XLM')), { listing: empty })).toEqual(unread('unlisted_asset', 'the token 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913'));
    expect(read(subjectOf(fixture('Stellar USDC → Base ETH')), { listing: empty })).toEqual(unread('unlisted_asset', 'the token contract CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75'));
    // A swap into an asset the listing doesn't have.
    expect(read(subjectOf(fixture('Stellar XLM → Base USDC')), { listing: empty })).toEqual(unread('unknown_call', 'a swap into an asset the demo doesn’t list'));
  });

  it('does not read a Stellar deposit inside a fee-bump envelope or beside other operations', () => {
    const args = scArgs(fixture('Stellar USDC → Base ETH').tx as StellarCall);
    const why = 'a Sodax deposit inside a fee-bump transaction or beside other operations';
    expect(read(stellarSubject([depositOp(args)], { feeBump: true }))).toEqual(unread('unknown_call', why));
    expect(read(stellarSubject([depositOp(args), paymentOp()]))).toEqual(unread('unknown_call', why));
  });

  it('does not read a Stellar deposit without its authorization, or one authorized for another call', () => {
    const args = scArgs(fixture('Stellar USDC → Base ETH').tx as StellarCall);
    expect(read(stellarSubject([depositOp(args, [])]))).toEqual(unread('unknown_call', 'a Sodax deposit without its authorization'));
    const other = invocation(AM_STELLAR, 'transfer', [args[0]!, args[1]!, args[2]!, args[3]!, xdr.ScVal.scvBytes(Buffer.alloc(0))]);
    expect(read(stellarSubject([depositOp(args, [sourceAuth(other)])]))).toEqual(unread('unknown_call', 'an authorization for another call'));
    expect(read(stellarSubject([depositOp(args, [addressAuth(OTHER, other)])]))).toEqual(unread('unknown_call', 'an authorization for another account'));
  });

  it('reads nothing but a pinned asset manager on its own network', () => {
    const c = fixture('Base ETH → Stellar USDC');
    // The same bytes to the same address on other networks: Ethereum and Avalanche (whose asset managers are their own),
    // Base Sepolia, a chain nobody lists.
    for (const chainId of [1, 43114, 84532, 987_654_321]) expect(read(subjectOf(c, { chainId })), String(chainId)).toEqual({ kind: 'not_sodax' });
    // On Arbitrum, Optimism, Polygon and BNB Chain the address is Sodax's asset manager too, and Ethereum's and
    // Avalanche's own are theirs: a listing without them doesn't read it.
    for (const [chainId, to] of [[42161], [10], [137], [56], [1, '0x39E77f86C1B1f3fbAb362A82b49D2E86C09659B4'], [43114, '0x5bDD1E1C5173F4c912cC919742FB94A55ECfaf86']] as const) {
      const s = to ? evmSubject({ ...(c.tx as EvmTx), to }, chainId) : subjectOf(c, { chainId });
      expect(read(s), String(chainId)).toEqual(unread('unknown_call', 'a Sodax deposit on a chain Journear doesn’t list'));
    }
    expect(read(subjectOf(fixture('Stellar XLM → Base ETH'), { passphrase: 'Test SDF Network ; September 2015' }))).toEqual({ kind: 'not_sodax' });
    // Another contract on Base, a plain send, an ERC-20 transfer.
    expect(read(evmSubject({ ...(c.tx as EvmTx), to: OTHER_EVM }))).toEqual({ kind: 'not_sodax' });
    expect(read(evmSubject({ to: OTHER_EVM, value: '1', data: '0x' }))).toEqual({ kind: 'not_sodax' });
    expect(read(stellarSubject([paymentOp()]))).toEqual({ kind: 'not_sodax' });
    expect(readSodaxDeposit({ kind: 'personal_sign' } as DecodedApproval, EVM_USER, OPTIONS)).toEqual({ kind: 'not_sodax' });
  });

  it('says `malformed`, with no words, for a signer that isn’t an address, and never throws', () => {
    const c = fixture('Base USDC → Stellar XLM');
    const decoded = decodeApprovalRequest(subjectOf(c)) as Extract<DecodedApproval, { kind: 'evm_tx' }>;
    expect(readSodaxEvmDeposit(decoded.tx, 8453, 'not an address', OPTIONS)).toEqual(unread('malformed', null));
    const s = fixture('Stellar USDC → Base ETH');
    const stellar = decodeApprovalRequest(subjectOf(s)) as Extract<DecodedApproval, { kind: 'stellar_tx' }>;
    expect(readSodaxStellarDeposit(stellar.envelope.tx, STELLAR_MAINNET_PASSPHRASE, 0, 'GNOTANADDRESS', OPTIONS)).toEqual(unread('unknown_call', 'a Sodax deposit from another account'));
  });

  it('reads nothing through the per-chain readers either, unless the contract and the network are Sodax’s', () => {
    const c = fixture('Base USDC → Stellar XLM');
    const evm = (decodeApprovalRequest(subjectOf(c)) as Extract<DecodedApproval, { kind: 'evm_tx' }>).tx;
    expect(readSodaxEvmDeposit(evm, 8453, EVM_USER, OPTIONS).kind).toBe('swap');
    for (const chainId of [1, 43114, 84532]) expect(readSodaxEvmDeposit(evm, chainId, EVM_USER, OPTIONS), String(chainId)).toEqual({ kind: 'not_sodax' });
    for (const chainId of [42161, 10, 137, 56]) expect(readSodaxEvmDeposit(evm, chainId, EVM_USER, OPTIONS), String(chainId)).toEqual(unread('unknown_call', 'a Sodax deposit on a chain Journear doesn’t list'));
    expect(readSodaxEvmDeposit({ ...evm, to: OTHER_EVM }, 8453, EVM_USER, OPTIONS)).toEqual({ kind: 'not_sodax' });
    expect(readSodaxEvmDeposit({ ...evm, to: null }, 8453, EVM_USER, OPTIONS)).toEqual({ kind: 'not_sodax' });
    const s = fixture('Stellar USDC → Base ETH');
    const tx = (decodeApprovalRequest(subjectOf(s)) as Extract<DecodedApproval, { kind: 'stellar_tx' }>).envelope.tx;
    expect(readSodaxStellarDeposit(tx, STELLAR_MAINNET_PASSPHRASE, 0, USER, OPTIONS).kind).toBe('swap');
    expect(readSodaxStellarDeposit(tx, 'Test SDF Network ; September 2015', 0, USER, OPTIONS)).toEqual({ kind: 'not_sodax' });
    expect(readSodaxStellarDeposit(tx, STELLAR_MAINNET_PASSPHRASE, 1, USER, OPTIONS)).toEqual({ kind: 'not_sodax' });
    const other = (decodeApprovalRequest(stellarSubject([paymentOp(), depositOp(scArgs(s.tx as StellarCall))])) as Extract<DecodedApproval, { kind: 'stellar_tx' }>).envelope.tx;
    expect(readSodaxStellarDeposit(other, STELLAR_MAINNET_PASSPHRASE, 0, USER, OPTIONS)).toEqual({ kind: 'not_sodax' });
    expect(readSodaxStellarDeposit(other, STELLAR_MAINNET_PASSPHRASE, 1, USER, OPTIONS).kind).toBe('swap');
    const elsewhere = { ...tx, operations: tx.operations.map((op) => (op.type === 'invokeHostFunction' ? { ...op, hostFunction: { ...op.hostFunction, contract: 'CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA' } } : op)) } as typeof tx;
    expect(readSodaxStellarDeposit(elsewhere, STELLAR_MAINNET_PASSPHRASE, 0, USER, OPTIONS)).toEqual({ kind: 'not_sodax' });
  });
});

// ---- the move's proof ----

/**
 * The full reading (`assessFullReading`) gives the answer the frozen demo gave. The demo now reads what a call takes
 * first and by itself, so where that alone refuses, the words may differ: still a refusal where there was one.
 */
function agrees(s: ApprovalSubject, now: number, mode: DemoBridgeRecipients | undefined, before: DemoAssessment, label: string): void {
  if (!before.ok && !assessMainnetDemo(s, now, PRICES, mode).ok) return;
  expect(assessFullReading(s, now, PRICES, mode), label).toEqual(before);
}

/** The reading after the move and before it, on the same request, in every mode and at two clocks. */
function same(s: ApprovalSubject, label: string): void {
  for (const now of [NOW, NOW - 3_600_000]) {
    for (const mode of MODES) {
      // The deadline refusal's words name a past deadline today (the frozen demo's don't); nothing here is past at these clocks.
      agrees(s, now, mode, flooredAssessment(assessMainnetDemoBefore(s, now, PRICES, mode), false, mode), `${label} ${String(mode && (mode === 'shown' ? mode : 'wallets'))} ${now}`);
    }
  }
}

/** Every byte of `bytes` flipped by each mask, one at a time. */
function* flips(bytes: Uint8Array, masks: readonly number[]): Generator<[number, number, Uint8Array]> {
  for (let i = 0; i < bytes.length; i++) {
    for (const mask of masks) {
      const m = Uint8Array.from(bytes);
      m[i]! ^= mask;
      yield [i, mask, m];
    }
  }
}

describe('readSodaxDeposit with `fees: ‘read’` (piece D): one partner fee entry, read whole', () => {
  const unread = (reason: string, why: string | null) => ({ kind: 'unread', reason, why });
  const NOT_ONE_FEE = unread('unknown_call', 'a swap carrying intent data other than one partner fee');
  const withFees = (s: ApprovalSubject, receivers: SodaxReadOptions['receivers'] = { wallets: WALLETS }) => read(s, { receivers, fees: 'read' });
  /** The capture with its intent's data (and, to keep the sums, its input) replaced. */
  const swapWith = (c: Captured, change: Parameters<typeof baseSwapWith>[1]): ApprovalSubject =>
    c.chain === 'base' ? evmSubject(baseSwapWith(c as never, change)) : stellarSubjectOf([stellarSwapWith(c as never, change)]);
  const BASE = fixture('Base USDC → Stellar XLM', 'amount');
  const STELLAR = fixture('Stellar XLM → Base USDC', 'amount');

  it.each(WITH_FEE.map((c) => [`${c.name} (${c.fee} fee)`, c] as const))('reads %s with its fee, in the vault’s mode and the popup’s', (_name, c) => {
    for (const receivers of [{ wallets: WALLETS }, 'shown'] as const) {
      const r = withFees(subjectOf(c), receivers);
      expect(r).toMatchObject({ kind: 'swap', amount: BigInt(c.amount), swap: { approved: BigInt(c.amount), inputAmount: BigInt(c.amount) - BigInt(c.feeAmount!), fee: { amount: BigInt(c.feeAmount!), receiver: FIXTURE_FEE_RECEIVER } } });
    }
  });

  it('reads a swap with no fee exactly as before (no `fee`)', () => {
    for (const c of NO_FEE) {
      const r = withFees(subjectOf(c));
      expect(r, c.name).toEqual(read(subjectOf(c)));
      expect(r.kind === 'swap' && 'fee' in r.swap, c.name).toBe(false);
    }
  });

  it('returns the receiver EIP-55, whatever case the bytes give', () => {
    const r = withFees(swapWith(BASE, (i) => ({ ...i, data: feeEntry(1000n, '0xabcdefabcdefabcdefabcdefabcdefabcdefabcd') })));
    expect(r).toMatchObject({ kind: 'swap', swap: { fee: { receiver: '0xABcdEFABcdEFabcdEfAbCdefabcdeFABcDEFabCD' } } });
  });

  it.each([BASE, STELLAR].map((c) => [c.name, c] as const))('does not read %s with intent data that isn’t exactly one fee entry', (_n, c) => {
    const fee = feeEntry(1000n, FIXTURE_FEE_RECEIVER);
    // The control: the capture's own entry, re-encoded, reads.
    expect(withFees(swapWith(c, (i) => ({ ...i, data: fee })))).toMatchObject({ kind: 'swap', swap: { fee: { amount: 1000n } } });
    const arrayOf = (...entries: Hex[]): Hex =>
      `0x00${encodeAbiParameters(parseAbiParameters('((uint8 dataType, bytes data)[] data)'), [{ data: entries.map((e) => ({ dataType: Number.parseInt(e.slice(2, 4), 16), data: `0x${e.slice(4)}` as Hex })) }]).slice(2)}` as Hex;
    const refused: readonly [string, Hex][] = [
      // On chain an array's fee is its first fee entry that isn't fee 0 to the zero address (IntentDataLib.sol 93): an
      // array is refused, whatever it holds.
      ['an array holding the one fee entry', arrayOf(fee)],
      ['an array of an all-zero fee entry, then a real one (the chain pays the second)', arrayOf(feeEntry(0n, '0x0000000000000000000000000000000000000000'), fee)],
      ['an array of two equal fee entries', arrayOf(fee, fee)],
      ['an array of two fee entries that differ', arrayOf(feeEntry(1n, FIXTURE_FEE_RECEIVER), fee)],
      ['a hook entry', feeEntry(1000n, FIXTURE_FEE_RECEIVER, { type: 2 })],
      ['a delivery entry', feeEntry(1000n, FIXTURE_FEE_RECEIVER, { type: 3 })],
      ['a type the contract ignores', feeEntry(1000n, FIXTURE_FEE_RECEIVER, { type: 7 })],
      ['a byte too many', `${fee}00` as Hex],
      ['a byte too few', fee.slice(0, -2) as Hex],
      ['the type byte alone', '0x01'],
      ['the fee word with no receiver', fee.slice(0, 2 + 2 + 64) as Hex],
    ];
    for (const [what, data] of refused) expect(withFees(swapWith(c, (i) => ({ ...i, data }))), what).toEqual(NOT_ONE_FEE);
    expect(withFees(swapWith(c, (i) => ({ ...i, data: feeEntry(1000n, FIXTURE_FEE_RECEIVER, { receiverWord: `01${'00'.repeat(11)}${FIXTURE_FEE_RECEIVER.slice(2)}` }) })))).toEqual(unread('unknown_call', 'a partner fee with a malformed receiver'));
    expect(withFees(swapWith(c, (i) => ({ ...i, data: feeEntry(0n, FIXTURE_FEE_RECEIVER) })))).toEqual(unread('unknown_call', 'a partner fee of nothing, or to no one'));
    expect(withFees(swapWith(c, (i) => ({ ...i, data: feeEntry(1000n, '0x0000000000000000000000000000000000000000') })))).toEqual(unread('unknown_call', 'a partner fee of nothing, or to no one'));
  });

  it('does not read a fee that, with the input, is more than the approval (the contract couldn’t pull it)', () => {
    for (const c of [BASE, STELLAR]) {
      expect(withFees(swapWith(c, (i) => ({ ...i, data: feeEntry(1001n, FIXTURE_FEE_RECEIVER) }))), c.name).toEqual(unread('unknown_call', 'an intent and its fee above their approval'));
      // Less than the approval is read (the card, not the reader, requires the exact sum).
      expect(withFees(swapWith(c, (i) => ({ ...i, data: feeEntry(999n, FIXTURE_FEE_RECEIVER) }))), c.name).toMatchObject({ kind: 'swap', swap: { fee: { amount: 999n } } });
    }
  });

  it('still checks everything else first: a fee swap to someone else is the same `wrong_destination`', () => {
    expect(withFees(subjectOf(BASE), { wallets: { evm: EVM_USER, stellar: OTHER } })).toEqual(unread('wrong_destination', 'a recipient that isn’t yours'));
    expect(withFees(subjectOf(STELLAR), { wallets: { evm: OTHER_EVM, stellar: USER } })).toEqual(unread('wrong_destination', 'a recipient that isn’t yours'));
  });

  it('never throws, on any one-byte change of the fee entry', () => {
    const fee = feeEntry(1000n, FIXTURE_FEE_RECEIVER);
    for (let i = 1; i < fee.length / 2; i++) {
      const b = Number.parseInt(fee.slice(2 * i, 2 * i + 2), 16) ^ 0xff;
      const data = `${fee.slice(0, 2 * i)}${b.toString(16).padStart(2, '0')}${fee.slice(2 * i + 2)}` as Hex;
      const r = withFees(swapWith(BASE, (x) => ({ ...x, data })));
      expect(['swap', 'unread']).toContain(r.kind);
      // A change to the type byte, to the receiver's 12 zero bytes, or to the fee's top bytes (above the approval) is refused.
      if (i === 1 || (i >= 34 && i <= 45) || (i >= 2 && i <= 31)) expect(r.kind, `byte ${i - 1}`).toBe('unread');
    }
  });
});

describe('the mainnet demo is unchanged by the move (differential, against its logic before it)', () => {
  it.each(ALL.map((c) => [`${c.name}${c.fee && c.fee !== 'none' ? ` (${c.fee} fee)` : ''}`, c] as const))('agrees on %s', (name, c) => {
    same(subjectOf(c), name);
    // Signed by someone else, too.
    same(subjectOf(c, { address: c.chain === 'base' ? OTHER_EVM : OTHER }), `${name}, another signer`);
  });

  it('agrees on the shapes around a deposit: plain sends, token calls, other contracts, other networks and other envelopes', () => {
    const erc20 = parseAbi(['function transfer(address,uint256)', 'function approve(address,uint256)', 'function permit(address,address,uint256,uint256,uint8,bytes32,bytes32)']);
    const spokeAbi = parseAbi(['function transfer(address token, bytes to, uint256 amount, bytes data) payable']);
    const usdc = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913' as Hex;
    const swap = fixture('Base USDC → Stellar XLM').tx as EvmTx;
    const hubData = decodeFunctionData({ abi: spokeAbi, data: swap.data }).args[3] as Hex;
    const cases: Array<[string, ApprovalSubject]> = [
      ['a plain ETH send', evmSubject({ to: OTHER_EVM, value: '1000', data: '0x' })],
      ['a plain ETH send to the asset manager', evmSubject({ to: AM_BASE, value: '1000', data: '0x' })],
      ['a USDC transfer', evmSubject({ to: usdc, value: '0', data: encodeFunctionData({ abi: erc20, functionName: 'transfer', args: [OTHER_EVM, 5n] }) })],
      ['a USDC approval of the asset manager', evmSubject({ to: usdc, value: '0', data: encodeFunctionData({ abi: erc20, functionName: 'approve', args: [AM_BASE, 10n ** 30n] }) })],
      ['a USDC permit', evmSubject({ to: usdc, value: '0', data: encodeFunctionData({ abi: erc20, functionName: 'permit', args: [EVM_USER, OTHER_EVM, 1n, 1n, 27, `0x${'11'.repeat(32)}`, `0x${'22'.repeat(32)}`] }) })],
      ['another call to the asset manager', evmSubject({ to: AM_BASE, value: '0', data: encodeFunctionData({ abi: erc20, functionName: 'approve', args: [OTHER_EVM, 1n] }) })],
      ['a USDC deposit with ETH value too', evmSubject({ ...swap, value: '7' })],
      ['an ETH deposit whose value differs', evmSubject({ ...(fixture('Base ETH → Stellar XLM').tx as EvmTx), value: '1' })],
      ['a deposit of an unlisted token', evmSubject({ to: AM_BASE, value: '0', data: encodeFunctionData({ abi: spokeAbi, functionName: 'transfer', args: [OTHER_EVM, BASE_HUB_WALLET, 1_000_000n, hubData] }) })],
      ['a deposit whose calls spend more than it', evmSubject({ to: AM_BASE, value: '0', data: encodeFunctionData({ abi: spokeAbi, functionName: 'transfer', args: [usdc, BASE_HUB_WALLET, 999_999n, hubData] }) })],
      ['an over-cap deposit', evmSubject({ to: AM_BASE, value: '0', data: encodeFunctionData({ abi: spokeAbi, functionName: 'transfer', args: [usdc, BASE_HUB_WALLET, 10_000_000n, '0x'] }) })],
      ['a deposit on Ethereum', subjectOf(fixture('Base USDC → Stellar XLM'), { chainId: 1 })],
      ['a contract creation', { ...evmSubject({ to: OTHER_EVM, value: '0', data: '0x' }), bytes: Buffer.from(serializeTransaction({ type: 'eip1559', chainId: 8453, nonce: 1, maxFeePerGas: 0n, maxPriorityFeePerGas: 0n, gas: 21_000n, data: '0x6000' }).slice(2), 'hex') }],
      ['a signer that isn’t an address', subjectOf(fixture('Base USDC → Stellar XLM'), { address: 'not an address' })],
    ];
    const stellarSwap = scArgs(fixture('Stellar USDC → Base ETH').tx as StellarCall);
    const stellarEmpty = [...stellarSwap.slice(0, 4), xdr.ScVal.scvBytes(Buffer.alloc(0))];
    const otherCall = invocation(AM_STELLAR, 'transfer', stellarEmpty);
    cases.push(
      ['a Stellar payment', stellarSubject([paymentOp()])],
      // A deposit beside a payment signed then; it is refused now (mainnet-demo-one-route.test.ts).
      ['two Stellar swaps', stellarSubject([depositOp(stellarSwap), depositOp(stellarSwap)])],
      ['a swap, then a swap authorized for another call', stellarSubject([depositOp(stellarSwap), depositOp(stellarSwap, [sourceAuth(otherCall)])])],
      ['a swap, then a swap from another account', stellarSubject([depositOp(stellarSwap), depositOp([new Address(OTHER).toScVal(), ...stellarSwap.slice(1)])])],
      ['a Stellar deposit in a fee bump', stellarSubject([depositOp(stellarSwap)], { feeBump: true })],
      ['a Stellar deposit without its authorization', stellarSubject([depositOp(stellarSwap, [])])],
      ['a Stellar deposit authorized for another call', stellarSubject([depositOp(stellarSwap, [sourceAuth(otherCall)])])],
      ['a Stellar deposit authorized by another account', stellarSubject([depositOp(stellarSwap, [addressAuth(OTHER, otherCall)])])],
      ['a Stellar deposit of an unlisted token', stellarSubject([depositOp([stellarSwap[0]!, new Address(Asset.native().contractId('Test SDF Network ; September 2015')).toScVal(), ...stellarSwap.slice(2)])])],
      ['a Stellar deposit on testnet', stellarSubject([depositOp(stellarSwap)], { passphrase: 'Test SDF Network ; September 2015' })],
    );
    for (const [label, s] of cases) same(s, label);
  });

  // The vault's mode and the popup's (with no wallets, every swap and bridge is refused before its bytes matter).
  it('agrees on every one-byte change to a Base swap’s and a Base bridge’s calldata', { timeout: 120_000 }, () => {
    for (const c of [fixture('Base USDC → Stellar XLM'), bridge('Base USDC → Stellar USDC')]) {
      const name = c.name;
      const tx = c.tx as EvmTx;
      const data = Buffer.from(tx.data.slice(2), 'hex');
      for (const [i, mask, m] of flips(data, [0xff])) {
        const s = evmSubject({ ...tx, data: `0x${Buffer.from(m).toString('hex')}` });
        const expired = expiredRequest(s, NOW);
        for (const mode of MODES.slice(0, 2)) agrees(s, NOW, mode, flooredAssessment(assessMainnetDemoBefore(s, NOW, PRICES, mode), expired, mode), `${name} byte ${i} mask ${mask}`);
        // The reader never throws, and what it reads in the vault's mode still goes to the user's own wallets.
        const r = readSodaxDeposit(decodeApprovalRequest(s), EVM_USER, OPTIONS);
        if (r.kind === 'swap') expect([r.hubWallet, r.swap.recipient], `${name} byte ${i}`).toEqual([BASE_HUB_WALLET, USER]);
        if (r.kind === 'bridge') expect([r.hubWallet, r.bridge.recipient], `${name} byte ${i}`).toEqual([BASE_HUB_WALLET, USER]);
      }
    }
  });

  // The hub calls' own reading is the same code as on Base (above): here the hub wallet in full, the hub calls in the
  // vault's mode.
  it('agrees on every one-byte change to a Stellar swap’s and a Stellar bridge’s hub wallet and hub calls', { timeout: 120_000 }, () => {
    for (const c of [fixture('Stellar USDC → Base ETH'), bridge('Stellar USDC → Base USDC')]) {
      const name = c.name;
      const args = scArgs(c.tx as StellarCall);
      for (const at of [3, 4]) {
        for (const [i, mask, m] of flips(args[at]!.bytes(), [0xff])) {
          const changed = args.map((a, n) => (n === at ? xdr.ScVal.scvBytes(Buffer.from(m)) : a));
          const s = stellarSubject([depositOp(changed)]);
          const expired = expiredRequest(s, NOW);
          for (const mode of at === 3 ? MODES : MODES.slice(0, 1)) agrees(s, NOW, mode, flooredAssessment(assessMainnetDemoBefore(s, NOW, PRICES, mode), expired, mode), `${name} arg ${at} byte ${i} mask ${mask}`);
          const r = readSodaxDeposit(decodeApprovalRequest(s), USER, OPTIONS);
          if (r.kind === 'swap') expect([r.hubWallet, r.swap.recipient], `${name} arg ${at} byte ${i}`).toEqual([STELLAR_HUB_WALLET, EVM_USER]);
          if (r.kind === 'bridge') expect([r.hubWallet, r.bridge.recipient], `${name} arg ${at} byte ${i}`).toEqual([STELLAR_HUB_WALLET, EVM_USER]);
        }
      }
    }
  });

  it('agrees on every one-byte change to a whole Stellar swap envelope (its auth tree included)', { timeout: 120_000 }, () => {
    const s = subjectOf(fixture('Stellar XLM → Base EURC'));
    for (const [i, mask, m] of flips(s.bytes, [0x01])) {
      const changed = { ...s, bytes: m };
      const before = flooredAssessment(assessMainnetDemoBefore(changed, NOW, PRICES, { wallets: WALLETS }), expiredRequest(changed, NOW), { wallets: WALLETS });
      const after = assessFullReading(changed, NOW, PRICES, { wallets: WALLETS });
      // A change to the hub calls' deadline also breaks the auth tree's copy of the call. Before, that was refused for the
      // authorization (checked after the hub calls, and no deadline was too early); today a deadline it moves into the
      // past is refused first. Still a refusal, for the same reason, on the same network.
      if (!before.ok && before.message.includes('(an authorization for another call)') && !after.ok && after.message.includes(DEADLINE_WHY)) expect([after.reason, after.network]).toEqual([before.reason, before.network]);
      else agrees(changed, NOW, { wallets: WALLETS }, before, `byte ${i} mask ${mask}`);
      let decoded: DecodedApproval | null = null;
      try {
        decoded = decodeApprovalRequest(changed);
      } catch {
        // Not a request: nothing to read.
      }
      if (decoded) expect(() => readSodaxDeposit(decoded, USER, OPTIONS)).not.toThrow();
    }
  });
});

describe('a bridge with two fields broken: the refusal is the first check’s (the order is held)', () => {
  // The deposit's own checks come before its hub calls: the source member, then the receivers, then the amount. Each
  // pair is broken together, so swapping two checks changes the refusal and fails here.
  const spokeAbi = parseAbi(['function transfer(address token, bytes to, uint256 amount, bytes data) payable']);
  const HUB = parseAbiParameters('(address addr, uint256 value, bytes data)[]');
  const c = bridge('Base USDC → Stellar USDC');
  const unread = (reason: string, why: string) => ({ kind: 'unread', reason, why });
  /** The Base bridge with the deposit's amount, and every amount its hub calls name, set to `amount`. */
  const withAmount = (amount: bigint): ApprovalSubject => {
    const tx = c.tx as EvmTx;
    const [token, to, , data] = decodeFunctionData({ abi: spokeAbi, data: tx.data }).args as [Hex, Hex, bigint, Hex];
    // Each hub call's amount word, by selector: approve and deposit (word 2) the amount, withdraw (word 2) it in 18
    // decimals, the delivery (word 3) it in Stellar's 7.
    const amounts: Record<string, [number, bigint]> = { '0x095ea7b3': [1, amount], '0x47e7ef24': [1, amount], '0xf3fef3a3': [1, amount * 10n ** 12n], '0xc6b4180b': [2, amount * 10n] };
    const legs = (decodeAbiParameters(HUB, data)[0] as readonly { addr: Hex; value: bigint; data: Hex }[]).map((l) => {
      const [i, v] = amounts[l.data.slice(0, 10)]!;
      const at = 10 + i * 64;
      return { ...l, data: `${l.data.slice(0, at)}${v.toString(16).padStart(64, '0')}${l.data.slice(at + 64)}` as Hex };
    });
    const hubData = encodeAbiParameters(HUB, [legs]);
    return evmSubject({ ...tx, data: encodeFunctionData({ abi: spokeAbi, functionName: 'transfer', args: [token, to, amount, hubData] }) });
  };

  it('reads the bridge with its amounts set again (the control)', () => {
    expect(read(withAmount(1_000_000n))).toMatchObject({ kind: 'bridge', amount: 1_000_000n });
  });

  it('no receivers and an amount of 0: the receivers', () => {
    expect(read(withAmount(0n), { receivers: undefined })).toEqual(unread('unknown_call', 'a bridge whose recipient can’t be checked'));
    expect(read(withAmount(0n))).toEqual(unread('unknown_call', 'a bridge of nothing'));
  });
});
