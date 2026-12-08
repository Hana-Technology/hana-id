// The access-key pre-flight of the fingerprint write (D982; docs/operations.md "Instant sign-in", the access-key change).
//
// The session pool's keys (RELAYER_KEYS, function-call keys on RELAYER_ACCOUNT) can call only the methods they were
// added with, and NEAR can't change a key's methods: until a person has re-added every session-pool key with
// `record_wallet_fingerprints` in its list (`deploy-contract <env> --yes`), a relay of it would be refused by the
// node (`MethodNameMismatch`) or fail on chain. So before relaying it the API reads the relayer account's keys and
// relays only when **every** session-pool key (the failover may use any of them) is a function-call key for the signer
// whose method list names `record_wallet_fingerprints` (or is empty, which NEAR reads as "any method"). Otherwise it
// sends nothing: the rows stay `pending` and the vault's next full sign-in tries again.
//
// Cached per isolate: "ready" for READY_TTL_MS (keys only ever gain the method by the planned swap), "not ready" for
// NOT_READY_TTL_MS (the swap is seen within a minute). A failed read answers "not ready" without caching.
import { KeyPair } from '@near-js/crypto';
import type { Env } from '../env.ts';
import { type AccessKeyListEntry, nearRpc } from '../near/rpc.ts';
import { parseRelayerKeys } from '../relayer-config.ts';

export const WRITE_METHOD = 'record_wallet_fingerprints';
export const READY_TTL_MS = 10 * 60_000;
export const NOT_READY_TTL_MS = 60_000;

let cached: { ready: boolean; until: number; from: string } | null = null;

/** Why the pool can't relay the write, or null when every key can (pure: for the tests and the admin CLI's wording). */
export function poolWriteGap(keys: readonly AccessKeyListEntry[], poolPublicKeys: readonly string[], signer: string): string | null {
  if (poolPublicKeys.length === 0) return 'no session-pool keys';
  for (const pk of poolPublicKeys) {
    const k = keys.find((x) => x.public_key === pk);
    if (!k) return `key ${pk} is not on the relayer account`;
    const perm = k.access_key.permission;
    if (perm === 'FullAccess') continue;
    const fc = perm.FunctionCall;
    if (fc.receiver_id !== signer) return `key ${pk} is for ${fc.receiver_id}`;
    if (fc.method_names.length > 0 && !fc.method_names.includes(WRITE_METHOD)) return `key ${pk} can't call ${WRITE_METHOD}`;
  }
  return null;
}

/** Whether every session-pool key can relay `record_wallet_fingerprints` now (see the top of this file). */
export async function sessionPoolCanWrite(env: Env, now: number = Date.now()): Promise<boolean> {
  const from = `${env.RELAYER_ACCOUNT}|${env.SIGNER_ACCOUNT}|${env.RELAYER_KEYS ?? ''}`;
  if (cached && cached.from === from && now < cached.until) return cached.ready;
  let publicKeys: string[];
  try {
    publicKeys = parseRelayerKeys(env.RELAYER_KEYS).map((k) => KeyPair.fromString(k as `ed25519:${string}`).getPublicKey().toString());
  } catch {
    return false;
  }
  let ready: boolean;
  try {
    const keys: AccessKeyListEntry[] = (await nearRpc(env).viewAccessKeyList(env.RELAYER_ACCOUNT)).keys;
    if (!Array.isArray(keys)) return false;
    ready = poolWriteGap(keys, publicKeys, env.SIGNER_ACCOUNT) === null;
  } catch {
    // An unreadable or malformed answer: "not ready", not kept.
    return false;
  }
  cached = { ready, until: now + (ready ? READY_TTL_MS : NOT_READY_TTL_MS), from };
  return ready;
}

/** Tests only. */
export function clearPoolWriteCache(): void {
  cached = null;
}
