// The approval counter's report (the per-app usage report's browser-counted approvals): what the vault frame tells the
// API about approval windows, and the bytes its session key signs over it. test/activity.test.ts checks the layout
// against test/vectors/activity-v1.json, written by scripts/gen-activity-vectors.mjs (an independent node:crypto
// implementation).
//
//   "hana-id/activity/v1" ‖ 0x00 ‖ borsh(signer) ‖ borsh(app_id) ‖ session_pk(32) ‖ u64le(issued_at_ms) ‖ nonce(16)
//   ‖ u32le(count) ‖ count × (borsh(chain) ‖ borsh(kind) ‖ borsh(outcome) ‖ u32le(n))
//
// The signer account names the deployment (one per env), the app id the app; the entries are signed in the order they
// are sent. The prefix is no other layout's (the session message's "hana-id-session-v1:", the vault's
// "hana-id-vault-v1:", the identity proof's "hana-id-identity-v1:", the wallet proof's "hana-id/identity-wallet/v1"), so
// the signature serves no other purpose.
//
// What it carries is counts only, each value from a fixed list: a chain, an approval kind, an outcome, a small number.
// No address, message, amount, hash, web address or user. It is the browser's word, never billing-grade: a person with
// a session on an app can raise that app's counts up to the API's caps.
import { type ApprovalChain, type ApprovalKind, APPROVAL_CHAINS, APPROVAL_KINDS, NEVER_AUTO_APPROVED_KINDS, approvalKindChain } from './approval.ts';
import { type Bytes, borshString, concatBytes, toBytes, u32le, u64le, utf8 } from './bytes.ts';

export const ACTIVITY_DOMAIN = 'hana-id/activity/v1';
/** The vault frame's report of its approval counts. */
export const ACTIVITY_ENDPOINT = '/v1/vault/activity';

/** The approval kinds a report may count: the approval window's own. */
export const ACTIVITY_KINDS: readonly ApprovalKind[] = APPROVAL_KINDS;

/**
 * What happened to an approval request: `shown` (its window showed it), `approved` (a person approved it and it was
 * signed), `rejected` (a person rejected it, closed its window, or let it run out), `auto` (signed under an accepted
 * auto-approve policy, with no window).
 */
export const ACTIVITY_OUTCOMES = ['shown', 'approved', 'rejected', 'auto'] as const;
export type ActivityOutcome = (typeof ACTIVITY_OUTCOMES)[number];

/** The report's bounds: entries a report, the count of one entry, the nonce, and the proof's time window. */
export const ACTIVITY_LIMITS = {
  maxEntries: 40,
  maxN: 200,
  nonceBytes: 16,
  /** The API takes a report whose `issuedAtMs` is within this of its clock. */
  proofWindowMs: 60_000,
} as const;

/** One count of a report: how many requests of a chain and kind had this outcome. */
export interface ActivityEntry {
  chain: ApprovalChain;
  kind: ApprovalKind;
  outcome: ActivityOutcome;
  n: number;
}

/** The report as the vault sends it (bytes as number arrays). */
export interface ActivityBody {
  sessionPublicKey: number[];
  issuedAtMs: number;
  nonce: number[];
  entries: ActivityEntry[];
  signature: number[];
}

const isOneOf = <T extends string>(list: readonly T[], v: unknown): v is T => typeof v === 'string' && (list as readonly string[]).includes(v);

/**
 * Whether a chain, kind and outcome go together: a kind of its own chain (a raw request on Stellar or EVM only), and
 * `auto` only for a kind an auto-approve policy can cover.
 */
export function activityKeyFits(chain: unknown, kind: unknown, outcome: unknown): boolean {
  if (!isOneOf(APPROVAL_CHAINS, chain) || !isOneOf(APPROVAL_KINDS, kind) || !isOneOf(ACTIVITY_OUTCOMES, outcome)) return false;
  const own = approvalKindChain(kind);
  if (own === null ? chain !== 'stellar' && chain !== 'evm' : own !== chain) return false;
  return !(outcome === 'auto' && NEVER_AUTO_APPROVED_KINDS.has(kind));
}

/** One entry, checked: exactly its four fields, a key that fits, `n` an integer from 1 to the limit. Null otherwise. */
export function toActivityEntry(v: unknown): ActivityEntry | null {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return null;
  const e = v as Record<string, unknown>;
  if (Object.keys(e).sort().join(',') !== 'chain,kind,n,outcome') return null;
  if (!activityKeyFits(e.chain, e.kind, e.outcome)) return null;
  if (!Number.isSafeInteger(e.n) || (e.n as number) < 1 || (e.n as number) > ACTIVITY_LIMITS.maxN) return null;
  return { chain: e.chain as ApprovalChain, kind: e.kind as ApprovalKind, outcome: e.outcome as ActivityOutcome, n: e.n as number };
}

/** The entries of a report, checked: 1 to the limit of them, each well formed, no chain, kind and outcome twice. */
export function toActivityEntries(v: unknown): ActivityEntry[] | null {
  if (!Array.isArray(v) || v.length < 1 || v.length > ACTIVITY_LIMITS.maxEntries) return null;
  const out: ActivityEntry[] = [];
  const seen = new Set<string>();
  for (const raw of v) {
    const e = toActivityEntry(raw);
    if (!e) return null;
    const key = `${e.chain}|${e.kind}|${e.outcome}`;
    if (seen.has(key)) return null;
    seen.add(key);
    out.push(e);
  }
  return out;
}

export interface ActivityMessageInput {
  /** The deployment's signer account. */
  signer: string;
  appId: string;
  /** Raw 32-byte Ed25519 session public key. */
  sessionPublicKey: Uint8Array;
  issuedAtMs: number;
  /** 16 random bytes, used once. */
  nonce: Uint8Array;
  entries: readonly ActivityEntry[];
}

/** The bytes the session key signs: throws on a key, nonce or entry out of shape. */
export function activityMessage(i: ActivityMessageInput): Bytes {
  if (i.sessionPublicKey.length !== 32) throw new Error('Session public key must be 32 bytes');
  if (i.nonce.length !== ACTIVITY_LIMITS.nonceBytes) throw new Error(`Activity nonce must be ${ACTIVITY_LIMITS.nonceBytes} bytes`);
  if (i.entries.length < 1 || i.entries.length > ACTIVITY_LIMITS.maxEntries) throw new Error(`An activity report has 1 to ${ACTIVITY_LIMITS.maxEntries} entries`);
  const parts: Uint8Array[] = [utf8(ACTIVITY_DOMAIN), Uint8Array.of(0), borshString(i.signer), borshString(i.appId), toBytes(i.sessionPublicKey), u64le(i.issuedAtMs), toBytes(i.nonce), u32le(i.entries.length)];
  for (const e of i.entries) {
    if (!toActivityEntry(e)) throw new Error('Activity entry out of shape');
    parts.push(borshString(e.chain), borshString(e.kind), borshString(e.outcome), u32le(e.n));
  }
  return concatBytes(...parts);
}
