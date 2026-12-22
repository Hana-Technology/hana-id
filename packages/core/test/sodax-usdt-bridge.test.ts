// The Sonic swaps plan's USDT bridge piece: the USDT bridge through Sodax's sodaUSDT vault, read by the shared bridge check
// (sodax-deposit.ts checkBridgeVaultCalls with the vault table's USDT row) and by the reader of a bridge that starts on
// Sonic (sodax-sonic-bridge.ts), built but off: only a listing whose `hub` member lists Sonic's USDT reads it, and no
// listing does. One test per behaviour:
// - the vault table (sodax-networks.ts SODAX_BRIDGE_VAULTS) and its load-time check, with tables that break each rule;
// - the vault's recorded reads (fixtures/sodax-usdt-vault-reads.json): the members supported with no fee, the same code,
//   owner and rate-limit contract as the USDC vault, no shared member;
// - the SDK's own USDT bridges (fixtures/sodax-usdt-bridges.json): Base or Arbitrum to Sonic, Base to Arbitrum and back,
//   Sonic to Base or Arbitrum, each read as a USDT bridge of the exact amount to the user's own address;
// - every crossing between the two vaults refused (the SDK builds them in raw mode; each fails here), and Stellar;
// - one refusal per field: each recipient that isn't the user's, each amount one unit off, another function, value,
//   trailing bytes, a fifth call; every single-byte change of the calls refused or changing only what 'shown' reads;
// - without the member (no `hub`, or a `hub` without Sonic's USDT) every USDT bridge reads exactly as before.
// The partner cards' listing and the demo read every request as before (sodax-s6d5a-differential.test.ts).
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { type Hex, decodeAbiParameters, decodeFunctionData, encodeFunctionData, keccak256, parseAbi, serializeTransaction } from 'viem';
import { describe, expect, it } from 'vitest';
import type { ApprovalSubject } from '../src/approval.ts';
import type { DecodedEvmTx } from '../src/decode/evm.ts';
import { type DecodedApproval, decodeApprovalRequest } from '../src/decode/request.ts';
import { MAINNET_DEMO, assessMainnetDemo, mainnetDemoSonicListing, mainnetDemoWithSonic } from '../src/mainnet-demo.ts';
import { KNOWN_TOKENS } from '../src/known-tokens.ts';
import { SIGNED_OFF_ROWS, withRowsAwaiting } from './reviewed-rows.ts';
import { SODAX_USDT_BRIDGE_READING } from '../src/reviewed-programs.ts';
import { SODAX, type SodaxAssetListing, type SodaxHubListing, type SodaxReceivers, checkSodaxBridgeVaults, readSodaxDeposit, sodaxHubWalletOf } from '../src/sodax-deposit.ts';
import { REVIEWED_SODAX_LISTING } from '../src/sodax-hub-assets.ts';
import { SODAX_BRIDGE_VAULTS, SODAX_USDC_VAULT_HUB_MEMBER, SODAX_USDC_VAULT_MEMBERS, SODAX_USDT_VAULT_HUB_MEMBER, SODAX_USDT_VAULT_MEMBERS, type SodaxBridgeVault } from '../src/sodax-networks.ts';
import { SODAX_SONIC, SODAX_SONIC_TOKENS, sodaxSonicRouterWallet } from '../src/sodax-sonic.ts';
import { SODAX_SONIC_BRIDGE_TOKENS, SODAX_SONIC_USDC, readSodaxSonicBridge } from '../src/sodax-sonic-bridge.ts';
import { readSodaxDeposit as readBefore } from './sodax-before-s6d5a/sodax-deposit.ts';
import { readSodaxSonicBridge as readSonicBefore } from './sodax-before-s6d5a/sodax-sonic-bridge.ts';
import USDT_BRIDGES from './fixtures/sodax-usdt-bridges.json' with { type: 'json' };
import READS from './fixtures/sodax-usdt-vault-reads.json' with { type: 'json' };
import SONIC_BRIDGES from './fixtures/sodax-sonic-bridges.json' with { type: 'json' };
import SONIC_START from './fixtures/sodax-sonic-bridge-sdk-built.json' with { type: 'json' };
import { type Captured, type HubCall, BASE_HUB_WALLET, SDK_FIXTURES, EVM_USER, HUB_APPROVE_ABI, HUB_TRANSFER_ABI, HUB_VAULT_ABI, NOW, OTHER_EVM, WALLETS, baseCallsWith, baseOuterWith, evmSubject, subjectOf } from './sodax-subjects.ts';

interface Built {
  name: string;
  built: true;
  chain: 'base' | 'arbitrum' | 'sonic';
  to: 'base' | 'arbitrum' | 'sonic';
  amount: string;
  tx: { from: string; to: Hex; value: string; data: Hex };
}
interface Crossing {
  name: string;
  built: boolean;
  chain?: 'base' | 'sonic';
  amount?: string;
  tx?: { from: string; to: Hex; value: string; data: Hex };
}
const F = USDT_BRIDGES as unknown as { sdk: string; user: string; hubWallets: Record<string, string>; routerWallet: string; evm: Built[]; sonic: Built[]; crossings: Crossing[] };

const ZERO = '0x0000000000000000000000000000000000000000' as Hex;
const USDC_ROW = SODAX_BRIDGE_VAULTS[0]!;
const USDT_ROW = SODAX_BRIDGE_VAULTS[1]!;
const USDT_VAULT = USDT_ROW.vault as Hex;
const USDC_VAULT = SODAX.bridge.vault as Hex;
const HUB_ASSET_MANAGER = SODAX.bridge.hubAssetManager as Hex;
const SONIC_USDT = SODAX_USDT_VAULT_HUB_MEMBER.hubAsset as Hex;
const SONIC_USDC = SODAX_USDC_VAULT_HUB_MEMBER.hubAsset as Hex;
const BASE_USDT = '0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2';
const ARBITRUM_USDT = '0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9';
const usdtHub = (network: string): Hex => SODAX_USDT_VAULT_MEMBERS.find((m) => m.network === network)!.hubAsset as Hex;
const usdcHub = (network: string): Hex => SODAX_USDC_VAULT_MEMBERS.find((m) => m.network === network)!.hubAsset as Hex;
const ROUTER_WALLET = sodaxSonicRouterWallet(EVM_USER) as Hex;
const NAME = { base: 'Base', arbitrum: 'Arbitrum', sonic: 'Sonic' } as const;

/** Sonic's tokens without its USDT: a `hub` member that reads the USDC vault only, as every listing did before. */
const HUB_WITHOUT_USDT: SodaxHubListing = { ...SODAX_SONIC_TOKENS, tokens: Object.fromEntries(Object.entries(SODAX_SONIC_TOKENS.tokens).filter(([a]) => a.toLowerCase() !== SONIC_USDT.toLowerCase())) };
/** `l` with Base's and Arbitrum's USDT listed (by their hub assets) and `hub` as its `hub` member, if any. */
function withUsdt(l: SodaxAssetListing, hub?: SodaxHubListing): SodaxAssetListing {
  const add = (chainId: 8453 | 42161, token: string, network: string) => ({ ...l.evm[chainId]!, tokens: { ...l.evm[chainId]!.tokens, [token]: { symbol: 'USDT', decimals: 6, sodaxHubAsset: usdtHub(network) } } });
  return { ...l, evm: { ...l.evm, 8453: add(8453, BASE_USDT, 'base'), 42161: add(42161, ARBITRUM_USDT, 'arbitrum') }, ...(hub ? { hub } : {}) };
}
/** A listing that reads the USDT bridge: Base's and Arbitrum's USDT, and the Sonic tokens (Sonic's USDT among them). */
const LISTING = withUsdt(MAINNET_DEMO, SODAX_SONIC_TOKENS);
const OWN: SodaxReceivers = { wallets: WALLETS };
const unread = (reason: string, why: string) => ({ kind: 'unread', reason, why });
const NOT_YOURS = unread('wrong_destination', 'a recipient that isn’t yours');
const OTHER_CONTRACT = unread('unknown_call', 'a bridge call on another contract');
const OTHER_WITHDRAWAL = unread('unknown_call', 'a bridge withdrawal that differs from the deposit');
const OTHER_APPROVAL = unread('unknown_call', 'a bridge approval that differs from the deposit');
const OTHER_DEPOSIT = unread('unknown_call', 'a bridge deposit that differs from the deposit');
const OTHER_AMOUNT = unread('unknown_call', 'a bridge delivering a different amount');
const NOT_USDC = unread('unknown_call', 'a bridge of an asset other than USDC');

// ---- spoke requests (Base, Arbitrum) ----

type ReadOptions = { listing?: SodaxAssetListing; receivers?: SodaxReceivers | null };
const optionsOf = (o: ReadOptions) => ({ listing: o.listing ?? LISTING, nowMs: NOW, ...(o.receivers === null ? {} : { receivers: o.receivers ?? OWN }) });
const readSubject = (s: ApprovalSubject, o: ReadOptions = {}) => readSodaxDeposit(decodeApprovalRequest(s), s.address, optionsOf(o));
const asCaptured = (b: Built | Crossing): Captured => ({ name: b.name, chain: b.chain as 'base' | 'arbitrum', amount: b.amount!, tx: { to: b.tx!.to, value: b.tx!.value, data: b.tx!.data } });
const read = (b: Built, o: ReadOptions = {}) => readSubject(subjectOf(asCaptured(b)), o);
const readCalls = (b: Built, change: (calls: HubCall[]) => HubCall[], o: ReadOptions = {}) => readSubject(evmSubject(baseCallsWith(asCaptured(b), change), b.chain === 'arbitrum' ? 42161 : 8453), o);

const ERC20 = parseAbi(['function transfer(address to, uint256 amount)', 'function transferFrom(address from, address to, uint256 amount)', 'function approve(address spender, uint256 amount)']);
const transfer = (to: string, amount: bigint): Hex => encodeFunctionData({ abi: ERC20, functionName: 'transfer', args: [to as Hex, amount] });
const approve = (spender: string, amount: bigint): Hex => encodeFunctionData({ abi: HUB_APPROVE_ABI, functionName: 'approve', args: [spender as Hex, amount] });
const vaultCall = (fn: 'deposit' | 'withdraw', token: string, amount: bigint): Hex => encodeFunctionData({ abi: HUB_VAULT_ABI, functionName: fn, args: [token as Hex, amount] });
const spokeTransfer = (hubAsset: string, to: Hex, amount: bigint, data: Hex = '0x'): Hex => encodeFunctionData({ abi: HUB_TRANSFER_ABI, functionName: 'transfer', args: [hubAsset as Hex, to, amount, data] });
const W = (amount: bigint) => amount * 10n ** 12n;

/** The four hub calls of a USDT bridge from `from` (a spoke) to `to`, rebuilt from the rule (not from the fixture). */
function expectedCalls(from: 'base' | 'arbitrum', to: 'base' | 'arbitrum' | 'sonic', amount: bigint): HubCall[] {
  const src = usdtHub(from);
  const dst = to === 'sonic' ? SONIC_USDT : usdtHub(to);
  return [
    [src, 0n, approve(USDT_VAULT, amount)],
    [USDT_VAULT, 0n, vaultCall('deposit', src, amount)],
    [USDT_VAULT, 0n, vaultCall('withdraw', dst, W(amount))],
    to === 'sonic' ? [SONIC_USDT, 0n, transfer(EVM_USER, amount)] : [HUB_ASSET_MANAGER, 0n, spokeTransfer(dst, EVM_USER.toLowerCase() as Hex, amount)],
  ];
}

// ---- routes from Sonic ----

const ROUTE = parseAbi(['function route((address addr, uint256 value, bytes data)[] calls)']);
type Leg = readonly [Hex, bigint, Hex];
const legsOf = (data: Hex): Leg[] => (decodeFunctionData({ abi: ROUTE, data }).args[0] as readonly { addr: Hex; value: bigint; data: Hex }[]).map((c) => [c.addr, c.value, c.data] as const);
const routeOf = (legs: readonly Leg[]): Hex => encodeFunctionData({ abi: ROUTE, functionName: 'route', args: [legs.map(([addr, value, data]) => ({ addr, value, data }))] });
const routeSubject = (data: Hex, to: Hex = SODAX_SONIC.walletRouter as Hex): ApprovalSubject => ({
  kind: 'evm_tx',
  chain: 'evm',
  address: EVM_USER,
  context: { chainId: 146 },
  bytes: Buffer.from(serializeTransaction({ type: 'eip1559', chainId: 146, nonce: 1, maxFeePerGas: 1_000_000n, maxPriorityFeePerGas: 1n, gas: 600_000n, to, value: 0n, data }).slice(2), 'hex'),
});
const decodedOf = (s: ApprovalSubject): DecodedEvmTx => (decodeApprovalRequest(s) as Extract<DecodedApproval, { kind: 'evm_tx' }>).tx;
const readRouteData = (data: Hex, o: { listing?: SodaxAssetListing; receivers?: SodaxReceivers } = {}) => readSodaxSonicBridge(decodedOf(routeSubject(data)), EVM_USER, { listing: o.listing ?? LISTING, receivers: o.receivers ?? OWN });
const readRoute = (b: Built, o: { listing?: SodaxAssetListing; receivers?: SodaxReceivers } = {}) => readRouteData(b.tx.data, o);
const withLegs = (b: Built, change: (legs: Leg[]) => Leg[]) => routeOf(change(legsOf(b.tx.data)));

const spoke = (from: string, to: string) => F.evm.filter((b) => b.chain === from && b.to === to);
const BASE_TO_SONIC = spoke('base', 'sonic').find((b) => b.amount === '1000000')!;
const ARB_TO_SONIC = spoke('arbitrum', 'sonic').find((b) => b.amount === '1000000')!;
const BASE_TO_ARB = spoke('base', 'arbitrum').find((b) => b.amount === '1000000')!;
const ARB_TO_BASE = spoke('arbitrum', 'base').find((b) => b.amount === '1000000')!;
const SONIC_TO_BASE = F.sonic.find((b) => b.to === 'base' && b.amount === '1000000')!;
const SONIC_TO_ARB = F.sonic.find((b) => b.to === 'arbitrum' && b.amount === '1000000')!;
/** One of each spoke shape: to Sonic (a plain transfer on Sonic's USDT) and to a spoke (the hub asset manager's). */
const SPOKE_SAMPLES = [BASE_TO_SONIC, ARB_TO_SONIC, BASE_TO_ARB, ARB_TO_BASE];
const decimal = (amount: string): string => (Number(amount) / 1e6).toString();
const bridgeOf = (b: Built, recipient: string = EVM_USER) => ({ symbol: 'USDT', amount: decimal(b.amount), fromChain: NAME[b.chain], toChain: NAME[b.to], recipient });

describe('the vault table (SODAX_BRIDGE_VAULTS)', () => {
  it('has the USDC row first, as SODAX.bridge and the USDC members had it, and the USDT row', () => {
    expect(SODAX_BRIDGE_VAULTS.map((v) => v.symbol)).toEqual(['USDC', 'USDT']);
    expect(USDC_ROW).toEqual({ symbol: 'USDC', vault: SODAX.bridge.vault, members: SODAX_USDC_VAULT_MEMBERS, hubMember: SODAX_USDC_VAULT_HUB_MEMBER });
    expect(USDC_ROW.members).toBe(SODAX_USDC_VAULT_MEMBERS);
    expect(SODAX.bridge.vault).toBe('0xAbbb91c0617090F0028BDC27597Cd0D038F3A833');
    expect(USDT_ROW).toEqual({
      symbol: 'USDT',
      vault: '0xbDf1F453FCB61424011BBDDCB96cFDB30f3Fe876',
      members: [
        { network: 'base', hubAsset: '0x23889bD0e8E718D47a72FdD8B82DA39ec856240F', decimals: 6 },
        { network: 'arbitrum', hubAsset: '0x3C0a80C6a1110fC80309382b3989eC626c135eE9', decimals: 6 },
      ],
      hubMember: { hubAsset: '0x6047828dc181963ba44974801FF68e538dA5eaF9', decimals: 6 },
    });
    const frozen = (x: object): boolean => Object.isFrozen(x);
    expect([SODAX_BRIDGE_VAULTS, ...SODAX_BRIDGE_VAULTS, ...SODAX_BRIDGE_VAULTS.flatMap((v) => [v.members, ...v.members, v.hubMember])].every(frozen)).toBe(true);
  });

  it('lists only Base and Arbitrum for USDT (Stellar, Sui and Solana have no USDT member), and Sonic’s USDT as the token list has it', () => {
    expect(SODAX_USDT_VAULT_MEMBERS.map((m) => m.network)).toEqual(['base', 'arbitrum']);
    expect(SODAX_SONIC_TOKENS.tokens[SONIC_USDT]).toEqual({ symbol: 'USDT', decimals: SODAX_USDT_VAULT_HUB_MEMBER.decimals });
    // A bridge from Sonic moves one of the two vaults' members there, each with its own vault.
    expect(SODAX_SONIC_BRIDGE_TOKENS.map((t) => [t.address, t.decimals, t.vault.symbol])).toEqual([
      [SODAX_SONIC_USDC.address, 6, 'USDC'],
      [SONIC_USDT, 6, 'USDT'],
    ]);
    expect(SODAX_SONIC_BRIDGE_TOKENS.every((t) => Object.isFrozen(t)) && Object.isFrozen(SODAX_SONIC_BRIDGE_TOKENS)).toBe(true);
  });

  it('the load-time check refuses a member in two rows, a shared vault, a vault that is a member, a symbol twice, USDT first', () => {
    expect(() => checkSodaxBridgeVaults(SODAX_BRIDGE_VAULTS)).not.toThrow();
    const words = 'Sodax networks: a bridge vault, its token or a member in more than one row';
    const usdt = (change: Partial<SodaxBridgeVault>): SodaxBridgeVault[] => [USDC_ROW, { ...USDT_ROW, ...change }];
    const BROKEN: readonly (readonly [string, readonly SodaxBridgeVault[]])[] = [
      ['a USDT member at Base’s USDC hub asset', usdt({ members: [{ network: 'base', hubAsset: usdcHub('base'), decimals: 6 }, USDT_ROW.members[1]!] })],
      ['a USDT member at Arbitrum’s USDC hub asset, in lower case', usdt({ members: [USDT_ROW.members[0]!, { network: 'arbitrum', hubAsset: usdcHub('arbitrum').toLowerCase(), decimals: 6 }] })],
      ['Sonic’s USDC as the USDT vault’s hub member', usdt({ hubMember: SODAX_USDC_VAULT_HUB_MEMBER })],
      ['a USDT member at Sonic’s USDC', usdt({ members: [{ network: 'base', hubAsset: SONIC_USDC, decimals: 6 }] })],
      ['the USDC vault again', usdt({ vault: USDC_ROW.vault.toLowerCase() })],
      ['a vault at a member’s hub asset', usdt({ vault: usdcHub('base') })],
      ['USDC twice', usdt({ symbol: 'USDC' })],
      ['USDT first', [USDT_ROW, USDC_ROW]],
      ['no rows', []],
    ];
    for (const [what, table] of BROKEN) expect(() => checkSodaxBridgeVaults(table), what).toThrow(words);
    // Each row's own rules too (checkSodaxVaultMembers): two members on one network, or one on no network.
    expect(() => checkSodaxBridgeVaults(usdt({ members: [...USDT_ROW.members, { network: 'base', hubAsset: OTHER_EVM, decimals: 6 }] }))).toThrow('Sodax networks: a vault member on no network, or listed twice');
    expect(() => checkSodaxBridgeVaults(usdt({ members: [{ network: 'sonic' as 'base', hubAsset: OTHER_EVM, decimals: 6 }] }))).toThrow('Sodax networks: a vault member on no network, or listed twice');
  });
});

describe('the vault’s recorded reads (sodax-usdt-vault-reads.json)', () => {
  const answer = (k: string): string => (READS.calls as Record<string, { answer: unknown }>)[k]!.answer as string;
  const code = (k: string) => (READS.calls as Record<string, { answer: unknown }>)[k]!.answer as { bytes: number; keccak256: string };
  const addressAt = (k: string): string => `0x${answer(k).slice(26)}`;
  const tokenInfo = (k: string) => {
    const [decimals, depositFee, withdrawalFee, maxDeposit, isSupported] = decodeAbiParameters([{ type: 'uint8' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'bool' }], answer(k) as Hex);
    return { decimals, depositFee, withdrawalFee, maxDeposit, isSupported };
  };
  const SAFE = '0x36bb43bed1338ab7d9f07e06bf5e330d4fdbfd6f';

  it('is from both Sonic providers at one block', () => {
    expect([READS.chainId, READS.block, READS.blockHash]).toEqual([146, 84_405_578, '0x8347ca441f00221a8f7d50e9bc8feece890345a7a5f4f3b84074eaff4f66312f']);
    expect(READS.providers.map((p) => p.url)).toEqual(['https://rpc.soniclabs.com', 'https://sonic-rpc.publicnode.com']);
    expect([READS.vault, READS.sonicUsdt]).toEqual([USDT_ROW.vault, SONIC_USDT]);
  });

  it('lists each member the bridge reads: supported, no deposit or withdrawal fee, 6 decimals, room and holdings above demo amounts', () => {
    const want = { sonic: 500_000n, base: 20_000n, arbitrum: 100_000n };
    for (const [network, cap] of Object.entries(want)) {
      const info = tokenInfo(`usdtVault.tokenInfo(${network})`);
      const asset = network === 'sonic' ? SONIC_USDT : usdtHub(network);
      expect((READS.calls as unknown as Record<string, { request: { data: string } }>)[`usdtVault.tokenInfo(${network})`]!.request.data.toLowerCase(), network).toBe(`0xf5dab711${asset.slice(2).toLowerCase().padStart(64, '0')}`);
      expect(info, network).toEqual({ decimals: 6, depositFee: 0n, withdrawalFee: 0n, maxDeposit: cap * 1_000_000n, isSupported: true });
      // `maxDeposit` caps what the vault holds in total: room is the cap less its holding. $9.99 fits either way.
      const held = BigInt(answer(`balanceOf(usdtVault).${network}`));
      expect(held, network).toBeGreaterThan(9_990_000n);
      expect(info.maxDeposit - held, network).toBeGreaterThan(9_990_000n);
    }
    // Base's room was the smallest: about 6,864 USDT.
    expect((tokenInfo('usdtVault.tokenInfo(base)').maxDeposit - BigInt(answer('balanceOf(usdtVault).base'))) / 1_000_000n).toBe(6864n);
  });

  it('names Base’s and Arbitrum’s USDT through the hub asset manager, and Sonic’s USDT is no hub asset', () => {
    const info = (k: string) => decodeAbiParameters([{ type: 'uint256' }, { type: 'bytes' }], answer(k) as Hex);
    expect(info('hubAssetManager.assetInfo(base)')).toEqual([30n, BASE_USDT.toLowerCase()]);
    expect(info('hubAssetManager.assetInfo(arbitrum)')).toEqual([23n, ARBITRUM_USDT.toLowerCase()]);
    expect(info('hubAssetManager.assetInfo(sonic)')[0]).toBe(0n);
  });

  it('shares no member with the USDC vault: each takes the other’s Sonic token as unsupported', () => {
    for (const k of ['usdtVault.tokenInfo(sonicUSDC)', 'usdcVault.tokenInfo(sonicUSDT)']) expect(tokenInfo(k), k).toEqual({ decimals: 0, depositFee: 0n, withdrawalFee: 0n, maxDeposit: 0n, isSupported: false });
  });

  it('is the USDC vault’s code, owner, fee recipient and rate-limit contract, as the pin and the watch record say', () => {
    const pin = SODAX_USDT_BRIDGE_READING;
    expect(code('usdtVault.code')).toEqual({ bytes: 163, keccak256: '0x139b461b244cad2a51fd5729ee294b015238127b1a0a192a85c4265403f1d5b2' });
    expect([addressAt('usdtVault.implSlot'), addressAt('usdcVault.implSlot')]).toEqual([pin.vault.implementation, pin.vault.implementation]);
    expect(code('vaultImplementation.code').keccak256).toBe(pin.vault.implementationCodeHash);
    expect([addressAt('usdtVault.owner()'), addressAt('usdcVault.owner()'), addressAt('usdtVault.adminSlot'), addressAt('usdtVault.pendingOwner()')]).toEqual([SAFE, SAFE, ZERO, ZERO]);
    expect(addressAt('usdtVault.feeRecipient()')).toBe(addressAt('usdcVault.feeRecipient()'));
    expect([addressAt('usdtVault.rateLimits()'), addressAt('usdcVault.rateLimits()')]).toEqual([pin.rateLimits.proxy, pin.rateLimits.proxy]);
    expect(pin.vault.proxy).toBe(USDT_ROW.vault.toLowerCase());
    // The rate-limit contract: its implementation and code, its owner the same Safe, not paused when read.
    expect(addressAt('rateLimits.implSlot')).toBe(pin.rateLimits.implementation);
    expect(code('rateLimitsImplementation.code').keccak256).toBe(pin.rateLimits.implementationCodeHash);
    expect([addressAt('rateLimits.owner()'), addressAt('rateLimits.adminSlot'), BigInt(answer('rateLimits.paused()'))]).toEqual([SAFE, ZERO, 0n]);
  });

  it('records Sonic’s USDT as Tether USD, USDT, 6 decimals, the vault not blocked', () => {
    const str = (k: string) => decodeAbiParameters([{ type: 'string' }], answer(k) as Hex)[0];
    expect([str('usdt.name()'), str('usdt.symbol()'), BigInt(answer('usdt.decimals()')), BigInt(answer('usdt.isBlocked(usdtVault)'))]).toEqual(['Tether USD', 'USDT', 6n, 0n]);
  });

  it('records the members’ hub assets as the watch does: the hub assets’ implementation, their two proxy builds', async () => {
    const { REVIEWED_PROGRAM_RECORD } = await import('../../../scripts/lib/reviewed-programs-record.ts');
    for (const network of ['base', 'arbitrum']) {
      const r = REVIEWED_PROGRAM_RECORD.programs.find((p) => p.id === `sodax-hub-asset-${network}-usdt`) as { proxy: string; proxyCodeHash: string; implementation: string };
      expect(r.proxy, network).toBe(usdtHub(network).toLowerCase());
      expect(r.proxyCodeHash, network).toBe(code(`member.code.${network}`).keccak256);
      expect(r.implementation, network).toBe(addressAt(`member.implSlot.${network}`));
    }
    for (const id of SODAX_USDT_BRIDGE_READING.records) expect(REVIEWED_PROGRAM_RECORD.programs.some((p) => p.id === id), id).toBe(true);
    expect(new Set(SODAX_USDT_BRIDGE_READING.records).size).toBe(SODAX_USDT_BRIDGE_READING.records.length);
    // The vault's word naming the rate-limit contract, beside the vault and that contract.
    expect(SODAX_USDT_BRIDGE_READING.records).toEqual(expect.arrayContaining(['sodax-usdt-vault', 'sodax-usdt-vault-settings', 'sodax-vault-rate-limits']));
    for (const p of [SODAX_USDT_BRIDGE_READING.vault, SODAX_USDT_BRIDGE_READING.rateLimits]) expect(REVIEWED_PROGRAM_RECORD.programs.find((x) => x.id === p.code)).toMatchObject({ kind: 'evm-proxy', network: 'sonic', proxy: p.proxy, implementation: p.implementation, implementationCodeHash: p.implementationCodeHash, owner: SAFE });
    expect([SODAX_USDT_BRIDGE_READING, SODAX_USDT_BRIDGE_READING.vault, SODAX_USDT_BRIDGE_READING.rateLimits, SODAX_USDT_BRIDGE_READING.records].every((x) => Object.isFrozen(x))).toBe(true);
  });
});

describe('the SDK-built USDT bridges (sodax-usdt-bridges.json)', () => {
  it('are @sodax/sdk 2.4.0’s, for the made-up user, each direction twice', () => {
    expect(F.sdk).toBe('2.4.0');
    expect([F.user, F.routerWallet, F.hubWallets.base]).toEqual([EVM_USER, ROUTER_WALLET, BASE_HUB_WALLET]);
    expect([...F.evm, ...F.sonic].map((b) => `${b.chain} ${b.to} ${b.amount}`)).toEqual(['base sonic 1000000', 'base sonic 250001', 'arbitrum sonic 1000000', 'arbitrum sonic 250001', 'base arbitrum 1000000', 'base arbitrum 250001', 'arbitrum base 1000000', 'arbitrum base 250001', 'sonic base 1000000', 'sonic base 250001', 'sonic arbitrum 1000000', 'sonic arbitrum 250001']);
    for (const b of [...F.evm, ...F.sonic]) expect([b.built, b.tx.from, b.tx.value], b.name).toEqual([true, EVM_USER, '0']);
    for (const b of F.sonic) expect(b.tx.to, b.name).toBe(SODAX_SONIC.walletRouter);
  });

  const sdkDir = process.env.SODAX_SDK_DIR ?? `${homedir()}/Documents/hana-id-sample-partner`;
  const sdkFound = existsSync(`${sdkDir}/node_modules/@sodax/sdk/dist/index.mjs`);
  it.skipIf(!sdkFound && process.env.REQUIRE_SODAX_SDK !== '1')('the installed SDK builds them again, byte for byte (offline)', () => {
    expect(sdkFound, `no @sodax/sdk in ${sdkDir}/node_modules (set SODAX_SDK_DIR)`).toBe(true);
    const script = fileURLToPath(new URL('./fixtures/capture-sodax-usdt-bridges.mjs', import.meta.url));
    const again = execFileSync(process.execPath, [script, sdkDir], { encoding: 'utf8', maxBuffer: 1 << 24, stdio: ['ignore', 'pipe', 'ignore'] });
    expect(again).toBe(readFileSync(fileURLToPath(new URL('./fixtures/sodax-usdt-bridges.json', import.meta.url)), 'utf8'));
  }, 60_000);

  it.each(F.evm.map((b) => [b.name, b] as const))('%s: exactly the four calls of the rule, read as a USDT bridge of the exact amount to the user', (_n, b) => {
    const r = read(b);
    expect(r).toMatchObject({ kind: 'bridge', bridge: bridgeOf(b) });
    // The SDK built exactly the calls the rule says: swapping them in changes nothing.
    expect(readCalls(b, () => expectedCalls(b.chain as 'base' | 'arbitrum', b.to, BigInt(b.amount)))).toStrictEqual(r);
    // 'shown' reads the same recipient.
    expect(read(b, { receivers: 'shown' })).toStrictEqual(r);
    // The hub wallet is the user's own on the source network.
    expect(r.kind === 'bridge' && r.hubWallet).toBe(sodaxHubWalletOf(b.chain as 'base', EVM_USER));
  });

  it.each(F.sonic.map((b) => [b.name, b] as const))('%s: the route reads as a USDT bridge from Sonic, its pull and vault calls on USDT’s own', (_n, b) => {
    const legs = legsOf(b.tx.data);
    const amount = BigInt(b.amount);
    const dst = usdtHub(b.to);
    expect(legs).toEqual([
      [SONIC_USDT, 0n, encodeFunctionData({ abi: ERC20, functionName: 'transferFrom', args: [EVM_USER, ROUTER_WALLET, amount] })],
      [SONIC_USDT, 0n, approve(USDT_VAULT, amount)],
      [USDT_VAULT, 0n, vaultCall('deposit', SONIC_USDT, amount)],
      [USDT_VAULT, 0n, vaultCall('withdraw', dst, W(amount))],
      [HUB_ASSET_MANAGER, 0n, spokeTransfer(dst, EVM_USER.toLowerCase() as Hex, amount)],
    ]);
    const r = readRoute(b);
    expect(r).toMatchObject({ kind: 'bridge', amount, routerWallet: ROUTER_WALLET, asset: SODAX_SONIC_TOKENS.tokens[SONIC_USDT], bridge: bridgeOf(b) });
    expect(readRoute(b, { receivers: 'shown' })).toStrictEqual(r);
  });
});

describe('a destination is a network whose USDT the listing lists', () => {
  /** `l` with Base's USDT only (Arbitrum listed, its USDT not). */
  const baseOnly = (l: SodaxAssetListing, hub?: SodaxHubListing): SodaxAssetListing => {
    const all = withUsdt(l, hub);
    return { ...all, evm: { ...all.evm, 42161: l.evm[42161]! } };
  };

  it('the Sonic tokens alone (no USDT on Base or Arbitrum): a route of Sonic’s USDT to either is no bridge', () => {
    const listing = { ...MAINNET_DEMO, hub: SODAX_SONIC_TOKENS };
    for (const b of [SONIC_TO_BASE, SONIC_TO_ARB]) expect(readRoute(b, { listing }), b.name).toEqual(OTHER_WITHDRAWAL);
  });

  it('Base’s USDT listed, Arbitrum’s not: Base to Arbitrum and Sonic to Arbitrum are refused, Base to Sonic and Sonic to Base read', () => {
    const listing = baseOnly(MAINNET_DEMO, SODAX_SONIC_TOKENS);
    expect(read(BASE_TO_ARB, { listing })).toEqual(OTHER_WITHDRAWAL);
    expect(readRoute(SONIC_TO_ARB, { listing })).toEqual(OTHER_WITHDRAWAL);
    expect(read(BASE_TO_SONIC, { listing })).toMatchObject({ kind: 'bridge', bridge: bridgeOf(BASE_TO_SONIC) });
    expect(readRoute(SONIC_TO_BASE, { listing })).toMatchObject({ kind: 'bridge', bridge: bridgeOf(SONIC_TO_BASE) });
  });

  it('both listed: every direction reads, to the user’s own address', () => {
    for (const b of [BASE_TO_ARB, ARB_TO_BASE, BASE_TO_SONIC, ARB_TO_SONIC]) expect(read(b), b.name).toMatchObject({ kind: 'bridge', bridge: bridgeOf(b) });
    for (const b of [SONIC_TO_BASE, SONIC_TO_ARB]) expect(readRoute(b), b.name).toMatchObject({ kind: 'bridge', bridge: bridgeOf(b) });
  });

  it('USDC too: the SDK’s Base USDC to Stellar bridge reads with Stellar’s USDC listed, and is refused without it', () => {
    const b = SDK_FIXTURES.bridges.find((x) => x.chain === 'base')!;
    const usdc = SODAX_USDC_VAULT_MEMBERS.find((m) => m.network === 'stellar')!.hubAsset.toLowerCase();
    const assets = Object.fromEntries(Object.entries(MAINNET_DEMO.stellar.assets).filter(([, a]) => a.sodaxHubAsset?.toLowerCase() !== usdc));
    expect(Object.keys(assets).length).toBe(Object.keys(MAINNET_DEMO.stellar.assets).length - 1);
    const without = { ...MAINNET_DEMO, stellar: { ...MAINNET_DEMO.stellar, assets } };
    expect(readSubject(subjectOf(b), { listing: MAINNET_DEMO })).toMatchObject({ kind: 'bridge', bridge: { symbol: 'USDC', toChain: 'Stellar' } });
    expect(readSubject(subjectOf(b), { listing: without })).toEqual(OTHER_WITHDRAWAL);
  });
});

describe('only the `hub` member’s own `tokens` count, for USDC as for USDT', () => {
  /** A `hub` member whose `tokens` are inherited: it lists nothing. */
  const inherited = (hub: SodaxHubListing): SodaxHubListing => Object.assign(Object.create({ tokens: hub.tokens }) as SodaxHubListing, { native: hub.native });
  const listing = { ...withUsdt(MAINNET_DEMO), hub: inherited(SODAX_SONIC_TOKENS) };

  it('a USDC or USDT bridge to Sonic reads as with no `hub` member: no delivery on Sonic', () => {
    const usdcToSonic = SONIC_BRIDGES.evm.find((c) => c.chain === 'base' && c.amount === '1000000')! as unknown as Captured;
    const plain = withUsdt(MAINNET_DEMO);
    expect(readSubject(subjectOf(usdcToSonic), { listing })).toEqual(OTHER_WITHDRAWAL);
    expect(readSubject(subjectOf(usdcToSonic), { listing })).toEqual(readSubject(subjectOf(usdcToSonic), { listing: plain }));
    expect(read(BASE_TO_SONIC, { listing })).toEqual(read(BASE_TO_SONIC, { listing: plain }));
  });

  it('a route of Sonic’s USDC or USDT is refused as unlisted', () => {
    const usdcRoute = SONIC_START.bridges.find((b) => b.name === 'Sonic USDC → Base USDC')!.tx.data as Hex;
    const want = unread('unlisted_asset', `the token ${SONIC_USDC}`);
    expect(readRouteData(usdcRoute, { listing })).toEqual(want);
    expect(readRoute(SONIC_TO_BASE, { listing })).toEqual(want);
    expect(readRouteData(usdcRoute, { listing: { ...listing, hub: SODAX_SONIC_TOKENS } })).toMatchObject({ kind: 'bridge', bridge: { symbol: 'USDC', toChain: 'Base' } });
  });
});

describe('nothing crosses vaults', () => {
  it('every crossing the SDK builds in raw mode is refused: USDT in and USDC out, USDC in and USDT out, USDT to Stellar', () => {
    // The SDK takes the deposit's vault from the source token and the withdrawal's from the destination token, so each
    // names the other vault in its withdrawal: refused there, the vault being the source's alone.
    expect(F.crossings.map((c) => [c.name, c.built])).toEqual([
      ['Base USDT → Stellar USDC', true],
      ['Base USDT → Sonic USDC', true],
      ['Base USDT → Arbitrum USDC', true],
      ['Base USDC → Arbitrum USDT', true],
      ['Base USDC → Sonic USDT', true],
      ['Sonic USDT → Base USDC', true],
      ['Sonic USDC → Base USDT', true],
    ]);
    for (const c of F.crossings) {
      const r = c.chain === 'sonic' ? readRouteData(c.tx!.data) : readSubject(subjectOf(asCaptured(c)));
      expect(r, c.name).toEqual(OTHER_CONTRACT);
      // The same with 'shown': nothing is read.
      const shown = c.chain === 'sonic' ? readRouteData(c.tx!.data, { receivers: 'shown' }) : readSubject(subjectOf(asCaptured(c)), { receivers: 'shown' });
      expect(shown, c.name).toEqual(OTHER_CONTRACT);
    }
  });

  it.each(SPOKE_SAMPLES.map((b) => [b.name, b] as const))('%s: the USDC vault or its members in any place is refused', (_n, b) => {
    const amount = BigInt(b.amount);
    const at = (i: number, call: HubCall) => (calls: HubCall[]) => calls.map((c, j) => (j === i ? call : c));
    const src = usdtHub(b.chain as 'base');
    // The approval's spender, the deposit's target, the withdrawal's target: the USDC vault.
    expect(readCalls(b, at(0, [src, 0n, approve(USDC_VAULT, amount)]))).toEqual(OTHER_APPROVAL);
    expect(readCalls(b, at(1, [USDC_VAULT, 0n, vaultCall('deposit', src, amount)]))).toEqual(OTHER_CONTRACT);
    expect(readCalls(b, (calls) => calls.map((c, j) => (j === 2 ? [USDC_VAULT, 0n, c[2]] : c)))).toEqual(OTHER_CONTRACT);
    // A withdrawal of Sonic's USDC, or of a USDC member, from the USDT vault.
    for (const asset of [SONIC_USDC, usdcHub('base'), usdcHub('arbitrum'), usdcHub('stellar')]) expect(readCalls(b, at(2, [USDT_VAULT, 0n, vaultCall('withdraw', asset, W(amount))])), asset).toEqual(OTHER_WITHDRAWAL);
    // A deposit of the source's USDC hub asset in place of its USDT.
    expect(readCalls(b, at(1, [USDT_VAULT, 0n, vaultCall('deposit', usdcHub(b.chain), amount)]))).toEqual(OTHER_DEPOSIT);
  });

  it('a USDT bridge to Sonic delivering Sonic’s USDC, and a USDC bridge to Sonic delivering Sonic’s USDT, are refused', () => {
    expect(readCalls(BASE_TO_SONIC, (calls) => calls.map((c, j) => (j === 3 ? [SONIC_USDC, 0n, transfer(EVM_USER, 1_000_000n)] : c)))).toEqual(OTHER_CONTRACT);
    const usdcToSonic = SONIC_BRIDGES.evm.find((c) => c.chain === 'base' && c.amount === '1000000')! as unknown as Captured;
    const usdcListing = { ...MAINNET_DEMO, hub: SODAX_SONIC_TOKENS };
    expect(readSubject(subjectOf(usdcToSonic), { listing: usdcListing }).kind).toBe('bridge');
    const asUsdt = (calls: HubCall[]) => calls.map((c, j) => (j === 3 ? ([SONIC_USDT, 0n, transfer(EVM_USER, 1_000_000n)] as HubCall) : c));
    expect(readSubject(evmSubject(baseCallsWith(usdcToSonic, asUsdt), 8453), { listing: usdcListing })).toEqual(OTHER_CONTRACT);
    // Its withdrawal of Sonic's USDT from the USDC vault: no member of that vault.
    const withdrawUsdt = (calls: HubCall[]) => calls.map((c, j) => (j === 2 ? ([c[0], 0n, vaultCall('withdraw', SONIC_USDT, W(1_000_000n))] as HubCall) : j === 3 ? ([SONIC_USDT, 0n, transfer(EVM_USER, 1_000_000n)] as HubCall) : c));
    expect(readSubject(evmSubject(baseCallsWith(usdcToSonic, withdrawUsdt), 8453), { listing: usdcListing })).toEqual(OTHER_WITHDRAWAL);
  });

  it('a route of Sonic’s USDT naming the USDC vault in calls 2 to 4, or withdrawing a USDC member or Sonic’s USDC, is refused', () => {
    const b = SONIC_TO_BASE;
    const amount = BigInt(b.amount);
    const at = (i: number, leg: Leg) => withLegs(b, (l) => l.map((x, j) => (j === i ? leg : x)));
    expect(readRouteData(at(1, [SONIC_USDT, 0n, approve(USDC_VAULT, amount)]))).toEqual(OTHER_APPROVAL);
    expect(readRouteData(at(2, [USDC_VAULT, 0n, vaultCall('deposit', SONIC_USDT, amount)]))).toEqual(OTHER_CONTRACT);
    expect(readRouteData(at(3, [USDC_VAULT, 0n, vaultCall('withdraw', usdtHub('base'), W(amount))]))).toEqual(OTHER_CONTRACT);
    for (const asset of [usdcHub('base'), SONIC_USDC, SONIC_USDT]) expect(readRouteData(at(3, [USDT_VAULT, 0n, vaultCall('withdraw', asset, W(amount))])), asset).toEqual(OTHER_WITHDRAWAL);
    // Sonic's USDC pulled, then the USDT vault's calls: the approval is on another contract than the token pulled.
    expect(readRouteData(at(0, [SONIC_USDC, 0n, encodeFunctionData({ abi: ERC20, functionName: 'transferFrom', args: [EVM_USER, ROUTER_WALLET, amount] })]))).toEqual(OTHER_CONTRACT);
  });

  it('a USDT bridge to Stellar (no USDT member there) is refused, from a spoke and from Sonic', () => {
    const stellarHub = usdcHub('stellar');
    const toStellar = (calls: HubCall[]) => calls.map((c, j) => (j === 2 ? ([USDT_VAULT, 0n, vaultCall('withdraw', stellarHub, W(1_000_000n))] as HubCall) : j === 3 ? ([HUB_ASSET_MANAGER, 0n, spokeTransfer(stellarHub, '0x00', 10_000_000n)] as HubCall) : c));
    expect(readCalls(BASE_TO_ARB, toStellar)).toEqual(OTHER_WITHDRAWAL);
    expect(readCalls(BASE_TO_ARB, toStellar, { receivers: 'shown' })).toEqual(OTHER_WITHDRAWAL);
    const route = withLegs(SONIC_TO_BASE, (l) => l.map((x, j) => (j === 3 ? ([USDT_VAULT, 0n, vaultCall('withdraw', stellarHub, W(1_000_000n))] as Leg) : x)));
    expect(readRouteData(route)).toEqual(OTHER_WITHDRAWAL);
  });
});

describe('one refusal per field (D1’s and D3’s, for USDT)', () => {
  const off = (b: Built) => [BigInt(b.amount) - 1n, BigInt(b.amount) + 1n];
  it.each(SPOKE_SAMPLES.map((b) => [b.name, b] as const))('%s: each amount one unit over and under, in each call', (_n, b) => {
    const amount = BigInt(b.amount);
    const calls = expectedCalls(b.chain as 'base', b.to, amount);
    const src = usdtHub(b.chain);
    const dst = b.to === 'sonic' ? SONIC_USDT : usdtHub(b.to);
    for (const a of off(b)) {
      const at = (i: number, call: HubCall) => () => calls.map((c, j) => (j === i ? call : c));
      expect(readCalls(b, at(0, [src, 0n, approve(USDT_VAULT, a)])), `approve ${a}`).toEqual(OTHER_APPROVAL);
      expect(readCalls(b, at(1, [USDT_VAULT, 0n, vaultCall('deposit', src, a)])), `deposit ${a}`).toEqual(OTHER_DEPOSIT);
      expect(readCalls(b, at(2, [USDT_VAULT, 0n, vaultCall('withdraw', dst, W(a))])), `withdraw ${a}`).toEqual(OTHER_WITHDRAWAL);
      const delivery: HubCall = b.to === 'sonic' ? [SONIC_USDT, 0n, transfer(EVM_USER, a)] : [HUB_ASSET_MANAGER, 0n, spokeTransfer(dst, EVM_USER.toLowerCase() as Hex, a)];
      expect(readCalls(b, at(3, delivery)), `deliver ${a}`).toEqual(OTHER_AMOUNT);
      // The spoke deposit itself one unit off, the hub calls unchanged.
      expect(readSubject(evmSubject(baseOuterWith(asCaptured(b), (o) => ({ ...o, amount: a })), b.chain === 'arbitrum' ? 42161 : 8453)), `spoke ${a}`).toEqual(OTHER_APPROVAL);
    }
    // ÷ 10^12 rounding: a withdrawal one share under the whole amount is refused, as for USDC.
    expect(readCalls(b, () => calls.map((c, j) => (j === 2 ? [USDT_VAULT, 0n, vaultCall('withdraw', dst, W(amount) - 1n)] : c)))).toEqual(OTHER_WITHDRAWAL);
  });

  it.each(SPOKE_SAMPLES.map((b) => [b.name, b] as const))('%s: a recipient that isn’t the user’s (a stranger, the hub wallet, the router wallet, zero)', (_n, b) => {
    const amount = BigInt(b.amount);
    const dst = b.to === 'sonic' ? SONIC_USDT : usdtHub(b.to);
    for (const who of [OTHER_EVM as Hex, sodaxHubWalletOf(b.chain as 'base', EVM_USER) as Hex, ROUTER_WALLET, ZERO]) {
      const delivery: HubCall = b.to === 'sonic' ? [SONIC_USDT, 0n, transfer(who, amount)] : [HUB_ASSET_MANAGER, 0n, spokeTransfer(dst, who.toLowerCase() as Hex, amount)];
      const change = (calls: HubCall[]) => calls.map((c, j) => (j === 3 ? delivery : c));
      expect(readCalls(b, change), who).toEqual(NOT_YOURS);
      // 'shown' reads it as it is, never as the user's.
      const shown = readCalls(b, change, { receivers: 'shown' });
      expect(shown.kind === 'bridge' && shown.bridge.recipient.toLowerCase(), who).toBe(who.toLowerCase());
    }
  });

  it.each(SPOKE_SAMPLES.map((b) => [b.name, b] as const))('%s: another function, value, trailing bytes, a fifth call or three, the calls reordered', (_n, b) => {
    const amount = BigInt(b.amount);
    const last = (call: HubCall) => (calls: HubCall[]) => calls.map((c, j) => (j === 3 ? call : c));
    if (b.to === 'sonic') {
      expect(readCalls(b, last([SONIC_USDT, 0n, encodeFunctionData({ abi: ERC20, functionName: 'transferFrom', args: [BASE_HUB_WALLET, EVM_USER, amount] })]))).toEqual(unread('unknown_call', 'a bridge call other than transfer'));
      expect(readCalls(b, last([SONIC_USDT, 0n, approve(EVM_USER, amount)]))).toEqual(unread('unknown_call', 'a bridge call other than transfer'));
      expect(readCalls(b, last([SONIC_USDT, 1n, transfer(EVM_USER, amount)]))).toEqual(OTHER_CONTRACT);
      expect(readCalls(b, last([SONIC_USDT, 0n, `${transfer(EVM_USER, amount)}00` as Hex]))).toEqual(unread('unknown_call', 'a bridge call other than transfer'));
      expect(readCalls(b, last([HUB_ASSET_MANAGER, 0n, transfer(EVM_USER, amount)]))).toEqual(OTHER_CONTRACT);
    } else {
      const dst = usdtHub(b.to);
      expect(readCalls(b, last([HUB_ASSET_MANAGER, 1n, spokeTransfer(dst, EVM_USER.toLowerCase() as Hex, amount)]))).toEqual(OTHER_CONTRACT);
      expect(readCalls(b, last([HUB_ASSET_MANAGER, 0n, spokeTransfer(dst, EVM_USER.toLowerCase() as Hex, amount, '0x00')]))).toEqual(unread('unknown_call', 'a bridge transfer carrying data'));
      expect(readCalls(b, last([HUB_ASSET_MANAGER, 0n, `${spokeTransfer(dst, EVM_USER.toLowerCase() as Hex, amount)}00` as Hex]))).toEqual(unread('unknown_call', 'a bridge call other than transfer'));
      // Delivering the source's own hub USDT, or the USDC of the destination network.
      expect(readCalls(b, last([HUB_ASSET_MANAGER, 0n, spokeTransfer(usdtHub(b.chain), EVM_USER.toLowerCase() as Hex, amount)]))).toEqual(unread('unknown_call', 'a bridge delivering another asset'));
      expect(readCalls(b, last([HUB_ASSET_MANAGER, 0n, spokeTransfer(usdcHub(b.to), EVM_USER.toLowerCase() as Hex, amount)]))).toEqual(unread('unknown_call', 'a bridge delivering another asset'));
      // A bridge back to the source's own network.
      const back = (calls: HubCall[]) => calls.map((c, j) => (j === 2 ? ([USDT_VAULT, 0n, vaultCall('withdraw', usdtHub(b.chain), W(amount))] as HubCall) : j === 3 ? ([HUB_ASSET_MANAGER, 0n, spokeTransfer(usdtHub(b.chain), EVM_USER.toLowerCase() as Hex, amount)] as HubCall) : c));
      expect(readCalls(b, back)).toEqual(OTHER_WITHDRAWAL);
    }
    expect(readCalls(b, (calls) => [...calls, calls[3]!])).toEqual(unread('unknown_call', 'Sodax hub calls of an unexpected shape'));
    expect(readCalls(b, (calls) => calls.slice(0, 3))).toEqual(unread('unknown_call', 'Sodax hub calls of an unexpected shape'));
    expect(readCalls(b, (calls) => [calls[1]!, calls[0]!, calls[2]!, calls[3]!])).toEqual(OTHER_CONTRACT);
  });

  it('a route of USDT: a pull from another address or to another wallet, each amount one unit off, value, a delivery to someone else', () => {
    for (const b of [SONIC_TO_BASE, SONIC_TO_ARB]) {
      const amount = BigInt(b.amount);
      const dst = usdtHub(b.to);
      const at = (i: number, leg: Leg) => withLegs(b, (l) => l.map((x, j) => (j === i ? leg : x)));
      const pull = (from: Hex, to: Hex, a: bigint): Leg => [SONIC_USDT, 0n, encodeFunctionData({ abi: ERC20, functionName: 'transferFrom', args: [from, to, a] })];
      expect(readRouteData(at(0, pull(OTHER_EVM as Hex, ROUTER_WALLET, amount)))).toEqual(unread('wrong_destination', 'a bridge from another wallet'));
      expect(readRouteData(at(0, pull(EVM_USER as Hex, OTHER_EVM as Hex, amount)))).toEqual(unread('wrong_destination', 'a bridge from another wallet'));
      for (const a of off(b)) {
        expect(readRouteData(at(0, pull(EVM_USER as Hex, ROUTER_WALLET, a))), `pull ${a}`).toEqual(OTHER_APPROVAL);
        expect(readRouteData(at(1, [SONIC_USDT, 0n, approve(USDT_VAULT, a)])), `approve ${a}`).toEqual(OTHER_APPROVAL);
        expect(readRouteData(at(2, [USDT_VAULT, 0n, vaultCall('deposit', SONIC_USDT, a)])), `deposit ${a}`).toEqual(OTHER_DEPOSIT);
        expect(readRouteData(at(3, [USDT_VAULT, 0n, vaultCall('withdraw', dst, W(a))])), `withdraw ${a}`).toEqual(OTHER_WITHDRAWAL);
        expect(readRouteData(at(4, [HUB_ASSET_MANAGER, 0n, spokeTransfer(dst, EVM_USER.toLowerCase() as Hex, a)])), `deliver ${a}`).toEqual(OTHER_AMOUNT);
      }
      expect(readRouteData(at(0, [SONIC_USDT, 1n, legsOf(b.tx.data)[0]![2]]))).toEqual(OTHER_CONTRACT);
      for (const who of [OTHER_EVM as Hex, ROUTER_WALLET, ZERO]) expect(readRouteData(at(4, [HUB_ASSET_MANAGER, 0n, spokeTransfer(dst, who.toLowerCase() as Hex, amount)])), who).toEqual(NOT_YOURS);
      expect(readRouteData(withLegs(b, (l) => [...l, l[4]!]))).toEqual(unread('unknown_call', 'a Sodax call other than a bridge'));
    }
  });
});

describe('every single-byte change of the calls', () => {
  // Each byte of the hub calls (a spoke bridge) or of the route's calldata (from Sonic), XORed with 0x01 and 0x80: with
  // the user's wallets none is read as a bridge; with 'shown', one that is read differs only in a recipient that isn't
  // the user's.
  // One test per bridge and mask: both masks over every byte in one test ran for about 3 s on a CI runner.
  const MASKS = [0x01, 0x80] as const;
  const flips = (data: Uint8Array, mask: number, each: (changed: Uint8Array, what: string) => void) => {
    for (let i = 0; i < data.length; i++) {
      const changed = Uint8Array.from(data);
      changed[i]! ^= mask;
      each(changed, `byte ${i} ^ ${mask}`);
    }
  };
  const hex = (b: Uint8Array): Hex => `0x${Buffer.from(b).toString('hex')}`;

  it.each([BASE_TO_SONIC, BASE_TO_ARB].flatMap((b) => MASKS.map((mask) => [b.name, mask, b] as const)))('%s: each byte ^ %i', (_n, mask, b) => {
    const built = read(b);
    expect(built.kind).toBe('bridge');
    const data = Buffer.from(decodeFunctionData({ abi: HUB_TRANSFER_ABI, data: b.tx.data }).args[3].slice(2), 'hex');
    let shownRead = 0;
    flips(data, mask, (changed, what) => {
      const s = evmSubject(baseOuterWith(asCaptured(b), (o) => ({ ...o, data: hex(changed) })), 8453);
      expect(readSubject(s).kind, what).not.toBe('bridge');
      const shown = readSubject(s, { receivers: 'shown' });
      if (shown.kind === 'bridge' && built.kind === 'bridge') {
        shownRead++;
        expect(shown.bridge.recipient.toLowerCase(), what).not.toBe(EVM_USER.toLowerCase());
        expect({ ...shown, bridge: { ...shown.bridge, recipient: EVM_USER } }, what).toStrictEqual(built);
      }
    });
    // The recipient's 20 bytes: exactly the flips 'shown' reads.
    expect(shownRead).toBe(20);
  });

  it.each(MASKS)(`${SONIC_TO_BASE.name}: each byte ^ %i`, (mask) => {
    const built = readRoute(SONIC_TO_BASE);
    expect(built.kind).toBe('bridge');
    let shownRead = 0;
    flips(Buffer.from(SONIC_TO_BASE.tx.data.slice(2), 'hex'), mask, (changed, what) => {
      expect(readRouteData(hex(changed)).kind, what).not.toBe('bridge');
      const shown = readRouteData(hex(changed), { receivers: 'shown' });
      if (shown.kind === 'bridge' && built.kind === 'bridge') {
        shownRead++;
        expect({ ...shown, bridge: { ...shown.bridge, recipient: EVM_USER } }, what).toStrictEqual(built);
      }
    });
    expect(shownRead).toBe(20);
  });
});

describe('nothing switches on: without Sonic’s USDT in the listing’s `hub` member, every USDT bridge reads as before', () => {
  const ALL_SPOKE = F.evm;
  const NO_USDT_LISTINGS: readonly (readonly [string, SodaxAssetListing])[] = [
    ['the demo', MAINNET_DEMO],
    ['the partner cards', REVIEWED_SODAX_LISTING],
    ['the demo with the Sonic tokens but no USDT', { ...MAINNET_DEMO, hub: HUB_WITHOUT_USDT }],
    ['Base’s and Arbitrum’s USDT, no hub', withUsdt(MAINNET_DEMO)],
    ['Base’s and Arbitrum’s USDT, a hub without USDT', withUsdt(MAINNET_DEMO, HUB_WITHOUT_USDT)],
    ['Base’s and Arbitrum’s USDT, a hub whose USDT is inherited', withUsdt(MAINNET_DEMO, Object.create({ tokens: SODAX_SONIC_TOKENS.tokens }, { native: { value: SODAX_SONIC_TOKENS.native, enumerable: true } }) as SodaxHubListing)],
    ['Base’s and Arbitrum’s USDT, an inherited hub', Object.create({ hub: SODAX_SONIC_TOKENS }, Object.getOwnPropertyDescriptors(withUsdt(MAINNET_DEMO))) as SodaxAssetListing],
  ];

  it.each(NO_USDT_LISTINGS)('%s: every spoke USDT bridge reads as the reader before the USDT bridge piece read it', (_n, listing) => {
    for (const b of [...ALL_SPOKE, ...F.crossings.filter((c) => c.chain === 'base')]) {
      const s = subjectOf(asCaptured(b));
      for (const receivers of [OWN, 'shown' as const]) {
        const o = { listing, nowMs: NOW, receivers };
        expect(readSodaxDeposit(decodeApprovalRequest(s), s.address, o), b.name).toStrictEqual(readBefore(decodeApprovalRequest(s), s.address, o));
      }
    }
  });

  it('with USDT listed but no hub member that lists Sonic’s USDT, a USDT deposit with bridge calls is a bridge of an asset other than USDC', () => {
    for (const [, listing] of NO_USDT_LISTINGS.slice(3)) for (const b of ALL_SPOKE) expect(read(b, { listing }), b.name).toEqual(NOT_USDC);
    // The demo and the partner cards don't list Base's or Arbitrum's USDT at all.
    for (const listing of [MAINNET_DEMO, REVIEWED_SODAX_LISTING]) for (const b of ALL_SPOKE) expect(read(b, { listing }), b.name).toEqual(unread('unlisted_asset', `the token ${b.chain === 'base' ? BASE_USDT : ARBITRUM_USDT}`));
  });

  it.each(NO_USDT_LISTINGS)('%s: every route of USDT reads as the reader before the USDT bridge piece read it', (_n, listing) => {
    for (const b of [...F.sonic, ...F.crossings.filter((c) => c.chain === 'sonic')]) {
      for (const receivers of [OWN, 'shown' as const]) {
        const o = { listing, receivers };
        const d = decodedOf(routeSubject(b.tx!.data));
        // Inherited `tokens` list nothing now (for USDC too): refused as unlisted, where the reader before refused it as
        // another asset. Refused either way.
        if (_n.includes('whose USDT is inherited')) {
          expect(readSonicBefore(d, EVM_USER, o), b.name).toMatchObject({ kind: 'unread' });
          expect(readSodaxSonicBridge(d, EVM_USER, o), b.name).toStrictEqual(unread('unlisted_asset', `the token ${SONIC_USDC}`));
          continue;
        }
        expect(readSodaxSonicBridge(d, EVM_USER, o), b.name).toStrictEqual(readSonicBefore(d, EVM_USER, o));
      }
    }
  });

  it('the demo with Sonic, with every row held and with only Base’s and Arbitrum’s USDT held: no USDT bridge reads (it lists no USDT on Base or Arbitrum)', () => {
    // As before the Tech Lead's check of 2026-12-22 (reviewed-rows.ts withRowsAwaiting): all six rows awaiting, then
    // only the two spoke USDT rows.
    const all = withRowsAwaiting(KNOWN_TOKENS.evm);
    const spokes = withRowsAwaiting(KNOWN_TOKENS.evm, { 8453: SIGNED_OFF_ROWS[8453]!, 42161: SIGNED_OFF_ROWS[42161]! });
    const heldAll = mainnetDemoWithSonic(mainnetDemoSonicListing(all.awaiting[146], all.listed[146]), all.awaiting, all.listed);
    const heldSpokes = mainnetDemoWithSonic(mainnetDemoSonicListing({}, KNOWN_TOKENS.evm[146]), spokes.awaiting, spokes.listed);
    for (const listing of [heldAll, heldSpokes]) {
      for (const b of [...ALL_SPOKE, ...F.crossings.filter((c) => c.chain === 'base')]) expect(readSubject(subjectOf(asCaptured(b)), { listing }), b.name).toMatchObject({ kind: 'unread' });
      for (const b of [...F.sonic, ...F.crossings.filter((c) => c.chain === 'sonic')]) expect(readRouteData(b.tx!.data, { listing }), b.name).toMatchObject({ kind: 'unread' });
    }
    // With all four, Sonic's USDT is listed, so only the missing USDT on Base and Arbitrum stops a route.
    expect(readRoute(SONIC_TO_BASE, { listing: heldSpokes })).toEqual(OTHER_WITHDRAWAL);
  });

  it('a `hub` member that lists neither Sonic token is refused first, whatever the call, as before', () => {
    const { [SONIC_USDC]: _usdc, ...rest } = HUB_WITHOUT_USDT.tokens;
    const listing = { ...MAINNET_DEMO, hub: { ...HUB_WITHOUT_USDT, tokens: rest } };
    const want = unread('unlisted_asset', `the token ${SONIC_USDC}`);
    for (const data of [SONIC_TO_BASE.tx.data, '0x12345678' as Hex, '0x' as Hex]) {
      const d = decodedOf(routeSubject(data));
      expect(readSodaxSonicBridge(d, EVM_USER, { listing, receivers: OWN }), data.slice(0, 10)).toEqual(want);
      expect(readSonicBefore(d, EVM_USER, { listing, receivers: OWN }), data.slice(0, 10)).toEqual(want);
    }
  });

  it('the demo refuses every USDT bridge, on Base, Arbitrum and Sonic', () => {
    const at = Date.UTC(2026, 11, 21, 12);
    for (const recipients of [{ wallets: WALLETS }, 'shown'] as const) {
      for (const b of ALL_SPOKE) expect(assessMainnetDemo(subjectOf(asCaptured(b)), at, undefined, recipients).ok, b.name).toBe(false);
      for (const b of F.sonic) expect(assessMainnetDemo(routeSubject(b.tx.data), at, undefined, recipients).ok, b.name).toBe(false);
    }
  });
});
