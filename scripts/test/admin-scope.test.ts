// admin scope:register on a council-owned env, against the simulated chain (sim-chain.ts), never a network: with
// --approve-with the one command registers the scope and prints its id (read from the scope_registered event the
// executing vote logged), with the next step; without it, it proposes and prints the votes, and the member whose
// owner:vote passes it sees the id. The event reader ignores anything that isn't exactly that event.
import { beforeEach, describe, expect, it } from 'vitest';
import { loadEnv, type Manifest } from '@hana-id/env';
import { KeyPair } from '@near-js/crypto';
import { ownerVoteCmd } from '../lib/admin-owner.ts';
import { registeredScopeId, scopeRegister } from '../lib/admin-scope.ts';
import { nextScopeId } from '../lib/admin-scope-id.ts';
import { parseCli } from '../lib/cli.ts';
import { sendOwnerCall } from '../lib/owner-tx.ts';
import { writeCouncilKey } from '../lib/council.ts';
import { councilPolicy, readPin } from '../lib/sputnik.ts';
import { SimChain } from './sim-chain.ts';
import { fullEntry, NOW, secretFragments, tempRoots } from './sim-fixtures.ts';

const m: Manifest = loadEnv('sandbox-dev');
const council = m.council!;
const [A, B] = council.members as [string, string, string];
const SUB_1 = '110248495921238986420';
const SUB_2 = '104857739201938475610';
const CLIENT = '123456789012-abcdef0123456789.apps.googleusercontent.com';

let roots: ReturnType<typeof tempRoots>;
let chain: SimChain;
let secrets: KeyPair[];
let out: string[];

beforeEach(() => {
  expect(m.ownerKind).toBe('sputnik');
  roots = tempRoots();
  chain = new SimChain(m.signer, { now: NOW, daoCodeHash: readPin().code_hash });
  out = [];
  secrets = [];
  chain.addAccount(m.signer);
  for (const member of council.members) {
    const k = KeyPair.fromRandom('ed25519');
    writeCouncilKey(m.name, member, k, roots.secretsRoot);
    chain.addAccount(member, [fullEntry(k)]);
    secrets.push(k);
  }
  chain.addDao(council.dao, councilPolicy(council.members));
  chain.initV2({ owner: council.dao, governance_delay_ms: 60_000 });
});

const cli = (argv: string[]) => parseCli(argv, { strings: ['member', 'approve-with'], multiple: ['client', 'owner-near', 'owner-google'], booleans: ['yes', 'allow-shared', 'email-only', 'reject'] });
const deps = () => ({ rpc: () => chain.rpc(), log: (l: string) => out.push(l), home: roots.home, secretsRoot: roots.secretsRoot });
const text = () => out.join('\n');

describe('scope:register through the council', () => {
  it('--approve-with: registers in one command and prints the new scope id and the next step', async () => {
    await scopeRegister(m, cli(['--allow-shared', '--owner-google', SUB_1, '--owner-google', SUB_2, '--member', A, '--approve-with', B, '--yes']), deps());
    const id = Object.keys(chain.scopes)[0]!;
    expect(id).toMatch(/^s[0-9a-z]+$/u);
    expect(chain.scopes[id]).toMatchObject({ owners: [{ Oidc: { provider: 'google', sub: SUB_1 } }, { Oidc: { provider: 'google', sub: SUB_2 } }], clients: [], allow_shared: true });
    expect(text()).toContain(`Registered scope: ${id} (proposal #0)`);
    expect(text()).toContain(`Next: in the admin console (${m.name}), open the organisation and use "Create an app" with scope ${id}.`);
    expect(text()).not.toContain('read the new scope id');
    for (const s of secretFragments(secrets)) expect(text()).not.toContain(s);
  });

  it('with an own client: the client is registered and the id printed the same way', async () => {
    await scopeRegister(m, cli(['--client', CLIENT, '--owner-google', SUB_1, '--member', A, '--approve-with', B, '--yes']), deps());
    const id = Object.keys(chain.scopes)[0]!;
    expect(chain.scopes[id]?.clients).toEqual([['google', CLIENT]]);
    expect(text()).toContain(`Registered scope: ${id}`);
  });

  it('without --approve-with: proposes and prints the votes; the owner:vote that passes it prints the id', async () => {
    await scopeRegister(m, cli(['--allow-shared', '--owner-google', SUB_1, '--member', A, '--yes']), deps());
    expect(Object.keys(chain.scopes)).toEqual([]);
    expect(text()).toContain('Proposed #0: the scope is registered when the council approves it');
    expect(text()).toContain(`owner:vote 0 --member ${B} --yes`);
    out = [];
    const ownerDeps = { rpc: { ...chain.rpc(), accessKeys: async () => [], account: async () => null }, log: (l: string) => out.push(l), home: roots.home, secretsRoot: roots.secretsRoot, now: () => chain.now };
    await ownerVoteCmd(m, '0', cli(['--member', A, '--yes']), ownerDeps);
    expect(text()).not.toContain('Registered scope');
    out = [];
    await ownerVoteCmd(m, '0', cli(['--member', B, '--yes']), ownerDeps);
    const id = Object.keys(chain.scopes)[0]!;
    expect(text()).toContain(`Registered scope: ${id}`);
    expect(text()).toContain('#0 approved and executed.');
  });
});

describe('registeredScopeId', () => {
  const owners = [{ Oidc: { provider: 'google', sub: SUB_1 } }];
  const event = (data: unknown, extra: Record<string, unknown> = {}) => `EVENT_JSON:${JSON.stringify({ standard: 'hana-id', version: '1.3.0', event: 'scope_registered', data: [data], ...extra })}`;
  const at = (executor: string, ...logs: string[]) => ({ executor, logs });

  it('reads the scope id of the scope_registered event the signer logged, for exactly these owners', () => {
    expect(registeredScopeId([at(m.signer, 'Some log', event({ scope_id: 's7', owners }))], m.signer, owners)).toBe('s7');
    expect(registeredScopeId([at(m.signer, event({ scope_id: 's7', owners: [{ Oidc: { provider: 'google', sub: SUB_2 } }] }))], m.signer, owners)).toBeNull();
  });

  it('ignores the same line from any other contract, other events, other standards, malformed lines and ids', () => {
    expect(registeredScopeId([], m.signer, owners)).toBeNull();
    expect(registeredScopeId([at('evil.testnet', event({ scope_id: 's9', owners })), at(council.dao, event({ scope_id: 's9', owners }))], m.signer, owners)).toBeNull();
    expect(registeredScopeId([at(m.signer, 'EVENT_JSON:{not json', event({ scope_id: 's1', owners }, { event: 'change_proposed' }), event({ scope_id: 's1', owners }, { standard: 'nep171' }))], m.signer, owners)).toBeNull();
    expect(registeredScopeId([at(m.signer, event({ scope_id: 'S 1; x', owners }), event({ owners }))], m.signer, owners)).toBeNull();
  });
});

describe('a foreign contract logging a look-alike event', () => {
  const lookAlike = (id: string, subs: string[]) => ({ executor: 'evil.testnet', logs: [`EVENT_JSON:${JSON.stringify({ standard: 'hana-id', version: '1.3.0', event: 'scope_registered', data: [{ scope_id: id, owners: subs.map((sub) => ({ Oidc: { provider: 'google', sub } })) }] })}`] });
  const ownerDeps = () => ({ rpc: { ...chain.rpc(), accessKeys: async () => [], account: async () => null }, log: (l: string) => out.push(l), home: roots.home, secretsRoot: roots.secretsRoot, now: () => chain.now });

  it('scope:register prints only the signer\'s own event', async () => {
    chain.extraReceiptLogs = [lookAlike('sfake', [SUB_1])];
    await scopeRegister(m, cli(['--allow-shared', '--owner-google', SUB_1, '--member', A, '--approve-with', B, '--yes']), deps());
    const id = Object.keys(chain.scopes)[0]!;
    expect(text()).toContain(`Registered scope: ${id} (proposal #0)`);
    expect(text()).not.toContain('sfake');
  });

  it('owner:vote prints nothing for a proposal that isn\'t the signer\'s admin_register_scope, and only the real id for one that is', async () => {
    chain.extraReceiptLogs = [lookAlike('sfake', [SUB_2])];
    // Another owner call (set_sponsors) passed by owner:vote: the look-alike line is never read as a scope.
    await sendOwnerCall(m, { method: 'set_sponsors', args: { sponsors: [] } }, { member: A }, { rpc: chain.rpc(), log: () => {}, home: roots.home, secretsRoot: roots.secretsRoot });
    await ownerVoteCmd(m, '0', cli(['--member', A, '--yes']), ownerDeps());
    await ownerVoteCmd(m, '0', cli(['--member', B, '--yes']), ownerDeps());
    expect(text()).toContain('#0 approved and executed.');
    expect(text()).not.toContain('Registered scope');
    out = [];
    await scopeRegister(m, cli(['--allow-shared', '--owner-google', SUB_2, '--member', A, '--yes']), deps());
    await ownerVoteCmd(m, '1', cli(['--member', A, '--yes']), ownerDeps());
    await ownerVoteCmd(m, '1', cli(['--member', B, '--yes']), ownerDeps());
    const id = Object.keys(chain.scopes)[0]!;
    expect(text()).toContain(`Registered scope: ${id}`);
    expect(text()).not.toContain('sfake');
  });
});

describe('scope:register --email-only', () => {
  const EMAIL_ARGS = ['--email-only', '--owner-google', SUB_1, '--member', A];
  /** Scopes s1 … up to (not including) `next`, as the contract would have them, and the email issuer with a key. */
  const fill = (next: number) => {
    for (let n = 1; n < next; n++) chain.scopes[`s${n.toString(36)}`] ??= { id: `s${n.toString(36)}`, owners: [], clients: [], allow_shared: true };
    chain.nextScope = next;
  };
  beforeEach(() => {
    fill(12);
    chain.issuersByProvider.email = { provider: 'email', iss_values: ['https://email.example'] } as never;
    chain.selfIssued.email = { provider: 'email', signers: [], required: 1 };
    chain.issuerKeys.email = [{ kid: 'k', n: 'n', e: 'AQAB' }];
  });
  const vote = (id: number, argv: string[]) =>
    ownerVoteCmd(m, String(id), cli(argv), { rpc: { ...chain.rpc(), accessKeys: async () => [], account: async () => null }, log: (l: string) => out.push(l), home: roots.home, secretsRoot: roots.secretsRoot, now: () => chain.now } as never);

  it('works the next id out, whatever it is, and registers our email client alone with shared login off', async () => {
    for (const next of [1, 2, 3, 12, 36, 37, 200]) {
      chain.scopes = {};
      fill(next);
      expect(await nextScopeId(chain.rpc(), m.signer), String(next)).toBe(`s${next.toString(36)}`);
    }
    chain.scopes = {};
    fill(36);
    await scopeRegister(m, cli([...EMAIL_ARGS, '--approve-with', B, '--yes']), deps());
    expect(chain.scopes.s10).toEqual({ id: 's10', owners: [{ Oidc: { provider: 'google', sub: SUB_1 } }], clients: [['email', 'email:s10']], allow_shared: false });
    expect(text()).toContain('Logins: by email only, from the first minute. The new scope is s10');
    expect(text()).toContain('Registered scope: s10');
  });

  it('a dry run sends nothing; refused with a Google client or shared login, and where email isn’t set up', async () => {
    await scopeRegister(m, cli(EMAIL_ARGS), deps());
    expect(chain.sent).toEqual([]);
    for (const extra of [['--allow-shared'], ['--client', CLIENT]]) await expect(scopeRegister(m, cli([...EMAIL_ARGS, ...extra]), deps())).rejects.toThrow('--email-only goes without');
    await expect(scopeRegister({ ...m, emailIssuer: undefined } as Manifest, cli(EMAIL_ARGS), deps())).rejects.toThrow('no emailIssuer');
    chain.issuerKeys = {};
    await expect(scopeRegister(m, cli(EMAIL_ARGS), deps())).rejects.toThrow('The email issuer and its key are not on');
  });

  it('another scope registered before the votes: the vote isn’t cast, nothing is registered, and it says what to run', async () => {
    await scopeRegister(m, cli([...EMAIL_ARGS, '--yes']), deps());
    expect(text()).toContain('Vote soon');
    fill(13);
    const sent = chain.sent.length;
    const err = await vote(0, ['--member', B, '--yes']).then(() => '', (e: Error) => e.message);
    expect(err).toContain('names scope sc, but the next scope is now sd');
    // Rejecting takes two of the three members, and A may still vote.
    expect(err).toContain('It takes 2 members, one command each:');
    expect(err).toContain(`owner:vote 0 --member ${B} --reject --yes`);
    expect(err).toContain(`owner:vote 0 --member ${A} --reject --yes`);
    expect(err).toContain('Run scope:register --email-only again');
    expect(chain.sent).toHaveLength(sent);
    await vote(0, ['--member', B, '--reject', '--yes']);
    expect(chain.sent).toHaveLength(sent + 1);
    // Run again: a new proposal under the new id, not the old one.
    out = [];
    await scopeRegister(m, cli([...EMAIL_ARGS, '--approve-with', B, '--yes']), deps());
    expect(text()).toContain('Registered scope: sd (proposal #1)');
  });

  it('stale after one approval: the two members who haven’t voted must reject it; with too few left, it is left alone', async () => {
    const C = council.members[2]!;
    await scopeRegister(m, cli([...EMAIL_ARGS, '--yes']), deps());
    await vote(0, ['--member', A, '--yes']);
    fill(13);
    const err = async (member: string) => vote(0, ['--member', member, '--yes']).then(() => '', (e: Error) => e.message);
    const first = await err(B);
    expect(first).toContain('It takes 2 members, one command each:');
    for (const x of [B, C]) expect(first).toContain(`owner:vote 0 --member ${x} --reject --yes`);
    expect(first).not.toContain(`--member ${A} --reject`);
    await vote(0, ['--member', B, '--reject', '--yes']);
    const second = await err(C);
    expect(second).toContain('Reject this proposal:');
    expect(second).toContain(`owner:vote 0 --member ${C} --reject --yes`);
    expect(second).not.toContain(`--member ${B} --reject`);
    // A 3-of-3 council with one approval in can't reject any more.
    const dao = chain.daos.get(council.dao)!;
    dao.policy = { ...dao.policy, default_vote_policy: { ...dao.policy.default_vote_policy, threshold: [5, 6] } };
    expect(await err(C)).toContain('Too few members are left to reject this proposal. Leave it');
  });

  it('a vote in time passes, and prints the id', async () => {
    await scopeRegister(m, cli([...EMAIL_ARGS, '--yes']), deps());
    await vote(0, ['--member', A, '--yes']);
    await vote(0, ['--member', B, '--yes']);
    expect(text()).toContain('Registered scope: sc');
  });

  it('the id taken while the command runs: it fails cleanly and says to run it again', async () => {
    const rpc = chain.rpc();
    const racing = { ...rpc, sendTx: (async (...a: Parameters<typeof rpc.sendTx>) => (fill(13), rpc.sendTx(...a))) as typeof rpc.sendTx };
    const err = await scopeRegister(m, cli([...EMAIL_ARGS, '--approve-with', B, '--yes']), { ...deps(), rpc: () => racing }).then(() => '', (e: Error) => e.message);
    expect(err).toContain('names scope sc, but the next scope is now sd');
    expect(err).toContain('Run scope:register --email-only again');
    expect(Object.values(chain.scopes).some((s) => JSON.stringify(s.clients).includes('email'))).toBe(false);
  });

  it('two people registering email only at once: the loser hears that another scope was first, never that theirs is registered', { retry: 0 }, async () => {
    const rpc = chain.rpc();
    const other = { id: 'sc', owners: [{ Oidc: { provider: 'google', sub: SUB_2 } }], clients: [['email', 'email:sc']], allow_shared: false };
    const theirs = async (...a: Parameters<typeof rpc.sendTx>) => {
      chain.scopes.sc ??= other as never;
      chain.nextScope = 13;
      return rpc.sendTx(...a);
    };
    const err = await scopeRegister(m, cli([...EMAIL_ARGS, '--approve-with', B, '--yes']), { ...deps(), rpc: () => ({ ...rpc, sendTx: theirs as typeof rpc.sendTx }) }).then(() => '', (e: Error) => e.message);
    expect(err).toContain('names scope sc, but the next scope is now sd');
    expect(err).toContain('Run scope:register --email-only again');
    expect(err).not.toContain('is registered');
    expect(chain.scopes.sc).toEqual(other);
  });

  it('our own registration went through and the command failed after it: it says the scope is registered', async () => {
    const rpc = chain.rpc();
    const lost = async (...a: Parameters<typeof rpc.sendTx>) => {
      const r = await rpc.sendTx(...a);
      if (chain.scopes.sc) throw new Error('connection lost');
      return r;
    };
    const err = await scopeRegister(m, cli([...EMAIL_ARGS, '--approve-with', B, '--yes']), { ...deps(), rpc: () => ({ ...rpc, sendTx: lost as typeof rpc.sendTx }) }).then(() => '', (e: Error) => e.message);
    expect(err).toBe('Scope sc is registered, but the command failed after that: connection lost');
  });

  it('the last vote loses the race: the failed proposal says nothing was registered', { retry: 0 }, async () => {
    await scopeRegister(m, cli([...EMAIL_ARGS, '--yes']), deps());
    await vote(0, ['--member', A, '--yes']);
    const rpc = chain.rpc();
    const racing = { ...rpc, accessKeys: async () => [], account: async () => null, sendTx: async (...a: Parameters<typeof rpc.sendTx>) => (fill(13), rpc.sendTx(...a)) };
    await ownerVoteCmd(m, '0', cli(['--member', B, '--yes']), { rpc: racing, log: (l: string) => out.push(l), home: roots.home, secretsRoot: roots.secretsRoot, now: () => chain.now } as never);
    expect(text()).toContain('its call failed (status Failed). Nothing was registered. Run scope:register --email-only again');
  });
});
