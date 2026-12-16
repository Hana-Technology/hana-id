// STUB (Solana phase 3b, until phase 3a's core merges): the one place the token-send check meets phase 3a's rule
// (solana/token.ts, built on feat/solana-token-send-core). Everything here is 3a's interface, typed as the plan gives
// it; nothing of 3a's rule is rebuilt. Once 3a is merged this file only re-exports from '../solana/token.ts'.
import type { SolanaMessage } from '../solana/codec.ts';

/** The classic Token program: the only token program phase 3 signs for. */
export const SOLANA_TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
/** The Token-2022 program. */
export const SOLANA_TOKEN_2022_PROGRAM = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';

/** What a token send is: everything from the signed bytes, both token accounts computed by 3a's rule. */
export interface SolanaTokenSend {
  readonly from: string;
  readonly to: string;
  readonly mint: string;
  readonly source: string;
  readonly destination: string;
  readonly amount: bigint;
  readonly decimals: number;
  readonly open: 'create' | 'create_idempotent';
  readonly feeLamports: bigint;
  readonly recentBlockhash: string;
  readonly version: 'legacy' | 0;
}

/** 3a's rule on a decoded message: the token send from `me` it is, or null. STUB: always null (fails closed). */
export function readTokenSend(_message: SolanaMessage, _me: string): SolanaTokenSend | null {
  return null;
}
