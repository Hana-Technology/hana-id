// @vitest-environment happy-dom
// The red line "This pays someone else, not you." on every Sodax swap and bridge that isn't the user's, the way a page's
// request really gets there: the REAL vault (test/vault/harness), its approval request, and the REAL window
// (startApprovePage) reading the bytes itself. Every network the mainnet demo signs on, a swap and a bridge, and every
// place in the call that can name a stranger. The requests are the SDK's own (core's fixtures), remade for the
// session's addresses and changed in one place each.
import { STELLAR_MAINNET_PASSPHRASE, checksumEvmAddress, parseSolanaAddress, solanaAddress } from '@hana-id/core';
import { sodaxHubWalletOf, sodaxSonicRouterWallet } from '@hana-id/core/mainnet-demo';
import type { PreviewRun, PreviewSource } from '@hana-id/core/evm-preview';
import { StrKey, xdr } from '@stellar/stellar-base';
import { type Hex, concatHex, decodeFunctionData, encodeAbiParameters, encodeFunctionData, parseAbi, parseAbiParameters } from 'viem';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import FROM_SONIC_BRIDGES from '../../../core/test/fixtures/sodax-sonic-bridge-sdk-built.json' with { type: 'json' };
import { SODAX_BRIDGE_VAULTS } from '../../../core/src/sodax-networks.ts';
import FROM_SONIC_SWAPS from '../../../core/test/fixtures/sodax-sonic-sdk-built.json' with { type: 'json' };
import TO_SONIC_BRIDGES from '../../../core/test/fixtures/sodax-sonic-bridges.json' with { type: 'json' };
import TO_SONIC_SWAPS from '../../../core/test/fixtures/sodax-sonic-payouts.json' with { type: 'json' };
import { type Captured, EVM_USER, type EvmTx, HUB_TRANSFER_ABI, type HubCall, type HubIntent, SDK_FIXTURES, type StellarCall, baseOuterWith, callsDataWith, depositOp, feeEntry, scArgs, swapDataWith } from '../../../core/test/sodax-subjects.ts';
import { OTHER as OTHER_STELLAR, USER, sorobanData, txBytes } from '../../../core/test/stellar-fixtures.ts';
import { startApprovePage } from '../../src/auth/approve-page.ts';
import type { HanaEnv } from '../../src/hana-env.ts';
import { FakeWindow as PageWin, asWindow, remoteWindow, resetDom } from './helpers.ts';
import { evmTx } from '../vault/chains.ts';
import { Browser, ENV, type FakeWindow, type Google, SOLANA_RPC, SOLANA_RPC_FALLBACK, SUI_GRAPHQL, SUI_GRAPHQL_FALLBACK, type Tab, answer, google, login, makeConfig, openApproval, readyTab, waitLauncher } from '../vault/harness.ts';

const NOW = Date.UTC(2026, 10, 10);
const RPC = (name: string) => Object.freeze({ rpc: `https://${name}-a.example`, rpcFallback: `https://${name}-b.example.net` });
const SONIC_OFF: HanaEnv = Object.freeze({ ...ENV, evmMainnetPreview: Object.freeze({ '8453': RPC('base') }) });
const SONIC_ON: HanaEnv = Object.freeze({ ...ENV, evmMainnetPreview: Object.freeze({ '8453': RPC('base'), '146': RPC('sonic') }) });

// ---- the strangers ----

const OTHER = checksumEvmAddress(Uint8Array.from(Buffer.from('ab'.repeat(20), 'hex'))) as Hex;
const PARTNER_FEE = checksumEvmAddress(Uint8Array.from(Buffer.from('fe'.repeat(20), 'hex'))) as Hex;
const HOOK = checksumEvmAddress(Uint8Array.from(Buffer.from('cd'.repeat(20), 'hex'))) as Hex;
const stellarBytes = (g: string): Hex => `0x000000120000000000000000${StrKey.decodeEd25519PublicKey(g).toString('hex')}`;

// ---- the requests ----

type Source = 'Base' | 'Arbitrum' | 'Stellar' | 'Sonic';
type Kind = 'swap' | 'bridge';
interface User {
  readonly evm: string;
  readonly stellar: string;
}
/** One change to an SDK request: the Sodax wallet credited, the swap's intent, the hub calls, or the whole `data`. */
interface Change {
  readonly to?: (u: User) => string;
  readonly intent?: (i: HubIntent, u: User) => Partial<HubIntent>;
  readonly calls?: (calls: HubCall[], u: User) => HubCall[];
  readonly data?: Hex;
}
const ROUTE = parseAbi(['function route((address addr, uint256 value, bytes data)[] calls)']);
const INTENT = parseAbi([
  'function createIntent((uint256 intentId, address creator, address inputToken, address outputToken, uint256 inputAmount, uint256 minOutputAmount, uint256 deadline, bool allowPartialFill, uint256 srcChain, uint256 dstChain, bytes srcAddress, bytes dstAddress, address solver, bytes data))',
]);
const TOKEN = parseAbi(['function transfer(address to, uint256 amount)', 'function transferFrom(address from, address to, uint256 amount)']);
const APPROVE = parseAbi(['function approve(address spender, uint256 amount)']);

const CHAIN_ID = { Base: 8453, Arbitrum: 42161, Sonic: 146 } as const;
const hubWallet = (from: Source, u: User): string =>
  from === 'Sonic' ? sodaxSonicRouterWallet(u.evm) : from === 'Stellar' ? sodaxHubWalletOf('stellar', u.stellar) : sodaxHubWalletOf(from === 'Base' ? 'base' : 'arbitrum', u.evm);
/** Another person's Sodax wallet, as the same SDK would make it for them on that network. */
const THEM: User = { evm: OTHER, stellar: OTHER_STELLAR };

/** `hex` of a fixture with its user's addresses (and Sodax wallets) replaced by the session's. */
function remade(hex: string, u: User): string {
  const them: User = { evm: EVM_USER, stellar: USER };
  const pairs = [[them.evm, u.evm], [stellarBytes(them.stellar), stellarBytes(u.stellar)], ...(['Base', 'Arbitrum', 'Stellar', 'Sonic'] as const).map((s) => [hubWallet(s, them), hubWallet(s, u)])] as [string, string][];
  return pairs.reduce((h, [a, b]) => h.replaceAll(a.slice(2).toLowerCase(), b.slice(2).toLowerCase()), hex.toLowerCase());
}

type Built = { readonly name: string; readonly fee?: string; readonly tx: unknown };
const named = (list: readonly unknown[], name: string): Captured => (list as readonly Built[]).find((x) => x.name === name && (x.fee === undefined || x.fee === 'none'))! as Captured;
const NAMES: Record<Kind, Record<Source, Captured>> = {
  swap: {
    Base: named(SDK_FIXTURES.swaps, 'Base USDC → Stellar XLM'),
    Arbitrum: named(SDK_FIXTURES.arbitrumSwaps, 'Arbitrum USDC → Base ETH'),
    Stellar: named(SDK_FIXTURES.swaps, 'Stellar USDC → Base ETH'),
    Sonic: named(FROM_SONIC_SWAPS.swaps, 'Sonic USDC → Arbitrum ETH'),
  },
  bridge: {
    Base: named(SDK_FIXTURES.bridges, 'Base USDC → Stellar USDC'),
    Arbitrum: named(SDK_FIXTURES.arbitrumBridges, 'Arbitrum USDC → Base USDC'),
    Stellar: named(SDK_FIXTURES.bridges, 'Stellar USDC → Base USDC'),
    Sonic: named(FROM_SONIC_BRIDGES.bridges, 'Sonic USDC → Base USDC'),
  },
};
const TO_SONIC: Record<Kind, Record<Exclude<Source, 'Sonic'>, Captured>> = {
  swap: { Base: named(TO_SONIC_SWAPS.evm, 'Base USDC → Sonic S'), Arbitrum: named(TO_SONIC_SWAPS.evm, 'Arbitrum USDC → Sonic S'), Stellar: named(TO_SONIC_SWAPS.stellar, 'Stellar USDC → Sonic S') },
  bridge: { Base: named(TO_SONIC_BRIDGES.evm, 'Base USDC → Sonic USDC (1000000)'), Arbitrum: named(TO_SONIC_BRIDGES.evm, 'Arbitrum USDC → Sonic USDC (1000000)'), Stellar: named(TO_SONIC_BRIDGES.stellar, 'Stellar USDC → Sonic USDC (10000000)') },
};

/** The fixture as a page's request for `u`, with `change`. */
function requestOf(from: Source, c: Captured, u: User, change: Change = {}): readonly [string, unknown] {
  const intent = (i: HubIntent): HubIntent => ({ ...i, ...change.intent?.(i, u) });
  const hubData = (data: Hex): Hex => {
    if (change.data !== undefined) return change.data;
    const swapped = change.intent ? swapDataWith(data, intent) : data;
    return change.calls ? callsDataWith(swapped, (calls) => change.calls!(calls, u)) : swapped;
  };
  if (from === 'Stellar') {
    const args = (c.tx as StellarCall).args.map((a) => Buffer.from(remade(Buffer.from(a, 'base64').toString('hex'), u), 'hex').toString('base64'));
    // The account argument holds the bare key: put in as an ScVal, not by its Sodax encoding.
    const [, token, amount, to, data] = scArgs({ ...(c.tx as StellarCall), args });
    const account = xdr.ScVal.scvAddress(xdr.ScAddress.scAddressTypeAccount(xdr.PublicKey.publicKeyTypeEd25519(StrKey.decodeEd25519PublicKey(u.stellar))));
    const bytes = (h: string): xdr.ScVal => xdr.ScVal.scvBytes(Buffer.from(h.replace(/^0x/u, ''), 'hex'));
    const op = depositOp([account, token!, amount!, change.to ? bytes(change.to(u)) : to!, bytes(hubData(`0x${Buffer.from(data!.bytes()).toString('hex')}`))]);
    return ['stellar_signTransaction', { xdr: Buffer.from(txBytes([op], { source: u.stellar, soroban: sorobanData(), fee: '100000' })).toString('base64'), networkPassphrase: STELLAR_MAINNET_PASSPHRASE }];
  }
  const fixture = c.tx as EvmTx;
  let tx: EvmTx = { ...fixture, data: remade(fixture.data, u) as Hex };
  if (from !== 'Sonic') tx = baseOuterWith({ ...c, tx }, (o) => ({ ...o, to: (change.to?.(u) as Hex | undefined) ?? o.to, data: hubData(o.data) }));
  else if (change.intent) tx = { ...tx, data: encodeFunctionData({ abi: INTENT, functionName: 'createIntent', args: [intent(decodeFunctionData({ abi: INTENT, data: tx.data }).args[0] as HubIntent)] }) };
  else if (change.calls) {
    const calls = (decodeFunctionData({ abi: ROUTE, data: tx.data }).args[0] as readonly { addr: Hex; value: bigint; data: Hex }[]).map((x) => [x.addr, x.value, x.data] as const);
    tx = { ...tx, data: encodeFunctionData({ abi: ROUTE, functionName: 'route', args: [change.calls(calls, u).map(([addr, value, data]) => ({ addr, value, data }))] }) };
  }
  return ['eth_signTransaction', { tx: evmTx({ chainId: `0x${CHAIN_ID[from].toString(16)}`, to: tx.to, value: `0x${BigInt(tx.value).toString(16)}`, data: tx.data, gas: '0x7a120' }) }];
}

// ---- the changes ----

/** The stranger where `c` pays out. */
const theirs = (c: Captured): string => (/→ Stellar/u.test(c.name) ? OTHER_STELLAR : OTHER);
const theirBytes = (c: Captured): Hex => (/→ Stellar/u.test(c.name) ? stellarBytes(OTHER_STELLAR) : OTHER);
/** A bridge's last call, delivering to `to`: the hub's asset manager for another network, the token itself on Sonic. */
const deliverTo = (c: Captured) => (calls: HubCall[]): HubCall[] => {
  const [target, value, data] = calls.at(-1)!;
  if (/→ Sonic/u.test(c.name)) return [...calls.slice(0, -1), [target, value, encodeFunctionData({ abi: TOKEN, functionName: 'transfer', args: [OTHER, decodeFunctionData({ abi: TOKEN, data }).args.at(-1) as bigint] })]];
  const [token, , amount, extra] = decodeFunctionData({ abi: HUB_TRANSFER_ABI, data }).args;
  return [...calls.slice(0, -1), [target, value, encodeFunctionData({ abi: HUB_TRANSFER_ABI, functionName: 'transfer', args: [token, theirBytes(c), amount, extra] })]];
};
const paysOther = (kind: Kind, c: Captured): Change => (kind === 'swap' ? { intent: () => ({ dstAddress: theirBytes(c) }) } : { calls: deliverTo(c) });
/** The SDK's delivery data for its hooks: one address. */
const delivery = (to: string): Hex => concatHex(['0x03', encodeAbiParameters(parseAbiParameters('address'), [to as Hex])]);
const listed = (...entries: { dataType: number; data: Hex }[]): Hex => concatHex(['0x00', encodeAbiParameters(parseAbiParameters('((uint8 dataType, bytes data)[] data)'), [{ data: entries }])]);
/** The SDK's partner fee on a bridge: the vault's token (18 decimals) sent to the partner, after the deposit into it. */
const bridgeFee = (from: Source, share: bigint) => (calls: HubCall[]): HubCall[] => {
  const at = calls.length - 2;
  const whole = 10n ** 18n * (from === 'Sonic' ? 5n : 1n);
  return [...calls.slice(0, at), [calls[at]![0], 0n, encodeFunctionData({ abi: TOKEN, functionName: 'transfer', args: [PARTNER_FEE, (whole * share) / 100n] })], ...calls.slice(at)];
};
/** The same as the SDK builds it: the withdrawal is the rest, and what is delivered is that in whole units, rounded down. */
const bridgeFeeTaken = (c: Captured, from: Source, fee18: bigint, to: Hex = PARTNER_FEE) => (calls: HubCall[]): HubCall[] => {
  const [withdraw, pay] = calls.slice(-2) as [HubCall, HubCall];
  const vault = parseAbi(['function withdraw(address asset, uint256 amount)']);
  const [asset, all] = decodeFunctionData({ abi: vault, data: withdraw[2] }).args;
  const rest = all - fee18;
  const down = (whole: bigint): bigint => rest / (all / whole);
  const paid: Hex = /→ Sonic/u.test(c.name)
    ? (([user, whole]) => encodeFunctionData({ abi: TOKEN, functionName: 'transfer', args: [user as Hex, down(whole as bigint)] }))(decodeFunctionData({ abi: TOKEN, data: pay[2] }).args)
    : (([token, user, whole, extra]) => encodeFunctionData({ abi: HUB_TRANSFER_ABI, functionName: 'transfer', args: [token, user, down(whole), extra] }))(decodeFunctionData({ abi: HUB_TRANSFER_ABI, data: pay[2] }).args);
  return [...calls.slice(0, -2), sendVault(withdraw[0], to, fee18), [withdraw[0], 0n, encodeFunctionData({ abi: vault, functionName: 'withdraw', args: [asset, rest] })], [pay[0], 0n, paid]];
};
/** `spender` let take `token` on the hub, and called with `data`. */
const letTake = (token: Hex, spender: Hex, data: Hex): HubCall[] => [
  [token, 0n, encodeFunctionData({ abi: APPROVE, functionName: 'approve', args: [spender, 1_000_000n] })],
  [spender, 0n, data],
];
/** All a bridge of these fixtures moves, in the vault's token. */
const WHOLE = (from: Source): bigint => 10n ** 18n * (from === 'Sonic' ? 5n : 1n);
const sendVault = (vault: Hex, to: Hex, amount: bigint): HubCall => [vault, 0n, encodeFunctionData({ abi: TOKEN, functionName: 'transfer', args: [to, amount] })];
const swapFee = (share: bigint): Change => ({ intent: (i) => ({ inputAmount: i.inputAmount - (i.inputAmount * share) / 100n, data: feeEntry((i.inputAmount * share) / 100n, PARTNER_FEE) }) });

/** What the window must say: the red line with this whole address, the red "can't check" line, the amber fee line, or none. */
type Line = { readonly someoneElse: string } | { readonly fee: string } | 'can’t check' | 'none';
interface Case {
  readonly name: string;
  readonly from: Source;
  readonly c: Captured;
  readonly change: Change;
  readonly line: Line;
  /** The row for what comes out: "They get" beside a stranger the window can name in a call it reads, "You get", or none. */
  readonly out: 'They get' | 'You get' | null;
  readonly sonic: boolean;
}

const SOURCES: readonly Source[] = ['Base', 'Arbitrum', 'Stellar', 'Sonic'];
const SPOKES = ['Base', 'Arbitrum', 'Stellar'] as const;
const KINDS: readonly Kind[] = ['swap', 'bridge'];

const CASES: Case[] = [];
const add = (name: string, from: Source, c: Captured, change: Change, line: Line, out: Case['out'] = null, sonic = true): void => void CASES.push({ name: `${c.name}, ${name}`, from, c, change, line, out, sonic });

for (const from of SOURCES) {
  for (const kind of KINDS) {
    const c = NAMES[kind][from];
    const paid: Line = { someoneElse: theirs(c) };
    add(`${kind} to a stranger’s address`, from, c, paysOther(kind, c), paid, 'They get');
    const their = checksumEvmAddress(Uint8Array.from(Buffer.from(hubWallet(from, THEM).slice(2), 'hex')));
    // From Sonic there is no deposit: a bridge's pull goes to a Sodax wallet, a swap only names one as its creator.
    if (from !== 'Sonic') add(`${kind} from a stranger’s Sodax wallet`, from, c, { to: () => their }, { someoneElse: their });
    else if (kind === 'bridge')
      add(`${kind} from a stranger’s Sodax wallet`, from, c, { calls: (calls, u) => [[calls[0]![0], 0n, encodeFunctionData({ abi: TOKEN, functionName: 'transferFrom', args: [u.evm as Hex, their as Hex, 5_000_000n] })], ...calls.slice(1)] }, { someoneElse: their });
    if (kind === 'swap') {
      add('a stranger’s Sodax wallet as its creator', from, c, { intent: () => ({ creator: their as Hex }) }, { someoneElse: their });
      add('a stranger as its refund address', from, c, { intent: () => ({ srcAddress: from === 'Stellar' ? stellarBytes(OTHER_STELLAR) : OTHER }) }, { someoneElse: from === 'Stellar' ? OTHER_STELLAR : OTHER });
      add('a small partner fee, the rest to the user', from, c, { intent: (i) => ({ inputAmount: (i.inputAmount * 999n) / 1000n, data: feeEntry(i.inputAmount / 1000n, PARTNER_FEE) }) }, 'none', 'You get');
      add('a partner fee of 49%', from, c, swapFee(49n), { fee: '49' }, 'You get');
      add('a partner fee of 60%', from, c, swapFee(60n), { someoneElse: PARTNER_FEE });
      // Up to all of it: then the swap itself is of nothing.
      const feeTo = (share: bigint, to: (u: User) => string): Change => ({ intent: (i, u) => ({ inputAmount: i.inputAmount - (i.inputAmount * share) / 100n, data: feeEntry((i.inputAmount * share) / 100n, to(u)) }) });
      add('a partner fee of 99%', from, c, feeTo(99n, () => PARTNER_FEE), { someoneElse: PARTNER_FEE });
      add('a partner fee of 100%', from, c, feeTo(100n, () => PARTNER_FEE), { someoneElse: PARTNER_FEE });
      add('a fee of 99% to the user’s own Sodax wallet', from, c, feeTo(99n, (u) => hubWallet(from, u)), { fee: '99' }, 'You get');
      add('a fee of 100% to the user’s own Sodax wallet', from, c, feeTo(100n, (u) => hubWallet(from, u)), 'can’t check');
      add('a swap of nothing, with no fee', from, c, { intent: () => ({ inputAmount: 0n }) }, 'can’t check');
      add('two fees of 40% in one list', from, c, { intent: (i) => ({ inputAmount: i.inputAmount / 5n, data: listed(...[HOOK, PARTNER_FEE].map((to, n) => ({ dataType: 1, data: `0x${feeEntry((i.inputAmount * 2n) / 5n + BigInt(n), to).slice(4)}` as Hex }))) }) }, { someoneElse: PARTNER_FEE });
      add('a stranger’s address written as 32 bytes', from, c, { intent: () => ({ dstChain: 30n, dstAddress: concatHex([`0x${'00'.repeat(12)}`, OTHER]) }) }, { someoneElse: OTHER });
      add('the user’s own address written as 32 bytes', from, c, { intent: (_i, u) => ({ dstChain: 30n, dstAddress: concatHex([`0x${'00'.repeat(12)}`, u.evm as Hex]) }) }, 'can’t check');
      add('a Stellar contract’s address', from, c, { intent: () => ({ dstChain: 27n, dstAddress: `0x0000001200000001${'ab'.repeat(32)}` }) }, { someoneElse: StrKey.encodeContract(Buffer.alloc(32, 0xab)) });
      add('a network Journear doesn’t list', from, c, { intent: () => ({ dstChain: 9999n, dstAddress: OTHER }) }, 'can’t check');
      add('a delivery hook naming a stranger', from, c, { intent: () => ({ data: delivery(OTHER) }) }, /→ Stellar/u.test(c.name) ? 'can’t check' : { someoneElse: OTHER });
      add('paid to a hook’s contract, for the user', from, c, { intent: (_i, u) => ({ dstAddress: /→ Stellar/u.test(c.name) ? stellarBytes(OTHER_STELLAR) : HOOK, data: delivery(u.evm) }) }, { someoneElse: /→ Stellar/u.test(c.name) ? OTHER_STELLAR : HOOK });
      add('delivery data nobody can read, to the user', from, c, { intent: () => ({ data: '0x031234' }) }, 'can’t check');
    } else {
      add('a partner fee of 1%, the rest to the user', from, c, { calls: bridgeFeeTaken(c, from, WHOLE(from) / 100n) }, 'none', 'You get');
      add('a partner fee of 49%', from, c, { calls: bridgeFeeTaken(c, from, (WHOLE(from) * 49n) / 100n) }, { fee: '49' }, 'You get');
      add('a partner fee of 1% that the payout ignores', from, c, { calls: bridgeFee(from, 1n) }, 'can’t check');
      add('a partner fee of half', from, c, { calls: bridgeFeeTaken(c, from, WHOLE(from) / 2n) }, { someoneElse: PARTNER_FEE });
      add('two fees of 1%', from, c, { calls: (calls) => [...calls.slice(0, -2), sendVault(calls.at(-2)![0], PARTNER_FEE, WHOLE(from) / 100n), ...bridgeFeeTaken(c, from, WHOLE(from) / 100n)(calls).slice(-3)] }, 'can’t check');
      add('a partner fee of 1% and a stranger’s address', from, c, { calls: (calls) => deliverTo(c)(bridgeFeeTaken(c, from, WHOLE(from) / 100n)(calls)) }, paid, 'They get');
      add('three transfers of 33% to one stranger', from, c, { calls: (calls) => [...calls.slice(0, -2), ...[0, 1, 2].map(() => sendVault(calls.at(-2)![0], PARTNER_FEE, (WHOLE(from) * 33n) / 100n)), ...calls.slice(-2)] }, { someoneElse: PARTNER_FEE });
      add('three transfers of 33% to three strangers, the most to one', from, c, { calls: (calls) => [...calls.slice(0, -2), ...[HOOK, PARTNER_FEE, OTHER].map((to) => sendVault(calls.at(-2)![0], to, (WHOLE(from) * (to === PARTNER_FEE ? 34n : 33n)) / 100n)), ...calls.slice(-2)] }, { someoneElse: PARTNER_FEE });
      add('two transfers of 24%, the rest unread', from, c, { calls: (calls) => [...calls.slice(0, -2), ...[0, 1].map(() => sendVault(calls.at(-2)![0], PARTNER_FEE, (WHOLE(from) * 24n) / 100n)), ...calls.slice(-2)] }, 'can’t check');
      add('60% back to the user’s own Sodax wallet', from, c, { calls: (calls, u) => [...calls.slice(0, -2), sendVault(calls.at(-2)![0], hubWallet(from, u) as Hex, (WHOLE(from) * 60n) / 100n), ...calls.slice(-2)] }, 'can’t check');
      add('a stranger let take the token on Sonic', from, c, { calls: (calls) => [...calls, [calls[0]![0], 0n, encodeFunctionData({ abi: APPROVE, functionName: 'approve', args: [OTHER, 1_000_000n] })]] }, { someoneElse: OTHER });
      // One that isn't called is named; a call to it, even an empty one, takes the name away but never the red line.
      for (const [call, data] of [['with an empty call', '0x'], ['with a call', '0x12345678']] as const)
        for (const [where, put] of Object.entries({ first: (calls: HubCall[], more: HubCall[]) => [...more, ...calls], 'before the payout': (calls: HubCall[], more: HubCall[]) => [...calls.slice(0, -1), ...more, calls.at(-1)!], last: (calls: HubCall[], more: HubCall[]) => [...calls, ...more] }))
          add(`a contract let take the token, and called ${call}, ${where}`, from, c, { calls: (calls) => put(calls, letTake(calls[0]![0], HOOK, data)) }, 'can’t check');
      add('S sent to a stranger on Sonic', from, c, { calls: (calls) => [...calls, [OTHER, 1n, '0x']] }, { someoneElse: OTHER });
      add('a partner fee of 60%', from, c, { calls: bridgeFee(from, 60n) }, { someoneElse: PARTNER_FEE });
    }
    // Two things wrong: the line that names who gets the money wins over the softer one.
    if (kind === 'swap') {
      for (const [odd, wrong] of Object.entries({ 'no deadline': { deadline: 0n }, 'an unlisted token out': { outputToken: HOOK }, 'a named solver': { solver: HOOK }, 'delivery data nobody can read': { data: '0x031234' as Hex } }))
        add(`${odd} and a stranger’s address`, from, c, { intent: () => ({ ...wrong, dstAddress: theirBytes(c) }) }, paid);
      add('a small fee beside unreadable data in a list, and a stranger’s address', from, c, { intent: (i) => ({ inputAmount: i.inputAmount - 1_000n, dstAddress: theirBytes(c), data: listed({ dataType: 1, data: `0x${feeEntry(1_000n, PARTNER_FEE).slice(4)}` }, { dataType: 3, data: '0x1234' }) }) }, paid);
      add('an unlisted token out, to the user', from, c, { intent: () => ({ outputToken: HOOK }) }, 'can’t check');
    } else {
      add('one call too many and a stranger’s address', from, c, { calls: (calls) => [...deliverTo(c)(calls), calls[1]!] }, paid);
      add('one call too many, to the user', from, c, { calls: (calls) => [...calls, calls[1]!] }, 'can’t check');
    }
    add(`${kind} to the user (nothing odd)`, from, c, {}, 'none', 'You get');
  }
}
for (const from of SPOKES) {
  const c = NAMES.swap[from];
  const their = hubWallet(from, THEM);
  add('a deposit into a stranger’s Sodax wallet written as 32 bytes', from, c, { to: () => `0x${'00'.repeat(12)}${their.slice(2)}` }, { someoneElse: their });
  add('a plain deposit into a stranger’s Sodax wallet', from, c, { to: () => their, data: '0x' }, { someoneElse: their });
  add('calls nobody can read, from a stranger’s Sodax wallet', from, c, { to: () => their, data: '0x1234' }, { someoneElse: their });
  add('a plain deposit into the user’s own', from, c, { data: '0x' }, 'can’t check');
  // The same beside a swap, and in place of it (the list as long as an ordinary swap's).
  add('a stranger let take the token beside a swap', from, c, { calls: (calls) => [...calls, letTake(calls[0]![0], OTHER, '0x')[0]!] }, { someoneElse: OTHER });
  for (const data of ['0x', '0x12345678'] as const) {
    add(`a contract let take the token beside a swap, and called with ${data}`, from, c, { calls: (calls) => [...calls, ...letTake(calls[0]![0], HOOK, data)] }, 'can’t check');
    add(`a contract let take the token instead of a swap, and called with ${data}`, from, c, { calls: (calls) => letTake(calls[0]![0], HOOK, data) }, 'can’t check');
  }
  add('calls nobody can read', from, c, { data: '0x1234' }, 'can’t check');
  for (const kind of KINDS) {
    const s = TO_SONIC[kind][from];
    for (const sonic of [true, false]) {
      const off = sonic ? '' : ', Sonic off';
      add(`${kind} to a stranger on Sonic${off}`, from, s, paysOther(kind, s), { someoneElse: OTHER }, sonic ? 'They get' : null, sonic);
      if (kind === 'swap') add(`${kind} to a stranger’s Sodax wallet on Sonic${off}`, from, s, { intent: () => ({ dstAddress: their as Hex }) }, { someoneElse: their }, sonic ? 'They get' : null, sonic);
      if (kind === 'swap')
        for (const [whose, of] of [['', from], [' for Sonic', 'Sonic']] as const) add(`swap to the user’s own Sodax wallet${whose} on Sonic${off}`, from, s, { intent: (_i, u) => ({ dstAddress: hubWallet(of, u) as Hex }) }, 'can’t check', null, sonic);
      else if (sonic) add('a partner fee of 1%, the rest to the user', from, s, { calls: bridgeFeeTaken(s, from, WHOLE(from) / 100n) }, 'none', 'You get');
      add(`${kind} to the user on Sonic${off}`, from, s, {}, sonic ? 'none' : 'can’t check', sonic ? 'You get' : null, sonic);
    }
  }
}

// ---- the vault and the window ----

let g: Google;
const tabs: Tab[] = [];
beforeAll(async () => {
  g = await google();
});
let stop: (() => void) | null = null;
afterEach(() => {
  stop?.();
  stop = null;
  for (const t of tabs.splice(0)) {
    t.close();
    t.browser.timers.dispose();
  }
});

async function session(env: HanaEnv): Promise<{ t: Tab; user: User }> {
  const browser = new Browser();
  browser.backend.serverNow = () => NOW;
  browser.backend.app = { ...browser.backend.app, mainnetDemo: true };
  const t = await readyTab(browser, { googleJwk: g.jwk, config: makeConfig({ serverTimeMs: NOW }), env, sdk: '0.10.0' });
  tabs.push(t);
  const { reply } = await login(t, g, { iat: Math.floor(NOW / 1000), exp: Math.floor(NOW / 1000) + 3600 });
  if (!reply.result) throw new Error(`login failed: ${JSON.stringify(reply.error)}`);
  return { t, user: (reply.result as { addresses: User }).addresses };
}

const UNAVAILABLE: PreviewRun = { kind: 'unavailable', why: 'network' };
const scripted = (run: PreviewRun): PreviewSource => ({ name: 'scripted', run: () => Promise.resolve(run) });

/** The real window on the vault's popup, showing the vault's own message. */
async function openWindow(popup: FakeWindow, env: HanaEnv, run: PreviewRun): Promise<void> {
  stop?.();
  resetDom();
  const win = new PageWin('/approve');
  const vaultSide = remoteWindow();
  win.opener = asWindow(vaultSide);
  const page = startApprovePage({ win, env, isGesture: () => true, now: () => NOW, fetch: () => Promise.reject(new Error('no network in this test')), mainnetPreviewSource: () => scripted(run) });
  stop = () => page.stop();
  win.dispatch('focus');
  for (const p of popup.posted) win.message(p.message, ENV.vaultOrigin, vaultSide);
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

const inView = (selector: string): Element[] => [...document.querySelectorAll(selector)].filter((e) => !e.closest('details') && !e.closest('header') && !e.closest('[hidden]'));
/** The red and amber boxes in view, outside the test run's own slot. */
const red = (): string[] => inView('.jp-alert, .risk-box').filter((e) => !e.closest('.preview-slot') && !e.parentElement?.closest('.jp-alert, .risk-box')).map((e) => e.textContent ?? '');
const card = (): string => inView('.moves').map((e) => e.textContent ?? '').join('');
const slot = (): string => inView('.preview-slot').map((e) => e.textContent ?? '').join('');

function checkWindow(c: Case): void {
  const lines = red();
  if (c.line === 'none') expect(lines).toEqual([]);
  else {
    expect(lines).toHaveLength(1);
    if (c.line === 'can’t check') expect(lines[0]).toContain('Journear can’t check what this does.');
    else if ('fee' in c.line) expect(lines[0]).toBe(`The fee is ${c.line.fee}% of what you send.`);
    else {
      expect(lines[0]).toMatch(/^This pays someone else, not you\. It goes to /u);
      // The box writes a long address out whole, in its own row.
      expect(lines[0]!.endsWith(`To${c.line.someoneElse}`), lines[0]).toBe(true);
    }
  }
  expect(card()).toContain('You send');
  for (const row of ['You get', 'They get'] as const) expect(card().includes(row), row).toBe(c.out === row);
  // What the case is for: money that isn't known to be the user's is never shown as theirs, nor without a line.
  if (c.line === 'can’t check' || (typeof c.line === 'object' && 'someoneElse' in c.line)) expect(card()).not.toContain('You get');
}

/** Sends the request through the vault, hands its popup to `look`, then rejects it. */
async function through(c: Case, look: (popup: FakeWindow, env: HanaEnv) => Promise<void>): Promise<void> {
  const env = c.sonic ? SONIC_ON : SONIC_OFF;
  const { t, user } = await session(env);
  const [method, params] = requestOf(c.from, c.c, user, c.change);
  const reply = t.request(method, params);
  await Promise.race([waitLauncher(t, 'Review in Journear Passport'), reply.then((r) => Promise.reject(new Error(`refused: ${JSON.stringify(r.error)}`)))]);
  const popup = openApproval(t);
  const m = await popup.next('hana:approve-request');
  try {
    await look(popup, env);
  } finally {
    answer(t, popup, m, false);
    await reply;
  }
}

describe('a Sodax swap or bridge that isn’t the user’s: the window says so', () => {
  it.each(CASES.map((c) => [c.name, c] as const))('%s', async (_name, c) => {
    await through(c, async (popup, env) => {
      await openWindow(popup, env, UNAVAILABLE);
      checkWindow(c);
    });
  });

  // The window is told every address of the user's on Solana and Sui, whichever the call names first.
  it.each([
    ['the user’s own Sui address, then a stranger on Solana', 'sui'],
    ['the user’s own Solana address, then a stranger on Sui', 'solana'],
  ] as const)('%s: the stranger is named', async (_name, mine) => {
    const env: HanaEnv = Object.freeze({
      ...SONIC_ON,
      solana: { network: 'devnet' as const, rpc: SOLANA_RPC, rpcFallback: SOLANA_RPC_FALLBACK },
      sui: { network: 'testnet' as const, graphql: SUI_GRAPHQL, graphqlFallback: SUI_GRAPHQL_FALLBACK },
    });
    const { t, user } = await session(env);
    const own = user as User & { solana: string; sui: string };
    const theirs = mine === 'sui' ? 'solana' : 'sui';
    const asset = (network: string): Hex => SODAX_BRIDGE_VAULTS.flatMap((v) => v.members).find((m) => m.network === network)!.hubAsset as Hex;
    const bytes = { sui: own.sui as Hex, solana: `0x${Buffer.from(parseSolanaAddress(own.solana)).toString('hex')}` as Hex };
    const pay = (to: Hex, network: string, amount: bigint) => (calls: HubCall[]): HubCall => [calls.at(-1)![0], 0n, encodeFunctionData({ abi: HUB_TRANSFER_ABI, functionName: 'transfer', args: [asset(network), to, amount, '0x'] })];
    const stranger = `0x${'07'.repeat(32)}` as Hex;
    const [method, params] = requestOf('Base', NAMES.bridge.Base, user, { calls: (calls) => [pay(bytes[mine], mine, 1n)(calls), pay(stranger, theirs, 1_000_000n)(calls)] });
    const reply = t.request(method, params);
    await waitLauncher(t, 'Review in Journear Passport');
    const popup = openApproval(t, { takes: true });
    const m = await popup.next('hana:approve-request');
    expect(m.ownAddresses).toEqual({ evm: own.evm, stellar: own.stellar, solana: own.solana, sui: own.sui });
    await openWindow(popup, env, UNAVAILABLE);
    expect(red()).toHaveLength(1);
    expect(red()[0]!.endsWith(`To${theirs === 'sui' ? stranger : solanaAddress(Buffer.from(stranger.slice(2), 'hex'))}`), red()[0]).toBe(true);
    answer(t, popup, m, false);
    await reply;
  });

  // Whatever the test run finds, and with the reject-first build too, the line stays as it is, once.
  describe('no test run and no other display rule takes the line away', () => {
    const SPENT = { Base: { address: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', amount: 1_000_000n }, Sonic: { address: '0x29219dd400f2Bf60E5a23d13Be72B486D4038894', amount: 5_000_000n } } as const;
    const ran = (from: 'Base' | 'Sonic', out: bigint): PreviewRun => ({
      kind: 'ok',
      baseBlock: 1000n,
      gasUsed: 21_000n,
      feePaidWei: 42_000n,
      deltas: [
        { asset: { kind: 'native' }, before: 10n ** 18n, after: 10n ** 18n - 42_000n },
        { asset: { kind: 'erc20', token: SPENT[from].address }, before: 50_000_000n, after: 50_000_000n - out },
      ],
      permissions: [],
      items: [],
      counts: [],
    });
    const RUNS = (from: 'Base' | 'Sonic'): Record<string, PreviewRun> => ({
      'it couldn’t run': UNAVAILABLE,
      'it takes exactly what the request says': ran(from, SPENT[from].amount),
      'it takes more': ran(from, SPENT[from].amount + 1n),
      'it takes nothing': ran(from, 0n),
      'the money comes back to the user': ran(from, -SPENT[from].amount),
      'it would fail': { kind: 'reverted', baseBlock: 1000n, why: 'insufficient_funds' },
    });
    const strangers = CASES.filter((c) => (c.from === 'Base' || c.from === 'Sonic') && typeof c.line === 'object' && 'someoneElse' in c.line);

    it.each(strangers.map((c) => [c.name, c] as const))('%s', async (_name, c) => {
      await through(c, async (popup, env) => {
        for (const rejectFirst of [false, true])
          for (const [name, run] of Object.entries(RUNS(c.from as 'Base' | 'Sonic'))) {
            await openWindow(popup, { ...env, ...(rejectFirst ? { rejectMainOnRed: true as const } : {}) }, run);
            try {
              checkWindow(c);
              expect(slot()).not.toMatch(/You get|You receive/u);
              if (name === 'it takes more') expect(slot()).toContain('more leaving your account');
            } catch (e) {
              throw new Error(`${name}${rejectFirst ? ', reject first' : ''}: ${(e as Error).message}`);
            }
          }
      });
    });
  });

  it('from Sonic with Sonic off: refused before any window', async () => {
    const { t, user } = await session(SONIC_OFF);
    for (const kind of KINDS) {
      const [method, params] = requestOf('Sonic', NAMES[kind].Sonic, user, paysOther(kind, NAMES[kind].Sonic));
      expect((await t.request(method, params)).error, kind).toMatchObject({ code: 4100, data: { reason: 'mainnet_not_allowed' } });
    }
    expect(t.opened.filter((w) => w.url.endsWith('/approve'))).toHaveLength(0);
  });
});
