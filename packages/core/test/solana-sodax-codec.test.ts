// Solana Sodax deposits, piece M6a: the compute-budget and `transfer` decoders, the program-data address and the hub
// message builder (src/solana/sodax.ts).
// - sodax-solana-m6a-samples.json: three real Sodax deposits on Solana mainnet (two providers gave the same answer,
//   public chain data). Each test first checks the recorded Ed25519 signature over the message with the signer's own
//   key, so the bytes can't have been edited. The inner `send_message` data isn't signed; it is checked against what
//   the builder makes from the signed bytes.
// - @solana/web3.js (a dev dependency) is the independent encoder for the compute-budget instructions and the
//   program-derived address.
// - Hostile cases: truncated and malformed data, extra accounts, other programs, the compute-budget pair missing,
//   doubled or reordered, overflow, and a seeded fuzz over single-byte changes.
import { ed25519 } from '@noble/curves/ed25519';
import { ComputeBudgetProgram, Ed25519Program, PublicKey, Secp256k1Program } from '@solana/web3.js';
import { base58 } from '@scure/base';
import { describe, expect, it } from 'vitest';
import { type Bytes, base64Decode, concatBytes, fromHex, sha256, toBytes, toHex, utf8 } from '../src/bytes.ts';
import { decodeRlp } from '../src/decode/rlp.ts';
import { SODAX } from '../src/sodax-deposit.ts';
import {
  SODAX_SOLANA_TRANSFER_DISCRIMINATOR_HEX,
  SOLANA_COMPUTE_BUDGET_PROGRAM,
  SOLANA_MAX_COMPUTE_UNIT_LIMIT,
  SOLANA_SIGNATURE_PRECOMPILES,
  SOLANA_UPGRADEABLE_LOADER,
  type SolanaInstruction,
  type SolanaMessage,
  decodeSodaxSolanaTransferData,
  decodeSolanaComputeBudgetData,
  decodeSolanaTransaction,
  sodaxSolanaHubMessage,
  sodaxSolanaNativeToken,
  sodaxSolanaTransferCall,
  solanaComputeBudget,
  solanaMaxFeeLamports,
  solanaProgramDataAddress,
  solanaProgramDataAddressBytes,
} from '../src/solana/index.ts';
import SAMPLES from './fixtures/sodax-solana-m6a-samples.json' with { type: 'json' };

// The planning read's values (both providers agreed), here only as the derivation's expected answers.
const ASSET_MANAGER = 'AnCCJjheynmGqPp6Vgat9DTirGKD4CtQzP8cwTYV8qKH';
const CONNECTION = 'GxS8i6D9qQjbSeniD487CnomUxU2pXt6V8P96T6MkUXB';
const RATE_LIMIT = 'Dv2eWUQmZ5vqqLvvPMq7Z54tW3eAwJ5chAeXYWYnmCPk';
const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const ASSET_MANAGER_BYTES = base58.decode(ASSET_MANAGER);
const U64_MAX = (1n << 64n) - 1n;
const DISCRIMINATOR = fromHex(SODAX_SOLANA_TRANSFER_DISCRIMINATOR_HEX);
/** Sonic's chain id: where the asset manager sends every deposit's message. */
const HUB_CHAIN = 146n;

/** The asset manager's message to the connection, as the real deposits have it: [discriminator, hub chain u128, hub asset manager, message]. */
const SEND_MESSAGE_DISCRIMINATOR = sha256(utf8('global:send_message')).subarray(0, 8);

interface Sample {
  readonly signature: string;
  readonly label: string;
  readonly fee: number;
  readonly transaction: string;
  readonly sendMessage: string;
}

function load(s: Sample) {
  const tx = decodeSolanaTransaction(base64Decode(s.transaction));
  const signer = tx.message.accountKeys[0] as Bytes;
  // Self-check: the recorded signature is the signer's own over these exact message bytes.
  expect(ed25519.verify(tx.signatures[0] as Bytes, tx.messageBytes, signer)).toBe(true);
  expect(base58.encode(tx.signatures[0] as Bytes)).toBe(s.signature);
  return { tx, message: tx.message, signer };
}

const SOL_5 = SAMPLES.transactions[0] as Sample;
const USDC_100 = SAMPLES.transactions[1] as Sample;
const SOL_PRIORITY = SAMPLES.transactions[2] as Sample;
const BASE = load(SOL_5).message;
const [LIMIT_IX, PRICE_IX, TRANSFER_IX] = BASE.instructions as [SolanaInstruction, SolanaInstruction, SolanaInstruction];

const u32le = (n: number) => {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n, true);
  return b;
};
const u64le = (n: bigint) => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, n, true);
  return b;
};

/** The `transfer` data, laid out by hand (the decoder's mirror), each part overridable. */
function transferData(o: { amount?: bigint; to?: Uint8Array; hash?: Uint8Array; toLen?: number; hashLen?: number; disc?: Uint8Array; trailing?: Uint8Array } = {}): Bytes {
  const to = o.to ?? new Uint8Array(20).fill(0x11);
  const hash = o.hash ?? new Uint8Array(32).fill(0x22);
  return concatBytes(o.disc ?? DISCRIMINATOR, u64le(o.amount ?? 1_000n), u32le(o.toLen ?? to.length), to, u32le(o.hashLen ?? hash.length), hash, o.trailing ?? new Uint8Array(0));
}

/** BASE with other instructions (indexes into BASE's keys). */
const withIxs = (instructions: SolanaInstruction[], message: SolanaMessage = BASE): SolanaMessage => ({ ...message, instructions });
const cbIndex = BASE.accountKeys.findIndex((k) => base58.encode(k) === SOLANA_COMPUTE_BUDGET_PROGRAM);
const cb = (data: Uint8Array, accounts: number[] = []): SolanaInstruction => ({ programIndex: cbIndex, accounts, data: Uint8Array.from(data) });
const limitData = (units: number) => Uint8Array.from(ComputeBudgetProgram.setComputeUnitLimit({ units }).data);
const priceData = (microLamports: bigint) => Uint8Array.from(ComputeBudgetProgram.setComputeUnitPrice({ microLamports }).data);

describe('the recorded deposits read as the real chain charged and sent them', () => {
  const cases: [Sample, { token: string | null; amount: bigint; price: bigint }][] = [
    [SOL_5, { token: null, amount: 5_000_000_000n, price: 0n }],
    [USDC_100, { token: USDC_MINT, amount: 100_008_500n, price: 0n }],
    [SOL_PRIORITY, { token: null, amount: 0x020aa5bfn, price: 50_000n }],
  ];
  for (const [s, want] of cases) {
    it(s.label, () => {
      const { message, signer } = load(s);
      expect(message.instructions).toHaveLength(3);
      const c = message.instructions[2] as SolanaInstruction;
      const budget = solanaComputeBudget(message);
      expect(budget).toEqual({ ok: true, budget: { units: SOLANA_MAX_COMPUTE_UNIT_LIMIT, microLamportsPerUnit: want.price, maxFeeLamports: BigInt(s.fee) } });
      const call = sodaxSolanaTransferCall(message, c, ASSET_MANAGER_BYTES);
      if (!call.ok) throw new Error(call.reason);
      expect(call.call.amount).toBe(want.amount);
      expect(call.call.accounts).toHaveLength(11);
      expect(call.call.accounts[0]).toEqual(signer);
      if (want.token !== null) expect(base58.encode(call.call.accounts[7] as Bytes)).toBe(want.token);
      // The message the asset manager handed the connection is exactly the builder's, after a u32le length.
      const rlp = sodaxSolanaHubMessage({ token: want.token === null ? sodaxSolanaNativeToken() : base58.decode(want.token), from: signer, to: call.call.to, amount: call.call.amount, hash: call.call.hash });
      // The whole send_message data: discriminator ‖ hub chain u128le ‖ u32le 20 ‖ the hub asset manager ‖ u32le ‖ the message.
      const hubChain = concatBytes(u64le(HUB_CHAIN), u64le(0n));
      const frame = concatBytes(SEND_MESSAGE_DISCRIMINATOR, hubChain, u32le(20), fromHex(SODAX.bridge.hubAssetManager.slice(2)), u32le(rlp.length), rlp);
      expect(s.sendMessage).toBe(toHex(frame));
    });
  }

  it('the discriminator is Anchor’s for `transfer`', () => {
    expect(SODAX_SOLANA_TRANSFER_DISCRIMINATOR_HEX).toBe(toHex(sha256(utf8('global:transfer')).subarray(0, 8)));
  });

  it('exports no byte array a caller could change', () => {
    const token = sodaxSolanaNativeToken();
    token[0] = 1;
    expect(sodaxSolanaNativeToken()).toEqual(new Uint8Array(32));
    expect(Object.isFrozen(SOLANA_SIGNATURE_PRECOMPILES)).toBe(true);
  });
});

describe('solanaProgramDataAddress', () => {
  it('derives the program-data accounts the chain has for Sodax’s three programs', () => {
    expect(solanaProgramDataAddress(ASSET_MANAGER)).toBe('xQdZRWaGxWURHguoFfGUUUkssR2Zf1noEi5Z1Na6sWz');
    expect(solanaProgramDataAddress(CONNECTION)).toBe('FoiTEQ29B13yZSrBQoBW7V75dSWUbmL6kjnsTi6BGNUL');
    expect(solanaProgramDataAddress(RATE_LIMIT)).toBe('Fbh971sDdqPQFHETC3KtS8jSgDPeQV2XJsk5jun5LNnk');
  });

  it('agrees with @solana/web3.js on 64 program ids', () => {
    const loader = new PublicKey(SOLANA_UPGRADEABLE_LOADER);
    for (let i = 0; i < 64; i++) {
      const program = sha256(Uint8Array.of(i));
      const [want] = PublicKey.findProgramAddressSync([program], loader);
      expect(base58.encode(solanaProgramDataAddressBytes(program) as Bytes)).toBe(want.toBase58());
    }
  });

  it('throws for an id that isn’t 32 bytes', () => {
    expect(() => solanaProgramDataAddressBytes(new Uint8Array(31))).toThrow();
    expect(() => solanaProgramDataAddressBytes(new Uint8Array(33))).toThrow();
    expect(() => solanaProgramDataAddress('0OIl')).toThrow();
  });
});

describe('decodeSolanaComputeBudgetData', () => {
  it('reads what @solana/web3.js writes', () => {
    for (const units of [0, 1, 200_000, SOLANA_MAX_COMPUTE_UNIT_LIMIT]) expect(decodeSolanaComputeBudgetData(limitData(units))).toEqual({ ok: true, setting: { kind: 'limit', units } });
    for (const p of [0n, 1n, 50_000n, U64_MAX]) expect(decodeSolanaComputeBudgetData(priceData(p))).toEqual({ ok: true, setting: { kind: 'price', microLamportsPerUnit: p } });
  });

  it('refuses a limit above the cluster’s, up to u32’s maximum', () => {
    for (const units of [SOLANA_MAX_COMPUTE_UNIT_LIMIT + 1, 0xffff_ffff]) expect(decodeSolanaComputeBudgetData(concatBytes(Uint8Array.of(2), u32le(units)))).toEqual({ ok: false, reason: 'limit_too_high' });
  });

  it('refuses every other Compute Budget instruction', () => {
    const heap = Uint8Array.from(ComputeBudgetProgram.requestHeapFrame({ bytes: 256 * 1024 }).data);
    const requestUnits = Uint8Array.from(ComputeBudgetProgram.requestUnits({ units: 1, additionalFee: 1 }).data);
    const loadedData = concatBytes(Uint8Array.of(4), u32le(64 * 1024));
    for (const d of [heap, requestUnits, loadedData, Uint8Array.of(5), Uint8Array.of(0xff, 0, 0, 0, 0)]) expect(decodeSolanaComputeBudgetData(d)).toEqual({ ok: false, reason: 'other_instruction' });
  });

  it('refuses every truncation and every extra byte', () => {
    const limit = limitData(SOLANA_MAX_COMPUTE_UNIT_LIMIT);
    const price = priceData(50_000n);
    for (const full of [limit, price]) {
      for (let n = 0; n < full.length; n++) expect(decodeSolanaComputeBudgetData(full.subarray(0, n))).toEqual({ ok: false, reason: 'malformed' });
      expect(decodeSolanaComputeBudgetData(concatBytes(full, Uint8Array.of(0)))).toEqual({ ok: false, reason: 'malformed' });
    }
  });
});

describe('solanaComputeBudget: the whole message', () => {
  const L = cb(limitData(SOLANA_MAX_COMPUTE_UNIT_LIMIT));
  const P = cb(priceData(50_000n));
  const T = TRANSFER_IX;
  const budget = (ixs: SolanaInstruction[], message: SolanaMessage = BASE) => solanaComputeBudget(withIxs(ixs, message));

  it('reads a limit and then a price, and the fee they allow', () => {
    expect(budget([L, P, T])).toEqual({ ok: true, budget: { units: 1_400_000, microLamportsPerUnit: 50_000n, maxFeeLamports: 75_000n } });
    expect(solanaComputeBudget(BASE)).toMatchObject({ ok: true, budget: { maxFeeLamports: 5_000n } });
    // Where they sit is the reader's rule; this reads every instruction of the message.
    expect(budget([L, T, P])).toMatchObject({ ok: true, budget: { maxFeeLamports: 75_000n } });
  });

  it('refuses one missing, one doubled, another order, or a third anywhere in the message', () => {
    for (const ixs of [[T], [L, T], [P, T], [P, L, T], [L, L, T], [P, P, T], [L, P, P, T], [L, L, P, T], [L, P, T, L], [L, P, T, P]]) expect(budget(ixs)).toEqual({ ok: false, reason: 'order' });
  });

  it('refuses another Compute Budget instruction anywhere in the message', () => {
    const heap = cb(Uint8Array.from(ComputeBudgetProgram.requestHeapFrame({ bytes: 256 * 1024 }).data));
    const loaded = cb(concatBytes(Uint8Array.of(4), u32le(64 * 1024)));
    for (const x of [heap, loaded]) {
      expect(budget([L, P, T, x])).toEqual({ ok: false, reason: 'other_instruction' });
      expect(budget([x, L, P, T])).toEqual({ ok: false, reason: 'other_instruction' });
    }
    expect(budget([cb(concatBytes(Uint8Array.of(2), u32le(1_400_001))), P, T])).toEqual({ ok: false, reason: 'limit_too_high' });
  });

  it('refuses a signature-checking precompile anywhere in the message (its signatures are billed too)', () => {
    expect(SOLANA_SIGNATURE_PRECOMPILES).toContain(Ed25519Program.programId.toBase58());
    expect(SOLANA_SIGNATURE_PRECOMPILES).toContain(Secp256k1Program.programId.toBase58());
    for (const id of SOLANA_SIGNATURE_PRECOMPILES) {
      const withKey: SolanaMessage = { ...BASE, accountKeys: [...BASE.accountKeys, toBytes(base58.decode(id))] };
      const pre: SolanaInstruction = { programIndex: BASE.accountKeys.length, accounts: [], data: Uint8Array.of(1, 0) };
      for (const ixs of [[pre, L, P, T], [L, P, T, pre], [L, pre, P, T]]) expect(budget(ixs, withKey)).toEqual({ ok: false, reason: 'precompile' });
    }
  });

  it('refuses an account on either instruction', () => {
    expect(budget([cb(L.data, [0]), P, T])).toEqual({ ok: false, reason: 'accounts' });
    expect(budget([L, cb(P.data, [1]), T])).toEqual({ ok: false, reason: 'accounts' });
  });

  it('doesn’t count the same bytes under another program, and refuses a program index past the keys', () => {
    for (let i = 0; i < BASE.accountKeys.length; i++) {
      if (i === cbIndex) continue;
      expect(budget([{ ...L, programIndex: i }, P, T])).toEqual({ ok: false, reason: 'order' });
    }
    expect(budget([L, P, { ...T, programIndex: BASE.accountKeys.length }])).toEqual({ ok: false, reason: 'malformed' });
  });

  it('counts each of the message’s signatures in the fee, and refuses a message with none', () => {
    expect(budget([L, P, T], { ...BASE, header: { ...BASE.header, numRequiredSignatures: 2 } })).toMatchObject({ ok: true, budget: { maxFeeLamports: 80_000n } });
    expect(budget([L, P, T], { ...BASE, header: { ...BASE.header, numRequiredSignatures: 0 } })).toEqual({ ok: false, reason: 'malformed' });
  });
});

describe('solanaMaxFeeLamports', () => {
  it('rounds the priority fee up, never down', () => {
    expect(solanaMaxFeeLamports(0, 0n, 1)).toBe(5_000n);
    expect(solanaMaxFeeLamports(1, 1n, 1)).toBe(5_001n);
    expect(solanaMaxFeeLamports(1_000_000, 1n, 1)).toBe(5_001n);
    expect(solanaMaxFeeLamports(1_000_001, 1n, 1)).toBe(5_002n);
    expect(solanaMaxFeeLamports(1_400_000, 50_000n, 1)).toBe(75_000n);
  });

  it('doesn’t overflow at the largest limit and price', () => {
    const fee = solanaMaxFeeLamports(SOLANA_MAX_COMPUTE_UNIT_LIMIT, U64_MAX, 1);
    expect(fee).toBe(5_000n + (1_400_000n * U64_MAX + 999_999n) / 1_000_000n);
    expect(fee > U64_MAX).toBe(true);
  });

  it('throws for values no message can hold (a caller’s bug)', () => {
    expect(() => solanaMaxFeeLamports(-1, 0n, 1)).toThrow(RangeError);
    expect(() => solanaMaxFeeLamports(SOLANA_MAX_COMPUTE_UNIT_LIMIT + 1, 0n, 1)).toThrow(RangeError);
    expect(() => solanaMaxFeeLamports(1.5, 0n, 1)).toThrow(RangeError);
    expect(() => solanaMaxFeeLamports(1, -1n, 1)).toThrow(RangeError);
    expect(() => solanaMaxFeeLamports(1, U64_MAX + 1n, 1)).toThrow(RangeError);
    expect(() => solanaMaxFeeLamports(1, 1n, 0)).toThrow(RangeError);
  });
});

describe('decodeSodaxSolanaTransferData', () => {
  it('reads the layout, the amount to u64’s maximum', () => {
    const to = new Uint8Array(20).fill(0xab);
    const hash = new Uint8Array(32).fill(0xcd);
    for (const amount of [1n, 5_000_000_000n, U64_MAX]) expect(decodeSodaxSolanaTransferData(transferData({ amount, to, hash }))).toEqual({ ok: true, transfer: { amount, to, hash } });
  });

  it('refuses 75 and 77 bytes, trailing bytes, and every truncation', () => {
    const full = transferData();
    expect(full).toHaveLength(76);
    expect(decodeSodaxSolanaTransferData(full.subarray(0, 75))).toEqual({ ok: false, reason: 'malformed' });
    expect(decodeSodaxSolanaTransferData(transferData({ trailing: Uint8Array.of(0) }))).toEqual({ ok: false, reason: 'malformed' });
    expect(decodeSodaxSolanaTransferData(transferData({ trailing: new Uint8Array(32) }))).toEqual({ ok: false, reason: 'malformed' });
    for (let n = 0; n < 76; n++) expect(decodeSodaxSolanaTransferData(full.subarray(0, n))).toEqual({ ok: false, reason: 'malformed' });
  });

  it('refuses a `to` of 19, 21 or 32 bytes, laid out honestly or not', () => {
    for (const n of [0, 19, 21, 32]) expect(decodeSodaxSolanaTransferData(transferData({ to: new Uint8Array(n).fill(1) }))).toEqual({ ok: false, reason: 'malformed' });
    for (const len of [0, 19, 21, 32, 0xffff_ffff]) expect(decodeSodaxSolanaTransferData(transferData({ toLen: len }))).toEqual({ ok: false, reason: 'malformed' });
  });

  it('refuses a hash of 0, 31 or 33 bytes, laid out honestly or not', () => {
    for (const n of [0, 31, 33]) expect(decodeSodaxSolanaTransferData(transferData({ hash: new Uint8Array(n).fill(2) }))).toEqual({ ok: false, reason: 'malformed' });
    for (const len of [0, 31, 33, 0x8000_0000, 0xffff_ffff]) expect(decodeSodaxSolanaTransferData(transferData({ hashLen: len }))).toEqual({ ok: false, reason: 'malformed' });
  });

  it('refuses an amount of 0', () => {
    expect(decodeSodaxSolanaTransferData(transferData({ amount: 0n }))).toEqual({ ok: false, reason: 'zero_amount' });
  });

  it('refuses another instruction of the program, or of the connection', () => {
    for (const name of ['recv_message', 'set_owner', 'send_message', 'accept_ownership', 'set_min_rent', 'set_rate_limit']) {
      expect(decodeSodaxSolanaTransferData(transferData({ disc: sha256(utf8(`global:${name}`)).subarray(0, 8) }))).toEqual({ ok: false, reason: 'other_instruction' });
    }
    const off = Uint8Array.from(DISCRIMINATOR);
    off[7] = (off[7] as number) ^ 1;
    expect(decodeSodaxSolanaTransferData(transferData({ disc: off }))).toEqual({ ok: false, reason: 'other_instruction' });
  });
});

describe('sodaxSolanaTransferCall', () => {
  it('refuses the program one byte off, the connection, or any other key as the program', () => {
    const off = Uint8Array.from(ASSET_MANAGER_BYTES);
    off[31] = (off[31] as number) ^ 1;
    expect(sodaxSolanaTransferCall(BASE, TRANSFER_IX, off)).toEqual({ ok: false, reason: 'other_program' });
    expect(sodaxSolanaTransferCall(BASE, TRANSFER_IX, base58.decode(CONNECTION))).toEqual({ ok: false, reason: 'other_program' });
    for (let i = 0; i < BASE.accountKeys.length; i++) {
      if (i === TRANSFER_IX.programIndex) continue;
      expect(sodaxSolanaTransferCall(BASE, { ...TRANSFER_IX, programIndex: i }, ASSET_MANAGER_BYTES)).toEqual({ ok: false, reason: 'other_program' });
    }
    expect(sodaxSolanaTransferCall(BASE, { ...TRANSFER_IX, programIndex: 99 }, ASSET_MANAGER_BYTES)).toEqual({ ok: false, reason: 'other_program' });
  });

  it('refuses ten or twelve accounts, and an index past the keys', () => {
    expect(sodaxSolanaTransferCall(BASE, { ...TRANSFER_IX, accounts: TRANSFER_IX.accounts.slice(0, 10) }, ASSET_MANAGER_BYTES)).toEqual({ ok: false, reason: 'accounts' });
    expect(sodaxSolanaTransferCall(BASE, { ...TRANSFER_IX, accounts: [...TRANSFER_IX.accounts, 0] }, ASSET_MANAGER_BYTES)).toEqual({ ok: false, reason: 'accounts' });
    expect(sodaxSolanaTransferCall(BASE, { ...TRANSFER_IX, accounts: [...TRANSFER_IX.accounts.slice(0, 10), BASE.accountKeys.length] }, ASSET_MANAGER_BYTES)).toEqual({ ok: false, reason: 'accounts' });
  });

  it('refuses bad data after the program and the accounts are right', () => {
    expect(sodaxSolanaTransferCall(BASE, { ...TRANSFER_IX, data: TRANSFER_IX.data.subarray(0, 75) }, ASSET_MANAGER_BYTES)).toEqual({ ok: false, reason: 'malformed' });
    expect(sodaxSolanaTransferCall(BASE, { ...TRANSFER_IX, data: transferData({ amount: 0n }) }, ASSET_MANAGER_BYTES)).toEqual({ ok: false, reason: 'zero_amount' });
  });

  it('reads the instruction wherever it sits in the message', () => {
    const m = withIxs([TRANSFER_IX, LIMIT_IX, PRICE_IX]);
    expect(sodaxSolanaTransferCall(m, m.instructions[0] as SolanaInstruction, ASSET_MANAGER_BYTES)).toMatchObject({ ok: true, call: { amount: 5_000_000_000n } });
  });

  it('throws for a pinned program that isn’t 32 bytes (a caller’s bug)', () => {
    expect(() => sodaxSolanaTransferCall(BASE, TRANSFER_IX, ASSET_MANAGER_BYTES.subarray(1))).toThrow();
  });
});

describe('sodaxSolanaHubMessage', () => {
  const fields = { token: sodaxSolanaNativeToken(), from: new Uint8Array(32).fill(1), to: new Uint8Array(20).fill(2), amount: 5n, hash: new Uint8Array(32).fill(3) };

  it('is the RLP list [token, from, to, amount, hash], the amount minimal', () => {
    for (const amount of [0n, 1n, 0x7fn, 0x80n, 5_000_000_000n, U64_MAX]) {
      const decoded = decodeRlp(sodaxSolanaHubMessage({ ...fields, amount })) as Uint8Array[];
      expect(decoded).toHaveLength(5);
      expect(decoded[0]).toEqual(fields.token);
      expect(decoded[1]).toEqual(fields.from);
      expect(decoded[2]).toEqual(fields.to);
      // Minimal: no leading zero byte, and 0 is the empty string.
      if (amount === 0n) expect(decoded[3]).toHaveLength(0);
      else expect(decoded[3]?.[0]).not.toBe(0);
      expect(BigInt(`0x${toHex(decoded[3] as Uint8Array) || '0'}`)).toBe(amount);
      expect(decoded[4]).toEqual(fields.hash);
    }
    expect(toHex(sodaxSolanaHubMessage({ ...fields, amount: U64_MAX })).includes('88ffffffffffffffff')).toBe(true);
  });

  it('throws for a wrong-sized field or an amount outside u64 (a caller’s bug)', () => {
    expect(() => sodaxSolanaHubMessage({ ...fields, token: new Uint8Array(20) })).toThrow();
    expect(() => sodaxSolanaHubMessage({ ...fields, from: new Uint8Array(31) })).toThrow();
    expect(() => sodaxSolanaHubMessage({ ...fields, to: new Uint8Array(32) })).toThrow();
    expect(() => sodaxSolanaHubMessage({ ...fields, hash: new Uint8Array(33) })).toThrow();
    expect(() => sodaxSolanaHubMessage({ ...fields, amount: -1n })).toThrow(RangeError);
    expect(() => sodaxSolanaHubMessage({ ...fields, amount: U64_MAX + 1n })).toThrow(RangeError);
  });
});

describe('fuzz: a changed byte never reads as something else', () => {
  /** mulberry32, seeded: the same numbers on every machine. */
  function generator(seed: number) {
    let a = seed >>> 0;
    const next = () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    return (n: number) => Math.floor(next() * n);
  }
  const SEED = 0x50da6a;

  /** One random edit: a byte changed, cut, or inserted. */
  function mutate(int: (n: number) => number, b: Uint8Array): Bytes {
    const at = int(b.length + 1);
    const kind = int(3);
    if (kind === 0 && at < b.length) {
      const c = Uint8Array.from(b);
      c[at] = ((c[at] as number) + 1 + int(255)) & 0xff;
      return c;
    }
    if (kind === 1 && at < b.length) return concatBytes(b.subarray(0, at), b.subarray(at + 1));
    return concatBytes(b.subarray(0, at), Uint8Array.of(int(256)), b.subarray(at));
  }

  it('`transfer` data: an accepted change is only in the amount, `to` or hash, and reads back to the same bytes', () => {
    const int = generator(SEED);
    const original = TRANSFER_IX.data;
    let accepted = 0;
    for (let round = 0; round < 5_000; round++) {
      const d = mutate(int, original);
      const r = decodeSodaxSolanaTransferData(d);
      if (!r.ok) continue;
      accepted++;
      expect(transferData(r.transfer), `round ${round}`).toEqual(d);
      // Discriminator and length fields untouched: only bytes 8..16, 20..40 and 44..76 may differ.
      for (const i of [0, 1, 2, 3, 4, 5, 6, 7, 16, 17, 18, 19, 40, 41, 42, 43]) expect(d[i], `round ${round} byte ${i}`).toBe(original[i]);
    }
    expect(accepted).toBeGreaterThan(0);
  });

  it('compute-budget data: an accepted change reads back to the same bytes', () => {
    const int = generator(SEED + 1);
    for (const original of [LIMIT_IX.data, priceData(50_000n)]) {
      for (let round = 0; round < 2_000; round++) {
        const d = mutate(int, original);
        const r = decodeSolanaComputeBudgetData(d);
        if (!r.ok) continue;
        const back = r.setting.kind === 'limit' ? limitData(r.setting.units) : priceData(r.setting.microLamportsPerUnit);
        expect(back, `round ${round}`).toEqual(d);
      }
    }
  });

  it('random bytes of any length never throw', () => {
    const int = generator(SEED + 2);
    for (let round = 0; round < 3_000; round++) {
      const d = Uint8Array.from({ length: int(100) }, () => int(256));
      if (round % 2 === 0 && d.length >= 8) d.set(DISCRIMINATOR);
      expect(() => decodeSodaxSolanaTransferData(d)).not.toThrow();
      expect(() => decodeSolanaComputeBudgetData(d)).not.toThrow();
    }
  });
});
