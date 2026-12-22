// The Sodax Solana deposit reader (piece M6b, readSodaxSolanaDeposit; nothing calls it yet). Two kinds of fixture:
// - sodax-solana-deposits.json: real Solana mainnet deposits by other users (capture-sodax-solana-deposits.mjs, two or
//   three providers agreeing, public chain data), each with the details read back from the hub transaction Sodax's
//   relay names (two Sonic providers). Self-checking twice: each signature verifies over the message with the signer's
//   own key, and the details hash to the signed 32 bytes. They pin the layout, the binding and what the program then
//   does (its inner instructions), and the refusals the M6 plan names;
// - built here, never signed or sent: the two real SDK-shaped deposits re-made for a made-up user (the builder
//   rebuilds each real one byte for byte first), with hub calls for readings no real deposit has (a swap or bridge to a
//   network Journear lists, no fee).
// Then the M6 plan's hostile tests (section 5: the envelope, the details, the binding), each a mutation of a passing
// deposit with its exact refusal, and a one-byte mutation fuzz over the message and the details.
import { ed25519 } from '@noble/curves/ed25519';
import { keccak_256 } from '@noble/hashes/sha3';
import { base58 } from '@scure/base';
import { type Hex, encodeAbiParameters, encodeFunctionData, parseAbi, parseAbiParameters } from 'viem';
import { describe, expect, it } from 'vitest';
import { STRKEY_VERSION, decodeStrKey } from '../src/addresses.ts';
import { base64Decode, toHex } from '../src/bytes.ts';
import { MAINNET_DEMO } from '../src/mainnet-demo.ts';
import { SOLANA_DEVNET_GENESIS_HASH, SOLANA_MAINNET_GENESIS_HASH, SOLANA_MAX_TRANSACTION_BYTES, type SolanaMessage, decodeSolanaMessage, decodeSolanaTransaction } from '../src/solana/codec.ts';
import { sodaxSolanaHubMessage, solanaProgramDataAddress } from '../src/solana/sodax.ts';
import { SOLANA_NATIVE_MINT, SOLANA_TOKEN_2022_PROGRAM, SOLANA_TOKEN_PROGRAM as SOLANA_TOKEN_PROGRAM_ID, solanaProgramAddress, solanaTokenAccount } from '../src/solana/token.ts';
import { SODAX, type SodaxSolanaReadOptions, readSodaxDeposit, readSodaxSolanaDeposit, sodaxHubWalletOf, sodaxNetworkById } from '../src/sodax-deposit.ts';
import { REVIEWED_SODAX_LISTING } from '../src/sodax-hub-assets.ts';
import type { SodaxSolanaNetwork } from '../src/sodax-networks.ts';
import REAL from './fixtures/sodax-solana-deposits.json' with { type: 'json' };
import { EVM_USER, HUB_APPROVE_ABI, HUB_TRANSFER_ABI, HUB_VAULT_ABI, SDK_FIXTURES, WALLETS, callsDataWith, feeEntry, swapDataWith } from './sodax-subjects.ts';

const SOLANA = sodaxNetworkById('solana') as SodaxSolanaNetwork;
const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const USDT_MINT = 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB';
const AM = SOLANA.assetManager.program;
/** The made-up user of the SDK fixtures (capture-sodax-requests.mjs), and someone else. */
const USER = SDK_FIXTURES.solanaUser;
const OTHER = 'GQfGhEZAygXHyvqKG5D8nCyJAzEcSvxezp8w8zcdBHL2';
const HUB_WALLET = sodaxHubWalletOf('solana', USER);
const NOW_MS = Date.UTC(2026, 11, 18, 12);
const DEADLINE = BigInt(NOW_MS / 1000 + 600);
const WALLETS_SOLANA = { ...WALLETS, solana: USER };
const OPTIONS: SodaxSolanaReadOptions = { listing: REVIEWED_SODAX_LISTING, receivers: { wallets: WALLETS_SOLANA }, nowMs: NOW_MS };
const SOL_HUB = REVIEWED_SODAX_LISTING.solana!.native.sodaxHubAsset as Hex;
const SOL_USDC_HUB = REVIEWED_SODAX_LISTING.solana!.tokens[USDC_MINT]!.sodaxHubAsset as Hex;
const BASE_USDC_HUB: Hex = '0x72E852545B024ddCbc5b70C1bCBDAA025164259C';
const STELLAR_USDC_HUB: Hex = '0x348007B53F25A9A857aB8eA81ec9E3CCBCf440f2';
const SUI_USDC_HUB: Hex = '0x5635369c8a29A081d26C2e9e28012FCa548BA0Cb';
const ARBITRUM_USDC_HUB: Hex = '0xdB7BdA65c3a1C51D64dC4444e418684677334109';

type Real = Omit<(typeof REAL.transactions)[number], 'details'> & { readonly details: string | null };
const real = (prefix: string): Real => (REAL.transactions as readonly Real[]).find((t) => t.signature.startsWith(prefix))!;
const wireOf = (t: Real) => decodeSolanaTransaction(base64Decode(t.transaction));
const fromHex = (h: string): Uint8Array => Uint8Array.from(Buffer.from(h.replace(/^0x/u, ''), 'hex'));
const read = (m: SolanaMessage, o: Partial<SodaxSolanaReadOptions> = {}, signer = USER, genesis = SOLANA_MAINNET_GENESIS_HASH) => readSodaxSolanaDeposit(m, genesis, signer, { ...OPTIONS, ...o });
const unread = (reason: string, why: string | null) => ({ kind: 'unread', reason, why });
const wrong = (why: string) => unread('wrong_destination', why);
const unknown = (why: string) => unread('unknown_call', why);
const SHAPE = unknown('a Sodax deposit of an unexpected shape');

// ---- a message encoder (the codec only decodes): legacy or v0, no lookup table ----

function shortvec(n: number): number[] {
  const out: number[] = [];
  do {
    out.push((n & 0x7f) | (n > 0x7f ? 0x80 : 0));
    n >>>= 7;
  } while (n > 0);
  return out;
}
function encodeMessage(m: SolanaMessage): Uint8Array {
  const out: number[] = [];
  if (m.version === 0) out.push(0x80);
  out.push(m.header.numRequiredSignatures, m.header.numReadonlySigned, m.header.numReadonlyUnsigned);
  out.push(...shortvec(m.accountKeys.length));
  for (const k of m.accountKeys) out.push(...k);
  out.push(...m.recentBlockhash);
  out.push(...shortvec(m.instructions.length));
  for (const ix of m.instructions) out.push(ix.programIndex, ...shortvec(ix.accounts.length), ...ix.accounts, ...shortvec(ix.data.length), ...ix.data);
  if (m.version === 0) out.push(...shortvec(m.lookupTables));
  return Uint8Array.from(out);
}

type Mutable = { -readonly [K in keyof SolanaMessage]: any };
/** A writable copy of a message, changed by `f`. */
const changed = (m: SolanaMessage, f: (t: Mutable) => void): SolanaMessage => {
  const t = structuredClone(m) as Mutable;
  f(t);
  return t as SolanaMessage;
};
const keyIndex = (m: SolanaMessage, address: string): number => m.accountKeys.findIndex((k) => base58.encode(k) === address);
/** The message with the key `from` replaced by `to` wherever it is named. */
const swapKey = (m: SolanaMessage, from: string, to: string) => changed(m, (t) => (t.accountKeys[keyIndex(m, from)] = base58.decode(to)));
/** The message with seat `seat` of the transfer naming `address` (an existing key, or a new read-only one at the end). */
const withSeat = (m: SolanaMessage, seat: number, address: string) =>
  changed(m, (t) => {
    let i = keyIndex(m, address);
    if (i < 0) {
      t.accountKeys.push(base58.decode(address));
      t.header.numReadonlyUnsigned += 1;
      i = t.accountKeys.length - 1;
    }
    t.instructions[2].accounts[seat] = i;
  });
/** The transfer's data (76 bytes) with its parts changed. */
function transferData(o: { amount: bigint; to: Uint8Array; hash: Uint8Array; toLen?: number; hashLen?: number; discriminator?: string }): Uint8Array {
  const b = Buffer.alloc(8 + 8 + 4 + o.to.length + 4 + o.hash.length);
  b.write(o.discriminator ?? 'a334c8e78c0345ba', 0, 'hex');
  b.writeBigUInt64LE(o.amount, 8);
  b.writeUInt32LE(o.toLen ?? o.to.length, 16);
  Buffer.from(o.to).copy(b, 20);
  b.writeUInt32LE(o.hashLen ?? o.hash.length, 20 + o.to.length);
  Buffer.from(o.hash).copy(b, 24 + o.to.length);
  return Uint8Array.from(b);
}
const transferOf = (m: SolanaMessage) => {
  const d = Buffer.from(m.instructions[2]!.data);
  return { amount: d.readBigUInt64LE(8), to: Uint8Array.from(d.subarray(20, 40)), hash: Uint8Array.from(d.subarray(44, 76)) };
};
const withTransfer = (m: SolanaMessage, o: Partial<Parameters<typeof transferData>[0]>) => changed(m, (t) => (t.instructions[2].data = transferData({ ...transferOf(m), ...o })));
const withData = (m: SolanaMessage, data: Uint8Array) => changed(m, (t) => (t.instructions[2].data = data));

// ---- hub calls for the built deposits ----

const INTENTS = parseAbi([
  'function createIntent((uint256 intentId, address creator, address inputToken, address outputToken, uint256 inputAmount, uint256 minOutputAmount, uint256 deadline, bool allowPartialFill, uint256 srcChain, uint256 dstChain, bytes srcAddress, bytes dstAddress, address solver, bytes data) intent)',
]);
const CALLS = parseAbiParameters('(address,uint256,bytes)[]');
const USER_BYTES = `0x${toHex(base58.decode(USER))}` as Hex;
function swapDetails(hubAsset: Hex, amount: bigint, dstChain: bigint, outputToken: Hex, dstAddress: Hex): Hex {
  const approve = encodeFunctionData({ abi: HUB_APPROVE_ABI, functionName: 'approve', args: [SODAX.intents as Hex, amount] });
  const intent = encodeFunctionData({
    abi: INTENTS,
    functionName: 'createIntent',
    args: [{ intentId: 7n, creator: HUB_WALLET as Hex, inputToken: hubAsset, outputToken, inputAmount: amount, minOutputAmount: 900_000n, deadline: DEADLINE, allowPartialFill: false, srcChain: 1n, dstChain, srcAddress: USER_BYTES, dstAddress, solver: '0x0000000000000000000000000000000000000000', data: '0x' }],
  });
  return encodeAbiParameters(CALLS, [[[hubAsset, 0n, approve], [SODAX.intents as Hex, 0n, intent]]]);
}
function bridgeDetails(amount: bigint, dstHub: Hex, dstDecimals: number, recipient: Hex): Hex {
  const v = SODAX.bridge.vault as Hex;
  const withdrawn = amount * 10n ** 12n;
  return encodeAbiParameters(CALLS, [
    [
      [SOL_USDC_HUB, 0n, encodeFunctionData({ abi: HUB_APPROVE_ABI, functionName: 'approve', args: [v, amount] })],
      [v, 0n, encodeFunctionData({ abi: HUB_VAULT_ABI, functionName: 'deposit', args: [SOL_USDC_HUB, amount] })],
      [v, 0n, encodeFunctionData({ abi: HUB_VAULT_ABI, functionName: 'withdraw', args: [dstHub, withdrawn] })],
      [SODAX.bridge.hubAssetManager as Hex, 0n, encodeFunctionData({ abi: HUB_TRANSFER_ABI, functionName: 'transfer', args: [dstHub, recipient, withdrawn / 10n ** BigInt(18 - dstDecimals), '0x'] })],
    ],
  ]);
}

// ---- the built deposits: the two real SDK-shaped ones, re-made for USER ----

const SOL_REAL = real('fFCGe4g5');
const USDC_REAL = real('7GemBG7a');

/** A real SDK-shaped deposit re-made: the signer (and, for a token, its token account), the amount, `to` and the hash. */
function remade(t: Real, o: { signer: string; amount: bigint; details: Hex; mint?: string }): SolanaMessage {
  const m = wireOf(t).message;
  const from = base58.encode(m.accountKeys[0]!);
  let out = swapKey(m, from, o.signer);
  if (o.mint) out = swapKey(out, solanaTokenAccount(from, o.mint)!, solanaTokenAccount(o.signer, o.mint)!);
  return withTransfer(out, { amount: o.amount, to: fromHex(sodaxHubWalletOf('solana', o.signer)), hash: keccak_256(fromHex(o.details)) });
}

const SOL_SWAP_DATA = swapDetails(SOL_HUB, 50_000_000n, 30n, BASE_USDC_HUB, EVM_USER.toLowerCase() as Hex);
const SOL_SWAP = remade(SOL_REAL, { signer: USER, amount: 50_000_000n, details: SOL_SWAP_DATA });
const USDC_SWAP_DATA = swapDetails(SOL_USDC_HUB, 1_000_000n, 30n, '0x70178089842Be7f8E4726b33F0D1569dB8021fAa', EVM_USER.toLowerCase() as Hex);
const USDC_SWAP = remade(USDC_REAL, { signer: USER, amount: 1_000_000n, details: USDC_SWAP_DATA, mint: USDC_MINT });
const USDC_BRIDGE_DATA = bridgeDetails(1_000_000n, BASE_USDC_HUB, 6, EVM_USER.toLowerCase() as Hex);
const USDC_BRIDGE = remade(USDC_REAL, { signer: USER, amount: 1_000_000n, details: USDC_BRIDGE_DATA, mint: USDC_MINT });
const BUILT: readonly (readonly [string, SolanaMessage, Hex])[] = [
  ['SOL → Base USDC (swap)', SOL_SWAP, SOL_SWAP_DATA],
  ['USDC → Base ETH (swap)', USDC_SWAP, USDC_SWAP_DATA],
  ['USDC → Base USDC (bridge)', USDC_BRIDGE, USDC_BRIDGE_DATA],
];
const dataOf = (name: string): Uint8Array => fromHex(BUILT.find(([n]) => n === name)![2]);

describe('the row', () => {
  it('pins Solana mainnet’s accounts, each derived again offline from its seeds', () => {
    const am = base58.decode(AM);
    const pda = (seeds: (string | Uint8Array)[], program: Uint8Array) => base58.encode(solanaProgramAddress(seeds.map((s) => (typeof s === 'string' ? new TextEncoder().encode(s) : s)), program)!);
    expect(SOLANA.genesisHash).toBe(SOLANA_MAINNET_GENESIS_HASH);
    expect(SOLANA.relayChainId).toBe(1);
    expect(solanaProgramDataAddress(AM)).toBe(SOLANA.assetManager.programData);
    expect(solanaProgramDataAddress(SOLANA.connection.program)).toBe(SOLANA.connection.programData);
    expect(pda(['config-seed'], am)).toBe(SOLANA.config);
    expect(pda(['vault_native'], am)).toBe(SOLANA.nativeVault);
    expect(pda(['dapp_authority'], am)).toBe(SOLANA.authority);
    expect(pda(['config'], base58.decode(SOLANA.connection.program))).toBe(SOLANA.connection.config);
    expect(Object.keys(SOLANA.tokenVaults)).toEqual([USDC_MINT]);
    for (const [mint, vault] of Object.entries(SOLANA.tokenVaults)) expect(pda(['vault_seed', base58.decode(mint)], am), mint).toBe(vault);
    // What the asset manager hands deposits to: the hub chain and the hub asset manager the bridge pins.
    expect(SOLANA.hub).toEqual({ chainId: 146, assetManager: SODAX.bridge.hubAssetManager });
  });

  it('lists only mints it has a vault for: every token the reviewed listing has on Solana has its pinned vault', () => {
    expect(Object.keys(REVIEWED_SODAX_LISTING.solana!.tokens).every((m) => Object.hasOwn(SOLANA.tokenVaults, m))).toBe(true);
    expect(Object.keys(MAINNET_DEMO.solana.tokens).every((m) => Object.hasOwn(SOLANA.tokenVaults, m))).toBe(true);
  });

  it('keeps the hub wallet formula for relay id 1 (the vectors M1 pinned, and every real SDK-shaped deposit’s `to`)', () => {
    for (const t of [SOL_REAL, USDC_REAL, real('2GJgJEHJ'), real('5RbgT5Mj'), real('iAjeSBhb')]) {
      const m = wireOf(t).message;
      expect(`0x${toHex(transferOf(m).to)}`.toLowerCase(), t.signature).toBe(sodaxHubWalletOf('solana', base58.encode(m.accountKeys[0]!)).toLowerCase());
    }
  });
});

describe('the recorded deposits', () => {
  it('are real, self-checking and whole: each signature verifies, the details hash to the signed bytes, two or more providers agreed', () => {
    expect(REAL.transactions.length).toBeGreaterThanOrEqual(9);
    for (const t of REAL.transactions) {
      const w = wireOf(t);
      expect(ed25519.verify(w.signatures[0]!, w.messageBytes, w.message.accountKeys[0]!), t.signature).toBe(true);
      expect(base58.encode(w.signatures[0]!)).toBe(t.signature);
      expect(t.status).toBe('success');
      expect(t.providers.length, t.signature).toBeGreaterThanOrEqual(2);
      if (t.details !== null) {
        expect(toHex(keccak_256(fromHex(t.details))), t.signature).toBe(toHex(transferOf(w.message).hash));
        // The relay's view of the message the asset manager sent is the one built from the signed bytes.
        const tr = transferOf(w.message);
        const sol = base58.encode(w.message.instructions[2]!.accounts.map((i) => w.message.accountKeys[i]!)[3]!) === SOLANA.nativeVault;
        const token = sol ? new Uint8Array(32) : w.message.accountKeys[w.message.instructions[2]!.accounts[7]!]!;
        expect(t.hub!.message, t.signature).toBe(toHex(sodaxSolanaHubMessage({ token, from: w.message.accountKeys[0]!, to: tr.to, amount: tr.amount, hash: tr.hash })));
      }
    }
  });

  it('include amounts whose leading byte is 0x80 or more (the hub message’s RLP scalar)', () => {
    for (const p of ['5RbgT5Mj', 'iAjeSBhb']) {
      const hex = BigInt(real(p).amount).toString(16);
      expect(Number.parseInt(hex.length % 2 ? `0${hex[0]}` : hex.slice(0, 2), 16), p).toBeGreaterThanOrEqual(0x80);
    }
  });
});

describe('the recorded deposits, read', () => {
  const readReal = (t: Real, o: Partial<SodaxSolanaReadOptions> = {}) => {
    const m = wireOf(t).message;
    return read(m, { receivers: 'shown', fees: 'read', nowMs: Date.parse(t.time), ...(t.details === null ? {} : { data: fromHex(t.details) }), ...o }, base58.encode(m.accountKeys[0]!));
  };
  const SHOWN_SHAPE = unknown('a Sodax deposit of an unexpected shape');

  it('the SDK-shaped ones read with the reviewed listing, read for showing (each user’s own deposit)', () => {
    expect(readReal(real('fFCGe4g5'))).toMatchObject({ kind: 'swap', native: true, amount: 5_000_000_000n, maxFee: 5_000n, swap: { toChain: 'BNB Chain', outputSymbol: 'BNB', approved: 5_000_000_000n, inputAmount: 4_995_000_000n } });
    expect(readReal(real('7GemBG7a'))).toMatchObject({ kind: 'bridge', native: false, amount: 100_008_500n, bridge: { symbol: 'USDC', amount: '100.0085', fromChain: 'Solana', toChain: 'Optimism' } });
    expect(readReal(real('5RbgT5Mj'))).toMatchObject({ kind: 'swap', native: true, amount: 3_000_000_000n, swap: { toChain: 'BNB Chain', outputSymbol: 'BNB' } });
    // A SOL bridge and a USDC swap to a network the reviewed listing doesn't have: the shared hub-call rules refuse them.
    expect(readReal(real('2GJgJEHJ'))).toEqual(unknown('a bridge of an asset other than USDC'));
    expect(readReal(real('iAjeSBhb'))).toEqual(wrong('a swap to a chain the demo doesn’t list'));
    // The demo's listing (Base, Arbitrum, Stellar, Sui, Solana) has none of these destinations.
    expect(readReal(real('fFCGe4g5'), { listing: MAINNET_DEMO })).toEqual(wrong('a swap to a chain the demo doesn’t list'));
  });

  it('refuses the rest as the M6 plan says: instructions added, no hash, a token with no listing', () => {
    expect(readReal(real('3hEdZ5Cb'))).toEqual(SHOWN_SHAPE);
    expect(wireOf(real('3hEdZ5Cb')).message.instructions.length).toBe(5);
    expect(readReal(real('4km3KgyB'))).toEqual(SHOWN_SHAPE);
    expect(wireOf(real('4km3KgyB')).message.instructions[2]!.data.length).toBe(44);
    expect(readReal(real('5ez9kNLY'))).toEqual(unread('unlisted_asset', `the token ${USDT_MINT}`));
    expect(readReal(real('3f848qUL'))).toEqual(unread('unlisted_asset', 'the token 3rSPCLNEF7Quw4wX8S1NyKivELoyij8eYA2gJwBgt4V5'));
  });

  it('without the details, `needs_data` whose `maxFee` is exactly the fee the chain charged, and whose hash the hub transaction’s details match', () => {
    for (const p of ['fFCGe4g5', '7GemBG7a', '2GJgJEHJ', '5RbgT5Mj', 'iAjeSBhb']) {
      const t = real(p);
      const r = readReal({ ...t, details: null });
      expect(r, p).toMatchObject({ kind: 'needs_data', chain: 'solana', amount: BigInt(t.amount), maxFee: BigInt(t.fee) });
      expect(r.kind === 'needs_data' && r.hash, p).toBe(`0x${toHex(keccak_256(fromHex(t.details!)))}`);
    }
    expect(real('2GJgJEHJ').fee).toBe(75_000);
  });

  it('what the program then did matches what the reading hands the test run: the amount into the pinned vault, then `send_message` with that hub message', () => {
    for (const p of ['fFCGe4g5', '7GemBG7a', '5RbgT5Mj']) {
      const t = real(p);
      const r = readReal(t);
      if (r.kind !== 'swap' && r.kind !== 'bridge') throw new Error(p);
      expect(t.innerInstructions.map((x) => x.index), p).toEqual([2]);
      const [move, send] = t.innerInstructions[0]!.instructions;
      const amount = Buffer.from(fromHex(move!.data));
      if (r.solana.mint === null) {
        expect([move!.program, move!.accounts, amount.readUInt32LE(0), amount.readBigUInt64LE(4)], p).toEqual(['11111111111111111111111111111111', [r.solana.signer, r.solana.vault], 2, r.amount]);
      } else {
        expect([move!.program, move!.accounts, amount[0], amount.readBigUInt64LE(1)], p).toEqual([SOLANA_TOKEN_PROGRAM_ID, [r.solana.tokenAccount, r.solana.mint, r.solana.vault, r.solana.signer], 12, r.amount]);
      }
      expect(send!.program, p).toBe(r.solana.connection);
      expect(send!.accounts, p).toEqual([r.solana.signer, SOLANA.authority, '11111111111111111111111111111111', SOLANA.connection.config]);
      const sent = send!.data.toLowerCase();
      expect(sent.endsWith(r.solana.hubMessage.slice(2).toLowerCase()), p).toBe(true);
      expect(sent.includes(r.solana.hubAssetManager.slice(2).toLowerCase()), p).toBe(true);
      expect(t.hub!.message.toLowerCase(), p).toBe(r.solana.hubMessage.slice(2).toLowerCase());
    }
  });
});

describe('the built deposits (never signed or sent)', () => {
  it('the builder makes each real SDK-shaped deposit again, byte for byte', () => {
    for (const t of [SOL_REAL, USDC_REAL]) {
      const w = wireOf(t);
      expect(toHex(encodeMessage(w.message)), t.signature).toBe(toHex(w.messageBytes));
      const signer = base58.encode(w.message.accountKeys[0]!);
      const tr = transferOf(w.message);
      const again = remade(t, { signer, amount: tr.amount, details: `0x${t.details}` as Hex, ...(t === USDC_REAL ? { mint: USDC_MINT } : {}) });
      expect(toHex(encodeMessage(again)), t.signature).toBe(toHex(w.messageBytes));
    }
    for (const [name, m] of BUILT) {
      expect(decodeSolanaMessage(encodeMessage(m)), name).toEqual(m);
      expect(encodeMessage(m).length, name).toBeLessThan(SOLANA_MAX_TRANSACTION_BYTES - 65);
    }
  });

  it('SOL → Base USDC: a swap of 0.05 SOL from the user’s own hub wallet, delivered to the user', () => {
    const r = read(SOL_SWAP, { data: dataOf('SOL → Base USDC (swap)') });
    expect(r).toMatchObject({ kind: 'swap', chain: 'solana', native: true, amount: 50_000_000n, hubWallet: HUB_WALLET, extraNativeValue: 0n, maxFee: 5_000n });
    expect(r.kind === 'swap' && r.swap).toMatchObject({ toChain: 'Base', recipient: EVM_USER, outputSymbol: 'USDC', inputAmount: 50_000_000n, approved: 50_000_000n, deadline: DEADLINE });
    expect(r.kind === 'swap' && r.asset).toBe(REVIEWED_SODAX_LISTING.solana!.native);
    // What the test run must see: the SOL vault, no token seats, and the hub message from the checked seats.
    expect(r.kind === 'swap' && r.solana).toEqual({
      signer: USER,
      vault: SOLANA.nativeVault,
      tokenAccount: null,
      mint: null,
      connection: SOLANA.connection.program,
      hubChainId: 146,
      hubAssetManager: SODAX.bridge.hubAssetManager,
      hubMessage: `0x${toHex(sodaxSolanaHubMessage({ token: new Uint8Array(32), from: base58.decode(USER), to: fromHex(HUB_WALLET), amount: 50_000_000n, hash: keccak_256(dataOf('SOL → Base USDC (swap)')) }))}`,
    });
    expect(Object.isFrozen(r.kind === 'swap' && r.solana)).toBe(true);
  });

  it('USDC → Base ETH: a swap of 1 USDC from the user’s own token account, the mint’s vault, the hub message naming the mint', () => {
    const r = read(USDC_SWAP, { data: dataOf('USDC → Base ETH (swap)') });
    expect(r).toMatchObject({ kind: 'swap', chain: 'solana', native: false, amount: 1_000_000n, hubWallet: HUB_WALLET, maxFee: 5_000n });
    expect(r.kind === 'swap' && r.swap).toMatchObject({ toChain: 'Base', recipient: EVM_USER, outputSymbol: 'ETH' });
    expect(r.kind === 'swap' && r.solana).toMatchObject({ vault: SOLANA.tokenVaults[USDC_MINT], tokenAccount: solanaTokenAccount(USER, USDC_MINT), mint: USDC_MINT });
    expect(r.kind === 'swap' && r.solana.hubMessage).toBe(`0x${toHex(sodaxSolanaHubMessage({ token: base58.decode(USDC_MINT), from: base58.decode(USER), to: fromHex(HUB_WALLET), amount: 1_000_000n, hash: keccak_256(dataOf('USDC → Base ETH (swap)')) }))}`);
  });

  it.each([
    ['Base', BASE_USDC_HUB, 6, EVM_USER, WALLETS_SOLANA, EVM_USER],
    ['Arbitrum', ARBITRUM_USDC_HUB, 6, EVM_USER, WALLETS_SOLANA, EVM_USER],
    ['Stellar', STELLAR_USDC_HUB, 7, `0x000000120000000000000000${toHex(decodeStrKey(STRKEY_VERSION.ed25519PublicKey, WALLETS.stellar))}`, WALLETS_SOLANA, WALLETS.stellar],
    ['Sui', SUI_USDC_HUB, 6, SDK_FIXTURES.suiUser, { ...WALLETS_SOLANA, sui: SDK_FIXTURES.suiUser }, SDK_FIXTURES.suiUser],
  ] as const)('USDC → %s USDC: the bridge, 1:1, to the user', (to, hub, decimals, recipient, wallets, shown) => {
    const data = fromHex(bridgeDetails(1_000_000n, hub, decimals, recipient.toLowerCase() as Hex));
    const m = remade(USDC_REAL, { signer: USER, amount: 1_000_000n, details: `0x${toHex(data)}` as Hex, mint: USDC_MINT });
    const r = read(m, { data, receivers: { wallets } });
    expect(r).toMatchObject({ kind: 'bridge', bridge: { symbol: 'USDC', amount: '1', fromChain: 'Solana', toChain: to, recipient: shown } });
  });

  it('reads the same as a legacy message with the same content', () => {
    for (const [name, m, data] of BUILT) expect(read(changed(m, (t) => (t.version = 'legacy')), { data: fromHex(data) }), name).toEqual(read(m, { data: fromHex(data) }));
  });

  it('counts the priority fee in `maxFee`, exact and in bigint, whatever the price', () => {
    const withPrice = (m: SolanaMessage, units: number, price: bigint) =>
      changed(m, (t) => {
        const l = Buffer.alloc(5);
        l.writeUInt8(2, 0);
        l.writeUInt32LE(units, 1);
        const p = Buffer.alloc(9);
        p.writeUInt8(3, 0);
        p.writeBigUInt64LE(price, 1);
        t.instructions[0].data = Uint8Array.from(l);
        t.instructions[1].data = Uint8Array.from(p);
      });
    const data = dataOf('SOL → Base USDC (swap)');
    expect(read(withPrice(SOL_SWAP, 1_400_000, 50_000n), { data })).toMatchObject({ kind: 'swap', maxFee: 75_000n });
    expect(read(withPrice(SOL_SWAP, 1_400_000, (1n << 64n) - 1n), { data })).toMatchObject({ kind: 'swap', maxFee: 5_000n + (1_400_000n * ((1n << 64n) - 1n) + 999_999n) / 1_000_000n });
    expect(read(withPrice(SOL_SWAP, 0, 0n), { data })).toMatchObject({ kind: 'swap', maxFee: 5_000n });
    expect(read(withPrice(SOL_SWAP, 1_400_001, 0n), { data })).toEqual(unknown('a Sodax deposit asking for more compute than a transaction may'));
  });
});

describe('the details', () => {
  const data = dataOf('SOL → Base USDC (swap)');
  it('absent: `needs_data`, after every other check (a refusal for every caller)', () => {
    expect(read(SOL_SWAP)).toEqual({ kind: 'needs_data', chain: 'solana', asset: REVIEWED_SODAX_LISTING.solana!.native, native: true, amount: 50_000_000n, hubWallet: HUB_WALLET, extraNativeValue: 0n, maxFee: 5_000n, hash: `0x${toHex(keccak_256(data))}` });
    expect(Object.isFrozen(read(SOL_SWAP))).toBe(true);
    // The other checks come first: an attacker's `to` is refused whether or not the details are given.
    const other = withTransfer(SOL_SWAP, { to: fromHex(sodaxHubWalletOf('solana', OTHER)) });
    expect(read(other)).toEqual(wrong('a Sodax deposit to a hub wallet that isn’t yours'));
  });

  it.each([
    ['one byte off', (d: Uint8Array) => Uint8Array.from(d, (b, i) => (i === 100 ? b ^ 1 : b))],
    ['one byte short', (d: Uint8Array) => d.subarray(0, -1)],
    ['a trailing byte', (d: Uint8Array) => Uint8Array.from([...d, 0])],
    ['empty', () => new Uint8Array(0)],
    ['the bridge’s details on the swap', () => dataOf('USDC → Base USDC (bridge)')],
    ['another swap’s details of the same user', () => fromHex(swapDetails(SOL_HUB, 50_000_000n, 30n, BASE_USDC_HUB, '0x1111111111111111111111111111111111111111'))],
  ])('%s: not the ones the deposit signs', (_n, f) => {
    expect(read(SOL_SWAP, { data: f(data) })).toEqual(unknown('Sodax hub calls that aren’t the ones this deposit signs'));
  });

  it('empty details, when the hash is keccak256 of nothing: a plain deposit to the user’s own hub wallet', () => {
    const empty = new Uint8Array(0);
    const m = withTransfer(SOL_SWAP, { hash: keccak_256(empty) });
    expect(read(m, { data: empty })).toMatchObject({ kind: 'deposit', amount: 50_000_000n, hubWallet: HUB_WALLET });
    expect(read(withTransfer(m, { amount: (1n << 64n) - 1n }), { data: empty })).toMatchObject({ kind: 'deposit', amount: (1n << 64n) - 1n });
  });
});

describe('the envelope (M6 plan section 5)', () => {
  const data = dataOf('SOL → Base USDC (swap)');
  const tdata = dataOf('USDC → Base ETH (swap)');
  const r = (m: SolanaMessage, d = data, signer = USER) => read(m, { data: d }, signer);
  const ONE_OFF = base58.encode(Uint8Array.from(base58.decode(AM), (b, i) => (i === 31 ? b ^ 1 : b)));
  const memo = (m: SolanaMessage, at: number) =>
    changed(m, (t) => {
      t.accountKeys.push(base58.decode('MemoSq4gqABAXKb96qnH1TysNcX6oXgTgw1u1JqSoeR4'));
      t.header.numReadonlyUnsigned += 1;
      t.instructions.splice(at, 0, { programIndex: t.accountKeys.length - 1, accounts: [], data: Uint8Array.of(0x68, 0x69) });
    });

  it('is not Sodax’s: the program one byte off, the connection as the program, the same bytes said to be devnet', () => {
    expect(r(swapKey(SOL_SWAP, AM, ONE_OFF))).toEqual({ kind: 'not_sodax' });
    expect(r(changed(SOL_SWAP, (t) => (t.instructions[2].programIndex = keyIndex(SOL_SWAP, SOLANA.connection.program))))).toEqual({ kind: 'not_sodax' });
    expect(read(SOL_SWAP, { data }, USER, SOLANA_DEVNET_GENESIS_HASH)).toEqual({ kind: 'not_sodax' });
    expect(read(SOL_SWAP, { data }, USER, 'x')).toEqual({ kind: 'not_sodax' });
  });

  it('another call of the asset manager (another discriminator) is no deposit', () => {
    for (const d of ['ab2b9ae1a5f60b5b', 'a334c8e78c0345bb', '0000000000000000']) expect(r(withTransfer(SOL_SWAP, { discriminator: d })), d).toEqual(unknown('a Sodax call other than a deposit'));
  });

  it('exactly three instructions, in the SDK’s order: a fourth anywhere, another order, a missing or doubled one, a heap frame', () => {
    for (const at of [0, 1, 2, 3]) expect(r(memo(SOL_SWAP, at)), `memo at ${at}`).toEqual(SHAPE);
    expect(r(changed(SOL_SWAP, (t) => t.instructions.push(structuredClone(t.instructions[2]))))).toEqual(SHAPE);
    expect(r(changed(SOL_SWAP, (t) => t.instructions.reverse()))).toEqual(SHAPE);
    expect(r(changed(SOL_SWAP, (t) => ([t.instructions[0], t.instructions[1]] = [t.instructions[1], t.instructions[0]])))).toEqual(SHAPE);
    expect(r(changed(SOL_SWAP, (t) => t.instructions.splice(0, 1)))).toEqual(SHAPE);
    expect(r(changed(SOL_SWAP, (t) => (t.instructions[1] = structuredClone(t.instructions[0]))))).toEqual(SHAPE);
    expect(r(changed(SOL_SWAP, (t) => (t.instructions[1].data = Uint8Array.of(1, 0, 0, 4, 0))))).toEqual(SHAPE);
    expect(r(changed(SOL_SWAP, (t) => (t.instructions[0].accounts = [0])))).toEqual(SHAPE);
    // A System transfer in the compute budget's place: another program.
    expect(r(changed(SOL_SWAP, (t) => (t.instructions[1].programIndex = keyIndex(SOL_SWAP, '11111111111111111111111111111111'))))).toEqual(SHAPE);
  });

  it('one signer, the user, who pays: a lookup table, a second signer, a read-only signer, another payer are refused', () => {
    expect(r(changed(SOL_SWAP, (t) => (t.lookupTables = 1)))).toEqual(unknown('a Sodax deposit that loads accounts from a lookup table'));
    const from = unknown('a Sodax deposit from another account');
    expect(r(changed(SOL_SWAP, (t) => (t.header.numRequiredSignatures = 2)))).toEqual(from);
    expect(r(changed(SOL_SWAP, (t) => (t.header.numReadonlySigned = 1)))).toEqual(from);
    expect(r(SOL_SWAP, data, OTHER)).toEqual(from);
    // The same deposit made by someone else, read for the user: their key is first, so it is theirs, not the user's.
    expect(r(remade(SOL_REAL, { signer: OTHER, amount: 50_000_000n, details: `0x${toHex(data)}` as Hex }))).toEqual(from);
  });

  it('the transfer’s data exactly 76 bytes, its lengths 20 and 32, its amount above 0', () => {
    const t = transferOf(SOL_SWAP);
    const d = SOL_SWAP.instructions[2]!.data;
    for (const bad of [d.subarray(0, 75), Uint8Array.from([...d, 0]), transferData({ ...t, to: t.to.subarray(0, 19) }), transferData({ ...t, to: Uint8Array.from([...t.to, 0]) }), transferData({ ...t, to: Uint8Array.from([...t.to, ...new Uint8Array(12)]) })]) {
      expect(r(withData(SOL_SWAP, bad)), `${bad.length}`).toEqual(SHAPE);
    }
    for (const hash of [new Uint8Array(0), t.hash.subarray(0, 31), Uint8Array.from([...t.hash, 0])]) expect(r(withData(SOL_SWAP, transferData({ ...t, hash }))), `hash ${hash.length}`).toEqual(SHAPE);
    expect(r(withData(SOL_SWAP, transferData({ ...t, hashLen: 31 })))).toEqual(SHAPE);
    expect(r(withTransfer(SOL_SWAP, { amount: 0n }))).toEqual(unknown('a Sodax deposit of nothing'));
  });

  const sodaxs = unknown('a Sodax deposit through accounts other than Sodax’s');
  it.each([
    ['the System program', 1, 'Stake11111111111111111111111111111111111111'],
    ['another config (the connection’s)', 2, SOLANA.connection.config],
    ['another SOL vault (USDC’s vault)', 3, SOLANA.tokenVaults[USDC_MINT]!],
    ['another authority', 6, SOLANA.config],
    ['another program as the connection (the asset manager’s own config account)', 8, SOLANA.config],
    ['the SDK’s closed rate-limit program as the connection', 8, '2Vyy3A3Teju2EMCkdnappEeWqBXyAaF5V2WsrU4hDtsk'],
    ['Token-2022', 9, SOLANA_TOKEN_2022_PROGRAM],
    ['another connection config', 10, SOLANA.config],
  ])('SOL: a look-alike in a seat (%s)', (_n, seat, address) => {
    const m = withSeat(SOL_SWAP, seat, address);
    expect(r(m)).toEqual(seat === 3 ? SHAPE : sodaxs);
  });

  it.each([
    ['the config', SOLANA.config],
    ['the SOL vault', SOLANA.nativeVault],
    ['the authority', SOLANA.authority],
    ['the connection’s config', SOLANA.connection.config],
    ['the asset manager (“none”)', AM],
    ['someone else, a new key', OTHER],
  ])('seat 0 (the sender) is any key but the signer, already in the message or not (%s)', (_n, address) => {
    // Key 0 is still the signer, so the key set and the writable set may be unchanged: only seat 0's pin refuses it.
    expect(r(withSeat(SOL_SWAP, 0, address))).toEqual(sodaxs);
    expect(r(withSeat(USDC_SWAP, 0, address), tdata)).toEqual(sodaxs);
  });

  it.each([4, 5])('SOL: seat %i, "none" in the SDK’s SOL deposit, is any other key (the config, the signer, the SOL vault)', (seat) => {
    // Each is a key the message already names, so only the shape's own `none` pin refuses it.
    for (const address of [SOLANA.config, USER, SOLANA.nativeVault]) expect(r(withSeat(SOL_SWAP, seat, address)), address).toEqual(SHAPE);
  });

  it.each([
    ['a vault for another mint', 4, base58.encode(solanaProgramAddress([new TextEncoder().encode('vault_seed'), base58.decode(USDT_MINT)], base58.decode(AM))!), sodaxs],
    ['the user’s token account for another mint', 5, solanaTokenAccount(USER, USDT_MINT)!, unknown('a Sodax deposit from a token account that isn’t yours')],
    ['another user’s token account', 5, solanaTokenAccount(OTHER, USDC_MINT)!, unknown('a Sodax deposit from a token account that isn’t yours')],
    ['the user’s own wallet as its token account', 5, USER, unknown('a Sodax deposit from a token account that isn’t yours')],
    ['Token-2022', 9, SOLANA_TOKEN_2022_PROGRAM, sodaxs],
  ])('a token: a look-alike in a seat (%s)', (_n, seat, address, want) => {
    expect(r(withSeat(USDC_SWAP, seat, address), tdata)).toEqual(want);
  });

  it('a token the listing doesn’t have, the native mint included: `unlisted_asset`, naming the mint', () => {
    for (const mint of [USDT_MINT, SOLANA_NATIVE_MINT]) expect(r(swapKey(USDC_SWAP, USDC_MINT, mint), tdata), mint).toEqual(unread('unlisted_asset', `the token ${mint}`));
    // Listed for the demo's listing too, and refused by a listing without Solana at all.
    const { solana: _s, ...noSolana } = REVIEWED_SODAX_LISTING;
    expect(read(USDC_SWAP, { data: tdata, listing: noSolana })).toEqual(unknown('a Sodax deposit on a chain Journear doesn’t list'));
  });

  it('no mixed shape: the SOL vault with token seats, "none" everywhere, a mint with the SOL vault', () => {
    expect(r(withSeat(SOL_SWAP, 7, USDC_MINT))).toEqual(SHAPE);
    expect(r(withSeat(SOL_SWAP, 3, AM))).toEqual(SHAPE);
    expect(r(withSeat(USDC_SWAP, 3, SOLANA.nativeVault), tdata)).toEqual(SHAPE);
    expect(r(withSeat(USDC_SWAP, 4, AM), tdata)).toEqual(SHAPE);
    expect(r(withSeat(USDC_SWAP, 5, AM), tdata)).toEqual(SHAPE);
  });

  it('exactly eleven accounts, and the keys exactly those, each once, with exactly the SDK’s writable set', () => {
    expect(r(changed(SOL_SWAP, (t) => t.instructions[2].accounts.push(0)))).toEqual(SHAPE);
    expect(r(changed(SOL_SWAP, (t) => t.instructions[2].accounts.pop()))).toEqual(SHAPE);
    const unused = unknown('a Sodax deposit naming accounts it doesn’t use');
    expect(r(changed(SOL_SWAP, (t) => (t.accountKeys.push(base58.decode(OTHER)), (t.header.numReadonlyUnsigned += 1))))).toEqual(unused);
    expect(r(changed(SOL_SWAP, (t) => t.accountKeys.push(base58.decode(OTHER))))).toEqual(unused);
    expect(r(changed(SOL_SWAP, (t) => (t.header.numReadonlyUnsigned = 99)))).toEqual(unused);
    const writes = unknown('a Sodax deposit that can change accounts it shouldn’t');
    // One more key writable (the authority, then the System program), one fewer (the connection's config).
    expect(r(changed(SOL_SWAP, (t) => (t.header.numReadonlyUnsigned -= 1)))).toEqual(writes);
    expect(r(changed(SOL_SWAP, (t) => (t.header.numReadonlyUnsigned += 1)))).toEqual(writes);
    expect(r(changed(USDC_SWAP, (t) => (t.header.numReadonlyUnsigned -= 1)), tdata)).toEqual(writes);
    // The SDK's set exactly: 4 of 10 keys for SOL, 5 of 12 for a token.
    for (const [m, keys, w] of [[SOL_SWAP, 10, 4], [USDC_SWAP, 12, 5]] as const) {
      expect([m.accountKeys.length, m.accountKeys.length - m.header.numReadonlyUnsigned]).toEqual([keys, w]);
    }
  });
});

describe('the binding (relay id 1)', () => {
  const data = dataOf('SOL → Base USDC (swap)');
  const withIntent = (f: Parameters<typeof swapDataWith>[1]) => {
    const d = fromHex(swapDataWith(`0x${toHex(data)}` as Hex, f));
    return read(withTransfer(SOL_SWAP, { hash: keccak_256(d) }), { data: d });
  };
  it('`to` is the user’s own hub wallet for relay id 1, checked before the details', () => {
    const hubOf = (relay: number) => fromHex(sodaxHubWalletOf(relay === 21 ? 'sui' : relay === 30 ? 'base' : 'solana', relay === 21 ? `0x${toHex(base58.decode(USER))}` : relay === 30 ? EVM_USER : OTHER));
    for (const to of [hubOf(1), hubOf(21), hubOf(30), fromHex(SODAX.bridge.hubAssetManager)]) {
      expect(read(withTransfer(SOL_SWAP, { to }), { data }), toHex(to)).toEqual(wrong('a Sodax deposit to a hub wallet that isn’t yours'));
      expect(read(withTransfer(SOL_SWAP, { to })), toHex(to)).toEqual(wrong('a Sodax deposit to a hub wallet that isn’t yours'));
    }
  });

  it.each([
    ['another creator', (i: Parameters<Parameters<typeof swapDataWith>[1]>[0]) => ({ ...i, creator: sodaxHubWalletOf('base', EVM_USER) as Hex }), wrong('a swap created for another hub wallet')],
    ['source chain 21', (i: Parameters<Parameters<typeof swapDataWith>[1]>[0]) => ({ ...i, srcChain: 21n }), wrong('a swap that names another source chain')],
    ['source chain 30', (i: Parameters<Parameters<typeof swapDataWith>[1]>[0]) => ({ ...i, srcChain: 30n }), wrong('a swap that names another source chain')],
    ['another source address', (i: Parameters<Parameters<typeof swapDataWith>[1]>[0]) => ({ ...i, srcAddress: `0x${toHex(base58.decode(OTHER))}` as Hex }), wrong('a swap that names another source address')],
    ['the source address as 20 bytes', (i: Parameters<Parameters<typeof swapDataWith>[1]>[0]) => ({ ...i, srcAddress: EVM_USER.toLowerCase() as Hex }), wrong('a swap that names another source address')],
    ['a receiver who isn’t the user', (i: Parameters<Parameters<typeof swapDataWith>[1]>[0]) => ({ ...i, dstAddress: '0x1111111111111111111111111111111111111111' as Hex }), wrong('a recipient that isn’t yours')],
    ['a named solver', (i: Parameters<Parameters<typeof swapDataWith>[1]>[0]) => ({ ...i, solver: '0x1111111111111111111111111111111111111111' as Hex }), unknown('a swap only a named solver can fill')],
    ['partly fillable', (i: Parameters<Parameters<typeof swapDataWith>[1]>[0]) => ({ ...i, allowPartialFill: true }), unknown('a swap that can be partly filled')],
    ['no deadline', (i: Parameters<Parameters<typeof swapDataWith>[1]>[0]) => ({ ...i, deadline: 0n }), unknown('a swap with no deadline, a past one, or one more than an hour away')],
    ['61 minutes', (i: Parameters<Parameters<typeof swapDataWith>[1]>[0]) => ({ ...i, deadline: BigInt(NOW_MS / 1000 + 61 * 60) }), unknown('a swap with no deadline, a past one, or one more than an hour away')],
    ['a minute past', (i: Parameters<Parameters<typeof swapDataWith>[1]>[0]) => ({ ...i, deadline: BigInt(NOW_MS / 1000 - 60) }), unknown('a swap with no deadline, a past one, or one more than an hour away')],
    ['exactly now', (i: Parameters<Parameters<typeof swapDataWith>[1]>[0]) => ({ ...i, deadline: BigInt(NOW_MS / 1000) }), unknown('a swap with no deadline, a past one, or one more than an hour away')],
    ['a fee entry (fees not read)', (i: Parameters<Parameters<typeof swapDataWith>[1]>[0]) => ({ ...i, data: feeEntry(1n, EVM_USER) }), unknown('a swap carrying a fee or delivery data')],
    ['an input above the approval', (i: Parameters<Parameters<typeof swapDataWith>[1]>[0]) => ({ ...i, inputAmount: 50_000_001n }), unknown('an intent above its approval')],
    ['another network’s USDC as input', (i: Parameters<Parameters<typeof swapDataWith>[1]>[0]) => ({ ...i, inputToken: BASE_USDC_HUB }), unknown('an intent spending another asset')],
  ])('a swap’s intent: %s', (_n, f, want) => {
    expect(withIntent(f)).toEqual(want);
  });

  it('a deadline one second after now or exactly an hour away reads; one past now reads with the receivers only shown', () => {
    const now = BigInt(NOW_MS / 1000);
    for (const d of [now + 1n, now + 3_600n]) expect(withIntent((i) => ({ ...i, deadline: d }))).toMatchObject({ kind: 'swap', swap: { deadline: d } });
    const past = fromHex(swapDataWith(`0x${toHex(data)}` as Hex, (i) => ({ ...i, deadline: now - 60n })));
    expect(read(withTransfer(SOL_SWAP, { hash: keccak_256(past) }), { data: past, receivers: 'shown' })).toMatchObject({ kind: 'swap', swap: { deadline: now - 60n } });
  });

  it('a second fee entry, with fees read: refused; one entry, read', () => {
    const two = `${feeEntry(1n, EVM_USER)}${feeEntry(1n, EVM_USER).slice(2)}` as Hex;
    const d = fromHex(swapDataWith(`0x${toHex(data)}` as Hex, (i) => ({ ...i, inputAmount: 49_999_999n, data: two })));
    expect(read(withTransfer(SOL_SWAP, { hash: keccak_256(d) }), { data: d, fees: 'read' })).toEqual(unknown('a swap carrying intent data other than one partner fee'));
    const one = fromHex(swapDataWith(`0x${toHex(data)}` as Hex, (i) => ({ ...i, inputAmount: 49_999_999n, data: feeEntry(1n, EVM_USER) })));
    expect(read(withTransfer(SOL_SWAP, { hash: keccak_256(one) }), { data: one, fees: 'read' })).toMatchObject({ kind: 'swap', swap: { fee: { amount: 1n, receiver: EVM_USER } } });
  });

  it('an approval above the deposit', () => {
    const d = fromHex(callsDataWith(`0x${toHex(data)}` as Hex, (calls) => [[calls[0]![0], 0n, encodeFunctionData({ abi: HUB_APPROVE_ABI, functionName: 'approve', args: [SODAX.intents as Hex, 50_000_001n] })], calls[1]!]));
    expect(read(withTransfer(SOL_SWAP, { hash: keccak_256(d) }), { data: d })).toEqual(unknown('a hub approval above the deposit'));
  });

  it('the bridge: three or five calls, another network’s USDC hub asset, back to Solana itself', () => {
    const b = dataOf('USDC → Base USDC (bridge)');
    const readB = (d: Uint8Array) => read(withTransfer(USDC_BRIDGE, { hash: keccak_256(d) }), { data: d });
    expect(readB(fromHex(callsDataWith(`0x${toHex(b)}` as Hex, (c) => c.slice(0, 3))))).toEqual(unknown('Sodax hub calls of an unexpected shape'));
    expect(readB(fromHex(callsDataWith(`0x${toHex(b)}` as Hex, (c) => [...c, c[3]!])))).toEqual(unknown('Sodax hub calls of an unexpected shape'));
    expect(readB(fromHex(callsDataWith(`0x${toHex(b)}` as Hex, (c) => [[BASE_USDC_HUB, 0n, c[0]![2]], ...c.slice(1)])))).toEqual(unknown('a bridge call on another contract'));
    expect(readB(fromHex(bridgeDetails(1_000_000n, SOL_USDC_HUB, 6, `0x${toHex(base58.decode(USER))}` as Hex)))).toEqual(unknown('a bridge withdrawal that differs from the deposit'));
    // A bridge needs the receivers; a swap's recipient read 'shown' is only read, never bound.
    expect(read(USDC_BRIDGE, { data: b, receivers: undefined })).toEqual(unknown('a bridge whose recipient can’t be checked'));
    expect(read(USDC_BRIDGE, { data: b, receivers: { wallets: { ...WALLETS, evm: '0x1111111111111111111111111111111111111111' } } })).toEqual(wrong('a recipient that isn’t yours'));
  });
});

describe('a one-byte mutation fuzz (seeded)', () => {
  const SEED = 0x6d6b62;
  const seeded = (seed: number) => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  };
  const valuesAt = (next: () => number): number[] => [1, 0x80, 0xff, ...Array.from({ length: 5 }, () => (next() % 255) + 1)];
  // What may never change in a mutant that still reads: the asset, the hub wallet, the accounts the test run watches,
  // and where the swap or bridge delivers and to whom. What may: the amount (then the reading's and the hub message's
  // are the mutant's own, checked below), the fee bound (the compute budget's bytes) and the blockhash.
  const bound = (r: ReturnType<typeof read>) =>
    r.kind === 'swap' || r.kind === 'bridge' || r.kind === 'deposit'
      ? { kind: r.kind, asset: r.asset, hubWallet: r.hubWallet, solana: { ...r.solana, hubMessage: null }, route: r.kind === 'bridge' ? [r.bridge.toChain, r.bridge.recipient] : r.kind === 'swap' ? [r.swap.toChain, r.swap.recipient, 'outputHubAsset' in r.swap ? r.swap.outputHubAsset : r.swap.outputToken] : null }
      : r;
  it.each(BUILT.map(([n, m, d]) => [n, m, d] as const))('%s: the message’s bytes', (_n, m, d) => {
    const bytes = encodeMessage(m);
    const data = fromHex(d);
    const want = bound(read(m, { data }));
    expect(['swap', 'bridge']).toContain(want.kind);
    let reads = 0;
    const next = seeded(SEED);
    for (let i = 0; i < bytes.length; i++) {
      for (const x of valuesAt(next)) {
        const b = bytes.slice();
        b[i] = b[i]! ^ x;
        let mm: SolanaMessage;
        try {
          mm = decodeSolanaMessage(b);
        } catch {
          continue;
        }
        const r = read(mm, { data });
        if (r.kind === 'not_sodax' || r.kind === 'unread') continue;
        reads++;
        expect(bound(r), `byte ${i} ^ ${x}`).toEqual(want);
        const t = transferOf(mm);
        const token = r.kind === 'swap' || r.kind === 'bridge' || r.kind === 'deposit' ? r.solana.mint : null;
        expect('amount' in r && r.amount, `byte ${i} ^ ${x}`).toBe(t.amount);
        if ('solana' in r) expect(r.solana.hubMessage, `byte ${i} ^ ${x}`).toBe(`0x${toHex(sodaxSolanaHubMessage({ token: token ? base58.decode(token) : new Uint8Array(32), from: base58.decode(USER), to: t.to, amount: t.amount, hash: t.hash }))}`);
      }
    }
    expect(reads).toBeGreaterThan(0);
  }, 60_000);

  it.each(BUILT.map(([n, m, d]) => [n, m, d] as const))('%s: the details’ bytes (re-signed, so only the hub-call rules stand)', (_n, m, d) => {
    const data = fromHex(d);
    const want = bound(read(m, { data }));
    const next = seeded(SEED + 1);
    for (let i = 0; i < data.length; i++) {
      for (const x of valuesAt(next).slice(0, 3)) {
        const dd = data.slice();
        dd[i] = dd[i]! ^ x;
        // Without re-signing, every change is refused by the hash.
        if (i % 97 === 0) expect(read(m, { data: dd })).toEqual(unknown('Sodax hub calls that aren’t the ones this deposit signs'));
        const r = read(withTransfer(m, { hash: keccak_256(dd) }), { data: dd });
        if (r.kind === 'not_sodax' || r.kind === 'unread') continue;
        // A re-signed change that still reads may change only what the reading shows as it is (an amount the hub
        // calls name, a minimum, a deadline, an id): never the asset, the hub wallet, the destination or the receiver.
        expect(r.kind, `byte ${i} ^ ${x}`).toBe(want.kind);
        expect(bound(r), `byte ${i} ^ ${x}`).toEqual(want);
      }
    }
  }, 60_000);
});

describe('the callers', () => {
  it('readSodaxDeposit (a whole request) still reads nothing signed on Solana', () => {
    expect(readSodaxDeposit({ kind: 'solana_tx' } as never, USER, { listing: REVIEWED_SODAX_LISTING, nowMs: NOW_MS, receivers: 'shown' })).toEqual({ kind: 'not_sodax' });
  });
  it('never throws on what it is handed: a signer that doesn’t parse, a message missing parts', () => {
    expect(read(SOL_SWAP, { data: dataOf('SOL → Base USDC (swap)') }, 'not an address')).toEqual(unread('malformed', null));
    expect(read(changed(SOL_SWAP, (t) => (t.accountKeys = [])))).toEqual({ kind: 'not_sodax' });
    expect(read(changed(SOL_SWAP, (t) => (t.instructions[2].accounts[3] = 250)), { data: dataOf('SOL → Base USDC (swap)') })).toEqual(SHAPE);
  });
});
