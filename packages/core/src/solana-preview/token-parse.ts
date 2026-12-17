// The token-send check's strict readers (Solana phase 3b, D1113): a mint, a token account and the Rent sysvar from
// their raw bytes, by our own code (a provider's own "parsed" view is never used), and a token send's simulation with
// its `preTokenBalances`, the one provider-parsed field read (its amount is a decimal string, so exact), which must
// name the mint and owner the bytes do. Anything out of shape throws SolanaReadError (`malformed`), or, for a node that
// doesn't give the start state the rule needs, `unsupported`: then the check is unavailable and Approve stays off.
//
// Layouts (the classic Token program's, spl-token 3.x / 4.x state.rs):
//   mint, 82 bytes:           mint authority COption<Pubkey> (4 + 32) · supply u64 @36 · decimals u8 @44 ·
//                             initialized u8 @45 · freeze authority COption<Pubkey> @46 (4 + 32)
//   token account, 165 bytes: mint @0 · owner @32 · amount u64 @64 · delegate COption<Pubkey> @72 (4 + 32) ·
//                             state u8 @108 (0 uninitialized, 1 initialized, 2 frozen) · is_native COption<u64> @109
//                             (4 + 8) · delegated amount u64 @121 · close authority COption<Pubkey> @129 (4 + 32)
//   Rent sysvar, 17 bytes:    lamports per byte-year u64 @0 · exemption threshold f64 @8 · burn percent u8 @16
import { base58 } from '@scure/base';
import { base64Decode, base64Encode, concatBytes } from '../bytes.ts';
import { isSolanaAddress } from '../addresses.ts';
import { SolanaReadError, parseSimulation } from './parse.ts';
import type { SolanaAccountRead, SolanaTokenBalance, SolanaTokenSimulation } from './types.ts';

/** The Rent sysvar's address, and the program that owns every sysvar. */
export const SOLANA_RENT_SYSVAR = 'SysvarRent111111111111111111111111111111111';
export const SOLANA_SYSVAR_OWNER = 'Sysvar1111111111111111111111111111111111111';
export const SOLANA_MINT_SIZE = 82;
export const SOLANA_TOKEN_ACCOUNT_SIZE = 165;
/** What the runtime adds to every account's size for rent (ACCOUNT_STORAGE_OVERHEAD). */
export const SOLANA_ACCOUNT_STORAGE_OVERHEAD = 128n;

const bad = (message: string): never => {
  throw new SolanaReadError('malformed', message);
};

const u64At = (b: Uint8Array, at: number): bigint => new DataView(b.buffer, b.byteOffset, b.byteLength).getBigUint64(at, true);
const u32At = (b: Uint8Array, at: number): number => new DataView(b.buffer, b.byteOffset, b.byteLength).getUint32(at, true);

/** A COption's tag: 0 (none) or 1 (some); anything else is out of shape. */
function optionAt(b: Uint8Array, at: number, size: number): Uint8Array | null {
  const tag = u32At(b, at);
  // None leaves the bytes after it as they were (spl-token's pack_coption_key writes only the tag): never read them.
  if (tag === 0) return null;
  if (tag !== 1) bad('a COption tag is neither 0 nor 1');
  return b.subarray(at + 4, at + 4 + size);
}

/** An account's data, decoded. */
export const dataOf = (a: NonNullable<SolanaAccountRead>): Uint8Array => base64Decode(a.data);

/** A mint as the classic Token program stores it. */
export interface SolanaMint {
  readonly supply: bigint;
  readonly decimals: number;
  readonly initialized: boolean;
}

/** A mint's 82 bytes; throws SolanaReadError for anything else. */
export function parseMint(data: Uint8Array): SolanaMint {
  if (data.length !== SOLANA_MINT_SIZE) bad('a mint is 82 bytes');
  optionAt(data, 0, 32);
  optionAt(data, 46, 32);
  const init = data[45];
  if (init !== 0 && init !== 1) bad('a mint’s initialized flag is neither 0 nor 1');
  return { supply: u64At(data, 36), decimals: data[44] as number, initialized: init === 1 };
}

/** A token account as the classic Token program stores it. */
export interface SolanaTokenAccountState {
  readonly mint: string;
  readonly owner: string;
  readonly amount: bigint;
  readonly delegate: string | null;
  readonly state: 'uninitialized' | 'initialized' | 'frozen';
  /** Wrapped SOL's rent-exempt reserve when native, else null. */
  readonly native: bigint | null;
  readonly delegatedAmount: bigint;
  readonly closeAuthority: string | null;
}

const STATES = ['uninitialized', 'initialized', 'frozen'] as const;

/** A token account's 165 bytes; throws SolanaReadError for anything else. */
export function parseTokenAccount(data: Uint8Array): SolanaTokenAccountState {
  if (data.length !== SOLANA_TOKEN_ACCOUNT_SIZE) bad('a token account is 165 bytes');
  const state = STATES[data[108] as number];
  if (state === undefined) bad('a token account’s state is not 0, 1 or 2');
  const delegate = optionAt(data, 72, 32);
  const native = optionAt(data, 109, 8);
  const close = optionAt(data, 129, 32);
  return {
    mint: base58.encode(data.subarray(0, 32)),
    owner: base58.encode(data.subarray(32, 64)),
    amount: u64At(data, 64),
    delegate: delegate ? base58.encode(delegate) : null,
    state: state as SolanaTokenAccountState['state'],
    native: native ? u64At(native, 0) : null,
    delegatedAmount: u64At(data, 121),
    closeAuthority: close ? base58.encode(close) : null,
  };
}

/** A token account's bytes with its amount (bytes 64 to 72) zeroed: what must stay the same while the amount moves. */
export function withoutAmount(data: Uint8Array): Uint8Array {
  const c = Uint8Array.from(data);
  c.fill(0, 64, 72);
  return c;
}

/** A mint's bytes with its supply (bytes 36 to 44) zeroed: a faucet can mint between two reads. */
export function withoutSupply(data: Uint8Array): Uint8Array {
  const c = Uint8Array.from(data);
  c.fill(0, 36, 44);
  return c;
}

/**
 * The 165 bytes of a token account the ATA program has just opened for `owner` on `mint` holding `amount`: initialized,
 * no delegate, not native, no delegated amount, no close authority. Base64, as an account's data is kept.
 */
export function freshTokenAccount(mint: string, owner: string, amount: bigint): string {
  const amt = new Uint8Array(8);
  new DataView(amt.buffer).setBigUint64(0, amount, true);
  const rest = new Uint8Array(SOLANA_TOKEN_ACCOUNT_SIZE - 72);
  // State "initialized" at 108 (36 bytes past the delegate's COption at 72).
  rest[108 - 72] = 1;
  return base64Encode(concatBytes(base58.decode(mint), base58.decode(owner), amt, rest));
}

/** The Rent sysvar. */
export interface SolanaRent {
  readonly lamportsPerByteYear: bigint;
  readonly threshold: number;
}

/** The Rent sysvar's account: owned by the sysvar program, 17 bytes. Throws SolanaReadError for anything else. */
export function parseRent(a: SolanaAccountRead): SolanaRent {
  if (a === null || a.owner !== SOLANA_SYSVAR_OWNER || a.executable) return bad('the Rent sysvar is missing or not the sysvar program’s');
  const d = dataOf(a);
  if (d.length !== 17) bad('the Rent sysvar is 17 bytes');
  return { lamportsPerByteYear: u64At(d, 0), threshold: new DataView(d.buffer, d.byteOffset, d.byteLength).getFloat64(8, true) };
}

/**
 * The least an account of `size` bytes must hold (Rent::minimum_balance, and at least 1 lamport as the ATA program
 * asks), or null when the threshold isn't exactly 1 or 2: the chain multiplies by a float, and only those two are
 * computed here exactly ("can't check" otherwise).
 */
export function rentMinimum(rent: SolanaRent, size: number): bigint | null {
  if (rent.threshold !== 1 && rent.threshold !== 2) return null;
  const m = (SOLANA_ACCOUNT_STORAGE_OVERHEAD + BigInt(size)) * rent.lamportsPerByteYear * BigInt(rent.threshold);
  return m > 0n ? m : 1n;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const U64_MAX = (1n << 64n) - 1n;

/** `preTokenBalances` for a message of `keys` account keys: each entry's index, mint, owner and exact amount. */
export function parseTokenBalances(v: unknown, keys: number): SolanaTokenBalance[] {
  if (!Array.isArray(v)) return bad('preTokenBalances is not a list');
  const seen = new Set<number>();
  return v.map((e: unknown) => {
    if (!isObj(e)) return bad('a token balance is not an object');
    const { accountIndex, mint, owner, uiTokenAmount } = e;
    if (typeof accountIndex !== 'number' || !Number.isSafeInteger(accountIndex) || accountIndex < 0 || accountIndex >= keys) return bad('a token balance’s index is out of range');
    if (seen.has(accountIndex)) return bad('two token balances for one account');
    seen.add(accountIndex);
    if (!isSolanaAddress(mint) || !isSolanaAddress(owner)) return bad('a token balance’s mint or owner is not an address');
    if (!isObj(uiTokenAmount) || typeof uiTokenAmount.amount !== 'string' || !/^(0|[1-9][0-9]{0,19})$/u.test(uiTokenAmount.amount)) return bad('a token balance’s amount is not a whole number');
    const amount = BigInt(uiTokenAmount.amount);
    if (amount > U64_MAX) return bad('a token balance’s amount is past u64');
    return { accountIndex, mint, owner, amount };
  });
}

/**
 * simulateTransaction's result for a token send: `n` watched accounts, `keys` message keys. A success must carry the
 * run's own start: `preBalances` and `preTokenBalances` (`unsupported` without them: the exact change can't be measured).
 */
export function parseTokenSimulation(result: unknown, n: number, keys: number): { slot: number; simulation: SolanaTokenSimulation } {
  const { slot, simulation } = parseSimulation(result, n, keys);
  if (!simulation.ok) return { slot, simulation };
  const v = (result as { value: Record<string, unknown> }).value;
  if (simulation.pre === null || v.preTokenBalances === undefined || v.preTokenBalances === null) throw new SolanaReadError('unsupported', 'simulateTransaction: no preBalances or preTokenBalances');
  return { slot, simulation: { ok: true, after: simulation.after, pre: simulation.pre, fee: simulation.fee, preToken: parseTokenBalances(v.preTokenBalances, keys) } };
}
