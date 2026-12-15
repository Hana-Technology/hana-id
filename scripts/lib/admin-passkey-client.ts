// admin.ts scope:add-passkey-client --scope <id> [--allow-demo-scope --reason <why>] [--yes]: adds a scope's passkey client ("passkey", "passkey:<scope>")
// on chain (gap G2 of the passkey go-live checklist, D1068 point 3), modelled on scope:add-email-client.
//
// A passkey client takes no client proof (contracts/hana-signer/src/registry.rs `propose_change`: "A passkey client
// takes no client_proof"; the shape rule ties it to its own scope), so this is a plain `propose_change` by a NEAR
// owner of the scope, then `execute_change` once the scope's timelock (`change_delay_ms`) has passed.
//
// 1. Reads, all read only: the RPC is testnet; `get_config` (not paused: `execute_change` refuses while paused);
//    `get_passkey_config`, whose `origins` IN FORCE must hold the env's auth origin pair (`<rp_id> <authOrigin>`,
//    the rp_id being the manifest's `passkey.rpId`, else the auth origin's host): the contract refuses the client with
//    no passkey domain in force ("No passkey domain is in force"), and a client for another domain than the one the
//    pages use would let nobody sign in; `get_scope` (its owners, clients and pending changes). Refuses when the
//    client is already there, or no `Owner::Near` of the scope has a full-access key in ~/.near-credentials/<network>/
//    and on chain (the same loader as scope:add-email-client, `nearOwnerKey`).
// 2. Prints the plan with the exact call arguments; nothing is sent without --yes.
// 3. With --yes the owner sends `propose_change` (0.01 NEAR for the storage, refunded beyond its cost; PROPOSE_GAS),
//    then waits out the change's `unlock_at_ms` when it is ≤ 10 minutes away (sandbox-dev: 60 s), sends
//    `execute_change` and checks that `get_scope` lists the client. An AddClient already pending is executed, not
//    proposed again; one that unlocks later is left pending (re-run with --yes once due).
//
// Refused before any read (D1069): an env that is not a dev env (`local*`, `sandbox*`) on testnet; a manifest without
// the `passkey` block (the switch-on branch adds it, docs/operations.md "Switching passkeys on (sandbox-dev)"); and a
// scope the manifest's `demoScopes` lists (the public demo keeps Google and email only), unless --allow-demo-scope
// --reason "<why>": an override is printed and, before anything is sent, recorded as a scope-level `app_changes` row
// (`passkey.demo_scope_override`) in the API's D1 (--remote for a deployed env).
//
// Testnet only: passkeys are testnet only (packages/env `passkeyProblems`). The client alone turns nothing on for
// users: `GET /v1/app` lists `passkey` only with the env's `PASSKEYS` (the manifest's `passkey` block) and the app's
// `login_methods` naming it (`app:settings <app> --passkey on`).
import { isDevEnv, type Manifest } from '@hana-id/env';
import { PASSKEY_PROVIDER, passkeyAud } from '@hana-id/core/passkey';
import { actionCreators } from '@near-js/transactions';
import { isScopeId } from '../../apps/email-issuer/src/commitment.ts';
import { type Args, CliError } from './cli.ts';
import { tryView } from './contract.ts';
import { EXECUTE_GAS, MAX_WAIT_MS, PROPOSE_DEPOSIT, type ScopeView, executeWhenDue, nearOwnerKey } from './admin-email-client.ts';
import { explorerTx, type NearRpc, TGAS } from './near.ts';
import { parseReason } from './admin-instant-signin.ts';
import { demoScopeOverrideLine } from './admin-settings.ts';
import type { CliActor } from './admin-sql.ts';
import { sql } from './sql.ts';

export const PASSKEY_CLIENT_DRY_RUN_LINE = 'Dry run: re-run with --yes to send.';

/**
 * Gas for `propose_change(AddClient passkey)`: no proof to verify (the email client's 150 Tgas pays for an RS256
 * check), only the scope's records and the storage charge. Unused gas is refunded.
 */
export const PASSKEY_PROPOSE_GAS = 100n * TGAS;

export interface PasskeyClientDeps {
  rpc: Pick<NearRpc, 'chainId' | 'view' | 'sendTx' | 'accessKeys'>;
  log: (line: string) => void;
  /**
   * The API's D1, only to record a --allow-demo-scope override (D1069) before anything is sent. Absent: an override
   * is refused.
   */
  d1?: (statement: string) => Record<string, unknown>[];
  actor?: CliActor;
  newRequestId?: () => string;
  /** Home directory holding ~/.near-credentials (default: the user's home). */
  home?: string | undefined;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/** The scope's passkey client: the only shape the contract lets in (`passkey:<scope_id>`). */
export const passkeyClient = (scopeId: string): [string, string] => [PASSKEY_PROVIDER, passkeyAud(scopeId)];

/**
 * The passkey address pair the env's pages use: the manifest's `passkey.rpId` (which the schema holds to the auth
 * origin's exact host) or, before the block is in the manifest, the auth origin's host; and the auth origin itself.
 */
export function authPasskeyPair(m: Pick<Manifest, 'name' | 'authOrigin' | 'passkey'>): { rpId: string; origin: string } {
  if (!m.authOrigin) throw new CliError(`envs/${m.name}.json has no authOrigin: there is no passkey address to check`);
  const url = new URL(m.authOrigin);
  return { rpId: m.passkey?.rpId ?? url.hostname, origin: url.origin };
}

interface PasskeyConfigView {
  origins: [string, string][];
  pending_origins: { rp_id: string; origin: string; effective_at_ms: number }[];
}

/** `get_passkey_config`, read strictly; null when the contract has no such view (below layout v6). */
function passkeyConfigOf(v: unknown): PasskeyConfigView | null {
  if (!v || typeof v !== 'object') return null;
  const { origins, pending_origins: pending } = v as { origins?: unknown; pending_origins?: unknown };
  if (!Array.isArray(origins) || !Array.isArray(pending)) return null;
  const pairs = origins.filter((o): o is [string, string] => Array.isArray(o) && o.length === 2 && typeof o[0] === 'string' && typeof o[1] === 'string');
  if (pairs.length !== origins.length) return null;
  const waiting = pending.filter(
    (p): p is PasskeyConfigView['pending_origins'][number] =>
      !!p && typeof p === 'object' && typeof (p as { rp_id?: unknown }).rp_id === 'string' && typeof (p as { origin?: unknown }).origin === 'string' && Number.isSafeInteger((p as { effective_at_ms?: unknown }).effective_at_ms),
  );
  if (waiting.length !== pending.length) return null;
  return { origins: pairs, pending_origins: waiting };
}

const isAddPasskeyClient = (change: unknown, scopeId: string): boolean => {
  const add = change && typeof change === 'object' ? ((change as { AddClient?: unknown }).AddClient as { provider?: unknown; aud?: unknown } | undefined) : undefined;
  return !!add && add.provider === PASSKEY_PROVIDER && add.aud === passkeyAud(scopeId);
};

const hasClient = (scope: ScopeView, scopeId: string): boolean => scope.clients.some(([p, a]) => p === PASSKEY_PROVIDER && a === passkeyAud(scopeId));

const iso = (ms: number) => new Date(ms).toISOString();

/** Runs `scope:add-passkey-client`. */
export async function scopeAddPasskeyClient(m: Manifest, args: Args, deps: PasskeyClientDeps): Promise<void> {
  if (m.network !== 'testnet') throw new CliError(`scope:add-passkey-client is for testnet envs only (passkeys are testnet only): envs/${m.name}.json is ${m.network}`);
  if (!isDevEnv(m.name)) throw new CliError(`scope:add-passkey-client is for dev envs only (local*, sandbox*): ${m.name} is not one (D1069)`);
  if (!m.passkey) throw new CliError(`envs/${m.name}.json has no passkey block: passkeys are off in ${m.name}, so a passkey client would be for nothing. The switch-on branch adds the block first (docs/operations.md "Switching passkeys on (sandbox-dev)")`);
  const scopeId = args.required('scope');
  if (!isScopeId(scopeId)) throw new CliError('--scope must be a scope id (s1, s2, …)');
  const demoOverride = !!m.demoScopes?.includes(scopeId);
  if (demoOverride && !args.flag('allow-demo-scope')) {
    throw new CliError(`${scopeId} is the public demo's scope (envs/${m.name}.json demoScopes): the demo keeps Google and email only (D1069 point 6). Use the staff test scope, or add --allow-demo-scope --reason "<why>" if this is really meant (it is recorded in app_changes)`);
  }
  // An override needs a reason and somewhere to record it, both checked before any read.
  const overrideReason = demoOverride ? parseReason(args.str('reason')) : undefined;
  if (demoOverride && !deps.d1) throw new CliError('--allow-demo-scope needs the API D1 to record the override: nothing read, nothing sent');
  const pair = authPasskeyPair(m);
  const { rpc, log } = deps;
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  if ((await rpc.chainId()) !== 'testnet') throw new Error(`${m.rpc} is not a testnet RPC`);

  // 1. Fresh reads.
  const config = await tryView<{ paused?: boolean; change_delay_ms?: number }>(rpc, m.signer, 'get_config');
  if (!config) throw new Error(`${m.signer} is not initialised`);
  if (config.paused) throw new Error(`${m.signer} is paused: execute_change refuses while paused`);
  const pk = passkeyConfigOf(await tryView<unknown>(rpc, m.signer, 'get_passkey_config'));
  if (!pk) throw new Error(`${m.signer} has no get_passkey_config in the v6 shape: the contract must be layout v6 or later`);
  const shown = `${pair.rpId} ${pair.origin}`;
  if (!pk.origins.some(([r, o]) => r === pair.rpId && o === pair.origin)) {
    const waiting = pk.pending_origins.find((p) => p.rp_id === pair.rpId && p.origin === pair.origin);
    throw new Error(
      waiting
        ? `The passkey address "${shown}" is waiting on ${m.signer} until ${iso(waiting.effective_at_ms)}, not in force yet: run this again after then`
        : `The passkey address "${shown}" is not in force on ${m.signer} (get_passkey_config origins: ${JSON.stringify(pk.origins)}): the council adds it first (admin ${m.name} passkey:origins --add "${shown}", docs/operations.md "Passkey addresses")`,
    );
  }
  const scope = await tryView<ScopeView>(rpc, m.signer, 'get_scope', { scope_id: scopeId });
  if (!scope) throw new Error(`No scope ${scopeId} on ${m.signer}`);
  const client = passkeyClient(scopeId);
  if (hasClient(scope, scopeId)) throw new Error(`Scope ${scopeId} already has the passkey client ${JSON.stringify(client)}: nothing to do`);
  const owner = await nearOwnerKey(m, scope, deps);
  const pending = scope.pending.find((p) => isAddPasskeyClient(p.change, scopeId));

  log(`scope:add-passkey-client on ${m.name}: scope ${scopeId} on ${m.signer}, client ${JSON.stringify(client)}`);
  log(`  owner ${owner.accountId} (Owner::Near; full-access key ${owner.publicKey} from ${owner.source})`);
  log(`  scope: action_nonce ${scope.action_nonce}; clients ${JSON.stringify(scope.clients)}; ${scope.pending.length} pending change(s)`);
  log(`  passkey address in force: ${shown} (get_passkey_config)`);
  if (demoOverride) log(demoScopeOverrideLine('scope:add-passkey-client', scopeId, overrideReason));
  /** Records the override in app_changes before the first send (D1069); refuses when the row isn't there after. */
  const recordOverride = (): void => {
    if (!demoOverride) return;
    const requestId = deps.newRequestId?.() ?? `cli_${now()}`;
    for (const statement of demoScopeOverrideSql({ at: now(), scopeId, client, reason: overrideReason!, actor: deps.actor ?? { id: 'cli' }, requestId })) {
      const rows = deps.d1!(statement);
      if (statement.startsWith('SELECT') && Number(rows[rows.length - 1]?.recorded ?? 0) !== 1) {
        throw new Error(`The override could not be recorded (no scope ${scopeId} row in the API D1?): nothing sent`);
      }
    }
    log(`Recorded the override in app_changes (passkey.demo_scope_override, request ${requestId}).`);
  };

  let changeId: number;
  let unlockAt: number;
  if (pending) {
    changeId = pending.id;
    unlockAt = pending.unlock_at_ms;
    log(`  AddClient ${JSON.stringify(client)} is already pending as change #${changeId} (unlocks ${iso(unlockAt)}): not proposing it again`);
    log(`Plan:\n  1. execute_change({"scope_id":"${scopeId}","change_id":${changeId}}) once due, signed by ${owner.accountId}, ${EXECUTE_GAS / TGAS} Tgas, no deposit\n  2. check get_scope lists ${JSON.stringify(client)}`);
    if (!args.flag('yes')) return void log(PASSKEY_CLIENT_DRY_RUN_LINE);
    recordOverride();
  } else {
    const callArgs = { scope_id: scopeId, auth: 'Near', change: { AddClient: { provider: client[0], aud: client[1] } }, client_proof: null };
    log(
      `Plan:\n  1. propose_change(${JSON.stringify(callArgs)}) on ${m.signer}, signed by ${owner.accountId}, deposit 0.01 NEAR (${PROPOSE_DEPOSIT} yoctoNEAR), ${PASSKEY_PROPOSE_GAS / TGAS} Tgas` +
        `\n  2. wait the scope's timelock (change_delay_ms ${config.change_delay_ms ?? '?'} ms; waited here when ≤ ${MAX_WAIT_MS / 60_000} min), then execute_change({"scope_id":"${scopeId}","change_id":${scope.action_nonce}}) signed by ${owner.accountId}, ${EXECUTE_GAS / TGAS} Tgas, no deposit` +
        `\n  3. check get_scope lists ${JSON.stringify(client)}`,
    );
    if (!args.flag('yes')) return void log(PASSKEY_CLIENT_DRY_RUN_LINE);
    recordOverride();
    const { hash, value } = await rpc.sendTx({ accountId: owner.accountId, keyPair: owner.keyPair }, m.signer, [actionCreators.functionCall('propose_change', callArgs, PASSKEY_PROPOSE_GAS, PROPOSE_DEPOSIT)]);
    if (typeof value !== 'number' || !Number.isSafeInteger(value)) throw new Error(`propose_change returned ${JSON.stringify(value)}, not a change id (tx ${hash})`);
    changeId = value;
    log(`Proposed change #${changeId}: ${explorerTx(hash)}`);
    const after = await tryView<ScopeView>(rpc, m.signer, 'get_scope', { scope_id: scopeId });
    const mine = after?.pending.find((p) => p.id === changeId);
    if (!mine || !isAddPasskeyClient(mine.change, scopeId)) throw new Error(`Change #${changeId} isn't pending on scope ${scopeId} after the proposal (tx ${hash})`);
    unlockAt = mine.unlock_at_ms;
  }

  if (!(await executeWhenDue(m, scopeId, changeId, unlockAt, owner, { rpc, log, now, sleep }))) return;
  const final = await tryView<ScopeView>(rpc, m.signer, 'get_scope', { scope_id: scopeId });
  if (!final || !hasClient(final, scopeId)) throw new Error(`get_scope(${scopeId}) doesn't list ${JSON.stringify(client)} after execute_change`);
  log(`Done: get_scope(${scopeId}) lists ${JSON.stringify(client)} (clients ${JSON.stringify(final.clients)}).`);
}

/**
 * The `app_changes` row for a --allow-demo-scope use (D1069): scope-level (no app), org from the API's `scopes` row,
 * kind `passkey.demo_scope_override`, actor Hana staff; then a read-back of that row by its request id.
 */
export function demoScopeOverrideSql(r: { at: number; scopeId: string; client: [string, string]; reason: string; actor: CliActor; requestId: string }): [string, string] {
  const detail = JSON.stringify({ command: 'scope:add-passkey-client', client: r.client, reason: r.reason, demoScopeOverride: true });
  return [
    sql`INSERT INTO app_changes (at, org_id, app_id, scope_id, kind, detail_json, actor_kind, actor_id, request_id) SELECT ${r.at}, org_id, NULL, scope_id, ${'passkey.demo_scope_override'}, ${detail}, ${'hana'}, ${r.actor.id}, ${r.requestId} FROM scopes WHERE scope_id = ${r.scopeId}`,
    sql`SELECT COUNT(*) AS recorded FROM app_changes WHERE request_id = ${r.requestId}`,
  ];
}
