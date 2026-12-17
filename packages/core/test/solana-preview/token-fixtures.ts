// The token-send check's fixtures (Solana phase 3b): a token send in the one shape, built with @solana/web3.js (a dev
// dependency only; the two token accounts by its own findProgramAddressSync), the accounts' raw bytes as the Token
// program stores them, and provider answers in the shape devnet's nodes give (recordings-real.json, node 4.5.0).
import { PublicKey, TransactionInstruction } from '@solana/web3.js';
import { base58 } from '@scure/base';
import { base64Encode } from '../../src/bytes.ts';
import { decodeSolanaMessage } from '../../src/solana/codec.ts';
import { SOLANA_RENT_SYSVAR, SOLANA_SYSVAR_OWNER } from '../../src/solana-preview/token-parse.ts';
import { SOLANA_TOKEN_PROGRAM, type SolanaTokenSend } from '../../src/solana-preview/token-seam.ts';
import type { SolanaAccountRead, SolanaTokenBalance, SolanaTokenCheckRequest, SolanaTokenProviderRead, SolanaTokenSimulation } from '../../src/solana-preview/types.ts';
import { RECIPIENT, USER, USER_ADDRESS, legacyWire, messageOf } from '../solana-fixtures.ts';
import { GENESIS, type Answer } from './fixtures.ts';

export const SYSTEM = '11111111111111111111111111111111';
export const TOKEN = SOLANA_TOKEN_PROGRAM;
export const TOKEN_2022 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
export const ATA_PROGRAM = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
/** Devnet USDC (Circle's page), 6 decimals. */
export const MINT = '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU';
export const FROM = USER_ADDRESS;
export const TO = RECIPIENT.toBase58();

const ata = (wallet: string, mint: string): string => PublicKey.findProgramAddressSync([new PublicKey(wallet).toBuffer(), new PublicKey(TOKEN).toBuffer(), new PublicKey(mint).toBuffer()], new PublicKey(ATA_PROGRAM))[0].toBase58();
export const SOURCE = ata(FROM, MINT);
export const DEST = ata(TO, MINT);

/** 25 USDC. */
export const AMOUNT = 25_000_000n;
export const DECIMALS = 6;
export const FEE = 5000n;
/** Devnet's Rent sysvar on 2026-12-16 (the plan's probe): 2,575 lamports a byte, threshold 1.0. */
export const LAMPORTS_PER_BYTE = 2575n;
/** (128 + 165) × 2,575. */
export const SETUP_FEE = 754_475n;

/** The two instructions in the one shape: open the recipient's token account (`open` its data), then TransferChecked. */
export function tokenInstructions(o: Partial<{ open: number[]; amount: bigint; decimals: number; to: string; mint: string; source: string; dest: string }> = {}): TransactionInstruction[] {
  const to = o.to ?? TO;
  const mint = o.mint ?? MINT;
  const dest = o.dest ?? ata(to, mint);
  const source = o.source ?? ata(FROM, mint);
  const k = (a: string, w: boolean, s = false) => ({ pubkey: new PublicKey(a), isSigner: s, isWritable: w });
  const data = new Uint8Array(10);
  data[0] = 12;
  new DataView(data.buffer).setBigUint64(1, o.amount ?? AMOUNT, true);
  data[9] = o.decimals ?? DECIMALS;
  return [
    new TransactionInstruction({ programId: new PublicKey(ATA_PROGRAM), keys: [k(FROM, true, true), k(dest, true), k(to, false), k(mint, false), k(SYSTEM, false), k(TOKEN, false)], data: Buffer.from(o.open ?? [1]) }),
    new TransactionInstruction({ programId: new PublicKey(TOKEN), keys: [k(source, true), k(mint, false), k(dest, true), k(FROM, false, true)], data: Buffer.from(data) }),
  ];
}

export const TOKEN_MESSAGE = (o: Parameters<typeof tokenInstructions>[0] = {}): Uint8Array => Uint8Array.from(messageOf(legacyWire(tokenInstructions(o), USER.publicKey)));
export const KEYS = (bytes: Uint8Array = TOKEN_MESSAGE()): string[] => decodeSolanaMessage(bytes).accountKeys.map((k) => base58.encode(k));

/** The send 3a's rule reads from TOKEN_MESSAGE (built here by hand: the check takes it as given). */
export const SEND: SolanaTokenSend = Object.freeze({
  from: FROM,
  to: TO,
  mint: MINT,
  source: SOURCE,
  destination: DEST,
  amount: AMOUNT,
  decimals: DECIMALS,
  open: 'create_idempotent',
  feeLamports: FEE,
  recentBlockhash: new PublicKey(new Uint8Array(32).fill(3)).toBase58(),
  version: 'legacy',
});
export const TOKEN_REQUEST = (): SolanaTokenCheckRequest => ({ send: SEND, messageBytes: TOKEN_MESSAGE() });

const u64 = (n: bigint) => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, n, true);
  return b;
};
const option = (key: string | null, size = 32): number[] => (key === null ? [0, 0, 0, 0, ...new Uint8Array(size)] : [1, 0, 0, 0, ...base58.decode(key)]);

/** A token account's 165 bytes, base64. */
export function tokenData(o: Partial<{ mint: string; owner: string; amount: bigint; delegate: string | null; state: number; native: bigint | null; delegated: bigint; close: string | null; stale: boolean }> = {}): string {
  const native = o.native ?? null;
  const delegate = o.delegate === undefined ? null : o.delegate;
  const bytes = [
    ...base58.decode(o.mint ?? MINT),
    ...base58.decode(o.owner ?? FROM),
    ...u64(o.amount ?? 0n),
    // A revoked delegate leaves its key after the "none" tag (spl-token writes only the tag): `stale`.
    ...(delegate === null && o.stale ? [0, 0, 0, 0, ...base58.decode(TO)] : option(delegate)),
    o.state ?? 1,
    ...(native === null ? [0, 0, 0, 0, ...new Uint8Array(8)] : [1, 0, 0, 0, ...u64(native)]),
    ...u64(o.delegated ?? 0n),
    ...option(o.close === undefined ? null : o.close),
  ];
  if (bytes.length !== 165) throw new Error(`fixture: token account is ${bytes.length} bytes`);
  return base64Encode(Uint8Array.from(bytes));
}

/** A mint's 82 bytes, base64. */
export function mintData(o: Partial<{ supply: bigint; decimals: number; authority: string | null; freeze: string | null }> = {}): string {
  const bytes = [...option(o.authority === undefined ? TO : o.authority), ...u64(o.supply ?? 1_000_000_000_000n), o.decimals ?? DECIMALS, 1, ...option(o.freeze === undefined ? null : o.freeze)];
  if (bytes.length !== 82) throw new Error('fixture: mint is not 82 bytes');
  return base64Encode(Uint8Array.from(bytes));
}

/** The Rent sysvar's 17 bytes, base64. */
export function rentData(perByte = LAMPORTS_PER_BYTE, threshold = 1): string {
  const b = new Uint8Array(17);
  const v = new DataView(b.buffer);
  v.setBigUint64(0, perByte, true);
  v.setFloat64(8, threshold, true);
  return base64Encode(b);
}

export const acct = (lamports: bigint, owner = SYSTEM, data = '', executable = false): NonNullable<SolanaAccountRead> => ({ lamports, owner, data, executable });

/** Starting balances. */
export const USER_SOL = 2_000_000_000n;
export const TOKEN_RENT = 2_039_280n;
export const MINT_RENT = 1_461_600n;
export const USER_TOKENS = 100_000_000n;
export const THEIR_TOKENS = 7_000_000n;

/** The world before the send, by W's order: the user, their token account, the recipient's (`existing`), the recipient, the mint, the Rent sysvar. */
export function beforeAccounts(o: Partial<{ existing: boolean; recipient: SolanaAccountRead; rent: SolanaAccountRead; mint: SolanaAccountRead; source: SolanaAccountRead; dest: SolanaAccountRead; mintId: string }> = {}): SolanaAccountRead[] {
  const mint = o.mintId ?? MINT;
  return [
    acct(USER_SOL),
    o.source !== undefined ? o.source : acct(TOKEN_RENT, TOKEN, tokenData({ mint, amount: USER_TOKENS })),
    o.dest !== undefined ? o.dest : o.existing ? acct(TOKEN_RENT, TOKEN, tokenData({ mint, owner: TO, amount: THEIR_TOKENS })) : null,
    o.recipient !== undefined ? o.recipient : acct(500_000_000n),
    o.mint !== undefined ? o.mint : acct(MINT_RENT, TOKEN, mintData()),
    o.rent !== undefined ? o.rent : acct(1_009_200n, SOLANA_SYSVAR_OWNER, rentData()),
  ];
}

/** Pre-balances by the message's keys, from the accounts before (programs 1 lamport). */
export function preOf(before: readonly SolanaAccountRead[], keys: readonly string[] = KEYS(), mint: string = MINT): bigint[] {
  const by = new Map<string, bigint>([
    [FROM, before[0]?.lamports ?? 0n],
    [ata(FROM, mint), before[1]?.lamports ?? 0n],
    [ata(TO, mint), before[2]?.lamports ?? 0n],
    [TO, before[3]?.lamports ?? 0n],
    [mint, before[4]?.lamports ?? 0n],
  ]);
  return keys.map((k) => by.get(k) ?? 1n);
}

/** preTokenBalances from the accounts before (the source and, when it exists, the destination). */
export function preTokenOf(before: readonly SolanaAccountRead[], keys: readonly string[] = KEYS(), mint: string = MINT): SolanaTokenBalance[] {
  const out: SolanaTokenBalance[] = [{ accountIndex: keys.indexOf(ata(FROM, mint)), mint, owner: FROM, amount: USER_TOKENS }];
  if (before[2]?.owner === TOKEN) out.push({ accountIndex: keys.indexOf(ata(TO, mint)), mint, owner: TO, amount: THEIR_TOKENS });
  return out;
}

/** What the send does, exactly: the accounts after (the first five watched). */
export function afterAccounts(before: readonly SolanaAccountRead[], o: Partial<{ setupFee: bigint; mint: string }> = {}): SolanaAccountRead[] {
  const mint = o.mint ?? MINT;
  const existing = before[2]?.owner === TOKEN;
  const s = o.setupFee ?? (existing ? 0n : SETUP_FEE - (before[2]?.lamports ?? 0n) > 0n ? SETUP_FEE - (before[2]?.lamports ?? 0n) : 0n);
  return [
    acct(USER_SOL - FEE - s),
    acct(TOKEN_RENT, TOKEN, tokenData({ mint, amount: USER_TOKENS - AMOUNT })),
    existing ? acct(TOKEN_RENT, TOKEN, tokenData({ mint, owner: TO, amount: THEIR_TOKENS + AMOUNT })) : acct((before[2]?.lamports ?? 0n) + s, TOKEN, tokenData({ mint, owner: TO, amount: AMOUNT })),
    before[3] ?? null,
    before[4] ?? null,
  ];
}

/** One provider's reading of the token send, exact unless changed. */
export function tokenRead(o: Partial<{ existing: boolean; beforeSlot: number; slot: number; before: SolanaAccountRead[]; simulation: SolanaTokenSimulation; after: SolanaAccountRead[]; pre: bigint[]; preToken: SolanaTokenBalance[]; fee: bigint | null }> = {}): Extract<SolanaTokenProviderRead, { kind: 'read' }> {
  const before = o.before ?? beforeAccounts({ existing: o.existing ?? false });
  return {
    kind: 'read',
    beforeSlot: o.beforeSlot ?? 1000,
    slot: o.slot ?? 1002,
    before,
    simulation: o.simulation ?? { ok: true, after: o.after ?? afterAccounts(before), pre: o.pre ?? preOf(before), fee: o.fee === undefined ? FEE : o.fee, preToken: o.preToken ?? preTokenOf(before) },
  };
}

/** An account as a provider sends it. */
export const wire = (a: SolanaAccountRead) => (a === null ? null : { data: [a.data, 'base64'], executable: a.executable, lamports: Number(a.lamports), owner: a.owner, rentEpoch: 18446744073709551615, space: Buffer.from(a.data, 'base64').length });

/** Provider answers for a token check: genesis, the six accounts at `slot`, the run at `slot + 2` (exact unless changed). */
export function tokenAnswers(o: Partial<{ slot: number; existing: boolean; before: SolanaAccountRead[]; after: SolanaAccountRead[]; err: unknown; preToken: unknown; pre: bigint[] | null; mint: string }> = {}): Record<string, Answer[]> {
  const slot = o.slot ?? 1000;
  // `mint`: another mint's send (TOKEN_MESSAGE({ mint })), its token accounts and keys throughout; devnet USDC by default.
  const mint = o.mint ?? MINT;
  const keys = KEYS(mint === MINT ? TOKEN_MESSAGE() : TOKEN_MESSAGE({ mint }));
  const before = o.before ?? beforeAccounts({ existing: o.existing ?? false, mintId: mint });
  const after = o.after ?? afterAccounts(before, { mint });
  const preToken = o.preToken !== undefined ? o.preToken : preTokenOf(before, keys, mint).map((b) => ({ accountIndex: b.accountIndex, mint: b.mint, owner: b.owner, programId: TOKEN, uiTokenAmount: { amount: String(b.amount), decimals: DECIMALS, uiAmount: null, uiAmountString: '' } }));
  const pre = o.pre === undefined ? preOf(before, keys, mint) : o.pre;
  return {
    getGenesisHash: [{ result: GENESIS }],
    getMultipleAccounts: [{ result: { context: { apiVersion: '4.5.0', slot }, value: before.map(wire) } }],
    simulateTransaction: [
      {
        result: {
          context: { apiVersion: '4.5.0', slot: slot + 2 },
          value: {
            err: o.err ?? null,
            accounts: o.err ? null : after.map(wire),
            fee: Number(FEE),
            preBalances: pre === null ? null : pre.map(Number),
            preTokenBalances: preToken,
            logs: [],
            replacementBlockhash: null,
            returnData: null,
            unitsConsumed: 30_000,
          },
        },
      },
    ],
  };
}

export { SOLANA_RENT_SYSVAR };
