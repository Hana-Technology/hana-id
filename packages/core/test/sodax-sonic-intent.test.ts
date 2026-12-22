// The reader of a Sodax swap that starts on Sonic (src/sodax-sonic-intent.ts; piece B1 of the Sonic swaps plan): one
// `createIntent` from the user's own address straight on Sodax's intents contract. The five swaps @sodax/sdk 2.4.0
// builds in raw mode (test/fixtures/sodax-sonic-sdk-built.json, rebuilt byte for byte by packages/sodax's
// sonic-sodax-intent.test.ts) each read as a swap with the right amounts; then one refusal per rule, each with its
// own words; a byte-flip test (no one-byte change is ever a different accepted reading); and the reading's pin equal
// to the upgrade watch's record. Nothing reads on 146 because of it: the demo still refuses every one of these.
import { readFileSync } from 'node:fs';
import { type Hex, decodeFunctionData, encodeAbiParameters, encodeFunctionData, formatUnits, parseAbi, parseAbiParameters, serializeTransaction } from 'viem';
import { describe, expect, it } from 'vitest';
import type { ApprovalSubject } from '../src/approval.ts';
import type { DecodedEvmTx } from '../src/decode/evm.ts';
import { type DecodedApproval, decodeApprovalRequest } from '../src/decode/request.ts';
import { MAINNET_DEMO, assessMainnetDemo } from '../src/mainnet-demo.ts';
import { SODAX_FEE_READING, SODAX_SONIC_INTENT_READING } from '../src/reviewed-programs.ts';
import { SODAX, sodaxHubWallet, sodaxHubWalletOf } from '../src/sodax-deposit.ts';
import { SODAX_SONIC, SODAX_SONIC_TOKENS, sodaxSonicRouterWallet } from '../src/sodax-sonic.ts';
import { type SodaxSonicIntentOptions, readSodaxSonicIntent } from '../src/sodax-sonic-intent.ts';
import { from0xHex } from '../src/bytes.ts';
import { FIXTURE_FEE_RECEIVER, feeEntry } from './sodax-subjects.ts';

interface BuiltSwap {
  name: string;
  built: true;
  tx: { from: string; to: Hex; value: string; data: Hex };
  intent: Record<string, string | boolean>;
}
const BUILT = JSON.parse(readFileSync(new URL('./fixtures/sodax-sonic-sdk-built.json', import.meta.url), 'utf8')) as { sdk: string; user: string; routerWallet: string; nowSeconds: string; swaps: BuiltSwap[] };

const EVM_USER = '0xCD2a3d9F938E13CD947Ec05AbC7FE734Df8DD826';
const STELLAR_USER = 'GDVEU3DD4KOFECV66VIHWEZOYX4ZKR3WV27L464SIIPOU2IUI3JCZA57';
const SOLANA_USER = 'GmaDrppBC7P5ARKV8g3djiwP89vz1jLK23V2GBjuAEGB';
const SUI_USER = '0x6c889013fb165a3a991a62d706af2435d3145a2655347074db6fc94b0eb97ad3';
const OTHER_EVM = '0xbBbBBBBbbBBBbbbBbbBbbbbBBbBbbbbBbBbbBBbB';
const WALLETS = { evm: EVM_USER, stellar: STELLAR_USER, solana: SOLANA_USER, sui: SUI_USER } as const;
const NOW_SECONDS = BigInt(BUILT.nowSeconds);
const NOW_MS = Number(NOW_SECONDS) * 1000;
const ZERO = '0x0000000000000000000000000000000000000000';
/** The demo's listing with Sonic's tokens as its `hub` member: what a caller of this reader will pass. */
const LISTING = { ...MAINNET_DEMO, hub: SODAX_SONIC_TOKENS };
const OPTIONS: SodaxSonicIntentOptions = { listing: LISTING, receivers: { wallets: WALLETS }, nowMs: NOW_MS };

const INTENTS = parseAbi([
  'function createIntent((uint256 intentId, address creator, address inputToken, address outputToken, uint256 inputAmount, uint256 minOutputAmount, uint256 deadline, bool allowPartialFill, uint256 srcChain, uint256 dstChain, bytes srcAddress, bytes dstAddress, address solver, bytes data) intent)',
  'function cancelIntent((uint256 intentId, address creator, address inputToken, address outputToken, uint256 inputAmount, uint256 minOutputAmount, uint256 deadline, bool allowPartialFill, uint256 srcChain, uint256 dstChain, bytes srcAddress, bytes dstAddress, address solver, bytes data) intent)',
  'function fillIntent((uint256 intentId, address creator, address inputToken, address outputToken, uint256 inputAmount, uint256 minOutputAmount, uint256 deadline, bool allowPartialFill, uint256 srcChain, uint256 dstChain, bytes srcAddress, bytes dstAddress, address solver, bytes data) intent, uint256, uint256, uint256)',
]);
type Intent = ReturnType<typeof intentOf>;
const intentOf = (data: Hex) => decodeFunctionData({ abi: INTENTS, data }).args[0] as {
  intentId: bigint;
  creator: Hex;
  inputToken: Hex;
  outputToken: Hex;
  inputAmount: bigint;
  minOutputAmount: bigint;
  deadline: bigint;
  allowPartialFill: boolean;
  srcChain: bigint;
  dstChain: bigint;
  srcAddress: Hex;
  dstAddress: Hex;
  solver: Hex;
  data: Hex;
};
const encode = (intent: Intent): Hex => encodeFunctionData({ abi: INTENTS, functionName: 'createIntent', args: [intent] });

type Tx = { to: Hex; value: bigint; data: Hex };
const swap = (name: string): BuiltSwap => {
  const s = BUILT.swaps.find((x) => x.name === name);
  if (!s) throw new Error(`no fixture ${name}`);
  return s;
};
const txOf = (s: BuiltSwap): Tx => ({ to: s.tx.to, value: BigInt(s.tx.value), data: s.tx.data });
/** The fixture with its intent changed by `change` (and its value, for S, kept equal to the new input unless `value`). */
const withIntent = (s: BuiltSwap, change: (i: Intent) => Intent, value?: bigint): Tx => {
  const tx = txOf(s);
  const intent = change(intentOf(tx.data));
  const native = intent.inputToken.toLowerCase() === ZERO;
  return { ...tx, data: encode(intent), value: value ?? (native ? intent.inputAmount : 0n) };
};
const subject = (tx: { to: Hex | null; value: bigint; data: Hex }, chainId = 146): ApprovalSubject => ({
  kind: 'evm_tx',
  chain: 'evm',
  address: EVM_USER,
  context: { chainId },
  bytes: Buffer.from(serializeTransaction({ type: 'eip1559', chainId, nonce: 1, maxFeePerGas: 1_000_000n, maxPriorityFeePerGas: 1n, gas: 300_000n, ...(tx.to ? { to: tx.to } : {}), value: tx.value, data: tx.data }).slice(2), 'hex'),
});
const decodedOf = (s: ApprovalSubject): DecodedEvmTx => (decodeApprovalRequest(s) as Extract<DecodedApproval, { kind: 'evm_tx' }>).tx;
const read = (tx: Tx | { to: Hex | null; value: bigint; data: Hex }, o: Partial<SodaxSonicIntentOptions> = {}, chainId = 146) => readSodaxSonicIntent(decodedOf(subject(tx, chainId)), EVM_USER, { ...OPTIONS, ...o });
const unread = (reason: string, why: string | null) => ({ kind: 'unread', reason, why });

const S_TO_BASE = swap('Sonic S → Base USDC');
const USDC_TO_ARBITRUM = swap('Sonic USDC → Arbitrum ETH');
const TOKEN_SWAPS = BUILT.swaps.filter((s) => s !== S_TO_BASE);
const DEADLINE_WHY = 'a swap with no deadline, a past one, or one more than an hour away';

describe('the SDK-built swaps (sodax-sonic-sdk-built.json)', () => {
  it('are @sodax/sdk 2.4.0’s, from the made-up user to the intents contract, created by the user’s own Sodax wallet on Sonic', () => {
    expect(BUILT.sdk).toBe('2.4.0');
    expect(BUILT.swaps.map((s) => s.name)).toEqual(['Sonic S → Base USDC', 'Sonic USDC → Arbitrum ETH', 'Sonic wS → Stellar XLM', 'Sonic USDT → Solana SOL', 'Sonic WETH → Sui SUI']);
    expect([BUILT.user, BUILT.routerWallet]).toEqual([EVM_USER, sodaxSonicRouterWallet(EVM_USER)]);
    for (const s of BUILT.swaps) {
      expect([s.built, s.tx.from, s.tx.to], s.name).toEqual([true, EVM_USER, SODAX_SONIC.intents]);
      expect(s.intent, s.name).toMatchObject({ creator: BUILT.routerWallet, srcChain: '146', srcAddress: EVM_USER, solver: ZERO, data: '0x', allowPartialFill: false, feeAmount: '0' });
      // The SDK's own record of the intent is the calldata's.
      const i = intentOf(s.tx.data);
      expect([i.intentId.toString(), i.inputAmount.toString(), i.minOutputAmount.toString(), i.deadline.toString()], s.name).toEqual([s.intent.intentId, s.intent.inputAmount, s.intent.minOutputAmount, s.intent.deadline]);
    }
  });

  it.each([
    ['Sonic S → Base USDC', { symbol: 'S', native: true, amount: 100n * 10n ** 18n }, { toChain: 'Base', recipient: EVM_USER, outputSymbol: 'USDC', minimumOutput: '2', minOutputAmount: 2_000_000n, outputHubAsset: '0x72E852545B024ddCbc5b70C1bCBDAA025164259C' }],
    ['Sonic USDC → Arbitrum ETH', { symbol: 'USDC', native: false, amount: 5_000_000n }, { toChain: 'Arbitrum', recipient: EVM_USER, outputSymbol: 'ETH', minimumOutput: '0.001', minOutputAmount: 10n ** 15n }],
    ['Sonic wS → Stellar XLM', { symbol: 'wS', native: false, amount: 100n * 10n ** 18n }, { toChain: 'Stellar', recipient: STELLAR_USER, outputSymbol: 'XLM', minimumOutput: '5', minOutputAmount: 50_000_000n }],
    ['Sonic USDT → Solana SOL', { symbol: 'USDT', native: false, amount: 5_000_000n }, { toChain: 'Solana', recipient: SOLANA_USER, outputSymbol: 'SOL', minimumOutput: '0.02', minOutputAmount: 20_000_000n }],
    ['Sonic WETH → Sui SUI', { symbol: 'WETH', native: false, amount: 2n * 10n ** 15n }, { toChain: 'Sui', recipient: SUI_USER, outputSymbol: 'SUI', minimumOutput: '1', minOutputAmount: 10n ** 9n }],
  ] as const)('reads %s as a swap with the right amounts, in the vault’s mode and the popup’s', (name, input, out) => {
    const s = swap(name);
    for (const receivers of [{ wallets: WALLETS }, 'shown'] as const) {
      const r = read(txOf(s), { receivers });
      expect(r, name).toMatchObject({
        kind: 'swap',
        asset: { symbol: input.symbol },
        native: input.native,
        amount: input.amount,
        creator: BUILT.routerWallet,
        maxFee: 300_000n * 1_000_000n,
        swap: { ...out, approved: input.amount, inputAmount: input.amount, deadline: NOW_SECONDS + 600n, intentId: BigInt(s.intent.intentId as string) },
      });
      expect(r.kind === 'swap' && 'fee' in r.swap, name).toBe(false);
    }
  });

  it('gives the listing’s own entry for the input', () => {
    const r = read(txOf(USDC_TO_ARBITRUM));
    expect(r.kind === 'swap' && r.asset).toBe(SODAX_SONIC_TOKENS.tokens['0x29219dd400f2Bf60E5a23d13Be72B486D4038894']);
    const s = read(txOf(S_TO_BASE));
    expect(s.kind === 'swap' && s.asset).toBe(SODAX_SONIC_TOKENS.native);
  });
});

describe('what isn’t Sodax’s on Sonic', () => {
  it('is `not_sodax` on another chain id, at another address, or as a contract creation', () => {
    for (const s of BUILT.swaps) {
      for (const chainId of [8453, 42161, 1, 57054, 64165, 14601]) expect(read(txOf(s), {}, chainId), `${s.name} on ${chainId}`).toEqual({ kind: 'not_sodax' });
      for (const to of [OTHER_EVM, SODAX.assetManagers.evm[8453]!, SODAX_SONIC.walletRouter, SODAX.hubWalletFactory, BUILT.routerWallet] as Hex[]) expect(read({ ...txOf(s), to }), `${s.name} to ${to}`).toEqual({ kind: 'not_sodax' });
      expect(read({ ...txOf(s), to: null }), s.name).toEqual({ kind: 'not_sodax' });
    }
  });

  it('reads the address in any letter case as the intents contract', () => {
    expect(read({ ...txOf(S_TO_BASE), to: SODAX_SONIC.intents.toLowerCase() as Hex }).kind).toBe('swap');
  });
});

describe('the call', () => {
  it('is only `createIntent`: another selector on the intents contract (a cancel, a fill, anything) is not read', () => {
    const tx = txOf(USDC_TO_ARBITRUM);
    const intent = intentOf(tx.data);
    const OTHER = unread('unknown_call', 'a Sodax call other than a swap');
    expect(read({ ...tx, data: encodeFunctionData({ abi: INTENTS, functionName: 'cancelIntent', args: [intent] }) })).toEqual(OTHER);
    expect(read({ ...tx, data: encodeFunctionData({ abi: INTENTS, functionName: 'fillIntent', args: [intent, 1n, 1n, 0n] }) })).toEqual(OTHER);
    expect(read({ ...tx, data: `0xdeadbeef${tx.data.slice(10)}` as Hex })).toEqual(OTHER);
    expect(read({ ...tx, data: '0x' })).toEqual(OTHER);
    expect(read({ ...tx, data: tx.data.slice(0, 8) as Hex })).toEqual(OTHER);
  });

  it('has nothing trailing and one canonical encoding', () => {
    const tx = txOf(USDC_TO_ARBITRUM);
    const BAD = unread('unknown_call', 'a Sodax swap that doesn’t decode');
    expect(read({ ...tx, data: `${tx.data}00` as Hex })).toEqual(BAD);
    expect(read({ ...tx, data: `${tx.data}${'00'.repeat(32)}` as Hex })).toEqual(BAD);
    expect(read({ ...tx, data: tx.data.slice(0, -2) as Hex })).toEqual(BAD);
    // The tuple's offset word pointing one word further (a second encoding of the same intent) is refused.
    const shifted = `${tx.data.slice(0, 10)}${(0x40).toString(16).padStart(64, '0')}${'00'.repeat(32)}${tx.data.slice(74)}` as Hex;
    expect(read({ ...tx, data: shifted })).toEqual(BAD);
  });

  it('needs the caller’s listing to have Sonic (its `hub` member), an own property only', () => {
    const NOT_LISTED = unread('unknown_call', 'a Sodax swap on a chain Journear doesn’t list');
    for (const s of BUILT.swaps) {
      expect(read(txOf(s), { listing: MAINNET_DEMO }), s.name).toEqual(NOT_LISTED);
      expect(read(txOf(s), { listing: Object.create({ hub: SODAX_SONIC_TOKENS }, Object.getOwnPropertyDescriptors(MAINNET_DEMO)) }), s.name).toEqual(NOT_LISTED);
    }
  });

  it('needs the receivers: without them nothing is read', () => {
    for (const s of BUILT.swaps) expect(readSodaxSonicIntent(decodedOf(subject(txOf(s))), EVM_USER, { listing: LISTING, nowMs: NOW_MS }), s.name).toEqual(unread('unknown_call', 'a swap whose recipient can’t be checked'));
  });

  it('says `malformed`, with no words, for a signer that isn’t an address, and never throws', () => {
    for (const signer of ['not an address', '0x1234', `0x${'11'.repeat(32)}`]) expect(readSodaxSonicIntent(decodedOf(subject(txOf(S_TO_BASE))), signer, OPTIONS), signer).toEqual(unread('malformed', null));
  });
});

describe('the creator: only the signing address’s own Sodax wallet on Sonic', () => {
  const ANOTHER = unread('wrong_destination', 'a swap created for another wallet');
  it.each([
    ['the user’s own address', EVM_USER],
    ['the user’s hub wallet for 146', sodaxHubWallet(146, from0xHex(EVM_USER))],
    ['the user’s hub wallet on Base', sodaxHubWalletOf('base', EVM_USER)],
    ['a stranger’s router wallet', sodaxSonicRouterWallet(OTHER_EVM)],
    ['the router itself', SODAX_SONIC.walletRouter],
    ['the zero address', ZERO],
  ])('refuses %s', (_what, creator) => {
    for (const s of BUILT.swaps) expect(read(withIntent(s, (i) => ({ ...i, creator: creator as Hex }))), s.name).toEqual(ANOTHER);
  });

  it('is derived from the signer: another signer’s swap is refused, and the same swap for that signer’s own wallet reads', () => {
    const tx = txOf(USDC_TO_ARBITRUM);
    expect(readSodaxSonicIntent(decodedOf(subject(tx)), OTHER_EVM, OPTIONS)).toEqual(ANOTHER);
    const theirs = withIntent(USDC_TO_ARBITRUM, (i) => ({ ...i, creator: sodaxSonicRouterWallet(OTHER_EVM) as Hex, srcAddress: OTHER_EVM }));
    // Theirs to the user's own EVM address: the recipient isn't the signer's in the vault's mode (the wallets are the user's).
    expect(readSodaxSonicIntent(decodedOf(subject(theirs)), OTHER_EVM, { ...OPTIONS, receivers: { wallets: { ...WALLETS, evm: OTHER_EVM } } })).toEqual(unread('wrong_destination', 'a recipient that isn’t yours'));
    expect(readSodaxSonicIntent(decodedOf(subject(withIntent(USDC_TO_ARBITRUM, (i) => ({ ...i, creator: sodaxSonicRouterWallet(OTHER_EVM) as Hex, srcAddress: OTHER_EVM, dstAddress: OTHER_EVM })))), OTHER_EVM, { ...OPTIONS, receivers: { wallets: { ...WALLETS, evm: OTHER_EVM } } })).toMatchObject({ kind: 'swap', creator: sodaxSonicRouterWallet(OTHER_EVM) });
  });
});

describe('the input and the transaction’s value', () => {
  it.each([
    ['a Sonic token the listing doesn’t have (SODA)', '0x7c7d53EEcda37a87ce0D5bf8E0b24512A48dC963'],
    ['Base’s USDC address', '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913'],
    ['a hub asset (Base USDC’s)', '0x72E852545B024ddCbc5b70C1bCBDAA025164259C'],
    ['the intents contract', SODAX_SONIC.intents],
  ])('refuses %s as the input', (_what, token) => {
    expect(read(withIntent(USDC_TO_ARBITRUM, (i) => ({ ...i, inputToken: token as Hex })))).toEqual(unread('unlisted_asset', `the token ${token}`));
  });

  it('reads a `hub` member whose `tokens` is inherited as listing no tokens: S still reads, every token input is refused', () => {
    const hub = Object.assign(Object.create({ tokens: SODAX_SONIC_TOKENS.tokens }) as object, { native: SODAX_SONIC_TOKENS.native }) as typeof SODAX_SONIC_TOKENS;
    expect(hub.tokens).toBe(SODAX_SONIC_TOKENS.tokens);
    const listing = { ...MAINNET_DEMO, hub };
    expect(read(txOf(S_TO_BASE), { listing })).toEqual(read(txOf(S_TO_BASE)));
    expect(read(txOf(S_TO_BASE), { listing })).toMatchObject({ kind: 'swap' });
    for (const s of TOKEN_SWAPS) {
      expect(read(txOf(s)), s.name).toMatchObject({ kind: 'swap' });
      expect(read(txOf(s), { listing }), s.name).toMatchObject({ kind: 'unread', reason: 'unlisted_asset', why: expect.stringMatching(/^the token 0x[0-9a-fA-F]{40}$/u) });
    }
  });

  it('refuses a token intent that also sends S, by one wei or more', () => {
    for (const s of TOKEN_SWAPS) for (const value of [1n, BigInt(s.intent.inputAmount as string)]) expect(read({ ...txOf(s), value }), `${s.name} ${value}`).toEqual(unread('unknown_call', 'a swap sent with the wrong amount of S'));
  });

  it('refuses an S intent whose value is one wei over or under its amount, or 0', () => {
    const tx = txOf(S_TO_BASE);
    for (const value of [tx.value + 1n, tx.value - 1n, 0n, tx.value * 2n]) expect(read({ ...tx, value }), String(value)).toEqual(unread('unknown_call', 'a swap sent with the wrong amount of S'));
  });

  it('refuses a swap of nothing, of S or of a token', () => {
    expect(read(withIntent(S_TO_BASE, (i) => ({ ...i, inputAmount: 0n })))).toEqual(unread('unknown_call', 'a swap of nothing'));
    for (const s of TOKEN_SWAPS) expect(read(withIntent(s, (i) => ({ ...i, inputAmount: 0n }))), s.name).toEqual(unread('unknown_call', 'a swap of nothing'));
  });

  it('reads 1 unit as 1 unit (the smallest swap), for S and a token', () => {
    expect(read(withIntent(S_TO_BASE, (i) => ({ ...i, inputAmount: 1n })))).toMatchObject({ kind: 'swap', amount: 1n, swap: { inputAmount: 1n, approved: 1n } });
    expect(read(withIntent(USDC_TO_ARBITRUM, (i) => ({ ...i, inputAmount: 1n })))).toMatchObject({ kind: 'swap', amount: 1n, swap: { inputAmount: 1n, approved: 1n } });
  });
});

describe('the source: Sonic and the user’s own 20 bytes, so a refund comes straight back', () => {
  it.each([0n, 30n, 23n, 145n, 147n, 57054n, 2n ** 256n - 1n])('refuses source chain %s', (srcChain) => {
    for (const s of BUILT.swaps) expect(read(withIntent(s, (i) => ({ ...i, srcChain }))), s.name).toEqual(unread('wrong_destination', 'a swap that names another source chain'));
  });

  it.each([
    ['another address', OTHER_EVM],
    ['the user’s Sodax wallet on Sonic', sodaxSonicRouterWallet(EVM_USER)],
    ['the user’s address padded to 32 bytes', `0x${'00'.repeat(12)}${EVM_USER.slice(2)}`],
    ['the user’s address with a byte more', `${EVM_USER}00`],
    ['the user’s address a byte short', EVM_USER.slice(0, -2)],
    ['nothing', '0x'],
  ])('refuses %s as the source address', (_what, srcAddress) => {
    for (const s of BUILT.swaps) expect(read(withIntent(s, (i) => ({ ...i, srcAddress: srcAddress as Hex }))), s.name).toEqual(unread('wrong_destination', 'a swap that names another source address'));
  });

  it('takes the source address in any letter case', () => {
    expect(read(withIntent(S_TO_BASE, (i) => ({ ...i, srcAddress: EVM_USER.toLowerCase() as Hex }))).kind).toBe('swap');
  });
});

describe('the destination (the shared check)', () => {
  it('refuses a network the listing doesn’t have; on Sonic itself, an output that isn’t a Sonic token', () => {
    for (const dstChain of [999n, 24n, 0n]) expect(read(withIntent(USDC_TO_ARBITRUM, (i) => ({ ...i, dstChain }))), String(dstChain)).toEqual(unread('wrong_destination', 'a swap to a chain the demo doesn’t list'));
    // 146 is Sonic for a listing with a `hub` member: this fixture's output, Arbitrum ETH's hub asset, is no Sonic token.
    expect(read(withIntent(USDC_TO_ARBITRUM, (i) => ({ ...i, dstChain: 146n })))).toEqual(unread('unknown_call', 'a swap into an asset the demo doesn’t list'));
  });

  it('refuses a recipient that isn’t the user’s own', () => {
    expect(read(withIntent(USDC_TO_ARBITRUM, (i) => ({ ...i, dstAddress: OTHER_EVM })))).toEqual(unread('wrong_destination', 'a recipient that isn’t yours'));
    expect(read(withIntent(USDC_TO_ARBITRUM, (i) => ({ ...i, dstAddress: BUILT.routerWallet as Hex })))).toEqual(unread('wrong_destination', 'a recipient that isn’t yours'));
    expect(read(withIntent(USDC_TO_ARBITRUM, (i) => ({ ...i, dstAddress: `${EVM_USER}00` as Hex })))).toEqual(unread('wrong_destination', 'a recipient of the wrong length'));
  });

  it('refuses an output that isn’t a listed asset of the destination network', () => {
    // Base USDC's hub asset named with Arbitrum as the destination; a Sonic token named as an output.
    for (const outputToken of ['0x72E852545B024ddCbc5b70C1bCBDAA025164259C', '0x29219dd400f2Bf60E5a23d13Be72B486D4038894', ZERO] as Hex[]) expect(read(withIntent(USDC_TO_ARBITRUM, (i) => ({ ...i, outputToken }))), outputToken).toEqual(unread('unknown_call', 'a swap into an asset the demo doesn’t list'));
  });
});

describe('the terms (the shared check, with its own cases here)', () => {
  it('refuses a named solver', () => {
    for (const s of BUILT.swaps) expect(read(withIntent(s, (i) => ({ ...i, solver: OTHER_EVM }))), s.name).toEqual(unread('unknown_call', 'a swap only a named solver can fill'));
  });

  it('refuses partial fills', () => {
    for (const s of BUILT.swaps) expect(read(withIntent(s, (i) => ({ ...i, allowPartialFill: true }))), s.name).toEqual(unread('unknown_call', 'a swap that can be partly filled'));
  });

  const arrayOf = (...entries: Hex[]): Hex =>
    `0x00${encodeAbiParameters(parseAbiParameters('((uint8 dataType, bytes data)[] data)'), [{ data: entries.map((e) => ({ dataType: Number.parseInt(e.slice(2, 4), 16), data: `0x${e.slice(4)}` as Hex })) }]).slice(2)}` as Hex;
  const DATA: readonly [string, Hex][] = [
    ['a fee entry', feeEntry(1000n, FIXTURE_FEE_RECEIVER)],
    ['a hook entry', feeEntry(1000n, FIXTURE_FEE_RECEIVER, { type: 2 })],
    ['a delivery entry', feeEntry(1000n, FIXTURE_FEE_RECEIVER, { type: 3 })],
    ['an array', arrayOf(feeEntry(1000n, FIXTURE_FEE_RECEIVER))],
    ['an empty array', arrayOf()],
    ['an unknown type', feeEntry(1000n, FIXTURE_FEE_RECEIVER, { type: 7 })],
    ['one zero byte', '0x00'],
  ];
  it.each(DATA)('refuses any intent data: %s, in both modes', (_what, data) => {
    for (const s of BUILT.swaps) for (const receivers of [{ wallets: WALLETS }, 'shown'] as const) expect(read(withIntent(s, (i) => ({ ...i, data })), { receivers }), s.name).toEqual(unread('unknown_call', 'a swap carrying a fee or delivery data'));
  });

  it('reads one partner fee only when asked to: what leaves is the input and the fee, S’s sent as the value', () => {
    const asked = { ...OPTIONS, fees: 'read' } as unknown as SodaxSonicIntentOptions;
    for (const s of BUILT.swaps) {
      const amount = BigInt(s.intent.inputAmount as string);
      for (const fee of [1n, amount]) {
        const tx = withIntent(s, (i) => ({ ...i, data: feeEntry(fee, FIXTURE_FEE_RECEIVER) }));
        const paid = s === S_TO_BASE ? { ...tx, value: amount + fee } : tx;
        const r = readSodaxSonicIntent(decodedOf(subject(paid)), EVM_USER, asked);
        if (r.kind !== 'swap') {
          // S spent by another of the fixtures: its value is the input alone.
          expect(r, `${s.name} fee ${fee}`).toEqual(unread('unknown_call', 'a swap sent with the wrong amount of S'));
          continue;
        }
        expect(r.amount, `${s.name} fee ${fee}`).toBe(amount + fee);
        expect(r.swap.fee).toEqual({ amount: fee, receiver: FIXTURE_FEE_RECEIVER });
        expect(readSodaxSonicIntent(decodedOf(subject(paid)), EVM_USER, OPTIONS).kind).toBe('unread');
      }
    }
  });

  describe('the deadline', () => {
    const at = (deadline: bigint, receivers: SodaxSonicIntentOptions['receivers'] = { wallets: WALLETS }) => read(withIntent(USDC_TO_ARBITRUM, (i) => ({ ...i, deadline })), { receivers });
    const LATE = unread('unknown_call', DEADLINE_WHY);

    it('refuses no deadline (0, which never expires), in both modes', () => {
      expect(at(0n)).toEqual(LATE);
      expect(at(0n, 'shown')).toEqual(LATE);
    });

    it('refuses a deadline that is now, or past (vault)', () => {
      expect(at(NOW_SECONDS)).toEqual(LATE);
      expect(at(NOW_SECONDS - 1n)).toEqual(LATE);
      expect(at(1n)).toEqual(LATE);
    });

    it('reads one second ahead and exactly an hour ahead (vault)', () => {
      expect(at(NOW_SECONDS + 1n)).toMatchObject({ kind: 'swap', swap: { deadline: NOW_SECONDS + 1n } });
      expect(at(NOW_SECONDS + 3_600n)).toMatchObject({ kind: 'swap', swap: { deadline: NOW_SECONDS + 3_600n } });
    });

    it('refuses 3,601 seconds ahead and beyond (vault), and reads the same with `shown`', () => {
      for (const deadline of [NOW_SECONDS + 3_601n, NOW_SECONDS + 86_400n, 2n ** 256n - 1n]) {
        expect(at(deadline), String(deadline)).toEqual(LATE);
        expect(at(deadline, 'shown'), String(deadline)).toMatchObject({ kind: 'swap', swap: { deadline } });
      }
      // 'shown' also reads one that has passed (the popup's clock is the device's).
      expect(at(NOW_SECONDS, 'shown')).toMatchObject({ kind: 'swap' });
    });

    it('rounds the server time down to a second: a deadline in the current second is now', () => {
      expect(read(withIntent(USDC_TO_ARBITRUM, (i) => ({ ...i, deadline: NOW_SECONDS })), { nowMs: NOW_MS + 999 })).toEqual(LATE);
      expect(read(withIntent(USDC_TO_ARBITRUM, (i) => ({ ...i, deadline: NOW_SECONDS + 3_600n })), { nowMs: NOW_MS + 999 })).toMatchObject({ kind: 'swap' });
    });
  });

  it('reads the minimum output and the intent id as they are, without checking them', () => {
    expect(read(withIntent(USDC_TO_ARBITRUM, (i) => ({ ...i, minOutputAmount: 0n, intentId: 0n })))).toMatchObject({ kind: 'swap', swap: { minOutputAmount: 0n, minimumOutput: '0', intentId: 0n } });
    expect(read(withIntent(USDC_TO_ARBITRUM, (i) => ({ ...i, minOutputAmount: 2n ** 256n - 1n })))).toMatchObject({ kind: 'swap', swap: { minOutputAmount: 2n ** 256n - 1n } });
  });
});

/** The five outputs' decimals on their own networks (USDC on Base, ETH on Arbitrum, XLM, SOL, SUI). */
const OUTPUT_DECIMALS: Readonly<Record<string, number>> = { USDC: 6, ETH: 18, XLM: 7, SOL: 9, SUI: 9 };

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
  // The whole signed transaction, every byte, two masks, from each fixture and from six seeds one rule away from it
  // (another creator, source chain 147, another source address, a named solver, partial fills, one byte of data). A
  // seed is never read, and a change either isn't read (not Sodax's, unread, or no transaction at all) or reads the
  // fixture's own swap. Every field a rule checks is the fixture's: the call's target and chain, the intent's creator,
  // tokens, chains, source address, solver, partial fill and data (and, in the vault's mode, its recipient). Only what
  // the reader reads without checking may differ (the intent id, the minimum output, the deadline within its hour, the
  // network fee, and a token's input amount, which the caller values and the exact approval bounds), each exactly as
  // the changed bytes say. S's amount is its value. With 'shown' (not a check: the vault has read the same bytes
  // first) the recipient and the deadline are only read, so they may differ there too, as the bytes say. So dropping
  // any one rule fails this test on its own.
  const SEEDS: readonly [string, (i: Intent) => Intent][] = [
    ['the fixture', (i) => i],
    ['another creator', (i) => ({ ...i, creator: sodaxSonicRouterWallet(OTHER_EVM) as Hex })],
    ['source chain 147', (i) => ({ ...i, srcChain: 147n })],
    ['another source address', (i) => ({ ...i, srcAddress: OTHER_EVM })],
    ['a named solver', (i) => ({ ...i, solver: OTHER_EVM })],
    ['partial fills', (i) => ({ ...i, allowPartialFill: true })],
    ['one byte of data', (i) => ({ ...i, data: '0x00' })],
  ];
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  it('is never a different accepted reading', { timeout: 600_000 }, () => {
    let read = 0;
    for (const s of BUILT.swaps) {
      const original = subject(txOf(s));
      const want = readSodaxSonicIntent(decodedOf(original), EVM_USER, OPTIONS);
      expect(want.kind, s.name).toBe('swap');
      if (want.kind !== 'swap') continue;
      const first = intentOf(txOf(s).data);
      for (const [seedName, change] of SEEDS) {
        const seed = subject(withIntent(s, change));
        if (seedName !== 'the fixture') for (const receivers of [{ wallets: WALLETS }, 'shown'] as const) expect(readSodaxSonicIntent(decodedOf(seed), EVM_USER, { ...OPTIONS, receivers }).kind, `${s.name}, ${seedName}`).toBe('unread');
        for (const [i, mask, bytes] of flips(seed.bytes, [0xff, 0x01])) {
          let tx: DecodedEvmTx;
          try {
            tx = decodedOf({ ...seed, bytes });
          } catch {
            continue;
          }
          for (const receivers of [{ wallets: WALLETS }, 'shown'] as const) {
            const got = readSodaxSonicIntent(tx, EVM_USER, { ...OPTIONS, receivers });
            if (got.kind !== 'swap') continue;
            read++;
            const at = `${s.name}, ${seedName}, byte ${i} mask ${mask}, ${receivers === 'shown' ? 'shown' : 'wallets'}`;
            const intent = intentOf(tx.data as Hex);
            // What the rules check: the fixture's own, whatever the seed.
            expect([tx.chainId, same(tx.to ?? '', SODAX_SONIC.intents)], at).toEqual([146n, true]);
            for (const k of ['creator', 'inputToken', 'outputToken', 'srcAddress', 'solver', 'data', ...(receivers === 'shown' ? [] : (['dstAddress'] as const))] as const) expect(same(intent[k], first[k]), `${at}: ${k}`).toBe(true);
            expect([intent.srcChain, intent.dstChain, intent.allowPartialFill], at).toEqual([first.srcChain, first.dstChain, first.allowPartialFill]);
            if (receivers !== 'shown') expect(intent.deadline > NOW_SECONDS && intent.deadline <= NOW_SECONDS + 3_600n, at).toBe(true);
            expect(tx.value, `${at}: the value`).toBe(want.native ? intent.inputAmount : 0n);
            expect(got, at).toEqual({
              ...want,
              amount: intent.inputAmount,
              maxFee: tx.maxFeeWei,
              swap: { ...want.swap, inputAmount: intent.inputAmount, approved: intent.inputAmount, intentId: intent.intentId, minOutputAmount: intent.minOutputAmount, minimumOutput: got.swap.minimumOutput, deadline: intent.deadline, ...(receivers === 'shown' ? { recipient: got.swap.recipient } : {}) },
            });
            // The minimum is the changed one, shown in the output's own decimals.
            expect(got.swap.minimumOutput, at).toBe(formatUnits(intent.minOutputAmount, OUTPUT_DECIMALS[got.swap.outputSymbol]!));
          }
        }
      }
    }
    // The control: some changes (the intent id's bytes, at least) are read.
    expect(read).toBeGreaterThan(0);
  });
});

describe('what the reading rests on (SODAX_SONIC_INTENT_READING)', () => {
  it('equals the upgrade watch’s `sodax-intents` record, and the code the partner fee was read from', async () => {
    const { REVIEWED_PROGRAM_RECORD } = await import('../../../scripts/lib/reviewed-programs-record.ts');
    const record = REVIEWED_PROGRAM_RECORD.programs.find((p) => p.id === SODAX_SONIC_INTENT_READING.code);
    expect(record).toMatchObject({ kind: 'evm-proxy', network: 'sonic', proxy: SODAX_SONIC_INTENT_READING.proxy, implementation: SODAX_SONIC_INTENT_READING.implementation, implementationCodeHash: SODAX_SONIC_INTENT_READING.implementationCodeHash });
    expect(SODAX_SONIC_INTENT_READING.proxy).toBe(SODAX_SONIC.intents.toLowerCase());
    const { code, proxy, implementation, implementationCodeHash, source, sourceSha256 } = SODAX_FEE_READING;
    expect(SODAX_SONIC_INTENT_READING).toMatchObject({ code, proxy, implementation, implementationCodeHash, source });
    // The fee reading's two files, and AddressLib.sol (the refund's and a Sonic payout's address decoding) beside them.
    expect(SODAX_SONIC_INTENT_READING.sourceSha256).toEqual({ ...sourceSha256, 'AddressLib.sol': '13a9064c046d3f3ada662a17cdae341b36078470e1af5190146b446815eddc7c' });
  });

  it('is frozen, with every line range in order', () => {
    expect(Object.isFrozen(SODAX_SONIC_INTENT_READING) && Object.isFrozen(SODAX_SONIC_INTENT_READING.sourceSha256) && Object.isFrozen(SODAX_SONIC_INTENT_READING.lines)).toBe(true);
    expect(Object.keys(SODAX_SONIC_INTENT_READING.lines).sort()).toEqual(Object.keys(SODAX_SONIC_INTENT_READING.sourceSha256).sort());
    for (const [file, ranges] of Object.entries(SODAX_SONIC_INTENT_READING.lines)) {
      expect(Object.isFrozen(ranges), file).toBe(true);
      for (const [what, range] of Object.entries(ranges)) {
        const m = /^(\d+)-(\d+)$/u.exec(range);
        expect(m && Number(m[1]) <= Number(m[2]), `${file} ${what}`).toBe(true);
      }
    }
    expect(SODAX_SONIC_INTENT_READING.date).toBe('2026-12-21');
  });
});

describe('nothing switches on', () => {
  it('no package entry exports the reader or the shared checks', async () => {
    // Every entry the package's `exports` names, as a partner or another package imports it.
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { exports: Record<string, string> };
    const paths = Object.values(pkg.exports).filter((p) => p.endsWith('.ts'));
    expect(paths.length).toBe(Object.keys(pkg.exports).length);
    expect(paths).toContain('./src/decode/index.ts');
    const entries: (readonly [string, object])[] = [];
    for (const p of paths) entries.push([p, (await import(new URL(`../${p.slice(2)}`, import.meta.url).href)) as object] as const);
    for (const [p, e] of entries) for (const name of ['readSodaxSonicIntent', 'SODAX_CREATE_INTENT', 'addressOf', 'bytesOf', 'checkSwapDestination', 'checkSwapTerms', 'decodeOr', 'reading', 'tokenOf', 'uintOf', 'unknownCall', 'wrongDestination']) expect(Object.hasOwn(e, name), `${p} ${name}`).toBe(false);
  });

  it('the demo without its Sonic config refuses every one of these swaps', () => {
    for (const s of BUILT.swaps) for (const recipients of [{ wallets: WALLETS }, 'shown'] as const) expect(assessMainnetDemo(subject(txOf(s)), NOW_MS, undefined, recipients).ok, s.name).toBe(false);
  });
});
