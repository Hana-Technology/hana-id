// The deposit check's rule for Sodax deposits on Solana mainnet (the second of the two gates; pure, no caller yet: the
// window will hold Approve on it, as it does on the token send's check). Each provider's test run of the unsigned
// deposit is held to the exact change on its own, then the two are compared.
//
// The signed bytes can't bound what the asset manager then does with the user's signature: it could move all the
// wallet's SOL, all of the token account named, change who owns them or approve a spender. So the run must show the
// program doing exactly what the reviewed reading (sodax-deposit.ts readSodaxSolanaDeposit, `solana`) says, measured
// from the run's own start (`preBalances`, `preTokenBalances`). With amount a, the run's fee f (at most `maxFee`):
//
//   the signer (SOL)              lamports −(a + f) for SOL, −f for a token; a plain System account with no data
//                                 before and after
//   the signer's token account    amount −a from its start (which must name the mint and the signer); every other byte
//     (a token)                   as before (owner, delegate, close authority, state); lamports as at the start
//   the vault                     SOL: lamports +a from its start, still the asset manager's with its bytes as before.
//                                 A token: amount +a from its start (which must name the mint and the config), still a
//                                 classic token account of the mint owned by the config; lamports as at the start
//   the inner instructions        exactly one group, under the `transfer` (instruction 2), of exactly two: the one
//                                 transfer (System `transfer` of a lamports from the signer to the vault, or Token
//                                 `transferChecked` of a from the signer's token account to the vault, the signer the
//                                 authority), then the connection's `send_message`, accounts exactly the signer, the
//                                 authority, the System program and the connection's config, and its data the whole
//                                 frame: the discriminator, the hub chain (u128), the hub asset manager (20 bytes) and
//                                 exactly the message the reading computed offline (RLP [token, from, to, amount,
//                                 hash]). Each at stack height 2 when the provider gives it
//   the run's fee, when given     at most `maxFee`
//
// Anything else is `not_exact` (red, Approve off). A run that fails is `would_fail` (Approve off as well: unlike a token
// send, a deposit that would fail can't be approved; solanaDepositCheckHolds). No inner instructions in the answer
// (a node that doesn't give them), no start state, or an answer out of shape: the reading can't be held to the rule,
// so the check is `unavailable` and never `exact`.
//
// Providers give inner instructions as they parse them (the probe in the M6e notes: PublicNode and the Solana
// Foundation both do, `jsonParsed`-style whatever the encoding asked): the System and Token transfers parsed, any
// other program's call as its accounts and its data. They are read strictly: a parsed System `transfer` or Token
// `transferChecked` with exactly the fields those have, or a call's accounts and data (a compiled instruction, by key
// index, is read the same way); any other parsed instruction is "something else" (not exact).
//
// Agreement (agreeDepositReads), as the token check's: either provider unavailable: unavailable; more than
// SOLANA_MAX_SLOT_GAP slots apart: unavailable (stale); either reading that can't be held to the rule: unavailable.
// Otherwise both must give the same verdict (both exact with the same fee, both not exact, or both would fail) and read
// the signer's own accounts (the signer, its token account) byte for byte the same, before and after; anything else
// (or "unsettled": a run that succeeded although the provider's own read before found the signer not a plain System
// account, or the token account not a classic token account) is asked once more at the later slot, then `disagree`. With one provider (the staff demo only, as solanaTestRunSource allows) its reading stands on both
// sides. Pure; never throws.
import { base58 } from '@scure/base';
import { isSolanaAddress } from '../addresses.ts';
import { bytesEqual, concatBytes, from0xHex, fromHex, toHex } from '../bytes.ts';
import { SOLANA_SYSTEM_PROGRAM, type SolanaMessage } from '../solana/codec.ts';
import { sodaxSolanaHubMessage, sodaxSolanaNativeToken, sodaxSolanaTransferCall, solanaComputeBudget } from '../solana/sodax.ts';
import { SOLANA_TOKEN_PROGRAM, solanaTokenAccountBytes } from '../solana/token.ts';
import type { SodaxSolanaExpected } from '../sodax-deposit.ts';
import { SODAX_NETWORKS, type SodaxSolanaNetwork } from '../sodax-networks.ts';
import { SOLANA_MAX_SLOT_GAP, sameAccount } from './agree.ts';
import { SolanaReadError, parseSimulation } from './parse.ts';
import { dataOf, parseTokenAccount, parseTokenBalances, withoutAmount } from './token-parse.ts';
import type { SolanaAccountRead, SolanaTokenBalance, SolanaUnavailableWhy } from './types.ts';

/** `send_message`'s Anchor discriminator: sha256("global:send_message")[0..8]. */
export const SODAX_SOLANA_SEND_MESSAGE_DISCRIMINATOR_HEX = '392822b2bd0a411a';
/** The `transfer`'s place among the deposit's three instructions: its inner instructions are grouped under it. */
const TRANSFER_INDEX = 2;
/** A direct call from the `transfer` (the top level is 1). */
const INNER_STACK_HEIGHT = 2;

/** What the deposit check is asked to check: the reviewed reading's facts and the bytes as they would be signed. */
export interface SolanaDepositCheckRequest {
  /** The reading's `solana`: what the run must show, from the checked accounts and the signed bytes. */
  readonly expected: SodaxSolanaExpected;
  /** The reading's amount, in the asset's smallest units. */
  readonly amount: bigint;
  /** The reading's `maxFee`, in lamports: the most the run's fee may be. */
  readonly maxFee: bigint;
  /** The message bytes exactly as they would be signed. */
  readonly messageBytes: Uint8Array;
}

/** One inner instruction as a provider gave it, read strictly. */
export type SolanaInnerInstruction =
  /** The System program's `transfer`. */
  | { readonly kind: 'system_transfer'; readonly source: string; readonly destination: string; readonly lamports: bigint; readonly stackHeight: number | null }
  /** The classic Token program's `transferChecked`. */
  | { readonly kind: 'token_transfer_checked'; readonly source: string; readonly mint: string; readonly destination: string; readonly authority: string; readonly amount: bigint; readonly decimals: number; readonly stackHeight: number | null }
  /** Any other program's call: its accounts and its data. */
  | { readonly kind: 'call'; readonly programId: string; readonly accounts: readonly string[]; readonly data: Uint8Array; readonly stackHeight: number | null }
  /** A parsed instruction of any other kind (another System or Token instruction, a Token-2022 one, a multisig authority). */
  | { readonly kind: 'other'; readonly programId: string; readonly stackHeight: number | null };

/** The inner instructions under one of the message's instructions. */
export interface SolanaInnerGroup {
  readonly index: number;
  readonly instructions: readonly SolanaInnerInstruction[];
}

/** What a deposit's run said: success with its start state and inner instructions (all required), or its error. */
export type SolanaDepositSimulation =
  | {
      readonly ok: true;
      /** The watched accounts after it (solanaDepositWatched's order). */
      readonly after: readonly SolanaAccountRead[];
      /** The run's starting balances, by the message's account keys. */
      readonly pre: readonly bigint[];
      /** The fee the run charged, when the provider gives it. Else null. */
      readonly fee: bigint | null;
      /** The token accounts at the run's start. */
      readonly preToken: readonly SolanaTokenBalance[];
      readonly inner: readonly SolanaInnerGroup[];
    }
  | { readonly ok: false; readonly err: string };

/** One provider's reading of a deposit. */
export type SolanaDepositProviderRead =
  | {
      readonly kind: 'read';
      /** The slot getMultipleAccounts answered at. */
      readonly beforeSlot: number;
      /** The slot the run ran at (never below `beforeSlot`). */
      readonly slot: number;
      /** The watched accounts before, in solanaDepositWatched's order. */
      readonly before: readonly SolanaAccountRead[];
      readonly simulation: SolanaDepositSimulation;
    }
  | { readonly kind: 'unavailable'; readonly why: SolanaUnavailableWhy };

/** One provider's verdict on its own reading. */
export type SolanaDepositVerdict =
  /** Exactly the deposit, at this fee. */
  | { readonly kind: 'exact'; readonly fee: bigint }
  | { readonly kind: 'not_exact' }
  | { readonly kind: 'would_fail'; readonly err: string }
  /**
   * The run succeeded, but the provider's read before found the signer not a plain System account (missing, another
   * owner, data) or the token account not a classic token account: the two reads don't fit together.
   */
  | { readonly kind: 'unsettled' }
  | { readonly kind: 'cannot'; readonly why: SolanaUnavailableWhy };

/** What the providers together say about a deposit: the held check's verdict. */
export type SolanaDepositCheck =
  /** Both: exactly the deposit; `fee` the run's fee (at most `maxFee`). */
  | { readonly kind: 'exact'; readonly fee: bigint }
  /** Both: something other than exactly the deposit (red, Approve off). */
  | { readonly kind: 'not_exact' }
  /** Both: it fails now. `err` only when both gave the same. */
  | { readonly kind: 'would_fail'; readonly err?: string }
  /** They read it differently, after the one retry. */
  | { readonly kind: 'disagree' }
  /** No answer that can be held to the rule. */
  | { readonly kind: 'unavailable'; readonly why: SolanaUnavailableWhy };

/** The deposit agreement's answer: a result, or "ask both once more, at this slot or later". */
export type SolanaDepositAgreement = SolanaDepositCheck | { readonly kind: 'retry'; readonly minContextSlot: number };

/** The watched accounts' positions: the signer, the vault, the signer's token account (a token deposit only). */
export const DEPOSIT_WATCHED = Object.freeze({ signer: 0, vault: 1, tokenAccount: 2 });

/** The addresses the check reads, before and after: the signer, the vault, and for a token the signer's token account. */
export const solanaDepositWatched = (e: SodaxSolanaExpected): string[] => (e.tokenAccount === null ? [e.signer, e.vault] : [e.signer, e.vault, e.tokenAccount]);

const solanaRow = (): SodaxSolanaNetwork => {
  const n = SODAX_NETWORKS.find((r): r is SodaxSolanaNetwork => r.kind === 'solana');
  if (n === undefined) throw new Error('Sodax networks: no Solana row');
  return n;
};

const u32le = (n: number): Uint8Array => {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n, true);
  return b;
};
const u128le = (n: bigint): Uint8Array => {
  const b = new Uint8Array(16);
  const v = new DataView(b.buffer);
  v.setBigUint64(0, n & 0xffff_ffff_ffff_ffffn, true);
  v.setBigUint64(8, n >> 64n, true);
  return b;
};

/**
 * `send_message`'s data as the asset manager must call it: the discriminator ‖ the hub chain (u128le) ‖ u32le 20 ‖ the
 * hub asset manager ‖ u32le the message's length ‖ the message. Every real deposit's inner call is exactly this.
 * Throws for a wrong-sized hub asset manager (a caller's bug).
 */
export function sodaxSolanaSendMessageData(hubChainId: number, hubAssetManager: string, message: Uint8Array): Uint8Array {
  const hub = from0xHex(hubAssetManager.toLowerCase());
  if (hub.length !== 20) throw new Error('The hub asset manager is 20 bytes');
  return concatBytes(fromHex(SODAX_SOLANA_SEND_MESSAGE_DISCRIMINATOR_HEX), u128le(BigInt(hubChainId)), u32le(20), hub, u32le(message.length), message);
}

/**
 * The message's account keys (base58) when every fact of `req` the rule holds the run to agrees with the bytes and the
 * row, else null: no lookup table; exactly one signer, not read-only, who is key 0 and `expected.signer`; three
 * instructions, the third the pinned asset manager's `transfer` of `amount`, whose hub message (from `expected`'s mint
 * and signer and the signed `to` and hash) is exactly `expected.hubMessage`; the fee bound `maxFee`; the vault the row's
 * SOL vault (no mint) or the mint's pinned vault; the token account the signer's own classic-Token account for the mint;
 * each among the keys; the connection and hub the row's. It does not re-check the eleven seats, the writable set or the
 * details (the reader's rule, readSodaxSolanaDeposit): a request is expected to be that reading's facts.
 */
export function solanaDepositKeys(req: SolanaDepositCheckRequest, message: SolanaMessage): string[] | null {
  try {
    const row = solanaRow();
    const e = req.expected;
    if (message.lookupTables !== 0 || message.header.numRequiredSignatures !== 1 || message.header.numReadonlySigned !== 0 || message.instructions.length !== 3) return null;
    const keys = message.accountKeys.map((k) => base58.encode(k));
    if (keys[0] !== e.signer) return null;
    if (e.connection !== row.connection.program || e.hubChainId !== row.hub.chainId || e.hubAssetManager !== row.hub.assetManager) return null;
    if ((e.mint === null) !== (e.tokenAccount === null)) return null;
    const t = sodaxSolanaTransferCall(message, message.instructions[TRANSFER_INDEX]!, base58.decode(row.assetManager.program));
    if (!t.ok || t.call.amount !== req.amount) return null;
    const budget = solanaComputeBudget(message);
    if (!budget.ok || budget.budget.maxFeeLamports !== req.maxFee) return null;
    const token = e.mint === null ? sodaxSolanaNativeToken() : base58.decode(e.mint);
    const hub = sodaxSolanaHubMessage({ token, from: base58.decode(e.signer), to: t.call.to, amount: t.call.amount, hash: t.call.hash });
    if (`0x${toHex(hub)}` !== e.hubMessage) return null;
    // The vault and the token account: the row's, and the signer's own (derived), never only "some key of the message".
    const vault = e.mint === null ? row.nativeVault : Object.hasOwn(row.tokenVaults, e.mint) ? row.tokenVaults[e.mint] : undefined;
    if (vault === undefined || e.vault !== vault) return null;
    if (e.mint !== null) {
      const own = solanaTokenAccountBytes(base58.decode(e.signer), base58.decode(e.mint));
      if (own === null || e.tokenAccount !== base58.encode(own)) return null;
    }
    if (!keys.includes(e.vault) || (e.tokenAccount !== null && !keys.includes(e.tokenAccount)) || (e.mint !== null && !keys.includes(e.mint))) return null;
    return keys;
  } catch {
    return null;
  }
}

// ---- reading a provider's answer ----

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const bad = (message: string): never => {
  throw new SolanaReadError('malformed', message);
};
const sameKeys = (o: Record<string, unknown>, keys: readonly string[]): boolean => {
  const k = Object.keys(o);
  return k.length === keys.length && keys.every((x) => Object.hasOwn(o, x));
};
const U64_MAX = (1n << 64n) - 1n;

function stackHeightOf(v: unknown): number | null {
  if (v === undefined || v === null) return null;
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 1) return bad('an inner instruction’s stack height is not a whole number');
  return v;
}

function address(v: unknown): string {
  return isSolanaAddress(v) ? v : bad('not an address');
}

/** A raw call's System `transfer` or Token `transferChecked`, read from its bytes; else the call as it is. */
function fromCall(programId: string, accounts: readonly string[], data: Uint8Array, stackHeight: number | null): SolanaInnerInstruction {
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (programId === SOLANA_SYSTEM_PROGRAM && data.length === 12 && dv.getUint32(0, true) === 2 && accounts.length === 2) {
    return { kind: 'system_transfer', source: accounts[0]!, destination: accounts[1]!, lamports: dv.getBigUint64(4, true), stackHeight };
  }
  if (programId === SOLANA_TOKEN_PROGRAM && data.length === 10 && data[0] === 12 && accounts.length === 4) {
    return { kind: 'token_transfer_checked', source: accounts[0]!, mint: accounts[1]!, destination: accounts[2]!, authority: accounts[3]!, amount: dv.getBigUint64(1, true), decimals: data[9]!, stackHeight };
  }
  if (programId === SOLANA_SYSTEM_PROGRAM || programId === SOLANA_TOKEN_PROGRAM) return { kind: 'other', programId, stackHeight };
  return { kind: 'call', programId, accounts, data, stackHeight };
}

/** One parsed instruction: exactly a System `transfer` or a Token `transferChecked`, else `other`. */
function fromParsed(v: Record<string, unknown>): SolanaInnerInstruction {
  if (!sameKeys(v, ['parsed', 'program', 'programId', ...(Object.hasOwn(v, 'stackHeight') ? ['stackHeight'] : [])])) return bad('a parsed inner instruction out of shape');
  const programId = address(v.programId);
  const stackHeight = stackHeightOf(v.stackHeight);
  const other: SolanaInnerInstruction = { kind: 'other', programId, stackHeight };
  const p = v.parsed;
  if (!isObj(p) || !sameKeys(p, ['info', 'type']) || !isObj(p.info) || typeof p.type !== 'string') return other;
  const info = p.info;
  if (programId === SOLANA_SYSTEM_PROGRAM && v.program === 'system' && p.type === 'transfer' && sameKeys(info, ['destination', 'lamports', 'source'])) {
    const lamports = info.lamports;
    if (typeof lamports !== 'number' || !Number.isSafeInteger(lamports) || lamports < 0) return bad('a transfer’s lamports are not exact');
    return { kind: 'system_transfer', source: address(info.source), destination: address(info.destination), lamports: BigInt(lamports), stackHeight };
  }
  if (programId === SOLANA_TOKEN_PROGRAM && v.program === 'spl-token' && p.type === 'transferChecked' && sameKeys(info, ['authority', 'destination', 'mint', 'source', 'tokenAmount'])) {
    const ta = info.tokenAmount;
    if (!isObj(ta) || typeof ta.amount !== 'string' || !/^(0|[1-9][0-9]{0,19})$/u.test(ta.amount)) return bad('a transferChecked amount is not a whole number');
    const amount = BigInt(ta.amount);
    if (amount > U64_MAX) return bad('a transferChecked amount is past u64');
    const decimals = ta.decimals;
    if (typeof decimals !== 'number' || !Number.isSafeInteger(decimals) || decimals < 0 || decimals > 255) return bad('a transferChecked’s decimals are out of range');
    return { kind: 'token_transfer_checked', source: address(info.source), mint: address(info.mint), destination: address(info.destination), authority: address(info.authority), amount, decimals, stackHeight };
  }
  return other;
}

/** One inner instruction in any of the three forms a node gives: parsed, partly decoded (addresses), compiled (indexes). */
export function parseInnerInstruction(v: unknown, keys: readonly string[]): SolanaInnerInstruction {
  if (!isObj(v)) return bad('an inner instruction is not an object');
  if (Object.hasOwn(v, 'parsed')) return fromParsed(v);
  const stackHeight = stackHeightOf(v.stackHeight);
  if (typeof v.data !== 'string' || !Array.isArray(v.accounts)) return bad('an inner instruction has no accounts or data');
  let data: Uint8Array;
  try {
    data = base58.decode(v.data);
  } catch {
    return bad('an inner instruction’s data is not base58');
  }
  const extra = Object.hasOwn(v, 'stackHeight') ? ['stackHeight'] : [];
  if (Object.hasOwn(v, 'programId')) {
    if (!sameKeys(v, ['accounts', 'data', 'programId', ...extra])) return bad('an inner instruction out of shape');
    return fromCall(address(v.programId), v.accounts.map(address), data, stackHeight);
  }
  if (!sameKeys(v, ['accounts', 'data', 'programIdIndex', ...extra])) return bad('an inner instruction out of shape');
  const at = (i: unknown): string => (typeof i === 'number' && Number.isSafeInteger(i) && i >= 0 && i < keys.length ? (keys[i] as string) : bad('an inner instruction’s index is past the keys'));
  return fromCall(at(v.programIdIndex), v.accounts.map(at), data, stackHeight);
}

/** `innerInstructions`: a list of groups, each its outer instruction's index and its instructions. */
export function parseInnerInstructions(v: unknown, keys: readonly string[], outer: number): SolanaInnerGroup[] {
  if (!Array.isArray(v)) return bad('innerInstructions is not a list');
  return v.map((g: unknown) => {
    if (!isObj(g) || !sameKeys(g, ['index', 'instructions']) || !Array.isArray(g.instructions)) return bad('an inner instruction group out of shape');
    const index = g.index;
    if (typeof index !== 'number' || !Number.isSafeInteger(index) || index < 0 || index >= outer) return bad('an inner instruction group’s index is out of range');
    return { index, instructions: g.instructions.map((i: unknown) => parseInnerInstruction(i, keys)) };
  });
}

/**
 * simulateTransaction's result for a deposit: `n` watched accounts, the message's `keys` and `outer` instructions. A
 * success must carry the run's start (`preBalances`, `preTokenBalances`) and its inner instructions: without any of
 * them the exact change can't be measured (`unsupported`: "couldn't check", never exact). Throws SolanaReadError.
 */
export function parseDepositSimulation(result: unknown, n: number, keys: readonly string[], outer: number): { slot: number; simulation: SolanaDepositSimulation } {
  const { slot, simulation } = parseSimulation(result, n, keys.length);
  if (!simulation.ok) return { slot, simulation };
  const v = (result as { value: Record<string, unknown> }).value;
  if (simulation.pre === null || v.preTokenBalances === undefined || v.preTokenBalances === null) throw new SolanaReadError('unsupported', 'simulateTransaction: no preBalances or preTokenBalances');
  if (v.innerInstructions === undefined || v.innerInstructions === null) throw new SolanaReadError('unsupported', 'simulateTransaction: no inner instructions');
  return {
    slot,
    simulation: { ok: true, after: simulation.after, pre: simulation.pre, fee: simulation.fee, preToken: parseTokenBalances(v.preTokenBalances, keys.length), inner: parseInnerInstructions(v.innerInstructions, keys, outer) },
  };
}

// ---- the rule ----

const isPlainSystem = (a: SolanaAccountRead): a is NonNullable<SolanaAccountRead> => a !== null && a.owner === SOLANA_SYSTEM_PROGRAM && a.data === '' && !a.executable;

/** A classic Token account, read; null when it isn't one. */
function tokenAccount(a: SolanaAccountRead): ReturnType<typeof parseTokenAccount> | null {
  if (a === null || a.owner !== SOLANA_TOKEN_PROGRAM || a.executable) return null;
  try {
    return parseTokenAccount(dataOf(a));
  } catch {
    return null;
  }
}

const heightOk = (h: number | null): boolean => h === null || h === INNER_STACK_HEIGHT;

/**
 * One provider's reading held to the exact deposit. `keys`: the message's account keys (base58; solanaDepositKeys).
 * Pure; never throws.
 */
export function depositVerdict(req: SolanaDepositCheckRequest, keys: readonly string[], read: Extract<SolanaDepositProviderRead, { kind: 'read' }>): SolanaDepositVerdict {
  try {
    return verdictOf(req, keys, read);
  } catch {
    return { kind: 'cannot', why: 'malformed' };
  }
}

function verdictOf(req: SolanaDepositCheckRequest, keys: readonly string[], read: Extract<SolanaDepositProviderRead, { kind: 'read' }>): SolanaDepositVerdict {
  const e = req.expected;
  const row = solanaRow();
  const token = e.tokenAccount !== null && e.mint !== null;
  const watched = solanaDepositWatched(e).length;
  const idx = { signer: keys.indexOf(e.signer), vault: keys.indexOf(e.vault), tokenAccount: token ? keys.indexOf(e.tokenAccount as string) : -1 };
  if (idx.signer !== 0 || idx.vault < 0 || (token && idx.tokenAccount < 0) || read.before.length !== watched) return { kind: 'cannot', why: 'unsupported' };
  const sim = read.simulation;
  if (!sim.ok) return { kind: 'would_fail', err: sim.err };
  if (sim.after.length !== watched || sim.pre.length !== keys.length) return { kind: 'cannot', why: 'malformed' };
  const NOT: SolanaDepositVerdict = { kind: 'not_exact' };
  const pre = (i: number): bigint => sim.pre[i] as bigint;
  const W = DEPOSIT_WATCHED;

  // The token accounts at the run's start: exactly the vault and the signer's (a token), each naming the mint and its owner.
  const startOf = (i: number) => sim.preToken.find((b) => b.accountIndex === i) ?? null;
  let vaultStart: SolanaTokenBalance | null = null;
  let ownStart: SolanaTokenBalance | null = null;
  if (token) {
    vaultStart = startOf(idx.vault);
    ownStart = startOf(idx.tokenAccount);
    // The run succeeded, so both were there at its start: a provider that doesn't list them, or names another mint or owner, is out of shape.
    if (vaultStart === null || ownStart === null || vaultStart.mint !== e.mint || vaultStart.owner !== row.config || ownStart.mint !== e.mint || ownStart.owner !== e.signer) return { kind: 'cannot', why: 'malformed' };
    if (sim.preToken.length !== 2) return { kind: 'cannot', why: 'malformed' };
  } else if (sim.preToken.length !== 0) return { kind: 'cannot', why: 'malformed' };

  // The fee.
  if (sim.fee !== null && sim.fee > req.maxFee) return NOT;
  const fee = sim.fee ?? req.maxFee;

  // The signer: exactly the amount (SOL) and the fee leave; a plain System account with no data, before and after.
  const sB = read.before[W.signer] ?? null;
  const sA = sim.after[W.signer] ?? null;
  if (!isPlainSystem(sB)) return { kind: 'unsettled' };
  if (!isPlainSystem(sA)) return NOT;
  if (sA.lamports - pre(idx.signer) !== -(fee + (token ? 0n : req.amount))) return NOT;

  // The vault.
  const vB = read.before[W.vault] ?? null;
  const vA = sim.after[W.vault] ?? null;
  if (token) {
    const v = tokenAccount(vA);
    if (v === null || vA === null || v.mint !== e.mint || v.owner !== row.config || v.amount !== (vaultStart as SolanaTokenBalance).amount + req.amount || vA.lamports !== pre(idx.vault)) return NOT;
  } else {
    if (vA === null || vB === null || vA.owner !== row.assetManager.program || vA.executable || vA.lamports !== pre(idx.vault) + req.amount) return NOT;
    if (vB.owner !== vA.owner || vB.data !== vA.data || vB.executable !== vA.executable) return NOT;
  }

  // The signer's token account: amount −a from the run's start, every other byte as before, lamports as at the start.
  if (token) {
    const tB = read.before[W.tokenAccount] ?? null;
    const tA = sim.after[W.tokenAccount] ?? null;
    const was = tokenAccount(tB);
    if (was === null || tB === null) return { kind: 'unsettled' };
    const now = tokenAccount(tA);
    if (now === null || tA === null || tA.owner !== tB.owner || tA.executable !== tB.executable || !bytesEqual(withoutAmount(dataOf(tB)), withoutAmount(dataOf(tA)))) return NOT;
    if (now.mint !== e.mint || now.owner !== e.signer || tA.lamports !== pre(idx.tokenAccount) || now.amount !== (ownStart as SolanaTokenBalance).amount - req.amount) return NOT;
  }

  // The inner instructions: one group, under the `transfer`, of exactly the transfer and `send_message`.
  if (sim.inner.length !== 1) return NOT;
  const group = sim.inner[0] as SolanaInnerGroup;
  if (group.index !== TRANSFER_INDEX || group.instructions.length !== 2) return NOT;
  const [move, send] = group.instructions as [SolanaInnerInstruction, SolanaInnerInstruction];
  if (token) {
    if (move.kind !== 'token_transfer_checked' || move.source !== e.tokenAccount || move.mint !== e.mint || move.destination !== e.vault || move.authority !== e.signer || move.amount !== req.amount || !heightOk(move.stackHeight)) return NOT;
  } else if (move.kind !== 'system_transfer' || move.source !== e.signer || move.destination !== e.vault || move.lamports !== req.amount || !heightOk(move.stackHeight)) return NOT;
  if (send.kind !== 'call' || send.programId !== e.connection || !heightOk(send.stackHeight)) return NOT;
  const accounts = [e.signer, row.authority, SOLANA_SYSTEM_PROGRAM, row.connection.config];
  if (send.accounts.length !== accounts.length || send.accounts.some((a, i) => a !== accounts[i])) return NOT;
  if (!bytesEqual(send.data, sodaxSolanaSendMessageData(e.hubChainId, e.hubAssetManager, from0xHex(e.hubMessage)))) return NOT;

  return { kind: 'exact', fee };
}

/** Whether two verdicts say the same (the fee included). */
function sameVerdict(x: SolanaDepositVerdict, y: SolanaDepositVerdict): boolean {
  if (x.kind !== y.kind) return false;
  if (x.kind === 'exact' && y.kind === 'exact') return x.fee === y.fee;
  return x.kind === 'not_exact' || x.kind === 'would_fail';
}

/**
 * The two providers' readings of a deposit, combined (one provider: the same reading twice). `retried`: this is already
 * the one retry (then any difference is "disagree"). Pure; never throws.
 */
export function agreeDepositReads(req: SolanaDepositCheckRequest, keys: readonly string[], a: SolanaDepositProviderRead, b: SolanaDepositProviderRead, retried: boolean): SolanaDepositAgreement {
  if (a.kind === 'unavailable') return a;
  if (b.kind === 'unavailable') return b;
  if (Math.abs(a.slot - b.slot) > SOLANA_MAX_SLOT_GAP || Math.abs(a.beforeSlot - b.beforeSlot) > SOLANA_MAX_SLOT_GAP) return { kind: 'unavailable', why: 'stale' };
  const va = depositVerdict(req, keys, a);
  const vb = depositVerdict(req, keys, b);
  if (va.kind === 'cannot') return { kind: 'unavailable', why: va.why };
  if (vb.kind === 'cannot') return { kind: 'unavailable', why: vb.why };
  const again = (): SolanaDepositAgreement => (retried ? { kind: 'disagree' } : { kind: 'retry', minContextSlot: Math.max(a.slot, b.slot, a.beforeSlot, b.beforeSlot) });
  // The signer's own accounts, byte for byte, before (and after, when both ran it).
  const own = req.expected.tokenAccount === null ? [DEPOSIT_WATCHED.signer] : [DEPOSIT_WATCHED.signer, DEPOSIT_WATCHED.tokenAccount];
  if (own.some((i) => !sameAccount(a.before[i] ?? null, b.before[i] ?? null))) return again();
  if (a.simulation.ok && b.simulation.ok) {
    const x = a.simulation.after;
    const y = b.simulation.after;
    if (own.some((i) => !sameAccount(x[i] ?? null, y[i] ?? null))) return again();
  }
  if (va.kind === 'unsettled' || vb.kind === 'unsettled' || !sameVerdict(va, vb)) return again();
  switch (va.kind) {
    case 'exact':
      return { kind: 'exact', fee: va.fee };
    case 'would_fail':
      return vb.kind === 'would_fail' && vb.err === va.err ? { kind: 'would_fail', err: va.err } : { kind: 'would_fail' };
    default:
      return { kind: 'not_exact' };
  }
}

/**
 * Whether two results say the same to the user (the re-check at Approve: the press goes through only then): the same
 * kind, and for an exact deposit the same fee.
 */
export function sameDepositCheck(a: SolanaDepositCheck, b: SolanaDepositCheck): boolean {
  if (a.kind === 'exact' && b.kind === 'exact') return a.fee === b.fee;
  return a.kind === b.kind && a.kind !== 'exact';
}

/**
 * Whether Approve stays off for this result (null: no result yet): on only when exact. Unlike the token send's check, a
 * deposit that would fail holds Approve too: a failed run shows none of the changes the rule must see, so nothing
 * proves the deposit does only what the card says (a page could ask for a little more than the balance and the person
 * top up after signing). Nothing is lost by holding: the person tops up and asks again. Off for would fail, not exact,
 * disagree and unavailable.
 */
export const solanaDepositCheckHolds = (check: SolanaDepositCheck | null): boolean => check === null || check.kind !== 'exact';
