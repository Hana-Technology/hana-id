// The reader of a Sodax USDC bridge that starts on Sonic (src/sodax-sonic-bridge.ts; piece D3 of the Sonic swaps
// plan): one `route` from the user's own address on Sodax's wallet router, its five calls run from the user's own
// router wallet. The five bridges @sodax/sdk 2.4.0 builds in raw mode (test/fixtures/sodax-sonic-bridge-sdk-built.json,
// rebuilt byte for byte by packages/sodax's sonic-sodax-bridge.test.ts) each read as a bridge with the right amount and
// recipient; then one refusal per rule, each with its own words; every field of every call changed in turn; a
// byte-flip test (no one-byte change is ever a different accepted reading); the reading's pin equal to the upgrade
// watch's records; and nothing that switches it on: no caller but the staff demo, which without its Sonic config still
// refuses all of it (the demo's own cases: mainnet-demo-sonic-bridge.test.ts).
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Hex, decodeFunctionData, encodeFunctionData, parseAbi, serializeTransaction } from 'viem';
import { describe, expect, it } from 'vitest';
import type { ApprovalSubject } from '../src/approval.ts';
import type { DecodedEvmTx } from '../src/decode/evm.ts';
import { type DecodedApproval, decodeApprovalRequest } from '../src/decode/request.ts';
import { MAINNET_DEMO, assessMainnetDemo } from '../src/mainnet-demo.ts';
import { REVIEWED_PROGRAMS, SODAX_SONIC_BRIDGE_READING } from '../src/reviewed-programs.ts';
import { decodeFunctionData as coreDecode, parseFunctionSignature } from '../src/decode/abi.ts';
import { SODAX, bridgeReading, checkBridgeVaultCalls, sodaxHubWalletOf } from '../src/sodax-deposit.ts';
import { SODAX_BRIDGE_VAULTS, SODAX_USDC_VAULT_MEMBERS } from '../src/sodax-networks.ts';
import { SODAX_SONIC, SODAX_SONIC_ROUTER_READING, SODAX_SONIC_TOKENS, sodaxSonicRouterWallet } from '../src/sodax-sonic.ts';
import { SODAX_SONIC_USDC, type SodaxSonicBridgeOptions, readSodaxSonicBridge } from '../src/sodax-sonic-bridge.ts';

interface BuiltBridge {
  name: string;
  built: true;
  amount: string;
  recipient: string;
  tx: { from: string; to: Hex; value: string; data: Hex };
}
const BUILT = JSON.parse(readFileSync(new URL('./fixtures/sodax-sonic-bridge-sdk-built.json', import.meta.url), 'utf8')) as { sdk: string; user: string; routerWallet: string; bridges: BuiltBridge[] };

const EVM_USER = '0xCD2a3d9F938E13CD947Ec05AbC7FE734Df8DD826';
const STELLAR_USER = 'GDVEU3DD4KOFECV66VIHWEZOYX4ZKR3WV27L464SIIPOU2IUI3JCZA57';
const SOLANA_USER = 'GmaDrppBC7P5ARKV8g3djiwP89vz1jLK23V2GBjuAEGB';
const SUI_USER = '0x6c889013fb165a3a991a62d706af2435d3145a2655347074db6fc94b0eb97ad3';
const OTHER_EVM = '0xbBbBBBBbbBBBbbbBbbBbbbbBBbBbbbbBbBbbBBbB' as Hex;
const WALLETS = { evm: EVM_USER, stellar: STELLAR_USER, solana: SOLANA_USER, sui: SUI_USER } as const;
/** The demo's listing with Sonic's tokens as its `hub` member: what a caller of this reader will pass. */
const LISTING = { ...MAINNET_DEMO, hub: SODAX_SONIC_TOKENS };
const OPTIONS: SodaxSonicBridgeOptions = { listing: LISTING, receivers: { wallets: WALLETS } };
/**
 * The same listing without Sonic's USDT in its `hub` member: it reads the USDC vault only (the USDT bridge piece), as every
 * listing did before. LISTING lists Sonic's USDT, so it also reads the USDT vault; a USDT route against the USDC
 * vault's calls is then refused as a crossing (test/sodax-usdt-bridge.test.ts reads the USDT bridge itself).
 */
const USDC_ONLY = { ...MAINNET_DEMO, hub: { ...SODAX_SONIC_TOKENS, tokens: Object.fromEntries(Object.entries(SODAX_SONIC_TOKENS.tokens).filter(([a]) => a.toLowerCase() !== '0x6047828dc181963ba44974801ff68e538da5eaf9')) } };
const ROUTER_WALLET = sodaxSonicRouterWallet(EVM_USER) as Hex;
const USDC = SODAX_SONIC_USDC.address as Hex;
const USDT = '0x6047828dc181963ba44974801FF68e538dA5eaF9' as Hex;
const WS = '0x039e2fB66102314Ce7b64Ce5Ce3E5183bc94aD38' as Hex;
const VAULT = SODAX.bridge.vault as Hex;
const HUB_ASSET_MANAGER = SODAX.bridge.hubAssetManager as Hex;
const member = (network: string): Hex => SODAX_USDC_VAULT_MEMBERS.find((m) => m.network === network)!.hubAsset as Hex;

// ---- the calls, as viem encodes them ----

const ROUTE = parseAbi(['function route((address addr, uint256 value, bytes data)[] calls)']);
const CALLS = parseAbi([
  'function transferFrom(address from, address to, uint256 amount)',
  'function approve(address spender, uint256 amount)',
  'function transfer(address to, uint256 amount)',
  'function deposit(address token, uint256 amount)',
  'function withdraw(address token, uint256 amount)',
  'function transfer(address token, bytes to, uint256 amount, bytes data)',
]);
type Arg = Hex | bigint;
/** One call of the route: its target, its value, and its function and arguments. */
interface Leg {
  addr: Hex;
  value: bigint;
  fn: string;
  args: Arg[];
}
const legsOf = (data: Hex): Leg[] =>
  (decodeFunctionData({ abi: ROUTE, data }).args[0] as readonly { addr: Hex; value: bigint; data: Hex }[]).map((c) => {
    const d = decodeFunctionData({ abi: CALLS, data: c.data });
    return { addr: c.addr, value: c.value, fn: d.functionName, args: [...(d.args as readonly Arg[])] };
  });
const legData = (l: Leg): Hex => {
  if (l.fn === 'transfer' && l.args.length === 4) return encodeFunctionData({ abi: CALLS, functionName: 'transfer', args: l.args as [Hex, Hex, bigint, Hex] });
  return encodeFunctionData({ abi: CALLS, functionName: l.fn as 'approve', args: l.args as [Hex, bigint] });
};
const routeOf = (legs: Leg[]): Hex => encodeFunctionData({ abi: ROUTE, functionName: 'route', args: [legs.map((l) => ({ addr: l.addr, value: l.value, data: legData(l) }))] });

type Tx = { to: Hex | null; value: bigint; data: Hex };
const bridge = (name: string): BuiltBridge => {
  const b = BUILT.bridges.find((x) => x.name.endsWith(`→ ${name} USDC`));
  if (!b) throw new Error(`no fixture ${name}`);
  return b;
};
const txOf = (b: BuiltBridge): Tx => ({ to: b.tx.to, value: BigInt(b.tx.value), data: b.tx.data });
/** The fixture with its calls changed by `change` (given a copy). */
const withLegs = (b: BuiltBridge, change: (legs: Leg[]) => Leg[]): Tx => ({ ...txOf(b), data: routeOf(change(legsOf(b.tx.data).map((l) => ({ ...l, args: [...l.args] })))) });
/** The fixture with one argument of one call set to `v`. */
const withArg = (b: BuiltBridge, leg: number, arg: number, v: Arg): Tx =>
  withLegs(b, (legs) => {
    legs[leg]!.args[arg] = v;
    return legs;
  });
const subject = (tx: Tx, chainId = 146): ApprovalSubject => ({
  kind: 'evm_tx',
  chain: 'evm',
  address: EVM_USER,
  context: { chainId },
  bytes: Buffer.from(serializeTransaction({ type: 'eip1559', chainId, nonce: 1, maxFeePerGas: 1_000_000n, maxPriorityFeePerGas: 1n, gas: 600_000n, ...(tx.to ? { to: tx.to } : {}), value: tx.value, data: tx.data }).slice(2), 'hex'),
});
const decodedOf = (s: ApprovalSubject): DecodedEvmTx => (decodeApprovalRequest(s) as Extract<DecodedApproval, { kind: 'evm_tx' }>).tx;
const read = (tx: Tx, o: Partial<SodaxSonicBridgeOptions> = {}, chainId = 146, signer = EVM_USER) => readSodaxSonicBridge(decodedOf(subject(tx, chainId)), signer, { ...OPTIONS, ...o });
const unread = (reason: string, why: string | null) => ({ kind: 'unread', reason, why });

const TO_BASE = bridge('Base');
const TO_STELLAR = bridge('Stellar');
const OTHER_CALL = 'a Sodax call other than a bridge';
const OTHER_WALLET = 'a bridge from another wallet';

describe('the SDK-built bridges (sodax-sonic-bridge-sdk-built.json)', () => {
  it('are @sodax/sdk 2.4.0’s: from the made-up user to the wallet router, value 0, five calls in Sodax’s order', () => {
    expect(BUILT.sdk).toBe('2.4.0');
    expect(BUILT.bridges.map((b) => b.name)).toEqual(['Sonic USDC → Base USDC', 'Sonic USDC → Arbitrum USDC', 'Sonic USDC → Stellar USDC', 'Sonic USDC → Solana USDC', 'Sonic USDC → Sui USDC']);
    expect([BUILT.user, BUILT.routerWallet]).toEqual([EVM_USER, ROUTER_WALLET]);
    for (const b of BUILT.bridges) {
      expect([b.built, b.tx.from, b.tx.to, b.tx.value], b.name).toEqual([true, EVM_USER, SODAX_SONIC.walletRouter, '0']);
      const legs = legsOf(b.tx.data);
      expect(legs.map((l) => [l.addr.toLowerCase(), l.value, l.fn]), b.name).toEqual([
        [USDC.toLowerCase(), 0n, 'transferFrom'],
        [USDC.toLowerCase(), 0n, 'approve'],
        [VAULT.toLowerCase(), 0n, 'deposit'],
        [VAULT.toLowerCase(), 0n, 'withdraw'],
        [HUB_ASSET_MANAGER.toLowerCase(), 0n, 'transfer'],
      ]);
      expect(legs[0]!.args.map(String).map((x) => x.toLowerCase()), b.name).toEqual([EVM_USER.toLowerCase(), ROUTER_WALLET.toLowerCase(), b.amount]);
    }
  });

  it.each([
    ['Base', '5', EVM_USER, 5_000_000n],
    ['Arbitrum', '1.25', EVM_USER, 1_250_000n],
    ['Stellar', '2.000001', STELLAR_USER, 2_000_001n],
    ['Solana', '3', SOLANA_USER, 3_000_000n],
    ['Sui', '4', SUI_USER, 4_000_000n],
  ] as const)('reads Sonic → %s as a bridge of the right amount to the user’s own wallet, in the vault’s mode and the popup’s', (to, amount, recipient, units) => {
    for (const receivers of [{ wallets: WALLETS }, 'shown'] as const) {
      expect(read(txOf(bridge(to)), { receivers }), to).toEqual({
        kind: 'bridge',
        asset: SODAX_SONIC_TOKENS.tokens[USDC],
        amount: units,
        routerWallet: ROUTER_WALLET,
        maxFee: 600_000n * 1_000_000n,
        bridge: { symbol: 'USDC', amount, fromChain: 'Sonic', toChain: to, recipient },
      });
    }
  });

  it('delivers exactly what was pulled: the withdrawal is the amount × 10^12, the delivery that in the destination’s decimals', () => {
    for (const b of BUILT.bridges) {
      const legs = legsOf(b.tx.data);
      const amount = BigInt(b.amount);
      expect([legs[1]!.args[1], legs[2]!.args[1], legs[3]!.args[1]], b.name).toEqual([amount, amount, amount * 10n ** 12n]);
      expect(legs[4]!.args[2], b.name).toBe(b.name.includes('Stellar') ? amount * 10n : amount);
      expect(legs[4]!.args[3], b.name).toBe('0x');
    }
  });
});

describe('what isn’t Sodax’s on Sonic', () => {
  it('is `not_sodax` on another chain id, at another address, or as a contract creation', () => {
    for (const chainId of [8453, 147, 1]) expect(read(txOf(TO_BASE), {}, chainId), `${chainId}`).toEqual({ kind: 'not_sodax' });
    for (const to of [SODAX_SONIC.intents, SODAX.hubWalletFactory, USDC, VAULT, ROUTER_WALLET, OTHER_EVM] as Hex[]) expect(read({ ...txOf(TO_BASE), to }), to).toEqual({ kind: 'not_sodax' });
    expect(read({ ...txOf(TO_BASE), to: null })).toEqual({ kind: 'not_sodax' });
  });

  it('reads the router’s address in any letter case', () => {
    const tx = decodedOf(subject(txOf(TO_BASE)));
    for (const to of [SODAX_SONIC.walletRouter.toLowerCase(), `0x${SODAX_SONIC.walletRouter.slice(2).toUpperCase()}`]) expect(readSodaxSonicBridge({ ...tx, to }, EVM_USER, OPTIONS).kind, to).toBe('bridge');
  });
});

describe('the call', () => {
  it('is only `route`: another selector on the router is not read', () => {
    const args = (decodeFunctionData({ abi: ROUTE, data: TO_BASE.tx.data }).args[0] as readonly unknown[]).length;
    expect(args).toBe(5);
    for (const data of ['0x', '0x65a3b0a4', `0x8d8f9d5c${'00'.repeat(32)}`, encodeFunctionData({ abi: parseAbi(['function registerMe()']), functionName: 'registerMe' }), encodeFunctionData({ abi: parseAbi(['function deploy(address)']), functionName: 'deploy', args: [EVM_USER] })] as Hex[]) {
      expect(read({ ...txOf(TO_BASE), data }), data).toEqual(unread('unknown_call', OTHER_CALL));
    }
  });

  it('has nothing trailing and one canonical encoding', () => {
    for (const extra of ['00', 'ff', '00'.repeat(32)]) expect(read({ ...txOf(TO_BASE), data: `${TO_BASE.tx.data}${extra}` as Hex }), extra).toEqual(unread('unknown_call', OTHER_CALL));
    // The array's offset pointing elsewhere (a second encoding of the same calls) is not read.
    const data = TO_BASE.tx.data;
    const moved = `${data.slice(0, 10)}${(0x40).toString(16).padStart(64, '0')}${'00'.repeat(32)}${data.slice(74)}` as Hex;
    expect(read({ ...txOf(TO_BASE), data: moved })).toEqual(unread('unknown_call', OTHER_CALL));
  });

  it('sends no S: a value of one wei or more is refused', () => {
    for (const value of [1n, 10n ** 18n]) expect(read({ ...txOf(TO_BASE), value }), `${value}`).toEqual(unread('unknown_call', OTHER_CALL));
  });

  it('needs the caller’s listing to have Sonic’s USDC (its `hub` member, an own property only)', () => {
    expect(read(txOf(TO_BASE), { listing: MAINNET_DEMO })).toEqual(unread('unknown_call', 'a Sodax bridge on a chain Journear doesn’t list'));
    expect(read(txOf(TO_BASE), { listing: Object.create({ hub: SODAX_SONIC_TOKENS }, Object.getOwnPropertyDescriptors(MAINNET_DEMO)) })).toEqual(unread('unknown_call', 'a Sodax bridge on a chain Journear doesn’t list'));
    const noUsdc = { ...SODAX_SONIC_TOKENS, tokens: Object.fromEntries(Object.entries(SODAX_SONIC_TOKENS.tokens).filter(([a]) => a !== USDC)) };
    expect(read(txOf(TO_BASE), { listing: { ...MAINNET_DEMO, hub: noUsdc } })).toEqual(unread('unlisted_asset', `the token ${USDC}`));
  });

  it('needs the receivers: without them nothing is read', () => {
    expect(read(txOf(TO_BASE), { receivers: undefined })).toEqual(unread('unknown_call', 'a bridge whose recipient can’t be checked'));
  });

  it('says `malformed`, with no words, for a signer that isn’t an address, and never throws', () => {
    for (const signer of ['0x', '0x1234', 'GDVEU3DD4KOFECV66VIHWEZOYX4ZKR3WV27L464SIIPOU2IUI3JCZA57']) expect(read(txOf(TO_BASE), {}, 146, signer), signer).toEqual(unread('malformed', null));
  });
});

describe('the list of calls: exactly five, in Sodax’s order, each with no value', () => {
  it('refuses four calls or six (any one left out, or one repeated or added)', () => {
    for (let i = 0; i < 5; i++) {
      expect(read(withLegs(TO_BASE, (l) => l.filter((_, j) => j !== i))), `without ${i}`).toEqual(unread('unknown_call', OTHER_CALL));
      expect(read(withLegs(TO_BASE, (l) => [...l.slice(0, i + 1), l[i]!, ...l.slice(i + 1)])), `${i} twice`).toEqual(unread('unknown_call', OTHER_CALL));
    }
    expect(read(withLegs(TO_BASE, (l) => [...l, { addr: USDC, value: 0n, fn: 'approve', args: [ROUTER_WALLET, 0n] }]))).toEqual(unread('unknown_call', OTHER_CALL));
    expect(read(withLegs(TO_BASE, () => []))).toEqual(unread('unknown_call', OTHER_CALL));
  });

  it('refuses the calls in another order', () => {
    for (let i = 0; i < 5; i++) {
      for (let j = i + 1; j < 5; j++) {
        const r = read(
          withLegs(TO_BASE, (l) => {
            [l[i], l[j]] = [l[j]!, l[i]!];
            return l;
          }),
        );
        expect(r.kind, `${i} ⇄ ${j}`).toBe('unread');
      }
    }
    // The pull last, after the calls that spend it.
    expect(read(withLegs(TO_BASE, (l) => [...l.slice(1), l[0]!])).kind).toBe('unread');
  });

  it('refuses any call with value, by one wei or more', () => {
    for (let i = 0; i < 5; i++) {
      for (const value of [1n, 10n ** 18n]) {
        const r = read(
          withLegs(TO_BASE, (l) => {
            l[i]!.value = value;
            return l;
          }),
        );
        expect(r, `call ${i}`).toEqual(unread('unknown_call', 'a bridge call on another contract'));
      }
    }
  });
});

describe('call 1: the user’s own router wallet pulls the amount from the user, on Sonic’s USDC', () => {
  it('refuses a pull from another address', () => {
    for (const from of [OTHER_EVM, ROUTER_WALLET, sodaxHubWalletOf('base', EVM_USER) as Hex]) expect(read(withArg(TO_BASE, 0, 0, from)), from).toEqual(unread('wrong_destination', OTHER_WALLET));
  });

  it('refuses a pull into another wallet: the user’s hub wallet, a stranger’s router wallet, the user themself, a stranger', () => {
    const into = [sodaxHubWalletOf('base', EVM_USER), sodaxHubWalletOf('arbitrum', EVM_USER), sodaxSonicRouterWallet(OTHER_EVM), EVM_USER, OTHER_EVM, SODAX.hubWalletFactory, SODAX_SONIC.walletRouter, VAULT] as Hex[];
    for (const to of into) expect(read(withArg(TO_BASE, 0, 1, to)), to).toEqual(unread('wrong_destination', OTHER_WALLET));
  });

  it('is derived from the signer: another signer’s bridge is refused, and the same bridge for that signer’s own wallet reads', () => {
    expect(read(txOf(TO_BASE), {}, 146, OTHER_EVM)).toEqual(unread('wrong_destination', OTHER_WALLET));
    const theirs = withLegs(TO_BASE, (l) => {
      l[0]!.args = [OTHER_EVM, sodaxSonicRouterWallet(OTHER_EVM) as Hex, l[0]!.args[2]!];
      return l;
    });
    expect(read(theirs, { receivers: 'shown' }, 146, OTHER_EVM)).toMatchObject({ kind: 'bridge', routerWallet: sodaxSonicRouterWallet(OTHER_EVM) });
    // The signer in any letter case is the same signer.
    expect(read(txOf(TO_BASE), {}, 146, EVM_USER.toLowerCase()).kind).toBe('bridge');
  });

  it('refuses a pull of another token (USDT, wS), or of nothing', () => {
    const pullOf = (token: Hex) =>
      withLegs(TO_BASE, (l) => {
        l[0]!.addr = token;
        return l;
      });
    for (const token of [WS, member('base'), OTHER_EVM]) expect(read(pullOf(token)), token).toEqual(unread('unknown_call', 'a bridge of an asset other than USDC or USDT'));
    for (const token of [USDT, WS, member('base'), OTHER_EVM]) expect(read(pullOf(token), { listing: USDC_ONLY }), token).toEqual(unread('unknown_call', 'a bridge of an asset other than USDC'));
    // USDT pulled, then the USDC bridge's calls: its approval is on another contract than the token pulled.
    expect(read(pullOf(USDT))).toEqual(unread('unknown_call', 'a bridge call on another contract'));
    expect(read(withLegs(TO_BASE, (l) => l.map((x, i) => (i === 0 ? { ...x, args: [x.args[0]!, x.args[1]!, 0n] } : i < 3 ? { ...x, args: [x.args[0]!, 0n] } : i === 3 ? { ...x, args: [x.args[0]!, 0n] } : { ...x, args: [x.args[0]!, x.args[1]!, 0n, x.args[3]!] }))))).toEqual(unread('unknown_call', 'a bridge of nothing'));
  });

  it('refuses another function in its place: a plain transfer, an approval', () => {
    const transfer = withLegs(TO_BASE, (l) => {
      l[0] = { addr: USDC, value: 0n, fn: 'transfer', args: [ROUTER_WALLET, 5_000_000n] };
      return l;
    });
    expect(read(transfer)).toEqual(unread('unknown_call', 'a bridge call other than transferFrom'));
    const approve = withLegs(TO_BASE, (l) => {
      l[0] = { addr: USDC, value: 0n, fn: 'approve', args: [ROUTER_WALLET, 5_000_000n] };
      return l;
    });
    expect(read(approve)).toEqual(unread('unknown_call', 'a bridge call other than transferFrom'));
  });

  it('reads 1 unit as 1 unit (the smallest bridge)', () => {
    const one = withLegs(TO_BASE, (l) => l.map((x, i) => (i === 0 ? { ...x, args: [x.args[0]!, x.args[1]!, 1n] } : i < 3 ? { ...x, args: [x.args[0]!, 1n] } : i === 3 ? { ...x, args: [x.args[0]!, 10n ** 12n] } : { ...x, args: [x.args[0]!, x.args[1]!, 1n, x.args[3]!] })));
    expect(read(one)).toMatchObject({ kind: 'bridge', amount: 1n, bridge: { amount: '0.000001' } });
  });
});

describe('calls 2 to 5: the bridge’s vault calls (the deposit reader’s own check)', () => {
  it('refuses each of the five amounts one unit off, either way', () => {
    // [call, argument]: the pull, the approval, the deposit, the withdrawal, the delivery.
    for (const [leg, arg] of [[0, 2], [1, 1], [2, 1], [3, 1], [4, 2]] as const) {
      for (const b of [TO_BASE, TO_STELLAR]) {
        const v = legsOf(b.tx.data)[leg]!.args[arg] as bigint;
        for (const off of [v + 1n, v - 1n]) expect(read(withArg(b, leg, arg, off)).kind, `${b.name} call ${leg + 1} ${off}`).toBe('unread');
      }
    }
    expect(read(withArg(TO_BASE, 1, 1, 5_000_001n))).toEqual(unread('unknown_call', 'a bridge approval that differs from the deposit'));
    expect(read(withArg(TO_BASE, 2, 1, 5_000_001n))).toEqual(unread('unknown_call', 'a bridge deposit that differs from the deposit'));
    expect(read(withArg(TO_BASE, 3, 1, 5n * 10n ** 18n + 1n))).toEqual(unread('unknown_call', 'a bridge withdrawal that differs from the deposit'));
    expect(read(withArg(TO_BASE, 4, 2, 5_000_001n))).toEqual(unread('unknown_call', 'a bridge delivering a different amount'));
  });

  it('refuses another token in calls 2 and 3 (USDT, wS, a hub asset)', () => {
    for (const token of [USDT, WS, member('base')]) {
      const approveOn = withLegs(TO_BASE, (l) => {
        l[1]!.addr = token;
        return l;
      });
      expect(read(approveOn), token).toEqual(unread('unknown_call', 'a bridge call on another contract'));
      expect(read(withArg(TO_BASE, 2, 0, token)), token).toEqual(unread('unknown_call', 'a bridge deposit that differs from the deposit'));
    }
    // All three on USDT together: still not Sonic's USDC; and with the USDT vault read, the approval names the USDC
    // vault, not USDT's (nothing crosses vaults).
    const allUsdt = withLegs(TO_BASE, (l) => {
      l[0]!.addr = USDT;
      l[1]!.addr = USDT;
      l[2]!.args[0] = USDT;
      return l;
    });
    expect(read(allUsdt, { listing: USDC_ONLY })).toEqual(unread('unknown_call', 'a bridge of an asset other than USDC'));
    expect(read(allUsdt)).toEqual(unread('unknown_call', 'a bridge approval that differs from the deposit'));
  });

  it('refuses an approval to another spender: the router wallet, the intents contract, the hub asset manager, a stranger', () => {
    for (const spender of [ROUTER_WALLET, SODAX_SONIC.intents, HUB_ASSET_MANAGER, OTHER_EVM] as Hex[]) expect(read(withArg(TO_BASE, 1, 0, spender)), spender).toEqual(unread('unknown_call', 'a bridge approval that differs from the deposit'));
  });

  it('refuses the vault calls on another contract', () => {
    for (const [leg, words] of [[2, 'a bridge call on another contract'], [3, 'a bridge call on another contract'], [4, 'a bridge call on another contract']] as const) {
      for (const addr of [OTHER_EVM, USDC, leg === 4 ? VAULT : HUB_ASSET_MANAGER]) {
        const r = read(
          withLegs(TO_BASE, (l) => {
            l[leg]!.addr = addr;
            return l;
          }),
        );
        expect(r, `call ${leg + 1} on ${addr}`).toEqual(unread('unknown_call', words));
      }
    }
  });

  it('refuses a withdrawal of a hub asset the listing lacks, of a hub asset that isn’t USDC, or of Sonic’s USDC itself', () => {
    const lacks = [member('optimism'), member('polygon'), member('avalanche'), member('ethereum')];
    const notUsdc = ['0x70178089842be7f8e4726b33f0d1569db8021faa', '0x8ac68af223907fb1b893086601a3d99e00f2fa9d'] as Hex[];
    for (const asset of [...lacks, ...notUsdc, USDC, USDT, OTHER_EVM]) {
      const r = read(
        withLegs(TO_BASE, (l) => {
          l[3]!.args[0] = asset;
          l[4]!.args[0] = asset;
          return l;
        }),
      );
      expect(r, asset).toEqual(unread('unknown_call', 'a bridge withdrawal that differs from the deposit'));
    }
  });

  it('refuses Solana and Sui as destinations when the session has no address there', () => {
    for (const [to, drop] of [['Solana', 'solana'], ['Sui', 'sui']] as const) {
      const { [drop]: _, ...wallets } = WALLETS;
      expect(read(txOf(bridge(to)), { receivers: { wallets } }), to).toEqual(unread('unknown_call', 'a bridge withdrawal that differs from the deposit'));
    }
  });

  it('refuses a delivery of another asset than the one withdrawn', () => {
    expect(read(withArg(TO_BASE, 4, 0, member('arbitrum')))).toEqual(unread('unknown_call', 'a bridge delivering another asset'));
  });

  it('refuses a delivery to an address that isn’t the user’s, in each network’s encoding', () => {
    const otherStellar = `0x000000120000000000000000${'11'.repeat(32)}` as Hex;
    const cases: [string, Hex][] = [
      ['Base', OTHER_EVM],
      ['Base', ROUTER_WALLET],
      ['Arbitrum', OTHER_EVM],
      ['Arbitrum', sodaxHubWalletOf('arbitrum', EVM_USER) as Hex],
      ['Stellar', otherStellar],
      ['Solana', `0x${'22'.repeat(32)}`],
      ['Sui', `0x${'33'.repeat(32)}`],
    ];
    for (const [to, recipient] of cases) expect(read(withArg(bridge(to), 4, 1, recipient)), `${to} ${recipient}`).toEqual(unread('wrong_destination', 'a recipient that isn’t yours'));
    // The wrong length or form, on each.
    for (const [to, recipient, why] of [
      ['Base', `${EVM_USER}00`, 'a recipient of the wrong length'],
      ['Solana', `0x${'22'.repeat(20)}`, 'a recipient of the wrong length'],
      ['Sui', `0x${'33'.repeat(33)}`, 'a recipient of the wrong length'],
      ['Stellar', `0x${'00'.repeat(44)}`, 'a recipient of the wrong form'],
    ] as const) {
      expect(read(withArg(bridge(to), 4, 1, recipient as Hex)), `${to} ${recipient}`).toEqual(unread('wrong_destination', why));
    }
  });

  it('refuses delivery data', () => {
    for (const data of ['0x00', '0x01', `0x${'00'.repeat(32)}`] as Hex[]) expect(read(withArg(TO_BASE, 4, 3, data)), data).toEqual(unread('unknown_call', 'a bridge transfer carrying data'));
  });

  it('refuses a Stellar amount with dust (one unit of Stellar’s 7 decimals over or under the exact conversion)', () => {
    const exact = legsOf(TO_STELLAR.tx.data)[4]!.args[2] as bigint;
    expect(exact).toBe(20_000_010n);
    for (const dust of [exact + 1n, exact - 1n, exact + 9n]) expect(read(withArg(TO_STELLAR, 4, 2, dust)), `${dust}`).toEqual(unread('unknown_call', 'a bridge delivering a different amount'));
  });
});

describe('the shared vault-call check, called directly', () => {
  // It is exported for this reader, so it counts the calls itself rather than trusting the caller.
  const [list] = coreDecode(parseFunctionSignature('route((address,uint256,bytes)[])'), Buffer.from(TO_BASE.tx.data.slice(2), 'hex'));
  const items = list!.kind === 'array' ? list!.items : [];
  const src = { hubAsset: USDC, decimals: 6, network: 'sonic', vault: SODAX_BRIDGE_VAULTS[0]! };
  const check = (calls: typeof items) => bridgeReading(() => checkBridgeVaultCalls(calls, src, 5_000_000n, { wallets: WALLETS }, LISTING));
  it('reads exactly four calls, and refuses three, five or none', () => {
    expect(items.length).toBe(5);
    expect(check(items.slice(1))).toEqual({ symbol: 'USDC', amount: '5', toChain: 'Base', recipient: EVM_USER });
    for (const calls of [items.slice(2), items, [...items.slice(1), items[4]!], []]) expect(check(calls), `${calls.length} calls`).toEqual(unread('unknown_call', 'Sodax hub calls of an unexpected shape'));
  });
});

describe('two fields broken at once: the refusal is the first check’s (the order is held)', () => {
  // In the reader's order: call 1's wallets, then the shared vault calls' own order. Every pair is broken together, so
  // moving any check ahead of another changes the refusal and fails here.
  const BREAKS: readonly [string, (l: Leg[]) => Leg[], ReturnType<typeof unread>][] = [
    ['a pull from another address', (l) => ((l[0]!.args[0] = OTHER_EVM), l), unread('wrong_destination', OTHER_WALLET)],
    ['the approval on another contract', (l) => ((l[1]!.addr = OTHER_EVM), l), unread('unknown_call', 'a bridge call on another contract')],
    ['an approval to another spender', (l) => ((l[1]!.args[0] = OTHER_EVM), l), unread('unknown_call', 'a bridge approval that differs from the deposit')],
    ['a deposit of another asset', (l) => ((l[2]!.args[0] = USDT), l), unread('unknown_call', 'a bridge deposit that differs from the deposit')],
    ['a withdrawal one unit over', (l) => ((l[3]!.args[1] = (l[3]!.args[1] as bigint) + 1n), l), unread('unknown_call', 'a bridge withdrawal that differs from the deposit')],
    ['a delivery of another asset', (l) => ((l[4]!.args[0] = member('arbitrum')), l), unread('unknown_call', 'a bridge delivering another asset')],
    ['a delivery one unit over', (l) => ((l[4]!.args[2] = (l[4]!.args[2] as bigint) + 1n), l), unread('unknown_call', 'a bridge delivering a different amount')],
    ['delivery data', (l) => ((l[4]!.args[3] = '0x00'), l), unread('unknown_call', 'a bridge transfer carrying data')],
    ['a recipient that isn’t the user’s', (l) => ((l[4]!.args[1] = OTHER_EVM), l), unread('wrong_destination', 'a recipient that isn’t yours')],
  ];
  it('each alone gives its own refusal', () => {
    for (const [what, change, want] of BREAKS) expect(read(withLegs(TO_BASE, change)), what).toEqual(want);
  });
  it('each pair gives the earlier one’s', () => {
    for (let i = 0; i < BREAKS.length; i++) {
      for (let j = i + 1; j < BREAKS.length; j++) {
        const [a, first, want] = BREAKS[i]!;
        const [b, second] = BREAKS[j]!;
        expect(read(withLegs(TO_BASE, (l) => second(first(l)))), `${a} and ${b}`).toEqual(want);
      }
    }
  });
});

/** Every field of every call, mutated: its target and value, an address argument to another, a number by one, bytes changed. */
function fieldMutations(b: BuiltBridge): [string, Tx, boolean][] {
  const out: [string, Tx, boolean][] = [];
  legsOf(b.tx.data).forEach((leg, i) => {
    out.push([`call ${i + 1} target`, withLegs(b, (l) => ((l[i]!.addr = OTHER_EVM), l)), false]);
    out.push([`call ${i + 1} value`, withLegs(b, (l) => ((l[i]!.value = 1n), l)), false]);
    leg.args.forEach((v, j) => {
      const changed: Arg = typeof v === 'bigint' ? v + 1n : v.length === 42 ? OTHER_EVM : v === '0x' ? '0x00' : (`${v.slice(0, -2)}${v.endsWith('00') ? '01' : '00'}` as Hex);
      // Only the recipient may change and still read, and only in the popup's 'shown' mode (not a check).
      out.push([`call ${i + 1} argument ${j + 1}`, withArg(b, i, j, changed), i === 4 && j === 1]);
    });
  });
  return out;
}

describe('every field of every call, changed', () => {
  it('is refused in the vault’s mode; in the popup’s only the recipient may differ, and reads as it is', () => {
    let count = 0;
    for (const b of BUILT.bridges) {
      const want = read(txOf(b));
      for (const [what, tx, recipient] of fieldMutations(b)) {
        count++;
        expect(read(tx).kind, `${b.name}: ${what}`).toBe('unread');
        const shown = read(tx, { receivers: 'shown' });
        if (recipient) expect(shown.kind === 'bridge' && want.kind === 'bridge' ? { ...shown, bridge: { ...shown.bridge, recipient: want.bridge.recipient } } : shown, `${b.name}: ${what}`).toEqual(want);
        else expect(shown.kind, `${b.name}: ${what} (shown)`).toBe('unread');
      }
    }
    // Five calls × (target, value) and 3 + 2 + 2 + 2 + 4 arguments, for each of the five bridges.
    expect(count).toBe(5 * (10 + 13));
  });
});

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

describe('a one-byte change to a fixture', () => {
  // The whole signed transaction, every byte, two masks, from each fixture and from seeds one rule away from it (a
  // pull from another address, into the user's hub wallet, an approval to the router wallet, a withdrawal one unit
  // over, a byte of delivery data, value on a call). A seed is never read, and a change either isn't read (not
  // Sodax's, unread, or no transaction at all) or reads the fixture's own bridge, with every call decoding to the
  // fixture's own targets, values, functions and arguments. Only the network fee may differ, as the bytes say; with
  // 'shown' (not a check: the vault has read the same bytes first) the recipient is only read, so it may differ too.
  const SEEDS: readonly [string, (l: Leg[]) => Leg[]][] = [
    ['the fixture', (l) => l],
    ['a pull from another address', (l) => ((l[0]!.args[0] = OTHER_EVM), l)],
    ['a pull into the user’s hub wallet', (l) => ((l[0]!.args[1] = sodaxHubWalletOf('base', EVM_USER) as Hex), l)],
    ['an approval to the router wallet', (l) => ((l[1]!.args[0] = ROUTER_WALLET), l)],
    ['a withdrawal one unit over', (l) => ((l[3]!.args[1] = (l[3]!.args[1] as bigint) + 1n), l)],
    ['delivery data', (l) => ((l[4]!.args[3] = '0x00'), l)],
    ['value on the deposit', (l) => ((l[2]!.value = 1n), l)],
  ];
  const lower = (legs: Leg[], shown: boolean) => legs.map((l, i) => ({ ...l, addr: l.addr.toLowerCase(), args: l.args.map((a, j) => (shown && i === 4 && j === 1 ? 'recipient' : typeof a === 'string' ? a.toLowerCase() : a)) }));
  it('is never a different accepted reading', { timeout: 600_000 }, () => {
    let accepted = 0;
    for (const b of BUILT.bridges) {
      const want = read(txOf(b));
      expect(want.kind, b.name).toBe('bridge');
      if (want.kind !== 'bridge') continue;
      const first = legsOf(b.tx.data);
      for (const [seedName, change] of SEEDS) {
        const seed = subject(withLegs(b, change));
        if (seedName !== 'the fixture') for (const receivers of [{ wallets: WALLETS }, 'shown'] as const) expect(readSodaxSonicBridge(decodedOf(seed), EVM_USER, { ...OPTIONS, receivers }).kind, `${b.name}, ${seedName}`).toBe('unread');
        for (const [i, mask, bytes] of flips(seed.bytes, [0xff, 0x01])) {
          let tx: DecodedEvmTx;
          try {
            tx = decodedOf({ ...seed, bytes });
          } catch {
            continue;
          }
          for (const receivers of [{ wallets: WALLETS }, 'shown'] as const) {
            const got = readSodaxSonicBridge(tx, EVM_USER, { ...OPTIONS, receivers });
            if (got.kind !== 'bridge') continue;
            accepted++;
            const shown = receivers === 'shown';
            const at = `${b.name}, ${seedName}, byte ${i} mask ${mask}, ${shown ? 'shown' : 'wallets'}`;
            expect([tx.chainId, tx.to?.toLowerCase(), tx.value], at).toEqual([146n, SODAX_SONIC.walletRouter.toLowerCase(), 0n]);
            expect(lower(legsOf(tx.data as Hex), shown), at).toEqual(lower(first, shown));
            expect(got, at).toEqual({ ...want, maxFee: tx.maxFeeWei, bridge: { ...want.bridge, ...(shown ? { recipient: got.bridge.recipient } : {}) } });
          }
        }
      }
    }
    // The control: some changes (the gas fields, at least) are read.
    expect(accepted).toBeGreaterThan(0);
  });
});

describe('what the reading rests on (SODAX_SONIC_BRIDGE_READING)', () => {
  it('equals the upgrade watch’s records: the router, the code its wallets run, the vault and the hub asset manager', async () => {
    const { REVIEWED_PROGRAM_RECORD } = await import('../../../scripts/lib/reviewed-programs-record.ts');
    const record = (id: string) => REVIEWED_PROGRAM_RECORD.programs.find((p) => p.id === id);
    const { router, routerWallet, vault, hubAssetManager } = SODAX_SONIC_BRIDGE_READING;
    for (const p of [router, vault, hubAssetManager]) expect(record(p.code), p.code).toMatchObject({ kind: 'evm-proxy', network: 'sonic', proxy: p.proxy, implementation: p.implementation, implementationCodeHash: p.implementationCodeHash });
    expect(record(routerWallet.code)).toMatchObject({ kind: 'evm-pointed-code', network: 'sonic', holder: routerWallet.holder, slot: '0x0', implementation: routerWallet.implementation, implementationCodeHash: routerWallet.implementationCodeHash, upgradeOpcodes: [] });
    // Every record it names is watched.
    for (const id of SODAX_SONIC_BRIDGE_READING.records) expect(record(id), id).toBeDefined();
  });

  it('pins what the reader calls: the router’s derivation, the router, the vault, the hub asset manager, Sonic’s USDC', () => {
    const { router, routerWallet, vault, hubAssetManager } = SODAX_SONIC_BRIDGE_READING;
    expect({ code: router.code, proxy: router.proxy, implementation: router.implementation, implementationCodeHash: router.implementationCodeHash }).toEqual(SODAX_SONIC_ROUTER_READING);
    expect([router.proxy, routerWallet.holder]).toEqual([SODAX_SONIC.walletRouter.toLowerCase(), SODAX_SONIC.walletRouter.toLowerCase()]);
    expect([vault.proxy, hubAssetManager.proxy]).toEqual([SODAX.bridge.vault.toLowerCase(), SODAX.bridge.hubAssetManager.toLowerCase()]);
    // Sonic's USDC: the token list's, 6 decimals, not a hub asset of any other network's member.
    expect(SODAX_SONIC_TOKENS.tokens[SODAX_SONIC_USDC.address]).toEqual({ symbol: 'USDC', decimals: SODAX_SONIC_USDC.decimals });
    expect(SODAX_SONIC_USDC.decimals).toBe(6);
    expect(SODAX_USDC_VAULT_MEMBERS.some((m) => m.hubAsset.toLowerCase() === SODAX_SONIC_USDC.address.toLowerCase())).toBe(false);
  });

  it('names the Sonic records, the hub’s, the vault and every member’s, and every member network’s own: what each bridge to there names', () => {
    const records = new Set(SODAX_SONIC_BRIDGE_READING.records);
    for (const id of ['sodax-sonic-wallet-router', 'sodax-sonic-router-wallet', 'sodax-sonic-wallet-router-settings', 'sodax-hub-asset-manager', 'sodax-hub-asset-manager-settings', 'sodax-message-layer-sonic', 'sodax-message-validators-sonic', 'sodax-owner-safe-sonic', 'sodax-hub-manager', 'sodax-hub-manager-settings', 'sodax-hub-admin-key', 'sodax-hub-signers-key', 'sodax-usdc-vault', 'sodax-usdc-vault-settings']) expect(records.has(id), id).toBe(true);
    // Not the hub wallet or its factory: a bridge from Sonic runs from the router wallet.
    for (const id of ['sodax-hub-wallet', 'sodax-hub-wallet-factory', 'sodax-intents']) expect(records.has(id), id).toBe(false);
    // Every record of every reviewed bridge entry but the hub wallet's: each such entry's network may be delivered to.
    const bridgeCode = new Set(REVIEWED_PROGRAMS.filter((e) => e.reading === 'bridge').flatMap((e) => e.code));
    expect([...bridgeCode].filter((id) => !records.has(id)).sort()).toEqual(['sodax-hub-wallet', 'sodax-hub-wallet-factory']);
    // Each once.
    expect(records.size).toBe(SODAX_SONIC_BRIDGE_READING.records.length);
  });

  it('is frozen', () => {
    const r = SODAX_SONIC_BRIDGE_READING;
    expect([r, r.router, r.routerWallet, r.vault, r.hubAssetManager, r.records, SODAX_SONIC_USDC].every((x) => Object.isFrozen(x))).toBe(true);
    expect(r.date).toBe('2026-12-21');
  });
});

describe('nothing switches on', () => {
  it('no package entry exports the reader or the shared bridge check', async () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { exports: Record<string, string> };
    const paths = Object.values(pkg.exports).filter((p) => p.endsWith('.ts'));
    expect(paths.length).toBe(Object.keys(pkg.exports).length);
    expect(paths).toContain('./src/decode/index.ts');
    // One entry at a time: nothing here runs side by side.
    const entries: (readonly [string, object])[] = [];
    for (const p of paths) entries.push([p, (await import(new URL(`../${p.slice(2)}`, import.meta.url).href)) as object]);
    const names = ['readSodaxSonicBridge', 'SODAX_SONIC_USDC', 'checkBridgeVaultCalls', 'bridgeAddressOf', 'bridgeBytesOf', 'bridgeDecodeOr', 'bridgeReading', 'bridgeTokenOf', 'bridgeUintOf', 'bridgeUnknownCall', 'bridgeWrongDestination'];
    for (const [p, e] of entries) for (const name of names) expect(Object.hasOwn(e, name), `${p} ${name}`).toBe(false);
  });

  it('no source outside tests imports the reader but the staff mainnet demo', () => {
    const root = fileURLToPath(new URL('../../../', import.meta.url));
    const sources: string[] = [];
    const walk = (dir: string): void => {
      for (const name of readdirSync(dir)) {
        if (name === 'node_modules' || name === 'dist' || name === 'test' || name === 'tests' || name.startsWith('.')) continue;
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (/\.(?:ts|tsx|mts|js|mjs)$/u.test(name) && !/\.test\./u.test(name)) sources.push(path);
      }
    };
    for (const top of ['packages', 'apps', 'scripts']) walk(join(root, top));
    expect(sources.length).toBeGreaterThan(100);
    // The code without its comments: a comment that names the reader is not a caller.
    const code = (p: string): string => readFileSync(p, 'utf8').replace(/\/\*[\s\S]*?\*\//gu, '').replace(/^\s*\/\/.*$/gmu, '');
    const own = join(root, 'packages/core/src/sodax-sonic-bridge.ts');
    expect(sources).toContain(own);
    // An import of the module (static, dynamic or a re-export) or a use of the reader by name, anywhere but its own file.
    const importers = sources.filter((p) => p !== own && /(?:from\s*|import\s*\(\s*)['"][^'"]*sodax-sonic-bridge(?:\.[mc]?[jt]s)?['"]|readSodaxSonicBridge|checkBridgeVaultCalls/u.test(code(p))).map((p) => p.slice(root.length));
    // The shared check's own file defines it; the staff mainnet demo is the reader's one caller (behind its Sonic config).
    expect(importers.sort()).toEqual(['packages/core/src/mainnet-demo.ts', 'packages/core/src/sodax-deposit.ts']);
  });

  it('the demo without its Sonic config still refuses every one of these bridges on 146', () => {
    for (const b of BUILT.bridges) for (const recipients of [{ wallets: WALLETS }, 'shown'] as const) expect(assessMainnetDemo(subject(txOf(b)), Date.UTC(2026, 11, 21, 12), undefined, recipients).ok, b.name).toBe(false);
  });
});
