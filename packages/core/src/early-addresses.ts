// Addresses shown before the wallet's key confirms them ("not yet confirmed"): the shortened form both the sign-in
// window and the partner client show, the lines the window is sent, and the first SDK version that can take them.
//
// The rule these serve: an address that the key hasn't confirmed yet is shown shortened, marked as still loading,
// never copyable, and never used as a deposit address. The window is only ever sent the shortened text; a partner
// page that asked for them gets the full address for reading balances, behind a type that is not a string.
import { checksumEvmAddress, isNearImplicitAccountId, isStellarAddress, parseEvmAddress } from './addresses.ts';

/** The chains a wallet has, in their fixed order. */
export const EARLY_CHAINS = Object.freeze(['stellar', 'evm', 'near'] as const);
export type EarlyChain = (typeof EARLY_CHAINS)[number];
export const isEarlyChain = (v: unknown): v is EarlyChain => v === 'stellar' || v === 'evm' || v === 'near';

/**
 * The first SDK version that takes the `unconfirmedAddresses` and `unconfirmedAddressesEnd` events and sends the
 * `hana_unconfirmedAddresses` request. The vault sends the events only to an SDK whose hello names this version or a
 * later one, and only after that SDK asked on its port.
 */
export const UNCONFIRMED_SDK_MIN = '0.6.0';

/**
 * Quiet sign-in (D1009, decision 7): the first SDK version that both joins a running sign-in on a repeat `login()`
 * (piece 1) and makes a signing call wait for the wallet (piece 2). For a page whose hello names this version or a
 * later one the vault's card shows nothing while the wallet loads; any other page (an older SDK, a pre-release, a
 * hello with no version) keeps the one-line "Loading your wallet…" card. The packages' own version moves to it in the
 * release commit only, so a build with only some of the pieces never names it. Nothing but the card depends on it: no
 * check, key or approval.
 */
export const QUIET_SIGNIN_SDK_MIN = '0.7.0';

/** The ellipsis between a shortened address's two ends: one character. */
export const SHORT_ADDRESS_GAP = '…';

/** How many characters each chain keeps at the start and at the end. */
const KEPT: Readonly<Record<EarlyChain, { head: number; tail: number }>> = Object.freeze({
  // `0x` and the next 4, then the last 4.
  evm: { head: 6, tail: 4 },
  // `G` and the next 4, then the last 4.
  stellar: { head: 5, tail: 4 },
  // The first 4 and the last 4 of the 64-character implicit account.
  near: { head: 4, tail: 4 },
});

/** True only for `address` in `chain`'s canonical form: Stellar `G…` (checksum), EVM EIP-55, NEAR 64 lowercase hex. */
export function isCanonicalAddress(chain: EarlyChain, address: unknown): address is string {
  if (typeof address !== 'string') return false;
  if (chain === 'stellar') return /^G[A-Z2-7]{55}$/u.test(address) && isStellarAddress(address);
  if (chain === 'near') return isNearImplicitAccountId(address);
  if (chain !== 'evm' || !/^0x[0-9a-fA-F]{40}$/u.test(address)) return false;
  try {
    return checksumEvmAddress(parseEvmAddress(address)) === address;
  } catch {
    return false;
  }
}

/**
 * The shortened form of a canonical address: `0x3623…fE72` (EVM, letter case kept), `GDQP2…7XKA` (Stellar),
 * `3f2a…9c01` (NEAR). The sign-in window and the partner client use this one function, so the two never differ.
 * Throws on anything that is not a canonical address of `chain`.
 */
export function shortWalletAddress(chain: EarlyChain, address: string): string {
  if (!isEarlyChain(chain) || !isCanonicalAddress(chain, address)) throw new Error('Not a canonical address of that chain');
  const { head, tail } = KEPT[chain];
  return `${address.slice(0, head)}${SHORT_ADDRESS_GAP}${address.slice(-tail)}`;
}

const SHORT_FORMS: Readonly<Record<EarlyChain, RegExp>> = Object.freeze({
  evm: /^0x[0-9a-fA-F]{4}…[0-9a-fA-F]{4}$/u,
  stellar: /^G[A-Z2-7]{4}…[A-Z2-7]{4}$/u,
  near: /^[0-9a-f]{4}…[0-9a-f]{4}$/u,
});

/** True only for text in `chain`'s shortened form: nothing longer, and never a whole address. */
export const isShortAddress = (chain: EarlyChain, v: unknown): v is string => isEarlyChain(chain) && typeof v === 'string' && SHORT_FORMS[chain].test(v);

/** The two ends of a shortened address, for words a screen reader can say ("starting 0x3623, ending fE72"). */
export function shortAddressEnds(short: string): { start: string; end: string } {
  const i = short.indexOf(SHORT_ADDRESS_GAP);
  if (i <= 0 || i !== short.lastIndexOf(SHORT_ADDRESS_GAP) || i === short.length - 1) throw new Error('Not a shortened address');
  return { start: short.slice(0, i), end: short.slice(i + 1) };
}

/** One line the sign-in window shows: a chain and its address's shortened form (never the address itself). */
export interface EarlyLine {
  chain: EarlyChain;
  short: string;
}

/** 0 to 3 lines (at least 1 when `min` is 1), distinct chains in the fixed order, each a shortened form. */
export function isEarlyLines(v: unknown, min: 0 | 1 = 0): v is EarlyLine[] {
  if (!Array.isArray(v) || v.length < min || v.length > EARLY_CHAINS.length) return false;
  let last = -1;
  for (const line of v) {
    if (typeof line !== 'object' || line === null || Array.isArray(line)) return false;
    const l = line as Record<string, unknown>;
    if (Object.keys(l).length !== 2 || !isEarlyChain(l.chain) || !isShortAddress(l.chain, l.short)) return false;
    const at = EARLY_CHAINS.indexOf(l.chain);
    if (at <= last) return false;
    last = at;
  }
  return true;
}

/** The window's lines for `{chain, address}` pairs: each shortened here, in the fixed order. Throws on a bad address. */
export function earlyLines(addresses: readonly { chain: EarlyChain; address: string }[]): EarlyLine[] {
  const lines = addresses.map((a) => ({ chain: a.chain, short: shortWalletAddress(a.chain, a.address) }));
  lines.sort((a, b) => EARLY_CHAINS.indexOf(a.chain) - EARLY_CHAINS.indexOf(b.chain));
  if (!isEarlyLines(lines)) throw new Error('A chain twice');
  return lines;
}

/**
 * The addresses of one chain set as the vault sends them on the port in `unconfirmedAddresses`: only the chains that
 * passed the check (never an empty object), each canonical.
 */
export interface UnconfirmedPortAddresses {
  stellar?: string;
  evm?: string;
  near?: string;
}

/** True for 1 to 3 known chains, each a canonical address of that chain, and nothing else. */
export function isUnconfirmedPortAddresses(v: unknown): v is UnconfirmedPortAddresses {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const keys = Object.keys(v);
  if (keys.length < 1 || keys.length > EARLY_CHAINS.length) return false;
  return keys.every((k) => isEarlyChain(k) && isCanonicalAddress(k, (v as Record<string, unknown>)[k]));
}

/** The sign-in's attempt id on the port: 16 random bytes, lowercase hex. */
export const isEarlyAttempt = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{32}$/u.test(v);
