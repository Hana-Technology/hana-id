// The Sui test run's types (Sui phase 2, D1112): what one provider said, and what two agreeing providers say. Each
// provider is asked its chain identifier and checkpoint (GetServiceInfo), then to simulate the user's unsigned plain
// SUI send (SimulateTransaction: nothing is sent or signed, no signature goes out). Its answer is an ESTIMATE: it never
// enters the exact "What changes" card, which comes from the signed bytes alone.
//
// Workspace only, as the EVM preview's engine and the Solana test run (not in the root entry, not in the published
// build). Its one caller is the approval window (packages/web src/auth/preview/sui-test-run.ts), behind the manifest's
// `sui.preview`.
import type { PreviewUnavailableWhy } from '../evm-preview/types.ts';
import type { SuiPlainSend } from '../sui/codec.ts';
import type { SuiBalanceChange, SuiChangedObject, SuiGasUsed, SuiSimulation } from './messages.ts';

export type { PreviewUnavailableWhy };

/** Why a provider or the run gave nothing: the EVM preview's reasons, or `too_large` (an answer over the cap). */
export type SuiUnavailableWhy = PreviewUnavailableWhy | 'too_large';

/** What the test run is asked to try. */
export interface SuiTestRunRequest {
  /** The plain send as core's own rule read it from the bytes (suiPlainSend). */
  readonly send: SuiPlainSend;
  /** The BCS `TransactionData` exactly as it would be signed. */
  readonly txBytes: Uint8Array;
}

/** One provider's reading. */
export type SuiProviderRead =
  | {
      readonly kind: 'read';
      /** The provider's latest checkpoint when the run started (GetServiceInfo). */
      readonly checkpoint: bigint;
      readonly simulation: SuiSimulation;
    }
  | { readonly kind: 'unavailable'; readonly why: SuiUnavailableWhy };

/** Why the send would fail: the user's funds (a coin or the address balance too small for it), or anything else. */
export type SuiFailWhy = 'funds' | 'other';

/** What the two providers together say. */
export type SuiTestRun =
  /** Both ran it, in the same epoch, with the same gas used, balance changes and changed objects. */
  | {
      readonly kind: 'run';
      readonly epoch: bigint;
      readonly gas: SuiGasUsed;
      readonly balanceChanges: readonly SuiBalanceChange[];
      readonly changed: readonly SuiChangedObject[];
    }
  /** Both say it fails now. `err` only when both gave the same error. */
  | { readonly kind: 'would_fail'; readonly why: SuiFailWhy; readonly err?: string }
  /** One says it fails and the other that it succeeds, or their runs differ (after the one retry). */
  | { readonly kind: 'disagree' }
  /** No answer to show: one alone is never shown. */
  | { readonly kind: 'unavailable'; readonly why: SuiUnavailableWhy };

/** The agreement rule's answer: a result, or "ask both to simulate once more". */
export type SuiAgreement = SuiTestRun | { readonly kind: 'retry' };

/** What Approve's re-check found: both now say it fails; it doesn't (or they don't agree it does); or nothing in time. */
export type SuiRecheck = 'fails' | 'ok' | 'cannot';
