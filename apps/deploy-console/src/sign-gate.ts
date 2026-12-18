// The console's own sandbox gate for the steps that sign (Propose, Approve, Execute). It is kept here, in the console's
// code, so it holds even if the contract-upgrade library's checks change. It runs on a person's press, before the
// library's step starts, and so before any key path is touched; the transaction checks run again just before the send.
// Each check alone keeps signing off mainnet:
//
//   - the env name is `sandbox*` and the manifest's own name is that env (a renamed copy is refused);
//   - envs/<env>.json is the committed one (HEAD's): a changed manifest could name another env's accounts;
//   - envs/<env>.json says `network: "testnet"` (read before the schema, then again after it);
//   - the contract is owned by its council (`ownerKind: "sputnik"`, owner = the council DAO);
//   - every account the manifest names for these steps ends `.testnet`, and the manifest has a second NEAR provider
//     (`rpcFallback`: the approval reads the proposal on both, and an unclear send is checked on both);
//   - each NEAR provider says it is testnet (`chainId`), before the step and again just before the send;
//   - the transaction: one call of the step's method, signed by a council member (Propose, Approve) or the relayer
//     (Execute), to the council DAO or the signer, every account in it ending `.testnet`, and no deposit but Propose's
//     bond, which must be the pinned policy's (contracts/sputnik/policy.json).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Manifest, repoRoot } from '@hana-id/env';
import { readPolicyTemplate } from '@hana-id/scripts/lib/sputnik.ts';
import type { TxPlan } from '@hana-id/scripts/lib/tx-plan.ts';
import { consoleManifest } from './envs.ts';

/** What the page is told when the gate refuses (the reason goes to the console's terminal). */
export const SANDBOX_ONLY = 'Sandbox envs only.';
/** What the page is told when the console was started without `--sign`. */
export const SIGN_OFF = 'Signing is off. Start with `--sign`.';

/** The env names the console signs for. */
export const SANDBOX_ENV = /^sandbox(?:-[a-z0-9]+)*$/u;

/** A named NEAR testnet account (lowercase parts joined by `-` or `_`, dot-separated, ending `.testnet`). */
const TESTNET_ACCOUNT = /^(?:(?:[a-z0-9]+[-_])*[a-z0-9]+\.)+testnet$/u;
export const isTestnetAccount = (v: unknown): boolean => typeof v === 'string' && v.length <= 64 && TESTNET_ACCOUNT.test(v);

/** Anything that reads as a NEAR named account (has a dot): checked to be a testnet one. */
const ACCOUNT_LIKE = /^(?:(?:[a-z0-9]+[-_])*[a-z0-9]+\.)+(?:[a-z0-9]+[-_])*[a-z0-9]+$/u;

/** The step the gate is asked about. */
export type SignStep = 'propose' | 'approve' | 'execute';

/** The one method each step calls. */
export const STEP_METHOD: Readonly<Record<SignStep, string>> = { propose: 'add_proposal', approve: 'act_proposal', execute: 'execute_upgrade' };

function manifestText(env: string): string | null {
  try {
    return readFileSync(join(repoRoot, 'envs', `${env}.json`), 'utf8');
  } catch {
    return null;
  }
}

/** HEAD's envs/<env>.json (git show), or null when git has none. */
export function committedManifestText(env: string): string | null {
  try {
    return execFileSync('git', ['show', `HEAD:envs/${env}.json`], { cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 4 * 1024 * 1024 });
  } catch {
    return null;
  }
}

/** Why the manifest read is not the committed one, or null: signing uses the committed manifest only. */
export function committedProblem(env: string, text: string, committed: (env: string) => string | null = committedManifestText): string | null {
  const head = committed(env);
  if (head === null) return `envs/${env}.json is not committed (git show HEAD:envs/${env}.json): signing uses the committed manifest only`;
  if (head !== text) return `envs/${env}.json has changes not committed (git diff envs/${env}.json): signing uses the committed manifest only`;
  return null;
}

/**
 * The env's manifest (and its text) when the console may sign for it, or why not. Reads envs/<env>.json only: no
 * key, no chain.
 */
export function signGate(env: string, readText: (env: string) => string | null = manifestText): { m: Manifest; text: string } | { why: string } {
  if (typeof env !== 'string' || !SANDBOX_ENV.test(env)) return { why: `${String(env).slice(0, 60)} is not a sandbox env` };
  const text = readText(env);
  if (text === null) return { why: `envs/${env}.json does not exist` };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { why: `envs/${env}.json is not JSON` };
  }
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  // Read before the schema: a mainnet file is refused whatever else it says.
  if (r.network !== 'testnet') return { why: `envs/${env}.json is not testnet` };
  if (r.name !== env) return { why: `envs/${env}.json names itself ${JSON.stringify(r.name).slice(0, 60)}, not ${env}` };
  // Read before the schema too: the approval and the unclear-send check read both providers.
  if (typeof r.rpcFallback !== 'string' || r.rpcFallback === '') return { why: `envs/${env}.json has no rpcFallback (a second NEAR provider)` };
  const got = consoleManifest(env, () => text);
  if ('why' in got) return got;
  const m = got.m;
  if (m.network !== 'testnet' || m.name !== env || !SANDBOX_ENV.test(m.name)) return { why: `envs/${env}.json is not a testnet sandbox env` };
  if (m.ownerKind !== 'sputnik' || !m.council || m.owner !== m.council.dao) return { why: `${env}'s contract is not owned by its council DAO` };
  const accounts = [m.signer, m.relayer, m.owner, m.council.dao, ...m.council.members];
  const bad = accounts.find((a) => !isTestnetAccount(a));
  if (bad !== undefined) return { why: `envs/${env}.json names ${String(bad).slice(0, 80)}, not a .testnet account` };
  if (!m.rpcFallback || m.rpcFallback === m.rpc) return { why: `envs/${env}.json has no rpcFallback (a second NEAR provider) other than its rpc` };
  return { m, text };
}

/** Why the providers can't be signed through, or null: each must say it is testnet. */
export async function chainGate(rpcs: readonly { url: string; chainId: () => Promise<string> }[]): Promise<string | null> {
  for (const r of rpcs) {
    let id: string;
    try {
      id = await r.chainId();
    } catch (e) {
      return `could not read ${r.url}'s chain id: ${(e as Error).message.slice(0, 200)}`;
    }
    if (id !== 'testnet') return `${r.url} says it is "${String(id).slice(0, 40)}", not testnet`;
  }
  return null;
}

/** Every string in a JSON value (keys too). */
function strings(v: unknown, out: string[] = []): string[] {
  if (typeof v === 'string') out.push(v);
  else if (Array.isArray(v)) for (const x of v) strings(x, out);
  else if (v && typeof v === 'object') {
    for (const [k, x] of Object.entries(v)) {
      out.push(k);
      strings(x, out);
    }
  }
  return out;
}

/** Strings that are base64 JSON (a proposal's call args): decoded, so the accounts in them are checked too. */
function decoded(s: string): unknown {
  if (s.length < 8 || !/^[A-Za-z0-9+/]+={0,2}$/u.test(s)) return undefined;
  try {
    return JSON.parse(Buffer.from(s, 'base64').toString('utf8'));
  } catch {
    return undefined;
  }
}

/** Why the transaction can't be signed by the console, or null. `bond`: Propose's deposit (default: the pinned policy's). */
export function txGate(step: SignStep, m: Manifest, tx: TxPlan, o: { bond?: string } = {}): string | null {
  if (!m.council) return `${m.name} has no council`;
  const signers = step === 'execute' ? [m.relayer] : m.council.members;
  const receiver = step === 'execute' ? m.signer : m.council.dao;
  if (!isTestnetAccount(tx.signer) || !signers.includes(tx.signer)) return `the transaction's signer ${String(tx.signer).slice(0, 80)} is not ${step === 'execute' ? 'the relayer' : 'a council member'} of ${m.name}`;
  if (!isTestnetAccount(tx.receiver) || tx.receiver !== receiver) return `the transaction goes to ${String(tx.receiver).slice(0, 80)}, not ${receiver}`;
  if (typeof tx.publicKey !== 'string' || !/^(ed25519|secp256k1):[1-9A-HJ-NP-Za-km-z]+$/u.test(tx.publicKey)) return 'the transaction names no public key';
  if (tx.actions.length !== 1) return `the transaction has ${tx.actions.length} actions, not one`;
  const a = tx.actions[0]!;
  if (a.method !== STEP_METHOD[step]) return `the transaction calls ${String(a.method).slice(0, 60)}, not ${STEP_METHOD[step]}`;
  if (step !== 'propose' && a.deposit !== '0') return `the transaction attaches a deposit of ${String(a.deposit).slice(0, 40)} yocto`;
  if (step === 'propose') {
    const bond = o.bond ?? readPolicyTemplate().proposal_bond;
    if (a.deposit !== bond) return `the transaction attaches ${String(a.deposit).slice(0, 40)} yocto, not the council's bond of ${bond} (contracts/sputnik/policy.json)`;
  }
  if ('args' in a) {
    let args: unknown;
    try {
      args = JSON.parse(a.args);
    } catch {
      return 'the transaction\'s arguments are not JSON';
    }
    const all = strings(args);
    for (const s of [...all]) {
      const inner = decoded(s);
      if (inner !== undefined) all.push(...strings(inner));
    }
    const other = all.find((s) => ACCOUNT_LIKE.test(s) && !isTestnetAccount(s));
    if (other !== undefined) return `the transaction's arguments name ${other.slice(0, 80)}, not a .testnet account`;
  } else if (step !== 'execute') return `the transaction's ${a.method} takes code, which only Execute sends`;
  return null;
}
