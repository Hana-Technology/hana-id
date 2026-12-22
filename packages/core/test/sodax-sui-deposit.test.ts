// The Sodax Sui deposit reader (piece M5b, readSodaxSuiDeposit). Two fixture sets:
// - sodax-sui-deposits.json: real Sui mainnet deposits (capture-sodax-sui-deposits.mjs, two providers, public chain
//   data): three SUI, one bnUSD with a merge, all to the reviewed package (version 11), and one to version 9. They pay
//   out where the demo doesn't list, or carry a partner fee: they pin the shape and the binding, and read as refusals;
//   - sodax-sui-sdk-built.json: BUILT BY @sodax/sdk, NEVER SIGNED OR SENT (capture-sodax-sui-sdk.mjs), for a made-up
//   user: the readings no real deposit has yet (swaps and bridges to listed networks, the whole-coin shape).
// Then the M5 plan's hostile tests (section 5, the envelope and the binding), each a mutation of a passing fixture with
// its exact refusal, and a one-byte mutation fuzz: every byte, XORed with a seeded sample of values, either reads the
// same deposit or isn't read.
import { bcs } from '@mysten/sui/bcs';
import { type Hex, decodeAbiParameters } from 'viem';
import { describe, expect, it } from 'vitest';
import { parseSuiAddress } from '../src/addresses.ts';
import { base64Decode, toHex } from '../src/bytes.ts';
import { MAINNET_DEMO } from '../src/mainnet-demo.ts';
import { SODAX, type SodaxReceivers, type SodaxSuiReadOptions, readSodaxDeposit, readSodaxSuiDeposit, sodaxHubWallet, sodaxHubWalletOf, sodaxNetworkById } from '../src/sodax-deposit.ts';
import type { SodaxSuiNetwork } from '../src/sodax-networks.ts';
import { SUI_MAINNET_CHAIN_IDENTIFIER, SUI_MAX_TRANSACTION_BYTES, SUI_TESTNET_CHAIN_IDENTIFIER, type SuiCallArg, type SuiTransactionData, decodeSuiTransactionData, suiTransactionDigest } from '../src/sui/codec.ts';
import REAL from './fixtures/sodax-sui-deposits.json' with { type: 'json' };
import BUILT from './fixtures/sodax-sui-sdk-built.json' with { type: 'json' };
import { type HubIntent, callsDataWith, feeEntry, swapDataWith } from './sodax-subjects.ts';

const SUI = sodaxNetworkById('sui') as SodaxSuiNetwork;
const USER = BUILT.user;
const NOW_MS = (Number(BUILT.deadline) - 600) * 1000;
const WALLETS = { evm: BUILT.evmUser, stellar: BUILT.stellarUser, sui: USER };
const OPTIONS: SodaxSuiReadOptions = { listing: MAINNET_DEMO, receivers: { wallets: WALLETS }, nowMs: NOW_MS };
const OTHER_SUI = `0x${'ab'.repeat(32)}`;
const USDC = '0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC';
/** Sui's USDC hub asset and Base's, on Sonic. */
const SUI_USDC_HUB: Hex = '0x5635369c8a29A081d26C2e9e28012FCa548BA0Cb';
const BASE_USDC_HUB: Hex = '0x72E852545B024ddCbc5b70C1bCBDAA025164259C';

const bytesOf = (b64: string): Uint8Array => base64Decode(b64);
const built = (name: string): SuiTransactionData => decodeSuiTransactionData(bytesOf(BUILT.transactions.find((t) => t.name === name)!.transactionData));
const real = (digest: string): SuiTransactionData => decodeSuiTransactionData(bytesOf(REAL.transactions.find((t) => t.digest.startsWith(digest))!.transactionData));
const read = (tx: SuiTransactionData, o: Partial<SodaxSuiReadOptions> = {}, signer = USER, chain = SUI_MAINNET_CHAIN_IDENTIFIER) => readSodaxSuiDeposit(tx, chain, signer, { ...OPTIONS, ...o });
/** A writable copy of a decoded transaction, changed by `f`. */
const changed = (tx: SuiTransactionData, f: (t: { -readonly [K in keyof SuiTransactionData]: any }) => void): SuiTransactionData => {
  const t = structuredClone(tx) as never;
  f(t);
  return t;
};
/** BCS `vector<u8>` of `bytes` (ULEB128 length, then the bytes). */
const vec = (bytes: Uint8Array): Uint8Array => {
  const len: number[] = [];
  let n = bytes.length;
  do {
    len.push((n & 0x7f) | (n > 0x7f ? 0x80 : 0));
    n >>>= 7;
  } while (n > 0);
  return Uint8Array.from([...len, ...bytes]);
};
const pure = (bytes: Uint8Array): SuiCallArg => ({ kind: 'Pure', bytes: Uint8Array.from(bytes) });
const call = (tx: SuiTransactionData) => tx.commands.at(-1) as Extract<SuiTransactionData['commands'][number], { kind: 'MoveCall' }>;
/** The call's argument `i` as the input it names. */
const argInput = (tx: SuiTransactionData, i: number): number => (call(tx).arguments[i] as { index: number }).index;
const withTo = (tx: SuiTransactionData, to: Uint8Array) => changed(tx, (t) => (t.inputs[argInput(tx, 3)] = pure(vec(to))));
const dataOf = (tx: SuiTransactionData): Hex => `0x${toHex((tx.inputs[argInput(tx, 4)] as Extract<SuiCallArg, { kind: 'Pure' }>).bytes.subarray(2))}` as Hex;
/** `data`'s ULEB128 length is 2 bytes in every fixture (over 127 bytes, under 16 KiB). */
const withData = (tx: SuiTransactionData, data: Hex) => changed(tx, (t) => (t.inputs[argInput(tx, 4)] = pure(vec(Buffer.from(data.slice(2), 'hex')))));
const withIntent = (tx: SuiTransactionData, f: (i: HubIntent) => HubIntent) => withData(tx, swapDataWith(dataOf(tx), f));
const unread = (reason: string, why: string | null) => ({ kind: 'unread', reason, why });
const wrong = (why: string) => unread('wrong_destination', why);
const unknown = (why: string) => unread('unknown_call', why);

describe('the fixtures', () => {
  it('real: each one’s bytes hash to its digest, succeeded on chain, and is mainnet data from two providers', () => {
    expect(REAL.transactions).toHaveLength(5);
    expect(REAL.providers).toEqual(['https://mainnet.suiet.app', 'https://graphql.mainnet.sui.io/graphql']);
    for (const t of REAL.transactions) {
      expect(suiTransactionDigest(bytesOf(t.transactionData)), t.digest).toBe(t.digest);
      expect(t.status).toBe('success');
      expect(Object.hasOwn(t, 'built')).toBe(false);
    }
    expect(REAL.packages).toEqual({ v11: SUI.assetManager.package, v9: '0xe5f0bfc0dcb121b5130e05f6739b4d82431580ae8b0302640a022be0de771845' });
  });

  it('built: every one labelled built and never sent, for the made-up user whose hub wallet is core’s', () => {
    expect(BUILT.about).toMatch(/^BUILT, NEVER SIGNED OR SENT/u);
    expect(BUILT.transactions.length).toBe(7);
    for (const t of BUILT.transactions) expect(t.built, t.name).toBe(true);
    expect(BUILT.hubWallet).toBe(sodaxHubWalletOf('sui', USER));
  });

  it('real: the shape the app sends: the two objects pinned and mutable, `to` 20 bytes and the sender’s own hub wallet for relay id 21', () => {
    for (const t of REAL.transactions.slice(0, 4)) {
      const tx = decodeSuiTransactionData(bytesOf(t.transactionData));
      expect(tx.gas.owner).toBe(tx.sender);
      expect(tx.inputs[argInput(tx, 0)]).toEqual({ kind: 'SharedObject', ...SUI.config, mutable: true });
      expect(tx.inputs[argInput(tx, 1)]).toEqual({ kind: 'SharedObject', ...SUI.connection, mutable: true });
      const to = (tx.inputs[argInput(tx, 3)] as Extract<SuiCallArg, { kind: 'Pure' }>).bytes;
      expect(to[0]).toBe(0x14);
      expect(`0x${toHex(to.subarray(1))}`).toBe(sodaxHubWallet(21, parseSuiAddress(tx.sender)).toLowerCase());
    }
  });
});

describe('real deposits on Sui mainnet', () => {
  const SUI_DEPOSITS = ['4VpdPg1v', 'CmvuCBEo', '5AUmRHrQ'];
  it.each(SUI_DEPOSITS)('%s (SUI): Sodax’s, its hub wallet the sender’s own; a swap to relay id 18501, which Journear doesn’t list', (d) => {
    const tx = real(d);
    for (const fees of [undefined, 'read'] as const) {
      expect(read(tx, { receivers: { wallets: { ...WALLETS, sui: tx.sender } }, ...(fees ? { fees } : {}) }, tx.sender)).toEqual(wrong('a swap to a chain the demo doesn’t list'));
    }
    // Another session's address: not its deposit.
    expect(read(tx)).toEqual(unknown('a Sodax deposit from another account'));
  });

  it('5AUmRHrQ: the hub calls are a swap whose creator is the sender’s hub wallet, from relay id 21 and the sender’s 32 bytes', () => {
    const tx = real('5AUmRHrQ');
    // The same intent delivered to the sender's own EVM address on Base, with its fee read, reads as a swap.
    const own = withIntent(tx, (i) => ({ ...i, dstChain: 30n, dstAddress: WALLETS.evm.toLowerCase() as Hex, outputToken: BASE_USDC_HUB, deadline: BigInt(NOW_MS / 1000 + 600) }));
    const r = read(own, { fees: 'read' }, tx.sender);
    expect(r).toMatchObject({ kind: 'swap', chain: 'sui', native: true, hubWallet: sodaxHubWalletOf('sui', tx.sender), swap: { toChain: 'Base', recipient: WALLETS.evm, outputSymbol: 'USDC', fee: { amount: 7_663_290n } } });
    if (r.kind !== 'swap') throw new Error('not a swap');
    expect(r.swap.approved).toBe(7_663_290_737n);
    // Without `fees: 'read'` the fee is refused, as on every other network.
    expect(read(own, {}, tx.sender)).toEqual(unknown('a swap carrying a fee or delivery data'));
  });

  it('9xcJzNzb (bnUSD, merge then split): Sodax’s shape, a coin Journear doesn’t list', () => {
    const tx = real('9xcJzNzb');
    expect(read(tx, { receivers: { wallets: { ...WALLETS, sui: tx.sender } } }, tx.sender)).toEqual(unread('unlisted_asset', 'the coin 0xff4de2b2b57dd7611d2812d231a467d007b702a101fd5c7ad3b278257cddb507::bnusd::BNUSD'));
  });

  it('5ERyJ1cC (version 9, a whole USDC coin): not the reviewed package, so not Sodax’s; re-pointed at version 11 (a mutation), the whole-coin reading', () => {
    const tx = real('5ERyJ1cC');
    expect(read(tx, {}, tx.sender)).toEqual({ kind: 'not_sodax' });
    const v11 = changed(tx, (t) => (t.commands[0].package = SUI.assetManager.package));
    // Its `to` is not the sender's own hub wallet (a deposit for another hub wallet): refused before anything else is.
    expect(read(v11, { receivers: { wallets: { ...WALLETS, sui: tx.sender } } }, tx.sender)).toEqual(wrong('a Sodax deposit to a hub wallet that isn’t yours'));
    const own = withTo(v11, Buffer.from(sodaxHubWalletOf('sui', tx.sender).slice(2), 'hex'));
    const r = read(own, { receivers: { wallets: { ...WALLETS, sui: tx.sender } } }, tx.sender);
    expect(r).toMatchObject({ kind: 'whole_coin', chain: 'sui', native: false, asset: MAINNET_DEMO.sui.tokens[USDC], coins: [(tx.inputs[0] as Extract<SuiCallArg, { kind: 'ImmOrOwnedObject' }>).ref], data: '0x', extraNativeValue: 0n, maxFee: tx.gas.budget });
    expect('amount' in r).toBe(false);
  });

  it('every real deposit said to be on testnet or devnet, or on any chain but mainnet, is not Sodax’s', () => {
    for (const t of REAL.transactions) {
      const tx = decodeSuiTransactionData(bytesOf(t.transactionData));
      for (const chain of [SUI_TESTNET_CHAIN_IDENTIFIER, 'EtWCVCXQmrcNfqfedJNNyzJPbF2B9nePCdsBU3JoJwbN', '', SUI_MAINNET_CHAIN_IDENTIFIER.toLowerCase()]) expect(read(tx, {}, tx.sender, chain)).toEqual({ kind: 'not_sodax' });
    }
  });

  it('readSodaxDeposit ignores a Sui request without the explicit deposit variant', () => {
    const tx = real('5AUmRHrQ');
    expect(readSodaxDeposit({ kind: 'sui_tx', tx } as never, tx.sender, OPTIONS)).toEqual({ kind: 'not_sodax' });
  });
});

describe('built by @sodax/sdk (never sent): each reading', () => {
  const facts = { chain: 'sui', hubWallet: BUILT.hubWallet, extraNativeValue: 0n, maxFee: 50_000_000n };
  it('SUI → Base USDC: a swap of 1 SUI from the split of the gas coin', () => {
    expect(read(built('Sui SUI → Base USDC'))).toMatchObject({ kind: 'swap', ...facts, native: true, amount: 1_000_000_000n, asset: MAINNET_DEMO.sui.native, swap: { toChain: 'Base', recipient: BUILT.evmUser, outputSymbol: 'USDC', inputAmount: 1_000_000_000n } });
  });
  it('USDC → Base ETH: a swap of 1 USDC from the split of a coin', () => {
    expect(read(built('Sui USDC → Base ETH (split)'))).toMatchObject({ kind: 'swap', ...facts, native: false, amount: 1_000_000n, asset: MAINNET_DEMO.sui.tokens[USDC], swap: { toChain: 'Base', outputSymbol: 'ETH' } });
  });
  it.each([
    ['Sui USDC → Base USDC (split)', 'Base', BUILT.evmUser],
    ['Sui USDC → Arbitrum USDC (merge, split)', 'Arbitrum', BUILT.evmUser],
    ['Sui USDC → Stellar USDC (split)', 'Stellar', BUILT.stellarUser],
  ])('%s: the USDC bridge, 1 USDC to the user’s own address', (name, toChain, recipient) => {
    expect(read(built(name))).toEqual({ kind: 'bridge', ...facts, native: false, amount: 1_000_000n, asset: MAINNET_DEMO.sui.tokens[USDC], bridge: { symbol: 'USDC', amount: '1', fromChain: 'Sui', toChain, recipient } });
  });
  it.each(['Sui USDC → Base USDC (whole coin)', 'Sui USDC → Base USDC (merge, whole coin)'])('%s: the whole coin, its amount not in the bytes: never guessed', (name) => {
    const tx = built(name);
    const coins = tx.inputs.filter((i) => i.kind === 'ImmOrOwnedObject').map((i) => (i as Extract<SuiCallArg, { kind: 'ImmOrOwnedObject' }>).ref);
    expect(read(tx)).toEqual({ kind: 'whole_coin', chain: 'sui', asset: MAINNET_DEMO.sui.tokens[USDC], native: false, coins, hubWallet: BUILT.hubWallet, extraNativeValue: 0n, maxFee: 50_000_000n, data: dataOf(tx) });
  });
  it('a listing without Sui reads no Sui deposit; receivers without Sui don’t stop a Sui deposit, only a payout to Sui', () => {
    const { sui: _sui, ...noSui } = MAINNET_DEMO;
    expect(read(built('Sui SUI → Base USDC'), { listing: noSui })).toEqual(unknown('a Sodax deposit on a chain Journear doesn’t list'));
    expect(read(built('Sui USDC → Base USDC (split)'), { receivers: { wallets: { evm: BUILT.evmUser, stellar: BUILT.stellarUser } } })).toMatchObject({ kind: 'bridge' });
    expect(read(built('Sui SUI → Base USDC'), { receivers: undefined })).toEqual(unknown('a swap whose recipient can’t be checked'));
  });
});

describe('hostile: the envelope', () => {
  const SPLIT = built('Sui USDC → Base USDC (split)');
  const MERGE = built('Sui USDC → Arbitrum USDC (merge, split)');
  const NATIVE = built('Sui SUI → Base USDC');
  const WHOLE = built('Sui USDC → Base USDC (whole coin)');
  const shape = unknown('a Sodax deposit of an unexpected shape');
  const v1 = '0xa17a409164d1676db71b411ab50813ba2c7dd547d2df538c699049566f1ff922';
  const v10 = '0x075b1eabcee65c3c2c3e56d97386408de76ae988c62ece6196d5d74f67ac32e0';
  const oneOff = `${SUI.assetManager.package.slice(0, -1)}3`;
  const cases: readonly (readonly [string, SuiTransactionData, unknown])[] = [
    ['the package of version 10', changed(SPLIT, (t) => (t.commands.at(-1).package = v10)), { kind: 'not_sodax' }],
    ['the package of version 1 (where the types live)', changed(SPLIT, (t) => (t.commands.at(-1).package = v1)), { kind: 'not_sodax' }],
    ['the package one character off', changed(SPLIT, (t) => (t.commands.at(-1).package = oneOff)), { kind: 'not_sodax' }],
    ['seed_deposit', changed(SPLIT, (t) => (t.commands.at(-1).function = 'seed_deposit')), unknown('a Sodax call other than a deposit')],
    ['recv_message', changed(SPLIT, (t) => (t.commands.at(-1).function = 'recv_message')), unknown('a Sodax call other than a deposit')],
    ['another module', changed(SPLIT, (t) => (t.commands.at(-1).module = 'connectionv3')), unknown('a Sodax call other than a deposit')],
    ['another Config id', changed(SPLIT, (t) => (t.inputs[argInput(SPLIT, 0)].objectId = `0x${'cb'.repeat(32)}`)), unknown('a Sodax deposit through another Config')],
    ['the Config at another initial shared version', changed(SPLIT, (t) => (t.inputs[argInput(SPLIT, 0)].initialSharedVersion = 515_353_334n)), unknown('a Sodax deposit through another Config')],
    ['the Config passed immutable (or NonExclusiveWrite, which reads as not mutable)', changed(SPLIT, (t) => (t.inputs[argInput(SPLIT, 0)].mutable = false)), unknown('a Sodax deposit through another Config')],
    ['the Config as an owned object', changed(SPLIT, (t) => (t.inputs[argInput(SPLIT, 0)] = { kind: 'ImmOrOwnedObject', ref: { objectId: SUI.config.objectId, version: 1n, digest: '11111111111111111111111111111111' } })), unknown('a Sodax deposit through another Config')],
    ['the Config as a Receiving argument', changed(SPLIT, (t) => (t.inputs[argInput(SPLIT, 0)] = { kind: 'Receiving', ref: { objectId: SUI.config.objectId, version: 1n, digest: '11111111111111111111111111111111' } })), unknown('a Sodax deposit through another Config')],
    ['another connection State', changed(SPLIT, (t) => (t.inputs[argInput(SPLIT, 1)].objectId = `0x${'3e'.repeat(32)}`)), unknown('a Sodax deposit through another connection')],
    ['the State passed immutable', changed(SPLIT, (t) => (t.inputs[argInput(SPLIT, 1)].mutable = false)), unknown('a Sodax deposit through another connection')],
    ['the Config and the State swapped', changed(SPLIT, (t) => (t.commands.at(-1).arguments = [t.commands.at(-1).arguments[1], t.commands.at(-1).arguments[0], ...t.commands.at(-1).arguments.slice(2)])), unknown('a Sodax deposit through another Config')],
    ['a second Move call before', changed(SPLIT, (t) => t.commands.unshift(structuredClone(t.commands.at(-1)))), shape],
    ['a second Move call after', changed(SPLIT, (t) => t.commands.push(structuredClone(t.commands.at(-1)))), shape],
    ['a trailing TransferObjects of the coin to a stranger', changed(SPLIT, (t) => t.commands.push({ kind: 'TransferObjects', objects: [{ kind: 'Input', index: 0 }], address: { kind: 'Input', index: 4 } })), shape],
    ['a MakeMoveVec before', changed(SPLIT, (t) => t.commands.unshift({ kind: 'MakeMoveVec', elements: [] })), shape],
    ['a Publish before', changed(SPLIT, (t) => t.commands.unshift({ kind: 'Publish' })), shape],
    ['a split with two amounts, the call given the second', changed(SPLIT, (t) => {
      t.commands[0].amounts = [{ kind: 'Input', index: 1 }, { kind: 'Input', index: 1 }];
      t.commands.at(-1).arguments[2] = { kind: 'NestedResult', index: 0, result: 1 };
    }), shape],
    ['the coin as NestedResult(0, 1)', changed(SPLIT, (t) => (t.commands.at(-1).arguments[2] = { kind: 'NestedResult', index: 0, result: 1 })), shape],
    ['the coin as Result(0) of the merge', changed(MERGE, (t) => (t.commands.at(-1).arguments[2] = { kind: 'Result', index: 0 })), shape],
    ['the coin as the raw input when a split exists', changed(SPLIT, (t) => (t.commands.at(-1).arguments[2] = { kind: 'Input', index: 0 })), shape],
    ['an unused input', changed(SPLIT, (t) => t.inputs.push(pure(Uint8Array.of(1)))), unknown('a Sodax deposit with inputs it doesn’t use, or uses twice')],
    ['one input used twice (the amount also as `to`)', changed(SPLIT, (t) => (t.commands.at(-1).arguments[3] = { kind: 'Input', index: 1 })), unknown('a Sodax deposit with inputs it doesn’t use, or uses twice')],
    // The split of the gas coin is the SUI shape: USDC's coin input is then left unused.
    ['the gas coin as the token coin', changed(SPLIT, (t) => (t.commands[0].coin = { kind: 'GasCoin' })), unknown('a Sodax deposit with inputs it doesn’t use, or uses twice')],
    ['the token shape with 0x2::sui::SUI', changed(SPLIT, (t) => (t.commands.at(-1).typeArguments = structuredClone(call(NATIVE).typeArguments))), unknown('a Sodax deposit of an unexpected coin')],
    ['the SUI shape with USDC’s type', changed(NATIVE, (t) => (t.commands.at(-1).typeArguments = structuredClone(call(SPLIT).typeArguments))), unknown('a Sodax deposit of an unexpected coin')],
    ['two type arguments', changed(SPLIT, (t) => t.commands.at(-1).typeArguments.push(structuredClone(t.commands.at(-1).typeArguments[0]))), shape],
    ['no type argument', changed(SPLIT, (t) => (t.commands.at(-1).typeArguments = [])), shape],
    ['a type with its own type parameter', changed(SPLIT, (t) => (t.commands.at(-1).typeArguments[0].params = [{ kind: 'u8' }])), unknown('a Sodax deposit of an unexpected coin')],
    ['a primitive type', changed(SPLIT, (t) => (t.commands.at(-1).typeArguments = [{ kind: 'u64' }])), unknown('a Sodax deposit of an unexpected coin')],
    ['USDC’s module and name under another package', changed(SPLIT, (t) => (t.commands.at(-1).typeArguments[0].address = `0x${'dd'.repeat(32)}`)), unread('unlisted_asset', `the coin 0x${'dd'.repeat(32)}::usdc::USDC`)],
    ['the gas coin as a token coin input', changed(SPLIT, (t) => (t.gas.payment = [(t.inputs[0] as Extract<SuiCallArg, { kind: 'ImmOrOwnedObject' }>).ref])), unknown('a Sodax deposit of a coin that isn’t an object of its own')],
    ['the token coin a shared object', changed(SPLIT, (t) => (t.inputs[0] = { kind: 'SharedObject', objectId: `0x${'11'.repeat(32)}`, initialSharedVersion: 1n, mutable: true })), unknown('a Sodax deposit of a coin that isn’t an object of its own')],
    ['the amount as 4 bytes', changed(SPLIT, (t) => (t.inputs[1] = pure(new Uint8Array(4).fill(1)))), unknown('a Sodax deposit whose amount isn’t one number')],
    ['the amount as 9 bytes', changed(SPLIT, (t) => (t.inputs[1] = pure(new Uint8Array(9).fill(1)))), unknown('a Sodax deposit whose amount isn’t one number')],
    ['the amount as 16 bytes', changed(SPLIT, (t) => (t.inputs[1] = pure(new Uint8Array(16).fill(1)))), unknown('a Sodax deposit whose amount isn’t one number')],
    ['the amount 0', changed(SPLIT, (t) => (t.inputs[1] = pure(new Uint8Array(8)))), unknown('a Sodax deposit of nothing')],
    ['`to` with a non-canonical length (0x94 0x00)', changed(SPLIT, (t) => (t.inputs[argInput(SPLIT, 3)] = pure(Uint8Array.from([0x94, 0x00, ...(t.inputs[argInput(SPLIT, 3)].bytes as Uint8Array).subarray(1)])))), unknown('a Sodax deposit whose hub wallet has bytes whose length isn’t written in its one canonical form')],
    ['`to` of 19 bytes', withTo(SPLIT, new Uint8Array(19)), wrong('a Sodax deposit to a hub wallet of the wrong length')],
    ['`to` of 21 bytes', withTo(SPLIT, new Uint8Array(21)), wrong('a Sodax deposit to a hub wallet of the wrong length')],
    ['`to` of 32 bytes (the user’s Sui address)', withTo(SPLIT, parseSuiAddress(USER)), wrong('a Sodax deposit to a hub wallet of the wrong length')],
    ['`to` a length past its end', changed(SPLIT, (t) => (t.inputs[argInput(SPLIT, 3)] = pure(Uint8Array.from([0x15, ...new Uint8Array(20)])))), unknown('a Sodax deposit whose hub wallet has bytes whose length runs past their end')],
    ['`data` with a byte after its end', changed(SPLIT, (t) => (t.inputs[argInput(SPLIT, 4)] = pure(Uint8Array.from([...(t.inputs[argInput(SPLIT, 4)].bytes as Uint8Array), 0])))), unknown('a Sodax deposit whose hub calls has bytes with more after their end')],
    ['`data` as an object', changed(SPLIT, (t) => (t.inputs[argInput(SPLIT, 4)] = { kind: 'SharedObject', objectId: `0x${'44'.repeat(32)}`, initialSharedVersion: 1n, mutable: true })), unknown('a Sodax deposit whose hub calls isn’t plain bytes')],
    ['a sponsor (the gas owner not the sender)', changed(SPLIT, (t) => (t.gas.owner = OTHER_SUI)), unknown('a Sodax deposit whose network fee someone else pays')],
    ['a sender that isn’t the session’s', changed(SPLIT, (t) => (t.sender = OTHER_SUI)), unknown('a Sodax deposit from another account')],
    ['no gas coin with the SUI shape', changed(NATIVE, (t) => (t.gas.payment = [])), unknown('a Sodax deposit of SUI with no coin to pay it from')],
    ['a gas coin listed twice', changed(SPLIT, (t) => t.gas.payment.push(structuredClone(t.gas.payment[0]))), unknown('a Sodax deposit with unexpected network fee coins')],
    ['an expiration naming testnet', changed(SPLIT, (t) => (t.expiration = { kind: 'ValidDuring', chain: SUI_TESTNET_CHAIN_IDENTIFIER, minEpoch: null, maxEpoch: null })), unknown('a Sodax deposit for another network')],
    ['the whole coin with a merge whose call takes a source coin', changed(built('Sui USDC → Base USDC (merge, whole coin)'), (t) => (t.commands.at(-1).arguments[2] = { kind: 'Input', index: 1 })), shape],
    ['the whole coin as the gas coin', changed(WHOLE, (t) => (t.commands.at(-1).arguments[2] = { kind: 'GasCoin' })), shape],
    ['two coin inputs naming the same object (the merge’s source is its destination)', changed(MERGE, (t) => {
      const merge = t.commands.find((c: { kind: string }) => c.kind === 'MergeCoins');
      t.inputs[merge.sources[0].index] = structuredClone(t.inputs[merge.destination.index]);
    }), unknown('a Sodax deposit of a coin that isn’t an object of its own')],
    ['a merge into the gas coin, then the SUI shape', changed(NATIVE, (t) => t.commands.unshift({ kind: 'MergeCoins', destination: { kind: 'GasCoin' }, sources: [] })), shape],
  ];
  it.each(cases.map(([n, tx, r]) => [n, tx, r] as const))('%s', (_n, tx, r) => {
    expect(read(tx)).toEqual(r);
  });

  it('the amount at the u64 maximum is read as it is (the chain fails it if the coin holds less; the cap refuses it first)', () => {
    const max = changed(SPLIT, (t) => (t.inputs[1] = pure(new Uint8Array(8).fill(0xff))));
    expect(read(max)).toEqual(unknown('a bridge approval that differs from the deposit'));
  });

  it('a transaction over SUI_MAX_TRANSACTION_BYTES doesn’t decode, so it is never read', () => {
    const parsed = bcs.TransactionData.parse(bytesOf(BUILT.transactions[0]!.transactionData));
    parsed.V1!.kind.ProgrammableTransaction!.inputs.push({ Pure: { bytes: new Uint8Array(SUI_MAX_TRANSACTION_BYTES) } } as never);
    expect(() => decodeSuiTransactionData(bcs.TransactionData.serialize(parsed as never).toBytes())).toThrow();
  });

  it('never throws: a signer that isn’t a Sui address, or a transaction of nothing, is malformed or not Sodax’s', () => {
    expect(read(SPLIT, {}, 'not an address')).toEqual(unread('malformed', null));
    expect(read(SPLIT, {}, USER.toUpperCase())).toEqual(unread('malformed', null));
    expect(read(changed(SPLIT, (t) => (t.commands = [])))).toEqual({ kind: 'not_sodax' });
    // Untyped input (a caller that skipped the codec): malformed, never a throw.
    expect(read({} as never)).toEqual(unread('malformed', null));
    expect(read(changed(SPLIT, (t) => (t.commands = null)))).toEqual(unread('malformed', null));
  });
});

describe('hostile: the binding', () => {
  const SWAP = built('Sui SUI → Base USDC');
  const BRIDGE = built('Sui USDC → Base USDC (split)');
  const STELLAR = built('Sui USDC → Stellar USDC (split)');
  const notYours = wrong('a Sodax deposit to a hub wallet that isn’t yours');
  const hex20 = (a: string) => Buffer.from(a.slice(2), 'hex');
  it.each([
    ['another user’s hub wallet', hex20(sodaxHubWalletOf('sui', OTHER_SUI))],
    ['the user’s own hub wallet for relay id 30 (Base)', hex20(sodaxHubWallet(30, parseSuiAddress(USER)))],
    ['the user’s own hub wallet for relay id 1 (Solana)', hex20(sodaxHubWallet(1, parseSuiAddress(USER)))],
    ['the user’s EVM address', hex20(BUILT.evmUser)],
    ['the hub asset manager', hex20(SODAX.bridge.hubAssetManager)],
  ])('`to` = %s', (_n, to) => {
    expect(read(withTo(SWAP, to))).toEqual(notYours);
    expect(read(withTo(built('Sui USDC → Base USDC (whole coin)'), to))).toEqual(notYours);
  });

  const deadline = BigInt(NOW_MS / 1000);
  it.each([
    ['another creator', (i: HubIntent) => ({ ...i, creator: sodaxHubWalletOf('sui', OTHER_SUI) as Hex }), wrong('a swap created for another hub wallet')],
    ['source chain 30 for 21', (i: HubIntent) => ({ ...i, srcChain: 30n }), wrong('a swap that names another source chain')],
    ['a 20-byte source address', (i: HubIntent) => ({ ...i, srcAddress: BUILT.evmUser.toLowerCase() as Hex }), wrong('a swap that names another source address')],
    ['another Sui source address', (i: HubIntent) => ({ ...i, srcAddress: OTHER_SUI as Hex }), wrong('a swap that names another source address')],
    ['a receiver not the user’s on Base', (i: HubIntent) => ({ ...i, dstAddress: `0x${'bb'.repeat(20)}` as Hex }), wrong('a recipient that isn’t yours')],
    ['a Sui-to-Sui payout to another Sui address', (i: HubIntent) => ({ ...i, dstChain: 21n, dstAddress: OTHER_SUI as Hex, outputToken: SUI_USDC_HUB }), wrong('a recipient that isn’t yours')],
    ['a named solver', (i: HubIntent) => ({ ...i, solver: `0x${'cc'.repeat(20)}` as Hex }), unknown('a swap only a named solver can fill')],
    ['partly fillable', (i: HubIntent) => ({ ...i, allowPartialFill: true }), unknown('a swap that can be partly filled')],
    ['no deadline', (i: HubIntent) => ({ ...i, deadline: 0n }), unknown('a swap with no deadline, a past one, or one more than an hour away')],
    ['a deadline 61 minutes away', (i: HubIntent) => ({ ...i, deadline: deadline + 3_660n }), unknown('a swap with no deadline, a past one, or one more than an hour away')],
    ['a deadline a minute past', (i: HubIntent) => ({ ...i, deadline: deadline - 60n }), unknown('a swap with no deadline, a past one, or one more than an hour away')],
    ['a deadline exactly now', (i: HubIntent) => ({ ...i, deadline }), unknown('a swap with no deadline, a past one, or one more than an hour away')],
    ['a fee entry (fees not read)', (i: HubIntent) => ({ ...i, data: feeEntry(1n, BUILT.evmUser) }), unknown('a swap carrying a fee or delivery data')],
    ['an intent above its approval', (i: HubIntent) => ({ ...i, inputAmount: i.inputAmount + 1n }), unknown('an intent above its approval')],
    ['the hub asset of another network’s USDC as the input', (i: HubIntent) => ({ ...i, inputToken: BASE_USDC_HUB }), unknown('an intent spending another asset')],
  ] as const)('a swap’s intent with %s', (_n, f, r) => {
    expect(read(withIntent(SWAP, f))).toEqual(r);
  });

  it('a deadline one second after now or exactly an hour away reads; one past now reads with the receivers only shown', () => {
    for (const d of [deadline + 1n, deadline + 3_600n]) expect(read(withIntent(SWAP, (i) => ({ ...i, deadline: d })))).toMatchObject({ kind: 'swap', swap: { deadline: d } });
    expect(read(withIntent(SWAP, (i) => ({ ...i, deadline: deadline - 60n })), { receivers: 'shown' })).toMatchObject({ kind: 'swap', swap: { deadline: deadline - 60n } });
  });

  it('a Sui-to-Sui payout to the user’s own Sui address reads; two fee entries with fees read do not', () => {
    expect(read(withIntent(SWAP, (i) => ({ ...i, dstChain: 21n, dstAddress: USER as Hex, outputToken: SUI_USDC_HUB })))).toMatchObject({ kind: 'swap', swap: { toChain: 'Sui', recipient: USER, outputSymbol: 'USDC' } });
    const two = `${feeEntry(1n, BUILT.evmUser)}${feeEntry(1n, BUILT.evmUser).slice(2)}` as Hex;
    expect(read(withIntent(SWAP, (i) => ({ ...i, data: two })), { fees: 'read' })).toEqual(unknown('a swap carrying intent data other than one partner fee'));
  });

  it('an approval above the amount; three or five bridge calls; a withdrawal to another member than the transfer names', () => {
    const calls = (tx: SuiTransactionData) => (decodeAbiParameters([{ type: 'tuple[]', components: [{ type: 'address' }, { type: 'uint256' }, { type: 'bytes' }] }], dataOf(tx)) as unknown as [[Hex, bigint, Hex][]])[0];
    const swapCalls = calls(SWAP);
    const approveMore = callsDataWith(dataOf(SWAP), (c) => [[c[0]![0], c[0]![1], `${swapCalls[0]![2].slice(0, -64)}${(1_000_000_001n).toString(16).padStart(64, '0')}` as Hex], c[1]!]);
    expect(read(withData(SWAP, approveMore))).toEqual(unknown('a hub approval above the deposit'));
    expect(read(withData(BRIDGE, callsDataWith(dataOf(BRIDGE), (c) => c.slice(0, 3))))).toEqual(unknown('Sodax hub calls of an unexpected shape'));
    expect(read(withData(BRIDGE, callsDataWith(dataOf(BRIDGE), (c) => [...c, c[0]!])))).toEqual(unknown('Sodax hub calls of an unexpected shape'));
    // The withdrawal names Stellar's member while the transfer delivers Base's.
    const stellarWithdraw = calls(STELLAR)[2]!;
    expect(read(withData(BRIDGE, callsDataWith(dataOf(BRIDGE), (c) => [c[0]!, c[1]!, stellarWithdraw, c[3]!])))).toEqual(unknown('a bridge delivering another asset'));
  });

  it('a bridge to Stellar delivering one unit (of 7 decimals) more or less than the deposit is not read; 1 USDC is', () => {
    // From Sui's 6 decimals every amount is whole units of Stellar's 7, so there is no dust to leave: the rule that
    // holds is the exact delivery, one unit either way refused.
    expect(read(STELLAR)).toMatchObject({ kind: 'bridge', bridge: { toChain: 'Stellar', amount: '1' } });
    const word = (n: bigint) => n.toString(16).padStart(64, '0');
    const delivering = (n: bigint) =>
      callsDataWith(dataOf(STELLAR), (c) => {
        const t = c[3]!;
        expect(t[2].split(word(10_000_000n)).length).toBe(2);
        return [c[0]!, c[1]!, c[2]!, [t[0], t[1], t[2].replace(word(10_000_000n), word(n)) as Hex]];
      });
    expect(read(withData(STELLAR, delivering(10_000_001n)))).toEqual(unknown('a bridge delivering a different amount'));
    expect(read(withData(STELLAR, delivering(9_999_999n)))).toEqual(unknown('a bridge delivering a different amount'));
    expect(read(withData(STELLAR, delivering(10_000_000n)))).toMatchObject({ kind: 'bridge', bridge: { toChain: 'Stellar', amount: '1' } });
  });
});

describe('one-byte changes of every byte of any built deposit (a seeded sample of values) read the same deposit or aren’t read', () => {
  // Every value at every byte is about 3 million mutants, which runs too long for the suite (over 7 minutes; 8 values about 20 s): each byte
  // instead gets the low bit, the high bit, all bits, and VALUES_PER_BYTE − 3 more values from a fixed seed (the same
  // run every time; change SEED to sample others).
  const VALUES_PER_BYTE = 8;
  const SEED = 0x5ab5;
  const valuesAt = (next: () => number): number[] => {
    const v = new Set([0x01, 0x80, 0xff]);
    while (v.size < VALUES_PER_BYTE) v.add(1 + (next() % 255));
    return [...v];
  };
  /** mulberry32: a small seeded generator, so the sample is reproducible. */
  const seeded = (seed: number) => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  };
  // What may change and still read: what the bytes then say and the reading reports as it is (an amount, which is
  // then the split's own, the coins named, a minimum, a deadline, the gas). What may never change: the asset, the hub
  // wallet, where the swap or bridge delivers and to whom.
  const bound = (r: ReturnType<typeof read>) =>
    'asset' in r ? { kind: r.kind, asset: r.asset, hubWallet: r.hubWallet, route: r.kind === 'bridge' ? [r.bridge.toChain, r.bridge.recipient, r.bridge.fromChain] : r.kind === 'swap' ? [r.swap.toChain, r.swap.recipient, 'outputHubAsset' in r.swap ? r.swap.outputHubAsset : r.swap.outputToken] : null } : r;
  const splitAmount = (tx: SuiTransactionData): bigint | null => {
    const split = tx.commands.find((c) => c.kind === 'SplitCoins');
    if (!split || split.kind !== 'SplitCoins') return null;
    const a = tx.inputs[(split.amounts[0] as { index: number }).index] as Extract<SuiCallArg, { kind: 'Pure' }>;
    return new DataView(a.bytes.buffer, a.bytes.byteOffset, 8).getBigUint64(0, true);
  };
  it.each(BUILT.transactions.map((t) => [t.name, t] as const))('%s', (_n, t) => {
    const bytes = bytesOf(t.transactionData);
    const want = bound(read(decodeSuiTransactionData(bytes)));
    expect(['swap', 'bridge', 'whole_coin']).toContain(want.kind);
    let reads = 0;
    let wholeCoins = 0;
    const next = seeded(SEED);
    for (let i = 0; i < bytes.length; i++) {
      for (const x of valuesAt(next)) {
        const m = bytes.slice();
        m[i] = m[i]! ^ x;
        let tx: SuiTransactionData;
        try {
          tx = decodeSuiTransactionData(m);
        } catch {
          continue;
        }
        const r = read(tx);
        if (r.kind === 'not_sodax' || r.kind === 'unread') continue;
        // Anything else is a reading, whole_coin included: it is checked below (its bound fields and its coins), and
        // counted apart, since a caller treats it as refused until it is read again with an amount.
        if (r.kind === 'whole_coin') wholeCoins++;
        else reads++;
        expect(bound(r), `byte ${i} ^ ${x}`).toEqual(want);
        if (r.kind === 'whole_coin') expect(r.coins, `byte ${i} ^ ${x}`).toEqual(tx.inputs.filter((c) => c.kind === 'ImmOrOwnedObject').map((c) => (c as Extract<SuiCallArg, { kind: 'ImmOrOwnedObject' }>).ref));
        else expect('amount' in r && r.amount, `byte ${i} ^ ${x}`).toBe(splitAmount(tx));
      }
    }
    // Some mutants still read (the fuzz reaches the reader's checks), and only as the fixture's own kind.
    if (want.kind === 'whole_coin') expect([reads, wholeCoins > 0]).toEqual([0, true]);
    else expect([reads > 0, wholeCoins]).toEqual([true, 0]);
  }, 60_000);
});

describe('the row', () => {
  it('pins Sui mainnet’s package, objects and chain, read from two providers', () => {
    expect(SUI).toEqual({
      id: 'sui',
      name: 'Sui',
      kind: 'sui',
      chainIdentifier: SUI_MAINNET_CHAIN_IDENTIFIER,
      relayChainId: 21,
      assetManager: { package: '0xc43afa921150b1bf1ac1d1b545b0a7ffaacc5b293398becbb4c821e430c11a72', module: 'asset_manager', function: 'transfer' },
      config: { objectId: '0xcb7346339340b7f8dea40fcafb70721dc2fcfa7e8626a89fd954d46c1f928b61', initialSharedVersion: 515_353_333n },
      connection: { objectId: '0x3ee76d13909ac58ae13baab4c9be5a5142818d9a387aed641825e5d4356969bf', initialSharedVersion: 515_353_329n },
    });
    expect(Object.isFrozen(SUI) && Object.isFrozen(SUI.assetManager) && Object.isFrozen(SUI.config) && Object.isFrozen(SUI.connection)).toBe(true);
    expect(SUI_MAINNET_CHAIN_IDENTIFIER).toBe('4btiuiMPvEENsttpZC7CZ53DruC3MAgfznDbASZ7DR6S');
  });

  it('the hub wallet for relay id 21 is unchanged (M1’s vectors), and the receivers rule for Sui as a destination is today’s', () => {
    expect(sodaxHubWalletOf('sui', USER)).toBe(sodaxHubWallet(21, parseSuiAddress(USER)));
    expect(() => sodaxHubWalletOf('sui', USER.slice(0, -1))).toThrow();
    const receivers: SodaxReceivers = { wallets: { evm: BUILT.evmUser, stellar: BUILT.stellarUser } };
    // A Sui payout from a Sui deposit with no Sui address in the receivers is to a network the caller doesn't list.
    expect(read(withIntent(built('Sui SUI → Base USDC'), (i) => ({ ...i, dstChain: 21n, dstAddress: USER as Hex, outputToken: SUI_USDC_HUB })), { receivers })).toEqual(wrong('a swap to a chain the demo doesn’t list'));
  });
});
