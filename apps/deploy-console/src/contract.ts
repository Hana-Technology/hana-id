// The contract and its council, read from the chain by the contract-upgrade steps' own code (readChain, chainProblems,
// nextStep; deploy:all's contractState): public NEAR RPC views only, through an RPC that refuses to send. The live code
// hash and layout version, a pending upgrade and when it can be executed, the council's open proposals and who voted,
// and where an upgrade stands with the next command (the one contract:prepare would print).
import type { Manifest } from '@hana-id/env';
import { contractState } from '@hana-id/scripts/lib/deploy-all.ts';
import { type ChainState, EXECUTE_MARGIN_MS, type UpgradeRecord, type UpgradeRpc, type VerifiedRecord, chainProblems, envProblem, nextStep, readChain, recordFile, recordProblem, verifiedFile, verifiedProblem } from '@hana-id/scripts/lib/contract-upgrade.ts';
import type { GitRun } from '@hana-id/scripts/lib/deploy-env.ts';
import { NearRpc } from '@hana-id/scripts/lib/near.ts';
import { redact } from '@hana-id/scripts/lib/run-record.ts';
import { readSecretJson } from '@hana-id/scripts/lib/secrets.ts';
import { type DaoProposal, type SputnikPolicy, approvers, councilGroup, decodeFunctionCall, decodeMemberChange, isOpen, readPin, readPolicyTemplate, votesNeeded } from '@hana-id/scripts/lib/sputnik.ts';

export interface ProposalView {
  id: number;
  /** What it does, in one line: each call's method on its account, or the member change. */
  what: string;
  proposer: string;
  approvals: string[];
  rejections: string[];
  needed: number;
  /** When it stops taking votes (ms), or null. */
  openUntilMs: number | null;
  /** It proposes an upgrade of the signer (propose_upgrade), and to which code. */
  upgradeTo: string | null;
}

export interface ContractView {
  env: string;
  signer: string;
  dao: string | null;
  members: string[];
  readAt: string;
  /** The chain's latest final block time (ms): the clock the contract's delays run on. */
  blockMs: number | null;
  /** Why nothing could be read (not a council env, the RPC failed), or null. */
  problem: string | null;
  live: { codeHash: string | null; layout: number | null; codeBytes: number | null };
  /** The governance delay (ms). */
  delayMs: number | null;
  pending: { codeHash: string; proposedAtMs: number; executableAtMs: number; readyAtMs: number } | null;
  /** The build an upgrade is under way for, and where it was found; null: none under way. */
  build: { codeHash: string; from: 'pending' | 'proposal' | 'prepared' | 'executed' } | null;
  /** nextStep's lines for that build (the next command). */
  next: string[];
  proposals: ProposalView[];
  /** What would stop every contract step (chainProblems). */
  findings: string[];
  /**
   * deploy:all's contract line for the next deploy: contractState at origin/develop (what deploy:all deploys; HEAD
   * when there is no such ref): unchanged since the tag below it, or changed and verified, or blocked.
   */
  source: { line: string; blocked: boolean; /** Why it would refuse (deploy:all's refusal, redacted), or null. */ why: string | null; /** A test-only question the panel leaves to the deploy's cargo check (NEEDS_CARGO). */ needsCargo: boolean; at: 'origin/develop' | 'HEAD' } | null;
}

export interface ContractDeps {
  git: GitRun;
  rpc?: (url: string) => UpgradeRpc;
  /** contract:prepare's record and contract:verify's noted pass (no secret in either). */
  readRecord?: (file: string) => unknown;
  sputnikCodeHash?: string;
  sputnikPolicy?: SputnikPolicy;
  now?: () => number;
}

/** An RPC that can only read: its sendTx throws, so nothing here can sign or send. */
export function readOnlyRpc(rpc: UpgradeRpc): UpgradeRpc {
  return {
    chainId: () => rpc.chainId(),
    account: (a) => rpc.account(a),
    accessKeys: (a) => rpc.accessKeys(a),
    view: (a, m, args) => rpc.view(a, m, args),
    codeSize: (a) => rpc.codeSize(a),
    blockTimeMs: () => rpc.blockTimeMs(),
    sendTx: () => Promise.reject(new Error('the deploy console sends nothing')),
  } as UpgradeRpc;
}

const tryRead = (f: () => unknown): unknown => {
  try {
    return f();
  } catch {
    return undefined;
  }
};

function proposalView(m: Manifest, p: DaoProposal, policy: SputnikPolicy): ProposalView {
  const group = councilGroup(policy) ?? [];
  const calls = decodeFunctionCall(p.kind);
  const change = decodeMemberChange(p.kind);
  const what = calls ? calls.map((c) => `${c.method} on ${c.receiver}`).join(' + ') : change ? `${change.op === 'add' ? 'add' : 'remove'} ${change.member} (${change.role})` : Object.keys((p.kind as object) ?? {})[0] ?? 'unknown';
  const up = calls?.length === 1 && calls[0]!.receiver === m.signer && calls[0]!.method === 'propose_upgrade' ? (calls[0]!.args as { code_hash?: unknown } | null)?.code_hash : undefined;
  let openUntilMs: number | null = null;
  try {
    openUntilMs = Number((BigInt(p.submission_time) + BigInt(policy.proposal_period)) / 1_000_000n);
  } catch {
    openUntilMs = null;
  }
  return {
    id: p.id,
    what: redact(what).slice(0, 200),
    proposer: p.proposer,
    approvals: approvers(p),
    rejections: Object.entries(p.votes ?? {}).filter(([, v]) => v === 'Reject').map(([a]) => a),
    needed: votesNeeded(policy.default_vote_policy.threshold, group.length || 3),
    openUntilMs,
    upgradeTo: typeof up === 'string' ? up : null,
  };
}

/** Reads the contract and council of the env (views only). */
export async function readContract(m: Manifest, deps: ContractDeps): Promise<ContractView> {
  const now = deps.now ?? Date.now;
  const base: ContractView = {
    env: m.name,
    signer: m.signer,
    dao: m.council?.dao ?? null,
    members: m.council?.members ?? [],
    readAt: new Date(now()).toISOString(),
    blockMs: null,
    problem: null,
    live: { codeHash: null, layout: null, codeBytes: null },
    delayMs: null,
    pending: null,
    build: null,
    next: [],
    proposals: [],
    findings: [],
    source: null,
  };
  const why = envProblem(m);
  if (why) return { ...base, problem: why };
  const rpc = readOnlyRpc((deps.rpc ?? ((u: string) => new NearRpc(u)))(m.rpc));
  let s: ChainState;
  try {
    s = await readChain(m, rpc);
  } catch (e) {
    return { ...base, problem: redact((e as Error).message).slice(0, 300) };
  }
  const findings = chainProblems(m, s, { sputnikCodeHash: deps.sputnikCodeHash ?? readPin().code_hash, sputnikPolicy: deps.sputnikPolicy ?? readPolicyTemplate() });
  const live = { codeHash: s.signer?.code_hash ?? null, layout: s.gov?.state_version ?? null, codeBytes: s.codeBytes };
  const p = s.gov?.pending_upgrade ?? null;
  const pending = p ? { codeHash: p.code_hash, proposedAtMs: p.proposed_at_ms, executableAtMs: p.executable_at_ms, readyAtMs: p.executable_at_ms + EXECUTE_MARGIN_MS } : null;
  const proposals = s.policy ? s.proposals.filter((x) => isOpen(x, s.policy!, s.blockMs)).map((x) => proposalView(m, x, s.policy!)) : [];
  const readRecord = deps.readRecord ?? ((f: string) => readSecretJson(f));
  const record = tryRead(() => readRecord(recordFile(m.name)));
  const prepared = recordProblem(record, { env: m.name, now: now() }) === null ? (record as UpgradeRecord) : null;
  const verified = tryRead(() => readRecord(verifiedFile(m.name))) as Partial<VerifiedRecord> | undefined;
  // The hint below trusts a noted pass only as deploy:all would: its format, this env's signer and network (PR 530's
  // re-check, L6). A v1 pass, or one for another signer or network, counts as none: verify is next.
  const noted = verified && typeof verified === 'object' && verifiedProblem(verified, { env: m.name, source: typeof verified.source === 'string' ? verified.source : '', signer: m.signer, chainId: m.network }) === null ? verified : null;

  // The build an upgrade is under way for: the one waiting on the contract, else the newest open upgrade proposal,
  // else the one contract:prepare built (not proposed yet); a prepared build the signer already runs whose
  // contract:verify is not noted is "executed" (verify is next).
  const proposed = [...proposals].reverse().find((x) => x.upgradeTo);
  let build: ContractView['build'] = null;
  if (pending) build = { codeHash: pending.codeHash, from: 'pending' };
  else if (proposed?.upgradeTo) build = { codeHash: proposed.upgradeTo, from: 'proposal' };
  else if (prepared && prepared.wasm.codeHash !== live.codeHash) build = { codeHash: prepared.wasm.codeHash, from: 'prepared' };
  else if (prepared && prepared.wasm.codeHash === live.codeHash && noted?.codeHash !== live.codeHash) build = { codeHash: prepared.wasm.codeHash, from: 'executed' };
  const next = build && m.council ? nextStep(m, s, build.codeHash).map(redact) : [];

  let source: ContractView['source'] = null;
  const develop = deps.git(['rev-parse', '--verify', '--quiet', 'refs/remotes/origin/develop^{commit}']);
  const head = develop.status === 0 ? develop : deps.git(['rev-parse', '--verify', 'HEAD']);
  if (head.status === 0) {
    try {
      // Never a cargo check here (PR 530's review, M2): a test-only question says NEEDS_CARGO, and deploy:all answers it.
      // The live hash is the gate's only from the manifest's network, as deploy:all's own read (L2).
      const liveHash = async () => {
        if (s.chainId !== m.network) throw new Error(`${m.rpc} says it is "${s.chainId}", not ${m.network}`);
        return live.codeHash;
      };
      const st = await contractState({ git: deps.git, env: m.name, head: head.stdout.trim(), verified, contractAfter: false, liveCodeHash: liveHash, signer: m.signer, chainId: m.network, cargo: false });
      source = { line: redact(st.line), blocked: st.blocked !== null, why: st.blocked === null ? null : redact(st.blocked), needsCargo: st.needsCargo === true, at: develop.status === 0 ? 'origin/develop' : 'HEAD' };
    } catch {
      source = null;
    }
  }
  return { ...base, blockMs: s.blockMs, live, delayMs: typeof s.config?.governance_delay_ms === 'number' ? s.config.governance_delay_ms : null, pending, build, next, proposals, findings: findings.map(redact), source };
}
