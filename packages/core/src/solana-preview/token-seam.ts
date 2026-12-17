// The one place the token-send check (Solana phase 3b) meets phase 3a's rule (solana/token.ts): the check takes the
// send as 3a's own function reads it from the bytes, and never rebuilds any of it.
import type { SolanaCheckNetwork, SolanaMessage } from '../solana/codec.ts';
import { type SolanaTokenSend, solanaTokenSend } from '../solana/token.ts';

export { SOLANA_TOKEN_2022_PROGRAM, SOLANA_TOKEN_PROGRAM, type SolanaTokenSend } from '../solana/token.ts';

/** 3a's rule on a decoded message: the token send from `me` it is (on `network`'s list, required), or null. */
export function readTokenSend(message: SolanaMessage, me: string, network: SolanaCheckNetwork): SolanaTokenSend | null {
  const r = solanaTokenSend(message, me, network);
  return r.ok ? r.send : null;
}
