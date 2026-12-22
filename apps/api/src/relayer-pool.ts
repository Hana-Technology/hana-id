// Spreads relays across the RelayerKey Durable Objects of a pool (one object per key in that pool's secret).
import { concatBytes, hex } from './bytes.ts';
import type { Env } from './env.ts';
import { log } from './log.ts';
import { placedStub } from './placement.ts';
import { type ContractCall, DeadlinePassed, before } from './near/tx.ts';
import { POOL_SECRET, type Pool, parseRelayerKeys, poolAllows, relayerKeyName, poolsSharingAKey } from './relayer-config.ts';
import type { RelayResult } from './relayer-key.ts';

export { relayerKeyName };

const parsed: Record<Pool, { from: string | undefined; count: number }> = { session: { from: undefined, count: 0 }, owner: { from: undefined, count: 0 }, home: { from: undefined, count: 0 } };
const shared: { from: string | undefined; pools: Pool[] } = { from: undefined, pools: [] };
/** Round-robin cursor per pool, random start so isolates don't all begin on key 0. */
const cursors: Record<Pool, number> = { session: Math.floor(Math.random() * 1_000_000), owner: Math.floor(Math.random() * 1_000_000), home: Math.floor(Math.random() * 1_000_000) };

export function relayerKeyCount(env: Pick<Env, 'RELAYER_KEYS' | 'OWNER_RELAYER_KEYS' | 'HOME_RELAYER_KEYS'>, pool: Pool = 'session'): number {
  const name = POOL_SECRET[pool];
  const raw = env[name];
  const p = parsed[pool];
  if (p.from !== raw || p.count === 0) {
    p.count = parseRelayerKeys(raw, name).length;
    p.from = raw;
  }
  // One key in two pools is a misconfiguration (relayer-config.ts poolsSharingAKey): refuse the pools involved.
  const all = `${env.RELAYER_KEYS ?? ''}\n${env.OWNER_RELAYER_KEYS ?? ''}\n${env.HOME_RELAYER_KEYS ?? ''}`;
  if (shared.from !== all) {
    shared.pools = poolsSharingAKey(env);
    shared.from = all;
  }
  if (shared.pools.includes(pool)) throw new Error(`${name} holds a key another pool holds too`);
  return p.count;
}

/** Next key index of `pool`, round-robin. */
export function pickKeyIndex(count: number, pool: Pool = 'session'): number {
  if (count <= 0) throw new Error('No relayer keys configured');
  cursors[pool] = (cursors[pool] + 1) % 1_000_000_000;
  return cursors[pool] % count;
}

/**
 * What makes a session-signed request one of a kind (D455): the session's key, its `expiresAtMs` (a key may open a new
 * session after one expires, and its counters start again) and the counter (0 for create_session, 1 for a login).
 */
export interface RelayClaim {
  sessionPublicKey: number[];
  expiresAtMs: number;
  counter: number;
}

export const claimId = (c: RelayClaim): string => `${hex(new Uint8Array(c.sessionPublicKey))}:${c.expiresAtMs}:${c.counter}`;

/** Domain separation for the routing HMAC: nothing else computes an HMAC under the pool secret (D455's note). */
const CLAIM_ROUTE_LABEL = 'hana-id-relayer-route-v1';
const routeKeys: Partial<Record<Pool, { from: string; key: Promise<CryptoKey> }>> = {};

/** The pool secret as an HMAC key (imported once per isolate and secret value). */
function routeKey(pool: Pool, secret: string): Promise<CryptoKey> {
  const cached = routeKeys[pool];
  if (cached?.from === secret) return cached.key;
  const key = crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  routeKeys[pool] = { from: secret, key };
  return key;
}

/**
 * The key a session's requests go through: HMAC-SHA256 under the pool's secret (`env[POOL_SECRET[pool]]`, the value
 * every isolate of a deploy shares) of the session key, modulo the pool, D455. Every copy of a request reaches the same
 * object from any isolate, and that object relays one of them (RelayerKey `claims`). A client generates its session key
 * but can't compute this: it can't pick a key's index by choosing session keys offline, only find out which key a
 * session landed on (the signer of its transaction) after opening one. A session's own uses stay on its key, at most
 * the contract's MAX_USES per session.
 */
export async function claimKeyIndex(pool: Pool, secret: string, sessionPublicKey: readonly number[], count: number): Promise<number> {
  if (count <= 0) throw new Error('No relayer keys configured');
  const key = await routeKey(pool, secret);
  const label = new TextEncoder().encode(`${CLAIM_ROUTE_LABEL}:${pool}`);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, concatBytes(label, Uint8Array.of(0), Uint8Array.from(sessionPublicKey))));
  return new DataView(mac.buffer).getUint32(0) % count;
}

/**
 * D1006: tells the key object a claimed relay will go to that the relay is about to come (RelayerKey `warm`), so its
 * cold start and block read run beside the caller's remaining checks. The object is the one `relay` picks for the
 * same claim (claimKeyIndex); a failover's second key is not warmed. It sends nothing to the chain and writes
 * nothing; an unconfigured pool, or any failure: nothing happens and the relay is as before. Never rejects.
 */
export async function warmRelay(env: Env, pool: Pool, claim: RelayClaim): Promise<void> {
  try {
    const count = relayerKeyCount(env, pool);
    if (count === 0) return;
    const keyIndex = await claimKeyIndex(pool, env[POOL_SECRET[pool]] as string, claim.sessionPublicKey, count);
    await placedStub(env, env.RELAYER_KEY, relayerKeyName(pool, keyIndex)).warm(pool, keyIndex);
  } catch {
    // The relay starts the object itself.
  }
}

/**
 * `neverSent`: no try on any key let a transaction out, or the pool refused before asking a key. `notSent` alone speaks
 * for one key's object only: with a failover, the key before it may have sent one. Absent whenever that isn't certain.
 */
export type PoolRelayResult = RelayResult & { keyIndex?: number; neverSent?: true };

const refusedByPool = (r: Extract<RelayResult, { ok: false }>): PoolRelayResult => ({ ...r, neverSent: true });
/** `r` as the pool's answer, with `neverSent` when every one of `tries` said its key sent nothing. */
function answered(r: PoolRelayResult, tries: readonly PoolRelayResult[]): PoolRelayResult {
  return tries.every((t) => !t.ok && t.notSent === true) ? { ...r, neverSent: true } : r;
}

/**
 * Outcomes of a claimed relay that move to the next key (D455's note). All but `relayer_unavailable` are "this transaction never ran":
 * nothing left the object (`near_unavailable`), the node refused it (`near_rejected`) or a later nonce of the key
 * replaced it (`relayer_busy`). `relayer_unavailable` also covers the object's call throwing part way through, when a
 * transaction may have left it; resending is still safe because the contract takes a session's request once
 * (`create_session`: session_key_in_use; `derive_key`, `revoke_session`: the counter).
 */
const NOT_EXECUTED_ON_KEY: ReadonlySet<string> = new Set(['near_rejected', 'near_unavailable', 'relayer_busy', 'relayer_unavailable']);

function notExecutedOnKey(r: PoolRelayResult): boolean {
  if (r.ok || !NOT_EXECUTED_ON_KEY.has(r.code)) return false;
  // Never set today, but a named transaction is the client's to poll, not ours to replace (handlers.ts relayFailure).
  return r.code !== 'relayer_unavailable' || !r.nearTx;
}

/**
 * Relays `call` through a key of `pool`. Methods outside the pool's allowlist are refused here and in the object. With
 * a `claim`, the key is the session's (claimKeyIndex), a copy already relayed answers `already_relayed`, and an outcome
 * that didn't execute is tried once more on the next key with the same claim (D455's note): the next index depends only
 * on the first, so copies still meet at one object, and without this a session pinned to a bad key could neither derive
 * nor revoke. A relay without a claim has no failover: the client's resend picks another key round-robin.
 */
/**
 * How long past a relay's `notAfterMs` its caller still waits for the relayer object's answer (the object stops by
 * itself at the deadline; this covers its last steps and the call's way back).
 */
export const RELAY_DEADLINE_GRACE_MS = 5_000;

/**
 * `opts.notAfterMs` (D972, a passkey login only): the relay's overall deadline. The relayer object starts nothing
 * after it and cuts its waits to fit (relayer-key.ts), the failover to the next key is not started after it, and this
 * function answers by `notAfterMs + RELAY_DEADLINE_GRACE_MS` whatever the object does. Absent (every other caller):
 * nothing here differs from before. `opts.late` (D1097, a passkey relay only, and only beside `notAfterMs`): the
 * late-outcome ticket each key object queues a failure under (passkey/late-queue.ts).
 */
export async function relay(env: Env, pool: Pool, call: ContractCall, requestId: string, claim?: RelayClaim, opts: { notAfterMs?: number; late?: string } = {}): Promise<PoolRelayResult> {
  const notAfterMs = opts.notAfterMs;
  // D1097: the late-outcome ticket goes only with a deadline (a passkey relay); never alone.
  const late = notAfterMs === undefined ? undefined : opts.late;
  if (!poolAllows(pool, call.method)) return refusedByPool({ ok: false, status: 400, code: 'method_not_allowed', error: `Method ${call.method} is not relayed by the ${pool} pool` });
  let count: number;
  try {
    count = relayerKeyCount(env, pool);
  } catch {
    return refusedByPool({ ok: false, status: 503, code: 'relayer_unconfigured', error: 'The relayer is not configured' });
  }
  if (count === 0) return refusedByPool({ ok: false, status: 503, code: 'relayer_unconfigured', error: 'The relayer is not configured' });
  const keyIndex = claim ? await claimKeyIndex(pool, env[POOL_SECRET[pool]] as string, claim.sessionPublicKey, count) : pickKeyIndex(count, pool);
  const first = await relayThrough(env, pool, call, requestId, claim, keyIndex, notAfterMs, late);
  if (!claim || count < 2 || first.ok || !notExecutedOnKey(first)) return answered(first, [first]);
  if (notAfterMs !== undefined && Date.now() >= notAfterMs) return answered(first, [first]);
  log({ event: 'relay_failover', requestId, pool, keyIndex, method: call.method, code: first.code }, 'warn');
  const second = await relayThrough(env, pool, call, requestId, claim, (keyIndex + 1) % count, notAfterMs, late);
  // A first outcome that may have left the object stays the answer unless the second says more than "not executed": the
  // client must keep polling for it rather than resend blind (packages/web NOT_EXECUTED).
  return answered(first.code === 'relayer_unavailable' && notExecutedOnKey(second) ? first : second, [first, second]);
}

async function relayThrough(env: Env, pool: Pool, call: ContractCall, requestId: string, claim: RelayClaim | undefined, keyIndex: number, notAfterMs?: number, late?: string): Promise<PoolRelayResult> {
  const stub = placedStub(env, env.RELAYER_KEY, relayerKeyName(pool, keyIndex));
  try {
    // Without a deadline the call is exactly the one made before (five arguments, awaited as it is). With one, the
    // late-outcome ticket (D1097) is a seventh only when the caller gave one.
    const withDeadline = (deadline: number): Promise<RelayResult> =>
      (late === undefined
        ? stub.relay(pool, keyIndex, { method: call.method, args: call.args }, requestId, claim ? claimId(claim) : undefined, deadline)
        : stub.relay(pool, keyIndex, { method: call.method, args: call.args }, requestId, claim ? claimId(claim) : undefined, deadline, late)) as Promise<RelayResult>;
    const result = (notAfterMs === undefined
      ? await stub.relay(pool, keyIndex, { method: call.method, args: call.args }, requestId, claim ? claimId(claim) : undefined)
      : await before(withDeadline(notAfterMs), notAfterMs + RELAY_DEADLINE_GRACE_MS)) as RelayResult;
    return { ...result, keyIndex };
  } catch (err) {
    // The object did not answer by its deadline and the grace: what it sent, if anything, is unknown here.
    if (err instanceof DeadlinePassed) {
      log({ event: 'relay_deadline', requestId, pool, keyIndex, method: call.method, code: 'timeout' }, 'warn');
      return { ok: false, status: 504, code: 'timeout', error: 'The relay took too long, try again', keyIndex };
    }
    return { ok: false, status: 503, code: 'relayer_unavailable', error: 'The relayer is unavailable, try again', keyIndex };
  }
}
