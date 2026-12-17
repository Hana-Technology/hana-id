// The contract and council (D1086): contract-upgrade's readChain and nextStep on a simulated chain, views only.
import { loadEnv } from '@hana-id/env';
import { UPGRADE_RECORD_FORMAT, type UpgradeRpc, recordFile, verifiedFile } from '@hana-id/scripts/lib/contract-upgrade.ts';
import type { GitRun } from '@hana-id/scripts/lib/deploy-env.ts';
import { gitIn } from '@hana-id/scripts/verify-stamp.mjs';
import { repoRoot } from '@hana-id/env';
import { descriptionPrefix } from '@hana-id/scripts/lib/owner-tx.ts';
import { PROPOSAL_CALL_GAS, type DaoProposal, councilPolicy, functionCallKind, readPin, readPolicyTemplate } from '@hana-id/scripts/lib/sputnik.ts';
import { describe, expect, it } from 'vitest';
import { readContract, readOnlyRpc } from '../src/contract.ts';

const m = loadEnv('sandbox-dev');
const council = m.council!;
const [A, B] = council.members as [string, string, string];
const LIVE = 'HFWuVq9Jb27GXgW22ZAFgtTHRNeWjkyreBv3VcsxapE';
const NEW = 'Gf8V8qkzZf5ahN3xBwqTbqGBk3VpuWqz4jUvxdmKsBM1';
const BLOCK = Date.parse('2026-12-16T06:00:00Z');
const policy = councilPolicy(council.members, readPolicyTemplate());
const noGit: GitRun = () => ({ status: 1, stdout: '' });

const upgradeProposal = (id: number, votes: Record<string, string>): DaoProposal => ({
  id,
  proposer: A,
  description: `${descriptionPrefix(m)}propose_upgrade on ${m.signer}`,
  kind: functionCallKind(m.signer, 'propose_upgrade', { code_hash: NEW }, PROPOSAL_CALL_GAS),
  status: 'InProgress',
  votes,
  submission_time: String(BigInt(BLOCK - 60_000) * 1_000_000n),
});

interface Chain {
  pending?: { code_hash: string; proposed_at_ms: number; executable_at_ms: number } | null;
  proposals?: DaoProposal[];
  fail?: string;
}

/** A simulated chain: every read the steps make; a send fails the test. */
function chain(c: Chain = {}): { rpc: UpgradeRpc; sent: number } {
  const state = { sent: 0 };
  const rpc = {
    chainId: async () => {
      if (c.fail) throw new Error(c.fail);
      return 'testnet';
    },
    blockTimeMs: async () => BLOCK,
    account: async (a: string) => (a === m.signer ? { amount: '10000000000000000000000000', locked: '0', code_hash: LIVE, storage_usage: 800_000 } : a === council.dao ? { amount: '1', locked: '0', code_hash: readPin().code_hash, storage_usage: 1 } : null),
    codeSize: async () => 724_329,
    accessKeys: async () => [],
    view: async (a: string, method: string) => {
      if (a === m.signer && method === 'get_config') return { owner: council.dao, governance_delay_ms: 60_000, sponsors: [m.relayer] };
      if (a === m.signer && method === 'get_governance') return { state_version: 7, watchdogs: [], keys_slow_until_ms: 0, updater_keys: [], pending_upgrade: c.pending ?? null, pending_owner: null, pending_withdrawal: null };
      if (a === council.dao && method === 'get_policy') return policy;
      if (a === council.dao && method === 'get_last_proposal_id') return (c.proposals ?? []).length;
      if (a === council.dao && method === 'get_proposals') return c.proposals ?? [];
      throw new Error(`unexpected view ${a}.${method}`);
    },
    sendTx: async () => {
      state.sent++;
      throw new Error('sent');
    },
  } as unknown as UpgradeRpc;
  return {
    rpc,
    get sent() {
      return state.sent;
    },
  };
}

const record = (codeHash: string) => ({ format: UPGRADE_RECORD_FORMAT, env: m.name, commit: 'a'.repeat(40), preparedAt: new Date(BLOCK - 3_600_000).toISOString(), wasm: { path: '/x/hana_signer.wasm', bytes: 700_000, codeHash }, stateVersionAfter: 7, before: { codeHash: LIVE, stateVersion: 7, unrecordedWallets: null } });

describe('readContract', () => {
  it('nothing under way: the live code and layout, the delay, no build, no next step, no finding', async () => {
    const c = chain();
    const v = await readContract(m, { git: noGit, rpc: () => c.rpc, readRecord: () => undefined, now: () => BLOCK });
    expect(v).toMatchObject({ problem: null, live: { codeHash: LIVE, layout: 7, codeBytes: 724_329 }, delayMs: 60_000, blockMs: BLOCK, pending: null, build: null, next: [], proposals: [], findings: [] });
    expect(v.members).toEqual(council.members);
    expect(c.sent).toBe(0);
  });

  it('an open upgrade proposal with one vote: who voted, how many are needed, until when, and the approve command', async () => {
    const c = chain({ proposals: [upgradeProposal(5, { [A]: 'Approve' })] });
    const v = await readContract(m, { git: noGit, rpc: () => c.rpc, readRecord: () => undefined, now: () => BLOCK });
    expect(v.build).toEqual({ codeHash: NEW, from: 'proposal' });
    expect(v.proposals).toEqual([{ id: 5, what: `propose_upgrade on ${m.signer}`, proposer: A, approvals: [A], rejections: [], needed: 2, openUntilMs: BLOCK - 60_000 + Number(BigInt(policy.proposal_period) / 1_000_000n), upgradeTo: NEW }]);
    expect(v.next.join('\n')).toContain(`corepack pnpm contract:approve sandbox-dev --proposal 5 --member <your council account: ${council.members.filter((x) => x !== A).join(' or ')}>`);
    expect(c.sent).toBe(0);
  });

  it('a pending upgrade: when it can be executed (with the margin), and the execute command', async () => {
    const c = chain({ pending: { code_hash: NEW, proposed_at_ms: BLOCK - 10_000, executable_at_ms: BLOCK + 50_000 } });
    const v = await readContract(m, { git: noGit, rpc: () => c.rpc, readRecord: () => undefined, now: () => BLOCK });
    expect(v.build).toEqual({ codeHash: NEW, from: 'pending' });
    expect(v.pending).toEqual({ codeHash: NEW, proposedAtMs: BLOCK - 10_000, executableAtMs: BLOCK + 50_000, readyAtMs: BLOCK + 55_000 });
    expect(v.next.join('\n')).toContain('corepack pnpm contract:execute sandbox-dev');
  });

  it('a build contract:prepare made, not proposed: propose next; the signer already running it: verify next', async () => {
    const reads: string[] = [];
    const readRecord = (codeHash: string) => (f: string) => {
      reads.push(f);
      return f === recordFile(m.name) ? record(codeHash) : undefined;
    };
    const prepared = await readContract(m, { git: noGit, rpc: () => chain().rpc, readRecord: readRecord(NEW), now: () => BLOCK });
    expect(prepared.build).toEqual({ codeHash: NEW, from: 'prepared' });
    expect(prepared.next.join('\n')).toContain('corepack pnpm contract:propose sandbox-dev --member');
    const executed = await readContract(m, { git: noGit, rpc: () => chain().rpc, readRecord: readRecord(LIVE), now: () => BLOCK });
    expect(executed.build).toEqual({ codeHash: LIVE, from: 'executed' });
    expect(executed.next.join('\n')).toContain('corepack pnpm contract:verify sandbox-dev');
    // Only contract:prepare's record and contract:verify's noted pass are read (neither holds a secret).
    expect(new Set(reads)).toEqual(new Set([recordFile(m.name), verifiedFile(m.name)]));
  });

  it('a verified build the signer runs: settled; a pass the gate would refuse (v1, another signer or network) counts as none: verify next (L6)', async () => {
    const pass = { format: 'hana-id/contract-verified/v2', env: m.name, commit: 'a'.repeat(40), source: 'b'.repeat(40), codeHash: LIVE, stateVersion: 7, verifiedAt: new Date(BLOCK).toISOString(), signer: m.signer, chainId: 'testnet' };
    const withPass = (p: unknown) => (f: string) => (f === recordFile(m.name) ? record(LIVE) : p);
    const v = await readContract(m, { git: noGit, rpc: () => chain().rpc, readRecord: withPass(pass), now: () => BLOCK });
    expect(v.build).toBeNull();
    const { signer: _s, chainId: _c, ...bare } = pass;
    for (const bad of [{ ...bare, format: 'hana-id/contract-verified/v1' }, { ...pass, signer: 'other.testnet' }, { ...pass, chainId: 'mainnet' }, { ...pass, env: 'sandbox-other' }, { codeHash: LIVE }]) {
      const r = await readContract(m, { git: noGit, rpc: () => chain().rpc, readRecord: withPass(bad), now: () => BLOCK });
      expect(r.build, JSON.stringify(bad)).toEqual({ codeHash: LIVE, from: 'executed' });
      expect(r.next.join('\n')).toContain('corepack pnpm contract:verify sandbox-dev');
    }
  });

  it("the next deploy:all's contract line: unchanged since the tag but no noted pass, refused with why; a pass for this source whose code is live: not (D1157)", async () => {
    const HEADC = 'c'.repeat(40);
    const SRC = 'd'.repeat(40);
    const git: GitRun = (a) => {
      const k = a.join(' ');
      if (k === 'rev-parse --verify --quiet refs/remotes/origin/develop^{commit}') return { status: 0, stdout: `${HEADC}\n` };
      if (k.startsWith('tag --points-at')) return { status: 0, stdout: '' };
      if (k.startsWith('tag --list')) return { status: 0, stdout: 'sandbox-dev-2026-12-17\n' };
      if (k.startsWith('diff ')) return { status: 0, stdout: '' };
      if (k === `rev-parse --verify ${HEADC}:contracts/hana-signer`) return { status: 0, stdout: `${SRC}\n` };
      return { status: 1, stdout: '' };
    };
    const none = await readContract(m, { git, rpc: () => chain().rpc, readRecord: () => undefined, now: () => BLOCK });
    expect(none.source).toMatchObject({ blocked: true, at: 'origin/develop' });
    expect(none.source!.why).toContain('contracts/hana-signer unchanged since sandbox-dev-2026-12-17, but no contract:verify pass shows');
    expect(none.source!.why).toContain('corepack pnpm contract:verify sandbox-dev (it only reads, and notes the pass)');
    const pass = { format: 'hana-id/contract-verified/v2', env: m.name, commit: HEADC, source: SRC, codeHash: LIVE, stateVersion: 7, verifiedAt: new Date(BLOCK).toISOString(), signer: m.signer, chainId: 'testnet' };
    const ok = await readContract(m, { git, rpc: () => chain().rpc, readRecord: (f) => (f === verifiedFile(m.name) ? pass : undefined), now: () => BLOCK });
    expect(ok.source).toMatchObject({ blocked: false, why: null, needsCargo: false });
  });

  it('never runs a cargo check (PR 530 review M2): a test-only change says it needs one, at deploy; the network is checked (L2)', async () => {
    const real = gitIn(repoRoot);
    const HEADC = real(['rev-parse', '--verify', 'HEAD']).stdout.trim();
    const SRC = real(['rev-parse', '--verify', `${HEADC}:contracts/hana-signer`]).stdout.trim();
    const git: GitRun = (a) => {
      const k = a.join(' ');
      if (k === 'rev-parse --verify --quiet refs/remotes/origin/develop^{commit}') return { status: 0, stdout: `${HEADC}\n` };
      if (k.startsWith('tag --points-at')) return { status: 0, stdout: '' };
      if (k.startsWith('tag --list')) return { status: 0, stdout: 'sandbox-dev-2026-12-17\n' };
      if (k.startsWith('diff ')) return { status: 0, stdout: 'contracts/hana-signer/src/tests/email/passkeys.rs\n' };
      // The crate's files at the commit (the test-only rule's own checks) from the real repository.
      if (a[0] === 'ls-tree' || a[0] === 'show' || a[0] === 'rev-parse') return real(a);
      throw new Error(`a git command the panel must not run: ${k}`);
    };
    const pass = { format: 'hana-id/contract-verified/v2', env: m.name, commit: HEADC, source: SRC, codeHash: LIVE, stateVersion: 7, verifiedAt: new Date(BLOCK).toISOString(), signer: m.signer, chainId: 'testnet' };
    const v = await readContract(m, { git, rpc: () => chain().rpc, readRecord: (f) => (f === verifiedFile(m.name) ? pass : undefined), now: () => BLOCK });
    expect(v.source).toMatchObject({ blocked: false, why: null, needsCargo: true });
    expect(v.source!.line).toContain('needs a cargo check (runs at deploy)');
    // An RPC on another network: the panel's gate line refuses (fail closed), as deploy:all's own read does.
    const other = { ...chain().rpc, chainId: async () => 'mainnet' };
    const git2: GitRun = (a) => (a[0] === 'diff' ? { status: 0, stdout: '' } : git(a));
    const wrong = await readContract(m, { git: git2, rpc: () => other, readRecord: (f) => (f === verifiedFile(m.name) ? pass : undefined), now: () => BLOCK });
    expect(wrong.source).toMatchObject({ blocked: true });
    expect(wrong.source!.why).toContain(`says it is "mainnet", not testnet`);
  });

  it('a read that fails: the problem, redacted, and nothing else', async () => {
    const c = chain({ fail: 'fetch failed for https://user:Sup3rSecretPass@rpc.example/' });
    const v = await readContract(m, { git: noGit, rpc: () => c.rpc, readRecord: () => undefined, now: () => BLOCK });
    expect(v.problem).toMatch(/^could not read the network's name/u);
    expect(v.problem).not.toContain('Sup3rSecretPass');
    expect(v.build).toBeNull();
  });

  it('an env whose contract is not council-owned: said, nothing read', async () => {
    const v = await readContract({ ...m, ownerKind: 'account', owner: m.relayer } as typeof m, { git: noGit, rpc: () => chain({ fail: 'must not be read' }).rpc, now: () => BLOCK });
    expect(v.problem).toMatch(/not its council DAO/u);
  });
});

describe('readOnlyRpc', () => {
  it('passes reads through and refuses to send', async () => {
    const c = chain();
    const r = readOnlyRpc(c.rpc);
    expect(await r.chainId()).toBe('testnet');
    await expect(r.sendTx({} as never, '', [])).rejects.toThrow(/sends nothing/u);
    expect(c.sent).toBe(0);
  });
});
