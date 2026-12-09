// What the API reads from hana-signer for a passkey proof (docs/passkey-spec.md "Verifier wiring"): the passkey
// domains and web addresses in force (`get_passkey_config`) and an ordinary proof's record (`get_passkey`).
//
// THE SHAPES (D972, fixed by the contract piece, D1001). The contract's layout v6 has these two views and answers in
// exactly the shapes read here (contracts/hana-signer/src/passkeys.rs `get_passkey_config`, `get_passkey`;
// docs/contract-interface.md "Passkeys (v6)"); `pending_origins` are additions to the list in force, never a
// replacement. No deployed contract is v6 yet: against an older one the views do not exist and the read is
// "unreadable". Each answer is read strictly: anything else is "unreadable" (the request is refused, nothing is
// relayed).
//
//   get_passkey_config()                 → { origins: [[rp_id, origin], …], pending_origins: [{ rp_id, origin, effective_at_ms }, …] }
//   get_passkey({ cred, key_id })        → { alg: 1 | 2, key: hex } | null        (cred and key_id as 64 hex characters)
//
// Nothing here is a credential: a record is a public key that is public on chain. It is still never logged.
import { type PasskeyKey, type PasskeyOrigin, PASSKEY_ALG_ES256, PASSKEY_ALG_RS256 } from '@hana-id/core/passkey';
import { fromHex, hex } from '../bytes.ts';
import type { Env } from '../env.ts';
import { RpcHealth, VIEW_TIMEOUT_MS, nearRpc, nearRpcEndpoint, rpcEndpoints } from '../near/rpc.ts';
import { TtlCache } from '../views.ts';

/** The contract lists at most this many pairs (docs/passkey-spec.md "Allowed passkey domains and web addresses"). */
export const MAX_PASSKEY_ORIGINS = 4;
/** `get_passkey_config`, ≤ 60 s, like `get_config`. Dropped when the contract refuses a proof this API accepted. */
export const PASSKEY_CONFIG_TTL_MS = 60_000;

/**
 * An address still waiting counts only this long after its time has come: the contract judges that time against the
 * block's clock, not this Worker's, so a proof for an address that came into force a second ago could pass here and be
 * refused there (the same margin as a proof's end time, verify.ts).
 */
export const PASSKEY_ORIGIN_MARGIN_MS = 60_000;

/** A view answer that isn't in the shape above (no passkey contract yet, or a broken RPC). */
export class PasskeyViewError extends Error {}
/** The two RPC providers gave different records for one passkey: neither is believed (as a link view that disagrees, D962). */
export class PasskeyRecordDisagreement extends Error {}

interface PasskeyConfig {
  /** In force when read. */
  origins: PasskeyOrigin[];
  /** Additions still waiting when read; one counts once `effectiveAtMs` has passed (the view may be cached). */
  pending: (PasskeyOrigin & { effectiveAtMs: number })[];
}

const configCache = new TtlCache<PasskeyConfig>(PASSKEY_CONFIG_TTL_MS, 1);

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 512;

export function parsePasskeyConfig(raw: unknown): PasskeyConfig {
  if (!isObj(raw) || !Array.isArray(raw.origins) || raw.origins.length > MAX_PASSKEY_ORIGINS) throw new PasskeyViewError('get_passkey_config');
  const origins = raw.origins.map((p: unknown) => {
    if (!Array.isArray(p) || p.length !== 2 || !isText(p[0]) || !isText(p[1])) throw new PasskeyViewError('get_passkey_config origins');
    return { rpId: p[0], origin: p[1] };
  });
  const pendingRaw = raw.pending_origins ?? [];
  if (!Array.isArray(pendingRaw) || pendingRaw.length > MAX_PASSKEY_ORIGINS) throw new PasskeyViewError('get_passkey_config pending_origins');
  const pending = pendingRaw.map((p: unknown) => {
    if (!isObj(p) || !isText(p.rp_id) || !isText(p.origin) || !Number.isSafeInteger(p.effective_at_ms) || (p.effective_at_ms as number) < 0) throw new PasskeyViewError('get_passkey_config pending_origins');
    return { rpId: p.rp_id, origin: p.origin, effectiveAtMs: p.effective_at_ms as number };
  });
  return { origins, pending };
}

/**
 * The passkey domains and web addresses in force at `now`: the list as read (≤ 60 s old) plus any waiting addition
 * whose time came at least PASSKEY_ORIGIN_MARGIN_MS ago. Throws when the view can't be read or isn't in its shape (the caller refuses).
 */
export async function passkeyOrigins(env: Env, now: number): Promise<PasskeyOrigin[]> {
  return (await passkeyOriginsRead(env, now)).origins;
}

/**
 * `passkeyOrigins`, with which of its pairs were in the list in force as read (`inForce`), as opposed to a waiting
 * addition whose time has come. Both lists are copies made from ONE read at ONE moment: a caller that judges a
 * proof against `origins` and later asks "was its pair in force?" asks `inForce` of the same answer, never the
 * shared cache again (another request, or a refusal, may have replaced or dropped that in between).
 */
export async function passkeyOriginsRead(env: Env, now: number): Promise<{ origins: PasskeyOrigin[]; inForce: PasskeyOrigin[] }> {
  let config = configCache.get('config', now);
  if (!config) {
    config = parsePasskeyConfig(await nearRpc(env).view<unknown>(env.SIGNER_ACCOUNT, 'get_passkey_config', {}));
    configCache.set('config', config, now);
  }
  const inForce = config.origins.slice(0, MAX_PASSKEY_ORIGINS).map(({ rpId, origin }) => ({ rpId, origin }));
  const matured = config.pending.filter((p) => p.effectiveAtMs + PASSKEY_ORIGIN_MARGIN_MS <= now).map(({ rpId, origin }) => ({ rpId, origin }));
  return { origins: [...inForce, ...matured].slice(0, MAX_PASSKEY_ORIGINS), inForce };
}

/** Drops the cached list, so the next proof reads it again (after the contract refused one this API accepted). */
export const forgetPasskeyConfig = (): void => configCache.clear();

/**
 * What a fresh look at the contract's list says about a proof the contract refused for its web address or passkey
 * domain: `in_force` (the two checks disagree about an address both hold: a verifier mismatch), or why that can't be
 * said. EVERY doubt is a reason, never `in_force`.
 */
export type AddressVerdict =
  | 'in_force'
  /** The pair is not in the list in force on a fresh read (dropped, or waiting again): this API's read was out of date. */
  | 'address_not_in_force'
  /** The API accepted the pair as an addition whose time had just come: the block's clock may not have been there yet. */
  | 'address_newly_in_force'
  /** A read failed, or an answer was not in its shape. */
  | 'address_list_unreadable'
  /** Fewer than two RPC providers are configured: one node's word is not taken. */
  | 'address_list_one_provider'
  /** The two providers gave different lists. */
  | 'address_list_disagrees'
  /** A provider answered from a block older than the one the refusal ran in: it may not show the owner's change yet. */
  | 'address_read_before_refusal'
  /** The refusal's block, or a read's, is not known, so "at or after the refusal" can't be shown. */
  | 'address_refusal_block_unknown';

/**
 * The second look's timing (`passkeyAddressVerdict`). `retryWaitMs`: how long it waits before its one more read when
 * a provider answered from a block before the refusal's (about one NEAR block). `deadlineMs`: the whole look ends by
 * then, as `address_list_unreadable`. An object so that tests can shorten the wait; nothing else writes it.
 */
export const addressVerdictTiming = { retryWaitMs: 1_000, deadlineMs: 20_000 };
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Settles a refusal about the proof's web address or passkey domain (limits.ts PASSKEY_STATE_REFUSALS). The cached
 * read is dropped first. It answers `in_force` only when ALL of this holds:
 *   - the API had accepted the pair from the list in force (`wasInForce`: verify.ts `pairInForce`, said of the very
 *     read the proof was judged against), not as an addition just come due;
 *   - the first two RPC providers are each asked on their own (no failover inside a read) and give the same list;
 *   - each answered from a block AT OR AFTER the block the refused receipt ran in (by the blocks' own times: a node
 *     that is behind, or a read that raced the owner's removal, shows the list as it was BEFORE the refusal, and
 *     would make an honest removal look like a difference);
 *   - the pair is in the list in force in both.
 * Then the contract refused, at that block or before, an address its own list held at that block or after, and the
 * owner can't have dropped and restored it in between (an addition waits the governance delay; an env whose delay is
 * zero is a developer's, and there a drop and a restore inside two blocks would be read as a mismatch).
 * A provider that answered from an older block is asked once more after `addressVerdictTiming.retryWaitMs`; the whole
 * look ends by `addressVerdictTiming.deadlineMs`. Never throws.
 */
export async function passkeyAddressVerdict(env: Env, pair: PasskeyOrigin, refusedBlock: string | null | undefined, wasInForce: boolean, wait: (ms: number) => Promise<void> = sleep): Promise<AddressVerdict> {
  forgetPasskeyConfig();
  if (!wasInForce) return 'address_newly_in_force';
  if (!refusedBlock) return 'address_refusal_block_unknown';
  const urls = rpcEndpoints(env).slice(0, 2);
  if (urls.length < 2) return 'address_list_one_provider';
  // The whole second look, its one retry included, ends by PASSKEY_VERDICT_DEADLINE_MS: the address's slot is held
  // while it runs, and the slot's lease leaves 25 s for the settle (limits.ts PASSKEY_OPEN_LEASE_MS).
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<AddressVerdict>((resolve) => {
    timer = setTimeout(() => resolve('address_list_unreadable'), addressVerdictTiming.deadlineMs);
  });
  try {
    return await Promise.race([deadline, secondLook(env, urls, pair, refusedBlock, wait)]);
  } finally {
    clearTimeout(timer);
  }
}

async function secondLook(env: Env, urls: string[], pair: PasskeyOrigin, refusedBlock: string, wait: (ms: number) => Promise<void>): Promise<AddressVerdict> {
  const readBoth = (): Promise<{ config: PasskeyConfig; time: number | null }[]> =>
    Promise.all(
      urls.map(async (url) => {
        const rpc = nearRpcEndpoint(url, { health: new RpcHealth(), viewTimeoutMs: VIEW_TIMEOUT_MS });
        const read = await rpc.viewInBlock<unknown>(env.SIGNER_ACCOUNT, 'get_passkey_config', {});
        return { config: parsePasskeyConfig(read.value), time: read.blockHash ? await rpc.blockTime(read.blockHash) : null };
      }),
    );
  let reads: { config: PasskeyConfig; time: number | null }[];
  let refusedAt: number | null;
  try {
    [refusedAt, reads] = await Promise.all([nearRpc(env).blockTime(refusedBlock), readBoth()]);
    // A provider answered from a block before the refusal's. A node a block behind (a fallback provider often is)
    // would make this the answer every time, and every real difference about an address uncounted. So, for this
    // one doubt only: wait about a second (a block) and read both once more. One retry, no more; still behind, the
    // doubt stands.
    if (refusedAt !== null && reads.every((r) => r.time !== null) && reads.some((r) => r.time! < refusedAt!)) {
      await wait(addressVerdictTiming.retryWaitMs);
      reads = await readBoth();
    }
  } catch {
    return 'address_list_unreadable';
  }
  if (refusedAt === null || reads.some((r) => r.time === null)) return 'address_refusal_block_unknown';
  if (reads.some((r) => r.time! < refusedAt!)) return 'address_read_before_refusal';
  const [a, b] = reads;
  if (!a || !b) return 'address_list_one_provider';
  if (JSON.stringify(a.config) !== JSON.stringify(b.config)) return 'address_list_disagrees';
  return a.config.origins.some((o) => o.rpId === pair.rpId && o.origin === pair.origin) ? 'in_force' : 'address_not_in_force';
}

export function parsePasskeyRecord(raw: unknown): PasskeyKey | null {
  if (raw === null) return null;
  if (!isObj(raw) || (raw.alg !== PASSKEY_ALG_ES256 && raw.alg !== PASSKEY_ALG_RS256) || typeof raw.key !== 'string' || raw.key.length > 1024 || !/^(?:[0-9a-f]{2})+$/u.test(raw.key)) {
    throw new PasskeyViewError('get_passkey');
  }
  return { alg: raw.alg, key: fromHex(raw.key) };
}

const sameRecord = (a: PasskeyKey | null, b: PasskeyKey | null): boolean => (a === null || b === null ? a === b : a.alg === b.alg && hex(a.key) === hex(b.key));

/**
 * The record under `(cred, key_id)`, or null when there is none. Never cached: a passkey's first proof may have landed
 * a second ago. With two or more RPC endpoints configured, the first two are asked side by side, each on its own (no
 * failover inside a read), and must give the same answer: a record one provider shows and the other doesn't is not
 * believed (`PasskeyRecordDisagreement`). With one endpoint, that one is asked. Throws when a read fails.
 *
 * What a lying provider could gain here is small either way: the verifier still requires the record's key to be the
 * one `key_id` names and the signature to verify under it. Agreement only keeps the relayer from paying for a proof
 * whose record one provider made up.
 */
export async function readPasskeyRecord(env: Env, cred: Uint8Array, keyId: Uint8Array): Promise<PasskeyKey | null> {
  const args = { cred: hex(cred), key_id: hex(keyId) };
  const urls = rpcEndpoints(env).slice(0, 2);
  if (urls.length < 2) return parsePasskeyRecord(await nearRpc(env).view<unknown>(env.SIGNER_ACCOUNT, 'get_passkey', args));
  const [a, b] = await Promise.all(
    urls.map(async (url) => parsePasskeyRecord(await nearRpcEndpoint(url, { health: new RpcHealth(), viewTimeoutMs: VIEW_TIMEOUT_MS }).view<unknown>(env.SIGNER_ACCOUNT, 'get_passkey', args))),
  );
  if (!sameRecord(a ?? null, b ?? null)) throw new PasskeyRecordDisagreement('get_passkey');
  return a ?? null;
}
