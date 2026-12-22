// The one Solana transaction rule with the staff demo's opt-in Sodax deposit (the M6 plan, section 2.4). Without the
// `sodax` option, or off mainnet, it is solanaTransaction exactly: a Sodax deposit's compute-budget instructions then
// make it `solana_other_program`, as before. With it, a message that calls Sodax's pinned asset manager is read by
// readSodaxSolanaDeposit and nothing else: a swap or bridge read whole is the third result; anything else Sodax's is
// refused. Whether that route may be signed (its live review, the session's own receivers) is the caller's: the demo
// and the signer each check it again (sodax-entry.ts).
//
// SECURITY: the options are trusted build and session data only, never a request's or a page's. The details
// (`data`) are the app's, but only their keccak256 is trusted, against the hash the signed bytes hold.
import type { SolanaTokenNetwork } from '../known-tokens.ts';
import { SODAX_SOLANA, type SodaxAssetListing, callsSodaxSolana, type SodaxListedAsset, type SodaxReceivers, type SodaxSolanaDepositReading, type SodaxUnread, readSodaxSolanaDeposit } from '../sodax-deposit.ts';
import { SOLANA_REFUSALS, type SolanaMessage } from './codec.ts';
import { type SolanaTransactionRefusalReason, type SolanaTransactionResult, solanaTransaction } from './token.ts';

export interface SolanaSodaxOptions {
  /** What the reader may read (the demo passes MAINNET_DEMO). */
  readonly listing: SodaxAssetListing;
  /** The session's own wallets, or `'shown'` (display only: such a reading is never signed). */
  readonly receivers: SodaxReceivers;
  /** The server-corrected time a swap's deadline is checked against. */
  readonly nowMs: number;
  /** The details the app handed over (`sodaxData`): checked against the hash the deposit signs. */
  readonly data?: Uint8Array;
}
export interface SolanaTransactionOptions {
  /** Trusted build and session data only. Omit outside the staff demo. */
  readonly sodax?: SolanaSodaxOptions;
}

/** A Solana deposit read whole as a swap or bridge, with what the test run must see. */
export type SolanaSodaxDeposit = Extract<SodaxSolanaDepositReading<SodaxListedAsset>, { kind: 'swap' | 'bridge' }>;

// The Tech Lead's wording: the M6 plan's question 7, answer A.
/** The refusal for a deposit without its details. */
export const SOLANA_SODAX_NEEDS_DATA = 'This is missing its details.';

export type SolanaSodaxRefusalReason = SolanaTransactionRefusalReason | 'solana_sodax_needs_data';
export type SolanaSodaxTransactionResult =
  | Exclude<SolanaTransactionResult, { ok: false }>
  | { readonly ok: true; readonly send: 'sodax'; readonly deposit: SolanaSodaxDeposit }
  | { readonly ok: false; readonly reason: SolanaSodaxRefusalReason; readonly message: string; readonly unread?: SodaxUnread };

const otherProgram = (unread?: SodaxUnread): SolanaSodaxTransactionResult => ({ ok: false, reason: 'solana_other_program', message: SOLANA_REFUSALS.solana_other_program, ...(unread ? { unread } : {}) });

/**
 * Whether a Sodax deposit's details may travel beside `message` on `network` at all: only beside a call to Sodax's
 * pinned asset manager on mainnet. Details beside anything else are refused (`solana_other_program`), by this rule and
 * by the vault before it reads further: a field nothing reads is never accepted. True says nothing about signing.
 */
export const solanaSodaxDataAllowed = (message: SolanaMessage, network: SolanaTokenNetwork): boolean => network === 'mainnet' && callsSodaxSolana(message);

/**
 * solanaTransaction, plus the opt-in Sodax deposit on mainnet, read only with the `sodax` option. Details given beside a message
 * that isn't a Sodax deposit are refused (`solana_other_program`): a field nothing reads is never accepted.
 */
export function solanaSodaxTransaction(message: SolanaMessage, me: string, network: SolanaTokenNetwork, options: SolanaTransactionOptions = {}): SolanaSodaxTransactionResult {
  const sodax = Object.hasOwn(options, 'sodax') ? options.sodax : undefined;
  if (!sodax) return solanaTransaction(message, me, network);
  // Details beside anything but a call to Sodax's asset manager on mainnet are refused (solanaSodaxDataAllowed).
  if (sodax.data !== undefined && !solanaSodaxDataAllowed(message, network)) return otherProgram();
  // Off mainnet nothing is Sodax's: anything else reads as before.
  if (network !== 'mainnet') return solanaTransaction(message, me, network);
  const { listing, receivers, nowMs, data } = sodax;
  const r = readSodaxSolanaDeposit(message, SODAX_SOLANA.genesisHash, me, { listing, receivers, nowMs, ...(data !== undefined ? { data } : {}) });
  if (r.kind === 'not_sodax') {
    if (data !== undefined) return otherProgram();
    return solanaTransaction(message, me, network);
  }
  if (r.kind === 'swap' || r.kind === 'bridge') return { ok: true, send: 'sodax', deposit: r };
  if (r.kind === 'needs_data') return { ok: false, reason: 'solana_sodax_needs_data', message: SOLANA_SODAX_NEEDS_DATA };
  if (r.kind === 'unread') return otherProgram(r);
  // A deposit with no route (empty details) is never signed: it would leave the funds in the hub wallet.
  return otherProgram();
}
