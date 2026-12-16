// Sodax's network table (src/sodax-networks.ts) and the shared code over more than one EVM network (Sodax piece F1):
// - the table as pinned (Base, Stellar, and Arbitrum since piece F2), its invariants, and Arbitrum's hub wallets as the
//   factory answers them;
// - with a test-only extra network ("Testchain": EVM chain 990001, relay id 91, the same asset manager address as
//   Base's, its own coin and an 18-decimal USDC in the sodaUSDC vault), loaded in place of the real table:
//   - a deposit's hub wallet derives from its own network's relay id, never Base's; with Base's and Testchain's relay ids
//     swapped in the table, every one of the SDK's own Base deposits reads as `wrong_destination`;
//   - one address on two networks is matched on chain id and address together;
//   - a swap's output is read from the destination network's own assets only, never another network's token;
//   - a swap or bridge to a network the caller's listing doesn't have keeps today's reason and words;
//   - the bridge among three members: each direction, a wrong member, the source's own network, and dust with 18 and
//     7 decimals;
//   - the reviewed card: one entry per source network, a card only when the destination's entry is live too, its title
//     and its "On {network}" row from the destination network.
import { StrKey } from '@stellar/stellar-base';
import { type Hex, encodeAbiParameters, encodeFunctionData, parseAbi, parseAbiParameters } from 'viem';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ApprovalSubject } from '../src/approval.ts';
import { decodeApprovalRequest } from '../src/decode/request.ts';
import { MAINNET_DEMO } from '../src/mainnet-demo.ts';
import { STELLAR_MAINNET_PASSPHRASE } from '../src/networks.ts';
import { SODAX, SODAX_NETWORKS, SODAX_USDC_VAULT_MEMBERS, sodaxHubWallet, sodaxHubWalletOf } from '../src/sodax-deposit.ts';
import type { SodaxHubAsset } from '../src/sodax-hub-assets.ts';
import { BASE_HUB_WALLET, EVM_USER, type EvmTx, HUB_APPROVE_ABI, HUB_TRANSFER_ABI, HUB_VAULT_ABI, NOW, OTHER_EVM, SDK_FIXTURES, WALLETS, bridgeFixture, depositOp, evmSubject, stellarCallsWith, stellarSubject, subjectOf } from './sodax-subjects.ts';
import { USER } from './stellar-fixtures.ts';

describe('the network table as pinned', () => {
  it('has Base, Stellar and Arbitrum, with their chain, relay id and asset manager (@sodax/sdk 2.2.0, Arbitrum read from the chain; packages/sodax checks @sodax/types)', () => {
    expect(SODAX_NETWORKS).toEqual([
      { id: 'base', name: 'Base', kind: 'evm', chainId: 8453, relayChainId: 30, assetManager: '0x348BE44F63A458be9C1b13D6fD8e99048F297Bc3' },
      { id: 'stellar', name: 'Stellar', kind: 'stellar', networkPassphrase: STELLAR_MAINNET_PASSPHRASE, relayChainId: 27, assetManager: 'CCGF33A4CO6D3BXFEKPXVCFCZBK76I3AQOZK6KIKRPAWAZR3632WHCJ3' },
      { id: 'arbitrum', name: 'Arbitrum', kind: 'evm', chainId: 42161, relayChainId: 23, assetManager: '0x348BE44F63A458be9C1b13D6fD8e99048F297Bc3' },
    ]);
    expect(SODAX_USDC_VAULT_MEMBERS.map((m) => [m.network, m.hubAsset, m.decimals])).toEqual([
      ['base', '0x72E852545B024ddCbc5b70C1bCBDAA025164259C', 6],
      ['stellar', '0x348007B53F25A9A857aB8eA81ec9E3CCBCf440f2', 7],
      ['arbitrum', '0xdB7BdA65c3a1C51D64dC4444e418684677334109', 6],
    ]);
    expect(Object.isFrozen(SODAX_NETWORKS) && SODAX_NETWORKS.every(Object.isFrozen) && Object.isFrozen(SODAX_USDC_VAULT_MEMBERS) && SODAX_USDC_VAULT_MEMBERS.every(Object.isFrozen)).toBe(true);
  });

  it('derives the shared reader’s pins from it: the asset managers, the bridge’s members, the demo’s', () => {
    expect(SODAX.networks).toBe(SODAX_NETWORKS);
    expect(SODAX.assetManagers.evm).toEqual({ 8453: SODAX_NETWORKS[0]!.assetManager, 42161: SODAX_NETWORKS[2]!.assetManager });
    expect(SODAX.bridge.usdc.map((u) => [u.chainName, u.relayChainId, u.hubAsset, u.decimals])).toEqual(SODAX_USDC_VAULT_MEMBERS.map((m) => {
      const n = SODAX_NETWORKS.find((x) => x.id === m.network)!;
      return [n.name, n.relayChainId, m.hubAsset, m.decimals];
    }));
    expect(MAINNET_DEMO.evm[8453]!.sodaxAssetManager).toBe(SODAX.assetManagers.evm[8453]);
  });

  it('asks for a hub wallet by network id, never by family', () => {
    expect(sodaxHubWalletOf('base', EVM_USER)).toBe(BASE_HUB_WALLET);
    expect(() => sodaxHubWalletOf('evm' as never, EVM_USER)).toThrow('not a Sodax network');
  });

  // The hub wallet factory's own answers on Sonic, `getDeployedAddress(23, user)`, read 2026-12-16 UTC at block
  // 84,201,760 from both providers (Sonic Labs, PublicNode), agreeing.
  it.each([
    ['0xCD2a3d9F938E13CD947Ec05AbC7FE734Df8DD826', '0xb55cc9d26edb051f7182a6c4cd7e9e88f5a29df3'],
    ['0x0000000000000000000000000000000000000001', '0xa7e391e7c61595bf774bd810900109e0fb93d192'],
    ['0x1111111111111111111111111111111111111111', '0xaaf9d67ff94c13c80c94386ca4d709f34892efcc'],
    ['0xffffffffffffffffffffffffffffffffffffffff', '0xe70af3ab176d368e1f8474baf7be12c9aa0dc347'],
    ['0xbBbBBBBbbBBBbbbBbbBbbbbBBbBbbbbBbBbbBBbB', '0x80c7291cb325319c6b3bb6ea291b0ef0c512cfcd'],
  ])('Arbitrum (relay 23): the hub wallet of %s is the factory’s answer, and not its Base one', (user, factory) => {
    expect(sodaxHubWalletOf('arbitrum', user).toLowerCase()).toBe(factory);
    expect(sodaxHubWallet(23, userBytes(user)).toLowerCase()).toBe(factory);
    expect(sodaxHubWalletOf('arbitrum', user)).not.toBe(sodaxHubWalletOf('base', user));
  });
});

// ---- a test-only third network, loaded in place of the real table ----

const TEST_CHAIN = 990_001;
const TEST_RELAY = 91;
const AM = '0x348BE44F63A458be9C1b13D6fD8e99048F297Bc3' as Hex;
const TEST_TOKEN = '0x9900000000000000000000000000000000000002' as Hex;
const TEST_NATIVE_HUB = '0x9999999999999999999999999999999999999901' as Hex;
const TEST_USDC_HUB = '0x9999999999999999999999999999999999999902' as Hex;
// A second token named USDC on Testchain, in 6 decimals, listed before the vault's 18-decimal one: nothing may find a
// token by its symbol.
const TEST_TOKEN6 = '0x9900000000000000000000000000000000000006' as Hex;
const TEST_USDC6_HUB = '0x9999999999999999999999999999999999999906' as Hex;
const TESTCHAIN = Object.freeze({ id: 'testchain', name: 'Testchain', kind: 'evm', chainId: TEST_CHAIN, relayChainId: TEST_RELAY, assetManager: AM });
const TEST_HUB_ASSETS: readonly SodaxHubAsset[] = [
  { hubAsset: TEST_NATIVE_HUB, network: 'testchain' as never, spoke: 'native', symbol: 'TST', decimals: 18 },
  { hubAsset: TEST_USDC6_HUB, network: 'testchain' as never, spoke: TEST_TOKEN6, symbol: 'USDC', decimals: 6 },
  { hubAsset: TEST_USDC_HUB, network: 'testchain' as never, spoke: TEST_TOKEN, symbol: 'USDC', decimals: 18 },
];

type Modules = {
  deposit: typeof import('../src/sodax-deposit.ts');
  assets: typeof import('../src/sodax-hub-assets.ts');
  reviewed: typeof import('../src/reviewed-programs.ts');
  summary: typeof import('../src/decode/summary.ts');
};
const TEST_MEMBER = { network: 'testchain', hubAsset: TEST_USDC_HUB, decimals: 18 };
/**
 * The shared code, loaded with `rows` as Sodax's networks, `members` as the vault's (by default the real two and
 * Testchain's 18-decimal USDC), and Testchain's hub assets.
 */
async function loadWith(rows: readonly object[], members?: readonly object[]): Promise<Modules> {
  vi.resetModules();
  vi.doMock('../src/sodax-networks.ts', async (orig) => {
    const m = await orig<typeof import('../src/sodax-networks.ts')>();
    return { ...m, SODAX_NETWORKS: Object.freeze([...rows]), SODAX_USDC_VAULT_MEMBERS: Object.freeze([...(members ?? [...m.SODAX_USDC_VAULT_MEMBERS, TEST_MEMBER])]) };
  });
  vi.doMock('../src/sodax-hub-assets.ts', async (orig) => {
    const m = await orig<typeof import('../src/sodax-hub-assets.ts')>();
    const table = [...m.SODAX_HUB_ASSETS, ...TEST_HUB_ASSETS];
    return { ...m, SODAX_HUB_ASSETS: table, REVIEWED_SODAX_LISTING: m.sodaxListingOf(table) };
  });
  try {
    return { deposit: await import('../src/sodax-deposit.ts'), assets: await import('../src/sodax-hub-assets.ts'), reviewed: await import('../src/reviewed-programs.ts'), summary: await import('../src/decode/summary.ts') };
  } finally {
    vi.doUnmock('../src/sodax-networks.ts');
    vi.doUnmock('../src/sodax-hub-assets.ts');
  }
}

const SPOKE = HUB_TRANSFER_ABI;
const CALLS = parseAbiParameters('(address,uint256,bytes)[]');
const INTENTS_ABI = parseAbi([
  'function createIntent((uint256 intentId, address creator, address inputToken, address outputToken, uint256 inputAmount, uint256 minOutputAmount, uint256 deadline, bool allowPartialFill, uint256 srcChain, uint256 dstChain, bytes srcAddress, bytes dstAddress, address solver, bytes data) intent)',
]);
type HubCall = readonly [Hex, bigint, Hex];
const userBytes = (a: string) => Uint8Array.from(Buffer.from(a.slice(2), 'hex'));
const stellarRecipient = (account: string): Hex => `0x000000120000000000000000${Buffer.from(StrKey.decodeEd25519PublicKey(account)).toString('hex')}`;
const DEADLINE = BigInt(NOW / 1000 + 600);

function evmDeposit(token: Hex, hubWallet: string, amount: bigint, calls: readonly HubCall[], value = 0n): EvmTx {
  const data = calls.length === 0 ? '0x' : encodeAbiParameters(CALLS, [calls.map((c) => [c[0], c[1], c[2]] as [Hex, bigint, Hex])]);
  return { to: AM, value: value.toString(), data: encodeFunctionData({ abi: SPOKE, functionName: 'transfer', args: [token, hubWallet as Hex, amount, data] }) };
}
function bridgeCalls(m: Modules, srcHub: Hex, dstHub: Hex, amount: bigint, withdrawn: bigint, delivered: bigint, recipient: Hex): HubCall[] {
  const { vault, hubAssetManager } = m.deposit.SODAX.bridge;
  return [
    [srcHub, 0n, encodeFunctionData({ abi: HUB_APPROVE_ABI, functionName: 'approve', args: [vault as Hex, amount] })],
    [vault as Hex, 0n, encodeFunctionData({ abi: HUB_VAULT_ABI, functionName: 'deposit', args: [srcHub, amount] })],
    [vault as Hex, 0n, encodeFunctionData({ abi: HUB_VAULT_ABI, functionName: 'withdraw', args: [dstHub, withdrawn] })],
    [hubAssetManager as Hex, 0n, encodeFunctionData({ abi: SPOKE, functionName: 'transfer', args: [dstHub, recipient, delivered, '0x'] })],
  ];
}
function swapCalls(m: Modules, inputHub: Hex, amount: bigint, o: { creator: string; srcChain: bigint; srcAddress: Hex; dstChain: bigint; dstAddress: Hex; outputHub: Hex; minOutput?: bigint }): HubCall[] {
  const intents = m.deposit.SODAX.intents as Hex;
  const intent = { intentId: 7n, creator: o.creator as Hex, inputToken: inputHub, outputToken: o.outputHub, inputAmount: amount, minOutputAmount: o.minOutput ?? 5n, deadline: DEADLINE, allowPartialFill: false, srcChain: o.srcChain, dstChain: o.dstChain, srcAddress: o.srcAddress, dstAddress: o.dstAddress, solver: '0x0000000000000000000000000000000000000000' as Hex, data: '0x' as Hex };
  return [
    [inputHub, 0n, encodeFunctionData({ abi: HUB_APPROVE_ABI, functionName: 'approve', args: [intents, amount] })],
    [intents, 0n, encodeFunctionData({ abi: INTENTS_ABI, functionName: 'createIntent', args: [intent] })],
  ];
}

const BASE_USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913' as Hex;
const BASE_USDC_HUB = '0x72E852545B024ddCbc5b70C1bCBDAA025164259C' as Hex;
const STELLAR_USDC_HUB = '0x348007B53F25A9A857aB8eA81ec9E3CCBCf440f2' as Hex;
const EURC_HUB = '0x228615A4e0cB4cB1A8931605301661dB2782adb8' as Hex;
const STELLAR_BRIDGE = bridgeFixture('Stellar USDC → Base USDC');

describe('with a third network (Testchain, EVM 990001, relay 91), loaded in place of the real table', () => {
  let m: Modules;
  beforeAll(async () => {
    m = await loadWith([...SODAX_NETWORKS, TESTCHAIN]);
  });
  afterAll(() => vi.resetModules());
  const testHub = () => sodaxHubWallet(TEST_RELAY, userBytes(EVM_USER));
  /** The listing with Testchain, and the reviewed one without it (what a caller that doesn't list Testchain reads). */
  const withTest = () => m.assets.REVIEWED_SODAX_LISTING;
  const withoutTest = () => ({ ...m.assets.REVIEWED_SODAX_LISTING, evm: { 8453: m.assets.REVIEWED_SODAX_LISTING.evm[8453]! } });
  const read = (s: ApprovalSubject, listing = withTest(), receivers: { wallets: typeof WALLETS } | 'shown' = { wallets: WALLETS }) => m.deposit.readSodaxDeposit(decodeApprovalRequest(s), s.address, { listing, receivers, nowMs: NOW, fees: 'read' });
  const testSubject = (tx: EvmTx) => evmSubject(tx, TEST_CHAIN);

  it('builds the listing for every network the table has tokens on', () => {
    expect(Object.keys(withTest().evm)).toEqual(['8453', '42161', String(TEST_CHAIN)]);
    expect(withTest().evm[TEST_CHAIN]!.tokens[TEST_TOKEN]).toMatchObject({ symbol: 'USDC', decimals: 18, network: 'testchain' });
    expect(m.assets.SODAX_HUB_ASSET_NETWORKS).toMatchObject({ testchain: { kind: 'evm', chainId: TEST_CHAIN } });
  });

  describe('the hub wallet derives from the deposit’s own network’s relay id', () => {
    it('Testchain’s is relay 91’s, not Base’s', () => {
      expect(m.deposit.sodaxHubWalletOf('testchain' as never, EVM_USER)).toBe(testHub());
      expect(testHub()).not.toBe(BASE_HUB_WALLET);
      expect(read(testSubject(evmDeposit(TEST_TOKEN, testHub(), 10n ** 18n, [])))).toMatchObject({ kind: 'deposit', hubWallet: testHub(), asset: { symbol: 'USDC', network: 'testchain' } });
    });

    it('a Testchain deposit to the user’s Base hub wallet is someone else’s: wrong_destination', () => {
      expect(read(testSubject(evmDeposit(TEST_TOKEN, BASE_HUB_WALLET, 10n ** 18n, [])))).toEqual({ kind: 'unread', reason: 'wrong_destination', why: 'a Sodax deposit to a hub wallet that isn’t yours' });
    });

    it('every SDK Base deposit still reads with the real relay ids (the control for the swap below)', () => {
      for (const c of [...SDK_FIXTURES.swaps, ...SDK_FIXTURES.bridges].filter((x) => x.chain === 'base')) expect(['swap', 'bridge'], c.name).toContain(read(subjectOf(c)).kind);
    });

    it('one address on two networks: matched on chain id and address together', () => {
      const tx = evmDeposit(TEST_TOKEN, testHub(), 10n ** 18n, []);
      expect(read(evmSubject(tx, 8453)).kind).toBe('unread'); // Base: Testchain's token isn't Base's
      expect(read(evmSubject(tx, 10)).kind).toBe('not_sodax');
      expect(read(evmSubject(tx, TEST_CHAIN), withoutTest())).toEqual({ kind: 'unread', reason: 'unknown_call', why: 'a Sodax deposit on a chain Journear doesn’t list' });
    });
  });

  describe('a swap’s output is the destination network’s own asset', () => {
    const baseToTest = (outputHub: Hex, dstChain = BigInt(TEST_RELAY)) =>
      evmSubject(evmDeposit(BASE_USDC, BASE_HUB_WALLET, 1_000_000n, swapCalls(m, BASE_USDC_HUB, 1_000_000n, { creator: BASE_HUB_WALLET, srcChain: 30n, srcAddress: EVM_USER.toLowerCase() as Hex, dstChain, dstAddress: EVM_USER.toLowerCase() as Hex, outputHub, minOutput: 990_000_000_000_000_000n })));

    it('Base to Testchain into Testchain’s USDC: read in Testchain’s decimals (18)', () => {
      expect(read(baseToTest(TEST_USDC_HUB))).toMatchObject({ kind: 'swap', swap: { toChain: 'Testchain', outputSymbol: 'USDC', minimumOutput: '0.99', recipient: EVM_USER } });
    });

    it('two tokens named USDC on Testchain: each read in its own decimals, found by its hub asset', () => {
      expect(read(baseToTest(TEST_USDC6_HUB))).toMatchObject({ kind: 'swap', swap: { toChain: 'Testchain', outputSymbol: 'USDC', outputHubAsset: TEST_USDC6_HUB, minimumOutput: '990000000000' } });
      expect(read(baseToTest(TEST_USDC_HUB))).toMatchObject({ kind: 'swap', swap: { outputSymbol: 'USDC', outputHubAsset: TEST_USDC_HUB, minimumOutput: '0.99' } });
    });

    it('Base to Testchain into Base’s USDC or EURC (another network’s token): not read', () => {
      for (const h of [BASE_USDC_HUB, EURC_HUB, STELLAR_USDC_HUB]) expect(read(baseToTest(h))).toEqual({ kind: 'unread', reason: 'unknown_call', why: 'a swap into an asset the demo doesn’t list' });
    });

    it('Base to Base into Testchain’s USDC: not read as Base’s', () => {
      expect(read(baseToTest(TEST_USDC_HUB, 30n))).toEqual({ kind: 'unread', reason: 'unknown_call', why: 'a swap into an asset the demo doesn’t list' });
    });

    it('to Testchain for a caller that doesn’t list it: today’s reason and words (W7 matches on them)', () => {
      expect(read(baseToTest(TEST_USDC_HUB), withoutTest())).toEqual({ kind: 'unread', reason: 'wrong_destination', why: 'a swap to a chain the demo doesn’t list' });
      expect(read(baseToTest(TEST_USDC_HUB, 999n))).toEqual({ kind: 'unread', reason: 'wrong_destination', why: 'a swap to a chain the demo doesn’t list' });
    });

    it('a swap from Testchain names relay 91 as its source and Testchain’s hub wallet as its creator', () => {
      const from = (creator: string, srcChain: bigint) => testSubject(evmDeposit(TEST_TOKEN, testHub(), 10n ** 18n, swapCalls(m, TEST_USDC_HUB, 10n ** 18n, { creator, srcChain, srcAddress: EVM_USER.toLowerCase() as Hex, dstChain: 27n, dstAddress: stellarRecipient(USER), outputHub: STELLAR_USDC_HUB })));
      expect(read(from(testHub(), 91n))).toMatchObject({ kind: 'swap', swap: { toChain: 'Stellar', recipient: USER } });
      expect(read(from(testHub(), 30n))).toEqual({ kind: 'unread', reason: 'wrong_destination', why: 'a swap that names another source chain' });
      expect(read(from(BASE_HUB_WALLET, 91n))).toEqual({ kind: 'unread', reason: 'wrong_destination', why: 'a swap created for another hub wallet' });
    });
  });

  describe('the USDC bridge among three vault members', () => {
    const baseBridge = (dstHub: Hex, delivered: bigint, recipient: Hex = EVM_USER.toLowerCase() as Hex, withdrawn = 10n ** 18n) => evmSubject(evmDeposit(BASE_USDC, BASE_HUB_WALLET, 1_000_000n, bridgeCalls(m, BASE_USDC_HUB, dstHub, 1_000_000n, withdrawn, delivered, recipient)));
    const testBridge = (amount: bigint, dstHub: Hex, delivered: bigint, recipient: Hex) => testSubject(evmDeposit(TEST_TOKEN, testHub(), amount, bridgeCalls(m, TEST_USDC_HUB, dstHub, amount, amount, delivered, recipient)));
    const stellarBridge = (dstHub: Hex, delivered: bigint, recipient: Hex) => stellarSubject([depositOp(stellarCallsWith(STELLAR_BRIDGE, () => bridgeCalls(m, STELLAR_USDC_HUB, dstHub, 10_000_000n, 10n ** 18n, delivered, recipient) as never))]);

    it('each direction reads, exactly the deposit arriving', () => {
      expect(read(baseBridge(TEST_USDC_HUB, 10n ** 18n))).toMatchObject({ kind: 'bridge', bridge: { amount: '1', fromChain: 'Base', toChain: 'Testchain', recipient: EVM_USER } });
      expect(read(baseBridge(STELLAR_USDC_HUB, 10_000_000n, stellarRecipient(USER)))).toMatchObject({ kind: 'bridge', bridge: { fromChain: 'Base', toChain: 'Stellar', recipient: USER } });
      expect(read(testBridge(10n ** 18n, BASE_USDC_HUB, 1_000_000n, EVM_USER.toLowerCase() as Hex))).toMatchObject({ kind: 'bridge', bridge: { amount: '1', fromChain: 'Testchain', toChain: 'Base' } });
      expect(read(testBridge(10n ** 18n, STELLAR_USDC_HUB, 10_000_000n, stellarRecipient(USER)))).toMatchObject({ kind: 'bridge', bridge: { fromChain: 'Testchain', toChain: 'Stellar', recipient: USER } });
      expect(read(stellarBridge(TEST_USDC_HUB, 10n ** 18n, EVM_USER.toLowerCase() as Hex))).toMatchObject({ kind: 'bridge', bridge: { amount: '1', fromChain: 'Stellar', toChain: 'Testchain', recipient: EVM_USER } });
    });

    it('a wrong member (EURC, a coin, an unknown asset) or the source’s own network: not read, today’s words', () => {
      const words = { kind: 'unread', reason: 'unknown_call', why: 'a bridge withdrawal that differs from the deposit' };
      for (const h of [EURC_HUB, TEST_NATIVE_HUB, OTHER_EVM as Hex, BASE_USDC_HUB]) expect(read(baseBridge(h, 1_000_000n)), h).toEqual(words);
      expect(read(testBridge(10n ** 18n, TEST_USDC_HUB, 10n ** 18n, EVM_USER.toLowerCase() as Hex))).toEqual(words);
    });

    it('to a member on a network the caller doesn’t list: not read', () => {
      expect(read(baseBridge(TEST_USDC_HUB, 10n ** 18n), withoutTest())).toEqual({ kind: 'unread', reason: 'unknown_call', why: 'a bridge withdrawal that differs from the deposit' });
    });

    it('a member of another network deposited as this one’s: not read', () => {
      // Testchain's deposit spending Base's USDC hub asset (a listing that named it so would be wrong).
      const wrong = { ...withTest(), evm: { ...withTest().evm, [TEST_CHAIN]: { ...withTest().evm[TEST_CHAIN]!, tokens: { [TEST_TOKEN]: { ...withTest().evm[TEST_CHAIN]!.tokens[TEST_TOKEN]!, sodaxHubAsset: BASE_USDC_HUB } } } } };
      const s = testSubject(evmDeposit(TEST_TOKEN, testHub(), 1_000_000n, bridgeCalls(m, BASE_USDC_HUB, STELLAR_USDC_HUB, 1_000_000n, 10n ** 18n, 10_000_000n, stellarRecipient(USER))));
      expect(read(s, wrong as never)).toEqual({ kind: 'unread', reason: 'unknown_call', why: 'a bridge of an asset other than USDC' });
    });

    it('dust: from 18 decimals to 6 or 7, only whole units of the destination read', () => {
      const dust = 10n ** 18n + 1n;
      const words = { kind: 'unread', reason: 'unknown_call', why: 'a bridge delivering a different amount' };
      expect(read(testBridge(dust, BASE_USDC_HUB, 1_000_000n, EVM_USER.toLowerCase() as Hex))).toEqual(words);
      expect(read(testBridge(dust, STELLAR_USDC_HUB, 10_000_000n, stellarRecipient(USER)))).toEqual(words);
      // 10^11 is a whole 7-decimal unit but not a 6-decimal one.
      const seventh = 10n ** 18n + 10n ** 11n;
      expect(read(testBridge(seventh, STELLAR_USDC_HUB, 10_000_001n, stellarRecipient(USER)))).toMatchObject({ kind: 'bridge', bridge: { amount: '1.0000001', toChain: 'Stellar' } });
      expect(read(testBridge(seventh, BASE_USDC_HUB, 1_000_000n, EVM_USER.toLowerCase() as Hex))).toEqual(words);
    });

    it('to someone else on the destination: wrong_destination', () => {
      expect(read(baseBridge(TEST_USDC_HUB, 10n ** 18n, OTHER_EVM.toLowerCase() as Hex))).toEqual({ kind: 'unread', reason: 'wrong_destination', why: 'a recipient that isn’t yours' });
    });
  });

  describe('the reviewed card over three networks (one entry per source network and reading)', () => {
    const entryOn = (network: 'testchain', reading: 'swap' | 'bridge') => ({ id: `sodax-${network}-${reading}`, partner: 'Sodax', network, chain: { kind: 'evm', chainId: TEST_CHAIN }, program: AM, function: 'transfer(address,bytes,uint256,bytes)', reading, sources: ['https://example.test/'], code: ['sodax-asset-manager-testchain'], waitsOn: [], review: null }) as never;
    const DATE = '2026-12-15';
    const HASH = 'ab'.repeat(32);
    const signed = (e: import('../src/reviewed-programs.ts').ReviewedProgramCall) => ({ ...e, waitsOn: [], review: { reviewer: 'Ting Tze Chuen', second: 'Mark Jones', date: DATE, note: m.reviewed.reviewNotePath(e, DATE), noteSha256: HASH, decision: 'D1', entry: e.id, program: e.program, code: e.code } }) as typeof e;
    const all = () => [...m.reviewed.REVIEWED_PROGRAMS, entryOn('testchain', 'swap'), entryOn('testchain', 'bridge')] as import('../src/reviewed-programs.ts').ReviewedProgramCall[];
    const notes = () => Object.fromEntries(all().map((e) => [m.reviewed.reviewNotePath(e, DATE), HASH]));
    const listWith = (ids: readonly string[]) => all().map((e) => (ids.includes(e.id) ? signed(e) : e));
    const card = (s: ApprovalSubject, ids: readonly string[]) => m.reviewed.sodaxReviewedReading(decodeApprovalRequest(s), s.address, { own: WALLETS, nowMs: NOW, list: listWith(ids), notes: notes() });
    const baseToTest = () => evmSubject(evmDeposit(BASE_USDC, BASE_HUB_WALLET, 1_000_000n, bridgeCalls(m, BASE_USDC_HUB, TEST_USDC_HUB, 1_000_000n, 10n ** 18n, 10n ** 18n, EVM_USER.toLowerCase() as Hex)));
    const stellarToTest = () => stellarSubject([depositOp(stellarCallsWith(STELLAR_BRIDGE, () => bridgeCalls(m, STELLAR_USDC_HUB, TEST_USDC_HUB, 10_000_000n, 10n ** 18n, 10n ** 18n, EVM_USER.toLowerCase() as Hex) as never))]);

    it('Base to Testchain: a card only when Testchain’s bridge entry is live too, titled and delivered on Testchain', () => {
      expect(card(baseToTest(), ['sodax-base-bridge'])).toBeNull();
      expect(card(baseToTest(), ['sodax-testchain-bridge'])).toBeNull();
      expect(card(baseToTest(), ['sodax-base-bridge', 'sodax-testchain-swap'])).toBeNull();
      expect(card(baseToTest(), ['sodax-base-bridge', 'sodax-testchain-bridge'])).toMatchObject({ kind: 'card', title: 'Move USDC to Testchain', entry: { id: 'sodax-base-bridge' }, get: { network: 'testchain', symbol: 'USDC', decimals: 18, amount: 10n ** 18n, atLeast: false }, receiver: EVM_USER });
    });

    it('Base to Stellar is unchanged by Testchain’s entries', () => {
      const s = subjectOf(bridgeFixture('Base USDC → Stellar USDC'));
      expect(card(s, ['sodax-base-bridge', 'sodax-testchain-bridge'])).toBeNull();
      expect(card(s, ['sodax-base-bridge', 'sodax-stellar-bridge'])).toMatchObject({ kind: 'card', title: 'Move USDC to Stellar', get: { network: 'stellar' } });
    });

    it('two tokens named USDC on Testchain: a swap’s card names the one its hub asset is, the bridge’s the vault’s', () => {
      const swapInto = (outputHub: Hex) => evmSubject(evmDeposit(BASE_USDC, BASE_HUB_WALLET, 1_000_000n, swapCalls(m, BASE_USDC_HUB, 1_000_000n, { creator: BASE_HUB_WALLET, srcChain: 30n, srcAddress: EVM_USER.toLowerCase() as Hex, dstChain: BigInt(TEST_RELAY), dstAddress: EVM_USER.toLowerCase() as Hex, outputHub, minOutput: 990_000n })));
      const both = ['sodax-base-swap', 'sodax-testchain-swap'];
      expect(card(swapInto(TEST_USDC6_HUB), both)).toMatchObject({ kind: 'card', get: { network: 'testchain', token: TEST_TOKEN6, symbol: 'USDC', decimals: 6, amount: 990_000n, atLeast: true } });
      expect(card(swapInto(TEST_USDC_HUB), both)).toMatchObject({ kind: 'card', get: { network: 'testchain', token: TEST_TOKEN, symbol: 'USDC', decimals: 18, amount: 990_000n, atLeast: true } });
      // The bridge pays out the vault's member (18 decimals), never the first row named USDC.
      expect(card(baseToTest(), ['sodax-base-bridge', 'sodax-testchain-bridge'])).toMatchObject({ kind: 'card', get: { token: TEST_TOKEN, decimals: 18 } });
      expect(m.assets.SODAX_HUB_ASSETS.filter((h) => h.network === ('testchain' as never) && h.symbol === 'USDC').map((h) => h.decimals)).toEqual([6, 18]);
    });

    it('a swap to Testchain: its output from Testchain’s own table, the swap entries of both ends live', () => {
      const s = evmSubject(evmDeposit(BASE_USDC, BASE_HUB_WALLET, 1_000_000n, swapCalls(m, BASE_USDC_HUB, 1_000_000n, { creator: BASE_HUB_WALLET, srcChain: 30n, srcAddress: EVM_USER.toLowerCase() as Hex, dstChain: BigInt(TEST_RELAY), dstAddress: EVM_USER.toLowerCase() as Hex, outputHub: TEST_NATIVE_HUB })));
      expect(card(s, ['sodax-base-swap'])).toBeNull();
      expect(card(s, ['sodax-base-swap', 'sodax-testchain-swap'])).toMatchObject({ kind: 'card', title: 'Swap on Sodax', get: { network: 'testchain', symbol: 'TST', token: 'native', decimals: 18, atLeast: true } });
    });

    it('the window’s summary says "On Testchain" and the title from the destination', () => {
      const s = stellarToTest();
      const sum = m.summary.summarizeApproval(decodeApprovalRequest(s), { address: s.address, nowMs: NOW, reviewedPrograms: { own: WALLETS, list: listWith(['sodax-stellar-bridge', 'sodax-testchain-bridge']), notes: notes() } });
      expect(sum.reviewed).toBe(true);
      expect(sum.headline.at(-1)).toBe(' wants to move USDC to Testchain');
      expect(sum.movements?.[1]).toMatchObject({ direction: 'in', chain: 'evm', network: 'Testchain', amount: '1', unit: 'USDC', counterparty: EVM_USER });
    });

    it('a same-network payout matches no entry (today’s reading)', () => {
      const s = testSubject(evmDeposit(TEST_TOKEN, testHub(), 10n ** 18n, swapCalls(m, TEST_USDC_HUB, 10n ** 18n, { creator: testHub(), srcChain: 91n, srcAddress: EVM_USER.toLowerCase() as Hex, dstChain: 91n, dstAddress: EVM_USER.toLowerCase() as Hex, outputHub: TEST_NATIVE_HUB })));
      expect(read(s)).toMatchObject({ kind: 'swap', swap: { toChain: 'Testchain' } });
      expect(card(s, ['sodax-testchain-swap'])).toBeNull();
    });

    it('the rule is one function: destinationCovered', () => {
      const base = m.reviewed.REVIEWED_PROGRAMS[1]!;
      const stellar = m.reviewed.REVIEWED_PROGRAMS[3]!;
      expect([base.id, stellar.id]).toEqual(['sodax-base-bridge', 'sodax-stellar-bridge']);
      const testNet = m.deposit.sodaxNetworkById('testchain')!;
      const stellarNet = m.deposit.sodaxNetworkById('stellar')!;
      expect(m.reviewed.destinationCovered(base, stellarNet, [stellar])).toBe(true);
      expect(m.reviewed.destinationCovered(base, stellarNet, [m.reviewed.REVIEWED_PROGRAMS[2]!])).toBe(false); // Stellar's swap entry, not its bridge
      expect(m.reviewed.destinationCovered(base, testNet, [stellar])).toBe(false);
      expect(m.reviewed.destinationCovered(base, m.deposit.sodaxNetworkById('base')!, [base])).toBe(false);
    });
  });
});

describe('with Base’s and Testchain’s relay ids swapped in the table (mutation)', () => {
  it('every one of the SDK’s own Base deposits reads as wrong_destination: the hub wallet is the relay id’s', async () => {
    const swapped = [{ ...SODAX_NETWORKS[0]!, relayChainId: TEST_RELAY }, SODAX_NETWORKS[1]!, SODAX_NETWORKS[2]!, { ...TESTCHAIN, relayChainId: 30 }];
    const m = await loadWith(swapped);
    const base = [...SDK_FIXTURES.swaps, ...SDK_FIXTURES.bridges].filter((c) => c.chain === 'base');
    expect(base.length).toBeGreaterThan(0);
    for (const c of base) {
      const s = subjectOf(c);
      expect(m.deposit.readSodaxDeposit(decodeApprovalRequest(s), s.address, { listing: m.assets.REVIEWED_SODAX_LISTING, receivers: { wallets: WALLETS }, nowMs: NOW, fees: 'read' }), c.name).toEqual({ kind: 'unread', reason: 'wrong_destination', why: 'a Sodax deposit to a hub wallet that isn’t yours' });
    }
    vi.resetModules();
  });

  it('a table with a relay id, a name or an id twice does not load', async () => {
    for (const bad of [
      [...SODAX_NETWORKS, { ...TESTCHAIN, relayChainId: 30 }],
      [...SODAX_NETWORKS, { ...TESTCHAIN, name: 'Base' }],
      [...SODAX_NETWORKS, { ...TESTCHAIN, chainId: 8453 }],
      [...SODAX_NETWORKS, { ...TESTCHAIN, id: 'base' }],
    ]) {
      await expect(loadWith(bad)).rejects.toThrow(/listed twice/u);
    }
    vi.resetModules();
  });

  it('a malformed id, chain id or relay id does not load', async () => {
    for (const bad of [{ id: 'test-chain' }, { id: 'Testchain' }, { id: '' }, { id: '9chain' }, { chainId: 0 }, { chainId: 1.5 }, { relayChainId: 0 }, { relayChainId: -91 }, { relayChainId: 2 ** 53 }]) {
      await expect(loadWith([...SODAX_NETWORKS, { ...TESTCHAIN, ...bad }]), JSON.stringify(bad)).rejects.toThrow('Sodax networks: a malformed id, chain id or relay id');
    }
    vi.resetModules();
  });

  it('no Stellar network, or two, does not load', async () => {
    const stellar = SODAX_NETWORKS[1]!;
    await expect(loadWith([SODAX_NETWORKS[0]!, TESTCHAIN])).rejects.toThrow('Sodax networks: the reader reads exactly one Stellar network');
    await expect(loadWith([...SODAX_NETWORKS, TESTCHAIN, { ...stellar, id: 'stellartwo', name: 'Stellar Two', relayChainId: 92 }])).rejects.toThrow('Sodax networks: the reader reads exactly one Stellar network');
    vi.resetModules();
  });

  it('a vault member on no network, the same hub asset twice, or two members on one network, does not load', async () => {
    const words = 'Sodax networks: a vault member on no network, or listed twice';
    await expect(loadWith(SODAX_NETWORKS, [...SODAX_USDC_VAULT_MEMBERS, TEST_MEMBER])).rejects.toThrow(words); // Testchain isn't a network here
    await expect(loadWith([...SODAX_NETWORKS, TESTCHAIN], [...SODAX_USDC_VAULT_MEMBERS, { ...TEST_MEMBER, hubAsset: SODAX_USDC_VAULT_MEMBERS[0]!.hubAsset.toLowerCase() }])).rejects.toThrow(words);
    await expect(loadWith([...SODAX_NETWORKS, TESTCHAIN], [...SODAX_USDC_VAULT_MEMBERS, TEST_MEMBER, { ...TEST_MEMBER, hubAsset: TEST_USDC6_HUB, decimals: 6 }])).rejects.toThrow(words);
    // The control: the same table with one member per network loads.
    await expect(loadWith([...SODAX_NETWORKS, TESTCHAIN])).resolves.toBeDefined();
    vi.resetModules();
  });
});

describe('the hub-asset table’s own checks (sodaxListingOf)', () => {
  it('a token on a network Sodax doesn’t have, a network with no coin, or a row twice, throws', async () => {
    const { SODAX_HUB_ASSETS, sodaxListingOf } = await import('../src/sodax-hub-assets.ts');
    expect(() => sodaxListingOf([...SODAX_HUB_ASSETS, ...TEST_HUB_ASSETS])).toThrow('no Sodax network testchain');
    expect(() => sodaxListingOf(SODAX_HUB_ASSETS.filter((h) => !(h.network === 'base' && h.spoke === 'native')))).toThrow('no native hub asset on base');
    expect(() => sodaxListingOf(SODAX_HUB_ASSETS.filter((h) => !(h.network === 'stellar' && h.spoke === 'native')))).toThrow('no native hub asset on stellar');
    // Without any Base row, Base is simply not listed; Stellar always is.
    expect(Object.keys(sodaxListingOf(SODAX_HUB_ASSETS.filter((h) => h.network !== 'base')).evm)).toEqual(['42161']);
    expect(Object.keys(sodaxListingOf(SODAX_HUB_ASSETS.filter((h) => h.network === 'stellar')).evm)).toEqual([]);
    const usdc = SODAX_HUB_ASSETS[1]!;
    expect(() => sodaxListingOf([...SODAX_HUB_ASSETS, { ...usdc, spoke: TEST_TOKEN6, hubAsset: usdc.hubAsset.toLowerCase() }])).toThrow('a hub asset or a token listed twice');
    expect(() => sodaxListingOf([...SODAX_HUB_ASSETS, { ...usdc, hubAsset: TEST_USDC6_HUB, spoke: usdc.spoke.toLowerCase() }])).toThrow('a hub asset or a token listed twice');
    // Two tokens may share a symbol on one network: each is its own row.
    const listing = sodaxListingOf([...SODAX_HUB_ASSETS, { ...usdc, hubAsset: TEST_USDC6_HUB, spoke: TEST_TOKEN6, decimals: 18 }]);
    expect(Object.values(listing.evm[8453]!.tokens).filter((t) => t.symbol === 'USDC').map((t) => t.decimals)).toEqual([6, 18]);
  });

  it('with no Stellar network, the table does not load', async () => {
    vi.resetModules();
    vi.doMock('../src/sodax-networks.ts', async (orig) => ({ ...(await orig<typeof import('../src/sodax-networks.ts')>()), SODAX_NETWORKS: Object.freeze([SODAX_NETWORKS[0]!]) }));
    try {
      await expect(import('../src/sodax-hub-assets.ts')).rejects.toThrow('no Stellar network');
    } finally {
      vi.doUnmock('../src/sodax-networks.ts');
      vi.resetModules();
    }
  });
});

describe('the summary of a card whose payout is on a network Sodax doesn’t have (never given by the reading)', () => {
  it('is today’s view, not a card', async () => {
    vi.resetModules();
    vi.doMock('../src/reviewed-programs.ts', async (orig) => {
      const m = await orig<typeof import('../src/reviewed-programs.ts')>();
      return { ...m, sodaxReviewedReading: (...a: Parameters<typeof m.sodaxReviewedReading>) => {
        const r = m.sodaxReviewedReading(...a);
        return r?.kind === 'card' ? { ...r, get: { ...r.get, network: 'nowhere' } } : r;
      } };
    });
    try {
      const { summarizeApproval } = await import('../src/decode/summary.ts');
      const reviewed = await import('../src/reviewed-programs.ts');
      const s = subjectOf(bridgeFixture('Base USDC → Stellar USDC'));
      const decoded = decodeApprovalRequest(s);
      const DATE = '2026-12-15';
      const HASH = 'ab'.repeat(32);
      const list = reviewed.REVIEWED_PROGRAMS.map((e) => (e.reading === 'bridge' ? { ...e, waitsOn: [], review: { reviewer: 'Ting Tze Chuen', second: 'Mark Jones', date: DATE, note: reviewed.reviewNotePath(e, DATE), noteSha256: HASH, decision: 'D1', entry: e.id, program: e.program, code: e.code } } : e)) as typeof reviewed.REVIEWED_PROGRAMS;
      const notes = Object.fromEntries(list.map((e) => [reviewed.reviewNotePath(e, DATE), HASH]));
      // The control: the reading is a card (with its network replaced).
      expect(reviewed.sodaxReviewedReading(decoded, s.address, { own: WALLETS, nowMs: NOW, list, notes })).toMatchObject({ kind: 'card', get: { network: 'nowhere' } });
      const sum = summarizeApproval(decoded, { address: s.address, nowMs: NOW, reviewedPrograms: { own: WALLETS, list, notes } });
      expect(sum).toStrictEqual(summarizeApproval(decoded, { address: s.address, nowMs: NOW }));
      expect(sum.reviewed).toBeUndefined();
    } finally {
      vi.doUnmock('../src/reviewed-programs.ts');
      vi.resetModules();
    }
    vi.resetModules();
  });
});
