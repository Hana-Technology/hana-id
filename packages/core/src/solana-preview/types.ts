// The Solana test run's types (Solana phase 2, D1104): what one provider read, and what two agreeing providers say.
// A provider reads the user's and the recipient's accounts (getMultipleAccounts), then tries the user's unsigned plain
// SOL send out (simulateTransaction: nothing is sent, no signature checked, the transaction's own blockhash kept). Its
// answer is an ESTIMATE: it never enters the exact "What changes" card, which comes from the signed bytes alone.
//
// Workspace only, as the EVM preview's engine (not in the root entry, not in the published build). Its one caller is
// the approval window (packages/web src/auth/preview/solana-test-run.ts), behind the manifest's `solana.preview`.
import type { PreviewUnavailableWhy } from '../evm-preview/types.ts';
import type { SolanaPlainTransfer } from '../solana/codec.ts';

export type { PreviewUnavailableWhy };

/**
 * Why a provider or the run gave nothing: the EVM preview's reasons, or `too_large` (an answer over the transport's
 * cap; kept apart from other malformed answers, as in the EVM preview: a heavy answer is not a broken provider).
 */
export type SolanaUnavailableWhy = PreviewUnavailableWhy | 'too_large';

/** What the test run is asked to try. */
export interface SolanaTestRunRequest {
  /** The plain send as core's own rule read it from the bytes (solanaPlainTransfer): who, to whom, how much, the fee. */
  readonly transfer: SolanaPlainTransfer;
  /** The message bytes exactly as they would be signed. */
  readonly messageBytes: Uint8Array;
}

/** One account as a provider reads it. A missing account is `null` (no lamports, no owner). */
export interface SolanaAccountState {
  /** Exact, in lamports. */
  readonly lamports: bigint;
  /** The owning program, base58. */
  readonly owner: string;
  /** The account's data, base64 exactly as the provider sent it. */
  readonly data: string;
  readonly executable: boolean;
}

export type SolanaAccountRead = SolanaAccountState | null;

/** What the simulation said: it succeeded (with the watched accounts after it), or the transaction's error. */
export type SolanaSimulation =
  | {
      readonly ok: true;
      readonly after: readonly SolanaAccountRead[];
      /**
       * The balances the simulation itself started from, by the message's account keys (the user first), when the
       * provider gives them (`preBalances`): the state at the run's own slot. Else null.
       */
      readonly pre: readonly bigint[] | null;
      /** The fee the provider charged in the run (`fee`), when it gives it. Else null. */
      readonly fee: bigint | null;
    }
  /** `err`: the provider's error value as canonical JSON (keys sorted), compared as text. */
  | { readonly ok: false; readonly err: string };

/** One provider's reading. */
export type SolanaProviderRead =
  | {
      readonly kind: 'read';
      /** The slot getMultipleAccounts answered at. */
      readonly beforeSlot: number;
      /** The slot the simulation ran at (never below `beforeSlot`: the reader asks for it as the minimum). */
      readonly slot: number;
      /** The watched accounts before, in the order asked (the user, then the recipient). */
      readonly before: readonly SolanaAccountRead[];
      readonly simulation: SolanaSimulation;
    }
  | { readonly kind: 'unavailable'; readonly why: SolanaUnavailableWhy };

/** Why the send would fail: the user's funds (the fee payer missing, or short of the fee or the amount), or anything else. */
export type SolanaFailWhy = 'funds' | 'other';

/** What the two providers together say. */
export type SolanaTestRun =
  /** Both ran it and read every watched account the same, before and after. */
  | {
      readonly kind: 'run';
      readonly slot: number;
      readonly before: readonly SolanaAccountRead[];
      readonly after: readonly SolanaAccountRead[];
      /** The run's own starting balances (SolanaSimulation `pre`), or null. */
      readonly pre: readonly bigint[] | null;
      readonly fee: bigint | null;
    }
  /** Both say it fails now. `err` only when both gave the same error. */
  | { readonly kind: 'would_fail'; readonly why: SolanaFailWhy; readonly err?: string }
  /** One says it fails and the other that it succeeds, or they read the accounts differently (after the one retry). */
  | { readonly kind: 'disagree' }
  /** No answer to show: one alone is never shown. */
  | { readonly kind: 'unavailable'; readonly why: SolanaUnavailableWhy };

/** The agreement rule's answer: a result, or "ask both once more, at this slot or later". */
export type SolanaAgreement = SolanaTestRun | { readonly kind: 'retry'; readonly minContextSlot: number };

/** What Approve's re-check found: both now say it fails; it doesn't (or they don't agree it does); or nothing in time. */
export type SolanaRecheck = 'fails' | 'ok' | 'cannot';
