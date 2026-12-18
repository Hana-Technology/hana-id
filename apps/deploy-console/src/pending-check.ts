// A signing step's unclear send, as the console keeps it until it is settled (./deploy.ts, saved in .secrets/<env>/ so
// a restart keeps Propose, Approve and Execute off on that env): public values only, never a key or a signature.
import type { SignKind } from './contract-kinds.ts';
import { isTestnetAccount } from './sign-gate.ts';

/** How a signing step's send ended. */
export type SendState = 'not-sent' | 'sent' | 'unsure';
/** One look at an unclear send. */
export type Look = 'sent' | 'absent' | 'unsure';

/** A transaction hash: 32 bytes in base58. */
export const BASE58_HASH = /^[1-9A-HJ-NP-Za-km-z]{43,44}$/u;

/** An unclear send, to settle by its hash, its effect and its key's nonce. Public values only (it is saved to disk). */
export interface PendingCheck {
  kind: SignKind;
  env: string;
  /** The transaction's hash, or null when the send gave none (then only its effect can settle it, as "Sent."). */
  hash: string | null;
  signer: string;
  /** The public key it was signed with and the nonce it used, when the RPC said (NearRpc's onSigned). */
  publicKey: string | null;
  nonce: string | null;
  /** When it was sent (ms): "Not sent." only once it is SETTLE_NOT_SENT_MS old. */
  sentAtMs: number;
  /** The build's code hash (Execute's effect: the live code; Propose's: a proposal of it). */
  codeHash: string | null;
  proposal: number | null;
  member: string | null;
}

/** A saved pending check read back (public values only), or null when it isn't one. */
export function parsePendingCheck(v: unknown, env: string): PendingCheck | null {
  const o = v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  if (!o) return null;
  const nullable = <T>(x: unknown, ok: (x: unknown) => x is T): x is T | null => x === null || ok(x);
  const str = (re: RegExp) => (x: unknown): x is string => typeof x === 'string' && re.test(x);
  const kinds = ['contract-propose', 'contract-approve', 'contract-execute'];
  if (!kinds.includes(o.kind as string) || o.env !== env) return null;
  if (!nullable(o.hash, str(BASE58_HASH)) || !isTestnetAccount(o.signer)) return null;
  if (!nullable(o.publicKey, str(/^(?:ed25519:[1-9A-HJ-NP-Za-km-z]{43,44}|secp256k1:[1-9A-HJ-NP-Za-km-z]{87,88})$/u)) || !nullable(o.nonce, str(/^\d{1,20}$/u))) return null;
  if (typeof o.sentAtMs !== 'number' || !Number.isSafeInteger(o.sentAtMs) || o.sentAtMs < 0) return null;
  if (!nullable(o.codeHash, str(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/u))) return null;
  if (!(o.proposal === null || (typeof o.proposal === 'number' && Number.isSafeInteger(o.proposal) && o.proposal >= 0))) return null;
  if (!(o.member === null || isTestnetAccount(o.member))) return null;
  return { kind: o.kind as SignKind, env, hash: o.hash as string | null, signer: o.signer as string, publicKey: o.publicKey as string | null, nonce: o.nonce as string | null, sentAtMs: o.sentAtMs, codeHash: o.codeHash as string | null, proposal: o.proposal as number | null, member: o.member as string | null };
}

/** "Not sent." needs this many absent looks in a row, the last one at least SETTLE_NOT_SENT_MS after the send. */
export const SETTLE_LOOKS = 2;
export const SETTLE_NOT_SENT_MS = 90_000;

/**
 * The verdict after one more look: 'sent' at once; 'not-sent' only after SETTLE_LOOKS absent looks in a row, the
 * last at least SETTLE_NOT_SENT_MS after the send (a send still in flight, or a provider a few seconds behind, can
 * look absent at first); anything else 'unsure', and an unclear look starts the count again.
 */
export function settleLook(absentLooks: number, look: Look, nowMs: number, sentAtMs: number): { verdict: SendState; absentLooks: number } {
  if (look === 'sent') return { verdict: 'sent', absentLooks: 0 };
  if (look === 'unsure') return { verdict: 'unsure', absentLooks: 0 };
  const n = absentLooks + 1;
  return n >= SETTLE_LOOKS && nowMs - sentAtMs >= SETTLE_NOT_SENT_MS ? { verdict: 'not-sent', absentLooks: n } : { verdict: 'unsure', absentLooks: n };
}

