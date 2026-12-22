// admin.ts owner:* and governance:status: owner actions through the manifest's owner (an account, or the council
// DAO, D81) and a read-only governance status (docs/governance-spec.md "Monitoring in the admin portal").
//
// owner:call <method> --args <json>   prints the call (and, for a council owner, the proposal); --yes sends it. With
//   --approve-with <member> (dev envs on testnet only) the proposer and that member approve in the same command, so
//   it executes; elsewhere it only proposes and prints the vote each member must sign.
// owner:vote <id> --member <m> [--reject]   one VoteApprove, or VoteReject (dev envs: key from .secrets/<env>/council/).
//   An approval of a set_exit_clients proposal is refused when its frozen list leaves out an exit client on chain now
//   (D1069); owner:call set_exit_clients likewise. Each client meant to go is named with --retire-exit-client.
// owner:proposals [--json]            the council's recent proposals, decoded.
// passkey:origins [--add "<rp_id> <origin>"]… [--remove "<rp_id> <origin>"]…   the contract's passkey addresses:
//   shows them; adds and removes only what is named (set_passkey_origins replaces the whole list).
// exit-clients:add --provider <p> --aud <aud>   adds one exit client (D468) beside those on chain: set_exit_clients
//   replaces the whole list and a client left out is retired FOR GOOD (D483), so the list is never typed (D1069).
//   Only once the deployed watchdog pins it (its /status), and never beside another open set_exit_clients proposal.
// governance:status [--json]          get_config / get_governance / get_key_changes / the signer's keys / the council,
//   with findings. Its --json output is the machine-readable source batch C's "Security & monitoring" view starts
//   from (docs/operations.md "Governance status for the admin portal").
import { governanceDelayProblems, type Manifest, rsaJwkThumbprint } from '@hana-id/env';
import { type Args, CliError } from './cli.ts';
import { type ContractConfig, GOOGLE_PROVIDER, type GovernanceView, type KeyChangeView, normaliseIssuer, tryView, UPDATER_ALLOWANCE_YOCTO, UPDATER_METHODS } from './contract.ts';
import { checkFunctionKey, signerFullAccessAllowed } from './deploy-plan.ts';
import { fetchGoogleJwks, usableKeys } from './jwks.ts';
import { type AccessKeyListEntry, describePermission, type NearRpc, TGAS } from './near.ts';
import { registeredScopeId } from './admin-scope.ts';
import { RUN_REGISTER_AGAIN, namedScopeId, nextScopeId, staleScopeLine } from './admin-scope-id.ts';
import { castVoteTx, describeOwnerCall, isOwnerMethod, type OwnerCall, type OwnerTxDeps, type OwnerTxOptions, sendOwnerCall, voteCommands } from './owner-tx.ts';
import { approvers, type DaoProposal, decodeFunctionCall, decodeMemberChange, isOpen, policyProblems, recentProposals, type SputnikPolicy, votesNeeded } from './sputnik.ts';

export const OWNER_DRY_RUN_LINE = 'Dry run: re-run with --yes to send.';

export interface AdminOwnerDeps extends Omit<OwnerTxDeps, 'rpc'> {
  rpc: Pick<NearRpc, 'chainId' | 'view' | 'sendTx' | 'accessKeys' | 'account'>;
  /**
   * The exit clients the DEPLOYED watchdog pins (its `/status` `exit.pinned`, D1069), for exit-clients:add; throws when
   * they can't be read. Absent: exit-clients:add refuses (it never proposes on the local manifest's word alone).
   */
  watchdogExitPins?: () => Promise<[string, string][] | null>;
  /** Google's JWKS (default: fetched), to check the contract's google keys against what Google publishes. */
  fetchJwks?: () => Promise<{ keys?: unknown }>;
}

function ownerTxOptions(args: Args): OwnerTxOptions {
  return { member: args.str('member'), approveWith: args.str('approve-with') };
}

async function assertTestnet(rpc: Pick<NearRpc, 'chainId'>, m: Manifest): Promise<void> {
  if ((await rpc.chainId()) !== 'testnet') throw new Error(`${m.rpc} is not a testnet RPC`);
}

/** The council DAO the commands vote on: the owner if it is the council, else the manifest's council. */
export function councilDao(m: Manifest): string {
  if (!m.council) throw new CliError(`envs/${m.name}.json has no council`);
  return m.ownerKind === 'sputnik' ? m.owner : m.council.dao;
}

export async function ownerCallCmd(m: Manifest, method: string, args: Args, deps: AdminOwnerDeps): Promise<void> {
  if (!isOwnerMethod(method)) throw new CliError(`${method} is not an owner method of hana-signer`);
  let callArgs: unknown;
  try {
    callArgs = JSON.parse(args.str('args') ?? '{}');
  } catch {
    throw new CliError('--args must be a JSON object');
  }
  if (!callArgs || typeof callArgs !== 'object' || Array.isArray(callArgs)) throw new CliError('--args must be a JSON object');
  const keyProblem = emailKeyProblem(m, method, callArgs as Record<string, unknown>);
  if (keyProblem) throw new CliError(keyProblem);
  // D1069: a set_exit_clients that leaves out a client on chain retires it for good (D483): only with each one named.
  if (method === 'set_exit_clients') await assertExitListKeeps(m, (callArgs as { clients?: unknown }).clients, args.list('retire-exit-client'), deps);
  const gas = BigInt(args.int('gas', 100, { min: 1, max: 250 })) * TGAS;
  const call = { method, args: callArgs, gas };
  const opts = ownerTxOptions(args);
  deps.log(`${describeOwnerCall(m, call, opts)} on ${m.signer}`);
  if (!args.flag('yes')) return void deps.log(OWNER_DRY_RUN_LINE);
  await assertTestnet(deps.rpc, m);
  const r = await sendOwnerCall(m, call, opts, deps);
  if (r.kind === 'executed') deps.log(`Done: ${JSON.stringify(r.value)}`);
  else if (r.kind === 'approved') deps.log(`Done: proposal #${r.proposalId} approved and executed.`);
  else deps.log(`Proposed #${r.proposalId}: waiting for ${r.needed - r.approvals.length} more approval(s).`);
}

/** The contract's limit on an issuer's iss values (contracts/hana-signer/src/issuers.rs MAX_ISS_VALUES). */
export const MAX_ISS_VALUES = 4;

/**
 * `issuer:iss <provider> --add <iss> | --remove <iss>` (D404): one `set_issuer(provider, iss_values)` owner call that
 * adds a value beside the ones on chain, or removes one, keeping the provider and its keys. Paths are
 * `scope#provider#sub#key_index` with the provider the contract finds from the token's `iss` (`iss_index`), so an
 * issuer moving to a new URL keeps every address as long as the new `iss` is added to the same provider first, and the
 * old one is removed only after no token carries it. `set_issuer` replaces the whole list, so this reads the list on
 * chain and sends it whole. Refused: an unknown provider, a 5th value, a value already there (nothing to do), removing
 * a value that isn't there or the last one, removing the `iss` the manifest's email issuer signs with, or one of
 * Google's.
 */
export async function issuerIssCmd(m: Manifest, provider: string, args: Args, deps: AdminOwnerDeps): Promise<void> {
  const add = args.str('add');
  const remove = args.str('remove');
  if ((add === undefined) === (remove === undefined)) throw new CliError('issuer:iss takes exactly one of --add <iss> or --remove <iss>');
  const value = (add ?? remove)!;
  if (!value || value.length > 256 || /\s/u.test(value)) throw new CliError('An iss value is 1-256 characters with no whitespace');
  if (provider === 'email' && add !== undefined) {
    let url: URL | null = null;
    try {
      url = new URL(add);
    } catch {
      // reported below
    }
    if (!url || url.protocol !== 'https:' || url.href !== add || !add.endsWith('/v1/email')) throw new CliError(`An email iss is the issuer's https URL + /v1/email (got ${add})`);
  }
  const current = normaliseIssuer(await deps.rpc.view<unknown>(m.signer, 'get_issuer', { provider }));
  if (!current) throw new CliError(`No issuer "${provider}" on ${m.signer}: create it with owner:call set_issuer first`);
  const now = current.iss_values;
  deps.log(`${provider} on ${m.signer}: iss ${now.map((v) => JSON.stringify(v)).join(', ')}`);
  let next: string[];
  if (add !== undefined) {
    if (now.includes(add)) return void deps.log(`${add} is already an iss of ${provider}: nothing to do.`);
    if (now.length >= MAX_ISS_VALUES) throw new CliError(`${provider} already has ${MAX_ISS_VALUES} iss values (the contract's limit): remove one first`);
    next = [...now, add];
    if (provider === 'email' && m.emailIssuer && m.emailIssuer.iss !== add) {
      deps.log(`Note: envs/${m.name}.json emailIssuer.iss is ${m.emailIssuer.iss}, not ${add}: the issuer signs with the manifest's iss after its next gen and deploy.`);
    }
  } else {
    if (!now.includes(remove!)) throw new CliError(`${remove} is not an iss of ${provider}`);
    if (now.length === 1) throw new CliError(`${remove} is ${provider}'s only iss: an issuer needs at least one`);
    if (provider === GOOGLE_PROVIDER) throw new CliError("Google's iss values are Google's tokens' own: never removed here");
    if (provider === 'email' && m.emailIssuer?.iss === remove) throw new CliError(`${remove} is envs/${m.name}.json emailIssuer.iss: the deployed issuer signs with it (deploy the new iss first)`);
    next = now.filter((v) => v !== remove);
  }
  const call: OwnerCall = { method: 'set_issuer', args: { provider, iss_values: next }, gas: BigInt(args.int('gas', 100, { min: 1, max: 250 })) * TGAS };
  const opts = ownerTxOptions(args);
  deps.log(`${describeOwnerCall(m, call, opts)} on ${m.signer}`);
  deps.log('Immediate once executed (no delay): the watchdog alerts governance_change for the issuer (acknowledge it).');
  if (!args.flag('yes')) return void deps.log(OWNER_DRY_RUN_LINE);
  await assertTestnet(deps.rpc, m);
  const r = await sendOwnerCall(m, call, opts, deps);
  if (r.kind === 'executed') deps.log(`Done: ${provider} iss ${next.map((v) => JSON.stringify(v)).join(', ')}.`);
  else if (r.kind === 'approved') deps.log(`Done: proposal #${r.proposalId} approved and executed; ${provider} iss ${next.map((v) => JSON.stringify(v)).join(', ')}.`);
  else deps.log(`Proposed #${r.proposalId}: waiting for ${r.needed - r.approvals.length} more approval(s).`);
}

/** The contract's limit on passkey address pairs (contracts/hana-signer/src/passkeys.rs MAX_PASSKEY_ORIGINS). */
export const MAX_PASSKEY_ORIGINS = 4;

export interface PasskeyPair {
  rpId: string;
  origin: string;
}
interface PasskeyConfigRead {
  origins: PasskeyPair[];
  pending: (PasskeyPair & { effectiveAtMs: number })[];
}

const samePair = (a: PasskeyPair, b: PasskeyPair): boolean => a.rpId === b.rpId && a.origin === b.origin;
const showPair = (p: PasskeyPair): string => `${p.rpId} ${p.origin}`;

/** `get_passkey_config`, read strictly (docs/contract-interface.md "Passkeys (v6)"); anything else is refused. */
function readPasskeyConfig(v: unknown): PasskeyConfigRead {
  const bad = (): never => {
    throw new CliError('get_passkey_config did not answer in the v6 shape: is the contract at layout v6?');
  };
  if (!v || typeof v !== 'object') return bad();
  const { origins, pending_origins: pending } = v as { origins?: unknown; pending_origins?: unknown };
  if (!Array.isArray(origins) || !Array.isArray(pending)) return bad();
  const inForce = origins.map((o) => (Array.isArray(o) && o.length === 2 && typeof o[0] === 'string' && typeof o[1] === 'string' ? { rpId: o[0], origin: o[1] } : bad()));
  const waiting = pending.map((p) => {
    const { rp_id: rpId, origin, effective_at_ms: effectiveAtMs } = (p ?? {}) as { rp_id?: unknown; origin?: unknown; effective_at_ms?: unknown };
    return typeof rpId === 'string' && typeof origin === 'string' && typeof effectiveAtMs === 'number' && Number.isSafeInteger(effectiveAtMs) ? { rpId, origin, effectiveAtMs } : bad();
  });
  return { origins: inForce, pending: waiting };
}

/** One `--add` or `--remove` value: `"<rp_id> <origin>"`, one argument, the two separated by one space. */
function pairArg(flag: string, value: string): PasskeyPair {
  const parts = value.split(' ');
  if (parts.length !== 2 || !parts[0] || !parts[1]) throw new CliError(`--${flag} takes one quoted value, "<rp_id> <origin>" (got ${JSON.stringify(value)})`);
  return { rpId: parts[0], origin: parts[1] };
}

/** Whether a pair is for this machine only: the passkey domain `localhost`, or a web address on it. */
export function isLocalhostPair(p: PasskeyPair): boolean {
  return p.rpId === 'localhost' || /^https?:\/\/(?:[^/]*\.)?localhost(?::\d+)?$/u.test(p.origin);
}

/**
 * Why a pair can't be added, or null. The contract's own rule is stricter and decides (`origin_shape_problem`,
 * passkeys.rs); this catches a mistyped value before a proposal is made for it.
 */
export function passkeyPairProblem(p: PasskeyPair): string | null {
  if (p.rpId !== 'localhost' && !/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(p.rpId)) return `${p.rpId} is not a passkey domain (a lowercase domain name, or localhost)`;
  const m = /^(https|http):\/\/([a-z0-9.-]+)(?::[1-9]\d{0,4})?$/u.exec(p.origin);
  if (!m) return `${p.origin} is not a web address of the form https://host[:port] (lowercase, no path)`;
  const host = m[2]!;
  if (m[1] === 'http' && host !== 'localhost') return `${p.origin}: http is for http://localhost only`;
  if (host !== p.rpId && !host.endsWith(`.${p.rpId}`)) return `${p.origin} is not on the passkey domain ${p.rpId} or a name under it`;
  return null;
}

export const PASSKEY_REMOVAL_LINE = 'A removal stops that address for every passkey user AT ONCE, and adding it back waits the governance delay: confirm it yourself before sending; on a council each voter checks it (docs/operations.md "Passkey addresses").';

/**
 * `passkey:origins [--add "<rp_id> <origin>"]… [--remove "<rp_id> <origin>"]…` (D1001, after the security review of
 * PR 292): the contract's passkey domains and web addresses, changed without retyping the list. `set_passkey_origins`
 * replaces the whole list, a pair left out stops at once, and adding it back waits the governance delay; so this reads
 * the list on chain (in force and waiting), applies only what the flags name, and sends the list whole, with the list
 * it read as `expected`: the contract refuses the call if the list is another one by the time it runs (a council
 * proposal runs after its votes). Nothing leaves the list unless a `--remove` names it exactly. With no flag it only shows the list. Refused: a `--remove` of a pair
 * that isn't there, an `--add` of one that is, the same pair in both, a fifth pair, a mistyped pair, and a
 * `localhost` pair on a mainnet env.
 */
/** The contract's refusal of a `set_passkey_origins` whose `expected` is not the list on chain (passkeys.rs). */
export const PASSKEY_LIST_CHANGED = 'The passkey addresses changed since they were read';

/**
 * `set_passkey_origins`'s `expected`: every pair read from `get_passkey_config`, in force and waiting, in the
 * contract's order (by passkey domain, then web address, as bytes: Rust's order for a pair of strings).
 */
export function passkeyExpectedList(pairs: readonly PasskeyPair[]): [string, string][] {
  const bytes = (a: string, b: string): number => Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
  return pairs.map((p): [string, string] => [p.rpId, p.origin]).sort((a, b) => bytes(a[0], b[0]) || bytes(a[1], b[1]));
}

export async function passkeyOriginsCmd(m: Manifest, args: Args, deps: AdminOwnerDeps): Promise<void> {
  const adds = args.list('add').map((v) => pairArg('add', v));
  const removes = args.list('remove').map((v) => pairArg('remove', v));
  const cfg = readPasskeyConfig(await deps.rpc.view<unknown>(m.signer, 'get_passkey_config', {}));
  const current: PasskeyPair[] = [...cfg.origins, ...cfg.pending.map(({ rpId, origin }) => ({ rpId, origin }))];
  const state = (p: PasskeyPair): string => {
    const waiting = cfg.pending.find((w) => samePair(w, p));
    return waiting ? `waiting until ${new Date(waiting.effectiveAtMs).toISOString()}` : 'in force';
  };
  deps.log(`Passkey addresses on ${m.signer}: ${current.length ? '' : 'none'}`);
  for (const p of current) deps.log(`  ${showPair(p)} (${state(p)})`);
  if (!adds.length && !removes.length) return;

  for (const [i, p] of [...adds, ...removes].entries()) {
    if ([...adds, ...removes].findIndex((q) => samePair(p, q)) !== i) throw new CliError(`${showPair(p)} is named twice`);
  }
  for (const p of removes) if (!current.some((c) => samePair(c, p))) throw new CliError(`${showPair(p)} is not in the list: nothing to remove (a --remove names a pair exactly as shown above)`);
  for (const p of adds) {
    if (current.some((c) => samePair(c, p))) throw new CliError(`${showPair(p)} is already in the list (${state(p)})`);
    const problem = passkeyPairProblem(p);
    if (problem) throw new CliError(problem);
    if (m.network !== 'testnet' && isLocalhostPair(p)) throw new CliError(`${showPair(p)} is a localhost pair: never on ${m.network} (any program on a user's machine can serve localhost)`);
  }
  const next = [...current.filter((c) => !removes.some((r) => samePair(r, c))), ...adds];
  if (next.length > MAX_PASSKEY_ORIGINS) throw new CliError(`That would be ${next.length} pairs: the contract takes at most ${MAX_PASSKEY_ORIGINS}`);
  // The whole point of the command: nothing is dropped that a --remove did not name.
  for (const c of current) if (!next.some((n) => samePair(n, c)) && !removes.some((r) => samePair(r, c))) throw new Error(`${showPair(c)} would be dropped without a --remove`);

  deps.log('The change:');
  for (const p of removes) deps.log(`  REMOVE ${showPair(p)} (${state(p)}): stops at once`);
  for (const p of adds) deps.log(`  ADD    ${showPair(p)}: counts only after the governance delay, from the block that executes this`);
  for (const p of current) if (!removes.some((r) => samePair(r, p))) deps.log(`  keep   ${showPair(p)} (${state(p)})`);
  if (removes.length) deps.log(PASSKEY_REMOVAL_LINE);
  // `expected`: the list as read, which the contract checks when the call runs. A council proposal runs after its
  // votes; if another change to the list ran in between, this one is refused whole instead of undoing it.
  const call: OwnerCall = { method: 'set_passkey_origins', args: { pairs: next.map((p) => [p.rpId, p.origin]), expected: passkeyExpectedList(current) }, gas: BigInt(args.int('gas', 100, { min: 1, max: 250 })) * TGAS };
  const opts = ownerTxOptions(args);
  deps.log(`${describeOwnerCall(m, call, opts)} on ${m.signer}`);
  if (!args.flag('yes')) return void deps.log(OWNER_DRY_RUN_LINE);
  await assertTestnet(deps.rpc, m);
  // Read again just before sending: a list that changed since it was shown (another operator's change executed) is
  // not overwritten from the old reading.
  const again = readPasskeyConfig(await deps.rpc.view<unknown>(m.signer, 'get_passkey_config', {}));
  const nowPairs: PasskeyPair[] = [...again.origins, ...again.pending];
  if (nowPairs.length !== current.length || !current.every((c) => nowPairs.some((n) => samePair(n, c)))) throw new CliError('The list on chain changed since it was read: nothing was sent. Run the command again.');
  const r = await sendOwnerCall(m, call, opts, deps);
  if (r.kind === 'executed') deps.log(`Done: ${next.length} pair(s) in the list.`);
  else if (r.kind === 'approved') deps.log(`Done: proposal #${r.proposalId} approved and executed; ${next.length} pair(s) in the list.`);
  else deps.log(`Proposed #${r.proposalId}: waiting for ${r.needed - r.approvals.length} more approval(s). If the list on chain changes before it executes, the contract refuses it ("${PASSKEY_LIST_CHANGED}") and changes nothing; that proposal has then failed: run this command again for a new one.`);
}

/** The contract's limit on exit clients (contracts/hana-signer/src/exit.rs MAX_EXIT_CLIENTS). */
export const MAX_EXIT_CLIENTS = 4;
/** Passport Home's passkey exit client: the only one the contract takes for `passkey` (exit.rs, PASSKEY_EXIT_AUD). */
export const PASSKEY_EXIT_CLIENT: [string, string] = ['passkey', 'hana-home'];

interface ExitClientsRead {
  inForce: [string, string][];
  pending: { client: [string, string]; effectiveAtMs: number }[];
}

/** `get_config`'s exit lists (contract v4 or later), read strictly; anything else is refused. */
function readExitClients(cfg: unknown): ExitClientsRead {
  const bad = (): never => {
    throw new CliError('get_config has no exit_clients and pending_exit_clients in the v4 shape: is the contract at layout v4 or later?');
  };
  if (!cfg || typeof cfg !== 'object') return bad();
  const { exit_clients: e, pending_exit_clients: p } = cfg as { exit_clients?: unknown; pending_exit_clients?: unknown };
  if (!Array.isArray(e) || !Array.isArray(p)) return bad();
  const inForce = e.map((c): [string, string] => (Array.isArray(c) && c.length === 2 && typeof c[0] === 'string' && typeof c[1] === 'string' ? [c[0], c[1]] : bad()));
  const pending = p.map((w) => {
    const { provider, aud, effective_at_ms: at } = (w ?? {}) as { provider?: unknown; aud?: unknown; effective_at_ms?: unknown };
    return typeof provider === 'string' && typeof aud === 'string' && typeof at === 'number' && Number.isSafeInteger(at) ? { client: [provider, aud] as [string, string], effectiveAtMs: at } : bad();
  });
  return { inForce, pending };
}

const sameClient = (a: readonly [string, string], b: readonly [string, string]): boolean => a[0] === b[0] && a[1] === b[1];
const showClient = (c: readonly [string, string]): string => `${c[0]} ${c[1]}`;

/**
 * D1069: refuses a `set_exit_clients(clients)` that would leave out an exit client on chain now (in force or waiting),
 * unless each such client is named in `retire` (`--retire-exit-client "<provider> <aud>"`, an emergency removal, D483:
 * immediate and for good). A `retire` naming a client the call keeps, or one not on chain, is refused too. Reads
 * `get_config` fresh.
 */
export async function assertExitListKeeps(m: Manifest, clients: unknown, retire: readonly string[], deps: Pick<AdminOwnerDeps, 'rpc' | 'log'>): Promise<void> {
  if (!Array.isArray(clients) || !clients.every((c): c is [string, string] => Array.isArray(c) && c.length === 2 && typeof c[0] === 'string' && typeof c[1] === 'string')) {
    throw new CliError('set_exit_clients needs {"clients": [["<provider>","<aud>"], …]}');
  }
  const named = retire.map((v) => {
    const parts = v.split(' ');
    if (parts.length !== 2 || !parts[0] || !parts[1]) throw new CliError(`--retire-exit-client takes one quoted value, "<provider> <aud>" (got ${JSON.stringify(v)})`);
    return [parts[0], parts[1]] as [string, string];
  });
  const read = readExitClients(await deps.rpc.view<unknown>(m.signer, 'get_config', {}));
  const current: [string, string][] = [...read.inForce, ...read.pending.map((w) => w.client)];
  const dropped = current.filter((c) => !clients.some((n) => sameClient(n, c)));
  for (const r of named) {
    if (!current.some((c) => sameClient(c, r))) throw new CliError(`--retire-exit-client ${showClient(r)} is not an exit client on chain now`);
    if (!dropped.some((c) => sameClient(c, r))) throw new CliError(`--retire-exit-client ${showClient(r)}: the call keeps it`);
  }
  const unnamed = dropped.filter((c) => !named.some((r) => sameClient(r, c)));
  if (unnamed.length) {
    throw new CliError(
      `This set_exit_clients leaves out ${unnamed.map(showClient).join(', ')}, on chain now: that retires ${unnamed.length === 1 ? 'it' : 'them'} for good (D483). The list may have changed since the call was written: write a new one (exit-clients:add), or, for an emergency removal, name each with --retire-exit-client "<provider> <aud>"`,
    );
  }
  for (const r of named) deps.log(`RETIRE ${showClient(r)}: removed at once and for good (D483).`);
}

/** The open council proposals that call `set_exit_clients` on the signer, with their client lists. */
async function openExitProposals(m: Manifest, deps: Pick<AdminOwnerDeps, 'rpc' | 'now'>): Promise<{ id: number; clients: unknown }[]> {
  if (m.ownerKind !== 'sputnik') return [];
  const dao = m.owner;
  const policy = await deps.rpc.view<SputnikPolicy>(dao, 'get_policy');
  const nowMs = deps.now?.() ?? Date.now();
  const out: { id: number; clients: unknown }[] = [];
  for (const p of await recentProposals(deps.rpc, dao, 100)) {
    if (!isOpen(p, policy, nowMs)) continue;
    for (const c of decodeFunctionCall(p.kind) ?? []) if (c.receiver === m.signer && c.method === 'set_exit_clients') out.push({ id: p.id, clients: (c.args as { clients?: unknown } | null)?.clients });
  }
  return out;
}

/** Why exit-clients:add can't confirm the deployed watchdog's pins. */
export const WATCHDOG_PINS_UNREAD =
  "Can't read the deployed watchdog's exit pins (its /status exit.pinned, with .secrets/<env>/watchdog-secrets.json's WATCHDOG_STATUS_TOKEN): nothing proposed. The watchdog must be deployed with the pin BEFORE the exit client goes on chain: an exit client it has not pinned pages critical, and in force makes it pause the contract";

/** The line every exit-clients:add prints: what dropping a client would do, and why the list is never typed. */
export const EXIT_CLIENT_RETIRE_LINE =
  'set_exit_clients replaces the whole list, and a client left out is retired for good (D483): this command keeps every client on chain, in force or waiting, and adds only the one named.';

/**
 * `exit-clients:add --provider <p> --aud <aud>` (D1069; for Passport Home's passkey client `passkey hana-home`, D1068):
 * one `set_exit_clients` owner call with the list read from `get_config` (in force and waiting) and the new client last.
 * Refused: a client already there, one not in the manifest's `watchdog.pinnedExitClients` (an exit client the deployed
 * watchdog has not pinned pages critical, and in force pauses the contract: pin it and deploy the watchdog first), a
 * fifth client, a `passkey` client other than `hana-home`, and a `passkey` client while no passkey address is in force
 * (the contract's "Unknown issuer"). Also refused (D1069): a client the DEPLOYED watchdog does not pin (its /status
 * `exit.pinned`, read through `deps.watchdogExitPins`; unreadable refuses too), and while another `set_exit_clients`
 * proposal is open on the council (each freezes the whole list). The list is read again just before sending; a change in
 * between sends nothing. `owner:vote` checks the list again at approval time (`assertExitListKeeps`).
 */
export async function exitClientsAddCmd(m: Manifest, args: Args, deps: AdminOwnerDeps): Promise<void> {
  const provider = args.required('provider');
  const aud = args.required('aud');
  if (!/^[a-z0-9_-]{1,32}$/u.test(provider) || !aud || aud.length > 256 || /\s/u.test(aud)) throw new CliError('--provider is a provider name (lowercase) and --aud an audience with no whitespace');
  const client: [string, string] = [provider, aud];
  if (provider === PASSKEY_EXIT_CLIENT[0] && aud !== PASSKEY_EXIT_CLIENT[1]) throw new CliError(`A passkey exit client must be ${showClient(PASSKEY_EXIT_CLIENT)} (the contract's rule: only Passport Home's reaches every scope)`);
  const pins = m.watchdog?.pinnedExitClients ?? [];
  if (!pins.some((p) => sameClient(p, client))) {
    throw new CliError(`${showClient(client)} is not in envs/${m.name}.json watchdog.pinnedExitClients: pin it there and deploy the watchdog first (an exit client the watchdog has not pinned pages critical, and in force pauses the contract)`);
  }
  // The DEPLOYED watchdog must pin it, not only this checkout's manifest (D1069): its /status `exit.pinned`.
  if (!deps.watchdogExitPins) throw new CliError(WATCHDOG_PINS_UNREAD);
  let deployed: [string, string][] | null;
  try {
    deployed = await deps.watchdogExitPins();
  } catch (err) {
    throw new CliError(`${WATCHDOG_PINS_UNREAD} (${(err as Error).message})`);
  }
  if (!deployed?.some((p) => sameClient(p, client))) {
    throw new CliError(`The deployed watchdog does not pin ${showClient(client)} (its /status exit.pinned: ${JSON.stringify(deployed)}). Deploy the watchdog from this manifest first (corepack pnpm --filter @hana-id/watchdog gen ${m.name}, then run deploy): an exit client it has not pinned pages critical, and in force makes it PAUSE THE CONTRACT`);
  }
  deps.log(`The deployed watchdog pins ${showClient(client)} (its /status).`);
  const read = readExitClients(await deps.rpc.view<unknown>(m.signer, 'get_config', {}));
  const current: [string, string][] = [...read.inForce, ...read.pending.map((w) => w.client)];
  const state = (c: readonly [string, string]): string => {
    const w = read.pending.find((x) => sameClient(x.client, c));
    return w ? `waiting until ${new Date(w.effectiveAtMs).toISOString()}` : 'in force';
  };
  deps.log(`Exit clients on ${m.signer}: ${current.length ? '' : 'none'}`);
  for (const c of current) deps.log(`  ${showClient(c)} (${state(c)})`);
  if (current.some((c) => sameClient(c, client))) return void deps.log(`${showClient(client)} is already an exit client (${state(client)}): nothing to do.`);
  for (const c of current) if (!pins.some((p) => sameClient(p, c))) deps.log(`Note: ${showClient(c)} is on chain but not in watchdog.pinnedExitClients (kept: this command never drops a client).`);
  const next = [...current, client];
  if (next.length > MAX_EXIT_CLIENTS) throw new CliError(`That would be ${next.length} exit clients: the contract takes at most ${MAX_EXIT_CLIENTS}`);
  if (provider === PASSKEY_EXIT_CLIENT[0]) {
    const pk = await deps.rpc.view<{ origins?: unknown }>(m.signer, 'get_passkey_config', {});
    if (!Array.isArray(pk?.origins) || pk.origins.length === 0) throw new CliError(`No passkey address is in force on ${m.signer} (get_passkey_config): the contract refuses a passkey exit client until one is ("Unknown issuer"). Add it first (passkey:origins --add) and wait the governance delay`);
  }
  // D1069: one set_exit_clients proposal at a time. Each freezes the whole list when it is made, so a second one (or a
  // stale one) approved later would retire what the other added. One with exactly this list may stay: sendOwnerCall
  // reuses an open proposal for the identical call rather than proposing it again.
  const open = await openExitProposals(m, deps);
  const other = open.filter((o) => JSON.stringify(o.clients) !== JSON.stringify(next));
  if (other.length) {
    throw new CliError(`Another set_exit_clients proposal is open (#${other.map((o) => o.id).join(', #')}): reject it first (owner:vote <id> --member <m> --reject --yes, by enough members) or let it expire. Two open lists would retire each other's clients`);
  }
  deps.log('The change:');
  deps.log(`  ADD    ${showClient(client)}: counts only after the governance delay, from the block that executes this`);
  for (const c of current) deps.log(`  keep   ${showClient(c)} (${state(c)})`);
  deps.log(EXIT_CLIENT_RETIRE_LINE);
  const call: OwnerCall = { method: 'set_exit_clients', args: { clients: next }, gas: BigInt(args.int('gas', 100, { min: 1, max: 250 })) * TGAS };
  const opts = ownerTxOptions(args);
  deps.log(`${describeOwnerCall(m, call, opts)} on ${m.signer}`);
  if (!args.flag('yes')) return void deps.log(OWNER_DRY_RUN_LINE);
  await assertTestnet(deps.rpc, m);
  const again = readExitClients(await deps.rpc.view<unknown>(m.signer, 'get_config', {}));
  const nowList: [string, string][] = [...again.inForce, ...again.pending.map((w) => w.client)];
  if (nowList.length !== current.length || !current.every((c) => nowList.some((n) => sameClient(n, c)))) throw new CliError('The exit clients on chain changed since they were read: nothing was sent. Run the command again.');
  const r = await sendOwnerCall(m, call, opts, deps);
  if (r.kind === 'executed') deps.log(`Done: ${next.length} exit client(s); ${showClient(client)} counts after the governance delay.`);
  else if (r.kind === 'approved') deps.log(`Done: proposal #${r.proposalId} approved and executed; ${showClient(client)} counts after the governance delay.`);
  else deps.log(`Proposed #${r.proposalId}: waiting for ${r.needed - r.approvals.length} more approval(s). It sends the whole list as read now: owner:vote refuses to approve it if the list on chain has changed by then (D1069).`);
}

/**
 * Why an owner `set_issuer_key` for the email issuer must not be sent, or null (batch 6 review M3). The watchdog cancels
 * (pending) or pauses on (active) any email key it hasn't pinned, so the key must be pinned for its signer in the
 * manifest's `watchdog.pinnedIssuerKeys.email` first (deployed: check the watchdog's `/status` `email.pinned`), its kid
 * must be its RFC 7638 thumbprint (Hana's issuer names keys so, D190), and it must be one of `emailIssuer.publicKeys`,
 * n and e included (the API checks email tokens against those).
 */
export function emailKeyProblem(m: Manifest, method: string, a: Record<string, unknown>): string | null {
  if (method !== 'set_issuer_key' || a.provider !== 'email') return null;
  const { kid, n, e, signer } = a;
  if (typeof kid !== 'string' || typeof n !== 'string' || typeof e !== 'string') return 'set_issuer_key for email needs kid, n and e (strings)';
  if (typeof signer !== 'string') return 'set_issuer_key for email needs its signer ("hana")';
  const pins = m.watchdog?.pinnedIssuerKeys?.email;
  if (!pins) return `envs/${m.name}.json has no watchdog.pinnedIssuerKeys.email: pin the key and redeploy the watchdog first (the watchdog cancels or pauses on an unpinned email key)`;
  if (!(pins.signers[signer] ?? []).includes(kid)) return `${kid} is not pinned for signer ${signer} in watchdog.pinnedIssuerKeys.email: pin it and redeploy the watchdog first`;
  let thumb: string;
  try {
    thumb = rsaJwkThumbprint({ n, e });
  } catch {
    return 'n and e must be base64url';
  }
  if (thumb !== kid) return `kid ${kid} is not the key's RFC 7638 thumbprint (${thumb})`;
  const published = m.emailIssuer?.publicKeys.find((k) => k.kid === kid);
  if (!published || published.n !== n || published.e !== e) return `${kid} is not in emailIssuer.publicKeys with these n and e (the API checks email tokens against those)`;
  return null;
}

export function describeProposal(p: DaoProposal, policy: SputnikPolicy, nowMs: number): string[] {
  const group = (policy.roles?.[0]?.kind as { Group?: string[] } | undefined)?.Group ?? [];
  const needed = votesNeeded(policy.default_vote_policy.threshold, group.length);
  const calls = decodeFunctionCall(p.kind);
  const change = decodeMemberChange(p.kind);
  const what = calls
    ? calls.map((c) => `${c.receiver}.${c.method}(${typeof c.args === 'string' ? c.args : JSON.stringify(c.args)})`).join(' + ')
    : change
      ? `${change.op === 'add' ? 'AddMemberToRole' : 'RemoveMemberFromRole'}(${change.member}, role ${change.role})`
      : JSON.stringify(p.kind);
  const rejecters = Object.entries(p.votes ?? {}).filter(([, v]) => v === 'Reject').map(([a]) => a);
  const expiresMs = Number((BigInt(p.submission_time) + BigInt(policy.proposal_period)) / 1_000_000n);
  const status = p.status === 'InProgress' && !isOpen(p, policy, nowMs) ? 'Expired (not finalized)' : p.status;
  return [
    `#${p.id} ${status}: ${what}`,
    `    by ${p.proposer}; approvals ${approvers(p).length}/${needed} (${approvers(p).join(', ') || 'none'})${rejecters.length ? `; rejections ${rejecters.length}/${needed} (${rejecters.join(', ')})` : ''}${p.status === 'InProgress' ? `; open until ${new Date(expiresMs).toISOString()}` : ''}`,
    `    "${p.description}"`,
  ];
}

export async function ownerVoteCmd(m: Manifest, idText: string, args: Args, deps: AdminOwnerDeps): Promise<void> {
  if (!/^\d{1,10}$/u.test(idText)) throw new CliError('owner:vote takes a proposal id');
  const id = Number(idText);
  const dao = councilDao(m);
  const member = args.required('member');
  const policy = await deps.rpc.view<SputnikPolicy>(dao, 'get_policy');
  const p = await deps.rpc.view<DaoProposal>(dao, 'get_proposal', { id });
  const nowMs = deps.now?.() ?? Date.now();
  for (const line of describeProposal(p, policy, nowMs)) deps.log(line);
  if (!isOpen(p, policy, nowMs)) throw new Error(`Proposal #${id} is not open for votes`);
  // A member votes once (the DAO refuses a second vote: ERR_ALREADY_VOTED).
  const prior = p.votes?.[member];
  if (prior === 'Approve') return void deps.log(`${member} already approved #${id}.`);
  if (prior) return void deps.log(`${member} already voted ${prior} on #${id}.`);
  const action = args.flag('reject') ? 'VoteReject' : 'VoteApprove';
  // D1069: an approval of a set_exit_clients proposal is checked against the exit list on chain NOW: the proposal froze
  // the list when it was made, the contract compares nothing, and a client it leaves out is retired for good (D483). A
  // rejection is always allowed.
  if (action === 'VoteApprove') {
    for (const c of decodeFunctionCall(p.kind) ?? []) {
      // A scope registered with its email client names its own id: once another scope took that id, the vote would only
      // fail, so it isn't cast and the proposal is to be rejected.
      if (c.receiver === m.signer && c.method === 'admin_register_scope') {
        const named = namedScopeId((c.args as { clients?: unknown } | null)?.clients);
        const next = named === null ? null : await nextScopeId(deps.rpc, m.signer);
        if (named !== next) throw new Error([staleScopeLine(named!, next!), ...rejectLines(m, dao, id, p, policy, member), RUN_REGISTER_AGAIN].join('\n'));
      }
      if (c.receiver === m.signer && c.method === 'set_exit_clients') await assertExitListKeeps(m, (c.args as { clients?: unknown } | null)?.clients, args.list('retire-exit-client'), deps);
    }
  }
  deps.log(`${action} #${id} on ${dao} by ${member}`);
  if (!args.flag('yes')) return void deps.log(OWNER_DRY_RUN_LINE);
  await assertTestnet(deps.rpc, m);
  const { status, logs } = await castVoteTx(m, dao, id, member, action, deps);
  // A scope registration's id, only for a proposal that is exactly the signer's admin_register_scope, from the signer's
  // own receipts, for the owners the proposal named.
  const call = decodeFunctionCall(p.kind);
  const reg = call?.length === 1 && call[0]!.receiver === m.signer && call[0]!.method === 'admin_register_scope' ? (call[0]!.args as { owners?: unknown }) : null;
  const scopeId = status === 'Approved' && reg && Array.isArray(reg.owners) ? registeredScopeId(logs, m.signer, reg.owners) : null;
  if (scopeId) deps.log(`Registered scope: ${scopeId}`);
  deps.log(
    status === 'Approved'
      ? `#${id} approved and executed.`
      : status === 'Failed'
        ? `#${id} reached the threshold but its call failed (status Failed).${reg && namedScopeId((reg as { clients?: unknown }).clients) ? ` Nothing was registered. ${RUN_REGISTER_AGAIN}` : ''}`
        : status === 'Rejected'
          ? `#${id} rejected: it will not execute (the proposer's bond is refunded).`
          : `#${id} is ${status}.`,
  );
}

/**
 * How to reject an open proposal: rejecting needs as many votes as approving, and a member who voted can't vote again. So
 * the commands of enough members who haven't, `member` first; or, with too few of them left, that it can be left alone.
 */
function rejectLines(m: Manifest, dao: string, id: number, p: DaoProposal, policy: SputnikPolicy, member: string): string[] {
  const group = (policy.roles[0]?.kind as { Group?: string[] } | undefined)?.Group ?? [];
  const votes = p.votes ?? {};
  const missing = votesNeeded(policy.default_vote_policy.threshold, group.length) - Object.values(votes).filter((v) => v === 'Reject').length;
  const free = [member, ...group.filter((a) => a !== member)].filter((a) => !votes[a]);
  if (free.length < missing) return ['Too few members are left to reject this proposal. Leave it: it can’t register anything.'];
  return [missing > 1 ? `Reject this proposal. It takes ${missing} members, one command each:` : 'Reject this proposal:', ...voteCommands(m, dao, id, free.slice(0, missing), 'VoteReject')];
}

export async function ownerProposalsCmd(m: Manifest, args: Args, deps: AdminOwnerDeps): Promise<void> {
  const dao = councilDao(m);
  const limit = args.int('limit', 20, { min: 1, max: 100 });
  const policy = await deps.rpc.view<SputnikPolicy>(dao, 'get_policy');
  const proposals = await recentProposals(deps.rpc, dao, limit);
  if (args.flag('json')) return void deps.log(JSON.stringify({ dao, policy, proposals: proposals.map((p) => ({ ...p, calls: decodeFunctionCall(p.kind) })) }, null, 2));
  if (!proposals.length) return void deps.log(`No proposals on ${dao}.`);
  for (const p of proposals) for (const line of describeProposal(p, policy, deps.now?.() ?? Date.now())) deps.log(line);
}

export interface GovernanceStatus {
  env: string;
  signer: string;
  owner: { account: string; kind: 'account' | 'sputnik' };
  observedAtMs: number;
  contract: { codeHash: string; stateVersion: number | null };
  config: ContractConfig | null;
  governance: GovernanceView | null;
  keyChanges: KeyChangeView[];
  activeKids: string[];
  signerKeys: { publicKey: string; permission: string; tracked: boolean }[];
  council: { dao: string; policy: SputnikPolicy | null; openProposals: DaoProposal[] } | null;
  /** Problems a monitor should show (each a sentence): untracked keys, full-access keys where none are allowed, … */
  findings: string[];
}

/** Collects the governance status (read-only views only). */
export async function governanceStatus(m: Manifest, deps: AdminOwnerDeps): Promise<GovernanceStatus> {
  const { rpc } = deps;
  const nowMs = deps.now?.() ?? Date.now();
  const account = await rpc.account(m.signer);
  const config = account ? await tryView<ContractConfig>(rpc, m.signer, 'get_config') : null;
  const governance = config ? await tryView<GovernanceView>(rpc, m.signer, 'get_governance') : null;
  const keyChanges = governance ? ((await tryView<KeyChangeView[]>(rpc, m.signer, 'get_key_changes')) ?? []) : [];
  const issuer = config ? normaliseIssuer(await tryView<unknown>(rpc, m.signer, 'get_issuer', { provider: GOOGLE_PROVIDER })) : null;
  const keys: AccessKeyListEntry[] = account ? await rpc.accessKeys(m.signer) : [];
  const tracked = new Set([...(governance?.updater_keys ?? []), ...(governance?.pending_updater_keys ?? [])]);
  const findings: string[] = [];
  if (!config) findings.push(`${m.signer} is not initialised.`);
  else if (!governance) findings.push(`${m.signer} runs the v1 (pre-governance) contract.`);
  for (const k of keys) {
    if (k.access_key.permission === 'FullAccess') {
      if (!signerFullAccessAllowed(m)) findings.push(`${m.signer} has a full-access key ${k.public_key} (none allowed on ${m.name}, D86).`);
    } else if (!tracked.has(k.public_key)) {
      findings.push(`${m.signer} has a function-call key the contract didn't install: ${k.public_key} (${describePermission(k.access_key.permission)}).`);
    } else {
      const st = checkFunctionKey(keys, k.public_key, m.signer, UPDATER_METHODS, UPDATER_ALLOWANCE_YOCTO);
      if (st.kind === 'mismatch') findings.push(`Updater key ${k.public_key} ${st.reason}.`);
    }
  }
  for (const k of governance?.updater_keys ?? []) if (!keys.some((e) => e.public_key === k)) findings.push(`updater_keys lists ${k}, which is not on ${m.signer}.`);
  if (config?.paused) findings.push(`${m.signer} is paused.`);
  if (config) {
    const num = (v: unknown) => (typeof v === 'number' ? v : undefined);
    for (const b of governanceDelayProblems(m, { issuerKeyDelayMs: num(config.issuer_key_delay_ms), governanceDelayMs: num(config.governance_delay_ms) }).blockers) findings.push(`On chain: ${b}`);
  }
  if (governance?.pending_upgrade) findings.push(`Upgrade ${governance.pending_upgrade.code_hash} pending, executable from ${new Date(governance.pending_upgrade.executable_at_ms).toISOString()}.`);
  if (governance?.pending_owner) findings.push(`Owner transfer to ${governance.pending_owner.owner} pending, acceptable from ${new Date(governance.pending_owner.acceptable_at_ms).toISOString()}.`);
  if (governance?.pending_withdrawal) findings.push(`Withdrawal of ${governance.pending_withdrawal.amount} yocto to ${governance.pending_withdrawal.receiver} pending.`);
  if (governance && !governance.watchdogs.length) findings.push('No watchdog: every key change waits governance_delay_ms.');
  else if (governance && !governance.watchdogs.some((w) => w.confirm_from_ms <= nowMs)) {
    const first = Math.min(...governance.watchdogs.map((w) => w.confirm_from_ms));
    findings.push(`No watchdog may confirm yet (the first from ${new Date(first).toISOString()}): every key change proposed until then waits governance_delay_ms.`);
  }
  for (const c of keyChanges) if (nowMs >= c.executable_at_ms) findings.push(`Key change #${c.id} (${c.op} ${c.provider}/${c.kid}) is due and not executed.`);
  // Google keys Google doesn't publish: an active one is the attack the delay exists to stop (tokens signed by it log
  // in; the watchdog pauses on it), a pending Add one the watchdog should cancel within one run. Fetched only when
  // there is a key to check.
  const pendingAdds = keyChanges.filter((c) => c.provider === GOOGLE_PROVIDER && c.op === 'Add');
  if (issuer?.kids.length || pendingAdds.length) {
    let published: Set<string> | null = null;
    try {
      published = new Set(usableKeys(await (deps.fetchJwks ?? fetchGoogleJwks)()).map((k) => k.kid));
    } catch (err) {
      findings.push(`Couldn't read Google's JWKS to check the google keys: ${(err as Error).message}.`);
    }
    if (published) {
      for (const kid of issuer?.kids ?? []) {
        if (!published.has(kid)) findings.push(`Active google key ${kid} is not in Google's JWKS: tokens signed by it log in. Pause, then remove it through the owner (docs/operations.md "Watchdog alerts").`);
      }
      for (const c of pendingAdds) if (!published.has(c.kid)) findings.push(`Key change #${c.id} adds google/${c.kid}, which Google doesn't publish: cancel it (owner or a watchdog).`);
    }
  }
  if (config && config.owner !== m.owner) findings.push(`The contract owner is ${String(config.owner)}, envs/${m.name}.json says ${m.owner}.`);

  let council: GovernanceStatus['council'] = null;
  if (m.council) {
    const dao = councilDao(m);
    const daoAccount = await rpc.account(dao);
    if (daoAccount) {
      const policy = await tryView<SputnikPolicy>(rpc, dao, 'get_policy');
      // The council must be exactly the manifest's, 2 of 3 for every kind (D81): a ChangePolicy, AddMember or
      // RemoveMember shows here (and in the watchdog's critical alerts).
      if (policy) for (const b of policyProblems(policy, m.council.members).blockers) findings.push(`The council DAO ${dao}: ${b}.`);
      else findings.push(`The council DAO ${dao} has no readable get_policy.`);
      const proposals = policy ? await recentProposals(rpc, dao) : [];
      council = { dao, policy, openProposals: policy ? proposals.filter((p) => isOpen(p, policy, nowMs)) : [] };
    } else {
      council = { dao, policy: null, openProposals: [] };
      findings.push(`The council DAO ${dao} does not exist yet (council-setup ${m.name}).`);
    }
  }
  return {
    env: m.name,
    signer: m.signer,
    owner: { account: m.owner, kind: m.ownerKind ?? 'account' },
    observedAtMs: nowMs,
    contract: { codeHash: account?.code_hash ?? '', stateVersion: governance?.state_version ?? (config ? 1 : null) },
    config,
    governance,
    keyChanges,
    activeKids: issuer?.kids ?? [],
    signerKeys: keys.map((k) => ({ publicKey: k.public_key, permission: describePermission(k.access_key.permission), tracked: tracked.has(k.public_key) })),
    council,
    findings,
  };
}

export async function governanceStatusCmd(m: Manifest, args: Args, deps: AdminOwnerDeps): Promise<void> {
  const s = await governanceStatus(m, deps);
  if (args.flag('json')) return void deps.log(JSON.stringify(s, null, 2));
  const iso = (ms: number) => new Date(ms).toISOString();
  deps.log(`${s.env}: ${s.signer} code ${s.contract.codeHash} (state v${s.contract.stateVersion ?? '-'}); owner ${s.owner.account} (${s.owner.kind})`);
  if (s.config) {
    deps.log(`  delays: issuer key ${String(s.config.issuer_key_delay_ms ?? '-')} ms, governance ${String(s.config.governance_delay_ms ?? '-')} ms, change ${String(s.config.change_delay_ms ?? '-')} ms; paused ${String(s.config.paused ?? false)}`);
  }
  if (s.governance) {
    deps.log(`  watchdogs: ${s.governance.watchdogs.map((w) => `${w.account_id} (confirms from ${iso(w.confirm_from_ms)})`).join(', ') || 'none'}`);
    deps.log(`  updater keys: ${s.governance.updater_keys.join(', ') || 'none'}`);
  }
  deps.log(`  active kids: ${s.activeKids.join(', ') || 'none'}`);
  for (const c of s.keyChanges) deps.log(`  pending #${c.id} ${c.op} ${c.provider}/${c.kid} by ${c.by}, executable from ${iso(c.executable_at_ms)}`);
  for (const k of s.signerKeys) deps.log(`  signer key ${k.publicKey}: ${k.permission}${k.tracked ? ' (updater key)' : ''}`);
  if (s.council) {
    deps.log(`  council ${s.council.dao}: ${s.council.openProposals.length} open proposal(s)`);
    if (s.council.policy) for (const p of s.council.openProposals) for (const line of describeProposal(p, s.council.policy, s.observedAtMs)) deps.log(`    ${line}`);
  }
  deps.log(s.findings.length ? `Findings:\n${s.findings.map((f) => `  ! ${f}`).join('\n')}` : 'No findings.');
}
