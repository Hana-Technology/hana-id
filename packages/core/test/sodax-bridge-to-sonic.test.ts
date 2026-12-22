// Piece D1 of the Sonic swaps plan: the USDC bridge to Sonic itself, read by the shared bridge check
// (sodax-deposit.ts checkBridgeVaultCalls, sonicBridgeDelivery) only for a listing whose `hub` member lists Sonic's
// USDC. One test per behaviour:
// - the SDK's own bridges to Sonic (fixtures/sodax-sonic-bridges.json: from Base, Arbitrum, Stellar, Sui and Solana)
//   read as a bridge of the exact amount to the user's EVM address, `toChain` "Sonic"; Stellar's with dust is refused;
// - each wrong recipient, each amount one unit off in each call, the fourth call on another token, on the hub asset
//   manager, with another function, with value or trailing bytes, and a fifth call, are refused;
// - without the member (or without Sonic's USDC in it, or only inherited) every one reads exactly as before;
// - the vault's recorded `tokenInfo` for Sonic's USDC (supported, no fee) and the pinned member agree;
// - every single-byte change of the hub calls is refused or changes only what 'shown' reads.
// The partner cards' listing and the demo read every request as before (sodax-s6d1-differential.test.ts).
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { type Hex, decodeFunctionData, encodeFunctionData, parseAbi } from 'viem';
import { describe, expect, it } from 'vitest';
import { base64Decode, from0xHex } from '../src/bytes.ts';
import { decodeApprovalRequest } from '../src/decode/request.ts';
import type { ApprovalSubject } from '../src/approval.ts';
import { MAINNET_DEMO } from '../src/mainnet-demo.ts';
import { SOLANA_MAINNET_GENESIS_HASH, decodeSolanaTransaction } from '../src/solana/codec.ts';
import { SODAX, type SodaxAssetListing, type SodaxHubListing, type SodaxReceivers, checkSodaxVaultMembers, readSodaxDeposit, readSodaxSolanaDeposit, readSodaxSuiDeposit, sodaxHubWallet, sodaxHubWalletOf } from '../src/sodax-deposit.ts';
import { REVIEWED_SODAX_LISTING } from '../src/sodax-hub-assets.ts';
import { SODAX_USDC_VAULT_HUB_MEMBER, SODAX_USDC_VAULT_MEMBERS, type SodaxUsdcVaultMember } from '../src/sodax-networks.ts';
import { SODAX_SONIC_USDC } from '../src/sodax-sonic-bridge.ts';
import { SODAX_SONIC_TOKENS, sodaxSonicRouterWallet } from '../src/sodax-sonic.ts';
import { SUI_MAINNET_CHAIN_IDENTIFIER, decodeSuiTransactionData } from '../src/sui/codec.ts';
import BRIDGES from './fixtures/sodax-sonic-bridges.json' with { type: 'json' };
import VAULT_READS from './fixtures/sodax-sonic-vault-reads.json' with { type: 'json' };
import { fromHex } from './solana-sodax-fixtures.ts';
import {
  type Captured,
  type HubCall,
  EVM_USER,
  HUB_APPROVE_ABI,
  HUB_TRANSFER_ABI,
  HUB_VAULT_ABI,
  NOW,
  OTHER_EVM,
  WALLETS,
  baseCallsWith,
  baseOuterWith,
  depositOp,
  evmSubject,
  stellarCallsWith,
  stellarSubject,
  subjectOf,
} from './sodax-subjects.ts';

const ZERO = '0x0000000000000000000000000000000000000000';
const USDC = SODAX_USDC_VAULT_HUB_MEMBER.hubAsset as Hex;
const { vault: VAULT, hubAssetManager: HUB_ASSET_MANAGER } = SODAX.bridge;
/** The demo's listing with the Sonic tokens as its `hub` member: what a caller that bridges to Sonic passes. */
const LISTING: SodaxAssetListing = { ...MAINNET_DEMO, hub: SODAX_SONIC_TOKENS };
const OWN: SodaxReceivers = { wallets: WALLETS };
const unread = (reason: string, why: string) => ({ kind: 'unread', reason, why });
const NOT_YOURS = unread('wrong_destination', 'a recipient that isn’t yours');
/** What a withdrawal of Sonic's USDC reads as without the member: no member matches it (the reading before D1). */
const NO_MEMBER = unread('unknown_call', 'a bridge withdrawal that differs from the deposit');
const OTHER_CONTRACT = unread('unknown_call', 'a bridge call on another contract');
const NOT_TRANSFER = unread('unknown_call', 'a bridge call other than transfer');
const OTHER_AMOUNT = unread('unknown_call', 'a bridge delivering a different amount');

const EVM = BRIDGES.evm as unknown as readonly Captured[];
const STELLAR = BRIDGES.stellar as unknown as readonly Captured[];
const DUST = STELLAR.find((c) => c.amount === '10000001')!;
const EXACT_STELLAR = STELLAR.filter((c) => c !== DUST);
const BASE = EVM.find((c) => c.chain === 'base' && c.amount === '1000000')!;
const ARBITRUM = EVM.find((c) => c.chain === 'arbitrum' && c.amount === '1000000')!;
const STELLAR_ONE = STELLAR.find((c) => c.amount === '10000000')!;
/** A Base, Arbitrum and Stellar bridge to Sonic: each refusal is checked on all three. */
const SAMPLES = [BASE, ARBITRUM, STELLAR_ONE];

type ReadOptions = { listing?: SodaxAssetListing; receivers?: SodaxReceivers | null };
const readSubject = (s: ApprovalSubject, o: ReadOptions = {}) =>
  readSodaxDeposit(decodeApprovalRequest(s), s.address, { listing: o.listing ?? LISTING, nowMs: NOW, ...(o.receivers === null ? {} : { receivers: o.receivers ?? OWN }) });
const read = (c: Captured, o: ReadOptions = {}) => readSubject(subjectOf(c), o);
/** A Base, Arbitrum or Stellar bridge with its hub calls changed by `change`, read with `o`. */
const readCalls = (c: Captured, change: (calls: HubCall[]) => HubCall[], o: ReadOptions = {}) =>
  readSubject(c.chain === 'stellar' ? stellarSubject([depositOp(stellarCallsWith(c, change))]) : evmSubject(baseCallsWith(c, change), c.chain === 'arbitrum' ? 42161 : 8453), o);

const ERC20 = parseAbi(['function transfer(address to, uint256 amount)', 'function transferFrom(address from, address to, uint256 amount)', 'function approve(address spender, uint256 amount)']);
const transfer = (to: string, amount: bigint): Hex => encodeFunctionData({ abi: ERC20, functionName: 'transfer', args: [to as Hex, amount] });
/** The amounts each built bridge carries: the deposit, w = amount × 10^(18 − source decimals), and w / 10^12. */
const amounts = (c: Captured) => {
  const amount = BigInt(c.amount);
  const withdrawn = amount * 10n ** BigInt(18 - (c.chain === 'stellar' ? 7 : 6));
  return { amount, withdrawn, delivered: withdrawn / 10n ** 12n };
};
/** The bridge to Sonic as the reader takes it, rebuilt here from the plan's rule (not from the fixture). */
const expectedCalls = (c: Captured, srcHub: Hex): HubCall[] => {
  const { amount, withdrawn, delivered } = amounts(c);
  return [
    [srcHub, 0n, encodeFunctionData({ abi: HUB_APPROVE_ABI, functionName: 'approve', args: [VAULT as Hex, amount] })],
    [VAULT as Hex, 0n, encodeFunctionData({ abi: HUB_VAULT_ABI, functionName: 'deposit', args: [srcHub, amount] })],
    [VAULT as Hex, 0n, encodeFunctionData({ abi: HUB_VAULT_ABI, functionName: 'withdraw', args: [USDC, withdrawn] })],
    [USDC, 0n, transfer(EVM_USER, delivered)],
  ];
};
const srcHubOf = (chain: string): Hex => SODAX_USDC_VAULT_MEMBERS.find((m) => m.network === chain)!.hubAsset as Hex;
const bridgeOf = (c: Captured, fromChain: string, amount: string, recipient = EVM_USER) => ({ symbol: 'USDC', amount, fromChain, toChain: 'Sonic', recipient });
const decimal = (c: Captured): string => (Number(c.amount) / (c.chain === 'stellar' ? 1e7 : 1e6)).toString();
const FROM: Readonly<Record<string, string>> = { base: 'Base', arbitrum: 'Arbitrum', stellar: 'Stellar' };

describe('the vault’s member on Sonic', () => {
  it('is Sonic’s USDC as the Sonic tokens list it, 6 decimals, and no spoke member', () => {
    expect(SODAX_USDC_VAULT_HUB_MEMBER).toEqual({ hubAsset: '0x29219dd400f2Bf60E5a23d13Be72B486D4038894', decimals: 6 });
    expect(Object.isFrozen(SODAX_USDC_VAULT_HUB_MEMBER)).toBe(true);
    expect(SODAX_SONIC_TOKENS.tokens[USDC]).toMatchObject({ symbol: 'USDC', decimals: SODAX_USDC_VAULT_HUB_MEMBER.decimals });
    expect(SODAX_USDC_VAULT_MEMBERS.some((m) => m.hubAsset.toLowerCase() === USDC.toLowerCase())).toBe(false);
    expect(SODAX.bridge.usdc.some((m) => m.hubAsset.toLowerCase() === USDC.toLowerCase())).toBe(false);
    // One pin for both directions: the reader of a bridge from Sonic takes its USDC from this member.
    expect(SODAX_SONIC_USDC).toEqual({ address: SODAX_USDC_VAULT_HUB_MEMBER.hubAsset, decimals: SODAX_USDC_VAULT_HUB_MEMBER.decimals });
  });

  it('the load-time check refuses a spoke member at the hub member’s address, a member twice, or one on no network', () => {
    expect(() => checkSodaxVaultMembers(SODAX_USDC_VAULT_MEMBERS, SODAX_USDC_VAULT_HUB_MEMBER)).not.toThrow();
    const base = SODAX_USDC_VAULT_MEMBERS.find((m) => m.network === 'base')!;
    const BROKEN: readonly (readonly [string, readonly SodaxUsdcVaultMember[], { hubAsset: string }])[] = [
      ['the hub member is Base’s hub USDC', SODAX_USDC_VAULT_MEMBERS, { hubAsset: base.hubAsset }],
      ['the hub member is Base’s hub USDC, in lower case', SODAX_USDC_VAULT_MEMBERS, { hubAsset: base.hubAsset.toLowerCase() }],
      ['a spoke member at Sonic’s USDC', [...SODAX_USDC_VAULT_MEMBERS.filter((m) => m !== base), { ...base, hubAsset: USDC }], SODAX_USDC_VAULT_HUB_MEMBER],
      ['two members on one network', [...SODAX_USDC_VAULT_MEMBERS, { ...base, hubAsset: OTHER_EVM }], SODAX_USDC_VAULT_HUB_MEMBER],
      ['a member on no network', [...SODAX_USDC_VAULT_MEMBERS, { network: 'sonic' as SodaxUsdcVaultMember['network'], hubAsset: OTHER_EVM, decimals: 6 }], SODAX_USDC_VAULT_HUB_MEMBER],
    ];
    for (const [what, members, hub] of BROKEN) expect(() => checkSodaxVaultMembers(members, hub), what).toThrow('Sodax networks: a vault member on no network, or listed twice');
  });

  it('matches the vault’s recorded tokenInfo: supported, no deposit or withdrawal fee, the same decimals, room for demo amounts', () => {
    // Read 2026-12-21 from both providers. A fee or an unsupported token on a later read is a failed check here.
    expect(VAULT_READS.chainId).toBe(146);
    expect(VAULT_READS.vault.toLowerCase()).toBe(VAULT.toLowerCase());
    expect(VAULT_READS.usdc).toBe(USDC);
    expect(VAULT_READS.providers.map((p) => p.url)).toEqual(['https://rpc.soniclabs.com', 'https://sonic-rpc.publicnode.com']);
    const info = VAULT_READS['tokenInfo(usdc)'];
    expect(info).toEqual({ decimals: SODAX_USDC_VAULT_HUB_MEMBER.decimals, depositFee: '0', withdrawalFee: '0', maxDeposit: '1000000000000', isSupported: true });
    // `maxDeposit` caps the vault's total holding of Sonic's USDC (not one deposit): the room left is the cap less what
    // it held, about 962,957 USDC. A bridge to Sonic withdraws: the vault held about 37,042 USDC. Both far above $9.99.
    const held = BigInt(VAULT_READS['usdc.balanceOf(vault)']);
    expect(VAULT_READS.maxDeposit.heldUsdc).toBe(VAULT_READS['usdc.balanceOf(vault)']);
    expect(BigInt(VAULT_READS.maxDeposit.roomUsdc)).toBe(BigInt(info.maxDeposit) - held);
    expect(BigInt(VAULT_READS.maxDeposit.roomUsdc)).toBeGreaterThan(10n ** 6n * 10n);
    expect(held).toBeGreaterThan(10n ** 6n * 10n);
    // The rate-limit contract: an ERC-1967 proxy owned by Sodax's Safe on Sonic.
    expect(VAULT_READS['rateLimits()']).toMatchObject({ proxyBytes: 163, eip1967Admin: ZERO, 'owner()': '0x36bb43bed1338ab7d9f07e06bf5e330d4fdbfd6f' });
  });
});

describe('the vault’s withdraw pays its caller (a real withdrawal on Sonic, recorded)', () => {
  const W = VAULT_READS.withdrawPaysTheCaller;
  const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
  const word = (a: string): string => `0x${a.slice(2).toLowerCase().padStart(64, '0')}`;

  it('the caller burns its sodaUSDC and the vault sends it the USDC, rounded down to 6 decimals: so call four is needed', () => {
    expect([W.status, W.block, W.tx]).toEqual(['0x1', 84_400_837, '0xd40868b4d4ffb904b10d1cd8e963fecf0eb6c922c1d883884f616893b4b3fc60']);
    // The burn: a sodaUSDC (the vault's own share token) Transfer from the caller to the zero address.
    expect(W.logs.burn).toMatchObject({ address: VAULT.toLowerCase(), topics: [TRANSFER, word(W.caller), word(ZERO)] });
    expect(BigInt(W.logs.burn.data)).toBe(BigInt(W.sharesBurned));
    // The payout: Sonic's USDC Transfer from the vault straight to that same caller, no one in between.
    expect(W.logs.payout).toMatchObject({ address: USDC.toLowerCase(), topics: [TRANSFER, word(VAULT), word(W.caller)] });
    expect(BigInt(W.logs.payout.data)).toBe(BigInt(W.usdcReceived));
    // 4.925e18 − 1 shares for 4,924,999 USDC: the 18-decimal amount divided by 10^12, rounded down.
    expect(BigInt(W.sharesBurned)).toBe(4_925n * 10n ** 15n - 1n);
    expect(BigInt(W.usdcReceived)).toBe(BigInt(W.sharesBurned) / 10n ** 12n);
  });
});

describe('the SDK’s own bridges to Sonic', () => {
  it('cover every demo source, built by @sodax/sdk 2.4.0 for the users and hub wallets core derives', () => {
    expect(BRIDGES.sdk).toBe('2.4.0');
    expect(new Set([...EVM, ...STELLAR, ...BRIDGES.sui, ...BRIDGES.solana].map((c) => c.name.split(' (')[0]))).toEqual(
      new Set(['Base USDC → Sonic USDC', 'Arbitrum USDC → Sonic USDC', 'Stellar USDC → Sonic USDC', 'Sui USDC → Sonic USDC', 'Solana USDC → Sonic USDC']),
    );
    expect(BRIDGES.evmUser).toBe(EVM_USER);
    expect(BRIDGES.hubWallets).toEqual({
      base: sodaxHubWalletOf('base', EVM_USER),
      arbitrum: sodaxHubWalletOf('arbitrum', EVM_USER),
      stellar: sodaxHubWalletOf('stellar', BRIDGES.stellarUser),
      sui: sodaxHubWalletOf('sui', BRIDGES.suiUser),
      solana: sodaxHubWalletOf('solana', BRIDGES.solanaUser),
    });
  });

  // The SDK's installed copy (SODAX_SDK_DIR, else the sample partner's checkout); skipped where it isn't, unless
  // REQUIRE_SODAX_SDK=1, which makes the test fail instead.
  const sdkDir = process.env.SODAX_SDK_DIR ?? `${homedir()}/Documents/hana-id-sample-partner`;
  const sdkFound = existsSync(`${sdkDir}/node_modules/@sodax/sdk/dist/index.mjs`);
  it.skipIf(!sdkFound && process.env.REQUIRE_SODAX_SDK !== '1')('the installed SDK builds them again, byte for byte (offline)', () => {
    expect(sdkFound, `no @sodax/sdk in ${sdkDir}/node_modules (set SODAX_SDK_DIR)`).toBe(true);
    const script = fileURLToPath(new URL('./fixtures/capture-sodax-sonic-bridges.mjs', import.meta.url));
    const again = execFileSync(process.execPath, [script, sdkDir], { encoding: 'utf8', maxBuffer: 1 << 24 });
    expect(again).toBe(readFileSync(fileURLToPath(new URL('./fixtures/sodax-sonic-bridges.json', import.meta.url)), 'utf8'));
  }, 60_000);

  it.each([...EVM, ...EXACT_STELLAR].map((c) => [c.name, c] as const))('%s: exactly the four calls of the rule', (_n, c) => {
    // Rebuild the expected hub calls from the rule and swap them in: the reading is unchanged, so the SDK built exactly these.
    expect(readCalls(c, () => expectedCalls(c, srcHubOf(c.chain)))).toStrictEqual(read(c));
  });

  it.each([...EVM, ...EXACT_STELLAR].map((c) => [c.name, c] as const))('%s: a bridge of the exact amount to the user’s EVM address on Sonic', (_n, c) => {
    const r = read(c);
    expect(r).toMatchObject({ kind: 'bridge', amount: BigInt(c.amount), hubWallet: sodaxHubWalletOf(c.chain as 'base', c.chain === 'stellar' ? BRIDGES.stellarUser : EVM_USER) });
    if (r.kind !== 'bridge') return;
    expect(r.bridge).toStrictEqual(bridgeOf(c, FROM[c.chain]!, decimal(c)));
    // 'shown' reads the same recipient; the reviewed (partner cards') listing with the member reads the same bridge.
    expect(read(c, { receivers: 'shown' })).toStrictEqual(r);
    expect(read(c, { listing: { ...REVIEWED_SODAX_LISTING, hub: SODAX_SONIC_TOKENS } })).toMatchObject({ kind: 'bridge', bridge: r.bridge });
  });

  it.each(BRIDGES.sui.map((t) => [t.name, t] as const))('%s (from Sui): the same', (_n, t) => {
    const tx = decodeSuiTransactionData(base64Decode(t.transactionData));
    const o = { listing: LISTING, nowMs: Number(BRIDGES.nowSeconds.sui) * 1000, receivers: { wallets: { ...WALLETS, sui: BRIDGES.suiUser } } };
    const r = readSodaxSuiDeposit(tx, SUI_MAINNET_CHAIN_IDENTIFIER, tx.sender, o);
    expect(r).toMatchObject({ kind: 'bridge', amount: BigInt(t.amount), bridge: { symbol: 'USDC', amount: (Number(t.amount) / 1e6).toString(), fromChain: 'Sui', toChain: 'Sonic', recipient: EVM_USER } });
    expect(readSodaxSuiDeposit(tx, SUI_MAINNET_CHAIN_IDENTIFIER, tx.sender, { ...o, listing: MAINNET_DEMO })).toEqual(NO_MEMBER);
  });

  it.each(BRIDGES.solana.map((t) => [t.name, t] as const))('%s (from Solana): the same', (_n, t) => {
    const { message } = decodeSolanaTransaction(base64Decode(t.tx.data));
    const o = { listing: LISTING, nowMs: Number(BRIDGES.nowSeconds.solana) * 1000, receivers: { wallets: { ...WALLETS, solana: BRIDGES.solanaUser } }, data: fromHex(t.relayData.payload) };
    const r = readSodaxSolanaDeposit(message, SOLANA_MAINNET_GENESIS_HASH, t.tx.from, o);
    expect(r).toMatchObject({ kind: 'bridge', amount: BigInt(t.amount), bridge: { symbol: 'USDC', amount: (Number(t.amount) / 1e6).toString(), fromChain: 'Solana', toChain: 'Sonic', recipient: EVM_USER } });
    expect(readSodaxSolanaDeposit(message, SOLANA_MAINNET_GENESIS_HASH, t.tx.from, { ...o, listing: MAINNET_DEMO })).toEqual(NO_MEMBER);
  });

  it('refuses Stellar’s bridge with dust (7 decimals to 6): the SDK rounds the delivery down, the reader reads it exactly', () => {
    const { withdrawn, delivered } = amounts(DUST);
    expect(delivered * 10n ** 12n).not.toBe(withdrawn);
    expect(read(DUST)).toEqual(OTHER_AMOUNT);
    expect(read(DUST, { receivers: 'shown' })).toEqual(OTHER_AMOUNT);
  });
});

describe('only for a listing whose own `hub` member lists Sonic’s USDC', () => {
  const { [USDC]: _usdc, ...withoutUsdc } = SODAX_SONIC_TOKENS.tokens;
  const HUBS: readonly (readonly [string, SodaxAssetListing])[] = [
    ['the demo’s listing (no member)', MAINNET_DEMO],
    ['the reviewed listing (no member)', REVIEWED_SODAX_LISTING],
    ['a member without Sonic’s USDC', { ...MAINNET_DEMO, hub: { native: SODAX_SONIC_TOKENS.native, tokens: withoutUsdc } }],
    ['a member with no tokens', { ...MAINNET_DEMO, hub: { native: SODAX_SONIC_TOKENS.native, tokens: {} } }],
    ['a member only inherited', Object.assign(Object.create({ hub: SODAX_SONIC_TOKENS }) as SodaxAssetListing, MAINNET_DEMO)],
  ];

  it.each(HUBS)('%s: every bridge to Sonic reads as before, a withdrawal of no member', (_n, listing) => {
    for (const c of [...EVM, ...STELLAR]) expect(read(c, { listing }), c.name).toEqual(NO_MEMBER);
  });

  it('nothing switches on: neither the demo’s nor the reviewed listing has a `hub` member', () => {
    expect(Object.hasOwn(MAINNET_DEMO, 'hub')).toBe(false);
    expect(Object.hasOwn(REVIEWED_SODAX_LISTING, 'hub')).toBe(false);
  });

  it('takes Sonic’s USDC listed in any letter case', () => {
    const hub: SodaxHubListing = { native: SODAX_SONIC_TOKENS.native, tokens: { [USDC.toLowerCase()]: SODAX_SONIC_TOKENS.tokens[USDC]! } };
    expect(read(BASE, { listing: { ...MAINNET_DEMO, hub } }).kind).toBe('bridge');
  });
});

describe('the recipient: the user’s one EVM address', () => {
  const { delivered } = amounts(BASE);
  const WRONG: readonly (readonly [string, string])[] = [
    ['a stranger', OTHER_EVM],
    ['the user’s Base hub wallet', sodaxHubWalletOf('base', EVM_USER)],
    ['the user’s hub wallet for 146', sodaxHubWallet(146, from0xHex(EVM_USER))],
    ['the user’s Sodax router wallet on Sonic', sodaxSonicRouterWallet(EVM_USER)],
    ['the zero address', ZERO],
    ['the vault', VAULT],
    ['Sonic’s USDC itself', USDC],
  ];

  it.each(WRONG)('%s is refused', (_n, to) => {
    for (const c of SAMPLES) expect(readCalls(c, (calls) => [...calls.slice(0, 3), [USDC, 0n, transfer(to, amounts(c).delivered)]]), c.name).toEqual(NOT_YOURS);
  });

  it('is the user’s in any letter case; with \'shown\' it is read, not bound; with no receivers nothing is read', () => {
    expect(readCalls(BASE, (calls) => [...calls.slice(0, 3), [USDC, 0n, transfer(EVM_USER.toLowerCase(), delivered)]])).toStrictEqual(read(BASE));
    const shown = readCalls(BASE, (calls) => [...calls.slice(0, 3), [USDC, 0n, transfer(OTHER_EVM, delivered)]], { receivers: 'shown' });
    expect(shown.kind === 'bridge' && shown.bridge.recipient).toBe(OTHER_EVM);
    for (const c of SAMPLES) expect(read(c, { receivers: null }), c.name).toEqual(unread('unknown_call', 'a bridge whose recipient can’t be checked'));
  });
});

describe('every amount exact, one unit over or under in each call refused', () => {
  const at = (i: number, call: HubCall): ((calls: HubCall[]) => HubCall[]) => (calls) => calls.map((c, j) => (j === i ? call : c));
  const CASES: readonly (readonly [string, (c: Captured, d: bigint) => (calls: HubCall[]) => HubCall[], object])[] = [
    ['the approval', (c, d) => at(0, [srcHubOf(c.chain), 0n, encodeFunctionData({ abi: HUB_APPROVE_ABI, functionName: 'approve', args: [VAULT as Hex, amounts(c).amount + d] })]), unread('unknown_call', 'a bridge approval that differs from the deposit')],
    ['the deposit', (c, d) => at(1, [VAULT as Hex, 0n, encodeFunctionData({ abi: HUB_VAULT_ABI, functionName: 'deposit', args: [srcHubOf(c.chain), amounts(c).amount + d] })]), unread('unknown_call', 'a bridge deposit that differs from the deposit')],
    ['the withdrawal', (c, d) => at(2, [VAULT as Hex, 0n, encodeFunctionData({ abi: HUB_VAULT_ABI, functionName: 'withdraw', args: [USDC, amounts(c).withdrawn + d] })]), NO_MEMBER],
    ['the transfer on Sonic', (c, d) => at(3, [USDC, 0n, transfer(EVM_USER, amounts(c).delivered + d)]), OTHER_AMOUNT],
  ];

  it.each(CASES)('%s', (_n, change, refusal) => {
    for (const c of SAMPLES) for (const d of [1n, -1n]) expect(readCalls(c, change(c, d)), `${c.name} ${d}`).toEqual(refusal);
  });

  it('the deposit itself one unit off (the hub calls as built)', () => {
    for (const c of [BASE, ARBITRUM]) {
      for (const d of [1n, -1n]) {
        const tx = baseOuterWith(c, (o) => ({ ...o, amount: o.amount + d }));
        expect(readSubject(evmSubject(tx, c.chain === 'arbitrum' ? 42161 : 8453)), `${c.name} ${d}`).toEqual(unread('unknown_call', 'a bridge approval that differs from the deposit'));
      }
    }
  });
});

describe('the fourth call: exactly transfer(user, delivered) on Sonic’s USDC, with no value', () => {
  const fourth = (c: Captured, call: (c: Captured) => HubCall) => readCalls(c, (calls) => [...calls.slice(0, 3), call(c)]);
  const d = (c: Captured) => amounts(c).delivered;
  const spokeTransfer = (token: string, c: Captured): Hex => encodeFunctionData({ abi: HUB_TRANSFER_ABI, functionName: 'transfer', args: [token as Hex, EVM_USER as Hex, d(c), '0x'] });
  const CASES: readonly (readonly [string, (c: Captured) => HubCall, object])[] = [
    ['on another Sonic token (USDT)', (c) => ['0x6047828dc181963ba44974801FF68e538dA5eaF9', 0n, transfer(EVM_USER, d(c))], OTHER_CONTRACT],
    ['on another Sonic token (wS)', (c) => ['0x039e2fB66102314Ce7b64Ce5Ce3E5183bc94aD38', 0n, transfer(EVM_USER, d(c))], OTHER_CONTRACT],
    ['on the source’s hub asset', (c) => [srcHubOf(c.chain), 0n, transfer(EVM_USER, d(c))], OTHER_CONTRACT],
    ['on Base’s hub USDC', (c) => [srcHubOf('base'), 0n, transfer(EVM_USER, d(c))], OTHER_CONTRACT],
    ['on the vault', (c) => [VAULT as Hex, 0n, transfer(EVM_USER, d(c))], OTHER_CONTRACT],
    ['on the hub asset manager, naming Sonic’s USDC (a spoke delivery’s shape)', (c) => [HUB_ASSET_MANAGER as Hex, 0n, spokeTransfer(USDC, c)], OTHER_CONTRACT],
    ['on the hub asset manager, as plain transfer', (c) => [HUB_ASSET_MANAGER as Hex, 0n, transfer(EVM_USER, d(c))], OTHER_CONTRACT],
    ['on Sonic’s USDC, the spoke delivery’s transfer(address,bytes,uint256,bytes)', (c) => [USDC, 0n, spokeTransfer(USDC, c)], NOT_TRANSFER],
    ['transferFrom(user, user, delivered)', (c) => [USDC, 0n, encodeFunctionData({ abi: ERC20, functionName: 'transferFrom', args: [EVM_USER as Hex, EVM_USER as Hex, d(c)] })], NOT_TRANSFER],
    ['approve(user, delivered)', (c) => [USDC, 0n, encodeFunctionData({ abi: ERC20, functionName: 'approve', args: [EVM_USER as Hex, d(c)] })], NOT_TRANSFER],
    ['no calldata', () => [USDC, 0n, '0x'], NOT_TRANSFER],
    ['the selector alone', () => [USDC, 0n, '0xa9059cbb'], NOT_TRANSFER],
    ['with a value of 1', (c) => [USDC, 1n, transfer(EVM_USER, d(c))], OTHER_CONTRACT],
    ['with trailing bytes (one zero word)', (c) => [USDC, 0n, `${transfer(EVM_USER, d(c))}${'00'.repeat(32)}` as Hex], NOT_TRANSFER],
    ['with one trailing byte', (c) => [USDC, 0n, `${transfer(EVM_USER, d(c))}00` as Hex], NOT_TRANSFER],
    ['with a dirty address word', (c) => [USDC, 0n, `0xa9059cbb${'01'}${'00'.repeat(11)}${EVM_USER.slice(2).toLowerCase()}${d(c).toString(16).padStart(64, '0')}` as Hex], NOT_TRANSFER],
  ];

  it.each(CASES)('%s is refused', (_n, call, refusal) => {
    for (const c of SAMPLES) expect(fourth(c, call), c.name).toEqual(refusal);
  });

  it('a spoke delivery after a withdrawal of Sonic’s USDC, or a Sonic transfer after a spoke withdrawal, is refused', () => {
    const baseHub = srcHubOf('base');
    const stellarHub = srcHubOf('stellar');
    // A withdrawal of Stellar's hub USDC (a spoke member) with the plain transfer on Sonic's USDC after it.
    const toStellar = (c: Captured) => (calls: HubCall[]): HubCall[] => [calls[0]!, calls[1]!, [VAULT as Hex, 0n, encodeFunctionData({ abi: HUB_VAULT_ABI, functionName: 'withdraw', args: [stellarHub, amounts(c).withdrawn] })], [USDC, 0n, transfer(EVM_USER, amounts(c).delivered)]];
    expect(readCalls(BASE, toStellar(BASE))).toEqual(OTHER_CONTRACT);
    // Sonic's USDC withdrawn, then the hub asset manager delivering Sonic's USDC to Base: refused on the fourth call.
    expect(readCalls(BASE, (calls) => [...calls.slice(0, 3), [HUB_ASSET_MANAGER as Hex, 0n, encodeFunctionData({ abi: HUB_TRANSFER_ABI, functionName: 'transfer', args: [baseHub, EVM_USER as Hex, amounts(BASE).delivered, '0x'] })]])).toEqual(OTHER_CONTRACT);
  });
});

describe('the number and order of the calls', () => {
  it('a fifth call, three calls, or the four in another order, are refused', () => {
    const SHAPE = unread('unknown_call', 'Sodax hub calls of an unexpected shape');
    for (const c of SAMPLES) {
      const extra: HubCall = [USDC, 0n, transfer(EVM_USER, 1n)];
      expect(readCalls(c, (calls) => [...calls, extra]), c.name).toEqual(SHAPE);
      expect(readCalls(c, (calls) => [...calls, calls[3]!]), c.name).toEqual(SHAPE);
      expect(readCalls(c, (calls) => calls.slice(0, 3)), c.name).toEqual(SHAPE);
      expect(readCalls(c, (calls) => [calls[0]!, calls[1]!, calls[3]!, calls[2]!]), c.name).toEqual(OTHER_CONTRACT);
      expect(readCalls(c, (calls) => [calls[1]!, calls[0]!, calls[2]!, calls[3]!]), c.name).toEqual(OTHER_CONTRACT);
    }
  });
});

describe('every single-byte change of the hub calls', () => {
  // Each byte of a Base bridge's hub calls XORed with 0x01 and 0x80: with the user's wallets, none is read as a bridge;
  // with 'shown', one that is read differs from the built bridge only in a recipient that isn't the user's.
  const built = read(BASE);
  const data = from0xHex(decodeFunctionData({ abi: HUB_TRANSFER_ABI, data: (BASE.tx as { data: Hex }).data }).args[3]);

  // One test per mask: both over every byte in one test ran for over 2 s on a CI runner.
  it.each([0x01, 0x80])('none is read with the user’s wallets; with \'shown\' only a recipient changes: each byte ^ %i', (mask) => {
    expect(built.kind).toBe('bridge');
    let shownRead = 0;
    for (let i = 0; i < data.length; i++) {
      const changed = Uint8Array.from(data);
      changed[i]! ^= mask;
      const tx = baseOuterWith(BASE, (o) => ({ ...o, data: `0x${Buffer.from(changed).toString('hex')}` as Hex }));
      const s = evmSubject(tx, 8453);
      expect(readSubject(s).kind, `byte ${i} ^ ${mask}`).not.toBe('bridge');
      const shown = readSubject(s, { receivers: 'shown' });
      if (shown.kind === 'bridge' && built.kind === 'bridge') {
        shownRead++;
        expect(shown.bridge.recipient.toLowerCase(), `byte ${i} ^ ${mask}`).not.toBe(EVM_USER.toLowerCase());
        expect({ ...shown, bridge: { ...shown.bridge, recipient: EVM_USER } }, `byte ${i} ^ ${mask}`).toStrictEqual(built);
      }
    }
    // The recipient's 20 bytes: exactly the flips 'shown' reads.
    expect(shownRead).toBe(20);
  });
});
