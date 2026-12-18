// The upgrade check's rule for Sodax deposits on Solana mainnet (the first of the two gates; pure, no caller yet: the
// vault reads the accounts and asks this before the popup and again just before the key is used).
//
// Sodax's asset manager and connection are upgradeable programs: their multisig can replace the code, or the asset
// manager's configuration (where deposits go on the hub, which connection carries them), at once and with no notice.
// The reviewed reading of a deposit (sodax-deposit.ts) and the test run that holds Approve rest on the code Journear
// reviewed, so before a deposit is signed one read must show it is still that code:
//
//   one getMultipleAccounts, base64, at `confirmed`, the first SODAX_SOLANA_UPGRADE_SLICE bytes of each of
//     0 the asset manager           owned by the upgradeable loader, executable, 36 bytes: u32le 2 ("program") and
//                                   the 32 bytes of its program-data address (the loader's address for it, derived
//                                   again offline, and the row's)
//     1 its program data            owned by the loader, not executable, the pinned size (`space`), its first 45 bytes
//                                   the pin: kind 3, the last-deploy slot, the upgrade authority
//     2 the connection              as 0
//     3 its program data            as 1
//     4 the asset manager's config  owned by the asset manager, not executable, 219 bytes, all of them hashing (sha256)
//                                   to the pin
//
// The slice is the config's whole size, so one call brings the config whole and only the head of each program's code.
// `space` (the account's whole size, which nodes give beside a slice) is required: without it a changed size can't be
// seen, so the answer is unavailable.
//
// The verdict: `unchanged` only when all five hold; `changed` when any account differs from its pin in any way (a slot
// one higher, another authority, no authority (frozen: still a change), another size, another owner, a missing account,
// the answers in another order, the config's bytes); `unavailable` when there is no answer to hold to the pins (no
// answer, a provider's error, a timeout, an answer over the transport's cap, one out of shape). The caller refuses both
// `changed` and `unavailable`: nothing is signed unless the reviewed code is shown to be in place.
//
// Never throws on a provider's answer. The program-data addresses are Solana's own addresses for a program's code;
// no wallet derivation changes here.
import { base58 } from '@scure/base';
import { base64Decode, bytesEqual, fromHex, sha256, toHex } from '../bytes.ts';
import { SODAX_NETWORKS, SODAX_SOLANA_UPGRADE_PINS, type SodaxSolanaNetwork, type SodaxSolanaProgramPin } from '../sodax-networks.ts';
import { SOLANA_UPGRADEABLE_LOADER, solanaProgramDataAddressBytes } from './sodax.ts';

/** The bytes of each account the upgrade check asks for: the config's whole size, and the head of each program's code. */
export const SODAX_SOLANA_UPGRADE_SLICE = 219;
/** The program-data head the pins hold: kind, last-deploy slot, upgrade authority. */
export const SOLANA_PROGRAM_DATA_HEAD_BYTES = 45;
/** The size of an upgradeable program's own account: u32le 2 and its program-data address. */
const PROGRAM_ACCOUNT_BYTES = 36;
const PROGRAM_TAG = 2;
/** The commitment the upgrade check reads at. */
export const SODAX_SOLANA_UPGRADE_COMMITMENT = 'confirmed';

/** One account of the upgrade check, as the provider gave it. */
export interface SodaxSolanaGateAccount {
  /** The owning program, base58. */
  readonly owner: string;
  readonly executable: boolean;
  /** The bytes given: the first SODAX_SOLANA_UPGRADE_SLICE (fewer when the account is smaller). */
  readonly data: Uint8Array;
  /** The account's whole size (`space`), not the slice's. */
  readonly size: number;
}

/** What one provider answered: the five accounts in the order asked (null: no such account), or nothing usable. */
export type SodaxSolanaUpgradeRead = { readonly kind: 'read'; readonly accounts: readonly (SodaxSolanaGateAccount | null)[] } | { readonly kind: 'unavailable' };

/** The upgrade check's verdict. Only `unchanged` lets a deposit go on. */
export type SodaxSolanaUpgradeVerdict = 'unchanged' | 'changed' | 'unavailable';

const network = (): SodaxSolanaNetwork => {
  const n = SODAX_NETWORKS.find((r): r is SodaxSolanaNetwork => r.kind === 'solana');
  if (n === undefined) throw new Error('Sodax networks: no Solana row');
  return n;
};

/** The five accounts the upgrade check reads, in its order: the asset manager, its program data, the connection, its program data, the config. */
export function sodaxSolanaUpgradeAccounts(): readonly string[] {
  const n = network();
  return Object.freeze([n.assetManager.program, n.assetManager.programData, n.connection.program, n.connection.programData, n.config]);
}

/**
 * The getMultipleAccounts parameters of the upgrade check (one call). `minContextSlot` (a safe non-negative integer):
 * the node must answer at that slot or later (the caller passes the provider's own finalized slot, proved fresh).
 */
export function sodaxSolanaUpgradeParams(minContextSlot?: number): unknown[] {
  if (minContextSlot !== undefined && (!Number.isSafeInteger(minContextSlot) || minContextSlot < 0)) throw new TypeError('sodaxSolanaUpgradeParams: minContextSlot must be a safe non-negative integer');
  return [
    [...sodaxSolanaUpgradeAccounts()],
    { commitment: SODAX_SOLANA_UPGRADE_COMMITMENT, encoding: 'base64', dataSlice: { offset: 0, length: SODAX_SOLANA_UPGRADE_SLICE }, ...(minContextSlot !== undefined ? { minContextSlot } : {}) },
  ];
}

class OutOfShape extends Error {}
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const bad = (): never => {
  throw new OutOfShape();
};

/** One account of a getMultipleAccounts answer with a slice: strictly, `space` required and the data the slice of it. */
function gateAccount(v: unknown): SodaxSolanaGateAccount | null {
  if (v === null) return null;
  if (!isObj(v)) return bad();
  const { owner, executable, data, space } = v;
  if (typeof owner !== 'string' || typeof executable !== 'boolean') return bad();
  let ownerBytes: Uint8Array;
  try {
    ownerBytes = base58.decode(owner);
  } catch {
    return bad();
  }
  if (ownerBytes.length !== 32 || base58.encode(ownerBytes) !== owner) return bad();
  if (typeof space !== 'number' || !Number.isSafeInteger(space) || space < 0) return bad();
  if (!Array.isArray(data) || data.length !== 2 || data[1] !== 'base64' || typeof data[0] !== 'string') return bad();
  let bytes: Uint8Array;
  try {
    bytes = base64Decode(data[0]);
  } catch {
    return bad();
  }
  if (bytes.length !== Math.min(space, SODAX_SOLANA_UPGRADE_SLICE)) return bad();
  return { owner, executable, data: bytes, size: space };
}

/**
 * A provider's `result` for sodaxSolanaUpgradeParams, read strictly: exactly five accounts, each with its `space`, its
 * data the slice of it. Anything out of shape is `unavailable`. Never throws.
 */
export function parseSodaxSolanaUpgradeAnswer(result: unknown): SodaxSolanaUpgradeRead {
  try {
    if (!isObj(result) || !Array.isArray(result.value) || result.value.length !== 5) return { kind: 'unavailable' };
    return { kind: 'read', accounts: (result.value as unknown[]).map(gateAccount) };
  } catch {
    return { kind: 'unavailable' };
  }
}

/** The program's own account: the loader's, executable, 36 bytes, pointing at its program data (derived and pinned). */
function programHolds(a: SodaxSolanaGateAccount | null, program: string, programData: string): boolean {
  if (a === null || a.owner !== SOLANA_UPGRADEABLE_LOADER || !a.executable || a.size !== PROGRAM_ACCOUNT_BYTES || a.data.length !== PROGRAM_ACCOUNT_BYTES) return false;
  const derived = solanaProgramDataAddressBytes(base58.decode(program));
  if (derived === null || !bytesEqual(derived, base58.decode(programData))) return false;
  const tag = new DataView(a.data.buffer, a.data.byteOffset, a.data.byteLength).getUint32(0, true);
  return tag === PROGRAM_TAG && bytesEqual(a.data.subarray(4), derived);
}

/** The program-data account: the loader's, not executable, the pinned size, the pinned 45-byte head. */
function programDataHolds(a: SodaxSolanaGateAccount | null, pin: SodaxSolanaProgramPin): boolean {
  if (a === null || a.owner !== SOLANA_UPGRADEABLE_LOADER || a.executable || a.size !== pin.size || a.data.length < SOLANA_PROGRAM_DATA_HEAD_BYTES) return false;
  return toHex(a.data.subarray(0, SOLANA_PROGRAM_DATA_HEAD_BYTES)) === pin.head;
}

/**
 * The upgrade check's verdict on one provider's reading (sodaxSolanaUpgradeAccounts' order). `unchanged` only when the
 * two programs, their program data and the config are exactly as pinned. Pure; never throws.
 */
export function sodaxSolanaUpgradeCheck(read: SodaxSolanaUpgradeRead): SodaxSolanaUpgradeVerdict {
  if (read.kind !== 'read') return 'unavailable';
  try {
    if (read.accounts.length !== 5) return 'unavailable';
    const n = network();
    const [am, amData, conn, connData, config] = read.accounts as [SodaxSolanaGateAccount | null, SodaxSolanaGateAccount | null, SodaxSolanaGateAccount | null, SodaxSolanaGateAccount | null, SodaxSolanaGateAccount | null];
    if (!programHolds(am, n.assetManager.program, n.assetManager.programData)) return 'changed';
    if (!programDataHolds(amData, SODAX_SOLANA_UPGRADE_PINS.assetManager)) return 'changed';
    if (!programHolds(conn, n.connection.program, n.connection.programData)) return 'changed';
    if (!programDataHolds(connData, SODAX_SOLANA_UPGRADE_PINS.connection)) return 'changed';
    const pin = SODAX_SOLANA_UPGRADE_PINS.config;
    if (config === null || config.owner !== n.assetManager.program || config.executable || config.size !== pin.size || config.data.length !== pin.size) return 'changed';
    if (!bytesEqual(sha256(config.data), fromHex(pin.sha256))) return 'changed';
    return 'unchanged';
  } catch {
    return 'unavailable';
  }
}

/**
 * The verdict straight from a provider's `result` (parseSodaxSolanaUpgradeAnswer, then sodaxSolanaUpgradeCheck). A
 * caller whose call failed (an error answer, a timeout, an answer over the cap) has no result: it passes
 * `{ kind: 'unavailable' }` to sodaxSolanaUpgradeCheck, or simply refuses. Never throws.
 */
export const sodaxSolanaUpgradeCheckAnswer = (result: unknown): SodaxSolanaUpgradeVerdict => sodaxSolanaUpgradeCheck(parseSodaxSolanaUpgradeAnswer(result));
