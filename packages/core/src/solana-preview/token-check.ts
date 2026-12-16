// The token-send check's rule (Solana phase 3b, D1113): each provider's reading held to the exact change on its own,
// then the two compared on the verdict and on everything the window shows. Pure; never throws.
//
// D1109's lesson, carried over: anything but the card's exact change is "not exact" (red, Approve off: D1113 point
// 7), in either direction, measured from the simulation's own starting state (`preBalances`, `preTokenBalances`).
// With amount a, fee f (5,000 lamports) and setup fee s:
//
//   the user (SOL)                      lamports −f −s from its pre-balance; a plain System account before and after
//   the user's token account            amount −a from its pre-token-balance (which must name the mint and the user);
//                                       every other byte as before; lamports as at the start
//   the recipient's token account,      amount +a from its pre-token-balance (which must name the mint and the
//     existing                          recipient); every other byte as before; lamports as at the start
//   the recipient's token account, new before: missing, or a System account with no data. After: exactly the 165 bytes
//                                       of a just-opened account (this mint, this recipient, amount a, initialized, no
//                                       delegate, not native, no close authority), owned by the Token program, holding
//                                       its start + s lamports
//   the recipient, the mint             lamports as at the start; everything else as before (the mint's supply aside: a
//                                       faucet can mint between two reads)
//   the run's `fee`, when given         f
//
// s = 0 when the account existed; otherwise the Rent sysvar's minimum for 165 bytes less what the address already
// holds at the start (never below 0). A threshold other than exactly 1 or 2 is "can't check".
//
// A provider reads the accounts (before) at one slot and runs the send at a later one. Where those two disagree with
// each other, on something the start state doesn't carry (an account there before and not at the start, or the
// other way round; the recipient's or the mint's bytes changed in between), the reading is "unsettled": the pair is
// asked once more, never guessed.
//
// Agreement (agreeTokenReads): either provider unavailable: unavailable. More than SOLANA_MAX_SLOT_GAP slots apart:
// unavailable (stale). Both name the recipient a mint or token account: lost (red, whatever the run says; before any
// "can't check"). Either reading can't be held to the rule: unavailable. Otherwise both must give the same recipient kind and the same verdict (both exact with the
// same setup fee and the same "new account", both not exact, or both would fail), and read the user's own two accounts
// byte for byte the same, before and after; anything else (or "unsettled") is asked once more at the later slot, then
// "disagree". One answer alone is never used.
import { ed25519 } from '@noble/curves/ed25519';
import { base58 } from '@scure/base';
import { bytesEqual } from '../bytes.ts';
import { SOLANA_SYSTEM_PROGRAM } from '../solana/codec.ts';
import { SOLANA_MAX_SLOT_GAP, sameAccount } from './agree.ts';
import { SOLANA_TOKEN_2022_PROGRAM, SOLANA_TOKEN_PROGRAM, type SolanaTokenSend } from './token-seam.ts';
import { SOLANA_MINT_SIZE, SOLANA_TOKEN_ACCOUNT_SIZE, dataOf, freshTokenAccount, parseMint, parseRent, parseTokenAccount, rentMinimum, withoutAmount, withoutSupply } from './token-parse.ts';
import type { SolanaAccountRead, SolanaRecipientKind, SolanaTokenAgreement, SolanaTokenProviderRead, SolanaTokenVerdict } from './types.ts';

/** The watched accounts' positions (before: all six; after: the first five). */
export const W = Object.freeze({ user: 0, source: 1, destination: 2, recipient: 3, mint: 4, rent: 5 });

/** The addresses the check reads, in W's order: the user, both token accounts, the recipient, the mint, the Rent sysvar. */
export const tokenWatched = (send: SolanaTokenSend, rentSysvar: string): string[] => [send.from, send.source, send.destination, send.to, send.mint, rentSysvar];

/** Where each watched account is among the message's keys (its pre-balance's index). */
export interface TokenKeyIndex {
  readonly user: number;
  readonly source: number;
  readonly destination: number;
  readonly recipient: number;
  readonly mint: number;
}

/** The index of each watched account among `keys` (the message's, base58), or null when one is missing. */
export function tokenKeyIndex(send: SolanaTokenSend, keys: readonly string[]): TokenKeyIndex | null {
  const at = (a: string) => keys.indexOf(a);
  const i = { user: at(send.from), source: at(send.source), destination: at(send.destination), recipient: at(send.to), mint: at(send.mint) };
  return Object.values(i).some((x) => x < 0) || i.user !== 0 ? null : i;
}

const isPlainSystem = (a: SolanaAccountRead): boolean => a === null || (a.owner === SOLANA_SYSTEM_PROGRAM && a.data === '' && !a.executable);

/** Whether a base58 address is a point on the Ed25519 curve (as @solana/web3.js and 3a's rule decide it). */
function onCurve(address: string): boolean {
  try {
    ed25519.Point.fromHex(base58.decode(address));
    return true;
  } catch {
    return false;
  }
}

/** A Token program multisig's size (both programs; Token-2022 pads an account that would have it, so it is never one). */
const MULTISIG_SIZE = 355;

/**
 * What the recipient's address is, from its account: unused or a plain wallet; a mint or a token account of either
 * Token program (tokens sent to its own token account are lost: nobody can sign for it); or any other account (a
 * multisig, which rightly owns token accounts, as devnet USDC's mint authority does; a program's account): amber.
 * Token-2022 accounts with extensions are longer than 165 bytes and name their type at byte 165 (1 a mint, 2 a token
 * account).
 */
export function recipientKind(a: SolanaAccountRead, address?: string): SolanaRecipientKind {
  // An address off the Ed25519 curve has no private key: nobody can sign for it, only a program that derived it can
  // (PR 470's review: such a recipient passes the bytes rule). Unused or a plain System account there: amber, never
  // "a normal wallet".
  if (isPlainSystem(a)) return address !== undefined && !onCurve(address) ? 'other' : 'wallet';
  const acc = a as NonNullable<SolanaAccountRead>;
  if (acc.owner !== SOLANA_TOKEN_PROGRAM && acc.owner !== SOLANA_TOKEN_2022_PROGRAM) return 'other';
  let d: Uint8Array;
  try {
    d = dataOf(acc);
  } catch {
    return 'other';
  }
  if (d.length === SOLANA_MINT_SIZE || d.length === SOLANA_TOKEN_ACCOUNT_SIZE) return 'lost';
  if (acc.owner === SOLANA_TOKEN_2022_PROGRAM && d.length > SOLANA_TOKEN_ACCOUNT_SIZE && d.length !== MULTISIG_SIZE && (d[SOLANA_TOKEN_ACCOUNT_SIZE] === 1 || d[SOLANA_TOKEN_ACCOUNT_SIZE] === 2)) return 'lost';
  return 'other';
}

/** A token account of the classic program, read; null when it isn't one (missing, another owner, other bytes). */
function tokenAccount(a: SolanaAccountRead): ReturnType<typeof parseTokenAccount> | null {
  if (a === null || a.owner !== SOLANA_TOKEN_PROGRAM || a.executable) return null;
  try {
    return parseTokenAccount(dataOf(a));
  } catch {
    return null;
  }
}

/** Everything of a token account but its amount the same, before and after (bytes, owner, flag). */
function sameButAmount(before: NonNullable<SolanaAccountRead>, after: NonNullable<SolanaAccountRead>): boolean {
  return before.owner === after.owner && before.executable === after.executable && bytesEqual(withoutAmount(dataOf(before)), withoutAmount(dataOf(after)));
}

/**
 * One provider's reading of `send` held to the exact change. `keys`: the message's account keys (base58), so each
 * watched account's pre-balance is found by its own index.
 */
export function tokenVerdict(send: SolanaTokenSend, keys: readonly string[], read: Extract<SolanaTokenProviderRead, { kind: 'read' }>): SolanaTokenVerdict {
  try {
    return verdictOf(send, keys, read);
  } catch {
    // An account's bytes out of shape (parseMint, parseRent): the reading can't be held to the rule.
    return { kind: 'cannot', why: 'malformed' };
  }
}

function verdictOf(send: SolanaTokenSend, keys: readonly string[], read: Extract<SolanaTokenProviderRead, { kind: 'read' }>): SolanaTokenVerdict {
  const idx = tokenKeyIndex(send, keys);
  if (idx === null || read.before.length !== 6) return { kind: 'cannot', why: 'unsupported' };
  const sim = read.simulation;
  if (!sim.ok) return { kind: 'would_fail', err: sim.err };
  if (sim.after.length !== 5 || sim.pre.length !== keys.length) return { kind: 'cannot', why: 'malformed' };
  const before = read.before;
  const after = sim.after;
  const pre = (i: number): bigint => sim.pre[i] as bigint;
  const NOT: SolanaTokenVerdict = { kind: 'not_exact' };
  const UNSETTLED: SolanaTokenVerdict = { kind: 'unsettled' };

  // The setup fee's basis: the Rent sysvar (read before; it is not watched after).
  const minimum = rentMinimum(parseRent(before[W.rent] ?? null), SOLANA_TOKEN_ACCOUNT_SIZE);
  if (minimum === null) return { kind: 'cannot', why: 'unsupported' };

  // The run's start, for the token accounts: each entry must name the mint and owner our own reading of the bytes says.
  const startOf = (i: number) => sim.preToken.find((b) => b.accountIndex === i) ?? null;
  const srcStart = startOf(idx.source);
  const dstStart = startOf(idx.destination);
  // The run succeeded, so the user's token account was there at its start: a provider that doesn't list it, or names
  // another mint or owner, is out of shape.
  if (srcStart === null || srcStart.mint !== send.mint || srcStart.owner !== send.from) return { kind: 'cannot', why: 'malformed' };
  if (dstStart !== null && (dstStart.mint !== send.mint || dstStart.owner !== send.to)) return { kind: 'cannot', why: 'malformed' };
  // Any other entry names an account that isn't a token account in this send, except the recipient's own: a node lists
  // every token account among the keys, so a recipient that is itself a token account has an entry (PR 472's review;
  // agreeTokenReads names it lost, red, before any verdict).
  if (sim.preToken.some((b) => b.accountIndex !== idx.source && b.accountIndex !== idx.destination && b.accountIndex !== idx.recipient)) return { kind: 'cannot', why: 'malformed' };

  // The fee.
  if (sim.fee !== null && sim.fee !== send.feeLamports) return NOT;

  // The recipient's token account: existing (amount +a, the rest as before) or new (exactly the fresh 165 bytes).
  const dB = before[W.destination] ?? null;
  const dA = after[W.destination] ?? null;
  let setupFee: bigint;
  if (dstStart !== null) {
    const was = tokenAccount(dB);
    if (was === null || dB === null) return UNSETTLED;
    const now = tokenAccount(dA);
    if (now === null || dA === null || !sameButAmount(dB, dA) || dA.lamports !== pre(idx.destination)) return NOT;
    if (now.mint !== send.mint || now.owner !== send.to || now.amount !== dstStart.amount + send.amount) return NOT;
    setupFee = 0n;
  } else {
    if (!isPlainSystem(dB)) return UNSETTLED;
    const start = pre(idx.destination);
    setupFee = minimum > start ? minimum - start : 0n;
    if (dA === null || dA.owner !== SOLANA_TOKEN_PROGRAM || dA.executable || dA.data !== freshTokenAccount(send.mint, send.to, send.amount) || dA.lamports !== start + setupFee) return NOT;
  }

  // The user's SOL: exactly the fee and the setup fee; a plain System account before and after.
  const uB = before[W.user] ?? null;
  const uA = after[W.user] ?? null;
  if (uB === null || uA === null || !isPlainSystem(uB) || !isPlainSystem(uA)) return NOT;
  if (uA.lamports - pre(idx.user) !== -(send.feeLamports + setupFee)) return NOT;

  // The user's token account: amount −a from the run's start, the rest as before, lamports as at the start.
  const sB = before[W.source] ?? null;
  const sA = after[W.source] ?? null;
  if (tokenAccount(sB) === null || sB === null) return UNSETTLED;
  const src = tokenAccount(sA);
  if (src === null || sA === null || !sameButAmount(sB, sA) || sA.lamports !== pre(idx.source)) return NOT;
  if (src.mint !== send.mint || src.owner !== send.from || src.amount !== srcStart.amount - send.amount) return NOT;

  // The recipient: lamports as at the start; anything else as read before (a change between the two reads is unsettled).
  const rB = before[W.recipient] ?? null;
  const rA = after[W.recipient] ?? null;
  if ((rA?.lamports ?? 0n) !== pre(idx.recipient)) return NOT;
  if (!sameShape(rB, rA)) return UNSETTLED;

  // The mint: the classic program's, these decimals; lamports as at the start; its bytes as before but the supply.
  const mB = before[W.mint] ?? null;
  const mA = after[W.mint] ?? null;
  if (mB === null || mA === null || mB.owner !== SOLANA_TOKEN_PROGRAM || mA.owner !== SOLANA_TOKEN_PROGRAM || mA.executable) return NOT;
  if (parseMint(dataOf(mA)).decimals !== send.decimals || mA.lamports !== pre(idx.mint)) return NOT;
  if (!bytesEqual(withoutSupply(dataOf(mB)), withoutSupply(dataOf(mA)))) return UNSETTLED;

  return { kind: 'exact', setupFee, opened: dstStart === null };
}

/** Owner, data and flag the same (a missing account as an empty System account); lamports aside. */
function sameShape(a: SolanaAccountRead, b: SolanaAccountRead): boolean {
  const n = (x: SolanaAccountRead) => x ?? { lamports: 0n, owner: SOLANA_SYSTEM_PROGRAM, data: '', executable: false };
  const x = n(a);
  const y = n(b);
  return x.owner === y.owner && x.data === y.data && x.executable === y.executable;
}

/** Whether two verdicts say the same (the setup fee and "new account" included). */
function sameVerdict(x: SolanaTokenVerdict, y: SolanaTokenVerdict): boolean {
  if (x.kind !== y.kind) return false;
  if (x.kind === 'exact' && y.kind === 'exact') return x.setupFee === y.setupFee && x.opened === y.opened;
  return x.kind === 'not_exact' || x.kind === 'would_fail';
}

/**
 * The two providers' readings of `send`, combined. `retried`: this is already the one retry (then any difference is
 * "disagree"). Pure; never throws.
 */
export function agreeTokenReads(send: SolanaTokenSend, keys: readonly string[], a: SolanaTokenProviderRead, b: SolanaTokenProviderRead, retried: boolean): SolanaTokenAgreement {
  if (a.kind === 'unavailable') return a;
  if (b.kind === 'unavailable') return b;
  if (Math.abs(a.slot - b.slot) > SOLANA_MAX_SLOT_GAP || Math.abs(a.beforeSlot - b.beforeSlot) > SOLANA_MAX_SLOT_GAP) return { kind: 'unavailable', why: 'stale' };
  // The recipient first (PR 472's review): both naming it a mint or token account is red whatever else either reading
  // says, so no rule below (a reading that can't be held to the exact change included) can turn it into "couldn't check".
  const ra = recipientKind(a.before[W.recipient] ?? null, send.to);
  const rb = recipientKind(b.before[W.recipient] ?? null, send.to);
  // Tokens sent to a mint's or a token account's own token account are lost: red, whatever the run says.
  if (ra === 'lost' && rb === 'lost') return { kind: 'lost' };
  const va = tokenVerdict(send, keys, a);
  const vb = tokenVerdict(send, keys, b);
  if (va.kind === 'cannot') return { kind: 'unavailable', why: va.why };
  if (vb.kind === 'cannot') return { kind: 'unavailable', why: vb.why };
  const again = (): SolanaTokenAgreement => (retried ? { kind: 'disagree' } : { kind: 'retry', minContextSlot: Math.max(a.slot, b.slot, a.beforeSlot, b.beforeSlot) });
  if (ra !== rb) return again();
  // Both lost returned above; this only narrows the kind for what follows.
  if (ra === 'lost') return { kind: 'lost' };
  // The user's own two accounts, byte for byte, before (and after, when both ran it).
  const own = [W.user, W.source];
  if (own.some((i) => !sameAccount(a.before[i] ?? null, b.before[i] ?? null))) return again();
  if (a.simulation.ok && b.simulation.ok && own.some((i) => !sameAccount(a.simulation.ok ? (a.simulation.after[i] ?? null) : null, b.simulation.ok ? (b.simulation.after[i] ?? null) : null))) return again();
  if (va.kind === 'unsettled' || vb.kind === 'unsettled' || !sameVerdict(va, vb)) return again();
  const recipient = ra;
  switch (va.kind) {
    case 'exact':
      return { kind: 'exact', setupFee: va.setupFee, opened: va.opened, recipient };
    case 'would_fail':
      return vb.kind === 'would_fail' && vb.err === va.err ? { kind: 'would_fail', recipient, err: va.err } : { kind: 'would_fail', recipient };
    default:
      return { kind: 'not_exact', recipient };
  }
}
