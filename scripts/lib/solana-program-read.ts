// The Solana reads of the upgrade watch (piece M6c): what check-reviewed-programs (lib/reviewed-programs-check.ts) and
// solana-program-keep.ts ask a Solana mainnet provider, and how they read its answers. Read-only: plain JSON-RPC over
// `fetch` (lib/program-rpc.ts), four methods only, nothing signed, nothing sent:
//   - getGenesisHash: which chain the provider is on;
//   - getSlot (finalized) and getBlockTime of that slot: how far along it is, and how old its latest finalized block;
//   - getMultipleAccounts (base64, finalized, no slice, `minContextSlot` the slot just read): every watched account,
//     ten to a call (PublicNode's most), so one provider's reads are of a slot or two; the program-data accounts come
//     whole, code and all;
//   - getAccountInfo (the same, one account): the keep tool's download of one program's code;
//   - nothing else (the Squads vault and every program-derived address are recomputed offline).
//
// A provider that doesn't answer (a timeout, unreachable, an HTTP error or a JSON-RPC error, after one more ask) is a
// ProviderDownError: the check couldn't run. Every parser is strict, as a check that fails closed must be: an answer
// about another account, a field missing, a size that isn't the data's, a discriminator that isn't the layout's, bytes
// left over that aren't zero, is a ProgramReadError, never a guessed or empty value.
//
// The layouts (the account discriminators and field orders) are the ones the programs' own published interfaces name,
// each held to the bytes read on 2026-12-18: an interface is not evidence of what the code does (docs/program-review.md),
// only of how to name the bytes, and a layout that stops fitting the bytes fails the check.
import { createHash } from 'node:crypto';
import { bytesToHex } from '@noble/hashes/utils';
import { solanaProgramAddress } from '@hana-id/core';
import { ProgramReadError, type ProgramIo, providerLabel, rpc } from './program-rpc.ts';
import { base58Decode, base58Encode } from './sui-bcs.ts';

/** The commitment every watch read is at: finalized, so a read can't be of a fork that is later dropped. */
export const SOLANA_WATCH_COMMITMENT = 'finalized';
/**
 * The most read of one getMultipleAccounts answer: the three programs' code (about 1.2 MB, 1.6 MB as base64 on
 * 2026-12-18) and the small accounts, with room for the code to grow to about three times that. More fails.
 */
export const SOLANA_ACCOUNTS_BODY_LIMIT = 6 * 1024 * 1024;
/** How long the accounts answer (megabytes) may take. */
export const SOLANA_ACCOUNTS_TIMEOUT_MS = 60_000;

export const SOLANA_UPGRADEABLE_LOADER = 'BPFLoaderUpgradeab1e11111111111111111111111';
export const SOLANA_SYSTEM_PROGRAM = '11111111111111111111111111111111';
export const SOLANA_TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
/** Squads v4, the multisig program Sodax's upgrade authority is a vault of. */
export const SQUADS_V4_PROGRAM = 'SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf';
/** The loader's program-data head: kind (u32le 3), last-deploy slot (u64le), upgrade authority (an option: 1 and 32 bytes, or 0). */
export const SOLANA_PROGRAM_DATA_HEAD_BYTES = 45;

const bad = (m: string): never => {
  throw new ProgramReadError(m);
};

/** A base58 address as 32 bytes; throws ProgramReadError for anything else (not base58, another length, not canonical). */
export function solanaKey(s: string): Uint8Array {
  let b: Uint8Array;
  try {
    b = base58Decode(s);
  } catch {
    return bad(`${JSON.stringify(s)} is not a Solana address`);
  }
  if (b.length !== 32 || base58Encode(b) !== s) return bad(`${JSON.stringify(s)} is not a Solana address`);
  return b;
}
export const solanaAddressOf = (b: Uint8Array): string => base58Encode(b);

/** The program-derived address of `seeds` under `program` (base58), offline. */
export function solanaPda(seeds: readonly (string | Uint8Array)[], program: string): string {
  const a = solanaProgramAddress(
    seeds.map((s) => (typeof s === 'string' ? new TextEncoder().encode(s) : s)),
    solanaKey(program),
  );
  if (a === null) return bad(`no program address for those seeds under ${program}`);
  return base58Encode(a);
}

/** Where the upgradeable loader keeps `program`'s code: its program-derived address of the program id. Offline. */
export const solanaProgramDataOf = (program: string): string => solanaPda([solanaKey(program)], SOLANA_UPGRADEABLE_LOADER);

/** A Squads v4 multisig's vault `index` (its seeds "multisig", the multisig, "vault", the index as one byte). Offline. */
export function squadsVault(multisig: string, index: number): string {
  if (!Number.isInteger(index) || index < 0 || index > 255) return bad('a Squads vault index is one byte');
  return solanaPda(['multisig', solanaKey(multisig), 'vault', Uint8Array.of(index)], SQUADS_V4_PROGRAM);
}

/** A provider's head: its genesis hash, its latest finalized slot and that block's time (seconds). */
export interface SolanaHead {
  readonly genesisHash: string;
  readonly slot: number;
  readonly blockTime: number;
}

const wholeNumber = (v: unknown, label: string, method: string): number => (typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : bad(`${label} ${method}: a number out of shape`));

export async function readSolanaHead(io: ProgramIo, url: string): Promise<SolanaHead> {
  const label = providerLabel(url);
  const genesisHash = await rpc(io, url, 'getGenesisHash', []);
  if (typeof genesisHash !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/u.test(genesisHash)) return bad(`${label} getGenesisHash: not a hash`);
  const slot = wholeNumber(await rpc(io, url, 'getSlot', [{ commitment: SOLANA_WATCH_COMMITMENT }]), label, 'getSlot');
  const blockTime = wholeNumber(await rpc(io, url, 'getBlockTime', [slot]), label, 'getBlockTime');
  return { genesisHash, slot, blockTime };
}

/** One account as the provider gave it: its owning program, whether it is a program, and all of its data. */
export interface SolanaAccountRead {
  readonly owner: string;
  readonly executable: boolean;
  readonly data: Uint8Array;
}

function accountOf(v: unknown, what: string): SolanaAccountRead | null {
  if (v === null) return null;
  if (typeof v !== 'object' || Array.isArray(v)) return bad(`${what}: an account out of shape`);
  const { owner, executable, data, space } = v as Record<string, unknown>;
  if (typeof owner !== 'string' || typeof executable !== 'boolean') return bad(`${what}: an account without its owner`);
  solanaKey(owner);
  if (!Array.isArray(data) || data.length !== 2 || data[1] !== 'base64' || typeof data[0] !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/u.test(data[0])) return bad(`${what}: an account whose data isn't base64`);
  const bytes = Uint8Array.from(Buffer.from(data[0], 'base64'));
  // `space` (the account's size) is given by current nodes; when given, the data must be all of it.
  if (space !== undefined && space !== bytes.length) return bad(`${what}: data of ${bytes.length} bytes for an account of ${String(space)}`);
  return { owner, executable, data: bytes };
}

/** The most accounts one getMultipleAccounts asks for: PublicNode refuses more than 10 ("A maximum of 10 accounts"). */
export const SOLANA_ACCOUNTS_PER_CALL = 10;

/**
 * Every account of `addresses`, in getMultipleAccounts calls of at most SOLANA_ACCOUNTS_PER_CALL at the finalized
 * commitment, each no older than `minSlot`: the lowest and highest slot the answers are of, and each account (null:
 * there is none) in the order asked. Anything else is a ProgramReadError: another number of accounts, an answer older
 * than `minSlot`, an account out of shape.
 */
export async function readSolanaAccounts(io: ProgramIo, url: string, addresses: readonly string[], minSlot: number): Promise<{ slot: number; lastSlot: number; accounts: (SolanaAccountRead | null)[] }> {
  const label = providerLabel(url);
  for (const a of addresses) solanaKey(a);
  const accounts: (SolanaAccountRead | null)[] = [];
  const slots: number[] = [];
  for (let i = 0; i < addresses.length; i += SOLANA_ACCOUNTS_PER_CALL) {
    const asked = addresses.slice(i, i + SOLANA_ACCOUNTS_PER_CALL);
    const r = await rpc(io, url, 'getMultipleAccounts', [asked, { encoding: 'base64', commitment: SOLANA_WATCH_COMMITMENT, minContextSlot: minSlot }], { bodyLimit: SOLANA_ACCOUNTS_BODY_LIMIT, timeoutMs: SOLANA_ACCOUNTS_TIMEOUT_MS });
    if (typeof r !== 'object' || r === null || Array.isArray(r)) return bad(`${label} getMultipleAccounts: an answer out of shape`);
    const { context, value } = r as { context?: { slot?: unknown }; value?: unknown };
    const slot = wholeNumber(context?.slot, label, 'getMultipleAccounts');
    if (slot < minSlot) return bad(`${label} getMultipleAccounts: an answer of slot ${slot}, older than its latest finalized ${minSlot}`);
    if (!Array.isArray(value) || value.length !== asked.length) return bad(`${label} getMultipleAccounts: ${Array.isArray(value) ? value.length : 'no'} accounts for the ${asked.length} asked`);
    slots.push(slot);
    accounts.push(...value.map((v, j) => accountOf(v, `${label} getMultipleAccounts ${asked[j]}`)));
  }
  if (slots.length === 0) return bad('no account asked');
  return { slot: Math.min(...slots), lastSlot: Math.max(...slots), accounts };
}

/** One account whole (getAccountInfo, finalized): the keep tool's download. */
export async function readSolanaAccount(io: ProgramIo, url: string, address: string): Promise<{ slot: number; account: SolanaAccountRead | null }> {
  const label = providerLabel(url);
  solanaKey(address);
  const r = await rpc(io, url, 'getAccountInfo', [address, { encoding: 'base64', commitment: SOLANA_WATCH_COMMITMENT }], { bodyLimit: SOLANA_ACCOUNTS_BODY_LIMIT, timeoutMs: SOLANA_ACCOUNTS_TIMEOUT_MS });
  if (typeof r !== 'object' || r === null || Array.isArray(r)) return bad(`${label} getAccountInfo: an answer out of shape`);
  const { context, value } = r as { context?: { slot?: unknown }; value?: unknown };
  return { slot: wholeNumber(context?.slot, label, 'getAccountInfo'), account: accountOf(value ?? null, `${label} getAccountInfo ${address}`) };
}

const view = (b: Uint8Array): DataView => new DataView(b.buffer, b.byteOffset, b.byteLength);

/** A program's own account: the loader's, executable, 36 bytes, u32le 2 and the address of its program data. */
export function programAccountData(a: SolanaAccountRead | null, program: string): string {
  if (a === null) return bad(`${program}: no such account`);
  if (a.owner !== SOLANA_UPGRADEABLE_LOADER || !a.executable) return bad(`${program}: not an upgradeable program (owner ${a.owner}, executable ${a.executable})`);
  if (a.data.length !== 36 || view(a.data).getUint32(0, true) !== 2) return bad(`${program}: a program account out of shape`);
  return base58Encode(a.data.subarray(4));
}

/** A program-data account, as the watch compares it. `size` is the account's whole size; the code is what follows the 45-byte head. */
export interface SolanaProgramDataRead {
  readonly lastDeploySlot: number;
  /** The upgrade authority, or null once the program is frozen. */
  readonly upgradeAuthority: string | null;
  readonly size: number;
  /** sha256 of the code (every byte after the head), hex. */
  readonly codeSha256: string;
  /** The 45-byte head, hex (what gate 1 pins). */
  readonly head: string;
  readonly code: Uint8Array;
}

export function programDataOf(a: SolanaAccountRead | null, address: string): SolanaProgramDataRead {
  if (a === null) return bad(`${address}: no such account`);
  if (a.owner !== SOLANA_UPGRADEABLE_LOADER || a.executable) return bad(`${address}: not a program-data account (owner ${a.owner}, executable ${a.executable})`);
  if (a.data.length <= SOLANA_PROGRAM_DATA_HEAD_BYTES) return bad(`${address}: a program-data account with no code`);
  const d = view(a.data);
  if (d.getUint32(0, true) !== 3) return bad(`${address}: not a program-data account (kind ${d.getUint32(0, true)})`);
  const slot = d.getBigUint64(4, true);
  if (slot > BigInt(Number.MAX_SAFE_INTEGER)) return bad(`${address}: a last-deploy slot out of range`);
  const tag = a.data[12];
  let upgradeAuthority: string | null;
  if (tag === 1) upgradeAuthority = base58Encode(a.data.subarray(13, 45));
  // Frozen: the loader writes only the None tag, so the 32 bytes after it may still hold the authority from before
  // (Squads v4's program data does); the loader never reads them again.
  else if (tag === 0) upgradeAuthority = null;
  else return bad(`${address}: an upgrade authority out of shape`);
  const code = a.data.subarray(SOLANA_PROGRAM_DATA_HEAD_BYTES);
  // Node's own SHA-256: the three programs' code is 2.7 MB a provider, about ten times slower to hash in JavaScript.
  return { lastDeploySlot: Number(slot), upgradeAuthority, size: a.data.length, codeSha256: createHash('sha256').update(code).digest('hex'), head: bytesToHex(a.data.subarray(0, SOLANA_PROGRAM_DATA_HEAD_BYTES)), code };
}

/** The gate's 45-byte head (hex) for a recorded program: kind 3, the slot, the authority. What SODAX_SOLANA_UPGRADE_PINS holds. */
export function programDataHead(lastDeploySlot: number, upgradeAuthority: string | null): string {
  const b = new Uint8Array(SOLANA_PROGRAM_DATA_HEAD_BYTES);
  const d = view(b);
  d.setUint32(0, 3, true);
  d.setBigUint64(4, BigInt(lastDeploySlot), true);
  if (upgradeAuthority !== null) {
    b[12] = 1;
    b.set(solanaKey(upgradeAuthority), 13);
  }
  return bytesToHex(b);
}

/** A reader over one account's bytes, every step bounds-checked. */
class Cursor {
  o = 0;
  constructor(
    readonly b: Uint8Array,
    readonly what: string,
  ) {}
  take(n: number): Uint8Array {
    if (n < 0 || this.o + n > this.b.length) return bad(`${this.what}: the data ends early (a layout out of shape)`);
    const r = this.b.subarray(this.o, this.o + n);
    this.o += n;
    return r;
  }
  u8 = (): number => this.take(1)[0]!;
  u16 = (): number => view(this.take(2)).getUint16(0, true);
  u32 = (): number => view(this.take(4)).getUint32(0, true);
  u64 = (): bigint => view(this.take(8)).getBigUint64(0, true);
  u128 = (): bigint => {
    const d = view(this.take(16));
    return d.getBigUint64(0, true) | (d.getBigUint64(8, true) << 64n);
  };
  key = (): string => base58Encode(this.take(32));
  bool(): boolean {
    const v = this.u8();
    return v === 0 ? false : v === 1 ? true : bad(`${this.what}: a bool out of shape`);
  }
  /** Borsh `Vec<u8>`/`bytes`: u32le length and the bytes (at most `max`). */
  bytes(max: number): string {
    const n = this.u32();
    if (n > max) return bad(`${this.what}: a byte string of ${n}, more than ${max}`);
    return `0x${bytesToHex(this.take(n))}`;
  }
  option<T>(f: () => T): T | null {
    const t = this.u8();
    return t === 0 ? null : t === 1 ? f() : bad(`${this.what}: an option out of shape`);
  }
  /** The bytes left: none, or only zeros (space an account keeps for growth). Anything else is out of shape. */
  rest(): string {
    const r = this.b.subarray(this.o);
    if (!r.every((x) => x === 0)) return bad(`${this.what}: ${r.length} bytes after its fields that aren't zero`);
    return r.length === 0 ? 'none' : `${r.length} zero bytes`;
  }
}

/** How a `solana-account` record's data is read. */
export type SolanaAccountLayout =
  | 'sodax-asset-manager-config'
  | 'sodax-connection-config'
  | 'sodax-rate-limit-state'
  | 'sodax-rate-limit-config'
  | 'sodax-vault-native'
  | 'sodax-token-account-fee'
  | 'token-account'
  | 'anchor-idl';

/** Each layout's 8-byte discriminator (Anchor's account names), hex; the token account has none. */
const DISCRIMINATORS: Readonly<Record<Exclude<SolanaAccountLayout, 'token-account'>, string>> = Object.freeze({
  'sodax-asset-manager-config': 'ef507117793c1776', // AmConfig
  'sodax-connection-config': '9b0caae01efacc82', // Config
  'sodax-rate-limit-state': 'd8926b5e684bb6b1', // State
  'sodax-rate-limit-config': 'ace908110faed8b0', // RateLimitConfig: one token's limit
  'sodax-vault-native': '1e9c4ca3fdd3711a', // VaultNative
  'sodax-token-account-fee': '2fd7e3484345fef5', // TokenAccountCreationFee
  'anchor-idl': '184662bf3a907b9e', // the published interface's account
});

/**
 * An account's data decoded by its layout: its fields as text, each compared by the check. A field that moves with
 * ordinary use (the connection's message counter, a token account's balance) is left out; so are lamports, everywhere.
 */
export function decodeSolanaAccount(layout: SolanaAccountLayout, data: Uint8Array, what: string): Record<string, string> {
  const c = new Cursor(data, what);
  if (layout !== 'token-account') {
    const disc = bytesToHex(c.take(8));
    if (disc !== DISCRIMINATORS[layout]) return bad(`${what}: discriminator ${disc}, not the ${layout} layout's`);
  }
  const s = (v: bigint | number | boolean): string => String(v);
  switch (layout) {
    case 'sodax-asset-manager-config': {
      const f = { owner: c.key(), hubChainId: s(c.u128()), hubAssetManager: c.bytes(64), connectionProgram: c.key(), rateLimitProgram: c.key(), rateLimitConfig: c.key(), bump: s(c.u8()) };
      return { ...f, proposedOwner: c.option(() => c.key()) ?? 'none', minRent: c.option(() => s(c.u64())) ?? 'none', rest: c.rest() };
    }
    case 'sodax-connection-config': {
      const admin = c.key();
      const chainId = s(c.u128());
      const n = c.u32();
      if (n > 32) return bad(`${what}: ${n} validators`);
      const validators = Array.from({ length: n }, () => `0x${bytesToHex(c.take(65))}`).join(' ') || 'none';
      const threshold = s(c.u8());
      c.u128(); // sn: the message counter, one more per message sent; left out
      return { admin, chainId, validators, threshold, bump: s(c.u8()), rest: c.rest() };
    }
    case 'sodax-rate-limit-state': {
      const f = { paused: s(c.bool()), assetManager: c.key(), connection: c.key(), hubAdmin: c.bytes(64), hubManager: c.bytes(64), hubChainId: s(c.u128()) };
      const n = c.u32();
      if (n > 32) return bad(`${what}: ${n} hub signers`);
      const hubSigners = Array.from({ length: n }, () => c.bytes(128)).join(' ') || 'none';
      return { ...f, hubSigners, authority: c.key(), bump: s(c.u8()), rest: c.rest() };
    }
    case 'sodax-rate-limit-config': {
      const f = { ratePerSecond: s(c.u64()), maxAvailable: s(c.u64()) };
      c.u64(); // last_updated: moves with every payout; left out
      c.u64(); // available: moves with every payout; left out
      return { ...f, isInitialized: s(c.bool()), tokenMint: c.key(), bump: s(c.u8()), rest: c.rest() };
    }
    case 'sodax-vault-native':
      return { bump: s(c.u8()), rest: c.rest() };
    case 'sodax-token-account-fee':
      return { token: c.key(), fee: s(c.u64()), rest: c.rest() };
    case 'anchor-idl': {
      const authority = c.key();
      const n = c.u32();
      c.take(n);
      return { authority, length: s(n), rest: c.rest() };
    }
    case 'token-account': {
      if (data.length !== 165) return bad(`${what}: a token account of ${data.length} bytes, not 165`);
      const mint = c.key();
      const owner = c.key();
      c.u64(); // amount: the balance, left out
      const coption = (f: () => string): string => {
        const t = c.u32();
        const v = f();
        if (t === 0) return /^1{32}$/u.test(v) || v === '0' ? 'none' : bad(`${what}: an empty option with a value`);
        return t === 1 ? v : bad(`${what}: an option out of shape`);
      };
      const delegate = coption(() => c.key());
      const state = c.u8();
      const isNative = coption(() => s(c.u64()));
      const delegatedAmount = s(c.u64());
      const closeAuthority = coption(() => c.key());
      return { mint, owner, delegate, state: state === 1 ? 'initialized' : state === 2 ? 'frozen' : `state ${state}`, isNative, delegatedAmount, closeAuthority };
    }
  }
}

/** A Squads v4 multisig, as the watch reads it. `transactionIndex` is watched, not compared. */
export interface SquadsMultisigRead {
  readonly creator: string;
  /** null: no config authority (the multisig changes itself only by its own vote). */
  readonly configAuthority: string | null;
  readonly threshold: number;
  readonly timeLock: number;
  readonly transactionIndex: number;
  readonly staleTransactionIndex: number;
  readonly rentCollector: string | null;
  readonly bump: number;
  /** Each member's key and permissions mask (1 initiate, 2 vote, 4 execute), in the account's order. */
  readonly members: readonly { readonly member: string; readonly permissions: number }[];
}

const SQUADS_MULTISIG_DISCRIMINATOR = 'e07479ba44a14fec';

export function decodeSquadsMultisig(a: SolanaAccountRead | null, address: string): SquadsMultisigRead {
  if (a === null) return bad(`${address}: no such account`);
  if (a.owner !== SQUADS_V4_PROGRAM || a.executable) return bad(`${address}: not a Squads v4 multisig (owner ${a.owner})`);
  const c = new Cursor(a.data, address);
  if (bytesToHex(c.take(8)) !== SQUADS_MULTISIG_DISCRIMINATOR) return bad(`${address}: not a Squads v4 multisig (discriminator)`);
  const creator = c.key();
  const authority = c.key();
  const threshold = c.u16();
  const timeLock = c.u32();
  const index = c.u64();
  const stale = c.u64();
  if (index > BigInt(Number.MAX_SAFE_INTEGER) || stale > index) return bad(`${address}: a transaction index out of shape`);
  const rentCollector = c.option(() => c.key());
  const bump = c.u8();
  const n = c.u32();
  if (n < 1 || n > 65_535) return bad(`${address}: ${n} members`);
  const members = Array.from({ length: n }, () => ({ member: c.key(), permissions: c.u8() }));
  c.rest();
  return { creator, configAuthority: authority === SOLANA_SYSTEM_PROGRAM ? null : authority, threshold, timeLock, transactionIndex: Number(index), staleTransactionIndex: Number(stale), rentCollector, bump, members };
}
