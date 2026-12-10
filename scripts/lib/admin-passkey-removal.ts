// `admin <env> passkey:removal:show --scope <scope id> --key <the passkey's key id>`: what the chain says of a
// passkey's removal from its wallet, for support (docs/passkey-spec.md "Removing a passkey: the design of its own
// piece", section 7; the playbook `passkey-removal-disputed`). READ ONLY: two view calls to each NEAR provider and
// nothing else. No transaction, no database, no mail. Staff can't remove a passkey, cancel a removal or shorten a
// wait: there is no method for it, and this command does not pretend otherwise.
//
// `--key` is the passkey's key id: the 64 hex characters that are its `sub`, the third part of the wallet's path
// (`<scope>#passkey#<key id>#<index>`). The contract has no view that takes an identity key (it is a hash of the scope
// and the `sub`), so the passkey is named by its `sub`; the identity key the chain computes is printed.
//
// Both providers must give the same answer (the removal's times decide what support tells a user): when they differ,
// or the env has one provider only, the command says so and prints no dates as fact.
import type { Manifest } from '@hana-id/env';

export const PASSKEY_PROVIDER = 'passkey';
export const KEY_RE = /^[0-9a-f]{64}$/u;
export const SCOPE_RE = /^[a-z0-9]{1,64}$/u;
export const USAGE = 'usage: admin <env> passkey:removal:show --scope <scope id> --key <the passkey\'s key id: 64 lowercase hex characters, the third part of its wallet\'s path>';

export type View = (method: string, args: Record<string, unknown>) => Promise<unknown>;

export interface RemovalShowDeps {
  /** The env's two NEAR providers; `second` is null when the manifest names one only. */
  views: { primary: View; second: View | null };
  now: () => number;
  log: (line: string) => void;
}

interface Removal {
  requested_by: string;
  requested_at_ms: number;
  effective_at_ms: number;
  in_force: boolean;
  in_force_at_ms: number | null;
  recorded: boolean;
}

interface Read {
  /** The identity key the chain computes for this passkey in this scope, hex. */
  identityKey: string;
  /** null: the passkey is the root of no account (no backup was ever added, or it is not a wallet in this scope). */
  account: { rootProvider: string; rootSub: string; epoch: number; members: { key: string; provider: string; active: boolean }[]; removal: Removal | null } | null;
  /** The contract lists a removal wait: layout v7. */
  retireDelayMs: number | null;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isU64 = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
const isHex32 = (v: unknown): v is string => typeof v === 'string' && KEY_RE.test(v);

function removalOf(raw: unknown): Removal | null {
  if (raw === null || raw === undefined) return null;
  if (!isObj(raw) || !isHex32(raw.requested_by) || !isU64(raw.requested_at_ms) || !isU64(raw.effective_at_ms) || typeof raw.in_force !== 'boolean' || typeof raw.recorded !== 'boolean' || !(raw.in_force_at_ms === null || raw.in_force_at_ms === undefined || isU64(raw.in_force_at_ms))) {
    throw new Error('the chain answered a removal in a shape this command does not know');
  }
  return { requested_by: raw.requested_by, requested_at_ms: raw.requested_at_ms, effective_at_ms: raw.effective_at_ms, in_force: raw.in_force, in_force_at_ms: isU64(raw.in_force_at_ms) ? raw.in_force_at_ms : null, recorded: raw.recorded };
}

async function read(view: View, scopeId: string, key: string): Promise<Read> {
  const who = { scope_id: scopeId, provider: PASSKEY_PROVIDER, sub: key };
  const [config, identity, account] = await Promise.all([view('get_config', {}), view('get_identity', who), view('get_account', who)]);
  if (!isObj(identity) || !isHex32(identity.key)) throw new Error('get_identity answered a shape this command does not know');
  const retireDelayMs = isObj(config) && isU64(config.retire_delay_ms) && config.retire_delay_ms > 0 ? config.retire_delay_ms : null;
  if (account === null) return { identityKey: identity.key, account: null, retireDelayMs };
  if (!isObj(account) || !isObj(account.root) || typeof account.root.provider !== 'string' || typeof account.root.sub !== 'string' || !isU64(account.epoch) || !Array.isArray(account.members)) throw new Error('get_account answered a shape this command does not know');
  const members = account.members.map((m) => {
    if (!isObj(m) || !isHex32(m.key) || typeof m.provider !== 'string' || typeof m.active !== 'boolean') throw new Error('get_account answered a member in a shape this command does not know');
    return { key: m.key, provider: m.provider, active: m.active };
  });
  return { identityKey: identity.key, account: { rootProvider: account.root.provider, rootSub: account.root.sub, epoch: account.epoch, members, removal: removalOf(account.retirement) }, retireDelayMs };
}

/** `2026-12-17 14:05 UTC`. */
export const when = (ms: number): string => `${new Date(ms).toISOString().slice(0, 16).replace('T', ' ')} UTC`;

const KIND: Record<string, string> = { passkey: 'the passkey itself', google: 'a Google sign-in', email: 'an email sign-in' };

/** The kind of sign-in that asked, from the account the chain lists; never an address or a `sub`. */
function askedBy(r: Read): string {
  const a = r.account!;
  const by = a.removal!.requested_by;
  if (by === r.identityKey) return KIND.passkey!;
  const m = a.members.find((x) => x.key === by);
  if (!m) return 'a sign-in that is no longer in this wallet';
  return KIND[m.provider] ?? `a ${m.provider} sign-in`;
}

/** What one provider's answer says, as lines. */
export function describe(r: Read, now: number): string[] {
  const out = [`identity key (as the chain computes it): ${r.identityKey}`];
  if (r.retireDelayMs === null) return [...out, 'This env\'s contract has no passkey removal (it is before layout v7): nothing can be waiting or in force.'];
  if (!r.account) return [...out, 'The chain has no account rooted at this passkey in this scope: no backup sign-in was ever added, so no removal can exist.', 'Check the scope and the key id (the third part of the wallet\'s path).'];
  const a = r.account;
  if (a.rootProvider !== PASSKEY_PROVIDER || a.rootSub === undefined) return [...out, 'This passkey is not the first sign-in of its wallet here: only a wallet\'s first sign-in, a passkey, can be removed.'];
  const active = a.members.filter((m) => m.active);
  out.push(`backup sign-ins: ${a.members.length === 0 ? 'none' : a.members.map((m) => `${m.provider} (${m.active ? 'active' : 'waiting'})`).join(', ')}`);
  const x = a.removal;
  if (!x) return [...out, 'removal: none. No removal is waiting or in force for this passkey.', ...(active.length === 0 ? ['(With no active backup sign-in a removal can\'t be asked for at all.)'] : [])];
  out.push(`asked: ${when(x.requested_at_ms)}, by ${askedBy(r)}`);
  if (x.in_force) {
    out.push(`removal: IN FORCE since ${when(x.in_force_at_ms ?? x.effective_at_ms)}. This passkey no longer opens the wallet.`);
    out.push(x.recorded ? 'It is recorded on chain: final. Nobody, staff included, can undo it.' : 'It is not recorded on chain yet (no call has met it): it becomes final at the wallet\'s next sign-in or change. Nobody, staff included, can cancel it now.');
  } else {
    const left = x.effective_at_ms - now;
    out.push(`removal: WAITING. It takes force on ${when(x.effective_at_ms)}${left > 0 ? ` (in about ${left >= 86_400_000 ? `${Math.floor(left / 86_400_000)} day(s)` : left >= 3_600_000 ? `${Math.floor(left / 3_600_000)} hour(s)` : `${Math.max(1, Math.ceil(left / 60_000))} minute(s)`})` : ' (that time has passed: it takes force once a backup sign-in is active)'}.`);
    out.push('Until then the user can stop it themselves: sign in with the passkey and choose "Keep this passkey". Staff can\'t stop it.');
  }
  return out;
}

export async function passkeyRemovalShow(m: Pick<Manifest, 'name' | 'signer'>, scope: string | undefined, key: string | undefined, deps: RemovalShowDeps): Promise<boolean> {
  if (!scope || !SCOPE_RE.test(scope) || !key || !KEY_RE.test(key)) throw new Error(USAGE);
  deps.log(`Passkey removal on ${m.signer} (env ${m.name}), scope ${scope}. Read only: nothing is sent or changed.`);
  const first = await read(deps.views.primary, scope, key);
  if (!deps.views.second) {
    for (const line of describe(first, deps.now())) deps.log(`  ${line}`);
    deps.log('NOT CONFIRMED: this env names one NEAR provider only (no rpcFallback), so the answer above is one provider\'s word. Do not give a user these dates as fact.');
    return false;
  }
  const second = await read(deps.views.second, scope, key);
  if (JSON.stringify(first) !== JSON.stringify(second)) {
    deps.log('NOT CONFIRMED: the two NEAR providers give different answers (a change may be seconds old, or one provider is behind). Nothing is shown. Run the command again in a minute; if they still differ, escalate.');
    return false;
  }
  for (const line of describe(first, deps.now())) deps.log(`  ${line}`);
  deps.log('Both NEAR providers agree.');
  return true;
}
