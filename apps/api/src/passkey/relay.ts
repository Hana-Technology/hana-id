// A relay on a passkey proof, its open-relay slot settled on every path and a refusal of a proof this API verified
// judged and recorded (passkey/limits.ts: the verifier mismatch, the address refusal, the alarm), wherever it is
// heard: by the request's own wait (here), or later by the late-outcome queue's cron (passkey/late.ts, D972 T8,
// D1097). Shared by the sign-in (login.ts, which also counts first-time passkeys), Home's derive (home/login.ts), the
// removal routes (retire.ts) and the link routes (links.ts), whose proofs are the passkey's ordinary proofs with a
// `link_change`, `link_account` or removal nonce.
//
// SECURITY: nothing here logs or stores the proof, its key or its `sub`; the lines carry the app, the request and the
// public transaction hash, and the late-outcome ticket (`lateTicket`) holds no proof, token, key, `sub` or IP address.
import type { VerifiedPasskeyProof } from '@hana-id/core/passkey';
import type { Env } from '../env.ts';
import { log } from '../log.ts';
import { type ContractCall, before } from '../near/tx.ts';
import type { RelayResult } from '../relayer-key.ts';
import { type PoolRelayResult, relay } from '../relayer-pool.ts';
import { type AddressVerdict, forgetPasskeyConfig, passkeyAddressVerdict } from './chain.ts';
import { PASSKEY_VERIFIER_PANICS_WITH_ADDRESS, type PasskeyCaller, type RelaySlot, type SlotLease, isPasskeyStateRefusal, isPasskeyVerifierMismatch, recordPasskeyAddressRefusal, recordPasskeyMismatch, settledPasskeyRelay } from './limits.ts';

/** The app a passkey relay is counted against and stopped for; null for Passport Home (an alarm line only). */
export type PasskeyApp = { id: string; org_id: string | null; scope_id: string } | null;

/** What a refusal is judged against: the proof's pair as this API verified it, and whether that pair was in force. */
export interface PasskeyJudge {
  proof: Pick<VerifiedPasskeyProof, 'rpId' | 'origin'>;
  /** `verifyPasskeyLogin`'s `pairInForce` for this proof. */
  pairWasInForce: boolean;
}

/** A relay's verdict: a mismatch (counted), and for a refusal about the address list the second look's answer. */
export interface PasskeyVerdict {
  mismatch: boolean;
  address: AddressVerdict | null;
}

/**
 * Judges a passkey relay's answer. A refusal of the contract's passkey check is a mismatch; one about the proof's web
 * address or passkey domain only when a fresh read on both providers still has the pair in force (chain.ts
 * `passkeyAddressVerdict`); anything else is no verdict on the proof. Never throws.
 */
export async function judgePasskeyRelay(env: Env, res: RelayResult, judge: PasskeyJudge): Promise<PasskeyVerdict> {
  if (res.ok) return { mismatch: false, address: null };
  if (isPasskeyStateRefusal(env, res)) {
    const address = await passkeyAddressVerdict(env, { rpId: judge.proof.rpId, origin: judge.proof.origin }, res.failedBlock, judge.pairWasInForce).catch((): AddressVerdict => 'address_list_unreadable');
    return { mismatch: address === 'in_force', address };
  }
  return { mismatch: isPasskeyVerifierMismatch(env, res), address: null };
}

/** Whether a verdict leaves anything to record: a mismatch, or an address refusal (counted or not). */
export const recordsSomething = (res: RelayResult, v: PasskeyVerdict): boolean => !res.ok && (v.mismatch || v.address !== null);

/**
 * Records a judged refusal. With an app: a confirmed address refusal and every other mismatch are counted
 * (`recordPasskeyMismatch`), an unconfirmed address refusal is an uncounted row (`recordPasskeyAddressRefusal`). Home
 * has no app to count against or stop: a mismatch's `passkey_verifier_mismatch` log line is the alarm. `at.late`: the
 * record is the late-outcome queue's (said in the event and the line). Never throws.
 */
export async function recordPasskeyRefusal(env: Env, from: PasskeyCaller, app: PasskeyApp, res: RelayResult, v: PasskeyVerdict, at: { requestId?: string; endpoint: string; late?: boolean }): Promise<void> {
  if (res.ok) return;
  const late = at.late === true ? { late: true as const } : {};
  const opts = { ...late, endpoint: at.endpoint };
  try {
    if (!app) {
      if (v.mismatch) {
        forgetPasskeyConfig();
        log({ event: 'passkey_verifier_mismatch', requestId: at.requestId, endpoint: at.endpoint, nearTx: res.nearTx, ...late }, 'error');
      }
      return;
    }
    if (v.address) {
      if (v.address === 'in_force') await recordPasskeyMismatch(env, from, app, res.nearTx, res.error, Date.now(), at.requestId, PASSKEY_VERIFIER_PANICS_WITH_ADDRESS, opts);
      else await recordPasskeyAddressRefusal(env, app, res.nearTx, v.address, Date.now(), at.requestId, opts);
      return;
    }
    if (!v.mismatch) return;
    forgetPasskeyConfig();
    await recordPasskeyMismatch(env, from, app, res.nearTx, res.error, Date.now(), at.requestId, undefined, opts);
  } catch {
    log({ event: 'passkey_alarm_failed', requestId: at.requestId, appId: app?.id, endpoint: at.endpoint, what: 'refusal_record' }, 'error');
  }
}

/** The late-outcome ticket's version. */
const TICKET_V = 1;

/** What a ticket holds (all of it public or the API's own ids; `parseLateTicket` reads it strictly). */
export interface LateTicket {
  v: typeof TICKET_V;
  lease: SlotLease;
  app: PasskeyApp;
  requestId: string;
  endpoint: string;
  rpId: string;
  origin: string;
  pairWasInForce: boolean;
}

/**
 * The ticket a passkey relay carries to the relayer (relayer-pool.ts `opts.late`), queued with a failure that may go
 * unheard (D1097, passkey/late-queue.ts): where the record goes (the app, or null for Home), the request id and
 * endpoint, the proof's passkey domain and web address and whether they were in force (to judge an address refusal
 * again), and the slot's lease (to settle it). No proof, token, key, `sub` or IP address.
 */
export function lateTicket(slot: Extract<RelaySlot, { ok: true }>, app: PasskeyApp, judge: PasskeyJudge, at: { requestId: string; endpoint: string }): string {
  const ticket: LateTicket = {
    v: TICKET_V,
    lease: { id: slot.lease.id, ipLimiter: slot.lease.ipLimiter, slotLimiter: slot.lease.slotLimiter },
    app: app ? { id: app.id, org_id: app.org_id, scope_id: app.scope_id } : null,
    requestId: at.requestId,
    endpoint: at.endpoint,
    rpId: judge.proof.rpId,
    origin: judge.proof.origin,
    pairWasInForce: judge.pairWasInForce,
  };
  return JSON.stringify(ticket);
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown, max = 512): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;
const objectId = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{64}$/u.test(v);

/** A queued ticket, read strictly; null when it is not one this API wrote. */
export function parseLateTicket(raw: unknown): LateTicket | null {
  let t: unknown;
  try {
    t = typeof raw === 'string' ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
  if (!isObj(t) || t.v !== TICKET_V || !isObj(t.lease) || typeof t.pairWasInForce !== 'boolean') return null;
  const { lease, app } = t;
  if (!text(lease.id, 64) || !objectId(lease.ipLimiter) || !objectId(lease.slotLimiter)) return null;
  if (app !== null && (!isObj(app) || !text(app.id, 128) || !text(app.scope_id, 128) || (app.org_id !== null && !text(app.org_id, 128)))) return null;
  if (!text(t.requestId, 128) || !text(t.endpoint, 128) || !text(t.rpId) || !text(t.origin)) return null;
  return {
    v: TICKET_V,
    lease: { id: lease.id, ipLimiter: lease.ipLimiter, slotLimiter: lease.slotLimiter },
    app: app === null ? null : { id: app.id as string, org_id: (app.org_id as string | null) ?? null, scope_id: app.scope_id as string },
    requestId: t.requestId,
    endpoint: t.endpoint,
    rpId: t.rpId,
    origin: t.origin,
    pairWasInForce: t.pairWasInForce,
  };
}

/**
 * Takes a queued row for the request's own wait, which heard the relay's refusal in time: `true` when this wait
 * records it, `false` when the cron took the row first (it records it; this wait does not, so a refusal is recorded
 * once). A row the relayer has not written (its write failed) is made here, taken, so a write that lands later
 * changes nothing. When D1 can't answer within CLAIM_WRITE_MS: `true` (recorded here; should the cron record it too,
 * a count twice is stricter, never laxer), and a warn line `passkey_late_claim_failed`. Never throws.
 */
export async function claimOnTime(env: Pick<Env, 'DB'>, nearTx: string, answered: string, requestId?: string): Promise<boolean> {
  try {
    const now = Date.now();
    const write = env.DB.prepare(
      `INSERT INTO passkey_late_outcomes (near_tx, queued_at, answered, state, settled_at) VALUES (?1, ?2, ?3, 'on_time', ?2)
       ON CONFLICT (near_tx) DO UPDATE SET state = 'on_time', settled_at = excluded.settled_at WHERE passkey_late_outcomes.state = 'pending'`,
    )
      .bind(nearTx, now, answered)
      .run();
    // Bounded: a slow D1 must not hold the request's answer (the refusal is then recorded here, as below).
    const r = await before(write, now + CLAIM_WRITE_MS);
    return (r.meta.changes ?? 0) > 0;
  } catch {
    log({ event: 'passkey_late_claim_failed', requestId, nearTx }, 'warn');
    return true;
  }
}

/** How long the request waits for its claim's write. */
export const CLAIM_WRITE_MS = 3_000;

/** A passkey relay waited for by its request (the slot, the judge, the app, and where the request came in). */
export interface PasskeyRelayWait extends PasskeyJudge {
  slot: Extract<RelaySlot, { ok: true }>;
  app: PasskeyApp;
  requestId: string;
  endpoint: string;
}

/**
 * The relay's answer with its slot settled on every path, whoever is still listening (limits.ts
 * `settledPasskeyRelay`), and a refusal judged before the slot is settled (a mismatch keeps the address's slot) and
 * recorded after it. A refusal this wait hears is taken from the late-outcome queue first (`claimOnTime`): what this
 * wait never hears (a hang-up past `waitUntil`'s allowance, the deadline's timeout after the send) the queue's cron
 * records instead (passkey/late.ts).
 */
export async function settledPasskeyRelayRecorded(env: Env, request: Request, exec: Pick<ExecutionContext, 'waitUntil'> | undefined, relayed: Promise<RelayResult>, w: PasskeyRelayWait): Promise<RelayResult> {
  let verdict: PasskeyVerdict = { mismatch: false, address: null };
  const settled = await settledPasskeyRelay(
    w.slot,
    exec,
    relayed,
    async (res) => {
      verdict = await judgePasskeyRelay(env, res, w);
      return verdict.mismatch;
    },
    async (res) => {
      if (res.ok) return;
      if (res.code === 'contract_rejected' && res.nearTx && !(await claimOnTime(env, res.nearTx, res.code, w.requestId))) return;
      if (!recordsSomething(res, verdict)) return;
      await recordPasskeyRefusal(env, request, w.app, res, verdict, { requestId: w.requestId, endpoint: w.endpoint });
    },
  );
  return settled.result;
}

export interface PasskeyRelay {
  /** The slot taken for this relay (`reservePasskeyRelay`). */
  slot: Extract<RelaySlot, { ok: true }>;
  /** The proof as this API verified it. */
  proof: Pick<VerifiedPasskeyProof, 'rpId' | 'origin'>;
  /** `verifyPasskeyLogin`'s `pairInForce` for this proof. */
  pairWasInForce: boolean;
  /** The app the request came through, counted and stopped on a mismatch; null for Passport Home (an alarm line only). */
  app: PasskeyApp;
  /** Handed the relay's own promise as soon as it started (`/v1/link`: how the attempt ended, one-wallet.ts). */
  sent?: (relayed: Promise<PoolRelayResult>) => unknown;
}

/**
 * Relays `call` from the session pool within the slot's deadline, with the late-outcome ticket, and settles the slot
 * and any refusal (`settledPasskeyRelayRecorded`). For the link and removal routes.
 */
export async function relayOnPasskey(env: Env, request: Request, exec: ExecutionContext | undefined, at: { requestId: string; endpoint: string }, call: ContractCall, p: PasskeyRelay): Promise<RelayResult> {
  const { slot, proof, pairWasInForce, app } = p;
  const judge = { proof, pairWasInForce };
  const relayed = relay(env, 'session', call, at.requestId, undefined, { notAfterMs: slot.notAfterMs, late: lateTicket(slot, app, judge, at) });
  p.sent?.(relayed);
  return settledPasskeyRelayRecorded(env, request, exec, relayed, { slot, app, ...judge, requestId: at.requestId, endpoint: at.endpoint });
}
