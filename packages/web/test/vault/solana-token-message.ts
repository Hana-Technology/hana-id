// A Solana token send in the one shape (phase 3), written byte by byte for the vault's tests (core's tests build the
// same shape with @solana/spl-token and check the rule against it): [open the recipient's account, TransferChecked].
import { SOLANA_ATA_PROGRAM, SOLANA_SYSTEM_PROGRAM, SOLANA_TOKEN_2022_PROGRAM, SOLANA_TOKEN_PROGRAM, solanaTokenAccount } from '@hana-id/core';
import { base58 } from '@scure/base';

/** Circle's devnet USDC (on the list, 6 decimals). */
export const DEVNET_USDC = '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU';

const u64 = (n: bigint) => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, n, true);
  return b;
};

export interface TokenSendOver {
  mint?: string;
  amount?: bigint;
  decimals?: number;
  /** Token-2022 as both programs (refused). */
  token2022?: boolean;
  /** Only the TransferChecked (refused: no recipient). */
  bare?: boolean;
  /** A durable nonce: AdvanceNonceAccount of this nonce account (base58) first, the blockhash its stored nonce (refused). */
  nonce?: string;
}

/** The RecentBlockhashes sysvar AdvanceNonceAccount names. */
const SYSVAR_RECENT_BLOCKHASHES = 'SysvarRecentB1ockHashes11111111111111111111';

/** The legacy message of a token send from `me` to `to` (base58 addresses), with `blockhash`. */
export function tokenSendMessage(me: string, to: string, blockhash: Uint8Array, over: TokenSendOver = {}): Uint8Array {
  const mint = over.mint ?? DEVNET_USDC;
  const program = over.token2022 ? SOLANA_TOKEN_2022_PROGRAM : SOLANA_TOKEN_PROGRAM;
  // Token-2022's accounts are other addresses, but the rule refuses Token-2022 before it computes any.
  const src = solanaTokenAccount(me, mint) as string;
  const dst = solanaTokenAccount(to, mint) as string;
  const transfer = [12, ...u64(over.amount ?? 25_000_000n), over.decimals ?? 6];
  if (over.bare) {
    const keys = [me, src, dst, mint, program].map((k) => base58.decode(k));
    return Uint8Array.from([1, 0, 2, keys.length, ...keys.flatMap((k) => [...k]), ...blockhash, 1, 4, 4, 1, 3, 2, 0, transfer.length, ...transfer]);
  }
  if (over.nonce !== undefined) {
    // Keys: [me, src, dst, nonce (writable), to, mint, System, program, ATA, RecentBlockhashes]; header 1/0/6.
    const keys = [me, src, dst, over.nonce, to, mint, SOLANA_SYSTEM_PROGRAM, program, SOLANA_ATA_PROGRAM, SYSVAR_RECENT_BLOCKHASHES].map((k) => base58.decode(k));
    return Uint8Array.from([1, 0, 6, keys.length, ...keys.flatMap((k) => [...k]), ...blockhash, 3, 6, 3, 3, 9, 0, 4, 4, 0, 0, 0, 8, 6, 0, 2, 4, 5, 6, 7, 1, 1, 7, 4, 1, 5, 2, 0, transfer.length, ...transfer]);
  }
  const keys = [me, src, dst, to, mint, SOLANA_SYSTEM_PROGRAM, program, SOLANA_ATA_PROGRAM].map((k) => base58.decode(k));
  return Uint8Array.from([1, 0, 5, keys.length, ...keys.flatMap((k) => [...k]), ...blockhash, 2, 7, 6, 0, 2, 3, 4, 5, 6, 1, 1, 6, 4, 1, 4, 2, 0, transfer.length, ...transfer]);
}
